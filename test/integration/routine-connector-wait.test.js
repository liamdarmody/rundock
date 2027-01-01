'use strict';
// A routine's prompt waits for its agent and its connectors to load, through
// the real scheduler and the stub runtime: what each process it starts reads
// and when, how the run is recorded, and that a connector's settings and the
// account's details reach nobody.
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/harness.js');
const scheduler = require('../../lib/scheduler.js');
const wait = require('../../lib/runtime/connector-wait.js');

const shipped = { ...wait };
// Planted in each connector's settings, as a secret there would be.
const PLANTED = 'planted-connector-setting';
const connector = (status) => ({ name: 'notes', status, config: { headers: { Authorization: PLANTED } } });
const LOADING = { servers: [connector('pending')] };
const LOADED = { servers: [connector('connected')] };
const PROMPT = 'Tidy the "notes":\n{"type":"user"} \u2028 \ud83d\ude80 caf\u00e9';
const DONE = [{ match: {}, turn: [{ text: 'Done.' }] }];

const logged = [];
const real = {};
let client;
let runs = 0;
before(async () => {
  for (const how of ['log', 'info', 'warn', 'error']) {
    real[how] = console[how];
    console[how] = (...args) => { logged.push(args.map(String).join(' ')); };
  }
  await h.boot();
  client = await h.connect();
});
after(async () => {
  Object.assign(console, real);
  await h.shutdown();
});
beforeEach(() => { Object.assign(wait, { ASK_AGAIN_MS: 20, LOADING_LIMIT_MS: 60000, ANSWER_LIMIT_MS: 60000 }); h.clearInvocations(); });
afterEach(() => { Object.assign(wait, shipped); });

// Written whole, since a stub reads it again for each line it is sent.
function scenario(control, rules = DONE, extra = {}) {
  const file = path.join(h.workspaceDir, 'stub-scenario.json');
  fs.writeFileSync(`${file}.next`, JSON.stringify({ logStdin: true, control, ...extra, rules }));
  fs.renameSync(`${file}.next`, file);
}
// One run of a routine: `ended` waits for its record to close.
function run(agentId = 'content-lead') {
  const key = `${agentId}:wait-${++runs}`;
  const agent = h.internal.discoverAgents().find((a) => a.id === agentId);
  assert.ok(agent && agent.fileName, 'an agent with a file');
  h.internal.executeRoutine(agent, { name: `wait-${runs}`, schedule: 'every day at 09:00', prompt: PROMPT }, key);
  const { id } = scheduler.runningRuns().find((r) => r.key === key);
  const record = () => scheduler.readRunRecords().find((r) => r.id === id);
  return { id, record, ended: async () => { await until(() => record().status !== 'running', 'the run ended'); return record(); } };
}
const until = async (pred, label) => assert.ok(await h.waitUntil(pred, { timeout: 20000 }), label);
const started = () => h.readInvocations();
const sessionOf = (i) => i.argv[i.argv.indexOf('--session-id') + 1];
// What each process read on stdin, in order.
const read = () => started().map((i) => h.readStdinLines().filter((l) => l.pid === i.pid).map((l) => JSON.parse(l.line)));
const kinds = () => read().map((lines) => lines.map((l) => (l.type === 'user' ? 'prompt' : l.request.subtype)));

test('the prompt is held while a connector is loading, and then given once, exactly as it is', async () => {
  scenario({ mcp_status: LOADING });
  const r = run();
  await until(() => kinds()[0]?.filter((k) => k === 'mcp_status').length >= 3, 'asked, and asked again');
  assert.ok(!kinds()[0].includes('prompt'), 'and the prompt is held');
  scenario({ mcp_status: LOADED });
  const record = await r.ended();
  assert.strictEqual(started().length, 1);
  assert.strictEqual(kinds()[0].filter((k) => k === 'prompt').length, 1);
  assert.deepStrictEqual(read()[0].pop(), { type: 'user', message: { role: 'user', content: PROMPT } }, 'last, after the answer that had none loading');
  assert.deepStrictEqual([record.status, record.error, record.sessionId], ['succeeded', null, sessionOf(started()[0])]);
});

test('a connector still loading at the limit holds the prompt no longer', async () => {
  wait.LOADING_LIMIT_MS = 150;
  scenario({ mcp_status: LOADING });
  assert.strictEqual((await run().ended()).status, 'succeeded');
  assert.strictEqual(kinds()[0].filter((k) => k === 'prompt').length, 1);
});

test('with no connectors the prompt goes after one answer', async () => {
  scenario({ mcp_status: { servers: [] } });
  assert.strictEqual((await run().ended()).status, 'succeeded');
  assert.deepStrictEqual(kinds(), [['mcp_status', 'initialize', 'prompt']]);
});

