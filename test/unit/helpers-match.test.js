'use strict';
// A CALL'S HOOK REQUEST WAITS FOR THE MESSAGE ITS CALL IS IN.
//
// Claude Code runs an Agent call's hook as soon as that call's own block is
// written, while the message's later calls are still being written. A lead's
// calls are decided together when its message ends, so a request that comes
// before then waits: for as long as the message takes once its block's start
// has been read, and for a short match wait when no block of its own is known.
// Nothing waits for good: a message that is cut off, a lead that closes, a
// person who stops everyone and a message that never ends each refuse what
// waits on it, and so does an error the lead's own stream brings for a call
// before it was let in.
//
// These drive the real stream reader over a fake process, with mock timers
// for the clock, and put each request to the function the hook's route calls.
//
// The team: Wren leads; Ash and Rowan (agent name example-research-lead)
// report to Wren.
const { test, describe, before, after, afterEach } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..', '..');
const fx = require('../fixtures/stream-json.js');
const config = require(path.join(ROOT, 'lib', 'config.js'));
const engineLib = require(path.join(ROOT, 'lib', 'delegation', 'engine.js'));
const helpers = require(path.join(ROOT, 'lib', 'delegation', 'helpers.js'));
const control = require(path.join(ROOT, 'lib', 'protocol', 'handlers', 'process-control.js'));
const { readConversations } = require(path.join(ROOT, 'lib', 'store', 'persistence.js'));
const { makeWorkspace, agentFile, cleanup } = require('../helpers/workspace.js');

const SHIPPED = { message: helpers.MESSAGE_WAIT_MS, hook: helpers.HOOK_LIMIT_MS, match: helpers.MATCH_WAIT_MS };
const MATCH = 2000;
const MESSAGE = 150000;
const UNMATCHED = { allow: false, notice: "This call couldn't be matched to the lead's message, so it didn't start. Do this part yourself." };
const CAPPED = { allow: false, notice: 'At most five helpers run at once. Wait for these to report back, then start the rest.' };

let sent = [];
let cards = [];
let prev;
let engine;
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
    // As the server's: what it returns takes the card down unanswered.
    requestServerPermission: (req) => { cards.push(req); return () => { req.down = true; }; },
  });
  const deps = {};
  for (const name of engineLib.DEP_NAMES) deps[name] = () => {};
  Object.assign(deps, { processes: new Map(), MAX_CONSECUTIVE_AGENT_RESUMES: 3, RESTORE_DELAY_MS: 0 });
  engine = engineLib.createDelegationEngine(deps);
});
const leads = new Set();
afterEach(() => {
  for (const lead of leads) lead.proc.emit('close', 0);
  leads.clear();
  sent = [];
  cards = [];
  helpers.HELPERS_ENABLED = true;
  helpers.MATCH_WAIT_MS = SHIPPED.match;
  helpers.MESSAGE_WAIT_MS = SHIPPED.message;
  helpers.HOOK_LIMIT_MS = SHIPPED.hook;
});
after(() => {
  helpers.HELPERS_ENABLED = prev.enabled;
  helpers.wireHelpersDeps(prev.deps);
  config.setWorkspace(prev.workspace);
  cleanup();
});

// ---------------------------------------------------------------------------
// A lead's process, its message and the requests for its calls
// ---------------------------------------------------------------------------

let n = 0;
// A lead's process wired as a spawn wires it. Its process has no pid, so
// nothing real is ever signaled.
function lead(convo = `match-unit-${++n}`, agentId = 'wren') {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  Object.assign(proc, { stdin: { writable: true, write() {}, end() {} }, pid: undefined, exitCode: null, signalCode: null, kill() {} });
  const entry = {
    process: proc, agentId, processId: `p-${convo}`, runtime: 'claude',
    buffer: '', responseText: '', toolCalls: [], exited: false, pendingAgentTools: null, deliveredTurns: [],
  };
  engine.wireProcessHandlers(entry, convo, null, { enableInterception: true, onResult: (e) => { e.responseText = ''; } });
  const it = { convo, proc, entry, agentId };
  it.emit = (...lines) => { for (const l of lines) proc.stdout.emit('data', Buffer.from(`${JSON.stringify(l)}\n`)); };
  leads.add(it);
  return it;
}
const call = (id, type = 'Explore', more = {}) => ({ id, input: { subagent_type: type, description: `Part ${id}`, prompt: `Brief ${id}.`, ...more } });
const explores = (count, prefix) => Array.from({ length: count }, (_, i) => call(`${prefix}${i + 1}`));
const start = (c, index = 1) => fx.toolUseStart('Agent', index, c.id);
const block = (c, index = 1) => fx.toolUseFlow('Agent', c.input, index, c.id);
const begins = () => fx.messageStart();
const ends = () => [fx.messageDelta('tool_use'), fx.messageStop()];
const result = () => fx.result({ text: 'Done.' });

// A request for one call: its answer as it stands, undefined while it waits.
function put(it, c, askedBy = it.agentId) {
  const asked = { answer: undefined };
  asked.reply = helpers.answerAgentRequest({ convoId: it.convo, askedBy, data: { tool_name: 'Agent', tool_use_id: c.id, tool_input: c.input } })
    .then((answer) => { asked.answer = answer; });
  return asked;
}
// Everything already decided has reached its request.
async function settled() { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); }
const answersOf = async (asked) => { await settled(); return asked.map((a) => a.answer); };
// The clock, moved by the test alone.
function clock(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  return async (ms) => { t.mock.timers.tick(ms); await settled(); };
}
const rows = (it) => helpers.helperRows(it.convo).map((r) => r.toolUseId);
const states = (it) => helpers.helperRows(it.convo).map((r) => r.state);
const cardsIn = (it) => cards.filter((c) => c.convoId === it.convo);
const onCard = (card) => card.grading.helpers.map((x) => x.agent);
const allowCard = (it) => cardsIn(it)[0].onDecision(true, null, { card: true });
// A refused call leaves nothing behind it.
function nothingOf(it, c, label) {
  assert.ok(!rows(it).includes(c.id), `${label}: no row`);
  assert.ok(!cardsIn(it).some((card) => card.grading.helpers.length === 0 || JSON.stringify(card.grading.helpers).includes(`Part ${c.id}`)), `${label}: no card`);
}

