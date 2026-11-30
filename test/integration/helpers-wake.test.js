'use strict';
// A REQUEST WAITS FOR EVERY REPORT, THROUGH THE SERVER AND A LEAD'S PROCESS.
//
// A background helper's report is never read in the turn that is open when it
// arrives: the lead answers it in a turn of its own, a wake. The stub queues
// reports and answers them as Claude Code does (stub-claude, QUEUED REPORTS),
// and these read, in order, the lines the page is sent.
//
// The switch is a module attribute, turned on here after boot, and the
// workspace's hook settings are written again so every agent started
// afterwards puts its Agent calls to the hook.
//
// The team: Wren leads; Ash reports to Wren.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/harness.js');
const { agentFile } = require('../helpers/workspace.js');
const fx = require('../fixtures/stream-json.js');
const { declaredScenario } = require('../helpers/declared-lead.js');
const helpers = require('../../lib/delegation/helpers.js');

let client;
before(async () => {
  await h.boot({
    agents: {
      wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 1 }),
      ash: agentFile({ name: 'ash', displayName: 'Ash', order: 2, reportsTo: 'wren' }),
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
const call = (background = true) => {
  const n = ++seq;
  return { id: `toolu_wake_${n}`, input: { subagent_type: 'Explore', description: `Part ${n}`, prompt: `Brief number ${n}.`, ...(background ? { run_in_background: true } : {}) } };
};
const say = (convo, text) => {
  const since = client.messages.length;
  client.send({ type: 'chat', conversationId: convo, agent: 'wren', content: text });
  return since;
};
const file = (name) => path.join(h.workspaceDir, `wake-${name}`);
const release = (name) => fs.writeFileSync(file(name), '');
// The rule for one message of Wren's that starts these helpers, and the turns
// its reports are answered in.
function rule(text, calls, wakes, extra = {}) {
  return {
    match: { agent: 'wren', promptIncludes: text }, helpers: true, wakes,
    turn: [{ text: 'Started.' }, ...calls.map((c) => ({ agentTool: c.input, id: c.id }))],
    ...extra,
  };
}
const finishOn = (...calls) => ({ running: true, finishOn: Object.fromEntries(calls.map((c) => [c.id, file(`finish-${c.id}`)])) });
const of = (convo, since, want) => client.messages.slice(since).filter((m) => m._conversationId === convo && want(m));
// What the page is told of the lead's turns, in order: each turn's beginning
// (a wake's line from Rundock, then Claude Code's own), its first words, its
// result and the request's end. With no helper running, Rundock's line comes
// straight after the result before it.
const LIFE = ['init', 'done', 'helpers_wake', 'cancelled'];
const seen = (convo, since = 0) => of(convo, since, (m) => m.type === 'result' || (m.type === 'system' && LIFE.includes(m.subtype))
  || (m.type === 'stream_event' && m.event.type === 'content_block_start' && m.event.content_block.type === 'text'))
  .map((m) => (m.type === 'result' ? `result ${m.result}` : m.type === 'stream_event' ? 'words' : m.subtype));
const dones = (convo, since = 0) => seen(convo, since).filter((s) => s === 'done').length;
const entryOf = (convo) => h.internal.chatProcesses.get(convo);
const parked = (convo) => [entryOf(convo).idle, entryOf(convo).resultSent];
const stored = (convo) => (h.internal.loadTranscript(convo) || []).filter((t) => t.agent === 'wren' && !t.type).map((t) => t.text);
async function until(check, label) {
  assert.ok(await h.waitUntil(check, { timeout: 20000 }), label);
}
const rowState = (convo, c) => {
  const changes = of(convo, 0, (m) => m.type === 'helpers_changed');
  const row = changes.length ? changes[changes.length - 1].helpers.find((r) => r.toolUseId === c.id) : null;
  return row ? row.state : null;
};
const ended = (convo, c, state = 'completed') => until(() => rowState(convo, c) === state, `${c.id} is ${state}`);
// The request's end, and what the page was told up to it.
async function over(convo, since) {
  await until(() => dones(convo, since) > 0, `the request ended: ${seen(convo, since).join(', ')}`);
  return seen(convo, since);
}
// A whole request, from its message to its one end: the page's lines, and the
// entry parked once.
async function request(convo, text) {
  const since = say(convo, text);
  const lines = await over(convo, since);
  assert.deepStrictEqual(parked(convo), [true, true], 'the lead is idle once it has ended');
  return lines;
}
const OPENED = ['init', 'words', 'result Started.'];
const woke = (text) => ['helpers_wake', 'init', 'words', `result ${text}`];

// ---------------------------------------------------------------------------
// A turn is owed for each background helper's report
// ---------------------------------------------------------------------------

test('one background helper that ends inside the opening turn', async () => {
  const convo = open('one');
  h.writeScenario([rule('one explorer', [call()], [{ turn: [{ text: 'It is back.' }] }])]);
  assert.deepStrictEqual(await request(convo, 'one explorer'), [...OPENED, ...woke('It is back.'), 'done']);
  assert.deepStrictEqual(stored(convo).map((s) => s.split('\n').pop()), ['Started.', 'It is back.']);
});

test('two that end together, answered in one turn', async () => {
  const convo = open('together');
  h.writeScenario([rule('two explorers', [call(), call()], [{ answers: 2, turn: [{ text: 'Both are back.' }] }])]);
  assert.deepStrictEqual(await request(convo, 'two explorers'), [...OPENED, ...woke('Both are back.'), 'done'], 'the first report\'s empty result is not shown');
  assert.deepStrictEqual(stored(convo).map((s) => s.split('\n').pop()), ['Started.', 'Both are back.'], 'nor stored');
});

test('one that ends inside the wake for another', async () => {
  const convo = open('inside');
  const first = call();
  const second = call();
  h.writeScenario([rule('one after the other', [first, second], [
    { turn: [{ text: 'One is back.' }, { holdUntil: file('inside') }] },
    { turn: [{ text: 'The other is too.' }] },
  ], { finishOn: finishOn(second).finishOn })]);
  const since = say(convo, 'one after the other');
  await until(() => seen(convo, since).includes('helpers_wake') && seen(convo, since).filter((s) => s === 'words').length === 2, 'the first wake is under way');
  release(`finish-${second.id}`);
  await ended(convo, second);
  release('inside');
  assert.deepStrictEqual(await over(convo, since), [...OPENED, ...woke('One is back.'), ...woke('The other is too.'), 'done']);
  assert.deepStrictEqual(parked(convo), [true, true]);
});

test('one stopped by the person', async () => {
  const convo = open('stopped');
  const c = call();
  h.writeScenario([rule('one to stop', [c], [{ turn: [{ text: 'You stopped it.' }] }], { running: true, reply: [{ text: 'Working.' }, { holdUntil: file('stopped') }] })]);
  const since = say(convo, 'one to stop');
  await until(() => seen(convo, since).filter((s) => s === 'words').length === 2, 'the lead is replying');
  client.send({ type: 'stop_helper', conversationId: convo, toolUseId: c.id });
  await ended(convo, c, 'killed');
  release('stopped');
  assert.deepStrictEqual(await over(convo, since), ['init', 'words', 'words', 'result Working.', ...woke('You stopped it.'), 'done']);
});

test('one that failed', async () => {
  const convo = open('failed');
  const c = call();
  h.writeScenario([rule('one that fails', [c], [{ turn: [{ text: 'It failed.' }] }], { endAs: { [c.id]: 'failed' } })]);
  assert.deepStrictEqual(await request(convo, 'one that fails'), [...OPENED, ...woke('It failed.'), 'done']);
  assert.strictEqual(rowState(convo, c), 'failed');
});

// By design this passes before a turn could be owed too: a foreground helper's
// report is its call's result, so none is. Its sibling, "a mix of the two",
// shares its setup and fails there.
test('two foreground helpers', async () => {
  const convo = open('foreground');
  h.writeScenario([rule('two in the foreground', [call(false), call(false)], [])]);
  assert.deepStrictEqual(await request(convo, 'two in the foreground'), [...OPENED, 'done']);
});

test('a mix of the two', async () => {
  const convo = open('mix');
  h.writeScenario([rule('one of each', [call(false), call()], [{ turn: [{ text: 'The last is back.' }] }])]);
  assert.deepStrictEqual(await request(convo, 'one of each'), [...OPENED, ...woke('The last is back.'), 'done']);
});

// ---------------------------------------------------------------------------
// The person's message is ended by the result that answers it
// ---------------------------------------------------------------------------

// A Claude Code that names the messages each of its results answered.
const NAMES = { namesMessages: true };
const ANSWERED = ['helpers_wake', 'init', 'words', 'result Here it is.'];
const answer = (text, ...more) => ({ match: { agent: 'wren', promptIncludes: text }, turn: [{ text: 'Here it is.' }, ...more] });
const spoken = (convo, since, n) => until(() => seen(convo, since).filter((s) => s === 'words').length === n, `${n} turns have begun`);
// Sent, and written to the lead.
async function write(convo, text) {
  say(convo, text);
  await until(() => entryOf(convo).lastUserMessage === text, 'the message reached the lead');
}
const working = (convo, when) => assert.deepStrictEqual(parked(convo), [false, false], `${when}: not idle`);
// The id each message was written with, and the ids each result named.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function idsOf(...texts) {
  return texts.map((text) => {
    const { uuid } = JSON.parse(h.readPrompts().find((p) => p.prompt.includes(text)).line);
    assert.match(String(uuid), UUID, `"${text}" was written with an id`);
    return uuid;
  });
}
const named = (convo, since) => of(convo, since, (m) => m.type === 'result').map((m) => m.user_message_uuids);

test('each message the person sends carries an id of its own, the first and a follow-up', async () => {
  const convo = open('ids');
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: 'a first message' }, turn: [{ text: 'Hello.' }] }, answer('a follow-up message'),
  ], NAMES);
  const since = say(convo, 'a first message');
  await over(convo, since);
  say(convo, 'a follow-up message');
  await until(() => dones(convo, since) === 2, 'both were answered');
  const ids = idsOf('a first message', 'a follow-up message');
  assert.notStrictEqual(ids[0], ids[1]);
  assert.deepStrictEqual(named(convo, since), [[ids[0]], [ids[1]]], 'and each was answered by name');
  assert.deepStrictEqual(seen(convo, since), ['init', 'words', 'result Hello.', 'done', 'words', 'result Here it is.', 'done'], 'with a done of its own, as ever');
});

