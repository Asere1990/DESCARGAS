"""Server-side, narrowly scoped management of the protected-source list."""
import hmac
import json
import os
import re
import time

from aiohttp import web
from . import policy_editor as policies
from .protected import fixed_sources

DIRECTORY = 'protected-dialog-directory-v1'


async def read_directory(service):
    raw = await service.repo.setting(DIRECTORY)
    return service.repo.decode(raw.encode()) if raw else {}


async def remember_dialogs(service, current):
    previous = await read_directory(service)
    now = int(time.time())
    known = {**previous.get('known', {}), **current}
    present = sorted(current)
    if (known == previous.get('known') and present == previous.get('present')
            and now - previous.get('updated', 0) < 300):
        return
    payload = {'known': known, 'present': present, 'updated': now}
    await service.repo.set_setting(DIRECTORY, service.repo.encode(payload).decode())


async def manage(service, body):
    action = body.get('action')
    if action not in ('list', 'remove', 'restore'):
        raise ValueError('action')
    ids = set()
    if action != 'list':
        selected = body.get('ids')
        if not isinstance(selected, list) or not selected:
            raise ValueError('selection')
        for raw in selected:
            if (not isinstance(raw, str) or not re.fullmatch(r'-[1-9][0-9]{0,18}', raw)
                    or int(raw) <= -(2**63)):
                raise ValueError('invalid ID')
            ids.add(int(raw))
    directory = await read_directory(service)
    labels = json.loads(os.getenv('GC_PROTECTION_LABELS') or '{}')
    labels.update(directory.get('known', {}))
    present = set(directory.get('present', []))
    fixed = fixed_sources()
    async with service.repo.pool.acquire() as conn, conn.transaction():
        await conn.execute('SELECT pg_advisory_xact_lock(753,1)')
        raw = await conn.fetchval('SELECT value FROM descarga_settings WHERE key=$1', policies.KEY)
        data = json.loads(raw or '{}')
        dynamic = set(data.get('protegidos', []))
        excluded = set(data.get('excluded_protected', []))
        all_ids = fixed | dynamic | excluded
        if not ids.issubset(all_ids):
            raise ValueError('unknown ID')
        changed = set()
        if action == 'remove':
            changed = ids - excluded
            excluded.update(ids)
            dynamic.difference_update(ids)
        elif action == 'restore':
            changed = ids & excluded
            excluded.difference_update(ids)
            dynamic.update(changed - fixed)
        if changed:
            data['protegidos'] = sorted(dynamic)
            data['excluded_protected'] = sorted(excluded)
            await conn.execute('INSERT INTO descarga_settings(key,value) VALUES($1,$2) '
                               'ON CONFLICT(key) DO UPDATE SET value=excluded.value',
                               policies.KEY, json.dumps(data))
    if changed:
        await policies.refresh(service)
    items = []
    for peer in sorted(all_ids):
        key = str(peer)
        kind, title = labels.get(key, ['unknown', ''])
        items.append(dict(id=key, kind=kind, title=title or 'Nombre no disponible',
                          present=key in present, protected=peer not in excluded))
    return dict(ok=True, items=items, changed=len(changed), updated=directory.get('updated', 0))


def mount_protection(app, service):
    def reply(data, status=200):
        return web.json_response(data, status=status, headers={'Cache-Control':'private, no-store'})

    async def handle(request):
        token = os.getenv('GC_PROTECTION_TOKEN', '')
        auth = request.headers.get('Authorization', '')
        if len(token) < 32 or not hmac.compare_digest(auth.encode(), ('Bearer ' + token).encode()):
            return reply({'ok':False}, 403)
        if not service.ready:
            return reply({'ok':False}, 503)
        if request.content_type != 'application/json':
            return reply({'ok':False}, 415)
        try:
            body = await request.json()
            if not isinstance(body, dict):
                raise ValueError('body')
            return reply(await manage(service, body))
        except (ValueError, TypeError):
            return reply({'ok':False}, 400)

    app.router.add_post('/internal/gallery/protected', handle)
