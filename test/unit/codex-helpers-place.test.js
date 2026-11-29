'use strict';
// WHERE A CODEX BATCH IS KEPT, THROUGH THE WIRING A CONVERSATION'S TURN USES.
//
// A Codex lead's batch is kept directly after the entry its turn stored,
// however much the conversation holds by the time it is written. What says
// which entry that is belongs to the turn's own wiring
// (lib/runtime/codex-glue.js codexHelperOpts): where the transcript stood as
// the turn started, the turn's end, and the turn's id. So these tests run the
// real turns, on a private copy of the host, against the real runtime client
// with its transport replaced and each server line fed in. A lead's helpers
// end with her turn, and what can still hold their batch back after it is a
// row's Stop not yet answered. Each test leaves one unanswered until a later
// turn's reply is stored, so a record that is merely added at the end stands
// in the wrong place.
//
// Never the server, so it writes nothing into the checkout: the only folders
// it makes are temporary ones, removed when the process ends. Its turns run
// the answer-file guard, which watches the home folder's shell startup files.
require('../helpers/made-up-home.js');
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert');

const appserver = require('../../codex-appserver.js');
const codex = require('../../codex.js');
const config = require('../../lib/config.js');
const prompt = require('../../lib/agents/prompt.js');
const helpers = require('../../lib/delegation/helpers.js');
const control = require('../../lib/protocol/handlers/process-control.js');
const transcripts = require('../../lib/store/transcripts.js');
const words = require('../../public/room-words.js');
const { makeWorkspace, agentFile } = require('../helpers/workspace.js');
const P = require('../fixtures/codex-appserver-protocol.js');

const THREAD_A = '019f5515-d017-7c50-9b98-caa1b5fb1001';
const THREAD_B = '019f5515-d017-7c50-9b98-caa1b5fb1002';

const GLUE_KEY = require.resolve('../../lib/runtime/codex-glue.js');
// A private copy of the host, so its app-server is this file's own.
function freshGlue() {
  const cached = require.cache[GLUE_KEY];
  delete require.cache[GLUE_KEY];
  const mod = require(GLUE_KEY);
  delete require.cache[GLUE_KEY];
  if (cached) require.cache[GLUE_KEY] = cached;
  return mod;
}

// The runtime client with no process: it answers each request itself, the
// threads and turns it starts taken in order from the test's own. An interrupt
// of a thread in `unanswered` waits there until the test answers it.
function quietClient() {
  const server = realCreate({ binPath: 'codex-not-started', log: () => {} });
  server.threads = [];
  server.turns = [];
  server.unanswered = new Map();
  server.sent = [];
  server.written = [];
  server.start = async () => { server.emit('ready', { version: '0.144.3' }); };
  server.isReady = () => true;
  server._writeLine = (line) => { server.written.push(line); return true; };
  server.request = async (method, params) => {
    server.sent.push({ method, params });
    if (method === 'thread/start') return { thread: { id: server.threads.shift() } };
    if (method === 'thread/resume') return { thread: { id: params.threadId } };
    if (method === 'turn/start') return { turn: { id: server.turns.shift() } };
    if (method === 'turn/interrupt' && server.unanswered.has(params.threadId)) {
      return new Promise((resolve) => { server.unanswered.get(params.threadId).push(resolve); });
    }
    return {};
  };
  server.feed = (...msgs) => server._onData(msgs.map((m) => JSON.stringify(m) + '\n').join(''));
  return server;
}

