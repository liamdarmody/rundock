'use strict';
// A conversation's first message waits briefly for the agent's connectors,
// through the real server and the stub runtime: what each process reads and
// when, what a window is told, and that a connector's settings reach nobody.
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/harness.js');
const { MARKERS } = require('../fixtures/stream-json.js');
const helpers = require('../../lib/delegation/helpers.js');
const wait = require('../../lib/runtime/connector-wait.js');

const shipped = { ...wait };
// Planted in each connector's settings, as a secret there would be.
const PLANTED = 'planted-connector-setting';
const connector = (status) => ({ name: 'notes', status, config: { url: 'https://example.com', headers: { Authorization: PLANTED } } });
const LOADING = { servers: [connector('pending')] };
const LOADED = { servers: [connector('connected')] };

const logged = [];
const real = {};
let client;
before(async () => {
  for (const how of ['log', 'info', 'warn', 'error']) {
    real[how] = console[how];
    console[how] = (...args) => { logged.push(args.map(String).join(' ')); };
  }
  await h.boot();
  client = await h.connect();
});
after(async () => {
  Object.assign(console, real);
  await h.shutdown();
});
beforeEach(() => { Object.assign(wait, { ASK_AGAIN_MS: 20, LOADING_LIMIT_MS: 60000, ANSWER_LIMIT_MS: 60000 }); });
afterEach(() => { Object.assign(wait, shipped); });

// Written whole, since a stub reads it again for each line it is sent.
function scenario(rules, mcpStatus, extra = {}) {
  const file = path.join(h.workspaceDir, 'stub-scenario.json');
  fs.writeFileSync(`${file}.next`, JSON.stringify({ logStdin: true, control: { mcp_status: mcpStatus }, ...extra, rules }));
  fs.renameSync(`${file}.next`, file);
}
function say(convo, content, { agent = 'chief-of-staff', ...extra } = {}) {
  const since = client.messages.length;
  client.send({ type: 'chat', conversationId: convo, agent, content, ...extra });
  return since;
}
const of = (convo, since, pred) => client.messages.slice(since).filter((m) => m._conversationId === convo && pred(m));
const told = (convo, since = 0) => of(convo, since, (m) => m.subtype === 'connectors_waiting');
const started = (convo) => h.readInvocations().filter((i) => i.env && i.env.RUNDOCK_CONVO_ID === convo);
// What each process of a conversation read, bar the declaration.
const read = (convo) => started(convo).map((i) => h.readStdinLines().filter((l) => l.pid === i.pid).map((l) => JSON.parse(l.line))
  .map((l) => (l.type === 'user' ? 'message' : l.request.subtype)).filter((l) => l !== 'initialize'));
const until = async (pred, label) => assert.ok(await h.waitUntil(pred, { timeout: 20000 }), label);
const result = (convo, since) => client.waitForEvent('result', null, convo, { since, timeout: 20000 });
const ANSWERS = [{ match: { promptIncludes: 'hello' }, turn: [{ text: 'Hello.' }] }];

test('a conversation\'s first message reaches its agent once nothing is pending, and both windows are told while it waits', async () => {
  scenario(ANSWERS, [LOADING]);
  const since = say('wait-first', 'hello there');
  await until(() => read('wait-first')[0]?.length >= 3, 'asked, and asked again');
  assert.ok(read('wait-first')[0].every((l) => l === 'mcp_status'), 'and the message is held');
  const row = (c) => c.messages.find((m) => m.type === 'active_processes').processes.find((p) => p.conversationId === 'wait-first');
  const reloaded = await h.connect();
  await reloaded.waitFor((m) => m.type === 'active_processes');
  assert.strictEqual(row(reloaded).gettingReady, true, 'a window that opens now is told');
  scenario(ANSWERS, [LOADED]);
  await result('wait-first', since);
  const lines = read('wait-first')[0];
  assert.deepStrictEqual([lines.indexOf('message'), lines.filter((l) => l === 'message').length], [lines.length - 1, 1], 'once, after the last answer');
  const { _processId } = of('wait-first', since, (m) => m.subtype === 'process_started')[0];
  assert.deepStrictEqual(told('wait-first').map((m) => [m.waiting, m._processId]), [[true, _processId], [false, _processId]]);
  const later = await h.connect();
  await later.waitFor((m) => m.type === 'active_processes');
  assert.strictEqual('gettingReady' in row(later), false);
  // A later message to the same process waits for nothing.
  scenario(ANSWERS, [LOADING]);
  await result('wait-first', say('wait-first', 'hello again'));
  assert.strictEqual(told('wait-first').length, 2);
});

