'use strict';
// A MESSAGE WRITTEN SLOWLY: EVERY CALL IN IT STARTS, WHENEVER ITS HOOK ASKED.
//
// Claude Code runs an Agent call's hook as soon as that call's own block is
// written, while the message's later calls are still being written, which can
// take far longer than a request waits to be matched. These put a message's
// calls to Rundock's real hook as Claude Code does, through the stub's
// "asWritten" (test/helpers/stub-claude/claude), and make each gap themselves:
// the stub holds a block back until the test writes a file.
//
// Every request is read as it reaches the function the hook's route calls, so
// a test knows which have come and which have been answered. MATCH_WAIT_MS is
// patched to less than the gap each test makes.
//
// The team: Wren leads; Ash and Rowan (agent name example-research-lead)
// report to Wren.
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/harness.js');
const { agentFile } = require('../helpers/workspace.js');
const { ask } = require('../helpers/permission-route.js');
const fx = require('../fixtures/stream-json.js');
const { declaredScenario } = require('../helpers/declared-lead.js');
const { readConversations } = require('../../lib/store/persistence.js');
const helpers = require('../../lib/delegation/helpers.js');

const UNMATCHED = { allow: false, notice: "This call couldn't be matched to the lead's message, so it didn't start. Do this part yourself." };
const SHIPPED = { match: helpers.MATCH_WAIT_MS, message: helpers.MESSAGE_WAIT_MS };
const MATCH = 400;
const GAP = MATCH * 3;

