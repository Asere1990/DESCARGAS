"""Gallery Control's narrow, signed group-transfer bridge.

No Telegram session or panel login credential leaves this service. Access is
limited to the account owner or a previously explicit transfer delegation.
The existing account lock, source restrictions and Telegram permissions apply.
"""
import asyncio
import hashlib
import json
import re
import time
from contextlib import asynccontextmanager
from aiohttp import web
import httpx
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from telethon import types, utils, errors
from .account_chat import connected, effective_permissions
from .creator_access import ACTOR, police, require_account, require_source
from .moderation import authorized
from .protected import sources as blocked_sources
from .web_panel import account_label, peer_data, name

KEY_URL = "https://gallery-control.asainz1990.workers.dev/.well-known/gallery-transfer-key"
MAX_BODY = 16384
OPS = frozenset(("accounts", "groups", "prepare", "step"))

def integer(value, minimum=1, maximum=2**63-1):
    raw = str(value)
    if not re.fullmatch(r"[0-9]{1,19}", raw):
        raise ValueError("Identificador no válido.")
    n = int(raw)
    if not minimum <= n <= maximum:
        raise ValueError("Identificador no válido.")
    return n

def signed_message(system, op, stamp, nonce, raw):
    return ("gallery-transfer-v1\n"+system+"\n"+op+"\n"+stamp+"\n"+nonce+"\n"+
            hashlib.sha256(raw).hexdigest()).encode("ascii")

def grant_key(bot_id, uid, actor):
    return f"gallery-transfer-consent-v1:{bot_id}:{uid}:{actor}"

async def grant_allowed(service, actor, uid, generation):
    await require_account(service, uid, actor)
    if uid == actor:
        return True
    # Administrative review consent alone is not permission to publish as
    # another person. A transfer delegation must explicitly be granted by
    # the account owner for this actor and current session generation.
    value = await service.repo.setting(grant_key(service.bot_id, uid, actor))
    try:
        data = json.loads(value or "{}")
        return (data.get("scope") == "forward-administered-groups"
                and data.get("accepted_by") == str(uid)
                and data.get("actor") == str(actor)
                and data.get("generation") == generation
                and data.get("revoked") is False)
    except (ValueError, TypeError, AttributeError):
        return False

async def account_list(service, actor):
    rows = await service.repo.pool.fetch(
        """SELECT a.uid,a.profile,a.generation,d.name
           FROM descarga_accounts a
           LEFT JOIN descarga_directory d ON d.uid=a.uid AND d.bot_id=$2
           LEFT JOIN descarga_settings g ON g.key='gallery-transfer-consent-v1:' ||
                  $2::bigint::text || ':' || a.uid::text || ':' || $1::bigint::text
           WHERE a.session IS NOT NULL AND (a.uid=$1 OR g.key IS NOT NULL)
           ORDER BY a.uid LIMIT 500""", actor, service.bot_id)
    out = []
    for row in rows:
        try:
            if not await grant_allowed(service, actor, row["uid"], row["generation"]):
                continue
            profile = service.repo.decode(row["profile"]) if row["profile"] else {}
            directory = service.repo.decode(row["name"]) if row["name"] else {}
            out.append({"id": str(row["uid"]), "name": account_label(profile, directory)})
        except ValueError:
            continue
    return out

@asynccontextmanager
async def borrow(service, actor, uid):
    row = await service.repo.account(uid)
    if not row or not row.get("session") or not await grant_allowed(service, actor, uid, row["generation"]):
        raise ValueError("Esta cuenta no tiene autorización para transferir contenido.")
    marker = ACTOR.set(actor)
    try:
        # Do not use the parallel fallback: existing transfers keep their lock.
        async with connected(service, uid) as client:
            client.flood_sleep_threshold = 0
            current = await service.repo.account(uid)
            if not current or current["generation"] != row["generation"]:
                raise ValueError("La sesión cambió; vuelve a seleccionar la cuenta.")
            yield client, row["generation"]
    finally:
        ACTOR.reset(marker)

def is_group(entity):
    return isinstance(entity, (types.Chat, types.Channel))

