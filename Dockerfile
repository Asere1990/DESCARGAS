FROM registry.cloudflare.com/083e42c1eb3c85cdb081ef5e13798ddd/web-galerias@sha256:9f66ece6ee0dd00ad10cf663cb44555e1856f5e55c5a0d34ce5f631432f380ea
WORKDIR /app
COPY web_galerias/nube_import.py /app/web_galerias/nube_import.py
COPY web_galerias/nube-admin.js /app/web_galerias/nube-admin.js
RUN python -m py_compile web_galerias/nube_import.py
