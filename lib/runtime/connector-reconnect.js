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
// What is started here is no agent: it is given the app's own environment, as
// the reconnect card's check is (lib/runtime/claude-console.js), and it never
// outlives its workspace or the server (endAll).
const childProcess = require('child_process');
const { getWorkspace } = require('../config.js');
const { CLAUDE_CODE, launchPlan } = require('./npm-launcher.js');
const { resolveClaudeBin, registerChildPid, unregisterChildPid } = require('./claude.js');

// A conversation in its workspace -> each connector given as signed out there,
// and whether it may be signed in to now.
/** @type {Map<string, Map<string, boolean>>} */
const lapsed = new Map();
/** @type {Map<string, Promise<{ok: boolean}>>} */
const signIns = new Map(); // a connector in a workspace -> its running sign-in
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
    const env = { ...process.env, ...launch.env };
    delete env.NODE_V8_COVERAGE; // one cut short leaves the test runner a broken report
    const proc = module.exports.spawn(launch.program, [...launch.args, ...args], { cwd: getWorkspace(), env, windowsHide: true, ...options });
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
 * @param {string} conversation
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

/** End everything going on here: the workspace is being left, or the server stopped. */
function endAll() {
  for (const end of [...running]) end();
}

module.exports = {
  noteListed, signIn, endAll,
  spawn: childProcess.spawn,
  platform: process.platform,
  SIGN_IN_ANSWER_MS: 10000,
  SIGN_IN_LIMIT_MS: 5 * 60 * 1000,
};