let client;
const answerAgentRequest = helpers.answerAgentRequest;
// Every request put to the server for an Agent call, in the order they came,
// with its answer once it has one.
let requests = [];
// Held back until the server has read what a test wants read first.
let hold = null;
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
  helpers.answerAgentRequest = async (args) => {
    const request = { id: args.data.tool_use_id, askedBy: args.askedBy, answer: undefined };
    if (hold) await hold(request.id, args.convoId);
    requests.push(request);
    const since = Date.now();
    const answer = await answerAgentRequest(args);
    Object.assign(request, { answer, took: Date.now() - since });
    return answer;
  };
  require('../../lib/workspace/scaffold.js').scaffoldWorkspace(h.workspaceDir);
  client = await h.connect();
});
const opened = new Set();
beforeEach(() => {
  requests = [];
  hold = blockRead;
  helpers.MATCH_WAIT_MS = MATCH;
});
afterEach(() => {
  helpers.MATCH_WAIT_MS = SHIPPED.match;
  helpers.MESSAGE_WAIT_MS = SHIPPED.message;
  for (const convo of opened) h.reapConvo(convo);
  opened.clear();
});
after(async () => {
  helpers.HELPERS_ENABLED = false;
  helpers.answerAgentRequest = answerAgentRequest;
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
function agentCall(type, more = {}) {
  const n = ++seq;
  return { id: `toolu_match_${String(type).replace(/[^a-z]/gi, '')}_${n}`, input: { subagent_type: type, description: `${type} part`, prompt: `Brief for ${type}.`, ...more } };
}
const say = (convo, words) => {
  const since = client.messages.length;
  client.send({ type: 'chat', conversationId: convo, agent: 'wren', content: words });
  return since;
};
const file = (name) => path.join(h.workspaceDir, `match-${name}`);
const release = (name) => fs.writeFileSync(file(name), '');
async function until(check, label) {
  assert.ok(await h.waitUntil(check, { timeout: 20000 }), typeof label === 'function' ? label() : label);
}
const of = (convo, since, want) => client.messages.slice(since).filter((m) => m._conversationId === convo && want(m));
const events = (convo, type) => of(convo, 0, (m) => m.type === 'stream_event' && m.event.type === type);
const startRead = (convo, id) => events(convo, 'content_block_start').some((m) => m.event.content_block && m.event.content_block.id === id);
const endRead = (convo, n = 1) => events(convo, 'message_stop').length >= n;
// A request is put to the server once it has read that call's block, so a
// short match wait never races the two pipes.
async function blockRead(id, convo) { await h.waitUntil(() => startRead(convo, id), { timeout: 10000 }); }
const came = (c) => requests.some((r) => r.id === c.id);
const answerTo = (c) => { const r = requests.find((x) => x.id === c.id); return r && r.answer; };
const answered = () => requests.filter((r) => r.answer !== undefined);
const cards = (convo) => of(convo, 0, (m) => m.type === 'control_request' && m.request && m.request.tool_name === 'Agent');
async function allowCard(convo) {
  await until(() => cards(convo).length > 0, 'a card was raised');
  client.send({ type: 'permission_response', requestId: cards(convo)[0].request_id, conversationId: convo, allow: true, card: true });
}
const rowsOf = (convo) => helpers.helperRows(convo);
const stateIn = (convo, c) => (rowsOf(convo).find((r) => r.toolUseId === c.id) || {}).state;
const invocations = (agent, convo) => h.readInvocations().filter((i) => i.agent === agent && i.env.RUNDOCK_CONVO_ID === convo);
const started = (convo, c) => of(convo, 0, (m) => m.type === 'system' && m.subtype === 'task_started' && m.tool_use_id === c.id).length > 0;
const askAgent = (convo, agent, c) => ask({ tool_name: 'Agent', tool_input: c.input, tool_use_id: c.id }, { headers: h.hookHeaders(convo, agent) });

// Wren's message with these calls, each block held back until the request for
// the one before it has come, and the message's end held after the last. Every
// allowed helper runs until its own file exists.
function slowly(convo, words, calls, extra = {}) {
  const turn = [{ text: 'Starting these.' }];
  calls.forEach((c, i) => turn.push({ agentTool: c.input, id: c.id }, { holdUntil: file(`${convo}-${i}`) }));
  return {
    match: { agent: 'wren', promptIncludes: words }, helpers: true, asWritten: true, running: true,
    finishOn: Object.fromEntries(calls.map((c) => [c.id, file(`finish-${c.id}`)])), turn, ...extra,
  };
}
const finish = (c) => release(`finish-${c.id}`);
// The message is written to its last call. Each next block is written once the
// request before it has come and, for the first, the gap has passed.
async function writtenToItsEnd(convo, calls) {
  for (let i = 0; i < calls.length; i++) {
    await until(() => came(calls[i]), `the request for call ${i + 1} came`);
    if (i + 1 === calls.length) return;
    if (i === 0) await h.delay(GAP);
    assert.ok(!startRead(convo, calls[i + 1].id), 'the next call is not written yet');
    release(`${convo}-${i}`);
  }
}
// Past the match wait since the last request came, nothing has been answered
// and no card raised; the message then ends.
async function thenEnds(convo, calls) {
  await h.delay(GAP);
  assert.deepStrictEqual(answered(), [], 'no call is answered before the message ends');
  assert.ok(!endRead(convo), 'and it has not ended');
  assert.deepStrictEqual([cards(convo).length, rowsOf(convo).length], [0, 0], 'so no card and no row');
  release(`${convo}-${calls.length - 1}`);
}

// ---------------------------------------------------------------------------
// A call in an open message waits for its end
// ---------------------------------------------------------------------------

test('two calls, the second written after the first one\'s request', async () => {
  const convo = open('match-two');
  const calls = [agentCall('ash'), agentCall('example-research-lead')];
  h.writeScenario([slowly(convo, 'two, slowly', calls)]);
  say(convo, 'two, slowly');
  await writtenToItsEnd(convo, calls);
  await thenEnds(convo, calls);
  await allowCard(convo);
  await until(() => calls.every(answerTo), 'both were answered');
  assert.deepStrictEqual(calls.map(answerTo), [{ allow: true, card: true }, { allow: true, card: true }]);
  assert.deepStrictEqual(cards(convo).map((m) => m.request.helpers.map((x) => x.agent)), [['ash', 'example-research-lead']], 'one card, in message order');
  await until(() => calls.every((c) => started(convo, c)), 'both started');
  assert.deepStrictEqual(calls.map((c) => stateIn(convo, c)), ['running', 'running']);
  const wren = invocations('wren', convo);
  assert.ok(wren.length === 1 && h.pidAlive(wren[0].pid), 'beside the lead');
  // What the hook told the runtime, through the hook itself.
  const said = h.readHookAnswers().filter((a) => calls.some((c) => c.id === a.toolUseId)).map((a) => a.answer.hookSpecificOutput.permissionDecision);
  assert.deepStrictEqual(said, ['allow', 'allow']);
});

test('six calls, each request coming as its own block ends: one card, five start and the sixth starts as a slot frees', async () => {
  const convo = open('match-six');
  const calls = [agentCall('ash'), agentCall('Explore'), agentCall('example-research-lead'), agentCall('Plan'), agentCall('Explore'), agentCall('general-purpose')];
  h.writeScenario([slowly(convo, 'six, slowly', calls)]);
  say(convo, 'six, slowly');
  await writtenToItsEnd(convo, calls);
  assert.deepStrictEqual(requests.map((r) => r.id), calls.map((c) => c.id), 'each came as its own block ended');
  await thenEnds(convo, calls);
  await allowCard(convo);
  await until(() => answered().length === 5, () => `five were answered: ${JSON.stringify(requests)}`);
  assert.deepStrictEqual(cards(convo).map((m) => [m.request.helpers.map((x) => x.agent), m.request.helper_others]), [[['ash', 'example-research-lead'], 4]], 'one card');
  assert.deepStrictEqual(calls.map((c) => stateIn(convo, c)), [...Array(5).fill('running'), 'waiting'], 'the last to come waits at the cap');
  await until(() => calls.slice(0, 5).every((c) => started(convo, c)), 'the five started');
  finish(calls[1]);
  await until(() => answerTo(calls[5]), 'the sixth was answered');
  await until(() => started(convo, calls[5]), 'and started');
  assert.deepStrictEqual(calls.map(answerTo), Array(6).fill({ allow: true, card: true }), 'every call of the batch started');
});

test('a lone teammate call without background, followed by a wait before its message ends, is still a handoff, its request held until the lead has ended', async () => {
  const convo = open('match-handoff');
  const lone = agentCall('ash', { prompt: 'handoff after a wait' });
  h.writeScenario([
    slowly(convo, 'over to ash, slowly', [lone]),
    { match: { agent: 'ash', promptIncludes: 'handoff after a wait' }, turn: [{ text: 'Taking it from here.' }] },
  ]);
  say(convo, 'over to ash, slowly');
  await writtenToItsEnd(convo, [lone]);
  await thenEnds(convo, [lone]);
  await until(() => answerTo(lone), 'the request was answered');
  assert.deepStrictEqual(answerTo(lone), { allow: false }, 'the handoff\'s own call never starts');
  const wren = invocations('wren', convo);
  assert.ok(wren.length === 1 && !h.pidAlive(wren[0].pid), 'answered once the lead had ended');
  await until(() => invocations('ash', convo).length === 1, 'Ash took over');
  assert.deepStrictEqual([cards(convo).length, rowsOf(convo).length, helpers.stateOf(convo).latest.kind], [0, 0, 'handoff']);
});

test('a request that comes before its block\'s start is read waits for its message to end', async () => {
  const convo = open('match-early');
  const early = agentCall('ash');
  const later = agentCall('Explore');
  // The early request is put to the route here, so the stub writes that call's
  // block as raw lines and asks for nothing.
  hold = async (id) => { if (id !== early.id) await blockRead(id, convo); };
  helpers.MATCH_WAIT_MS = 4000;
  const rule = slowly(convo, 'the block comes later', [later]);
  rule.turn.splice(1, 0, { holdUntil: file(`${convo}-block`) }, ...fx.toolUseFlow('Agent', early.input, 8, early.id).map((raw) => ({ raw })));
  h.writeScenario([rule]);
  say(convo, 'the block comes later');
  await until(() => events(convo, 'message_start').length === 1, 'the message has begun');
  const asked = askAgent(convo, 'wren', early);
  await until(() => came(early), 'the request came');
  assert.ok(!startRead(convo, early.id), 'before its block');
  release(`${convo}-block`);
  await until(() => came(later), 'the block was written, and the next one');
  await h.delay(helpers.MATCH_WAIT_MS);
  await thenEnds(convo, [later]);
  await allowCard(convo);
  assert.deepStrictEqual((await asked.reply).body, { allow: true, card: true });
  await until(() => answerTo(later), 'the other was answered');
  assert.deepStrictEqual(answerTo(later), { allow: true, card: true });
  assert.deepStrictEqual([cards(convo).length, stateIn(convo, early), stateIn(convo, later)], [1, 'running', 'running'], 'one card, and both start');
});

test('a teammate call and a built-in call written slowly: one card names the teammate, and both start', async () => {
  const convo = open('match-mixed');
  const calls = [agentCall('Explore'), agentCall('ash')];
  h.writeScenario([slowly(convo, 'a mix, slowly', calls)]);
  say(convo, 'a mix, slowly');
  await writtenToItsEnd(convo, calls);
  await thenEnds(convo, calls);
  await allowCard(convo);
  await until(() => calls.every(answerTo), 'both were answered');
  assert.deepStrictEqual(calls.map(answerTo), [{ allow: true, card: true }, { allow: true, card: true }]);
  assert.deepStrictEqual(cards(convo).map((m) => [m.request.helpers.map((x) => x.agent), m.request.helper_others]), [[['ash'], 1]]);
  await until(() => calls.every((c) => started(convo, c)), 'both started');
});

// ---------------------------------------------------------------------------
// The person stops everyone, the message never ends, the same call twice
// ---------------------------------------------------------------------------

test('Stop all while a call waits for its message', async () => {
  const convo = open('match-stop-all');
  const calls = [agentCall('ash'), agentCall('Explore')];
  h.writeScenario([slowly(convo, 'stop these, slowly', calls)]);
  const since = say(convo, 'stop these, slowly');
  await writtenToItsEnd(convo, calls);
  await h.delay(GAP);
  assert.deepStrictEqual(answered(), [], 'both wait');
  const pid = invocations('wren', convo)[0].pid;
  client.send({ type: 'cancel', conversationId: convo, all: true });
  await until(() => calls.every(answerTo), 'both were answered');
  assert.deepStrictEqual(calls.map(answerTo), [UNMATCHED, UNMATCHED], 'refused');
  await until(() => of(convo, since, (m) => m.type === 'system' && m.subtype === 'done').length === 1, 'the page was unblocked');
  assert.ok(await h.waitForPidExit(pid, 8000), 'the lead was ended');
  assert.deepStrictEqual([cards(convo).length, rowsOf(convo).length, helpers.runningCount(convo)], [0, 0, 0], 'no card and no row');
  assert.deepStrictEqual(calls.map((c) => started(convo, c)), [false, false]);
});

test('a lead that ends while its calls wait for their message has each refused, with no card and no row', async () => {
  const convo = open('match-lead-ends');
  const calls = [agentCall('ash'), agentCall('Explore')];
  h.writeScenario([slowly(convo, 'the lead ends', calls)]);
  say(convo, 'the lead ends');
  await writtenToItsEnd(convo, calls);
  await h.delay(GAP);
  assert.deepStrictEqual(answered(), [], 'both wait');
  process.kill(invocations('wren', convo)[0].pid, 'SIGKILL');
  await until(() => calls.every(answerTo), 'both were answered');
  assert.deepStrictEqual(calls.map(answerTo), [UNMATCHED, UNMATCHED]);
  assert.deepStrictEqual([cards(convo).length, rowsOf(convo).length], [0, 0]);
});

test('the person\'s Stop on the reply while two calls of a batch wait and a third is being written, with one helper running: no row is left for the batch, and the request ends once that helper\'s report has been answered', async () => {
  const convo = open('match-stop-reply');
  const first = agentCall('Explore');
  const calls = [agentCall('Explore'), agentCall('ash')];
  const third = agentCall('Plan');
  const rule = slowly(convo, 'more, slowly', calls, { cutOff: true, then: [{ untilFile: file(`${convo}-wake`), turn: [{ text: 'It is back.' }] }] });
  rule.turn.splice(-1, 1, { raw: fx.toolUseStart('Agent', 9, third.id) }, { raw: fx.inputJsonDelta('{"subagent_type": "Pl', 9) }, { holdUntil: file(`${convo}-never`) });
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: 'one first' }, helpers: true, running: true, backgrounded: true, finishOn: { [first.id]: file(`finish-${first.id}`) }, turn: [{ text: 'On it.' }, { agentTool: first.input, id: first.id }] },
    rule,
  ], declaredScenario());
  const since = say(convo, 'one first');
  const results = () => of(convo, since, (m) => m.type === 'result').length;
  const dones = () => of(convo, since, (m) => m.type === 'system' && m.subtype === 'done').length;
  await until(() => results() === 1 && started(convo, first), 'one helper runs, and the lead\'s result is in');
  say(convo, 'more, slowly');
  await writtenToItsEnd(convo, calls);
  await until(() => startRead(convo, third.id), 'the third is being written');
  await h.delay(GAP);
  assert.deepStrictEqual(calls.map(answerTo), [undefined, undefined], 'two calls wait for the message');
  const pid = invocations('wren', convo)[0].pid;
  client.send({ type: 'cancel', conversationId: convo });
  await until(() => results() === 2, 'the reply\'s result is in');
  assert.deepStrictEqual(calls.map(answerTo), [UNMATCHED, UNMATCHED], 'both are refused');
  assert.deepStrictEqual([cards(convo).length, rowsOf(convo).map((r) => [r.toolUseId, r.state])], [0, [[first.id, 'running']]], 'with no card, and no row but the helper\'s');
  assert.deepStrictEqual(of(convo, since, (m) => m.type === 'system' && m.subtype === 'cancelled').map((m) => m.replyOnly), [true], 'only the reply was stopped');
  assert.ok(!endRead(convo, 2), 'the message never ended');
  assert.deepStrictEqual([dones(), invocations('wren', convo).length, h.pidAlive(pid)], [0, 1, true], 'the request is still open, in the same process');
  finish(first);
  await until(() => stateIn(convo, first) === 'completed', 'the helper finished');
  release(`${convo}-wake`);
  await until(() => dones() === 1, 'the request ended');
  assert.strictEqual(results(), 3, 'once its report was answered');
  assert.deepStrictEqual([rowsOf(convo), helpers.runningCount(convo)], [[], 0]);
  const batch = [...calls, third].map((c) => c.id);
  assert.ok(!of(convo, since, (m) => m.type === 'helpers_changed').some((m) => m.helpers.some((r) => batch.includes(r.toolUseId))), 'the page was never sent a row for the batch');
  assert.deepStrictEqual([...calls, third].map((c) => started(convo, c)), [false, false, false]);
  assert.ok(h.readHookAnswers().filter((a) => batch.includes(a.toolUseId)).every((a) => !a.answer || a.answer.hookSpecificOutput.permissionDecision === 'deny'), 'and no call of it was let in');
});

