const {spawnSync}=require("node:child_process");
(async()=>{
 const check=spawnSync("node",["--check","web_galerias/nube-admin.js"],{stdio:"inherit"});
 if(check.status!==0)throw Error("NUBE JavaScript syntax check failed");
 const test=spawnSync("python3",["tests/test_nube_continuous_scheduler.py"],{stdio:"inherit"});
 if(test.status!==0)throw Error("NUBE scheduler tests failed");
 const token=process.env.CLOUDFLARE_API_TOKEN;
 if(!token)throw Error("Cloudflare build credential unavailable");
 const res=await fetch("https://api.cloudflare.com/client/v4/accounts/083e42c1eb3c85cdb081ef5e13798ddd/containers/registries/registry.cloudflare.com/credentials",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({expiration_minutes:15,permissions:["pull","push"]})});
 if(!res.ok)throw Error("Registry authorization unavailable: "+res.status);
 const data=(await res.json()).result;
 if(!data?.username||!data?.password)throw Error("Registry authorization unavailable");
 const login=spawnSync("docker",["login","registry.cloudflare.com","--username",data.username,"--password-stdin"],{input:data.password,stdio:["pipe","inherit","inherit"]});
 if(login.status!==0)throw Error("Registry login failed");
 const r=spawnSync("cf",["containers","build",".","--tag","web-galerias:nube-velocidad-20261212-r4","--push"],{stdio:"inherit"});
 process.exit(r.status===null?1:r.status);
})().catch(e=>{console.error(e.message);process.exit(1);});
