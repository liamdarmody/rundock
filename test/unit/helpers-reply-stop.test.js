'use strict';
// THE REPLY'S STOP IS OFFERED ONLY WHERE IT SPARES EVERY HELPER.
//
// Under a Claude Code lead whose helpers run, the conversation's Stop ends the
// reply alone only when the lead's process accepted its declaration, its own
// init line names a version that acts on it, and every helper is in the
// background. Anything else is Stop all, and the page is told which as it
// changes. Driven through the module, with no server and no process.
//
// Wren leads; Ash reports to Wren.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..', '..');
const helpers = require(path.join(ROOT, 'lib', 'delegation', 'helpers.js'));
const control = require(path.join(ROOT, 'lib', 'protocol', 'handlers', 'process-control.js'));
const config = require(path.join(ROOT, 'lib', 'config.js'));
const fx = require('../fixtures/stream-json.js');
const { makeWorkspace, agentFile, cleanup } = require('../helpers/workspace.js');
const { declareLead } = require('../helpers/declared-lead.js');

const sent = [];
const wasOpen = config.getWorkspace();
let prev;
before(() => {
  config.setWorkspace(makeWorkspace({
    agents: {
      wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 1 }),
      ash: agentFile({ name: 'ash', displayName: 'Ash', order: 2, reportsTo: 'wren' }),
    },
  }));
  helpers.HELPERS_ENABLED = true;
  prev = helpers.wireHelpersDeps({ safeSend: (raw) => sent.push(JSON.parse(raw)) });
});
after(() => {
  helpers.HELPERS_ENABLED = false;
  helpers.wireHelpersDeps(prev);
  config.setWorkspace(wasOpen);
  cleanup();
});

let n = 0;
// A lead in a conversation of its own: `ends` is what its Stop would end, and
// `told` is what the page was told of it, message by message.
function lead() {
  const convo = `reply-stop-unit-${++n}`;
  const proc = new EventEmitter();
  const entry = { agentId: 'wren', process: proc, toolCalls: [] };
  const l = {
    convo, proc, entry,
    emit: (...lines) => { for (const line of lines) helpers.readTaskLine(convo, entry, line); },
    ends: () => helpers.replyStop(convo, entry),
    told: () => sent.filter((m) => m.type === 'helpers_changed' && m._conversationId === convo).map((m) => m.replyStop),
    row: () => helpers.activeRow(convo, { idle: false }, entry).replyStop,
    call: (id, input = {}) => ({ id, input: { subagent_type: 'Explore', description: id, prompt: `Look at ${id}.`, ...input } }),
    // A message of Wren's with these calls, each put to the hook.
    ask(calls) {
      helpers.placeMessage(convo, entry, calls);
      return calls.map((c) => helpers.answerAgentRequest({ convoId: convo, askedBy: 'wren', data: { tool_use_id: c.id, tool_input: c.input } }));
    },
  };
  return l;
}
const started = (id, background) => fx.taskStarted({ taskId: `task_${id}`, toolUseId: id, description: 'Look around', subagentType: 'Explore', background });
const back = (id) => started(id, true);
const front = (id) => started(id, false);
const ended = (id) => fx.taskNotification({ taskId: `task_${id}`, toolUseId: id });

// ---------------------------------------------------------------------------
// The declaration and its answer
// ---------------------------------------------------------------------------

test('the declaration answered with an error', () => {
  const l = lead();
  declareLead(l.proc, { answer: 'error' });
  l.emit(back('a'));
  assert.deepStrictEqual([l.ends(), l.row(), l.told()], ['all', undefined, [undefined]]);
});

test('the declaration never answered', () => {
  const l = lead();
  declareLead(l.proc, { answer: null });
  l.emit(back('a'));
  assert.deepStrictEqual([l.ends(), l.row(), l.told()], ['all', undefined, [undefined]]);
});

