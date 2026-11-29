'use strict';
// HELPERS IN THE LEAD'S STREAM: WHAT RUNS, AND WHAT WAITS FOR IT.
//
// With helpers on, the server reads the lead's own stream for its helpers.
// A line a helper wrote carries the id of the call that started it and never
// joins the lead's reply, steps or turn. Claude Code's task_* lines say when
// each helper starts, what it is doing and how it ended, and every change
// reaches the page as helpers_changed.
//
// The switch is a module attribute, turned on here after boot, and the
// workspace's hook settings are written again so every agent started
// afterwards puts its Agent calls to the hook. The stub's `helpers` rule puts
// a message's Agent calls to Rundock's real hook once the message has ended,
// as the runtime does, and starts each call the hook allows with task_started.
//
// The team runs three handoffs deep: Sky orchestrates, Wren reports to Sky,
// Ash to Wren, and Rowan (agent name example-research-lead) to Ash, with four
// reviewers (Birch, Elm, Fern and Moss) reporting to Rowan.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/harness.js');
const { agentFile } = require('../helpers/workspace.js');
const fx = require('../fixtures/stream-json.js');
const { approvalNotice } = require('../../scripts/refusal-notice.js');
const { ask } = require('../helpers/permission-route.js');

const HELPERS = path.join(__dirname, '..', '..', 'lib', 'delegation', 'helpers.js');
// Asserted before the module is used, so a missing module fails a test on an
// assertion instead of throwing from require.
function helpers() {
  assert.ok(fs.existsSync(HELPERS), 'lib/delegation/helpers.js exists');
  return require(HELPERS);
}
// Each name a test uses is asserted first, so a module without it fails on
// that assertion, never on a call that throws.
function names(...wanted) {
  const m = helpers();
  for (const name of wanted) assert.strictEqual(typeof m[name], 'function', `helpers.${name} is exported`);
  return m;
}

let client;
// The idle probe server.js registers with the auth module as it loads, kept
// here as it is handed over: the auth module holds it out of reach.
let idleProbe = null;
before(async () => {
  const auth = require('../../lib/auth/index.js');
  const setIdleProbe = auth.setIdleProbe;
  auth.setIdleProbe = (fn) => { idleProbe = fn; setIdleProbe(fn); };
  await h.boot({
    agents: {
      sky: agentFile({ name: 'sky', displayName: 'Sky', role: 'Orchestrator', type: 'orchestrator', order: 0 }),
      wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 1, reportsTo: 'sky' }),
      ash: agentFile({ name: 'ash', displayName: 'Ash', order: 2, reportsTo: 'wren' }),
      'example-research-lead': agentFile({ name: 'example-research-lead', displayName: 'Rowan', order: 3, reportsTo: 'ash' }),
      ...Object.fromEntries(['birch', 'elm', 'fern', 'moss'].map((n, i) => [n,
        agentFile({ name: n, displayName: n[0].toUpperCase() + n.slice(1), order: 4 + i, reportsTo: 'example-research-lead' })])),
    },
  });
  auth.setIdleProbe = setIdleProbe;
  h.internal.stopScheduler();
  if (fs.existsSync(HELPERS)) {
    require(HELPERS).HELPERS_ENABLED = true;
    require('../../lib/workspace/scaffold.js').scaffoldWorkspace(h.workspaceDir);
  }
  client = await h.connect();
});
const opened = new Set();
afterEach(() => {
  for (const convo of opened) h.reapConvo(convo);
  opened.clear();
});
after(async () => {
  if (fs.existsSync(HELPERS)) require(HELPERS).HELPERS_ENABLED = false;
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
// One Agent call of a lead's message, with a tool_use id unique to this file.
function agentCall(type, { description, prompt, background } = {}) {
  const n = ++seq;
  const input = { subagent_type: type, description: description || `${type} part ${n}`, prompt: prompt || `Brief number ${n} for ${type}.` };
  if (background) input.run_in_background = true;
  return { id: `toolu_stream_${String(type).replace(/[^a-z]/gi, '')}_${n}`, input };
}
const say = (convo, words, agent = 'wren') => {
  const since = client.messages.length;
  client.send({ type: 'chat', conversationId: convo, agent, content: words });
  return since;
};
const turnDone = (convo, since) => client.waitForEvent('system', 'done', convo, { since, timeout: 20000 });
const doneCount = (convo, since = 0) => client.messages.slice(since).filter((m) => m.type === 'system' && m.subtype === 'done' && m._conversationId === convo).length;
const results = (convo, since = 0) => client.messages.slice(since).filter((m) => m.type === 'result' && m._conversationId === convo);
const helpersChanged = (convo, since = 0) => client.messages.slice(since).filter((m) => m.type === 'helpers_changed' && m._conversationId === convo);
const wrenReplies = (convo) => (h.internal.loadTranscript(convo) || []).filter((t) => t.agent === 'wren').map((t) => t.text || t.content || '').join('\n');
const parentOf = () => `toolu_stream_parent_${++seq}`;

// What the hook told the runtime for the call with this tool_use id, once it has.
function hookAnswer(id) {
  const logged = h.readHookAnswers().find((a) => a.toolUseId === id);
  if (!logged) return null;
  return logged.answer ? logged.answer.hookSpecificOutput : { unparsed: logged.raw };
}
const allowedAnswer = (withCard) => ({
  hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'Approved in Rundock',
  ...(withCard ? { additionalContext: approvalNotice('Agent') } : {}),
});
const refusedAnswer = (notice) => ({ hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: notice });
const agentCards = (convo, since = 0) => client.messages.slice(since)
  .filter((m) => m.type === 'control_request' && m._conversationId === convo && m.request && m.request.tool_name === 'Agent');
async function cardFor(convo, since) {
  assert.ok(await h.waitUntil(() => agentCards(convo, since).length > 0, { timeout: 20000 }), `a card was raised in ${convo}`);
  return agentCards(convo, since)[0];
}
const answerCard = (card, allow) => client.send({
  type: 'permission_response', requestId: card.request_id, conversationId: card._conversationId || '', allow, card: true,
});
// The rule for one message of Wren's whose Agent calls are put to the hook.
// Each allowed helper keeps running until its own file exists.
const finishFile = (id) => path.join(h.workspaceDir, `finish-${id}`);
function helpersRule(words, calls, extra = {}) {
  return {
    match: { agent: 'wren', promptIncludes: words }, helpers: true, running: true,
    finishOn: Object.fromEntries(calls.map((c) => [c.id, finishFile(c.id)])),
    turn: [{ text: 'Starting these.' }, ...calls.map((c) => ({ agentTool: c.input, id: c.id }))],
    ...extra,
  };
}
const finishHelper = (id) => fs.writeFileSync(finishFile(id), '');
// The cap's events for a conversation, from the workspace's events file.
function capEvents(convo) {
  const dir = path.join(h.workspaceDir, '.rundock', 'state');
  const out = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^events-\d{4}-\d{2}\.jsonl$/.test(f)); } catch (e) { return out; }
  for (const f of files) {
    for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) if (l.trim()) out.push(JSON.parse(l));
  }
  return out.filter((e) => e.e === 'helper_cap' && e.conv === convo);
}
// Hold `fn` with a different hold at the cap, and put the old one back.
async function withHold(ms, fn) {
  const m = helpers();
  const before = m.HELPER_HOLD_MS;
  m.HELPER_HOLD_MS = ms;
  try { return await fn(); } finally { m.HELPER_HOLD_MS = before; }
}
const CAP_NOTICE = 'At most five helpers run at once. Wait for these to report back, then start the rest.';

// ---------------------------------------------------------------------------
// The parent filter
// ---------------------------------------------------------------------------

test('with helpers on, a line from a helper never joins the lead\'s reply or its steps', async () => {
  helpers();
  const convo = open('parent-helper');
  const parent = parentOf();
  const nested = agentCall('ash');
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'helper line words' }, turn: [
    { raw: fx.helperLine(fx.contentBlockStartText(0), parent) },
    { raw: fx.helperLine(fx.textDelta('words a helper wrote', 0), parent) },
    { raw: fx.helperLine(fx.toolUseStart('Read', 1, `toolu_stream_read_${seq}`), parent) },
    ...fx.toolUseFlow('Agent', nested.input, 2, nested.id).map((e) => ({ raw: fx.helperLine(e, parent) })),
    { raw: fx.helperLine(fx.messageStop(), parent) },
    { text: 'words the lead wrote' },
  ] }]);
  const since = say(convo, 'helper line words');
  const { msg: result } = await client.waitFor((m) => m.type === 'result' && m._conversationId === convo, { since, label: 'result' });
  await turnDone(convo, since);
  const reply = wrenReplies(convo);
  assert.ok(reply.includes('words the lead wrote'), `the lead's words are its reply: ${reply}`);
  assert.ok(!reply.includes('words a helper wrote'), `the helper's words are not: ${reply}`);
  assert.ok(!result._toolCalls.some((t) => t.tool === 'Read' || t.tool === 'Agent'), `the helper's tools are not the lead's steps: ${JSON.stringify(result._toolCalls)}`);
  const state = helpers().stateOf(convo);
  assert.ok(!state || !state.latest, 'no batch was decided from the helper\'s message');
  assert.strictEqual(h.readInvocations().filter((i) => i.agent === 'ash' && i.env.RUNDOCK_CONVO_ID === convo).length, 0, 'the helper\'s Agent call handed nothing over');
});

// Each of the next two also sends a helper's line, so on a server without the
// filter both fail on the reply they check.
test('with helpers on, a line whose parent_tool_use_id is null is the lead\'s', async () => {
  helpers();
  const convo = open('parent-null');
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'null parent words' }, turn: [
    { raw: fx.helperLine(fx.contentBlockStartText(0), parentOf()) },
    { raw: fx.helperLine(fx.textDelta('a helper aside', 0), `toolu_stream_parent_${seq}`) },
    { raw: { ...fx.contentBlockStartText(0), parent_tool_use_id: null } },
    { raw: { ...fx.textDelta('the lead with a null parent', 0), parent_tool_use_id: null } },
    { raw: { ...fx.contentBlockStop(0), parent_tool_use_id: null } },
  ] }]);
  const since = say(convo, 'null parent words');
  await turnDone(convo, since);
  assert.strictEqual(wrenReplies(convo).trim(), 'the lead with a null parent');
});

test('with helpers on, a line with no parent_tool_use_id is the lead\'s', async () => {
  helpers();
  const convo = open('parent-absent');
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'absent parent words' }, turn: [
    { raw: fx.helperLine(fx.contentBlockStartText(0), parentOf()) },
    { raw: fx.helperLine(fx.textDelta('a helper aside', 0), `toolu_stream_parent_${seq}`) },
    { text: 'the lead with no parent' },
  ] }]);
  const since = say(convo, 'absent parent words');
  await turnDone(convo, since);
  assert.strictEqual(wrenReplies(convo).trim(), 'the lead with no parent');
});

// Also sends a helper's line, so on a server without the filter it fails on
// the reply it checks.
test('with helpers on, a line and a result whose parent_tool_use_id is empty are the lead\'s', async () => {
  helpers();
  const convo = open('parent-empty');
  const empty = (envelope) => ({ raw: { ...envelope, parent_tool_use_id: '' } });
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'empty parent words' }, resultExtra: { parent_tool_use_id: '' }, turn: [
    { raw: fx.helperLine(fx.contentBlockStartText(0), parentOf()) },
    { raw: fx.helperLine(fx.textDelta('a helper aside', 0), `toolu_stream_parent_${seq}`) },
    empty(fx.contentBlockStartText(0)),
    empty(fx.textDelta('the lead with an empty parent', 0)),
    empty(fx.contentBlockStop(0)),
  ] }]);
  const since = say(convo, 'empty parent words');
  assert.ok(await h.waitUntil(() => doneCount(convo, since) >= 1, { timeout: 20000 }), 'the result with an empty parent ended the lead\'s turn');
  assert.deepStrictEqual(results(convo, since).map((r) => r.parent_tool_use_id), [''], 'it reached the page as the lead\'s result');
  assert.strictEqual(wrenReplies(convo).trim(), 'the lead with an empty parent');
});

test('with helpers on, a helper\'s result does not end the lead\'s turn', async () => {
  helpers();
  const convo = open('parent-result');
  const parent = parentOf();
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'helper result words' }, turn: [
    { raw: fx.helperLine(fx.result({ text: 'a helper finished' }), parent) },
    { text: 'the lead finished' },
  ] }]);
  const since = say(convo, 'helper result words');
  await turnDone(convo, since);
  await h.delay(300);
  assert.strictEqual(doneCount(convo, since), 1, 'one done, for the lead\'s result');
  assert.deepStrictEqual(results(convo, since).map((r) => r.result), ['the lead finished'], 'only the lead\'s result reached the page');
});

// ---------------------------------------------------------------------------
// task_* lines and helpers_changed
// ---------------------------------------------------------------------------

