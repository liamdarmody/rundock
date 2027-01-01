'use strict';
// THE BROWSER SUITE'S SERVER TAKES A FREE PORT, and the specs use the one it
// got. On a fixed port, anything else on the machine that held it stopped the
// whole run before one browser test had started.
//
// The launcher is started here as Playwright starts it, from the command and
// the pattern in playwright.config.js, with no browser.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/workspace.js');

const ROOT = path.join(__dirname, '..', '..');
const { webServer } = require('../../playwright.config.js');

// The port the suite's server used to be fixed on.
const OLD_PORT = 34517;

// This process's environment with no port asked for, whatever started it.
function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  if (!('E2E_PORT' in extra)) delete env.E2E_PORT;
  return env;
}

function listen(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.destroy());
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
const close = (server) => new Promise((resolve) => server.close(resolve));

// Starts the suite's server and resolves to the port its own line says and
// the folder holding that port's sign-in files. Everything it writes goes in a
// temporary folder of its own, removed with it when the test ends.
async function startSuiteServer(t, env) {
  const tmp = makeTempDir('browser-suite-port-');
  const [, script] = webServer.command.split(' ');
  const child = spawn(process.execPath, [script], {
    cwd: ROOT, env: cleanEnv({ ...env, TMPDIR: tmp, TEMP: tmp, TMP: tmp }), stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ended = new Promise((resolve) => child.once('close', resolve));
  t.after(async () => {
    child.kill('SIGKILL');
    await ended;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  let out = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the server never said its port:\n${out}`)), 30000);
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.stdout.on('data', (chunk) => {
      out += chunk;
      const said = webServer.wait?.stdout?.exec(out);
      if (said) { clearTimeout(timer); resolve(Number(said.groups.e2e_port)); }
    });
    ended.then((code) => { clearTimeout(timer); reject(new Error(`the server ended with ${code}:\n${out}`)); });
  });
  return { port, dir: path.join(tmp, `rundock-e2e-${port}`) };
}

// The server answers on `port`, and the sign-in left for the browser is for
// that port's addresses and is accepted there.
async function assertSignedInAt({ port, dir }) {
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'storage-state.json'), 'utf-8'));
  assert.deepStrictEqual(state.origins.map((o) => o.origin), [`http://localhost:${port}`, `http://127.0.0.1:${port}`]);
  assert.ok(state.cookies.every((c) => c.name.endsWith(`_${port}`)), 'the picture cookie is named for the port');
  const agents = (headers) => fetch(`http://localhost:${port}/api/agents`, { headers }).then((r) => r.status);
  assert.strictEqual(await agents({}), 401, 'a browser with no sign-in is refused');
  const token = state.origins[0].localStorage.find((e) => e.name === 'rundock-session').value;
  assert.strictEqual(await agents({ 'X-Rundock-Session': token }), 200, 'the saved sign-in is accepted');
}

test('with the old port taken, the suite\'s server starts on a free one, says which, and signs the browser in there', async (t) => {
  // Something else may hold it already, and then it is taken all the same.
  const held = await listen(OLD_PORT).catch((e) => { assert.strictEqual(e.code, 'EADDRINUSE'); return null; });
  if (held) t.after(() => close(held));
  const server = await startSuiteServer(t, {});
  assert.ok(server.port > 0);
  assert.notStrictEqual(server.port, OLD_PORT);
  await assertSignedInAt(server);
});

test('a port asked for with E2E_PORT is the one it listens on', async (t) => {
  // Only this test may take a free port and let it go: it needs a number to
  // ask for.
  const probe = await listen(0);
  const asked = probe.address().port;
  await close(probe);
  const server = await startSuiteServer(t, { E2E_PORT: String(asked) });
  assert.strictEqual(server.port, asked);
  await assertSignedInAt(server);
});

test('with no port yet, the configuration loads, and a spec that needs the port fails saying so', () => {
  const run = (code) => spawnSync(process.execPath, ['-e', code], { cwd: ROOT, env: cleanEnv(), encoding: 'utf8' });
  const config = run("process.stdout.write(String(require('./playwright.config.js').use.baseURL))");
  assert.strictEqual(config.status, 0, config.stderr);
  assert.strictEqual(config.stdout, 'undefined');
  for (const call of ['sessionHeaders()', "hookToken('c1')"]) {
    const r = run(`require('./test/e2e/credentials.js').${call}`);
    assert.notStrictEqual(r.status, 0, call);
    assert.match(r.stderr, /no port for the browser suite's server/, call);
  }
});
