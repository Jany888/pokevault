FROM --platform=$BUILDPLATFORM node:20-alpine AS frontend-builder

WORKDIR /build

COPY frontend/package*.json ./
RUN npm ci

COPY VERSION /VERSION
COPY frontend/ ./

RUN cp public/robots-block.txt public/robots.txt && npm run build

FROM python:3.11-slim-bookworm

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
    ca-certificates gcc nginx-light tesseract-ocr tesseract-ocr-eng tesseract-ocr-jpn tesseract-ocr-kor tesseract-ocr-chi-sim tesseract-ocr-chi-tra tesseract-ocr-ind tesseract-ocr-deu tesseract-ocr-fra tesseract-ocr-spa tesseract-ocr-ita tesseract-ocr-por \
    && python3 -m venv /opt/venv \
    && rm -rf /var/lib/apt/lists/* /etc/nginx/sites-enabled/default

ENV PATH="/opt/venv/bin:$PATH"
ENV DATABASE_PATH="/app/db/pokevault.sqlite3"
ENV SSL_CERT_FILE="/etc/ssl/certs/ca-certificates.crt"

COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY VERSION /app/VERSION
COPY backend/ /app/
RUN python -m compileall -q -f *.py api services \
    && python -c "import json; from pathlib import Path; assert len(json.loads(Path('static/pokedex.json').read_text(encoding='utf-8'))) == 1025; assert all(isinstance(json.loads((Path('static') / name).read_text(encoding='utf-8')), dict) for name in ('pricecharting-artwork-index.json', 'pricecharting-prices.json', 'wc_collection_membership.json'))"
COPY --from=frontend-builder /build/dist /usr/share/nginx/html
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY frontend/docker-entrypoint.d/40-configure-public-mode.sh /usr/local/bin/configure-public-mode
COPY scripts/docker-entrypoint.sh /usr/local/bin/pokevault-entrypoint

RUN sed -i 's|http://backend:8000|http://127.0.0.1:8000|g' /etc/nginx/conf.d/default.conf \
    && sed -i '/^worker_processes /a worker_shutdown_timeout 10s;' /etc/nginx/nginx.conf \
    && sed -i 's/\r$//' /usr/local/bin/configure-public-mode /usr/local/bin/pokevault-entrypoint \
    && cp /usr/share/nginx/html/index.html /usr/share/nginx/html/index.html.template \
    && chmod +x /usr/local/bin/configure-public-mode /usr/local/bin/pokevault-entrypoint \
    && mkdir -p /app/db /app/backups /app/debug /app/data/auth /app/data/pokedex-images /app/data/card-images \
    /app/data/scan-uploads /app/data/scan-traces /app/data/fetch-logs /var/cache/nginx/images \
    && chown -R www-data:www-data /var/cache/nginx \
    && nginx -t

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=10s --start-period=300s --retries=3 \
    CMD ["/usr/local/bin/pokevault-entrypoint", "healthcheck"]

ENTRYPOINT ["/usr/local/bin/pokevault-entrypoint"]
CMD ["serve"]