// ---------------------------------------------------------------------------
// The wait for the message's end
// ---------------------------------------------------------------------------

describe('a request for a call in a message still being written', () => {
  test('a request that comes once its block has started waits for the message to end, however far past the match wait, and is answered by its placement', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [one, two] = explores(2, 'after-start-');
    it.emit(begins(), ...block(one, 1));
    const first = put(it, one);
    await tick(MATCH * 20);
    assert.strictEqual(first.answer, undefined, 'the message is still open');
    it.emit(...block(two, 2));
    const second = put(it, two);
    await tick(MATCH * 20);
    assert.deepStrictEqual(await answersOf([first, second]), [undefined, undefined]);
    assert.deepStrictEqual(rows(it), [], 'nothing has started');
    it.emit(...ends());
    assert.deepStrictEqual(await answersOf([first, second]), [{ allow: true }, { allow: true }]);
    assert.deepStrictEqual(rows(it), [one.id, two.id]);
  });

  test('a request that comes before its block has started waits for the message to end too, once the start is read', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [one, two] = explores(2, 'before-start-');
    it.emit(begins());
    const early = put(it, one);
    await tick(MATCH - 1);
    it.emit(start(one));
    await tick(MATCH * 20);
    assert.strictEqual(early.answer, undefined, 'the block\'s start was read inside the match wait');
    it.emit(...block(one, 1).slice(1), ...block(two, 2), ...ends());
    assert.deepStrictEqual(await answersOf([early, put(it, two)]), [{ allow: true }, { allow: true }]);
  });

  test('a message ended by its result, with no message_stop, answers the calls it finished', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [one, two] = explores(2, 'result-');
    it.emit(begins(), ...block(one, 1), ...block(two, 2));
    const asked = [put(it, one), put(it, two)];
    await tick(MATCH * 2);
    assert.deepStrictEqual(await answersOf(asked), [undefined, undefined]);
    it.emit(result());
    assert.deepStrictEqual(await answersOf(asked), [{ allow: true }, { allow: true }]);
  });

  test('a lead\'s next message has its own wait: a call of it isn\'t answered by the one before', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [one, two] = explores(2, 'next-own-');
    it.emit(begins(), ...block(one), ...ends());
    assert.deepStrictEqual(await answersOf([put(it, one)]), [{ allow: true }]);
    it.emit(begins(), ...block(two));
    const waiting = put(it, two);
    await tick(MATCH * 2);
    assert.strictEqual(waiting.answer, undefined);
    it.emit(...ends());
    assert.deepStrictEqual(await answersOf([waiting]), [{ allow: true }]);
  });

  // The waits here are real timers, each long enough to be told from any other.
  test('each wait has one timer at a time, cleared as it is answered or refused, and none keeps the process alive', async (t) => {
    helpers.MATCH_WAIT_MS = 3333333;
    helpers.MESSAGE_WAIT_MS = 4444444;
    const made = [];
    const cleared = new Set();
    const realSet = global.setTimeout;
    const realClear = global.clearTimeout;
    t.mock.method(global, 'setTimeout', (fn, ms, ...rest) => {
      const timer = realSet(fn, ms, ...rest);
      if (ms > 1000000) made.push(timer);
      return timer;
    });
    t.mock.method(global, 'clearTimeout', (timer) => { cleared.add(timer); return realClear(timer); });
    t.after(() => made.forEach((timer) => realClear(timer)));
    const live = () => made.filter((timer) => !cleared.has(timer)).length;
    const it = lead();
    const [one, two] = explores(2, 'timers-');
    it.emit(begins());
    const early = put(it, one);
    assert.deepStrictEqual([made.length, live()], [1, 1], 'the match wait');
    it.emit(...block(one));
    assert.deepStrictEqual([made.length, live()], [2, 1], 'then the message\'s, in its place');
    it.emit(...ends());
    assert.deepStrictEqual(await answersOf([early]), [{ allow: true }]);
    assert.strictEqual(live(), 0, 'cleared by its answer');
    it.emit(begins(), ...block(two));
    const late = put(it, two);
    assert.deepStrictEqual([made.length, live()], [3, 1]);
    it.proc.emit('close', 0);
    assert.deepStrictEqual(await answersOf([late]), [UNMATCHED]);
    assert.strictEqual(live(), 0, 'and by its refusal');
    assert.ok(made.every((timer) => timer.hasRef() === false), 'none keeps the process alive');
  });
});

// ---------------------------------------------------------------------------
// Anything else is refused, and nothing waits for good
// ---------------------------------------------------------------------------

