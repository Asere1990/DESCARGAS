"""Opt-in authorized media-only archives. No changes to saved sessions or bot jobs."""
import asyncio
import logging
import os
import re
import shutil
import tempfile
import time
from pathlib import Path
import uuid
from datetime import datetime
from contextlib import suppress
from aiohttp import web
import httpx
from telethon import types,utils,errors
from .account_chat import connected_parallel
from .creator_access import ACTOR,police,require_account,require_source,require_consent
from .moderation import authorized,ensure_allowed
from .protected import sources as protected_sources
from .panel_storage import digest,safe_thumbnail_key
from .panel_metadata import PanelMetadataBackup
from .panel_archive_progress import ArchiveGalleryCounters

LOG=logging.getLogger(__name__)

class ArchiveTransferError(RuntimeError):
    pass

async def download_original(client,message,limit,check,foreground,storage,key,mime):
    """Use the same original-media downloader as normal bot deliveries.
    Spool only one original to a private temporary file, never to memory.
    Do not publish to R2 until Telegram confirms a complete download.
    """
    with tempfile.TemporaryDirectory(prefix='panel-archive-') as directory:
        expected=int(getattr(getattr(message,'file',None),'size',0) or 0)
        if expected and expected>limit:raise OverflowError('Límite R2 alcanzado.')
        if shutil.disk_usage(directory).free<min(limit,expected or 512*1024*1024)+256*1024*1024:
            raise ArchiveTransferError('Espacio temporal insuficiente.')
        target=Path(directory)/'original.bin'
        reported=0
        async def progress(received,total):
            nonlocal reported
            if total and total>0:reported=int(total)
            if received>limit or (reported and reported>limit):raise OverflowError('Límite R2 alcanzado.')
            await foreground()
            await asyncio.sleep(.04)
        await check()
        try:
            result=await client.download_media(message,file=str(target),progress_callback=progress)
        except (errors.RPCError,OverflowError,asyncio.CancelledError):raise
        except Exception as exc:raise ArchiveTransferError('Descarga original de Telegram incompleta.') from exc
        if not result or not target.is_file():raise ArchiveTransferError('Telegram no entregó el archivo original.')
        size=target.stat().st_size
        # The library's actual chosen photo size is authoritative; document size is exact.
        document_size=int(getattr(getattr(message,'document',None),'size',0) or 0)
        exact=document_size or reported or expected
        if not size or (exact and size!=exact):raise ArchiveTransferError('Telegram entregó un tamaño incompleto.')
        if size>limit:raise OverflowError('Límite R2 alcanzado.')
        await check()
        async def chunks():
            with target.open('rb') as stream:
                while True:
                    chunk=await asyncio.to_thread(stream.read,262144)
                    if not chunk:break
                    await foreground()
                    yield chunk
        try:
            return await storage.upload(key,mime,chunks(),limit,expected=size)
        except (OverflowError,asyncio.CancelledError):raise
        except Exception as exc:raise ArchiveTransferError('No se confirmó la subida a R2.') from exc

SCHEMA="""
CREATE TABLE IF NOT EXISTS descarga_panel_archive_sources(
 id TEXT PRIMARY KEY, bot_id BIGINT NOT NULL, actor BIGINT NOT NULL, uid BIGINT NOT NULL,
 source BIGINT NOT NULL,generation BIGINT NOT NULL,payload BYTEA NOT NULL,
 enabled BOOLEAN NOT NULL DEFAULT TRUE,state TEXT NOT NULL DEFAULT 'queued',
 history_before BIGINT NOT NULL,highwater BIGINT NOT NULL,history_done BOOLEAN NOT NULL DEFAULT FALSE,
 scanned BIGINT NOT NULL DEFAULT 0,skipped BIGINT NOT NULL DEFAULT 0,
 updated DOUBLE PRECISION NOT NULL,next_run DOUBLE PRECISION NOT NULL DEFAULT 0,
 UNIQUE(bot_id,actor,uid,source)
);
ALTER TABLE descarga_panel_archive_sources ADD COLUMN IF NOT EXISTS last_error TEXT NOT NULL DEFAULT '';
ALTER TABLE descarga_panel_archive_sources ADD COLUMN IF NOT EXISTS last_saved_at DOUBLE PRECISION;
ALTER TABLE descarga_panel_archive_sources ADD COLUMN IF NOT EXISTS telegram_pause_started_at DOUBLE PRECISION;
ALTER TABLE descarga_panel_archive_sources ADD COLUMN IF NOT EXISTS telegram_pause_seconds BIGINT;
ALTER TABLE descarga_panel_archive_sources ADD COLUMN IF NOT EXISTS telegram_pause_until DOUBLE PRECISION;
CREATE INDEX IF NOT EXISTS descarga_panel_archive_due ON descarga_panel_archive_sources(bot_id,enabled,next_run);
CREATE TABLE IF NOT EXISTS descarga_panel_archive_items(
 archive_id TEXT NOT NULL REFERENCES descarga_panel_archive_sources(id),mid BIGINT NOT NULL,
 kind TEXT NOT NULL,size BIGINT NOT NULL,object_key TEXT NOT NULL,thumb_key TEXT,
 payload BYTEA NOT NULL,comment_cursor BIGINT NOT NULL DEFAULT 0,comment_due DOUBLE PRECISION,PRIMARY KEY(archive_id,mid)
);
CREATE TABLE IF NOT EXISTS descarga_panel_archive_replies(
 archive_id TEXT NOT NULL REFERENCES descarga_panel_archive_sources(id),target BIGINT NOT NULL,
 source BIGINT NOT NULL,mid BIGINT NOT NULL,payload BYTEA NOT NULL,
 PRIMARY KEY(archive_id,target,source,mid)
);
"""
def safe_message(m,entity,managed_recovery=False):
    media=getattr(m,'media',None)
    return bool(m and (not getattr(entity,'noforwards',False) or managed_recovery is True) and not getattr(m,'noforwards',False)
                and not getattr(m,'ttl_period',None) and not getattr(media,'ttl_seconds',None)
                and not isinstance(media,types.MessageMediaPaidMedia))

