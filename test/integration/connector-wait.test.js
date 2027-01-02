'use strict';
// A conversation's first message waits briefly for the agent's connectors,
// through the real server and the stub runtime: what each process reads and
// when, what a window is told, which of them a reply that says it couldn't use
// one has a card for, which one that card, or a failing routine's notice, may
// start a sign-in for, and that a connector's settings reach nobody.
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const h = require('../helpers/harness.js');
const { MARKERS } = require('../fixtures/stream-json.js');
const scheduler = require('../../lib/scheduler.js');
const helpers = require('../../lib/delegation/helpers.js');
const wait = require('../../lib/runtime/connector-wait.js');
const reconnect = require('../../lib/runtime/connector-reconnect.js');
const { getWorkspace } = require('../../lib/config.js');

const shipped = { ...wait };
const shippedReconnect = { ...reconnect };
// Planted in each connector's settings, as a secret there would be.
const PLANTED = 'planted-connector-setting';
const connector = (status, name = 'notes') => ({ name, status, config: { url: 'https://example.com', headers: { Authorization: PLANTED } } });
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
beforeEach(() => { Object.assign(wait, { ASK_AGAIN_MS: 20, LOADING_LIMIT_MS: 60000, ANSWER_LIMIT_MS: 60000, STATUS_LIMIT_MS: 60000 }); });
afterEach(() => { Object.assign(wait, shipped); Object.assign(reconnect, shippedReconnect); });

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

// ── a connector an agent couldn't use ───────────────────────────────────────

const FERNMAIL = 'claude.ai Fernmail';
const issues = (...names) => names.map((name) => `<!-- RUNDOCK:CONNECTOR_ISSUE name=${name} -->`).join('\n');
const servers = (fernmail, notes) => ({ servers: [connector(fernmail, FERNMAIL), connector(notes)] });
const cards = (convo) => of(convo, 0, (m) => m.subtype === 'connector_issue').map((m) => [m.name, m.lapsed, m._agent]);
const COS = 'chief-of-staff';
const askedTwice = (convo) => until(() => read(convo)[0]?.filter((l) => l === 'mcp_status').length === 2, 'asked as it started, and once the reply ended');

// A second connector that gets a card shows when the first would have had its
// own, since the cards of one reply are sent together.
for (const [what, now, first, second] of [
  ['one signed out has the lapsed card, and each connector named has its own', [servers('needs-auth', 'failed')], true, false],
  ['one that failed has the other card', [servers('failed', 'needs-auth')], false, true],
  ['one still loading has the other card', [servers('pending', 'needs-auth')], false, true],
  ['one that is connected has none', [servers('connected', 'failed')], null, false],
  ['one that is not listed has none', [{ servers: [connector('failed')] }], null, false],
  ['with an error for an answer, the earlier one is used', [servers('needs-auth', 'failed'), 'error'], true, false],
  ['with no answer in time, the earlier one is used', [servers('failed', 'needs-auth'), 'none'], false, true],
  ['one the earlier answer listed as connected has none', [servers('connected', 'failed'), 'error'], null, false],
  ['one the earlier answer did not list has none', [{ servers: [connector('failed')] }, 'error'], null, false],
]) {
  test(`a reply that says it couldn't use two connectors: ${what}`, async () => {
    if (now[1] === 'none') wait.STATUS_LIMIT_MS = 200;
    const convo = `issue-${what.replace(/\W+/g, '-')}`;
    scenario([{ match: { promptIncludes: 'hello' }, turn: [{ text: `I couldn't look.\n${issues('Fernmail', 'notes')}` }] }], now.length > 1 ? now : [LOADED, ...now]);
    await result(convo, say(convo, 'hello there'));
    const expected = [[FERNMAIL, first, COS], ['notes', second, COS]].filter((card) => card[1] !== null);
    await until(() => cards(convo).length >= expected.length, 'the cards came');
    assert.deepStrictEqual(cards(convo), expected);
  });
}

test('a process that never listed its connectors gives no card', async () => {
  scenario([{ match: { promptIncludes: 'hello' }, turn: [{ text: issues('Fernmail') }] }, { match: { promptIncludes: 'next' }, turn: [{ text: 'Next.' }] }], ['error']);
  await result('issue-unknown', say('issue-unknown', 'hello there'));
  await askedTwice('issue-unknown');
  // Its answer to the question comes before its answer to this.
  await result('issue-unknown', say('issue-unknown', 'next please'));
  assert.deepStrictEqual(cards('issue-unknown'), []);
});

// Each is followed by the end of its process, which answers nothing first.
const HANDED = { subagent_type: 'content-lead', description: 'Draft it', prompt: 'the brief' };
for (const [what, agent, turn] of [
  ['hands back', 'content-lead', [{ text: `Done what I could.\n${issues('Fernmail')}\n${MARKERS.COMPLETE}` }]],
  ['hands over', COS, [{ text: `I couldn't look.\n${issues('Fernmail')}` }, { agentTool: HANDED, id: 'toolu_issue_over' }]],
  ['hands over with no words but the call\'s own', COS, [{ agentTool: { ...HANDED, description: `Handing this over. ${issues('Fernmail')}` }, id: 'toolu_issue_call' }]],
  ['is stopped from handing over', 'content-lead', [{ text: `I couldn't look.\n${issues('Fernmail')}` }, { agentTool: { ...HANDED, subagent_type: 'lead-designer' }, id: 'toolu_issue_blocked' }]],
]) {
  test(`a reply that says it couldn't use a connector and then ${what} uses the earlier answer`, async (t) => {
    // With helpers on, a call it may not make is refused and its turn goes on.
    if (what.startsWith('is stopped')) h.helpersOff(t);
    const convo = `issue-${what.replace(/\W+/g, '-')}`;
    scenario([
      { match: { agent, promptIncludes: 'hello' }, turn },
      { match: {}, turn: [{ text: 'Thank you.' }] },
    ], [servers('needs-auth', 'connected'), 'none']);
    say(convo, 'hello there', { agent });
    await until(() => cards(convo).length > 0, 'the card came');
    assert.deepStrictEqual(cards(convo), [[FERNMAIL, true, agent]]);
  });
}

