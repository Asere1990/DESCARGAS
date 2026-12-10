"""Low-priority, private R2 recovery catalog for already-authorized archive rows.

No Telegram requests, media downloads, linked sessions, or source writes.
Immutable content-addressed pages precede the manifest commit. Render remains
the primary database. Only the authorized archive's recovery fields are copied.
"""
import asyncio
import hashlib
import json
import logging
import re
import time
from collections import OrderedDict

from .creator_access import ACTOR

LOG=logging.getLogger(__name__)
PAGE=80
MAX_JSON=8*1024*1024
FIELDS=('date','sender','name','mime','duration','width','height','caption')
REPLY_FIELDS=('date','sender','text')

def encoded(value):
    raw=json.dumps(value,ensure_ascii=False,separators=(',',':'),sort_keys=True,allow_nan=False).encode('utf-8')
    if not 0<len(raw)<=MAX_JSON:raise ValueError('Recovery metadata page too large')
    return raw

def item_record(row,data):
    record={k:data[k] for k in FIELDS if k in data}
    record.update({'message_id':str(row['mid']),'kind':row['kind'],'size':int(row['size']),
        'object_key':row['object_key'],'thumbnail_key':row['thumb_key'],
        'album_id':str(data['grouped']) if data.get('grouped') is not None else None})
    return record

def reply_record(row,data):
    record={k:data[k] for k in REPLY_FIELDS if k in data}
    record.update({'target_message_id':str(row['target']),'source_id':str(row['source']),'message_id':str(row['mid'])})
    return record

