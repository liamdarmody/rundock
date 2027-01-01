'use strict';
// Unit tests for public/conversation-state.js: the per-conversation state
// machine extracted from app.js's WebSocket handlers. Every behaviour here is
// the extraction contract: a failure means the refactor changed behaviour,
// which is a defect by definition.
//
// The replay harness mirrors app.js's glue exactly: it feeds each fixture
// message through reduce() with the same ctx facts the glue builds (including
// the marker-scan half of handleResult that decides delegationTriggered), and
// executes session effects against a tiny conversation model so later init
// decisions see accumulated facts.
const { test } = require('node:test');
const assert = require('node:assert');

const { createState, reduce, isStale, watchdogVerdict, forgetSession, resumeSessionFor } = require('../../public/conversation-state.js');
const { scanMarkers } = require('../../public/markers.js');
const seq = require('../fixtures/orchestration-sequences.js');

const AGENT_TYPES = { cos: 'orchestrator', dev: 'specialist' };

function buildCtx(msg, state, convo, { isActive, viewingChat }) {
  if (msg.type === 'system' && msg.subtype === 'init') {
    return {
      convoExists: true,
      convoAgentId: convo.agentId,
      hasPrimarySession: !!convo.sessionId,
      knownSessionIds: convo.sessionIds.map(s => s.sessionId),
    };
  }
  if (msg.type === 'system' && msg.subtype === 'info') {
    return { hasPrimarySession: !!convo.sessionId };
  }
  if (msg.type === 'system' && msg.subtype === 'agent_switch') {
    return {
      isActive,
      convoAgentId: convo.agentId,
      toAgentExists: msg.toAgent in AGENT_TYPES,
      toAgentType: AGENT_TYPES[msg.toAgent] || null,
      fromAgentExists: msg.fromAgent in AGENT_TYPES,
    };
  }
  if (msg.type === 'result') {
    // Mirror the glue: the marker/WS half runs before reduce and decides
    // delegationTriggered from the same text the reducer will finalise.
    const textToScan = state.streamingRawText || msg.result || state.latestText || '';
    return {
      isActive,
      viewingChat: isActive && viewingChat,
      convoExists: true,
      convoInWorkspace: true,
      delegationTriggered: !!scanMarkers(textToScan).delegation,
    };
  }
  return { isActive };
}

function replay(messages, opts = {}) {
  let state = createState();
  const effects = [];
  const log = [];
  const convo = { agentId: opts.convoAgentId || 'cos', sessionId: null, sessionIds: [] };
  const flags = { isActive: opts.isActive !== false, viewingChat: opts.viewingChat !== false };
  messages.forEach((msg, i) => {
    const r = reduce(state, msg, buildCtx(msg, state, convo, flags));
    state = r.state;
    for (const ef of r.effects) {
      effects.push(ef);
      log.push(`${i}:${ef.type}`);
      if (ef.type === 'set-session') {
        if (ef.setPrimary) convo.sessionId = ef.sessionId;
        if (ef.addToChain) convo.sessionIds.push({ sessionId: ef.sessionId, agentId: ef.agentId });
      }
    }
  });
  return { state, effects, log, convo };
}

function types(effects) { return effects.map(e => e.type); }

// ── sequence replays (table-driven) ─────────────────────────────────────────

const SEQUENCE_TABLE = [
  {
    name: 'plain streamed turn',
    messages: seq.plainStreamedTurn,
    expectedLog: [
      '0:remove-permission-cards',
      '1:set-session',
      '3:start-streaming-bubble', '3:render-stream-text',
      '4:render-stream-text',
      '7:finalize-agent-message', '7:remove-thinking-indicator', '7:finalize-stream-bubble',
      '7:finish-processing', '7:render-convo-list',
      '8:finish-processing',
    ],
    finalState: {
      activeProcessId: 'p1', isProcessing: false, hasStreamingBubble: false,
      streamingRawText: '', latestText: '', latestAgentId: null, silentTurn: false,
    },
  },
  {
    name: 'delegation round trip (out -> delegate result -> back)',
    messages: seq.delegationRoundTrip,
    expectedLog: [
      '0:remove-permission-cards',
      '1:set-session',
      '3:start-streaming-bubble', '3:render-stream-text',
      '4:render-stream-text',
      // Orchestrator result carries DELEGATE: no finish-processing.
      '7:finalize-agent-message', '7:remove-thinking-indicator', '7:finalize-stream-bubble', '7:render-convo-list',
      // Switch out to the specialist. The outgoing agent's thinking indicator
      // goes with the switch: left behind, the tool-status handlers find it by
      // id and write the specialist's activity into the orchestrator's bubble.
      '8:clear-outgoing-working', '8:clear-streaming-bubble', '8:remove-thinking-indicator', '8:render-convo-list',
      '8:show-delegation-divider', '8:update-chat-header', '8:start-processing',
      '9:remove-permission-cards',
      '10:set-session',
      '12:start-streaming-bubble', '12:render-stream-text',
      '13:render-stream-text',
      // Specialist result carries RETURN only: normal finalisation.
      '16:finalize-agent-message', '16:remove-thinking-indicator', '16:finalize-stream-bubble',
      '16:finish-processing', '16:render-convo-list',
      // Switch back to the orchestrator: a return, so no start-processing here.
      // The return is drawn as a handback, so the person sees who has the
      // conversation again.
      '17:clear-outgoing-working', '17:clear-streaming-bubble', '17:remove-thinking-indicator', '17:render-convo-list',
      '17:show-delegation-divider', '17:update-chat-header',
      // Orchestrator resumes via autoContinue.
      '18:remove-permission-cards', '18:start-processing',
      '20:start-streaming-bubble', '20:render-stream-text',
      '21:render-stream-text',
      '24:finalize-agent-message', '24:remove-thinking-indicator', '24:finalize-stream-bubble',
      '24:finish-processing', '24:render-convo-list',
      '25:finish-processing',
    ],
    finalState: {
      activeProcessId: 'p3', activeAgentId: 'cos', delegationActive: false,
      isProcessing: false, hasStreamingBubble: false, streamingRawText: '',
    },
  },
  {
    name: 'stale done after a newer process started',
    messages: seq.staleDoneAfterNewerProcess,
    expectedLog: [
      '0:remove-permission-cards',
      '1:set-session',
      '2:start-streaming-bubble', '2:render-stream-text',
      '3:remove-permission-cards',
      '4:drop-stale',      // late p1 delta
      '5:drop-stale',      // late p1 done: must NOT finish processing
      '7:render-stream-text',   // bubble already exists, no new start
      '8:render-stream-text',
      '11:finalize-agent-message', '11:remove-thinking-indicator', '11:finalize-stream-bubble',
      '11:finish-processing', '11:render-convo-list',
      '12:finish-processing',
    ],
    finalState: { activeProcessId: 'p2', isProcessing: false, hasStreamingBubble: false, streamingRawText: '' },
  },
  {
    name: 'silent park',
    messages: seq.silentPark,
    expectedLog: [
      '0:remove-permission-cards', // silent turn: autoContinue must NOT start processing
      '4:suppress-silent-park', '4:finish-processing', '4:render-convo-list',
      '5:finish-processing',
    ],
    finalState: { silentTurn: false, streamingRawText: '', hasStreamingBubble: false, isProcessing: false },
  },
  {
    name: 'cancelled mid-stream',
    messages: seq.cancelledMidStream,
    expectedLog: [
      '0:remove-permission-cards',
      '1:set-session',
      '3:start-streaming-bubble', '3:render-stream-text',
      '4:remove-permission-cards', '4:add-cancelled-badge', '4:clear-streaming-bubble', '4:notice',
      '5:finish-processing',
    ],
    // The extraction originally pinned streamingRawText SURVIVING here (only
    // result/agent_switch cleared it): that pin codified the r10-phase2
    // cancel-then-follow-up defect, where the stale accumulator concatenated
    // with the next turn's answer. `cancelled` now cuts the accumulators;
    // the partial bubble stays in the DOM as the stopped reply.
    finalState: { streamingRawText: '', latestText: '', hasStreamingBubble: false, isProcessing: false },
  },
];

for (const row of SEQUENCE_TABLE) {
  test(`sequence: ${row.name} produces the contracted effect stream`, () => {
    const { log } = replay(row.messages);
    assert.deepStrictEqual(log, row.expectedLog);
  });
  test(`sequence: ${row.name} lands on the contracted final state`, () => {
    const { state } = replay(row.messages);
    for (const [key, val] of Object.entries(row.finalState)) {
      assert.deepStrictEqual(state[key], val, `state.${key}`);
    }
  });
}

