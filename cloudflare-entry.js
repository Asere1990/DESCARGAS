import { DurableObject } from "cloudflare:workers";
const SERVICE="web-galerias",PORT=10000,ORIGIN="https://web-galerias.asainz1990.workers.dev";
const response=(value,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
export const mode=env=>env.CF_MIGRATION_MODE==="verify"?"verify":env.CF_MIGRATION_MODE==="live"&&env.WG_CUTOVER_CONFIRMED==="1"?"live":"staged";
function matches(a,b){if(typeof a!=="string"||typeof b!=="string"||a.length!==b.length||b.length<31)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;}
export function verifyRequest(req,env){return new URL(req.url).pathname==="/__migration/check"&&req.method==="GET"&&typeof env.CF_MIGRATION_CHECK_TOKEN==="string"&&env.CF_MIGRATION_CHECK_TOKEN.length>=24&&matches(req.headers.get("Authorization")||"","Bearer "+env.CF_MIGRATION_CHECK_TOKEN);}
export class AppContainer extends DurableObject {
  async ensure(){
    return this.ctx.blockConcurrencyWhile(async()=>{
      const c=this.ctx.container,desired=mode(this.env),previous=await this.ctx.storage.get("mode");
      if(!c)throw Error("container unavailable");
      if(c.running&&(desired==="staged"||previous!==desired)){c.signal(15);return false;}
      if(desired==="staged")return false;
      if(!c.running){
        const runtime={};
        for(const [k,v] of Object.entries(this.env)){
          if(typeof v==="string"&&/^[A-Z_][A-Z0-9_]*$/.test(k)&&!k.startsWith("CF_")&&!["PATH","HOME","PYTHONPATH"].includes(k))runtime[k]=v;
        }
        runtime.PORT=String(PORT);runtime.CF_MIGRATION_MODE=desired;
        runtime.WG_PUBLIC_ORIGIN=ORIGIN;
        await this.ctx.storage.put("mode",desired);
        c.start({enableInternet:true,env:runtime});
        this.ctx.waitUntil(c.monitor().catch(()=>console.warn("Gallery container stopped")));
      }
      await c.setInactivityTimeout(10*60*1000);
      return true;
    });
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
    return env.APP.getByName(desired==="verify"?"readonly-check":"single").fetch(request);
  },
  async scheduled(_controller,env,ctx){if(mode(env)==="live")ctx.waitUntil(env.APP.getByName("single").tick().catch(()=>{}));}
};
