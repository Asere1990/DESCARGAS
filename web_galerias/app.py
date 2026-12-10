"""Mini App Web Galerías, montada aparte del panel y la Mini App existentes."""
import asyncio
import base64
import hashlib
import io
import json
import re
import logging
import os
import time
from functools import lru_cache
from pathlib import Path
from aiohttp import web
from PIL import Image, ImageDraw
from .core import GalleryCore,identifier
from .permissions import is_admin
from . import admin,admin_browser,downloads,payments,personal,covers,intro_video,location,user_features,download_plus
from . import broadcasts
from .fast_intro import render_fast_intro

log=logging.getLogger("web-galerias")
ROOT=Path(__file__).resolve().parent

@lru_cache(maxsize=3)
def app_icon(size):
    # Icono propio y neutro para la pantalla de inicio; no contiene datos privados.
    art=Image.new("RGB",(size,size),(14,20,36))
    d=ImageDraw.Draw(art)
    radius=int(size*.19)
    d.rounded_rectangle((int(size*.05),int(size*.05),
                         int(size*.95),int(size*.95)),radius=radius,fill=(28,102,180))
    pad=int(size*.20)
    side=int(size*.24)
    gap=int(size*.07)
    for row in range(2):
        for col in range(2):
            x=pad+col*(side+gap)
            y=pad+row*(side+gap)
            d.rounded_rectangle((x,y,x+side,y+side),radius=int(size*.044),
                                fill=(245,249,255) if row==0 and col==0 else (182,222,250))
    out=io.BytesIO()
    art.save(out,format="PNG")
    return out.getvalue()
HEADERS={
 "Cache-Control":"no-store","X-Content-Type-Options":"nosniff",
 "Referrer-Policy":"no-referrer","X-Robots-Tag":"noindex, nofollow, noarchive",
 "Content-Security-Policy":"default-src 'self'; script-src 'self' https://telegram.org; style-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self' https://*.r2.cloudflarestorage.com; frame-ancestors https://web.telegram.org https://*.telegram.org; base-uri 'none'; form-action 'self'"
}

def intro_page_headers(source):
    """Allow precisely the trusted first-paint button color; never unsafe-inline."""
    # A strict allowlisted set of current public colors; never admit arbitrary
    # operator CSS or weaken the policy with unsafe-inline.
    colors=r"--button:#[0-9a-fA-F]{6};--accent:#[0-9a-fA-F]{6};--bg:#[0-9a-fA-F]{6};--text:#[0-9a-fA-F]{6}"
    match=re.search(r'<html lang="es" style="('+colors+r')"><head>',source)
    if not match:return HEADERS
    digest=base64.b64encode(hashlib.sha256(match.group(1).encode("ascii")).digest()).decode("ascii")
    headers=dict(HEADERS)
    headers["Content-Security-Policy"]=HEADERS["Content-Security-Policy"].replace(
        "style-src 'self';",
        f"style-src 'self' 'unsafe-hashes' 'sha256-{digest}';")
    return headers