async def group_permissions(service, panel, actor, uid, client, generation, handle, origin):
    entity = await panel.target(actor, uid, generation, client, handle)
    sid = utils.get_peer_id(entity)
    if not is_group(entity) or sid >= 0 or sid in blocked_sources():
        raise ValueError("Grupo protegido o no disponible.")
    if origin and getattr(entity, "noforwards", False):
        raise ValueError("El origen protege su contenido contra reenvíos.")
    await require_source(service, uid, sid, client=client, entity=entity, actor=actor)
    member = await client.get_permissions(entity, "me")
    if getattr(member, "has_left", False) or getattr(entity, "left", False):
        raise ValueError("La cuenta debe pertenecer a ambos grupos.")
    if not (member.is_creator or member.is_admin):
        raise ValueError("Utiliza grupos que administra la cuenta autorizada.")
    permissions = effective_permissions(entity, member, await client.get_permissions(entity))
    return entity, sid, permissions

def eligible(message):
    media = getattr(message, "media", None)
    if (not media or getattr(message, "noforwards", False)
            or getattr(message, "ttl_period", None) or getattr(media, "ttl_seconds", None)
            or isinstance(media, types.MessageMediaPaidMedia)):
        return False
    return bool(getattr(message, "photo", None) or getattr(message, "video", None)
                or getattr(message, "gif", None))

def batch_for(rows):
    if not rows:
        return []
    first = rows[0]
    group = getattr(first, "grouped_id", None)
    if group is None:
        return [first]
    result = []
    for row in rows:
        if getattr(row, "grouped_id", None) != group:
            break
        result.append(row)
    if len(result) > 10:
        raise ValueError("Álbum no compatible.")
    return result

