import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from telethon import types

spec = importlib.util.spec_from_file_location(
    "panel_video_thumb", Path(__file__).resolve().parents[1] / "descargas_app" / "panel_video_thumb.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
choose = module.best_video_thumbnail


class VideoThumbnailTests(unittest.TestCase):
    def setUp(self):
        self.small = types.PhotoSize(type="s", w=90, h=60, size=1500)
        self.large = types.PhotoSize(type="m", w=320, h=240, size=15000)
        self.tiny = types.PhotoStrippedSize(type="i", bytes=b"small")
        self.video = types.VideoSize(type="v", w=640, h=480, size=20000)
        self.oversized = types.PhotoSize(type="x", w=1280, h=720, size=3 * 1024 * 1024)

    def msg(self, thumbs, spoiler=False):
        return SimpleNamespace(document=SimpleNamespace(thumbs=thumbs),
                               media=SimpleNamespace(spoiler=spoiler))

    def test_largest_usable_static_thumbnail(self):
        self.assertIs(choose(self.msg([self.tiny, self.small, self.large, self.video,
                                       self.oversized]), {"type":"video"}, "key"), self.large)

    def test_progressive_and_cached_still_images(self):
        p = types.PhotoSizeProgressive(type="y", w=480, h=320, sizes=[200, 12000])
        c = types.PhotoCachedSize(type="x", w=640, h=480, bytes=b"jpeg")
        self.assertIs(choose(self.msg([self.small, p, c]), {"type":"video"}, "key"), c)
        self.assertIs(choose(self.msg([self.small, p]), {"type":"video"}, "key"), p)

    def test_preserve_existing_policy_and_fallback(self):
        m = self.msg([self.large])
        self.assertIsNone(choose(m, {"type":"video"}, None))
        self.assertIsNone(choose(m, {"type":"photo"}, "key"))
        self.assertIsNone(choose(self.msg([self.large], True), {"type":"video"}, "key"))
        self.assertIsNone(choose(self.msg([self.tiny, self.video]), {"type":"video"}, "key"))
        self.assertIsNone(choose(self.msg([]), {"type":"video"}, "key"))

    def test_only_video_cache_is_versioned(self):
        root = Path(__file__).resolve().parents[1] / "descargas_app"
        server = (root / "web_panel.py").read_text()
        browser = (root / "panel_web" / "app.js").read_text()
        self.assertIn("best_video_thumbnail(m,info,cache_key)", server)
        self.assertIn("digest('panel-video-thumb-v2',cache_key)", server)
        self.assertIn("thumb=thumb_size", server)
        self.assertIn("...(info.type==='video'?['video-thumb-v2']:[])", browser)

if __name__ == "__main__":
    unittest.main()
