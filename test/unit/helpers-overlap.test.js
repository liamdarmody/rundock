'use strict';
// TWO HELPERS OF A BATCH THAT WROTE THE SAME FILE.
//
// Each row keeps, on the server only, the paths its helper wrote: the files
// its own lines name in a Write, Edit, MultiEdit or NotebookEdit call, or in a
// Codex file change. When the batch's last running row ends, each path two or
// more of its rows wrote is named in one line for the person. The line for a
// Codex helper that failed before its lead recorded it is read here too: the
// same client and module make it.
//
// Reached through the modules' own exports, never the server, so it writes
// nothing into the checkout: the only folder it makes is a temporary
// workspace, removed when the process ends.
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const config = require('../../lib/config.js');
const transcripts = require('../../lib/store/transcripts.js');
const stoppedLine = require('../../lib/delegation/stopped-line.js');
const { makeWorkspace, agentFile } = require('../helpers/workspace.js');
const fx = require('../fixtures/stream-json.js');
const P = require('../fixtures/codex-appserver-protocol.js');
const appserver = require('../../codex-appserver.js');

const HELPERS = path.join(__dirname, '..', '..', 'lib', 'delegation', 'helpers.js');
const helpers = require(HELPERS);
const SHELL = "Edits made by shell commands aren't checked.";
const both = (names, files) => `${names} both edited ${files}, so one may have overwritten the other's changes.`;
const all = (names, files) => `${names} all edited ${files}, so one may have overwritten another's changes.`;

describe('the words', () => {
  const row = (name, ...paths) => ({ name, files: new Map(paths) });
  function text(...rows) {
    assert.strictEqual(typeof stoppedLine.overlapLineText, 'function', 'stopped-line.js exports overlapLineText');
    return stoppedLine.overlapLineText(rows);
  }

  test('one file two rows wrote', () => {
    assert.strictEqual(text(row('Ash', ['Acme-Proposal-Draft.md', 1]), row('Rowan', ['Acme-Proposal-Draft.md', 2])),
      "Ash and Rowan both edited Acme-Proposal-Draft.md, so one may have overwritten the other's changes. Edits made by shell commands aren't checked.");
  });

  test('several files of the same rows share one sentence, in the order first written', () => {
    assert.strictEqual(text(row('Ash', ['Rates.md', 4], ['Acme-Proposal-Draft.md', 1], ['Notes.md', 2]), row('Rowan', ['Rates.md', 3], ['Acme-Proposal-Draft.md', 5])),
      `${both('Ash and Rowan', 'Acme-Proposal-Draft.md and Rates.md')} ${SHELL}`);
    assert.strictEqual(text(row('Ash', ['C.md', 3], ['A.md', 9], ['B.md', 2]), row('Rowan', ['C.md', 4], ['A.md', 1], ['B.md', 5])),
      `${both('Ash and Rowan', 'A.md, B.md and C.md')} ${SHELL}`);
  });

  test('three or more rows', () => {
    assert.strictEqual(text(row('Ash', ['A.md', 1]), row('Rowan', ['A.md', 2]), row('Search helper', ['A.md', 3])),
      "Ash, Rowan and Search helper all edited A.md, so one may have overwritten another's changes. Edits made by shell commands aren't checked.");
  });

  test('rows with the same names share a sentence, other rows have their own, and the shell sentence comes once', () => {
    assert.strictEqual(text(row('Ash', ['A.md', 1], ['B.md', 2], ['D.md', 9]), row('Rowan', ['A.md', 3], ['C.md', 4], ['D.md', 10]), row('Helper', ['B.md', 5], ['C.md', 6])),
      `${both('Ash and Rowan', 'A.md and D.md')} ${both('Ash and Helper', 'B.md')} ${both('Rowan and Helper', 'C.md')} ${SHELL}`);
    // Two rows of one teammate read by one name, wherever they stand.
    assert.strictEqual(text(row('Ash', ['A.md', 1]), row('Rowan', ['A.md', 2], ['B.md', 4]), row('Ash', ['B.md', 3])),
      `${both('Ash and Rowan', 'A.md and B.md')} ${SHELL}`);
  });

  test('a file one row wrote is no overlap, and with none there is no line', () => {
    assert.strictEqual(text(row('Ash', ['A.md', 1], ['B.md', 3]), row('Rowan', ['B.md', 2], ['C.md', 4])), `${both('Ash and Rowan', 'B.md')} ${SHELL}`);
    assert.strictEqual(text(row('Ash', ['A.md', 1]), row('Rowan', ['B.md', 2])), '');
    assert.strictEqual(text(row('Ash', ['A.md', 1])), '');
    assert.strictEqual(text(row('Ash'), row('Rowan')), '');
  });

  test('control characters and whitespace in a path are one space, and a long path is whole', () => {
    const long = `${'a/'.repeat(800)}end.md`;
    assert.strictEqual(text(row('Ash', [' A\u0000\n\u001bB\u0085\t.md ', 1], [long, 2], ['\u0007', 3]), row('Rowan\n', [' A\u0000\n\u001bB\u0085\t.md ', 4], [long, 5], ['\u0007', 6])),
      `${both('Ash and Rowan', `A B .md, ${long} and a file`)} ${SHELL}`);
  });
});

