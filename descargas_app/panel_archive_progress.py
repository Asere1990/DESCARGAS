"""Low-priority counts from Telegram's gallery, never a history or file scan."""
import asyncio
import logging
import time
from collections import OrderedDict

from telethon import errors, functions, types

LOG = logging.getLogger(__name__)
FILTERS = {
    "photos": types.InputMessagesFilterPhotos,
    "videos": types.InputMessagesFilterVideo,
    "gifs": types.InputMessagesFilterGif,
    "documents": types.InputMessagesFilterDocument,
}
REFRESH_SECONDS = 300
STALE_SECONDS = 1800
RETRY_SECONDS = 120
MIN_REQUEST_GAP = 30
MAX_CACHED_SOURCES = 1024


class ArchiveGalleryCounters:
    def __init__(self):
        self._sources = OrderedDict()
        self._next_call = 0.0

    @staticmethod
    def _key(row):
        return (row["id"], row["actor"], row["uid"], row["source"], row["generation"])

    def cached(self, row):
        entry = self._sources.get(self._key(row))
        if entry is None or entry[1] is None or time.monotonic() - entry[2] > STALE_SECONDS:
            return None
        return entry[1]

    async def refresh(self, row, client, entity):
        now = time.monotonic()
        key = self._key(row)
        due, old, checked = self._sources.get(key, (0, None, 0))
        if now < due or now < self._next_call:
            return
        # One request for all four native gallery counters, using the existing
        # authorized session. Do not queue another session or fetch media.
        self._next_call = now + MIN_REQUEST_GAP
        try:
            async with asyncio.timeout(3):
                replies = await client(functions.messages.GetSearchCountersRequest(
                    peer=entity, filters=[cls() for cls in FILTERS.values()],
                ))
            by_filter = {type(entry.filter): entry for entry in replies}
            counts, approximate = {}, []
            for name, cls in FILTERS.items():
                entry = by_filter.get(cls)
                n = getattr(entry, "count", None)
                if type(n) is int and n >= 0:
                    counts[name] = n
                    if getattr(entry, "inexact", False):
                        approximate.append(name)
            if not counts:
                raise ValueError("Empty gallery counters")
            checked = time.monotonic()
            entry = (checked + REFRESH_SECONDS, {
                **counts, "approximate": approximate, "checked_at": time.time(),
            }, checked)
        except errors.FloodWaitError as exc:
            self._next_call = time.monotonic() + max(RETRY_SECONDS, exc.seconds + 5)
            entry = (self._next_call, old, checked)
        except Exception as exc:
            # Counting is optional. Never change archive state, cursor or retry
            # policy because a gallery counter is temporarily unavailable.
            LOG.debug("Archive gallery counts unavailable (%s)", type(exc).__name__)
            entry = (time.monotonic() + RETRY_SECONDS, old, checked)
        self._sources[key] = entry
        self._sources.move_to_end(key)
        if len(self._sources) > MAX_CACHED_SOURCES:
            self._sources.popitem(last=False)
