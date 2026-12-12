FROM registry.cloudflare.com/083e42c1eb3c85cdb081ef5e13798ddd/web-galerias@sha256:bfbc8397fa6d18d0308042c3e6913f3eb557efaf33ffc670fd1d5614495feb35
WORKDIR /app
COPY web_galerias/nube_import.py /app/web_galerias/nube_import.py
RUN python -m py_compile /app/web_galerias/nube_import.py
