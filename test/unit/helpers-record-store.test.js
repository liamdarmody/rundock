'use strict';
// A BATCH OF HELPERS, KEPT ONCE IN THE CONVERSATION'S TRANSCRIPT.
//
// Once a lead's batch has ended, it is stored for the person as one entry,
// directly after the entry stored for the lead's turn that placed its calls,
// so a reopened conversation draws its folded panel where the panel sat. It
// is written once: when every row has ended, every completed row's report has
// arrived and that entry is known, or else when the request ends or the
// lead's process closes. Nothing in it is for an agent.
//
// Reached through the modules' own exports, never the server, so it writes
// nothing into the checkout: the only folder it makes is a temporary
// workspace, removed when the process ends.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const config = require('../../lib/config.js');
const transcripts = require('../../lib/store/transcripts.js');
const { writeConversations } = require('../../lib/store/persistence.js');
const { handleGetConversations } = require('../../lib/protocol/handlers/conversations.js');
const { makeWorkspace, agentFile } = require('../helpers/workspace.js');
const appserver = require('../../codex-appserver.js');
const fx = require('../fixtures/stream-json.js');
const P = require('../fixtures/codex-appserver-protocol.js');

const HELPERS = path.join(__dirname, '..', '..', 'lib', 'delegation', 'helpers.js');
// Each name is asserted before it is called, so a module without it fails on
// that assertion, never on a call that throws.
function names(...wanted) {
  const m = require(HELPERS);
  for (const name of wanted) assert.strictEqual(typeof m[name], 'function', `helpers.${name} is exported`);
  return m;
}
function append() {
  assert.strictEqual(typeof transcripts.appendHelpersRecord, 'function', 'transcripts.appendHelpersRecord is exported');
  return transcripts.appendHelpersRecord;
}

let ws;
let wasEnabled = false;
let prevDeps = null;
const used = new Set();
before(() => {
  ws = makeWorkspace({
    agents: {
      wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 1 }),
      fern: agentFile({ name: 'fern', displayName: 'Fern', role: 'Lead', order: 2, runtime: 'codex' }),
    },
    seenBefore: false,
  });
  config.setWorkspace(ws);
  const m = require(HELPERS);
  wasEnabled = m.HELPERS_ENABLED;
  m.HELPERS_ENABLED = true;
  prevDeps = m.wireHelpersDeps({ safeSend: () => {} });
});
after(() => {
  const m = require(HELPERS);
  for (const convo of used) m.leadClosed(convo, null);
  m.HELPERS_ENABLED = wasEnabled;
  if (prevDeps) m.wireHelpersDeps(prevDeps);
  config.setWorkspace(null);
});

let n = 0;
function fresh(entries = []) {
  const convo = String(1765000000000 + (++n));
  used.add(convo);
  transcripts.convoTranscripts.set(convo, entries);
  return convo;
}
const user = (text) => ({ role: 'user', agent: null, text, timestamp: new Date().toISOString() });
const said = (agent, text) => ({ role: 'agent', agent, text, timestamp: new Date().toISOString() });
const kinds = (convo) => transcripts.loadTranscript(convo).map((t) => (t.type === 'helpers' ? `helpers:${t.batch}` : t.text));
const recordsIn = (convo) => transcripts.loadTranscript(convo).filter((t) => t.type === 'helpers');
const ROWS = [{ agent: 'Explore', kind: 'builtin', role: null, task: 'Look', state: 'completed', file: null, report: 'Found it.', durationMs: 1000, tokens: 50, capped: false, firstBatch: false }];

