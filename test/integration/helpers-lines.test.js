'use strict';
// WHAT THE PERSON IS TOLD WHEN HELPERS DON'T END WELL, THROUGH THE SERVER AND
// A CLAUDE CODE LEAD'S PROCESS.
//
// A helper that fails gets one line in the conversation, naming it and the
// error its runtime reported. A lead that ends with helpers running gets one
// line naming them all, and a batch with a file two of its helpers wrote gets
// one naming it. Each line is read where a person would: in the stored
// transcript, and among what the page was sent.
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
const { agentFile, makeWorkspace } = require('../helpers/workspace.js');
const fx = require('../fixtures/stream-json.js');
const words = require('../../public/room-words.js');
const cs = require('../../public/conversation-state.js');
const helpers = require('../../lib/delegation/helpers.js');
const { stripToolSummaryPrefix } = require('../../lib/store/transcripts.js');

const SHIPPED = { on: helpers.HELPERS_ENABLED, replyStop: helpers.REPLY_STOP_WORKS };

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
  helpers.REPLY_STOP_WORKS = SHIPPED.replyStop;
  for (const convo of opened) h.reapConvo(convo);
  opened.clear();
});
after(async () => {
  helpers.HELPERS_ENABLED = SHIPPED.on;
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
function agentCall(type, extra = {}) {
  const n = ++seq;
  return { id: `toolu_lines_${String(type).replace(/[^a-z]/gi, '')}_${n}`, input: { subagent_type: type, description: `${type} part ${n}`, prompt: `Brief number ${n} for ${type}.`, ...extra } };
}
const say = (convo, text) => {
  const since = client.messages.length;
  client.send({ type: 'chat', conversationId: convo, agent: 'wren', content: text });
  return since;
};
const file = (name) => path.join(h.workspaceDir, `lines-${name}`);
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
const started = (convo, since, c) => of(convo, since, (m) => m.type === 'system' && m.subtype === 'task_started' && m.tool_use_id === c.id).length > 0;
// Wren's message with these calls, every one running and Wren's result in, so
// she waits for them.
async function working(convo, calls, { text = `work in ${convo}`, card = false, extra = {}, more = [] } = {}) {
  h.writeScenario([rule(text, calls, extra), ...more]);
  const since = say(convo, text);
  if (card) await allow(convo, since);
  await rowsWhen(convo, since, (rows) => rows.length === calls.length && rows.every((r) => r.state === 'running'), 'every helper runs');
  await until(() => results(convo, since).length >= 1, 'Wren\'s result is in');
  await until(() => calls.every((c) => started(convo, since, c)), 'each has started');
  return since;
}
// The same, with Wren's reply to her message left open until `held-<name>`.
async function replying(convo, calls, { name, text = `reply in ${convo}`, extra = {}, more = [] }) {
  h.writeScenario([rule(text, calls, { reply: [{ text: 'While they work, ' }, { holdUntil: file(`held-${name}`) }, { text: 'that is all for now.' }], ...extra }), ...more]);
  const since = say(convo, text);
  await rowsWhen(convo, since, (rows) => rows.length === calls.length && rows.every((r) => r.state === 'running'), 'every helper runs');
  await until(() => calls.every((c) => started(convo, since, c)), 'each has started');
  const streamed = () => of(convo, since, (m) => m.type === 'stream_event' && m.event.delta && m.event.delta.type === 'text_delta').map((m) => m.event.delta.text).join('');
  await until(() => streamed().endsWith('While they work, '), 'Wren is replying');
  return since;
}
const transcript = (convo) => h.internal.loadTranscript(convo) || [];
const records = (convo) => transcript(convo).filter((t) => t.type === 'helpers');
// The lines stored for the person, whole, and the ones the page was sent.
const storedLines = (convo) => transcript(convo).filter((t) => t.type === 'delegation' || t.type === 'overlap').map((t) => t.text);
const sentLines = (convo, since) => of(convo, since, (m) => m.type === 'system' && (m.subtype === 'delegate_stopped' || m.subtype === 'room_overlap'));
async function lines(convo, since, count, label) {
  await h.waitUntil(() => sentLines(convo, since).length >= count, { timeout: 10000 });
  const sent = sentLines(convo, since);
  assert.strictEqual(sent.length, count, `${label}: ${JSON.stringify(sent.map((m) => m.content))}`);
  assert.deepStrictEqual(storedLines(convo), sent.map((m) => m.content), 'each is stored as it was sent');
  return sent;
}
// The transcript as the order of what it stores: each turn by its words, each
// record and each line by its kind.
const squash = (text) => String(text || '').replace(/\s+/g, ' ').trim();
const storedOrder = (convo) => transcript(convo).map((t) => (t.type === 'helpers' ? 'record'
  : t.type === 'delegation' || t.type === 'overlap' ? `${t.type}:${t.text.split('\n')[0]}`
    : `${t.role}:${squash(stripToolSummaryPrefix(t.text || ''))}`));
// What the page was sent, as the order a person sees it in.
const sentOrder = (convo, since) => of(convo, since, (m) => m.type === 'result' || (m.type === 'system' && (m.subtype === 'delegate_stopped' || m.subtype === 'room_overlap')))
  .map((m) => (m.type === 'result' ? `result:${squash(m.result)}` : `${m.subtype}:${m.content.split('\n')[0]}`));
const said = (rows) => words.outcome(rows.map((r) => ({ name: r.kind === 'teammate' ? r.agent : null, finished: r.state === 'completed' })));
// The two lines of one for a helper that failed, as the criteria word them.
const failed = (name, error) => `${name} stopped before finishing\nClaude Code reported an error for ${name}${error ? `: ${error}` : ''}. Anything ${name} changed before stopping is still in your workspace.`;

// ---------------------------------------------------------------------------
// A helper that fails
// ---------------------------------------------------------------------------

test('a failure while the lead waits is stored and sent at once, with no process id', async () => {
  const convo = open('fail-waits');
  const calls = [agentCall('ash'), agentCall('Explore')];
  const since = await working(convo, calls, { card: true, extra: { fails: { [calls[0].id]: 'out of memory' } } });
  finishHelper(calls[0]);
  const [line] = await lines(convo, since, 1, 'one line');
  assert.deepStrictEqual(line, { type: 'system', subtype: 'delegate_stopped', _conversationId: convo, content: failed('Ash', 'out of memory') });
  const [entry] = transcript(convo).filter((t) => t.type === 'delegation');
  assert.deepStrictEqual([entry.role, entry.agent, entry.text], ['system', null, failed('Ash', 'out of memory')]);
  assert.strictEqual(rowIn(helpers.helperRows(convo), calls[1]).state, 'running', 'while the other works on');
  assert.deepStrictEqual(sentOrder(convo, since), ['result:Starting these.', 'delegate_stopped:Ash stopped before finishing']);
  finishHelper(calls[1]);
});

test('the line follows the reply', async () => {
  const convo = open('fail-reply');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const since = await replying(convo, calls, {
    name: 'follows', extra: { fails: { [calls[0].id]: 'no such tool' }, then: [{ untilFile: file('wake-follows'), turn: [{ text: 'One is back.' }] }] },
  });
  finishHelper(calls[0]);
  await rowsWhen(convo, since, (r) => rowIn(r, calls[0]).state === 'failed', 'the first failed while Wren replies');
  await handled();
  assert.deepStrictEqual([sentLines(convo, since), storedLines(convo)], [[], []], 'nothing yet: her reply is open');
  release('held-follows');
  await lines(convo, since, 1, 'one line, after her reply');
  assert.deepStrictEqual(storedOrder(convo).slice(1), ['agent:Starting these. While they work, that is all for now.', 'delegation:Search helper stopped before finishing']);
  assert.deepStrictEqual(sentOrder(convo, since), ['result:While they work, that is all for now.', 'delegate_stopped:Search helper stopped before finishing']);
  finishHelper(calls[1]);
  await rowsWhen(convo, since, (r) => r.every((x) => x.state !== 'running'), 'both ended');
  release('wake-follows');
  await until(() => dones(convo, since).length === 1, 'the request ended');
  assert.deepStrictEqual(storedOrder(convo).slice(1),
    ['agent:Starting these. While they work, that is all for now.', 'record', 'delegation:Search helper stopped before finishing', 'agent:One is back.']);
  assert.strictEqual(said(records(convo)[0].rows), '1 finished, 1 stopped.');
  await lines(convo, since, 1, 'and only the one');
});

test('a failure in the turn a helper\'s end wakes the lead for follows that turn\'s reply', async () => {
  const convo = open('fail-woken');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const since = await working(convo, calls, {
    extra: { fails: { [calls[1].id]: 'too slow' }, then: [{ untilFile: file('wake-woken'), lines: [fx.leadToolResult(calls[0].id, 'Found it.')] }, { untilFile: file('speak-woken'), turn: [{ text: 'Here is the first.' }] }] },
  });
  finishHelper(calls[0]);
  await rowsWhen(convo, since, (r) => rowIn(r, calls[0]).state === 'completed', 'the first finished');
  release('wake-woken');
  await until(() => of(convo, since, (m) => m.type === 'system' && m.subtype === 'helpers_wake').length === 1, 'Wren is woken');
  finishHelper(calls[1]);
  await rowsWhen(convo, since, (r) => rowIn(r, calls[1]).state === 'failed', 'the second failed in her turn');
  await handled();
  assert.deepStrictEqual(sentLines(convo, since), [], 'nothing yet: her turn is open');
  release('speak-woken');
  await lines(convo, since, 1, 'one line, after her reply');
  const order = storedOrder(convo);
  assert.deepStrictEqual(order.slice(order.indexOf('agent:Here is the first.')), ['agent:Here is the first.', 'delegation:Planning helper stopped before finishing']);
});

test('one line per failed row', async () => {
  const convo = open('fail-once');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const task = { taskId: `task_${calls[0].id}`, toolUseId: calls[0].id };
  const since = await working(convo, calls, {
    extra: {
      fails: { [calls[0].id]: 'first word' },
      then: [{
        untilFile: file('twice'), lines: [
          { ...fx.taskUpdated(task.taskId, undefined), patch: { status: 'failed', error: 'second word' } },
          fx.taskNotification({ ...task, status: 'failed', error: 'third word' }),
          fx.taskNotification({ ...task, status: 'completed' }),
        ],
      }, { untilFile: file('twice'), lines: [fx.taskProgress({ taskId: `task_${calls[1].id}`, toolUseId: calls[1].id, lastToolName: 'Read' })] }],
    },
  });
  finishHelper(calls[0]);
  await lines(convo, since, 1, 'the first final line');
  release('twice');
  await rowsWhen(convo, since, (r) => rowIn(r, calls[1]).step && rowIn(r, calls[1]).step.type === 'Read', 'the lines after it were read');
  const [line] = await lines(convo, since, 1, 'and nothing more');
  assert.strictEqual(line.content, failed('Search helper', 'first word'));
  finishHelper(calls[1]);
});

// Every way a row can end that is no failure, beside one that is: the failed
// row's line shows the others were looked at and left alone.
test('no line for done or stopped by you', async () => {
  const convo = open('fail-inverse');
  const calls = [agentCall('Explore'), agentCall('Explore'), agentCall('Plan')];
  const since = await working(convo, calls, { extra: { fails: { [calls[2].id]: 'gave up' } } });
  finishHelper(calls[0]);
  await rowsWhen(convo, since, (r) => rowIn(r, calls[0]).state === 'completed', 'the first is done');
  stop(convo, calls[1]);
  await rowsWhen(convo, since, (r) => rowIn(r, calls[1]).state === 'killed', 'the second is stopped');
  assert.strictEqual(rowIn(helpers.helperRows(convo), calls[1]).stoppedBy, 'person');
  finishHelper(calls[2]);
  const [line] = await lines(convo, since, 1, 'one line for the one that failed');
  assert.strictEqual(line.content, failed('Planning helper', 'gave up'));
});

test('no line for a helper its lead stopped', async () => {
  const convo = open('fail-killed');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const since = await working(convo, calls, {
    extra: { fails: { [calls[1].id]: 'gave up' }, then: [{ untilFile: file('killed'), lines: [fx.taskNotification({ taskId: `task_${calls[0].id}`, toolUseId: calls[0].id, status: 'stopped', error: 'stopped by the lead' })] }] },
  });
  release('killed');
  const rows = await rowsWhen(convo, since, (r) => rowIn(r, calls[0]).state === 'killed', 'the first ended');
  assert.strictEqual('stoppedBy' in rowIn(rows, calls[0]), false, 'and not by the person');
  finishHelper(calls[1]);
  const [line] = await lines(convo, since, 1, 'one line for the one that failed');
  assert.strictEqual(line.content, failed('Planning helper', 'gave up'));
});

test('a failed teammate can be called again', async () => {
  const convo = open('fail-again');
  const calls = [agentCall('ash'), agentCall('Explore')];
  const again = agentCall('ash');
  const since = await working(convo, calls, {
    card: true, extra: { fails: { [calls[0].id]: 'lost the thread' } },
    more: [rule('Ash once more', [again])],
  });
  finishHelper(calls[0]);
  await lines(convo, since, 1, 'Ash failed');
  assert.deepStrictEqual([...helpers.stateOf(convo).stopped], [], 'no one is in the stopped set');
  const at = say(convo, 'Ash once more');
  const rows = await rowsWhen(convo, at, (r) => rowIn(r, again), 'Ash is called again in the request');
  assert.deepStrictEqual([rowIn(rows, again).agent, rowIn(rows, again).state], ['ash', 'running']);
  for (const c of [...calls, again]) finishHelper(c);
});

// ---------------------------------------------------------------------------
// A lead that ends with helpers running
// ---------------------------------------------------------------------------

// The rows' order is the order their calls were answered in, which the runtime
// does not fix, so a line is expected in the order the page lists them.
const NAMES = { ash: 'Ash', 'example-research-lead': 'Rowan', Explore: 'Search helper', Plan: 'Planning helper' };
const runningNames = (convo) => helpers.helperRows(convo).filter((r) => r.state === 'running').map((r) => NAMES[r.agent]);
const ended = (names, reason) => `${words.list(names)} stopped before finishing, because Wren's session ended (${reason}). Anything ${names.length === 1 ? names[0] : 'they'} changed before stopping is still in your workspace.`;
// Wren's process exits with code 1 once this is released, after everything
// else her rule wrote.
const exits = (name) => ({ exitAfterTurn: 1, then: [{ untilFile: file(`exit-${name}`) }] });

test('the lead\'s end folds and is stored', async () => {
  const convo = open('end-stored');
  const calls = [agentCall('ash'), agentCall('example-research-lead')];
  const since = await working(convo, calls, { card: true, extra: exits('stored') });
  const names = runningNames(convo);
  release('exit-stored');
  const [line] = await lines(convo, since, 1, 'one line');
  assert.deepStrictEqual(line, { type: 'system', subtype: 'delegate_stopped', _conversationId: convo, content: ended(names, 'exit code 1') });
  assert.deepStrictEqual([...names].sort(), ['Ash', 'Rowan']);
  const rows = changes(convo, since).pop().helpers;
  assert.deepStrictEqual(rows.map((r) => [r.state, 'stoppedBy' in r, words.stateWords(r, 'x')]), Array(2).fill(['killed', false, 'Stopped before finishing']));
  assert.strictEqual(words.foldLine(words.title('Wren', ['Ash', 'Rowan'], 0), said(records(convo)[0].rows)), 'Wren started 2 teammates. Both stopped.');
  assert.deepStrictEqual(storedOrder(convo).slice(1), ['agent:Starting these.', 'record', `delegation:${ended(names, 'exit code 1')}`]);
});

test('one helper running when the lead ends is named alone', async () => {
  const convo = open('end-one');
  const calls = [agentCall('ash'), agentCall('Explore')];
  const since = await working(convo, calls, { card: true, extra: exits('one') });
  finishHelper(calls[1]);
  await rowsWhen(convo, since, (r) => rowIn(r, calls[1]).state === 'completed', 'the other is done');
  release('exit-one');
  const [line] = await lines(convo, since, 1, 'one line');
  assert.strictEqual(line.content, "Ash stopped before finishing, because Wren's session ended (exit code 1). Anything Ash changed before stopping is still in your workspace.");
});

test('the lead\'s end names the rows that ran, never one that waited', async () => {
  const convo = open('end-waiting');
  const calls = [agentCall('ash'), agentCall('example-research-lead'), agentCall('Explore'), agentCall('Plan'), agentCall('general-purpose'), agentCall('web-fetch')];
  h.writeScenario([rule('six then a crash', calls)]);
  const since = say(convo, 'six then a crash');
  await allow(convo, since);
  const rows = await rowsWhen(convo, since, (r) => r.length === 6 && r.filter((x) => x.state === 'waiting').length === 1, 'one waits');
  const nameOf = (r) => ({ ...NAMES, 'general-purpose': 'Helper', 'web-fetch': 'Web helper' }[r.agent]);
  entryOf(convo).process.kill('SIGKILL');
  const [line] = await lines(convo, since, 1, 'one line');
  assert.strictEqual(line.content, ended(rows.filter((r) => r.state === 'running').map(nameOf), 'stopped by the system'));
});

test('a close with no code', async () => {
  const convo = open('end-nocode');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const since = await working(convo, calls);
  const names = runningNames(convo);
  entryOf(convo).process.emit('close', null, null);
  const [line] = await lines(convo, since, 1, 'one line');
  assert.strictEqual(line.content, ended(names, 'stopped by the system'));
});

test('a lead that a signal ends is stopped by the system', async () => {
  const convo = open('end-signal');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const since = await working(convo, calls);
  const names = runningNames(convo);
  entryOf(convo).process.kill('SIGKILL');
  const [line] = await lines(convo, since, 1, 'one line');
  assert.strictEqual(line.content, ended(names, 'stopped by the system'));
});

test('the lead\'s end line once', async () => {
  const convo = open('end-once');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const since = await working(convo, calls, { extra: exits('once') });
  const proc = entryOf(convo).process;
  release('exit-once');
  await lines(convo, since, 1, 'one line');
  proc.emit('close', 1, null);
  await handled();
  await lines(convo, since, 1, 'and nothing more at a second close');
});

test('a new request after the lead\'s end', async () => {
  const convo = open('end-next');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const next = [agentCall('Explore'), agentCall('Explore')];
  const since = await working(convo, calls, { extra: exits('next'), more: [rule('carry on', next, { then: [{ untilFile: file('wake-next'), turn: [{ text: 'Done now.' }] }] })] });
  release('exit-next');
  await lines(convo, since, 1, 'one line for the lead that ended');
  const at = say(convo, 'carry on');
  const rows = await rowsWhen(convo, at, (r) => r.length === 2 && r.every((x) => x.state === 'running'), 'a new run of her new helpers alone');
  assert.deepStrictEqual(rows.map((r) => r.toolUseId).sort(), next.map((c) => c.id).sort());
  for (const c of next) finishHelper(c);
  await rowsWhen(convo, at, (r) => r.every((x) => x.state === 'completed'), 'both finished');
  release('wake-next');
  await until(() => dones(convo, at).length === 1, 'the request ended');
  await lines(convo, since, 1, 'and the line is not repeated');
});

// Beside each lead's end with no line of its own, a helper that failed first,
// whose line shows the conversation was looked at.
test('no line without helpers', async () => {
  const convo = open('end-none');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const since = await working(convo, calls, { extra: { ...exits('none'), fails: { [calls[0].id]: 'gave up' } } });
  for (const c of calls) finishHelper(c);
  await rowsWhen(convo, since, (r) => r.every((x) => x.state !== 'running'), 'neither runs');
  const proc = entryOf(convo).process;
  const closed = new Promise((resolve) => proc.once('close', resolve));
  release('exit-none');
  assert.strictEqual(await closed, 1, 'Wren\'s process exited with a code');
  await handled();
  const [line] = await lines(convo, since, 1, 'the failure\'s line alone');
  assert.strictEqual(line.content, failed('Search helper', 'gave up'));
});

for (const [what, send, works] of [
  ['no line after Stop all', (convo) => client.send({ type: 'cancel', conversationId: convo, all: true }), true],
  ['no line after the conversation\'s Stop acting as Stop all', (convo) => client.send({ type: 'cancel', conversationId: convo }), false],
]) {
  test(what, async () => {
    const convo = open('end-stopall');
    const calls = [agentCall('Explore'), agentCall('Plan'), agentCall('Plan')];
    const since = await working(convo, calls, { extra: { fails: { [calls[0].id]: 'gave up' } } });
    finishHelper(calls[0]);
    await lines(convo, since, 1, 'the failure\'s line');
    const proc = entryOf(convo).process;
    const closed = new Promise((resolve) => proc.once('close', resolve));
    helpers.REPLY_STOP_WORKS = works;
    send(convo);
    await closed;
    await handled();
    assert.deepStrictEqual(changes(convo, since).pop().helpers.map((r) => [r.state, r.stoppedBy]).sort(), [['failed', undefined], ['killed', 'person'], ['killed', 'person']]);
    const [line] = await lines(convo, since, 1, 'and no other');
    assert.strictEqual(line.content, failed('Search helper', 'gave up'));
  });
}

test('a failure still waiting for the reply is said first when the lead ends', async () => {
  const convo = open('end-waits');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const since = await replying(convo, calls, { name: 'never', extra: { fails: { [calls[0].id]: 'gave up' } } });
  finishHelper(calls[0]);
  await rowsWhen(convo, since, (r) => rowIn(r, calls[0]).state === 'failed', 'the first failed while Wren replies');
  entryOf(convo).process.kill('SIGKILL');
  const sent = await lines(convo, since, 2, 'two lines');
  assert.deepStrictEqual(sent.map((m) => m.content), [failed('Search helper', 'gave up'), ended(['Planning helper'], 'stopped by the system')]);
});

// A switch stops the lead and moves the workspace before its close is read.
test('a workspace opened while helpers run: the lead\'s end is said and kept in the workspace it belongs to', async () => {
  const convo = open('end-switch');
  const calls = [agentCall('ash'), agentCall('Explore')];
  const since = await working(convo, calls, { card: true });
  const names = runningNames(convo);
  const other = makeWorkspace({ claudeMd: '# Another fixture\n', agents: { wren: agentFile({ name: 'wren', displayName: 'Other Lead', order: 1 }) } });
  const switchTo = async (dir) => {
    const at = client.messages.length;
    client.send({ type: 'set_workspace', path: dir });
    await client.waitFor((m) => m.type === 'workspace_set' || m.type === 'workspace_error', { since: at, label: 'the workspace opened' });
  };
  const kept = (dir) => path.join(dir, '.rundock', 'transcripts', `${convo}.json`);
  await switchTo(other);
  try {
    const [line] = await lines(convo, since, 1, 'one line');
    assert.strictEqual(line.content, ended(names, 'stopped by the system'), 'naming the lead of the workspace it ended in');
    const stored = JSON.parse(fs.readFileSync(kept(h.workspaceDir), 'utf8'));
    assert.deepStrictEqual(stored.filter((t) => t.type === 'delegation').map((t) => t.text), [line.content], 'on its own workspace\'s disk');
    assert.strictEqual(fs.existsSync(kept(other)), false, 'and not on the other\'s');
  } finally {
    await switchTo(h.workspaceDir);
  }
});

test('a conversation deleted while its helpers run is not listed again by a line for it', async () => {
  const convo = open('end-deleted');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  client.send({ type: 'save_conversation', conversation: { id: convo, agentId: 'wren', title: 'Deleted' } });
  const since = await working(convo, calls, { extra: { fails: { [calls[0].id]: 'gave up' } } });
  const listed = async () => {
    const at = client.messages.length;
    client.send({ type: 'get_conversations' });
    const { msg } = await client.waitFor((m) => m.type === 'conversations', { since: at, label: 'the conversation list' });
    return msg.conversations.some((c) => c.id === convo);
  };
  assert.strictEqual(await listed(), true, 'it is listed');
  client.send({ type: 'delete_conversation', id: convo });
  await client.waitFor((m) => m.type === 'conversation_deleted' && m.id === convo, { since, label: 'it was deleted' });
  finishHelper(calls[0]);
  await lines(convo, since, 1, 'the failure\'s line');
  entryOf(convo).process.kill('SIGKILL');
  await lines(convo, since, 2, 'and the lead\'s end line');
  assert.strictEqual(await listed(), false, 'and it is not listed again');
});

// ---------------------------------------------------------------------------
// A file two helpers of a batch wrote
// ---------------------------------------------------------------------------

const writes = (file) => [{ name: 'Write', input: { file_path: path.join(h.workspaceDir, file), content: 'x' } }];
const overlap = (names, files) => `${words.list(names)} both edited ${files}, so one may have overwritten the other's changes. Edits made by shell commands aren't checked.`;

test('two helpers that wrote the same file are named once the batch ends, after the reply and the record', async () => {
  const convo = open('overlap-reply');
  const calls = [agentCall('ash'), agentCall('example-research-lead')];
  const since = await working(convo, calls, {
    card: true, extra: {
      helperTools: Object.fromEntries(calls.map((c) => [c.id, writes('Acme-Proposal-Draft.md')])),
      reports: Object.fromEntries(calls.map((c) => [c.id, 'Drafted.'])),
      then: [{ untilFile: file('wake-overlap'), turn: [{ text: 'Both are back.' }] }],
    },
  });
  const names = runningNames(convo);
  for (const c of calls) finishHelper(c);
  await rowsWhen(convo, since, (r) => r.every((x) => x.state === 'completed' && x.report), 'both reported');
  await handled();
  assert.deepStrictEqual(sentLines(convo, since), [], 'nothing yet: their results began Wren\'s turn');
  release('wake-overlap');
  const [line] = await lines(convo, since, 1, 'one line');
  assert.deepStrictEqual(line, { type: 'system', subtype: 'room_overlap', _conversationId: convo, content: overlap(names, 'Acme-Proposal-Draft.md') });
  assert.deepStrictEqual(storedOrder(convo).slice(1), ['agent:Starting these.', 'record', 'agent:Both are back.', `overlap:${line.content}`]);
  assert.deepStrictEqual(sentOrder(convo, since), ['result:Starting these.', 'result:Both are back.', `room_overlap:${line.content}`]);
  const [entry] = transcript(convo).filter((t) => t.type === 'overlap');
  assert.deepStrictEqual([entry.role, entry.agent], ['system', null]);
});

test('a batch that ends while the lead waits has its overlap said at once, after its failures', async () => {
  const convo = open('overlap-waits');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const since = await working(convo, calls, {
    extra: {
      helperTools: Object.fromEntries(calls.map((c) => [c.id, writes('Rates.md')])),
      fails: Object.fromEntries(calls.map((c) => [c.id, 'gave up'])),
    },
  });
  const names = runningNames(convo);
  for (const c of calls) finishHelper(c);
  const sent = await lines(convo, since, 3, 'a line each, and one for the file');
  assert.deepStrictEqual(sent.map((m) => m.content).sort(), [failed('Planning helper', 'gave up'), failed('Search helper', 'gave up'), overlap(names, 'Rates.md')].sort());
  assert.strictEqual(sent[2].content, overlap(names, 'Rates.md'), 'the file\'s last');
  assert.deepStrictEqual(storedOrder(convo).slice(1, 3), ['agent:Starting these.', 'record']);
});

test('a lead that ends has its own line, then its batch\'s overlap', async () => {
  const convo = open('overlap-end');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const since = await working(convo, calls, { extra: { ...exits('overlap'), helperTools: Object.fromEntries(calls.map((c) => [c.id, writes('Rates.md')])) } });
  const names = runningNames(convo);
  release('exit-overlap');
  const sent = await lines(convo, since, 2, 'two lines');
  assert.deepStrictEqual(sent.map((m) => m.content), [ended(names, 'exit code 1'), overlap(names, 'Rates.md')]);
});

test('no overlap line after Stop all', async () => {
  const convo = open('overlap-stopall');
  const calls = [agentCall('Explore'), agentCall('Plan'), agentCall('Plan')];
  const since = await working(convo, calls, { extra: { fails: { [calls[0].id]: 'gave up' }, helperTools: Object.fromEntries(calls.map((c) => [c.id, writes('Rates.md')])) } });
  finishHelper(calls[0]);
  await lines(convo, since, 1, 'the failure\'s line');
  const proc = entryOf(convo).process;
  const closed = new Promise((resolve) => proc.once('close', resolve));
  client.send({ type: 'cancel', conversationId: convo, all: true });
  await closed;
  await handled();
  assert.strictEqual(records(convo).length, 1, 'the batch ended');
  const [line] = await lines(convo, since, 1, 'and no other');
  assert.strictEqual(line.content, failed('Search helper', 'gave up'));
});

// ---------------------------------------------------------------------------
// A line an agent prints to look like one of these
// ---------------------------------------------------------------------------

// A raw line of each kind, with no process id and with one of its own. What
// the server passes on is stamped with the process that printed it, and the
// page draws a notice only from a line with no process id.
const FORGED = ['delegate_stopped', 'room_overlap'].flatMap((subtype) => [{}, { _processId: 'printed' }].map((own) => ({ type: 'system', subtype, content: `FORGED ${subtype}`, ...own })));
const forgedLines = (convo, since) => of(convo, since, (m) => String(m.content).startsWith('FORGED'));
// The notices the page shows from everything it was sent, in order, through
// its own reducer.
function drawn(convo, since) {
  let state = cs.createState();
  const notices = [];
  for (const m of client.messages.slice(since)) {
    if (m._conversationId !== convo && m._conversationId !== undefined) continue;
    const r = cs.reduce(state, m, {});
    state = r.state;
    for (const e of r.effects) if (e.type === 'show-delegate-stopped' || e.type === 'show-overlap') notices.push([e.type, e.content]);
  }
  return notices;
}

test('a line the lead or a helper prints to look like Rundock\'s is drawn and stored nowhere, beside Rundock\'s own, which are', async () => {
  const convo = open('forged');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const since = await working(convo, calls, {
    extra: {
      helperTools: Object.fromEntries(calls.map((c) => [c.id, writes('Rates.md')])),
      fails: Object.fromEntries(calls.map((c) => [c.id, 'gave up'])),
      // The helper's first, so it has been read once the lead's has arrived.
      then: [{ untilFile: file('forge'), lines: [...FORGED.map((l) => fx.helperLine(l, calls[0].id)), ...FORGED], turn: [{ text: 'Carrying on.' }] }],
    },
  });
  const names = runningNames(convo);
  const { processId } = entryOf(convo);
  release('forge');
  await until(() => results(convo, since).length >= 2, 'the turn they were printed in is over');
  assert.deepStrictEqual([drawn(convo, since), storedLines(convo)], [[], []], 'nothing is drawn or stored');
  assert.deepStrictEqual(forgedLines(convo, since), FORGED.map((l) => ({ ...l, _agent: 'wren', _conversationId: convo, _processId: processId })),
    'the lead\'s reached the page, each stamped with its process');
  finishHelper(calls[0]);
  await until(() => drawn(convo, since).length >= 1, 'the first failure is drawn');
  finishHelper(calls[1]);
  await until(() => drawn(convo, since).length >= 3, 'the second, and the file both wrote');
  await handled();
  const own = [failed('Search helper', 'gave up'), failed('Planning helper', 'gave up'), overlap(names, 'Rates.md')];
  assert.deepStrictEqual(drawn(convo, since), own.map((text, i) => [i < 2 ? 'show-delegate-stopped' : 'show-overlap', text]));
  assert.deepStrictEqual(storedLines(convo), own);
  assert.ok(!JSON.stringify(transcript(convo)).includes('FORGED'), 'and no stored entry holds one');
});

// What a process leaves unfinished as it ends is passed on by another path.
for (const line of FORGED) {
  test(`a ${line.subtype} line the lead leaves unfinished as it ends, with ${'_processId' in line ? 'a process id of its own' : 'no process id'}, is drawn and stored nowhere, beside the line for its end, which is`, async () => {
    const convo = open('forged-end');
    const calls = [agentCall('Explore'), agentCall('Plan')];
    const since = await working(convo, calls, { more: [{ match: { agent: 'wren', promptIncludes: 'end here' }, crash: 1, crashTail: JSON.stringify(line) }] });
    const names = runningNames(convo);
    const { processId } = entryOf(convo);
    say(convo, 'end here');
    await until(() => forgedLines(convo, since).length >= 1 && drawn(convo, since).length >= 1, 'both lines reached the page');
    await handled();
    assert.deepStrictEqual(drawn(convo, since), [['show-delegate-stopped', ended(names, 'exit code 1')]]);
    assert.deepStrictEqual(storedLines(convo), [ended(names, 'exit code 1')]);
    assert.deepStrictEqual(forgedLines(convo, since), [{ ...line, _agent: 'wren', _conversationId: convo, _processId: processId }], 'the printed one is stamped with its process');
  });
}

// ---------------------------------------------------------------------------
// The error and the name, as the line words them
// ---------------------------------------------------------------------------

test('no error text', async () => {
  const convo = open('fail-noerror');
  const calls = [agentCall('ash'), agentCall('Explore')];
  const since = await working(convo, calls, { card: true, extra: { fails: { [calls[0].id]: null } } });
  finishHelper(calls[0]);
  const [line] = await lines(convo, since, 1, 'one line');
  assert.strictEqual(line.content, 'Ash stopped before finishing\nClaude Code reported an error for Ash. Anything Ash changed before stopping is still in your workspace.');
  finishHelper(calls[1]);
});

const LONG = `It went wrong: ${'and then again, '.repeat(400)}at last.`;
for (const [what, error, shown] of [
  ['a string, on one line and never cut', `  ${LONG}\n\n\tTwice  `, `${LONG} Twice`],
  ['an object\'s message', { message: 'the request was\n refused', code: 7 }, 'the request was refused'],
  ['an object with no message', { code: 7 }, ''],
]) {
  test(`the final line's error is said: ${what}`, async () => {
    const convo = open('fail-error');
    const calls = [agentCall('Explore'), agentCall('Plan')];
    const since = await working(convo, calls, { extra: { fails: { [calls[0].id]: error } } });
    finishHelper(calls[0]);
    const [line] = await lines(convo, since, 1, 'one line');
    assert.strictEqual(line.content, failed('Search helper', shown));
    finishHelper(calls[1]);
  });
}

for (const [what, patch, shown] of [
  ['a string', { status: 'failed', error: 'ran out of turns' }, 'ran out of turns'],
  ['an object\'s message', { status: 'failed', error: { message: 'ran out of time' } }, 'ran out of time'],
]) {
  test(`a final line that patches the task has its error said: ${what}`, async () => {
    const convo = open('fail-patch');
    const calls = [agentCall('Explore'), agentCall('Plan')];
    const { status, ...updated } = fx.taskUpdated(`task_${calls[0].id}`);
    const since = await working(convo, calls, { extra: { then: [{ untilFile: file(`patch-${calls[0].id}`), lines: [{ ...updated, patch }] }] } });
    release(`patch-${calls[0].id}`);
    const [line] = await lines(convo, since, 1, 'one line');
    assert.strictEqual(line.content, failed('Search helper', shown));
    finishHelper(calls[1]);
  });
}

// A repeated label takes its number, and a teammate is named as the team
// lists it, not by its agent name. The helpers start in the order their calls
// are answered, so each is named by where its row stands.
test('each kind of helper is named as its row shows it', async () => {
  const convo = open('fail-names');
  const calls = [agentCall('example-research-lead'), agentCall('general-purpose'), agentCall('general-purpose'), agentCall('Explore')];
  const since = await working(convo, calls, { card: true, extra: { fails: Object.fromEntries(calls.map((c) => [c.id, 'stuck'])) } });
  const general = helpers.helperRows(convo).filter((r) => r.agent === 'general-purpose').map((r) => r.toolUseId);
  const names = new Map([[calls[0].id, 'Rowan'], [general[0], 'Helper'], [general[1], 'Helper 2'], [calls[3].id, 'Search helper']]);
  for (const [i, c] of calls.entries()) {
    finishHelper(c);
    const sent = await lines(convo, since, i + 1, names.get(c.id));
    assert.strictEqual(sent[i].content, failed(names.get(c.id), 'stuck'));
  }
});

test('store fails, line still sent', async () => {
  const convo = open('fail-store');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const since = await working(convo, calls, { extra: { fails: { [calls[0].id]: 'went quiet' } } });
  // Wren waits, so nothing else is stored until the file can be written again.
  const kept = path.join(h.workspaceDir, '.rundock', 'transcripts', `${convo}.json`);
  const before = fs.readFileSync(kept);
  fs.rmSync(kept);
  fs.mkdirSync(kept);
  const warned = [];
  const { warn } = console;
  console.warn = (...args) => { warned.push(args.join(' ')); };
  try {
    finishHelper(calls[0]);
    await h.waitUntil(() => sentLines(convo, since).length >= 1, { timeout: 10000 });
  } finally {
    console.warn = warn;
    fs.rmdirSync(kept);
    fs.writeFileSync(kept, before);
  }
  assert.deepStrictEqual(sentLines(convo, since).map((m) => m.content), [failed('Search helper', 'went quiet')]);
  const [note] = warned.filter((w) => w.includes(convo));
  assert.ok(note && !note.includes('went quiet'), `the log says it could not be stored, without its words: ${JSON.stringify(warned)}`);
  finishHelper(calls[1]);
});
