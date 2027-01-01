'use strict';
// A routine's first process, started with its prompt held: when it is stopped,
// when a second one follows, and what is left behind.
//
// The real scheduler is driven with a stand-in for spawnClaude and for the
// signal a stop sends, so a test decides what the process says and when it
// ends. Every timer set is kept with its delay, and a test fires the one it
// wants, so a limit is read rather than waited for.
const { test, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const config = require('../../lib/config.js');
const claude = require('../../lib/runtime/claude.js');
const { makeTempDir, cleanup } = require('../helpers/workspace.js');
const { routineArgv } = require('../tools/claude-cli-agent-load-probe.js');
const MEASURED = require('../fixtures/claude-cli-agent-load.json').cases.filter((c) => c.agent !== null);
after(cleanup);

const SCHEDULER_KEY = require.resolve('../../lib/scheduler.js');
const NAME = 'Zo\u00eb';
const AGENT = { id: 'runner', name: NAME, fileName: 'runner.md', description: 'Runs' };
const KEY = 'runner:r';
const real = { spawnClaude: claude.spawnClaude, killProcessTree: claude.killProcessTree, setTimeout: global.setTimeout, clearTimeout: global.clearTimeout, home: process.env.HOME };
const wait = (ms) => new Promise((r) => real.setTimeout(r, ms));

let sched;
let children;
let signals;
let timers;
let prev;
let makeChild;
beforeEach(() => {
  children = []; signals = []; timers = new Map();
  prev = { workspace: config.getWorkspace(), deps: claude.wireClaudeRuntimeDeps({ getActualPort: () => 0 }), cached: require.cache[SCHEDULER_KEY] };
  config.setWorkspace(makeTempDir('rundock-held-prompt-'));
  process.env.HOME = makeTempDir('rundock-held-prompt-home-');
  makeChild = () => {
    const child = Object.assign(new EventEmitter(), { stdout: Object.assign(new EventEmitter(), { resume() {} }), wrote: [], ended: false });
    child.stdin = { write(line, cb) { child.wrote.push(JSON.parse(line)); if (typeof cb === 'function') cb(); return true; }, end() { child.ended = true; } };
    return child;
  };
  claude.spawnClaude = (args, options) => { const child = makeChild(options); children.push(Object.assign(child, { args })); return child; };
  // Only recorded. The real one drops a held prompt too, and a fake that did
  // would hide a scheduler that doesn't.
  claude.killProcessTree = (child, signal) => { signals.push([children.indexOf(child), signal]); };
  global.setTimeout = /** @type {any} */ ((fn, ms) => { const t = { ms, fn, unref() {} }; timers.set(t, t); return t; });
  global.clearTimeout = /** @type {any} */ ((t) => { timers.delete(t); });
  delete require.cache[SCHEDULER_KEY];
  sched = require(SCHEDULER_KEY);
  sched.wireSchedulerDeps({ getWssClients: () => [] });
});
afterEach(() => {
  Object.assign(claude, { spawnClaude: real.spawnClaude, killProcessTree: real.killProcessTree });
  Object.assign(global, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout });
  process.env.HOME = real.home;
  claude.wireClaudeRuntimeDeps(prev.deps);
  config.setWorkspace(prev.workspace);
  if (prev.cached) require.cache[SCHEDULER_KEY] = prev.cached; else delete require.cache[SCHEDULER_KEY];
});

const start = (agent = AGENT) => { sched.executeRoutine(agent, { name: 'r', prompt: 'do the work' }, KEY); return children[0]; };
const fire = (ms) => { const [t] = [...timers.values()].filter((x) => x.ms === ms).slice(-1); assert.ok(t, `a timer of ${ms} ms`); timers.delete(t); t.fn(); };
// Every timer set so far of up to `ms`.
const pass = (ms) => { for (const t of [...timers.values()]) if (t.ms <= ms && timers.delete(t)) t.fn(); };
const delays = () => [...timers.values()].map((t) => t.ms);
const asked = (child, subtype) => child.wrote.find((l) => l.request && l.request.subtype === subtype).request_id;
const line = (child, subtype, response) => Buffer.from(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: asked(child, subtype), response } }) + '\n');
const lists = (child, ...names) => child.stdout.emit('data', line(child, 'initialize', { agents: names.map((name) => ({ name })) }));
const connectors = (child, ...statuses) => child.stdout.emit('data', line(child, 'mcp_status', { mcpServers: statuses.map((status, i) => ({ name: `connector ${i}`, status })) }));
const prompts = (child) => child.wrote.filter((l) => l.type === 'user').map((l) => l.message.content);
const record = () => sched.readRunRecords()[0];
const sessionOf = (child) => child.args[child.args.indexOf('--session-id') + 1];