describe('the record in the transcript', () => {
  test('a record goes directly after the entry it names, and after a record already there', () => {
    const add = append();
    const start = said('wren', 'Starting two.');
    const convo = fresh([user('go'), start, said('ash', 'Ash here.')]);
    add(convo, { agent: 'wren', batch: 'b1', runtime: 'claude', most: 2, rows: ROWS }, start);
    add(convo, { agent: 'wren', batch: 'b2', runtime: 'claude', most: 1, rows: ROWS }, start);
    assert.deepStrictEqual(kinds(convo), ['go', 'Starting two.', 'helpers:b1', 'helpers:b2', 'Ash here.']);
  });

  test('the entry is found by reference, never by its text: a copy of it puts the record at the end', () => {
    const add = append();
    const start = said('wren', 'Starting two.');
    const convo = fresh([user('go'), start, said('ash', 'Ash here.')]);
    add(convo, { agent: 'wren', batch: 'b1', runtime: 'claude', most: 1, rows: ROWS }, { ...start });
    assert.deepStrictEqual(kinds(convo), ['go', 'Starting two.', 'Ash here.', 'helpers:b1']);
  });

  test('with no entry named, the record goes at the end', () => {
    const add = append();
    const convo = fresh([user('go'), said('wren', 'Starting.')]);
    add(convo, { agent: 'wren', batch: 'b1', runtime: 'claude', most: 1, rows: ROWS }, null);
    assert.deepStrictEqual(kinds(convo), ['go', 'Starting.', 'helpers:b1']);
  });

  test('the record holds the lead, the batch, its runtime, its most at once and its rows, no text, and is saved as every entry is', () => {
    const add = append();
    const start = said('wren', 'Starting.');
    const convo = fresh([user('go'), start]);
    add(convo, { agent: 'wren', batch: 'b1', runtime: 'claude', most: 3, rows: ROWS }, start);
    const { timestamp, ...rest } = recordsIn(convo)[0];
    assert.deepStrictEqual(rest, { role: 'system', agent: 'wren', text: '', type: 'helpers', batch: 'b1', runtime: 'claude', most: 3, rows: ROWS });
    assert.ok(!Number.isNaN(Date.parse(timestamp)), 'stamped');
    const onDisk = JSON.parse(fs.readFileSync(path.join(transcripts.transcriptDir(), `${convo}.json`), 'utf-8'));
    assert.deepStrictEqual(onDisk.map((t) => t.type || null), [null, null, 'helpers']);
  });

  test('at the 1000-entry cap the second entry goes, and a record whose entry went with it is put at the end', () => {
    const add = append();
    const start = said('wren', 'Starting.');
    const filler = Array.from({ length: 998 }, (_, i) => said('ash', `turn ${i}`));
    const convo = fresh([user('go'), start, ...filler]);
    add(convo, { agent: 'wren', batch: 'b1', runtime: 'claude', most: 1, rows: ROWS }, start);
    const t = transcripts.loadTranscript(convo);
    assert.strictEqual(t.length, 1000);
    assert.ok(!t.includes(start), 'the cap dropped the entry');
    assert.strictEqual(t[t.length - 1].type, 'helpers', 'so the record is at the end');
  });

  test('a record whose rows aren\'t a list is not written', () => {
    const add = append();
    const convo = fresh([user('go')]);
    assert.strictEqual(add(convo, { agent: 'wren', batch: 'b1', runtime: 'claude', most: 1, rows: 'none' }, null), false);
    assert.deepStrictEqual(recordsIn(convo), []);
  });
});

// A lead's turn as the engine stores it: the mark, then the entry, then the
// turn stored.
function storeTurn(m, convo, lead, text, batch) {
  const mark = m.transcriptMark(convo);
  const entry = said(lead, text);
  if (text) transcripts.loadTranscript(convo).push(entry);
  m.turnStored(convo, lead, mark, batch);
  return entry;
}
const LEAD = { agentId: 'wren', process: null };
const call = (id, extra = {}) => ({ id, input: { subagent_type: 'Explore', description: `Part ${id}`, prompt: 'Look.', ...extra } });
async function start(m, convo, calls) {
  m.placeMessage(convo, LEAD, calls);
  await Promise.all(calls.map((c) => m.answerAgentRequest({ convoId: convo, askedBy: 'wren', data: { tool_use_id: c.id, tool_input: c.input } })));
  for (const c of calls) m.readTaskLine(convo, LEAD, fx.taskStarted({ taskId: `task_${c.id}`, toolUseId: c.id, subagentType: 'Explore' }));
}
const end = (m, convo, id, status = 'completed', extra = {}) => m.readTaskLine(convo, LEAD, fx.taskNotification({ taskId: `task_${id}`, toolUseId: id, status, ...extra }));
const report = (m, convo, id, text) => m.readLeadResult(convo, fx.leadToolResult(id, text));

