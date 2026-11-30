'use strict';
// SHARED stream-json envelope fixtures.
//
// These builders produce the exact wire shapes Claude Code emits with
// `--output-format stream-json --verbose --include-partial-messages`, as
// consumed by server.js. They are used by BOTH:
//   - the unit tests that exercise wireProcessHandlers and the close-handler
//     buffer flushes (the duplicated stream-json parse sites), and
//   - the stub `claude` binary (test/helpers/stub-claude/claude) that drives
//     the full delegation lifecycle in integration tests.
// Keeping one source of truth means a later refactor that deduplicates the
// parse sites can be validated against a single fixture set.

// `version` is the Claude Code the line names itself as; none by default.
function init(sessionId, version) {
  return { type: 'system', subtype: 'init', session_id: sessionId, ...(version === undefined ? {} : { claude_code_version: version }) };
}

function contentBlockStartText(index = 0) {
  return { type: 'stream_event', event: { type: 'content_block_start', index, content_block: { type: 'text', text: '' } } };
}

function textDelta(text, index = 0) {
  return { type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type: 'text_delta', text } } };
}

function contentBlockStop(index = 0) {
  return { type: 'stream_event', event: { type: 'content_block_stop', index } };
}

// Tool use block (Agent, Read, Bash, ...) streamed as start -> input_json_delta -> stop.
// `id` is the block's tool_use id; by default it is made from the index.
function toolUseStart(name, index = 1, id = `toolu_${index}`) {
  return { type: 'stream_event', event: { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name } } };
}

function inputJsonDelta(partialJson, index = 1) {
  return { type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: partialJson } } };
}

// End-of-message events. The REAL interactive stream closes every assistant
// message with message_delta (stop_reason) then message_stop, and does NOT
// reliably emit a consolidated `assistant` envelope before tool execution
// begins. The 0.11.6 interception regression shipped because these events
// were missing here: the stub's stream shape diverged from production, so
// a decision point anchored on the assistant envelope passed every test and
// never fired in real use.
function messageDelta(stopReason = 'end_turn') {
  return { type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: {} } };
}
function messageStop() {
  return { type: 'stream_event', event: { type: 'message_stop' } };
}

// The start of a message, which Claude Code writes before a message's blocks.
function messageStart() {
  return { type: 'stream_event', event: { type: 'message_start', message: { role: 'assistant' } } };
}

// One block of a message as an `assistant` line of its own, which Claude Code
// writes just before that block's stop.
function assistantToolUse(name, input, id) {
  return { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } };
}

// Full tool_use flow with the input JSON split into two deltas.
function toolUseFlow(name, input, index = 1, id = undefined) {
  const json = JSON.stringify(input);
  const mid = Math.max(1, Math.floor(json.length / 2));
  return [
    toolUseStart(name, index, id),
    inputJsonDelta(json.slice(0, mid), index),
    inputJsonDelta(json.slice(mid), index),
    contentBlockStop(index),
  ];
}

function assistantMessage(text, extraBlocks = []) {
  return {
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text }, ...extraBlocks] },
  };
}

function result({ text = '', isError = false, sessionId = null, extra = {} } = {}) {
  return {
    type: 'result',
    subtype: isError ? 'error_during_execution' : 'success',
    is_error: isError,
    result: text,
    ...(sessionId ? { session_id: sessionId } : {}),
    duration_ms: 10,
    ...extra,
  };
}

// A complete plain text turn: streamed deltas + assistant message + result.
function textTurn(text, { sessionId = null, deltaChunks = 2 } = {}) {
  const events = [contentBlockStartText()];
  const size = Math.ceil(text.length / deltaChunks) || 1;
  for (let i = 0; i < text.length; i += size) events.push(textDelta(text.slice(i, i + size)));
  events.push(contentBlockStop());
  events.push(assistantMessage(text));
  events.push(result({ text, sessionId }));
  return events;
}

// Claude Code's own refusal of a command outside the sandbox that no
// PermissionRequest hook allowed, in headless mode: this line, then the call's
// error result. Nothing ran. The line carries the session's id and an id of
// its own, as the CLI's does (test/fixtures/claude-cli-sandbox-override.json).
function sandboxOverrideDenied(toolName, index = 1, sessionId = 'stub-session') {
  return {
    type: 'system', subtype: 'permission_denied', tool_name: toolName, tool_use_id: `toolu_${index}`,
    decision_reason_type: 'sandboxOverride', decision_reason: 'dangerouslyDisableSandbox', message: 'Run outside of the sandbox',
    session_id: sessionId, uuid: require('crypto').randomUUID(),
  };
}