// ── sequence payload details ────────────────────────────────────────────────

test('plain turn: finalize carries the full text, agent and attribution', () => {
  const { effects, convo } = replay(seq.plainStreamedTurn);
  const fin = effects.find(e => e.type === 'finalize-agent-message');
  assert.strictEqual(fin.text, seq.PLAIN_TEXT);
  assert.strictEqual(fin.agentId, 'cos');
  assert.deepStrictEqual(fin.attribution, { agentId: 'cos', processId: 'p1', timestamp: null });
  assert.strictEqual(convo.sessionId, 'sess-orch');
  assert.deepStrictEqual(convo.sessionIds, [{ sessionId: 'sess-orch', agentId: 'cos' }]);
});

test('delegation round trip: session chain tracks both agents, primary stays with the orchestrator', () => {
  const { convo, effects } = replay(seq.delegationRoundTrip);
  assert.strictEqual(convo.sessionId, 'sess-orch');
  assert.deepStrictEqual(convo.sessionIds, [
    { sessionId: 'sess-orch', agentId: 'cos' },
    { sessionId: 'sess-dev', agentId: 'dev' },
  ]);
  const sessions = effects.filter(e => e.type === 'set-session');
  assert.deepStrictEqual(sessions.map(s => s.setPrimary), [true, false]);
});

test('delegation round trip: divider directions and delegate handoff text', () => {
  const { effects } = replay(seq.delegationRoundTrip);
  const dividers = effects.filter(e => e.type === 'show-delegation-divider');
  // Two dividers: the handover out and the handback, each naming both agents.
  assert.deepStrictEqual(dividers.map(d => [d.fromAgentId, d.toAgentId, d.isReturn]),
    [['cos', 'dev', false], ['dev', 'cos', true]]);
  // And the back leg is a return because the server said so, not because of
  // what kind of agent it went to.
  const back = reduce(createState(), seq.agentSwitch('dev', 'cos', 'p9', { returning: true }),
    { ...SWITCH_CTX, toAgentType: 'specialist' });
  assert.ok(back.effects.some(e => e.type === 'show-delegation-divider' && e.isReturn === true));
  const finals = effects.filter(e => e.type === 'finalize-agent-message');
  // DELEGATE strips the marker AND everything after it; RETURN strips cleanly.
  assert.deepStrictEqual(finals.map(f => f.text), [
    "I'll hand this to Dev.",
    'Widget built and tested.',
    seq.RESUME_TEXT,
  ]);
});

test('stale done: drop-stale reasons distinguish the process gate from the done gate', () => {
  const { effects } = replay(seq.staleDoneAfterNewerProcess);
  const drops = effects.filter(e => e.type === 'drop-stale');
  assert.deepStrictEqual(drops.map(d => d.reason), ['stale-process', 'stale-done']);
  assert.deepStrictEqual(drops.map(d => [d.processId, d.activeProcessId]), [['p1', 'p2'], ['p1', 'p2']]);
});

test('cancelled: badge effect carries the turn tool calls and start time', () => {
  const { effects } = replay(seq.cancelledMidStream);
  const badge = effects.find(e => e.type === 'add-cancelled-badge');
  assert.deepStrictEqual(badge.toolCalls, [{ name: 'Read' }]);
  assert.strictEqual(badge.turnStartTime, 1700000000000);
  const notice = effects.find(e => e.type === 'notice');
  assert.strictEqual(notice.content, 'Agent stopped by user.');
});

// ── cancel then follow-up (r10-phase2 defect) ───────────────────────────────
// Live-browser defect: cancel a streaming turn mid-reply, immediately send a
// follow-up; the rendered answer was the cancelled turn's partial text
// concatenated with the new answer. The reducer preserved streamingRawText /
// latestText across `cancelled`, so the next process's deltas appended to the
// stale accumulator and result-time resolution (streamingRawText || result)
// rendered old+new. Runtime-agnostic: the same reducer path serves Codex and
// Claude turns.

// Effects emitted by messages at index >= from in the replayed sequence
// (replay's log entries are `${messageIndex}:${effectType}`, parallel to
// effects).
function effectsFrom(replayed, from) {
  return replayed.effects.filter((_, i) => Number(replayed.log[i].split(':')[0]) >= from);
}

test('cancel then follow-up (streamed): the new turn renders exactly the new answer with zero leaked text', () => {
  const replayed = replay(seq.cancelThenFollowUpStreamed);
  const fin = replayed.effects.find(e => e.type === 'finalize-agent-message');
  assert.strictEqual(fin.text, seq.FOLLOW_UP_TEXT, 'finalised message must be the follow-up answer only');
  const bubble = replayed.effects.find(e => e.type === 'finalize-stream-bubble');
  assert.strictEqual(bubble.text, seq.FOLLOW_UP_TEXT, 'final bubble render must be the follow-up answer only');
  // No effect emitted after the cancel (message index 4) may carry any of the
  // cancelled turn's partial text.
  for (const ef of effectsFrom(replayed, 5)) {
    if (typeof ef.text === 'string') {
      assert.ok(!ef.text.includes('number one') && !ef.text.includes('\n7'),
        `leaked cancelled-turn text in ${ef.type}: ${JSON.stringify(ef.text)}`);
    }
  }
  assert.strictEqual(replayed.state.streamingRawText, '');
});

test('cancel then follow-up (result-only): the result payload wins because no stale accumulator survives', () => {
  const replayed = replay(seq.cancelThenFollowUpResultOnly);
  const fin = replayed.effects.find(e => e.type === 'finalize-agent-message');
  assert.strictEqual(fin.text, seq.FOLLOW_UP_TEXT, 'result text must not be shadowed by the cancelled turn\'s accumulator');
  // No streaming happened in the follow-up turn: it renders as a fresh
  // message, never a re-render of the cancelled turn's bubble.
  const finals = effectsFrom(replayed, 6);
  assert.ok(finals.some(e => e.type === 'append-final-message' && e.text === seq.FOLLOW_UP_TEXT));
  assert.strictEqual(finals.find(e => e.type === 'finalize-stream-bubble'), undefined);
});

test('cancelled with replyOnly keeps the helpers\' cards and removes the rest; without it, every card goes', () => {
  const cards = (extra) => reduce(createState(), { ...seq.cancelled('cos', 'p1'), ...extra }, {}).effects.filter((e) => e.type === 'remove-permission-cards');
  assert.deepStrictEqual(cards({ replyOnly: true }), [{ type: 'remove-permission-cards', keepHelpers: true }]);
  assert.deepStrictEqual(cards({}), [{ type: 'remove-permission-cards' }]);
  assert.deepStrictEqual(cards({ replyOnly: 'yes' }), [{ type: 'remove-permission-cards' }]);
});

test('cancelled with replyOnly does all else a cancelled does', () => {
  const s = { ...createState(), activeProcessId: 'p1', isProcessing: true, hasStreamingBubble: true, streamingRawText: 'partial', latestText: 'partial', latestAgentId: 'cos' };
  const [only, all] = [{ replyOnly: true }, {}].map((extra) => reduce(s, { ...seq.cancelled('cos', 'p1'), ...extra }, {}));
  assert.deepStrictEqual(only.effects[0].keepHelpers, true);
  assert.deepStrictEqual(only.effects.slice(1), all.effects.slice(1));
  assert.deepStrictEqual(only.state, all.state);
});

test('cancelled resets the streaming accumulators; the partial bubble is detached, not removed', () => {
  const s = {
    ...createState(),
    activeProcessId: 'p1', isProcessing: true, hasStreamingBubble: true,
    streamingRawText: 'partial reply tex', latestText: 'partial reply tex', latestAgentId: 'cos', afterToolUse: true,
  };
  const r = reduce(s, seq.cancelled('cos', 'p1'), {});
  assert.strictEqual(r.state.streamingRawText, '');
  assert.strictEqual(r.state.latestText, '');
  assert.strictEqual(r.state.latestAgentId, null);
  assert.strictEqual(r.state.hasStreamingBubble, false);
  assert.strictEqual(r.state.afterToolUse, false);
  // The already-rendered partial stays visible as the stopped reply: the
  // bubble reference is cleared (clear-streaming-bubble) but no effect
  // removes it from the DOM.
  assert.deepStrictEqual(types(r.effects), ['remove-permission-cards', 'add-cancelled-badge', 'clear-streaming-bubble', 'notice']);
});

