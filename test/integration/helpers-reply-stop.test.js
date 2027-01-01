'use strict';
// THE REPLY'S STOP, THROUGH THE SERVER AND A LEAD'S PROCESS.
//
// Claude Code's interrupt spares a lead's helpers only where it was told that
// each has a stop of its own, is new enough to read that, and the helpers work
// in the background. The server tells each process once, before its first
// message, and offers the reply's Stop only where all of it holds. The stub
// reads the declaration, and ends what an interrupt ends, as Claude Code does
// (stub-claude, THE DECLARATION).
//
// The switch is a module attribute, turned on here after boot, and the
// workspace's hook settings are written again so every agent started
// afterwards puts its Agent calls to the hook.
//
// The team: Wren leads; Ash reports to Wren. Fern leads on Codex.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/harness.js');
const { agentFile } = require('../helpers/workspace.js');
const fx = require('../fixtures/stream-json.js');
const { MARKERS } = fx;
const { declaredScenario } = require('../helpers/declared-lead.js');
const words = require('../../public/room-words.js');
const helpers = require('../../lib/delegation/helpers.js');

const SHIPPED = { answerMs: helpers.STOP_ANSWER_MS };

let client;
before(async () => {
  await h.boot({
    agents: {
      wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 1 }),
      ash: agentFile({ name: 'ash', displayName: 'Ash', order: 2, reportsTo: 'wren' }),
      fern: agentFile({ name: 'fern', displayName: 'Fern', role: 'Lead', order: 3, runtime: 'codex', body: 'You are Fern.' }),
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
const say = (convo, text, extra = {}) => {
  const since = client.messages.length;
  client.send({ type: 'chat', conversationId: convo, agent: 'wren', content: text, ...extra });
  return since;
};
const file = (name) => path.join(h.workspaceDir, `reply-${name}`);
const of = (convo, since, want) => client.messages.slice(since).filter((m) => m._conversationId === convo && want(m));
const results = (convo, since = 0) => of(convo, since, (m) => m.type === 'result');
const dones = (convo, since = 0) => of(convo, since, (m) => m.type === 'system' && m.subtype === 'done');
async function until(check, label) {
  assert.ok(await h.waitUntil(check, { timeout: 20000 }), label);
}
const spawns = (convo) => h.readInvocations().filter((i) => i.env && i.env.RUNDOCK_CONVO_ID === convo);

// ---------------------------------------------------------------------------
// Declared once, before the first message
// ---------------------------------------------------------------------------

// What each process of a conversation read on its stdin, in the order the
// processes started: a declaration as its exact request, and anything else as
// its type. Only for a scenario that logs it. Each is also asked, once it is
// declared to, whether its connectors have loaded.
const read = (convo) => spawns(convo).map((i) => h.readStdinLines().filter((l) => l.pid === i.pid).map((l) => {
  const line = JSON.parse(l.line);
  return line.type === 'control_request' ? line.request : line.type;
}));
const DECLARED = { subtype: 'initialize', perTaskStopAffordance: true };
const CONNECTORS = { subtype: 'mcp_status' };
const LOGGED = { logStdin: true };

test('a lead, the teammate it hands over to and the lead started again are each declared to once, before their first message', async () => {
  const convo = open('declare-chain');
  const back = `handed back ${++seq}`;
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: 'declare the chain' }, turn: [{ agentTool: { subagent_type: 'ash', description: 'Draft it', prompt: 'ash brief for the chain' }, id: `toolu_reply_chain_${++seq}` }] },
    { match: { agent: 'ash', promptIncludes: 'ash brief for the chain' }, turn: [{ text: `${back}. ${MARKERS.COMPLETE}` }] },
    { match: { agent: 'wren', promptIncludes: ['[SYSTEM: pipeline-complete]', back] }, turn: [{ text: '<silent>' }] },
  ], LOGGED);
  say(convo, 'declare the chain');
  await until(() => read(convo).length === 3 && read(convo).every((lines) => lines.includes('user')), 'Wren, Ash and Wren again each read a message');
  assert.deepStrictEqual(spawns(convo).map((i) => [i.agent, i.resume !== null]), [['wren', false], ['ash', false], ['wren', true]]);
  assert.deepStrictEqual(read(convo), Array(3).fill([DECLARED, CONNECTORS, 'user']));
});

