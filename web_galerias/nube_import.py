"""Independent, explicitly authorized NUBE import into Web Galerías.

No Telegram session, chat, archive queue or existing gallery synchronization
is modified. Disabled by default. Only complete, verified media is indexed.
"""
import asyncio
import hashlib
import json
import logging
import os
import re
import time
import uuid

import httpx
from aiohttp import web
from . import manual_upload
from .permissions import is_admin

LOG = logging.getLogger("wg-nube")
ORIGINS = {"datos": "https://only.cubanas.net", "descargas": "https://descargas-eu1x.onrender.com"}
KEYS = {"datos": "NUBE_DATOS_KEY", "descargas": "NUBE_DESCARGAS_KEY"}
MIMES = {"image/jpeg": ("photo", ".jpg"), "image/png": ("photo", ".png"),
         "image/webp": ("photo", ".webp"), "video/mp4": ("video", ".mp4"),
         "video/webm": ("video", ".webm"), "video/quicktime": ("video", ".mov")}
MAX_BYTES = 2 * 1024**3
MAX_THUMB = 2 * 1024**2
# NUBE only: bound concurrent streaming copies so other uploads keep capacity.
COPY_PARALLEL = 2
SCHEMA = """
CREATE TABLE IF NOT EXISTS wg_nube_jobs(
    id UUID PRIMARY KEY, actor BIGINT NOT NULL, system TEXT NOT NULL,
    archive TEXT NOT NULL, folder BIGINT NOT NULL,
    name TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'active',
    cursor BIGINT NOT NULL DEFAULT 0, scan_due DOUBLE PRECISION NOT NULL DEFAULT 0,
    next_at DOUBLE PRECISION NOT NULL DEFAULT 0,
    lease TEXT NOT NULL DEFAULT '', lease_until DOUBLE PRECISION NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '', updated DOUBLE PRECISION NOT NULL,
    UNIQUE(actor,system,archive,folder)
);
CREATE TABLE IF NOT EXISTS wg_nube_items(
    job UUID NOT NULL REFERENCES wg_nube_jobs(id), mid BIGINT NOT NULL,
    meta JSONB NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
    media_id BIGINT, attempts INTEGER NOT NULL DEFAULT 0,
    retry_at DOUBLE PRECISION NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(job,mid)
);
CREATE INDEX IF NOT EXISTS wg_nube_due ON wg_nube_jobs(state,next_at,lease_until);
CREATE INDEX IF NOT EXISTS wg_nube_item_due ON wg_nube_items(job,state,retry_at);
"""

class SourceDenied(Exception):
    pass

class Interrupted(Exception):
    pass

def enabled():
    return os.getenv("NUBE_ENABLED") == "1"

def source_key(system):
    k = os.getenv(KEYS.get(system, ""), "")
    if system not in ORIGINS or len(k) < 48 or not k.isascii():
        raise web.HTTPServiceUnavailable(text="Origen NUBE no configurado.")
    return k

def valid_archive(value):
    return isinstance(value, str) and re.fullmatch(r"[a-f0-9]{32}", value) is not None

def positive(value):
    if not re.fullmatch(r"[1-9][0-9]{0,18}", str(value)) or int(value) >= 2**63:
        raise ValueError("Identificador inválido.")
    return int(value)

def record(raw):
    mid = positive(raw["id"])
    size = positive(raw["size"])
    mime = str(raw.get("mime") or "").lower()
    if mime not in MIMES or size > MAX_BYTES:
        raise ValueError("Formato o tamaño no compatible.")
    kind, ext = MIMES[mime]
    if raw.get("kind") not in (kind, "gif" if kind == "video" else kind):
        raise ValueError("Tipo de archivo inválido.")
    name = re.sub(r"[\x00-\x1f\x7f/\\]", "_", str(raw.get("name") or "archivo"))[:150]
    if not name.lower().endswith(ext):
        name = name[:145] + ext
    album = raw.get("album_id")
    album = str(album) if album is not None and re.fullmatch(r"-?[0-9]{1,20}", str(album)) else None
    date = float(raw.get("date") or 0)
    if not 0 < date <= time.time()+86400:
        date = time.time()
    return {"id": mid, "size": size, "mime": mime, "kind": kind, "name": name,
            "width": min(100000,max(0,int(raw.get("width") or 0))),
            "height": min(100000,max(0,int(raw.get("height") or 0))),
            "caption": str(raw.get("caption") or "").replace("\x00"," ")[:1500],
            "album": album, "date": date, "thumb": raw.get("thumb") is True}

