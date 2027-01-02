'use strict';
// Delegation / scope-return engine, extracted verbatim from server.js as
// part of the server decomposition. The three engine functions
// (wireProcessHandlers, handleScopeReturn, handleDelegation) plus the
// end_delegation glue live here; the kill-window transition machine stays in
// the composition root and calls in through the injected deps (nothing moves
// out). Lib modules are required directly; root-owned live state and
// capabilities arrive once through createDelegationEngine(deps). Function
// declarations stay at column 0 so the coverage-area anchors and source-scan
// pins address them exactly as they did in the root.
const path = require('path');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const config = require('../config.js');
const codexRuntime = require('../../codex.js');
const { resolveMarkers, noteHandoffMarker, HANDOFF_MODES } = require('./markers.js');
const { applyTeamMarkers, afterTeamCards } = require('../agents/team-markers.js');
const { showConnectorCards } = require('../agents/connector-cards.js');
const { keepOutcomes, putBack } = require('../agents/team-notes.js');
const { createDelegationRecord, attachDelegationRecord } = require('./state.js');
const {
  lastSessionFor, deltaNote, catchUpPrefix, buildDelegateContext, buildScopeReturnPrompt, buildFreshHandbackCatchUp,
  isCutCatchUp, shortenedCopyNotice,
} = require('./catch-up.js');
const { discoverAgents, agentDisplayNames } = require('../agents/discovery.js');
const { buildSystemPrompt, buildTeamRoster, findDirectReportMatch, findOffRosterWorkspaceMatch, hasDirectReports } = require('../agents/prompt.js');
const { buildToolSummary, deltaSince, loadTranscript, appendCompaction } = require('../store/transcripts.js');
const { readConversations, writeConversations } = require('../store/persistence.js');
const { recordEvent, bumpSkillUsage } = require('../signals.js');
const { spawnClaude, getSpawnEnv, getBareArgs, modelArgs, killProcessTree } = require('../runtime/claude.js');
const { startCodexTurn, wireCodexDelegate, readAgentInstructions } = require('../runtime/codex-glue.js');
const {
  refusedResume, mayBeRefusal, noteExpired, withoutResume, takeUnstartedWrites, noteAnswered, holdFreshCatchUp, withFreshCatchUp,
  storeHeldCatchUp, takeStoredCatchUp, startingFresh, notResumedNotice,
} = require('../runtime/missing-session.js');
const { buildTurn, claudeSession, claudeSent, claudeSessionReported } = require('../attachments/turn.js');
const { stopReason, stoppedLineText } = require('./stopped-line.js');
const sandboxGrants = require('../runtime/sandbox-grants.js');
const helpers = require('./helpers.js');
// The rule for forgetting a session from a conversation record, shared with
// the window so the two sides forget exactly the same thing.
const { forgetSession } = require('../../public/conversation-state.js');

// Root-owned capabilities, assigned once by createDelegationEngine. Module-
// scope bindings (not a deps.* indirection) keep the moved function bodies
// byte-identical to their server.js originals.
let chatProcesses;                    // identity: the live process map
let safeSend;                         // broadcast with reconnect buffering
let appendTranscript, buildHandbackPayload;
let beginConvoTransition, endConvoTransition, scheduleScopeReturnKill, bufferedFollowUpTakesOver;
let incrementAutoResume, resetAutoResume, MAX_CONSECUTIVE_AGENT_RESUMES;
let getAllowedToolsInteractive, getDisallowedTools, getPermissionMode;
let handleChatSpawnError, isAuthError, isModelError, sendAuthError, sendModelError, isSilentParkResponse;
let noteClaudeAuthEvidence;           // marks Claude sign-in demonstrably working
let RESTORE_DELAY_MS;                 // test-only restore delay (env const)
let stopEntryProcess;                 // graceful entry kill (root process control)

const DEP_NAMES = [
  'MAX_CONSECUTIVE_AGENT_RESUMES', 'RESTORE_DELAY_MS', 'appendTranscript',
  'beginConvoTransition', 'bufferedFollowUpTakesOver', 'buildHandbackPayload',
  'endConvoTransition', 'getAllowedToolsInteractive',
  'getDisallowedTools', 'getPermissionMode', 'handleChatSpawnError',
  'incrementAutoResume', 'isAuthError', 'isModelError', 'isSilentParkResponse',
  'noteClaudeAuthEvidence', 'processes', 'resetAutoResume', 'safeSend',
  'scheduleScopeReturnKill', 'sendAuthError', 'sendModelError',
  'stopEntryProcess',
];

// Composed ONCE by the server's composition root. The returned functions are
// the module's singletons, re-exported through _internal by identity.
// A text block is opening, so the text already accumulated ended where the
// agent meant it to end. Restores the boundary the stream carries and this
// field otherwise loses: without it the last word of one block runs into the
// first word of the next.
//
// Nothing is added before the first block of a turn, and nothing is added where
// the agent's own text already ends in a break, so a turn cannot gain leading
// whitespace or a doubled gap.
function openTextBlock(entry) {
  if (entry.responseText && !/\n\s*$/.test(entry.responseText)) entry.responseText += '\n\n';
}

