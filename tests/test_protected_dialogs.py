import asyncio
import json
import os
import unittest
from types import SimpleNamespace as Obj
from unittest.mock import AsyncMock, Mock, patch
from datetime import datetime, timezone
from telethon import types
from descargas_app import policy_editor as policy
from descargas_app import protected_dialogs as watcher
from descargas_app import protected


class DialogProtectionTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.old = policy.EXTRA
        policy.EXTRA = {}

    def tearDown(self):
        policy.EXTRA = self.old

    async def test_member_groups_and_broadcasts_only(self):
        photo = types.ChatPhotoEmpty()
        now = datetime.now(timezone.utc)
        group = types.Chat(31, 'g', photo, 2, now, 1)
        channel = types.Channel(32, 'c', photo, now, broadcast=True, has_link=True)
        large = types.Channel(33, 'm', photo, now, megagroup=True, has_link=True)
        left = types.Channel(34, 'x', photo, now, left=True, broadcast=True)
        old = types.Chat(35, 'x', photo, 2, now, 1, deactivated=True)
        migrated = types.Chat(36, 'x', photo, 2, now, 1, migrated_to=types.InputChannel(33, 1))
        async def dialogs(**kwargs):
            self.assertEqual(kwargs, {'ignore_migrated': True})
            for entity in (group, channel, large, left, old, migrated, types.User(7), channel):
                yield Obj(entity=entity)
        client = Obj(get_me=AsyncMock(return_value=Obj(id=44)), iter_dialogs=dialogs)
        linked = set()
        self.assertEqual(await watcher.collect(client,44,{},linked), {-31,-1000000000032,-1000000000033})
        self.assertEqual(linked, {-1000000000033})
        with self.assertRaises(ValueError):
            await watcher.collect(client,45)

    async def test_busy_account_is_left_alone(self):
        conn = Obj(fetchval=AsyncMock(return_value=False))
        pool = Mock()
        pool.acquire.return_value.__aenter__ = AsyncMock(return_value=conn)
        pool.acquire.return_value.__aexit__ = AsyncMock(return_value=False)
        service = Obj(repo=Obj(pool=pool), get_session=AsyncMock())
        self.assertIsNone(await watcher.scan(service,44))
        service.get_session.assert_not_awaited()

    async def test_additive_policy_and_existing_notice(self):
        store = {'protegidos':[-31], 'permisos.txt':[8]}
        service = Obj(repo=Obj(setting=AsyncMock(side_effect=lambda k:json.dumps(store))))
        await policy.refresh(service)
        async def update(s,name,ids):
            self.assertEqual(name,'protegidos')
            store[name] += list(ids)
            await policy.refresh(s)
            return ids
        with patch.object(policy,'_merge',side_effect=update) as merge:
            self.assertEqual(await watcher.protect(service,{-31,-32}),{-32})
            self.assertEqual(await watcher.protect(service,{-32}),set())
            with self.assertRaises(ValueError):
                await watcher.protect(service,{-33,70})
            merge.assert_awaited_once()
        self.assertEqual(store,{'protegidos':[-31,-32],'permisos.txt':[8]})
        with patch('descargas_app.moderation.authorized',return_value=False):
            with self.assertRaises(protected.ProtectedSource) as err:
                protected.require_source(-32, 14)
            self.assertEqual(str(err.exception),protected.MESSAGE)
            protected.require_source(-33, 14)

    async def test_persisted_protection_can_span_multiple_batches(self):
        ids=list(range(-405,0))
        service=Obj(repo=Obj(setting=AsyncMock(return_value=json.dumps({'protegidos':ids}))))
        await policy.refresh(service)
        self.assertEqual(policy.extra('protegidos'),set(ids))
        with self.assertRaises(ValueError):
            policy.parse('protegidos',','.join(map(str,ids)))

    async def test_new_id_is_picked_up_on_later_scan(self):
        service=Obj(ready=True,stopping=False)
        async def end(seconds):
            if checks.await_count==2:
                service.stopping=True
        with patch.dict(os.environ,{'DESCARGAS_PROTECT_ACCOUNT_ID':'44','DESCARGAS_PROTECT_INITIAL':'-72'}), \
             patch.object(watcher,'scan',side_effect=[({},set(),{}),({'-32':['group','New']},{-32},{})]) as checks, \
             patch('descargas_app.gallery_protection.remember_dialogs',return_value={'items':[],'changed':0}) as remember, \
             patch.object(asyncio,'sleep',side_effect=end):
            await watcher.watch(service)
        self.assertEqual([call.args[2] for call in remember.await_args_list],[set(),{-32}])

    def test_discussion_replacement_and_manual_exclusions(self):
        from descargas_app.gallery_protection import reconcile
        data, dynamic, excluded = {}, {-31,-41}, set()
        labels = {str(i):['group','same title'] for i in (-31,-32,-33,-34,-35)}
        def observe(gid, members, stamp):
            return reconcile(data, {'a':dict(channel=-100,group=gid,previous=None,checked=stamp)},
                             set(map(str,members)),labels,set(),set(),dynamic,excluded)
        self.assertEqual(observe(-31,[-31],1),{-31})
        self.assertEqual(observe(-32,[],2),{-31})
        self.assertEqual(observe(-32,[-32],3),{-32})
        self.assertEqual(dynamic,{-32,-41})
        self.assertEqual(observe(-31,[-31],1),{-32})
        dynamic.remove(-32)
        excluded.add(-32)
        self.assertEqual(observe(-32,[-32],4),{-32})
        self.assertEqual(dynamic,{-41})
        self.assertEqual(observe(-33,[-33],5),{-33})
        self.assertEqual(dynamic,{-41,-33})

    def test_combo_scope_direct_channel_and_unlisted_groups(self):
        from descargas_app.gallery_protection import COMBOS, DIRECT_CHANNEL, reconcile
        ids={r[0] for r in COMBOS.values()}
        self.assertEqual(len(ids),25)
        groups=ids | {-101,-102}
        labels={str(k):['group','same name'] for k in groups}
        labels[str(DIRECT_CHANNEL)]=['channel','Artemisa']
        data, dynamic, excluded = {}, set(), set()
        extra=COMBOS['combo_cubalseros'][0]
        directory={'present':list(labels), 'peers':{str(extra):[-500,10]}}
        def scan():
            return reconcile(data,{},set(directory['present']),labels,groups,set(),dynamic,excluded,directory=directory)
        self.assertEqual(scan(),ids|{DIRECT_CHANNEL})
        self.assertEqual(dynamic,ids|{DIRECT_CHANNEL})
        groups.add(-103)
        labels['-103']=['group','same name']
        directory['peers']['-103']=[-500,20]
        directory['present'].append('-103')
        self.assertEqual(scan(),(ids-{extra})|{-103,DIRECT_CHANNEL})
        self.assertNotIn(extra,dynamic)
        self.assertIn(extra,excluded)
        excluded.update([-103,DIRECT_CHANNEL])
        dynamic.difference_update(excluded)
        scan()
        self.assertNotIn(-103,dynamic)
        self.assertNotIn(DIRECT_CHANNEL,dynamic)
        self.assertFalse({-101,-102} & dynamic)