def keys(job, item):
    root = "nube/" + str(job["id"]) + "/" + str(item["mid"])
    return root + "/original" + MIMES[item["meta"]["mime"]][1], root + "/thumb.jpg"

def grouped(job, meta):
    if not meta["album"]:
        return None
    return "nube:" + hashlib.sha256((str(job["id"]) + ":" + meta["album"]).encode()).hexdigest()

def metadata(value):
    return json.loads(value) if isinstance(value, str) else value

async def schema(g):
    if not getattr(g, "_nube_schema_ready", False):
        await manual_upload.schema(g)
        await g.db().execute(SCHEMA)
        g._nube_schema_ready = True

def request_args(system, actor, op, **params):
    return ORIGINS[system] + "/nube/v1/" + op, {
        "params": params, "headers": {"Authorization": "Bearer " + source_key(system),
        "X-Nube-Destination": "web-galerias", "X-Nube-Actor": str(actor),
        "Accept-Encoding": "identity"}}

def check_response(r):
    if r.status_code in (401,403):
        raise SourceDenied()
    if r.status_code != 200:
        raise ValueError("El origen NUBE no confirmó la solicitud.")

async def query(client, system, actor, op, **params):
    url, kw = request_args(system, actor, op, **params)
    r = await client.get(url, **kw)
    check_response(r)
    if len(r.content) > 2*1024**2:
        raise ValueError("Respuesta NUBE demasiado grande.")
    value = r.json()
    if not isinstance(value, dict) or not isinstance(value.get("items"), list):
        raise ValueError("Respuesta NUBE inválida.")
    return value

def http():
    return httpx.AsyncClient(follow_redirects=False,trust_env=False,
                            timeout=httpx.Timeout(45,connect=8))

async def folders(g):
    rows = await g.db().fetch("""
        SELECT f.id,f.name FROM wg_folders f WHERE f.active
        AND NOT EXISTS(SELECT 1 FROM wg_folder_sources s WHERE s.source_folder=f.id)
        ORDER BY f.name LIMIT 1000
    """)
    return [{"id":str(x["id"]),"name":x["name"]} for x in rows]

