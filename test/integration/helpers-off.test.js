'use strict';
// HELPERS OFF: EVERYTHING AS IT WAS.
//
// Helpers sit behind one module attribute, turned off here before the server
// starts and put back once these tests have run. While it is off, a
// lead's Agent calls never reach Rundock's permission hook, one teammate call
// hands over, two hand over to the first and name the second back as not run,
// and the fields a helper's hook request carries change nothing. Most tests
// here pass before helpers existed too, by design: each says so, and names
// the test in this file that does not.
//
// The team: Wren leads; Ash and Rowan (agent name example-research-lead)
// report to Wren. Fern leads on Codex, whose turns can start helpers of their
// own on the app-server.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/harness.js');
const { agentFile, makeWorkspace } = require('../helpers/workspace.js');
const { MARKERS } = require('../fixtures/stream-json.js');
const { ask, bash } = require('../helpers/permission-route.js');

const HELPERS = path.join(__dirname, '..', '..', 'lib', 'delegation', 'helpers.js');
function helpers() {
  assert.ok(fs.existsSync(HELPERS), 'lib/delegation/helpers.js exists');
  return require(HELPERS);
}
const scaffold = () => require('../../lib/workspace/scaffold.js').scaffoldWorkspace(h.workspaceDir);

let client;
let shipped;
before(async () => {
  if (fs.existsSync(HELPERS)) {
    shipped = helpers().HELPERS_ENABLED;
    helpers().HELPERS_ENABLED = false;
  }
  await h.boot({
    agents: {
      wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 1 }),
      ash: agentFile({ name: 'ash', displayName: 'Ash', order: 2, reportsTo: 'wren' }),
      'example-research-lead': agentFile({ name: 'example-research-lead', displayName: 'Rowan', order: 3, reportsTo: 'wren' }),
      fern: agentFile({ name: 'fern', displayName: 'Fern', role: 'Lead', order: 4, runtime: 'codex', body: 'You are Fern.' }),
    },
  });
  h.internal.stopScheduler();
  client = await h.connect();
});
const opened = new Set();
afterEach(() => {
  for (const convo of opened) h.reapConvo(convo);
  opened.clear();
});
after(async () => {
  for (const m of client.messages.filter((x) => x.type === 'control_request')) {
    client.send({ type: 'permission_response', requestId: m.request_id, conversationId: m._conversationId || '', allow: false, card: true });
  }
  await h.delay(200);
  for (const { pid } of h.readInvocations()) {
    try { process.kill(pid, 'SIGKILL'); } catch (e) { /* already ended */ }
  }
  await h.shutdown();
  if (fs.existsSync(HELPERS)) helpers().HELPERS_ENABLED = shipped;
});

function open(prefix) {
  const convo = h.freshConvoId(prefix);
  opened.add(convo);
  return convo;
}
let seq = 0;
function agentCall(type) {
  const n = ++seq;
  return { id: `toolu_off_${String(type).replace(/[^a-z]/gi, '')}_${n}`, input: { subagent_type: type, description: `${type} part ${n}`, prompt: `Brief number ${n} for ${type}.` } };
}
const say = (convo, words) => {
  const since = client.messages.length;
  client.send({ type: 'chat', conversationId: convo, agent: 'wren', content: words });
  return since;
};
const turnDone = (convo, since) => client.waitForEvent('system', 'done', convo, { since, timeout: 20000 });
const invocations = (agent, convo) => h.readInvocations().filter((i) => i.agent === agent && i.env.RUNDOCK_CONVO_ID === convo);
const agentHookAnswers = (ids) => h.readHookAnswers().filter((a) => ids.includes(a.toolUseId));

// The PreToolUse entries the workspace's settings give the runtime, and the
// ones of them that would send an Agent call to a hook.
function preToolUse() {
  const file = path.join(h.workspaceDir, '.claude', 'settings.local.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')).hooks.PreToolUse;
}
const agentEntries = () => preToolUse().filter((e) => {
  try { return new RegExp(`^(?:${e.matcher})$`).test('Agent'); } catch (err) { return e.matcher === 'Agent'; }
});

// By design this passes before helpers existed too. Its sibling, "the switch
// is read when it is used ...", fails without helpers.
test('with helpers off, the workspace settings send no Agent call to the hook', () => {
  assert.ok(preToolUse().length > 0, 'the settings have their PreToolUse entries');
  assert.deepStrictEqual(agentEntries(), [], 'no entry matches Agent');
});

// By design this passes before helpers existed too. Its sibling, "the switch
// is read when it is used ...", fails without helpers.
test('with helpers off, one teammate call hands over to that teammate', async () => {
  const convo = open('off-one');
  const ash = agentCall('ash');
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: 'off one teammate' }, turn: [{ agentTool: ash.input, id: ash.id }] },
    { match: { agent: 'ash', promptIncludes: ash.input.prompt }, turn: [{ text: `Done. ${MARKERS.COMPLETE}` }] },
  ]);
  say(convo, 'off one teammate');
  assert.ok(await h.waitUntil(() => invocations('ash', convo).length === 1, { timeout: 15000 }), 'Ash took over');
  assert.deepStrictEqual(agentHookAnswers([ash.id]), [], 'the call never reached the hook');
});

// By design this passes before helpers existed too. Its sibling, "the switch
// is read when it is used ...", fails without helpers.
test('with helpers off, two teammate calls hand over to the first and name the second back as not run', async () => {
  const convo = open('off-two');
  const ash = agentCall('ash');
  const rowan = agentCall('example-research-lead');
  const back = `handed back ${++seq}`;
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: 'off two teammates' }, turn: [{ agentTool: ash.input, id: ash.id }, { agentTool: rowan.input, id: rowan.id }] },
    { match: { agent: 'ash', promptIncludes: ash.input.prompt }, turn: [{ text: `${back}. ${MARKERS.COMPLETE}` }] },
    { match: { agent: 'wren', promptIncludes: ['[SYSTEM: pipeline-complete]', back] }, turn: [{ text: '<silent>' }] },
  ]);
  const prompts = h.readPrompts().length;
  say(convo, 'off two teammates');
  assert.ok(await h.waitUntil(() => h.readPrompts().slice(prompts).some((p) => p.agent === 'wren' && p.prompt.includes(back)), { timeout: 20000 }), 'Wren was handed back to');
  assert.strictEqual(invocations('ash', convo).length, 1, 'Ash took over');
  assert.strictEqual(invocations('example-research-lead', convo).length, 0, 'Rowan did not start');
  const note = h.readPrompts().slice(prompts).find((p) => p.agent === 'wren' && p.prompt.includes(back)).prompt;
  assert.ok(/also invoked the Agent tool for: example-research-lead\. .*NOT run/.test(note), `the second call is named back as not run: ${note}`);
  assert.deepStrictEqual(agentHookAnswers([ash.id, rowan.id]), [], 'neither call reached the hook');
});

// By design this passes before helpers existed too. Its sibling, "the switch
// is read when it is used ...", fails without helpers.
test('with helpers off, a request carrying tool_use_id, agent_id and agent_type is answered and carded exactly as one without them', async () => {
  const convo = open('off-fields');
  const extras = { tool_use_id: 'toolu_off_fields', agent_id: 'agent-c3', agent_type: 'Ash' };
  const cases = [
    { tool_name: 'Agent', tool_input: agentCall('ash').input, conversation_id: convo },
    bash(`node tools/build.js --step ${++seq}`, convo),
  ];
  for (const plain of cases) {
    const seen = [];
    for (const body of [plain, { ...plain, ...extras }]) {
      const since = client.messages.length;
      const asked = ask(body, { headers: h.hookHeaders(convo, 'wren') });
      const { msg: card } = await client.waitFor((m) => m.type === 'control_request' && m._conversationId === convo, { since, label: `${body.tool_name} card` });
      client.send({ type: 'permission_response', requestId: card.request_id, conversationId: convo, allow: false, card: true });
      const reply = await asked.reply;
      const { request_id: id, ...shown } = card;
      seen.push({ shown, reply: reply.body });
    }
    assert.ok(!('_helper' in seen[1].shown), 'no _helper on the card');
    assert.deepStrictEqual(seen[1], seen[0], `${plain.tool_name}: the same card and the same answer`);
  }
});

// By design this passes before helpers existed too. Its sibling, "the switch
// is read when it is used ...", fails without helpers.
test('with helpers off, the helpers scenario leaves no helper state and asks the hook nothing', async () => {
  const convo = open('off-state');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'off built-ins' }, helpers: true, turn: calls.map((c) => ({ agentTool: c.input, id: c.id })) }]);
  const since = say(convo, 'off built-ins');
  await turnDone(convo, since);
  assert.deepStrictEqual(agentHookAnswers(calls.map((c) => c.id)), [], 'no Agent call reached the hook');
  if (fs.existsSync(HELPERS)) assert.strictEqual(require(HELPERS).stateOf(convo), undefined, 'no helper state for the conversation');
});

