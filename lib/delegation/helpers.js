'use strict';
// Helpers: the Agent calls a lead starts beside itself rather than handing over.
//
// A lead's Agent calls in one message are decided together. One teammate call
// is a handoff, as it has always been: the teammate takes over. Anything else
// is a batch of helpers, and each helper call is checked here before it
// starts. A call that may not start is named back to the lead with its own
// reason, so the lead can do that part itself or say why it wasn't done.

const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { getWorkspace } = require('../config.js');
const { discoverAgents } = require('../agents/discovery.js');
const { findDirectReportMatch, findOffRosterWorkspaceMatch } = require('../agents/prompt.js');
const { readConversations, writeConversations } = require('../store/persistence.js');
const { versionIn, compareVersions } = require('../runtime/claude-floor.js');
const transcripts = require('../store/transcripts.js');
const { helperStoppedLineText, leadEndedLineText, overlapLineText, stopReason } = require('./stopped-line.js');
const { helperLabel, numbered, youStopped } = require('../../public/room-words.js');

// Claude Code's own helper types, spelled exactly as Claude Code spells them.
// An untyped call is a general helper too.
const BUILTIN_TYPES = ['general-purpose', 'Explore', 'Plan', 'web-fetch'];
const TASK_MAX = 80;

const NOTICES = {
  fromHelper: "Helpers can't start helpers. Do this part yourself, and say in your report what you would have handed on.",
  fork: "Each helper starts from its brief, so a copy of this conversation can't be started. Write a brief for this part, or do it yourself.",
  statusline: "statusline-setup changes the person's Claude Code settings, so it can't run here. Do this part yourself.",
  unmatched: "This call couldn't be matched to the lead's message, so it didn't start. Do this part yourself.",
  denied: 'The person chose not to start these teammates. Ask them how they want to go on.',
  cap: 'At most five helpers run at once. Wait for these to report back, then start the rest.',
  stoppedWaiting: "The person stopped this helper before it started. Don't start it again; say plainly that its part wasn't done.",
};
const stoppedNotice = (n) => `The person stopped ${n}. Don't restart ${n}; say plainly that ${n}'s part wasn't done.`;

const nameOf = (agent) => agent.displayName || agent.name;
const refused = (notice) => ({ kind: 'refused', notice });

// The short task a helper is shown with: the call's description on one line,
// cut at a word to at most TASK_MAX characters including the closing mark.
// An empty description gives the brief's first non-empty line instead.
function helperTask(description, prompt) {
  const squash = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  let text = squash(description);
  if (!text) text = squash(String(prompt == null ? '' : prompt).split(/\r?\n/).find((line) => line.trim()) || '');
  if (text.length <= TASK_MAX) return text;
  const cut = text.lastIndexOf(' ', TASK_MAX - 1);
  return `${text.slice(0, cut > 0 ? cut : TASK_MAX - 1)}…`;
}

// Who leads an agent outside the caller's team: its own leader, or else the
// workspace's orchestrator, which leads every agent that names no leader.
function leaderOf(agent, agents) {
  const named = agent.reportsTo && agents.find((a) => a.id === agent.reportsTo || a.name === agent.reportsTo);
  if (named) return named;
  const orchestrator = agents.find((a) => a.status === 'onTeam' && a.type === 'orchestrator');
  return orchestrator && orchestrator.id !== agent.id ? orchestrator : null;
}

// One helper call, checked in a fixed order; the first check that applies
// gives the answer. `fromHelper` is a call a helper made, and `stopped` holds
// the ids of teammates the person stopped. Returns { kind: 'refused', notice },
// { kind: 'teammate', type, agent, name } or { kind: 'builtin', type }.
function classifyCall(leadId, input, { fromHelper = false, stopped = null } = {}) {
  const call = input || {};
  const type = call.subagent_type ? String(call.subagent_type) : null;
  const general = !type || type === 'general-purpose';
  const agents = discoverAgents();
  const lead = agents.find((a) => a.id === leadId) || { id: leadId, name: leadId };
  if (fromHelper) return refused(NOTICES.fromHelper);
  if (type === 'fork') return refused(NOTICES.fork);
  const wanted = type && type.toLowerCase();
  if (wanted && [lead.name, lead.id, lead.displayName].some((n) => n && String(n).toLowerCase() === wanted)) {
    const n = nameOf(lead);
    return refused(`${n} can't be ${n}'s own helper. Do this part yourself.`);
  }
  // A general call names a teammate only through its description; its brief
  // may mention anyone.
  const teammate = general
    ? findDirectReportMatch(leadId, { description: call.description || '' })
    : findDirectReportMatch(leadId, { subagent_type: type });
  if (teammate && stopped && stopped.has(teammate.id)) return refused(stoppedNotice(nameOf(teammate)));
  if (type === 'statusline-setup') return refused(NOTICES.statusline);
  if (teammate && (general || type !== teammate.name)) {
    const words = `To start ${nameOf(teammate)}, set the agent to ${teammate.name}.`;
    return refused(general ? `${words} A general helper can't work as ${nameOf(teammate)}.` : words);
  }
  const outside = type && findOffRosterWorkspaceMatch(leadId, { subagent_type: type });
  if (outside) {
    const n = nameOf(outside);
    const leader = leaderOf(outside, agents);
    if (!leader) return refused(`${n} isn't on your team, so you can't start ${n}. Do this part yourself.`);
    const l = nameOf(leader);
    return refused(`${n} works for ${l}, so only ${l} can start ${n}. Do this part yourself, or say that this part needs ${l}.`);
  }
  if (teammate && teammate.runtime === 'codex') {
    const n = nameOf(teammate);
    // Alone, a call naming it is still a handoff (placeCalls).
    return { ...refused(`${n} runs on another runtime, so ${n} can't work as a helper. Hand over to ${n} once your helpers finish, or do this part yourself.`), handoff: true };
  }
  if (teammate) return { kind: 'teammate', type, agent: teammate.id, name: nameOf(teammate) };
  if (!type || BUILTIN_TYPES.includes(type)) return { kind: 'builtin', type };
  return refused(`${type} isn't on this workspace's team. Do this part yourself.`);
}

// A lead's Agent calls in one message, decided together. `calls` are
// { id, input } in message order. Every call is checked first. One call that
// names one of the lead's own teammates exactly, by agent name, and is not
// sent to the background stays a handoff, so everything that path does is
// unchanged; that includes a teammate on another runtime. Anything else is a
// batch of helpers, each call with its own verdict, so a lone call that names
// a teammate any other way, or names the lead itself, a stopped teammate or
// an agent off the team, is refused through the hook with its reason.
function placeCalls(leadId, calls, { stopped = null, busy = false } = {}) {
  const placed = calls.map(({ id, input }) => ({ id, input, verdict: classifyCall(leadId, input, { stopped }) }));
  const lone = placed.length === 1 ? placed[0] : null;
  if (lone && !busy && (lone.input || {}).run_in_background !== true
    && (lone.verdict.kind === 'teammate' || lone.verdict.handoff === true)) return { kind: 'handoff' };
  return { kind: 'helpers', calls: placed };
}

// The card is raised through the server's own permission request, and a line
// for the person is stored through its own transcript writer, both wired in
// at boot (server.js, engine.js).
const deps = { requestServerPermission: null };
function wireHelpersDeps(next) {
  const prev = { ...deps };
  Object.assign(deps, next);
  return prev;
}

// Per conversation: the lead's latest message with Agent calls, the call ids
// of earlier ones, the requests already answered, hook requests that arrived
// before the message ended, the messages still being written, the calls cut
// off, the batches whose card is open, and the teammates the person stopped.
const conversations = new Map();
const stateOf = (convoId) => conversations.get(convoId);
function stateFor(convoId) {
  let state = conversations.get(convoId);
  if (!state) {
    state = { latest: null, earlier: new Set(), answered: new Set(), waiting: [], open: [], cutOff: new Set(), asking: new Set(), stopped: new Set() };
    conversations.set(convoId, state);
  }
  return state;
}

// Called by the engine when a lead's message with Agent calls ends. Returns
// the placement; the engine runs today's handoff only for kind 'handoff'.
function placeMessage(convoId, entry, calls) {
  const state = stateFor(convoId);
  // A lone call cut off is refused, never handed over.
  const cut = calls.some((c) => state.cutOff.has(requestKey(entry.agentId, c.id)));
  const placement = {
    ...placeCalls(entry.agentId, calls, { stopped: state.stopped, busy: cut || helpersBusy(convoId) }),
    lead: entry.agentId, ids: calls.map((c) => c.id), leadProcess: entry.process || null,
  };
  // A call refused while the message was still being written is on no card.
  for (const c of placement.calls || []) if (state.answered.has(requestKey(placement.lead, c.id))) c.verdict = refused(NOTICES.unmatched);
  if (state.latest) for (const id of state.latest.ids) state.earlier.add(id);
  state.latest = placement;
  state.waiting = state.waiting.filter((w) => {
    if (w.askedBy !== placement.lead || !placement.ids.includes(w.id)) return true;
    w.found(placement);
    return false;
  });
  return placement;
}

