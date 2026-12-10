#!/usr/bin/env python3
"""Write a small deterministic fake DFU package (manifest.json + firmware.bin + firmware.dat).
Used only to make byte-exact encoder test vectors; it is never flashed. The payload contains every
byte value (including the SLIP special bytes 0xC0 and 0xDB) and a size that is not a multiple of 512."""
import json, sys, zipfile
out = sys.argv[1]
body = bytearray()
x = 12345
for i in range(2600):
    x = (x * 1103515245 + 12345) & 0x7FFFFFFF
    body.append((x >> 16) & 0xFF)
body[0:256] = bytes(range(256))
body[512:516] = bytes([0xC0, 0xDB, 0xC0, 0xDB])      # SLIP specials at a packet boundary
dat = bytes([0xFF, 0xFF, 0x52, 0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0x01, 0x00, 0xB6, 0x00, 0x00, 0x00])
manifest = {"manifest": {"application": {"bin_file": "firmware.bin", "dat_file": "firmware.dat"}, "dfu_version": 0.5}}
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("firmware.bin", bytes(body)); z.writestr("firmware.dat", dat)
    z.writestr("manifest.json", json.dumps(manifest))