test('process_started for a new process resets the streaming accumulators (belt and braces)', () => {
  const s = {
    ...createState(),
    activeProcessId: 'p1', streamingRawText: 'stale partial', latestText: 'stale fallback',
    latestAgentId: 'cos', afterToolUse: true, hasStreamingBubble: true,
  };
  const r = reduce(s, seq.processStarted('cos', 'p2'), {});
  assert.strictEqual(r.state.streamingRawText, '', 'a fresh process can never legitimately inherit streamed text');
  assert.strictEqual(r.state.latestText, '');
  assert.strictEqual(r.state.latestAgentId, null);
  assert.strictEqual(r.state.afterToolUse, false);
  // The DOM bubble (if any) is glue-owned and may be re-used by the new
  // process's stream: the boolean is carried through untouched.
  assert.strictEqual(r.state.hasStreamingBubble, true);
});

// ── createState / isStale ───────────────────────────────────────────────────

test('createState returns the initial per-conversation fields', () => {
  assert.deepStrictEqual(createState(), {
    isProcessing: false, hasStreamingBubble: false, latestText: '',
    streamingRawText: '', latestAgentId: null, activeProcessId: null,
    silentTurn: false, afterToolUse: false, activeAgentId: null, delegationActive: false,
    gettingReady: false,
  });
});

test('isStale: the activeProcessId acceptance rule', () => {
  const s = createState();
  assert.strictEqual(isStale(s, { type: 'result' }), false, 'no _processId is never stale');
  assert.strictEqual(isStale(s, { type: 'result', _processId: 'p1' }), false, 'no active process accepts anything');
  s.activeProcessId = 'p1';
  assert.strictEqual(isStale(s, { type: 'result', _processId: 'p1' }), false, 'matching process accepted');
  assert.strictEqual(isStale(s, { type: 'result', _processId: 'p0' }), true, 'mismatched process is stale');
});

test('reduce: unknown message types and system subtypes are no-ops', () => {
  const s = createState();
  assert.deepStrictEqual(reduce(s, { type: 'file_tree' }, {}), { state: s, effects: [] });
  assert.deepStrictEqual(reduce(s, { type: 'system', subtype: 'auth_error' }, {}), { state: s, effects: [] });
});

test('reduce: stale stream/assistant/result messages emit drop-stale and leave state untouched', () => {
  const s = { ...createState(), activeProcessId: 'p2', streamingRawText: 'kept' };
  for (const type of ['stream_event', 'assistant', 'result']) {
    const r = reduce(s, { type, _processId: 'p1' }, { isActive: true });
    assert.strictEqual(r.state.streamingRawText, 'kept');
    assert.deepStrictEqual(types(r.effects), ['drop-stale']);
    assert.strictEqual(r.effects[0].reason, 'stale-process');
    assert.strictEqual(r.effects[0].messageType, type);
  }
});

// ── process lifecycle ───────────────────────────────────────────────────────

test('process_started without a process id is a no-op', () => {
  const s = createState();
  const r = reduce(s, { type: 'system', subtype: 'process_started' }, {});
  assert.deepStrictEqual(r.effects, []);
  assert.strictEqual(r.state.activeProcessId, null);
});

test('process_started with autoContinue starts processing and clears the assistant fallback', () => {
  const s = { ...createState(), latestText: 'old', latestAgentId: 'dev' };
  const r = reduce(s, seq.processStarted('cos', 'p9', { autoContinue: true }), {});
  assert.deepStrictEqual(types(r.effects), ['remove-permission-cards', 'start-processing']);
  assert.deepStrictEqual(r.effects[1].attribution, { agentId: 'cos', processId: 'p9', timestamp: null });
  assert.strictEqual(r.state.isProcessing, true);
  assert.strictEqual(r.state.latestText, '');
  assert.strictEqual(r.state.latestAgentId, null);
});

test('done with no tracked active process still finishes', () => {
  const r = reduce(createState(), seq.done('cos', 'p1'), {});
  assert.deepStrictEqual(types(r.effects), ['finish-processing']);
  assert.strictEqual(r.state.isProcessing, false);
});

// ── session capture ─────────────────────────────────────────────────────────

test('init: missing session id or missing conversation is a no-op', () => {
  const s = createState();
  assert.deepStrictEqual(reduce(s, { type: 'system', subtype: 'init' }, { convoExists: true }).effects, []);
  assert.deepStrictEqual(reduce(s, seq.initMsg('x', 'cos', 'p1'), { convoExists: false }).effects, []);
});

test('init: a delegate session never replaces an existing primary, and duplicates never rejoin the chain', () => {
  const ctx = { convoExists: true, convoAgentId: 'cos', hasPrimarySession: true, knownSessionIds: ['sess-dev'] };
  const r = reduce(createState(), seq.initMsg('sess-dev', 'dev', 'p2'), ctx);
  assert.deepStrictEqual(r.effects, [{
    type: 'set-session', sessionId: 'sess-dev', agentId: 'dev', setPrimary: false, addToChain: false,
  }]);
});

test('init: another agent\'s session joins the chain and never becomes the primary, even with no primary yet', () => {
  // Taking it as the primary when none was left had the conversation's own
  // agent resume a teammate's session on its next message.
  const ctx = { convoExists: true, convoAgentId: 'cos', hasPrimarySession: false, knownSessionIds: [] };
  const r = reduce(createState(), seq.initMsg('sess-dev', 'dev', 'p2'), ctx);
  assert.deepStrictEqual(r.effects, [{
    type: 'set-session', sessionId: 'sess-dev', agentId: 'dev', setPrimary: false, addToChain: true,
  }]);
});

test('init: the conversation\'s own agent\'s session becomes the primary when there is none', () => {
  const ctx = { convoExists: true, convoAgentId: 'cos', hasPrimarySession: false, knownSessionIds: [] };
  const r = reduce(createState(), seq.initMsg('sess-cos', 'cos', 'p1'), ctx);
  assert.strictEqual(r.effects[0].setPrimary, true);
});

test('init: a session stamped with no agent counts as the conversation\'s own agent\'s and becomes the primary', () => {
  const ctx = { convoExists: true, convoAgentId: 'cos', hasPrimarySession: false, knownSessionIds: [] };
  const message = seq.initMsg('sess-unstamped', 'cos', 'p1');
  delete message._agent;
  const r = reduce(createState(), message, ctx);
  assert.strictEqual(r.effects[0].setPrimary, true);
  assert.strictEqual(r.effects[0].agentId, 'cos');
});

// A window's record, kept as app.js keeps it: set-session applied as its
// executor applies it, and forget-session through forgetSession.
function windowRecord(convoAgentId) {
  const convo = { agentId: convoAgentId, sessionId: null, sessionIds: [] };
  let state = createState();
  return {
    convo,
    feed(msg) {
      const ctx = msg.subtype === 'init'
        ? { convoExists: true, convoAgentId: convo.agentId, hasPrimarySession: !!convo.sessionId, knownSessionIds: convo.sessionIds.map(s => s.sessionId) }
        : { hasPrimarySession: !!convo.sessionId };
      const r = reduce(state, msg, ctx);
      state = r.state;
      for (const ef of r.effects) {
        if (ef.type === 'set-session') {
          if (ef.setPrimary) convo.sessionId = ef.sessionId;
          if (ef.addToChain) convo.sessionIds.push({ sessionId: ef.sessionId, agentId: ef.agentId });
        } else if (ef.type === 'forget-session') {
          forgetSession(convo, ef.sessionId);
        }
      }
      return r.effects;
    },
  };
}

const FORGETS = {
  session_expired: { type: 'system', subtype: 'session_expired', sessionId: 'sess-cos' },
  info: { type: 'system', subtype: 'info', content: 'Previous session expired. Starting fresh.', expiredSessionId: 'sess-cos' },
};

function specialistFirstAfterForget(forget) {
  const w = windowRecord('cos');
  w.feed(seq.initMsg('sess-cos', 'cos', 'p1'));
  w.feed(seq.initMsg('sess-doc', 'rundock-guide', 'p2'));
  w.feed(forget);
  w.feed(seq.initMsg('sess-doc', 'rundock-guide', 'p3'));
  return w;
}

function assertNothingLeftForTheLead(w) {
  assert.strictEqual(w.convo.sessionId, null, 'the specialist\'s session was made the primary');
  assert.strictEqual(resumeSessionFor(w.convo, 'cos'), null, 'the lead was handed the specialist\'s session');
  assert.strictEqual(resumeSessionFor(w.convo, 'rundock-guide'), 'sess-doc');
  w.feed(seq.initMsg('sess-cos-2', 'cos', 'p4'));
  assert.strictEqual(w.convo.sessionId, 'sess-cos-2', 'the lead\'s fresh start becomes the primary');
  assert.strictEqual(resumeSessionFor(w.convo, 'cos'), 'sess-cos-2', 'and the lead\'s next message resumes it');
}