class Gallery(GalleryCore):
    async def api(self,request):
        uid=await self.auth(request)
        self.db()
        if request.content_length and request.content_length>450_000:
            raise web.HTTPRequestEntityTooLarge(max_size=450_000,actual_size=request.content_length)
        data=await request.json()
        if not isinstance(data,dict):raise web.HTTPBadRequest(text="Solicitud inválida.")
        op=data.get("op")
        if op=="bootstrap":return await self.bootstrap(uid,data.get("name",""))
        if op=="presence":
            # Heartbeat only from an authenticated, entitled viewer, never
            # from a public/unverified web request or an idle home screen.
            import time
            view=data.get("view")
            if view not in ("library","album","viewer"):
                raise web.HTTPBadRequest(text="Vista no válida.")
            if not await self.entitled(uid):
                raise web.HTTPForbidden(text="Acceso no autorizado.")
            await self.db().execute("""
                INSERT INTO wg_gallery_presence(uid,updated,view)
                VALUES($1,$2,$3) ON CONFLICT(uid) DO UPDATE
                  SET updated=excluded.updated,view=excluded.view""",
                uid,time.time(),view)
            return {"ok":True}
        if op=="checkout":
            from .access_policy import require
            await require(self,uid,force=True)
            if (await self.db().fetchval(
                    "SELECT blocked FROM wg_access_blocks WHERE uid=$1",uid)
                or await self.db().fetchval(
                    "SELECT 1 FROM wg_web_dispute_blocks WHERE uid=$1",uid)):
                raise web.HTTPForbidden(
                    text="Cuenta restringida. Contacta con soporte.")
            return await payments.checkout(self,uid)
        if isinstance(op,str) and op.startswith("admin-"):
            return await admin.admin_op(self,uid,op,data)
        if not await self.entitled(uid):raise web.HTTPForbidden(text="Acceso no autorizado.")
        if op=="folder-order":
            from .folder_order import save
            return await save(self,uid,data.get("kind","public"),data.get("ids"))
        if op=="chat-unread":
            from .customer_bridge import ready as bridge_ready,post_signed
            if is_admin(uid) or not bridge_ready():
                return {"count":0}
            try:
                response=await post_signed("chat-unread",{"telegram_id":uid},timeout=4)
                return {"count":max(0,min(9999,int(response.get("count") or 0)))}
            except Exception as exc:
                log.warning("Customer chat unread temporarily unavailable (%s)",
                            type(exc).__name__)
                return {"count":0}
        if isinstance(op,str) and op.startswith("notices-"):
            return await broadcasts.user_operation(self,uid,op,data)
        if isinstance(op,str) and op.startswith("personal-"):
            return await personal.operation(self,uid,op,data)
        if op in ("offers-link","chat-link"):
            # Signed, read-only deep links from the actual CUSTOMER-SERVICE bot.
            # A Telegram ID supplied by a browser cannot choose another user.
            import re
            from .customer_bridge import ready as bridge_ready,post_signed
            if not bridge_ready():
                raise web.HTTPServiceUnavailable(text="Atención al Cliente no disponible.")
            destination="chat" if op=="chat-link" else "offers"
            try:
                result=await post_signed(op,{"telegram_id":uid},timeout=5)
                url=str(result.get("url") or "")
                if (not re.fullmatch(
                    r"https://t[.]me/[A-Za-z][A-Za-z0-9_]{4,31}"
                    r"(?:/[A-Za-z0-9_]{1,64})?[?]startapp=(?:offers|chat)",url)
                    or not url.endswith("startapp="+destination)):
                    raise ValueError("Invalid Mini App destination")
            except Exception as exc:
                log.warning("Customer Mini App link unavailable (%s)",type(exc).__name__)
                raise web.HTTPServiceUnavailable(text="No se pudo abrir Atención al Cliente.") from None
            response={"url":url}
            # In Swiftgram, opening a bot's t.me?startapp link from inside
            # another Mini App may do nothing, even after HTTP 200.
            # CUSTOMER-SERVICE already navigates to Gallery using a signed
            # initData fragment; offer the symmetrical same-webview path ONLY
            # when this very request was verified with CUSTOMER-SERVICE's bot.
            from .core import _CUSTOMER_BOT_UID
            if _CUSTOMER_BOT_UID.get()==uid:
                from .customer_bridge import endpoint
                base=endpoint().removesuffix("/cubanitas/bridge")
                response["web_url"]=base+"/cubanas"
            return response
        if op=="user-collections":return await user_features.collections(self,uid)
        if op=="progress-save":return await user_features.save_progress(self,uid,data)
        if op=="favorite-set":return await user_features.set_favorite(self,uid,data)
        if op=="favorites-items":return await user_features.items(self,uid,data)
        if op=="items":
            cursor=identifier(data.get("cursor",0),0)
            if not isinstance(data.get("query",""),str):raise web.HTTPBadRequest(text="Consulta incorrecta.")
            token=lambda u,i,k:downloads.temporary_link(self,u,i,k)
            if data.get("collection") is not None:
                return await personal.items(self,uid,data.get("collection"),
                    data.get("query",""),cursor,data.get("kind","all"),token)
            folder=identifier(data.get("folder"))
            return await self.list_items(uid,folder,data.get("query",""),cursor,
                                         token,data.get("kind","all"))
        if op=="locate-media":return await location.locate(self,uid,data)
        if op in ("media-priority","media-status"):
            from . import on_demand
            if op=="media-priority":
                return await on_demand.request(self,uid,data.get("media"))
            return await on_demand.status(self,uid,data.get("media"))
        if op=="media-playback-failed":
            from . import on_demand
            return await on_demand.report_playback_failure(self,uid,data.get("media"))
        if op=="billing-cancel":
            from . import billing_cancel
            return await billing_cancel.cancel(self,uid,data.get("confirm"))
        if op=="quota-plus-checkout":return await download_plus.checkout(self,uid)
        if op=="reserve":return await downloads.reserve(self,uid,data.get("ids"))
        raise web.HTTPNotFound()

