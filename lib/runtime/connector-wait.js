'use strict';
// A CONVERSATION'S FIRST MESSAGE WAITS BRIEFLY FOR THE AGENT'S CONNECTORS.
//
// Claude Code loads its connectors (MCP servers) in the background as it
// starts, so an agent given its first message at once begins work without them
// and may say that one is unavailable when it is connected. Before any message
// it answers an `mcp_status` control request with each connector's status:
// `pending` while one loads, and anything else is final. So each process of a
// conversation is asked as it starts, and again while one is pending, and what
// the person or another agent sends it is held until none is. A connector that
// hangs, or a Claude Code that never answers, holds it only up to a limit.
//
// Only user messages are held, never a control request. They are written once,
// in order and as they were given, and nothing is held after that. The wait
// wraps the process's stdin last (spawnClaude), so a held message passes the
// other wrappers only as it is written. A routine's prompt is held by the same
// wait, which the scheduler starts through lib/runtime/held-prompt.js.
//
// THE ANSWER HOLDS EACH CONNECTOR'S SETTINGS, which can hold secrets. Nothing
// here keeps, logs or passes on any of it but whether a message is waiting.
const { randomUUID } = require('crypto');

const USER_MESSAGE = /^\s*\{\s*"type"\s*:\s*"user"/;
const waits = new WeakMap(); // a process -> its wait, until that is over

/**
 * Hold what is written to `proc` until its connectors have loaded.
 * `onWaiting(waiting)` hears when a message starts and stops being held for
 * one that is loading.
 * @param {any} proc
 * @param {(waiting: boolean) => void} [onWaiting]
 */
function waitForConnectors(proc, onWaiting = () => {}) {
  // With no answer to read there is nothing to wait for.
  if (!proc.stdin || typeof proc.stdin.write !== 'function' || !proc.stdout || typeof proc.stdout.on !== 'function') return;
  const write = proc.stdin.write;
  /** @type {any[][]} */
  const held = [];
  let over = false;
  let loading = false;
  let answered = false;
  let asked = '';
  let tail = '';
  /** @type {any} */
  let limit = null;
  /** @type {any} */
  let again = null;
  const after = (ms, act) => { const t = setTimeout(act, ms); if (t.unref) t.unref(); return t; };

  const wait = { waiting: false, end };
  const tell = () => {
    const now = !over && loading && held.length > 0;
    if (now === wait.waiting) return;
    wait.waiting = now;
    try { onWaiting(now); } catch (e) { /* never stops a message */ }
  };
  // Over once: what is held is written, or dropped when the process is ending.
  function end(send) {
    if (over) return;
    over = true;
    clearTimeout(limit);
    clearTimeout(again);
    const messages = held.splice(0);
    if (send) for (const args of messages) write.apply(proc.stdin, args);
    tell();
  }
  const ask = () => {
    asked = randomUUID();
    try { proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: asked, request: { subtype: 'mcp_status' } }) + '\n'); } catch (e) { /* the limit lets the message go */ }
  };
  const read = (line) => {
    let said = null;
    try { said = JSON.parse(line).response; } catch (e) { return; }
    if (!said || said.request_id !== asked) return;
    const list = said.subtype === 'success' && said.response ? said.response.mcpServers : null;
    loading = Array.isArray(list) && list.some((c) => c && c.status === 'pending');
    if (!loading) { end(true); return; }
    if (!answered) {
      answered = true;
      clearTimeout(limit);
      limit = after(module.exports.LOADING_LIMIT_MS, () => end(true));
    }
    tell();
    again = after(module.exports.ASK_AGAIN_MS, ask);
  };

  waits.set(proc, wait);
  proc.stdin.write = function (chunk, ...rest) {
    if (over || !USER_MESSAGE.test(String(chunk))) return write.call(this, chunk, ...rest);
    held.push([chunk, ...rest]);
    tell();
    return true;
  };
  proc.stdout.on('data', (d) => {
    if (over) return;
    const lines = (tail + d).split('\n');
    tail = lines.pop() || '';
    for (const line of lines) if (!over && line.includes(asked)) read(line);
  });
  for (const gone of ['exit', 'close', 'error']) proc.on(gone, () => end(false));
  limit = after(module.exports.ANSWER_LIMIT_MS, () => end(true));
  ask();
}

/** `proc` is being ended: what it holds is never written to it. */
function dropHeld(proc) {
  const wait = waits.get(proc);
  if (wait) wait.end(false);
}

/** Whether a message to `proc` is held for a connector that is loading. */
function isWaiting(proc) {
  const wait = waits.get(proc);
  return !!wait && wait.waiting;
}

module.exports = {
  waitForConnectors, dropHeld, isWaiting,
  ASK_AGAIN_MS: 500,
  // From the first answer, and from the start when there is none.
  LOADING_LIMIT_MS: 8000,
  ANSWER_LIMIT_MS: 20000,
};
