'use strict';
// STOPPING WHILE HELPERS WORK, THROUGH THE SERVER AND A LEAD'S PROCESS.
//
// A row's Stop ends that helper alone. The page's message reaches the server,
// the server writes one control line to the lead's stdin, and the stub answers
// it on its stdout as Claude Code does (stub-claude, CONTROL LINES): what the
// lead was sent is read from the stub's own log of its stdin.
//
// The switch is a module attribute, turned on here after boot, and the
// workspace's hook settings are written again so every agent started
// afterwards puts its Agent calls to the hook.
//
// The team: Wren leads; Ash and Rowan (agent name example-research-lead)
// report to Wren.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/harness.js');
const { agentFile } = require('../helpers/workspace.js');
const fx = require('../fixtures/stream-json.js');
const words = require('../../public/room-words.js');
const helpers = require('../../lib/delegation/helpers.js');

const SHIPPED = { answerMs: helpers.STOP_ANSWER_MS };

let client;
before(async () => {
  await h.boot({
    agents: {
      wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 1 }),
      ash: agentFile({ name: 'ash', displayName: 'Ash', order: 2, reportsTo: 'wren' }),
      'example-research-lead': agentFile({ name: 'example-research-lead', displayName: 'Rowan', order: 3, reportsTo: 'wren' }),
    },
  });
  h.internal.stopScheduler();
  helpers.HELPERS_ENABLED = true;
  require('../../lib/workspace/scaffold.js').scaffoldWorkspace(h.workspaceDir);
  client = await h.connect();
});
const opened = new Set();
afterEach(() => {
  helpers.STOP_ANSWER_MS = SHIPPED.answerMs;
  for (const convo of opened) h.reapConvo(convo);
  opened.clear();
});
after(async () => {
  helpers.HELPERS_ENABLED = false;
  for (const m of client.messages.filter((x) => x.type === 'control_request')) {
    client.send({ type: 'permission_response', requestId: m.request_id, conversationId: m._conversationId || '', allow: false, card: true });
  }
  await h.delay(200);
  for (const { pid } of h.readInvocations()) {
    try { process.kill(pid, 'SIGKILL'); } catch (e) { /* already ended */ }
  }
  await h.shutdown();
});

// ---------------------------------------------------------------------------
// Scenario helpers
// ---------------------------------------------------------------------------