test('a handover that names one connector in the agent\'s words and another in the call\'s description has a card for each', async () => {
  const convo = 'issue-over-both';
  scenario([
    { match: { agent: COS, promptIncludes: 'hello' }, turn: [{ text: `I couldn't look.\n${issues('notes')}` }, { agentTool: { ...HANDED, description: `Handing this over. ${issues('Fernmail')}` }, id: 'toolu_issue_both' }] },
    { match: {}, turn: [{ text: 'Thank you.' }] },
  ], [servers('needs-auth', 'failed'), 'none']);
  const since = say(convo, 'hello there');
  await client.waitForEvent('system', 'agent_switch', convo, { since, timeout: 20000 });
  await until(() => cards(convo).length > 0, 'the cards came');
  assert.deepStrictEqual(cards(convo), [['notes', false, COS], [FERNMAIL, true, COS]]);
});

for (const [what, marker] of [['whole', issues('Fernmail')], ['unfinished', '<!-- RUNDOCK:CONNECTOR_ISSUE name=Fernmail']]) {
  test(`the conversation list's preview never shows the marker, ${what}`, async () => {
    const convo = `issue-preview-${what}`;
    scenario([{ match: { promptIncludes: 'hello' }, turn: [{ text: `I couldn't look. ${marker}` }] }], [LOADED]);
    await result(convo, say(convo, 'hello there'));
    client.send({ type: 'save_conversation', conversation: { id: convo, agentId: COS, title: 'A look', status: 'active' } });
    const since = client.messages.length;
    client.send({ type: 'get_conversations' });
    const { msg } = await client.waitFor((m) => m.type === 'conversations', { since });
    assert.strictEqual(msg.conversations.find((c) => c.id === convo).lastMessagePreview, "I couldn't look.");
  });
}

// Nothing planted has reached what the windows were sent, a log or a stored file.
function plantedNowhere(...sent) {
  const seen = JSON.stringify(sent);
  assert.ok(!seen.includes(PLANTED) && !/control_response|mcpServers/.test(seen), 'no window');
  assert.ok(logged.length > 0 && !logged.join('\n').includes(PLANTED), 'no log');
  const files = [h.workspaceDir, process.env.HOME].flatMap((dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith('stub-')).map((e) => path.join(e.parentPath, e.name)));
  assert.ok(files.length > 0);
  assert.deepStrictEqual(files.filter((f) => fs.readFileSync(f, 'utf8').includes(PLANTED)), [], 'no stored file');
}

// The stub's `crashTail` is written as its process ends, with no line break.
const ANSWER = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'x', response: { mcpServers: LOADING.servers } } });
for (const on of [true, false]) {
  test(`a connector's settings reach no window, log or stored file, with helpers ${on ? 'on' : 'off'}`, async () => {
    const was = helpers.HELPERS_ENABLED;
    helpers.HELPERS_ENABLED = on;
    const watching = await h.connect();
    const convo = `wait-planted-${on}`;
    try {
      scenario([{ match: { promptIncludes: 'hello' }, turn: [{ text: issues('notes') }] }], [LOADING, LOADING, LOADED, { servers: [connector('needs-auth')] }]);
      await result(convo, say(convo, 'hello there'));
      await until(() => cards(convo).length === 1, 'and its card came');
      for (const [how, tail] of [['whole', ANSWER], ['cut', ANSWER.slice(0, -2)]]) {
        scenario([{ match: { promptIncludes: 'end with it' }, crash: 1, crashTail: tail }], [LOADED]);
        const ending = `${convo}-${how}`;
        await client.waitForEvent('system', 'done', ending, { since: say(ending, 'end with it') });
      }
    } finally { helpers.HELPERS_ENABLED = was; }
    // Each look is after the card, which only the last answer, its settings with it, calls for.
    for (const { messages } of [client, watching]) {
      assert.deepStrictEqual(messages.filter((m) => m.subtype === 'connector_issue' && m._conversationId === convo),
        [{ type: 'system', subtype: 'connector_issue', name: 'notes', lapsed: true, _agent: COS, _conversationId: convo }]);
    }
    plantedNowhere(client.messages, watching.messages);
    const replies = fs.readdirSync(h.workspaceDir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name.includes(convo));
    assert.ok(replies.some((e) => fs.readFileSync(path.join(e.parentPath, e.name), 'utf8').includes(issues('notes'))), 'the reply is stored');
  });
}

// ── signing in to a connector from its card ─────────────────────────────────