// A MESSAGE STILL BEING WRITTEN. Claude Code runs a call's hook as soon as
// that call's own block is written, and the message's later calls can take far
// longer to write than any match should. So once the engine has read the start
// of a call's block, a request for it waits for its message to end, for at
// most MESSAGE_WAIT_MS. A request for any other id waits MATCH_WAIT_MS for
// such a start. Both are timed from when the request came. Only the lead's own
// stream opens a message, so nothing a request says can make one wait longer.
const requestKey = (askedBy, id) => `${askedBy}\n${id}`;
function timeRequest(state, waiter) {
  clearTimeout(waiter.timer);
  const open = state.open.some((m) => m.lead === waiter.askedBy && m.ids.has(waiter.id));
  const wait = open ? module.exports.MESSAGE_WAIT_MS : module.exports.MATCH_WAIT_MS;
  waiter.timer = setTimeout(() => {
    state.waiting = state.waiting.filter((w) => w !== waiter);
    waiter.found(null);
  }, Math.max(0, waiter.came + wait - Date.now()));
  if (waiter.timer.unref) waiter.timer.unref();
}

// Called by the engine as it reads the start of an Agent block of a lead's.
function callBegun(convoId, entry, id) {
  const state = stateFor(convoId);
  const proc = entry.process || null;
  let message = state.open.find((m) => m.lead === entry.agentId && m.proc === proc);
  if (!message) state.open.push(message = { lead: entry.agentId, proc, ids: new Set() });
  message.ids.add(id);
  for (const w of state.waiting) if (w.askedBy === entry.agentId && w.id === id) timeRequest(state, w);
}

// Called by the engine when a lead's message with Agent blocks has ended and
// its calls, if any were whole, have been placed.
function messageEnded(convoId, entry) {
  messageOver(convoId, (m) => m.proc === (entry.process || null));
}

// The open messages `over` picks will be written no further. What each began
// and didn't place is refused: a request waiting for it now, and one that
// comes later as an earlier message's is.
function messageOver(convoId, over) {
  const state = conversations.get(convoId);
  if (!state) return;
  for (const message of state.open.filter(over)) {
    state.open = state.open.filter((m) => m !== message);
    const dropped = [...message.ids].filter((id) => !(state.latest && state.latest.ids.includes(id)));
    for (const id of dropped) state.earlier.add(id);
    refuseWaiting(state, message.lead, dropped);
  }
}
function refuseWaiting(state, lead, ids) {
  state.waiting = state.waiting.filter((w) => {
    if (w.askedBy !== lead || !ids.includes(w.id)) return true;
    w.found(null);
    return false;
  });
}

// A CALL CUT OFF. When the person stops the reply while the lead writes a
// message, Claude Code answers each call whose block has ended with an error
// and starts none of them. So a call the lead's own stream has answered with an
// error before it was let in is over: its request is refused, now or when it
// comes, it is on no card, and nothing starts it. Its message counts it, as it
// counts any refused call, and its other calls are decided without it. The
// error that brings back a refusal Rundock gave changes nothing.
function callCutOff(convoId, entry, id) {
  const state = conversations.get(convoId);
  const proc = entry && entry.process;
  if (!state || !proc) return;
  const message = state.open.find((m) => m.proc === proc && m.ids.has(id));
  const placement = [state.latest, ...state.asking].find((p) => p && p.leadProcess === proc && p.ids.includes(id));
  if (!message && !placement) return;
  const { lead } = message || placement;
  const key = requestKey(lead, id);
  const call = placement && (placement.calls || []).find((c) => c.id === id);
  const onCard = state.asking.has(placement) && call.verdict.kind !== 'refused';
  if (state.answered.has(key) && !onCard) return;
  state.answered.add(key);
  state.cutOff.add(key);
  refuseWaiting(state, lead, [id]);
  if (call) call.verdict = refused(NOTICES.unmatched);
  if (onCard) placement.askAgain();
}

// The leads the person has said yes to in this conversation, kept on its
// record so a reopened conversation does not ask again. Written only here.
function allowedLeads(convoId) {
  const record = readConversations().find((c) => c && c.id === convoId);
  return record && Array.isArray(record.helpersAllowed) ? record.helpersAllowed : [];
}
function allowLead(convoId, leadId) {
  const convos = readConversations();
  let record = convos.find((c) => c && c.id === convoId);
  if (!record) { record = { id: convoId }; convos.unshift(record); }
  const list = Array.isArray(record.helpersAllowed) ? record.helpersAllowed : [];
  if (list.includes(leadId)) return;
  record.helpersAllowed = [...list, leadId];
  writeConversations(convos);
}

// One card for a batch that starts teammates, from a lead the person has not
// said yes to yet. Every request of the batch waits on the same answer. When a
// call on an open card is cut off, the card is taken down and the calls left
// are decided again: on a new card while a teammate is among them.
function batchAnswer(convoId, placement) {
  if (placement.answer) return placement.answer;
  const { asking } = stateFor(convoId);
  asking.delete(placement);
  const teammates = placement.calls.filter((c) => c.verdict.kind === 'teammate');
  if (!teammates.length || allowedLeads(convoId).includes(placement.lead)) {
    placement.answer = Promise.resolve({ allow: true });
    return placement.answer;
  }
  placement.answer = new Promise((done) => {
    const resolve = (answer) => { asking.delete(placement); done(answer); };
    asking.add(placement);
    const takeDown = deps.requestServerPermission({
      convoId, agentId: placement.lead, toolName: 'Agent', toolInput: {},
      grading: {
        helpers: teammates.map((c) => ({ agent: c.verdict.agent, task: helperTask(c.input.description, c.input.prompt) })),
        // The helpers outside the team the batch would start beside them, so
        // the card can say how fast the plan's allowance would go.
        helper_others: placement.calls.filter((c) => c.verdict.kind === 'builtin').length,
      },
      onDecision: (allow, reason, extra) => {
        if (allow) {
          try { allowLead(convoId, placement.lead); } catch (e) { console.warn(`[Helpers] Could not keep the yes for ${placement.lead}: ${e.message}`); }
          resolve(extra && extra.card ? { allow: true, card: true } : { allow: true });
        } else if (reason === 'user') resolve({ allow: false, notice: NOTICES.denied });
        else resolve({ allow: false, reason: reason || 'denied' });
      },
    });
    placement.askAgain = () => {
      takeDown();
      placement.answer = null;
      done({ again: true });
    };
  });
  return placement.answer;
}
// A request's answer from its batch. A card raised again may be answered once
// the hook's own limit is past, when there is nothing left to let in.
async function decided(convoId, placement, call, came, again = false) {
  const answer = await batchAnswer(convoId, placement);
  if (call.verdict.kind === 'refused') return { allow: false, notice: call.verdict.notice };
  if (answer.again) return decided(convoId, placement, call, came, true);
  if (!answer.allow) return answer;
  if (again && Date.now() - came >= module.exports.HOOK_LIMIT_MS) return { allow: false, notice: NOTICES.unmatched };
  return admit(convoId, placement, call.id, answer, came);
}

// A handoff's own call never starts: the lead is ended and the teammate takes
// over, so its request is answered once the lead's process has gone.
function whenEnded(proc) {
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) { resolve(); return; }
    proc.once('exit', () => resolve());
    proc.once('close', () => resolve());
  });
}

// A hook request for an Agent call: matched by its tool_use_id to the lead's
// current or just-ended message in this conversation, then answered by that
// message's placement. `askedBy` is the agent the hook's token was issued to.
// A request refused because nothing matched is answered like any other, so the
// same call asked again by the same agent never starts.
async function answerAgentRequest({ convoId, askedBy, data }) {
  const came = Date.now();
  if (typeof data.agent_id === 'string') return { allow: false, notice: NOTICES.fromHelper };
  const unmatched = { allow: false, notice: NOTICES.unmatched };
  const id = typeof data.tool_use_id === 'string' && data.tool_use_id ? data.tool_use_id : null;
  if (!id || !convoId || !askedBy) return unmatched;
  const state = stateFor(convoId);
  const key = requestKey(askedBy, id);
  if (state.answered.has(key) || state.earlier.has(id)) return unmatched;
  const latest = state.latest;
  const placement = latest && latest.lead === askedBy && latest.ids.includes(id)
    ? latest
    : await new Promise((resolve) => {
      const waiter = { id, askedBy, came, found: (p) => { clearTimeout(waiter.timer); resolve(p); } };
      state.waiting.push(waiter);
      timeRequest(state, waiter);
    });
  if (state.answered.has(key)) return unmatched;
  state.answered.add(key);
  if (!placement) return unmatched;
  if (placement.kind === 'handoff') return whenEnded(placement.leadProcess).then(() => ({ allow: false }));
  const call = placement.calls.find((c) => c.id === id);
  if (call.verdict.kind === 'refused') return { allow: false, notice: call.verdict.notice };
  return decided(convoId, placement, call, came);
}

// Called by the engine when a lead begins a new message, with or without
// Agent calls. Its message before is over: a request for one of that
// message's calls is refused as unmatched from now on, one waiting for that
// message to end included. A request whose block no message has begun keeps
// waiting: it may be the new message's.
function messageBegun(convoId, leadId) {
  messageOver(convoId, (m) => m.lead === leadId);
  const state = conversations.get(convoId);
  if (!state || !state.latest || state.latest.lead !== leadId) return;
  for (const id of state.latest.ids) state.earlier.add(id);
  state.latest = null;
}

