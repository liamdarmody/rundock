#!/usr/bin/env node
'use strict';
// Break each of the run detail screen's guards in turn and report which tests
// notice.
//
// WHY THIS EXISTS SEPARATELY FROM THE SUITE
//
// A green suite says the guards and the tests agree today. It does not say the
// tests are testing the guards. Most of what this screen is judged on is a
// piece of COPY or an ABSENCE, and both are the easiest kinds of test to write
// so that they cannot fail: assert a string is absent and the test passes
// against a module that returns nothing at all.
//
// THE ONE THIS FILE EXISTS FOR, and it had its own card on the board before a
// line of the screen was written.
//
// A run record keeps two answers apart: `filesStatus: 'known'` with
// `files: []` is a run that changed nothing, and `filesStatus: 'unknown'` with
// `files: null` and a named reason is a run whose changes nobody can read. A
// routine that changed nothing is working normally; a routine whose changes
// are unknown is one where the observation is broken, and the difference
// decides whether somebody trusts an unattended run or reverts it.
//
// The collapse is one line: `record.files || []`. It type-checks, it reads as
// tidiness, and it erases the distinction silently and permanently. The first
// two mutations below write exactly that line, by both of its doors, and
// require a test to go red for each.
//
// THE SECOND ONE. No raw status word may reach the page, `interrupted`
// included, because that word is written only by the startup close and means
// the ending never ran rather than that the run failed. The mutations below
// pass the record's own word through, and give a run whose ending never ran
// the words and the colour written for one that failed.
//
// A guard whose mutation turns nothing red is reported as a FAILURE rather
// than passed over. An experiment that changes nothing has not been run.
//
//   node test/tools/mutate-run-detail-guards.js            # report
//   node test/tools/mutate-run-detail-guards.js --markdown # the same, as a table
//
// The files are restored afterwards, including when a run throws.
//
// The harness is the same shape as mutate-routines-guards.js and is
// deliberately a second copy rather than a shared module, for the reason
// stated there: pulling them together means editing an instrument already in
// the gate, and mixing that refactor into a feature is how a gate quietly
// stops checking what it used to.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { preflight } = require('../helpers/temp-root.js');
const {
  beginMutationRun, targetsFromRows, rowsForShard, exitCodeFor, NO_VERDICT,
  runSuite, didNotFinishWhy, suiteOutput,
} = require('./mutation-run.js');

const ROOT = path.join(__dirname, '..', '..');