// Claude Code writes its warnings and its errors to the same stream, and only
// how a line opens tells them apart. It is read without its color codes, which
// can come first, and without one cut short at its end.
const withoutColor = (line) => line.replace(/\x1b(?:\[[0-9;:]*(?:m|$)|$)/g, '');
const openingOf = (line) => withoutColor(line).trimStart();
const isWarning = (line) => /^(?:\u26a0|Warning:)/.test(openingOf(line));
// Whether an unfinished line is a warning, or could still open as one.
const mayBeWarning = (line) => isWarning(line) || 'Warning:'.startsWith(openingOf(line));
// Claude Code's warning that it read no stdin, in either of its wordings, or
// an unfinished line that could still become one of them.
const NO_STDIN_OPENINGS = ['Warning: no stdin data', 'Warning: proceeding without'];
function isNoStdinWarning(line) {
  const opening = openingOf(line);
  return line.includes('no stdin data') || line.includes('proceeding without')
    || (opening.length > 0 && NO_STDIN_OPENINGS.some(words => words.startsWith(opening)));
}

// A REFUSAL AFTER AN APPROVAL IS SAID, ONCE. Claude Code makes its own check
// of a Bash or PowerShell call with `dangerouslyDisableSandbox: true` after
// the card's allow, and when nothing answers it the call is refused with a
// `permission_denied` line the page draws nothing for. Each such call is kept
// here by its id, with its full command and flag, so a refusal of a command a
// person approved in this conversation, by this agent, within the window is
// told to them. The line itself is still forwarded as it was.
//
// There is no count limit: a call is held until it can no longer be refused,
// however many calls follow it. It is let go at the first of three points,
// each safe because no refusal for it can come after:
// - its refusal has been read (Claude Code refuses a call once);
// - a result that is not an error has arrived for it (the call ran, so it was
//   not refused); an error result does not let it go, since its refusal may
//   still follow;
// - the process that made it has ended (nothing it made can be refused after).
const SANDBOX_REFUSED_NOTICE = 'Claude Code refused to run a command outside the sandbox, even though you approved its card. Nothing ran. You can run it yourself in a terminal.';

function keepShellCall(entry, proc, id, name, input) {
  if (typeof id !== 'string' || !id || (name !== 'Bash' && name !== 'PowerShell') || !input || typeof input !== 'object') return;
  if (!entry._shellCalls) entry._shellCalls = new Map();
  entry._shellCalls.set(id, { toolName: name, command: input.command, flag: input.dangerouslyDisableSandbox, proc });
}

function letGoOfRanShellCalls(entry, line) {
  if (!entry._shellCalls || line.type !== 'user' || !Array.isArray(line.message?.content)) return;
  for (const block of line.message.content) {
    if (block && block.type === 'tool_result' && block.is_error !== true) entry._shellCalls.delete(block.tool_use_id);
  }
}

function sandboxRefusalNotice(entry, convoId, line) {
  if (line.type !== 'system' || line.subtype !== 'permission_denied' || line.decision_reason_type !== 'sandboxOverride') return null;
  const call = entry._shellCalls ? entry._shellCalls.get(line.tool_use_id) : null;
  if (!call) return null;
  entry._shellCalls.delete(line.tool_use_id);
  if (call.flag !== true) return null;
  const approved = sandboxGrants.wasApproved({
    conversationId: convoId, agentId: entry.agentId, toolName: call.toolName,
    toolInput: { command: call.command, dangerouslyDisableSandbox: true },
  });
  if (!approved) return null;
  return { type: 'system', subtype: 'notice', content: SANDBOX_REFUSED_NOTICE, _conversationId: convoId };
}

function createDelegationEngine(deps) {
  const missing = DEP_NAMES.filter(n => !(n in deps));
  if (missing.length) throw new Error('createDelegationEngine: missing deps: ' + missing.join(', '));
  chatProcesses = deps.processes;
  safeSend = deps.safeSend;
  appendTranscript = deps.appendTranscript;
  buildHandbackPayload = deps.buildHandbackPayload;
  beginConvoTransition = deps.beginConvoTransition;
  endConvoTransition = deps.endConvoTransition;
  scheduleScopeReturnKill = deps.scheduleScopeReturnKill;
  bufferedFollowUpTakesOver = deps.bufferedFollowUpTakesOver;
  incrementAutoResume = deps.incrementAutoResume;
  resetAutoResume = deps.resetAutoResume;
  MAX_CONSECUTIVE_AGENT_RESUMES = deps.MAX_CONSECUTIVE_AGENT_RESUMES;
  getAllowedToolsInteractive = deps.getAllowedToolsInteractive;
  getDisallowedTools = deps.getDisallowedTools;
  getPermissionMode = deps.getPermissionMode;
  handleChatSpawnError = deps.handleChatSpawnError;
  isAuthError = deps.isAuthError;
  isModelError = deps.isModelError;
  sendAuthError = deps.sendAuthError;
  sendModelError = deps.sendModelError;
  isSilentParkResponse = deps.isSilentParkResponse;
  noteClaudeAuthEvidence = deps.noteClaudeAuthEvidence;
  RESTORE_DELAY_MS = deps.RESTORE_DELAY_MS;
  stopEntryProcess = deps.stopEntryProcess;
  helpers.wireHelpersDeps({ appendTranscript });
  return { wireProcessHandlers, handleScopeReturn, handleDelegation, handleEndDelegation };
}

/**
 * Shared stdout/stderr handler for all Claude Code processes.
 * Consolidates JSONL parsing, metadata enrichment, session capture,
 * Agent tool interception, response text accumulation, and result handling.
 *
 * @param {object} entry - Process entry (must have: process, buffer, processId, agentId, responseText, exited, pendingAgentTools)
 * @param {string} convoId - Conversation ID
 * @param {object} ws - WebSocket connection (unused, kept for signature compatibility)
 * @param {object} options
 * @param {boolean} options.enableInterception - Whether to intercept Agent tool calls targeting direct reports
 * @param {function} options.onResult - Callback(entry, parsed) when a 'result' message is received
 * @returns {{ value: string }} - Mutable stderr buffer reference
 */
function wireProcessHandlers(entry, convoId, ws, options = {}) {
  const { enableInterception = false, onResult } = options;
  // The process these handlers are wired to. Its exit or close stops the
  // turn's heartbeat only while the heartbeat is its own, and once a new
  // process replaces it in this entry nothing it prints reaches the entry:
  // its successor's turn and heartbeat are left running.
  const keepaliveProc = entry.process;
  const stopForThisProcess = () => {
    if (entry._claudeKeepalive && entry._claudeKeepalive.proc === keepaliveProc) stopClaudeTurnKeepalive(entry);
  };

  // HELPERS: the turns this process owed, or was asked for, never came, so its request ends.
  const wakeNeverCame = (runIds) => {
    if (entry.exited || entry.process !== keepaliveProc) return;
    for (const id of runIds) entry.wakesRead.add(id);
    endRequest(entry, convoId);
  };

  entry.process.stdout.on('data', (chunk) => {
    if (entry.exited) return; // P0: guard against data after SIGKILL
    // A replaced process no longer speaks for this entry. A late result from
    // it would park its successor's turn (onResult sets idle), which silences
    // the successor's heartbeat, and a partial line would join its buffer.
    if (entry.process !== keepaliveProc) return;
    entry.buffer += chunk.toString();
    const lines = entry.buffer.split('\n');
    entry.buffer = lines.pop();
    for (const line of lines) {
      if (entry.exited) break; // per-line guard: stop once a mid-chunk kill sets exited
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        parsed._agent = entry.agentId;
        parsed._conversationId = convoId;
        parsed._processId = entry.processId;
        // An answer to a control line is Rundock's alone, whenever it comes, and
        // with helpers off too: one to `mcp_status` holds each connector's settings.
        if (parsed.type === 'control_response') {
          if (helpers.HELPERS_ENABLED) helpers.readControlAnswer(keepaliveProc, parsed);
          continue;
        }
        // HELPERS: so is what Claude Code says of each message Rundock gave an id.
        if (helpers.HELPERS_ENABLED && parsed.type === 'command_lifecycle') continue;
        // HELPERS: a helper's own tool call is its row's step and file.
        if (helpers.HELPERS_ENABLED) helpers.readHelperLine(convoId, parsed);
        // HELPERS: a helper's own line never joins the lead's text, steps or turn.
        if (fromHelper(parsed)) continue;
        // HELPERS: the lead's tool_result for a helper's call is what the helper
        // reported, and its error for a call not let in yet cuts that call off.
        if (helpers.HELPERS_ENABLED) helpers.readLeadResult(convoId, parsed, entry);
        // HELPERS: Claude Code's task_* lines count the lead's helpers.
        const taskLine = helpers.HELPERS_ENABLED && helpers.readTaskLine(convoId, entry, parsed);
        // HELPERS: any line of a lead's turn stops the wait for one.
        if (helpers.HELPERS_ENABLED) helpers.readLeadLine(convoId, parsed);
        // HELPERS: a result that answers nothing is never shown or stored, and may still end the request.
        if (parsed.type === 'result' && helpers.readResult(convoId, entry, parsed)) {
          if (helpers.heldRequestOver(convoId)) endRequest(entry, convoId);
          else helpers.waitForWake(convoId, wakeNeverCame);
          continue;
        }
        // HELPERS: the lead's first own line after a result its helpers held begins its next turn.
        if (entry.helpersWake && !taskLine) wakeBegins(entry, convoId);

        // HELPERS: a process's own init line names the Claude Code it runs.
        if (helpers.HELPERS_ENABLED) helpers.readInit(keepaliveProc, parsed);

        // Capture session ID from init message
        if (parsed.type === 'system' && parsed.subtype === 'init' && parsed.session_id) {
          entry.sessionId = parsed.session_id;
          parsed._sessionId = parsed.session_id;
          claudeSessionReported(config.getWorkspace(), convoId, entry, parsed.session_id);
        }

        // ── Agent tool interception: collection ──
        // Blocks are only COLLECTED as they stream. The interception decision
        // waits for the end-of-message `assistant` envelope, because a turn
        // can emit several Agent calls: acting (and SIGKILLing) on the first
        // block's stop meant blocks 2..N were never even parsed, so the
        // engine silently discarded them with no log and no event. Deferring
        // to message end sees the whole turn. The cost is a few milliseconds
        // in which the runtime may begin its own generic subagent for the
        // call; killProcessTree takes that subagent down with its parent
        // before it can act, so nothing observable escapes.
        if (enableInterception && !fromHelper(parsed)) {
          const evt = parsed.type === 'stream_event' ? parsed.event : null;
          if (evt) {
            // HELPERS: the lead's new message ends the matching of its last one,
            // and the calls of one cut off before its end are never placed.
            if (evt.type === 'message_start' && helpers.HELPERS_ENABLED) {
              helpers.messageBegun(convoId, entry.agentId);
              entry.pendingAgentTools = null;
            }
            if (evt.type === 'content_block_start' && evt.content_block?.type === 'tool_use' && evt.content_block?.name === 'Agent') {
              if (!entry.pendingAgentTools) entry.pendingAgentTools = [];
              entry.pendingAgentTools.push({ blockIndex: evt.index, id: evt.content_block.id, inputJson: '', complete: false });
              // HELPERS: a hook request for this call waits for this message to end.
              if (helpers.HELPERS_ENABLED) helpers.callBegun(convoId, entry, evt.content_block.id);
            }
            if (entry.pendingAgentTools && evt.type === 'content_block_delta' && evt.delta?.type === 'input_json_delta') {
              const block = entry.pendingAgentTools.find(b => b.blockIndex === evt.index && !b.complete);
              if (block) block.inputJson += evt.delta.partial_json;
            }
            if (entry.pendingAgentTools && evt.type === 'content_block_stop') {
              const block = entry.pendingAgentTools.find(b => b.blockIndex === evt.index && !b.complete);
              if (block) block.complete = true;
            }
          }
        }

        // Track tool calls for activity summary and transcript
        if (parsed.type === 'stream_event' && parsed.event?.type === 'content_block_start' && parsed.event?.content_block?.type === 'tool_use') {
          const toolName = parsed.event.content_block.name;
          entry.toolCalls.push({ tool: toolName, time: Date.now(), arg: null });
          // Track input JSON for known tools to extract first argument
          if (/^(Read|Edit|Write|Glob|Grep|Bash|PowerShell|WebFetch|WebSearch)$/.test(toolName)) {
            entry._pendingToolArg = { blockIndex: parsed.event.index, inputJson: '' };
          }
          // Signal layer: Skill invocations get their own tracker (separate
          // from _pendingToolArg so the two can never interfere) because the
          // slug feeds the turn event and the usage sidecar. Claude runtime
          // only by nature: Codex agents receive skills in their instruction
          // body, so there is no tool call to observe there.
          if (toolName === 'Skill') {
            entry._pendingSkillArg = { blockIndex: parsed.event.index, inputJson: '' };
          }
          // A shell call's whole input, kept by its id (keepShellCall). Its
          // own tracker, so the activity summary's is left as it was.
          if (toolName === 'Bash' || toolName === 'PowerShell') {
            entry._pendingShellCall = { id: parsed.event.content_block.id, name: toolName, blockIndex: parsed.event.index, inputJson: '' };
          }
        }
        if (entry._pendingShellCall && parsed.type === 'stream_event' && parsed.event?.index === entry._pendingShellCall.blockIndex) {
          if (parsed.event.type === 'content_block_delta' && parsed.event.delta?.type === 'input_json_delta') entry._pendingShellCall.inputJson += parsed.event.delta.partial_json;
          if (parsed.event.type === 'content_block_stop') {
            const call = entry._pendingShellCall;
            entry._pendingShellCall = null;
            try { keepShellCall(entry, keepaliveProc, call.id, call.name, JSON.parse(call.inputJson)); } catch (e) { /* partial input: nothing kept */ }
          }
        }
        if (parsed.type === 'assistant' && Array.isArray(parsed.message?.content)) {
          for (const block of parsed.message.content) if (block && block.type === 'tool_use') keepShellCall(entry, keepaliveProc, block.id, block.name, block.input);
        }
        letGoOfRanShellCalls(entry, parsed);
        if (entry._pendingSkillArg && parsed.type === 'stream_event' && parsed.event?.type === 'content_block_delta' && parsed.event?.index === entry._pendingSkillArg.blockIndex && parsed.event?.delta?.type === 'input_json_delta') {
          entry._pendingSkillArg.inputJson += parsed.event.delta.partial_json;
        }
        if (entry._pendingSkillArg && parsed.type === 'stream_event' && parsed.event?.type === 'content_block_stop' && parsed.event?.index === entry._pendingSkillArg.blockIndex) {
          try {
            const input = JSON.parse(entry._pendingSkillArg.inputJson);
            const slug = input.skill || input.name || null;
            if (slug) {
              const lastSkillCall = [...entry.toolCalls].reverse().find(t => t.tool === 'Skill' && !t.arg);
              if (lastSkillCall) lastSkillCall.arg = slug;
              bumpSkillUsage(slug);
            }
          } catch (e) { /* partial input: no slug, no count */ }
          entry._pendingSkillArg = null;
        }
        if (entry._pendingToolArg && parsed.type === 'stream_event' && parsed.event?.type === 'content_block_delta' && parsed.event?.index === entry._pendingToolArg.blockIndex && parsed.event?.delta?.type === 'input_json_delta') {
          entry._pendingToolArg.inputJson += parsed.event.delta.partial_json;
        }
        if (entry._pendingToolArg && parsed.type === 'stream_event' && parsed.event?.type === 'content_block_stop' && parsed.event?.index === entry._pendingToolArg.blockIndex) {
          try {
            const input = JSON.parse(entry._pendingToolArg.inputJson);
            const last = entry.toolCalls[entry.toolCalls.length - 1];
            if (last) {
              last.arg = input.file_path || input.path || input.pattern || input.query || input.url
                || (input.command ? input.command.substring(0, 60) : null);
            }
            // A backgrounded command outlives the turn that started it, and it
            // is the one kind of work that never appears in this stream again.
            // Remember it so the idle reaper leaves this conversation alone:
            // the turn ends, the entry looks idle, and killing it would take
            // the job with it while the user waits for exactly that result.
            if (input.run_in_background === true) entry.startedBackgroundTask = true;
          } catch (e) {}
          entry._pendingToolArg = null;
        }

        // Accumulate response text. The partial-message delta stream is the
        // authoritative source for the turn's text (a marker streamed in
        // an earlier block must survive, so we never overwrite). The consolidated
        // `assistant` message is only a fallback for a turn that produced NO
        // deltas. Appending its blocks when deltas already ran double-counts a
        // multi-text-block message: the delta stream concatenates the blocks
        // ("AB") while the assistant message keeps them separate, and the old
        // per-block endsWith check then appended A then B -> "ABAB". Reset
        // per turn in the result handler below.
        // A BLOCK BOUNDARY IS A BREAK THE AGENT WROTE, and it has to survive.
        //
        // An agent writing two paragraphs either side of a tool call sends two
        // text blocks. Appending them with nothing between joins the last word
        // of one to the first word of the next: measured as
        // "above the hero.Now handing to Sage". The session keeps the blocks
        // apart, so the conversation reads correctly while this copy does not,
        // and this copy is what history.js rebuilds a conversation from and
        // what deltaSince hands an arriving agent as its catch-up.
        //
        // Only at a block START, never between the deltas WITHIN a block: a
        // block arrives in fragments and is one piece of text, so separating
        // those would put a gap inside every ordinary sentence.
        if (parsed.type === 'stream_event' && parsed.event?.type === 'content_block_start' && parsed.event?.content_block?.type === 'text') {
          openTextBlock(entry);
        }
        if (parsed.type === 'stream_event' && parsed.event?.type === 'content_block_delta' && parsed.event?.delta?.type === 'text_delta' && parsed.event.delta.text) {
          entry.responseText += parsed.event.delta.text;
          entry.sawTextDelta = true;
        } else if (parsed.type === 'assistant' && parsed.message?.content && !entry.sawTextDelta) {
          for (const block of parsed.message.content) {
            if (block.type === 'text' && block.text) {
              // The SAME function, not the same rule typed twice. Two copies
              // agree only for as long as nobody edits one of them, and the rule
              // is the requirement that they cannot disagree about a turn.
              openTextBlock(entry);
              entry.responseText += block.text;
            }
          }
        }

        // ── Agent tool interception: decision ──
        // Runs at end of message with every Agent block of the turn
        // collected (see the collection block above), and AFTER text
        // accumulation so the transcript entry written below carries the
        // turn's full prose.
        //
        // The trigger is the message_stop stream event, with the result
        // envelope as a belt-and-braces fallback for any stream shape that
        // ends a turn without one. It is NEVER the consolidated `assistant`
        // envelope: the real interactive stream emits that envelope PER
        // BLOCK, mid-message, BEFORE the block's content_block_stop
        // (captured from a live CLI stream, v2.1.226, 2026-08-12). The
        // 0.11.6 regression anchored the decision there: on real streams it
        // fired while the Agent block was still incomplete, skipped it,
        // cleared the collection, and every real delegation fell through to
        // the runtime's native subagent, which then did teammate-shaped
        // work invisibly while the caller narrated an invented success. The
        // stub-shaped suite stayed green throughout because the stub only
        // emitted the envelope at end of message. The stub now emits the
        // real end-of-message events (message_delta + message_stop) and a
        // realStream rule mode pins the exact production shape.
        const messageEnded = (parsed.type === 'stream_event' && parsed.event?.type === 'message_stop')
          || parsed.type === 'result';
        if (enableInterception && messageEnded && !fromHelper(parsed) && entry.pendingAgentTools && entry.pendingAgentTools.length) {
          const agentCalls = [];
          const placed = [];
          for (const block of entry.pendingAgentTools) {
            if (!block.complete) continue; // never closed: stream ended mid-block
            try {
              agentCalls.push(JSON.parse(block.inputJson));
              placed.push({ id: block.id, input: agentCalls[agentCalls.length - 1] });
            } catch (e) {
              console.log(`[AgentIntercept] convo=${convoId} failed to parse Agent tool input: ${e.message}`);
              recordEvent('marker_error', { conv: convoId, agent: entry.agentId, d: { kind: 'agent_tool_input' } });
            }
          }
          entry.pendingAgentTools = null;
          // HELPERS: the message's calls are decided together. Only a handoff
          // goes on to the path below; a batch of helpers runs beside the
          // lead, so nothing below ends it or names its calls back. Each
          // helper call is answered when its hook request arrives.
          if (helpers.HELPERS_ENABLED && placed.length && helpers.placeMessage(convoId, entry, placed).kind === 'helpers') agentCalls.length = 0;
          if (helpers.HELPERS_ENABLED) helpers.messageEnded(convoId, entry);

          // First call naming a direct report wins; delegation is sequential.
          // The REMAINING calls are recorded and named back to the caller on
          // handback so it can sequence them: an honest queue, never a
          // silent drop. Actual concurrent execution is a separate card.
          let target = null, targetInput = null;
          const deferredTargets = [];
          // Filled in this same pass: see the block below for what a miss is
          // and why it is recorded rather than blocked. Gathered here so each
          // call's roster match is worked out once, not once to pick the
          // target and again to count the misses, which are two answers to the
          // same question and could drift apart.
          const missedTargets = [];
          const leadsSomebody = hasDirectReports(entry.agentId);
          for (const input of agentCalls) {
            const match = findDirectReportMatch(entry.agentId, input);
            if (!match && !input.subagent_type && leadsSomebody) missedTargets.push(input);
            if (!target && match) {
              target = match; targetInput = input;
              continue;
            }
            // Every other call in the turn dies with the kill below, whether
            // it names a direct report or a built-in subagent type, so every
            // one of them is named back.
            deferredTargets.push(match ? match.name : (input.subagent_type || 'an unnamed target'));
          }

          // A CALL THAT MEANT TO DELEGATE AND REACHED NOBODY, said out loud.
          //
          // An agent with direct reports made an Agent call, named no
          // subagent_type, and nothing in its words matched a teammate. That is
          // the shape of a delegation that did not happen: the agent believed
          // it had handed the work on, told the person so in its handoff line,
          // and the work stayed where it was with nothing contradicting it.
          //
          // Recorded rather than blocked. An explicit subagent_type is a
          // deliberate choice and is left alone; a call with none is ambiguous,
          // and killing the turn would take a legitimate generic subagent with
          // it, which is a worse fault than the one being fixed. What this
          // guarantees is that the miss is findable afterwards instead of
          // silent, which is how this reached a person looking like a
          // permissions fault when it was not.
          // Only a call that named no subagent_type is ambiguous: one that named
          // a built-in deliberately chose it and is nobody's missed delegation.
          //
          // AND ONLY FROM AN AGENT THAT LEADS SOMEBODY. A specialist with no
          // reports cannot delegate at all, so its generic subagent is not a
          // failed handover and saying so would be noise on a line that has to
          // stay worth reading.
          // PER CALL, not per turn. A turn can make several Agent calls, and one
          // of them matching a report says nothing about the others: each one
          // that named nobody is its own handover that did not happen, and
          // recording only when the whole turn missed would have hidden every
          // one that shared a turn with a successful delegation.
          for (const input of missedTargets) {
            const said = (input.description || input.prompt || '').slice(0, 120).replace(/\s+/g, ' ').trim() || 'nothing named';
            console.log(`[AgentIntercept] convo=${convoId} agent=${entry.agentId} Agent call named no target the roster matched, so no delegation happened: ${said}`);
            // What it asked for travels ON THE RECORD, not only in a log line
            // that scrolls away. A tick saying a handover failed does not tell
            // anyone WHICH handover, and this defect reached a person looking
            // like a permissions fault precisely because nothing kept said what
            // had been attempted.
            //
            // This is the one event in the signal layer that carries text, and
            // the exception is deliberate rather than an oversight: the layer's
            // rule is that events carry structure so they stay countable, and
            // here the structure alone cannot answer the only question a reader
            // will have. It is bounded to 120 characters, whitespace collapsed,
            // and written only on a miss, which has never once occurred in the
            // recorded history of any workspace. Whether the layer should hold
            // text at all is a real question, and a bigger one than this card.
            recordEvent('delegation_error', {
              conv: convoId, agent: entry.agentId,
              d: { reason: 'no_target_matched', asked: said },
            });
          }

          if (target) {
            console.log(`[AgentIntercept] convo=${convoId} agent=${entry.agentId} intercepting Agent tool call targeting: ${target.name}${deferredTargets.length ? ` (deferring: ${deferredTargets.join(', ')})` : ''}`);
            // Save orchestrator's response to transcript before killing the process.
            // The result event won't fire after SIGKILL so we must persist here.
            // With prose: append the prose (with tools prefix) as a regular agent
            // entry so it renders in the chat and survives navigate-away/back.
            // Without prose: still append a routing-typed entry so the orchestrator's
            // turn is recorded in the transcript (otherwise the turn is invisible
            // on rehydrate). The renderer skips routing entries from chat bubbles.
            //
            // THE HANDOFF LINE TRAVELS IN A FIELD. Asking for prose alongside
            // the tool call is a second, optional act, and under load models do
            // the required one and drop it: measured as a coin flip across three
            // hand tests. The Agent tool's `description` is a field of the call
            // the agent is already making, so it cannot be dropped the same way.
            // Measured against the shipped runtime, four runs out of four, an
            // agent told that field is what the user sees wrote a full sentence
            // into it despite its schema saying "3-5 words".
            //
            // It is used ONLY when the agent wrote no prose of its own. An agent
            // that spoke is never overwritten: its own words win, and this is a
            // floor rather than a replacement.
            //
            // NOT ENFORCEMENT. Nothing here refuses a delegation whose
            // description is a three-word label; that is the delegation object's
            // job. This turns silence into a sentence, which is a different and
            // smaller claim.
            const handoffLine = typeof targetInput.description === 'string'
              ? targetInput.description.trim()
              : '';
            // TRIMMED, because raw truthiness is not prose. A stray newline
            // emitted before the tool_use block makes responseText a non-empty
            // string carrying nothing, and that would win over the handoff line
            // and render a blank turn: worse than either branch alone, and the
            // exact shape this card exists to remove.
            const ownProse = (entry.responseText || '').trim();
            // WHETHER THE CLIENT HAS ALREADY SEEN THIS TEXT, which is the only
            // question that decides whether it has to be sent.
            //
            // Having prose is not the same as having streamed it. responseText
            // is filled from text deltas when they arrive, and from the
            // assistant message's blocks when they do not (the `!sawTextDelta`
            // branch where it accumulates). In that second case the client
            // received no deltas, built no bubble, and would show nothing:
            // the agent's own words would be as invisible as the handoff line
            // was. Gating on the prose rather than on the streaming was the
            // same assumption this card exists to remove, one layer along.
            const streamedToClient = !!entry.sawTextDelta;
            let liveHandoffText = null;
            if (ownProse) {
              const toolSummary = buildToolSummary(entry.toolCalls);
              const textWithTools = toolSummary ? toolSummary + '\n' + entry.responseText : entry.responseText;
              appendTranscript(convoId, 'agent', entry.agentId, textWithTools, undefined, entry);
              if (!streamedToClient) liveHandoffText = entry.responseText;
            } else if (handoffLine) {
              const toolSummary = buildToolSummary(entry.toolCalls);
              const withTools = toolSummary ? toolSummary + '\n' + handoffLine : handoffLine;
              appendTranscript(convoId, 'agent', entry.agentId, withTools, undefined, entry);
              // THE WORDS ALONE, not the tool summary with them.
              //
              // A reload does not render the transcript: it renders the Claude
              // session, and the `[Agent]` prefix is Rundock's own bookkeeping,
              // added only on the way into the transcript. Sending the prefixed
              // string made the live bubble read `[Agent]Handing to Vox...`
              // while the same turn after a reload read `Handing to Vox...`,
              // which is the divergence this card forbids rather than the one
              // it was closing. Measured in a browser, both ways round; no test
              // in this repository could see it, because they all stop at the
              // strings and this is about what the two render paths do with
              // them.
              liveHandoffText = handoffLine;
            } else {
              // Neither prose nor a line: the turn is still recorded so it is not
              // invisible on rehydrate, exactly as before.
              const toolSummary = buildToolSummary(entry.toolCalls);
              appendTranscript(convoId, 'agent', entry.agentId, toolSummary, 'routing', entry);
            }
            // Read from both, since a connector can be named in either.
            showConnectorCards(entry, `${ownProse}\n${handoffLine}`, convoId, safeSend);
            try { killProcessTree(entry.process, 'SIGKILL'); } catch (e) {}
            entry.exited = true;
            // Order matters: handleDelegation sends agent_switch synchronously,
            // which the client uses to promote the orchestrator's streaming
            // bubble (state.currentStreamingMsg) into a permanent message.
            // If 'done' fires first, finishProcessing nulls currentStreamingMsg
            // and the handoff text is orphaned. Send 'done' AFTER handleDelegation
            // so agent_switch (and the specialist's process_started, also sent
            // inside handleDelegation) reach the client first. By then
            // activeProcessId points at the specialist, so the orchestrator's
            // 'done' fails the process-id match in finishProcessing: exactly
            // what we want: the orchestrator's working indicator clears via
            // agent_switch, not via 'done'.
            handleDelegation({
              type: 'delegate', conversationId: convoId,
              targetAgent: target.name,
              context: targetInput.prompt || targetInput.description || 'Handle this request.',
              _intercepted: true, _parentSessionId: entry.sessionId, _parentAgentId: entry.agentId,
              _deferredTargets: deferredTargets.length ? deferredTargets : null,
              // CARRIED TO THE CLIENT, not only to the transcript.
              //
              // appendTranscript above writes this line to disk and tells no
              // connected client, and the live path can only show a delegating
              // agent's words by promoting a streaming bubble it already has.
              // An agent that emits a bare tool_use block streams nothing,
              // which is exactly the turn this line exists for, so the line was
              // correct on reload and absent while it happened. Only sent when
              // the agent said nothing itself: when it did speak, its own
              // streamed text is already on screen and must not be replaced.
              _handoffLine: liveHandoffText
            }, chatProcesses);
            safeSend(JSON.stringify({ type: 'system', subtype: 'done', code: 0, _agent: entry.agentId, _conversationId: convoId, _processId: entry.processId }));
            continue; // suppress this end-of-message envelope: agent_switch owns the client handoff
          }

          // Impersonation guard: an explicit subagent_type naming a
          // workspace agent OUTSIDE this caller's direct reports must
          // not fall through, or Claude Code spawns a generic subagent
          // wearing that agent's name (for runtime: codex agents this
          // silently bypasses the user's runtime choice). Soft block:
          // kill the turn and resume the caller with a corrective
          // message so it recovers in-conversation.
          // KNOWN LIMITATION: without a captured sessionId the caller cannot be resumed, so the block does not fire and the call falls through (pre-fix behavior). In practice init always precedes tool_use, so sessionId is present. Narrow.
          const offInput = entry.sessionId ? agentCalls.find(input => findOffRosterWorkspaceMatch(entry.agentId, input)) : null;
          const offRoster = offInput ? findOffRosterWorkspaceMatch(entry.agentId, offInput) : null;
          if (offRoster) {
            console.log(`[AgentIntercept] convo=${convoId} agent=${entry.agentId} blocking off-roster Agent tool target: ${offRoster.name}`);
            recordEvent('delegation_error', { conv: convoId, agent: entry.agentId, d: { reason: 'off_roster_blocked' } });
            if (entry.responseText) {
              const toolSummary = buildToolSummary(entry.toolCalls);
              const textWithTools = toolSummary ? toolSummary + '\n' + entry.responseText : entry.responseText;
              appendTranscript(convoId, 'agent', entry.agentId, textWithTools, undefined, entry);
            } else {
              appendTranscript(convoId, 'agent', entry.agentId, buildToolSummary(entry.toolCalls), 'routing', entry);
            }
            // THE TURN'S OWN WORDS, SENT BEFORE THE PROCESS DIES.
            //
            // This branch suppresses the end-of-message envelope and kills the
            // process, so no result ever arrives for this turn. The assistant
            // line carrying the text was forwarded, but the client produces no
            // effects for one: text that never streamed renders only through a
            // result. So the agent's own words were written to the transcript
            // and shown to nobody until a reload, exactly as the handoff line
            // was. Measured with the engine harness and the reducer, not
            // reasoned about: `assistant` in, zero effects out.
            //
            // Sent only when the text did not stream, because streamed text is
            // already on screen and sending it again would draw it twice.
            if (entry.responseText && !entry.sawTextDelta) {
              safeSend(JSON.stringify({
                type: 'system', subtype: 'agent_turn', _conversationId: convoId,
                _agent: entry.agentId, _processId: entry.processId,
                text: entry.responseText,
              }));
            }
            showConnectorCards(entry, entry.responseText, convoId, safeSend);
            try { killProcessTree(entry.process, 'SIGKILL'); } catch (e) {}
            entry.exited = true;
            const offName = offRoster.displayName || offRoster.name;
            safeSend(JSON.stringify({ type: 'system', subtype: 'info', content: `Blocked a handoff to ${offName}: not one of this agent's direct reports.`, _conversationId: convoId }));
            const blockedEntry = spawnResumedProcess(convoId, entry.agentId, entry.sessionId, chatProcesses, {});
            blockedEntry.idle = false; blockedEntry.idleSince = null;
            safeSend(JSON.stringify({ type: 'system', subtype: 'process_started', _conversationId: convoId, _processId: blockedEntry.processId, _agent: entry.agentId, autoContinue: true }));
            const runtimeNote = offRoster.runtime === 'codex' ? ` ${offName} runs on a different runtime (Codex), which only their own leader can start.` : '';
            const blockPrompt = `[SYSTEM: delegation-blocked] Your Agent tool call named "${offName}" (${offRoster.name}), a workspace agent who is not one of your direct reports, so it was NOT run. No subagent may act as ${offName}.${runtimeNote} Do not retry the same call. If the task needs ${offName}, tell the user this needs routing through ${offName}'s leader and hand back. Otherwise continue without them.`;
            blockedEntry.process.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: turnContent(blockedEntry, convoId, blockPrompt) } }) + '\n');
            continue;
          }
        }

        // Result handling
        if (parsed.type === 'result') {
          // HELPERS: while helpers run, the lead owes a turn or a message waits, its result ends a turn but not the request.
          const helping = helpers.turnHeld(convoId);
          entry.resultSent = !helping;
          // How this turn ended, read when a delegate closes. resultSent is
          // set on an error result too, so it cannot say whether it finished.
          entry.lastTurnOutcome = parsed.is_error ? 'error' : 'success';
          // HELPERS: a held result leaves the request open, so its heartbeat goes on.
          if (!helping) stopClaudeTurnKeepalive(entry);
          // A turn ran, so no refusal can follow and the session read what it
          // was sent: nothing kept for a fresh start is kept any longer.
          noteAnswered(entry);
          // Surface a recovery card when the turn failed on an expired auth session.
          if (parsed.is_error && isAuthError(JSON.stringify(parsed))) {
            sendAuthError(entry, convoId);
          } else if (parsed.is_error && isModelError(JSON.stringify(parsed))) {
            sendModelError(entry, convoId);
          } else if (!parsed.is_error) {
            // A successful turn is proof of a working sign-in (runtime status).
            noteClaudeAuthEvidence(); // root-owned runtime-status evidence
          }
          // Attach server-tracked tool calls for activity summary
          parsed._toolCalls = entry.toolCalls || [];
          parsed._turnStartTime = entry.turnStartTime || null;
          safeSend(JSON.stringify(parsed));
          if (!helping) safeSend(JSON.stringify({ type: 'system', subtype: 'done', code: 0, _agent: entry.agentId, _conversationId: convoId, _processId: entry.processId }));
          // HELPERS: with no helper running the lead's next turn is due, so the page is told of it at once.
          const told = helping && !helpers.helping(convoId);
          if (told) tellWake(entry, convoId);
          // THE TURN'S AGENT AND SKILL MARKERS, decided here and only here:
          // once per turn, from the text this process wrote and the agent
          // this entry records, before onResult resets that text. Never from
          // the result envelope's own copy, which can lose HTML comments, and
          // never from the conversation's current process, which is not this
          // turn's once a delegate has been replaced.
          let teamOutcomes = [];
          try { teamOutcomes = applyTeamMarkers(entry, entry.responseText, convoId); } catch (e) { console.error('[TeamMarkers]', e && e.message); }
          // And the connectors it says its agent couldn't use, from the same text.
          showConnectorCards(entry, entry.responseText, convoId, safeSend);
          // HELPERS: the entry onResult stores for this turn is where its batches are kept.
          const mark = helpers.HELPERS_ENABLED ? helpers.transcriptMark(convoId) : null;
          if (onResult) onResult(entry, parsed);
          if (mark) helpers.turnStored(convoId, entry.agentId, mark);
          // Kept for the next turn after onResult has stored this turn's reply,
          // so the line a person reads follows the reply in the history.
          keepOutcomes(convoId, teamOutcomes);
          entry.sawTextDelta = false; // turn boundary: next turn re-decides delta vs assistant
          entry.pendingAgentTools = null; // turn boundary: stale collected blocks never leak across turns
          // HELPERS: a held result leaves the lead busy until its next turn.
          if (helping) {
            entry.idle = false; entry.idleSince = null; entry.helpersWake = { calls: entry.toolCalls, told };
            helpers.waitForWake(convoId, wakeNeverCame);
          } else helpers.requestEnded(convoId);
        } else {
          // A summary Claude Code made to make room is kept where it fell, so
          // a reopen draws it there. Only its own system line, never text.
          if (parsed.type === 'system' && parsed.subtype === 'compact_boundary') {
            try { appendCompaction(convoId, parsed.uuid); } catch (e) { console.error('[Compaction]', e && e.message); }
          }
          const refusedNotice = sandboxRefusalNotice(entry, convoId, parsed);
          safeSend(JSON.stringify(parsed));
          if (refusedNotice) {
            console.log(`[Permission] Claude Code refused an approved command outside the sandbox: ${parsed.tool_name} convo=${convoId}`);
            safeSend(JSON.stringify(refusedNotice));
          }
        }
      } catch (e) {
        safeSend(JSON.stringify({ type: 'raw', content: line, _agent: entry.agentId, _conversationId: convoId, _processId: entry.processId }));
      }
    }
  });

  const stderrBuf = { value: '' };
  // Per process, because a turn started again keeps its entry: once this
  // process is known to have been refused, nothing more it writes is news.
  let refused = false;
  // Stderr held back while it could still be the start of a refusal.
  let held = [];
  // The stderr line being written, as far as it has arrived.
  let stderrLine = '';
  // Whether that line began in a write that gave a sign-in or model card. What
  // came with a card isn't shown beside it, so a warning on that line isn't.
  let besideCard = false;
  // Each warning line is a notice of its own, and the error lines between two
  // are one error. Lines with nothing to read (blank, or only color codes, as
  // a colored warning leaves behind it) are never an error by themselves.
  const showStderr = (parts) => {
    let errors = [];
    const showErrors = () => {
      if (errors.some(part => !part.blank)) {
        safeSend(JSON.stringify({ type: 'error', content: errors.map(part => part.text).join(''), _conversationId: convoId, _processId: entry.processId }));
      }
      errors = [];
    };
    for (const part of parts) {
      if (!part.warning) { errors.push(part); continue; }
      showErrors();
      safeSend(JSON.stringify({ type: 'system', subtype: 'notice', content: withoutColor(part.text).replace(/\r?\n$/, ''), _conversationId: convoId }));
    }
    showErrors();
  };
  // A character the pipe cut is read whole, or not at all if its rest never comes.
  const stderrDecoder = new StringDecoder('utf8');
  entry.process.stderr.on('data', (chunk) => {
    const all = stderrDecoder.write(chunk);
    if (!all) return;
    stderrBuf.value += all;
    if (refused) return;
    // Claude Code's warning that it read no stdin is never shown. Only its own
    // line is taken out: the rest of the chunk can be a refusal or a real
    // error, and the pipe decides what arrives with it. The pipe can cut the
    // warning too, so each piece is judged by the whole line it belongs to. A
    // line that is a warning, or could still open as one, is held back until
    // it ends, or is shown whole the moment it cannot be one.
    const parts = [];
    for (const piece of all.split(/(?<=\n)/)) {
      const wasHeld = mayBeWarning(stderrLine);
      stderrLine += piece;
      const whole = stderrLine;
      const ended = whole.endsWith('\n');
      if (ended) stderrLine = '';
      const dropped = besideCard && isWarning(whole);
      if (ended) besideCard = false;
      if (dropped || isNoStdinWarning(whole) || (!ended && mayBeWarning(whole))) continue;
      parts.push({ warning: isWarning(whole), text: wasHeld ? whole : piece, blank: wasHeld && !openingOf(whole) });
    }
    // A RESUME CLAUDE CODE REFUSED, because it no longer has the session.
    // Forgotten here, the moment it is known, so no path that reads stored
    // sessions can hand the same dead id out again. Never forwarded: the raw
    // line means nothing to a person, and whichever close handler runs next
    // says what happened in words (a fresh start, or what to do).
    //
    // MATCHED ON EVERYTHING THIS PROCESS HAS WRITTEN, not on one chunk: a line
    // that reaches the pipe in two pieces is still the same refusal, and while
    // what has arrived could still be the start of one, none of it is shown.
    const expired = refusedResume(entry.process, stderrBuf.value);
    if (expired) {
      refused = true;
      entry.missingSession = expired;
      forgetExpiredSession(convoId, expired);
      // It never read its message, so a team note it was given goes to the
      // turn started in its place.
      putBack(convoId, entry.process);
      return;
    }
    if (mayBeRefusal(stderrBuf.value)) { held.push(...parts); return; }
    const shown = [...held, ...parts];
    held = [];
    const warningHeld = isWarning(stderrLine) && !isNoStdinWarning(stderrLine);
    if (!shown.length && !warningHeld) return;
    // Expired Claude Code session: show the recovery card, not the raw 401 blob.
    // Reset the buffer after a match so the accumulated signature does not
    // short-circuit every later, unrelated stderr chunk. The card stays
    // single via the authErrorSent/modelErrorSent guards.
    // KNOWN LIMITATION: later stderr chunks after the recovery card can still forward. Cosmetic.
    const sendCard = isAuthError(stderrBuf.value) ? sendAuthError : isModelError(stderrBuf.value) ? sendModelError : null;
    if (sendCard) { sendCard(entry, convoId); stderrBuf.value = ''; besideCard = stderrLine !== ''; return; }
    showStderr(shown);
  });
  // Held back and never finished: an error that only began like a refusal and
  // ended without a newline is still an error, and a warning is still a
  // notice. Each is shown when the stream ends rather than swallowed with it.
  entry.process.stderr.on('end', () => {
    if (!besideCard && isWarning(stderrLine) && !isNoStdinWarning(stderrLine)) held.push({ warning: true, text: stderrLine });
    if (refused || !held.length) return;
    showStderr(held);
    held = [];
  });

  // A REFUSED RESUME NOBODY STARTED AGAIN IS STILL SAID. A close handler that
  // can start the turn again in a fresh session marks the entry when it does.
  // One that cannot (a parent restored by its id, an agent respawned to wait)
  // leaves it unmarked, and the person is told here what happened and what to
  // do, instead of being shown nothing at all. Deferred past the close
  // handlers, so it reads the verdict of whichever one runs after this.
  entry.process.on('close', () => setImmediate(() => {
    if (entry.missingSession && !entry.missingSessionRecovered && !entry.cancelled) {
      const name = spokenName(entry.agentId);
      console.log(`[Session] convo=${convoId} agent=${entry.agentId} not resumed: Claude Code no longer has ${entry.missingSession}`);
      safeSend(JSON.stringify({ type: 'system', subtype: 'notice', content: notResumedNotice(name), _conversationId: convoId }));
    }
  }));

  // The turn's heartbeat. Callers outside this module that give the process a
  // new turn start it again through the entry; it stops with this process.
  entry.startTurnKeepalive = () => startClaudeTurnKeepalive(entry, convoId);
  entry.stopTurnKeepalive = () => stopClaudeTurnKeepalive(entry);
  keepaliveProc.on('exit', stopForThisProcess);
  keepaliveProc.on('close', stopForThisProcess);
  // The shell calls this process made can no longer be refused (keepShellCall).
  keepaliveProc.on('close', () => {
    if (entry._shellCalls) for (const [id, call] of entry._shellCalls) if (call.proc === keepaliveProc) entry._shellCalls.delete(id);
  });
  // A start that fails may never close. Every caller's spawn has its own
  // 'error' listener (spawnClaude), so this one changes nothing else.
  keepaliveProc.on('error', stopForThisProcess);
  // HELPERS: a lead that closes refuses its held calls and ends its request.
  keepaliveProc.on('close', (code, signal) => { if (helpers.HELPERS_ENABLED) helpers.leadClosed(convoId, keepaliveProc, { code, signal }); });
  // An answer to a control line still in the buffer is Rundock's alone too.
  keepaliveProc.on('close', () => {
    if (entry.process === keepaliveProc && entry.buffer.startsWith('{"type":"control_response"')) entry.buffer = '';
  });
  startClaudeTurnKeepalive(entry, convoId);

  return stderrBuf;
}

