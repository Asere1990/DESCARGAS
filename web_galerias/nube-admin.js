(()=>{
/* Isolated NUBE administration component.
 * No global listeners, background work, or changes to existing uploads.
 * Mount only after the host provides a working, authenticated NUBE adapter.
 */
function mountNube(root, adapter) {
  if (!root || !adapter || !["sources","folders","jobs","start","control"].every(k=>typeof adapter[k]==="function")) {
    throw new TypeError("NUBE adapter not connected");
  }
  const make=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
  const box=make("section");
  box.setAttribute("aria-label","NUBE");
  Object.assign(box.style,{background:"#f3f4f6",border:"1px solid #cbd5e1",borderRadius:"12px",padding:"14px",color:"#20242b",margin:"16px 0"});
  const header=make("h3","☁ NUBE");
  const desc=make("p","Importa archivos respaldados y autorizados en la nube. No modifica las otras herramientas de subida.");
  const sourceLabel=make("label","Origen");
  const source=make("select");source.setAttribute("aria-label","Origen");
  for(const [value,title] of [["datos","DATOS"],["descargas","DESCARGAS"]]){
    const opt=make("option",title);opt.value=value;source.append(opt);
  }
  sourceLabel.append(source);
  const refresh=make("button","Actualizar grupos");refresh.type="button";
  const list=make("div");
  const status=make("p");status.setAttribute("role","status");status.setAttribute("aria-live","polite");
  const consent=make("input");consent.type="checkbox";
  const consentLabel=make("label");consentLabel.append(consent,document.createTextNode(" Confirmo que tengo permiso para publicar el contenido seleccionado en las carpetas de destino."));
  const start=make("button","Iniciar");start.type="button";start.disabled=true;
  const jobsTitle=make("h4","Importaciones NUBE");
  const jobs=make("div");
  box.append(header,desc,sourceLabel,refresh,list,consentLabel,start,status,jobsTitle,jobs);
  root.append(box);
  let disposed=false,revision=0,busy=false,entries=[],selected=new Map(),timer=null;
  const show=text=>{if(!disposed)status.textContent=text;};
  function sync(){start.disabled=disposed||busy||!consent.checked||selected.size===0||[...selected.values()].some(v=>!v);}
  function clear(){selected.clear();entries=[];list.replaceChildren();consent.checked=false;sync();}
  consent.addEventListener("change",sync);
  async function load(){
    const version=++revision,system=source.value;clear();refresh.disabled=true;
    show("Consultando grupos autorizados…");
    try{
      const [groups,folders]=await Promise.all([adapter.sources(system),adapter.folders()]);
      if(disposed||version!==revision)return;
      if(!Array.isArray(groups)||!Array.isArray(folders))throw Error("Respuesta inválida");
      entries=groups.filter(g=>g&&g.id!=null);
      for(const item of entries){
        const id=String(item.id),row=make("div");
        Object.assign(row.style,{padding:"10px 0",borderBottom:"1px solid #d1d5db"});
        const choose=make("input");choose.type="checkbox";
        const name=make("label");name.append(choose,document.createTextNode(" "+String(item.name||"Grupo")));
        const folder=make("select");folder.disabled=true;folder.setAttribute("aria-label","Carpeta de destino de "+String(item.name||"grupo"));
        const empty=make("option","Seleccionar carpeta");empty.value="";folder.append(empty);
        for(const f of folders){if(f&&f.id!=null){const option=make("option",String(f.name||"Carpeta"));option.value=String(f.id);folder.append(option);}}
        choose.addEventListener("change",()=>{folder.disabled=!choose.checked;if(choose.checked)selected.set(id,folder.value);else selected.delete(id);sync();});
        folder.addEventListener("change",()=>{if(choose.checked)selected.set(id,folder.value);sync();});
        row.append(name,folder);list.append(row);
      }
      show(entries.length?entries.length+" grupos disponibles.":"No hay grupos autorizados disponibles.");
    }catch(e){if(!disposed&&version===revision)show("No se pudieron consultar los grupos.");}
    finally{if(!disposed&&version===revision){refresh.disabled=false;sync();}}
  }
  refresh.addEventListener("click",load);source.addEventListener("change",load);
  start.addEventListener("click",async()=>{
    if(start.disabled)return;
    busy=true;sync();source.disabled=true;refresh.disabled=true;
    const items=[...selected].map(([archive,folder])=>({archive,folder}));
    try{await adapter.start({system:source.value,items,publication_authorized:true});clear();show("Solicitud aceptada. Consulta su estado.");await loadJobs();}
    catch(e){show("No se pudo iniciar. Comprueba el estado antes de reintentar.");}
    finally{busy=false;source.disabled=false;refresh.disabled=false;sync();}
  });
  async function loadJobs(){
    if(disposed)return;
    try{
      const items=await adapter.jobs();
      if(disposed)return;
      if(!Array.isArray(items))throw Error("Respuesta inválida");
      jobs.replaceChildren();
      for(const item of items){
        const row=make("div");
        const label=make("p",String(item.name||"Importación")+" · "+String(item.state||"Sin estado")+" · "+Number(item.imported||0).toLocaleString("es")+" incorporados");
        row.append(label);
        const actions=Array.isArray(item.actions)?item.actions:[];
        for(const [action,title] of [["pause","Pausar"],["resume","Reanudar"],["stop","Detener"],["disconnect","Desconectar"]]){
          if(!actions.includes(action))continue;
          const button=make("button",title);button.type="button";
          button.addEventListener("click",async()=>{
            button.disabled=true;
            try{await adapter.control({id:String(item.id),action});await loadJobs();}
            catch(e){show("No se confirmó el cambio. Actualiza el estado.");button.disabled=false;}
          });row.append(button);
        }
        jobs.append(row);
      }
      if(!items.length)jobs.append(make("p","No hay importaciones NUBE."));
    }catch(e){if(!disposed)jobs.replaceChildren(make("p","Estado no disponible."));}
  }
  async function poll(){await loadJobs();if(!disposed)timer=setTimeout(poll,10000);}
  load();poll();
  return ()=>{disposed=true;revision++;clearTimeout(timer);box.remove();};
}

 const root=document.getElementById("wgNubeRoot");if(!root)return;
 let dispose=null;
 function sync(){
   const visible=root.getClientRects().length>0;
   if(!visible){if(dispose){dispose();dispose=null;}return;}
   if(dispose||typeof api!=="function")return;
   const list=async(op,data)=>(await api("admin-nube-"+op,data)).items||[];
   dispose=mountNube(root,{sources:system=>list("sources",{system}),folders:()=>list("folders"),jobs:()=>list("jobs"),start:data=>api("admin-nube-start",data),control:data=>api("admin-nube-control",data)});
 }
 const observer=new MutationObserver(sync);
 for(let node=root;node;node=node.parentElement)observer.observe(node,{attributes:true,attributeFilter:["class","hidden","style"]});
 sync();
 window.addEventListener("pagehide",()=>{observer.disconnect();if(dispose)dispose();},{once:true});
})();