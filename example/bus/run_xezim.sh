#!/bin/bash
# Run the bus example (module + interface + package) with xezim.
# Writes sim/waves.vcd.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
RTL_DIR="$SCRIPT_DIR/rtl"
SIM_DIR="$SCRIPT_DIR/sim"
LOCAL_XEZIM="$REPO_DIR/.tools/bin/xezim"

if [[ -n "${XEZIM:-}" ]]; then
    XEZIM_BIN="$XEZIM"
elif [[ -x "$LOCAL_XEZIM" ]]; then
    XEZIM_BIN="$LOCAL_XEZIM"
else
    XEZIM_BIN="$(command -v xezim || true)"
fi

if [[ -z "$XEZIM_BIN" || ! -x "$XEZIM_BIN" ]]; then
    echo "xezim not found. Build it into $REPO_DIR/.tools/bin or set XEZIM." >&2
    exit 1
fi

mkdir -p "$SIM_DIR"
cd "$SIM_DIR"

echo "Using $XEZIM_BIN"
"$XEZIM_BIN" -V

"$XEZIM_BIN" --wave -top tb_bus \
    -D XEZIM \
    --timescale 1ns/1ps \
    "$RTL_DIR/bus.sv"

echo "Waves: $SIM_DIR/waves.vcd"
