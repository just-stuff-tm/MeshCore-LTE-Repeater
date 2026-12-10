import { assessSupport } from './browser-support.js';
import { fetchVerified } from './download.js';
import { describeSerialError } from './errors.js';
import { espPlan, flashEsp } from './esp-flow.js';
import {
  defaultOtaUrl, defaultVersion, fileByRole, firmwareUrl, parseIndex, safeHttpUrl,
} from './firmware-index.js';
import { ADAFRUIT_VID } from './ports.js';
import { flashRak } from './rak-flow.js';
import { classifySelfTest, runModemSelfTest, VERSION_COMMANDS } from './selftest.js';
import { SerialCli, waitMs } from './serial-cli.js';
import {
  BANDWIDTHS, buildSetupCommands, displayCommand, passwordFromCommand, redactSecret,
} from './setup.js';

const $ = (id) => document.getElementById(id);

const support = assessSupport(navigator);
let indexDoc = null;
let verified = null;
let busy = false;
let abort = null;
let appPort = null;
let cli = null;
let otaUrlTouched = false;

function versionKey(v) {
  return `${v.version}\t${v.build}`;
}

function appendLog(pane, message, date = new Date()) {
  const line = document.createElement('div');
  const ts = document.createElement('time');
  ts.dateTime = date.toISOString();
  ts.textContent = date.toISOString().slice(11, 23);
  const msg = document.createElement('span');
  msg.textContent = message;
  line.append(ts, msg);
  pane.append(line);
  pane.scrollTop = pane.scrollHeight;
}

function flashLog(message) { appendLog($('flash-log'), message); }
function setupLog(message) { appendLog($('setup-log'), message); }

function currentBoard() {
  if (!indexDoc) return null;
  return indexDoc.boards.find((b) => b.id === $('board').value) || null;
}

function currentVersion() {
  const board = currentBoard();
  if (!board) return null;
  return board.versions.find((v) => versionKey(v) === $('version').value) || null;
}

function setBusy(on) {
  busy = on;
  const ids = [
    'board', 'version', 'btn-verify', 'btn-flash', 'btn-flash-esp', 'esp-baud',
    'btn-setup-connect', 'btn-apply', 'btn-self-test', 'btn-versions', 'pw-toggle',
    'radio-preset', 'node-name', 'admin-pw', 'path-hash', 'multi-acks', 'ota-url',
    'ota-pubkey', 'reboot', 'freq', 'bw', 'sf', 'cr',
  ];
  for (const id of ids) {
    const node = $(id);
    if (node) node.disabled = on;
  }
  $('btn-cancel').disabled = !on;
  if (!on) updateActions();
}

function updateActions() {
  if (busy) return;
  const board = currentBoard();
  const serialOk = support.serial;
  const haveFiles = !!(verified && board && verified.boardId === board.id
    && currentVersion() && verified.versionKey === versionKey(currentVersion()));
  $('btn-verify').disabled = !support.subtle || !currentVersion();
  $('btn-flash').disabled = !(serialOk && haveFiles && board && board.method === 'nrf52-dfu');
  $('btn-flash-esp').disabled = !(serialOk && haveFiles && board && board.method === 'esptool');
  const setupReady = serialOk && board && board.method === 'nrf52-dfu';
  $('btn-setup-connect').disabled = !setupReady;
  $('btn-apply').disabled = !setupReady;
  $('btn-self-test').disabled = !setupReady;
  $('btn-versions').disabled = !setupReady;
  $('btn-cancel').disabled = true;
}

function renderSupport() {
  const box = $('browser-status');
  box.dataset.serial = support.serial ? 'yes' : 'no';
  box.dataset.subtle = support.subtle ? 'yes' : 'no';
  box.replaceChildren();
  for (const message of support.messages) {
    const p = document.createElement('p');
    p.textContent = message;
    box.append(p);
  }
}

function fillSelect(select, values, selected) {
  select.replaceChildren();
  for (const value of values) {
    const opt = document.createElement('option');
    opt.value = String(value);
    opt.textContent = String(value);
    select.append(opt);
  }
  if (selected != null) select.value = String(selected);
}

function renderVersionMeta() {
  const box = $('version-meta');
  box.replaceChildren();
  const version = currentVersion();
  if (!version) return;
  const rows = [
    ['Version', version.version || ''],
    ['Build', version.build || ''],
    ['Released', version.released || ''],
    ['Channel', version.channel || ''],
  ];
  for (const [label, value] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    box.append(dt, dd);
  }
  const href = version.notes_url ? safeHttpUrl(version.notes_url) : null;
  if (href) {
    const dt = document.createElement('dt');
    dt.textContent = 'Notes';
    const dd = document.createElement('dd');
    const a = document.createElement('a');
    a.href = href;
    a.rel = 'noopener noreferrer';
    a.target = '_blank';
    a.textContent = 'Release notes';
    dd.append(a);
    box.append(dt, dd);
  }
  updateUf2();
}

