'use strict';
// THE STUB WRITES A MESSAGE'S AGENT CALLS AS CLAUDE CODE DOES, AND ASKS AS IT
// DOES, WHEN A SCENARIO ASKS FOR IT.
//
// Claude Code runs an Agent call's PreToolUse hook as that call's own block
// ends, while the message's later blocks are still being written, and with
// briefs of ordinary length those take seconds. A rule's "asWritten" models
// that: each block is written with whatever gap the test makes, by holding it
// on a file, and each call is put to the hook as its block ends. A rule without
// it puts a message's calls to the hook once the message has ended, as before.
//
// When a person stops the reply while such a message is written, Claude Code
// answers each call whose block has ended with an error, ends their hooks and
// writes the result, with no message_stop. A rule's "cutOff" models that.
//
// The hook here is Rundock's own. Run outside Rundock it answers nothing and
// starts every call, so no server is needed; the tests of a message cut off give
// it a server that never answers.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { makeTempDir, cleanup } = require('../helpers/workspace.js');
const { readAppendedLog } = require('../helpers/appended-log.js');
const fx = require('../fixtures/stream-json.js');

const STUB = path.join(__dirname, '..', 'helpers', 'stub-claude', 'claude');
const SETTINGS = JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Agent', hooks: [{ type: 'command', command: 'permission-hook' }] }] } });

const running = new Set();
after(() => {
  for (const child of running) child.kill('SIGKILL');
  cleanup();
});

async function until(check, label) {
  for (let i = 0; i < 800 && !check(); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(check(), label());
}

// One conversation run of the stub, given `rule` and one message. Its hook asks
// Rundock at `port`, and is run outside Rundock without one.
function run(rule, port) {
  const dir = makeTempDir('rundock-stub-agent-calls-');
  const file = (name) => path.join(dir, name);
  const made = rule(file);
  fs.writeFileSync(file('stub-scenario.json'), JSON.stringify({ rules: [{ match: {}, ...made }] }));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('RUNDOCK')) delete env[key];
  if (port) Object.assign(env, { RUNDOCK: '1', RUNDOCK_PORT: String(port), RUNDOCK_CONVO_ID: 'c1', RUNDOCK_WORKSPACE: dir });
  const child = spawn(process.execPath, [STUB, '--settings', SETTINGS, '--output-format', 'stream-json', '--input-format', 'stream-json'],
    { cwd: dir, env, stdio: ['pipe', 'pipe', 'ignore'] });
  running.add(child);
  const written = [];
  readline.createInterface({ input: child.stdout }).on('line', (l) => written.push(JSON.parse(l)));
  child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: 'go' } })}\n`);
  const lines = () => written;
  // Each line by what it is, with the call it is about where it names one.
  const kinds = () => lines().map((l) => {
    if (l.type === 'assistant') return `assistant ${(l.message.content[0] || {}).id || 'text'}`;
    if (l.type !== 'stream_event') return l.subtype ? `${l.type} ${l.subtype}` : l.type;
    const block = l.event.content_block;
    return block && block.id ? `${l.event.type} ${block.id}` : l.event.type;
  });
  const hooks = () => readAppendedLog(file('stub-hook-answers.jsonl'));
  const asked = () => hooks().map((a) => a.toolUseId);
  const interrupt = (id) => child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'interrupt' } })}\n`);
  const release = (name) => fs.writeFileSync(file(name), '');
  const end = () => new Promise((resolve) => { child.once('close', () => { running.delete(child); resolve(); }); child.stdin.end(); child.kill(); });
  return { kinds, lines, hooks, asked, interrupt, release, end };
}
// A Rundock that never answers a call: the id of each call put to it, and of
// each whose request has been closed.
function silentRundock() {
  return new Promise((resolve) => {
    const put = [];
    const closed = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        if (req.url.startsWith('/api/agent-notice')) { res.end(JSON.stringify({ text: '' })); return; }
        const id = JSON.parse(body).tool_use_id;
        put.push(id);
        res.on('close', () => closed.push(id));
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port, put, closed,
      close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
    }));
  });
}
const call = (id) => ({ agentTool: { subagent_type: 'Explore', description: `Part ${id}`, prompt: `Brief ${id}.` }, id });
const blockOf = (id) => [`content_block_start ${id}`, 'content_block_delta', 'content_block_delta', `assistant ${id}`, 'content_block_stop'];

test('the stub writes a message\'s Agent calls with a gap between them, and puts each to the hook as its own block ends, before the message does', async () => {
  const s = run((file) => ({
    helpers: true, asWritten: true, running: true,
    turn: [call('one'), { holdUntil: file('gap') }, call('two'), { holdUntil: file('end') }],
  }));
  const stops = () => s.kinds().filter((k) => k === 'content_block_stop').length;
  await until(() => s.asked().length === 1 && stops() === 1, () => `the first call was put to the hook: ${JSON.stringify(s.kinds())}`);
  assert.deepStrictEqual(s.asked(), ['one']);
  // The helper's own start is written as the hook's answer comes.
  const message = () => s.kinds().filter((k) => k !== 'system task_started');
  assert.deepStrictEqual(message(), ['system init', 'message_start', ...blockOf('one')], 'nothing of the second call is written yet');
  const line = s.lines().find((l) => l.type === 'assistant');
  assert.deepStrictEqual(line.message.content, [{ type: 'tool_use', id: 'one', name: 'Agent', input: call('one').agentTool }], 'the block\'s own line');
  s.release('gap');
  await until(() => s.asked().length === 2 && stops() === 2, () => `the second call was put to the hook: ${JSON.stringify(s.kinds())}`);
  assert.deepStrictEqual(message(), ['system init', 'message_start', ...blockOf('one'), ...blockOf('two')], 'the message is still open');
  s.release('end');
  await until(() => s.kinds().includes('result success'), () => `the turn ended: ${JSON.stringify(s.kinds())}`);
  assert.deepStrictEqual(message().slice(-3), ['message_delta', 'message_stop', 'result success'], 'the message ends, and then the turn');
  await s.end();
});