test('a call cut off while it waits on its batch\'s card: its request is refused at once, and the window\'s card is ended and raised again for the calls left', async () => {
  const convo = open('match-cut-on-card');
  const ash = agentCall('ash');
  const rowan = agentCall('example-research-lead');
  // Both requests are put to the route here, once their message is placed, so
  // the stub asks for nothing and the error comes when the test says.
  hold = null;
  h.writeScenario([{
    match: { agent: 'wren', promptIncludes: 'cut one on the card' },
    turn: [{ text: 'Starting these.' }, { agentTool: ash.input, id: ash.id }, { agentTool: rowan.input, id: rowan.id }, { raw: fx.messageStop() },
      { holdUntil: file(`${convo}-cut`) }, { raw: fx.leadToolResult(ash.id, 'The call was cut off.', true) }, { holdUntil: file(`${convo}-never`) }],
  }]);
  const since = say(convo, 'cut one on the card');
  await until(() => endRead(convo), 'the message ended');
  const asked = [ash, rowan].map((c) => askAgent(convo, 'wren', c));
  await until(() => cards(convo).length === 1 && [ash, rowan].every(came), 'both wait on one card');
  const pending = () => [...h.internal.pendingPermissionRequests.entries()].filter(([, p]) => p.conversationId === convo).map(([id]) => id);
  const [first] = cards(convo);
  assert.deepStrictEqual([first.request.helpers.map((x) => x.agent), pending()], [['ash', 'example-research-lead'], [first.request_id]]);
  release(`${convo}-cut`);
  await until(() => answerTo(ash), 'the call cut off was answered');
  assert.deepStrictEqual([answerTo(ash), answerTo(rowan)], [UNMATCHED, undefined]);
  await until(() => cards(convo).length === 2, 'the card was raised again');
  const second = cards(convo)[1];
  assert.deepStrictEqual([second.request.helpers.map((x) => x.agent), pending()], [['example-research-lead'], [second.request_id]], 'without it, and the first is open no longer');
  assert.deepStrictEqual(of(convo, since, (m) => m.type === 'permission_ended').map((m) => [m.requestId, m.reason]), [[first.request_id, 'ended']], 'the window was told');
  const at = client.messages.length;
  client.send({ type: 'permission_response', requestId: first.request_id, conversationId: convo, allow: true, card: true });
  await client.waitFor((m) => m.type === 'permission_ended' && m.requestId === first.request_id && m.reason === 'not-pending', { since: at, label: 'the late answer' });
  assert.deepStrictEqual([answerTo(rowan), rowsOf(convo).length], [undefined, 0], 'an answer to the first starts nothing');
  client.send({ type: 'permission_response', requestId: second.request_id, conversationId: convo, allow: true, card: true });
  assert.deepStrictEqual((await asked[0].reply).body, UNMATCHED);
  assert.deepStrictEqual((await asked[1].reply).body, { allow: true, card: true });
  assert.deepStrictEqual(rowsOf(convo).map((r) => [r.toolUseId, r.state]), [[rowan.id, 'running']]);
});

