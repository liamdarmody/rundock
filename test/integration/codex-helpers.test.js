'use strict';
// CODEX HELPERS: ROWS.
//
// A Codex lead's turn can start helpers, each a thread of its own on the
// shared app-server. With helpers on, every helper the lead starts is a row in
// the conversation's helper list, named and counted while it runs, and its
// own turn never touches the lead's. Upkeep threads Codex runs for itself are
// never rows. A routine, which nobody watches, never shows rows.
//
// The team: Fern leads on Codex; Ash and Rowan (agent name
// example-research-lead) report to Fern. Sky, also on Codex, can take over a
// conversation from Fern.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/harness.js');
const { agentFile } = require('../helpers/workspace.js');

const HELPERS = path.join(__dirname, '..', '..', 'lib', 'delegation', 'helpers.js');
function helpers() {
  assert.ok(fs.existsSync(HELPERS), 'lib/delegation/helpers.js exists');
  return require(HELPERS);
}
const glue = () => require('../../lib/runtime/codex-glue.js');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let client;
before(async () => {
  await h.boot({
    agents: {
      fern: agentFile({ name: 'fern', displayName: 'Fern', role: 'Lead', order: 1, runtime: 'codex', body: 'You are Fern.' }),
      ash: agentFile({ name: 'ash', displayName: 'Ash', order: 2, reportsTo: 'fern' }),
      'example-research-lead': agentFile({ name: 'example-research-lead', displayName: 'Rowan', order: 3, reportsTo: 'fern' }),
      sky: agentFile({ name: 'sky', displayName: 'Sky', order: 4, runtime: 'codex', reportsTo: 'fern', body: 'You are Sky.' }),
    },
    env: { RUNDOCK_PERMISSION_TIMEOUT_MS: '1500' },
  });
  h.internal.stopScheduler();
  helpers().HELPERS_ENABLED = true;
  client = await h.connect();
});

// Every helper held on a file is let go after its test, so no turn outlives it.
const holds = new Set();
function hold(tag) {
  const file = path.join(h.workspaceDir, `hold-${tag}-${process.pid}`);
  holds.add(file);
  return file;
}
const release = (file) => fs.writeFileSync(file, 'go');
const opened = new Set();
afterEach(() => {
  for (const file of holds) if (!fs.existsSync(file)) release(file);
  holds.clear();
  for (const convo of opened) h.reapConvo(convo);
  opened.clear();
});
after(async () => {
  if (fs.existsSync(HELPERS)) require(HELPERS).HELPERS_ENABLED = false;
  for (const file of holds) if (!fs.existsSync(file)) release(file);
  await h.delay(200);
  await h.shutdown();
});

function open(prefix) {
  const convo = h.freshConvoId(prefix);
  opened.add(convo);
  return convo;
}
const sayAs = (agent, convo, words) => {
  const since = client.messages.length;
  client.send({ type: 'chat', conversationId: convo, agent, content: words });
  return since;
};
const say = (convo, words) => sayAs('fern', convo, words);
const turnDone = (convo, since) => client.waitForEvent('system', 'done', convo, { since, timeout: 20000 });
const changes = (convo, since = 0) => client.messages.slice(since).filter((m) => m.type === 'helpers_changed' && m._conversationId === convo);
const rowNamed = (m, name) => (m.helpers || []).find((r) => r.agent === name);
// The first helpers_changed from `since` on whose rows pass `pred`. One that
// never comes fails the test on an assertion.
const rowsWhere = (convo, since, pred, label) => client.waitFor(
  (m) => m.type === 'helpers_changed' && m._conversationId === convo && pred(m.helpers || [], m),
  { since, timeout: 15000, label }).catch((e) => assert.fail(e.message));
const stateOf = (rows, name) => (rows.find((r) => r.agent === name) || {}).state;
// Every one of these has ended by itself. A lead whose turn ends first stops
// the ones still running, and those stops can reach the log after the next
// test has cleared it, so a test that counts stops waits for this first.
const finished = (names) => (rows) => names.every((name) => stateOf(rows, name) === 'completed');

test('a helper Fern starts is a row on Fern\'s list, named, counted while it runs and not once it completes', async () => {
  const convo = open('cxrow');
  const gate = hold('row');
  h.writeCodexScenario([{
    match: { promptIncludes: 'ROW-ONE' }, text: 'Fern on it.', awaitHelpers: true,
    helpers: [{ nickname: 'rates', role: 'worker', untilFile: gate, items: [{ type: 'commandExecution', command: 'ls rates' }] }],
  }]);
  assert.strictEqual(typeof helpers().codexHelper, 'function', 'helpers.js exports codexHelper');
  const since = say(convo, 'ROW-ONE please');
  // The activity item comes first, so the row is named from its path; the
  // helper's thread/started then adds its role.
  const { msg } = await rowsWhere(convo, since, (rows) => rows.some((r) => r.agent === 'rates' && r.role === 'worker' && r.state === 'running'), 'the rates row, running, with its role');
  assert.strictEqual(msg.agentId, 'fern', 'the list is Fern\'s');
  const row = rowNamed(msg, 'rates');
  const { firstBatch, ...rest } = row;
  assert.match(rest.toolUseId, UUID_RE, 'the row is keyed by the helper\'s thread id');
  assert.match(rest.batch, UUID_RE, 'its batch is Fern\'s turn');
  assert.deepStrictEqual(rest, {
    toolUseId: rest.toolUseId, agent: 'rates', kind: 'codex', role: 'worker', task: null,
    state: 'running', step: null, file: null, capped: false, batch: rest.batch, lead: 'fern',
  });
  assert.strictEqual(firstBatch, true, 'the first helper Fern starts in the conversation is her first batch');
  assert.strictEqual(helpers().runningCount(convo), 1, 'a running helper is counted');

  release(gate);
  const { msg: doneMsg } = await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'completed', 'the rates row, completed');
  assert.strictEqual(rowNamed(doneMsg, 'rates').toolUseId, row.toolUseId, 'the same row ends');
  assert.strictEqual(helpers().runningCount(convo), 0, 'a completed helper is not counted');
  const stepped = changes(convo, since).map((m) => rowNamed(m, 'rates')).find((r) => r && r.step);
  assert.deepStrictEqual(stepped && stepped.step, { type: 'commandExecution', detail: 'ls rates' }, 'the row showed what it was running');
  await turnDone(convo, since);
});

test('a helper whose own turn fails ends failed and stops being counted', async () => {
  const convo = open('cxfail');
  h.writeCodexScenario([{
    match: { promptIncludes: 'FAIL-ONE' }, text: 'Fern waited.', awaitHelpers: true,
    helpers: [{ nickname: 'pipeline', status: 'failed' }],
  }]);
  const since = say(convo, 'FAIL-ONE please');
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'pipeline') === 'failed', 'the pipeline row, failed');
  assert.strictEqual(helpers().runningCount(convo), 0);
  await turnDone(convo, since);
});

test('a Codex helper\'s ended row carries its last agent message as its report, its turn\'s time and its thread\'s token total', async () => {
  const convo = open('cxleaves');
  const report = 'Rates are flat.\n\n**bold** and <b>markup</b>';
  h.writeCodexScenario([{
    match: { promptIncludes: 'LEAVES-ONE' }, text: 'Fern waited.', awaitHelpers: true,
    helpers: [{ nickname: 'rates', text: report, usage: { inputTokens: 8000, outputTokens: 200 } }],
  }]);
  const since = say(convo, 'LEAVES-ONE please');
  const { msg } = await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'completed', 'the rates row, completed');
  const row = rowNamed(msg, 'rates');
  assert.deepStrictEqual([row.report, row.durationMs, row.tokens], [report, 100, 8200]);
  await turnDone(convo, since);
});

test('a Codex helper whose thread reports no token usage has null tokens, never 0', async () => {
  const convo = open('cxnousage');
  h.writeCodexScenario([{
    match: { promptIncludes: 'NOUSAGE-ONE' }, text: 'Fern waited.', awaitHelpers: true,
    helpers: [{ nickname: 'deck', text: 'Deck drafted.', usage: false }],
  }]);
  const since = say(convo, 'NOUSAGE-ONE please');
  const { msg } = await rowsWhere(convo, since, (rows) => stateOf(rows, 'deck') === 'completed', 'the deck row, completed');
  const row = rowNamed(msg, 'deck');
  assert.deepStrictEqual([row.report, row.tokens], ['Deck drafted.', null]);
  assert.strictEqual(row.durationMs, 100, 'its time is still its turn\'s');
  await turnDone(convo, since);
});

test('a Codex batch is kept once, after Fern\'s message that started it and before her next, with its rows as they ended', async () => {
  assert.strictEqual(typeof helpers().turnStored, 'function', 'helpers.js exports turnStored');
  const convo = open('cxrecord');
  const ratesGate = hold('record-rates');
  const gate = hold('record');
  h.writeCodexScenario([
    { match: { promptIncludes: 'RECORD-ONE' }, text: 'Fern started two.', awaitHelpers: true, helpers: [{ nickname: 'rates', untilFile: ratesGate, text: 'Rates are flat.' }, { nickname: 'deck', untilFile: gate, text: 'Deck drafted.' }] },
    { match: { promptIncludes: 'RECORD-TWO' }, text: 'Fern carries on.' },
  ]);
  const since = say(convo, 'RECORD-ONE please');
  const records = () => (h.internal.loadTranscript(convo) || []).filter((t) => t.type === 'helpers');
  // Both run until the page has shown both running, so two ran at once.
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'running' && stateOf(rows, 'deck') === 'running', 'both rows, running');
  release(ratesGate);
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'completed', 'the rates row, completed');
  await h.delay(200);
  assert.deepStrictEqual(records(), [], 'deck still runs');
  release(gate);
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'deck') === 'completed', 'the deck row, completed');
  await turnDone(convo, since);
  assert.ok(await h.waitUntil(() => records().length > 0, { timeout: 5000 }), 'the batch was kept');
  await turnDone(convo, say(convo, 'RECORD-TWO please'));
  const order = (h.internal.loadTranscript(convo) || []).map((t) => (t.type === 'helpers' ? 'record' : t.text));
  assert.deepStrictEqual(order.slice(-4), ['Fern started two.', 'record', 'RECORD-TWO please', 'Fern carries on.']);
  const [record] = records();
  assert.deepStrictEqual([record.agent, record.runtime, record.most], ['fern', 'codex', 2]);
  assert.deepStrictEqual(record.rows.map((r) => [r.agent, r.kind, r.state, r.report, r.tokens]).sort(), [['deck', 'codex', 'completed', 'Deck drafted.', 990], ['rates', 'codex', 'completed', 'Rates are flat.', 990]]);
  await h.delay(200);
  assert.strictEqual(records().length, 1, 'once');
});

test('a Codex batch whose row\'s Stop is answered after Fern\'s second turn has been stored is kept after her message that started it, above the person\'s second message and her second reply', async () => {
  assert.strictEqual(typeof helpers().turnStored, 'function', 'helpers.js exports turnStored');
  const convo = open('cxplace');
  const ratesGate = hold('place-rates');
  const gate = hold('place');
  const { since, lead, ids, server } = await fernHolds(convo, 'PLACE-ONE', [{ nickname: 'rates', untilFile: ratesGate }, { nickname: 'deck', untilFile: gate }],
    { rule: { text: 'Fern started two.' }, more: [{ match: { promptIncludes: 'PLACE-TWO' }, text: 'Fern carries on.' }] });
  const stored = () => (h.internal.loadTranscript(convo) || []).map((t) => (t.type === 'helpers' ? 'record' : t.text));
  release(ratesGate);
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'completed', 'the rates row, completed');
  let sent = false;
  let answer;
  const answered = new Promise((resolve) => { answer = resolve; });
  beforeInterrupt(server, () => { sent = true; return answered; });
  stopRow(convo, ids.deck);
  await handled();
  assert.ok(sent, 'deck\'s stop is under way');
  release(lead);
  await turnDone(convo, since);
  await turnDone(convo, say(convo, 'PLACE-TWO please'));
  // Deck's stop is answered only now, so the batch can't be kept before her
  // second reply is stored, and one added at the end would stand below it.
  assert.deepStrictEqual(stored(), ['PLACE-ONE please', 'Fern started two.', 'PLACE-TWO please', 'Fern carries on.'], 'her second turn is stored while deck\'s stop is unanswered');
  answer();
  assert.ok(await h.waitUntil(() => stored().includes('record'), { timeout: 5000 }), 'the batch was kept');
  assert.deepStrictEqual(stored(), ['PLACE-ONE please', 'Fern started two.', 'record', 'PLACE-TWO please', 'Fern carries on.']);
});

test('with helpers off, a Fern turn with a helper keeps no row, report, time, tokens or record, and the transcript, the history and the delta are as they were', async () => {
  // By design this passes on a server that keeps no record too. Its sibling,
  // "a Codex batch is kept once, after Fern's message that started it and
  // before her next, with its rows as they ended", shares its setup and fails
  // there.
  const { deltaSince } = require('../../lib/store/transcripts.js');
  const entry = ({ timestamp, ...rest }) => rest;
  const convo = open('cxrecordoff');
  helpers().HELPERS_ENABLED = false;
  try {
    h.writeCodexScenario([{ match: { promptIncludes: 'RECORDOFF-ONE' }, text: 'Fern started one.', awaitHelpers: true, helpers: [{ nickname: 'rates', text: 'Rates are flat.', usage: { inputTokens: 8000, outputTokens: 200 } }] }]);
    const since = say(convo, 'RECORDOFF-ONE please');
    await turnDone(convo, since);
    await h.delay(300);
    assert.deepStrictEqual([changes(convo, since), helpers().helperRows(convo)], [[], []], 'no row');
    const stored = h.internal.loadTranscript(convo);
    assert.deepStrictEqual(stored.map(entry), [
      { role: 'user', agent: 'user', text: 'RECORDOFF-ONE please' },
      { role: 'agent', agent: 'fern', text: 'Fern started one.' },
    ], 'the transcript as it was');
    const asked = client.messages.length;
    client.send({ type: 'get_session_history', conversationId: convo, sessionIds: [], limit: 200 });
    const { msg } = await client.waitFor((m) => m.type === 'session_history' && m.conversationId === convo, { since: asked, label: 'the history' });
    assert.deepStrictEqual(msg.messages.map(entry), [
      { role: 'user', content: 'RECORDOFF-ONE please', agentId: null },
      { role: 'assistant', content: 'Fern started one.', agentId: 'fern' },
    ], 'the history as it was');
    assert.deepStrictEqual(deltaSince(stored, 'ash', undefined, [], null, true), { text: 'USER: RECORDOFF-ONE please\n\nFERN: Fern started one.', truncated: 0, clipped: 0 }, 'what an arriving agent is told as it was');
  } finally {
    helpers().HELPERS_ENABLED = true;
  }
});


test('a helper given more work after it completed runs and is counted again', async () => {
  const convo = open('cxagain');
  const gate = hold('again');
  const lead = hold('again-lead');
  h.writeCodexScenario([{
    match: { promptIncludes: 'AGAIN-ONE' }, text: 'Fern sent more.', untilFile: lead,
    helpers: [{ nickname: 'hooks', again: { untilFile: gate } }],
  }]);
  const since = say(convo, 'AGAIN-ONE please');
  const { index } = await rowsWhere(convo, since, (rows) => stateOf(rows, 'hooks') === 'completed', 'the hooks row, completed');
  assert.strictEqual(helpers().runningCount(convo), 0);
  release(gate);
  await rowsWhere(convo, index + 1, (rows) => stateOf(rows, 'hooks') === 'running', 'the hooks row, running again');
  await rowsWhere(convo, index + 1, (rows) => stateOf(rows, 'hooks') === 'completed', 'the hooks row, completed again');
  const rows = changes(convo, since).pop().helpers.filter((r) => r.agent === 'hooks');
  assert.strictEqual(rows.length, 1, 'still one row for the helper');
  release(lead);
  await turnDone(convo, since);
});

