import unittest
from unittest.mock import patch
from aiohttp import web
from descargas_app.nube_export import clean_record, destination_key, grant_digest, number

class NubeExportTests(unittest.TestCase):
    def test_token_shape(self):
        self.assertEqual(len(grant_digest("a"*64)), 64)
        for bad in ("", "a"*63, "x"*64, None):
            with self.assertRaises(web.HTTPUnauthorized):
                grant_digest(bad)

    def test_config_fails_closed(self):
        with patch.dict("os.environ", {}, clear=True):
            self.assertIsNone(destination_key("cubavision"))
            self.assertIsNone(destination_key("anything"))
        with patch.dict("os.environ", {"NUBE_CUBAVISION_KEY": "a"*48}, clear=True):
            self.assertEqual(destination_key("cubavision"), "a"*48)
            self.assertIsNone(destination_key("web-galerias"))

    def test_record_does_not_leak_credentials(self):
        item = dict(id=7, kind="photo", size=100, grouped=9, caption="test",
                    sender="private", object_key="private", session="private", token="private")
        self.assertEqual(clean_record(item), dict(id="7", kind="photo", size=100, caption="test", album_id="9"))

    def test_positive_message_id(self):
        self.assertEqual(number("0", True), 0)
        for invalid in ("0", "-1", "1.0", "2147483648", "abc"):
            with self.assertRaises(web.HTTPBadRequest):
                number(invalid)

if __name__ == "__main__":
    unittest.main()
