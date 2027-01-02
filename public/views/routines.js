'use strict';
// The routines list: every scheduled skill across the team, what happened to
// it last time, and when it runs next.
//
// WHAT THIS FILE DECIDES AND WHAT IT DOES NOT. Every word and every tone comes
// from public/routines-model.js, which has no DOM in it and can therefore be
// asserted line by line. This file turns that data into markup and wires the
// controls. The split is the same one the routine editor made, for the same
// reason: a copy rule written inline in a render is reachable only by a
// browser, and "the missed row names the cause rather than the routine"
// becomes a screenshot instead of a test.
//
// THE ONE THING IT DOES DECIDE is which of the two row shapes to draw. A
// routine with no completed run yet stays the single line revision 6 drew,
// with its next run on the meta line. A routine with a last-run fact gets the
// second line revision 7 added, which pairs that fact with the next-run time
// so neither is dropped to make room for the other.
//
// THE CLOCK AND THE ZONE ARE READ THROUGH THE GLOBAL, once per render, and
// passed down. A view that read the machine clock inside every row could only
// be tested near the times it happened to run, and this project found seven
// tests yesterday whose result depended on the box underneath them.
//
// The same UMD pattern as views/skills.js: node-requireable, window-attached,
// and republished on the root because the generated onclick handlers and the
// WebSocket dispatch reach these by name.
(/** @param {any} root @param {() => object} factory */ function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.RundockRoutinesView = factory();
    Object.assign(root, root.RundockRoutinesView);
  }
}(typeof self !== 'undefined' ? self : this, function () {

// The colour rule, reached off the global at call time. See
// public/agent-colour.js: escaping stops a value ending its style attribute
// and does nothing about one that stays inside it and is still CSS. Fails
// CLOSED to the fallback when the module is absent.
function agentColour(value, fallback) {
  const safe = fallback === undefined ? 'var(--accent)' : fallback;
  return typeof RundockAgentColour !== 'undefined'
    ? RundockAgentColour.safeColour(value, safe) : safe;
}

// Which routine the reader has asked to delete, BY IDENTITY: the agent that
// declares it, its name, and which of that agent's routines of that name it
// is. Held here rather than on the element because a routine's name is
// user-written text and an identifier built out of it has to be escaped into
// an attribute, unescaped out of one, and matched again on the server.
//
// IT WAS A POSITION, AND A POSITION IS NOT AN IDENTITY once the list this
// indexes into can change under an open confirmation. It can: the panel
// filters it by scope, so pressing a scope row while a confirmation is open
// re-resolved that index against a different set of routines. The
// confirmation went on naming the routine the reader pressed Delete on while
// the server was told to remove whatever had moved into that position. A
// confirmation that names one thing and acts on another is worse than no
// confirmation, because the dialogue is specific and wrong.
//
// This is the same triple the delete message carries and the same one the
// namesake ruling settled on, so the thing being confirmed, the thing being
// drawn and the thing being sent are one value rather than three that agree
// while nothing moves.
let pendingDelete = null;

// What the server said when it refused the last pause or delete, or null.
//
// IT IS HELD HERE BECAUSE THIS IS THE SCREEN THAT ASKED. A refused action used
// to answer on the save road, which posts to the conversation transcript and
// calls the editor's save-failure callback, so the reader pressed a control on
// this list and the only reply appeared somewhere else. An answer belongs to
// the surface the question was asked on.
let pendingProblem = null;
// The raw words of a system error behind that refusal, for its Details, or
// null. Shown only beside pendingProblem, so it never outlives it.
let pendingProblemDetail = null;
// What the server said when a change to the switch that turns routines off on
// this computer could not be saved, and its raw words for Details, or null.
// Held apart from pendingProblem because it answers the switch, not a row.
let hereProblem = null;
let hereProblemDetail = null;
// The state the switch showed, and the workspace it was for, when that save
// failed. A roster that arrives with either changed answers the question the
// failure was about (another window made the change, or this one moved
// workspace), so the line is dropped rather than left describing a switch
// that no longer looks that way.
let hereProblemFor = null;

// The "Details" control under a failure's plain sentence: the raw words of a
// system error (public/readable-error.js), or nothing when there are none.
// Read at call time off the global, or required under Node.
function errorDetailsHtml(detail) {
  const readableError = (typeof RundockReadableError !== 'undefined') ? RundockReadableError
    : (typeof require === 'function' ? require('../readable-error.js') : null);
  return readableError ? readableError.detailsHtml(detail) : '';
}

// THE SCOPE IS NOT HELD HERE. It belongs to the panel that draws the scope
// rows, because that panel decides which agents are offered at all and drops a
// selection the moment it stops drawing the row carrying it. Two branches each
// grew a scope of their own and a merge that kept both would filter this list
// twice against two values that agree only while nothing moves. There is one,
// it is read through routinesScopeAgentId(), and the way in sets it through
// setRoutinesScope().

// The clock, taken from the global so a test can supply one. Undeclared
// identifiers are safe under typeof, so this works when the module is
// required in node with no global at all.
function routinesClock() {
  return typeof routinesNow === 'function' ? routinesNow() : new Date();
}

/**
 * The workspace the server's scheduler is serving: a path, `null` for none, or
 * `undefined` when this window has not been told.
 *
 * NOT `currentWorkspacePath`, and the difference is the whole of what this
 * list gets right. That one is the workspace this WINDOW asked to open, and
 * another window can move the server out from under it. This one is written
 * only from values the server produced, which is the same string that travels
 * beside a roster, so the comparison below is between two copies of one value.
 *
 * THE THREE STATES ARE PASSED THROUGH RATHER THAN FLATTENED. Never having been
 * told is not the same as having been told nothing is served, and a read that
 * turned both into `null` would make a workspace that has gone look exactly
 * like a window that has heard nothing.
 *
 * Read through typeof for the same reason the clock is: this file is required
 * in node with no global at all, and an undeclared identifier throws where a
 * typeof does not.
 */
function routinesServingWorkspace() {
  if (typeof servingWorkspacePath === 'undefined') return undefined;
  return typeof servingWorkspacePath === 'string' && servingWorkspacePath ? servingWorkspacePath : null;
}

/**
 * The workspace the routines being listed were read out of.
 *
 * ONE VALUE FOR THE WHOLE ROSTER, because a roster is only ever read from one
 * workspace, and it arrives on the same message as the rows. Read off the
 * global the shell records it in rather than walked out of the rows
 * themselves: one fact travelling by one channel, so the header and the rows
 * cannot end up describing different workspaces.
 */
function routinesRosterWorkspace() {
  return typeof rosterWorkspacePath === 'string' && rosterWorkspacePath ? rosterWorkspacePath : null;
}

/**
 * Whether routines are off on this computer for the workspace the roster was
 * read from, and this computer's name: the server's answer, carried on the
 * roster, or null when this window has not been told. NEVER THE WINDOW'S OWN:
 * the scheduler reads the record, so the switch draws what the record says.
 */
function routinesHereState() {
  return typeof rosterRoutinesHere !== 'undefined' && rosterRoutinesHere && typeof rosterRoutinesHere === 'object'
    ? rosterRoutinesHere : null;
}

function routinesOffHere() {
  const here = routinesHereState();
  return !!(here && here.off === true);
}

/**
 * This window's own time zone, which is NOT the zone a routine fires in.
 *
 * The server reads every schedule on its own clock (routinesServerZone below),
 * and this window can be on another computer in another zone. The row is
 * handed both, so it can tell when they differ and say the server's.
 */
function routinesZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch (e) {
    // A runtime with no zone database says nothing rather than guessing one.
    return null;
  }
}

/** The zone the server reported beside its last roster, or null when it reported none. */
function routinesServerZone() {
  return typeof serverZone === 'string' && serverZone ? serverZone : null;
}

function routinesModel() {
  return typeof RundockRoutinesModel !== 'undefined' ? RundockRoutinesModel : null;
}

/**
 * Every routine on the team, flattened, with the agent that declares it and
 * WHICH OF THAT AGENT'S ROUTINES OF THAT NAME IT IS.
 *
 * NOTHING MAKES A ROUTINE NAME UNIQUE WITHIN A FILE, and the writer counts
 * namesakes deliberately so a second can be created through this interface. A
 * name alone therefore does not identify a routine, and a delete that sent one
 * would act on the first block of that name whatever the reader pointed at.
 * That is worse than an unlabelled delete: the confirmation names one routine
 * and the server removes another, so the dialogue is specific and wrong.
 *
 * The count runs in roster order, which is file order, so the nth namesake
 * here is the nth block in the file.
 *
 * AND THE COUNT IS TAKEN BEFORE EITHER THE SCOPE OR THE ORDER IS APPLIED,
 * which is why the three steps are in this order rather than folded together.
 * The occurrence a delete is addressed by is a position in the FILE, not a
 * position in whatever subset the panel is showing and not a position in the
 * order a reader sees. Counting after the filter or the sort would send the
 * server the row's position on screen wearing the name of its position in the
 * file, and the confirmation would name one routine while the server removed
 * another.
 *
 * WHICH SCOPE IS THE PANEL'S DECISION and it is read rather than kept, so
 * there is one scope on the screen rather than two that agree until one of the
 * two surfaces is redrawn on its own.
 *
 * THE ORDER ITSELF IS THE MODEL'S DECISION, not this file's, for the same
 * reason every word on a row is: a rule written inline in a flatten is
 * reachable only by a browser. It runs last, over whatever the scope left,
 * because a filtered list still has to read soonest first.
 */
function allRoutines() {
  const out = [];
  const roster = typeof agents !== 'undefined' && agents ? agents : [];
  for (const agent of roster) {
    if (!agent.routines) continue;
    const seen = {};
    for (const routine of agent.routines) {
      const occurrence = seen[routine.name] || 0;
      seen[routine.name] = occurrence + 1;
      out.push({ routine, agent, occurrence });
    }
  }
  const scope = typeof routinesScopeAgentId === 'function' ? routinesScopeAgentId() : null;
  const scoped = scope ? out.filter(entry => entry.agent.id === scope) : out;
  return routinesModel().orderByNextRun(scoped, entry => entry.routine);
}

const ICONS = {
  pause: '<path d="M10 4H7v16h3z"/><path d="M17 4h-3v16h3z"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  trash: '<polyline points="3 6 5 6 21 6"/>'
    + '<path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  // A pencil, drawn on the same 24 grid at the same stroke weight as the three
  // above, so the row reads as one set of controls rather than as two borrowed
  // from different places.
  pencil: '<path d="M12 20h9"/>'
    + '<path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
};

function iconSvg(paths) {
  return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"'
    + ` stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

// One control in the row's action group. `opts.disabled` is DISABLED RATHER
// THAN HIDDEN, so the group never reflows between states.

function iconButton(action, label, paths, onclick, danger, opts) {
  const o = opts || {};
  return `<button class="icon-btn${danger ? ' danger' : ''}${o.className ? ` ${o.className}` : ''}" type="button" title="${label}"`
    + ` aria-label="${label}" data-routines-action="${action}" onclick="${onclick}"${o.disabled ? ' disabled' : ''}>`
    + `${iconSvg(paths)}</button>`;
}

/**
 * The one control that both sets and clears `paused`: a switch. Pause used
 * to be a pair of action buttons sharing the play triangle, so paused-ness
 * was discoverable only by noticing which icon was showing. Paused is a
 * STATE where Run is a one-shot act, so: off, the pause glyph in the action
 * group; on, the labelled way back beside the word Paused. Either way the
 * only sender of set_routine_paused, and never wearing the play glyph.
 */
function pauseSwitch(index, paused) {
  const words = routinesModel().PAUSED_WORDS;
  return paused
    ? `<button class="rr-resume-quiet rr-pause-switch" type="button" role="switch" aria-checked="true"`
      + ` aria-label="${esc(words.self)}" data-routines-action="resume" onclick="routinesSetPaused(${index}, false)">${esc(words.selfAction)}</button>`
    : `<button class="icon-btn rr-pause-switch" type="button" role="switch" aria-checked="false" title="Pause"`
      + ` aria-label="Pause" data-routines-action="pause" onclick="routinesSetPaused(${index}, true)">${iconSvg(ICONS.pause)}</button>`;
}

/**
 * The skill a routine names, or nothing.
 *
 * A ROUTINE CAN NAME A SKILL THAT NO LONGER EXISTS. The routine is written
 * into an agent's file and the skill is declared somewhere else entirely, so
 * deleting the skill leaves the routine naming it. That is not a broken row:
 * the routine is still real and still scheduled, so it keeps its sentence and
 * loses only the link.
 *
 * The list is read through the same global the empty state reads, and an
 * unarrived list resolves nothing rather than guessing, so the sentence is
 * plain for the beat before the reply lands and reachable after it.
 */
function routineSkill(name) {
  const list = typeof skills !== 'undefined' && skills ? skills : [];
  return list.filter(s => s && s.name === name)[0] || null;
}

/**
 * The row's sentence, with the skill name reachable where the skill exists.
 *
 * THE NAME IS PUT IN ITS OWN ELEMENT RATHER THAN FOUND AGAIN IN THE MARKUP.
 * The model hands over the sentence in pieces, each escaped on its own, so a
 * routine called `<img onerror=...>` or one whose name happens to read like
 * the rest of the sentence cannot reach the page as anything but text.
 *
 * ONLY THE NAME IS THE LINK. The schedule is a fact about the routine and
 * leads nowhere, and underlining the whole sentence would say the row itself
 * is a destination, which it is not.
 *
 * THE HANDLER TRAVELS BY POSITION, like every other control on this row and
 * for the same reason: a skill id is user-adjacent text and an identifier
 * built out of it has to be escaped into an attribute and unescaped out again.
 */
function sentenceHtml(row, fallbackName, index, withActions) {
  if (!row.parts) return esc(row.sentence || fallbackName);
  // The delete confirmation draws a row to say which routine is about to go.
  // It offers nothing, and a link is an offer.
  if (!withActions) return esc(row.sentence);
  if (!routineSkill(row.parts.name)) return esc(row.sentence);
  return esc(row.parts.lead)
    + `<button class="rr-skill-link" type="button" data-routines-action="open-skill"`
    + ` onclick="routinesOpenSkill(${index})">${esc(row.parts.name)}</button>`;
}

// What a routine's row is drawn from. The notice that it is failing reads the
// same, so the two agree on when it next runs.
function rowInput({ routine: r, agent: a }) {
  return {
    name: r.name,
    schedule: r.schedule,
    agentName: a.displayName || a.name,
    runOn: r.runOn,
    // The moment the run BEGAN, computed by the server. Deliberately not
    // r.state.lastRun, which is when a finished run ENDED.
    lastStart: r.lastStart,
    lastRunStatus: r.state ? r.state.status : null,
    // Its failures in a row, kept here when its notice has been dismissed.
    streak: typeof rosterFailing === 'undefined' ? null
      : rosterFailing.find((f) => f.agentId === a.id && f.routine === r.name),
    lastSlot: r.lastSlot,
    missedSlot: r.missedSlot,
    nextRun: r.nextRun,
    paused: !!r.paused,
    // PASSED AS THE FILE ANSWERED IT, not coerced. The model reads an explicit
    // false and nothing else, so a roster that did not carry the field must
    // arrive here as undefined rather than as a routine somebody switched off.
    enabled: r.enabled,
    // The scheduler's own verdict on this routine's schedule, carried on the
    // roster. Passed through untouched: a client that decided this for itself
    // would be a second copy of a grammar that lives beside the tick.
    scheduleReadable: r.scheduleReadable,
    // And its reading of a hand-typed day 29 to 31, for the notice's body.
    unreadableMonthDay: r.unreadableMonthDay,
    // Which form the scheduler reads it as, so a monthly row names dates.
    scheduleKind: r.scheduleKind,
    // THE SCHEDULER'S OWN REFUSAL, published beside the roster by the same
    // enrichment that stamps scheduleReadable, and passed through untouched
    // for the same reason: the row's offer promises what the tick would do,
    // and the tick's own answer is the only copy of that which cannot drift.
    refusal: r.refusal,
    // Whether anybody ever approved it, published beside the refusal, so an
    // approval refusal says "waiting" or "changed" truthfully.
    approvedBefore: r.approvedBefore,
    // Whether a run of it is going, stamped beside the refusal and passed
    // through for the same reason: the row derives it from nothing else.
    running: r.running,
    // WHAT THE ROUTINE SAYS TO DO, passed as the file answered it. The model
    // asks whether there is anything there at all, which the tick's own gate
    // also asks: a routine with nothing to send is refused rather than run,
    // and this is what lets the row say so.
    prompt: r.prompt,
    // The workspace this routine was read out of, and the one the server is
    // serving. Both are the server's own value, compared by the model rather
    // than assumed equal here.
    workspace: r.workspace,
    servingWorkspace: routinesServingWorkspace(),
    now: routinesClock(),
    zone: routinesZone(),
    // Routines off on this computer, for this workspace: the row says so
    // where its next run would be.
    offHere: routinesOffHere(),
    serverZone: routinesServerZone(),
  };
}

/**
 * One row, in whichever of the two shapes its history earns.
 *
 * `withActions` is false in the delete confirmation, where the row is there to
 * say which routine is about to go rather than to offer anything.
 */
function rowHtml(entry, index, withActions) {
  const model = routinesModel();
  const r = entry.routine;
  const a = entry.agent;
  const row = model.row(rowInput(entry));
  // A schedule the editor never offered has no plain words. The routine is
  // still real and still listed, so it reads as its own name rather than as a
  // sentence the product cannot actually assemble.
  const sentence = sentenceHtml(row, r.name, index, withActions);
  const sep = '<span class="sep">&middot;</span>';
  const selfPaused = row.pausedState && row.pausedState.kind === 'self';
  // A PAUSED ROUTINE SAYS SO WHERE ITS NEXT RUN WOULD BE, with the way back
  // beside the word. Withheld on the delete confirmation, like every control.
  // Off on this computer reads as a pause does, with the dot and without the
  // way back: that is the switch above the list.
  const dotted = (label) => `<span class="${label.className} rr-paused-label"><span class="rr-paused-dot"></span>${esc(label.text)}</span>`;
  const nextRun = row.nextRun
    ? (selfPaused
      ? dotted(row.nextRun) + (withActions ? `${sep}${pauseSwitch(index, true)}` : '')
      : (row.nextRun.off ? dotted(row.nextRun) : `<span class="${row.nextRun.className}">${esc(row.nextRun.text)}</span>`))
    : '';

  let meta = esc(row.meta || '');
  if (row.runsOn) meta += `${sep}${esc(row.runsOn)}`;
  // Revision 6's shape: with nothing to say about a last run, next-run stays
  // on the meta line and the row is one line tall.
  if (!row.status && nextRun) meta += `${sep}${nextRun}`;

  let body = `<div class="rr-sentence">${sentence}</div><div class="rr-meta">${meta}</div>`;
  // A ROUTINE THAT WILL NEVER FIRE SAYS SO, on its own line and in its own
  // tone, because it is the only state on this list that is a fault in the
  // routine rather than a fact about its history. It is drawn on the delete
  // confirmation too, unlike the controls: somebody about to remove a routine
  // is entitled to know it was never going to run.
  if (row.scheduleProblem) {
    body += '<div class="rr-meta rr-problem-line"><span class="schedule-problem">'
      + `<span class="schedule-problem-lead">${esc(row.scheduleProblem.lead)}</span> `
      + `<span class="schedule-problem-body">${esc(row.scheduleProblem.body)}</span>`
      + '</span></div>';
  }
  // AND THE OTHER FAULT OF THE SAME KIND: a routine that says when it runs and
  // never says what to do. Drawn on its own line and in the same tone, because
  // it is the same class of thing to a reader: a routine that will not run
  // until somebody edits the file. Kept separate from the schedule fault
  // rather than folded into one line, because a routine can carry both and
  // each names a different thing to fix. Drawn on the delete confirmation too,
  // for the reason the schedule fault is.
  if (row.promptProblem) {
    body += '<div class="rr-meta rr-problem-line">'
      + `<span class="prompt-problem">${esc(row.promptProblem.text)}</span>`
      + '</div>';
  }
  // A ROUTINE NOTHING IS SERVING SAYS WHERE RUNDOCK WENT. Drawn on its own
  // line and toned unlike the schedule fault above: nothing about the routine
  // is wrong, so it takes the quiet tone the missed row uses rather than the
  // danger one. Drawn on the delete confirmation too, for the same reason the
  // schedule fault is: somebody about to remove a routine is entitled to know
  // it was not running.
  if (row.workspaceNote) {
    body += '<div class="rr-meta rr-note-line">'
      + `<span class="workspace-note">${esc(row.workspaceNote.text)}</span>`
      + '</div>';
  }
  // THE ROW FOR A ROUTINE NOBODY HAS TURNED ON YET. It takes the next-run
  // line's place rather than sitting beside it, because the model returns no
  // next run for this state: a routine that will not run must not advertise
  // when it will. Withheld on the delete confirmation, like every other
  // control there: that surface is a question, not a list.
  //
  // The model withholds the offer entirely on a row where something else also
  // stops the routine, so this never draws a control whose consequence the row
  // cannot state truthfully.
  if (row.offer && withActions) {
    body += '<div class="rr-meta rr-offer-line">'
      + `<span class="rr-offer-text">${esc(row.offer.text)}</span>`
      + `<button class="btn-link rr-enable" type="button" data-routines-action="enable"`
      + ` onclick="routinesSetEnabled(${index}, true)">${esc(row.offer.label)}</button>`
      + '</div>';
  }
  // A PLAN WHOSE CONSENT WAS WITHDRAWN RENDERS AS PAUSED, in its own tone and
  // words, so it cannot be mistaken for a pause the reader applied and be
  // resumed reflexively. The one action is the existing approve message.
  if (row.pausedState && row.pausedState.kind === 'consent' && withActions) {
    body += '<div class="rr-meta rr-consent-line">'
      + `<span class="rr-consent-text">${esc(row.pausedState.text)}</span>`
      + `<button class="rr-resume-btn" type="button" data-routines-action="approve"`
      + ` onclick="routinesApprovePlan(${index})">${esc(row.pausedState.label)}</button>`
      + '</div>';
  }
  // A run in progress, checked before the three-tone line below and instead
  // of it: outcomeOf (routines-model.js) deliberately answers `null` while
  // `lastRunStatus` is 'running', because "on time / ran late / missed /
  // failed" are all verdicts on a run that has ENDED, and this one has not.
  // That withholding is right for the model; it is not a reason for the row
  // to say nothing. Before this, the row went blank for exactly as long as a
  // run was in progress, including "View last run", which is the one control
  // that would have let a reader reach it. See run-detail-model.js's
  // 'running' state ("Still going"), built and unreachable until this line.
  // Read off the model, which reads the roster's in-flight fact: a pressed
  // run leaves the state slot alone.
  if (row.live) {
    body += '<div class="rr-meta rr-run-line">'
      + `<span class="run-status live">${esc(row.live.text)}</span>`
      + (withActions
        ? `${sep}<button class="btn-link rr-view-run" type="button" data-routines-action="view-run"`
          + ` onclick="routinesViewLastRun(${index})">View run</button>`
        : '')
      + '</div>';
  } else if (row.status) {
    body += '<div class="rr-meta rr-run-line">'
      + `<span class="run-status ${row.status.tone}">${esc(row.status.text)}</span>`
      + (nextRun ? `${sep}${nextRun}` : '')
      // THE WAY INTO THE RUN'S OWN RECORD, and it sits here rather than on the
      // row as a whole because this is the line that carries the last-run
      // fact: the reader who wants to know more is already looking at it.
      //
      // Only where there is a last run to open. A routine that has never run
      // has no record, and an entry point onto nothing is worse than none.
      // Withheld on the delete confirmation for the same reason the pause and
      // delete controls are: that surface is a question, not a list.
      + (withActions
        ? `${sep}<button class="btn-link rr-view-run" type="button" data-routines-action="view-run"`
          + ` onclick="routinesViewLastRun(${index})">View last run</button>`
        : '')
      + '</div>';
  }

  let actions = '';
  if (withActions) {
    actions = '<div class="rr-actions">';
    // RUN FIRST: the control reached for most while a routine is being set
    // up. On every row, paused, unapproved or switched off included, because
    // those hold the tick and a press is not the tick. Disabled, never
    // hidden, while a run is in flight.
    actions += iconButton('run', row.run.label, ICONS.play, `routinesRunNow(${index})`, false,
      { disabled: row.run.disabled, className: 'run' });
    // The pause switch, off, sits beside Run; on, it is in the body beside
    // Paused. A consent-paused row carries neither: its one action is the
    // sentence's.
    if (!row.pausedState) actions += pauseSwitch(index, false);
    // Edit keeps the gap between the state controls and Delete. Delete stays
    // last, where the destructive one belongs.
    //
    // OFFERED ON EVERY ROW, INCLUDING ONES WHOSE SCHEDULE THIS EDITOR CANNOT
    // SHOW. That case is exactly where the control is worth most: a routine
    // written by hand for a cadence the scheduler never reads is one that fires
    // nothing, and this is the way to fix it. The editor says so when it opens
    // rather than the row hiding the way in, because a control that is silently
    // absent teaches nothing.
    actions += iconButton('edit', 'Edit schedule', ICONS.pencil, `routinesEditSchedule(${index})`, false);
    actions += iconButton('delete', 'Delete', ICONS.trash, `routinesAskDelete(${index})`, true);
    actions += '</div>';
  }

  // Two paused states, two classes: the reader's pause dims, a withdrawn
  // consent keeps full weight and takes the attention ring.
  const pausedClass = r.paused ? ' paused' : (row.pausedState ? ' paused-consent' : '');
  return `<div class="routine-row${pausedClass}">`
    // An agent with no colour of its own falls back to the idle token rather
    // than to a literal, so the one place that value is written stays the one
    // place it is written.
    + `<div class="avatar sm" style="background:${agentColour(a.colour, 'var(--idle)')}">${esc(a.icon || '')}</div>`
    + `<div class="rr-body">${body}</div>${actions}</div>`;
}

// The glyph this surface is known by: the clock the rail already draws for
// Routines, so the entry and the page it opens are recognisably the same
// place. Written here in the same box the Skills pane uses for its bolt, which
// is what makes the two views one component rather than two that resemble each
// other.
const CLOCK_SVG = '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" stroke="none">'
  + '<path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 5v4.4l3.3 2a1 1 0 1 1-1 1.7l-3.8-2.3a1 1 0'
  + ' 0 1-.5-.9V7a1 1 0 0 1 2 0z"/></svg>';

/**
 * The agent this list is scoped to, said as a reader would say it, or nothing.
 *
 * ONE SCOPE, READ THROUGH THE ONE ACCESSOR. This asks `routinesScopeAgentId()`
 * because the list above asks it: a subtitle resolved from a second notion of
 * scope would agree with the rows only until one of the two surfaces was
 * redrawn on its own, and a filtered list under an unfiltered sentence reads
 * as a list that has lost rows. That is the exact reading the subtitle exists
 * to prevent, so it must not be the thing the subtitle causes.
 *
 * The NAME is resolved from the roster rather than stored beside the id, so a
 * rename reaches the sentence on the next broadcast without anything here
 * holding a stale copy of it. An id that matches no agent says nothing, which
 * leaves the unscoped sentence: better a true general sentence than a
 * specific one with a hole in it.
 */
function routinesScopeName() {
  const scope = typeof routinesScopeAgentId === 'function' ? routinesScopeAgentId() : null;
  if (!scope) return null;
  const roster = typeof agents !== 'undefined' && agents ? agents : [];
  const agent = roster.filter(a => a && a.id === scope)[0];
  return agent ? (agent.displayName || agent.name || null) : null;
}

/**
 * The header, which is the skills view's header with a clock in it.
 *
 * THE COMPONENT IS THE POINT OF THIS, and the type size is not. The heading
 * this replaced was `.settings-section-title`, borrowed from Settings, and it
 * is already `var(--title)` at weight 700, exactly as `.profile-name` is. So
 * nothing here changes a size. What changes is that a view which LISTS things
 * now heads itself the way every other view that lists things does, instead of
 * the way the view that CONFIGURES things does.
 *
 * `subtitle` is passed in rather than resolved here because the list header
 * and the empty pane's header are the same call with a different argument:
 * the list passes its scoped sentence, and the empty pane passes nothing,
 * because its state line lives in the box below rather than in the header.
 */
function headerHtml(subtitle, workspace, below) {
  const model = routinesModel();
  let h = '<div class="profile-header">'
    + `<div class="profile-avatar skill-avatar">${CLOCK_SVG}</div>`
    + `<div><div class="profile-name">${esc(model.LEAD.title)}</div></div>`
    + '</div>';
  // THE SENTENCE IS A SIBLING OF THE HEADER, NOT A CHILD OF IT, the same
  // split views/skills.js's selectSkill() draws between .profile-header (icon
  // plus name only) and .profile-desc (a full-width block below it). Nested
  // inside the header's text column, the subtitle and the workspace line had
  // no width of their own to wrap against: they took whatever the column
  // happened to leave once the icon and its gap were spent, which on a
  // two-line fact (scope plus workspace) read as the icon shrinking rather
  // than the text running long. A sibling block spans the panel's own width
  // instead, which is the width these sentences were always meant to wrap
  // against.
  if (subtitle || workspace) {
    h += '<div class="routines-header-desc">'
      + (subtitle ? `<div class="routines-subtitle">${esc(subtitle)}</div>` : '')
      + (workspace ? `<div class="routines-workspace" data-routines-workspace>${esc(workspace)}</div>` : '')
      + '</div>';
  }
  // The switch for this computer, under the header text on the list.
  if (below) h += below;
  // On the header rather than in one of the three branches below, so the
  // refusal is on the page whichever state the list is in when it arrives.
  if (pendingProblem) {
    h += `<p class="routines-problem" role="alert" data-routines-problem>${esc(pendingProblem)}</p>`;
    h += errorDetailsHtml(pendingProblemDetail);
  }
  return h;
}

/**
 * The header a list of routines carries, scoped or not.
 *
 * WHOSE ROUTINES THESE ARE, ON THE HEADER RATHER THAN ON EACH ROW. It is one
 * fact about the whole list, and a reader with three workspaces otherwise has
 * to read it off the window.
 *
 * ON THE LIST AND NOT ON THE EMPTY PANE, which is the one caller that passes
 * no subtitle. "These are the routines in Ledger" above "No routines yet"
 * describes a list that is not there, and the empty pane's whole shape is one
 * box carrying what is true and what to do about it.
 */
function listHeaderHtml() {
  const head = routinesModel().header({
    agentName: routinesScopeName(),
    offHere: routinesOffHere(),
    workspace: routinesRosterWorkspace(),
    servingWorkspace: routinesServingWorkspace(),
  });
  return headerHtml(head.subtitle, head.workspace, hereHtml());
}

// A laptop, on the 24 grid the row's controls use. Decorative: the row's
// title says what it is.
const LAPTOP_SVG = '<svg class="routines-here-icon" viewBox="0 0 24 24" width="20" height="20" fill="none"'
  + ' stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2 19h20"/></svg>';

/**
 * THE SWITCH THAT TURNS ROUTINES OFF ON THIS COMPUTER, for this workspace.
 *
 * A native checkbox with the switch role, so Tab reaches it, Space toggles it
 * and a screen reader announces its name and whether it is on. Its words come
 * from the model. Drawn from the server's answer only, and nothing until that
 * answer arrives: a switch drawn from a guess would claim a state nobody read.
 *
 * PRESSING IT DOES NOT MOVE IT. The press is a request: the server writes the
 * record and tells every window, and the switch moves when that answer is
 * drawn. A save that fails leaves it where it was, with the reason under it.
 */
function hereHtml() {
  if (hereProblemFor && (hereProblemFor.off !== routinesOffHere() || hereProblemFor.workspace !== routinesRosterWorkspace())) {
    hereProblem = null;
    hereProblemDetail = null;
    hereProblemFor = null;
  }
  const view = routinesModel().hereSwitch({ workspace: routinesRosterWorkspace(), here: routinesHereState() });
  if (!view) return '';
  let h = `<div class="routines-here${view.off ? ' off' : ''}" data-routines-here>`
    + LAPTOP_SVG
    + '<div class="routines-here-text">'
    + `<b class="routines-here-title">${esc(view.title)}</b>`
    + `<span class="routines-here-hint" id="routines-here-hint">${esc(view.hint)}</span>`
    + '</div>'
    + '<label class="routines-here-switch">'
    + `<span class="routines-here-word" aria-hidden="true">${esc(view.word)}</span>`
    + `<input type="checkbox" role="switch" class="rui-toggle" aria-label="${esc(view.label)}"`
    + ` aria-describedby="routines-here-hint" data-routines-action="here"${view.off ? '' : ' checked'}`
    + ' onclick="routinesSetHere(event)">'
    + '</label></div>';
  if (hereProblem) {
    h += `<p class="routines-problem" role="alert" data-routines-here-problem>${esc(hereProblem)}</p>`;
    h += errorDetailsHtml(hereProblemDetail);
  }
  return h;
}

/**
 * The switch was pressed: ask the server to turn routines on or off here.
 * The default is prevented, so the switch moves only when the server's answer
 * arrives on the roster. The workspace travels with the request, so a window
 * left on another workspace's list cannot change the one now open.
 */
function routinesSetHere(event) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  const here = routinesHereState();
  const workspace = routinesRosterWorkspace();
  if (!here || !workspace || typeof ws === 'undefined' || !ws) return;
  hereProblem = null;
  hereProblemDetail = null;
  hereProblemFor = null;
  ws.send(JSON.stringify({ type: 'set_routines_here', on: here.off === true, workspace }));
}

/**
 * The server could not save a change to the switch. The switch stays as the
 * record has it, and a short line under it says the change did not happen,
 * with the server's reason behind Details.
 */
function routinesHereFailed(reply) {
  hereProblem = routinesModel().hereProblem(!!(reply && reply.on === false));
  hereProblemDetail = reply && typeof reply.detail === 'string' && reply.detail ? reply.detail : null;
  hereProblemFor = { off: routinesOffHere(), workspace: routinesRosterWorkspace() };
  renderRoutines();
}

// The one thing each variant offers, and where pressing it goes. Held as a
// table rather than as a branch in the template, so a variant added later has
// to name its handler here rather than growing a third ternary inside markup.
//
// `add` opens the picker that spans every agent's skills and names which agent
// runs each one. `build-skill` opens a conversation with the guide, which is
// what the routine editor's own zero-skills offer already does.
//
// NEITHER CARRIES AN ARROW. No other call to action in the app does, so a
// control decorated differently from every other control of its kind would
// read as a different kind of control.
const EMPTY_ACTIONS = {
  'add-routine': { marker: 'add', onclick: 'addRoutine()' },
  'build-skill': { marker: 'build-skill', onclick: 'routineEditorBuildSkill()' },
};

// Whether the skill list has arrived. NOT the same as it being empty: an empty
// list before the reply lands looks exactly like a workspace with nothing to
// schedule, and only one of those two states is an offer. The routine editor
// carries the same guard, and the two must not disagree.
function skillsHaveArrived() {
  return typeof skillsLoaded === 'undefined' || skillsLoaded;
}

function emptyHtml() {
  const model = routinesModel();
  // WHICH VARIANT IS THE MODEL'S DECISION, not this file's. All this does is
  // hand it what the shell knows: the skills, whether they have arrived, and
  // whether there is a guide to fulfil an offer that names one.
  const guide = typeof getGuide === 'function' ? getGuide() : null;
  const state = model.emptyState({
    skills: typeof skills !== 'undefined' && skills ? skills : [],
    loading: !skillsHaveArrived(),
    // The name rather than a flag, for the same reason the Skills pane passes
    // one: the offer belongs to a named agent, and a workspace with none takes
    // the next step that names no agent at all.
    guideName: guide ? (guide.displayName || guide.name || null) : null,
  });
  const action = state.actionKind ? EMPTY_ACTIONS[state.actionKind] : null;

  // THE STATE LINE IS IN THE BOX, WITH THE ACTION IT BELONGS BESIDE. It used
  // to be the header's subtitle, so the pane read as a loose sentence sitting
  // above a card rather than as one thing. The header carries the title only
  // now; the box carries the whole message, what is true and what to do about
  // it, in one place.
  // THE SWITCH IS HERE TOO. A workspace with no routines yet, or a list
  // scoped to nothing, is still a workspace whose routines can be off on this
  // computer, and the editor sends the reader here to turn them back on.
  let h = headerHtml(null, null, hereHtml())
    + '<div class="settings-card flow routines-empty-card">'
    + `<p class="routines-empty-state">${esc(state.lead)}</p>`
    + `<p class="settings-lead">${esc(state.body)}</p>`;
  if (action && state.action) {
    h += '<div class="card-actions routines-empty-actions">'
      + `<button class="settings-btn-primary" type="button" data-routines-action="${action.marker}"`
      + ` onclick="${action.onclick}">${esc(state.action)}</button>`
      + '</div>';
  }
  h += '</div>';
  // The skill-page way in, named without competing for primary weight. Only
  // where that page exists to be named.
  if (state.aside) h += `<p class="settings-caption routines-empty-aside">${esc(state.aside)}</p>`;
  return h;
}

function confirmHtml(entry, index) {
  const model = routinesModel();
  const confirm = model.deleteConfirmation({
    agentName: entry.agent.displayName || entry.agent.name,
    name: entry.routine.name,
    schedule: entry.routine.schedule,
  });
  return listHeaderHtml()
    + `<div class="routine-table routines-confirm-subject">${rowHtml(entry, index, false)}</div>`
    + '<div class="confirm-card">'
    + `<h4>${esc(confirm.title)}</h4><p>${esc(confirm.body)}</p>`
    + '<div class="confirm-actions">'
    // Equal weight on purpose: this is a real fork, not a primary path with an
    // escape hatch.
    + '<button class="settings-btn-danger" type="button" data-routines-action="confirm-delete"'
    + ` onclick="routinesConfirmDelete()">${esc(confirm.confirmLabel)}</button>`
    + '<button class="settings-btn" type="button" data-routines-action="cancel-delete"'
    + ` onclick="routinesCancelDelete()">${esc(confirm.cancelLabel)}</button>`
    + '</div></div>';
}

function listHtml(list) {
  return listHeaderHtml()
    + `<div class="routine-table">${list.map((e, i) => rowHtml(e, i, true)).join('')}</div>`;
}

/**
 * Draw the list.
 *
 * IT DOES NOT DECIDE WHETHER THE RAIL CARRIES A ROUTINES ENTRY, and the
 * absence is the rule rather than an oversight. The entry is permanent, like
 * every other one. The rail names what the app can do: a map of places, always
 * the same size, so a user learns it once. What a place holds is that place's
 * own business, which is this function's, and an empty place says what it is
 * for, which is the empty state below.
 */
function renderRoutines() {
  // A FILTER WITH NOTHING LEFT TO SHOW IS DROPPED RATHER THAN DRAWN EMPTY,
  // and that rule is not repeated here because it cannot be reached from here.
  // The scope only survives resolveScope while its agent still owns a routine,
  // so a surviving scope always has something to show and an empty list always
  // means the team has nothing scheduled, which is what the empty state says.
  // Written again here it would be a second rule with a different trigger
  // doing one job, which is how two rules end up disagreeing.
  const list = allRoutines();
  const content = document.getElementById('routines-content');
  if (!content) return;
  // RESOLVED AGAINST THE LIST AS IT NOW STANDS, every draw. A routine that is
  // no longer here has no confirmation, whether it went because the server
  // removed it or because the panel stopped showing it, and either way the
  // reader is returned to the list rather than shown a question about
  // something they can no longer see.
  // THE SWITCH KEEPS THE FOCUS ACROSS THE REDRAW its own answer causes. A
  // press is answered by a roster that redraws this pane, and without this a
  // keyboard reader who pressed Space is left on the page's body.
  const active = document.activeElement;
  const onSwitch = !!(active && content.contains(active) && active.matches('[data-routines-action="here"]'));
  const pending = pendingEntry(list);
  if (!pending) pendingDelete = null;
  if (pending) content.innerHTML = confirmHtml(pending, list.indexOf(pending));
  else if (list.length === 0) content.innerHTML = emptyHtml();
  else content.innerHTML = listHtml(list);
  const again = onSwitch ? content.querySelector('[data-routines-action="here"]') : null;
  if (again) again.focus();
}

/**
 * Land the reader on this list, scoped to one agent or to the whole team.
 *
 * THE ONE DESTINATION, USED BY BOTH ROUTES. The rail's own arm calls this with
 * no agent and a routine row on an agent's profile calls it with that agent,
 * so there is one place that decides what arriving here means and one place
 * that can get the rail wrong. A second copy of these three calls is exactly
 * how `openRoutineEditor` ended up lighting Team on a routines surface.
 *
 * It names no section. The section is a property of the view now: `showView`
 * resolves it from NAV_FOR_VIEW in app.js, so a destination cannot forget it
 * because it no longer does it. This used to set the rail itself, which is the
 * arrangement every route that got the rail wrong was using.
 *
 * @param {string|null} agentId
 */
function showRoutinesForAgent(agentId) {
  // ARRIVING CLEARS THE PENDING CONFIRMATION, AND THAT IS NOT TIDINESS. A
  // confirmation belongs to the list it was raised on, and this is a reader
  // leaving that list. It is no longer true that a stale one could be re-aimed
  // by navigating: `pendingDelete` carries the routine's identity rather than
  // its position, so it can only ever resolve to the routine it was raised on
  // or to nothing. What is still true is that a destructive question the
  // reader has walked away from must not be waiting when they arrive, because
  // a question re-presented is one answered without being re-read.
  //
  // The refusal goes with it, for the reason it is held at all: it answers a
  // control pressed on a list the reader has now left.
  hereProblem = null;
  hereProblemDetail = null;
  hereProblemFor = null;
  pendingDelete = null;
  pendingProblem = null;
  if (typeof showView === 'function') showView('routines');
  // ONE SCOPE, SET WHERE IT LIVES. setRoutinesScope stores it and redraws both
  // the rows and the list, so the panel and the pane cannot disagree about
  // what is being shown. A shell without the panel still gets its list.
  if (typeof setRoutinesScope === 'function') setRoutinesScope(agentId);
  else renderRoutines();
}

/**
 * The server refused the last pause or delete.
 *
 * Rendered where the control was pressed. The words are the server's whenever
 * it sent any, because it knows which of several things went wrong.
 */
function routinesActionFailed(reply) {
  if (noticeRunRefused(reply)) return;
  pendingProblem = routinesModel().actionProblem(reply);
  pendingProblemDetail = reply && typeof reply.detail === 'string' && reply.detail ? reply.detail : null;
  renderRoutines();
}

/**
 * A routine change went through, so last time's refusal is history.
 *
 * Cleared without redrawing: the roster broadcast that follows every
 * successful change is what redraws, and drawing twice would be a flicker for
 * no reason.
 */
function routinesActionCleared() {
  pendingProblem = null;
}

/**
 * Open the skill a row names.
 *
 * THE RAIL IS SET HERE, ON THIS ROUTE, AND ON NO OTHER. `selectSkill` shows
 * the skills view without touching the nav state, so every route into Skills
 * that is not the rail leaves the previous icon lit, and a reader who jumps
 * from here would be looking at Skills with Routines still highlighted. This
 * route is the one this control creates, so it is the one fixed here.
 *
 * The other routes with the same defect are left exactly as they are. They
 * belong to the navigation inventory, which exists so that somebody
 * enumerates every destination and settles the rule once, rather than patching
 * the ones that happen to have been noticed. Five have been noticed; patching
 * them here would leave the same defect on every route nobody has listed yet,
 * and would remove the reason for the enumeration.
 *
 * Resolved again at press time rather than captured when the row was drawn: a
 * skill can be deleted between a render and a click, and a stale id would open
 * a page for something that is gone.
 */
function routinesOpenSkill(index) {
  const entry = allRoutines()[index];
  const skill = entry && routineSkill(entry.routine.name);
  if (!skill) return;
  if (typeof switchNav === 'function') switchNav('skills');
  if (typeof selectSkill === 'function') selectSkill(skill.id);
}

/**
 * The entry a pending confirmation is about, or nothing.
 *
 * routinesAskDelete turns the position the reader pressed into an identity, at
 * the moment they press it. This matches on that identity and nothing else, so
 * no later reorder or filter of this list can change the subject of a question
 * that has already been asked.
 */
function pendingEntry(list) {
  if (!pendingDelete) return null;
  const found = list.filter(entry => entry.agent.id === pendingDelete.agentId
    && entry.routine.name === pendingDelete.name
    && entry.occurrence === pendingDelete.occurrence);
  return found.length ? found[0] : null;
}

function routinesAskDelete(index) {
  const entry = allRoutines()[index];
  pendingProblem = null;
  pendingDelete = entry
    ? { agentId: entry.agent.id, name: entry.routine.name, occurrence: entry.occurrence }
    : null;
  renderRoutines();
}

function routinesCancelDelete() {
  pendingProblem = null;
  pendingDelete = null;
  renderRoutines();
}

function routinesConfirmDelete() {
  // SENT FROM THE IDENTITY THAT WAS CONFIRMED, not from a fresh lookup by
  // position. The reader answered a question about one routine, so that is
  // the routine that goes.
  const target = pendingDelete;
  pendingProblem = null;
  pendingDelete = null;
  if (target && typeof ws !== 'undefined' && ws) {
    ws.send(JSON.stringify({
      type: 'delete_routine', agentId: target.agentId, name: target.name, occurrence: target.occurrence,
    }));
  }
  renderRoutines();
}

/**
 * Open the run detail screen for this routine's most recent run.
 *
 * BY ROUTINE RATHER THAN BY RUN ID, because a row does not have one. The row's
 * last-run fact comes from the routine state, and the run records are a
 * separate store by design: the two meet only where each is told the same
 * thing separately. So the question the reader is asking, "what did this
 * routine do last time", is the question that travels, and the server resolves
 * which record answers it.
 */
function routinesViewLastRun(index) {
  const entry = allRoutines()[index];
  if (!entry) return;
  if (typeof openRunDetail === 'function') openRunDetail(entry.agent.id, entry.routine.name);
}

/**
 * Ask the server to set one boolean field on the routine under `index`.
 *
 * ONE SEND PATH FOR BOTH CONTROLS. The refusal-clearing guard and the
 * occurrence-carrying message shape were written twice, once per control, and
 * the mutation harness had to grow a second row purely to watch the copy. The
 * occurrence is the load-bearing part: a name does not identify a routine, and
 * a message that dropped it would act on the first namesake whatever the
 * reader pointed at.
 */
function routinesSetFlag(index, type, field, value) {
  const entry = allRoutines()[index];
  pendingProblem = null;
  if (!entry || typeof ws === 'undefined' || !ws) return;
  ws.send(JSON.stringify({
    type, agentId: entry.agent.id, name: entry.routine.name,
    occurrence: entry.occurrence, [field]: value,
  }));
}

/**
 * Turn a routine on, for the reader who has just met one the upgrade held back.
 *
 * A SEPARATE MESSAGE FROM PAUSE, and it has to be. Pause is a decision this
 * reader already took and can take back; `enabled` is the answer to a question
 * nobody had asked them yet. Folding the two into one field would make
 * resuming a paused routine and consenting to run a routine that predates the
 * scheduler the same act, and the file would then have no way to say which of
 * the two a user actually did.
 */
function routinesSetEnabled(index, enabled) {
  routinesSetFlag(index, 'set_routine_enabled', 'enabled', enabled);
}

// Approving carries no flag value: the message names the routine and the
// server computes and records the hash of the plan as it stands on disk at
// that moment, never a hash the client claims. A client-supplied hash would
// let a stale window approve a plan that has since changed under it.
function routinesApprovePlan(index) {
  routinesSetFlag(index, 'approve_routine_plan', 'approve', true);
}

function routinesSetPaused(index, paused) {
  routinesSetFlag(index, 'set_routine_paused', 'paused', paused);
}

/**
 * Run the routine under `index` now, once, watched. One message carrying the
 * same triple every control sends and no flag; the server starts the run or
 * answers on the row's refusal road, and the roster broadcast redraws.
 */
function routinesRunNow(index) {
  pendingProblem = null;
  const entry = allRoutines()[index];
  if (!entry || typeof ws === 'undefined' || !ws) return;
  sendRunNow(entry.agent.id, entry.routine.name, { occurrence: entry.occurrence });
}

// `which` is the routine's position among those of its name, or `only` where
// it is to be the one there is (lib/protocol/handlers/runs.js).
function sendRunNow(agentId, name, which) {
  ws.send(JSON.stringify({ type: 'run_routine_now', agentId, name, ...which }));
}

/**
 * Open the editor on this routine's schedule.
 *
 * IT SENDS NOTHING, which is what separates it from every other control on this
 * row. The other three ask the server for a change the reader has already
 * decided; this one opens a screen where they decide. So there is no message
 * shape here and no refusal to handle: the editor owns both from the moment it
 * opens.
 *
 * IT CARRIES THE SAME TRIPLE THE OTHERS DO. Nothing makes a routine name unique
 * within a file, so the agent, the name and which namesake it is travel
 * together, and the editor carries them through to the message it eventually
 * sends. A door that dropped the occurrence would open on one routine's times
 * and save over another's.
 *
 * The refusal from the last action goes, for the reason it is held at all: it
 * answers a control pressed on this list, and the reader is leaving it.
 */
function routinesEditSchedule(index) {
  const entry = allRoutines()[index];
  pendingProblem = null;
  if (!entry || typeof editRoutineSchedule !== 'function') return;
  editRoutineSchedule(entry.agent.id, entry.routine.name, entry.occurrence);
}

// THE ROUTINES A WORKSPACE ARRIVED WITH (public/held-routines-model.js). The
// server holds them until they are allowed on this computer; this strip names
// them once, above whatever view is open, and blocks nothing. Built from
// elements and text, so no routine or agent name is ever read as markup.
function renderHeldStrip(routines) {
  const el = document.getElementById('held-strip');
  if (!el) return;
  const view = RundockHeldRoutines.heldStrip(routines);
  el.replaceChildren();
  if (!view) { el.hidden = true; return; }
  const send = (type) => { if (typeof ws !== 'undefined' && ws && ws.readyState === 1) ws.send(JSON.stringify({ type })); };
  const text = document.createElement('span');
  text.className = 'held-strip-text';
  text.textContent = view.text;
  const button = (cls, label, onclick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    b.onclick = onclick;
    return b;
  };
  const close = button('held-strip-close', '\u00d7', () => send('dismiss_held_routines'));
  close.setAttribute('aria-label', view.closeLabel);
  el.append(
    text,
    button('held-strip-btn', view.allowLabel, () => send('allow_held_routines')),
    button('held-strip-btn', view.reviewLabel, () => switchNav('routines')),
    close,
  );
  el.hidden = false;
}

// ONE NOTICE FOR EACH FAILING ROUTINE, above every view, from the list on the
// roster. Drawn only in a window showing the workspace the server has open:
// the list is that workspace's. `drawn` keeps each notice's element with what
// it was drawn from, so a roster that changes nothing touches nothing, and a
// screen reader is read only the notice that changed.
let drawn = new Map();

// RECONNECTING A CONNECTOR FROM A NOTICE, through the steps of the
// conversation's card (public/views/chat.js). Each streak's is kept here, so a
// roster or another screen leaves it where it was: `asks` is the run and the
// connector that were pressed, which a later failure doesn't change, `runId`
// the latest failure it has seen, and `step` is empty until the first answer.
// Once it is connected, that is said only where the latest failure names the
// same connector: one that names another, or none, has the notice's own words,
// and so has the next failure, whatever it names.
// One whose notice has gone is dropped, and no longer waits to hear how its
// sign-in ends. `workspace` is the one whose roster may say so.
const reconnects = new Map();

// THE FOCUS IS MOVED ONLY WHEN WHAT HAD IT IS REPLACED, and never from
// anywhere else. This is the step's button that was pressed with the focus on
// it, or where a step without one has put the focus since.
let held = null;

const WARNING = '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>'
  + '<line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>';
const DONE = '<circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5 4.5-5"/>';

// The workspace whose notices this window may draw, or null.
function noticesWorkspace() {
  const roster = routinesRosterWorkspace();
  const showing = typeof currentWorkspacePath !== 'undefined' ? currentWorkspacePath : null;
  return roster && roster === showing && roster === routinesServingWorkspace() ? roster : null;
}
const failingHere = () => (noticesWorkspace() ? rosterFailing : []);

const noticeClock = () => ({ now: routinesClock(), zone: routinesZone(), serverZone: routinesServerZone() });

function renderFailingRoutines() {
  const el = document.getElementById('failing-notices');
  if (!el) return;
  const clock = noticeClock();
  const before = drawn;
  const focused = document.activeElement;
  const replaced = [];
  drawn = new Map();
  const shown = failingHere().filter((f) => !f.dismissed);
  for (const [streak, kept] of reconnects) {
    if (kept.workspace !== noticesWorkspace() || shown.some((f) => f.streak === streak)) continue;
    kept.signIn?.abort();
    reconnects.delete(streak);
  }
  for (const failing of shown) {
    const kept = reconnects.get(failing.streak);
    const over = kept && kept.step === 'reconnected' && (kept.runId !== failing.runId || kept.asks.name !== failing.connector);
    if (over) reconnects.delete(failing.streak);
    else if (kept) kept.runId = failing.runId;
    const words = noticeNow(failing, clock);
    const from = drawnFrom(failing, words);
    const key = JSON.stringify([failing.agentId, failing.routine]);
    const old = before.get(key);
    const same = old && old.from === from;
    drawn.set(key, same ? old : { from, el: failingNotice(failing, words) });
    if (old && !same) replaced.push([old.el, drawn.get(key).el, words.busy]);
  }
  // Asked before anything leaves the page, which takes the focus with it.
  const moves = replaced.map(([old, made, busy]) => focusAfter(old, made, busy, focused));
  const notices = [...drawn.values()].map((n) => n.el);
  for (const child of [...el.children]) if (!notices.includes(child)) child.remove();
  notices.forEach((notice, i) => { if (el.children[i] !== notice) el.insertBefore(notice, el.children[i] || null); });
  for (const to of moves) if (to) to.focus();
}

const drawnFrom = (failing, words) => JSON.stringify([words, failing.runId, failing.streak]);

// What had the focus in a notice that is replaced gives it to this, if to
// anything. From the button pressed it goes to the new step's first, which is
// the close button where a step has no other, and on from there when that step
// ends. From any other it goes to the same one.
function focusAfter(old, made, busy, focused) {
  const buttons = [...made.querySelectorAll('button')].filter((b) => !b.disabled);
  if (held && old.contains(held)) {
    // A browser may take the focus off a button that is switched off.
    const ours = focused === held || (focused === document.body && held.disabled);
    held = ours && busy ? buttons[0] : null;
    if (ours) return buttons[0];
  }
  if (!old.contains(focused)) return null;
  return buttons.find((b) => b.getAttribute('aria-label') === focused.getAttribute('aria-label')) || buttons[0];
}

// What a notice says now: its own words, or those of the step its reconnection
// has reached.
function noticeNow(failing, clock) {
  const own = RundockFailingRoutines.noticeWords(failing, clock);
  const kept = reconnects.get(failing.streak);
  if (!kept) return own;
  const busy = kept.asking || kept.step === 'checking';
  if (!kept.step) return { ...own, busy, off: busy };
  const { closeLabel } = own;
  if (kept.step !== 'reconnected') {
    const { body: detail, ...step } = connectorStep(kept.step, kept.asks.name);
    return { ...step, detail, closeLabel, busy, off: busy };
  }
  const agent = agents.find((a) => a.id === failing.agentId);
  // Of two with one name, which one failed isn't known, so neither's next run is said.
  const named = ((agent && agent.routines) || []).filter((r) => r.name === failing.routine);
  const routine = named.length === 1 ? named[0] : null;
  const off = named.some((r) => r.running);
  if (off) Object.assign(kept, { asked: false, problem: '' });
  const words = RundockFailingRoutines.connectedWords({ ...failing, connector: kept.asks.name }, routine && rowInput({ agent, routine }));
  return { ...words, closeLabel, off, problem: kept.problem };
}

// A press on one of a notice's own buttons, which are switched off where they
// stand until something answers.
function noticePress(failing, action, button) {
  const run = action === 'run';
  if (run && (typeof ws === 'undefined' || !ws || ws.readyState !== 1)) return;
  const kept = reconnects.get(failing.streak)
    || { workspace: noticesWorkspace(), asks: { run: failing.runId, name: failing.connector }, runId: failing.runId };
  reconnects.set(failing.streak, kept);
  held = document.activeElement === button ? button : null;
  const shown = [...drawn.values()].find((n) => n.el.contains(button));
  for (const b of shown.el.querySelectorAll('[data-step]')) b.disabled = true;
  if (run) {
    // The next roster says whether it is going.
    shown.from = null;
    Object.assign(kept, { asked: true, problem: '' });
    sendRunNow(failing.agentId, failing.routine, { only: true });
    return;
  }
  kept.asking = action === 'open';
  shown.from = drawnFrom(failing, noticeNow(failing, noticeClock()));
  connectorPress(kept, action, kept.asks, (step) => {
    Object.assign(kept, { step, asking: false });
    renderFailingRoutines();
  });
}

// A run the server refused is said where it was asked for.
function noticeRunRefused(reply) {
  const failing = failingHere().find((f) => reply && f.agentId === reply.agentId && f.routine === reply.name);
  const kept = failing && reconnects.get(failing.streak);
  if (!kept || !kept.asked) return false;
  Object.assign(kept, { asked: false, problem: routinesModel().actionProblem(reply) });
  renderFailingRoutines();
  return true;
}

// One notice, built from elements and text, so a routine's name, an agent's
// and the reason the agent gave are never read as markup.
function failingNotice(failing, words) {
  const part = (tag, name, text) => {
    const made = document.createElement(tag);
    made.className = `failing-notice${name}`;
    if (text) made.textContent = text;
    return made;
  };
  const button = (name, text, label, onclick) => {
    const made = part('button', name, text);
    made.type = 'button';
    made.setAttribute('aria-label', label);
    made.onclick = onclick;
    return made;
  };
  const icon = part('span', '-icon');
  icon.setAttribute('aria-hidden', 'true');
  const pulse = () => Object.assign(document.createElement('span'), { className: 'auth-pulse' });
  if (words.pulse) icon.append(pulse());
  else icon.innerHTML = iconSvg(words.done ? DONE : WARNING);
  const reason = part('div', '-reason', words.said);
  if (words.reason) reason.append(part('span', '-said', words.reason));
  const text = part('div', '-text');
  text.append(part('div', '-title', words.title), ...[words.detail, words.problem].filter(Boolean).map((line) => part('div', '-detail', line)), ...(words.reason ? [reason] : []));
  const body = part('div', '-body');
  const actions = part('div', '-actions');
  for (const [label, action, quiet] of words.buttons) {
    const made = button(quiet ? '-view' : '-act', label, `${label}: ${failing.routine}`, () => noticePress(failing, action, made));
    made.dataset.step = action;
    made.disabled = !!words.off || !action;
    if (!action) {
      made.setAttribute('aria-busy', 'true');
      made.prepend(pulse());
    }
    actions.append(made);
  }
  if (words.viewLabel) {
    actions.append(button('-view', words.viewLabel, `${words.viewLabel} of ${failing.routine}`,
      () => openRunDetail(failing.agentId, failing.routine, failing.runId)));
  }
  body.append(text, actions);
  const notice = part('div', '');
  notice.classList.toggle('done', !!words.done);
  notice.append(icon, body, button('-close', '\u00d7', words.closeLabel, () => {
    if (typeof ws === 'undefined' || !ws || ws.readyState !== 1) return;
    ws.send(JSON.stringify({ type: 'dismiss_failing_routine', workspace: routinesRosterWorkspace(),
      agentId: failing.agentId, routine: failing.routine, streak: failing.streak }));
  }));
  return notice;
}

// "today" is only true today: said again when a window left open overnight is
// next looked at.
if (typeof window !== 'undefined') window.addEventListener('focus', renderFailingRoutines);

return {
  renderRoutines, showRoutinesForAgent, renderHeldStrip, renderFailingRoutines,
  routinesAskDelete, routinesCancelDelete, routinesConfirmDelete, routinesSetPaused, routinesSetEnabled,
  routinesApprovePlan, routinesRunNow, routinesOpenSkill, routinesEditSchedule,
  routinesActionFailed, routinesActionCleared, routinesViewLastRun,
  routinesSetHere, routinesHereFailed,
};
}));