async function post(route, body, headers = h.authHeaders()) {
  const res = await fetch(`http://127.0.0.1:${h.port}${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return res.ok ? res.json() : res.status;
}
const signIn = (conversation, name, headers) => post('/api/connector/sign-in', { conversation, name }, headers);
const logins = () => h.readInvocations().filter((i) => i.argv[0] === 'mcp');
const signInEnded = (name, headers) => post('/api/connector/sign-in-ended', { name }, headers);
const OK = { ok: true };
const STILL_GOING = { ok: true, going: true };
const REFUSED = { ok: false };
// A conversation whose agent said it couldn't use each connector listed.
async function listedIn(convo, statuses, extra = {}) {
  const list = { servers: Object.entries(statuses).map(([name, status]) => connector(status, name)) };
  scenario([{ match: { promptIncludes: 'hello' }, turn: [{ text: `I couldn't look.\n${issues(...Object.keys(statuses), 'Larkbook')}` }] }], [list], extra);
  const had = cards(convo).length;
  await result(convo, say(convo, 'hello there'));
  const due = Object.values(statuses).filter((status) => status !== 'connected').length;
  await until(() => cards(convo).length === had + due, 'its cards came');
}

test('a sign-in starts only from a window, for a connector last given as signed out in that conversation', async () => {
  const convo = 'signin-which';
  const before = logins().length;
  await listedIn(convo, { [FERNMAIL]: 'needs-auth', notes: 'failed', '--help': 'needs-auth' });
  for (const [what, ...args] of [
    ['a name only the marker gave', convo, 'Larkbook'],
    ['a listed one that was never signed out', convo, 'notes'],
    ['a name that starts with a dash', convo, '--help'],
    ['the name without its prefix', convo, 'Fernmail'],
    ['another conversation', 'signin-other', FERNMAIL],
    ['no name', convo, undefined],
    ['a list for a name', convo, [FERNMAIL]],
  ]) assert.deepStrictEqual(await signIn(...args), REFUSED, what);
  assert.strictEqual(await signIn(convo, FERNMAIL, h.hookHeaders(convo)), 401, "the permission hook's token");
  assert.strictEqual(await signIn(convo, FERNMAIL, {}), 401, 'no key');
  assert.strictEqual(logins().length, before, 'and none of them, nor the marker, started a process');

  assert.deepStrictEqual(await signIn(convo, FERNMAIL), OK);
  assert.strictEqual(logins().length, before + 1);
  await listedIn(convo, { [FERNMAIL]: 'connected', notes: 'failed' });
  assert.deepStrictEqual(await signIn(convo, FERNMAIL), REFUSED, 'one given as connected since');
  assert.strictEqual(logins().length, before + 1);
  await listedIn(convo, { [FERNMAIL]: 'needs-auth' });
  assert.deepStrictEqual(await signIn(convo, FERNMAIL), OK, 'and signed out again');
});

// Claude Code's answer to the last thing it was asked, given by hand.
async function answersLate(convo, status) {
  const { process: proc } = h.internal.chatProcesses.get(convo);
  const { request_id } = linesOf(proc.pid).findLast((l) => l.request?.subtype === 'mcp_status');
  proc.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: { mcpServers: [connector(status, FERNMAIL)] } } }) + '\n'));
}
for (const when of ["a later process's first wait", 'a check']) {
  test(`one given as connected after ${when} was over is not signed in to`, async () => {
    const convo = `signin-late-${when.length}`;
    await listedIn(convo, { [FERNMAIL]: 'needs-auth' });
    scenario(ANSWERS, ['none']);
    if (when === 'a check') {
      reconnect.CHECK_LIMIT_MS = 600;
      assert.deepStrictEqual(await check(convo, FERNMAIL), { result: 'unknown' });
    } else {
      await end(convo);
      wait.ANSWER_LIMIT_MS = 300;
      await result(convo, say(convo, 'hello again'));
    }
    assert.deepStrictEqual(await signIn(convo, FERNMAIL), OK, 'not answered yet');
    const before = logins().length;
    await answersLate(convo, 'connected');
    assert.deepStrictEqual(await signIn(convo, FERNMAIL), REFUSED);
    assert.strictEqual(logins().length, before, 'and nothing was started');
  });
}

test('the command is the fixed words and the name as one argument, in the workspace, with no shell', async () => {
  const name = 'Wren $(touch planted-a); touch planted-b & "`touch planted-c`';
  await listedIn('signin-words', { [name]: 'needs-auth' });
  assert.deepStrictEqual(await signIn('signin-words', name), OK);
  const started = logins().at(-1);
  assert.deepStrictEqual([started.argv, fs.realpathSync(started.cwd)], [['mcp', 'login', name], fs.realpathSync(h.workspaceDir)]);
  assert.deepStrictEqual([started.env.RUNDOCK, started.env.RUNDOCK_CONVO_ID, started.env.RUNDOCK_HOOK_TOKEN], [null, null, null]);
  assert.deepStrictEqual(fs.readdirSync(h.workspaceDir).filter((f) => f.startsWith('planted')), []);
});

test('while a sign-in runs no second one for that connector starts there, and it goes with its workspace', async () => {
  reconnect.SIGN_IN_ANSWER_MS = 100;
  const open = path.join(h.workspaceDir, 'stub-login-over');
  const before = logins().length;
  await listedIn('signin-twice', { [FERNMAIL]: 'needs-auth', notes: 'needs-auth' }, { login: { untilFile: open } });
  assert.deepStrictEqual(await Promise.all([signIn('signin-twice', FERNMAIL), signIn('signin-twice', FERNMAIL)]), [STILL_GOING, STILL_GOING], 'both hear that it is open');
  assert.deepStrictEqual(await signIn('signin-twice', FERNMAIL), STILL_GOING);
  assert.deepStrictEqual(await signIn('signin-twice', 'notes'), STILL_GOING);
  await until(() => logins().length >= before + 2, 'they started');
  assert.deepStrictEqual(logins().slice(before).map((i) => i.argv[2]).sort(), [FERNMAIL, 'notes'], 'another connector has its own');
  const [first, second] = logins().slice(before).map((i) => i.pid);
  fs.writeFileSync(open, '');
  for (const pid of [first, second]) assert.ok(await h.waitForPidExit(pid), 'it ended');
  fs.rmSync(open);
  await h.delay(50);
  assert.deepStrictEqual(await signIn('signin-twice', FERNMAIL), STILL_GOING);
  await until(() => logins().length === before + 3, 'and once it is over one starts again');
  assert.ok(h.pidAlive(logins().at(-1).pid));
  h.internal.killAllChildren();
  assert.ok(await h.waitForPidExit(logins().at(-1).pid), 'a switch of workspace, or a stop, ends it');
  reconnect.SIGN_IN_LIMIT_MS = 300;
  assert.deepStrictEqual(await signIn('signin-twice', 'notes'), STILL_GOING);
  await until(() => logins().length === before + 4, 'one more starts');
  assert.ok(await h.waitForPidExit(logins().at(-1).pid), 'and one nobody finishes ends by itself');
});