test('the switch is read when it is used: turned on after boot, the settings send Agent calls to the hook and a batch is placed; turned off, neither', async () => {
  const m = helpers();
  const onConvo = open('switch-on');
  const offConvo = open('switch-off');
  const onCalls = [agentCall('Explore'), agentCall('Plan')];
  const offCalls = [agentCall('Explore'), agentCall('Plan')];
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: 'switch on batch' }, helpers: true, turn: onCalls.map((c) => ({ agentTool: c.input, id: c.id })) },
    { match: { agent: 'wren', promptIncludes: 'switch off batch' }, helpers: true, turn: offCalls.map((c) => ({ agentTool: c.input, id: c.id })) },
  ]);
  try {
    m.HELPERS_ENABLED = true;
    scaffold();
    assert.deepStrictEqual(agentEntries().map((e) => e.matcher), ['Agent'], 'the Agent entry is written');
    const since = say(onConvo, 'switch on batch');
    await turnDone(onConvo, since);
    assert.deepStrictEqual(agentHookAnswers(onCalls.map((c) => c.id)).map((a) => a.answer.hookSpecificOutput.permissionDecision), ['allow', 'allow'], 'the calls reached the hook');
    assert.strictEqual(m.stateOf(onConvo).latest.kind, 'helpers', 'the batch was placed');
  } finally {
    m.HELPERS_ENABLED = false;
    scaffold();
  }
  assert.deepStrictEqual(agentEntries(), [], 'the Agent entry is gone');
  const since = say(offConvo, 'switch off batch');
  await turnDone(offConvo, since);
  assert.deepStrictEqual(agentHookAnswers(offCalls.map((c) => c.id)), [], 'no call reached the hook');
  assert.strictEqual(m.stateOf(offConvo), undefined, 'nothing was placed');
});

// A MESSAGE WHOSE CALLS ARE WRITTEN SLOWLY, each put to the hook as its own
// block ends when a hook is named for Agent (the stub's "asWritten"), and each
// gap held by the test on a file.
const slowFile = (name) => path.join(h.workspaceDir, `slow-${name}`);
const slowRule = (words, calls, gate) => ({
  match: { agent: 'wren', promptIncludes: words }, helpers: true, asWritten: true,
  turn: calls.flatMap((c, i) => [{ agentTool: c.input, id: c.id }, { holdUntil: slowFile(`${gate}-${i}`) }]),
});
const blockRead = (convo, c) => client.messages.some((m) => m.type === 'stream_event' && m._conversationId === convo && m.event.type === 'content_block_stop'
  && client.messages.some((s) => s.type === 'stream_event' && s._conversationId === convo && s.event.type === 'content_block_start' && s.event.content_block.id === c.id && s.event.index === m.event.index));
// The message's own lines as the page was sent them, by kind.
const messageLines = (convo) => client.messages.filter((m) => m._conversationId === convo && ((m.type === 'stream_event' && m._agent === 'wren') || m.type === 'assistant'))
  .map((m) => (m.type === 'assistant' ? 'assistant' : m.event.type));
const ONE_BLOCK = ['content_block_start', 'content_block_delta', 'content_block_delta', 'assistant', 'content_block_stop'];

test('the switch is read when it is used by a message whose calls are written slowly: turned on after boot, its requests wait for it to end; turned off, none reaches the hook', async () => {
  const m = helpers();
  const convo = open('slow-on');
  const off = open('slow-off');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const offCalls = [agentCall('Explore'), agentCall('Plan')];
  h.writeScenario([slowRule('slow on', calls, convo), slowRule('slow off', offCalls, off)]);
  const matchWait = m.MATCH_WAIT_MS;
  try {
    m.HELPERS_ENABLED = true;
    m.MATCH_WAIT_MS = 1500;
    scaffold();
    const since = say(convo, 'slow on');
    const waiting = () => (m.stateOf(convo) ? m.stateOf(convo).waiting.length : 0);
    assert.ok(await h.waitUntil(() => waiting() === 1, { timeout: 15000 }), 'the first request came');
    await h.delay(m.MATCH_WAIT_MS * 1.5);
    assert.deepStrictEqual([waiting(), agentHookAnswers([calls[0].id])], [1, []], 'it waits past the match wait');
    fs.writeFileSync(slowFile(`${convo}-0`), '');
    assert.ok(await h.waitUntil(() => waiting() === 2, { timeout: 15000 }), 'the second came');
    fs.writeFileSync(slowFile(`${convo}-1`), '');
    await turnDone(convo, since);
    assert.deepStrictEqual(agentHookAnswers(calls.map((c) => c.id)).map((a) => a.answer.hookSpecificOutput.permissionDecision), ['allow', 'allow'], 'and both start');
  } finally {
    m.HELPERS_ENABLED = false;
    m.MATCH_WAIT_MS = matchWait;
    scaffold();
  }
  const since = say(off, 'slow off');
  for (const [i, c] of offCalls.entries()) {
    assert.ok(await h.waitUntil(() => blockRead(off, c), { timeout: 15000 }), 'a block was read');
    fs.writeFileSync(slowFile(`${off}-${i}`), '');
  }
  await turnDone(off, since);
  assert.deepStrictEqual(agentHookAnswers(offCalls.map((c) => c.id)), [], 'no call reached the hook');
  assert.strictEqual(m.stateOf(off), undefined, 'nothing was kept');
  assert.deepStrictEqual(messageLines(off), ['message_start', ...ONE_BLOCK, ...ONE_BLOCK, 'message_delta', 'message_stop'], 'and every line of the message reached the page as it came');
});

// By design this passes before requests waited for their message too. Its
// sibling above, "the switch is read when it is used by a message whose calls
// are written slowly ...", shares its setup and fails there.
test('with helpers off, a message of two teammate calls written slowly hands over to the first and names the second back, and a request for one raises today\'s card at once', async () => {
  const convo = open('off-slow');
  const ash = agentCall('ash');
  const rowan = agentCall('example-research-lead');
  const back = `handed back ${++seq}`;
  h.writeScenario([
    slowRule('off two, slowly', [ash, rowan], convo),
    { match: { agent: 'ash', promptIncludes: ash.input.prompt }, turn: [{ text: `${back}. ${MARKERS.COMPLETE}` }] },
    { match: { agent: 'wren', promptIncludes: ['[SYSTEM: pipeline-complete]', back] }, turn: [{ text: '<silent>' }] },
  ]);
  const prompts = h.readPrompts().length;
  const since = say(convo, 'off two, slowly');
  assert.ok(await h.waitUntil(() => blockRead(convo, ash), { timeout: 15000 }), 'the first block was read');
  const asked = ask({ tool_name: 'Agent', tool_input: ash.input, tool_use_id: ash.id }, { headers: h.hookHeaders(convo, 'wren') });
  const { msg: card } = await client.waitFor((m) => m.type === 'control_request' && m._conversationId === convo, { since, label: 'today\'s card' });
  assert.deepStrictEqual([card._agent, card.request.tool_name, 'helpers' in card.request], ['wren', 'Agent', false]);
  client.send({ type: 'permission_response', requestId: card.request_id, conversationId: convo, allow: false, card: true });
  assert.deepStrictEqual((await asked.reply).body, { allow: false });
  fs.writeFileSync(slowFile(`${convo}-0`), '');
  assert.ok(await h.waitUntil(() => blockRead(convo, rowan), { timeout: 15000 }), 'the second block was read');
  assert.strictEqual(invocations('ash', convo).length, 0, 'nothing is handed over before the message ends');
  fs.writeFileSync(slowFile(`${convo}-1`), '');
  assert.ok(await h.waitUntil(() => h.readPrompts().slice(prompts).some((p) => p.agent === 'wren' && p.prompt.includes(back)), { timeout: 20000 }), 'Wren was handed back to');
  assert.deepStrictEqual([invocations('ash', convo).length, invocations('example-research-lead', convo).length], [1, 0], 'the first took over');
  const note = h.readPrompts().slice(prompts).find((p) => p.agent === 'wren' && p.prompt.includes(back)).prompt;
  assert.ok(/also invoked the Agent tool for: example-research-lead\. .*NOT run/.test(note), `the second is named back as not run: ${note}`);
  assert.deepStrictEqual(agentHookAnswers([ash.id, rowan.id]), [], 'neither call reached the hook');
  assert.deepStrictEqual([helpersChanged(convo), helpers().stateOf(convo)], [[], undefined], 'no rows were sent and no helper state was kept');
});

// THE STREAM AND THE SPAWNS WITH HELPERS OFF. A helper's lines, the task
// lines, a result and every spawn are handled exactly as before helpers.
const fx = require('../fixtures/stream-json.js');
const doneCount = (convo, since) => client.messages.slice(since).filter((m) => m.type === 'system' && m.subtype === 'done' && m._conversationId === convo).length;
const helpersChanged = (convo) => client.messages.filter((m) => m.type === 'helpers_changed' && m._conversationId === convo);
const wrenReplies = (convo) => (h.internal.loadTranscript(convo) || []).filter((t) => t.agent === 'wren').map((t) => t.text || t.content || '').join('\n');

