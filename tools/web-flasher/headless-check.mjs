#!/usr/bin/env node
// Load the flasher in headless Chrome and fail on console errors, CSP
// violations, or a hash check that does not refuse a corrupted index.
// No puppeteer: Chrome's DevTools Protocol over the global WebSocket.
//
// Expects flasher/firmware/ to already be staged (preview.sh --stage-only).
// Starts its own static servers. Writes a screenshot to
// /workspace/mcl-web-flasher-notes/screenshot.png.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, cp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const flasherRoot = path.join(repo, 'flasher');
const serveScript = path.join(here, 'serve.mjs');
const chromeBin = process.env.CHROME || '/usr/bin/google-chrome';
const shotPath = '/workspace/mcl-web-flasher-notes/screenshot.png';
const pagePort = 8788;
const badPort = 8799;
const debugPort = 9333;

const problems = [];
const children = [];

function fail(msg) {
  problems.push(msg);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`HTTP ${res.statusCode} for ${url}: ${body.slice(0, 200)}`));
          return;
        }
        resolve(body);
      });
    });
    req.on('error', reject);
  });
}

function startServer(root, port) {
  const child = spawn(process.execPath, [serveScript, root, String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let log = '';
  child.stdout.on('data', (b) => { log += b.toString(); });
  child.stderr.on('data', (b) => { log += b.toString(); });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server on ${port} did not start\n${log}`)), 8000);
    const ready = () => {
      clearTimeout(timer);
      resolve(child);
    };
    child.stdout.on('data', () => {
      if (log.includes('serving ')) ready();
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server on ${port} exited ${code}\n${log}`));
    });
  });
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.next = 1;
    this.pending = new Map();
    this.listeners = [];
    this.loadWaiters = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const slot = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) slot.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else slot.resolve(msg.result || {});
      } else if (msg.method) {
        if (msg.method === 'Page.loadEventFired') {
          const waiters = this.loadWaiters.splice(0);
          for (const fn of waiters) fn();
        }
        for (const fn of this.listeners) fn(msg);
      }
    });
  }

  send(method, params = {}) {
    const id = this.next++;
    const payload = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(payload);
    });
  }

  on(fn) { this.listeners.push(fn); }

  nextLoad() {
    return new Promise((resolve) => this.loadWaiters.push(resolve));
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      const d = result.exceptionDetails;
      const extra = d.exception && (d.exception.description || d.exception.value) || '';
      throw new Error(`${d.text || 'evaluate failed'} ${extra}`.trim());
    }
    return result.result ? result.result.value : undefined;
  }
}

function watchPage(cdp, bucket) {
  cdp.on((msg) => {
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params && msg.params.exceptionDetails;
      bucket.push('uncaught exception: ' + (d && (d.text || d.exception && d.exception.description) || 'unknown'));
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params && msg.params.type === 'error') {
      const text = (msg.params.args || []).map((a) => a.value || a.description || a.type || '').join(' ');
      bucket.push('console error: ' + text);
    } else if (msg.method === 'Log.entryAdded') {
      const e = msg.params.entry || {};
      const security = e.source === 'security' || e.source === 'violation';
      if (e.level === 'error' || security) {
        bucket.push(`log ${e.source || ''} ${e.level || ''}: ${e.text || ''}`.trim());
      }
    }
  });
}

async function launchChrome() {
  const userDir = await mkdtemp(path.join(tmpdir(), 'flasher-chrome-'));
  const child = spawn(chromeBin, [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--no-first-run',
    '--disable-extensions',
    '--no-proxy-server',
    `--remote-debugging-port=${debugPort}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${userDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let log = '';
  child.stderr.on('data', (b) => { log += b.toString(); });
  child.stdout.on('data', (b) => { log += b.toString(); });
  let version;
  for (let i = 0; i < 50; i++) {
    try {
      version = JSON.parse(await httpGet(`http://127.0.0.1:${debugPort}/json/version`));
      break;
    } catch {
      if (child.exitCode != null) break;
      await sleep(200);
    }
  }
  if (!version) throw new Error(`Chrome debug port did not open\n${log.slice(-2000)}`);
  let page = null;
  for (let i = 0; i < 25; i++) {
    const list = JSON.parse(await httpGet(`http://127.0.0.1:${debugPort}/json/list`));
    page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (page) break;
    await sleep(200);
  }
  if (!page) throw new Error('Chrome did not expose a page target');
  const wsUrl = page.webSocketDebuggerUrl.replace('://localhost', '://127.0.0.1');
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', () => reject(new Error('DevTools WebSocket failed')));
  });
  const cdp = new Cdp(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  return { cdp, ws, userDir };
}

