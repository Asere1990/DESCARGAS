"""Synthetic tests only: never connect to Telegram, R2 or production."""
import asyncio
import unittest
from types import SimpleNamespace as N
from unittest.mock import AsyncMock, patch
from descargas_app.panel_storage import Storage,digest,safe_thumbnail_key,PART
from descargas_app.panel_archive import visual_kind,safe_message
class ScopeTests(unittest.TestCase):
    def test_protected_temporary_private_and_paid_never_cached(self):
        service=N(bot_id=1);entity=N(noforwards=False);m=N(id=8,photo=N(id=23),document=None,media=N(ttl_seconds=None),noforwards=False,ttl_period=None)
        info={'type':'photo','size':123,'width':100,'height':90}
        with patch('descargas_app.protected.sources',return_value=set()):
            k=safe_thumbnail_key(service,1,2,-1001,entity,m,info)
            self.assertEqual(len(k),64)
            self.assertNotEqual(k,safe_thumbnail_key(service,1,3,-1001,entity,m,info))
            self.assertIsNone(safe_thumbnail_key(service,1,2,123,entity,m,info))
            self.assertIsNone(safe_thumbnail_key(service,1,2,-1001,entity,m,info,paid_index=0))
            m.noforwards=True
            self.assertIsNone(safe_thumbnail_key(service,1,2,-1001,entity,m,info))
            m.noforwards=False;m.ttl_period=60
            self.assertIsNone(safe_thumbnail_key(service,1,2,-1001,entity,m,info))
    def test_archive_selects_visual_only(self):
        e=N(noforwards=False);m=N(media=N(ttl_seconds=None),photo=N(id=1),document=None,ttl_period=None,noforwards=False)
        self.assertEqual(visual_kind(m,e),'photo')
        m.photo=None
        self.assertIsNone(visual_kind(m,e))
        m.document=N(mime_type='video/mp4')
        self.assertEqual(visual_kind(m,e),'video')
        m.ttl_period=60
        self.assertFalse(safe_message(m,e))
        self.assertIsNone(visual_kind(m,e))
class UploadTests(unittest.IsolatedAsyncioTestCase):
    def storage(self):
        s=Storage()
        s.url='https://panel-private-storage.asainz1990.workers.dev';s.system='descargas';s.token='a'*64
        s.client=N(is_closed=False,put=AsyncMock(),post=AsyncMock())
        return s
    async def test_small_original_exact_size(self):
        s=self.storage();r=N(raise_for_status=lambda:None,json=lambda:{'size':4});s.client.put.return_value=r;s.size=AsyncMock(return_value=4)
        async def chunks():yield b'ab';yield b'cd'
        size=await s.upload(digest('test'),'image/jpeg',chunks(),100,expected=4)
        self.assertEqual(size,4);self.assertEqual(s.client.put.call_args.kwargs['content'],b'abcd')
    async def test_incomplete_never_committed(self):
        s=self.storage()
        async def chunks():yield b'abc'
        with self.assertRaises(ValueError):await s.upload(digest('test'),'video/mp4',chunks(),100,expected=4)
        s.client.put.assert_not_awaited();s.client.post.assert_not_awaited()
    async def test_over_limit_never_written(self):
        s=self.storage()
        async def chunks():yield b'abcd'
        with self.assertRaises(ValueError):await s.upload(digest('test'),'image/jpeg',chunks(),3)
        s.client.put.assert_not_awaited()



class ManagedRecoveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_explicit_recovery_requires_live_management_rights(self):
        from descargas_app.panel_archive import PanelArchive
        archive=N(scope=AsyncMock())
        entity=N(noforwards=True,left=False)
        client=N(get_permissions=AsyncMock())
        with patch('descargas_app.panel_archive.types.Chat',N):
            for member in (
                N(is_admin=False,is_creator=False,has_left=False,participant=N()),
                N(is_admin=True,is_creator=False,has_left=False,participant=N(admin_rights=N(change_info=False))),
                N(is_admin=True,is_creator=False,has_left=True,participant=N(admin_rights=N(change_info=True))),
            ):
                client.get_permissions.return_value=member
                with self.assertRaises(ValueError):
                    await PanelArchive.member(archive,1,2,-1001,client,entity,recover_managed=True)
            client.get_permissions.return_value=N(is_admin=True,is_creator=False,has_left=False,participant=N(admin_rights=N(change_info=True)))
            self.assertTrue(await PanelArchive.member(archive,1,2,-1001,client,entity,recover_managed=True))
            with self.assertRaises(ValueError):
                await PanelArchive.member(archive,1,2,-1001,client,entity)
    async def test_recovery_does_not_override_source_policy(self):
        from descargas_app.panel_archive import PanelArchive
        archive=N(scope=AsyncMock(side_effect=ValueError('Origen protegido')))
        client=N(get_permissions=AsyncMock())
        with self.assertRaisesRegex(ValueError,'Origen protegido'):
            await PanelArchive.member(archive,1,2,-1001,client,N(noforwards=True),recover_managed=True)
        client.get_permissions.assert_not_awaited()
    def test_recovery_retains_individual_and_ephemeral_protection(self):
        entity=N(noforwards=True)
        message=N(media=N(ttl_seconds=None),photo=N(id=1),document=None,ttl_period=None,noforwards=False)
        self.assertFalse(safe_message(message,entity))
        self.assertTrue(safe_message(message,entity,managed_recovery=True))
        self.assertEqual(visual_kind(message,entity,managed_recovery=True),'photo')
        message.noforwards=True
        self.assertFalse(safe_message(message,entity,managed_recovery=True))
        message.noforwards=False;message.ttl_period=60
        self.assertIsNone(visual_kind(message,entity,managed_recovery=True))
        message.ttl_period=None;message.media.ttl_seconds=60
        self.assertIsNone(visual_kind(message,entity,managed_recovery=True))

class ArchiveMembershipTests(unittest.IsolatedAsyncioTestCase):
    async def test_regular_member_can_archive_authorized_group(self):
        from telethon import types
        from descargas_app.panel_archive import PanelArchive
        archive=N(scope=AsyncMock())
        entity=N(noforwards=False,left=False)
        client=N(get_permissions=AsyncMock(return_value=N(is_admin=False,is_creator=False,has_left=False,participant=N())))
        with patch('descargas_app.panel_archive.types.Chat',N):
            await PanelArchive.member(archive,1,2,-1001,client,entity)
        archive.scope.assert_awaited_once_with(1,2,-1001)
        client.get_permissions.assert_awaited_once_with(entity,'me')
    async def test_protected_or_inaccessible_group_still_denied(self):
        from descargas_app.panel_archive import PanelArchive
        archive=N(scope=AsyncMock())
        client=N(get_permissions=AsyncMock())
        with patch('descargas_app.panel_archive.types.Chat',N):
            for entity in (N(noforwards=True,left=False),N(noforwards=False,left=True)):
                with self.assertRaises(ValueError):
                    await PanelArchive.member(archive,1,2,-1001,client,entity)
        client.get_permissions.assert_not_awaited()
    async def test_left_or_read_banned_member_still_denied(self):
        from descargas_app.panel_archive import PanelArchive
        archive=N(scope=AsyncMock())
        entity=N(noforwards=False,left=False)
        client=N(get_permissions=AsyncMock())
        with patch('descargas_app.panel_archive.types.Chat',N):
            for member in (None,N(has_left=True,participant=N()),N(has_left=False,participant=N(left=True)),N(has_left=False,participant=N(banned_rights=N(view_messages=True)))):
                client.get_permissions.return_value=member
                with self.assertRaises(ValueError):
                    await PanelArchive.member(archive,1,2,-1001,client,entity)
    async def test_existing_source_authorization_is_not_bypassed(self):
        from descargas_app.panel_archive import PanelArchive
        archive=N(scope=AsyncMock(side_effect=ValueError('Origen protegido')))
        client=N(get_permissions=AsyncMock())
        with self.assertRaisesRegex(ValueError,'Origen protegido'):
            await PanelArchive.member(archive,1,2,-1001,client,N())
        client.get_permissions.assert_not_awaited()


class MetadataRecoveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_catalog_has_original_references_and_no_session_or_handle(self):
        from descargas_app.panel_metadata import PanelMetadataBackup
        archive_id='a'*32
        row={'id':archive_id,'actor':1,'uid':2,'source':-1001,'payload':{'name':'Grupo autorizado','kind':'group','options':{'photos':True},'handle':'DO NOT EXPORT','session':'DO NOT EXPORT'}}
        media={'mid':99,'kind':'photo','size':9,'object_key':'f'*64,'thumb_key':None,'payload':{'grouped':999999999999999999,'caption':'Texto','date':1,'name':'foto.jpg','session':'DO NOT EXPORT'}}
        reply={'target':99,'source':-1001,'mid':100,'payload':{'text':'Respuesta','date':2,'sender':'Autor'}}
        repo=N(decode=lambda x:x,pool=N(fetch=AsyncMock(side_effect=[[media],[reply]])))
        arch=N(s=N(repo=repo),storage=N(system='datos'),scope=AsyncMock(),foreground=AsyncMock())
        job=PanelMetadataBackup(arch)
        job.put=AsyncMock()
        await job.snapshot(row)
        import json
        calls=job.put.await_args_list
        self.assertEqual(len(calls),3)
        items=json.loads(calls[0].args[2])
        replies=json.loads(calls[1].args[2])
        manifest=json.loads(calls[2].args[2])
        self.assertEqual(items['records'][0]['object_key'],'f'*64)
        self.assertEqual(items['records'][0]['album_id'],'999999999999999999')
        self.assertEqual(items['records'][0]['caption'],'Texto')
        self.assertEqual(replies['records'][0]['target_message_id'],'99')
        self.assertEqual(manifest['name'],'Grupo autorizado')
        self.assertEqual(manifest['item_pages'],[calls[0].args[1]])
        self.assertEqual(manifest['reply_pages'],[calls[1].args[1]])
        self.assertEqual(calls[-1].args[1],'manifest.json')
        self.assertNotIn('DO NOT EXPORT',str(calls))
        self.assertEqual(manifest['files'],1)
    async def test_denied_scope_never_reads_or_uploads(self):
        from descargas_app.panel_metadata import PanelMetadataBackup
        repo=N(pool=N(fetch=AsyncMock()))
        arch=N(s=N(repo=repo),storage=N(system='datos'),scope=AsyncMock(side_effect=ValueError('Denied')),foreground=AsyncMock())
        job=PanelMetadataBackup(arch);job.put=AsyncMock()
        with self.assertRaises(ValueError):
            await job.snapshot({'id':'a'*32,'actor':1,'uid':2,'source':-1001,'payload':{}})
        repo.pool.fetch.assert_not_awaited()
        job.put.assert_not_awaited()
    async def test_failed_page_never_commits_manifest(self):
        from descargas_app.panel_metadata import PanelMetadataBackup
        row={'id':'a'*32,'actor':1,'uid':2,'source':-1001,'payload':{'name':'Grupo','kind':'group','options':{}}}
        media={'mid':1,'kind':'photo','size':1,'object_key':'f'*64,'thumb_key':None,'payload':{}}
        repo=N(decode=lambda x:x,pool=N(fetch=AsyncMock(return_value=[media])))
        arch=N(s=N(repo=repo),storage=N(system='datos'),scope=AsyncMock(),foreground=AsyncMock())
        job=PanelMetadataBackup(arch);job.put=AsyncMock(side_effect=ValueError('R2 failure'))
        with self.assertRaises(ValueError):await job.snapshot(row)
        self.assertEqual(job.put.await_count,1)
        self.assertTrue(job.put.call_args.args[1].startswith('pages/'))


