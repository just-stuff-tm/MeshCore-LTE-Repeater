import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySelfTest, readVersionCommands, runModemSelfTest, VERSION_COMMANDS } from '../js/selftest.js';

test('classifySelfTest is case-insensitive and FAIL wins over PASS', () => {
  assert.deepEqual(classifySelfTest('Started'), { running: true, hint: null });
  assert.deepEqual(classifySelfTest('still RUNNING'), { running: true, hint: null });
  assert.equal(classifySelfTest('modem PASS').hint, 'PASS');
  assert.equal(classifySelfTest('Result: Fail').hint, 'FAIL');
  assert.equal(classifySelfTest('err=timeout').hint, 'FAIL');
  assert.equal(classifySelfTest('PASS then ERR').hint, 'FAIL');
  assert.equal(classifySelfTest('no news').running, false);
  assert.equal(classifySelfTest('no news').hint, null);
});

test('self-test polls lte last until the reply leaves the running state', async () => {
  const sent = [];
  const replies = ['running', 'running', 'BG77 pass\ncsq 18'];
  const transact = async (line) => {
    sent.push(line);
    const text = line === 'lte test' ? 'test started' : replies.shift();
    return { text, lines: text.split('\n') };
  };
  const seen = [];
  const result = await runModemSelfTest(transact, {
    intervalMs: 5,
    capMs: 2000,
    sleep: async () => {},
    onReply: (line, reply) => seen.push([line, reply.text]),
  });
  assert.deepEqual(sent, ['lte test', 'lte last', 'lte last', 'lte last']);
  assert.equal(result.timedOut, false);
  assert.equal(result.hint, 'PASS');
  assert.equal(result.text, 'BG77 pass\ncsq 18');
  assert.equal(seen.at(-1)[0], 'lte last');
});

test('self-test stops at the cap and still returns the raw text', async () => {
  let now = 0;
  const transact = async (line) => {
    const text = line === 'lte test' ? 'started' : 'running';
    return { text, lines: [text] };
  };
  const result = await runModemSelfTest(transact, {
    intervalMs: 10,
    capMs: 25,
    sleep: async (ms) => { now += ms; },
  });
  assert.equal(result.timedOut, true);
  assert.equal(result.text, 'running');
  assert.equal(result.hint, null);
  assert.ok(result.polls >= 1);
});

test('read versions sends ver, lte ver, and get pwrmgt.support', async () => {
  const sent = [];
  const rows = await readVersionCommands(async (line) => {
    sent.push(line);
    return { text: `reply ${line}`, lines: [`reply ${line}`] };
  });
  assert.deepEqual(sent, VERSION_COMMANDS);
  assert.deepEqual(rows.map((r) => r.command), ['ver', 'lte ver', 'get pwrmgt.support']);
  assert.equal(rows[2].lines[0], 'reply get pwrmgt.support');
});