async def operation(g, uid, op, data):
    if not is_admin(uid):
        raise web.HTTPForbidden()
    if op == "admin-nube-config":
        return {"enabled":enabled() and g.storage.ready}
    if not enabled() or not g.storage.ready:
        raise web.HTTPServiceUnavailable(text="NUBE no está activada.")
    await schema(g)
    try:
        if op == "admin-nube-folders":
            return {"items":await folders(g)}
        if op == "admin-nube-sources":
            system=data.get("system")
            source_key(system)
            async with http() as client:
                result=await query(client,system,uid,"catalog")
            return {"items":[{"id":x["id"],"name":str(x["name"])[:200]}
                for x in result["items"][:500] if valid_archive(x.get("id"))]}
        if op == "admin-nube-jobs":
            rows=await g.db().fetch("""
                SELECT j.*,f.name AS folder_name,(f.id IS NOT NULL AND f.active AND
                   NOT EXISTS (SELECT 1 FROM wg_folder_sources fs WHERE fs.source_folder=j.folder)) AS folder_available,
                   COALESCE(s.imported,0) AS imported,COALESCE(s.pending,0) AS pending,
                   COALESCE(s.unsupported,0) AS unsupported,COALESCE(s.retrying,0) AS retrying
                FROM wg_nube_jobs j LEFT JOIN wg_folders f ON f.id=j.folder
                LEFT JOIN LATERAL (SELECT count(*) FILTER(WHERE state='ready') imported,
                   count(*) FILTER(WHERE state='pending') pending,
                   count(*) FILTER(WHERE state='unsupported') unsupported,
                   count(*) FILTER(WHERE state='pending' AND error<>'') retrying
                   FROM wg_nube_items WHERE job=j.id) s ON TRUE
                WHERE j.actor=$1 ORDER BY j.updated DESC LIMIT 500
            """,uid)
            out=[]
            for r in rows:
                actions={"active":["pause","stop","disconnect"],"paused":["resume","stop","disconnect"],
                         "stopped":["resume","disconnect"],"unavailable":["resume","disconnect"],
                         "disconnected":[]}.get(r["state"],[])
                out.append({"id":str(r["id"]),"name":r["name"],"state":r["state"],
                  "imported":int(r["imported"]),"pending":int(r["pending"]),
                  "unsupported":int(r["unsupported"]),"retrying":int(r["retrying"]),
                  "system":r["system"],"folder":str(r["folder"]),"folder_name":r["folder_name"],
                  "folder_available":r["folder_available"],"scan_pending":bool(not r["scan_due"] or r["cursor"]),
                  "error":r["error"],"actions":actions})
            return {"items":out}
        if op == "admin-nube-start":
            system=data.get("system")
            source_key(system)
            items=data.get("items")
            if data.get("publication_authorized") is not True or not isinstance(items,list) or not 1<=len(items)<=50:
                raise web.HTTPBadRequest(text="Confirma los grupos y permisos.")
            async with http() as client:
                catalog=await query(client,system,uid,"catalog")
            allowed={x["id"]:str(x["name"])[:200] for x in catalog["items"] if valid_archive(x.get("id"))}
            folder_set={x["id"] for x in await folders(g)}
            selected=[]
            for item in items:
                if not isinstance(item,dict):
                    raise ValueError("Selección inválida.")
                archive,folder=str(item.get("archive","")),str(item.get("folder",""))
                if archive not in allowed or folder not in folder_set:
                    raise web.HTTPForbidden(text="Grupo o carpeta no autorizados.")
                selected.append((archive,int(folder)))
            if len(set(selected))!=len(selected):
                raise ValueError("Selección duplicada.")
            created=0
            async with g.db().acquire() as conn:
                async with conn.transaction():
                    for archive,folder in selected:
                        result=await conn.execute("""
                            INSERT INTO wg_nube_jobs(id,actor,system,archive,folder,name,updated)
                            VALUES($1,$2,$3,$4,$5,$6,$7)
                            ON CONFLICT(actor,system,archive,folder) DO NOTHING
                        """,uuid.uuid4(),uid,system,archive,folder,allowed[archive],time.time())
                        created+=result=="INSERT 0 1"
            return {"ok":True,"created":created}
        if op == "admin-nube-control":
            job=uuid.UUID(str(data.get("id")))
            action=data.get("action")
            state={"pause":"paused","resume":"active","stop":"stopped","disconnect":"disconnected"}.get(action)
            if not state:
                raise ValueError("Acción inválida.")
            allowed={"pause":["active"],"resume":["paused","stopped","unavailable"],
                     "stop":["active","paused"],"disconnect":["active","paused","stopped","unavailable"]}
            result=await g.db().execute("""
                UPDATE wg_nube_jobs SET state=$3,lease='',updated=$4,next_at=0,error=''
                WHERE id=$1 AND actor=$2 AND state=ANY($5::text[])
            """,job,uid,state,time.time(),allowed[action])
            if result=="UPDATE 0":
                raise web.HTTPNotFound()
            return {"ok":True}
    except httpx.RequestError:
        raise web.HTTPServiceUnavailable(text="No se pudo conectar con el origen NUBE. Intenta actualizar los grupos.") from None
    except SourceDenied:
        raise web.HTTPForbidden(text="El origen no autoriza esta importación.") from None
    except (ValueError,TypeError,KeyError):
        raise web.HTTPBadRequest(text="Solicitud NUBE inválida.") from None
    raise web.HTTPNotFound()

async def claim(g):
    now=time.time()
    return await g.db().fetchrow("""
        WITH picked AS (SELECT j.id FROM wg_nube_jobs j
            WHERE j.state='active' AND j.next_at<=$1 AND j.lease_until<$1
            AND (j.scan_due<=$1 OR EXISTS(SELECT 1 FROM wg_nube_items i
                WHERE i.job=j.id AND i.state='pending' AND i.retry_at<=$1))
            ORDER BY j.next_at,j.updated,j.id FOR UPDATE SKIP LOCKED LIMIT 1)
        UPDATE wg_nube_jobs j SET lease=$2,lease_until=$3
        FROM picked WHERE j.id=picked.id RETURNING j.*
    """,now,uuid.uuid4().hex,now+180)

async def active(g, job):
    if not enabled() or not is_admin(job["actor"]) or not await g.db().fetchval("""
        SELECT 1 FROM wg_nube_jobs j JOIN wg_folders f ON f.id=j.folder
        WHERE j.id=$1 AND j.state='active' AND j.lease=$2 AND j.lease_until>$3
        AND f.active AND NOT EXISTS(SELECT 1 FROM wg_folder_sources s WHERE s.source_folder=f.id)
    """,job["id"],job["lease"],time.time()):
        raise Interrupted()

async def renew(g, job):
    await active(g,job)
    result=await g.db().execute("""
        UPDATE wg_nube_jobs SET lease_until=$3 WHERE id=$1 AND lease=$2 AND state='active'
    """,job["id"],job["lease"],time.time()+180)
    if result!="UPDATE 1":
        raise Interrupted()