test('the prompt goes once the agent is listed, and stdin is ended once it is written', () => {
  const child = start();
  connectors(child, 'connected');
  assert.deepStrictEqual([prompts(child), child.ended], [[], false], 'held until the agents are known');
  // The name is cut in the middle of a character.
  const answer = line(child, 'initialize', { agents: [{ name: 'claude' }, { name: NAME }] });
  const cut = answer.indexOf(0xc3) + 1;
  assert.ok(cut > 0);
  child.stdout.emit('data', answer.subarray(0, cut));
  child.stdout.emit('data', answer.subarray(cut));
  assert.deepStrictEqual([prompts(child), child.ended], [['do the work'], true]);
  lists(child, NAME);
  assert.strictEqual(prompts(child).length, 1, 'once');
  child.emit('exit', 0);
  child.emit('close', 0);
  assert.deepStrictEqual([record().status, children.length, timers.size], ['succeeded', 1, 0]);
});

// What the real Claude Code listed for each agent file, as
// test/tools/claude-cli-agent-load-probe.js recorded it.
for (const c of MEASURED) {
  test(`given what Claude Code listed, the prompt ${c.observed.loaded ? 'goes' : 'is not sent and the routine starts again'}: ${c.name}`, () => {
    const child = start({ ...AGENT, name: c.agent });
    const args = child.args.filter((a) => a !== claude.INHERIT_MARKER);
    assert.deepStrictEqual(args.slice(args.indexOf('--print')), routineArgv('', sessionOf(child), c.agent, true).slice(2), 'started as the probe started it');
    connectors(child, 'connected');
    lists(child, ...c.observed.listed.split(', '));
    assert.deepStrictEqual([prompts(child), signals], c.observed.loaded ? [['do the work'], []] : [[], [[0, 'SIGTERM']]]);
    child.emit('exit', 0);
    assert.deepStrictEqual(children.slice(1).map((next) => next.args.at(-1)), c.observed.loaded ? [] : ['do the work']);
  });
}

test('stdin stays open while a connector holds the prompt', () => {
  const child = start();
  connectors(child, 'pending');
  lists(child, NAME);
  assert.deepStrictEqual([prompts(child), child.ended], [[], false]);
  fire(8000);
  assert.deepStrictEqual([prompts(child), child.ended], [['do the work'], true]);
});

test('a process that ends before it answers is followed by one with the prompt on its command line', () => {
  const child = start();
  const first = record().sessionId;
  child.emit('exit', 0);
  assert.strictEqual(children.length, 2);
  assert.strictEqual(children[1].args.at(-1), 'do the work');
  assert.deepStrictEqual([record().status, record().sessionId], ['running', sessionOf(children[1])], 'the record names it while it runs');
  assert.notStrictEqual(record().sessionId, first);
  child.emit('close', 0);
  assert.strictEqual(record().status, 'running', 'the first one\'s ending is not the run\'s');
  children[1].emit('close', 2);
  assert.deepStrictEqual([record().status, 'notice' in record(), children.length, timers.size], ['failed', false, 2, 0]);
});

test('a process that never started is recorded as failed, with its reason, and no second one is started', () => {
  const child = start();
  child.emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
  child.emit('close', -2);
  assert.deepStrictEqual([record().status, record().error, children.length, timers.size], ['failed', 'spawn claude ENOENT', 1, 0]);
});

test('with no answer 20 seconds after the start the process is stopped, by force if it will not go, and only then does the second start', () => {
  const child = start();
  connectors(child, 'connected');
  fire(20000);
  assert.deepStrictEqual([signals, children.length], [[[0, 'SIGTERM']], 1]);
  lists(child, NAME);
  assert.deepStrictEqual(prompts(child), [], 'a late answer gets no prompt');
  fire(2000);
  assert.deepStrictEqual([signals, children.length], [[[0, 'SIGTERM'], [0, 'SIGKILL']], 1]);
  child.emit('exit', null);
  assert.deepStrictEqual([children.length, timers.size], [2, 0]);
});