function open(prefix) {
  const convo = h.freshConvoId(prefix);
  opened.add(convo);
  return convo;
}
let seq = 0;
function agentCall(type) {
  const n = ++seq;
  return { id: `toolu_stop_${String(type).replace(/[^a-z]/gi, '')}_${n}`, input: { subagent_type: type, description: `${type} part ${n}`, prompt: `Brief number ${n} for ${type}.` } };
}
const say = (convo, text) => {
  const since = client.messages.length;
  client.send({ type: 'chat', conversationId: convo, agent: 'wren', content: text });
  return since;
};
const file = (name) => path.join(h.workspaceDir, `stop-${name}`);
const release = (name) => fs.writeFileSync(file(name), '');
const finishHelper = (c) => release(`finish-${c.id}`);
// The rule for one message of Wren's whose Agent calls are put to the hook.
// Each allowed helper runs until its own file exists.
function rule(text, calls, extra = {}) {
  return {
    match: { agent: 'wren', promptIncludes: text }, helpers: true, running: true,
    finishOn: Object.fromEntries(calls.map((c) => [c.id, file(`finish-${c.id}`)])),
    turn: [{ text: 'Starting these.' }, ...calls.map((c) => ({ agentTool: c.input, id: c.id }))],
    ...extra,
  };
}
// The lead's next turn, once every helper has ended and the file exists.
const wakes = (name, text = 'All back.') => ({ then: [{ untilFile: file(`wake-${name}`), turn: [{ text }] }] });
const of = (convo, since, want) => client.messages.slice(since).filter((m) => m._conversationId === convo && want(m));
const changes = (convo, since = 0) => of(convo, since, (m) => m.type === 'helpers_changed');
const results = (convo, since = 0) => of(convo, since, (m) => m.type === 'result');
const dones = (convo, since = 0) => of(convo, since, (m) => m.type === 'system' && m.subtype === 'done');
const cards = (convo, since = 0) => of(convo, since, (m) => m.type === 'control_request');
const entryOf = (convo) => h.internal.chatProcesses.get(convo);
const rowIn = (rows, c) => rows.find((r) => r.toolUseId === c.id);
async function until(check, label) {
  assert.ok(await h.waitUntil(check, { timeout: 20000 }), label);
}
async function rowsWhen(convo, since, ready, label) {
  const last = () => { const all = changes(convo, since); return all.length ? all[all.length - 1].helpers : []; };
  assert.ok(await h.waitUntil(() => ready(last()), { timeout: 20000 }), `${label}: ${JSON.stringify(last())}`);
  return last();
}
// Every control line a lead in this conversation was sent, in order.
const controlLines = (convo) => h.readControlLines().filter((l) => l.convo === convo).map((l) => l.line);
async function controlSent(convo, count) {
  await until(() => controlLines(convo).length >= count, `${count} control lines reached the lead`);
  return controlLines(convo);
}
// Everything sent so far has been handled: the server answers in order.
async function handled() {
  const since = client.messages.length;
  client.send({ type: 'get_conversations' });
  await client.waitFor((m) => m.type === 'conversations', { since, timeout: 10000, label: 'the conversation list' });
}
const stop = (convo, c) => client.send({ type: 'stop_helper', conversationId: convo, toolUseId: c.id });
// The answer to the batch's card: Allow.
async function allow(convo, since) {
  await until(() => cards(convo, since).some((m) => m.request && m.request.tool_name === 'Agent'), 'the batch asked');
  const card = cards(convo, since).find((m) => m.request && m.request.tool_name === 'Agent');
  client.send({ type: 'permission_response', requestId: card.request_id, conversationId: convo, allow: true, card: true });
}
// Wren's message with these calls, every one running and Wren's result in.
async function working(convo, calls, { text = `work in ${convo}`, card = false, extra = {}, control } = {}) {
  h.writeScenario([rule(text, calls, extra), ...(extra.more || [])], control ? { control } : {});
  const since = say(convo, text);
  if (card) await allow(convo, since);
  await rowsWhen(convo, since, (rows) => rows.length === calls.length && rows.every((r) => r.state === 'running'), 'every helper runs');
  await until(() => results(convo, since).length >= 1, 'Wren\'s result is in');
  // Each helper has started, so the lead knows its task.
  await until(() => calls.every((c) => of(convo, since, (m) => m.type === 'system' && m.subtype === 'task_started' && m.tool_use_id === c.id).length), 'each has started');
  return since;
}
const stored = (convo) => (h.internal.loadTranscript(convo) || []).filter((e) => e.type === 'helpers');
const said = (rows) => words.outcome(rows.map((r) => ({ name: r.kind === 'teammate' ? r.agent : null, finished: r.state === 'completed' })));

// ---------------------------------------------------------------------------
// A running row's Stop, on Claude Code
// ---------------------------------------------------------------------------

test('the others finish after a stop', async () => {
  const convo = open('stop-others');
  const calls = [agentCall('Explore'), agentCall('ash'), agentCall('Explore'), agentCall('Plan')];
  const since = await working(convo, calls, { card: true, extra: wakes('others') });
  const entry = entryOf(convo);
  const pid = entry.process.pid;
  stop(convo, calls[1]);
  const [line] = await controlSent(convo, 1);
  assert.deepStrictEqual(line, { type: 'control_request', request_id: line.request_id, request: { subtype: 'stop_task', task_id: `task_${calls[1].id}` } }, 'one line, naming the second\'s task');
  const rows = await rowsWhen(convo, since, (r) => rowIn(r, calls[1]).state === 'killed', 'the second ended');
  assert.strictEqual(rowIn(rows, calls[1]).stoppedBy, 'person');
  assert.deepStrictEqual(calls.filter((c) => c !== calls[1]).map((c) => [rowIn(rows, c).state, rowIn(rows, c).stoppedBy]), Array(3).fill(['running', undefined]), 'the others run on');
  assert.strictEqual(helpers.runningCount(convo), 3);
  assert.ok(entryOf(convo) === entry && !entry.exited && h.pidAlive(pid), 'the lead\'s process is as it was');
  assert.strictEqual(dones(convo, since).length, 0, 'the request is still open');
  for (const c of calls.filter((x) => x !== calls[1])) finishHelper(c);
  await rowsWhen(convo, since, (r) => r.filter((x) => x.state === 'completed').length === 3, 'the others finished');
  release('wake-others');
  await until(() => dones(convo, since).length === 1, 'the request ended');
  assert.strictEqual(controlLines(convo).length, 1, 'nothing else was written');
  const page = of(convo, since, () => true);
  assert.ok(!page.some((m) => m.type === 'control_response'), 'the answer never reached the page');
  assert.ok(!page.some((m) => m.type === 'error' || (m.type === 'system' && m.subtype === 'notice')), 'no line was sent for it');
  const [kept] = stored(convo);
  const keptRows = calls.map((c) => kept.rows.find((r) => r.task === c.input.description));
  assert.deepStrictEqual(keptRows.map((r) => [r.state, r.stoppedBy]),
    [['completed', undefined], ['killed', 'person'], ['completed', undefined], ['completed', undefined]], 'the record keeps it');
  assert.strictEqual(said(kept.rows), '3 finished, 1 stopped.');
});