test('with helpers on, each helper the lead starts reaches the page as a row, from running to its end', async () => {
  names('runningCount', 'helperRows');
  const convo = open('rows-page');
  const calls = [agentCall('Explore', { description: 'Look   around the repo' }), agentCall('Plan')];
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'two built-ins for rows' }, helpers: true, turn: calls.map((c) => ({ agentTool: c.input, id: c.id })) }]);
  const since = say(convo, 'two built-ins for rows');
  assert.ok(await h.waitUntil(() => {
    const all = helpersChanged(convo, since);
    return all.length && all[all.length - 1].helpers.length === 2 && all[all.length - 1].helpers.every((r) => r.state === 'completed');
  }, { timeout: 20000 }), `both rows finished: ${JSON.stringify(helpersChanged(convo, since))}`);
  const all = helpersChanged(convo, since);
  assert.ok(all.every((m) => m.agentId === 'wren'), 'each names the lead');
  assert.ok(all.some((m) => m.helpers.some((r) => r.state === 'running')), 'each ran first');
  // Rows join in the order their calls are answered, which the runtime does
  // not fix, so they are compared by id.
  const byId = (rows) => [...rows].sort((a, b) => a.toolUseId.localeCompare(b.toolUseId));
  // An ended row also carries what its helper left: no report and no count
  // here, and a time from the server's clock, which no test can fix.
  const final = byId(all[all.length - 1].helpers);
  for (const r of final) assert.ok(Number.isSafeInteger(r.durationMs) && r.durationMs >= 0, `a time: ${r.durationMs}`);
  assert.deepStrictEqual(final.map(({ durationMs, ...r }) => r), byId([
    { toolUseId: calls[0].id, agent: 'Explore', kind: 'builtin', task: 'Look around the repo', state: 'completed', step: null, batch: calls[0].id, file: null, lead: 'wren', report: null, tokens: null },
    { toolUseId: calls[1].id, agent: 'Plan', kind: 'builtin', task: calls[1].input.description, state: 'completed', step: null, batch: calls[0].id, file: null, lead: 'wren', report: null, tokens: null },
  ]));
  assert.strictEqual(helpers().runningCount(convo), 0);
});

test('with helpers on, a task_started for a call the lead\'s messages never made is counted', async () => {
  names('runningCount');
  const convo = open('rows-unknown');
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'unknown task line' }, turn: [
    { raw: fx.taskStarted({ taskId: 'task_unknown', toolUseId: 'toolu_stream_unknown', description: 'Look', subagentType: 'Explore' }) },
    { raw: fx.taskProgress({ taskId: 'task_unknown', toolUseId: 'toolu_stream_unknown', lastToolName: 'Glob' }) },
    { text: 'carrying on' },
  ] }]);
  const since = say(convo, 'unknown task line');
  await client.waitFor((m) => m.type === 'result' && m._conversationId === convo, { since, label: 'result' });
  assert.strictEqual(helpers().runningCount(convo), 1);
  const last = helpersChanged(convo, since).pop();
  assert.ok(last, 'helpers_changed was sent');
  assert.deepStrictEqual(last.helpers.map((r) => [r.toolUseId, r.state, r.step]), [['toolu_stream_unknown', 'running', { type: 'Glob', detail: null }]]);
});

// ---------------------------------------------------------------------------
// What the panel needs: each row's batch, its step and its file
// ---------------------------------------------------------------------------

// The rows of the last helpers_changed in a conversation, once `ready` holds.
async function rowsWhen(convo, since, ready, label) {
  const last = () => { const all = helpersChanged(convo, since); return all.length ? all[all.length - 1].helpers : []; };
  assert.ok(await h.waitUntil(() => ready(last()), { timeout: 20000 }), `${label}: ${JSON.stringify(last())}`);
  return last();
}
const rowOf = (rows, call) => rows.find((r) => r.toolUseId === call.id);

test('with helpers on, one message with three Agent calls gives one batch, the first call\'s id', async () => {
  helpers();
  const convo = open('batch-one');
  const calls = [agentCall('Explore'), agentCall('Plan'), agentCall('Explore')];
  h.writeScenario([helpersRule('three calls one batch', calls)]);
  const since = say(convo, 'three calls one batch');
  const rows = await rowsWhen(convo, since, (r) => r.length === 3, 'three rows');
  assert.deepStrictEqual(calls.map((c) => rowOf(rows, c).batch), Array(3).fill(calls[0].id));
  for (const c of calls) finishHelper(c.id);
});

test('with helpers on, two Wren messages with Agent calls give two batches', async () => {
  helpers();
  const convo = open('batch-two');
  const first = [agentCall('Explore'), agentCall('Plan')];
  const second = [agentCall('Explore'), agentCall('Explore')];
  h.writeScenario([helpersRule('first message of two', first), helpersRule('second message of two', second)]);
  const since = say(convo, 'first message of two');
  await nthResult(convo, since, 1);
  say(convo, 'second message of two');
  const rows = await rowsWhen(convo, since, (r) => r.length === 4, 'four rows');
  assert.deepStrictEqual([...first, ...second].map((c) => rowOf(rows, c).batch), [first[0].id, first[0].id, second[0].id, second[0].id]);
  for (const c of [...first, ...second]) finishHelper(c.id);
});

test('with helpers on, a row made from a task_started with no known call takes its own id as its batch', async () => {
  helpers();
  const convo = open('batch-unknown');
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'unknown batch line' }, turn: [
    { raw: fx.taskStarted({ taskId: 'task_batch_unknown', toolUseId: 'toolu_stream_batch_unknown', description: 'Look', subagentType: 'Explore' }) },
    { text: 'carrying on' },
  ] }]);
  const since = say(convo, 'unknown batch line');
  const rows = await rowsWhen(convo, since, (r) => r.length === 1, 'one row');
  assert.deepStrictEqual([rows[0].toolUseId, rows[0].batch], ['toolu_stream_batch_unknown', 'toolu_stream_batch_unknown']);
});

test('with helpers on, a helper\'s latest tool call is its row\'s step, with the file\'s name for a file tool, and its last write is its file', async () => {
  helpers();
  const convo = open('step-file');
  const call = agentCall('Explore');
  const tool = (name, input) => fx.helperToolUse(call.id, name, input, `toolu_stream_inner_${++seq}`);
  h.writeScenario([helpersRule('steps and a file', [call], {
    helperTools: { [call.id]: [{ name: 'Read', input: { file_path: 'notes/Content-Metrics-October.md' } }] },
    then: [{ lines: [tool('Write', { file_path: 'out/report.md', content: 'x' }), tool('Grep', { pattern: 'todo' })] }],
  })]);
  const since = say(convo, 'steps and a file');
  await rowsWhen(convo, since, (r) => r.length === 1 && r[0].step && r[0].step.type === 'Grep', 'the third step');
  const seen = helpersChanged(convo, since).map((m) => [m.helpers[0].step, m.helpers[0].file]);
  assert.deepStrictEqual(seen, [
    [null, null],
    [{ type: 'Read', detail: 'Content-Metrics-October.md' }, null],
    [{ type: 'Write', detail: 'report.md' }, 'out/report.md'],
    [{ type: 'Grep', detail: null }, 'out/report.md'],
  ]);
  const { msg: result } = await client.waitFor((m) => m.type === 'result' && m._conversationId === convo, { since, label: 'result' });
  assert.deepStrictEqual(steps(result), ['Agent'], 'the helper\'s calls are not the lead\'s steps');
  assert.ok(!wrenReplies(convo).includes('report.md'), 'nor its words');
  finishHelper(call.id);
});

test('with helpers on, a task_progress sets the step\'s type alone, until a tool call of the helper\'s is seen', async () => {
  helpers();
  const convo = open('step-progress');
  const call = agentCall('Explore');
  const progress = (name) => fx.taskProgress({ taskId: `task_${call.id}`, toolUseId: call.id, lastToolName: name });
  h.writeScenario([helpersRule('progress then a call', [call], {
    then: [{ lines: [progress('Glob'), fx.helperToolUse(call.id, 'Edit', { file_path: 'a/b/plan.md' }, `toolu_stream_inner_${++seq}`), progress('Bash')] }],
  })]);
  const since = say(convo, 'progress then a call');
  await rowsWhen(convo, since, (r) => r.length === 1 && r[0].step && r[0].step.type === 'Edit', 'the edit');
  await h.delay(300);
  assert.deepStrictEqual(helpersChanged(convo, since).map((m) => m.helpers[0].step), [
    null, { type: 'Glob', detail: null }, { type: 'Edit', detail: 'plan.md' },
  ], 'a task_progress after a tool call leaves the step');
  finishHelper(call.id);
});

test('with helpers on, helpers_changed carries most, per batch the highest number running at once while the batch ran, and it never goes down', async () => {
  helpers();
  const convo = open('most-batches');
  const first = [agentCall('Explore'), agentCall('Plan')];
  const second = [agentCall('Explore')];
  h.writeScenario([helpersRule('first batch for most', first), helpersRule('second batch for most', second)]);
  const since = say(convo, 'first batch for most');
  await rowsWhen(convo, since, (r) => r.length === 2, 'the first batch');
  assert.deepStrictEqual(helpersChanged(convo, since).pop().most, { [first[0].id]: 2 });
  await nthResult(convo, since, 1);
  say(convo, 'second batch for most');
  await rowsWhen(convo, since, (r) => r.length === 3, 'the second batch');
  assert.deepStrictEqual(helpersChanged(convo, since).pop().most, { [first[0].id]: 3, [second[0].id]: 3 });
  for (const c of first) finishHelper(c.id);
  await rowsWhen(convo, since, (r) => r.filter((x) => x.state === 'completed').length === 2, 'the first batch finished');
  assert.deepStrictEqual(helpersChanged(convo, since).pop().most, { [first[0].id]: 3, [second[0].id]: 3 }, 'a row that finishes lowers nothing');
  finishHelper(second[0].id);
});

test('with helpers on, a waiting or capped row is never counted in most', async () => {
  helpers();
  const convo = open('most-cap');
  const calls = Array.from({ length: 6 }, () => agentCall('Explore'));
  h.writeScenario([helpersRule('six for most', calls)]);
  await withHold(300, async () => {
    const since = say(convo, 'six for most');
    await rowsWhen(convo, since, (r) => r.some((x) => x.state === 'waiting'), 'one waits');
    assert.deepStrictEqual(helpersChanged(convo, since).pop().most, { [calls[0].id]: 5 }, 'the waiting row is not counted');
    await rowsWhen(convo, since, (r) => r.some((x) => x.capped), 'one is capped');
    assert.deepStrictEqual(helpersChanged(convo, since).pop().most, { [calls[0].id]: 5 }, 'nor the capped one');
  });
  for (const c of calls) finishHelper(c.id);
});

// The rows of a second window's active_processes for a conversation.
async function activeRowOf(convo) {
  const other = await h.connect();
  try {
    const { msg } = await other.waitFor((m) => m.type === 'active_processes', { label: 'active_processes' });
    return msg.processes.find((p) => p.conversationId === convo);
  } finally {
    other.close();
  }
}

test('with helpers on, active_processes gives most, and replying false while the held result waits and true once the lead\'s next turn begins', async () => {
  helpers();
  const convo = open('active-replying');
  const call = agentCall('Explore');
  h.writeScenario([helpersRule('one explorer replying', [call], {
    finishOn: {},
    then: [
      { untilFile: wakeFile('replying-1'), lines: [ended(call), fx.contentBlockStartText(0)] },
      { untilFile: wakeFile('replying-2'), turn: [{ text: 'The explorer is back.' }] },
    ],
  })]);
  const since = say(convo, 'one explorer replying');
  await nthResult(convo, since, 1);
  await h.delay(200);
  const held = await activeRowOf(convo);
  assert.ok(held, 'the lead is listed');
  assert.deepStrictEqual([held.idle, held.replying, held.most], [false, false, { [call.id]: 1 }]);
  wake('replying-1');
  assert.ok(await h.waitUntil(() => !entryOf(convo).helpersWake, { timeout: 20000 }), 'the lead\'s next turn began');
  const replying = await activeRowOf(convo);
  assert.deepStrictEqual([replying.idle, replying.replying, replying.most], [false, true, { [call.id]: 1 }]);
  wake('replying-2');
  await requestDone(convo, since);
});

test('with helpers on, a lead woken by a helper\'s end sends helpers_wake once, before its turn\'s first line', async () => {
  helpers();
  const convo = open('wake-once');
  const call = agentCall('Explore');
  h.writeScenario([helpersRule('one explorer to wake', [call], {
    finishOn: {},
    then: [{ untilFile: wakeFile('wake-once'), lines: [ended(call)], turn: [{ text: 'Woken and back.' }] }],
  })]);
  const since = say(convo, 'one explorer to wake');
  await nthResult(convo, since, 1);
  const before = client.messages.length;
  wake('wake-once');
  await requestDone(convo, since);
  const after = client.messages.slice(before).filter((m) => m._conversationId === convo);
  const wakes = after.filter((m) => m.type === 'system' && m.subtype === 'helpers_wake');
  const entry = entryOf(convo);
  assert.deepStrictEqual(wakes, [{ type: 'system', subtype: 'helpers_wake', _conversationId: convo, _processId: entry.processId, _agent: 'wren' }]);
  const firstLine = after.findIndex((m) => m.type === 'stream_event');
  assert.ok(firstLine > after.indexOf(wakes[0]), 'it comes before the turn\'s first line');
});