test('after session_expired forgets the lead\'s session, a specialist\'s init arriving first leaves the lead nothing to resume', () => {
  assertNothingLeftForTheLead(specialistFirstAfterForget(FORGETS.session_expired));
});

test('after an info naming the expired session forgets the lead\'s session, a specialist\'s init arriving first leaves the lead nothing to resume', () => {
  assertNothingLeftForTheLead(specialistFirstAfterForget(FORGETS.info));
});

test('a specialist records its session once and resumes its latest before and after the lead\'s session is forgotten', () => {
  for (const [kind, forget] of Object.entries(FORGETS)) {
    const w = windowRecord('cos');
    w.feed(seq.initMsg('sess-cos', 'cos', 'p1'));
    const [first] = w.feed(seq.initMsg('sess-doc', 'rundock-guide', 'p2'));
    assert.strictEqual(first.addToChain, true, `${kind}: the specialist's first session joins the chain`);
    assert.strictEqual(resumeSessionFor(w.convo, 'rundock-guide'), 'sess-doc', `${kind}: before the forget`);
    w.feed(forget);
    const [again] = w.feed(seq.initMsg('sess-doc', 'rundock-guide', 'p3'));
    assert.strictEqual(again.addToChain, false, `${kind}: a session already listed never rejoins`);
    assert.strictEqual(resumeSessionFor(w.convo, 'rundock-guide'), 'sess-doc', `${kind}: after the forget`);
    const [later] = w.feed(seq.initMsg('sess-doc-2', 'rundock-guide', 'p4'));
    assert.strictEqual(later.addToChain, true, `${kind}: a new session of the specialist's joins the chain`);
    assert.strictEqual(resumeSessionFor(w.convo, 'rundock-guide'), 'sess-doc-2', `${kind}: its latest`);
  }
});

test('info that names no session is a notice and forgets nothing, primary or not; notice never forgets', () => {
  // Blocked handoffs, spawn failures and resumes that failed for some other
  // reason all arrive as info. None of them says a session is gone.
  const s = createState();
  for (const content of ['Blocked a handoff to the writer', "Couldn't start Claude Code: permission denied.", 'Previous session expired. Starting fresh.']) {
    for (const hasPrimarySession of [true, false]) {
      assert.deepStrictEqual(reduce(s, { type: 'system', subtype: 'info', content }, { hasPrimarySession }).effects,
        [{ type: 'notice', content }], `${content} (primary ${hasPrimarySession})`);
    }
  }
  const notice = reduce(s, { type: 'system', subtype: 'notice', content: 'Write request approved' }, {});
  assert.deepStrictEqual(notice.effects, [{ type: 'notice', content: 'Write request approved' }]);
  assert.deepStrictEqual(reduce(s, { type: 'system', subtype: 'notice' }, {}).effects, [], 'notice without content is a no-op');
});

test('info naming the expired session forgets that session, and never clears the primary in its place', () => {
  const r = reduce(createState(), { type: 'system', subtype: 'info', content: 'Previous session expired. Starting fresh.', expiredSessionId: 'sess-writer-gone' }, { hasPrimarySession: true });
  assert.deepStrictEqual(r.effects, [
    { type: 'forget-session', sessionId: 'sess-writer-gone' },
    { type: 'notice', content: 'Previous session expired. Starting fresh.' },
  ], "a delegate's expiry clearing the primary threw away the orchestrator's live session");
});

test('session_expired forgets the named session and draws nothing; with no id it does nothing', () => {
  assert.deepStrictEqual(reduce(createState(), { type: 'system', subtype: 'session_expired', sessionId: 'sess-gone' }, {}).effects,
    [{ type: 'forget-session', sessionId: 'sess-gone' }]);
  assert.deepStrictEqual(reduce(createState(), { type: 'system', subtype: 'session_expired' }, {}).effects, []);
});

test('forgetSession drops the id as primary and from every place in the chain, and says it changed something', () => {
  const convo = { agentId: 'orch', sessionId: 'gone', sessionIds: [
    { sessionId: 'gone', agentId: 'orch' }, { sessionId: 'kept', agentId: 'writer' }, { sessionId: 'gone', agentId: 'orch' },
  ] };
  assert.strictEqual(forgetSession(convo, 'gone'), true);
  assert.strictEqual(convo.sessionId, null);
  assert.deepStrictEqual(convo.sessionIds, [{ sessionId: 'kept', agentId: 'writer' }]);
});

test('forgetSession leaves a record that does not hold the id exactly as it was', () => {
  const convo = { agentId: 'orch', sessionId: 'live', sessionIds: [{ sessionId: 'kept', agentId: 'writer' }] };
  const before = JSON.parse(JSON.stringify(convo));
  assert.strictEqual(forgetSession(convo, 'gone'), false);
  assert.deepStrictEqual(convo, before);
  const chainOnly = { agentId: 'orch', sessionId: 'live', sessionIds: [{ sessionId: 'gone', agentId: 'writer' }] };
  assert.strictEqual(forgetSession(chainOnly, 'gone'), true, 'a chain-only change still counts');
  assert.strictEqual(chainOnly.sessionId, 'live', 'and the primary it did not hold is untouched');
  assert.strictEqual(forgetSession(null, 'gone'), false);
  assert.strictEqual(forgetSession({ sessionId: null }, null), false, 'no id forgets nothing');
});

test('resumeSessionFor: the conversation\'s own agent resumes the primary, another agent its own last session', () => {
  const convo = { agentId: 'orch', sessionId: 'sess-orch', sessionIds: [
    { sessionId: 'sess-orch', agentId: 'orch' }, { sessionId: 'sess-writer-1', agentId: 'writer' }, { sessionId: 'sess-writer-2', agentId: 'writer' },
  ] };
  assert.strictEqual(resumeSessionFor(convo, 'orch'), 'sess-orch');
  assert.strictEqual(resumeSessionFor(convo, 'writer'), 'sess-writer-2', 'the latest, not the first');
  // The primary is the conversation's own agent's session whether or not the
  // chain lists it: an older record kept it there alone.
  const primaryOnly = { agentId: 'orch', sessionId: 'sess-orch-only', sessionIds: [{ sessionId: 'sess-writer-1', agentId: 'writer' }] };
  assert.strictEqual(resumeSessionFor(primaryOnly, 'orch'), 'sess-orch-only');
});

test('resumeSessionFor never hands one agent another agent\'s session', () => {
  // The delegate's own session was forgotten (Claude Code no longer had it),
  // so it has none left. Falling back to the primary resumed the
  // orchestrator's session under the delegate's name.
  const convo = { agentId: 'orch', sessionId: 'sess-orch', sessionIds: [{ sessionId: 'sess-orch', agentId: 'orch' }] };
  assert.strictEqual(resumeSessionFor(convo, 'writer'), null, 'no session of its own means a fresh start as itself');
  assert.strictEqual(resumeSessionFor({ agentId: 'orch', sessionId: null, sessionIds: [] }, 'orch'), null);
});

test('resumeSessionFor keeps the primary for a record that predates the chain', () => {
  assert.strictEqual(resumeSessionFor({ agentId: 'orch', sessionId: 'sess-old' }, 'writer'), 'sess-old');
  assert.strictEqual(resumeSessionFor({ agentId: 'orch', sessionId: 'sess-old', sessionIds: [] }, 'writer'), 'sess-old');
  assert.strictEqual(resumeSessionFor(null, 'writer'), null);
});

test('resumeSessionFor starts the conversation\'s own agent fresh when the chain lists its primary only under another agent', () => {
  // The record a page saved after taking a specialist's init as the primary.
  const convo = { agentId: 'chief-of-staff', sessionId: 'sess-doc', sessionIds: [{ sessionId: 'sess-doc', agentId: 'rundock-guide' }] };
  assert.strictEqual(resumeSessionFor(convo, 'chief-of-staff'), null);
  assert.strictEqual(resumeSessionFor(convo, 'rundock-guide'), 'sess-doc', 'the session\'s own agent still resumes it');
});

test('resumeSessionFor resumes a primary the chain lists under the conversation\'s agent as well as another', () => {
  const convo = { agentId: 'chief-of-staff', sessionId: 'sess-shared', sessionIds: [
    { sessionId: 'sess-shared', agentId: 'rundock-guide' }, { sessionId: 'sess-shared', agentId: 'chief-of-staff' },
  ] };
  assert.strictEqual(resumeSessionFor(convo, 'chief-of-staff'), 'sess-shared');
});