describe('a request no message answers is refused', () => {
  test('as shipped, a request waits 2 seconds for its block and 150 seconds for its message to end', () => {
    assert.deepStrictEqual([SHIPPED.match, SHIPPED.message], [2000, 150000]);
  });

  test('an id in no message is refused after the match wait', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [known, stray] = explores(2, 'no-message-');
    it.emit(begins(), ...block(known));
    const own = put(it, known);
    const asked = put(it, stray);
    await tick(MATCH - 1);
    assert.strictEqual(asked.answer, undefined, 'it waits for a match first');
    await tick(1);
    assert.deepStrictEqual(asked.answer, UNMATCHED);
    assert.strictEqual(own.answer, undefined, 'the message\'s own call waits on');
    it.emit(...ends());
    assert.deepStrictEqual(await answersOf([own]), [{ allow: true }]);
    nothingOf(it, stray, 'the stray');
    assert.strictEqual(helpers.runningCount(it.convo), 1, 'and no count');
  });

  test('an id in another lead\'s message is refused after the match wait, and that lead\'s own request is answered by the message', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [one, two] = explores(2, 'other-lead-');
    const other = lead(it.convo, 'ash');
    other.emit(begins(), ...block(two));
    it.emit(begins(), ...block(one));
    const own = put(it, one);
    const asked = put(it, one, 'ash');
    const others = put(other, two);
    await tick(MATCH - 1);
    assert.strictEqual(asked.answer, undefined);
    await tick(1);
    assert.deepStrictEqual(asked.answer, UNMATCHED);
    assert.deepStrictEqual(await answersOf([own, others]), [undefined, undefined], 'each lead\'s own waits on');
    it.emit(...ends());
    assert.deepStrictEqual(await answersOf([own, others]), [{ allow: true }, undefined], 'one lead\'s end is not the other\'s');
    assert.strictEqual(helpers.runningCount(it.convo), 1);
  });

  test('an id in a helper\'s own message is refused after the match wait, and the helper\'s message ends nothing of the lead\'s', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [parent, own] = explores(2, 'helper-');
    const inner = call('helper-inner');
    const line = (l) => fx.helperLine(l, parent.id);
    it.emit(begins(), ...block(own));
    const waiting = put(it, own);
    it.emit(line(begins()), ...block(inner, 1).map(line));
    const asked = put(it, inner);
    await tick(MATCH - 1);
    assert.strictEqual(asked.answer, undefined);
    await tick(1);
    assert.deepStrictEqual(asked.answer, UNMATCHED);
    it.emit(...ends().map(line));
    assert.deepStrictEqual(await answersOf([waiting]), [undefined], 'the lead\'s message is still open');
    it.emit(...ends());
    assert.deepStrictEqual(await answersOf([waiting]), [{ allow: true }]);
    nothingOf(it, inner, 'the helper\'s call');
    assert.deepStrictEqual(rows(it), [own.id]);
  });

  for (const [what, cut] of [
    ['a block that never closed', (c) => block(c, 1).slice(0, -1)],
    ['an input that isn\'t JSON', (c) => [start(c), fx.inputJsonDelta('{"subagent_type": "Exp', 1), fx.contentBlockStop(1)]],
  ]) {
    test(`${what} is refused as its message ends, and the message's other call starts`, async (t) => {
      const tick = clock(t);
      const it = lead();
      const [bad, good] = explores(2, `cut-${n}-`);
      it.emit(begins(), ...cut(bad), ...block(good, 2));
      const asked = [put(it, bad), put(it, good)];
      await tick(MATCH * 2);
      assert.deepStrictEqual(await answersOf(asked), [undefined, undefined]);
      it.emit(...ends());
      assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, { allow: true }], 'at once');
      assert.deepStrictEqual(await answersOf([put(it, bad)]), [UNMATCHED], 'and at once when it is asked again');
      nothingOf(it, bad, what);
      assert.strictEqual(helpers.runningCount(it.convo), 1);
    });

    test(`${what} is refused as its message ends when nothing else was placed`, async (t) => {
      const tick = clock(t);
      const it = lead();
      const bad = call(`lone-cut-${n}`);
      it.emit(begins(), ...cut(bad));
      const asked = put(it, bad);
      await tick(MATCH * 2);
      assert.strictEqual(asked.answer, undefined);
      it.emit(...ends());
      assert.deepStrictEqual(await answersOf([asked, put(it, bad)]), [UNMATCHED, UNMATCHED]);
      nothingOf(it, bad, what);
    });
  }

  test('a call waiting for its message is refused at once when the lead\'s process closes, and another process closing leaves it', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [one, two] = explores(2, 'close-');
    it.emit(begins(), ...block(one), start(two, 2));
    const asked = [put(it, one), put(it, two)];
    await tick(MATCH * 2);
    lead(it.convo).proc.emit('close', 0);
    assert.deepStrictEqual(await answersOf(asked), [undefined, undefined], 'another process is not this lead\'s');
    it.proc.emit('close', null, 'SIGKILL');
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, UNMATCHED]);
    assert.deepStrictEqual(await answersOf([put(it, one)]), [UNMATCHED], 'and one asked for after it');
    for (const c of [one, two]) nothingOf(it, c, 'after the close');
  });

  test('a call waiting for its message is refused at once when the person stops everyone', async (t) => {
    const tick = clock(t);
    const it = lead();
    const ash = call('stop-ash', 'ash');
    const other = call('stop-other');
    it.emit(begins(), ...block(ash), start(other, 2));
    const asked = [put(it, ash), put(it, other)];
    await tick(MATCH * 2);
    assert.deepStrictEqual(await answersOf(asked), [undefined, undefined]);
    it.entry.interrupt = () => {};
    const ctx = { processes: new Map([[it.convo, it.entry]]), pendingPermissions: new Map(), broadcast() {} };
    control.handleCancel(ctx, null, { type: 'cancel', conversationId: it.convo, all: true });
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, UNMATCHED]);
    assert.deepStrictEqual(await answersOf([put(it, ash)]), [UNMATCHED], 'and one asked for after it');
    for (const c of [ash, other]) nothingOf(it, c, 'after Stop all');
  });

  test('a call waiting for its message is refused at once when the lead\'s next message begins, and is no part of that one\'s batch', async (t) => {
    const tick = clock(t);
    const it = lead();
    const ash = call('next-ash', 'ash');
    const cutOff = call('next-cut', 'example-research-lead');
    const [one, two] = explores(2, 'next-');
    it.emit(begins(), ...block(ash, 1), start(cutOff, 2));
    const asked = [put(it, ash), put(it, cutOff)];
    await tick(MATCH * 2);
    it.emit(begins());
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, UNMATCHED]);
    // The same block indexes again, so one left unfinished could take the new
    // message's input for its own.
    it.emit(...block(one, 1), ...block(two, 2), ...ends());
    assert.deepStrictEqual(await answersOf([put(it, one), put(it, two), put(it, ash)]), [{ allow: true }, { allow: true }, UNMATCHED]);
    assert.deepStrictEqual(helpers.stateOf(it.convo).latest.ids, [one.id, two.id]);
    for (const c of [ash, cutOff]) nothingOf(it, c, 'the message cut off');
  });

  test('a message that never ends', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [one, two] = explores(2, 'never-');
    it.emit(begins());
    const early = put(it, one);
    await tick(1500);
    it.emit(...block(one, 1), ...block(two, 2));
    const later = put(it, two);
    await tick(MESSAGE - 1500 - 1);
    assert.deepStrictEqual(await answersOf([early, later]), [undefined, undefined]);
    await tick(1);
    assert.deepStrictEqual(await answersOf([early, later]), [UNMATCHED, undefined], 'from when it came, not from its block');
    await tick(1500 - 1);
    assert.strictEqual(later.answer, undefined);
    await tick(1);
    assert.deepStrictEqual(later.answer, UNMATCHED);
    for (const c of [one, two]) nothingOf(it, c, 'the open message');
    assert.strictEqual(helpers.runningCount(it.convo), 0);
  });

  test('the limit on an open message is read as each request waits', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [one, two] = explores(2, 'limit-');
    it.emit(begins(), ...block(one, 1), ...block(two, 2));
    helpers.MESSAGE_WAIT_MS = 5000;
    const short = put(it, one);
    helpers.MESSAGE_WAIT_MS = 9000;
    const long = put(it, two);
    await tick(4999);
    assert.strictEqual(short.answer, undefined);
    await tick(1);
    assert.deepStrictEqual(await answersOf([short, long]), [UNMATCHED, undefined]);
    await tick(4000);
    assert.deepStrictEqual(long.answer, UNMATCHED);
  });

  test('the same call asked twice before its message ends', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [one, two] = explores(2, 'twice-');
    it.emit(begins(), ...block(one, 1), ...block(two, 2));
    const asked = [put(it, one), put(it, one)];
    await tick(MATCH * 2);
    assert.deepStrictEqual(await answersOf(asked), [undefined, undefined]);
    it.emit(...ends());
    assert.deepStrictEqual(await answersOf(asked), [{ allow: true }, UNMATCHED]);
    assert.deepStrictEqual([rows(it), helpers.runningCount(it.convo)], [[one.id], 1]);
  });

  test('a call refused while its message was open is refused when it is asked again, and when the message ends it is on no card and starts nothing', async (t) => {
    const tick = clock(t);
    const it = lead();
    const ash = call('gone-ash', 'ash');
    const rowan = call('gone-rowan', 'example-research-lead');
    const other = call('gone-other');
    it.emit(begins(), ...block(ash, 1));
    const gone = put(it, ash);
    await tick(MESSAGE - 1000);
    assert.strictEqual(gone.answer, undefined);
    const second = put(it, ash);
    it.emit(...block(rowan, 2), ...block(other, 3));
    const waiting = [put(it, rowan), put(it, other)];
    await tick(1000);
    assert.deepStrictEqual(await answersOf([gone, second, ...waiting]), [UNMATCHED, undefined, undefined, undefined]);
    assert.deepStrictEqual(await answersOf([put(it, ash)]), [UNMATCHED], 'asked again while the message is open');
    it.emit(...ends());
    await settled();
    assert.deepStrictEqual(second.answer, UNMATCHED, 'the one that still waited');
    assert.deepStrictEqual(cardsIn(it).map(onCard), [['example-research-lead']], 'one card, for the call that can still start');
    allowCard(it);
    assert.deepStrictEqual(await answersOf(waiting), [{ allow: true, card: true }, { allow: true, card: true }]);
    assert.deepStrictEqual(await answersOf([put(it, ash)]), [UNMATCHED], 'and after it');
    assert.deepStrictEqual(rows(it), [rowan.id, other.id]);
  });

  test('an id refused after the match wait is refused when it is asked again, though a message then starts it', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [own, late] = explores(2, 'late-');
    it.emit(begins(), ...block(own, 1));
    const waiting = put(it, own);
    const asked = put(it, late);
    await tick(MATCH);
    assert.deepStrictEqual(await answersOf([waiting, asked]), [undefined, UNMATCHED]);
    it.emit(...block(late, 2));
    assert.deepStrictEqual(await answersOf([put(it, late)]), [UNMATCHED]);
    it.emit(...ends());
    assert.deepStrictEqual(await answersOf([waiting, put(it, late)]), [{ allow: true }, UNMATCHED]);
    nothingOf(it, late, 'the late call');
  });
});

