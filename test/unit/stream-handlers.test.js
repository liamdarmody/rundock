'use strict';
// Characterization: wireProcessHandlers, the shared stdout/stderr pipeline for
// every Claude Code process. Uses the SHARED stream-json fixtures
// (test/fixtures/stream-json.js) that also drive the stub claude binary.
const { test, describe, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');

const { _internal: srv } = require('../../server.js');
const fx = require('../fixtures/stream-json.js');
const { noteUnstartedWrite } = require('../../lib/runtime/missing-session.js');
const { makeWorkspace, standardTeam, cleanup } = require('../helpers/workspace.js');

after(cleanup);

// Fake child process: lets tests push stdout/stderr chunks synchronously.
function fakeProcess() {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.killed = false;
  proc.kill = () => { proc.killed = true; };
  proc.stdin = { writable: true, write: () => true };
  return proc;
}

function makeEntry(overrides = {}) {
  return {
    process: fakeProcess(), buffer: '', processId: 'proc-1', agentId: 'lead-designer',
    responseText: '', exited: false, resultSent: false,
    pendingAgentTool: null, toolCalls: [], turnStartTime: Date.now(),
    ...overrides,
  };
}

// Capture everything safeSend emits by registering a fake WS client.
let captured;
const fakeClient = { readyState: 1, send: (payload) => captured.push(JSON.parse(payload)) };

beforeEach(() => {
  captured = [];
  srv.connectedClients.clear();
  srv.connectedClients.add(fakeClient);
  srv.disconnectBuffer.length = 0;
  srv.convoTranscripts.clear();
});

function push(entry, events) {
  entry.process.stdout.emit('data', Buffer.from(fx.toLines(events)));
}

describe('stdout JSONL parsing', () => {
  test('parses complete lines, enriches with _agent/_conversationId/_processId', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, [fx.init('sess-1')]);
    assert.strictEqual(captured.length, 1);
    assert.strictEqual(captured[0]._agent, 'lead-designer');
    assert.strictEqual(captured[0]._conversationId, 'convo-1');
    assert.strictEqual(captured[0]._processId, 'proc-1');
  });

  test('init message captures session id onto the entry and the message', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, [fx.init('sess-42')]);
    assert.strictEqual(entry.sessionId, 'sess-42');
    assert.strictEqual(captured[0]._sessionId, 'sess-42');
  });

  test('what was kept for a refused start is kept through the init, and spent by the first result', () => {
    // Messages are kept while a process could still be refused, to hand to a
    // fresh start. An init can come before a refusal, so it is the first
    // result, proof a turn ran and read what it was sent, that ends the
    // keeping: anything still kept after it could be sent a second time.
    const entry = makeEntry();
    entry.unstartedWrites = ['written before the session started'];
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, [fx.init('sess-43')]);
    assert.deepStrictEqual(entry.unstartedWrites, ['written before the session started'], 'the init alone keeps it');
    push(entry, [fx.result({ text: 'answered' })]);
    assert.deepStrictEqual(entry.unstartedWrites, [], 'the result spends it');
    noteUnstartedWrite(entry, 'written after the result');
    assert.deepStrictEqual(entry.unstartedWrites, [], 'and nothing written after it is kept to send again');
  });

  test('a line split across two chunks is buffered and parsed once complete', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    const line = JSON.stringify(fx.init('sess-x')) + '\n';
    entry.process.stdout.emit('data', Buffer.from(line.slice(0, 10)));
    assert.strictEqual(captured.length, 0, 'incomplete line held in buffer');
    entry.process.stdout.emit('data', Buffer.from(line.slice(10)));
    assert.strictEqual(captured.length, 1);
    assert.strictEqual(entry.sessionId, 'sess-x');
  });

  test('non-JSON lines are forwarded as raw messages', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    entry.process.stdout.emit('data', Buffer.from('not json at all\n'));
    assert.strictEqual(captured[0].type, 'raw');
    assert.strictEqual(captured[0].content, 'not json at all');
  });

  test('exited guard: chunks arriving after entry.exited are dropped entirely', () => {
    const entry = makeEntry({ exited: true });
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, [fx.init('sess-1')]);
    assert.strictEqual(captured.length, 0);
  });
});