test('two conversations that ask for the same connector at once share one sign-in, and another starts once it is over', async () => {
  reconnect.SIGN_IN_ANSWER_MS = 100;
  const over = path.join(h.workspaceDir, 'stub-login-over');
  const both = ['signin-shared-a', 'signin-shared-b'];
  for (const convo of both) await listedIn(convo, { [FERNMAIL]: 'needs-auth' }, { login: { untilFile: over } });
  const before = logins().length;
  const ask = () => Promise.all(both.map((convo) => signIn(convo, FERNMAIL)));
  assert.deepStrictEqual(await ask(), [STILL_GOING, STILL_GOING], 'each hears that it is open');
  await until(() => logins().length > before, 'it started');
  await h.delay(300);
  assert.strictEqual(logins().length, before + 1, 'and no second one');
  fs.writeFileSync(over, '');
  assert.deepStrictEqual(await signInEnded(FERNMAIL), OK);
  assert.deepStrictEqual(await signIn(both[1], FERNMAIL), OK);
  assert.strictEqual(logins().length, before + 2);
  fs.rmSync(over);
});

test('a sign-in that fails, or cannot be started, is answered so, and nothing the command prints goes anywhere', async () => {
  const convo = 'signin-fails';
  const prints = `${PLANTED} https://example.com/sign-in\n`;
  await listedIn(convo, { [FERNMAIL]: 'needs-auth' }, { login: { exit: 3, prints } });
  const answers = [await signIn(convo, FERNMAIL)];
  assert.deepStrictEqual(answers, [REFUSED]);
  for (const how of ['absent', 'throws']) {
    reconnect.spawn = (program, args, options) => {
      if (how === 'throws') throw new Error('not started');
      return shippedReconnect.spawn(path.join(h.workspaceDir, 'no-such-program'), args, options);
    };
    answers.push(await signIn(convo, FERNMAIL));
    assert.deepStrictEqual(answers.at(-1), REFUSED, how);
  }
  reconnect.spawn = shippedReconnect.spawn;
  scenario(ANSWERS, [LOADED], { login: { prints } });
  answers.push(await signIn(convo, FERNMAIL));
  assert.deepStrictEqual(answers.at(-1), OK);
  plantedNowhere(client.messages, answers);
});

test('a sign-in answered while it still ran says afterwards how it ended, and one Rundock ends did not fail', async () => {
  reconnect.SIGN_IN_ANSWER_MS = 100;
  const convo = 'signin-after';
  const over = path.join(h.workspaceDir, 'stub-login-over');
  await listedIn(convo, { [FERNMAIL]: 'needs-auth' });
  assert.deepStrictEqual(await signInEnded('Larkbook'), OK, 'one that was never started');
  for (const [exit, answer] of [[3, REFUSED], [0, OK]]) {
    scenario(ANSWERS, [LOADED], { login: { untilFile: over, exit } });
    assert.deepStrictEqual(await signIn(convo, FERNMAIL), STILL_GOING);
    let heard = null;
    const asking = signInEnded(FERNMAIL).then((said) => { heard = said; });
    await h.delay(50);
    assert.strictEqual(heard, null, 'nothing is said while it runs');
    fs.writeFileSync(over, '');
    await asking;
    fs.rmSync(over);
    assert.deepStrictEqual(heard, answer, `it exits with ${exit}`);
    assert.deepStrictEqual(await signInEnded(FERNMAIL), answer, 'and to one who asks once it has ended');
  }
  assert.strictEqual(await signInEnded(FERNMAIL, h.hookHeaders(convo)), 401);

  assert.deepStrictEqual(await signIn(convo, FERNMAIL), STILL_GOING);
  let asking = signInEnded(FERNMAIL);
  await h.delay(50);
  h.internal.killAllChildren();
  assert.deepStrictEqual(await asking, OK, 'the workspace was left');
  reconnect.SIGN_IN_LIMIT_MS = 300;
  assert.deepStrictEqual(await signIn(convo, FERNMAIL), STILL_GOING);
  assert.deepStrictEqual(await signInEnded(FERNMAIL), OK, 'nobody finished it');
  reconnect.SIGN_IN_ANSWER_MS = 60000;
  const before = logins().length;
  asking = signIn(convo, FERNMAIL);
  await until(() => logins().length === before + 1, 'it started');
  h.internal.killAllChildren();
  assert.deepStrictEqual(await asking, OK, 'nor one it ends before it has answered');
});

// ── checking it once the person has signed in ───────────────────────────────

const check = (conversation, name, headers) => post('/api/connector/check', { conversation, name }, headers);
const RECONNECT = { type: 'control_request', request: { subtype: 'mcp_reconnect', serverName: FERNMAIL } };
// The processes started for a check since `before` of them were.
const checkers = (before = 0) => h.readInvocations().filter((i) => i.argv.includes('--print') && i.argv[0] !== 'mcp').slice(before);
const linesOf = (pid) => h.readStdinLines().filter((l) => l.pid === pid).map((l) => JSON.parse(l.line));
const end = async (convo) => {
  const { process: proc } = h.internal.chatProcesses.get(convo);
  proc.kill('SIGKILL');
  await until(() => !h.internal.chatProcesses.has(convo), 'its process has gone');
};
const LISTING = (reconnected, status = 'needs-auth') => [{ servers: [{ ...connector(status, FERNMAIL), reconnected }] }];