// By design this passes before helpers existed too. Its sibling in
// helpers-stream.test.js, "with helpers on, a line from a helper never joins
// the lead's reply or its steps", fails without helpers.
test('with helpers off, a line carrying a parent call joins the lead\'s reply and a task_started line reaches the page as it came', async () => {
  const convo = open('off-parent');
  const parent = `toolu_off_parent_${++seq}`;
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'off parent line' }, turn: [
    { raw: fx.helperLine(fx.contentBlockStartText(0), parent) },
    { raw: fx.helperLine(fx.textDelta('words a helper wrote', 0), parent) },
    { raw: fx.helperLine(fx.toolUseStart('Read', 1, `toolu_off_read_${seq}`), parent) },
    { raw: fx.taskStarted({ taskId: `task_off_${seq}`, toolUseId: parent, description: 'look around', subagentType: 'Explore' }) },
    { text: 'words the lead wrote' },
  ] }]);
  const since = say(convo, 'off parent line');
  const { msg: result } = await client.waitFor((m) => m.type === 'result' && m._conversationId === convo, { since, label: 'result' });
  await turnDone(convo, since);
  const task = client.messages.slice(since).find((m) => m.type === 'system' && m.subtype === 'task_started' && m._conversationId === convo);
  assert.ok(task, 'the task_started line reached the page');
  assert.strictEqual(task.tool_use_id, parent, 'as it came');
  assert.ok(wrenReplies(convo).includes('words a helper wrote'), 'the helper\'s words joined the lead\'s reply, as before');
  assert.ok(result._toolCalls.some((t) => t.tool === 'Read'), 'the helper\'s tool joined the lead\'s steps, as before');
  assert.deepStrictEqual(helpersChanged(convo), [], 'no helpers_changed was sent');
});

// By design this passes before helpers existed too. Its sibling in
// helpers-stream.test.js, "with helpers on, a helper's result does not end the
// lead's turn", fails without helpers.
test('with helpers off, a result sends done, a helper\'s result included', async () => {
  const convo = open('off-result');
  const parent = `toolu_off_parent_${++seq}`;
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'off helper result' }, turn: [
    { raw: fx.helperLine(fx.result({ text: 'a helper finished' }), parent) },
    { text: 'the lead finished' },
  ] }]);
  const since = say(convo, 'off helper result');
  assert.ok(await h.waitUntil(() => doneCount(convo, since) === 2, { timeout: 15000 }), 'each result sent done, as before');
  assert.deepStrictEqual(helpersChanged(convo), [], 'no helpers_changed was sent');
});

// By design this passes before helpers existed too. Its sibling in
// helpers-stream.test.js, "with helpers on, the lead's result while a helper
// runs sends no done and leaves it busy, and the first result after the
// helper ends sends done", fails without helpers.
test('with helpers off, the helpers scenario\'s task lines change nothing: its result sends done and no helpers_changed is sent', async () => {
  const convo = open('off-tasks');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'off task lines' }, helpers: true, running: true, turn: calls.map((c) => ({ agentTool: c.input, id: c.id })) }]);
  const since = say(convo, 'off task lines');
  await turnDone(convo, since);
  const started = client.messages.slice(since).filter((m) => m.type === 'system' && m.subtype === 'task_started' && m._conversationId === convo);
  assert.deepStrictEqual(started.map((m) => m.tool_use_id), calls.map((c) => c.id), 'the stub started both, and each line reached the page');
  assert.deepStrictEqual(helpersChanged(convo), [], 'no helpers_changed was sent');
  if (fs.existsSync(HELPERS)) assert.strictEqual(require(HELPERS).stateOf(convo), undefined, 'no helper state for the conversation');
});

// A lead whose background helpers' reports are queued and answered in later
// turns, with the switch off: each of its results, the empty one included, is
// one more result, as it always was.
//
// By design this passes before a turn could be owed too. Its sibling in
// helpers-wake.test.js, "two that end together, answered in one turn", runs
// the same scenario with the switch on and fails there.
const entryOf = (convo) => h.internal.chatProcesses.get(convo);
const tomorrow = () => Date.now() + 24 * 60 * 60 * 1000;
function queuedRule(tag, calls, wake) {
  for (const c of calls) c.input.run_in_background = true;
  return {
    match: { agent: 'wren', promptIncludes: `off queued ${tag}` }, helpers: true, turn: [{ text: 'Both started.' }, ...calls.map((c) => ({ agentTool: c.input, id: c.id }))],
    wakes: [{ answers: 2, untilFile: wake, turn: [{ text: 'Both are back.' }] }],
  };
}

test('with helpers off, the result of a turn that answers queued reports, an empty one included, reaches the page as it came with a done of its own', async () => {
  const convo = open('off-queued');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const wake = path.join(h.workspaceDir, `off-queued-${process.pid}`);
  h.writeScenario([queuedRule('lines', calls, wake)]);
  const since = say(convo, 'off queued lines');
  await turnDone(convo, since);
  assert.deepStrictEqual([entryOf(convo).idle, entryOf(convo).resultSent], [true, true], 'the first result ended the request, with its turns still to come');
  fs.writeFileSync(wake, '');
  assert.ok(await h.waitUntil(() => doneCount(convo, since) === 3, { timeout: 15000 }), 'one done for each result');
  const page = client.messages.slice(since).filter((m) => m._conversationId === convo);
  const ids = (p) => ({ task_id: p.task_id, tool_use_id: p.tool_use_id });
  const [first, second] = calls.map((c) => ({ task: `task_${c.id}`, run: `run_${c.id}`, call: c.id }));
  assert.deepStrictEqual(page.filter((m) => m.subtype === 'task_started').map((m) => [ids(m), m.run_id, m.is_backgrounded, m.spawn_depth, m.task_type]), [
    [{ task_id: first.task, tool_use_id: first.call }, first.run, true, 1, 'local_agent'],
    [{ task_id: second.task, tool_use_id: second.call }, second.run, true, 1, 'local_agent'],
  ], 'each helper names its run, as Claude Code names it');
  assert.deepStrictEqual(page.filter((m) => m.subtype === 'task_updated').map((m) => [m.task_id, m.patch]), [[first.task, { status: 'completed' }], [second.task, { status: 'completed' }]]);
  const origin = (run) => ({ kind: 'task-notification', producer: 'session-task', runId: run });
  assert.deepStrictEqual(page.filter((m) => m.type === 'result').map((m) => [m.result, m.num_turns, m.origin]), [
    ['Both started.', undefined, undefined], ['', 0, origin(first.run)], ['Both are back.', 1, origin(second.run)],
  ], 'each result as it came');
  const order = page.filter((m) => m.type === 'result' || ['done', 'init', 'helpers_wake'].includes(m.subtype)).map((m) => m.subtype === 'success' ? 'result' : m.subtype);
  assert.deepStrictEqual(order, ['init', 'result', 'done', 'init', 'result', 'done', 'result', 'done']);
  assert.deepStrictEqual([entryOf(convo).idle, entryOf(convo).resultSent], [true, true]);
  h.internal.reapIdleAgents(tomorrow());
  assert.strictEqual(entryOf(convo), undefined, 'and the lead is reaped once idle');

  const waiting = open('off-queued-wait');
  h.writeScenario([queuedRule('waiting', [agentCall('Explore'), agentCall('Plan')], path.join(h.workspaceDir, `off-queued-never-${process.pid}`))]);
  await turnDone(waiting, say(waiting, 'off queued waiting'));
  h.internal.reapIdleAgents(tomorrow());
  assert.strictEqual(entryOf(waiting), undefined, 'and reaped while its turns are still to come, as it always was');
});

// By design this passes before a message was given an id too. Its sibling in
// helpers-wake.test.js, "each message the person sends carries an id of its
// own, the first and a follow-up", sends the same two with the switch on and
// fails there.
test('with helpers off, no line written for the person carries an id, and no result names one', async () => {
  const convo = open('off-ids');
  const texts = ['off ids the first message', 'off ids a follow-up'];
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'off ids' }, turn: [{ text: 'Hello.' }] }], { namesMessages: true });
  const since = client.messages.length;
  for (const [i, text] of texts.entries()) {
    say(convo, text);
    assert.ok(await h.waitUntil(() => doneCount(convo, since) === i + 1, { timeout: 15000 }), `message ${i + 1} was answered`);
  }
  assert.deepStrictEqual(h.readPrompts().filter((p) => p.prompt.includes('off ids')).map((p) => p.line),
    texts.map((content) => JSON.stringify({ type: 'user', message: { role: 'user', content } })), 'each line is as it always was');
  const page = client.messages.slice(since).filter((m) => m._conversationId === convo);
  assert.deepStrictEqual(page.filter((m) => m.type === 'command_lifecycle' || 'user_message_uuid' in m || 'user_message_uuids' in m), []);
});

