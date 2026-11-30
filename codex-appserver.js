'use strict';
// Codex app-server protocol client and process supervisor.
//
// R10 replaces per-turn `codex exec --json` spawns with ONE long-lived
// `codex app-server` process speaking JSONL JSON-RPC 2.0 over stdio, serving
// many threads concurrently. This module owns everything protocol-level:
// spawn, handshake, restart, the wire reader and writer, request
// correlation, approval plumbing, and the normalised turn event surface the
// runtime consumes. Spec of record: docs/protocol/codex-app-server/
// RESEARCH.md (section numbers referenced throughout), verified live
// against codex-cli 0.144.3.
//
// Policy invariants (do not weaken; pinned by test):
//   - `danger-full-access` (and the per-turn `dangerFullAccess` sandbox
//     policy object) is NEVER sent. The sandbox stays workspace-write or
//     tighter, exactly like exec mode (see codex.js).
//   - approvalPolicy is never DEFAULTED to 'never': callers must opt in
//     explicitly. Under 'never', sandbox-blocked actions silently fail
//     instead of asking (RESEARCH.md section 5).
//   - approvalsReviewer is always 'user': approval requests must reach
//     Rundock, never an auto-review subagent.
//   - capabilities.experimentalApi is always false: Rundock stays on the
//     stable protocol surface (RESEARCH.md section 10).
//
// Wire rules (RESEARCH.md section 1): one JSON object per line; the server
// omits the `jsonrpc` field on everything it sends (by design; never
// require it); unknown notifications and unknown fields are ignored;
// malformed lines are logged and skipped, never thrown on; -32001 responses
// mean overload and are retried with jittered backoff.
//
// Turn subscriptions (returned by startTurn) are EventEmitters that emit
// every normalised event on the single channel 'event' (never the
// EventEmitter 'error' channel, which throws when unhandled):
//   { type:'delta', text }                            streamed agent text
//   { type:'text', text }                             authoritative full text
//   { type:'usage', usage }                           this turn's token usage
//   { type:'approval', kind, requestId, params, respond(decision) }
//   { type:'error', message, kind, willRetry }
//   { type:'compactionStarted' }                       the thread is being summarised
//   { type:'compacted', key }                          ...and was, once per summary
//   { type:'done', status, usage, error }             terminal, exactly once

const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const path = require('node:path');

const { classifyCodexError, resolveCodexBin } = require('./codex.js');
const { guardChildStdin } = require('./lib/runtime/child-stdin.js');
const { CODEX, launchPlan, unstarted } = require('./lib/runtime/npm-launcher.js');

// The log a client is given when it is given none: it says nothing.
const NO_LOG = () => {};

let PKG_VERSION = '0.0.0';
try { PKG_VERSION = require('./package.json').version || PKG_VERSION; } catch (e) { /* packaged builds carry package.json */ }

// ── Normalisation helpers ───────────────────────────────────────────────────

// Map the protocol's codexErrorInfo (RESEARCH.md section 7) onto Rundock's
// error kinds. badRequest is only a model problem when the message carries
// the CLI's model-unavailability wording (classifyCodexError owns that
// pattern); other bad requests stay 'unknown' so they surface verbatim.
// Object-form variants (httpConnectionFailed etc) also fall to 'unknown'.
function normalizeErrorKind(codexErrorInfo, message) {
  switch (codexErrorInfo) {
    case 'unauthorized': return 'auth';
    case 'usageLimitExceeded':
    case 'sessionBudgetExceeded': return 'quota';
    case 'contextWindowExceeded': return 'context';
    case 'badRequest':
      return classifyCodexError(message || '').kind === 'model' ? 'model' : 'unknown';
    default:
      return 'unknown';
  }
}

// tokenUsage.last -> the flat usage object the runtime consumes. Usage rides
// its own notification and arrives BEFORE turn/completed (RESEARCH.md
// section 6), so it is buffered per turn and attached to the done event.
// Only the counts the server reported: one it left out, or sent as anything
// but a whole number, is left out here too, never written as zero.
const USAGE_KEYS = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens'];
function isTokenCount(n) {
  return Number.isSafeInteger(n) && n >= 0;
}
function normalizeUsage(last) {
  const u = last && typeof last === 'object' ? last : {};
  const out = {};
  for (const key of USAGE_KEYS) if (isTokenCount(u[key])) out[key] = u[key];
  return out;
}

// The clock a turn's measured time is read from when turn/completed carries
// none. A module attribute, so a test replaces it in-process.
const clock = { now: () => Date.now() };

// The only version signal the protocol offers (RESEARCH.md section 2):
// userAgent is "<clientName>/<serverVersion> (OS ...) ...".
function parseUserAgentVersion(userAgent) {
  const m = /^[^/\s]+\/(\S+)/.exec(String(userAgent || ''));
  return m ? m[1] : null;
}

// Slices 1+2 support the four plain string decisions; the object forms
// (execpolicy/network amendments) come later if ever needed.
const APPROVAL_DECISIONS = new Set(['accept', 'acceptForSession', 'decline', 'cancel']);

// Whitelisted params, mirroring codex.js's whitelist philosophy: nothing the
// caller sends reaches the wire unless it is a known, safe key.
const THREAD_OPT_KEYS = ['cwd', 'model', 'sandbox', 'approvalPolicy', 'config', 'baseInstructions', 'developerInstructions', 'ephemeral'];
const TURN_OPT_KEYS = ['model', 'cwd', 'effort', 'summary', 'approvalPolicy', 'sandboxPolicy', 'outputSchema', 'clientUserMessageId'];

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// A record names the running turn only by that turn's own id, and an empty
// id names no turn, even when the turn/start reply gave the turn an empty one.
function namesActiveTurn(state, turnId) {
  return typeof turnId === 'string' && turnId !== '' && turnId === state.turnId;
}

// ── Client ──────────────────────────────────────────────────────────────────

