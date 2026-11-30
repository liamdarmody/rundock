'use strict';
// A REQUEST STAYS OPEN UNTIL THE LEAD HAS HAD ITS TURN FOR EVERY REPORT.
//
// Claude Code never reads a background helper's report in a turn that is open
// when it arrives: it queues it and answers it in a further turn of the
// lead's, a wake, whose result names the helper's run. So the lead owes a turn
// for each, and while it does its results end turns, not the request. These
// drive the engine over a fake process, with no server: what it sends the
// page, what it stores, and what it leaves on the lead's entry.
//
// Wren leads, and Ash reports to Wren. Each helper is a call `a`, `b` or `c`, its run `run_<call>`.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..', '..');
const engineLib = require(path.join(ROOT, 'lib', 'delegation', 'engine.js'));
const helpers = require(path.join(ROOT, 'lib', 'delegation', 'helpers.js'));
const config = require(path.join(ROOT, 'lib', 'config.js'));
const transcripts = require(path.join(ROOT, 'lib', 'store', 'transcripts.js'));
const { handleCancel } = require(path.join(ROOT, 'lib', 'protocol', 'handlers', 'process-control.js'));
const page = require(path.join(ROOT, 'public', 'conversation-state.js'));
const fx = require('../fixtures/stream-json.js');
const { makeWorkspace, agentFile, cleanup } = require('../helpers/workspace.js');
const { VERSION, declareLead } = require('../helpers/declared-lead.js');

// The wait as the module ships it, read before any test here patches it.
const SHIPPED = helpers.WAKE_WAIT_MS;
const WAIT = 30000;

const wasOpen = config.getWorkspace();
before(() => {
  config.setWorkspace(makeWorkspace({
    agents: {
      wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 1 }),
      ash: agentFile({ name: 'ash', displayName: 'Ash', order: 2, reportsTo: 'wren' }),
    },
  }));
  helpers.HELPERS_ENABLED = true;
});
after(() => {
  helpers.HELPERS_ENABLED = false;
  config.setWorkspace(wasOpen);
  cleanup();
});

function fakeProcess() {
  const p = new EventEmitter();
  p.stdout = new EventEmitter();
  p.stderr = new EventEmitter();
  p.said = [];
  p.stdin = { writable: true, write(line) { p.said.push(JSON.parse(line)); }, end() {} };
  p.pid = 4242;
  p.kill = () => {};
  return p;
}

let n = 0;
// A lead wired as its spawn wires it, and what reached the page and the store.
// Its onResult stores the turn's words and parks the entry, as the chat's does.
function wiredLead(t, { mocked = true } = {}) {
  if (mocked) t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const convo = String(1765000000000 + (++n));
  const sent = [];
  const deps = {};
  for (const name of engineLib.DEP_NAMES) deps[name] = () => {};
  deps.processes = new Map();
  deps.safeSend = (raw) => sent.push(JSON.parse(raw));
  deps.discoverAgents = () => [];
  const engine = engineLib.createDelegationEngine(deps);
  const lead = {
    convo, sent, engine, entry: {
      agentId: 'wren', processId: `p-${convo}`, runtime: 'claude', idle: false,
      buffer: '', responseText: '', toolCalls: [], exited: false, pendingAgentTools: null, deliveredTurns: [],
    },
  };
  deps.processes.set(convo, lead.entry);
  lead.start = () => {
    lead.entry.process = fakeProcess();
    const wire = () => engine.wireProcessHandlers(lead.entry, convo, null, {
      onResult: (e) => {
        if (e.responseText) {
          transcripts.loadTranscript(convo).push({ role: 'agent', agent: 'wren', text: e.responseText, steps: e.toolCalls.length });
        }
        e.responseText = '';
        e.idle = true;
        e.idleSince = 1;
      },
    });
    wire();
  };
  lead.start();
  t.after(() => {
    lead.entry.process.emit('close', 0);
    helpers.WAKE_WAIT_MS = SHIPPED;
  });
  lead.emit = (...lines) => { for (const l of lines.flat()) lead.entry.process.stdout.emit('data', Buffer.from(`${JSON.stringify(l)}\n`)); };
  lead.seen = () => sent.map((m) => {
    if (m.type === 'result') return `result ${m.result}`;
    return m.type === 'system' && ['init', 'done', 'helpers_wake'].includes(m.subtype) ? m.subtype : null;
  }).filter(Boolean);
  lead.dones = () => lead.seen().filter((s) => s === 'done').length;
  lead.beats = () => sent.filter((m) => m.subtype === 'keepalive').length;
  lead.stored = () => transcripts.loadTranscript(convo).filter((e) => e.agent === 'wren' && !e.type).map((e) => e.text);
  lead.parked = () => [lead.entry.idle, lead.entry.resultSent];
  return lead;
}

const started = (id, as = { background: true, runId: `run_${id}` }) => fx.taskStarted({ taskId: `task_${id}`, toolUseId: id, description: 'Look around', subagentType: 'Explore', ...as });
const foreground = (id) => started(id, { background: false, runId: `run_${id}` });
const ended = (id, status = 'completed') => [fx.taskPatched(`task_${id}`, { status }), fx.taskNotification({ taskId: `task_${id}`, toolUseId: id, status: status === 'killed' ? 'stopped' : status, summary: 'Found it.' })];
const words = (text) => [fx.contentBlockStartText(), fx.textDelta(text), fx.contentBlockStop(), fx.messageDelta(), fx.messageStop()];
const turn = (text) => [...words(text), fx.result({ text })];
const wakeResult = (id, text, ...names) => fx.result({ text, extra: { ...fx.wakeFields(`run_${id}`), ...fx.answeredFields(names) } });
const wake = (id, text) => [fx.init('s1'), ...words(text), wakeResult(id, text)];
const empty = (id, ...names) => fx.result({ text: '', extra: { ...fx.wakeFields(`run_${id}`, 0), ...fx.answeredFields(names) } });
// A message's own turn, ended by a result that names every message it answered.
const answer = (text, ...names) => [...words(text), fx.result({ text, extra: fx.answeredFields(names) })];

