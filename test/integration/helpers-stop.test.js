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
const { declaredScenario } = require('../helpers/declared-lead.js');
const { ask, bash } = require('../helpers/permission-route.js');
const words = require('../../public/room-words.js');
const helpers = require('../../lib/delegation/helpers.js');

const SHIPPED = { answerMs: helpers.STOP_ANSWER_MS, replyStop: helpers.REPLY_STOP_WORKS };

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
  helpers.REPLY_STOP_WORKS = SHIPPED.replyStop;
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
// Each allowed helper runs in the background until its own file exists.
function rule(text, calls, extra = {}) {
  return {
    match: { agent: 'wren', promptIncludes: text }, helpers: true, running: true, backgrounded: true,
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
const stopAll = (convo) => client.send({ type: 'cancel', conversationId: convo, all: true });
const cancels = (convo, since = 0) => of(convo, since, (m) => m.type === 'system' && m.subtype === 'cancelled');
const switches = (convo, since = 0) => of(convo, since, (m) => m.type === 'system' && m.subtype === 'agent_switch' && !m.returning);
// A card asked by the lead, or by a helper of the lead's: its request as the
// hook makes it, and the card the page was sent.
async function asking(convo, helper) {
  const since = client.messages.length;
  const command = `node tools/build.js --step ${++seq}`;
  const request = ask(bash(command, convo, helper ? { agent_id: helper, agent_type: 'Explore' } : {}), { headers: h.hookHeaders(convo, 'wren') });
  const { msg: card } = await client.waitFor((m) => m.type === 'control_request' && m._conversationId === convo && m.request.input.command === command, { since, label: 'the card' });
  assert.strictEqual(card._helper ? card._helper.agentId : null, helper || null, 'the card says who asked');
  return { card, request };
}
const permissionEnds = (convo, since = 0) => of(convo, since, (m) => m.type === 'permission_ended');
// No line says a stopped helper failed.
const noLine = (convo, since) => assert.deepStrictEqual(of(convo, since, (m) => m.type === 'error' || (m.type === 'system' && m.subtype === 'notice')), [], 'no line was sent for it');
// The answer to the batch's card: Allow.
async function allow(convo, since) {
  await until(() => cards(convo, since).some((m) => m.request && m.request.tool_name === 'Agent'), 'the batch asked');
  const card = cards(convo, since).find((m) => m.request && m.request.tool_name === 'Agent');
  client.send({ type: 'permission_response', requestId: card.request_id, conversationId: convo, allow: true, card: true });
}
// Wren's message with these calls, every one running and Wren's result in.
async function working(convo, calls, { text = `work in ${convo}`, card = false, extra = {}, control } = {}) {
  h.writeScenario([rule(text, calls, extra), ...(extra.more || [])], declaredScenario({ control }));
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
// A stopped teammate, called again in the same request
// ---------------------------------------------------------------------------

const STOPPED_ASH = "The person stopped Ash. Don't restart Ash; say plainly that Ash's part wasn't done.";
test('a lone call for a stopped teammate, once no helper runs, is refused and starts nobody', async () => {
  const convo = open('stop-lone');
  const calls = [agentCall('ash'), agentCall('Explore')];
  const again = { id: `toolu_stop_lone_${++seq}`, input: { subagent_type: 'ash', description: 'Something else entirely', prompt: 'the lone brief for ash' } };
  // Wren's next turn, as she is woken: one message with one Agent call, put to
  // the hook once the message has ended.
  const woken = { untilFile: file('wake-lone'), lines: [...fx.toolUseFlow('Agent', again.input, 1, again.id), fx.messageDelta('tool_use'), fx.messageStop()], helperCalls: [again], turn: [{ text: 'Ash was stopped, so that part was not done.' }] };
  const ash = { match: { agent: 'ash', promptIncludes: 'the lone brief for ash' }, turn: [{ text: 'Ash is here.' }] };
  const since = await working(convo, calls, { card: true, extra: { then: [woken], more: [ash] } });
  finishHelper(calls[1]);
  await rowsWhen(convo, since, (r) => rowIn(r, calls[1]).state === 'completed', 'the other finished');
  assert.strictEqual(helpers.runningCount(convo), 1, 'Ash alone runs');
  stop(convo, calls[0]);
  const rows = await rowsWhen(convo, since, (r) => rowIn(r, calls[0]).state === 'killed', 'Ash ended');
  assert.strictEqual(rowIn(rows, calls[0]).stoppedBy, 'person');
  assert.deepStrictEqual([helpers.runningCount(convo), rows.some((r) => r.capped), dones(convo, since).length], [0, false, 0], 'nothing runs, the cap refused nothing and the request is open');
  release('wake-lone');
  await until(() => hookAnswer(again) || switches(convo, since).length, 'the call was answered, or handed over');
  assert.deepStrictEqual(switches(convo, since).map((m) => m.toAgent), [], 'nobody was handed the conversation');
  assert.deepStrictEqual(hookAnswer(again), { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: STOPPED_ASH });
  await until(() => dones(convo, since).length === 1, 'the request ended');
  assert.strictEqual(of(convo, since, (m) => m.type === 'system' && m.subtype === 'helpers_wake').length, 1, 'Wren was woken in it');
  assert.ok(wrenWords(convo).includes('Ash was stopped, so that part was not done.'), 'and it was Wren who went on');
  assert.deepStrictEqual(switches(convo, since), [], 'still nobody');
  assert.strictEqual(h.readInvocations().filter((i) => i.agent === 'ash' && i.env.RUNDOCK_CONVO_ID === convo).length, 0, 'no Ash process started');
  assert.ok(!changes(convo, since).some((m) => m.helpers.some((r) => r.toolUseId === again.id)), 'and the call was never a row');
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
  assert.strictEqual(typeof helpers.NOTICES.stoppedWaiting, 'string', 'helpers.NOTICES.stoppedWaiting is exported');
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

// ---------------------------------------------------------------------------
// Stop all
// ---------------------------------------------------------------------------

test('Stop all leaves finished rows', async () => {
  const convo = open('all-finished');
  const calls = [agentCall('Explore'), agentCall('Plan'), agentCall('Explore')];
  const since = await working(convo, calls);
  const entry = entryOf(convo);
  const pid = entry.process.pid;
  finishHelper(calls[0]);
  await rowsWhen(convo, since, (r) => rowIn(r, calls[0]).state === 'completed', 'the first finished');
  assert.strictEqual(entry.idle, false, 'only helpers work, so Wren is not idle');
  stopAll(convo);
  const rows = await rowsWhen(convo, since, (r) => r.every((x) => x.state !== 'running'), 'every row ended');
  assert.deepStrictEqual(calls.map((c) => [rowIn(rows, c).state, rowIn(rows, c).stoppedBy]), [['completed', undefined], ['killed', 'person'], ['killed', 'person']]);
  await until(() => dones(convo, since).length === 1, 'the page was unblocked');
  await until(() => !h.pidAlive(pid), 'Wren\'s process ended');
  assert.strictEqual(cancels(convo, since).length, 1);
  assert.strictEqual('replyOnly' in cancels(convo, since)[0], false, 'not the reply alone');
  assert.strictEqual(helpers.runningCount(convo), 0);
  assert.deepStrictEqual(controlLines(convo), [], 'the process ends, so no helper is stopped by itself');
  noLine(convo, since);
});

test('Stop all folds and is stored', async () => {
  const convo = open('all-stored');
  const calls = [agentCall('ash'), agentCall('example-research-lead')];
  const since = await working(convo, calls, { card: true });
  stopAll(convo);
  await until(() => stored(convo).length === 1, 'the batch is kept');
  const [kept] = stored(convo);
  // The two calls reach the hook in either order.
  assert.deepStrictEqual(kept.rows.map((r) => [r.agent, r.state, r.stoppedBy]).sort(), [['ash', 'killed', 'person'], ['example-research-lead', 'killed', 'person']]);
  assert.strictEqual(words.foldLine(words.title('Wren', ['Ash', 'Rowan'], 0), said(kept.rows)), 'Wren started 2 teammates. Both stopped.');
  noLine(convo, since);
});

test('Stop all twice', async () => {
  const convo = open('all-twice');
  const since = await working(convo, [agentCall('Explore'), agentCall('Plan')]);
  stopAll(convo);
  await until(() => dones(convo, since).length === 1, 'the first ended everyone');
  await handled();
  const at = client.messages.length;
  stopAll(convo);
  await handled();
  assert.deepStrictEqual(of(convo, at, () => true), [], 'the second sends nothing');
  assert.deepStrictEqual([cancels(convo, since).length, dones(convo, since).length], [1, 1]);
  assert.ok(changes(convo, since).pop().helpers.every((r) => r.stoppedBy === 'person'), 'and the first said whose stop it was');
});

// A stub that is killed can't log the hook's answer for a call still held, so
// each answer is read as the server gives it.
async function withAnswers(fn) {
  const original = helpers.answerAgentRequest;
  const answers = new Map();
  helpers.answerAgentRequest = async (args) => {
    const answer = await original(args);
    answers.set(args.data.tool_use_id, answer);
    return answer;
  };
  try { await fn(answers); } finally { helpers.answerAgentRequest = original; }
}
test('Stop all refuses held calls', () => withAnswers(async (answers) => {
  const convo = open('all-held');
  const { since, calls, held, ran } = await sixCalls(convo, 'six, then stop all');
  const own = await asking(convo);
  const theirs = await asking(convo, 'agent-all-held');
  assert.deepStrictEqual([answers.size, answers.has(held.id)], [5, false], 'the sixth is held');
  stopAll(convo);
  await until(() => answers.has(held.id), 'the held call was answered');
  assert.deepStrictEqual(answers.get(held.id), { allow: false }, 'refused');
  const rows = await rowsWhen(convo, since, (r) => r.every((x) => x.state === 'killed'), 'every row ended');
  assert.deepStrictEqual(calls.map((c) => rowIn(rows, c) && rowIn(rows, c).stoppedBy), Array(6).fill('person'), 'the held call\'s row is kept beside the five');
  assert.strictEqual(ran.length, 5);
  assert.deepStrictEqual([rowIn(rows, held).report, rowIn(rows, held).durationMs, rowIn(rows, held).tokens], [null, null, null], 'it never ran');
  for (const { card, request } of [own, theirs]) {
    assert.strictEqual((await request.reply).body.allow, false, 'refused');
    assert.deepStrictEqual(permissionEnds(convo, since).filter((m) => m.requestId === card.request_id).map((m) => m.reason), ['cancelled']);
  }
  await until(() => dones(convo, since).length === 1, 'the page was unblocked');
}));

test('after Stop all, a lone call hands off', async () => {
  const convo = open('all-handoff');
  const calls = [agentCall('ash'), agentCall('Explore')];
  const since = await working(convo, calls, { card: true });
  stopAll(convo);
  await until(() => dones(convo, since).length === 1, 'everyone ended');
  assert.ok(changes(convo, since).pop().helpers.every((r) => r.stoppedBy === 'person'), 'as the person\'s');
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: 'over to Ash then' }, turn: [{ agentTool: { subagent_type: 'ash', description: 'Over to Ash', prompt: 'ash brief after stop all' }, id: `toolu_stop_over_${++seq}` }] },
    { match: { agent: 'ash', promptIncludes: 'ash brief after stop all' }, turn: [{ text: 'Ash is here.' }] },
  ]);
  const at = say(convo, 'over to Ash then');
  await until(() => switches(convo, at).some((m) => m.toAgent === 'ash'), 'Ash was handed the conversation');
  await until(() => results(convo, at).some((m) => m._agent === 'ash'), 'and answered');
  assert.deepStrictEqual(helpers.helperRows(convo), [], 'not as a helper');
});

// ---------------------------------------------------------------------------
// The conversation's Stop, with helpers running: the reply alone
// ---------------------------------------------------------------------------

const stopReply = (convo) => client.send({ type: 'cancel', conversationId: convo });
// Wren's message starts these calls, every one runs, and Wren goes on replying
// until her reply is stopped or `held` is released.
async function replying(convo, calls, { name, extra = {}, control, more = [] }) {
  const text = `reply in ${convo}`;
  h.writeScenario([rule(text, calls, { reply: [{ text: 'While they work, ' }, { holdUntil: file(`held-${name}`) }, { text: 'and that is all.' }], ...extra }), ...more], declaredScenario({ control }));
  const since = say(convo, text);
  await rowsWhen(convo, since, (rows) => rows.length === calls.length && rows.every((r) => r.state === 'running'), 'every helper runs');
  await until(() => calls.every((c) => of(convo, since, (m) => m.type === 'system' && m.subtype === 'task_started' && m.tool_use_id === c.id).length), 'each has started');
  const streamed = () => of(convo, since, (m) => m.type === 'stream_event' && m.event.delta && m.event.delta.type === 'text_delta').map((m) => m.event.delta.text).join('');
  await until(() => streamed().endsWith('While they work, '), 'Wren is replying');
  return since;
}
// What the server's answer to a list of live processes says of a conversation.
async function activeRow(convo) {
  const other = await h.connect();
  try {
    const { msg } = await other.waitFor((m) => m.type === 'active_processes', { label: 'active_processes' });
    return msg.processes.find((p) => p.conversationId === convo);
  } finally {
    other.close();
  }
}
const wrenWords = (convo) => (h.internal.loadTranscript(convo) || []).filter((e) => e.role === 'agent' && e.agent === 'wren' && !e.type).map((e) => e.text || e.content).join('\n');

test('the reply stops, the batch goes on', async () => {
  const convo = open('reply-stops');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const since = await replying(convo, calls, { name: 'goes-on', extra: wakes('goes-on', 'Both are back.') });
  const entry = entryOf(convo);
  const pid = entry.process.pid;
  const own = await asking(convo);
  const theirs = await asking(convo, 'agent-goes-on');
  stopReply(convo);
  const [line] = await controlSent(convo, 1);
  assert.deepStrictEqual(line, { type: 'control_request', request_id: line.request_id, request: { subtype: 'interrupt' } });
  await until(() => cancels(convo, since).length === 1, 'the page is told');
  const [told] = cancels(convo, since);
  assert.strictEqual(told.replyOnly, true);
  assert.deepStrictEqual([told._processId, told._agent, Array.isArray(told._toolCalls), Number.isFinite(told._turnStartTime), Number.isFinite(told.duration_ms)],
    [entry.processId, 'wren', true, true, true], 'with the fields it always has');
  await until(() => results(convo, since).length === 1, 'the interrupted turn\'s result');
  assert.deepStrictEqual([entryOf(convo) === entry, !!entry.cancelled, !!entry.exited, h.pidAlive(pid)], [true, false, false, true], 'Wren\'s process is as it was');
  assert.deepStrictEqual(calls.map((c) => rowIn(helpers.helperRows(convo), c).state), ['running', 'running'], 'and her helpers run on');
  assert.strictEqual(dones(convo, since).length, 0, 'the request is still open');
  // Only Wren's own card was refused.
  assert.strictEqual((await own.request.reply).body.allow, false);
  assert.deepStrictEqual(permissionEnds(convo, since).map((m) => [m.requestId, m.reason]), [[own.card.request_id, 'cancelled']]);
  client.send({ type: 'permission_response', requestId: theirs.card.request_id, conversationId: convo, allow: true, card: true });
  assert.strictEqual((await theirs.request.reply).body.allow, true, 'the helper\'s is still answerable');
  for (const c of calls) finishHelper(c);
  await rowsWhen(convo, since, (r) => r.every((x) => x.state === 'completed'), 'both finished');
  assert.ok(changes(convo, since).pop().helpers.every((r) => !('stoppedBy' in r)), 'no one stopped them');
  release('wake-goes-on');
  await until(() => results(convo, since).length === 2, 'their end wakes Wren');
  await until(() => dones(convo, since).length === 1, 'and the request ends');
  assert.ok(of(convo, since, (m) => m.type === 'system' && m.subtype === 'helpers_wake').length === 1);
  assert.ok(wrenWords(convo).includes('Both are back.'), 'the wake\'s reply is kept');
  assert.ok(!wrenWords(convo).includes('and that is all.'), 'the rest of the stopped one was never written');
  assert.strictEqual(controlLines(convo).length, 1, 'nothing else was written');
  noLine(convo, since);
});

test('a message after the reply was stopped', async () => {
  const convo = open('reply-message');
  const calls = [agentCall('Explore'), agentCall('Explore')];
  const since = await replying(convo, calls, { name: 'message', more: [{ match: { agent: 'wren', promptIncludes: 'and one more thing' }, turn: [{ text: 'One more thing then.' }] }] });
  const pid = entryOf(convo).process.pid;
  stopReply(convo);
  await until(() => cancels(convo, since).length === 1 && results(convo, since).length === 1, 'the reply stopped');
  const at = say(convo, 'and one more thing');
  await until(() => results(convo, at).length === 1, 'Wren answered it');
  assert.ok(results(convo, at)[0].result.includes('One more thing then.'));
  assert.strictEqual(entryOf(convo).process.pid, pid, 'in the same process');
  assert.deepStrictEqual(calls.map((c) => rowIn(helpers.helperRows(convo), c).state), ['running', 'running'], 'and the helpers carry on');
  assert.strictEqual(dones(convo, since).length, 0);
  for (const c of calls) finishHelper(c);
});

test('a second Stop between replies', async () => {
  const convo = open('reply-between');
  const calls = [agentCall('Explore'), agentCall('Explore')];
  const since = await replying(convo, calls, { name: 'between' });
  const pid = entryOf(convo).process.pid;
  stopReply(convo);
  await until(() => cancels(convo, since).length === 1 && results(convo, since).length === 1, 'the reply stopped');
  const at = client.messages.length;
  stopReply(convo);
  await handled();
  assert.deepStrictEqual(of(convo, at, () => true), [], 'the page is sent nothing');
  assert.strictEqual(controlLines(convo).length, 1, 'nothing more was written');
  assert.ok(h.pidAlive(pid) && entryOf(convo).process.pid === pid, 'nothing ended');
  assert.deepStrictEqual(calls.map((c) => rowIn(helpers.helperRows(convo), c).state), ['running', 'running']);
  for (const c of calls) finishHelper(c);
});

test('a second Stop while the first is unanswered writes nothing more', async () => {
  assert.strictEqual(typeof helpers.readControlAnswer, 'function', 'helpers.readControlAnswer is exported');
  const convo = open('reply-clicks');
  helpers.STOP_ANSWER_MS = 60000;
  const calls = [agentCall('Explore')];
  await replying(convo, calls, { name: 'clicks', control: { interrupt: 'none' } });
  stopReply(convo);
  stopReply(convo);
  await handled();
  await controlSent(convo, 1);
  stopReply(convo);
  await handled();
  // A row's Stop after them reaches the lead after anything they wrote.
  stop(convo, calls[0]);
  const lines = await controlSent(convo, 2);
  assert.deepStrictEqual(lines.map((l) => l.request.subtype), ['interrupt', 'stop_task']);
  // The unanswered line is answered here, so it leaves no timer behind.
  helpers.readControlAnswer(entryOf(convo).process, fx.controlResponse(lines[0].request_id, 'success'));
});

// By design this passes before the reply could be stopped by itself. "the
// reply stops, the batch goes on" shares its setup and fails there.
test('Stop with no helper running', async () => {
  const convo = open('reply-none');
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'no helpers here' }, turn: [{ text: 'Thinking ' }, { holdUntil: file('never') }, { text: 'aloud.' }] }]);
  const since = say(convo, 'no helpers here');
  await until(() => of(convo, since, (m) => m.type === 'stream_event' && m.event.delta && m.event.delta.text).length > 0, 'Wren is replying');
  const pid = entryOf(convo).process.pid;
  stopReply(convo);
  await until(() => dones(convo, since).length === 1, 'the page was unblocked');
  await until(() => !h.pidAlive(pid), 'the process ended');
  assert.deepStrictEqual(cancels(convo, since).map((m) => 'replyOnly' in m), [false]);
  assert.strictEqual(entryOf(convo), undefined);
  assert.deepStrictEqual(controlLines(convo), [], 'no control line was written');
});