test('a message sent as the last helper ends', async () => {
  const convo = open('gap');
  const c = call();
  h.writeScenario([
    rule('one to write after', [c], [{ untilFile: file('gap'), untilQueued: 1, turn: [{ text: 'It is back.' }] }], finishOn(c)),
    answer('written in the gap', { holdUntil: file('gap-answer') }),
  ], NAMES);
  const since = say(convo, 'one to write after');
  await until(() => seen(convo, since).includes('result Started.'), 'the opening turn is over');
  release(`finish-${c.id}`);
  await ended(convo, c);
  await write(convo, 'written in the gap');
  working(convo, 'once it is written');
  release('gap');
  await spoken(convo, since, 3);
  working(convo, 'after the wake\'s result');
  release('gap-answer');
  assert.deepStrictEqual(await over(convo, since), [...OPENED, ...woke('It is back.'), ...ANSWERED, 'done']);
  assert.deepStrictEqual(parked(convo), [true, true]);
  const [first, second] = idsOf('one to write after', 'written in the gap');
  assert.deepStrictEqual(named(convo, since), [[first], undefined, [second]]);
});

test('a message sent during a wake\'s turn and answered by a turn of its own', async () => {
  const convo = open('during');
  h.writeScenario([
    rule('one to write during', [call()], [{ turn: [{ text: 'It is back.' }, { untilQueued: 1 }] }]),
    answer('written in the wake', { holdUntil: file('during-answer') }),
  ], NAMES);
  const since = say(convo, 'one to write during');
  await spoken(convo, since, 2);
  await write(convo, 'written in the wake');
  await spoken(convo, since, 3);
  working(convo, 'after the wake\'s result');
  release('during-answer');
  assert.deepStrictEqual(await over(convo, since), [...OPENED, ...woke('It is back.'), ...ANSWERED, 'done']);
  assert.deepStrictEqual(parked(convo), [true, true]);
});

