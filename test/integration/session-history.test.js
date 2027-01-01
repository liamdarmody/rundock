'use strict';
// Characterisation: the get_session_history WS handler, pinned as it behaves
// today, before it moves out of server.js.
//
// The handler has two modes. With `sessionIds`, it merges JSONL content from
// every session the conversation touched, using the Rundock transcript as the
// ordering and attribution authority (JSONL sessions group messages
// per-process and reorder across agents). Without `sessionIds`, it falls back
// to reading a single session directly. These tests seed both sources on disk
// exactly where production reads them: session JSONL under
// $HOME/.claude/projects/<workspace-hash>/, transcripts under
// .rundock/transcripts/.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const h = require('../helpers/harness.js');

let client;
let sessionsDir;

function writeSession(sessionId, entries) {
  fs.mkdirSync(sessionsDir, { recursive: true });
  const lines = entries.map(e => JSON.stringify(e)).join('\n') + '\n';
  fs.writeFileSync(path.join(sessionsDir, `${sessionId}.jsonl`), lines);
}

function userLine(content, timestamp) {
  return { type: 'user', message: { role: 'user', content }, timestamp: timestamp || null };
}

function assistantLine(text, timestamp) {
  return { message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: timestamp || null };
}

function toolLine(name, timestamp) {
  return { message: { role: 'assistant', content: [{ type: 'tool_use', name, input: {} }] }, timestamp: timestamp || null };
}

function toolResultLine(text, timestamp) {
  // Shaped as Claude Code writes it: user role, ARRAY content. The parser
  // admits user entries only when their content is a string, so these never
  // reach the merge pool. The regression test below includes them anyway, so
  // that if that filter is ever relaxed the absorption walk does not silently
  // start stopping at the first tool result and lose the rest of the turn.
  return { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: text }] }, timestamp: timestamp || null };
}