function updateUf2() {
  const version = currentVersion();
  const uf2 = version && fileByRole(version, 'uf2');
  const link = $('uf2-link');
  const hash = $('uf2-hash');
  if (!uf2) {
    link.hidden = true;
    hash.textContent = 'This version does not include a UF2 file.';
    return;
  }
  link.hidden = false;
  link.href = firmwareUrl(uf2);
  link.download = uf2.name;
  link.textContent = `Download ${uf2.name}`;
  hash.textContent = `Index SHA-256 ${uf2.sha256} (${uf2.size} bytes)`;
}

function showBoard(board) {
  const rak = !!(board && board.method === 'nrf52-dfu');
  const esp = !!(board && board.method === 'esptool');
  $('rak-panel').hidden = !rak;
  $('esp-panel').hidden = !esp;
  $('setup-rak').hidden = !rak;
  $('setup-tsim').hidden = !esp;
  if (board && !otaUrlTouched) {
    $('ota-url').value = defaultOtaUrl(location, board.id);
  }
  if (board && indexDoc.ota_pubkey && !$('ota-pubkey').value) {
    $('ota-pubkey').value = indexDoc.ota_pubkey;
  }
}

function fillVersions() {
  const board = currentBoard();
  const select = $('version');
  select.replaceChildren();
  if (!board) return;
  const chosen = defaultVersion(board.versions);
  for (const version of board.versions) {
    const opt = document.createElement('option');
    opt.value = versionKey(version);
    opt.textContent = `${version.version} · ${version.build} · ${version.channel || ''}`;
    select.append(opt);
  }
  if (chosen) select.value = versionKey(chosen);
  renderVersionMeta();
  showBoard(board);
}

function fillBoards() {
  const select = $('board');
  select.replaceChildren();
  for (const board of indexDoc.boards) {
    const opt = document.createElement('option');
    opt.value = board.id;
    opt.textContent = board.name;
    select.append(opt);
  }
  fillVersions();
  updateActions();
}

function clearVerified() {
  verified = null;
  const result = $('verify-result');
  result.textContent = '';
  result.dataset.state = '';
  $('verify-files').replaceChildren();
  $('verify-progress').value = 0;
  updateActions();
}

function addHashRow(text) {
  const li = document.createElement('li');
  li.textContent = text;
  $('verify-files').append(li);
}

function renderFooter() {
  const info = $('build-info');
  info.textContent = indexDoc.generated
    ? `Index generated ${indexDoc.generated}`
    : 'The firmware index has no generated timestamp.';
}

async function onVerify() {
  const board = currentBoard();
  const version = currentVersion();
  if (!board || !version) return;
  clearVerified();
  setBusy(true);
  abort = new AbortController();
  const list = version.files || [];
  const totalBytes = list.reduce((n, file) => n + (Number(file.size) || 0), 0) || 1;
  $('verify-progress').max = totalBytes;
  const files = new Map();
  let finished = 0;
  try {
    for (const file of list) {
      const got = await fetchVerified(firmwareUrl(file), file, {
        signal: abort.signal,
        onProgress(gotBytes) {
          $('verify-progress').value = Math.min(totalBytes, finished + gotBytes);
        },
      });
      finished += got.size;
      files.set(file.role, { meta: file, data: got.data, sha256: got.sha256 });
      addHashRow(`${file.role}  ${file.name}  ${got.size} bytes  sha256 ${got.sha256}`);
    }
    verified = { boardId: board.id, versionKey: versionKey(version), files };
    const result = $('verify-result');
    result.dataset.state = 'ok';
    result.textContent = 'Every file matches the index. You can flash.';
  } catch (err) {
    verified = null;
    if (err && err.verify && err.verify.sha256) {
      addHashRow(`rejected  sha256 ${err.verify.sha256}`);
    }
    const result = $('verify-result');
    result.dataset.state = 'error';
    const aborted = err && (err.name === 'AbortError' || err.message === 'Cancelled');
    result.textContent = aborted ? 'Cancelled.' : (err.message || String(err));
  } finally {
    abort = null;
    setBusy(false);
  }
}

function beginAbort() {
  if (abort) abort.abort();
}

async function onFlashRak() {
  const version = currentVersion();
  const zip = verified && verified.files.get('dfu-zip');
  if (!version || !zip) return;
  setBusy(true);
  abort = new AbortController();
  $('flash-progress').max = 1;
  $('flash-progress').value = 0;
  try {
    const result = await flashRak({
      zipBytes: zip.data,
      signal: abort.signal,
      onLog: flashLog,
      onProgress(done, total) {
        $('flash-progress').max = total || 1;
        $('flash-progress').value = done;
      },
      reconnect: requestReconnect,
    });
    appPort = result.appPort || null;
    if (cli) {
      try { await cli.close(); } catch { /* replaced */ }
      cli = null;
    }
    flashLog(appPort
      ? 'The board is back. You can apply settings below.'
      : 'Flash finished. Connect for setup when the application port is back.');
  } catch (err) {
    flashLog(describeSerialError(err));
  } finally {
    abort = null;
    setBusy(false);
  }
}