class ArchiveBatchTests(unittest.IsolatedAsyncioTestCase):
    async def test_batch_reuses_one_connection_and_commits_every_message(self):
        from contextlib import asynccontextmanager
        from descargas_app.panel_archive import PanelArchive
        messages=[N(id=i) for i in (100,99,98,97)]
        entity=N(broadcast=False)
        client=N(set_receive_updates=AsyncMock(),get_messages=AsyncMock(side_effect=[[],messages]))
        connected=AsyncMock()
        @asynccontextmanager
        async def connection(service,uid):
            await connected(service,uid)
            yield client
        archive=N(s=N(repo=N(decode=lambda x:x,pool=N(execute=AsyncMock()))),p=N(target=AsyncMock(return_value=entity)),
            still_enabled=AsyncMock(),foreground=AsyncMock(),member=AsyncMock(),state=AsyncMock(),item=AsyncMock(return_value=True),comments=AsyncMock())
        row={'id':'a'*32,'actor':1,'uid':2,'source':-1001,'generation':3,'payload':{'handle':'authorized','options':{'replies':False}},
            'highwater':100,'history_before':101,'history_done':False,'scanned':0}
        with patch('descargas_app.panel_archive.connected_parallel',connection):
            await PanelArchive.step(archive,row)
        connected.assert_awaited_once()
        client.get_messages.assert_has_awaits([unittest.mock.call(entity,min_id=100,reverse=True,limit=48),unittest.mock.call(entity,offset_id=101,limit=48)])
        self.assertEqual(archive.item.await_count,4)
        self.assertEqual([call.args[2] for call in archive.s.repo.pool.execute.await_args_list],[100,99,98,97])

    async def test_flood_wait_does_not_advance_failed_message(self):
        from contextlib import asynccontextmanager
        from telethon import errors
        from descargas_app.panel_archive import PanelArchive
        entity=N(broadcast=False)
        client=N(get_messages=AsyncMock(side_effect=[[],[N(id=100),N(id=99),N(id=98)]]))
        @asynccontextmanager
        async def connection(service,uid):yield client
        archive=N(s=N(repo=N(decode=lambda x:x,pool=N(execute=AsyncMock()))),p=N(target=AsyncMock(return_value=entity)),
            still_enabled=AsyncMock(),foreground=AsyncMock(),member=AsyncMock(),state=AsyncMock(),
            item=AsyncMock(side_effect=[True,errors.FloodWaitError(request=None,capture=120)]),comments=AsyncMock())
        row={'id':'a'*32,'actor':1,'uid':2,'source':-1001,'generation':3,'payload':{'handle':'authorized','options':{'replies':False}},
            'highwater':100,'history_before':101,'history_done':False,'scanned':0}
        with patch('descargas_app.panel_archive.connected_parallel',connection):
            with self.assertRaises(errors.FloodWaitError):await PanelArchive.step(archive,row)
        self.assertEqual(archive.s.repo.pool.execute.await_count,1)
        self.assertEqual(archive.s.repo.pool.execute.call_args.args[2],100)
        self.assertEqual(archive.item.await_count,2)

    async def test_priority_yields_to_existing_bot_work(self):
        from descargas_app.panel_archive import PanelArchive
        archive=N(s=N(bot_id=1,repo=N(pool=N(fetchval=AsyncMock(side_effect=[1,None])))),p=N(slots=N(_value=3),transfers=N(_value=2)),_archive_priority_until=0,_archive_priority_busy=False)
        clock=iter([0,3,3,3,3,3])
        with patch('descargas_app.panel_archive.time.monotonic',side_effect=lambda:next(clock,100)),patch('descargas_app.panel_archive.asyncio.sleep',new_callable=AsyncMock) as sleep:
            await PanelArchive.foreground(archive)
        self.assertGreaterEqual(sleep.await_count,1)

    async def test_metadata_checks_actual_json_not_head_content_length(self):
        from descargas_app.panel_metadata import PanelMetadataBackup
        raw=b'{"schema":1}'
        response=N(status_code=200,raise_for_status=lambda:None,content=raw)
        client=N(get=AsyncMock(side_effect=[N(status_code=404),response]),put=AsyncMock(return_value=N(raise_for_status=lambda:None,json=lambda:{'size':len(raw)})))
        storage=N(ready=True,system='datos',url='https://panel-private-storage.asainz1990.workers.dev',http=lambda:client)
        backup=PanelMetadataBackup(N(s=N(),storage=storage,foreground=AsyncMock()))
        path='pages/'+'f'*64+'.json'
        await backup.put('a'*32,path,raw,immutable=True)
        self.assertEqual(client.get.await_count,2)
        client.put.assert_awaited_once()
        await backup.put('a'*32,path,raw,immutable=True)
        self.assertEqual(client.get.await_count,2)


