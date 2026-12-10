#!/usr/bin/env python3
"""Generate byte-exact DFU test vectors by running the REAL adafruit-nrfutil serial transport.

Usage: gen-dfu-vectors.py <dfu-package.zip> <out.json>
Requires: pip install adafruit-nrfutil

It drives nordicsemi.dfu.dfu_transport_serial.DfuTransportSerial through the same call sequence
nordicsemi.dfu.dfu.Dfu uses (start, init, firmware, validate, activate) against a fake serial
port, so the recorded writes are exactly what `adafruit-nrfutil dfu serial --singlebank` would
put on the wire, and the recorded sleeps are its pacing. Nothing touches real hardware.
"""
import hashlib, json, sys, zipfile
import time as _time

import nordicsemi.dfu.dfu_transport_serial as ts


class FakeSerial:
    def __init__(self):
        self.writes = []
        self._last = None

    def write(self, data):
        data = bytes(data)
        self.writes.append(data)
        self._last = data

    def read(self, n):
        # device ACK: C0, header whose ack bits = (seq+1)%8, C0
        seq = self._last[1] & 0x07
        ack = (seq + 1) % 8
        return bytes([0xC0, (ack << 3) & 0xFF, 0xC0])

    def close(self):
        pass


def main():
    zpath, out = sys.argv[1], sys.argv[2]
    z = zipfile.ZipFile(zpath)
    manifest = json.loads(z.read("manifest.json"))["manifest"]["application"]
    bin_data = z.read(manifest["bin_file"])
    dat = z.read(manifest["dat_file"])

    sleeps = []
    ts.time.sleep = lambda s: sleeps.append(s)           # patch the module's time.sleep
    ts.HciPacket.sequence_number = 0

    t = ts.DfuTransportSerial("/dev/null", single_bank=True, touch=0)
    fake = FakeSerial()
    t.serial_port = fake
    t._send_event = lambda *a, **k: None

    t.send_start_dfu(ts.DFU_UPDATE_MODE_APP, 0, 0, len(bin_data))
    t.send_init_packet(dat)
    t.send_firmware(bin_data)
    t.send_validate_firmware()
    t.send_activate_firmware()
    activate_wait = t.get_activate_wait_time()           # dfu.py sleeps this after close()

    packets = [w.hex() for w in fake.writes]
    stream_sha = hashlib.sha256(b"".join(fake.writes)).hexdigest()
    json.dump({
        "source_zip_sha256": hashlib.sha256(open(zpath, "rb").read()).hexdigest(),
        "bin_size": len(bin_data),
        "packet_count": len(packets),
        "stream_sha256": stream_sha,
        "packets": packets,
        "sleeps_seconds": sleeps,
        "activate_wait_seconds": activate_wait,
    }, open(out, "w"))
    print(f"{len(packets)} packets, stream sha256 {stream_sha}, {len(sleeps)} sleeps, activate {activate_wait:.4f}s")


if __name__ == "__main__":
    main()
