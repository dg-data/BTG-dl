FROM mcr.microsoft.com/devcontainers/typescript-node:1-24-bookworm


# Install RARLAB UnRAR
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg curl \
    && curl -fsSL https://www.rarlab.com/rar/rarlinux-x64-723.tar.gz \
       -o /tmp/rarlinux-x64.tar.gz \
    && tar -xzf /tmp/rarlinux-x64.tar.gz -C /tmp \
    && install -m 0755 /tmp/rar/unrar /usr/local/bin/unrar \
    && rm -rf /tmp/rar /tmp/rarlinux-x64.tar.gz \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

RUN npm install --global pnpm@10

WORKDIR /workspaces/BTG