// ---------------------------------------------------------------------------
// A call cut off: the lead's own stream answers it with an error before it was
// let in, as Claude Code does when the person stops the reply
// ---------------------------------------------------------------------------

const cutOff = (...calls) => calls.map((c) => fx.leadToolResult(c.id, 'The call was cut off.', true));
const CARD_YES = { allow: true, card: true };

describe('a call the lead\'s own stream answers with an error before it was let in', () => {
  test('a reply stopped while its message is written has the calls it had finished refused at once, and the one it was writing as it ends', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [one, two, three] = explores(3, 'stopped-');
    it.emit(begins(), ...block(one, 1), ...block(two, 2), ...block(three, 3).slice(0, 2));
    const asked = [put(it, one), put(it, two)];
    await tick(MATCH * 2);
    assert.deepStrictEqual(await answersOf(asked), [undefined, undefined]);
    it.emit(...cutOff(one, two));
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, UNMATCHED], 'with the message still open');
    it.emit(fx.leadUserText('The turn was interrupted.'), fx.result({ isError: true }));
    assert.deepStrictEqual(await answersOf([put(it, one), put(it, two), put(it, three)]), [UNMATCHED, UNMATCHED, UNMATCHED], 'and each is refused when it is asked again');
    for (const c of [one, two, three]) nothingOf(it, c, 'the message cut off');
    assert.strictEqual(helpers.runningCount(it.convo), 0, 'nothing is counted');
  });

  test('a call cut off while it waits for its message is refused at once, is on no card and never starts, and the calls beside it are decided without it', async (t) => {
    clock(t);
    const it = lead();
    const ash = call('beside-ash', 'ash');
    const rowan = call('beside-rowan', 'example-research-lead');
    const other = call('beside-other');
    it.emit(begins(), ...block(ash, 1), ...block(rowan, 2), ...block(other, 3));
    const twice = [put(it, ash), put(it, ash)];
    const beside = [put(it, rowan), put(it, other)];
    it.emit(...cutOff(ash));
    assert.deepStrictEqual(await answersOf([...twice, ...beside]), [UNMATCHED, UNMATCHED, undefined, undefined], 'its own requests alone');
    assert.deepStrictEqual(await answersOf([put(it, ash)]), [UNMATCHED], 'and one asked for after it');
    it.emit(...ends());
    await settled();
    assert.deepStrictEqual(cardsIn(it).map((c) => [onCard(c), c.grading.helper_others]), [[['example-research-lead'], 1]], 'one card, for the calls left');
    allowCard(it);
    assert.deepStrictEqual(await answersOf(beside), [CARD_YES, CARD_YES]);
    assert.deepStrictEqual(await answersOf([put(it, ash)]), [UNMATCHED]);
    nothingOf(it, ash, 'the call cut off');
    assert.deepStrictEqual([rows(it), helpers.runningCount(it.convo)], [[rowan.id, other.id], 2]);
  });

  test('a call cut off before it is asked for is refused at once when it is, while its message is open and after it has ended', async (t) => {
    clock(t);
    const it = lead();
    const [one, two, three] = explores(3, 'unasked-');
    it.emit(begins(), ...block(one, 1), ...block(two, 2), ...block(three, 3), ...cutOff(one));
    assert.deepStrictEqual(await answersOf([put(it, one)]), [UNMATCHED], 'while it is open');
    it.emit(...ends(), ...cutOff(two));
    assert.deepStrictEqual(await answersOf([put(it, one), put(it, two), put(it, three)]), [UNMATCHED, UNMATCHED, { allow: true }], 'and after it has ended');
    assert.deepStrictEqual([rows(it), helpers.runningCount(it.convo)], [[three.id], 1]);
  });

  test('a call cut off after its message ended and before any of its calls is asked for is on no card', async (t) => {
    clock(t);
    const it = lead();
    const ash = call('early-ash', 'ash');
    const rowan = call('early-rowan', 'example-research-lead');
    it.emit(begins(), ...block(ash, 1), ...block(rowan, 2), ...ends(), ...cutOff(ash));
    const asked = [put(it, ash), put(it, rowan)];
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, undefined]);
    assert.deepStrictEqual(cardsIn(it).map(onCard), [['example-research-lead']]);
    allowCard(it);
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, CARD_YES]);
    assert.deepStrictEqual(rows(it), [rowan.id]);
  });

  test('a call cut off in the same read as its message\'s end is never let in', async (t) => {
    clock(t);
    const it = lead();
    const [one, two] = explores(2, 'same-read-');
    it.emit(begins(), ...block(one, 1), ...block(two, 2));
    const asked = [put(it, one), put(it, two)];
    it.emit(...ends(), ...cutOff(one));
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, { allow: true }]);
    assert.deepStrictEqual([rows(it), helpers.runningCount(it.convo)], [[two.id], 1]);
  });

  // Placed here by the function the engine calls at a message's end, so a
  // handoff would start nothing.
  test('a message of two teammate calls with one cut off is still a message of two: the other is a helper', async (t) => {
    clock(t);
    const it = lead();
    const ash = call('of-two-ash', 'ash');
    const rowan = call('of-two-rowan', 'example-research-lead');
    it.emit(begins(), ...block(ash, 1), ...block(rowan, 2));
    const asked = [put(it, ash), put(it, rowan)];
    it.emit(...cutOff(ash));
    const placement = helpers.placeMessage(it.convo, it.entry, [ash, rowan]);
    assert.deepStrictEqual([placement.kind, placement.ids], ['helpers', [ash.id, rowan.id]]);
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, undefined]);
    assert.deepStrictEqual(cardsIn(it).map(onCard), [['example-research-lead']]);
    allowCard(it);
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, CARD_YES]);
  });

  test('a lone teammate call cut off is refused and never handed over, and the error for one Rundock had refused leaves its placement as it was', async (t) => {
    const tick = clock(t);
    const was = lead();
    const refused = call('lone-refused', 'ash');
    was.emit(begins(), ...block(refused, 1));
    const gone = put(was, refused);
    await tick(MESSAGE);
    assert.deepStrictEqual(gone.answer, UNMATCHED, 'refused at the limit');
    was.emit(...cutOff(refused));
    assert.strictEqual(helpers.placeMessage(was.convo, was.entry, [refused]).kind, 'handoff', 'placed as it was');
    const it = lead();
    const lone = call('lone-cut', 'ash');
    it.emit(begins(), ...block(lone, 1));
    const asked = put(it, lone);
    it.emit(...cutOff(lone));
    assert.deepStrictEqual(await answersOf([asked]), [UNMATCHED]);
    assert.strictEqual(helpers.placeMessage(it.convo, it.entry, [lone]).kind, 'helpers', 'never a handoff');
    assert.deepStrictEqual(await answersOf([put(it, lone)]), [UNMATCHED]);
    nothingOf(it, lone, 'the lone call');
  });

  test('only an error, and only in the lead\'s own stream, cuts a call off', async (t) => {
    clock(t);
    const it = lead();
    const other = lead(it.convo, 'ash');
    const [one, two, three] = explores(3, 'own-stream-');
    it.emit(begins(), ...block(one, 1), ...block(two, 2), ...block(three, 3));
    const asked = [put(it, one), put(it, two)];
    other.emit(...cutOff(one));
    it.emit(...cutOff(one).map((l) => fx.helperLine(l, 'toolu_of_a_helper')));
    it.emit(fx.leadToolResult(one.id, 'Not an error.'), ...cutOff(call('of-no-message')));
    assert.deepStrictEqual(await answersOf(asked), [undefined, undefined], 'both wait on');
    it.emit(...cutOff(two));
    assert.deepStrictEqual(await answersOf(asked), [undefined, UNMATCHED], 'and the lead\'s own error ends its own call');
    it.emit(...ends());
    other.emit(...cutOff(three));
    assert.deepStrictEqual(await answersOf([...asked, put(it, three)]), [{ allow: true }, UNMATCHED, { allow: true }]);
    assert.deepStrictEqual(rows(it).sort(), [one.id, three.id]);
  });

  test('the error for a call Rundock refused at its message\'s limit changes nothing for the calls beside it', async (t) => {
    const tick = clock(t);
    const it = lead();
    const [one, two, three] = explores(3, 'limit-error-');
    it.emit(begins(), ...block(one, 1));
    const gone = put(it, one);
    await tick(MESSAGE - MATCH * 2);
    it.emit(...block(two, 2), ...block(three, 3));
    const beside = [put(it, two), put(it, three)];
    await tick(MATCH * 2);
    it.emit(...cutOff(one));
    assert.deepStrictEqual(await answersOf([gone, ...beside]), [UNMATCHED, undefined, undefined]);
    it.emit(...ends());
    assert.deepStrictEqual(await answersOf(beside), [{ allow: true }, { allow: true }]);
    assert.deepStrictEqual(rows(it), [two.id, three.id]);
  });
});