/**
 * Forget a session Claude Code has said it no longer has: in what this
 * conversation stores, in what any open window holds (session_expired), and in
 * what the store will accept back (noteExpired). Nothing reads stored sessions
 * without going through one of those three, so the id cannot come round again.
 *
 * Writing the store must not abandon the turn in progress: on failure the cost
 * is a wasted resume next time, which recovers the same way.
 */
function forgetExpiredSession(convoId, sessionId) {
  noteExpired(sessionId);
  console.log(`[Session] convo=${convoId} Claude Code no longer has session ${sessionId}; forgotten`);
  const found = conversationFor(convoId);
  if (found && forgetSession(found.convo, sessionId)) {
    try {
      writeConversations(found.convos);
    } catch (e) {
      console.warn(`[Session] convo=${convoId} could not forget session ${sessionId} on disk: ${e.message}`);
    }
  }
  safeSend(JSON.stringify({ type: 'system', subtype: 'session_expired', sessionId, _conversationId: convoId }));
}

/**
 * The name the team uses for an agent, or null when it has none to give. The
 * copy built from it says "The agent" then: what a person reads never carries
 * a raw id.
 */
function spokenName(agentId) {
  const agent = discoverAgents().find(a => a && a.id === agentId);
  return (agent && agent.displayName) || null;
}

/**
 * Start a refused turn again in the same place, without the session Claude
 * Code no longer has.
 *
 * Everything the conversation already knows about this turn stays: the entry
 * in the process map, its process id (so the window keeps listening to it),
 * its delegation record. Only the process underneath is replaced, by one
 * started with the same arguments less the resume, and given `freshPrompt`: what a
 * FRESH session is owed, which is not always what the resume was sent. A
 * delegate resuming is told what it missed since its last turn; a fresh one
 * has no last turn, and is given the conversation as an arrival instead.
 *
 * AND WHAT THE PERSON SAID WHILE IT WAS STARTING goes with it, after the fresh
 * prompt. A message sent into the refused process (typed while it started, or
 * held back during a handoff and replayed into it) was never read there, and
 * without this it was simply gone: the new process started, answered nothing,
 * and the window waited for a reply that was never coming.
 *
 * A turn with no prompt of its own to start with (a handback parked behind the
 * person's message, or paused by the circuit breaker) is given `freshCatchUp`
 * in front of the first message it is sent, carried over or sent later, so a
 * session that knows nothing is not left to answer it blind.
 *
 * Asked only by a close handler, only for an entry whose resume was refused,
 * and at most once: the new process has no session to be refused.
 *
 * KNOWN LIMITATION: a resume that cannot be started again where it failed (a parent restored by its id, an agent respawned to wait) keeps nothing written to it; its notice asks the person to send again.
 */
function startWithoutSession(entry, convoId, args, freshPrompt, wireOptions, onClose, freshCatchUp = '', freshEntryId) {
  entry.missingSessionRecovered = true;
  console.log(`[Session] convo=${convoId} agent=${entry.agentId} starting fresh in place of ${entry.missingSession}`);
  const name = spokenName(entry.agentId);
  safeSend(JSON.stringify({ type: 'system', subtype: 'info', content: startingFresh(name),
    expiredSessionId: entry.missingSession, _conversationId: convoId, _processId: entry.processId }));
  // Whether the catch-up was cut is settled when it is taken; the name is the
  // one the agent has now, since it can be renamed while its resume is refused.
  if (entry.shortenedCopyCut) sendShortenedCopyNotice(convoId, entry.processId, shortenedCopyNotice(name));
  const proc = spawnClaude(withoutResume(args), {
    cwd: config.getWorkspace(),
    env: getSpawnEnv(convoId, entry.agentId),
    stdio: ['pipe', 'pipe', 'pipe']
  }, (err) => handleChatSpawnError(err, convoId));
  entry.process = proc;
  entry.buffer = '';
  entry.exited = false;
  // A new turn: whatever the refused attempt left is not this turn's outcome.
  entry.lastTurnOutcome = null;
  if (freshPrompt) {
    proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: turnContent(entry, convoId, freshPrompt, freshEntryId) } }) + '\n');
    recordWritten(entry, convoId);
  } else holdFreshCatchUp(entry, freshCatchUp);
  for (const kept of takeUnstartedWrites(entry)) {
    const carried = withFreshCatchUp(entry, kept.content);
    proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: turnContent(entry, convoId, carried, kept.attachmentEntry) } }) + '\n');
    recordWritten(entry, convoId);
  }
  // Still held, with nothing carried over to give it to: stored with the
  // conversation too, so a reap or a restart before the next message keeps it.
  storeHeldCatchUp(convoId, entry);
  wireProcessHandlers(entry, convoId, null, wireOptions);
  proc.on('close', onClose);
}

/**
 * Whether a closing entry's resume was refused and it may start again here:
 * once, and never for a turn the person stopped.
 */
function mayStartFresh(entry) {
  return Boolean(entry.missingSession) && !entry.missingSessionRecovered && !entry.cancelled;
}

