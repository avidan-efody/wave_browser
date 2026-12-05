#!/bin/bash
# Run the counter example with xezim.
# Writes sim/waves.vcd. Hierarchy JSON, when present, still comes from Verilator.
#
# Usage: ./run_xezim.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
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

echo "========================================="
echo "Using $XEZIM_BIN"
"$XEZIM_BIN" -V
echo "========================================="

# $dumpfile is relative to the process working directory.
# counter.v has no timescale; the testbench does. The default covers the rest.
"$XEZIM_BIN" --wave -top tb_counter \
    -D XEZIM \
    --timescale 1ns/1ps \
    "$RTL_DIR/counter.v" \
    "$RTL_DIR/tb_counter.v"

echo ""
echo "========================================="
echo "Simulation complete!"
echo "========================================="
echo ""
echo "Generated files:"
echo "  Waves: $SIM_DIR/waves.vcd"
echo ""
echo "Open in Wave Browser with vendor=xezim (or vendor=verilator):"
echo "  wave_db:   $SIM_DIR/waves.vcd"
echo "  design_db: $SIM_DIR/hierarchy.tree.json   # optional, from run_verilator.sh"