// A message of these calls, each put to the hook, waiting on their one card.
async function onOneCard(it, calls) {
  it.emit(begins());
  calls.forEach((c, i) => it.emit(...block(c, i + 1)));
  const asked = calls.map((c) => put(it, c));
  it.emit(...ends());
  await settled();
  assert.deepStrictEqual([cardsIn(it).length, asked.filter((a) => a.answer === undefined).length], [1, calls.filter((c) => c.input.subagent_type !== 'fork').length], 'one card, which every call that can start waits on');
  return asked;
}
const openCards = (it) => cardsIn(it).filter((c) => !c.down);
const team = (prefix) => [call(`${prefix}ash`, 'ash'), call(`${prefix}rowan`, 'example-research-lead'), call(`${prefix}other`)];

describe('a call cut off while it waits on its batch\'s card', () => {
  test('it is refused at once, and the card is taken down and raised again without it for the calls left', async (t) => {
    clock(t);
    const it = lead();
    const [ash, rowan, other] = team('card-');
    const asked = await onOneCard(it, [ash, rowan, other]);
    assert.deepStrictEqual(onCard(cardsIn(it)[0]), ['ash', 'example-research-lead']);
    it.emit(...cutOff(ash));
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, undefined, undefined]);
    assert.deepStrictEqual([cardsIn(it).length, openCards(it).map((c) => [onCard(c), c.grading.helper_others])], [2, [[['example-research-lead'], 1]]]);
    openCards(it)[0].onDecision(true, null, { card: true });
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, CARD_YES, CARD_YES]);
    assert.deepStrictEqual(await answersOf([put(it, ash)]), [UNMATCHED], 'and refused when it is asked again');
    assert.deepStrictEqual([rows(it), helpers.runningCount(it.convo)], [[rowan.id, other.id], 2]);
  });

  test('a call outside the team cut off leaves the card\'s count of them', async (t) => {
    clock(t);
    const it = lead();
    const [ash, rowan, other] = team('others-');
    const asked = await onOneCard(it, [ash, rowan, other]);
    it.emit(...cutOff(other));
    assert.deepStrictEqual(await answersOf(asked), [undefined, undefined, UNMATCHED]);
    assert.deepStrictEqual(openCards(it).map((c) => [onCard(c), c.grading.helper_others]), [[['ash', 'example-research-lead'], 0]]);
  });

  test('with no teammate left on it, the card is taken down and the calls outside the team start', async (t) => {
    clock(t);
    const it = lead();
    const [ash, , other] = team('none-');
    const asked = await onOneCard(it, [ash, other]);
    it.emit(...cutOff(ash));
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, { allow: true }]);
    assert.deepStrictEqual([cardsIn(it).length, openCards(it).length, rows(it)], [1, 0, [other.id]]);
  });

  test('with every call on it cut off together, the card is taken down and none is raised in its place', async (t) => {
    clock(t);
    const it = lead();
    const calls = team('every-').slice(0, 2);
    const asked = await onOneCard(it, calls);
    it.emit(...cutOff(...calls));
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, UNMATCHED]);
    assert.deepStrictEqual([cardsIn(it).length, openCards(it).length, rows(it), helpers.runningCount(it.convo)], [1, 0, [], 0]);
  });

  test('a call named on the card and not asked for yet is taken off it, and refused when it is asked for', async (t) => {
    clock(t);
    const it = lead();
    const [ash, rowan] = team('named-');
    it.emit(begins(), ...block(ash, 1), ...block(rowan, 2), ...ends());
    const first = put(it, rowan);
    await settled();
    assert.deepStrictEqual(openCards(it).map(onCard), [['ash', 'example-research-lead']]);
    it.emit(...cutOff(ash));
    assert.deepStrictEqual(await answersOf([first, put(it, ash)]), [undefined, UNMATCHED]);
    assert.deepStrictEqual(openCards(it).map(onCard), [['example-research-lead']]);
  });

  test('the error for a call Rundock refused leaves the card and the calls on it as they were', async (t) => {
    clock(t);
    const it = lead();
    const [ash, rowan] = team('fork-');
    const fork = call('fork-itself', 'fork');
    const [forked, ...asked] = await onOneCard(it, [fork, ash, rowan]);
    assert.deepStrictEqual(forked.answer, { allow: false, notice: helpers.NOTICES.fork });
    it.emit(...cutOff(fork));
    assert.deepStrictEqual(await answersOf(asked), [undefined, undefined]);
    assert.deepStrictEqual([cardsIn(it).length, openCards(it).map(onCard)], [1, [['ash', 'example-research-lead']]]);
    it.emit(...cutOff(rowan));
    assert.deepStrictEqual(await answersOf(asked), [undefined, UNMATCHED], 'and the error for one waiting there ends it');
    assert.deepStrictEqual(openCards(it).map(onCard), [['ash']]);
  });

  test('it is cut off though another lead of the conversation has placed a message since', async (t) => {
    clock(t);
    const it = lead();
    const [ash, rowan] = team('since-');
    const asked = await onOneCard(it, [ash, rowan]);
    const other = lead(it.convo, 'ash');
    other.emit(begins(), ...block(call('since-theirs')), ...ends());
    assert.strictEqual(helpers.stateOf(it.convo).latest.lead, 'ash', 'theirs is the latest');
    other.emit(...cutOff(rowan));
    assert.deepStrictEqual(await answersOf(asked), [undefined, undefined], 'their stream ends none of hers');
    it.emit(...cutOff(ash));
    assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, undefined]);
    assert.deepStrictEqual(openCards(it).map(onCard), [['example-research-lead']]);
  });

  test('a card raised again and allowed past the hook\'s limit starts nothing, and one allowed inside it does', async (t) => {
    const tick = clock(t);
    helpers.HOOK_LIMIT_MS = 20000;
    for (const [prefix, wait, answer] of [['inside-', 19999, CARD_YES], ['past-', 20000, UNMATCHED]]) {
      const it = lead();
      const [ash, rowan] = team(prefix);
      const asked = await onOneCard(it, [ash, rowan]);
      it.emit(...cutOff(ash));
      await tick(wait);
      assert.strictEqual(openCards(it).length, 1, 'the second card is open');
      openCards(it)[0].onDecision(true, null, { card: true });
      assert.deepStrictEqual(await answersOf(asked), [UNMATCHED, answer], prefix);
      assert.deepStrictEqual(rows(it), answer.allow ? [rowan.id] : [], prefix);
    }
  });
});

