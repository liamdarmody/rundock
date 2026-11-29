'use strict';
// STOPPING A HELPER: WHAT THE PERSON'S STOP ENDS, AND WHAT IT LEAVES.
//
// A row's Stop ends that helper alone. Under Claude Code it is a control line
// on the lead's stdin, answered on its stdout; a call still held at the cap is
// refused instead. These tests drive the module and the handler that receives
// the page's message, with a process that records what is written to it.
//
// The team: Wren leads; Ash and Rowan (agent name example-research-lead)
// report to Wren.
const { test, describe, before, after, afterEach } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const fx = require('../fixtures/stream-json.js');
const config = require('../../lib/config.js');
const transcripts = require('../../lib/store/transcripts.js');
const control = require('../../lib/protocol/handlers/process-control.js');
const { buildDispatch } = require('../../lib/protocol/handlers/index.js');
const { makeWorkspace, agentFile, cleanup } = require('../helpers/workspace.js');
const helpers = require(path.join(__dirname, '..', '..', 'lib', 'delegation', 'helpers.js'));

// Each name a test uses is asserted first, so a module without it fails on
// that assertion, never on a call that throws.
function names(...wanted) {
  for (const name of wanted) assert.strictEqual(typeof helpers[name], 'function', `helpers.${name} is exported`);
  return helpers;
}
const SHIPPED = { answerMs: helpers.STOP_ANSWER_MS };

const STOPPED_ASH = "The person stopped Ash. Don't restart Ash; say plainly that Ash's part wasn't done.";

let sent = [];
let cards = [];
let prev;
const used = new Set();
before(() => {
  prev = { workspace: config.getWorkspace(), enabled: helpers.HELPERS_ENABLED };
  config.setWorkspace(makeWorkspace({ agents: {
    wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 1 }),
    ash: agentFile({ name: 'ash', displayName: 'Ash', order: 2, reportsTo: 'wren' }),
    'example-research-lead': agentFile({ name: 'example-research-lead', displayName: 'Rowan', order: 3, reportsTo: 'wren' }),
  } }));
  helpers.HELPERS_ENABLED = true;
  prev.deps = helpers.wireHelpersDeps({
    safeSend: (s) => sent.push(JSON.parse(s)),
    requestServerPermission: (req) => { cards.push(req); req.onDecision(true, null, { card: true }); },
  });
});
afterEach(() => {
  sent = [];
  cards = [];
  helpers.HELPERS_ENABLED = true;
  helpers.STOP_ANSWER_MS = SHIPPED.answerMs;
  for (const convo of used) helpers.leadClosed(convo, null);
  used.clear();
});
after(() => {
  helpers.HELPERS_ENABLED = prev.enabled;
  helpers.wireHelpersDeps(prev.deps);
  config.setWorkspace(prev.workspace);
  cleanup();
});

// One conversation and its lead's live process: `lines` is every control line
// written to its stdin.
let n = 0;
function open() {
  const convo = `stop-unit-${++n}`;
  used.add(convo);
  return { convo, entry: lead() };
}
function lead() {
  const lines = [];
  const proc = { pid: 4000 + n, exitCode: null, signalCode: null, stdin: { write: (s) => { lines.push(JSON.parse(s)); return true; } } };
  return { agentId: 'wren', process: proc, exited: false, lines };
}
const call = (id, type, description = `Part ${id}`) => ({ id, input: { subagent_type: type, description, prompt: `Brief ${id}.` } });
// One message of the lead's with these calls, each put to the hook: the
// answers, in call order, as promises.
function ask(convo, entry, calls) {
  helpers.placeMessage(convo, entry, calls);
  return calls.map((c) => helpers.answerAgentRequest({ convoId: convo, askedBy: entry.agentId, data: { tool_use_id: c.id, tool_input: c.input } }));
}
const line = (convo, entry, parsed) => names('readTaskLine').readTaskLine(convo, entry, parsed);
const started = (convo, entry, c, taskId = `task_${c.id}`) => line(convo, entry, fx.taskStarted({ taskId, toolUseId: c.id, description: c.input.description, subagentType: c.input.subagent_type }));
const ended = (convo, entry, c, status = 'completed', taskId = `task_${c.id}`) => line(convo, entry, fx.taskNotification({ taskId, toolUseId: c.id, status }));
// Every call of one message, allowed and started.
async function running(convo, entry, calls) {
  await Promise.all(ask(convo, entry, calls));
  for (const c of calls) started(convo, entry, c);
}
// The page's Stop on a row, through the handler, with `entries` the live
// entry of each conversation.
function stop(entries, conversationId, toolUseId) {
  assert.strictEqual(typeof control.handleStopHelper, 'function', 'the handler is exported');
  const ctx = { processes: new Map(Object.entries(entries)), pendingPermissions: new Map(), broadcast: (s) => sent.push(JSON.parse(s)) };
  control.handleStopHelper(ctx, null, { type: 'stop_helper', conversationId, toolUseId });
}
const answer = (entry, at, how = 'success') => names('readControlAnswer').readControlAnswer(entry.process, fx.controlResponse(entry.lines[at].request_id, how));
const changes = (convo) => sent.filter((m) => m.type === 'helpers_changed' && m._conversationId === convo);
const row = (convo, id) => helpers.helperRows(convo).find((r) => r.toolUseId === id);
const states = (convo) => helpers.helperRows(convo).map((r) => r.state);
const stopped = (convo) => [...helpers.stateOf(convo).stopped];