describe('response text accumulation', () => {
  test('text deltas accumulate into responseText', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, [fx.textDelta('Hello '), fx.textDelta('world')]);
    assert.strictEqual(entry.responseText, 'Hello world');
  });

  test('the transcript writer stores a long multi-stretch turn whole', () => {
    // The other half of the link. The test below pins what the accumulator
    // produces; this pins that the writer stores it unchanged and reads it
    // back the same. Without both, a rebuild test could rest on a fixture
    // nothing in production actually creates.
    //
    // Length is deliberate: longer than the turn in the field report, whose
    // closing stretch alone was 2,389 characters, and with the closing stretch
    // last, since that is the part that went missing.
    srv.setWorkspace(makeWorkspace({ agents: standardTeam() }));
    const opening = 'Let me gather the clutter first.';
    const middle = 'x'.repeat(1200);
    const closing = `${'y'.repeat(1200)} Here is the summary worth keeping.`;
    const whole = opening + middle + closing;
    assert.ok(whole.length > 2400, 'the fixture is longer than the reported case');

    const convoId = 'transcript-roundtrip-1';
    srv.appendTranscript(convoId, 'agent', 'dev', whole);
    const back = srv.loadTranscript(convoId);
    const entry = back[back.length - 1];

    assert.strictEqual(entry.text, whole, 'stored and read back byte for byte');
    assert.ok(entry.text.endsWith('Here is the summary worth keeping.'),
      'the closing stretch survives, which is the part that went missing');
  });

  test('a turn interleaving text and tool calls accumulates every stretch, in order', () => {
    // Pins the SHAPE the transcript writer receives for a long working turn,
    // because a test elsewhere asserts how such a turn is rebuilt for display
    // and had been assuming this shape rather than proving it. If the
    // accumulator ever inserted a separator, or dropped a stretch after a tool
    // call, that test would keep passing against a fixture reality no longer
    // produces. This is the link between the two.
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    //
    // THE SHAPE IS THE CAPTURED ONE NOW. This fixture used bare text deltas
    // with no block start, which the runtime never produces: the captured
    // grammar shows every text stretch arriving as
    // content_block_start(text) -> content_block_delta(text_delta), and a
    // stretch after a tool call arriving in a NEW message with its own block
    // start. Modelled without those, the separator logic could never fire here
    // and this test went on asserting the run-together string as correct. It
    // was the fixture reality no longer produces, which its own comment warns
    // about.
    push(entry, [
      fx.contentBlockStartText(0),
      fx.textDelta('Let me gather the clutter first.', 0),
      fx.contentBlockStop(0),
      ...fx.toolUseFlow('Read', { file_path: 'a.md' }),
      fx.contentBlockStartText(0),
      fx.textDelta('Now checking the settings file.', 0),
      fx.contentBlockStop(0),
      ...fx.toolUseFlow('Edit', { file_path: 'b.md' }),
      fx.contentBlockStartText(0),
      fx.textDelta('Here is the summary worth keeping.', 0),
      fx.contentBlockStop(0),
    ]);
    assert.strictEqual(
      entry.responseText,
      'Let me gather the clutter first.'
      + '\n\nNow checking the settings file.'
      + '\n\nHere is the summary worth keeping.',
      'every stretch survives in order, each keeping the boundary the agent wrote, and tool calls contribute nothing',
    );
  });

  test('a later assistant message does not clobber an earlier block (marker survives)', () => {
    // Post-fix behavior: the assistant message appends (deduped against the
    // delta stream) instead of replacing, so a marker streamed earlier in the
    // turn is retained. Regression companion in regression.test.js.
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, [
      fx.textDelta(`Work done. ${fx.MARKERS.COMPLETE}`),
      fx.assistantMessage(`Work done. ${fx.MARKERS.COMPLETE}`),
      fx.textDelta(' Anything else?'),
      fx.assistantMessage('Anything else?'),
    ]);
    assert.strictEqual(entry.responseText, `Work done. ${fx.MARKERS.COMPLETE} Anything else?`);
    assert.ok(entry.responseText.includes(fx.MARKERS.COMPLETE), 'marker retained');
  });

  test('assistant message does not double-count text already accumulated from deltas', () => {
    // Guards the dedup: a normal turn (deltas then the reconciling assistant
    // message with identical text) leaves responseText equal to the text once.
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, [fx.textDelta('Hello '), fx.textDelta('world'), fx.assistantMessage('Hello world')]);
    assert.strictEqual(entry.responseText, 'Hello world');
  });

  test('a multi-text-block assistant message after deltas does not duplicate text', () => {
    // Repro of the duplication regression: the delta stream concatenates the two
    // blocks ("AB"), then the assistant message carries them as SEPARATE text blocks.
    // The old per-block endsWith check appended A then B onto "AB" -> "ABAB".
    // Post-fix, deltas are authoritative and the assistant message is skipped
    // when deltas ran, so each block appears exactly once and the marker (in the
    // first block) survives.
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    const blockA = `First block ${fx.MARKERS.COMPLETE} `;
    const blockB = 'second block';
    push(entry, [
      fx.textDelta(blockA + blockB),                         // deltas accumulate "AB"
      fx.assistantMessage(blockA, [{ type: 'text', text: blockB }]), // two text blocks
    ]);
    assert.strictEqual(entry.responseText, blockA + blockB, 'both blocks present exactly once (no ABAB duplication)');
    assert.ok(entry.responseText.includes(fx.MARKERS.COMPLETE), 'marker in the first block survives');
  });

  test('with NO deltas the assistant message blocks are the fallback source', () => {
    // A turn that emits only an assistant message (no partial deltas) still
    // populates responseText from every text block. The sawTextDelta flag is
    // reset per turn (in the result handler), so a no-delta turn falls back
    // correctly even after an earlier delta turn on the same process.
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    // First turn: deltas + result (flips and then resets sawTextDelta).
    push(entry, [fx.textDelta('turn one'), fx.result({ text: 'turn one' })]);
    entry.responseText = '';
    // Second turn: assistant message only, two blocks, no deltas.
    //
    // CHANGED DELIBERATELY. This asserted 'alpha beta' from the blocks 'alpha '
    // and 'beta', and it read correctly only because the first block carried a
    // trailing space. Two content blocks are two pieces of text the agent wrote
    // apart, and joining them with nothing produced "above the hero.Now handing
    // to Sage" on a real turn whose blocks did not happen to end in whitespace.
    // The fixture loses its trailing space so the boundary is what is asserted
    // rather than an accident of the test data.
    push(entry, [fx.assistantMessage('alpha', [{ type: 'text', text: 'beta' }])]);
    assert.strictEqual(entry.responseText, 'alpha\n\nbeta', 'no-delta turn falls back to the assistant blocks, keeping their boundary');
  });
});

