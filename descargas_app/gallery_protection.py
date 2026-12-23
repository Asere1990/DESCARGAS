"""Server-side, narrowly scoped management of the protected-source list."""
import hmac
import json
import os
import re
import time

from aiohttp import web
from . import policy_editor as policies
from .protected import fixed_sources
from .combo_discussions import COMBOS, DIRECT_CHANNEL

DIRECTORY = 'protected-dialog-directory-v1'


async def read_directory(service):
    raw = await service.repo.setting(DIRECTORY)
    return service.repo.decode(raw.encode()) if raw else {}


async def remember_dialogs(service, current, linked=(), peers=None):
    previous = await read_directory(service)
    now = int(time.time())
    known = {**previous.get('known', {}), **current}
    present = sorted(current)
    payload = {'known': known, 'present': present, 'linked': sorted(linked), 'updated': now}
    payload['peers'] = peers or previous.get('peers', {})
    if (any(previous.get(k) != payload[k] for k in ('known','present','linked','peers'))
            or now - previous.get('updated', 0) >= 300):
        await service.repo.set_setting(DIRECTORY, service.repo.encode(payload).decode())
    return await manage(service, {'action':'scan'}, snapshot=payload)


def _peer(raw):
    if (not isinstance(raw, str) or not re.fullmatch(r'-[1-9][0-9]{0,18}', raw)
            or int(raw) <= -(2**63)):
        raise ValueError('invalid ID')
    return int(raw)


def _links(values):
    if not isinstance(values, list) or not values:
        raise ValueError('empty roster')
    pairs = {}
    for row in values:
        if not isinstance(row,dict):
            raise ValueError('link')
        name = row.get('name')
        stamp = row.get('checked')
        if (not isinstance(name,str) or not re.fullmatch(r'[a-zA-Z0-9_.-]{1,100}',name)
                or name in pairs or type(stamp) is not int or not 0 < stamp < time.time()+300):
            raise ValueError('destination')
        channel, group = _peer(row.get('channel')), _peer(row.get('group'))
        previous = _peer(row['previous']) if row.get('previous') else None
        if channel == group or previous in (channel,group):
            raise ValueError('invalid pair')
        pairs[name] = dict(channel=channel, group=group, checked=stamp, previous=previous)
    return pairs


def verified_updates(data, links, directory):
    # Keep the membership-only groups even if their Gallery aliases have no
    # linked_chat_id. No group or channel is identified by its display title.
    active = data.setdefault('discussion_groups', {})
    targets = data.setdefault('discussion_targets', {})
    result = {name:row for name,row in links.items() if name in COMBOS}
    for name in (set(active) | set(targets)) - COMBOS.keys():
        active.pop(name,None)
        targets.pop(name,None)
    for name,(gid,channel,previous) in COMBOS.items():
        if name not in targets:
            targets[name] = dict(channel=channel,group=gid,previous=previous,checked=0)
    # Use a newly verified channel/group pair to follow a group replacement
    # even when Gallery does not keep a publication history for that channel.
    peers = directory.get('peers',{})
    for name, row in targets.items():
        known = active.get(name,row['group'])
        if not row['channel'] and str(known) in peers:
            row['channel'] = peers[str(known)][0]
        if not row['channel']:
            continue
        for key, (channel,stamp) in peers.items():
            if channel != row['channel'] or int(key)==known or key not in directory.get('present',[]):
                continue
            if stamp <= max(row['checked'],result.get(name,{}).get('checked',0)):
                continue
            result[name] = dict(channel=channel,group=int(key),previous=known,checked=stamp)
    return result