// The wake's turn uses a tool, and takes the message in once it has answered.
const usesATool = (name) => [{ text: 'It is back.' }, { tool: { name: 'Read', input: { file_path: 'notes.md' } } }, { raw: fx.messageDelta('tool_use') }, { raw: fx.messageStop() },
  { raw: fx.toolResult(1, 'Found it.') }, { fold: 1 }, { text: 'Here it is.' }, { holdUntil: file(name) }];

test('a message answered inside a wake\'s turn', async () => {
  const convo = open('folded');
  h.writeScenario([rule('one to write into', [call()], [{ turn: usesATool('folded') }])], NAMES);
  const since = say(convo, 'one to write into');
  await spoken(convo, since, 2);
  await write(convo, 'written into the wake');
  working(convo, 'once it is written');
  await spoken(convo, since, 3);
  working(convo, 'while it is answered');
  release('folded');
  assert.deepStrictEqual(await over(convo, since), [...OPENED, 'helpers_wake', 'init', 'words', 'words', 'result It is back.\nHere it is.', 'done']);
  assert.deepStrictEqual(parked(convo), [true, true]);
  const [first, second] = idsOf('one to write into', 'written into the wake');
  assert.deepStrictEqual(named(convo, since), [[first], [second]], 'the wake\'s result names it');
});

