'use strict';
// EACH CONVERSATION'S CLAUDE CODE IS TOLD, ONCE, THAT EVERY HELPER HAS A STOP.
//
// Claude Code's interrupt spares the helpers in the background only for a
// client that has said, in an `initialize` control request, that it shows a
// stop for each task. spawnClaude writes that line to every process started
// with a conversation's id, before anything else reaches it. A routine is no
// conversation, and a process that was never started is told nothing.
//
// Driven through spawnClaude with the start stood in for: Claude Code is found
// as npm installs it on Windows, so nothing is run to find it or read its
// version, and spawn is recorded.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Writable } = require('node:stream');
const { makeTempDir, cleanup } = require('../helpers/workspace.js');
const config = require('../../lib/config.js');
const auth = require('../../lib/auth/index.js');
const helpers = require('../../lib/delegation/helpers.js');
const childStdin = require('../../lib/runtime/child-stdin.js');

const ARGS = ['--output-format', 'stream-json', '--input-format', 'stream-json', '--agent', 'wren'];
const FIRST = `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'hello' } })}\n`;
const LIB_KEY = require.resolve('../../lib/runtime/claude.js');
// A private copy of the runtime per start, so a path it found or a version it
// read never carries into the next.
function freshClaude() {
  const cached = require.cache[LIB_KEY];
  delete require.cache[LIB_KEY];
  const mod = require(LIB_KEY);
  delete require.cache[LIB_KEY];
  if (cached) require.cache[LIB_KEY] = cached;
  return mod;
}

const wasOpen = config.getWorkspace();
before(() => {
  config.setWorkspace(makeTempDir('reply-stop-ws-'));
  helpers.HELPERS_ENABLED = true;
});
after(() => {
  helpers.HELPERS_ENABLED = false;
  config.setWorkspace(wasOpen);
  cleanup();
});

// Claude Code as npm installs it on Windows: its launcher, and the package it
// starts beside it. `version` is the package's; null for no package.
function npmClaude(version) {
  const dir = makeTempDir('reply-stop-npm-');
  const bin = path.join(dir, 'claude.cmd');
  fs.writeFileSync(bin, '@ECHO off\r\n');
  if (version) {
    const folder = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', version, bin: { claude: 'cli.js' } }));
    fs.writeFileSync(path.join(folder, 'cli.js'), '');
  }
  return bin;
}

// One start, with what was written to the process it started, in order.
// `write` stands in for its stdin's own write; `stdin: null` is one with none.
// The question whether its connectors have loaded is answered at once with an
// error, so nothing waits, and is left out.
// `written` is every write to any stream the start made, a stand-in's too.
function start({ convo = 'c1', agent = 'wren', env, version = '2.1.318', write, stdin = true } = {}) {
  const rt = freshClaude();
  const bin = npmClaude(version);
  const lines = [];
  const own = write || ((chunk, encoding, done) => { if (done) done(); return true; });
  const child = Object.assign(new EventEmitter(), {
    pid: undefined, stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true,
    stdin: stdin ? Object.assign(new EventEmitter(), { write(chunk, encoding, done) {
      const asked = chunk.includes('"mcp_status"') && JSON.parse(chunk).request_id;
      if (asked) { child.stdout.emit('data', `${JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: asked } })}\n`); return true; }
      lines.push(chunk);
      return own.call(this, chunk, encoding, done);
    } }) : null,
  });
  const started = [];
  const prev = rt.wireClaudeRuntimeDeps({
    getActualPort: () => 1, onClaudeSpawn: () => {}, platform: () => 'win32', execPath: () => '/opt/example/node',
    lookupPlatform: () => 'win32', execSync: () => `${bin}\r\n`, isThere: () => true,
    spawn: (file, args) => { started.push(args); return child; },
  });
  const anywhere = [];
  const real = Writable.prototype.write;
  Writable.prototype.write = function (chunk, ...rest) { anywhere.push(String(chunk)); return real.call(this, chunk, ...rest); };
  try {
    const options = { cwd: config.getWorkspace(), env: env ? env(rt) : rt.getSpawnEnv(convo, agent), stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] };
    const proc = rt.spawnClaude(ARGS, options, () => {});
    return { proc, child, lines, started, anywhere };
  } finally {
    Writable.prototype.write = real;
    rt.wireClaudeRuntimeDeps(prev);
  }
}
const DECLARED = (line) => ({ type: 'control_request', request_id: line.request_id, request: { subtype: 'initialize', perTaskStopAffordance: true } });