const INTERVAL = 25000;
const HELD = [false, false];
const OVER = [true, true];
const AFTER_HELD = ['result Started.', 'helpers_wake', 'init'];

test('no turn owed, the result ends the request', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'a turn is owed, so its result ends nothing');
  lead.emit(wake('a', 'It is back.'));
  assert.deepStrictEqual(lead.seen(), [...AFTER_HELD, 'result It is back.', 'done'], 'nothing is owed once its wake has answered');
  assert.deepStrictEqual(lead.parked(), OVER);
  lead.emit(turn('And another thing.'));
  assert.deepStrictEqual(lead.seen().slice(-2), ['result And another thing.', 'done'], 'and the next request is its own');
});

test('a result held for a turn that is owed is held as one held for a helper: the heartbeat, the entry, the held steps and the rows', (t) => {
  const lead = wiredLead(t);
  const acted = [];
  lead.emit(started('a'), ended('a'), turn('Started.'));
  assert.strictEqual(helpers.holdWhileHelping(lead.convo, () => acted.push('return')), true, 'a step is held');
  assert.deepStrictEqual(lead.parked(), HELD);
  assert.strictEqual(lead.entry.idleSince, null);
  assert.strictEqual(helpers.activeRow(lead.convo, { idle: true }, lead.entry).idle, false, 'the active row is not idle');
  t.mock.timers.tick(INTERVAL);
  assert.strictEqual(lead.beats(), 1, 'the heartbeat goes on');
  assert.strictEqual(helpers.helperRows(lead.convo).length, 1, 'its rows are kept');
  assert.strictEqual(helpers.replyStop(lead.convo, lead.entry), null, 'a cancel ends the lead, as with no helper running');
  const ash = { id: 't1', input: { subagent_type: 'ash', description: 'Draft it', prompt: 'Draft the note.' } };
  assert.strictEqual(helpers.placeMessage(lead.convo, lead.entry, [ash]).kind, 'handoff', 'and a lone teammate call is the handoff it is with no helper running');
  const { stopped } = helpers.stateOf(lead.convo);
  stopped.add('someone-the-person-stopped');
  lead.emit(words('It is'));
  assert.strictEqual(stopped.size, 1, 'the request\'s state is kept');
  lead.emit(wakeResult('a', 'It is'));
  assert.deepStrictEqual([acted, lead.dones(), stopped.size, helpers.helperRows(lead.convo).length], [['return'], 1, 0, 0], 'the held step acts and the state goes once the request ends');
  t.mock.timers.tick(INTERVAL * 3);
  assert.strictEqual(lead.beats(), 1, 'and the heartbeat stops');
});

test('a wake clears the turn it answers and every one owed before it, in the order the reports came', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), started('b'), started('c'), ended('b'), ended('a'), ended('c'), turn('Started.'));
  lead.emit(wake('a', 'Two are back.'));
  assert.deepStrictEqual(lead.parked(), HELD, 'c came last and is still owed');
  lead.emit(wake('c', 'All are back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER], 'and b, which came first, is not');
});

test('a wake for a run that no row has clears nothing', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'), wake('nobody', 'A shell is done.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  lead.emit(words('On time.'), fx.result({ text: 'On time.', extra: { origin: { kind: 'another-kind' } } }));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'nor does a turn begun some other way');
  lead.emit(wake('a', 'It is back.'));
  assert.strictEqual(lead.dones(), 1);
});

test('a helper moved to the background while it runs owes a turn', (t) => {
  const lead = wiredLead(t);
  lead.emit(foreground('a'), fx.taskPatched('task_a', { is_backgrounded: true }), ended('a'), turn('Started.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  lead.emit(wake('a', 'It is back.'));
  assert.strictEqual(lead.dones(), 1);
});

// By design this passes before a turn could be owed too. Its sibling, "a
// helper moved to the background while it runs owes a turn", shares its setup
// and fails there.
for (const [name, lines] of [
  ['a foreground helper', foreground('a')],
  ['a helper that named no run', started('a', { background: true })],
  ['a helper not said to be in the background', started('a', { runId: 'run_a' })],
]) {
  test(`${name} owes no turn: the result after its end ends the request`, (t) => {
    const lead = wiredLead(t);
    lead.emit(lines, ended('a'), turn('Started.'));
    assert.deepStrictEqual([lead.seen(), lead.parked()], [['result Started.', 'done'], OVER]);
  });
}

// A Claude Code that names no run and whose wakes carry no origin: the stream
// this suite's own stub has always written. By design this passes before a
// turn could be owed too. Its sibling, "a wake clears the turn it answers and
// every one owed before it, in the order the reports came", shares its setup
// and fails there.
test('a Claude Code that names no run is read as it always was, line for line', (t) => {
  const lead = wiredLead(t);
  const over = (id) => fx.taskNotification({ taskId: `task_${id}`, toolUseId: id, status: 'completed' });
  lead.emit(started('a', {}), started('b', {}), turn('Started.'));
  assert.deepStrictEqual(lead.parked(), HELD);
  lead.emit(over('a'), turn('One is back.'));
  assert.deepStrictEqual(lead.parked(), HELD);
  lead.emit(over('b'));
  assert.strictEqual(lead.dones(), 0, 'its wake is still to come');
  lead.emit(turn('Both are back.'));
  assert.deepStrictEqual(lead.seen(), ['result Started.', 'helpers_wake', 'result One is back.', 'helpers_wake', 'result Both are back.', 'done']);
  assert.deepStrictEqual(lead.parked(), OVER);
});

test('a wake with no origin ends the request as it always did, whatever is owed', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), started('b'), ended('a'), ended('b'), turn('Started.'));
  assert.deepStrictEqual(lead.parked(), HELD, 'two turns are owed');
  lead.emit(turn('Both are back.'));
  assert.deepStrictEqual([lead.seen(), lead.parked()], [['result Started.', 'helpers_wake', 'result Both are back.', 'done'], OVER]);
});