for (const gone of [false, true]) {
  for (const [what, reconnected, answer, sure, extra = {}] of [
    ['connected is connected', 'connected', 'success', 'connected'],
    ['connected is connected, though the reconnect said it failed', 'connected', 'error', 'connected'],
    ['still signed out is not yet, though the reconnect said it worked', 'needs-auth', 'success', 'not-yet'],
    ['failed is not yet', 'failed', 'error', 'not-yet'],
    ['pending is asked for again until it changes', ['pending', 'pending', 'connected'], 'success', 'connected'],
    ['pending to the end is not known', 'pending', 'success', 'unknown', { limit: 1500 }],
    ['one that is no longer listed is not known', null, 'success', 'unknown', { limit: 1500, unlisted: true, status: [{ servers: [connector('connected')] }] }],
    ['an error for the status is not known', null, 'success', 'unknown', { status: 'error' }],
    ['a reconnect with no answer is not known', 'connected', 'none', 'unknown', { limit: 1500 }],
  ]) {
    test(`a check by ${gone ? 'a new process, the conversation\'s having gone' : "the conversation's process"}: ${what}`, async () => {
      const convo = `check-${gone}-${what.replace(/\W+/g, '-')}`;
      const before = checkers().length;
      await listedIn(convo, { [FERNMAIL]: 'needs-auth' });
      const { pid } = started(convo)[0];
      if (gone) await end(convo);
      if (extra.limit) reconnect.CHECK_LIMIT_MS = extra.limit;
      const stored = () => fs.readdirSync(path.join(h.workspaceDir, '.rundock'), { recursive: true }).filter((f) => f.includes(convo)).map((f) => fs.readFileSync(path.join(h.workspaceDir, '.rundock', f), 'utf8'));
      const history = stored();
      assert.ok(history.length > 0);
      scenario(ANSWERS, extra.status || LISTING(reconnected), { control: { mcp_status: extra.status || LISTING(reconnected), mcp_reconnect: answer } });
      assert.deepStrictEqual(await check(convo, FERNMAIL), { result: sure });

      const own = checkers(before);
      assert.strictEqual(own.length, gone ? 1 : 0);
      const lines = linesOf(gone ? own[0].pid : pid);
      const at = lines.findLastIndex((l) => l.request?.subtype === 'mcp_reconnect');
      // A new process that never lists it is never asked to reconnect it.
      if (gone && extra.unlisted) assert.strictEqual(at, -1);
      else assert.deepStrictEqual({ ...lines[at], request_id: undefined }, { ...RECONNECT, request_id: undefined });
      if (answer !== 'none') assert.strictEqual(lines[at + 1].request.subtype, 'mcp_status', 'the status is asked for after the reconnect');
      if (gone) {
        assert.ok(lines.every((l) => l.type === 'control_request'), 'it is sent no message');
        assert.ok(!own[0].resume && !own[0].agent && !own[0].env.RUNDOCK_CONVO_ID, "and is not the conversation's");
        assert.ok(await h.waitForPidExit(own[0].pid), 'and is ended');
        assert.ok(!h.internal.chatProcesses.has(convo));
      }
      assert.deepStrictEqual(stored(), history, 'the conversation is as it was');
      assert.deepStrictEqual(await signIn(convo, FERNMAIL), sure === 'connected' ? REFUSED : OK, 'and it may be signed in to again unless it is connected');
    });
  }
}

test("a connector that loads only once it is reconnected is, by the conversation's process", async () => {
  const convo = 'check-pending';
  await listedIn(convo, { [FERNMAIL]: 'needs-auth' });
  reconnect.CHECK_LIMIT_MS = 3000;
  scenario(ANSWERS, LISTING('connected', 'pending'));
  assert.deepStrictEqual(await check(convo, FERNMAIL), { result: 'connected' });
});

test('a new process is asked to reconnect a connector only once it has listed it and it has loaded', async () => {
  const convo = 'check-loads';
  await listedIn(convo, { [FERNMAIL]: 'needs-auth' });
  await end(convo);
  const before = checkers().length;
  scenario(ANSWERS, [LOADED, LISTING('connected', 'pending')[0], ...LISTING('connected')]);
  assert.deepStrictEqual(await check(convo, FERNMAIL), { result: 'connected' });
  assert.deepStrictEqual(linesOf(checkers(before)[0].pid).map((l) => l.request.subtype).filter((l) => l !== 'initialize'),
    ['mcp_status', 'mcp_status', 'mcp_status', 'mcp_reconnect', 'mcp_status']);
});

// A stand-in for a conversation's process: what it lists in turn, the last one
// kept, and what it lists once a reconnect it can do has been asked for. It can
// do none until it has given its last list.
for (const [what, lists, then, answer, asked] of [
  ['has only just started is asked again once it has loaded the connector', [null, 'pending', 'needs-auth'], 'connected', 'connected', 2],
  ['had only just started, and still cannot use it, is asked no more than twice', [null, 'pending', 'needs-auth'], 'failed', 'not-yet', 2],
  ['had loaded the connector is asked once', ['needs-auth'], 'failed', 'not-yet', 1],
]) {
  test(`a conversation's process that ${what}`, async () => {
    const convo = `check-fresh-${what.replace(/\W+/g, '-')}`;
    const seen = [];
    let given = 0;
    let status = null;
    const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    proc.stdin = { write(line) {
      const { request_id, request } = JSON.parse(line);
      seen.push(request.subtype);
      const loaded = given >= lists.length || lists.length === 1;
      let response = { subtype: 'error', request_id, error: 'no such connector' };
      if (request.subtype === 'mcp_status') {
        const now = status || lists[Math.min(given++, lists.length - 1)];
        response = { subtype: 'success', request_id, response: { mcpServers: now ? [{ name: FERNMAIL, status: now }] : [] } };
      } else if (loaded) status = then;
      setImmediate(() => proc.stdout.emit('data', JSON.stringify({ type: 'control_response', response }) + '\n'));
      return true;
    } };
    reconnect.noteListed(getWorkspace(), { conversation: convo }, [{ name: FERNMAIL, status: 'needs-auth' }]);
    reconnect.CHECK_LIMIT_MS = 3000;
    assert.deepStrictEqual(await reconnect.check({ conversation: convo }, FERNMAIL, () => proc), { result: answer });
    assert.strictEqual(seen[0], 'mcp_reconnect');
    assert.strictEqual(seen.filter((s) => s === 'mcp_reconnect').length, asked);
  });
}

