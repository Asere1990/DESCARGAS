import { bindings, defineConfig, defineContainer, exports, triggers } from "cf/config";
const application=defineContainer({
  name:"web-galerias",
  image:{dockerfile:"./Dockerfile"},
  instanceType:"standard-2",
  maxInstances:1
});
export default defineConfig({
  accountId:"083e42c1eb3c85cdb081ef5e13798ddd",
  worker:{
    name:"web-galerias",entrypoint:"./cloudflare-entry.js",compatibilityDate:"2026-11-28",
    workersDev:true,previewUrls:false,observability:{enabled:true},
    exports:{AppContainer:exports.durableObject({storage:"sqlite",container:application})},
    env:{
      APP:bindings.durableObject({worker:"web-galerias",exportName:"AppContainer"}),
      CF_MIGRATION_MODE:bindings.text("staged"),
      GALERIAS_R2_BUCKET:bindings.text("galeria"),
      WG_PUBLIC_ORIGIN:bindings.text("https://web-galerias.asainz1990.workers.dev"),
      GALERIAS_MANUAL_UPLOAD_ORIGINS:bindings.text("https://web-galerias.asainz1990.workers.dev"),
      GALERIAS_PUBLIC:bindings.text("0"),
      GALERIAS_SYNC_ENABLED:bindings.text("0")
    },
    triggers:[triggers.scheduled({schedule:"*/2 * * * *"})]
  },containers:[application]
});