test('a stop that loses the race', async () => {
  const convo = open('stop-race');
  const calls = [agentCall('Explore'), agentCall('Explore')];
  const since = await working(convo, calls, { control: { stopUntilFile: file('race') } });
  stop(convo, calls[0]);
  await controlSent(convo, 1);
  finishHelper(calls[0]);
  const rows = await rowsWhen(convo, since, (r) => rowIn(r, calls[0]).state !== 'running', 'the helper ended');
  const row = rowIn(rows, calls[0]);
  assert.deepStrictEqual([row.state, 'stoppedBy' in row, 'stopFailed' in row], ['completed', false, false]);
  release('race');
  await handled();
  assert.strictEqual(rowIn(helpers.helperRows(convo), calls[0]).state, 'completed');
  assert.ok(!of(convo, since, (m) => m.type === 'error' || (m.type === 'system' && m.subtype === 'notice')).length, 'no line was sent for it');
  finishHelper(calls[1]);
});

test('one stop per click, a new one after a failure', async () => {
  const convo = open('stop-clicks');
  const calls = [agentCall('Explore'), agentCall('Explore')];
  const since = await working(convo, calls, { control: { stop_task: ['success', 'error', 'success'], stopUntilFile: file('clicks') } });
  stop(convo, calls[0]);
  stop(convo, calls[0]);
  await controlSent(convo, 1);
  stop(convo, calls[0]);
  await handled();
  stop(convo, calls[1]);
  const lines = await controlSent(convo, 2);
  assert.deepStrictEqual(lines.map((l) => l.request.task_id), calls.map((c) => `task_${c.id}`), 'one for each row, whatever was clicked');
  await rowsWhen(convo, since, (r) => rowIn(r, calls[1]).stopFailed === true, 'the second row\'s stop failed');
  assert.strictEqual('stopFailed' in rowIn(changes(convo, since).pop().helpers, calls[0]), false, 'the first row\'s did not');
  stop(convo, calls[1]);
  const again = await controlSent(convo, 3);
  assert.deepStrictEqual(again[2].request, lines[1].request, 'the new line names the same task');
  assert.notStrictEqual(again[2].request_id, lines[1].request_id);
  await rowsWhen(convo, since, (r) => !('stopFailed' in rowIn(r, calls[1])), 'the mark is gone');
  release('clicks');
  const rows = await rowsWhen(convo, since, (r) => r.every((x) => x.state === 'killed'), 'both ended');
  assert.deepStrictEqual(rows.map((r) => r.stoppedBy), ['person', 'person']);
});

test('a stop that fails keeps the row\'s Stop', async () => {
  const convo = open('stop-fails');
  const calls = [agentCall('Explore'), agentCall('Explore'), agentCall('Explore')];
  helpers.STOP_ANSWER_MS = 150;
  const since = await working(convo, calls, { control: { stop_task: ['error', 'none'] } });
  stop(convo, calls[0]);
  await controlSent(convo, 1);
  stop(convo, calls[1]);
  const rows = await rowsWhen(convo, since, (r) => calls.slice(0, 2).every((c) => rowIn(r, c).stopFailed === true), 'one errored and one was never answered');
  assert.deepStrictEqual(calls.map((c) => [rowIn(rows, c).state, rowIn(rows, c).stopFailed]), [['running', true], ['running', true], ['running', undefined]]);
  assert.strictEqual(helpers.runningCount(convo), 3, 'all three are still counted');
  finishHelper(calls[0]);
  const end = await rowsWhen(convo, since, (r) => rowIn(r, calls[0]).state === 'completed', 'the first finished');
  assert.strictEqual('stopFailed' in rowIn(end, calls[0]), false, 'the mark goes with the row\'s end');
  for (const c of calls) finishHelper(c);
});

