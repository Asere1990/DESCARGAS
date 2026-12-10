"""Acciones administrativas y editor visual de Web Galerías, solo admins.txt."""
import asyncio
import base64
import io
import json
import re
import time
from aiohttp import web
from .permissions import is_admin,is_tester
from . import moderation
from .core import DEFAULTS,ASSET_MIME,MAX_ASSET,identifier
from .covers import ALLOWED_MIME,MAX_UPLOAD,optimized_cover,temporary_cover
from . import folder_sources

async def linked_source_account(g, uid, system="descargas"):
    """Validate the intended registry, with no cross-database writes."""
    actual=identifier(uid)
    if system not in ("descargas","datos"):
        raise web.HTTPBadRequest(text="Sistema de cuentas desconocido.")
    if system=="datos":
        datos=getattr(g.s,"datos",None)
        if not getattr(datos,"ready",False):
            raise web.HTTPBadRequest(text="La fuente DATOS aún no está conectada a Web Galerías.")
        valid=await datos.has_account(actual)
        source_uid=-actual
    else:
        valid=await g.db().fetchval("""SELECT EXISTS(
          SELECT 1 FROM descarga_accounts
          WHERE uid=$1 AND session IS NOT NULL)""",actual)
        source_uid=actual
    if not valid:
        raise web.HTTPBadRequest(text="La cuenta Telegram ID indicada no está vinculada en ese sistema.")
    return source_uid


TEXTS={"title","button_label","intro_caption","intro_label",
       "library_brand","library_eyebrow","library_heading"}
WATERMARK_TEXTS={"wm_line1","wm_line2"}
WATERMARK_KEYS={"wm_enabled","wm_line1","wm_line2","wm_position","wm_opacity","wm_size","wm_color"}
COLORS={"button_color","accent","background","text_color","wm_color"}
CHOICES={"header_mode":{"text","image"},"button_mode":{"text","image"},
         "library_brand_mode":{"text","image"},
         "library_eyebrow_mode":{"text","image"},
         "library_heading_mode":{"text","image"},
         "tile_shape":{"square","rectangle"},
         "intro_fit":{"cover","contain"},
         "intro_media":{"video","photo","gif"},
         "wm_position":{"center","top","bottom"}}

def cleaned_design(value):
    if not isinstance(value,dict) or set(value)-set(DEFAULTS):
        raise web.HTTPBadRequest(text="Configuración del editor incorrecta.")
    result=dict(DEFAULTS)
    for key,val in value.items():
        if key=="daily_limit":
            if val not in (50,100):raise web.HTTPBadRequest(text="El límite básico diario está fijado en 50.")
            result[key]=50  # Normalize legacy saved design without changing quotas.
        elif key in TEXTS:
            if not isinstance(val,str) or len(val)>160 or any(ord(c)<32 for c in val):
                raise web.HTTPBadRequest(text="Texto inválido.")
            result[key]=val
        elif key in WATERMARK_TEXTS:
            if not isinstance(val,str) or len(val)>90 or any(ord(c)<32 for c in val):
                raise web.HTTPBadRequest(text="Texto de marca de agua inválido.")
            result[key]=val
        elif key=="wm_enabled":
            if type(val) is not bool:
                raise web.HTTPBadRequest(text="Estado de marca de agua inválido.")
            result[key]=val
        elif key in ("wm_opacity","wm_size","title_image_height","button_image_height",
                    "logo_size","library_brand_image_height","library_eyebrow_image_height",
                    "library_heading_image_height"):
            limits={"wm_opacity":(0,100),"wm_size":(12,42),
                    "title_image_height":(40,220),
                    "button_image_height":(12,48),
                    "logo_size":(24,200),
                    "library_brand_image_height":(24,140),
                    "library_eyebrow_image_height":(16,100),
                    "library_heading_image_height":(28,200)}
            lo,hi=limits[key]
            if type(val) is not int or not lo<=val<=hi:
                raise web.HTTPBadRequest(text="Valor de marca de agua inválido.")
            result[key]=val
        elif key in COLORS:
            if not isinstance(val,str) or not re.fullmatch(r"#[0-9a-fA-F]{6}",val):
                raise web.HTTPBadRequest(text="Color inválido.")
            result[key]=val
        elif key in CHOICES:
            if not isinstance(val,str) or val not in CHOICES[key]:
                raise web.HTTPBadRequest(text="Opción inválida.")
            result[key]=val
    return result