def reconcile(data, links, present, labels, linked, fixed, dynamic, excluded, *, directory=None):
    # The only direct channel in the five combos is Artemisa. Missing dialogs,
    # delayed syncs and empty scans never remove a previously verified source.
    active = data.setdefault('discussion_groups', {})
    if directory is not None:
        links = verified_updates(data,links,directory)
    retired = set(data.get('retired_discussions', []))
    incoming = data.setdefault('discussion_targets', {})
    for name, record in links.items():
        if name not in incoming or record['checked'] > incoming[name]['checked']:
            incoming[name] = record
    superseded = set()
    for name, row in incoming.items():
        group = row['group']
        if str(group) not in present or labels.get(str(group),[''])[0] != 'group':
            continue
        old = active.get(name)
        if old != group:
            if old is not None:
                superseded.add(old)
            if row.get('previous'):
                superseded.add(row['previous'])
            active[name] = group
    live = set(active.values())
    # Only automatic retirements can be undone by a verified return. An explicit
    # opt-out survives every rescan and a restart, even for a static source.
    excluded.difference_update(live & retired)
    retired.difference_update(live)
    superseded -= live | {r['group'] for r in incoming.values()}
    superseded -= excluded
    retired.update(superseded)
    dynamic.difference_update(superseded)
    excluded.update(superseded)
    data['retired_discussions'] = sorted(retired)
    auto = {gid for gid in linked if str(gid) in present and labels.get(str(gid),[''])[0]=='group'}
    if directory is None:
        scope = live | (auto - retired)
    else:
        scope = live | {DIRECT_CHANNEL}
        # Pre-existing chats outside the combos retain their existing policy.
        # Protect a new linked discussion promptly while its pairing is verified.
        initial = data.setdefault('prior_noncombo_discussions', sorted(auto - live - retired))
        pending = auto - retired - set(initial) - live
        dynamic.update(pending - excluded - fixed)
    dynamic.update(scope - excluded - fixed)
    data['discussion_scope'] = sorted(scope)
    return scope


async def manage(service, body, *, snapshot=None):
    action = body.get('action')
    if action not in ('list', 'remove', 'restore', 'discussions') and not (action=='scan' and snapshot is not None):
        raise ValueError('action')
    ids = set()
    if action in ('remove','restore'):
        selected = body.get('ids')
        if not isinstance(selected, list) or not selected:
            raise ValueError('selection')
        ids = {_peer(raw) for raw in selected}
    links = _links(body.get('links')) if action=='discussions' else {}
    fixed = fixed_sources()
    async with service.repo.pool.acquire() as conn, conn.transaction():
        await conn.execute('SELECT pg_advisory_xact_lock(753,1)')
        raw = await conn.fetchval('SELECT value FROM descarga_settings WHERE key=$1', policies.KEY)
        data = json.loads(raw or '{}')
        if snapshot is None:
            saved = await conn.fetchval('SELECT value FROM descarga_settings WHERE key=$1', DIRECTORY)
            directory = service.repo.decode(saved.encode()) if saved else {}
        else:
            directory = snapshot
        labels = json.loads(os.getenv('GC_PROTECTION_LABELS') or '{}')
        labels.update(directory.get('known', {}))
        present = set(directory.get('present', []))
        dynamic = set(data.get('protegidos', []))
        excluded = set(data.get('excluded_protected', []))
        before = (fixed | dynamic) - excluded
        scope = set(data.get('discussion_scope', []))
        if action in ('scan','discussions'):
            if time.time()-directory.get('updated',0)>420:
                present = set()
            scope = reconcile(data, links, present, labels, directory.get('linked', []),
                              fixed, dynamic, excluded, directory=directory)
        if not ids.issubset(scope):
            raise ValueError('unknown discussion')
        if action == 'remove':
            excluded.update(ids)
            dynamic.difference_update(ids)
        elif action == 'restore':
            excluded.difference_update(ids)
            dynamic.update(ids - fixed)
        after = (fixed | dynamic) - excluded
        changed = after ^ before
        if action != 'list':
            data['protegidos'] = sorted(dynamic)
            data['excluded_protected'] = sorted(excluded)
            if data != json.loads(raw or '{}'):
                await conn.execute('INSERT INTO descarga_settings(key,value) VALUES($1,$2) '
                                   'ON CONFLICT(key) DO UPDATE SET value=excluded.value',
                                   policies.KEY, json.dumps(data))
    if changed:
        await policies.refresh(service)
    items = []
    for peer in sorted(scope):
        key = str(peer)
        kind, title = labels.get(key, ['group', ''])
        if peer == DIRECT_CHANNEL:
            kind, title = 'channel', title or 'Diosas de Artemisa'
        items.append(dict(id=key, kind=kind, title=title or 'Nombre no disponible',
                          present=key in present, protected=peer in after))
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