test('a process that was told nothing', () => {
  const l = lead();
  l.emit(back('a'));
  assert.deepStrictEqual([l.ends(), l.row(), l.told()], ['all', undefined, [undefined]]);
});

// Each lead here has accepted its declaration, and names its version after its
// helper has started, so what it named is what changes the answer.
const accepted = () => {
  const l = lead();
  declareLead(l.proc, { version: null });
  l.emit(back('a'));
  assert.strictEqual(l.ends(), 'all', 'until it has named its version');
  l.names = (version) => { if (helpers.readInit) helpers.readInit(l.proc, fx.init('s1', version)); return l.ends(); };
  return l;
};
for (const [version, ends] of [['2.1.245', 'all'], ['2.1.246', 'reply'], ['2.2.0', 'reply'], ['2.1.1000', 'reply'], ['2.0.999', 'all'], ['1.99.999', 'all'], ['10.0.0', 'reply']]) {
  test(`a lead on Claude Code ${version}`, () => {
    const l = accepted();
    assert.strictEqual(l.names(version), ends);
    const offered = ends === 'reply' ? true : undefined;
    assert.deepStrictEqual([l.row(), l.told()], [offered, offered ? [undefined, true] : [undefined]], 'and the page is told as it changes');
  });
}

test('a lead on a version that isn\'t one', () => {
  const l = accepted();
  for (const version of [undefined, null, '', 'latest', '2.1', '2.1.x', 'v2.1.246 or so', 2.2, 20246, { major: 2 }, ['2.2.0'], true]) {
    assert.strictEqual(l.names(version), 'all', JSON.stringify(version));
  }
  assert.strictEqual(l.names('2.1.246'), 'reply', 'and one that is');
});

test('a version another process names, or a line that isn\'t an init, is not its version', () => {
  const l = accepted();
  if (helpers.readInit) {
    helpers.readInit(new EventEmitter(), fx.init('s1', '2.2.0'));
    helpers.readInit(l.proc, { type: 'system', subtype: 'status', claude_code_version: '2.2.0' });
    helpers.readInit(l.proc, { type: 'assistant', subtype: 'init', claude_code_version: '2.2.0' });
  }
  assert.strictEqual(l.ends(), 'all');
  assert.strictEqual(l.names('2.2.0'), 'reply');
});

test('an answer that comes after the time a control line is given still counts', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const l = lead();
  const line = declareLead(l.proc, { answer: null });
  l.emit(back('a'));
  t.mock.timers.tick(helpers.STOP_ANSWER_MS * 10);
  assert.strictEqual(l.ends(), 'all', 'not answered yet');
  helpers.readControlAnswer(l.proc, fx.controlResponse(line && line.request_id));
  assert.deepStrictEqual([l.ends(), l.told()], ['reply', [undefined, true]]);
});

test('only the process it was written to answers it, by its own id, and only once', () => {
  const l = lead();
  const line = declareLead(l.proc, { answer: null });
  l.emit(back('a'));
  const id = line && line.request_id;
  helpers.readControlAnswer(new EventEmitter(), fx.controlResponse(id));
  for (const other of ['another', undefined, null]) helpers.readControlAnswer(l.proc, fx.controlResponse(other));
  assert.strictEqual(l.ends(), 'all', 'none of those is its answer');
  helpers.readControlAnswer(l.proc, fx.controlResponse(id));
  assert.strictEqual(l.ends(), 'reply');
  for (const again of [id, undefined, null]) helpers.readControlAnswer(l.proc, fx.controlResponse(again, 'error'));
  assert.strictEqual(l.ends(), 'reply', 'nothing that comes after it changes it');
});

