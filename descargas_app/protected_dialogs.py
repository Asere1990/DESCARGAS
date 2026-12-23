"""Protect linked discussion groups through the existing source policy."""
import asyncio
import logging
import os
import time

from telethon import errors, types, utils, functions

from . import policy_editor
from .protected import sources

LOG = logging.getLogger(__name__)


def source_id(entity):
    if not isinstance(entity, (types.Chat, types.Channel)):
        return None
    if any(getattr(entity, flag, False) for flag in
           ('left', 'kicked', 'deactivated', 'migrated_to')):
        return None
    peer = utils.get_peer_id(entity)
    return peer if -(2**63) < peer < 0 else None


async def collect(client, uid, directory=None, linked=None, entities=None):
    me = await client.get_me()
    if not me or me.id != uid or getattr(me, 'bot', False):
        raise ValueError('Account identity unavailable')
    found = set()
    # No folder filter: also include archived groups and channels.
    async for dialog in client.iter_dialogs(ignore_migrated=True):
        peer = source_id(dialog.entity)
        if peer is not None:
            found.add(peer)
            if (linked is not None and getattr(dialog.entity,'megagroup',False)
                    and getattr(dialog.entity,'has_link',False) and not getattr(dialog.entity,'broadcast',False)):
                linked.add(peer)
                if entities is not None:
                    entities[peer] = dialog.entity
            if directory is not None:
                kind = 'channel' if getattr(dialog.entity, 'broadcast', False) else 'group'
                directory[str(peer)] = [kind, str(getattr(dialog.entity, 'title', '') or '')[:180]]
    return found


async def linked_peers(service, client, entities):
    from .combo_discussions import COMBOS
    from .gallery_protection import read_directory
    previous = await read_directory(service)
    peers = dict(previous.get('peers',{}))
    # Only query the two membership-only groups and newly joined discussions.
    # Cache verified numeric links, never fetch posts or conversation history.
    fallback = {gid for gid,cid,_ in COMBOS.values() if not cid}
    recent = set(entities) - set(previous.get('linked',[]))
    for gid in sorted((fallback | recent) & set(entities)):
        if str(gid) in peers:
            continue
        try:
            async with asyncio.timeout(4):
                full = (await client(functions.channels.GetFullChannelRequest(entities[gid]))).full_chat
            if full.id==entities[gid].id and full.linked_chat_id:
                peers[str(gid)] = [utils.get_peer_id(types.PeerChannel(full.linked_chat_id)), int(time.time())]
        except errors.FloodWaitError:
            raise
        except (TimeoutError, errors.RPCError, ValueError):
            continue
    return peers


async def scan(service, uid):
    async with service.repo.pool.acquire() as conn:
        # Same account lock as the panel and workers, without asking them to yield.
        if not await conn.fetchval('SELECT pg_try_advisory_lock($1::bigint)', uid):
            return None
        try:
            until = await conn.fetchval(
                'SELECT max(resume_at) FROM descarga_group_exports WHERE bot_id=$1 AND uid=$2',
                service.bot_id, uid)
            if until and until > time.time():
                return None
            session = await service.get_session(uid)
            if not session:
                raise ValueError('Account disconnected')
            client = service.client(session)
            try:
                async with asyncio.timeout(35):
                    await client.connect()
                    directory = {}
                    linked = set()
                    entities = {}
                    await collect(client, uid, directory, linked, entities)
                    return directory, linked, await linked_peers(service,client,entities)
            finally:
                await client.disconnect()
        finally:
            await conn.execute('SELECT pg_advisory_unlock($1::bigint)', uid)


async def protect(service, ids):
    if any(type(i) is not int or not -(2**63) < i < 0 for i in ids):
        raise ValueError('Invalid protected ID')
    missing = ids - sources() - policy_editor.extra('excluded_protected')
    if not missing:
        return set()
    return await policy_editor._merge(service, 'protegidos', missing)


async def watch(service):
    first = True
    while not service.stopping:
        if not service.ready:
            await asyncio.sleep(1)
            continue
        delay = 60
        try:
            uid = int(os.environ['DESCARGAS_PROTECT_ACCOUNT_ID'])
            if not 0 < uid < 2**63:
                raise ValueError('Invalid account')
            found = await scan(service, uid)
            if found is None:
                delay = 15
            else:
                directory, linked, peers = found
                from .gallery_protection import remember_dialogs
                result = await remember_dialogs(service, directory, linked, peers)
                if first or result['changed']:
                    LOG.warning('Discussion groups checked=%d linked=%d changed=%d', len(result['items']), len(linked), result['changed'])
                first = False
        except asyncio.CancelledError:
            raise
        except errors.FloodWaitError as exc:
            delay = max(delay, exc.seconds + 5)
            LOG.warning('Protected dialogs paused for %d seconds', delay)
        except Exception as exc:
            LOG.warning('Protected dialogs delayed (%s)', type(exc).__name__)
        await asyncio.sleep(delay)
