FROM python:3.12-slim-bookworm
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
COPY . /app
RUN pip install --no-cache-dir -r requirements.txt && python -m compileall -q web_galerias descargas_app galerias_standalone.py gallery_migration_runtime.py
EXPOSE 10000
CMD ["python","gallery_migration_runtime.py"]
