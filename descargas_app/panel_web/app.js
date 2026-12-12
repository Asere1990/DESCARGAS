(()=>{
const $=id=>document.getElementById(id),el=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;},base=document.body.dataset.base;
let capabilities=null,operationBusy=false,replyDraft=null,attachedFile=null,sendRequest=null;
let panelReviewer=false,panelAdmin=false;
let favoriteItems=[],accountFavoriteItems=[];
let csrf='',account=null,chat=null,accountsNext=null,chatsNext=null,filter='all',mode='messages',before=null,query='',epoch=0,polling=false,rows=[],messages=new Map(),thumbQueue=[],thumbBusy=false,modal=false,retryAt=0,pendingEpoch=-1,requestId=0,listPolling=false,networkTail=Promise.resolve();
const imageCache=new Map();let imageBytes=0;let topic=0,topicNext=null,folder=null,folders=[],scheduleDraft=null,contextMode=false,contextFocus=null,autoHistoryArmed=false,olderLoading=false;
function clearImages(){for(const c of imageCache.values())URL.revokeObjectURL(c.url);imageCache.clear();imageBytes=0;thumbQueue=[];}
function network(url,options){const work=networkTail.then(()=>fetch(url,options));networkTail=work.then(()=>{},()=>{});return work;}
const labels={photo:'Foto',video:'Video',voice:'Mensaje de voz',audio:'Audio',document:'Archivo',sticker:'Sticker'};
const time=stamp=>new Date(stamp*1000).toLocaleTimeString('es',{hour:'2-digit',minute:'2-digit'}),date=stamp=>new Date(stamp*1000).toLocaleDateString('es',{day:'numeric',month:'short'});
function notice(text){$('global-notice').textContent=text||'';$('global-notice').hidden=!text;for(const dialog of document.querySelectorAll('dialog[open]')){let line=dialog.querySelector('.dialog-status');if(!line){line=el('p');line.className='dialog-status';dialog.append(line);}line.textContent=text||'';line.hidden=!text;}}
// Copy the exact Telegram ID without sending it anywhere or changing account state.
async function copyTelegramId(value){
 const id=String(value??'').trim();
 if(!/^-?\d+$/.test(id))return notice('ID de Telegram no disponible.');
 try{
  if(!navigator.clipboard?.writeText)throw Error('Clipboard no disponible');
  await navigator.clipboard.writeText(id);
 }catch{
  // Clipboard permissions differ across Android Chrome and Telegram/iOS webviews.
  const field=el('textarea');field.value=id;field.readOnly=true;
  field.style.cssText='position:fixed;left:-9999px;top:-9999px;opacity:0';
  document.body.append(field);field.select();
  let success=false;
  try{success=!!document.execCommand('copy');}catch{}
  field.remove();
  if(!success)return notice('No se pudo copiar. Mantén pulsado el número para seleccionarlo.');
 }
 notice('Telegram ID '+id+' copiado al portapapeles.');
}
function copyIdButton(value,description){
 const b=el('button','⧉');b.type='button';b.className='copy-id';
 b.title=description;b.setAttribute('aria-label',description+': '+value);
 b.onclick=e=>{e.preventDefault();e.stopPropagation();copyTelegramId(value).catch(error=>notice(error.message));};
 return b;
}
function locked(text){forgetAccounts();forgetResume();cancelOverviewSearch();cancelBatch();stopLive();disposePremium();epoch++;clearImages();panelThumbLogout();favoriteItems=[];accountFavoriteItems=[];$('favorites-menu').hidden=true;$('workspace').hidden=true;$('locked').hidden=false;$('login-note').textContent=text;}
// A resource-level denial does not invalidate an independently authenticated admin session.
// All server-side account and operation authorization checks remain unchanged.
async function api(op,data,raw=false){const r=await network(base+'/api/'+op,{cache:'no-store',method:data?'POST':'GET',headers:data?{...(!raw?{'Content-Type':'application/json'}:{}),'X-Panel-CSRF':csrf}:{},body:data?(raw?data:JSON.stringify(data)):undefined});const result=await r.json();if(!r.ok){if(r.status===401)locked(result.error);else if(r.status===403){let keepPanel=false;if(panelAdmin&&op!=='me'&&op!=='login'){try{const check=await network(base+'/api/me',{cache:'no-store'});if(check.ok){const me=await check.json();keepPanel=me.admin===true&&!!csrf&&me.csrf===csrf;}}catch{}}if(!keepPanel)locked(result.error);}if(result.retry)retryAt=Date.now()+Math.max(15000,result.retry*1000);const error=Error(result.error||'No se pudo completar.');error.status=r.status;throw error;}return result;}
// Browser Back and panel X/Back controls share a UI-only history.
// Browser history stores only a numeric marker, never Telegram IDs or tokens.
let panelNavReady=false,panelNavRestoring=false,panelNavNext=0,panelNavIndex=-1;
let panelNavSteps=[],panelNavEntries=new Map();
function panelNavSnapshot(){
 const which=$('workspace').dataset.view,thread=$('thread');
 return {view:which,accountRef:account,accountId:account?.id||null,
  chatRef:chat,chatId:chat?.id||null,mode,topic,filter,query,
  chatQuery:$('chat-search').value,
  threadScroll:thread.scrollTop,chatScroll:document.querySelector('.chat-list').scrollTop,
  accountsScroll:document.querySelector('.accounts').scrollTop,
  modalScroll:$('management').scrollTop,
  anchor:which==='conversation'&&chat?captureAnchor():null};
}
function panelNavKind(){return panelNavEntries.get(panelNavSteps[panelNavIndex])?.kind;}
function panelNavSave(){
 if(!panelNavReady||panelNavRestoring)return;
 const entry=panelNavEntries.get(panelNavSteps[panelNavIndex]);
 if(entry?.kind==='view')entry.snapshot=panelNavSnapshot();
}
function panelNavPush(kind,extra={}){
 if(!panelNavReady||panelNavRestoring)return;
 if(panelNavIndex<panelNavSteps.length-1){
  for(const id of panelNavSteps.slice(panelNavIndex+1))panelNavEntries.delete(id);
  panelNavSteps=panelNavSteps.slice(0,panelNavIndex+1);
 }
 const id=++panelNavNext;
 panelNavEntries.set(id,{kind,snapshot:panelNavSnapshot(),...extra});
 panelNavSteps.push(id);panelNavIndex++;
 try{history.pushState({panelStep:id},'',location.pathname+location.search);}
 catch{
  // If the host disallows history changes, never call history.back() on
  // this fictitious step: that would navigate completely out of the panel.
  panelNavEntries.delete(id);panelNavSteps.pop();panelNavIndex--;
  panelNavReady=false;
 }
}
function panelNavDismiss(kind){
 if(panelNavReady&&!panelNavRestoring&&panelNavKind()===kind&&panelNavIndex>0){
  try{history.back();}catch{/* The dialog is already closed. */}
 }
}
function panelNavBackTo(target){
 if(!panelNavReady||panelNavRestoring)return false;
 panelNavSave();
 for(let i=panelNavIndex-1;i>=0;i--){
  const step=panelNavEntries.get(panelNavSteps[i]);
  if(step?.kind!=='view'||step.snapshot.view!==target)continue;
  if(target!=='accounts'&&String(step.snapshot.accountId)!==String(account?.id))continue;
  try{history.go(i-panelNavIndex);return true;}catch{return false;}
 }
 return false;
}
function panelNavRestoreScroll(s){
 requestAnimationFrame(()=>requestAnimationFrame(()=>{
  if(s.view==='conversation'&&chat&&String(chat.id)===String(s.chatId)){
   if(!restoreAnchor(s.anchor))$('thread').scrollTop=s.threadScroll;
   previousScrollTop=$('thread').scrollTop;
  }else if(s.view==='chats')document.querySelector('.chat-list').scrollTop=s.chatScroll;
  else if(s.view==='accounts')document.querySelector('.accounts').scrollTop=s.accountsScroll;
 }));
}
async function panelNavRestore(entry){
 if(!entry)return;
 const s=entry.snapshot;
 panelNavRestoring=true;
 try{
  if($('media-dialog').open)$('media-dialog').close();
  if($('management').open)$('management').close();
  if($('message-actions').open)$('message-actions').close();
  if(entry.kind==='media'){
   if(account&&chat&&String(account.id)===String(s.accountId)&&
      String(chat.id)===String(s.chatId)&&entry.media){
    if(mode!==s.mode)await setMode(s.mode);
    openMedia(entry.media);
   }
   return;
  }
  if(entry.kind==='purchases'){
   if(!account||String(account.id)!==String(s.accountId)){
    if(!s.accountRef)return;
    await selectAccount(s.accountRef);
   }
   if(s.view==='chats'&&$('workspace').dataset.view!=='chats'){
    stopLive();resetComposer();epoch++;chat=null;contextMode=false;
    view('chats',false);startLive();
   }
   await openPurchases(entry.source??null);
   $('management').scrollTop=s.modalScroll||0;
   return;
  }
  if(s.view==='accounts'){
   stopLive();resetComposer();epoch++;chat=null;view('accounts',false);
  }else if(s.view==='chats'){
   if(!account||String(account.id)!==String(s.accountId)){
    if(!s.accountRef)return;
    await selectAccount(s.accountRef);
   }else{
    stopLive();resetComposer();epoch++;chat=null;contextMode=false;
    view('chats',false);startLive();
   }
   filter=s.filter;
   $('chat-search').value=s.chatQuery||'';
   document.querySelectorAll('[data-filter]').forEach(b=>b.classList.toggle('active',b.dataset.filter===filter));
   renderChats();
  }else if(s.view==='conversation'){
   if(!account||String(account.id)!==String(s.accountId)){
    if(!s.accountRef)return;
    await selectAccount(s.accountRef);
   }
   if(!chat||String(chat.id)!==String(s.chatId)){
    if(!s.chatRef)return;
    await openChat(s.chatRef);
   }else view('conversation',false);
   if(mode!==s.mode)await setMode(s.mode);
  }
  panelNavRestoreScroll(s);
 }catch(error){notice('No se pudo recuperar la pantalla anterior: '+error.message);}
 finally{panelNavRestoring=false;}
}
function panelNavInit(){
 if(panelNavReady||typeof history==='undefined'||!history.replaceState)return;
 panelNavReady=true;
 const id=++panelNavNext;
 panelNavEntries.set(id,{kind:'view',snapshot:panelNavSnapshot()});
 panelNavSteps=[id];panelNavIndex=0;
 try{history.replaceState({panelStep:id},'',location.pathname+location.search);}
 catch{panelNavReady=false;return;}
 window.addEventListener('popstate',event=>{
  const id=event.state?.panelStep,index=panelNavSteps.indexOf(id);
  if(index<0)return;
  panelNavSave();
  panelNavIndex=index;
  panelNavRestore(panelNavEntries.get(id)).catch(error=>notice(error.message));
 });
}
const view=(v,record=true)=>{const before=$('workspace').dataset.view;if(record&&before!==v)panelNavSave();$('workspace').dataset.view=v;if(record&&before!==v)panelNavPush('view');if(v==='accounts')setTimeout(pumpStatuses,0);};
function avatar(title){const a=el('div',title.split(/\s+/).slice(0,2).map(v=>v[0]).join('').toUpperCase());a.className='avatar';return a;}
function fileUrl(op,m){return base+'/api/'+op+'?account='+account.id+'&peer='+encodeURIComponent(chat.handle)+(m?'&message='+m.id+(Number.isInteger(m.paid_index)?'&paid_index='+m.paid_index:''):'');}
// Trigger iPhone/Safari file downloads inside a hidden, same-origin frame.
// This keeps the account, purchased folder and browser history untouched even
// when WebKit wants to show a standalone MP4 preview. Do not fetch a multi-GB
// video into a Blob: let the browser stream its download natively.
function panelDownloadFrame(){
 const id='panel-file-download-frame';
 let frame=document.getElementById(id);
 if(!frame){
  frame=document.createElement('iframe');
  frame.id=id;
  frame.name=id;
  frame.title='Descarga privada de archivo';
  frame.style.display='none';
  frame.setAttribute('aria-hidden','true');
  frame.setAttribute('tabindex','-1');
  frame.referrerPolicy='no-referrer';
  document.body.append(frame);
 }
 return frame.name;
}
// Stream an already purchased, temporarily prepared video into Safari's
// origin-private file system, then pass a real File to iOS Share Sheet.
// Never call Response.blob()/arrayBuffer() for multi-GB videos.
// A paid video is transferred once from Telegram into private iPhone storage.
// Large files use the OPFS File directly: never materialize a multi-GB Blob in JS.
// Cached files remain private to this browser; iOS may evict them under pressure.
const PANEL_SHARE_DIRECTORY='panel-private-share-v2';
const PANEL_SHARE_MAX_AGE=30*24*60*60*1000;
// iOS may restart the entire webview while sharing a multi-GB File.
// Keep large exports on the browser's native attachment path instead.
const PANEL_NATIVE_SHARE_MAX_BYTES=128*1024*1024;
let panelShareActive=null;
function panelShareMime(name){
 return /\.mov$/i.test(name)?'video/quicktime':
  /\.webm$/i.test(name)?'video/webm':
  /\.png$/i.test(name)?'image/png':
  /\.(jpe?g)$/i.test(name)?'image/jpeg':
  /\.gif$/i.test(name)?'image/gif':
  /\.webp$/i.test(name)?'image/webp':'video/mp4';
}
function panelShareFile(diskFile,name){
 // Never construct a multi-gigabyte File wrapper, which can crash WebKit.
 // Large media remains in OPFS and must use a native attachment download
 // to become visible in Files; it MUST NOT be passed to navigator.share().
 if(diskFile.size>PANEL_NATIVE_SHARE_MAX_BYTES)return diskFile;
 // Direct use avoids copying >512 MiB through WebKit's File constructor.
 const type=panelShareMime(name);
 const file=diskFile.size>=512*1024*1024&&diskFile.type===type
  ?diskFile:new File([diskFile],name,{type,lastModified:Date.now()});
 if(!navigator.canShare({files:[file]}))
  throw Error('Este iPhone no permite compartir el video como archivo. Usa la descarga alternativa.');
 return file;
}
async function panelShareDirectory(){
 const root=await navigator.storage.getDirectory();
 const dir=await root.getDirectoryHandle(PANEL_SHARE_DIRECTORY,{create:true});
 if(typeof dir.entries==='function'){
  try{
   for await(const [key,handle] of dir.entries()){
    if(!key.startsWith('v2-')||handle.kind!=='file')continue;
    const file=await handle.getFile();
    if(Date.now()-file.lastModified>PANEL_SHARE_MAX_AGE)
     await dir.removeEntry(key).catch(()=>{});
   }
  }catch{}
 }
 return dir;
}
async function panelShareCacheKey(owner,expectedSize,name){
 if(!owner.purchaseId||!expectedSize||typeof crypto==='undefined'||
    !crypto.subtle||typeof TextEncoder==='undefined')return '';
 const identity=JSON.stringify([
  owner.accountId,owner.source,owner.purchaseId,owner.index,expectedSize]);
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity));
 const hex=[...new Uint8Array(hash)].slice(0,20).map(n=>n.toString(16).padStart(2,'0')).join('');
 const suffix=/\.(mp4|mov|m4v|webm)$/i.exec(name)?.[0]||'.mp4';
 return 'v2-'+hex+'-'+expectedSize+suffix;
}
async function panelShareCached(name,key,size){
 if(!key||!size)return null;
 const dir=await panelShareDirectory();
 let handle;
 try{handle=await dir.getFileHandle(key,{create:false});}
 catch(error){if(error?.name==='NotFoundError')return null;throw error;}
 const diskFile=await handle.getFile();
 if(diskFile.size!==size)return null; // A partial download is resumable.
 if(Date.now()-diskFile.lastModified>PANEL_SHARE_MAX_AGE){
  await dir.removeEntry(key).catch(()=>{});return null;
 }
 return {file:panelShareFile(diskFile,name),cleanup:async()=>{}};
}
// Large iPhone downloads use verified 32 MiB ranges, avoiding long-lived
// 1–4 GB responses that can be interrupted by Safari/WebKit or proxies.
// Use ONE OPFS writer for the whole request to avoid expensive file copies.
const PANEL_SHARE_CHUNK_BYTES=32*1024*1024;
const PANEL_SHARE_IDLE_MS=45000;
const PANEL_SHARE_FAILURE_LIMIT=6;
async function panelShareChunks(url,name,owner,progress,cacheKey,expectedSize){
 if(panelShareActive)throw Error('Ya hay otro video descargándose en este iPhone.');
 const dir=await panelShareDirectory();
 const suffix=/\.(mp4|mov|m4v|webm|jpg|jpeg|png|gif)$/i.exec(name)?.[0]||'.mp4';
 const key=cacheKey||(String(Date.now())+'-'+
  (typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function'?
   crypto.randomUUID():String(Math.random()).slice(2))+suffix);
 const handle=await dir.getFileHandle(key,{create:true});
 const previous=await handle.getFile();
 const keep=!!cacheKey&&previous.size>0&&previous.size<expectedSize;
 let received=keep?previous.size:0;
 // Browser private storage is different from the Render disk/RAM plan.
 if(typeof navigator.storage?.estimate==='function'){
  try{
   const estimate=await navigator.storage.estimate();
   const remaining=Number(estimate.quota)-Number(estimate.usage);
   if(Number(estimate.quota)>0&&Number.isFinite(remaining)&&
      remaining<expectedSize-received+16*1024*1024)
    throw Error('El navegador del iPhone no dispone de espacio privado suficiente. Usa la descarga alternativa.');
  }catch(error){if(/no dispone de espacio privado/.test(error.message||''))throw error;}
 }
 const entry={owner,controller:null,cleanup:async()=>{
  if(!cacheKey)try{await dir.removeEntry(key);}catch{}
 }};
 panelShareActive=entry;
 let writer=null,failures=0;
 try{
  writer=await handle.createWritable({keepExistingData:keep});
  if(keep)await writer.seek(received);
  progress(received,expectedSize);
  while(received<expectedSize){
   if(panelShareActive!==entry||String(account?.id)!==String(owner.accountId))
    throw Error('La cuenta cambió. Se canceló la transferencia a Fotos.');
   const start=received,end=Math.min(expectedSize,start+PANEL_SHARE_CHUNK_BYTES)-1;
   const controller=new AbortController();entry.controller=controller;
   let idle=null;
   const arm=()=>{clearTimeout(idle);idle=setTimeout(()=>controller.abort(),PANEL_SHARE_IDLE_MS);};
   let reader=null;
   try{
    arm();
    const response=await fetch(url,{cache:'no-store',credentials:'same-origin',
     headers:{Range:'bytes='+start+'-'+end},signal:controller.signal});
    if(response.status!==206||!response.body?.getReader)
     throw Error('El servidor no entregó el fragmento solicitado (HTTP '+response.status+').');
    const range=response.headers.get('Content-Range')||'';
    const parsed=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
    if(!parsed||Number(parsed[1])!==start||Number(parsed[2])!==end||
       Number(parsed[3])!==expectedSize)
     throw Error('El servidor devolvió un rango incorrecto; se detuvo para no guardar un archivo dañado.');
    const length=Number(response.headers.get('Content-Length'))||0;
    if(length&&length!==end-start+1)
     throw Error('El servidor anunció un tamaño incorrecto.');
    reader=response.body.getReader();
    while(true){
     arm();
     const {done,value:bytes}=await reader.read();
     if(done)break;
     if(panelShareActive!==entry||String(account?.id)!==String(owner.accountId))
      throw Error('La cuenta cambió. Se canceló la transferencia a Fotos.');
     if(!bytes?.length)continue;
     if(received+bytes.length>end+1)
      throw Error('El servidor envió más datos de los solicitados.');
     await writer.write(bytes);
     received+=bytes.length;progress(received,expectedSize);
    }
    if(received!==end+1)
     throw Error('Fragmento incompleto; reanudando desde el último byte recibido.');
    failures=0;
   }catch(error){
    if(error?.name==='QuotaExceededError')
     throw Error('Se agotó el espacio del navegador. Usa la descarga alternativa.');
    if(/cuenta cambió|rango incorrecto|tamaño incorrecto|más datos/.test(error.message||''))
     throw error;
    if(++failures>=PANEL_SHARE_FAILURE_LIMIT)
     throw Error('La red se interrumpió repetidamente en '+Math.round(received/1048576)+
      ' MB. El progreso recibido queda conservado cuando el navegador permita guardarlo.');
    await new Promise(resolve=>setTimeout(resolve,Math.min(4500,500*failures)));
   }finally{
    clearTimeout(idle);
    if(reader){try{reader.releaseLock?.();}catch{}}
    if(entry.controller===controller)entry.controller=null;
   }
  }
  await writer.close();writer=null;
  const diskFile=await handle.getFile();
  if(diskFile.size!==expectedSize)
   throw Error('El tamaño final no coincide con el archivo comprado.');
  return {file:panelShareFile(diskFile,name),cleanup:entry.cleanup};
 }catch(error){
  if(writer){try{await writer.close();}catch{try{await writer.abort();}catch{}}}
  if(!cacheKey)await entry.cleanup();
  throw error;
 }finally{if(panelShareActive===entry)panelShareActive=null;}
}
// Stream the response into OPFS in bounded chunks. A new request resumes a
// partial file with HTTP Range; a truncated response never becomes "ready".
async function panelShareStage(url,name,owner,progress,cacheKey='',expectedSize=0){
 if(typeof navigator.share!=='function'||typeof navigator.canShare!=='function'||
    typeof navigator.storage?.getDirectory!=='function'||typeof File!=='function')
  throw Error('Este navegador no admite compartir archivos directamente. Usa la descarga alternativa.');
 if(expectedSize>0)
  return panelShareChunks(url,name,owner,progress,cacheKey,expectedSize);
 if(panelShareActive)
  throw Error('Otro video está transfiriéndose a Fotos. Termina ese archivo primero.');
 const dir=await panelShareDirectory();
 const suffix=/\.(mp4|mov|m4v|webm|jpg|jpeg|png|gif)$/i.exec(name)?.[0]||'.mp4';
 const key=cacheKey||(String(Date.now())+'-'+(typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function'?
  crypto.randomUUID():String(Math.random()).slice(2))+suffix);
 const handle=await dir.getFileHandle(key,{create:true});
 const controller=new AbortController();
 const entry={owner,controller,cleanup:async()=>{
  if(!cacheKey)try{await dir.removeEntry(key);}catch{}
 }};
 panelShareActive=entry;
 let completed=false;
 try{
  for(let attempt=0;attempt<3&&!completed;attempt++){
   let writer=null;
   try{
    const previous=await handle.getFile();
    const offset=cacheKey&&expectedSize&&previous.size<expectedSize?previous.size:0;
    if(cacheKey&&expectedSize&&previous.size===expectedSize){completed=true;break;}
    const response=await fetch(url,{cache:'no-store',credentials:'same-origin',
     headers:offset?{'Range':'bytes='+offset+'-'}:{},signal:controller.signal});
    if(!response.ok||!response.body?.getReader)
     throw Error('El servidor no entregó el video (HTTP '+response.status+').');
    if(offset){
     const range=response.headers.get('Content-Range')||'';
     if(response.status!==206||!range.startsWith('bytes '+offset+'-'))
      throw Error('El servidor no aceptó reanudar la descarga. Reintenta desde el panel.');
    }else if(response.status===206)
     throw Error('El servidor devolvió un rango inesperado.');
    const length=Number(response.headers.get('Content-Length'))||0;
    const total=expectedSize||length+offset;
    writer=await handle.createWritable({keepExistingData:offset>0});
    if(offset)await writer.seek(offset);
    const reader=response.body.getReader();
    let received=offset;
    try{
     for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(panelShareActive!==entry||String(account?.id)!==String(owner.accountId))
       throw Error('La cuenta cambió. Se canceló la descarga local.');
      if(!value?.length)continue;
      received+=value.length;
      if(total&&received>total)throw Error('El video superó el tamaño anunciado por Telegram.');
      await writer.write(value);
      progress(received,total);
     }
    }finally{reader.releaseLock?.();}
    await writer.close();writer=null;
    const diskFile=await handle.getFile();
    if(total&&diskFile.size!==total)
     throw Error('Descarga incompleta: '+diskFile.size+' de '+total+' bytes.');
    completed=true;
   }catch(error){
    // Commit the verified partial bytes for an interruption/retry.
    if(writer)try{await writer.close();}catch{try{await writer.abort();}catch{}}
    if(error?.name==='QuotaExceededError')
     throw Error('El iPhone no tiene suficiente espacio. Usa la descarga alternativa.');
    if(error?.name==='AbortError'||attempt===2||
       /La cuenta cambió|HTTP 40[13]|rango inesperado|no aceptó reanudar|superó el tamaño/.test(error.message||''))
     throw error;
    await new Promise(resolve=>setTimeout(resolve,700*(attempt+1)));
   }
  }
  if(!completed)throw Error('No se completó la descarga del video.');
  const diskFile=await handle.getFile();
  if(expectedSize&&diskFile.size!==expectedSize)
   throw Error('El tamaño final no coincide con el original comprado en Telegram.');
  return {file:panelShareFile(diskFile,name),cleanup:entry.cleanup};
 }catch(error){
  if(!cacheKey)await entry.cleanup();
  throw error;
 }finally{if(panelShareActive===entry)panelShareActive=null;}
}
// Native Safari download manager handles >128 MiB purchased Stars videos.
// Never feed a multi-GB OPFS File to iOS Share Sheet, use a hidden iframe,
// or claim success when a link was merely opened.
// The only user-facing export method for large purchased Stars videos.
// Copying the short-lived link and pasting it into the Safari APP works;
// opening within Telegram, hidden iframes, Web Share and OPFS are not used.
function nativeStarsDownloadControl(payload){
 const wrap=el('section');wrap.className='prepared-download';
 const status=el('p','Para descargar este video grande, copia el enlace y pégalo en la aplicación Safari (fuera de Telegram).');
 status.className='prepared-status';status.setAttribute('role','status');
 const copy=el('button','⧉ Copiar enlace para Safari');
 copy.type='button';copy.className='download';
 const hint=el('small','Abre Safari → pega el enlace → descarga el video. Al terminar estará en Archivos → Descargas. El enlace caduca a las 6 horas.');
 let copying=false;
 copy.onclick=async()=>{
  if(copying)return;
  if(!navigator.clipboard?.writeText){
   status.textContent='Este navegador no permite copiar automáticamente. Vuelve a abrir DESCARGAS desde un navegador que permita copiar enlaces.';
   return;
  }
  copying=true;copy.disabled=true;
  try{
   await navigator.clipboard.writeText(payload.nativeUrl);
   status.textContent='✓ Enlace copiado. Abre la aplicación Safari, pega el enlace y descarga allí. Esto no significa que el video ya esté guardado.';
  }catch{
   status.textContent='No se pudo copiar el enlace. Reintenta pulsando el botón.';
  }finally{copying=false;copy.disabled=false;}
 };
 wrap.append(status,copy,hint);
 return wrap;
}
const preparedDownloadJobs=new Map();
function preparedDownloadControl(payload,defaultName='archivo'){
 if(payload?.nativeUrl&&Number(payload.size)>PANEL_NATIVE_SHARE_MAX_BYTES)
  return nativeStarsDownloadControl(payload,defaultName);
 const wrap=el('section');wrap.className='prepared-download';
 const start=el('button','↓ Preparar descarga prioritaria');
 start.type='button';start.className='download';
 const status=el('p','El archivo se preparará primero y podrás guardarlo después.');
 status.className='prepared-status';status.setAttribute('role','status');
 const meter=el('progress');meter.max=100;meter.value=0;meter.hidden=true;
 meter.setAttribute('aria-label','Progreso de preparación');
 const save=el('a','↓ Guardar en mi teléfono');save.className='download prepared-save';
 save.hidden=true; // Same-origin hidden-frame target: do not use rel=noopener (it forces a new window).
 const safari=el('a','Abrir archivo en Safari si no se guarda');
 safari.className='prepared-fallback';safari.hidden=true;safari.target='_blank';
 safari.rel='noopener noreferrer';
 const note=el('small','El enlace temporal caduca; no se modifica ninguna cuenta vinculada.');
 note.hidden=true;
 wrap.append(start,status,meter,save,safari,note);
 const legacy=el('button','↻ Usar preparación tradicional');
 legacy.type='button';legacy.className='prepared-fallback';legacy.hidden=true;
 const key=JSON.stringify([payload.account,payload.peer,payload.purchase||payload.message,payload.index??payload.paid_index??0]);
 const direct=!!(payload.directUrl&&payload.purchaseId&&Number(payload.size)>0);
 const largeDirect=direct&&Number(payload.size)>PANEL_NATIVE_SHARE_MAX_BYTES;
 let job=direct?null:(preparedDownloadJobs.get(key)||null);
 let localFile=null,localCleanup=null,localState='idle',localError='',cacheKey='';
 let localWritten=0,localTotal=0;
 const nativeShareAvailable=()=>typeof navigator!=='undefined'&&
  typeof navigator.share==='function'&&typeof navigator.canShare==='function'&&
  typeof navigator.storage?.getDirectory==='function';
 const markLocalReady=()=>{
  start.hidden=true;meter.hidden=true;save.hidden=false;note.hidden=false;
  const tooLarge=largeDirect||Number(localFile?.size)>PANEL_NATIVE_SHARE_MAX_BYTES;
  if(tooLarge){
   // On iPhone passing a >1 GB File to navigator.share can terminate
   // WebKit and reload the whole panel. A native download is safer.
   save.textContent='↓ Descargar video en Archivos';
   legacy.hidden=false;
   note.textContent='La copia en caché privada no aparece en Archivos ni en Fotos.';
   status.textContent='Video completo en caché privada. Para guardarlo fuera del navegador, pulsa Descargar video en Archivos. Después abre Archivos → Descargas → Compartir → Guardar video.';
  }else{
   save.textContent='↗ Compartir video · Guardar video en Fotos';
   safari.hidden=true;
   status.textContent='Video listo. Pulsa Compartir y selecciona «Guardar video» en Fotos.';
  }
 };
 const prepareLocal=async(data)=>{
  const url=direct?payload.directUrl:base+'/api/prepared-file?token='+encodeURIComponent(data.file_token);
  const name=data.name||defaultName;
  try{
   const result=await panelShareStage(url,name,{accountId:payload.account,key},
    (received,total)=>{
     if(!wrap.isConnected)throw Error('Se cerró la vista antes de completar la preparación local.');
     localWritten=received;localTotal=total;
     meter.value=total?Math.min(99,Math.floor(100*received/total)):0;
     status.textContent='Preparando para Fotos: '+meter.value+'% · '+
      mb(received)+' MB'+(total?' de '+mb(total)+' MB':'');
    },cacheKey,direct?Number(payload.size):0);
   localFile=result.file;localCleanup=result.cleanup;localState='ready';
   // Legacy files still expire; purchased videos remain privately cached
   // on this iPhone until browser eviction or cache expiration.
   if(!direct)setTimeout(()=>{
    if(localCleanup===result.cleanup){
     result.cleanup().catch(()=>{});
     localFile=null;localCleanup=null;localState='error';
     localError='La copia temporal del iPhone caducó. Puedes descargarla de nuevo.';
    }
   },30*60*1000);
   if(wrap.isConnected)markLocalReady();
   else if(localCleanup)await localCleanup();
  }catch(error){
   localState='error';localError=error.message||'No se pudo preparar para Compartir.';
   localFile=null;meter.hidden=true;
   if(wrap.isConnected){
    if(direct){
     legacy.hidden=false;
     start.hidden=false;start.textContent='↻ Reintentar guardar en Fotos';
     save.href=payload.directUrl;save.download=defaultName;
     safari.href=payload.directUrl;
    }
    save.hidden=false;save.textContent='↓ Descargar archivo (alternativa)';
    safari.hidden=false;
    status.textContent=localError+' Puedes usar la descarga alternativa.';
   }
  }
 };
 let timer=null;
 const mb=n=>(Number(n||0)/1048576).toFixed(1);
 const next=()=>{
  clearTimeout(timer);
  if(!wrap.isConnected||!job)return;
  timer=setTimeout(refresh,1800);
 };
 const render=data=>{
  const phase=data.state;
  meter.hidden=!['queued','fetching'].includes(phase);
  meter.value=Number(data.progress)||0;
  if(phase==='queued'){
   start.hidden=true;status.textContent='En espera de la vía prioritaria…';next();
  }else if(phase==='fetching'){
   start.hidden=true;
   status.textContent='Preparando video: '+meter.value+'% · '+mb(data.received)+' MB'+
    (data.total?' de '+mb(data.total)+' MB':'');
   next();
  }else if(phase==='ready'){
   start.hidden=true;
   const url=base+'/api/prepared-file?token='+encodeURIComponent(data.file_token);
   save.href=url;save.download=data.name||defaultName;
   safari.href=url;note.hidden=false;
   if(localState==='ready'&&localFile){
    markLocalReady();
   }else if(localState==='fetching'){
    meter.hidden=false;save.hidden=true;safari.hidden=true;
   }else if(localState==='error'){
    meter.hidden=true;save.hidden=false;safari.hidden=false;
    save.textContent='↓ Descargar archivo (alternativa)';
    status.textContent=localError+' Puedes usar la descarga alternativa.';
   }else if(nativeShareAvailable()){
    localState='fetching';meter.hidden=false;meter.value=0;save.hidden=true;safari.hidden=true;
    status.textContent='Preparando el archivo en tu iPhone para abrir Compartir…';
    prepareLocal(data);
   }else{
    meter.hidden=true;save.hidden=false;safari.hidden=false;
    save.textContent='↓ Descargar archivo (alternativa)';
    status.textContent='Este navegador no permite compartir archivos desde la web. Prueba la descarga alternativa.';
   }
   clearTimeout(timer);
   if(wrap.isConnected)timer=setTimeout(refresh,35000);
  }else{
   preparedDownloadJobs.delete(key);job=null;
   start.hidden=false;save.hidden=true;safari.hidden=true;meter.hidden=true;note.hidden=true;
   start.textContent='↻ Volver a preparar';
   status.textContent=data.error||'No se pudo completar la preparación.';
  }
 };
 async function refresh(){
  timer=null;
  if(!job||!wrap.isConnected)return;
  try{render(await api('prepare-status?job='+encodeURIComponent(job)));}
  catch(error){render({state:'error',error:error.message});}
 }
 start.onclick=async()=>{
  if(!account||String(account.id)!==String(payload.account))return notice('La cuenta cambió. Abre este archivo nuevamente.');
  if(direct){
   if(typeof payload.pausePreview==='function')payload.pausePreview();
   legacy.hidden=true;
   start.hidden=true;localState='fetching';localError='';meter.hidden=false;meter.value=0;
   save.hidden=true;safari.hidden=true;
   status.textContent='Descargando directamente al iPhone para abrir Compartir…';
   await prepareLocal({name:defaultName});return;
  }
  start.disabled=true;status.textContent='Solicitando preparación prioritaria…';
  try{
   const data=await api('prepare-start',payload);
   job=data.job;preparedDownloadJobs.set(key,job);render(data);
  }catch(error){status.textContent=error.message;start.hidden=false;}
  finally{start.disabled=false;}
 };
 save.onclick=event=>{
  if(save.hidden){event.preventDefault();return;}
  // Calling navigator.share() synchronously from this click retains the iOS
  // user gesture. No network await or browser navigation occurs first.
  // Never invoke iOS Share Sheet with a large File: on iPhone this can
  // terminate the webview without emitting a JavaScript error.
  if(localState==='ready'&&localFile&&
     Number(localFile.size)>0&&Number(localFile.size)<=PANEL_NATIVE_SHARE_MAX_BYTES){
   event.preventDefault();
   const shared={files:[localFile]};
   try{
    const result=navigator.share(shared);
    status.textContent='En Compartir, selecciona «Guardar video» para añadirlo a Fotos.';
    Promise.resolve(result).then(()=>{
     status.textContent='Se entregó el video al menú Compartir. Comprueba tu galería Fotos.';
    }).catch(error=>{
     if(error?.name==='AbortError')status.textContent='Compartir cancelado. Puedes intentarlo otra vez.';
     else{
      safari.hidden=false;
      status.textContent='iPhone no pudo compartir el video: '+(error?.message||'Reintenta.')+
       ' También puedes usar la descarga alternativa.';
     }
    });
   }catch(error){safari.hidden=false;status.textContent='No se pudo abrir Compartir: '+error.message;}
   return;
  }
  if(!save.href){event.preventDefault();return;}
  const webapp=window.Telegram?.WebApp;
  if(webapp?.initData&&typeof webapp.downloadFile==='function'&&
      (!webapp.isVersionAtLeast||webapp.isVersionAtLeast('8.0'))&&location.protocol==='https:'){
   event.preventDefault();
   const url=new URL(save.href,location.href).href;
   webapp.downloadFile({url,file_name:save.download},accepted=>{
    status.textContent=accepted?'Descarga iniciada en Telegram. Puedes continuar en esta carpeta.'
      :'Telegram no inició el guardado. Prueba «Abrir archivo en Safari».';
   });
   return;
  }
  // If iOS did not allow file sharing, keep the legacy private attachment
  // download, targeted at an invisible same-origin frame.
  save.target=panelDownloadFrame();
  status.textContent='Descarga nativa solicitada. Mantén abierta esta pantalla y comprueba Archivos → Descargas. La copia en caché privada no equivale a un archivo guardado.';
 };
 if(direct){
  wrap.append(legacy);
  legacy.onclick=()=>{
   if(localState==='fetching')return notice('Termina primero la transferencia actual.');
   legacy.hidden=true;start.hidden=true;save.hidden=true;safari.hidden=true;meter.hidden=true;
   status.textContent='Se activó la preparación tradicional, disponible debajo.';
   const fallback=preparedDownloadControl({
    account:payload.account,peer:payload.peer,
    purchase:payload.purchase,index:payload.index
   },defaultName);
   wrap.append(fallback);
  };
  start.textContent=largeDirect?'↓ Preparar copia privada por fragmentos':'↓ Guardar video en Fotos';
  note.textContent='La caché privada del navegador no es la app Archivos ni la galería Fotos.';
  save.href=payload.directUrl;save.download=defaultName;
  safari.href=payload.directUrl;
  if(largeDirect){
   // Native iOS downloads avoid Web Share's multi-gigabyte memory pressure.
   start.hidden=true;save.hidden=false;note.hidden=false;legacy.hidden=false;
   save.textContent='↓ Descargar video en Archivos';
   status.textContent='Para videos grandes, el botón Compartir puede reiniciar el iPhone. Usa Descargar video en Archivos; después podrás añadirlo a Fotos desde Archivos.';
  }else status.textContent='Guarda este video en Fotos sin ocupar espacio temporal en Render.';
  if(nativeShareAvailable()){
   start.disabled=true;
   (async()=>{
    cacheKey=await panelShareCacheKey({
     accountId:payload.account,source:payload.source,
     purchaseId:payload.purchaseId,index:payload.index},Number(payload.size),defaultName);
    if(cacheKey){
     const cached=await panelShareCached(defaultName,cacheKey,Number(payload.size));
     if(cached&&wrap.isConnected&&localState==='idle'){
      localFile=cached.file;localCleanup=cached.cleanup;localState='ready';
      markLocalReady();
      if(largeDirect)status.textContent='Copia completa en la caché privada de este navegador, NO en Archivos ni Fotos. Por estabilidad, utiliza Descargar video en Archivos para exportarlo.';
      else status.textContent='Video ya guardado en este iPhone: puedes compartirlo sin volver a descargarlo.';
     }
    }
   })().catch(()=>{}).finally(()=>{start.disabled=false;});
  }else{
   legacy.hidden=false;
   start.hidden=true;save.hidden=false;safari.hidden=false;
   save.textContent='↓ Descargar archivo en Archivos';
   status.textContent='Este navegador no admite compartir el archivo. Puedes descargarlo en Archivos.';
  }
 }else if(job)refresh();
 return wrap;
}
function currentFavorite(){return favoriteItems.some(f=>String(f.account_id)===String(account?.id)&&String(f.id)===String(chat?.id));}
function updateFavoriteStar(){
 const button=$('favorite-toggle');button.hidden=!account||!chat;if(button.hidden)return;
 const active=currentFavorite();button.textContent=active?'★':'☆';
 button.setAttribute('aria-pressed',String(active));
 button.setAttribute('aria-label',active?'Quitar de favoritos':'Marcar como favorito');
 button.title=active?'Quitar de favoritos':'Marcar como favorito';
}
async function refreshAccountFavorites(){
 const result=await api('favorite-accounts');
 accountFavoriteItems=result.accounts||[];
 updateAccountFavoriteStars();
 if(!$('favorites-menu').hidden)renderFavoritesMenu();
 return accountFavoriteItems;
}
async function refreshFavorites(){
 const result=await api('favorites');
 favoriteItems=result.items||[];
 accountFavoriteItems=result.accounts||[];
 updateFavoriteStar();updateAccountFavoriteStars();
 if(!$('favorites-menu').hidden)renderFavoritesMenu();
 return favoriteItems;
}
function isAccountFavorite(uid){
 return accountFavoriteItems.some(item=>String(item.id)===String(uid));
}
function updateAccountFavoriteStar(a){
 const card=accountCards.get(String(a.id))||accountCards.get(a.id);
 if(!card?.favorite)return;
 const active=isAccountFavorite(a.id);
 card.favorite.textContent=active?'★':'☆';
 card.favorite.setAttribute('aria-pressed',String(active));
 card.favorite.setAttribute('aria-label',(active?'Quitar de favoritos: ':'Agregar a favoritos: ')+a.name);
 card.favorite.title=active?'Quitar cuenta de favoritos':'Marcar cuenta como favorita';
}
function updateAccountFavoriteStars(){
 for(const a of overviewAccounts.values())updateAccountFavoriteStar(a);
}
async function toggleAccountFavorite(a,button){
 if(!a)return;
 button.disabled=true;
 try{
  await api('favorite-account-toggle',{
   account:a.id,name:a.name,username:a.username||'',
   favorite:!isAccountFavorite(a.id)
  });
  await refreshAccountFavorites();
 }catch(e){notice(e.message);}
 finally{button.disabled=false;}
}
async function toggleChatFavorite(){
 if(!chat||!account)return;
 const chosen=chat,owner=account,button=$('favorite-toggle');button.disabled=true;
 try{
  await api('favorite-toggle',{account:owner.id,peer:chosen.handle,type:chosen.type,
   name:chosen.name,username:chosen.username||'',account_name:owner.name,
   favorite:!currentFavorite()});
  await refreshFavorites();
 }catch(e){notice(e.message);}
 finally{button.disabled=false;}
}
function hideFavoritesMenu(){
 $('favorites-menu').hidden=true;
 $('favorites-open').setAttribute('aria-expanded','false');
}
function renderFavoritesMenu(){
 const list=$('favorites-items');
 if(!list||$('favorites-menu').hidden)return;
 const selected=$('favorites-kind').value;
 const matching=selected==='account'?accountFavoriteItems:
   favoriteItems.filter(item=>item.type===selected);
 list.replaceChildren();
 if(!matching.length){
  list.append(el('p','No tienes favoritos en esta categoría.'));
  return;
 }
 for(const item of matching){
  const entry=el('div');entry.className='favorite-entry';
  const open=el('button');open.type='button';open.className='favorite-open';
  const isAccount=selected==='account';
  if(isAccount){
   const saved=overviewAccounts.get(String(item.id))||overviewAccounts.get(item.id);
   const title=saved?.name||item.name;
   open.append(el('strong',title),
     el('small','Cuenta · Telegram ID: '+item.id),
     el('small',(saved?.username||item.username?'@'+(saved?.username||item.username)+' · ':'')+
        (item.available?'Cuenta vinculada':'Cuenta sin sesión activa')));
   open.onclick=async()=>{
    if(!item.available)return notice('Esta cuenta necesita una sesión activa para abrir sus chats.');
    hideFavoritesMenu();
    try{
     await selectAccount(saved||{id:item.id,name:item.name,
       username:item.username||'',generation:item.generation});
    }catch(e){notice(e.message);}
   };
  }else{
   open.append(el('strong',item.name),
     el('small',(item.username?'@'+item.username+' · ':'')+
       ({group:'Grupo',channel:'Canal',private:'Privado'}[item.type]||'Chat')),
     el('small','ID: '+item.id+' · Telegram ID: '+item.account_id),
     el('small','Cuenta: '+item.account+(item.available?'':' · Reconecta la cuenta para abrir')));
   open.onclick=async()=>{
    if(!item.available||!item.handle)
     return notice('Actualiza la lista de chats de la cuenta vinculada para abrir este favorito.');
    hideFavoritesMenu();
    try{
     if(!account||String(account.id)!==String(item.account_id)){
      const a=overviewAccounts.get(String(item.account_id))||
       {id:item.account_id,name:item.account,generation:item.generation};
      await selectAccount(a);
     }
     await openChat({id:item.id,handle:item.handle,name:item.name,
      username:item.username,type:item.type,avatar:false,forum:false,members:null});
    }catch(e){notice(e.message);}
   };
  }
  const star=el('button','★');star.type='button';star.className='favorite-remove';
  star.title='Quitar de favoritos';
  star.setAttribute('aria-label','Quitar '+item.name+' de favoritos');
  star.onclick=async()=>{
   star.disabled=true;
   try{
    if(isAccount){
     await api('favorite-account-toggle',{account:item.id,favorite:false});
     await refreshAccountFavorites();
    }else{
     await api('favorite-remove',{account:item.account_id,source:item.id});
     await refreshFavorites();
    }
   }catch(e){star.disabled=false;notice(e.message);}
  };
  entry.append(open,star);
  if(isAccount){
   const cached=overviewAccounts.get(String(item.id))||overviewAccounts.get(item.id);
   const add=el('button','ADD');add.type='button';add.className='favorite-contact-add';
   const contactDigits=String(cached?.phone||'').replace(/[^0-9+]/g,'');
   add.disabled=!/^\+?\d{6,15}$/.test(contactDigits);
   add.title=add.disabled?'Abre la ficha de esta cuenta para obtener su teléfono':'Añadir este número a Contactos';
   add.setAttribute('aria-label','Añadir contacto telefónico: '+item.name);
   add.onclick=e=>{
    e.preventDefault();e.stopPropagation();
    addPhoneContact(cached).catch(error=>notice(error.message));
   };
   const message=createAccountMessageLink(item.name);
   updateAccountMessageLink(message,cached);
   const actions=el('div');
   actions.className='favorite-account-actions';
   actions.append(star,add,message);
   entry.append(actions);
  }
  list.append(entry);
 }
}
function favoriteFolder(){
 const menu=$('favorites-menu');
 if(!menu.hidden){hideFavoritesMenu();return;}
 menu.hidden=false;
 $('favorites-open').setAttribute('aria-expanded','true');
 $('favorites-items').replaceChildren(el('p','Cargando favoritos…'));
 refreshFavorites().catch(e=>{
  if(!menu.hidden){$('favorites-items').replaceChildren(el('p','No se pudieron consultar los favoritos.'));notice(e.message);}
 });
}
$('favorites-kind').onchange=renderFavoritesMenu;
$('favorite-toggle').onclick=toggleChatFavorite;
$('copy-account-id').onclick=()=>{if(account)copyTelegramId(account.id);};
$('copy-chat-id').onclick=()=>{if(chat&&(chat.type==='group'||chat.type==='channel'))copyTelegramId(chat.id);};
$('favorites-open').onclick=favoriteFolder;
$('favorites-folder').onclick=()=>{
 view('accounts');
 if($('favorites-menu').hidden)favoriteFolder();
 else renderFavoritesMenu();
};
// PANEL THUMB CACHE v6 — bounded private thumbnail cache, never original media.
const PANEL_THUMB_DB='panel-thumbnails-v6:'+base;
const PANEL_THUMB_LIMIT=1024*1024*1024,PANEL_THUMB_MAX_AGE=90*86400000;
let panelThumbActor='',panelThumbDbPromise=null,panelThumbReads=0,panelThumbActive=0,panelThumbNextAt=0,panelThumbBackoff=0,panelThumbTimer=0,panelThumbRemote=[],panelThumbRevision=0;
const panelThumbFlights=new Map();
function panelThumbScope(m){
 if(!panelThumbActor||!account||account.generation==null||!chat||!['group','channel'].includes(chat.type)||!m||m.protected||m.expires_at||m.edited||Array.isArray(m.paid_media)||Number.isInteger(m.paid_index)||!['photo','video'].includes(m.media?.type))return null;
 const source=JSON.stringify([panelThumbActor,String(account.id),String(account.generation),String(chat.id),String(m.id)]);
 const info=m.media;
 return {message:source,key:JSON.stringify([source,m.date,info.type,info.mime,info.size,info.width,info.height,info.duration,...(info.type==='video'?['video-thumb-v2']:[])]),actor:panelThumbActor};
}
function panelThumbDB(){
 if(typeof indexedDB==='undefined')return Promise.resolve(null);
 if(!panelThumbDbPromise)panelThumbDbPromise=new Promise(resolve=>{
  let req;try{req=indexedDB.open(PANEL_THUMB_DB,1);}catch{resolve(null);return;}
  req.onupgradeneeded=()=>{
   const db=req.result,store=db.createObjectStore('images',{keyPath:'key'});
   store.createIndex('at','at');store.createIndex('message','message');store.createIndex('actor','actor');
   db.createObjectStore('stats');
  };
  req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>{db.close();panelThumbDbPromise=null;};resolve(db);};
  req.onerror=req.onblocked=()=>resolve(null);
 });
 return panelThumbDbPromise;
}
async function panelThumbGet(scope){
 if(!scope)return null;const db=await panelThumbDB();if(!db)return null;
 return new Promise(resolve=>{try{
  const tx=db.transaction('images','readonly'),q=tx.objectStore('images').get(scope.key);
  q.onsuccess=()=>{const row=q.result;resolve(row&&row.actor===scope.actor&&row.at>Date.now()-PANEL_THUMB_MAX_AGE&&row.blob instanceof Blob?row.blob:null);};
  q.onerror=()=>resolve(null);tx.onabort=()=>resolve(null);
 }catch{resolve(null);}});
}
async function panelThumbPut(scope,blob,revision){
 if(!scope||!blob||!blob.size||blob.size>2*1024*1024||revision!==panelThumbRevision)return;
 const db=await panelThumbDB();if(!db||revision!==panelThumbRevision)return;
 try{
  const tx=db.transaction(['images','stats'],'readwrite'),images=tx.objectStore('images'),stats=tx.objectStore('stats');
  const previous=images.get(scope.key);
  previous.onsuccess=()=>{
   const total=stats.get('bytes');
   total.onsuccess=()=>{
    let bytes=Math.max(0,(Number(total.result)||0)-(previous.result?.size||0))+blob.size;
    images.put({...scope,blob,size:blob.size,at:Date.now()});
    if(bytes<=PANEL_THUMB_LIMIT){stats.put(bytes,'bytes');return;}
    const cursor=images.index('at').openCursor();
    cursor.onsuccess=()=>{const c=cursor.result;if(!c||bytes<=PANEL_THUMB_LIMIT*.92){stats.put(Math.max(0,bytes),'bytes');return;}if(c.primaryKey!==scope.key){bytes-=c.value.size||0;c.delete();}c.continue();};
   };
  };
  tx.onabort=()=>{if(tx.error?.name==='QuotaExceededError')panelThumbTrim().catch(()=>{});};
 }catch{}
}
async function panelThumbTrim(){
 const db=await panelThumbDB();if(!db)return;
 try{
  const tx=db.transaction(['images','stats'],'readwrite'),images=tx.objectStore('images'),stats=tx.objectStore('stats'),total=stats.get('bytes');
  total.onsuccess=()=>{let bytes=Number(total.result)||0,removed=0;const cursor=images.index('at').openCursor();cursor.onsuccess=()=>{const c=cursor.result;if(!c||removed>=64*1024*1024){stats.put(Math.max(0,bytes-removed),'bytes');return;}removed+=c.value.size||0;c.delete();c.continue();};};
 }catch{}
}
async function panelThumbDelete(index,value){
 if(!value)return;const db=await panelThumbDB();if(!db)return;
 try{
  const tx=db.transaction(['images','stats'],'readwrite'),store=tx.objectStore('images'),stats=tx.objectStore('stats'),total=stats.get('bytes');
  total.onsuccess=()=>{let bytes=Number(total.result)||0;const cursor=store.index(index).openCursor(IDBKeyRange.only(value));cursor.onsuccess=()=>{const c=cursor.result;if(!c){stats.put(Math.max(0,bytes),'bytes');return;}bytes-=c.value.size||0;c.delete();c.continue();};};
 }catch{}
}
function panelThumbForget(m){
 const scope=panelThumbScope(m);
 if(!scope)return;
 for(const [key,entry] of imageCache){if(entry.message===scope.message){URL.revokeObjectURL(entry.url);imageBytes-=entry.size;imageCache.delete(key);}}
 panelThumbDelete('message',scope.message).catch(()=>{});
}
function panelThumbInvalidate(old,m){
 const prior=panelThumbScope(old),next=panelThumbScope(m);
 if(prior&&prior.key!==next?.key)panelThumbForget(old);
}
function panelThumbLogout(){
 panelThumbRevision++;panelThumbRemote=[];thumbQueue=[];
 if(panelThumbTimer){clearTimeout(panelThumbTimer);panelThumbTimer=0;}
 if(panelThumbActor)panelThumbDelete('actor',panelThumbActor).catch(()=>{});
}
function panelThumbCurrent(t){return t.epoch===epoch&&t.revision===panelThumbRevision&&t.img.isConnected&&!$('workspace').hidden;}
function panelThumbPriority(t){
 const rect=t.img.getBoundingClientRect(),container=t.img.closest('#thread,.chat-list,.accounts'),view=container?.getBoundingClientRect(),top=view?Math.max(0,view.top):0,bottom=view?Math.min(innerHeight,view.bottom):innerHeight;
 if(rect.bottom>=top&&rect.top<=bottom)return 0;
 return Math.min(Math.abs(rect.bottom-top),Math.abs(rect.top-bottom))+100;
}
function panelThumbDisplay(t,blob){
 if(!panelThumbCurrent(t)||!blob||!blob.size)return;
 const key=t.scope?.key||t.url;
 let cached=t.protected?null:imageCache.get(key);
 if(!cached){
  const url=URL.createObjectURL(blob);
  cached={url,size:blob.size,message:t.scope?.message};
  if(t.protected){t.img.onload=()=>URL.revokeObjectURL(url);t.img.onerror=()=>URL.revokeObjectURL(url);}
  else{imageCache.set(key,cached);imageBytes+=blob.size;}
 }
 t.img.src=cached.url;t.img.style.opacity='1';
 if(!t.protected){imageCache.delete(key);imageCache.set(key,cached);}
 while((imageBytes>32*1024*1024||imageCache.size>650)&&imageCache.size>1){const [oldKey,old]=imageCache.entries().next().value;if(oldKey===key)break;imageCache.delete(oldKey);imageBytes-=old.size;URL.revokeObjectURL(old.url);}
}
function panelThumbWake(delay){
 if(panelThumbTimer)return;
 panelThumbTimer=setTimeout(()=>{panelThumbTimer=0;pumpThumbs();},Math.max(25,delay));
}
function scheduleImage(img,url){
 if(img.panelThumbQueued)return;img.panelThumbQueued=true;
 thumbQueue.push({img,url,epoch,revision:panelThumbRevision,protected:img.dataset.protected==='1',scope:img.panelThumbScope||null,attempt:0});
 pumpThumbs();
}
async function panelThumbRemoteFetch(t){
 const key=t.scope?.key||null,shared=key&&panelThumbFlights.get(key);
 if(shared)return shared;
 const get=async()=>{
  // Only ordinary media thumbnails bypass the serialized command queue.
  // Existing transfer/account locks and rate limits remain in force.
  const r=await (key?fetch(t.url,{cache:'no-store',credentials:'same-origin'}):network(t.url,{cache:'no-store'}));
  if(r.ok&&r.status!==204){
   const blob=await r.blob();
   if(blob.size&&blob.size<=2*1024*1024&&/^image\//i.test(blob.type||r.headers.get('Content-Type')||''))return {blob};
   return {};
  }
  if(r.status===429){
   let wait=15;try{const d=await r.json();if(Number(d.retry)>0)wait=Number(d.retry);}catch{}
   return {retry:true,delay:Math.max(15000,wait*1000)};
  }
  if([409,502,503,504].includes(r.status))return {retry:true,delay:1600};
  return {};
 };
 const promise=get();if(key)panelThumbFlights.set(key,promise);
 try{return await promise;}finally{if(key&&panelThumbFlights.get(key)===promise)panelThumbFlights.delete(key);}
}
function pumpThumbs(){
 thumbQueue=thumbQueue.filter(panelThumbCurrent);panelThumbRemote=panelThumbRemote.filter(panelThumbCurrent);
 thumbQueue.sort((a,b)=>panelThumbPriority(a)-panelThumbPriority(b));
 while(panelThumbReads<8&&thumbQueue.length){
  const t=thumbQueue.shift();panelThumbReads++;
  (async()=>{
   try{
    if(!panelThumbCurrent(t))return;
    const cached=t.protected?null:imageCache.get(t.scope?.key||t.url);
    if(cached){t.img.src=cached.url;t.img.style.opacity='1';return;}
    const blob=await panelThumbGet(t.scope);
    if(!panelThumbCurrent(t))return;
    if(blob){panelThumbDisplay(t,blob);return;}
    panelThumbRemote.push(t);
   }catch{if(panelThumbCurrent(t))panelThumbRemote.push(t);}
   finally{panelThumbReads--;pumpThumbs();}
  })();
 }
 if(!panelThumbRemote.length||modal||operationBusy||document.hidden)return;
 panelThumbRemote.sort((a,b)=>panelThumbPriority(a)-panelThumbPriority(b));
 const limit=(polling||listPolling)?1:2;
 if(panelThumbActive>=limit)return;
 const delay=Math.max(panelThumbBackoff,panelThumbNextAt)-Date.now();
 if(delay>0){panelThumbWake(delay);return;}
 const task=panelThumbRemote.shift();if(!task)return;
 panelThumbActive++;panelThumbNextAt=Date.now()+350;
 (async()=>{
  try{
   if(!panelThumbCurrent(task))return;
   const result=await panelThumbRemoteFetch(task);
   if(!panelThumbCurrent(task))return;
   if(result.blob){panelThumbDisplay(task,result.blob);if(task.scope)panelThumbPut(task.scope,result.blob,task.revision).catch(()=>{});}
   else if(result.retry&&task.attempt<2){task.attempt++;panelThumbBackoff=Math.max(panelThumbBackoff,Date.now()+result.delay);panelThumbRemote.push(task);}
  }catch{if(panelThumbCurrent(task)&&task.attempt<1){task.attempt++;panelThumbBackoff=Math.max(panelThumbBackoff,Date.now()+1500);panelThumbRemote.push(task);}}
  finally{panelThumbActive--;pumpThumbs();}
 })();
 if(panelThumbRemote.length&&panelThumbActive<limit)panelThumbWake(350);
}

let profileQueue=[],profileBusy=false;
async function pumpProfiles(){if(profileBusy||operationBusy||!profileQueue.length)return;profileBusy=true;const task=profileQueue.shift();try{if(task.epoch===epoch&&task.row.isConnected&&!(panelAdmin&&reviewUnavailable(task.account))){const data=await api('account-profile?account='+task.account.id);if(task.epoch===epoch&&task.row.isConnected){task.account.name=data.name;task.account.username=data.username;task.title.textContent=data.name;updateAccountCard(task.account);queueAccountCache();queueStatus(task.account);task.avatar.textContent=avatar(data.name).textContent;if(data.avatar)lazyImage(task.avatar,base+'/api/account-avatar?account='+task.account.id,data.name);}}}catch{}finally{profileBusy=false;pumpProfiles();}}
const profileObserver=new IntersectionObserver(entries=>{for(const item of entries)if(item.isIntersecting){profileObserver.unobserve(item.target);const task=item.target.profileTask;if(task){profileQueue.push(task);pumpProfiles();}}},{rootMargin:'80px'});
const imageObserver=new IntersectionObserver(entries=>{for(const item of entries)if(item.isIntersecting){const img=item.target;imageObserver.unobserve(img);if(img.dataset.url)scheduleImage(img,img.dataset.url);}}, {rootMargin:'320px'});
function lazyImage(parent,url,alt,protectedMedia=false,mediaMeta=null){const img=el('img');img.alt=alt;img.style.opacity='0';img.dataset.url=url;img.dataset.protected=protectedMedia?'1':'0';img.draggable=false;img.decoding='async';if(protectedMedia)img.oncontextmenu=e=>e.preventDefault();img.panelThumbScope=protectedMedia?null:panelThumbScope(mediaMeta);parent.append(img);const cached=protectedMedia?null:imageCache.get(img.panelThumbScope?.key||url);if(cached){img.src=cached.url;img.style.opacity='1';}else imageObserver.observe(img);return img;}
async function loadAccounts(append=false){const r=await api('accounts'+(append&&accountsNext?'?after='+accountsNext:''));panelReviewer=!!r.reviewer;if(!append){loadedAccountPages=0;profileObserver.disconnect();profileQueue=[];statusQueue=[];overviewAccounts.clear();accountCards.clear();buildAccountGroups();}for(const a of r.items){overviewAccounts.set(a.id,a);if(!accountCards.has(a.id))createAccountCard(a);else updateAccountCard(a);}accountsNext=r.next;loadedAccountPages++;$('more-accounts').hidden=!r.next;updateAccountGroups();if(!append&&!r.items.length)$('accounts').append(el('p',r.next?'No hay cuentas visibles en esta página. Pulsa Cargar más cuentas.':'No hay cuentas disponibles con tus permisos.'));queueAccountCache();}
async function selectAccount(a){if(a.linked===false)return notice('Esta cuenta fue desvinculada.');if(operationBusy)return notice('Espera a que termine la operación en curso.');panelNavSave();const previousAccountId=account?.id,previousView=$('workspace').dataset.view;cancelOverviewSearch();stopLive();resetComposer();$('manage-chat').hidden=true;$('favorite-toggle').hidden=true;epoch++;thumbQueue=[];account=a;chat=null;rows=[];messages.clear();mode='messages';$('gallery-count').hidden=true;$('thread').classList.remove('gallery');$('thread').replaceChildren(el('p','Selecciona una conversación de esta cuenta.'));$('chat-title').textContent='Tus conversaciones';$('chat-subtitle').textContent=a.name;$('chat-avatar').textContent='➤';$('message-tabs').hidden=true;$('older').hidden=true;filter='all';document.querySelectorAll('[data-filter]').forEach(b=>b.classList.toggle('active',b.dataset.filter==='all'));query='';$('chat-search').value='';$('account-name').textContent=a.name;$('account-telegram-id').textContent='Telegram ID: '+a.id;$('account-telegram-row').hidden=false;$('account-username').textContent='Username: '+(a.username?'@'+String(a.username).replace(/^@/,''):'-');$('account-username').hidden=false;$('account-phone').textContent='Teléfono: '+(a.phone||'No disponible');$('account-phone').hidden=false;$('account-chip').textContent=a.name;view('chats');if(previousView==='chats'&&String(previousAccountId)!==String(a.id))panelNavPush('view');$('chats').replaceChildren(el('p','Cargando chats…'));notice('');await pausePersistentSearchForChats();await loadChats();await loadFolders();startLive();refreshFavorites().catch(()=>{});}
async function loadChats(append=false,quiet=false){if(!account)return;const requestEpoch=epoch;const r=await api('chats?account='+account.id+(append&&chatsNext?'&cursor='+encodeURIComponent(chatsNext):''));if(requestEpoch!==epoch)return;if(account.generation!==undefined&&r.generation!==undefined&&account.generation!==r.generation)rows=[];account.generation=r.generation;const oldRows=JSON.stringify(rows);const incoming=r.items.map(item=>{const old=rows.find(r=>r.id===item.id);return old?{...item,handle:old.handle}:item;});rows=append?[...rows,...incoming.filter(item=>!rows.some(old=>old.id===item.id))]:quiet?[...incoming,...rows.filter(old=>!incoming.some(item=>item.id===old.id))]:incoming;if(!quiet)chatsNext=r.next;account.name=r.account||account.name;$('account-name').textContent=account.name;$('account-chip').textContent=account.name;notice('');$('more-chats').hidden=!chatsNext;if(!quiet||JSON.stringify(rows)!==oldRows)renderChats();}
function matchesChatFilter(c,selected){return selected==='all'||(selected==='owner'?!!c.owner:selected==='admin'?!!c.admin:selected==='saved'?!!c.saved:c.type===selected);}
function renderChats(){for(const img of $('chats').querySelectorAll('img'))imageObserver.unobserve(img);const q=$('chat-search').value.trim().toLowerCase();$('chats').replaceChildren();for(const c of rows.filter(c=>matchesChatFilter(c,filter)&&folderMatches(c)&&(!q||c.name.toLowerCase().includes(q)))){const b=el('button');b.className='chat-row'+(c.id===chat?.id?' selected':'');const av=avatar(c.name);if(c.avatar)lazyImage(av,base+'/api/avatar?account='+account.id+'&peer='+encodeURIComponent(c.handle),c.name);b.append(av);const body=el('div');body.className='chat-body';const line=el('div');line.className='chat-line';line.append(el('strong',c.name),el('time',c.date?time(c.date):''));const preview=el('div');preview.className='chat-preview';preview.append(el('p',labels[c.preview]||c.preview||'Sin mensajes'));if(c.unread){const n=el('span',c.unread>999?'999+':c.unread);n.className='badge';preview.append(n);}body.append(line);const showPeerId=panelAdmin&&(c.type==='group'||c.type==='channel');if(showPeerId)body.append(el('small','ID: '+c.id));body.append(preview);if(c.members!=null&&c.type!=='private')body.append(el('small',Number(c.members).toLocaleString('es')+(c.type==='channel'?' suscriptores':' miembros')));b.append(body);b.onclick=()=>openChat(c).catch(e=>notice(e.message));if(showPeerId){const shell=el('div');shell.className='chat-row-shell';shell.append(b,copyIdButton(c.id,'Copiar ID del '+(c.type==='channel'?'canal':'grupo')));$('chats').append(shell);}else $('chats').append(b);}if(!$('chats').children.length){const p=el('p',chatsNext?'Sin resultados en esta página. Carga más chats para continuar.':'No hay conversaciones disponibles.');p.className='empty';$('chats').append(p);}}
async function openChat(c,resume=null){if(operationBusy)return notice('Espera a que termine la operación en curso.');panelNavSave();const previousChatId=chat?.id,previousView=$('workspace').dataset.view;stopLive();resetComposer();topic=0;topicNext=null;contextMode=false;autoHistoryArmed=false;$('return-latest').hidden=true;$('topic-bar').hidden=true;capabilities=null;epoch++;thumbQueue=[];chat=c;mode='messages';query='';messages.clear();before=null;$('chat-title').textContent=c.name;const showHeaderPeerId=panelAdmin&&(c.type==='group'||c.type==='channel');$('chat-id-row').hidden=!showHeaderPeerId;$('chat-source-id').hidden=!showHeaderPeerId;$('chat-source-id').textContent=showHeaderPeerId?'ID: '+c.id:'';$('chat-subtitle').textContent={private:'Chat privado',group:'Grupo',channel:'Canal'}[c.type]+' · '+account.name;$('chat-avatar').replaceChildren(...avatar(c.name).childNodes);updateFavoriteStar();if(c.avatar)lazyImage($('chat-avatar'),fileUrl('avatar'),c.name);$('chat-counts').hidden=true;loadChatCounts();$('message-tabs').hidden=false;$('message-search').hidden=true;$('message-query').value='';tabs();view('conversation');if(previousView==='conversation'&&String(previousChatId)!==String(c.id))panelNavPush('view');notice('');$('thread').replaceChildren(el('p','Cargando conversación…'));renderChats();if(resume)await restoreConversation(resume);else await loadMessages();await loadCapabilities();if(c.forum)await loadTopics();const opened=epoch;requestAnimationFrame(()=>{if(!resume&&opened===epoch&&mode==='messages')$('thread').scrollTop=$('thread').scrollHeight;});startLive();}
async function loadChatCounts(){if(!chat||chat.type==='private')return;const chosen=epoch,selected=chat;const line=$('chat-counts');line.hidden=false;line.textContent=chat.members!=null?Number(chat.members).toLocaleString('es')+' miembros':'Consultando miembros…';try{const data=await api('chat-counts?account='+account.id+'&peer='+encodeURIComponent(selected.handle));if(chosen!==epoch||chat!==selected)return;line.textContent=(data.members==null?'Miembros: no disponible':Number(data.members).toLocaleString('es')+(chat.type==='channel'?' suscriptores':' miembros'))+(chat.type==='group'?' · '+(data.online==null?'Conectados: no disponible':Number(data.online).toLocaleString('es')+' conectados'):'');}catch{if(chosen===epoch&&chat===selected&&selected.members==null)line.textContent='Miembros: no disponible';}}
function tabs(){
 const thread=$('thread'),gallery=mode==='gallery';
 if(thread.classList.contains('gallery')!==gallery){
  // Retire the previous view before changing its layout, including while the request is pending.
  for(const img of thread.querySelectorAll('img'))imageObserver.unobserve(img);
  const loading=el('p',gallery?'Cargando galería…':'Cargando conversación…');loading.className='empty';
  thread.replaceChildren(loading);delete thread.dataset.panelChatEpoch;disposePremium();
 }
 $('gallery-count').hidden=!gallery;$('messages-tab').classList.toggle('active',!gallery);$('gallery-tab').classList.toggle('active',gallery);thread.classList.toggle('gallery',gallery);$('older').textContent=gallery?'Cargar más fotos y videos':'Cargar mensajes anteriores';panelCompactSync();
}
async function loadGalleryCount(){const chosen=epoch;try{const r=await api('gallery-count?account='+account.id+'&peer='+encodeURIComponent(chat.handle)+(topic?'&topic='+topic:''));if(chosen!==epoch||mode!=='gallery')return;const number=n=>Number(n).toLocaleString('es');$('gallery-count').textContent=(topic?'Total del tema: ':'Total del chat: ')+(r.approximate?'≈ ':'')+number(r.photos)+' fotos · '+number(r.videos)+' videos';}catch(e){if(chosen===epoch&&mode==='gallery')$('gallery-count').textContent='No se pudo consultar el total. Vuelve a abrir la galería para reintentar.';}}
async function loadMessages(older=false,quiet=false){if(!chat||operationBusy||(quiet&&contextMode)||(polling&&pendingEpoch===epoch))return;polling=true;pendingEpoch=epoch;const runId=++requestId,chosen=epoch;
try{let cursor=older?before:null,r;
do{
 r=await api((mode==='gallery'?'gallery':'messages')+'?account='+account.id+'&peer='+encodeURIComponent(chat.handle)+(cursor?'&before='+cursor:'')+(query?'&q='+encodeURIComponent(query):'')+(topic?'&topic='+topic:''));
 if(chosen!==epoch)return;
 if(r.items.length||!r.next||r.next===cursor||(quiet&&messages.size))break;
 cursor=r.next;
}while(true);
const anchor=captureAnchor(),oldHeight=$('thread').scrollHeight,oldTop=$('thread').scrollTop,nearBottom=oldHeight-oldTop-$('thread').clientHeight<100;if(older||!messages.size)before=r.next;let changed=false;for(const m of r.items){const signature=JSON.stringify(m);if(messages.get(m.id)?.signature!==signature){panelThumbInvalidate(messages.get(m.id),m);messages.set(m.id,{...m,signature});changed=true;}}if(!older&&r.items.length){const floor=Math.min(...r.items.map(m=>m.id)),incoming=new Set(r.items.map(m=>m.id));for(const id of messages.keys())if(id>=floor&&!incoming.has(id)){removeUnavailableMessage(id);changed=true;}}if(changed||!quiet)renderMessages();$('older').hidden=!before;if(mode==='gallery'&&!older)loadGalleryCount();if(quiet&&!changed)return;if(older){if(!restoreAnchor(anchor))$('thread').scrollTop=mode==='gallery'?oldTop:oldTop+$('thread').scrollHeight-oldHeight;}else if(!quiet||(mode==='messages'&&nearBottom))$('thread').scrollTop=mode==='messages'?$('thread').scrollHeight:0;else if(!restoreAnchor(anchor))$('thread').scrollTop=oldTop;if(r.status)$('chat-subtitle').textContent=r.status+' · '+account.name;notice('');}catch(e){if(chosen===epoch)notice(e.message);}finally{if(runId===requestId)polling=false;}}
let batchLimit=500;let batchSelecting=false;const batchSelected=new Set();
function batchEligible(m){return !!m&&!Array.isArray(m.paid_media)&&['photo','video'].includes(m.media?.type);}
function updateBatch(){const ready=!!chat&&!!$('message-tabs')&&!$('message-tabs').hidden;$('batch-toolbar').hidden=!ready;$('batch-select').hidden=batchSelecting;for(const id of ['batch-count','batch-all','batch-download','batch-cancel'])$(id).hidden=!batchSelecting;$('batch-count').textContent=batchSelected.size+' seleccionados';$('batch-download').disabled=!batchSelected.size||operationBusy;for(const node of $('thread').querySelectorAll('[data-media-id]')){const id=Number(node.dataset.mediaId),m=messages.get(id),eligible=batchEligible(m);node.classList.toggle('selectable-media',batchSelecting&&eligible);node.classList.toggle('selected-media',batchSelecting&&batchSelected.has(id));if(batchSelecting&&eligible)node.setAttribute('aria-pressed',String(batchSelected.has(id)));else node.removeAttribute('aria-pressed');}}
function cancelBatch(){batchSelecting=false;batchSelected.clear();updateBatch();}
function toggleBatch(m){if(!batchEligible(m))return notice('Este archivo no está disponible para descarga.');if(batchSelected.has(m.id))batchSelected.delete(m.id);else{if(batchSelected.size>=batchLimit)return notice('Puedes marcar hasta '+batchLimit+' archivos por lote.');batchSelected.add(m.id);}updateBatch();}
$('batch-select').onclick=()=>{batchSelecting=true;updateBatch();};$('batch-cancel').onclick=cancelBatch;
$('batch-all').onclick=()=>{for(const m of messages.values())if(batchEligible(m)&&batchSelected.size<batchLimit)batchSelected.add(m.id);updateBatch();};
let zipController=null,zipObjectUrl=null;
function zipStatus(text,percent=null){$('zip-progress').hidden=false;$('zip-progress').textContent=text;$('zip-meter').hidden=percent===null;if(percent!==null)$('zip-meter').value=percent;}
$('batch-download').onclick=async()=>{if(!batchSelected.size||operationBusy||!chat||zipController)return;zipController=true;$('batch-download').disabled=true;zipStatus('Registrando entrega…');try{const r=await api('deliver-selection',{account:account.id,peer:chat.handle,messages:[...batchSelected]});zipStatus(r.message);notice(r.message);}catch(e){zipStatus(e.message);}finally{zipController=null;$('batch-download').disabled=!batchSelected.size||operationBusy;}};
const cancelSelection=$('batch-cancel').onclick;
$('batch-cancel').onclick=()=>{if(zipController)return;cancelSelection();};
function installMediaSelection(node,m){let timer=null,start=null,suppressClick=false;const clear=()=>{clearTimeout(timer);timer=null;start=null;};node.addEventListener('pointerdown',event=>{if(event.button!==0||event.isPrimary===false||(batchSelecting?!batchEligible(m):!m?.media))return;clear();suppressClick=false;start={x:event.clientX,y:event.clientY};timer=setTimeout(()=>{timer=null;start=null;suppressClick=true;if(typeof mode!=='undefined'&&!batchSelecting&&typeof messageOptions==='function'){messageOptions(messages.get(m.id)||m,m);return;}if(batchEligible(m)){batchSelecting=true;toggleBatch(m);}},500);});node.addEventListener('pointermove',event=>{if(start&&Math.hypot(event.clientX-start.x,event.clientY-start.y)>10)clear();});for(const type of ['pointerup','pointercancel','pointerleave'])node.addEventListener(type,clear);node.addEventListener('contextmenu',event=>{if(m?.media)event.preventDefault();});node.onclick=event=>{if(suppressClick){suppressClick=false;event.preventDefault();return;}if(batchSelecting)toggleBatch(m);else openMedia(m,node);};}
function attachment(m){const info=m.media,b=el('button');b.className='attachment';b.dataset.mediaId=String(m.id);b.dataset.panelViewerKey=mediaKey(m);b.setAttribute('aria-label','Abrir '+(labels[info.type]||info.name));if(['photo','video','sticker'].includes(info.type)){const img=lazyImage(b,fileUrl('thumb',m),labels[info.type],m.protected,m);img.style.aspectRatio=String(info.width||4)+' / '+String(info.height||3);const glyph=el('span',info.type==='video'?'▶':'▧');glyph.className='placeholder';b.append(glyph);img.addEventListener('load',()=>{if(info.type!=='video')glyph.hidden=true;});if(info.duration){const d=el('span',Math.floor(info.duration/60)+':'+String(Math.floor(info.duration%60)).padStart(2,'0'));d.className='duration';b.append(d);}}else{b.classList.add(info.type==='document'?'document':'audio');const play=el('span',info.type==='document'?'↓':'▶');play.className='play';b.append(play);if(info.type!=='document'){const wave=el('span','┃▏┃▎┃▏┃▎┃▏┃');wave.className='wave';b.append(wave);}b.append(el('span',info.type==='document'?info.name:(info.duration?Math.floor(info.duration/60)+':'+String(Math.floor(info.duration%60)).padStart(2,'0'):labels[info.type])));}if(mode==='gallery'){b.dataset.message=String(m.id);const type=el('span',date(m.date));type.className='type';b.append(type);}if(m.protected){b.oncontextmenu=e=>e.preventDefault();b.classList.add('protected-media');}installMediaSelection(b,m);return b;}
function richText(parent,text,entities=[],messageId){
 const allowed={Bold:'strong',Italic:'em',Underline:'u',Strike:'s',Code:'code',Pre:'code',Blockquote:'blockquote',Spoiler:'span',TextUrl:'a',Url:'a',Email:'a',Mention:'a'};
 const valid=entities.filter(e=>(allowed[e.type]||e.type==='CustomEmoji')&&Number.isInteger(e.offset)&&Number.isInteger(e.length)&&e.offset>=0&&e.length>0&&e.offset+e.length<=text.length);
 const bounds=[...new Set([0,text.length,...valid.flatMap(e=>[e.offset,e.offset+e.length])])].sort((a,b)=>a-b);
 for(let i=0;i<bounds.length-1;i++){const a=bounds[i],b=bounds[i+1],custom=valid.find(e=>e.type==='CustomEmoji'&&e.offset<=a&&e.offset+e.length>=b);if(custom&&a!==custom.offset)continue;let outer=parent;for(const e of valid.filter(e=>e.type!=='CustomEmoji'&&e.offset<=a&&e.offset+e.length>=b).sort((a,b)=>b.length-a.length)){const node=el(allowed[e.type]);if(e.type==='Spoiler'){node.className='spoiler';node.tabIndex=0;node.onclick=()=>node.classList.toggle('revealed');node.onkeydown=ev=>{if(ev.key==='Enter'||ev.key===' ')node.classList.toggle('revealed');};}if(node.tagName==='A'){let url=e.url||text.slice(e.offset,e.offset+e.length);if(e.type==='Email')url='mailto:'+url;if(e.type==='Mention')url='https://t.me/'+url.slice(1);try{const target=new URL(url);if(!['http:','https:','mailto:','tg:'].includes(target.protocol))continue;node.href=target.href;node.target='_blank';node.rel='noopener noreferrer';}catch{continue;}}outer.append(node);outer=node;}outer.append(custom?premiumSpan(custom.document,text.slice(custom.offset,custom.offset+custom.length),messageId):document.createTextNode(text.slice(a,b)));}
}
function renderPoll(parent,m){const p=m.poll,box=el('div');box.className='poll';box.append(el('strong',p.question),el('small',p.closed?'Encuesta cerrada':p.quiz?'Cuestionario':p.multiple?'Varias respuestas':'Encuesta'));const selected=new Set();for(const a of p.answers){const button=el('button',(a.chosen?'✓ ':'')+a.text+(p.total?' · '+Math.round(a.votes/p.total*100)+'%':''));button.disabled=p.closed;button.onclick=async()=>{try{if(p.multiple){selected.has(a.option)?selected.delete(a.option):selected.add(a.option);button.classList.toggle('selected',selected.has(a.option));}else{await change('vote',{message:m.id,options:[a.option]});await refreshAfterChange();}}catch(e){notice(e.message);}};box.append(button);}if(p.multiple&&!p.closed)option(box,'Enviar voto',async()=>{await change('vote',{message:m.id,options:[...selected]});await refreshAfterChange();});box.append(el('small',p.total+' votos'));parent.append(box);}
function mediaParts(m){return Array.isArray(m.paid_media)&&m.paid_media.length?
 m.paid_media.map((media,paid_index)=>({...m,media,paid_index})):m.media?[m]:[];}
function mediaKey(m){return String(m?.id)+':'+(Number.isInteger(m?.paid_index)?m.paid_index:-1);}
let messageExpiryTimer;
function removeUnavailableMessage(id){
 if(typeof panelThumbForget==='function')panelThumbForget(messages.get(id));
 if(mediaCurrent?.id===id&&$('media-dialog').open)$('media-dialog').close();
 return messages.delete(id);
}
function scheduleMessageExpiry(){
 clearTimeout(messageExpiryTimer);
 const now=Date.now();
 let next=Infinity;
 for(const m of messages.values()){
  if(!m.expires_at)continue;
  const expires=m.expires_at*1000;
  if(expires<=now)removeUnavailableMessage(m.id);
  else next=Math.min(next,expires);
 }
 if(Number.isFinite(next))messageExpiryTimer=setTimeout(()=>{
  const anchor=captureAnchor();
  renderMessages();
  restoreAnchor(anchor);
  if(mode==='gallery'&&chat)loadGalleryCount();
 },Math.min(next-now,2147483647));
}
function renderMessages(){scheduleMessageExpiry();queueResume();disposePremium();requestAnimationFrame(activatePremium);const thread=$('thread');if(mode==='gallery'){delete thread.dataset.panelChatEpoch;panelGalleryRender(thread);updateBatch();panelFlowSchedule(false);return;}const old=thread.dataset.panelChatEpoch===String(epoch)?new Map([...thread.querySelectorAll('article.bubble[data-message]')].map(n=>[Number(n.dataset.message),n])):new Map();thread.dataset.panelChatEpoch=String(epoch);const fragment=document.createDocumentFragment();let previous='',album=null,albumId=null;const items=[...messages.values()].sort((a,b)=>mode==='gallery'?b.id-a.id:a.id-b.id);for(const m of items){const day=date(m.date);if(day!==previous){const label=el('div',day);label.className='day';fragment.append(label);previous=day;album=null;albumId=null;}const signature=m.signature||JSON.stringify(m);let b=old.get(m.id);if(!b||b.panelMessageSignature!==signature||b.querySelector('.premium-emoji')){b=el('article');b.panelMessageSignature=signature;b.dataset.message=String(m.id);const tools=el('button','⋯');tools.className='bubble-tools';tools.setAttribute('aria-label','Opciones del mensaje');tools.onclick=()=>messageOptions(m);b.append(tools);b.className='bubble'+(m.out?' out':'')+(m.protected?' protected-media':'');if(m.sender&&!m.out&&chat.type!=='private'){const sender=el('div',m.sender);sender.className='sender';b.append(sender);}if(m.reply){const preview=m.reply_preview||messages.get(m.reply),quote=el('button');quote.className='quote';quote.append(el('strong',preview?.sender||'Respuesta'),el('span',preview?.text?.slice(0,180)||labels[preview?.media?.type]||'Ver mensaje original'));quote.disabled=!!m.reply_external;quote.onclick=()=>jumpToMessage(m.reply).catch(e=>notice(e.message));b.append(quote);}for(const part of mediaParts(m))b.append(attachment(part));if(m.paid_stars!=null&&!m.media)b.append(el('p','Contenido de pago ('+m.paid_stars+' ⭐) no adquirido en esta cuenta.'));if(m.poll)renderPoll(b,m);if(m.text){const text=el('div');text.className='message-text';richText(text,m.text,m.entities,m.id);b.append(text);}else if(m.protected&&!m.media&&!m.poll)b.append(el('p','Contenido protegido'));else if(!m.media&&!m.poll)b.append(el('p','Mensaje de servicio'));if(m.reactions?.length){const row=el('div');row.className='reactions';for(const r of m.reactions){const btn=el('button');if(r.document)btn.append(premiumSpan(r.document,'✦',m.id),document.createTextNode(' '+r.count));else btn.textContent=(r.emoji||'✦')+' '+r.count;btn.className=r.chosen?'selected':'';btn.onclick=async()=>{try{if(!r.emoji)return reactionDialog(m);await change('reaction',{message:m.id,emoji:r.chosen?'':r.emoji});await refreshAfterChange();}catch(e){notice(e.message);}};row.append(btn);}b.append(row);}if(panelAdmin&&chat.type!=='private'&&!m.out){const report=el('button','🚩 Reportar publicación');report.type='button';report.className='bubble-report';report.setAttribute('aria-label','Reportar esta publicación a Telegram');report.onclick=event=>{event.stopPropagation();reportMessageDialog(m).catch(e=>notice(e.message));};b.append(report);}b.append(el('time',(m.edited?'editado · ':'')+time(m.date)+(m.out&&m.delivery?(m.delivery==='read'?' ✓✓':' ✓'):'')));}if(m.grouped&&m.media){if(albumId!==m.grouped){album=el('div');album.className='album'+(m.out?' out':'');albumId=m.grouped;fragment.append(album);}album.append(b);}else{album=null;albumId=null;fragment.append(b);}}if(!items.length){const p=el('p',query?'Sin resultados.':'Todavía no hay contenido disponible en esta vista.');p.className='empty';fragment.append(p);}for(const img of thread.querySelectorAll('img'))imageObserver.unobserve(img);if(typeof panelNativeAlbumLayout==='function')panelNativeAlbumLayout(fragment);thread.replaceChildren(fragment);updateBatch();panelFlowSchedule(false);}
let mediaCurrent=null,mediaItems=[],mediaGallery=false,mediaPaging=false,mediaGesture=null,mediaRender=0;
let mediaReturn=null,mediaSkipNextClose=false;
const visualMedia=m=>['photo','video'].includes(m.media?.type);
function mediaList(){return [...messages.values()].flatMap(mediaParts).filter(visualMedia).sort((a,b)=>mediaGallery?b.id-a.id||(a.paid_index??0)-(b.paid_index??0):a.id-b.id||(a.paid_index??0)-(b.paid_index??0));}
function stopMediaPlayback(){for(const player of $('media-content').querySelectorAll('video,audio')){player.pause();player.removeAttribute('src');player.load();}}
function updateMediaNavigation(){const index=mediaItems.findIndex(m=>mediaKey(m)===mediaKey(mediaCurrent)),more=mediaGallery&&!!before;$('media-previous').disabled=mediaPaging||index<=0;$('media-next').disabled=mediaPaging||index<0||(index>=mediaItems.length-1&&!more);$('media-position').textContent=mediaPaging?'Cargando más…':(index+1)+' de '+mediaItems.length+(more?' cargados':'');$('media-navigation').hidden=!visualMedia(mediaCurrent||{});$('media-to-chat').disabled=mediaPaging||operationBusy;}
function openMedia(m,source=null){
 if(typeof panelNativeReady!=='undefined'&&panelNativeReady)panelViewerSource=source||panelViewerTile(m);
 if(!$('media-dialog').open){
  panelNavSave();
  mediaReturn={accountId:account?.id,chatId:chat?.id,
   position:$('thread').scrollTop,view:$('workspace')?.dataset?.view};
 }
 mediaGallery=mode==='gallery';mediaItems=visualMedia(m)?mediaList():[m];
 if(!mediaItems.some(item=>mediaKey(item)===mediaKey(m)))mediaItems.push(m);
 mediaPaging=false;modal=true;showMedia(m);
 if(!$('media-dialog').open){
  $('media-dialog').showModal();
  if(typeof panelNativeReady!=='undefined'&&panelNativeReady)panelViewerFly(m,false);
  panelNavPush('media',{media:m});
 }
}
function showMedia(m){if(typeof panelAdmin!=='undefined'&&typeof chat!=='undefined')reportMediaButton.hidden=!panelAdmin||!chat||chat.type==='private'||!!m.out;const render=++mediaRender;mediaCurrent=m;mediaGesture=null;if(typeof panelNativeReady!=='undefined'&&panelNativeReady)panelViewerPrepare(m);stopMediaPlayback();const info=m.media,box=$('media-content');box.replaceChildren();box.classList.toggle('protected-media',!!m.protected);$('media-name').textContent=info.name||labels[info.type];panelMediaDate(m);$('media-note').textContent='';const url=fileUrl('media',m),current=()=>modal&&mediaRender===render&&mediaKey(mediaCurrent)===mediaKey(m);const fileSave=$('download'),purchased=Number.isInteger(m.paid_index);fileSave.hidden=false;fileSave.setAttribute('aria-disabled','false');fileSave.removeAttribute('href');fileSave.removeAttribute('download');fileSave.removeAttribute('target');fileSave.textContent=typeof panelNativeReady!=='undefined'&&panelNativeReady?'Guardar':'Enviar descarga';if(purchased){fileSave.hidden=true;}box.oncontextmenu=null;if(info.type==='photo'||(info.mime||'').startsWith('image/')){const img=el('img');img.alt=m.text||'Foto';img.draggable=false;if(typeof panelViewerShowPhoto==='function')panelViewerShowPhoto(img,url,current,m);else networkTail.then(()=>{if(current())img.src=url;});img.onerror=()=>{if(current())$('media-note').textContent='No se pudo abrir la imagen. Puedes pasar al siguiente archivo o intentarlo de nuevo.';};box.append(img);}else if(['video','voice','audio'].includes(info.type)){const player=el(info.type==='video'?'video':'audio');player.controls=true;player.preload='metadata';player.playsInline=true;if(typeof panelViewerVideoPoster==='function')panelViewerVideoPoster(player,m);player.src=url;player.onerror=()=>{if(!current())return;const code=player.error?.code;$('media-note').textContent=code===2?'Se interrumpió la transferencia del video. Puedes reintentarlo.':code===3?'Este navegador no pudo decodificar el video.':(m.protected?'No se pudo reproducir este archivo en el navegador.':'No se pudo reproducir: la transferencia falló o el navegador no admite el formato. Puedes descargarlo.');const retry=el('button','Reintentar');retry.type='button';retry.className='media-to-chat';retry.onclick=()=>{if(current())showMedia(m);};$('media-note').append(retry);};box.append(player);}else box.append(el('p','Usa Descargar archivo para abrir este documento.'));if(purchased){const control=preparedDownloadControl(
  {account:account.id,peer:chat.handle,message:m.id,paid_index:m.paid_index},info.name||'video.mp4');if(typeof panelViewerPaidControl==='function')panelViewerPaidControl(control);else box.append(control);
 }updateMediaNavigation();}
async function navigateMedia(direction){if(!modal||!mediaCurrent||mediaPaging||!visualMedia(mediaCurrent))return;const id=mediaKey(mediaCurrent),chosen=mediaRender,viewerEpoch=epoch;let index=mediaItems.findIndex(m=>mediaKey(m)===id),target=index+direction;if(target>=mediaItems.length&&direction>0&&mediaGallery&&before){mediaPaging=true;updateMediaNavigation();try{await loadMessages(true);if(!modal||mediaRender!==chosen||epoch!==viewerEpoch)return;mediaItems=mediaList();index=mediaItems.findIndex(m=>mediaKey(m)===id);target=index+direction;}finally{if(mediaRender===chosen){mediaPaging=false;updateMediaNavigation();}}}if(!modal||mediaRender!==chosen||epoch!==viewerEpoch||index<0||target<0||target>=mediaItems.length)return;showMedia(mediaItems[target]);}
function closeMedia(){
 // A programmatic transition may clean up before the browser emits close.
 // Ignore the second close event so it cannot pop another history entry.
 if(!modal&&!mediaCurrent&&!mediaReturn)return;
 const skipBack=mediaSkipNextClose;mediaSkipNextClose=false;
 const back=mediaReturn;mediaReturn=null;
 mediaRender++;if(typeof panelViewerDidClose==='function')panelViewerDidClose();stopMediaPlayback();$('media-content').replaceChildren();
 mediaCurrent=null;mediaItems=[];mediaPaging=false;mediaGesture=null;modal=false;
 if(back&&!skipBack){
  requestAnimationFrame(()=>{
   if(String(account?.id)===String(back.accountId)&&String(chat?.id)===String(back.chatId)&&
      $('workspace').dataset.view===back.view){
    $('thread').scrollTop=back.position;
    previousScrollTop=$('thread').scrollTop;
   }
  });
 }
 if(!skipBack)panelNavDismiss('media');
 pumpThumbs();
}
$('close-media').onclick=()=>$('media-dialog').close();
$('media-back').onclick=()=>$('media-dialog').close();
$('media-dialog').addEventListener('close',closeMedia);
$('media-previous').onclick=()=>navigateMedia(-1).catch(e=>notice(e.message));$('media-next').onclick=()=>navigateMedia(1).catch(e=>notice(e.message));
$('download').onclick=async event=>{if(!mediaCurrent||operationBusy){event.preventDefault();return;}if(Number.isInteger(mediaCurrent.paid_index))return;event.preventDefault();const button=$('download');if(button.dataset.sending)return;button.dataset.sending='1';$('media-note').textContent='Registrando entrega…';try{const r=await api('deliver-selection',{account:account.id,peer:chat.handle,messages:[mediaCurrent.id]});$('media-note').textContent=r.message;}catch(e){$('media-note').textContent=e.message;}finally{delete button.dataset.sending;}};
const reportMediaButton=$('report-media');reportMediaButton.onclick=()=>{
 const chosen=mediaCurrent;mediaSkipNextClose=true;$('media-dialog').close();
 if(chosen)reportMessageDialog(chosen).catch(e=>notice(e.message));
};
$('media-to-chat').onclick=async()=>{
 if(!mediaCurrent||mediaPaging||operationBusy)return;
 const id=mediaCurrent.id;mediaSkipNextClose=true;
 panelNavSave();$('media-dialog').close();closeMedia();
 $('message-query').value='';$('message-search').hidden=true;
 try{await jumpToMessage(id,true);panelNavPush('view');}
 catch(e){notice(e.message);}
};
$('media-dialog').addEventListener('keydown',event=>{if(['INPUT','TEXTAREA','SELECT','VIDEO','AUDIO'].includes(event.target.tagName)||event.altKey||event.ctrlKey||event.metaKey)return;if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();navigateMedia(event.key==='ArrowLeft'?-1:1).catch(e=>notice(e.message));}});
$('media-content').addEventListener('touchstart',event=>{if(typeof panelViewerTouchStart==='function'&&panelViewerTouchStart(event))return;mediaGesture=event.touches.length===1?{x:event.touches[0].clientX,y:event.touches[0].clientY,at:Date.now(),render:mediaRender}:null;},{passive:false});
$('media-content').addEventListener('touchmove',event=>{if(typeof panelViewerTouchMove==='function'&&panelViewerTouchMove(event))return;if(event.touches.length!==1)mediaGesture=null;},{passive:false});
$('media-content').addEventListener('touchcancel',event=>{if(typeof panelViewerTouchEnd==='function'&&panelViewerTouchEnd(event,true))return;mediaGesture=null;},{passive:true});
$('media-content').addEventListener('touchend',event=>{if(typeof panelViewerTouchEnd==='function'&&panelViewerTouchEnd(event))return;const start=mediaGesture;mediaGesture=null;if(!start||event.touches.length||!event.changedTouches.length||start.render!==mediaRender||Date.now()-start.at>1000)return;const dx=event.changedTouches[0].clientX-start.x,dy=event.changedTouches[0].clientY-start.y;if(Math.abs(dx)>=55&&Math.abs(dx)>Math.abs(dy)*1.5)navigateMedia(dx<0?1:-1).catch(e=>notice(e.message));},{passive:true});
$('more-accounts').onclick=()=>loadAccounts(true).catch(e=>notice(e.message));$('more-chats').onclick=()=>loadChats(true).catch(e=>notice(e.message));$('reload').onclick=()=>loadChats().catch(e=>notice(e.message));$('older').onclick=()=>loadMessages(true);
$('back-accounts').onclick=()=>{if(operationBusy)return;if(panelNavBackTo('accounts'))return;stopLive();resetComposer();epoch++;chat=null;view('accounts');for(const row of $('accounts').querySelectorAll('.account')){if(row.profileTask&&!(panelAdmin&&reviewUnavailable(row.profileTask.account))){row.profileTask.epoch=epoch;profileObserver.observe(row);}}};$('tab-accounts').onclick=$('back-accounts').onclick;$('back-chats').onclick=()=>{if(operationBusy)return;if(panelNavBackTo('chats'))return;stopLive();resetComposer();epoch++;chat=null;contextMode=false;view('chats');startLive();};$('chat-search').oninput=renderChats;
for(const b of document.querySelectorAll('[data-filter]'))b.onclick=async()=>{filter=b.dataset.filter;document.querySelectorAll('[data-filter]').forEach(n=>n.classList.toggle('active',n===b));renderChats();const chosen=epoch;try{if(filter==='saved'){const saved=await api('saved-chat?account='+account.id);if(chosen===epoch&&filter==='saved')await openChat(saved);return;}if(['owner','admin'].includes(filter)){const selected=filter;let pages=0;while(chatsNext&&chosen===epoch&&filter===selected&&pages++<20){notice('Consultando más chats para este filtro…');await loadChats(true);}if(chosen===epoch)notice(chatsNext?'El filtro es parcial. Carga más chats para continuar.':'');}}catch(e){notice(e.message);}};
async function setMode(next){if(mode===next)return;panelNavSave();previousScrollTop=0;epoch++;contextMode=false;autoHistoryArmed=false;$('return-latest').hidden=true;mode=next;panelNavPush('view');if(next==='gallery')$('gallery-count').textContent='Consultando total…';messages.clear();before=null;thumbQueue=[];tabs();await loadMessages();}
$('messages-tab').onclick=()=>setMode('messages');$('gallery-tab').onclick=()=>setMode('gallery');$('search-toggle').onclick=()=>{$('message-search').hidden=!$('message-search').hidden;if(!$('message-search').hidden)$('message-query').focus();};$('message-search').onsubmit=e=>{e.preventDefault();epoch++;contextMode=false;autoHistoryArmed=false;$('return-latest').hidden=true;query=$('message-query').value.trim();messages.clear();before=null;loadMessages();};$('clear-search').onclick=()=>{epoch++;contextMode=false;autoHistoryArmed=false;$('return-latest').hidden=true;query='';$('message-query').value='';messages.clear();before=null;loadMessages();};
$('logout').onclick=async()=>{try{await api('logout',{});panelThumbLogout();clearImages();forgetAccounts();forgetResume();location.reload();}catch(e){notice(e.message);}};$('revoke').onclick=async()=>{if(!confirm('¿Revocar tu enlace y cerrar todas tus sesiones del panel? Las cuentas vinculadas no se desconectarán.'))return;try{await api('revoke',{});locked('Acceso revocado. Solicita otro enlace desde /menu en Telegram.');}catch(e){notice(e.message);}};
function resetComposer(){cancelBatch();$('batch-toolbar').hidden=true;scheduleDraft=null;$('schedule-compose').textContent='◷ Programar';$('compose-tools').hidden=true;replyDraft=null;attachedFile=null;sendRequest=null;capabilities=null;$('compose-text').value='';$('attachment').value='';$('attached').hidden=true;$('reply-draft').hidden=true;$('composer').hidden=true;}
function updateSendButton(){const key=attachedFile?({photo:'photos',video:'videos',audio:'audio',voice:'voices',document:'documents'}[$('attachment-kind').value]):'text';$('send-message').disabled=operationBusy||!capabilities?.send[key];$('compose-text').disabled=!capabilities?.send.text&&!attachedFile;}
function autoSize(){$('compose-text').style.height='auto';$('compose-text').style.height=Math.min(140,$('compose-text').scrollHeight)+'px';}
async function loadCapabilities(){if(!chat)return;const chosen=epoch;try{const data=await api('permissions?account='+account.id+'&peer='+encodeURIComponent(chat.handle));if(chosen!==epoch)return;capabilities=data;$('composer').hidden=false;$('compose-tools').hidden=false;$('manage-chat').hidden=false;updateSendButton();$('permission-note').textContent=data.role+(data.send.text?' · Cuenta: '+account.name:' · Telegram no permite publicar con esta cuenta');}catch(e){if(chosen===epoch)notice(e.message);}}
function actionId(){const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');}
async function change(action,extra={},request=actionId()){if(operationBusy)throw Error('Hay una operación en curso.');if(!chat)throw Error('Selecciona una conversación.');operationBusy=true;$('send-message').disabled=true;const chosen=epoch,body={account:account.id,peer:chat.handle,action,request,topic:topic||undefined,...extra};try{const result=await api('action',body);if(chosen===epoch){if(action==='delete')messages.delete(extra.message);if(action!=='invite-link')notice('✓ Operación completada en Telegram.');}return result;}finally{operationBusy=false;updateSendButton();pumpThumbs();pumpProfiles();}}
async function refreshAfterChange(){if(!chat)return;if(contextMode&&contextFocus)return jumpToMessage(contextFocus,true);await loadMessages(false,true);}
let lastTyping=0;$('compose-text').oninput=()=>{sendRequest=null;autoSize();if(chat&&!operationBusy&&Date.now()-lastTyping>8000){lastTyping=Date.now();api('action',{action:'typing',account:account.id,peer:chat.handle,topic:topic||undefined}).catch(()=>{});}};$('cancel-reply').onclick=()=>{replyDraft=null;sendRequest=null;$('reply-draft').hidden=true;};
$('attachment').onchange=()=>{const file=$('attachment').files[0];if(!file)return;attachedFile=file;sendRequest=null;$('attached-name').textContent=file.name;$('attachment-kind').value=file.type.startsWith('image/')?'photo':file.type.startsWith('video/')?'video':file.type.startsWith('audio/')?'audio':'document';$('attached').hidden=false;updateSendButton();};$('remove-attachment').onclick=()=>{attachedFile=null;sendRequest=null;$('attachment').value='';$('attached').hidden=true;updateSendButton();};$('attachment-kind').onchange=()=>{sendRequest=null;updateSendButton();};
$('composer').onsubmit=async event=>{event.preventDefault();if(operationBusy||!chat)return;const text=$('compose-text').value;if(!text.trim()&&!attachedFile)return;sendRequest=sendRequest||actionId();const chosen=epoch;try{if(attachedFile){operationBusy=true;$('send-message').disabled=true;notice('Enviando '+attachedFile.name+'…');const form=new FormData();form.set('data',JSON.stringify({account:account.id,peer:chat.handle,action:'upload',request:sendRequest,text,reply:replyDraft?.id||(topic>1?topic:undefined),kind:$('attachment-kind').value,schedule:scheduleDraft,format:$('compose-format').value}));form.set('file',attachedFile,attachedFile.name);await api('upload',form,true);operationBusy=false;}else await change('send',{text,reply:replyDraft?.id||(topic>1?topic:undefined),schedule:scheduleDraft,format:$('compose-format').value},sendRequest);if(chosen===epoch){const scheduled=!!scheduleDraft;scheduleDraft=null;$('schedule-compose').textContent='◷ Programar';$('compose-text').value='';attachedFile=null;replyDraft=null;sendRequest=null;$('attachment').value='';$('attached').hidden=true;$('reply-draft').hidden=true;autoSize();if(contextMode){epoch++;contextMode=false;contextFocus=null;messages.clear();before=null;$('return-latest').hidden=true;}await refreshAfterChange();$('thread').scrollTop=$('thread').scrollHeight;notice(scheduled?'✓ Mensaje programado en Telegram.':'✓ Enviado con '+account.name+'.');}}catch(e){notice(e.message);}finally{operationBusy=false;updateSendButton();pumpThumbs();pumpProfiles();}};
$('close-message-actions').onclick=()=>$('message-actions').close();
$('close-management').onclick=()=>$('management').close();
$('management-back').onclick=()=>$('management').close();
let purchasesLeaving=false;
$('management').addEventListener('close',()=>{
 if(!purchasesLeaving)panelNavDismiss('purchases');
 purchasesLeaving=false;
});
function option(parent,label,fn,danger=false){const button=el('button',label);if(danger)button.className='danger';button.onclick=async()=>{try{await fn();}catch(e){notice(e.message);}};parent.append(button);return button;}

// PANEL CONTEXT SAVE v5 — use the existing authorized ALMACEN/bot delivery route.
const panelContextSaves=new Set();
function panelContextSaveable(m){return !!m?.media&&!Array.isArray(m.paid_media)&&(!m.expires_at||m.expires_at>Date.now()/1000);}
function panelContextSame(scope){return !!account&&!!chat&&epoch===scope.epoch&&String(account.id)===String(scope.account)&&chat.handle===scope.peer;}
async function panelContextSave(message,scope){
 if(operationBusy||!panelContextSame(scope))return notice('La conversación cambió o hay una operación en curso.');
 if(!panelContextSaveable(message))return notice('El archivo ya no está disponible.');
 const group=message.grouped||null,key=JSON.stringify([scope.account,scope.peer,group||message.id,!!group]);
 if(panelContextSaves.has(key))return notice('Ya se está registrando esta descarga.');
 panelContextSaves.add(key);
 try{
  let ids=[message.id];
  // The existing archive worker resolves a grouped Telegram message into its complete album.
  // A reviewer receives only explicitly selected IDs in the bot DM, so resolve those too.
  if(group&&panelReviewer){
   const result=await api('context?account='+encodeURIComponent(scope.account)+'&peer='+encodeURIComponent(scope.peer)+'&message='+encodeURIComponent(message.id));
   if(!panelContextSame(scope))return notice('La conversación cambió. No se registró la descarga.');
   const candidates=[message,...messages.values(),...(Array.isArray(result.items)?result.items:[])];
   ids=[...new Set(candidates.filter(m=>String(m.grouped)===String(group)&&panelContextSaveable(m)).map(m=>m.id))].sort((a,b)=>a-b);
   if(!ids.length||ids.length>batchLimit)throw Error('El álbum supera el límite actual de archivos por entrega.');
  }
  if(!panelContextSame(scope))return;
  const result=await api('deliver-selection',{account:scope.account,peer:scope.peer,messages:ids});
  notice(result.message||'Descarga registrada. Recibirás la confirmación en el bot.');
 }catch(e){notice(e.message||'No se pudo registrar la descarga.');}
 finally{panelContextSaves.delete(key);}
}
function panelContextSaveOption(box,message,close,part=null){
 if(!account||!chat)return;
 const scope={account:account.id,peer:chat.handle,epoch};
 if(panelContextSaveable(message)){
  const b=option(box,message.grouped?'↓ Guardar álbum completo':'↓ Guardar',async()=>{
   close();await panelContextSave(message,scope);
  });
  b.classList.add('panel-context-save');
 }else if(Array.isArray(message.paid_media)&&message.paid_media.length){
  const chosen=part&&Number.isInteger(part.paid_index)?part:mediaParts(message)[0];
  if(chosen?.media){
   const b=option(box,'↓ Guardar archivo comprado',()=>{
    if(!panelContextSame(scope))return notice('La conversación cambió.');
    close();openMedia(chosen);if(typeof panelViewerMenu==='function')panelViewerMenu(true);
   });b.classList.add('panel-context-save');
  }
 }
 if(mode==='gallery'&&!batchSelecting&&batchEligible(message)){
  option(box,'Seleccionar archivos',()=>{if(!panelContextSame(scope))return;close();batchSelecting=true;toggleBatch(message);});
 }
}

function messageOptions(message,part=null){const box=$('message-options');box.replaceChildren();const close=()=>$('message-actions').close();panelContextSaveOption(box,message,close,part);option(box,'Reaccionar',()=>{close();reactionDialog(message);});option(box,'↩ Responder',()=>{close();replyDraft=message;sendRequest=null;$('reply-draft-text').textContent='Respuesta: '+(message.text||labels[message.media?.type]||'Mensaje').slice(0,120);$('reply-draft').hidden=false;$('compose-text').focus();});if(!message.protected&&message.text)option(box,'Copiar texto',async()=>{await navigator.clipboard.writeText(message.text);close();});if(!message.protected)option(box,'Reenviar',()=>{close();forwardDialog(message);});if(message.out||capabilities?.rights.edit_messages)option(box,'Editar texto / comentario',()=>{close();editDialog(message);});if(message.out||chat.type==='private'||capabilities?.rights.delete_messages)option(box,'Eliminar para todos',async()=>{if(!confirm('¿Eliminar este mensaje para todos en '+chat.name+'?'))return;await change('delete',{message:message.id});close();await refreshAfterChange();},true);if(chat.type==='private'||capabilities?.rights.pin_messages){option(box,'Fijar mensaje',async()=>{if(!confirm('¿Fijar este mensaje en '+chat.name+'?'))return;await change('pin',{message:message.id});close();});option(box,'Desfijar mensaje',async()=>{await change('unpin',{message:message.id});close();});}if(panelAdmin&&chat.type!=='private'&&!message.out)option(box,'🚩 Reportar a Telegram',()=>{close();reportMessageDialog(message);});$('message-actions').showModal();}
async function reportMessageDialog(m){
 if(!panelAdmin||!account||!chat||chat.type==='private'||m.out)return;
 const selectedAccount=account,selectedChat=chat;
 if(!confirm('¿Iniciar un reporte sobre este mensaje desde la cuenta '+selectedAccount.name+'? Solo Telegram decide si infringe sus normas.'))return;
 const box=management('🚩 Reportar a Telegram');
 box.append(el('p','Consultando los motivos oficiales de Telegram…'));
 let busy=false;
 const stillHere=()=>$('management').open&&account===selectedAccount&&chat===selectedChat;
 async function next(token,comment='',skip=false){
  if(busy||!stillHere())return;
  busy=true;
  try{const result=await api('report-step',{account:selectedAccount.id,peer:selectedChat.handle,token,comment,skip});paint(result);}
  catch(e){notice(e.message);}
  finally{busy=false;}
 }
 function paint(result){
  if(!stillHere())return;
  box.replaceChildren();
  if(result.kind==='reported'){
   box.append(el('p','✓ Telegram confirmó que recibió el reporte de este mensaje. Su equipo decidirá qué medidas tomar.'));
   notice('✓ Reporte recibido por Telegram desde '+selectedAccount.name+'.');
   return;
  }
  if(result.kind==='choose'){
   box.append(el('p',result.title||'Selecciona el motivo que corresponda.'));
   box.append(el('small','Cuenta que reporta: '+selectedAccount.name+' · Grupo o canal: '+selectedChat.name));
   for(const choice of result.choices||[]){
    actionButton(box,choice.text,()=>next(choice.token));
   }
   return;
  }
  if(result.kind==='comment'){
   box.append(el('p',result.optional?'Telegram permite añadir un comentario opcional.':'Telegram solicita una explicación antes de enviar el reporte.'));
   const field=input(box,'Comentario para Telegram','','textarea');field.maxLength=1024;
   actionButton(box,'Enviar reporte a Telegram',async()=>{
    if(!result.optional&&!field.value.trim())throw Error('Escribe el comentario solicitado por Telegram.');
    if(!confirm('¿Confirmas enviar este reporte a Telegram con la cuenta '+selectedAccount.name+'?'))return;
    await next(result.token,field.value);
   });
   if(result.optional)actionButton(box,'Continuar sin comentario',async()=>{
    if(!confirm('¿Confirmas enviar este reporte a Telegram con la cuenta '+selectedAccount.name+'?'))return;
    await next(result.token,'',true);
   });
   return;
  }
  box.append(el('p','Telegram no devolvió una respuesta válida. Cancela e inténtalo desde el mensaje.'));
 }
 try{const result=await api('report-begin',{account:selectedAccount.id,peer:selectedChat.handle,message:m.id});paint(result);}
 catch(e){if(stillHere())box.replaceChildren(el('p','No se pudieron consultar los motivos de Telegram.'));notice(e.message);}
}
function management(title){const status=$('management').querySelector('.dialog-status');if(status){status.textContent='';status.hidden=true;}$('management-title').textContent=title;$('management-source-id').hidden=true;$('management-source-id').textContent='';$('management-body').replaceChildren();$('management').showModal();return $('management-body');}
function input(box,label,value='',type='input'){const l=el('label',label),field=el(type);field.value=value;field.setAttribute('aria-label',label);l.append(field);box.append(l);return field;}
function actionButton(box,label,fn){const b=option(box,label,fn);b.className='primary';return b;}
function editDialog(m){const box=management('Editar mensaje'),field=input(box,'Texto o comentario',m.text,'textarea');actionButton(box,'Guardar edición',async()=>{await change('edit',{message:m.id,text:field.value});$('management').close();await refreshAfterChange();});}
function forwardDialog(m){const box=management('Reenviar mensaje'),select=input(box,'Conversación de destino','','select');for(const c of rows){const o=el('option',c.name);o.value=c.handle;select.append(o);}actionButton(box,'Reenviar',async()=>{const title=select.selectedOptions[0]?.textContent;if(!confirm('¿Reenviar este mensaje a '+title+' con '+account.name+'?'))return;await change('forward',{message:m.id,destination:select.value});$('management').close();});}
async function manageChat(){if(!chat)return;const selected=chat,selectedAccount=account;const box=management(chat.name);if(panelAdmin&&chat.type!=='private'){$('management-source-id').textContent='ID: '+chat.id;$('management-source-id').hidden=false;}box.append(el('p','Consultando permisos actuales…'));const info=await api('permissions?account='+account.id+'&peer='+encodeURIComponent(chat.handle));if(chat!==selected||account!==selectedAccount||!$('management').open)return;capabilities=info;box.replaceChildren(el('p','Cuenta: '+account.name+' · '+info.role));actionButton(box,'Marcar conversación como leída',async()=>{if(!confirm('¿Marcar este chat como leído con '+account.name+'?'))return;await change('read',{message:Math.max(...messages.keys(),0)||undefined});$('management').close();});actionButton(box,'Mensajes programados',()=>scheduledDialog());if(!info.group)return;actionButton(box,'Propietario',()=>groupPeople('owner'));actionButton(box,'Administradores',()=>groupPeople('admins'));actionButton(box,'Miembros',()=>groupPeople('members'));if(info.rights.invite_users){actionButton(box,'Agregar miembro',()=>inviteMemberDialog());if(['Administrador','Propietario'].includes(info.role))actionButton(box,'Enlace de invitación',()=>copyInviteLink(box,selected,selectedAccount));}if(info.rights.add_admins)actionButton(box,'➕ Nuevo administrador',()=>newAdminDialog());actionButton(box,'Consultar usuario / administrar miembro',()=>memberDialog());if(info.rights.change_info)actionButton(box,'Editar título y descripción',()=>groupInfoDialog(info));if(info.rights.ban_users&&!info.channel)actionButton(box,'Permisos de los miembros',()=>defaultsDialog(info));}
$('new-chat').onclick=()=>{if(!account)return;const box=management('Nuevo chat'),target=input(box,'Telegram ID o @username');actionButton(box,'Abrir conversación',async()=>{const result=await api('resolve',{account:account.id,target:target.value});if(!rows.some(r=>r.id===result.id))rows.unshift(result);$('management').close();await openChat(result);});};
$('manage-chat').onclick=()=>manageChat().catch(e=>notice(e.message));
function groupPeople(kind){const selected=chat,selectedAccount=account,title={owner:'Propietario',admins:'Administradores',members:'Miembros'}[kind];const box=management(title+' · '+selected.name),list=el('div'),status=el('p','Consultando Telegram…'),more=el('button','Cargar más');more.className='primary';more.hidden=true;box.append(status,list,more);let cursor='',busy=false;const seen=new Set();async function load(){if(busy)return;busy=true;more.disabled=true;try{const result=await api('member-list?account='+selectedAccount.id+'&peer='+encodeURIComponent(selected.handle)+'&kind='+kind+(cursor?'&cursor='+encodeURIComponent(cursor):''));if(chat!==selected||account!==selectedAccount||!list.isConnected)return;for(const person of result.items){if(seen.has(person.id))continue;seen.add(person.id);const row=el('div');row.className='member';row.append(el('strong',person.name),el('small',(person.username?'@'+person.username+' · ':'')+'ID: '+person.id+' · '+person.role+(person.bot?' · Bot':'')));option(row,'Consultar usuario',()=>memberDialog(person.id));list.append(row);}cursor=result.next||'';more.hidden=!cursor;status.textContent=!result.available?'No disponible: Telegram no permite consultar esta lista.':!seen.size&&!cursor?'No disponible.':cursor?'Lista parcial. Puedes cargar más.':'Lista disponible completada.';}catch(e){status.textContent='No disponible: '+e.message;}finally{busy=false;more.disabled=false;}}more.onclick=load;load();}
function newAdminDialog(){if(!capabilities?.rights.add_admins)return;const selected=chat,selectedAccount=account,info=capabilities;const box=management('➕ Nuevo administrador');box.append(el('p','Paso 1 de 2 · Escribe el Telegram ID o @usuario de la persona.'));const field=input(box,'Nuevo administrador');actionButton(box,'Continuar',async()=>{const target=field.value.trim();if(!target)return notice('Escribe un Telegram ID o @usuario.');const result=await api('user-info?account='+selectedAccount.id+'&peer='+encodeURIComponent(selected.handle)+'&target='+encodeURIComponent(target));if(chat!==selected||account!==selectedAccount)return;if(result.user.role==='Propietario')return notice('Esta persona ya es propietaria.');const details=management('Permisos del nuevo administrador');details.append(el('p','Paso 2 de 2 · '+result.user.name+' · '+result.user.id),el('p','Grupo o canal: '+selected.name));const checks=[];if(info.basic)details.append(el('p','Telegram asignará los permisos de administrador del grupo básico.'));else{details.append(el('p','Marca los permisos que quieres conceder:'));const grid=el('div');grid.className='rights-grid';for(const right of info.grant){const label=el('label'),check=el('input');check.type='checkbox';check.value=right.flag;label.append(check,document.createTextNode(right.label));grid.append(label);checks.push(check);}details.append(grid);}actionButton(details,'✅ Confirmar nuevo administrador',async()=>{if(chat!==selected||account!==selectedAccount)return;const rights=info.basic?info.grant.map(r=>r.flag):checks.filter(c=>c.checked).map(c=>c.value);if(!info.basic&&!rights.length)return notice('Marca al menos un permiso.');if(!confirm('¿Nombrar administrador a '+result.user.name+' ('+result.user.id+') en '+selected.name+' con la cuenta '+selectedAccount.name+'?'))return;await change('promote',{target:result.user.id,rights,rank:''});$('management').close();notice('Administrador añadido correctamente.');});actionButton(details,'Atrás',()=>newAdminDialog());});}
function inviteMemberDialog(){
  const selected=chat, selectedAccount=account;
  const box=management('Agregar miembro'), field=input(box,'Telegram ID o @usuario');
  actionButton(box,'Confirmar',async()=>{
    if(chat!==selected||account!==selectedAccount)return;
    const target=field.value.trim();
    if(!target)return notice('Escribe un Telegram ID o @usuario.');
    if(!confirm('¿Agregar a '+target+' en '+selected.name+' con '+selectedAccount.name+'?'))return;
    await change('invite',{target});
    if(chat===selected&&account===selectedAccount&&field.isConnected)$('management').close();
  });
}
async function copyInviteLink(box,selected,selectedAccount){
  if(chat!==selected||account!==selectedAccount)return;
  const marker=box.firstChild;
  const current=()=>chat===selected&&account===selectedAccount&&marker.isConnected&&$('management').open;
  const linkPromise=change('invite-link').then(result=>{
    if(!current())throw Error('Vuelve a abrir el menú del grupo para copiar el enlace.');
    return result.link;
  });
  let copied=Promise.resolve(false);
  try{
    if(navigator.clipboard?.write&&typeof ClipboardItem==='function'){
      const value=linkPromise.then(link=>new Blob([link],{type:'text/plain'}));
      value.catch(()=>{});
      copied=navigator.clipboard.write([new ClipboardItem({'text/plain':value})]).then(()=>true,()=>false);
    }
  }catch{}
  const link=await linkPromise;
  if(!current())return;
  if(await copied)return notice('Enlace de invitación copiado.');
  if(!current())return;
  try{
    await navigator.clipboard.writeText(link);
    return notice('Enlace de invitación copiado.');
  }catch{}
  let field=box.querySelector('[data-invite-link]');
  if(!field){
    field=input(box,'Enlace para copiar',link);
    field.dataset.inviteLink='';
    field.readOnly=true;
  }
  field.value=link;
  field.focus();
  field.select();
  field.setSelectionRange(0,link.length);
}
function memberDialog(target=''){const box=management('Usuario / administrador'),field=input(box,'Telegram ID o @username',target),note=el('p');box.append(note);actionButton(box,'Consultar usuario',async()=>{const result=await api('user-info?account='+account.id+'&peer='+encodeURIComponent(chat.handle)+'&target='+encodeURIComponent(field.value));note.textContent=result.user.name+' · '+result.user.role+' · '+result.user.id;for(const check of checks)check.checked=result.user.rights.includes(check.value);rank.value=result.user.rank||'';});const rights=el('div');rights.className='rights-grid';const checks=[];if(capabilities?.rights.add_admins){rights.append(el('p',capabilities.basic?'Grupo básico: Telegram concede el cargo de administrador con sus permisos conjuntos.':'Permisos que otorgarás:'));for(const r of (capabilities.basic?[]:capabilities.grant)){const label=el('label'),check=el('input');check.type='checkbox';check.value=r.flag;label.append(check,document.createTextNode(r.label));rights.append(label);checks.push(check);}box.append(rights);}const rank=input(box,'Etiqueta de administrador (opcional)');rank.maxLength=16;const apply=async action=>{if(!confirm('¿Aplicar '+({promote:'los permisos de administrador',demote:'la retirada de administrador',ban:'el baneo',unban:'el desbloqueo',restrict:'la restricción para escribir',unrestrict:'la retirada de restricciones',invite:'la invitación'}[action])+' a '+field.value+' en '+chat.name+' con '+account.name+'?'))return;await change(action,{target:field.value,rights:capabilities.basic?capabilities.grant.map(r=>r.flag):checks.filter(c=>c.checked).map(c=>c.value),rank:rank.value});$('management').close();};if(capabilities?.rights.add_admins){actionButton(box,'Añadir / actualizar administrador',()=>apply('promote'));actionButton(box,'Retirar administrador',()=>apply('demote'));}if(capabilities?.rights.ban_users){for(const [action,label]of [['ban','Expulsar / banear'],['unban','Desbanear'],['restrict','Restringir escritura'],['unrestrict','Quitar restricciones']]){if(capabilities.basic&&action!=='ban')continue;actionButton(box,label,()=>apply(action));}}actionButton(box,'Invitar usuario',()=>apply('invite'));}
async function groupInfoDialog(info){const box=management('Editar grupo / canal');box.append(el('p','Cargando información actual…'));const current=await api('group-details?account='+account.id+'&peer='+encodeURIComponent(chat.handle));box.replaceChildren();const title=input(box,'Título',current.name),about=input(box,'Descripción',current.about||'','textarea');actionButton(box,'Guardar información',async()=>{if(!confirm('¿Actualizar título y descripción de '+chat.name+'?'))return;await change('group-info',{title:title.value,about:about.value});chat.name=title.value;$('chat-title').textContent=title.value;$('management').close();});}
function defaultsDialog(info){const box=management('Permisos de los miembros'),checks=[];for(const r of info.defaults){const label=el('label'),check=el('input');check.type='checkbox';check.value=r.flag;check.checked=r.allowed;label.append(check,document.createTextNode(r.label));box.append(label);checks.push(check);}actionButton(box,'Aplicar permisos',async()=>{if(!confirm('¿Aplicar estos permisos a los miembros de '+chat.name+'?'))return;await change('defaults',{allowed:checks.filter(c=>c.checked).map(c=>c.value)});$('management').close();});}
window.addEventListener('hashchange',()=>{if(location.hash)location.reload();});document.addEventListener('visibilitychange',()=>{if(!document.hidden&&chat&&!modal&&Date.now()>retryAt)loadMessages(false,true);});
async function loadOlder(){if(olderLoading||polling||!before||operationBusy)return;olderLoading=true;autoHistoryArmed=false;$('older').disabled=true;$('older').textContent='Cargando historial…';try{await loadMessages(true);}finally{olderLoading=false;$('older').disabled=false;tabs();}}
let previousScrollTop=0,touchScrolling=false,scrollIdleAt=0;
$('thread').addEventListener('touchstart',()=>{touchScrolling=true;},{passive:true});
for(const event of ['touchend','touchcancel'])$('thread').addEventListener(event,()=>{touchScrolling=false;scrollIdleAt=Date.now()+350;},{passive:true});
$('thread').addEventListener('scroll',()=>{const thread=$('thread');const moved=mode==='gallery'?thread.scrollTop>previousScrollTop:thread.scrollTop<previousScrollTop;if(moved)autoHistoryArmed=true;previousScrollTop=thread.scrollTop;scrollIdleAt=Date.now()+350;if(panelSeek||panelPinch||Date.now()<panelZoomUntil||!autoHistoryArmed||document.hidden||!chat||olderLoading)return;const edge=mode==='gallery'?thread.scrollHeight-thread.scrollTop-thread.clientHeight<220:thread.scrollTop<180;if(edge)loadOlder();},{passive:true});
$('older').onclick=loadOlder;
function captureAnchor(){const root=$('thread'),top=root.getBoundingClientRect().top;const node=[...root.querySelectorAll('[data-message]')].find(n=>n.getBoundingClientRect().bottom>top);return node?{id:node.dataset.message,offset:node.getBoundingClientRect().top-top,...(node.dataset.panelMediaKey?{mediaKey:node.dataset.panelMediaKey}:{})}:null;}
function restoreAnchor(anchor){if(!anchor)return false;const root=$('thread'),node=(anchor.mediaKey&&root.querySelector('[data-panel-media-key="'+anchor.mediaKey+'"]'))||root.querySelector('[data-message="'+anchor.id+'"]');if(!node)return false;root.scrollTop+=node.getBoundingClientRect().top-root.getBoundingClientRect().top-anchor.offset;return true;}
async function jumpToMessage(id,force=false){if(operationBusy)return;const known=$('thread').querySelector('[data-message="'+Number(id)+'"]');if(mode==='messages'&&known&&!force){known.scrollIntoView({block:'center'});known.classList.add('highlight');setTimeout(()=>known.classList.remove('highlight'),2200);return;}const chosen=++epoch;mode='messages';query='';contextMode=true;contextFocus=id;autoHistoryArmed=false;tabs();notice('Cargando mensaje original…');const result=await api('context?account='+account.id+'&peer='+encodeURIComponent(chat.handle)+'&message='+id);if(chosen!==epoch)return;messages.clear();for(const m of result.items)messages.set(m.id,{...m,signature:JSON.stringify(m)});before=result.next;renderMessages();$('older').hidden=!before;$('return-latest').hidden=false;const node=$('thread').querySelector('[data-message="'+Number(id)+'"]');if(node){node.scrollIntoView({block:'center'});node.classList.add('highlight');setTimeout(()=>node.classList.remove('highlight'),2200);}notice('');}
$('return-latest').onclick=async()=>{epoch++;contextMode=false;autoHistoryArmed=false;messages.clear();before=null;$('return-latest').hidden=true;await loadMessages();};
async function loadFolders(){const chosen=epoch;folder=null;folders=[];$('folder-select').replaceChildren(new Option('Todas las carpetas',''));try{const result=await api('folders?account='+account.id);if(chosen!==epoch)return;folders=result.items;for(const f of folders)$('folder-select').append(new Option(f.title,String(f.id)));}catch(e){if(chosen===epoch)notice(e.message);}}
function folderMatches(c){if(!folder)return true;if(folder.exclude.includes(c.id))return false;if(folder.include.includes(c.id))return true;if(folder.exclude_read&&!c.unread||folder.exclude_archived&&c.archived||folder.exclude_muted&&c.muted)return false;return c.type==='group'?folder.groups:c.type==='channel'?folder.broadcasts:c.bot?folder.bots:c.contact?folder.contacts:folder.non_contacts;}
$('folder-select').onchange=()=>{folder=folders.find(f=>String(f.id)===$('folder-select').value)||null;renderChats();};
async function loadTopics(append=false){const chosen=epoch;const data=await api('topics?account='+account.id+'&peer='+encodeURIComponent(chat.handle)+(append&&topicNext?'&cursor='+encodeURIComponent(topicNext):''));if(chosen!==epoch)return;if(!append)$('topic-select').replaceChildren(new Option('Todos los temas','0'));for(const t of data.items)$('topic-select').append(new Option(t.title+(t.closed?' · cerrado':''),String(t.id)));topicNext=data.next;$('more-topics').hidden=!topicNext;$('topic-bar').hidden=false;}
$('more-topics').onclick=()=>loadTopics(true).catch(e=>notice(e.message));
$('topic-select').onchange=async()=>{epoch++;topic=Number($('topic-select').value);contextMode=false;autoHistoryArmed=false;messages.clear();before=null;await loadMessages();};
$('global-search').onclick=()=>{const box=management('Buscar en todos los chats'),field=input(box,'Buscar mensajes'),results=el('div');let next=null,needle='',busy=false;const more=el('button','Más resultados');more.hidden=true;const run=async append=>{if(busy)return;busy=true;try{if(!append){needle=field.value.trim();next=null;results.replaceChildren();}const data=await api('global-search?account='+account.id+'&q='+encodeURIComponent(needle)+(append&&next?'&cursor='+encodeURIComponent(next):''));for(const hit of data.items){const button=el('button');button.className='search-hit';button.append(el('strong',hit.chat.name),el('span',hit.message.text||labels[hit.message.media?.type]||'Mensaje'),el('small',date(hit.message.date)+' '+time(hit.message.date)));button.onclick=async()=>{try{$('management').close();await openChat(hit.chat);await jumpToMessage(hit.message.id);}catch(e){notice(e.message);}};results.append(button);}next=data.next;more.hidden=!next;if(!data.items.length&&!append)results.append(el('p','Sin resultados disponibles.'));}catch(e){notice(e.message);}finally{busy=false;}};actionButton(box,'Buscar',()=>run(false));box.append(results,more);more.onclick=()=>run(true);field.onkeydown=e=>{if(e.key==='Enter')run(false);};};
function reactionDialog(m){const box=management('Reaccionar al mensaje'),grid=el('div');grid.className='emoji-grid';for(const emoji of ['👍','❤️','🔥','🥰','👏','😁','🤔','🤯','😢','🎉','🤩','💯','👎','😱','🙏'])option(grid,emoji,async()=>{await change('reaction',{message:m.id,emoji});$('management').close();await refreshAfterChange();});box.append(grid);actionButton(box,'Quitar mi reacción',async()=>{await change('reaction',{message:m.id,emoji:''});$('management').close();await refreshAfterChange();});}
$('emoji-picker').onclick=()=>{const box=management('Emojis'),grid=el('div');grid.className='emoji-grid';for(const emoji of ['😀','😃','😄','😁','😊','🥰','😍','😘','😎','🤔','😭','😂','😅','🙌','👍','👏','🙏','❤️','💙','💚','🔥','✨','🎉','💯','✅','👋','🤝','📷','🎬','🇨🇺'])option(grid,emoji,()=>{const field=$('compose-text'),start=field.selectionStart,end=field.selectionEnd;field.value=field.value.slice(0,start)+emoji+field.value.slice(end);sendRequest=null;autoSize();$('management').close();field.focus();});box.append(grid);};
async function mediaLibrary(kind){const box=management(kind==='stickers'?'Stickers recientes':'GIF guardados');box.append(el('p','Cargando biblioteca de esta cuenta…'));const chosen=epoch,data=await api('library?account='+account.id+'&kind='+kind);if(chosen!==epoch||!$('management').open)return;box.replaceChildren();const grid=el('div');grid.className='library-grid';for(const doc of data.items){const button=el('button');button.setAttribute('aria-label','Enviar '+(doc.label||'archivo'));lazyImage(button,base+'/api/library-thumb?account='+account.id+'&document='+encodeURIComponent(doc.handle),doc.label||'Archivo');button.append(el('span',doc.label));button.onclick=async()=>{try{if(!confirm('¿Enviar este '+(kind==='stickers'?'sticker':'GIF')+' a '+chat.name+' con '+account.name+'?'))return;await change('saved-media',{document:doc.handle});$('management').close();await refreshAfterChange();}catch(e){notice(e.message);}};grid.append(button);}box.append(grid);if(!data.items.length)box.append(el('p',kind==='stickers'?'No hay stickers recientes en esta cuenta.':'No hay GIF guardados en esta cuenta.'));}
$('sticker-picker').onclick=()=>mediaLibrary('stickers').catch(e=>notice(e.message));$('gif-picker').onclick=()=>mediaLibrary('gifs').catch(e=>notice(e.message));
$('poll-create').onclick=()=>{const box=management('Crear encuesta'),question=input(box,'Pregunta'),answers=input(box,'Respuestas (una por línea)','','textarea');const label=el('label'),multiple=el('input');multiple.type='checkbox';label.append(multiple,document.createTextNode('Permitir varias respuestas'));box.append(label);actionButton(box,'Enviar encuesta',async()=>{if(!confirm('¿Enviar esta encuesta a '+chat.name+' con '+account.name+'?'))return;await change('poll',{question:question.value,answers:answers.value.split('\n').map(x=>x.trim()).filter(Boolean),multiple:multiple.checked});$('management').close();await refreshAfterChange();});};
$('schedule-compose').onclick=()=>{const box=management('Programar envío'),dateField=input(box,'Fecha y hora (hora de tu teléfono)');dateField.type='datetime-local';if(scheduleDraft){const d=new Date(scheduleDraft);dateField.value=new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);}actionButton(box,'Usar esta fecha',()=>{const d=new Date(dateField.value);if(!Number.isFinite(d.getTime())||d.getTime()<=Date.now())throw Error('Selecciona una fecha futura.');scheduleDraft=d.toISOString();sendRequest=null;$('schedule-compose').textContent='◷ '+d.toLocaleString('es');$('management').close();});actionButton(box,'Quitar programación',()=>{scheduleDraft=null;sendRequest=null;$('schedule-compose').textContent='◷ Programar';$('management').close();});actionButton(box,'Ver mensajes programados',()=>scheduledDialog());};
async function scheduledDialog(){const box=management('Mensajes programados');box.append(el('p','Consultando Telegram…'));const data=await api('scheduled?account='+account.id+'&peer='+encodeURIComponent(chat.handle));box.replaceChildren();for(const m of data.items){const row=el('div');row.className='scheduled-item';row.append(el('strong',new Date(m.date*1000).toLocaleString('es')),el('p',m.text||labels[m.media?.type]||'Mensaje'));option(row,'Enviar ahora',async()=>{if(!confirm('¿Enviar ahora este mensaje con '+account.name+'?'))return;await change('scheduled-send',{message:m.id});await scheduledDialog();await refreshAfterChange();});option(row,'Cancelar envío',async()=>{if(!confirm('¿Eliminar este mensaje programado?'))return;await change('scheduled-delete',{message:m.id});await scheduledDialog();},true);box.append(row);}if(!data.items.length)box.append(el('p','No hay mensajes programados en este chat.'));}