class ArchiveCountdownTests(unittest.IsolatedAsyncioTestCase):
    async def test_listing_uses_persisted_retry_time_and_server_clock(self):
        from descargas_app.panel_archive import PanelArchive
        row={'id':'a'*32,'uid':2,'source':-1001,'payload':{'name':'Grupo autorizado','kind':'group','options':{}},
             'enabled':True,'state':'waiting','history_done':False,'scanned':12,'skipped':1,'updated':1000,
             'last_error':'','next_run':1120,'telegram_wait_until':1150,'files':11,'photos':10,'videos':1,'gifs':0,'bytes':123}
        archive=N(s=N(bot_id=1,repo=N(decode=lambda x:x,pool=N(fetch=AsyncMock(return_value=[row])))),
             authorized=lambda actor:None,schema=AsyncMock(),scope=AsyncMock(),used=AsyncMock(return_value=123),limit=1000000)
        with patch('descargas_app.panel_archive.time.time',return_value=1010):
            result=await PanelArchive.listing(archive,1)
        self.assertEqual(result['server_time'],1010)
        self.assertEqual(result['items'][0]['next_run'],1120)
        self.assertEqual(result['items'][0]['telegram_wait_until'],1150)
        archive.scope.assert_awaited_once_with(1,2,-1001)


class ArchiveAuthorizationTests(unittest.IsolatedAsyncioTestCase):
    async def test_existing_authorized_source_needs_no_repeat_confirmation(self):
        from descargas_app.panel_archive import PanelArchive
        archive=N(s=N(bot_id=7,repo=N(pool=N(fetchval=AsyncMock(return_value=1)))))
        await PanelArchive.require_archive_confirmation(archive,11,22,-1001,{})
        archive.s.repo.pool.fetchval.assert_awaited_once()
        self.assertEqual(archive.s.repo.pool.fetchval.call_args.args[1:],(7,11,22,-1001))

    async def test_new_source_requires_explicit_confirmation(self):
        from descargas_app.panel_archive import PanelArchive
        archive=N(s=N(bot_id=7,repo=N(pool=N(fetchval=AsyncMock(return_value=None)))))
        with self.assertRaisesRegex(ValueError,'Confirma'):
            await PanelArchive.require_archive_confirmation(archive,11,22,-1002,{})
        await PanelArchive.require_archive_confirmation(archive,11,22,-1002,{'authorized':True})
        self.assertEqual(archive.s.repo.pool.fetchval.await_count,1)


class ArchiveMonitoringTests(unittest.IsolatedAsyncioTestCase):
    async def test_wait_start_and_duration_are_recorded_at_server_time(self):
        from descargas_app.panel_archive import PanelArchive
        archive=N(s=N(repo=N(pool=N(execute=AsyncMock()))))
        with patch('descargas_app.panel_archive.time.time',return_value=1000):
            await PanelArchive.state(archive,'a'*32,'waiting',125,'Telegram solicitó esperar',telegram_seconds=120)
        call=archive.s.repo.pool.execute.call_args.args
        self.assertEqual(call[1:],('a'*32,'waiting',1000,1125,'Telegram solicitó esperar',120))
        self.assertIn('telegram_pause_started_at',call[0])
        self.assertIn('telegram_pause_until',call[0])

    async def test_single_source_refresh_is_scoped_and_uses_actual_times(self):
        from descargas_app.panel_archive import PanelArchive
        row={'id':'a'*32,'uid':2,'source':-1001,'payload':{'name':'Grupo autorizado','kind':'group','options':{}},
             'enabled':True,'state':'waiting','history_done':False,'scanned':12,'skipped':1,'updated':1000,
             'last_error':'','next_run':1125,'telegram_wait_until':1125,'telegram_pause_started_at':1000,
             'telegram_pause_seconds':120,'telegram_pause_until':1125,'last_saved_at':990,'files':11,
             'photos':10,'videos':1,'gifs':0,'bytes':123}
        archive=N(s=N(bot_id=1,repo=N(decode=lambda x:x,pool=N(fetch=AsyncMock(return_value=[row])))),
             authorized=lambda actor:None,schema=AsyncMock(),scope=AsyncMock(),used=AsyncMock(),limit=1000000)
        with patch('descargas_app.panel_archive.time.time',return_value=1010):
            result=await PanelArchive.listing(archive,1,'a'*32)
        self.assertEqual(archive.s.repo.pool.fetch.call_args.args[1:],(1,1,'a'*32))
        archive.used.assert_not_awaited()
        archive.scope.assert_awaited_once_with(1,2,-1001)
        item=result['items'][0]
        self.assertEqual(item['last_saved_at'],990)
        self.assertEqual(item['telegram_pause_started_at'],1000)
        self.assertEqual(item['telegram_pause_seconds'],120)
        self.assertEqual(item['telegram_pause_until'],1125)
