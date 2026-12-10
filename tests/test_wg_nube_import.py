import importlib.util
import os
from pathlib import Path
import unittest
from unittest.mock import patch, MagicMock
from aiohttp import web

spec=importlib.util.spec_from_file_location("nube_import",Path(__file__).resolve().parents[1]/"web_galerias"/"nube_import.py")
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)

class NubeImportTests(unittest.TestCase):
    def test_explicit_opt_in(self):
        with patch.dict(os.environ,{},clear=True):self.assertFalse(module.enabled())
        with patch.dict(os.environ,{"NUBE_ENABLED":"1"},clear=True):self.assertTrue(module.enabled())
    def test_record_validation(self):
        self.assertEqual(module.parse_record({"id":"2","size":8,"mime":"image/jpeg","name":"x.jpg","thumb":True})["id"],2)
        for bad in ({"id":"0","size":8,"mime":"image/jpeg"},{"id":"1","size":0,"mime":"image/jpeg"},{"id":"1","size":8,"mime":"text/html"},{"id":"1","size":4294967297,"mime":"video/mp4"}):
            with self.assertRaises(module.NubeError):module.parse_record(bad)
    def test_exact_range_required(self):
        module.verify_range(206,{"content-range":"bytes 0-7/16","content-length":"8"},0,8,16)
        for status,headers in [(200,{}),(206,{"content-range":"bytes 8-15/16","content-length":"8"}),(206,{"content-range":"bytes 0-7/16","content-length":"7"})]:
            with self.assertRaises(module.NubeError):module.verify_range(status,headers,0,8,16)
    def test_key_and_destination_actor(self):
        with patch.dict(os.environ,{"NUBE_DATOS_KEY":"a"*48},clear=True):
            h=module.headers({"system":"datos","actor":42})
            self.assertEqual(h["X-Nube-Actor"],"42")
            self.assertEqual(h["X-Nube-Destination"],"web-galerias")
            with self.assertRaises(module.NubeError):module.headers({"system":"descargas","actor":42})
            with self.assertRaises(module.NubeError):module.headers({"system":"datos","actor":0})
    def test_no_grant_or_unknown_source(self):
        with patch.dict(os.environ,{},clear=True):
            for system in ("datos","https://other.invalid"):
                with self.assertRaises(module.NubeError):module.headers({"system":system,"actor":42})

class FeatureGateTests(unittest.IsolatedAsyncioTestCase):
    async def test_disabled_does_not_access_database(self):
        g=MagicMock()
        with patch.dict(os.environ,{},clear=True):
            with self.assertRaises(web.HTTPServiceUnavailable):
                await module.operation(g,42,"admin-nube-jobs",{})
        g.db.assert_not_called()

if __name__=="__main__":unittest.main()
