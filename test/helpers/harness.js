'use strict';
// Integration harness: boots the real server.js in-process on a random port,
// against a disposable temp workspace, with the stub `claude` binary injected
// via PATH. One harness per test file (node --test runs each file in its own
// process, so module-level state never leaks between files).
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');

// No turn a booted server runs ever watches the account's own startup files.
require('./account-home-refused.js');
const { makeWorkspace, makeTempDir, standardTeam } = require('./workspace.js');
const { readAppendedLog } = require('./appended-log.js');

const STUB_DIR = path.join(__dirname, 'stub-claude');
const CODEX_STUB_DIR = path.join(__dirname, 'stub-codex');

let srv = null;
let internal = null;
let port = null;
let workspaceDir = null;
let schedulerBeforeListen = null;
const clients = [];

/**
 * Boot the server. Call ONCE per test file, before any test runs.
 * @param {object} opts
 * @param {object} [opts.agents] - agent fixture map (default standardTeam)
 * @param {object} [opts.workspaceOpts] - extra makeWorkspace options
 * @param {object} [opts.env] - extra process.env entries set BEFORE require
 * @param {object} [opts.startOptions] - extra startServer options, as the
 *   desktop passes them
 * @param {boolean} [opts.workspace=true] - point the server at the fixture
 *   before it listens. Pass false to boot with NO workspace: the state a first
 *   run starts in, where the folder is chosen afterwards through the interface.
 *   The fixture is still built and h.workspaceDir still names it, so a test can
 *   choose it over the wire; the server just has not been told about it.
 * @param {boolean} [opts.seenBefore=true] - treat the fixture as a workspace
 *   this install opened before, so its routines' approvals carry over. False
 *   models a copied or cloned folder this install has never seen.
 * @param {boolean} [opts.presetWorkspace=false] - hand the server its workspace
 *   the way a REMEMBERED one arrives: in process.env.WORKSPACE, before
 *   server.js is required, so lib/config seeds the root at require time and the
 *   workspace setter is never called. Implies opts.workspace false, because the
 *   whole point is that nothing has touched the root before the server boots.
 *   Use this to test the boot path itself; opts.workspace true reaches the same
 *   end state through the setter, which arms things the boot path is supposed
 *   to arm for itself.
 */
async function boot(opts = {}) {
  assert.strictEqual(srv, null, 'boot() must only be called once per test file');

  // Environment isolation. Must happen before server.js is required.
  process.env.PATH = STUB_DIR + path.delimiter + CODEX_STUB_DIR + path.delimiter + process.env.PATH;
  const tempHome = makeTempDir('rundock-test-home-');
  process.env.HOME = tempHome;
  // RUNDOCK_ELECTRON routes the recent-workspaces file into $HOME (now a temp
  // dir) instead of the repo checkout.
  process.env.RUNDOCK_ELECTRON = '1';
  // The shell startup files a turn's guard watches resolve under the temp
  // home too, not under an inherited ZDOTDIR or XDG_CONFIG_HOME.
  delete process.env.ZDOTDIR;
  delete process.env.XDG_CONFIG_HOME;
  // And Claude Code's own folder: an inherited CLAUDE_CONFIG_DIR would point
  // history, transcripts and the Connectors tab at a real one.
  delete process.env.CLAUDE_CONFIG_DIR;
  for (const [k, v] of Object.entries(opts.env || {})) process.env[k] = v;

  workspaceDir = makeWorkspace({ agents: opts.agents || standardTeam(), claudeMd: '# Test Workspace\n', ...(opts.workspaceOpts || {}) });
  // Set AFTER the fixture exists and BEFORE server.js is required, which is the
  // only window in which it does anything: lib/config reads it once, at require
  // time, and never again.
  if (opts.presetWorkspace) process.env.WORKSPACE = workspaceDir;

  srv = require('../../server.js');
  internal = srv._internal;
  // THE FIXTURE IS A WORKSPACE THIS INSTALL HAS OPENED BEFORE, unless a test
  // says otherwise: routines in it count as approved exactly as they did
  // before approvals were kept per install, which is what every scheduler
  // suite here was written against. A suite about a workspace arriving from
  // elsewhere passes `seenBefore: false` (lib/agents/approval-locality.js).
  if (opts.seenBefore !== false) require('./approvals.js').seenHere(workspaceDir);
  if (opts.workspace !== false && !opts.presetWorkspace) internal.setWorkspace(workspaceDir);
  // Read between require and listen, which is a window no test can otherwise
  // reach: boot() owns both halves. It is the only place the question "was
  // anything armed before the server started" can be asked at all.
  schedulerBeforeListen = internal.schedulerRunning();

  // Hard safety gate: never run integration scenarios against a real claude
  // or a real codex.
  const resolved = internal.resolveClaudeBin();
  assert.strictEqual(resolved, path.join(STUB_DIR, 'claude'),
    `stub claude not resolved (got: ${resolved}). Refusing to run against a real binary.`);
  const codexResolved = require('../../codex.js').resolveCodexBin();
  assert.strictEqual(codexResolved, path.join(CODEX_STUB_DIR, 'codex'),
    `stub codex not resolved (got: ${codexResolved}). Refusing to run against a real binary.`);

  port = await srv.startServer({ port: 0, ...(opts.startOptions || {}) });
  return { internal, port, workspaceDir };
}

