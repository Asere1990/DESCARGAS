import os
from aiohttp import web
from descargas_app import mount
from descargas_app.scalable import ScaleService
os.umask(0o077)
os.environ['DESCARGAS_ROLE']='web'
app=web.Application(client_max_size=512*1024)
service=mount(app,prefix='',service_factory=ScaleService)
from descargas_app.gallery_protection import mount_protection
mount_protection(app,service)
from descargas_app.web_panel import mount_panel
gallery_panel=mount_panel(app,service)
from descargas_app.gallery_transfer import mount_gallery_transfer
mount_gallery_transfer(app,service,gallery_panel,"DESCARGAS")
from web_galerias.app import mount as mount_web_galerias
mount_web_galerias(app,service)
# Readiness is separate from the legacy informational health endpoint.
async def ready(request):
    return web.json_response({'ready':service.ready},status=200 if service.ready else 503)
app.router.add_get('/readyz',ready)
if __name__=='__main__':
    web.run_app(app,host='0.0.0.0',port=int(os.environ.get('PORT','10000')),access_log=None)
