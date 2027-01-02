'use strict';
// A CONNECTOR WHOSE SIGN-IN HAS LAPSED IS SIGNED IN TO FROM ITS CARD.
//
// The card's button asks the server for a sign-in, and Claude Code does it:
// `claude mcp login <name>` opens the browser at that connector's own page.
// Rundock never sees what the person signs in with.
//
// ONLY FOR A NAME CLAUDE CODE GAVE. An agent can write any name in a reply, so
// what may be signed in to is decided from Claude Code's own answers: a name
// it gave as `needs-auth` in that conversation, until it gives it as
// `connected`. The name goes to the command as one argument, never through a
// shell, and one that starts with a dash would be read as an option, so it
// never goes at all. What the command prints is discarded as it is printed.
//
// WHETHER IT WORKED IS ASKED, never taken from the command, which exits the
// same whether or not the person signed in. Claude Code is told to reconnect
// the connector and then asked its status, and only that status is the answer.
// The conversation's own process is asked, because the next message goes to
// it. Where that has gone, a new one is asked that is sent no message, so it
// costs no turn and is nobody's conversation, and it is ended straight after.
//
// THE NOTICE OF A FAILING ROUTINE reconnects one the same way, its run's id in
// the conversation's place. What Claude Code gave is forgotten when Rundock
// restarts and the notice is not, and the run's record proves nothing: an agent
// can write one. So where nothing is remembered a new process is asked first,
// and only its answer may start the sign-in (signInForRun).
//
// What is started here is no agent: it is given the app's own environment, as
// the reconnect card's check is (lib/runtime/claude-console.js), and it never
// outlives its workspace or the server (endAll).
const childProcess = require('child_process');
const { getWorkspace } = require('../config.js');
const { CLAUDE_CODE, launchPlan } = require('./npm-launcher.js');
const { resolveClaudeBin, getBareArgs, killProcessTree, registerChildPid, unregisterChildPid } = require('./claude.js');
const { guardChildStdin } = require('./child-stdin.js');
const connectorWait = require('./connector-wait.js');

// A conversation in its workspace -> each connector given as signed out there,
// and whether it may be signed in to now.
/** @type {Map<string, Map<string, boolean>>} */
const lapsed = new Map();
/** @type {Map<string, Promise<{ok: boolean}>>} */
const signIns = new Map(); // a connector in a workspace -> its running sign-in
/** @type {Map<string, Promise<{result: string}>>} */
const asking = new Map(); // what is being asked about a connector in a conversation, or a run
const running = new Set(); // what ends each thing going on here

const keyOf = (...parts) => JSON.stringify(parts);
const after = (ms, act) => { const t = setTimeout(act, ms); if (t.unref) t.unref(); return t; };

/**
 * Claude Code listed a conversation's connectors, or a run's.
 * @param {string} workspace
 * @param {string} conversation or a run
 * @param {{name: string, status: string}[]} listed
 */
function noteListed(workspace, conversation, listed) {
  const key = keyOf(workspace, conversation);
  const names = lapsed.get(key) || new Map();
  for (const { name, status } of listed) {
    if (status === 'needs-auth') names.set(name, true);
    else if (status === 'connected' && names.has(name)) names.set(name, false);
  }
  if (names.size) lapsed.set(key, names);
}

// Start Claude Code in the workspace. On Windows an npm launcher is never
// started: what it would start is, with Node (lib/runtime/npm-launcher.js).
// Null when it cannot be; one that fails as it starts says so in an `error`.
function start(args, options) {
  try {
    const launch = launchPlan(resolveClaudeBin(), CLAUDE_CODE, { platform: module.exports.platform, execPath: process.execPath });
    if (launch.refusal) return null;
    // No coverage: one cut short leaves the test runner a broken report. Emptied,
    // since Node puts a deleted key back.
    const env = { ...process.env, ...launch.env, NODE_V8_COVERAGE: '' };
    const proc = module.exports.spawn(launch.program, [...launch.args, ...args], { cwd: getWorkspace(), env, windowsHide: true, ...options });
    guardChildStdin(proc, 'claude (signing in to a connector, or checking one)');
    if (proc.pid) {
      const file = registerChildPid(proc.pid, launch.args.length ? launch.args[0] : launch.program);
      proc.on('close', () => unregisterChildPid(proc.pid, file));
    }
    return proc;
  } catch (e) { return null; }
}

/**
 * Open Claude Code's sign-in to a connector. `ok` is that it opened: the
 * command exits with 0 as soon as the browser has been asked to, or is still
 * running after a while, as one that waits for the person is. While it runs, a
 * second ask gets the first one's answer.
 * @param {string} conversation or a run
 * @param {string} name as Claude Code lists it
 * @returns {Promise<{ok: boolean}>}
 */
function signIn(conversation, name) {
  const workspace = getWorkspace();
  const names = lapsed.get(keyOf(workspace, conversation));
  if (!names || names.get(name) !== true || name.startsWith('-')) return Promise.resolve({ ok: false });
  const key = keyOf(workspace, name);
  const going = signIns.get(key);
  if (going) return going;
  const proc = start(['mcp', 'login', name], { stdio: 'ignore' });
  if (!proc) return Promise.resolve({ ok: false });
  const answer = new Promise((resolve) => {
    // Itself alone, never its tree: a browser it started is the person's.
    const end = () => { try { proc.kill('SIGKILL'); } catch (e) { /* already gone */ } };
    const opened = after(module.exports.SIGN_IN_ANSWER_MS, () => resolve({ ok: true }));
    const limit = after(module.exports.SIGN_IN_LIMIT_MS, end);
    const over = (code) => {
      clearTimeout(opened);
      clearTimeout(limit);
      running.delete(end);
      signIns.delete(key);
      resolve({ ok: code === 0 });
    };
    running.add(end);
    proc.once('exit', over);
    proc.once('error', () => over(null));
  });
  signIns.set(key, answer);
  return answer;
}

