'use strict';
// E2E server launcher, used by Playwright's webServer. Seeds a disposable
// workspace fixture, points HOME at the fixture's fake home (so the fake
// Claude Code session jsonl resolves and nothing touches the real one), and
// boots the real server.js in-process on a free port, which it then says.
const path = require('node:path');
const { buildFixture } = require('./fixture.js');

// The stub runtimes first on PATH, so a spec that presses Run on a routine
// spawns the stub and never a real agent CLI with permissions skipped, and a
// Codex agent's turn runs the stub app-server and never a real one.
process.env.PATH = path.join(__dirname, '..', 'helpers', 'stub-claude') + path.delimiter
  + path.join(__dirname, '..', 'helpers', 'stub-codex') + path.delimiter + process.env.PATH;

const { workspace, home } = buildFixture();
process.env.HOME = home;
process.env.USERPROFILE = home; // Windows equivalent
process.env.WORKSPACE = workspace;
process.env.RUNDOCK_ELECTRON = '1'; // keep recent-workspaces file inside the fake home

// Package installs fetch from GitHub through the real acquirer. Git's own
// url rewriting points one fixture organisation at repositories the specs
// seed beside the workspace, so that path runs unchanged with no network.
process.env.GIT_CONFIG_COUNT = '1';
process.env.GIT_CONFIG_KEY_0 = `url.file://${require('node:path').join(workspace, '..', 'repos')}/.insteadOf`;
process.env.GIT_CONFIG_VALUE_0 = 'https://github.com/e2e-fixture/';

// A permission request nobody answers is denied at this timeout. Six seconds
// rather than the product's two minutes, so a spec can watch one expire. No
// spec answers a card slower than this.
if (!process.env.RUNDOCK_PERMISSION_TIMEOUT_MS) process.env.RUNDOCK_PERMISSION_TIMEOUT_MS = '6000';

const { startServer } = require('../../server.js');
const fs = require('node:fs');
const auth = require('../../lib/auth/index.js');

// Let the test browser in as opening the printed link would: the session
// token in the page's own storage, and the cookie for pictures and PDFs. Both
// are for one port, so they are written once the server has its own, and the
// port is said only after that. See test/e2e/credentials.js.
//
// The run's own session store, in its temporary folder: never the checkout's
// real one, which a developer's own browser depends on. Until it is set the
// server's store is in the fake home.
function writeSignIn(port) {
  process.env.E2E_PORT = String(port); // credentials.js names its files for it
  const credentials = require('./credentials.js');
  fs.mkdirSync(credentials.DIR, { recursive: true, mode: 0o700 });
  auth.configureSessionStore(path.join(credentials.DIR, 'sessions.json'));
  const { token, mediaCookie } = auth.exchangeCode(auth.codeOf(auth.signInLink(port)), port);
  const [mediaName, mediaValue] = mediaCookie.split('=');
  const expires = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
  fs.writeFileSync(credentials.STORAGE_STATE, JSON.stringify({
    cookies: ['localhost', '127.0.0.1'].map((domain) => ({ name: mediaName, value: mediaValue, domain, path: '/workspace-file', expires, httpOnly: true, secure: false, sameSite: 'Strict' })),
    origins: [`http://localhost:${port}`, `http://127.0.0.1:${port}`].map((origin) => ({ origin, localStorage: [{ name: 'rundock-session', value: token }] })),
  }), { mode: 0o600 });
  fs.writeFileSync(credentials.SESSION_FILE, token, { mode: 0o600 });
  fs.writeFileSync(credentials.HOOK_TOKENS, JSON.stringify(Object.fromEntries(
    credentials.HOOK_SCOPES.map((scope) => [scope == null ? '' : scope, auth.issueHookToken(scope, 'default')]),
  )), { mode: 0o600 });
}

// Port 0 unless one is asked for, so the system gives the server a free one.
// playwright.config.js waits for the line printed here and reads the port.
auth.setLinkPrinter(() => {});
startServer({ port: Number(process.env.E2E_PORT || 0) }).then((port) => {
  writeSignIn(port);
  console.log(`E2E server ready on port ${port}`);
});