const realCreate = appserver.createCodexAppServer;
const realBin = codex.resolveCodexBin;
const chats = new Map();
const page = [];
const cards = [];
let glue;
let client;
let prevDeps;
let prevPrompt;
let wasEnabled;
before(() => {
  config.setWorkspace(makeWorkspace({ agents: { fern: agentFile({ name: 'fern', displayName: 'Fern', role: 'Lead', order: 1, runtime: 'codex' }) }, seenBefore: false }));
  client = quietClient();
  appserver.createCodexAppServer = () => client;
  codex.resolveCodexBin = () => 'codex-not-started';
  wasEnabled = helpers.HELPERS_ENABLED;
  helpers.HELPERS_ENABLED = true;
  prevDeps = helpers.wireHelpersDeps({ safeSend: (s) => page.push(JSON.parse(s)) });
  // What a fresh thread's first prompt asks the server for.
  prevPrompt = prompt.wirePromptDeps({ discoverSkills: () => [], detectCodexCached: () => ({ installed: false, authenticated: false, version: null }) });
  glue = freshGlue();
  glue.wireCodexGlueDeps({
    chatProcesses: () => chats,
    recentSpawnErrors: () => new Map(),
    safeSend: () => {},
    appendTranscript: (convo, role, agent, text) => { keep(convo, role, agent, text); },
    endConvoTransition: () => {},
    registerChildPid: () => null,
    unregisterChildPid: () => {},
    killProcessTree: () => {},
    requestServerPermission: (req) => { cards.push(req); },
    getActualPort: () => 0,
    getPermissionTimeoutMs: () => 1000,
  });
});
// A test that failed part way leaves its turns running, so each is ended and
// the next test starts on free threads.
afterEach(async () => {
  for (const [thread, { turnId }] of [...client._activeTurns]) client.feed(P.turnCompleted(thread, turnId, 'interrupted'));
  await settled();
  for (const left of [client.threads, client.turns, client.sent, client.written, page, cards]) left.length = 0;
  client.unanswered.clear();
  chats.clear();
});
after(() => {
  appserver.createCodexAppServer = realCreate;
  codex.resolveCodexBin = realBin;
  helpers.HELPERS_ENABLED = wasEnabled;
  helpers.wireHelpersDeps(prevDeps);
  prompt.wirePromptDeps(prevPrompt);
  config.setWorkspace(null);
});

function keep(convo, role, agent, text) {
  transcripts.loadTranscript(convo).push({ role, agent, text, timestamp: new Date().toISOString() });
}
const settled = () => new Promise((resolve) => setImmediate(resolve));
let n = 0;
const fresh = () => String(1766000000000 + (++n));

// The person's message, stored as the server stores it, and Fern's turn for
// it: `thread` is the thread it opens, resumed when `session` names it.
// Returns the turn's process entry once the turn has started.
async function say(convo, words, { thread, turn, session } = {}) {
  keep(convo, 'user', 'user', words);
  if (!session) client.threads.push(thread);
  client.turns.push(turn);
  glue.startCodexTurn(convo, { content: words, sessionId: session }, { id: 'fern' });
  const entry = chats.get(convo);
  for (let i = 0; i < 200 && !entry.subscription; i++) await settled();
  assert.ok(entry.subscription, `the turn for ${words} started`);
  assert.deepStrictEqual(await entry.subscription.started, { turnId: turn });
  return entry;
}
// Fern's reply and her turn's end; stored by the time this settles.
async function reply(thread, turn, words) {
  client.feed(P.itemCompletedAgentMessage(thread, turn, `m-${turn}`, words), P.turnCompleted(thread, turn, 'completed'));
  await settled();
}
// A helper of the turn's, started and running its own turn.
function startHelper(thread, turn, id) {
  const item = { id: `act-${id}`, agentPath: `root/${id}`, agentThreadId: id, kind: 'started' };
  client.feed(P.subAgentActivityItem(thread, turn, item, 'started'), P.subAgentActivityItem(thread, turn, item, 'completed'), P.turnStarted(id, `turn-${id}`));
}
const endHelper = (id) => client.feed(P.turnCompleted(id, `turn-${id}`, 'completed'));
// The person's Stop on a running helper's row, as the page sends it. Its
// interrupt is answered, as having worked, when what this returns is called.
// The handler is asserted first, so a module without it fails on that
// assertion, never on a call that throws.
function stopRow(convo, id) {
  assert.strictEqual(typeof control.handleStopHelper, 'function', 'the handler is exported');
  client.unanswered.set(id, []);
  control.handleStopHelper({ processes: chats }, null, { type: 'stop_helper', conversationId: convo, toolUseId: id });
  assert.strictEqual(client.unanswered.get(id).length, 1, `the stop of ${id} was sent`);
  return async () => {
    for (const answer of client.unanswered.get(id)) answer({});
    client.unanswered.delete(id);
    await settled();
  };
}
const states = (convo) => helpers.helperRows(convo).map((r) => [r.agent, r.state]);
const rowOf = (convo, id) => helpers.helperRows(convo).find((r) => r.toolUseId === id);
const whose = (convo, id) => { const row = rowOf(convo, id); return row && [row.state, row.stoppedBy]; };
// The helper's row as the page was last sent it.
const shown = (convo, id) => { const lists = page.filter((m) => m.type === 'helpers_changed' && m._conversationId === convo); return lists.length ? lists[lists.length - 1].helpers.find((r) => r.toolUseId === id) : undefined; };
const notices = (convo) => page.filter((m) => m.subtype === 'notice' && m._conversationId === convo).map((m) => m.content);
// The turns of a helper's that were interrupted, in order.
const stopsOf = (id) => client.sent.filter((r) => r.method === 'turn/interrupt' && r.params.threadId === id).map((r) => r.params.turnId);
const order = (convo) => transcripts.loadTranscript(convo).map((t) => (t.type === 'helpers' ? `record of ${t.batch}` : t.text));