/**
 * Sign in to a connector a failed run named. At once where Claude Code gave it
 * as signed out in that run and has not since given it as connected. Otherwise
 * a new process is asked first, and `connected` is that it needs no sign-in.
 * @param {string} run
 * @param {string} name as Claude Code lists it
 * @returns {Promise<{ok: boolean, connected?: boolean}>}
 */
async function signInForRun(run, name) {
  if (typeof run !== 'string' || typeof name !== 'string' || !name || name.startsWith('-')) return { ok: false };
  const names = lapsed.get(keyOf(getWorkspace(), run));
  if (names && names.get(name) === true) return signIn(run, name);
  const { result } = await askClaude('list', run, name, async ({ fresh, status }) => {
    const own = fresh();
    return own && status(own, true);
  });
  if (result === 'connected') return { ok: false, connected: true };
  return result === 'needs-auth' ? signIn(run, name) : { ok: false };
}

/**
 * Whether Claude Code can use a connector again: `connected`, `not-yet`, or
 * `unknown` when it couldn't be asked or gave no final status in time. Asks
 * `proc`, the conversation's process, or a new one when that has gone.
 * @param {string} conversation or a run
 * @param {string} name as Claude Code lists it
 * @param {any} proc
 * @returns {Promise<{result: string}>}
 */
function check(conversation, name, proc) {
  const names = lapsed.get(keyOf(getWorkspace(), conversation));
  if (!names || !names.has(name)) return Promise.resolve({ result: 'unknown' });
  return askClaude('check', conversation, name, async ({ fresh, send, status }) => {
    const reconnected = async (to) => (await send(to, { subtype: 'mcp_reconnect', serverName: name }) ? status(to) : 'gone');
    let now = proc ? await reconnected(proc) : 'gone';
    if (now === 'gone') {
      const own = fresh();
      if (!own) return null;
      // It can reconnect a connector only once it has loaded it.
      await status(own, true);
      now = await reconnected(own);
    }
    return now === 'connected' || now === null || now === 'gone' ? now : 'not-yet';
  });
}

/**
 * Ask Claude Code about a connector, for as long as the limit. `how` is given
 * what asks, and its answer is the result: `unknown` when it has none. A second
 * ask of the same thing gets the first one's answer.
 * @param {string} what
 * @param {string} conversation or a run
 * @param {string} name as Claude Code lists it
 * @param {(asks: {fresh: () => any, send: (to: any, request: object) => Promise<any>, status: (to: any, ifListed?: boolean) => Promise<string | null>}) => Promise<string | null>} how
 * @returns {Promise<{result: string}>}
 */
function askClaude(what, conversation, name, how) {
  const workspace = getWorkspace();
  const key = keyOf(what, workspace, conversation, name);
  const going = asking.get(key);
  if (going) return going;
  let over = false;
  let own = null;
  let stop = () => {};
  const answer = new Promise((resolve) => {
    const end = (result) => {
      if (over) return;
      over = true;
      clearTimeout(limit);
      stop();
      if (own) killProcessTree(own, 'SIGKILL');
      running.delete(unknown);
      asking.delete(key);
      resolve({ result });
    };
    const unknown = () => end('unknown');
    const limit = after(module.exports.CHECK_LIMIT_MS, unknown);
    running.add(unknown);

    // A new process, sent no message and ended with the answer.
    const fresh = () => {
      if (over) return null;
      own = start([...getBareArgs(), '--print', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose'],
        { stdio: ['pipe', 'pipe', 'ignore'], detached: process.platform !== 'win32' });
      if (own) own.on('error', unknown);
      return own;
    };
    const send = (to, request) => new Promise((said) => { stop = connectorWait.control(to, request, said); });
    // Its final status: null when the answer is an error, and `gone` with no
    // answer because the process has ended. One that is not listed has no
    // status yet, unless `ifListed`.
    const status = async (to, ifListed) => {
      while (!over) {
        const said = await send(to, connectorWait.STATUS);
        if (!said) return 'gone';
        const listed = connectorWait.listIn(to, said);
        if (!listed) return null;
        noteListed(workspace, conversation, listed);
        const it = listed.find((c) => c.name === name);
        if (it ? it.status !== 'pending' : ifListed) return it ? it.status : null;
        await new Promise((next) => { after(connectorWait.ASK_AGAIN_MS, next); });
      }
      return null;
    };
    // After the line that keeps it, so that one over at once is let go.
    setImmediate(() => { how({ fresh, send, status }).then((now) => end(now === null || now === 'gone' ? 'unknown' : now)).catch(unknown); });
  });
  asking.set(key, answer);
  return answer;
}

/** End everything going on here: the workspace is being left, or the server stopped. */
function endAll() {
  for (const end of [...running]) end();
}

module.exports = {
  noteListed, signIn, signInForRun, check, endAll,
  spawn: childProcess.spawn,
  platform: process.platform,
  SIGN_IN_ANSWER_MS: 10000,
  SIGN_IN_LIMIT_MS: 5 * 60 * 1000,
  // From the press, a new process's start included.
  CHECK_LIMIT_MS: 30000,
};
