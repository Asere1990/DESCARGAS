"""Isolated NUBE scheduler tests. No account, database or network access."""
import ast
import asyncio
import time
import unittest
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock

class SourceDenied(Exception): pass
class Interrupted(Exception): pass

def scheduler():
    tree=ast.parse((Path(__file__).resolve().parents[1]/"web_galerias/nube_import.py").read_text())
    names={"retry_item","tick","run"}
    nodes=[n for n in tree.body if isinstance(n,ast.AsyncFunctionDef) and n.name in names]
    nodes += [n for n in tree.body if isinstance(n,ast.Assign) and any(
        isinstance(t,ast.Name) and t.id=="COPY_PARALLEL" for t in n.targets)]
    env={"asyncio":asyncio,"time":time,"SourceDenied":SourceDenied,"Interrupted":Interrupted}
    exec(compile(ast.Module(body=nodes,type_ignores=[]),"<nube scheduler>","exec"),env)
    return env

class TestScheduler(unittest.IsolatedAsyncioTestCase):
    async def test_parallel_and_independent_retry(self):
        e=scheduler()
        job={"id":"j","lease":"l","scan_due":time.time()+100}
        rows=[{"mid":1,"attempts":0},{"mid":2,"attempts":0}]
        db=NS(fetch=AsyncMock(return_value=rows),execute=AsyncMock())
        g=NS(db=lambda:db)
        e.update(claim=AsyncMock(return_value=job),active=AsyncMock(),scan=AsyncMock())
        started=set()
        both=asyncio.Event()
        async def copy(g,client,job,row):
            started.add(row["mid"])
            if len(started)==2: both.set()
            await asyncio.wait_for(both.wait(),1)
            if row["mid"]==1: raise ValueError("retry")
        e["copy"]=copy
        self.assertTrue(await e["tick"](g,None))
        self.assertEqual(started,{1,2})
        self.assertEqual(db.fetch.call_args.args[-1],2)
        retry,release=db.execute.call_args_list
        self.assertEqual(retry.args[2],1)
        self.assertEqual(release.args[-1],"")
        self.assertLess(abs(release.args[3]-time.time()),2)

    async def test_no_due_job(self):
        e=scheduler()
        e["claim"]=AsyncMock(return_value=None)
        self.assertFalse(await e["tick"](None,None))

    async def test_revocation_stops_job(self):
        e=scheduler()
        job={"id":"j","lease":"l","scan_due":time.time()+100}
        db=NS(fetch=AsyncMock(return_value=[{"mid":1,"attempts":0}]),execute=AsyncMock())
        e.update(claim=AsyncMock(return_value=job),active=AsyncMock(),scan=AsyncMock(),
                 copy=AsyncMock(side_effect=SourceDenied()))
        self.assertTrue(await e["tick"](NS(db=lambda:db),None))
        self.assertIn("state='unavailable'",db.execute.call_args_list[0].args[0])

    async def test_no_wait_while_working(self):
        e=scheduler()
        g=NS(closed=False,ready=True,storage=NS(ready=True))
        class Http:
            async def __aenter__(self): return None
            async def __aexit__(self,*args): pass
        sleeps=[]
        async def sleep(n):
            sleeps.append(n)
            if len(sleeps)==2: g.closed=True
        e.update(enabled=lambda:True,http=Http,schema=AsyncMock(),
                 tick=AsyncMock(side_effect=[True,False]),
                 asyncio=NS(sleep=sleep,CancelledError=asyncio.CancelledError))
        await e["run"](g)
        self.assertEqual(sleeps,[0,2])

if __name__=="__main__": unittest.main()