describe('tool call tracking', () => {
  test('tool_use blocks are tracked and first argument extracted for known tools', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, fx.toolUseFlow('Read', { file_path: '/tmp/notes.md' }));
    push(entry, fx.toolUseFlow('Bash', { command: 'ls -la some/dir' }, 2));
    assert.strictEqual(entry.toolCalls.length, 2);
    assert.deepStrictEqual(entry.toolCalls.map(t => t.tool), ['Read', 'Bash']);
    assert.strictEqual(entry.toolCalls[0].arg, '/tmp/notes.md');
    assert.strictEqual(entry.toolCalls[1].arg, 'ls -la some/dir');
  });

  test('unknown tools are tracked without arg extraction', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, fx.toolUseFlow('TodoWrite', { todos: [] }));
    assert.strictEqual(entry.toolCalls.length, 1);
    assert.strictEqual(entry.toolCalls[0].arg, null);
  });

  test('Skill invocations extract the slug (signal layer feeds on it)', () => {
    // Skill was the example unknown tool above until the signal layer began
    // tracking it: the slug feeds the turn event and the usage sidecar, and
    // the transcript summary now names the skill instead of a bare [Skill].
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, fx.toolUseFlow('Skill', { skill: 'design-content' }));
    assert.strictEqual(entry.toolCalls.length, 1);
    assert.strictEqual(entry.toolCalls[0].arg, 'design-content');
  });

  test('interception disabled: Agent tool_use events flow through untouched', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, { enableInterception: false });
    push(entry, fx.toolUseFlow('Agent', { subagent_type: 'content-lead', prompt: 'hooks' }));
    assert.ok(!entry.process.killed, 'no interception kill');
    assert.strictEqual(captured.filter(m => m.type === 'stream_event').length, 4);
  });

  test('interception enabled but agent has no matching direct report: no kill, events forwarded', () => {
    srv.setWorkspace(makeWorkspace({ agents: standardTeam() }));
    const entry = makeEntry({ agentId: 'lead-designer' }); // Des has no reports
    srv.wireProcessHandlers(entry, 'convo-1', null, { enableInterception: true });
    push(entry, fx.toolUseFlow('Agent', { subagent_type: 'nonexistent', prompt: 'no teammate names here' }));
    assert.ok(!entry.process.killed);
    assert.strictEqual(entry.pendingAgentTool, null, 'pending state cleared');
  });
});