// ---------------------------------------------------------------------------
// A running row's Stop, on Claude Code
// ---------------------------------------------------------------------------

describe('a running row\'s Stop on Claude Code', () => {
  test('stop_helper is handled beside cancel', () => {
    const dispatch = buildDispatch();
    assert.strictEqual(typeof dispatch.stop_helper, 'function');
    assert.strictEqual(dispatch.stop_helper, control.handleStopHelper);
  });

  test('the Stop of one of three helpers writes one stop_task line, naming that helper\'s own task', async () => {
    const { convo, entry } = open();
    const calls = [call('a1', 'Explore'), call('a2', 'Plan'), call('a3', 'Explore')];
    await Promise.all(ask(convo, entry, calls));
    // The tasks start in an order of their own, so a task read by its place
    // rather than its row would be another's.
    for (const [i, id] of [[2, 'k-third'], [0, 'k-first'], [1, 'k-second']]) started(convo, entry, calls[i], id);
    stop({ [convo]: entry }, convo, 'a2');
    assert.strictEqual(entry.lines.length, 1, 'one line');
    const [written] = entry.lines;
    assert.strictEqual(typeof written.request_id, 'string');
    assert.ok(written.request_id.length > 0);
    assert.deepStrictEqual(written, { type: 'control_request', request_id: written.request_id, request: { subtype: 'stop_task', task_id: 'k-second' } });
    assert.deepStrictEqual(states(convo), ['running', 'running', 'running'], 'nothing has ended yet');
  });

  test('a stop asked for before the helper\'s task is known is written when its task_started arrives, once', async () => {
    const { convo, entry } = open();
    const calls = [call('b1', 'Explore'), call('b2', 'Explore')];
    await Promise.all(ask(convo, entry, calls));
    stop({ [convo]: entry }, convo, 'b2');
    assert.deepStrictEqual(entry.lines, [], 'no task to name yet');
    started(convo, entry, calls[0]);
    assert.deepStrictEqual(entry.lines, [], 'another row\'s task is not it');
    started(convo, entry, calls[1]);
    assert.deepStrictEqual(entry.lines.map((l) => l.request), [{ subtype: 'stop_task', task_id: 'task_b2' }]);
    started(convo, entry, calls[1]);
    assert.strictEqual(entry.lines.length, 1, 'once');
  });

  test('a success leaves the row running until its final state arrives, which then reads stopped by the person', async () => {
    const { convo, entry } = open();
    const c = call('c1', 'Explore');
    await running(convo, entry, [c, call('c2', 'Explore')]);
    stop({ [convo]: entry }, convo, 'c1');
    answer(entry, 0);
    assert.deepStrictEqual([row(convo, 'c1').state, row(convo, 'c1').stoppedBy, row(convo, 'c1').stopFailed], ['running', undefined, undefined]);
    ended(convo, entry, c, 'stopped');
    assert.deepStrictEqual([row(convo, 'c1').state, row(convo, 'c1').stoppedBy], ['killed', 'person']);
    const last = changes(convo).pop().helpers;
    assert.deepStrictEqual(last.map((r) => [r.toolUseId, r.state, r.stoppedBy]), [['c1', 'killed', 'person'], ['c2', 'running', undefined]], 'the page is sent it');
  });

  test('a row that completes before the stop lands stays completed, with nothing said of the person', async () => {
    const { convo, entry } = open();
    const c = call('d1', 'ash');
    await running(convo, entry, [c, call('d2', 'Explore')]);
    stop({ [convo]: entry }, convo, 'd1');
    assert.strictEqual(entry.lines.length, 1, 'the stop was sent');
    ended(convo, entry, c, 'completed');
    answer(entry, 0);
    const r = row(convo, 'd1');
    assert.deepStrictEqual([r.state, 'stoppedBy' in r, 'stopFailed' in r], ['completed', false, false]);
    assert.deepStrictEqual(stopped(convo), [], 'and Ash was not stopped');
  });

  test('an error sets stopFailed on the row, which keeps running, and the next Stop writes a new stop_task and clears it', async () => {
    const { convo, entry } = open();
    await running(convo, entry, [call('e1', 'Explore'), call('e2', 'Explore')]);
    stop({ [convo]: entry }, convo, 'e1');
    answer(entry, 0, 'error');
    assert.deepStrictEqual([row(convo, 'e1').state, row(convo, 'e1').stopFailed], ['running', true]);
    assert.strictEqual(changes(convo).pop().helpers[0].stopFailed, true, 'the page is sent it');
    assert.strictEqual(changes(convo).pop().helpers[1].stopFailed, undefined, 'the other row is not marked');
    stop({ [convo]: entry }, convo, 'e1');
    assert.strictEqual(entry.lines.length, 2, 'a new line');
    assert.notStrictEqual(entry.lines[1].request_id, entry.lines[0].request_id, 'with its own id');
    assert.deepStrictEqual(entry.lines[1].request, entry.lines[0].request);
    assert.strictEqual('stopFailed' in changes(convo).pop().helpers[0], false, 'the mark is gone');
  });

  test('a second Stop while one is under way writes nothing more', async () => {
    const { convo, entry } = open();
    await running(convo, entry, [call('f1', 'Explore'), call('f2', 'Explore')]);
    stop({ [convo]: entry }, convo, 'f1');
    stop({ [convo]: entry }, convo, 'f1');
    answer(entry, 0);
    stop({ [convo]: entry }, convo, 'f1');
    assert.strictEqual(entry.lines.length, 1);
  });

  test('a stop not answered within the time it is given sets stopFailed, and a later answer changes nothing', async (t) => {
    assert.strictEqual(SHIPPED.answerMs, 2000, 'as shipped, two seconds');
    const { convo, entry } = open();
    await running(convo, entry, [call('g1', 'Explore'), call('g2', 'Explore')]);
    helpers.STOP_ANSWER_MS = 500;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    stop({ [convo]: entry }, convo, 'g1');
    t.mock.timers.tick(499);
    assert.strictEqual('stopFailed' in row(convo, 'g1'), false, 'still waiting');
    t.mock.timers.tick(1);
    assert.strictEqual(row(convo, 'g1').stopFailed, true);
    const at = changes(convo).length;
    answer(entry, 0);
    assert.deepStrictEqual([row(convo, 'g1').state, row(convo, 'g1').stopFailed, changes(convo).length], ['running', true, at]);
  });

  test('a stop that lands after it was given up on still reads stopped by the person, and one Claude Code refused does not', async (t) => {
    const { convo, entry } = open();
    const calls = [call('h1', 'Explore'), call('h2', 'Explore'), call('h3', 'Explore')];
    await running(convo, entry, calls);
    assert.strictEqual(typeof SHIPPED.answerMs, 'number', 'helpers.STOP_ANSWER_MS is exported');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    stop({ [convo]: entry }, convo, 'h1');
    t.mock.timers.tick(SHIPPED.answerMs);
    stop({ [convo]: entry }, convo, 'h2');
    answer(entry, 1, 'error');
    assert.deepStrictEqual([row(convo, 'h1').stopFailed, row(convo, 'h2').stopFailed], [true, true]);
    ended(convo, entry, calls[0], 'stopped');
    ended(convo, entry, calls[1], 'killed');
    const [one, two] = [row(convo, 'h1'), row(convo, 'h2')];
    assert.deepStrictEqual([one.state, one.stoppedBy, 'stopFailed' in one], ['killed', 'person', false]);
    assert.deepStrictEqual([two.state, two.stoppedBy, 'stopFailed' in two], ['killed', undefined, false]);
  });

  test('an answer from another process, or to a line nobody wrote, is not the stop\'s answer', async () => {
    const { convo, entry } = open();
    await running(convo, entry, [call('i1', 'Explore'), call('i2', 'Explore')]);
    stop({ [convo]: entry }, convo, 'i1');
    const m = names('readControlAnswer');
    const at = changes(convo).length;
    m.readControlAnswer({ pid: 1 }, fx.controlResponse(entry.lines[0].request_id, 'error'));
    m.readControlAnswer(entry.process, fx.controlResponse('nobody', 'error'));
    m.readControlAnswer(entry.process, { type: 'control_response' });
    assert.strictEqual(changes(convo).length, at, 'nothing changed');
    answer(entry, 0, 'error');
    assert.strictEqual(row(convo, 'i1').stopFailed, true, 'its own answer is read');
  });

  test('the stopped row is kept in the record as the person\'s, and the others as they ended', async () => {
    const { convo, entry } = open();
    const calls = [call('j1', 'Explore'), call('j2', 'Plan')];
    await running(convo, entry, calls);
    stop({ [convo]: entry }, convo, 'j1');
    answer(entry, 0);
    ended(convo, entry, calls[0], 'stopped');
    ended(convo, entry, calls[1]);
    helpers.requestEnded(convo);
    const [kept] = transcripts.loadTranscript(convo).filter((e) => e.type === 'helpers');
    assert.ok(kept, 'the batch was kept');
    assert.deepStrictEqual(kept.rows.map((r) => [r.state, r.stoppedBy]), [['killed', 'person'], ['completed', undefined]]);
  });

  test('with helpers off, stop_helper writes nothing and changes nothing', async () => {
    const { convo, entry } = open();
    await running(convo, entry, [call('k1', 'Explore'), call('k2', 'Explore')]);
    const at = changes(convo).length;
    helpers.HELPERS_ENABLED = false;
    stop({ [convo]: entry }, convo, 'k1');
    assert.deepStrictEqual([entry.lines, changes(convo).length], [[], at]);
    helpers.HELPERS_ENABLED = true;
    stop({ [convo]: entry }, convo, 'k1');
    assert.strictEqual(entry.lines.length, 1, 'and with them on, the same message stops it');
  });
});