test('an upkeep thread announced after its activity item is withdrawn from the list and the count', async () => {
  const convo = open('cxupkeep');
  const gate = hold('upkeep');
  h.writeCodexScenario([{
    match: { promptIncludes: 'UPKEEP-LATE' }, text: 'Fern tidied.', awaitHelpers: true,
    helpers: [{ nickname: 'rates', untilFile: gate }, { nickname: 'tidy', source: 'review', untilFile: gate }],
  }]);
  const since = say(convo, 'UPKEEP-LATE please');
  const { index } = await rowsWhere(convo, since, (rows) => stateOf(rows, 'tidy') === 'running', 'the tidy row before it is proven upkeep');
  const { msg } = await rowsWhere(convo, index + 1, (rows) => !rows.some((r) => r.agent === 'tidy'), 'the list without tidy');
  assert.strictEqual(stateOf(msg.helpers, 'rates'), 'running', 'the real helper stays');
  assert.strictEqual(helpers().runningCount(convo), 1, 'only the real helper is counted');
  release(gate);
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'completed', 'the rates row, completed');
  assert.ok(!changes(convo, index + 1).some((m) => rowNamed(m, 'tidy')), 'tidy never comes back');
});

test('an upkeep thread announced before its activity item is never a row', async () => {
  const convo = open('cxupfirst');
  h.writeCodexScenario([{
    match: { promptIncludes: 'UPKEEP-FIRST' }, text: 'Fern tidied.', awaitHelpers: true,
    helpers: [{ nickname: 'tidy', source: 'memory_consolidation', threadStartedFirst: true }, { nickname: 'rates' }],
  }]);
  const since = say(convo, 'UPKEEP-FIRST please');
  await turnDone(convo, since);
  const seen = changes(convo, since);
  assert.ok(seen.some((m) => rowNamed(m, 'rates')), 'the real helper beside it is a row');
  assert.ok(!seen.some((m) => rowNamed(m, 'tidy')), 'the upkeep thread never is');
  assert.strictEqual(helpers().runningCount(convo), 0);
});

test('helpers nicknamed like teammates stay Codex helpers and hand nothing over', async () => {
  const convo = open('cxmates');
  h.writeCodexScenario([{
    match: { promptIncludes: 'MATES-ONE' }, text: 'Fern kept it in house.', awaitHelpers: true,
    helpers: [{ nickname: 'ash' }, { nickname: 'example-research-lead' }],
  }]);
  const since = say(convo, 'MATES-ONE please');
  const { msg } = await client.waitFor((m) => m.type === 'result' && m._conversationId === convo, { since, timeout: 20000, label: 'Fern\'s result' });
  assert.strictEqual(msg._agent, 'fern', 'Fern answers');
  await turnDone(convo, since);
  const last = changes(convo, since).pop();
  assert.ok(last, 'the helpers were listed');
  for (const name of ['ash', 'example-research-lead']) {
    const row = rowNamed(last, name);
    assert.ok(row, `a row named ${name}`);
    assert.strictEqual(row.kind, 'codex', `${name} is a Codex helper, not a teammate`);
  }
  assert.strictEqual(h.readInvocations().filter((i) => i.bin === 'claude' && i.env && i.env.RUNDOCK_CONVO_ID === convo).length, 0, 'no teammate was started');
});

test('with helpers on, a Fern turn that starts none sends no helper list', async () => {
  const quiet = open('cxquiet');
  const busy = open('cxbusy');
  h.writeCodexScenario([
    { match: { promptIncludes: 'QUIET-ONE' }, text: 'Fern alone.' },
    { match: { promptIncludes: 'BUSY-ONE' }, text: 'Fern with one.', awaitHelpers: true, helpers: [{ nickname: 'calendar' }] },
  ]);
  let since = say(quiet, 'QUIET-ONE please');
  await turnDone(quiet, since);
  assert.deepStrictEqual(changes(quiet, since), [], 'no helpers_changed without helper events');
  since = say(busy, 'BUSY-ONE please');
  await turnDone(busy, since);
  assert.ok(changes(busy, since).length > 0, 'the same turn with a helper does send one');
});

test('a Codex routine that starts a helper shows no rows, and the helper\'s approval is declined at once', async () => {
  // By design this passes before helpers existed too. Its sibling, "a helper
  // Fern starts is a row on Fern's list, named, counted while it runs and not
  // once it completes", fails without helpers.
  h.clearInvocations();
  h.writeCodexScenario([{
    match: { promptIncludes: 'routine with a helper' }, text: 'routine done.', awaitHelpers: true,
    helpers: [{ nickname: 'inbox', approval: { command: 'rm -rf build' } }],
  }]);
  const since = client.messages.length;
  const agent = h.internal.discoverAgents().find((a) => a.id === 'fern');
  h.internal.executeRoutine(agent, { name: 'helper-routine', schedule: 'every day at 09:00', prompt: 'routine with a helper' }, 'codex-helper-routine');
  assert.ok(await h.waitUntil(() => h.readInvocations().some((i) => i.approvalDecision != null), { timeout: 20000 }), 'the helper asked');
  const decisions = h.readInvocations().filter((i) => i.approvalDecision != null);
  assert.deepStrictEqual(decisions.map((d) => d.approvalDecision), ['decline'], 'declined at once');
  assert.ok(decisions[0].threadId, 'on the helper\'s own thread');
  await h.delay(300);
  assert.deepStrictEqual(client.messages.slice(since).filter((m) => m.type === 'helpers_changed' || m.type === 'control_request'), [], 'no rows and no card');
});

test('rows work the same on codex-cli 0.144.3 and 0.156.1, and 0.156.1 still warns that it is outside the tested range', async () => {
  const RANGE_WARNING = '[CodexAppServer] codex-cli 0.156.1 is outside the tested range (>=0.144 <0.146); the app-server protocol may have drifted';
  for (const version of ['0.156.1', '0.144.3']) {
    const convo = open('cxver');
    h.writeCodexScenario([{
      match: { promptIncludes: 'VERSION-ONE' }, text: 'Fern on this version.', awaitHelpers: true,
      helpers: [{ nickname: 'rates' }],
    }], { version });
    glue().shutdownCodexAppServer();
    // Every warning while the app-server starts on this version.
    const warned = [];
    const warn = console.warn;
    console.warn = (...args) => { warned.push(args.map(String).join(' ')); warn.apply(console, args); };
    try {
      const since = say(convo, `VERSION-ONE on ${version}`);
      await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'completed', `the rates row on ${version}`);
      assert.strictEqual((await glue().getCodexAppServer()).version(), version, `the app-server reported ${version}`);
      await turnDone(convo, since);
    } finally {
      console.warn = warn;
    }
    const ranged = warned.filter((line) => line.includes('tested range'));
    if (version === '0.156.1') assert.deepStrictEqual(ranged, [RANGE_WARNING], 'the warning, word for word, as today');
    else assert.deepStrictEqual(ranged, [], '0.144.3 is in the tested range: no warning');
  }
});

// By design this passes before helpers existed too. Its sibling, "rows work
// the same on codex-cli 0.144.3 and 0.156.1, and 0.156.1 still warns that it
// is outside the tested range", starts the app-server and a helper the same
// way and fails without helpers.
test('with helpers on, no feature flag or agent setting reaches the app-server', async () => {
  h.clearInvocations();
  const convo = open('cxflags');
  h.writeCodexScenario([{ match: { promptIncludes: 'FLAGS-ONE' }, text: 'Fern plain.', awaitHelpers: true, helpers: [{ nickname: 'rates' }] }]);
  glue().shutdownCodexAppServer();
  const since = say(convo, 'FLAGS-ONE please');
  await turnDone(convo, since);
  const spawns = h.readInvocations().filter((i) => i.mode === 'app-server' && i.event === 'spawn');
  assert.ok(spawns.length >= 1, 'the app-server was started in this test');
  for (const s of spawns) assert.doesNotMatch(JSON.stringify(s.argv), /features|multi_agent|agents/, 'nothing in the argv');
  const starts = h.readInvocations().filter((i) => i.mode === 'app-server' && (i.method === 'thread/start' || i.method === 'thread/resume'));
  assert.ok(starts.length >= 1);
  for (const s of starts) assert.doesNotMatch(JSON.stringify(s.params), /features|multi_agent|"agents"/, 'nothing in the thread params');
});

// WHAT THE WINDOW DOES WITH A FERN REPLY: it scans the reply and sends the
// first DELEGATE marker back as a delegate message (public/markers.js, the
// only reader of that marker). A Codex turn has ended by the time its reply
// reaches the window, so the server answers as it always has: there is no
// live process to hand over from, and nobody is started. These tests pin that
// answer, and that it is the same with helper events as without them.
const { scanMarkers } = require('../../public/markers.js');
const NO_LIVE_PROCESS = 'No active process to delegate from';
const invocations = (agent, convo) => h.readInvocations().filter((i) => i.agent === agent && i.env && i.env.RUNDOCK_CONVO_ID === convo);
async function delegateOutcome(convo, words) {
  const since = say(convo, words);
  const { msg: result } = await client.waitFor((m) => m.type === 'result' && m._conversationId === convo, { since, timeout: 20000, label: 'Fern\'s result' });
  await turnDone(convo, since);
  const { delegation } = scanMarkers(result.result);
  const after = client.messages.length;
  client.send({ type: 'delegate', conversationId: convo, targetAgent: delegation.targetAgent, context: delegation.context });
  const answered = () => invocations('ash', convo).length > 0
    || client.messages.slice(after).some((m) => m._conversationId === convo && (m.subtype === 'delegation_error' || m.subtype === 'agent_switch'));
  assert.ok(await h.waitUntil(answered, { timeout: 15000 }), 'the server answered the delegate message');
  await h.delay(300);
  return {
    delegation,
    ash: invocations('ash', convo).length,
    rowan: invocations('example-research-lead', convo).length,
    errors: client.messages.slice(after).filter((m) => m._conversationId === convo && m.subtype === 'delegation_error').map((m) => m.content),
    page: client.messages.slice(after).filter((m) => m._conversationId === convo && m.type !== 'helpers_changed')
      .map((m) => [m.type, m.subtype || null, typeof m.content === 'string' ? m.content : null]),
  };
}

// By design this passes before helpers existed too. Its sibling, "a helper
// Fern starts is a row on Fern's list, named, counted while it runs and not
// once it completes", fails without helpers.
test('with helpers on, Fern\'s DELEGATE markers name the first agent and get the same answer as a reply with no helpers', async () => {
  const cases = [
    { tag: 'one', brief: 'ON-DELEGATE-ONE brief', reply: 'Bringing in Ash.\n<!-- RUNDOCK:DELEGATE agent=ash -->\nON-DELEGATE-ONE brief\n<!-- /RUNDOCK:DELEGATE -->' },
    { tag: 'two', brief: 'ON-DELEGATE-TWO brief', reply: 'Bringing in two.\n<!-- RUNDOCK:DELEGATE agent=ash -->\nON-DELEGATE-TWO brief\n<!-- /RUNDOCK:DELEGATE -->\n<!-- RUNDOCK:DELEGATE agent=example-research-lead -->\nON-DELEGATE-TWO other\n<!-- /RUNDOCK:DELEGATE -->' },
  ];
  for (const c of cases) {
    const seen = [];
    for (const withHelpers of [false, true]) {
      const convo = open(`cxdel-${c.tag}${withHelpers ? '-h' : ''}`);
      h.writeCodexScenario([{
        match: { promptIncludes: `on delegate ${c.tag}` }, text: c.reply, awaitHelpers: withHelpers,
        helpers: withHelpers ? [{ nickname: 'ash' }, { nickname: 'rates' }] : [],
      }]);
      h.writeScenario([{ match: { agent: 'ash', promptIncludes: c.brief }, turn: [{ text: 'Ash took it.' }] }]);
      seen.push(await delegateOutcome(convo, `on delegate ${c.tag}`));
    }
    assert.deepStrictEqual(seen[0].delegation, { targetAgent: 'ash', context: c.brief }, `${c.tag}: the first marker names Ash, with its own brief`);
    assert.deepStrictEqual(seen[0].errors, [NO_LIVE_PROCESS], `${c.tag}: the server's answer, once, word for word`);
    assert.deepStrictEqual([seen[0].ash, seen[0].rowan], [0, 0], `${c.tag}: nobody was started`);
    assert.deepStrictEqual(seen[1], seen[0], `${c.tag}: the same answer, helper events or not`);
  }
});

// A HELPER'S APPROVALS. A helper's request that needs a card raises it on
// Fern's turn, naming the helper; the answer goes back on the helper's own
// request, and any line after it onto the helper's own turn.
const { refusalNotice, approvalNotice } = require('../../scripts/refusal-notice.js');
const SHELL = process.platform === 'win32' ? 'PowerShell' : 'Bash';
const decisions = () => h.readInvocations().filter((i) => i.approvalDecision != null);
const appServer = (method) => h.readInvocations().filter((i) => i.mode === 'app-server' && i.method === method);
const fernThread = () => appServer('turn/start')[0].params.threadId;
const cards = (convo, since) => client.messages.slice(since).filter((m) => m.type === 'control_request' && m._conversationId === convo);
const cardAfter = (convo, since) => client.waitFor((m) => m.type === 'control_request' && m._conversationId === convo, { since, timeout: 15000, label: 'a card' })
  .catch((e) => assert.fail(e.message));
const answer = (convo, card, allow, extra = {}) => client.send({ type: 'permission_response', requestId: card.request_id, conversationId: convo, allow, ...extra });
async function decidedOn(threadId, n = 1) {
  await h.waitUntil(() => decisions().filter((d) => d.threadId === threadId).length >= n, { timeout: 15000 });
  return decisions().filter((d) => d.threadId === threadId).map((d) => d.approvalDecision);
}
// Fern starts rates, which asks to run a command; by default Fern's turn
// waits for rates to end. `lead` adds to Fern's rule, `config` to the stub's.
async function ratesAsks(convo, tag, { approval = {}, lead = {}, rates = {}, more = [], config } = {}) {
  h.clearInvocations();
  h.writeCodexScenario([{
    match: { promptIncludes: tag }, text: 'Fern heard from rates.', awaitHelpers: true, ...lead,
    helpers: [{ nickname: 'rates', ...rates, approval: { command: 'rm -rf build', reason: 'clear the old build', ...approval } }],
  }, ...more], config);
  const since = say(convo, `${tag} please`);
  const { msg: card } = await cardAfter(convo, since);
  return { since, card };
}

test('a helper\'s approval raises a card on Fern\'s turn naming the helper, and Allow answers accept on the helper\'s request', async () => {
  const convo = open('cxallow');
  const { since, card } = await ratesAsks(convo, 'ALLOW-ONE');
  assert.strictEqual(card._agent, 'fern', 'the card is on Fern');
  assert.ok(card._helper, 'the card names a helper');
  assert.match(card._helper.agentId, UUID_RE);
  assert.deepStrictEqual(card._helper, { agentId: card._helper.agentId, agentType: 'rates', runtime: 'codex' });
  assert.strictEqual(card.request.tool_name, SHELL);
  assert.strictEqual(card.request.input.command, 'rm -rf build');
  const row = rowNamed(changes(convo, since).pop(), 'rates');
  assert.strictEqual(card._helper.agentId, row.toolUseId, 'the same helper as its row');
  assert.deepStrictEqual(decisions(), [], 'nothing answered before the person does');
  answer(convo, card, true);
  assert.deepStrictEqual(await decidedOn(card._helper.agentId), ['accept']);
  await turnDone(convo, since);
  assert.strictEqual(cards(convo, since).length, 1, 'one card');
});