// ---------------------------------------------------------------------------
// The hook's own limit, and the hold at the cap inside it
// ---------------------------------------------------------------------------

// Six calls, the first a teammate, each put to the hook as its block ends. The
// message then takes `message` ms to end and the card `card` ms to be allowed.
async function sixth(t, prefix, { message, card }) {
  const tick = clock(t);
  const it = lead();
  const calls = [call(`${prefix}1`, 'ash'), ...explores(6, prefix).slice(1)];
  it.emit(begins());
  const asked = calls.map((c, i) => { it.emit(...block(c, i + 1)); return put(it, c); });
  await tick(message);
  assert.deepStrictEqual(await answersOf(asked), Array(6).fill(undefined), 'the message is still open');
  it.emit(...ends());
  await settled();
  assert.deepStrictEqual(cardsIn(it).map(onCard), [['ash']]);
  await tick(card);
  allowCard(it);
  assert.deepStrictEqual((await answersOf(asked)).slice(0, 5), Array(5).fill({ allow: true, card: true }));
  return { it, tick, held: asked[5], calls };
}

describe('a call held at the cap is answered inside the hook\'s limit', () => {
  test('as shipped, the limit is 290 seconds from when the request came', () => {
    assert.strictEqual(SHIPPED.hook, 290000);
  });

  test('one whose message and card were quick waits the whole hold', async (t) => {
    const { it, tick, held } = await sixth(t, 'whole-', { message: 30000, card: 60000 });
    assert.deepStrictEqual([held.answer, states(it)[5]], [undefined, 'waiting']);
    await tick(helpers.HELPER_HOLD_MS - 1);
    assert.strictEqual(held.answer, undefined);
    await tick(1);
    assert.deepStrictEqual(held.answer, CAPPED);
  });

  test('one whose message and card took longer is refused as its request reaches the limit, as a held call past its time is', async (t) => {
    const { it, tick, held } = await sixth(t, 'cut-hold-', { message: 140000, card: 110000 });
    assert.deepStrictEqual([held.answer, states(it)[5]], [undefined, 'waiting']);
    await tick(290000 - 250000 - 1);
    assert.strictEqual(held.answer, undefined, 'it waits as long as it can');
    await tick(1);
    assert.deepStrictEqual(held.answer, CAPPED);
    const row = helpers.helperRows(it.convo)[5];
    assert.deepStrictEqual([row.state, row.capped, row.report, row.durationMs, row.tokens], ['killed', true, null, null, null]);
    assert.strictEqual(helpers.runningCount(it.convo), 5);
  });

  test('one with nothing left is refused at once, as a held call past its time is, and a slot that frees then starts nothing', async (t) => {
    helpers.HOOK_LIMIT_MS = 20000;
    const { it, held, calls } = await sixth(t, 'none-left-', { message: 15000, card: 5000 });
    assert.deepStrictEqual(await answersOf([held]), [CAPPED]);
    const row = helpers.helperRows(it.convo)[5];
    assert.deepStrictEqual([row.state, row.capped], ['killed', true]);
    for (const c of calls.slice(0, 5)) helpers.readTaskLine(it.convo, it.entry, fx.taskNotification({ taskId: `task_${c.id}`, toolUseId: c.id }));
    assert.deepStrictEqual([states(it)[5], helpers.runningCount(it.convo)], ['killed', 0]);
    // The open request remembers it: a lone teammate call is a helper.
    it.emit(begins(), ...block(call('none-left-later', 'ash')), ...ends());
    assert.strictEqual(helpers.stateOf(it.convo).latest.kind, 'helpers');
  });

  test('one held that gets a slot before the limit starts, and is not refused afterwards', async (t) => {
    const { it, tick, held, calls } = await sixth(t, 'slot-', { message: 140000, card: 110000 });
    await tick(20000);
    helpers.readTaskLine(it.convo, it.entry, fx.taskNotification({ taskId: `task_${calls[2].id}`, toolUseId: calls[2].id }));
    assert.deepStrictEqual(await answersOf([held]), [{ allow: true, card: true }]);
    await tick(100000);
    assert.deepStrictEqual([states(it)[5], helpers.runningCount(it.convo)], ['running', 5]);
  });
});