function requestReconnect({ kind }) {
  const button = $('btn-reconnect');
  const help = $('reconnect-help');
  button.hidden = false;
  button.disabled = false;
  button.textContent = kind === 'bootloader' ? 'Reconnect to the bootloader' : 'Reconnect';
  help.hidden = false;
  help.textContent = kind === 'bootloader'
    ? 'The board is in the bootloader, and the browser sees it as a new USB port. Click the button and choose that port.'
    : 'The board rebooted into the application. Click the button and choose its serial port to continue with setup.';
  return new Promise((resolve, reject) => {
    const signal = abort && abort.signal;
    const onClick = async () => {
      button.disabled = true;
      try {
        const port = await navigator.serial.requestPort({ filters: [{ usbVendorId: ADAFRUIT_VID }] });
        cleanup();
        resolve(port);
      } catch (err) {
        if (err && err.name === 'NotFoundError') {
          cleanup();
          reject(err);
          return;
        }
        button.disabled = false;
        flashLog(describeSerialError(err));
      }
    };
    const onAbort = () => {
      cleanup();
      const err = new Error('Cancelled');
      err.name = 'AbortError';
      reject(err);
    };
    function cleanup() {
      button.hidden = true;
      help.hidden = true;
      button.removeEventListener('click', onClick);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    button.addEventListener('click', onClick);
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort);
    }
  });
}

async function onFlashEsp() {
  const version = currentVersion();
  if (!version || !verified) return;
  let plan;
  try {
    plan = espPlan(version.files);
  } catch (err) {
    flashLog(err.message || String(err));
    return;
  }
  const images = [];
  for (const item of plan) {
    const got = verified.files.get(item.role);
    if (!got) {
      flashLog(`Missing verified file for ${item.role}. Download and verify again.`);
      return;
    }
    images.push({ data: got.data, address: item.address, role: item.role });
  }
  setBusy(true);
  abort = new AbortController();
  $('flash-progress').max = 1000;
  $('flash-progress').value = 0;
  try {
    flashLog(`Flashing ${images.map((img) => img.role).join(', ')} at ${$('esp-baud').value} baud.`);
    await flashEsp({
      images,
      baudrate: Number($('esp-baud').value),
      signal: abort.signal,
      onLog: flashLog,
      onProgress({ fileIndex, written, total, fileCount }) {
        const frac = (fileIndex + (total ? written / total : 0)) / fileCount;
        $('flash-progress').value = Math.round(frac * 1000);
      },
    });
    flashLog('Flash finished.');
  } catch (err) {
    flashLog(err.message || String(err));
  } finally {
    abort = null;
    setBusy(false);
  }
}

function readSetup() {
  return {
    name: $('node-name').value,
    preset: $('radio-preset').value,
    freq: $('freq').value,
    bw: $('bw').value,
    sf: $('sf').value,
    cr: $('cr').value,
    password: $('admin-pw').value,
    pathHashMode: $('path-hash').value,
    multiAcks: $('multi-acks').value,
    otaUrl: $('ota-url').value,
    otaPubkey: $('ota-pubkey').value,
    reboot: $('reboot').checked,
  };
}

function showSetupErrors(errors) {
  const list = $('setup-errors');
  list.replaceChildren();
  for (const message of errors) {
    const li = document.createElement('li');
    li.textContent = message;
    list.append(li);
  }
}

async function ensureCli() {
  if (cli) return cli;
  if (!appPort) throw new Error('Connect to the board first.');
  cli = new SerialCli(appPort);
  await cli.start();
  return cli;
}

async function onSetupConnect() {
  setBusy(true);
  try {
    appPort = await navigator.serial.requestPort({ filters: [{ usbVendorId: ADAFRUIT_VID }] });
    if (cli) {
      try { await cli.close(); } catch { /* replacing the session */ }
      cli = null;
    }
    setupLog('Setup port selected. It will open at 115200 when you send a command.');
  } catch (err) {
    setupLog(describeSerialError(err));
  } finally {
    setBusy(false);
  }
}

async function runCli(work) {
  setBusy(true);
  abort = new AbortController();
  try {
    const session = await ensureCli();
    await work(session, abort.signal);
  } catch (err) {
    setupLog(describeSerialError(err));
    if (cli) {
      try { await cli.close(); } catch { /* already closed */ }
      cli = null;
    }
  } finally {
    abort = null;
    setBusy(false);
  }
}