test('a handoff\'s brief waits for the agent it goes to, and so does the one handed back to', async () => {
  scenario([
    { match: { agent: 'chief-of-staff', promptIncludes: 'write it' }, turn: [{ agentTool: { subagent_type: 'content-lead', description: 'Draft it', prompt: 'the brief' }, id: 'toolu_wait_handoff' }] },
    { match: { agent: 'content-lead', promptIncludes: 'the brief' }, turn: [{ text: `Drafted. ${MARKERS.COMPLETE}` }] },
    { match: { agent: 'chief-of-staff' }, turn: [{ text: '<silent>' }] },
  ], [LOADING, LOADING, LOADED]);
  say('wait-handoff', 'write it');
  await until(() => read('wait-handoff').length === 3 && read('wait-handoff').every((l) => l.includes('message')), 'each read its message');
  assert.deepStrictEqual(read('wait-handoff'), Array(3).fill(['mcp_status', 'mcp_status', 'mcp_status', 'message']));
  const delegate = of('wait-handoff', 0, (m) => m.subtype === 'agent_switch')[0]._processId;
  assert.deepStrictEqual(told('wait-handoff').filter((m) => m._processId === delegate).map((m) => m.waiting), [true, false]);
});

test('with nothing pending, no window is told of a wait', async () => {
  scenario(ANSWERS, [{ servers: [connector('needs-auth'), connector('failed')] }]);
  await result('wait-none', say('wait-none', 'hello there'));
  assert.deepStrictEqual(read('wait-none'), [['mcp_status', 'message']]);
  assert.deepStrictEqual(told('wait-none'), []);
});

test('a Stop during the wait ends the process, which never reads the message', async () => {
  wait.LOADING_LIMIT_MS = 700;
  scenario(ANSWERS, [LOADING]);
  const since = say('wait-stop', 'hello there');
  await until(() => told('wait-stop').length === 1, 'it waits');
  const { process: proc } = h.internal.chatProcesses.get('wait-stop');
  client.send({ type: 'cancel', conversationId: 'wait-stop' });
  await client.waitForEvent('system', 'done', 'wait-stop', { since });
  assert.strictEqual(wait.isWaiting(proc), false);
  await h.delay(1000);
  assert.ok(!read('wait-stop')[0].includes('message'));
  assert.deepStrictEqual(h.readPrompts().filter((p) => p.prompt.includes('hello there') && p.pid === proc.pid), []);
  await result('wait-stop', (scenario(ANSWERS, [LOADED]), say('wait-stop', 'hello once more')));
});

test('a resume refused while its message is held starts again with that message, once', async () => {
  scenario(ANSWERS, [LOADED], { deadSessions: ['gone-session'], refusalExitMs: 300 });
  const since = say('wait-refused', 'hello there', { sessionId: 'gone-session' });
  await until(() => h.internal.chatProcesses.has('wait-refused'), 'it started');
  say('wait-refused', 'hello as well');
  await until(() => of('wait-refused', since, (m) => m.type === 'result').length === 2, 'both were answered');
  assert.strictEqual(of('wait-refused', since, (m) => m.type === 'system' && m.subtype === 'info').length, 1, 'it started afresh');
  assert.deepStrictEqual(h.readPrompts().filter((p) => /hello (there|as well)$/.test(p.prompt)).slice(-2).map((p) => p.prompt.split('\n').pop()), ['hello there', 'hello as well']);
});