test('a Codex batch whose row\'s Stop is answered after Fern\'s next reply is kept after the message that started it, above the person\'s next message and that reply', async () => {
  const convo = fresh();
  await say(convo, 'FIRST please', { thread: THREAD_A, turn: 'turn-1' });
  startHelper(THREAD_A, 'turn-1', 'place-rates');
  startHelper(THREAD_A, 'turn-1', 'place-deck');
  endHelper('place-rates');
  const answerDeck = stopRow(convo, 'place-deck');
  await reply(THREAD_A, 'turn-1', 'Fern started two.');
  await say(convo, 'SECOND please', { session: THREAD_A, turn: 'turn-2' });
  await reply(THREAD_A, 'turn-2', 'Fern carries on.');
  assert.deepStrictEqual(states(convo), [['place-rates', 'completed'], ['place-deck', 'killed']]);
  assert.deepStrictEqual(order(convo), ['FIRST please', 'Fern started two.', 'SECOND please', 'Fern carries on.'], 'nothing is kept while deck\'s Stop is unanswered');
  await answerDeck();
  assert.deepStrictEqual(order(convo), ['FIRST please', 'Fern started two.', 'record of turn-1', 'SECOND please', 'Fern carries on.']);
});

test('two Codex batches whose rows\' Stops are answered after both replies are each kept after their own message', async () => {
  const convo = fresh();
  await say(convo, 'FIRST please', { thread: THREAD_A, turn: 'turn-1' });
  startHelper(THREAD_A, 'turn-1', 'two-rates');
  const answerRates = stopRow(convo, 'two-rates');
  await reply(THREAD_A, 'turn-1', 'Fern started one.');
  await say(convo, 'SECOND please', { session: THREAD_A, turn: 'turn-2' });
  startHelper(THREAD_A, 'turn-2', 'two-deck');
  const answerDeck = stopRow(convo, 'two-deck');
  await reply(THREAD_A, 'turn-2', 'Fern started another.');
  await say(convo, 'THIRD please', { session: THREAD_A, turn: 'turn-3' });
  await reply(THREAD_A, 'turn-3', 'Fern carries on.');
  assert.deepStrictEqual(states(convo), [['two-rates', 'killed'], ['two-deck', 'killed']]);
  assert.deepStrictEqual(order(convo), ['FIRST please', 'Fern started one.', 'SECOND please', 'Fern started another.', 'THIRD please', 'Fern carries on.'], 'neither is kept while its Stop is unanswered');
  // The later batch first, so neither stands where it does by being written in
  // the order of the turns.
  await answerDeck();
  assert.deepStrictEqual(order(convo), ['FIRST please', 'Fern started one.', 'SECOND please', 'Fern started another.', 'record of turn-2', 'THIRD please', 'Fern carries on.']);
  await answerRates();
  assert.deepStrictEqual(order(convo), ['FIRST please', 'Fern started one.', 'record of turn-1', 'SECOND please', 'Fern started another.', 'record of turn-2', 'THIRD please', 'Fern carries on.']);
});

