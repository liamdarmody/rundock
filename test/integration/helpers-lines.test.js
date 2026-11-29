'use strict';
// WHAT THE PERSON IS TOLD WHEN HELPERS DON'T END WELL, THROUGH THE SERVER AND
// A CLAUDE CODE LEAD'S PROCESS.
//
// A helper that fails gets one line in the conversation, naming it and the
// error its runtime reported. Each line is read where a person would: in the
// stored transcript, and among what the page was sent.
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
const { stripToolSummaryPrefix } = require('../../lib/store/transcripts.js');

const SHIPPED = { on: helpers.HELPERS_ENABLED };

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