test('with helpers on, a turn the person\'s own message started sends no helpers_wake', async () => {
  helpers();
  const convo = open('wake-person');
  const call = agentCall('Explore');
  h.writeScenario([
    helpersRule('one explorer and a person', [call], {
      finishOn: {},
      then: [{ untilFile: wakeFile('wake-person'), lines: [ended(call)], turn: [{ text: 'The explorer reported back.' }] }],
    }),
    { match: { agent: 'wren', promptIncludes: 'a word from the person' }, turn: [{ text: 'Heard you.' }] },
  ]);
  const since = say(convo, 'one explorer and a person');
  await nthResult(convo, since, 1);
  const from = say(convo, 'a word from the person');
  await nthResult(convo, since, 2);
  const wakesFrom = (at) => client.messages.slice(at).filter((m) => m.type === 'system' && m.subtype === 'helpers_wake' && m._conversationId === convo);
  assert.deepStrictEqual(wakesFrom(from), [], 'the person\'s turn sends none');
  wake('wake-person');
  await requestDone(convo, since);
  assert.strictEqual(wakesFrom(from).length, 1, 'the helper\'s end sends one');
});

test('with helpers on, a lead\'s own tool call never sets a row\'s step or file', async () => {
  helpers();
  const convo = open('step-lead');
  const call = agentCall('Explore');
  const own = (name, input) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_stream_own_${++seq}`, name, input }] } });
  h.writeScenario([helpersRule('the lead calls a tool', [call], {
    then: [{ lines: [fx.helperToolUse(call.id, 'Glob', { pattern: '*.md' }, `toolu_stream_inner_${++seq}`), own('Write', { file_path: 'lead/own.md' }), { ...own('Read', { file_path: 'lead/x.md' }), parent_tool_use_id: null }] }],
  })]);
  const since = say(convo, 'the lead calls a tool');
  await rowsWhen(convo, since, (r) => r.length === 1 && r[0].step && r[0].step.type === 'Glob', 'the helper\'s step');
  await h.delay(300);
  const rows = helpersChanged(convo, since).pop().helpers;
  assert.deepStrictEqual([rows[0].step, rows[0].file], [{ type: 'Glob', detail: null }, null]);
  finishHelper(call.id);
});

// ---------------------------------------------------------------------------
// The cap, through the hook
// ---------------------------------------------------------------------------

test('with helpers on, Allow on the card for six teammate calls starts five through the hook and holds the sixth until one finishes', async () => {
  names('runningCount', 'helperRows');
  const convo = open('cap-card');
  const calls = Array.from({ length: 6 }, () => agentCall('ash'));
  h.writeScenario([helpersRule('six teammates at once', calls)]);
  const since = say(convo, 'six teammates at once');
  answerCard(await cardFor(convo, since), true);
  const answered = () => calls.filter((c) => hookAnswer(c.id));
  assert.ok(await h.waitUntil(() => answered().length >= 5, { timeout: 20000 }), 'five were answered');
  await h.delay(300);
  assert.strictEqual(answered().length, 5, `the sixth is held: ${JSON.stringify(calls.map((c) => hookAnswer(c.id)))}`);
  for (const c of answered()) assert.deepStrictEqual(hookAnswer(c.id), allowedAnswer(true));
  const held = calls.find((c) => !hookAnswer(c.id));
  assert.strictEqual(helpers().runningCount(convo), 5);
  const rows = helpersChanged(convo, since).pop().helpers;
  assert.deepStrictEqual(rows.filter((r) => r.state === 'waiting').map((r) => [r.toolUseId, r.kind]), [[held.id, 'teammate']]);
  assert.ok(await h.waitUntil(() => capEvents(convo).length >= 1, { timeout: 5000 }), 'the hold is recorded');
  assert.deepStrictEqual(capEvents(convo).map((e) => [e.agent, e.d]), [['wren', { outcome: 'held' }]]);

  finishHelper(answered()[0].id);
  assert.ok(await h.waitUntil(() => hookAnswer(held.id), { timeout: 20000 }), 'the held call is answered once one finishes');
  assert.deepStrictEqual(hookAnswer(held.id), allowedAnswer(true));
  await client.waitFor((m) => m.type === 'result' && m._conversationId === convo, { since, label: 'result' });
  assert.strictEqual(helpers().runningCount(convo), 5);
  assert.ok(await h.waitUntil(() => capEvents(convo).length >= 2, { timeout: 5000 }), 'the start is recorded');
  assert.deepStrictEqual(capEvents(convo).map((e) => e.d.outcome).sort(), ['held', 'started']);
});

test('with helpers on, a call held at the cap that no slot frees for is refused through the hook with the cap\'s reason', async () => {
  names('runningCount', 'helperRows');
  const convo = open('cap-refused');
  const calls = Array.from({ length: 6 }, () => agentCall('Explore'));
  h.writeScenario([helpersRule('six explorers at once', calls)]);
  await withHold(300, async () => {
    const since = say(convo, 'six explorers at once');
    await client.waitFor((m) => m.type === 'result' && m._conversationId === convo, { since, label: 'result' });
  });
  const answers = calls.map((c) => hookAnswer(c.id));
  assert.deepStrictEqual(answers.filter((a) => a.permissionDecision === 'allow'), Array(5).fill(allowedAnswer(false)));
  assert.deepStrictEqual(answers.filter((a) => a.permissionDecision === 'deny'), [refusedAnswer(CAP_NOTICE)]);
  assert.strictEqual(helpers().runningCount(convo), 5);
  assert.ok(await h.waitUntil(() => capEvents(convo).length >= 2, { timeout: 5000 }), 'the hold and refusal are recorded');
  assert.deepStrictEqual(capEvents(convo).map((e) => e.d.outcome).sort(), ['held', 'refused']);
});

test('with helpers on, a held call refused by the hold\'s time limit keeps its row, killed and capped, and the rest of the hold is unchanged', async () => {
  names('runningCount', 'helperRows');
  const convo = open('cap-kept');
  const calls = Array.from({ length: 6 }, () => agentCall('Explore'));
  h.writeScenario([helpersRule('six explorers one kept', calls)]);
  await withHold(300, async () => {
    const since = say(convo, 'six explorers one kept');
    await client.waitFor((m) => m.type === 'result' && m._conversationId === convo, { since, label: 'result' });
  });
  const refusedCall = calls.find((c) => hookAnswer(c.id) && hookAnswer(c.id).permissionDecision === 'deny');
  assert.ok(refusedCall, 'one call was refused');
  assert.deepStrictEqual(hookAnswer(refusedCall.id), refusedAnswer(CAP_NOTICE), 'refused with the cap\'s reason');
  const rows = helpers().helperRows(convo);
  assert.strictEqual(rows.length, 6, 'every call keeps its row');
  const kept = rows.find((r) => r.toolUseId === refusedCall.id);
  assert.deepStrictEqual([kept.state, kept.capped], ['killed', true]);
  assert.strictEqual(rows.filter((r) => r.capped).length, 1, 'only the refused row is capped');
  assert.strictEqual(helpers().runningCount(convo), 5, 'it is not counted');
  assert.ok(await h.waitUntil(() => capEvents(convo).length >= 2, { timeout: 5000 }), 'the hold and refusal are recorded');
  assert.deepStrictEqual(capEvents(convo).map((e) => e.d.outcome).sort(), ['held', 'refused']);
  for (const c of calls) finishHelper(c.id);
});

// The count is the server's own. A hook request carries fields a lead's
// process can write, and a page message is whatever a page sends; neither is
// read as a helper starting or ending.
test('with helpers on, nothing in a hook request or a page message changes the count or the rows the page is sent', async () => {
  const m = names('runningCount', 'helperRows');
  const convo = open('count-forged');
  const calls = [agentCall('Explore'), agentCall('Explore'), agentCall('Explore')];
  const [finished, ...running] = calls;
  h.writeScenario([helpersRule('three explorers to forge against', calls)]);
  const since = say(convo, 'three explorers to forge against');
  await client.waitFor((x) => x.type === 'result' && x._conversationId === convo, { since, label: 'result' });
  finishHelper(finished.id);
  assert.ok(await h.waitUntil(() => m.runningCount(convo) === 2, { timeout: 20000 }), 'one of the three finished');
  const known = m.helperRows(convo);
  assert.deepStrictEqual(Object.fromEntries(known.map((r) => [r.toolUseId, r.state])),
    { [finished.id]: 'completed', [running[0].id]: 'running', [running[1].id]: 'running' });
  // The page is sent the change after the count has moved, so wait for it.
  const last = () => (helpersChanged(convo, since).pop() || {}).helpers;
  await h.waitUntil(() => JSON.stringify(last()) === JSON.stringify(known), { timeout: 20000 });
  assert.deepStrictEqual(last(), known, 'the page has these rows');
  async function unchanged(what, from) {
    await h.delay(200);
    assert.strictEqual(m.runningCount(convo), 2, `${what}: the count is unchanged`);
    assert.deepStrictEqual(m.helperRows(convo), known, `${what}: the rows are unchanged`);
    assert.deepStrictEqual(helpersChanged(convo, from), [], `${what}: no rows were sent to the page`);
  }

  // Hook requests under the lead's own token. The lead's own requests carry
  // only the call's id, and the runtime names Agent calls Agent.
  const forged = [
    ['a call no message made, as a helper\'s', { tool_input: agentCall('Explore').input, tool_use_id: 'toolu_stream_forged_fresh', agent_id: 'agent-forged', agent_type: 'Explore' }, m.NOTICES.fromHelper],
    ['a running helper\'s own call, as a helper\'s', { tool_input: running[0].input, tool_use_id: running[0].id, agent_id: 'agent-forged', agent_type: 'Explore' }, m.NOTICES.fromHelper],
    ['the finished helper\'s call again, naming an agent type', { tool_input: finished.input, tool_use_id: finished.id, agent_type: 'Explore' }, m.NOTICES.unmatched],
  ];
  for (const [what, body, notice] of forged) {
    const from = client.messages.length;
    const reply = await ask({ tool_name: 'Agent', conversation_id: convo, ...body }, { headers: h.hookHeaders(convo, 'wren') }).reply;
    await unchanged(what, from);
    assert.deepStrictEqual(reply.body, { allow: false, notice }, `${what}: refused`);
  }
  const from = client.messages.length;
  const renamed = ask({ tool_name: 'Task', tool_input: agentCall('Explore').input, tool_use_id: 'toolu_stream_forged_task', conversation_id: convo },
    { headers: h.hookHeaders(convo, 'wren') });
  const { msg: card } = await client.waitFor((x) => x.type === 'control_request' && x._conversationId === convo && x.request && x.request.tool_name === 'Task',
    { since: from, label: 'the card for a call under another tool name' });
  client.send({ type: 'permission_response', requestId: card.request_id, conversationId: convo, allow: true, card: true });
  assert.deepStrictEqual((await renamed.reply).body, { allow: true, card: true }, 'a call under another tool name is carded as any other tool');
  await unchanged('a call under another tool name, allowed', from);

  // Page messages over the socket, naming helpers or a count.
  for (const msg of [
    { type: 'helpers_changed', conversationId: convo, _conversationId: convo, agentId: 'wren', helpers: [] },
    // A Stop for a row the run doesn't hold running: the one that has finished.
    // The running rows' own is the person's, and ends the one it names.
    { type: 'stop_helper', conversationId: convo, toolUseId: finished.id },
    { type: 'task_notification', conversationId: convo, task_id: `task_${running[1].id}`, tool_use_id: running[1].id, status: 'completed' },
    { type: 'set_helper_count', conversationId: convo, count: 0 },
  ]) {
    const at = client.messages.length;
    client.send(msg);
    await unchanged(`a page message ${msg.type}`, at);
  }
});

// ---------------------------------------------------------------------------
// The open request: a result while helpers run ends a turn, not the request
// ---------------------------------------------------------------------------

// A helper's end, as Claude Code reports it, and the file that lets the stub
// write it with the lead's next turn.
const wakeFile = (name) => path.join(h.workspaceDir, `wake-${name}`);
const wake = (name) => fs.writeFileSync(wakeFile(name), '');
const ended = (call, status = 'completed') => fx.taskNotification({ taskId: `task_${call.id}`, toolUseId: call.id, status });
async function nthResult(convo, since, n) {
  assert.ok(await h.waitUntil(() => results(convo, since).length >= n, { timeout: 20000 }), `result ${n} arrived in ${convo}`);
  return results(convo, since)[n - 1];
}
async function requestDone(convo, since) {
  assert.ok(await h.waitUntil(() => doneCount(convo, since) >= 1, { timeout: 20000 }), `the request in ${convo} ended with done`);
}
const entryOf = (convo) => h.internal.chatProcesses.get(convo);
const usage = (out) => ({ input_tokens: 1000 + out, output_tokens: out, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
const steps = (r) => (r._toolCalls || []).map((t) => t.tool);

test('with helpers on, the lead\'s result while a helper runs sends no done and leaves it busy, and the first result after the helper ends sends done', async () => {
  names('runningCount', 'helping');
  const convo = open('open-request');
  const call = agentCall('Explore');
  h.writeScenario([helpersRule('one explorer then a wake', [call], {
    finishOn: {},
    then: [{ untilFile: wakeFile(call.id), lines: [ended(call)], turn: [{ text: 'The explorer reported back.' }] }],
  })]);
  const since = say(convo, 'one explorer then a wake');
  await nthResult(convo, since, 1);
  await h.delay(300);
  assert.strictEqual(doneCount(convo, since), 0, 'no done while the helper runs');
  const entry = entryOf(convo);
  assert.ok(entry && !entry.exited && h.pidAlive(entry.process.pid), 'the lead is alive');
  assert.strictEqual(entry.idle, false, 'the lead stays busy');
  assert.strictEqual(helpers().runningCount(convo), 1);

  wake(call.id);
  await requestDone(convo, since);
  assert.deepStrictEqual(results(convo, since).map((r) => r.result), ['Starting these.', 'The explorer reported back.']);
  await h.delay(200);
  assert.strictEqual(doneCount(convo, since), 1, 'one done, for the request');
  assert.strictEqual(entryOf(convo).idle, true, 'the lead is idle once the request ends');
  assert.strictEqual(helpers().helping(convo), false);
});

test('with helpers on, each helper that ends wakes the lead for a turn with its own time, usage and steps', async () => {
  names('runningCount', 'helping');
  const convo = open('open-wakes');
  const calls = [agentCall('Explore'), agentCall('Explore')];
  h.writeScenario([helpersRule('two explorers then two wakes', calls, {
    finishOn: {},
    resultExtra: { duration_ms: 24600, usage: usage(1200) },
    then: [
      { untilFile: wakeFile(calls[0].id), lines: [ended(calls[0])], turn: [{ tool: { name: 'Read', input: { file_path: 'notes.md' } } }, { text: 'The first one is back.' }], resultExtra: { duration_ms: 4300, usage: usage(300) } },
      { untilFile: wakeFile(calls[1].id), lines: [ended(calls[1])], turn: [{ tool: { name: 'Grep', input: { pattern: 'todo' } } }, { text: 'The second one is back.' }], resultExtra: { duration_ms: 3100, usage: usage(200) } },
    ],
  })]);
  const since = say(convo, 'two explorers then two wakes');
  await nthResult(convo, since, 1);
  await h.delay(50);
  wake(calls[0].id);
  await nthResult(convo, since, 2);
  await h.delay(50);
  assert.strictEqual(doneCount(convo, since), 0, 'no done while the second helper runs');
  wake(calls[1].id);
  await requestDone(convo, since);
  const all = results(convo, since);
  assert.deepStrictEqual(all.map((r) => r.duration_ms), [24600, 4300, 3100], 'each turn\'s time is forwarded untouched');
  assert.deepStrictEqual(all.map((r) => r.usage), [usage(1200), usage(300), usage(200)], 'each turn\'s usage is forwarded untouched');
  assert.deepStrictEqual(all.map(steps), [['Agent', 'Agent'], ['Read'], ['Grep']], 'each turn holds only its own steps');
  assert.ok(all[1]._turnStartTime > all[0]._turnStartTime && all[2]._turnStartTime > all[1]._turnStartTime,
    `each turn starts later than the one before: ${all.map((r) => r._turnStartTime)}`);
  await h.delay(200);
  assert.strictEqual(doneCount(convo, since), 1, 'one done, for the request');
});

test('with helpers on, a message the person sends while only helpers work reaches the lead and starts a turn, and the helper carries on', async () => {
  names('runningCount', 'helping');
  const convo = open('open-person');
  const call = agentCall('Explore');
  h.writeScenario([
    helpersRule('one explorer and a note', [call], {
      finishOn: {},
      then: [{ untilFile: wakeFile(call.id), lines: [ended(call)], turn: [{ text: 'The explorer reported back.' }] }],
    }),
    { match: { agent: 'wren', promptIncludes: 'a note while it works' }, turn: [{ tool: { name: 'Glob', input: { pattern: '*.md' } } }, { text: 'Noted.' }] },
  ]);
  const since = say(convo, 'one explorer and a note');
  const first = await nthResult(convo, since, 1);
  const entry = entryOf(convo);
  const pid = entry.process.pid;
  say(convo, 'a note while it works');
  const second = await nthResult(convo, since, 2);
  assert.ok(h.promptsFor('wren').some((p) => p.includes('a note while it works')), 'the message reached the lead');
  assert.strictEqual(entryOf(convo), entry, 'the same lead served it');
  assert.strictEqual(entryOf(convo).process.pid, pid);
  assert.strictEqual(second.result, 'Noted.');
  assert.deepStrictEqual(steps(second), ['Glob'], 'the person\'s turn holds only its own steps');
  assert.ok(second._turnStartTime > first._turnStartTime, 'the person\'s turn starts later');
  assert.strictEqual(helpers().runningCount(convo), 1, 'the helper carries on');
  await h.delay(200);
  assert.strictEqual(doneCount(convo, since), 0, 'the request is still open');

  wake(call.id);
  await requestDone(convo, since);
  assert.deepStrictEqual(results(convo, since).map((r) => r.result), ['Starting these.', 'Noted.', 'The explorer reported back.']);
  await h.delay(200);
  assert.strictEqual(doneCount(convo, since), 1);
});

test('with helpers on, after a cap refusal a later lone teammate call in the same request is a helper', async () => {
  names('runningCount', 'stateOf');
  const convo = open('open-retry');
  const calls = Array.from({ length: 6 }, () => agentCall('Explore'));
  const lone = agentCall('ash');
  h.writeScenario([
    helpersRule('six explorers then a retry', calls),
    { match: { agent: 'wren', promptIncludes: 'now start ash' }, helpers: true, turn: [{ agentTool: lone.input, id: lone.id }] },
  ]);
  const since = say(convo, 'six explorers then a retry');
  await withHold(300, () => nthResult(convo, since, 1));
  const allowed = calls.filter((c) => hookAnswer(c.id) && hookAnswer(c.id).permissionDecision === 'allow');
  assert.strictEqual(allowed.length, 5);
  for (const c of allowed) finishHelper(c.id);
  assert.ok(await h.waitUntil(() => helpers().runningCount(convo) === 0, { timeout: 20000 }), 'the five finished');
  assert.strictEqual(doneCount(convo, since), 0, 'no result since the count reached zero, so the request is open');

  const later = say(convo, 'now start ash');
  answerCard(await cardFor(convo, later), true);
  await requestDone(convo, since);
  assert.deepStrictEqual(hookAnswer(lone.id), allowedAnswer(true), 'the lone call was allowed as a helper');
  assert.strictEqual(helpers().stateOf(convo).latest.kind, 'helpers');
  assert.strictEqual(h.readInvocations().filter((i) => i.agent === 'ash' && i.env.RUNDOCK_CONVO_ID === convo).length, 0, 'nothing was handed over');
});

test('with helpers on, a helper killed, stopped or failed lowers the count', async () => {
  names('runningCount', 'helperRows');
  const convo = open('open-killed');
  const calls = [agentCall('Explore'), agentCall('Explore'), agentCall('Explore')];
  h.writeScenario([helpersRule('three explorers that end badly', calls, {
    finishOn: {},
    then: [{ untilFile: wakeFile(calls[0].id), lines: [ended(calls[0], 'killed'), ended(calls[1], 'stopped'), ended(calls[2], 'failed')], turn: [{ text: 'None of them finished.' }] }],
  })]);
  const since = say(convo, 'three explorers that end badly');
  await nthResult(convo, since, 1);
  assert.strictEqual(helpers().runningCount(convo), 3);
  wake(calls[0].id);
  await requestDone(convo, since);
  assert.strictEqual(helpers().runningCount(convo), 0);
  const rows = helpersChanged(convo, since).pop().helpers;
  assert.deepStrictEqual(Object.fromEntries(rows.map((r) => [r.toolUseId, r.state])),
    { [calls[0].id]: 'killed', [calls[1].id]: 'killed', [calls[2].id]: 'failed' });
});

// ---------------------------------------------------------------------------
// Holds: while the lead's helpers run, nothing returns, hands back or is killed
// ---------------------------------------------------------------------------

// Each return to an agent above, as the page is told of it.
const switches = (convo, since = 0) => client.messages.slice(since)
  .filter((m) => m.type === 'system' && m.subtype === 'agent_switch' && m._conversationId === convo && m.returning);
const switchPairs = (convo, since) => switches(convo, since).map((m) => [m.fromAgent, m.toAgent]);
async function waitSwitch(convo, since, from, to) {
  assert.ok(await h.waitUntil(() => switches(convo, since).some((m) => m.fromAgent === from && m.toAgent === to), { timeout: 20000 }),
    `${from} returned to ${to}: ${JSON.stringify(switchPairs(convo, since))}`);
}
async function resultFrom(convo, agent, since) {
  const { msg } = await client.waitFor((m) => m.type === 'result' && m._conversationId === convo && m._agent === agent,
    { since, timeout: 20000, label: `${agent}'s result` });
  return msg;
}
// The dones one process sent; a process the lead replaced can send its own late.
const doneFrom = (convo, processId, since) => client.messages.slice(since)
  .filter((m) => m.type === 'system' && m.subtype === 'done' && m._conversationId === convo && m._processId === processId).length;
// Sky is the workspace's default agent, so the page knows it by the id 'default'.
const SKY = 'default';
// Sky, handed the conversation back, stays quiet.
const SKY_SILENT = { match: { agent: 'sky', promptIncludes: '[SYSTEM' }, turn: [{ text: '<silent>' }] };
// One message of `agent`'s that hands the conversation to `to` with `brief`.
const handoff = (agent, words, to, brief) => ({
  match: { agent, promptIncludes: words },
  turn: [{ agentTool: { subagent_type: to, description: `Over to ${to}`, prompt: brief }, id: `toolu_stream_handoff_${++seq}` }],
});
// One message of `agent`'s that starts `calls` as helpers and writes `text`.
// The helpers end, and the lead wakes, once wake(name) is called.
function heldRule(agent, words, calls, text, name) {
  return {
    match: { agent, promptIncludes: words }, helpers: true, running: true, finishOn: {},
    turn: [{ text }, ...calls.map((c) => ({ agentTool: c.input, id: c.id }))],
    then: [{ untilFile: wakeFile(name), lines: calls.map((c) => ended(c)), turn: [{ text: 'They reported back.' }] }],
  };
}
// The lead is alive and busy, nothing has returned and it sent no done.
function assertHeld(convo, agent, since) {
  const entry = entryOf(convo);
  assert.ok(entry && entry.agentId === agent && !entry.exited && h.pidAlive(entry.process.pid), `${agent} is alive: ${entry && entry.agentId}`);
  assert.deepStrictEqual(switchPairs(convo, since), [], 'nothing returned');
  assert.strictEqual(doneFrom(convo, entry.processId, since), 0, 'no done');
  assert.strictEqual(helpers().runningCount(convo) > 0, true, 'its helpers still run');
  return entry;
}

test('with helpers on, a return the page asks for while the delegate\'s helpers run waits, and acts at the first result after they end', async () => {
  names('runningCount', 'helping');
  const convo = open('hold-marker');
  const call = agentCall('Explore');
  h.writeScenario([
    SKY_SILENT,
    handoff('sky', 'hold-marker', 'wren', 'wren brief hold-marker'),
    heldRule('wren', 'wren brief hold-marker', [call], 'Started an explorer.', 'hold-marker'),
  ]);
  const since = say(convo, 'hold-marker please', 'sky');
  await resultFrom(convo, 'wren', since);
  client.send({ type: 'end_delegation', conversationId: convo });
  await h.delay(800);
  const entry = assertHeld(convo, 'wren', since);
  assert.ok(entry.delegation, 'wren is still the delegate');
  assert.ok(wrenReplies(convo).includes('Started an explorer.'), 'its reply is stored');
  wake('hold-marker');
  await waitSwitch(convo, since, 'wren', SKY);
});

test('with helpers on, a delegate\'s auto-return waits while its helpers run, and acts at the first result after they end', async () => {
  names('runningCount', 'helping');
  const convo = open('hold-auto');
  const call = agentCall('Explore');
  h.writeScenario([
    SKY_SILENT,
    handoff('sky', 'hold-auto', 'wren', 'wren brief hold-auto'),
    heldRule('wren', 'wren brief hold-auto', [call], `Started an explorer. ${fx.MARKERS.COMPLETE}`, 'hold-auto'),
  ]);
  const since = say(convo, 'hold-auto please', 'sky');
  await resultFrom(convo, 'wren', since);
  await h.delay(800);
  const entry = assertHeld(convo, 'wren', since);
  assert.strictEqual(entry.pendingKill, true, 'the auto-return is pending');
  assert.ok(wrenReplies(convo).includes('Started an explorer.'), 'its reply is stored');
  wake('hold-auto');
  await waitSwitch(convo, since, 'wren', SKY);
});

test('with helpers on, a lead started again after a loop guard keeps its handoff marker\'s kill waiting while its helpers run', async () => {
  names('runningCount', 'helping');
  const convo = open('hold-respawn');
  const call = agentCall('Explore');
  h.writeScenario([
    SKY_SILENT,
    heldRule('wren', 'hold-respawn look around now', [call], `Started an explorer. ${fx.MARKERS.COMPLETE}`, 'hold-respawn'),
    handoff('wren', 'ash returned because the request was outside their scope', 'ash', 'ash brief hold-respawn again'),
    handoff('wren', 'hold-respawn', 'ash', 'ash brief hold-respawn'),
    { match: { agent: 'ash', promptIncludes: 'ash brief hold-respawn' }, turn: [{ text: `Not mine. ${fx.MARKERS.RETURN}` }] },
  ]);
  const since = say(convo, 'hold-respawn start');
  await client.waitFor((m) => m.type === 'assistant' && m._conversationId === convo && m.message
    && typeof m.message.content === 'string' && m.message.content.includes('has already completed this task'), { since, timeout: 20000, label: 'the loop guard' });
  assert.ok(await h.waitUntil(() => { const e = entryOf(convo); return e && e.agentId === 'wren' && !e.exited; }, { timeout: 10000 }), 'wren was started again');
  const later = say(convo, 'hold-respawn look around now');
  await resultFrom(convo, 'wren', later);
  await h.delay(800);
  const entry = assertHeld(convo, 'wren', later);
  assert.strictEqual(entry.scopeReturn, true, 'the marker was seen');
  assert.strictEqual(entry.pendingKill, true, 'its kill is pending');
  wake('hold-respawn');
  await waitSwitch(convo, later, 'wren', SKY);
});

test('with helpers on, a parent resumed after its delegate hands back keeps its handoff marker\'s kill waiting while its helpers run', async () => {
  names('runningCount', 'helping');
  const convo = open('hold-resumed');
  const call = agentCall('Explore');
  h.writeScenario([
    SKY_SILENT,
    heldRule('wren', '[SYSTEM: work-continues]', [call], `Started an explorer. ${fx.MARKERS.COMPLETE}`, 'hold-resumed'),
    handoff('wren', 'hold-resumed start', 'ash', 'ash brief hold-resumed'),
    { match: { agent: 'ash', promptIncludes: 'ash brief hold-resumed' }, turn: [{ text: 'My part is done. <!-- RUNDOCK:CONTINUE -->' }] },
  ]);
  const since = say(convo, 'hold-resumed start');
  const { index } = await client.waitFor((m) => m.type === 'system' && m.subtype === 'agent_switch' && m._conversationId === convo
    && m.returning && m.fromAgent === 'ash', { since, timeout: 20000, label: 'ash handed back' });
  const back = index + 1;
  await resultFrom(convo, 'wren', back);
  await h.delay(800);
  const entry = assertHeld(convo, 'wren', back);
  assert.strictEqual(entry.scopeReturn, true, 'the marker was seen');
  assert.strictEqual(entry.pendingKill, true, 'its kill is pending');
  wake('hold-resumed');
  await waitSwitch(convo, back, 'wren', SKY);
});

test('with helpers on, a lead the person started keeps its handoff marker\'s kill waiting while its helpers run', async () => {
  names('runningCount', 'helping');
  const convo = open('hold-direct');
  const call = agentCall('Explore');
  h.writeScenario([SKY_SILENT, heldRule('wren', 'hold-direct please', [call], `Started an explorer. ${fx.MARKERS.COMPLETE}`, 'hold-direct')]);
  const since = say(convo, 'hold-direct please');
  await resultFrom(convo, 'wren', since);
  await h.delay(800);
  const entry = assertHeld(convo, 'wren', since);
  assert.strictEqual(entry.scopeReturn, true, 'the marker was seen');
  assert.strictEqual(entry.pendingKill, true, 'its kill is pending');
  assert.ok(wrenReplies(convo).includes('Started an explorer.'), 'its reply is stored');
  wake('hold-direct');
  await waitSwitch(convo, since, 'wren', SKY);
  await client.waitFor((m) => m.type === 'system' && m.subtype === 'process_started' && m._conversationId === convo && m._agent === SKY,
    { since, timeout: 20000, label: 'sky started' });
});

test('with helpers on, three handoffs deep, nothing in the chain returns while the deepest lead\'s helpers run, and the hand-backs then return one level at a time', async (t) => {
  names('runningCount', 'helping');
  const convo = open('hold-deep');
  // Each lead in the chain, as the server makes it the conversation's process.
  const leads = [];
  const processes = h.internal.chatProcesses;
  processes.set = function set(key, entry) {
    if (key === convo && !leads.includes(entry)) leads.push(entry);
    return Map.prototype.set.call(this, key, entry);
  };
  t.after(() => { delete processes.set; });
  const reviewers = ['birch', 'elm', 'fern', 'moss'].map((n) => agentCall(n));
  h.writeScenario([
    SKY_SILENT,
    { match: { agent: 'ash', promptIncludes: '[SYSTEM: work-continues]' }, turn: [{ text: `All four reviews are in. ${fx.MARKERS.COMPLETE}` }] },
    handoff('sky', 'hold-deep review', 'wren', 'wren brief hold-deep'),
    handoff('wren', 'wren brief hold-deep', 'ash', 'ash brief hold-deep'),
    handoff('ash', 'ash brief hold-deep', 'example-research-lead', 'rowan brief hold-deep'),
    heldRule('example-research-lead', 'rowan brief hold-deep', reviewers, 'Four reviewers are on it. <!-- RUNDOCK:CONTINUE -->', 'hold-deep'),
  ]);
  const since = say(convo, 'hold-deep review', 'sky');
  answerCard(await cardFor(convo, since), true);
  assert.ok(await h.waitUntil(() => reviewers.every((c) => hookAnswer(c.id)), { timeout: 20000 }), 'all four were answered');
  for (const c of reviewers) assert.deepStrictEqual(hookAnswer(c.id), allowedAnswer(true));
  await resultFrom(convo, 'example-research-lead', since);
  await h.delay(800);
  // No kill was scheduled or fired for any lead in the chain while the helpers
  // run, the wait above being past the kill's 500 ms: Wren and Ash each ended
  // at its own handoff, as today, with no kill scheduled for it, and neither
  // was started again; Rowan is alive, and no kill is under way.
  const ledAs = (id) => leads.filter((e) => e.agentId === id);
  for (const id of ['wren', 'ash']) {
    assert.strictEqual(ledAs(id).length, 1, `${id} led once and was not started again`);
    const [lead] = ledAs(id);
    assert.ok(lead.exited && !h.pidAlive(lead.process.pid), `${id} ended at its own handoff`);
    assert.ok(!lead.pendingKill, `no kill was scheduled for ${id}`);
  }
  assert.strictEqual(ledAs('example-research-lead').length, 1, 'Rowan led once');
  const [rowan] = ledAs('example-research-lead');
  assert.ok(rowan === entryOf(convo) && !rowan.exited && h.pidAlive(rowan.process.pid), 'no kill fired for Rowan');
  assert.strictEqual(h.internal.convoTransitions.has(convo), false, 'no kill is under way in the conversation');
  const entry = assertHeld(convo, 'example-research-lead', since);
  assert.strictEqual(entry.pendingKill, true, 'its auto-return is pending');
  assert.strictEqual(helpers().runningCount(convo), 4);
  wake('hold-deep');
  // As on main, a resumed parent's hand-back goes to the orchestrator
  // (handleScopeReturn): after Rowan's one-level return to Ash, Ash's goes to
  // Sky. The test below runs the same chain with no helpers and sees the same.
  await waitSwitch(convo, since, 'ash', SKY);
  assert.deepStrictEqual(switchPairs(convo, since), [['example-research-lead', 'ash'], ['ash', SKY]]);
});

// The chain above with no helpers started: its hand-backs are the chain's own.
// By design this passes before helpers existed too. Its sibling above, "with
// helpers on, three handoffs deep, nothing in the chain returns while the
// deepest lead's helpers run, and the hand-backs then return one level at a
// time", runs the same chain and fails there.
test('with no helpers started, the same three-deep chain hands back from Rowan to Ash and then from Ash to Sky', async () => {
  const convo = open('chain-deep');
  h.writeScenario([
    SKY_SILENT,
    { match: { agent: 'ash', promptIncludes: '[SYSTEM: work-continues]' }, turn: [{ text: `All four reviews are in. ${fx.MARKERS.COMPLETE}` }] },
    handoff('sky', 'chain-deep review', 'wren', 'wren brief chain-deep'),
    handoff('wren', 'wren brief chain-deep', 'ash', 'ash brief chain-deep'),
    handoff('ash', 'ash brief chain-deep', 'example-research-lead', 'rowan brief chain-deep'),
    { match: { agent: 'example-research-lead', promptIncludes: 'rowan brief chain-deep' }, turn: [{ text: 'Rowan did the four reviews. <!-- RUNDOCK:CONTINUE -->' }] },
  ]);
  const since = say(convo, 'chain-deep review', 'sky');
  await waitSwitch(convo, since, 'ash', SKY);
  assert.deepStrictEqual(switchPairs(convo, since), [['example-research-lead', 'ash'], ['ash', SKY]]);
  assert.deepStrictEqual(helpersChanged(convo, since), [], 'no helper rows were sent');
  assert.deepStrictEqual(client.messages.slice(since).filter((m) => m.type === 'system' && m.subtype === 'task_started' && m._conversationId === convo), [],
    'no helper started');
});

// A stub that is stopped or killed cannot log the hook's answer for a call
// still held, so these two read each answer as the server gives it.
async function withAnswers(fn) {
  const m = names('answerAgentRequest');
  const original = m.answerAgentRequest;
  const answers = new Map();
  m.answerAgentRequest = async (args) => {
    const answer = await original(args);
    answers.set(args.data.tool_use_id, answer);
    return answer;
  };
  try { return await fn(answers); } finally { m.answerAgentRequest = original; }
}
// `kept` is how each of the six ends: a crash drops the held call's row, and
// the person's Stop all keeps it, every row theirs.
async function closeWhileHeld(prefix, close, kept) {
  const convo = open(prefix);
  const calls = Array.from({ length: 6 }, () => agentCall('Explore'));
  h.writeScenario([helpersRule(`six explorers then ${prefix}`, calls)]);
  await withAnswers(async (answers) => {
    const since = say(convo, `six explorers then ${prefix}`);
    assert.ok(await h.waitUntil(() => answers.size >= 5 && capEvents(convo).some((e) => e.d.outcome === 'held'), { timeout: 20000 }),
      'five started and one is held');
    const held = calls.find((c) => !answers.has(c.id));
    const pid = entryOf(convo).process.pid;
    close(convo);
    assert.ok(await h.waitUntil(() => answers.has(held.id), { timeout: 10000 }), 'the held call was answered');
    assert.deepStrictEqual(answers.get(held.id), { allow: false });
    assert.ok(await h.waitForPidExit(pid), 'the lead ended');
    assert.strictEqual(helpers().runningCount(convo), 0);
    assert.deepStrictEqual(helpers().helperRows(convo), []);
    assert.strictEqual(helpers().helping(convo), false);
    await requestDone(convo, since);
    // Stop sends its own done before the lead's process closes, and the rows
    // its close ends follow, so the last rows are waited for.
    const lastStates = () => { const all = helpersChanged(convo, since); return all.length ? all[all.length - 1].helpers.map((r) => [r.state, r.stoppedBy]) : []; };
    await h.waitUntil(() => lastStates().length === kept.length && lastStates().every(([s]) => s === 'killed'), { timeout: 5000 });
    assert.deepStrictEqual(lastStates(), kept, 'its helpers ended and the held one as it should');
  });
}

// By design this passes as it always has. "a crash ends running rows" shares
// its setup and fails where a crash's rows and the person's are not told apart.
test('close with no helpers', async () => {
  const convo = open('close-none');
  const call = agentCall('Explore');
  h.writeScenario([helpersRule('close with none', [call], { then: [{ untilFile: wakeFile('close-none'), lines: [ended(call)], turn: [{ text: 'It is back.' }] }] })]);
  const since = say(convo, 'close with none');
  await nthResult(convo, since, 1);
  wake('close-none');
  await requestDone(convo, since);
  const pid = entryOf(convo).process.pid;
  const at = client.messages.length;
  entryOf(convo).process.kill('SIGKILL');
  assert.ok(await h.waitForPidExit(pid), 'the lead ended');
  await h.delay(300);
  assert.deepStrictEqual(helpersChanged(convo, at), [], 'the rows that had ended change in nothing');
  assert.deepStrictEqual(helpersChanged(convo, since).pop().helpers.map((r) => r.state), ['completed']);
});

test('a crash ends running rows', async () => {
  const convo = open('close-crash');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  h.writeScenario([helpersRule('a crash then', calls)]);
  const since = say(convo, 'a crash then');
  await rowsWhen(convo, since, (r) => r.length === 2 && r.every((x) => x.state === 'running'), 'both run');
  await nthResult(convo, since, 1);
  entryOf(convo).process.kill('SIGKILL');
  const rows = await rowsWhen(convo, since, (r) => r.length === 2 && r.every((x) => x.state === 'killed'), 'both ended');
  assert.deepStrictEqual(rows.map((r) => 'stoppedBy' in r), [false, false], 'as no one\'s stop');
  const kept = () => (h.internal.loadTranscript(convo) || []).filter((t) => t.type === 'helpers');
  assert.ok(await h.waitUntil(() => kept().length === 1, { timeout: 5000 }), 'the batch is stored');
  assert.deepStrictEqual(kept()[0].rows.map((r) => [r.state, 'stoppedBy' in r]), [['killed', false], ['killed', false]]);
  // The person's Stop all, in a request like it, is theirs.
  const other = open('close-all');
  const theirs = [agentCall('Explore')];
  h.writeScenario([helpersRule('stopped instead', theirs)]);
  const at = say(other, 'stopped instead');
  await nthResult(other, at, 1);
  client.send({ type: 'cancel', conversationId: other, all: true });
  const stoppedAll = await rowsWhen(other, at, (r) => r.length === 1 && r[0].state === 'killed', 'it ended');
  assert.strictEqual(stoppedAll[0].stoppedBy, 'person');
});

test('with helpers on, stopping everyone refuses the lead\'s held calls, ends its helpers and ends the request', async () => {
  names('runningCount', 'helperRows', 'helping');
  await closeWhileHeld('a stop', (convo) => client.send({ type: 'cancel', conversationId: convo, all: true }), Array(6).fill(['killed', 'person']));
});

test('with helpers on, a lead that crashes refuses its held calls, ends its helpers and ends the request', async () => {
  names('runningCount', 'helperRows', 'helping');
  await closeWhileHeld('a crash', (convo) => entryOf(convo).process.kill('SIGKILL'), Array(5).fill(['killed', undefined]));
});

test('with helpers on, the reaper keeps a lead whose helpers run, and reaps it once the request ends', async () => {
  names('runningCount', 'helping');
  const convo = open('hold-reaper');
  const call = agentCall('Explore');
  h.writeScenario([heldRule('wren', 'one explorer for the reaper', [call], 'Started an explorer.', 'hold-reaper')]);
  const since = say(convo, 'one explorer for the reaper');
  await resultFrom(convo, 'wren', since);
  const entry = entryOf(convo);
  // A busy entry is kept before the count is read, so this one is made idle
  // and long idle by hand: only the count can keep it.
  entry.idle = true; entry.idleSince = 1;
  h.internal.reapIdleAgents(Date.now() + 24 * 60 * 60 * 1000);
  assert.strictEqual(entryOf(convo), entry, 'the lead is kept');
  assert.ok(h.pidAlive(entry.process.pid), 'and alive');
  entry.idle = false; entry.idleSince = null;
  wake('hold-reaper');
  await requestDone(convo, since);
  h.internal.reapIdleAgents(Date.now() + 24 * 60 * 60 * 1000);
  assert.strictEqual(entryOf(convo), undefined, 'reaped once the count is zero');
});

test('with helpers on, active_processes gives a lead whose helpers run its helper rows and idle false', async () => {
  names('runningCount', 'activeRow');
  const convo = open('hold-active');
  const call = agentCall('Explore', { description: 'Read the notes' });
  h.writeScenario([heldRule('wren', 'one explorer to list', [call], 'Started an explorer.', 'hold-active')]);
  const since = say(convo, 'one explorer to list');
  await resultFrom(convo, 'wren', since);
  const entry = entryOf(convo);
  // The lead is kept busy already, so it is marked idle by hand: only the
  // count can make the row say otherwise.
  entry.idle = true;
  const other = await h.connect();
  try {
    const { msg } = await other.waitFor((m) => m.type === 'active_processes', { label: 'active_processes' });
    const row = msg.processes.find((p) => p.conversationId === convo);
    assert.ok(row, 'the lead is listed');
    assert.strictEqual(row.idle, false);
    assert.deepStrictEqual(row.helpers, [{ toolUseId: call.id, agent: 'Explore', kind: 'builtin', task: 'Read the notes', state: 'running', step: null, batch: call.id, file: null, lead: 'wren' }]);
  } finally {
    other.close();
    entry.idle = false;
  }
  wake('hold-active');
  await requestDone(convo, since);
});

// Passes on a server without helpers too, by design: the probe reads the
// process map, and a lead whose helpers run stays in it. The sibling that
// fails there is the reaper test above.
test('the idle probe reports the conversation busy while the lead\'s helpers run', async () => {
  const convo = open('hold-probe');
  const call = agentCall('Explore');
  h.writeScenario([heldRule('wren', 'one explorer for the probe', [call], 'Started an explorer.', 'hold-probe')]);
  const since = say(convo, 'one explorer for the probe');
  await resultFrom(convo, 'wren', since);
  await h.delay(200);
  assert.ok(h.internal.chatProcesses.has(convo), 'the lead is in the process map');
  assert.notStrictEqual(h.internal.chatProcesses.size, 0, 'so the probe sees work running');
  wake('hold-probe');
  await requestDone(convo, since);
});

// Passes on a server without helpers too, by design: the probe reads the
// process map, and a lead whose helpers run stays in it. The sibling that
// fails there is the reaper test above, which shares this setup. The helper's
// run is read from the stream's own task lines, which both servers forward.
test('the idle probe server.js registers reports the conversation busy while the lead\'s helpers run, and as it always has once they end', async () => {
  assert.strictEqual(typeof idleProbe, 'function', 'server.js registered an idle probe');
  const convo = open('hold-probe-call');
  const call = agentCall('Explore');
  h.writeScenario([heldRule('wren', 'one explorer the probe is asked about', [call], 'Started an explorer.', 'hold-probe-call')]);
  const since = say(convo, 'one explorer the probe is asked about');
  await resultFrom(convo, 'wren', since);
  const taskLines = (subtype) => client.messages.slice(since)
    .filter((m) => m.type === 'system' && m.subtype === subtype && m._conversationId === convo && m.tool_use_id === call.id);
  assert.ok(await h.waitUntil(() => taskLines('task_started').length === 1, { timeout: 5000 }), 'the helper started');
  await h.delay(200);
  assert.deepStrictEqual(taskLines('task_notification'), [], 'and has not ended');
  assert.strictEqual(idleProbe(), false, 'busy while the helper runs');
  wake('hold-probe-call');
  await requestDone(convo, since);
  await h.delay(200);
  assert.strictEqual(idleProbe(), false, 'busy while the lead stays after its request, as for any process');
  h.internal.reapIdleAgents(Date.now() + 24 * 60 * 60 * 1000);
  assert.strictEqual(entryOf(convo), undefined, 'the lead was reaped');
  assert.deepStrictEqual([...h.internal.chatProcesses.keys()], [], 'nothing else runs');
  assert.strictEqual(idleProbe(), true, 'idle once nothing runs');
});

// ---------------------------------------------------------------------------
// Spawn settings: the depth limit and SendMessage refused, for conversations only
// ---------------------------------------------------------------------------
const spawnsOf = (convo) => h.readInvocations().filter((i) => i.env.RUNDOCK_CONVO_ID === convo);
const disallowedOf = (inv) => { const at = inv.argv.indexOf('--disallowed-tools'); return at >= 0 ? inv.argv[at + 1] : null; };
function assertHelperSettings(inv) {
  assert.strictEqual(inv.env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, '1', `${inv.agent}: the depth limit`);
  assert.ok((disallowedOf(inv) || '').split(',').includes('SendMessage'), `${inv.agent}: SendMessage is refused: ${disallowedOf(inv)}`);
}

test('with helpers on, every conversation spawn carries the depth limit and refuses SendMessage', async () => {
  const convo = open('spawn-settings');
  h.writeScenario([
    SKY_SILENT,
    { match: { agent: 'wren', promptIncludes: '[SYSTEM: work-continues]' }, turn: [{ text: `Finished. ${fx.MARKERS.COMPLETE}` }] },
    handoff('wren', 'spawn settings start', 'ash', 'ash brief spawn settings'),
    { match: { agent: 'ash', promptIncludes: 'ash brief spawn settings' }, turn: [{ text: 'My part is done. <!-- RUNDOCK:CONTINUE -->' }] },
  ]);
  const since = say(convo, 'spawn settings start');
  await waitSwitch(convo, since, 'wren', SKY);
  assert.ok(await h.waitUntil(() => spawnsOf(convo).some((i) => i.agent === 'sky'), { timeout: 20000 }), 'sky was started');
  const spawned = spawnsOf(convo);
  assert.deepStrictEqual(spawned.map((i) => i.agent), ['wren', 'ash', 'wren', 'sky'],
    'the person\'s chat, the handoff, the parent resumed and the orchestrator handed back to');
  const notes = h.internal.getDisallowedTools();
  for (const inv of spawned) {
    assertHelperSettings(inv);
    assert.strictEqual(disallowedOf(inv), `${notes},SendMessage`, `${inv.agent}: the workspace's own list is kept`);
  }
});

test('with helpers on, a lead started again after a loop guard carries the depth limit and refuses SendMessage', async () => {
  const convo = open('spawn-loop');
  h.writeScenario([
    handoff('wren', 'ash returned because the request was outside their scope', 'ash', 'ash brief spawn loop again'),
    handoff('wren', 'spawn loop start', 'ash', 'ash brief spawn loop'),
    { match: { agent: 'ash', promptIncludes: 'ash brief spawn loop' }, turn: [{ text: `Not mine. ${fx.MARKERS.RETURN}` }] },
  ]);
  const since = say(convo, 'spawn loop start');
  await client.waitFor((m) => m.type === 'assistant' && m._conversationId === convo && m.message
    && typeof m.message.content === 'string' && m.message.content.includes('has already completed this task'), { since, timeout: 20000, label: 'the loop guard' });
  assert.ok(await h.waitUntil(() => spawnsOf(convo).filter((i) => i.agent === 'wren').length >= 3, { timeout: 10000 }), 'wren was started again');
  const spawned = spawnsOf(convo);
  assert.deepStrictEqual(spawned.map((i) => i.agent), ['wren', 'ash', 'wren', 'wren'],
    'the person\'s chat, the handoff, the parent resumed and the parent started again');
  for (const inv of spawned) assertHelperSettings(inv);
});

test('with helpers on, a Code-mode spawn, which refuses nothing else, still refuses SendMessage', async () => {
  const convo = open('spawn-code');
  let since = client.messages.length;
  client.send({ type: 'set_workspace_mode', mode: 'code' });
  await client.waitFor((m) => m.type === 'workspace_mode_changed' && m.mode === 'code', { since, label: 'code mode' });
  try {
    h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'spawn in code mode' }, turn: [{ text: 'Done in code mode.' }] }]);
    await turnDone(convo, say(convo, 'spawn in code mode'));
    const spawned = spawnsOf(convo);
    assert.strictEqual(spawned.length, 1);
    assert.strictEqual(spawned[0].env.RUNDOCK_CODE_MODE, '1', 'the workspace is in Code mode');
    assert.strictEqual(disallowedOf(spawned[0]), 'SendMessage');
    assertHelperSettings(spawned[0]);
  } finally {
    since = client.messages.length;
    client.send({ type: 'set_workspace_mode', mode: 'notes' });
    await client.waitFor((m) => m.type === 'workspace_mode_changed' && m.mode === 'notes', { since, label: 'back to notes' });
  }
});

