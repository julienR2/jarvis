FROM node:25-slim

RUN apt-get update && apt-get install -y curl git python3 make g++ && rm -rf /var/lib/apt/lists/*

# The agent's sandbox (AGENT_SANDBOX=1): bubblewrap and socat are what Claude
# Code's sandbox runs on. And what tasks reach for most, preinstalled, since a
# sandboxed command can't apt-get: pip for Python packages (installed --user),
# ffmpeg for audio and video.
RUN apt-get update && apt-get install -y --no-install-recommends \
      bubblewrap socat python3-pip python3-venv ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# The rest of what documents and pictures usually ask for. The agent has no
# root, so what needs apt has to be here already: convert and resize images,
# read and split PDFs, OCR (English and French), convert documents, archives.
RUN apt-get update && apt-get install -y --no-install-recommends \
      imagemagick poppler-utils tesseract-ocr tesseract-ocr-fra pandoc \
      jq zip unzip sqlite3 \
    && rm -rf /var/lib/apt/lists/*

# Chromium for puppeteer-based skills. Installed from Debian rather than
# letting puppeteer fetch its own: on aarch64 hosts Chrome-for-Testing
# publishes no linux-arm64 build, so puppeteer's download resolves to a
# binary that does not exist.
RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium fonts-liberation ca-certificates \
    && rm -rf /var/lib/apt/lists/*
ENV PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

# Run as host user (UID/GID 1000) to avoid file permission issues
ARG UID=1000
ARG GID=1000
RUN groupmod -g ${GID} node && usermod -u ${UID} -g ${GID} node
# Pre-create the mount path with correct ownership so the anonymous
# volume for node_modules inherits node:1000 on first creation.
RUN mkdir -p /jarvis/engine/node_modules && chown -R node:node /jarvis
WORKDIR /jarvis/engine

# The Claude CLI ships inside the Agent SDK, a pinned dependency in
# engine/package.json, not a global install baked into this image. The engine
# runs `npm install` on every start, so bumping that pin and restarting the
# engine is the whole upgrade — no image rebuild, and nothing here that needs
# Docker. This PATH entry puts the engine's own tools (tsx, tsc) first.
# What the agent installs for itself goes to its home directory, a volume
# (engine-home in docker-compose.yml), so it outlives the container:
#   pip install <pkg>     → ~/.local (Debian's pip refuses outside a venv
#                           unless told otherwise; without root it installs
#                           for the user by itself)
#   npm install -g <pkg>  → ~/.npm-global
ENV PIP_BREAK_SYSTEM_PACKAGES=1 \
    NPM_CONFIG_PREFIX=/home/node/.npm-global
ENV PATH=/jarvis/engine/node_modules/.bin:/home/node/.local/bin:/home/node/.npm-global/bin:$PATH

USER node
