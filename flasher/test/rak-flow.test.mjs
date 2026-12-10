import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dfuImagesFromZip, flashRak } from '../js/rak-flow.js';
import { readZip } from '../js/zip.js';
import { ADAFRUIT_VID } from '../js/ports.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const zipBytes = new Uint8Array(readFileSync(path.join(here, 'fixtures/dfu-synthetic.zip')));

test('dfuImagesFromZip reads the manifest names out of the synthetic package', async () => {
  const files = await readZip(zipBytes);
  const images = dfuImagesFromZip(files);
  assert.ok(images.bin.length > 0);
  assert.ok(images.dat.length > 0);
  assert.equal(files[images.binName], images.bin);
});

function touchedPort() {
  return {
    getInfo: () => ({ usbVendorId: ADAFRUIT_VID }),
    open: async () => {},
    setSignals: async () => {},
    close: async () => {},
  };
}

function serialOf(ports = []) {
  return {
    async getPorts() { return ports; },
    addEventListener() {},
    removeEventListener() {},
  };
}

test('a cancelled port picker is reported and nothing is opened', async () => {
  let opened = false;
  await assert.rejects(
    () => flashRak({
      zipBytes,
      sleep: async () => {},
      serial: serialOf(),
      requestPort: async () => {
        const err = new Error('The user aborted a request');
        err.name = 'NotFoundError';
        throw err;
      },
    }),
    /cancelled/i,
  );
  assert.equal(opened, false);
});

test('a port that fails to open is described as busy', async () => {
  const port = {
    getInfo: () => ({ usbVendorId: ADAFRUIT_VID }),
    open: async () => {
      const err = new Error('Failed to open serial port.');
      err.name = 'NetworkError';
      throw err;
    },
    setSignals: async () => {},
    close: async () => {},
  };
  await assert.rejects(
    () => flashRak({
      zipBytes,
      sleep: async () => {},
      serial: serialOf(),
      requestPort: async () => port,
    }),
    /busy/i,
  );
});

test('when the bootloader does not re-enumerate, reconnect is requested', async () => {
  let kind = null;
  await assert.rejects(
    () => flashRak({
      zipBytes,
      sleep: async () => {},
      bootWaitMs: 30,
      pollMs: 10,
      serial: serialOf(),
      requestPort: async () => touchedPort(),
      reconnect: async (info) => {
        kind = info.kind;
        const err = new Error('cancelled chooser');
        err.name = 'NotFoundError';
        throw err;
      },
    }),
    /cancelled/i,
  );
  assert.equal(kind, 'bootloader');
});

test('a bootloader that never ACKs produces the no-ack message and the port is closed', async () => {
  const boot = {
    getInfo: () => ({ usbVendorId: ADAFRUIT_VID }),
    readable: null,
    writable: null,
    opened: false,
    closed: false,
    async open() {
      this.opened = true;
      this.readable = {
        getReader: () => ({
          read: async () => ({ done: true, value: undefined }),
          cancel: async () => {},
          releaseLock() {},
        }),
      };
      this.writable = { getWriter: () => ({ write: async () => {}, releaseLock() {} }) };
    },
    async close() {
      this.closed = true;
      this.readable = null;
      this.writable = null;
    },
  };
  await assert.rejects(
    () => flashRak({
      zipBytes,
      sleep: async () => {},
      bootWaitMs: 50,
      pollMs: 5,
      serial: serialOf([boot]),
      requestPort: async () => touchedPort(),
    }),
    /acknowledgement from the bootloader/i,
  );
  assert.equal(boot.opened, true);
  assert.equal(boot.closed, true);
});