test('a helper\'s card still waiting when a window connects is replayed naming the helper on Codex', async () => {
  const convo = open('cxreplay');
  const { card } = await ratesAsks(convo, 'REPLAY-ONE');
  const other = await h.connect();
  try {
    const { msg } = await other.waitFor((m) => m.type === 'control_request' && m.request_id === card.request_id, { label: 'the replayed card' });
    assert.deepStrictEqual(msg._helper, { agentId: card._helper.agentId, agentType: 'rates', runtime: 'codex' });
    assert.strictEqual(msg._agent, 'fern');
  } finally {
    other.close();
  }
  answer(convo, card, false);
  assert.deepStrictEqual(await decidedOn(card._helper.agentId), ['decline']);
});

test('each helper Fern starts in one turn shares that turn as its batch, and a later turn\'s helpers have their own', async () => {
  const convo = open('cxbatch');
  h.writeCodexScenario([
    { match: { promptIncludes: 'BATCH-ONE' }, text: 'Two.', awaitHelpers: true, helpers: [{ nickname: 'rates' }, { nickname: 'pipeline' }] },
    { match: { promptIncludes: 'BATCH-TWO' }, text: 'One.', awaitHelpers: true, helpers: [{ nickname: 'deck' }] },
  ]);
  const one = say(convo, 'BATCH-ONE please');
  await turnDone(convo, one);
  const two = say(convo, 'BATCH-TWO please');
  await turnDone(convo, two);
  const rows = changes(convo, one).pop().helpers;
  const batchOf = (name) => rows.find((r) => r.agent === name).batch;
  assert.match(batchOf('rates'), UUID_RE, 'a batch is a turn id');
  assert.strictEqual(batchOf('pipeline'), batchOf('rates'), 'one turn, one batch');
  assert.notStrictEqual(batchOf('deck'), batchOf('rates'), 'a later turn, its own batch');
  const most = changes(convo, two).pop().most;
  assert.deepStrictEqual(Object.keys(most).sort(), [batchOf('rates'), batchOf('deck')].sort(), 'most is kept per batch for Codex rows too');
  assert.strictEqual(most[batchOf('deck')], 1, 'deck ran alone');
});

test('Deny on a helper\'s card answers decline on the helper\'s request', async () => {
  const convo = open('cxdeny');
  const { since, card } = await ratesAsks(convo, 'DENY-ONE');
  answer(convo, card, false);
  assert.deepStrictEqual(await decidedOn(card._helper.agentId), ['decline']);
  await turnDone(convo, since);
});

test('a helper\'s card left to its time limit answers decline on the helper\'s request', async () => {
  const convo = open('cxtimeout');
  const { since, card } = await ratesAsks(convo, 'TIMEOUT-ONE');
  await client.waitFor((m) => m.type === 'permission_timeout' && m.requestId === card.request_id, { since, timeout: 10000, label: 'the time limit' });
  assert.deepStrictEqual(await decidedOn(card._helper.agentId), ['decline']);
  await turnDone(convo, since);
});

test('cancelling the conversation answers a helper\'s card with cancel on the helper\'s request', async () => {
  const convo = open('cxcancel');
  const { since, card } = await ratesAsks(convo, 'CANCEL-ONE');
  client.send({ type: 'cancel', conversationId: convo });
  assert.deepStrictEqual(await decidedOn(card._helper.agentId), ['cancel']);
  await client.waitForEvent('system', 'done', convo, { since, timeout: 15000 });
});

test('after Deny, the refusal line is steered onto the helper\'s own turn, never Fern\'s', async () => {
  const convo = open('cxrefuse');
  const { since, card } = await ratesAsks(convo, 'REFUSE-ONE', { approval: { awaitSteerMs: 4000 } });
  answer(convo, card, false);
  await turnDone(convo, since);
  const steers = appServer('turn/steer');
  assert.deepStrictEqual(steers.map((s) => [s.params.threadId, s.params.input]), [[card._helper.agentId, [{ type: 'text', text: refusalNotice('denied', SHELL) }]]]);
  assert.ok(steers[0].params.expectedTurnId, 'bound to the helper\'s turn');
  assert.ok(!steers.some((s) => s.params.threadId === fernThread()), 'nothing steered onto Fern');
});

test('after the time limit, the refusal line is steered onto the helper\'s own turn', async () => {
  const convo = open('cxlimit');
  const { since, card } = await ratesAsks(convo, 'LIMIT-ONE', { approval: { awaitSteerMs: 4000 } });
  await turnDone(convo, since);
  assert.deepStrictEqual(appServer('turn/steer').map((s) => [s.params.threadId, s.params.input[0].text]), [[card._helper.agentId, refusalNotice('timeout', SHELL)]]);
});

test('after Allow on a card, the approval line is steered onto the helper\'s own turn, never Fern\'s', async () => {
  const convo = open('cxnotice');
  const { since, card } = await ratesAsks(convo, 'NOTICE-ONE', { approval: { awaitSteerOnAcceptMs: 4000 } });
  answer(convo, card, true, { card: true });
  await turnDone(convo, since);
  assert.deepStrictEqual(appServer('turn/steer').map((s) => [s.params.threadId, s.params.input[0].text]), [[card._helper.agentId, approvalNotice(SHELL)]]);
});

test('a helper\'s refusal line that cannot be steered is dropped, never carried into Fern\'s next turn', async () => {
  const convo = open('cxdrop');
  const { since, card } = await ratesAsks(convo, 'DROP-ONE', {
    more: [{ match: { promptIncludes: 'DROP-NEXT' }, text: 'Fern again.' }], config: { noSteer: true },
  });
  answer(convo, card, false);
  await turnDone(convo, since);
  assert.ok(appServer('turn/steer').length >= 1, 'a steer was tried');
  const next = say(convo, 'DROP-NEXT please');
  await turnDone(convo, next);
  const prompts = h.codexTurnPrompts();
  assert.strictEqual(prompts.length, 2, 'Fern\'s next turn ran');
  assert.ok(!prompts[1].includes(refusalNotice('denied', SHELL)), 'the line was not queued for Fern');
});

test('a helper\'s card still up when Fern\'s turn ends is declined on the helper\'s request', async () => {
  const convo = open('cxleadend');
  const gate = hold('leadend');
  const { since, card } = await ratesAsks(convo, 'LEADEND-ONE', { lead: { awaitHelpers: false, untilFile: gate } });
  release(gate);
  await turnDone(convo, since);
  assert.deepStrictEqual(await decidedOn(card._helper.agentId), ['decline']);
});

test('a helper\'s approval with no Fern turn running is declined at once and raises no card', async () => {
  const convo = open('cxnolead');
  const gate = hold('nolead');
  h.clearInvocations();
  h.writeCodexScenario([{
    match: { promptIncludes: 'NOLEAD-ONE' }, text: 'Fern is done.',
    helpers: [{ nickname: 'rates', untilFile: gate, interruptFails: true, approval: { command: 'rm -rf build' } }],
  }]);
  const since = say(convo, 'NOLEAD-ONE please');
  await turnDone(convo, since);
  const { msg } = await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'running', 'the rates row');
  release(gate);
  assert.deepStrictEqual(await decidedOn(rowNamed(msg, 'rates').toolUseId), ['decline']);
  await h.delay(300);
  assert.deepStrictEqual(cards(convo, since), [], 'no card');
});

test('a helper\'s own helper\'s approval is declined at once with no card, beside the helper\'s that raises one', async () => {
  const convo = open('cxdeep');
  const { since, card } = await ratesAsks(convo, 'DEEP-ONE', { rates: { depth2: { approval: { command: 'rm -rf deeper' } } } });
  const deep = decisions().filter((d) => d.threadId !== card._helper.agentId);
  assert.deepStrictEqual(deep.map((d) => d.approvalDecision), ['decline'], 'the deeper helper was declined before rates asked');
  assert.strictEqual(card._helper.agentType, 'rates', 'the one card is rates\'');
  answer(convo, card, true);
  await turnDone(convo, since);
  assert.strictEqual(cards(convo, since).length, 1, 'one card in all');
});

test('after Deny, the helper\'s next request raises a new card', async () => {
  const convo = open('cxretry');
  const gate = hold('retry');
  const { since, card } = await ratesAsks(convo, 'RETRY-ONE', {
    lead: { awaitHelpers: false, untilFile: gate },
    rates: { again: { approval: { command: 'rm -rf build/cache' } } },
  });
  answer(convo, card, false);
  const { msg: second } = await client.waitFor((m) => m.type === 'control_request' && m._conversationId === convo && m.request_id !== card.request_id,
    { since, timeout: 15000, label: 'a second card' });
  assert.deepStrictEqual(second._helper, card._helper, 'the same helper asks again');
  assert.strictEqual(second.request.input.command, 'rm -rf build/cache');
  answer(convo, second, true);
  assert.deepStrictEqual(await decidedOn(card._helper.agentId, 2), ['decline', 'accept']);
  release(gate);
  await turnDone(convo, since);
});

// A CODEX DELEGATE'S HELPERS. Ash hands a task to Sky, on Codex, whose
// delegate turn starts rates, which asks to run a command. Rates is a row on
// Sky's list and its approval reaches a card naming Sky and rates, as a chat
// turn's does. With helpers off, the same turn shows neither.
async function skyAsDelegate(convo, tag) {
  h.clearInvocations();
  h.writeScenario([{ match: { agent: 'ash', promptIncludes: `${tag}-ASH` }, turn: [{ text: 'Ash will hand this on.' }] }]);
  h.writeCodexScenario([{ match: { promptIncludes: `${tag}-SKY brief` }, text: 'Sky heard from rates.', awaitHelpers: true,
    helpers: [{ nickname: 'rates', approval: { command: 'rm -rf build', reason: 'clear the old build' } }] }]);
  const first = sayAs('ash', convo, `${tag}-ASH please`);
  await turnDone(convo, first);
  const since = client.messages.length;
  client.send({ type: 'delegate', conversationId: convo, targetAgent: 'sky', context: `${tag}-SKY brief` });
  return since;
}
const skyResult = (convo, since) => client.waitFor((m) => m.type === 'result' && m._conversationId === convo && m._agent === 'sky',
  { since, timeout: 20000, label: 'Sky\'s result' });

test('a helper Sky starts as a delegate is a row on Sky\'s list, and its approval raises a card naming Sky and the helper, answered on the helper\'s request', async () => {
  const convo = open('cxdelsky');
  const since = await skyAsDelegate(convo, 'SKYDEL');
  assert.ok(await h.waitUntil(() => changes(convo, since).some((m) => rowNamed(m, 'rates')), { timeout: 15000 }), 'rates is listed');
  const { msg: card } = await cardAfter(convo, since);
  assert.strictEqual(card._agent, 'sky', 'the card is on Sky, the delegate');
  assert.ok(card._helper, 'the card names a helper');
  assert.deepStrictEqual(card._helper, { agentId: card._helper.agentId, agentType: 'rates', runtime: 'codex' });
  assert.strictEqual(card.request.input.command, 'rm -rf build');
  const listed = changes(convo, since).filter((m) => rowNamed(m, 'rates'));
  assert.ok(listed.every((m) => m.agentId === 'sky'), 'the list is Sky\'s');
  assert.strictEqual(rowNamed(listed.pop(), 'rates').toolUseId, card._helper.agentId, 'the same helper as its row');
  assert.deepStrictEqual(decisions(), [], 'nothing answered before the person does');
  answer(convo, card, true);
  assert.deepStrictEqual(await decidedOn(card._helper.agentId), ['accept']);
  await skyResult(convo, since);
  assert.strictEqual(cards(convo, since).length, 1, 'one card');
});

test('with helpers off, the same helper of Sky\'s as a delegate gets no row and no card, and its request is declined at once', async () => {
  // By design this passes before helpers existed too. Its sibling, "a helper
  // Sky starts as a delegate is a row on Sky's list, and its approval raises a
  // card naming Sky and the helper, answered on the helper's request", fails
  // without helpers.
  const convo = open('cxdelskyoff');
  helpers().HELPERS_ENABLED = false;
  try {
    const since = await skyAsDelegate(convo, 'SKYOFF');
    await skyResult(convo, since);
    assert.deepStrictEqual(decisions().map((d) => d.approvalDecision), ['decline'], 'the helper\'s request was declined at once');
    assert.notStrictEqual(decisions()[0].threadId, appServer('turn/start')[0].params.threadId, 'on the helper\'s thread, not Sky\'s');
    assert.deepStrictEqual(cards(convo, since), [], 'no card');
    assert.deepStrictEqual(changes(convo, since), [], 'no row');
  } finally {
    helpers().HELPERS_ENABLED = true;
  }
});

// THE CAP. At most five helpers run at once in a conversation. A Codex helper
// is running before Rundock hears of it, so a sixth is stopped: it gets no
// row or count, its turn is interrupted, its row is shown stopped, Fern reads
// why and the refusal is recorded.
const CAP_LINE = (name) => `Rundock stopped the helper ${name}: at most five helpers run at once. Wait for these to report back, then start the rest.`;
const FIVE = ['rates', 'pipeline', 'deck', 'hooks', 'calendar'];
const fiveOn = (gate) => FIVE.map((nickname) => ({ nickname, untilFile: gate }));
const running = (rows) => rows.filter((r) => r.state === 'running').length;
const maxRunning = (convo, since) => Math.max(0, ...changes(convo, since).map((m) => running(m.helpers || [])));
const stopped = (name) => (rows) => rows.some((r) => r.agent === name && r.capped);
function capEvents(convo) {
  const dir = path.join(h.workspaceDir, '.rundock', 'state');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^events-\d{4}-\d{2}\.jsonl$/.test(f)); } catch (e) { return []; }
  const out = [];
  for (const f of files) {
    for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) if (l.trim()) out.push(JSON.parse(l));
  }
  return out.filter((e) => e.e === 'helper_cap' && e.conv === convo);
}
// The app-server's own request time limit, shortened for `fn`.
async function withRequestLimit(ms, fn) {
  const server = await glue().getCodexAppServer();
  const prev = server._requestTimeoutMs;
  server._requestTimeoutMs = ms;
  try { return await fn(); } finally { server._requestTimeoutMs = prev; }
}

