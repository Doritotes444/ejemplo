# Dockerfile — Kairo POS & Inventario (Frontend SPA + Backend SQLite3 ACID bajo el mismo origen)
FROM python:3.11-slim

WORKDIR /srv/kairo

# Copiar código fuente (Frontend Vanilla + Backend Python Stdlib)
COPY . /srv/kairo

# Crear directorio para el volumen persistente de la base de datos SQLite WAL
RUN mkdir -p /data

ENV HOST=0.0.0.0
ENV PORT=8080
ENV KAIRO_DB_PATH=/data/kairo_pos.sqlite3
ENV PYTHONUNBUFFERED=1

VOLUME ["/data"]
EXPOSE 8080

# Healthcheck nativo verificando SQLite WAL y migraciones aplicadas
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/health')" || exit 1

CMD ["python3", "backend/server.py"]