def mount_gallery_transfer(app, service, panel, system):
    cache = {"key": None, "expires": 0.0}
    key_lock = asyncio.Lock()

    async def key():
        async with key_lock:
            if cache["key"] is not None and cache["expires"] > time.monotonic():
                return cache["key"]
            async with httpx.AsyncClient(timeout=12, follow_redirects=False, trust_env=False) as client:
                r = await client.get(KEY_URL)
                if r.status_code != 200:
                    raise web.HTTPServiceUnavailable()
                data = r.json()
            raw = data.get("public_key", "")
            if not re.fullmatch(r"[0-9a-f]{64}", raw):
                raise web.HTTPServiceUnavailable()
            cache.update(key=Ed25519PublicKey.from_public_bytes(bytes.fromhex(raw)),
                         expires=time.monotonic()+300)
            return cache["key"]

    async def handle(request):
        op = request.match_info["op"]
        if op not in OPS or not service.ready:
            return web.json_response({"ok":False,"error":"Servicio no disponible.","not_sent":True},status=503)
        started = False
        try:
            raw = await request.read()
            stamp = request.headers.get("X-Gallery-Time", "")
            nonce = request.headers.get("X-Gallery-Nonce", "")
            signature = request.headers.get("X-Gallery-Signature", "")
            if (len(raw)>MAX_BODY or not re.fullmatch(r"[0-9]{10}",stamp)
                    or abs(time.time()-int(stamp))>45
                    or not re.fullmatch(r"[0-9a-f]{32}",nonce)
                    or not re.fullmatch(r"[0-9a-f]{128}",signature)):
                raise web.HTTPForbidden()
            try:
                (await key()).verify(bytes.fromhex(signature),signed_message(system,op,stamp,nonce,raw))
            except Exception:
                raise web.HTTPForbidden() from None
            data = json.loads(raw)
            actor = integer(data.get("actor"))
            if not authorized(actor) or not police(actor):
                raise web.HTTPForbidden()
            if op == "accounts":
                return web.json_response({"ok":True,"accounts":await account_list(service,actor)})
            uid = integer(data.get("account"))
            async with asyncio.timeout(38), borrow(service,actor,uid) as (client,generation):
                if op == "groups":
                    result = []
                    async for d in client.iter_dialogs(limit=1001):
                        entity = d.entity
                        if (not is_group(entity) or d.id in blocked_sources()
                                or getattr(entity,"left",False)
                                or not (getattr(entity,"creator",False) or getattr(entity,"admin_rights",None))):
                            continue
                        try:
                            await require_source(service,uid,d.id,client=client,entity=entity,actor=actor)
                        except ValueError:
                            continue
                        result.append({"id":str(d.id),"name":name(entity),
                            "handle":panel.pack("peer",actor=actor,uid=uid,generation=generation,**peer_data(entity,uid)),
                            "source_allowed":not getattr(entity,"noforwards",False)})
                    return web.json_response({"ok":True,"groups":result})
                source,sid,_ = await group_permissions(service,panel,actor,uid,client,generation,data.get("source",""),True)
                dest,did,perms = await group_permissions(service,panel,actor,uid,client,generation,data.get("destination",""),False)
                if sid == did:
                    raise ValueError("Origen y destino deben ser distintos.")
                if not (perms.get("photos") or perms.get("videos") or perms.get("gifs")):
                    raise ValueError("La cuenta no tiene permiso para publicar medios en el destino.")
                if op == "prepare":
                    latest = await client.get_messages(source,limit=1)
                    return web.json_response({"ok":True,"last":int(latest[0].id) if latest else 0,
                        "source_id":str(sid),"destination_id":str(did),"source_name":name(source),
                        "destination_name":name(dest)})
                cursor = integer(data.get("cursor"),0,2**31-1)
                last = integer(data.get("last"),0,2**31-1)
                if cursor > last:
                    raise ValueError("Posición no válida.")
                if cursor == last:
                    return web.json_response({"ok":True,"cursor":last,"sent":0,"skipped":0})
                rows = await client.get_messages(source,min_id=cursor,max_id=last+1,reverse=True,limit=11)
                if not rows:
                    return web.json_response({"ok":True,"cursor":last,"sent":0,"skipped":0})
                batch = batch_for(rows)
                end = int(batch[-1].id)
                if not cursor < end <= last:
                    raise ValueError("Posición de Telegram no válida.")
                # A partial or protected album is never forwarded selectively.
                if not all(eligible(m) for m in batch):
                    return web.json_response({"ok":True,"cursor":end,"sent":0,"skipped":len(batch)})
                for m in batch:
                    perm = "photos" if getattr(m,"photo",None) else "gifs" if getattr(m,"gif",None) else "videos"
                    if not perms.get(perm):
                        raise ValueError("El destino no permite ese tipo de archivo.")
                await require_account(service,uid,actor)
                current = await service.repo.account(uid)
                if not current or current["generation"] != generation or not await grant_allowed(service,actor,uid,generation):
                    raise ValueError("La cuenta ya no autoriza esta operación.")
                # The source ledger prevents reusing a signed delivery request.
                # It does not modify any existing session, job, or queue.
                request_id = data.get("request")
                if not isinstance(request_id,str) or not re.fullmatch(r"[0-9a-f]{32}",request_id):
                    raise ValueError("Operación no identificada.")
                ledger_key = f"gallery-transfer-delivery-v1:{service.bot_id}:{actor}:{request_id}"
                reserved = await service.repo.pool.fetchval(
                    "INSERT INTO descarga_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO NOTHING RETURNING key",
                    ledger_key,json.dumps({"state":"sending","created":time.time()}))
                if not reserved:
                    return web.json_response({"ok":False,"error":"Existe un intento anterior; revisión necesaria.","not_sent":False},status=409)
                started = True
                sent = await client.forward_messages(dest,[m.id for m in batch],from_peer=source)
                if not isinstance(sent,list) or len(sent)!=len(batch) or any(m is None for m in sent):
                    raise RuntimeError("Telegram no confirmó todos los mensajes.")
                await service.repo.set_setting(ledger_key,json.dumps({"state":"sent","created":time.time()}))
                return web.json_response({"ok":True,"cursor":end,"sent":len(sent),"skipped":0})
        except web.HTTPException as exc:
            return web.json_response({"ok":False,"error":"Acceso no autorizado o servicio no disponible.","not_sent":not started},status=exc.status)
        except errors.FloodWaitError as exc:
            return web.json_response({"ok":False,"error":"Telegram pide esperar "+str(exc.seconds)+" segundos.","not_sent":not started},status=429)
        except ValueError as exc:
            return web.json_response({"ok":False,"error":str(exc)[:180],"not_sent":not started},status=409)
        except Exception:
            return web.json_response({"ok":False,"error":"El origen no confirmó la operación.","not_sent":not started},status=503)

    app.router.add_post("/gallery-transfer/v1/{op}",handle)