test('a result that answers nothing reaches no page and no record, and changes no reply\'s steps or time', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), started('b'), ended('a'), ended('b'), turn('Started.'));
  lead.emit(fx.init('s1'), fx.toolUseFlow('Read', { file_path: 'notes.md' }), words('Both'));
  const steps = lead.entry.toolCalls;
  const since = lead.entry.turnStartTime;
  const said = lead.sent.length;
  t.mock.timers.tick(5);
  lead.emit(empty('a'));
  assert.strictEqual(lead.sent.length, said, 'nothing reaches the page');
  assert.deepStrictEqual(lead.stored(), ['Started.'], 'nothing is stored');
  assert.strictEqual(lead.entry.toolCalls, steps, 'the reply keeps its steps');
  assert.deepStrictEqual([steps.length, lead.entry.turnStartTime, lead.entry.responseText], [1, since, 'Both'], 'its time and its words');
  lead.emit(words(' are back.'), wakeResult('b', 'Both are back.'));
  assert.deepStrictEqual(lead.seen(), [...AFTER_HELD, 'result Both are back.', 'done']);
  const last = lead.sent.filter((m) => m.type === 'result').pop();
  assert.deepStrictEqual([last._toolCalls.length, last._turnStartTime], [1, since]);
  assert.deepStrictEqual(lead.stored(), ['Started.', 'Both\n\n are back.'], 'one entry, with the words of both messages');
});

test('a result that answers nothing still clears its turn, and ends the request when it was the last one owed', (t) => {
  const lead = wiredLead(t);
  const acted = [];
  lead.emit(started('a'), ended('a'), turn('Started.'));
  helpers.holdWhileHelping(lead.convo, () => acted.push('return'));
  lead.emit(empty('a'));
  assert.deepStrictEqual([lead.seen(), lead.parked()], [['result Started.', 'helpers_wake', 'done'], OVER]);
  assert.deepStrictEqual([acted, lead.stored()], [['return'], ['Started.']]);
  t.mock.timers.tick(INTERVAL * 3);
  assert.strictEqual(lead.beats(), 0, 'the heartbeat stopped with it');
  lead.emit(turn('And another thing.'));
  assert.deepStrictEqual(lead.seen().slice(3), ['result And another thing.', 'done'], 'and the next turn is nobody\'s wake');
});

test('a result that answers nothing, in a conversation with nothing held, is still never shown', (t) => {
  const lead = wiredLead(t);
  lead.emit(turn('Hello.'), empty('nobody'));
  assert.deepStrictEqual([lead.seen(), lead.parked()], [['result Hello.', 'done'], OVER]);
});

// ---------------------------------------------------------------------------
// The page is told of each turn that follows a held result
// ---------------------------------------------------------------------------

test('with no helper running the page is told straight after a held result, and not again at the turn\'s first line', (t) => {
  const lead = wiredLead(t);
  const { convo, entry } = lead;
  const told = { type: 'system', subtype: 'helpers_wake', _processId: entry.processId, _conversationId: convo, _agent: 'wren' };
  lead.emit(started('a'), started('b'), ended('a'), ended('b'), turn('Started.'));
  assert.deepStrictEqual([lead.sent.slice(-2)[0].result, lead.sent.slice(-1)[0]], ['Started.', told], 'for a turn that is owed');
  lead.emit(wake('a', 'One is back.'));
  assert.deepStrictEqual([lead.sent.slice(-2)[0].result, lead.sent.slice(-1)[0]], ['One is back.', told], 'and for the next');
  message(lead);
  lead.emit(wake('b', 'Both are back.'));
  assert.deepStrictEqual([lead.sent.slice(-2)[0].result, lead.sent.slice(-1)[0]], ['Both are back.', told], 'and for a message that waits');
  lead.emit(turn('Here it is.'));
  assert.deepStrictEqual(lead.seen(), [...AFTER_HELD, 'result One is back.', 'helpers_wake', 'init', 'result Both are back.', 'helpers_wake', 'result Here it is.', 'done'], 'once for each');
});