class PanelMetadataBackup:
    def __init__(self,archive):
        self.archive=archive
        self.s=archive.s
        self.storage=archive.storage
        self.task=None
        self.completed={}
        self.next_due={}
        self.confirmed_pages=OrderedDict()

    async def start(self):
        if self.storage.ready and self.task is None:self.task=asyncio.create_task(self.run())

    async def stop(self):
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task,return_exceptions=True)
            self.task=None

    def url(self,archive_id,path):
        if not self.storage.ready or not re.fullmatch(r'[a-f0-9]{32}',archive_id) or not re.fullmatch(r'manifest\.json|pages/[a-f0-9]{64}\.json',path):
            raise ValueError('Invalid metadata path')
        return self.storage.url+'/v1/'+self.storage.system+'/metadata/'+archive_id+'/'+path

    async def put(self,archive_id,path,raw,immutable=False):
        cache_key=(archive_id,path)
        if immutable and cache_key in self.confirmed_pages:
            self.confirmed_pages.move_to_end(cache_key)
            return
        await self.archive.foreground()
        await asyncio.sleep(.2)
        url=self.url(archive_id,path);client=self.storage.http()
        async def verify(response):
            response.raise_for_status()
            if response.content!=raw:raise ValueError('Metadata bytes not confirmed')
        if immutable:
            old=await client.get(url,timeout=8,headers={'Accept-Encoding':'identity'})
            if old.status_code==200:
                await verify(old)
                self.confirmed_pages[cache_key]=True
                if len(self.confirmed_pages)>20000:self.confirmed_pages.popitem(last=False)
                return
            if old.status_code!=404:old.raise_for_status()
        result=await client.put(url,content=raw,headers={'Content-Type':'application/json'},timeout=20)
        result.raise_for_status()
        if int(result.json().get('size',-1))!=len(raw):raise ValueError('Metadata write not confirmed')
        confirmation=await client.get(url,timeout=8,headers={'Accept-Encoding':'identity'})
        await verify(confirmation)
        if immutable:
            self.confirmed_pages[cache_key]=True
            if len(self.confirmed_pages)>20000:self.confirmed_pages.popitem(last=False)

    async def page(self,archive_id,kind,records):
        raw=encoded({'schema':1,'archive_id':archive_id,'kind':kind,'records':records})
        path='pages/'+hashlib.sha256(raw).hexdigest()+'.json'
        await self.put(archive_id,path,raw,immutable=True)
        return path

    async def snapshot(self,row):
        archive_id=row['id'];actor=row['actor'];uid=row['uid'];source=row['source']
        marker=ACTOR.set(actor)
        try:
            await self.archive.scope(actor,uid,source)
            data=self.s.repo.decode(row['payload'])
            pages=[];reply_pages=[];counts={'photo':0,'video':0,'gif':0};total=0;count=0;replies=0
            cursor=0
            while True:
                await self.archive.foreground()
                rows=await self.s.repo.pool.fetch("""SELECT mid,kind,size,object_key,thumb_key,payload
                    FROM descarga_panel_archive_items WHERE archive_id=$1 AND mid>$2 ORDER BY mid LIMIT $3""",archive_id,cursor,PAGE)
                if not rows:break
                records=[]
                for item in rows:
                    records.append(item_record(item,self.s.repo.decode(item['payload'])))
                    counts[item['kind']]=counts.get(item['kind'],0)+1
                    total+=int(item['size']);count+=1
                pages.append(await self.page(archive_id,'items',records))
                cursor=rows[-1]['mid']
                if len(rows)<PAGE:break
            cursor=(0,-9223372036854775808,0)
            while True:
                await self.archive.foreground()
                rows=await self.s.repo.pool.fetch("""SELECT r.target,r.source,r.mid,r.payload
                    FROM descarga_panel_archive_replies r JOIN descarga_panel_archive_items i
                    ON i.archive_id=r.archive_id AND i.mid=r.target
                    WHERE r.archive_id=$1 AND (r.target,r.source,r.mid)>($2,$3,$4)
                    ORDER BY r.target,r.source,r.mid LIMIT $5""",archive_id,*cursor,PAGE)
                if not rows:break
                records=[reply_record(item,self.s.repo.decode(item['payload'])) for item in rows]
                reply_pages.append(await self.page(archive_id,'replies',records));replies+=len(records)
                cursor=tuple(rows[-1][k] for k in ('target','source','mid'))
                if len(rows)<PAGE:break
            # Publish the recovery catalog only after every referenced page was confirmed.
            # Concurrent archival writes are picked up in the next pass; no long DB transaction.
            manifest={'schema':1,'archive_id':archive_id,'system':self.storage.system,
                'name':data['name'],'source_id':str(source),'kind':data['kind'],
                'options':{k:bool(data['options'].get(k)) for k in ('photos','videos','gifs','captions','replies')},
                'original_bucket':self.storage.system+'-archive-media',
                'thumbnail_bucket':self.storage.system+'-thumbnail-cache',
                'item_pages':pages,'reply_pages':reply_pages,'files':count,'bytes':total,
                'counts':counts,'replies':replies,
                'ordering':'message_id ascending; album_id groups media',
                'format':'private archive recovery catalog; relative page paths; object_key is the original R2 key'}
            fingerprint=hashlib.sha256(encoded(manifest)).hexdigest()
            if self.completed.get(archive_id)==fingerprint:return
            await self.archive.scope(actor,uid,source)
            await self.put(archive_id,'manifest.json',encoded({**manifest,'exported_at':int(time.time())}))
            self.completed[archive_id]=fingerprint
        finally:ACTOR.reset(marker)

    async def run(self):
        await asyncio.sleep(8)
        while True:
            try:
                if not self.s.ready:await asyncio.sleep(5);continue
                await self.archive.schema()
                cursor=''
                while True:
                    rows=await self.s.repo.pool.fetch("""SELECT id,actor,uid,source,payload
                        FROM descarga_panel_archive_sources WHERE bot_id=$1 AND id>$2
                        ORDER BY id LIMIT 20""",self.s.bot_id,cursor)
                    if not rows:break
                    for row in rows:
                        if time.monotonic()<self.next_due.get(row['id'],0):continue
                        try:
                            await self.snapshot(row)
                            self.next_due[row['id']]=time.monotonic()+120
                        except asyncio.CancelledError:raise
                        except Exception as exc:
                            LOG.warning('Private recovery catalog delayed (%s)',type(exc).__name__)
                            self.next_due[row['id']]=time.monotonic()+60
                        await asyncio.sleep(.5)
                    cursor=rows[-1]['id']
                    if len(rows)<20:break
                await asyncio.sleep(15)
            except asyncio.CancelledError:raise
            except Exception as exc:
                LOG.warning('Recovery catalog scheduler delayed (%s)',type(exc).__name__)
                await asyncio.sleep(15)