describe('a batch is written once, where its panel sits', () => {
  test('a foreground batch is written at its turn\'s stored entry, once every row has ended and reported, and never again', async () => {
    const m = names('transcriptMark', 'turnStored', 'readLeadResult');
    const convo = fresh([user('two explorers')]);
    await start(m, convo, [call('f1'), call('f2')]);
    end(m, convo, 'f1'); report(m, convo, 'f1', 'One found.');
    end(m, convo, 'f2'); report(m, convo, 'f2', 'Two found.');
    assert.deepStrictEqual(recordsIn(convo), [], 'nothing before the turn is stored');
    storeTurn(m, convo, 'wren', 'Both reported.');
    m.requestEnded(convo);
    assert.deepStrictEqual(kinds(convo), ['two explorers', 'Both reported.', 'helpers:f1']);
    assert.deepStrictEqual(recordsIn(convo)[0].rows.map((r) => [r.state, r.report]), [['completed', 'One found.'], ['completed', 'Two found.']]);
  });

  test('a completed row whose report hasn\'t arrived holds the record until it does', async () => {
    const m = names('transcriptMark', 'turnStored', 'readLeadResult');
    const convo = fresh([user('one explorer')]);
    await start(m, convo, [call('r1')]);
    end(m, convo, 'r1');
    storeTurn(m, convo, 'wren', 'Started it.');
    assert.deepStrictEqual(recordsIn(convo), [], 'held for the report');
    report(m, convo, 'r1', 'Late report.');
    assert.deepStrictEqual(recordsIn(convo).map((r) => r.rows[0].report), ['Late report.']);
  });

  test('the request\'s end writes a batch whose report never came, with its report null', async () => {
    const m = names('transcriptMark', 'turnStored', 'readLeadResult');
    const convo = fresh([user('one explorer')]);
    await start(m, convo, [call('q1')]);
    end(m, convo, 'q1');
    storeTurn(m, convo, 'wren', 'Started it.');
    m.requestEnded(convo);
    assert.deepStrictEqual(recordsIn(convo).map((r) => r.rows[0].report), [null]);
  });

  test('a background batch is written when its last helper ends, after its starting entry and before the replies since', async () => {
    const m = names('transcriptMark', 'turnStored', 'readLeadResult');
    const convo = fresh([user('two in the background')]);
    const calls = [call('g1', { run_in_background: true }), call('g2', { run_in_background: true })];
    await start(m, convo, calls);
    for (const c of calls) report(m, convo, c.id, 'Async agent launched successfully.');
    storeTurn(m, convo, 'wren', 'Started two.');
    end(m, convo, 'g1', 'completed', { summary: 'First done.' });
    storeTurn(m, convo, 'wren', 'One reported.');
    assert.deepStrictEqual(recordsIn(convo), [], 'one still runs');
    end(m, convo, 'g2', 'completed', { summary: 'Second done.' });
    storeTurn(m, convo, 'wren', 'Both reported.');
    m.requestEnded(convo);
    assert.deepStrictEqual(kinds(convo), ['two in the background', 'Started two.', 'helpers:g1', 'One reported.', 'Both reported.']);
    assert.deepStrictEqual(recordsIn(convo)[0].rows.map((r) => r.report), ['First done.', 'Second done.']);
  });

  // The rows of each helpers_changed sent for a conversation, while `run` runs.
  async function sentWhile(m, convo, run) {
    const sent = [];
    const prev = m.wireHelpersDeps({ safeSend: (s) => { const msg = JSON.parse(s); if (msg.type === 'helpers_changed' && msg._conversationId === convo) sent.push(msg.helpers); } });
    try { await run(sent); } finally { m.wireHelpersDeps(prev); }
  }
  const left = (row) => [row.state, row.report, row.durationMs, row.tokens];
  // A row ended by the line that says its task's state changed, as Claude Code
  // writes it: the state inside `patch`, with no summary and no counts.
  const updated = (m, convo, id, status) => m.readTaskLine(convo, LEAD, { type: 'system', subtype: 'task_updated', task_id: `task_${id}`, patch: { status } });
  const USAGE = { total_tokens: 12410, tool_uses: 3, duration_ms: 70000 };

  test('a background helper ended by a task_updated line has its report, time and tokens once its task_notification follows, and its batch is kept only then, once', async () => {
    const m = names('transcriptMark', 'turnStored', 'readLeadResult', 'wireHelpersDeps');
    const convo = fresh([user('one in the background')]);
    await sentWhile(m, convo, async (sent) => {
      await start(m, convo, [call('u1', { run_in_background: true })]);
      report(m, convo, 'u1', 'Async agent launched successfully.');
      storeTurn(m, convo, 'wren', 'Started one.');
      updated(m, convo, 'u1', 'completed');
      const [state, words, , tokens] = left(sent[sent.length - 1][0]);
      assert.deepStrictEqual([state, words, tokens], ['completed', null, null], 'ended, with nothing reported yet');
      assert.deepStrictEqual(recordsIn(convo), [], 'and not kept yet');
      const before = sent.length;
      end(m, convo, 'u1', 'completed', { summary: 'The config is in lib.', usage: USAGE });
      assert.deepStrictEqual(sent.slice(before).map((rows) => rows.map(left)), [[['completed', 'The config is in lib.', 70000, 12410]]], 'the next rows sent carry what it brought');
      assert.deepStrictEqual(recordsIn(convo).map((r) => r.rows.map(left)), [[['completed', 'The config is in lib.', 70000, 12410]]], 'and so does the kept batch');
      end(m, convo, 'u1', 'completed', { summary: 'The config is in lib.', usage: USAGE });
      m.requestEnded(convo);
      assert.deepStrictEqual(kinds(convo), ['one in the background', 'Started one.', 'helpers:u1'], 'kept once');
    });
  });

  test('a foreground helper ended by a task_updated line keeps its tool_result as its report, and has its time and tokens once its task_notification follows', async () => {
    const m = names('transcriptMark', 'turnStored', 'readLeadResult', 'wireHelpersDeps');
    const convo = fresh([user('one explorer')]);
    await sentWhile(m, convo, async (sent) => {
      await start(m, convo, [call('v1')]);
      updated(m, convo, 'v1', 'completed');
      report(m, convo, 'v1', 'Found it in lib.');
      const before = sent.length;
      end(m, convo, 'v1', 'completed', { summary: 'Look around completed', usage: USAGE });
      assert.deepStrictEqual(sent.slice(before).map((rows) => rows.map(left)), [[['completed', 'Found it in lib.', 70000, 12410]]]);
      storeTurn(m, convo, 'wren', 'It is in lib.');
      m.requestEnded(convo);
      assert.deepStrictEqual(recordsIn(convo).map((r) => r.rows.map(left)), [[['completed', 'Found it in lib.', 70000, 12410]]]);
    });
  });

  test('a lead that closes mid-batch writes one record, its rows as they ended', async () => {
    const m = names('transcriptMark', 'turnStored', 'readLeadResult');
    const convo = fresh([user('two explorers')]);
    await start(m, convo, [call('k1'), call('k2')]);
    storeTurn(m, convo, 'wren', 'Started two.');
    end(m, convo, 'k1'); report(m, convo, 'k1', 'Done here.');
    m.leadClosed(convo, null);
    m.leadClosed(convo, null);
    assert.deepStrictEqual(recordsIn(convo).map((r) => r.rows.map((x) => x.state)), [['completed', 'killed']]);
    assert.deepStrictEqual(kinds(convo), ['two explorers', 'Started two.', 'helpers:k1']);
  });

  test('a batch that can\'t be kept never stops the close: its rows end and its run is over', async () => {
    const m = names('transcriptMark', 'turnStored', 'readLeadResult');
    const convo = fresh([user('one explorer')]);
    await start(m, convo, [call('x1')]);
    storeTurn(m, convo, 'wren', 'Started one.');
    const { appendHelpersRecord } = transcripts;
    const tried = [];
    transcripts.appendHelpersRecord = (id, kept) => { tried.push(kept.batch); throw new Error('the disk is full'); };
    try { m.leadClosed(convo, null); } finally { transcripts.appendHelpersRecord = appendHelpersRecord; }
    assert.deepStrictEqual([tried, m.helperRows(convo), m.runningCount(convo)], [['x1'], [], 0]);
  });

  test('two batches in one request are two records, each after its own entry', async () => {
    const m = names('transcriptMark', 'turnStored', 'readLeadResult');
    const convo = fresh([user('two batches')]);
    await start(m, convo, [call('a1', { run_in_background: true })]);
    storeTurn(m, convo, 'wren', 'First batch.');
    await start(m, convo, [call('b1', { run_in_background: true })]);
    storeTurn(m, convo, 'wren', 'Second batch.');
    end(m, convo, 'b1', 'completed', { summary: 'B.' });
    end(m, convo, 'a1', 'completed', { summary: 'A.' });
    storeTurn(m, convo, 'wren', 'All in.');
    m.requestEnded(convo);
    assert.deepStrictEqual(kinds(convo), ['two batches', 'First batch.', 'helpers:a1', 'Second batch.', 'helpers:b1', 'All in.']);
  });

  test('a turn that stored no entry puts its batch at the end', async () => {
    const m = names('transcriptMark', 'turnStored', 'readLeadResult');
    const convo = fresh([user('quiet lead'), said('ash', 'Ash said this.')]);
    await start(m, convo, [call('s1')]);
    end(m, convo, 's1'); report(m, convo, 's1', 'Found.');
    storeTurn(m, convo, 'wren', '');
    assert.deepStrictEqual(kinds(convo), ['quiet lead', 'Ash said this.', 'helpers:s1']);
  });

  test('a Codex batch is written once its helpers end, after the turn that started it, with runtime codex', () => {
    const m = names('transcriptMark', 'turnStored', 'codexHelper');
    const convo = fresh([user('fern, rates')]);
    const ctl = { interrupt: () => {}, steer: () => {}, queue: () => {} };
    const rec = { threadId: 'th-1', leadTurnId: 'turn-1', name: 'rates', role: 'worker', state: 'running', turnId: 'ht-1', step: null, file: null, capped: false, report: null, tokens: null, durationMs: null };
    m.codexHelper(convo, 'fern', rec, 'start', ctl);
    storeTurn(m, convo, 'fern', 'Fern started rates.', 'turn-1');
    assert.deepStrictEqual(recordsIn(convo), [], 'rates still runs');
    transcripts.loadTranscript(convo).push(said('fern', 'A later reply.'));
    Object.assign(rec, { state: 'completed', report: 'Flat.', tokens: 8200, durationMs: 4000 });
    m.codexHelper(convo, 'fern', rec, 'end', ctl);
    m.codexHelper(convo, 'fern', rec, 'update', ctl);
    const records = recordsIn(convo);
    assert.deepStrictEqual(records.map((r) => [r.agent, r.batch, r.runtime]), [['fern', 'turn-1', 'codex']]);
    assert.deepStrictEqual(records[0].rows, [{ agent: 'rates', kind: 'codex', role: 'worker', task: null, state: 'completed', file: null, report: 'Flat.', durationMs: 4000, tokens: 8200, capped: false, firstBatch: records[0].rows[0].firstBatch }]);
    assert.deepStrictEqual(kinds(convo), ['fern, rates', 'Fern started rates.', 'helpers:turn-1', 'A later reply.']);
  });

  // Fern's turn on the runtime client itself, its transport replaced, with
  // each helper told to the conversation's rows as the server tells them.
  async function fernTurn(m, convo) {
    const server = appserver.createCodexAppServer({ binPath: 'codex-not-started', log: () => {} });
    server.request = async (method) => (method === 'turn/start' ? { turn: { id: 'turn-fern' } } : {});
    server._writeLine = () => true;
    const ctl = { interrupt: () => {}, steer: () => {}, queue: () => {} };
    const sub = server.startTurn('thread-fern', 'rates', { helpers: (kind, rec) => m.codexHelper(convo, 'fern', rec, kind, ctl) });
    await sub.started;
    const feed = (...msgs) => server._onData(msgs.map((msg) => JSON.stringify(msg) + '\n').join(''));
    const activity = (kind = 'started', id = 'act-rates') => feed(P.subAgentActivityItem('thread-fern', 'turn-fern', { id, agentPath: 'root/rates', agentThreadId: 'th-rates', kind }));
    const ended = (durationMs, turnId = 'ht-1') => {
      const msg = P.turnCompleted('th-rates', turnId);
      if (durationMs === undefined) delete msg.params.turn.durationMs;
      else msg.params.turn.durationMs = durationMs;
      feed(msg);
    };
    const worked = (turnId = 'ht-1') => feed(P.turnStarted('th-rates', turnId),
      P.itemCompletedAgentMessage('th-rates', turnId, 'hm-1', 'Rates are flat.'),
      P.tokenUsageUpdated('th-rates', turnId, { inputTokens: 8000, outputTokens: 200 }));
    return { feed, activity, ended, worked };
  }
  const rowLeft = (row) => [row.state, row.report, row.durationMs, row.tokens];
  const onlyRow = (m, convo) => { const rows = m.helperRows(convo); assert.strictEqual(rows.length, 1, 'one row'); return rowLeft(rows[0]); };

  test('a Codex helper that ended before its lead recorded it has its report, its turn\'s time and its tokens on its row and in the kept batch', async () => {
    const m = names('transcriptMark', 'turnStored', 'codexHelper');
    const convo = fresh([user('fern, rates')]);
    const fern = await fernTurn(m, convo);
    fern.worked();
    fern.ended(4000);
    fern.activity();
    assert.deepStrictEqual(onlyRow(m, convo), ['completed', 'Rates are flat.', 4000, 8200]);
    storeTurn(m, convo, 'fern', 'Fern started rates.', 'turn-fern');
    assert.deepStrictEqual(recordsIn(convo).map((r) => r.rows.map(rowLeft)), [[['completed', 'Rates are flat.', 4000, 8200]]]);
  });

  test('a Codex helper whose message arrived before its lead recorded it, and which ends after, has its report, its turn\'s time and its tokens on its row and in the kept batch', async () => {
    const m = names('transcriptMark', 'turnStored', 'codexHelper');
    const convo = fresh([user('fern, rates')]);
    const fern = await fernTurn(m, convo);
    fern.worked();
    fern.activity();
    assert.strictEqual(onlyRow(m, convo)[0], 'running');
    fern.ended(4000);
    assert.deepStrictEqual(onlyRow(m, convo), ['completed', 'Rates are flat.', 4000, 8200]);
    storeTurn(m, convo, 'fern', 'Fern started rates.', 'turn-fern');
    assert.deepStrictEqual(recordsIn(convo).map((r) => r.rows.map(rowLeft)), [[['completed', 'Rates are flat.', 4000, 8200]]]);
  });

  test('a Codex helper that ended before its lead recorded it, its turn\'s end carrying no time, has none: never the clock from when it was recorded', async () => {
    const m = names('transcriptMark', 'turnStored', 'codexHelper');
    const convo = fresh([user('fern, rates')]);
    const fern = await fernTurn(m, convo);
    fern.worked();
    fern.ended(undefined);
    fern.activity();
    assert.deepStrictEqual(onlyRow(m, convo), ['completed', 'Rates are flat.', null, 8200]);
    storeTurn(m, convo, 'fern', 'Fern started rates.', 'turn-fern');
    assert.deepStrictEqual(recordsIn(convo).map((r) => r.rows.map(rowLeft)), [[['completed', 'Rates are flat.', null, 8200]]]);
  });

  test('a Codex helper given more work, whose new turn ends with no time from its turn, is timed by the clock from that new start, never by its earlier turn', async (t) => {
    const m = names('codexHelper');
    let now = 1765000000000;
    t.mock.method(Date, 'now', () => now);
    const convo = fresh([user('fern, rates')]);
    const fern = await fernTurn(m, convo);
    fern.activity();
    fern.worked();
    now += 4000;
    fern.ended(4000);
    assert.strictEqual(onlyRow(m, convo)[2], 4000);
    now += 60000;
    fern.feed(P.turnStarted('th-rates', 'ht-2'));
    assert.strictEqual(onlyRow(m, convo)[0], 'running');
    now += 2500;
    fern.activity('interrupted', 'act-stop');
    assert.deepStrictEqual(onlyRow(m, convo), ['killed', 'Rates are flat.', 2500, 8200]);
  });

  // By design this passes before records existed too: the preview reads the
  // last agent entry with text, which a record never is. Its sibling, "a
  // record goes directly after the entry it names, and after a record already
  // there", builds the same transcript through appendHelpersRecord and fails
  // there.
  test('the conversation list\'s preview is the lead\'s last words, never a record after them', () => {
    const convo = fresh([user('go'), said('wren', 'The last words.'), { role: 'system', agent: 'wren', text: 'RECORD WORDS', type: 'helpers', batch: 'b1', runtime: 'claude', most: 1, rows: ROWS }]);
    writeConversations([{ id: convo, sessionId: 'session-1', title: 'Go', agentId: 'wren', createdAt: new Date().toISOString() }]);
    const out = [];
    handleGetConversations({ processes: new Map(), store: { countConversationMessages: () => 0 } }, { send: (s) => out.push(JSON.parse(s)) }, {});
    const listed = out[0].conversations.find((c) => c.id === convo);
    assert.deepStrictEqual([listed.lastAgentId, listed.lastMessagePreview], ['wren', 'The last words.']);
  });
});
