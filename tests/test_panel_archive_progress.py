import asyncio
import importlib.util
import os
import unittest
from pathlib import Path
from unittest.mock import patch

from telethon import errors, functions, types

path = Path(os.environ.get("ARCHIVE_PROGRESS_HELPER",
                          Path(__file__).resolve().parents[1] / "descargas_app" / "panel_archive_progress.py"))
spec = importlib.util.spec_from_file_location("panel_archive_progress", path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class Clock:
    t = 100.0

    def now(self):
        return self.t


class ArchiveGalleryTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.clock = Clock()
        self.row = dict(id="fixture", actor=11, uid=22, source=-33, generation=1)
        self.cache = mod.ArchiveGalleryCounters()
        self.requests = []

    async def gallery(self, req):
        self.requests.append(req)
        self.assertIsInstance(req, functions.messages.GetSearchCountersRequest)
        self.assertEqual(set(map(type, req.filters)), set(mod.FILTERS.values()))
        return [
            types.messages.SearchCounter(filter=types.InputMessagesFilterVideo(), count=300, inexact=True),
            types.messages.SearchCounter(filter=types.InputMessagesFilterDocument(), count=78),
            types.messages.SearchCounter(filter=types.InputMessagesFilterPhotos(), count=900),
            types.messages.SearchCounter(filter=types.InputMessagesFilterGif(), count=0),
        ]

    async def test_one_native_call_and_exact_scope(self):
        with patch.object(mod.time, "monotonic", self.clock.now):
            await self.cache.refresh(self.row, self.gallery, types.InputPeerChat(chat_id=33))
            entry = self.cache.cached(self.row)
            self.assertEqual(entry["photos"], 900)
            self.assertEqual(entry["videos"], 300)
            self.assertEqual(entry["gifs"], 0)
            self.assertEqual(entry["documents"], 78)
            self.assertEqual(entry["approximate"], ["videos"])
            self.assertIsNone(self.cache.cached(dict(self.row, generation=2)))
            self.assertIsNone(self.cache.cached(dict(self.row, actor=99)))
            for _ in range(6):
                await self.cache.refresh(self.row, self.gallery, types.InputPeerChat(chat_id=33))
            self.assertEqual(len(self.requests), 1)
            self.clock.t += mod.REFRESH_SECONDS + 1
            await self.cache.refresh(self.row, self.gallery, types.InputPeerChat(chat_id=33))
            self.assertEqual(len(self.requests), 2)

    async def test_missing_counter_is_not_zero(self):
        async def partial(req):
            return [types.messages.SearchCounter(filter=types.InputMessagesFilterPhotos(), count=0)]
        await self.cache.refresh(self.row, partial, types.InputPeerChat(chat_id=33))
        self.assertEqual(self.cache.cached(self.row)["photos"], 0)
        self.assertNotIn("videos", self.cache.cached(self.row))

    async def test_failure_preserves_prior_counts_and_defers(self):
        async def flood(req):
            self.requests.append(req)
            raise errors.FloodWaitError(req, 123)
        with patch.object(mod.time, "monotonic", self.clock.now):
            await self.cache.refresh(self.row, self.gallery, types.InputPeerChat(chat_id=33))
            self.clock.t += mod.REFRESH_SECONDS + 1
            await self.cache.refresh(self.row, flood, types.InputPeerChat(chat_id=33))
            self.assertEqual(self.cache.cached(self.row)["photos"], 900)
            self.clock.t += 30
            await self.cache.refresh(dict(self.row, id="another"), self.gallery, types.InputPeerChat(chat_id=33))
            self.assertEqual(len(self.requests), 2)
            self.clock.t += mod.STALE_SECONDS
            self.assertIsNone(self.cache.cached(self.row))

    async def test_counter_error_does_not_raise_to_backup(self):
        async def unavailable(req):
            raise RuntimeError("test")
        await self.cache.refresh(self.row, unavailable, types.InputPeerChat(chat_id=33))
        self.assertIsNone(self.cache.cached(self.row))


if __name__ == "__main__":
    unittest.main()