test('a resumed lead, and one started for a single message, are declared to once, before that message', async () => {
  const convo = open('declare-resumed');
  h.writeScenario([{ match: { promptIncludes: 'carry on' }, turn: [{ text: 'Carrying on.' }] }], LOGGED);
  const since = say(convo, 'carry on', { sessionId: 'stub-prior-session' });
  await until(() => dones(convo, since).length === 1, 'the resumed lead answered');
  assert.strictEqual(spawns(convo)[0].resume, 'stub-prior-session');
  assert.deepStrictEqual(read(convo), [[DECLARED, CONNECTORS, 'user']]);
  const next = say(convo, 'carry on, and on');
  await until(() => dones(convo, next).length === 1, 'and answered again');
  assert.deepStrictEqual(read(convo), [[DECLARED, CONNECTORS, 'user', 'user']], 'a later message is declared to nobody');

  const single = open('declare-single');
  process.env.RUNDOCK_LEGACY_SPAWN = '1';
  try {
    const at = say(single, 'carry on alone');
    await until(() => dones(single, at).length === 1, 'the single message was answered');
  } finally {
    delete process.env.RUNDOCK_LEGACY_SPAWN;
  }
  assert.ok(spawns(single)[0].print, 'by a process of its own');
  assert.deepStrictEqual(read(single), [[DECLARED, CONNECTORS, 'user']]);
});

// By design this passes before anything was declared. Its sibling, "a resumed
// lead, and one started for a single message, are declared to once, before
// that message", shares its setup and fails there.
test('a Codex lead is declared to nowhere', async () => {
  const convo = open('declare-codex');
  h.clearInvocations();
  h.writeScenario([], LOGGED);
  h.writeCodexScenario([{ match: { promptIncludes: 'a turn of fern' }, text: 'FERN-HERE' }]);
  const since = say(convo, 'a turn of fern', { agent: 'fern' });
  await until(() => dones(convo, since).length === 1, 'Fern answered');
  const calls = h.readInvocations();
  assert.ok(calls.some((i) => i.mode === 'app-server' && i.method === 'turn/start'), 'on the app-server');
  assert.ok(!JSON.stringify(calls).includes('perTaskStopAffordance'));
  assert.deepStrictEqual([spawns(convo), h.readStdinLines().filter((l) => l.convo === convo)], [[], []], 'and no Claude Code process was started');
});

// The lead's process ends with the answer still in its pipe: whole, or cut
// short, with no line break after it.
const ANSWER = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'declared', response: { commands: [{ name: 'example', description: 'An example.' }] } } });
for (const [how, tail] of [['whole', ANSWER], ['cut short', ANSWER.slice(0, -30)]]) {
  test(`a declaration's answer never reaches the page: ${how}, as its process ends`, async () => {
    const convo = open('declare-tail');
    h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'end with it' }, crash: 1, crashTail: tail }], LOGGED);
    const since = say(convo, 'end with it');
    await until(() => dones(convo, since).length === 1, 'its process ended');
    assert.deepStrictEqual(of(convo, since, (m) => m.type === 'control_response' || m.type === 'raw'), []);
    assert.deepStrictEqual(read(convo), [[DECLARED, CONNECTORS, 'user']], 'and it was declared to');
  });
}

// ---------------------------------------------------------------------------
// Offered only where it spares every helper
// ---------------------------------------------------------------------------

