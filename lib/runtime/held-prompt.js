'use strict';
// A ROUTINE'S PROMPT IS HELD UNTIL ITS AGENT AND ITS CONNECTORS HAVE LOADED.
//
// Given on the command line, a prompt is worked on at once, before the
// connectors have loaded. So a routine's process is started with none and is
// handed it on stdin, through the wait a conversation's first message has
// (lib/runtime/connector-wait.js), and stdin is ended once it is written,
// which is what lets a --print run finish.
//
// A prompt on stdin has one hazard of its own. Started with --agent naming a
// file it could not load, Claude Code refuses a prompt on the command line,
// but takes one on stdin and runs it as a plain session, without the file's
// instructions or its tools: line, and says nothing. Its answer to an
// `initialize` control request lists the agents it did load. So the prompt is
// written only once that answer names the agent, and never on a guess.
//
// THE ANSWER ALSO HOLDS THE ACCOUNT'S DETAILS. Nothing here keeps, logs or
// passes on any of it but whether the agent is listed. The answer about the
// connectors is as private, and each one's name and status are all that is
// kept of it, in `connectors`.
const { randomUUID } = require('crypto');
const { StringDecoder } = require('string_decoder');
const connectorWait = require('./connector-wait.js');

/**
 * Hand `proc` its prompt once it may have it. `agent` is the name it was
 * started as, or null. `onUnlisted` hears once, while the process is still
 * running, that Claude Code did not say it loaded that agent: the prompt is
 * not written then, and the caller ends the process.
 *
 * Returns `listed`, whether the agent is known to have loaded (true when there
 * is none to load); `held`, whether the prompt is still waiting to be written;
 * `drop`, after which it never is; and `connectors`, the last list the process
 * gave, or null.
 * @param {any} proc
 * @param {{ prompt: string, agent: string | null, onUnlisted: () => void }} how
 */
function holdPrompt(proc, { prompt, agent, onUnlisted }) {
  /** @type {{ listed: boolean, held: boolean, drop: () => void, connectors: {name: string, status: string}[] | null }} */
  const state = { listed: !agent, held: false, drop: () => {}, connectors: null };
  // A process that could not be started may have neither: its error follows.
  if (!proc.stdin || !proc.stdout) return state;
  state.held = true;
  // READ TO THE END, for as long as the process runs: an unread pipe fills and
  // the process never ends. What is read is discarded.
  proc.stdout.resume();

  let asking = false;
  /** @type {any} */
  let limit = null;
  const settled = () => { asking = false; clearTimeout(limit); };
  state.drop = () => { settled(); connectorWait.dropHeld(proc); };
  for (const gone of ['exit', 'close', 'error']) proc.on(gone, settled);

  connectorWait.waitForConnectors(proc, undefined, (listed) => { state.connectors = listed; });
  // One line whoever reads it: some readers end a line at U+2028 and U+2029,
  // which JSON leaves as they are, and would lose the prompt.
  const message = JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } })
    .replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
  const write = () => proc.stdin.write(message + '\n', (err) => {
    // Called once it has really been written, however long it was held.
    if (!err) state.held = false;
    proc.stdin.end();
  });
  if (!agent) { write(); return state; }

  const id = randomUUID();
  const decoder = new StringDecoder('utf8');
  let tail = '';
  const answer = (listed) => {
    settled();
    state.listed = listed;
    if (listed) write();
    else onUnlisted();
  };
  proc.stdout.on('data', (d) => {
    if (!asking) return;
    const lines = (tail + decoder.write(d)).split('\n');
    tail = lines.pop() || '';
    for (const line of lines) {
      if (!asking || !line.includes(id)) continue;
      let said = null;
      try { said = JSON.parse(line).response; } catch (e) { continue; }
      if (!said || said.request_id !== id) continue;
      const agents = said.subtype === 'success' && said.response ? said.response.agents : null;
      answer(Array.isArray(agents) && agents.some((a) => a && a.name === agent));
    }
  });
  asking = true;
  limit = setTimeout(() => answer(false), connectorWait.ANSWER_LIMIT_MS);
  if (limit.unref) limit.unref();
  try { proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'initialize' } }) + '\n'); } catch (e) { /* the limit answers */ }
  return state;
}

module.exports = { holdPrompt };