test('resumeSessionFor resumes a primary listed under an entry that names no agent', () => {
  const alone = { agentId: 'chief-of-staff', sessionId: 'sess-unnamed', sessionIds: [{ sessionId: 'sess-unnamed' }] };
  assert.strictEqual(resumeSessionFor(alone, 'chief-of-staff'), 'sess-unnamed');
  const beside = { agentId: 'chief-of-staff', sessionId: 'sess-unnamed', sessionIds: [
    { sessionId: 'sess-unnamed', agentId: 'rundock-guide' }, { sessionId: 'sess-unnamed' },
  ] };
  assert.strictEqual(resumeSessionFor(beside, 'chief-of-staff'), 'sess-unnamed', 'beside an entry that names another agent');
});

// ── streaming ───────────────────────────────────────────────────────────────

test('stream_event without an event payload is a no-op', () => {
  assert.deepStrictEqual(reduce(createState(), { type: 'stream_event' }, { isActive: true }).effects, []);
});

test('deltas accumulate raw text without render effects when the conversation is inactive', () => {
  const r = reduce(createState(), seq.relay({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } } }, 'cos', 'p1'), { isActive: false });
  assert.strictEqual(r.state.streamingRawText, 'hi');
  assert.deepStrictEqual(r.effects, []);
  assert.strictEqual(r.state.hasStreamingBubble, false);
});

test('a tool use inserts a paragraph break before the next delta (only once, only after text)', () => {
  let state = createState();
  const ctx = { isActive: false };
  state = reduce(state, { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Read' } } }, ctx).state;
  // No prior text: no break inserted.
  state = reduce(state, { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Reading.' } } }, ctx).state;
  assert.strictEqual(state.streamingRawText, 'Reading.');
  state = reduce(state, { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Read' } } }, ctx).state;
  state = reduce(state, { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Done.' } } }, ctx).state;
  assert.strictEqual(state.streamingRawText, 'Reading.\n\nDone.');
  state = reduce(state, { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: ' More.' } } }, ctx).state;
  assert.strictEqual(state.streamingRawText, 'Reading.\n\nDone. More.', 'break applies to the first delta only');
});

test('tool use: status effect when active, file refresh only for file-writing tools', () => {
  const start = (name) => ({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name } } });
  const active = reduce(createState(), start('Write'), { isActive: true });
  assert.deepStrictEqual(types(active.effects), ['ensure-tool-status', 'schedule-file-refresh']);
  const readOnly = reduce(createState(), start('Grep'), { isActive: true });
  assert.deepStrictEqual(types(readOnly.effects), ['ensure-tool-status']);
  const inactive = reduce(createState(), start('Edit'), { isActive: false });
  assert.deepStrictEqual(types(inactive.effects), ['schedule-file-refresh'], 'refresh fires regardless of focus');
});

test('silent turns suppress the tool status but still track afterToolUse', () => {
  const s = { ...createState(), silentTurn: true };
  const r = reduce(s, { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Grep' } } }, { isActive: true });
  assert.deepStrictEqual(r.effects, []);
  assert.strictEqual(r.state.afterToolUse, true);
});

test('render-stream-text strips complete, standalone and partially streamed RUNDOCK markers', () => {
  const raw = 'Before <!-- RUNDOCK:SAVE_AGENT name=x -->\nsecret\n<!-- /RUNDOCK:SAVE_AGENT --> mid <!-- RUNDOCK:RETURN --> after <!-- RUNDOCK:DELEG';
  const r = reduce(createState(), { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: raw } } }, { isActive: true });
  const render = r.effects.find(e => e.type === 'render-stream-text');
  assert.strictEqual(render.text, 'Before  mid  after ');
  assert.strictEqual(r.state.streamingRawText, raw, 'raw text keeps the markers for the result scan');
});

test('the streaming bubble starts once, attributed to the message agent then the delegation fallback', () => {
  const delta = { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } } };
  let r = reduce({ ...createState(), activeAgentId: 'dev' }, delta, { isActive: true });
  assert.strictEqual(r.effects[0].type, 'start-streaming-bubble');
  assert.strictEqual(r.effects[0].agentId, 'dev');
  r = reduce(r.state, delta, { isActive: true });
  assert.deepStrictEqual(types(r.effects), ['render-stream-text'], 'no second bubble');
});

// ── assistant fallback ──────────────────────────────────────────────────────

test('assistant records latestText; tool_use blocks update the status only when active', () => {
  const msg = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Answer.' }, { type: 'tool_use', name: 'Read' }] }, _agent: 'cos' };
  const active = reduce(createState(), msg, { isActive: true });
  assert.strictEqual(active.state.latestText, 'Answer.');
  assert.strictEqual(active.state.latestAgentId, 'cos');
  assert.deepStrictEqual(types(active.effects), ['update-tool-status']);
  const inactive = reduce(createState(), msg, { isActive: false });
  assert.deepStrictEqual(inactive.effects, []);
  assert.deepStrictEqual(reduce(createState(), { type: 'assistant' }, {}).effects, [], 'no content is a no-op');
});

test('result falls back to the assistant text only when no deltas were seen', () => {
  const ctx = { isActive: true, viewingChat: true, convoExists: true, convoInWorkspace: true, delegationTriggered: false };
  // No deltas, empty result field: assistant fallback wins.
  const fromAssistant = reduce({ ...createState(), latestText: 'Fallback answer.', latestAgentId: 'cos' }, { type: 'result', result: '' }, ctx);
  assert.strictEqual(fromAssistant.effects.find(e => e.type === 'finalize-agent-message').text, 'Fallback answer.');
  // Deltas seen: streamed text wins over both result and assistant text.
  const fromStream = reduce({ ...createState(), streamingRawText: 'Streamed.', latestText: 'Fallback.' }, { type: 'result', result: 'ResultField.' }, ctx);
  assert.strictEqual(fromStream.effects.find(e => e.type === 'finalize-agent-message').text, 'Streamed.');
});

// ── result finalisation ─────────────────────────────────────────────────────

const RESULT_CTX = { isActive: true, viewingChat: true, convoExists: true, convoInWorkspace: true, delegationTriggered: false };

test('a short answer without streaming renders as a fresh message, not a bubble re-render', () => {
  const r = reduce({ ...createState(), latestText: 'Forty.' }, { type: 'result', result: '', _agent: 'cos' }, RESULT_CTX);
  assert.deepStrictEqual(types(r.effects), [
    'finalize-agent-message', 'remove-thinking-indicator', 'append-final-message', 'finish-processing', 'render-convo-list',
  ]);
  assert.strictEqual(r.effects[2].text, 'Forty.', 'short answers on normal turns must never be swallowed');
});

test('an empty result on an inactive conversation only finishes and re-renders the list', () => {
  const r = reduce(createState(), { type: 'result', result: '' }, { ...RESULT_CTX, isActive: false });
  assert.deepStrictEqual(types(r.effects), ['finish-processing', 'render-convo-list']);
});

test('a finalised message marks the conversation unread when not being viewed', () => {
  const r = reduce({ ...createState(), streamingRawText: 'Hello there world.' }, { type: 'result' }, { ...RESULT_CTX, isActive: false, viewingChat: false });
  assert.deepStrictEqual(types(r.effects), ['finalize-agent-message', 'mark-unread', 'finish-processing', 'render-convo-list']);
});

test('silent-park no-op heuristic: park context plus sentinel/short/stock text suppresses the turn', () => {
  const park = (state, text) => reduce({ ...createState(), ...state }, { type: 'result', result: text }, RESULT_CTX);
  // Sentinel makes its own park context.
  assert.deepStrictEqual(types(park({}, '<silent>').effects), ['suppress-silent-park', 'finish-processing', 'render-convo-list']);
  // Server-flagged silent turn with a stock acknowledgement.
  assert.deepStrictEqual(types(park({ silentTurn: true }, 'Understood.').effects), ['suppress-silent-park', 'finish-processing', 'render-convo-list']);
  // Park context but a real answer: renders normally.
  const real = park({ silentTurn: true }, 'Here is a full considered answer to the question.');
  assert.ok(types(real.effects).includes('finalize-agent-message'));
  // Normal turn, short answer: the heuristic must NOT apply.
  const short = park({}, 'Ten.');
  assert.ok(types(short.effects).includes('finalize-agent-message'));
  // Empty text is never treated as a park (matches the old `isNoOp && responseText` guard).
  assert.deepStrictEqual(types(park({ silentTurn: true }, '').effects), ['remove-thinking-indicator', 'finish-processing', 'render-convo-list']);
});

test('silent park during a delegation does not finish processing', () => {
  const r = reduce({ ...createState(), silentTurn: true }, { type: 'result', result: '<silent>' }, { ...RESULT_CTX, delegationTriggered: true });
  assert.deepStrictEqual(types(r.effects), ['suppress-silent-park', 'render-convo-list']);
  assert.strictEqual(r.state.isProcessing, false, 'processing flag untouched (was false)');
});

test('result resets the streaming fields and the silent flag', () => {
  const s = { ...createState(), streamingRawText: 'Text here for you.', latestText: 'x', latestAgentId: 'cos', silentTurn: false, hasStreamingBubble: true };
  const r = reduce(s, { type: 'result' }, RESULT_CTX);
  assert.strictEqual(r.state.streamingRawText, '');
  assert.strictEqual(r.state.latestText, '');
  assert.strictEqual(r.state.latestAgentId, null);
  assert.strictEqual(r.state.hasStreamingBubble, false);
  assert.strictEqual(r.state.silentTurn, false);
});

// ── agent_switch / delegation ───────────────────────────────────────────────

const SWITCH_CTX = { isActive: true, convoAgentId: 'cos', toAgentExists: true, toAgentType: 'specialist', fromAgentExists: true };

test('a connector issue is never in the streamed text once its opening has arrived, and the words after it are', () => {
  const marker = '<!-- RUNDOCK:CONNECTOR_ISSUE name=claude.ai Fernmail -->';
  const raw = `I couldn't look.${marker} Ask me again.${marker}<!-- RUNDOCK:SAVE_SKILL name=x -->\nbody\n<!-- /RUNDOCK:SAVE_SKILL --> Done.`;
  let state = createState();
  let shown = '';
  for (let i = 0; i < raw.length; i++) {
    const r = reduce(state, { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: raw[i] } } }, { isActive: true });
    state = r.state;
    shown = r.effects.find((ef) => ef.type === 'render-stream-text').text;
    assert.doesNotMatch(shown, /RUNDOCK:|Fernmail/, `after ${i + 1} characters`);
  }
  assert.strictEqual(shown, "I couldn't look. Ask me again. Done.");
});