const release = (name) => fs.writeFileSync(file(name), '');
const finishHelper = (c) => release(`finish-${c.id}`);
function call(background) {
  const n = ++seq;
  return { id: `toolu_reply_${n}`, background, input: { subagent_type: 'Explore', description: `Part ${n}`, prompt: `Brief number ${n}.`, ...(background ? { run_in_background: true } : {}) } };
}
const back = () => call(true);
const front = () => call(false);
// The rule for one message of Wren's that starts these calls and then goes on
// replying until her reply is stopped or `held-<name>` is released.
function rule(text, calls, name, extra = {}) {
  return {
    match: { agent: 'wren', promptIncludes: text }, helpers: true, running: true,
    backgrounded: Object.fromEntries(calls.map((c) => [c.id, c.background])),
    finishOn: Object.fromEntries(calls.map((c) => [c.id, file(`finish-${c.id}`)])),
    turn: [{ text: 'Starting these.' }, ...calls.map((c) => ({ agentTool: c.input, id: c.id }))],
    reply: [{ text: 'While they work, ' }, { holdUntil: file(`held-${name}`) }, { text: 'and that is all.' }],
    ...extra,
  };
}
const changes = (convo, since = 0) => of(convo, since, (m) => m.type === 'helpers_changed');
const cancels = (convo, since = 0) => of(convo, since, (m) => m.type === 'system' && m.subtype === 'cancelled');
const entryOf = (convo) => h.internal.chatProcesses.get(convo);
const rowIn = (rows, c) => rows.find((r) => r.toolUseId === c.id);
const live = (convo, calls) => calls.map((c) => { const r = rowIn(helpers.helperRows(convo), c) || {}; return [r.state, r.stoppedBy]; });
const stored = (convo) => (h.internal.loadTranscript(convo) || []).filter((e) => e.type === 'helpers');
const controlLines = (convo) => h.readControlLines().filter((l) => l.convo === convo).map((l) => l.line.request.subtype);
// What the page was last told of the reply's Stop.
const offered = (convo, since) => { const all = changes(convo, since); return all.length > 0 && all[all.length - 1].replyStop === true; };
const streamed = (convo, since) => of(convo, since, (m) => m.type === 'stream_event' && m.event.delta && m.event.delta.type === 'text_delta').map((m) => m.event.delta.text).join('');
const taskStarted = (convo, since, c) => of(convo, since, (m) => m.type === 'system' && m.subtype === 'task_started' && m.tool_use_id === c.id).length > 0;
// Wren replying while these work, each of them reported started.
async function replying(convo, calls, { name = convo, extra, scenario } = {}) {
  const text = `reply in ${convo}`;
  h.writeScenario([rule(text, calls, name, extra)], declaredScenario(scenario));
  const since = say(convo, text);
  await until(() => calls.every((c) => taskStarted(convo, since, c)), 'each has started');
  await until(() => streamed(convo, since).endsWith('While they work, '), 'Wren is replying');
  return since;
}
// Everything sent so far has been handled: the server answers in order.
async function handled() {
  const since = client.messages.length;
  client.send({ type: 'get_conversations' });
  await client.waitFor((m) => m.type === 'conversations', { since, timeout: 10000, label: 'the conversation list' });
}
async function activeRow(convo) {
  const other = await h.connect();
  try {
    const { msg } = await other.waitFor((m) => m.type === 'active_processes', { label: 'active_processes' });
    return msg.processes.find((p) => p.conversationId === convo);
  } finally {
    other.close();
  }
}
const stop = (convo, extra = {}) => client.send({ type: 'cancel', conversationId: convo, ...extra });
// Everyone was stopped: each row reads the person's, live and stored, Wren's
// process ended and nothing but that was done to it.
async function stoppedEveryone(convo, since, calls, pid) {
  await until(() => dones(convo, since).length === 1, 'the page was unblocked');
  assert.deepStrictEqual(cancels(convo, since).map((m) => 'replyOnly' in m), [false], 'everyone, not the reply alone');
  const rows = changes(convo, since).pop().helpers;
  assert.deepStrictEqual(calls.map((c) => words.stateWords(rowIn(rows, c), 'it')), calls.map(() => 'Stopped by you'), 'live');
  await until(() => stored(convo).length === 1, 'the batch is kept');
  assert.deepStrictEqual(calls.map((c) => words.stateWords(stored(convo)[0].rows.find((r) => r.task === c.input.description), 'it')), calls.map(() => 'Stopped by you'), 'and stored');
  assert.ok(await h.waitForPidExit(pid, 10000), 'Wren\'s process ended');
  assert.deepStrictEqual(controlLines(convo), [], 'no control line was written');
}