// ---------------------------------------------------------------------------
// A batch, through the helpers module
// ---------------------------------------------------------------------------

let ws;
let prev;
let stored = [];
let sent = [];
const used = new Set();
before(() => {
  ws = makeWorkspace({
    agents: {
      wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 1 }),
      ash: agentFile({ name: 'ash', displayName: 'Ash', order: 2, reportsTo: 'wren' }),
      'example-research-lead': agentFile({ name: 'example-research-lead', displayName: 'Rowan', order: 3, reportsTo: 'wren' }),
      fern: agentFile({ name: 'fern', displayName: 'Fern', role: 'Lead', order: 4, runtime: 'codex' }),
    },
    seenBefore: false,
  });
  config.setWorkspace(ws);
  prev = { on: helpers.HELPERS_ENABLED };
  helpers.HELPERS_ENABLED = true;
  prev.deps = helpers.wireHelpersDeps({
    safeSend: (s) => sent.push(JSON.parse(s)),
    appendTranscript: (convo, role, agent, text, type) => {
      stored.push({ convo, role, agent, text, type });
      transcripts.loadTranscript(convo).push({ role, agent, text, type });
    },
    requestServerPermission: ({ onDecision }) => onDecision(true, 'user', { card: true }),
  });
});
after(() => {
  for (const convo of used) helpers.leadClosed(convo, null, { byPerson: true });
  helpers.HELPERS_ENABLED = prev.on;
  helpers.wireHelpersDeps({ safeSend: undefined, appendTranscript: undefined, requestServerPermission: undefined, ...prev.deps });
  config.setWorkspace(null);
});
beforeEach(() => { stored = []; sent = []; });

let n = 0;
function fresh() {
  const convo = String(1766000000000 + (++n));
  used.add(convo);
  transcripts.convoTranscripts.set(convo, [{ role: 'user', agent: null, text: 'go', timestamp: new Date().toISOString() }]);
  return convo;
}
// The lead's entry, as the engine keeps it: its turn is over while its result
// is held, until its next turn's first line.
function leadEntry() {
  const entry = { agentId: 'wren', process: { pid: ++n, exitCode: null, signalCode: null }, toolCalls: [] };
  return Object.assign(entry, { waits: () => { entry.helpersWake = { calls: entry.toolCalls }; }, speaks: () => { entry.helpersWake = null; } });
}
async function start(convo, entry, ids) {
  const calls = Object.entries(ids).map(([id, type]) => ({ id, input: { subagent_type: type, description: `Part ${id}`, prompt: 'Work.' } }));
  helpers.placeMessage(convo, entry, calls);
  await Promise.all(calls.map((c) => helpers.answerAgentRequest({ convoId: convo, askedBy: 'wren', data: { tool_use_id: c.id, tool_input: c.input } })));
  for (const c of calls) helpers.readTaskLine(convo, entry, fx.taskStarted({ taskId: `task_${c.id}`, toolUseId: c.id, subagentType: c.input.subagent_type }));
}
// The lead's turn that placed the batch, stored, then the lead waits.
function storeTurn(convo, entry, text = 'Starting these.') {
  const mark = helpers.transcriptMark(convo);
  transcripts.loadTranscript(convo).push({ role: 'agent', agent: 'wren', text, timestamp: new Date().toISOString() });
  helpers.turnStored(convo, 'wren', mark);
  entry.waits();
}
const end = (convo, entry, id, status = 'stopped') => helpers.readTaskLine(convo, entry, fx.taskNotification({ taskId: `task_${id}`, toolUseId: id, status }));
const wrote = (convo, id, name, input) => helpers.readHelperLine(convo, fx.helperToolUse(id, name, input));
const write = (convo, id, file) => wrote(convo, id, 'Write', { file_path: file, content: 'x' });
// Two rows of Wren's, running, with Wren's turn over.
async function two(kinds = { a: 'ash', r: 'example-research-lead' }) {
  const convo = fresh();
  const entry = leadEntry();
  const ids = Object.fromEntries(Object.entries(kinds).map(([k, type]) => [`${k}${n}`, type]));
  await start(convo, entry, ids);
  storeTurn(convo, entry);
  return { convo, entry, ids: Object.keys(ids) };
}
const overlaps = () => stored.filter((s) => s.type === 'overlap').map((s) => s.text);
function said(want, label) {
  assert.deepStrictEqual(overlaps(), want, label);
  assert.deepStrictEqual(sent.filter((m) => m.subtype === 'room_overlap').map((m) => m.content), want, 'each is sent as it was stored');
}
const order = (convo) => transcripts.loadTranscript(convo).map((t) => t.type || t.text);

