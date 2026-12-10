import importlib.util
from pathlib import Path
import unittest
from unittest.mock import AsyncMock, MagicMock, patch
from aiohttp import web
from multidict import MultiDict
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
import time

# Load the standalone module without importing the bot runtime.
spec = importlib.util.spec_from_file_location("nube_export", Path(__file__).resolve().parents[1]/"descargas_app"/"nube_export.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
clean_record, destination_key, grant_digest, number = module.clean_record, module.destination_key, module.grant_digest, module.number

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
        with patch.dict("os.environ", {"NUBE_CUBAVISION_PUBLIC_KEY": "a"*64}, clear=True):
            self.assertEqual(destination_key("cubavision"), "a"*64)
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

class AccessTests(unittest.IsolatedAsyncioTestCase):
    def setup_export(self):
        panel = MagicMock()
        panel.panel_archive.source_row = AsyncMock()
        panel.s.bot_id = 8
        panel.s.repo.pool.fetchrow = AsyncMock()
        panel.s.repo.pool.fetch = AsyncMock()
        panel.s.repo.pool.execute = AsyncMock()
        return module.NubeExport(panel)

    async def test_other_account_denied(self):
        export = self.setup_export()
        export.archive.source_row.return_value = {"uid": 42}
        with self.assertRaises(web.HTTPForbidden):
            await export.owner_row(43, "b"*32)

    async def test_grant_required(self):
        export = self.setup_export()
        export.service.repo.pool.fetchrow.return_value = None
        request = MagicMock()
        request.query = {"archive": "b"*32}
        with self.assertRaises(web.HTTPForbidden):
            await export.authenticate(request, "cubavision", 42)
        export.archive.source_row.assert_not_awaited()

    async def test_catalog_filters_other_account(self):
        export = self.setup_export()
        export.service.repo.pool.fetch.return_value = [{"archive_id":"a"*32},{"archive_id":"b"*32}]
        export.archive.source_row.side_effect = [{"uid":42,"payload":b"x"},{"uid":43,"payload":b"y"}]
        export.service.repo.decode.return_value = {"name":"Owned"}
        groups = await export.catalog("cubavision", 42)
        self.assertEqual(groups,[{"id":"a"*32,"name":"Owned"}])

    def test_destination_identity_bound_to_key(self):
        export = self.setup_export()
        export.archive.storage.system="datos"
        key=Ed25519PrivateKey.generate()
        public=key.public_key().public_bytes_raw().hex()
        req=MagicMock()
        req.method="GET"
        req.match_info={"op":"catalog"}
        req.query=MultiDict()
        stamp=str(int(time.time()))
        nonce="a"*32
        message="\n".join(("nube-export-v2","datos","cubavision","GET","catalog","42",stamp,nonce,"","","",""))
        req.headers={"X-Nube-Destination":"cubavision","X-Nube-Actor":"42",
                     "X-Nube-Time":stamp,"X-Nube-Nonce":nonce,
                     "X-Nube-Signature":key.sign(message.encode("ascii")).hex()}
        with patch.dict("os.environ",{"NUBE_CUBAVISION_PUBLIC_KEY":public},clear=True):
            self.assertEqual(export.trusted_destination(req),("cubavision",42))
            req.headers["X-Nube-Actor"]="43"
            with self.assertRaises(web.HTTPUnauthorized):
                export.trusted_destination(req)
            req.headers["X-Nube-Actor"]="42"
            req.headers["X-Nube-Destination"]="web-galerias"
            with self.assertRaises(web.HTTPUnauthorized):
                export.trusted_destination(req)

if __name__ == "__main__":
    unittest.main()