test('the reply stops, the background helpers wake the lead', async () => {
  const convo = open('reply-wakes');
  const calls = [back(), back()];
  const wakes = [{ answers: 2, turn: [{ text: 'Both are back.' }] }];
  const since = await replying(convo, calls, { extra: { wakes } });
  await until(() => offered(convo, since), 'the reply\'s Stop is offered');
  assert.strictEqual((await activeRow(convo)).replyStop, true, 'and to a page that reloads');
  const { pid } = entryOf(convo).process;
  const at = client.messages.length;
  stop(convo);
  await until(() => cancels(convo, since).length === 1 && results(convo, since).length === 1, 'the reply ended');
  assert.strictEqual(cancels(convo, since)[0].replyOnly, true, 'alone');
  assert.deepStrictEqual(controlLines(convo), ['interrupt']);
  assert.deepStrictEqual(live(convo, calls), Array(2).fill(['running', undefined]), 'no row changed');
  assert.deepStrictEqual([changes(convo, at).length, dones(convo, since).length, h.pidAlive(pid)], [0, 0, true], 'nor was the page told one had, and Wren\'s process runs on');
  for (const c of calls) finishHelper(c);
  await until(() => dones(convo, since).length === 1, 'they finished, and Wren went on to the end');
  assert.deepStrictEqual(results(convo, since).map((m) => m.result), ['', 'Both are back.'], 'woken once, with what both found');
  assert.deepStrictEqual(stored(convo)[0].rows.map((r) => [r.state, r.stoppedBy]), Array(2).fill(['completed', undefined]), 'and nobody stopped them');
  assert.strictEqual(entryOf(convo).process.pid, pid);
});

test('one foreground helper', async () => {
  const convo = open('reply-front');
  const calls = [back(), front()];
  const since = await replying(convo, calls);
  assert.strictEqual(offered(convo, since), false, 'Stop all is offered');
  assert.ok(!('replyStop' in await activeRow(convo)), 'to a page that reloads too');
  const { pid } = entryOf(convo).process;
  stop(convo);
  await stoppedEveryone(convo, since, calls, pid);
});

test('offered again once the foreground helper ends', async () => {
  const convo = open('reply-again');
  const calls = [back(), front()];
  const since = await replying(convo, calls);
  assert.strictEqual(offered(convo, since), false);
  finishHelper(calls[1]);
  await until(() => offered(convo, since), 'it is offered');
  assert.strictEqual(rowIn(changes(convo, since).pop().helpers, calls[1]).state, 'completed', 'as the foreground one ends');
  stop(convo);
  await until(() => cancels(convo, since).length === 1 && results(convo, since).length === 1, 'the reply ended');
  assert.strictEqual(cancels(convo, since)[0].replyOnly, true);
  assert.deepStrictEqual(live(convo, calls), [['running', undefined], ['completed', undefined]], 'and no row changed');
  finishHelper(calls[0]);
});

// Each way a lead's own Claude Code may not spare its helpers, every one of
// them in the background.
for (const [why, scenario] of [
  ['a declaration never answered', { control: { initialize: 'none' } }],
  ['a declaration answered with an error', { control: { initialize: 'error' } }],
  ['a Claude Code older than the one that spares them', { version: '2.1.245' }],
  ['a Claude Code that names no version', { version: undefined }],
]) {
  test(why, async () => {
    const convo = open('reply-closed');
    const calls = [back(), back()];
    const since = await replying(convo, calls, { scenario });
    await until(() => calls.every((c) => helpers.helperRows(convo).some((r) => r.toolUseId === c.id)), 'both are rows');
    assert.strictEqual(changes(convo, since).some((m) => 'replyStop' in m), false, 'Stop all is offered throughout');
    const { pid } = entryOf(convo).process;
    stop(convo);
    await stoppedEveryone(convo, since, calls, pid);
  });
}

