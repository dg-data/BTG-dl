FROM mcr.microsoft.com/devcontainers/typescript-node:1-24-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends unar ffmpeg \
    && npm install --global pnpm@10 \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspaces/BTG