for (const on of [true, false]) {
  test(`two messages sent while one connector loads are read whole, once and in order, with helpers ${on ? 'on' : 'off'}`, async () => {
    const was = helpers.HELPERS_ENABLED;
    helpers.HELPERS_ENABLED = on;
    try {
      const convo = `wait-two-${on}`;
      const sent = ['hello  one\n"quoted" \ud83d\ude80   end ', ' hello  two\n\n\\"again\\" \ud83e\udd9c\t  end', 'hello after'];
      // Each line as the process read it, bar the questions and the declaration.
      const lines = () => started(convo).flatMap((i) => h.readStdinLines().filter((l) => l.pid === i.pid).map((l) => l.line)).filter((l) => !l.startsWith('{"type":"control_request"'));
      scenario(ANSWERS, [LOADING]);
      const since = say(convo, sent[0]);
      await until(() => told(convo).length === 1, 'the first is held');
      say(convo, sent[1]);
      await until(() => of(convo, since, (m) => m.subtype === 'process_started').length === 2, 'the second has been taken');
      // Whatever was written before a question is read before it.
      const asked = read(convo)[0].length;
      await until(() => read(convo)[0].length >= asked + 3, 'and the process has read on since');
      assert.deepStrictEqual(lines(), [], 'neither has arrived');
      scenario(ANSWERS, [LOADED]);
      const answered = (n) => until(() => of(convo, since, (m) => m.type === 'result').length >= n, `${n} are answered`);
      await answered(2);
      // One more, which anything written twice would come before.
      say(convo, sent[2]);
      await answered(3);
      const ids = lines().map((l) => JSON.parse(l).uuid);
      assert.strictEqual(new Set(ids).size, on ? 3 : 1, 'with helpers on, each has its own id');
      assert.deepStrictEqual(lines(), sent.map((content, i) => JSON.stringify({ type: 'user', ...(on ? { uuid: ids[i] } : {}), message: { role: 'user', content } })));
    } finally { helpers.HELPERS_ENABLED = was; }
  });
}

test('a window that was away during the wait is not told of it late', async () => {
  scenario(ANSWERS, [LOADING]);
  say('wait-away', 'hello there');
  await until(() => h.internal.chatProcesses.has('wait-away'), 'it started');
  for (const ws of h.internal.wss.clients) ws.terminate();
  const { process: proc } = h.internal.chatProcesses.get('wait-away');
  await until(() => wait.isWaiting(proc), 'it waits');
  client = await h.connect();
  await client.waitFor((m) => m.type === 'active_processes');
  scenario(ANSWERS, [LOADED]);
  await until(() => told('wait-away').length === 1, 'told the wait is over');
  client.send({ type: 'flush_buffer' });
  await h.delay(200);
  assert.deepStrictEqual(told('wait-away').map((m) => m.waiting), [false]);
});

// The stub's `crashTail` is written as its process ends, with no line break.
const ANSWER = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'x', response: { mcpServers: LOADING.servers } } });
for (const on of [true, false]) {
  test(`a connector's settings reach no window, log or stored file, with helpers ${on ? 'on' : 'off'}`, async () => {
    const was = helpers.HELPERS_ENABLED;
    helpers.HELPERS_ENABLED = on;
    const watching = await h.connect();
    try {
      const convo = `wait-planted-${on}`;
      scenario(ANSWERS, [LOADING, LOADING, LOADED]);
      await result(convo, say(convo, 'hello there'));
      for (const [how, tail] of [['whole', ANSWER], ['cut', ANSWER.slice(0, -2)]]) {
        scenario([{ match: { promptIncludes: 'end with it' }, crash: 1, crashTail: tail }], [LOADED]);
        const ending = `${convo}-${how}`;
        await client.waitForEvent('system', 'done', ending, { since: say(ending, 'end with it') });
      }
    } finally { helpers.HELPERS_ENABLED = was; }
    const seen = JSON.stringify([client.messages, watching.messages]);
    assert.ok(!seen.includes(PLANTED) && !/control_response|mcpServers/.test(seen), 'no window');
    assert.ok(logged.length > 0 && !logged.join('\n').includes(PLANTED), 'no log');
    const files = [h.workspaceDir, process.env.HOME].flatMap((dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('stub-')).map((e) => path.join(e.parentPath, e.name)));
    assert.ok(files.length > 0);
    assert.deepStrictEqual(files.filter((f) => fs.readFileSync(f, 'utf8').includes(PLANTED)), [], 'no stored file');
  });
}