test('a run that fails after its prompt is recorded as failed, under the session that did the work, and is not run again', async () => {
  scenario({ mcp_status: LOADED }, [{ match: {}, turn: [{ text: 'No.' }], exitAfterTurn: 3 }]);
  const record = await run().ended();
  assert.strictEqual(started().length, 1);
  assert.deepStrictEqual([record.status, record.error, record.sessionId, 'notice' in record], ['failed', null, sessionOf(started()[0]), false]);
});

for (const [what, initialize] of [
  ['names other agents and not this one', { response: { agents: [{ name: 'claude' }, { name: 'content-lead-2' }] } }],
  ['has no list', { response: { agents: null } }],
  ['is an error', 'error'],
  ['has not come by the limit', 'none'],
]) {
  test(`when the answer about the loaded agents ${what}, that process gets no prompt and the routine runs once with it on the command line`, async () => {
    if (initialize === 'none') wait.ANSWER_LIMIT_MS = 300;
    scenario({ initialize, mcp_status: LOADED });
    const record = await run().ended();
    const [first, second, ...more] = started();
    assert.deepStrictEqual(more, []);
    assert.deepStrictEqual(h.readPrompts().map((p) => [p.pid, p.prompt]), [[second.pid, PROMPT]]);
    assert.ok(!kinds()[0].includes('prompt'));
    assert.strictEqual(h.pidAlive(first.pid), false);
    // The same command line but for the prompt, and a session of its own.
    const without = (argv) => argv.filter((a) => a !== sessionOf({ argv }));
    assert.deepStrictEqual(without(first.argv).slice(-2), ['--input-format', 'stream-json']);
    assert.deepStrictEqual(without(first.argv).slice(0, -2), without(second.argv).slice(0, -1));
    assert.strictEqual(second.argv.at(-1), PROMPT);
    assert.notStrictEqual(sessionOf(first), sessionOf(second));
    assert.deepStrictEqual([record.status, record.sessionId, 'notice' in record], ['succeeded', sessionOf(second), false]);
  });
}

test('an agent whose file did not load never runs without it unless the record says so', async () => {
  const file = path.join(h.workspaceDir, '.claude', 'agents', 'content-lead.md');
  const text = fs.readFileSync(file, 'utf8');
  try {
    const agent = h.internal.discoverAgents().find((a) => a.id === 'content-lead');
    fs.writeFileSync(file, `---\nname: ${agent.name}\n---\n`);
    scenario({ mcp_status: LOADED }, DONE, { loadAgentFiles: true });
    const record = await run().ended();
    assert.strictEqual(started().length, 3, 'held, refused, then the plain session');
    assert.deepStrictEqual(h.readPrompts().map((p) => p.pid), [started()[2].pid], 'only the last was given the work');
    assert.match(record.notice, /Claude Code said: --agent '[^']+' not found\./);
    assert.strictEqual(record.sessionId, sessionOf(started()[2]));
  } finally { fs.writeFileSync(file, text); }
});

test('a stop while a connector is loading ends the run as stopped, and the prompt is never read', async () => {
  wait.LOADING_LIMIT_MS = 600;
  scenario({ mcp_status: LOADING });
  const r = run();
  await until(() => kinds()[0]?.filter((k) => k === 'mcp_status').length >= 2, 'it waits');
  assert.strictEqual(scheduler.cancelRun(r.id), true);
  assert.strictEqual((await r.ended()).status, 'cancelled');
  await h.delay(900);
  assert.deepStrictEqual(h.readPrompts(), []);
  assert.strictEqual(started().length, 1);
});

test('a connector\'s settings and the account\'s details reach no window, log or stored file', async () => {
  const email = 'helper@example.com'; // in the stub's answer about its agents
  const since = client.messages.length;
  scenario({ mcp_status: [LOADING, LOADING, LOADED] });
  const record = await run().ended();
  assert.deepStrictEqual(kinds()[0].slice(0, 2), ['mcp_status', 'initialize'], 'it was asked for both');
  scenario({ initialize: ['error'], mcp_status: LOADING });
  await run().ended();
  await until(() => client.messages.length > since, 'the window hears of routines');
  const clean = (s) => !s.includes(PLANTED) && !s.includes(email) && !/mcpServers|control_response/.test(s);
  assert.ok(clean(JSON.stringify(client.messages)), 'no window');
  assert.ok(logged.length > 0 && clean(logged.join('\n')), 'no log');
  assert.ok(clean(JSON.stringify(record)), 'nor the run\'s record');
  const files = [h.workspaceDir, process.env.HOME].flatMap((dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith('stub-')).map((e) => path.join(e.parentPath, e.name)));
  assert.ok(files.some((f) => f.endsWith(`${record.id}.json`)), 'the record is among the files read');
  assert.deepStrictEqual(files.filter((f) => !clean(fs.readFileSync(f, 'utf8'))), [], 'no stored file');
});
