#!/bin/sh
# Builds engine.wasm from the sources in this folder; reads nothing from the network.
#   WASI_SDK=/path/to/wasi-sdk-35 sh build.sh [OUT]
set -eu
out=$(cd "$(dirname "${1:-$(dirname "$0")/engine.wasm}")" && pwd)/$(basename "${1:-engine.wasm}")
cd "$(dirname "$0")"
: "${WASI_SDK:?the folder of wasi-sdk 35}"
head -n 1 "$WASI_SDK/VERSION" | grep -q '^35\.0' || { echo "engine.wasm is built with wasi-sdk 35.0" >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
unzip -q vendor/quickjs-amalgam-0.19.0.zip -d "$work"
cp guest.c wasi_stubs.c "$work"
cd "$work"
"$WASI_SDK/bin/clang" --target=wasm32-wasip1 -mexec-model=reactor -O3 -DNDEBUG -D_GNU_SOURCE \
  -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_SIGNAL -w \
  -Wl,-z,stack-size=4194304 -Wl,--stack-first -Wl,--strip-all \
  -o "$out" guest.c wasi_stubs.c quickjs-amalgam.c \
  -lwasi-emulated-process-clocks -lwasi-emulated-signal
