"""Private R2 transport, independent of Telegram sessions and bot delivery."""
import asyncio
import hashlib
import logging
import os
import re
import time
import httpx

LOG=logging.getLogger(__name__)
PART=8*1024*1024
MAX_THUMB=2*1024*1024
PANEL_URL='https://panel-private-storage.asainz1990.workers.dev'
def digest(*values):
    return hashlib.sha256(('\x1f'.join(str(v) for v in values)).encode()).hexdigest()

def safe_thumbnail_key(service,uid,generation,source,entity,message,info,paid_index=None,purchase=None):
    from .protected import sources
    media=getattr(message,'media',None)
    if (source>=0 or source in sources() or purchase is not None or paid_index is not None
        or getattr(entity,'noforwards',False) or getattr(message,'noforwards',False)
        or getattr(message,'ttl_period',None) or getattr(media,'ttl_seconds',None)
        or type(media).__name__=='MessageMediaPaidMedia' or info.get('type') not in ('photo','video')):
        return None
    item=getattr(message,'photo',None) or getattr(message,'document',None)
    ident=getattr(item,'id',None)
    if not ident:return None
    return digest('thumb-v1',service.bot_id,uid,generation,source,message.id,ident,info.get('size'),info.get('width'),info.get('height'))

class Storage:
    def __init__(self):
        self.url=os.getenv('PANEL_STORAGE_URL','').rstrip('/')
        self.token=os.getenv('PANEL_STORAGE_TOKEN','')
        self.system=os.getenv('PANEL_STORAGE_SYSTEM','')
        self.client=None;self.pending={};self.warn_at=0

    @property
    def ready(self):
        return self.url==PANEL_URL and self.system in ('datos','descargas') and len(self.token)>=64

    def path(self,kind,key):
        if not self.ready or kind not in ('thumb','archive') or not re.fullmatch(r'[a-f0-9]{64}',key):
            raise ValueError('Almacenamiento privado no disponible.')
        return self.url+'/v1/'+self.system+'/'+kind+'/'+key

    def http(self):
        if not self.ready:raise ValueError('Almacenamiento privado no disponible.')
        if self.client is None or self.client.is_closed:
            self.client=httpx.AsyncClient(headers={'Authorization':'Bearer '+self.token},follow_redirects=False,trust_env=False,
                timeout=httpx.Timeout(45,connect=5),limits=httpx.Limits(max_connections=6,max_keepalive_connections=4))
        return self.client

    def warn(self):
        if time.monotonic()-self.warn_at>120:
            self.warn_at=time.monotonic();LOG.warning('Private R2 storage temporarily unavailable')

    async def thumb(self,key):
        if not key or not self.ready:return None
        try:
            async with asyncio.timeout(2.5):
                r=await self.http().get(self.path('thumb',key),timeout=2)
                if r.status_code==404:return None
                r.raise_for_status()
                if r.headers.get('content-type','').split(';')[0]!='image/jpeg' or not 0<len(r.content)<=MAX_THUMB:return None
                return r.content
        except (httpx.HTTPError,TimeoutError):self.warn();return None

    def save_thumb(self,key,data):
        if not key or not self.ready or not data or len(data)>MAX_THUMB or key in self.pending or len(self.pending)>=96:return
        async def save():
            try:
                async with asyncio.timeout(25):
                    r=await self.http().put(self.path('thumb',key),content=data,timeout=15)
                    r.raise_for_status()
            except (httpx.HTTPError,TimeoutError):self.warn()
            finally:self.pending.pop(key,None)
        self.pending[key]=asyncio.create_task(save())

    async def size(self,kind,key):
        r=await self.http().head(self.path(kind,key))
        if r.status_code==404:return None
        r.raise_for_status()
        return int(r.headers['content-length'])

    async def upload(self,key,mime,chunks,limit,expected=None):
        """Bounded-memory, exact byte validation; publish only complete original files."""
        path=self.path('archive',key)
        headers={'X-Media-Type':mime or 'application/octet-stream'}
        upload=None;parts=[];buffer=bytearray();total=0
        async def part(data):
            nonlocal upload
            if upload is None:
                r=await self.http().post(path,params={'op':'start'},headers=headers);r.raise_for_status()
                upload=r.json()['uploadId']
            n=len(parts)+1
            r=await self.http().put(path,params={'op':'part','upload':upload,'part':n},content=data)
            r.raise_for_status();v=r.json()
            if v.get('partNumber')!=n or not v.get('etag'):raise ValueError('Parte R2 no confirmada.')
            parts.append(v)
        try:
            async for chunk in chunks:
                if not chunk:continue
                total+=len(chunk)
                if total>limit:raise ValueError('Límite de almacenamiento alcanzado.')
                buffer.extend(chunk)
                while len(buffer)>PART:
                    block=bytes(buffer[:PART]);del buffer[:PART];await part(block)
            if total<=0 or (expected and expected!=total):raise ValueError('Archivo incompleto; se reintentará.')
            if upload is None:
                r=await self.http().put(path,headers=headers,content=bytes(buffer));r.raise_for_status()
            else:
                if buffer:await part(bytes(buffer))
                r=await self.http().post(path,params={'op':'complete','upload':upload},json=parts);r.raise_for_status()
            if int(r.json().get('size',-1))!=total or await self.size('archive',key)!=total:raise ValueError('Tamaño R2 no confirmado.')
            return total
        except BaseException:
            if upload:
                try:await asyncio.shield(self.http().post(path,params={'op':'abort','upload':upload},timeout=10))
                except Exception:pass
            raise

    async def close(self):
        if self.pending:
            try:await asyncio.wait_for(asyncio.gather(*tuple(self.pending.values()),return_exceptions=True),timeout=3)
            except TimeoutError:pass
        if self.client is not None:await self.client.aclose()
