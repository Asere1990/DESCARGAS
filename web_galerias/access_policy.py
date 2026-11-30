"""Global dispute restrictions: only a signed CUSTOMER-SERVICE release lifts a ban.

The private snapshot is refreshed in a single flight per process, not a
remote query per thumbnail. Stripe receipt/reversal history stays untouched.
"""
import asyncio
import logging
import math
import time
from aiohttp import web
from .customer_bridge import post_signed

_TTL=10
_lock=asyncio.Lock()
_cache=None
_log=logging.getLogger("gallery-access-policy")

def parse_policy(data):
    if data.get("ok") is not True or data.get("scope")!="web":
        raise ValueError("Invalid gallery access policy")
    denied=data.get("blocked")
    releases=data.get("released")
    if not isinstance(denied,list) or not isinstance(releases,dict) or len(denied)>100000:
        raise ValueError("Invalid policy records")
    def uid(value):
        if not isinstance(value,str) or not value.isdigit() or not 0<int(value)<2**63:
            raise ValueError("Invalid policy identity")
        return int(value)
    blocked={uid(x) for x in denied}
    released={}
    for k,v in releases.items():
        if type(v) not in (int,float) or not math.isfinite(v) or v<=0:
            raise ValueError("Invalid manual release")
        key=uid(k)
        if key not in blocked:released[key]=float(v)
    return blocked,released

async def refresh(g,*,force=False):
    global _cache
    t=time.monotonic()
    if not force and _cache and t-_cache[0]<_TTL:
        return _cache
    async with _lock:
        t=time.monotonic()
        if not force and _cache and t-_cache[0]<_TTL:
            return _cache
        try:
            data=await post_signed("access-policy",{},timeout=5)
            blocked,released=parse_policy(data)
            # Only explicitly authorized unbans may retire an older local
            # dispute lock. Original Stripe risk events, receipts and
            # refund blocks are not deleted or modified.
            if released:
                ids=list(released)
                times=[released[x] for x in ids]
                async with g.db().acquire() as conn:
                    async with conn.transaction():
                        await conn.execute("""
                            DELETE FROM wg_web_dispute_blocks b
                            USING unnest($1::bigint[],$2::double precision[]) p(uid,released)
                            WHERE b.uid=p.uid AND b.at<=p.released
                        """,ids,times)
                        await conn.execute("""
                            UPDATE wg_access_blocks b SET blocked=FALSE
                            FROM unnest($1::bigint[],$2::double precision[]) p(uid,released)
                            WHERE b.uid=p.uid AND b.blocked AND b.updated<=p.released
                        """,ids,times)
            grants=data.get("external_grants",{})
            if not isinstance(grants,dict) or len(grants)>100000:
                raise ValueError("Invalid external grants")
            external={}
            for key,expiry in grants.items():
                if not isinstance(key,str) or not key.isdigit() or not 0<int(key)<2**63 or type(expiry) not in (int,float) or not math.isfinite(expiry):
                    raise ValueError("Invalid external grant")
                if int(key) not in blocked:
                    external[int(key)]=expiry
            _cache=(t,blocked,released,external)
            return _cache
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            _log.warning("Gallery dispute policy unavailable (%s)",type(exc).__name__)
            raise web.HTTPServiceUnavailable(text="No se pudo verificar el acceso. Intenta nuevamente.") from None

async def blocked(g,uid,*,force=False):
    snapshot=await refresh(g,force=force)
    return int(uid) in snapshot[1]

async def require(g,uid,*,force=False):
    if await blocked(g,uid,force=force):
        raise web.HTTPForbidden(text="Cuenta restringida. Contacta con soporte.")


async def external_expiry(g,uid):
    snapshot=await refresh(g)
    end=snapshot[3].get(int(uid),0)
    return end if int(uid) not in snapshot[1] and end>time.time() else 0
