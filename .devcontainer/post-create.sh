#!/usr/bin/env bash
set -euo pipefail

cd /workspaces/BTG

echo "Checking native tools..."
command -v unar
command -v ffmpeg
command -v ffprobe

echo "Installing workspace dependencies from the existing lockfile..."
pnpm install --frozen-lockfile

echo
echo "Setup complete. Start the application with:"
echo "  pnpm dev:codespaces"
