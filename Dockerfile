FROM registry.cloudflare.com/083e42c1eb3c85cdb081ef5e13798ddd/web-galerias@sha256:f5cbe76433ff80f0637e477bd3e366a75299b743701fe69548cdd7d663a643b6
WORKDIR /app
COPY web_galerias/nube_import.py /app/web_galerias/nube_import.py
COPY web_galerias/nube-admin.js /app/web_galerias/nube-admin.js
COPY web_galerias/admin.py /app/web_galerias/admin.py
COPY web_galerias/app.py /app/web_galerias/app.py
COPY web_galerias/index.html /app/web_galerias/index.html
COPY web_galerias/app.js /app/web_galerias/app.js
COPY tests/test_wg_nube_import.py /app/tests/test_wg_nube_import.py
RUN python -m py_compile web_galerias/nube_import.py web_galerias/admin.py web_galerias/app.py && python -m unittest discover -s tests -p test_wg_nube_import.py -v