// A HELPER'S OWN AGENT CALL, AS IT REACHES RUNDOCK. Claude Code isn't run in
// CI, so the call is built from the PreToolUse payload Claude Code 2.1.318 was
// measured giving a subagent's call (test/fixtures/subagent-hook-payload.json):
// every field as measured, with only tool_name and tool_input made an Agent
// call and a tool_use_id of its own. The session is the lead's, as the
// measured subagent's was its parent's, so the stub gives its own. While the
// lead's helper runs, the stub writes the call as that helper's lines and puts
// it to Rundock's real hook from the lead's own process, with the lead's
// environment and token, as the runtime runs a helper's hooks; a call the
// hook allowed it would start with task_started.
const SUBAGENT_PAYLOAD = path.join(__dirname, '..', 'fixtures', 'subagent-hook-payload.json');
const FROM_HELPER = "Helpers can't start helpers. Do this part yourself, and say in your report what you would have handed on.";
test('with helpers on, a running helper\'s Agent call, as Claude Code sends a subagent\'s, is refused through the hook and starts nothing', async () => {
  const m = names('runningCount', 'helperRows');
  const measured = JSON.parse(fs.readFileSync(SUBAGENT_PAYLOAD, 'utf8'));
  assert.strictEqual(measured.runtime, 'Claude Code 2.1.318', 'the payload as that runtime gave it');
  assert.strictEqual(measured.subagent.session_id, measured.parent.session_id, 'a subagent\'s call carries its parent\'s session');
  const { tool_name: measuredTool, tool_input: measuredInput, tool_use_id: measuredId, session_id: measuredSession, ...fields } = measured.subagent;
  assert.ok(measuredTool && measuredInput && measuredId && measuredSession, 'the measured call has the fields replaced here');
  assert.strictEqual(fields.cwd, '<workspace>', 'the measured cwd is the workspace');
  const extra = { ...fields, cwd: h.workspaceDir };
  const convo = open('depth-hook');
  const helper = agentCall(fields.agent_type);
  const nested = agentCall('ash', { description: 'Draft the summary', prompt: 'Draft it.' });
  const nestFile = path.join(h.workspaceDir, `nest-${helper.id}`);
  h.writeScenario([{
    match: { agent: 'wren', promptIncludes: 'a helper that calls a teammate' }, helpers: true, running: true, finishOn: {},
    turn: [{ text: 'Started a helper.' }, { agentTool: helper.input, id: helper.id }],
    then: [
      {
        untilFile: nestFile,
        lines: [...fx.toolUseFlow('Agent', nested.input, 1, nested.id), fx.messageStop()].map((e) => fx.helperLine(e, helper.id)),
        helperCalls: [{ id: nested.id, input: nested.input, parent: helper.id, extra }],
      },
      { untilFile: wakeFile('depth-hook'), lines: [ended(helper)], turn: [{ text: 'The helper reported back.' }] },
    ],
  }]);
  const since = say(convo, 'a helper that calls a teammate');
  await nthResult(convo, since, 1);
  const taskStarted = (id) => client.messages.slice(since)
    .filter((x) => x.type === 'system' && x.subtype === 'task_started' && x._conversationId === convo && x.tool_use_id === id);
  assert.ok(await h.waitUntil(() => taskStarted(helper.id).length === 1, { timeout: 5000 }), 'the helper started');
  await h.delay(200);
  const lead = entryOf(convo);
  const [spawn] = spawnsOf(convo);
  assert.strictEqual(spawn.env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, '1', 'the lead and its helpers run with the depth limit');
  assert.strictEqual(m.runningCount(convo), 1, 'one helper runs');
  const known = m.helperRows(convo);
  const from = client.messages.length;

  fs.writeFileSync(nestFile, '');
  assert.ok(await h.waitUntil(() => hookAnswer(nested.id), { timeout: 20000 }), 'the helper\'s call reached the hook');
  const logged = h.readHookAnswers().find((a) => a.toolUseId === nested.id);
  assert.strictEqual(logged.pid, lead.process.pid, 'from the lead\'s own process');
  assert.strictEqual(logged.tool, 'Agent');
  assert.strictEqual(logged.subagent, fields.agent_id, 'carrying the measured agent_id');
  assert.deepStrictEqual(hookAnswer(nested.id), refusedAnswer(FROM_HELPER), 'refused with the reason helpers can\'t start helpers');
  await h.delay(300);
  assert.strictEqual(m.runningCount(convo), 1, 'the count is unchanged');
  assert.deepStrictEqual(m.helperRows(convo), known, 'the rows are unchanged');
  assert.deepStrictEqual(helpersChanged(convo, from), [], 'no rows were sent to the page');
  assert.deepStrictEqual(taskStarted(nested.id), [], 'no task_started for it');
  assert.deepStrictEqual(agentCards(convo, since), [], 'no card');
  assert.strictEqual(spawnsOf(convo).filter((i) => i.agent === 'ash').length, 0, 'nothing was handed over');

  wake('depth-hook');
  await requestDone(convo, since);
  assert.strictEqual(m.runningCount(convo), 0);
});