let liveSource=null,liveSerial=0,liveTimer=null,liveDirty=false,liveIds=new Set(),liveDeletes=new Set(),liveResync=false,typingTimer=null;
function liveState(text){$('live-state').textContent=text;$('conversation-live-state').textContent=text;}
function stopLive(){liveSerial++;if(liveSource)liveSource.close();liveSource=null;clearTimeout(liveTimer);liveTimer=null;liveDirty=false;liveIds.clear();liveDeletes.clear();liveResync=false;}
function scheduleLiveRefresh(){if(!liveTimer)liveTimer=setTimeout(()=>{liveTimer=null;flushLive().catch(e=>notice(e.message));},70);}
async function applyLiveChanges(ids){if(!chat||!ids.length)return;const chosen=epoch,handle=chat.handle;const r=await api('changes?account='+account.id+'&peer='+encodeURIComponent(handle)+'&ids='+ids.join(','));if(chosen!==epoch||chat?.handle!==handle)return;const anchor=captureAnchor();let changed=false;for(const id of r.deleted)changed=removeUnavailableMessage(id)||changed;for(const m of r.items){if(!messages.has(m.id))continue;if(mode==='gallery'&&!mediaParts(m).some(visualMedia)){changed=removeUnavailableMessage(m.id)||changed;continue;}const signature=JSON.stringify(m);if(messages.get(m.id).signature!==signature){panelThumbInvalidate(messages.get(m.id),m);messages.set(m.id,{...m,signature});changed=true;}}if(changed){renderMessages();restoreAnchor(anchor);}}
async function flushLive(){if(!account||document.hidden)return;if(operationBusy||polling||listPolling||touchScrolling||Date.now()<scrollIdleAt){liveTimer=setTimeout(()=>{liveTimer=null;flushLive().catch(e=>notice(e.message));},200);return;}const changed=[...liveIds].filter(id=>messages.has(id)).slice(0,100),deleted=[...liveDeletes],refresh=liveDirty,resync=liveResync;liveDirty=false;liveResync=false;for(const id of changed)liveIds.delete(id);liveDeletes.clear();if(chat){if(deleted.length){const anchor=captureAnchor();let modified=false;for(const id of deleted)modified=removeUnavailableMessage(id)||modified;if(modified){renderMessages();restoreAnchor(anchor);}}if(resync)for(const id of messages.keys())if(!changed.includes(id))changed.push(id);
 const chosen=epoch;
 for(let i=0;i<changed.length&&chosen===epoch;i+=100)await applyLiveChanges(changed.slice(i,i+100));
 if(chosen!==epoch)return;if(refresh&&!contextMode)await loadMessages(false,true);else if(mode==='gallery'&&(deleted.length||changed.length))loadGalleryCount();}else if(refresh){listPolling=true;try{await loadChats(false,true);}finally{listPolling=false;}}if(liveIds.size||liveDirty||liveDeletes.size||liveResync)scheduleLiveRefresh();}
