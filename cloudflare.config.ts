import { bindings, defineConfig, defineContainer, exports, triggers } from "cf/config";
function requiredBuildValue(name:string):string {
  const value=process.env[name];
  if(value===undefined)throw new Error("Missing preserved build variable: "+name);
  return value;
}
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
    workersDev:false,previewUrls:false,observability:{enabled:true},
    exports:{AppContainer:exports.durableObject({storage:"sqlite",container:application})},
    env:{
      CLOUD_ID:bindings.secret(),
      CLOUD_SECRET:bindings.secret(),
      CUBANITAS_BRIDGE_SECRET:bindings.secret(),
      DATABASE_URL:bindings.secret(),
      DATOS_DB:bindings.secret(),
      DATOS_KEY:bindings.secret(),
      DESCARGAS_SESSION_KEY:bindings.secret(),
      GALERIAS_STRIPE_WEBHOOK_SECRET:bindings.secret(),
      PASSWORD:bindings.secret(),
      TOKEN_NUEVO:bindings.secret(),
      TOKEN_WEB:bindings.secret(),
      APP:bindings.durableObject({worker:"web-galerias",exportName:"AppContainer"}),
      CF_MIGRATION_MODE:bindings.text("live"),
      CLOUD_R2:bindings.text(requiredBuildValue("WG_BUILD_CLOUD_R2")),
      GALERIAS_PAYMENT_TEST_UIDS:bindings.text(requiredBuildValue("WG_BUILD_GALERIAS_PAYMENT_TEST_UIDS")),
      GALERIAS_STRIPE_PRICE_ID:bindings.text("price_1UaHxOKjV2vzEefKTAdGJZej"),
      GALERIAS_STRIPE_PAYMENT_LINK_ID:bindings.text("plink_1UaHxeKjV2vzEefKyFVwXM99"),
      GALERIAS_STRIPE_PAYMENT_LINK_URL:bindings.text("https://buy.stripe.com/28EeVe4Dmfzq42Xbf01B60i"),
      GALERIAS_PLUS_PRICE:bindings.text("price_1Ub0KuKjV2vzEefKXkj5t1bF"),
      GALERIAS_PLUS_LINK:bindings.text("plink_1Ub0L3KjV2vzEefK47bPdXt2"),
      GALERIAS_PLUS_URL:bindings.text("https://buy.stripe.com/14A00k6Lu3QI2YTdn81B60j"),
      CUBANITAS_BRIDGE_URL:bindings.text("https://customer-service-uimy.onrender.com/cubanitas/bridge"),
      WG_CUTOVER_CONFIRMED:bindings.text("1"),
      GALERIAS_PRIORITY_PARALLEL:bindings.text("4"),
      GALERIAS_SYNC_BATCH_FILES:bindings.text("3"),
      GALERIAS_SYNC_DELAY_SECONDS:bindings.text("35"),
      GALERIAS_MAX_BACKUP_MB:bindings.text("128"),
      GALERIAS_VERIFIED_PAID_RECOVERY:bindings.text(""),
      GALERIAS_R2_BUCKET:bindings.text("galeria"),
      WG_PUBLIC_ORIGIN:bindings.text("https://galerias.cubanas.net"),
      GALERIAS_MANUAL_UPLOAD_ORIGINS:bindings.text("https://galerias.cubanas.net"),
      GALERIAS_PUBLIC:bindings.text("1"),
      GALERIAS_SYNC_ENABLED:bindings.text("1")
    },
    triggers:[triggers.scheduled({schedule:"*/2 * * * *"})]
  },containers:[application]
});