test('a stopped Fern turn that ends late and stores nothing never places the batch of the turn after it', async () => {
  const convo = fresh();
  const first = await say(convo, 'FIRST please', { thread: THREAD_A, turn: 'turn-1' });
  // The person stops it, as the stop does: its interrupt is sent, and the
  // turn's own end has not come yet.
  Object.assign(first, { cancelled: true, exited: true });
  first.interrupt();
  chats.delete(convo);
  // The next message opens on a fresh thread and its turn starts a helper,
  // whose Stop stays unanswered.
  await say(convo, 'SECOND please', { thread: THREAD_B, turn: 'turn-2' });
  startHelper(THREAD_B, 'turn-2', 'late-rates');
  const answerRates = stopRow(convo, 'late-rates');
  // Only now does the stopped turn end.
  client.feed(P.turnCompleted(THREAD_A, 'turn-1', 'interrupted'));
  await settled();
  await reply(THREAD_B, 'turn-2', 'Fern started one.');
  await say(convo, 'THIRD please', { session: THREAD_B, turn: 'turn-3' });
  await reply(THREAD_B, 'turn-3', 'Fern carries on.');
  assert.deepStrictEqual(states(convo), [['late-rates', 'killed']]);
  assert.deepStrictEqual(order(convo), ['FIRST please', 'SECOND please', 'Fern started one.', 'THIRD please', 'Fern carries on.'], 'nothing is kept while the Stop is unanswered');
  await answerRates();
  assert.deepStrictEqual(order(convo), ['FIRST please', 'SECOND please', 'Fern started one.', 'record of turn-2', 'THIRD please', 'Fern carries on.']);
});

// A ROW'S STOP, AND THE TURN IT WAS PRESSED IN. A Stop keeps its helper stopped
// for the rest of Fern's turn and no longer, so one answered only once that
// turn has ended leaves the work she gives the helper in a later turn alone.
// Told through the same wiring, and through the approvals a helper asks for.

// More work for a helper, in a turn of its own while Fern's turn runs. It runs
// as any helper's does: listed and counted, never interrupted, and able to ask
// for approval; and its row keeps the batch, the lead and the mark it had.
let asking = 700;
async function worksOn(convo, id, again = `again-${id}`) {
  const before = rowOf(convo, id);
  assert.ok(before, `${id} has a row`);
  const stops = stopsOf(id).length;
  client.feed(P.turnStarted(id, again));
  await settled();
  assert.deepStrictEqual(whose(convo, id), ['running', undefined], 'it runs, stopped by no one');
  const listed = shown(convo, id);
  assert.deepStrictEqual([listed.state, listed.batch, listed.lead, listed.firstBatch], ['running', before.batch, before.lead, before.firstBatch], 'the page is sent it, its row otherwise as it was');
  assert.strictEqual(helpers.runningCount(convo), 1, 'it is counted');
  mayAsk(id, again);
  assert.strictEqual(stopsOf(id).length, stops, 'its turn is not interrupted');
}
// An approval the helper asks for is raised, and nothing answers it.
function mayAsk(id, turnId) {
  const request = ++asking;
  const raised = cards.length;
  client.feed(P.commandApprovalRequest(request, { threadId: id, turnId, itemId: `item-${request}`, command: 'rm -rf build' }));
  assert.deepStrictEqual(cards.slice(raised).map((c) => c.helper && c.helper.threadId), [id], 'it may ask for approval');
  assert.deepStrictEqual(client.written.filter((line) => line.id === request), [], 'and is not declined');
}
// Fern's first turn, whose one helper the person stops. The turn ends by itself
// with that Stop not answered yet.
async function stoppedLate(convo, id) {
  await say(convo, 'FIRST please', { thread: THREAD_A, turn: 'turn-1' });
  startHelper(THREAD_A, 'turn-1', id);
  const answer = stopRow(convo, id);
  await reply(THREAD_A, 'turn-1', 'Fern started one.');
  assert.deepStrictEqual(whose(convo, id), ['killed', 'person'], 'it ended with her turn, the person having asked');
  return answer;
}

test('a Codex row\'s Stop answered after Fern\'s turn has ended leaves the helper free in her next turn: more work for it runs, is listed and counted, and can ask for approval', async () => {
  const convo = fresh();
  const answer = await stoppedLate(convo, 'late-hooks');
  await answer();
  assert.deepStrictEqual([whose(convo, 'late-hooks'), notices(convo)], [['killed', 'person'], ['You stopped late-hooks']], 'the stop worked, and the person is told');
  await say(convo, 'SECOND please', { session: THREAD_A, turn: 'turn-2' });
  await worksOn(convo, 'late-hooks');
  client.feed(P.turnCompleted('late-hooks', 'again-late-hooks', 'completed'));
  assert.deepStrictEqual([whose(convo, 'late-hooks'), helpers.runningCount(convo)], [['completed', undefined], 0], 'and ends as it ended');
  await reply(THREAD_A, 'turn-2', 'Fern carries on.');
});