const MODEL = { src: path.join(ROOT, 'public', 'run-detail-model.js'), suite: 'test/unit/run-detail-model.test.js' };
// The same module watched by the file that drives records through the REAL
// render, because a distinction preserved in a model and lost in a template is
// a distinction the reader never gets.
const MODEL_VIEW = { src: path.join(ROOT, 'public', 'run-detail-model.js'), suite: 'test/unit/run-detail-view.test.js' };
const VIEW = { src: path.join(ROOT, 'public', 'views', 'run-detail.js'), suite: 'test/unit/run-detail-view.test.js' };
// THE STYLESHEET IS A MUTATION TARGET, and that is the point of it being one.
// The three tones are about what a reader SEES, and what they see is resolved
// from these rules, not from any table in a module. Asserting the ruling
// against a constant nothing renders means giving a run whose ending never ran
// the danger colour moves the page and moves no test.
const STYLES = { src: path.join(ROOT, 'public', 'styles', 'views', 'run-detail.css'), suite: 'test/unit/run-detail-view.test.js' };
// The transport, where a record could be rebuilt on the way past and lose the
// distinction before the screen ever sees it.
const HANDLER = { src: path.join(ROOT, 'lib', 'protocol', 'handlers', 'runs.js'), suite: 'test/unit/run-detail-transport.test.js' };
// The reader's admission check, which is the whole reason the resolver may
// dereference a record without guarding. Watched from the transport's suite
// because that is where the claim is made and where a record the reader let
// through would throw before anything was sent.
const READER = { src: path.join(ROOT, 'lib', 'scheduler.js'), suite: 'test/unit/run-detail-transport.test.js' };
// The writer that decides what a record calls its agent, watched by the file
// that drives a real run through the real scheduler and then asks the handler
// for it with the id the ROSTER carries. Watched from a unit suite, this could
// be changed with everything green: every unit fixture builds both sides of
// the join itself, so the two identifiers are the same string and a join on
// either looks identical.
const WRITER = { src: path.join(ROOT, 'lib', 'scheduler.js'), suite: 'test/integration/run-detail-join.test.js' };
// The row's half of the same join, watched by the file that presses the row.
const ROW_JOIN = { src: path.join(ROOT, 'public', 'views', 'routines.js'), suite: 'test/unit/run-detail-doors.test.js' };
// The words for every reason a file list can be unknown, watched by the file
// that reads the writers' own source and compares the two sets.
const REASONS = { src: path.join(ROOT, 'public', 'run-detail-model.js'), suite: 'test/unit/run-detail-model.test.js' };
// The way in and the way back, watched by the file that presses them rather
// than by the file that calls what they call.
const ROUTINES_VIEW = { src: path.join(ROOT, 'public', 'views', 'routines.js'), suite: 'test/unit/run-detail-doors.test.js' };
const APP = { src: path.join(ROOT, 'public', 'app.js'), suite: 'test/unit/run-detail-doors.test.js' };
const VIEW_DOORS = { src: path.join(ROOT, 'public', 'views', 'run-detail.js'), suite: 'test/unit/run-detail-doors.test.js' };
// The count of a run's refused cards. Kept by the scheduler, watched by the
// file that starts runs with a stand-in spawn and reads their records; wired
// by the server, watched by the file that drives real routine runs through
// the real hook; counted by the permission route and the card's handler,
// watched by the file that answers real hook requests through the real route
// with a stand-in for the scheduler's count.
const COUNT_WRITER = { src: path.join(ROOT, 'lib', 'scheduler.js'), suite: 'test/unit/scheduler-lib.test.js' };
const COUNT_WIRING = { src: path.join(ROOT, 'server.js'), suite: 'test/integration/unattended-refusal.test.js' };
const COUNT_ROUTE = { src: path.join(ROOT, 'lib', 'http-router.js'), suite: 'test/unit/unattended-refusal.test.js' };
const COUNT_DENY = { src: path.join(ROOT, 'lib', 'protocol', 'handlers', 'process-control.js'), suite: 'test/unit/unattended-refusal.test.js' };
// Whether a run used the shell: found by the transcript reader, watched by
// the reader's own suite; written by the two record writers, watched by the
// file that closes real runs of a private scheduler with a stand-in reader.
const SHELL_READER = { src: path.join(ROOT, 'lib', 'runtime', 'session-transcript.js'), suite: 'test/unit/session-transcript.test.js' };
const SHELL_RECORD = { src: path.join(ROOT, 'lib', 'scheduler.js'), suite: 'test/unit/run-record-shell.test.js' };
// The link color, watched by the file that measures the run screen's colors
// in both themes as the browser computes them. The token's one rule is shared
// with the routine screens, whose harness breaks it for their own suite; this
// row breaks it the same way for the run screen's.
const LINK_TOKEN = { src: path.join(ROOT, 'public', 'styles', 'tokens.css'), suite: 'test/unit/run-screen-contrast.test.js' };
// Which transcript entries the reader reads, watched by the file that reads
// the committed capture, where the entries it passes over are recorded.
const ENTRY_READER = { src: path.join(ROOT, 'lib', 'runtime', 'session-transcript.js'), suite: 'test/unit/session-transcript-capture.test.js' };