describe('result handling', () => {
  test('result marks resultSent, attaches tool calls, sends result then done, and fires onResult', () => {
    const entry = makeEntry();
    let onResultArgs = null;
    srv.wireProcessHandlers(entry, 'convo-1', null, { onResult: (e, parsed) => { onResultArgs = { e, parsed }; } });
    push(entry, fx.toolUseFlow('Read', { file_path: 'a.md' }));
    push(entry, [fx.result({ text: 'done' })]);
    assert.strictEqual(entry.resultSent, true);
    const resultMsg = captured.find(m => m.type === 'result');
    assert.deepStrictEqual(resultMsg._toolCalls.map(t => t.tool), ['Read']);
    assert.strictEqual(resultMsg._turnStartTime, entry.turnStartTime);
    const doneMsg = captured.find(m => m.type === 'system' && m.subtype === 'done');
    assert.ok(doneMsg, 'done follows result');
    assert.strictEqual(doneMsg.code, 0);
    assert.ok(captured.indexOf(resultMsg) < captured.indexOf(doneMsg));
    assert.strictEqual(onResultArgs.e, entry);
    assert.strictEqual(onResultArgs.parsed.type, 'result');
  });

  test('error result with auth signature sends the auth_error recovery card exactly once', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, [fx.result({ text: 'authentication_error: OAuth token has expired', isError: true })]);
    push(entry, [fx.result({ text: 'authentication_error again', isError: true })]);
    const authCards = captured.filter(m => m.type === 'system' && m.subtype === 'auth_error');
    assert.strictEqual(authCards.length, 1);
  });

  test('error result with model signature sends the model-error message', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, [fx.result({ text: 'There is an issue with the selected model', isError: true })]);
    const errs = captured.filter(m => m.type === 'error' && /model/.test(m.content));
    assert.strictEqual(errs.length, 1);
  });
});

describe('stderr handling', () => {
  test('plain stderr is forwarded as an error message', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    entry.process.stderr.emit('data', Buffer.from('something broke\n'));
    const errs = captured.filter(m => m.type === 'error');
    assert.strictEqual(errs.length, 1);
    assert.strictEqual(errs[0].content, 'something broke\n');
  });

  test('noise lines ("no stdin data", "proceeding without") are filtered', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    entry.process.stderr.emit('data', Buffer.from('no stdin data\n'));
    entry.process.stderr.emit('data', Buffer.from('proceeding without input\n'));
    assert.strictEqual(captured.length, 0);
  });

  test('auth-error stderr shows the recovery card once instead of the raw blob', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    entry.process.stderr.emit('data', Buffer.from('oauth token expired\n'));
    const authCards = captured.filter(m => m.type === 'system' && m.subtype === 'auth_error');
    assert.strictEqual(authCards.length, 1);
    assert.strictEqual(captured.filter(m => m.type === 'error').length, 0, 'raw blob suppressed');
  });

  test('after an auth-signature chunk, a later UNRELATED stderr still surfaces', () => {
    // Post-fix: stderrBuf resets after a match, so the accumulated auth text no
    // longer short-circuits every later chunk. The auth card stays single via
    // authErrorSent. Regression companion in regression.test.js.
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    entry.process.stderr.emit('data', Buffer.from('oauth token expired\n'));
    entry.process.stderr.emit('data', Buffer.from('TypeError: cannot read properties of undefined\n'));
    assert.strictEqual(captured.filter(m => m.type === 'system' && m.subtype === 'auth_error').length, 1, 'auth card once');
    assert.ok(captured.some(m => m.type === 'error' && /TypeError/.test(m.content || '')), 'later distinct error surfaces');
  });
});

