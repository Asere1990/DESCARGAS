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
