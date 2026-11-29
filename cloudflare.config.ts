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
      CLOUD_R2:bindings.text("https://083e42c1eb3c85cdb081ef5e13798ddd.r2.cloudflarestorage.com"),
      GALERIAS_STRIPE_PRICE_ID:bindings.text("price_1UaHxOKjV2vzEefKTAdGJZej"),
      GALERIAS_STRIPE_PAYMENT_LINK_ID:bindings.text("plink_1UaHxeKjV2vzEefKyFVwXM99"),
      GALERIAS_STRIPE_PAYMENT_LINK_URL:bindings.text("https://buy.stripe.com/28EeVe4Dmfzq42Xbf01B60i"),
      GALERIAS_PLUS_PRICE:bindings.text("price_1Ub0KuKjV2vzEefKXkj5t1bF"),
      GALERIAS_PLUS_LINK:bindings.text("plink_1Ub0L3KjV2vzEefK47bPdXt2"),
      GALERIAS_PLUS_URL:bindings.text("https://buy.stripe.com/14A00k6Lu3QI2YTdn81B60j"),
      CUBANITAS_BRIDGE_URL:bindings.text("https://customer-service-uimy.onrender.com/cubanitas/bridge"),
      WG_CUTOVER_CONFIRMED:bindings.text("0"),
      GALERIAS_PRIORITY_PARALLEL:bindings.text("4"),
      GALERIAS_R2_BUCKET:bindings.text("galeria"),
      WG_PUBLIC_ORIGIN:bindings.text("https://web-galerias.asainz1990.workers.dev"),
      GALERIAS_MANUAL_UPLOAD_ORIGINS:bindings.text("https://web-galerias.asainz1990.workers.dev"),
      GALERIAS_PUBLIC:bindings.text("0"),
      GALERIAS_SYNC_ENABLED:bindings.text("0")
    },
    triggers:[triggers.scheduled({schedule:"*/2 * * * *"})]
  },containers:[application]
});
