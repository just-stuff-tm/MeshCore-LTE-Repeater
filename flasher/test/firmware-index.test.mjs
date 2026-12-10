import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareVersions, defaultOtaUrl, defaultVersion, firmwareUrl, parseIndex, sortVersions,
} from '../js/firmware-index.js';

const versions = [
  { version: 'v1.0.0', build: 'aaa', released: '2020-01-01T00:00:00Z', channel: 'stable', files: [] },
  { version: 'v1.2.0', build: 'bbb', released: '2024-06-01T00:00:00Z', channel: 'stable', files: [] },
  { version: 'v1.19.0', build: 'ccc', released: '2024-06-01T00:00:00Z', channel: 'beta', files: [] },
  { version: 'v2.0.0', build: 'ddd', released: '2025-01-01T00:00:00Z', channel: 'beta', files: [] },
];

test('versions sort newest first, with semver breaking the date tie', () => {
  assert.ok(compareVersions('v1.19.0', 'v1.2.0') > 0);
  assert.ok(compareVersions('v1.2.0', 'v1.19.0') < 0);
  const sorted = sortVersions(versions);
  assert.deepEqual(sorted.map((v) => v.version), ['v2.0.0', 'v1.19.0', 'v1.2.0', 'v1.0.0']);
});

test('the default row is the newest stable, else the newest of any channel', () => {
  assert.equal(defaultVersion(versions).version, 'v1.2.0');
  const betas = versions.filter((v) => v.channel === 'beta');
  assert.equal(defaultVersion(betas).version, 'v2.0.0');
  assert.equal(defaultVersion([]), null);
});

test('parseIndex sorts each board and keeps the public key', () => {
  const doc = parseIndex({
    schema: 1,
    generated: '2026-12-10T00:00:00Z',
    ota_pubkey: 'AB'.repeat(32),
    boards: [{
      id: 'rak4631-rak5860-lte',
      name: 'RAK',
      method: 'nrf52-dfu',
      versions: [versions[0], versions[3]],
    }],
  });
  assert.equal(doc.boards[0].versions[0].version, 'v2.0.0');
  assert.equal(doc.ota_pubkey, 'ab'.repeat(32));
  assert.throws(() => parseIndex({ schema: 2, boards: [] }), /schema/);
  assert.throws(() => parseIndex(null), /not an object/);
});

test('firmware paths stay under firmware/ and https is required for the default OTA URL', () => {
  assert.equal(
    firmwareUrl({ path: 'rak4631-rak5860-lte/v1.19.0-be423d5f/app.bin' }),
    'firmware/rak4631-rak5860-lte/v1.19.0-be423d5f/app.bin',
  );
  assert.throws(() => firmwareUrl({ path: '../secret.bin' }), /not allowed/);
  assert.throws(() => firmwareUrl({ path: '/etc/passwd' }), /absolute/);
  assert.equal(defaultOtaUrl({ protocol: 'https:', origin: 'https://flash.example' }, 'rak4631-rak5860-lte'),
    'https://flash.example/ota/rak4631-rak5860-lte/latest.manifest');
  assert.equal(defaultOtaUrl({ protocol: 'http:', origin: 'http://127.0.0.1:8788' }, 'rak4631-rak5860-lte'), '');
  assert.equal(defaultOtaUrl({ protocol: 'https:', origin: 'https://flash.example' }, '../x'), '');
});