// ── SCOPE RETURN: specialist hands off to orchestrator ──
// Called when a specialist emits a handoff marker (<!-- RUNDOCK:RETURN --> for out-of-scope,
// <!-- RUNDOCK:COMPLETE --> for pipeline-complete). Two flavours:
//   - Out-of-scope return (default): the specialist is handing back mid-task because the user
//     asked for something outside its domain. We tag the new orchestrator entry with
//     scopeReturnSource so the immediate-reuse guard in handleDelegation blocks the orchestrator
//     from routing the very next user message straight back to the same specialist.
//   - Pipeline-complete return (wasPipelineComplete=true): the specialist finished its delegated
//     work cleanly and is handing back control with nothing outstanding. In that case the user's
//     next message is a fresh request and the orchestrator must be free to route it anywhere,
//     including back to the same specialist. Do not tag scopeReturnSource.
/**
 * Write the handback record, when it actually changes.
 *
 * ONE WRITER. Two entry points ask different questions, "did control reach the
 * base agent" and "is a new delegation starting", and both come here so the
 * store is read once, compared once, and written once.
 */
function writeDelegationReturned(convoId, convos, convo, want) {
  // Absent and false mean the same: a record written before this field existed
  // carries no value. A change that changes nothing must not rewrite the file.
  if ((convo.delegationReturned === true) === want) return;
  convo.delegationReturned = want;
  try {
    writeConversations(convos);
  } catch (e) {
    // The caller is mid-return. Failing to record this must not abandon the
    // return itself: the cost is the old behaviour, not a broken handback.
    console.warn(`[Delegate] convo=${convoId} could not record the handback state: ${e.message}`);
  }
}

/**
 * The conversation, or null when there is nothing to record against.
 *
 * NO GUARD HERE, AND THE GUARANTEE IS CHECKED RATHER THAN ASSUMED.
 * readConversations in lib/store/persistence.js ends with `catch (e) { return
 * []; }`, so it answers with an empty list on any failure and cannot throw. A
 * try/catch here would be a branch nothing can reach.
 *
 * It matters because the callers are mid-handback: an exception escaping this
 * would abort the return itself, which is the one thing the surrounding code
 * says must survive a store it cannot use.
 */
function conversationFor(convoId) {
  const convos = readConversations();
  const convo = convos.find((c) => c.id === convoId);
  return convo ? { convos, convo } : null;
}

/**
 * Record WHICH agent control returned to.
 *
 * Delegation nests: an orchestrator delegates to a specialist that has its own
 * reports, and that specialist delegates again. When the sub-delegate returns,
 * control goes back to the MID-LEVEL parent and the orchestrator's own
 * delegation is still in flight. A bare "returned" boolean cannot say that, and
 * setting it there told the loader the conversation had come home when it had
 * not. So the question asked is whether control reached the conversation's base
 * agent; anything short of that is still delegated.
 */
function recordControlReturnedTo(convoId, agentId) {
  const found = conversationFor(convoId);
  if (!found) return;
  writeDelegationReturned(convoId, found.convos, found.convo, agentId === found.convo.agentId);
}

/** A new delegation starting: whatever the last one did, this one has not returned. */
function setDelegationReturned(convoId, returned) {
  const found = conversationFor(convoId);
  if (!found) return;
  writeDelegationReturned(convoId, found.convos, found.convo, returned === true);
}

// WHETHER AN ARRIVAL IS DRAWN, in one place, for every path that restores an
// agent.
//
// Four restoration paths each decide this, and the decision was written out
// four times. The first fix for the phantom arrival reached one of them and
// nothing failed, because four independent spellings of one rule cannot
// disagree loudly. They now share this, so a path that forgets is a path that
// never called it.
//
// The switch itself is ALWAYS sent. It is what clears the departing agent's
// working indicator, moves the active agent and updates the header; withholding
// it left the conversation marked delegated with the departed specialist still
// spinning. Only the drawing is suppressed.
//
// Takes whether the restored agent will produce a visible turn; returns the
// payload fragment to spread into the agent_switch message.
function switchSilence(willSpeak) {
  return willSpeak ? {} : { silent: true };
}

function handleScopeReturn(specialistEntry, convoId, handbackMode = 'return') {
  // The third argument was a boolean until CONTINUE existed, and a stray `true`
  // reaching the mode comparison would read as "not complete" and silently pick
  // the out-of-scope prompt. Normalised rather than trusted, because that
  // failure would be invisible: a working conversation with the wrong prompt.
  const mode = typeof handbackMode === 'boolean'
    ? (handbackMode ? 'complete' : 'return')
    : (handbackMode || 'return');
  const wasPipelineComplete = mode === 'complete';
  const agentList = discoverAgents();
  const orchestrator = agentList.find(a => a.type === 'orchestrator');
  // Control is going back to the orchestrator this conversation was started
  // under, if it is that conversation's base agent. Recorded the same way as
  // every other return path, and by the same rule.
  if (orchestrator) recordControlReturnedTo(convoId, orchestrator.id);

  if (!orchestrator || !orchestrator.fileName) {
    console.warn(`[ScopeReturn] convo=${convoId} no orchestrator found, cannot route`);
    chatProcesses.delete(convoId);
    safeSend(JSON.stringify({ type: 'system', subtype: 'done', code: 0,
      _agent: specialistEntry.agentId, _conversationId: convoId,
      _processId: specialistEntry.processId }));
    // Close any kill-window transition (replays buffer into a fresh spawn).
    endConvoTransition(convoId, specialistEntry);
    return;
  }

  const processId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const systemPrompt = buildSystemPrompt(orchestrator);

  const disallowed = helpers.conversationDisallowedTools(getDisallowedTools());
  const permMode = getPermissionMode();
  // RESUMED, NOT COLD. Spawned with no session, the orchestrator knew only what
  // the specialist had just said and nothing about the original request, and
  // re-briefed the next delegate from that empty picture: a short blog post came
  // back, after two handoffs, as a request for a LinkedIn post.
  let orchestratorSession = null;
  try {
    orchestratorSession = lastSessionFor(readConversations(), convoId, orchestrator.id);
  } catch (e) { /* cold spawn on failure, which is the old behaviour */ }

  // AND TOLD WHAT IT MISSED: its session ends at "I am delegating this", so the
  // specialists' work is otherwise invisible. Only when actually resumed, since
  // "since your last turn" means nothing to a cold spawn; and never including
  // the returning specialist, whose message the output block already carries.
  const orchMissed = orchestratorSession
    ? deltaSince(loadTranscript(convoId) || [], orchestrator.id, undefined, [specialistEntry.agentId], agentDisplayNames())
    : { text: null, truncated: 0, clipped: 0 };
  // A CATCH-UP STORED FOR THIS ORCHESTRATOR is settled by this start, never
  // left for a later one, which this start's own turn would put out of date.
  // With no session to resume, this start tells the orchestrator nothing of
  // the conversation, and the stored catch-up is what no session of it has
  // read: it goes in front of the handback, as the chat path puts it in front
  // of a first message. A resumed session is told what it missed since its
  // last turn, and one refused starts fresh with the whole conversation, so
  // for those it is only spent.
  const storedCatchUp = takeStoredCatchUp(convoId, orchestrator.id);
  const coldCatchUp = orchestratorSession ? '' : storedCatchUp;

  const args = [...getBareArgs(), ...modelArgs(orchestrator), '--output-format', 'stream-json', '--input-format', 'stream-json',
    '--verbose', '--include-partial-messages', '--permission-mode', permMode,
    '--allowed-tools', getAllowedToolsInteractive(),
    ...(disallowed ? ['--disallowed-tools', disallowed] : []),
    '--append-system-prompt', systemPrompt,
    ...(orchestratorSession ? ['--resume', orchestratorSession] : []),
    '--agent', orchestrator.name];

  console.log(`[ScopeReturn] convo=${convoId} from=${specialistEntry.agentId} to=${orchestrator.id} proc=${processId}`
    + `${orchestratorSession ? ` resume=${orchestratorSession}` : ' resume=none'}`);

  const proc = spawnClaude(args, {
    cwd: config.getWorkspace(),
    env: getSpawnEnv(convoId, orchestrator.id),
    stdio: ['pipe', 'pipe', 'pipe']
  }, (err) => handleChatSpawnError(err, convoId));
  // What a FRESH orchestrator is sent if Claude Code refuses the resume: set
  // where the handback prompt is written, and left null where it is parked.
  let orchFreshPrompt = null;

  recordEvent('handback', {
    conv: convoId, agent: specialistEntry.agentId, runtime: specialistEntry.runtime || 'claude',
    d: { kind: mode, to: orchestrator.id },
  });
  const orchEntry = {
    process: proc, buffer: '', processId, agentId: orchestrator.id,
    responseText: '', exited: false, resultSent: false,
    lastUserMessage: specialistEntry.lastUserMessage,
    attachmentEntry: specialistEntry.attachmentEntry,
    pendingAgentTools: null,
    toolCalls: [], turnStartTime: Date.now()
  };
  attachDelegationRecord(orchEntry, createDelegationRecord({
    scopeReturnSource: wasPipelineComplete ? null : specialistEntry.agentId
  }));
  chatProcesses.set(convoId, orchEntry);

  // NO ARRIVAL DRAWN FOR AN AGENT THAT WILL SAY NOTHING, BUT THE SWITCH IS
  // STILL SENT.
  //
  // On a COMPLETE handback the orchestrator is spawned only to park, so it does
  // not repeat the specialist's answer back at the user. The switch announced
  // the arrival anyway, so the conversation showed an agent joining and then
  // doing nothing: visually identical to a hang, and reported as one.
  //
  // Suppressing the MESSAGE to fix that was wrong, and the comment justifying
  // it ("nothing downstream depends on having said so") was false. The switch
  // is not only an announcement: reduceAgentSwitch sets activeAgentId, clears
  // delegationActive, and emits clear-outgoing-working. Withhold it and the
  // conversation stays marked delegated, the specialist stays the active agent,
  // and ITS working indicator never stops, which is the same hang the
  // suppression was written to remove, moved onto the agent that just left.
  //
  // So the message always goes and the DRAWING is what is suppressed, by the
  // same silent flag process_started already carries. The reducer runs either
  // way; only the divider is skipped.
  safeSend(JSON.stringify({
    type: 'system', subtype: 'agent_switch', _conversationId: convoId,
    _processId: processId,
    fromAgent: specialistEntry.agentId, toAgent: orchestrator.id, returning: true,
    ...switchSilence(!wasPipelineComplete)
  }));
  safeSend(JSON.stringify({ type: 'system', subtype: 'process_started',
    _conversationId: convoId, _processId: processId, _agent: orchestrator.id, autoContinue: true,
    ...(wasPipelineComplete ? { silent: true } : {}) }));

  // Build context for orchestrator. Both shapes inject the specialist's final output
  // so the orchestrator has visibility into what was delivered. Without this, the
  // orchestrator's JSONL only contains its own pre-delegation state and it has to
  // guess or re-read files to know what the specialist did.
  const specialistOutput = buildHandbackPayload(specialistEntry, convoId);
  const outputBlock = specialistOutput
    ? `\n\n--- ${specialistEntry.agentId} ---\n${specialistOutput}\n---`
    : '';
  // WHAT AN ORCHESTRATOR STARTING FRESH WOULD NEED, should Claude Code refuse
  // the resume: the conversation as an arrival, as a fresh delegate is given
  // it. A session started fresh has no last turn to be "since"; handed only the
  // specialist's output, a fresh orchestrator had the empty picture recorded
  // above, and in continue mode not even the original request. The returning
  // specialist is left out because the output block already carries its
  // message. Taken now, so it holds the conversation as it stood at the
  // handback and not the messages sent after it, which arrive on their own.
  const freshMissed = deltaSince(loadTranscript(convoId) || [], orchestrator.id, undefined, [specialistEntry.agentId], agentDisplayNames(), true);
  // With no handback prompt of its own (parked behind the person's message,
  // or paused by the circuit breaker), a fresh orchestrator is given this in
  // front of the first message it is sent instead.
  const orchFreshCatchUp = buildFreshHandbackCatchUp({ orchMissed: freshMissed, specialistId: specialistEntry.agentId, outputBlock });
  orchEntry.shortenedCopyCut = isCutCatchUp(freshMissed);

  // A chat message buffered during the kill/restore window supersedes the
  // out-of-scope routing prompt: the user has spoken, so the fresh
  // orchestrator parks idle and the replay (endConvoTransition below)
  // drives it instead. Same rule as the three finishDelegateClose gates;
  // without it the replayed message queues BEHIND the routing prompt and
  // dies unread in stdin when that prompt re-delegates (interception
  // SIGKILLs the orchestrator). The pipeline-complete prompt is not gated:
  // it only parks the orchestrator silently, never re-delegates, so the
  // replay queues safely behind it (matching the delegate COMPLETE paths).
  let promptSent = false;
  if (!wasPipelineComplete && bufferedFollowUpTakesOver(convoId, orchEntry, 'scope-return routing prompt')) {
    // parked by the gate; the replayed message drives the orchestrator
  } else {
    // Circuit breaker: check consecutive auto-resume count before sending prompt.
    // COMPLETE paths are low-risk (orchestrator goes silent) but still count.
    const resumeCount = incrementAutoResume(convoId);
    if (resumeCount >= MAX_CONSECUTIVE_AGENT_RESUMES) {
      console.log(`[CircuitBreaker] convo=${convoId} ${resumeCount} consecutive agent resumes in handleScopeReturn, pausing orchestrator`);
          recordEvent('circuit_breaker', { conv: convoId, d: { count: resumeCount } });
      resetAutoResume(convoId);
      orchEntry.idle = true; orchEntry.idleSince = Date.now();
      safeSend(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: `[Auto-paused: ${resumeCount} consecutive agent handoffs without user input. Last specialist: ${specialistEntry.agentId}. Please review the output above and send your next message to continue.]` }, _agent: orchestrator.id, _conversationId: convoId }));
    } else {
      const prompt = coldCatchUp + buildScopeReturnPrompt({
        mode, orchMissed, specialistId: specialistEntry.agentId, outputBlock,
        pendingRequest: specialistEntry.lastUserMessage || ''
      });
      // The same handback for a session started fresh, headed as an arrival.
      orchFreshPrompt = buildScopeReturnPrompt({
        mode, arriving: true, specialistId: specialistEntry.agentId, outputBlock,
        orchMissed: freshMissed,
        pendingRequest: specialistEntry.lastUserMessage || ''
      });

      proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: turnContent(orchEntry, convoId, prompt) } }) + '\n');
      promptSent = true;
      // LOGGED WHERE IT IS SENT, not where it is computed. Two branches above
      // this one park the prompt instead of writing it: a buffered user
      // message that supersedes it, and the auto-resume circuit breaker. A log
      // line emitted beside the spawn claimed a delta had gone in both cases.
      // A instrument that reports work it did not do is worse than no
      // instrument, because it is believed.
      console.log(`[ScopeReturn] convo=${convoId} to=${orchestrator.id} prompt sent`
        + deltaNote(orchMissed, Boolean(orchestratorSession)));
    }
  }
  // Parked with no prompt, it is held for the message that drives it instead.
  if (!promptSent) {
    holdFreshCatchUp(orchEntry, coldCatchUp);
    storeHeldCatchUp(convoId, orchEntry);
  }

  const orchWire = {
    enableInterception: true,
    onResult: (e) => {
      // Filter silent-park responses: strip sentinel and suppress near-empty/no-op output
      if (e.responseText && !isSilentParkResponse(e.responseText)) {
        const toolSummary = buildToolSummary(e.toolCalls);
        const textWithTools = toolSummary ? toolSummary + '\n' + e.responseText : e.responseText;
        appendTranscript(convoId, 'agent', e.agentId, textWithTools, undefined, e);
      }
      e.responseText = '';
      e.idle = true; e.idleSince = Date.now();
    }
  };
  wireProcessHandlers(orchEntry, convoId, null, orchWire);

  const onOrchClose = (orchCode) => {
    if (orchEntry.spawnFailed) return; // error handler already surfaced
    // THE ORCHESTRATOR'S STORED SESSION WAS GONE. Without this the handback
    // died here: the routing prompt went into a process that never read it,
    // the person's request was lost, and the next handback resumed the same
    // dead id. It starts again fresh, in the same entry, with the handback.
    if (mayStartFresh(orchEntry)) {
      startWithoutSession(orchEntry, convoId, args, orchFreshPrompt, orchWire, onOrchClose, orchFreshCatchUp);
      return;
    }
    orchEntry.exited = true;
    const current = chatProcesses.get(convoId);
    if (current === orchEntry) chatProcesses.delete(convoId);
    if (!orchEntry.resultSent) {
      safeSend(JSON.stringify({ type: 'system', subtype: 'done', code: orchCode,
        _agent: orchEntry.agentId, _conversationId: convoId, _processId: processId }));
    }
  };
  proc.on('close', onOrchClose);

  // Send done for the specialist that triggered the scope return
  safeSend(JSON.stringify({ type: 'system', subtype: 'done', code: 0,
    _agent: specialistEntry.agentId, _conversationId: convoId,
    _processId: specialistEntry.processId }));

  // The orchestrator is live: close any kill-window transition opened when
  // the specialist's auto-return kill fired, replaying buffered messages.
  endConvoTransition(convoId, specialistEntry);
}