// ---------------------------------------------------------------------------
// A batch is decided once, together, whenever its requests come
// ---------------------------------------------------------------------------

// One message with these calls, its requests coming in `order`: all before it
// ends, past the match wait, or all after it. What the batch came to.
async function decided(t, when, calls, order) {
  const it = lead();
  const asked = new Map();
  const askAll = async () => {
    for (const i of order) { asked.set(calls[i].id, put(it, calls[i])); await settled(); }
  };
  it.emit(begins());
  calls.forEach((c, i) => it.emit(...block(c, i + 1)));
  if (when === 'before') {
    await askAll();
    t.mock.timers.tick(MATCH * 5);
    await settled();
    it.emit(...ends());
  } else {
    it.emit(...ends());
    await askAll();
  }
  await settled();
  const raised = cardsIn(it);
  const waitingOnCard = [...asked.values()].filter((a) => a.answer === undefined).length;
  if (raised.length) raised[0].onDecision(true, null, { card: true });
  await settled();
  const record = readConversations().find((c) => c && c.id === it.convo);
  const row = ({ toolUseId, agent, kind, task, state, step, batch, file, lead: by, firstBatch }) => ({ toolUseId, agent, kind, task, state, step, batch, file, lead: by, firstBatch });
  return {
    it, asked,
    came: {
      cards: raised.map((c) => ({ agentId: c.agentId, toolName: c.toolName, toolInput: c.toolInput, grading: c.grading })),
      waitingOnCard,
      answers: calls.map((c) => asked.get(c.id).answer),
      rows: helpers.helperRows(it.convo).map(row),
      allowed: record && record.helpersAllowed,
      most: helpers.activeRow(it.convo, {}, null).most,
    },
  };
}