test('a scenario that doesn\'t ask for it has its calls put to the hook once the message has ended, with the lines it had', async () => {
  const s = run(() => ({ helpers: true, running: true, turn: [call('one'), call('two')] }));
  await until(() => s.kinds().includes('result success'), () => `the turn ended: ${JSON.stringify(s.kinds())}`);
  const plain = (id) => blockOf(id).filter((k) => !k.startsWith('assistant'));
  assert.deepStrictEqual(s.kinds().filter((k) => k !== 'system task_started'),
    ['system init', ...plain('one'), ...plain('two'), 'message_delta', 'message_stop', 'assistant text', 'result success']);
  assert.ok(s.kinds().indexOf('system task_started') > s.kinds().indexOf('message_stop'), 'no call is answered before the message has ended');
  assert.deepStrictEqual(s.asked().sort(), ['one', 'two']);
  await s.end();
});

// Two calls written, each put to the hook and waiting there, and a third being
// written when the reply is stopped.
const cutMidway = (file) => ({
  helpers: true, asWritten: true, running: true,
  turn: [call('one'), { holdUntil: file('gap') }, call('two'), { raw: fx.toolUseStart('Agent', 3, 'three') }, { raw: fx.inputJsonDelta('{"subagent_type": "Exp', 3) }, { holdUntil: file('never') }],
  then: [{ untilFile: file('wake'), turn: [{ text: 'Back.' }] }],
});
async function stoppedMidway(s, rundock) {
  await until(() => rundock.put.length === 1, () => `the first call was put to the hook: ${JSON.stringify(s.kinds())}`);
  s.release('gap');
  await until(() => rundock.put.length === 2 && s.kinds().slice(-2)[0] === 'content_block_start three', () => `the third is being written: ${JSON.stringify(s.kinds())}`);
  assert.deepStrictEqual([rundock.put, rundock.closed, s.hooks()], [['one', 'two'], [], []], 'both wait at the hook');
  const before = s.kinds().length;
  s.interrupt('stop');
  await until(() => s.kinds().some((k) => k.startsWith('result')), () => `the turn ended: ${JSON.stringify(s.kinds())}`);
  return s.lines().slice(before);
}

test('a scenario that asks for it has an interrupt cut its message off: an error for each call whose block ended, their hooks\' requests closed, and the result, with no message_stop', async () => {
  const rundock = await silentRundock();
  try {
    const s = run((file) => ({ ...cutMidway(file), cutOff: true }), rundock.port);
    const after = await stoppedMidway(s, rundock);
    assert.deepStrictEqual(after.map((l) => (l.subtype ? `${l.type} ${l.subtype}` : l.type)), ['control_response', 'user', 'user', 'user', 'result error_during_execution']);
    assert.deepStrictEqual([after[0].response.request_id, after[0].response.subtype], ['stop', 'success']);
    assert.deepStrictEqual(after.slice(1, 3).map((l) => [l.parent_tool_use_id, l.message.content.map((c) => [c.type, c.tool_use_id, c.is_error])]),
      [[null, [['tool_result', 'one', true]]], [null, [['tool_result', 'two', true]]]], 'the two whose block ended, and not the third');
    assert.deepStrictEqual([after[3].parent_tool_use_id, after[3].message.content.map((c) => c.type)], [null, ['text']]);
    assert.strictEqual(after[4].is_error, true);
    await until(() => rundock.closed.length === 2 && s.hooks().length === 2, () => `their requests were closed: ${JSON.stringify(rundock.closed)}`);
    assert.deepStrictEqual([rundock.closed.sort(), s.hooks().map((a) => a.answer)], [['one', 'two'], [null, null]]);
    // What was held is never written, and the rule's later turn still comes.
    s.release('never');
    s.release('wake');
    await until(() => s.kinds().includes('result success'), () => `the next turn came: ${JSON.stringify(s.kinds())}`);
    const kinds = s.kinds();
    assert.ok(!kinds.slice(0, kinds.indexOf('result error_during_execution')).includes('message_stop'), 'the message never ended');
    assert.deepStrictEqual([kinds.filter((k) => k === 'content_block_start three').length, kinds.includes('system task_started'), rundock.put], [1, false, ['one', 'two']], 'and no call of it starts');
    await s.end();
  } finally { await rundock.close(); }
});

test('a scenario that doesn\'t ask for it has an interrupt end its message as it did: the result alone, its calls still at the hook', async () => {
  const rundock = await silentRundock();
  try {
    const s = run(cutMidway, rundock.port);
    const after = await stoppedMidway(s, rundock);
    assert.deepStrictEqual(after.map((l) => (l.subtype ? `${l.type} ${l.subtype}` : l.type)), ['control_response', 'result success']);
    s.interrupt('again');
    await until(() => s.kinds().filter((k) => k === 'control_response').length === 2, () => `it goes on reading: ${JSON.stringify(s.kinds())}`);
    assert.deepStrictEqual([rundock.closed, s.hooks()], [[], []]);
    await s.end();
  } finally { await rundock.close(); }
});