test('a sixth helper is stopped: no row or count, then interrupted, its row shown stopped, Fern steered with one line and the refusal recorded, and nothing more reaches the person', async () => {
  const convo = open('cxcap');
  const gate = hold('cap');
  h.clearInvocations();
  h.writeCodexScenario([
    { match: { promptIncludes: 'CAP-ONE' }, text: 'Fern waits.', awaitHelpers: true, helpers: [...fiveOn(gate), { nickname: 'inbox', holdForInterrupt: true }] },
    { match: { promptIncludes: 'CAP-NEXT' }, text: 'Fern again.' },
  ]);
  const since = say(convo, 'CAP-ONE please');
  const { msg } = await rowsWhere(convo, since, stopped('inbox'), 'the inbox row, stopped');
  const inbox = rowNamed(msg, 'inbox');
  assert.deepStrictEqual([inbox.state, inbox.capped], ['killed', true]);
  assert.deepStrictEqual(msg.helpers.filter((r) => r.capped).map((r) => r.agent), ['inbox'], 'only the inbox is shown stopped');
  assert.ok(msg.helpers.every((r) => r.firstBatch === true), 'all six are Fern\'s first batch, the stopped one included');
  assert.strictEqual(running(msg.helpers), 5, 'the five run on');
  assert.ok(!changes(convo, since).some((m) => stateOf(m.helpers || [], 'inbox') === 'running'), 'the inbox never ran on the list');
  assert.strictEqual(maxRunning(convo, since), 5, 'never more than five counted');
  assert.ok(await h.waitUntil(() => appServer('turn/steer').length === 1), 'Fern was steered');
  const calls = h.readInvocations().filter((i) => i.mode === 'app-server' && ['turn/interrupt', 'turn/steer'].includes(i.method));
  assert.deepStrictEqual(calls.map((i) => i.method), ['turn/interrupt', 'turn/steer'], 'interrupted, then steered');
  assert.strictEqual(calls[0].params.threadId, inbox.toolUseId, 'the inbox\'s own turn was interrupted');
  assert.ok(calls[0].params.turnId, 'by its turn id');
  assert.deepStrictEqual([calls[1].params.threadId, calls[1].params.input], [fernThread(), [{ type: 'text', text: CAP_LINE('inbox') }]]);
  assert.ok(await h.waitUntil(() => capEvents(convo).length === 1), 'the refusal was recorded');
  assert.deepStrictEqual(capEvents(convo).map((e) => [e.agent, e.d]), [['fern', { outcome: 'refused' }]]);
  release(gate);
  await turnDone(convo, since);
  const page = client.messages.slice(since).filter((m) => m._conversationId === convo);
  assert.ok(!page.some((m) => m.type === 'control_request' || m.type === 'error'), 'no card and no error');
  assert.ok(!JSON.stringify(page).includes('Rundock stopped the helper'), 'the line reached Fern alone');
  const next = say(convo, 'CAP-NEXT please');
  await turnDone(convo, next);
  assert.ok(!h.codexTurnPrompts()[1].includes(CAP_LINE('inbox')), 'said once: not again in Fern\'s next turn');
  assert.strictEqual(capEvents(convo).length, 1);
});

test('when a sixth helper\'s interrupt is refused, it runs and is counted, with no line and no event', async () => {
  const convo = open('cxcapfail');
  const gate = hold('capfail');
  h.clearInvocations();
  h.writeCodexScenario([{ match: { promptIncludes: 'CAPFAIL-ONE' }, text: 'Fern waits.', awaitHelpers: true,
    helpers: [...fiveOn(gate), { nickname: 'inbox', untilFile: gate, interruptFails: true }] }]);
  const since = say(convo, 'CAPFAIL-ONE please');
  const { msg } = await rowsWhere(convo, since, (rows) => stateOf(rows, 'inbox') === 'running', 'the inbox row, running');
  assert.strictEqual(rowNamed(msg, 'inbox').capped, false);
  assert.strictEqual(running(msg.helpers), 6, 'six counted');
  assert.strictEqual(appServer('turn/interrupt').length, 1, 'the interrupt was tried');
  release(gate);
  await turnDone(convo, since);
  await h.delay(200);
  assert.deepStrictEqual(appServer('turn/steer'), [], 'no line');
  assert.deepStrictEqual(capEvents(convo), [], 'no event');
  assert.strictEqual(stateOf(changes(convo, since).pop().helpers, 'inbox'), 'completed');
});

test('when a sixth helper\'s interrupt is never answered, it runs and is counted once the request times out, with no line and no event', async () => {
  const convo = open('cxcapdrop');
  const gate = hold('capdrop');
  await withRequestLimit(1000, async () => {
    h.clearInvocations();
    h.writeCodexScenario([{ match: { promptIncludes: 'CAPDROP-ONE' }, text: 'Fern waits.', awaitHelpers: true,
      helpers: [...fiveOn(gate), { nickname: 'inbox', untilFile: gate, dropInterrupt: true }] }]);
    const since = say(convo, 'CAPDROP-ONE please');
    assert.ok(await h.waitUntil(() => appServer('turn/interrupt').length === 1), 'the interrupt was sent');
    const sent = Date.now();
    const { msg } = await rowsWhere(convo, since, (rows) => stateOf(rows, 'inbox') === 'running', 'the inbox row, running');
    assert.ok(Date.now() - sent >= 500, 'not before the request timed out');
    assert.strictEqual(running(msg.helpers), 6, 'six counted');
    release(gate);
    await turnDone(convo, since);
    await h.delay(200);
    assert.deepStrictEqual(appServer('turn/steer'), [], 'no line');
    assert.deepStrictEqual(capEvents(convo), [], 'no event');
  });
});

test('when Fern cannot be steered, the line about a stopped helper is put in her next turn', async () => {
  const convo = open('cxcapq');
  const gate = hold('capq');
  h.clearInvocations();
  h.writeCodexScenario([
    { match: { promptIncludes: 'CAPQ-ONE' }, text: 'Fern waits.', awaitHelpers: true, helpers: [...fiveOn(gate), { nickname: 'inbox', holdForInterrupt: true }] },
    { match: { promptIncludes: 'CAPQ-NEXT' }, text: 'Fern again.' },
  ], { noSteer: true });
  const since = say(convo, 'CAPQ-ONE please');
  await rowsWhere(convo, since, stopped('inbox'), 'the inbox row, stopped');
  assert.ok(await h.waitUntil(() => appServer('turn/steer').length === 1), 'a steer was tried');
  release(gate);
  await turnDone(convo, since);
  const next = say(convo, 'CAPQ-NEXT please');
  await turnDone(convo, next);
  const prompts = h.codexTurnPrompts();
  assert.ok(!prompts[0].includes(CAP_LINE('inbox')));
  assert.ok(prompts[1].includes(CAP_LINE('inbox')), 'the line is in Fern\'s next turn');
});

test('when Fern\'s turn has ended before a sixth helper\'s turn is known, it is still stopped, no steer reaches her ended turn and the line opens her next', async () => {
  const convo = open('cxcapended');
  const gate = hold('capended');
  h.clearInvocations();
  h.writeCodexScenario([
    { match: { promptIncludes: 'ENDED-ONE' }, text: 'Fern is done for now.', helpers: [...fiveOn(gate), { nickname: 'inbox', afterLead: true, holdForInterrupt: true }] },
    { match: { promptIncludes: 'ENDED-NEXT' }, text: 'Fern again.' },
  ]);
  const since = say(convo, 'ENDED-ONE please');
  await turnDone(convo, since);
  assert.ok(changes(convo, since).some((m) => rowNamed(m, 'rates')), 'Fern\'s five were listed');
  const { msg } = await rowsWhere(convo, since, stopped('inbox'), 'the inbox row, stopped');
  const inbox = rowNamed(msg, 'inbox');
  assert.deepStrictEqual([inbox.state, inbox.capped], ['killed', true]);
  const five = FIVE.map((name) => rowNamed(msg, name).toolUseId);
  assert.deepStrictEqual(appServer('turn/interrupt').map((s) => s.params.threadId).filter((id) => !five.includes(id)), [inbox.toolUseId], 'the inbox\'s own turn was interrupted, beside the five that ended with Fern\'s');
  assert.ok(await h.waitUntil(() => capEvents(convo).length === 1), 'the refusal was recorded');
  await h.delay(200);
  assert.deepStrictEqual(appServer('turn/steer'), [], 'no steer reached Fern\'s ended turn');
  const next = say(convo, 'ENDED-NEXT please');
  await turnDone(convo, next);
  const prompts = h.codexTurnPrompts();
  assert.strictEqual(prompts.length, 2, 'Fern\'s next turn ran');
  assert.ok(!prompts[0].includes(CAP_LINE('inbox')));
  assert.ok(prompts[1].includes(CAP_LINE('inbox')), 'the exact line opens Fern\'s next turn');
  assert.strictEqual(capEvents(convo).length, 1, 'recorded once');
  assert.ok(await h.waitUntil(() => appServer('turn/interrupt').length === FIVE.length + 1, { timeout: 15000 }), 'the five were interrupted with Fern');
  release(gate);
});

// Rows of Fern's that run while no turn of hers on this app-server does, as a
// turn in progress elsewhere would report them: the end of her own turn ends
// the helpers it started. Resolves a function that ends them.
function fernHasRunning(convo, tag, names) {
  const recs = names.map((name) => ({ threadId: `thread-${tag}-${name}`, leadThreadId: `thread-${tag}`, leadTurnId: `turn-${tag}`, name, role: null, state: 'running', turnId: `turn-${tag}-${name}`, step: null, file: null, capped: false }));
  const ctl = { interrupt: async () => {}, steer: async () => {}, queue: () => {} };
  for (const rec of recs) helpers().codexHelper(convo, 'fern', rec, 'start', ctl);
  return () => { for (const rec of recs) helpers().codexHelper(convo, 'fern', Object.assign(rec, { state: 'completed' }), 'end', ctl); };
}

test('while five others of hers run, a helper Fern starts in a later turn is stopped and she reads why in that turn', async () => {
  const convo = open('cxcaplater');
  const gate = hold('caplater');
  h.clearInvocations();
  h.writeCodexScenario([
    { match: { promptIncludes: 'LATER-ONE' }, text: 'Five started.' },
    { match: { promptIncludes: 'LATER-TWO' }, text: 'Fern waits.', awaitHelpers: true, helpers: [{ nickname: 'inbox', holdForInterrupt: true }] },
  ]);
  const first = say(convo, 'LATER-ONE please');
  await turnDone(convo, first);
  const end = fernHasRunning(convo, 'LATER', FIVE);
  assert.strictEqual(helpers().runningCount(convo), 5, 'five run');
  const since = say(convo, 'LATER-TWO please');
  await rowsWhere(convo, since, stopped('inbox'), 'the inbox row, stopped');
  assert.ok(await h.waitUntil(() => appServer('turn/steer').length === 1), 'Fern was steered');
  const laterTurn = appServer('turn/start').at(-1).params.threadId;
  assert.deepStrictEqual(appServer('turn/steer').map((s) => [s.params.threadId, s.params.input[0].text]), [[laterTurn, CAP_LINE('inbox')]], 'onto the turn that started it');
  assert.strictEqual(maxRunning(convo, first), 5);
  release(gate);
  await turnDone(convo, since);
  end();
});

test('after a helper is stopped and one of the five ends, Fern can start it again and it runs', async () => {
  const convo = open('cxcapretry');
  const gate = hold('capretry');
  const ratesGate = hold('capretry-rates');
  const leadGate = hold('capretry-lead');
  h.clearInvocations();
  h.writeCodexScenario([
    { match: { promptIncludes: 'RETRYCAP-ONE' }, text: 'Fern waits.', untilFile: leadGate,
      helpers: [{ nickname: 'rates', untilFile: ratesGate }, ...fiveOn(gate).slice(1), { nickname: 'inbox', holdForInterrupt: true }] },
    { match: { promptIncludes: 'RETRYCAP-TWO' }, text: 'Fern again.', awaitHelpers: true, helpers: [{ nickname: 'inbox' }] },
  ]);
  const first = say(convo, 'RETRYCAP-ONE please');
  await rowsWhere(convo, first, stopped('inbox'), 'the inbox row, stopped');
  release(ratesGate);
  await rowsWhere(convo, first, (rows) => stateOf(rows, 'rates') === 'completed', 'rates done');
  assert.strictEqual(appServer('turn/interrupt').length, 1, 'only the inbox was stopped');
  release(leadGate);
  await turnDone(convo, first);
  assert.ok(await h.waitUntil(() => appServer('turn/interrupt').length === FIVE.length, { timeout: 15000 }), 'the four left were interrupted with Fern');
  const since = say(convo, 'RETRYCAP-TWO please');
  const { msg } = await rowsWhere(convo, since, (rows) => rows.some((r) => r.agent === 'inbox' && r.state === 'running'), 'the new inbox row, running');
  assert.strictEqual(running(msg.helpers), 1, 'the rest ended with Fern\'s first turn');
  await turnDone(convo, since);
  const again = msg.helpers.find((r) => r.agent === 'inbox' && r.state === 'running').toolUseId;
  assert.ok(!appServer('turn/interrupt').some((i) => i.params.threadId === again), 'the new one was not stopped');
  assert.strictEqual(capEvents(convo).length, 1);
  release(gate);
});

test('two conversations each run five helpers at once', async () => {
  const a = open('cxcapa');
  const b = open('cxcapb');
  const gate = hold('captwo');
  h.clearInvocations();
  h.writeCodexScenario([
    { match: { promptIncludes: 'TWO-A' }, text: 'A waits.', awaitHelpers: true, helpers: fiveOn(gate) },
    { match: { promptIncludes: 'TWO-B' }, text: 'B waits.', awaitHelpers: true, helpers: fiveOn(gate) },
  ]);
  const sa = say(a, 'TWO-A please');
  const sb = say(b, 'TWO-B please');
  await rowsWhere(a, sa, (rows) => running(rows) === 5, 'five in the first');
  await rowsWhere(b, sb, (rows) => running(rows) === 5, 'five in the second');
  assert.deepStrictEqual([helpers().runningCount(a), helpers().runningCount(b)], [5, 5]);
  assert.deepStrictEqual(appServer('turn/interrupt'), [], 'none stopped');
  release(gate);
  await turnDone(a, sa);
  await turnDone(b, sb);
});

test('while five run, a helper given more work is stopped the same way, its row shown stopped', async () => {
  const convo = open('cxcapagain');
  const gate = hold('capagain');
  const againGate = hold('capagain-more');
  const leadGate = hold('capagain-lead');
  h.clearInvocations();
  h.writeCodexScenario([{ match: { promptIncludes: 'AGAIN-ONE' }, text: 'Fern waits.', untilFile: leadGate,
    helpers: [{ nickname: 'rates', again: { untilFile: againGate, holdForInterrupt: true } }, ...fiveOn(gate).slice(1), { nickname: 'inbox', untilFile: gate }] }]);
  const since = say(convo, 'AGAIN-ONE please');
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'completed' && running(rows) === 5, 'rates done, five running');
  release(againGate);
  const { msg } = await rowsWhere(convo, since, stopped('rates'), 'the rates row, stopped');
  assert.strictEqual(stateOf(msg.helpers, 'rates'), 'killed');
  assert.strictEqual(maxRunning(convo, since), 5);
  assert.ok(await h.waitUntil(() => appServer('turn/steer').length === 1), 'Fern was steered');
  assert.strictEqual(appServer('turn/steer')[0].params.input[0].text, CAP_LINE('rates'));
  release(gate);
  await rowsWhere(convo, since, finished([...FIVE.slice(1), 'inbox']), 'the five, finished before Fern');
  release(leadGate);
  await turnDone(convo, since);
});

test('a stopped helper given more work while five still run is stopped again, and Fern reads why again', async () => {
  const convo = open('cxcaptwice');
  const gate = hold('captwice');
  const againGate = hold('captwice-more');
  const leadGate = hold('captwice-lead');
  h.clearInvocations();
  h.writeCodexScenario([{ match: { promptIncludes: 'TWICE-ONE' }, text: 'Fern waits.', untilFile: leadGate,
    helpers: [...fiveOn(gate), { nickname: 'inbox', holdForInterrupt: true, again: { untilFile: againGate, holdForInterrupt: true } }] }]);
  const since = say(convo, 'TWICE-ONE please');
  await rowsWhere(convo, since, stopped('inbox'), 'the inbox row, stopped');
  assert.ok(await h.waitUntil(() => appServer('turn/steer').length === 1), 'Fern was steered');
  release(againGate);
  assert.ok(await h.waitUntil(() => appServer('turn/steer').length === 2), 'Fern was steered again');
  const stops = appServer('turn/interrupt');
  assert.strictEqual(stops.length, 2, 'interrupted again');
  assert.strictEqual(stops[1].params.threadId, stops[0].params.threadId, 'the same helper');
  assert.notStrictEqual(stops[1].params.turnId, stops[0].params.turnId, 'on its new turn');
  assert.deepStrictEqual(appServer('turn/steer').map((s) => s.params.input[0].text), [CAP_LINE('inbox'), CAP_LINE('inbox')]);
  assert.ok(await h.waitUntil(() => capEvents(convo).length === 2), 'each refusal recorded');
  assert.ok(!changes(convo, since).some((m) => stateOf(m.helpers || [], 'inbox') === 'running'), 'the inbox never ran on the list');
  assert.strictEqual(maxRunning(convo, since), 5);
  release(gate);
  await rowsWhere(convo, since, finished(FIVE), 'the five, finished before Fern');
  release(leadGate);
  await turnDone(convo, since);
});

