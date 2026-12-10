import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BANDWIDTHS, US_CANADA_RADIO, buildSetupCommands, displayCommand, passwordFromCommand, redactSecret,
} from '../js/setup.js';

const PUB = 'ab'.repeat(32);

function valid(over = {}) {
  return {
    name: 'North Tower',
    preset: 'us-ca',
    password: 'correct horse',
    pathHashMode: '1',
    multiAcks: '1',
    otaUrl: 'https://flash.example/ota/rak4631-rak5860-lte/latest.manifest',
    otaPubkey: 'AB'.repeat(32),
    reboot: true,
    ...over,
  };
}

function lines(values) {
  const out = buildSetupCommands(values);
  assert.deepEqual(out.errors, [], out.errors.join('; '));
  return out.commands;
}

test('valid preset builds the commands in order and redacts the password', () => {
  const commands = lines(valid());
  assert.deepEqual(commands.map((c) => c.line), [
    'set name North Tower',
    `set radio ${US_CANADA_RADIO}`,
    'set path.hash.mode 1',
    'set multi.acks 1',
    'password correct horse',
    'set lte.ota.url https://flash.example/ota/rak4631-rak5860-lte/latest.manifest',
    `set lte.ota.pubkey ${PUB}`,
    'reboot',
  ]);
  const pw = commands.find((c) => c.redact);
  assert.equal(pw.line.startsWith('password '), true);
  assert.equal(displayCommand(pw), 'password ********');
  assert.equal(displayCommand(pw).includes('correct horse'), false);
  assert.equal(passwordFromCommand(pw), 'correct horse');
  assert.equal(redactSecret('password set to correct horse', passwordFromCommand(pw)), 'password set to ********');
  for (const c of commands) {
    if (!c.redact) assert.equal(displayCommand(c), c.line);
  }
});

test('short passwords are sent (the 8 character warning is UI-only) and empty ones are skipped', () => {
  const short = lines(valid({ password: 'short', otaUrl: '', otaPubkey: '', reboot: false }));
  assert.equal(short.some((c) => c.line === 'password short' && c.redact), true);
  assert.equal(short.some((c) => c.line === 'reboot'), false);
  assert.equal(short.some((c) => c.line.startsWith('set lte.ota')), false);
  const none = lines(valid({ password: '' }));
  assert.equal(none.some((c) => c.redact), false);
});

test('custom radio accepts every boundary and every bandwidth', () => {
  const low = lines(valid({
    preset: 'custom', freq: '150', bw: '7.8', sf: '5', cr: '5', password: '', otaUrl: '', otaPubkey: '', reboot: false,
  }));
  assert.equal(low[1].line, 'set radio 150,7.8,5,5');
  const high = lines(valid({
    preset: 'custom', freq: '960', bw: '500', sf: '12', cr: '8', password: '', otaUrl: '', otaPubkey: '', reboot: false,
  }));
  assert.equal(high[1].line, 'set radio 960,500,12,8');
  for (const bw of BANDWIDTHS) {
    const cmds = lines(valid({
      preset: 'custom', freq: '433.175', bw, sf: '7', cr: '6', password: '', otaUrl: '', otaPubkey: '', reboot: false,
    }));
    assert.equal(cmds[1].line, `set radio 433.175,${bw},7,6`);
  }
});

test('a 200 character https URL is kept and the public key is lowercased', () => {
  const url = 'https://example.com/' + 'a'.repeat(200 - 'https://example.com/'.length);
  assert.equal(url.length, 200);
  const cmds = lines(valid({ otaUrl: url, otaPubkey: 'CD'.repeat(32) }));
  assert.equal(cmds.find((c) => c.line.startsWith('set lte.ota.url')).line, `set lte.ota.url ${url}`);
  assert.equal(cmds.find((c) => c.line.startsWith('set lte.ota.pubkey')).line, 'set lte.ota.pubkey ' + 'cd'.repeat(32));
});

function rejects(over, pattern) {
  const out = buildSetupCommands(valid(over));
  assert.equal(out.commands.length, 0, JSON.stringify(out));
  assert.ok(out.errors.some((e) => pattern.test(e)), out.errors.join(' | '));
  const blob = JSON.stringify(out.commands);
  assert.equal(blob.includes('\r'), false);
  assert.equal(blob.includes('\n'), false);
}