// By design this passes before a turn could be owed too. Its sibling, "with no
// helper running the page is told straight after a held result, and not again
// at the turn's first line", shares its setup and fails there.
test('with a helper still running the page is told before the turn\'s first line, and not at the held result', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), started('b'), ended('a'), turn('Started.'));
  assert.deepStrictEqual(lead.seen(), ['result Started.']);
  lead.emit(wake('a', 'One is back.'));
  assert.deepStrictEqual(lead.seen(), [...AFTER_HELD, 'result One is back.']);
  lead.emit(ended('b'));
  assert.deepStrictEqual(lead.seen(), [...AFTER_HELD, 'result One is back.'], 'nor as the last one ends');
  lead.emit(wake('b', 'Both are back.'));
  assert.deepStrictEqual(lead.seen(), [...AFTER_HELD, 'result One is back.', 'helpers_wake', 'init', 'result Both are back.', 'done']);
});

test('the page is told of the wake that comes before a message written while a helper ran', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), turn('Started.'));
  const id = message(lead);
  lead.emit(ended('a'), wake('a', 'It is back.'));
  assert.deepStrictEqual(lead.seen(), [...AFTER_HELD, 'result It is back.', 'helpers_wake']);
  lead.emit(answer('Here it is.', id));
  assert.deepStrictEqual(lead.seen(), [...AFTER_HELD, 'result It is back.', 'helpers_wake', 'result Here it is.', 'done']);
});

// What the page makes of the lines it was sent: whether it shows the lead as
// working after them all.
function showsWorking(lead) {
  let state = { ...page.createState(), isProcessing: true, activeProcessId: lead.entry.processId };
  for (const line of lead.sent) state = page.reduce(state, line, { convoExists: true, convoAgentId: 'wren', isActive: true, knownSessionIds: [] }).state;
  return state.isProcessing;
}

test('the page never shows the lead as done between a held result and the turn that follows it', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'));
  assert.strictEqual(showsWorking(lead), true, 'while a turn is owed');
  const id = message(lead);
  lead.emit(wake('a', 'It is back.'));
  assert.strictEqual(showsWorking(lead), true, 'while a message waits');
  lead.emit(answer('Here it is.', id));
  assert.strictEqual(showsWorking(lead), false, 'and as done once the request is over');
});

test('a window that opens between a held result and the turn that follows it is told the lead works', (t) => {
  const lead = wiredLead(t);
  const row = () => { const { idle, replying } = helpers.activeRow(lead.convo, { idle: lead.entry.idle }, lead.entry); return [idle, replying]; };
  lead.emit(started('a'), started('b'), ended('a'), turn('Started.'));
  assert.deepStrictEqual(row(), [false, false], 'a helper runs, and the lead is not replying');
  lead.emit(ended('b'), wake('a', 'One is back.'));
  assert.deepStrictEqual(row(), [false, true], 'none runs, and its next turn is coming');
  lead.emit(wake('b', 'Both are back.'));
  assert.deepStrictEqual(row(), [true, true]);
});

test('a turn the page was told of ahead begins with its own steps and time, unless a message already began it', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), started('b'), ended('a'), ended('b'), fx.toolUseFlow('Read', { file_path: 'notes.md' }), turn('Started.'));
  const { toolCalls, turnStartTime } = lead.entry;
  assert.deepStrictEqual([toolCalls.length, lead.dones()], [1, 0]);
  assert.strictEqual(lead.seen().pop(), 'helpers_wake');
  lead.entry.turnStartTime = 1;
  lead.emit(fx.init('s1'));
  assert.deepStrictEqual([lead.entry.toolCalls, lead.entry.turnStartTime !== 1 && lead.entry.turnStartTime >= (turnStartTime || 0)], [[], true]);
  lead.emit(words('One is back.'), wakeResult('a', 'One is back.'));
  message(lead);
  Object.assign(lead.entry, { toolCalls: [{ tool: 'Grep' }], turnStartTime: 2 });
  lead.emit(fx.init('s1'));
  assert.deepStrictEqual([lead.entry.toolCalls.length, lead.entry.turnStartTime], [1, 2], 'one it began keeps its own');
});

// ---------------------------------------------------------------------------
// The person's message is ended by the result that answers it
// ---------------------------------------------------------------------------

test('what Claude Code says of a message reaches no page and no record, and is no line of a turn', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), turn('Started.'));
  const said = lead.sent.length;
  lead.emit(['queued', 'started', 'completed'].map((state) => fx.commandLifecycle('an-id', state)));
  assert.strictEqual(lead.sent.length, said, 'nothing reaches the page');
  assert.deepStrictEqual(lead.stored(), ['Started.']);
  lead.emit(ended('a'), wake('a', 'It is back.'));
  assert.deepStrictEqual(lead.seen(), [...AFTER_HELD, 'result It is back.', 'done'], 'and the turn begins at its own first line');
});

// What the server does as it writes the person's message to a live lead, and
// the id it writes it with. A module with no such name is read as it was, so a
// test of it fails on what the lead does next, never on a call that throws.
function message(lead) {
  Object.assign(lead.entry, { responseText: '', resultSent: false, idle: false, idleSince: null, toolCalls: [], turnStartTime: Date.now() });
  return ((helpers.messageWritten && helpers.messageWritten(lead.convo, lead.entry.process)) || {}).uuid;
}