// ---------------------------------------------------------------------------
// A waiting row's Stop
// ---------------------------------------------------------------------------

// What the hook told the runtime for a call, once it has.
function hookAnswer(c) {
  const logged = h.readHookAnswers().find((a) => a.toolUseId === c.id);
  return logged && logged.answer ? logged.answer.hookSpecificOutput : null;
}
// Six calls in one message: five run, and the one held is `held`.
async function sixCalls(convo, text) {
  const calls = Array.from({ length: 6 }, () => agentCall('Explore'));
  h.writeScenario([rule(text, calls)]);
  const since = say(convo, text);
  const rows = await rowsWhen(convo, since, (r) => r.length === 6 && r.filter((x) => x.state === 'waiting').length === 1, 'one waits');
  const held = calls.find((c) => rowIn(rows, c).state === 'waiting');
  const ran = calls.filter((c) => c !== held);
  await until(() => ran.every((c) => of(convo, since, (m) => m.type === 'system' && m.subtype === 'task_started' && m.tool_use_id === c.id).length), 'each of the five has started');
  return { calls, since, held, ran };
}

test('a waiting row\'s Stop refuses its call through the hook at once, and its row is kept', async () => {
  const convo = open('stop-waiting');
  const { since, held, ran } = await sixCalls(convo, 'six, one stopped waiting');
  stop(convo, held);
  await until(() => hookAnswer(held), 'the held call was answered');
  assert.deepStrictEqual(hookAnswer(held), { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: helpers.NOTICES.stoppedWaiting });
  const rows = await rowsWhen(convo, since, (r) => rowIn(r, held).state === 'killed', 'the waiting row ended');
  assert.strictEqual(rowIn(rows, held).stoppedBy, 'person');
  assert.deepStrictEqual(ran.map((c) => rowIn(rows, c).state), Array(5).fill('running'));
  assert.deepStrictEqual(controlLines(convo), [], 'no task to stop');
  finishHelper(ran[0]);
  await rowsWhen(convo, since, (r) => rowIn(r, ran[0]).state === 'completed', 'a slot frees');
  assert.strictEqual(rowIn(helpers.helperRows(convo), held).state, 'killed', 'and starts nothing');
  for (const c of ran) finishHelper(c);
});

test('a waiting row that started', async () => {
  const convo = open('stop-started');
  const { since, held, ran } = await sixCalls(convo, 'six, one starts');
  finishHelper(ran[0]);
  await rowsWhen(convo, since, (r) => rowIn(r, held).state === 'running', 'the held one starts');
  await until(() => of(convo, since, (m) => m.type === 'system' && m.subtype === 'task_started' && m.tool_use_id === held.id).length, 'and is reported');
  stop(convo, held);
  const [line] = await controlSent(convo, 1);
  assert.deepStrictEqual(line.request, { subtype: 'stop_task', task_id: `task_${held.id}` }, 'stopped as a running row is');
  const rows = await rowsWhen(convo, since, (r) => rowIn(r, held).state === 'killed', 'and ends');
  assert.strictEqual(rowIn(rows, held).stoppedBy, 'person');
  for (const c of ran) finishHelper(c);
});

test('a stop asked for before its helper has started is sent as it starts', async () => {
  const convo = open('stop-early');
  const calls = [agentCall('Explore'), agentCall('Explore')];
  h.writeScenario([rule('an early stop', calls, { startOn: { [calls[0].id]: file('early') } })]);
  const since = say(convo, 'an early stop');
  await rowsWhen(convo, since, (rows) => rows.length === 2, 'both are counted');
  await until(() => results(convo, since).length >= 1, 'Wren\'s result is in');
  stop(convo, calls[0]);
  await handled();
  stop(convo, calls[1]);
  await controlSent(convo, 1);
  assert.deepStrictEqual(controlLines(convo).map((l) => l.request.task_id), [`task_${calls[1].id}`], 'only the one that has started');
  release('early');
  const lines = await controlSent(convo, 2);
  assert.deepStrictEqual(lines[1].request, { subtype: 'stop_task', task_id: `task_${calls[0].id}` });
  const rows = await rowsWhen(convo, since, (r) => r.every((x) => x.state === 'killed'), 'both ended');
  assert.deepStrictEqual(rows.map((r) => r.stoppedBy), ['person', 'person']);
});