class CodexAppServer extends EventEmitter {
  constructor(opts = {}) {
    super();
    this._binPath = opts.binPath || resolveCodexBin();
    this._spawnCwd = opts.cwd || process.cwd();
    this._spawnEnv = opts.env || process.env;
    // The platform the start is planned for, and the Node an npm launcher's
    // entry point is started with (_spawn). A test stands others in here.
    this._platform = opts.platform || process.platform;
    this._execPath = opts.execPath || process.execPath;
    this._clientName = opts.clientName || 'rundock';
    this._clientVersion = opts.clientVersion || PKG_VERSION;
    this._requestTimeoutMs = opts.requestTimeoutMs ?? 30000;
    this._approvalTimeoutMs = opts.approvalTimeoutMs ?? 120000;
    const or = opts.overloadRetry || {};
    this._overloadAttempts = or.attempts ?? 3;
    this._overloadBaseMs = or.baseMs ?? 250;
    this._overloadMaxMs = or.maxMs ?? 2000;
    const rb = opts.restartBackoff || {};
    this._restartBaseMs = rb.baseMs ?? 500;
    this._restartMaxMs = rb.maxMs ?? 30000;
    // Interrupt-initiated slot-release failsafe window; see interruptTurn.
    this._interruptFailsafeMs = opts.interruptFailsafeMs ?? 10000;
    // One interrupt retry before the failsafe fires (Windows Finding 7: the
    // VM's lost streams could swallow the first turn/interrupt in transit).
    // Defaults to the halfway point of the failsafe window; injectable.
    this._interruptRetryMs = opts.interruptRetryMs ?? Math.floor(this._interruptFailsafeMs / 2);
    this._shutdownGraceMs = opts.shutdownGraceMs ?? 3000;
    this._log = typeof opts.log === 'function' ? opts.log : NO_LOG;

    this._proc = null;
    this._spawnError = null;
    this._ready = false;
    this._everReady = false;
    this._closing = false;
    this._version = null;
    this._nextId = 1;
    this._pending = new Map();     // request id -> { method, resolve, reject, timer }
    this._activeTurns = new Map(); // threadId -> turn state (one active turn per thread)
    // Tombstones for turns released locally by the interrupt failsafe while
    // the SERVER may still be running them (Windows Finding 7: an accepted
    // interrupt the CLI then ignores). Late notifications carrying a
    // tombstoned turnId are dropped instead of being misrouted to whichever
    // turn now occupies the thread's slot. Bounded both ways; see
    // _tombstoneTurn.
    this._staleTurns = new Map();  // threadId -> Set of released turnIds
    // Helper threads a lead's turn started, kept apart from _activeTurns so
    // a helper's turn never touches its lead's (see _onSubAgentActivity),
    // and what thread/started said about threads not yet recorded. A helper
    // is kept until the process goes, however many start after it, so more
    // work for it is always seen and counted.
    this._helperThreads = new Map(); // helper threadId -> record
    this._threadInfo = new Map();    // threadId -> { name, role, upkeep, depth, turnId, ended, error, report, tokens, durationMs, files }
    this._fileWrites = 0;            // the order helpers' file changes were read in
    this._restartAttempt = 0;
    this._restartTimer = null;
    this._readBuffer = '';
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  // Spawn and handshake. Readiness = the initialize response (RESEARCH.md
  // section 2). Rejects if the process cannot come up; a client that never
  // reached ready does not auto-restart (that is a configuration error, not
  // a crash).
  async start() {
    if (this._closing) throw new Error('codex app-server client has been shut down');
    if (this._proc) throw new Error('codex app-server already started');
    await this._boot();
  }

  isReady() { return this._ready; }
  version() { return this._version; }
  // Child pid, for crash-cleanup registration by the supervisor's host.
  // Changes across restarts: re-read on every 'ready' event.
  pid() { return this._proc ? this._proc.pid : null; }

  // Clean shutdown: interrupt any active turns so the server can end them,
  // then SIGTERM, escalating to SIGKILL after the grace period. Disables
  // auto-restart permanently.
  async shutdown() {
    this._closing = true;
    if (this._restartTimer) { clearTimeout(this._restartTimer); this._restartTimer = null; }
    const proc = this._proc;
    if (!proc) return;
    const interrupts = [];
    for (const [threadId, state] of this._activeTurns) {
      if (state.turnId != null) {
        interrupts.push(
          this._rawRequest('turn/interrupt', { threadId, turnId: state.turnId },
            { timeoutMs: Math.min(this._shutdownGraceMs, 1000) }).catch(() => {})
        );
      }
    }
    if (interrupts.length) {
      await Promise.all(interrupts);
      // The interrupt RESPONSE races the server's follow-up turn/completed
      // notification (separate writes on the same pipe): signalling now can
      // kill the process before that line is flushed and the turn would
      // surface as failed instead of interrupted. Wait, bounded, for the
      // interrupted turns to actually finish before terminating.
      const deadline = Date.now() + Math.min(this._shutdownGraceMs, 1000);
      while (this._activeTurns.size > 0 && this._proc === proc && Date.now() < deadline) {
        await sleep(5);
      }
    }
    if (this._proc !== proc) return; // died while interrupting; exit handled
    const exited = new Promise(resolve => {
      if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
      proc.once('close', resolve);
    });
    try { proc.kill('SIGTERM'); } catch (e) { /* already gone */ }
    const killTimer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch (e) { /* already gone */ }
    }, this._shutdownGraceMs);
    await exited;
    clearTimeout(killTimer);
  }

  _spawn() {
    // On Windows an npm launcher (`codex.cmd`) is never started: the entry
    // point it names is, with Node, and inside the Electron app with
    // ELECTRON_RUN_AS_NODE added for that start only. A package that cannot
    // be read starts nothing: a stand-in fails as a start that could not run
    // would, with the reason (lib/runtime/npm-launcher.js).
    const launch = launchPlan(this._binPath, CODEX, { platform: this._platform, execPath: this._execPath });
    const proc = launch.refusal ? unstarted(launch.refusal) : spawn(launch.program, [...launch.args, 'app-server'], {
      cwd: this._spawnCwd,
      env: launch.env ? { ...this._spawnEnv, ...launch.env } : this._spawnEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this._proc = proc;
    this._readBuffer = '';
    // A request written after the process stopped, before its close has
    // run, fails asynchronously with EPIPE. That is logged and left to the
    // close below, which rejects what was in flight; it never ends the host
    // (lib/runtime/child-stdin.js). A client given no log of its own says
    // nothing else, but a failed write still is: the line goes to stderr,
    // as the Claude path's does.
    guardChildStdin(proc, 'codex app-server', { log: this._log === NO_LOG ? undefined : (line) => this._log(line) });
    proc.stdout.setEncoding('utf-8');
    proc.stdout.on('data', chunk => { if (this._proc === proc) this._onData(chunk); });
    proc.stderr.setEncoding('utf-8');
    proc.stderr.on('data', chunk => this._log(`codex app-server stderr: ${String(chunk).trim()}`));
    // 'error' (spawn failure) and 'close' can both fire; collapse to one.
    // 'close' rather than 'exit': it waits for stdio to drain, so lines the
    // server wrote just before dying (e.g. turn/completed after an
    // interrupt) are still parsed before in-flight turns are failed.
    let gone = false;
    const onGone = (code, signal) => {
      if (gone) return;
      gone = true;
      if (this._proc === proc) this._onExit(code, signal);
    };
    proc.on('close', onGone);
    proc.on('error', err => {
      this._log(`codex app-server spawn error: ${err.message}`);
      // Remember the spawn failure so in-flight request rejections (the
      // initialize handshake in particular) can carry the real error code:
      // the host maps ENOENT to install guidance.
      this._spawnError = err;
      onGone(-1, null);
    });
  }

  async _boot() {
    this._spawn();
    // Handshake: exactly one initialize request, then the initialized
    // notification (RESEARCH.md section 2).
    const result = await this._rawRequest('initialize', {
      clientInfo: { name: this._clientName, title: 'Rundock', version: this._clientVersion },
      // Invariant: never opt into the experimental surface (section 10).
      capabilities: { experimentalApi: false },
    }, { beforeReady: true });
    this._version = parseUserAgentVersion(result && result.userAgent);
    this._writeLine({ jsonrpc: '2.0', method: 'initialized' });
    this._ready = true;
    this._everReady = true;
    this._restartAttempt = 0;
    this.emit('ready', { version: this._version });
  }

  _onExit(code, signal) {
    this._proc = null;
    this._ready = false;
    const spawnError = this._spawnError;
    this._spawnError = null;
    // In-flight requests can never complete: reject them now. When the exit
    // was a spawn failure, carry its code (ENOENT etc) on the rejection so
    // the host can surface accurate guidance.
    for (const [, pending] of this._pending) {
      clearTimeout(pending.timer);
      const err = new Error(spawnError
        ? `codex app-server failed to start: ${spawnError.message}`
        : `codex app-server exited before responding to ${pending.method}`);
      if (spawnError && spawnError.code) err.code = spawnError.code;
      if (spawnError) err.cause = spawnError;
      pending.reject(err);
    }
    this._pending.clear();
    // In-flight turns are gone with the process. Thread state lives on disk
    // (RESEARCH.md section 3) so the THREAD survives, but the turn itself is
    // unrecoverable: surface it as an error.
    // Tombstones exist to filter late notifications from THIS process; a
    // fresh process cannot replay them, so they never outlive it.
    this._staleTurns.clear();
    this._endHelperThreads();
    for (const [, state] of this._activeTurns) {
      if (state.interruptFailsafeTimer) { clearTimeout(state.interruptFailsafeTimer); state.interruptFailsafeTimer = null; }
      if (state.interruptRetryTimer) { clearTimeout(state.interruptRetryTimer); state.interruptRetryTimer = null; }
      for (const [, approval] of state.approvals) clearTimeout(approval.timer);
      state.approvals.clear();
      this._emitTurnEvent(state, { type: 'error', message: 'codex app-server exited mid-turn', kind: 'unknown', willRetry: false });
      state.finished = true;
      state.sub.emit('event', { type: 'done', status: 'failed', usage: state.usage, error: { message: 'codex app-server exited mid-turn' } });
    }
    this._activeTurns.clear();
    this.emit('exit', { code, signal, intentional: this._closing });
    if (!this._closing && this._everReady) this._scheduleRestart();
  }

  // Capped exponential backoff; the attempt counter resets on 'ready'.
  _scheduleRestart() {
    this._restartAttempt += 1;
    const delayMs = Math.min(this._restartBaseMs * 2 ** (this._restartAttempt - 1), this._restartMaxMs);
    this.emit('restart', { attempt: this._restartAttempt, delayMs });
    this._restartTimer = setTimeout(() => {
      this._restartTimer = null;
      if (this._closing) return;
      // A failed boot exits (or never starts) the child; _onExit schedules
      // the next attempt, so the error only needs logging here.
      this._boot().catch(err => this._log(`codex app-server restart failed: ${err.message}`));
    }, delayMs);
  }

  // ── Wire ──────────────────────────────────────────────────────────────────

  // Line-atomic writer: one write() call per message (JSON + newline), so
  // callers can never interleave partial lines on the pipe. Returns false
  // instead of throwing when the process is gone.
  _writeLine(obj) {
    const proc = this._proc;
    if (!proc || !proc.stdin || proc.stdin.destroyed || !proc.stdin.writable) return false;
    try {
      proc.stdin.write(JSON.stringify(obj) + '\n');
      return true;
    } catch (e) {
      this._log(`codex app-server write failed: ${e.message}`);
      return false;
    }
  }

  _onData(chunk) {
    this._readBuffer += chunk;
    let idx;
    while ((idx = this._readBuffer.indexOf('\n')) >= 0) {
      const line = this._readBuffer.slice(0, idx);
      this._readBuffer = this._readBuffer.slice(idx + 1);
      if (!line.trim()) continue;
      let msg;
      // Malformed lines: log and skip, never throw (RESEARCH.md section 10).
      try { msg = JSON.parse(line); } catch (e) {
        this._log(`codex app-server: skipping malformed line: ${line.slice(0, 200)}`);
        continue;
      }
      if (!msg || typeof msg !== 'object') continue;
      try { this._dispatch(msg); } catch (e) {
        this._log(`codex app-server: dispatch failed: ${e.message}`);
      }
    }
  }

  // The server omits `jsonrpc` on everything it sends (section 1): classify
  // by the fields present, never by strict JSON-RPC validation.
  _dispatch(msg) {
    if (typeof msg.method === 'string') {
      if (msg.id !== undefined && msg.id !== null) this._onServerRequest(msg);
      else this._onNotification(msg.method, msg.params || {});
    } else if (msg.id !== undefined && msg.id !== null) {
      this._onResponse(msg);
    }
  }

  // ── Requests (client to server) ───────────────────────────────────────────

  _rawRequest(method, params, { beforeReady = false, timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      if (!beforeReady && !this._ready) {
        return reject(new Error(`codex app-server not ready (request ${method})`));
      }
      const id = this._nextId++;
      const limit = timeoutMs ?? this._requestTimeoutMs;
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`codex app-server request timed out after ${limit}ms: ${method}`));
      }, limit);
      this._pending.set(id, { method, resolve, reject, timer });
      if (!this._writeLine({ jsonrpc: '2.0', id, method, params })) {
        this._pending.delete(id);
        clearTimeout(timer);
        reject(new Error(`codex app-server not writable (request ${method})`));
      }
    });
  }

  // Correlated request with overload handling: -32001 responses retry with
  // jittered exponential backoff, bounded attempts (RESEARCH.md section 1).
  async request(method, params, reqOpts = {}) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this._rawRequest(method, params, reqOpts);
      } catch (err) {
        if (err && err.code === -32001 && attempt < this._overloadAttempts && !this._closing) {
          const cap = Math.min(this._overloadBaseMs * 2 ** attempt, this._overloadMaxMs);
          await sleep(cap / 2 + Math.random() * (cap / 2));
          continue;
        }
        throw err;
      }
    }
  }

  _onResponse(msg) {
    const pending = this._pending.get(msg.id);
    if (!pending) return; // late reply after a timeout: ignore
    this._pending.delete(msg.id);
    clearTimeout(pending.timer);
    if (msg.error) {
      const err = new Error(`codex app-server ${pending.method} failed: ${msg.error.message || 'unknown error'}`);
      err.code = msg.error.code;
      err.data = msg.error.data;
      pending.reject(err);
    } else {
      pending.resolve(msg.result);
    }
  }

  // ── Threads ───────────────────────────────────────────────────────────────

  _sanitizeThreadParams(opts = {}) {
    if (opts.sandbox === 'danger-full-access') {
      throw new Error('refusing to pass danger-full-access: the sandbox invariant is never weakened');
    }
    const params = {};
    for (const key of THREAD_OPT_KEYS) {
      if (opts[key] !== undefined) params[key] = opts[key];
    }
    // Invariant: approvals always come to Rundock, never an auto-reviewer.
    // Note approvalPolicy is only ever a pass-through above: 'never' must be
    // an explicit caller choice, not a default.
    params.approvalsReviewer = 'user';
    return params;
  }

  async startThread(opts = {}) {
    const result = await this.request('thread/start', this._sanitizeThreadParams(opts));
    return { threadId: result.thread.id };
  }

  async resumeThread(threadId, overrides = {}) {
    const params = this._sanitizeThreadParams(overrides);
    params.threadId = threadId;
    const result = await this.request('thread/resume', params);
    return { threadId: result.thread.id };
  }

  // ── Turns ─────────────────────────────────────────────────────────────────

  // Start a turn and return its subscription (an EventEmitter emitting the
  // normalised events documented at the top of this file on the 'event'
  // channel). Also exposed: sub.threadId, sub.turnId (populated once known)
  // and sub.started (a promise resolving to { turnId }). extraItems follow
  // the text in the turn's input; see checkExtraItems.
  startTurn(threadId, inputText, perTurnOpts = {}, extraItems = []) {
    if (typeof inputText !== 'string') throw new TypeError('inputText must be a string');
    checkExtraItems(extraItems);
    if (this._activeTurns.has(threadId)) {
      // The server enforces one active turn per thread (RESEARCH.md section
      // 9); failing fast here keeps the error synchronous and the wire clean.
      throw new Error(`a turn is already active on thread ${threadId}`);
    }
    const sp = perTurnOpts.sandboxPolicy;
    if (sp && sp.type === 'dangerFullAccess') {
      throw new Error('refusing to pass dangerFullAccess: the sandbox invariant is never weakened');
    }
    const params = { threadId, input: [{ type: 'text', text: inputText }, ...extraItems] };
    for (const key of TURN_OPT_KEYS) {
      if (perTurnOpts[key] !== undefined) params[key] = perTurnOpts[key];
    }

    const sub = new EventEmitter();
    sub.threadId = threadId;
    sub.turnId = null;
    const state = {
      threadId,
      sub,
      turnId: null,
      usage: null,             // buffered from thread/tokenUsage/updated (section 6)
      lastCountedTotal: null,  // total.totalTokens of the last update added in
      startedAt: clock.now(),  // the measured time's start, when the server sends none
      agentItemIds: new Set(), // delta guard: only items announced as agentMessage
      approvals: new Map(),    // server request id -> { timer, respond }
      finished: false,
      startedPromise: null,
      interruptFailsafeTimer: null, // armed by interruptTurn; see _armInterruptFailsafe
      interruptRetryTimer: null,    // one halfway-point interrupt re-send
      compaction: { byItem: new Map(), current: null, activity: false, count: 0 }, // see _onCompaction
      // Told of this turn's helper threads (see _onSubAgentActivity); kept
      // out of TURN_OPT_KEYS, so the server never sees it.
      helpers: typeof perTurnOpts.helpers === 'function' ? perTurnOpts.helpers : null,
      helperItems: new Set(),
    };
    this._activeTurns.set(threadId, state);

    state.startedPromise = this.request('turn/start', params).then(result => {
      if (state.turnId == null) state.turnId = result.turn.id;
      sub.turnId = state.turnId;
      return { turnId: state.turnId };
    });
    sub.started = state.startedPromise;
    // If turn/start itself fails the turn never existed server-side; the
    // catch below also marks the promise handled for callers who ignore it.
    state.startedPromise.catch(err => {
      if (this._activeTurns.get(threadId) === state) this._activeTurns.delete(threadId);
      this._emitTurnEvent(state, { type: 'error', message: err.message, kind: 'unknown', willRetry: false });
      this._finishTurn(state, { status: 'failed', error: { message: err.message } });
    });
    return sub;
  }

  // Add text to the running turn without interrupting it (turn/steer), the
  // protocol's one way to give the model a line mid-turn. Rejects when the
  // turn has ended or the server cannot take it (an older Codex has no such
  // method), so the caller can say it another way.
  steerTurn(threadId, text) {
    const state = this._activeTurns.get(threadId);
    if (!state || state.finished || state.turnId == null) {
      return Promise.reject(new Error(`no active turn to steer on thread ${threadId}`));
    }
    return this.request('turn/steer', { threadId, expectedTurnId: state.turnId, input: [{ type: 'text', text: String(text) }] });
  }

  // Interrupt a turn. turnId is tracked internally from the turn/start
  // response; passing it explicitly is optional.
  async interruptTurn(threadId, turnId) {
    let id = turnId;
    const state = this._activeTurns.get(threadId);
    if (id == null && state) {
      if (state.turnId == null && state.startedPromise) {
        try { await state.startedPromise; } catch (e) { /* turn/start failed */ }
      }
      id = state.turnId;
    }
    if (id == null) throw new Error(`no active turn to interrupt on thread ${threadId}`);
    // Slot-release failsafe (Windows VM Finding 6, Mode 2): the client-side
    // active-turn slot normally frees only on the turn's done event, so a
    // lost interrupt response/turn/completed (observed live with periodic
    // network stream disconnects) left the slot occupied for tens of
    // seconds and every follow-up failed with "a turn is already active".
    // Once an interrupt has been sent, a bounded window is armed: if no
    // terminal event arrives inside it, the slot is released locally and
    // done {status:'interrupted'} is emitted. The SERVER's protocol state
    // stays authoritative for a turn that is genuinely still active there:
    // a subsequent turn/start it rejects surfaces to the host, which treats
    // it as retryable.
    if (state) this._armInterruptFailsafe(state);
    return this.request('turn/interrupt', { threadId, turnId: id });
  }

  _armInterruptFailsafe(state) {
    if (state.finished || state.interruptFailsafeTimer) return;
    const timer = setTimeout(() => {
      state.interruptFailsafeTimer = null;
      if (state.finished) return;
      this._log(`no turn/completed within ${this._interruptFailsafeMs}ms of interrupting thread ${state.threadId}; releasing the turn slot locally`);
      // The SERVER may still be running this turn (Windows Finding 7: the
      // interrupt was accepted but ignored). Tombstone the turnId so its
      // late notifications are dropped instead of leaking into whichever
      // turn occupies this thread's slot next.
      if (state.turnId != null) this._tombstoneTurn(state.threadId, state.turnId);
      this._finishTurn(state, { status: 'interrupted' });
    }, this._interruptFailsafeMs);
    if (timer.unref) timer.unref();
    state.interruptFailsafeTimer = timer;
    // One interrupt re-send at the (injectable) halfway point: rescues a
    // first interrupt lost in transit (the VM's periodic stream disconnects)
    // and is harmless when it landed, because interrupting an ended turn
    // errors benignly and the rejection is swallowed here.
    const retryTimer = setTimeout(() => {
      state.interruptRetryTimer = null;
      if (state.finished || state.turnId == null) return;
      this._log(`no turn/completed within ${this._interruptRetryMs}ms of interrupting thread ${state.threadId}; re-sending turn/interrupt for turn ${state.turnId}`);
      this.request('turn/interrupt', { threadId: state.threadId, turnId: state.turnId })
        .catch(() => { /* already ended or not running: benign */ });
    }, this._interruptRetryMs);
    if (retryTimer.unref) retryTimer.unref();
    state.interruptRetryTimer = retryTimer;
  }

  // ── Stale-turn tombstones (Windows Finding 7) ────────────────────────────

  // Bounded per thread (a runaway interrupt loop cannot grow a set without
  // limit) and across threads (an abandoned thread's tombstones age out
  // FIFO once many threads have released turns).
  _tombstoneTurn(threadId, turnId) {
    let set = this._staleTurns.get(threadId);
    if (!set) {
      if (this._staleTurns.size >= 64) {
        const oldestThread = this._staleTurns.keys().next().value;
        this._staleTurns.delete(oldestThread);
      }
      set = new Set();
      this._staleTurns.set(threadId, set);
    }
    set.add(turnId);
    while (set.size > 8) set.delete(set.values().next().value);
  }

  _isStaleTurn(threadId, turnId) {
    const set = this._staleTurns.get(threadId);
    return !!(set && set.has(turnId));
  }

  _clearStaleTurn(threadId, turnId) {
    const set = this._staleTurns.get(threadId);
    if (!set) return;
    set.delete(turnId);
    if (set.size === 0) this._staleTurns.delete(threadId);
  }

  _emitTurnEvent(state, ev) {
    if (state.finished) return;
    state.sub.emit('event', ev);
  }

  // Terminal: emits done exactly once and releases the thread's active slot.
  _finishTurn(state, { status, error = null, durationMs }) {
    if (state.finished) return;
    if (state.interruptFailsafeTimer) {
      clearTimeout(state.interruptFailsafeTimer);
      state.interruptFailsafeTimer = null;
    }
    if (state.interruptRetryTimer) {
      clearTimeout(state.interruptRetryTimer);
      state.interruptRetryTimer = null;
    }
    for (const [, approval] of state.approvals) {
      clearTimeout(approval.timer);
      // Unblock the server if an approval is still pending at turn end; a
      // decline for an already-resolved request is ignored server-side.
      try { approval.respond('decline'); } catch (e) { /* already answered */ }
    }
    state.approvals.clear();
    state.finished = true;
    if (this._activeTurns.get(state.threadId) === state) this._activeTurns.delete(state.threadId);
    this._endTurnHelpers(state);
    if (!isTokenCount(durationMs)) durationMs = clock.now() - state.startedAt;
    // Kept on the subscription too, for a caller that holds the turn's
    // subscription when it reports the turn rather than its done event.
    state.sub.durationMs = durationMs;
    state.sub.emit('event', { type: 'done', status, usage: state.usage, durationMs, error: status === 'failed' ? error : null });
  }

  // ── Notifications (server to client) ─────────────────────────────────────

  // Demultiplexed by threadId AND turnId: one process serves many threads
  // and their notifications interleave on the same pipe (RESEARCH.md section
  // 9), and consecutive turns can overlap on ONE thread when an interrupt is
  // accepted but ignored (Windows Finding 7: the "cancelled" turn runs to
  // completion in the background while a new turn streams). threadId alone
  // picks the slot; the notification's turnId must then match the slot's
  // turn, or the event is dropped. Unknown methods are ignored by design
  // (section 10).
  _onNotification(method, params) {
    if (!params || typeof params !== 'object') return;
    if (method === 'thread/started') { this._onThreadStarted(params.thread); return; }
    const state = params.threadId != null ? this._activeTurns.get(params.threadId) : null;
    if (!state && params.threadId != null && this._onOtherThread(method, params)) return;
    // Every turn-scoped notification carries its turnId: item/* and
    // thread/tokenUsage/updated and error as params.turnId, turn/started and
    // turn/completed inside params.turn.
    const notifTurnId = params.turnId != null ? params.turnId
      : (params.turn && params.turn.id != null ? params.turn.id : null);
    if (notifTurnId != null && params.threadId != null && this._isStaleTurn(params.threadId, notifTurnId)) {
      // A turn released locally by the interrupt failsafe finished on the
      // server after all: drop everything it emits. Its late turn/completed
      // is also the signal that nothing more can arrive for it, so the
      // tombstone (the last internal state held for the turn) is cleared.
      if (method === 'turn/completed') this._clearStaleTurn(params.threadId, notifTurnId);
      this._log(`codex app-server: dropping ${method} from superseded turn ${notifTurnId} on thread ${params.threadId}`);
      return;
    }
    if (state && notifTurnId != null && state.turnId != null && notifTurnId !== state.turnId) {
      // Turn-scoped event for a turn that does not own this thread's slot
      // (e.g. a zombie whose tombstone aged out): never misroute it.
      this._log(`codex app-server: dropping ${method} for turn ${notifTurnId} on thread ${params.threadId} (active turn is ${state.turnId})`);
      return;
    }
    // Anything else this turn does keeps the summary records on either side
    // of it apart (see _onCompaction).
    if (state && typeof method === 'string' && method.startsWith('item/') && namesActiveTurn(state, notifTurnId)
      && !(params.item && params.item.type === 'contextCompaction')) {
      state.compaction.activity = true;
    }
    switch (method) {
      case 'turn/started': {
        // Backup turnId source: the notification can beat the turn/start
        // response's promise resolution because both arrive on the same pipe.
        if (state && state.turnId == null && params.turn) {
          state.turnId = params.turn.id;
          state.sub.turnId = state.turnId;
        }
        return;
      }
      case 'item/started': {
        if (state && params.item && params.item.type === 'agentMessage') {
          state.agentItemIds.add(params.item.id);
        }
        if (state && params.item && params.item.type === 'contextCompaction') this._onCompaction(state, 'started', params);
        if (state && params.item && params.item.type === 'subAgentActivity') this._onSubAgentActivity(state, params.item);
        return;
      }
      case 'item/agentMessage/delta': {
        // Guard by itemId: only stream deltas for items announced as
        // agentMessage (RESEARCH.md section 4); anything else is skipped.
        if (state && state.agentItemIds.has(params.itemId)) {
          this._emitTurnEvent(state, { type: 'delta', text: params.delta });
        }
        return;
      }
      case 'item/completed': {
        // The completed agentMessage carries the authoritative full text.
        if (state && params.item && params.item.type === 'agentMessage') {
          this._emitTurnEvent(state, { type: 'text', text: params.item.text || '' });
        }
        if (state && params.item && params.item.type === 'contextCompaction') this._onCompaction(state, 'completed', params);
        if (state && params.item && params.item.type === 'subAgentActivity') this._onSubAgentActivity(state, params.item);
        return;
      }
      case 'thread/compacted': {
        if (state) this._onCompaction(state, 'notice', params);
        return;
      }
      case 'thread/tokenUsage/updated': {
        // Arrives BEFORE turn/completed; buffer per turn (section 6).
        // Cross-turn mismatches were already dropped by the turn-strict
        // routing above.
        // Each update reports the call it follows (last), so a turn's usage
        // is their sum. The server repeats an update unchanged: one whose
        // running total matches the last one added is not added again.
        if (state) {
          const tokenUsage = params.tokenUsage || {};
          const total = tokenUsage.total && tokenUsage.total.totalTokens;
          if (isTokenCount(total) && total === state.lastCountedTotal) return;
          state.lastCountedTotal = isTokenCount(total) ? total : null;
          const sum = { ...state.usage };
          for (const [key, n] of Object.entries(normalizeUsage(tokenUsage.last))) sum[key] = (sum[key] || 0) + n;
          state.usage = sum;
          this._emitTurnEvent(state, { type: 'usage', usage: state.usage });
        }
        return;
      }
      case 'error': {
        // Turn-level error stream (section 7). willRetry true means the
        // server is retrying internally: the turn is not terminal yet, so
        // only turn/completed ends it.
        if (!state) return;
        const e = params.error || {};
        this._emitTurnEvent(state, {
          type: 'error',
          message: e.message || 'Codex error',
          kind: normalizeErrorKind(e.codexErrorInfo, e.message),
          willRetry: !!params.willRetry,
        });
        return;
      }
      case 'turn/completed': {
        if (!state) return;
        const turn = params.turn || {};
        this._finishTurn(state, { status: turn.status || 'completed', error: turn.error || null, durationMs: turn.durationMs });
        return;
      }
      default:
        return; // unknown notifications are expected and ignored
    }
  }

  // ONE SUMMARY, ONE EVENT. Codex records a summary twice over: the
  // contextCompaction item (started, then completed) and, on servers that
  // still send it, the deprecated thread/compacted notice for the same turn.
  // An item names its summary by its id; a notice carries only its thread
  // and turn ids (ContextCompactedNotification in the protocol schema), so a
  // notice sent again and a second summary announced by a notice alone are
  // told apart only by what came between them. A summary takes new
  // conversation to trigger, so between two real summaries in one turn the
  // turn always does something else: an item/* record that is not a
  // summary's (a message delta, a tool item, a reasoning item). Hence:
  // - two item ids are always two summaries;
  // - otherwise, a record with nothing else since the last summary record
  //   belongs to that summary (a repeat, or a notice and its item in either
  //   order), and one after other activity starts a new summary.
  // Each summary emits 'compacted' once, keyed by its item id or, when it was
  // first announced by a notice, by the turn id and its place in the turn, so
  // each key belongs to one summary and the window's key-based dedupe keeps
  // two apart while still dropping a replay. Limit: a notice repeated after
  // other activity counts as a second summary. A record missing its ids is
  // not a summary, and every record must name this turn by a nonempty id:
  // routing above drops one naming another turn but lets through one naming
  // none, and a turn whose id is empty or unknown draws nothing.
  _onCompaction(state, kind, params) {
    if (!namesActiveTurn(state, params.turnId)) return;
    const c = state.compaction;
    const last = c.activity ? null : c.current;
    let summary = null;
    if (kind === 'notice') {
      summary = last;
    } else {
      const id = params.item.id;
      if (typeof id !== 'string' || !id) return;
      summary = c.byItem.get(id) || (last && last.itemId == null ? last : null);
      if (summary) summary.itemId = id;
    }
    if (!summary) {
      c.count += 1;
      summary = { itemId: kind === 'notice' ? null : params.item.id, ordinal: c.count, started: false, emitted: false };
    }
    if (summary.itemId) c.byItem.set(summary.itemId, summary);
    c.current = summary;
    c.activity = false;
    if (kind === 'started') {
      if (summary.started || summary.emitted) return;
      summary.started = true;
      this._emitTurnEvent(state, { type: 'compactionStarted' });
      return;
    }
    if (summary.emitted) return;
    summary.emitted = true;
    this._emitTurnEvent(state, { type: 'compacted', key: summary.itemId || `${state.turnId}:compacted:${summary.ordinal}` });
  }

  // ── Server-to-client requests (approvals; RESEARCH.md section 5) ─────────

  _onServerRequest(msg) {
    const { id, method } = msg;
    const params = msg.params || {};
    if (method === 'item/permissions/requestApproval') {
      // DECLINED AT ONCE, NEVER GRANTED. The agent asking to widen its own
      // permission profile gets an empty grant straight away, so a turn never
      // waits on it; the turn is told, so the person can be.
      this._writeLine({ jsonrpc: '2.0', id, result: permissionsRefusal() });
      const st = this._activeTurns.get(params.threadId);
      if (st) this._emitTurnEvent(st, { type: 'permissionsRefused', params });
      return;
    }
    const kind = method === 'item/commandExecution/requestApproval' ? 'command'
      : method === 'item/fileChange/requestApproval' ? 'fileChange'
        : null;
    if (!kind) {
      // Every server request MUST get a response or the turn blocks forever;
      // refusing unknown ones is the safe default.
      this._writeLine({ jsonrpc: '2.0', id, error: { code: -32601, message: `unsupported server request: ${method}` } });
      return;
    }
    // A recorded helper's request is held in its lead's running turn.
    const helper = this._activeTurns.has(params.threadId) ? null : this._askingHelper(params.threadId);
    const state = helper ? this._activeTurns.get(helper.leadThreadId) : this._activeTurns.get(params.threadId);
    let answered = false;
    const respond = (decision) => {
      if (!APPROVAL_DECISIONS.has(decision)) {
        throw new Error(`invalid approval decision: ${decision} (accept | acceptForSession | decline | cancel)`);
      }
      if (answered) return false;
      answered = true;
      if (state) {
        const a = state.approvals.get(id);
        if (a) { clearTimeout(a.timer); state.approvals.delete(id); }
      }
      this._writeLine({ jsonrpc: '2.0', id, result: { decision } });
      return true;
    };
    // A turn can never hang forever on an unanswered approval: auto-decline
    // after the configured window. respond() cancels this timer.
    const timer = setTimeout(() => {
      try { respond('decline'); } catch (e) { /* unreachable: decline is valid */ }
    }, this._approvalTimeoutMs);
    if (timer.unref) timer.unref();
    if (!state) {
      // No turn to route this to (already finished or unknown thread):
      // decline immediately rather than leave the server blocked.
      clearTimeout(timer);
      respond('decline');
      return;
    }
    state.approvals.set(id, { timer, respond });
    // steer() adds a line to this same turn after the decision, for the agent
    // to read before it carries on (see steerTurn).
    // A helper's line goes on the helper's own turn.
    const steer = helper ? (text) => this._steerHelper(helper, params.turnId, text) : (text) => this.steerTurn(state.threadId, text);
    this._emitTurnEvent(state, { type: 'approval', kind, requestId: id, params, respond, steer,
      ...(helper ? { helper: { threadId: helper.threadId, name: helper.name } } : {}) });
  }

  // ── Helper threads ───────────────────────────────────────────────────────

  // HELPERS. A lead's turn can start helpers, each a thread of its own that
  // runs its own turns. The lead's thread records each start as a
  // subAgentActivity item; the helper's thread announces itself with
  // thread/started, whose source names a helper, an upkeep thread (a bare
  // string: review, compact, memory_consolidation) or a helper's own helper
  // (depth 2). The two arrive in either order. A turn started with a
  // `helpers` handler is told, with the helper's record:
  //   'start'      a helper started, or an ended one was given more work;
  //                rec.state is running, or its final state when its turn
  //                ended before the lead's thread recorded it
  //   'turn'       its own turn id is known (rec.turnId)
  //   'update'     its name, role, step or last file changed
  //   'end'        its turn ended, or its lead's did; rec.state is completed,
  //                failed or killed
  //   'withdrawn'  it proved to be upkeep or a helper's own helper
  // A turn started without one records nothing.
  _onThreadStarted(thread) {
    const sub = thread && thread.source && thread.source.subAgent;
    if (!sub || typeof thread.id !== 'string') return;
    const spawn = sub.thread_spawn || {};
    const info = this._infoOf(thread.id);
    info.name = thread.agentNickname || spawn.agent_nickname || info.name;
    info.role = thread.agentRole || spawn.agent_role || info.role;
    info.upkeep = typeof sub === 'string';
    info.depth = Number.isInteger(spawn.depth) ? spawn.depth : 1;
    const rec = this._helperThreads.get(thread.id);
    if (!rec) return;
    if (info.upkeep || info.depth > 1) {
      this._helperThreads.delete(thread.id);
      this._tellHelper(rec, 'withdrawn');
      return;
    }
    rec.name = info.name || rec.name;
    rec.role = info.role || rec.role;
    this._tellHelper(rec, 'update');
  }

  _infoOf(threadId) {
    let info = this._threadInfo.get(threadId);
    if (!info) {
      if (this._threadInfo.size >= 256) this._threadInfo.delete(this._threadInfo.keys().next().value);
      info = { name: null, role: null, upkeep: false, depth: 1, turnId: null, ended: null, error: null, report: null, tokens: null, durationMs: null, files: new Map() };
      this._threadInfo.set(threadId, info);
    }
    return info;
  }

  // The lead's thread recorded a helper starting, being given more work or
  // being stopped. Only a start records one, once per item.
  _onSubAgentActivity(state, item) {
    if (!state.helpers || typeof item.agentThreadId !== 'string') return;
    const known = this._helperThreads.get(item.agentThreadId);
    if (item.kind === 'interrupted') {
      if (known && known.state === 'running') { known.state = 'killed'; this._tellHelper(known, 'end'); }
      return;
    }
    if (item.kind !== 'started' || known || state.helperItems.has(item.id)) return;
    state.helperItems.add(item.id);
    const info = this._threadInfo.get(item.agentThreadId) || {};
    if (info.upkeep || info.depth > 1) return;
    const rec = {
      threadId: item.agentThreadId, leadThreadId: state.threadId, leadTurnId: state.turnId,
      name: info.name || lastPart(item.agentPath) || item.agentThreadId, role: info.role || null,
      state: info.ended || 'running', turnId: info.turnId || null, step: null, file: null, capped: false, notify: state.helpers,
      report: info.report ?? null, tokens: info.tokens ?? null, durationMs: info.durationMs ?? null,
      error: info.error || null, files: new Map(info.files),
    };
    this._helperThreads.set(rec.threadId, rec);
    this._tellHelper(rec, 'start');
    if (rec.state === 'running' && rec.turnId != null) this._tellHelper(rec, 'turn');
  }

  // A notification on a thread with no active turn of ours. A recorded
  // helper's turn, items and end are its own, and so are what it leaves: its
  // last completed agent message (its report), its thread's token total, its
  // turn's time, every path its file changes name with the order it was first
  // written in, and what a turn that failed said went wrong: the turn's own
  // error, or else the thread's last error notification. Its streamed text
  // goes nowhere. True when the notification was a helper's.
  _onOtherThread(method, params) {
    const rec = this._helperThreads.get(params.threadId);
    const turnId = params.turn && params.turn.id != null ? params.turn.id : null;
    const said = (params.error || (params.turn && params.turn.error) || {}).message || null;
    if (!rec) {
      // Kept for the record the lead's activity item may make: the turn's id,
      // and its end, error and time when the helper's turn ended first, until a
      // newer turn; and what the thread leaves, its last completed agent message,
      // its token total and the paths its file changes name, whichever turn they
      // came in.
      if (method === 'turn/started' && turnId != null) Object.assign(this._infoOf(params.threadId), { turnId, ended: null, error: null, durationMs: null });
      if (method === 'error' && said) this._infoOf(params.threadId).error = said;
      if (method === 'turn/completed' && turnId != null) {
        const info = this._infoOf(params.threadId);
        if (info.turnId == null || info.turnId === turnId) {
          info.ended = endState(params.turn.status);
          info.error = said || info.error;
          info.durationMs = params.turn.durationMs;
        }
      }
      if (method === 'item/completed' && params.item && params.item.type === 'agentMessage' && typeof params.item.text === 'string') this._infoOf(params.threadId).report = params.item.text;
      const early = method === 'item/completed' && params.item ? changedPaths(params.item) : [];
      if (early.length) this._noteFiles(this._infoOf(params.threadId).files, early);
      if (method === 'thread/tokenUsage/updated') {
        const total = params.tokenUsage && params.tokenUsage.total && params.tokenUsage.total.totalTokens;
        if (isTokenCount(total)) this._infoOf(params.threadId).tokens = total;
      }
      return false;
    }
    if (method === 'error') {
      rec.error = said || rec.error;
    } else if (method === 'turn/started') {
      rec.turnId = turnId;
      rec.error = null;
      rec.durationMs = null;
      // Its lead's turn has ended, so it ends too: interrupted here, or by the
      // cap when that is what stops it, and never shown running.
      if (!this._activeTurns.has(rec.leadThreadId)) {
        if (rec.capped) this._tellHelper(rec, 'turn');
        else this.interruptTurn(rec.threadId, turnId).catch(() => {});
        return true;
      }
      // The lead turn that gave it this work is told of it and of its end, not
      // the one that first recorded the helper, which may be over.
      rec.notify = this._activeTurns.get(rec.leadThreadId).helpers || rec.notify;
      if (rec.state !== 'running') {
        Object.assign(rec, { state: 'running', withLead: false });
        this._tellHelper(rec, 'start');
      }
      this._tellHelper(rec, 'turn');
    } else if ((method === 'item/started' || method === 'item/completed') && params.item) {
      if (method === 'item/completed' && params.item.type === 'agentMessage' && typeof params.item.text === 'string') rec.report = params.item.text;
      const before = JSON.stringify([rec.step, rec.file]);
      rec.step = helperStep(params.item);
      const paths = params.item.type === 'fileChange' && Array.isArray(params.item.changes) ? params.item.changes : [];
      if (method === 'item/completed' && paths.length) rec.file = paths[paths.length - 1].path;
      if (method === 'item/completed') this._noteFiles(rec.files, changedPaths(params.item));
      if (JSON.stringify([rec.step, rec.file]) !== before) this._tellHelper(rec, 'update');
    } else if (method === 'thread/tokenUsage/updated') {
      const total = params.tokenUsage && params.tokenUsage.total && params.tokenUsage.total.totalTokens;
      if (isTokenCount(total)) rec.tokens = total;
    } else if (method === 'turn/completed' && rec.state === 'running') {
      rec.state = endState((params.turn || {}).status);
      rec.error = said || rec.error;
      rec.durationMs = (params.turn || {}).durationMs;
      this._tellHelper(rec, 'end');
    }
    return true;
  }

  // Each path takes the next place in the order when it is first written.
  _noteFiles(files, paths) {
    for (const p of paths) if (!files.has(p)) files.set(p, ++this._fileWrites);
  }

  _tellHelper(rec, kind) {
    try { rec.notify(kind, rec); } catch (e) { this._log(`codex app-server: helper ${kind} handling failed: ${e.message}`); }
  }

  // A lead's turn has ended, however it did: each of its helpers still running
  // is interrupted and ends with it (rec.withLead), whether or not it ever
  // reports an end, so none is left counted. One the cap stopped has its own
  // interrupt.
  _endTurnHelpers(state) {
    if (!state.helpers) return;
    for (const rec of this._helperThreads.values()) {
      if (rec.leadThreadId !== state.threadId) continue;
      rec.stopped = false; // the lead's next turn may give it more work
      if (rec.state !== 'running') continue;
      Object.assign(rec, { state: 'killed', withLead: true });
      if (!rec.capped) this.interruptTurn(rec.threadId, rec.turnId).catch(() => {});
      this._tellHelper(rec, 'end');
    }
  }

  // The process has gone: every running helper failed with it, and so with its
  // lead.
  _endHelperThreads() {
    for (const [, rec] of this._helperThreads) {
      if (rec.state !== 'running') continue;
      Object.assign(rec, { state: 'failed', withLead: true });
      this._tellHelper(rec, 'end');
    }
    this._helperThreads.clear();
    this._threadInfo.clear();
  }

  // The helper an approval request came from, when it may ask: recorded,
  // running, not stopped, and its lead's thread has a turn running that
  // records helpers. Anything else is declined at once.
  _askingHelper(threadId) {
    const rec = this._helperThreads.get(threadId);
    if (!rec || rec.state !== 'running' || rec.capped || rec.stopped) return null;
    const lead = this._activeTurns.get(rec.leadThreadId);
    return lead && !lead.finished && lead.helpers ? rec : null;
  }

  // A line for a helper to read in the turn that asked, as steerTurn does for
  // a lead. Once the helper has ended there is no turn to read it.
  _steerHelper(rec, turnId, text) {
    const expectedTurnId = turnId || rec.turnId;
    if (rec.state !== 'running' || !expectedTurnId) {
      return Promise.reject(new Error(`no helper turn to steer on thread ${rec.threadId}`));
    }
    return this.request('turn/steer', { threadId: rec.threadId, expectedTurnId, input: [{ type: 'text', text: String(text) }] });
  }
}