// ---------------------------------------------------------------------------
// A waiting row's Stop
// ---------------------------------------------------------------------------

describe('a waiting row\'s Stop', () => {
  const WAITING = "The person stopped this helper before it started. Don't start it again; say plainly that its part wasn't done.";
  const five = (p) => Array.from({ length: 5 }, (_, i) => call(`${p}${i + 1}`, 'Explore'));
  // Five running and `more` held behind them, in order.
  async function holding(p, more) {
    const { convo, entry } = open();
    const calls = [...five(p), ...more];
    const answers = ask(convo, entry, calls);
    await Promise.all(answers.slice(0, 5));
    for (const c of calls.slice(0, 5)) started(convo, entry, c);
    assert.deepStrictEqual(states(convo).slice(5), more.map(() => 'waiting'), 'the rest wait');
    return { convo, entry, calls, held: answers.slice(5) };
  }
  const settled = (promise) => Promise.race([promise.then(() => 'answered'), new Promise((r) => setImmediate(() => r('open')))]);

  test('the held call is refused at once with the stopped notice, and its row is kept, stopped by the person, with nothing left by a run it never had', async () => {
    const { convo, entry, held } = await holding('wa', [call('wa6', 'Plan')]);
    stop({ [convo]: entry }, convo, 'wa6');
    assert.deepStrictEqual(await held[0], { allow: false, notice: WAITING });
    const r = row(convo, 'wa6');
    assert.deepStrictEqual([r.state, r.stoppedBy, r.capped, r.report, r.durationMs, r.tokens], ['killed', 'person', undefined, null, null, null]);
    assert.strictEqual(changes(convo).pop().helpers.find((x) => x.toolUseId === 'wa6').stoppedBy, 'person', 'the page is sent it');
    assert.deepStrictEqual(entry.lines, [], 'no task to stop');
    assert.strictEqual(helpers.runningCount(convo), 5, 'the five run on');
    ended(convo, entry, call('wa1', 'Explore'));
    assert.deepStrictEqual([row(convo, 'wa6').state, helpers.runningCount(convo)], ['killed', 4], 'a slot freed later starts nothing');
  });

  test('a stopped waiting teammate joins the set', async () => {
    const { convo, entry, held } = await holding('wb', [call('wb6', 'ash')]);
    stop({ [convo]: entry }, convo, 'wb6');
    assert.deepStrictEqual(await held[0], { allow: false, notice: STOPPED_ASH }, 'refused as a stopped teammate');
    assert.deepStrictEqual(stopped(convo), ['ash']);
    const [again] = ask(convo, entry, [call('wb7', 'ash'), call('wb8', 'Plan')]);
    assert.deepStrictEqual(await again, { allow: false, notice: STOPPED_ASH }, 'and again');
  });

  test('a stopped waiting built-in helper adds nothing to the set', async () => {
    const { convo, entry, held } = await holding('wc', [call('wc6', 'Explore')]);
    stop({ [convo]: entry }, convo, 'wc6');
    assert.deepStrictEqual(await held[0], { allow: false, notice: WAITING });
    assert.deepStrictEqual(stopped(convo), []);
  });

  test('a second stop on a stopped waiting row', async () => {
    const { convo, entry, held } = await holding('wd', [call('wd6', 'Explore')]);
    stop({ [convo]: entry }, convo, 'wd6');
    await held[0];
    const at = changes(convo).length;
    stop({ [convo]: entry }, convo, 'wd6');
    assert.deepStrictEqual([entry.lines, changes(convo).length, row(convo, 'wd6').state], [[], at, 'killed'], 'the row is final');
  });

  test('stopping the first of two holds', async () => {
    const { convo, entry, held } = await holding('we', [call('we6', 'Explore'), call('we7', 'Explore'), call('we8', 'Explore')]);
    stop({ [convo]: entry }, convo, 'we6');
    assert.deepStrictEqual(await held[0], { allow: false, notice: WAITING });
    assert.deepStrictEqual(states(convo).slice(5), ['killed', 'waiting', 'waiting']);
    ended(convo, entry, call('we2', 'Explore'));
    assert.deepStrictEqual(await held[1], { allow: true }, 'the next held starts first');
    assert.strictEqual(await settled(held[2]), 'open', 'the one after it still waits');
    ended(convo, entry, call('we3', 'Explore'));
    assert.deepStrictEqual(await held[2], { allow: true });
    assert.deepStrictEqual(states(convo).slice(5), ['killed', 'running', 'running']);
  });

  test('one answer for a stop and a timeout', async (t) => {
    // The hold's own callback is kept and run by hand, so each can be run in
    // the tick the other is.
    const callbacks = [];
    const real = global.setTimeout;
    t.mock.method(global, 'setTimeout', (fn, ms, ...rest) => {
      if (ms !== helpers.HELPER_HOLD_MS) return real(fn, ms, ...rest);
      callbacks.push(fn);
      return real(() => {}, 0);
    });
    const one = await holding('wf', [call('wf6', 'Explore')]);
    stop({ [one.convo]: one.entry }, one.convo, 'wf6');
    callbacks[0]();
    assert.deepStrictEqual(await one.held[0], { allow: false, notice: WAITING }, 'the stop first: its answer');
    assert.deepStrictEqual([row(one.convo, 'wf6').state, row(one.convo, 'wf6').stoppedBy, row(one.convo, 'wf6').capped], ['killed', 'person', undefined]);
    const two = await holding('wg', [call('wg6', 'Explore')]);
    callbacks[1]();
    stop({ [two.convo]: two.entry }, two.convo, 'wg6');
    assert.deepStrictEqual(await two.held[0], { allow: false, notice: helpers.NOTICES.cap }, 'the timeout first: its answer');
    assert.deepStrictEqual([row(two.convo, 'wg6').state, row(two.convo, 'wg6').stoppedBy, row(two.convo, 'wg6').capped], ['killed', undefined, true]);
    assert.strictEqual(callbacks.length, 2, 'each hold has one timer');
  });

  test('a waiting row\'s stop in another conversation, or under a replaced lead, is ignored', async () => {
    const one = await holding('wh', [call('wh6', 'Explore')]);
    const two = open();
    stop({ [one.convo]: one.entry, [two.convo]: two.entry }, two.convo, 'wh6');
    stop({ [one.convo]: lead() }, one.convo, 'wh6');
    assert.strictEqual(await settled(one.held[0]), 'open');
    stop({ [one.convo]: one.entry }, one.convo, 'wh6');
    assert.deepStrictEqual(await one.held[0], { allow: false, notice: WAITING });
  });
});

