"""Opt-in, per-administrator web credentials. No linked-account sessions are changed."""
import asyncio
import hashlib
import hmac
import json
import re
import secrets
from aiohttp import web
from .moderation import authorized
from .creator_access import police

def key(panel, actor):
    return f'web-panel-browser-credential:{panel.s.bot_id}:{actor}'

def digest(password, salt):
    return hashlib.scrypt(password.encode('utf-8'), salt=bytes.fromhex(salt),
                          n=32768, r=8, p=1, maxmem=64*1024*1024).hex()

async def record(panel, actor):
    try:
        value=json.loads(await panel.s.repo.setting(key(panel,actor)) or '{}')
        return value if isinstance(value,dict) else {}
    except (TypeError,ValueError):
        return {}

async def body(request):
    if request.content_length is not None and request.content_length>4096:
        raise web.HTTPRequestEntityTooLarge(max_size=4096,actual_size=request.content_length)
    try:
        chunks=[];size=0
        async for chunk in request.content.iter_chunked(1024):
            size+=len(chunk)
            if size>4096:raise ValueError()
            chunks.append(chunk)
        raw=b''.join(chunks)
        data=json.loads(raw)
        if not isinstance(data,dict):raise ValueError()
        return data
    except (TypeError,ValueError,UnicodeError):
        raise web.HTTPBadRequest(text='Formulario no válido.') from None

async def register(panel,request,session):
    actor=session['actor']
    if not authorized(actor) or not police(actor):raise web.HTTPForbidden()
    panel.rate('browser-password-set:'+str(actor),3)
    data=await body(request)
    password=data.get('password')
    if not isinstance(password,str) or not 1<=len(password)<=128:
        raise ValueError('La contraseña no puede estar vacía ni superar 128 caracteres.')
    salt=secrets.token_hex(16)
    hashed=await asyncio.to_thread(digest,password,salt)
    epoch=secrets.token_hex(16)
    await panel.s.repo.set_setting(key(panel,actor),json.dumps({
        'salt':salt,'hash':hashed,'epoch':epoch,'version':session['version']}))
    return epoch

async def verify(panel,request):
    panel.rate('browser-login:global',30)
    panel.rate('browser-login:remote:'+str(request.remote),10)
    data=await body(request)
    raw=str(data.get('uid','')).strip()
    password=data.get('password')
    if not re.fullmatch(r'[1-9][0-9]{0,18}',raw) or int(raw)>=2**63 or not isinstance(password,str) or not 1<=len(password)<=128:
        raise web.HTTPUnauthorized()
    actor=int(raw)
    panel.rate('browser-login:actor:'+str(actor),5)
    permitted=authorized(actor) and police(actor)
    saved=await record(panel,actor) if permitted else {}
    salt=saved.get('salt','0'*32)
    hashed=saved.get('hash','0'*128)
    actual=await asyncio.to_thread(digest,password,salt)
    version=(await panel.s.repo.setting(f'web-panel-version:{panel.s.bot_id}:{actor}') or '0') if permitted else None
    if not permitted or not saved.get('epoch') or saved.get('version')!=version or not hmac.compare_digest(actual,hashed):
        raise web.HTTPUnauthorized()
    return actor,version,saved['epoch']

async def check(panel,actor,epoch):
    if not police(actor):raise web.HTTPForbidden()
    saved=await record(panel,actor)
    if not saved.get('epoch') or not hmac.compare_digest(str(saved['epoch']),str(epoch)):
        raise web.HTTPUnauthorized()