test('agent_switch promotes in-progress streamed text with markers stripped', () => {
  const s = { ...createState(), streamingRawText: 'Handing off now.\n<!-- RUNDOCK:DELEGATE agent=dev -->\nbrief\n<!-- /RUNDOCK:DELEGATE -->', hasStreamingBubble: true };
  const r = reduce(s, seq.agentSwitch('cos', 'dev', 'p2'), SWITCH_CTX);
  const promote = r.effects.find(e => e.type === 'promote-handoff-message');
  assert.strictEqual(promote.text, 'Handing off now.');
  assert.strictEqual(promote.agentId, 'cos', 'attributed to the outgoing agent');
  assert.deepStrictEqual(promote.attribution, { agentId: null, processId: 'p2', timestamp: null });
  assert.strictEqual(r.state.hasStreamingBubble, false);
  assert.strictEqual(r.state.streamingRawText, '');
});

test('agent_switch with marker-only streamed text promotes nothing', () => {
  const s = { ...createState(), streamingRawText: '<!-- RUNDOCK:DELEGATE agent=dev -->\nbrief\n<!-- /RUNDOCK:DELEGATE -->' };
  const r = reduce(s, seq.agentSwitch('cos', 'dev', 'p2'), SWITCH_CTX);
  assert.strictEqual(r.effects.find(e => e.type === 'promote-handoff-message'), undefined);
});

// THE TURN THAT STREAMED NOTHING. An agent delegating with a bare tool_use
// block makes no streaming bubble, so there is nothing to promote and the
// handoff was silent on screen while being correct in the transcript. The
// server carries the line on this message for exactly that case.
test('agent_switch promotes the carried line when nothing was streamed', () => {
  const s = { ...createState(), streamingRawText: '', hasStreamingBubble: false };
  const msg = { ...seq.agentSwitch('cos', 'dev', 'p2'), handoffLine: 'Handing to Dev to build the importer.' };
  const r = reduce(s, msg, SWITCH_CTX);
  const promote = r.effects.find(e => e.type === 'promote-handoff-message');
  assert.ok(promote, 'a turn with no streamed text still produces one to render');
  assert.strictEqual(promote.text, 'Handing to Dev to build the importer.');
  assert.strictEqual(promote.agentId, 'cos', 'attributed to the agent that is leaving');
});

test('streamed text wins over the carried line, so a turn never renders twice', () => {
  // Belt and braces against the server sending both: the agent's own words are
  // already on screen, and promoting the carried line would replace them.
  const s = { ...createState(), streamingRawText: 'I will take this to Dev.', hasStreamingBubble: true };
  const msg = { ...seq.agentSwitch('cos', 'dev', 'p2'), handoffLine: 'Handing to Dev.' };
  const r = reduce(s, msg, SWITCH_CTX);
  const promote = r.effects.find(e => e.type === 'promote-handoff-message');
  assert.strictEqual(promote.text, 'I will take this to Dev.',
    'what the agent actually said is what appears');
});

test('a blank carried line promotes nothing', () => {
  const s = { ...createState(), streamingRawText: '' };
  const msg = { ...seq.agentSwitch('cos', 'dev', 'p2'), handoffLine: '   ' };
  const r = reduce(s, msg, SWITCH_CTX);
  assert.strictEqual(r.effects.find(e => e.type === 'promote-handoff-message'), undefined,
    'whitespace is not a sentence, and an empty bubble is worse than none');
});

test('agent_switch to an unknown agent: no divider, no header, no processing start', () => {
  const ctx = { ...SWITCH_CTX, toAgentExists: false, toAgentType: null, fromAgentExists: true };
  const r = reduce(createState(), seq.agentSwitch('cos', 'ghost', 'p2'), ctx);
  // remove-thinking-indicator joins the stream here: control has moved, so the
  // outgoing agent's indicator describes nobody. Left in place, the tool-status
  // handlers find it by id and write the INCOMING agent's activity into it,
  // which put a specialist's file reads and web fetches inside the previous
  // agent's bubble.
  assert.deepStrictEqual(types(r.effects), ['clear-outgoing-working', 'clear-streaming-bubble', 'remove-thinking-indicator', 'render-convo-list']);
  assert.strictEqual(r.state.delegationActive, false);
  assert.strictEqual(r.state.activeAgentId, 'ghost');
});

test('a forward silent agent_switch draws no divider but still clears the outgoing agent and moves control', () => {
  // A forward switch with no returning flag: a silent RETURN draws the
  // handback (below). THE REGRESSION THIS PINS. A pipeline-complete handback spawns the
  // orchestrator only to park, and drawing its arrival showed an agent joining
  // and then doing nothing, which reads as a hang. That was first fixed by not
  // sending the switch at all, on the stated reasoning that nothing downstream
  // depended on it. Four things do: activeAgentId, delegationActive, the
  // outgoing agent's working indicator, and the chat header. Withholding the
  // message left the conversation marked delegated with the DEPARTED
  // specialist still showing as working, which is the same hang moved onto the
  // other agent, and it went unnoticed because the only test watched for the
  // divider rather than for any of those.
  const ctx = { ...SWITCH_CTX, toAgentType: 'orchestrator' };
  const msg = { ...seq.agentSwitch('dev', 'cos', 'p3'), silent: true };
  const r = reduce({ ...createState(), activeAgentId: 'dev', delegationActive: true }, msg, ctx);

  assert.strictEqual(r.effects.find(e => e.type === 'show-delegation-divider'), undefined,
    'nothing is drawn for an agent that will say nothing');
  assert.ok(r.effects.some(e => e.type === 'clear-outgoing-working' && e.outgoingAgentId === 'dev'),
    'but the agent that left stops showing as working, which is the whole point');
  assert.ok(r.effects.some(e => e.type === 'remove-thinking-indicator'),
    'and its thinking indicator goes, so the next agent\'s activity is not written into it');
  assert.ok(r.effects.some(e => e.type === 'update-chat-header' && e.toAgentId === 'cos'),
    'and the header names who actually holds the conversation now');
  assert.strictEqual(r.state.activeAgentId, 'cos', 'control really moved');
  assert.strictEqual(r.state.delegationActive, false, 'and the conversation is no longer delegated');
});

