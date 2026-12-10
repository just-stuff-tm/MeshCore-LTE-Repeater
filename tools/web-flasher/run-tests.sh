#!/bin/sh
# Node tests, firmware-index unittest, DFU vector diff, and the headless page check.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
cd "$ROOT"

node --test "flasher/test/*.test.mjs"
python3 -m unittest discover -s tools/web-flasher -p 'test_*.py' -v

PY=python3
if [ -x /workspace/mcl-web-flasher-venv/bin/python ]; then
  PY=/workspace/mcl-web-flasher-venv/bin/python
fi
"$PY" tools/web-flasher/gen-dfu-vectors.py flasher/test/fixtures/dfu-synthetic.zip /tmp/dfu-vectors.json
diff -u flasher/test/fixtures/dfu-synthetic.json /tmp/dfu-vectors.json
rm -f /tmp/dfu-vectors.json

if [ -x /usr/bin/google-chrome ]; then
  tools/web-flasher/preview.sh --stage-only
  node tools/web-flasher/headless-check.mjs
else
  echo "google-chrome is not installed; skipping the headless check" >&2
fi