// ---------------------------------------------------------------------------
// What each helper leaves: its report, its time and its tokens
// ---------------------------------------------------------------------------

// The last rows the page was sent once the lead's turn has ended. A helper
// that finishes at once ends, and reports, before the turn's result.
async function rowsAfterTurn(convo, since) {
  await turnDone(convo, since);
  const all = helpersChanged(convo, since);
  assert.ok(all.length, 'helpers_changed was sent');
  return all[all.length - 1].helpers;
}
const REPORT = 'Three notes cover it.\n\n**bold**, [a](javascript:alert(1)) and <img src=x onerror=alert(1)>';

test('with helpers on, a foreground helper\'s report is the lead\'s tool_result for its call, with the time and tokens its notification counted', async () => {
  names('readLeadResult');
  const convo = open('leaves-fore');
  const call = agentCall('Explore');
  h.writeScenario([{
    match: { agent: 'wren', promptIncludes: 'one explorer reports' }, helpers: true,
    reports: { [call.id]: REPORT }, usage: { [call.id]: { total_tokens: 12410, tool_uses: 3, duration_ms: 70000 } },
    turn: [{ text: 'Starting it.' }, { agentTool: call.input, id: call.id }],
  }]);
  const since = say(convo, 'one explorer reports');
  const row = rowOf(await rowsAfterTurn(convo, since), call);
  assert.deepStrictEqual([row.state, row.report, row.durationMs, row.tokens], ['completed', REPORT, 70000, 12410]);
});

