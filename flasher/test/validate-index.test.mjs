import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { validateFirmwareTree } from '../../tools/web-flasher/validate-index.mjs';

function tree() {
  const root = mkdtempSync(path.join(tmpdir(), 'fw-index-'));
  const rel = 'board/v1-abc/app.bin';
  const body = Buffer.from('hello-firmware');
  mkdirSync(path.join(root, 'board/v1-abc'), { recursive: true });
  writeFileSync(path.join(root, rel), body);
  const doc = {
    schema: 1,
    generated: '2026-12-10T00:00:00Z',
    boards: [{
      id: 'board',
      name: 'Board',
      method: 'esptool',
      versions: [{
        version: 'v1',
        build: 'abc',
        released: '2026-12-10T00:00:00Z',
        channel: 'stable',
        files: [{
          role: 'app',
          name: 'app.bin',
          path: rel,
          size: body.length,
          sha256: createHash('sha256').update(body).digest('hex'),
          offset: '0x10000',
        }],
      }],
    }],
  };
  writeFileSync(path.join(root, 'index.json'), JSON.stringify(doc));
  return { root, doc, rel };
}

test('a matching tree validates, and a corrupted hash or size does not', () => {
  const { root, doc } = tree();
  try {
    assert.deepEqual(validateFirmwareTree(root), []);
    doc.boards[0].versions[0].files[0].sha256 = 'ab'.repeat(32);
    writeFileSync(path.join(root, 'index.json'), JSON.stringify(doc));
    const bad = validateFirmwareTree(root);
    assert.ok(bad.some((line) => /sha256/.test(line)), bad.join('\n'));
    doc.boards[0].versions[0].files[0].size = 1;
    writeFileSync(path.join(root, 'index.json'), JSON.stringify(doc));
    const sized = validateFirmwareTree(root);
    assert.ok(sized.some((line) => /size/.test(line)), sized.join('\n'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a missing file and a traversal path are rejected', () => {
  const { root, doc, rel } = tree();
  try {
    doc.boards[0].versions[0].files[0].path = '../secret.bin';
    writeFileSync(path.join(root, 'index.json'), JSON.stringify(doc));
    assert.ok(validateFirmwareTree(root).some((line) => /unsafe|escapes/.test(line)));
    doc.boards[0].versions[0].files[0].path = rel + '.missing';
    writeFileSync(path.join(root, 'index.json'), JSON.stringify(doc));
    assert.ok(validateFirmwareTree(root).some((line) => /does not exist/.test(line)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