test('a check is given 30 seconds, and only a window may ask for one, for a connector the conversation was told about', async () => {
  assert.strictEqual(shippedReconnect.CHECK_LIMIT_MS, 30000);
  const convo = 'check-who';
  await listedIn(convo, { [FERNMAIL]: 'needs-auth', notes: 'failed' });
  await end(convo);
  const before = checkers().length;
  assert.strictEqual(await check(convo, FERNMAIL, h.hookHeaders(convo)), 401);
  assert.strictEqual(await check(convo, FERNMAIL, {}), 401);
  for (const name of ['Larkbook', 'notes', undefined]) assert.deepStrictEqual(await check(convo, name), { result: 'unknown' });
  assert.strictEqual(checkers().length, before, 'and nothing was started');
});

test('a message after a check goes to the process that answered, or to a new one that resumes the session', async () => {
  const convo = 'check-then';
  await listedIn(convo, { [FERNMAIL]: 'needs-auth' });
  scenario(ANSWERS, LISTING('connected'));
  assert.deepStrictEqual(await check(convo, FERNMAIL), { result: 'connected' });
  const since = say(convo, 'hello again');
  const { session_id: sessionId } = (await result(convo, since)).msg || of(convo, since, (m) => m.type === 'result')[0];
  assert.strictEqual(started(convo).length, 1, 'the same process');
  assert.deepStrictEqual(read(convo)[0].slice(-3), ['mcp_reconnect', 'mcp_status', 'message']);

  await end(convo);
  assert.deepStrictEqual(await check(convo, FERNMAIL), { result: 'connected' });
  scenario(ANSWERS, [{ servers: [connector('pending', FERNMAIL)] }, { servers: [connector('connected', FERNMAIL)] }]);
  await result(convo, say(convo, 'hello once more', { sessionId }));
  assert.strictEqual(started(convo).length, 2);
  assert.strictEqual(started(convo)[1].resume, sessionId);
  assert.deepStrictEqual(read(convo)[1], ['mcp_status', 'mcp_status', 'message'], 'after the usual wait');
});

// Each process is at `pending` until the conversation has another one.
const idle = () => {};
for (const [what, before, during, own] of [
  ['starts while a new one is asked', end, idle, 1],
  ['follows one that went while it was asked', idle, end, 1],
  ['takes the place of the one asked', idle, (convo) => { h.internal.chatProcesses.get(convo).needsRosterRefresh = true; }, 0],
]) {
  test(`a check says connected only once the conversation's process has been reconnected too: one that ${what}`, async () => {
    const convo = `check-replaced-${what.replace(/\W+/g, '-')}`;
    await listedIn(convo, { [FERNMAIL]: 'needs-auth' });
    await before(convo);
    const had = checkers().length;
    scenario(ANSWERS, LISTING('pending'));
    const asking = check(convo, FERNMAIL);
    const asked = () => [started(convo)[0], ...checkers(had)].some((i) => linesOf(i.pid).some((l) => l.request?.subtype === 'mcp_reconnect'));
    await until(asked, 'one was asked');
    await during(convo);
    await result(convo, say(convo, 'hello again'));
    scenario(ANSWERS, LISTING('connected'));
    assert.deepStrictEqual(await asking, { result: 'connected' });
    assert.strictEqual(checkers(had).length, own);
    await result(convo, say(convo, 'hello once more'));
    assert.strictEqual(started(convo).length, 2);
    const lines = read(convo)[1];
    assert.ok(lines.includes('mcp_reconnect'), 'it was reconnected');
    assert.deepStrictEqual(lines.slice(-2), ['mcp_status', 'message'], 'and asked, before the next message');
  });
}

test("a check during a turn is answered by the conversation's process, and the turn goes on", async () => {
  const convo = 'check-busy';
  await listedIn(convo, { [FERNMAIL]: 'needs-auth' });
  const untilFile = path.join(h.workspaceDir, 'stub-turn-over');
  scenario([{ match: { promptIncludes: 'take your time' }, untilFile, turn: [{ text: 'There.' }] }], LISTING('connected'));
  const since = say(convo, 'take your time');
  await until(() => read(convo)[0].at(-1) === 'message', 'the turn has started');
  assert.deepStrictEqual(await check(convo, FERNMAIL), { result: 'connected' });
  assert.deepStrictEqual(of(convo, since, (m) => m.type === 'result'), []);
  fs.writeFileSync(untilFile, '');
  await result(convo, since);
  assert.strictEqual(started(convo).length, 1);
});

test('a check whose process ends before it answers asks a new one, and one left running goes with the workspace', async () => {
  const convo = 'check-ends';
  await listedIn(convo, { [FERNMAIL]: 'needs-auth' });
  const held = (answer) => scenario(ANSWERS, [], { control: { mcp_status: LISTING('connected'), mcp_reconnect: answer } });
  held('none');
  let asked = check(convo, FERNMAIL);
  await until(() => read(convo)[0].at(-1) === 'mcp_reconnect', 'it was asked');
  held('success');
  await end(convo);
  assert.deepStrictEqual(await asked, { result: 'connected' });

  held('none');
  const before = checkers().length;
  asked = Promise.all([check(convo, FERNMAIL), check(convo, FERNMAIL)]);
  await until(() => checkers(before).some((i) => linesOf(i.pid).at(-1)?.request.subtype === 'mcp_reconnect'), 'a new one was asked');
  h.internal.killAllChildren();
  assert.deepStrictEqual(await asked, [{ result: 'unknown' }, { result: 'unknown' }]);
  assert.strictEqual(checkers(before).length, 1, 'two asks share one');
  assert.ok(await h.waitForPidExit(checkers(before)[0].pid));
});

