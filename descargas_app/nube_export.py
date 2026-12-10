"""NUBE export: opt-in, read-only access to an existing owner's authorized archive.

This module neither starts Telegram jobs nor changes archive rows, accounts,
sessions, or delivery queues. Disabled until a destination key is configured.
"""
import hashlib
import os
import re
import secrets
import time
from aiohttp import web
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

DESTINATIONS = {"cubavision": "NUBE_CUBAVISION_PUBLIC_KEY", "web-galerias": "NUBE_WEB_GALERIAS_PUBLIC_KEY"}
GRANT_TTL = 30 * 86400
HEADERS = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"}
SCHEMA = """
CREATE TABLE IF NOT EXISTS descarga_nube_export_grants(
    digest TEXT PRIMARY KEY,
    bot_id BIGINT NOT NULL,
    actor BIGINT NOT NULL,
    archive_id TEXT NOT NULL,
    destination TEXT NOT NULL,
    expires DOUBLE PRECISION NOT NULL,
    revoked BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS descarga_nube_export_owner
ON descarga_nube_export_grants(bot_id,actor,archive_id,destination);
"""

def destination_key(destination):
    key = os.getenv(DESTINATIONS.get(destination, ""), "")
    return key if re.fullmatch(r"[0-9a-f]{64}", key) else None

def grant_digest(token):
    if not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{64}", token):
        raise web.HTTPUnauthorized()
    return hashlib.sha256(token.encode("ascii")).hexdigest()

def number(value, allow_zero=False):
    raw = str(value)
    if not re.fullmatch(r"[0-9]{1,10}", raw):
        raise web.HTTPBadRequest()
    n = int(raw)
    if n < (0 if allow_zero else 1) or n > 2147483647:
        raise web.HTTPBadRequest()
    return n

def clean_record(item):
    """No Telegram session, account, sender, raw object key or reply data."""
    allowed = ("kind", "size", "name", "mime", "duration", "width", "height", "caption", "date", "thumb")
    result = {key: item[key] for key in allowed if key in item}
    result["id"] = str(number(item["id"]))
    result["album_id"] = str(item["grouped"]) if item.get("grouped") is not None else None
    return result

