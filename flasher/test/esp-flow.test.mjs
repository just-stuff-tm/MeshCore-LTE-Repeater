import test from 'node:test';
import assert from 'node:assert/strict';
import { ESP_BAUD_DEFAULT, ESP_BAUD_FALLBACK, ESP_ROLE_ORDER, espPlan, parseOffset } from '../js/esp-flow.js';

const files = [
  { role: 'app', name: 'tsim7672g-firmware.bin', offset: '0x10000' },
  { role: 'bootloader', name: 'tsim7672g-bootloader.bin', offset: '0x0' },
  { role: 'boot_app0', name: 'tsim7672g-boot_app0.bin', offset: '0xe000' },
  { role: 'partitions', name: 'tsim7672g-partitions.bin', offset: '0x8000' },
];

test('offsets parse and the four images are ordered by role, not by input order', () => {
  assert.equal(parseOffset('0x0'), 0);
  assert.equal(parseOffset('0x8000'), 0x8000);
  assert.equal(parseOffset('0xe000'), 0xe000);
  assert.equal(parseOffset('0x10000'), 0x10000);
  assert.throws(() => parseOffset('8000'), /hex/);
  assert.throws(() => parseOffset('0x'), /hex/);
  const plan = espPlan(files);
  assert.deepEqual(plan.map((p) => p.role), ESP_ROLE_ORDER);
  assert.deepEqual(plan.map((p) => p.address), [0x0, 0x8000, 0xe000, 0x10000]);
  assert.equal(ESP_BAUD_DEFAULT, 460800);
  assert.equal(ESP_BAUD_FALLBACK, 115200);
});

test('a missing image is an error before any serial port is opened', () => {
  assert.throws(() => espPlan(files.filter((f) => f.role !== 'partitions')), /partitions/);
});
