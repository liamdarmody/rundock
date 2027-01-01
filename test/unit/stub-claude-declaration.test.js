'use strict';
// THE STUB `claude` ANSWERS A DECLARATION, AND AN INTERRUPT, AS CLAUDE CODE DID.
//
// Claude Code 2.1.332, measured: an interrupt ends every helper of the turn
// unless the client has said, in an `initialize` control request, that it shows
// a stop for each task (`perTaskStopAffordance`). With that said, the helpers
// in the background carry on and the ones in the foreground end with the turn.
// Each one it ends is reported killed before the turn's own result, which is an
// error. A foreground one's call is answered first, as an error.
//
// The stub does this only for a scenario that gives `control.initialize`. Every
// suite of helpers runs on the stub, so one that doesn't ask is as it was.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { makeTempDir, cleanup } = require('../helpers/workspace.js');
const { readAppendedLog } = require('../helpers/appended-log.js');

const STUB = path.join(__dirname, '..', 'helpers', 'stub-claude', 'claude');
const HOME = makeTempDir('rundock-stub-declaration-home-');
const running = new Set();
after(() => {
  for (const child of running) child.kill('SIGKILL');
  cleanup();
});

// The stub, started as a conversation is, with `scenario` as its script. What
// it wrote is `lines`, and `wait` settles once one of them is as asked.
function start(scenario) {
  const dir = makeTempDir('rundock-stub-declaration-');
  const file = (name) => path.join(dir, name);
  fs.writeFileSync(file('stub-scenario.json'), JSON.stringify(typeof scenario === 'function' ? scenario(file) : scenario));
  const child = spawn(process.execPath, [STUB, '--output-format', 'stream-json', '--input-format', 'stream-json', '--agent', 'wren'], {
    cwd: dir, env: { ...process.env, HOME, RUNDOCK_CONVO_ID: 'c1' }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  running.add(child);
  child.on('close', () => running.delete(child));
  const stub = { lines: [], file };
  const waiting = new Set();
  let rest = '';
  child.stdout.on('data', (d) => {
    rest += d;
    const all = rest.split('\n');
    rest = all.pop();
    for (const l of all.filter(Boolean)) stub.lines.push(JSON.parse(l));
    for (const check of waiting) check();
  });
  stub.send = (line) => child.stdin.write(`${JSON.stringify(line)}\n`);
  stub.wait = (want, label) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(check); reject(new assert.AssertionError({ message: `${label}: ${JSON.stringify(stub.lines)}` })); }, 15000);
    const check = () => {
      const found = stub.lines.find(want);
      if (!found) return;
      clearTimeout(timer);
      waiting.delete(check);
      resolve(found);
    };
    waiting.add(check);
    check();
  });
  stub.log = (name) => readAppendedLog(file(name));
  return stub;
}

const declare = (id = 'declared') => ({ type: 'control_request', request_id: id, request: { subtype: 'initialize', perTaskStopAffordance: true } });
const interrupt = (id = 'stop') => ({ type: 'control_request', request_id: id, request: { subtype: 'interrupt' } });
const says = (content) => ({ type: 'user', message: { role: 'user', content } });
const answerTo = (id) => (l) => l.type === 'control_response' && l.response.request_id === id;
const call = (id, background) => ({ id, agentTool: { subagent_type: 'Explore', description: id, prompt: `Look at ${id}.`, ...(background ? { run_in_background: true } : {}) } });
// A message that starts one helper in the background and one in the foreground,
// after which the lead goes on replying.
const working = (file) => ({
  match: { agent: 'wren' }, helpers: true, running: true, backgrounded: { back: true, front: false },
  turn: [{ text: 'Starting two.' }, call('back', true), call('front', false)],
  reply: [{ text: 'While they work, ' }, { holdUntil: file('never') }, { text: 'and that is all.' }],
});
const replyingWith = (control) => start((file) => ({ rules: [working(file)], ...(control ? { control } : {}) }));
// What the stub wrote between its answer to an interrupt and the turn's result.
async function said(stub) {
  stub.send(says('go'));
  await stub.wait((l) => l.type === 'stream_event' && l.event.delta && String(l.event.delta.text).endsWith('work, '), 'the lead replies');
  stub.send(interrupt());
  await stub.wait((l) => l.type === 'result', 'the turn\'s result');
  const at = stub.lines.findIndex(answerTo('stop'));
  assert.ok(at > -1, 'the interrupt is answered');
  return stub.lines.slice(at + 1).map((l) => {
    if (l.type === 'user') return ['answered', l.message.content[0].tool_use_id, l.message.content[0].is_error];
    if (l.subtype === 'task_updated') return ['updated', l.task_id, l.patch.status];
    if (l.subtype === 'task_notification') return ['notified', l.tool_use_id, l.status];
    return [l.type, l.subtype, l.is_error];
  });
}
const FRONT_ENDS = [['answered', 'front', true], ['updated', 'task_front', 'killed'], ['notified', 'front', 'stopped']];
const BACK_ENDS = [['updated', 'task_back', 'killed'], ['notified', 'back', 'stopped']];
const STOPPED = ['result', 'error_during_execution', true];

