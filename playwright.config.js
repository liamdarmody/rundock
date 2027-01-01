'use strict';
// E2E configuration for client test coverage.
// One worker, no parallelism: the tests share one stateful server + seeded
// workspace, and several assert cross-view navigation state on that shared
// app instance.
const { defineConfig } = require('@playwright/test');

// Null until the suite's server has said which port it got: this file is loaded
// once before the server starts, and again by each worker after it.
const { PORT, STORAGE_STATE } = require('./test/e2e/credentials.js');

module.exports = defineConfig({
  testDir: 'test/e2e',
  // *.tool.js are hand-run instruments, not tests. They live beside the specs
  // because they need the same fixtures and server, but they assert nothing on
  // their own: they capture state for a human to compare across two builds.
  // See test/e2e/style-snapshot.tool.js.
  //
  // What excludes them from CI is the NAME, not a rule: Playwright's default
  // testMatch collects only *.spec.js and *.test.js, so a *.tool.js file is
  // never picked up. This shipped in 0.11.7 with a testIgnore entry that read
  // as the mechanism and was in fact dead: removing it changes nothing, and
  // relying on it would have been a rule nobody could see was inert.
  //
  // RUN_TOOLS=1 points testMatch AT the tools, so a hand run collects the
  // instruments and nothing else. Without it they cannot be run at all, which
  // is what the first attempt shipped.
  testMatch: process.env.RUN_TOOLS ? '**/*.tool.js' : undefined,
  workers: 1,
  fullyParallel: false,
  // 60s is a ceiling, not a wait: green tests are unaffected (typical spec
  // time is a few seconds) and only a genuinely stuck test takes longer to
  // fail. 30s was exceeded by a healthy spec on a busy runner (2026-08-08,
  // on a PR that changed only PNG assets), which is a false red. No retries:
  // a retry would hide real timing regressions instead of surfacing them.
  timeout: 60_000,
  expect: { timeout: 7_000 },
  // The flake reporter says when a test passed only on its retry, which is
  // the strike docs/FLAKES.md counts and which a passing run otherwise hides.
  reporter: [...(process.env.CI ? [['list'], ['github']] : [['list']]), ['./test/e2e/flake-reporter.js']],
  use: {
    baseURL: PORT ? `http://localhost:${PORT}` : undefined,
    // Every spec's browser starts signed in, as one that opened the printed
    // link once would be. Written by test/e2e/serve.js before it says its port.
    storageState: STORAGE_STATE,
    browserName: 'chromium',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node test/e2e/serve.js',
    // The system gives the server a free port, and the server says which once
    // the sign-in files for it are written. Playwright puts the number in
    // E2E_PORT, where every worker finds it (test/e2e/credentials.js). Set
    // E2E_PORT for a run by hand to ask for a port. The pattern ends past the
    // number so that half of one is never read.
    wait: { stdout: /E2E server ready on port (?<e2e_port>\d+)\s/ },
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