function startLive(){stopLive();if(!account||document.hidden)return;const serial=liveSerial;if(!window.EventSource){liveState('Este navegador no admite actualizaciones en vivo.');return;}const stream=new EventSource(base+'/api/events?account='+account.id+(chat?'&peer='+encodeURIComponent(chat.handle):''));liveSource=stream;liveState('Conectando actualizaciones…');stream.onerror=()=>{if(liveSource!==stream)return;liveState('Reconectando actualizaciones…');if(stream.readyState===EventSource.CLOSED)setTimeout(async()=>{if(liveSource!==stream)return;try{await api('me');if(liveSource===stream)startLive();}catch{}},1500);};stream.onmessage=event=>{if(liveSource!==stream||serial!==liveSerial)return;let data;try{data=JSON.parse(event.data);}catch{return;}if(data.kind==='reconnect'){stopLive();setTimeout(startLive,1200);return;}if(data.kind==='state'){liveState(data.state==='live'?'● En tiempo real':data.state==='busy'?'Actualizaciones en pausa durante la transferencia':'Reconectando actualizaciones…');return;}if(data.kind==='revoked'){stopLive();locked('El acceso a esta cuenta fue revocado.');return;}if(data.kind==='typing'){if(chat){clearTimeout(typingTimer);$('chat-subtitle').textContent=data.active?'Escribiendo…':account.name;if(data.active)typingTimer=setTimeout(()=>{if(chat)$('chat-subtitle').textContent=account.name;},6000);}return;}if(data.kind==='status'){if(chat&&data.status)$('chat-subtitle').textContent=data.status+' · '+account.name;return;}if(data.kind==='read'){const anchor=captureAnchor();let changed=false;for(const m of messages.values())if(m.out&&m.id<=data.max&&m.delivery!=='read'){m.delivery='read';m.signature=JSON.stringify({...m,signature:undefined});changed=true;}if(changed){renderMessages();restoreAnchor(anchor);}return;}if(data.kind==='delete'){for(const id of data.ids||[])liveDeletes.add(id);}else if(data.kind==='edit'||data.kind==='reaction'){for(const id of data.ids||[])liveIds.add(id);}else{liveDirty=true;if(data.kind==='resync')liveResync=true;}scheduleLiveRefresh();};}
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopLive();else{startLive();if(chat&&messages.size){liveResync=true;scheduleLiveRefresh();}}});window.addEventListener('pagehide',stopLive);

