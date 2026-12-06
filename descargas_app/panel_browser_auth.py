"""Browser administrator login from the service's USUARIO and PASSWORD secrets."""
import hashlib
import hmac
import json
import os
import re
from aiohttp import web
from .moderation import authorized
from .creator_access import police

_UNCONFIGURED='PENDIENTE_CONFIGURAR'

def credentials():
    username=os.environ.get('USUARIO','')
    password=os.environ.get('PASSWORD','')
    key=os.environ.get('DESCARGAS_SESSION_KEY','')
    if (not re.fullmatch(r'[1-9][0-9]{0,18}',username) or int(username)>=2**63
        or not password or password==_UNCONFIGURED or not key):
        return None
    actor=int(username)
    if not authorized(actor) or not police(actor):
        return None
    epoch=hmac.new(key.encode('utf-8'),
        json.dumps(['panel-browser-env-v1',username,password],ensure_ascii=False).encode('utf-8'),
        hashlib.sha256).hexdigest()
    return username,password,actor,'env-v1:'+epoch

async def body(request):
    if request.content_length is not None and request.content_length>4096:
        raise web.HTTPRequestEntityTooLarge(max_size=4096,actual_size=request.content_length)
    try:
        chunks=[];size=0
        async for chunk in request.content.iter_chunked(1024):
            size+=len(chunk)
            if size>4096:raise ValueError()
            chunks.append(chunk)
        data=json.loads(b''.join(chunks))
        if not isinstance(data,dict):raise ValueError()
        return data
    except (TypeError,ValueError,UnicodeError):
        raise web.HTTPBadRequest(text='Formulario no válido.') from None

async def verify(panel,request):
    panel.rate('browser-login:global',30)
    panel.rate('browser-login:remote:'+str(request.remote),10)
    data=await body(request)
    username=data.get('uid')
    password=data.get('password')
    config=credentials()
    if config is None:
        raise web.HTTPServiceUnavailable()
    if not isinstance(username,str) or not isinstance(password,str):
        raise web.HTTPUnauthorized()
    expected_user,expected_password,actor,epoch=config
    panel.rate('browser-login:actor:'+str(actor),5)
    user_ok=hmac.compare_digest(username.encode('utf-8'),expected_user.encode('utf-8'))
    password_ok=hmac.compare_digest(password.encode('utf-8'),expected_password.encode('utf-8'))
    if not (user_ok and password_ok):
        raise web.HTTPUnauthorized()
    version=await panel.s.repo.setting(f'web-panel-version:{panel.s.bot_id}:{actor}') or '0'
    return actor,version,epoch

async def check(panel,actor,epoch):
    config=credentials()
    if config is None or actor!=config[2] or not isinstance(epoch,str) or not hmac.compare_digest(config[3],epoch):
        raise web.HTTPUnauthorized()
