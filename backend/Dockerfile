FROM python:3.12-slim

WORKDIR /app

# git is required for uv to resolve git-sourced packages in uv.lock
RUN apt-get update && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir uv

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

COPY . .

ENV STORE=sqlite
ENV DEMO_SIM_INTERVAL_SECONDS=2.5
ENV PORT=8000

EXPOSE 8000

CMD ["sh", "-c", "uv run uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000}"]