test('with helpers on, a report in two text blocks is their text joined by a blank line', async () => {
  names('readLeadResult');
  const convo = open('leaves-blocks');
  const call = agentCall('Explore');
  h.writeScenario([{
    match: { agent: 'wren', promptIncludes: 'two block report' }, helpers: true,
    reports: { [call.id]: [{ type: 'text', text: 'First part.' }, { type: 'image', source: {} }, { type: 'text', text: 'Second part.' }] },
    turn: [{ agentTool: call.input, id: call.id }],
  }]);
  const since = say(convo, 'two block report');
  assert.strictEqual(rowOf(await rowsAfterTurn(convo, since), call).report, 'First part.\n\nSecond part.');
});

test('with helpers on, a background helper\'s report is its notification\'s summary, never the launch words its tool_result carried', async () => {
  names('readLeadResult');
  const convo = open('leaves-back');
  const call = agentCall('Explore', { background: true });
  h.writeScenario([helpersRule('one explorer in the background', [call], {
    reports: { [call.id]: 'Found it in the second file.' }, usage: { [call.id]: { total_tokens: 8800, tool_uses: 2, duration_ms: 42000 } },
  })]);
  const since = say(convo, 'one explorer in the background');
  await nthResult(convo, since, 1);
  assert.ok(client.messages.slice(since).some((m) => m.type === 'user' && m._conversationId === convo
    && JSON.stringify(m.message).includes('Async agent launched')), 'the launch words reached the lead');
  finishHelper(call.id);
  const row = rowOf(await rowsWhen(convo, since, (r) => rowOf(r, call) && rowOf(r, call).state === 'completed', 'the helper ended'), call);
  assert.deepStrictEqual([row.report, row.durationMs, row.tokens], ['Found it in the second file.', 42000, 8800]);
});

