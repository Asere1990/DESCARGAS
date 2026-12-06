(()=>{
'use strict';
const $=id=>document.getElementById(id),base=document.body.dataset.base;
const login=$('browser-login-form'),enroll=$('browser-enroll-form'),dialog=$('browser-enroll-dialog'),button=$('browser-enroll-open');
if(!login||!enroll||!dialog||!button)return;
async function call(op,data,csrf=''){
 const options={cache:'no-store',credentials:'same-origin',headers:{}};
 if(data){options.method='POST';options.headers={'Content-Type':'application/json','X-Panel-CSRF':csrf};options.body=JSON.stringify(data);}
 const r=await fetch(base+'/api/'+op,options);
 const result=await r.json();
 if(!r.ok){const e=Error(result.error||'No se pudo completar la solicitud.');e.status=r.status;throw e;}
 return result;
}
login.hidden=false;
login.addEventListener('submit',async e=>{
 e.preventDefault();const submit=$('browser-login-submit'),password=$('browser-login-password');submit.disabled=true;
 $('browser-login-status').textContent='Iniciando sesión…';
 try{await call('browser-login',{uid:$('browser-login-uid').value,password:password.value});password.value='';location.reload();}
 catch(err){password.value='';$('browser-login-status').textContent=err.status===401?'Usuario o contraseña incorrectos, o acceso aún no configurado.':err.message;}
 finally{submit.disabled=false;}
});
let me=null,checking=false;
async function showSetup(){
 if($('workspace').hidden){button.hidden=true;me=null;return;}
 if(checking)return;checking=true;
 try{const result=await call('me');if(result.admin===true&&!$('workspace').hidden){me=result;button.hidden=false;}}catch{}finally{checking=false;}
}
new MutationObserver(showSetup).observe($('workspace'),{attributes:true,attributeFilter:['hidden']});
showSetup();
button.addEventListener('click',()=>{
 if(!me)return;$('browser-enroll-uid').textContent=me.actor;$('browser-enroll-status').textContent='';
 enroll.reset();dialog.showModal();
});
$('browser-enroll-close').addEventListener('click',()=>{enroll.reset();dialog.close();});
enroll.addEventListener('submit',async e=>{
 e.preventDefault();if(!me)return;
 const p=$('browser-enroll-password'),c=$('browser-enroll-confirm'),s=$('browser-enroll-status'),b=$('browser-enroll-save');
 if(p.value!==c.value){s.textContent='Las contraseñas no coinciden.';return;}
 b.disabled=true;
 try{await call('browser-password',{password:p.value},me.csrf);enroll.reset();s.textContent='Acceso configurado. Ya puedes entrar directamente con tu ID de Telegram y esta contraseña.';}
 catch(err){s.textContent=err.message;}finally{b.disabled=false;}
});
dialog.addEventListener('close',()=>enroll.reset());
})();