describe('a batch is decided once, together', () => {
  test('the card\'s text and order, helpersAllowed, the rows and the answers are the same whether its requests all came before the message ended or all after', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    const calls = [call('both-1', 'example-research-lead'), call('both-2'), call('both-3', 'ash'), call('both-4', 'fork')];
    const order = [2, 0, 3, 1];
    const late = await decided(t, 'after', calls, order);
    const early = await decided(t, 'before', calls, order);
    assert.deepStrictEqual(early.came, late.came);
    assert.deepStrictEqual(late.came.cards.map((c) => [c.agentId, c.toolName, c.grading.helper_others, c.grading.helpers]), [
      ['wren', 'Agent', 1, [{ agent: 'example-research-lead', task: 'Part both-1' }, { agent: 'ash', task: 'Part both-3' }]],
    ], 'one card, in the message\'s order');
    assert.deepStrictEqual([late.came.waitingOnCard, late.came.allowed], [3, ['wren']]);
    assert.deepStrictEqual(late.came.answers.map((a) => a.allow), [true, true, true, false]);
    assert.ok(late.came.rows.length === 3 && late.came.rows.every((r) => r.firstBatch === undefined && r.batch === 'both-1'), 'no first-batch mark on a Claude Code lead\'s rows');
  });

  test('the cap takes calls in the order their requests came, whether they all came before the message ended or all after', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    const calls = explores(7, 'cap-order-');
    const order = [6, 5, 4, 3, 2, 1, 0];
    const late = await decided(t, 'after', calls, order);
    const early = await decided(t, 'before', calls, order);
    assert.deepStrictEqual(early.came, late.came);
    for (const { it, asked, came } of [late, early]) {
      assert.deepStrictEqual(came.answers, [undefined, undefined, ...Array(5).fill({ allow: true })], 'the last two to come are held');
      helpers.readTaskLine(it.convo, it.entry, fx.taskNotification({ taskId: 'task_first', toolUseId: calls[4].id }));
      await settled();
      assert.deepStrictEqual([asked.get(calls[1].id).answer, asked.get(calls[0].id).answer], [{ allow: true }, undefined], 'and start in that order');
    }
  });
});

// ---------------------------------------------------------------------------
// A lone teammate call in a request that has started helpers already
// ---------------------------------------------------------------------------

// A message of Explore helpers before it, asked for once it has ended.
async function startsFirst(it, calls) {
  it.emit(begins());
  calls.forEach((c, i) => it.emit(...block(c, i + 1)));
  it.emit(...ends());
  return answersOf(calls.map((c) => put(it, c)));
}
async function oneRuns(it) {
  const [explore] = explores(1, `${it.convo}-`);
  assert.deepStrictEqual(await startsFirst(it, [explore]), [{ allow: true }]);
  assert.deepStrictEqual([states(it), helpers.runningCount(it.convo)], [['running'], 1], 'it runs');
}
// Six of them: the sixth is held, then refused, and the five finish. No result
// has ended the request, so it remembers the refusal with nothing running.
async function refusedAtTheCap(it, tick) {
  const six = explores(6, `${it.convo}-`);
  assert.deepStrictEqual(await startsFirst(it, six), [...Array(5).fill({ allow: true }), undefined]);
  await tick(helpers.HELPER_HOLD_MS);
  const refused = helpers.helperRows(it.convo)[5];
  assert.deepStrictEqual([refused.state, refused.capped], ['killed', true], 'the sixth was refused at the cap');
  for (const c of six.slice(0, 5)) it.emit(fx.taskNotification({ taskId: `task_${c.id}`, toolUseId: c.id }));
  assert.strictEqual(helpers.runningCount(it.convo), 0, 'the five finished');
}

// A handoff ends the lead first, which its entry records (exited). It starts
// nobody here: the engine has no process for the conversation to park.
describe('a lone teammate call without background, asked for before its message ends', () => {
  for (const [what, first, earlier] of [
    ['while an earlier helper runs', oneRuns, ['running']],
    ['after a cap refusal in the open request', refusedAtTheCap, [...Array(5).fill('completed'), 'killed']],
  ]) {
    test(`${what} it is a helper, decided at the message's end and never handed over`, async (t) => {
      const tick = clock(t);
      const it = lead();
      await first(it, tick);
      const lone = call(`${it.convo}-lone`, 'ash');
      it.emit(begins(), ...block(lone));
      const asked = put(it, lone);
      await tick(MATCH * 5);
      assert.deepStrictEqual([asked.answer, cardsIn(it).length, rows(it).includes(lone.id)], [undefined, 0, false], 'with the message open, no answer, no card and no row');
      it.emit(...ends());
      await settled();
      const { kind, ids, lead: by } = helpers.stateOf(it.convo).latest;
      assert.deepStrictEqual([kind, ids, by], ['helpers', [lone.id], 'wren'], 'its placement');
      assert.deepStrictEqual([it.entry.exited, asked.answer], [false, undefined], 'the lead is kept, and the call waits on its card');
      assert.deepStrictEqual(cardsIn(it).map((c) => [c.agentId, c.grading]), [['wren', { helpers: [{ agent: 'ash', task: `Part ${lone.id}` }], helper_others: 0 }]]);
      allowCard(it);
      assert.deepStrictEqual(await answersOf([asked]), [CARD_YES]);
      const own = helpers.helperRows(it.convo).filter((r) => r.toolUseId === lone.id);
      assert.deepStrictEqual(own.map((r) => [r.agent, r.kind, r.task, r.state, r.batch, r.lead]), [['ash', 'teammate', `Part ${lone.id}`, 'running', lone.id, 'wren']], 'its row');
      assert.deepStrictEqual(helpers.helperRows(it.convo).filter((r) => r.toolUseId !== lone.id).map((r) => r.state), earlier, 'the earlier helpers\' rows are as they were');
      assert.deepStrictEqual([it.entry.exited, helpers.runningCount(it.convo)], [false, earlier.filter((s) => s === 'running').length + 1], 'and the lead runs on beside it');
    });
  }
});
