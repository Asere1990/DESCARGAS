(()=>{
'use strict';
const $=id=>document.getElementById(id),base=document.body.dataset.base;
const login=$('browser-login-form');
if(!login)return;
login.hidden=false;
login.addEventListener('submit',async e=>{
 e.preventDefault();
 const submit=$('browser-login-submit'),password=$('browser-login-password'),status=$('browser-login-status');
 submit.disabled=true;status.textContent='Iniciando sesión…';
 try{
  const r=await fetch(base+'/api/browser-login',{method:'POST',cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({uid:$('browser-login-uid').value,password:password.value})});
  if(!r.ok){const result=await r.json();const error=Error(r.status===401?'Usuario o contraseña incorrectos.':r.status===503?'Configura USUARIO y PASSWORD en las variables del servicio.':result.error||'No se pudo iniciar sesión.');throw error;}
  password.value='';location.reload();
 }catch(err){password.value='';status.textContent=err.message;}
 finally{submit.disabled=false;}
});
})();