test('the lines Claude Code writes about a message reach no page and no record', async () => {
  const convo = open('lifecycle');
  h.writeScenario([rule('one to follow', [call()], [{ turn: usesATool('lifecycle') }])], NAMES);
  const since = say(convo, 'one to follow');
  await spoken(convo, since, 2);
  let written = '';
  entryOf(convo).process.stdout.on('data', (d) => { written += d; });
  await write(convo, 'followed into the wake');
  await spoken(convo, since, 3);
  release('lifecycle');
  await over(convo, since);
  const [, id] = idsOf('one to follow', 'followed into the wake');
  const lines = written.split('\n').filter((l) => l.includes('"command_lifecycle"')).map((l) => JSON.parse(l));
  assert.deepStrictEqual(lines.map((l) => [l.state, l.command_uuid]), [['queued', id], ['started', id], ['completed', id]], 'they were written');
  assert.deepStrictEqual(client.messages.slice(since).filter((m) => JSON.stringify(m).includes('command_lifecycle')), [], 'the page was sent none');
  assert.ok(!JSON.stringify(h.internal.loadTranscript(convo)).includes('command_lifecycle'), 'and none is stored');
});

test('a line about a message that a lead leaves as it closes reaches no page', async () => {
  const convo = open('lifecycle-left');
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'one that closes' }, crash: 0, crashTail: JSON.stringify(fx.commandLifecycle('an-id', 'completed')) }]);
  const since = say(convo, 'one that closes');
  await over(convo, since);
  assert.deepStrictEqual(client.messages.slice(since).filter((m) => JSON.stringify(m).includes('command_lifecycle')), []);
});

test('a line about a message that a teammate leaves as it closes reaches no page', async () => {
  const convo = open('lifecycle-teammate');
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: 'one to hand over' }, turn: [{ text: 'Hello.' }] },
    { match: { agent: 'ash', promptIncludes: 'a brief left open' }, crash: 0, crashTail: JSON.stringify(fx.commandLifecycle('an-id', 'completed')) },
  ]);
  const since = say(convo, 'one to hand over');
  await over(convo, since);
  client.send({ type: 'delegate', conversationId: convo, targetAgent: 'ash', context: 'a brief left open' });
  await client.waitFor((m) => m.type === 'system' && m.subtype === 'done' && m._conversationId === convo && m._agent === 'ash', { since, timeout: 20000, label: 'its close' });
  assert.deepStrictEqual(client.messages.slice(since).filter((m) => JSON.stringify(m).includes('command_lifecycle')), []);
});