// ---------------------------------------------------------------------------
// Stop all
// ---------------------------------------------------------------------------

// The page's cancel, through the handler, for a conversation whose live entry
// is `entry`. A stopped process is never signaled here.
function cancel(convo, entry, more = {}) {
  const ctx = { processes: new Map([[convo, entry]]), pendingPermissions: new Map(), broadcast: (s) => sent.push(JSON.parse(s)) };
  entry.interrupt = () => {};
  control.handleCancel(ctx, null, { type: 'cancel', conversationId: convo, ...more });
  return ctx;
}

describe('Stop all', () => {
  test('ends every running and waiting row as the person\'s, before the page is told the reply was cancelled, and empties the stopped set', async () => {
    const { convo, entry } = open();
    const calls = [call('va1', 'ash'), ...Array.from({ length: 5 }, (_, i) => call(`va${i + 2}`, 'Explore'))];
    const answers = ask(convo, entry, calls);
    await Promise.all(answers.slice(0, 5));
    for (const c of calls.slice(0, 5)) started(convo, entry, c);
    stop({ [convo]: entry }, convo, 'va1');
    assert.deepStrictEqual(stopped(convo), ['ash']);
    cancel(convo, entry, { all: true });
    assert.deepStrictEqual(await answers[5], { allow: false });
    assert.deepStrictEqual(changes(convo).pop().helpers.map((r) => [r.state, r.stoppedBy]), Array(6).fill(['killed', 'person']));
    const kinds = sent.map((m) => m.subtype || m.type);
    assert.ok(kinds.lastIndexOf('helpers_changed') < kinds.indexOf('cancelled') && kinds.includes('cancelled'), `the rows first: ${kinds}`);
    assert.deepStrictEqual(stopped(convo), [], 'a new request starts with none');
    assert.strictEqual(helpers.runningCount(convo), 0);
  });

  test('a row whose stop failed loses the mark', async () => {
    const { convo, entry } = open();
    const calls = [call('vb1', 'Explore'), call('vb2', 'Explore')];
    await running(convo, entry, calls);
    stop({ [convo]: entry }, convo, 'vb1');
    answer(entry, 0, 'error');
    assert.strictEqual(row(convo, 'vb1').stopFailed, true);
    cancel(convo, entry, { all: true });
    assert.deepStrictEqual(changes(convo).pop().helpers.map((r) => [r.state, r.stoppedBy, r.stopFailed]), Array(2).fill(['killed', 'person', undefined]));
  });

  test('a call of the lead\'s message that reaches the hook after it is refused, and adds no row', async () => {
    const { convo, entry } = open();
    const calls = [call('vc1', 'Explore'), call('vc2', 'Explore')];
    helpers.placeMessage(convo, entry, calls);
    const put = (c) => helpers.answerAgentRequest({ convoId: convo, askedBy: 'wren', data: { tool_use_id: c.id, tool_input: c.input } });
    assert.deepStrictEqual(await put(calls[0]), { allow: true });
    cancel(convo, entry, { all: true });
    assert.deepStrictEqual(await put(calls[1]), { allow: false, notice: helpers.NOTICES.unmatched });
    assert.deepStrictEqual(helpers.helperRows(convo), []);
    assert.deepStrictEqual(changes(convo).pop().helpers.map((r) => [r.toolUseId, r.stoppedBy]), [['vc1', 'person']], 'only the one that ran');
  });

  test('a lead\'s close ends its rows as no one\'s stop, and Stop all as the person\'s', async () => {
    const one = open();
    await running(one.convo, one.entry, [call('vd1', 'Explore')]);
    helpers.leadClosed(one.convo, one.entry.process);
    assert.deepStrictEqual(changes(one.convo).pop().helpers.map((r) => [r.state, r.stoppedBy]), [['killed', undefined]]);
    const two = open();
    await running(two.convo, two.entry, [call('vd2', 'Explore')]);
    cancel(two.convo, two.entry, { all: true });
    assert.deepStrictEqual(changes(two.convo).pop().helpers.map((r) => [r.state, r.stoppedBy]), [['killed', 'person']]);
  });

  test('it ends the helpers of a lead that has been replaced too', async () => {
    const { convo, entry } = open();
    await running(convo, entry, [call('ve1', 'Explore')]);
    cancel(convo, lead(), { all: true });
    assert.deepStrictEqual(changes(convo).pop().helpers.map((r) => [r.state, r.stoppedBy]), [['killed', 'person']]);
    assert.strictEqual(helpers.runningCount(convo), 0);
  });
});

