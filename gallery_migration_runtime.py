"""Isolated gallery deployment: verification never starts production code or tasks."""
import asyncio
import json
import os
import ssl
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode
from aiohttp import web
import asyncpg
from cryptography.fernet import Fernet

DBS = {
    "dpg-dbb957gn74is73bmn040-a": "descargas_db",
    "dpg-dbfoigec6qcc73f3jmq0-a": "descargas_db_datos",
}

def normalize_database(value, expected):
    url = urlsplit(value)
    if url.scheme not in ("postgres", "postgresql") or url.path != "/" + expected:
        raise ValueError("database identity mismatch")
    dbid = next((k for k,v in DBS.items() if v == expected), None)
    host = url.hostname or ""
    allowed = (dbid, dbid[:-2], dbid + ".virginia-postgres.render.com")
    if host not in allowed:
        raise ValueError("unexpected database host")
    netloc = url.netloc
    if host != allowed[-1]:
        netloc = netloc[:netloc.rfind(host)] + allowed[-1] + netloc[netloc.rfind(host)+len(host):]
    query = dict(parse_qsl(url.query, keep_blank_values=True))
    query.update(sslmode="verify-full", sslrootcert="/etc/ssl/certs/ca-certificates.crt")
    return urlunsplit((url.scheme,netloc,url.path,urlencode(query),""))

def prepare_db_environment():
    for key, expected in (
        ("DATABASE_URL", "descargas_db"),
        ("DATOS_DB", "descargas_db_datos"),
        ("GALERIAS_DATOS_DATABASE_URL", "descargas_db_datos"),
    ):
        if os.environ.get(key):
            os.environ[key] = normalize_database(os.environ[key], expected)

async def source_check(key, expected, cipher_key, check_gallery=False):
    url = os.environ.get(key, "")
    cipher = os.environ.get(cipher_key, "")
    if not url or not cipher:
        return {"ok": False, "reason": "missing_configuration"}
    try:
        Fernet(cipher.encode())  # Validate format only; never read linked session contents.
        conn = await asyncpg.connect(normalize_database(url, expected), timeout=15)
        try:
            async with conn.transaction(readonly=True):
                count = await conn.fetchval("SELECT count(*) FROM public.descarga_accounts")
                result = {"ok": True, "account_rows": count}
                if check_gallery:
                    tables = ("wg_folders","wg_media","wg_users","wg_subscriptions","wg_link_subscriptions")
                    result["gallery_tables"] = {}
                    for name in tables:
                        exists = await conn.fetchval("SELECT to_regclass($1) IS NOT NULL", "public." + name)
                        result["gallery_tables"][name] = bool(exists)
                    result["ok"] = all(result["gallery_tables"].values())
                return result
        finally:
            await conn.close()
    except Exception as exc:
        return {"ok": False, "error_type": type(exc).__name__}

async def bot_check(key):
    import aiohttp
    token = os.environ.get(key, "")
    if not token:
        return {"ok": False, "reason": "missing_configuration"}
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12)) as session:
            async with session.get("https://api.telegram.org/bot" + token + "/getMe") as r:
                body = await r.json()
                return {"ok": r.status == 200 and body.get("ok") is True and
                        body.get("result", {}).get("is_bot") is True}
    except Exception as exc:
        return {"ok": False, "error_type": type(exc).__name__}

def payment_check():
    from urllib.parse import urlsplit
    expected = {
        "GALERIAS_STRIPE_PRICE_ID": "price_1UaHxOKjV2vzEefKTAdGJZej",
        "GALERIAS_STRIPE_PAYMENT_LINK_ID": "plink_1UaHxeKjV2vzEefKyFVwXM99",
        "GALERIAS_PLUS_PRICE": "price_1Ub0KuKjV2vzEefKXkj5t1bF",
        "GALERIAS_PLUS_LINK": "plink_1Ub0L3KjV2vzEefK47bPdXt2",
    }
    base_ok = all(os.getenv(k) == expected[k] for k in (
        "GALERIAS_STRIPE_PRICE_ID","GALERIAS_STRIPE_PAYMENT_LINK_ID"))
    plus_ok = all(os.getenv(k) == expected[k] for k in (
        "GALERIAS_PLUS_PRICE","GALERIAS_PLUS_LINK"))
    base_ok = base_ok and urlsplit(os.getenv("GALERIAS_STRIPE_PAYMENT_LINK_URL","")).hostname == "buy.stripe.com"
    plus_ok = plus_ok and urlsplit(os.getenv("GALERIAS_PLUS_URL","")).hostname == "buy.stripe.com"
    signature_configured = os.getenv("GALERIAS_STRIPE_WEBHOOK_SECRET","").startswith("whsec_")
    return {"ok": bool(base_ok and plus_ok and signature_configured),
            "base": bool(base_ok), "plus": bool(plus_ok),
            "signature_configured": signature_configured}

async def verify(request):
    # No imports of the production application, no Telegram client, no Stripe calls,
    # no database schema changes, no storage writes, no webhook changes.
    from web_galerias.storage import PrivateStorage
    primary, datos = await asyncio.gather(
        source_check("DATABASE_URL","descargas_db","DESCARGAS_SESSION_KEY",True),
        source_check(
            "DATOS_DB" if os.getenv("DATOS_DB") else "GALERIAS_DATOS_DATABASE_URL",
            "descargas_db_datos",
            "DATOS_KEY" if os.getenv("DATOS_KEY") else "GALERIAS_DATOS_SESSION_KEY",
        ),
    )
    r2 = {"ok": False}
    try:
        storage = PrivateStorage()
        if storage.ready and storage.bucket == "galeria":
            await asyncio.wait_for(asyncio.to_thread(storage._client().head_bucket, Bucket=storage.bucket), timeout=15)
            r2 = {"ok": True}
    except Exception as exc:
        r2 = {"ok": False, "error_type": type(exc).__name__}
    bot_feed, bot_public = await asyncio.gather(bot_check("TOKEN_WEB"), bot_check("TOKEN_NUEVO"))
    payment = payment_check()
    ok = primary["ok"] and datos["ok"] and r2["ok"] and bot_feed["ok"] and bot_public["ok"] and payment["ok"]
    return web.json_response({"ok":ok,"read_only":True,"descargas":primary,"datos":datos,"r2":r2,
                              "bot_feed":bot_feed,"bot_public":bot_public,"payments":payment},
                             status=200 if ok else 503,headers={"Cache-Control":"no-store"})

if __name__ == "__main__":
    mode = os.getenv("CF_MIGRATION_MODE","staged")
    if mode == "verify":
        app = web.Application()
        app.router.add_get("/__migration/check", verify)
    elif mode == "live" and os.getenv("WG_CUTOVER_CONFIRMED") == "1":
        prepare_db_environment()
        origin = os.environ["WG_PUBLIC_ORIGIN"].rstrip("/")
        if origin != "https://web-galerias.asainz1990.workers.dev":
            raise RuntimeError("Unexpected gallery origin")
        os.environ["RENDER_EXTERNAL_URL"] = origin
        # Only enabled by an explicit, separately verified cutover.
        from galerias_standalone import app
    else:
        app = web.Application()
        async def staged(request):
            return web.json_response({"mode":"staged","ready":False},status=503)
        app.router.add_get("/healthz",staged)
    web.run_app(app,host="0.0.0.0",port=10000,access_log=None)