// ── signing in from a failing routine's notice ──────────────────────────────

const signInRun = (run, name, headers) => post('/api/connector/sign-in', { run, name }, headers);
const CONNECTED = { ok: false, connected: true };
let runs = 0;
/** The record a failed run left, naming a connector, which Rundock has no memory of: one from before a restart, or one an agent wrote. */
function recorded(name) {
  const id = `7d1e0c52-0000-4000-8000-${String(++runs).padStart(12, '0')}`;
  const dir = path.join(h.workspaceDir, '.rundock', 'runs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, agent: COS, routine: 'Inbox Triage', trigger: 'scheduled', status: 'failed', startedAt: new Date().toISOString(), connector: name }));
  return id;
}
/** A run that failed here, now, while Claude Code listed Fernmail as signed out. */
async function failedHere() {
  scenario([{ match: {}, turn: [{ text: `${issues('Fernmail')}\nRUN STATUS: failed: no mail` }] }], [servers('needs-auth', 'failed')]);
  const key = `${COS}:run-${++runs}`;
  h.internal.executeRoutine(h.internal.discoverAgents().find((a) => a.id === COS), { name: `run-${runs}`, schedule: 'every day at 09:00', prompt: 'Read it' }, key);
  const { id } = scheduler.runningRuns().find((r) => r.key === key);
  const record = () => scheduler.readRunRecords().find((r) => r.id === id);
  await until(() => record().status !== 'running', 'the run ended');
  assert.strictEqual(record().connector, FERNMAIL);
  return id;
}
const counts = () => [logins().length, checkers().length];

test('a sign-in for a run that failed here starts at once, until the connector is given as connected for it', async () => {
  const id = await failedHere();
  const [logged0, asked0] = counts();
  assert.deepStrictEqual(await signInRun(id, FERNMAIL), OK);
  assert.deepStrictEqual(counts(), [logged0 + 1, asked0], 'with no other process asked first');
  assert.deepStrictEqual(logins().at(-1).argv, ['mcp', 'login', FERNMAIL]);
  scenario(ANSWERS, LISTING('connected'));
  assert.deepStrictEqual(await post('/api/connector/check', { run: id, name: FERNMAIL }), { result: 'connected' });
  scenario(ANSWERS, [servers('connected', 'failed')]);
  assert.deepStrictEqual(await signInRun(id, FERNMAIL), CONNECTED, 'then a new process is asked');
  assert.deepStrictEqual(counts(), [logged0 + 1, asked0 + 2]);
});

for (const [what, list, answer, { name = FERNMAIL, limit } = {}] of [
  ['signed out starts it', [servers('needs-auth', 'failed')], OK],
  ['loading and then signed out starts it', [servers('pending', 'failed'), servers('pending', 'failed'), servers('needs-auth', 'failed')], OK],
  ['connected says so', [servers('connected', 'failed')], CONNECTED],
  ['loading and then connected says so', [servers('pending', 'failed'), servers('connected', 'failed')], CONNECTED],
  ['loading to the end is refused', [servers('pending', 'failed')], REFUSED, { limit: 1500 }],
  ['failed is refused', [servers('failed', 'needs-auth')], REFUSED],
  ['disabled is refused', [servers('disabled', 'needs-auth')], REFUSED],
  ['not listed is refused', [servers('needs-auth', 'needs-auth')], REFUSED, { name: 'Larkbook' }],
  ['listed under a fuller name is refused', [servers('needs-auth', 'failed')], REFUSED, { name: 'Fernmail' }],
  ['an error for an answer is refused', ['error'], REFUSED],
  ['no answer is refused', ['none'], REFUSED, { limit: 1500 }],
]) {
  test(`after a restart a new process is asked before any sign-in, and sent no message: ${what}`, async () => {
    if (limit) reconnect.CHECK_LIMIT_MS = limit;
    const id = recorded(name);
    scenario(ANSWERS, list);
    const [logged0, asked0] = counts();
    assert.deepStrictEqual(await signInRun(id, name), answer);
    assert.deepStrictEqual(logins().slice(logged0).map((i) => i.argv), answer.ok ? [['mcp', 'login', name]] : []);
    const [own, ...more] = checkers(asked0);
    assert.deepStrictEqual(more, [], 'one was asked');
    const lines = linesOf(own.pid);
    assert.ok(lines.length > 0 && lines.every((l) => l.type === 'control_request' && l.request.subtype === 'mcp_status'), 'for its list alone');
    assert.ok(await h.waitForPidExit(own.pid), 'and it is ended');
  });
}

test('no process at all is started for a name that could not be one, for the permission hook\'s token, or for a conversation nobody had', async () => {
  const [id, dashed] = [recorded(FERNMAIL), recorded('--help')];
  scenario(ANSWERS, [{ servers: [connector('needs-auth', FERNMAIL), connector('needs-auth', '--help')] }]);
  const before = counts();
  assert.deepStrictEqual(await signInRun(dashed, '--help'), REFUSED);
  for (const name of [undefined, '', [FERNMAIL]]) assert.deepStrictEqual(await signInRun(id, name), REFUSED);
  assert.deepStrictEqual(await signInRun([id], FERNMAIL), REFUSED);
  assert.deepStrictEqual(await signIn(id, FERNMAIL), REFUSED, 'a conversation never asks');
  assert.strictEqual(await signInRun(id, FERNMAIL, h.hookHeaders(id)), 401);
  assert.strictEqual(await signInRun(id, FERNMAIL, {}), 401);
  assert.deepStrictEqual(counts(), before);
});

test('two presses share one question and one sign-in, and a question going on goes with its workspace', async () => {
  const id = recorded(FERNMAIL);
  reconnect.SIGN_IN_ANSWER_MS = 100;
  const open = path.join(h.workspaceDir, 'stub-run-login-over');
  scenario(ANSWERS, [servers('pending', 'failed'), servers('needs-auth', 'failed')], { login: { untilFile: open } });
  let [logged0, asked0] = counts();
  assert.deepStrictEqual(await Promise.all([signInRun(id, FERNMAIL), signInRun(id, FERNMAIL)]), [STILL_GOING, STILL_GOING]);
  await until(() => logins().length > logged0, 'it started');
  assert.deepStrictEqual(counts(), [logged0 + 1, asked0 + 1]);
  fs.writeFileSync(open, '');

  const other = recorded(FERNMAIL);
  scenario(ANSWERS, [servers('pending', 'failed')]);
  [logged0, asked0] = counts();
  const asked = signInRun(other, FERNMAIL);
  await until(() => checkers(asked0).some((i) => linesOf(i.pid).length > 1), 'it was asked');
  h.internal.killAllChildren();
  assert.deepStrictEqual(await asked, REFUSED);
  assert.ok(await h.waitForPidExit(checkers(asked0)[0].pid));
  assert.strictEqual(logins().length, logged0);
});

test('a sign-in for a run that was still running says how it ended, and another press is answered by that one', async () => {
  reconnect.SIGN_IN_ANSWER_MS = 100;
  const over = path.join(h.workspaceDir, 'stub-run-login-ends');
  for (const [exit, answer] of [[3, REFUSED], [0, OK]]) {
    const id = recorded(FERNMAIL);
    scenario(ANSWERS, [servers('needs-auth', 'failed')], { login: { untilFile: over, exit } });
    const [logged0, asked0] = counts();
    for (let i = 0; i < 2; i++) assert.deepStrictEqual(await signInRun(id, FERNMAIL), STILL_GOING);
    await until(() => logins().length > logged0, 'it started');
    assert.deepStrictEqual(counts(), [logged0 + 1, asked0 + 1]);
    const ended = post('/api/connector/sign-in-ended', { run: id, name: FERNMAIL });
    fs.writeFileSync(over, '');
    assert.deepStrictEqual(await ended, answer, `it exits with ${exit}`);
    fs.rmSync(over);
  }
});

test("a check for a run asks a new process, never the conversation's named beside it", async () => {
  const convo = 'check-beside-a-run';
  await listedIn(convo, { [FERNMAIL]: 'needs-auth' });
  const had = read(convo)[0].length;
  const id = await failedHere();
  scenario(ANSWERS, LISTING('connected'));
  const before = checkers().length;
  assert.deepStrictEqual(await post('/api/connector/check', { run: id, conversation: convo, name: FERNMAIL }), { result: 'connected' });
  assert.strictEqual(checkers(before).length, 1);
  assert.strictEqual(read(convo)[0].length, had);
});

// An agent can write a run's record under any id, a conversation's included.
function recordedAs(id) {
  const from = recorded(FERNMAIL);
  const file = (name) => path.join(h.workspaceDir, '.rundock', 'runs', `${name}.json`);
  fs.writeFileSync(file(id), JSON.stringify({ ...JSON.parse(fs.readFileSync(file(from), 'utf8')), id }));
}
const checkRun = (run) => post('/api/connector/check', { run, name: FERNMAIL });

test("what a conversation was told is no leave to sign in for a run with its id, and the run's answer changes nothing for it", async () => {
  const convo = 'one-id-conversation';
  await listedIn(convo, { [FERNMAIL]: 'needs-auth' });
  recordedAs(convo);
  const logged0 = logins().length;
  for (const [status, answer] of [['failed', REFUSED], ['connected', CONNECTED]]) {
    scenario(ANSWERS, [servers(status, 'failed')]);
    const before = checkers().length;
    assert.deepStrictEqual(await signInRun(convo, FERNMAIL), answer);
    assert.deepStrictEqual([logins().length, checkers().length], [logged0, before + 1], 'a new process is asked, and no sign-in starts');
  }
  const now = counts();
  assert.deepStrictEqual(await checkRun(convo), { result: 'unknown' }, 'nor was the run ever told that it is signed out');
  assert.deepStrictEqual(counts(), now);
  assert.deepStrictEqual(await signIn(convo, FERNMAIL), OK, "the conversation's own still does");
  assert.strictEqual(logins().length, logged0 + 1);
});

test("what a run was told is no leave to sign in for a conversation with its id, and the conversation's answer changes nothing for it", async () => {
  const id = await failedHere();
  const before = counts();
  assert.deepStrictEqual(await signIn(id, FERNMAIL), REFUSED);
  assert.deepStrictEqual(await check(id, FERNMAIL), { result: 'unknown' });
  assert.deepStrictEqual(counts(), before, 'no process is started');
  await listedIn(id, { [FERNMAIL]: 'needs-auth' });
  await listedIn(id, { [FERNMAIL]: 'connected' });
  assert.deepStrictEqual(await signIn(id, FERNMAIL), REFUSED, 'the conversation has it connected');
  const now = counts();
  assert.deepStrictEqual(await signInRun(id, FERNMAIL), OK);
  assert.deepStrictEqual(counts(), [now[0] + 1, now[1]], "and the run's sign-in starts at once, as before");
});

test('a check of a run and one of a conversation with its id are two questions', async () => {
  const id = await failedHere();
  await listedIn(id, { [FERNMAIL]: 'needs-auth' });
  scenario(ANSWERS, LISTING('connected'));
  const [, asked0] = counts();
  const connected = { result: 'connected' };
  assert.deepStrictEqual(await Promise.all([check(id, FERNMAIL), checkRun(id)]), [connected, connected]);
  assert.strictEqual(checkers(asked0).length, 1, 'a new process for the run');
  assert.ok(read(id)[0].includes('mcp_reconnect'), "and the conversation's own for it");
});

test('nothing but each name and status leaves a check, or a run that is signed in for', () => {
  plantedNowhere(client.messages, scheduler.readRunRecords());
});