async def admin_op(g,uid,op,data):
    if not is_admin(uid):raise web.HTTPForbidden(text="Solo administradores.")
    db=g.db()
    if op.startswith("admin-interval-"):
        from . import interval_import
        return await interval_import.operation(g,uid,op.removeprefix("admin-interval-"),data)
    if op.startswith("admin-history-"):
        from . import history_import
        return await history_import.operation(g,uid,op.removeprefix("admin-history-"),data)
    if op=="admin-bot-feed-activate":
        from . import bot_feed
        return await bot_feed.activate_receiver(g,data)
    if op in ("admin-bot-feed-set", "admin-bot-feed-remove"):
        from . import bot_feed
        return await bot_feed.route_operation(g,uid,op,data)
    if op.startswith("admin-nube-"):
        from . import nube_import
        return await nube_import.operation(g,uid,op,data)
    if op.startswith("admin-manual-"):
        from . import manual_upload
        return await manual_upload.operation(g,uid,op,data)
    if op=="admin-folder-add-source":
        return await folder_sources.add(g,uid,data)
    if op in ("admin-folder-disconnect-account","admin-folder-disconnect-source"):
        return await folder_sources.disconnect(g,uid,data,
            "account" if op.endswith("-account") else "source")
    if op in ("admin-folder-handoff","admin-folder-reconnect"):
        return await folder_sources.change_reader(g,uid,data,
            carry=op=="admin-folder-handoff")
    if op=="admin-folder-order":
        from .folder_order import save
        return await save(g,uid,"public",data.get("ids"),global_order=True)
    if op.startswith("admin-notices-"):
        from . import broadcasts
        return await broadcasts.admin_operation(g,uid,op,data)
    if op.startswith("admin-view-"):
        from .admin_account import operation as view_operation
        return await view_operation(g,uid,op,data)
    if op.startswith("admin-mirror-"):
        from .admin_mirror import operation as mirror_operation
        return await mirror_operation(g,uid,op,data)
    if op=="admin-commercial-report":
        from .commercial import report
        return await report(g,uid,data)
    if op in ("admin-media-list","admin-media-remove","admin-media-r2-status",
              "admin-active-users","admin-user-profile","admin-users-page","admin-user-stats",
              "admin-free-access-status","admin-free-access-set","admin-free-access-list",
              "admin-user-access-status","admin-user-access-change",
              "admin-user-personal-folders","admin-user-personal-items",
              "admin-user-personal-remove","admin-user-personal-delete"):
        return await moderation.operation(g,uid,op,data)
    if op=="admin-overview":
        folders=await db.fetch("""SELECT f.id,f.peer,f.name,
            COALESCE(f.public_name,'') AS public_name,
            f.active,f.error,f.complete,f.scan_count,
            f.last_check,f.source_uid,f.preferred_uid,
            f.source_enabled,f.source_access_status,f.last_source_uid,
            f.telegram_photos_total,f.telegram_videos_total,
            f.telegram_counts_at,f.telegram_counts_error,
            MAX(c.updated) AS cover_updated,
            MAX(m.id) FILTER(WHERE m.state IN ('ready','preview')
              AND m.thumb_key IS NOT NULL) AS automatic_cover,
            COUNT(m.id)::int AS media_total,
            COUNT(m.id) FILTER(WHERE m.state IN ('preview','ready')
              AND m.kind='photo')::int AS visible_photos,
            COUNT(m.id) FILTER(WHERE m.state IN ('preview','ready')
              AND m.kind='video')::int AS visible_videos,
            COUNT(m.id) FILTER(WHERE m.source_type='photo' OR
              (m.source_type='' AND m.kind='photo'))::int AS photo_native,
            COUNT(m.id) FILTER(WHERE m.source_type='video' OR
              (m.source_type='' AND m.kind='video'))::int AS video_native,
            COUNT(m.id) FILTER(WHERE m.source_type='photo_file')::int AS photo_files,
            COUNT(m.id) FILTER(WHERE m.source_type='video_file')::int AS video_files,
            COUNT(m.id) FILTER(WHERE m.source_type='gif')::int AS gifs,
            COUNT(m.id) FILTER(WHERE m.source_type='')::int AS legacy_uncategorized,
            COUNT(m.id) FILTER(WHERE m.state='pending' AND
              m.error='en_revalidacion')::int AS rechecking,
            COUNT(m.id) FILTER(WHERE m.state='ready')::int AS ready,
            COUNT(m.id) FILTER(WHERE m.state='ready' AND m.kind='photo')::int AS r2_photos,
            COUNT(m.id) FILTER(WHERE m.state='ready' AND m.kind='video')::int AS r2_videos,
            COUNT(m.id) FILTER(WHERE m.state='preview')::int AS preview_only,
            COUNT(m.id) FILTER(WHERE m.state='paused_preview')::int AS paused_preview,
            COUNT(m.id) FILTER(WHERE m.state='preview'
              AND m.thumb_key IS NOT NULL)::int AS previews_with_images,
            COUNT(m.id) FILTER(WHERE m.state IN ('pending','preview'))::int AS pending,
            COUNT(m.id) FILTER(WHERE m.state='missing')::int AS missing,
            COUNT(m.id) FILTER(WHERE m.state='missing' AND
              m.error IN ('message_absent_after_rechecks','media_removed_after_rechecks'))::int
              AS missing_rechecked,
            COUNT(m.id) FILTER(WHERE m.state='skipped')::int AS skipped
            FROM wg_folders f LEFT JOIN wg_media m ON m.folder=f.id
            LEFT JOIN wg_folder_covers c ON c.folder=f.id
            GROUP BY f.id ORDER BY f.id DESC""")
        reasons=await db.fetch("""SELECT folder,error,COUNT(*)::int AS amount
          FROM wg_media WHERE state IN ('missing','skipped')
          GROUP BY folder,error ORDER BY folder,amount DESC""")
        reason_map={}
        for entry in reasons:
            reason_map.setdefault(entry["folder"],[]).append({
              "code":entry["error"] or "sin_motivo","count":entry["amount"]})
        source_links=await db.fetch("""
          SELECT parent_folder,source_folder FROM wg_folder_sources
          ORDER BY parent_folder,source_folder
        """)
        folders=folder_sources.combine_admin_rows(folders,source_links)
        from .folder_order import ordered
        folders=await ordered(g,0,"public",folders)
        remote=await db.fetchval("SELECT value FROM wg_config WHERE key='backup_status'")
        if isinstance(remote,str):
            remote=json.loads(remote)
        if not isinstance(remote,dict):
            remote={}
        running=bool(remote.get("enabled") and time.time()-float(remote.get("updated") or 0)<150)
        result_folders=[]
        for item in folders:
            folder=dict(item)
            updated=folder.pop("cover_updated",None)
            folder["has_custom_cover"]=bool(updated)
            if updated:
                folder["cover"]=temporary_cover(g,uid,folder["id"])
            elif folder.get("automatic_cover"):
                from .downloads import temporary_link
                photo_id=folder["automatic_cover"]
                folder["cover"]=("/web-galerias/media/"+str(photo_id)+"/thumb?t="+
                  temporary_link(g,uid,photo_id,"thumb"))
            else:
                folder["cover"]=None
            folder.pop("automatic_cover",None)
            combined_reasons={}
            for source in folder["sources"]:
                for entry in reason_map.get(source["id"],[]):
                    code=entry["code"]
                    combined_reasons[code]=combined_reasons.get(code,0)+int(entry["count"])
            folder["missing_reasons"]=[
                {"code":code,"count":count} for code,count in combined_reasons.items()]
            result_folders.append(folder)
        # A bot feed error must not delay traditional admin gallery browsing.
        from . import bot_feed
        try:
            bot_routes=await bot_feed.routes(g)
        except Exception as exc:
            log_module=__import__("logging").getLogger("web-galerias")
            log_module.warning("Optional bot route listing unavailable (%s)",
                               type(exc).__name__)
            bot_routes=[]
        history={"ready":False,"linked":False,"imports":[]}
        if getattr(g,"history_import_ready",False):
            from . import history_import
            try:
                history=await history_import.overview(g,uid)
            except Exception as exc:
                __import__("logging").getLogger("web-galerias").warning(
                    "Optional history listing unavailable (%s)",type(exc).__name__)
        return {"folders":result_folders,"history":history,
            "intervals_ready":getattr(g,"interval_import_ready",False),
            "bot_routes":bot_routes,"bot_enabled":bool(bot_feed.token()),
            "bot_receiver":bot_feed.receiver_status(g),
            "users":[],  # Never preload thousands of visitors on overview.
            "storage_ready":g.storage.ready or bool(remote.get("storage") and running),
            "sync_enabled":running,"sync_phase":remote.get("phase") if running else "detenido",
            "sync_folder":remote.get("folder") if running else None,
            "last_error":g.last_error}
    if op=="admin-missing-samples":
        folder=identifier(data.get("folder"))
        exists=await db.fetchval("SELECT 1 FROM wg_folders WHERE id=$1",folder)
        if not exists:raise web.HTTPNotFound(text="Galería no encontrada.")
        rows=await db.fetch("""SELECT m.message,m.kind,m.mime,m.source_type,m.error,
              f.peer AS source_peer
          FROM wg_media m JOIN wg_folders f ON f.id=m.folder
          WHERE (m.folder=$1 OR m.folder IN (
            SELECT source_folder FROM wg_folder_sources WHERE parent_folder=$1))
            AND f.source_enabled
            AND m.state='missing'
          ORDER BY m.id DESC LIMIT 10""",folder)
        return {"items":[dict(row) for row in rows]}
    if op=="admin-recheck-missing":
        # La base de datos externa permanece privada. Volver a consultar
        # diez incidencias desde el sincronizador normal, sin conexiones
        # extra, ni borrar nada de R2.
        folder=identifier(data.get("folder"))
        found=await db.fetchval("SELECT 1 FROM wg_folders WHERE id=$1",folder)
        if not found:raise web.HTTPNotFound(text="Galería no encontrada.")
        changed=await db.fetch("""WITH candidate AS (
           SELECT id FROM wg_media WHERE
             (folder=$1 OR folder IN (
               SELECT source_folder FROM wg_folder_sources WHERE parent_folder=$1))
             AND state='missing'
             AND EXISTS(SELECT 1 FROM wg_folders origin
                        WHERE origin.id=folder AND origin.source_enabled)
           ORDER BY CASE WHEN error='no_disponible_en_origen'
              THEN 0 ELSE 1 END,id DESC
           FOR UPDATE SKIP LOCKED LIMIT 10)
           UPDATE wg_media AS m SET state='pending',source_checks=0,
             attempts=0,available=0,error='en_revalidacion'
           FROM candidate c WHERE m.id=c.id RETURNING m.id""",folder)
        await g.log(uid,op)
        return {"ok":True,"scheduled":len(changed)}
    if op=="admin-folder":
        try:peer=int(data.get("peer",0))
        except (ValueError,TypeError,OverflowError):raise web.HTTPBadRequest(text="ID incorrecto.")
        if not -2**63<peer<0:raise web.HTTPBadRequest(text="Escribe el ID completo negativo del grupo o canal.")
        name=str(data.get("name","")).strip()
        if not name or len(name)>100:raise web.HTTPBadRequest(text="Nombre interno incorrecto.")
        public_name=data.get("public_name")
        if public_name is not None:
            if not isinstance(public_name,str) or not public_name.strip() or len(public_name.strip())>100:
                raise web.HTTPBadRequest(text="Nombre visible incorrecto.")
            public_name=public_name.strip()
        account_uid=data.get("account_uid")
        if account_uid is not None and str(account_uid).strip()!="":
            account_uid=await linked_source_account(
                g,account_uid,data.get("account_system","descargas"))
        else:
            # Permite recuperar las carpetas antiguas sin alterar su cuenta.
            account_uid=None
        row=await db.fetchrow("""INSERT INTO wg_folders(
          peer,name,public_name,created,preferred_uid,source_uid)
          VALUES($1,$2,$3,$4,$5,$5)
          ON CONFLICT(peer) DO UPDATE SET
            name=excluded.name,
            public_name=COALESCE(excluded.public_name,wg_folders.public_name),
            active=TRUE,
            preferred_uid=COALESCE(excluded.preferred_uid,wg_folders.preferred_uid),
            source_uid=CASE WHEN excluded.preferred_uid IS NOT NULL
              AND excluded.preferred_uid IS DISTINCT FROM wg_folders.preferred_uid
              THEN excluded.preferred_uid ELSE wg_folders.source_uid END,
            scan_cursor=CASE WHEN excluded.preferred_uid IS NOT NULL
              AND excluded.preferred_uid IS DISTINCT FROM wg_folders.preferred_uid
              THEN 0 ELSE wg_folders.scan_cursor END,
            high_water=CASE WHEN excluded.preferred_uid IS NOT NULL
              AND excluded.preferred_uid IS DISTINCT FROM wg_folders.preferred_uid
              THEN 0 ELSE wg_folders.high_water END,
            complete=CASE WHEN excluded.preferred_uid IS NOT NULL
              AND excluded.preferred_uid IS DISTINCT FROM wg_folders.preferred_uid
              THEN FALSE ELSE wg_folders.complete END,
            telegram_photos_total=CASE WHEN excluded.preferred_uid IS NOT NULL
              AND excluded.preferred_uid IS DISTINCT FROM wg_folders.preferred_uid
              THEN NULL ELSE wg_folders.telegram_photos_total END,
            telegram_videos_total=CASE WHEN excluded.preferred_uid IS NOT NULL
              AND excluded.preferred_uid IS DISTINCT FROM wg_folders.preferred_uid
              THEN NULL ELSE wg_folders.telegram_videos_total END,
            telegram_counts_at=CASE WHEN excluded.preferred_uid IS NOT NULL
              AND excluded.preferred_uid IS DISTINCT FROM wg_folders.preferred_uid
              THEN 0 ELSE wg_folders.telegram_counts_at END,
            telegram_counts_next_attempt=CASE WHEN excluded.preferred_uid IS NOT NULL
              AND excluded.preferred_uid IS DISTINCT FROM wg_folders.preferred_uid
              THEN 0 ELSE wg_folders.telegram_counts_next_attempt END
          WHERE NOT EXISTS(SELECT 1 FROM wg_folder_sources s
                           WHERE s.source_folder=wg_folders.id)
          RETURNING id""",peer,name,public_name,time.time(),account_uid)
        if not row:
            raise web.HTTPConflict(text="Este grupo ya está asociado a otra carpeta.")
        # Reactivación conserva todas las copias ready en R2 y los cursores.
        # Solo los archivos antes no disponibles pueden volver a intentarse.
        await db.execute("""UPDATE wg_media SET state='pending',
            available=0,error='' WHERE folder=$1 AND state='missing'""",row["id"])
        await g.log(uid,op)
        return {"ok":True,"id":row["id"]}
    if op=="admin-folder-source":
        # Older cached mini-apps must also use the validated, lossless handoff.
        folder=identifier(data.get("folder"))
        connected=await db.fetchval(
            "SELECT source_enabled FROM wg_folders WHERE id=$1",folder)
        if connected is None:
            raise web.HTTPNotFound(text="Origen de Telegram no encontrado.")
        return await folder_sources.change_reader(g,uid,data,carry=bool(connected))
    if op=="admin-folder-cover-remove":
        folder=identifier(data.get("folder"))
        found=await db.fetchval("SELECT 1 FROM wg_folders WHERE id=$1",folder)
        if not found:raise web.HTTPNotFound(text="Galería no encontrada.")
        await db.execute("DELETE FROM wg_folder_covers WHERE folder=$1",folder)
        await g.log(uid,op)
        return {"ok":True}
    if op=="admin-folder-update":
        folder=identifier(data.get("folder"))
        field=data.get("field","name")
        if field not in ("name","public_name"):
            raise web.HTTPBadRequest(text="Tipo de nombre incorrecto.")
        name=data.get("name")
        if not isinstance(name,str) or not name.strip() or len(name.strip())>100:
            raise web.HTTPBadRequest(text="Nombre inválido.")
        if field=="name":
            await db.execute("UPDATE wg_folders SET name=$2 WHERE id=$1",folder,name.strip())
        else:
            await db.execute("UPDATE wg_folders SET public_name=$2 WHERE id=$1",
                             folder,name.strip())
        await g.log(uid,op)
        return {"ok":True}
    if op=="admin-folder-delete":
        folder=identifier(data.get("folder"))
        if data.get("confirm")!="ELIMINAR_CARPETA":
            raise web.HTTPBadRequest(text="Confirma la eliminación de la carpeta.")
        async with db.acquire() as conn,conn.transaction():
            target=await conn.fetchval("""
                SELECT f.id FROM wg_folders f WHERE f.id=$1
                  AND NOT EXISTS(SELECT 1 FROM wg_folder_sources s
                                 WHERE s.source_folder=f.id)
                FOR UPDATE OF f
            """,folder)
            if target is None:
                return {"ok":True,"deleted":False}
            sources=await conn.fetch("""
                SELECT f.id FROM wg_folders f JOIN wg_folder_sources s
                  ON s.source_folder=f.id WHERE s.parent_folder=$1
                ORDER BY f.id FOR UPDATE OF f
            """,folder)
            folders=[folder,*(row["id"] for row in sources)]
            # These tables are created lazily by optional ingestion workers.
            optional_tables=("wg_bot_feed_items","wg_manual_uploads","wg_discovery",
                             "wg_source_peers","wg_replies","wg_media_text_dirty")
            installed=await conn.fetch("""
                SELECT name FROM unnest($1::text[]) AS t(name)
                WHERE to_regclass(name) IS NOT NULL
            """,list(optional_tables))
            for row in installed:
                await conn.execute(
                    f"DELETE FROM {row['name']} WHERE folder=ANY($1::bigint[])",folders)
            await conn.execute("""
                UPDATE wg_personal_folders SET cover_media=NULL
                WHERE cover_media IN (SELECT id FROM wg_media WHERE folder=ANY($1::bigint[]))
            """,folders)
            await conn.execute("DELETE FROM wg_user_folders WHERE folder=ANY($1::bigint[])",folders)
            await conn.execute("""
                DELETE FROM wg_folder_order WHERE scope='public' AND folder=ANY($1::bigint[])
            """,folders)
            await conn.execute("DELETE FROM wg_media_removals WHERE folder=ANY($1::bigint[])",folders)
            await conn.execute("DELETE FROM wg_media WHERE folder=ANY($1::bigint[])",folders)
            await conn.execute("DELETE FROM wg_folders WHERE id=ANY($1::bigint[])",folders)
        await g.log(uid,op)
        return {"ok":True,"deleted":True}
    if op=="admin-folder-remove":
        folder=identifier(data.get("folder"))
        # Solo ocultar a los clientes: sincronización Telegram/R2 continúa.
        # Nunca abandonar, borrar ni denunciar grupos de Telegram.
        await db.execute("UPDATE wg_folders SET active=FALSE WHERE id=$1",folder)
        await g.log(uid,op)
        return {"ok":True}
    if op=="admin-user-access":
        target=identifier(data.get("user"))
        mode=await db.fetchval("SELECT mode FROM wg_user_prefs WHERE uid=$1",target) or "all"
        rows=await db.fetch("SELECT folder FROM wg_user_folders WHERE uid=$1",target)
        return {"mode":mode,"folders":[x["folder"] for x in rows]}
    if op=="admin-access":
        target=identifier(data.get("user"))
        mode=data.get("mode");folders=data.get("folders",[])
        if mode not in ("all","selected") or not isinstance(folders,list) or len(folders)>300:
            raise web.HTTPBadRequest(text="Permisos de carpetas incorrectos.")
        ids=list(dict.fromkeys(identifier(f) for f in folders))
        async with db.acquire() as c,c.transaction():
            await c.execute("""INSERT INTO wg_user_prefs(uid,mode) VALUES($1,$2)
                ON CONFLICT(uid) DO UPDATE SET mode=excluded.mode""",target,mode)
            await c.execute("DELETE FROM wg_user_folders WHERE uid=$1",target)
            if mode=="selected" and ids:
                valid=await c.fetch("SELECT id FROM wg_folders WHERE id=ANY($1::bigint[])",ids)
                await c.executemany("INSERT INTO wg_user_folders(uid,folder) VALUES($1,$2)",
                                     [(target,r["id"]) for r in valid])
        await g.log(uid,op)
        return {"ok":True}
    if op in ("admin-design","admin-watermark"):
        current=await g.design()
        if op=="admin-watermark":
            changes=data.get("watermark")
            if not isinstance(changes,dict) or set(changes)!=WATERMARK_KEYS:
                raise web.HTTPBadRequest(text="Datos de marca de agua inválidos.")
            # Solo actualiza la marca de agua: mantiene colores, textos y demás diseño.
            design=cleaned_design({**current,**changes})
        else:
            changes=data.get("design")
            if not isinstance(changes,dict):
                raise web.HTTPBadRequest(text="Configuración del editor incorrecta.")
            # Clients with an older editor must not reset the watermark or
            # these independently saved image sizes when changing other fields.
            preserved=WATERMARK_KEYS|{"title_image_height","button_image_height",
                         "logo_size","library_brand","library_brand_mode","library_brand_image_height",
                         "library_eyebrow","library_eyebrow_mode","library_eyebrow_image_height",
                         "library_heading","library_heading_mode","library_heading_image_height"}
            saved={k:current.get(k,DEFAULTS[k]) for k in preserved}
            design=cleaned_design({**saved,**changes})
        if op=="admin-design":
            # Switching the visible title/label to an image is permitted only
            # when a verified admin asset already exists. Failed changes must
            # never blank the existing paid gallery entrance.
            for mode_key,asset_key,label in (
                ("header_mode","header","título"),
                ("button_mode","button-label-image","botón"),
                 ("library_brand_mode","library-brand","nombre de la web junto al logo"),
                 ("library_eyebrow_mode","library-eyebrow","rótulo de la colección"),
                 ("library_heading_mode","library-heading","título Mis galerías"),
            ):
                if design.get(mode_key)=="image":
                    found=await db.fetchval(
                        "SELECT 1 FROM wg_assets WHERE key=$1 AND mime IN "
                        "('image/png','image/jpeg','image/webp')",asset_key)
                    if not found:
                        raise web.HTTPBadRequest(
                            text=f"Primero sube la imagen del {label} y confirma los cambios.")
        if op=="admin-design" and design.get("intro_media") in ("photo","gif"):
            required=design["intro_media"]
            exists=await db.fetchval(
                """SELECT 1 FROM wg_assets
                  WHERE key='intro-photo' AND
                   ($1='gif' AND mime='image/gif' OR
                    $1='photo' AND mime IN ('image/jpeg','image/png','image/webp'))""",
                required)
            if not exists:
                raise web.HTTPBadRequest(
                    text="Primero sube una foto o GIF válido de portada y confirma los cambios.")
        await db.execute("""INSERT INTO wg_config(key,value) VALUES('design',$1::jsonb)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value""",json.dumps(design))
        await g.log(uid,op)
        return {"ok":True,"design":design}
    if op=="admin-upload":
        return await upload(g,uid,data)
    if op=="admin-sync-reset":
        folder=identifier(data.get("folder"))
        await db.execute("""UPDATE wg_folders SET scan_cursor=0,complete=FALSE,error=''
            WHERE (id=$1 OR id IN (
              SELECT source_folder FROM wg_folder_sources WHERE parent_folder=$1))
            AND source_enabled""",folder)
        await g.log(uid,op)
        return {"ok":True}
    raise web.HTTPNotFound()