// ---------------------------------------------------------------------------
// A stopped call Claude Code then refuses
// ---------------------------------------------------------------------------

test('a call the person stopped before it started, that Claude Code then refuses, is kept as theirs, and its teammate stays stopped', async () => {
  const { convo, entry } = open();
  await Promise.all(ask(convo, entry, [call('rs1', 'ash'), call('rs2', 'Explore')]));
  stop({ [convo]: entry }, convo, 'rs1');
  assert.deepStrictEqual(entry.lines, [], 'its task is not known');
  names('readLeadResult').readLeadResult(convo, fx.leadToolResult('rs1', 'The call was refused.', true));
  const r = row(convo, 'rs1');
  assert.deepStrictEqual(r && [r.state, r.stoppedBy, r.report, r.durationMs, r.tokens], ['killed', 'person', null, null, null]);
  assert.strictEqual(helpers.runningCount(convo), 1);
  assert.deepStrictEqual(stopped(convo), ['ash']);
  started(convo, entry, call('rs1', 'ash'));
  assert.deepStrictEqual([entry.lines, row(convo, 'rs1').state], [[], 'killed'], 'a late start stops nothing more');
});

// ---------------------------------------------------------------------------
// A Codex lead's turn ending
// ---------------------------------------------------------------------------

test('a Codex row that ends with its lead\'s turn is the person\'s when they stopped that turn, and no one\'s otherwise', () => {
  const rec = (id) => ({ threadId: id, leadThreadId: 'thread-fern', leadTurnId: 'turn-fern', name: id, role: null, state: 'running', turnId: `turn-${id}`, step: null, file: null, capped: false });
  const ctl = (cancelled) => ({ interrupt: async () => {}, steer: async () => {}, queue: () => {}, cancelled: () => cancelled });
  const seen = [true, false].map((cancelled, i) => {
    const convo = `stop-unit-codex-${i}`;
    const r = rec(`rates-${i}`);
    helpers.codexHelper(convo, 'fern', r, 'start', ctl(cancelled));
    helpers.codexHelper(convo, 'fern', Object.assign(r, { state: 'killed' }), 'end', ctl(cancelled));
    const [ended] = changes(convo).pop().helpers;
    return [ended.state, ended.stoppedBy];
  });
  assert.deepStrictEqual(seen, [['killed', 'person'], ['killed', undefined]]);
});