// Claude Code writes its warnings and its errors to the same stream. A line
// that opens as a warning is a notice; every other line is still an error.
describe('a warning on stderr is a notice, not an error', () => {
  const YELLOW = '\x1b[33m';
  const RESET = '\x1b[39m';
  const SIGN = '\u26a0 Sandboxed commands can\'t read some files by default';
  const WORDS = 'Warning: the notes folder is nearly full';

  /** A process whose stderr is written as given, each write a string or bytes. */
  function running(...writes) {
    const entry = makeEntry();
    const buf = srv.wireProcessHandlers(entry, 'convo-1', null, {});
    const write = (...more) => { for (const w of more) entry.process.stderr.emit('data', Buffer.from(w)); };
    write(...writes);
    return { buf, write, end: () => entry.process.stderr.emit('end') };
  }
  const shown = (kind) => captured.filter(m => (kind === 'error' ? m.type === 'error' : m.type === 'system' && m.subtype === 'notice')).map(m => m.content);
  const inOrder = () => captured.map(m => [m.type === 'error' ? 'error' : m.subtype, m.content]);

  for (const [name, line, text] of [
    ['the warning sign', SIGN, SIGN],
    ['"Warning:"', WORDS, WORDS],
    ['the warning sign after a color code', `${YELLOW}${SIGN}${RESET}`, SIGN],
    ['"Warning:" after a color code', `\x1b[1;33mWarning:\x1b[0m the notes folder is nearly full`, WORDS],
    ['"Warning:" after spaces and a color code', `  ${YELLOW} ${WORDS}`, `   ${WORDS}`],
  ]) {
    test(`a line that opens with ${name} is one notice with the whole line, and no error`, () => {
      running(`${line}\n`);
      assert.deepStrictEqual(captured, [{ type: 'system', subtype: 'notice', content: text, _conversationId: 'convo-1' }]);
    });
  }

  test('color codes and blank lines around a warning add no empty error', () => {
    running(`\n${YELLOW}${SIGN}${RESET}\n${YELLOW}${RESET}\n\n${WORDS}\n`);
    assert.deepStrictEqual(inOrder(), [['notice', SIGN], ['notice', WORDS]]);
  });

  test('an error alone is an error, its blank lines and color codes kept', () => {
    const text = `${YELLOW}Error: helper failed${RESET}\n\n    at notes.js:1\n`;
    running(text);
    assert.deepStrictEqual(inOrder(), [['error', text]]);
  });

  test('an error before a warning in the same write is an error, and the warning a notice', () => {
    running(`helper failed\n${WORDS}\n`);
    assert.deepStrictEqual(inOrder(), [['error', 'helper failed\n'], ['notice', WORDS]]);
  });

  test('an error after a warning in the same write is an error, and the warning a notice', () => {
    running(`${SIGN}\nhelper failed\nat notes.js:1\n`);
    assert.deepStrictEqual(inOrder(), [['notice', SIGN], ['error', 'helper failed\nat notes.js:1\n']]);
  });

  test('an error with "Warning:" or the warning sign later in its line is an error', () => {
    const text = `helper failed: ${WORDS}\nnotes lost ${SIGN}\n`;
    running(text);
    assert.deepStrictEqual(inOrder(), [['error', text]]);
  });

  // The pipe can cut a line anywhere, the sign's three bytes included.
  for (const [name, line, text, at] of [
    ['after the first byte of the warning sign', SIGN, SIGN, 1],
    ['after the second byte of the warning sign', SIGN, SIGN, 2],
    ['inside "Warning:"', WORDS, WORDS, 'Warn'.length],
    ['just after "Warning:"', WORDS, WORDS, 'Warning:'.length],
    ['later in a line that opens with the sign', SIGN, SIGN, 20],
    ['later in a line that opens with "Warning:"', WORDS, WORDS, 20],
    ['inside the color code before it', `${YELLOW}${WORDS}`, WORDS, 3],
    ['after the spaces before it', `  ${WORDS}`, `  ${WORDS}`, 2],
  ]) {
    test(`a warning cut ${name} is one notice with the whole line, sent when the line ends`, () => {
      const bytes = Buffer.from(`${line}\n`);
      const p = running(bytes.subarray(0, at), bytes.subarray(at, -1));
      assert.deepStrictEqual(captured, [], 'nothing is shown while the line is unfinished');
      p.write(bytes.subarray(-1));
      p.end();
      assert.deepStrictEqual(inOrder(), [['notice', text]]);
      assert.strictEqual(p.buf.value, `${line}\n`, 'what callers read holds the whole line, its characters unbroken');

      captured = [];
      running(bytes.subarray(0, at), bytes.subarray(at));
      assert.deepStrictEqual(inOrder(), [['notice', text]], 'and the same when its second write ends the line');
    });
  }

  for (const [name, line] of [['the warning sign', SIGN], ['"Warning:"', WORDS]]) {
    test(`a warning that opens with ${name} and never ends is a notice when the stream ends`, () => {
      const p = running(`helper failed\n${line.slice(0, 15)}`, line.slice(15));
      assert.deepStrictEqual(inOrder(), [['error', 'helper failed\n']]);
      p.end();
      assert.deepStrictEqual(inOrder(), [['error', 'helper failed\n'], ['notice', line]]);
    });
  }

  test('an error cut into pieces loses nothing, and its start is shown with the words that proved it is no warning', () => {
    const p = running('Warn', 'ed twice: ', ' ', `${WORDS}`, '\n', '  ', '\x1b[3', '1mhelper failed', '\n');
    p.end();
    assert.deepStrictEqual(shown('notice'), []);
    assert.strictEqual(shown('error').join(''), `Warned twice:  ${WORDS}\n  \x1b[31mhelper failed\n`);
    assert.strictEqual(shown('error')[0], 'Warned twice: ');
  });

  test('a character of an error cut between writes is shown unbroken', () => {
    const bytes = Buffer.from('the caf\u00e9 notes are gone\n');
    running(bytes.subarray(0, 8), bytes.subarray(8));
    assert.strictEqual(shown('error').join(''), 'the caf\u00e9 notes are gone\n');
  });

  test('a stream that ends inside the warning sign shows no error', () => {
    running(Buffer.from(SIGN).subarray(0, 2)).end();
    assert.deepStrictEqual(captured, []);
  });

  test('a warning held beside what could still be a refused resume goes out in order, each line as its own kind', () => {
    const p = running(`${SIGN}\nhelper failed\n${WORDS}\nNo con`);
    assert.deepStrictEqual(captured, []);
    p.write('nection to the service\n');
    assert.deepStrictEqual(inOrder(), [
      ['notice', SIGN], ['error', 'helper failed\n'], ['notice', WORDS], ['error', 'No connection to the service\n'],
    ]);
  });

  // WHAT RUNDOCK ALREADY HANDLES COMES FIRST, an ordinary warning beside it.
  for (const [name, line] of [
    ['whole', 'Warning: no stdin data received in 3s, proceeding without it\n'],
    ['whole, in other words', 'Warning: proceeding without input\n'],
    ['after a color code', `${YELLOW}Warning: no stdin data received in 3s${RESET}\n`],
    ['unfinished', 'Warning: no stdin da'],
    ['unfinished just after "Warning:"', 'Warning:'],
    ['unfinished after a color code', `${YELLOW}Warning: no std`],
    ['in other words, unfinished early', 'Warning: pro'],
    ['in other words, unfinished inside "without"', 'Warning: proceeding withou'],
    ['in other words, unfinished after a color code', `${YELLOW}Warning: proceeding with`],
  ]) {
    test(`the no stdin warning, ${name}, is never shown, and the warning beside it is a notice`, () => {
      running(`${SIGN}\n${line}`).end();
      assert.deepStrictEqual(inOrder(), [['notice', SIGN]]);
    });
  }

  for (const line of ['Warn', 'Warning: proceeding with']) {
    test(`a stream that ends after "${line}", which could still be the no stdin warning, shows nothing`, () => {
      running(line).end();
      assert.deepStrictEqual(captured, []);
    });
  }

  for (const line of ['Warning: processing the notes', 'Warning: proceeding to the next note']) {
    test(`"${line}", which only begins like the no stdin warning, is a notice when the stream ends`, () => {
      running(line).end();
      assert.deepStrictEqual(inOrder(), [['notice', line]]);
    });
  }

  const SIGN_IN = 'OAuth token has expired';
  const MODEL = 'There is an issue with the selected model';
  const signInCard = (m) => m.subtype === 'auth_error';
  const modelCard = (m) => m.type === 'error' && !m.content.includes(MODEL);
  for (const [name, words, isCard] of [['a sign-in failure', SIGN_IN, signInCard], ['a wrong model', MODEL, modelCard]]) {
    const onlyTheCard = () => {
      assert.strictEqual(captured.length, 1, `the card and nothing beside it: ${JSON.stringify(captured)}`);
      assert.ok(isCard(captured[0]), JSON.stringify(captured[0]));
    };

    test(`${name} gives its card, and no warning from the same write is shown beside it`, () => {
      running(`${SIGN}\n${words}\n${WORDS}\n`).end();
      onlyTheCard();
    });

    test(`${name} in a warning line gives its card, and nothing is shown beside it`, () => {
      running(`${SIGN}\nWarning: ${words}\n`).end();
      onlyTheCard();
    });

    test(`${name} in a warning line that is not finished gives its card at once, and no piece of the line is shown`, () => {
      const p = running(`${SIGN}\nWarning: ${words}`);
      onlyTheCard();
      p.write(', see the notes\n');
      p.end();
      onlyTheCard();
    });

    test(`a warning left unfinished in the write that showed ${name} is not shown when the stream ends`, () => {
      running(`${words}\n${WORDS}`).end();
      onlyTheCard();
    });

    test(`after the card for ${name}, a later warning is a notice, and an error begun beside the card is shown whole`, () => {
      const p = running(`${words}\nW`, 'riting notes failed\n', `${WORDS}\n`);
      p.end();
      assert.ok(isCard(captured[0]));
      assert.deepStrictEqual(inOrder().slice(1), [['error', 'Writing notes failed\n'], ['notice', WORDS]]);
    });
  }
});