test('a message written while a turn is owed is ended by its own result, not by the wake\'s before it', (t) => {
  const lead = wiredLead(t);
  const acted = [];
  lead.emit(started('a'), ended('a'), turn('Started.'));
  helpers.holdWhileHelping(lead.convo, () => acted.push('return'));
  const id = message(lead);
  lead.emit(wake('a', 'It is back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked(), acted], [0, HELD, []], 'the wake\'s result names no message, and ends nothing');
  assert.strictEqual(helpers.activeRow(lead.convo, { idle: true }, lead.entry).idle, false);
  lead.emit(fx.init('s1'), words('Here it is.'));
  assert.deepStrictEqual(lead.parked(), HELD, 'nor while it is answered');
  lead.emit(fx.result({ text: 'Here it is.', extra: fx.answeredFields([id]) }));
  assert.deepStrictEqual(lead.seen(), [...AFTER_HELD, 'result It is back.', 'helpers_wake', 'init', 'result Here it is.', 'done'], 'the page is told of each turn');
  assert.deepStrictEqual([lead.parked(), acted], [OVER, ['return']]);
});

test('a message answered inside a wake\'s turn is ended by the wake\'s result', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'), fx.init('s1'), words('It is back.'));
  const id = message(lead);
  lead.emit(words('Here it is.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  lead.emit(wakeResult('a', 'It is back.', id));
  assert.deepStrictEqual([lead.seen(), lead.parked()], [[...AFTER_HELD, 'result It is back.', 'done'], OVER]);
});

test('a message written while a helper runs waits through the wakes before its own result', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), started('b'), turn('Started.'));
  const id = message(lead);
  lead.emit(ended('a'), ended('b'), wake('a', 'One is back.'), wake('b', 'Both are back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  lead.emit(answer('Here it is.', id));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

test('a message answered while a helper still runs leaves the request open for the helper', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), turn('Started.'));
  const id = message(lead);
  lead.emit(words('Here it'), ended('a'), words(' is.'), fx.result({ text: 'Here it is.', extra: fx.answeredFields([id]) }));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'a turn is owed for the one that ended while it was answered');
  lead.emit(wake('a', 'It is back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

test('a result that names one message and not another leaves the other waiting', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'));
  const first = message(lead);
  const second = message(lead);
  lead.emit(wakeResult('a', 'It is back.', second));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'a wake\'s that names the second');
  lead.emit(answer('Something else.', 'an-id-nobody-wrote'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'and one that names a message Rundock did not write');
  lead.emit(answer('Here it is.', first));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

for (const [name, fields] of [
  ['in the list of every one it answered', (id, other) => ({ user_message_uuids: [other, id] })],
  ['as the first one it answered', (id) => ({ user_message_uuid: id })],
]) {
  test(`a message is answered by a result that names it ${name}`, (t) => {
    const lead = wiredLead(t);
    lead.emit(started('a'), started('b'), ended('a'), ended('b'), turn('Started.'));
    const id = message(lead);
    lead.emit(wake('a', 'One is back.'));
    assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
    lead.emit(words('Here it is.'), fx.result({ text: 'Here it is.', extra: { ...fx.wakeFields('run_b'), ...fields(id, 'another') } }));
    assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
  });
}

test('two messages answered by one result are both ended by it', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'));
  const ids = [message(lead), message(lead)];
  assert.notStrictEqual(ids[0], ids[1], 'each has an id of its own');
  lead.emit(wake('a', 'It is back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  lead.emit(answer('Here they are.', ...ids));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

test('a result that names no message, and is no wake\'s, ends every message that waits', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'));
  message(lead);
  message(lead);
  lead.emit(wake('a', 'It is back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  lead.emit(turn('Here they are.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

test('a result that names a message, or comes while one waits, clears no turn that is owed', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'));
  const id = message(lead);
  lead.emit(answer('Here it is.', id));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'its wake is still to come');
  message(lead);
  lead.emit(turn('Here it is again.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'and still, after one that names none');
  lead.emit(wake('a', 'It is back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

test('a message written in the opening turn, before any helper has run, holds the request once one has', (t) => {
  const lead = wiredLead(t);
  const first = message(lead);
  lead.emit(words('Starting one.'));
  const second = message(lead);
  lead.emit(started('a'), ended('a'), fx.result({ text: 'Started.', extra: fx.answeredFields([first]) }));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  lead.emit(wake('a', 'It is back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'the second message still waits');
  lead.emit(answer('Here it is.', second));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

// By design this passes before a message could wait too. Its sibling, "a
// message written in the opening turn, before any helper has run, holds the
// request once one has", shares its setup and fails there.
test('a message that waits holds nothing in a conversation with no helpers', (t) => {
  const lead = wiredLead(t);
  const first = message(lead);
  lead.emit(words('Hello.'));
  const second = message(lead);
  lead.emit(fx.result({ text: 'Hello.', extra: fx.answeredFields([first]) }));
  assert.deepStrictEqual([lead.seen(), lead.parked()], [['result Hello.', 'done'], OVER], 'its first result ends it, as it always did');
  lead.emit(answer('Here it is.', second));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [2, OVER]);
});

test('a message holds nothing for a helper that never ran, and does for the next one that has', async (t) => {
  const lead = wiredLead(t);
  const { placeMessage, answerAgentRequest, stopHelper } = helpers;
  assert.strictEqual(placeMessage(lead.convo, lead.entry, [{ id: 'never', input: { subagent_type: 'Explore', description: 'Look', prompt: 'Look.' } }]).kind, 'helpers');
  assert.strictEqual((await answerAgentRequest({ convoId: lead.convo, askedBy: 'wren', data: { tool_use_id: 'never' } })).allow, true);
  stopHelper(lead.convo, 'never', lead.entry);
  message(lead);
  lead.emit(fx.leadToolResult('never', 'Refused.', true));
  assert.deepStrictEqual(helpers.helperRows(lead.convo).map((r) => [r.toolUseId, r.state]), [['never', 'killed']], 'its row is kept, stopped');
  lead.emit(answer('Hello.', 'an-id-nobody-wrote'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER], 'none has run');
  lead.emit(foreground('a'), ended('a'), answer('Hello again.', 'an-id-nobody-wrote'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, HELD], 'one has');
});

test('a message waits for the process it was written to, and for no other', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'));
  message(lead);
  lead.emit(wake('a', 'It is back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  lead.entry.process.emit('close', 0);
  lead.start();
  lead.emit(started('b'), ended('b'), answer('Started again.', 'an-id-nobody-wrote'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'a turn is owed');
  lead.emit(wake('b', 'It is back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER], 'and what the closed lead was sent went with it');
  lead.emit(started('c'), ended('c'), answer('Started.', 'an-id-nobody-wrote'));
  message(lead);
  lead.start();
  lead.emit(foreground('d'), ended('d'), answer('Three.', 'an-id-nobody-wrote'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [2, OVER], 'as did what the replaced one was');
});

test('with helpers off, a message is given no id', () => {
  assert.strictEqual(typeof helpers.messageWritten, 'function');
  const proc = fakeProcess();
  helpers.HELPERS_ENABLED = false;
  try {
    assert.deepStrictEqual(helpers.messageWritten('1765000000000', proc), {});
  } finally {
    helpers.HELPERS_ENABLED = true;
  }
  const { uuid, ...more } = helpers.messageWritten('1765000000000', proc) || {};
  assert.match(String(uuid), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'and on, one of its own');
  assert.deepStrictEqual(more, {}, 'and nothing more');
});

test('a wake result that comes twice', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), started('b'), ended('a'), ended('b'), turn('Started.'), wake('a', 'One is back.'), wakeResult('a', 'One is back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'the second clears nothing more');
  lead.emit(wake('b', 'Both are back.'), wakeResult('b', 'Both are back.'));
  assert.deepStrictEqual(lead.seen(), [...AFTER_HELD, 'result One is back.', 'helpers_wake', 'init', 'result Both are back.', 'done'], 'and ends nothing twice');
  assert.deepStrictEqual(lead.parked(), OVER);
  const id = message(lead);
  lead.emit(wakeResult('b', 'Both are back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, HELD], 'nor the person\'s next request');
  assert.deepStrictEqual(lead.stored(), ['Started.', 'One is back.', 'Both are back.']);
  lead.emit(wakeResult('b', 'Both are back.', id));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [2, OVER], 'one that answers a message says something new');
});

test('a lead that closes, and one that another process replaces, owe nothing more', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'));
  assert.deepStrictEqual(lead.parked(), HELD);
  lead.entry.process.emit('close', 0);
  lead.start();
  lead.emit(turn('Started again.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER], 'what the closed lead owed went with it');
  lead.emit(started('b'), ended('b'), turn('Two.'));
  assert.deepStrictEqual(lead.parked(), HELD);
  message(lead);
  lead.start();
  const id = message(lead);
  lead.emit(foreground('c'), ended('c'), answer('Three.', id));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [2, OVER], 'and what the replaced one owed went with its run');
});

// ---------------------------------------------------------------------------
// Nothing holds it open for good
// ---------------------------------------------------------------------------

test('a wake that never comes', (t) => {
  const lead = wiredLead(t);
  const acted = [];
  lead.emit(started('a'), ended('a'), turn('Started.'));
  assert.strictEqual(helpers.holdWhileHelping(lead.convo, () => acted.push('return')), true, 'a step is held');
  t.mock.timers.tick(WAIT - 1);
  assert.deepStrictEqual([lead.dones(), lead.parked(), acted], [0, HELD, []], 'held for the whole wait');
  t.mock.timers.tick(1);
  assert.deepStrictEqual([lead.seen(), lead.parked(), acted], [['result Started.', 'helpers_wake', 'done'], OVER, ['return']], 'and then over, once');
  assert.strictEqual(helpers.activeRow(lead.convo, { idle: true }, lead.entry).idle, true);
  const beats = lead.beats();
  lead.emit(wakeResult('a', 'It is back.'));
  t.mock.timers.tick(WAIT * 3);
  assert.deepStrictEqual([lead.dones(), lead.parked(), acted, lead.beats()], [1, OVER, ['return'], beats], 'a late result with nothing said ends nothing again');
  lead.emit(turn('And another thing.'));
  assert.strictEqual(lead.dones(), 2, 'and the next request is its own');
  assert.strictEqual(SHIPPED, WAIT);
});

test('the wait is read when it is used', (t) => {
  const lead = wiredLead(t);
  helpers.WAKE_WAIT_MS = 70;
  lead.emit(started('a'), ended('a'), turn('Started.'));
  t.mock.timers.tick(69);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  t.mock.timers.tick(1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

for (const [name, line] of [
  ['Claude Code\'s own first line', fx.init('s1')],
  ['a streamed line', fx.contentBlockStartText()],
  ['an assistant line', fx.assistantMessage('It is')],
  ['a tool\'s result', fx.leadToolResult('toolu_9', 'Found it.')],
]) {
  test(`${name} of a lead's turn stops the wait, however long the turn takes`, (t) => {
    const lead = wiredLead(t);
    lead.emit(started('a'), started('b'), ended('a'), ended('b'), turn('Started.'));
    t.mock.timers.tick(WAIT - 1);
    lead.emit(line);
    t.mock.timers.tick(WAIT * 10);
    assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
    lead.emit(wakeResult('a', 'One is back.'));
    t.mock.timers.tick(WAIT - 1);
    assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'its result begins the wait for the next one anew');
    t.mock.timers.tick(1);
    assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
  });

  test(`${name} of a lead's turn keeps the wait stopped through a result that answers nothing, until the turn's own`, (t) => {
    const lead = wiredLead(t);
    lead.emit(started('a'), started('b'), started('c'), ended('a'), ended('b'), ended('c'), turn('Started.'));
    t.mock.timers.tick(WAIT - 1);
    lead.emit(line, empty('a'));
    t.mock.timers.tick(WAIT * 10);
    assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'the turn is still open');
    lead.emit(wakeResult('b', 'Two are back.'));
    t.mock.timers.tick(WAIT - 1);
    assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'its own result begins the wait for the one still owed');
    t.mock.timers.tick(1);
    assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
  });
}

test('a turn that answers two reports together is not cut short, however long its first words take', (t) => {
  const lead = wiredLead(t);
  const acted = [];
  lead.emit(started('a'), started('b'), ended('a'), ended('b'), turn('Started.'));
  assert.strictEqual(helpers.holdWhileHelping(lead.convo, () => acted.push('return')), true, 'a step is held');
  lead.emit(fx.init('s1'), empty('a'), { type: 'system', subtype: 'status', status: 'compacting' });
  t.mock.timers.tick(WAIT * 10);
  assert.deepStrictEqual([lead.dones(), lead.parked(), acted], [0, HELD, []], 'the lead is still in its turn');
  assert.strictEqual(helpers.activeRow(lead.convo, { idle: true }, lead.entry).idle, false);
  lead.emit(words('Both are back.'), wakeResult('b', 'Both are back.'));
  assert.deepStrictEqual(lead.seen(), [...AFTER_HELD, 'result Both are back.', 'done'], 'its own result ends the request, once');
  assert.deepStrictEqual([lead.parked(), acted], [OVER, ['return']]);
});

test('a message written while a turn is open begins no wait, before or after a result that answers nothing', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'), fx.init('s1'));
  const first = message(lead);
  t.mock.timers.tick(WAIT * 10);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  lead.emit(empty('a'));
  const second = message(lead);
  t.mock.timers.tick(WAIT * 10);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'the lead is still in its turn');
  lead.emit(answer('Here they are.', first, second));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

test('an interrupted turn\'s result ends the turn, so the wait runs for what is owed after it', (t) => {
  const lead = wiredLead(t);
  declareLead(lead.entry.process);
  lead.emit(started('a'), started('b'), started('c'), ended('a'), ended('b'), turn('Started.'), fx.init('s1', VERSION), empty('a'));
  handleCancel({ processes: new Map([[lead.convo, lead.entry]]), pendingPermissions: new Map(), broadcast() {} }, null, { conversationId: lead.convo });
  const [line] = lead.entry.process.said;
  assert.deepStrictEqual(line && line.request, { subtype: 'interrupt' }, 'the reply alone was stopped');
  lead.emit(fx.controlResponse(line.request_id), fx.result({ text: '' }), ended('c'));
  t.mock.timers.tick(WAIT - 1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'c, which ended after it, is owed');
  t.mock.timers.tick(1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

test('an open turn goes with the lead that another process replaces', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'), fx.init('s1'));
  lead.start();
  lead.emit(started('b'), ended('b'), empty('nobody'));
  t.mock.timers.tick(WAIT - 1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  t.mock.timers.tick(1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER], 'the new lead has said nothing, so its wait runs');
});

test('a line that is nobody\'s turn leaves the wait to run', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'));
  t.mock.timers.tick(WAIT - 1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  lead.emit(
    fx.taskProgress({ taskId: 'task_a', toolUseId: 'a', lastToolName: 'Grep' }),
    fx.helperToolUse('a', 'Read', { file_path: 'notes.md' }),
    fx.controlResponse('nobody'),
    fx.commandLifecycle('an-id', 'queued'),
    { type: 'system', subtype: 'status', status: null },
  );
  t.mock.timers.tick(1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

test('the wait begins when the last helper ends, not at the result held for it', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), started('b'), ended('a'), turn('Started.'));
  t.mock.timers.tick(WAIT * 2);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'a helper runs');
  lead.emit(ended('b'));
  t.mock.timers.tick(WAIT - 1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  t.mock.timers.tick(1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

test('a result that answers nothing, with no turn open and another still owed, begins the wait for it', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), started('b'), ended('a'), ended('b'), turn('Started.'), empty('a'));
  t.mock.timers.tick(WAIT - 1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  t.mock.timers.tick(1);
  assert.deepStrictEqual([lead.seen(), lead.parked()], [['result Started.', 'helpers_wake', 'done'], OVER]);
});

test('a message that is never answered', (t) => {
  const lead = wiredLead(t);
  const acted = [];
  lead.emit(started('a'), ended('a'), turn('Started.'));
  helpers.holdWhileHelping(lead.convo, () => acted.push('return'));
  const id = message(lead);
  lead.emit(wake('a', 'It is back.'));
  t.mock.timers.tick(WAIT - 1);
  assert.deepStrictEqual([lead.dones(), lead.parked(), acted], [0, HELD, []], 'held for the whole wait, for the message alone');
  t.mock.timers.tick(1);
  assert.deepStrictEqual([lead.dones(), lead.parked(), acted], [1, OVER, ['return']], 'and then over, once');
  t.mock.timers.tick(WAIT * 3);
  assert.deepStrictEqual([lead.dones(), lead.parked(), acted], [1, OVER, ['return']]);
  lead.emit(started('b'), ended('b'), answer('Started another.', 'an-id-nobody-wrote'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, HELD], 'the next request is held for its own turn');
  lead.emit(wake('b', 'It is back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [2, OVER], 'and not for the message that was dropped');
  lead.emit(answer('Here it is.', id));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [3, OVER], 'whose late answer is as any result');
});

test('a message written while the wait runs begins it anew, and goes with what is owed when it is over', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'));
  t.mock.timers.tick(WAIT - 1);
  message(lead);
  t.mock.timers.tick(WAIT - 1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'the message has had its own whole wait');
  t.mock.timers.tick(1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
  t.mock.timers.tick(WAIT * 3);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

test('a message\'s own result begins the wait anew for the turn still owed', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'));
  const id = message(lead);
  t.mock.timers.tick(WAIT - 1);
  lead.emit(answer('Here it is.', id));
  t.mock.timers.tick(WAIT - 1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  t.mock.timers.tick(1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

test('a line of a lead\'s turn stops the wait for a message, however long the turn takes', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a'), ended('a'), turn('Started.'));
  const id = message(lead);
  lead.emit(wake('a', 'It is back.'));
  t.mock.timers.tick(WAIT - 1);
  lead.emit(fx.init('s1'));
  t.mock.timers.tick(WAIT * 10);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  lead.emit(answer('Here it is.', id));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

test('the wait for a message begins when the last helper ends, and not while one runs', (t) => {
  const lead = wiredLead(t);
  lead.emit(started('a', {}), turn('Started.'));
  message(lead);
  t.mock.timers.tick(WAIT * 2);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'a helper runs');
  lead.emit(ended('a'));
  t.mock.timers.tick(WAIT - 1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'it owes no turn, and the message waits');
  t.mock.timers.tick(1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER]);
});

test('the wait goes with the lead that closes, and with the run another process ends', (t) => {
  const lead = wiredLead(t);
  const ends = [];
  lead.emit(started('a'), ended('a'), turn('Started.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD]);
  helpers.waitForWake(lead.convo, () => ends.push('the closed lead\'s'));
  t.mock.timers.tick(1);
  lead.entry.process.emit('close', 0);
  lead.start();
  lead.emit(started('b'), ended('b'), turn('Two.'));
  t.mock.timers.tick(WAIT - 1);
  assert.deepStrictEqual([ends, lead.dones(), lead.parked()], [[], 0, HELD], 'the closed lead\'s ends nothing');
  lead.start();
  const id = message(lead);
  t.mock.timers.tick(1);
  lead.emit(started('c'), ended('c'), answer('Three.', id));
  t.mock.timers.tick(WAIT - 1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'nor does the replaced one\'s');
  t.mock.timers.tick(1);
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER], 'and the new one has its own');
});

test('the wait keeps no process alive', (t) => {
  const lead = wiredLead(t, { mocked: false });
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
  const since = timers();
  lead.emit(started('a'), ended('a'), turn('Started.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'waiting');
  assert.strictEqual(timers(), since);
});

test('a helper that ended between an interrupt Rundock wrote and that turn\'s result owes nothing', (t) => {
  const lead = wiredLead(t);
  declareLead(lead.entry.process);
  lead.emit(started('a'), started('b'), ended('b'), words('Working.'));
  handleCancel({ processes: new Map([[lead.convo, lead.entry]]), pendingPermissions: new Map(), broadcast() {} }, null, { conversationId: lead.convo });
  const [line] = lead.entry.process.said;
  assert.deepStrictEqual(line && line.request, { subtype: 'interrupt' }, 'the reply alone was stopped');
  lead.emit(ended('a', 'killed'), fx.controlResponse(line.request_id), fx.result({ text: '' }));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [0, HELD], 'b, which ended before it, is owed');
  lead.emit(wake('b', 'One was back.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, OVER], 'and a is not');
  lead.entry.idle = false;
  lead.emit(started('c'), ended('c'), turn('Another.'));
  assert.deepStrictEqual([lead.dones(), lead.parked()], [1, HELD], 'a later turn\'s helpers are owed as ever');
});

// By design this passes before a turn could be owed too. Its sibling, "a wake
// result that comes twice", shares its setup and fails there.
test('with helpers off, a wake\'s results and a line about a message are read and sent as they came', (t) => {
  const lead = wiredLead(t);
  helpers.HELPERS_ENABLED = false;
  try {
    lead.emit(fx.commandLifecycle('an-id', 'queued'));
    assert.deepStrictEqual(lead.sent.map((m) => [m.type, m.state]), [['command_lifecycle', 'queued']]);
    lead.emit(started('a'), started('b'), ended('a'), ended('b'), turn('Started.'), fx.init('s1'), empty('a'), words('Both.'), wakeResult('b', 'Both.'), wakeResult('b', 'Both.'));
    assert.deepStrictEqual(lead.seen(), ['result Started.', 'done', 'init', 'result ', 'done', 'result Both.', 'done', 'result Both.', 'done']);
    assert.deepStrictEqual(lead.parked(), OVER);
  } finally {
    helpers.HELPERS_ENABLED = true;
  }
});