const premiumNodes=new Set(),premiumCache=new Map();let premiumBytes=0,lottieReady=null,premiumActive=0,premiumQueue=[];
function loadLottie(){if(window.lottie)return Promise.resolve(window.lottie);if(!lottieReady)lottieReady=new Promise((resolve,reject)=>{const script=el('script');script.src=base+'/assets/lottie-light.js';script.onload=()=>{window.lottie.setQuality('medium');resolve(window.lottie);};script.onerror=()=>{lottieReady=null;script.remove();reject(Error('No se pudo cargar el reproductor de emojis.'));};document.head.append(script);});return lottieReady;}
function disposePremium(){for(const node of premiumNodes){premiumObserver.unobserve(node);if(node.player)node.player.destroy();}premiumNodes.clear();premiumQueue=premiumQueue.filter(n=>n.isConnected);}
function premiumSpan(documentId,alt,messageId){const span=el('span',alt);span.className='premium-emoji';span.setAttribute('role','img');span.setAttribute('aria-label',alt||'Emoji premium');span.dataset.document=String(documentId);span.dataset.url=base+'/api/emoji?account='+account.id+'&peer='+encodeURIComponent(chat.handle)+'&message='+messageId+'&document='+documentId;span.premiumEpoch=epoch;premiumNodes.add(span);premiumObserver.observe(span);return span;}
async function premiumAsset(node){const key=node.dataset.document;if(premiumCache.has(key))return premiumCache.get(key).value;const r=await network(node.dataset.url,{cache:'no-store'});if(!r.ok)throw Error('Emoji no disponible.');const mime=r.headers.get('Content-Type')||'';let value,size;if(mime.includes('application/json')){const data=await r.json();if(data.format!=='lottie')throw Error('Animación no válida.');value={format:'lottie',animation:data.animation};size=JSON.stringify(data).length*2;}else{const blob=await r.blob();value={format:'image',url:URL.createObjectURL(blob)};size=blob.size;}premiumCache.set(key,{value,size});premiumBytes+=size;while((premiumCache.size>128||premiumBytes>12*1024*1024)&&premiumCache.size>1){const [key,old]=premiumCache.entries().next().value;premiumCache.delete(key);premiumBytes-=old.size;if(old.value.url)URL.revokeObjectURL(old.value.url);}return value;}
async function pumpPremium(){if(premiumActive>=2||!premiumQueue.length||document.hidden)return;const node=premiumQueue.shift();if(!node.isConnected){pumpPremium();return;}premiumActive++;try{const asset=await premiumAsset(node);if(!node.isConnected)return;if(asset.format==='lottie'){const lottie=await loadLottie();if(!node.isConnected)return;node.replaceChildren();node.player=lottie.loadAnimation({container:node,renderer:'svg',loop:true,autoplay:node.inViewport&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches,animationData:structuredClone(asset.animation),rendererSettings:{progressiveLoad:true,hideOnTransparent:true}});}else{const img=el('img');img.alt=node.getAttribute('aria-label');img.src=asset.url;img.draggable=false;node.replaceChildren(img);}}catch{node.title='El emoji no está disponible; se muestra su alternativa.';}finally{node.premiumLoading=false;premiumActive--;pumpPremium();}}
const premiumObserver=new IntersectionObserver(entries=>{for(const item of entries){const node=item.target;node.inViewport=item.isIntersecting;if(node.player){if(item.isIntersecting&&!document.hidden&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches)node.player.play();else node.player.pause();}else if(item.isIntersecting&&!node.premiumLoading&&!node.querySelector('img,svg')){node.premiumLoading=true;premiumQueue.push(node);pumpPremium();}}},{rootMargin:'30px'});
function activatePremium(){if(document.hidden)return;const box=$('thread').getBoundingClientRect();for(const node of premiumNodes){const rect=node.getBoundingClientRect();if(rect.bottom<box.top||rect.top>box.bottom||!rect.width)continue;node.inViewport=true;if(!node.player&&!node.premiumLoading&&!node.querySelector('img,svg')){node.premiumLoading=true;premiumQueue.push(node);}}pumpPremium();}
$('thread').addEventListener('scroll',activatePremium,{passive:true});
document.addEventListener('visibilitychange',()=>{for(const node of premiumNodes)if(node.player){if(document.hidden)node.player.pause();else if(node.inViewport&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches)node.player.play();}if(!document.hidden)pumpPremium();});

