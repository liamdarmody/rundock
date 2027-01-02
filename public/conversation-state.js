'use strict';
// Per-conversation state machine for Rundock's client. Pure decision logic
// extracted from the WebSocket message handlers in app.js (process lifecycle,
// streaming, result finalisation, delegation) so it is unit-testable under
// node --test. Same UMD pattern as markers.js: loads as a classic script in
// the browser, requires directly in Node.
//
// reduce(state, message, ctx) -> { state, effects } where effects are
// declarative objects that app.js's glue executes 1:1 against the DOM and
// WebSocket. ctx carries read-only outside facts the decision needs
// (isActive, convoAgentId, toAgentType, delegationTriggered, ...). The
// reducer never touches the DOM: the streaming bubble element stays in
// app.js glue and is tracked here only as the boolean hasStreamingBubble.
//
// Attribution contract: effects representing lifecycle and delegation
// transitions (start-processing, finish-processing, show-delegation-divider,
// promote-handoff-message, finalize-agent-message) carry an `attribution`
// object { agentId, processId, timestamp } populated from the message's
// _agent/_processId/_timestamp when provided (null otherwise); a future
// decision ledger consumes the effect stream.
//
// Behaviour contract (pinned by test/unit/conversation-state.test.js):
//   - Stale-process gating: a message carrying a _processId that differs
//     from activeProcessId is dropped (drop-stale effect, no state change).
//   - system/done only finishes processing when the process ids match (or
//     either side has none); a mismatched done is suppressed.
//   - Streaming deltas always accumulate raw text; rendering effects are
//     emitted only when the conversation is active and the turn isn't
//     silent. The first delta of a turn starts the streaming bubble.
//   - The assistant message records latestText as the result-time fallback:
//     result text resolves as streamingRawText || result || latestText.
//   - Silent-park no-op turns (silentTurn flag or <silent> sentinel, and the
//     stripped text is under 10 chars or a stock acknowledgement) suppress
//     rendering entirely instead of finalising a message.
//   - agent_switch promotes any in-progress streamed text to a permanent
//     handoff message (markers stripped) before resetting streaming state.
//   - cancelled and a process_started carrying a NEW process id both cut the
//     streaming accumulators (streamingRawText/latestText): a stopped or
//     superseded turn's partial text must never leak into the next turn's
//     rendered answer. The already-rendered partial bubble stays in the DOM
//     as the stopped reply (detached, never removed).
//   - A session Claude Code no longer has is forgotten by id, wherever the
//     conversation stores it (session_expired, or info naming
//     expiredSessionId), so it is never resumed again. Info that names no
//     session forgets nothing: it is a notice like any other.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./markers.js'));
  else root.RundockConversationState = factory(root.RundockMarkers);
}(typeof self !== 'undefined' ? self : this, function (RundockMarkers) {

  // Initial per-conversation reducer state. app.js keeps DOM/glue fields
  // (currentStreamingMsg, processingTimeout, lastStreamActivity) alongside
  // these on the same object; reduce() carries unknown fields through
  // untouched. lastStreamActivity is bumped by the glue on stream_event and
  // assistant messages, and by the keepalive reducer below (from ctx.now, so
  // the reducer itself never reads the wall clock).
  function createState() {
    return {
      isProcessing: false,
      hasStreamingBubble: false,
      latestText: '',
      streamingRawText: '',
      latestAgentId: null,
      activeProcessId: null,
      silentTurn: false,
      afterToolUse: false,
      activeAgentId: null,
      delegationActive: false,
      gettingReady: false,
    };
  }

  // Attribution payload for lifecycle/delegation effects (see header).
  function attribution(message) {
    return {
      agentId: message._agent !== undefined ? message._agent : null,
      processId: message._processId !== undefined ? message._processId : null,
      timestamp: message._timestamp !== undefined ? message._timestamp : null,
    };
  }

  // What a result says its turn used, passed to the page as it came: the view
  // checks each value before drawing it. Codex results say they are Codex's.
  function turnUsed(message) {
    return {
      durationMs: message.duration_ms,
      usage: message.usage,
      runtime: message._runtime === 'codex' ? 'codex' : 'claude',
    };
  }

  // The activeProcessId acceptance rule: a message with no _processId is
  // never stale; otherwise it must match the active process (when one is
  // tracked). Exported so the glue can gate BEFORE its marker/WS side
  // effects, exactly where the old isStaleProcess check sat.
  function isStale(state, message) {
    if (!message._processId) return false;
    return !!(state.activeProcessId && message._processId !== state.activeProcessId);
  }

  function applyStartProcessing(next) {
    // Mirrors the state half of app.js startProcessing so the reducer's
    // returned state matches what the glue will hold after the effect runs.
    next.isProcessing = true;
    next.latestText = '';
    next.latestAgentId = null;
  }

  // Strip RUNDOCK markers from streaming display text so marker content
  // never leaks to the user mid-stream (complete blocks, standalone
  // markers, and a partial marker still streaming with no closing tag).
  function stripStreamingMarkers(text) {
    // First, so one is never taken for the opening of a block after it.
    let displayText = RundockMarkers.stripConnectorIssues(text);
    displayText = displayText.replace(/<!--\s*RUNDOCK:[A-Z_]+ [^>]*-->\n?[\s\S]*?<!--\s*\/RUNDOCK:[A-Z_]+ -->/g, '');
    displayText = displayText.replace(/<!--\s*RUNDOCK:(?:DELETE_\w+ name=[\w-]+|RETURN)\s*-->/g, '');
    displayText = displayText.replace(/<!--\s*RUNDOCK:[\s\S]*$/g, '');
    return displayText;
  }

  function none(state) {
    return { state, effects: [] };
  }

  // ── system subtype reducers ───────────────────────────────────────────────

  function reduceProcessStarted(state, message) {
    if (!message._processId) return none(state);
    const next = { ...state, activeProcessId: message._processId, silentTurn: message.silent === true };
    // A fresh process can never legitimately inherit streamed text: reset the
    // streaming accumulators so nothing from a previous turn (cancelled or
    // superseded) leaks into this turn's deltas or result resolution. Safe
    // for the delegation handback path: agent_switch (which promotes any
    // in-progress streamingRawText to a handoff message) always arrives
    // BEFORE the delegate's process_started and has already reset these.
    // hasStreamingBubble is deliberately carried through: the glue may reuse
    // an existing DOM bubble for the new process's stream (see the
    // stale-done sequence pin).
    if (message._processId !== state.activeProcessId) {
      next.streamingRawText = '';
      next.latestText = '';
      next.latestAgentId = null;
      next.afterToolUse = false;
      next.gettingReady = false;
    }
    // Stale permission cards from the previous process are removed on every
    // new process.
    // The process already running keeps its cards: a helper's card stays
    // answerable when the person writes to its lead.
    const effects = message._processId !== state.activeProcessId ? [{ type: 'remove-permission-cards' }] : [];
    // Auto-continue: orchestrator picking up after a specialist return.
    // Silent-park turns suppress all UI, including the thinking indicator.
    if (message.autoContinue && !next.silentTurn) {
      applyStartProcessing(next);
      effects.push({ type: 'start-processing', attribution: attribution(message) });
    }
    return { state: next, effects };
  }

  function reduceInit(state, message, ctx) {
    if (!message._sessionId || !ctx.convoExists) return none(state);
    const agentId = message._agent || ctx.convoAgentId;
    // Only the conversation's own agent's session becomes the primary
    // sessionId (used for --resume on reload). Another agent's session joins
    // the chain and never the primary, even when there is none: taking it then
    // had the conversation's agent resume a teammate's session.
    const setPrimary = agentId === ctx.convoAgentId;
    const addToChain = !(ctx.knownSessionIds || []).includes(message._sessionId);
    return {
      state,
      effects: [{ type: 'set-session', sessionId: message._sessionId, agentId, setPrimary, addToChain }],
    };
  }

  function reduceNotice(state, message) {
    // Neutral notice: informational pill with NO side effects (distinct
    // from 'info', which forgets the session it names when it names one).
    if (!message.content) return none(state);
    return { state, effects: [{ type: 'notice', content: message.content }] };
  }

  function reduceInfo(state, message) {
    if (!message.content) return none(state);
    const effects = [];
    // ONLY THE SESSION THE SERVER NAMES IS FORGOTTEN, wherever it is stored.
    //
    // Any info used to clear the primary, on the reading that info meant "your
    // session expired". It does not: it also carries a blocked handoff, a
    // failed spawn of Claude Code or Codex, and a resume that failed for some
    // other reason. Each of those threw away a live orchestrator session, and
    // a delegate's expiry threw away the orchestrator's, with the delegate's
    // fresh session taking its place. A session that truly expired is named,
    // and a fresh start sets the new primary itself when its init arrives.
    if (message.expiredSessionId) {
      effects.push({ type: 'forget-session', sessionId: message.expiredSessionId });
    }
    effects.push({ type: 'notice', content: message.content });
    return { state, effects };
  }

  // A session Claude Code no longer has. Draws nothing: what the person sees
  // is said by whichever message follows, a fresh start or a plain notice. This
  // only makes sure the dead id is not sent again.
  function reduceSessionExpired(state, message) {
    if (!message.sessionId) return none(state);
    return { state, effects: [{ type: 'forget-session', sessionId: message.sessionId }] };
  }

  function reduceCancelled(state, message) {
    // Cut the streaming accumulators so nothing from the stopped turn carries
    // forward (r10-phase2 defect: streamingRawText/latestText survived
    // `cancelled`, so an immediate follow-up turn appended its deltas to the
    // stale partial and rendered old+new concatenated). The partial bubble
    // already rendered stays visible as the stopped reply: the bubble
    // reference is detached (clear-streaming-bubble, AFTER the badge lands
    // on it) but never removed from the DOM.
    const next = {
      ...state,
      streamingRawText: '',
      latestText: '',
      latestAgentId: null,
      hasStreamingBubble: false,
      afterToolUse: false,
    };
    return {
      state: next,
      effects: [
        // Withdraw any open permission card for this conversation: the request
        // is denied server-side on stop, so a lingering card must not stay
        // interactive (clicking "Always allow" on it would create a standing
        // grant off a cancelled action). Where only the lead's reply stopped, its
        // helpers carry on and their requests are still pending, so their cards
        // stay.
        { type: 'remove-permission-cards', ...(message.replyOnly === true ? { keepHelpers: true } : {}) },
        {
          type: 'add-cancelled-badge',
          toolCalls: message._toolCalls || [],
          turnStartTime: message._turnStartTime || null,
          durationMs: message.duration_ms,
        },
        { type: 'clear-streaming-bubble' },
        { type: 'notice', content: 'Agent stopped by user.' },
      ],
    };
  }

  function reduceDone(state, message) {
    // Only finish if this done event is from the currently active process.
    const match = !message._processId || !state.activeProcessId || message._processId === state.activeProcessId;
    if (!match) {
      return {
        state,
        effects: [{
          type: 'drop-stale',
          reason: 'stale-done',
          processId: message._processId,
          activeProcessId: state.activeProcessId,
        }],
      };
    }
    const next = { ...state, isProcessing: false, hasStreamingBubble: false };
    return { state: next, effects: [{ type: 'finish-processing', attribution: attribution(message) }] };
  }

  function reduceAgentTurn(state, message, ctx) {
    // MARKERS STRIPPED, as every other path that renders agent text does. A
    // blocked turn can carry a handback marker like any other, and showing the
    // raw comment to the person is the leak this module strips everywhere else.
    const raw = typeof message.text === 'string' ? message.text : '';
    const text = (raw ? RundockMarkers.stripMarkers(raw) : '').trim();
    // Nothing to say draws nothing: an empty bubble is worse than none, the
    // same rule the handoff line follows.
    if (!text) return { state, effects: [] };
    // Already on screen if it streamed. The server only sends this when it did
    // not, and this is the second half of that pair so neither side alone can
    // produce a duplicate.
    if (state.streamingRawText) return { state, effects: [] };
    // NOT GATED ON isActive. The executor persists the turn into the
    // conversation's own messages before it touches the document, and it
    // already declines to draw into a conversation that is not on screen.
    // Gating the effect instead threw the turn away entirely for a background
    // conversation: it would be missing from the model as well as the screen,
    // and a later switch to that conversation would show a gap. This matches
    // what reduceAgentSwitch does with its own promote.
    return {
      state,
      effects: [{
        type: 'promote-handoff-message',
        text,
        agentId: message._agent || state.activeAgentId || ctx.convoAgentId || null,
        attribution: attribution(message),
      }],
    };
  }

  function reduceAgentSwitch(state, message, ctx) {
    const next = { ...state };
    const effects = [];
    // Capture the agent we're switching away from so the glue can clear its
    // working indicator (unless it's still legitimately working elsewhere,
    // which the glue checks against live cross-conversation state).
    const outgoingAgentId = state.activeAgentId || ctx.convoAgentId || null;
    next.delegationActive = !!(ctx.toAgentExists && ctx.toAgentType !== 'orchestrator');
    next.activeAgentId = message.toAgent;
    if (outgoingAgentId && outgoingAgentId !== message.toAgent) {
      effects.push({ type: 'clear-outgoing-working', outgoingAgentId });
    }
    // Finalise any in-progress orchestrator text before resetting streaming
    // state. Without this, the orchestrator's handoff message (e.g. "I'll
    // delegate this to Tess") is orphaned when the streaming bubble is reset
    // and the specialist's stream overwrites it. Markers are stripped from
    // the promoted text.
    // STRIPPED FIRST, THEN BRANCHED. Raw truthiness is not prose: streamed text
    // that is only a delegate marker or only whitespace strips to nothing, and
    // branching on the raw string took this path anyway, promoted an empty
    // string, and never reached the carried line. That is the same mistake the
    // engine makes impossible one layer up, repeated here.
    let handoffText = '';
    if (state.streamingRawText) {
      handoffText = RundockMarkers.stripDelegateTail(state.streamingRawText).trim();
      handoffText = RundockMarkers.stripMarkers(handoffText).trim();
    }
    // PROVENANCE. The line is honoured only off the switch the server's own
    // interception sends, and only when that switch names who is leaving. A
    // field of this name arriving on anything else is not a handoff line the
    // server computed, and must not reach a render path.
    if (!handoffText
      && typeof message.handoffLine === 'string'
      && message.subtype === 'agent_switch'
      // EXCLUSIVE TO THE INTERCEPTION. Only the forward-delegation send carries
      // a target process id alongside a departing agent; the restoration
      // switches name no new process. Checking the subtype alone let any switch
      // carry a line, which is not the same as the server having computed one.
      && typeof message._processId === 'string' && message._processId
      && typeof message.fromAgent === 'string' && message.fromAgent
      && typeof message.toAgent === 'string' && message.toAgent) {
      // NOTHING WAS STREAMED, SO THERE IS NOTHING TO PROMOTE.
      //
      // This branch is the whole reason a delegating agent could hand over in
      // silence. Promotion reads the streaming bubble, and an agent that emits
      // a bare tool_use block never makes one, which is exactly the turn the
      // handoff line exists for. The server sends the line on this message for
      // that case and only that case, so the two can never both apply and a
      // turn cannot render twice.
      handoffText = RundockMarkers.stripMarkers(message.handoffLine).trim();
    }
    if (handoffText) {
      effects.push({
        type: 'promote-handoff-message',
        text: handoffText,
        agentId: outgoingAgentId,
        attribution: attribution(message),
      });
    }
    // Reset streaming state so the new agent gets a fresh bubble.
    next.streamingRawText = '';
    next.latestText = '';
    next.latestAgentId = null;
    next.hasStreamingBubble = false;
    effects.push({ type: 'clear-streaming-bubble' });
    // AND THE OUTGOING AGENT'S THINKING INDICATOR. Control has moved, so that
    // indicator describes nobody. Left in place it is not merely stale: the
    // tool-status handlers find it by id and write the INCOMING agent's
    // activity into it, so a specialist's file reads and web fetches appeared
    // inside the previous agent's bubble while its own showed a bare
    // "Thinking". Reported from real use, two levels deep.
    // Only for the conversation on screen. This reaches into the DOM by id,
    // and the DOM belongs to whichever conversation is being viewed: ungated,
    // a handoff in a background conversation would strip the indicator from
    // the one the person is actually watching.
    if (ctx.isActive) effects.push({ type: 'remove-thinking-indicator' });
    effects.push({ type: 'render-convo-list' });
    // A return goes back to the orchestrator; anything else is a forward
    // delegation (orchestrator->specialist or specialist->sub-specialist).
    // TOLD, NOT GUESSED. The server knows whether this destination already had
    // the work: every restore and handback says `returning`, and the forward
    // delegation is the only switch that does not. Deriving it from the
    // destination being the orchestrator answered a different question, and got
    // this one wrong whenever a sub-delegate handed back to a mid-level lead.
    const isReturn = message.returning === true;
    if (ctx.isActive) {
      // A SILENT FORWARD SWITCH STILL SWITCHES, IT JUST DRAWS NOTHING.
      //
      // The divider is the only part of this reducer that is purely
      // presentation, so it is the only part the flag skips: activeAgentId,
      // delegationActive, the outgoing agent's working indicator and the chat
      // header all still update. Withholding the message itself was tried and
      // was worse: it left the conversation marked delegated with the departed
      // specialist still showing as working, a spinner that never stopped.
      //
      // A RETURN ALWAYS DRAWS, SILENT OR NOT. "Wren handed back to Cos" is how
      // the person learns who has the conversation again, and a parked parent
      // that will say nothing is exactly when no bubble beneath would tell them.
      //
      // A FAILED RETURN DRAWS NO DIVIDER. The stopped line the server sends
      // alongside it already says who stopped and who has the conversation, so
      // a divider too would tell it twice, and "handed back" would claim a
      // handback that never happened.
      if (ctx.toAgentExists && ctx.fromAgentExists && !message.failed && (isReturn || !message.silent)) {
        effects.push({
          type: 'show-delegation-divider',
          toAgentId: message.toAgent,
          fromAgentId: message.fromAgent,
          isReturn,
          attribution: attribution(message),
        });
      }
      if (ctx.toAgentExists) effects.push({ type: 'update-chat-header', toAgentId: message.toAgent });
    }
    // Show the delegate as working AFTER the divider is rendered, and NEVER for
    // a silent switch.
    //
    // `isReturn` asks whether the incoming agent is the orchestrator, which is
    // not the same question as whether this is a restoration. A mid-level lead
    // restored to park is a specialist, so isReturn is false and this block
    // started a working indicator for an agent that will never speak: the very
    // hang the silent flag exists to remove, surviving in the one shape the
    // flag was added for. The flag says a turn is not coming; nothing after it
    // may claim otherwise.
    if (!isReturn && next.delegationActive && !message.silent) {
      applyStartProcessing(next);
      effects.push({ type: 'start-processing', attribution: attribution(message) });
    }
    return { state: next, effects };
  }

  function reduceKeepalive(state, message, ctx) {
    // Server heartbeat for turns that legitimately emit nothing for long
    // stretches (a Claude Code turn summarizing a long conversation or
    // waiting on a permission card, a Codex turn thinking or running a long
    // tool). It counts as stream activity so the watchdog never declares a
    // working turn dead, and renders nothing. The wall clock arrives as ctx.now:
    // the reducer stays pure. Keepalives from a superseded process must not
    // keep the UI alive for a turn that no longer owns the conversation.
    if (isStale(state, message)) return none(state);
    if (ctx.now == null) return none(state);
    return { state: { ...state, lastStreamActivity: ctx.now }, effects: [] };
  }

  // The turn's message starts or stops waiting for the agent's connectors.
  function reduceConnectorsWaiting(state, message, ctx) {
    if (isStale(state, message)) return none(state);
    const gettingReady = message.waiting === true;
    return { state: { ...state, gettingReady }, effects: ctx.isActive ? [{ type: 'show-getting-ready', gettingReady }] : [] };
  }

  // ── a long conversation summarised to make room ──────────────────────────

  // FROM THE RUNTIME'S OWN EVENTS, NEVER FROM TEXT. Claude Code announces a
  // summary with a status line (status 'compacting'), clears that status
  // (null, with compact_result) and marks the finished summary with a
  // compact_boundary system message. The server sends a Codex summary on in
  // the same two shapes. Text an agent reads or writes arrives as stream
  // deltas, assistant and user messages and tool results, none of which reach
  // these reducers, so no words can draw a divider.
  function reduceStatus(state, message) {
    if (isStale(state, message)) return none(state);
    if (message.status === 'compacting') {
      return { state, effects: [{ type: 'show-summarising', agentId: message._agent || null }] };
    }
    // Cleared without success: the summary did not finish, and no divider
    // follows. A success leaves the live line up for the boundary to settle.
    if (message.status == null && message.compact_result != null && message.compact_result !== 'success') {
      return { state, effects: [{ type: 'clear-summarising' }] };
    }
    return none(state);
  }

  // One divider per summary. The key is the runtime's own id for it (the
  // boundary's uuid, or the Codex item id the server sends as the uuid), and
  // ctx.knownCompactionKeys lists those this conversation already holds, so a
  // repeat, a replay after a reconnect, or one already drawn from the history
  // draws nothing. Not gated on the process: the server stored this summary
  // when it saw it, so the live view shows what a reopen would.
  function reduceCompactBoundary(state, message, ctx) {
    const key = message.uuid;
    if (typeof key !== 'string' || !key) return none(state);
    if ((ctx.knownCompactionKeys || []).includes(key)) return { state, effects: [{ type: 'clear-summarising' }] };
    return { state, effects: [{ type: 'insert-compaction-divider', key, agentId: message._agent || null }] };
  }

  // A delegate stopped before finishing: the server's one line saying so.
  // Everything a delegate prints reaches the page stamped with its process id,
  // and the server's line has none, so a line carrying one, of any value, is a
  // delegate's own and draws nothing.
  function reduceDelegateStopped(state, message) {
    if ('_processId' in message) return none(state);
    if (typeof message.content !== 'string' || !message.content) return none(state);
    return { state, effects: [{ type: 'show-delegate-stopped', content: message.content }] };
  }

  // Two helpers of a batch edited the same file: the server's line, told from
  // what a lead or a helper prints as the one above is.
  function reduceRoomOverlap(state, message) {
    const { effects } = reduceDelegateStopped(state, message);
    return { state, effects: effects.map((e) => ({ ...e, type: 'show-overlap' })) };
  }

  function reduceSystem(state, message, ctx) {
    switch (message.subtype) {
      case 'process_started': return reduceProcessStarted(state, message);
      case 'init': return reduceInit(state, message, ctx);
      case 'notice': return reduceNotice(state, message);
      case 'info': return reduceInfo(state, message);
      case 'session_expired': return reduceSessionExpired(state, message);
      case 'cancelled': return reduceCancelled(state, message);
      case 'done': return reduceDone(state, message);
      case 'agent_switch': return reduceAgentSwitch(state, message, ctx);
      // A turn the server is sending because nothing else will. The branches
      // that suppress the end-of-message envelope kill the process before any
      // result arrives, and a result is the only thing that renders text which
      // did not stream. Reuses the promote effect rather than inventing a
      // second render: the job is identical, an agent's words appearing as its
      // own turn.
      case 'agent_turn': return reduceAgentTurn(state, message, ctx);
      case 'connectors_waiting': return reduceConnectorsWaiting(state, message, ctx);
      case 'keepalive': return reduceKeepalive(state, message, ctx);
      case 'status': return reduceStatus(state, message);
      case 'compact_boundary': return reduceCompactBoundary(state, message, ctx);
      case 'delegate_stopped': return reduceDelegateStopped(state, message);
      case 'room_overlap': return reduceRoomOverlap(state, message);
      case 'helpers_wake': return reduceHelpersWake(state, message);
      default: return none(state);
    }
  }

  // A helper's end woke the lead for a turn of its own: it is replying again,
  // as when the person's message starts a turn, and every card stays.
  function reduceHelpersWake(state, message) {
    if (state.isProcessing) return none(state);
    const next = { ...state };
    applyStartProcessing(next);
    return { state: next, effects: [{ type: 'start-processing', attribution: attribution(message) }] };
  }

  // ── stream-inactivity watchdog ────────────────────────────────────────────

  // Default idle limit for the glue's safety-net interval (app.js
  // startProcessing): with no stream activity for this long, a turn is
  // declared dead and auto-finished to prevent a stuck UI.
  const WATCHDOG_IDLE_LIMIT_MS = 90000;

  // The watchdog's per-tick decision, extracted here so it is directly
  // unit-testable. The CALLER must evaluate it against the CURRENT state
  // object (convoState lookup per tick): reduce() returns fresh objects and
  // the glue reassigns convoState[convoId], so a reference captured when the
  // interval was armed goes stale, its lastStreamActivity freezes, and every
  // turn longer than the idle limit would be auto-finished mid-stream.
  // Returns { action: 'stop' | 'finish' | 'wait', idleMs }.
  function watchdogVerdict(state, now, idleLimitMs) {
    if (!state.isProcessing) return { action: 'stop', idleMs: 0 };
    const idleMs = now - (state.lastStreamActivity || 0);
    if (idleMs > (idleLimitMs || WATCHDOG_IDLE_LIMIT_MS)) return { action: 'finish', idleMs };
    return { action: 'wait', idleMs };
  }

  // ── streaming reducers ────────────────────────────────────────────────────

  function reduceStreamEvent(state, message, ctx) {
    const evt = message.event;
    if (!evt) return none(state);
    const next = { ...state };
    const effects = [];

    // Text streaming: always accumulate raw text, only render when active.
    if (evt.type === 'content_block_delta' && evt.delta && evt.delta.type === 'text_delta' && evt.delta.text) {
      let text = evt.delta.text;
      // Insert a newline between tool-use progress updates so they don't
      // run together.
      if (next.afterToolUse && next.streamingRawText && next.streamingRawText.length > 0) {
        text = '\n\n' + text;
      }
      next.afterToolUse = false;
      next.streamingRawText += text;
      if (ctx.isActive && !next.silentTurn) {
        if (!next.hasStreamingBubble) {
          next.hasStreamingBubble = true;
          effects.push({
            type: 'start-streaming-bubble',
            agentId: message._agent || next.activeAgentId || next.latestAgentId || null,
          });
        }
        // The glue re-renders the whole accumulated (marker-stripped) text
        // each delta, so the effect carries the full display text.
        effects.push({ type: 'render-stream-text', text: stripStreamingMarkers(next.streamingRawText) });
      }
    }

    // Tool use: surface the tool name on the thinking indicator when active,
    // and schedule a file-tree refresh for file-writing tools.
    if (evt.type === 'content_block_start' && evt.content_block && evt.content_block.type === 'tool_use') {
      next.afterToolUse = true;
      const toolName = evt.content_block.name || '';
      if (ctx.isActive && !next.silentTurn) {
        effects.push({
          type: 'ensure-tool-status',
          toolName,
          agentId: message._agent || next.activeAgentId || next.latestAgentId || null,
        });
      }
      if (/^(Write|Edit|Bash|NotebookEdit)/.test(toolName)) {
        effects.push({ type: 'schedule-file-refresh' });
      }
    }

    return { state: next, effects };
  }

  function reduceAssistant(state, message, ctx) {
    const msg = message.message;
    if (!msg || !msg.content) return none(state);
    const next = { ...state };
    const effects = [];
    for (const block of msg.content) {
      if (block.type === 'text' && block.text) {
        // Recorded as the result-time fallback: used only when no stream
        // deltas were seen (result text resolves streamingRawText first).
        next.latestText = block.text;
        next.latestAgentId = message._agent || null;
      } else if (block.type === 'tool_use') {
        if (ctx.isActive) effects.push({ type: 'update-tool-status', toolName: block.name });
      }
    }
    return { state: next, effects };
  }

  function reduceResult(state, message, ctx) {
    const agentId = message._agent || state.activeAgentId || state.latestAgentId || null;
    const delegationTriggered = !!ctx.delegationTriggered;

    // In stream-json mode the response text arrives via stream_event deltas
    // and 'result' is a completion signal: prefer the streamed text, then
    // the result field, then the assistant fallback.
    let responseText = state.streamingRawText || message.result || state.latestText || '';
    // Strip RUNDOCK markers from displayed text. DELEGATE strips the marker
    // block AND any text after it (the orchestrator should stop after
    // delegating).
    responseText = RundockMarkers.stripDelegateTail(responseText).trim();
    responseText = RundockMarkers.stripMarkers(responseText).trim();

    // Strip the silent-park sentinel and drop if the response is a no-op.
    // The no-op heuristic ONLY applies to turns that are actually
    // silent-park context: the server flagged the restart silent
    // (state.silentTurn) or the text carries the literal <silent> sentinel.
    // It must never apply to a normal turn: legitimate short answers
    // ("Forty.", "Ten.") are shorter than the 10-char threshold.
    const silentStripped = responseText.replace(/<silent>/gi, '').trim();
    const isParkContext = state.silentTurn || /<silent>/i.test(responseText);
    const isNoOp = isParkContext && (silentStripped.length < 10 || /^(No response requested\.|\.|OK|ok|Understood\.|Acknowledged\.)$/i.test(silentStripped));

    const next = {
      ...state,
      streamingRawText: '',
      latestText: '',
      latestAgentId: null,
      silentTurn: false,
      hasStreamingBubble: false,
    };
    const effects = [];

    if (isNoOp && responseText) {
      // Silent-park turn: remove any streaming bubble, reset state, skip
      // the render entirely.
      effects.push({ type: 'suppress-silent-park' });
      if (!delegationTriggered) {
        next.isProcessing = false;
        effects.push({ type: 'finish-processing', attribution: attribution(message) });
      }
      effects.push({ type: 'render-convo-list' });
      return { state: next, effects };
    }
    responseText = silentStripped;

    if (responseText && ctx.convoExists) {
      effects.push({
        type: 'finalize-agent-message',
        text: responseText,
        agentId,
        attribution: attribution(message),
      });
      // Mark unread when the user isn't viewing this conversation.
      if (ctx.convoInWorkspace && !ctx.viewingChat) effects.push({ type: 'mark-unread' });
    }

    if (ctx.isActive) {
      effects.push({ type: 'remove-thinking-indicator' });
      if (state.hasStreamingBubble) {
        // Text was already streamed in real time: final re-render with
        // complete markdown plus the activity summary.
        effects.push({
          type: 'finalize-stream-bubble',
          text: responseText,
          toolCalls: message._toolCalls || [],
          turnStartTime: message._turnStartTime || null,
          ...turnUsed(message),
        });
      } else if (responseText) {
        // No streaming happened (e.g. a very short response): render now.
        effects.push({
          type: 'append-final-message',
          text: responseText,
          agentId,
          toolCalls: message._toolCalls || [],
          turnStartTime: message._turnStartTime || null,
          ...turnUsed(message),
        });
      }
    }

    // Don't finish processing when the orchestrator just delegated: the
    // delegate is about to start.
    if (!delegationTriggered) {
      next.isProcessing = false;
      effects.push({ type: 'finish-processing', attribution: attribution(message) });
    }
    effects.push({ type: 'render-convo-list' });
    return { state: next, effects };
  }

  // ── stored sessions ───────────────────────────────────────────────────────

  // Forget a session wherever a conversation record keeps it: as the primary,
  // and every place it appears in the chain. ONE RULE FOR BOTH SIDES. The
  // server applies it to what it has stored, the window to what it holds and
  // saves back, and the two cannot disagree about what was forgotten.
  // Changes the record in place; says whether anything changed.
  function forgetSession(convo, sessionId) {
    if (!convo || !sessionId) return false;
    let changed = false;
    if (convo.sessionId === sessionId) {
      convo.sessionId = null;
      changed = true;
    }
    if (Array.isArray(convo.sessionIds)) {
      const kept = convo.sessionIds.filter(s => !(s && s.sessionId === sessionId));
      if (kept.length !== convo.sessionIds.length) {
        convo.sessionIds = kept;
        changed = true;
      }
    }
    return changed;
  }

  // The session a message to `agentId` resumes, or null to start fresh.
  //
  // The conversation's own agent resumes the primary. Any other agent resumes
  // its own last session in the chain, and NEVER another agent's: falling back
  // to the primary there resumed the orchestrator's session under the
  // specialist's name. That fallback is kept only for a record with no chain at
  // all, which predates the chain and keeps every session as its primary.
  //
  // A primary the chain lists only under other agents is theirs, not the
  // conversation's agent's (a page that took any init as the primary after a
  // forget saved records like that), so that agent starts fresh. Where the
  // chain can't tell, the session unlisted or an entry naming no agent, the
  // primary is resumed as before.
  function resumeSessionFor(convo, agentId) {
    if (!convo) return null;
    const chain = Array.isArray(convo.sessionIds) ? convo.sessionIds : [];
    if (agentId === convo.agentId) {
      const listing = chain.filter(s => s && s.sessionId === convo.sessionId);
      const theirs = listing.length > 0 && listing.every(s => s.agentId) && !listing.some(s => s.agentId === agentId);
      return theirs ? null : (convo.sessionId || null);
    }
    const own = chain.filter(s => s && s.agentId === agentId).pop();
    if (own && own.sessionId) return own.sessionId;
    return chain.length ? null : (convo.sessionId || null);
  }

  // ── entry point ───────────────────────────────────────────────────────────

  function reduce(state, message, ctx) {
    ctx = ctx || {};
    switch (message.type) {
      case 'system':
        return reduceSystem(state, message, ctx);
      case 'stream_event':
      case 'assistant':
      case 'result': {
        // Defence in depth: the glue gates stale messages before its own
        // side effects, but the reducer honours the same rule.
        if (isStale(state, message)) {
          return {
            state,
            effects: [{
              type: 'drop-stale',
              reason: 'stale-process',
              messageType: message.type,
              processId: message._processId,
              activeProcessId: state.activeProcessId,
            }],
          };
        }
        if (message.type === 'stream_event') return reduceStreamEvent(state, message, ctx);
        if (message.type === 'assistant') return reduceAssistant(state, message, ctx);
        return reduceResult(state, message, ctx);
      }
      default:
        return none(state);
    }
  }

  return { createState, reduce, isStale, watchdogVerdict, forgetSession, resumeSessionFor };
}));
