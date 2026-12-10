import test from 'node:test';
import assert from 'node:assert/strict';
import { ADAFRUIT_VID, ESPRESSIF_VID, isPortOpen, matchingClosedPorts, waitForClosedPort } from '../js/ports.js';
import { describeSerialError } from '../js/errors.js';

function port(vid, open = false) {
  return {
    getInfo: () => ({ usbVendorId: vid }),
    readable: open ? {} : null,
    writable: open ? {} : null,
  };
}

test('vendor ids are the Adafruit and Espressif USB ids', () => {
  assert.equal(ADAFRUIT_VID, 0x239a);
  assert.equal(ESPRESSIF_VID, 0x303a);
});

test('closed-port selection skips open ports, other vendors, and the excluded port', () => {
  const previous = port(ADAFRUIT_VID, false);
  const boot = port(ADAFRUIT_VID, false);
  const busy = port(ADAFRUIT_VID, true);
  const esp = port(ESPRESSIF_VID, false);
  assert.equal(isPortOpen(busy), true);
  assert.equal(isPortOpen(boot), false);
  const hits = matchingClosedPorts([previous, busy, esp, boot], { vendorId: ADAFRUIT_VID, exclude: previous });
  assert.deepEqual(hits, [boot]);
});

function fakeSerial(initial = []) {
  const listeners = [];
  return {
    ports: initial,
    async getPorts() { return this.ports; },
    addEventListener(_type, fn) { listeners.push(fn); },
    removeEventListener(_type, fn) {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    emitConnect(p) {
      for (const fn of [...listeners]) fn({ target: p });
    },
  };
}

test('waitForClosedPort resolves from a connect event and from polling', async () => {
  const serial = fakeSerial([]);
  const boot = port(ADAFRUIT_VID, false);
  const pending = waitForClosedPort(serial, { vendorId: ADAFRUIT_VID, timeoutMs: 500, intervalMs: 20 });
  await new Promise((r) => setTimeout(r, 30));
  serial.emitConnect(boot);
  assert.equal(await pending, boot);

  const late = port(ADAFRUIT_VID, false);
  const serial2 = fakeSerial([]);
  const pending2 = waitForClosedPort(serial2, { vendorId: ADAFRUIT_VID, timeoutMs: 400, intervalMs: 15 });
  setTimeout(() => { serial2.ports = [late]; }, 40);
  assert.equal(await pending2, late);
});

test('waitForClosedPort returns null at the deadline and rejects when aborted', async () => {
  const serial = fakeSerial([port(ESPRESSIF_VID, false)]);
  assert.equal(await waitForClosedPort(serial, { vendorId: ADAFRUIT_VID, timeoutMs: 40, intervalMs: 10 }), null);
  const ac = new AbortController();
  const pending = waitForClosedPort(fakeSerial([]), { vendorId: ADAFRUIT_VID, timeoutMs: 2000, intervalMs: 50, signal: ac.signal });
  ac.abort();
  await assert.rejects(pending, (err) => err.name === 'AbortError');
});

test('serial failures become actionable messages', () => {
  assert.match(describeSerialError(Object.assign(new Error('x'), { name: 'NotFoundError' })), /cancelled/i);
  assert.match(describeSerialError(Object.assign(new Error('Failed to open serial port'), { name: 'NetworkError' })), /busy/i);
  assert.match(describeSerialError(new Error('No acknowledgement from the bootloader. Is the board in DFU/bootloader mode?')), /bootloader/i);
  assert.equal(describeSerialError(Object.assign(new Error('Cancelled'), { name: 'AbortError' })), 'Cancelled.');
});