test('a Codex row\'s Stop answered once Fern\'s next turn is running leaves the work she then gives the helper in it alone', async () => {
  const convo = fresh();
  const answer = await stoppedLate(convo, 'later-hooks');
  await say(convo, 'SECOND please', { session: THREAD_A, turn: 'turn-2' });
  await answer();
  assert.deepStrictEqual([whose(convo, 'later-hooks'), notices(convo)], [['killed', 'person'], ['You stopped later-hooks']], 'the stop worked, and the person is told');
  await worksOn(convo, 'later-hooks');
  client.feed(P.turnCompleted('later-hooks', 'again-later-hooks', 'completed'));
  assert.deepStrictEqual([whose(convo, 'later-hooks'), helpers.runningCount(convo)], [['completed', undefined], 0], 'and ends as it ended');
  await reply(THREAD_A, 'turn-2', 'Fern carries on.');
});

test('a Codex row\'s Stop answered once Fern\'s next turn has given the helper more work leaves that work running', async () => {
  const convo = fresh();
  const answer = await stoppedLate(convo, 'latest-hooks');
  await say(convo, 'SECOND please', { session: THREAD_A, turn: 'turn-2' });
  await worksOn(convo, 'latest-hooks');
  const stops = stopsOf('latest-hooks').length;
  await answer();
  assert.deepStrictEqual([whose(convo, 'latest-hooks'), helpers.runningCount(convo)], [['running', undefined], 1], 'it runs on');
  client.feed(P.toolItem('started', 'latest-hooks', 'again-latest-hooks', { type: 'commandExecution', command: 'ls hooks' }));
  assert.deepStrictEqual(shown(convo, 'latest-hooks').step, { type: 'commandExecution', detail: 'ls hooks' }, 'what it does is still shown');
  mayAsk('latest-hooks', 'again-latest-hooks');
  assert.strictEqual(stopsOf('latest-hooks').length, stops, 'and nothing interrupts it');
  await reply(THREAD_A, 'turn-2', 'Fern carries on.');
});

test('a Codex row\'s Stop answered while Fern\'s turn runs keeps the helper stopped for the rest of that turn, and no longer', async () => {
  const convo = fresh();
  await say(convo, 'FIRST please', { thread: THREAD_A, turn: 'turn-1' });
  startHelper(THREAD_A, 'turn-1', 'same-hooks');
  await stopRow(convo, 'same-hooks')();
  assert.deepStrictEqual([whose(convo, 'same-hooks'), helpers.runningCount(convo)], [['killed', 'person'], 0]);
  client.feed(P.turnStarted('same-hooks', 'more-same-hooks'));
  client.feed(P.commandApprovalRequest(690, { threadId: 'same-hooks', turnId: 'more-same-hooks', itemId: 'item-690', command: 'rm -rf build' }));
  await settled();
  assert.deepStrictEqual(stopsOf('same-hooks'), ['turn-same-hooks', 'more-same-hooks'], 'more work in the same turn is interrupted');
  assert.deepStrictEqual([whose(convo, 'same-hooks'), helpers.runningCount(convo)], [['killed', 'person'], 0], 'and not shown or counted');
  assert.deepStrictEqual([cards, client.written.filter((line) => line.id === 690).map((line) => line.result)], [[], [{ decision: 'decline' }]], 'what it asks is declined at once');
  await reply(THREAD_A, 'turn-1', 'Fern started one.');
  await say(convo, 'SECOND please', { session: THREAD_A, turn: 'turn-2' });
  await worksOn(convo, 'same-hooks');
  await reply(THREAD_A, 'turn-2', 'Fern carries on.');
});

// WHOSE STOP A HELPER'S END WAS. A row reads as the person's when their stop of
// Fern's turn ended it. The turn that counts is the one ending, or the one that
// gave the helper its work, whichever turn first recorded the helper.