test('a switch that is not silent still draws the divider', () => {
  // The other direction, so the flag is proven to be what decides rather than
  // the divider having quietly stopped being emitted at all. A FORWARD
  // delegation, because a return draws whatever the flag says.
  const ctx = { ...SWITCH_CTX, toAgentType: 'specialist' };
  const r = reduce(createState(), seq.agentSwitch('cos', 'dev', 'p3'), ctx);
  assert.deepStrictEqual(r.effects.filter(e => e.type === 'show-delegation-divider')
    .map(e => [e.fromAgentId, e.toAgentId, e.isReturn]), [['cos', 'dev', false]],
  'somebody arriving to take the work is announced, with who handed it over');
});

test('a return without silent draws the handback, naming both agents', () => {
  // A person needs to see who has the conversation at each handover, and a
  // return is a handover too: without it, a teammate that stopped and one
  // that finished looked the same.
  const ctx = { ...SWITCH_CTX, toAgentType: 'orchestrator' };
  const r = reduce(createState(), seq.agentSwitch('dev', 'cos', 'p3', { returning: true }), ctx);
  assert.deepStrictEqual(r.effects.filter(e => e.type === 'show-delegation-divider')
    .map(e => [e.fromAgentId, e.toAgentId, e.isReturn]), [['dev', 'cos', true]]);
  assert.strictEqual(r.state.activeAgentId, 'cos', 'control still moved');
  assert.ok(r.effects.some(e => e.type === 'update-chat-header' && e.toAgentId === 'cos'),
    'and the header still names who holds the conversation');
});

test('a silent return still draws the handback', () => {
  // A parent that parks says nothing after the return, which is exactly when
  // the line matters most: it is the only sign the work came back.
  const ctx = { ...SWITCH_CTX, toAgentType: 'orchestrator' };
  const msg = { ...seq.agentSwitch('dev', 'cos', 'p3', { returning: true }), silent: true };
  const r = reduce({ ...createState(), activeAgentId: 'dev', delegationActive: true }, msg, ctx);
  assert.deepStrictEqual(r.effects.filter(e => e.type === 'show-delegation-divider')
    .map(e => [e.fromAgentId, e.toAgentId, e.isReturn]), [['dev', 'cos', true]]);
  assert.ok(!r.effects.some(e => e.type === 'start-processing'), 'a silent return starts no processing');
});

test('a switch that carries a failure draws no divider, whichever way it points', () => {
  // The failure line takes the handback's place, so a stopped teammate never
  // reads as one that handed back.
  const failed = { code: 1, signal: null, reason: 'exit code 1' };
  const ctx = { ...SWITCH_CTX, toAgentType: 'orchestrator' };
  for (const msg of [
    { ...seq.agentSwitch('dev', 'cos', 'p3', { returning: true }), failed },
    { ...seq.agentSwitch('dev', 'cos', 'p3', { returning: true }), failed, silent: true },
    { ...seq.agentSwitch('cos', 'dev', 'p3'), failed },
  ]) {
    const r = reduce({ ...createState(), activeAgentId: 'dev', delegationActive: true }, msg, ctx);
    assert.ok(!r.effects.some(e => e.type === 'show-delegation-divider'), JSON.stringify(msg));
    assert.ok(r.effects.some(e => e.type === 'update-chat-header'), 'control still moves');
  }
});

test('agent_switch on an inactive conversation updates state but skips the view effects', () => {
  const r = reduce(createState(), seq.agentSwitch('cos', 'dev', 'p2'), { ...SWITCH_CTX, isActive: false });
  assert.deepStrictEqual(types(r.effects), ['clear-outgoing-working', 'clear-streaming-bubble', 'render-convo-list', 'start-processing']);
  assert.strictEqual(r.state.delegationActive, true);
  assert.strictEqual(r.state.isProcessing, true);
});

test('agent_switch with no outgoing agent identity skips the working-indicator clear', () => {
  const r = reduce(createState(), seq.agentSwitch(null, 'dev', 'p2'), { ...SWITCH_CTX, convoAgentId: undefined, fromAgentExists: false });
  assert.strictEqual(r.effects.find(e => e.type === 'clear-outgoing-working'), undefined);
});

test('attribution fields default to null when the message omits them', () => {
  const r = reduce(createState(), { type: 'system', subtype: 'done' }, {});
  assert.deepStrictEqual(r.effects[0].attribution, { agentId: null, processId: null, timestamp: null });
});

// ── stream-inactivity watchdog (re-gate R1) ─────────────────────────────────
// The glue's 90s safety-net interval must make its finish decision against
// the CURRENT state object: reduce() returns fresh objects and the glue
// reassigns convoState[convoId], so a closure over the object captured when
// the interval was armed goes stale and would auto-finish every long turn
// mid-stream. The decision itself lives here (watchdogVerdict) so it is
// directly testable; a source pin in regression.test.js guards the live
// lookup in app.js.

test('watchdogVerdict: waits under the idle limit, finishes over it, stops once the turn ended', () => {
  const now = 1000000;
  const working = { ...createState(), isProcessing: true, lastStreamActivity: now - 1000 };
  assert.deepStrictEqual(watchdogVerdict(working, now), { action: 'wait', idleMs: 1000 });
  const idle = { ...createState(), isProcessing: true, lastStreamActivity: now - 90001 };
  assert.deepStrictEqual(watchdogVerdict(idle, now), { action: 'finish', idleMs: 90001 });
  const done = { ...createState(), isProcessing: false, lastStreamActivity: now - 90001 };
  assert.strictEqual(watchdogVerdict(done, now).action, 'stop');
});

test('watchdogVerdict: exactly the idle limit still waits (strictly-greater threshold, as before)', () => {
  const now = 500000;
  const s = { ...createState(), isProcessing: true, lastStreamActivity: now - 90000 };
  assert.strictEqual(watchdogVerdict(s, now).action, 'wait');
});

test('watchdogVerdict: a caller-supplied idle limit overrides the 90s default', () => {
  const now = 500000;
  const s = { ...createState(), isProcessing: true, lastStreamActivity: now - 300 };
  assert.strictEqual(watchdogVerdict(s, now, 200).action, 'finish');
  assert.strictEqual(watchdogVerdict(s, now, 400).action, 'wait');
});

test('lastStreamActivity survives reducer reassignment; the live lookup stays fresh while a captured reference goes stale', () => {
  // Reproduces the exact bug shape: the glue arms the watchdog, then the
  // first reduced server message replaces convoState[convoId] with a fresh
  // object. Activity refreshes land on the CURRENT object only.
  const convoState = {};
  convoState.c1 = Object.assign(createState(), { isProcessing: true, lastStreamActivity: 1000 });
  const captured = convoState.c1; // what a stale closure would hold
  const r = reduce(convoState.c1, { type: 'system', subtype: 'process_started', _processId: 'p1' }, {});
  convoState.c1 = r.state; // the glue's reassignment
  assert.notStrictEqual(convoState.c1, captured, 'reduce returned a fresh object (the hazard is real)');
  assert.strictEqual(convoState.c1.lastStreamActivity, 1000, 'glue-owned activity field carried through reduce');
  convoState.c1.isProcessing = true;
  const now = 1000 + 95000;
  convoState.c1.lastStreamActivity = now - 50; // a delta just arrived (handleStreamEvent bumps the current object)
  assert.strictEqual(watchdogVerdict(convoState.c1, now).action, 'wait', 'live lookup sees the fresh activity');
  assert.strictEqual(watchdogVerdict(captured, now).action, 'finish', 'the captured object froze: deciding on it would kill a live turn');
});

// ── system/keepalive (re-gate R2) ───────────────────────────────────────────
// Quiet Claude Code and Codex turns (a summary, long tools, silent reasoning)
// emit no stream events; the server's 25s keepalive keeps the watchdog honest.
// The reducer bumps the activity clock from ctx.now (wall clock stays in the
// glue) and renders nothing.

test('keepalive bumps lastStreamActivity to the glue-supplied wall clock with no effects', () => {
  const s = { ...createState(), isProcessing: true, activeProcessId: 'p1', lastStreamActivity: 500 };
  const r = reduce(s, { type: 'system', subtype: 'keepalive', _processId: 'p1' }, { now: 99999 });
  assert.strictEqual(r.state.lastStreamActivity, 99999, 'keepalive counts as stream activity');
  assert.deepStrictEqual(r.effects, [], 'no render effect');
});

test('a keepalive from a stale process is dropped without touching the activity clock', () => {
  const s = { ...createState(), isProcessing: true, activeProcessId: 'p2', lastStreamActivity: 500 };
  const r = reduce(s, { type: 'system', subtype: 'keepalive', _processId: 'p1' }, { now: 99999 });
  assert.strictEqual(r.state.lastStreamActivity, 500, 'stale keepalive must not keep a superseded turn "alive"');
});