test('a stopped helper\'s approval is declined at once and raises no card', async () => {
  const convo = open('cxcapask');
  const gate = hold('capask');
  const leadGate = hold('capask-lead');
  await withRequestLimit(1500, async () => {
    h.clearInvocations();
    h.writeCodexScenario([{ match: { promptIncludes: 'CAPASK-ONE' }, text: 'Fern waits.', untilFile: leadGate,
      helpers: [...fiveOn(gate), { nickname: 'inbox', dropInterrupt: true, delayMs: 200, approval: { command: 'rm -rf inbox' } }] }]);
    const since = say(convo, 'CAPASK-ONE please');
    assert.ok(await h.waitUntil(() => decisions().length === 1), 'the inbox asked');
    assert.deepStrictEqual(decisions().map((d) => d.approvalDecision), ['decline']);
    assert.strictEqual(appServer('turn/interrupt').length, 1, 'the inbox was interrupted');
    assert.strictEqual(decisions()[0].threadId, appServer('turn/interrupt')[0].params.threadId, 'the stopped helper');
    assert.deepStrictEqual(cards(convo, since), [], 'no card');
    await rowsWhere(convo, since, (rows) => !!rowNamed({ helpers: rows }, 'inbox'), 'the inbox row once the request times out');
    release(gate);
    await rowsWhere(convo, since, finished(FIVE), 'the five, finished before Fern');
    release(leadGate);
    await turnDone(convo, since);
  });
});

// THE FIRST BATCH. Fern starts helpers without asking, so her first helpers
// in a conversation are marked for the page's notice instead of a card: every
// helper started in her first turn that starts any. She is then kept on the
// conversation's record as noticed, and no later batch of hers is marked
// there, the conversation opened again included.
const { readConversations, writeConversations } = require('../../lib/store/persistence.js');
const record = (convo) => readConversations().find((c) => c && c.id === convo);
const plant = (entry) => writeConversations([entry, ...readConversations()]);
const pendingIn = (convo) => [...h.internal.pendingPermissionRequests.values()].filter((p) => p.conversationId === convo);
// Each helper's marks across every list sent from `since` on.
function marksIn(convo, since) {
  const out = {};
  for (const m of changes(convo, since)) for (const r of m.helpers || []) (out[r.agent] = out[r.agent] || new Set()).add(r.firstBatch);
  return Object.fromEntries(Object.entries(out).map(([name, set]) => [name, [...set]]));
}
async function listed() {
  const since = client.messages.length;
  client.send({ type: 'get_conversations' });
  const { msg } = await client.waitFor((m) => m.type === 'conversations', { since, timeout: 10000, label: 'the conversation list' });
  return msg.conversations;
}
// Fern (or `agent`) starts `names` in one turn and waits for them to end.
async function batch(convo, words, agent = 'fern') {
  const since = sayAs(agent, convo, words);
  await turnDone(convo, since);
  return since;
}
const batchRule = (words, names) => ({ match: { promptIncludes: words }, text: 'Done.', awaitHelpers: true, helpers: names.map((nickname) => ({ nickname })) });

test('Fern\'s first batch is every helper started in her first turn that starts any, with no card, and a later turn\'s helpers are not marked', async () => {
  const convo = open('cxfirst');
  h.writeCodexScenario([
    { match: { promptIncludes: 'FIRST-NONE' }, text: 'Nothing to hand on.' },
    batchRule('FIRST-ONE', ['rates', 'pipeline']),
    batchRule('FIRST-TWO', ['deck']),
  ]);
  await batch(convo, 'FIRST-NONE please');
  assert.strictEqual((record(convo) || {}).helpersNoticed, undefined, 'a turn that starts none is not the first batch');
  const one = await batch(convo, 'FIRST-ONE please');
  assert.deepStrictEqual(marksIn(convo, one), { rates: [true], pipeline: [true] });
  assert.deepStrictEqual(cards(convo, 0), [], 'no card');
  assert.deepStrictEqual(pendingIn(convo), [], 'nothing waits for an answer');
  assert.deepStrictEqual(record(convo).helpersNoticed, ['fern'], 'Fern is kept as noticed');
  assert.strictEqual(record(convo).helpersAllowed, undefined, 'apart from the leads allowed');
  const two = await batch(convo, 'FIRST-TWO please');
  assert.deepStrictEqual(marksIn(convo, two).deck, [false], 'a later turn\'s helper is not marked');
  assert.deepStrictEqual(record(convo).helpersNoticed, ['fern'], 'kept once');
});

test('in a conversation opened again, Fern\'s next helpers are not marked', async () => {
  const convo = open('cxfirstreopen');
  h.writeCodexScenario([batchRule('REOPEN-ONE', ['rates']), batchRule('REOPEN-TWO', ['deck'])]);
  const one = await batch(convo, 'REOPEN-ONE please');
  assert.deepStrictEqual(marksIn(convo, one), { rates: [true] });
  h.reapConvo(convo);
  const two = await batch(convo, 'REOPEN-TWO please');
  assert.deepStrictEqual(marksIn(convo, two).deck, [false]);
});

test('a conversation whose record keeps Fern as noticed, as after Rundock restarts, is kept when the list loads and marks none of her helpers', async () => {
  const convo = open('cxfirstrestart');
  plant({ id: convo, helpersNoticed: ['fern'] });
  assert.ok(!(await listed()).some((c) => c.id === convo), 'a record holding only the notice is not listed');
  assert.deepStrictEqual(record(convo), { id: convo, helpersNoticed: ['fern'] }, 'and is kept on disk');
  h.writeCodexScenario([batchRule('RESTART-ONE', ['rates'])]);
  const one = await batch(convo, 'RESTART-ONE please');
  assert.deepStrictEqual(marksIn(convo, one), { rates: [false] });
});

test('a window that saves helpersNoticed itself changes nothing: Fern\'s first batch is still marked, and the list never sends it', async () => {
  const convo = open('cxfirstforged');
  client.send({ type: 'save_conversation', conversation: { id: convo, agentId: 'fern', title: 'Forged', helpersNoticed: ['fern'] } });
  assert.ok(await h.waitUntil(() => record(convo), { timeout: 5000 }), 'the conversation was saved');
  assert.strictEqual(record(convo).helpersNoticed, undefined, 'not taken from the window');
  h.writeCodexScenario([batchRule('FORGED-ONE', ['rates'])]);
  const one = await batch(convo, 'FORGED-ONE please');
  assert.deepStrictEqual(marksIn(convo, one), { rates: [true] });
  assert.deepStrictEqual(record(convo).helpersNoticed, ['fern']);
  client.send({ type: 'save_conversation', conversation: { id: convo, agentId: 'fern', title: 'Saved again', helpersNoticed: [] } });
  assert.ok(await h.waitUntil(() => record(convo).title === 'Saved again', { timeout: 5000 }), 'saved again');
  assert.deepStrictEqual(record(convo).helpersNoticed, ['fern'], 'a later save keeps the server\'s list');
  const shown = (await listed()).find((c) => c.id === convo);
  assert.ok(shown, 'the conversation is listed');
  assert.strictEqual(shown.helpersNoticed, undefined, 'without the list');
});

test('Fern in the leads allowed helpers alone is still marked: being allowed is not being noticed', async () => {
  const convo = open('cxfirstallowed');
  plant({ id: convo, helpersAllowed: ['fern'] });
  h.writeCodexScenario([batchRule('ALLOWED-ONE', ['rates'])]);
  const one = await batch(convo, 'ALLOWED-ONE please');
  assert.deepStrictEqual(marksIn(convo, one), { rates: [true] });
  assert.deepStrictEqual(record(convo), { id: convo, helpersAllowed: ['fern'], helpersNoticed: ['fern'] });
});

test('after Sky takes the conversation over from Fern, Sky\'s first batch is marked once', async () => {
  const convo = open('cxfirstsky');
  h.writeCodexScenario([batchRule('SKY-FERN', ['rates']), batchRule('SKY-ONE', ['deck']), batchRule('SKY-TWO', ['hooks'])]);
  const fern = await batch(convo, 'SKY-FERN please');
  assert.deepStrictEqual(marksIn(convo, fern), { rates: [true] });
  const one = await batch(convo, 'SKY-ONE please', 'sky');
  assert.ok(changes(convo, one).every((m) => m.agentId === 'sky'), 'the list is Sky\'s');
  assert.deepStrictEqual(marksIn(convo, one).deck, [true], 'Sky\'s first batch');
  const two = await batch(convo, 'SKY-TWO please', 'sky');
  assert.deepStrictEqual(marksIn(convo, two).hooks, [false], 'once');
  assert.deepStrictEqual(record(convo).helpersNoticed, ['fern', 'sky']);
  assert.deepStrictEqual(cards(convo, 0), [], 'no card for either');
});

test('an upkeep thread that was the only one of Fern\'s first turn leaves her first batch to come: her next turn\'s helper is marked', async () => {
  const convo = open('cxfirstupkeep');
  h.writeCodexScenario([
    { match: { promptIncludes: 'UPFIRST-ONE' }, text: 'Fern tidied.', awaitHelpers: true, helpers: [{ nickname: 'tidy', source: 'review' }] },
    batchRule('UPFIRST-TWO', ['rates']),
  ]);
  const one = await batch(convo, 'UPFIRST-ONE please');
  assert.ok(changes(convo, one).some((m) => rowNamed(m, 'tidy')), 'tidy was a row until its thread said it was upkeep');
  assert.ok(!rowNamed(changes(convo, one).pop(), 'tidy'), 'and was then withdrawn');
  assert.ok(!((record(convo) || {}).helpersNoticed || []).includes('fern'), 'Fern is not kept as noticed');
  const two = await batch(convo, 'UPFIRST-TWO please');
  assert.deepStrictEqual(marksIn(convo, two).rates, [true], 'her first real helper is her first batch');
  assert.deepStrictEqual(record(convo).helpersNoticed, ['fern']);
});

// WHAT A CODEX HELPER HOLDS. A Codex helper's end wakes no process, so it
// holds nothing: an agent that answers while one runs gets its done at once.
const doneFor = (agent, convo, since) => client.messages.slice(since)
  .filter((m) => m.type === 'system' && m.subtype === 'done' && m._conversationId === convo && m._agent === agent).length;
// Fern's turn ends, and rows of hers run (fernHasRunning, above).
async function fernLeavesRunning(convo, tag, names) {
  h.writeCodexScenario([{ match: { promptIncludes: tag }, text: 'Fern started them.' }]);
  const since = say(convo, `${tag} please`);
  await turnDone(convo, since);
  const end = fernHasRunning(convo, tag, names);
  await rowsWhere(convo, since, (rows) => names.every((name) => stateOf(rows, name) === 'running'), 'Fern\'s helpers, running');
  return end;
}

test('while Fern\'s helper still runs, Ash answering in the same conversation gets his done with his result and is left idle', async () => {
  const convo = open('cxholdash');
  const end = await fernLeavesRunning(convo, 'HOLD-FERN', ['rates']);
  h.writeScenario([{ match: { agent: 'ash', promptIncludes: 'HOLD-ASH' }, turn: [{ text: 'Ash answers.' }] }]);
  const since = sayAs('ash', convo, 'HOLD-ASH please');
  await client.waitFor((m) => m.type === 'result' && m._conversationId === convo && m._agent === 'ash', { since, timeout: 20000, label: 'Ash\'s result' });
  await h.delay(300);
  assert.strictEqual(doneFor('ash', convo, since), 1, 'Ash\'s done was sent with his result');
  const ash = h.internal.chatProcesses.get(convo);
  assert.ok(ash && ash.agentId === 'ash', 'Ash answered');
  assert.strictEqual(ash.idle, true, 'and is idle');
  end();
});

// A Codex helper ends only on its own: Ash starting a helper of his own, or
// his process closing, ends none of Fern's, so they stay counted.
const fx = require('../fixtures/stream-json.js');
test('after Fern hands over with five helpers running, Ash starting a helper and his process closing leave hers running and counted, so her next is still stopped', async () => {
  const convo = open('cxhandash');
  const end = await fernLeavesRunning(convo, 'HAND-FERN', FIVE);
  h.writeScenario([{ match: { agent: 'ash', promptIncludes: 'HAND-ASH' }, turn: [
    { raw: fx.taskStarted({ taskId: 'task_hand_ash', toolUseId: 'toolu_hand_ash', description: 'Look around', subagentType: 'Explore' }) },
    { text: 'Ash started one.' },
  ] }]);
  const since = sayAs('ash', convo, 'HAND-ASH please');
  const { msg } = await rowsWhere(convo, since, (rows) => stateOf(rows, 'Explore') === 'running', 'Ash\'s helper, running');
  assert.deepStrictEqual(FIVE.map((name) => stateOf(msg.helpers, name)), FIVE.map(() => 'running'), 'Fern\'s five run on beside it');
  await client.waitFor((m) => m.type === 'result' && m._conversationId === convo && m._agent === 'ash', { since, timeout: 20000, label: 'Ash\'s result' });
  h.reapConvo(convo);
  const { msg: closed } = await rowsWhere(convo, since, (rows) => stateOf(rows, 'Explore') === 'killed', 'Ash\'s close, ending his helper');
  assert.deepStrictEqual(FIVE.map((name) => stateOf(closed.helpers, name)), FIVE.map(() => 'running'), 'and not Fern\'s');
  assert.strictEqual(helpers().runningCount(convo), 5, 'Fern\'s five are still counted');
  h.writeCodexScenario([{ match: { promptIncludes: 'HAND-NEXT' }, text: 'Fern waits.', awaitHelpers: true, helpers: [{ nickname: 'inbox', holdForInterrupt: true }] }]);
  const next = say(convo, 'HAND-NEXT please');
  await rowsWhere(convo, next, stopped('inbox'), 'the inbox row, stopped');
  assert.strictEqual(maxRunning(convo, next), 5, 'never more than five');
  await turnDone(convo, next);
  end();
});