describe('safeSend buffering', () => {
  test('disconnectBuffer is a newest-500 ring so terminal signals survive when full', () => {
    srv.connectedClients.clear();
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, [fx.init('sess-1')]);
    assert.strictEqual(srv.disconnectBuffer.length, 1);
    // once full, the OLDEST is dropped and the newest terminal signal is kept
    srv.disconnectBuffer.length = 0;
    for (let i = 0; i < 500; i++) srv.disconnectBuffer.push(`old-${i}`);
    push(entry, [fx.result({ text: 'terminal' })]);
    assert.strictEqual(srv.disconnectBuffer.length, 500, 'cap held at 500');
    assert.ok(srv.disconnectBuffer.some(p => p.includes('"type":"result"')), 'terminal signal retained when buffer full');
    assert.ok(!srv.disconnectBuffer.includes('old-0'), 'oldest message evicted');
  });
});

// ---------------------------------------------------------------------------
// A TURN'S TEXT KEEPS THE BREAKS THE AGENT WROTE.
//
// Measured in a real conversation. An agent wrote two paragraphs in one turn
// with a tool call between them. The view shows them apart, as written; the
// stored transcript held "above the hero.Now handing to Sage", because the
// accumulator joins content blocks with no separator on both paths that fill
// it. The session keeps the blocks apart and Rundock's own copy did not, so the
// two disagreed about the same turn.
//
// That copy is not decoration: history.js rebuilds a conversation from it, and
// deltaSince hands it to every arriving agent as their catch-up.
//
// NOTE ON FIXTURES. Every block below ends WITHOUT trailing whitespace. The
// tests that existed used 'alpha ' and 'First block ... ', and those trailing
// spaces are the reason a missing separator read correctly for so long.
// ---------------------------------------------------------------------------
describe('text blocks in one turn keep their boundary', () => {
  test('two blocks streamed as deltas are stored with the break between them', () => {
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, [
      fx.contentBlockStartText(0),
      fx.textDelta("Now let's check the nav bar section, above the hero.", 0),
      fx.contentBlockStop(0),
      fx.contentBlockStartText(1),
      fx.textDelta('Now handing to Sage to verify the product claims.', 1),
      fx.contentBlockStop(1),
    ]);
    assert.strictEqual(entry.responseText,
      "Now let's check the nav bar section, above the hero."
      + '\n\nNow handing to Sage to verify the product claims.',
      'the boundary the agent wrote survives into the stored text');
  });

  test('the boundary survives into the STORED transcript, which is what is read back', () => {
    // THE PROOF POINT, and not the accumulator field. responseText is an
    // intermediate: history.js rebuilds a conversation from the stored entry
    // and deltaSince hands the stored entry to an arriving agent. Asserting on
    // the field in memory would prove the fix reached a variable, which is a
    // smaller claim than the one this card makes.
    srv.setWorkspace(makeWorkspace({ agents: standardTeam() }));
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, [
      fx.contentBlockStartText(0),
      fx.textDelta("Now let's check the nav bar section, above the hero.", 0),
      fx.contentBlockStop(0),
      ...fx.toolUseFlow('Read', { file_path: 'a.md' }),
      fx.contentBlockStartText(0),
      fx.textDelta('Now handing to Sage to verify the product claims.', 0),
      fx.contentBlockStop(0),
    ]);

    const convoId = 'boundary-roundtrip-1';
    srv.appendTranscript(convoId, 'agent', 'research-lead', entry.responseText);
    const stored = srv.loadTranscript(convoId).pop();

    assert.strictEqual(stored.text,
      "Now let's check the nav bar section, above the hero."
      + '\n\nNow handing to Sage to verify the product claims.',
      'what is read back carries the break, so a rebuilt view and a catch-up read as the agent wrote it');
    assert.ok(!stored.text.includes('hero.Now handing'),
      'and specifically not the run-together shape that was measured in the field');
  });

  test('one block arriving in many fragments gains nothing between them', () => {
    // The common case. A block is streamed as chunks and is one piece of text:
    // inserting anything between its fragments would break every ordinary turn.
    const entry = makeEntry();
    srv.wireProcessHandlers(entry, 'convo-1', null, {});
    push(entry, [
      fx.contentBlockStartText(0),
      fx.textDelta('One sentence ', 0),
      fx.textDelta('split across ', 0),
      fx.textDelta('three deltas.', 0),
      fx.contentBlockStop(0),
    ]);
    assert.strictEqual(entry.responseText, 'One sentence split across three deltas.');
  });

  test('no break is added before the first block, nor where the text already ends in one', () => {
    const first = makeEntry();
    srv.wireProcessHandlers(first, 'convo-1', null, {});
    push(first, [fx.contentBlockStartText(0), fx.textDelta('Alone.', 0), fx.contentBlockStop(0)]);
    assert.strictEqual(first.responseText, 'Alone.', 'nothing is prepended to a turn');

    // THREE BLOCKS, so this discriminates in BOTH directions. With only the
    // first two, a block whose own text ends in a break produces the same
    // string whether the boundary rule runs or not, because raw concatenation
    // and a skipped guard agree: the test could not fail on a revert. The third
    // block does not end in a break, so its boundary has to be supplied.
    //
    // Reverting the fix loses the gap before 'And another.'; removing the
    // guards doubles the gap before 'The next one.'. One assertion, both faults.
    const already = makeEntry();
    srv.wireProcessHandlers(already, 'convo-1', null, {});
    push(already, [
      fx.contentBlockStartText(0),
      fx.textDelta('A paragraph that ends in its own break.\n\n', 0),
      fx.contentBlockStop(0),
      fx.contentBlockStartText(1),
      fx.textDelta('The next one.', 1),
      fx.contentBlockStop(1),
      fx.contentBlockStartText(2),
      fx.textDelta('And another.', 2),
      fx.contentBlockStop(2),
    ]);
    assert.strictEqual(already.responseText,
      'A paragraph that ends in its own break.\n\nThe next one.\n\nAnd another.',
      'the break the agent wrote is not doubled, and the one they did not write is supplied');
  });

  test('the no-delta fallback stores the same text the delta path would', () => {
    const viaBlocks = makeEntry();
    srv.wireProcessHandlers(viaBlocks, 'convo-1', null, {});
    push(viaBlocks, [fx.assistantMessage('First part.', [{ type: 'text', text: 'Second part.' }])]);
    assert.strictEqual(viaBlocks.responseText, 'First part.\n\nSecond part.',
      'the two ways of filling the same field agree about the same turn');
  });
});