for (const [when, reach, signal, left] of [
  ['before the agents are known', () => {}, 'SIGTERM', [2000]],
  ['while a connector is loading', (c) => { lists(c, NAME); connectors(c, 'pending'); }, 'SIGTERM', [2000]],
  ['while the process is being stopped to start the routine again', (c) => lists(c, 'claude'), 'SIGKILL', []],
]) {
  test(`a stop ${when}: no prompt, no second process, no timer, and a run recorded as stopped`, () => {
    const child = start();
    reach(child);
    assert.strictEqual(sched.cancelRun(sched.runningRuns()[0].id), true);
    // The one timer left forces the end, and goes with the process.
    assert.deepStrictEqual([signals.at(-1), delays()], [[0, signal], left]);
    // The process lives on past every limit, and its answers come late.
    pass(20000);
    lists(child, NAME);
    connectors(child, 'connected');
    assert.deepStrictEqual([prompts(child), children.length, timers.size], [[], 1, 0]);
    assert.deepStrictEqual(signals.at(-1), [0, 'SIGKILL']);
    child.emit('exit', null);
    child.emit('close', null);
    assert.deepStrictEqual([prompts(child), children.length, timers.size, record().status], [[], 1, 0, 'cancelled']);
  });
}

test('a process that goes when it is asked leaves no timer', () => {
  const child = start();
  sched.cancelRun(sched.runningRuns()[0].id);
  child.emit('exit', null);
  assert.deepStrictEqual([signals, timers.size, record().status], [[[0, 'SIGTERM']], 0, 'cancelled']);
});

test('a process that ignores a stop while its prompt is held is ended by force, with no second request', () => {
  const child = start();
  lists(child, NAME);
  connectors(child, 'pending');
  sched.cancelRun(sched.runningRuns()[0].id);
  fire(2000);
  assert.deepStrictEqual(signals, [[0, 'SIGTERM'], [0, 'SIGKILL']]);
  child.emit('exit', null);
  assert.deepStrictEqual([record().status, sched.runningRuns().length, children.length, timers.size], ['cancelled', 0, 1, 0]);
});

test('a stop once the prompt is written asks the process to end, and nothing forces it', () => {
  const child = start();
  lists(child, NAME);
  connectors(child, 'connected');
  assert.deepStrictEqual(prompts(child), ['do the work']);
  sched.cancelRun(sched.runningRuns()[0].id);
  assert.deepStrictEqual([signals, timers.size], [[[0, 'SIGTERM']], 0]);
  child.emit('exit', null);
  assert.strictEqual(record().status, 'cancelled');
});

test('a process that ends cleanly with its prompt still held did nothing, and the run says so', () => {
  const child = start();
  lists(child, NAME);
  connectors(child, 'pending');
  child.emit('exit', 0);
  assert.deepStrictEqual([record().status, record().error, children.length], ['failed', 'Claude Code stopped before it was given the routine\'s prompt.', 1]);
});

test('a process the agent left holding stdout does not hold the routine', async () => {
  // Answers as Claude Code does, and on its prompt starts a process that keeps
  // its stdout, names it on stderr, and exits.
  const CHILD = `require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.type === 'control_request') { console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { agents: [{ name: 'Zo\\u00eb' }], mcpServers: [] } } })); return; }
    const kid = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: ['ignore', 'inherit', 'ignore'], detached: true });
    require('fs').writeFileSync('holder', String(kid.pid));
    process.exit(0);
  });`;
  Object.assign(global, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout });
  const dir = config.getWorkspace();
  makeChild = (options) => spawn(process.execPath, ['-e', CHILD], { cwd: dir, stdio: options.stdio });
  let holder = 0;
  let closed = false;
  try {
    start().on('close', () => { closed = true; });
    for (let i = 0; i < 1000 && record().status === 'running'; i++) await wait(10);
    holder = Number(require('node:fs').readFileSync(`${dir}/holder`, 'utf8'));
    process.kill(holder, 0); // it is still running
    assert.deepStrictEqual([record().status, closed, sched.runningRuns().length], ['succeeded', false, 0]);
  } finally { if (holder) process.kill(holder, 'SIGKILL'); }
});