def visual_kind(m,entity,managed_recovery=False):
    if not safe_message(m,entity,managed_recovery):return None
    if getattr(m,'photo',None):return 'photo'
    if getattr(m,'gif',None):return 'gif'
    if getattr(m,'video',None):return 'video'
    doc=getattr(m,'document',None)
    if doc and not getattr(m,'sticker',None) and str(getattr(doc,'mime_type','')).startswith(('image/','video/')):
        return 'gif' if str(doc.mime_type)=='image/gif' else 'photo' if doc.mime_type.startswith('image/') else 'video'
    return None

def plain_reply(m):
    sender=getattr(m,'sender',None)
    from .web_panel import name
    return {'id':m.id,'text':str(getattr(m,'message','') or '')[:16000],
            'date':m.date.timestamp() if m.date else 0,'sender':name(sender) if sender else ''}

class PanelArchive:
    def __init__(self,panel):
        self.p=panel;self.s=panel.s;self.storage=panel.panel_storage;self.task=None;self.schema_ready=False
        self.limit=max(1,min(2_000_000_000_000,int(os.getenv('PANEL_ARCHIVE_LIMIT_BYTES','1000000000000'))))
        self.running=None;self.archive_phase='preparing';self.metadata_backup=PanelMetadataBackup(self)
        self._archive_priority_until=0;self._archive_priority_busy=False
        self.gallery_counters=ArchiveGalleryCounters()

    async def start(self,app):
        if self.storage.ready:
            self.task=asyncio.create_task(self.loop())
            await self.metadata_backup.start()

    async def stop(self,app):
        await self.metadata_backup.stop()
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task,return_exceptions=True);self.task=None

    async def schema(self):
        if not self.schema_ready:
            await self.s.repo.pool.execute(SCHEMA);self.schema_ready=True

    def authorized(self,actor):
        if not authorized(actor) or not police(actor):raise web.HTTPForbidden()
        if not self.storage.ready:raise web.HTTPServiceUnavailable()

    async def scope(self,actor,uid,source):
        self.authorized(actor)
        if source>=0 or source in protected_sources():raise ValueError('Origen protegido o no autorizado para respaldo.')
        await require_account(self.s,uid,actor)
        if actor!=uid:
            reader=getattr(self.s.repo,'creator_registration',None)
            if reader and await reader(self.s.bot_id,uid):
                raise ValueError('El respaldo de una cuenta de otro titular requiere autorización específica de archivo, no solo permiso de revisión.')
        await require_source(self.s,uid,source,actor=actor)
        if await self.s.repo.is_blocked(self.s.bot_id,uid,source):raise ValueError('El origen tiene una restricción de descarga.')
        if (await self.s.repo.policy(self.s.bot_id,uid,source))['locked']:raise ValueError('El origen tiene /lock.')

    async def source_row(self,actor,archive_id):
        self.authorized(actor);await self.schema()
        if not re.fullmatch(r'[a-f0-9]{32}',archive_id or ''):raise web.HTTPNotFound()
        row=await self.s.repo.pool.fetchrow('SELECT * FROM descarga_panel_archive_sources WHERE id=$1 AND bot_id=$2 AND actor=$3',archive_id,self.s.bot_id,actor)
        if not row:raise web.HTTPNotFound()
        await self.scope(actor,row['uid'],row['source'])
        return row

    async def member(self,actor,uid,source,client,entity,recover_managed=False):
        await self.scope(actor,uid,source)
        protected=bool(getattr(entity,'noforwards',False))
        if not isinstance(entity,(types.Chat,types.Channel)) or getattr(entity,'left',False) or (protected and recover_managed is not True):
            raise ValueError('El grupo o canal no permite este respaldo.')
        member=await client.get_permissions(entity,'me')
        participant=getattr(member,'participant',None)
        banned=getattr(participant,'banned_rights',None)
        if not member or getattr(member,'has_left',False) or getattr(participant,'left',False) or getattr(banned,'view_messages',False):
            raise ValueError('La cuenta vinculada debe seguir teniendo acceso autorizado al grupo o canal.')
        # Explicit recovery of a managed source only. Never trust mere membership,
        # an asserted role from the browser, or a stale administrator snapshot.
        if protected:
            rights=getattr(participant,'admin_rights',None) or getattr(entity,'admin_rights',None)
            if not (getattr(member,'is_creator',False) is True or (getattr(member,'is_admin',False) is True and getattr(rights,'change_info',False) is True)):
                raise ValueError('La recuperación de un grupo propio requiere una cuenta que pueda administrarlo.')
            return True
        return False

    async def listing(self,actor,archive_id=None):
        self.authorized(actor);await self.schema()
        if archive_id is not None and not re.fullmatch(r'[a-f0-9]{32}',archive_id):raise web.HTTPNotFound()
        rows=await self.s.repo.pool.fetch("""
            SELECT a.*,COALESCE(t.files,0) AS files,COALESCE(t.photos,0) AS photos,
                COALESCE(t.videos,0) AS videos,COALESCE(t.gifs,0) AS gifs,COALESCE(t.bytes,0) AS bytes,
                COALESCE(w.next_run,0) AS telegram_wait_until,
                CASE WHEN w.next_run>EXTRACT(EPOCH FROM now()) THEN w.telegram_pause_started_at ELSE a.telegram_pause_started_at END AS display_pause_started_at,
                CASE WHEN w.next_run>EXTRACT(EPOCH FROM now()) THEN w.telegram_pause_seconds ELSE a.telegram_pause_seconds END AS display_pause_seconds,
                CASE WHEN w.next_run>EXTRACT(EPOCH FROM now()) THEN w.next_run ELSE a.telegram_pause_until END AS display_pause_until
            FROM descarga_panel_archive_sources a
            LEFT JOIN LATERAL (
                SELECT next_run,telegram_pause_started_at,telegram_pause_seconds
                FROM descarga_panel_archive_sources w WHERE w.bot_id=a.bot_id AND w.uid=a.uid AND w.state='waiting'
                ORDER BY next_run DESC LIMIT 1
            ) w ON TRUE LEFT JOIN LATERAL (
                SELECT count(*) AS files,count(*) FILTER(WHERE kind='photo') AS photos,
                 count(*) FILTER(WHERE kind='video') AS videos,count(*) FILTER(WHERE kind='gif') AS gifs,
                 sum(size) AS bytes FROM descarga_panel_archive_items WHERE archive_id=a.id
            ) t ON TRUE WHERE a.bot_id=$1 AND a.actor=$2 AND ($3::text IS NULL OR a.id=$3) ORDER BY a.updated DESC
            """,self.s.bot_id,actor,archive_id)
        items=[]
        for row in rows:
            try:await self.scope(actor,row['uid'],row['source'])
            except (ValueError,web.HTTPException):continue
            data=self.s.repo.decode(row['payload'])
            items.append({'id':row['id'],'account':str(row['uid']),'source':str(row['source']),
                'name':data['name'],'kind':data['kind'],'options':data['options'],'enabled':row['enabled'],
                'state':row['state'],'history_done':row['history_done'],'scanned':row['scanned'],
                'skipped':row['skipped'],'updated':row['updated'],'last_error':row['last_error'],
                'gallery_totals':self.gallery_counters.cached(row),
                'next_run':row['next_run'],'telegram_wait_until':row['telegram_wait_until'],
                'last_saved_at':row.get('last_saved_at'),
                'telegram_pause_started_at':row.get('display_pause_started_at',row.get('telegram_pause_started_at')),
                'telegram_pause_seconds':row.get('display_pause_seconds',row.get('telegram_pause_seconds')),
                'telegram_pause_until':row.get('display_pause_until',row.get('telegram_pause_until')),
                **{k:int(row[k]) for k in ('files','photos','videos','gifs','bytes')}})
        total=await self.used() if archive_id is None else sum(item['bytes'] for item in items)
        return {'items':items,'bytes':total,'limit':self.limit,'server_time':time.time()}

    async def used(self):
        return int(await self.s.repo.pool.fetchval("""SELECT COALESCE(sum(i.size),0) FROM descarga_panel_archive_items i
            JOIN descarga_panel_archive_sources a ON a.id=i.archive_id WHERE a.bot_id=$1""",self.s.bot_id) or 0)

    async def require_archive_confirmation(self,actor,uid,source,data):
        if data.get('authorized') is True:return
        # An existing source was registered only after explicit confirmation.
        # Reuse that decision only for the same bot, actor, account and source.
        confirmed=await self.s.repo.pool.fetchval("""SELECT 1 FROM descarga_panel_archive_sources
            WHERE bot_id=$1 AND actor=$2 AND uid=$3 AND source=$4""",self.s.bot_id,actor,uid,source)
        if not confirmed:raise ValueError('Confirma que tienes autorización para conservar el contenido.')

    async def configure(self,actor,data):
        from .web_panel import integer,name,source_id
        self.authorized(actor);await self.schema()
        if not isinstance(data,dict):raise ValueError('Solicitud no válida.')
        existing=data.get('id')
        if existing and data.get('enabled') is False:
            row=await self.source_row(actor,existing)
            await self.s.repo.pool.execute("UPDATE descarga_panel_archive_sources SET enabled=FALSE,state='paused',updated=$2 WHERE id=$1",row['id'],time.time())
            return {'ok':True}
        uid=integer(data.get('account'));handle=str(data.get('peer',''));packed=self.p.unpack(handle,'peer')
        source=source_id(packed)
        await self.scope(actor,uid,source)
        await self.require_archive_confirmation(actor,uid,source,data)
        options={k:bool(data.get(k,True)) for k in ('photos','videos','gifs','captions','replies')}
        if data.get('recover_managed') is True:options['recover_managed']=True
        if not any(options[k] for k in ('photos','videos','gifs')):raise ValueError('Selecciona fotos, videos o GIF.')
        async with self.p.account(actor,uid) as (client,generation):
            entity=await self.p.target(actor,uid,generation,client,handle)
            await self.member(actor,uid,source,client,entity,recover_managed=options.get('recover_managed') is True)
            latest=await client.get_messages(entity,limit=1)
            top=int(latest[0].id) if latest else 0
            old=await self.s.repo.pool.fetchrow('SELECT payload,history_before,history_done FROM descarga_panel_archive_sources WHERE bot_id=$1 AND actor=$2 AND uid=$3 AND source=$4',self.s.bot_id,actor,uid,source)
            same_options=bool(old and self.s.repo.decode(old['payload']).get('options')==options)
            payload=self.s.repo.encode({'handle':handle,'name':name(entity),'kind':'channel' if getattr(entity,'broadcast',False) else 'group','options':options})
            row=await self.s.repo.pool.fetchrow("""
              INSERT INTO descarga_panel_archive_sources(id,bot_id,actor,uid,source,generation,payload,history_before,highwater,updated)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
              ON CONFLICT(bot_id,actor,uid,source) DO UPDATE SET
                 enabled=TRUE,state=CASE WHEN descarga_panel_archive_sources.state='waiting' AND descarga_panel_archive_sources.next_run>EXCLUDED.updated THEN 'waiting' ELSE 'queued' END,payload=EXCLUDED.payload,generation=EXCLUDED.generation,
                 history_before=CASE WHEN $11 THEN descarga_panel_archive_sources.history_before ELSE EXCLUDED.history_before END,
                 history_done=CASE WHEN $11 THEN descarga_panel_archive_sources.history_done ELSE FALSE END,next_run=CASE WHEN descarga_panel_archive_sources.state='waiting' AND descarga_panel_archive_sources.next_run>EXCLUDED.updated THEN descarga_panel_archive_sources.next_run ELSE 0 END,updated=EXCLUDED.updated
              RETURNING id
              """,uuid.uuid4().hex,self.s.bot_id,actor,uid,source,generation,payload,top+1,top,time.time(),same_options)
            return {'ok':True,'id':row['id']}

    async def items(self,actor,archive_id,before=0):
        row=await self.source_row(actor,archive_id)
        rows=await self.s.repo.pool.fetch("""SELECT mid,kind,size,thumb_key,payload FROM descarga_panel_archive_items
             WHERE archive_id=$1 AND ($2::bigint=0 OR mid<$2) ORDER BY mid DESC LIMIT 61""",row['id'],before)
        items=[]
        for r in rows[:60]:
            data=self.s.repo.decode(r['payload']);data.update({'id':r['mid'],'kind':r['kind'],'size':r['size'],'thumb':bool(r['thumb_key'])})
            items.append(data)
        return {'items':items,'next':rows[59]['mid'] if len(rows)>60 else None}

    async def replies(self,actor,archive_id,mid,offset=0):
        row=await self.source_row(actor,archive_id)
        exists=await self.s.repo.pool.fetchval('SELECT 1 FROM descarga_panel_archive_items WHERE archive_id=$1 AND mid=$2',row['id'],mid)
        if not exists:raise web.HTTPNotFound()
        rows=await self.s.repo.pool.fetch('SELECT payload FROM descarga_panel_archive_replies WHERE archive_id=$1 AND target=$2 ORDER BY source,mid LIMIT 101 OFFSET $3',row['id'],mid,offset)
        return {'items':[self.s.repo.decode(r['payload']) for r in rows[:100]],'next':offset+100 if len(rows)>100 else None}

    async def file(self,request,actor,archive_id,mid,thumb=False):
        from .web_panel import HEADERS
        row=await self.source_row(actor,archive_id)
        r=await self.s.repo.pool.fetchrow('SELECT * FROM descarga_panel_archive_items WHERE archive_id=$1 AND mid=$2',row['id'],mid)
        if not r:raise web.HTTPNotFound()
        key=r['thumb_key'] if thumb else r['object_key']
        if not key:raise web.HTTPNotFound()
        kind='thumb' if thumb else 'archive'
        range_header=request.headers.get('Range')
        headers={'Accept-Encoding':'identity'}
        if range_header and not thumb:headers['Range']=range_header
        async with self.storage.http().stream(request.method,self.storage.path(kind,key),headers=headers) as upstream:
            if upstream.status_code==404:raise web.HTTPNotFound()
            if upstream.status_code==416:raise web.HTTPRequestRangeNotSatisfiable()
            if upstream.status_code not in (200,206):raise web.HTTPServiceUnavailable()
            data=self.s.repo.decode(r['payload'])
            filename=re.sub(r'[^a-zA-Z0-9._-]','_',str(data.get('name','archivo')))[:150] or 'archivo'
            response_headers=dict(HEADERS)
            for k in ('content-type','content-length','content-range','accept-ranges'):
                if k in upstream.headers:response_headers[k.title()]=upstream.headers[k]
            if not thumb and request.query.get('download')=='1':response_headers['Content-Disposition']='attachment; filename="'+filename+'"'
            if request.method=='HEAD':return web.Response(status=upstream.status_code,headers=response_headers)
            response=web.StreamResponse(status=upstream.status_code,headers=response_headers);await response.prepare(request)
            try:
                async for chunk in upstream.aiter_raw(262144):await response.write(chunk)
                await response.write_eof()
            except ConnectionResetError:pass
            return response

    async def state(self,archive_id,state,delay=15,detail='',telegram_seconds=None):
        now=time.time()
        await self.s.repo.pool.execute("""UPDATE descarga_panel_archive_sources
            SET state=CASE WHEN enabled THEN $2 ELSE 'paused' END,updated=$3,next_run=$4,last_error=$5,
                telegram_pause_started_at=CASE WHEN $2='waiting' THEN $3 ELSE telegram_pause_started_at END,
                telegram_pause_seconds=CASE WHEN $2='waiting' THEN $6::bigint ELSE telegram_pause_seconds END,
                telegram_pause_until=CASE WHEN $2='waiting' THEN $4 ELSE telegram_pause_until END
            WHERE id=$1""",archive_id,state,now,now+delay,detail[:240],telegram_seconds)

    async def foreground(self):
        # Yield to existing live panel transfers and existing bot deliveries.
        # A short cached check avoids a database request for every download chunk.
        while True:
            now=time.monotonic()
            if now>=self._archive_priority_until:
                self._archive_priority_busy=bool(await self.s.repo.pool.fetchval(
                    "SELECT 1 FROM descarga_jobs WHERE bot_id=$1 AND state IN ('queued','preparing','sending') LIMIT 1",self.s.bot_id))
                self._archive_priority_until=now+2
            if self.p.slots._value>=2 and self.p.transfers._value>=2 and not self._archive_priority_busy:return
            await asyncio.sleep(.5)

    async def still_enabled(self,row):
        now=await self.s.repo.pool.fetchrow('SELECT enabled,generation FROM descarga_panel_archive_sources WHERE id=$1',row['id'])
        if not now or not now['enabled'] or now['generation']!=row['generation']:raise ValueError('Respaldo pausado.')
        current=await self.s.repo.account(row['uid'])
        if not current or not current['session'] or current['generation']!=row['generation']:raise ValueError('Cuenta no disponible.')
        await self.scope(row['actor'],row['uid'],row['source'])

    async def store_reply(self,row,target,reply,peer):
        data=plain_reply(reply)
        if not data['text'].strip():return
        await self.s.repo.pool.execute("""INSERT INTO descarga_panel_archive_replies(archive_id,target,source,mid,payload)
            VALUES($1,$2,$3,$4,$5) ON CONFLICT(archive_id,target,source,mid) DO UPDATE SET payload=EXCLUDED.payload""",
            row['id'],target,peer,reply.id,self.s.repo.encode(data))

    async def item(self,row,data,client,entity,m,managed_recovery=False):
        from .web_panel import media_info,message_data
        kind=visual_kind(m,entity,managed_recovery);options=data['options']
        if kind and options[{'photo':'photos','video':'videos','gif':'gifs'}[kind]]:
            if await self.s.repo.pool.fetchval('SELECT 1 FROM descarga_panel_archive_items WHERE archive_id=$1 AND mid=$2',row['id'],m.id):return True
            info=media_info(m)
            if not info:return False
            original=getattr(m,'photo',None) or getattr(m,'document',None)
            if not getattr(original,'id',None):return False
            key=digest('original-v1',self.s.bot_id,row['actor'],row['uid'],row['source'],m.id,original.id)
            remaining=self.limit-await self.used()
            doc=getattr(m,'document',None);expected=int(getattr(doc,'size',0) or getattr(getattr(m,'file',None),'size',0) or 0) or None
            if remaining<=0 or (expected and expected>remaining):raise OverflowError('Límite R2 alcanzado.')
            # Do not retain incomplete, protected or temporary media.
            await self.still_enabled(row)
            try:
                existing=await self.storage.size('archive',key)
            except (httpx.HTTPError,ValueError) as exc:
                raise ArchiveTransferError('No se pudo consultar el objeto en R2.') from exc
            if existing and expected and existing==expected and existing<=remaining:size=existing
            else:
                size=await download_original(client,m,min(remaining,4*1024**3),
                    lambda:self.still_enabled(row),self.foreground,self.storage,key,info['mime'])
            await self.still_enabled(row)
            thumb_key=safe_thumbnail_key(self.s,row['uid'],row['generation'],row['source'],entity,m,info) or digest('archive-thumb-v1',key)
            if thumb_key:
                try:
                    old=await self.storage.thumb(thumb_key)
                    if not old:
                        image=await client.download_media(m,file=bytes,thumb='m' if getattr(m,'photo',None) else 0)
                        if image and len(image)<=2*1024*1024:
                            r=await self.storage.http().put(self.storage.path('thumb',thumb_key),content=image);r.raise_for_status()
                        else:thumb_key=None
                except (httpx.HTTPError,errors.RPCError,ValueError):thumb_key=None
            meta=message_data(m,False)
            if not meta:return False
            saved={'date':meta['date'],'grouped':meta['grouped'],'sender':meta['sender'],'name':info['name'],
                'mime':info['mime'],'duration':info.get('duration',0),'width':info.get('width',0),'height':info.get('height',0),
                'caption':meta['text'] if options['captions'] else ''}
            comment_due=time.time() if options['replies'] and getattr(entity,'broadcast',False) else None
            await self.s.repo.pool.execute("""WITH inserted AS (
                INSERT INTO descarga_panel_archive_items(archive_id,mid,kind,size,object_key,thumb_key,payload,comment_due)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(archive_id,mid) DO NOTHING RETURNING archive_id
                ) UPDATE descarga_panel_archive_sources a SET last_saved_at=EXTRACT(EPOCH FROM clock_timestamp())
                FROM inserted WHERE a.id=inserted.archive_id""",
                row['id'],m.id,kind,size,key,thumb_key,self.s.repo.encode(saved),comment_due)
            if options['replies'] and getattr(m,'reply_to_msg_id',None) and not getattr(getattr(m,'reply_to',None),'reply_to_peer_id',None):
                parent=await client.get_messages(entity,ids=m.reply_to_msg_id)
                if parent and safe_message(parent,entity) and getattr(parent,'message',''):await self.store_reply(row,m.id,parent,row['source'])
            return True
        if options['replies'] and safe_message(m,entity) and getattr(m,'reply_to_msg_id',None) and not getattr(getattr(m,'reply_to',None),'reply_to_peer_id',None) and getattr(m,'message',''):
            target=await client.get_messages(entity,ids=m.reply_to_msg_id)
            target_kind=visual_kind(target,entity) if target else None
            if target_kind and options[{'photo':'photos','video':'videos','gif':'gifs'}[target_kind]]:
                await self.store_reply(row,target.id,m,row['source']);return True
        return False

    async def comments(self,row,client,entity):
        """Only replies associated with this saved post, from an authorized discussion."""
        item=await self.s.repo.pool.fetchrow("""SELECT mid,comment_cursor FROM descarga_panel_archive_items
            WHERE archive_id=$1 AND comment_due<=$2 ORDER BY comment_due LIMIT 1""",row['id'],time.time())
        if not item:return False
        mid=item['mid'];cursor=item['comment_cursor'];delay=3600
        try:
            root=await client.get_messages(entity,ids=mid)
            if root and safe_message(root,entity) and getattr(getattr(root,'replies',None),'comments',False):
                found=0;checked={}
                async for reply in client.iter_messages(entity,reply_to=mid,reverse=True,min_id=cursor,limit=40):
                    await self.still_enabled(row)
                    peer=utils.get_peer_id(reply.peer_id);found+=1
                    if peer not in checked:
                        discussion=await client.get_entity(reply.peer_id)
                        try:await self.member(row['actor'],row['uid'],peer,client,discussion)
                        except (ValueError,web.HTTPException,errors.RPCError):checked[peer]=None
                        else:checked[peer]=discussion
                    if checked[peer] is not None and safe_message(reply,checked[peer]):
                        await self.store_reply(row,mid,reply,peer)
                    cursor=max(cursor,reply.id)
                if found>=40:delay=3
                elif found:delay=180
        except errors.FloodWaitError:raise
        except (errors.RPCError,ValueError,web.HTTPException):delay=3600
        await self.s.repo.pool.execute('UPDATE descarga_panel_archive_items SET comment_cursor=$3,comment_due=$4 WHERE archive_id=$1 AND mid=$2',row['id'],mid,cursor,time.time()+delay)
        return True

    async def update_gallery_totals(self,row,client,entity):
        if self._archive_priority_busy or self.p.slots._value<2 or self.p.transfers._value<2:return
        await self.gallery_counters.refresh(row,client,entity)

    async def step(self,row):
        data=self.s.repo.decode(row['payload']);actor,uid=row['actor'],row['uid'];marker=ACTOR.set(actor)
        try:
            self.archive_phase='validar cuenta'
            await self.still_enabled(row);await self.foreground()
            self.archive_phase='conectar Telegram'
            async with asyncio.timeout(900),connected_parallel(self.s,uid) as client:
                client.flood_sleep_threshold=0
                if hasattr(client,'set_receive_updates'):await client.set_receive_updates(False)
                self.archive_phase='validar origen'
                entity=await self.p.target(actor,uid,row['generation'],client,data['handle'])
                managed_recovery=await self.member(actor,uid,row['source'],client,entity,recover_managed=data['options'].get('recover_managed') is True)
                self.archive_phase='leer historial'
                await self.state(row['id'],'syncing',30)
                # Reuse one verified connection for a bounded batch. New arrivals
                # take precedence; do not reconnect or refetch a page per file.
                batch_deadline=time.monotonic()+90
                new=await client.get_messages(entity,min_id=row['highwater'],reverse=True,limit=48)
                if new:rows=new;forward=True
                elif not row['history_done']:
                    if data['options']['replies'] and getattr(entity,'broadcast',False) and row['scanned']%5==0:await self.comments(row,client,entity)
                    rows=await client.get_messages(entity,offset_id=row['history_before'],limit=48);forward=False
                    if not rows:
                        await self.s.repo.pool.execute('UPDATE descarga_panel_archive_sources SET history_done=TRUE WHERE id=$1',row['id'])
                        await self.state(row['id'],'current',15)
                        await self.update_gallery_totals(row,client,entity);return
                else:
                    if data['options']['replies'] and getattr(entity,'broadcast',False):await self.comments(row,client,entity)
                    await self.state(row['id'],'current',15)
                    await self.update_gallery_totals(row,client,entity);return
                for index,m in enumerate(rows):
                    # Finish an in-flight file, but yield between files so other
                    # groups and normal operations get a chance to run.
                    if index and time.monotonic()>=batch_deadline:break
                    await self.still_enabled(row);await self.foreground()
                    self.archive_phase='guardar archivo'
                    saved=await self.item(row,data,client,entity,m,managed_recovery=managed_recovery is True)
                    field='highwater' if forward else 'history_before'
                    await self.s.repo.pool.execute('UPDATE descarga_panel_archive_sources SET '+field+'=$2,scanned=scanned+1,skipped=skipped+$3,updated=$4 WHERE id=$1',
                        row['id'],m.id,0 if saved else 1,time.time())
                await self.state(row['id'],'syncing',1)
                await self.update_gallery_totals(row,client,entity)
        finally:ACTOR.reset(marker)

    async def loop(self):
        while True:
            try:
                if not self.s.ready:await asyncio.sleep(2);continue
                await self.schema()
                row=await self.s.repo.pool.fetchrow("""SELECT a.* FROM descarga_panel_archive_sources a
                    WHERE a.bot_id=$1 AND a.enabled AND a.next_run<=$2
                    AND NOT EXISTS (SELECT 1 FROM descarga_panel_archive_sources w
                        WHERE w.bot_id=a.bot_id AND w.uid=a.uid AND w.state='waiting' AND w.next_run>$2)
                    ORDER BY a.next_run,a.updated LIMIT 1""",self.s.bot_id,time.time())
                if not row:await asyncio.sleep(3);continue
                # Separate advisory namespace, not the existing Telegram account locks.
                async with self.s.repo.pool.acquire() as lock:
                    if not await lock.fetchval('SELECT pg_try_advisory_lock(9158,hashtext($1))',row['id']):
                        await asyncio.sleep(2);continue
                    try:
                        try:await self.step(row)
                        except OverflowError:await self.state(row['id'],'limit',300)
                        except errors.FloodWaitError as e:await self.state(row['id'],'waiting',max(30,e.seconds+5),'Telegram solicitó una espera de '+str(e.seconds)+' segundos.',telegram_seconds=e.seconds)
                        except (web.HTTPForbidden,errors.ChannelPrivateError) as exc:
                            await self.state(row['id'],'unavailable',180,'Acceso no disponible: '+self.archive_phase+' ('+type(exc).__name__+').')
                        except ArchiveTransferError as exc:
                            LOG.warning('Archive transfer delayed (%s)',type(exc.__cause__ or exc).__name__)
                            await self.state(row['id'],'retry',30,str(exc))
                        except ValueError as exc:
                            # Only fixed, non-sensitive access messages are shown to the owner.
                            allowed=('Origen protegido o no autorizado para respaldo.','El grupo o canal no permite este respaldo.',
                                'La cuenta vinculada debe seguir teniendo acceso autorizado al grupo o canal.','La recuperación de un grupo propio requiere una cuenta que pueda administrarlo.','El origen tiene /lock.',
                                'El origen tiene una restricción de descarga.','Cuenta no disponible.','Respaldo pausado.',
                                'El chat no corresponde a esta cuenta. Abre su lista otra vez.',
                                'El respaldo de una cuenta de otro titular requiere autorización específica de archivo, no solo permiso de revisión.')
                            detail=str(exc) if str(exc) in allowed else self.archive_phase+' ('+type(exc).__name__+').'
                            await self.state(row['id'],'unavailable' if self.archive_phase in ('validar cuenta','conectar Telegram','validar origen') else 'retry',90,detail)
                        except Exception as exc:
                            LOG.warning('Archive slice delayed (%s, %s)',self.archive_phase,type(exc).__name__)
                            await self.state(row['id'],'retry',60,self.archive_phase+' ('+type(exc).__name__+').')
                    finally:await lock.execute('SELECT pg_advisory_unlock(9158,hashtext($1))',row['id'])
            except asyncio.CancelledError:raise
            except Exception:LOG.warning('Archive scheduler delayed');await asyncio.sleep(10)

    async def handle(self,request,actor,op):
        from .web_panel import HEADERS,integer
        if op=='archive-list' and request.method=='GET':data=await self.listing(actor,request.query.get('id'))
        elif op=='archive-configure' and request.method=='POST':data=await self.configure(actor,await request.json())
        elif op=='archive-items' and request.method=='GET':data=await self.items(actor,request.query.get('id',''),integer(request.query.get('before','0'),0))
        elif op=='archive-replies' and request.method=='GET':data=await self.replies(actor,request.query.get('id',''),integer(request.query.get('message')),integer(request.query.get('offset','0'),0))
        elif op in ('archive-file','archive-thumb') and request.method in ('GET','HEAD'):
            return await self.file(request,actor,request.query.get('id',''),integer(request.query.get('message')),op=='archive-thumb')
        else:raise web.HTTPNotFound()
        return web.json_response(data,headers=HEADERS)
