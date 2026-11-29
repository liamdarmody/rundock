'use strict';
// THE REPLY'S STOP, THROUGH THE SERVER AND A LEAD'S PROCESS.
//
// Claude Code's interrupt spares a lead's helpers only where it was told that
// each has a stop of its own, is new enough to read that, and the helpers work
// in the background. The server tells each process once, before its first
// message, and offers the reply's Stop only where all of it holds. The stub
// reads the declaration, and ends what an interrupt ends, as Claude Code does
// (stub-claude, THE DECLARATION).
//
// The switch is a module attribute, turned on here after boot, and the
// workspace's hook settings are written again so every agent started
// afterwards puts its Agent calls to the hook.
//
// The team: Wren leads; Ash reports to Wren. Fern leads on Codex.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/harness.js');
const { agentFile } = require('../helpers/workspace.js');
const { MARKERS } = require('../fixtures/stream-json.js');
const helpers = require('../../lib/delegation/helpers.js');

let client;
before(async () => {
  await h.boot({
    agents: {
      wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 1 }),
      ash: agentFile({ name: 'ash', displayName: 'Ash', order: 2, reportsTo: 'wren' }),
      fern: agentFile({ name: 'fern', displayName: 'Fern', role: 'Lead', order: 3, runtime: 'codex', body: 'You are Fern.' }),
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
const say = (convo, text, extra = {}) => {
  const since = client.messages.length;
  client.send({ type: 'chat', conversationId: convo, agent: 'wren', content: text, ...extra });
  return since;
};
const file = (name) => path.join(h.workspaceDir, `reply-${name}`);
const of = (convo, since, want) => client.messages.slice(since).filter((m) => m._conversationId === convo && want(m));
const results = (convo, since = 0) => of(convo, since, (m) => m.type === 'result');
const dones = (convo, since = 0) => of(convo, since, (m) => m.type === 'system' && m.subtype === 'done');
async function until(check, label) {
  assert.ok(await h.waitUntil(check, { timeout: 20000 }), label);
}
const spawns = (convo) => h.readInvocations().filter((i) => i.env && i.env.RUNDOCK_CONVO_ID === convo);

// ---------------------------------------------------------------------------
// Declared once, before the first message
// ---------------------------------------------------------------------------

// What each process of a conversation read on its stdin, in the order the
// processes started: a declaration as its exact request, and anything else as
// its type. Only for a scenario that logs it.
const read = (convo) => spawns(convo).map((i) => h.readStdinLines().filter((l) => l.pid === i.pid).map((l) => {
  const line = JSON.parse(l.line);
  return line.type === 'control_request' ? line.request : line.type;
}));
const DECLARED = { subtype: 'initialize', perTaskStopAffordance: true };
const LOGGED = { logStdin: true };

test('a lead, the teammate it hands over to and the lead started again are each declared to once, before their first message', async () => {
  const convo = open('declare-chain');
  const back = `handed back ${++seq}`;
  h.writeScenario([
    { match: { agent: 'wren', promptIncludes: 'declare the chain' }, turn: [{ agentTool: { subagent_type: 'ash', description: 'Draft it', prompt: 'ash brief for the chain' }, id: `toolu_reply_chain_${++seq}` }] },
    { match: { agent: 'ash', promptIncludes: 'ash brief for the chain' }, turn: [{ text: `${back}. ${MARKERS.COMPLETE}` }] },
    { match: { agent: 'wren', promptIncludes: ['[SYSTEM: pipeline-complete]', back] }, turn: [{ text: '<silent>' }] },
  ], LOGGED);
  say(convo, 'declare the chain');
  await until(() => read(convo).length === 3 && read(convo).every((lines) => lines.includes('user')), 'Wren, Ash and Wren again each read a message');
  assert.deepStrictEqual(spawns(convo).map((i) => [i.agent, i.resume !== null]), [['wren', false], ['ash', false], ['wren', true]]);
  assert.deepStrictEqual(read(convo), Array(3).fill([DECLARED, 'user']));
});

test('a resumed lead, and one started for a single message, are declared to once, before that message', async () => {
  const convo = open('declare-resumed');
  h.writeScenario([{ match: { promptIncludes: 'carry on' }, turn: [{ text: 'Carrying on.' }] }], LOGGED);
  const since = say(convo, 'carry on', { sessionId: 'stub-prior-session' });
  await until(() => dones(convo, since).length === 1, 'the resumed lead answered');
  assert.strictEqual(spawns(convo)[0].resume, 'stub-prior-session');
  assert.deepStrictEqual(read(convo), [[DECLARED, 'user']]);
  const next = say(convo, 'carry on, and on');
  await until(() => dones(convo, next).length === 1, 'and answered again');
  assert.deepStrictEqual(read(convo), [[DECLARED, 'user', 'user']], 'a later message is declared to nobody');

  const single = open('declare-single');
  process.env.RUNDOCK_LEGACY_SPAWN = '1';
  try {
    const at = say(single, 'carry on alone');
    await until(() => dones(single, at).length === 1, 'the single message was answered');
  } finally {
    delete process.env.RUNDOCK_LEGACY_SPAWN;
  }
  assert.ok(spawns(single)[0].print, 'by a process of its own');
  assert.deepStrictEqual(read(single), [[DECLARED, 'user']]);
});

// By design this passes before anything was declared. Its sibling, "a resumed
// lead, and one started for a single message, are declared to once, before
// that message", shares its setup and fails there.
test('a Codex lead is declared to nowhere', async () => {
  const convo = open('declare-codex');
  h.clearInvocations();
  h.writeScenario([], LOGGED);
  h.writeCodexScenario([{ match: { promptIncludes: 'a turn of fern' }, text: 'FERN-HERE' }]);
  const since = say(convo, 'a turn of fern', { agent: 'fern' });
  await until(() => dones(convo, since).length === 1, 'Fern answered');
  const calls = h.readInvocations();
  assert.ok(calls.some((i) => i.mode === 'app-server' && i.method === 'turn/start'), 'on the app-server');
  assert.ok(!JSON.stringify(calls).includes('perTaskStopAffordance'));
  assert.deepStrictEqual([spawns(convo), h.readStdinLines().filter((l) => l.convo === convo)], [[], []], 'and no Claude Code process was started');
});

// The lead's process ends with the answer still in its pipe: whole, or cut
// short, with no line break after it.
const ANSWER = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'declared', response: { commands: [{ name: 'example', description: 'An example.' }] } } });
for (const [how, tail] of [['whole', ANSWER], ['cut short', ANSWER.slice(0, -30)]]) {
  test(`a declaration's answer never reaches the page: ${how}, as its process ends`, async () => {
    const convo = open('declare-tail');
    h.writeScenario([{ match: { agent: 'wren', promptIncludes: 'end with it' }, crash: 1, crashTail: tail }], LOGGED);
    const since = say(convo, 'end with it');
    await until(() => dones(convo, since).length === 1, 'its process ended');
    assert.deepStrictEqual(of(convo, since, (m) => m.type === 'control_response' || m.type === 'raw'), []);
    assert.deepStrictEqual(read(convo), [[DECLARED, 'user']], 'and it was declared to');
  });
}