// Respawn an orchestrator/parent with --resume as an idle, live process wired
// with the standard scope-return handlers. Used to keep a live process around
// after the loop guard blocks an immediate re-delegation: interception
// already SIGKILLed the orchestrator, so without this the turn is dropped and
// no process remains for the user to continue. The process idles waiting for
// the user's next stdin message (no prompt is written here).
function spawnResumedProcess(convoId, agentId, sessionId, processes, opts = {}) {
  const agentList = discoverAgents();
  const agentData = agentList.find(a => a.id === agentId || a.name === agentId);
  const systemPrompt = agentData ? buildSystemPrompt(agentData) : '';
  const disallowed = helpers.conversationDisallowedTools(getDisallowedTools());
  const permMode = getPermissionMode();
  const args = [...getBareArgs(), ...modelArgs(agentData), '--output-format', 'stream-json', '--input-format', 'stream-json',
    '--verbose', '--include-partial-messages', '--permission-mode', permMode,
    '--allowed-tools', getAllowedToolsInteractive(),
    ...(disallowed ? ['--disallowed-tools', disallowed] : [])];
  if (systemPrompt) args.push('--append-system-prompt', systemPrompt);
  if (agentData?.name) args.push('--agent', agentData.name);
  if (sessionId) args.push('--resume', sessionId);

  const processId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const proc = spawnClaude(args, { cwd: config.getWorkspace(), env: getSpawnEnv(convoId, agentId), stdio: ['pipe', 'pipe', 'pipe'] }, (err) => handleChatSpawnError(err, convoId));
  const entry = {
    process: proc, buffer: '', processId, agentId,
    responseText: '', exited: false, resultSent: false,
    pendingAgentTools: null, toolCalls: [], turnStartTime: Date.now(),
    idle: true,
    handbackAt: Date.now(), // stale end_delegation guard
  };
  // A respawned agent can hand back via its scope-return close path, so it
  // carries a delegation record like a delegate does.
  attachDelegationRecord(entry, createDelegationRecord({
    scopeReturnSource: opts.scopeReturnSource || null
  }));
  processes.set(convoId, entry);

  wireProcessHandlers(entry, convoId, null, {
    enableInterception: true,
    onResult: (e) => {
      // KNOWN LIMITATION: a respawned orchestrator that emits its own handoff marker here is self-treated as a scope-return. Low/narrow.
      noteHandoffMarker(e, e.responseText, (mode) => {
        console.log(`[ScopeReturn] convo=${convoId} agent=${e.agentId} ${mode} marker on respawned process`);
        scheduleScopeReturnKill(e, convoId); // follow-up in-window cancels; post-kill messages buffer
      });
      if (e.responseText && !isSilentParkResponse(e.responseText)) {
        const toolSummary = buildToolSummary(e.toolCalls);
        const textWithTools = toolSummary ? toolSummary + '\n' + e.responseText : e.responseText;
        appendTranscript(convoId, 'agent', e.agentId, textWithTools, undefined, e);
        if (e.deliveredTurns) e.deliveredTurns.push(e.responseText);
      }
      e.finalResponseText = e.responseText;
      e.responseText = '';
      e.idle = true; e.idleSince = Date.now();
    }
  });
  proc.on('close', (rCode) => {
    if (entry.spawnFailed) return;
    entry.exited = true;
    const cur = processes.get(convoId);
    if (entry.scopeReturn && cur === entry) {
      handleScopeReturn(entry, convoId, entry.scopeReturnMode);
      return;
    }
    if (cur === entry) {
      processes.delete(convoId);
      endConvoTransition(convoId, entry); // replay buffered messages into a fresh spawn
    }
    safeSend(JSON.stringify({ type: 'system', subtype: 'done', code: rCode, _agent: entry.agentId, _conversationId: convoId, _processId: processId }));
  });
  return entry;
}