// By design this passes before helpers existed too. Its sibling in
// helpers-stream.test.js, "with helpers on, every conversation spawn carries
// the depth limit and refuses SendMessage", fails without helpers.
test('with helpers off, no spawn sets a helper depth or refuses SendMessage', async () => {
  const convo = open('off-spawn');
  const ash = agentCall('ash');
  const back = `handed back ${++seq}`;
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: 'off spawn settings' }, turn: [{ agentTool: ash.input, id: ash.id }] },
    { match: { agent: 'ash', promptIncludes: ash.input.prompt }, turn: [{ text: `${back}. ${MARKERS.COMPLETE}` }] },
    { match: { agent: 'wren', promptIncludes: ['[SYSTEM: pipeline-complete]', back] }, turn: [{ text: '<silent>' }] },
  ]);
  say(convo, 'off spawn settings');
  assert.ok(await h.waitUntil(() => invocations('wren', convo).length >= 2 && invocations('ash', convo).length === 1, { timeout: 20000 }), 'Wren, Ash and Wren again were spawned');
  const spawned = h.readInvocations().filter((i) => i.env.RUNDOCK_CONVO_ID === convo);
  for (const inv of spawned) {
    assert.strictEqual(inv.env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, null, `${inv.agent}: no depth setting`);
    const at = inv.argv.indexOf('--disallowed-tools');
    const list = at >= 0 ? inv.argv[at + 1] : '';
    assert.ok(!/\bSendMessage\b/.test(list), `${inv.agent}: SendMessage is not refused: ${list}`);
  }
});

// WHAT EACH PROCESS IS STARTED WITH AND READS, WITH HELPERS OFF: a lead, the
// teammate it hands over to, the lead started again, a resumed lead and one
// started for a single message. The arguments are the ones each always had, and
// nothing but the messages reaches its stdin, apart from the question every
// conversation's process is asked first: whether its connectors have loaded.
//
// By design this passes before a process was told anything. Its siblings in
// helpers-reply-stop.test.js, "a lead, the teammate it hands over to and the
// lead started again are each declared to once, before their first message" and
// "a resumed lead, and one started for a single message, are declared to once,
// before that message", share its setup and fail there.
const STREAMED = ['--output-format', '--input-format', '--verbose', '--include-partial-messages', '--permission-mode', '--allowed-tools', '--disallowed-tools', '--append-system-prompt'];
const STARTED = [
  ['Wren', ['--add-dir', '--settings', ...STREAMED, '--agent']],
  ['Ash', ['--add-dir', '--settings', ...STREAMED, '--agent']],
  ['Wren again', ['--add-dir', '--settings', ...STREAMED, '--agent', '--resume']],
  ['a resumed lead', ['--add-dir', '--settings', ...STREAMED, '--resume']],
  ['a lead for one message', ['--add-dir', '--settings', '--print', ...STREAMED, '--agent']],
];
test('with helpers off, each process of a conversation is started with the arguments it always was, and reads only the messages it is sent, after the question whether its connectors have loaded', async () => {
  assert.strictEqual(helpers().HELPERS_ENABLED, false);
  const chain = open('off-stdin-chain');
  const back = `handed back ${++seq}`;
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: 'off stdin chain' }, turn: [{ agentTool: { subagent_type: 'ash', description: 'Draft it', prompt: 'ash brief with helpers off' }, id: `toolu_off_chain_${++seq}` }] },
    { match: { agent: 'ash', promptIncludes: 'ash brief with helpers off' }, turn: [{ text: `${back}. ${MARKERS.COMPLETE}` }] },
    { match: { agent: 'wren', promptIncludes: ['[SYSTEM: pipeline-complete]', back] }, turn: [{ text: '<silent>' }] },
    { match: { promptIncludes: 'off stdin carry on' }, turn: [{ text: 'Carrying on.' }] },
  ], { logStdin: true });
  const started = (convo) => h.readInvocations().filter((i) => i.env && i.env.RUNDOCK_CONVO_ID === convo);
  const flags = (i) => i.argv.filter((a) => a.startsWith('--'));
  const read = (i) => h.readStdinLines().filter((l) => l.pid === i.pid).map((l) => { const line = JSON.parse(l.line); return [Object.keys(line), line.type]; });
  const MESSAGE = [['type', 'message'], 'user'];
  const CONNECTORS = [['type', 'request_id', 'request'], 'control_request'];
  say(chain, 'off stdin chain');
  assert.ok(await h.waitUntil(() => started(chain).length === 3 && started(chain).every((i) => read(i).length > 1), { timeout: 20000 }), 'Wren, Ash and Wren again each read a message');
  const resumed = open('off-stdin-resumed');
  const since = client.messages.length;
  client.send({ type: 'chat', conversationId: resumed, agent: 'wren', content: 'off stdin carry on', sessionId: 'stub-prior-session' });
  await turnDone(resumed, since);
  const single = open('off-stdin-single');
  process.env.RUNDOCK_LEGACY_SPAWN = '1';
  try { await turnDone(single, say(single, 'off stdin carry on')); } finally { delete process.env.RUNDOCK_LEGACY_SPAWN; }
  const all = [...started(chain), ...started(resumed), ...started(single)];
  assert.deepStrictEqual(all.map(read), Array(5).fill([CONNECTORS, MESSAGE]), 'each is asked once, then reads its one message');
  assert.deepStrictEqual(all.map((i, n) => [(STARTED[n] || [])[0], flags(i)]), STARTED);
});

// EACH READER OF THE SWITCH IN THE STREAM, THE HOLDS AND THE SPAWNS reads it
// when it is used, never a copy taken at load: the server here loaded with
// helpers off, and turned on afterwards, each reader acts. One assertion per
// reader. Fails without helpers.
const switchFile = (id) => path.join(h.workspaceDir, `switch-${id}`);
test('the switch is read when it is used by the stream, the holds and the spawns: turned on after boot, each acts', async () => {
  const m = helpers();
  for (const name of ['runningCount', 'helperRows']) assert.strictEqual(typeof m[name], 'function', `helpers.${name} is exported`);
  assert.strictEqual(m.HELPERS_ENABLED, false, 'the server loaded with helpers off');
  const six = open('switch-six');
  const one = open('switch-one');
  const parent = `toolu_off_parent_${++seq}`;
  const calls = Array.from({ length: 6 }, () => agentCall('Explore'));
  const lone = agentCall('Explore');
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: 'switch readers six' }, helpers: true, running: true, finishOn: Object.fromEntries(calls.map((c) => [c.id, switchFile(c.id)])), turn: [
      { raw: fx.helperLine(fx.contentBlockStartText(0), parent) },
      { raw: fx.helperLine(fx.textDelta('words a helper wrote', 0), parent) },
      { text: 'Starting six.' },
      ...calls.map((c) => ({ agentTool: c.input, id: c.id })),
    ] },
    { match: { agent: 'wren', promptIncludes: 'switch readers one' }, helpers: true, running: true, turn: [{ text: 'Starting one.' }, { agentTool: lone.input, id: lone.id }],
      then: [{ untilFile: switchFile(lone.id), lines: [fx.taskNotification({ taskId: `task_${lone.id}`, toolUseId: lone.id })], turn: [{ text: 'It is back.' }] }] },
  ]);
  try {
    m.HELPERS_ENABLED = true;
    scaffold();

    // A lead with six helper calls, while its helpers run.
    const answered = () => agentHookAnswers(calls.map((c) => c.id)).map((a) => a.answer.hookSpecificOutput.permissionDecision);
    let since = say(six, 'switch readers six');
    assert.ok(await h.waitUntil(() => answered().length >= 5, { timeout: 20000 }), 'five calls were answered');
    await h.delay(300);
    assert.deepStrictEqual(answered(), Array(5).fill('allow'), 'the hold of a sixth call: five start and the sixth waits');
    const rows = helpersChanged(six).pop();
    assert.deepStrictEqual(rows && rows.helpers.map((r) => r.state).sort(), [...Array(5).fill('running'), 'waiting'], 'helpers_changed: the page is sent the rows');
    const other = await h.connect();
    try {
      const { msg } = await other.waitFor((x) => x.type === 'active_processes', { label: 'active_processes' });
      const row = msg.processes.find((p) => p.conversationId === six);
      assert.strictEqual(row && Array.isArray(row.helpers) ? row.helpers.length : null, 6, 'active_processes: the lead\'s row lists its helpers');
    } finally {
      other.close();
    }
    const [spawn] = invocations('wren', six);
    assert.strictEqual(spawn.env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, '1', 'the spawn env: the depth limit');
    const at = spawn.argv.indexOf('--disallowed-tools');
    const refusedTools = at >= 0 ? spawn.argv[at + 1] : '';
    assert.ok(refusedTools.split(',').includes('SendMessage'), `the spawn's --disallowed-tools: SendMessage is refused: ${refusedTools}`);
    const lead = h.internal.chatProcesses.get(six);
    client.send({ type: 'end_delegation', conversationId: six });
    await h.delay(800);
    assert.ok(h.internal.chatProcesses.get(six) === lead && !lead.exited && !lead.scopeReturn && h.pidAlive(lead.process.pid),
      'a return the page asks for waits while the helpers run');
    // Any of the six can be the one that waits, so one that started is ended.
    fs.writeFileSync(switchFile(agentHookAnswers(calls.map((c) => c.id))[0].toolUseId), '');
    assert.ok(await h.waitUntil(() => answered().length === 6, { timeout: 20000 }), 'a task line read from the stream: a helper\'s end starts the held call');
    await client.waitFor((x) => x.type === 'result' && x._conversationId === six, { since, label: 'the result' });
    await h.delay(300);
    assert.strictEqual(doneCount(six, since), 0, 'the lead\'s result while its helpers run sends no done');
    const reply = wrenReplies(six);
    assert.ok(reply.includes('Starting six.') && !reply.includes('words a helper wrote'), `the parent filter: a helper's words are not the lead's: ${reply}`);
    client.send({ type: 'cancel', conversationId: six, all: true });
    assert.ok(await h.waitUntil(() => m.runningCount(six) === 0 && m.helperRows(six).length === 0, { timeout: 10000 }),
      'the lead\'s close ends its helpers');

    // A lead whose one helper reports back.
    since = say(one, 'switch readers one');
    await client.waitFor((x) => x.type === 'result' && x._conversationId === one, { since, label: 'the first result' });
    fs.writeFileSync(switchFile(lone.id), '');
    assert.ok(await h.waitUntil(() => doneCount(one, since) >= 1, { timeout: 20000 }), 'the request ended once its helper reported back');
    assert.deepStrictEqual(m.helperRows(one), [], 'the request\'s end clears its helpers');
  } finally {
    m.HELPERS_ENABLED = false;
    scaffold();
  }
});