def mount(app,service,*,enable_history_import=False):
    g=Gallery(service)
    g.enable_history_import=enable_history_import
    async def page(request):
        content=(ROOT/"index.html").read_text(encoding="utf-8")
        from . import nube_import
        if nube_import.enabled():
            content=content.replace("</head>", '<script defer src="/web-galerias/static/nube-admin.js?v=20261210"></script></head>',1)
            content=content.replace('<details class="card admin-tools-fold admin-feed-section admin-feed-phone">','<div id="wgNubeRoot"></div><details class="card admin-tools-fold admin-feed-section admin-feed-phone">',1)
        if not request.path.rstrip("/").endswith("/admin"):
            content=await render_fast_intro(g,content)
        return web.Response(text=content,content_type="text/html",headers=intro_page_headers(content))
    async def admin_view_page(request):
        # The real, unchanged customer document runs in an isolated iframe.
        # Only signed admin API requests supply the selected user's data.
        content=(ROOT/"index.html").read_text(encoding="utf-8")
        content=content.replace(
            "</head><body>",
            '<link rel="stylesheet" href="/web-galerias/static/admin_account.css?v=real-account-20261112-v1">\n'
            '<script defer src="/web-galerias/static/admin_account.js?v=real-account-20261112-v1"></script>\n'
            "</head><body>",1)
        headers=dict(HEADERS)
        headers["Content-Security-Policy"]=HEADERS["Content-Security-Policy"].replace(
            "frame-ancestors https://web.telegram.org",
            "frame-ancestors 'self' https://web.telegram.org")
        return web.Response(text=content,content_type="text/html",headers=headers)
    async def static(request):
        name=request.match_info["name"]
        if name not in ("app.js","style.css","admin_tools.js","admin_mirror.js","admin_mirror.css","admin_account.js","admin_account.css","broadcast_ui.js","manual_upload.js","interval_import.js","nube-admin.js"):raise web.HTTPNotFound()
        return web.FileResponse(ROOT/name,headers={
            "Cache-Control":"no-cache","X-Content-Type-Options":"nosniff"})
    async def api(request):
        try:
            result=await g.api(request)
            response=web.json_response(result,headers={"Cache-Control":"no-store"})
            if request.get("wg_admin_renew"):
                admin_browser.set_cookie(response,request["wg_admin_renew"])
            return response
        except web.HTTPException:raise
        except Exception as exc:
            log.error("Gallery API request failed (%s)",type(exc).__name__)
            raise web.HTTPServiceUnavailable(text="Operación no disponible. Inténtalo después.") from None
    async def manual_r2_bytes(request):
        # Isolated 16-MiB max relay for administrator uploads when the R2
        # bucket rejects CORS configuration. Never accepts public media.
        uid=await g.auth(request)
        if not is_admin(uid):
            raise web.HTTPForbidden(text="Solo administradores.")
        g.db()
        from . import manual_upload
        result=await manual_upload.receive_bytes(g,uid,request)
        response=web.json_response(result,headers={"Cache-Control":"no-store"})
        if request.get("wg_admin_renew"):
            admin_browser.set_cookie(response,request["wg_admin_renew"])
        return response
    async def login(request):
        g.db()
        return await admin_browser.login(g,request)
    async def logout(request):
        g.db()
        return await admin_browser.logout(g,request)
    async def manifest(request):
        return web.json_response({
            "name":"Web Galerías · Administración",
            "short_name":"Web Galerías",
            "id":"/web-galerias/admin",
            "start_url":"/web-galerias/admin",
            "scope":"/web-galerias/",
            "display":"standalone",
            "background_color":"#0b0d12",
            "theme_color":"#0b0d12",
            "icons":[
                {"src":"/web-galerias/icon/192.png","sizes":"192x192","type":"image/png"},
                {"src":"/web-galerias/icon/512.png","sizes":"512x512","type":"image/png"}]
        },content_type="application/manifest+json",
          headers={"Cache-Control":"public, max-age=600"})
    async def icon(request):
        size=int(request.match_info["size"])
        if size not in (180,192,512):raise web.HTTPNotFound()
        return web.Response(body=app_icon(size),content_type="image/png",
          headers={"Cache-Control":"public, max-age=86400",
                   "X-Content-Type-Options":"nosniff"})
    async def asset(request):
        return await admin.asset(g,request)
    async def public_promo(request):
        return await intro_video.public_promo_status(g,request)
    async def public_gallery_link(request):
        # This endpoint exposes only a public t.me link, never the token.
        public=getattr(service,"public_entry",None)
        details=await public.details(
            getattr(service,"token",""),
            os.getenv("GALERIAS_BOT_TOKENS",""),
        ) if public else {"configured":False,"ready":False,"url":None}
        return web.json_response(details,headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"})
    async def public_gallery_redirect(request):
        public=getattr(service,"public_entry",None)
        link=await public.link(
            getattr(service,"token",""),
            os.getenv("GALERIAS_BOT_TOKENS",""),
        ) if public else None
        if not link:raise web.HTTPServiceUnavailable(text="Entrada pública aún no configurada.")
        # Stable external advertising link: existing posted links do not have
        # to be reissued when the disposable Telegram bot is replaced.
        raise web.HTTPFound(location=link,headers={"Cache-Control":"no-store"})
    async def intro_video_upload(request):
        try:
            result=await intro_video.upload(g,request)
            return web.json_response(result,headers={"Cache-Control":"no-store"})
        except web.HTTPException:raise
        except Exception as exc:
            log.error("Intro video upload failed (%s)",type(exc).__name__)
            raise web.HTTPServiceUnavailable(
                text="No se pudo procesar el video. El anterior permanece intacto.") from None
    async def media(request):
        return await downloads.media(g,request)
    async def cover(request):
        return await covers.serve(g,request)
    async def personal_cover(request):
        return await personal.serve_cover(g,request)
    async def admin_personal_cover(request):
        from .admin_mirror import personal_cover as serve_admin_personal_cover
        return await serve_admin_personal_cover(g,request)
    async def download(request):
        return await downloads.download(g,request)
    async def save_file(request):
        return await downloads.save_file(g,request)
    async def stripe(request):
        return await payments.webhook(g,request)
    async def repair_paid(request):
        from .payment_link_checkout import manual_paid_access_repair
        return await manual_paid_access_repair(g,request)
    async def notices_upload(request):
        result=await broadcasts.upload(g,request)
        return web.json_response(result,headers={"Cache-Control":"no-store"})
    async def notice_media(request):
        return await broadcasts.media(g,request)
    async def token_web_hook(request):
        # Private path for Telegram's authenticated Bot API; never user-facing.
        from . import bot_feed
        return await bot_feed.handle_webhook(g,request)
    app.router.add_get("/web-galerias",page)
    app.router.add_get("/web-galerias/",page)
    app.router.add_get("/web-galerias/admin",page)
    app.router.add_get("/web-galerias/admin/",page)
    app.router.add_get("/web-galerias/admin/view",admin_view_page)
    app.router.add_get("/web-galerias/admin/view/",admin_view_page)
    app.router.add_post("/web-galerias/admin/login",login)
    app.router.add_post("/web-galerias/admin/logout",logout)
    app.router.add_get("/web-galerias/manifest.webmanifest",manifest)
    app.router.add_get("/web-galerias/icon/{size:\\d+}.png",icon)
    app.router.add_get("/web-galerias/static/{name}",static)
    app.router.add_get("/web-galerias/assets/{key}",asset)
    app.router.add_get("/web-galerias/promo.json",public_promo)
    app.router.add_get("/web-galerias/public-entry",public_gallery_link)
    app.router.add_get("/web-galerias/abrir",public_gallery_redirect)
    app.router.add_post("/web-galerias/admin/intro-video",intro_video_upload)
    app.router.add_post("/web-galerias/admin/notice-upload",notices_upload)
    app.router.add_get("/web-galerias/notice-media/{notice}",notice_media)
    app.router.add_post("/web-galerias/api",api)
    app.router.add_put("/web-galerias/admin/manual-r2-bytes/{upload}/{segment}",
                       manual_r2_bytes)
    app.router.add_post("/web-galerias/telegram-feed",token_web_hook)
    app.router.add_get("/web-galerias/media/{item}/{kind:thumb|view}",media)
    app.router.add_get("/web-galerias/cover/{folder}",cover)
    app.router.add_get("/web-galerias/personal-cover/{folder}",personal_cover)
    app.router.add_get("/web-galerias/admin/personal-cover/{folder}",admin_personal_cover)
    app.router.add_get("/web-galerias/download/{ticket}",download)
    app.router.add_get("/web-galerias/file/{item}",save_file)
    app.router.add_post("/web-galerias/stripe",stripe)
    app.router.add_post("/web-galerias/internal/repair-paid",repair_paid)
    async def policy_health(request):
        from .access_policy import refresh
        await refresh(g)
        return web.json_response({"ready":True,"accessPolicy":True},headers={"Cache-Control":"no-store"})
    app.router.add_get("/web-galerias/policy-health",policy_health)
    g.nube_task=None
    async def startup(_):
        g.task=asyncio.create_task(g.setup())
        from . import nube_import
        if nube_import.enabled():
            g.nube_task=asyncio.create_task(nube_import.runner(g))
    async def cleanup(_):
        g.closed=True
        tasks=(g.sync_task,g.priority_task,g.bot_feed_task,g.intro_poster_task,g.customer_bridge_task,
               g.dedupe_task,g.risk_task,g.moderation_task,g.broadcast_task,
               g.media_text_task,g.ocr_task,g.video_diagnostic_task,g.history_import_task,g.interval_import_task,g.nube_task,g.task)
        for task in tasks:
            if task:task.cancel()
        await asyncio.gather(*(t for t in tasks if t),return_exceptions=True)
    app.on_startup.append(startup)
    app.on_cleanup.append(cleanup)
    return g