// ── DELEGATION HANDLER (standalone, no WebSocket dependency) ──
function handleDelegation(msg, processes) {
  const convoId = msg.conversationId;
  const existing = processes.get(convoId);
  const isIntercepted = !!msg._intercepted;

  // For intercepted Agent tool calls, the parent is already killed
  if (!isIntercepted && (!existing || existing.exited)) {
    safeSend(JSON.stringify({ type: 'system', subtype: 'delegation_error', content: 'No active process to delegate from', _conversationId: convoId }));
    return;
  }

  const agentList = discoverAgents();
  const targetAgent = agentList.find(a => a.id === msg.targetAgent || a.name === msg.targetAgent)
    || agentList.find(a => a.displayName && a.displayName.toLowerCase() === String(msg.targetAgent).toLowerCase());
  if (!targetAgent || !targetAgent.fileName) {
    safeSend(JSON.stringify({ type: 'system', subtype: 'delegation_error', content: `Agent "${msg.targetAgent}" not found`, _conversationId: convoId }));
    return;
  }

  // Prevent duplicate delegation: if the target agent is already the active process (e.g. Agent tool
  // interception already spawned the delegate, then the DELEGATE marker triggers a second attempt)
  const currentEntry = processes.get(convoId);
  if (currentEntry && currentEntry.agentId === (targetAgent.id || targetAgent.name) && !currentEntry.exited) {
    console.log(`[Delegate] convo=${convoId} skipping duplicate delegation to ${targetAgent.id || targetAgent.name} (already active)`);
    return;
  }

  // Prevent immediate re-delegation to the specialist that just scope-returned
  if (existing && existing.scopeReturnSource === targetAgent.id) {
    recordEvent('delegation_error', { conv: convoId, agent: existing.agentId, d: { reason: 'loop_guard' } });
    console.log(`[ScopeReturn] convo=${convoId} preventing loop: ${targetAgent.id} just scope-returned`);
    const displayName = targetAgent.displayName || targetAgent.name;
    const orchestratorAgentId = isIntercepted ? (msg._parentAgentId || existing.agentId) : existing.agentId;
    // On an intercepted re-target the orchestrator was already SIGKILLed,
    // so blocking here would drop the turn and leave no live process. Respawn
    // the orchestrator idle (via --resume) so the user can continue; otherwise
    // just clear the flag on the still-live process.
    if (existing.exited && isIntercepted && msg._parentSessionId) {
      spawnResumedProcess(convoId, orchestratorAgentId, msg._parentSessionId, processes, { scopeReturnSource: null });
    } else {
      // KNOWN LIMITATION: when _parentSessionId is missing on an intercepted, already-killed orchestrator, it is not respawned (degrades to clearing the flag on a dead process). Narrow.
      existing.scopeReturnSource = null;
    }
    safeSend(JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: `${displayName} has already completed this task. Send your next message to continue.` },
      _agent: orchestratorAgentId, _conversationId: convoId
    }));
    return;
  }

  // Park the original process (or reference the killed one for intercepted calls)
  // An intercepted call names the parent it came from; one that does not falls
  // back to the agent whose process it found, as the loop guard above does.
  // With neither, there is no agent to hand back to, and starting the delegate
  // would leave its handback nobody to start: it is not started, and the
  // conversation stays as it was.
  const originalAgentId = isIntercepted ? (msg._parentAgentId || existing?.agentId) : existing.agentId;
  if (typeof originalAgentId !== 'string' || !originalAgentId) {
    console.log(`[Delegate] convo=${convoId} no agent to hand back to, so the delegation to ${targetAgent.id} was not started`);
    return;
  }
  const originalProcessId = isIntercepted ? (existing?.processId || 'intercepted') : existing.processId;
  if (!isIntercepted) existing.idle = true; existing.idleSince = Date.now();

  // Spawn delegate process
  const delegateProcessId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const isPlatformDelegate = targetAgent.type === 'platform';
  // Codex delegates are transactional: exec mode runs one process per turn,
  // so a delegated task is briefed, completed in one response, and control
  // returns to the parent with the output injected (the shared close handler
  // below). Direct conversations with Codex agents remain conversational via
  // thread resume; only the delegated flow is single-shot.
  const isCodexDelegate = targetAgent.runtime === 'codex';

  // Platform delegates (Doc): transactional, auto-return after task completion
  // Specialists with direct reports: multi-step pipeline, return when the pipeline is complete
  // Plain specialists: conversational, user controls when to return
  const targetHasDirectReports = !!buildTeamRoster(targetAgent.id, true);
  let delegationContext;
  if (isCodexDelegate) {
    // Transactional, and honest about the runtime's shape: a Codex exec
    // process cannot stay in the conversation to wait for a user reply, so
    // it must never promise to. Clarifications go through the handback.
    delegationContext = 'DELEGATION CONTEXT:\nYou have been delegated a task by another agent. Complete the task fully in this single response; you cannot wait for follow-up messages in this session. Prefer sensible defaults over asking questions. When the task is done, post your final summary and output <!-- RUNDOCK:COMPLETE --> at the very end of the response. If you genuinely cannot proceed without an answer from the user, state the question clearly in your response and still output <!-- RUNDOCK:COMPLETE -->; the reply will reach you when the task is re-delegated. Only use <!-- RUNDOCK:RETURN --> if the request is genuinely outside your scope and you cannot help. If your own part is finished but the request still needs something to happen next, for example work that belongs to another specialist, output <!-- RUNDOCK:CONTINUE --> instead of COMPLETE: COMPLETE means nothing remains to be done.';
  } else if (isPlatformDelegate) {
    delegationContext = 'DELEGATION CONTEXT:\nYou have been delegated a task by another agent. Complete the task in a single response if possible. When the task is done (agent created, skill saved, file written, question answered, etc.), output <!-- RUNDOCK:COMPLETE --> at the very end of that same response. Do not wait for follow-up questions. Do not ask if there is anything else. Just complete the task, confirm what you did, and return immediately. If you genuinely need clarification before you can proceed, ask, but prefer using sensible defaults over asking.\n\nException: if you have proposed a plan and are waiting for the user to confirm before you execute (e.g. you asked them to say "go ahead"), do NOT emit COMPLETE. Stay in the conversation and wait for their response. Only emit COMPLETE once the task is genuinely finished: you executed the work, or you answered the question fully with no pending user decision.\n\nOnly use <!-- RUNDOCK:RETURN --> if the request is genuinely outside your scope and you cannot help. This is rare.\n\nIf you finished your part but the request still needs something to happen next, output <!-- RUNDOCK:CONTINUE --> rather than COMPLETE. COMPLETE means nothing remains to be done, and it makes the orchestrator go quiet.';
  } else if (targetHasDirectReports) {
    delegationContext = 'DELEGATION CONTEXT:\nYou have been brought into this conversation by the orchestrator to run a task in your domain. You lead a support team and may delegate parts of the work to them. Do the real work, write the deliverables, and report the outcome.\n\nYou MUST hand control back using one of three markers, on its own line, as the very last thing in your response (after any final summary):\n\n- <!-- RUNDOCK:RETURN --> when the user asks for something outside your domain of expertise. Tell them briefly that this falls outside what you handle and you are handing them back so the right person can pick it up. Do NOT name other specialists or suggest who should handle it. Then emit the marker.\n\n- <!-- RUNDOCK:COMPLETE --> when the orchestrator\'s original delegated pipeline is finished end-to-end. All deliverables are written to their final locations and the workflow has reached its final status (for example content moved to Ready for Review, spec written and linked, final audit posted). Post your final summary first, then emit the marker.\n\n- <!-- RUNDOCK:CONTINUE --> when YOUR part is finished but the request is not. Use this whenever your handback asks for anything to happen next, including work for another specialist. COMPLETE means nothing remains to be done; if you find yourself writing "passing this back so it can go to someone else" or "this now needs X", the marker you want is CONTINUE. Post your final summary first, then emit the marker.\n\nDo NOT emit any of these markers when you are pausing at a decision point to let the user choose between options, presenting drafts, hooks, options, or recommendations for user review, asking the user to confirm something before continuing, or waiting at a human gate midway through a multi-phase pipeline. Those are pauses, not completions. Stay in the conversation as the active agent and wait for the user\'s next message. You will pick up where you left off when they respond.\n\nReturning on completion is how control flows back up the chain. If you silently stop, the user\'s next message will be routed to the wrong agent.';
  } else {
    delegationContext = 'DELEGATION CONTEXT:\nYou have been brought into this conversation by the orchestrator to handle a specific request. Help the user with their request. Have a natural conversation. Stay in the conversation and keep helping with follow-up questions in your domain.\n\nIMPORTANT: Do NOT return after completing a single task. The user may have more questions for you. Wait for their next message.\n\nOnly return to the orchestrator (output <!-- RUNDOCK:RETURN --> at the very end of your response) when:\n- The user asks for something outside your area of expertise. Tell them briefly that this falls outside what you handle and you are handing them back so the right person can pick it up. Do NOT name other specialists or suggest who should handle it. That is the orchestrator\'s job. Then output the RETURN marker.\n\nDo not attempt tasks you are not designed for. Hand back promptly so the orchestrator can route correctly.';
  }

  const systemPrompt = buildSystemPrompt(targetAgent);
  const fullPrompt = systemPrompt + '\n\n' + delegationContext;

  // Look up prior session for this target agent in this conversation.
  // If found, resume instead of cold-spawning so the delegate retains its
  // internal context (tool results, reasoning, working state) from earlier turns.
  // Platform delegates are excluded: they are transactional one-shot processes.
  let priorSessionId = null;
  if (!isPlatformDelegate) {
    try {
      priorSessionId = lastSessionFor(readConversations(), convoId, targetAgent.id);
    } catch (e) { /* cold spawn on failure */ }
  }

  const delegateDisallowed = helpers.conversationDisallowedTools(getDisallowedTools());
  const delegatePermMode = getPermissionMode();
  const delegateArgs = [...getBareArgs(), ...modelArgs(targetAgent), '--output-format', 'stream-json', '--input-format', 'stream-json',
    '--verbose', '--include-partial-messages', '--permission-mode', delegatePermMode,
    '--allowed-tools', getAllowedToolsInteractive(),
    ...(delegateDisallowed ? ['--disallowed-tools', delegateDisallowed] : []),
    '--append-system-prompt', fullPrompt,
    ...(priorSessionId ? ['--resume', priorSessionId] : []),
    '--agent', targetAgent.name];

  // SAYS WHETHER THE DELTA WENT, AND HOW BIG IT WAS. Without this a reader
  // cannot tell a delegate that received no catch-up from one that received it
  // and ignored it, which are different faults with different fixes.
  // ARRIVING COUNTS TOO, not only returning.
  //
  // A delegate brought in by an intercepted Agent call was given the brief and
  // nothing else, on the reasoning that the orchestrator's brief is
  // sufficient. The brief is written at one moment about one task, and the
  // conversation moves on around it.
  //
  // Observed: an orchestrator wrote a post itself because the content writer
  // only covers another channel. A research lead was then delegated to, saw
  // only "research this site", and when the user asked for the work to go back
  // for the next iteration of that post, looked for a draft, could not see
  // one, said so, and declared the pipeline finished. The orchestrator, which
  // had written the post and still held it, was resumed under the
  // pipeline-complete prompt and ordered to stay silent. The agent with the
  // context was silenced by an agent without it.
  //
  // deltaSince with no prior turn for this agent already returns the whole
  // conversation, capped, attributed and reporting what it dropped: exactly
  // what someone walking in needs. The reason this was withheld was cost, and
  // the cap is the answer to cost.
  //
  // NOT GATED ON ANYTHING. Every delegate gets the delta, whichever way the
  // delegation started and whichever runtime it lands on.
  //
  // Two gates used to stand here and both were wrong. Excluding Codex was
  // implementation convenience dressed as a rule ("its prompt assembly is
  // separate"), and it is not separate for this: both Codex branches below
  // already send contextWithHistory, which is what carries the catch-up.
  //
  // The second gate excluded a cold spawn that had not come through an
  // intercepted Agent call, because that one was handed the whole conversation
  // rendered in full instead, and sending both would have been the same text
  // twice. Rendering it in full was the fault. The two ways a delegation can
  // start differ only in who asked for it, and they were handing the arriving
  // agent contexts of completely different sizes: the delta is bounded at
  // DELTA_CAP_CHARS, and the full rendering had no character bound at all,
  // only the transcript's own 1000-entry soft cap, with every tool summary
  // included. On the longest real three-agent conversation on disk that was 47
  // million tokens against 89 thousand. Nothing in the interface said which
  // one a delegation had taken.
  // ARRIVING MEANS A RESUME WILL NOT HAPPEN, not "no id was stored".
  //
  // Codex validates the stored thread id before resuming (codexResumeId
  // below). A MALFORMED id is a non-empty string that fails that check, so the
  // delegate gets a FRESH thread while `!priorSessionId` says it is returning.
  //
  // An EXPIRED id is not caught here and cannot be: isValidThreadId reads the
  // string's shape, not the app-server's state. That case is handled where it
  // becomes knowable, at the fresh-thread fallback below, which carries an
  // arrival's catch-up precisely because this check cannot see it coming. It was then handed "since your last turn" over a slice of a
  // conversation it had never seen: the exact defect this change exists to
  // fix, reached by the one path that looks like a resume and is not.
  //
  // One decision, read by both, so the heading can never disagree with the
  // thread actually receiving it.
  const willResume = isCodexDelegate
    ? codexRuntime.isValidThreadId(priorSessionId)
    : Boolean(priorSessionId);
  const arriving = !willResume;
  const missed = deltaSince(loadTranscript(convoId) || [], targetAgent.id, undefined, [], agentDisplayNames(), arriving);
  console.log(`[Delegate] convo=${convoId} from=${originalAgentId} to=${targetAgent.id} proc=${delegateProcessId} runtime=${targetAgent.runtime}${willResume ? ` resume=${priorSessionId}` : ''}`);
  // The delta is reported where it is sent, below. Nothing can skip this
  // delegate's write today, so logging it here would not lie: it is placed at
  // the send anyway so the rule is the same at all three sites and there is no
  // exception for a future reader to know about. Two of these logs already
  // drifted into claiming deltas that never went.
  const noteDelegateSend = () => console.log(
    `[Delegate] convo=${convoId} to=${targetAgent.id} prompt sent`
    + deltaNote(missed, willResume));
  recordEvent('delegation_start', { conv: convoId, agent: originalAgentId, runtime: targetAgent.runtime, d: { from: originalAgentId, to: targetAgent.id, intercepted: isIntercepted } });

  // Normalised for the codex path: thread resolution and prompt must agree
  // on whether this is a resume (see startCodexTurn for the identity-loss
  // hazard). Codex delegates have NO per-turn child process: their turn runs
  // on the shared app-server, so delegateProc stays null for them.
  const codexResumeId = isCodexDelegate && willResume ? priorSessionId : null;
  const delegateProc = isCodexDelegate
    ? null
    : spawnClaude(delegateArgs, {
        cwd: config.getWorkspace(),
        env: getSpawnEnv(convoId, targetAgent.id),
        stdio: ['pipe', 'pipe', 'pipe']
      }, (err) => handleChatSpawnError(err, convoId));

  const delegateEntry = {
    process: delegateProc || undefined, runtime: targetAgent.runtime, buffer: '', processId: delegateProcessId,
    agentId: targetAgent.id, responseText: '', exited: false, resultSent: false, lastTurnOutcome: null, idle: false,
    isPlatformDelegate, lastUserMessage: msg.context, receivedFollowUp: false,
    isIntercepted,
    pendingAgentTools: null,
    toolCalls: [], turnStartTime: Date.now(),
    delegation: {
      originalAgentId, originalProcessId,
      originalProcess: isIntercepted ? null : existing.process,
      originalEntry: isIntercepted ? null : existing,
      parentSessionId: isIntercepted ? msg._parentSessionId : null,
      // For sub-delegates (e.g. sub-agent spawned via lead interception): track the orchestrator
      // so out-of-scope returns can skip the mid-level parent and go straight back.
      orchestratorEntry: isIntercepted && existing?.delegation?.originalEntry
        ? existing.delegation.originalEntry : null,
      orchestratorAgentId: isIntercepted && existing?.delegation?.originalAgentId
        ? existing.delegation.originalAgentId : null
    }
  };
  // The record entry of the person's message the delegating turn answered:
  // its images and PDFs go to the specialist with the brief.
  if (existing && existing.attachmentEntry) delegateEntry.attachmentEntry = existing.attachmentEntry;
  // Kept apart for the brief, which a follow-up sent to the delegate before
  // it starts must not change.
  const delegateAttachmentEntry = delegateEntry.attachmentEntry;
  // The delegation record owns the durable state: the accumulated turn log
  // for the handback, the timestamp bounding the transcript fallback, and
  // the Agent calls from the delegating turn that were not run (named back
  // to the caller so it can sequence them instead of believing they ran).
  attachDelegationRecord(delegateEntry, createDelegationRecord({
    deferredTargets: msg._deferredTargets || null
  }));
  processes.set(convoId, delegateEntry);

  // A NEW DELEGATION STARTS UNRETURNED. The flag answers "did the delegation
  // that is running now hand back", and without this it would answer "has this
  // conversation ever had a handback": true forever after the first one. Every
  // later delegation would then be reconciled away on a relaunch, which is the
  // reported bug returning for every delegation after the first.
  setDelegationReturned(convoId, false);

  // Notify client of agent switch. The handoff line rides along because this
  // message is already sent synchronously, already names who is leaving, and
  // already drives the divider the line has to appear above.
  // The only switch without `returning`: this is the forward delegation, and
  // every other one restores an agent that already had the work.
  safeSend(JSON.stringify({
    type: 'system', subtype: 'agent_switch', _conversationId: convoId, _processId: delegateProcessId,
    fromAgent: originalAgentId, toAgent: targetAgent.id,
    ...(msg._handoffLine ? { handoffLine: msg._handoffLine } : {})
  }));
  safeSend(JSON.stringify({ type: 'system', subtype: 'process_started', _conversationId: convoId, _processId: delegateProcessId, _agent: targetAgent.id }));

  // WHAT IT MISSED WHILE IT WAS AWAY.
  //
  // A resumed delegate carries its own history in its session and is given the
  // orchestrator's brief, and until now nothing else: it could not see what the
  // other agents did between its turns. A specialist came back to her own draft
  // after two other agents had worked, and rebuilt it from scratch, because
  // nothing told her any of it had happened.
  //
  // TWO CASES, and one bound over both of them.
  //
  //   - An ARRIVING delegate, with no thread to resume, gets the brief
  //     prefixed by the conversation so far.
  //   - A RESUMED delegate gets the brief prefixed by what it missed since its
  //     own last turn, because its session already holds the rest.
  //
  // How the delegation was asked for does not appear in that list, and that is
  // the point: an agent walking into a conversation needs the same thing
  // whether another agent called for it through the Agent tool or wrote the
  // handoff marker into its own reply.
  //
  // The comment here used to say "only for a resumed delegate... a first-time
  // delegate has missed nothing", which was the premise an earlier change
  // overturned. A first-time delegate has missed everything: it is the
  // conversation it never saw, not turns it took and forgot.
  const contextWithHistory = buildDelegateContext({ missed, brief: msg.context, arriving });
  // The Claude delegate's stream wiring, kept so a delegate started again
  // without its session is wired exactly as this one was.
  let delegateWire = null;
  // And the brief it is started again with, which is set beside the wiring.
  let freshDelegateContext = null;

  if (isCodexDelegate) {
    // Codex takes the whole prompt in one turn: identity + platform rules +
    // delegation contract on a fresh thread (Codex has no --agent or
    // --append-system-prompt equivalent); contract + brief on a resumed
    // thread (instructions are already in the thread).
    // The fresh variant travels too: if the stored thread turns out to be
    // expired, wireCodexDelegate falls back to a fresh thread and must use
    // the full prompt.
    // THE FALLBACK PROMPT IS ALWAYS AN ARRIVAL'S PROMPT.
    //
    // isValidThreadId checks the SHAPE of the stored id and nothing else: a
    // thread that has genuinely expired is still well-formed, so it passes and
    // `arriving` reads false. wireCodexDelegate then discovers the resume fails
    // and falls back to a fresh thread, which holds nothing, while this prompt
    // would have told the delegate what it missed "since its last turn" on a
    // thread it does not have. That is this card's own defect, reached by the
    // one path where the check cannot know the answer in advance.
    //
    // So the fallback carries a catch-up built as an arrival. It costs a second
    // delta only for a codex delegate that is attempting a resume, and it is
    // bounded by the same cap as the first.
    // The arrival's catch-up, kept so the person can be told if the fresh thread
    // is handed a shortened copy. Without a stored thread it is `missed` itself.
    const codexArrivingMissed = codexResumeId
      ? deltaSince(loadTranscript(convoId) || [], targetAgent.id, undefined, [], agentDisplayNames(), true)
      : missed;
    const codexArrivingContext = codexResumeId
      ? buildDelegateContext({
          missed: codexArrivingMissed,
          brief: msg.context,
          arriving: true,
        })
      : contextWithHistory;
    const codexFreshPrompt = [readAgentInstructions(targetAgent), fullPrompt, codexArrivingContext].filter(Boolean).join('\n\n');
    const codexPrompt = codexResumeId
      ? `${delegationContext}\n\n${contextWithHistory}`
      : codexFreshPrompt;
    // With no per-turn process there is no 'close' event: the turn's done
    // event fires this hook instead, running the SAME restoration handler
    // Claude delegates attach to process close (defined below).
    delegateEntry.onTurnDone = (code) => handleDelegateClose(code);
    wireCodexDelegate(delegateEntry, convoId, codexPrompt, {
      resumeThreadId: codexResumeId,
      model: targetAgent.model || undefined,
      freshPrompt: codexFreshPrompt,
      shortenedNotice: () => shortenedCopyFor(targetAgent.id, codexArrivingMissed),
    });
    // Reports delta=none, which is the truth here: a resumed Codex thread
    // already carries the history, so no delta is built for it. Said out loud
    // rather than left to inference from a missing line.
    noteDelegateSend();
  } else {
  delegateProc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: turnContent(delegateEntry, convoId, contextWithHistory, delegateAttachmentEntry) } }) + '\n');
  recordWritten(delegateEntry, convoId);
  noteDelegateSend();
  if (arriving) sendShortenedCopyNotice(convoId, delegateProcessId, shortenedCopyFor(targetAgent.id, missed));

  // WHAT THIS DELEGATE IS STARTED AGAIN WITH, should Claude Code refuse its
  // resume: an arrival's brief, since a fresh session has no last turn for
  // "since" to mean. Taken now, so it holds the conversation as it stood when
  // the delegation began. Built when the refusal came, it also held whatever
  // the person had sent in the meantime, which is carried across on its own,
  // so the delegate read the same message twice.
  const delegateFreshMissed = arriving ? missed : deltaSince(loadTranscript(convoId) || [], targetAgent.id, undefined, [], agentDisplayNames(), true);
  delegateEntry.shortenedCopyCut = isCutCatchUp(delegateFreshMissed);
  freshDelegateContext = arriving ? contextWithHistory : buildDelegateContext({
    missed: delegateFreshMissed,
    brief: msg.context,
    arriving: true,
  });

  delegateWire = {
    enableInterception: true,
    onResult: (e) => {
      // THE RESOLVER DECIDES, NOT THIS SITE. This used to name the two markers
      // it knew about and rebuild their precedence by hand, so a third marker
      // was inert here: a delegate emitting CONTINUE set neither flag, no
      // handoff was seen, and the auto-return never fired. The marker existed
      // everywhere except the place it is consumed. Reading `mode` means a
      // fourth marker cannot repeat that.
      const markers = resolveMarkers(e.responseText);
      const { hasReturn: hasOutOfScope, hasComplete, hasCrudMarker } = markers;
      const hasHandoff = Boolean(markers.mode);
      const shouldAutoReturn = e.isPlatformDelegate
        ? (hasHandoff || hasCrudMarker)
        : hasHandoff;

      if (markers.mode === 'continue') {
        e.returnMarkerSeen = 'continue';
        console.log(`[Delegate] convo=${convoId} agent=${e.agentId} CONTINUE marker detected (its part done, request is not)`);
      } else if (hasComplete) {
        e.returnMarkerSeen = 'complete';
        if (hasOutOfScope) {
          console.log(`[Delegate] convo=${convoId} agent=${e.agentId} both RETURN and COMPLETE markers detected, treating as COMPLETE (pipeline done)`);
        } else {
          console.log(`[Delegate] convo=${convoId} agent=${e.agentId} COMPLETE marker detected (pipeline done)`);
        }
      } else if (hasOutOfScope) {
        // Platform delegates are transactional: they do the task and return.
        // If a platform delegate emits RETURN but actually did the work (no
        // out-of-scope language in the response), treat it as COMPLETE.
        // This is a server-side safety net for models that ignore the
        // COMPLETE instruction in the delegation context.
        const outOfScopePhrases = /outside (my|what I|this agent's) scope|I can('|no)t help with th|falls outside what I handle|not (something|a task) I (can |)handle|genuinely outside my/i;
        if (e.isPlatformDelegate && !outOfScopePhrases.test(e.responseText)) {
          e.returnMarkerSeen = 'complete';
          console.log(`[Delegate] convo=${convoId} agent=${e.agentId} platform delegate RETURN overridden to COMPLETE (no out-of-scope language detected)`);
        } else {
          e.returnMarkerSeen = 'return';
          console.log(`[Delegate] convo=${convoId} agent=${e.agentId} RETURN marker detected (out-of-scope)`);
        }
      }

      if (shouldAutoReturn) {
        console.log(`[Delegate] Server-side auto-return convo=${convoId} (outOfScope=${hasOutOfScope}, complete=${hasComplete}, crud=${hasCrudMarker})`);
        // A user follow-up in this window cancels the auto-return; once the
        // kill fires, later messages buffer instead of hitting dying stdin.
        // Cards this turn raised (team-markers.js) hold it until each is decided;
        // pendingKill marks the wait, and a follow-up clears it as it would the kill.
        e.pendingKill = true;
        afterTeamCards(e, () => { if (e.pendingKill && !e.exited) scheduleScopeReturnKill(e, convoId); });
      }

      e.finalResponseText = e.responseText;
      if (e.responseText) {
            const toolSummary = buildToolSummary(e.toolCalls);
            const textWithTools = toolSummary ? toolSummary + '\n' + e.responseText : e.responseText;
            appendTranscript(convoId, 'agent', e.agentId, textWithTools, undefined, e);
            // Accumulate before the reset: the reset is correct for per-turn
            // streaming, but the handback must carry every turn.
            e.deliveredTurns.push(e.responseText);
          }
      e.responseText = '';
      e.idle = true; e.idleSince = Date.now();
    }
  };
  wireProcessHandlers(delegateEntry, convoId, null, delegateWire);
  }

  // Shared close path for BOTH runtimes: Claude delegates attach it to the
  // child process's 'close'; Codex delegates fire it from their turn's done
  // event (entry.onTurnDone above). It owns agent_switch/done and parent
  // restoration. A child's close gives (code, signal); a Codex done gives the
  // code alone.
  // A Codex card held for this close (codex-glue.js sendOrHoldForClose) is
  // taken once. Every close that draws no line puts it out as it was held.
  const takeHeldCard = () => {
    const held = delegateEntry.heldCodexNotice || null;
    delegateEntry.heldCodexNotice = null;
    return held;
  };
  const releaseHeldCard = () => { const held = takeHeldCard(); if (held) held.send(); };
  const handleDelegateClose = (code, signal) => {
    if (delegateEntry.spawnFailed) { releaseHeldCard(); return; } // error handler already surfaced
    delegateEntry.exited = true;
    const current = processes.get(convoId);
    if (current !== delegateEntry) { releaseHeldCard(); return; }

    // THE DELEGATE'S STORED SESSION WAS GONE, which is how a conversation
    // became unusable. Read back by lastSessionFor, the dead id was resumed,
    // refused, and taken for an ordinary exit: the parent was parked in
    // silence and the next delegation to this agent resumed the same id. It
    // starts again here instead, fresh, in the same entry, and is briefed as
    // an arrival: a fresh session has no last turn for "since" to mean.
    if (mayStartFresh(delegateEntry)) {
      startWithoutSession(delegateEntry, convoId, delegateArgs, freshDelegateContext, delegateWire, handleDelegateClose, '', delegateAttachmentEntry);
      return;
    }

    // The delegate is gone but its replacement (restored parent, respawned
    // orchestrator) is not ready yet: enter the restoring state so a chat
    // message arriving now is buffered rather than racing the restoration.
    // When an auto-return kill opened the window this moves killing ->
    // restoring on the same queue. endConvoTransition replays any buffered
    // messages against the restored process once restoration completes.
    beginConvoTransition(convoId, 'restoring', delegateEntry);
    const runRestore = () => {
      try { finishDelegateClose(code, signal); }
      finally { endConvoTransition(convoId, delegateEntry); }
    };
    // RUNDOCK_TEST_RESTORE_DELAY_MS (test-only seam, default 0) widens this
    // window so the race is deterministically testable; in production the
    // restoration runs synchronously on the close event, exactly as before.
    if (RESTORE_DELAY_MS > 0) setTimeout(runRestore, RESTORE_DELAY_MS);
    else runRestore();
  };

  // Restoration body (behaviour unchanged apart from the buffered-follow-up
  // gates); separated from handleDelegateClose so the restoring window above
  // can wrap, and under test delay, it.
  const finishDelegateClose = (code, signal) => {
    // A chat message buffered during the kill/restore window supersedes the
    // handoff's auto-continue: the user has spoken, so their replayed message
    // drives the restored parent instead of a routing prompt. Mirrors the
    // live-window rule where a follow-up cancels the auto-return.
    // Multi-target honesty: Agent calls from the delegating turn that were
    // not run are named back to the caller. The engine used to discard them
    // with no log and no event, so callers believed parallel work happened.
    // Worded to inform, not to command: two of the receiving prompts require
    // the parent to output <silent>, so the note must survive being read
    // without being acted on until the parent's next active turn.
    const deferred = delegateEntry.deferredTargets || [];
    const deferredNote = deferred.length
      ? `\n\nNOTE: the turn that delegated to ${delegateEntry.agentId} also invoked the Agent tool for: ${deferred.join(', ')}. Delegation is sequential, so ${deferred.length === 1 ? 'that call was' : 'those calls were'} NOT run. If that work is still needed, sequence it one target at a time on your next active turn.`
      : '';

    // If cancelled by user, skip all parent restoration logic
    if (delegateEntry.cancelled) {
      console.log(`[Delegate] convo=${convoId} delegate was cancelled, skipping parent restoration`);
      processes.delete(convoId);
      releaseHeldCard();
      return;
    }

    // Signal layer: every delegate handback converges here for both runtimes
    // (Claude via process close, Codex via onTurnDone). kind 'none' is a
    // markerless exit; the tail scan mirrors the intercepted branch below
    // without changing its behavior.
    recordEvent('handback', {
      conv: convoId, agent: delegateEntry.agentId, runtime: delegateEntry.runtime || 'claude',
      d: {
        kind: delegateEntry.returnMarkerSeen
          || resolveMarkers(delegateEntry.finalResponseText || delegateEntry.responseText).mode
          || 'none',
        to: delegateEntry.delegation.originalAgentId,
      },
    });

    // Flush remaining buffer
    if (delegateEntry.buffer.trim()) {
      try {
        const parsed = JSON.parse(delegateEntry.buffer);
        parsed._agent = delegateEntry.agentId;
        parsed._conversationId = convoId;
        parsed._processId = delegateProcessId;
        // HELPERS: what Claude Code says of a message is for no page.
        if (!helpers.HELPERS_ENABLED || parsed.type !== 'command_lifecycle') safeSend(JSON.stringify(parsed));
      } catch (e) {}
    }

    // Restore original process
    const orig = delegateEntry.delegation.originalEntry;

    // WHAT THE SPECIALIST DECLARED, derived once for every restoration branch
    // below. This lived inside the intercepted branch, so the non-intercepted
    // one could not see it and parked its parent in silence whatever the
    // specialist had said. Deriving it twice would have worked and would have
    // been the fourth copy of this rule in the file.
    //
    // RETURN means the user asked for something outside the specialist's
    // domain; COMPLETE means the delegated pipeline finished end-to-end;
    // CONTINUE means this specialist's part is done and the request is not.
    let returnMarkerSeen = delegateEntry.returnMarkerSeen || null;
    if (!returnMarkerSeen) {
      // Tail scan for a marker the onResult handler never saw (e.g. the
      // process died after streaming it). Same single resolver, same precedence.
      returnMarkerSeen = resolveMarkers(delegateEntry.finalResponseText || delegateEntry.responseText).mode;
    }

    // WHAT THEY DELIVERED, for every branch that promises it. Each restoration
    // path tells the agent it is resuming to act on the specialist's work.
    // This was computed inside one branch only, so another said "read what they
    // delivered above" to an orchestrator that had never been sent it: an agent
    // told to act on work it was never shown, which is the defect this change
    // exists to fix, written into the fix itself.
    const handbackOutput = buildHandbackPayload(delegateEntry, convoId);
    const handbackBlock = handbackOutput
      ? `\n\n--- ${delegateEntry.agentId} ---\n${handbackOutput}\n---`
      : '';

    // DID THE DELEGATE FINISH? Decided once, before any branch, from how its
    // last turn ended: a successful result since that turn began, or a marker
    // (the tail scan above included). Without either it stopped before
    // finishing, and every branch says so instead of passing on its partial
    // work as done. A turn the person stopped returned above, and a restart
    // after an expired session never reaches here.
    const failed = !returnMarkerSeen && delegateEntry.lastTurnOutcome !== 'success'
      ? {
        code: code ?? null,
        signal: signal || null,
        reason: stopReason({ codex: delegateEntry.runtime === 'codex', lastTurnOutcome: delegateEntry.lastTurnOutcome, code, signal }),
      }
      : null;
    // A card held for this close goes out now when the delegate finished;
    // when it stopped, the line below carries what the card would have said.
    const heldCard = takeHeldCard();
    if (heldCard && !failed) heldCard.send();
    // Who has the conversation again, for the line below: set only where
    // control returns to a parent, so with no parent the line names none.
    let restoredTo = null;

    if (delegateEntry.isIntercepted) {
      const isOutOfScope = returnMarkerSeen === 'return';
      const isPipelineComplete = returnMarkerSeen === 'complete';
      // A nested delegate can hand back with work outstanding too. Without this
      // it falls through to the normal-exit branch below, which parks the parent
      // silently: the same defect CONTINUE exists to fix, one level down.
      const isContinue = returnMarkerSeen === 'continue';
      // Both mean "the parent must act", so both take the gate and the breaker.
      const parentMustAct = isOutOfScope || isContinue;
      const orchestratorEntry = delegateEntry.delegation.orchestratorEntry;
      const orchestratorAgentId = delegateEntry.delegation.orchestratorAgentId;

      console.log(`[AgentIntercept] convo=${convoId} close handler: isIntercepted=${delegateEntry.isIntercepted} marker=${returnMarkerSeen || 'none'} hasOrchestratorEntry=${!!orchestratorEntry} orchestratorExited=${orchestratorEntry?.exited}`);

      // WHO A HANDBACK GOES TO. Work handed back goes to the agent that
      // delegated it: a COMPLETE or a CONTINUE from a lead's own report
      // resumes the lead (the mid-level restore below), so a three-level team
      // keeps its own pipeline instead of the orchestrator surfacing in the
      // middle of it. Only an out-of-scope RETURN skips the lead, because the
      // request needs somebody outside the chain and routing it is the
      // orchestrator's job; replaying it through the lead first would be pure
      // overhead. That RETURN path is the one the chain-edges suite pins
      // deterministically, and it is unchanged.
      if (isOutOfScope && orchestratorEntry && !orchestratorEntry.exited) {
        // Skip mid-level parent, return directly to orchestrator
        console.log(`[AgentIntercept] convo=${convoId} sub-delegate handed back (${returnMarkerSeen}), skipping ${delegateEntry.delegation.originalAgentId}, restoring orchestrator ${orchestratorAgentId}`);

        orchestratorEntry.idle = true; orchestratorEntry.idleSince = Date.now();
        orchestratorEntry.delegation = null;
        orchestratorEntry.handbackAt = Date.now(); // stale end_delegation guard
        processes.set(convoId, orchestratorEntry);

        // A live orchestrator taken back off idle. Recorded as where control
        // went, because in a nested chain this parent may not be the base agent.
        recordControlReturnedTo(convoId, orchestratorAgentId);
        // SILENT WHENEVER THE AGENT BEING RESTORED WILL NOT SPEAK, and
        // reachability is part of that, not a separate condition the wake adds
        // later. With a dead stdin this orchestrator cannot be driven at all,
        // and drawing its arrival shows an agent joining and doing nothing,
        // which reads as a hang.
        //
        // The switch is still SENT, because it is what clears the departing
        // delegate's working indicator and moves the active agent; only the
        // divider is suppressed.
        //
        // Declared here rather than inline in the branch below so that drawing
        // an arrival and waking the orchestrator read ONE answer. Left apart,
        // the wake asked a question the drawing did not, which is exactly how
        // this went wrong on the sibling path.
        const orchestratorReachable = Boolean(orchestratorEntry.process
          && orchestratorEntry.process.stdin
          && orchestratorEntry.process.stdin.writable
          && !orchestratorEntry.process.killed);
        // Asked once, ahead of the send, so the drawing and the waking share the
        // answer. A buffered message drives this orchestrator just as an
        // auto-continue would, so it counts as speaking and therefore draws;
        // reading reachability alone suppressed an arrival the replay justified.
        // Same shape as the non-intercepted restore below, and the third path
        // where this pattern was missed rather than absent.
        const orchestratorBufferedTookOver = bufferedFollowUpTakesOver(convoId, orchestratorEntry, 'RETURN auto-continue');
        const orchestratorWillSpeak = orchestratorBufferedTookOver || orchestratorReachable;
        safeSend(JSON.stringify({
          type: 'system', subtype: 'agent_switch', _conversationId: convoId,
          fromAgent: delegateEntry.agentId, toAgent: orchestratorAgentId, returning: true,
          ...switchSilence(orchestratorWillSpeak)
        }));

        // Only a RETURN reaches this branch, so the orchestrator is always
        // woken to route the pending request, unless a buffered message
        // drives it instead.
        if (orchestratorBufferedTookOver) {
          // orchestrator stays idle; the replayed message drives it
        } else if (orchestratorReachable) {
          // RETURN path: auto-continue to route the pending request to another specialist
          const resumeCount = incrementAutoResume(convoId);
          if (resumeCount >= MAX_CONSECUTIVE_AGENT_RESUMES) {
            console.log(`[CircuitBreaker] convo=${convoId} ${resumeCount} consecutive agent resumes, pausing orchestrator`);
          recordEvent('circuit_breaker', { conv: convoId, d: { count: resumeCount } });
            resetAutoResume(convoId);
            safeSend(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: `[Auto-paused: ${resumeCount} consecutive agent handoffs without user input. Agents involved: ${delegateEntry.agentId} → ${orchestratorAgentId}. Please review the output above and send your next message to continue.]` }, _agent: orchestratorAgentId, _conversationId: convoId }));
          } else {
            const pendingRequest = delegateEntry.lastUserMessage || '';
            setTimeout(() => {
              if (!orchestratorEntry.exited) {
                console.log(`[AgentIntercept] convo=${convoId} auto-continuing orchestrator after skip-level ${returnMarkerSeen} (resume ${resumeCount}/${MAX_CONSECUTIVE_AGENT_RESUMES})`);
                orchestratorEntry.responseText = '';
                orchestratorEntry.idle = false; orchestratorEntry.idleSince = null;
                safeSend(JSON.stringify({ type: 'system', subtype: 'process_started', _conversationId: convoId, _processId: orchestratorEntry.processId, _agent: orchestratorAgentId, autoContinue: true }));
                // A CONTINUE no longer reaches this branch (it resumes the lead
                // that delegated), so the wording is the out-of-scope one,
                // which is what a RETURN declared.
                const prompt = pendingRequest
                  ? `[SYSTEM: A specialist just returned because the user asked for something outside their scope. The user's pending request is: "${pendingRequest}"\n\nRoute this request now. Delegate to the right specialist if one fits, or handle it yourself. Do not summarise what the previous specialist did. Do not ask the user to repeat themselves. Respond to their request.${deferredNote}]`
                  : `[SYSTEM: A specialist just returned. Ask the user what they need next.${deferredNote}]`;
                try {
                  orchestratorEntry.process.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: turnContent(orchestratorEntry, convoId, prompt) } }) + '\n');
                  startClaudeTurnKeepalive(orchestratorEntry, convoId);
                } catch (err) {
                  console.warn(`[AgentIntercept] convo=${convoId} failed to write to orchestrator stdin: ${err.message}`);
                }
              }
            }, 300);
          }
        }

        safeSend(JSON.stringify({ type: 'system', subtype: 'done', code, _agent: delegateEntry.agentId, _conversationId: convoId, _processId: delegateProcessId }));
        return;
      }

      // Intercepted return: restart mid-level parent with --resume
      //
      // RECORDED HERE BECAUSE THIS IS WHERE THE ORDINARY HANDBACK HAPPENS. A
      // normal single-level delegation returns through this path and never
      // reaches handleScopeReturn, which fires only for a second-level event.
      //
      // The parent may itself be a delegate in a nested chain, so what is
      // recorded is WHERE control went, and only reaching the base agent counts
      // as the conversation having come back.
      const parentAgentId = delegateEntry.delegation.originalAgentId;
      recordControlReturnedTo(convoId, parentAgentId);
      restoredTo = parentAgentId;
      // THE ORCHESTRATOR PARKED BEHIND THE LEAD IS RETIRED. When a WS
      // delegation started this chain, the orchestrator is still alive behind
      // the lead, and the lead is resumed here as a fresh process that holds
      // no link to it. Left running it is unreferenced: nothing restores it,
      // and the lead's own later handback resumes the orchestrator BY SESSION,
      // which would put a second process on that session beside it. Retiring
      // it makes this chain the same shape as one interception started, the
      // shape every later handback path already expects. Only the idle
      // process goes; its session, and so the conversation, stays.
      if (orchestratorEntry && !orchestratorEntry.exited) {
        console.log(`[AgentIntercept] convo=${convoId} retiring orchestrator ${orchestratorAgentId} parked behind ${parentAgentId}`);
        orchestratorEntry.exited = true;
        orchestratorEntry.cancelled = true;
        stopEntryProcess(orchestratorEntry, 'SIGTERM');
      }
      const parentSessionId = delegateEntry.delegation.parentSessionId;
      // Silent on exactly the branches that park the parent. Both the
      // pipeline-complete and the no-marker exits below restart it with the
      // specialist's output for context and then park it, and both already
      // send their process_started with `silent: true`, which is the same
      // statement about the same turn. The switch says control moved; it does
      // not claim anyone is about to speak.
      const parentWillSpeak = parentMustAct;
      safeSend(JSON.stringify({
        type: 'system', subtype: 'agent_switch', _conversationId: convoId,
        fromAgent: delegateEntry.agentId, toAgent: parentAgentId, returning: true,
        ...(failed ? { failed } : {}),
        ...switchSilence(parentWillSpeak)
      }));

      // THE THIRD RESUME PATH, and the one that goes deepest. A mid-level
      // parent (a specialist that has its own direct reports) is resumed here
      // when its sub-delegate hands back. It was given the sub-delegate's own
      // output and nothing else: the same blindness the orchestrator and the
      // delegate paths just had, one level further down. Observed shape:
      // Roo delegates to Ren, Ren delegates to Sage, Sage returns, and Ren
      // comes back with no idea what happened in the conversation while she
      // was waiting.
      //
      // The returning delegate is excluded because delegateOutputBlock below
      // already carries its message; without that it arrives twice.
      const parentMissed = parentSessionId
        ? deltaSince(loadTranscript(convoId) || [], parentAgentId, undefined, [delegateEntry.agentId], agentDisplayNames())
        : { text: null, truncated: 0, clipped: 0 };
      const parentCatchUp = catchUpPrefix(parentMissed);

      console.log(`[AgentIntercept] convo=${convoId} delegate done, restarting parent ${parentAgentId} (session=${parentSessionId}) marker=${returnMarkerSeen || 'none'}`);
      // The delta is reported at each send site below, never here. Computed
      // beside the spawn, this line claimed a delta had gone in the two cases
      // where the prompt carrying it is never written: a buffered user message
      // that supersedes it, and the auto-resume circuit breaker. The
      // orchestrator's log was moved for exactly this reason earlier in this
      // same change, and the sibling path was left behind.
      const noteParentSend = () => console.log(
        `[AgentIntercept] convo=${convoId} parent ${parentAgentId} prompt sent`
        + deltaNote(parentMissed, Boolean(parentSessionId)));

      const parentAgentList = discoverAgents();
      const parentAgentData = parentAgentList.find(a => a.id === parentAgentId || a.name === parentAgentId);
      const parentSystemPrompt = parentAgentData ? buildSystemPrompt(parentAgentData) : '';

      const resumeDisallowed = helpers.conversationDisallowedTools(getDisallowedTools());
      const resumePermMode = getPermissionMode();
      const resumeArgs = [...getBareArgs(), ...modelArgs(parentAgentData), '--output-format', 'stream-json', '--input-format', 'stream-json',
        '--verbose', '--include-partial-messages', '--permission-mode', resumePermMode,
        '--allowed-tools', getAllowedToolsInteractive(),
        ...(resumeDisallowed ? ['--disallowed-tools', resumeDisallowed] : [])];
      if (parentSystemPrompt) resumeArgs.push('--append-system-prompt', parentSystemPrompt);
      if (parentAgentData?.name) resumeArgs.push('--agent', parentAgentData.name);
      if (parentSessionId) resumeArgs.push('--resume', parentSessionId);

      const resumeProcessId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const resumeProc = spawnClaude(resumeArgs, {
        cwd: config.getWorkspace(),
        env: getSpawnEnv(convoId, parentAgentId),
        stdio: ['pipe', 'pipe', 'pipe']
      }, (err) => handleChatSpawnError(err, convoId));

      const resumeEntry = {
        process: resumeProc, buffer: '', processId: resumeProcessId,
        agentId: parentAgentId, responseText: '', exited: false, resultSent: false,
        pendingAgentTools: null,
        toolCalls: [], turnStartTime: Date.now(),
        handbackAt: Date.now() // stale end_delegation guard
      };
      // A restored parent can hand back onward via its scope-return close
      // path, so it carries a record. scopeReturnSource tags the returning
      // specialist so handleDelegation's guard blocks immediate re-delegation
      // to the same agent; only set for out-of-scope returns, because
      // pipeline-complete should allow re-delegation.
      attachDelegationRecord(resumeEntry, createDelegationRecord({
        scopeReturnSource: isOutOfScope ? delegateEntry.agentId : null
      }));
      processes.set(convoId, resumeEntry);

      // Auto-prompt only on out-of-scope: parent is resumed with a routing request so
      // it can delegate the pending user message to a different specialist. For
      // pipeline-complete and no-marker exits, the parent restarts silently and waits
      // for the user's next message. In the single-level case (delegate was direct
      // from the orchestrator, so the parent IS the orchestrator), this is all that's
      // needed. In deeper chains the parent is the lead that delegated, and a
      // pipeline-complete handback parks it for the user's next message.
      // Inject specialist output into the handback prompt so the parent has
      // visibility into what was delivered. The parent's --resume session only
      // contains its own pre-delegation state; the specialist's work is invisible
      // without this injection.
      const delegateOutput = handbackOutput;
      const delegateOutputBlock = delegateOutput
        ? `\n\n--- ${delegateEntry.agentId} ---\n${delegateOutput}\n---`
        : '';

      if (parentMustAct && bufferedFollowUpTakesOver(convoId, resumeEntry, isContinue ? 'CONTINUE prompt' : 'RETURN routing prompt')) {
        // parked by the gate; the replayed message drives the resumed parent
      } else if (parentMustAct) {
        const resumeCount = incrementAutoResume(convoId);
        if (resumeCount >= MAX_CONSECUTIVE_AGENT_RESUMES) {
          console.log(`[CircuitBreaker] convo=${convoId} ${resumeCount} consecutive agent resumes on parked-parent RETURN path, pausing`);
          recordEvent('circuit_breaker', { conv: convoId, d: { count: resumeCount } });
          resetAutoResume(convoId);
          resumeEntry.idle = true; resumeEntry.idleSince = Date.now();
          safeSend(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: `[Auto-paused: ${resumeCount} consecutive agent handoffs without user input. Last specialist: ${delegateEntry.agentId}. Please review the output above and send your next message to continue.]` }, _agent: delegateEntry.delegation.originalAgentId, _conversationId: convoId }));
        } else {
          safeSend(JSON.stringify({ type: 'system', subtype: 'process_started', _conversationId: convoId, _processId: resumeProcessId, _agent: parentAgentId, autoContinue: true }));

          const resumePrompt = isContinue
            ? buildScopeReturnPrompt({
              mode: 'continue', orchMissed: { text: null },
              specialistId: delegateEntry.agentId,
              outputBlock: delegateOutputBlock + deferredNote
            })
            : `[SYSTEM: ${delegateEntry.agentId} returned because the request was outside their scope. Here is what they said:${delegateOutputBlock}\n\nThe user's latest request was: "${delegateEntry.lastUserMessage || 'continue'}". Respond with full awareness of what ${delegateEntry.agentId} delivered. Do not re-delegate work already done. Route to the right specialist using the Agent tool.${deferredNote}]`;
          resumeProc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: turnContent(resumeEntry, convoId, parentCatchUp + resumePrompt) } }) + '\n');
          noteParentSend();
        }
      } else if (isPipelineComplete) {
        // Park silently but inject specialist output so the next user message
        // resumes with real context about what was delivered.
        safeSend(JSON.stringify({ type: 'system', subtype: 'process_started', _conversationId: convoId, _processId: resumeProcessId, _agent: parentAgentId, autoContinue: true, silent: true }));
        const completePrompt = `[SYSTEM: pipeline-complete] ${delegateEntry.agentId} has finished the delegated work. Here is their final message to the conversation:${delegateOutputBlock}${deferredNote}\n\nYour output for this turn MUST be exactly the literal string <silent> and nothing else. Do not narrate, summarise, or quote the specialist's output. Do not invoke any tools. Do not emit any other text. Just output <silent> and stop.`;
        resumeProc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: turnContent(resumeEntry, convoId, parentCatchUp + completePrompt) } }) + '\n');
        noteParentSend();
        resumeEntry.idle = true; resumeEntry.idleSince = Date.now();
        console.log(`[AgentIntercept] convo=${convoId} delegate emitted COMPLETE, parent ${parentAgentId} parked with specialist output`);
      } else {
        // Normal exit (no marker). Inject specialist output for context, then park.
        // A delegate that stopped before finishing is said to have stopped, with
        // what it wrote, so the parent never passes its partial work on as done.
        safeSend(JSON.stringify({ type: 'system', subtype: 'process_started', _conversationId: convoId, _processId: resumeProcessId, _agent: parentAgentId, autoContinue: true, silent: true }));
        const stayQuiet = "\n\nYour output for this turn MUST be exactly the literal string <silent> and nothing else. Do not narrate, summarise, or quote the specialist's output. Do not invoke any tools. Do not emit any other text. Just output <silent> and stop.";
        const normalPrompt = `[SYSTEM: pipeline-complete] ${delegateEntry.agentId} completed their work. Here is their final message to the conversation:${delegateOutputBlock}${deferredNote}${stayQuiet}`;
        const exitPrompt = failed
          ? `[SYSTEM: delegate-failed] ${delegateEntry.agentId} stopped before finishing (${failed.reason}). Here is what they wrote before stopping:${delegateOutputBlock}${deferredNote}\n\nDo not describe ${delegateEntry.agentId}'s part as done.${stayQuiet}`
          : normalPrompt;
        resumeProc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: turnContent(resumeEntry, convoId, parentCatchUp + exitPrompt) } }) + '\n');
        noteParentSend();
        resumeEntry.idle = true; resumeEntry.idleSince = Date.now();
        console.log(`[AgentIntercept] convo=${convoId} delegate completed normally, parent ${parentAgentId} parked with specialist output`);
      }

      wireProcessHandlers(resumeEntry, convoId, null, {
        enableInterception: true,
        onResult: (e) => {
          // Detect both handoff markers on a parked-and-resumed parent. scopeReturnMode
          // records which one fired so the close handler can route correctly: 'return'
          // means route the pending request to a different specialist, 'complete' means
          // the delegated pipeline is finished and the orchestrator should resume silently.
          noteHandoffMarker(e, e.responseText, (mode) => {
            console.log(`[ScopeReturn] convo=${convoId} agent=${e.agentId} ${mode} marker on resumed parent`);
            // Follow-up in-window cancels the auto-return; post-kill messages buffer.
            scheduleScopeReturnKill(e, convoId);
          });
          // Filter silent-park responses: strip sentinel and suppress near-empty/no-op output
          if (e.responseText && !isSilentParkResponse(e.responseText)) {
            const toolSummary = buildToolSummary(e.toolCalls);
            const textWithTools = toolSummary ? toolSummary + '\n' + e.responseText : e.responseText;
            appendTranscript(convoId, 'agent', e.agentId, textWithTools, undefined, e);
            if (e.deliveredTurns) e.deliveredTurns.push(e.responseText);
          }
          // Mirror the delegate (~2673) and direct-start (~3134) paths:
          // preserve the final text so a later handleScopeReturn injects the real
          // specialist output into the orchestrator prompt, not an empty block.
          e.finalResponseText = e.responseText;
          e.responseText = '';
          e.idle = true; e.idleSince = Date.now();
        }
      });
      resumeProc.on('close', (rCode) => {
        if (resumeEntry.spawnFailed) return; // error handler already surfaced
        resumeEntry.exited = true;
        const cur = processes.get(convoId);

        // If the resumed parent itself emitted a handoff marker, route through
        // handleScopeReturn. The mode selects the downstream prompt: 'return' produces
        // a routing-request prompt to the orchestrator, 'complete' produces the
        // silent-exit prompt that prevents re-delegation and narration.
        if (resumeEntry.scopeReturn && cur === resumeEntry) {
          console.log(`[ScopeReturn] convo=${convoId} resumed parent ${resumeEntry.agentId} exited with ${resumeEntry.scopeReturnMode} marker, spawning orchestrator (mode=${resumeEntry.scopeReturnMode})`);
          handleScopeReturn(resumeEntry, convoId, resumeEntry.scopeReturnMode);
          return;
        }

        if (cur === resumeEntry) {
          processes.delete(convoId);
          endConvoTransition(convoId, resumeEntry); // replay buffered messages into a fresh spawn
        }
        safeSend(JSON.stringify({ type: 'system', subtype: 'done', code: rCode, _agent: resumeEntry.agentId, _conversationId: convoId, _processId: resumeProcessId }));
      });

    } else if (orig && !orig.exited) {
      // The other way control returns to a parent: its process is still alive
      // and is simply restored. Recorded as where control went, for the same
      // nesting reason as the branches above.
      recordControlReturnedTo(convoId, delegateEntry.delegation.originalAgentId);
      restoredTo = delegateEntry.delegation.originalAgentId;
      orig.idle = true; orig.idleSince = Date.now();
      orig.delegation = null;
      orig.handbackAt = Date.now(); // stale end_delegation guard
      processes.set(convoId, orig);
      console.log(`[Delegate] convo=${convoId} delegate exited, restored ${delegateEntry.delegation.originalAgentId}`);
      // Hoisted from below so the send and the decision to wake read the same
      // expression rather than two that have to agree. Conservative by
      // design: a buffered message can still drive the parent from inside
      // bufferedFollowUpTakesOver, which cannot be asked without acting, so
      // an arrival is DRAWN whenever there is any reason to think the parent
      // will speak. Over-drawing shows a divider nobody needed;
      // under-drawing hides a real arrival, which is the worse of the two.
      const parentShouldAct = returnMarkerSeen === 'continue';
      // WHAT DECIDES A TURN, ASKED ONCE AND IN THE RIGHT ORDER.
      //
      // Three things bear on whether this parent produces a visible turn:
      // whether the marker and any follow-up say it should act, whether a
      // buffered message is waiting to drive it instead, and whether it can be
      // written to at all.
      //
      // bufferedFollowUpTakesOver is consulted here rather than inside the
      // guard below so its answer is available to BOTH decisions. It is safe
      // to move: it checks for a buffered chat, marks the entry idle and logs.
      // The replay itself happens later in endConvoTransition, so nothing
      // client-visible is reordered. What it must not be is skipped: gating it
      // on reachability left the entry unparked for a message that was about
      // to be replayed into it.
      //
      // A buffered takeover still produces a turn, so it DRAWS. That is why
      // the draw reads `bufferedTookOver || parentReachable` rather than
      // reachability alone: a stricter draw would suppress an arrival that a
      // replayed message then justifies.
      //
      // A delegate that stopped before finishing never wakes the parent: the
      // line below says it stopped, and a prompt saying the specialist just
      // returned would have the parent carry on as if the work were done.
      const parentShouldWake = !failed && !delegateEntry.isPlatformDelegate
        && (delegateEntry.receivedFollowUp || parentShouldAct);
      const parentReachable = Boolean(orig.process && orig.process.stdin && orig.process.stdin.writable);
      const bufferedTookOver = parentShouldWake
        && bufferedFollowUpTakesOver(convoId, orig, 'specialist-return auto-continue');
      const restoredWillSpeak = parentShouldWake && (bufferedTookOver || parentReachable);
      safeSend(JSON.stringify({
        type: 'system', subtype: 'agent_switch', _conversationId: convoId,
        fromAgent: delegateEntry.agentId, toAgent: delegateEntry.delegation.originalAgentId, returning: true,
        ...(failed ? { failed } : {}),
        ...switchSilence(restoredWillSpeak)
      }));

      // bufferedFollowUp gate: a message buffered during the window replays
      // to the restored parent directly, superseding the auto-continue.
      // THE FIFTH RESTORATION BRANCH, and the last one that ignored the
      // marker entirely. Reached when the delegation was started without
      // interception (the WS delegate route), which leaves the parent parked
      // alive. Its only reason to wake the parent was whether the user had
      // happened to send a message during the delegation, so a specialist
      // declaring that work remains was parked in silence exactly as if no
      // marker existed: the reported defect, by a different mechanism.
      //
      // Only CONTINUE is added here. What RETURN and COMPLETE do on this path
      // is existing behaviour and is left alone.
      //
      // `parentShouldAct` and `restoredWillSpeak` are declared above the
      // agent_switch, not here, so the decision to DRAW an arrival and the
      // decision to WAKE the parent read ONE expression rather than two that
      // have to be kept in agreement. The reachability check moved into it for
      // that reason: left out here it was a second condition on waking that the
      // drawing did not share.
      //
      // bufferedFollowUpTakesOver stays outside it, and cannot be folded in: it
      // acts as it answers, so asking it twice would replay a message twice.
      // Leaving it out only ever draws an arrival that a replayed message then
      // justifies, which is visible activity either way.
      if (parentShouldWake && !bufferedTookOver && parentReachable) {
        const resumeCount = incrementAutoResume(convoId);
        if (resumeCount >= MAX_CONSECUTIVE_AGENT_RESUMES) {
          console.log(`[CircuitBreaker] convo=${convoId} ${resumeCount} consecutive agent resumes on delegate return path, pausing`);
          recordEvent('circuit_breaker', { conv: convoId, d: { count: resumeCount } });
          resetAutoResume(convoId);
          orig.idle = true; orig.idleSince = Date.now();
          safeSend(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: `[Auto-paused: ${resumeCount} consecutive agent handoffs without user input. Last specialist: ${delegateEntry.agentId}. Please review the output above and send your next message to continue.]` }, _agent: orig.agentId, _conversationId: convoId }));
        } else {
          const pendingRequest = delegateEntry.lastUserMessage || '';
          setTimeout(() => {
            if (!orig.exited) {
              console.log(`[Delegate] convo=${convoId} auto-continuing orchestrator after specialist return (resume ${resumeCount}/${MAX_CONSECUTIVE_AGENT_RESUMES})`);
              orig.responseText = '';
              orig.idle = false; orig.idleSince = null;
              safeSend(JSON.stringify({ type: 'system', subtype: 'process_started', _conversationId: convoId, _processId: orig.processId, _agent: orig.agentId, autoContinue: true }));
              const prompt = parentShouldAct
                ? buildScopeReturnPrompt({
                  mode: 'continue', orchMissed: { text: null },
                  specialistId: delegateEntry.agentId,
                  outputBlock: handbackBlock + deferredNote
                })
                : pendingRequest
                  ? `[SYSTEM: The specialist just returned because the user asked for something outside their scope. The user's pending request is: "${pendingRequest}"\n\nRoute this request now. Delegate to the right specialist if one fits, or handle it yourself. Do not summarise what the previous specialist did. Do not ask the user to repeat themselves. Respond to their request.${deferredNote}]`
                  : `[SYSTEM: The specialist just returned. The user indicated they were done with that specialist. Ask the user what they need next.${deferredNote}]`;
              try {
                orig.process.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: turnContent(orig, convoId, prompt) } }) + '\n');
                startClaudeTurnKeepalive(orig, convoId);
              } catch (err) {
                console.warn(`[Delegate] convo=${convoId} failed to write to orchestrator stdin: ${err.message}`);
              }
            }
          }, 300);
        }
      }
    } else {
      processes.delete(convoId);
      console.log(`[Delegate] convo=${convoId} delegate exited, original process gone`);
    }
    // ONE LINE SAYS IT STOPPED, stored and sent once, after the return switch
    // and before the closing `done`. It carries no process id: everything a
    // delegate prints is stamped with its own, so the page draws a line only
    // when it has none, and a line printed to look like this one draws nothing.
    if (failed) {
      const text = stoppedLineText({
        delegateName: spokenName(delegateEntry.agentId),
        parentName: restoredTo ? spokenName(restoredTo) : null,
        reason: failed.reason,
        detail: heldCard ? heldCard.detail : undefined,
      });
      // A transcript that cannot be written still lets the line and the close
      // reach the window. The log names the conversation and the error only.
      try {
        appendTranscript(convoId, 'system', null, text, 'delegation');
      } catch (err) {
        console.warn(`[Delegate] convo=${convoId} could not store the stopped line: ${err.message}`);
      }
      safeSend(JSON.stringify({ type: 'system', subtype: 'delegate_stopped', _conversationId: convoId, content: text }));
    }
    safeSend(JSON.stringify({ type: 'system', subtype: 'done', code, _agent: delegateEntry.agentId, _conversationId: convoId, _processId: delegateProcessId }));
  };
  if (delegateProc) delegateProc.on('close', handleDelegateClose);
}