// [target, label, the guard as it is written, what it becomes without it]
const MUTATIONS = [
  // ===== A RUN THAT STARTED LATE =====
  // A scheduled run 5 minutes or more after its slot, said under its start
  // time; the closed sentence only when the record says no tick saw the slot.
  [MODEL, 'a pressed run is never called late',
    "    if (triggerOf(record) !== 'scheduled') return null;\n    const due = record.dueAt",
    '    const due = record.dueAt'],
  [MODEL, 'a run within 5 minutes of its slot is not late',
    '    if (started - due < LATE_AFTER_MS) return null;',
    '    if (started - due < 0) return null;'],
  [MODEL, 'late is the row\'s 5 minutes',
    '  const LATE_AFTER_MS = 5 * 60 * 1000;',
    '  const LATE_AFTER_MS = 4 * 60 * 1000;'],
  [MODEL, 'a record with no dueAt says nothing about it',
    "    if (!due || !started || isNaN(due.getTime()) || isNaN(started.getTime())) return null;",
    "    if (!started) return null;"],
  [MODEL, 'Rundock was closed is said only when the record says so',
    "record.dueUnobserved === true ? `${text} ${LATE.closed}` : text",
    '`${text} ${LATE.closed}`'],
  [MODEL, 'the late line names the date it was due',
    "    const text = LATE.due.replace('{date}', () => `${due.getDate()} ${MONTHS[due.getMonth()]}`)",
    "    const text = LATE.due.replace('{date}', () => `${MONTHS[due.getMonth()]} ${due.getDate()}`)"],
  [MODEL, 'the screen is handed the late line',
    '      late: found ? lateWords(record) : null,\n',
    ''],
  [VIEW, 'the late line is drawn under the start time',
    '    + when\n    + late\n',
    '    + when\n'],
  [VIEW, 'the late line leads with its word',
    '<span><b>${escText(view.late.lead)}</b> ${escText(view.late.text)}</span>',
    '<span>${escText(view.late.text)}</span>'],
  [STYLES, 'the late line sits on the raised surface, in the strong secondary text',
    'color: var(--text-2-strong); line-height: 1.5; margin: 0; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius-lg); background-color: var(--elevated); }',
    'color: var(--text-3); line-height: 1.5; margin: 0; padding: 8px 10px; }'],
  [STYLES, 'the late line\'s lead word takes the primary text',
    '.rd-late b { color: var(--text-1); font-weight: 600; }',
    '.rd-late b { }'],

  // ===== UNKNOWN IS NOT EMPTY =====
  // THE ONE THIS FILE EXISTS FOR, in its exact form: the default that turns
  // "nobody could tell" into "it changed nothing".
  [MODEL, 'an unknown file list is never read through a default',
    '    if (!record || record.filesStatus !== \'known\') {\n      // NO RECORD NAMES ITSELF. Falling through to the catch-all here would\n      // tell a reader the record gives a reason this version cannot read,\n      // when the truth is there is no record to give one.\n      return { known: false, lead: UNKNOWN_FILES_LEAD, reason: unknownWords(record ? record.filesReason : \'no-record\') };\n    }',
    '    if (!record) return { known: false, lead: UNKNOWN_FILES_LEAD, reason: FILES_UNKNOWN_FALLBACK };'],
  // The same erasure by its second door: a record claiming to know while
  // carrying no list, read as a run that changed nothing.
  [MODEL, 'a record that claims a known list and carries none is unknown, not empty',
    '    if (!Array.isArray(record.files)) {\n      return { known: false, lead: UNKNOWN_FILES_LEAD, reason: FILES_UNKNOWN_FALLBACK };\n    }',
    '    if (!Array.isArray(record.files)) return { known: true, label: FILES_LABELS.complete, empty: NO_FILES_CHANGED, entries: [] };'],
  // The distinction has to survive the render, not only the model.
  [MODEL_VIEW, 'the distinction survives the render, not only the model',
    "    if (!record || record.filesStatus !== 'known') {\n      // NO RECORD NAMES ITSELF.",
    "    if (!record || (record.files && record.files.length === 0)) {\n      // NO RECORD NAMES ITSELF."],
  [VIEW, 'the unknown answer draws its own block rather than an empty list',
    '  if (!files.known) {\n    return `<div class="rd-files-label">${escText(\'What it changed\')}</div>`',
    '  if (false) {\n    return `<div class="rd-files-label">${escText(\'What it changed\')}</div>`'],
  [MODEL, 'the reason a list is unknown is looked up, never printed as its code',
    '    return FILES_UNKNOWN_WORDS[reason] || FILES_UNKNOWN_FALLBACK;',
    '    return FILES_UNKNOWN_WORDS[reason] || String(reason);'],
  [VIEW, 'a record that has not arrived is not a run that changed nothing',
    '  if (record === undefined) {',
    '  if (false) {'],
  // ORDERING IS WHAT THIS HANDLER ADDS, so it is what has to be guarded. The
  // reader promises no order and says so; taking the first record it hands
  // over returns whichever run the filesystem happened to list first.
  [HANDLER, 'the newest record is the one resolved to, not the first the reader hands over',
    '    if (best === null || when > bestAt) { best = record; bestAt = when; }',
    '    if (best === null) { best = record; bestAt = when; }'],
  // The stated reason the resolver carries no null guard. Removing the
  // admission check lets a parsed null reach the filter, which throws before
  // the reply is sent.
  [READER, 'the reader admits only records a caller can dereference',
    "      if (record && typeof record.id === 'string') records.push(record);",
    '      records.push(record);'],
  // ===== THE JOIN BETWEEN TWO WRITERS =====
  // A record names its agent with the id the ROSTER hands out, not with the
  // name in the agent's frontmatter and not with its filename. Those differ on
  // every orchestrator, including a real workspace, where the file is
  // team-lead.md and the roster id is 'default'.
  [WRITER, 'a record names its agent with the id the roster hands out',
    '    agent: agent.id,',
    '    agent: agent.name,'],
  [ROW_JOIN, 'the row asks with the id the roster gave it',
    'openRunDetail(entry.agent.id, entry.routine.name)',
    'openRunDetail(entry.agent.name, entry.routine.name)'],
  // The words for a reason are compared against what the writers emit, so a
  // code that gains no words fails here instead of degrading to the catch-all
  // on screen, where the one fact a user can act on is lost.
  [REASONS, 'the reasons on this screen are checked against the reasons the writers emit',
    "    'no-activity': 'Nothing this run did has been recorded yet, so what it has changed cannot '\n      + 'be read.',",
    ''],
  [HANDLER, 'the record crosses the wire whole rather than rebuilt from named fields',
    '    run,\n  }));',
    '    run: run ? { ...run, files: run.files || [] } : null,\n  }));'],

  // ===== NO RAW STATUS WORD =====
  [MODEL, 'the state is looked up, never taken from the record',
    "          : (Object.prototype.hasOwnProperty.call(RUN_STATES, record.status) ? RUN_STATES[record.status] : UNRECOGNISED_STATE)));",
    '          : (RUN_STATES[record.status] || { tone: \'bad\', chip: record.status, headline: `This run is ${record.status}.`, guidance: null })));'],
  // A failure the agent declared, read as a failure its process had. The two
  // send a reader to different places, so the chip and headline must differ.
  [MODEL, 'a failure the agent declared is told apart from one its process had',
    "      : (record.status === 'failed' && record.declared === true\n        ? DECLARED_FAILED_STATE",
    "      : (false\n        ? DECLARED_FAILED_STATE"],
  // A run whose ending never ran, given the words written for one that failed.
  // Nobody witnessed the outcome, and this is the reading that costs a user
  // work they did not need to revert.
  [MODEL, 'a run whose ending never ran carries its own words',
    "    interrupted: {\n      filesLabel: 'unwitnessed',\n      tone: 'unwitnessed',",
    "    interrupted: {\n      filesLabel: 'unwitnessed',\n      tone: 'bad',"],
  [MODEL, 'a run that ran and one that ran and got through do not share a headline',
    "      headline: 'This run got to the end and did what it was asked to.',",
    "      headline: 'This run ran.',"],
  // The same ruling where a reader actually resolves it.
  [STYLES, 'a run whose ending never ran is not painted as a failure',
    '.rd-chip.unwitnessed { color: var(--text-2-strong); font-weight: 500; }',
    '.rd-chip.unwitnessed { color: var(--danger-text); font-weight: 600; }'],
  // A run with no record on file is a third absence, and it has its own
  // sentence: blaming a reason code nobody can read describes a record that
  // does not exist.
  [MODEL, 'a run with no record on file says which absence this is',
    "reason: unknownWords(record ? record.filesReason : 'no-record') };",
    'reason: FILES_UNKNOWN_FALLBACK };'],
  [VIEW, 'the chip carries its tone, so the states are told apart at a glance',
    '`<span class="rd-chip ${escText(view.state.tone)}" data-run-detail="chip">`',
    '`<span class="rd-chip" data-run-detail="chip">`'],

  // ===== WHAT THE RUN CHANGED =====
  // THE RULE REACHES THE FILE LIST'S HEADING TOO. An interrupted run can carry a
  // known list, and the failure heading says the run stopped partway, which
  // nothing did: the process died before anything recorded where it got to.
  [MODEL, 'a run whose ending never ran heads its list with its own words',
    "    interrupted: {\n      filesLabel: 'unwitnessed',",
    "    interrupted: {\n      filesLabel: 'partial',"],
  [MODEL_VIEW, 'the heading for a run whose ending never ran reaches the page',
    "      filesLabel: 'unwitnessed',",
    "      filesLabel: 'partial',"],
  // A lookup keyed by a value read out of a record on disk. A plain object
  // answers constructor, toString and __proto__ with an inherited member,
  // which is truthy, so the fallback beside each lookup is skipped and a
  // function reaches the page where words should be.
  [MODEL, 'a lookup keyed by a value from a record admits no inherited member',
    '  function table(entries) { return Object.assign(Object.create(null), entries); }',
    '  function table(entries) { return Object.assign({}, entries); }'],
  [MODEL, 'a file created is told apart from a file edited',
    "        changeLabel: CHANGE_LABELS[entry && entry.change] || CHANGE_FALLBACK,",
    '        changeLabel: CHANGE_FALLBACK,'],
  [MODEL, 'a list from a run that stopped partway says so',
    '      files: changedFiles(found ? record : null, FILES_LABELS[state.filesLabel] || FILES_LABELS.complete),',
    '      files: changedFiles(found ? record : null, FILES_LABELS.complete),'],
  // Why some names are plain, drawn only while one is: drawn always here,
  // then never in the row beside it.
  [VIEW, 'the screen says which names cannot be opened, only while one cannot',
    '    + (links.some(link => !link) ? ',
    '    + (true ? '],
  [VIEW, 'Plain names: the sentence never drawn',
    '    + (links.some(link => !link) ? ',
    '    + (false ? '],

  // ===== THE WAY IN AND THE WAY BACK =====
  [ROUTINES_VIEW, 'a row with a last run carries a way into that run',
    "        ? `${sep}<button class=\"btn-link rr-view-run\" type=\"button\" data-routines-action=\"view-run\"`\n          + ` onclick=\"routinesViewLastRun(${index})\">View last run</button>`",
    "        ? ''"],
  [ROUTINES_VIEW, 'the way in names the routine the row is for',
    '  const entry = allRoutines()[index];\n  if (!entry) return;\n  if (typeof openRunDetail === \'function\') openRunDetail(entry.agent.id, entry.routine.name);',
    '  const entry = allRoutines()[0];\n  if (!entry) return;\n  if (typeof openRunDetail === \'function\') openRunDetail(entry.agent.id, entry.routine.name);'],
  [VIEW_DOORS, 'opening the screen asks the server for the record',
    "  if (typeof ws !== 'undefined' && ws) ws.send(JSON.stringify({ type: 'get_run', agentId, routine, ...(runId ? { runId } : {}) }));",
    ''],
  [APP, 'the record arriving is dispatched into this screen',
    "    case 'run': runArrived(d); break;\n",
    ''],
  // AIMED AT THE SUITE THAT CARRIES THE TEST. This one was first pointed at
  // the doors file, where nothing drives a late reply, and it reported green
  // by turning nothing red: a mutation aimed at the wrong suite is a proof
  // that cannot fail wearing the shape of one that can.
  [VIEW, 'a reply for another routine is not drawn on this screen',
    '  if (reply.agentId !== asked.agentId || reply.routine !== asked.routine) return;',
    '  if (!reply.run && !asked) return;'],
  // ===== THE COUNT OF REFUSED CARDS =====
  [COUNT_WRITER, 'Refused count: a refused card is never added to its run',
    '  run.refusedCards = (run.refusedCards || 0) + 1;',
    '  run.refusedCards = run.refusedCards || 0;'],
  [COUNT_WRITER, 'Refused count: the open record is not rewritten when a card is refused',
    '  run.refusedCards = (run.refusedCards || 0) + 1;\n  writeOpeningRecord(run);',
    '  run.refusedCards = (run.refusedCards || 0) + 1;'],
  [COUNT_WRITER, 'Refused count: an ended run is counted, and its record reopened',
    "  const run = typeof runId === 'string' ? liveRuns.get(runId) : null;\n  if (!run) return false;",
    "  const run = typeof runId === 'string' ? (liveRuns.get(runId) || { id: runId, dir: runsDir() }) : null;\n  if (!run) return false;"],
  [COUNT_WRITER, 'Refused count: an open record with none carries the field',
    "    filesReason: 'running',\n    // Only once there is one to count, so the record of a run with none is\n    // byte for byte what it was, and an older reader meets nothing new.\n    ...(run.refusedCards > 0 ? { refusedCards: run.refusedCards } : {}),",
    "    filesReason: 'running',\n    refusedCards: run.refusedCards,"],
  [COUNT_WRITER, 'Refused count: the closing write drops the count',
    '    ...(run.refusedCards > 0 ? { refusedCards: run.refusedCards } : {}),\n    files: observed.files,',
    '    files: observed.files,'],
  [COUNT_WRITER, 'Refused count: a run with none closes with the field',
    '    ...(run.refusedCards > 0 ? { refusedCards: run.refusedCards } : {}),\n    files: observed.files,',
    '    refusedCards: run.refusedCards,\n    files: observed.files,'],
  [COUNT_WIRING, 'Refused count: the server never hands the route the count',
    '  noteRefusedCard: (runId) => schedulerLib.noteRefusedCard(runId),',
    '  noteRefusedCard: () => false,'],
  [COUNT_ROUTE, 'Refused count: a card nobody answered is never counted',
    '              if (pending.countRefusal) pending.countRefusal();\n',
    ''],
  [COUNT_ROUTE, "Refused count: a conversation's card is counted too",
    '          ...(run ? { countRefusal: refusalCounter(run) } : {}),',
    '          countRefusal: refusalCounter(run || { id: convoId }),'],
  [COUNT_ROUTE, 'Refused count: a count that throws costs the answer',
    "    try { deps.noteRefusedCard(run.id); } catch (e) {\n      console.warn(`[Permission] Could not count a refused card for run ${run.id}: ${e && e.message ? e.message : e}`);\n    }",
    '    deps.noteRefusedCard(run.id);'],
  [COUNT_DENY, 'Refused count: a denied card is never counted',
    '      if (!allow && pending.countRefusal) pending.countRefusal();\n',
    ''],
  [COUNT_DENY, 'Refused count: an approval is counted as a refusal',
    '      if (!allow && pending.countRefusal) pending.countRefusal();',
    '      if (pending.countRefusal) pending.countRefusal();'],
  [COUNT_DENY, 'Refused count: a string "true" is counted as an approval',
    '      if (!allow && pending.countRefusal) pending.countRefusal();',
    '      if (msg.allow !== true && msg.allow !== \'true\' && pending.countRefusal) pending.countRefusal();'],
  // The count on the run screen.
  [MODEL, 'Refused count: the screen is never told the count',
    '      refused: found ? refusedWords(record.refusedCards) : null,',
    '      refused: null,'],
  [MODEL, 'Refused count: a run with none says nought were refused',
    "    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) return null;",
    "    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) return null;"],
  [MODEL, 'Refused count: a count that is not a whole number is said',
    "    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) return null;",
    '    if (!count) return null;'],
  [MODEL, 'Refused count: one card is said in the plural',
    '    return count === 1\n',
    '    return false\n'],
  [MODEL_VIEW, 'Refused count: an older record renders differently from one with none',
    "    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) return null;",
    '    if (count === undefined) return null;'],
  [VIEW, 'Refused count: the line is never drawn',
    '    + refused\n',
    ''],
  // ===== WHETHER A RUN USED THE SHELL =====
  [SHELL_READER, 'Shell use: the shell tool names removed from the reader',
    "const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);",
    'const SHELL_TOOLS = new Set([]);'],
  [SHELL_READER, 'Shell use: the sidechain shell scan removed',
    '      if (SHELL_TOOLS.has(block.name)) shell = true;\n',
    ''],
  [SHELL_RECORD, 'Shell use: the shell field dropped from endRunRecord',
    '    ...(observed.usedShell === true ? { usedShell: true } : {}),\n  });\n  // THE ONE PLACE A RUN STOPS BEING OPEN',
    '  });\n  // THE ONE PLACE A RUN STOPS BEING OPEN'],
  [SHELL_RECORD, 'Shell use: the shell field written on every record',
    '    ...(observed.usedShell === true ? { usedShell: true } : {}),\n  });\n  // THE ONE PLACE A RUN STOPS BEING OPEN',
    '    usedShell: observed.usedShell === true,\n  });\n  // THE ONE PLACE A RUN STOPS BEING OPEN'],
  [SHELL_RECORD, 'Shell use: the shell field dropped from the startup close',
    "        // From the same reader as the ending's, on the same terms.\n        ...(observed.usedShell === true ? { usedShell: true } : {}),\n",
    ''],
  // The note on the run screen, watched by the file that draws records
  // through the real render.
  [MODEL_VIEW, 'Shell use: the note drawn only on an empty list',
    '      shell: shell ? (record.files.length ? SHELL_USED_SOME : SHELL_USED_NONE) : null,',
    '      shell: shell && !record.files.length ? SHELL_USED_NONE : null,'],
  [MODEL_VIEW, 'Shell use: the note on an empty list replaced by the old sentence',
    '      shell: shell ? (record.files.length ? SHELL_USED_SOME : SHELL_USED_NONE) : null,',
    '      shell: shell ? (record.files.length ? SHELL_USED_SOME : NO_FILES_CHANGED) : null,'],
  [VIEW, 'Shell use: the note drawn on an unknown list',
    '      + `<p class="rd-unknown-why">${escText(files.reason)}</p></div>`;',
    '      + `<p class="rd-unknown-why">${escText(files.reason)}</p></div>`'
      + ' + (record && record.usedShell ? `<p class="rd-note" data-run-detail="shell-note">${escText(\'This run used the shell. '
      + 'Files written that way are not counted, so this list may be incomplete.\')}</p>` : \'\');'],
  // ===== WHICH RECORDED PATH OPENS A FILE =====
  // The matcher, watched by its case table.
  [MODEL, 'File links: the tree lookup removed, so any path under the root links',
    '    return listedFile(tree, full.slice(prefix.length));',
    '    return full.slice(prefix.length);'],
  [MODEL, 'File links: the remainder normalized before the lookup',
    '    return listedFile(tree, full.slice(prefix.length));',
    "    return listedFile(tree, full.slice(prefix.length).split('/')"
      + ".reduce((kept, s) => (s === '..' ? kept.slice(0, -1) : (s && s !== '.' ? [...kept, s] : kept)), []).join('/'));"],
  [MODEL, 'File links: the separator check removed',
    '    if (!full.startsWith(prefix)) return null;',
    '    if (!full.startsWith(slashes(root))) return null;'],
  [MODEL, 'File links: a suffix match in place of the root prefix',
    '    if (!full.startsWith(prefix)) return null;\n    return listedFile(tree, full.slice(prefix.length));',
    "    const flat = (ns) => ns.flatMap(n => (n && n.type === 'folder' ? flat(n.children || []) : (n && n.type === 'file' ? [n.path] : [])));\n"
      + '    return flat(tree).find(p => full.endsWith(`/${p}`)) || null;'],
  [MODEL, 'File links: a case-blind comparison',
    "      if (node.type === 'file' && node.path === wanted) return node.path;",
    "      if (node.type === 'file' && node.path.toLowerCase() === wanted.toLowerCase()) return node.path;"],
  [MODEL, 'File links: the Windows separator mapping removed',
    "    const slashes = (p) => (windows ? p.replace(/\\\\/g, '/') : p);",
    '    const slashes = (p) => p;'],
  // The link on the run screen, watched by the file that draws it.
  [VIEW, 'File links: the recorded string opened in place of the tree path',
    'data-path="${attrText(links[i])}"',
    'data-path="${attrText(entry.path)}"'],
  [VIEW, 'File links: the path written into an inline handler',
    ' onclick="runDetailOpenFile(this)">',
    " onclick=\"openWorkspaceFilePath('${attrText(links[i])}')\">"],
  [VIEW, 'File links: the click re-check removed',
    '  const listed = root && drawn ? treePathOf(`${root}/${drawn}`) : null;',
    '  const listed = drawn;'],
  [VIEW, 'File links: the tree redraw removed',
    '  if (JSON.stringify(links) !== drawnLinks) renderRunDetail();',
    ''],
  // A workspace opened through a symbolic link: the reply names the folder it
  // resolves to, and the screen matches that spelling for its own workspace.
  [MODEL, 'File links: only the first spelling of the root tried',
    '    for (const spelling of Array.isArray(root) ? root : [root]) {',
    '    for (const spelling of Array.isArray(root) ? root.slice(0, 1) : [root]) {'],
  [VIEW, 'File links: the resolved folder used for any workspace',
    '  return root && resolvedRoot.workspace === root ? [root, resolvedRoot.real] : root;',
    '  return root ? [root, resolvedRoot.real] : root;'],
  [VIEW, 'File links: the resolved folder used with no root known',
    '  return root && resolvedRoot.workspace === root ? [root, resolvedRoot.real] : root;',
    '  return resolvedRoot.workspace === root ? [root, resolvedRoot.real] : root;'],
  [HANDLER, 'File links: the resolved folder left out of the reply',
    '    ...workspaceSpellings(),\n',
    ''],
  [HANDLER, 'File links: a folder that cannot be resolved throws before the reply',
    '  try { workspaceRealPath = fs.realpathSync.native(workspace); } catch { workspaceRealPath = null; }',
    '  workspaceRealPath = fs.realpathSync.native(workspace);'],
  // The entries the reader reads: every entry read as a message here.
  [ENTRY_READER, 'Shell use: every transcript entry read as a message',
    '    if (!entry || !READ_ENTRY_TYPES.has(entry.type) || !entry.message) continue;',
    '    if (!entry || !entry.message) continue;'],
  // The link color left on :root alone, so body.light inherits the mix
  // computed there from the dark --accent-text and --text-1.
  [LINK_TOKEN, 'File links: --link-text declared only on the root',
    ':root, body.light {\n  --link-text:',
    ':root {\n  --link-text:'],
  // ===== STOP THIS RUN =====
  [VIEW, 'Stop: back on settings-btn-danger',
    '<button class="rd-stop" type="button" data-run-detail="stop" onclick="runDetailStop()">Stop this run</button>',
    '<button class="settings-btn-danger rd-stop" type="button" data-run-detail="stop" onclick="runDetailStop()">Stop this run</button>'],
  [STYLES, 'Stop: the focus rule removed',
    '.rd-stop:not(:disabled):hover, .rd-stop:focus-visible { background: color-mix(in srgb, var(--danger) 5%, var(--elevated)); '
      + 'color: var(--danger-text); border-color: var(--danger-text); }\n'
      + '.rd-stop:focus-visible { outline: 2px solid var(--accent-control); outline-offset: 2px; }\n',
    '.rd-stop:not(:disabled):hover { background: color-mix(in srgb, var(--danger) 5%, var(--elevated)); '
      + 'color: var(--danger-text); border-color: var(--danger-text); }\n'],
];

