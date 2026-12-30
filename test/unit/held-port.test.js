'use strict';
// A port a test expects no answer on is held for as long as the test uses it.
//
// A port that was free a moment ago can be given to a test file running beside
// this one, whose server then answers in place of nobody. So the port is held:
// nothing else can listen on it, and every connection to it is closed without
// a byte. The real permission hook is run against it here, because what the
// hook makes of that is what the tests that use the port rely on.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const fx = require('../helpers/code-mode-fixture.js');
const { seam } = require('../helpers/held-port.js');
const { makeTempDir } = require('../helpers/workspace.js');

const { holdPort } = fx;

// How long a hook may take here. The hook itself waits five minutes for an
// answer, so one left waiting is stopped well before that and fails its test.
const HOOK_LIMIT_MS = 30000;

// A server on `port`, or the code it was refused with.
function listenOn(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (e) => resolve({ code: e.code }));
    server.listen(port, '127.0.0.1', () => resolve({ server }));
  });
}
const close = (server) => new Promise((r) => server.close(r));

describe('a held port', () => {
  test('is refused to a second server for as long as it is held', async () => {
    const held = await holdPort();
    try {
      for (const when of ['at once', 'and again']) {
        const second = await listenOn(held.port);
        if (second.server) await close(second.server);
        assert.strictEqual(second.code, 'EADDRINUSE', when);
      }
    } finally { await held.release(); }
  });

  test('can be listened on once it is released', async () => {
    // Once released, the port may be given to anything else on the machine
    // before this asks for it, so one refusal proves nothing. A release that
    // never frees the port is refused every time.
    const refused = [];
    for (let i = 0; i < 3; i++) {
      const held = await holdPort();
      await held.release();
      const next = await listenOn(held.port);
      if (next.server) { await close(next.server); return; }
      refused.push(next.code);
    }
    assert.fail(`a released port was refused every time: ${refused.join(', ')}`);
  });

  test('can be released twice', async () => {
    const held = await holdPort();
    await held.release();
    await held.release();
  });

  test('is never given out when it cannot be held', async (t) => {
    const taken = await listenOn(0);
    t.after(() => close(taken.server));
    const wanted = seam.port;
    seam.port = taken.server.address().port;
    t.after(() => { seam.port = wanted; });
    let held = null;
    try {
      await assert.rejects(async () => { held = await holdPort(); }, { code: 'EADDRINUSE' });
    } finally { if (held) await held.release(); }
  });
});

describe('a hook that asks on a held port hears nothing', () => {
  let held, world;
  before(async () => {
    const home = fs.realpathSync(makeTempDir('held-port-home-'));
    world = { home, ws: path.join(home, 'Workspace'), projects: path.join(home, 'Projects') };
    fx.write(path.join(world.ws, '.rundock', 'state.json'), '{}\n');
    fs.mkdirSync(world.projects);
    held = await holdPort();
  });
  after(async () => { if (held) await held.release(); });

  const ORDINARY = 'touch notes.txt';
  const CANNOT_BE_UNDONE = 'git push --force origin main';
  const ALLOWED = { permissionDecision: 'allow', permissionDecisionReason: 'Rundock server unreachable.' };
  const REFUSED = {
    permissionDecision: 'deny',
    permissionDecisionReason: 'Rundock server unreachable. This command cannot be undone, and it is never run without asking, '
      + 'so it was refused rather than approved on your behalf.',
  };

  const callFor = (command) => ({
    env: fx.hookEnv(world, { port: held.port, codeMode: false }),
    input: JSON.stringify({ session_id: 'held-port', hook_event_name: 'PreToolUse', cwd: world.ws, tool_name: 'Bash', tool_input: { command } }),
  });
  function answerIn(out, how) {
    assert.ok(out, `the hook answered within ${HOOK_LIMIT_MS / 1000} seconds: ${how}`);
    const { permissionDecision, permissionDecisionReason } = JSON.parse(out).hookSpecificOutput;
    return { permissionDecision, permissionDecisionReason };
  }
  function ask(command) {
    const { env, input } = callFor(command);
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [fx.HOOK], { env, timeout: HOOK_LIMIT_MS, stdio: ['pipe', 'pipe', 'inherit'] });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.on('error', reject);
      child.on('close', (code, signal) => {
        try { resolve(answerIn(out, `exit ${code}, signal ${signal}`)); } catch (e) { reject(e); }
      });
      child.stdin.end(input);
    });
  }

  test('a connection is closed without a byte', async () => {
    const got = await new Promise((resolve, reject) => {
      let bytes = 0;
      const limit = setTimeout(() => { socket.destroy(); reject(new Error('the connection was left open')); }, 10000);
      const socket = net.connect(held.port, '127.0.0.1', () => socket.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'));
      socket.on('data', (d) => { bytes += d.length; });
      // The port may close before the request is written, which is a reset.
      socket.on('error', () => {});
      socket.on('close', () => { clearTimeout(limit); resolve(bytes); });
    });
    assert.strictEqual(got, 0);
  });

  test('an ordinary Notes-mode call is allowed, as with Rundock unreachable', async () => {
    assert.deepStrictEqual(await ask(ORDINARY), ALLOWED);
  });

  test('a call that is never run unasked is refused, as with Rundock unreachable', async () => {
    assert.deepStrictEqual(await ask(CANNOT_BE_UNDONE), REFUSED);
  });

  test('and so are both when the hook is run with this thread blocked', () => {
    for (const [command, expected] of [[ORDINARY, ALLOWED], [CANNOT_BE_UNDONE, REFUSED]]) {
      const { env, input } = callFor(command);
      const r = spawnSync(process.execPath, [fx.HOOK], { env, input, encoding: 'utf-8', timeout: HOOK_LIMIT_MS });
      assert.deepStrictEqual(answerIn(r.stdout, `exit ${r.status}, signal ${r.signal}`), expected, command);
    }
  });
});