async def scan(g, client, job):
    result=await query(client,job["system"],job["actor"],"items",
                       archive=job["archive"],before=str(job["cursor"]))
    raw=result["items"]
    if len(raw)>60:
        raise ValueError("Página NUBE inválida.")
    rows=[]
    for r in raw:
        mid=positive(r["id"])
        try:
            v=record(r)
            rows.append((job["id"],mid,json.dumps(v),"pending",""))
        except (ValueError,TypeError,KeyError,OverflowError) as exc:
            rows.append((job["id"],mid,"{}","unsupported",str(exc)[:180]))
    cursor=positive(result["next"]) if result.get("next") else 0
    if cursor and job["cursor"] and cursor>=job["cursor"]:
        raise ValueError("Posición NUBE inválida.")
    await active(g,job)
    async with g.db().acquire() as conn:
        async with conn.transaction():
            if rows:
                await conn.executemany("""
                    INSERT INTO wg_nube_items(job,mid,meta,state,error)
                    VALUES($1,$2,$3::jsonb,$4,$5) ON CONFLICT(job,mid) DO UPDATE SET
                    meta=EXCLUDED.meta WHERE wg_nube_items.state='pending' AND EXCLUDED.state='pending'
                """,rows)
            await conn.execute("""
                UPDATE wg_nube_jobs SET cursor=$3,scan_due=$4 WHERE id=$1 AND lease=$2
            """,job["id"],job["lease"],cursor,time.time()+(0 if cursor else 120))

async def copy(g, client, job, row):
    item=dict(row)
    item["meta"]=metadata(item["meta"])
    m=item["meta"]
    file_key,thumb_key=keys(job,item)
    await renew(g,job)
    u,kw=request_args(job["system"],job["actor"],"file",archive=job["archive"],id=str(item["mid"]))
    # HEAD checks current grant even when the original is already present.
    head=await client.head(u,**kw)
    check_response(head)
    if int(head.headers.get("Content-Length","-1"))!=m["size"]:
        raise ValueError("El tamaño original cambió.")
    if await g.storage.object_size(file_key)!=m["size"]:
        async with client.stream("GET",u,**kw) as r:
            check_response(r)
            if int(r.headers.get("Content-Length","-1"))!=m["size"]:
                raise ValueError("Original incompleto.")
            last=[0.0]
            async def checked():
                if time.monotonic()-last[0]>8:
                    await renew(g,job)
                    last[0]=time.monotonic()
            async def chunks():
                total=0
                async for chunk in r.aiter_raw(512*1024):
                    total+=len(chunk)
                    if total>m["size"]:
                        raise ValueError("Original demasiado grande.")
                    yield chunk
                if total!=m["size"]:
                    raise ValueError("Original incompleto.")
            await g.storage.upload_stream(chunks(),file_key,m["mime"],check=checked,expected_size=m["size"])
    # Never publish an original without a verified JPEG thumbnail.
    if not m["thumb"]:
        raise ValueError("Miniatura de origen pendiente.")
    u,kw=request_args(job["system"],job["actor"],"thumb",archive=job["archive"],id=str(item["mid"]))
    if not await g.storage.object_size(thumb_key):
        async with client.stream("GET",u,**kw) as r:
            check_response(r)
            n=int(r.headers.get("Content-Length","-1"))
            if not 4<=n<=MAX_THUMB:
                raise ValueError("Miniatura inválida.")
            data=bytearray()
            async for chunk in r.aiter_raw(65536):
                data.extend(chunk)
                if len(data)>MAX_THUMB:
                    raise ValueError("Miniatura demasiado grande.")
            if len(data)!=n or not data.startswith(b"\xff\xd8\xff"):
                raise ValueError("Miniatura incompleta.")
        await renew(g,job)
        await asyncio.to_thread(g.storage._client().put_object,Bucket=g.storage.bucket,Key=thumb_key,
                                Body=bytes(data),ContentType="image/jpeg",CacheControl="private, max-age=3600")
        if await g.storage.object_size(thumb_key)!=len(data):
            raise ValueError("Miniatura no confirmada.")
    await renew(g,job)
    # Revalidate the source grant immediately before exposing the copy.
    u,kw=request_args(job["system"],job["actor"],"file",archive=job["archive"],id=str(item["mid"]))
    final=await client.head(u,**kw)
    check_response(final)
    if int(final.headers.get("Content-Length","-1"))!=m["size"]:
        raise ValueError("El origen cambió.")
    async with g.db().acquire() as conn:
        async with conn.transaction():
            live=await conn.fetchrow("SELECT * FROM wg_nube_jobs WHERE id=$1 FOR UPDATE",job["id"])
            if not live or live["state"]!="active" or live["lease"]!=job["lease"] or live["lease_until"]<=time.time():
                raise Interrupted()
            if not await conn.fetchval("""
                SELECT 1 FROM wg_folders f WHERE id=$1 AND active
                AND NOT EXISTS(SELECT 1 FROM wg_folder_sources s WHERE s.source_folder=f.id)
            """,job["folder"]):
                raise Interrupted()
            current=await conn.fetchrow("SELECT * FROM wg_nube_items WHERE job=$1 AND mid=$2 FOR UPDATE",job["id"],item["mid"])
            if current["state"]=="ready":
                return
            seq=await conn.fetchval("SELECT nextval('wg_manual_message_seq')")
            media=await conn.fetchval("""
                INSERT INTO wg_media(folder,message,kind,mime,filename,width,height,size,date,
                    label,search_text,thumb_key,file_key,state,created,source_type,grouped)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'ready',$14,$15,$16)
                RETURNING id
            """,job["folder"],-seq,m["kind"],m["mime"],m["name"],m["width"],m["height"],
                m["size"],m["date"],m["caption"],(m["name"]+" "+m["caption"])[:1800],
                thumb_key,file_key,time.time(),"photo_file" if m["kind"]=="photo" else "video_file",
                grouped(job,m))
            await conn.execute("""
                UPDATE wg_nube_items SET media_id=$3,state='ready',error='' WHERE job=$1 AND mid=$2
            """,job["id"],item["mid"],media)

