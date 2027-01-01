'use strict';
// A STAND-IN FOR spawnClaude WHOSE CHILDREN ANSWER AS CLAUDE CODE DOES.
//
// The scheduler starts a routine with its prompt held, and hands it over once
// the process has said which agents it loaded and that no connector is
// loading. A bare EventEmitter says neither, so the routine would be started a
// second time. Wrap a fake spawn in this, and each child started that way is
// given a stdin and a stdout when it has none, and answers both questions.
//
// With `loads: false` Claude Code did not load the agent: the process started
// with the prompt held ends at once without answering, and is not passed to
// `spawn`. So `spawn` sees what follows it: the routine with its prompt on the
// command line, and the plain session after a refusal.
const { EventEmitter } = require('node:events');

const isHeld = (args) => args.includes('--input-format');

function answering(spawn, { loads = true } = {}) {
  return (args, options, ...rest) => {
    const held = isHeld(args);
    const refused = held && !loads && args.includes('--agent');
    const child = refused ? new EventEmitter() : spawn(args, options, ...rest);
    if (!held) return child;
    child.read = [];
    if (!child.stdout) child.stdout = new EventEmitter();
    if (!child.stdout.resume) child.stdout.resume = () => { child.stdoutRead = true; };
    if (!child.stdin) child.stdin = { write(chunk, cb) { if (cb) cb(); return true; }, end() { child.stdinEnded = true; }, destroy() {} };
    const write = child.stdin.write;
    child.stdin.write = function (chunk, ...more) {
      const line = JSON.parse(String(chunk));
      child.read.push(line);
      if (line.type !== 'control_request') return write.call(this, chunk, ...more);
      const agents = line.request.subtype === 'initialize';
      if (agents && refused) { child.emit('close', 1); return true; }
      const response = agents ? { agents: [{ name: args[args.indexOf('--agent') + 1] }] } : { mcpServers: [] };
      child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: line.request_id, response } }) + '\n'));
      return true;
    };
    return child;
  };
}

module.exports = { answering, isHeld };