// WHAT THE PANEL ADDS, WITH HELPERS OFF. A Wren turn that calls Agent for Ash
// and Explore, with Ash's turn held open so a window can connect while it
// runs, and an ordinary card from a helper's fields left pending.
//
// By design these pass on a server without the panel too. Their sibling in
// helpers-stream.test.js, "with helpers on, active_processes gives most, and
// replying false while the held result waits and true once the lead's next
// turn begins", shares the second window's setup and fails there; and in
// helpers-card.test.js, "a pending helper's card replayed on reconnect keeps
// _helper" shares the replayed card's.
const PANEL_FIELDS = ['most', 'replying', 'helper_others', '_helper', 'batch', 'helpers'];
const carriesPanelField = (value) => value !== null && typeof value === 'object'
  && (PANEL_FIELDS.some((k) => k in value) || Object.values(value).some(carriesPanelField));
// The kinds of message the page is sent for the scenario, as at the merge of
// the helpers stream and its Codex rows, heartbeats left out.
const SCENARIO_KINDS = [
  'assistant', 'result/success', 'stream_event',
  'system/agent_switch', 'system/done', 'system/init', 'system/process_started',
];
async function offScenario(tag) {
  const convo = open(`off-panel-${tag}`);
  const ash = agentCall('ash');
  const explore = agentCall('Explore');
  const gate = path.join(h.workspaceDir, `off-panel-${tag}-${process.pid}`);
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: `off panel ${tag}` }, turn: [{ text: 'Two at once.' }, { agentTool: ash.input, id: ash.id }, { agentTool: explore.input, id: explore.id }] },
    { match: { agent: 'ash', promptIncludes: ash.input.prompt }, untilFile: gate, turn: [{ text: `Ash is done. ${MARKERS.COMPLETE}` }] },
  ]);
  const since = say(convo, `off panel ${tag}`);
  assert.ok(await h.waitUntil(() => invocations('ash', convo).length === 1, { timeout: 15000 }), 'Ash took over');
  return { convo, since, gate };
}

test('with helpers off, the panel\'s messages are never sent: no helpers_changed, no helpers_wake, and no card carries helpers or helper_others', async () => {
  const { convo, since, gate } = await offScenario('messages');
  fs.writeFileSync(gate, 'go');
  await h.delay(800);
  const page = client.messages.slice(since).filter((m) => m._conversationId === convo);
  assert.ok(page.some((m) => m.type === 'result'), 'the scenario reached the page');
  assert.deepStrictEqual(page.filter((m) => m.type === 'helpers_changed' || m.subtype === 'helpers_wake'), []);
  assert.deepStrictEqual(page.filter((m) => m.type === 'control_request' && m.request && ('helpers' in m.request || 'helper_others' in m.request)), []);
});

test('with helpers off, the page\'s messages for the scenario are the kinds they were, and none carries a field of the panel\'s', async () => {
  const { convo, since, gate } = await offScenario('kinds');
  fs.writeFileSync(gate, 'go');
  assert.ok(await h.waitUntil(() => client.messages.slice(since).some((m) => m._conversationId === convo && m.type === 'result' && m._agent === 'ash'), { timeout: 15000 }), 'Ash answered');
  await h.delay(800);
  const page = client.messages.slice(since).filter((m) => m._conversationId === convo && m.subtype !== 'keepalive');
  const kinds = [...new Set(page.map((m) => (m.subtype ? `${m.type}/${m.subtype}` : m.type)))].sort();
  assert.deepStrictEqual(kinds, SCENARIO_KINDS, 'the same kinds of message, none new');
  assert.deepStrictEqual(page.filter(carriesPanelField).map((m) => m.type), [], 'no message carries a field of the panel\'s');
});

test('with helpers off, active_processes carries no helpers, most or replying, and a pending card is replayed as it always was', async () => {
  const { convo, gate } = await offScenario('active');
  const command = `node tools/build.js --step ${++seq}`;
  const at = client.messages.length;
  const asked = ask(bash(command, convo, { agent_id: 'agent-off-1', agent_type: 'Explore' }), { headers: h.hookHeaders(convo, 'wren') });
  const { msg: card } = await client.waitFor((m) => m.type === 'control_request' && m._conversationId === convo && m.request.input.command === command, { since: at, label: 'the card' });
  const other = await h.connect();
  try {
    const { msg: listed } = await other.waitFor((m) => m.type === 'active_processes', { label: 'active_processes' });
    const row = listed.processes.find((p) => p.conversationId === convo);
    assert.ok(row, 'the conversation\'s process is listed');
    assert.deepStrictEqual(Object.keys(row).sort(), ['agentId', 'conversationId', 'delegation', 'idle', 'processId', 'responseText'], 'the row as it always was');
    const { msg: again } = await other.waitFor((m) => m.type === 'control_request' && m.request_id === card.request_id, { label: 'the replayed card' });
    assert.deepStrictEqual(again, {
      type: 'control_request', request_id: card.request_id,
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: card.request.input },
      _conversationId: convo, _agent: 'wren',
    }, 'the replay as it always was');
  } finally {
    other.close();
  }
  client.send({ type: 'permission_response', requestId: card.request_id, conversationId: convo, allow: false, card: true });
  await asked.reply;
  fs.writeFileSync(gate, 'go');
});

// WHAT A HELPER LEAVES, WITH HELPERS OFF. A Wren turn that calls Agent for
// Explore and Ash, with every line a report, a time and a token count are read
// from: no row, nothing kept in the transcript, and the history the page is
// sent and what a returning agent is told are the same as before.
//
// By design these pass on a server that keeps no record too. Their sibling in
// helpers-stream.test.js, "with helpers on, a foreground batch is kept once,
// directly after the lead's message that started it", reads the same kinds of
// line and fails there.
const { deltaSince } = require('../../lib/store/transcripts.js');
const LEFT_FIELDS = ['report', 'durationMs', 'tokens', 'helpers'];
const carriesLeft = (value) => value !== null && typeof value === 'object'
  && (LEFT_FIELDS.some((k) => k in value) || Object.values(value).some(carriesLeft));
async function historyOf(convo) {
  const since = client.messages.length;
  client.send({ type: 'get_session_history', conversationId: convo, sessionIds: [], limit: 200 });
  const { msg } = await client.waitFor((m) => m.type === 'session_history' && m.conversationId === convo, { since, label: 'the history' });
  return msg.messages;
}
const entry = ({ timestamp, ...rest }) => rest;

test('with helpers off, a Wren turn that calls Agent for Explore and Ash keeps no row, report, time, tokens or record, and the transcript, the history and the delta are as they were', async () => {
  const convo = open('off-record');
  const explore = agentCall('Explore');
  const ash = agentCall('ash');
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: 'off record turn' }, turn: [
      { text: 'Two at once.' },
      { agentTool: explore.input, id: explore.id },
      { raw: fx.taskStarted({ taskId: 'task_off_record', toolUseId: explore.id, description: 'Look', subagentType: 'Explore' }) },
      { raw: fx.taskNotification({ taskId: 'task_off_record', toolUseId: explore.id, status: 'completed', summary: 'EXPLORE-SUMMARY', usage: { total_tokens: 12410, tool_uses: 2, duration_ms: 70000 } }) },
      { raw: fx.leadToolResult(explore.id, 'EXPLORE-REPORT') },
      { agentTool: ash.input, id: ash.id },
    ] },
    { match: { agent: 'ash', promptIncludes: ash.input.prompt }, turn: [{ text: 'Ash is done.' }] },
  ]);
  const since = say(convo, 'off record turn');
  await client.waitFor((m) => m.type === 'result' && m._conversationId === convo && m._agent === 'ash', { since, timeout: 20000, label: 'Ash\'s result' });
  await h.delay(500);
  assert.deepStrictEqual(helpersChanged(convo), [], 'no row reached the page');
  assert.deepStrictEqual(helpers().helperRows(convo), [], 'and the server holds none');
  const stored = h.internal.loadTranscript(convo);
  assert.deepStrictEqual(stored.filter((t) => t.type === 'helpers' || carriesLeft(t)), [], 'nothing kept');
  assert.deepStrictEqual(stored.map(entry), [
    { role: 'user', agent: 'user', text: 'off record turn' },
    { role: 'agent', agent: 'wren', text: '[Agent]\nTwo at once.' },
    { role: 'agent', agent: 'ash', text: 'Ash is done.' },
  ], 'the transcript as it was');
  assert.deepStrictEqual((await historyOf(convo)).map(entry), [
    { role: 'user', content: 'off record turn', agentId: null },
    { role: 'assistant', content: 'Two at once.', agentId: 'wren' },
    { role: 'assistant', content: 'Ash is done.', agentId: 'ash' },
  ], 'the history as it was');
  assert.deepStrictEqual(deltaSince(stored, 'wren'), { text: 'ASH: Ash is done.', truncated: 0, clipped: 0 }, 'what Wren is told as it was');
});

