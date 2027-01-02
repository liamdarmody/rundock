'use strict';
// A conversation's first message waits briefly for the agent's connectors.
//
// spawnClaude itself is driven, with a stand-in for the process: what reaches
// its stdin is read back, and its answers to `mcp_status` are given by hand.
// The limits are shortened in-process, and every timer the wait sets is
// counted, so one left running shows. A test of when a limit falls moves the
// clock by hand, so that the moment is exact however loaded the machine is.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const rt = require('../../lib/runtime/claude.js');
const helpers = require('../../lib/delegation/helpers.js');
const wait = require('../../lib/runtime/connector-wait.js');
const reconnect = require('../../lib/runtime/connector-reconnect.js');

const shipped = { ...wait };
const { noteListed } = reconnect;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const NEVER = 60000;

let prev;
let running;
const real = { setTimeout: global.setTimeout, clearTimeout: global.clearTimeout };
beforeEach(() => {
  Object.assign(wait, { ASK_AGAIN_MS: 5, LOADING_LIMIT_MS: NEVER, ANSWER_LIMIT_MS: NEVER });
  running = new Set();
});
afterEach(() => {
  Object.assign(global, real);
  Object.assign(wait, shipped);
  reconnect.noteListed = noteListed;
  if (prev) rt.wireClaudeRuntimeDeps(prev);
  prev = null;
});

// A clock that moves only when told: the timers `start` puts its count around.
function byHand(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  return { tick: (ms) => t.mock.timers.tick(ms), setTimeout: global.setTimeout, clearTimeout: global.clearTimeout };
}

// One process as spawnClaude starts it. `wrote` is what reached its stdin,
// bar the declaration; `asks` the requests among it, `messages` the rest.
function start({ convoId = 'c1', stdout = new EventEmitter(), onConnectorsWaiting = () => {}, clock = real } = {}) {
  const proc = Object.assign(new EventEmitter(), { stdout, exitCode: null });
  proc.wrote = [];
  proc.stdin = Object.assign(new EventEmitter(), {
    write(chunk, encoding, cb) { proc.wrote.push(chunk); if (typeof cb === 'function') cb(); return true; },
  });
  proc.kill = () => {};
  const was = helpers.HELPERS_ENABLED;
  helpers.HELPERS_ENABLED = false;
  const before = rt.wireClaudeRuntimeDeps({
    spawn: () => proc, onClaudeSpawn: () => {}, onConnectorsWaiting, lookupPlatform: () => 'linux', execSync: () => '/nonexistent/example/claude',
  });
  prev = prev || before;
  global.setTimeout = /** @type {any} */ ((fn, ms, ...a) => { const t = clock.setTimeout(() => { running.delete(t); fn(...a); }, ms); running.add(t); return t; });
  global.clearTimeout = /** @type {any} */ ((t) => { running.delete(t); clock.clearTimeout(t); });
  const log = console.warn;
  console.warn = () => {};
  try { rt.spawnClaude(['--agent', 'wren'], { env: convoId ? { RUNDOCK_CONVO_ID: convoId } : {} }); } finally {
    console.warn = log;
    helpers.HELPERS_ENABLED = was;
  }
  proc.asks = () => proc.wrote.filter((l) => l.includes('"mcp_status"')).map((l) => JSON.parse(l));
  proc.messages = () => proc.wrote.filter((l) => !l.includes('"mcp_status"'));
  // Claude Code's answer to the latest request.
  proc.says = (response) => proc.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'control_response', response: { request_id: proc.asks().pop().request_id, ...response } }) + '\n'));
  proc.lists = (...statuses) => proc.says({ subtype: 'success', response: { mcpServers: statuses.map((status, i) => ({ name: `helper-${i}`, status, config: {} })) } });
  return proc;
}
const message = (text) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n';
const ONE = message('one');
const askedAgain = async (proc, n) => { for (let i = 0; i < 400 && proc.asks().length < n; i++) await delay(5); assert.ok(proc.asks().length >= n, `asked ${n} times`); };

test('the first message is held while a connector is pending, and goes once the latest answer has none', async () => {
  const proc = start();
  assert.deepStrictEqual(proc.asks().map((a) => [a.type, a.request]), [['control_request', { subtype: 'mcp_status' }]]);
  proc.stdin.write(ONE);
  assert.deepStrictEqual(proc.messages(), [], 'held before the first answer');
  proc.lists('connected', 'pending');
  await askedAgain(proc, 2);
  proc.lists('pending', 'pending');
  await askedAgain(proc, 3);
  assert.deepStrictEqual(proc.messages(), [], 'and while one is loading');
  proc.lists('connected', 'connected');
  assert.deepStrictEqual(proc.messages(), [ONE]);
  const asked = proc.asks().length;
  await delay(40);
  assert.strictEqual(proc.asks().length, asked, 'asked no more');
  assert.strictEqual(running.size, 0, 'no timer is left');
});