// A ROW'S STOP. The person stops one of Fern's helpers: its turn alone is
// interrupted, its row reads as the person's, Fern reads why, the person is
// told once, and a turn Fern gives it again is interrupted too.
const STOP_LINE = (name) => `The person stopped the helper ${name}. Do not restart it or send it more work. Finish with the other helpers, then say plainly that ${name}'s part was not done because it was stopped.`;
const stopRow = (convo, toolUseId) => client.send({ type: 'stop_helper', conversationId: convo, toolUseId });
const notices = (convo, since) => client.messages.slice(since).filter((m) => m.type === 'system' && m.subtype === 'notice' && m._conversationId === convo).map((m) => m.content);
const interrupts = (threadId) => appServer('turn/interrupt').filter((i) => i.params.threadId === threadId);
const steers = () => appServer('turn/steer').map((s) => [s.params.threadId, s.params.input[0].text]);
const listedLast = (convo, since, name) => { const all = changes(convo, since); return all.length ? rowNamed(all[all.length - 1], name) : undefined; };
// Everything sent so far has been handled: the server answers in order.
async function handled() {
  const since = client.messages.length;
  client.send({ type: 'get_conversations' });
  await client.waitFor((m) => m.type === 'conversations', { since, timeout: 10000, label: 'the conversation list' });
}
// Fern starts these helpers, each in a turn of its own the client knows, and
// her own turn stays open until `lead` is released. The person's message
// begins it, unless `begin` does.
async function fernHolds(convo, tag, specs, { more = [], config, rule = {}, begin = () => say(convo, `${tag} please`) } = {}) {
  const lead = hold(`${tag}-lead`);
  h.clearInvocations();
  h.writeCodexScenario([{ match: { promptIncludes: tag }, text: 'Fern is done.', untilFile: lead, ...rule, helpers: specs }, ...more], config);
  const since = await begin();
  const { msg } = await rowsWhere(convo, since, (rows) => specs.every((s) => stateOf(rows, s.nickname) === 'running'), 'every helper, running');
  const ids = Object.fromEntries(specs.map((s) => [s.nickname, rowNamed(msg, s.nickname).toolUseId]));
  const server = await glue().getCodexAppServer();
  assert.ok(await h.waitUntil(() => Object.values(ids).every((id) => (server._helperThreads.get(id) || {}).turnId), { timeout: 15000 }), 'each turn is known');
  return { since, lead, ids, server };
}
// The first interrupt the server is asked for runs `first` before it is sent.
function beforeInterrupt(server, first) {
  const real = server.interruptTurn;
  server.interruptTurn = async (...args) => {
    server.interruptTurn = real;
    await first();
    return real.apply(server, args);
  };
}

test('a Codex row\'s Stop ends that helper alone, of three, and Fern and the person are each told once', async () => {
  const convo = open('cxstop');
  const gate = hold('cxstop');
  const { since, lead, ids } = await fernHolds(convo, 'STOP-ONE', ['rates', 'pipeline', 'deck'].map((nickname) => ({ nickname, untilFile: gate })));
  stopRow(convo, ids.rates);
  const { msg } = await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'killed', 'the rates row, stopped');
  assert.deepStrictEqual([rowNamed(msg, 'rates').stoppedBy, rowNamed(msg, 'rates').capped], ['person', false]);
  assert.deepStrictEqual(['pipeline', 'deck'].map((n) => [stateOf(msg.helpers, n), 'stoppedBy' in rowNamed(msg, n)]), [['running', false], ['running', false]], 'the others run on');
  assert.strictEqual(helpers().runningCount(convo), 2, 'the count drops by one');
  assert.ok(await h.waitUntil(() => steers().length === 1), 'Fern was steered');
  assert.deepStrictEqual(steers(), [[fernThread(), STOP_LINE('rates')]]);
  assert.deepStrictEqual(appServer('turn/interrupt').map((i) => i.params.threadId), [ids.rates], 'no other thread is interrupted');
  assert.ok(await h.waitUntil(() => notices(convo, since).length === 1), 'the person is told');
  release(gate);
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'pipeline') === 'completed' && stateOf(rows, 'deck') === 'completed', 'the others finished');
  release(lead);
  await turnDone(convo, since);
  assert.deepStrictEqual(notices(convo, since), ['You stopped rates'], 'once');
  const page = client.messages.slice(since).filter((m) => m._conversationId === convo);
  assert.ok(!JSON.stringify(page).includes('Do not restart it'), 'the line reached Fern alone');
  assert.ok(!page.some((m) => m.type === 'helpers_changed' && JSON.stringify(m).includes('interrupt')), 'nothing that stops a helper reaches the page');
  const stored = h.internal.loadTranscript(convo);
  assert.ok(!JSON.stringify(stored).includes('The person stopped') && !JSON.stringify(stored).includes('You stopped'), 'neither is stored');
  assert.deepStrictEqual(stored.filter((t) => t.role === 'user').map((t) => t.text), ['STOP-ONE please'], 'nothing is the person\'s but their message');
  const [record] = stored.filter((t) => t.type === 'helpers');
  assert.deepStrictEqual(record.rows.map((r) => [r.agent, r.state, r.stoppedBy]).sort(), [['deck', 'completed', undefined], ['pipeline', 'completed', undefined], ['rates', 'killed', 'person']], 'the record keeps whose stop it was');
});

test('a Codex stop that loses the race', async () => {
  const convo = open('cxstoprace');
  const gate = hold('cxstoprace');
  const { since, lead, ids, server } = await fernHolds(convo, 'RACE-ONE', [{ nickname: 'rates', untilFile: gate }]);
  let sent = false;
  beforeInterrupt(server, async () => {
    release(gate);
    await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'completed', 'the rates row, completed');
    sent = true;
  });
  stopRow(convo, ids.rates);
  assert.ok(await h.waitUntil(() => sent && interrupts(ids.rates).length === 1, { timeout: 15000 }), 'the stop was sent, too late');
  release(lead);
  await turnDone(convo, since);
  const row = listedLast(convo, since, 'rates');
  assert.deepStrictEqual([row.state, 'stoppedBy' in row, 'stopFailed' in row], ['completed', false, false]);
  assert.deepStrictEqual([notices(convo, since), steers()], [[], []], 'no one is told');
});

test('the guard interrupts a restart', async () => {
  const convo = open('cxguard');
  const gate = hold('cxguard');
  const more = hold('cxguard-more');
  const { since, lead, ids } = await fernHolds(convo, 'GUARD-ONE', [{ nickname: 'rates', holdForInterrupt: true, again: { untilFile: more, holdForInterrupt: true } }, { nickname: 'deck', untilFile: gate }]);
  stopRow(convo, ids.rates);
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'killed', 'the rates row, stopped');
  assert.ok(await h.waitUntil(() => steers().length === 1 && notices(convo, since).length === 1), 'Fern and the person were told');
  const at = client.messages.length;
  release(more);
  assert.ok(await h.waitUntil(() => interrupts(ids.rates).length === 2, { timeout: 15000 }), 'the restart was interrupted');
  const [first, again] = interrupts(ids.rates).map((i) => i.params.turnId);
  assert.ok(first && again && first !== again, 'on its new turn');
  release(gate);
  await rowsWhere(convo, at, (rows) => stateOf(rows, 'deck') === 'completed', 'deck finished');
  assert.deepStrictEqual(changes(convo, at).map((m) => [stateOf(m.helpers, 'rates'), rowNamed(m, 'rates').stoppedBy]), changes(convo, at).map(() => ['killed', 'person']), 'it stays stopped on the list');
  release(lead);
  await turnDone(convo, since);
  assert.deepStrictEqual([notices(convo, since).length, steers().length], [1, 1], 'and no one is told again');
});

test('a helper the person stopped, given more work, has its approval declined at once and raises no card', async () => {
  const convo = open('cxguardask');
  const more = hold('cxguardask-more');
  const { since, lead, ids } = await fernHolds(convo, 'GUARDASK-ONE', [{ nickname: 'rates', holdForInterrupt: true, again: { untilFile: more, interruptFails: true, delayMs: 100, approval: { command: 'rm -rf build' } } }]);
  stopRow(convo, ids.rates);
  await rowsWhere(convo, since, (rows) => rows.some((r) => r.agent === 'rates' && r.stoppedBy === 'person'), 'the rates row, stopped');
  release(more);
  assert.deepStrictEqual(await decidedOn(ids.rates), ['decline']);
  assert.deepStrictEqual(cards(convo, since), [], 'no card');
  release(lead);
  await turnDone(convo, since);
});

test('a second Codex stop after a failure', async () => {
  const convo = open('cxstoptwice');
  const gate = hold('cxstoptwice');
  const { since, lead, ids } = await fernHolds(convo, 'AFTERFAIL-ONE', [{ nickname: 'rates', untilFile: gate, interruptFails: 1 }]);
  stopRow(convo, ids.rates);
  await rowsWhere(convo, since, (rows) => rows.some((r) => r.agent === 'rates' && r.stopFailed === true && r.state === 'running'), 'the first failed');
  const at = client.messages.length;
  stopRow(convo, ids.rates);
  const { msg } = await rowsWhere(convo, at, (rows) => stateOf(rows, 'rates') === 'killed', 'the rates row, stopped');
  assert.deepStrictEqual([rowNamed(msg, 'rates').stoppedBy, 'stopFailed' in rowNamed(msg, 'rates')], ['person', false]);
  assert.deepStrictEqual(changes(convo, at).map((m) => 'stopFailed' in rowNamed(m, 'rates')), changes(convo, at).map(() => false), 'the second Stop cleared the mark');
  assert.strictEqual(interrupts(ids.rates).length, 2);
  release(lead);
  await turnDone(convo, since);
  assert.deepStrictEqual(notices(convo, since), ['You stopped rates']);
});

test('the steer, then the queue: in Fern\'s running turn', async () => {
  const convo = open('cxsteer');
  const { since, lead, ids } = await fernHolds(convo, 'STEER-ONE', [{ nickname: 'rates', holdForInterrupt: true }], { more: [{ match: { promptIncludes: 'STEER-NEXT' }, text: 'Fern again.' }] });
  stopRow(convo, ids.rates);
  assert.ok(await h.waitUntil(() => steers().length === 1, { timeout: 15000 }), 'Fern was steered');
  assert.deepStrictEqual(steers(), [[fernThread(), STOP_LINE('rates')]]);
  release(lead);
  await turnDone(convo, since);
  await turnDone(convo, say(convo, 'STEER-NEXT please'));
  const prompts = h.codexTurnPrompts();
  assert.strictEqual(prompts.length, 2, 'Fern\'s next turn ran');
  assert.ok(!prompts[1].includes(STOP_LINE('rates')), 'said once');
});

test('the steer, then the queue: once Fern\'s turn has ended', async () => {
  const convo = open('cxqueue');
  const gate = hold('cxqueue');
  const { since, lead, ids, server } = await fernHolds(convo, 'QUEUE-ONE', [{ nickname: 'rates', untilFile: gate }], { more: [{ match: { promptIncludes: 'QUEUE-NEXT' }, text: 'Fern again.' }] });
  beforeInterrupt(server, async () => { release(lead); await turnDone(convo, since); });
  stopRow(convo, ids.rates);
  assert.ok(await h.waitUntil(() => notices(convo, since).length === 1, { timeout: 15000 }), 'the stop worked');
  assert.deepStrictEqual(steers(), [], 'no steer reached her ended turn');
  await turnDone(convo, say(convo, 'QUEUE-NEXT please'));
  const prompts = h.codexTurnPrompts();
  assert.deepStrictEqual(prompts.map((p) => p.includes(STOP_LINE('rates'))), [false, true], 'the line opens her next');
  assert.deepStrictEqual(h.internal.loadTranscript(convo).filter((t) => t.role === 'user').map((t) => t.text), ['QUEUE-ONE please', 'QUEUE-NEXT please'], 'and is never the person\'s');
});

test('interrupt error', async () => {
  const convo = open('cxstoperr');
  const gate = hold('cxstoperr');
  const { since, lead, ids } = await fernHolds(convo, 'INTERR-ONE', [{ nickname: 'rates', untilFile: gate, interruptFails: true }, { nickname: 'deck', untilFile: gate }]);
  stopRow(convo, ids.rates);
  const { msg } = await rowsWhere(convo, since, (rows) => rows.some((r) => r.agent === 'rates' && r.stopFailed === true), 'the stop failed');
  assert.deepStrictEqual([stateOf(msg.helpers, 'rates'), 'stoppedBy' in rowNamed(msg, 'rates')], ['running', false]);
  assert.strictEqual(helpers().runningCount(convo), 2, 'both still run');
  release(gate);
  const { msg: end } = await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'completed' && stateOf(rows, 'deck') === 'completed', 'both finished');
  assert.deepStrictEqual(['stopFailed' in rowNamed(end, 'rates'), 'stoppedBy' in rowNamed(end, 'rates')], [false, false], 'the mark goes with its end');
  release(lead);
  await turnDone(convo, since);
  assert.deepStrictEqual([steers(), notices(convo, since)], [[], []], 'no one is told it stopped');
  assert.strictEqual(interrupts(ids.deck).length, 0);
});

test('steer error', async () => {
  const convo = open('cxsteererr');
  const more = hold('cxsteererr-more');
  const { since, lead, ids } = await fernHolds(convo, 'STEERERR-ONE', [{ nickname: 'rates', holdForInterrupt: true, again: { untilFile: more, holdForInterrupt: true } }],
    { config: { noSteer: true }, more: [{ match: { promptIncludes: 'STEERERR-NEXT' }, text: 'Fern again.' }] });
  stopRow(convo, ids.rates);
  await rowsWhere(convo, since, (rows) => rows.some((r) => r.agent === 'rates' && r.stoppedBy === 'person'), 'the rates row, stopped');
  assert.ok(await h.waitUntil(() => steers().length === 1), 'a steer was tried');
  assert.ok(await h.waitUntil(() => notices(convo, since).length === 1), 'the notice still shows');
  release(more);
  assert.ok(await h.waitUntil(() => interrupts(ids.rates).length === 2, { timeout: 15000 }), 'the guard still interrupts a restart');
  release(lead);
  await turnDone(convo, since);
  await turnDone(convo, say(convo, 'STEERERR-NEXT please'));
  assert.deepStrictEqual(h.codexTurnPrompts().map((p) => p.includes(STOP_LINE('rates'))), [false, true], 'the line opens Fern\'s next turn');
  assert.deepStrictEqual(notices(convo, since), ['You stopped rates']);
});

// Each message names a row Fern's running turn doesn't have running, in this
// conversation. The row's own Stop after it works, so nothing was left behind.
for (const [why, send] of [
  ['another conversation\'s row', ({ ids }) => stopRow(open('cxother'), ids.rates)],
  ['a row that has finished', ({ convo, ids }) => stopRow(convo, ids.deck)],
  ['a thread no row has', ({ convo }) => stopRow(convo, '00000000-0000-4000-8000-000000000000')],
]) {
  test(`a Codex stop outside Fern's rows is ignored: ${why}`, async () => {
    const convo = open('cxignored');
    const tag = `IGNORED-${why.length}`;
    const deckGate = hold(`${tag}-deck`);
    const { since, lead, ids } = await fernHolds(convo, tag, [{ nickname: 'rates', holdForInterrupt: true }, { nickname: 'deck', untilFile: deckGate }]);
    release(deckGate);
    await rowsWhere(convo, since, (rows) => stateOf(rows, 'deck') === 'completed', 'deck finished');
    send({ convo, ids });
    await handled();
    assert.deepStrictEqual(appServer('turn/interrupt'), []);
    stopRow(convo, ids.rates);
    await rowsWhere(convo, since, (rows) => rows.some((r) => r.agent === 'rates' && r.stoppedBy === 'person'), 'the row\'s own Stop');
    assert.deepStrictEqual(appServer('turn/interrupt').map((i) => i.params.threadId), [ids.rates]);
    assert.strictEqual(listedLast(convo, since, 'deck').state, 'completed');
    release(lead);
    await turnDone(convo, since);
  });
}

test('a stop for a turn of Fern\'s that is not the one running is ignored', async () => {
  const convo = open('cxnotlead');
  const { since, lead, ids } = await fernHolds(convo, 'NOTLEAD-ONE', [{ nickname: 'rates', holdForInterrupt: true }]);
  const entry = h.internal.chatProcesses.get(convo);
  const thread = entry._turnThreadId;
  entry._turnThreadId = null;
  stopRow(convo, ids.rates);
  await handled();
  assert.deepStrictEqual(appServer('turn/interrupt'), []);
  entry._turnThreadId = thread;
  stopRow(convo, ids.rates);
  await rowsWhere(convo, since, (rows) => rows.some((r) => r.agent === 'rates' && r.stoppedBy === 'person'), 'stopped in her running turn');
  release(lead);
  await turnDone(convo, since);
});