async def retry_item(g, job, row, exc):
    await g.db().execute("""
        UPDATE wg_nube_items SET attempts=attempts+1,retry_at=$3,error=$4
        WHERE job=$1 AND mid=$2 AND state='pending'
        AND EXISTS(SELECT 1 FROM wg_nube_jobs j WHERE j.id=$1 AND
                   j.state='active' AND j.lease=$5 AND j.lease_until>$6)
    """,job["id"],row["mid"],time.time()+min(1800,30*(2**min(6,row["attempts"]))),
        "Copia no confirmada ("+type(exc).__name__+")",job["lease"],time.time())

async def tick(g, client):
    job=await claim(g)
    if not job:
        return False
    delay=0
    error=""
    try:
        await active(g,job)
        if job["scan_due"]<=time.time():
            await scan(g,client,job)
        await active(g,job)
        batch=await g.db().fetch("""
            SELECT * FROM wg_nube_items WHERE job=$1 AND state='pending' AND retry_at<=$2
            ORDER BY mid LIMIT $3
        """,job["id"],time.time(),COPY_PARALLEL)
        # Each coroutine owns a different item; all settle before releasing
        # the job lease. Existing file verification and transactional publication
        # are retained inside copy(). Retry only the failed item.
        outcomes=await asyncio.gather(
            *(copy(g,client,job,row) for row in batch),return_exceptions=True)
        for kind in (asyncio.CancelledError,SourceDenied,Interrupted):
            for result in outcomes:
                if isinstance(result,kind):
                    raise result
        for row,result in zip(batch,outcomes):
            if isinstance(result,Exception):
                await retry_item(g,job,row,result)
    except SourceDenied:
        await g.db().execute("""
            UPDATE wg_nube_jobs SET state='unavailable',error='Permiso de origen revocado o caducado.'
            WHERE id=$1 AND lease=$2 AND state='active'
        """,job["id"],job["lease"])
    except Interrupted:
        pass
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        delay=60
        error="Origen temporalmente no disponible ("+type(exc).__name__+")"
    finally:
        await g.db().execute("""
            UPDATE wg_nube_jobs SET lease='',lease_until=0,next_at=$3,updated=$4,
               error=CASE WHEN state='active' THEN $5 ELSE error END WHERE id=$1 AND lease=$2
        """,job["id"],job["lease"],time.time()+delay,time.time(),error)
    return True

async def run(g):
    if not enabled():
        return
    async with http() as client:
        while not g.closed:
            worked=False
            try:
                if g.ready and g.storage.ready:
                    await schema(g)
                    worked=await tick(g,client)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                LOG.warning("NUBE postponed (%s)",type(exc).__name__)
            # No delay between successful batches; poll only when genuinely idle.
            # Yield control without pausing other app tasks.
            await asyncio.sleep(0 if worked else 2)