// A tool's result, as the user message that carries it.
function toolResult(index, content, isError = false) {
  return { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${index}`, content, is_error: isError }] } };
}

function toLines(events) {
  return events.map(e => JSON.stringify(e)).join('\n') + '\n';
}

// Canonical marker strings, so tests and stub scenarios never typo them. The
// save markers carry their body on its own lines, as the marker scan reads
// them (public/markers.js): without the line break after the opening marker
// the scan sees no save at all, and a test built on one proves nothing.
const MARKERS = {
  RETURN: '<!-- RUNDOCK:RETURN -->',
  COMPLETE: '<!-- RUNDOCK:COMPLETE -->',
  saveAgent: (name, payload) => `<!-- RUNDOCK:SAVE_AGENT name=${name} -->\n${payload}\n<!-- /RUNDOCK:SAVE_AGENT -->`,
  saveSkill: (name, payload) => `<!-- RUNDOCK:SAVE_SKILL name=${name} -->\n${payload}\n<!-- /RUNDOCK:SAVE_SKILL -->`,
};

// Lines about the helpers a lead started with Agent. Claude Code marks every
// line a helper writes with the tool_use id of the call that started it, and
// reports each helper's life as `task_*` system lines carrying that same id.
// A lead's own lines carry no parent id (null or absent).

// Any envelope as a helper's: the same line, marked with its parent call.
function helperLine(envelope, parentToolUseId) {
  return { ...envelope, parent_tool_use_id: parentToolUseId };
}

// The lead's own user line answering one of its calls, as Claude Code writes
// it: a tool_result for the call's id, its content a string or text blocks.
// For an Agent call that waited for its helper, the content is what the
// helper reported. `isError` marks the result of a call that failed. A lead's
// line carries no parent id.
function leadToolResult(toolUseId, content, isError = false) {
  return { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, ...(isError ? { is_error: true } : {}) }] }, parent_tool_use_id: null };
}

// The lead's own user line with plain words, which Claude Code writes when the
// lead's turn is interrupted.
function leadUserText(text) {
  return { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null };
}

// A helper's own assistant line with one tool call, as Claude Code writes a
// subagent's: the message's tool_use block, marked with the call that
// started the helper.
function helperToolUse(parentToolUseId, name, input = {}, id = `toolu_helper_${name}`) {
  return helperLine({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } }, parentToolUseId);
}

// A Claude Code that names a helper's run and says whether it is in the
// background gives both, `runId` and `background`; an older one neither.
function taskStarted({ taskId, toolUseId, description = '', subagentType, runId, background } = {}) {
  return {
    type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: toolUseId,
    description, task_type: 'local_agent',
    ...(subagentType ? { subagent_type: subagentType } : {}),
    ...(runId ? { run_id: runId } : {}),
    ...(background === undefined ? {} : { is_backgrounded: background, spawn_depth: 1 }),
  };
}

function taskProgress({ taskId, toolUseId, description = '', lastToolName, usage } = {}) {
  return {
    type: 'system', subtype: 'task_progress', task_id: taskId, tool_use_id: toolUseId,
    description, usage: usage || { total_tokens: 0, tool_uses: 0, duration_ms: 0 },
    ...(lastToolName ? { last_tool_name: lastToolName } : {}),
  };
}

// status: completed, killed or failed.
function taskUpdated(taskId, status) {
  return { type: 'system', subtype: 'task_updated', task_id: taskId, status };
}

// The same line as a Claude Code that names a run writes it: what changed is
// its patch ({ status }, or { is_backgrounded: true } for a call moved to the
// background).
function taskPatched(taskId, patch) {
  return { type: 'system', subtype: 'task_updated', task_id: taskId, patch };
}

// What the result of a turn that answers a queued report carries besides: the
// run the report came from. Reports answered together give one result each,
// and all but the last have no turns and no words.
function wakeFields(runId, numTurns = 1) {
  return { num_turns: numTurns, origin: { kind: 'task-notification', producer: 'session-task', runId } };
}

// A Claude Code given an id with a message says what becomes of it, in lines of
// their own: queued as it is read, started as a turn begins for it or takes it
// in, and completed at that turn's result, which carries the fields below: the
// id of every message the turn answered, and the first of them by itself.
function commandLifecycle(uuid, state) {
  return { type: 'command_lifecycle', command_uuid: uuid, state };
}
function answeredFields(uuids) {
  return uuids.length ? { user_message_uuid: uuids[0], user_message_uuids: [...uuids] } : {};
}

// status: completed, failed or stopped (a stopped helper is a killed one).
// `usage` is what Claude Code counted for the helper: { total_tokens,
// tool_uses, duration_ms }, and `error` what it says went wrong, a string or
// an object with a message.
function taskNotification({ taskId, toolUseId, status = 'completed', summary = '', usage, error } = {}) {
  return {
    type: 'system', subtype: 'task_notification', task_id: taskId, tool_use_id: toolUseId,
    status, summary, ...(usage ? { usage } : {}), ...(error ? { error } : {}),
  };
}

// Claude Code's answer to a control_request on its stdin. answer: success or
// error. `said` is what a success tells besides, as an initialize's does.
function controlResponse(requestId, answer = 'success', said) {
  return {
    type: 'control_response',
    response: { subtype: answer, request_id: requestId, ...(answer === 'error' ? { error: 'stub error' } : {}), ...(said ? { response: said } : {}) },
  };
}

module.exports = {
  controlResponse,
  init, contentBlockStartText, textDelta, contentBlockStop,
  toolUseStart, inputJsonDelta, toolUseFlow, messageDelta, messageStop, messageStart, assistantToolUse,
  assistantMessage, result, textTurn, toLines, MARKERS, sandboxOverrideDenied, toolResult,
  helperLine, taskStarted, taskProgress, taskUpdated, taskNotification,
  helperToolUse, leadToolResult, leadUserText, taskPatched, wakeFields, commandLifecycle, answeredFields,
};
