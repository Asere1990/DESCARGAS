"""Choose a bounded static Telegram video thumbnail; never fetch the original."""
from telethon import types

MAX_PREVIEW_BYTES = 2 * 1024 * 1024


def best_video_thumbnail(message, info, cache_key):
    # Only enhance the same ordinary group/channel media already eligible for
    # the private thumbnail cache. Keep paid, expiring, protected, private and
    # deliberately obscured media on the existing path.
    if not cache_key or info.get("type") != "video":
        return None
    if getattr(getattr(message, "media", None), "spoiler", False):
        return None
    candidates = []
    for thumb in getattr(getattr(message, "document", None), "thumbs", None) or ():
        if not isinstance(thumb, (types.PhotoSize, types.PhotoCachedSize, types.PhotoSizeProgressive)):
            continue
        w, h = thumb.w, thumb.h
        if not (0 < w <= 4096 and 0 < h <= 4096 and w * h <= 4194304):
            continue
        if isinstance(thumb, types.PhotoCachedSize):
            size = len(thumb.bytes)
        elif isinstance(thumb, types.PhotoSizeProgressive):
            size = max(thumb.sizes, default=0)
        else:
            size = thumb.size
        if 0 < size <= MAX_PREVIEW_BYTES:
            candidates.append((w * h, min(w, h), size, thumb))
    return max(candidates, key=lambda item: item[:3])[-1] if candidates else None