// THE ANSWER TO item/permissions/requestApproval, the agent asking to widen
// its own permission profile: always a refusal. The live schema (codex-cli
// 0.156.1, PermissionsRequestApprovalResponse) has no decision field; the
// answer IS the profile granted, so a refusal is an empty grant for this turn.
// Measured: under approvalPolicy on-request, which is how Rundock starts
// threads, Codex does not send this request at all (it asks for a command
// approval instead), and the granular policy that would enable it requires the
// experimental API, which Rundock never opts into. So nothing here grants.
function permissionsRefusal() {
  return { permissions: {}, scope: 'turn' };
}

// The extra items a turn's input may carry: a local image by absolute path,
// or more text, each with no other key. Anything else throws before the turn
// is registered or anything is written, so the thread stays free.
function checkExtraItems(extraItems) {
  if (!Array.isArray(extraItems)) throw new TypeError('extraItems must be an array');
  for (const item of extraItems) {
    const plain = !!item && typeof item === 'object' && Object.getPrototypeOf(item) === Object.prototype;
    const keys = plain ? Reflect.ownKeys(item).map(String).sort().join(',') : '';
    const image = keys === 'path,type' && item.type === 'localImage' && typeof item.path === 'string' && path.isAbsolute(item.path);
    const text = keys === 'text,type' && item.type === 'text' && typeof item.text === 'string';
    if (!image && !text) throw new TypeError('each extra item must be { type: \'localImage\', path } with an absolute path, or { type: \'text\', text }');
  }
}