test('a message sent in the opening turn before any helper starts', async () => {
  const convo = open('opening');
  const c = call();
  h.writeScenario([
    { ...rule('one to write before', [], [{ turn: [{ text: 'It is back.' }] }]), turn: [{ text: 'Started.' }, { untilQueued: 1 }, { agentTool: c.input, id: c.id }] },
    answer('written before it', { holdUntil: file('opening-answer') }),
  ], NAMES);
  const since = say(convo, 'one to write before');
  await spoken(convo, since, 1);
  assert.deepStrictEqual(helpers.helperRows(convo), [], 'no helper has started, and none does until the message is read');
  await write(convo, 'written before it');
  await spoken(convo, since, 3);
  working(convo, 'after the wake\'s result');
  release('opening-answer');
  assert.deepStrictEqual(await over(convo, since), [...OPENED, ...woke('It is back.'), ...ANSWERED, 'done']);
  assert.deepStrictEqual(parked(convo), [true, true]);
  const [first, second] = idsOf('one to write before', 'written before it');
  assert.deepStrictEqual(named(convo, since), [[first], undefined, [second]]);
});

test('two messages sent before either is answered and answered by one result', async () => {
  const convo = open('two');
  h.writeScenario([
    rule('one to write two after', [call()], [{ turn: [{ text: 'It is back.' }, { untilQueued: 2 }] }]),
    { ...answer('the first of two'), together: true },
  ], NAMES);
  const since = say(convo, 'one to write two after');
  await spoken(convo, since, 2);
  await write(convo, 'the first of two');
  await write(convo, 'the second of two');
  assert.deepStrictEqual(await over(convo, since), [...OPENED, ...woke('It is back.'), ...ANSWERED, 'done']);
  assert.deepStrictEqual(parked(convo), [true, true]);
  const [first, ...two] = idsOf('one to write two after', 'the first of two', 'the second of two');
  assert.deepStrictEqual(named(convo, since), [[first], undefined, two]);
});

test('a message to a stub whose results name no message', async () => {
  const convo = open('nameless');
  h.writeScenario([
    rule('one that names none', [call()], [{ untilQueued: 1, turn: [{ text: 'It is back.' }] }]),
    answer('written and not named', { holdUntil: file('nameless-answer') }),
  ]);
  const since = say(convo, 'one that names none');
  await until(() => seen(convo, since).includes('result Started.'), 'the opening turn is over');
  await write(convo, 'written and not named');
  await spoken(convo, since, 3);
  working(convo, 'after the wake\'s result');
  release('nameless-answer');
  assert.deepStrictEqual(await over(convo, since), [...OPENED, ...woke('It is back.'), ...ANSWERED, 'done']);
  assert.deepStrictEqual(parked(convo), [true, true]);
  assert.deepStrictEqual(named(convo, since), [undefined, undefined, undefined]);
});

test('a message whose turn the person\'s Stop on the reply ended, its result naming no message', async () => {
  const convo = open('reply-stopped');
  const c = call();
  h.writeScenario([
    rule('one to run on', [c], [{ turn: [{ text: 'It is back.' }] }], finishOn(c)),
    { match: { agent: 'wren', promptIncludes: 'written and stopped' }, turn: [{ text: 'Well,' }, { holdUntil: file('reply-stopped-never') }, { text: 'never said.' }] },
  ], declaredScenario(NAMES));
  const since = say(convo, 'one to run on');
  await until(() => seen(convo, since).includes('result Started.'), 'the opening turn is over');
  await write(convo, 'written and stopped');
  await spoken(convo, since, 2);
  client.send({ type: 'cancel', conversationId: convo });
  await until(() => seen(convo, since).includes('result '), 'the reply was stopped');
  working(convo, 'while the helper runs on');
  release(`finish-${c.id}`);
  assert.deepStrictEqual(await over(convo, since), [...OPENED, 'words', 'cancelled', 'result ', ...woke('It is back.'), 'done']);
  assert.deepStrictEqual(parked(convo), [true, true]);
  const [first] = idsOf('one to run on', 'written and stopped');
  assert.deepStrictEqual(named(convo, since), [[first], undefined, undefined], 'no result named it');
});

