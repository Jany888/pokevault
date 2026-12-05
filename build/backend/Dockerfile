FROM python:3.11-slim-bookworm

LABEL org.opencontainers.image.source="https://github.com/Git-Romer/pokecollector" \
      org.opencontainers.image.description="PokeVault FastAPI backend" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    gcc \
    && rm -rf /var/lib/apt/lists/*

ENV DATABASE_PATH="/app/db/pokevault.sqlite3"

COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY VERSION /app/VERSION
COPY backend/ .

RUN python -c "import json; from pathlib import Path; assert len(json.loads(Path('static/pokedex.json').read_text(encoding='utf-8'))) == 1025; assert all(isinstance(json.loads((Path('static') / name).read_text(encoding='utf-8')), dict) for name in ('pricecharting-artwork-index.json', 'pricecharting-prices.json'))"

RUN mkdir -p /app/db /app/backups /app/debug /app/data/pokedex-images/sprites /app/data/pokedex-images/artwork

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