test('a Codex batch whose row\'s Stop is unanswered when its lead\'s turn ends is kept once it is answered, as the row then reads', async () => {
  const entry = (role, agent, text) => ({ role, agent, text, timestamp: new Date().toISOString() });
  const settled = () => new Promise((resolve) => { setImmediate(resolve); });
  // How the helper ended, what its interrupt answered, and what is kept.
  const cases = [['killed', 'error', undefined], ['killed', 'success', 'person'], ['completed', 'success', undefined]];
  for (const [i, [state, how, stoppedBy]] of cases.entries()) {
    const convo = `stop-unit-codex-kept-${i}`;
    transcripts.convoTranscripts.set(convo, [entry('user', null, 'go')]);
    const keptRows = () => transcripts.loadTranscript(convo).filter((t) => t.type === 'helpers').map((t) => t.rows.map((r) => [r.state, r.stoppedBy]));
    let answered;
    const ctl = { interrupt: () => new Promise((resolve, reject) => { answered = how === 'success' ? resolve : reject; }), steer: async () => {}, queue: () => {}, cancelled: () => false };
    const rec = { threadId: `kept-${i}`, leadThreadId: 'thread-fern', leadTurnId: `turn-kept-${i}`, name: 'rates', role: null, state: 'running', turnId: 'turn-rates', step: null, file: null, capped: false };
    const mark = helpers.transcriptMark(convo);
    helpers.codexHelper(convo, 'fern', rec, 'start', ctl);
    stop({ [convo]: { agentId: 'fern', exited: false, _turnThreadId: 'thread-fern' } }, convo, rec.threadId);
    helpers.codexHelper(convo, 'fern', Object.assign(rec, { state }), 'end', ctl);
    transcripts.loadTranscript(convo).push(entry('agent', 'fern', 'Fern started one.'));
    helpers.turnStored(convo, 'fern', mark, `turn-kept-${i}`);
    assert.deepStrictEqual(keptRows(), [], 'not before the stop is answered');
    answered(how === 'error' ? new Error('no turn') : undefined);
    await settled();
    const [live] = helpers.helperRows(convo);
    assert.deepStrictEqual([live.state, live.stoppedBy], [state, stoppedBy]);
    assert.deepStrictEqual(keptRows(), [[[state, stoppedBy]]], 'kept once, as the row reads');
  }
});