// STOP ALL on a Codex lead interrupts her turn and each helper's.
async function stoppedEveryone(convo, since, ids, rows) {
  const { msg } = await rowsWhere(convo, since, (list) => Object.keys(ids).every((n) => stateOf(list, n) === 'killed'), 'every row ended');
  assert.deepStrictEqual(Object.keys(ids).map((n) => rowNamed(msg, n).stoppedBy), rows.map(() => 'person'));
  await turnDone(convo, since);
  assert.strictEqual(helpers().runningCount(convo), 0);
  for (const id of [fernThread(), ...Object.values(ids)]) assert.ok(await h.waitUntil(() => interrupts(id).length >= 1, { timeout: 15000 }), 'each turn was interrupted');
  await h.delay(200);
  assert.deepStrictEqual([steers(), notices(convo, since)], [[], []], 'Fern ends too, so no one is told');
}

test('Codex Stop all', async () => {
  const convo = open('cxstopall');
  const gate = hold('cxstopall');
  const { since, ids } = await fernHolds(convo, 'STOPALL-ONE', ['rates', 'deck'].map((nickname) => ({ nickname, untilFile: gate })));
  client.send({ type: 'cancel', conversationId: convo, all: true });
  await stoppedEveryone(convo, since, ids, ['rates', 'deck']);
  const kept = () => (h.internal.loadTranscript(convo) || []).filter((t) => t.type === 'helpers');
  assert.ok(await h.waitUntil(() => kept().length === 1, { timeout: 5000 }), 'the batch is kept');
  assert.deepStrictEqual(kept()[0].rows.map((r) => [r.agent, r.state, r.stoppedBy]).sort(), [['deck', 'killed', 'person'], ['rates', 'killed', 'person']]);
});

test('Codex Stop all with an interrupt error', async () => {
  const convo = open('cxstopallerr');
  const gate = hold('cxstopallerr');
  const { since, ids } = await fernHolds(convo, 'STOPALLERR-ONE', [{ nickname: 'rates', untilFile: gate, interruptFails: true }, { nickname: 'deck', untilFile: gate }]);
  client.send({ type: 'cancel', conversationId: convo, all: true });
  await stoppedEveryone(convo, since, ids, ['rates', 'deck']);
  assert.ok(!changes(convo, since).some((m) => (m.helpers || []).some((r) => r.stopFailed)), 'nothing says it could not be stopped');
});

test('reply stop falls back to Stop all: a Codex lead', async () => {
  const convo = open('cxreplystop');
  const gate = hold('cxreplystop');
  const { since, ids } = await fernHolds(convo, 'REPLYSTOP-ONE', ['rates', 'deck'].map((nickname) => ({ nickname, untilFile: gate })));
  const other = await h.connect();
  try {
    const { msg } = await other.waitFor((m) => m.type === 'active_processes', { label: 'active_processes' });
    const row = msg.processes.find((p) => p.conversationId === convo);
    assert.ok(row && row.helpers.length === 2, 'Fern\'s row lists her helpers');
    assert.ok(!('replyStop' in row), 'and never says her reply can be stopped by itself');
  } finally {
    other.close();
  }
  client.send({ type: 'cancel', conversationId: convo });
  await stoppedEveryone(convo, since, ids, ['rates', 'deck']);
  const cancelled = client.messages.slice(since).filter((m) => m.type === 'system' && m.subtype === 'cancelled' && m._conversationId === convo);
  assert.deepStrictEqual(cancelled.map((m) => 'replyOnly' in m), [false]);
  assert.ok(changes(convo, since).every((m) => !('replyStop' in m)));
});

// A HELPER THAT FAILS gets one line in the conversation, naming it as its row
// does and the error Codex reported, once Fern's reply is stored. Read in the
// stored transcript and among what the page was sent.
const codexFailed = (name, error) => `${name} stopped before finishing\nCodex reported an error for ${name}${error ? `: ${error}` : ''}. Anything ${name} changed before stopping is still in your workspace.`;
const sentLines = (convo, since) => client.messages.slice(since).filter((m) => m._conversationId === convo && m.type === 'system' && (m.subtype === 'delegate_stopped' || m.subtype === 'room_overlap'));
const storedLines = (convo) => (h.internal.loadTranscript(convo) || []).filter((t) => t.type === 'delegation' || t.type === 'overlap').map((t) => t.text);
// Every line of the conversation, as sent and as stored, once there are as
// many as `want` and Fern's turn is over.
async function linesAre(convo, since, want, label) {
  await h.waitUntil(() => sentLines(convo, since).length >= want.length, { timeout: 10000 });
  await handled();
  assert.deepStrictEqual(sentLines(convo, since).map((m) => m.content), want, label);
  assert.deepStrictEqual(storedLines(convo), want, 'each is stored as it was sent');
}
const storedOrder = (convo) => (h.internal.loadTranscript(convo) || []).map((t) => (t.type === 'helpers' ? 'record' : t.type ? `${t.type}:${t.text.split('\n')[0]}` : `${t.role}:${t.text}`));

test('a Codex helper that fails gets one line after Fern\'s reply, with its turn\'s error', async () => {
  const convo = open('cxline');
  const gate = hold('cxline');
  const { since, lead } = await fernHolds(convo, 'LINE-ONE', [{ nickname: 'rates', untilFile: gate, status: 'failed', error: 'rate\n  limited', errors: ['slow down'] }, { nickname: 'deck', untilFile: gate }]);
  release(gate);
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'failed' && stateOf(rows, 'deck') === 'completed', 'one failed and one completed');
  await handled();
  assert.deepStrictEqual([sentLines(convo, since), storedLines(convo)], [[], []], 'nothing yet: Fern\'s turn is open');
  release(lead);
  await turnDone(convo, since);
  await linesAre(convo, since, [codexFailed('rates', 'rate limited')], 'one line, for the one that failed');
  const [line] = sentLines(convo, since);
  assert.deepStrictEqual(Object.keys(line).sort(), ['_conversationId', 'content', 'subtype', 'type'], 'with no process id');
  assert.deepStrictEqual(storedOrder(convo), ['user:LINE-ONE please', 'agent:Fern is done.', 'record', 'delegation:rates stopped before finishing']);
  const page = client.messages.slice(since).filter((m) => m._conversationId === convo && (m.type === 'result' || m === line)).map((m) => m.type);
  assert.deepStrictEqual(page, ['result', 'system'], 'the page sees it after her reply');
});

for (const [what, spec, error] of [
  ['its thread\'s last error notification when its turn has none', { error: null, errors: ['slow down', 'the stream broke'] }, 'the stream broke'],
  ['no error', { error: null }, ''],
]) {
  test(`a Codex helper's failure line says ${what}`, async () => {
    const convo = open('cxlineerr');
    const gate = hold(`cxlineerr-${error.length}`);
    const { since, lead } = await fernHolds(convo, `LINEERR-${error.length}X`, [{ nickname: 'rates', untilFile: gate, status: 'failed', ...spec }]);
    release(gate);
    await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'failed', 'the rates row, failed');
    release(lead);
    await turnDone(convo, since);
    await linesAre(convo, since, [codexFailed('rates', error)], 'one line');
  });
}

test('a Codex helper with no nickname is named by its short name in its failure line', async () => {
  const convo = open('cxlineshort');
  h.writeCodexScenario([{ match: { promptIncludes: 'LINESHORT-ONE' }, text: 'Fern is done.', awaitHelpers: true, helpers: [{ nickname: null, agentPath: 'root/team/pipeline', status: 'failed', error: 'lost it' }] }]);
  const since = say(convo, 'LINESHORT-ONE please');
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'pipeline') === 'failed', 'the pipeline row, failed');
  await turnDone(convo, since);
  await linesAre(convo, since, [codexFailed('pipeline', 'lost it')], 'one line');
});

test('a Codex helper\'s next failure is said too, and its first is not said again', async () => {
  const convo = open('cxlineagain');
  const gate = hold('cxlineagain');
  const more = hold('cxlineagain-more');
  const { since, lead } = await fernHolds(convo, 'LINEAGAIN-ONE', [{ nickname: 'rates', untilFile: gate, status: 'failed', error: 'first', again: { untilFile: more, status: 'failed', error: 'second' } }]);
  release(gate);
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'failed', 'the first failure');
  const at = client.messages.length;
  release(more);
  await rowsWhere(convo, at, (rows) => stateOf(rows, 'rates') === 'failed', 'the second');
  assert.ok(changes(convo, at).some((m) => stateOf(m.helpers, 'rates') === 'running'), 'it ran again in between');
  release(lead);
  await turnDone(convo, since);
  await linesAre(convo, since, [codexFailed('rates', 'first'), codexFailed('rates', 'second')], 'one for each time it failed');
});

test('a Codex helper that is done, that the person stopped or that the cap stopped gets no line, beside one that failed', async () => {
  const convo = open('cxlinenone');
  const gate = hold('cxlinenone');
  const FIVE_OF = [{ nickname: 'rates', untilFile: gate, status: 'failed', error: 'gave up' }, { nickname: 'pipeline', holdForInterrupt: true }, ...['deck', 'hooks', 'calendar'].map((nickname) => ({ nickname, untilFile: gate }))];
  const lead = hold('cxlinenone-lead');
  h.clearInvocations();
  h.writeCodexScenario([{ match: { promptIncludes: 'LINENONE-ONE' }, text: 'Fern is done.', untilFile: lead, helpers: [...FIVE_OF, { nickname: 'inbox', holdForInterrupt: true }] }]);
  const since = say(convo, 'LINENONE-ONE please');
  await rowsWhere(convo, since, (rows) => rows.some((r) => r.agent === 'inbox' && r.capped), 'the inbox, stopped by the cap');
  const row = listedLast(convo, since, 'pipeline');
  stopRow(convo, row.toolUseId);
  await rowsWhere(convo, since, (rows) => rows.some((r) => r.agent === 'pipeline' && r.stoppedBy === 'person'), 'the pipeline, stopped by the person');
  release(gate);
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'failed' && ['deck', 'hooks', 'calendar'].every((n) => stateOf(rows, n) === 'completed'), 'the rest ended');
  release(lead);
  await turnDone(convo, since);
  await linesAre(convo, since, [codexFailed('rates', 'gave up')], 'one line, for the one that failed');
});

// FERN'S TURN ENDS WITH HELPERS RUNNING, however it ends: each is interrupted
// and ends with it, so none is left counted.
const rowsOf = (convo, since, names) => { const all = changes(convo, since); return names.map((n) => { const r = all.length ? rowNamed(all[all.length - 1], n) : undefined; return r && [r.state, r.stoppedBy]; }); };
const recordsIn = (convo) => (h.internal.loadTranscript(convo) || []).filter((t) => t.type === 'helpers');
const ENDINGS = [
  ['', {}, async ({ lead }) => release(lead)],
  [': interrupted', {}, async ({ server }) => { await server.interruptTurn(fernThread()); }],
  [': failed', { error: { message: 'the turn failed', codexErrorInfo: 'other' } }, async ({ lead }) => release(lead)],
];
for (const [how, rule, finish] of ENDINGS) {
  test(`turn end ends running helpers${how}`, async () => {
    const convo = open('cxturnend');
    const gate = hold(`cxturnend${how.length}`);
    const tag = `TURNEND-${how.length}`;
    const { since, lead, ids, server } = await fernHolds(convo, tag, ['rates', 'deck'].map((nickname) => ({ nickname, untilFile: gate })), { rule });
    await finish({ lead, server });
    await turnDone(convo, since);
    assert.deepStrictEqual(rowsOf(convo, since, ['rates', 'deck']), [['killed', undefined], ['killed', undefined]], 'each reads as stopped before finishing');
    assert.strictEqual(helpers().runningCount(convo), 0);
    assert.ok(await h.waitUntil(() => Object.values(ids).every((id) => interrupts(id).length === 1), { timeout: 15000 }), 'each thread was interrupted');
    assert.ok(await h.waitUntil(() => recordsIn(convo).length === 1, { timeout: 5000 }), 'the batch is stored');
    assert.deepStrictEqual(recordsIn(convo)[0].rows.map((r) => [r.agent, r.state, r.stoppedBy]).sort(), [['deck', 'killed', undefined], ['rates', 'killed', undefined]]);
    release(gate);
    await h.delay(200);
    assert.deepStrictEqual([steers(), notices(convo, since)], [[], []], 'no one is told anything was stopped');
    assert.deepStrictEqual(rowsOf(convo, since, ['rates', 'deck']), [['killed', undefined], ['killed', undefined]], 'and nothing changes after');
  });
}

// The one line for helpers that ended with Fern's turn, named in the rows'
// order, with how it ended.
const fernEnded = (names, how) => `${names} stopped before finishing, because Fern's ${how}. Anything ${names.includes(' and ') ? 'they' : names} changed before stopping is still in your workspace.`;
for (const [how, rule, finish, because] of [
  ['completed', {}, async ({ lead }) => release(lead), 'turn ended'],
  ['interrupted', {}, async ({ server }) => { await server.interruptTurn(fernThread()); }, 'session ended (stopped by the system)'],
  ['failed', { error: { message: 'the turn failed', codexErrorInfo: 'other' } }, async ({ lead }) => release(lead), 'session ended (Codex reported an error)'],
]) {
  test(`a Codex lead's turn that ends ${how} names the helpers it ended, in one line after the batch's record`, async () => {
    const convo = open('cxendline');
    const gate = hold(`cxendline-${how}`);
    const { since, lead, server } = await fernHolds(convo, `ENDLINE-${how}`, ['rates', 'deck', 'pipeline'].map((nickname) => ({ nickname, untilFile: gate, ...(nickname === 'pipeline' ? { holdForInterrupt: true } : {}) })), { rule });
    stopRow(convo, rowNamed(changes(convo, since).pop(), 'pipeline').toolUseId);
    await rowsWhere(convo, since, (rows) => rows.some((r) => r.agent === 'pipeline' && r.stoppedBy === 'person'), 'the pipeline, stopped by the person and never named');
    await finish({ lead, server });
    await turnDone(convo, since);
    await linesAre(convo, since, [fernEnded('rates and deck', because)], 'one line');
    assert.deepStrictEqual(Object.keys(sentLines(convo, since)[0]).sort(), ['_conversationId', 'content', 'subtype', 'type'], 'with no process id');
    assert.deepStrictEqual(storedOrder(convo).slice(1), [...(how === 'completed' ? ['agent:Fern is done.'] : storedOrder(convo).slice(1).filter((t) => t.startsWith('agent:'))), 'record', `delegation:${fernEnded('rates and deck', because)}`]);
  });
}