async function openUrl(cdp, url) {
  const loaded = cdp.nextLoad();
  await cdp.send('Page.navigate', { url });
  await Promise.race([
    loaded,
    sleep(15000).then(() => { throw new Error(`timed out loading ${url}`); }),
  ]);
  // The index fetch finishes after loadEventFired.
  await sleep(200);
}

async function poll(cdp, expression, timeoutMs, label) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    last = await cdp.evaluate(expression);
    if (last) return last;
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${label}; last=${JSON.stringify(last)}`);
}

async function screenshot(cdp) {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await mkdir(path.dirname(shotPath), { recursive: true });
  await writeFile(shotPath, Buffer.from(shot.data, 'base64'));
}

function sha256File(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function assertClean(bucket, label) {
  const interesting = bucket.filter((line) => {
    if (!line) return false;
    // Chrome requests /favicon.ico even when the page links an SVG icon.
    if (/favicon\.ico/i.test(line)) return false;
    return true;
  });
  if (interesting.length) {
    fail(`${label} reported problems:\n` + interesting.join('\n'));
  }
}

async function positive(cdp) {
  const bucket = [];
  watchPage(cdp, bucket);
  await openUrl(cdp, `http://127.0.0.1:${pagePort}/`);
  const title = await cdp.evaluate('document.title');
  if (title !== 'MeshCore LTE Repeater Web Flasher') fail(`unexpected title: ${title}`);

  await poll(cdp, `document.querySelectorAll('#board option').length === 2`, 10000, 'two boards');
  const names = await cdp.evaluate(`[...document.querySelectorAll('#board option')].map((o) => o.textContent)`);
  if (!names.includes('RAK4631 + RAK5860 (BG77 LTE)')) fail('RAK board missing from the picker');
  if (!names.includes('LilyGO T-SIM7670G / T-SIM7672G (ESP32-S3)')) fail('T-SIM board missing from the picker');

  await cdp.evaluate(`(() => {
    const sel = document.getElementById('board');
    sel.value = 'rak4631-rak5860-lte';
    sel.dispatchEvent(new Event('change'));
    return sel.value;
  })()`);
  await poll(cdp, `document.querySelectorAll('#version option').length >= 1`, 5000, 'version options');
  const versionText = await cdp.evaluate(`document.getElementById('version').selectedOptions[0].textContent`);
  if (!String(versionText).includes('v1.19.0')) fail(`version picker did not show v1.19.0 (${versionText})`);

  const serialReport = await cdp.evaluate(`(() => {
    const box = document.getElementById('browser-status');
    const present = !!(navigator.serial && typeof navigator.serial.requestPort === 'function');
    return { reported: box.dataset.serial, present, text: box.textContent };
  })()`);
  if (serialReport.reported !== (serialReport.present ? 'yes' : 'no')) {
    fail(`serial presence mismatch: ${JSON.stringify(serialReport)}`);
  }
  if (!/Web Serial/.test(serialReport.text || '')) fail('browser check does not mention Web Serial');

  const index = JSON.parse(await readFile(path.join(flasherRoot, 'firmware/index.json'), 'utf8'));
  const rak = index.boards.find((b) => b.id === 'rak4631-rak5860-lte');
  const version = rak.versions.find((v) => v.version === 'v1.19.0');
  const wanted = {};
  for (const role of ['dfu-zip', 'uf2']) {
    const file = version.files.find((f) => f.role === role);
    const buf = await readFile(path.join(flasherRoot, 'firmware', file.path));
    if (buf.length !== file.size) fail(`${role} size on disk ${buf.length} != index ${file.size}`);
    const digest = sha256File(buf);
    if (digest !== file.sha256) fail(`${role} disk sha256 does not match the index`);
    wanted[role] = file.sha256;
  }

  await poll(cdp, `!document.getElementById('btn-verify').disabled`, 5000, 'verify button enabled');
  await cdp.evaluate(`document.getElementById('btn-verify').click()`);
  const state = await poll(
    cdp,
    `document.getElementById('verify-result').dataset.state || ''`,
    60000,
    'verify result',
  );
  const resultText = await cdp.evaluate(`document.getElementById('verify-result').textContent`);
  const hashText = await cdp.evaluate(`document.getElementById('verify-files').textContent`);
  if (state !== 'ok') fail(`verify did not succeed (${state}): ${resultText}\n${hashText}`);
  for (const [role, digest] of Object.entries(wanted)) {
    if (!hashText.includes(digest)) fail(`page did not show the ${role} sha256 ${digest}`);
  }
  if (!/Every file matches the index/.test(resultText || '')) fail(`unexpected verify text: ${resultText}`);

  const uf2 = await cdp.evaluate(`(() => {
    const a = document.getElementById('uf2-link');
    return { hidden: a.hidden, href: a.getAttribute('href') || '', text: a.textContent };
  })()`);
  if (uf2.hidden || !uf2.href.includes('.uf2')) fail(`UF2 link is not offered: ${JSON.stringify(uf2)}`);

  await assertClean(bucket, 'positive page');
  await screenshot(cdp);
}