// Each way the reply can't be ended by itself, with what is set up first.
const FALLBACKS = [
  ['the interrupt is known not to work', () => { helpers.REPLY_STOP_WORKS = false; }, undefined, 0],
  ['the interrupt errors', () => {}, { interrupt: 'error' }, 1],
  ['the interrupt is not answered', () => { helpers.STOP_ANSWER_MS = 150; }, { interrupt: 'none' }, 1],
];
for (const [why, setUp, control, lines] of FALLBACKS) {
  test(`reply stop falls back to Stop all: ${why}`, async () => {
    setUp();
    const convo = open('reply-falls');
    const calls = [agentCall('Explore'), agentCall('Plan')];
    const since = await replying(convo, calls, { name: `falls-${lines}`, control });
    const pid = entryOf(convo).process.pid;
    stopReply(convo);
    await until(() => dones(convo, since).length === 1, 'the page was unblocked');
    await until(() => !h.pidAlive(pid), 'Wren\'s process ended');
    assert.deepStrictEqual(changes(convo, since).pop().helpers.map((r) => [r.state, r.stoppedBy]), [['killed', 'person'], ['killed', 'person']]);
    assert.deepStrictEqual(cancels(convo, since).map((m) => 'replyOnly' in m), [false], 'everyone was stopped');
    assert.deepStrictEqual(controlLines(convo).map((l) => l.request.subtype), Array(lines).fill('interrupt'));
  });
}

test('helpers_changed and active_processes say whether the reply can be stopped by itself', async () => {
  const convo = open('reply-says');
  const calls = [agentCall('Explore')];
  const since = await working(convo, calls);
  await until(() => changes(convo, since).pop().replyStop === true, 'helpers_changed says so, once the helper is known to run in the background');
  assert.strictEqual((await activeRow(convo)).replyStop, true);
  helpers.REPLY_STOP_WORKS = false;
  const at = client.messages.length;
  finishHelper(calls[0]);
  await rowsWhen(convo, at, (r) => r.length === 1 && r[0].state === 'completed', 'the helper finished');
  assert.ok(changes(convo, at).every((m) => !('replyStop' in m)), 'and not once it is known not to work');
  assert.ok(!('replyStop' in await activeRow(convo)));
});
