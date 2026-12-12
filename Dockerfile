FROM registry.cloudflare.com/083e42c1eb3c85cdb081ef5e13798ddd/web-galerias@sha256:321b3be05dde4f890afbcf352f15a83912d699cd13b1e858b5d621036ff1702d
WORKDIR /app
COPY web_galerias/nube-admin.js /app/web_galerias/nube-admin.js