test('nothing is kept for a process that has closed', () => {
  const l = lead();
  const line = declareLead(l.proc);
  l.emit(back('a'));
  assert.deepStrictEqual([l.ends(), l.told()], ['reply', [true]]);
  l.proc.emit('close', 0);
  assert.strictEqual(l.ends(), 'all');
  helpers.readControlAnswer(l.proc, fx.controlResponse(line && line.request_id));
  if (helpers.readInit) helpers.readInit(l.proc, fx.init('s1', '2.2.0'));
  assert.strictEqual(l.ends(), 'all', 'nor taken up again');
  const next = lead();
  assert.strictEqual(next.proc.listenerCount('close'), 0);
  declareLead(next.proc);
  next.emit(back('b'));
  assert.deepStrictEqual([next.proc.listenerCount('close'), next.ends()], [1, 'reply'], 'each process has its own');
});

// ---------------------------------------------------------------------------
// The helpers it would spare
// ---------------------------------------------------------------------------

const declaredLead = () => {
  const l = lead();
  declareLead(l.proc);
  return l;
};

// By design this passes before the reply's Stop depended on anything. Its
// sibling, "one foreground helper beside one in the background", shares its
// setup and fails there.
test('every helper in the background', () => {
  const l = declaredLead();
  assert.strictEqual(l.row(), true, 'with none, the reply is all there is to end');
  l.emit(back('a'), back('b'));
  assert.deepStrictEqual([l.ends(), l.row(), l.told()], ['reply', true, [true, true]]);
});

test('one foreground helper beside one in the background', () => {
  const l = declaredLead();
  l.emit(back('a'), front('b'));
  assert.deepStrictEqual([l.ends(), l.row(), l.told()], ['all', undefined, [true, undefined]]);
  l.emit(ended('b'));
  assert.deepStrictEqual([l.ends(), l.row(), l.told()], ['reply', true, [true, undefined, true]], 'offered again once it has ended');
});

test('a task_started with no is_backgrounded', () => {
  const l = declaredLead();
  l.emit(started('a'));
  assert.deepStrictEqual([l.ends(), l.row(), l.told()], ['all', undefined, [undefined]]);
  for (const other of ['true', 1, null]) l.emit({ ...started('a'), is_backgrounded: other });
  assert.strictEqual(l.ends(), 'all', 'nor one that says it any other way');
});

test('a helper moved to the background while it runs', () => {
  const l = declaredLead();
  l.emit(front('a'));
  assert.strictEqual(l.ends(), 'all');
  l.emit(fx.taskPatched('task_a', { is_backgrounded: true }));
  assert.deepStrictEqual([l.ends(), l.row(), l.told()], ['reply', true, [undefined, true]], 'and the page is told');
  l.emit(fx.taskPatched('task_a', { is_backgrounded: true }), fx.taskPatched('task_a', { status: 'running' }));
  assert.deepStrictEqual(l.told(), [undefined, true], 'once');
});

test('a call allowed, until Claude Code says it runs in the background', async () => {
  const l = declaredLead();
  const call = l.call('a', { run_in_background: true });
  assert.deepStrictEqual(await Promise.all(l.ask([call])), [{ allow: true }]);
  assert.deepStrictEqual([l.ends(), l.told()], ['all', [undefined]], 'asked for, and not yet said');
  l.emit(back('a'));
  assert.deepStrictEqual([l.ends(), l.row(), l.told()], ['reply', true, [undefined, true]]);
});

test('a call held at the cap, whose hook an interrupt would end', async (t) => {
  const l = declaredLead();
  t.after(() => helpers.leadClosed(l.convo, l.proc));
  const calls = Array.from({ length: helpers.HELPER_CAP + 1 }, (_, i) => l.call(`h${i}`, { run_in_background: true }));
  const answers = l.ask(calls);
  await Promise.all(answers.slice(0, helpers.HELPER_CAP));
  l.emit(...calls.slice(0, helpers.HELPER_CAP).map((c) => back(c.id)));
  assert.deepStrictEqual(helpers.helperRows(l.convo).map((r) => r.state).sort(), [...Array(helpers.HELPER_CAP).fill('running'), 'waiting']);
  assert.strictEqual(l.ends(), 'all');
  l.emit(ended('h0'));
  await answers[helpers.HELPER_CAP];
  l.emit(back(`h${helpers.HELPER_CAP}`));
  assert.strictEqual(l.ends(), 'reply', 'offered once it runs in the background too');
});