test('an initialize line is answered by the scenario: success, error and silence', async () => {
  for (const [how, expected] of [['success', 'success'], ['error', 'error']]) {
    const stub = start({ rules: [], control: { initialize: how } });
    stub.send(declare());
    const line = await stub.wait(answerTo('declared'), how);
    assert.strictEqual(line.response.subtype, expected);
    assert.strictEqual(Array.isArray(line.response.response && line.response.response.commands), how === 'success', 'a success lists its commands, as Claude Code\'s does');
  }
  const quiet = start({ rules: [{ match: {}, turn: [{ text: 'Hello.' }] }], control: { initialize: 'none' } });
  quiet.send(declare());
  quiet.send(says('hello'));
  await quiet.wait((l) => l.type === 'result', 'it answers the message');
  assert.deepStrictEqual(quiet.lines.filter((l) => l.type === 'control_response'), [], 'and never the line');
});

test('an initialize answer held until a file comes after it, and an interrupt before then finds nothing declared', async () => {
  const stub = start((file) => ({ rules: [working(file)], control: { initialize: 'success', initializeUntilFile: file('late') } }));
  stub.send(declare());
  assert.deepStrictEqual(await said(stub), [...BACK_ENDS, ...FRONT_ENDS, STOPPED]);
  assert.ok(!stub.lines.some(answerTo('declared')), 'not yet');
  fs.writeFileSync(stub.file('late'), '');
  await stub.wait(answerTo('declared'), 'answered once the file is there');
});

test('every init line names the scenario\'s version, and a scenario that names none gives none', async () => {
  const seen = async (top) => {
    const stub = start({ rules: [{ match: {}, turn: [{ text: 'Hello.' }] }], ...top });
    stub.send(says('hello'));
    return (await stub.wait((l) => l.type === 'system' && l.subtype === 'init', 'init')).claude_code_version;
  };
  assert.deepStrictEqual([await seen({ version: '2.1.246' }), await seen({ version: 'latest' }), await seen({})], ['2.1.246', 'latest', undefined]);
});

test('an interrupt with nothing declared ends every helper', async () => {
  assert.deepStrictEqual(await said(replyingWith({ initialize: 'success' })), [...BACK_ENDS, ...FRONT_ENDS, STOPPED]);
});

test('an interrupt after a declaration that was refused, or never answered, ends every helper', async () => {
  for (const how of ['error', 'none']) {
    const stub = replyingWith({ initialize: how });
    stub.send(declare());
    assert.deepStrictEqual(await said(stub), [...BACK_ENDS, ...FRONT_ENDS, STOPPED], how);
  }
});

test('an interrupt after a declaration spares the helpers in the background and ends the others', async () => {
  const stub = replyingWith({ initialize: 'success' });
  stub.send(declare());
  assert.deepStrictEqual(await said(stub), [...FRONT_ENDS, STOPPED]);
});

test('a scenario that doesn\'t ask is as it was: an interrupt ends the turn alone, with a result that is no error', async () => {
  const stub = replyingWith();
  stub.send(declare());
  assert.deepStrictEqual(await said(stub), [['result', 'success', false]]);
});

test('a helper says whether it is in the background only when its rule does', async () => {
  const stub = start((file) => ({ rules: [{ ...working(file), backgrounded: { back: true } }] }));
  stub.send(says('go'));
  await stub.wait((l) => l.subtype === 'task_started' && l.tool_use_id === 'front', 'both started');
  const started = (id) => stub.lines.find((l) => l.subtype === 'task_started' && l.tool_use_id === id);
  assert.deepStrictEqual([started('back').is_backgrounded, 'is_backgrounded' in started('front')], [true, false]);
});

test('each line read is logged only when the scenario asks, and an initialize is never logged as a stop is', async () => {
  const [asked, other] = [start({ rules: [], logStdin: true }), start({ rules: [] })];
  for (const stub of [asked, other]) {
    stub.send(declare());
    stub.send(interrupt());
    await stub.wait(answerTo('stop'), 'both were read');
    assert.deepStrictEqual(stub.log('stub-control.jsonl').map((l) => l.line.request.subtype), ['interrupt']);
  }
  assert.deepStrictEqual(asked.log('stub-stdin.jsonl').map((l) => [l.agent, l.convo, l.line]), [['wren', 'c1', JSON.stringify(declare())], ['wren', 'c1', JSON.stringify(interrupt())]]);
  assert.deepStrictEqual(other.log('stub-stdin.jsonl'), []);
});

test('an mcp_status line is answered with no list unless the scenario gives one, in turn, and is never logged as a stop is', async () => {
  const ask = (id) => ({ type: 'control_request', request_id: id, request: { subtype: 'mcp_status' } });
  const answered = async (stub, id) => { stub.send(ask(id)); return (await stub.wait(answerTo(id), id)).response; };
  const plain = start({ rules: [] });
  assert.deepStrictEqual(await answered(plain, 'a'), { subtype: 'success', request_id: 'a' });
  const loading = [{ name: 'notes', status: 'pending', config: { url: 'https://example.com' } }];
  const listed = start({ rules: [], control: { mcp_status: [{ servers: loading }, { servers: [] }, 'error'] } });
  assert.deepStrictEqual((await answered(listed, 'a')).response, { mcpServers: loading });
  assert.deepStrictEqual((await answered(listed, 'b')).response, { mcpServers: [] });
  assert.deepStrictEqual([(await answered(listed, 'c')).subtype, (await answered(listed, 'd')).subtype], ['error', 'error'], 'the last one is kept');
  for (const stub of [plain, listed]) assert.deepStrictEqual(stub.log('stub-control.jsonl'), []);
});