$('compose-text').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('composer').requestSubmit();}});
const overviewAccounts=new Map(),accountCards=new Map();
let accountGroups=new Map(),accountTab='active',statusQueue=[],statusBusy=false,overviewRun=0,overviewSearching=false,overviewPending=[];
const accountStates={active:'Activa',disconnected:'Desactivada',revoked:'Sesión revocada',expired:'Sesión vencida',invalid:'Sin sesión válida',unknown:'Pendiente de comprobar'};
function accountLinkState(a){
 if(a.linked===false)return 'disconnected';
 const {state,reason}=a.status||{};
 if(state==='active')return 'active';
 if(['revoked','expired','invalid'].includes(state)&&['SESSION_REVOKED','SESSION_EXPIRED','AuthKeyUnregisteredError','AuthKeyInvalidError','AuthKeyDuplicatedError','UserDeactivatedError','UserDeactivatedBanError','Sin sesión guardada','La identidad no coincide con la cuenta'].includes(reason))return 'disconnected';
 return 'unknown';
}
function reviewUnavailable(a){return a.review_state==='not_authorized';}
function applyAccountCheck(a,status){
 if(panelAdmin&&status.review_state==='not_authorized'){
  a.review_state=status.review_state;a.review_reason=status.review_reason;
  a.statusPermissionDenied=true;return;
 }
 if(!status.state)return;
 delete a.review_state;delete a.review_reason;a.statusPermissionDenied=false;
 if(panelAdmin||status.state!=='unknown'||!a.status?.checked||status.reason==='La sesión cambió; vuelve a comprobar')a.status=status;
}
function statusGroup(a,state){
 if(!panelAdmin)return state==='active'?'active':'inactive';
 const linkState=accountLinkState(a);
 return linkState==='unknown'?'pending':linkState==='active'?'active':'inactive';
}
function buildAccountGroups(){
 if(panelAdmin&&!$('account-tab-pending')){
  const tab=el('button','Pendientes '),count=el('span','0');
  tab.type='button';tab.id='account-tab-pending';count.id='account-count-pending';count.className='account-tab-count';
  tab.append(count);tab.onclick=()=>setAccountTab('pending');$('account-tab-inactive').after(tab);
 }
accountGroups.clear();$('accounts').replaceChildren();for(const [key,title] of [['active','Cuentas activas'],['inactive','Cuentas desactivadas'],...(panelAdmin?[['pending','Cuentas pendientes']]:[])]){const section=el('section'),heading=el('h2',title),list=el('div');section.className='account-group';section.append(heading,list);$('accounts').append(section);accountGroups.set(key,{section,heading,list,title});}updateAccountGroups();}
function updateAccountGroups(){
 const selected=panelReviewer?'active':accountTab,partial=accountsNext?'+':'';
 for(const [key,group] of accountGroups){
  const count=group.list.children.length;
  group.section.hidden=key!==selected;
  group.heading.textContent=group.title+(panelReviewer?'':' · '+count);
  const button=$('account-tab-'+key);
  button.dataset.selected=String(key===selected);
  button.setAttribute('aria-pressed',String(key===selected));
  $('account-count-'+key).textContent=String(count)+partial;
 }
 $('account-tab-inactive').hidden=panelReviewer;
 const note=$('account-tab-note'),parts=[];
 if(accountsNext)parts.push('Contadores parciales (+): puedes cargar más cuentas.');
 note.textContent=parts.join(' ');
 note.hidden=!parts.length;
}
function setAccountTab(value){
 if(value!=='active'&&value!=='inactive'&&!(panelAdmin&&value==='pending'))return;
 if(panelReviewer&&value==='inactive')return;
 accountTab=value;updateAccountGroups();queueResume();schedulePendingChecks();
}
$('account-tab-active').onclick=()=>setAccountTab('active');
$('account-tab-inactive').onclick=()=>setAccountTab('inactive');
function updateAccountCard(a){const card=accountCards.get(a.id);if(!card)return;card.title.textContent=a.name;updateAccountMessageLink(card.message,a);card.addContact.disabled=!contactPhone(a);card.addContact.title=card.addContact.disabled?'No hay teléfono disponible':'Añadir este teléfono a Contactos';card.detail.replaceChildren(el('span','Telegram ID: '+a.id),el('span','Username: '+(a.username?'@'+a.username:'No disponible')),el('span','Teléfono: '+(a.phone||'No disponible')),el('span','País del teléfono: '+(a.country||'No disponible')));const state=a.status?.state||'unknown';card.wrapper.hidden=panelReviewer&&state!=='active';const displayState=panelAdmin?accountLinkState(a):state;card.status.textContent=panelAdmin&&displayState==='unknown'&&a.linked===true&&reviewUnavailable(a)?'Vinculada · sin verificar':accountStates[displayState]||accountStates.unknown;card.status.dataset.state=displayState;card.row.disabled=a.linked===false;card.check.hidden=a.linked===false||(panelAdmin&&reviewUnavailable(a));card.status.title=a.status?.reason||'';card.checked.textContent=(a.status?.checked?'Última comprobación: '+new Date(a.status.checked*1000).toLocaleString('es'):(a.status?.reason||'Sin verificar'))+(panelAdmin&&a.linked!==false&&reviewUnavailable(a)?' · '+(a.review_reason||'Revisión no autorizada'):'');if(typeof updateAccountFavoriteStar==='function')updateAccountFavoriteStar(a);const group=accountGroups.get(statusGroup(a,state));if(card.wrapper.parentElement!==group.list)group.list.append(card.wrapper);updateAccountGroups();}
async function verifyAccount(a){const card=accountCards.get(a.id);if(!card)return;if(card.check.disabled||a.linked===false||(panelAdmin&&reviewUnavailable(a)))return;card.check.disabled=true;card.check.textContent='Comprobando…';try{const status=await api('account-status?account='+a.id);const floodWait=/Telegram pide esperar (\d+) segundos/.exec(status.reason||'');if(floodWait)a.nextPendingCheck=Math.max(a.nextPendingCheck||0,Date.now()+Number(floodWait[1])*1000);applyAccountCheck(a,status);updateAccountCard(a);queueAccountCache();}catch(e){if(panelAdmin&&(e.status===401||e.status===403)){a.statusPermissionDenied=true;a.review_state='not_authorized';a.review_reason='No fue posible autorizar la comprobación';}else if(!a.status?.checked)a.status={state:'unknown',reason:'No se pudo completar la comprobación',checked:0};updateAccountCard(a);queueAccountCache();}finally{card.check.disabled=false;card.check.textContent='Comprobar sesión';}}
async function pumpStatuses(){if(statusBusy||overviewSearching||operationBusy||!statusQueue.length||$('workspace').dataset.view!=='accounts')return;statusBusy=true;const a=statusQueue.shift();try{await verifyAccount(a);}finally{statusBusy=false;a.statusQueued=false;pumpStatuses();}}
let pendingCheckTimer;
function schedulePendingChecks(){
 if(!panelAdmin||accountTab!=='pending'||pendingCheckTimer)return;
 pendingCheckTimer=setTimeout(()=>{
  pendingCheckTimer=null;
  if(accountTab!=='pending'||$('workspace').dataset.view!=='accounts')return;
  for(const a of overviewAccounts.values()){
   if(accountLinkState(a)!=='unknown'||a.statusQueued||a.linked===false||a.statusPermissionDenied||reviewUnavailable(a))continue;
   if((a.pendingAttempts||0)>=3||Date.now()<(a.nextPendingCheck||0))continue;
   a.pendingAttempts=(a.pendingAttempts||0)+1;
   a.nextPendingCheck=Date.now()+60000*a.pendingAttempts;
   queueStatus(a);
  }
  schedulePendingChecks();
 },15000);
}
function queueStatus(a){if(a.linked===false||(panelAdmin&&(accountLinkState(a)==='disconnected'||a.statusPermissionDenied||reviewUnavailable(a))))return;if(!a.statusQueued&&(!a.status?.checked||Date.now()/1000-a.status.checked>300)){a.statusQueued=true;statusQueue.push(a);pumpStatuses();}}
// Solo presentación y exportación local: no modifica cuentas ni llama a Telegram.
function contactPhone(a){
 const value=String(a?.phone||'').replace(/[^0-9+]/g,'');
 return /^\+?\d{6,15}$/.test(value)?value:'';
}
function createAccountMessageLink(name){
 const link=el('a','Mensaje');
 link.className='account-message-link';
 link.setAttribute('aria-label','Abrir chat de Telegram con '+name);
 link.onclick=event=>{
  const webApp=window.Telegram?.WebApp;
  if(link.hasAttribute('href')&&webApp?.initData&&typeof webApp.openTelegramLink==='function'){
   webApp.openTelegramLink(link.href);
   event.preventDefault();
  }
 };
 return link;
}
function updateAccountMessageLink(link,a){
 const username=String(a?.username||'').trim().replace(/^@/,'');
 const phone=contactPhone(a).replace(/^\+/,'');
 if(/^[A-Za-z][A-Za-z0-9_]*$/.test(username)){
  link.href='https://t.me/'+username;
 }else if(phone){
  link.href='https://t.me/+'+phone;
 }else{
  link.removeAttribute('href');
 }
 const available=link.hasAttribute('href');
 link.setAttribute('aria-disabled',String(!available));
 link.title=available?'Abrir chat privado en Telegram':'Esta cuenta no tiene @usuario ni teléfono disponible';
}
function contactVCard(a){
 const phone=contactPhone(a);
 if(!phone)throw Error('Esta cuenta no tiene un número de teléfono disponible.');
 const escape=value=>String(value??'').replace(/\\/g,'\\\\')
   .replace(/\r\n|\n|\r/g,'\\n').replace(/;/g,'\\;').replace(/,/g,'\\,');
 const name=String(a.name||'Cuenta Telegram').trim()||'Cuenta Telegram';
 const username=String(a.username||'').trim().replace(/^@/,'');
 const note='Telegram ID: '+a.id+(username?'\nTelegram: @'+username:'');
 return ['BEGIN:VCARD','VERSION:3.0','N:;'+escape(name)+';;;',
   'FN:'+escape(name),'TEL;TYPE=CELL:'+phone,'NOTE:'+escape(note),
   'END:VCARD',''].join('\r\n');
}
async function addPhoneContact(a){
 if(!contactPhone(a))throw Error('Esta cuenta no tiene un teléfono disponible.');
 // Safari/iOS reconoce un .vcf servido con MIME text/vcard y disposition
 // inline. No abrir el menú Compartir, que no ofrece agregar a Contactos.
 // El enlace conserva la cookie del panel y se atiende exclusivamente mediante
 // SELECT de los metadatos cifrados de esa cuenta; no se abre sesión Telethon.
 const link=document.createElement('a');
 link.href=base+'/api/contact.vcf?account='+encodeURIComponent(a.id);
 link.type='text/vcard';
 document.body.append(link);
 link.click();
 link.remove();
}
function createAccountCard(a,skipProfile=false){const wrapper=el('div'),b=el('button'),av=avatar(a.name),body=el('div'),title=el('strong',a.name),detail=el('small'),status=el('span'),checked=el('small'),check=el('button','Comprobar sesión'),favorite=el('button','☆'),addContact=el('button','ADD');wrapper.className='account-card';b.className='account';status.className='account-status';checked.className='account-checked';check.className='account-check';favorite.type='button';favorite.className='account-favorite-star';favorite.onclick=()=>toggleAccountFavorite(a,favorite);addContact.type='button';addContact.className='account-contact-add';addContact.setAttribute('aria-label','Añadir a contactos del teléfono: '+a.name);addContact.onclick=e=>{e.preventDefault();e.stopPropagation();addPhoneContact(a).catch(error=>notice(error.message));};const message=createAccountMessageLink(a.name);body.append(title,detail,status);b.append(av,body);wrapper.append(b,favorite,addContact,message,checked,check);check.onclick=()=>verifyAccount(a);b.onclick=()=>selectAccount(a).catch(e=>notice(e.message));b.profileTask={epoch,account:a,row:b,avatar:av,title,detail};if(!skipProfile&&a.linked!==false&&!(panelAdmin&&reviewUnavailable(a)))profileObserver.observe(b);accountCards.set(a.id,{wrapper,row:b,title,detail,status,checked,check,avatar:av,favorite,addContact,message});updateAccountCard(a);}

// Short-lived, administrator-only display snapshot. Never store Telegram sessions,
// tokens, access links, media or credentials. Always authenticate before restoring.
const ACCOUNT_LIST_TTL=12*60*60*1000,ACCOUNT_STATUS_TTL=5*60*1000,ACCOUNT_LIST_LIMIT=1200;
let accountListKey='',accountListReady=false,accountListTimer=null,loadedAccountPages=0;
function forgetAccounts(){accountListReady=false;clearTimeout(accountListTimer);try{if(accountListKey)localStorage.removeItem(accountListKey);}catch{}}
function saveAccounts(){
 if(!panelAdmin||!accountListReady||!accountListKey)return;
 try{
  const items=[...overviewAccounts.values()].slice(0,ACCOUNT_LIST_LIMIT).map(a=>({
   id:String(a.id),name:a.name,username:a.username||'',phone:a.phone||'',
   country:a.country||'',country_code:a.country_code||'',generation:a.generation,linked:a.linked,
   review_state:a.review_state,review_reason:a.review_reason,
   status:a.status?{state:a.status.state,reason:a.status.reason,checked:a.status.checked}:null
  }));
  localStorage.setItem(accountListKey,JSON.stringify({version:1,saved:Date.now(),pages:loadedAccountPages,next:accountsNext,items}));
 }catch{ /* No storage available: fetching from the server still works. */ }
}
function queueAccountCache(){if(!accountListReady||!panelAdmin)return;clearTimeout(accountListTimer);accountListTimer=setTimeout(saveAccounts,350);}
function restoreCachedAccounts(){
 if(!panelAdmin||!accountListKey)return 0;
 try{
  const saved=JSON.parse(localStorage.getItem(accountListKey));
  if(saved?.version!==1||!Array.isArray(saved.items)||saved.items.length>ACCOUNT_LIST_LIMIT||
     !Number.isFinite(saved.saved)||saved.saved>Date.now()||Date.now()-saved.saved>ACCOUNT_LIST_TTL)return 0;
  profileObserver.disconnect();profileQueue=[];statusQueue=[];overviewAccounts.clear();accountCards.clear();buildAccountGroups();
  for(const row of saved.items){
   if(!/^[1-9][0-9]{0,18}$/.test(String(row?.id)))continue;
   const a={...row,id:String(row.id)};
   const checked=Number(a.status?.checked)||0;
   if(!checked||checked>Date.now()/1000||(accountLinkState(a)!=='disconnected'&&Date.now()-checked*1000>ACCOUNT_STATUS_TTL))
    a.status={state:'unknown',reason:'Estado pendiente de comprobar',checked:0};
   overviewAccounts.set(a.id,a);createAccountCard(a,true);
  }
  accountsNext=typeof saved.next==='string'?saved.next:null;
  $('more-accounts').hidden=!accountsNext;
  updateAccountGroups();
  if(overviewAccounts.size)$('accounts-progress').textContent='Cuentas guardadas; actualizando información…';
  return Math.min(25,Math.max(0,Number(saved.pages)||0));
 }catch{return 0;}
}
function accountMetadataMatches(a,mode,query){
 const folded=value=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es').trim();
 const term=folded(query);
 if(!term)return false;
 if(mode==='name')return folded(a.name).includes(term);
 if(mode==='id'){const digits=term.replace(/\D/g,'');return !!digits&&String(a.id||'').includes(digits);}
 if(mode==='username'){const username=term.replace(/^@/,'');return !!username&&folded(a.username).replace(/^@/,'').includes(username);}
 if(mode==='phone'){const digits=term.replace(/\D/g,'');return !!digits&&String(a.phone||'').replace(/\D/g,'').includes(digits);}
 if(mode==='country')return folded(a.country).includes(term)||folded(a.country_code).includes(term);
 return false;
}
function cancelOverviewSearch(){overviewRun++;overviewSearching=false;$('cancel-account-search').hidden=true;}
$('check-accounts').onclick=()=>{for(const a of overviewAccounts.values()){a.statusQueued=false;queueStatus(a);}pumpStatuses();};
$('cancel-account-search').onclick=()=>{cancelOverviewSearch();$('accounts-progress').textContent='Búsqueda detenida. Los resultados son parciales.';$('continue-account-search').hidden=!overviewPending.length;pumpStatuses();};
function accountSearchHit(a,hit){const button=el('button');button.className='account-search-hit';const kind=hit.chat.saved?'Mensajes guardados':({private:'Chat privado',group:'Grupo',channel:'Canal'}[hit.chat.type]||'Conversación');button.append(el('strong',a.name+' · '+a.id),el('span',kind+' · '+hit.chat.name));if(hit.message)button.append(el('span',hit.message.text||labels[hit.message.media?.type]||'Mensaje'),el('small',date(hit.message.date)+' '+time(hit.message.date)));else button.append(el('small','Coincidencia en el nombre'));button.onclick=async()=>{cancelOverviewSearch();try{await selectAccount(a);await openChat(hit.chat);if(hit.message)await jumpToMessage(hit.message.id,true);}catch(e){notice(e.message);}};$('accounts-results').append(button);}
let overviewNeedle='',overviewSeen=new Set(),overviewSkipped=0,overviewComplete=0,overviewTotal=0,overviewResults=[],overviewFailures=[],overviewDisplayed=0,overviewMode='phrases';
const OVERVIEW_RESULT_PAGE=80;
const ENTITY_SEARCH_MODES=new Set(['channels','channel_id','groups','group_id','bots']);
function isEntitySearchMode(mode){return ENTITY_SEARCH_MODES.has(mode);}
function entityIdMatches(id,needle){
 const value=String(id||'').trim(),requested=String(needle||'').replace(/\s/g,'');
 if(!/^-?\d+$/.test(requested))return false;
 if(value===requested)return true;
 // Telegram peers can be shown as -100<id> or -<id>. Also allow the
 // unmarked numeric ID, but never a partial number or a different peer type.
 if(!requested.startsWith('-'))return (value.startsWith('-100')&&value.slice(4)===requested)||
  (value.startsWith('-')&&value.slice(1)===requested);
 return false;
}
function entitySearchMatches(chat,mode,needle){
 if(!chat||!isEntitySearchMode(mode))return false;
 if(mode==='bots'){if(chat.type!=='private'||chat.bot!==true)return false;}
 else if(mode.startsWith('channel')){if(chat.type!=='channel')return false;}
 else if(chat.type!=='group')return false;
 if(mode==='channel_id'||mode==='group_id')return entityIdMatches(chat.id,needle);
 const folded=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es').trim();
 const term=folded(needle),username=term.replace(/^@/,'');
 // Empty text means list every authorized channel, group or bot in that category.
 return !term||folded(chat.name).includes(term)||
  (!!username&&folded(chat.username).replace(/^@/,'').includes(username));
}
function activeSearchAccounts(accounts){return [...accounts].filter(a=>a.status?.state==='active');}
function searchProgress(current=''){
 const progress=$('accounts-progress');
 progress.textContent=overviewComplete+'/'+overviewTotal+' cuentas activas revisadas · '+overviewResults.length+' resultados'+(overviewSkipped?' · '+overviewSkipped+' con error':'')+(current?' · Revisando '+current:'');
}
function appendOverviewResults(){
 const box=$('accounts-results'),previous=box.querySelector('[data-result-more]');
 if(previous)previous.remove();
 const to=Math.min(overviewResults.length,overviewDisplayed+OVERVIEW_RESULT_PAGE);
 while(overviewDisplayed<to){
  const hit=overviewResults[overviewDisplayed++];
  if(overviewMode==='phrases')accountSearchHit(hit.account,hit.hit);
  else if(isEntitySearchMode(overviewMode))entitySearchHit(hit.account,hit.hit);
  else metadataSearchHit(hit.account);
 }
 if(overviewDisplayed<overviewResults.length){
  const button=el('button','Mostrar más resultados · '+overviewDisplayed+'/'+overviewResults.length);
  button.className='more';button.dataset.resultMore='1';button.onclick=appendOverviewResults;box.append(button);
 }
}
function finishOverviewResults(){
 const box=$('accounts-results');box.replaceChildren();box.hidden=false;overviewDisplayed=0;
 if(!overviewResults.length){box.append(el('p','No se encontraron coincidencias en las cuentas revisadas.'));return;}
 appendOverviewResults();
}
async function loadActiveSearchScope(run){
 $('accounts-progress').textContent='Preparando las cuentas activas para una búsqueda completa…';
 while(accountsNext&&run===overviewRun){
  if(document.hidden)break;
  await loadAccounts(true);
 }
 if(run!==overviewRun)return null;
 if(accountsNext)return null;
 return activeSearchAccounts(overviewAccounts.values());
}
async function runAccountSearch(continuing=false){
 const needle=$('accounts-query').value.trim();
 if(!needle)return;
 if(operationBusy)return notice('Espera a que termine la operación.');
 cancelOverviewSearch();
 const run=overviewRun;
 overviewSearching=true;statusQueue=[];stopLive();
 $('cancel-account-search').hidden=false;$('continue-account-search').hidden=true;
 $('accounts-results').hidden=false;
 try{
  if(!continuing||needle!==overviewNeedle||overviewMode!=='phrases'){
   overviewNeedle=needle;overviewMode='phrases';overviewSeen.clear();
   overviewResults=[];overviewFailures=[];overviewPending=[];overviewSkipped=0;overviewComplete=0;overviewTotal=0;
   $('accounts-results').replaceChildren();
   const active=await loadActiveSearchScope(run);
   if(run!==overviewRun)return;
   if(!active){
    $('accounts-progress').textContent='Búsqueda pausada mientras se completa la lista de cuentas. Vuelve a pulsar Buscar.';
    return;
   }
   overviewTotal=active.length;
   overviewPending=active.map(a=>({account:a,cursor:'',cursors:new Set()}));
  }else if(!overviewPending.length&&overviewFailures.length){
   overviewPending=overviewFailures.splice(0).map(v=>({account:v.account,cursor:v.cursor,cursors:new Set()}));
   overviewSkipped=0;
  }
  searchProgress();
  // Exhaust each active account before advancing the numerator; never silently
  // stop after a global page budget or a maximum number of search hits.
  while(overviewPending.length&&run===overviewRun){
   if(document.hidden)break;
   const work=overviewPending[0],a=work.account;
   searchProgress(a.name);
   try{
    const result=await api('accounts-search?account='+a.id+'&q='+encodeURIComponent(overviewNeedle)+(work.cursor?'&cursor='+encodeURIComponent(work.cursor):''));
    if(run!==overviewRun)return;
    if(!Array.isArray(result.items))throw Error('Respuesta de búsqueda inválida.');
    for(const hit of result.items){
     const key=a.id+':'+hit.chat?.id+':'+(hit.message?.id??'title');
     if(overviewSeen.has(key)||!hit.chat?.id)continue;
     overviewSeen.add(key);overviewResults.push({account:a,hit});
    }
    if(result.next){
     if(typeof result.next!=='string'||work.cursors.has(result.next)||result.next===work.cursor)
      throw Error('Telegram repitió la página de búsqueda; no se puede confirmar el final.');
     work.cursors.add(result.next);work.cursor=result.next;
    }else{
     overviewPending.shift();overviewComplete++;
    }
   }catch(e){
    if(run!==overviewRun)return;
    overviewPending.shift();overviewFailures.push({account:a,cursor:work.cursor,error:e.message});
    overviewSkipped=overviewFailures.length;
   }
   searchProgress();
   // The panel shares a per-actor API quota with normal navigation. Scan at
   // a conservative rate so the search does not flood the service or Telegram.
   if(overviewPending.length)await new Promise(resolve=>setTimeout(resolve,400));
  }
  if(run!==overviewRun)return;
  finishOverviewResults();
  if(overviewPending.length){
   $('accounts-progress').textContent='Búsqueda pausada · '+overviewComplete+'/'+overviewTotal+' cuentas activas terminadas. '+overviewResults.length+' resultados parciales.';
  }else if(overviewFailures.length){
   $('accounts-progress').textContent='Búsqueda incompleta · '+overviewComplete+'/'+overviewTotal+' cuentas activas terminadas · '+overviewFailures.length+' sin revisar por errores · '+overviewResults.length+' resultados comprobados. Pulsa Seguir buscando para reintentar.';
   for(const issue of overviewFailures){
    const warning=el('p',issue.account.name+' · Sin revisar por error: '+issue.error);
    warning.className='account-search-warning';$('accounts-results').append(warning);
   }
  }else{
   $('accounts-progress').textContent='Búsqueda terminada · '+overviewComplete+'/'+overviewTotal+' cuentas activas revisadas · '+overviewResults.length+' resultados encontrados por Telegram.';
  }
 }catch(e){
  if(run===overviewRun)$('accounts-progress').textContent='Búsqueda incompleta · '+overviewComplete+'/'+overviewTotal+' cuentas activas revisadas: '+e.message;
 }finally{
  if(run===overviewRun){
   overviewSearching=false;$('cancel-account-search').hidden=true;
   $('continue-account-search').hidden=!overviewPending.length&&!overviewFailures.length;
   pumpStatuses();
  }
 }
}
function entitySearchHit(a,hit){
 const chat=hit.chat,kind=chat.bot?'Bot':chat.type==='channel'?'Canal':'Grupo';
 const button=el('button');button.className='account-search-hit';
 button.append(el('strong',chat.name||kind));
 button.append(el('span',kind+' · ID: '+chat.id));
 if(chat.username)button.append(el('small','@'+chat.username.replace(/^@/,'')));
 button.append(el('small','Cuenta activa: '+a.name+' · '+a.id));
 button.onclick=async()=>{
  cancelOverviewSearch();
  try{await selectAccount(a);await openChat(chat);}
  catch(e){notice(e.message);}
 };
 $('accounts-results').append(button);
}
async function runAccountEntitySearch(continuing=false){
 const mode=$('accounts-search-mode').value,needle=$('accounts-query').value.trim();
 if(!isEntitySearchMode(mode))return;
 if((mode==='channel_id'||mode==='group_id')&&!/^-?\d+$/.test(needle)){
  $('accounts-progress').textContent='Introduce el ID completo del canal o grupo.';
  return;
 }
 if(operationBusy)return notice('Espera a que termine la operación.');
 cancelOverviewSearch();
 const run=overviewRun;
 overviewSearching=true;statusQueue=[];stopLive();
 $('cancel-account-search').hidden=false;$('continue-account-search').hidden=true;
 $('accounts-results').hidden=false;
 try{
  if(!continuing||mode!==overviewMode||needle!==overviewNeedle){
   overviewNeedle=needle;overviewMode=mode;overviewSeen.clear();
   overviewResults=[];overviewFailures=[];overviewPending=[];overviewSkipped=0;overviewComplete=0;overviewTotal=0;
   $('accounts-results').replaceChildren();
   const active=await loadActiveSearchScope(run);
   if(run!==overviewRun)return;
   if(!active){
    $('accounts-progress').textContent='Búsqueda pausada: aún faltan cuentas por cargar. Pulsa Buscar para reintentar.';
    return;
   }
   overviewTotal=active.length;
   overviewPending=active.map(a=>({account:a,cursor:'',cursors:new Set()}));
  }else if(!overviewPending.length&&overviewFailures.length){
   overviewPending=overviewFailures.splice(0).map(v=>({account:v.account,cursor:v.cursor,cursors:new Set()}));
   overviewSkipped=0;
  }
  searchProgress();
  while(overviewPending.length&&run===overviewRun){
   if(document.hidden)break;
   const work=overviewPending[0],a=work.account;
   searchProgress(a.name);
   try{
    const result=await api('chats?account='+a.id+(work.cursor?'&cursor='+encodeURIComponent(work.cursor):''));
    if(run!==overviewRun)return;
    if(!Array.isArray(result.items))throw Error('Respuesta de conversaciones inválida.');
    if(a.generation!==undefined&&result.generation!==undefined&&a.generation!==result.generation)
     throw Error('La sesión cambió durante la búsqueda.');
    for(const chat of result.items){
     if(!entitySearchMatches(chat,mode,needle))continue;
     const key=a.id+':'+chat.id;
     if(overviewSeen.has(key))continue;
     overviewSeen.add(key);overviewResults.push({account:a,hit:{chat}});
    }
    if(result.next){
     if(typeof result.next!=='string'||result.next===work.cursor||work.cursors.has(result.next))
      throw Error('Telegram repitió una página de chats; no se puede confirmar el final.');
     work.cursors.add(result.next);work.cursor=result.next;
    }else{overviewPending.shift();overviewComplete++;}
   }catch(e){
    if(run!==overviewRun)return;
    overviewPending.shift();overviewFailures.push({account:a,cursor:work.cursor,error:e.message});
    overviewSkipped=overviewFailures.length;
   }
   searchProgress();
   // Use the existing read-only chats endpoint at a conservative rate.
   if(overviewPending.length)await new Promise(resolve=>setTimeout(resolve,400));
  }
  if(run!==overviewRun)return;
  finishOverviewResults();
  if(overviewPending.length)
   $('accounts-progress').textContent='Búsqueda pausada · '+overviewComplete+'/'+overviewTotal+' cuentas activas terminadas · '+overviewResults.length+' resultados parciales.';
  else if(overviewFailures.length){
   $('accounts-progress').textContent='Búsqueda incompleta · '+overviewComplete+'/'+overviewTotal+' cuentas activas terminadas · '+overviewFailures.length+' con error · '+overviewResults.length+' coincidencias. Pulsa Seguir buscando para reintentar.';
   for(const issue of overviewFailures){
    const warning=el('p',issue.account.name+' · No se pudo revisar: '+issue.error);
    warning.className='account-search-warning';$('accounts-results').append(warning);
   }
  }else $('accounts-progress').textContent='Búsqueda terminada · '+overviewComplete+'/'+overviewTotal+' cuentas activas revisadas · '+overviewResults.length+' '+(mode==='bots'?'bots':mode.startsWith('channel')?'canales':'grupos')+' encontrados.';
 }catch(e){
  if(run===overviewRun)$('accounts-progress').textContent='Búsqueda incompleta · '+overviewComplete+'/'+overviewTotal+' cuentas revisadas: '+e.message;
 }finally{
  if(run===overviewRun){
   overviewSearching=false;$('cancel-account-search').hidden=true;
   $('continue-account-search').hidden=!overviewPending.length&&!overviewFailures.length;
   pumpStatuses();
  }
 }
}
function metadataSearchHit(a){
 const button=el('button');button.className='account-search-hit';
 button.append(el('strong',a.name+' · '+a.id));
 button.append(el('span','@username: '+(a.username?'@'+a.username.replace(/^@/,''):'No disponible')));
 button.append(el('span','Teléfono: '+(a.phone||'No disponible')));
 button.append(el('span','País: '+(a.country||'No disponible')));
 button.append(el('small','Estado: '+(panelAdmin?accountStates[accountLinkState(a)]:(accountStates[a.status?.state]||accountStates.unknown))));
 button.onclick=()=>selectAccount(a).catch(e=>notice(e.message));
 $('accounts-results').append(button);
}
async function runAccountMetadataSearch(continuing=false){
 const needle=$('accounts-query').value.trim(),mode=$('accounts-search-mode').value;
 if(!needle)return;
 if(operationBusy)return notice('Espera a que termine la operación.');
 cancelOverviewSearch();
 const run=overviewRun;overviewSearching=true;statusQueue=[];
 $('cancel-account-search').hidden=false;
 $('continue-account-search').hidden=true;
 $('accounts-results').hidden=false;
 try{
  if(!continuing||mode!==overviewMode||needle!==overviewNeedle){
   overviewNeedle=needle;overviewMode=mode;overviewSeen.clear();
   overviewResults=[];overviewPending=[];overviewFailures=[];overviewSkipped=0;overviewComplete=0;overviewTotal=0;
   $('accounts-results').replaceChildren();
   const active=await loadActiveSearchScope(run);
   if(run!==overviewRun)return;
   if(!active){
    $('accounts-progress').textContent='Búsqueda pausada mientras se completa la lista de cuentas. Vuelve a pulsar Buscar.';
    return;
   }
   overviewTotal=active.length;
   overviewPending=active.map(a=>({account:a}));
  }
  searchProgress();
  while(overviewPending.length&&run===overviewRun){
   if(document.hidden)break;
   const a=overviewPending.shift().account;
   if(accountMetadataMatches(a,mode,needle))overviewResults.push({account:a});
   overviewComplete++;
   searchProgress(a.name);
   // Give iOS a chance to paint each increment without opening Telegram sessions.
   await new Promise(resolve=>setTimeout(resolve,0));
  }
  if(run!==overviewRun)return;
  finishOverviewResults();
  if(overviewPending.length)$('accounts-progress').textContent='Búsqueda pausada · '+overviewComplete+'/'+overviewTotal+' cuentas activas revisadas · '+overviewResults.length+' coincidencias parciales.';
  else $('accounts-progress').textContent='Búsqueda terminada · '+overviewComplete+'/'+overviewTotal+' cuentas activas revisadas · '+overviewResults.length+' coincidencias.';
 }catch(e){
  if(run===overviewRun)$('accounts-progress').textContent='Búsqueda incompleta · '+overviewComplete+'/'+overviewTotal+': '+e.message;
 }finally{
  if(run===overviewRun){
   overviewSearching=false;$('cancel-account-search').hidden=true;
   $('continue-account-search').hidden=!overviewPending.length;pumpStatuses();
  }
 }
}
function resetAccountSearch(){
 cancelOverviewSearch();overviewPending=[];
 $('accounts-results').replaceChildren();$('accounts-results').hidden=true;
 $('continue-account-search').hidden=true;
 $('accounts-progress').textContent='Selecciona una cuenta vinculada';
}
$('accounts-search-mode').onchange=()=>{
 const fields={phrases:'Buscar frases',channels:'Nombre o @usuario (opcional)',channel_id:'Canal ID completo',groups:'Nombre o @usuario (opcional)',group_id:'Group ID completo',bots:'Nombre o @usuario (opcional)',name:'Nombre de Telegram',id:'Telegram ID',username:'@username',phone:'Número de teléfono',country:'País'};
 const current=$('accounts-search-mode').value,field=$('accounts-query');
 field.value='';field.placeholder=fields[current]||fields.phrases;
 field.setAttribute('aria-label','Buscar por '+(fields[current]||'frases'));
 field.inputMode=['id','channel_id','group_id'].includes(current)?'numeric':current==='phone'?'tel':'search';
 resetAccountSearch();
};
$('accounts-query').oninput=()=>{if(overviewSearching||!$('accounts-query').value.trim())resetAccountSearch();};
$('accounts-search-form').onsubmit=e=>{
 e.preventDefault();
 const mode=$('accounts-search-mode').value;
 if(mode==='phrases')runAccountSearch(false);
 else if(isEntitySearchMode(mode))runAccountEntitySearch(false);
 else runAccountMetadataSearch();
};
$('continue-account-search').onclick=()=>{if(overviewMode==='phrases')runAccountSearch(true);else if(isEntitySearchMode(overviewMode))runAccountEntitySearch(true);else runAccountMetadataSearch(true);};


