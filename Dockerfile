FROM registry.cloudflare.com/083e42c1eb3c85cdb081ef5e13798ddd/web-galerias@sha256:6c683ab9c7181f7a599a720f22f6e29eb7afd340ac65f603af12e0c8cff2beb1
WORKDIR /app
COPY web_galerias/nube_import.py /app/web_galerias/nube_import.py
COPY web_galerias/nube-admin.js /app/web_galerias/nube-admin.js
RUN python -m py_compile web_galerias/nube_import.py