// Stop all, as the page sends it: Fern's turn is the person's to end from now.
function stopEveryone(convo) {
  control.handleCancel({ processes: chats, pendingPermissions: new Map(), broadcast: () => {} }, null, { type: 'cancel', conversationId: convo, all: true });
}
async function turnEnds(thread, turn, status) {
  client.feed(P.turnCompleted(thread, turn, status));
  await settled();
}
const keptRows = (convo) => transcripts.loadTranscript(convo).filter((t) => t.type === 'helpers').map((t) => t.rows.map((r) => [r.agent, r.state, r.stoppedBy]).sort());
// A first turn with one helper, which the person stops with everyone else, and
// Fern's next turn on the same thread, which gives that helper more work.
async function stoppedThenMore(convo, id) {
  await say(convo, 'FIRST please', { thread: THREAD_A, turn: 'turn-1' });
  startHelper(THREAD_A, 'turn-1', id);
  stopEveryone(convo);
  await turnEnds(THREAD_A, 'turn-1', 'interrupted');
  assert.deepStrictEqual(whose(convo, id), ['killed', 'person'], 'the first turn\'s end was the person\'s');
  await say(convo, 'SECOND please', { session: THREAD_A, turn: 'turn-2' });
  await worksOn(convo, id);
}
// A first turn whose one helper finishes in it, and Fern's next turn.
async function endedThenNext(convo, id) {
  await say(convo, 'FIRST please', { thread: THREAD_A, turn: 'turn-1' });
  startHelper(THREAD_A, 'turn-1', id);
  endHelper(id);
  await reply(THREAD_A, 'turn-1', 'Fern started one.');
  await say(convo, 'SECOND please', { session: THREAD_A, turn: 'turn-2' });
}

test('a helper of a turn the person stopped, given more work in Fern\'s next turn, reads "Stopped before finishing" when that turn ends by itself', async () => {
  const convo = fresh();
  await stoppedThenMore(convo, 'again-rates');
  await reply(THREAD_A, 'turn-2', 'Fern carries on.');
  assert.deepStrictEqual([whose(convo, 'again-rates'), helpers.runningCount(convo)], [['killed', undefined], 0], 'it ended with her turn, as no one\'s stop');
  const last = shown(convo, 'again-rates');
  assert.deepStrictEqual(['stoppedBy' in last, words.stateWords(last, 'again-rates')], [false, 'Stopped before finishing'], 'and the page reads it so');
});

test('a helper of a turn the person stopped, given more work in Fern\'s next turn, is kept as no one\'s stop when its batch is kept only after that', async () => {
  const convo = fresh();
  await say(convo, 'FIRST please', { thread: THREAD_A, turn: 'turn-1' });
  for (const id of ['kept-rates', 'kept-deck']) startHelper(THREAD_A, 'turn-1', id);
  endHelper('kept-rates');
  // Deck ends with its Stop not answered, which keeps the batch open.
  const answerDeck = stopRow(convo, 'kept-deck');
  await turnEnds('kept-deck', 'turn-kept-deck', 'interrupted');
  stopEveryone(convo);
  await turnEnds(THREAD_A, 'turn-1', 'interrupted');
  await say(convo, 'SECOND please', { session: THREAD_A, turn: 'turn-2' });
  await worksOn(convo, 'kept-rates');
  await reply(THREAD_A, 'turn-2', 'Fern carries on.');
  assert.deepStrictEqual(keptRows(convo), [], 'nothing is kept while deck\'s Stop is unanswered');
  await answerDeck();
  assert.deepStrictEqual(keptRows(convo), [[['kept-deck', 'killed', 'person'], ['kept-rates', 'killed', undefined]]]);
});

// Both ways Fern's own interrupt of a helper is reported.
const INTERRUPTIONS = [
  ['on her own thread', (id) => {
    const item = { id: `act-stop-${id}`, agentPath: `root/${id}`, agentThreadId: id, kind: 'interrupted' };
    client.feed(P.subAgentActivityItem(THREAD_A, 'turn-2', item, 'started'), P.subAgentActivityItem(THREAD_A, 'turn-2', item, 'completed'));
  }],
  ['by the end of its turn', (id) => client.feed(P.turnCompleted(id, `again-${id}`, 'interrupted'))],
];
for (const [how, interrupt] of INTERRUPTIONS) {
  test(`a helper of a turn the person stopped, given more work in Fern's next turn and interrupted there by Fern, is no one's stop: reported ${how}`, async () => {
    const convo = fresh();
    const id = `hers-${INTERRUPTIONS.findIndex(([name]) => name === how)}`;
    await stoppedThenMore(convo, id);
    interrupt(id);
    assert.deepStrictEqual([whose(convo, id), 'stoppedBy' in shown(convo, id), helpers.runningCount(convo)], [['killed', undefined], false, 0]);
    await reply(THREAD_A, 'turn-2', 'Fern carries on.');
    assert.deepStrictEqual(whose(convo, id), ['killed', undefined], 'and stays so when her turn ends');
  });
}