test('an answer that arrives in pieces is read whole', () => {
  const proc = start();
  proc.stdin.write(ONE);
  const line = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: proc.asks()[0].request_id, response: { mcpServers: [] } } }) + '\n';
  proc.stdout.emit('data', Buffer.from('{"type":"system"}\n' + line.slice(0, 60)));
  assert.deepStrictEqual(proc.messages(), []);
  proc.stdout.emit('data', Buffer.from(line.slice(60)));
  assert.deepStrictEqual(proc.messages(), [ONE]);
});

test('the limits are 8 seconds from the first answer and 20 seconds from the start', () => {
  assert.deepStrictEqual([shipped.LOADING_LIMIT_MS, shipped.ANSWER_LIMIT_MS], [8000, 20000]);
});

test('a connector still pending at the limit after the first answer holds the message no longer', (t) => {
  wait.LOADING_LIMIT_MS = 80;
  const clock = byHand(t);
  const proc = start({ clock });
  proc.stdin.write(ONE);
  clock.tick(1000);
  proc.lists('pending');
  for (let i = 0; i < 7; i++) { clock.tick(10); proc.lists('pending'); }
  clock.tick(9);
  assert.deepStrictEqual(proc.messages(), [], 'held until just before the limit from the first answer');
  clock.tick(1);
  assert.deepStrictEqual(proc.messages(), [ONE], 'later answers start no new limit');
  assert.strictEqual(running.size, 0);
});

test('with no answer, the message goes at the limit from the start', (t) => {
  wait.ANSWER_LIMIT_MS = 80;
  const clock = byHand(t);
  const proc = start({ clock });
  clock.tick(30);
  proc.stdin.write(ONE);
  clock.tick(49);
  assert.deepStrictEqual(proc.messages(), [], 'held until just before the limit');
  clock.tick(1);
  assert.deepStrictEqual(proc.messages(), [ONE], 'counted from the start, not from the message');
});

test('a question that cannot be written neither stops the start nor loses the message', async () => {
  wait.ANSWER_LIMIT_MS = 30;
  const stdin = Object.assign(new EventEmitter(), { wrote: [], write(chunk) { if (chunk.includes('mcp_status')) throw new Error('closed'); stdin.wrote.push(chunk); return true; } });
  const proc = Object.assign(new EventEmitter(), { stdin, stdout: new EventEmitter() });
  wait.waitForConnectors(proc);
  stdin.write(ONE);
  await delay(120);
  assert.deepStrictEqual(stdin.wrote, [ONE]);
});

for (const [when, limits, answer] of [
  ['after the first answer', { LOADING_LIMIT_MS: 30 }, true],
  ['with no answer', { ANSWER_LIMIT_MS: 30 }, false],
]) {
  test(`a first message that comes after the limit ${when} goes at once`, async () => {
    Object.assign(wait, limits);
    const proc = start();
    if (answer) proc.lists('pending');
    await delay(120);
    proc.stdin.write(ONE);
    assert.deepStrictEqual(proc.messages(), [ONE]);
  });
}

const NOTHING = [
  ['an empty list', (p) => p.lists()],
  ['every connector final, one signed out and one failed', (p) => p.lists('connected', 'needs-auth', 'failed')],
  ['an error', (p) => p.says({ subtype: 'error', error: 'unknown' })],
  ['a success with no body', (p) => p.says({ subtype: 'success' })],
  ['a body with no list', (p) => p.says({ subtype: 'success', response: { mcpServers: 'none' } })],
];
for (const [what, answer] of NOTHING) {
  test(`nothing to wait for, no wait: ${what}, as the first answer and as a later one`, async () => {
    const first = start();
    first.stdin.write(ONE);
    answer(first);
    assert.deepStrictEqual(first.messages(), [ONE]);
    const later = start();
    later.stdin.write(ONE);
    later.lists('pending');
    await askedAgain(later, 2);
    assert.deepStrictEqual(later.messages(), []);
    answer(later);
    assert.deepStrictEqual(later.messages(), [ONE]);
  });
}

test('everything held is written once, in order and byte for byte, and nothing after it is held', () => {
  const proc = start();
  const two = `  ${message('two \u2028 \ud83d\ude80 "type":"control_request"')}`;
  const control = JSON.stringify({ type: 'control_request', request_id: 'x', request: { subtype: 'stop_task', task_id: 't' } }) + '\n';
  let called = 0;
  proc.stdin.write(ONE);
  proc.stdin.write(two, () => { called += 1; });
  proc.stdin.write(control);
  assert.deepStrictEqual(proc.messages(), [control], 'a control request is not held');
  proc.lists('connected');
  assert.deepStrictEqual(proc.messages(), [control, ONE, two]);
  assert.strictEqual(called, 1, 'with its callback');
  const three = message('three');
  proc.stdin.write(three);
  proc.lists('pending');
  proc.stdin.write(three);
  assert.deepStrictEqual(proc.messages(), [control, ONE, two, three, three]);
});