test('a message still open past its limit has its requests refused through the hook, and the lead is told why', async () => {
  const convo = open('match-limit');
  const calls = [agentCall('ash'), agentCall('Explore')];
  helpers.MESSAGE_WAIT_MS = GAP * 2;
  h.writeScenario([slowly(convo, 'never ends', calls)]);
  say(convo, 'never ends');
  await until(() => came(calls[0]), 'the first request came');
  release(`${convo}-0`);
  await until(() => calls.every(answerTo), 'both were answered');
  assert.deepStrictEqual(calls.map(answerTo), [UNMATCHED, UNMATCHED]);
  assert.ok(!endRead(convo), 'with the message still open');
  assert.ok(requests.every((r) => r.took >= GAP * 2 - 50), `each waited out the limit, not the match wait: ${JSON.stringify(requests)}`);
  await until(() => h.readHookAnswers().filter((a) => calls.some((c) => c.id === a.toolUseId)).length === 2, 'the hook answered');
  assert.deepStrictEqual(h.readHookAnswers().filter((a) => calls.some((c) => c.id === a.toolUseId)).map((a) => a.answer.hookSpecificOutput.permissionDecisionReason), [UNMATCHED.notice, UNMATCHED.notice]);
  release(`${convo}-1`);
  await until(() => endRead(convo), 'the message ended');
  await h.delay(GAP);
  assert.deepStrictEqual([cards(convo).length, rowsOf(convo).length], [0, 0], 'and starts nothing it was refused');
});