// Each message names a row the conversation's own run doesn't hold running,
// so nothing is written. Each test also stops a row that may be, which is.
describe('stop_helper outside its run is ignored', () => {
  test('stop_helper outside its run is ignored: another conversation\'s row', async () => {
    const one = open();
    const two = open();
    await running(one.convo, one.entry, [call('m1', 'Explore'), call('m2', 'Explore')]);
    await running(two.convo, two.entry, [call('m3', 'Explore'), call('m4', 'Explore')]);
    const entries = { [one.convo]: one.entry, [two.convo]: two.entry };
    stop(entries, two.convo, 'm1');
    assert.deepStrictEqual([one.entry.lines, two.entry.lines], [[], []]);
    stop(entries, one.convo, 'm1');
    assert.deepStrictEqual([one.entry.lines.length, two.entry.lines.length], [1, 0], 'its own conversation stops it');
  });

  test('stop_helper outside its run is ignored: a row that has finished', async () => {
    const { convo, entry } = open();
    const calls = [call('n1', 'Explore'), call('n2', 'Explore')];
    await running(convo, entry, calls);
    ended(convo, entry, calls[0]);
    stop({ [convo]: entry }, convo, 'n1');
    assert.deepStrictEqual([entry.lines, row(convo, 'n1').state], [[], 'completed']);
    stop({ [convo]: entry }, convo, 'n2');
    assert.strictEqual(entry.lines.length, 1);
  });

  test('stop_helper outside its run is ignored: an id no row has', async () => {
    const { convo, entry } = open();
    await running(convo, entry, [call('o1', 'Explore'), call('o2', 'Explore')]);
    stop({ [convo]: entry }, convo, 'task_o1');
    assert.deepStrictEqual(entry.lines, []);
    stop({ [convo]: entry }, convo, 'o1');
    assert.strictEqual(entry.lines.length, 1);
  });

  test('stop_helper outside its run is ignored: an id that is not a string', async () => {
    const { convo, entry } = open();
    await running(convo, entry, [call('p1', 'Explore'), call('p2', 'Explore')]);
    for (const id of [undefined, null, 1, {}, ['p1'], true]) stop({ [convo]: entry }, convo, id);
    assert.deepStrictEqual(entry.lines, []);
    stop({ [convo]: entry }, convo, 'p1');
    assert.strictEqual(entry.lines.length, 1);
  });

  test('stop_helper outside its run is ignored: the run\'s lead has been replaced', async () => {
    const { convo, entry } = open();
    await running(convo, entry, [call('q1', 'Explore'), call('q2', 'Explore')]);
    const next = lead();
    stop({ [convo]: next }, convo, 'q1');
    assert.deepStrictEqual([entry.lines, next.lines], [[], []]);
    stop({ [convo]: entry }, convo, 'q1');
    assert.strictEqual(entry.lines.length, 1, 'under its own lead it is stopped');
  });

  test('stop_helper outside its run is ignored: the lead has exited, or has no live entry', async () => {
    const { convo, entry } = open();
    await running(convo, entry, [call('r1', 'Explore'), call('r2', 'Explore')]);
    stop({}, convo, 'r1');
    stop({ [convo]: { ...entry, exited: true } }, convo, 'r1');
    entry.process.exitCode = 0;
    stop({ [convo]: entry }, convo, 'r1');
    entry.process.exitCode = null;
    entry.process.signalCode = 'SIGKILL';
    stop({ [convo]: entry }, convo, 'r1');
    assert.deepStrictEqual(entry.lines, []);
    entry.process.signalCode = null;
    stop({ [convo]: entry }, convo, 'r1');
    assert.strictEqual(entry.lines.length, 1);
  });
});

