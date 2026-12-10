import importlib.util
import base64
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
import sys
import types
from pathlib import Path
import unittest
from unittest.mock import patch, AsyncMock, MagicMock
import uuid

# Stub only unrelated gallery authorization and schema modules; no services
# or credentials are needed for this isolated test.
pkg=types.ModuleType("wg_nube_test")
pkg.__path__=[]
manual=types.ModuleType("wg_nube_test.manual_upload")
manual.schema=AsyncMock()
permissions=types.ModuleType("wg_nube_test.permissions")
permissions.is_admin=lambda uid: uid==42
with patch.dict(sys.modules,{"wg_nube_test":pkg,"wg_nube_test.manual_upload":manual,
                            "wg_nube_test.permissions":permissions}):
    spec=importlib.util.spec_from_file_location("wg_nube_test.nube_import",
        Path(__file__).resolve().parents[1]/"web_galerias"/"nube_import.py")
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

class Records(unittest.TestCase):
    def test_opt_in(self):
        with patch.dict("os.environ",{},clear=True):
            self.assertFalse(module.enabled())
        with patch.dict("os.environ",{"NUBE_ENABLED":"1"},clear=True):
            self.assertTrue(module.enabled())
    def test_archive_id(self):
        self.assertTrue(module.valid_archive("a"*32))
        for invalid in ("../a","",None,"x"*32):
            self.assertFalse(module.valid_archive(invalid))
    def test_valid_record_and_album(self):
        item=module.record({"id":"12","size":5000,"mime":"image/jpeg","kind":"photo",
                            "name":"../test","album_id":"123","caption":"hello","thumb":True})
        self.assertEqual(item["name"],".._test.jpg")
        self.assertEqual(item["caption"],"hello")
        self.assertEqual(item["album"],"123")
        job={"id":uuid.uuid4()}
        a,b=module.keys(job,{"mid":12,"meta":item})
        self.assertTrue(a.endswith("/12/original.jpg"))
        self.assertTrue(b.endswith("/12/thumb.jpg"))
        self.assertEqual(module.grouped(job,item),module.grouped(job,item))
        self.assertNotEqual(module.grouped({"id":uuid.uuid4()},item),module.grouped(job,item))
    def test_reject_unexpected_type_and_size(self):
        for bad in ({"mime":"text/html","kind":"photo","size":10},
                    {"mime":"video/mp4","kind":"video","size":module.MAX_BYTES+1},
                    {"mime":"image/jpeg","kind":"video","size":10}):
            with self.assertRaises(ValueError):
                module.record({"id":1,**bad})
    def test_no_redirect_or_untrusted_origin(self):
        key=Ed25519PrivateKey.generate()
        private=base64.b64encode(key.private_bytes(serialization.Encoding.DER,serialization.PrivateFormat.PKCS8,serialization.NoEncryption())).decode()
        with patch.dict("os.environ",{"NUBE_SIGNING_KEY":private},clear=True):
            url,kw=module.request_args("datos",42,"file",archive="b"*32,id="2")
            self.assertEqual(url,"https://only.cubanas.net/nube/v1/file")
            self.assertEqual(kw["headers"]["X-Nube-Actor"],"42")
            self.assertEqual(kw["headers"]["X-Nube-Destination"],"web-galerias")
            h=kw["headers"]
            msg="\n".join(("nube-export-v2","datos","web-galerias","GET","file","42",h["X-Nube-Time"],h["X-Nube-Nonce"],"b"*32,"","2",""))
            key.public_key().verify(bytes.fromhex(h["X-Nube-Signature"]),msg.encode())
    def test_denied(self):
        r=MagicMock();r.status_code=403
        with self.assertRaises(module.SourceDenied):
            module.check_response(r)

class Access(unittest.IsolatedAsyncioTestCase):
    async def test_unprivileged_denied_even_config(self):
        with self.assertRaises(module.web.HTTPForbidden):
            await module.operation(MagicMock(),99,"admin-nube-config",{})
    async def test_disabled_config_no_db(self):
        g=MagicMock()
        with patch.dict("os.environ",{},clear=True):
            self.assertEqual(await module.operation(g,42,"admin-nube-config",{}),{"enabled":False})
        g.db.assert_not_called()

if __name__=="__main__":
    unittest.main()