for (const [how, stop] of [
  ['a Stop', (p) => rt.killProcessTree(p, 'SIGTERM')],
  ['the process exiting', (p) => p.emit('exit', 1, null)],
  ['the process failing to start', (p) => p.emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }))],
]) {
  test(`${how} while a message is held: it is never written, and no timer is left`, async () => {
    Object.assign(wait, { LOADING_LIMIT_MS: 60, ANSWER_LIMIT_MS: 60 });
    const heard = [];
    for (const answered of [false, true]) {
      const proc = start({ onConnectorsWaiting: (p, info) => heard.push(info.waiting) });
      proc.stdin.write(ONE);
      if (answered) proc.lists('pending');
      const realError = console.error;
      console.error = () => {};
      try { stop(proc); } finally { console.error = realError; }
      assert.strictEqual(running.size, 0, 'no timer is left');
      // An answer already on its way, and both limits, come after it.
      proc.lists('connected');
      await delay(120);
      assert.deepStrictEqual(proc.messages(), []);
      assert.strictEqual(wait.isWaiting(proc), false);
    }
    assert.deepStrictEqual(heard, [true, false], 'the window is told the wait is over');
  });
}

// What is recorded of each process's answers, as the statuses it listed.
function recorded() {
  const heard = [];
  reconnect.noteListed = (workspace, convo, listed) => heard.push(listed.map((c) => c.status));
  return heard;
}
for (const [when, limits, answer] of [
  ['with no answer', { ANSWER_LIMIT_MS: 30 }, false],
  ['with a connector loading', { LOADING_LIMIT_MS: 30 }, true],
]) {
  test(`an answer that comes after the wait ended ${when} is recorded, once, and touches no message`, async () => {
    Object.assign(wait, limits);
    const heard = recorded();
    const proc = start();
    proc.stdin.write(ONE);
    if (answer) { proc.lists('pending'); await askedAgain(proc, 2); }
    await delay(120);
    assert.deepStrictEqual(proc.messages(), [ONE]);
    const before = [heard.length, proc.asks().length];
    proc.lists('pending');
    proc.lists('connected');
    assert.deepStrictEqual(heard.slice(before[0]), [['pending']], 'the one answer it was still owed');
    const two = message('two');
    proc.stdin.write(two);
    await delay(40);
    assert.deepStrictEqual(proc.messages(), [ONE, two], 'nothing is held, or written again');
    assert.strictEqual(proc.asks().length, before[1], 'and nothing more is asked');
    assert.strictEqual(running.size, 0);
  });
}

test('a process that has gone, or is being ended, is not listened to', async () => {
  const heard = recorded();
  for (const over of [false, true]) {
    for (const stop of [(p) => rt.killProcessTree(p, 'SIGTERM'), (p) => p.emit('exit', 1, null)]) {
      wait.ANSWER_LIMIT_MS = over ? 20 : NEVER;
      const proc = start();
      proc.stdin.write(ONE);
      if (over) await delay(80);
      stop(proc);
      proc.lists('connected');
      assert.deepStrictEqual(proc.messages(), over ? [ONE] : [], 'what it held stays as it was');
    }
  }
  assert.deepStrictEqual(heard, []);
});

test('asked again for a card, an answer that comes too late for it is recorded all the same', async () => {
  wait.STATUS_LIMIT_MS = 30;
  const heard = recorded();
  const proc = start();
  proc.lists('needs-auth');
  const given = [];
  wait.connectorStatuses(proc, (listed) => given.push(listed.map((c) => c.status)));
  await delay(120);
  proc.lists('connected');
  proc.emit('exit', 0);
  assert.deepStrictEqual(given, [['needs-auth']], 'the card is given one answer');
  assert.deepStrictEqual(heard, [['needs-auth'], ['connected']]);
});

test('the window is told only while a message is held for a connector that is pending', async () => {
  const heard = [];
  const proc = start({ onConnectorsWaiting: (p, info) => heard.push([p === proc, info.convoId, info.waiting]) });
  proc.lists('pending');
  assert.deepStrictEqual(heard, [], 'nothing is held yet');
  proc.stdin.write(ONE);
  proc.stdin.write(ONE);
  assert.deepStrictEqual(heard, [[true, 'c1', true]]);
  assert.strictEqual(wait.isWaiting(proc), true);
  await askedAgain(proc, 2);
  proc.lists('connected');
  assert.deepStrictEqual(heard, [[true, 'c1', true], [true, 'c1', false]]);
  const quick = start({ onConnectorsWaiting: () => heard.push('never') });
  quick.stdin.write(ONE);
  quick.lists('connected');
  assert.strictEqual(heard.length, 2, 'never when nothing was pending');
});

test('a process with no conversation, and one whose stdout cannot be read, are asked nothing and written to at once', () => {
  for (const proc of [start({ convoId: null }), start({ stdout: null })]) {
    proc.stdin.write(ONE);
    assert.deepStrictEqual(proc.wrote, [ONE]);
  }
});
