'use strict';
// WHICH ROUTINES ARE FAILING, and which of their notices a person dismissed.
//
// Worked out from the run records (.rundock/runs). A streak is every scheduled
// run of a routine that failed since its last success. A success by either
// trigger ends it. A failed run somebody pressed is not part of one: they were
// watching. Nor is a run that was stopped, or whose ending nobody saw.
//
// A streak is named by the id of its first failed run, and a dismissal by the
// streak it was for, so a routine that works and then fails again is a new
// notice with nothing to clear. Dismissals are one file in the workspace's
// .rundock folder, holding the latest for each routine.
//
// KEPT, NOT READ FOR EVERY ROSTER. The roster is built often and a workspace
// can hold hundreds of records, so both files are read once per workspace and
// again after forget(), which the scheduler calls when it closes a run's
// record and when it loads a workspace.
const fs = require('node:fs');
const path = require('node:path');
const { getWorkspace } = require('../config.js');
const { rundockDir } = require('../store/persistence.js');
const { writeWholeFile, parseOrSetAside, removeLeftTemps } = require('../store/whole-file.js');

const DISMISSED = 'dismissed-failures.json';
let kept = null;

// As the scheduler keys a routine: a record cannot tell two of one name apart.
const keyOf = (agentId, routine) => `${agentId}:${routine}`;

function streaksOf(records, silent) {
  const streaks = new Map();
  const ended = records
    .filter((r) => (r.status === 'succeeded' || r.status === 'failed') && Number.isFinite(Date.parse(r.startedAt)))
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  for (const r of ended) {
    const key = keyOf(r.agent, r.routine);
    if (r.status === 'succeeded') { streaks.delete(key); continue; }
    // A record with no trigger is from before a run could be pressed.
    if (r.trigger === 'manual') continue;
    const first = streaks.get(key) || { agentId: r.agent, routine: r.routine, streak: r.id, since: r.startedAt, count: 0 };
    const gave = r.declared === true && typeof r.error === 'string' && r.error !== silent;
    // The latest run's own: one that failed for another reason has none. It is
    // words for the notice, and no leave to sign in to anything: an agent can
    // write a record (lib/runtime/connector-reconnect.js).
    const connector = typeof r.connector === 'string' && r.connector ? r.connector : null;
    streaks.set(key, { ...first, count: first.count + 1, runId: r.id, last: r.startedAt, reason: gave ? r.error : null, connector });
  }
  return [...streaks.values()].sort((a, b) => Date.parse(b.last) - Date.parse(a.last));
}

function readDismissed() {
  const file = path.join(rundockDir(), DISMISSED);
  removeLeftTemps(path.dirname(file), (name) => name === DISMISSED);
  let text;
  try { text = fs.readFileSync(file, 'utf-8'); } catch (e) { return {}; }
  const data = parseOrSetAside(file, text, () => new Date());
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

function current() {
  const workspace = getWorkspace();
  if (!workspace) return { streaks: [], dismissed: {} };
  if (!kept || kept.workspace !== workspace) {
    // Required here: the scheduler requires this module as it loads.
    const scheduler = require('../scheduler.js');
    kept = { workspace, streaks: streaksOf(scheduler.readRunRecords(), scheduler.NO_DECLARED_REASON), dismissed: readDismissed() };
  }
  return kept;
}

/** Drop what was worked out, so the next roster reads the records again. */
function forget() { kept = null; }

/** Whether the run records hold any streak, for a routine still there or not. */
function anyStreak() { return current().streaks.length > 0; }

/**
 * Every failing routine of `agents`, the latest failure first. A dismissed one
 * is listed and marked: its row still says how long it has been failing.
 * @param {any[]} agents the roster, so a routine that has gone is left out
 */
function failingRoutines(agents) {
  const { streaks, dismissed } = current();
  const listed = [];
  for (const s of streaks) {
    const agent = agents.find((a) => a.id === s.agentId && (a.routines || []).some((r) => r.name === s.routine));
    if (!agent) continue;
    listed.push({ ...s, agent: agent.displayName || agent.name || agent.id,
      dismissed: dismissed[keyOf(s.agentId, s.routine)] === s.streak });
  }
  return listed;
}

/**
 * Dismiss the notice for one streak. One that is no longer the routine's is
 * ignored: the person was not shown the failures there are now. Throws when it
 * cannot be written, leaving the record as it was.
 */
function dismiss({ agentId, routine, streak }) {
  const now = current();
  if (!now.streaks.some((s) => s.agentId === agentId && s.routine === routine && s.streak === streak)) return;
  const dismissed = { ...now.dismissed, [keyOf(agentId, routine)]: streak };
  writeWholeFile(path.join(rundockDir(), DISMISSED), JSON.stringify(dismissed, null, 2));
  now.dismissed = dismissed;
}

module.exports = { failingRoutines, anyStreak, dismiss, forget };