// RUNNING HELPERS. Per conversation, one row for each helper its lead has
// started in the open request: { toolUseId, agent, kind, task, state, step }.
// The count is the rows whose state is 'running': calls answered allow, which
// count from their answer, and helpers Claude Code reports started, until a
// final state. The page is sent the rows on every change (helpers_changed),
// through the server's own sender, wired in at boot (server.js).
const FINAL = { completed: 'completed', killed: 'killed', failed: 'failed', stopped: 'killed' };
const TASK_LINES = ['task_started', 'task_progress', 'task_updated', 'task_notification'];
const runs = new Map();
function runFor(convoId) {
  let run = runs.get(convoId);
  if (!run) {
    run = { lead: null, proc: null, rows: new Map(), tasks: new Map(), held: [], capRefused: false, after: [], toolSeen: new Set(), ...owing() };
    runs.set(convoId, run);
  }
  return run;
}

function runningCount(convoId) {
  const run = runs.get(convoId);
  let n = 0;
  if (run) for (const row of run.rows.values()) if (row.state === 'running') n += 1;
  return n + codexRunning(convoId);
}

function helperRows(convoId) {
  const run = runs.get(convoId);
  const codex = codexRows.get(convoId);
  return [...(run ? run.rows.values() : []), ...(codex ? codex.values() : [])].map((row) => ({ ...row }));
}

// `begun` is a change the lead's own line brought, which opens its turn. `proc`
// is the process whose Stop the page is told of, when it isn't the run's own.
function changed(convoId, { proc, begun = false } = {}) {
  const run = runs.get(convoId);
  if (!run || !module.exports.HELPERS_ENABLED || typeof deps.safeSend !== 'function') return;
  run.told = spares(convoId, proc || run.proc);
  deps.safeSend(JSON.stringify({ type: 'helpers_changed', _conversationId: convoId, agentId: run.lead, helpers: helperRows(convoId), most: mostAtOnce(convoId), ...(run.told ? { replyStop: true } : {}) }));
  settle(convoId);
  if (!begun) sayLines(convoId);
}

// THE RECORD. Each batch is kept once in the conversation's transcript, for
// the person, directly after the entry stored for the lead's turn that placed
// its calls (appendHelpersRecord). It is written once every row has ended,
// every completed row's report has arrived, every Codex row's Stop has been
// answered and that entry is known, or else when the request ends or the
// lead's process closes, before its rows go. A turn that stored nothing leaves
// its batches to go at the end.
const records = new Map(); // convoId -> Map of batch -> { lead, runtime, anchor, written }
const reported = (row) => (row.kind === 'codex' ? !keptOf(row).stopping : row.state !== 'completed' || row.capped
  || (keptOf(row).background ? !!keptOf(row).note : keptOf(row).result !== undefined));
const recordRow = (row) => ({
  agent: row.agent, kind: row.kind, role: row.role || null, task: row.task || null, state: row.state, file: row.file || null,
  report: row.report || null, durationMs: row.durationMs ?? null, tokens: row.tokens ?? null, capped: row.capped === true, firstBatch: row.firstBatch === true,
  ...(row.stoppedBy ? { stoppedBy: row.stoppedBy } : {}),
});
function settle(convoId, force = false) {
  if (!module.exports.HELPERS_ENABLED) return;
  const run = runs.get(convoId);
  const codex = codexRows.get(convoId);
  const batches = new Map();
  for (const row of [...(run ? run.rows.values() : []), ...(codex ? codex.values() : [])]) {
    if (row.batch != null) batches.set(row.batch, [...(batches.get(row.batch) || []), row]);
  }
  if (!records.has(convoId)) records.set(convoId, new Map());
  const metas = records.get(convoId);
  const most = mostAtOnce(convoId);
  for (const [key, rows] of batches) {
    if (!metas.has(key)) metas.set(key, { lead: rows[0].lead, runtime: rows[0].kind === 'codex' ? 'codex' : 'claude', anchor: undefined, written: false });
    const meta = metas.get(key);
    if (meta.written) continue;
    const done = meta.anchor !== undefined && rows.every((r) => ENDED.has(r.state) && reported(r));
    if (!done && !(force && meta.runtime === 'claude')) continue;
    meta.written = true;
    // One that can't be kept never stops the turn, request or close it follows.
    try {
      transcripts.appendHelpersRecord(convoId, { agent: meta.lead, batch: key, runtime: meta.runtime, most: most[key] || 0, rows: rows.map(recordRow) }, meta.anchor || null);
    } catch (e) { console.error('[Helpers] a batch was not kept:', e && e.message); }
    // A batch Stop all ended is the person's to check.
    const text = rows.some((r) => keptOf(r).stopAll) ? '' : overlapLineText(rows.map((r) => ({ name: rowName(convoId, r), files: filesOf(r) })));
    if (text) addLine(convoId, 'overlap', text);
  }
}

// Where the lead's next stored entry will follow, taken before its turn is
// stored; turnStored then finds the entry that turn stored, if any. With no
// workspace open there is nothing to read, and the turn must still end.
function transcriptMark(convoId) {
  const transcript = getWorkspace() ? transcripts.loadTranscript(convoId) : [];
  return { tail: transcript[transcript.length - 1] || null };
}
// `batch`, when given, is the one batch the turn placed; else it placed every
// batch of the lead's not yet placed. `status` is how a Codex lead's turn
// ended.
function turnStored(convoId, lead, mark, batch, status) {
  if (!module.exports.HELPERS_ENABLED || !mark) return;
  if (status) codexLeadEnded(convoId, status);
  if (records.has(convoId)) {
    const transcript = transcripts.loadTranscript(convoId);
    const at = mark.tail ? transcript.indexOf(mark.tail) : -1;
    const stored = mark.tail && at === -1 ? null
      : transcript.slice(at + 1).find((t) => t && t.role === 'agent' && t.agent === lead && !t.type) || null;
    for (const [key, meta] of records.get(convoId)) {
      if (meta.lead === lead && meta.anchor === undefined && (batch == null || key === batch)) meta.anchor = stored;
    }
    settle(convoId);
  }
  sayLines(convoId, true);
}
// The request is over: its batches are written, and their places forgotten.
function recordsEnd(convoId) {
  settle(convoId, true);
  const metas = records.get(convoId);
  if (metas) for (const [key, meta] of metas) if (meta.runtime === 'claude') metas.delete(key);
}

// LINES FOR THE PERSON (worded in stopped-line.js), each kept in the
// conversation's transcript and sent to the page. One that comes while the
// lead's turn is open, from the line that starts it to its result, waits for
// the turn's reply to be stored and follows it; any other goes at once. A
// Codex lead's helpers end with its turn, so theirs wait for its end. None
// carries a process id: everything an agent prints is stamped with its own,
// so a line printed to look like one of these draws nothing.
const waitingLines = new Map(); // convoId -> [{ type, text }], in order
function addLine(convoId, type, text) {
  if (!module.exports.HELPERS_ENABLED) return;
  waitingLines.set(convoId, [...(waitingLines.get(convoId) || []), { type, text }]);
}
function turnOpen(convoId) {
  const run = runs.get(convoId);
  return !!run && replying(run.entry);
}
// `ended` is the end of the lead's turn, or of the lead.
function sayLines(convoId, ended = false) {
  const lines = waitingLines.get(convoId);
  if (!lines || (!ended && turnOpen(convoId))) return;
  waitingLines.delete(convoId);
  for (const { type, text } of lines) {
    // One that can't be stored is still sent. The log names the conversation
    // and the error only.
    try { deps.appendTranscript(convoId, 'system', null, text, type); } catch (e) { console.warn(`[Helpers] convo=${convoId} could not store a line: ${e.message}`); }
    if (typeof deps.safeSend === 'function') deps.safeSend(JSON.stringify({ type: 'system', subtype: type === 'overlap' ? 'room_overlap' : 'delegate_stopped', _conversationId: convoId, content: text }));
  }
}
// The lead's name as it is when its helper's row is made, so a workspace
// opened before the lead has ended changes nothing.
const spokenLead = (id) => nameOf(discoverAgents().find((a) => a.id === id) || { name: id });
// Who a row is, as its panel shows it: a teammate's name, a Codex helper's
// nickname or short name, or any other helper's label with its number in its
// batch.
function rowName(convoId, row) {
  if (row.kind === 'teammate') return keptOf(row).name || row.agent;
  if (row.kind === 'codex') return row.agent;
  const others = [...runs.get(convoId).rows.values()].filter((r) => r.kind === 'builtin' && r.batch === row.batch);
  return numbered(others.map((r) => helperLabel(r.agent)))[others.indexOf(row)];
}

// THE MOST AT ONCE, per batch of the conversation's rows: the highest number
// of rows running at once while any row of the batch ran. Read at every
// change, it never goes down, and a waiting or capped row is never running.
const mosts = new Map(); // convoId -> Map of batch -> number
function mostAtOnce(convoId) {
  const rows = helperRows(convoId);
  const running = rows.filter((r) => r.state === 'running');
  const before = mosts.get(convoId) || new Map();
  const most = new Map();
  for (const row of rows) {
    const now = running.some((r) => r.batch === row.batch) ? running.length : 0;
    most.set(row.batch, Math.max(before.get(row.batch) || 0, most.get(row.batch) || 0, now));
  }
  if (most.size) mosts.set(convoId, most);
  else mosts.delete(convoId);
  return Object.fromEntries(most);
}