describe('a refused resume whose store cannot be written', () => {
  test('is warned about, and the window is still told to forget the session', () => {
    // Forgetting the refused id on disk must not take the turn down with it:
    // a store that cannot be written costs one wasted resume next time, which
    // recovers the same way. Throwing here would leave the refusal unhandled.
    const convoId = 'unwritable-store-1';
    const dir = makeWorkspace({
      agents: standardTeam(),
      files: { '.rundock/conversations.json': JSON.stringify([{
        id: convoId, agentId: 'lead-designer', sessionId: 'dead-store-1',
        sessionIds: [{ agentId: 'lead-designer', sessionId: 'dead-store-1' }],
      }]) },
    });
    const file = require('node:path').join(dir, '.rundock', 'conversations.json');
    const fs = require('node:fs');
    srv.setWorkspace(dir);
    const warnings = [];
    const realWarn = console.warn;
    console.warn = (m) => warnings.push(String(m));
    try {
      fs.chmodSync(file, 0o444);
      const entry = makeEntry();
      entry.process.spawnargs = ['claude', '--print', '--resume', 'dead-store-1'];
      srv.wireProcessHandlers(entry, convoId, null, {});
      assert.doesNotThrow(() => entry.process.stderr.emit('data',
        Buffer.from('No conversation found with session ID: dead-store-1\n')));
      assert.ok(warnings.some((w) => /could not forget session dead-store-1 on disk/.test(w)),
        `and says so rather than failing silently (got ${JSON.stringify(warnings)})`);
      assert.ok(captured.some((m) => m.type === 'system' && m.subtype === 'session_expired' && m.sessionId === 'dead-store-1'),
        'every open window is still told to forget it');
      assert.strictEqual(entry.missingSession, 'dead-store-1', 'and the refusal is still recorded for a fresh start');
    } finally {
      console.warn = realWarn;
      try { fs.chmodSync(file, 0o644); } catch { /* going anyway */ }
    }
  });
});
