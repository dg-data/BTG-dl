#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

export NODE_ENV=development

API_PORT="${API_PORT:-3001}"
FRONTEND_PORT="${FRONTEND_PORT:-5173}"

cleanup() {
  echo
  echo "Stopping BTG services..."
  [[ -n "${API_PID:-}" ]] && kill "$API_PID" 2>/dev/null || true
  [[ -n "${WEB_PID:-}" ]] && kill "$WEB_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "Starting Express API on port ${API_PORT}..."
PORT="$API_PORT" pnpm --filter @workspace/api-server dev &
API_PID=$!

echo "Starting Vite frontend on port ${FRONTEND_PORT}..."
PORT="$FRONTEND_PORT" BASE_PATH="/" API_PORT="$API_PORT" \
  pnpm --filter @workspace/btg-browser dev &
WEB_PID=$!

echo
echo "Frontend: http://localhost:${FRONTEND_PORT}"
echo "API health: http://localhost:${API_PORT}/api/healthz"
echo "Press Ctrl+C to stop both services."

# Exit if either service exits; trap then stops the other.
wait -n "$API_PID" "$WEB_PID"