// Search execution lives on the authenticated web server, not in this browser.
// iOS may suspend JavaScript in the background; the encrypted database checkpoint
// and server job continue independently. This view only polls and renders results.
let persistentJob=null,persistentCursor=0,persistentFetching=false,persistentSeen=new Set(),
    persistentDisplayed=0,persistentMore=null,persistentPollBusy=false;
let searchEnabled=false,nameSearchGeneration=0,nameSearchTimer=null,nameSearchNext=null,
    nameSearchQuery='',nameSearchLoading=false;

function clearAccountSearchView(clearInput=true){
 nameSearchGeneration++;clearTimeout(nameSearchTimer);nameSearchTimer=null;
 nameSearchQuery='';nameSearchNext=null;nameSearchLoading=false;
 searchEnabled=false;persistentJob=null;persistentCursor=0;persistentDisplayed=0;
 persistentSeen.clear();persistentMore=null;
 if(clearInput)$('accounts-query').value='';
 $('accounts-results').replaceChildren();$('accounts-results').hidden=true;
 $('cancel-account-search').hidden=true;$('continue-account-search').hidden=true;
 $('accounts-progress').textContent='Selecciona una cuenta vinculada';
}
async function clearAccountSearch(){
 clearAccountSearchView();
 try{await api('search-job-clear',{});}
 catch(e){notice('No se pudo limpiar la búsqueda anterior: '+e.message);}
}
function nameSearchHit(a){
 const button=el('button');button.className='account-search-hit';
 button.append(el('strong',a.name),el('small','Telegram ID: '+a.id));
 if(a.username)button.append(el('small','@'+a.username.replace(/^@/,'')));
 button.onclick=()=>selectAccount(a).catch(e=>notice(e.message));
 $('accounts-results').append(button);
}
async function runFastNameSearch(append=false){
 if($('accounts-search-mode').value!=='name')return;
 const needle=$('accounts-query').value.trim();
 if(!needle){clearAccountSearchView(false);return;}
 if(append&&(!nameSearchNext||nameSearchLoading))return;
 clearTimeout(nameSearchTimer);nameSearchTimer=null;
 const generation=++nameSearchGeneration;
 const after=append?nameSearchNext:0;
 nameSearchQuery=needle;
 if(!append){
  $('accounts-results').replaceChildren();$('accounts-results').hidden=false;
  nameSearchNext=null;
 }
 nameSearchLoading=true;
 $('accounts-progress').textContent='Buscando nombres de cuentas vinculadas…';
 $('cancel-account-search').hidden=true;$('continue-account-search').hidden=true;
 try{
  // This endpoint consults only saved encrypted profile metadata. Bypass the
  // shared Telegram-traffic request queue to keep typing responsive on iOS.
  const url=base+'/api/account-name-search?q='+encodeURIComponent(needle)+'&after='+after;
  const response=await fetch(url,{cache:'no-store',credentials:'same-origin'});
  const data=await response.json();
  if(!response.ok)throw Error(data.error||'No se pudo buscar por nombre.');
  if(generation!==nameSearchGeneration||$('accounts-search-mode').value!=='name'
    ||$('accounts-query').value.trim()!==needle)return;
  for(const account of data.items||[])nameSearchHit(account);
  nameSearchNext=data.next;
  const total=Number(data.total||0);
  $('accounts-progress').textContent=total
    ?total+' cuenta'+(total===1?'':'s')+' cuyo nombre comienza con «'+needle+'».'
    :'No se encontraron cuentas que empiecen con «'+needle+'».';
  $('continue-account-search').textContent='Mostrar más nombres';
  $('continue-account-search').hidden=!nameSearchNext;
  if(!total)$('accounts-results').append(el('p','No hay coincidencias de nombres.'));
 }catch(e){
  if(generation===nameSearchGeneration)notice(e.message);
 }finally{
  if(generation===nameSearchGeneration)nameSearchLoading=false;
 }
}
function scheduleFastNameSearch(){
 ++nameSearchGeneration;clearTimeout(nameSearchTimer);
 if(!$('accounts-query').value.trim()){clearAccountSearchView(false);return;}
 nameSearchTimer=setTimeout(()=>runFastNameSearch(false),190);
}

function serverSearchState(state){return ['queued','running','waiting'].includes(state);}
async function pausePersistentSearchForChats(){
 // A background search should not keep borrowing Telegram sessions while
 // the administrator is reading a conversation.
 try{
  const job=(await api('search-job-status')).job;
  if(!job||!serverSearchState(job.state))return;
  const result=await api('search-job-control',{id:job.id,action:'pause'});
  if(persistentJob?.id===job.id)persistentJob=result.job;
 }catch(e){notice('No se pudo pausar la búsqueda: '+e.message);}
}
function serverSearchNote(job){
 const count=job.completed+'/'+job.total+' cuentas activas revisadas · '+job.found+' resultados'+(job.cached?' · '+job.cached+' revisadas desde índice local':'');
 if(job.state==='complete')return 'Búsqueda terminada · '+count;
 if(job.state==='incomplete')return 'Búsqueda incompleta · '+count+' · '+job.failures+' cuentas con error. Puedes reintentar.';
 if(job.state==='paused')return 'Búsqueda pausada · '+count;
 if(job.state==='cancelled')return 'Búsqueda detenida · '+count;
 if(job.state==='expired')return 'Búsqueda detenida automáticamente tras una hora para liberar las cuentas. Inicia otra búsqueda.';
 if(job.state==='waiting')return 'Esperando a Telegram; la búsqueda seguirá automáticamente · '+count;
 if(job.state==='queued')return 'Búsqueda guardada en el servidor · '+count;
 return 'Búsqueda en segundo plano · '+count+(job.current?' · '+job.current:'');
}
function renderServerJob(job){
 if(!job){
  persistentJob=null;return;
 }
 if(persistentJob?.id!==job.id){
  persistentCursor=0;persistentDisplayed=0;persistentSeen.clear();persistentMore=null;
  $('accounts-results').replaceChildren();$('accounts-results').hidden=false;
  // The last saved query is history, not the browser's current search field.
  // Never reinsert a previous name (such as Realme) into the input.
 }
 persistentJob=job;
 $('accounts-progress').textContent=serverSearchNote(job);
 const running=serverSearchState(job.state);
 $('cancel-account-search').hidden=!running;
 $('cancel-account-search').textContent='Detener búsqueda';
 $('continue-account-search').hidden=!(job.state==='paused'||job.state==='incomplete');
 $('continue-account-search').textContent=job.state==='incomplete'?'Reintentar pendientes':'Reanudar búsqueda';
 if(job.state==='complete'&&!job.found&&!persistentDisplayed&&!$('accounts-results').children.length){
  $('accounts-results').append(el('p','Búsqueda terminada sin coincidencias.'));
 }
}
function renderServerHit(job,row){
 const a=row.account,hit=row.hit;
 if(!a?.id||persistentSeen.has(a.id+':'+(hit?.chat?.id||'meta')+':'+(hit?.message?.id||'title')))return;
 persistentSeen.add(a.id+':'+(hit?.chat?.id||'meta')+':'+(hit?.message?.id||'title'));
 if(job.mode==='phrases'&&hit?.chat)accountSearchHit(a,hit);
 else if(isEntitySearchMode(job.mode)&&hit?.chat)entitySearchHit(a,hit);
 else if(!hit)metadataSearchHit(a);
 persistentDisplayed++;
}
async function loadPersistentResults(){
 const job=persistentJob;
 if(!job||persistentFetching)return;
 persistentFetching=true;
 try{
  const r=await api('search-job-results?id='+encodeURIComponent(job.id)+'&after='+persistentCursor);
  if(persistentJob?.id!==job.id)return;
  const box=$('accounts-results'),more=box.querySelector('[data-server-more]');
  if(more)more.remove();
  for(const row of r.items||[])renderServerHit(job,row);
  persistentCursor=r.cursor||persistentCursor;
  persistentMore=r.next;
  if(r.next){
   const button=el('button','Mostrar más resultados');
   button.className='more';button.dataset.serverMore='1';
   button.onclick=()=>loadPersistentResults().catch(e=>notice(e.message));
   box.append(button);
  }
 }finally{persistentFetching=false;}
}
async function refreshPersistentSearch(){
 if(!searchEnabled||persistentPollBusy||document.hidden||$('workspace').hidden
   ||$('accounts-search-mode').value==='name')return;
 persistentPollBusy=true;
 try{
  const response=await api('search-job-status');
  const job=response.job;
  if(!job){persistentJob=null;return;}
  const changed=persistentJob?.id!==job.id;
  renderServerJob(job);
  if(changed||(!persistentMore&&job.found>persistentDisplayed)||
     (['complete','paused','incomplete'].includes(job.state)&&!persistentDisplayed&&job.found))
   await loadPersistentResults();
 }finally{persistentPollBusy=false;}
}
async function startPersistentSearch(){
 const searchMode=$('accounts-search-mode').value,needle=$('accounts-query').value.trim();
 if(!needle&&!isEntitySearchMode(searchMode))return;
 if(searchMode==='name')return runFastNameSearch(false);
 searchEnabled=true;
 try{
  const data=await api('search-job-start',{mode:searchMode,query:needle});
  if(!searchEnabled)return;
  renderServerJob(data.job);
  await refreshPersistentSearch();
 }catch(e){notice(e.message);}
}
async function controlPersistentSearch(action){
 if(!persistentJob)return;
 try{
  const result=await api('search-job-control',{id:persistentJob.id,action});
  renderServerJob(result.job);
  if(result.job?.state==='complete'||result.job?.state==='paused'||result.job?.state==='cancelled')
   await loadPersistentResults();
 }catch(e){notice(e.message);}
}
// Override only the account-overview search controls. Keep the chat's own
// per-conversation search and every other account panel feature unchanged.
$('accounts-search-form').onsubmit=e=>{e.preventDefault();startPersistentSearch();};
$('cancel-account-search').onclick=()=>controlPersistentSearch('cancel');
$('continue-account-search').onclick=()=>$('accounts-search-mode').value==='name'
 ?runFastNameSearch(true):controlPersistentSearch('resume');
$('clear-account-search').onclick=clearAccountSearch;
// Keep ordinary phrase/channel search unchanged; only the name option receives
// instant, prefix-only lookup with no per-account Telegram session checks.
const previousSearchModeChange=$('accounts-search-mode').onchange;
$('accounts-search-mode').onchange=()=>{
 previousSearchModeChange?.();
 const hadJob=searchEnabled||!!persistentJob;
 clearAccountSearchView(false);
 if(hadJob)api('search-job-clear',{}).catch(e=>notice(e.message));
 if($('accounts-search-mode').value==='name')scheduleFastNameSearch();
};
$('accounts-query').oninput=()=>{
 if($('accounts-search-mode').value==='name'){
  if(searchEnabled||persistentJob){
   searchEnabled=false;persistentJob=null;
   api('search-job-clear',{}).catch(e=>notice(e.message));
  }
  scheduleFastNameSearch();
 }else if(overviewSearching||!$('accounts-query').value.trim())resetAccountSearch();
};
document.addEventListener('visibilitychange',()=>{
 if(!document.hidden)refreshPersistentSearch().catch(e=>notice(e.message));
});
window.addEventListener('pageshow',event=>{
 if(event.persisted)clearAccountSearch().catch(e=>notice(e.message));
 else refreshPersistentSearch().catch(e=>notice(e.message));
});
setInterval(()=>{
 if(!document.hidden&&$('workspace').dataset.view==='accounts')
  refreshPersistentSearch().catch(()=>{});
},3000);

// Panel-only continuity. No credentials, drafts, protected content or Telegram sessions are stored.
let resumeKey='',resumeReady=false,resumeRestoring=false,resumeTimer=null;
const RESUME_TTL=7*86400000,RESUME_LIMIT=100;
function forgetResume(){resumeReady=false;clearTimeout(resumeTimer);try{if(resumeKey)localStorage.removeItem(resumeKey);}catch{}}
function readResume(){try{const value=JSON.parse(localStorage.getItem(resumeKey));if(value?.version!==1||!Number.isFinite(value.saved)||Date.now()-value.saved>RESUME_TTL||value.saved>Date.now()+60000)return null;return value;}catch{return null;}}
function snapshotResume(){
 const currentView=$('workspace').dataset.view;
 const anchor=currentView==='conversation'?captureAnchor():null;
 const ordered=[...messages.values()].sort((a,b)=>mode==='gallery'?b.id-a.id:a.id-b.id);
 const at=Math.max(0,ordered.findIndex(m=>String(m.id)===anchor?.id)),start=Math.max(0,at-30),selected=ordered.slice(start,start+RESUME_LIMIT);
 // Never store protected message bodies or media; they must be fetched again.
 const items=selected.filter(m=>!m.protected&&!m.expires_at&&!Array.isArray(m.paid_media)).map(({signature,...m})=>m);
 return {version:1,saved:Date.now(),view:currentView,accountTab,account:account?{id:account.id,generation:account.generation}:null,
  chat:currentView==='conversation'&&chat?{id:chat.id,handle:chat.handle,name:chat.name,type:chat.type,forum:chat.forum}:null,
  mode,query,filter,chatQuery:$('chat-search').value,topic,contextMode,contextFocus,anchor,
  purchaseOpen:!!$('management').open&&$('management-title').textContent.startsWith('⭐ Comprados'),
  purchaseSource:activePurchaseSource,purchaseScroll:$('management').scrollTop,
  scroll:$('thread').scrollTop,chatsScroll:document.querySelector('.chat-list').scrollTop,accountsScroll:document.querySelector('.accounts').scrollTop,
  items,before:(mode==='gallery'?start+RESUME_LIMIT<ordered.length:start>0)?Math.min(...selected.map(m=>m.id)):before};
}
function saveResume(){if(!resumeReady||resumeRestoring||!resumeKey||$('workspace').hidden)return;try{const value=JSON.stringify(snapshotResume());if(value.length<=1500000)localStorage.setItem(resumeKey,value);}catch{ /* Storage disabled/full: the panel continues normally. */ }}
function queueResume(){if(!resumeReady||resumeRestoring)return;clearTimeout(resumeTimer);resumeTimer=setTimeout(saveResume,300);}
function restorePosition(saved){const chosen=epoch;requestAnimationFrame(()=>requestAnimationFrame(()=>{if(chosen!==epoch)return;if(!restoreAnchor(saved.anchor))$('thread').scrollTop=Number(saved.scroll)||0;previousScrollTop=$('thread').scrollTop;}));}
async function restoreConversation(saved){
 const chosen=epoch;
 // Validate live account/source authorization before displaying any saved conversation.
 await api('permissions?account='+account.id+'&peer='+encodeURIComponent(chat.handle));
 if(chosen!==epoch||$('workspace').hidden)return;
 mode=saved.mode==='gallery'?'gallery':'messages';query=typeof saved.query==='string'?saved.query:'';topic=Number(saved.topic)||0;
 contextMode=!!saved.contextMode;contextFocus=Number(saved.contextFocus)||null;
 $('message-query').value=query;$('message-search').hidden=!query;$('return-latest').hidden=!contextMode;
 tabs();messages.clear();for(const m of (Array.isArray(saved.items)?saved.items:[]).slice(0,RESUME_LIMIT))if(Number.isSafeInteger(m.id)&&!m.protected)messages.set(m.id,{...m,signature:JSON.stringify(m)});
 before=saved.before||null;
 // Revalidate saved messages before displaying any persistent thumbnail.
 const ids=[...messages.keys()];if(ids.length)await applyLiveChanges(ids);
 if(chosen!==epoch||$('workspace').hidden)return;
 renderMessages();$('older').hidden=!before;restorePosition(saved);
 if(contextMode&&contextFocus&&!messages.size)await jumpToMessage(contextFocus,true);
 else if(!contextMode)await loadMessages(false,true);
 if(mode==='gallery')loadGalleryCount();
 restorePosition(saved);
}
async function resumePanel(){
 const saved=readResume();if(!saved)return;resumeRestoring=true;
 try{
  setAccountTab(saved.accountTab||'active');
  if(saved.view==='accounts'||!saved.account){document.querySelector('.accounts').scrollTop=Number(saved.accountsScroll)||0;return;}
  while(!overviewAccounts.has(saved.account.id)&&accountsNext)await loadAccounts(true);
  const a=overviewAccounts.get(saved.account.id);if(!a)return;
  await selectAccount(a);
  filter=['all','private','group','channel','owner','admin','saved'].includes(saved.filter)?saved.filter:'all';
  $('chat-search').value=typeof saved.chatQuery==='string'?saved.chatQuery:'';
  document.querySelectorAll('[data-filter]').forEach(b=>b.classList.toggle('active',b.dataset.filter===filter));renderChats();
  document.querySelector('.chat-list').scrollTop=Number(saved.chatsScroll)||0;
  if(saved.view==='conversation'&&saved.chat){
   // Old handles/content are discarded when the linked account generation changes.
   if(a.generation!==saved.account.generation){forgetResume();return;}
   await openChat(rows.find(c=>c.id===saved.chat.id)||saved.chat,saved);
  }
  if(saved.purchaseOpen&&String(account.id)===String(saved.account.id)){
   await openPurchases(saved.purchaseSource??null);
   requestAnimationFrame(()=>{$('management').scrollTop=Number(saved.purchaseScroll)||0;});
  }
 }catch(e){if(!$('workspace').hidden){chat=null;messages.clear();$('thread').replaceChildren();view(account?'chats':'accounts');notice('No se pudo recuperar la vista anterior: '+e.message);}}
 finally{resumeRestoring=false;}
}
for(const node of [$('thread'),document.querySelector('.chat-list'),document.querySelector('.accounts')])node.addEventListener('scroll',queueResume,{passive:true});
document.addEventListener('click',queueResume);document.addEventListener('change',queueResume);
document.addEventListener('visibilitychange',()=>{if(document.hidden)saveResume();});
window.addEventListener('pagehide',saveResume);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)pumpThumbs();});
// Safari may restore the page from its back/forward cache without visibilitychange.
window.addEventListener('pageshow',event=>{if(event.persisted){startLive();if(chat&&!modal&&!contextMode)loadMessages(false,true);}});


// Purchased media stays inside this account's read-only folder.
let activePurchaseSource=null;
$('purchases').onclick=()=>openPurchases().catch(e=>notice(e.message));
async function openPurchases(initialSource=null){
 if(!account||operationBusy)return;
 panelNavSave();
 const selected=account,root=el('section'),box=management('⭐ Comprados · '+account.name);
 panelNavPush('purchases',{source:initialSource});
 box.append(root);let next=null,busy=false,selectedSource=initialSource,overviewScroll=0;
 activePurchaseSource=selectedSource;
 const purchases=new Map(),groups=new Map(),status=el('p','Consultando compras…'),list=el('div'),more=el('button','Cargar más compras');
 more.hidden=true;root.append(status,list,more);
 const current=()=>account===selected&&root.isConnected&&$('management').open;
 const url=(op,item,index)=>base+'/api/'+op+'?account='+selected.id+'&peer='+encodeURIComponent(item.chat.handle)+'&purchase='+encodeURIComponent(item.token)+'&index='+index;
 const stopMedia=()=>{for(const video of list.querySelectorAll('video')){video.pause();video.removeAttribute('src');video.load();}};
 const render=()=>{
  stopMedia();list.replaceChildren();
  if(selectedSource!==null&&!groups.has(selectedSource)){
   const real=[...groups.keys()].find(k=>String(k)===String(selectedSource));
   if(real===undefined){selectedSource=null;activePurchaseSource=null;}
   else selectedSource=real;
  }
  if(selectedSource===null){
   for(const [source,group] of groups){const button=el('button');button.className='search-hit';button.append(el('strong',group.chat.name),el('span',(group.chat.bot?'Bot':{private:'Chat privado',group:'Grupo',channel:'Canal'}[group.chat.type])+' · '+group.items.size+' compras cargadas'));button.onclick=()=>{
    overviewScroll=$('management').scrollTop;
    selectedSource=source;activePurchaseSource=source;
    const entry=panelNavEntries.get(panelNavSteps[panelNavIndex]);
    if(entry?.kind==='purchases')entry.source=source;
    render();$('management').scrollTop=0;queueResume();
   };list.append(button);}
  }else{
   const group=groups.get(selectedSource),back=el('button','‹ Volver a Comprados');back.onclick=()=>{
    selectedSource=null;activePurchaseSource=null;
    const entry=panelNavEntries.get(panelNavSteps[panelNavIndex]);
    if(entry?.kind==='purchases')entry.source=null;
    render();$('management').scrollTop=overviewScroll;queueResume();
   };list.append(back,el('h3',group.chat.name));
   for(const id of group.items){const item=purchases.get(id),card=el('article');card.className='purchase-card';card.append(el('strong',item.title),el('p',date(item.date)+' · '+item.media.length+' archivos'));
    if(item.link){const link=el('a','Abrir mensaje original en Telegram');link.href=item.link;link.target='_blank';link.rel='noopener noreferrer';card.append(link);}else card.append(el('small','Este chat no tiene un enlace público al mensaje.'));
    if(item.message){const jump=el('button','Ver mensaje en el panel');jump.onclick=async()=>{
  const entry=panelNavEntries.get(panelNavSteps[panelNavIndex]);
  if(entry?.kind==='purchases'){
   entry.source=selectedSource;entry.snapshot.modalScroll=$('management').scrollTop;
  }
  purchasesLeaving=true;stopMedia();$('management').close();
  try{await openChat(item.chat);await jumpToMessage(item.message);panelNavPush('view');}
  catch(e){notice(e.message);}
 };card.append(jump);}
    for(const media of item.media){const row=el('div'),show=el('button',(media.type==='video'?'▶ Ver video':'🖼 Ver foto')+' '+(media.index+1));row.className='purchase-media';show.onclick=()=>{const node=el(media.type==='video'?'video':'img');node.className='purchase-preview';if(media.type==='video'){node.controls=true;node.playsInline=true;node.preload='metadata';}else node.alt='Foto comprada';node.src=url('purchase-media',item,media.index);node.onerror=()=>notice('No se pudo cargar este archivo. Vuelve a abrir Comprados para actualizarlo.');show.replaceWith(node);};const control=preparedDownloadControl({account:selected.id,peer:item.chat.handle,
  purchase:item.token,index:media.index,pausePreview:stopMedia,
  nativeUrl:media.native_url||null,
  purchaseId:media.type==='video'?String(item.id):null,source:item.chat.id,
  size:Number(media.size)||0,
  directUrl:media.type==='video'&&Number(media.size)>0?
   url('purchase-media',item,media.index)+'&download=1':null},
  (media.name&&/\.(mp4|mov|m4v|webm|jpg|jpeg|png)$/i.test(media.name))?
   media.name:(media.type==='video'?'video.mp4':'foto.jpg'));
  row.append(show,control);card.append(row);}
    list.append(card);
   }
  }
  status.textContent=purchases.size?(next?'Resultados parciales · '+purchases.size+' compras cargadas.':'Consulta completada · '+purchases.size+' compras disponibles.'):(next?'Todavía no hay fotos o videos comprados en esta página. Carga más para continuar.':'No hay fotos o videos comprados disponibles para esta cuenta.');
  more.hidden=!next;
 };
 const load=async()=>{if(busy||!current())return;busy=true;more.disabled=true;status.textContent='Consultando compras…';try{const data=await api('purchases?account='+selected.id+(next?'&cursor='+encodeURIComponent(next):''));if(!current())return;for(const item of data.items){if(purchases.has(item.id))continue;purchases.set(item.id,item);let group=groups.get(item.chat.id);if(!group){group={chat:item.chat,items:new Set()};groups.set(item.chat.id,group);}group.items.add(item.id);}next=data.next;render();}catch(e){if(current()){status.textContent=e.message;more.hidden=false;more.textContent='Reintentar';}}finally{busy=false;more.disabled=false;}};
 more.onclick=load;
 const close=()=>{stopMedia();activePurchaseSource=null;$('management').removeEventListener('close',close);};$('management').addEventListener('close',close);
 await load();
}


