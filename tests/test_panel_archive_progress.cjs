const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
for(const path of process.argv.slice(2)){
 const src=fs.readFileSync(path,'utf8');
 const fragment=src.slice(src.indexOf('function panelArchiveCount(n)'),src.indexOf('function panelArchiveTick()'));
 const ctx=vm.createContext({panelArchiveBytes:n=>n+'/bytes'});
 vm.runInContext(fragment,ctx);
 const b={id:'synthetic',photos:420,videos:96,gifs:0,files:516,scanned:518,bytes:970000000,options:{photos:true,videos:true,gifs:true},gallery_totals:{photos:900,videos:300,gifs:0,documents:100,approximate:[]}};
 assert.match(ctx.panelArchiveCounts(b),/420 de 900 fotos · 96 de 300 videos · 0 de 0 GIF/);
 assert.equal(ctx.panelArchiveProgress(b),'516 mensajes respaldados en R2 · 43 % respaldado');
 assert.equal(ctx.panelArchiveStatusText(b,'documents',0),'Archivos (documentos) en la galería: 100');
 assert.equal(ctx.panelArchiveProgress({...b,gallery_totals:{photos:900,videos:300,documents:100}}),'516 mensajes respaldados en R2 · Porcentaje por confirmar');
 assert.match(ctx.panelArchiveProgress({...b,gallery_totals:{...b.gallery_totals,videos:50}}),/Porcentaje por confirmar/);
 assert.match(ctx.panelArchiveCounts({...b,gallery_totals:{...b.gallery_totals,videos:50}}),/96 videos respaldados \(50 en la galería\)/);
 assert.match(ctx.panelArchiveProgress({...b,gallery_totals:{...b.gallery_totals,approximate:['gifs']}}),/≈ 43 %/);
 assert.equal(ctx.panelArchiveProgress({...b,options:{photos:true,videos:false,gifs:false}}),'516 mensajes respaldados en R2 · 46,6 % respaldado');
 assert.match(ctx.panelArchiveProgress({...b,options:{photos:true,videos:false,gifs:false},photos:999,gallery_totals:{photos:1000}}),/99,9 %/);
 assert.equal(ctx.panelArchiveStatusText({...b,gallery_totals:null},'documents',0),'');
 assert.doesNotMatch(src,/mensajes revisados/);
 console.log(path+': OK');
}