// `extra` sets the stub's top-level options, read once when a child starts
// (see test/helpers/stub-claude/claude): `loadAgentFiles`, for one.
function writeScenario(rules, extra = {}) {
  fs.writeFileSync(path.join(workspaceDir, 'stub-scenario.json'), JSON.stringify({ ...extra, rules }, null, 2));
}

// App-server scenario rules for the stub codex binary (see the rule shape
// documented in test/helpers/stub-codex/codex). `extra` merges into the
// appServer block for config beyond rules (dropMethods, overload, version).
function writeCodexScenario(rules, extra = {}) {
  fs.writeFileSync(path.join(workspaceDir, 'stub-codex-scenario.json'),
    JSON.stringify({ appServer: { ...extra, rules } }, null, 2));
}

// Convenience view over the stub invocation log: the text of every
// turn/start prompt the codex stub received, in order.
function codexTurnPrompts() {
  return readInvocations()
    .filter(i => i.mode === 'app-server' && i.method === 'turn/start')
    .map(i => ((i.params && i.params.input) || []).filter(p => p && p.type === 'text').map(p => p.text).join('\n'));
}

function readInvocations() {
  return readAppendedLog(path.join(workspaceDir, 'stub-invocations.jsonl'));
}

// What a --print child was asked to do: its last argument, or what it read on
// stdin when it takes its messages there. Undefined while it has read nothing.
function askedFor(invocation) {
  const argv = invocation.argv || [];
  if (!argv.includes('--input-format')) return argv[argv.length - 1];
  return (readPrompts().find(p => p.pid === invocation.pid) || {}).prompt;
}

function clearInvocations() {
  try { fs.unlinkSync(path.join(workspaceDir, 'stub-invocations.jsonl')); } catch (e) {}
  try { fs.unlinkSync(path.join(workspaceDir, 'stub-grandchildren.jsonl')); } catch (e) {}
  // The per-run output log has the same lifetime as the invocation log it sits
  // beside: both are written by children, one line per run. Nothing reads it
  // across a clear today, and that is exactly when a stale line is cheapest to
  // leave and most expensive to find.
  try { fs.unlinkSync(path.join(workspaceDir, 'stub-output.jsonl')); } catch (e) {}
  // Prompt log is per-message test state with the same lifetime, so clear it
  // alongside. Kept in a separate file because readInvocations() has exact
  // count and index assertions across the suite.
  clearPrompts();
}

// Pids of the long-lived children a `spawnChild: true` rule made the stub
// spawn. These model MCP servers: grandchildren of the server that it has no
// handle on, and which survive a single-pid kill of their parent.
function readGrandchildren() {
  return readAppendedLog(path.join(workspaceDir, 'stub-grandchildren.jsonl'));
}

