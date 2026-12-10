"""Independent authorized NUBE import for Web Galerías.

Uses only confirmed source-archive media. Never borrows Telegram sessions,
changes bot queues, or edits an already published item.
Disabled unless NUBE_ENABLED=1.
"""
import asyncio
import json
import logging
import os
import re
import time
import uuid
import httpx
from aiohttp import web

LOG = logging.getLogger("wg-nube")
ORIGINS = {"datos": "https://only.cubanas.net", "descargas": "https://descargas-eu1x.onrender.com"}
KEYS = {"datos": "NUBE_DATOS_KEY", "descargas": "NUBE_DESCARGAS_KEY"}
MIMES = {"image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4", "video/webm", "video/quicktime"}
PART = 8 * 1024 * 1024
MAX = 4 * 1024 * 1024 * 1024
THUMB = 2 * 1024 * 1024
SCHEMA = """
CREATE SEQUENCE IF NOT EXISTS wg_manual_message_seq START WITH 1;
CREATE TABLE IF NOT EXISTS wg_nube_jobs(
 id UUID PRIMARY KEY,actor BIGINT NOT NULL,system TEXT NOT NULL,archive TEXT NOT NULL,
 name TEXT NOT NULL,folder BIGINT NOT NULL,state TEXT NOT NULL DEFAULT 'active',
 cursor BIGINT NOT NULL DEFAULT 0,scan_due DOUBLE PRECISION NOT NULL DEFAULT 0,
 next_at DOUBLE PRECISION NOT NULL DEFAULT 0,lease TEXT NOT NULL DEFAULT '',
 lease_until DOUBLE PRECISION NOT NULL DEFAULT 0,error TEXT NOT NULL DEFAULT '',
 updated DOUBLE PRECISION NOT NULL DEFAULT 0,UNIQUE(actor,system,archive)
);
CREATE TABLE IF NOT EXISTS wg_nube_items(
 job UUID NOT NULL,mid BIGINT NOT NULL,media_uuid UUID NOT NULL UNIQUE,meta JSONB NOT NULL,
 state TEXT NOT NULL DEFAULT 'queued',upload_id TEXT,parts JSONB NOT NULL DEFAULT '[]',
 retry_at DOUBLE PRECISION NOT NULL DEFAULT 0,attempts INT NOT NULL DEFAULT 0,
 error TEXT NOT NULL DEFAULT '',gallery_media BIGINT,PRIMARY KEY(job,mid)
);
CREATE INDEX IF NOT EXISTS wg_nube_due ON wg_nube_jobs(state,next_at,lease_until);
CREATE INDEX IF NOT EXISTS wg_nube_items_due ON wg_nube_items(job,state,retry_at);
"""
def enabled():
    return os.getenv("NUBE_ENABLED") == "1"

def require(ok, message, status=400):
    if not ok:
        raise NubeError(message, status)

class NubeError(Exception):
    def __init__(self, message, status=409):
        super().__init__(message)
        self.status = status

def integer(value, minimum=1, maximum=2**63-1):
    raw = str(value)
    require(re.fullmatch(r"[0-9]{1,19}", raw), "Identificador no válido.")
    n = int(raw)
    require(minimum <= n <= maximum, "Identificador no válido.")
    return n

def parse_record(raw):
    mid = integer(raw.get("id"), maximum=2147483647)
    size = integer(raw.get("size"), maximum=MAX)
    mime = str(raw.get("mime", "")).lower()
    require(mime in MIMES, "Formato no admitido.", 422)
    return {"id": mid, "size": size, "mime": mime,
            "name": re.sub(r"[\x00-\x1f\x7f]", "", str(raw.get("name") or "archivo"))[:220] or "archivo",
            "caption": str(raw.get("caption") or "").replace("\x00"," ")[:1500],
            "album_id": str(raw["album_id"])[:80] if raw.get("album_id") is not None else None,
            "thumb": raw.get("thumb") is True}

def verify_range(status, headers, start, length, total):
    require(status == 206 and headers.get("content-range") ==
            f"bytes {start}-{start+length-1}/{total}"
            and headers.get("content-length") == str(length),
            "Rango de origen incorrecto.", 503)

def parse_json(value):
    return json.loads(value) if isinstance(value, str) else value

async def schema(g):
    if not getattr(g, "_nube_schema", False):
        await g.db().execute(SCHEMA)
        g._nube_schema = True