// A Claude Code turn goes quiet too: while it summarizes a long conversation,
// thinks, runs a long command or waits on a card. The server sends it the same
// keepalive, so the same reducer and the same watchdog decide.

const keepalive = (convoId, processId) => ({ type: 'system', subtype: 'keepalive', _agent: 'alpha', _conversationId: convoId, _processId: processId });

test('a keepalive for the active process moves only the activity clock, and draws nothing', () => {
  const s = { ...createState(), isProcessing: true, activeProcessId: 'p1', activeAgentId: 'alpha', latestText: 'so far', lastStreamActivity: 500 };
  const r = reduce(s, keepalive('c1', 'p1'), { now: 99999 });
  assert.deepStrictEqual(r.state, { ...s, lastStreamActivity: 99999 }, 'nothing but the clock moves');
  assert.deepStrictEqual(r.effects, [], 'no row, no status line, no render');
});

test('a keepalive for one conversation changes nothing in another', () => {
  // The glue reduces a keepalive against the conversation it names, so the
  // other conversation is never handed it. Handed it anyway, its process id
  // is not that conversation's, and it is dropped.
  const a = { ...createState(), isProcessing: true, activeProcessId: 'pA', lastStreamActivity: 100 };
  const b = { ...createState(), isProcessing: true, activeProcessId: 'pB', lastStreamActivity: 200 };
  const convoState = { a, b };
  const msg = keepalive('a', 'pA');
  convoState[msg._conversationId] = reduce(convoState[msg._conversationId], msg, { now: 5000 }).state;
  assert.strictEqual(convoState.a.lastStreamActivity, 5000, 'its own conversation counts it');
  assert.strictEqual(convoState.b, b, 'the other conversation is not touched');

  const handed = reduce(b, msg, { now: 5000 });
  assert.strictEqual(handed.state, b, 'another conversation\'s keepalive changes nothing');
  assert.deepStrictEqual(handed.effects, []);
});

test('keepalives every 25 seconds hold a quiet summary as working past the idle limit, and the result still ends it', () => {
  const t0 = 1000000;
  let s = { ...createState(), isProcessing: true, activeProcessId: 'p1', activeAgentId: 'alpha', lastStreamActivity: t0 };
  s = reduce(s, { type: 'system', subtype: 'status', status: 'compacting', _agent: 'alpha', _processId: 'p1' }, {}).state;

  // 200 seconds of quiet, a keepalive every 25 seconds, the watchdog asked
  // every second as its interval asks.
  for (let t = t0 + 1000; t <= t0 + 200000; t += 1000) {
    if ((t - t0) % 25000 === 0) s = reduce(s, keepalive('c1', 'p1'), { now: t }).state;
    assert.strictEqual(watchdogVerdict(s, t).action, 'wait', `still working ${(t - t0) / 1000}s into the quiet`);
  }

  const boundary = reduce(s, { type: 'system', subtype: 'compact_boundary', uuid: 'cb-1', _agent: 'alpha', _processId: 'p1' }, { knownCompactionKeys: [] });
  assert.deepStrictEqual(boundary.effects.map(e => e.type), ['insert-compaction-divider'], 'the divider is drawn as today');
  const done = reduce(boundary.state, { type: 'result', result: 'The answer.', _agent: 'alpha', _processId: 'p1' }, RESULT_CTX);
  assert.ok(done.effects.some(e => e.type === 'finish-processing'), 'the result finishes the turn');
  assert.strictEqual(watchdogVerdict(done.state, t0 + 201000).action, 'stop', 'and the watchdog stands down');
});

test('with no keepalive and no stream activity, the watchdog still finishes a turn after 90 seconds', () => {
  const t0 = 1000000;
  let s = { ...createState(), isProcessing: true, activeProcessId: 'p1', lastStreamActivity: t0 };
  s = reduce(s, { type: 'system', subtype: 'status', status: 'compacting', _processId: 'p1' }, {}).state;
  assert.strictEqual(watchdogVerdict(s, t0 + 90000).action, 'wait', 'the limit is 90 seconds, not less');
  assert.deepStrictEqual(watchdogVerdict(s, t0 + 90001), { action: 'finish', idleMs: 90001 }, 'and not more');
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'public', 'conversation-state.js'), 'utf8');
  assert.match(src, /const WATCHDOG_IDLE_LIMIT_MS = 90000;/, 'the limit itself is unchanged');
});

test('a silent switch never starts a working indicator, even for a specialist', () => {
  // The gate above it asks whether the INCOMING agent is the orchestrator,
  // which is not the same question as whether this is a restoration. A
  // mid-level lead restored to park is a specialist, so that gate let a
  // working indicator through for an agent that will never speak: the hang
  // the silent flag exists to remove, in the one shape it was added for.
  const ctx = { ...SWITCH_CTX, toAgentType: 'specialist' };
  const msg = { ...seq.agentSwitch('ana', 'wren', 'p4'), silent: true };
  const r = reduce({ ...createState(), activeAgentId: 'ana', delegationActive: true }, msg, ctx);

  assert.strictEqual(r.effects.find(e => e.type === 'start-processing'), undefined,
    'nothing claims a turn is coming when the switch says one is not');
  assert.strictEqual(r.state.isProcessing, false, 'and the state does not show it as working');

  // The same switch WITHOUT the flag still starts one, so the flag is proven
  // to be what decides rather than the indicator having quietly gone away.
  const loud = reduce({ ...createState(), activeAgentId: 'ana', delegationActive: true },
    seq.agentSwitch('ana', 'wren', 'p4'), ctx);
  assert.ok(loud.effects.some(e => e.type === 'start-processing'),
    'an ordinary delegation still shows the delegate as working');
});

// ── The line naming a file two helpers edited ──────────────────────────────

test('a room_overlap line shows its words, beside a delegate_stopped line that shows its own', () => {
  const line = (subtype, extra) => ({ type: 'system', subtype, _conversationId: 'c1', content: 'Ash and Rowan both edited Rates.md.', ...extra });
  const state = { ...createState(), activeProcessId: 'p1', isProcessing: true };
  const r = reduce(state, line('room_overlap'), {});
  assert.deepStrictEqual(r.effects, [{ type: 'show-overlap', content: 'Ash and Rowan both edited Rates.md.' }]);
  assert.deepStrictEqual(r.state, state, 'and a turn in progress is left as it is');
  assert.deepStrictEqual(reduce(state, line('delegate_stopped'), {}).effects, [{ type: 'show-delegate-stopped', content: 'Ash and Rowan both edited Rates.md.' }]);
  // Only the server's own line has no process id; a lead's own printing has.
  for (const bad of [{ _processId: 'p1' }, { _processId: null }, { content: '' }, { content: null }, { content: 42 }, { content: undefined }]) {
    assert.deepStrictEqual(reduce(state, line('room_overlap', bad), {}).effects, [], JSON.stringify(bad));
  }
});

// ── A lead's helpers: the cards a process keeps, and the wake ──────────────

// Passes as it always has, by design: a new process still clears every card.
// The sibling that shares its setup and fails before the change is "a
// process_started for the process already running keeps every permission card".
test('a process_started for a new process removes every permission card, as it always has', () => {
  const r = reduce({ ...createState(), activeProcessId: 'p1' }, { type: 'system', subtype: 'process_started', _processId: 'p2' }, {});
  assert.deepStrictEqual(types(r.effects), ['remove-permission-cards']);
  assert.strictEqual(r.state.activeProcessId, 'p2');
});

test('a process_started for the process already running keeps every permission card', () => {
  const r = reduce({ ...createState(), activeProcessId: 'p1', streamingRawText: 'kept' }, { type: 'system', subtype: 'process_started', _processId: 'p1' }, {});
  assert.deepStrictEqual(types(r.effects), [], 'no card is removed');
  assert.deepStrictEqual([r.state.activeProcessId, r.state.streamingRawText], ['p1', 'kept'], 'the process carries on');
});

test('a helpers_wake starts processing for the lead\'s next turn and removes no card', () => {
  const msg = { type: 'system', subtype: 'helpers_wake', _conversationId: 'c1', _processId: 'p1', _agent: 'wren' };
  const r = reduce({ ...createState(), activeProcessId: 'p1' }, msg, {});
  assert.strictEqual(r.state.isProcessing, true, 'processing');
  assert.deepStrictEqual(r.effects, [{ type: 'start-processing', attribution: { agentId: 'wren', processId: 'p1', timestamp: null } }]);
  const again = reduce(r.state, msg, {});
  assert.deepStrictEqual([again.state.isProcessing, again.effects], [true, []], 'a second wake while it replies starts nothing more');
});