// ---------------------------------------------------------------------------
// Placement, whenever the requests come
// ---------------------------------------------------------------------------

// What one message came to. With `when` 'before', every request comes while
// the message is open and waits past the match wait; with 'after', each comes
// once the message has been placed. Ids differ from run to run, so a call is
// named by its place in the message. `first` sets up what comes before it, and
// `busy` says that what it set up keeps a lone teammate call from being a
// handoff. One that is handed over all the same is read as it is, not waited
// out.
async function cameTo(when, convo, words, makeCalls, { first = null, busy = false } = {}) {
  const calls = makeCalls();
  const at = (id) => calls.findIndex((c) => c.id === id);
  const handoff = !busy && calls.length === 1 && calls[0].input.subagent_type === 'ash' && !calls[0].input.run_in_background;
  const over = () => busy && invocations('ash', convo).length > 0;
  const ashRule = { match: { agent: 'ash', promptIncludes: calls[0].input.prompt }, turn: [{ text: 'Taking it from here.' }] };
  const rule = when === 'before' ? slowly(convo, words, calls) : {
    // A handoff ends the stub before it could ask, so that one is asked here.
    match: { agent: 'wren', promptIncludes: words }, ...(handoff ? {} : { helpers: true, running: true }),
    turn: [{ text: 'Starting these.' }, ...calls.map((c) => ({ agentTool: c.input, id: c.id }))],
  };
  hold = when === 'before' ? blockRead : async (id) => {
    await h.waitUntil(() => { const s = helpers.stateOf(convo); return s && s.latest && s.latest.ids.includes(id); }, { timeout: 10000 });
  };
  h.writeScenario([rule, ashRule]);
  if (first) await first();
  requests = [];
  const before = { cards: cards(convo).length, stops: events(convo, 'message_stop').length };
  say(convo, words);
  if (when === 'before') {
    await writtenToItsEnd(convo, calls);
    await h.delay(GAP);
    assert.deepStrictEqual(answered(), [], 'no call is answered before the message ends');
    assert.deepStrictEqual(
      [events(convo, 'message_stop').length, cards(convo).length, rowsOf(convo).filter((r) => at(r.toolUseId) >= 0)],
      [before.stops, before.cards, []], 'and it has not ended, with no card and no row of it',
    );
    release(`${convo}-${calls.length - 1}`);
  } else {
    if (handoff) askAgent(convo, 'wren', calls[0]);
    await until(() => calls.every(came) || over(), 'every request came');
  }
  await until(() => events(convo, 'message_stop').length > before.stops || invocations('ash', convo).length > 0, 'the message ended');
  const placed = helpers.stateOf(convo).latest;
  const teammates = placed.kind === 'helpers' && placed.calls.some((c) => c.verdict.kind === 'teammate');
  const record = () => readConversations().find((c) => c && c.id === convo);
  if (teammates) await allowCard(convo);
  await until(() => calls.every(answerTo) || over(), () => `every call was answered: ${JSON.stringify(requests)}`);
  if (handoff) await until(() => invocations('ash', convo).length === 1, 'Ash took over');
  const lead = invocations('wren', convo);
  const raised = cards(convo).slice(before.cards).map((m) => [m._agent, m.request.tool_name, m.request.input, m.request.helpers, m.request.helper_others]);
  const rows = rowsOf(convo).filter((r) => at(r.toolUseId) >= 0).sort((a, b) => at(a.toolUseId) - at(b.toolUseId))
    .map((r) => [at(r.toolUseId), r.agent, r.kind, r.task, r.state, at(r.batch), r.lead, r.firstBatch]);
  return {
    kind: placed.kind, cards: raised, answers: calls.map(answerTo), rows,
    allowed: (record() || {}).helpersAllowed, leads: lead.length, leadAlive: h.pidAlive(lead[0].pid),
    tookOver: invocations('ash', convo).length,
  };
}
const ASH = { agent: 'ash', task: 'ash part' };
const ROWAN = { agent: 'example-research-lead', task: 'example-research-lead part' };
const card = (list, others) => ['wren', 'Agent', {}, list, others];
const CARD_YES = { allow: true, card: true };
const row = (i, agent, kind) => [i, agent, kind, `${agent} part`, 'running', 0, 'wren', undefined];
const HANDOFF = { kind: 'handoff', cards: [], answers: [{ allow: false }], rows: [], allowed: undefined, leads: 1, leadAlive: false, tookOver: 1 };
const BATCH = { kind: 'helpers', leads: 1, leadAlive: true, tookOver: 0 };
const SELF = { allow: false, notice: "Wren can't be Wren's own helper. Do this part yourself." };