class NubeExport:
    def __init__(self, panel):
        self.panel = panel
        self.archive = panel.panel_archive
        self.service = panel.s
        self.ready = False

    async def schema(self):
        if not self.ready:
            await self.service.repo.pool.execute(SCHEMA)
            self.ready = True

    async def owner_row(self, actor, archive_id):
        row = await self.archive.source_row(actor, archive_id)
        # Ordinary review access is not a grant to redistribute another
        # account's data. A separate owner delegation is not implemented.
        if int(row["uid"]) != int(actor):
            raise web.HTTPForbidden()
        return row

    async def panel_action(self, request, actor, op):
        if request.method != "POST":
            raise web.HTTPMethodNotAllowed(request.method, ["POST"])
        self.archive.authorized(actor)
        data = await request.json()
        if not isinstance(data, dict):
            raise web.HTTPBadRequest()
        archive_id = data.get("archive")
        destination = data.get("destination")
        if not isinstance(destination, str) or destination not in DESTINATIONS:
            raise web.HTTPBadRequest()
        await self.owner_row(actor, archive_id)
        await self.schema()
        if op == "nube-export-revoke":
            await self.service.repo.pool.execute(
                """UPDATE descarga_nube_export_grants SET revoked=TRUE
                   WHERE bot_id=$1 AND actor=$2 AND archive_id=$3 AND destination=$4""",
                self.service.bot_id, actor, archive_id, destination)
            return web.json_response({"ok": True}, headers=HEADERS)
        if not destination_key(destination):
            raise web.HTTPServiceUnavailable()
        if data.get("publication_authorized") is not True:
            raise web.HTTPForbidden()
        token = secrets.token_hex(32)
        expires = time.time() + GRANT_TTL
        # Issuing a fresh grant invalidates previous grants for this scope.
        async with self.service.repo.pool.acquire() as connection:
            async with connection.transaction():
                await connection.execute(
                    """UPDATE descarga_nube_export_grants SET revoked=TRUE
                       WHERE bot_id=$1 AND actor=$2 AND archive_id=$3 AND destination=$4""",
                    self.service.bot_id, actor, archive_id, destination)
                await connection.execute(
                    """INSERT INTO descarga_nube_export_grants
                       (digest,bot_id,actor,archive_id,destination,expires)
                       VALUES ($1,$2,$3,$4,$5,$6)""",
                    grant_digest(token), self.service.bot_id, actor, archive_id, destination, expires)
        return web.json_response({"ok": True, "expires": expires}, headers=HEADERS)

    def trusted_destination(self, request):
        # Only a public verification key is stored at the source. A private
        # destination signing key never leaves its own runtime.
        destination = request.headers.get("X-Nube-Destination", "")
        key = destination_key(destination)
        actor = request.headers.get("X-Nube-Actor", "")
        stamp = request.headers.get("X-Nube-Time", "")
        nonce = request.headers.get("X-Nube-Nonce", "")
        signature = request.headers.get("X-Nube-Signature", "")
        system = self.archive.storage.system
        op = request.match_info["op"]
        method = request.method
        if (not key or system not in ("datos","descargas")
                or op not in ("catalog","items","file","thumb")
                or method not in ("GET","HEAD")
                or not re.fullmatch(r"[1-9][0-9]{0,18}", actor) or int(actor)>=2**63
                or not re.fullmatch(r"[0-9]{10}",stamp) or abs(time.time()-int(stamp))>45
                or not re.fullmatch(r"[0-9a-f]{32}",nonce)
                or not re.fullmatch(r"[0-9a-f]{128}",signature)):
            raise web.HTTPUnauthorized()
        archive=request.query.get("archive","")
        before=request.query.get("before","")
        mid=request.query.get("id","")
        byte_range=request.headers.get("Range","")
        if (any(k not in ("archive","before","id") or len(request.query.getall(k))!=1 for k in request.query)
                or (archive and not re.fullmatch(r"[0-9a-f]{32}",archive))
                or (before and not re.fullmatch(r"[0-9]{1,10}",before))
                or (mid and not re.fullmatch(r"[1-9][0-9]{0,9}",mid))
                or (byte_range and not re.fullmatch(r"bytes=[0-9]+-[0-9]*",byte_range))):
            raise web.HTTPUnauthorized()
        message="\n".join(("nube-export-v2",system,destination,method,op,actor,stamp,nonce,archive,before,mid,byte_range))
        try:
            Ed25519PublicKey.from_public_bytes(bytes.fromhex(key)).verify(bytes.fromhex(signature),message.encode("ascii"))
        except (InvalidSignature,ValueError):
            raise web.HTTPUnauthorized() from None
        return destination, int(actor)

    async def catalog(self, destination, actor):
        self.archive.authorized(actor)
        await self.schema()
        rows = await self.service.repo.pool.fetch(
            """SELECT DISTINCT archive_id FROM descarga_nube_export_grants
               WHERE bot_id=$1 AND actor=$2 AND destination=$3
               AND NOT revoked AND expires>$4 LIMIT 500""",
            self.service.bot_id, actor, destination, time.time())
        groups = []
        for entry in rows:
            try:
                row = await self.owner_row(actor, entry["archive_id"])
                data = self.service.repo.decode(row["payload"])
                groups.append({"id": entry["archive_id"], "name": str(data["name"])[:200]})
            except (ValueError, KeyError, web.HTTPException):
                continue
        return groups

    async def authenticate(self, request, destination, actor):
        archive_id = request.query.get("archive", "")
        if not re.fullmatch(r"[a-f0-9]{32}", archive_id):
            raise web.HTTPNotFound()
        await self.schema()
        row = await self.service.repo.pool.fetchrow(
            """SELECT 1 FROM descarga_nube_export_grants
               WHERE bot_id=$1 AND actor=$2 AND archive_id=$3 AND destination=$4
               AND NOT revoked AND expires>$5 LIMIT 1""",
            self.service.bot_id, actor, archive_id, destination, time.time())
        if not row:
            raise web.HTTPForbidden()
        await self.owner_row(actor, archive_id)
        return archive_id

    async def handle(self, request):
        try:
            destination, actor = self.trusted_destination(request)
            self.panel.rate("nube:" + str(actor), 120)
            op = request.match_info["op"]
            if op == "catalog" and request.method == "GET":
                return web.json_response({"items": await self.catalog(destination, actor)}, headers=HEADERS)
            archive_id = await self.authenticate(request, destination, actor)
            if op == "items" and request.method == "GET":
                before = number(request.query.get("before", "0"), True)
                result = await self.archive.items(actor, archive_id, before)
                return web.json_response({
                    "items": [clean_record(i) for i in result["items"]],
                    "next": str(result["next"]) if result["next"] else None,
                }, headers=HEADERS)
            if op in ("file", "thumb") and request.method in ("GET", "HEAD"):
                mid = number(request.query.get("id", ""))
                return await self.archive.file(request, actor, archive_id, mid, thumb=op == "thumb")
            raise web.HTTPNotFound()
        except web.HTTPException as exc:
            return web.json_response({"error": "NUBE no disponible o acceso no autorizado."},
                                     status=exc.status, headers=HEADERS)
        except (ValueError, TypeError, KeyError):
            return web.json_response({"error": "Solicitud NUBE no válida."}, status=400, headers=HEADERS)

def mount_nube_export(app, panel):
    export = NubeExport(panel)
    app.router.add_route("*", "/nube/v1/{op}", export.handle)
    return export
