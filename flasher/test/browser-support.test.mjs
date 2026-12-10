import test from 'node:test';
import assert from 'node:assert/strict';
import { assessSupport } from '../js/browser-support.js';

const subtle = { digest() {} };
const serial = { requestPort() {} };

test('a capable browser passes', () => {
  const r = assessSupport({ serial }, subtle);
  assert.equal(r.ok, true);
  assert.equal(r.serial, true);
  assert.equal(r.subtle, true);
  assert.match(r.messages.join('\n'), /Web Serial and SHA-256 are available/);
  assert.equal(/Firefox/.test(r.messages.join('\n')), false);
});

test('missing Web Serial explains desktop Chrome, Firefox, Safari, and the UF2 fallback', () => {
  const r = assessSupport({}, subtle);
  assert.equal(r.ok, false);
  assert.equal(r.serial, false);
  const text = r.messages.join('\n');
  assert.match(text, /Chrome and Edge on desktop work/);
  assert.match(text, /Firefox and Safari do not support Web Serial/);
  assert.match(text, /experimental and untested/);
  assert.match(text, /UF2/);
  assert.match(text, /RAK4631/);
});

test('missing crypto.subtle is reported and the page can still describe it', () => {
  const r = assessSupport({ serial }, null);
  assert.equal(r.subtle, false);
  assert.match(r.messages.join('\n'), /crypto\.subtle/);
});