// By design this passes before the reply's Stop depended on anything else. Its
// sibling, "one foreground helper beside one in the background", shares its
// setup and fails there.
test('with the interrupt known not to work, never', () => {
  const l = declaredLead();
  l.emit(back('a'));
  assert.deepStrictEqual([l.ends(), l.told()], ['reply', [true]]);
  helpers.REPLY_STOP_WORKS = false;
  try {
    assert.deepStrictEqual([l.ends(), l.row()], ['all', undefined]);
    l.emit(back('b'));
    assert.deepStrictEqual(l.told(), [true, undefined]);
  } finally {
    helpers.REPLY_STOP_WORKS = true;
  }
});

test('an entry that interrupts its own turn, or has no process, is Stop all', () => {
  const l = declaredLead();
  l.emit(back('a'));
  assert.deepStrictEqual([helpers.replyStop(l.convo, { ...l.entry, interrupt() {} }), helpers.replyStop(l.convo, { ...l.entry, process: null }), l.ends()], ['all', 'all', 'reply']);
  const other = new EventEmitter();
  assert.strictEqual(helpers.replyStop(l.convo, { ...l.entry, process: other }), 'all', 'nor is another process answered for');
});

describe('the page is told only when it changes', () => {
  test('a declaration answered before any helper, and a later init, tell it nothing', () => {
    const l = lead();
    declareLead(l.proc);
    assert.deepStrictEqual(l.told(), []);
    l.emit(back('a'));
    assert.deepStrictEqual(l.told(), [true]);
    if (helpers.readInit) helpers.readInit(l.proc, fx.init('s1', '2.1.246'));
    assert.deepStrictEqual(l.told(), [true], 'the same version again changes nothing');
    if (helpers.readInit) helpers.readInit(l.proc, fx.init('s1', '2.1.245'));
    assert.deepStrictEqual(l.told(), [true, undefined], 'and another one does');
  });

  test('a lead that has ended is told of nowhere', () => {
    const l = lead();
    const line = declareLead(l.proc, { answer: null });
    l.emit(back('a'));
    helpers.leadClosed(l.convo, l.proc);
    const before = l.told().length;
    helpers.readControlAnswer(l.proc, fx.controlResponse(line && line.request_id));
    assert.strictEqual(l.told().length, before);
    const again = lead();
    const late = declareLead(again.proc, { answer: null });
    again.emit(back('b'));
    helpers.readControlAnswer(again.proc, fx.controlResponse(late && late.request_id));
    assert.deepStrictEqual(again.told(), [undefined, true], 'and one that runs is');
  });
});

// ---------------------------------------------------------------------------
// The click, checked again
// ---------------------------------------------------------------------------

// The page's click, through the handler: what it wrote to the lead, what it
// said to the page and whether the lead's entry ended.
function click(l, more = {}) {
  const lines = l.lines = [];
  const said = [];
  l.entry.process.stdin = { write: (line) => { lines.push(JSON.parse(line)); } };
  const ctx = { processes: new Map([[l.convo, l.entry]]), pendingPermissions: new Map(), broadcast: (s) => said.push(JSON.parse(s)) };
  control.handleCancel(ctx, null, { type: 'cancel', conversationId: l.convo, ...more });
  return () => [lines.map((line) => line.request.subtype), said.map((m) => m.subtype), !!l.entry.exited];
}
const states = (l) => helpers.helperRows(l.convo).map((r) => r.state);
const last = (l) => sent.filter((m) => m.type === 'helpers_changed' && m._conversationId === l.convo).pop();
const NOBODY = [[], [], false];
const EVERYONE = [[], ['cancelled', 'done'], true];