test('every helper running when a turn the person stopped ends is theirs, one Fern started after their stop among them', async () => {
  const convo = fresh();
  await say(convo, 'FIRST please', { thread: THREAD_A, turn: 'turn-1' });
  startHelper(THREAD_A, 'turn-1', 'swept-rates');
  stopEveryone(convo);
  // Her interrupt has not landed, so her turn can still start one.
  startHelper(THREAD_A, 'turn-1', 'swept-deck');
  assert.deepStrictEqual([whose(convo, 'swept-rates'), whose(convo, 'swept-deck')], [['killed', 'person'], ['running', undefined]]);
  await turnEnds(THREAD_A, 'turn-1', 'interrupted');
  assert.deepStrictEqual([whose(convo, 'swept-rates'), whose(convo, 'swept-deck')], [['killed', 'person'], ['killed', 'person']]);
  assert.strictEqual(words.stateWords(shown(convo, 'swept-deck'), 'swept-deck'), 'Stopped by you');
  assert.deepStrictEqual(keptRows(convo), [[['swept-deck', 'killed', 'person'], ['swept-rates', 'killed', 'person']]], 'and is kept so');
});

test('a helper of an earlier turn, given more work after the person stopped Fern\'s next, is theirs when that turn ends', async () => {
  const convo = fresh();
  await endedThenNext(convo, 'earlier-rates');
  stopEveryone(convo);
  client.feed(P.turnStarted('earlier-rates', 'again-earlier-rates'));
  assert.deepStrictEqual(whose(convo, 'earlier-rates'), ['running', undefined], 'her turn has not ended yet');
  await turnEnds(THREAD_A, 'turn-2', 'interrupted');
  assert.deepStrictEqual(whose(convo, 'earlier-rates'), ['killed', 'person']);
});

// WHAT ELSE A LATER TURN'S WORK GOES THROUGH: the row's own Stop and the cap,
// each naming the turn that is running.
const steers = () => client.sent.filter((r) => r.method === 'turn/steer').map((r) => [r.params.threadId, r.params.expectedTurnId, r.params.input[0].text]);

test('a helper given more work in a later turn is stopped from its row in that turn, and Fern reads it there', async () => {
  const convo = fresh();
  await endedThenNext(convo, 'row-rates');
  await worksOn(convo, 'row-rates');
  await stopRow(convo, 'row-rates')();
  assert.deepStrictEqual([whose(convo, 'row-rates'), stopsOf('row-rates').at(-1)], [['killed', 'person'], 'again-row-rates'], 'its new turn is the one interrupted');
  assert.deepStrictEqual(steers().map(([thread, turn, text]) => [thread, turn, text.startsWith('The person stopped the helper row-rates.')]), [[THREAD_A, 'turn-2', true]]);
  await reply(THREAD_A, 'turn-2', 'Fern carries on.');
  assert.deepStrictEqual(whose(convo, 'row-rates'), ['killed', 'person'], 'and it stays theirs when her turn ends');
});

// By design this passes before a Codex helper could be stopped. "a helper given
// more work in a later turn is stopped from its row in that turn, and Fern reads
// it there" shares its setup and fails there.
test('while five run, a helper given more work in a later turn is stopped by the cap in that turn, and Fern reads why there', async () => {
  const convo = fresh();
  await endedThenNext(convo, 'cap-rates');
  for (const n of [1, 2, 3, 4, 5]) startHelper(THREAD_A, 'turn-2', `cap-five-${n}`);
  client.feed(P.turnStarted('cap-rates', 'again-cap-rates'));
  await settled();
  const row = rowOf(convo, 'cap-rates');
  assert.deepStrictEqual([row.state, row.capped, row.stoppedBy, row.batch], ['killed', true, undefined, 'turn-1'], 'stopped by the cap, and no one else');
  assert.deepStrictEqual(stopsOf('cap-rates'), ['again-cap-rates'], 'its new turn is the one interrupted');
  assert.deepStrictEqual(steers().map(([thread, turn, text]) => [thread, turn, text.startsWith('Rundock stopped the helper cap-rates: ')]), [[THREAD_A, 'turn-2', true]]);
  assert.strictEqual(helpers.runningCount(convo), 5);
  await reply(THREAD_A, 'turn-2', 'Fern carries on.');
});