// PANEL COMPACT UI v1 — no changes to account sessions, auth, API or download operations.
let panelSeek=null,panelPinch=null,panelZoomUntil=0,panelInfoOpen=false,panelColumns=3,panelUiReady=false;
const panelColumnOptions=[3,5,10];
try{const stored=Number(localStorage.getItem('panel-gallery-columns:'+base));if(panelColumnOptions.includes(stored))panelColumns=stored;}catch{}
function panelCompactSync(){
 if(!panelUiReady)return;
 $('panel-density').hidden=mode!=='gallery';
 if(!chat){panelSetInfo(false);$('panel-history-progress').hidden=true;}
 panelFlowSync();
}
function panelSetInfo(open){
 if(!panelUiReady)return;
 panelInfoOpen=!!open;
 $('panel-chat-details').hidden=!panelInfoOpen;
 $('panel-chat-title').setAttribute('aria-expanded',String(panelInfoOpen));
}
function panelGalleryRender(thread){
 if(panelPinch)panelPinchClean(panelPinch);
 let grid=thread.querySelector('.gallery-grid');
 if(!grid||grid.dataset.panelEpoch!==String(epoch)){
  for(const img of thread.querySelectorAll('img'))imageObserver.unobserve(img);
  grid=el('div');grid.className='gallery-grid';grid.dataset.panelEpoch=String(epoch);
  thread.replaceChildren(grid);
 }
 const old=new Map([...grid.children].map(node=>[node.dataset.panelMediaKey,node]));
 const wanted=[];
 for(const m of [...messages.values()].sort((a,b)=>b.id-a.id)){
  for(const part of mediaParts(m)){
   if(!visualMedia(part))continue;
   const key=mediaKey(part),signature=JSON.stringify([m.signature||m,part.media,part.paid_index,part.protected,part.date]);
   let node=old.get(key);
   if(node&&node.dataset.panelSignature!==signature){
    for(const img of node.querySelectorAll('img'))imageObserver.unobserve(img);
    node.remove();node=null;
   }
   if(!node){
    node=attachment(part);node.dataset.panelMediaKey=key;node.dataset.panelSignature=signature;
    node.title=date(part.date);
   }
   old.delete(key);wanted.push(node);
  }
 }
 for(const node of old.values()){for(const img of node.querySelectorAll('img'))imageObserver.unobserve(img);node.remove();}
 // Existing tiles stay mounted during polling and older-page loads; no thumbnail flicker.
 for(let i=0;i<wanted.length;i++){const at=grid.children[i];if(at!==wanted[i])grid.insertBefore(wanted[i],at||null);}
 const empty=thread.querySelector('.panel-gallery-empty');
 if(wanted.length){if(empty)empty.remove();}
 else if(!empty){const line=el('p',query?'Sin resultados.':'Todavía no hay contenido disponible en esta vista.');line.className='empty panel-gallery-empty';thread.append(line);}
}
function panelSetDensity(value,point){
 if(!panelColumnOptions.includes(value))return;
 const root=$('thread'),box=root.getBoundingClientRect();
 let node=null,offset=0,anchor=null;
 if(point&&mode==='gallery'){
  node=document.elementFromPoint(point.x,point.y)?.closest('.gallery-grid .attachment');
  if(node&&root.contains(node))offset=node.getBoundingClientRect().top-box.top;else node=null;
 }
 if(!node&&mode==='gallery')anchor=captureAnchor();
 panelColumns=value;panelZoomUntil=Date.now()+300;
 root.dataset.panelDensity=String(value);root.style.setProperty('--panel-columns',String(value));
 for(const b of $('panel-density').querySelectorAll('button'))b.setAttribute('aria-pressed',String(Number(b.dataset.columns)===value));
 if(node&&node.isConnected)root.scrollTop+=node.getBoundingClientRect().top-box.top-offset;
 else if(anchor)restoreAnchor(anchor);
 previousScrollTop=root.scrollTop;
 try{localStorage.setItem('panel-gallery-columns:'+base,String(value));}catch{}
}
function panelHistoryStatus(text){const node=$('panel-history-progress');node.textContent=text||'';node.hidden=!text;}
function panelHistoryEdge(oldest){
 const root=$('thread');panelZoomUntil=Date.now()+350;autoHistoryArmed=false;
 root.scrollTop=(mode==='gallery')===oldest?root.scrollHeight:0;
 previousScrollTop=root.scrollTop;
}
async function panelGoStart(){
 if(!chat)return;
 if(panelSeek){panelSeek.cancelled=true;panelHistoryStatus('Pausando al terminar la página actual…');return;}
 if(operationBusy||polling||olderLoading){notice('Hay una consulta en curso. Intenta de nuevo al terminar.');return;}
 if(!before){panelHistoryEdge(true);return;}
 const job={epoch,cancelled:false,pages:0},button=$('panel-history-start');
 panelSeek=job;olderLoading=true;autoHistoryArmed=false;$('older').disabled=true;
 button.textContent='Pausar';button.setAttribute('aria-label','Pausar búsqueda del inicio');
 let result='';
 try{
  while(before&&epoch===job.epoch&&!job.cancelled){
   if(document.hidden||operationBusy){job.cancelled=true;break;}
   const cursor=before;
   panelHistoryStatus('Buscando el inicio · '+job.pages+' páginas cargadas');
   await loadMessages(true);
   if(epoch!==job.epoch||job.cancelled)break;
   if(before===cursor){result='No se pudo avanzar. Pulsa Inicio para reintentar.';break;}
   job.pages++;
   await new Promise(resolve=>requestAnimationFrame(resolve));
  }
  if(epoch===job.epoch){
   if(!before&&!job.cancelled){panelHistoryEdge(true);result='Inicio del historial alcanzado';}
   else if(job.cancelled&&!result)result='Búsqueda pausada. Pulsa Inicio para continuar.';
  }
 }catch(e){if(epoch===job.epoch)result=e.message||'No se pudo cargar el inicio.';}
 finally{
  if(panelSeek===job){panelSeek=null;olderLoading=false;$('older').disabled=false;button.textContent='Inicio';button.setAttribute('aria-label','Ir al inicio del historial');tabs();if(epoch===job.epoch)panelHistoryStatus(result);else panelHistoryStatus('');}
 }
}
async function panelGoEnd(){
 if(!chat)return;
 if(panelSeek)panelSeek.cancelled=true;
 panelHistoryStatus('');
 if(contextMode){await $('return-latest').onclick();return;}
 panelHistoryEdge(false);
}
function panelCompactInit(){
 const header=document.querySelector('.conversation>header'),heading=header?.querySelector('.heading'),title=$('chat-title'),tabsNode=$('message-tabs'),batch=$('batch-toolbar'),root=$('thread');
 if(!header||!heading||!title||!tabsNode||!batch||!root||$('panel-chat-title'))return;
 const details=el('div');details.id='panel-chat-details';details.className='panel-chat-details';details.hidden=true;
 const fullTitle=el('strong',title.textContent);details.append(fullTitle);
 const toggle=el('button');toggle.type='button';toggle.id='panel-chat-title';toggle.className='panel-chat-title';toggle.setAttribute('aria-controls',details.id);toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-label','Mostrar información del chat');
 const caret=el('span','▾');caret.className='panel-chevron';caret.setAttribute('aria-hidden','true');
 heading.insertBefore(toggle,title);toggle.append(title,caret);
 // Move the original nodes, keeping their IDs, values, handlers and visibility permissions.
 for(const id of ['chat-id-row','chat-subtitle','chat-counts']){const node=$(id);if(node)details.append(node);}
 header.insertAdjacentElement('afterend',details);header.classList.add('panel-compact');
 const nav=el('div');nav.className='panel-history-nav';nav.setAttribute('aria-label','Navegar historial');
 const start=el('button','Inicio');start.type='button';start.id='panel-history-start';start.setAttribute('aria-label','Ir al inicio del historial');start.onclick=()=>panelGoStart();
 const end=el('button','Final');end.type='button';end.id='panel-history-end';end.setAttribute('aria-label','Ir al final del historial');end.onclick=()=>panelGoEnd().catch(e=>notice(e.message));
 nav.append(start,end);tabsNode.append(nav);tabsNode.classList.add('panel-compact-tabs');
 const status=el('p');status.id='panel-history-progress';status.className='panel-history-progress';status.hidden=true;status.setAttribute('role','status');tabsNode.insertAdjacentElement('afterend',status);
 const density=el('div');density.id='panel-density';density.className='panel-density';density.hidden=true;density.setAttribute('role','group');density.setAttribute('aria-label','Columnas de la galería');
 for(const value of panelColumnOptions){const b=el('button',String(value));b.type='button';b.dataset.columns=String(value);b.setAttribute('aria-label',value+' columnas');b.onclick=()=>panelSetDensity(value);density.append(b);}
 batch.append(density);
 panelUiReady=true;
 toggle.onclick=()=>panelSetInfo(!panelInfoOpen);
 new MutationObserver(()=>{fullTitle.textContent=title.textContent;toggle.title=title.textContent;panelSetInfo(false);if(!panelSeek)panelHistoryStatus('');}).observe(title,{childList:true,characterData:true,subtree:true});
 panelSetDensity(panelColumns);panelCompactSync();
 panelInstallFlow(root);
}

// PANEL FLOW v2 — continuous pinch adapted from the read-only CUBAVISIÓN reference.
let panelBottomOpen=false,panelFlowFrame=0,panelDateTimer=0,panelContextHold=null,panelContextUntil=0;
function panelFlowSync(){
 if(!panelUiReady)return;
 if(mode!=='gallery'&&panelPinch)panelPinchClean(panelPinch);
 const bar=$('panel-bottom-bar');if(bar)bar.hidden=!chat||$('message-tabs').hidden;
 if(!chat)panelBottomSet(false);
 panelFlowSchedule(false);
}
function panelBottomSet(open){
 const box=$('panel-bottom-details'),button=$('panel-bottom-toggle');
 if(!box||!button)return;
 const anchor=chat?captureAnchor():null,root=$('thread'),atEnd=mode==='messages'&&root.scrollHeight-root.scrollTop-root.clientHeight<45;
 panelBottomOpen=!!open;box.hidden=!panelBottomOpen;button.setAttribute('aria-expanded',String(panelBottomOpen));
 if(atEnd)root.scrollTop=root.scrollHeight;else if(anchor)restoreAnchor(anchor);
 panelFlowSchedule(false);
}
function panelBottomInit(root){
 const composer=$('composer'),tools=$('compose-tools'),footer=document.querySelector('.conversation .viewer-note'),older=$('older');
 if(!composer||!tools||!footer||!older||$('panel-bottom-bar'))return;
 const box=el('div');box.id='panel-bottom-details';box.hidden=true;
 composer.before(box);box.append(older,tools,footer);
 const bar=el('div');bar.id='panel-bottom-bar';bar.className='panel-bottom-bar';bar.hidden=true;
 const button=el('button');button.type='button';button.id='panel-bottom-toggle';button.setAttribute('aria-controls',box.id);button.setAttribute('aria-expanded','false');
 const arrow=el('span','⌃');arrow.className='panel-chevron';arrow.setAttribute('aria-hidden','true');
 button.append(arrow,el('span','Información y herramientas'));button.onclick=()=>panelBottomSet(!panelBottomOpen);
 const live=el('span');live.id='panel-bottom-live';const state=$('conversation-live-state');
 const updateLive=()=>{live.textContent=state.textContent;live.title=state.textContent;};updateLive();new MutationObserver(updateLive).observe(state,{childList:true,characterData:true,subtree:true});
 bar.append(button,live);composer.after(bar);
 const badge=el('span');badge.id='panel-scroll-date';badge.hidden=true;root.after(badge);
 const end=el('button','↓');end.id='panel-scroll-end';end.type='button';end.hidden=true;end.setAttribute('aria-label','Ir a los mensajes más recientes');end.onclick=()=>panelGoEnd().catch(e=>notice(e.message));root.after(end);
 const mediaDate=el('small');mediaDate.id='panel-media-date';mediaDate.hidden=true;$('media-name').after(mediaDate);
 new MutationObserver(()=>panelBottomSet(false)).observe($('chat-title'),{childList:true,characterData:true,subtree:true});
 new MutationObserver(()=>panelFlowSync()).observe($('message-tabs'),{attributes:true,attributeFilter:['hidden']});
 root.addEventListener('scroll',()=>panelFlowSchedule(true),{passive:true});
 window.addEventListener('resize',()=>{if(panelPinch&&Math.abs(panelPinch.grid.clientWidth-panelPinch.width)>1)panelPinchClean(panelPinch);panelFlowSchedule(false);});
 if(typeof ResizeObserver==='function')new ResizeObserver(()=>panelFlowSchedule(false)).observe(root);
 panelFlowSync();
}
function panelMediaDate(m){
 const n=$('panel-media-date');if(!n)return;
 n.hidden=!m?.date;n.textContent=m?.date?new Date(m.date*1000).toLocaleDateString('es',{day:'numeric',month:'short',year:'numeric'}):'';
}
function panelFlowSchedule(showDate=false){
 if(!panelUiReady||!$('panel-bottom-bar'))return;
 if(showDate&&mode==='gallery'&&!panelPinch){clearTimeout(panelDateTimer);panelDateTimer=setTimeout(()=>{const n=$('panel-scroll-date');if(n)n.hidden=true;},900);}
 if(panelFlowFrame)return;
 panelFlowFrame=requestAnimationFrame(()=>{
  panelFlowFrame=0;
  const root=$('thread'),box=root.getBoundingClientRect(),parent=root.closest('.conversation').getBoundingClientRect(),badge=$('panel-scroll-date'),end=$('panel-scroll-end');
  if(!box.height||!chat){badge.hidden=true;end.hidden=true;return;}
  end.hidden=mode!=='messages'||root.scrollHeight-root.scrollTop-root.clientHeight<145;
  end.style.top=Math.max(0,box.bottom-parent.top-45)+'px';
  if(mode!=='gallery'||panelPinch){badge.hidden=true;return;}
  if(!showDate&&badge.hidden)return;
  const grid=root.querySelector('.gallery-grid'),first=grid?.firstElementChild;
  if(!first){badge.hidden=true;return;}
  const r=first.getBoundingClientRect(),g=grid.getBoundingClientRect(),step=r.height+2;
  const index=Math.max(0,Math.min(grid.children.length-1,Math.floor(Math.max(0,box.top-g.top)/Math.max(1,step))*panelColumns));
  const cell=grid.children[index],m=messages.get(Number(cell?.dataset.message));
  if(!m?.date){badge.hidden=true;return;}
  badge.textContent=new Date(m.date*1000).toLocaleDateString('es',{month:'long',year:'numeric'});
  badge.style.top=Math.max(0,box.top-parent.top+8)+'px';badge.hidden=false;
 });
}
function panelPinchSpread(t){return Math.hypot(t[0].clientX-t[1].clientX,t[0].clientY-t[1].clientY);}
function panelPinchLayout(g,n){
 const gap=2,size=(g.width-(n-1)*gap)/n,step=size+gap,height=Math.ceil(g.cells.length/n)*step-gap;
 const max=Math.max(0,g.scrollHeight-g.baseHeight+height-g.root.clientHeight);
 const scroll=n===g.startCols?g.startScroll:Math.max(0,Math.min(max,g.gridTop+Math.floor(g.anchor/n)*step+g.fraction*size-g.focusY+g.viewportTop));
 return {n,size,step,scroll,left:g.left,top:g.viewportTop+g.gridTop-scroll};
}
function panelPinchPos(l,i){return {x:l.left+i%l.n*l.step,y:l.top+Math.floor(i/l.n)*l.step,w:l.size};}
function panelPinchLevel(g,spread){
 const [a,b,c]=g.layouts.map(l=>l.size),w=g.layouts[g.base].size*spread/g.spread;
 return Math.max(0,Math.min(2,w>=b?(a-w)/(a-b):1+(b-w)/(b-c)));
}
function panelPinchSame(g){
 return panelPinch===g&&mode==='gallery'&&g.epoch===epoch&&g.grid.isConnected&&g.grid.children.length===g.cells.length&&g.grid.firstElementChild===g.cells[0]&&g.grid.lastElementChild===g.cells[g.cells.length-1]&&Math.abs(g.grid.clientWidth-g.width)<2;
}
function panelPinchDraw(g,z){
 if(!panelPinchSame(g))return false;
 const lo=Math.min(1,Math.floor(z)),t=z-lo,a=g.layouts[lo],b=g.layouts[lo+1],baseLayout=g.layouts[g.base],delta=g.root.scrollTop-g.startScroll,top=g.viewportTop,bottom=top+g.root.clientHeight;
 for(let i=0;i<g.cells.length;i++){
  const r=panelPinchPos(baseLayout,i),p=panelPinchPos(a,i),q=panelPinchPos(b,i),x=p.x+(q.x-p.x)*t,y=p.y+(q.y-p.y)*t,w=p.w+(q.w-p.w)*t,cell=g.cells[i];
  const visible=y+w>top-90&&y<bottom+90,wasVisible=r.y+r.w-delta>top-90&&r.y-delta<bottom+90;
  if(!visible&&!wasVisible){if(g.transformed.delete(cell))cell.style.removeProperty('transform');continue;}
  cell.style.transform='translate3d('+(x-r.x).toFixed(2)+'px,'+(y-r.y+delta).toFixed(2)+'px,0) scale('+(w/r.w).toFixed(4)+')';g.transformed.add(cell);
 }
 g.drawn=z;return true;
}
function panelPinchClean(g){
 if(g.frame)cancelAnimationFrame(g.frame);
 for(const cell of g.transformed)cell.style.removeProperty('transform');
 g.grid.classList.remove('panel-grid-zooming');
 if(panelPinch===g){panelPinch=null;panelZoomUntil=Date.now()+350;previousScrollTop=g.root.scrollTop;scrollIdleAt=Date.now()+300;}
}
function panelPinchCommit(g,target){
 if(!panelPinchSame(g)){panelPinchClean(g);return;}
 const n=panelColumnOptions[target],cell=g.cells[g.anchor];
 panelPinchClean(g);
 if(n!==panelColumns)panelSetDensity(n);
 if(cell?.isConnected){const r=cell.getBoundingClientRect();g.root.scrollTop+=r.top+g.fraction*r.width-g.focusY;}
 previousScrollTop=g.root.scrollTop;panelFlowSchedule(false);
}
function panelPinchQueue(g){
 if(g.frame)return;
 g.frame=requestAnimationFrame(()=>{g.frame=0;if(!panelPinchDraw(g,g.z))panelPinchClean(g);});
}
function panelPinchSettle(g,cancelled=false){
 if(g.settling)return;
 if(g.frame){cancelAnimationFrame(g.frame);g.frame=0;}
 if(!panelPinchSame(g)){panelPinchClean(g);return;}
 const target=cancelled?g.base:Math.max(0,Math.min(2,Math.round(g.z))),from=g.drawn;
 if(Math.abs(target-from)<.002||window.matchMedia('(prefers-reduced-motion: reduce)').matches){panelPinchCommit(g,target);return;}
 g.settling=true;const started=performance.now();
 const tick=now=>{g.frame=0;const f=Math.min(1,(now-started)/150),ease=1-Math.pow(1-f,3);if(!panelPinchDraw(g,from+(target-from)*ease)){panelPinchClean(g);return;}if(f>=1)panelPinchCommit(g,target);else g.frame=requestAnimationFrame(tick);};
 g.frame=requestAnimationFrame(tick);
}
function panelInstallFlow(root){
 panelBottomInit(root);
 root.addEventListener('touchstart',e=>{
  if(mode!=='gallery'||e.touches.length!==2)return;
  if(e.cancelable)e.preventDefault();
  if(panelPinch){const g=panelPinch;if(!g.settling)return;panelPinchCommit(g,Math.round(g.z));}
  for(const touch of e.touches){const tile=touch.target?.closest?.('.attachment');if(tile)tile.dispatchEvent(new Event('pointercancel'));}
  const grid=root.querySelector('.gallery-grid'),cells=grid?[...grid.children]:[],spread=panelPinchSpread(e.touches);
  if(!cells.length||spread<12)return;
  const x=(e.touches[0].clientX+e.touches[1].clientX)/2,y=(e.touches[0].clientY+e.touches[1].clientY)/2;
  const first=cells[0].getBoundingClientRect(),viewport=root.getBoundingClientRect(),base=panelColumnOptions.indexOf(panelColumns);
  if(base<0||first.width<1)return;
  let anchor=cells.indexOf(document.elementFromPoint(x,y)?.closest('.gallery-grid .attachment'));
  if(anchor<0){const row=Math.max(0,Math.floor((y-first.top)/(first.height+2))),col=Math.max(0,Math.min(panelColumns-1,Math.floor((x-first.left)/(first.width+2))));anchor=Math.min(cells.length-1,row*panelColumns+col);}
  const r=cells[anchor].getBoundingClientRect(),fraction=Math.max(0,Math.min(1,(y-r.top)/r.width)),focusY=r.top+fraction*r.width;
  const g={root,grid,cells,anchor,fraction,focusY,spread,base,startCols:panelColumns,startScroll:root.scrollTop,viewportTop:viewport.top,scrollHeight:root.scrollHeight,gridTop:first.top-viewport.top+root.scrollTop,baseHeight:grid.offsetHeight,left:first.left,width:grid.clientWidth,epoch,transformed:new Set(),z:base,drawn:base,frame:0,settling:false};
  g.layouts=panelColumnOptions.map(n=>panelPinchLayout(g,n));panelPinch=g;panelZoomUntil=Date.now()+800;grid.classList.add('panel-grid-zooming');$('panel-scroll-date').hidden=true;
 },{passive:false,capture:true});
 root.addEventListener('touchmove',e=>{const g=panelPinch;if(!g||g.settling||e.touches.length!==2)return;if(e.cancelable)e.preventDefault();g.z=panelPinchLevel(g,panelPinchSpread(e.touches));panelZoomUntil=Date.now()+800;panelPinchQueue(g);},{passive:false,capture:true});
 for(const type of ['touchend','touchcancel'])root.addEventListener(type,e=>{const g=panelPinch;if(g&&e.touches.length<2)panelPinchSettle(g,type==='touchcancel');},{passive:true,capture:true});
 for(const type of ['gesturestart','gesturechange','gestureend'])root.addEventListener(type,e=>{if(mode==='gallery'&&e.cancelable)e.preventDefault();},{passive:false,capture:true});
 root.addEventListener('click',e=>{if(mode==='gallery'&&(panelPinch||Date.now()<panelZoomUntil)&&e.target.closest?.('.gallery-grid .attachment')||mode==='messages'&&Date.now()<panelContextUntil&&e.target.closest?.('.bubble,.album')){e.preventDefault();e.stopImmediatePropagation();}},true);
 document.addEventListener('visibilitychange',()=>{if(document.hidden&&panelPinch)panelPinchClean(panelPinch);});
 const clearHold=()=>{if(panelContextHold){clearTimeout(panelContextHold.timer);panelContextHold=null;}};
 root.addEventListener('pointerdown',e=>{
  clearHold();
  if(mode!=='messages'||batchSelecting||e.button!==0||e.isPrimary===false||e.target.closest?.('button,a,input,textarea,select,.attachment'))return;
  const bubble=e.target.closest?.('.bubble[data-message]')||e.target.closest?.('.album')?.querySelector('.bubble[data-message]'),m=bubble&&messages.get(Number(bubble.dataset.message));if(!m)return;
  const hold={x:e.clientX,y:e.clientY,epoch,timer:0};
  hold.timer=setTimeout(()=>{if(panelContextHold!==hold||epoch!==hold.epoch)return;clearHold();panelContextUntil=Date.now()+500;messageOptions(m);},470);panelContextHold=hold;
 },{passive:true});
 root.addEventListener('pointermove',e=>{if(panelContextHold&&Math.hypot(e.clientX-panelContextHold.x,e.clientY-panelContextHold.y)>9)clearHold();},{passive:true});
 for(const type of ['pointerup','pointercancel','pointerleave','scroll'])root.addEventListener(type,clearHold,{passive:true});
}


