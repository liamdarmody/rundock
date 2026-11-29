'use strict';
// THE STUB ANSWERS A MESSAGE SENT WITH AN ID AS CLAUDE CODE DOES.
//
// The suites that hold a request open for a message run on the stub, so the
// stub has to say what Claude Code says about one: a command_lifecycle line as
// it is read, as a turn begins for it or takes it in, and by that turn's
// result, which names every message the turn answered, a wake's included. A
// scenario that doesn't ask for it is sent none of it.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const fx = require('../fixtures/stream-json.js');
const { makeTempDir, cleanup } = require('../helpers/workspace.js');

after(cleanup);

const STUB = path.join(__dirname, '..', 'helpers', 'stub-claude', 'claude');
const CALL = { id: 'toolu_named', input: { subagent_type: 'Explore', description: 'Look', prompt: 'Look.', run_in_background: true } };
const LEAD = (wake) => ({ match: { promptIncludes: 'start' }, helpers: true, wakes: [wake], turn: [{ text: 'Started.' }, { agentTool: CALL.input, id: CALL.id }] });
const ANSWER = { match: {}, turn: [{ text: 'Here it is.' }] };

// The lines the stub writes for these messages, sent at once, up to its nth
// result. Each is [text, id], the id being absent for a message sent with none.
async function lines(t, messages, results, rules, extra = { namesMessages: true }) {
  const dir = makeTempDir('rundock-stub-named-');
  fs.writeFileSync(path.join(dir, 'stub-scenario.json'), JSON.stringify({ ...extra, rules }));
  const home = makeTempDir('rundock-stub-home-');
  const stub = spawn(process.execPath, [STUB, '--output-format', 'stream-json', '--input-format', 'stream-json'], { cwd: dir, env: { ...process.env, HOME: home }, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise((resolve) => { stub.once('close', resolve); });
  t.after(async () => { stub.kill('SIGKILL'); await closed; });
  let out = '';
  const said = () => out.split('\n').slice(0, -1).map((l) => JSON.parse(l));
  const done = new Promise((resolve) => {
    stub.stdout.on('data', (d) => { out += d; if (said().filter((l) => l.type === 'result').length >= results) resolve(); });
    closed.then(resolve);
  });
  stub.stdin.write(messages.map(([content, uuid]) => `${JSON.stringify({ type: 'user', ...(uuid ? { uuid } : {}), message: { role: 'user', content } })}\n`).join(''));
  await done;
  return said();
}
const brief = (l) => {
  if (l.type === 'command_lifecycle') return `${l.state} ${l.command_uuid}`;
  if (l.type === 'result') return ['result', l.result, (l.origin || {}).runId || null, l.user_message_uuid || null, l.user_message_uuids || null];
  return l.type === 'system' && l.subtype === 'init' ? 'init' : null;
};
const told = (all) => all.map(brief).filter(Boolean);
const IN_A_WAKE = {
  untilQueued: 1,
  turn: [{ text: 'It is back.' }, { tool: { name: 'Read', input: { file_path: 'notes.md' } } }, { raw: fx.messageDelta('tool_use') }, { raw: fx.messageStop() }, { raw: fx.toolResult(1, 'Found it.') }, { fold: 1 }, { text: 'Here it is.' }],
};

test('a message taken into a wake\'s turn is named by the wake\'s result, and has no turn of its own', async (t) => {
  const all = await lines(t, [['start', 'm1'], ['and this', 'm2']], 2, [LEAD(IN_A_WAKE), ANSWER]);
  assert.deepStrictEqual(told(all), [
    'queued m1', 'started m1', 'init', 'completed m1', ['result', 'Started.', null, 'm1', ['m1']],
    'queued m2', 'init', 'started m2', 'completed m2', ['result', 'It is back.\nHere it is.', `run_${CALL.id}`, 'm2', ['m2']],
  ]);
  const at = (want) => all.findIndex(want);
  assert.ok(at((l) => l.state === 'started' && l.command_uuid === 'm2') > at((l) => l.type === 'user'), 'it is read once the turn\'s tool has answered');
});

test('a message run after a wake is named by its own result, and the wake\'s names none', async (t) => {
  const all = await lines(t, [['start', 'm1'], ['and this', 'm2']], 3, [LEAD({ untilQueued: 1, turn: [{ text: 'It is back.' }] }), ANSWER]);
  assert.deepStrictEqual(told(all).slice(-7), [
    'queued m2', 'init', ['result', 'It is back.', `run_${CALL.id}`, null, null],
    'init', 'started m2', 'completed m2', ['result', 'Here it is.', null, 'm2', ['m2']],
  ]);
});

test('two messages answered together are both named by the one result', async (t) => {
  const wake = { untilQueued: 2, turn: [{ text: 'It is back.' }] };
  const all = await lines(t, [['start', 'm1'], ['and this', 'm2'], ['and that', 'm3']], 3, [LEAD(wake), { ...ANSWER, together: true }]);
  assert.deepStrictEqual(told(all).slice(-6), ['init', 'started m2', 'started m3', 'completed m2', 'completed m3', ['result', 'Here it is.', null, 'm2', ['m2', 'm3']]]);
});

test('a message sent with no id, and a scenario that does not ask, are told nothing', async (t) => {
  const plain = (all) => all.filter((l) => l.type === 'command_lifecycle' || 'user_message_uuid' in l || 'user_message_uuids' in l);
  const rules = [LEAD({ untilQueued: 1, turn: [{ text: 'It is back.' }] }), ANSWER];
  assert.deepStrictEqual(plain(await lines(t, [['start'], ['and this']], 3, rules)), []);
  assert.deepStrictEqual(plain(await lines(t, [['start', 'm1'], ['and this', 'm2']], 3, rules, {})), []);
});