test('with helpers on, a row with no report and no counts has a null report and null tokens, never 0', async () => {
  names('readLeadResult');
  const convo = open('leaves-none');
  const call = agentCall('Plan');
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'a planner with nothing' }, helpers: true, turn: [{ agentTool: call.input, id: call.id }] }]);
  const since = say(convo, 'a planner with nothing');
  const row = rowOf(await rowsAfterTurn(convo, since), call);
  assert.strictEqual(row.state, 'completed');
  assert.deepStrictEqual([row.report, row.tokens], [null, null]);
});

test('with helpers on, a notification with no usage takes the time and tokens of the helper\'s last task_progress', async () => {
  names('readLeadResult');
  const convo = open('leaves-progress');
  const call = agentCall('Explore');
  const progress = (n) => fx.taskProgress({ taskId: `task_${call.id}`, toolUseId: call.id, usage: { total_tokens: n, tool_uses: 1, duration_ms: n * 10 } });
  h.writeScenario([helpersRule('an explorer with progress', [call], { then: [{ lines: [progress(400), progress(512)] }] })]);
  const since = say(convo, 'an explorer with progress');
  assert.ok(await h.waitUntil(() => client.messages.slice(since).filter((m) => m.subtype === 'task_progress' && m._conversationId === convo).length >= 2,
    { timeout: 20000 }), 'both progress lines arrived');
  finishHelper(call.id);
  const row = rowOf(await rowsWhen(convo, since, (r) => rowOf(r, call) && rowOf(r, call).state === 'completed', 'the helper ended'), call);
  assert.deepStrictEqual([row.durationMs, row.tokens], [5120, 512]);
});

test('with helpers on, a helper whose runtime counted no time is timed by the server\'s clock, from its start to its end', async () => {
  names('readLeadResult');
  const convo = open('leaves-clock');
  const call = agentCall('Explore');
  h.writeScenario([helpersRule('an explorer on the clock', [call])]);
  const asked = Date.now();
  const since = say(convo, 'an explorer on the clock');
  await rowsWhen(convo, since, (r) => rowOf(r, call), 'the helper started');
  await h.delay(400);
  finishHelper(call.id);
  const row = rowOf(await rowsWhen(convo, since, (r) => rowOf(r, call) && rowOf(r, call).state === 'completed', 'the helper ended'), call);
  // It started after it was asked for and has ended by now, however slow the
  // machine is.
  const most = Date.now() - asked;
  assert.ok(Number.isSafeInteger(row.durationMs) && row.durationMs >= 380 && row.durationMs <= most, `timed ${row.durationMs} ms, at least 380 and at most ${most}`);
  assert.strictEqual(row.tokens, null, 'and no tokens');
});

test('with helpers on, the lead\'s tool_result for another tool sets nothing, and reaches the page as before', async () => {
  names('readLeadResult');
  const convo = open('leaves-other');
  const call = agentCall('Explore');
  const other = fx.leadToolResult(`toolu_stream_read_${++seq}`, 'Not a helper\'s report.');
  h.writeScenario([helpersRule('an explorer beside a read', [call], { then: [{ lines: [other] }] })]);
  const since = say(convo, 'an explorer beside a read');
  const forwarded = () => client.messages.slice(since).find((m) => m.type === 'user' && m._conversationId === convo);
  assert.ok(await h.waitUntil(forwarded, { timeout: 20000 }), 'the line reached the page');
  const { _agent, _conversationId, _processId, ...line } = forwarded();
  assert.deepStrictEqual(line, other, 'unchanged');
  finishHelper(call.id);
  const row = rowOf(await rowsWhen(convo, since, (r) => rowOf(r, call) && rowOf(r, call).state === 'completed', 'the helper ended'), call);
  assert.strictEqual(row.report, null, 'the helper reported nothing');
});

// ---------------------------------------------------------------------------
// The record: each batch kept once, where its panel sat
// ---------------------------------------------------------------------------

// The transcript as the order of what it stores: each record by its batch,
// each turn by its words without the tool summary in front of them.
const { stripToolSummaryPrefix } = require('../../lib/store/transcripts.js');
const storedOrder = (convo) => (h.internal.loadTranscript(convo) || [])
  .map((t) => (t.type === 'helpers' ? `helpers:${t.batch}` : `${t.role}:${stripToolSummaryPrefix(t.text || '').trim()}`));
const recordsOf = (convo) => (h.internal.loadTranscript(convo) || []).filter((t) => t.type === 'helpers');

test('with helpers on, a foreground batch is kept once, directly after the lead\'s message that started it', async () => {
  const m = names('transcriptMark', 'turnStored', 'answerAgentRequest');
  const convo = open('record-fore');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  h.writeScenario([{
    match: { agent: 'wren', promptIncludes: 'two that report back' }, helpers: true,
    reports: { [calls[0].id]: 'Explored.', [calls[1].id]: 'Planned.' },
    turn: [{ text: 'Both reported back.' }, ...calls.map((c) => ({ agentTool: c.input, id: c.id }))],
  }, { match: { agent: 'wren', promptIncludes: 'and then' }, turn: [{ text: 'Next part.' }] }]);
  // Each helper reports and ends as soon as its call is answered, so both
  // answers wait until the page has shown both rows running: then both ran at
  // once, however the two calls interleave.
  const original = m.answerAgentRequest;
  let answerBoth;
  const bothSeen = new Promise((resolve) => { answerBoth = resolve; });
  m.answerAgentRequest = async (args) => {
    const answer = await original(args);
    await bothSeen;
    return answer;
  };
  const since = say(convo, 'two that report back');
  try {
    await rowsWhen(convo, since, (r) => r.length === 2 && r.every((x) => x.state === 'running'), 'both run at once');
  } finally {
    m.answerAgentRequest = original;
    answerBoth();
  }
  await requestDone(convo, since);
  await turnDone(convo, say(convo, 'and then'));
  assert.deepStrictEqual(storedOrder(convo), ['user:two that report back', 'agent:Both reported back.', `helpers:${calls[0].id}`, 'user:and then', 'agent:Next part.']);
  const [record] = recordsOf(convo);
  assert.deepStrictEqual([record.role, record.agent, record.text, record.runtime, record.most], ['system', 'wren', '', 'claude', 2]);
  // Rows join in the order their calls are answered, which the runtime does
  // not fix, so they are compared by agent.
  assert.deepStrictEqual(record.rows.map((r) => [r.agent, r.kind, r.state, r.report]).sort(), [['Explore', 'builtin', 'completed', 'Explored.'], ['Plan', 'builtin', 'completed', 'Planned.']]);
});