async function negative(cdp) {
  const bucket = [];
  watchPage(cdp, bucket);
  const copy = await mkdtemp(path.join(tmpdir(), 'flasher-bad-'));
  await cp(flasherRoot, copy, {
    recursive: true,
    filter: (src) => !src.includes(`${path.sep}.wrangler`),
  });
  const indexPath = path.join(copy, 'firmware/index.json');
  const doc = JSON.parse(await readFile(indexPath, 'utf8'));
  const rak = doc.boards.find((b) => b.id === 'rak4631-rak5860-lte');
  const file = rak.versions[0].files.find((f) => f.role === 'dfu-zip');
  const flipped = (file.sha256[0] === '0' ? '1' : '0') + file.sha256.slice(1);
  file.sha256 = flipped;
  await writeFile(indexPath, JSON.stringify(doc, null, 2) + '\n');
  await startServer(copy, badPort);
  await openUrl(cdp, `http://127.0.0.1:${badPort}/`);
  await poll(cdp, `document.querySelectorAll('#board option').length === 2`, 10000, 'bad-index boards');
  await cdp.evaluate(`(() => {
    const sel = document.getElementById('board');
    sel.value = 'rak4631-rak5860-lte';
    sel.dispatchEvent(new Event('change'));
  })()`);
  await poll(cdp, `!document.getElementById('btn-verify').disabled`, 5000, 'bad-index verify button');
  await cdp.evaluate(`document.getElementById('btn-verify').click()`);
  const state = await poll(
    cdp,
    `document.getElementById('verify-result').dataset.state || ''`,
    60000,
    'corrupted-hash result',
  );
  const resultText = await cdp.evaluate(`document.getElementById('verify-result').textContent`);
  const flashDisabled = await cdp.evaluate(`document.getElementById('btn-flash').disabled`);
  const espDisabled = await cdp.evaluate(`document.getElementById('btn-flash-esp').disabled`);
  if (state !== 'error') fail(`corrupted sha256 was not refused (state=${state}): ${resultText}`);
  if (!/Refusing to continue/.test(resultText || '')) fail(`refusal text missing: ${resultText}`);
  if (!flashDisabled || !espDisabled) fail('flash buttons stayed enabled after a hash mismatch');
  await assertClean(bucket, 'negative page');
  await rm(copy, { recursive: true, force: true });
}

async function main() {
  const indexPath = path.join(flasherRoot, 'firmware/index.json');
  try {
    await readFile(indexPath);
  } catch {
    console.error('flasher/firmware/index.json is missing. Run tools/web-flasher/preview.sh --stage-only');
    process.exit(1);
  }
  await startServer(flasherRoot, pagePort);
  const { cdp, ws } = await launchChrome();
  try {
    await positive(cdp);
    await negative(cdp);
  } finally {
    try { ws.close(); } catch { /* already closed */ }
  }
  if (problems.length) {
    console.error(problems.join('\n\n'));
    process.exitCode = 1;
    return;
  }
  console.log(`headless check passed; screenshot ${shotPath}`);
}

async function shutdown() {
  for (const child of children) {
    if (child.exitCode == null && child.signalCode == null) {
      child.kill('SIGTERM');
    }
  }
  await sleep(300);
  for (const child of children) {
    if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL');
  }
}

main()
  .catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  })
  .finally(shutdown);
