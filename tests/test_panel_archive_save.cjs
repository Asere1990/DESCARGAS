const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const {File}=require("node:buffer");
const source=fs.readFileSync("descargas_app/panel_web/app.js","utf8");
const begin=source.indexOf("// Saving a backed-up original must never navigate away");
const end=source.indexOf("async function panelArchiveOpenMedia",begin);
assert(begin>=0&&end>begin);
assert(source.includes("panelArchiveBindSave($('panel-archive-viewer-save'),url,m)"));
assert(source.includes("panelArchiveCancelSave();$('panel-archive-media')"));
const helper=source.slice(begin,end);
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function harness({bytes=4,share=true,canShare=true,shareError=null,mime="image/jpeg",declared=bytes}={}){
 let requests=0,shared=[],downloads=[],aborted=false;
 const context=vm.createContext({
  File,AbortController,Promise,Uint8Array,
  navigator:share?{canShare:()=>canShare,share:({files})=>{shared.push(files[0]);return shareError?Promise.reject(shareError):Promise.resolve();}}:{},
  fetch:async(url,options)=>{requests++;options.signal.addEventListener("abort",()=>{aborted=true});let read=false;return {
    ok:true,headers:{get:k=>k.toLowerCase()==="content-type"?mime:k.toLowerCase()==="content-length"?String(declared):null},
    body:{getReader:()=>({read:async()=>read?{done:true}:(read=true,{done:false,value:new Uint8Array(bytes)}),cancel:async()=>{},releaseLock:()=>{}})}
  };},
  el:()=>({style:{},click(){downloads.push({href:this.href,target:this.target,download:this.download})},remove(){}}),
  document:{body:{append(){}}},panelDownloadFrame:()=>"panel-file-download-frame"
 });
 vm.runInContext(helper,context);
 const button={};
 const click=()=>{let prevented=false;button.onclick({preventDefault(){prevented=true}});assert(prevented)};
 return {button,click,bind:m=>context.panelArchiveBindSave(button,"/api/archive-file?id=1",m),close:()=>context.panelArchiveCancelSave(),get requests(){return requests},get shared(){return shared},get downloads(){return downloads},get aborted(){return aborted}};
}
(async()=>{
 const photo={name:"foto.jpg",mime:"image/jpeg",kind:"photo",size:4};
 let h=harness();h.bind(photo);assert.equal(h.requests,1);await settle();assert.equal(h.button.textContent,"Guardar");h.click();assert.equal(h.shared.length,1);assert.equal(h.shared[0].size,4);assert.equal(h.shared[0].type,"image/jpeg");assert.equal(h.shared[0].name,"foto.jpg");await settle();assert.equal(h.downloads.length,0);
 h=harness({shareError:{name:"AbortError"}});h.bind(photo);await settle();h.click();await settle();assert.equal(h.button.textContent,"Guardar");assert.equal(h.downloads.length,0);
 h=harness({share:false});h.bind(photo);h.click();assert.equal(h.requests,0);assert.deepEqual(h.downloads,[{href:"/api/archive-file?id=1&download=1",target:"panel-file-download-frame",download:"foto.jpg"}]);
 h=harness({bytes:3,declared:4});h.bind(photo);await settle();assert.equal(h.button.textContent,"Descargar");h.click();assert.equal(h.shared.length,0);assert.equal(h.downloads.length,1);
 h=harness();h.bind(photo);h.close();await settle();assert.equal(h.aborted,true);h.click();assert.equal(h.shared.length,0);assert.equal(h.downloads.length,0);
 h=harness({mime:"video/mp4"});h.bind({name:"video.mp4",mime:"video/mp4",kind:"video",size:4});assert.equal(h.requests,0);h.click();await settle();h.click();assert.equal(h.shared.length,1);assert.equal(h.shared[0].type,"video/mp4");
 h=harness();h.bind({...photo,size:256*1024*1024});h.click();assert.equal(h.requests,0);assert.equal(h.downloads.length,1);
 h=harness({shareError:{name:"NotAllowedError"}});h.bind(photo);await settle();h.click();await settle();assert.equal(h.button.textContent,"Descargar");assert.equal(h.downloads.length,0);h.click();assert.equal(h.downloads.length,1);
 console.log("8 archive save scenarios passed (sharing, cancellation, fallback, truncated file, close, video, large file, denied share).");
})().catch(e=>{console.error(e);process.exit(1)});