describe('the declaration', () => {
  test('a process started for a conversation is written one initialize line, before its first message', () => {
    const { proc, child, lines, started } = start();
    assert.ok(proc === child && started.length === 1, 'it was started');
    proc.stdin.write(FIRST);
    assert.strictEqual(lines.length, 2, `one line, then the message: ${lines}`);
    assert.ok(lines[0].endsWith('\n') && lines[0].indexOf('\n') === lines[0].length - 1, 'a line of its own');
    const line = JSON.parse(lines[0]);
    assert.deepStrictEqual(line, DECLARED(line), 'and nothing else in it');
    assert.ok(typeof line.request_id === 'string' && line.request_id.length > 8);
    assert.strictEqual(lines[1], FIRST);
  });

  test('each process is told by a line of its own, and the spawn\'s arguments are as they were', () => {
    const [one, two] = [start(), start({ convo: 'c2', agent: 'ash' })];
    const ids = [one, two].map(({ lines }) => lines.length === 1 && JSON.parse(lines[0]).request_id);
    assert.ok(ids[0] && ids[1] && ids[0] !== ids[1], `one line each, with its own id: ${ids}`);
    for (const { started } of [one, two]) assert.deepStrictEqual(started.map((args) => args.slice(1)), [ARGS]);
  });

  // By design this passes before anything was declared. Its sibling, "a process
  // started for a conversation is written one initialize line, before its first
  // message", shares its setup and fails there.
  test('a routine\'s process is written nothing, whatever its stdin', () => {
    for (const stdin of [true, null]) {
      const token = auth.issueRunHookToken('run-reply-stop');
      const { lines, started } = start({ env: (rt) => rt.getSpawnEnv(null, token), stdin });
      auth.retireRunHookToken(token);
      assert.deepStrictEqual([lines, started.length], [[], 1]);
    }
  });

  // By design this passes before anything was declared. Its sibling, "a process
  // started for a conversation is written one initialize line, before its first
  // message", shares its setup and fails there.
  test('with helpers off, a conversation\'s process is declared nothing', () => {
    helpers.HELPERS_ENABLED = false;
    try { assert.deepStrictEqual(start().lines, []); } finally { helpers.HELPERS_ENABLED = true; }
    assert.strictEqual(start().started.length, 1);
  });

  // By design this passes before anything was declared. Its sibling, "a process
  // started for a conversation is written one initialize line, before its first
  // message", shares its setup and fails there.
  test('a process that stands in for one not started is written nothing', () => {
    for (const version of [null, '2.0.10']) {
      const { proc, child, lines, started, anywhere } = start({ version });
      assert.ok(proc !== child && started.length === 0, `${version}: nothing was started`);
      assert.deepStrictEqual([lines, anywhere], [[], []], String(version));
    }
  });

  test('a declaration whose write throws, or fails, never stops the first message', () => {
    const log = childStdin.failureLog.write;
    const logged = [];
    childStdin.failureLog.write = (line) => logged.push(line);
    try {
      for (const fails of [() => { throw new Error('no pipe'); }, (chunk, encoding, done) => { done(new Error('EPIPE')); return true; }]) {
        const { proc, child, lines } = start({ write: (chunk, encoding, done) => {
          if (chunk.includes('initialize')) return fails(chunk, encoding, done);
          if (done) done();
          return true;
        } });
        assert.ok(proc === child, 'the process is handed back');
        proc.stdin.write(FIRST);
        assert.deepStrictEqual(lines.map((l) => JSON.parse(l).type), ['control_request', 'user'], 'it was tried, and the message follows');
      }
      assert.strictEqual(logged.length, 1, 'the write that failed is logged as any other is');
    } finally {
      childStdin.failureLog.write = log;
    }
  });
});