test('invalid names are rejected and not turned into commands', () => {
  rejects({ name: '' }, /1 to 31/);
  rejects({ name: 'a'.repeat(32) }, /1 to 31/);
  rejects({ name: 'a'.repeat(31) + ',' }, /comma/);
  rejects({ name: 'bad,name' }, /comma/);
  rejects({ name: 'line\rbreak' }, /control/);
  rejects({ name: 'line\nbreak' }, /control/);
  rejects({ name: 'esc\x1bape' }, /control/);
  rejects({ name: 'nul\x00byte' }, /control/);
  const injected = buildSetupCommands(valid({ name: 'ok\rpassword pwned' }));
  assert.equal(injected.commands.length, 0);
  assert.equal(JSON.stringify(injected).includes('pwned'), false);
});

test('custom radio ranges are enforced per field', () => {
  rejects({ preset: 'custom', freq: '149.999', bw: '62.5', sf: '7', cr: '5' }, /150 and 960/);
  rejects({ preset: 'custom', freq: '960.001', bw: '62.5', sf: '7', cr: '5' }, /150 and 960/);
  rejects({ preset: 'custom', freq: '433', bw: '40', sf: '7', cr: '5' }, /Bandwidth/);
  rejects({ preset: 'custom', freq: '433', bw: '62.6', sf: '7', cr: '5' }, /Bandwidth/);
  rejects({ preset: 'custom', freq: '433', bw: '62.5', sf: '4', cr: '5' }, /Spreading factor/);
  rejects({ preset: 'custom', freq: '433', bw: '62.5', sf: '13', cr: '5' }, /Spreading factor/);
  rejects({ preset: 'custom', freq: '433', bw: '62.5', sf: '7.5', cr: '5' }, /Spreading factor/);
  rejects({ preset: 'custom', freq: '433', bw: '62.5', sf: '7', cr: '4' }, /Coding rate/);
  rejects({ preset: 'custom', freq: '433', bw: '62.5', sf: '7', cr: '9' }, /Coding rate/);
  rejects({ preset: 'custom', freq: '433\r99', bw: '62.5', sf: '7', cr: '5' }, /control/);
});

test('path hash, multi-acks, url, and pubkey each fail closed', () => {
  rejects({ pathHashMode: '3' }, /Path hash/);
  rejects({ pathHashMode: '-1' }, /Path hash/);
  rejects({ pathHashMode: '1.5' }, /Path hash/);
  rejects({ pathHashMode: '' }, /Path hash/);
  rejects({ multiAcks: '2' }, /Multi-acks/);
  rejects({ multiAcks: '1\n0' }, /control|Multi-acks/);
  rejects({ otaUrl: 'http://example.com/a' }, /https:\/\//);
  rejects({ otaUrl: 'https://example.com/a b' }, /spaces/);
  rejects({ otaUrl: 'https://example.com/' + 'a'.repeat(200) }, /200/);
  rejects({ otaUrl: 'https://evil.example/\rpassword x' }, /control|spaces/);
  rejects({ otaPubkey: 'ab'.repeat(31) }, /64 hex/);
  rejects({ otaPubkey: 'ab'.repeat(32) + 'a' }, /64 hex/);
  rejects({ otaPubkey: 'zz'.repeat(32) }, /64 hex/);
  rejects({ otaPubkey: `${'ab'.repeat(16)} ${'ab'.repeat(16)}` }, /64 hex/);
  rejects({ password: 'secret\rset tx 30' }, /control/);
  const leaked = buildSetupCommands(valid({ password: 'secret\rset tx 30' }));
  assert.equal(JSON.stringify(leaked.commands).includes('set tx'), false);
});

test('31 character names and integer choices 0 and 2 are accepted', () => {
  const name = 'n'.repeat(31);
  const cmds = lines(valid({ name, pathHashMode: 0, multiAcks: 0, password: '', otaUrl: '', otaPubkey: '', reboot: false }));
  assert.equal(cmds[0].line, `set name ${name}`);
  assert.equal(cmds[2].line, 'set path.hash.mode 0');
  assert.equal(cmds[3].line, 'set multi.acks 0');
});