function logReply(cmd, reply) {
  const secret = passwordFromCommand(cmd);
  const text = redactSecret((reply.lines || []).join('\n'), secret);
  if (text) setupLog(text);
}

async function onApply() {
  const built = buildSetupCommands(readSetup());
  if (built.errors.length) {
    showSetupErrors(built.errors);
    return;
  }
  showSetupErrors([]);
  await runCli(async (session, signal) => {
    for (const cmd of built.commands) {
      setupLog(displayCommand(cmd));
      const reply = await session.transact(cmd.line, { signal, capMs: 4000 });
      logReply(cmd, reply);
      if (cmd.line === 'reboot') {
        try { await session.close(); } catch { /* the board dropped the port */ }
        cli = null;
        appPort = null;
      }
    }
  });
}

async function onSelfTest() {
  showSetupErrors([]);
  await runCli(async (session, signal) => {
    const result = await runModemSelfTest(
      (line, opts) => session.transact(line, { ...opts, signal }),
      {
        signal,
        capMs: 90000,
        intervalMs: 3000,
        sleep: (ms) => waitMs(ms, signal),
        onReply(_line, reply) {
          const text = (reply.lines && reply.lines.length) ? reply.lines.join('\n') : reply.text;
          if (text) setupLog(text);
        },
      },
    );
    const judged = classifySelfTest(result.text);
    setupLog(result.timedOut
      ? `Self-test still looks in progress after 90 seconds. Last reply: ${result.text}`
      : `Self-test finished. ${judged.hint || 'No pass/fail word in the reply.'}`);
    setupLog(result.text || '(empty reply)');
  });
}

async function onVersions() {
  showSetupErrors([]);
  await runCli(async (session, signal) => {
    for (const command of VERSION_COMMANDS) {
      setupLog(command);
      const reply = await session.transact(command, { signal, capMs: 4000 });
      logReply({ line: command, redact: false }, reply);
    }
  });
}

function wire() {
  fillSelect($('bw'), BANDWIDTHS, '62.5');
  fillSelect($('sf'), [5, 6, 7, 8, 9, 10, 11, 12], 7);
  fillSelect($('cr'), [5, 6, 7, 8], 5);
  $('board').addEventListener('change', () => {
    clearVerified();
    fillVersions();
    updateActions();
  });
  $('version').addEventListener('change', () => {
    clearVerified();
    renderVersionMeta();
    updateActions();
  });
  $('btn-verify').addEventListener('click', () => { onVerify().catch((err) => flashLog(err.message || String(err))); });
  $('btn-cancel').addEventListener('click', beginAbort);
  $('btn-flash').addEventListener('click', () => { onFlashRak().catch((err) => flashLog(err.message || String(err))); });
  $('btn-flash-esp').addEventListener('click', () => { onFlashEsp().catch((err) => flashLog(err.message || String(err))); });
  $('radio-preset').addEventListener('change', () => {
    $('custom-radio').hidden = $('radio-preset').value !== 'custom';
  });
  $('admin-pw').addEventListener('input', () => {
    const n = $('admin-pw').value.length;
    $('pw-warn').hidden = n === 0 || n >= 8;
  });
  $('pw-toggle').addEventListener('click', () => {
    const input = $('admin-pw');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    $('pw-toggle').textContent = show ? 'Hide password' : 'Show password';
    $('pw-toggle').setAttribute('aria-pressed', show ? 'true' : 'false');
  });
  $('ota-url').addEventListener('input', () => { otaUrlTouched = true; });
  $('setup-form').addEventListener('submit', (ev) => { ev.preventDefault(); onApply(); });
  $('btn-setup-connect').addEventListener('click', () => { onSetupConnect().catch((err) => setupLog(err.message || String(err))); });
  $('btn-apply').addEventListener('click', () => { onApply().catch((err) => setupLog(err.message || String(err))); });
  $('btn-self-test').addEventListener('click', () => { onSelfTest().catch((err) => setupLog(err.message || String(err))); });
  $('btn-versions').addEventListener('click', () => { onVersions().catch((err) => setupLog(err.message || String(err))); });
}

async function main() {
  renderSupport();
  wire();
  updateActions();
  try {
    const res = await fetch('firmware/index.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    indexDoc = parseIndex(await res.json());
  } catch (err) {
    $('index-error').textContent = `Could not load the firmware index (firmware/index.json). ${err.message || err}`;
    updateActions();
    return;
  }
  if (!indexDoc.boards.length) {
    $('index-error').textContent = 'The firmware index has no boards.';
    return;
  }
  renderFooter();
  fillBoards();
}

main().catch((err) => {
  const box = $('index-error');
  box.textContent = err && err.message ? err.message : String(err);
});