test('a declaration answered after the time a control line is given', async () => {
  const convo = open('reply-late');
  helpers.STOP_ANSWER_MS = 50;
  const calls = [back()];
  const since = await replying(convo, calls, { scenario: { control: { initializeUntilFile: file('late') } } });
  await h.delay(150);
  assert.strictEqual(offered(convo, since), false, 'not answered yet');
  release('late');
  await until(() => offered(convo, since), 'the page is told once it is');
  helpers.STOP_ANSWER_MS = SHIPPED.answerMs;
  stop(convo);
  await until(() => cancels(convo, since).length === 1 && results(convo, since).length === 1, 'the reply ended');
  assert.deepStrictEqual([cancels(convo, since)[0].replyOnly, live(convo, calls)], [true, [['running', undefined]]]);
  assert.ok(!client.messages.some((m) => m.type === 'control_response'), 'and no answer ever reached the page');
  finishHelper(calls[0]);
});

// ---------------------------------------------------------------------------
// The click, checked again
// ---------------------------------------------------------------------------

test('a click on the reply\'s Stop made as a foreground helper starts stops nobody, and is answered with the rows', async () => {
  const convo = open('reply-raced');
  const [behind, late] = [back(), front()];
  const starts = fx.taskStarted({ taskId: `task_${late.id}`, toolUseId: late.id, description: late.input.description, subagentType: 'Explore', background: false });
  const reply = [{ text: 'While they work, ' }, { holdUntil: file('raced') }, { raw: starts }, { holdUntil: file('raced-never') }, { text: 'and that is all.' }];
  const since = await replying(convo, [behind], { extra: { reply } });
  await until(() => offered(convo, since), 'the reply\'s Stop is offered');
  const { pid } = entryOf(convo).process;
  release('raced');
  await until(() => taskStarted(convo, since, late), 'a foreground helper starts');
  assert.strictEqual(offered(convo, since), false, 'the page is told, and a click can have been made before it was');
  const at = client.messages.length;
  stop(convo, { reply: true });
  await handled();
  assert.deepStrictEqual([cancels(convo, since), dones(convo, since), controlLines(convo)], [[], [], []], 'nobody is stopped');
  assert.deepStrictEqual([live(convo, [behind, late]), h.pidAlive(pid)], [Array(2).fill(['running', undefined]), true]);
  assert.deepStrictEqual(changes(convo, at).map((m) => [m.helpers.map((r) => r.state), 'replyStop' in m]), [[['running', 'running'], false]], 'and the page is told what there is, and that its Stop is Stop all');
  stop(convo, { all: true });
  await until(() => dones(convo, since).length === 1, 'Stop all ends everyone');
  assert.deepStrictEqual(changes(convo, since).pop().helpers.map((r) => [r.state, r.stoppedBy]), Array(2).fill(['killed', 'person']));
  assert.ok(await h.waitForPidExit(pid, 10000), 'and Wren\'s process');
});

test('a click on the reply\'s Stop ends the reply alone, and everyone when the interrupt errors', async () => {
  const convo = open('reply-marked');
  const calls = [back()];
  const since = await replying(convo, calls);
  await until(() => offered(convo, since), 'the reply\'s Stop is offered');
  stop(convo, { reply: true });
  await until(() => cancels(convo, since).length === 1 && results(convo, since).length === 1, 'the reply ended');
  assert.deepStrictEqual([cancels(convo, since)[0].replyOnly, live(convo, calls), controlLines(convo)], [true, [['running', undefined]], ['interrupt']]);
  finishHelper(calls[0]);

  const errors = open('reply-marked-errors');
  const more = [back()];
  const at = await replying(errors, more, { scenario: { control: { interrupt: 'error' } } });
  await until(() => offered(errors, at), 'it is offered here too');
  stop(errors, { reply: true });
  await until(() => dones(errors, at).length === 1, 'everyone was stopped');
  assert.deepStrictEqual([cancels(errors, at).map((m) => 'replyOnly' in m), changes(errors, at).pop().helpers.map((r) => [r.state, r.stoppedBy]), controlLines(errors)],
    [[false], [['killed', 'person']], ['interrupt']]);
});