async def upload(g,uid,data):
    """Subida a trozos de 192KiB para no cambiar el límite HTTP de DESCARGAS."""
    key=data.get("key");mime=data.get("mime")
    is_cover=key=="folder-cover"
    folder=None
    if is_cover:
        folder=identifier(data.get("folder"))
        if mime not in ALLOWED_MIME:
            raise web.HTTPBadRequest(text="Formato de portada no admitido.")
        exists=await g.db().fetchval("SELECT 1 FROM wg_folders WHERE id=$1",folder)
        if not exists:raise web.HTTPNotFound(text="Galería no encontrada.")
        key="folder-cover:"+str(folder)
    elif key not in ASSET_MIME or mime not in ASSET_MIME[key]:
        raise web.HTTPBadRequest(text="Formato de archivo no admitido.")
    upload=str(data.get("upload",""))
    if not re.fullmatch("[a-f0-9]{32}",upload):raise web.HTTPBadRequest(text="Identificador de subida incorrecto.")
    part=identifier(data.get("part"),0);total=identifier(data.get("total"))
    if total>130 or part>=total:raise web.HTTPBadRequest(text="Cantidad de bloques inválida.")
    try:body=base64.b64decode(data.get("data",""),validate=True)
    except Exception:raise web.HTTPBadRequest(text="Bloque inválido.") from None
    if not body or len(body)>192*1024:raise web.HTTPBadRequest(text="Bloque demasiado grande.")
    db=g.db()
    async with db.acquire() as c,c.transaction():
        await c.execute("""INSERT INTO wg_upload_parts(upload,uid,key,mime,part,total,body,created)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)
          ON CONFLICT(upload,part) DO NOTHING""",upload,uid,key,mime,part,total,body,time.time())
        rows=await c.fetch("""SELECT part,total,key,mime,body FROM wg_upload_parts
          WHERE upload=$1 AND uid=$2 ORDER BY part""",upload,uid)
        if len(rows)!=total:return {"ok":True,"received":len(rows),"total":total}
        if any(x["part"]!=i or x["total"]!=total or x["key"]!=key or x["mime"]!=mime
               for i,x in enumerate(rows)):raise web.HTTPBadRequest(text="Los bloques no coinciden.")
        blob=b"".join(bytes(x["body"]) for x in rows)
        if len(blob)>(MAX_UPLOAD if is_cover else MAX_ASSET[key]):
            raise web.HTTPBadRequest(text="Archivo demasiado grande.")
        if is_cover:
            # Nunca alterar el origen o el contenido en R2. Guardar portada aparte.
            image=await asyncio.to_thread(optimized_cover,blob,mime)
            await c.execute("""INSERT INTO wg_folder_covers(folder,mime,body,updated)
              VALUES($1,'image/jpeg',$2,$3)
              ON CONFLICT(folder) DO UPDATE SET mime=excluded.mime,
               body=excluded.body,updated=excluded.updated""",folder,image,time.time())
        else:
            if key=="intro-photo":
                if mime=="image/gif":
                    # Preserve GIF animation, but strictly bound dimensions,
                    # frame count and size. Do not touch existing video R2.
                    if not blob.startswith((b"GIF87a",b"GIF89a")):
                        raise web.HTTPBadRequest(text="El archivo no es un GIF válido.")
                    def check_gif():
                        from PIL import Image
                        with Image.open(io.BytesIO(blob)) as picture:
                            if picture.format!="GIF" or not 1<=picture.n_frames<=300:
                                raise ValueError("GIF con demasiados fotogramas.")
                            width,height=picture.size
                            if not 1<=width<=1920 or not 1<=height<=1920:
                                raise ValueError("Dimensiones de GIF no permitidas.")
                    try:
                        await asyncio.to_thread(check_gif)
                    except (ValueError,OSError):
                        raise web.HTTPBadRequest(text="GIF no admitido: revisa dimensiones y duración.") from None
                else:
                    # Still photos are optimized as before; GIFs are not
                    # converted to JPEG, so their animation remains intact.
                    blob=await asyncio.to_thread(optimized_cover,blob,mime)
                    mime="image/jpeg"
            if mime=="image/png" and not blob.startswith(b"\x89PNG\r\n\x1a\n"):
                raise web.HTTPBadRequest(text="Formato PNG inválido.")
            if mime=="image/jpeg" and not blob.startswith(b"\xff\xd8\xff"):
                raise web.HTTPBadRequest(text="Formato JPEG inválido.")
            if mime=="image/webp" and not (blob.startswith(b"RIFF") and blob[8:12]==b"WEBP"):
                raise web.HTTPBadRequest(text="Formato WEBP inválido.")
            if mime.startswith("video/") and not (
                b"ftyp" in blob[:64] or blob.startswith(b"\x1a\x45\xdf\xa3")):
                raise web.HTTPBadRequest(text="Formato de video inválido.")
            await c.execute("""INSERT INTO wg_assets(key,mime,body,updated) VALUES($1,$2,$3,$4)
              ON CONFLICT(key) DO UPDATE SET mime=excluded.mime,body=excluded.body,updated=excluded.updated""",
              key,mime,blob,time.time())
        await c.execute("DELETE FROM wg_upload_parts WHERE upload=$1",upload)
    await g.log(uid,"admin-folder-cover" if is_cover else "admin-asset-"+key)
    return {"ok":True,"complete":True,"folder":folder} if is_cover else {"ok":True,"complete":True}