// PANEL NATIVE VIEWER v3 — presentation only; original account, media and download APIs remain.
let panelNativeReady=false,panelViewerSource=null,panelViewerFlight=null,panelViewerGesture=null,panelViewerNeighbor=null,panelViewerChrome=true,panelViewerZoom={scale:1,x:0,y:0},panelViewerHold=0,panelViewerClickUntil=0,panelViewerMotion=0;
function panelNativeAlbumLayout(fragment){
 for(const album of fragment.querySelectorAll('.album')){
  // PANEL ALBUM SENDER v4: only deduplicate a genuinely shared sender.
  const cells=[...album.children].filter(b=>b.classList.contains('bubble'));
  const existing=album.querySelector(':scope > .panel-album-sender');
  if(existing)existing.remove();
  album.classList.remove('panel-album-sender-group');
  const senders=cells.map(b=>b.querySelector(':scope > .sender')?.textContent?.trim()||'');
  if(senders.length&&senders[0]&&senders.every(name=>name===senders[0])){
   const heading=el('div',senders[0]);heading.className='panel-album-sender';
   album.prepend(heading);album.classList.add('panel-album-sender-group');
  }
  const eligible=cells.length>1&&cells.every(b=>b.querySelectorAll(':scope > .attachment').length===1&&!b.querySelector(':scope > .attachment.audio,:scope > .attachment.document'));
  if(!eligible)continue;
  album.classList.add('panel-native-album');album.style.setProperty('--album-cols',String(cells.length===3||cells.length>=5?3:2));
  for(const b of cells){const quote=b.querySelector(':scope > .quote'),tile=b.querySelector(':scope > .attachment');if(quote&&tile)tile.after(quote);b.classList.toggle('panel-album-caption',!!b.querySelector(':scope > .message-text,:scope > .quote,:scope > .poll,:scope > .reactions'));}
 }
}
function panelViewerTile(m,explicit){
 if(explicit?.isConnected&&explicit.querySelector('img'))return explicit;
 const root=$('thread'),key=mediaKey(m);
 return [...root.querySelectorAll('.attachment[data-panel-viewer-key]')].find(n=>n.dataset.panelViewerKey===key)||null;
}
function panelViewerThumb(m,source){
 const tile=panelViewerTile(m,source),img=tile?.querySelector('img');
 return img?.complete&&img.naturalWidth>0&&(img.currentSrc||img.src)?{src:img.currentSrc||img.src,tile,img}:null;
}
function panelViewerMedia(){return $('media-content').querySelector(':scope > img:not(.panel-viewer-preview-neighbor),:scope > video');}
function panelViewerVisual(){return !!mediaCurrent&&visualMedia(mediaCurrent);}
function panelViewerMenu(open){
 if(!panelNativeReady)return;
 const menu=$('panel-viewer-menu'),toggle=$('panel-viewer-menu-toggle');menu.hidden=!open;toggle.setAttribute('aria-expanded',String(open));
 if(open)panelViewerSetChrome(true);
}
function panelViewerSetChrome(visible){
 panelViewerChrome=visible;$('media-dialog').classList.toggle('panel-viewer-chrome-hidden',!visible);
 if(!visible)panelViewerMenu(false);
}
function panelViewerClearHold(){if(panelViewerHold)clearTimeout(panelViewerHold);panelViewerHold=0;}
function panelViewerResetMotion(){
 panelViewerMotion++;panelViewerClearHold();panelViewerGesture=null;
 if(panelViewerNeighbor){panelViewerNeighbor.remove();panelViewerNeighbor=null;}
 const media=panelViewerMedia();if(media){for(const a of media.getAnimations?.()||[])a.cancel();media.style.transform='';}
 $('media-dialog').style.background='';panelViewerZoom={scale:1,x:0,y:0};
}
function panelViewerPrepare(m){
 if(!panelNativeReady)return;
 panelViewerCancelFlight();panelViewerResetMotion();panelViewerMenu(false);panelViewerSetChrome(true);
 $('media-dialog').classList.add('panel-native-viewer');
 const paid=$('panel-viewer-paid');paid.replaceChildren();
 $('panel-viewer-menu-toggle').hidden=false;
 panelViewerSource=panelViewerTile(m,panelViewerSource?.dataset.panelViewerKey===mediaKey(m)?panelViewerSource:null);
}
function panelViewerShowPhoto(img,url,current,m){
 if(!panelNativeReady){networkTail.then(()=>{if(current())img.src=url;});return;}
 const thumb=panelViewerThumb(m,panelViewerSource),box=$('media-content');
 let spinner=null;
 if(thumb)img.src=thumb.src;
 else{spinner=el('div');spinner.className='panel-viewer-loading';spinner.setAttribute('role','status');spinner.setAttribute('aria-label','Cargando archivo');box.append(spinner);}
 const loader=new Image();loader.alt=img.alt;loader.draggable=false;
 loader.onload=()=>{const reveal=()=>{if(!current()||!img.isConnected)return;if(panelViewerGesture||img.getAnimations?.().some(a=>a.playState==='running')){setTimeout(reveal,80);return;}if(spinner)spinner.remove();loader.style.transform=img.style.transform;loader.onerror=img.onerror;img.replaceWith(loader);};reveal();};
 loader.onerror=()=>{if(!current())return;if(spinner)spinner.remove();if(!thumb)img.onerror?.();else $('media-note').textContent='Vista previa · no se pudo cargar el original. Puedes reintentar.';};
 networkTail.then(()=>{if(current())loader.src=url;});
}
function panelViewerVideoPoster(player,m){
 if(!panelNativeReady||m.media?.type!=='video')return;
 const thumb=panelViewerThumb(m,panelViewerSource);if(thumb)player.poster=thumb.src;
}
function panelViewerPaidControl(control){
 if(panelNativeReady)$('panel-viewer-paid').append(control);else $('media-content').append(control);
}
function panelViewerTargetRect(m,thumb){
 const box=$('media-content').getBoundingClientRect(),w=m.media?.width||thumb?.img.naturalWidth||1,h=m.media?.height||thumb?.img.naturalHeight||1;
 const height=m.media?.type==='video'?Math.max(1,box.height-104):box.height;
 const scale=Math.min(box.width/w,height/h),tw=w*scale,th=h*scale;
 return {left:box.left+(box.width-tw)/2,top:box.top+(box.height-th)/2,width:tw,height:th};
}
function panelViewerCancelFlight(){
 if(panelViewerFlight){panelViewerFlight.animation?.cancel();panelViewerFlight.node.remove();panelViewerFlight=null;}
 $('media-dialog').classList.remove('panel-viewer-opening');
}
function panelViewerFly(m,closing=false){
 if(!panelNativeReady||!m||!visualMedia(m)||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return false;
 const dialog=$('media-dialog'),thumb=panelViewerThumb(m,panelViewerSource);
 if(!thumb)return false;
 const source=thumb.img.getBoundingClientRect(),limit=$('thread').getBoundingClientRect();
 if(source.width<2||source.height<2||source.bottom<=limit.top||source.top>=limit.bottom)return false;
 const target=panelViewerTargetRect(m,thumb);if(target.width<1||target.height<1)return false;
 panelViewerCancelFlight();
 const start=closing?target:source,end=closing?source:target,clone=el('img');
 clone.alt='';clone.src=thumb.src;clone.className='panel-viewer-flight';clone.style.cssText='position:fixed;left:'+start.left+'px;top:'+start.top+'px;width:'+start.width+'px;height:'+start.height+'px;object-fit:cover;z-index:8;pointer-events:none;transform-origin:0 0;';
 dialog.append(clone);dialog.classList.add('panel-viewer-opening');
 const frames=[{left:start.left+'px',top:start.top+'px',width:start.width+'px',height:start.height+'px',borderRadius:closing?'0px':'8px'},{left:end.left+'px',top:end.top+'px',width:end.width+'px',height:end.height+'px',borderRadius:closing?'8px':'0px'}];
 const animation=clone.animate(frames,{duration:closing?200:235,easing:'cubic-bezier(.2,.8,.2,1)',fill:'forwards'});
 const flight={node:clone,animation,closing};panelViewerFlight=flight;
 animation.onfinish=()=>{if(panelViewerFlight!==flight)return;panelViewerCancelFlight();if(closing&&dialog.open)dialog.close();};
 return true;
}
function panelViewerClose(){
 if(!panelNativeReady){$('media-dialog').close();return;}
 if(panelViewerFlight?.closing)return;
 panelViewerMenu(false);panelViewerResetMotion();
 if(!panelViewerFly(mediaCurrent,true))$('media-dialog').close();
}
function panelViewerDismissDrag(g,media){
 const dialog=$('media-dialog'),ticket=++panelViewerMotion,chosen=mediaRender,thumb=panelViewerThumb(mediaCurrent,panelViewerSource),box=$('media-content').getBoundingClientRect(),target=panelViewerTargetRect(mediaCurrent,thumb);
 const source=thumb?.img.getBoundingClientRect(),visible=source&&source.width>1&&source.height>1&&source.bottom>$('thread').getBoundingClientRect().top&&source.top<$('thread').getBoundingClientRect().bottom;
 panelViewerMenu(false);
 const tx=visible?source.left+source.width/2-(box.left+box.width/2):g.dx*.15,ty=visible?source.top+source.height/2-(box.top+box.height/2):box.height;
 const scale=visible?Math.min(source.width/Math.max(1,target.width),source.height/Math.max(1,target.height)):.72;
 const a=media.animate([{transform:media.style.transform||'none'},{transform:'translate3d('+tx+'px,'+ty+'px,0) scale('+scale+')',opacity:visible?1:0}],{duration:180,easing:'cubic-bezier(.2,.8,.2,1)',fill:'forwards'});
 a.onfinish=()=>{if(ticket!==panelViewerMotion||chosen!==mediaRender||!dialog.open)return;dialog.close();};
}
function panelViewerDidClose(){
 if(!panelNativeReady)return;
 panelViewerCancelFlight();panelViewerResetMotion();panelViewerMenu(false);panelViewerSetChrome(true);
 $('panel-viewer-paid').replaceChildren();panelViewerSource=null;
}
function panelViewerApplyZoom(){
 const media=panelViewerMedia();if(!media)return;
 const z=panelViewerZoom;media.style.transform='translate3d('+z.x+'px,'+z.y+'px,0) scale('+z.scale+')';
}
function panelViewerMakeNeighbor(direction){
 if(panelViewerNeighbor){panelViewerNeighbor.remove();panelViewerNeighbor=null;}
 const i=mediaItems.findIndex(m=>mediaKey(m)===mediaKey(mediaCurrent)),next=mediaItems[i+direction];
 const thumb=next&&panelViewerThumb(next);if(!thumb)return null;
 const img=el('img');img.className='panel-viewer-preview-neighbor';img.src=thumb.src;img.alt='';img.draggable=false;
 $('media-content').append(img);panelViewerNeighbor=img;return img;
}
function panelViewerTouchStart(e){
 if(!panelNativeReady||!panelViewerVisual())return false;
 if(e.target?.closest?.('video')&&e.touches.length===1){const rect=e.target.getBoundingClientRect();if(e.touches[0].clientY>rect.bottom-58)return true;}
 panelViewerClearHold();
 if(e.touches.length===2&&mediaCurrent.media.type==='photo'){
  if(panelViewerNeighbor){panelViewerNeighbor.remove();panelViewerNeighbor=null;}
  const t=e.touches;panelViewerGesture={kind:'pinch',spread:panelPinchSpread(t),scale:panelViewerZoom.scale,x:panelViewerZoom.x,y:panelViewerZoom.y,mx:(t[0].clientX+t[1].clientX)/2,my:(t[0].clientY+t[1].clientY)/2,render:mediaRender};
  panelViewerClickUntil=Date.now()+600;if(e.cancelable)e.preventDefault();return true;
 }
 if(e.touches.length!==1){panelViewerGesture=null;return true;}
 const t=e.touches[0];
 panelViewerGesture={kind:panelViewerZoom.scale>1?'pan':'pending',x:t.clientX,y:t.clientY,dx:0,dy:0,zx:panelViewerZoom.x,zy:panelViewerZoom.y,render:mediaRender,at:performance.now(),direction:0};
 panelViewerHold=setTimeout(()=>{if(panelViewerGesture?.kind==='pending'){panelViewerGesture=null;panelViewerClickUntil=Date.now()+650;panelViewerMenu(true);}},430);
 return true;
}
function panelViewerTouchMove(e){
 if(!panelNativeReady||!panelViewerVisual())return false;
 const g=panelViewerGesture;if(!g||g.render!==mediaRender)return true;
 const media=panelViewerMedia();if(!media)return true;
 const box=$('media-content'),w=box.clientWidth,h=box.clientHeight;
 if(g.kind==='pinch'&&e.touches.length===2){
  if(e.cancelable)e.preventDefault();const t=e.touches,scale=Math.max(1,Math.min(4,g.scale*panelPinchSpread(t)/Math.max(12,g.spread))),mx=(t[0].clientX+t[1].clientX)/2,my=(t[0].clientY+t[1].clientY)/2,rect=box.getBoundingClientRect(),ratio=scale/g.scale;
  panelViewerZoom={scale,x:(g.x+rect.left+w/2-g.mx)*ratio+mx-rect.left-w/2,y:(g.y+rect.top+h/2-g.my)*ratio+my-rect.top-h/2};
  panelViewerApplyZoom();return true;
 }
 if(e.touches.length!==1){panelViewerClearHold();return true;}
 const t=e.touches[0];g.dx=t.clientX-g.x;g.dy=t.clientY-g.y;
 if(Math.hypot(g.dx,g.dy)>8)panelViewerClearHold();
 if(g.kind==='pending'){
  if(Math.hypot(g.dx,g.dy)<8)return true;
  g.kind=Math.abs(g.dx)>Math.abs(g.dy)*1.12?'horizontal':'vertical';panelViewerMenu(false);
 }
 if(e.cancelable)e.preventDefault();
 panelViewerClickUntil=Date.now()+350;
 if(g.kind==='pan'){
  const z=panelViewerZoom,limitX=w*(z.scale-1)/2,limitY=h*(z.scale-1)/2;
  z.x=Math.max(-limitX,Math.min(limitX,g.zx+g.dx));z.y=Math.max(-limitY,Math.min(limitY,g.zy+g.dy));panelViewerApplyZoom();
 }else if(g.kind==='horizontal'){
  const direction=g.dx<0?1:-1,i=mediaItems.findIndex(m=>mediaKey(m)===mediaKey(mediaCurrent)),available=!!mediaItems[i+direction]||(direction>0&&mediaGallery&&!!before);
  const shift=available?g.dx:g.dx*.26;
  if(g.direction!==direction){g.direction=direction;panelViewerMakeNeighbor(direction);}
  media.style.transform='translate3d('+shift+'px,0,0)';
  if(panelViewerNeighbor)panelViewerNeighbor.style.transform='translate3d('+(direction*w+shift)+'px,0,0)';
 }else if(g.kind==='vertical'){
  const shift=g.dy>0?g.dy:g.dy*.25,scale=Math.max(.68,1-Math.abs(shift)/Math.max(h,1)*.45);
  media.style.transform='translate3d('+(g.dx*.15)+'px,'+shift+'px,0) scale('+scale+')';
  $('media-dialog').style.background='rgba(0,0,0,'+Math.max(.25,1-Math.abs(shift)/Math.max(h,1)*1.15)+')';
 }
 return true;
}
function panelViewerTouchEnd(e,cancelled=false){
 if(!panelNativeReady||!panelViewerVisual())return false;
 panelViewerClearHold();const g=panelViewerGesture;if(!g)return true;
 if(e.touches.length>0&&g.kind!=='pinch')return true;
 panelViewerGesture=null;
 if(g.kind==='pinch'||g.kind==='pan'){
  if(panelViewerZoom.scale<1.03){panelViewerZoom={scale:1,x:0,y:0};panelViewerApplyZoom();}
  else{const z=panelViewerZoom,box=$('media-content'),lx=box.clientWidth*(z.scale-1)/2,ly=box.clientHeight*(z.scale-1)/2;z.x=Math.max(-lx,Math.min(lx,z.x));z.y=Math.max(-ly,Math.min(ly,z.y));panelViewerApplyZoom();}
  panelViewerClickUntil=Date.now()+400;return true;
 }
 if(g.kind==='pending')return true;
 const media=panelViewerMedia();if(!media)return true;
 panelViewerClickUntil=Date.now()+450;
 if(!cancelled&&g.kind==='vertical'&&g.dy>Math.max(75,$('media-content').clientHeight*.14)){panelViewerDismissDrag(g,media);return true;}
 const speed=Math.abs(g.dx)/Math.max(1,performance.now()-g.at),width=$('media-content').clientWidth;
 const direction=g.dx<0?1:-1,idx=mediaItems.findIndex(m=>mediaKey(m)===mediaKey(mediaCurrent)),available=!!mediaItems[idx+direction]||(direction>0&&mediaGallery&&!!before);
 const advance=!cancelled&&g.kind==='horizontal'&&available&&(Math.abs(g.dx)>width*.2||(Math.abs(g.dx)>45&&speed>.45));
 const target=advance?'translate3d('+(-direction*width)+'px,0,0)':'translate3d(0,0,0)',ticket=++panelViewerMotion,chosen=mediaRender;
 const done=()=>{if(ticket!==panelViewerMotion||chosen!==mediaRender||!modal)return;media.style.transform='';$('media-dialog').style.background='';if(panelViewerNeighbor){panelViewerNeighbor.remove();panelViewerNeighbor=null;}if(advance)navigateMedia(direction).catch(e=>notice(e.message));};
 const anim=media.animate([{transform:media.style.transform||'translate3d(0,0,0)'},{transform:target}],{duration:145,easing:'cubic-bezier(.22,.75,.3,1)',fill:'forwards'});
 if(panelViewerNeighbor)panelViewerNeighbor.animate([{transform:panelViewerNeighbor.style.transform},{transform:'translate3d('+(advance?0:direction*width)+'px,0,0)'}],{duration:145,easing:'cubic-bezier(.22,.75,.3,1)',fill:'forwards'});
 anim.onfinish=()=>{anim.cancel();done();};
 return true;
}
function panelNativeViewerInit(){
 const dialog=$('media-dialog'),header=dialog.querySelector('.media-dialog-header'),box=$('media-content');
 if(!header||!box||$('panel-viewer-menu-toggle'))return;
 const title=el('div');title.className='panel-viewer-heading';title.append($('media-name'),$('panel-media-date'));
 const close=$('close-media');close.textContent='‹';close.setAttribute('aria-label','Volver al chat o galería');
 const toggle=el('button','⋯');toggle.id='panel-viewer-menu-toggle';toggle.type='button';toggle.setAttribute('aria-label','Opciones del archivo');toggle.setAttribute('aria-controls','panel-viewer-menu');toggle.setAttribute('aria-expanded','false');
 header.replaceChildren(close,title,toggle);
 const menu=el('div');menu.id='panel-viewer-menu';menu.className='panel-viewer-menu';menu.hidden=true;
 const paid=el('div');paid.id='panel-viewer-paid';
 menu.append($('download'),paid,$('media-to-chat'),$('report-media'),$('media-navigation'),$('media-back'));
 dialog.append(menu);panelNativeReady=true;dialog.classList.add('panel-native-viewer');
 toggle.onclick=()=>panelViewerMenu(menu.hidden);
 close.onclick=()=>panelViewerClose();$('media-back').onclick=()=>panelViewerClose();
 box.addEventListener('click',e=>{if(!panelViewerVisual()||e.target.closest?.('video,audio,button,a'))return;if(Date.now()<panelViewerClickUntil){e.preventDefault();return;}if(!menu.hidden){panelViewerMenu(false);return;}panelViewerSetChrome(!panelViewerChrome);});
 box.addEventListener('contextmenu',e=>{if(panelViewerVisual()){e.preventDefault();panelViewerMenu(true);}});
 for(const type of ['gesturestart','gesturechange','gestureend'])box.addEventListener(type,e=>{if(panelViewerVisual()&&e.cancelable)e.preventDefault();},{passive:false});
 dialog.addEventListener('cancel',e=>{if(!menu.hidden){e.preventDefault();panelViewerMenu(false);}else if(panelViewerVisual()){e.preventDefault();panelViewerClose();}});
 $('download').addEventListener('click',()=>{if(!Number.isInteger(mediaCurrent?.paid_index))panelViewerMenu(false);});
}


// PANEL ARCHIVE v7 — independent saved library; live chat and bot delivery are unchanged.
let panelArchiveAvailable=false,panelArchiveRows=[],panelArchiveDialog=null,panelArchiveViewer=null,panelArchivePoll=0,panelArchiveLoadSerial=0;
let panelArchiveClockTimer=0,panelArchiveServerTime=null,panelArchiveClockAt=0;
const panelArchiveLabels={queued:'En espera',syncing:'Respaldando',current:'Al día',paused:'Pausado',waiting:'Telegram pidió esperar',unavailable:'Origen no disponible / autorización pendiente',retry:'Reintentando',limit:'Límite de almacenamiento'};
function panelArchiveButton(text,fn,style=''){const b=el('button',text);b.type='button';b.className=style;b.onclick=async()=>{try{await fn();}catch(e){notice(e.message);}};return b;}
function panelArchiveBytes(bytes){return (Number(bytes||0)/1e9).toLocaleString('es',{maximumFractionDigits:2})+' GB';}

// PANEL ARCHIVE COUNTDOWN v1: server deadlines, local display only.
function panelArchiveNow(){
 return panelArchiveServerTime===null?Date.now()/1000:panelArchiveServerTime+Math.max(0,performance.now()-panelArchiveClockAt)/1000;
}
function panelArchiveDuration(seconds){
 const n=Math.max(0,Math.ceil(seconds)),h=Math.floor(n/3600),m=Math.floor(n%3600/60),s=n%60;
 return [h,m,s].map(x=>String(x).padStart(2,'0')).join(':');
}
// PANEL ARCHIVE MONITOR v1
function panelArchiveTime(value){
 const n=Number(value);if(!Number.isFinite(n)||n<=0)return '';
 return new Date(n*1000).toLocaleString('es',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
}
function panelArchiveCount(n){return n.toLocaleString('es');}
function panelArchiveTotal(item,key){
 const n=item.gallery_totals?.[key];return Number.isSafeInteger(n)&&n>=0?n:null;
}
function panelArchiveCounts(item){
 const labels={photos:'fotos',videos:'videos',gifs:'GIF'};
 const parts=Object.entries(labels).map(([key,label])=>{
  const done=Number(item[key]||0),saved=panelArchiveCount(done),total=panelArchiveTotal(item,key);
  if(total===null)return saved+' '+label;
  const approx=item.gallery_totals?.approximate?.includes(key)?'≈ ':'';
  const available=approx+panelArchiveCount(total);
  return done>total?saved+' '+label+' respaldados ('+available+' en la galería)':saved+' de '+available+' '+label;
 });
 return [...parts,panelArchiveBytes(item.bytes)].join(' · ');
}
function panelArchiveProgress(item){
 const confirmed=panelArchiveCount(Number(item.files||0))+' mensajes respaldados en R2';
 const enabled=['photos','videos','gifs'].filter(key=>item.options?.[key]!==false);
 let total=0,saved=0;
 for(const key of enabled){
  const n=panelArchiveTotal(item,key),done=Number(item[key]||0);
  if(n===null||done>n)return confirmed+' · Porcentaje por confirmar';
  total+=n;saved+=done;
 }
 if(!enabled.length||!total)return confirmed;
 const pct=Math.floor(1000*saved/total)/10;
 const approx=item.gallery_totals?.approximate?.some(key=>enabled.includes(key));
 return confirmed+' · '+(approx?'≈ ':'')+panelArchiveCount(pct)+' % respaldado';
}
function panelArchiveStatusText(item,mode,now){
 if(mode==='counts')return panelArchiveCounts(item);
 if(mode==='progress')return panelArchiveProgress(item);
 if(mode==='documents'){
  const n=panelArchiveTotal(item,'documents');
  const approx=item.gallery_totals?.approximate?.includes('documents')?'≈ ':'';
  return n===null?'':'Archivos (documentos) en la galería: '+approx+panelArchiveCount(n);
 }
 if(mode==='last-file')return 'Último archivo confirmado: '+(panelArchiveTime(item.last_saved_at)||(item.files?'Hora no registrada todavía':'Ninguno'));
 if(mode==='last-update')return 'Última actualización del respaldo: '+(panelArchiveTime(item.updated)||'Sin registro');
 if(mode==='pause'){
  const until=Number(item.telegram_wait_until||0),recorded=Number(item.telegram_pause_until||0),start=panelArchiveTime(item.telegram_pause_started_at);
  const waiting=!!item.enabled&&(item.state==='waiting'||until>now);
  if(!waiting&&!recorded)return '';
  const deadline=waiting?Math.max(Number(item.next_run||0),until):recorded;
  let duration=item.telegram_pause_seconds;
  const parts=[waiting?'Pausa de Telegram':'Última pausa de Telegram'];
  if(duration!==null&&duration!==undefined&&Number.isFinite(Number(duration)))parts.push('Duración: '+panelArchiveDuration(Number(duration)));
  else parts.push('Duración original no registrada');
  if(start)parts.push('Inicio: '+start);
  if(deadline>0)parts.push((waiting?'Reintento previsto: ':'Reintento previsto entonces: ')+panelArchiveTime(deadline));
  return parts.join(' · ');
 }
 let state=item.enabled?item.state:'paused';
 const own=Number(item.next_run||0),shared=Number(item.telegram_wait_until||0);
 if(item.enabled&&shared>now&&state!=='syncing')state='waiting';
 let status=panelArchiveLabels[state]||state;
 const timed=['waiting','retry','unavailable','limit'].includes(state);
 if(timed){
  const deadline=state==='waiting'?Math.max(own,shared):own;
  if(Number.isFinite(deadline)&&deadline>0){
   status+=' · '+(deadline>now?'Reintento en '+panelArchiveDuration(deadline-now):'Espera cumplida; verificando reanudación…');
  }
  if(state!=='waiting'&&item.last_error)status+=' · '+item.last_error;
 }
 if(mode==='list')return status+' · '+(item.history_done?'Historial revisado':'Historial en progreso');
 return status+' · '+Number(item.files||0)+' archivos'+(mode==='gallery'?' respaldados':' · '+panelArchiveBytes(item.bytes));
}
function panelArchiveTick(){
 if(!panelArchiveDialog?.open||document.hidden)return;
 const now=panelArchiveNow();
 for(const node of panelArchiveDialog.querySelectorAll('[data-archive-status]')){
  const item=panelArchiveRows.find(x=>String(x.id)===node.dataset.archiveStatus);
  if(!item)continue;
  const label=panelArchiveStatusText(item,node.dataset.archiveStatusMode,now);
  if(node.textContent!==label)node.textContent=label;if(['pause','documents'].includes(node.dataset.archiveStatusMode))node.hidden=!label;
 }
}
function panelArchiveBindStatus(node,item,mode){
 if(!item)return;
 node.dataset.archiveStatus=String(item.id);node.dataset.archiveStatusMode=mode;
 node.textContent=panelArchiveStatusText(item,mode,panelArchiveNow());if(['pause','documents'].includes(mode))node.hidden=!node.textContent;
}
function panelArchiveScheduleStatus(serial){
 clearTimeout(panelArchivePoll);
 const tick=async()=>{
  if(serial!==panelArchiveLoadSerial||!panelArchiveDialog?.open)return;
  try{if(!document.hidden)await panelArchiveRefresh();}catch(e){}
  finally{if(serial===panelArchiveLoadSerial&&panelArchiveDialog?.open)panelArchivePoll=setTimeout(tick,10000);}
 };
 panelArchivePoll=setTimeout(tick,10000);
}

function panelArchiveCurrent(){return panelArchiveRows.find(x=>String(x.account)===String(account?.id)&&String(x.source)===String(chat?.id));}
function panelArchiveSyncButton(){
 const b=$('panel-archive-toggle');if(!b)return;
 const visible=panelArchiveAvailable&&!!chat&&['group','channel'].includes(chat.type);
 b.hidden=!visible;const item=panelArchiveCurrent();
 b.textContent=item?.enabled?'☁✓':'☁';b.classList.toggle('panel-archive-active',!!item?.enabled);
 b.setAttribute('aria-label',item?.enabled?'Respaldo activo':'Respaldar grupo o canal');b.title=b.getAttribute('aria-label');
}
async function panelArchiveRefresh(archiveId=null){
 if(!panelArchiveAvailable)return {items:[]};
 const data=await api('archive-list'+(archiveId?'?id='+encodeURIComponent(archiveId):''));
 if(archiveId){const item=(data.items||[]).find(x=>String(x.id)===String(archiveId));if(!item)throw Error('El respaldo ya no está disponible.');const index=panelArchiveRows.findIndex(x=>String(x.id)===String(archiveId));if(index>=0)panelArchiveRows[index]=item;else panelArchiveRows.push(item);}
 else panelArchiveRows=data.items||[];
 if(typeof data.server_time==='number'&&Number.isFinite(data.server_time)){panelArchiveServerTime=data.server_time;panelArchiveClockAt=performance.now();}
 panelArchiveSyncButton();panelArchiveTick();return data;
}
function panelArchiveModal(title){
 if(!$('panel-archive-dialog')){
  const d=el('dialog');d.id='panel-archive-dialog';d.className='panel-archive-dialog';
  const h=el('header');h.className='glass';const close=panelArchiveButton('‹',()=>d.close(),'icon');close.setAttribute('aria-label','Volver');
  const heading=el('strong','');heading.id='panel-archive-title';h.append(close,heading);
  const content=el('div');content.id='panel-archive-body';d.append(h,content);document.body.append(d);
  d.addEventListener('close',()=>{clearTimeout(panelArchivePoll);clearInterval(panelArchiveClockTimer);panelArchiveLoadSerial++;});
  panelArchiveDialog=d;
 }
 clearTimeout(panelArchivePoll);clearInterval(panelArchiveClockTimer);panelArchiveLoadSerial++;
 const d=$('panel-archive-dialog');$('panel-archive-title').textContent=title;$('panel-archive-body').replaceChildren();
 if(!d.open)d.showModal();panelArchiveClockTimer=setInterval(panelArchiveTick,1000);return $('panel-archive-body');
}
async function panelArchiveConfigure(){
 if(!panelArchiveAvailable||!account||!chat)return;
 const scope={account:account.id,peer:chat.handle,source:chat.id,epoch};
 const data=await panelArchiveRefresh();if(epoch!==scope.epoch)return;
 const item=panelArchiveCurrent(),box=panelArchiveModal('Respaldo · '+chat.name),serial=panelArchiveLoadSerial,status=el('p',item?'':'Selecciona el contenido que quieres conservar.');
 status.className='panel-archive-status';panelArchiveBindStatus(status,item,'config');box.append(status);if(item)panelArchiveScheduleStatus(serial);
 if(item)box.append(panelArchiveButton('Ver galería respaldada',()=>panelArchiveGallery(item),'panel-archive-primary'));
 const labels={photos:'Fotos originales',videos:'Videos originales',gifs:'GIF originales',captions:'Captions de los archivos',replies:'Replies y comentarios asociados'};
 const controls={};for(const [key,label] of Object.entries(labels)){
  const row=el('label');row.className='panel-archive-check';
  const check=el('input');check.type='checkbox';check.checked=item?.options?.[key]!==false;controls[key]=check;row.append(el('span',label),check);box.append(row);
 }
 const recoveryRow=el('label');recoveryRow.className='panel-archive-check';const recovery=el('input');recovery.type='checkbox';recovery.checked=item?.options?.recover_managed===true;recoveryRow.append(el('span','Recuperar archivos de un grupo propio que administro'),recovery);box.append(recoveryRow);
 const explain=el('p','La recuperación de grupos propios requiere que la cuenta vinculada conserve permisos de administración. Solo archivos autorizados; los mensajes con protección individual, temporales o de pago no se almacenan.');explain.className='muted panel-archive-note';box.append(explain);
 let ok=null;
 if(!item){const consent=el('label');consent.className='panel-archive-check';ok=el('input');ok.type='checkbox';consent.append(el('span','Confirmo que tengo autorización para conservar estos archivos.'),ok);box.append(consent);}
 box.append(panelArchiveButton(item?.enabled?'Actualizar respaldo':'Activar respaldo',async()=>{
  if(!item&&!ok?.checked)return notice('Confirma la autorización para conservar el contenido.');
  if(epoch!==scope.epoch||String(account?.id)!==String(scope.account)||chat?.handle!==scope.peer)return notice('La conversación cambió.');
  const body={account:scope.account,peer:scope.peer,recover_managed:recovery.checked,...(!item&&ok?.checked?{authorized:true}:{}),...Object.fromEntries(Object.entries(controls).map(([k,c])=>[k,c.checked]))};
  await api('archive-configure',body);await panelArchiveRefresh();await panelArchiveConfigure();
 },'panel-archive-primary'));
 if(item?.enabled)box.append(panelArchiveButton('Pausar respaldo',async()=>{await api('archive-configure',{id:item.id,enabled:false});await panelArchiveRefresh();await panelArchiveConfigure();},'panel-archive-secondary'));
}
async function panelArchiveList(){
 if(!panelArchiveAvailable)return;
 clearTimeout(panelArchivePoll);
 const box=panelArchiveModal('☁ Nube · Grupos y canales'),serial=++panelArchiveLoadSerial;
 const draw=async()=>{
  const result=await panelArchiveRefresh();if(serial!==panelArchiveLoadSerial||!panelArchiveDialog?.open)return;
  box.replaceChildren();const meter=el('p','Almacenamiento: '+panelArchiveBytes(result.bytes)+' / '+panelArchiveBytes(result.limit));meter.className='panel-archive-status';box.append(meter);
  if(!result.items.length)box.append(el('p','Todavía no hay respaldos. Abre un grupo o canal y pulsa la nube para activarlo.'));
  const active=(result.items||[]).filter(item=>item.enabled),paused=(result.items||[]).filter(item=>!item.enabled);
  if(active.length)box.append(el('strong','Respaldos activos · '+active.length));
  else if(paused.length)box.append(el('p','No hay respaldos activos.'));
  for(const item of [...active,...paused]){
   if(paused.length&&item===paused[0])box.append(el('strong','Respaldos pausados · '+paused.length));
   const card=el('div');card.className='panel-archive-card';
   const title=el('strong',item.name);const detail=el('small');panelArchiveBindStatus(detail,item,'list');
   const counts=el('small'),progress=el('small'),documents=el('small'),last=el('small'),updated=el('small'),pause=el('small');
   panelArchiveBindStatus(counts,item,'counts');panelArchiveBindStatus(progress,item,'progress');panelArchiveBindStatus(documents,item,'documents');
   panelArchiveBindStatus(last,item,'last-file');panelArchiveBindStatus(updated,item,'last-update');panelArchiveBindStatus(pause,item,'pause');
   const actions=el('div');actions.className='panel-archive-actions';
   actions.append(panelArchiveButton('Abrir galería',()=>panelArchiveGallery(item),'panel-archive-primary'));
   if(item.enabled)actions.append(panelArchiveButton('Pausar',async()=>{await api('archive-configure',{id:item.id,enabled:false});await draw();},'panel-archive-secondary'));
   const refresh=panelArchiveButton('Actualizar',async()=>{refresh.disabled=true;try{await panelArchiveRefresh(item.id);}finally{refresh.disabled=false;}},'panel-archive-secondary');
   refresh.setAttribute('aria-label','Actualizar estado de '+item.name);actions.append(refresh);
   card.append(title,detail,counts,progress,documents,last,updated,pause,actions);box.append(card);
  }
  clearTimeout(panelArchivePoll);if(serial===panelArchiveLoadSerial&&panelArchiveDialog?.open)panelArchivePoll=setTimeout(poll,7000);
 };
 const poll=async()=>{if(serial!==panelArchiveLoadSerial||!panelArchiveDialog?.open)return;if(document.hidden){panelArchivePoll=setTimeout(poll,7000);return;}try{await draw();}catch(e){if(serial===panelArchiveLoadSerial&&panelArchiveDialog?.open)panelArchivePoll=setTimeout(poll,10000);}};
 await draw();
}
function panelArchiveUrl(op,id,mid){return base+'/api/'+op+'?id='+encodeURIComponent(id)+'&message='+encodeURIComponent(mid);}
function panelNubeExportControls(item){
 const root=el('details');root.className='panel-archive-card';
 root.append(el('summary','Autorizar importación a galerías'));
 root.append(el('p','Solo autoriza material propio o con permiso expreso de publicación. El permiso dura 30 días y puede revocarse sin eliminar el respaldo.'));
 const target=el('select');for(const [id,title] of [['cubavision','CUBAVISIÓN'],['web-galerias','Web Galerías']]){const o=el('option',title);o.value=id;target.append(o);}
 const check=el('input');check.type='checkbox';const label=el('label');label.append(check,document.createTextNode(' Confirmo que tengo permiso de publicar estos archivos en la galería seleccionada.'));
 const state=el('p');state.setAttribute('role','status');
 const allow=panelArchiveButton('Autorizar',async()=>{if(!check.checked)return;allow.disabled=true;try{const result=await api('nube-export-create',{archive:item.id,destination:target.value,publication_authorized:true});if(result.ok!==true)throw Error('No se confirmó el permiso.');state.textContent='Autorizado hasta '+new Date(result.expires*1000).toLocaleDateString('es')+'.';check.checked=false;}finally{allow.disabled=!check.checked;}});
 allow.disabled=true;check.onchange=()=>{allow.disabled=!check.checked;};
 const revoke=panelArchiveButton('Revocar permiso',async()=>{if(!confirm('¿Revocar futuras importaciones? Los archivos ya incorporados no se borran.'))return;await api('nube-export-revoke',{archive:item.id,destination:target.value});state.textContent='Permiso revocado.';});
 root.append(target,label,allow,revoke,state);return root;
}
async function panelArchiveGallery(item){
 clearTimeout(panelArchivePoll);const box=panelArchiveModal(item.name),serial=++panelArchiveLoadSerial;
 const toolbar=el('div');toolbar.className='panel-archive-toolbar';toolbar.append(panelArchiveButton('‹ Nube',panelArchiveList));
 const grid=el('div');grid.className='panel-archive-grid';grid.style.setProperty('--archive-cols','3');
 for(const n of [3,5,10])toolbar.append(panelArchiveButton(String(n),()=>grid.style.setProperty('--archive-cols',String(n))));
 const state=el('p');state.className='panel-archive-status';panelArchiveBindStatus(state,item,'gallery');panelArchiveScheduleStatus(serial);
 const more=panelArchiveButton('Cargar más',()=>load(),'panel-archive-primary');
 box.append(toolbar,state,panelNubeExportControls(item),grid,more);
 let cursor=0,busy=false,done=false;
 const load=async()=>{
  if(busy||done||serial!==panelArchiveLoadSerial)return;busy=true;more.disabled=true;
  try{
   const data=await api('archive-items?id='+encodeURIComponent(item.id)+(cursor?'&before='+cursor:''));
   if(serial!==panelArchiveLoadSerial)return;
   for(const m of data.items||[]){
    const tile=el('button');tile.type='button';tile.className='panel-archive-tile';tile.setAttribute('aria-label','Abrir '+m.name);
    if(m.thumb){const img=el('img');img.loading='lazy';img.decoding='async';img.alt='';img.src=panelArchiveUrl('archive-thumb',item.id,m.id);tile.append(img);}
    else tile.append(el('span',m.kind==='photo'?'▧':'▶'));
    if(m.kind!=='photo'){const badge=el('span',m.kind==='gif'?'GIF':'▶ '+Math.floor((m.duration||0)/60)+':'+String(Math.floor((m.duration||0)%60)).padStart(2,'0'));badge.className='panel-archive-tile-badge';tile.append(badge);}
    tile.onclick=()=>panelArchiveOpenMedia(item,m);grid.append(tile);
   }
   cursor=data.next||0;done=!cursor;more.hidden=done;
   if(done&&!grid.children.length){const empty=el('p','Todavía no hay archivos originales guardados en este grupo.');empty.className='muted';grid.append(empty);}
  }finally{busy=false;more.disabled=false;}
 };
 await load();
}
// Saving a backed-up original must never navigate away from the archive dialog.
let panelArchiveSaveSession=null;
const PANEL_ARCHIVE_SHARE_LIMIT=64*1024*1024;
function panelArchiveCancelSave(){
 const current=panelArchiveSaveSession;panelArchiveSaveSession=null;
 if(current){current.controller?.abort();current.file=null;}
}
function panelArchiveBindSave(save,url,m){
 panelArchiveCancelSave();
 const name=m.name||'archivo',expected=Number(m.size)||0;
 const canShare=typeof navigator.share==='function'&&typeof navigator.canShare==='function'&&typeof File==='function';
 const supported=canShare&&expected>0&&expected<=PANEL_ARCHIVE_SHARE_LIMIT;
 const state={controller:null,file:null,loading:false,fallback:!supported,sharing:false};
 panelArchiveSaveSession=state;
 const current=()=>panelArchiveSaveSession===state;
 const label=(value,title)=>{if(current()){save.textContent=value;save.title=title||value;}};
 const alternative=()=>{state.fallback=true;label('Descargar','Descarga sin cerrar la galería');};
 const prepare=async()=>{
  if(!current()||state.loading||state.file||state.fallback)return;
  state.loading=true;state.controller=new AbortController();
  label('Preparando…','Preparando el original para Compartir');
  let reader=null;
  try{
   const response=await fetch(url,{credentials:'same-origin',cache:'no-store',signal:state.controller.signal});
   if(!response.ok||!response.body?.getReader)throw Error('Archivo no disponible');
   const declared=Number(response.headers.get('Content-Length'))||0;
   const mime=(response.headers.get('Content-Type')||m.mime||'').split(';')[0].trim();
   if((declared&&declared!==expected)||! /^(image|video)\//i.test(mime))throw Error('Archivo no válido');
   const chunks=[];let total=0;reader=response.body.getReader();
   for(;;){
    const {done,value}=await reader.read();if(done)break;
    if(!current())return;
    if(!value?.byteLength)continue;
    total+=value.byteLength;
    if(total>expected||total>PANEL_ARCHIVE_SHARE_LIMIT)throw Error('Archivo demasiado grande');
    chunks.push(value);
   }
   if(total!==expected)throw Error('Archivo incompleto');
   const file=new File(chunks,name,{type:mime,lastModified:Date.now()});
   if(!current())return;
   if(!navigator.canShare({files:[file]}))throw Error('Compartir no disponible');
   state.file=file;label('Guardar','Guardar o compartir el original');
  }catch(error){
   if(current()&&error?.name!=='AbortError')alternative();
  }finally{
   if(reader){try{await reader.cancel();}catch{}try{reader.releaseLock();}catch{}}
   state.loading=false;state.controller=null;
  }
 };
 save.onclick=event=>{
  event.preventDefault();
  if(!current()||state.sharing)return;
  if(state.fallback){
   // Reuse the existing private, same-origin native download path.
   const link=el('a');link.href=url+'&download=1';link.download=name;
   link.target=panelDownloadFrame();link.style.display='none';
   document.body.append(link);try{link.click();}finally{link.remove();}
   return;
  }
  if(!state.file){void prepare();return;}
  // Do not await a network request before sharing: iOS needs this tap.
  state.sharing=true;
  try{
   Promise.resolve(navigator.share({files:[state.file]})).then(()=>{
    label('Guardar','Puedes guardar el original nuevamente');
   }).catch(error=>{
    if(error?.name==='AbortError')label('Guardar','Compartir cancelado; puedes intentarlo otra vez');
    else if(current())alternative();
   }).finally(()=>{state.sharing=false;});
  }catch(error){state.sharing=false;if(error?.name!=='AbortError')alternative();}
 };
 label('Guardar','Guardar sin salir de la galería');
 // Only the currently opened small photo is prepared in advance; videos
 // start on request and large files use the native streaming download.
 if(supported&&m.kind==='photo'&&expected<=16*1024*1024)void prepare();
}
async function panelArchiveOpenMedia(item,m){
 if(!panelArchiveViewer){
  const d=el('dialog');d.id='panel-archive-viewer';d.className='panel-archive-viewer';
  const header=el('header');const close=panelArchiveButton('‹',()=>d.close(),'icon');close.setAttribute('aria-label','Cerrar archivo');
  const title=el('strong');title.id='panel-archive-viewer-title';
  const save=el('button','Guardar');save.type='button';save.id='panel-archive-viewer-save';save.className='panel-archive-save';header.append(close,title,save);
  const content=el('div');content.id='panel-archive-media';
  const detail=el('details');detail.className='panel-archive-caption';detail.append(el('summary','Caption y replies'));const text=el('div');text.id='panel-archive-caption-text';detail.append(text);
  d.append(header,content,detail);document.body.append(d);d.addEventListener('close',()=>{panelArchiveCancelSave();$('panel-archive-media').replaceChildren();$('panel-archive-caption-text').replaceChildren();});panelArchiveViewer=d;
 }
 const d=panelArchiveViewer,body=$('panel-archive-media'),detail=$('panel-archive-caption-text');
 $('panel-archive-viewer-title').textContent=new Date(m.date*1000).toLocaleDateString('es');
 const url=panelArchiveUrl('archive-file',item.id,m.id);panelArchiveBindSave($('panel-archive-viewer-save'),url,m);
 const visual=el(m.mime?.startsWith('video/')?'video':'img');if(visual.tagName==='VIDEO'){visual.controls=true;visual.playsInline=true;visual.preload='metadata';}else visual.alt=m.caption||m.name||'Foto';visual.src=url;
 body.replaceChildren(visual);detail.replaceChildren(el('p',m.caption||'Sin caption'));if(!d.open)d.showModal();
 let offset=0;
 const loadReplies=async()=>{
  const result=await api('archive-replies?id='+encodeURIComponent(item.id)+'&message='+m.id+'&offset='+offset);
  if(!d.open||!body.contains(visual))return;
  for(const reply of result.items||[]){const r=el('div');r.className='panel-archive-reply';r.append(el('strong',reply.sender||'Respuesta'),el('p',reply.text));detail.append(r);}
  if(result.next!=null){offset=result.next;const more=panelArchiveButton('Más respuestas',async()=>{more.remove();await loadReplies();});detail.append(more);}
 };
 await loadReplies();
}
function panelArchiveInit(me){
 panelArchiveAvailable=!!me?.archive_enabled&&!!me?.admin;if(!panelArchiveAvailable)return;
 const header=document.querySelector('.conversation>header');const b=panelArchiveButton('☁',panelArchiveConfigure,'icon panel-archive-toggle');b.id='panel-archive-toggle';b.hidden=true;
 if(header&&$('favorite-toggle'))$('favorite-toggle').after(b);
 const overview=document.querySelector('.accounts .overview-actions'),tools=document.querySelector('.chat-list .panel-tools');
 if(overview){const cloud=panelArchiveButton('☁ Nube',panelArchiveList,'panel-archive-list-btn');cloud.id='cloud-open';if($('favorites-open'))$('favorites-open').after(cloud);else overview.append(cloud);}
 if(tools){const cloud=panelArchiveButton('☁ Nube',panelArchiveList,'text-button');cloud.id='cloud-folder';if($('favorites-folder'))$('favorites-folder').after(cloud);else tools.append(cloud);}
 new MutationObserver(()=>{panelArchiveSyncButton();}).observe($('chat-title'),{childList:true,characterData:true,subtree:true});
 new MutationObserver(()=>panelArchiveSyncButton()).observe($('workspace'),{attributes:true,attributeFilter:['data-view']});
 panelArchiveRefresh().catch(()=>{});
}

panelCompactInit();
panelNativeViewerInit();

(async()=>{try{const token=location.hash.slice(1);if(token){history.replaceState(null,'',location.pathname);await api('login',{token});}const me=await api('me');panelThumbActor=String(me.actor||'');csrf=me.csrf;panelReviewer=!!me.reviewer;panelAdmin=!!me.admin;panelArchiveInit(me);panelNavInit();batchLimit=me.zip_limit||500;resumeKey='descargas-panel-resume:'+base+':'+me.actor;accountListKey='descargas-panel-accounts:'+base+':'+me.actor;$('locked').hidden=true;$('workspace').hidden=false;favoriteItems=[];accountFavoriteItems=[];hideFavoritesMenu();const restoredPages=restoreCachedAccounts();await loadAccounts();await resumePanel();while(accountsNext&&(panelAdmin||loadedAccountPages<restoredPages))await loadAccounts(true);schedulePendingChecks();accountListReady=true;queueAccountCache();resumeReady=true;queueResume();
 // Every fresh visit begins with an EMPTY name/query field and NO zombie job.
 // This deletes ONLY old search jobs/hits, never a linked Telegram session.
 clearAccountSearchView();
 await api('search-job-clear',{}).catch(e=>notice('Búsqueda previa no borrada: '+e.message));
 // Load small star bookmarks only after accounts and search are usable.
 refreshAccountFavorites().catch(()=>{});
 }catch(e){locked(e.message);}})();
})();