def headers(job):
    system = job["system"]
    require(system in ORIGINS, "Origen inválido.")
    key = os.getenv(KEYS[system], "")
    require(len(key) >= 48, "Origen NUBE no configurado.", 503)
    return {"Authorization": "Bearer " + key, "X-Nube-Destination": "web-galerias",
            "X-Nube-Actor": str(integer(job["actor"])), "Accept-Encoding":"identity"}

def url(job, op):
    return ORIGINS[job["system"]] + "/nube/v1/" + op

def params(job, data=None):
    result = dict(data or {})
    if job.get("archive"):
        result["archive"] = job["archive"]
    return result

def status_check(response):
    if response.status_code in (401, 403):
        raise NubeError("El origen no autoriza esta importación.", 403)
    require(response.is_success, "El origen NUBE no respondió correctamente.", 503)

async def get_json(client, job, op, data=None):
    r = await client.get(url(job, op), params=params(job,data), headers=headers(job))
    status_check(r)
    return r.json()

async def catalog(client, system, actor):
    result = await get_json(client, {"system":system,"actor":actor}, "catalog")
    items = result.get("items")
    require(isinstance(items,list) and len(items)<=500,"Catálogo inválido.",503)
    return [{"id":str(x["id"]),"name":str(x.get("name") or "Grupo")[:200]} for x in items
            if isinstance(x,dict) and re.fullmatch(r"[a-f0-9]{32}",str(x.get("id")))]

async def active(g, job):
    return bool(await g.db().fetchval(
        "SELECT 1 FROM wg_nube_jobs WHERE id=$1 AND state='active' AND lease=$2 AND lease_until>$3",
        job["id"],job["lease"],time.time()))

async def scan(g, client, job):
    data = await get_json(client, job, "items", {"before":job["cursor"]})
    page = data.get("items")
    require(isinstance(page,list) and len(page)<=60,"Página inválida.",503)
    nxt = integer(data.get("next") or 0,0,2147483647)
    require(not nxt or not job["cursor"] or nxt<job["cursor"],"Cursor inválido.",503)
    if not await active(g,job):
        return
    async with g.db().acquire() as connection:
        async with connection.transaction():
            locked=await connection.fetchrow("SELECT state,lease FROM wg_nube_jobs WHERE id=$1 FOR UPDATE",job["id"])
            if not locked or locked["state"]!="active" or locked["lease"]!=job["lease"]:
                return
            for raw in page:
                try:
                    mid=integer(raw.get("id"),maximum=2147483647)
                except (NubeError,AttributeError):
                    continue
                media=uuid.uuid5(job["id"],str(mid))
                try:
                    item=parse_record(raw)
                    await connection.execute("""INSERT INTO wg_nube_items(job,mid,media_uuid,meta)
                        VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(job,mid) DO UPDATE
                        SET meta=excluded.meta WHERE wg_nube_items.state='queued' AND wg_nube_items.upload_id IS NULL""",
                        job["id"],mid,media,json.dumps(item))
                except NubeError as exc:
                    await connection.execute("""INSERT INTO wg_nube_items(job,mid,media_uuid,meta,state,error)
                        VALUES($1,$2,$3,'{}'::jsonb,'unsupported',$4) ON CONFLICT DO NOTHING""",
                        job["id"],mid,media,str(exc)[:180])
            await connection.execute("UPDATE wg_nube_jobs SET cursor=$2,scan_due=$3 WHERE id=$1",
                                     job["id"],nxt,time.time()+(0 if nxt else 120))

def object_keys(job,item):
    prefix = "nube/"+str(job["folder"])+"/"+item["media_uuid"].hex+"/"
    return prefix+"original",prefix+"thumb.jpg"

async def s3(g,method,**kwargs):
    return await asyncio.to_thread(getattr(g.storage._client(),method),
                                   Bucket=g.storage.bucket,**kwargs)

async def head(g,key):
    from botocore.exceptions import ClientError
    try:
        return await s3(g,"head_object",Key=key)
    except ClientError as exc:
        if exc.response.get("ResponseMetadata",{}).get("HTTPStatusCode")==404:
            return None
        raise

