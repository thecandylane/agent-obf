# The other tools, one build target each: pinned versions, models at pinned revisions, nothing resolved later than
# UV_EXCLUDE_NEWER. The build needs the network; eval/compare/run.mjs then runs each image with none.
FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim@sha256:e5b65587bce7de595f299855d7385fe7fca39b8a74baa261ba1b7147afa78e58 AS base
ENV UV_SYSTEM_PYTHON=1 UV_NO_CACHE=1 HF_HOME=/hf HF_HUB_DISABLE_TELEMETRY=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app

FROM base AS torch
RUN uv pip install --torch-backend cpu torch==2.16.0

FROM base AS presidio
RUN UV_EXCLUDE_NEWER=2026-12-20 uv pip install presidio-analyzer==2.2.366 \
  && uv pip install --no-deps https://github.com/explosion/spacy-models/releases/download/en_core_web_lg-3.8.0/en_core_web_lg-3.8.0-py3-none-any.whl
COPY tools.py .

# archived: its last release needs the packages of its own time (torch 2.16 no longer has what its transformers calls)
FROM base AS llm-guard
RUN uv pip install --torch-backend cpu torch==2.7.0
RUN UV_EXCLUDE_NEWER=2025-06-30 uv pip install llm-guard==0.3.16 "spacy-pkuseg>=1.0,<2" \
  && uv pip install --no-deps https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl \
    https://github.com/explosion/spacy-models/releases/download/zh_core_web_sm-3.8.0/zh_core_web_sm-3.8.0-py3-none-any.whl
COPY tools.py .
RUN echo '{"key":"warm","text":"Ann Lee"}' | python tools.py llm-guard

FROM torch AS cloakroom
RUN UV_EXCLUDE_NEWER=2026-12-20 uv pip install "cloakroom[torch]==1.6.1"
COPY tools.py .
RUN echo '{"key":"warm","text":"Ann Lee"}' | python tools.py cloakroom

FROM base AS detars
RUN UV_EXCLUDE_NEWER=2026-12-20 uv pip install detars-pii==3.1.1
COPY tools.py .
RUN echo '{"key":"warm","text":"Ann Lee"}' | python tools.py detars