// One line per --print run that finished writing: which agent, its pid, and
// how many bytes really left it on stdout and on stderr.
//
// The counts are of output the child got OUT, not output it handed to a
// stream, because the line is written once both descriptors have flushed. So
// the absence of a line is a fact too: a run still blocked on a full pipe, or
// one killed before it drained, has written nothing here. Whatever a test
// wants to know about what a run emitted, this is where the child says it,
// rather than the test inferring it from the size of the fixture it wrote.
function readStubOutputs() {
  return readAppendedLog(path.join(workspaceDir, 'stub-output.jsonl'));
}

// ── Prompt log (Claude stub) ──────────────────────────────────────────────
// Direct assertion surface for what the server actually sent an agent. Use
// this instead of encoding the expectation in a scenario rule's promptIncludes
// and inferring success from the rule firing: that pattern fails as a timeout
// with no expected-vs-actual, and is how handback payload bugs stayed hidden.
// Codex equivalent: codexTurnPrompts().
// What the permission hook answered each `hooks` call a stub made, in order
// (test/helpers/stub-claude/claude, runHookCalls).
function readHookAnswers() {
  return readAppendedLog(path.join(workspaceDir, 'stub-hook-answers.jsonl'));
}

function readPrompts() {
  return readAppendedLog(path.join(workspaceDir, 'stub-prompts.jsonl'));
}

// The control lines the Claude stubs were sent, in order, each as it was sent
// with the process and conversation it reached.
function readControlLines() {
  return readAppendedLog(path.join(workspaceDir, 'stub-control.jsonl'));
}

// Every line the Claude stubs read on stdin, in order, as it was read, for a
// scenario that asks for it (`logStdin: true`).
function readStdinLines() {
  return readAppendedLog(path.join(workspaceDir, 'stub-stdin.jsonl'));
}

/** True if the pid is still running (signal 0 probes without delivering). */
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return false; }
}

/** Poll until pid exits or the timeout lapses. Returns true if it exited. */
async function waitForPidExit(pid, timeout = 4000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) return true;
    await delay(50);
  }
  return !pidAlive(pid);
}

/** Every prompt text sent to `agentId`, in order. */
function promptsFor(agentId) {
  return readPrompts().filter(p => p.agent === agentId).map(p => p.prompt);
}

/** Prompts that matched no scenario rule (fell through to STUB-NO-RULE). */
function unmatchedPrompts() {
  return readPrompts().filter(p => !p.matched);
}

/**
 * Strict mode: fail loudly, naming the agent and printing the prompt, when a
 * prompt fell through to the no-rule fallback. Without this an unmatched
 * prompt surfaces as an unrelated waitFor timeout several seconds later.
 */
function assertAllPromptsMatched(label = 'scenario') {
  const missed = unmatchedPrompts();
  if (missed.length === 0) return;
  const detail = missed
    .map(p => `  agent=${p.agent}\n    ${p.prompt.replace(/\n/g, '\n    ').slice(0, 600)}`)
    .join('\n');
  throw new assert.AssertionError({
    message: `${label}: ${missed.length} prompt(s) matched no rule:\n${detail}`,
  });
}

function clearPrompts() {
  try { fs.unlinkSync(path.join(workspaceDir, 'stub-prompts.jsonl')); } catch (e) {}
}

// THE LAUNCH KEY, read from the server's own module. The integration server
// runs in this process, so this is the same in-memory value the desktop app's
// main process holds; nothing is read from the environment or from disk.
// Absent only on code from before the key existed, which is what lets an
// attack test run red there rather than crash on a missing module.
function authModule() {
  try { return require('../../lib/auth/index.js'); } catch (e) {
    if (e && e.code === 'MODULE_NOT_FOUND' && /lib[\\/]auth/.test(String(e.message))) return null;
    throw e;
  }
}
/** The header Rundock's own window sends, or none where no key exists. */
function authHeaders() {
  const auth = authModule();
  return auth ? { [auth.KEY_HEADER]: auth.launchKey() } : {};
}
/**
 * A permission hook's token for one agent in one conversation, the
 * conversation's default agent unless another is named. With no conversation,
 * a routine run's token, for a run that is not going: a real run's is issued
 * by the scheduler and handed only to that run's process.
 */