// The reporter is named explicitly rather than left to the default, which
// varies with whether stdout is a TTY.
const REPORTER = ['--test-reporter=spec', '--test-reporter-destination=stdout'];

async function redTests(suite) {
  let out = '';
  let failed = false;
  try {
    out = await runSuite('node', ['--test', ...REPORTER, suite], { cwd: ROOT });
  } catch (e) {
    if (e.didNotFinish) return { didNotFinish: e.didNotFinish };
    failed = true;
    out = (e.stdout || '') + (e.stderr || '');
  }
  const marker = out.indexOf('failing tests:');
  if (marker === -1) {
    if (!failed) return [];
    // A suite that failed with output this could not read has produced no
    // verdict: not red, not green, nothing. Refused as a named row rather
    // than thrown, so the report says which mutation was in flight instead
    // of a stack trace that names nothing. The spec reporter's format is
    // what this parses; if it changed, fix the parser rather than trusting
    // an empty result.
    return { unparsable: true };
  }
  const names = [];
  for (const line of out.slice(marker).split('\n')) {
    const m = /^✖ (.+?) \(\d/.exec(line.trim());
    if (m && !names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

async function run() {
  const targets = targetsFromRows(MUTATIONS);
  const session = beginMutationRun({ files: targets.map((target) => target.src) });
  const originals = new Map();
  for (const target of targets) originals.set(target, session.original(target.src));
  const results = [];
  try {
    for (const [target, label, guard, without] of rowsForShard(MUTATIONS)) {
      const original = originals.get(target);
      const matches = original.split(guard).length - 1;
      if (matches === 0) {
        results.push({ label, applied: false, red: [] });
        continue;
      }
      // A GUARD THAT MATCHES MORE THAN ONCE IS REFUSED RATHER THAN TAKING THE
      // FIRST. String.replace takes the first occurrence, so a search text
      // that also appears somewhere else quietly breaks the wrong code and
      // reports on whatever that turns red. Make the search text unique,
      // usually by including a neighbouring line.
      if (matches > 1) {
        results.push({ label, applied: false, ambiguous: matches, red: [] });
        continue;
      }
      fs.writeFileSync(target.src, original.replace(guard, without));
      const red = await redTests(target.suite);
      if (red && red.didNotFinish) results.push({ label, applied: true, didNotFinish: red.didNotFinish, output: suiteOutput(), red: [] });
      else results.push(red && red.unparsable
        ? { label, applied: true, unparsable: true, output: suiteOutput(), red: [] }
        : { label, applied: true, red });
      fs.writeFileSync(target.src, original);
    }
  } finally {
    session.finish();
  }
  return results;
}

function report(results, markdown) {
  let bad = 0;
  if (markdown) {
    console.log('| guard | tests that turned red |');
    console.log('| --- | --- |');
  }
  for (const r of results) {
    if (!r.applied) {
      bad++;
      const why = r.ambiguous
        ? `AMBIGUOUS: the guard text matches ${r.ambiguous} places`
        : 'THE GUARD TEXT WAS NOT FOUND';
      console.log(markdown ? `| ${r.label} | **${why}** |` : `  ${why}: ${r.label}`);
      continue;
    }
    if (r.didNotFinish) {
      bad++;
      const why = didNotFinishWhy(r.didNotFinish);
      console.log(markdown ? `| ${r.label} | **${why}** |` : `  ${why}: ${r.label}`);
      continue;
    }
    if (r.unparsable) {
      bad++;
      const why = 'NO VERDICT: the suite failed but its output could not be parsed, so nothing '
        + 'about this mutation is known; fix the reporter parsing rather than trusting a rerun';
      console.log(markdown ? `| ${r.label} | **${why}** |` : `  ${why}: ${r.label}`);
      continue;
    }
    if (r.red.length === 0) {
      bad++;
      console.log(markdown ? `| ${r.label} | **NOTHING TURNED RED** |` : `  NOTHING TURNED RED: ${r.label}`);
      continue;
    }
    console.log(markdown
      ? `| ${r.label} | ${r.red.join('<br>')} |`
      : `  ok  ${r.label}\n      red: ${r.red.join(', ')}`);
  }
  return bad;
}

function requireSaneTempRoot() {
  const verdict = preflight(os.tmpdir());
  if (verdict.ok) return;
  console.error(verdict.message);
  process.exit(NO_VERDICT);
}

if (require.main === module) {
  requireSaneTempRoot();
  // Check and stop. Exists so the test that proves this entry point runs the
  // preflight does not have to let a harness loose to prove it. The flag is
  // read after the check, so deleting the check still fails that test rather
  // than passing it.
  if (process.argv.includes('--preflight-only')) process.exit(0);
  run().then((results) => {
    const bad = report(results, process.argv.includes('--markdown'));
    if (bad) {
      console.error(`\n${bad} guard(s) could not be shown to be guarded. `
        + 'A mutation that turns nothing red is an unexecuted experiment.');
      process.exit(exitCodeFor(bad, results));
    }
  });
}

module.exports = { MUTATIONS, run };