test('a cancel while a message sent in the gap is answered ends the lead', async () => {
  const convo = open('gap-cancel');
  h.writeScenario([
    rule('one to cancel after', [call()], [{ untilQueued: 1, turn: [{ text: 'It is back.' }] }]),
    answer('written then cancelled', { holdUntil: file('gap-cancel-never') }),
  ], NAMES);
  const since = say(convo, 'one to cancel after');
  await until(() => seen(convo, since).includes('result Started.'), 'the opening turn is over');
  await write(convo, 'written then cancelled');
  await spoken(convo, since, 3);
  const { pid } = entryOf(convo).process;
  client.send({ type: 'cancel', conversationId: convo });
  assert.deepStrictEqual(await over(convo, since), [...OPENED, ...woke('It is back.'), ...ANSWERED.slice(0, 3), 'cancelled', 'done']);
  assert.ok(await h.waitForPidExit(pid, 10000), 'its process is gone');
});

// ---------------------------------------------------------------------------
// While a turn is owed, the lead counts as working
// ---------------------------------------------------------------------------

const tomorrow = () => Date.now() + 24 * 60 * 60 * 1000;
async function activeRowOf(convo) {
  const other = await h.connect();
  try {
    const { msg } = await other.waitFor((m) => m.type === 'active_processes', { label: 'active_processes' });
    return msg.processes.find((p) => p.conversationId === convo);
  } finally {
    other.close();
  }
}

// Everything the server sent this window before it read this has arrived.
async function handled() {
  const since = client.messages.length;
  client.send({ type: 'get_conversations' });
  await client.waitFor((m) => m.type === 'conversations', { since, timeout: 10000, label: 'the conversation list' });
}

test('while a turn is owed the lead is neither idle, listed as idle nor reaped, and the page is told once, at the held result', async () => {
  const convo = open('owed');
  h.writeScenario([rule('owed a while', [call()], [{ untilFile: file('owed'), turn: [{ text: 'It is back.' }, { holdUntil: file('owed-end') }] }])]);
  const since = say(convo, 'owed a while');
  await until(() => seen(convo, since).includes('result Started.'), 'the opening turn is over');
  const entry = entryOf(convo);
  const working = async (when) => {
    assert.deepStrictEqual(parked(convo), [false, false], `${when}: not idle`);
    const row = await activeRowOf(convo);
    assert.deepStrictEqual([row.idle, row.replying], [false, true], `${when}: not listed as idle`);
    h.internal.reapIdleAgents(tomorrow());
    assert.strictEqual(entryOf(convo), entry, `${when}: not reaped`);
  };
  await handled();
  assert.deepStrictEqual(seen(convo, since), [...OPENED, 'helpers_wake'], 'the page is told at once, and nothing more until it comes');
  const lines = of(convo, since, () => true);
  assert.strictEqual(lines[lines.findIndex((m) => m.type === 'result') + 1].subtype, 'helpers_wake', 'straight after the result');
  await working('before its wake');
  release('owed');
  await until(() => seen(convo, since).filter((s) => s === 'words').length === 2, 'its wake is under way');
  await working('in its wake');
  release('owed-end');
  assert.deepStrictEqual(await over(convo, since), [...OPENED, ...woke('It is back.'), 'done'], 'told once, and not again at its first line');
  h.internal.reapIdleAgents(tomorrow());
  assert.strictEqual(entryOf(convo), undefined, 'reaped once the request is over');
});

