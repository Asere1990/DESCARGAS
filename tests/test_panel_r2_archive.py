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


class OriginalDownloadTests(unittest.IsolatedAsyncioTestCase):
    async def test_original_uses_normal_download_and_validates_real_size(self):
        from pathlib import Path
        from descargas_app.panel_archive import download_original
        media=N(file=N(size=7),document=None)
        async def download(message,file,progress_callback):
            self.assertIs(message,media)
            Path(file).write_bytes(b'original')
            await progress_callback(8,8)
            return file
        async def upload(key,mime,chunks,limit,expected):
            self.assertEqual(expected,8)
            self.assertEqual(b''.join([c async for c in chunks]),b'original')
            return 8
        client=N(download_media=AsyncMock(side_effect=download))
        storage=N(upload=AsyncMock(side_effect=upload))
        self.assertEqual(await download_original(client,media,100,AsyncMock(),AsyncMock(),storage,'test','image/jpeg'),8)
        client.download_media.assert_awaited_once()
    async def test_incomplete_original_is_not_uploaded(self):
        from pathlib import Path
        from descargas_app.panel_archive import download_original,ArchiveTransferError
        media=N(file=N(size=8),document=N(size=8))
        async def download(message,file,progress_callback):
            Path(file).write_bytes(b'bad')
            await progress_callback(3,8)
            return file
        storage=N(upload=AsyncMock())
        with self.assertRaises(ArchiveTransferError):
            await download_original(N(download_media=download),media,100,AsyncMock(),AsyncMock(),storage,'test','video/mp4')
        storage.upload.assert_not_awaited()