// A CODEX LEAD'S HELPERS WITH HELPERS OFF. Fern's turn on the app-server
// starts helpers of its own; with the switch off, nothing of theirs reaches
// Fern's turn, the page or the conversation.
const { scanMarkers } = require('../../public/markers.js');
const holds = new Set();
function hold(tag) {
  const file = path.join(h.workspaceDir, `hold-off-${tag}-${process.pid}`);
  holds.add(file);
  return file;
}
afterEach(() => {
  for (const file of holds) if (!fs.existsSync(file)) fs.writeFileSync(file, 'go');
  holds.clear();
});
const sayFern = (convo, words) => {
  const since = client.messages.length;
  client.send({ type: 'chat', conversationId: convo, agent: 'fern', content: words });
  return since;
};
const appServerCalls = (method) => h.readInvocations().filter((i) => i.mode === 'app-server' && i.method === method);
const fernResult = (convo, since) => client.waitFor((m) => m.type === 'result' && m._conversationId === convo, { since, timeout: 20000, label: 'Fern\'s result' });

// By design this passes before helpers existed too. Its sibling in
// codex-helpers.test.js, "a helper Fern starts is a row on Fern's list,
// named, counted while it runs and not once it completes", fails without
// helpers.
test('with helpers off, Fern\'s helpers leave her reply, her turn and the conversation as they were', async () => {
  const convo = open('off-codex');
  const gate = hold('codex');
  h.clearInvocations();
  h.writeCodexScenario([{
    match: { promptIncludes: 'off codex helpers' }, text: 'FERN-WORDS', untilFile: gate,
    helpers: [{ nickname: 'rates', text: 'HELPER-WORDS', items: [{ type: 'commandExecution', command: 'ls' }] }, { nickname: 'deck', text: 'HELPER-WORDS', status: 'failed' }],
  }]);
  const since = sayFern(convo, 'off codex helpers');
  assert.ok(await h.waitUntil(() => appServerCalls('turn/start').length === 1, { timeout: 15000 }), 'Fern\'s turn started');
  await h.delay(400);
  assert.strictEqual(doneCount(convo, since), 0, 'the helpers ending did not end Fern\'s turn');
  fs.writeFileSync(gate, 'go');
  const { msg: result } = await fernResult(convo, since);
  await turnDone(convo, since);
  assert.strictEqual(result.result, 'FERN-WORDS', 'Fern\'s reply is her own words');
  assert.ok(!wrenReplies(convo).includes('HELPER-WORDS'), 'no helper\'s words were kept');
  assert.ok(!(h.internal.loadTranscript(convo) || []).some((t) => String(t.text || t.content || '').includes('HELPER-WORDS')), 'nor anywhere in the transcript');
  assert.strictEqual(doneCount(convo, since), 1, 'one done, Fern\'s');
  assert.deepStrictEqual(helpersChanged(convo), [], 'no helpers_changed was sent');
  assert.strictEqual(helpers().runningCount(convo), 0, 'no helper is counted');
  assert.strictEqual(helpers().stateOf(convo), undefined, 'no helper state for the conversation');
  assert.deepStrictEqual([...appServerCalls('turn/interrupt'), ...appServerCalls('turn/steer')], [], 'no thread was interrupted or steered');
  const { readConversations } = require('../../lib/store/persistence.js');
  const kept = readConversations().find((c) => c && c.id === convo) || {};
  assert.ok(!('helpersNoticed' in kept), 'Fern is not kept as noticed');
});

// By design this passes before helpers existed too. Its sibling in
// codex-helpers.test.js, "a helper Fern starts is a row on Fern's list,
// named, counted while it runs and not once it completes", fails without
// helpers.
test('with helpers off, the page gets the same messages from a Fern turn with helpers as from one without', async () => {
  const shape = (convo, since) => client.messages.slice(since).filter((m) => m._conversationId === convo).map((m) => {
    const keep = { type: m.type, subtype: m.subtype || null, agent: m._agent || null };
    if (m.type === 'result') Object.assign(keep, { result: m.result, tools: (m._toolCalls || []).length });
    if (typeof m.text === 'string') keep.text = m.text;
    return keep;
  });
  const seen = [];
  for (const withHelpers of [false, true]) {
    const convo = open(withHelpers ? 'off-page-h' : 'off-page');
    h.writeCodexScenario([{
      match: { promptIncludes: 'off page shape' }, deltas: ['Same ', 'reply.'], text: 'Same reply.', awaitHelpers: withHelpers,
      helpers: withHelpers ? [{ nickname: 'rates', items: [{ type: 'fileChange', paths: ['notes.md'] }] }, { nickname: 'tidy', source: 'review' }] : [],
    }]);
    const since = sayFern(convo, 'off page shape');
    await turnDone(convo, since);
    seen.push(shape(convo, since));
  }
  assert.ok(seen[0].some((m) => m.type === 'result'), 'the turn reached the page');
  assert.deepStrictEqual(seen[1], seen[0], 'the same messages, helper events or not');
});

// WHAT THE WINDOW DOES WITH A FERN REPLY: it scans the reply and sends the
// first DELEGATE marker back as a delegate message (public/markers.js, the
// only reader of that marker). A Codex turn has already ended by then, so the
// server answers as it always has: there is no live process to hand over
// from, and nobody is started. These tests pin that answer, and that it is the
// same with helper events as without them.
const NO_LIVE_PROCESS = 'No active process to delegate from';
async function delegateOutcome(convo, words) {
  const since = sayFern(convo, words);
  const { msg: result } = await fernResult(convo, since);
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
    page: client.messages.slice(after).filter((m) => m._conversationId === convo)
      .map((m) => [m.type, m.subtype || null, typeof m.content === 'string' ? m.content : null]),
  };
}
const DELEGATE_CASES = [
  { tag: 'one', brief: 'DELEGATE-ONE brief', reply: 'Bringing in Ash.\n<!-- RUNDOCK:DELEGATE agent=ash -->\nDELEGATE-ONE brief\n<!-- /RUNDOCK:DELEGATE -->' },
  { tag: 'two', brief: 'DELEGATE-TWO brief', reply: 'Bringing in two.\n<!-- RUNDOCK:DELEGATE agent=ash -->\nDELEGATE-TWO brief\n<!-- /RUNDOCK:DELEGATE -->\n<!-- RUNDOCK:DELEGATE agent=example-research-lead -->\nDELEGATE-TWO other\n<!-- /RUNDOCK:DELEGATE -->' },
];

// By design this passes before helpers existed too. Its sibling in
// codex-helpers.test.js, "a helper Fern starts is a row on Fern's list,
// named, counted while it runs and not once it completes", fails without
// helpers.
test('with helpers off, Fern\'s DELEGATE markers name the first agent and get the same answer as a reply with no helpers', async () => {
  for (const c of DELEGATE_CASES) {
    const seen = [];
    for (const withHelpers of [false, true]) {
      const convo = open(`off-del-${c.tag}${withHelpers ? '-h' : ''}`);
      h.writeCodexScenario([{
        match: { promptIncludes: `off delegate ${c.tag}` }, text: c.reply, awaitHelpers: withHelpers,
        helpers: withHelpers ? [{ nickname: 'ash' }, { nickname: 'rates' }] : [],
      }]);
      h.writeScenario([{ match: { agent: 'ash', promptIncludes: c.brief }, turn: [{ text: 'Ash took it.' }] }]);
      seen.push(await delegateOutcome(convo, `off delegate ${c.tag}`));
      assert.deepStrictEqual(helpersChanged(convo), [], `${c.tag}: no helpers_changed was sent`);
    }
    assert.deepStrictEqual(seen[0].delegation, { targetAgent: 'ash', context: c.brief }, `${c.tag}: the first marker names Ash, with its own brief`);
    assert.deepStrictEqual(seen[0].errors, [NO_LIVE_PROCESS], `${c.tag}: the server's answer, once, word for word`);
    assert.deepStrictEqual([seen[0].ash, seen[0].rowan], [0, 0], `${c.tag}: nobody was started`);
    assert.deepStrictEqual(seen[1], seen[0], `${c.tag}: the same answer, helper events or not`);
  }
});

// The cap's events for a conversation, from the workspace's events file.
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