test('a cancel while a turn is owed ends the lead', async () => {
  const convo = open('cancel');
  h.writeScenario([rule('owed and cancelled', [call()], [{ untilFile: file('cancel-never'), turn: [{ text: 'It is back.' }] }])]);
  const since = say(convo, 'owed and cancelled');
  await until(() => seen(convo, since).includes('result Started.'), 'the opening turn is over');
  const { pid } = entryOf(convo).process;
  client.send({ type: 'cancel', conversationId: convo });
  assert.deepStrictEqual(await over(convo, since), [...OPENED, 'helpers_wake', 'cancelled', 'done']);
  assert.ok(await h.waitForPidExit(pid, 10000), 'its process is gone');
});

// The old process is killed, so its late line is written as it would have come.
test('Stop all drops what is owed', async () => {
  const convo = open('stop-all');
  const c = call();
  h.writeScenario([
    rule('owed and stopped', [c], [{ untilFile: file('stop-all-never'), turn: [{ text: 'It is back.' }] }]),
    { match: { agent: 'wren', promptIncludes: 'a fresh start' }, turn: [{ text: 'Fresh.' }] },
  ]);
  const since = say(convo, 'owed and stopped');
  await until(() => seen(convo, since).includes('result Started.'), 'the opening turn is over');
  const { process: lead } = entryOf(convo);
  client.send({ type: 'cancel', conversationId: convo, all: true });
  assert.deepStrictEqual(await over(convo, since), [...OPENED, 'helpers_wake', 'cancelled', 'done'], 'it is over at once');
  lead.stdout.emit('data', Buffer.from(`${JSON.stringify(fx.result({ text: 'It is back.', extra: fx.wakeFields(`run_${c.id}`) }))}\n`));
  assert.ok(await h.waitForPidExit(lead.pid, 10000), 'its process is gone');
  const again = say(convo, 'a fresh start');
  await until(() => seen(convo, again).includes('result Fresh.'), 'the next message is answered');
  assert.deepStrictEqual(parked(convo), [true, true], 'and nothing is owed in its request');
  await over(convo, again);
  assert.deepStrictEqual(seen(convo, since), [...OPENED, 'helpers_wake', 'cancelled', 'done', 'init', 'words', 'result Fresh.', 'done'], 'the late result changed nothing');
});

test('a cancel during a wake, with no helper running, ends the lead', async () => {
  const convo = open('cancel-wake');
  h.writeScenario([rule('woken and cancelled', [call()], [{ turn: [{ text: 'It is back.' }, { holdUntil: file('cancel-wake-never') }] }])]);
  const since = say(convo, 'woken and cancelled');
  await until(() => seen(convo, since).filter((s) => s === 'words').length === 2, 'its wake is under way');
  const { pid } = entryOf(convo).process;
  client.send({ type: 'cancel', conversationId: convo });
  assert.deepStrictEqual(await over(convo, since), [...OPENED, 'helpers_wake', 'init', 'words', 'cancelled', 'done']);
  assert.ok(await h.waitForPidExit(pid, 10000), 'its process is gone');
});

test('a lone teammate call in a wake\'s turn is the handoff it always was', async () => {
  const convo = open('handoff');
  h.writeScenario([
    rule('a wake that hands over', [call()], [{ turn: [{ text: 'Over to Ash.' }, { agentTool: { subagent_type: 'ash', description: 'Draft it', prompt: 'ash brief in a wake' } }] }]),
    { match: { agent: 'ash', promptIncludes: 'ash brief in a wake' }, turn: [{ text: 'I have it.' }] },
  ]);
  const since = say(convo, 'a wake that hands over');
  await client.waitFor((m) => m._conversationId === convo && m.type === 'system' && m.subtype === 'agent_switch', { since, timeout: 20000, label: 'the handoff' });
  assert.deepStrictEqual(seen(convo, since).slice(0, 4), [...OPENED, 'helpers_wake'], 'in the wake, which came before the request ended');
  await until(() => of(convo, since, (m) => m.type === 'result' && m._agent === 'ash').length === 1, 'Ash replied');
  assert.deepStrictEqual(entryOf(convo).agentId, 'ash');
});