function hookToken(conversationId = null, agentId = 'default') {
  const auth = authModule();
  if (!auth) return '';
  return conversationId ? auth.issueHookToken(conversationId, agentId) : auth.issueRunHookToken('no-run-going');
}
/** The header the permission hook sends its token in, with a token for `conversationId` and `agentId`. */
function hookHeaders(conversationId = null, agentId = 'default') {
  const auth = authModule();
  return auth ? { [auth.HOOK_HEADER]: hookToken(conversationId, agentId) } : {};
}

// WebSocket test client that records every message. Signed in as Rundock's
// own window unless `auth: false`; `headers` are added on top.
async function connect({ auth = true, headers = {} } = {}) {
  const WebSocket = require('ws');
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { ...(auth ? authHeaders() : {}), ...headers } });
  const client = {
    ws,
    messages: [],
    closed: false,
    send(obj) { ws.send(JSON.stringify(obj)); },
    /**
     * Wait for the first message matching pred, starting the scan at `since`
     * (an index into client.messages). Returns { msg, index }.
     */
    waitFor(pred, { since = 0, timeout = 8000, label = 'message' } = {}) {
      return new Promise((resolve, reject) => {
        const check = () => {
          for (let i = since; i < client.messages.length; i++) {
            if (pred(client.messages[i])) {
              cleanupWait();
              return resolve({ msg: client.messages[i], index: i });
            }
            since = i + 1;
          }
        };
        const onMessage = () => check();
        const timer = setTimeout(() => {
          cleanupWait();
          const tail = client.messages.slice(-12).map(m => JSON.stringify(m).slice(0, 160));
          reject(new Error(`Timed out waiting for ${label}. Last messages:\n${tail.join('\n')}`));
        }, timeout);
        function cleanupWait() { clearTimeout(timer); client._listeners.delete(onMessage); }
        client._listeners.add(onMessage);
        check();
      });
    },
    /** Sugar: wait for a message of type/subtype in this conversation. */
    waitForEvent(type, subtype, convoId, opts = {}) {
      return client.waitFor(
        m => m.type === type && (subtype == null || m.subtype === subtype) && (convoId == null || m._conversationId === convoId),
        { ...opts, label: opts.label || `${type}/${subtype || '*'} convo=${convoId}` }
      );
    },
    close() {
      client.closed = true;
      try { ws.close(); } catch (e) {}
    },
    _listeners: new Set(),
  };
  ws.on('message', (data) => {
    client.messages.push(JSON.parse(data.toString()));
    for (const l of [...client._listeners]) l();
  });
  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });
  clients.push(client);
  return client;
}

// Deterministic wait helper for the few places where the absence of an event
// must be asserted (e.g. "no auto-resume"). Bounded and explicit.
function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

// Wait for something to BECOME true, rather than sleeping a guessed duration
// and asserting it already has.
//
// Use this whenever a background timer drives the state under test. Idle
// reaping is the motivating case: the sweep interval is floored at 1000ms
// (REAP_SWEEP_MS in server.js) no matter how small RUNDOCK_IDLE_REAP_MS is,
// so a test that sleeps a multiple of the idle window is racing that floor,
// not the behaviour. That race failed CI on Node 24 while Node 22 passed the
// same commit.
//
// Only for asserting a state is REACHED. To assert a state is never reached,
// delay() is still correct: proving a negative needs real elapsed time.
//
// Resolves rather than throwing on timeout, so the caller's own assertion
// reports the failure. Those assertions explain what broke and interpolate
// live state; a generic timeout from in here would replace that with less.
// Callers therefore assert the same predicate straight after.
async function waitUntil(predicate, { timeout = 8000, interval = 25 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (predicate()) return true;
    if (Date.now() >= deadline) return false;
    await delay(interval);
  }
}

// Turns helpers off for one test, of what the engine does only without them,
// and puts the switch back when that test ends. Nothing copies the switch, so
// the running server reads it at once.
function helpersOff(t) {
  const helpers = require('../../lib/delegation/helpers.js');
  const was = helpers.HELPERS_ENABLED;
  helpers.HELPERS_ENABLED = false;
  t.after(() => { helpers.HELPERS_ENABLED = was; });
}