function writeTranscript(convoId, entries) {
  const dir = path.join(h.workspaceDir, '.rundock', 'transcripts');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${convoId}.json`), JSON.stringify(entries, null, 2));
}

function getHistory(msg, label) {
  const since = client.messages.length;
  client.send({ type: 'get_session_history', ...msg });
  return client.waitFor(
    m => m.type === 'session_history' && m.conversationId === msg.conversationId,
    { since, label: label || `session_history for ${msg.conversationId}` }
  ).then(r => r.msg);
}

before(async () => {
  await h.boot();
  client = await h.connect();
  // Production derives the JSONL directory name from the workspace path with
  // slashes turned into dashes. Pin that derivation by using it.
  sessionsDir = path.join(process.env.HOME, '.claude', 'projects', h.workspaceDir.replace(/\//g, '-'));
});
after(async () => h.shutdown());

describe('get_session_history: multi-session merge', () => {
  test('the transcript orders and attributes; JSONL supplies full content', async () => {
    const convoId = 'sh-merge-1';
    // Orchestrator session: greeted, then routed.
    writeSession('sess-orch-1', [
      userLine('Hello there team', '2026-08-11T10:00:00Z'),
      assistantLine('Routing you to the specialist for this request', '2026-08-11T10:00:05Z'),
    ]);
    // Specialist session: the transcript stores only a prefix of this reply;
    // the JSONL carries the full text, and the merge must prefer it.
    const fullReply = 'Here is the draft you asked for, complete with the long tail of content that the transcript truncated away.';
    writeSession('sess-spec-1', [
      assistantLine(fullReply, '2026-08-11T10:01:00Z'),
    ]);
    writeTranscript(convoId, [
      { role: 'user', text: 'Hello there team', timestamp: '2026-08-11T10:00:00Z' },
      { role: 'agent', agent: 'chief-of-staff', text: 'Routing you to the specialist for this request', timestamp: '2026-08-11T10:00:05Z' },
      { role: 'agent', agent: 'wren', text: 'Here is the draft you asked for, complete with the long', timestamp: '2026-08-11T10:01:00Z' },
    ]);

    const res = await getHistory({
      conversationId: convoId,
      sessionIds: [{ sessionId: 'sess-orch-1' }, { sessionId: 'sess-spec-1' }],
    });

    assert.strictEqual(res.totalCount, 3);
    assert.strictEqual(res.hasMore, false);
    assert.deepStrictEqual(res.messages.map(m => [m.role, m.agentId]), [
      ['user', null],
      ['assistant', 'chief-of-staff'],
      ['assistant', 'wren'],
    ]);
    // Full JSONL content won over the transcript's truncated prefix.
    assert.strictEqual(res.messages[2].content, fullReply);
  });

  test('routing entries pass through typed, so the client can draw the divider without a bubble', async () => {
    const convoId = 'sh-routing-1';
    writeSession('sess-routing-1', [userLine('Route this please', null)]);
    writeTranscript(convoId, [
      { role: 'user', text: 'Route this please' },
      { role: 'agent', agent: 'chief-of-staff', text: '', type: 'routing', timestamp: '2026-08-11T11:00:00Z' },
      { role: 'agent', agent: 'wren', text: 'Specialist reporting in' },
    ]);

    const res = await getHistory({ conversationId: convoId, sessionIds: [{ sessionId: 'sess-routing-1' }] });

    const routing = res.messages.find(m => m.type === 'routing');
    assert.ok(routing, 'routing entry present in merged history');
    assert.strictEqual(routing.role, 'assistant');
    assert.strictEqual(routing.agentId, 'chief-of-staff');
    // The specialist turn had no JSONL match: transcript text is used rather
    // than the turn being dropped.
    assert.strictEqual(res.messages.at(-1).content, 'Specialist reporting in');
  });

  test('a JSONL reply shorter than its transcript entry still matches (prefix containment runs both ways)', async () => {
    const convoId = 'sh-shortmatch-1';
    // The transcript entry carries trailing text the JSONL does not (e.g. the
    // transcript writer appended tool summaries after the prose).
    writeSession('sess-shortmatch-1', [assistantLine('Short answer', null)]);
    writeTranscript(convoId, [
      { role: 'agent', agent: 'chief-of-staff', text: 'Short answer with trailing transcript-only text appended after the prose' },
    ]);

    const res = await getHistory({ conversationId: convoId, sessionIds: [{ sessionId: 'sess-shortmatch-1' }] });

    assert.strictEqual(res.messages.length, 1);
    assert.strictEqual(res.messages[0].content, 'Short answer');
    assert.strictEqual(res.messages[0].agentId, 'chief-of-staff');
  });

  test('repeated user messages in the transcript collapse to one bubble', async () => {
    const convoId = 'sh-dedup-1';
    writeSession('sess-dedup-1', [userLine('Say that again', null)]);
    // A resume replays the user message into the transcript twice.
    writeTranscript(convoId, [
      { role: 'user', text: 'Say that again' },
      { role: 'user', text: 'Say that again' },
      { role: 'agent', agent: 'chief-of-staff', text: 'Only once, though' },
    ]);

    const res = await getHistory({ conversationId: convoId, sessionIds: [{ sessionId: 'sess-dedup-1' }] });

    assert.strictEqual(res.messages.filter(m => m.role === 'user').length, 1);
    assert.strictEqual(res.totalCount, 2);
  });

  test('internal injection messages never become bubbles: briefs, system markers, resume ghosts', async () => {
    const convoId = 'sh-filter-1';
    writeSession('sess-filter-1', [
      userLine('[DELEGATION BRIEF] internal handoff payload', null),
      userLine('[SYSTEM: scope return] internal marker', null),
      userLine('CONVERSATION SO FAR: transcript replay', null),
      assistantLine('No response requested.', null),
      userLine('The one real user message', null),
      assistantLine('The one real reply', null),
    ]);

    // No transcript: the JSONL pool IS the history, so the pool filters are
    // observable directly.
    const res = await getHistory({ conversationId: convoId, sessionIds: [{ sessionId: 'sess-filter-1' }] });

    assert.deepStrictEqual(res.messages.map(m => m.content), [
      'The one real user message',
      'The one real reply',
    ]);
    assert.strictEqual(res.totalCount, 2);
  });

  test('pagination slices from the end: limit and offset window the merged history', async () => {
    const convoId = 'sh-page-1';
    const entries = [];
    for (let i = 1; i <= 6; i++) entries.push(userLine(`Message number ${i}`, null));
    writeSession('sess-page-1', entries);

    const page1 = await getHistory({ conversationId: convoId, sessionIds: [{ sessionId: 'sess-page-1' }], limit: 2 });
    assert.deepStrictEqual(page1.messages.map(m => m.content), ['Message number 5', 'Message number 6']);
    assert.strictEqual(page1.totalCount, 6);
    assert.strictEqual(page1.hasMore, true);

    const page2 = await getHistory({ conversationId: convoId, sessionIds: [{ sessionId: 'sess-page-1' }], limit: 2, offset: 2 });
    assert.deepStrictEqual(page2.messages.map(m => m.content), ['Message number 3', 'Message number 4']);

    const lastPage = await getHistory({ conversationId: convoId, sessionIds: [{ sessionId: 'sess-page-1' }], limit: 2, offset: 4 });
    assert.deepStrictEqual(lastPage.messages.map(m => m.content), ['Message number 1', 'Message number 2']);
    assert.strictEqual(lastPage.hasMore, false);
  });

  test('a missing session file degrades to the transcript, not an error', async () => {
    const convoId = 'sh-missing-1';
    writeTranscript(convoId, [
      { role: 'user', text: 'Anyone home' },
      { role: 'agent', agent: 'chief-of-staff', text: 'Recovered from the transcript alone' },
    ]);

    const res = await getHistory({ conversationId: convoId, sessionIds: [{ sessionId: 'sess-does-not-exist' }] });

    assert.deepStrictEqual(res.messages.map(m => m.content), [
      'Anyone home',
      'Recovered from the transcript alone',
    ]);
  });

  test('every text block of a multi-block turn survives a relaunch', async () => {
    // The shape from the field report: text, tool, text, tool, text. It renders
    // in full while live and, before this was fixed, collapsed to its opening
    // line on reload. The session file kept every block; the rebuild claimed
    // one of them per turn and silently dropped the rest, so the final summary,
    // usually the most valuable part of a long turn, vanished from view.
    const convoId = 'sh-multiblock-1';
    const first = 'Let me gather the actual clutter before prescribing anything.';
    const second = 'Now checking what the settings file already carries.';
    const third = "I've done everything that was safe to do without your input. "
      + 'Here is the summary and what I recommend next, which is the part worth keeping.';

    writeSession('sess-multi-1', [
      userLine('Please tidy this workspace', '2026-08-13T09:00:00Z'),
      assistantLine(first, '2026-08-13T09:00:10Z'),
      toolLine('Read', '2026-08-13T09:00:11Z'),
      toolResultLine('file contents here', '2026-08-13T09:00:12Z'),
      assistantLine(second, '2026-08-13T09:00:20Z'),
      toolLine('Edit', '2026-08-13T09:00:21Z'),
      toolResultLine('edit applied', '2026-08-13T09:00:22Z'),
      assistantLine(third, '2026-08-13T09:00:30Z'),
    ]);
    // One transcript entry per TURN, holding the turn's whole text, which is
    // what the accumulator in the delegation engine produces.
    writeTranscript(convoId, [
      { role: 'user', text: 'Please tidy this workspace', timestamp: '2026-08-13T09:00:00Z' },
      { role: 'agent', agent: 'dev', text: first + second + third, timestamp: '2026-08-13T09:00:30Z' },
    ]);

    const res = await getHistory({
      conversationId: convoId,
      sessionIds: [{ sessionId: 'sess-multi-1' }],
    });

    assert.strictEqual(res.messages.length, 2, 'one user turn and one agent turn');
    const agentMsg = res.messages[1];
    assert.strictEqual(agentMsg.role, 'assistant');
    for (const [label, block] of [['first', first], ['second', second], ['final', third]]) {
      assert.ok(agentMsg.content.includes(block), `the ${label} block is shown`);
    }
    // Order matters as much as presence: a summary shown before the work that
    // produced it would read as nonsense.
    assert.ok(agentMsg.content.indexOf(first) < agentMsg.content.indexOf(second));
    assert.ok(agentMsg.content.indexOf(second) < agentMsg.content.indexOf(third));
  });

  test('a following agent whose opening repeats an earlier phrase stays separate', async () => {
    // The sharp case for the absorption rule. Agents sharing a house style
    // reuse phrases, so a second agent's short reply can legitimately open
    // with words that already appear inside the first agent's turn. A rule
    // that asked only whether the text appears ANYWHERE in the turn would
    // absorb it and attribute one agent's words to another. Requiring each
    // stretch to appear AFTER the previous one is what prevents that.
    const convoId = 'sh-multiblock-3';
    const shared = 'Here is the summary worth keeping.';
    writeSession('sess-echo', [
      userLine('Both of you report back', '2026-08-13T11:00:00Z'),
      assistantLine(`${shared} That was the first agent talking.`, '2026-08-13T11:00:05Z'),
      assistantLine(shared, '2026-08-13T11:00:10Z'),
    ]);
    writeTranscript(convoId, [
      { role: 'user', text: 'Both of you report back', timestamp: '2026-08-13T11:00:00Z' },
      { role: 'agent', agent: 'cos', text: `${shared} That was the first agent talking.`, timestamp: '2026-08-13T11:00:05Z' },
      { role: 'agent', agent: 'wren', text: shared, timestamp: '2026-08-13T11:00:10Z' },
    ]);

    const res = await getHistory({
      conversationId: convoId,
      sessionIds: [{ sessionId: 'sess-echo' }],
    });

    assert.strictEqual(res.messages.length, 3, 'the echoed reply is its own turn');
    assert.deepStrictEqual(res.messages.map(m => m.agentId), [null, 'cos', 'wren']);
    assert.strictEqual(res.messages[1].content, `${shared} That was the first agent talking.`,
      "the first agent's bubble is exactly its own turn, with nothing absorbed");
    assert.strictEqual(res.messages[2].content, shared);
  });

  test('an echo occurring late in the first turn still leaves the reply separate', async () => {
    // Sharper than the case above, and the one that decides how far the walk
    // advances after a match. Here the repeated phrase sits well past the
    // sixty characters used to recognise a stretch, so a walk that stepped
    // forward only by that head would still be inside the first agent's text
    // and would match the echo there, absorbing a reply that belongs to
    // someone else. Stepping past the whole stretch is what rules it out.
    const convoId = 'sh-multiblock-4';
    const echoed = 'and that is the recommendation I would make here.';
    const firstTurn = 'Opening remarks that comfortably exceed the sixty characters used to '
      + `recognise a stretch, followed by the phrase in question, ${echoed} Then a further `
      + 'sentence so the echo is not at the end either.';
    writeSession('sess-late-echo', [
      userLine('Both of you weigh in', '2026-08-13T12:00:00Z'),
      assistantLine(firstTurn, '2026-08-13T12:00:05Z'),
      assistantLine(echoed, '2026-08-13T12:00:10Z'),
    ]);
    writeTranscript(convoId, [
      { role: 'user', text: 'Both of you weigh in', timestamp: '2026-08-13T12:00:00Z' },
      { role: 'agent', agent: 'cos', text: firstTurn, timestamp: '2026-08-13T12:00:05Z' },
      { role: 'agent', agent: 'wren', text: echoed, timestamp: '2026-08-13T12:00:10Z' },
    ]);

    const res = await getHistory({
      conversationId: convoId,
      sessionIds: [{ sessionId: 'sess-late-echo' }],
    });

    assert.strictEqual(res.messages.length, 3);
    assert.deepStrictEqual(res.messages.map(m => m.agentId), [null, 'cos', 'wren']);
    assert.strictEqual(res.messages[1].content, firstTurn, 'nothing absorbed into the first turn');
    assert.strictEqual(res.messages[2].content, echoed);
    // Present once as its own turn, not duplicated into the bubble before it.
    const occurrences = res.messages.filter(m => m.content === echoed).length;
    assert.strictEqual(occurrences, 1, 'the reply appears exactly once');
  });

  test('a following agent turn is not swallowed into the one before it', async () => {
    // The guard on the change above. Two agents replying in sequence with no
    // user message between them is ordinary, and absorbing every assistant
    // entry up to the next user message would merge them into one bubble and
    // misattribute the second agent's words to the first.
    const convoId = 'sh-multiblock-2';
    writeSession('sess-two-agents', [
      userLine('Who can help', '2026-08-13T10:00:00Z'),
      assistantLine('Routing you to the specialist now', '2026-08-13T10:00:05Z'),
      assistantLine('Specialist here, this is my own separate answer', '2026-08-13T10:00:10Z'),
    ]);
    writeTranscript(convoId, [
      { role: 'user', text: 'Who can help', timestamp: '2026-08-13T10:00:00Z' },
      { role: 'agent', agent: 'cos', text: 'Routing you to the specialist now', timestamp: '2026-08-13T10:00:05Z' },
      { role: 'agent', agent: 'wren', text: 'Specialist here, this is my own separate answer', timestamp: '2026-08-13T10:00:10Z' },
    ]);

    const res = await getHistory({
      conversationId: convoId,
      sessionIds: [{ sessionId: 'sess-two-agents' }],
    });

    assert.strictEqual(res.messages.length, 3, 'the two agent turns stay separate');
    assert.deepStrictEqual(res.messages.map(m => m.agentId), [null, 'cos', 'wren']);
    assert.ok(!res.messages[1].content.includes('Specialist here'),
      "the first agent's bubble did not absorb the second agent's reply");
  });

});

describe('get_session_history: a new turn after history only the session file holds', () => {
  test('the earlier history stays in view after a real turn, and search still finds it', async () => {
    // Imported, seeded, or older than transcripts: the conversation's history
    // is in its session file and there is no transcript. A real chat turn then
    // goes through the server, which starts the transcript with it. Before the
    // fix, history read back showed that turn alone.
    const convoId = 'sh-earlier-1';
    const sessionId = 'sess-earlier-1';
    writeSession(sessionId, [
      userLine('Who is the launch plan for?', '2026-01-05T09:00:00.000Z'),
      assistantLine('The audience is small teams moving off spreadsheets.', '2026-01-05T09:00:20.000Z'),
      userLine('Draft the timing section.', '2026-01-05T09:05:00.000Z'),
      assistantLine('Here is the timing section, in three phases.', '2026-01-05T09:05:40.000Z'),
    ]);
    const sessionIds = [{ sessionId, agentId: 'lead-designer' }];
    client.send({ type: 'save_conversation', conversation: { id: convoId, agentId: 'lead-designer', title: 'Imported plan', sessionId, sessionIds } });
    // A resumed spawn names no agent, so the rule matches on the prompt.
    h.writeScenario([{ match: { promptIncludes: 'channels section' }, turn: [{ text: 'Channels: email first, then the forum.' }] }]);

    client.send({ type: 'chat', conversationId: convoId, agent: 'lead-designer', content: 'Now the channels section.', sessionId });
    await client.waitForEvent('system', 'done', convoId);
    const transcript = JSON.parse(fs.readFileSync(path.join(h.workspaceDir, '.rundock', 'transcripts', `${convoId}.json`), 'utf-8'));
    assert.deepStrictEqual(transcript.map((t) => [t.role, t.agent]), [['user', 'user'], ['agent', 'lead-designer']],
      'the turn started a transcript, as it does for any conversation');
    // The resumed session file gains the turn's lines, as Claude Code writes
    // them; the stub claude keeps no session file when resuming.
    fs.appendFileSync(path.join(sessionsDir, `${sessionId}.jsonl`), [
      userLine('Now the channels section.', new Date().toISOString()),
      assistantLine('Channels: email first, then the forum.', new Date(Date.now() + 5).toISOString()),
    ].map((e) => JSON.stringify(e)).join('\n') + '\n');

    const res = await getHistory({ conversationId: convoId, sessionIds });
    assert.deepStrictEqual(res.messages.map((m) => m.content), [
      'Who is the launch plan for?',
      'The audience is small teams moving off spreadsheets.',
      'Draft the timing section.',
      'Here is the timing section, in three phases.',
      'Now the channels section.',
      'Channels: email first, then the forum.',
    ]);
    assert.strictEqual(res.messages.at(-1).agentId, 'lead-designer');
    assert.strictEqual(res.totalCount, 6);

    // Search reads the session files, never the transcript, and a turn only
    // adds to what it has read: the earlier message is still found.
    const since = client.messages.length;
    client.send({ type: 'search_conversations', query: 'spreadsheets' });
    const { msg: found } = await client.waitFor((m) => m.type === 'search_results' && m.query === 'spreadsheets', { since, label: 'search_results' });
    const hit = found.results.find((r) => r.id === convoId);
    assert.ok(hit, `the conversation is found by its earlier words: ${JSON.stringify(found.results.map((r) => r.id))}`);
    assert.strictEqual(hit.matchType, 'content');
  });
});

describe('Rundock\'s own lines in a session file, in history and in the message count', () => {
  test('a delegation\'s prompts and the <silent> sentinel are neither shown nor counted', async () => {
    // Real parser, real counts: the conversation list and the history read the
    // same files and must agree on what a message is.
    const { buildDelegateContext, buildScopeReturnPrompt } = require('../../lib/delegation/catch-up.js');
    const brief = buildDelegateContext({ missed: { text: 'USER: Plan the offsite.' }, brief: 'Find three venues.', arriving: true });
    const handback = buildScopeReturnPrompt({ mode: 'complete', orchMissed: { text: 'RESEARCH-LEAD: Three venues.' }, specialistId: 'research-lead', outputBlock: '\n\nThree venues.' });
    writeSession('sess-own-orch', [
      userLine('Plan the offsite.', '2026-01-12T09:00:00.000Z'),
      assistantLine('Handing the venues to the research lead.', '2026-01-12T09:00:10.000Z'),
      userLine(handback, '2026-01-12T09:03:00.000Z'),
      assistantLine('<silent>', '2026-01-12T09:03:05.000Z'),
    ]);
    writeSession('sess-own-research', [
      userLine(brief, '2026-01-12T09:01:00.000Z'),
      assistantLine('Three venues fit the budget.', '2026-01-12T09:02:00.000Z'),
    ]);
    const convoId = 'sh-own-lines';
    const sessionIds = [{ sessionId: 'sess-own-orch', agentId: 'chief-of-staff' }, { sessionId: 'sess-own-research', agentId: 'research-lead' }];
    client.send({ type: 'save_conversation', conversation: { id: convoId, agentId: 'chief-of-staff', title: 'Offsite', sessionIds } });

    const res = await getHistory({ conversationId: convoId, sessionIds });
    assert.deepStrictEqual(res.messages.map((m) => m.content), [
      'Plan the offsite.',
      'Handing the venues to the research lead.',
      'Three venues fit the budget.',
    ]);

    const since = client.messages.length;
    client.send({ type: 'get_conversations' });
    const { msg } = await client.waitFor((m) => m.type === 'conversations', { since, label: 'conversations' });
    const listed = msg.conversations.find((c) => c.id === convoId);
    assert.ok(listed, 'the conversation is listed');
    assert.strictEqual(listed.messageCount, 3, 'the count is what the history shows');
  });
});

describe('Claude Code\'s own lines, and an earlier session longer than the parser was asked for', () => {
  // Claude Code writes two kinds of line as the person's message that the
  // person never wrote: the summary it leaves when it compacts a session, and
  // the notes it adds around local commands. Shaped as Claude Code flags them.
  const compactLine = (ts) => ({ type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true,
    message: { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context. The conversation is summarized below: planning the launch.' }, timestamp: ts });
  const metaLine = (ts) => ({ type: 'user', isMeta: true,
    message: { role: 'user', content: 'Caveat: The messages below were generated by the user while running local commands. DO NOT respond to these messages or otherwise consider them in your response unless the user explicitly asks you to.' }, timestamp: ts });
  const said = ['Plan the launch.', 'Here is the plan.', 'Add a timeline.', 'Timeline added.'];
  function writeCompacted(sessionId) {
    writeSession(sessionId, [
      userLine(said[0], '2026-01-14T09:00:00.000Z'),
      assistantLine(said[1], '2026-01-14T09:00:20.000Z'),
      compactLine('2026-01-14T09:30:00.000Z'),
      metaLine('2026-01-14T09:31:00.000Z'),
      userLine(said[2], '2026-01-14T09:32:00.000Z'),
      assistantLine(said[3], '2026-01-14T09:32:30.000Z'),
    ]);
  }

  test('a compaction summary and a meta note are neither shown nor counted, on any path', async () => {
    writeCompacted('sess-compacted-a');
    const sessionIds = [{ sessionId: 'sess-compacted-a', agentId: 'chief-of-staff' }];
    const merged = await getHistory({ conversationId: 'sh-compacted-a', sessionIds });
    assert.deepStrictEqual(merged.messages.map((m) => m.content), said, 'with no transcript');
    const single = await getHistory({ conversationId: 'sh-compacted-b', sessionId: 'sess-compacted-a', limit: 20 });
    assert.deepStrictEqual(single.messages.map((m) => m.content), said, 'read as a single session');

    writeCompacted('sess-compacted-c');
    const now = new Date().toISOString();
    writeTranscript('sh-compacted-c', [
      { role: 'user', agent: 'user', text: 'Now the budget.', timestamp: now },
      { role: 'agent', agent: 'chief-of-staff', text: 'Budget drafted.', timestamp: now },
    ]);
    fs.appendFileSync(path.join(sessionsDir, 'sess-compacted-c.jsonl'), [
      userLine('Now the budget.', new Date(Date.now() + 10).toISOString()),
      assistantLine('Budget drafted.', new Date(Date.now() + 20).toISOString()),
    ].map((e) => JSON.stringify(e)).join('\n') + '\n');
    const withTranscript = await getHistory({ conversationId: 'sh-compacted-c', sessionIds: [{ sessionId: 'sess-compacted-c' }] });
    assert.deepStrictEqual(withTranscript.messages.map((m) => m.content), [...said, 'Now the budget.', 'Budget drafted.'], 'as earlier history');

    client.send({ type: 'save_conversation', conversation: { id: 'sh-compacted-a', agentId: 'chief-of-staff', title: 'Compacted', sessionIds } });
    const since = client.messages.length;
    client.send({ type: 'get_conversations' });
    const { msg } = await client.waitFor((m) => m.type === 'conversations', { since, label: 'conversations' });
    assert.strictEqual(msg.conversations.find((c) => c.id === 'sh-compacted-a').messageCount, 4, 'counted as shown');
  });

  test('Claude Code\'s notes are hidden by its own display rule, and the turns it shows are kept', async () => {
    // Claude Code marks many lines isMeta (reminders, hook context, skill
    // bodies, task notices, a custom command's expanded prompt, continuations)
    // and shows a meta line only when a person or a peer sent it, whatever
    // else it carries; a line seen only in its transcript view, or a virtual
    // one, is not shown either. It stamps a prompt id on every user line it
    // keeps, a tool result's included (the repo's capture shows one on each),
    // so a prompt id says nothing about whether a line is shown. The origin
    // kinds are the SDK's own (SDKMessageOrigin).
    const at = (n) => `2026-01-16T09:${String(n).padStart(2, '0')}:00.000Z`;
    const note = (content, extra, n) => ({ type: 'user', message: { role: 'user', content }, timestamp: at(n), promptId: `p-${n}`, ...extra });
    const command = '<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args></command-args>';
    writeSession('sess-notes', [
      // Rundock's own prompt on stdin, with the fields the repo's capture
      // records on it (scripts/transcript-truth/captured-transcript.json).
      note('Plan the launch.', { promptSource: 'sdk', turnOrigin: 'sdk', permissionMode: 'default', turnPosition: 0, userType: 'external' }, 0),
      assistantLine('Here is the plan.', at(1)),
      note('<system-reminder>The plan is due on Friday.</system-reminder>', { isMeta: true }, 2),
      note('SessionStart hook additional context: the workspace holds a launch plan.', { isMeta: true }, 3),
      note('Base directory for this skill: /skills/launch\n\nUse this skill to plan a launch.', { isMeta: true }, 4),
      note('<task-notification>The export finished.</task-notification>', { isMeta: true, origin: { kind: 'task-notification' } }, 5),
      // The command as typed is a plain line and stays; its expanded prompt is meta.
      note(command, {}, 6),
      note('Review the open pull requests and list what blocks each one.', { isMeta: true }, 7),
      note('Continue from where you left off.', { isMeta: true, origin: { kind: 'auto-continuation' } }, 8),
      note('This conversation was summarised to save space.', { isVisibleInTranscriptOnly: true }, 9),
      note('A placeholder Claude Code keeps for itself.', { isVirtual: true }, 10),
      note('The earlier part of this conversation, summarised.', { isCompactSummary: true }, 11),
      note('Can you check the budget too?', { isMeta: true, origin: { kind: 'peer', from: 'peer-1', name: 'Budget lead' } }, 12),
      note('I am back; carry on with the launch.', { isMeta: true, origin: { kind: 'human' } }, 13),
      // A turn origin no more makes a meta line visible than a prompt id does.
      note('Run the weekly check.', { isMeta: true, turnOrigin: 'sdk' }, 14),
      // A task notification is not meta, and Rundock never shows one: the
      // capture's own shape, then each of its two marks alone.
      note('<task-notification>\n<task-id>task-1</task-id>\n<status>completed</status>\n</task-notification>',
        { origin: { kind: 'task-notification', producer: 'session-task' }, turnOrigin: 'task_notification', promptSource: 'sdk', queueSkipAttachments: true }, 15),
      note('<task-notification>\n<task-id>task-2</task-id>\n</task-notification>', { origin: { kind: 'task-notification' } }, 16),
      note('<task-notification>\n<task-id>task-3</task-id>\n</task-notification>', { turnOrigin: 'task_notification' }, 17),
      assistantLine('All done.', at(18)),
      // A reply is Claude Code's to show whatever it carries.
      { ...JSON.parse(JSON.stringify(assistantLine('Kept after a note.', at(19)))), isVisibleInTranscriptOnly: true },
    ]);
    const shown = [
      'Plan the launch.',
      'Here is the plan.',
      command,
      'Can you check the budget too?',
      'I am back; carry on with the launch.',
      'All done.',
      'Kept after a note.',
    ];
    const sessionIds = [{ sessionId: 'sess-notes', agentId: 'chief-of-staff' }];
    const res = await getHistory({ conversationId: 'sh-notes', sessionIds });
    assert.deepStrictEqual(res.messages.map((m) => m.content), shown);

    client.send({ type: 'save_conversation', conversation: { id: 'sh-notes', agentId: 'chief-of-staff', title: 'Notes', sessionIds } });
    const since = client.messages.length;
    client.send({ type: 'get_conversations' });
    const { msg } = await client.waitFor((m) => m.type === 'conversations', { since, label: 'conversations' });
    assert.strictEqual(msg.conversations.find((c) => c.id === 'sh-notes').messageCount, shown.length, 'counted as shown');
  });

  test('an earlier session longer than 999 lines is shown from its first line', async () => {
    // Paging reaches back through history of any length, so the earlier
    // history is read in full rather than its newest 999 lines.
    const iso = (ms) => new Date(ms).toISOString();
    const base = Date.parse('2026-01-15T08:00:00.000Z');
    const lines = [];
    for (let i = 0; i < 550; i++) {
      lines.push(userLine(`Earlier question ${i}`, iso(base + i * 2000)));
      lines.push(assistantLine(`Earlier answer ${i}`, iso(base + i * 2000 + 1000)));
    }
    writeSession('sess-long-alone', lines);
    const alone = await getHistory({ conversationId: 'sh-long-alone', sessionIds: [{ sessionId: 'sess-long-alone' }], limit: 5000 });
    assert.strictEqual(alone.totalCount, 1100, 'with no transcript');
    assert.strictEqual(alone.messages[0].content, 'Earlier question 0');

    writeSession('sess-long-earlier', [...lines,
      userLine('Summarise all of it.', iso(Date.now() + 10)),
      assistantLine('Summarised in three points.', iso(Date.now() + 20))]);
    const now = new Date().toISOString();
    writeTranscript('sh-long-earlier', [
      { role: 'user', agent: 'user', text: 'Summarise all of it.', timestamp: now },
      { role: 'agent', agent: 'chief-of-staff', text: 'Summarised in three points.', timestamp: now },
    ]);
    const res = await getHistory({ conversationId: 'sh-long-earlier', sessionIds: [{ sessionId: 'sess-long-earlier' }], limit: 5000 });
    assert.strictEqual(res.totalCount, 1102, 'as earlier history');
    assert.strictEqual(res.messages[0].content, 'Earlier question 0');
    assert.deepStrictEqual(res.messages.slice(-2).map((m) => m.content), ['Summarise all of it.', 'Summarised in three points.']);
    // And paging back from the newest page reaches the first line.
    const oldest = await getHistory({ conversationId: 'sh-long-earlier', sessionIds: [{ sessionId: 'sess-long-earlier' }], limit: 200, offset: 1000 });
    assert.strictEqual(oldest.messages[0].content, 'Earlier question 0');
    assert.strictEqual(oldest.hasMore, false);
  });
});

describe('a batch of helpers kept in the transcript, in history', () => {
  // The switch is a module attribute, turned on here for each test that
  // needs it and put back after.
  const helpers = require('../../lib/delegation/helpers.js');
  async function withHelpers(on, fn) {
    const before = helpers.HELPERS_ENABLED;
    helpers.HELPERS_ENABLED = on;
    try { return await fn(); } finally { helpers.HELPERS_ENABLED = before; }
  }
  const ROWS = [
    { agent: 'example-research-lead', kind: 'teammate', role: null, task: 'Read the notes', state: 'completed', file: 'out/report.md', report: 'Three notes.', durationMs: 70000, tokens: 12410, capped: false, firstBatch: false },
    { agent: 'Explore', kind: 'builtin', role: null, task: 'Look around', state: 'killed', file: null, report: null, durationMs: 4000, tokens: null, capped: false, firstBatch: false },
  ];
  const iso = (n) => new Date(Date.parse('2026-11-20T10:00:00.000Z') + n * 1000).toISOString();
  const record = { role: 'system', agent: 'wren', text: '', type: 'helpers', batch: 'toolu_b1', runtime: 'claude', most: 2, rows: ROWS, timestamp: iso(2), stray: 'never sent' };
  // The same conversation each test reads: the lead's message that started
  // the batch, the record, then a later exchange, in the transcript and in
  // the lead's session file, with a task notification Claude Code wrote there.
  function writeBatch(convoId, sessionId, kept = record) {
    writeSession(sessionId, [
      userLine('Look into the notes.', iso(0)),
      assistantLine('Starting two.', iso(1)),
      { type: 'user', message: { role: 'user', content: '<task-notification>\n<task-id>task-1</task-id>\n<status>completed</status>\n</task-notification>' },
        timestamp: iso(3), origin: { kind: 'task-notification', producer: 'session-task' }, turnOrigin: 'task_notification' },
      userLine('And the budget?', iso(4)),
      assistantLine('Budget next.', iso(5)),
    ]);
    writeTranscript(convoId, [
      { role: 'user', agent: 'user', text: 'Look into the notes.', timestamp: iso(0) },
      { role: 'agent', agent: 'wren', text: 'Starting two.', timestamp: iso(1) },
      kept,
      { role: 'user', agent: 'user', text: 'And the budget?', timestamp: iso(4) },
      { role: 'agent', agent: 'wren', text: 'Budget next.', timestamp: iso(5) },
    ]);
    return [{ sessionId, agentId: 'wren' }];
  }

  test('with helpers on, a record is sent in its place with its own fields only, after the lead\'s message that started it', async () => {
    const sessionIds = writeBatch('sh-helpers-on', 'sess-helpers-on');
    const res = await withHelpers(true, () => getHistory({ conversationId: 'sh-helpers-on', sessionIds }));
    assert.deepStrictEqual(res.messages.map((m) => (m.type === 'helpers' ? 'record' : m.content)),
      ['Look into the notes.', 'Starting two.', 'record', 'And the budget?', 'Budget next.']);
    assert.deepStrictEqual(res.messages.find((m) => m.type === 'helpers'), {
      role: 'system', content: '', agentId: 'wren', type: 'helpers',
      helpers: { batch: 'toolu_b1', runtime: 'claude', most: 2, rows: ROWS }, timestamp: iso(2),
    });
  });

  test('with helpers on, a reopened batch the person stopped folds to "Both stopped." and its row reads "Stopped by you"', async () => {
    const words = require('../../public/room-words.js');
    const rows = [{ ...ROWS[0], state: 'killed', stoppedBy: 'person' }, ROWS[1]];
    const sessionIds = writeBatch('sh-helpers-stopped', 'sess-helpers-stopped', { ...record, rows });
    const res = await withHelpers(true, () => getHistory({ conversationId: 'sh-helpers-stopped', sessionIds }));
    const sentRows = res.messages.find((m) => m.type === 'helpers').helpers.rows;
    assert.deepStrictEqual(sentRows, rows);
    assert.deepStrictEqual(sentRows.map((r) => words.stateWords(r, 'Rowan')), ['Stopped by you', 'Stopped before finishing']);
    assert.strictEqual(words.foldLine(words.title('Wren', ['Rowan'], 1), words.outcome(sentRows.map((r) => ({ name: null, finished: r.state === 'completed' })))),
      'Wren started Rowan and a helper. Both stopped.');
  });

  // The lines a person was told, kept after the record of the batch they are
  // about, as the server words them.
  function lineText(name, args) {
    const stopped = require('../../lib/delegation/stopped-line.js');
    assert.strictEqual(typeof stopped[name], 'function', `stopped-line.js exports ${name}`);
    return stopped[name](args);
  }
  // The batch reopened with these rows and then this entry, as the order of
  // what the history sends for them, with the fold its record draws.
  async function reopened(convoId, rows, entry) {
    const words = require('../../public/room-words.js');
    const sessionIds = writeBatch(convoId, `sess-${convoId}`, { ...record, rows });
    const file = path.join(h.workspaceDir, '.rundock', 'transcripts', `${convoId}.json`);
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
    kept.splice(3, 0, { role: 'system', agent: null, timestamp: iso(3), ...entry });
    fs.writeFileSync(file, JSON.stringify(kept, null, 2));
    const res = await withHelpers(true, () => getHistory({ conversationId: convoId, sessionIds }));
    return res.messages.map((m) => (m.type === 'helpers'
      ? words.outcome(m.helpers.rows.map((r) => ({ name: null, finished: r.state === 'completed' })))
      : m.role === 'system' ? { type: m.type, content: m.content } : m.content));
  }

  test('a failure line after reopen', async () => {
    const text = lineText('helperStoppedLineText', { name: 'Search helper', runtime: 'claude', error: 'out of memory' });
    const order = await reopened('sh-line-failed', [ROWS[0], { ...ROWS[1], state: 'failed' }], { type: 'delegation', text });
    assert.deepStrictEqual(order, ['Look into the notes.', 'Starting two.', '1 finished, 1 stopped.', { type: 'delegation', content: text }, 'And the budget?', 'Budget next.']);
  });

  test('a lead\'s end line after reopen', async () => {
    const text = lineText('leadEndedLineText', { names: ['Rowan', 'Search helper'], lead: 'Wren', reason: 'exit code 1' });
    const order = await reopened('sh-line-lead', [{ ...ROWS[0], state: 'killed' }, ROWS[1]], { type: 'delegation', text });
    assert.deepStrictEqual(order, ['Look into the notes.', 'Starting two.', 'Both stopped.', { type: 'delegation', content: text }, 'And the budget?', 'Budget next.']);
  });

  const OVERLAP = "Rowan and Search helper both edited Rates.md, so one may have overwritten the other's changes. Edits made by shell commands aren't checked.";
  test('an overlap line after reopen', async () => {
    const order = await reopened('sh-line-overlap', ROWS, { type: 'overlap', text: OVERLAP });
    assert.deepStrictEqual(order, ['Look into the notes.', 'Starting two.', '1 finished, 1 stopped.', { type: 'overlap', content: OVERLAP }, 'And the budget?', 'Budget next.']);
  });

  test('an overlap line is sent whole, as no agent\'s, and with helpers off isn\'t sent', async () => {
    const line = { role: 'system', agent: null, type: 'overlap', text: OVERLAP, timestamp: iso(2) };
    for (const on of [true, false]) {
      const convoId = `sh-overlap-${on}`;
      const sessionIds = writeBatch(convoId, `sess-${convoId}`, line);
      const res = await withHelpers(on, () => getHistory({ conversationId: convoId, sessionIds }));
      const sentLine = { role: 'system', content: OVERLAP, agentId: null, type: 'overlap', timestamp: iso(2) };
      assert.deepStrictEqual(res.messages.filter((m) => String(m.content).includes('edited Rates.md')), on ? [sentLine] : [], `helpers ${on ? 'on' : 'off'}`);
      assert.deepStrictEqual(res.messages.filter((m) => m.role !== 'system').map((m) => m.content), ['Look into the notes.', 'Starting two.', 'And the budget?', 'Budget next.'], 'with the conversation around it');
    }
  });

  // By design this passes before records existed too: Rundock has always
  // hidden a task notification. Its sibling above, "with helpers on, a record
  // is sent in its place with its own fields only, after the lead's message
  // that started it", reads the same session file and fails there.
  test('with helpers on, a Claude Code task notification in the lead\'s session file stays hidden', async () => {
    const sessionIds = writeBatch('sh-helpers-note', 'sess-helpers-note');
    const res = await withHelpers(true, () => getHistory({ conversationId: 'sh-helpers-note', sessionIds }));
    assert.ok(!res.messages.some((m) => /task-notification/.test(String(m.content))), JSON.stringify(res.messages.map((m) => m.content)));
  });

  // By design this passes before records existed too, where an entry with no
  // text was never matched. Its sibling, "with helpers on, a record is sent in
  // its place with its own fields only, after the lead's message that started
  // it", reads the same transcript and fails there.
  test('with helpers off, a record in the transcript is not sent', async () => {
    const sessionIds = writeBatch('sh-helpers-off', 'sess-helpers-off');
    const res = await withHelpers(false, () => getHistory({ conversationId: 'sh-helpers-off', sessionIds }));
    assert.deepStrictEqual(res.messages.map((m) => m.content), ['Look into the notes.', 'Starting two.', 'And the budget?', 'Budget next.']);
  });
});

// Every time here is seconds from one moment, so a test reads as an order.
describe('a message the person sent more than once', () => {
  const at = (s) => new Date(Date.parse('2026-09-01T09:00:00.000Z') + s * 1000).toISOString();
  const sent = (text, s) => ({ role: 'user', agent: 'user', text, ...(s !== undefined && { timestamp: at(s) }) });
  const answered = (text, s) => ({ role: 'agent', agent: 'helper', text, timestamp: at(s) });
  const shown = (res) => res.messages.map((m) => [m.content, m.timestamp]);
  // Writes each session file, and the transcript when there is one, and opens
  // the conversation.
  function open(convoId, files, transcript, page = {}) {
    const sessionIds = Object.entries(files).map(([name, lines]) => {
      writeSession(`${convoId}-${name}`, lines);
      return { sessionId: `${convoId}-${name}` };
    });
    if (transcript) writeTranscript(convoId, transcript);
    return getHistory({ conversationId: convoId, sessionIds, ...page });
  }
  // Two messages that share far more than their first 200 characters.
  const opening = 'Compare the two notes line by line and list what changed. '.repeat(5);
  const one = `${opening}Start with the budget.`;
  const two = `${opening}Start with the dates.`;

  test('from the transcript, each shows in its place before the reply that followed it', async () => {
    const res = await open('sh-twice', { notes: [
      userLine('continue', at(0.1)), assistantLine('Part one.', at(5)),
      userLine('continue', at(10.1)), assistantLine('Part two.', at(15)),
    ] }, [sent('continue', 0), answered('Part one.', 5), sent('continue', 10), answered('Part two.', 15)]);
    assert.deepStrictEqual(shown(res), [
      ['continue', at(0.1)], ['Part one.', at(5)], ['continue', at(10.1)], ['Part two.', at(15)],
    ]);
  });

  test('from the transcript, two sent one straight after the other both show', async () => {
    const res = await open('sh-back-to-back', { notes: [
      userLine('yes', at(0.1)), userLine('yes', at(2.1)), assistantLine('Done.', at(5)),
    ] }, [sent('yes', 0), sent('yes', 2), answered('Done.', 5)]);
    assert.deepStrictEqual(shown(res), [['yes', at(0.1)], ['yes', at(2.1)], ['Done.', at(5)]]);
  });

  test('two that open alike each show their own words and time, whatever order the session file holds them in', async () => {
    const transcript = [sent(one, 0), answered('Budget first.', 5), sent(two, 10), answered('Dates first.', 15)];
    const res = await open('sh-alike', { notes: [
      userLine(two, at(10.1)), userLine(one, at(0.1)),
      assistantLine('Budget first.', at(5)), assistantLine('Dates first.', at(15)),
    ] }, transcript);
    assert.deepStrictEqual(shown(res), [
      [one, at(0.1)], ['Budget first.', at(5)], [two, at(10.1)], ['Dates first.', at(15)],
    ]);
    // With no line of its own, the first shows what the transcript holds,
    // never the second's words.
    const missing = await open('sh-alike-missing', { notes: [userLine(two, at(10.1))] }, transcript);
    assert.deepStrictEqual(shown(missing).filter(([text]) => text.startsWith(opening)), [[one, at(0)], [two, at(10.1)]]);
  });

  test('each keeps its own time when the later one\'s file is listed first, and when the earlier has no line', async () => {
    const transcript = [sent('yes', 0), answered('Saved.', 5), sent('yes', 10), answered('Sent.', 15)];
    const later = [userLine('yes', at(10.1)), assistantLine('Sent.', at(15))];
    const both = await open('sh-file-order', {
      lead: later, helper: [userLine('yes', at(0.1)), assistantLine('Saved.', at(5))],
    }, transcript);
    assert.deepStrictEqual(shown(both), [['yes', at(0.1)], ['Saved.', at(5)], ['yes', at(10.1)], ['Sent.', at(15)]]);
    const missing = await open('sh-no-line', { lead: later }, transcript);
    assert.deepStrictEqual(shown(missing), [['yes', at(0)], ['Saved.', at(5)], ['yes', at(10.1)], ['Sent.', at(15)]]);
  });

  test('a line left by a message the transcript no longer holds is not taken for a later one', async () => {
    // A long transcript drops its oldest entries after the first.
    const res = await open('sh-dropped', { notes: [
      userLine('Start.', at(0.1)), userLine('yes', at(10.1)), userLine('yes', at(20.1)),
    ] }, [sent('Start.', 0), sent('yes', 20)]);
    assert.deepStrictEqual(shown(res), [['Start.', at(0.1)], ['yes', at(20.1)]]);
  });

  test('transcript entries with no time: twice with a reply between, and each matched after the earlier history', async () => {
    const res = await open('sh-untimed-reply', { notes: [
      userLine('yes', at(-900)), assistantLine('Noted.', at(-890)),
      userLine('Start.', at(0.1)), assistantLine('Started.', at(5)),
      userLine('yes', at(10.1)), assistantLine('Saved.', at(15)),
      userLine('yes', at(20.1)), assistantLine('Sent.', at(25)),
    ] }, [sent('Start.', 0), answered('Started.', 5), sent('yes'), answered('Saved.', 15), sent('yes'), answered('Sent.', 25)]);
    assert.deepStrictEqual(shown(res), [
      ['yes', at(-900)], ['Noted.', at(-890)], ['Start.', at(0.1)], ['Started.', at(5)],
      ['yes', at(10.1)], ['Saved.', at(15)], ['yes', at(20.1)], ['Sent.', at(25)],
    ]);
  });

  test('transcript entries with no time that only open alike both show', async () => {
    const res = await open('sh-untimed-alike', { notes: [userLine(one), userLine(two)] }, [sent(one), sent(two)]);
    assert.deepStrictEqual(shown(res), [[one, null], [two, null]]);
  });

  test('a shortened entry from an old transcript shows the whole message, and never takes another entry\'s exact line', async () => {
    const res = await open('sh-shortened', { notes: [userLine(one, at(0)), userLine(opening, at(10))] },
      [sent(opening), answered('Which part?', 5), sent(opening.slice(0, 250))]);
    assert.deepStrictEqual(shown(res), [[opening, at(10)], ['Which part?', at(5)], [one, at(0)]]);
  });

  test('two shortened entries back to back both show when their session lines are different messages', async () => {
    const short = opening.slice(0, 200);
    const files = { notes: [userLine(one, at(0)), userLine(two, at(10)), assistantLine('Both done.', at(15))] };
    const both = [[one, at(0)], [two, at(10)], ['Both done.', at(15)]];
    assert.deepStrictEqual(shown(await open('sh-short-pair', files, [sent(short), sent(short), answered('Both done.', 15)])), both);
    // A third entry with no line left repeats the one before it.
    assert.deepStrictEqual(shown(await open('sh-short-replayed', files, [sent(short), sent(short), sent(short), answered('Both done.', 15)])), both);
    // A line the session file wrote again is the replay's, not the next message's.
    const again = { notes: [userLine(one, at(0)), userLine(one, at(1)), ...files.notes.slice(1)] };
    assert.deepStrictEqual(shown(await open('sh-short-line-again', again, [sent(short), sent(short), sent(short), answered('Both done.', 15)])), both);
    // In two files, listed in either order, neither message is lost.
    const lead = [userLine(one, at(0)), assistantLine('Later.', at(30))];
    const helper = [userLine(two, at(10)), assistantLine('Both done.', at(15))];
    const transcript = [sent(short), sent(short), answered('Both done.', 15)];
    assert.deepStrictEqual(shown(await open('sh-short-files', { lead, helper }, transcript)), both);
    const swapped = await open('sh-short-files-swapped', { helper, lead }, transcript);
    assert.deepStrictEqual(shown(swapped).map(([text]) => text).sort(), [one, two, 'Both done.'].sort());
  });

  test('a shortened entry replayed back to back shows once, and leaves a later message its own line', async () => {
    const short = opening.slice(0, 200);
    const once = await open('sh-short-once', { notes: [userLine(one, at(0)), assistantLine('Done.', at(5))] },
      [sent(short), sent(short), answered('Done.', 5)]);
    assert.deepStrictEqual(shown(once), [[one, at(0)], ['Done.', at(5)]]);
    for (const time of [at, () => null]) {
      const res = await open(`sh-short-later-${time(0) ? 'timed' : 'untimed'}`, { notes: [
        userLine(one, time(0)), assistantLine('Done.', time(5)), userLine(two, time(10)), assistantLine('Sent.', time(15)),
      ] }, [sent(short), sent(short), { role: 'agent', agent: 'helper', text: 'Done.' }, sent(short), { role: 'agent', agent: 'helper', text: 'Sent.' }]);
      assert.deepStrictEqual(shown(res), [[one, time(0)], ['Done.', time(5)], [two, time(10)], ['Sent.', time(15)]]);
    }
  });

  test('from the session files alone, each shows, with its own words', async () => {
    const res = await open('sh-files-only', { notes: [
      userLine('continue', at(0)), assistantLine('Part one.', at(5)),
      userLine('continue', at(10)), userLine('continue', at(12)), assistantLine('Part two.', at(15)),
      userLine(one, at(20)), userLine(two, at(30)),
    ] });
    assert.deepStrictEqual(shown(res), [
      ['continue', at(0)], ['Part one.', at(5)], ['continue', at(10)], ['continue', at(12)], ['Part two.', at(15)],
      [one, at(20)], [two, at(30)],
    ]);
  });

  test('from before the transcript began, each shows, with its own words', async () => {
    const res = await open('sh-before', { notes: [
      userLine('continue', at(-100)), assistantLine('Part one.', at(-95)),
      userLine('continue', at(-90)), userLine('continue', at(-88)), assistantLine('Part two.', at(-85)),
      userLine(one, at(-80)), userLine(two, at(-70)), userLine('continue', at(0.1)),
    ] }, [sent('continue', 0)]);
    assert.deepStrictEqual(shown(res), [
      ['continue', at(-100)], ['Part one.', at(-95)], ['continue', at(-90)], ['continue', at(-88)], ['Part two.', at(-85)],
      [one, at(-80)], [two, at(-70)], ['continue', at(0.1)],
    ]);
  });

  test('session lines with no time: once back to back, twice with a reply between, and both when they only open alike', async () => {
    const res = await open('sh-files-untimed', { notes: [
      userLine('yes'), userLine('yes'), assistantLine('Saved.'), userLine('yes'), userLine(one), userLine(two),
    ] });
    assert.deepStrictEqual(res.messages.map((m) => m.content), ['yes', 'Saved.', 'yes', one, two]);
  });

  test('an exact copy in a second session file shows once with no transcript', async () => {
    const first = [userLine('yes', at(0)), assistantLine('Saved.', at(5))];
    const res = await open('sh-copy', { notes: first, resumed: [...first, userLine('yes', at(10))] });
    assert.deepStrictEqual(shown(res), [['yes', at(0)], ['Saved.', at(5)], ['yes', at(10)]]);
  });

  test('two sent at the same moment in one session file both show, and a second file\'s copies of them do not', async () => {
    const pair = [userLine('yes', at(0)), userLine('yes', at(0))];
    const both = [['yes', at(0)], ['yes', at(0)]];
    assert.deepStrictEqual(shown(await open('sh-same-moment', { notes: pair })), both);
    const replies = await open('sh-same-moment-replies', { notes: [pair[0], assistantLine('Saved', at(5)), pair[1], assistantLine('Sent', at(6))] });
    assert.deepStrictEqual(shown(replies), [both[0], ['Saved', at(5)], both[1], ['Sent', at(6)]]);
    // Whichever file holds more of them, each message shows once.
    assert.deepStrictEqual(shown(await open('sh-same-moment-copied', { notes: pair, resumed: pair })), both);
    assert.deepStrictEqual(shown(await open('sh-same-moment-fewer', { notes: pair.slice(1), resumed: pair })), both);
    const before = await open('sh-same-moment-before', { notes: pair, resumed: [...pair, userLine('Start.', at(60.1))] }, [sent('Start.', 60)]);
    assert.deepStrictEqual(shown(before), [...both, ['Start.', at(60.1)]]);
  });

  test('an exact copy is never matched to the second of two sent close together', async () => {
    const first = userLine('yes', at(0.1));
    const res = await open('sh-copy-transcript', { notes: [first], resumed: [first, userLine('yes', at(0.6)), assistantLine('Done.', at(5))] },
      [sent('yes', 0), sent('yes', 0.5), answered('Done.', 5)]);
    assert.deepStrictEqual(shown(res), [['yes', at(0.1)], ['yes', at(0.6)], ['Done.', at(5)]]);
  });

  test('pages asked for one after another hold every message once, and the counts are of what shows', async () => {
    const old = [userLine('continue', at(-100)), assistantLine('Part one.', at(-95)), userLine('continue', at(-90))];
    const files = { notes: old, resumed: [...old, userLine('continue', at(0.1)), userLine('continue', at(10.1)), userLine('yes', at(20.1))] };
    const transcript = [sent('continue', 0), answered('Part two.', 5), sent('continue', 10), sent('yes', 20), sent('yes')];
    const all = [
      ['continue', at(-100)], ['Part one.', at(-95)], ['continue', at(-90)],
      ['continue', at(0.1)], ['Part two.', at(5)], ['continue', at(10.1)], ['yes', at(20.1)],
    ];
    let pages = [];
    for (let more = true; more;) {
      const res = await open('sh-pages', files, transcript, { limit: 2, offset: pages.length });
      assert.strictEqual(res.totalCount, all.length);
      pages = [...shown(res), ...pages];
      assert.strictEqual(res.hasMore, pages.length < all.length);
      more = res.hasMore && res.messages.length > 0;
    }
    assert.deepStrictEqual(pages, all);
  });
});

describe('get_session_history: single-session fallback', () => {
  test('without sessionIds, the named session is read directly with limit and offset', async () => {
    const convoId = 'sh-single-1';
    writeSession('sess-single-1', [
      userLine('First', null),
      assistantLine('Second', null),
      userLine('Third', null),
    ]);

    const res = await getHistory({ conversationId: convoId, sessionId: 'sess-single-1', limit: 2 });

    assert.deepStrictEqual(res.messages.map(m => [m.role, m.content]), [
      ['assistant', 'Second'],
      ['user', 'Third'],
    ]);
    assert.strictEqual(res.totalCount, 3);
    assert.strictEqual(res.hasMore, true);
  });

  test('an unknown session answers empty, so the client renders a blank history rather than hanging', async () => {
    const convoId = 'sh-single-missing-1';
    const res = await getHistory({ conversationId: convoId, sessionId: 'sess-never-existed' });
    assert.deepStrictEqual(res, {
      type: 'session_history', conversationId: convoId, messages: [], totalCount: 0, hasMore: false, files: {},
    });
  });
});