// The same where a handoff brought Fern in: Ash hands her the task, so her
// turn is a delegate's, whose end a handler of its own reads. One that fails
// has a line of its own too, as any delegate's does.
for (const [how, rule, because] of [
  ['completed', {}, 'turn ended'],
  ['failed', { error: { message: 'the turn failed', codexErrorInfo: 'other' } }, 'session ended (Codex reported an error)'],
]) {
  test(`a Codex lead brought in by a handoff whose turn ends ${how} names the helpers it ended, in one line after the batch's record`, async () => {
    const convo = open('cxhandline');
    const gate = hold(`cxhandline-${how}`);
    const tag = `HANDLINE-${how}`;
    const { since, lead } = await fernHolds(convo, tag, ['rates', 'deck'].map((nickname) => ({ nickname, untilFile: gate })), {
      rule,
      begin: async () => {
        h.writeScenario([{ match: { agent: 'ash', promptIncludes: 'hand this on' }, turn: [{ text: 'Handing this to Fern.' }] }]);
        await turnDone(convo, sayAs('ash', convo, 'hand this on'));
        const at = client.messages.length;
        client.send({ type: 'delegate', conversationId: convo, targetAgent: 'fern', context: `${tag} brief` });
        return at;
      },
    });
    const entry = h.internal.chatProcesses.get(convo);
    assert.deepStrictEqual([entry.agentId, entry.delegation.originalAgentId], ['fern', 'ash'], 'a handoff brought her in');
    release(lead);
    await turnDone(convo, since);
    assert.ok(await h.waitUntil(() => recordsIn(convo).length === 1, { timeout: 5000 }), 'the batch is kept as her turn ends');
    await handled();
    const line = fernEnded('rates and deck', because);
    const titles = [...(how === 'failed' ? ['Fern stopped before finishing'] : []), line];
    assert.deepStrictEqual(sentLines(convo, since).map((m) => m.content.split('\n')[0]), titles, 'one line names them');
    assert.deepStrictEqual(storedLines(convo).map((text) => text.split('\n')[0]), titles, 'each is stored as it was sent');
    assert.deepStrictEqual(sentLines(convo, since).pop(), { type: 'system', subtype: 'delegate_stopped', _conversationId: convo, content: line }, 'with no process id');
    assert.deepStrictEqual(storedOrder(convo).slice(-3), [how === 'completed' ? 'agent:Fern is done.' : 'delegation:Fern stopped before finishing', 'record', `delegation:${line}`]);
    const page = client.messages.slice(since).filter((m) => m._conversationId === convo && ((m.type === 'result' && m._agent === 'fern') || m.content === line)).map((m) => m.type);
    assert.deepStrictEqual(page, how === 'completed' ? ['result', 'system'] : ['system'], 'the page sees it after her reply');
  });
}

test('the turn end line once', async () => {
  const convo = open('cxendonce');
  const gate = hold('cxendonce');
  const { since, lead, server } = await fernHolds(convo, 'ENDONCE-ONE', [{ nickname: 'rates', untilFile: gate }]);
  const thread = fernThread();
  const turnId = h.internal.chatProcesses.get(convo).subscription.turnId;
  release(lead);
  await turnDone(convo, since);
  await linesAre(convo, since, [fernEnded('rates', 'turn ended')], 'one line');
  server._onNotification('turn/completed', { threadId: thread, turn: { id: turnId, status: 'completed' } });
  server._onNotification('turn/completed', { threadId: thread, turn: { id: turnId, status: 'failed', error: { message: 'late' } } });
  release(gate);
  await h.delay(200);
  await linesAre(convo, since, [fernEnded('rates', 'turn ended')], 'and nothing more at a second end');
});

test('app-server close names them once', async () => {
  const convo = open('cxcloseline');
  const gate = hold('cxcloseline');
  h.writeCodexScenario([{
    match: { promptIncludes: 'CLOSELINE-ONE' }, deltas: ['about to go'], crashMidTurn: true,
    helpers: [{ nickname: 'rates', untilFile: gate }, { nickname: 'deck', untilFile: gate }],
  }]);
  const since = say(convo, 'CLOSELINE-ONE please');
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'failed' && stateOf(rows, 'deck') === 'failed', 'both rows ended with the process');
  await turnDone(convo, since);
  await linesAre(convo, since, [fernEnded('rates and deck', 'session ended (Codex reported an error)')], 'one line and none of their own');
});

test('a Codex lead that Stop all ends gets no line, beside a helper that failed first', async () => {
  const convo = open('cxstopallline');
  const gate = hold('cxstopallline');
  const never = hold('cxstopallline-never');
  const { since } = await fernHolds(convo, 'STOPALLLINE-ONE', [{ nickname: 'rates', untilFile: gate, status: 'failed', error: 'gave up' }, { nickname: 'deck', untilFile: never }]);
  release(gate);
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'failed', 'rates failed');
  client.send({ type: 'cancel', conversationId: convo, all: true });
  await rowsWhere(convo, since, (rows) => rows.some((r) => r.agent === 'deck' && r.stoppedBy === 'person'), 'deck is the person\'s');
  await turnDone(convo, since);
  await linesAre(convo, since, [codexFailed('rates', 'gave up')], 'the failure\'s line alone');
});

test('a helper given more work after Fern\'s turn ended it is said on its own when it fails', async () => {
  const convo = open('cxendagain');
  const more = hold('cxendagain-more');
  const gate = hold('cxendagain');
  const nextLead = hold('cxendagain-lead');
  const { since, lead } = await fernHolds(convo, 'ENDAGAIN-ONE', [{ nickname: 'rates', holdForInterrupt: true, again: { untilFile: more, status: 'failed', error: 'gave up' } }, { nickname: 'deck', untilFile: gate }],
    { more: [{ match: { promptIncludes: 'ENDAGAIN-TWO' }, text: 'Fern again.', untilFile: nextLead }] });
  release(lead);
  await turnDone(convo, since);
  const first = fernEnded('rates and deck', 'turn ended');
  await linesAre(convo, since, [first], 'both ended with her turn');
  const at = client.messages.length;
  client.send({ type: 'chat', conversationId: convo, agent: 'fern', content: 'ENDAGAIN-TWO please', sessionId: fernThread() });
  assert.ok(await h.waitUntil(() => (h.internal.chatProcesses.get(convo) || {})._turnThreadId === fernThread() && appServer('turn/start').length === 2, { timeout: 15000 }), 'her next turn runs');
  release(more);
  await rowsWhere(convo, at, (rows) => stateOf(rows, 'rates') === 'failed', 'rates ran again and failed');
  release(nextLead);
  await turnDone(convo, at);
  await linesAre(convo, since, [first, codexFailed('rates', 'gave up')], 'and its own line follows');
});

// TWO HELPERS THAT CHANGED THE SAME FILE, by the paths of their file changes.
test('two Codex helpers that changed the same file are named once, after Fern\'s reply and the batch\'s record', async () => {
  const convo = open('cxoverlap');
  const gate = hold('cxoverlap');
  const { since, lead } = await fernHolds(convo, 'OVERLAP-ONE', [
    { nickname: 'rates', untilFile: gate, items: [{ type: 'fileChange', paths: [path.join(h.workspaceDir, 'docs', 'Rates.md'), 'Deck.md'] }] },
    { nickname: 'deck', untilFile: gate, items: [{ type: 'fileChange', paths: ['docs/Rates.md'] }, { type: 'fileChange', paths: ['Other.md'] }] },
  ]);
  release(gate);
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'completed' && stateOf(rows, 'deck') === 'completed', 'both finished');
  await handled();
  assert.deepStrictEqual(sentLines(convo, since), [], 'nothing yet: Fern\'s turn is open');
  release(lead);
  await turnDone(convo, since);
  const want = "rates and deck both edited docs/Rates.md, so one may have overwritten the other's changes. Edits made by shell commands aren't checked.";
  await linesAre(convo, since, [want], 'one line');
  assert.deepStrictEqual(sentLines(convo, since)[0], { type: 'system', subtype: 'room_overlap', _conversationId: convo, content: want });
  assert.deepStrictEqual(storedOrder(convo).slice(1), ['agent:Fern is done.', 'record', `overlap:${want}`]);
});

test('a Codex batch Stop all ended has no overlap line, beside a helper that failed first', async () => {
  const convo = open('cxoverlapall');
  const gate = hold('cxoverlapall');
  const never = hold('cxoverlapall-never');
  const items = [{ type: 'fileChange', paths: ['Deck.md'] }];
  const { since } = await fernHolds(convo, 'OVERLAPALL-ONE', [{ nickname: 'rates', untilFile: gate, items, status: 'failed', error: 'gave up' }, { nickname: 'deck', items: [...items, { type: 'commandExecution', command: 'sleep' }], untilFile: gate, holdForInterrupt: true }, { nickname: 'pipeline', untilFile: never }]);
  release(gate);
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'failed' && (rows.find((r) => r.agent === 'deck').step || {}).type === 'commandExecution', 'both changed the file');
  client.send({ type: 'cancel', conversationId: convo, all: true });
  await rowsWhere(convo, since, (rows) => ['deck', 'pipeline'].every((n) => rows.some((r) => r.agent === n && r.stoppedBy === 'person')), 'the rest are the person\'s');
  await turnDone(convo, since);
  await linesAre(convo, since, [codexFailed('rates', 'gave up')], 'the failure\'s line alone');
  assert.ok(storedOrder(convo).includes('record'), 'the batch ended');
});

// By design this passes before Fern's turn ended her helpers. "turn end ends
// running helpers" shares its setup and fails there.
test('turn end with no helpers', async () => {
  const convo = open('cxturnendnone');
  const gate = hold('cxturnendnone');
  const { since, lead, ids } = await fernHolds(convo, 'ENDNONE-ONE', [{ nickname: 'rates', untilFile: gate }]);
  release(gate);
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'completed', 'the rates row, completed');
  const at = client.messages.length;
  release(lead);
  await turnDone(convo, since);
  assert.deepStrictEqual([changes(convo, at), interrupts(ids.rates)], [[], []], 'nothing is sent and nothing interrupted');
  assert.strictEqual(listedLast(convo, since, 'rates').state, 'completed');
});

test('a silent thread is swept', async () => {
  const convo = open('cxsilent');
  const lead = hold('cxsilent-lead');
  h.clearInvocations();
  h.writeCodexScenario([{ match: { promptIncludes: 'SILENT-ONE' }, text: 'Fern is done.', untilFile: lead, helpers: [{ nickname: 'rates', silent: true }] }]);
  const since = say(convo, 'SILENT-ONE please');
  await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'running', 'the rates row, running');
  assert.strictEqual(helpers().runningCount(convo), 1);
  release(lead);
  await turnDone(convo, since);
  assert.deepStrictEqual(rowsOf(convo, since, ['rates']), [['killed', undefined]]);
  assert.strictEqual(helpers().runningCount(convo), 0, 'it has left the count');
});

test('a helper whose turn starts after Fern\'s has ended is interrupted and never shown running again', async () => {
  const convo = open('cxlatestart');
  h.clearInvocations();
  h.writeCodexScenario([{ match: { promptIncludes: 'LATESTART-ONE' }, text: 'Fern is done.', helpers: [{ nickname: 'rates', afterLead: true, holdForInterrupt: true }] }]);
  const since = say(convo, 'LATESTART-ONE please');
  await turnDone(convo, since);
  const row = listedLast(convo, since, 'rates');
  assert.strictEqual(row.state, 'killed');
  const at = client.messages.length;
  assert.ok(await h.waitUntil(() => interrupts(row.toolUseId).length === 1, { timeout: 15000 }), 'its turn was interrupted');
  await h.delay(200);
  assert.deepStrictEqual(changes(convo, at), [], 'and the page is sent nothing');
  assert.strictEqual(helpers().runningCount(convo), 0);
});

test('a sweep whose interrupt errors', async () => {
  const convo = open('cxsweeperr');
  const gate = hold('cxsweeperr');
  const { since, lead, ids } = await fernHolds(convo, 'SWEEPERR-ONE', [{ nickname: 'rates', untilFile: gate, interruptFails: true }, { nickname: 'deck', untilFile: gate }]);
  release(lead);
  await turnDone(convo, since);
  assert.deepStrictEqual(rowsOf(convo, since, ['rates', 'deck']), [['killed', undefined], ['killed', undefined]], 'both rows end');
  assert.strictEqual(helpers().runningCount(convo), 0, 'and both leave the count');
  assert.ok(await h.waitUntil(() => interrupts(ids.rates).length === 1, { timeout: 15000 }), 'the interrupt was tried');
  release(gate);
  await h.delay(300);
  assert.deepStrictEqual(rowsOf(convo, since, ['rates', 'deck']), [['killed', undefined], ['killed', undefined]], 'its own end changes nothing');
});

test('the sweep runs once', async () => {
  const convo = open('cxsweeponce');
  const gate = hold('cxsweeponce');
  const { since, lead, ids, server } = await fernHolds(convo, 'ONCE-ONE', [{ nickname: 'rates', untilFile: gate }]);
  const thread = fernThread();
  const turnId = h.internal.chatProcesses.get(convo).subscription.turnId;
  release(lead);
  await turnDone(convo, since);
  assert.ok(await h.waitUntil(() => interrupts(ids.rates).length === 1, { timeout: 15000 }), 'rates was interrupted');
  const at = client.messages.length;
  server._onNotification('turn/completed', { threadId: thread, turn: { id: turnId, status: 'completed' } });
  server._onNotification('turn/completed', { threadId: thread, turn: { id: turnId, status: 'interrupted' } });
  await handled();
  assert.deepStrictEqual(changes(convo, at), [], 'a second end for the turn changes nothing');
  assert.strictEqual(interrupts(ids.rates).length, 1, 'and interrupts nothing');
  assert.strictEqual(recordsIn(convo).length, 1, 'the batch is kept once');
});

test('a new request after the sweep', async () => {
  const convo = open('cxsweepnext');
  const gate = hold('cxsweepnext');
  const more = hold('cxsweepnext-more');
  const nextLead = hold('cxsweepnext-lead');
  const { since, lead, ids, server } = await fernHolds(convo, 'SWEEPNEXT-ONE', [{ nickname: 'rates', holdForInterrupt: true, again: { untilFile: more, holdForInterrupt: true } }, { nickname: 'deck', untilFile: gate }],
    { more: [{ match: { promptIncludes: 'SWEEPNEXT-TWO' }, text: 'Fern again.', untilFile: nextLead, helpers: [{ nickname: 'hooks', untilFile: gate }] }] });
  stopRow(convo, ids.rates);
  await rowsWhere(convo, since, (rows) => rows.some((r) => r.agent === 'rates' && r.stoppedBy === 'person'), 'the rates row, stopped');
  release(lead);
  await turnDone(convo, since);
  assert.deepStrictEqual(rowsOf(convo, since, ['rates', 'deck']), [['killed', 'person'], ['killed', undefined]], 'the turn\'s end left one the person\'s');
  // Fern's next turn, on the same thread.
  const at = client.messages.length;
  client.send({ type: 'chat', conversationId: convo, agent: 'fern', content: 'SWEEPNEXT-TWO please', sessionId: fernThread() });
  await rowsWhere(convo, at, (rows) => stateOf(rows, 'hooks') === 'running', 'the new helper, running');
  assert.strictEqual(helpers().runningCount(convo), 1, 'the only one counted');
  assert.strictEqual(appServer('turn/start').at(-1).params.threadId, fernThread(), 'on the same thread');
  const before = interrupts(ids.rates).length;
  release(more);
  await rowsWhere(convo, at, (rows) => stateOf(rows, 'rates') === 'running', 'a helper stopped in the last request may be given work in this one');
  assert.strictEqual(helpers().runningCount(convo), 2);
  assert.strictEqual(interrupts(ids.rates).length, before, 'and is not interrupted');
  assert.ok(server._helperThreads.get(ids.rates), 'by its own record');
  release(nextLead);
  await turnDone(convo, at);
  assert.strictEqual(helpers().runningCount(convo), 0, 'and ends with it');
});

test('when the app-server goes, every running helper row fails and the count is zero', async () => {
  const convo = open('cxcrash');
  const gate = hold('crash');
  h.writeCodexScenario([{
    match: { promptIncludes: 'CRASH-ONE' }, deltas: ['about to go'], crashMidTurn: true,
    helpers: [{ nickname: 'rates', untilFile: gate }, { nickname: 'deck', untilFile: gate }],
  }]);
  const since = say(convo, 'CRASH-ONE please');
  await client.waitForEvent('system', 'codex_error', convo, { since, timeout: 20000 });
  const { msg } = await rowsWhere(convo, since, (rows) => stateOf(rows, 'rates') === 'failed' && stateOf(rows, 'deck') === 'failed', 'both rows, failed');
  assert.strictEqual(msg.helpers.filter((r) => r.state === 'running').length, 0);
  assert.strictEqual(helpers().runningCount(convo), 0);
  await turnDone(convo, since);
});