// `batch` is the first call id of the lead's message the row came from, so
// the rows of one message share it. `lead` is the agent that started it,
// which a later lead in the conversation never changes.
function rowOf(toolUseId, verdict, input, batch, lead) {
  const call = input || {};
  const teammate = verdict.kind === 'teammate';
  const row = {
    toolUseId,
    agent: teammate ? verdict.agent : (verdict.type || call.subagent_type || 'general-purpose'),
    kind: teammate ? 'teammate' : 'builtin',
    task: helperTask(call.description, call.prompt),
    state: 'running',
    step: null,
    batch,
    file: null,
    lead,
  };
  Object.assign(keptOf(row), { background: call.run_in_background === true, name: verdict.name, leadName: spokenLead(lead) });
  return row;
}

// WHAT EACH HELPER LEAVES. Once a row has ended it carries what its helper
// reported, how long it worked and the tokens its runtime counted, each null
// when there is none, and never 0 in place of a count. What arrives for them
// before then is kept beside the row, never on it. A capped row, or one ended
// before its helper started, never ran, so it has none of the three. A helper
// that ran took time and tokens, so a count of 0 is read as none counted.
const ENDED = new Set(['completed', 'failed', 'killed']);
const isCount = (n) => Number.isSafeInteger(n) && n > 0;
const left = (row) => JSON.stringify([row.report, row.durationMs, row.tokens]);
const keptFor = new WeakMap(); // a row, or a Codex helper's record -> what arrived for it
function keptOf(key) {
  if (!keptFor.has(key)) keptFor.set(key, { start: Date.now() });
  return keptFor.get(key);
}
function leaves(row) {
  const k = keptOf(row);
  if (k.end == null) k.end = Date.now();
  if (row.capped || k.neverRan) return Object.assign(row, { report: null, durationMs: null, tokens: null });
  const note = k.note || {};
  const counted = (key) => [note.usage, k.progress].map((u) => u && u[key]).find(isCount);
  // A call sent to the background is answered at once with the runtime's
  // launch words; what its helper reported is its notification's summary.
  const report = k.background ? note.summary : k.result;
  row.report = typeof report === 'string' && report ? report : null;
  const ms = counted('duration_ms');
  row.durationMs = ms === undefined ? k.end - k.start : ms;
  row.tokens = counted('total_tokens') ?? null;
  return row;
}
// A tool_result's content as the lead received it: its text blocks joined by
// a blank line, or its string.
const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content)
  ? content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n\n') : null);

// The lead's own user line, read before anything else reads it: a tool_result
// for one of its helpers' calls is what that helper reported, unless it is the
// error of a call that never started. The error of a call not let in yet cuts
// it off (`entry` is the lead's). A result for any other tool sets nothing.
function readLeadResult(convoId, parsed, entry) {
  const read = module.exports.HELPERS_ENABLED && parsed && parsed.type === 'user';
  const run = read && runs.get(convoId);
  const blocks = read && parsed.message && Array.isArray(parsed.message.content) ? parsed.message.content : [];
  let any = false;
  for (const b of blocks) {
    const id = b && b.type === 'tool_result' && typeof b.tool_use_id === 'string' && b.tool_use_id;
    const row = id && run && run.rows.get(id);
    if (id && !row && b.is_error === true) callCutOff(convoId, entry, id);
    if (!row || keptOf(row).result !== undefined) continue;
    if (b.is_error === true && neverStarted(convoId, run, row)) { any = true; continue; }
    keptOf(row).result = textOf(b.content);
    if (ENDED.has(row.state) && left(row) !== left(leaves(row))) any = true;
  }
  if (any) changed(convoId, { begun: true });
}

// A call whose hook request was allowed, or is still held, that Claude Code
// answered with an error and started no task for: it isn't a helper, so its
// row goes and its slot frees. One the person had stopped is kept as theirs.
function neverStarted(convoId, run, row) {
  if (ENDED.has(row.state) || [...run.tasks.values()].includes(row.toolUseId)) return false;
  const hold = run.held.find((h) => h.id === row.toolUseId);
  if (hold) unhold(run, hold, { allow: false });
  if (keptOf(row).stopping) {
    Object.assign(keptOf(row), { stopping: false, neverRan: true });
    leaves(Object.assign(row, { state: 'killed', stoppedBy: 'person' }));
  } else run.rows.delete(row.toolUseId);
  startHeld(convoId, run);
  return true;
}

// Helpers run inside their lead's process, so once another process leads,
// the last one's calls are over, as at its close.
function leadOf(run, lead, proc) {
  if (run.proc !== (proc || null)) {
    endRows(run);
    clearTimeout(run.wait);
    Object.assign(run, owing());
  }
  run.lead = lead;
  run.proc = proc || null;
}

// A call answered allow is counted from its answer, before Claude Code
// reports it started. One that would make a sixth is held (capped below).
// `came` is when its request came.
function admit(convoId, placement, id, answer, came) {
  const run = runFor(convoId);
  const call = placement.calls.find((c) => c.id === id);
  leadOf(run, placement.lead, placement.leadProcess);
  const full = runningCount(convoId) >= HELPER_CAP;
  run.rows.set(id, rowOf(id, call.verdict, call.input, placement.ids[0], placement.lead));
  if (!full) { changed(convoId); return answer; }
  return capped(convoId, run, id, answer, came);
}

// A helper's end, once, whichever line reports it first.
function finish(convoId, toolUseId, state) {
  const run = runs.get(convoId);
  const row = run && run.rows.get(toolUseId);
  if (!row || row.state !== 'running') return;
  row.state = state;
  if (state === 'killed' && keptOf(row).byPerson) row.stoppedBy = 'person';
  keptOf(row).stopping = false;
  delete row.stopFailed;
  noteStopped(convoId, run, row);
  leaves(row);
  owe(run, row);
  startHeld(convoId, run);
  changed(convoId);
  waitForWake(convoId);
}

// A task_* line from the lead's stream. Returns true for one. A task is linked
// to its call by tool_use_id; a task_started whose call is not known is
// counted all the same. A background shell is not a helper.
function readTaskLine(convoId, entry, parsed) {
  if (!parsed || parsed.type !== 'system' || !TASK_LINES.includes(parsed.subtype)) return false;
  if (parsed.task_type === 'local_bash') return true;
  const run = runFor(convoId);
  if (run.proc === entry.process) run.entry = entry;
  const taskId = parsed.task_id == null ? null : String(parsed.task_id);
  const linked = taskId && run.tasks.get(taskId);
  const id = (typeof parsed.tool_use_id === 'string' && parsed.tool_use_id) || linked || (taskId && `task:${taskId}`);
  if (!id) return true;
  if (taskId && !linked) run.tasks.set(taskId, id);
  const row = run.rows.get(id);
  if (parsed.subtype === 'task_started') {
    // A stop asked for before the helper's task was known is sent now.
    if (row && keptOf(row).stopping && run.proc === entry.process) sendStop(convoId, run, row, entry);
    if (row) { runsAs(row, parsed); tellAgain(convoId); return true; }
    const input = { subagent_type: parsed.subagent_type, description: parsed.description };
    leadOf(run, entry.agentId, entry.process);
    run.rows.set(id, rowOf(id, classifyCall(entry.agentId, input), input, id, entry.agentId));
    runsAs(run.rows.get(id), parsed);
    changed(convoId);
  } else if (parsed.subtype === 'task_progress') {
    if (row && row.state === 'running' && parsed.usage) keptOf(row).progress = parsed.usage;
    if (!row || row.state !== 'running' || !parsed.last_tool_name || run.toolSeen.has(id)) return true;
    row.step = { type: String(parsed.last_tool_name), detail: null };
    changed(convoId);
  } else {
    const status = parsed.status || (parsed.patch && parsed.patch.status);
    const note = row && parsed.subtype === 'task_notification';
    const before = row && ENDED.has(row.state);
    if (note) keptOf(row).note = { summary: parsed.summary, usage: parsed.usage };
    if (row && parsed.patch) runsAs(row, { is_backgrounded: parsed.patch.is_backgrounded });
    if (FINAL[status] === 'failed' && row && row.state === 'running') {
      const error = parsed.error || (parsed.patch && parsed.patch.error);
      addLine(convoId, 'delegation', helperStoppedLineText({ name: rowName(convoId, row), runtime: 'claude', error }));
    }
    if (FINAL[status]) finish(convoId, id, FINAL[status]);
    // A notification after another line ended the row still brings its own.
    if (note && before && left(row) !== left(leaves(row))) changed(convoId);
    tellAgain(convoId);
  }
  return true;
}

