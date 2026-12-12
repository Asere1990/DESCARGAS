/* Shared, self-contained NUBE panel. CUBAVISIÓN embeds mountNube.toString(). */
function mountNube(root, adapter) {
  if (!root || !["sources","folders","jobs","start","control","openFolder"].every(k=>typeof adapter?.[k]==="function")) throw new TypeError("NUBE adapter not connected");
  const doc=root.ownerDocument;
  const el=(tag,value,cl)=>{const x=doc.createElement(tag);if(value!=null)x.textContent=value;if(cl)x.className=cl;return x;};
  const btn=(value,cl)=>{const x=el("button",value,cl);x.type="button";return x;};
  const field=(title,control)=>{const x=el("label",null,"nube-field");control.setAttribute("aria-label",title);x.append(el("span",title),control);return x;};
  const status=()=>{const x=el("p",null,"nube-note");x.setAttribute("role","status");return x;};
  const option=(label,value)=>{const x=el("option",label);x.value=value;return x;};
  const split=(name,cl)=>{const x=el("div",null,"nube-row "+(cl||""));x.append(el("strong",name));return x;};
  const box=el("section");box.setAttribute("data-nube-ui","");box.setAttribute("aria-label","NUBE");
  const style=el("style",`
[data-nube-ui]{margin:16px 0;padding:16px;background:#f3f4f6;border:1px solid #d2d8df;border-radius:16px;color:#202833;text-align:left;font:400 15px/1.4 system-ui,sans-serif;min-width:0;max-width:100%;box-sizing:border-box;overflow-wrap:anywhere}
[data-nube-ui] *{box-sizing:border-box}
[data-nube-ui] h3,[data-nube-ui] h4,[data-nube-ui] p{margin:0;color:inherit;max-width:none}
[data-nube-ui] h3{font-size:21px;margin-bottom:4px}
[data-nube-ui] h4{font-size:16px}
[data-nube-ui] .nube-note{font-size:13px;color:#4b5b70;margin:6px 0;line-height:1.38}
[data-nube-ui] .nube-block{border-top:1px solid #d7dde5;padding-top:12px;margin-top:12px;min-width:0}
[data-nube-ui] .nube-grid{display:grid;gap:9px;grid-template-columns:minmax(0,1fr);align-items:end}
@media (min-width:660px){[data-nube-ui] .nube-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
[data-nube-ui] .nube-field{display:grid;gap:3px;color:#354155;text-transform:none;font-size:13px;margin:0;min-width:0;text-align:left}
[data-nube-ui] button,[data-nube-ui] select,[data-nube-ui] input[type=search]{font:500 16px/1.25 system-ui,sans-serif;min-height:44px;padding:8px 10px;color:#192b3d;background:#fff;border:1px solid #aab8c8;border-radius:9px;box-shadow:none;margin:0;text-align:left;letter-spacing:normal;text-transform:none}
[data-nube-ui] input[type=search],[data-nube-ui] select{min-width:0;width:100%;max-width:100%}
[data-nube-ui] button{cursor:pointer;text-align:center;white-space:normal}
[data-nube-ui] button:disabled,[data-nube-ui] select:disabled,[data-nube-ui] input:disabled{opacity:.57;cursor:default}
[data-nube-ui] button:focus-visible,[data-nube-ui] input:focus-visible,[data-nube-ui] select:focus-visible,[data-nube-ui] summary:focus-visible{outline:2px solid #1756a3;outline-offset:2px}
[data-nube-ui] .nube-add,[data-nube-ui] .nube-start{display:block;width:100%;margin-top:8px;font-weight:700}
[data-nube-ui] .nube-start{background:#1657a6;border-color:#1657a6;color:#fff;min-height:48px}
[data-nube-ui] .nube-consent{display:flex;align-items:flex-start;gap:8px;margin:10px 0 8px;font-size:14px;color:inherit;text-transform:none}
[data-nube-ui] .nube-consent input{appearance:auto;width:20px;height:20px;margin:1px 0 0;flex:0 0 20px;accent-color:#1657a6}
[data-nube-ui] summary{font-weight:650;cursor:pointer;min-height:44px;padding:11px 1px}
[data-nube-ui] .nube-list{display:grid;gap:6px;max-height:320px;overflow:auto;overscroll-behavior:contain}
[data-nube-ui] .nube-card{background:#fff;border:1px solid #d9e0e9;border-radius:10px;padding:10px;min-width:0}
[data-nube-ui] .nube-row{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
[data-nube-ui] .nube-row strong{flex:1 1 160px;min-width:0}
[data-nube-ui] .nube-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
[data-nube-ui] .nube-actions button,[data-nube-ui] .nube-quiet{font-size:14px}
[data-nube-ui] .nube-folder{color:#174e8c;border-color:#90aecf;font-weight:650}
[data-nube-ui] [hidden]{display:none!important}
`);
  const system=el("select");
  for(const label of ["DATOS","DESCARGAS"])system.append(option(label,label.toLowerCase()));
  const search=el("input");search.type="search";search.placeholder="Nombre del grupo o canal";search.autocomplete="off";
  const source=el("select"),folder=el("select"),reload=btn("Actualizar catálogo","nube-quiet");
  const fields=el("div",null,"nube-grid");
  fields.append(field("Origen",system),field("Buscar grupo o canal",search),field("Grupo o canal",source),field("Carpeta de destino",folder));
  const add=btn("Añadir a la lista","nube-add"),catalogNotice=status();
  const pick=el("div",null,"nube-block");pick.append(fields,add,catalogNotice,reload);
  const planned=el("details"),summary=el("summary"),draftList=el("div",null,"nube-list");
  planned.append(summary,draftList);planned.hidden=true;
  const consent=el("input");consent.type="checkbox";
  const permission=el("label",null,"nube-consent");permission.append(consent,doc.createTextNode("Tengo permiso para publicar el contenido seleccionado en estas carpetas."));
  const start=btn("Iniciar transferencias","nube-start"),startNotice=status();
  const startResult=status();
  const ready=el("div",null,"nube-block");ready.append(planned,permission,start,startNotice,startResult);
  const transfers=el("section",null,"nube-block"),jobsHeader=split("Transferencias NUBE");
  const jobReload=btn("Actualizar estado","nube-quiet"),jobNote=status(),jobList=el("div",null,"nube-list"),more=btn("Mostrar más transferencias","nube-quiet");
  jobsHeader.firstChild.setAttribute("role","heading");jobsHeader.firstChild.setAttribute("aria-level","4");
  more.hidden=true;jobsHeader.append(jobReload);transfers.append(jobsHeader,jobNote,jobList,more);
  box.append(style,el("h3","☁ NUBE"),el("p","Elige un respaldo y una carpeta. Puedes añadir el mismo grupo a varias carpetas.", "nube-note"),pick,ready,transfers);
  root.append(box);

  const MAX=50, pending=new Map(), drafts=new Map();
  const tuple=(system,archive,folder)=>JSON.stringify([system,archive,folder]);
  const normalized=v=>String(v??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
  let disposed=false,loading=false,busy=false,loadToken=0,jobToken=0,groups=[],folders=[],jobs=[],known=false,jobLimit=10,jobTimer,lastRendered="";
  const stateLabels={active:"En seguimiento",paused:"En pausa",stopped:"Detenida",disconnected:"Desconectada",authorization:"Sin autorización",unavailable:"Sin autorización"};
  const actionLabels={pause:"Pausar",resume:"Reanudar",stop:"Detener",disconnect:"Desconectar"};
  const records=list=>Array.isArray(list)?list.filter(x=>x?.id!=null).map(x=>({id:String(x.id),name:String(x.name||"Sin nombre")})):[];
  const number=n=>Number(n||0).toLocaleString("es");
  function updateButtons(){
    const count=drafts.size;
    const duplicate=drafts.has(tuple(system.value,source.value,folder.value));
    add.disabled=busy||loading||!source.value||!folder.value||duplicate||count>=MAX;
    add.textContent=duplicate?"Ya está en la lista":"Añadir a la lista";
    start.disabled=busy||!count||!consent.checked;
    start.textContent=busy?"Iniciando…":count===0?"Iniciar transferencias":"Iniciar "+count+(count===1?" transferencia":" transferencias");
    system.disabled=consent.disabled=busy;search.disabled=source.disabled=folder.disabled=busy||loading;reload.disabled=busy||loading;
    if(!busy)startNotice.textContent=!count?"Añade al menos un grupo y su carpeta.":!consent.checked?"Confirma el permiso para activar el botón.":"";
  }
  function drawSources(preferred=source.value){
    const matches=groups.filter(x=>normalized(x.name).includes(normalized(search.value)));
    source.replaceChildren(option("Selecciona un grupo",""),...matches.map(x=>option(x.name,x.id)));
    if(matches.some(x=>x.id===preferred))source.value=preferred;
    if(!loading)catalogNotice.textContent=matches.length===groups.length
      ?(groups.length?groups.length+(groups.length===1?" respaldo disponible.":" respaldos disponibles."):"No hay respaldos disponibles en este origen.")
      :matches.length+" de "+groups.length+" respaldos.";
    updateButtons();
  }
  async function loadCatalog(switching=false){
    const token=++loadToken,s=system.value,oldSource=switching?"":source.value,oldFolder=folder.value;
    if(switching)search.value="";
    loading=true;catalogNotice.textContent="Consultando respaldos…";updateButtons();
    try{
      const [g,f]=await Promise.all([adapter.sources(s),adapter.folders()]);
      if(disposed||token!==loadToken)return;
      if(!Array.isArray(g)||!Array.isArray(f))throw Error();
      groups=records(g);folders=records(f);
      folder.replaceChildren(option("Selecciona una carpeta",""),...folders.map(x=>option(x.name,x.id)));
      if(folders.some(x=>x.id===oldFolder)&&!switching)folder.value=oldFolder;
      loading=false;drawSources(oldSource);
      if(!folders.length)catalogNotice.textContent+=" No hay carpetas de destino disponibles.";
    }catch{
      if(disposed||token!==loadToken)return;
      groups=[];folders=[];folder.replaceChildren(option("Carpetas no disponibles",""));
      loading=false;drawSources("");catalogNotice.textContent="No se pudo consultar el catálogo. Usa Actualizar catálogo.";
    }
  }
  function drawDrafts(){
    draftList.replaceChildren();planned.hidden=!drafts.size;
    summary.textContent=drafts.size+(drafts.size===1?" transferencia preparada":" transferencias preparadas");
    for(const [k,d] of drafts){
      const card=el("div",null,"nube-card nube-row");
      const details=el("div");details.append(el("strong",d.name),el("p",d.system.toUpperCase()+" → "+d.target,"nube-note"));
      const remove=btn("Quitar","nube-quiet");remove.disabled=busy;
      remove.setAttribute("aria-label","Quitar "+d.name+" de "+d.target);
      remove.onclick=()=>{drafts.delete(k);consent.checked=false;startResult.textContent="";drawDrafts();};
      card.append(details,remove);draftList.append(card);
    }
    updateButtons();
  }
  add.onclick=()=>{
    if(add.disabled)return;
    const chosen=groups.find(x=>x.id===source.value),target=folders.find(x=>x.id===folder.value);
    if(!chosen||!target)return;
    const x={system:system.value,archive:chosen.id,folder:target.id,name:chosen.name,target:target.name};
    drafts.set(tuple(x.system,x.archive,x.folder),x);folder.value="";
    consent.checked=false;startResult.textContent="";planned.open=drafts.size<=3;drawDrafts();
  };
  const showJobsMessage=msg=>{jobNote.textContent=msg;};
  function drawJobs(force=false){
    const stamp=JSON.stringify([jobs.slice(0,jobLimit),folders,jobLimit,known]);
    if(stamp===lastRendered&&!force)return;lastRendered=stamp;
    jobList.replaceChildren();more.hidden=jobs.length<=jobLimit;
    if(!jobs.length)return;
    for(const j of jobs.slice(0,jobLimit)){
      const item=el("article",null,"nube-card");
      const dest=String(j.folder_name||folders.find(f=>String(j.folder)===f.id)?.name||"Carpeta no disponible");
      const imported=Number(j.imported||0),discovered=Number(j.total??imported+Number(j.pending||0)+Number(j.unsupported||0));
      const retrying=Number(j.retrying??j.failed??0),skipped=Number(j.unsupported||0);
      let state=stateLabels[j.state]||"Estado pendiente";
      if(j.state==="active")state=(imported+skipped<discovered||Number(j.scan_pending)>0)?"Copiando":"Al día · seguimiento activo";
      item.append(el("strong",String(j.name||"Respaldo")),
        el("p",String(j.system||"").toUpperCase()+" → "+dest,"nube-note"),
        el("p",state+" · "+number(imported)+" copiados"+(discovered?" de "+number(discovered)+" detectados":"")+
          (retrying?" · "+number(retrying)+" por reintentar":"")+
          (skipped?" · "+number(skipped)+" no admitidos":"")));
      if(j.error)item.append(el("p",String(j.error).slice(0,180),"nube-note"));
      const controls=el("div",null,"nube-actions");
      if(j.folder&&j.folder_available!==false){
        const open=btn("Abrir carpeta","nube-folder");
        open.onclick=async()=>{try{await adapter.openFolder(String(j.folder));}catch{showJobsMessage("No se pudo abrir la carpeta de destino.");}};
        controls.append(open);
      }
      for(const [action,title] of Object.entries(actionLabels)){
        if(!(j.actions||[]).includes(action))continue;
        const button=btn(title);button.disabled=pending.has(j.id);
        button.onclick=async()=>{
          if(pending.has(j.id))return;
          if(action==="disconnect"&&!window.confirm("¿Desconectar esta transferencia? Lo que ya se copió se queda en la carpeta."))return;
          pending.set(j.id,action);drawJobs(true);
          let ok=false;
          try{await adapter.control({id:String(j.id),action});ok=true;}
          catch{showJobsMessage("No se pudo confirmar el cambio.");}
          finally{pending.delete(j.id);if(!disposed){if(ok)await loadJobs();drawJobs(true);}}
        };controls.append(button);
      }
      item.append(controls);jobList.append(item);
    }
  }
  async function loadJobs(){
    if(disposed)return;
    clearTimeout(jobTimer);const token=++jobToken;jobReload.disabled=true;
    try{
      const value=await adapter.jobs();
      if(disposed||token!==jobToken)return;
      if(!Array.isArray(value))throw Error();
      jobs=value;known=true;drawJobs();if(!jobNote.textContent.startsWith("No se pudo abrir"))showJobsMessage(jobs.length?jobs.length+(jobs.length===1?" transferencia registrada.":" transferencias registradas."):"Todavía no hay transferencias.");
    }catch{if(!disposed&&token===jobToken)showJobsMessage("No se pudo actualizar el estado. Usa Actualizar estado.");}
    finally{if(!disposed&&token===jobToken){
      jobReload.disabled=false;
      if(jobs.some(x=>x.state==="active")||!known)jobTimer=setTimeout(()=>{if(!doc.hidden&&box.getClientRects().length)loadJobs();else jobTimer=setTimeout(whenVisible,15000);},15000);
    }}
  }
  function whenVisible(){if(disposed)return;if(!doc.hidden&&box.getClientRects().length)loadJobs();else jobTimer=setTimeout(whenVisible,15000);}
  start.onclick=async()=>{
    if(start.disabled)return;
    busy=true;startResult.textContent="";startNotice.textContent="Registrando transferencias…";drawDrafts();
    const batches=new Map();
    for(const [k,x] of drafts){if(!batches.has(x.system))batches.set(x.system,[]);batches.get(x.system).push([k,x]);}
    let created=0,existing=0;const failed=[];
    await Promise.all([...batches].map(async([origin,set])=>{
      try{
        const result=await adapter.start({system:origin,items:set.map(([,x])=>({archive:x.archive,folder:x.folder})),publication_authorized:true});
        if(result?.ok!==true)throw Error();
        const count=Number(result.created??set.length);
        created+=Number.isSafeInteger(count)?count:set.length;existing+=Math.max(0,set.length-count);
        for(const [k] of set)drafts.delete(k);
      }catch{failed.push(origin.toUpperCase());}
    }));
    if(disposed)return;
    busy=false;consent.checked=false;drawDrafts();
    const msg=[created?created+(created===1?" transferencia iniciada.":" transferencias iniciadas."):"",
      existing?existing+(existing===1?" ya estaba registrada.":" ya estaban registradas.")+" Usa Reanudar si están detenidas.":"",
      failed.length?"No se confirmó el inicio desde "+failed.join(" y ")+". Revisa Transferencias antes de reintentar.":""].filter(Boolean).join(" ");
    startResult.textContent=msg;
    if(created||existing){transfers.setAttribute("tabindex","-1");transfers.focus({preventScroll:true});transfers.scrollIntoView({block:"nearest"});}
    await loadJobs();
  };
  consent.onchange=()=>{startResult.textContent="";updateButtons();};
  search.oninput=()=>drawSources();source.onchange=folder.onchange=updateButtons;
  reload.onclick=()=>loadCatalog();system.onchange=()=>loadCatalog(true);
  jobReload.onclick=loadJobs;more.onclick=()=>{jobLimit+=10;drawJobs(true);};
  drawDrafts();loadCatalog();loadJobs();
  return ()=>{disposed=true;loadToken++;jobToken++;clearTimeout(jobTimer);box.remove();};
}

window.GalleryNube={dispose:null,loading:false,generation:0,async refreshed(api){
  const root=document.getElementById("wgNubeRoot");if(!root||this.dispose||this.loading)return;
  const g=++this.generation;this.loading=true;
  try {
    const config=await api("admin-nube-config");if(config.enabled!==true||g!==this.generation)return;
    const list=async (path,data={})=>(await api("admin-nube-"+path,data)).items;
    const openNubeFolder=async id=>{
      // The existing admin folder browser, without changing non-NUBE UI.
      const f=S.admin?.folders?.find(x=>String(x.id)===id&&x.active);
      if(!f)throw Error("Carpeta no disponible");
      S.returnFromAdmin=true;
      await openFolder({id:f.id,name:f.public_name||f.name,photos:f.visible_photos,videos:f.visible_videos});
    };
    this.dispose=mountNube(root,{sources:system=>list("sources",{system}),folders:()=>list("folders"),jobs:()=>list("jobs"),start:data=>api("admin-nube-start",data),control:data=>api("admin-nube-control",data),openFolder:openNubeFolder});
  }catch{}finally{if(g===this.generation)this.loading=false;}
},hide(){++this.generation;this.loading=false;if(this.dispose){this.dispose();this.dispose=null;}}};
