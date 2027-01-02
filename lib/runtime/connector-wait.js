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
// AN ANSWER THAT COMES TOO LATE TO BE WAITED FOR IS STILL READ, here and when
// asked again below, for as long as the process runs: it says what is so now,
// and what may be signed in to goes by it. It moves no message.
//
// The latest list a process gave is kept for as long as the process is, and
// `connectorStatuses` asks it again, for the card that names a connector an
// agent couldn't use (lib/agents/connector-cards.js).
//
// THE ANSWER HOLDS EACH CONNECTOR'S SETTINGS, which can hold secrets. Each
// connector's name and status are all that is kept or passed on of it, and
// nothing of it is logged.
const { randomUUID } = require('crypto');

const USER_MESSAGE = /^\s*\{\s*"type"\s*:\s*"user"/;
const GONE = ['exit', 'close', 'error'];
const waits = new WeakMap(); // a process -> its wait, until that is over
/** @type {WeakMap<object, {name: string, status: string}[]>} */
const latest = new WeakMap(); // a process -> the connectors it last listed
const hears = new WeakMap(); // a process -> what is given each list it gives

const after = (ms, act) => { const t = setTimeout(act, ms); if (t.unref) t.unref(); return t; };

const STATUS = { subtype: 'mcp_status' };

/** Send `proc` a control request, its connectors' statuses unless another is given, whose answer carries `id`. */
function ask(proc, id, request = STATUS) {
  try { proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request }) + '\n'); } catch (e) { /* as no answer */ }
}

// The answer `line` gives to the request `id`, and null when it is something else.
function answerIn(line, id) {
  let said = null;
  try { said = JSON.parse(line).response; } catch (e) { return null; }
  return said && said.request_id === id ? said : null;
}

// The connectors an answer lists, which become the latest, and null when it
// gives no list.
function listIn(proc, said) {
  const list = said.subtype === 'success' && said.response ? said.response.mcpServers : null;
  if (!Array.isArray(list)) return null;
  const listed = list.filter((c) => c && typeof c.name === 'string' && typeof c.status === 'string').map(({ name, status }) => ({ name, status }));
  latest.set(proc, listed);
  if (hears.has(proc)) hears.get(proc)(listed);
  return listed;
}

/**
 * Hold what is written to `proc` until its connectors have loaded.
 * `onWaiting(waiting)` hears when a message starts and stops being held for
 * one that is loading. `onListed(listed)` hears each list the process gives,
 * for as long as it runs: every connector's name and status.
 * @param {any} proc
 * @param {(waiting: boolean) => void} [onWaiting]
 * @param {(listed: {name: string, status: string}[]) => void} [onListed]
 */
function waitForConnectors(proc, onWaiting = () => {}, onListed) {
  // With no answer to read there is nothing to wait for.
  if (!proc.stdin || typeof proc.stdin.write !== 'function' || !proc.stdout || typeof proc.stdout.on !== 'function') return;
  const write = proc.stdin.write;
  /** @type {any[][]} */
  const held = [];
  let over = false;
  let loading = false;
  let answered = false;
  let owed = false; // an answer is still to come
  let asked = '';
  let tail = '';
  /** @type {any} */
  let limit = null;
  /** @type {any} */
  let again = null;

  const wait = { waiting: false, end };
  const tell = () => {
    const now = !over && loading && held.length > 0;
    if (now === wait.waiting) return;
    wait.waiting = now;
    try { onWaiting(now); } catch (e) { /* never stops a message */ }
  };
  // Over once: what is held is written, or dropped when the process is ending,
  // which is listened to no more.
  function end(send) {
    if (!send) owed = false;
    if (over) return;
    over = true;
    clearTimeout(limit);
    clearTimeout(again);
    const messages = held.splice(0);
    if (send) for (const args of messages) write.apply(proc.stdin, args);
    tell();
  }
  const askNow = () => { asked = randomUUID(); owed = true; ask(proc, asked); };
  const read = (line) => {
    const said = answerIn(line, asked);
    if (!said) return;
    owed = false;
    const listed = listIn(proc, said) || [];
    if (over) return;
    loading = listed.some((c) => c.status === 'pending');
    if (!loading) { end(true); return; }
    if (!answered) {
      answered = true;
      clearTimeout(limit);
      limit = after(module.exports.LOADING_LIMIT_MS, () => end(true));
    }
    tell();
    again = after(module.exports.ASK_AGAIN_MS, askNow);
  };

  waits.set(proc, wait);
  if (onListed) hears.set(proc, onListed);
  proc.stdin.write = function (chunk, ...rest) {
    if (over || !USER_MESSAGE.test(String(chunk))) return write.call(this, chunk, ...rest);
    held.push([chunk, ...rest]);
    tell();
    return true;
  };
  proc.stdout.on('data', (d) => {
    if (over && !owed) return;
    const lines = (tail + d).split('\n');
    tail = lines.pop() || '';
    for (const line of lines) if (owed && line.includes(asked)) read(line);
  });
  for (const gone of GONE) proc.on(gone, () => end(false));
  limit = after(module.exports.ANSWER_LIMIT_MS, () => end(true));
  askNow();
}

/**
 * Send `proc` a control request. `onAnswer` is given its answer, once, or null
 * when it has ended or ends first.
 * @param {any} proc
 * @param {object} request
 * @param {(said: any) => void} onAnswer
 */
function control(proc, request, onAnswer) {
  if (!proc.stdin || !proc.stdout || proc.exitCode != null || proc.signalCode != null) { onAnswer(null); return; }
  const id = randomUUID();
  let tail = '';
  const stop = () => {
    proc.stdout.removeListener('data', read);
    for (const gone of GONE) proc.removeListener(gone, ended);
  };
  const ended = () => { stop(); onAnswer(null); };
  const read = (d) => {
    const lines = (tail + d).split('\n');
    tail = lines.pop() || '';
    for (const line of lines) {
      const said = line.includes(id) ? answerIn(line, id) : null;
      if (said) { stop(); onAnswer(said); return; }
    }
  };
  proc.stdout.on('data', read);
  for (const gone of GONE) proc.on(gone, ended);
  ask(proc, id, request);
}

/**
 * Ask `proc` for its connectors again. `onListed` is given each one's name and
 * status, once: from its answer, or as it last listed them when it gives no
 * list, ends first or takes longer than the limit. Null, when it never has.
 * @param {any} proc
 * @param {(listed: {name: string, status: string}[] | null) => void} onListed
 */
function connectorStatuses(proc, onListed) {
  let given = false;
  const finish = () => {
    if (given) return;
    given = true;
    clearTimeout(limit);
    onListed(latest.get(proc) || null);
  };
  const limit = after(module.exports.STATUS_LIMIT_MS, finish);
  control(proc, STATUS, (said) => { if (said) listIn(proc, said); finish(); });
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
  waitForConnectors, connectorStatuses, control, listIn, STATUS, dropHeld, isWaiting,
  ASK_AGAIN_MS: 500,
  // From the first answer, and from the start when there is none.
  LOADING_LIMIT_MS: 8000,
  ANSWER_LIMIT_MS: 20000,
  // From asking again.
  STATUS_LIMIT_MS: 20000,
};