// By design this passes before helpers existed too. Its sibling in
// codex-helpers.test.js, "a sixth helper is stopped: no row or count, then
// interrupted, its row shown stopped, Fern steered with one line and the
// refusal recorded, and nothing more reaches the person", fails without
// helpers.
test('with helpers off, six of Fern\'s helpers running at once are left to run: none is stopped, Fern is told nothing and no cap event is written', async () => {
  const convo = open('off-codex-six');
  const gate = hold('codex-six');
  h.clearInvocations();
  h.writeCodexScenario([{
    match: { promptIncludes: 'off six helpers' }, text: 'Fern waited for six.', awaitHelpers: true,
    helpers: ['rates', 'pipeline', 'deck', 'hooks', 'calendar', 'inbox'].map((nickname) => ({ nickname, untilFile: gate })),
  }]);
  const since = sayFern(convo, 'off six helpers');
  assert.ok(await h.waitUntil(() => appServerCalls('turn/start').length === 1, { timeout: 15000 }), 'Fern\'s turn started');
  // All six start and wait on the gate together.
  await h.delay(600);
  fs.writeFileSync(gate, 'go');
  const { msg: result } = await fernResult(convo, since);
  await turnDone(convo, since);
  assert.strictEqual(result.result, 'Fern waited for six.', 'Fern\'s turn waited for all six and carried on');
  await h.delay(200);
  assert.deepStrictEqual([...appServerCalls('turn/interrupt'), ...appServerCalls('turn/steer')], [], 'none was interrupted and Fern was not steered');
  assert.deepStrictEqual(capEvents(convo), [], 'no helper_cap event was written');
  assert.deepStrictEqual(helpersChanged(convo), [], 'no helpers_changed was sent');
  assert.strictEqual(helpers().runningCount(convo), 0, 'no helper is counted');
});

// By design this passes before helpers existed too. Its sibling in
// codex-helpers.test.js, "with helpers on, no feature flag or agent setting
// reaches the app-server", is the same check with the switch on.
test('with helpers off, no feature flag or agent setting reaches the app-server', async () => {
  const convo = open('off-flags');
  h.clearInvocations();
  h.writeCodexScenario([{ match: { promptIncludes: 'off flags' }, text: 'Plain.', awaitHelpers: true, helpers: [{ nickname: 'rates' }] }]);
  require('../../lib/runtime/codex-glue.js').shutdownCodexAppServer();
  const since = sayFern(convo, 'off flags');
  await turnDone(convo, since);
  const spawns = h.readInvocations().filter((i) => i.mode === 'app-server' && i.event === 'spawn');
  assert.ok(spawns.length >= 1, 'the app-server was started in this test');
  for (const s of spawns) assert.doesNotMatch(JSON.stringify(s.argv), /features|multi_agent|agents/, 'nothing in the argv');
  const starts = [...appServerCalls('thread/start'), ...appServerCalls('thread/resume')];
  assert.ok(starts.length >= 1);
  for (const s of starts) assert.doesNotMatch(JSON.stringify(s.params), /features|multi_agent|"agents"/, 'nothing in the thread params');
});

// By design this passes before helpers existed too. Its sibling in
// codex-helpers.test.js, "a helper's approval raises a card on Fern's turn
// naming the helper, and Allow answers accept on the helper's request",
// fails without helpers.
test('with helpers off, a helper\'s command approval is declined at once with no card, and Fern\'s turn carries on', async () => {
  const convo = open('off-approval');
  h.clearInvocations();
  h.writeCodexScenario([{
    match: { promptIncludes: 'off approval' }, text: 'FERN-AFTER', awaitHelpers: true,
    helpers: [{ nickname: 'rates', approval: { command: 'rm -rf build' } }],
  }]);
  const since = sayFern(convo, 'off approval');
  const { msg: result } = await fernResult(convo, since);
  await turnDone(convo, since);
  const decided = h.readInvocations().filter((i) => i.approvalDecision != null);
  assert.deepStrictEqual(decided.map((d) => d.approvalDecision), ['decline'], 'the helper\'s request was declined');
  assert.notStrictEqual(decided[0].threadId, appServerCalls('turn/start')[0].params.threadId, 'on the helper\'s thread, not Fern\'s');
  assert.deepStrictEqual(client.messages.slice(since).filter((m) => m.type === 'control_request' && m._conversationId === convo), [], 'no card');
  assert.strictEqual(result.result, 'FERN-AFTER', 'Fern\'s turn carried on to her reply');
  assert.deepStrictEqual(appServerCalls('turn/steer'), [], 'no line was steered');
  assert.deepStrictEqual(helpersChanged(convo), [], 'no helpers_changed was sent');
});

// STOPPING, WITH HELPERS OFF. A row's Stop, Stop all and a Codex lead's end
// leave everything as it was before helpers: nothing is written to a lead for
// them, and a Stop ends what it always ended.
//
// By design these pass before helpers could be stopped too. Each names its
// sibling, which shares its setup and fails there.
const controlLines = (convo) => h.readControlLines().filter((l) => l.convo === convo);
const livePid = (convo) => h.internal.chatProcesses.get(convo).process.pid;
// Every message the page got for a conversation, by its kind, its agent and
// the fields it carries, heartbeats left out.
const shapes = (convo, since) => client.messages.slice(since).filter((m) => m._conversationId === convo && m.subtype !== 'keepalive')
  .map((m) => [m.type, m.subtype || null, m._agent || null, Object.keys(m).sort()]);
// A Wren turn that starts a helper, ended with the helper still running, then
// another held open until its file exists: Wren is replying.
async function offReplying(tag) {
  const convo = open(`off-stop-${tag}`);
  const call = agentCall('Explore');
  const gate = hold(`stop-${tag}`);
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: `off starts ${tag}` }, helpers: true, running: true, turn: [{ text: 'Started one.' }, { agentTool: call.input, id: call.id }] },
    { match: { agent: 'wren', promptIncludes: `off replies ${tag}` }, untilFile: gate, turn: [{ text: 'Carried on.' }] },
  ]);
  const first = say(convo, `off starts ${tag}`);
  await turnDone(convo, first);
  const since = say(convo, `off replies ${tag}`);
  assert.ok(await h.waitUntil(() => h.readPrompts().some((p) => p.agent === 'wren' && p.prompt.includes(`off replies ${tag}`)), { timeout: 15000 }), 'Wren is replying');
  return { convo, call, gate, since };
}

// Its sibling in helpers-stop.test.js is "the others finish after a stop".
test('with helpers off, a row\'s Stop is ignored and writes nothing anywhere, while the lead replies and once it has', async () => {
  const { convo, call, gate, since } = await offReplying('row');
  const pid = livePid(convo);
  const prompts = h.readPrompts().length;
  const stored = (h.internal.loadTranscript(convo) || []).length;
  const stop = async () => {
    const at = client.messages.length;
    for (const toolUseId of [call.id, 'toolu_unknown', undefined]) client.send({ type: 'stop_helper', conversationId: convo, toolUseId });
    client.send({ type: 'get_conversations' });
    await client.waitFor((m) => m.type === 'conversations', { since: at, timeout: 10000, label: 'the stops were handled' });
    await h.delay(300);
    return shapes(convo, at);
  };
  assert.deepStrictEqual(await stop(), [], 'nothing is sent while Wren replies');
  assert.deepStrictEqual([controlLines(convo), h.readPrompts().length, (h.internal.loadTranscript(convo) || []).length], [[], prompts, stored], 'and nothing written');
  fs.writeFileSync(gate, 'go');
  await turnDone(convo, since);
  assert.ok(wrenReplies(convo).includes('Carried on.'), 'Wren\'s reply came to its end');
  assert.deepStrictEqual(await stop(), [], 'nothing is sent once she has replied');
  assert.deepStrictEqual([controlLines(convo), h.pidAlive(pid), livePid(convo)], [[], true, pid], 'and her process runs on');
});

// Its siblings in helpers-stop.test.js are "Stop all folds and is stored" and
// "the reply stops, the batch goes on".
test('with helpers off, cancel with or without all sends the messages it always has and ends the lead\'s process', async () => {
  const seen = [];
  for (const extra of [{}, { all: true }, { reply: true }]) {
    const { convo } = await offReplying(`cancel${Object.keys(extra).map((k) => `-${k}`).join('')}`);
    const pid = livePid(convo);
    const at = client.messages.length;
    client.send({ type: 'cancel', conversationId: convo, ...extra });
    assert.ok(await h.waitForPidExit(pid), 'her process ended');
    await turnDone(convo, at);
    await h.delay(300);
    assert.deepStrictEqual(controlLines(convo), [], 'no control line was written');
    assert.strictEqual(h.internal.chatProcesses.has(convo), false, 'nothing is left of it');
    seen.push(shapes(convo, at));
  }
  assert.deepStrictEqual(seen[0], [
    ['system', 'cancelled', 'wren', ['_agent', '_conversationId', '_processId', '_toolCalls', '_turnStartTime', 'duration_ms', 'subtype', 'type']],
    ['system', 'done', 'wren', ['_agent', '_conversationId', '_processId', 'code', 'subtype', 'type']],
  ]);
  assert.deepStrictEqual(seen[1], seen[0], 'the same for everyone as for the reply');
  assert.deepStrictEqual(seen[2], seen[0], 'and for a click on the reply\'s Stop');
});

