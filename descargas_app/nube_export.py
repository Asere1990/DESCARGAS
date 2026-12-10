"""NUBE export: opt-in, read-only access to an existing owner's authorized archive.

This module neither starts Telegram jobs nor changes archive rows, accounts,
sessions, or delivery queues. Disabled until a destination key is configured.
"""
import hashlib
import hmac
import os
import re
import secrets
import time
from aiohttp import web

DESTINATIONS = {"cubavision": "NUBE_CUBAVISION_KEY", "web-galerias": "NUBE_WEB_GALERIAS_KEY"}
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
    return key if len(key) >= 48 and key.isascii() else None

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
        return web.json_response({"grant": token, "expires": expires}, headers=HEADERS)

    async def authenticate(self, request):
        destination = request.headers.get("X-Nube-Destination", "")
        key = destination_key(destination)
        supplied = request.headers.get("Authorization", "")
        if not key or not supplied.isascii() or not hmac.compare_digest(supplied, "Bearer " + key):
            raise web.HTTPUnauthorized()
        digest = grant_digest(request.headers.get("X-Nube-Grant", ""))
        await self.schema()
        row = await self.service.repo.pool.fetchrow(
            """SELECT actor,archive_id FROM descarga_nube_export_grants
               WHERE digest=$1 AND bot_id=$2 AND destination=$3
               AND NOT revoked AND expires>$4""",
            digest, self.service.bot_id, destination, time.time())
        if not row:
            raise web.HTTPUnauthorized()
        actor, archive_id = row["actor"], row["archive_id"]
        self.panel.rate("nube:" + str(actor), 120)
        await self.owner_row(actor, archive_id)
        return actor, archive_id

    async def handle(self, request):
        try:
            actor, archive_id = await self.authenticate(request)
            op = request.match_info["op"]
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