const PLACEMENT = [
  ['one teammate call is a handoff', () => [agentCall('ash')], HANDOFF],
  ['one teammate call in the background is a helper, under the first batch\'s card', () => [agentCall('ash', { run_in_background: true })],
    { ...BATCH, cards: [card([ASH], 0)], answers: [CARD_YES], rows: [row(0, 'ash', 'teammate')], allowed: ['wren'] }],
  ['two teammate calls are helpers, the lead\'s process kept', () => [agentCall('example-research-lead'), agentCall('ash')],
    { ...BATCH, cards: [card([ROWAN, ASH], 0)], answers: [CARD_YES, CARD_YES], rows: [row(0, 'example-research-lead', 'teammate'), row(1, 'ash', 'teammate')], allowed: ['wren'] }],
  ['one built-in call is a helper, with no card', () => [agentCall('Explore')],
    { ...BATCH, cards: [], answers: [{ allow: true }], rows: [row(0, 'Explore', 'builtin')], allowed: undefined }],
  ['two built-in calls are helpers, with no card', () => [agentCall('Explore'), agentCall('Plan')],
    { ...BATCH, cards: [], answers: [{ allow: true }, { allow: true }], rows: [row(0, 'Explore', 'builtin'), row(1, 'Plan', 'builtin')], allowed: undefined }],
  ['a built-in and a teammate call are helpers, the card naming the teammate only', () => [agentCall('Explore'), agentCall('ash')],
    { ...BATCH, cards: [card([ASH], 1)], answers: [CARD_YES, CARD_YES], rows: [row(0, 'Explore', 'builtin'), row(1, 'ash', 'teammate')], allowed: ['wren'] }],
  ['a call naming the lead is refused, and the teammate beside it is a helper', () => [agentCall('wren'), agentCall('ash')],
    { ...BATCH, cards: [card([ASH], 0)], answers: [SELF, CARD_YES], rows: [[1, 'ash', 'teammate', 'ash part', 'running', 0, 'wren', undefined]], allowed: ['wren'] }],
];
for (const [what, makeCalls, want] of PLACEMENT) {
  test(`${what}, whether its requests came after the message ended or before`, async () => {
    const late = await cameTo('after', open('place-after'), `place it after ${++seq}`, makeCalls);
    assert.deepStrictEqual(late, want, 'after the message ended');
    const early = await cameTo('before', open('place-before'), `place it before ${++seq}`, makeCalls);
    assert.deepStrictEqual(early, want, 'before it ended');
  });
}

