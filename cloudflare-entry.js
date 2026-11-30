import { DurableObject } from "cloudflare:workers";
const SERVICE="web-galerias",PORT=10000,ORIGIN="https://galerias.cubanas.net";
const response=(value,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
export const mode=env=>env.CF_MIGRATION_MODE==="verify"?"verify":env.CF_MIGRATION_MODE==="live"&&env.WG_CUTOVER_CONFIRMED==="1"?"live":"staged";
function matches(a,b){if(typeof a!=="string"||typeof b!=="string"||a.length!==b.length||b.length<31)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;}
export function verifyRequest(req,env){return new URL(req.url).pathname==="/__migration/check"&&req.method==="GET"&&typeof env.CF_MIGRATION_CHECK_TOKEN==="string"&&env.CF_MIGRATION_CHECK_TOKEN.length>=24&&matches(req.headers.get("Authorization")||"","Bearer "+env.CF_MIGRATION_CHECK_TOKEN);}
export class AppContainer extends DurableObject {
  async ensure(){
    // A running container has already been checked by this Durable Object.
    // Do not serialize every media request behind storage/control-plane calls.
    const desired=mode(this.env),c=this.ctx.container;
    if(c?.running&&desired!=="staged"&&this._wgReadyMode===desired&&Date.now()-this._wgReadyAt<120000)return true;
    return this.ctx.blockConcurrencyWhile(async()=>{
      if(c?.running&&desired!=="staged"&&this._wgReadyMode===desired&&Date.now()-this._wgReadyAt<120000)return true;
      this._wgReadyMode=null;
      const previous=await this.ctx.storage.get("mode"),origin=await this.ctx.storage.get("public-origin");
      if(!c)throw Error("container unavailable");
      if(c.running&&(desired==="staged"||previous!==desired||origin!==ORIGIN)){c.signal(15);return false;}
      if(desired==="staged")return false;
      if(!c.running){
        const runtime={};
        for(const [k,v] of Object.entries(this.env)){
          if(typeof v==="string"&&/^[A-Z_][A-Z0-9_]*$/.test(k)&&!k.startsWith("CF_")&&!["PATH","HOME","PYTHONPATH"].includes(k))runtime[k]=v;
        }
        runtime.PORT=String(PORT);runtime.CF_MIGRATION_MODE=desired;
        runtime.WG_PUBLIC_ORIGIN=ORIGIN;
        await this.ctx.storage.put("mode",desired);
        await this.ctx.storage.put("public-origin",ORIGIN);
        c.start({enableInternet:true,env:runtime});
        this.ctx.waitUntil(c.monitor().catch(()=>console.warn("Gallery container stopped")));
      }
      await c.setInactivityTimeout(10*60*1000);
      this._wgReadyMode=desired;this._wgReadyAt=Date.now();
      return true;
    });
  }
  async verifyReadOnly(){
    if(mode(this.env)!=="verify")return;
    const key="wg-readonly-migration-v3";
    if(await this.ctx.storage.get(key))return;
    const attempts=Number(await this.ctx.storage.get(key+"-attempts")||0);
    if(attempts>=3)return;
    await this.ctx.storage.put(key+"-attempts",attempts+1);
    let report={ok:false,read_only:true,error:"container_unavailable"};
    try{
      if(!await this.ensure())return;
      for(let i=0;i<24;i++){
        try{
          const r=await this.ctx.container.getTcpPort(PORT).fetch("http://localhost:"+PORT+"/__migration/check");
          const v=await r.json();
          const checked=x=>({ok:x?.ok===true,account_rows:Number.isInteger(x?.account_rows)?x.account_rows:null,error_type:typeof x?.error_type==="string"&&/^[A-Za-z0-9_]{1,80}$/.test(x.error_type)?x.error_type:null});
          report={ok:r.ok&&v.ok===true&&v.read_only===true,read_only:v.read_only===true,descargas:checked(v.descargas),datos:checked(v.datos),r2:{ok:v.r2?.ok===true},bot_feed:{ok:v.bot_feed?.ok===true},bot_public:{ok:v.bot_public?.ok===true},payments:{ok:v.payments?.ok===true,base:v.payments?.base===true,plus:v.payments?.plus===true,signature_configured:v.payments?.signature_configured===true},status:r.status};
          break;
        }catch(e){if(i<23)await scheduler.wait(1500);}
      }
      if(report.ok)await this.ctx.storage.put(key,true);
    }catch(e){report={ok:false,read_only:true,error:"verification_unavailable"};}
    finally{
      console.log("WG_MIGRATION_READONLY_V3 "+JSON.stringify(report));
      try{if(this.ctx.container?.running)await this.ctx.container.destroy("Read-only gallery check complete");}catch{}
    }
    return report;
  }
  async tick(){
    if(mode(this.env)!=="live")return;
    if(await this.ensure())try{await this.ctx.container.getTcpPort(PORT).fetch("http://localhost:"+PORT+"/readyz");}catch{}
  }
  async fetch(request){
    const desired=mode(this.env),path=new URL(request.url).pathname;
    if(desired==="staged")return response({service:SERVICE,mode:desired,ready:false},503);
    if(desired==="verify"&&!verifyRequest(request,this.env))return response({error:"Not found"},404);
    if(desired==="live"&&path.startsWith("/__migration/"))return response({error:"Not found"},404);
    try{
      if(!await this.ensure())return response({service:SERVICE,ready:false},503);
      const internal=new URL(request.url);internal.protocol="http:";
      const forwarded=new Request(internal,request);
      forwarded.headers.set("X-Forwarded-Proto","https");
      forwarded.headers.set("X-Forwarded-Host",new URL(request.url).host);
      if(desired==="verify")forwarded.headers.delete("Authorization");
      if(desired==="verify"){
        let last;
        for(let i=0;i<10;i++){try{return await this.ctx.container.getTcpPort(PORT).fetch(forwarded.clone());}catch(e){last=e;if(i<9)await scheduler.wait(1500);}}
        throw last;
      }
      return await this.ctx.container.getTcpPort(PORT).fetch(forwarded);
    }catch(e){console.warn("GALLERY_PROXY_FAILURE "+JSON.stringify({type:e?.name||"Error"}));return response({service:SERVICE,ready:false},503);}
  }
}
export default{
  async fetch(request,env){
    const desired=mode(env),url=new URL(request.url);
    if(url.pathname==="/__migration/status")return response({service:SERVICE,mode:desired,ready:false});
    if(desired==="staged")return response({service:SERVICE,mode:desired,ready:false},503);
    if(desired==="verify"&&!verifyRequest(request,env))return response({error:"Not found"},404);
    const target=env.APP.getByName(desired==="verify"?"readonly-check-v3":"single");
    // Post-payment navigation is a hint only; bootstrap still checks signed Telegram auth and paid access.
    // Patch the existing frontend asset at the edge without rebuilding or restarting the gallery container.
    if(desired==="live"&&request.method==="GET"&&url.pathname==="/web-galerias/static/app.js"){
      const req=new Request(request);req.headers.delete("If-None-Match");req.headers.delete("If-Modified-Since");
      const upstream=await target.fetch(req);
      if(!upstream.ok||upstream.status!==200)return upstream;
      const source=await upstream.text();
      const marker='await restoreGalleryReturnPosition();';
      const replacement='if(tg?.initDataUnsafe?.start_param==="plus_paid"&&S.me?.allowed){show("library");}else{await restoreGalleryReturnPosition();}';
      const patched=source.includes(replacement)?source:source.replace(marker,replacement);
      const headers=new Headers(upstream.headers);
      for(const name of ["Content-Length","Content-Encoding","ETag","Last-Modified"])headers.delete(name);
      headers.set("Cache-Control","no-cache");
      return new Response(patched,{status:upstream.status,headers});
    }
    return target.fetch(request);
  },
  async scheduled(_controller,env,ctx){if(mode(env)==="verify")ctx.waitUntil(env.APP.getByName("readonly-check-v3").verifyReadOnly().catch(()=>{}));else if(mode(env)==="live")ctx.waitUntil(env.APP.getByName("single").tick().catch(()=>{}));}
};