test('with helpers on, a background batch whose lead is woken twice is kept after its starting message and before both later replies', async () => {
  names('transcriptMark', 'turnStored');
  const convo = open('record-back');
  const calls = [agentCall('Explore', { background: true }), agentCall('Explore', { background: true })];
  h.writeScenario([helpersRule('two in the background, two wakes', calls, {
    reports: { [calls[0].id]: 'First found.', [calls[1].id]: 'Second found.' },
    then: [{ untilFile: wakeFile('back-1'), turn: [{ text: 'One reported.' }] }, { untilFile: wakeFile('back-2'), turn: [{ text: 'Both reported.' }] }],
  })]);
  const since = say(convo, 'two in the background, two wakes');
  await nthResult(convo, since, 1);
  finishHelper(calls[0].id);
  wake('back-1');
  await nthResult(convo, since, 2);
  finishHelper(calls[1].id);
  await rowsWhen(convo, since, (r) => r.length === 2 && r.every((x) => x.state === 'completed'), 'both ended');
  wake('back-2');
  await requestDone(convo, since);
  assert.deepStrictEqual(storedOrder(convo), ['user:two in the background, two wakes', 'agent:Starting these.', `helpers:${calls[0].id}`, 'agent:One reported.', 'agent:Both reported.']);
  assert.deepStrictEqual(recordsOf(convo)[0].rows.map((r) => r.report).sort(), ['First found.', 'Second found.']);
});

test('with helpers on, a lead that closes mid-batch leaves one record, its rows as they ended', async () => {
  names('transcriptMark', 'turnStored');
  const convo = open('record-close');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  h.writeScenario([helpersRule('two then a crash', calls, { reports: { [calls[0].id]: 'Got there.' } })]);
  const since = say(convo, 'two then a crash');
  await nthResult(convo, since, 1);
  finishHelper(calls[0].id);
  await rowsWhen(convo, since, (r) => rowOf(r, calls[0]) && rowOf(r, calls[0]).report === 'Got there.', 'the first reported');
  const pid = entryOf(convo).process.pid;
  entryOf(convo).process.kill('SIGKILL');
  assert.ok(await h.waitForPidExit(pid), 'the lead ended');
  assert.ok(await h.waitUntil(() => recordsOf(convo).length > 0, { timeout: 10000 }), 'the batch was kept');
  await h.delay(200);
  // Compared by agent, as above: the Explore call is the one finished here.
  assert.deepStrictEqual(recordsOf(convo).map((r) => r.rows.map((x) => [x.agent, x.state, x.report]).sort()), [[['Explore', 'completed', 'Got there.'], ['Plan', 'killed', null]]]);
  const order = storedOrder(convo);
  assert.strictEqual(order[order.indexOf('agent:Starting these.') + 1], `helpers:${calls[0].id}`, `after the lead's message: ${JSON.stringify(order)}`);
});

test('with helpers on, two batches in one request are two records, each after its own message', async () => {
  names('transcriptMark', 'turnStored');
  const convo = open('record-two');
  const first = agentCall('Explore', { background: true });
  const second = { id: `toolu_stream_second_${++seq}` };
  const taskOf = (id) => `task_${id}`;
  h.writeScenario([helpersRule('two batches one request', [first], {
    reports: { [first.id]: 'First batch done.' },
    turn: [{ text: 'First batch.' }, { agentTool: first.input, id: first.id }],
    then: [
      { untilFile: wakeFile('two-b'), lines: [fx.taskStarted({ taskId: taskOf(second.id), toolUseId: second.id, description: 'More', subagentType: 'Plan' })], turn: [{ text: 'Second batch.' }] },
      { untilFile: wakeFile('two-c'), lines: [fx.taskNotification({ taskId: taskOf(second.id), toolUseId: second.id }), fx.leadToolResult(second.id, 'Second batch done.')], turn: [{ text: 'All in.' }] },
    ],
  })]);
  const since = say(convo, 'two batches one request');
  await nthResult(convo, since, 1);
  wake('two-b');
  await nthResult(convo, since, 2);
  finishHelper(first.id);
  await rowsWhen(convo, since, (r) => rowOf(r, first) && rowOf(r, first).state === 'completed', 'the first batch ended');
  wake('two-c');
  await requestDone(convo, since);
  assert.deepStrictEqual(storedOrder(convo), ['user:two batches one request', 'agent:First batch.', `helpers:${first.id}`, 'agent:Second batch.', `helpers:${second.id}`, 'agent:All in.']);
  assert.deepStrictEqual(recordsOf(convo).map((r) => r.rows[0].report), ['First batch done.', 'Second batch done.']);
});

// Saves a routine on Wren's file, so it runs last.
test('with helpers on, a routine run sets no depth limit and keeps the workspace\'s own list, where a conversation spawn sets the limit', async () => {
  assert.strictEqual(h.internal.getSpawnEnv(h.freshConvoId('spawn-env'), 'wren').CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, '1', 'a conversation spawn has the limit');
  assert.strictEqual(h.internal.getSpawnEnv(null, 'a-run-token').CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, undefined, 'a routine\'s spawn env has none');
  const name = 'Spawn check';
  const since = client.messages.length;
  client.send({ type: 'save_routine', agentId: 'wren', routine: { name, schedule: 'every day at 07:00', prompt: 'routine spawn check', runOn: 'local' } });
  await client.waitFor((m) => m.type === 'routine_saved' && m.name === name, { since, label: 'the routine saved' });
  h.writeScenario([{ match: { promptIncludes: 'routine spawn check' }, turn: [{ text: 'Checked.' }] }]);
  client.send({ type: 'run_routine_now', agentId: 'wren', name, occurrence: 0 });
  const runsDir = path.join(h.workspaceDir, '.rundock', 'runs');
  const record = () => (fs.existsSync(runsDir) ? fs.readdirSync(runsDir) : []).filter((n) => n.endsWith('.json'))
    .map((n) => JSON.parse(fs.readFileSync(path.join(runsDir, n), 'utf-8'))).find((r) => r.routine === name);
  assert.ok(await h.waitUntil(() => { const r = record(); return r && r.status !== 'running'; }, { timeout: 15000 }), 'the run ended');
  const inv = h.readInvocations().find((i) => i.argv.includes(record().sessionId));
  assert.ok(inv, 'the run\'s spawn was recorded');
  assert.strictEqual(inv.env.RUNDOCK_CONVO_ID, null, 'it has no conversation');
  assert.strictEqual(inv.env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, null, 'no depth limit');
  assert.strictEqual(disallowedOf(inv), h.internal.getDisallowedTools(), 'its list is the workspace mode\'s own, without SendMessage');
});

// ---------------------------------------------------------------------------
// A call Claude Code refuses after the hook allowed it
// ---------------------------------------------------------------------------

// A call that is allowed and never starts, and the error the lead reads for it.
const NEVER = path.join(__dirname, 'never-written');
const refusedLine = (call) => fx.leadToolResult(call.id, 'The call was refused.', true);
const rowStates = (convo) => helpers().helperRows(convo).map((r) => [r.toolUseId, r.state]);

test('a refused start releases the turn', async () => {
  const convo = open('refused-turn');
  const call = agentCall('Explore');
  h.writeScenario([helpersRule('refused after', [call], { startOn: { [call.id]: NEVER },
    then: [{ untilFile: wakeFile('refused-turn'), lines: [refusedLine(call)], turn: [{ text: 'It could not start.' }] }] })]);
  const since = say(convo, 'refused after');
  await nthResult(convo, since, 1);
  await h.delay(300);
  assert.deepStrictEqual([helpers().runningCount(convo), doneCount(convo, since)], [1, 0], 'its result is held while the call is counted');
  wake('refused-turn');
  await nthResult(convo, since, 2);
  await requestDone(convo, since);
  assert.strictEqual(doneCount(convo, since), 1, 'the next result sends done');
  assert.deepStrictEqual(helpersChanged(convo, since).pop().helpers, [], 'and the page has no row for it');
});

test('a refused start lets a held kill act', async () => {
  const convo = open('refused-kill');
  const call = agentCall('Explore');
  h.writeScenario([SKY_SILENT, { ...helpersRule('refused kill', [call], { startOn: { [call.id]: NEVER },
    then: [{ untilFile: wakeFile('refused-kill'), lines: [refusedLine(call)], turn: [{ text: 'It could not start.' }] }] }),
    turn: [{ text: `Started an explorer. ${fx.MARKERS.COMPLETE}` }, { agentTool: call.input, id: call.id }] }]);
  const since = say(convo, 'refused kill');
  await resultFrom(convo, 'wren', since);
  await h.delay(800);
  const entry = assertHeld(convo, 'wren', since);
  assert.strictEqual(entry.pendingKill, true, 'its kill is pending');
  wake('refused-kill');
  await waitSwitch(convo, since, 'wren', SKY);
});

test('an error after the start', async () => {
  const convo = open('refused-started');
  const [ran, never] = [agentCall('Explore'), agentCall('Plan')];
  h.writeScenario([helpersRule('error after start', [ran, never], { startOn: { [never.id]: NEVER },
    then: [{ untilFile: wakeFile('refused-started'), lines: [refusedLine(ran), refusedLine(never)] }] })]);
  const since = say(convo, 'error after start');
  await nthResult(convo, since, 1);
  assert.ok(await h.waitUntil(() => client.messages.slice(since).some((m) => m.subtype === 'task_started' && m.tool_use_id === ran.id), { timeout: 20000 }), 'one started');
  wake('refused-started');
  await rowsWhen(convo, since, (r) => r.length === 1, 'the one that never started goes');
  assert.deepStrictEqual(rowStates(convo), [[ran.id, 'running']], 'the one that started still runs');
  finishHelper(ran.id);
  await rowsWhen(convo, since, (r) => r.length === 1 && r[0].state === 'completed', 'and ends as it did');
});

test('a refused call the person stopped', async () => {
  const convo = open('refused-stopped');
  const [theirs, other] = [agentCall('Explore'), agentCall('Plan')];
  h.writeScenario([helpersRule('refused and stopped', [theirs, other], { startOn: { [theirs.id]: NEVER },
    then: [{ untilFile: wakeFile('refused-stopped'), lines: [refusedLine(theirs)] }] })]);
  const since = say(convo, 'refused and stopped');
  await nthResult(convo, since, 1);
  client.send({ type: 'stop_helper', conversationId: convo, toolUseId: theirs.id });
  client.send({ type: 'get_conversations' });
  await client.waitFor((m) => m.type === 'conversations', { since, timeout: 10000, label: 'the stop was handled' });
  wake('refused-stopped');
  const rows = await rowsWhen(convo, since, (r) => r.some((x) => x.toolUseId === theirs.id && x.state === 'killed'), 'it ended');
  assert.strictEqual(rowOf(rows, theirs).stoppedBy, 'person', 'as theirs');
  assert.strictEqual(helpers().runningCount(convo), 1, 'and leaves the count');
  finishHelper(other.id);
});

test('the next call after a refused start', async () => {
  const convo = open('refused-next');
  const [never, again, ran] = [agentCall('Explore'), agentCall('Explore'), agentCall('Plan')];
  h.writeScenario([
    helpersRule('refused first', [never, ran], { startOn: { [never.id]: NEVER }, then: [{ lines: [refusedLine(never)] }] }),
    helpersRule('asked again', [again]),
  ]);
  const since = say(convo, 'refused first');
  await rowsWhen(convo, since, (r) => r.length === 1 && r[0].toolUseId === ran.id, 'the refused one goes');
  await nthResult(convo, since, 1);
  say(convo, 'asked again');
  const rows = await rowsWhen(convo, since, (r) => r.length === 2, 'the next call for that work');
  assert.deepStrictEqual(rows.map((r) => [r.toolUseId, r.state]), [[ran.id, 'running'], [again.id, 'running']], 'is placed as any call is');
  // The row is listed before the stub has written the hook's answer.
  assert.ok(await h.waitUntil(() => hookAnswer(again.id), { timeout: 20000 }), 'it was answered');
  assert.deepStrictEqual(hookAnswer(again.id), allowedAnswer(false));
  for (const c of [again, ran]) finishHelper(c.id);
});

test('no release without an error', async () => {
  const convo = open('refused-none');
  const [quiet, never] = [agentCall('Explore'), agentCall('Plan')];
  h.writeScenario([helpersRule('not an error', [quiet, never], { startOn: { [quiet.id]: NEVER, [never.id]: NEVER },
    then: [{ untilFile: wakeFile('refused-none'), lines: [fx.leadToolResult(quiet.id, 'Launched.'), refusedLine(never)] }] })]);
  const since = say(convo, 'not an error');
  await nthResult(convo, since, 1);
  wake('refused-none');
  await rowsWhen(convo, since, (r) => r.length === 1, 'the error releases its own call');
  assert.deepStrictEqual(rowStates(convo), [[quiet.id, 'running']], 'and the other is still counted');
  h.reapConvo(convo);
  const rows = await rowsWhen(convo, since, (r) => r.length === 1 && r[0].state === 'killed', 'the lead\'s close releases it');
  assert.strictEqual('stoppedBy' in rows[0], false);
  assert.strictEqual(helpers().runningCount(convo), 0);
});