// Its sibling in helpers-stop.test.js is "a second Stop between replies".
test('with helpers off, cancel with or without all does nothing to a lead that has replied, whatever its helpers do', async () => {
  const { convo, gate, since } = await offReplying('idle');
  fs.writeFileSync(gate, 'go');
  await turnDone(convo, since);
  const pid = livePid(convo);
  const at = client.messages.length;
  client.send({ type: 'cancel', conversationId: convo });
  client.send({ type: 'cancel', conversationId: convo, all: true });
  client.send({ type: 'get_conversations' });
  await client.waitFor((m) => m.type === 'conversations', { since: at, timeout: 10000, label: 'the cancels were handled' });
  await h.delay(300);
  assert.deepStrictEqual([shapes(convo, at), controlLines(convo), h.pidAlive(pid)], [[], [], true]);
});

// Its sibling in codex-helpers.test.js is "turn end ends running helpers".
test('with helpers off, Fern\'s turn ending while her helpers run interrupts none of them and keeps no row', async () => {
  const convo = open('off-codex-end');
  const gate = hold('codex-end');
  h.clearInvocations();
  h.writeCodexScenario([{ match: { promptIncludes: 'off codex end' }, text: 'Fern ended first.', helpers: [{ nickname: 'rates', untilFile: gate }, { nickname: 'deck', untilFile: gate }] }]);
  const since = sayFern(convo, 'off codex end');
  await turnDone(convo, since);
  const at = client.messages.length;
  await h.delay(400);
  assert.deepStrictEqual(appServerCalls('turn/interrupt'), [], 'her helpers run on');
  fs.writeFileSync(gate, 'go');
  await h.delay(400);
  assert.deepStrictEqual(shapes(convo, at), [], 'and their ends reach nobody');
  assert.deepStrictEqual([helpersChanged(convo), helpers().runningCount(convo), helpers().stateOf(convo)], [[], 0, undefined]);
});

// Its sibling in codex-helpers.test.js is "Codex Stop all".
test('with helpers off, cancel with or without all interrupts Fern\'s turn and none of her helpers', async () => {
  for (const extra of [{}, { all: true }]) {
    const convo = open(extra.all ? 'off-codex-all' : 'off-codex-cancel');
    const gate = hold(extra.all ? 'codex-all' : 'codex-cancel');
    h.clearInvocations();
    h.writeCodexScenario([{ match: { promptIncludes: 'off codex cancel' }, text: 'Never said.', untilFile: gate, helpers: [{ nickname: 'rates', untilFile: gate }] }]);
    const since = sayFern(convo, 'off codex cancel');
    assert.ok(await h.waitUntil(() => appServerCalls('turn/start').length === 1, { timeout: 15000 }), 'Fern\'s turn started');
    await h.delay(400);
    client.send({ type: 'cancel', conversationId: convo, ...extra });
    await turnDone(convo, since);
    await h.delay(400);
    const thread = appServerCalls('turn/start')[0].params.threadId;
    assert.deepStrictEqual(appServerCalls('turn/interrupt').map((i) => i.params.threadId), [thread], 'Fern\'s thread alone');
    assert.deepStrictEqual(helpersChanged(convo), [], 'no helpers_changed was sent');
    fs.writeFileSync(gate, 'go');
  }
});

// THE LINES FOR THE PERSON AND THE PROMPT, WITH HELPERS OFF: no line for a
// helper that failed, a lead that ended with helpers running or a file two
// helpers wrote, on either runtime, and each agent's prompt as it was.
const isLine = (m) => m.type === 'system' && (m.subtype === 'delegate_stopped' || m.subtype === 'room_overlap');
async function noLines(convo, since, reply) {
  await h.delay(500);
  const stored = h.internal.loadTranscript(convo) || [];
  assert.deepStrictEqual(stored.map((t) => [t.role, t.type || null]), [['user', null], ['agent', null]], 'the person\'s words and the reply');
  assert.ok(stored[1].text.includes(reply), 'in its own words');
  assert.deepStrictEqual(client.messages.slice(since).filter((m) => m._conversationId === convo && isLine(m)), [], 'no line reached the page');
  assert.ok(!(await historyOf(convo)).some((m) => m.role === 'system'), 'nor the history');
}

// By design this passes before the lines existed too. Its sibling in
// helpers-lines.test.js, "a lead that ends has its own line, then its batch's
// overlap", has the same two writes and the same end with helpers on, and
// fails there.
test('with helpers off, a helper that fails, a lead that ends with one running and a file both wrote leave no line', async () => {
  const convo = open('off-lines');
  const calls = [agentCall('Explore'), agentCall('Plan')];
  const wrote = (c) => ({ raw: fx.helperToolUse(c.id, 'Write', { file_path: path.join(h.workspaceDir, 'Rates.md'), content: 'x' }) });
  h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'off lines turn' }, exitAfterTurn: 1, turn: [
    { text: 'Two at once.' },
    ...calls.map((c) => ({ agentTool: c.input, id: c.id })),
    ...calls.map((c) => ({ raw: fx.taskStarted({ taskId: `task_${c.id}`, toolUseId: c.id, subagentType: c.input.subagent_type }) })),
    ...calls.map(wrote),
    { raw: fx.taskNotification({ taskId: `task_${calls[0].id}`, toolUseId: calls[0].id, status: 'failed', error: 'gave up' }) },
  ] }]);
  const since = say(convo, 'off lines turn');
  assert.ok(await h.waitUntil(() => client.messages.slice(since).some((m) => m._conversationId === convo && m.type === 'result'), { timeout: 15000 }), 'Wren answered');
  assert.ok(await h.waitUntil(() => !h.internal.chatProcesses.has(convo), { timeout: 15000 }), 'and her process ended');
  await noLines(convo, since, 'Two at once.');
});

// By design this passes before the lines existed too. Its siblings in
// codex-helpers.test.js, "a Codex lead's turn that ends completed names the
// helpers it ended, in one line after the batch's record" and "two Codex
// helpers that changed the same file are named once, after Fern's reply and
// the batch's record", have the same helpers on, and fail there.
test('with helpers off, a Codex helper that fails, a turn that ends with one running and a file both changed leave no line', async () => {
  const convo = open('off-codex-lines');
  const gate = hold('codex-lines');
  const items = [{ type: 'fileChange', paths: ['Deck.md'] }];
  h.writeCodexScenario([{ match: { promptIncludes: 'off codex lines' }, text: 'Fern ended first.', helpers: [
    { nickname: 'rates', items, status: 'failed', error: 'gave up' }, { nickname: 'deck', items, untilFile: gate },
  ] }]);
  const since = sayFern(convo, 'off codex lines');
  await turnDone(convo, since);
  fs.writeFileSync(gate, 'go');
  await noLines(convo, since, 'Fern ended first.');
});

// Each line of each prompt, as it was before the prompt said anything of
// helpers: the orchestrator's, a lead's, a Codex lead's and an agent's with no
// team. A line changed on purpose is changed in the fixture with it.
//
// By design this passes before the prompt rules existed too. Its sibling in
// room-prompt.test.js, "the switch is read when a prompt is built: on, off and
// on again, each lead's prompt follows it", builds the same team's and fails
// there.
test('with helpers off, each agent\'s prompt is as it was, line by line', () => {
  const config = require('../../lib/config.js');
  const prompt = require('../../lib/agents/prompt.js');
  const { discoverAgents, invalidateAgentCache } = require('../../lib/agents/discovery.js');
  const { scratchDir } = require('../../lib/runtime/claude.js');
  const { lines, prompts } = require('../fixtures/prompts-helpers-off.json');
  const home = config.getWorkspace();
  const deps = prompt.wirePromptDeps({ discoverSkills: () => [], detectCodexCached: () => ({ installed: false, authenticated: false }) });
  try {
    config.setWorkspace(makeWorkspace({ seenBefore: false, agents: {
      cos: agentFile({ name: 'cos', displayName: 'Cos', type: 'orchestrator', role: 'Router', order: 0 }),
      ash: agentFile({ name: 'ash', displayName: 'Ash', role: 'Writing', order: 1, reportsTo: 'cos' }),
      sky: agentFile({ name: 'sky', displayName: 'Sky', role: 'Editing', order: 2, reportsTo: 'ash' }),
      wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 3, reportsTo: 'cos' }),
      'example-research-lead': agentFile({ name: 'example-research-lead', displayName: 'Rowan', role: 'Research', order: 4, reportsTo: 'wren' }),
      fern: agentFile({ name: 'fern', displayName: 'Fern', role: 'Lead', order: 5, reportsTo: 'cos', runtime: 'codex' }),
      reed: agentFile({ name: 'reed', displayName: 'Reed', role: 'Numbers', order: 6, reportsTo: 'fern' }),
    } }));
    invalidateAgentCache();
    assert.deepStrictEqual(Object.keys(prompts), ['Cos', 'Wren', 'Fern', 'Rowan']);
    for (const [name, want] of Object.entries(prompts)) {
      const built = prompt.buildSystemPrompt(discoverAgents().find((a) => a.displayName === name))
        .split(scratchDir() + path.sep).join('<scratch>')
        .split(Intl.DateTimeFormat().resolvedOptions().timeZone).join('<timezone>');
      assert.deepStrictEqual(built.split('\n'), want.map((i) => lines[i]), name);
    }
  } finally {
    prompt.wirePromptDeps(deps);
    config.setWorkspace(home);
    invalidateAgentCache();
  }
});
