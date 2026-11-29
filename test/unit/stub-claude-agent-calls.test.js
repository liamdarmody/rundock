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
// The hook here is Rundock's own, run outside Rundock, where it answers nothing
// and starts every call, so no server is needed.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { makeTempDir, cleanup } = require('../helpers/workspace.js');
const { readAppendedLog } = require('../helpers/appended-log.js');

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

// One conversation run of the stub, given `rule` and one message.
function run(rule) {
  const dir = makeTempDir('rundock-stub-agent-calls-');
  const file = (name) => path.join(dir, name);
  const made = rule(file);
  fs.writeFileSync(file('stub-scenario.json'), JSON.stringify({ rules: [{ match: {}, ...made }] }));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('RUNDOCK')) delete env[key];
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
  const asked = () => readAppendedLog(file('stub-hook-answers.jsonl')).map((a) => a.toolUseId);
  const release = (name) => fs.writeFileSync(file(name), '');
  const end = () => new Promise((resolve) => { child.once('close', () => { running.delete(child); resolve(); }); child.stdin.end(); child.kill(); });
  return { kinds, lines, asked, release, end };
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
