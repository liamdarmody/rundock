'use strict';
// WS handler: read one run's record.
//
// The first consumer the run-record store has ever had. The store has been
// written since the observation work and nothing has read it, which is the
// whole reason this file is careful about one thing above all others.
//
// THE RECORD IS FORWARDED WHOLE, NEVER REBUILT.
//
// A record answers two different questions about files with two different
// shapes: `filesStatus: 'known'` with `files: []` is a run that changed
// nothing, and `filesStatus: 'unknown'` with `files: null` and a named reason
// is a run whose changes nobody can read. A routine that changed nothing is
// working normally; a routine whose changes are unknown is one where the
// observation is broken, and the two demand opposite responses from somebody
// deciding whether to trust an unattended run or revert it.
//
// A handler that named the fields it forwards would be one line from
// `files: record.files || []`, which type-checks, reads as tidiness and
// collapses those two answers into one permanently. It would also silently
// drop anything a later writer adds, in a store whose whole reason for
// existing is that the write and the read can happen in different versions of
// Rundock. So the record crosses the wire exactly as the reader handed it
// over, and the screen does the reading.
//
// THE ORDER IS THIS FILE'S BUSINESS. readRunRecords promises none, and says so:
// a directory listing has an order that belongs to the filesystem. Every
// record carries the instant its run started, so that is what the newest is
// resolved on rather than on whatever the disk happened to hand back.
//
// THE READER IS REACHED THROUGH THE MODULE rather than destructured off it, so
// the enumeration is a seam a test can drive. Directory order is a function of
// the filenames, so writing the same two names in a different order enumerates
// the same way both times: a test that varied only the write order would pass
// against a resolver that took whichever record came first. Ordering is what
// this file adds, so ordering has to be drivable.
const fs = require('fs');
const scheduler = require('../../scheduler.js');
const { getWorkspace } = require('../../config.js');
const { discoverAgents, invalidateAgentCache } = require('../../agents/discovery.js');
const { routineActionRefusal } = require('./team.js');
const { readable } = require('../../../public/readable-error.js');

// The sentence for each word the scheduler can refuse a press with; a word
// with no sentence here falls through to one that names the word.
const MANUAL_RUN_REFUSAL_WORDS = {
  runOn: (name) => `Routine "${name}" could not be run: it names a run target this release cannot run.`,
  prompt: (name) => `Routine "${name}" could not be run: it has nothing to send.`,
  running: (name) => `Routine "${name}" is already running.`,
};

/**
 * The most recent of a set of records, by the instant each run started.
 *
 * NOTHING HERE GUARDS AGAINST A NULL OR SHAPELESS RECORD, and that is stated
 * rather than left to be inferred. readRunRecords admits a parsed file only
 * when it is an object carrying a string id, and skips everything else, so by
 * the time a record reaches this function it is safe to dereference. An
 * earlier version guarded here and dereferenced unguarded in the filter two
 * lines below, which is worse than either choice made consistently: a guard
 * implies a case, and the next reader trusts the implication and writes a
 * third caller that does not survive it. If one ever did get through, the
 * handler would throw before sending anything, no reply would go out, and the
 * screen would wait forever, which is this card's own failure mode arriving by
 * another road. Pinned by "a record the reader would refuse never reaches the
 * resolver" rather than by this paragraph.
 *
 * The reader promises the id and nothing else, so a MISSING START is still a
 * real case and is handled below.
 */
function newest(records) {
  let best = null;
  let bestAt = -Infinity;
  for (const record of records) {
    const at = Date.parse(record.startedAt);
    // A record with no readable start still counts, at the bottom, rather than
    // being dropped: it is a run that happened, and hiding it would be a
    // stranger answer than showing it.
    const when = isFinite(at) ? at : -Infinity;
    if (best === null || when > bestAt) { best = record; bestAt = when; }
  }
  return best;
}

/**
 * The open workspace as the server holds it, and the folder that resolves to.
 *
 * WHY BOTH TRAVEL WITH THE RECORD. A run records its files under the folder
 * its working directory resolves to, while the server holds the workspace
 * exactly as it was opened. For a workspace reached through a symbolic link
 * those are two spellings of one folder, and the screen can only recognise a
 * recorded path as this workspace's when it knows both. They go BESIDE the
 * record, never into it, so the record still crosses the wire whole.
 *
 * `workspace` names which workspace the resolved folder was read for, so a
 * screen holding another one can tell the answer is not about its own. Both
 * are null with no workspace open, and the resolved folder is null when it
 * cannot be read: the screen then matches the opened spelling alone, as it
 * did before.
 */
function workspaceSpellings() {
  const workspace = getWorkspace();
  if (typeof workspace !== 'string' || !workspace) return { workspace: null, workspaceRealPath: null };
  let workspaceRealPath = null;
  try { workspaceRealPath = fs.realpathSync.native(workspace); } catch { workspaceRealPath = null; }
  return { workspace, workspaceRealPath };
}

/**
 * One run, by its own id or as the latest run of a named routine.
 *
 * ALWAYS ANSWERS. A request this cannot meet is answered with `run: null`
 * rather than dropped, because a screen waiting on a reply that never comes
 * shows a spinner forever and says nothing about why.
 *
 * `run: null` IS NOT A RUN THAT CHANGED NOTHING. It is the absence of a
 * record, which the screen states as its own condition.
 *
 * The reply names what was asked for, so an answer that arrives after the
 * reader has moved on can be recognised as belonging to somewhere else.
 */
