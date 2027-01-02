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
// Another may become the conversation's meanwhile, so that is looked for again
// before the answer is `connected`, and reconnected and asked in its turn.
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
// A connector in a workspace -> its latest sign-in: whether it is running, what
// is answered of its start, and what is answered of its end.
/** @type {Map<string, {running: boolean, opened: Promise<{ok: boolean, going?: boolean}>, ended: Promise<{ok: boolean}>}>} */
const signIns = new Map();
/** @type {Map<string, Promise<{result: string}>>} */
const checks = new Map(); // a connector in a conversation -> its running check
const running = new Set(); // what ends each thing going on here

const keyOf = (...parts) => JSON.stringify(parts);
const after = (ms, act) => { const t = setTimeout(act, ms); if (t.unref) t.unref(); return t; };

/**
 * Claude Code listed a conversation's connectors.
 * @param {string} workspace
 * @param {string} conversation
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
 * running after a while, as one that waits for the person is. That one is
 * `going`, and may yet fail: signInEnded says so. While it runs, a second ask
 * gets the first one's answer. One that Rundock ends did not fail.
 * @param {string} conversation
 * @param {string} name as Claude Code lists it
 * @returns {Promise<{ok: boolean, going?: boolean}>}
 */
function signIn(conversation, name) {
  const workspace = getWorkspace();
  const names = lapsed.get(keyOf(workspace, conversation));
  if (!names || names.get(name) !== true || name.startsWith('-')) return Promise.resolve({ ok: false });
  const key = keyOf(workspace, name);
  const had = signIns.get(key);
  if (had && had.running) return had.opened;
  const proc = start(['mcp', 'login', name], { stdio: 'ignore' });
  if (!proc) return Promise.resolve({ ok: false });
  let ours = false; // ended by Rundock
  /** @type {any} */
  let wait = null;
  const ended = new Promise((resolve) => {
    // Itself alone, never its tree: a browser it started is the person's.
    const end = () => { ours = true; try { proc.kill('SIGKILL'); } catch (e) { /* already gone */ } };
    const limit = after(module.exports.SIGN_IN_LIMIT_MS, end);
    const over = (code) => {
      clearTimeout(wait);
      clearTimeout(limit);
      running.delete(end);
      it.running = false;
      resolve({ ok: code === 0 || (ours && code === null) });
    };
    running.add(end);
    proc.once('exit', over);
    proc.once('error', () => over(null));
  });
  const opened = new Promise((resolve) => {
    ended.then(resolve);
    wait = after(module.exports.SIGN_IN_ANSWER_MS, () => resolve({ ok: true, going: true }));
  });
  const it = { running: true, opened, ended };
  signIns.set(key, it);
  return opened;
}

/**
 * How the latest sign-in to a connector here ended, once it has: `ok` is false
 * when it failed. One that is not known of did not.
 * @param {string} name as Claude Code lists it
 * @returns {Promise<{ok: boolean}>}
 */
function signInEnded(name) {
  const it = signIns.get(keyOf(getWorkspace(), name));
  return it ? it.ended : Promise.resolve({ ok: true });
}

/**
 * Whether Claude Code can use a connector again: `connected`, `not-yet`, or
 * `unknown` when it couldn't be asked or gave no final status in time. Asks
 * the conversation's process, or a new one when it has none.
 * @param {string} conversation
 * @param {string} name as Claude Code lists it
 * @param {() => any} current the conversation's live process now, if any
 * @returns {Promise<{result: string}>}
 */
function check(conversation, name, current) {
  const workspace = getWorkspace();
  const names = lapsed.get(keyOf(workspace, conversation));
  if (!names || !names.has(name)) return Promise.resolve({ result: 'unknown' });
  const key = keyOf(workspace, conversation, name);
  const going = checks.get(key);
  if (going) return going;
  let over = false;
  let own = null;
  const answer = new Promise((resolve) => {
    const end = (result) => {
      if (over) return;
      over = true;
      clearTimeout(limit);
      if (own) killProcessTree(own, 'SIGKILL');
      running.delete(unknown);
      checks.delete(key);
      resolve({ result });
    };
    const unknown = () => end('unknown');
    const limit = after(module.exports.CHECK_LIMIT_MS, unknown);
    running.add(unknown);

    // Still listened for once the check is over, so a late status is recorded.
    const send = (to, request) => new Promise((said) => { connectorWait.control(to, request, said); });
    // Its final status: null when the answer is an error, and `gone` with no
    // answer because the process has ended. One that is not listed has no
    // status yet. `loading` is whether it had to be asked for again.
    let loading = false;
    const status = async (to) => {
      loading = false;
      while (!over) {
        const said = await send(to, connectorWait.STATUS);
        if (!said) return 'gone';
        const listed = connectorWait.listIn(to, said);
        if (!listed) return null;
        noteListed(workspace, conversation, listed);
        const it = listed.find((c) => c.name === name);
        if (it && it.status !== 'pending') return it.status;
        loading = true;
        await new Promise((next) => { after(connectorWait.ASK_AGAIN_MS, next); });
      }
      return null;
    };
    // The conversation's is asked to reconnect it at once, since it may stay
    // `pending` until then. One that has just started can reconnect it only once
    // it has loaded it: the one started here is asked then, and the
    // conversation's is asked once more, when it could not and was still loading.
    const reconnected = async (to) => {
      if (to === own) await status(to);
      for (let again = to !== own; ; again = false) {
        const said = !over && await send(to, { subtype: 'mcp_reconnect', serverName: name });
        if (!said) return 'gone';
        const now = await status(to);
        if (!again || !loading || said.subtype === 'success' || !now || now === 'gone' || now === 'connected') return now;
      }
    };
    const ask = async () => {
      const asked = new Set();
      let now = 'gone';
      while (!over) {
        let to = current();
        if (!to || asked.has(to)) {
          // None that is still to be asked.
          if (now !== 'gone' || own) break;
          to = own = start([...getBareArgs(), '--print', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose'],
            { stdio: ['pipe', 'pipe', 'ignore'], detached: process.platform !== 'win32' });
          if (!own) return unknown();
          own.on('error', unknown);
        }
        asked.add(to);
        const said = await reconnected(to);
        // One that ended has no say: the next message doesn't go to it.
        if (said !== 'gone') now = said;
        if (now !== 'gone' && now !== 'connected') break;
      }
      return end(now === 'connected' ? now : now === null || now === 'gone' ? 'unknown' : 'not-yet');
    };
    // After the line that keeps it, so that a check over at once is let go.
    setImmediate(() => { ask().catch(unknown); });
  });
  checks.set(key, answer);
  return answer;
}

/** End everything going on here: the workspace is being left, or the server stopped. */
function endAll() {
  for (const end of [...running]) end();
}

module.exports = {
  noteListed, signIn, signInEnded, check, endAll,
  spawn: childProcess.spawn,
  platform: process.platform,
  SIGN_IN_ANSWER_MS: 10000,
  SIGN_IN_LIMIT_MS: 5 * 60 * 1000,
  // From the press, a new process's start included.
  CHECK_LIMIT_MS: 30000,
};
