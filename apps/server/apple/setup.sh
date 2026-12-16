#!/bin/sh
set -eu
cd "$(dirname "$0")"
cli="$HOME/.local/share/rodeo/apple-container/bin/container"
if [ ! -x "$cli" ]; then
  cli="$(command -v container || true)"
fi
if [ -z "$cli" ]; then
  echo 'Install Apple Container from https://github.com/apple/container/releases and run setup again.' >&2
  exit 1
fi
"$cli" system start --enable-kernel-install --install-root "$(dirname "$(dirname "$cli")")"
if [ -n "${RODEO_BUILD_DNS:-}" ]; then set -- --dns "$RODEO_BUILD_DNS"; else set --; fi
"$cli" build "$@" -t rodeo-agent:v1 .
"$cli" run --network none --cap-drop ALL --user node --rm rodeo-agent:v1 sh -ec 'codex --version; claude --version; agy --version; chromium --version'