function handleGetRun(ctx, ws, msg) {
  const ask = msg || {};
  let run = null;
  const records = scheduler.readRunRecords();
  if (typeof ask.runId === 'string' && ask.runId) {
    run = records.find(record => record.id === ask.runId) || null;
  } else if (typeof ask.agentId === 'string' && typeof ask.routine === 'string') {
    run = newest(records.filter(record => record.agent === ask.agentId && record.routine === ask.routine));
  }
  ws.send(JSON.stringify({
    type: 'run',
    runId: ask.runId || null,
    agentId: ask.agentId || null,
    routine: ask.routine || null,
    ...workspaceSpellings(),
    run,
  }));
}

/**
 * Ask a live run to stop, addressed the way the screen that shows it knows
 * the run: by the agent and routine it belongs to, not by the run's own id,
 * which that screen is never handed (`get_run`'s reply carries a record, and
 * a record has no `id` field of its own to give back, see `newest` above).
 * `scheduler.runningRuns()` is the one place that id can be recovered from
 * that pair, so this resolves it there first.
 *
 * ALWAYS ANSWERS, same as `handleGetRun` and for the same reason: a screen
 * waiting on a reply that never comes shows a spinner forever. `stopped:
 * false` covers both "nothing was running under that name" and "the request
 * could not be matched to a live run": the reader does not need to tell those
 * apart, only whether pressing the control did anything.
 *
 * DOES NOT WAIT FOR THE RUN TO ACTUALLY END. `cancelRun` only sends the
 * signal; the run ends in its own time, the way any other ending does
 * (`recordRoutineRun`, then `broadcastRoutineUpdate`), and that is what
 * finally moves the row off "still going". `stopped: true` here means only
 * that the signal was sent, not that the run has stopped.
 */
function handleCancelRoutineRun(ctx, ws, msg) {
  const ask = msg || {};
  let stopped = false;
  if (typeof ask.agentId === 'string' && typeof ask.routine === 'string') {
    const live = scheduler.runningRuns()
      .find(run => run.agent === ask.agentId && run.routine === ask.routine);
    if (live) stopped = scheduler.cancelRun(live.id);
  }
  ws.send(JSON.stringify({
    type: 'routine_run_stop_requested',
    agentId: ask.agentId || null,
    routine: ask.routine || null,
    stopped,
  }));
}

/**
 * run_routine_now: start a routine because somebody pressed Run on its row.
 * The routine is the roster's, by the same triple every row control sends.
 * The notice of a failing routine knows no position: a run's record can't tell
 * two routines of one name apart, and an agent can write one above the other.
 * So it asks for the `only` one of that name, and where there are more, as the
 * agent's file is now, none is started.
 * THE SCHEDULER DECIDES WHAT IS REFUSED, and it refuses only what cannot
 * produce a run; paused, switched off and unapproved are consent to run
 * UNATTENDED, which a press is not. Each refusal answers on the row's own
 * road with its reason. ALWAYS ANSWERS: a start that throws is answered
 * with the reason it gave, its hold already released and its record closed.
 */
function handleRunRoutineNow(ctx, ws, msg) {
  const ask = msg || {};
  const refuse = routineActionRefusal(ws, ask);
  const name = typeof ask.name === 'string' ? ask.name : null;
  if (!name) { refuse('A routine name is required.'); return; }
  const only = ask.only === true;
  const occurrence = only ? 0 : ask.occurrence;
  if (!Number.isInteger(occurrence) || occurrence < 0) { refuse('Which routine of that name is required.'); return; }
  if (only) invalidateAgentCache();
  const agent = discoverAgents().find(a => a.id === ask.agentId);
  if (!agent) { refuse(`Agent "${ask.agentId}" not found.`); return; }
  const named = (agent.routines || []).filter(r => r && r.name === name);
  if (only && named.length > 1) {
    refuse(`${agent.displayName || agent.name} has more than one routine called ${name}. Press Run now on the row of the one you want.`);
    return;
  }
  const routine = named[occurrence];
  if (!routine) { refuse(`Routine "${name}" could not be found.`); return; }

  const key = `${agent.id}:${routine.name}`;
  let answer;
  try {
    answer = scheduler.runRoutineNow(agent, routine, key);
  } catch (err) {
    const r = readable(err, { action: 'start the routine', fallback: `Routine "${name}" could not be started: ${err && err.message ? err.message : String(err)}` });
    refuse(r.message, undefined, r.detail);
    return;
  }
  if (!answer.started) {
    const words = MANUAL_RUN_REFUSAL_WORDS[answer.refusal];
    refuse(words ? words(name) : `Routine "${name}" could not be run: ${answer.refusal}.`, answer.refusal);
    return;
  }
  ws.send(JSON.stringify({
    type: 'routine_run_started',
    agentId: agent.id,
    name: routine.name,
    occurrence,
    runId: answer.runId,
  }));
}

module.exports = { handleGetRun, handleCancelRoutineRun, handleRunRoutineNow, MANUAL_RUN_REFUSAL_WORDS };
