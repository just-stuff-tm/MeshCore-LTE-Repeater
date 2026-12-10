#!/usr/bin/env node
// Check a firmware/ tree: index schema, and that every file's size and sha256 match.

import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const HEX64 = /^[0-9a-f]{64}$/;
const OFFSET = /^0x[0-9a-fA-F]+$/;

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function isSafeRel(rel) {
  if (typeof rel !== 'string' || !rel || rel.startsWith('/') || rel.includes('\\')) return false;
  const parts = rel.split('/');
  return parts.every((part) => part && part !== '.' && part !== '..');
}

/**
 * @param {string} root directory that contains index.json and the files it names
 * @returns {string[]} human-readable errors, empty when the tree is valid
 */
export function validateFirmwareTree(root) {
  const errors = [];
  const fail = (msg) => errors.push(msg);
  const indexPath = path.join(root, 'index.json');
  let doc;
  try {
    doc = JSON.parse(readFileSync(indexPath, 'utf8'));
  } catch (err) {
    return [`cannot read index.json (${err.message})`];
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['index.json is not an object'];
  if (doc.schema !== 1) fail('schema must be 1');
  if (typeof doc.generated !== 'string' || !doc.generated) fail('generated timestamp is missing');
  if (doc.ota_pubkey !== undefined && (typeof doc.ota_pubkey !== 'string' || !HEX64.test(doc.ota_pubkey))) {
    fail('ota_pubkey must be 64 lowercase hex characters when present');
  }
  if (!Array.isArray(doc.boards)) {
    fail('boards must be an array');
    return errors;
  }
  const seenPaths = new Set();
  for (const board of doc.boards) {
    if (!board || typeof board.id !== 'string' || typeof board.name !== 'string' || typeof board.method !== 'string') {
      fail('a board is missing id, name, or method');
      continue;
    }
    if (!Array.isArray(board.versions)) {
      fail(`${board.id} has no versions array`);
      continue;
    }
    for (const version of board.versions) {
      for (const key of ['version', 'build', 'released', 'channel']) {
        if (!version || typeof version[key] !== 'string' || !version[key]) {
          fail(`${board.id} version is missing ${key}`);
        }
      }
      if (version && version.notes_url !== undefined && typeof version.notes_url !== 'string') {
        fail(`${board.id} notes_url is not a string`);
      }
      if (!version || !Array.isArray(version.files)) {
        fail(`${board.id} version has no files array`);
        continue;
      }
      for (const file of version.files) {
        const where = `${board.id} ${version && version.version} ${file && file.role}`;
        if (!file || typeof file.role !== 'string' || typeof file.name !== 'string') {
          fail(`${where} is missing role or name`);
          continue;
        }
        if (!isSafeRel(file.path)) {
          fail(`${where} path is missing or unsafe: ${file && file.path}`);
          continue;
        }
        if (seenPaths.has(file.path)) fail(`duplicate path ${file.path}`);
        seenPaths.add(file.path);
        if (typeof file.size !== 'number' || !Number.isInteger(file.size) || file.size < 0) {
          fail(`${where} size is not a non-negative integer`);
        }
        if (typeof file.sha256 !== 'string' || !HEX64.test(file.sha256)) {
          fail(`${where} sha256 is not 64 lowercase hex characters`);
        }
        if (file.offset !== undefined && (typeof file.offset !== 'string' || !OFFSET.test(file.offset))) {
          fail(`${where} offset is not a hex string`);
        }
        const abs = path.resolve(root, file.path);
        const rootResolved = path.resolve(root);
        if (abs !== rootResolved && !abs.startsWith(rootResolved + path.sep)) {
          fail(`${where} path escapes the firmware directory`);
          continue;
        }
        let st;
        try {
          st = statSync(abs);
        } catch {
          fail(`${where} file does not exist: ${file.path}`);
          continue;
        }
        if (!st.isFile()) {
          fail(`${where} is not a file: ${file.path}`);
          continue;
        }
        if (st.size !== file.size) fail(`${where} size is ${st.size}, index says ${file.size}`);
        try {
          const digest = sha256(readFileSync(abs));
          if (digest !== file.sha256) fail(`${where} sha256 is ${digest}, index says ${file.sha256}`);
        } catch (err) {
          fail(`${where} could not be hashed (${err.message})`);
        }
      }
    }
  }
  return errors;
}

function isDirectRun() {
  const arg = process.argv[1] ? path.resolve(process.argv[1]) : '';
  return arg.endsWith(`${path.sep}validate-index.mjs`);
}

if (isDirectRun()) {
  const root = process.argv[2];
  if (!root) {
    console.error('usage: validate-index.mjs <firmware-dir>');
    process.exit(2);
  }
  const errors = validateFirmwareTree(root);
  for (const err of errors) console.error(err);
  if (errors.length) {
    console.error(`${errors.length} error(s)`);
    process.exit(1);
  }
  console.log(`ok ${root}`);
}