// HEARTBEAT FOR A CLAUDE CODE TURN. A turn can go quiet for minutes (a
// compaction, a long tool run, a slow first reply) while the process is still
// working, and the chat screen ends any turn it has heard nothing from for 90
// seconds. A keepalive every 25 seconds tells it the turn is alive. It carries
// only the ids the screen gates on, never any of the turn's text.
//
// One heartbeat per process. Starting while one already beats for the same
// process does nothing (the interval is not reset); starting for a replaced
// process clears the old timer first. It sends nothing while the entry is
// idle, so a process parked with no turn stays silent, and it stops at the
// result, at exit or close, on a failed start and on Stop. The timer is
// unref'd so it never holds the event loop open.
function claudeKeepaliveMs(raw) {
  const n = /^\d+$/.test(raw || '') ? Number(raw) : NaN;
  return n >= 50 && n <= 59999 ? n : 25000;
}
const CLAUDE_KEEPALIVE_MS = claudeKeepaliveMs(process.env.RUNDOCK_CLAUDE_KEEPALIVE_MS);

function startClaudeTurnKeepalive(entry, convoId) {
  const proc = entry.process;
  if (entry._claudeKeepalive) {
    if (entry._claudeKeepalive.proc === proc) return;
    stopClaudeTurnKeepalive(entry);
  }
  const timer = setInterval(() => {
    if (entry.exited || entry.cancelled || entry.spawnFailed || entry.process !== proc) {
      clearInterval(timer);
      if (entry._claudeKeepalive && entry._claudeKeepalive.timer === timer) delete entry._claudeKeepalive;
      return;
    }
    if (entry.idle) return;
    safeSend(JSON.stringify({
      type: 'system', subtype: 'keepalive',
      _agent: entry.agentId, _conversationId: convoId, _processId: entry.processId,
    }));
  }, CLAUDE_KEEPALIVE_MS);
  if (timer.unref) timer.unref();
  entry._claudeKeepalive = { timer, proc };
}