async def bounded_bytes(client, job, op, mid, limit, expected=None, range_info=None):
    h=headers(job)
    if range_info:
        start,length,total=range_info
        h["Range"]=f"bytes={start}-{start+length-1}"
    async with client.stream("GET",url(job,op),params=params(job,{"id":mid}),headers=h) as r:
        status_check(r)
        declared=integer(r.headers.get("content-length"),1,limit)
        if expected is not None:
            require(declared==expected,"Longitud incorrecta.",503)
        if range_info:
            verify_range(r.status_code,r.headers,*range_info)
        if op=="thumb":
            require(r.headers.get("content-type","").startswith("image/jpeg"),"Miniatura no válida.",503)
        data=bytearray()
        async for chunk in r.aiter_raw(262144):
            require(len(data)+len(chunk)<=limit,"Respuesta demasiado grande.",503)
            data.extend(chunk)
        require(len(data)==declared,"Archivo incompleto.",503)
        return bytes(data)

async def original_part(g,client,job,item,meta):
    original,_=object_keys(job,item)
    present=await head(g,original)
    if present:
        require(int(present["ContentLength"])==meta["size"],"Original incompleto en destino.")
        return True
    upload=item["upload_id"]
    parts=parse_json(item["parts"])
    require(isinstance(parts,list) and len(parts)<=(meta["size"]+PART-1)//PART,"Partes inválidas.")
    if not upload:
        if not await active(g,job):
            return False
        mp=await s3(g,"create_multipart_upload",Key=original,ContentType=meta["mime"],CacheControl="private, max-age=3600")
        upload=mp["UploadId"]
        try:
            changed=await g.db().execute("UPDATE wg_nube_items SET upload_id=$3 WHERE job=$1 AND mid=$2 AND upload_id IS NULL",job["id"],item["mid"],upload)
            require(changed=="UPDATE 1","La carga cambió.")
        except BaseException:
            await s3(g,"abort_multipart_upload",Key=original,UploadId=upload)
            raise
        parts=[]
    expected=(meta["size"]+PART-1)//PART
    if len(parts)<expected:
        start=len(parts)*PART; length=min(PART,meta["size"]-start)
        data=await bounded_bytes(client,job,"file",item["mid"],PART,length,(start,length,meta["size"]))
        if not await active(g,job):
            return False
        result=await s3(g,"upload_part",Key=original,UploadId=upload,PartNumber=len(parts)+1,Body=data)
        require(bool(result.get("ETag")),"R2 no confirmó la parte.",503)
        parts.append({"PartNumber":len(parts)+1,"ETag":result["ETag"]})
        await g.db().execute("UPDATE wg_nube_items SET parts=$3::jsonb,attempts=0,retry_at=0,error='' WHERE job=$1 AND mid=$2",
                             job["id"],item["mid"],json.dumps(parts))
    if len(parts)!=expected or not await active(g,job):
        return False
    await s3(g,"complete_multipart_upload",Key=original,UploadId=upload,MultipartUpload={"Parts":parts})
    confirmed=await head(g,original)
    require(confirmed and int(confirmed["ContentLength"])==meta["size"],"R2 no confirmó el original.",503)
    return True

async def publish(g,client,job,item,meta):
    from .core import normal
    original,thumb=object_keys(job,item)
    if not await active(g,job):
        return
    existing=await head(g,thumb)
    if not existing:
        require(meta["thumb"],"Esperando miniatura confirmada en origen.",503)
        data=await bounded_bytes(client,job,"thumb",item["mid"],THUMB)
        require(len(data)>3 and data[:3]==b"\xff\xd8\xff","Miniatura no válida.",503)
        if not await active(g,job):
            return
        await s3(g,"put_object",Key=thumb,Body=data,ContentType="image/jpeg",CacheControl="private, max-age=3600")
        checked=await head(g,thumb)
        require(checked and int(checked["ContentLength"])==len(data),"R2 no confirmó miniatura.",503)
    else:
        require(3<int(existing["ContentLength"])<=THUMB,"Miniatura de destino inválida.")
    r=await client.head(url(job,"file"),params=params(job,{"id":item["mid"]}),headers=headers(job))
    status_check(r)
    require(r.headers.get("content-length")==str(meta["size"]),"Original de origen cambió.",503)
    checked=await head(g,original)
    require(checked and int(checked["ContentLength"])==meta["size"],"R2 no confirmó el original.",503)
    async with g.db().acquire() as connection:
        async with connection.transaction():
            locked=await connection.fetchrow("SELECT state,lease,lease_until FROM wg_nube_jobs WHERE id=$1 FOR UPDATE",job["id"])
            if not locked or locked["state"]!="active" or locked["lease"]!=job["lease"] or locked["lease_until"]<=time.time():
                return
            saved=await connection.fetchrow("SELECT gallery_media FROM wg_nube_items WHERE job=$1 AND mid=$2 FOR UPDATE",job["id"],item["mid"])
            if not saved or saved["gallery_media"]:
                return
            available=await connection.fetchval("""SELECT f.id FROM wg_folders f WHERE f.id=$1 AND f.active AND NOT EXISTS
                (SELECT 1 FROM wg_folder_sources s WHERE s.source_folder=f.id)""",job["folder"])
            require(available,"Carpeta de destino no disponible.")
            sequence=await connection.fetchval("SELECT nextval('wg_manual_message_seq')")
            kind="photo" if meta["mime"].startswith("image/") else "video"
            group="nube:"+job["id"].hex+":"+meta["album_id"] if meta["album_id"] else None
            stamp=time.time()
            media=await connection.fetchval("""INSERT INTO wg_media(folder,message,kind,mime,filename,size,date,
                label,search_text,grouped,thumb_key,file_key,state,created,source_type)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'ready',$7,$13) RETURNING id""",
                job["folder"],-sequence,kind,meta["mime"],meta["name"],meta["size"],stamp,
                meta["caption"],normal(meta["caption"]+" "+meta["name"]),group,thumb,original,kind+"_file")
            await connection.execute("""UPDATE wg_nube_items SET gallery_media=$3,state='ready',upload_id=NULL,
                parts='[]',error='' WHERE job=$1 AND mid=$2""",job["id"],item["mid"],media)

async def tick(g, client):
    ts=time.time();lease=uuid.uuid4().hex
    job=await g.db().fetchrow("""UPDATE wg_nube_jobs SET lease=$1,lease_until=$2,updated=$3 WHERE id=(
        SELECT id FROM wg_nube_jobs WHERE state='active' AND next_at<=$3 AND lease_until<=$3
        ORDER BY next_at,updated LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *""",lease,ts+120,ts)
    if not job:
        return
    error="";delay=3
    try:
        if job["scan_due"]<=ts:
            await scan(g,client,job)
        started=time.monotonic()
        for _ in range(3):
            if time.monotonic()-started>=35 or not await active(g,job):
                break
            item=await g.db().fetchrow("""SELECT * FROM wg_nube_items WHERE job=$1 AND state='queued'
                AND retry_at<=$2 ORDER BY mid LIMIT 1""",job["id"],time.time())
            if not item:
                break
            try:
                meta=parse_record(parse_json(item["meta"]))
                if await original_part(g,client,job,item,meta):
                    await publish(g,client,job,item,meta)
            except NubeError as exc:
                if exc.status==403:
                    raise
                attempts=item["attempts"]+1
                await g.db().execute("UPDATE wg_nube_items SET attempts=$3,retry_at=$4,error=$5 WHERE job=$1 AND mid=$2",
                    job["id"],item["mid"],attempts,time.time()+min(900,30*2**min(attempts,5)),str(exc)[:180])
                break
            except Exception:
                attempts=item["attempts"]+1
                await g.db().execute("UPDATE wg_nube_items SET attempts=$3,retry_at=$4,error='Transferencia no confirmada' WHERE job=$1 AND mid=$2",
                    job["id"],item["mid"],attempts,time.time()+min(900,30*2**min(attempts,5)))
                break
    except NubeError as exc:
        error=str(exc)[:180];delay=60
        if exc.status==403:
            await g.db().execute("UPDATE wg_nube_jobs SET state='authorization' WHERE id=$1 AND lease=$2 AND state='active'",job["id"],lease)
    except Exception as exc:
        LOG.warning("NUBE delayed (%s)",type(exc).__name__)
        error="Conexión NUBE no confirmada";delay=60
    finally:
        await g.db().execute("UPDATE wg_nube_jobs SET lease='',lease_until=0,next_at=$3,error=$4,updated=$5 WHERE id=$1 AND lease=$2",
                             job["id"],lease,time.time()+delay,error,time.time())

async def runner(g):
    if not enabled():
        return
    async with httpx.AsyncClient(timeout=httpx.Timeout(30,connect=5),follow_redirects=False,trust_env=False,
                                 limits=httpx.Limits(max_connections=2,max_keepalive_connections=2)) as client:
        while not g.closed:
            try:
                if g.ready and g.storage.ready:
                    await schema(g)
                    await tick(g,client)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                LOG.warning("NUBE worker delayed (%s)",type(exc).__name__)
            await asyncio.sleep(4)

async def operation(g,uid,op,data):
    if op=="admin-nube-config":
        return {"enabled":enabled()}
    if not enabled():
        raise web.HTTPServiceUnavailable(text="NUBE todavía no está habilitada.")
    try:
        await schema(g)
        async with httpx.AsyncClient(timeout=20,follow_redirects=False,trust_env=False) as client:
            if op=="admin-nube-sources":
                return {"items":await catalog(client,str(data.get("system")),uid)}
            if op=="admin-nube-folders":
                rows=await g.db().fetch("""SELECT f.id,f.name FROM wg_folders f WHERE f.active AND NOT EXISTS
                    (SELECT 1 FROM wg_folder_sources s WHERE s.source_folder=f.id) ORDER BY f.id LIMIT 1000""")
                return {"items":[{"id":str(r["id"]),"name":r["name"]} for r in rows]}
            if op=="admin-nube-jobs":
                rows=await g.db().fetch("""SELECT j.id,j.name,j.state,j.system,j.folder,j.error,count(i.mid) AS total,
                    count(i.mid) FILTER(WHERE i.state='ready') AS imported,
                    count(i.mid) FILTER(WHERE i.state='unsupported') AS unsupported,
                    count(i.mid) FILTER(WHERE i.state='queued' AND i.error<>'') AS retrying
                    FROM wg_nube_jobs j LEFT JOIN wg_nube_items i ON i.job=j.id WHERE j.actor=$1
                    GROUP BY j.id ORDER BY j.updated DESC LIMIT 500""",uid)
                return {"items":[{**dict(r),"id":str(r["id"]),"folder":str(r["folder"]),
                    "actions":["pause","stop","disconnect"] if r["state"]=="active" else [] if r["state"]=="disconnected" else ["resume","disconnect"]} for r in rows]}
            if op=="admin-nube-start":
                choices=data.get("items")
                require(data.get("publication_authorized") is True and isinstance(choices,list) and 0<len(choices)<=100,
                        "Confirma autorización y selecciona grupos.")
                system=str(data.get("system"));available={x["id"]:x for x in await catalog(client,system,uid)}
                seen=set()
                async with g.db().acquire() as connection:
                    async with connection.transaction():
                        for choice in choices:
                            archive=str(choice.get("archive"));folder=integer(choice.get("folder"))
                            require(archive in available and archive not in seen,"Grupo no autorizado o repetido.",403)
                            seen.add(archive)
                            ok=await connection.fetchval("""SELECT f.id FROM wg_folders f WHERE f.id=$1 AND f.active AND NOT EXISTS
                                (SELECT 1 FROM wg_folder_sources s WHERE s.source_folder=f.id)""",folder)
                            require(ok,"Carpeta no disponible.")
                            old=await connection.fetchval("SELECT folder FROM wg_nube_jobs WHERE actor=$1 AND system=$2 AND archive=$3",uid,system,archive)
                            require(old is None or old==folder,"El grupo ya está asociado a otra carpeta.")
                            result=await connection.execute("""INSERT INTO wg_nube_jobs(id,actor,system,archive,name,folder,updated)
                                VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(actor,system,archive) DO UPDATE SET
                                state='active',next_at=0,error='',updated=excluded.updated WHERE wg_nube_jobs.folder=excluded.folder""",
                                uuid.uuid4(),uid,system,archive,available[archive]["name"],folder,time.time())
                            require(result=="INSERT 0 1","La asociación cambió.")
                return {"ok":True}
            if op=="admin-nube-control":
                states={"pause":"paused","resume":"active","stop":"stopped","disconnect":"disconnected"}
                action=data.get("action");require(action in states,"Acción no válida.")
                try: ident=uuid.UUID(str(data.get("id")))
                except ValueError: raise NubeError("Identificador no válido.",400)
                job=await g.db().fetchrow("SELECT * FROM wg_nube_jobs WHERE id=$1 AND actor=$2",ident,uid)
                require(job,"Importación no encontrada.",404)
                if action=="resume":
                    groups=await catalog(client,job["system"],uid)
                    require(any(x["id"]==job["archive"] for x in groups),"Autoriza el grupo en el origen.",403)
                await g.db().execute("UPDATE wg_nube_jobs SET state=$3,next_at=0,error='',updated=$4 WHERE id=$1 AND actor=$2",
                                     ident,uid,states[action],time.time())
                return {"ok":True}
        raise NubeError("Operación NUBE no disponible.",404)
    except NubeError as exc:
        raise web.HTTPForbidden(text=str(exc)) if exc.status==403 else web.HTTPBadRequest(text=str(exc))
