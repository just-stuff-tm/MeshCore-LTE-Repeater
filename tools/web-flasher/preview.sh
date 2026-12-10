#!/bin/sh
# Stage sample firmware into flasher/firmware/ (gitignored) and serve the flasher.
# Never logs in to wrangler and never deploys.
#   tools/web-flasher/preview.sh              # stage, then serve on 127.0.0.1:8788
#   tools/web-flasher/preview.sh --stage-only
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
STAGE_ONLY=0
if [ "${1:-}" = "--stage-only" ]; then
  STAGE_ONLY=1
fi

RAK_ZIP=${RAK_ZIP:-/workspace/rak-lte-repeater/release-files/RAK4631_repeater_lte_v1.19.0-be423d5f.zip}
RAK_UF2=${RAK_UF2:-/workspace/rak-lte-repeater/release-files/RAK4631_repeater_lte_v1.19.0-be423d5f.uf2}
RAK_BIN=${RAK_BIN:-/workspace/rak-lte-repeater/release-files/RAK4631_repeater_lte_v1.19.0-be423d5f.bin}
RAK_MANIFEST=${RAK_MANIFEST:-/workspace/rak-lte-repeater/release-files/RAK4631_repeater_lte_v1.19.0-be423d5f.manifest.txt}
TSIM_BOOTLOADER=${TSIM_BOOTLOADER:-/workspace/tsim-flash/bootloader.bin}
TSIM_PARTITIONS=${TSIM_PARTITIONS:-/workspace/tsim-flash/partitions.bin}
TSIM_BOOT_APP0=${TSIM_BOOT_APP0:-/workspace/tsim-flash/boot_app0.bin}
TSIM_FIRMWARE=${TSIM_FIRMWARE:-/workspace/tsim-flash/firmware.bin}

for f in "$RAK_ZIP" "$RAK_UF2" "$RAK_BIN" "$RAK_MANIFEST" "$TSIM_BOOTLOADER" "$TSIM_PARTITIONS" "$TSIM_BOOT_APP0" "$TSIM_FIRMWARE"; do
  if [ ! -f "$f" ]; then
    echo "preview: missing sample file $f" >&2
    exit 1
  fi
done

RAK_DIR=$(mktemp -d)
TSIM_DIR=$(mktemp -d)
cleanup() { rm -rf "$RAK_DIR" "$TSIM_DIR"; }
trap cleanup EXIT

cp "$RAK_ZIP" "$RAK_UF2" "$RAK_BIN" "$RAK_MANIFEST" "$RAK_DIR/"
cp "$TSIM_BOOTLOADER" "$TSIM_DIR/tsim7672g-bootloader.bin"
cp "$TSIM_PARTITIONS" "$TSIM_DIR/tsim7672g-partitions.bin"
cp "$TSIM_BOOT_APP0" "$TSIM_DIR/tsim7672g-boot_app0.bin"
cp "$TSIM_FIRMWARE" "$TSIM_DIR/tsim7672g-firmware.bin"

OUT="$ROOT/flasher/firmware"
rm -rf "$OUT"
mkdir -p "$OUT"

python3 "$ROOT/tools/make-firmware-index.py" \
  --boards "$ROOT/flasher/boards.json" \
  --board rak4631-rak5860-lte \
  --assets "$RAK_DIR" \
  --out "$OUT" \
  --version v1.19.0 \
  --build be423d5f \
  --channel beta \
  --released 2026-12-10T00:00:00Z \
  --generated 2026-12-10T00:00:00Z

python3 "$ROOT/tools/make-firmware-index.py" \
  --boards "$ROOT/flasher/boards.json" \
  --board tsim7672g \
  --assets "$TSIM_DIR" \
  --out "$OUT" \
  --previous "$OUT/index.json" \
  --version v0.0.0-sample \
  --build sample \
  --channel beta \
  --released 2026-12-10T00:00:00Z \
  --generated 2026-12-10T00:00:00Z

node "$ROOT/tools/web-flasher/validate-index.mjs" "$OUT"
echo "staged $OUT"

if [ "$STAGE_ONLY" -eq 1 ]; then
  exit 0
fi

cd "$ROOT"
if command -v wrangler >/dev/null 2>&1; then
  echo "serving with wrangler pages dev (no login, no deploy)"
  exec wrangler pages dev flasher --port 8788 --ip 127.0.0.1
fi
if npx --no-install wrangler --version >/dev/null 2>&1; then
  echo "serving with npx wrangler pages dev (no login, no deploy)"
  exec npx --no-install wrangler pages dev flasher --port 8788 --ip 127.0.0.1
fi
echo "wrangler is not available offline; using serve.mjs" >&2
exec node "$ROOT/tools/web-flasher/serve.mjs" "$ROOT/flasher" 8788