// A helper's own assistant line, read before the engine drops it: its latest
// tool call is its row's step, named by the file's last part for a file tool,
// and the file it last wrote is its row's file. A line with no parent call is
// the lead's own and sets nothing.
const FILE_TOOLS = ['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
function readHelperLine(convoId, parsed) {
  const parent = parsed && parsed.parent_tool_use_id;
  if (!module.exports.HELPERS_ENABLED || typeof parent !== 'string' || !parent || parsed.type !== 'assistant') return;
  const run = runs.get(convoId);
  const row = run && run.rows.get(parent);
  const blocks = parsed.message && Array.isArray(parsed.message.content) ? parsed.message.content : [];
  const calls = blocks.filter((b) => b && b.type === 'tool_use' && typeof b.name === 'string');
  const call = calls[calls.length - 1];
  if (!row || row.state !== 'running' || !call) return;
  for (const b of calls) if (WRITE_TOOLS.includes(b.name) && b.input) noteWritten(row, b.input.file_path || b.input.notebook_path);
  const pathOf = (b) => (b.input && typeof b.input.file_path === 'string' && b.input.file_path ? b.input.file_path : null);
  const file = pathOf(call);
  row.step = { type: call.name, detail: file && FILE_TOOLS.includes(call.name) ? file.split('/').pop() : null };
  // The file is the line's latest write with a path, wherever it sits in the
  // line; a line with none keeps the file from before.
  const wrote = calls.filter((b) => WRITE_TOOLS.includes(b.name) && pathOf(b)).pop();
  if (wrote) row.file = pathOf(wrote);
  run.toolSeen.add(parent);
  changed(convoId);
}

// EVERY FILE A HELPER WROTE is kept beside its row, never on it, with the
// order it was first written in, so a batch's end can name the ones two of its
// rows wrote: named from the workspace it was written in, or as it was written
// when it is outside. Codex keeps its helper's on the thread's record.
let writes = 0;
function fromWorkspace(file, root) {
  const rel = root ? path.relative(root, path.resolve(root, file)) : '';
  const inside = rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  return inside ? rel.split(path.sep).join('/') : file;
}
function noteWritten(row, file) {
  if (typeof file !== 'string' || !file) return;
  const kept = keptOf(row);
  kept.files = kept.files || new Map();
  const name = fromWorkspace(file, getWorkspace());
  if (!kept.files.has(name)) kept.files.set(name, ++writes);
}
function filesOf(row) {
  const { rec, files } = keptOf(row);
  if (!rec) return files || new Map();
  const named = new Map();
  for (const [file, at] of rec.files || []) {
    const name = fromWorkspace(file, keptOf(rec).root);
    if (!named.has(name)) named.set(name, at);
  }
  return named;
}

// Another runtime reports its helpers into the same count: noteStarted when
// one starts, noteEnded with 'completed', 'killed' or 'failed' when it ends.
function noteStarted(convoId, { lead, proc = null }, { toolUseId, agent, kind = 'builtin', task = '' }) {
  const run = runFor(convoId);
  if (run.rows.has(toolUseId)) return;
  leadOf(run, lead, proc);
  run.rows.set(toolUseId, { toolUseId, agent, kind, task: helperTask(task), state: 'running', step: null });
  changed(convoId);
}
function noteEnded(convoId, toolUseId, state) {
  finish(convoId, toolUseId, FINAL[state] || 'failed');
}

// THE CAP. At most HELPER_CAP helpers run at once in a conversation. A call
// that would make one more is held, its hook request left open, and held calls
// start in the order they arrived as slots free. One still held after
// HELPER_HOLD_MS is refused, and the open request remembers it: a lone
// teammate call later in the request is a helper, not a handoff. The hook
// itself waits only so long, and its message and the card may have used some
// of that, so a hold is cut to end HOOK_LIMIT_MS after the request came. Each
// hold, start and refusal is recorded with its outcome and nothing else.
const HELPER_CAP = 5;
const signals = require('../signals.js');
function capEvent(convoId, run, outcome) {
  signals.recordEvent('helper_cap', { conv: convoId, agent: run.lead, d: { outcome } });
}

function capped(convoId, run, id, answer, came) {
  run.rows.get(id).state = 'waiting';
  keptOf(run.rows.get(id)).neverRan = true;
  capEvent(convoId, run, 'held');
  changed(convoId);
  return new Promise((resolve) => {
    const hold = { id, answer: resolve, allow: answer };
    const late = () => {
      // Answered already: a stop in the same tick came first.
      if (!run.held.includes(hold)) return;
      run.held = run.held.filter((h) => h !== hold);
      // Kept, so the page shows it stopped by the cap.
      leaves(Object.assign(run.rows.get(id), { state: 'killed', capped: true }));
      run.capRefused = true;
      capEvent(convoId, run, 'refused');
      changed(convoId);
      resolve({ allow: false, notice: NOTICES.cap });
    };
    run.held.push(hold);
    const left = Math.min(module.exports.HELPER_HOLD_MS, came + module.exports.HOOK_LIMIT_MS - Date.now());
    if (left > 0) hold.timer = setTimeout(late, left);
    else late();
  });
}

function unhold(run, hold, answer) {
  clearTimeout(hold.timer);
  run.held = run.held.filter((h) => h !== hold);
  hold.answer(answer);
}
function startHeld(convoId, run) {
  while (run.held.length && runningCount(convoId) < HELPER_CAP) {
    const hold = run.held.shift();
    clearTimeout(hold.timer);
    run.rows.get(hold.id).state = 'running';
    Object.assign(keptOf(run.rows.get(hold.id)), { start: Date.now(), neverRan: false });
    capEvent(convoId, run, 'started');
    hold.answer(hold.allow);
  }
}

// STOPPED BY THE PERSON. A row's Stop ends that helper and nothing else. Under
// Claude Code the helper's task is stopped by a control line on its lead's
// stdin, which Claude Code answers on its stdout; a row whose task isn't known
// yet keeps the stop until it is, and a call still held is refused instead.
// While the stop is under way, or once it has landed, the lead can't start
// that teammate again in the request. One that errors, or isn't answered in
// time, is shown on the row, which keeps its Stop.
const asked = new Map(); // request id -> { proc, done }
// A control line for `proc`, whose answer is 'success', 'error' or 'late'.
function controlLine(proc, request, answered) {
  const id = randomUUID();
  const done = (how) => {
    if (!asked.delete(id)) return;
    clearTimeout(timer);
    answered(how);
  };
  const timer = setTimeout(() => done('late'), module.exports.STOP_ANSWER_MS);
  asked.set(id, { proc, done });
  return JSON.stringify({ type: 'control_request', request_id: id, request }) + '\n';
}
// A control_response from `proc`: only the process a line was sent to answers it.
function readControlAnswer(proc, parsed) {
  const said = (parsed && parsed.response) || {};
  const told = declared.get(proc);
  if (told && told.accepted === null && told.id === said.request_id) {
    told.accepted = said.subtype === 'success';
    tellRunsOf(proc);
    return;
  }
  const waiting = asked.get(said.request_id);
  if (waiting && waiting.proc === proc) waiting.done(said.subtype === 'success' ? 'success' : 'error');
}

// THE DECLARATION. Claude Code's interrupt spares the helpers in the background
// only for a client that says it shows a stop for each one. This is the line
// that tells `proc` so, written to it once, before anything else is
// (spawnClaude). It may be answered at any time, and a process's own init line
// names the version it runs. Nothing is kept once the process closes.
const declared = new WeakMap(); // process -> { id, accepted (null until answered), version }
function declaration(proc) {
  const told = { id: randomUUID(), accepted: null, version: null };
  declared.set(proc, told);
  proc.on('close', () => declared.delete(proc));
  return JSON.stringify({ type: 'control_request', request_id: told.id, request: { subtype: 'initialize', perTaskStopAffordance: true } }) + '\n';
}
function readInit(proc, parsed) {
  const told = declared.get(proc);
  if (!told || parsed.type !== 'system' || parsed.subtype !== 'init') return;
  told.version = typeof parsed.claude_code_version === 'string' ? versionIn(parsed.claude_code_version) : null;
  tellRunsOf(proc);
}

// `entry` is the conversation's live lead.
function stopHelper(convoId, toolUseId, entry) {
  const codex = codexRows.get(convoId);
  if (codex && codex.has(toolUseId)) { stopCodex(convoId, codex, codex.get(toolUseId), entry); return; }
  const run = runs.get(convoId);
  const proc = entry.process;
  if (!run || !proc || run.proc !== proc || proc.exitCode != null || proc.signalCode != null) return;
  const row = run.rows.get(toolUseId);
  if (row && row.state === 'waiting') stopWaiting(convoId, run, row);
  else if (row && row.state === 'running') stopRunning(convoId, run, row, entry);
}
// A call held at the cap never started, so its request is refused at once and
// its row kept, stopped. The calls held behind it keep their order.
function stopWaiting(convoId, run, row) {
  const hold = run.held.find((h) => h.id === row.toolUseId);
  if (!hold) return;
  leaves(Object.assign(row, { state: 'killed', stoppedBy: 'person' }));
  noteStopped(convoId, run, row);
  unhold(run, hold, { allow: false, notice: row.kind === 'teammate' ? stoppedNotice(keptOf(row).name) : NOTICES.stoppedWaiting });
  changed(convoId);
}
function stopRunning(convoId, run, row, entry) {
  const kept = keptOf(row);
  if (kept.stopping) return;
  Object.assign(kept, { stopping: true, sent: false, byPerson: true });
  noteStopped(convoId, run, row);
  if (row.stopFailed) {
    delete row.stopFailed;
    changed(convoId);
  }
  sendStop(convoId, run, row, entry);
}
function sendStop(convoId, run, row, entry) {
  const task = [...run.tasks].filter(([, id]) => id === row.toolUseId).map(([taskId]) => taskId).pop();
  if (!task || keptOf(row).sent) return;
  keptOf(row).sent = true;
  entry.process.stdin.write(controlLine(entry.process, { subtype: 'stop_task', task_id: task }, (how) => {
    if (how === 'success' || runs.get(convoId) !== run || row.state !== 'running') return;
    // One refused will not land; one that is only late still may.
    Object.assign(keptOf(row), { stopping: false, byPerson: how === 'late' });
    row.stopFailed = true;
    noteStopped(convoId, run, row);
    changed(convoId);
  }));
}
// The teammates the lead can't start again in the open request.
function noteStopped(convoId, run, row) {
  if (row.kind !== 'teammate') return;
  const { stopped } = stateFor(convoId);
  const any = [...run.rows.values()].some((r) => r.agent === row.agent && (r.stoppedBy || keptOf(r).stopping));
  if (any) stopped.add(row.agent);
  else stopped.delete(row.agent);
}

// THE REPLY'S STOP. Under a Claude Code lead whose helpers run, the
// conversation's Stop ends its reply alone where that spares every one of
// them; the page is told so (replyStop), again as it changes, and says Stop all
// everywhere else. An interrupt spares a helper in the background when its
// process accepted the declaration and is SPARES_SINCE or later. A call held
// at the cap is never spared: it has yet to start.
const SPARES_SINCE = '2.1.246';
function spares(convoId, proc) {
  const told = module.exports.REPLY_STOP_WORKS ? declared.get(proc) : null;
  if (!told || told.accepted !== true || !told.version || compareVersions(told.version, SPARES_SINCE) < 0) return false;
  const run = runs.get(convoId);
  return !run || [...run.rows.values()].every((row) => ENDED.has(row.state) || keptOf(row).backgrounded === true);
}
function tellAgain(convoId) {
  const run = runs.get(convoId);
  if (run && run.told !== undefined && run.told !== spares(convoId, run.proc)) changed(convoId);
}
function tellRunsOf(proc) {
  for (const [convoId, run] of runs) if (run.proc === proc) tellAgain(convoId);
}
// What the conversation's Stop ends under `entry`, its live lead: null for the
// lead's process, as with no helper running, 'reply', 'nothing' when the lead
// isn't replying, or 'all' when the reply can't be ended by itself.
function replyStop(convoId, entry) {
  if (!module.exports.HELPERS_ENABLED || !(helping(convoId) || (entry.interrupt && codexRunning(convoId)))) return null;
  if (entry.interrupt || !entry.process || !spares(convoId, entry.process)) return 'all';
  return replying(entry) ? 'reply' : 'nothing';
}
// A click on the reply's Stop that could only be Stop all is answered with the
// rows as they are and what `entry`'s Stop would end.
function tellRows(convoId, entry) {
  if (helping(convoId) && !entry.interrupt) changed(convoId, { proc: entry.process });
  else codexChanged(convoId, entry.agentId);
}
// Not while the lead's result is held for a helper that runs (`entry` holds the
// wake the engine set, the page not told of it) and its next turn, a wake's or
// the person's, hasn't begun.
const replying = (entry) => !(entry && entry.helpersWake && !entry.helpersWake.told && entry.toolCalls === entry.helpersWake.calls);

// Placement rows 4 and 5: while any helper runs, or after a cap refusal in
// the open request, a lone teammate call is a helper.
function helpersBusy(convoId) {
  const run = runs.get(convoId);
  return !!run && (run.capRefused || runningCount(convoId) > 0);
}

// The lead's process has closed, for any reason: every held call is refused,
// as is one waiting for the lead's message to end, its helpers ended with it,
// and the request is over. Those that were running are named in one line, with
// the reason its code and signal give. A close of any other process in the
// conversation leaves them be. `byPerson` is the person's Stop all, which ends
// every helper of the conversation, whoever leads now, keeps every row it ends
// and names none. A call of the lead's message that reaches the hook after it
// is refused as unmatched.
function leadClosed(convoId, proc, { byPerson = false, code = null, signal = null } = {}) {
  if (byPerson) stopAllCodex(convoId);
  messageOver(convoId, (m) => byPerson || !proc || m.proc === proc);
  const run = runs.get(convoId);
  if (!run || (!byPerson && proc && run.proc && run.proc !== proc)) return;
  const state = conversations.get(convoId);
  if (byPerson && state && state.latest) messageBegun(convoId, state.latest.lead);
  const ran = byPerson ? [] : [...run.rows.values()].filter((row) => row.state === 'running');
  if (ran.length) addLine(convoId, 'delegation', leadEndedLineText({ names: ran.map((row) => rowName(convoId, row)), lead: keptOf(ran[0]).leadName, reason: stopReason({ code, signal }) }));
  endRows(run, byPerson);
  changed(convoId);
  recordsEnd(convoId);
  sayLines(convoId, true);
  requestOver(convoId);
}
// The run and the teammates stopped in it go with the request.
function requestOver(convoId) {
  if (runs.has(convoId)) clearTimeout(runs.get(convoId).wait);
  runs.delete(convoId);
  const state = conversations.get(convoId);
  if (state) state.stopped.clear();
}
function endRows(run, byPerson = false) {
  for (const hold of run.held) { clearTimeout(hold.timer); hold.answer({ allow: false }); }
  run.held = [];
  for (const [id, row] of run.rows) {
    if (row.state === 'waiting' && !byPerson) run.rows.delete(id);
    else if (row.state === 'running' || row.state === 'waiting') {
      row.state = 'killed';
      if (byPerson) row.stoppedBy = 'person';
      keptOf(row).stopAll = byPerson;
      delete row.stopFailed;
      leaves(row);
    }
  }
}

// TURNS OWED. Claude Code never reads a background helper's report in a turn
// that is open when it arrives: it queues it and answers it in a further turn
// of the lead's, whose result's `origin` names the helper's run. So such a
// helper's end owes a turn for its run, in the order the reports came. One
// that named no run, or isn't said to be in the background, owes none, and
// neither does one that ended after Rundock interrupted the lead's turn and
// before that turn's result. Reports answered together clear together, and
// only the last one's result says anything: the rest are empty.
const owing = () => ({ owed: [], interrupted: false, turnOpen: false, wait: null, end: null });
function runsAs(row, { run_id: runId, is_backgrounded: backgrounded }) {
  const kept = keptOf(row);
  if (typeof runId === 'string' && runId) kept.runId = runId;
  if (typeof backgrounded === 'boolean' && !kept.backgrounded) kept.backgrounded = backgrounded;
}
function owe(run, row) {
  const { runId, backgrounded } = keptOf(row);
  if (runId && backgrounded && !run.interrupted) run.owed.push(runId);
}
function interruptWritten(convoId) {
  if (runs.has(convoId)) runs.get(convoId).interrupted = true;
}
// A message the person sends is run after the queued reports, in a turn of its
// own, or read in a wake's turn that is open when it comes. So it is written
// with an id and waits until a result of the process names it, whatever turn
// that ends. Kept by process, since one can wait before any helper has run; it
// holds nothing until one has.
const unanswered = new WeakMap(); // a lead's process -> the ids of the messages that wait
const waitingFor = (proc) => unanswered.get(proc) || new Set();
const messageWaits = (run) => waitingFor(run.proc).size > 0 && [...run.rows.values()].some((row) => !keptOf(row).neverRan);
// What the person's line to `proc`, about to be written, carries besides. A
// wait that runs (below) begins anew with it.
function messageWritten(convoId, proc) {
  if (!module.exports.HELPERS_ENABLED) return {};
  const uuid = randomUUID();
  unanswered.set(proc, waitingFor(proc).add(uuid));
  const run = runs.get(convoId);
  if (run) { clearTimeout(run.wait); run.wait = null; }
  waitForWake(convoId);
  return { uuid };
}
// The lead's result, read before it ends anything: a wake's clears the turn it
// names and every one owed before it. One with no origin, when no message
// waits and a result has been held, is an older Claude Code's wake and clears
// them all. The messages it names are answered. One that names none and is no
// wake's, as an older Claude Code's or an interrupt's, answers every one. True
// for one that adds nothing to the page or the record: an empty wake's, or a
// wake's that comes again with nothing said since.
function readResult(convoId, entry, parsed) {
  if (!module.exports.HELPERS_ENABLED) return false;
  const run = runs.get(convoId);
  const wake = parsed.origin && parsed.origin.kind === 'task-notification';
  const read = entry.wakesRead || (entry.wakesRead = new Set());
  const waiting = waitingFor(entry.process);
  const cleared = !run ? 0 : wake ? run.owed.indexOf(parsed.origin.runId) + 1
    : !parsed.origin && run.resultHeld && !waiting.size ? run.owed.length : 0;
  const named = [parsed.user_message_uuids, parsed.user_message_uuid].flat().filter((id) => typeof id === 'string' && id);
  const answered = named.filter((id) => waiting.delete(id)).length > 0;
  if (!named.length && !wake) waiting.clear();
  const again = wake && !cleared && !answered && read.has(parsed.origin.runId) && !entry.responseText;
  for (const id of cleared ? run.owed.splice(0, cleared) : []) read.add(id);
  const empty = !!wake && parsed.num_turns === 0 && parsed.result === '';
  if (run && !empty) run.interrupted = run.turnOpen = false;
  return empty || (!!wake && again);
}
// A turn that is owed, or a message's, may never come. Once a result is held
// only for those, the wait runs until any line of a lead's turn; when it is
// over, what is owed and what waits are dropped and `end`, given with each such
// result, ends the request.
function waitForWake(convoId, end) {
  const run = runs.get(convoId);
  if (!run) return;
  if (end && run.resultHeld && !run.turnOpen) run.end = end;
  const due = () => !!run.end && holding(convoId) && !helping(convoId);
  if (due() && run.wait) return;
  clearTimeout(run.wait);
  run.wait = !due() ? null : setTimeout(() => {
    run.wait = null;
    if (!due()) return;
    waitingFor(run.proc).clear();
    run.end(run.owed.splice(0));
  }, module.exports.WAKE_WAIT_MS);
  if (run.wait && run.wait.unref) run.wait.unref();
}
// A turn is open from its first line to its own result. An empty wake's result
// comes inside the turn that answers its report with others, so it isn't that
// turn's own and begins no wait there: the lead is at work, however quiet.
const LEAD_LINES = ['stream_event', 'assistant', 'user', 'result'];
function readLeadLine(convoId, parsed) {
  const run = runs.get(convoId);
  if (!run || !(LEAD_LINES.includes(parsed.type) || (parsed.type === 'system' && parsed.subtype === 'init'))) return;
  clearTimeout(run.wait);
  run.wait = run.end = null;
  if (parsed.type !== 'result') run.turnOpen = true;
}

// THE OPEN REQUEST. While a lead's helpers run, it owes a turn or a message of
// the person's waits, its result ends a turn but not the request: the caller
// holds the result's done and idle, and each step the result would have set
// off (a return, an auto-return, a kill) waits here. A helper's end wakes the
// lead for its next turn. The first result with none of them ends the request,
// and each held step then acts as it would have. A step that arrives after the
// last helper ends but before that result is held too, since the request is
// still open.
function helping(convoId) {
  return !!module.exports.HELPERS_ENABLED && runningCount(convoId) - codexRunning(convoId) > 0;
}
function holding(convoId) {
  const run = module.exports.HELPERS_ENABLED && runs.get(convoId);
  return !!run && (helping(convoId) || run.owed.length > 0 || messageWaits(run));
}

// The lead's result: true when it ends only a turn.
function turnHeld(convoId) {
  if (!holding(convoId)) return false;
  runs.get(convoId).resultHeld = true;
  return true;
}
// The lead's result that adds nothing: true when it ends a held request.
function heldRequestOver(convoId) {
  const run = runs.get(convoId);
  return !!run && !!run.resultHeld && !holding(convoId);
}

const owesTurn = (convoId) => !!runs.get(convoId) && runs.get(convoId).owed.length > 0;

// Holds `act` until the request ends. False when nothing holds it, and the
// caller acts now as it always has.
function holdWhileHelping(convoId, act) {
  const run = module.exports.HELPERS_ENABLED && runs.get(convoId);
  if (!run || (!holding(convoId) && !run.resultHeld)) return false;
  run.after.push(act);
  return true;
}

// The lead's result with nothing holding the request: it is over.
function requestEnded(convoId) {
  const run = module.exports.HELPERS_ENABLED && runs.get(convoId);
  if (!run || holding(convoId)) return;
  recordsEnd(convoId);
  sayLines(convoId, true);
  requestOver(convoId);
  for (const act of run.after) {
    try { act(); } catch (e) { console.error('[Helpers] a held step failed:', e && e.message); }
  }
}

// A row of active_processes: the lead's helpers, busy while they run, the
// most at once per batch, whether the lead is replying and whether its reply
// can be stopped by itself.
function activeRow(convoId, row, entry) {
  if (!module.exports.HELPERS_ENABLED) return row;
  const replyStop = spares(convoId, entry && !entry.interrupt && entry.process) ? { replyStop: true } : {};
  return { ...row, helpers: helperRows(convoId), idle: holding(convoId) ? false : row.idle, most: mostAtOnce(convoId), replying: replying(entry), ...replyStop };
}

// A conversation spawn's --disallowed-tools value. With helpers on, SendMessage
// is refused too, so a lead never keeps a helper going by messaging it and a
// helper never messages anyone. Routines build their own list and never come
// here, which is why this is not part of the workspace mode's list.
function conversationDisallowedTools(list) {
  if (!module.exports.HELPERS_ENABLED) return list;
  return list ? `${list},SendMessage` : 'SendMessage';
}

// CODEX HELPERS. A Codex lead's helpers are threads of their own in the
// app-server, reported here for the lead's turn by the runtime client
// (codex-appserver.js, _onSubAgentActivity), with the client's record of the
// thread: 'start' (running, or already ended), 'turn', 'update', 'end' or
// 'withdrawn'. Each is a row keyed by its thread id and counted with the
// rest. `ctl` stops a helper's turn and tells the lead; the latest is kept
// beside the helper's record, never sent to the page.
//
// Their rows are kept apart from the runs above. A Codex helper is no part of
// a Claude Code process, so no process leading, closing or ending its request
// ends one or drops its row: it runs until its own thread or its lead's turn
// ends, the person stops it, it is withdrawn or the app-server goes. Nor does
// one starting end anything of a
// Claude Code lead's. It counts toward the cap and is shown, but holds
// nothing (see helping): its end wakes no process and Codex never ends a
// request, so a result, return, kill or idle it held would stay held.
const codexRows = new Map(); // convoId -> Map of thread id -> row
function codexRunning(convoId) {
  const rows = codexRows.get(convoId);
  let n = 0;
  if (rows) for (const row of rows.values()) if (row.state === 'running') n += 1;
  return n;
}

function codexHelper(convoId, lead, rec, kind, ctl) {
  if (!module.exports.HELPERS_ENABLED || !convoId) return;
  if (kind === 'start' && !codexRows.has(convoId)) codexRows.set(convoId, new Map());
  const rows = codexRows.get(convoId);
  const row = rows && rows.get(rec.threadId);
  keptOf(rec).ctl = ctl;
  // One the person stopped shows and counts nothing more, and a turn the lead
  // gives it is interrupted again.
  if (rec.stopped && (kind === 'start' || kind === 'turn' || kind === 'update')) {
    if (kind === 'turn') new Promise((resolve) => resolve(ctl.interrupt())).catch(() => {});
    return;
  }
  if (kind === 'start') {
    // One already ended was never timed here, so the clock gives it no time.
    keptOf(rec).start = rec.state === 'running' ? Date.now() : null;
    keptOf(rec).root = getWorkspace();
    if (rec.firstBatch === undefined) rec.firstBatch = row ? row.firstBatch : firstBatchOf(convoId, lead, rec);
    // One whose turn ended before it was recorded is shown ended: it does not
    // run, so the cap has nothing to stop.
    rec.capped = rec.state === 'running' && runningCount(convoId) >= HELPER_CAP;
    rec.stopping = false;
    if (rec.capped) return;
    rows.set(rec.threadId, codexRow(rec, rec.state, lead));
    codexLine(convoId, rows.get(rec.threadId), rec);
    codexChanged(convoId, lead);
  } else if (kind === 'turn' && rec.capped && !rec.stopping && rows) {
    rec.stopping = true;
    stopCodexHelper(convoId, lead, rows, rec, ctl);
  } else if (kind === 'update' && row) {
    Object.assign(row, { agent: rec.name, role: rec.role, step: rec.step, file: rec.file });
    codexChanged(convoId, lead);
  } else if (kind === 'end' && row && row.state === 'running') {
    if (rec.state === 'killed' && (keptOf(row).stopping || (ctl && ctl.cancelled && ctl.cancelled()))) row.stoppedBy = 'person';
    codexEnded(convoId, row, rec, rec.state);
    codexLine(convoId, row, rec);
    codexChanged(convoId, lead);
  } else if (kind === 'withdrawn') {
    // Its first-batch mark is given back, a stopped one's too.
    if (rec.firstBatch) unmarkFirstBatch(convoId, lead, rec);
    if (row) {
      rows.delete(rec.threadId);
      codexChanged(convoId, lead);
    }
  }
}

// The conversation's rows, sent for a change to one of `lead`'s Codex helpers.
function codexChanged(convoId, lead) {
  if (!module.exports.HELPERS_ENABLED || typeof deps.safeSend !== 'function') return;
  deps.safeSend(JSON.stringify({ type: 'helpers_changed', _conversationId: convoId, agentId: lead, helpers: helperRows(convoId), most: mostAtOnce(convoId) }));
  settle(convoId);
}

// One that ended with its lead is named in the line its lead's turn end brings,
// unless the person stopped it; one that failed by itself has its own.
const endedWithLead = new Map(); // convoId -> rows
function codexLine(convoId, row, rec) {
  if (rec.withLead && !row.stoppedBy) endedWithLead.set(convoId, [...(endedWithLead.get(convoId) || []), row]);
  else if (!rec.withLead && row.state === 'failed') addLine(convoId, 'delegation', helperStoppedLineText({ name: rowName(convoId, row), runtime: 'codex', error: rec.error }));
}
function codexLeadEnded(convoId, status) {
  const rows = endedWithLead.get(convoId);
  if (!endedWithLead.delete(convoId)) return;
  const reason = status === 'completed' ? null : stopReason({ codex: status === 'failed' });
  addLine(convoId, 'delegation', leadEndedLineText({ names: rows.map((row) => rowName(convoId, row)), lead: keptOf(rows[0]).leadName, reason }));
}
function codexEnded(convoId, row, rec, state) {
  row.state = state;
  delete row.stopFailed;
  codexLeaves(row, rec);
  // A slot is free: a Claude Code lead's call held at the cap may start.
  const run = runs.get(convoId);
  if (run) startHeld(convoId, run);
}

// A Codex row's Stop interrupts its helper's turn. When that works the row is
// the person's, the lead reads it in its running turn (or its next, if that
// has ended), the page says it once, and a turn the lead gives the helper
// again in this one is interrupted too. When it fails the row says so and
// keeps its Stop. A helper that ends first ends as it did. A lead's turn can
// end before the answer, which then says what its batch was waiting for.
function stopCodex(convoId, rows, row, entry) {
  const kept = keptOf(row);
  const { rec } = kept;
  const { ctl } = keptOf(rec);
  if (row.state !== 'running' || kept.stopping || entry._turnThreadId !== rec.leadThreadId) return;
  kept.stopping = true;
  if (row.stopFailed) {
    delete row.stopFailed;
    codexChanged(convoId, row.lead);
  }
  new Promise((resolve) => resolve(ctl.interrupt())).then(() => true, () => false).then((worked) => {
    if (!kept.stopping) return;
    kept.stopping = false;
    if (rows.get(rec.threadId) !== row || (row.state !== 'running' && !row.stoppedBy)) { settle(convoId); return; }
    if (!worked) {
      if (row.state === 'running') row.stopFailed = true;
      else delete row.stoppedBy;
      codexChanged(convoId, row.lead);
      return;
    }
    // Not once the turn it was pressed in has ended (its entry lets go of the
    // thread): nothing would clear the mark for the lead's later turns.
    if (entry._turnThreadId === rec.leadThreadId) rec.stopped = true;
    row.stoppedBy = 'person';
    if (row.state === 'running') codexEnded(convoId, row, rec, 'killed');
    codexChanged(convoId, row.lead);
    const line = `The person stopped the helper ${rec.name}. Do not restart it or send it more work. Finish with the other helpers, then say plainly that ${rec.name}'s part was not done because it was stopped.`;
    new Promise((resolve) => resolve(ctl.steer(line))).catch(() => ctl.queue(line));
    deps.safeSend(JSON.stringify({ type: 'system', subtype: 'notice', _conversationId: convoId, content: youStopped(rec.name) }));
  }).then(() => { if (entry.exited) sayLines(convoId, true); });
}
// Stop all: every running Codex row ends as the person's, whether or not its
// helper's interrupt works, and the lead, which ends too, is told nothing.
function stopAllCodex(convoId) {
  const running = [...(codexRows.get(convoId) || new Map()).values()].filter((row) => row.state === 'running');
  for (const row of running) {
    const kept = keptOf(row);
    Object.assign(kept, { stopping: false, stopAll: true });
    kept.rec.stopped = true;
    row.stoppedBy = 'person';
    codexEnded(convoId, row, kept.rec, 'killed');
    new Promise((resolve) => resolve(keptOf(kept.rec).ctl.interrupt())).catch(() => {});
  }
  if (running.length) codexChanged(convoId, running[0].lead);
}

// A Codex helper is already running when Rundock hears of it, so one that
// would make a sixth is stopped, never held: it has no row and no count, and
// once its turn is known that turn is interrupted. When the interrupt works,
// its row shows it stopped, the lead reads why in its running turn (or its
// next, if that has ended) and the refusal is recorded. When it fails or is
// never answered, the helper runs and is counted like the rest.
function stopCodexHelper(convoId, lead, rows, rec, ctl) {
  new Promise((resolve) => resolve(ctl.interrupt())).then(() => {
    rows.set(rec.threadId, codexRow(rec, 'killed', lead, true));
    codexChanged(convoId, lead);
    const line = `Rundock stopped the helper ${rec.name}: at most five helpers run at once. Wait for these to report back, then start the rest.`;
    new Promise((resolve) => resolve(ctl.steer(line))).catch(() => ctl.queue(line));
    capEvent(convoId, { lead }, 'refused');
  }, () => {
    rec.capped = false;
    rows.set(rec.threadId, codexRow(rec, rec.state, lead));
    codexChanged(convoId, lead);
  });
}

function codexRow(rec, state, lead, capped = false) {
  const row = {
    toolUseId: rec.threadId, agent: rec.name, kind: 'codex', role: rec.role, task: null, state,
    step: rec.step, file: rec.file, capped, firstBatch: rec.firstBatch === true, batch: rec.leadTurnId,
    lead,
  };
  Object.assign(keptOf(row), { rec, leadName: spokenLead(lead) });
  return ENDED.has(state) ? codexLeaves(row, rec) : row;
}
// What an ended Codex helper leaves, as the runtime client kept it: its last
// agent message, its turn's time and its thread's token total.
function codexLeaves(row, rec) {
  if (row.capped) return Object.assign(row, { report: null, durationMs: null, tokens: null });
  row.report = typeof rec.report === 'string' && rec.report ? rec.report : null;
  const { start } = keptOf(rec);
  row.durationMs = isCount(rec.durationMs) ? rec.durationMs : start == null ? null : Date.now() - start;
  row.tokens = isCount(rec.tokens) ? rec.tokens : null;
  return row;
}

// THE FIRST BATCH. Codex starts helpers without asking, so where a Claude
// Code lead's first batch asks first, a Codex lead's is marked for the page's
// notice instead: every helper started in the lead's first turn in the
// conversation that starts any, a stopped one included. The lead is then kept
// on the conversation's record (helpersNoticed, written only here and apart
// from the leads allowed above), so neither a later turn nor the conversation
// opened again is marked. A helper keeps the mark it was first given.
//
// A thread marked before its thread/started shows it is upkeep or a helper's
// own helper gives its mark back when it is withdrawn. Once every thread that
// took one has, the lead's first batch is still to come: the claim on its turn
// and the notice kept for it are undone. A notice the record held before is
// never touched.
const firstTurns = new Map(); // convo and lead -> { turnId ('' if noticed before), threads marked }
function firstBatchOf(convoId, lead, rec) {
  const key = `${convoId}\n${lead}`;
  if (rec.leadTurnId == null) return false;
  if (!firstTurns.has(key)) {
    const noticed = noticedLeads(convoId).includes(lead);
    firstTurns.set(key, { turnId: noticed ? '' : rec.leadTurnId, threads: new Set() });
    if (firstTurns.size > 256) firstTurns.delete(firstTurns.keys().next().value);
    if (!noticed) {
      try { noticeLead(convoId, lead); } catch (e) { console.warn(`[Helpers] Could not keep the notice for ${lead}: ${e.message}`); }
    }
  }
  const first = firstTurns.get(key);
  if (!first.turnId || first.turnId !== rec.leadTurnId) return false;
  first.threads.add(rec.threadId);
  return true;
}
function unmarkFirstBatch(convoId, lead, rec) {
  const key = `${convoId}\n${lead}`;
  const first = firstTurns.get(key);
  if (!first || !first.threads.delete(rec.threadId) || first.threads.size) return;
  firstTurns.delete(key);
  try { unnoticeLead(convoId, lead); } catch (e) { console.warn(`[Helpers] Could not undo the notice for ${lead}: ${e.message}`); }
}
function noticedLeads(convoId) {
  const record = readConversations().find((c) => c && c.id === convoId);
  return record && Array.isArray(record.helpersNoticed) ? record.helpersNoticed : [];
}
function noticeLead(convoId, leadId) {
  const convos = readConversations();
  let record = convos.find((c) => c && c.id === convoId);
  if (!record) { record = { id: convoId }; convos.unshift(record); }
  const list = Array.isArray(record.helpersNoticed) ? record.helpersNoticed : [];
  if (list.includes(leadId)) return;
  record.helpersNoticed = [...list, leadId];
  writeConversations(convos);
}
function unnoticeLead(convoId, leadId) {
  const convos = readConversations();
  const record = convos.find((c) => c && c.id === convoId);
  if (!record || !Array.isArray(record.helpersNoticed) || !record.helpersNoticed.includes(leadId)) return;
  const rest = record.helpersNoticed.filter((id) => id !== leadId);
  if (rest.length) record.helpersNoticed = rest;
  else delete record.helpersNoticed;
  writeConversations(convos);
}

module.exports = {
  // Helpers are on, and off undoes all of them. Every reader reads it through
  // this module at use time, never copied to a local, so a test can turn it
  // off after the server has loaded. Nothing a caller sends or writes sets it.
  HELPERS_ENABLED: true,
  // How long a hook request waits for the start of its call's block to be
  // read, and then for that block's message to end, in milliseconds from when
  // the request came. Read at use time, like the switch.
  MATCH_WAIT_MS: 2000,
  MESSAGE_WAIT_MS: 150000,
  BUILTIN_TYPES, NOTICES,
  helperTask, classifyCall, placeCalls, placeMessage, answerAgentRequest, stateOf, wireHelpersDeps,
  messageBegun, callBegun, messageEnded,
  runningCount, helperRows, readTaskLine, noteStarted, noteEnded, readHelperLine, readLeadResult,
  // How long a call held at the cap waits for a slot before it is refused,
  // in milliseconds. Read at use time, like the switch.
  HELPER_HOLD_MS: 100000,
  // How long after its hook request came a held call is answered at the
  // latest, in milliseconds: inside the 300 seconds Claude Code waits for the
  // hook and the hook for the server. Read at use time, like the switch.
  HOOK_LIMIT_MS: 290000,
  HELPER_CAP, leadClosed,
  // How long a control line waits for its answer, in milliseconds. Read at
  // use time, like the switch.
  STOP_ANSWER_MS: 2000,
  // Whether Claude Code's interrupt ends a reply and leaves its helpers
  // running. Read at use time, like the switch.
  REPLY_STOP_WORKS: true,
  stopHelper, readControlAnswer, controlLine, replyStop, tellRows, declaration, readInit,
  helping, turnHeld, holdWhileHelping, requestEnded, activeRow,
  // How long a turn the lead owes, or a message's, may be in coming.
  WAKE_WAIT_MS: 30000,
  readResult, heldRequestOver, messageWritten, owesTurn, interruptWritten, waitForWake, readLeadLine,
  conversationDisallowedTools,
  codexHelper,
  transcriptMark, turnStored,
};