test('one teammate call in a new request, after the last one ended, is a handoff, whether its request came after the message ended or before', async () => {
  for (const when of ['after', 'before']) {
    const convo = open(`place-again-${when}`);
    const words = `and now over to ash ${++seq}`;
    const batch = [agentCall('Explore'), agentCall('Plan')];
    const first = async () => {
      const scenario = path.join(h.workspaceDir, 'stub-scenario.json');
      const { rules } = JSON.parse(fs.readFileSync(scenario, 'utf8'));
      const later = hold;
      hold = null;
      helpers.MATCH_WAIT_MS = SHIPPED.match;
      h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'a batch first' }, helpers: true, turn: batch.map((c) => ({ agentTool: c.input, id: c.id })) }, ...rules]);
      const since = say(convo, 'a batch first');
      await client.waitForEvent('system', 'done', convo, { since, timeout: 20000 });
      assert.deepStrictEqual(batch.map(answerTo), [{ allow: true }, { allow: true }]);
      helpers.MATCH_WAIT_MS = MATCH;
      hold = later;
    };
    const got = await cameTo(when, convo, words, () => [agentCall('ash')], { first });
    assert.deepStrictEqual(got, HANDOFF, when);
  }
});

// ---------------------------------------------------------------------------
// A lone teammate call in a request that has started helpers already
// ---------------------------------------------------------------------------