describe('a batch under a Claude Code lead', () => {
  test('one line when the last running row ends, stored and sent, after the batch\'s record', async () => {
    const { convo, entry, ids: [a, r] } = await two();
    write(convo, a, 'Acme-Proposal-Draft.md');
    write(convo, r, 'Acme-Proposal-Draft.md');
    end(convo, entry, a);
    said([], 'one row still runs');
    end(convo, entry, r);
    const want = `${both('Ash and Rowan', 'Acme-Proposal-Draft.md')} ${SHELL}`;
    said([want]);
    assert.deepStrictEqual(stored.filter((s) => s.type === 'overlap'), [{ convo, role: 'system', agent: null, text: want, type: 'overlap' }]);
    assert.deepStrictEqual(sent.filter((m) => m.subtype === 'room_overlap'), [{ type: 'system', subtype: 'room_overlap', _conversationId: convo, content: want }]);
    assert.deepStrictEqual(order(convo), ['go', 'Starting these.', 'helpers', 'overlap']);
    end(convo, entry, r, 'completed');
    said([want], 'once');
  });

  for (const status of ['completed', 'failed', 'stopped']) {
    test(`a batch whose last row ends ${status} has its overlap named`, async () => {
      const { convo, entry, ids: [a, r] } = await two();
      for (const id of [a, r]) write(convo, id, 'A.md');
      end(convo, entry, a, 'failed');
      end(convo, entry, r, status);
      helpers.readLeadResult(convo, fx.leadToolResult(r, 'All done.'));
      helpers.requestEnded(convo);
      said([`${both('Ash and Rowan', 'A.md')} ${SHELL}`]);
    });
  }

  test('a lead that closes ends the batch, and its overlap follows its own line', async () => {
    const { convo, entry, ids: [a, r] } = await two();
    for (const id of [a, r]) write(convo, id, 'A.md');
    helpers.leadClosed(convo, entry.process, { code: 1, signal: null });
    said([`${both('Ash and Rowan', 'A.md')} ${SHELL}`]);
    assert.deepStrictEqual(order(convo), ['go', 'Starting these.', 'helpers', 'delegation', 'overlap']);
  });

  test('a batch that ends while the lead replies has its line after that reply', async () => {
    const { convo, entry, ids: [a, r] } = await two();
    for (const id of [a, r]) write(convo, id, 'A.md');
    entry.speaks();
    for (const id of [a, r]) end(convo, entry, id);
    said([], 'nothing yet: the lead\'s turn is open');
    storeTurn(convo, entry, 'Both ended.');
    said([`${both('Ash and Rowan', 'A.md')} ${SHELL}`]);
    assert.deepStrictEqual(order(convo), ['go', 'Starting these.', 'helpers', 'Both ended.', 'overlap']);
  });

  test('a batch ended by the lead\'s own tool result has its line after the turn that result begins', async () => {
    const { convo, entry, ids: [a, r] } = await two();
    for (const id of [a, r]) write(convo, id, 'A.md');
    end(convo, entry, a);
    end(convo, entry, r, 'completed');
    said([], 'the last row has not reported');
    helpers.readLeadResult(convo, fx.leadToolResult(r, 'All done.'));
    said([], 'the result begins the lead\'s turn');
    entry.speaks();
    storeTurn(convo, entry, 'All in.');
    said([`${both('Ash and Rowan', 'A.md')} ${SHELL}`]);
    assert.deepStrictEqual(order(convo), ['go', 'Starting these.', 'helpers', 'All in.', 'overlap']);
  });

  test('each way a helper writes is counted, and a read or a lead\'s own write is not', async () => {
    const { convo, entry, ids: [a, r] } = await two();
    wrote(convo, a, 'Write', { file_path: 'w.md', content: 'x' });
    wrote(convo, a, 'Edit', { file_path: 'e.md', old_string: 'x', new_string: 'y' });
    wrote(convo, a, 'MultiEdit', { file_path: 'm.md', edits: [] });
    wrote(convo, a, 'NotebookEdit', { notebook_path: 'n.ipynb', new_source: 'x' });
    wrote(convo, a, 'Read', { file_path: 'r.md' });
    wrote(convo, a, 'Bash', { command: 'echo x > b.md', file_path: 'b.md' });
    wrote(convo, a, 'Write', { file_path: 7, content: 'x' });
    wrote(convo, a, 'Write', {});
    write(convo, a, 'lead.md');
    for (const file of ['w.md', 'e.md', 'm.md', 'n.ipynb', 'r.md', 'b.md', '7']) write(convo, r, file);
    // The lead's own line, which names no helper's call.
    helpers.readHelperLine(convo, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Write', input: { file_path: 'lead.md', content: 'x' } }] } });
    for (const id of [a, r]) end(convo, entry, id);
    said([`${both('Ash and Rowan', 'w.md, e.md, m.md and n.ipynb')} ${SHELL}`]);
  });

  test('every write of one line is counted, in order, whatever else the line calls', async () => {
    const { convo, entry, ids: [a, r] } = await two();
    const line = (id, ...files) => helpers.readHelperLine(convo, fx.helperLine({ type: 'assistant', message: { role: 'assistant', content: [
      ...files.map((file, i) => ({ type: 'tool_use', id: `t${i}`, name: 'Write', input: { file_path: file, content: 'x' } })),
      { type: 'tool_use', id: 'last', name: 'Grep', input: { pattern: 'x' } },
    ] } }, id));
    line(a, 'one.md', 'two.md');
    line(r, 'two.md', 'one.md');
    for (const id of [a, r]) end(convo, entry, id);
    said([`${both('Ash and Rowan', 'one.md and two.md')} ${SHELL}`]);
  });

  test('a path inside the workspace is named from it however it was written, and one outside as it was written', async () => {
    const { convo, entry, ids: [a, r] } = await two();
    const outside = path.join(path.dirname(ws), 'elsewhere', 'Out.md');
    write(convo, a, path.join(ws, 'docs', 'In.md'));
    write(convo, r, path.join('docs', 'In.md'));
    write(convo, a, outside);
    write(convo, r, outside);
    write(convo, a, '../up.md');
    write(convo, r, '../up.md');
    write(convo, a, '..notes/kept.md');
    write(convo, r, path.join(ws, '..notes', 'kept.md'));
    for (const id of [a, r]) end(convo, entry, id);
    said([`${both('Ash and Rowan', `docs/In.md, ${outside}, ../up.md and ..notes/kept.md`)} ${SHELL}`]);
  });

  test('a path is named from the workspace it was written in, whichever is open at the end', async () => {
    const { convo, entry, ids: [a, r] } = await two();
    for (const id of [a, r]) write(convo, id, path.join(ws, 'docs', 'In.md'));
    const other = makeWorkspace({ agents: {}, seenBefore: false });
    config.setWorkspace(other);
    try {
      for (const id of [a, r]) end(convo, entry, id);
    } finally {
      config.setWorkspace(ws);
    }
    said([`${both('Ash and Rowan', 'docs/In.md')} ${SHELL}`]);
  });

  test('rows are named as the page names them', async () => {
    const { convo, entry, ids } = await two({ e: 'Explore', g: 'general-purpose', h: 'general-purpose' });
    for (const id of ids) write(convo, id, 'A.md');
    for (const id of ids) end(convo, entry, id);
    said([`${all('Search helper, Helper and Helper 2', 'A.md')} ${SHELL}`]);
  });

  // Each no-line case ends a batch beside another, whose line shows that the
  // ends were looked at.
  async function beside(fn) {
    await fn();
    assert.deepStrictEqual(overlaps(), [], 'no line for this batch');
    const { convo, entry, ids: [a, r] } = await two();
    for (const id of [a, r]) write(convo, id, 'A.md');
    for (const id of [a, r]) end(convo, entry, id);
    said([`${both('Ash and Rowan', 'A.md')} ${SHELL}`], 'and one for the batch that has an overlap');
  }
  test('one helper writing a file twice is no overlap', () => beside(async () => {
    const { convo, entry, ids: [a, r] } = await two();
    write(convo, a, 'A.md');
    wrote(convo, a, 'Edit', { file_path: path.join(ws, 'A.md'), old_string: 'x', new_string: 'y' });
    write(convo, r, 'B.md');
    for (const id of [a, r]) end(convo, entry, id);
  }));
  test('no line when no path was written twice', () => beside(async () => {
    const { convo, entry, ids: [a, r] } = await two();
    write(convo, a, 'A.md');
    write(convo, r, 'B.md');
    for (const id of [a, r]) end(convo, entry, id);
  }));
  test('no line when the batch had one row', () => beside(async () => {
    const { convo, entry, ids: [a] } = await two({ a: 'Explore' });
    for (let i = 0; i < 2; i += 1) write(convo, a, 'A.md');
    end(convo, entry, a);
  }));
  test('no line when Stop all ended the batch', () => beside(async () => {
    const { convo, entry, ids: [a, r] } = await two();
    for (const id of [a, r]) write(convo, id, 'A.md');
    end(convo, entry, a);
    helpers.leadClosed(convo, entry.process, { byPerson: true });
    assert.ok(order(convo).includes('helpers'), 'the batch is kept');
  }));
  test('no line for files two batches wrote', () => beside(async () => {
    const first = await two();
    write(first.convo, first.ids[0], 'A.md');
    const more = { [`x${++n}`]: 'Explore', [`y${n}`]: 'Plan' };
    await start(first.convo, first.entry, more);
    storeTurn(first.convo, first.entry, 'Two more.');
    write(first.convo, Object.keys(more)[0], 'A.md');
    for (const id of [...first.ids, ...Object.keys(more)]) end(first.convo, first.entry, id);
    assert.strictEqual(order(first.convo).filter((t) => t === 'helpers').length, 2, 'both batches ended');
  }));

  test('a batch that ended before Stop all has its line', async () => {
    const { convo, entry, ids: [a, r] } = await two();
    for (const id of [a, r]) write(convo, id, 'A.md');
    entry.speaks();
    for (const id of [a, r]) end(convo, entry, id);
    helpers.leadClosed(convo, entry.process, { byPerson: true });
    said([`${both('Ash and Rowan', 'A.md')} ${SHELL}`]);
  });

  test('a batch that can\'t be kept still has its line', async () => {
    const { convo, entry, ids: [a, r] } = await two();
    for (const id of [a, r]) write(convo, id, 'A.md');
    const { appendHelpersRecord } = transcripts;
    const { error } = console;
    transcripts.appendHelpersRecord = () => { throw new Error('no room'); };
    console.error = () => {};
    try {
      for (const id of [a, r]) end(convo, entry, id);
    } finally {
      transcripts.appendHelpersRecord = appendHelpersRecord;
      console.error = error;
    }
    said([`${both('Ash and Rowan', 'A.md')} ${SHELL}`]);
  });

  test('the paths stay on the server: no row sent or kept holds one that was not its last', async () => {
    const { convo, entry, ids: [a, r] } = await two();
    for (const id of [a, r]) { write(convo, id, 'first-written.md'); write(convo, id, `last-${id}.md`); }
    for (const id of [a, r]) end(convo, entry, id);
    said([`${both('Ash and Rowan', 'first-written.md')} ${SHELL}`]);
    const rows = [...sent.filter((m) => m.type === 'helpers_changed' && m._conversationId === convo).flatMap((m) => m.helpers).slice(-2), ...transcripts.loadTranscript(convo).find((t) => t.type === 'helpers').rows];
    assert.ok(rows.length === 4 && rows.every((row) => !JSON.stringify(row).includes('first-written.md')), JSON.stringify(rows));
  });
});

// ---------------------------------------------------------------------------
// A batch under a Codex lead, through the protocol client
// ---------------------------------------------------------------------------

describe('a batch under a Codex lead', () => {
  const LEAD = 'thread-lead';
  // Fern's turn with these helpers, each running a turn of its own, told to
  // the conversation's rows as the glue tells them.
  async function fern(...ids) {
    const convo = fresh();
    const turn = `turn-lead-${convo}`;
    const client = appserver.createCodexAppServer({ binPath: 'codex-not-started', log: () => {} });
    client.request = async (method) => (method === 'turn/start' ? { turn: { id: turn } } : {});
    client._writeLine = () => true;
    let answer;
    const ctl = { interrupt: () => new Promise((resolve) => { answer = resolve; }), steer: () => Promise.resolve({}), queue: () => {}, cancelled: () => false };
    const mark = helpers.transcriptMark(convo);
    const sub = client.startTurn(LEAD, 'start some helpers', { helpers: (kind, rec) => helpers.codexHelper(convo, 'fern', rec, kind, ctl) });
    await sub.started;
    const feed = (...msgs) => client._onData(msgs.map((m) => JSON.stringify(m) + '\n').join(''));
    const recorded = (id) => {
      const spec = { id: `act-${id}`, agentPath: `root/${id}`, agentThreadId: id, kind: 'started' };
      feed(P.subAgentActivityItem(LEAD, turn, spec, 'started'), P.subAgentActivityItem(LEAD, turn, spec, 'completed'));
    };
    const starts = (id) => feed(P.turnStarted(id, `turn-${id}`));
    for (const id of ids) { recorded(id); starts(id); }
    const changed = (id, paths, phase = 'completed') => feed(P.toolItem(phase, id, `turn-${id}`, { type: 'fileChange', id: `change-${++n}`, paths }));
    const ends = (id) => feed(P.turnCompleted(id, `turn-${id}`, 'completed'));
    const over = (status) => {
      feed(P.turnCompleted(LEAD, turn, status));
      transcripts.loadTranscript(convo).push({ role: 'agent', agent: 'fern', text: 'Fern is done.', timestamp: new Date().toISOString() });
      helpers.turnStored(convo, 'fern', mark, turn, status);
    };
    return { convo, feed, recorded, starts, changed, ends, over, answered: () => answer({}) };
  }

  test('each path of each file change is counted, named from the workspace when inside it, after Fern\'s reply and the record', async () => {
    const { convo, changed, ends, over } = await fern('rates', 'deck');
    changed('rates', [path.join(ws, 'docs', 'Rates.md'), 'Deck.md']);
    changed('rates', ['Notes.md']);
    changed('deck', ['Deck.md']);
    changed('deck', ['docs/Rates.md']);
    for (const id of ['rates', 'deck']) ends(id);
    said([], 'nothing yet: Fern\'s turn is open');
    over('completed');
    said([`${both('rates and deck', 'docs/Rates.md and Deck.md')} ${SHELL}`]);
    assert.deepStrictEqual(order(convo), ['go', 'Fern is done.', 'helpers', 'overlap']);
  });

  test('helpers her turn ended are named for it first', async () => {
    const { convo, changed, over } = await fern('rates', 'deck');
    for (const id of ['rates', 'deck']) changed(id, ['Deck.md']);
    over('failed');
    said([`${both('rates and deck', 'Deck.md')} ${SHELL}`]);
    assert.deepStrictEqual(order(convo), ['go', 'Fern is done.', 'helpers', 'delegation', 'overlap']);
  });

  test('a batch that waited for a Stop\'s answer past her turn\'s end has its line with its record', async () => {
    const { convo, changed, over, answered } = await fern('rates', 'deck');
    for (const id of ['rates', 'deck']) changed(id, ['Deck.md']);
    const entry = { interrupt: () => {}, _turnThreadId: LEAD };
    helpers.stopHelper(convo, 'rates', entry);
    over('completed');
    Object.assign(entry, { exited: true, _turnThreadId: null });
    said([], 'the Stop is not answered yet');
    answered();
    await new Promise((resolve) => setImmediate(resolve));
    said([`${both('rates and deck', 'Deck.md')} ${SHELL}`]);
    assert.deepStrictEqual(order(convo), ['go', 'Fern is done.', 'helpers', 'delegation', 'overlap']);
  });

  test('one helper changing a file twice, or a change that has only begun, is no overlap', async () => {
    const { changed, ends, over } = await fern('rates', 'deck');
    changed('rates', ['Deck.md']);
    changed('rates', ['Deck.md', 'Both.md']);
    changed('deck', ['Deck.md'], 'started');
    changed('deck', ['Both.md']);
    for (const id of ['rates', 'deck']) ends(id);
    over('completed');
    said([`${both('rates and deck', 'Both.md')} ${SHELL}`]);
  });

  test('a helper that changed a file and ended before Fern recorded it is named with one that changed it after', async () => {
    const { convo, recorded, starts, changed, ends, over } = await fern();
    starts('rates');
    changed('rates', [path.join(ws, 'Deck.md')]);
    ends('rates');
    recorded('rates');
    recorded('deck');
    starts('deck');
    changed('deck', ['Deck.md']);
    ends('deck');
    over('completed');
    said([`${both('rates and deck', 'Deck.md')} ${SHELL}`]);
    assert.deepStrictEqual(order(convo), ['go', 'Fern is done.', 'helpers', 'overlap']);
  });

  test('files changed before Fern recorded a helper are named in the order they were written, over its turns, not in the order it was recorded', async () => {
    const { recorded, starts, changed, ends, over } = await fern('deck');
    starts('rates');
    changed('rates', ['Second.md']);
    ends('rates');
    changed('deck', ['Third.md', 'Second.md', 'First.md']);
    starts('rates');
    changed('rates', ['First.md', 'Third.md']);
    recorded('rates');
    for (const id of ['rates', 'deck']) ends(id);
    over('completed');
    said([`${both('deck and rates', 'Second.md, Third.md and First.md')} ${SHELL}`]);
  });

  test('a file that upkeep or a helper\'s own helper changed before it reached Fern is never counted, beside one two helpers changed', async () => {
    const { feed, recorded, starts, changed, ends, over } = await fern('deck');
    for (const id of ['rates', 'upkeep', 'deeper']) { starts(id); changed(id, ['Deck.md']); }
    feed(P.subAgentThreadStarted('upkeep', { source: 'review' }));
    recorded('upkeep');
    recorded('deeper');
    feed(P.subAgentThreadStarted('deeper', { nickname: 'deeper', depth: 2 }));
    recorded('rates');
    changed('deck', ['Deck.md']);
    for (const id of ['rates', 'deck']) ends(id);
    over('completed');
    said([`${both('deck and rates', 'Deck.md')} ${SHELL}`]);
  });

  // Nothing is told of its end once it is recorded, so its line comes from the
  // start it is recorded with. One that completed as early has none.
  test('a helper that failed before Fern recorded it has one failure line, with its name and its error, after Fern\'s reply and the record', async () => {
    const { convo, feed, recorded, starts, ends, over } = await fern();
    const fails = (error) => feed(P.turnCompleted('h1', 'turn-h1', 'failed', { message: error }));
    feed(P.subAgentThreadStarted('h1', { nickname: 'rates' }));
    for (const id of ['h1', 'deck']) starts(id);
    fails('rate\n  limited');
    ends('deck');
    for (const id of ['h1', 'deck']) recorded(id);
    fails('told again');
    const lines = () => sent.filter((m) => m.type === 'system');
    assert.deepStrictEqual([stored, lines()], [[], []], 'nothing yet: Fern\'s turn is open');
    over('completed');
    const want = 'rates stopped before finishing\nCodex reported an error for rates: rate limited. Anything rates changed before stopping is still in your workspace.';
    assert.deepStrictEqual(stored, [{ convo, role: 'system', agent: null, text: want, type: 'delegation' }]);
    assert.deepStrictEqual(lines(), [{ type: 'system', subtype: 'delegate_stopped', _conversationId: convo, content: want }]);
    assert.deepStrictEqual(order(convo), ['go', 'Fern is done.', 'helpers', 'delegation']);
  });
});