test('a click on the reply\'s Stop that could only be Stop all stops nobody, and is answered with the rows and what its Stop would end', () => {
  const l = declaredLead();
  l.emit(back('a'), front('b'));
  const at = l.told().length;
  assert.deepStrictEqual(click(l, { reply: true })(), NOBODY);
  assert.deepStrictEqual(states(l), ['running', 'running']);
  assert.deepStrictEqual([l.told().length, last(l).helpers.map((r) => r.state), 'replyStop' in last(l)], [at + 1, ['running', 'running'], false]);
  l.emit(ended('b'));
  assert.deepStrictEqual([click(l, { reply: true })(), l.told().pop()], [[['interrupt'], [], false], true], 'one that can be just that ends the reply');
});

test('a click on the reply\'s Stop is answered for the lead that is live now, not the one its rows came from', () => {
  const l = declaredLead();
  l.emit(back('a'));
  assert.strictEqual(last(l).replyStop, true);
  l.entry.process = new EventEmitter();
  assert.deepStrictEqual([click(l, { reply: true })(), 'replyStop' in last(l)], [NOBODY, false]);
});

test('a click on Stop all, or one that isn\'t marked, ends everyone', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const more of [{}, { all: true }, { all: true, reply: true }, { reply: 'yes' }]) {
    const l = declaredLead();
    l.emit(back('a'), front('b'));
    assert.deepStrictEqual([click(l, more)(), last(l).helpers.map((r) => [r.state, r.stoppedBy])], [EVERYONE, Array(2).fill(['killed', 'person'])], JSON.stringify(more));
  }
});

// By design this passes before a click was marked. Its sibling, "a click on
// the reply's Stop that could only be Stop all stops nobody, and is answered
// with the rows and what its Stop would end", shares its setup and fails there.
test('a click on the reply\'s Stop whose interrupt errors ends everyone', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const l = declaredLead();
  l.emit(back('a'));
  const outcome = click(l, { reply: true });
  assert.deepStrictEqual(outcome(), [['interrupt'], [], false]);
  helpers.readControlAnswer(l.proc, fx.controlResponse(l.lines[0].request_id, 'error'));
  assert.deepStrictEqual([outcome(), last(l).helpers.map((r) => [r.state, r.stoppedBy])], [[['interrupt'], ['cancelled', 'done'], true], [['killed', 'person']]]);
});

// By design this passes before a click was marked: with no helper running, the
// mark says nothing. Its sibling, "a click on the reply's Stop that could only
// be Stop all stops nobody, and is answered with the rows and what its Stop
// would end", shares its setup and fails there.
test('a click on the reply\'s Stop once no helper runs ends the lead', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const l = declaredLead();
  l.emit(back('a'), ended('a'));
  assert.deepStrictEqual(click(l, { reply: true })(), EVERYONE);
});

test('a click on the reply\'s Stop under a Codex lead interrupts nothing and stops no helper', () => {
  const l = lead();
  const stopped = [];
  Object.assign(l.entry, { agentId: 'fern', process: null, interrupt: () => stopped.push('lead') });
  const rec = { threadId: 'rates', leadThreadId: 'thread-fern', leadTurnId: 'turn-fern', name: 'rates', role: null, state: 'running', turnId: 'turn-rates', step: null, file: null, capped: false };
  helpers.codexHelper(l.convo, 'fern', rec, 'start', { interrupt: async () => { stopped.push('rates'); }, steer: async () => {}, queue: () => {}, cancelled: () => false });
  const at = l.told().length;
  const ctx = { processes: new Map([[l.convo, l.entry]]), pendingPermissions: new Map(), broadcast: (s) => sent.push(JSON.parse(s)) };
  control.handleCancel(ctx, null, { type: 'cancel', conversationId: l.convo, reply: true });
  assert.deepStrictEqual([stopped, !!l.entry.exited, states(l)], [[], false, ['running']]);
  assert.deepStrictEqual([l.told().length, 'replyStop' in last(l), last(l).agentId], [at + 1, false, 'fern']);
});