// A message of Wren's before the one under test, and its result: each call is
// an Explore helper that runs until its own file exists. Its requests come
// once the whole message has been written, so they are matched as shipped.
const resultsIn = (convo, since) => of(convo, since, (m) => m.type === 'result').length;
const donesIn = (convo, since) => of(convo, since, (m) => m.type === 'system' && m.subtype === 'done').length;
async function saidFirst(convo, calls) {
  const words = `explorers first ${++seq}`;
  const { rules } = JSON.parse(fs.readFileSync(path.join(h.workspaceDir, 'stub-scenario.json'), 'utf8'));
  const later = hold;
  hold = null;
  helpers.MATCH_WAIT_MS = SHIPPED.match;
  h.writeScenario([{
    match: { agent: 'wren', promptIncludes: words }, helpers: true, running: true,
    finishOn: Object.fromEntries(calls.map((c) => [c.id, file(`finish-${c.id}`)])),
    turn: [{ text: 'On it.' }, ...calls.map((c) => ({ agentTool: c.input, id: c.id }))],
  }, ...rules]);
  const since = say(convo, words);
  await until(() => resultsIn(convo, since) === 1, () => `the first message's result is in: ${JSON.stringify(requests)}`);
  helpers.MATCH_WAIT_MS = MATCH;
  hold = later;
  return since;
}
async function oneRuns(convo) {
  const explore = agentCall('Explore');
  const since = await saidFirst(convo, [explore]);
  await until(() => started(convo, explore), 'the earlier helper started');
  assert.deepStrictEqual([rowsOf(convo).map((r) => [r.toolUseId, r.state]), donesIn(convo, since)], [[[explore.id, 'running']], 0], 'it runs, in the open request');
}
// Six calls with every slot taken by the first five to come: the sixth is held
// and then refused. The five finish after the message's result, so nothing
// runs, and no result since has ended the request.
async function refusedAtTheCap(convo) {
  const six = Array.from({ length: 6 }, () => agentCall('Explore'));
  const shipped = helpers.HELPER_HOLD_MS;
  helpers.HELPER_HOLD_MS = 300;
  let since;
  try { since = await saidFirst(convo, six); } finally { helpers.HELPER_HOLD_MS = shipped; }
  await until(() => of(convo, since, (m) => m.type === 'helpers_changed' && m.helpers.length === 6 && m.helpers[5].state === 'waiting').length > 0, 'the sixth row came, held');
  const refused = six.filter((c) => !answerTo(c).allow);
  assert.deepStrictEqual(refused.map(answerTo), [{ allow: false, notice: 'At most five helpers run at once. Wait for these to report back, then start the rest.' }], 'one was refused at the cap');
  const five = six.filter((c) => !refused.includes(c));
  await until(() => five.every((c) => started(convo, c)), 'the five started');
  five.forEach(finish);
  await until(() => helpers.runningCount(convo) === 0, 'and finished');
  assert.deepStrictEqual([resultsIn(convo, since), donesIn(convo, since)], [1, 0], 'the request is still open');
}
// The earlier helpers' own rows, each [agent, state, refused at the cap], are
// as they were: the call under test never replaces or ends one.
const BESIDE = [
  ['while an earlier helper runs', oneRuns, [['Explore', 'running', false]]],
  ['after a cap refusal in the open request', refusedAtTheCap, [...Array(5).fill(['Explore', 'completed', false]), ['Explore', 'killed', true]]],
];
const LONE_HELPER = { ...BATCH, cards: [card([ASH], 0)], answers: [CARD_YES], rows: [row(0, 'ash', 'teammate')], allowed: ['wren'] };
for (const [what, first, earlier] of BESIDE) {
  test(`one teammate call ${what} is a helper, the lead's process kept, whether its request came after the message ended or before`, async () => {
    for (const when of ['after', 'before']) {
      const convo = open(`beside-${when}`);
      const lone = agentCall('ash');
      const got = await cameTo(when, convo, `and now ash ${++seq}`, () => [lone], { first: () => first(convo), busy: true });
      assert.deepStrictEqual(got, LONE_HELPER, when);
      assert.deepStrictEqual(rowsOf(convo).filter((r) => r.toolUseId !== lone.id).map((r) => [r.agent, r.state, r.capped === true]), earlier, `${when}: the earlier helpers' rows`);
    }
  });
}