function stopClaudeTurnKeepalive(entry) {
  if (!entry._claudeKeepalive) return;
  clearInterval(entry._claudeKeepalive.timer);
  delete entry._claudeKeepalive;
}

// End delegation: kill the delegate, restore the original. The shim body
// moved here from server.js; the root keeps a one-line dispatch shim.
function handleEndDelegation(msg, processes) {
  // HELPERS: a return the page asks for while helpers run waits for the request to end.
  if (helpers.holdWhileHelping(msg.conversationId, () => handleEndDelegation(msg, processes))) return;
  const convoId = msg.conversationId;
  const current = processes.get(convoId);
  if (current && current.delegation && !current.exited) {
    console.log(`[Delegate] convo=${convoId} ending delegation, killing delegate`);
    // This kill is immediate and uncancellable, so open the killing
    // window first: a follow-up landing in the kill-to-close gap is
    // buffered (see convoTransitions) instead of clearing the committed
    // handback and vanishing into the dying delegate's stdin.
    beginConvoTransition(convoId, 'killing', current);
    stopEntryProcess(current);
    // The close path (process close for Claude, turn done for Codex)
    // will restore the original process
  } else if (current && !current.delegation && !current.exited && !current.scopeReturn) {
    // Specialist started directly (no delegation) emitted RETURN
    // Server-side onResult should have caught this, but handle as fallback.
    // Stale-message guard, two signals:
    // 1. An entry restored/respawned by a delegate close handler within
    //    the last 15s (handbackAt): a fast-exiting delegate (e.g. Codex)
    //    can be handed back server-side before the client's marker scan
    //    round-trips, so the late end_delegation refers to a handback
    //    that already happened, for ANY parent type. Killing the
    //    restored parent would drop its session.
    // 2. An orchestrator or platform agent never emits RETURN, so the
    //    fallback can never be legitimate for one.
    const recentlyHandedBack = current.handbackAt && (Date.now() - current.handbackAt) < 15000;
    const agentList = discoverAgents();
    const currentAgent = agentList.find(a => a.id === current.agentId || a.name === current.agentId);
    if (recentlyHandedBack || (currentAgent && (currentAgent.type === 'orchestrator' || currentAgent.type === 'platform'))) {
      console.log(`[ScopeReturn] convo=${convoId} ignoring stale end_delegation for ${current.agentId} (${recentlyHandedBack ? 'recent handback' : currentAgent.type})`);
    } else {
      console.log(`[ScopeReturn] convo=${convoId} end_delegation fallback for non-delegated specialist`);
      current.scopeReturn = true;
      // Immediate uncancellable kill: open the killing window so a
      // follow-up in the kill-to-close gap buffers instead of clearing
      // scopeReturn and dying with the process (see convoTransitions).
      beginConvoTransition(convoId, 'killing', current);
      stopEntryProcess(current);
      // The close handler will call handleScopeReturn
    }
  }
}

/**
 * The line the person is shown when an agent is handed a shortened copy of
 * the conversation, or null when its catch-up was handed over whole. The agent
 * is named by its display name only, never its id.
 * @param {string} agentId
 * @param {{text: string|null, truncated: number, clipped: number}|null} missed
 * @returns {string|null}
 */
function shortenedCopyFor(agentId, missed) {
  return isCutCatchUp(missed) ? shortenedCopyNotice(spokenName(agentId)) : null;
}

/**
 * Says it, once, in the conversation the agent arrived in. A plain notice, so
 * it is shown and never saved, and nothing from the conversation is in it.
 * @param {string} convoId
 * @param {string} processId
 * @param {string|null} content the notice's text, or null when there is none
 */
function sendShortenedCopyNotice(convoId, processId, content) {
  if (!content) return;
  safeSend(JSON.stringify({ type: 'system', subtype: 'notice', content, _conversationId: convoId, _processId: processId }));
}

// What a Claude Code process is sent for a turn the server writes itself: the
// text with every attached-file line checked against the conversation's
// record, and with `entryId` the images and PDFs of that record entry as
// blocks after it, counted against what the process's session was sent. The
// turn is kept on the entry until recordWritten records it.
function turnContent(entry, convoId, text, entryId) {
  const turn = buildTurn({ workspace: config.getWorkspace(), conversationId: convoId, runtime: entry && entry.runtime, text, entryId, ...claudeSession(entry) });
  if (entry) entry.turnToRecord = turn;
  return turn.content;
}

// Once the turn turnContent built for `entry` is written, what it carried
// natively is recorded for the entry's session.
function recordWritten(entry, convoId) {
  const turn = entry.turnToRecord;
  entry.turnToRecord = undefined;
  claudeSent(config.getWorkspace(), convoId, entry, turn);
}

// A line a helper wrote, inside the lead's stream, while helpers are on. Its
// Agent calls and its message end are the helper's own, never the lead's.
function fromHelper(parsed) {
  return helpers.HELPERS_ENABLED && typeof parsed.parent_tool_use_id === 'string' && parsed.parent_tool_use_id !== '';
}

// A helper's end woke the lead after a result: its turn starts now, with only
// its own steps. A message the person sent in between already started it.
// The page is told once, so it shows the lead working again: at the held result
// when no helper ran, or else before the turn's first line. A turn the person's
// message started tells it nothing there, unless a turn the lead owes comes
// before it.
function wakeBegins(entry, convoId) {
  const { calls, told } = entry.helpersWake;
  const own = entry.toolCalls === calls;
  if (own) {
    entry.toolCalls = [];
    entry.turnStartTime = Date.now();
  }
  if (!told && (own || helpers.owesTurn(convoId))) tellWake(entry, convoId);
  entry.helpersWake = null;
}
function tellWake(entry, convoId) {
  safeSend(JSON.stringify({ type: 'system', subtype: 'helpers_wake', _processId: entry.processId, _conversationId: convoId, _agent: entry.agentId }));
}

// Ends a request whose last held result has nothing more to wait for, as the
// result it waited for would have.
function endRequest(entry, convoId) {
  entry.helpersWake = null;
  entry.resultSent = true;
  stopClaudeTurnKeepalive(entry);
  safeSend(JSON.stringify({ type: 'system', subtype: 'done', code: 0, _agent: entry.agentId, _conversationId: convoId, _processId: entry.processId }));
  entry.idle = true;
  entry.idleSince = Date.now();
  helpers.requestEnded(convoId);
}

// recordControlReturnedTo is exported for its own tests: it is the one writer
// of the signal the conversation loader reads, and a signal nothing writes is a
// dead condition that silently disables the reset it guards. The raw boolean
// setter stays internal, because callers should say WHERE control went and let
// one place decide what that means.
module.exports = {
  // Exported so a test can drive the real mapping rather than hand-build one:
  // the fallback chain and the failure path are the parts that decide what a
  // returning agent is called.
  createDelegationEngine, DEP_NAMES, recordControlReturnedTo };