function createCodexAppServer(opts = {}) {
  return new CodexAppServer(opts);
}

// What a helper is doing, from its latest item: the command it runs, the
// first file it changes, the tool it calls or what it searches for.
function helperStep(item) {
  const first = Array.isArray(item.changes) && item.changes[0] ? item.changes[0].path : null;
  const detail = item.type === 'commandExecution' ? (Array.isArray(item.command) ? item.command.join(' ') : item.command)
    : item.type === 'fileChange' ? first
      : item.type === 'mcpToolCall' ? (item.server && item.tool ? `${item.server}/${item.tool}` : null)
        : item.type === 'webSearch' ? item.query : null;
  return typeof detail === 'string' && detail ? { type: item.type, detail } : null;
}

// Every path a file change names; none for any other item.
function changedPaths(item) {
  const changes = item.type === 'fileChange' && Array.isArray(item.changes) ? item.changes : [];
  return changes.map((c) => c && c.path).filter((p) => typeof p === 'string' && p);
}

// A helper's final state from its turn's end: interrupted reads as stopped.
function endState(status) {
  return status === 'completed' ? 'completed' : status === 'interrupted' ? 'killed' : 'failed';
}

function lastPart(agentPath) {
  return typeof agentPath === 'string' ? agentPath.split('/').filter(Boolean).pop() || null : null;
}

module.exports = { createCodexAppServer, normalizeErrorKind, parseUserAgentVersion, permissionsRefusal, normalizeUsage, clock };
