#!/usr/bin/env bash
# Single-command launcher for emuman: installs dependencies, builds the SPA
# when needed, then starts the server.
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")"

usage() {
  cat <<'EOF'
Usage: ./run.sh [options]

Options:
  -p, --port <port>       HTTP/WebSocket port (default: $EMUMAN_PORT or 8787)
  -H, --host <addr>       Bind address (default: $EMUMAN_HOST or 0.0.0.0)
  -d, --data-dir <path>   Data directory (default: $EMUMAN_DATA_DIR or ./data)
  -q, --qemu <path>       QEMU binary path (default: $EMUMAN_QEMU)
  -m, --mode <mode>       'production' (default) or 'dev'
      --rebuild           Force a frontend rebuild before starting
      --no-install        Skip dependency installation check
      --no-autostart      Skip VM autostart (EMUMAN_NO_AUTOSTART=1)
      --log-level <level> debug|info|warn|error (default: $EMUMAN_LOG_LEVEL or info)
  -h, --help              Show this help

Any other arguments are passed through to the Node process.
Environment variables (EMUMAN_PORT, EMUMAN_HOST, EMUMAN_DATA_DIR, EMUMAN_QEMU,
EMUMAN_LOG_LEVEL, EMUMAN_TRUST_PROXY, ...) are honoured and overridden by flags.
EOF
}

mode="${EMUMAN_MODE:-production}"
force_build=0
no_install=0
extra_args=()

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    -p|--port)
      [ $# -ge 2 ] || { echo "error: $1 requires a value" >&2; exit 2; }
      export EMUMAN_PORT="$2"; shift 2 ;;
    --port=*) export EMUMAN_PORT="${1#*=}"; shift ;;
    -H|--host)
      [ $# -ge 2 ] || { echo "error: $1 requires a value" >&2; exit 2; }
      export EMUMAN_HOST="$2"; shift 2 ;;
    --host=*) export EMUMAN_HOST="${1#*=}"; shift ;;
    -d|--data-dir)
      [ $# -ge 2 ] || { echo "error: $1 requires a value" >&2; exit 2; }
      export EMUMAN_DATA_DIR="$2"; shift 2 ;;
    --data-dir=*) export EMUMAN_DATA_DIR="${1#*=}"; shift ;;
    -q|--qemu)
      [ $# -ge 2 ] || { echo "error: $1 requires a value" >&2; exit 2; }
      export EMUMAN_QEMU="$2"; shift 2 ;;
    --qemu=*) export EMUMAN_QEMU="${1#*=}"; shift ;;
    -m|--mode)
      [ $# -ge 2 ] || { echo "error: $1 requires a value" >&2; exit 2; }
      mode="$2"; shift 2 ;;
    --mode=*) mode="${1#*=}"; shift ;;
    --rebuild) force_build=1; shift ;;
    --no-install) no_install=1; shift ;;
    --no-autostart) export EMUMAN_NO_AUTOSTART=1; shift ;;
    --log-level)
      [ $# -ge 2 ] || { echo "error: $1 requires a value" >&2; exit 2; }
      export EMUMAN_LOG_LEVEL="$2"; shift 2 ;;
    --log-level=*) export EMUMAN_LOG_LEVEL="${1#*=}"; shift ;;
    --) shift; extra_args+=("$@"); break ;;
    -*)
      echo "error: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      extra_args+=("$1"); shift ;;
  esac
done

case "$mode" in
  production|prod) mode=production ;;
  dev|development) mode=dev ;;
  *) echo "error: invalid mode: $mode (expected 'production' or 'dev')" >&2; exit 2 ;;
esac

if ! command -v node >/dev/null 2>&1; then
  echo "error: node (>=20) is required" >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "error: Node.js >=20 is required (found $(node -v))" >&2
  exit 1
fi

if [ "$no_install" -eq 0 ] && { [ ! -d node_modules ] || [ ! -f node_modules/.package-lock.json ]; }; then
  echo "==> Installing dependencies"
  if [ -f package-lock.json ]; then
    npm ci
  else
    npm install
  fi
fi

if [ "$mode" = "dev" ]; then
  echo "==> Starting development servers (API + Vite)"
  exec npm run dev -- "${extra_args[@]}"
fi

if [ "$force_build" -eq 1 ] || [ ! -f dist/index.html ] || [ -n "$(find client vite.config.js -newer dist/index.html -print -quit 2>/dev/null)" ]; then
  echo "==> Building frontend"
  npm run build
fi

if [ -n "${EMUMAN_QEMU:-}" ]; then
  if [ ! -x "$EMUMAN_QEMU" ]; then
    echo "warning: QEMU binary not executable or missing: $EMUMAN_QEMU" >&2
  fi
elif ! command -v qemu-system-x86_64 >/dev/null 2>&1; then
  echo "warning: qemu-system-x86_64 not found in PATH (QEMU path can be set in Settings)" >&2
fi

echo "==> Starting emuman on http://${EMUMAN_HOST:-0.0.0.0}:${EMUMAN_PORT:-8787}"
export NODE_ENV=production
exec node server/index.js "${extra_args[@]}"