// ---------------------------------------------------------------------------
// The stopped set
// ---------------------------------------------------------------------------

describe('a stopped teammate is not started again in the request', () => {
  const answerFor = async (convo, entry, c) => (await Promise.all(ask(convo, entry, [c, call(`${c.id}-beside`, 'Explore')])))[0];

  test('stopped set refuses, then empties at request end', async () => {
    const { convo, entry } = open();
    const ash = call('s1', 'ash');
    await running(convo, entry, [ash, call('s2', 'Explore')]);
    stop({ [convo]: entry }, convo, 's1');
    answer(entry, 0);
    ended(convo, entry, ash, 'stopped');
    assert.deepStrictEqual(stopped(convo), ['ash']);
    assert.deepStrictEqual(await answerFor(convo, entry, call('s3', 'ash')), { allow: false, notice: STOPPED_ASH });
    for (const id of ['s2', 's3-beside']) ended(convo, entry, call(id, 'Explore'));
    assert.strictEqual(helpers.runningCount(convo), 0);
    helpers.requestEnded(convo);
    assert.deepStrictEqual(stopped(convo), [], 'the request is over');
    assert.strictEqual(helpers.placeMessage(convo, entry, [call('s4', 'ash')]).kind, 'handoff', 'a lone call in a new request hands over');
  });

  test('the lead closing empties it too', async () => {
    const { convo, entry } = open();
    const ash = call('t1', 'ash');
    await running(convo, entry, [ash, call('t2', 'Explore')]);
    stop({ [convo]: entry }, convo, 't1');
    ended(convo, entry, ash, 'stopped');
    assert.deepStrictEqual(stopped(convo), ['ash']);
    helpers.leadClosed(convo, entry.process);
    assert.deepStrictEqual(stopped(convo), []);
  });

  test('a teammate whose stop is still under way is refused as well, under any description', async () => {
    const { convo, entry } = open();
    await running(convo, entry, [call('u1', 'ash'), call('u2', 'Explore')]);
    stop({ [convo]: entry }, convo, 'u1');
    assert.deepStrictEqual(await answerFor(convo, entry, call('u3', 'ash', 'Something else entirely')), { allow: false, notice: STOPPED_ASH });
  });

  test('a stop that failed leaves the teammate running and not stopped', async () => {
    const { convo, entry } = open();
    await running(convo, entry, [call('v1', 'ash'), call('v2', 'Explore')]);
    stop({ [convo]: entry }, convo, 'v1');
    assert.deepStrictEqual(stopped(convo), ['ash']);
    answer(entry, 0, 'error');
    assert.deepStrictEqual(stopped(convo), []);
  });

  test('a stopped built-in helper adds nothing: the next one is new work', async () => {
    const { convo, entry } = open();
    const explore = call('w1', 'Explore');
    await running(convo, entry, [explore, call('w2', 'ash')]);
    stop({ [convo]: entry }, convo, 'w1');
    assert.strictEqual(entry.lines.length, 1);
    ended(convo, entry, explore, 'stopped');
    assert.strictEqual(row(convo, 'w1').stoppedBy, 'person');
    assert.deepStrictEqual(stopped(convo), []);
    assert.deepStrictEqual(await answerFor(convo, entry, call('w3', 'Explore')), { allow: true });
  });
});

test('a lone call for a stopped teammate, once no helper runs, is refused and never a handoff', async () => {
  const { convo, entry } = open();
  const [ash, beside] = [call('l1', 'ash'), call('l2', 'Explore')];
  await running(convo, entry, [ash, beside]);
  ended(convo, entry, beside);
  stop({ [convo]: entry }, convo, 'l1');
  answer(entry, 0);
  ended(convo, entry, ash, 'stopped');
  assert.deepStrictEqual([row(convo, 'l1').stoppedBy, helpers.runningCount(convo), helpers.helperRows(convo).some((r) => r.capped)], ['person', 0, false], 'nothing runs, and the cap refused nothing');
  const again = call('l3', 'ash', 'Something else entirely');
  const placed = helpers.placeMessage(convo, entry, [again]);
  assert.strictEqual(placed.kind, 'helpers', 'not a handoff');
  assert.deepStrictEqual(placed.calls.map((c) => c.verdict), [{ kind: 'refused', notice: STOPPED_ASH }]);
  const put = (c) => helpers.answerAgentRequest({ convoId: convo, askedBy: entry.agentId, data: { tool_use_id: c.id, tool_input: c.input } });
  assert.deepStrictEqual(await put(again), { allow: false, notice: STOPPED_ASH }, 'the hook is told why');
  assert.strictEqual(helpers.runningCount(convo), 0);
  // Alone in the same request, one who wasn't stopped is handed over to.
  assert.strictEqual(helpers.placeMessage(convo, entry, [call('l4', 'example-research-lead')]).kind, 'handoff');
});