// Kill every process attached to a conversation entry (delegate + parked
// parents). Test-level cleanup for scenarios that intentionally leave live
// processes behind.
function reapConvo(convoId) {
  const entry = internal.chatProcesses.get(convoId);
  if (!entry) return;
  const targets = [entry, entry.delegation?.originalEntry, entry.delegation?.orchestratorEntry];
  for (const e of targets) {
    if (e && e.process) {
      try { e.process.kill('SIGKILL'); } catch (err) {}
      e.exited = true;
      e.cancelled = true;
    }
  }
  internal.chatProcesses.delete(convoId);
}

async function shutdown() {
  for (const c of clients.splice(0)) c.close();
  if (!internal) return;
  // Reap EVERY child the server ever spawned. Parked parents and orphaned
  // stubs are not always in chatProcesses; the PID file tracks them all.
  // Without this, a surviving stub keeps the test process's event loop alive
  // and the whole run hangs after the last test.
  const pids = new Set();
  try { for (const p of internal.loadPidFile()) pids.add(p); } catch (e) {}
  for (const [, entry] of internal.chatProcesses) {
    if (entry.process && entry.process.pid) pids.add(entry.process.pid);
  }
  try { internal.killAllChildren(); } catch (e) {}
  for (const pid of pids) {
    try { process.kill(pid, 'SIGKILL'); } catch (e) { /* already gone */ }
  }
  try { internal.wss.clients.forEach(c => c.terminate()); } catch (e) {}
  await new Promise(resolve => internal.server.close(resolve));
}

// A change to the team made the only way one can be: by a marker in a reply
// from Doc, acted on at the end of Doc's turn (lib/agents/team-markers.js).
// Takes the shape the old socket messages had, so a test that needs an agent
// or skill saved or deleted says what, not how: { type: 'save_agent', name,
// content } (or create_agent, update_agent), { type: 'delete_agent', agentId },
// { type: 'save_skill', name, content }, { type: 'delete_skill', name }. The
// confirmations and errors are broadcast to every window, as Doc's are.
// Returns the outcomes. A name or body the marker grammar cannot carry is a
// test that needs rewriting, so it throws rather than sending something else.
function asDoc(msg) {
  const name = msg.type === 'delete_agent' ? msg.agentId : msg.name;
  if (!/^[\w-]+$/.test(String(name))) throw new Error(`asDoc: a marker cannot name "${name}"`);
  const marker = {
    save_agent: 'SAVE_AGENT', create_agent: 'SAVE_AGENT', update_agent: 'SAVE_AGENT',
    save_skill: 'SAVE_SKILL', delete_agent: 'DELETE_AGENT', delete_skill: 'DELETE_SKILL',
  }[msg.type];
  if (!marker) throw new Error(`asDoc: ${msg.type} is not a change to the team`);
  const text = marker.startsWith('SAVE')
    ? `<!-- RUNDOCK:${marker} name=${name} -->\n${msg.content}\n<!-- /RUNDOCK:${marker} -->`
    : `<!-- RUNDOCK:${marker} name=${name} -->`;
  const { applyTeamMarkers } = require('../../lib/agents/team-markers.js');
  return applyTeamMarkers({ agentId: 'rundock-guide' }, text, msg.conversationId || null);
}

let convoCounter = 0;
function freshConvoId(prefix = 'it') {
  return `${prefix}-${Date.now().toString(36)}-${++convoCounter}`;
}

module.exports = {
  boot, shutdown, connect, writeScenario, writeCodexScenario, codexTurnPrompts,
  readInvocations, askedFor, clearInvocations, readAppendedLog,
  readGrandchildren, readStubOutputs, readHookAnswers, pidAlive, waitForPidExit,
  readPrompts, readControlLines, readStdinLines, promptsFor, unmatchedPrompts, assertAllPromptsMatched, clearPrompts,
  delay, waitUntil, freshConvoId, helpersOff, reapConvo, asDoc,
  authHeaders, hookToken, hookHeaders,
  get internal() { return internal; },
  get port() { return port; },
  get workspaceDir() { return workspaceDir; },
  // Whether a tick was armed after server.js was required and before it
  // listened. See the read in boot().
  get schedulerBeforeListen() { return schedulerBeforeListen; },
  STUB_DIR, CODEX_STUB_DIR,
};
