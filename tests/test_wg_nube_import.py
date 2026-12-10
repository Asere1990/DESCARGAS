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


import sys
import types
import uuid
import httpx
import asyncpg
from unittest.mock import AsyncMock

@unittest.skipUnless(os.getenv("NUBE_TEST_DATABASE"),"synthetic database not configured")
class TransferTests(unittest.IsolatedAsyncioTestCase):
    async def test_full_synthetic_transfer_and_revocation(self):
        pool=await asyncpg.create_pool(os.environ["NUBE_TEST_DATABASE"],min_size=1,max_size=2)
        try:
            await pool.execute("""CREATE TABLE wg_folders(id BIGINT PRIMARY KEY,name TEXT,active BOOLEAN);
                INSERT INTO wg_folders VALUES(1,'Synthetic',TRUE);
                CREATE TABLE wg_folder_sources(source_folder BIGINT);
                CREATE TABLE wg_media(id BIGSERIAL PRIMARY KEY,folder BIGINT,message BIGINT,kind TEXT,mime TEXT,
                  filename TEXT,size BIGINT,date DOUBLE PRECISION,label TEXT,search_text TEXT,grouped TEXT,
                  thumb_key TEXT,file_key TEXT,state TEXT,created DOUBLE PRECISION,source_type TEXT,UNIQUE(folder,message))""")
            g=types.SimpleNamespace(db=lambda:pool,ready=True,storage=types.SimpleNamespace(ready=True),closed=False)
            group="a"*32; original=b"\xff\xd8\xff\x01\x02\x03\x04\x05"; thumb=b"\xff\xd8\xff\x06"
            objects={};uploads={};revoked=False
            async def head(g,key):
                return {"ContentLength":len(objects[key])} if key in objects else None
            async def s3(g,method,**args):
                key=args["Key"]
                if method=="create_multipart_upload":
                    ident=uuid.uuid4().hex;uploads[ident]={};return {"UploadId":ident}
                if method=="upload_part":
                    uploads[args["UploadId"]][args["PartNumber"]]=args["Body"];return {"ETag":"part"}
                if method=="complete_multipart_upload":
                    parts=uploads.pop(args["UploadId"]);objects[key]=b"".join(parts[i] for i in sorted(parts));return {}
                if method=="abort_multipart_upload":
                    uploads.pop(args["UploadId"],None);return {}
                if method=="put_object":
                    objects[key]=args["Body"];return {}
                raise AssertionError(method)
            def transport(request):
                self.assertEqual(request.url.host,"only.cubanas.net")
                self.assertEqual(request.headers["X-Nube-Destination"],"web-galerias")
                self.assertEqual(request.headers["X-Nube-Actor"],"42")
                if revoked:return httpx.Response(403)
                op=request.url.path.split("/")[-1]
                if op=="catalog":return httpx.Response(200,json={"items":[{"id":group,"name":"Synthetic"}]})
                self.assertEqual(request.url.params["archive"],group)
                if op=="items":return httpx.Response(200,json={"items":[{"id":"1","size":len(original),"mime":"image/jpeg","name":"test.jpg","caption":"Synthetic","thumb":True}],"next":None})
                if op=="thumb":return httpx.Response(200,headers={"Content-Type":"image/jpeg","Content-Length":str(len(thumb))},stream=httpx.ByteStream(thumb))
                if request.method=="HEAD":return httpx.Response(200,headers={"Content-Length":str(len(original))})
                self.assertEqual(request.headers["Range"],"bytes=0-7")
                return httpx.Response(206,headers={"Content-Range":"bytes 0-7/8","Content-Length":"8"},stream=httpx.ByteStream(original))
            # The production module's existing search normalizer is unrelated to transfer.
            original_package=module.__package__;module.__package__="web_galerias"
            try:
                with patch.dict(os.environ,{"NUBE_ENABLED":"1","NUBE_DATOS_KEY":"a"*64},clear=False), \
                     patch.object(module,"head",head),patch.object(module,"s3",s3), \
                     patch.dict(sys.modules,{"web_galerias.core":types.SimpleNamespace(normal=lambda value:value.lower())}):
                    await module.schema(g)
                    with patch.object(module,"catalog",AsyncMock(return_value=[{"id":group,"name":"Synthetic"}])):
                        result=await module.operation(g,42,"admin-nube-start",{"system":"datos","items":[{"archive":group,"folder":"1"}],"publication_authorized":True})
                    self.assertEqual(result,{"ok":True})
                    async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
                        await module.tick(g,client)
                        row=await pool.fetchrow("SELECT * FROM wg_media")
                        self.assertIsNotNone(row)
                        self.assertEqual(row["state"],"ready")
                        self.assertEqual(row["label"],"Synthetic")
                        self.assertEqual(objects[row["file_key"]],original)
                        self.assertEqual(objects[row["thumb_key"]],thumb)
                        await pool.execute("UPDATE wg_nube_jobs SET next_at=0,scan_due=0")
                        await module.tick(g,client)
                        self.assertEqual(await pool.fetchval("SELECT count(*) FROM wg_media"),1)
                        revoked=True
                        await pool.execute("UPDATE wg_nube_jobs SET next_at=0,scan_due=0")
                        await module.tick(g,client)
                        self.assertEqual(await pool.fetchval("SELECT state FROM wg_nube_jobs"),"authorization")
                        self.assertEqual(await pool.fetchval("SELECT count(*) FROM wg_media"),1)
            finally:module.__package__=original_package
        finally:await pool.close()

if __name__=="__main__":unittest.main()