async def asset(g,request):
    requested_key=request.match_info["key"]
    # Dedicated lightweight display variants. All admin/editor endpoints and
    # the original uploaded logo bytes continue to work exactly as before.
    quick=requested_key in ("header-fast","button-label-fast")
    key={"header-fast":"header","button-label-fast":"button-label-image"}.get(
        requested_key,requested_key)
    if key=="intro-poster":
        from .intro_video import poster_asset
        return await poster_asset(g,request)
    if key=="web-promo":
        # Public sales creative; its key lives in wg_config and must be
        # owned by Web Galerías, never private gallery media.
        metadata=await g.db().fetchval(
            "SELECT value FROM wg_config WHERE key='web_promo'")
        if not metadata:raise web.HTTPNotFound()
        if isinstance(metadata,str):metadata=json.loads(metadata)
        from .intro_video import stream
        return await stream(g,request,metadata,scope="web-promo")
    if key not in ASSET_MIME:raise web.HTTPNotFound()
    if key=="intro":
        metadata=await g.db().fetchval(
            "SELECT value FROM wg_config WHERE key='intro_promo'")
        if metadata:
            if isinstance(metadata,str):metadata=json.loads(metadata)
            from .intro_video import stream
            return await stream(g,request,metadata)
    row=await g.db().fetchrow("SELECT mime,body,updated FROM wg_assets WHERE key=$1",key)
    if not row:raise web.HTTPNotFound()
    # Identifiers can still validate instantly after an admin edits art.
    identity=key in ("header","button-label-image",
                     "library-brand","library-eyebrow","library-heading")
    revision=str(int(float(row.get("updated") or 0)*1000))
    body=bytes(row["body"])
    mime=row["mime"]
    rng=request.headers.get("Range","")
    if quick and not rng and "image/webp" in request.headers.get("Accept",""):
        from .fast_intro import fast_identity_asset
        body,mime=await fast_identity_asset(key,revision,body,mime)
    etag=('"wg-fast-'+key+'-'+revision+'-'+mime.replace("/","-")+'"' if quick
          else '"wg-'+key+'-'+revision+'"' if identity else None)
    headers={"Accept-Ranges":"bytes","Cache-Control":"public, no-cache" if identity
             else "public, max-age=300",
             "X-Content-Type-Options":"nosniff"}
    if quick:headers["Vary"]="Accept"
    if etag:
        headers["ETag"]=etag
        if request.headers.get("If-None-Match")==etag:
            return web.Response(status=304,headers=headers)
    if rng:
        m=re.fullmatch(r"bytes=(\d*)-(\d*)",rng)
        if not m:raise web.HTTPRequestRangeNotSatisfiable()
        start=int(m.group(1) or 0)
        end=min(int(m.group(2) or len(body)-1),len(body)-1)
        if start>end or start>=len(body):raise web.HTTPRequestRangeNotSatisfiable()
        headers["Content-Range"]=f"bytes {start}-{end}/{len(body)}"
        return web.Response(status=206,body=body[start:end+1],
                            content_type=mime,headers=headers)
    return web.Response(body=body,content_type=mime,headers=headers)
