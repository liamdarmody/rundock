'use strict';
/**
 * The routines list's model: what a row says, and in which of the three tones.
 *
 * WHY THIS IS A MODULE AND NOT A VIEW. The same reason the editor's model is
 * one. Everything this list is judged on is either a piece of copy or a rule
 * about which of four states a routine is in, and both are reachable only by a
 * browser once they are written inline in a render. Pulled out here, every
 * word this list ships can be asserted.
 *
 * THE RULING THIS FILE HOLDS, AND IT IS THE ONE MOST LIKELY TO BE UNDONE BY
 * SOMEBODY TIDYING. There are three tones, not two. A run that happened late
 * is a SUCCESS and must not be dressed as a warning. A slot that passed
 * unserved is HISTORY, not an error. Only a real failure is a failure. For
 * someone on a laptop, missing runs is the ordinary case, so an interface that
 * alarms every time the machine was shut overnight reads as broken while
 * behaving perfectly, and teaches its user to ignore the one signal that
 * matters.
 *
 * So: Ran on time and Ran late share the success colour, Ran late one weight
 * quieter because it is still a success. Missed is idle grey, the only state
 * where nothing ran at all. Failed is the danger colour. Amber appears
 * nowhere: the palette already spends it on "needs the user, not an error",
 * which none of these four states is, and amber reads as an alert whatever a
 * legend says it means.
 *
 * MISSED NAMES THE CAUSE, NOT THE ROUTINE. The machine being off is not the
 * routine failing, and the sentence says so.
 *
 * NOTHING HERE READS THE MACHINE IT RUNS ON. No clock, no locale, no ambient
 * time zone. `now` and every instant arrive from the caller, day and clock
 * words are arithmetic over local date components, and the zone is a string
 * passed in. The one exception is a server in a zone the window is not in:
 * then the components are the ones Intl gives for that named zone, as numbers.
 * So this module behaves identically wherever it runs and whenever, and so
 * does every test of it.
 */
(/** @param {any} root @param {(editor: any) => object} factory */ function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./routine-editor-model.js'), require('./skills-model.js'));
  } else root.RundockRoutinesModel = factory(root.RundockRoutineEditorModel, root.RundockSkillsModel);
}(typeof self !== 'undefined' ? self : this, function (editor, skills) {

  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];

  // WHERE THE THREE TONES ACTUALLY LIVE, and why they are not declared here.
  //
  // An earlier version of this file carried a table of colours and weights per
  // tone, so that the ruling "could be asserted". Nothing read it. The page's
  // colour comes from .run-status.ok and its neighbours in
  // public/styles/views/routines.css, so the table was a second statement of
  // the ruling that could agree with its tests forever while the stylesheet
  // said something else entirely: giving Missed the danger colour in CSS moved
  // the page and moved no test.
  //
  // A ruling this project spent three design rounds on cannot ship proven
  // against something nobody consumes. So the tone is a CLASS NAME here, the
  // colour and weight are the stylesheet's, and the ruling is asserted against
  // what the page resolves, in "the ruling, against what the page resolves" in
  // test/unit/routines-view.test.js.

  /**
   * The four outcomes, each carrying its own leading word and its own tone.
   *
   * EVERY PAIR DIFFERS ON AT LEAST TWO OF COLOUR, WEIGHT AND WORDING, so the
   * read survives both themes and a colour-blind eye. Ran on time states only
   * the time and takes no label, per the ruling: it reads as the time. The
   * other three lead with a flag before the fact.
   */
  const OUTCOMES = {
    'on-time': { tone: 'ok', lead: 'Ran' },
    'caught-up': { tone: 'ok-quiet', lead: 'Ran late' },
    'missed': { tone: 'neutral', lead: 'Missed' },
    'failed': { tone: 'failed', lead: 'Failed' },
    // A run somebody deliberately stopped. History, like a missed slot,
    // because a stop the user chose is neither a success to celebrate nor a
    // failure to alarm about, and the rail's dot stays down for the same
    // reason paused is excluded there: the user already decided.
    'stopped': { tone: 'neutral', lead: 'Stopped' },
  };

  // Every status word the scheduler can record, named so the walk that reads
  // the scheduler's own vocabulary can prove this list handles each of them,
  // and a word added there without a mapping here fails a test rather than
  // rendering as whatever the time-based reading would have invented.
  const RUN_STATUS_WORDS = {
    running: 'in-flight',
    cancelled: 'stopped',
    interrupted: 'failed',
    failed: 'failed',
    completed: 'time-based',
    succeeded: 'time-based',
  };

  /**
   * The offer made to a routine nobody has turned on yet.
   *
   * WHY THIS STATE EXISTS AT ALL. A routine whose file never carried `enabled`
   * was written by hand before this product could run one, beside a cron job
   * that is still doing the work. The reader treats that silence as "not yet"
   * rather than as consent, so after an upgrade these rows are the ones a
   * person meets first.
   *
   * AND WHY THE SENTENCE SAYS WHAT IT SAYS. The reader arriving here already
   * has the job running somewhere else: a beta user with routines already
   * running on her own machine, and a user's own VPS, are both this exact
   * case, discovered outside cron specifically as well as inside it. "Turn
   * on" alone reads as tidying a switch, and the thing they have to know
   * before pressing it is that Rundock will begin running the routine
   * ITSELF, on top of whatever is running it today.
   *
   * NAMED DIRECTLY RATHER THAN IMPLIED. An earlier version of this sentence
   * said only that Rundock would start running it, trusting the reader to
   * work out for themselves that this could mean two copies. That is exactly
   * the inference the sentence exists so nobody has to make under pressure at
   * 7am: it now says "cron job or script" and "twice" in as many words,
   * because a risk implied is a risk half the readers of this row will miss.
   */
  const NOT_ENABLED = {
    lead: 'Not running.',
    body: 'Turn it on and Rundock starts running it too. If a cron job or '
      + 'script already runs this routine, turning it on here runs it '
      + 'twice, until you turn the other one off.',
    // WHEN THE FIRST RUN LANDS, said only where it is true.
    //
    // This reader most needs to know that a slot already gone today is caught
    // up within the minute: their own scheduler ran the same job this morning,
    // and an offer naming only the schedule would hand them the double run
    // this change exists to prevent, on the very first press.
    //
    // But that is not true on every row the offer appears on. A routine that
    // already ran today and was then switched off is suppressed by the run
    // guard until tomorrow, and a weekly routine turned on away from its
    // weekday does not run shortly at all. So the sentence is chosen from the
    // instant the server computed, which already accounts for both, rather
    // than asserted about all of them.
    catchUpGone: 'Its scheduled time has already gone, so it runs shortly after you turn it on.',
    catchUpAhead: 'Turned on now, it runs {when}.',
    label: 'Turn on',
  };

  /**
   * What a row says when the scheduler cannot read its schedule.
   *
   * THE SILENCE THIS ENDS. `parseSchedule` accepts daily, weekly, day-set and
   * monthly shapes and returns null for everything else, at which point the
   * tick skips the routine with no error, no warning and no log line. A
   * cron-scheduled routine then sits in a first-class Routines view looking
   * exactly like a routine, and the silence has moved from a log nobody reads
   * to a surface everybody reads. Migration never touches a schedule, so every such entry
   * survives an upgrade exactly as written, which means anyone arriving from
   * cron arrives with these.
   *
   * IT NAMES WHAT TO CHANGE, BY EXAMPLE. "Unsupported schedule" sends the
   * reader to documentation this product does not put in front of them. The
   * editor, and four shapes that work written out, send them to a fix
   * instead: a reader whose job is weekly or monthly should not have to guess
   * that the daily example generalises, and the list shows how a list of days
   * is written.
   *
   * A hand-typed day 29 to 31 gets a body of its own (`monthDay`), naming the
   * last-day form at the file's own time, because that is almost always what
   * was meant and Rundock will not move the slot itself.
   */
  const SCHEDULE_PROBLEM = {
    lead: 'Rundock cannot read this schedule, so this routine will not run.',
    body: 'Use Edit schedule, or change the file to say every day at 07:00, every weekday at 07:00, '
      + 'every Monday and Friday at 07:00 or on day 15 of every month at 07:00.',
    monthDay: 'Day {day} is not in every month, and Rundock will not pick another day for you. '
      + 'To run on the last day of every month, change it to on the last day of every month at {time}, '
      + 'or use Edit schedule.',
  };

  /**
   * What a row says when a routine has no instruction to send.
   *
   * THE SILENCE THIS ENDS. A routine that declares a schedule and no prompt
   * was, on this list, indistinguishable from one that works: it named a next
   * run, it offered to be turned on, and when its slot came the absent value
   * was coerced on its way to the agent, which then worked unattended on the
   * four letters n-u-l-l and recorded a completed run. Every surface said the
   * routine was healthy. The gate refuses it now, and a refusal nobody can see
   * would leave the row promising a run that never comes, which is the same
   * silence wearing a different face.
   *
   * IT NAMES WHAT TO ADD, BY EXAMPLE, the same rule the schedule fault
   * follows. "No prompt" is a field name, and a reader who has just been told
   * a field is missing needs to know what goes in it.
   *
   * ITS OWN FAULT AND NOT THE SCHEDULE'S. A routine like this usually has a
   * schedule the scheduler reads perfectly well, so the line beside it stays
   * quiet and nobody is sent to edit a schedule that is right.
   */
  const PROMPT_PROBLEM = {
    lead: 'This routine has no prompt, so it will not run.',
    body: 'Add one: the instruction its agent is sent when it fires, like Run the morning briefing.',
  };

  /**
   * What a row says about a routine the scheduler is not serving.
   *
   * THE FACT IT ENDS. There is one scheduler and it serves one workspace: the
   * tick reads the roster of whichever workspace the server has open and runs
   * each routine with that workspace as its working directory. Routines
   * anywhere else are dormant, and until this line existed nothing said so.
   *
   * WHY A LIST CAN BE SHOWING DORMANT ROUTINES AT ALL. Several windows can
   * look at one server, which is the setup the always-on documentation
   * recommends: a browser on the laptop and one on the phone. When one of them
   * switches the server to another workspace, the others go on showing the
   * workspace their reader chose, and every routine on those screens has
   * stopped being served. They are not moved, because a reader's screen is not
   * another window's to change; they are told.
   *
   * IT NAMES WHERE RUNDOCK WENT, not where the routine is. Which workspace
   * these routines belong to is one fact about the whole list and the header
   * carries it; repeating it on every row would say it once per routine. What
   * the row cannot get from the header is why it stopped, and the answer is a
   * workspace the header does not name.
   */
  const NOT_SERVED = {
    lead: 'Not running.',
    // ONE SLOT VOCABULARY ACROSS EVERY TEMPLATE IN THIS FILE: `{workspace}` is
    // always the workspace the routine belongs to and `{serving}` is always
    // the workspace the scheduler is serving. This body names only the second,
    // because which workspace these routines belong to is one fact about the
    // whole list and the header carries it, but a slot that meant the routine's
    // workspace here and the destination in the header would be the drift the
    // "slot, never concatenation" rule exists to prevent.
    body: "Rundock has moved to {serving} and is running that workspace's routines instead.",
    // AND WHEN THERE IS NOWHERE TO NAME. A workspace whose folder has gone
    // leaves the server serving nothing at all, and a row that stayed silent
    // then would promise a run that nothing is going to make.
    nowhere: 'Rundock has no workspace open, so nothing is running.',
  };

  const LEAD = {
    title: 'Routines',
    lead: 'Every scheduled skill across your team, and when it runs next.',
    // WHICH WORKSPACE THIS LIST IS, SAID RATHER THAN INFERRED. The window
    // title carries the workspace and the list does not, so a reader with
    // three workspaces has to look somewhere else on the screen to know whose
    // routines these are, and nothing at all tells them what became of the
    // other two. Both halves are here: the list names its workspace, and it
    // says plainly that the routines in the others are not running.
    //
    // THE WORKSPACE NAMED IS THE ONE THE ROWS CAME FROM, never the one this
    // window remembers opening. Those are two different facts and the whole
    // point of the second line below is that they can disagree; a header that
    // named the remembered one would sit directly above a list of somebody
    // else's routines and describe it wrongly.
    workspaceLine: 'These are the routines in {workspace}. Rundock runs the routines of whichever workspace it has open, so the routines in your other workspaces are not running.',
    // AND WHEN THE SCHEDULER HAS MOVED ON. The rows below are real routines in
    // a real workspace and none of them is going to fire, so the line that
    // would otherwise reassure the reader is replaced rather than joined.
    movedLine: "These are the routines in {workspace}. Rundock has moved to {serving} and is running that workspace's routines, so none of these are running.",
    // And when it has nowhere to move to, which is a workspace that has gone.
    closedLine: 'These are the routines in {workspace}. Rundock has no workspace open, so none of these are running.',
    // SCOPED TO ONE AGENT, THE SENTENCE SAYS SO. A filtered list under an
    // unfiltered sentence reads as a list that has lost rows, which is the one
    // reading a header must never invite.
    //
    // THE NAME IS A SLOT AND NEVER A CONCATENATION, the same rule the editor's
    // own leads follow: the whole sentence is in this object, so a reviewer
    // reads the shipped copy here rather than assembling it out of a template
    // and a variable somewhere else.
    scopedLead: "Every scheduled skill {agent} runs, and when it runs next.",
    // AND WHEN ROUTINES ARE OFF ON THIS COMPUTER, for this workspace. Said in
    // place of the workspace line rather than beside it, for the reason the
    // moved line is: none of these rows is going to fire here.
    offHereLine: 'These are the routines in {workspace}. Routines are off on this computer, so none of these are running here.',
  };

  /**
   * THE SWITCH THAT TURNS ROUTINES OFF ON THIS COMPUTER, for this workspace.
   *
   * One workspace synced to two computers runs every routine on each, and a
   * pause in the agent file syncs, so it pauses both. This is the answer kept
   * on one computer only. `{workspace}` is the workspace's name and
   * `{computer}` is this computer's, read by the server, so in a browser on a
   * server it names the server. When no name can be read, `computer` says so.
   *
   * NOTHING HERE IS AMBER OR RED. Off is a choice the person made, the same
   * class of fact as a pause, and it takes the quiet tone a pause does.
   */
  const HERE = {
    label: 'Routines on this computer',
    onTitle: 'Routines on this computer',
    onHint: 'Turn it off here if another computer runs these routines, so each one runs once. Applies to {workspace} on {computer} only, and does not sync.',
    offTitle: 'Routines are off on this computer',
    offHint: 'Nothing in {workspace} runs on a schedule here. Your other computers are not affected. Turn the switch on to run them here again.',
    on: 'On',
    off: 'Off',
    // In place of Next run on every row, while off.
    row: 'Off on this computer',
    computer: 'this computer',
    workspace: 'this workspace',
    // A save that did not happen. The switch stays where it was, and says so.
    failedOff: 'Could not turn routines off on this computer. They are still on here.',
    failedOn: 'Could not turn routines back on on this computer. They are still off here.',
  };

  /**
   * The switch's row, as data: its title, its hint and its word, from the
   * state the server sent beside the roster. Null when no state was sent,
   * which is a roster that names no workspace: a switch drawn then would claim
   * a state nobody read.
   *
   * @param {{workspace?: any, here?: {off?: boolean, computer?: any}|null}} [input]
   */
  function hereSwitch(input) {
    const here = input && input.here;
    if (!here || typeof here !== 'object') return null;
    const off = here.off === true;
    const workspace = workspaceWords(input.workspace) || HERE.workspace;
    const computer = typeof here.computer === 'string' && here.computer.trim() ? here.computer.trim() : HERE.computer;
    const fill = (text) => text.replace('{workspace}', () => workspace).replace('{computer}', () => computer);
    return {
      off,
      label: HERE.label,
      title: off ? HERE.offTitle : HERE.onTitle,
      hint: fill(off ? HERE.offHint : HERE.onHint),
      word: off ? HERE.off : HERE.on,
    };
  }

  /** What the switch row says when a change to it could not be saved. */
  function hereProblem(wantedOff) {
    return wantedOff ? HERE.failedOff : HERE.failedOn;
  }

  /**
   * The header this view heads itself with: a title and the sentence under it.
   *
   * THE SUBTITLE IS THE LEAD SENTENCE, MOVED. It used to be a paragraph below
   * the heading; the component this view now shares with the skills view
   * carries it inside the header block instead, which is why it arrives from
   * here rather than being drawn separately.
   *
   * @param {{agentName?: string|null, workspace?: string|null,
   *   servingWorkspace?: string|null}} [input] the agent the list is scoped to
   *   when it is scoped to one, the path the listed routines were read from,
   *   and the path the server's scheduler is serving.
   */
  function header(input) {
    const agentName = (input && input.agentName) || null;
    // THE WORKSPACE LINE IS ITS OWN FIELD, not folded into the subtitle. The
    // subtitle already changes with the scope, so a workspace sentence spliced
    // into it would have to be written twice and would go stale in one of the
    // two. It is absent rather than vague when no path was supplied: a header
    // that says "these are the routines in your workspace" has told the reader
    // nothing they did not have.
    //
    // AND IT DESCRIBES THE ROWS, WHICHEVER OF THE TWO SENTENCES IT PICKS. Both
    // name the workspace the rows came from; they differ on what is true of
    // those rows, which is decided by the same comparison every row below
    // makes, so the header and the list cannot disagree about whether anything
    // here is running.
    const named = workspaceNames(input && input.workspace, input && input.servingWorkspace);
    const workspaceName = named.mine;
    const servingName = named.serving;
    let workspaceLine = null;
    if (workspaceName && isServed(input)) {
      workspaceLine = LEAD.workspaceLine.replace('{workspace}', () => workspaceName);
      // Routines off on this computer: none of these is running here.
      if (input.offHere) workspaceLine = LEAD.offHereLine.replace('{workspace}', () => workspaceName);
    } else if (workspaceName && servingName) {
      workspaceLine = LEAD.movedLine
        .replace('{workspace}', () => workspaceName)
        .replace('{serving}', () => servingName);
    } else if (workspaceName) {
      // Not served and nowhere to name: the server has no workspace open.
      workspaceLine = LEAD.closedLine.replace('{workspace}', () => workspaceName);
    }
    return {
      title: LEAD.title,
      workspace: workspaceLine,
      // THE NAME IS INSERTED, NEVER INTERPRETED. A string replacement reads
      // dollar sequences in what it is given as instructions: $& is the match,
      // $` and $' the text either side, $$ a literal dollar. An agent can be
      // named anything, so a display name carrying $& would put the slot's own
      // text back into the sentence instead of the name. A function
      // replacement is handed the match and returns a value, so nothing in
      // the name is read as a pattern.
      subtitle: agentName ? LEAD.scopedLead.replace('{agent}', () => agentName) : LEAD.lead,
    };
  }

  /**
   * What the list says when the server refused a pause or a delete.
   *
   * The server's own words are used whenever it sent any: it knows which of
   * several things went wrong and says so. This is the line for a refusal that
   * arrived with nothing in it, and the second sentence is the half that
   * matters to somebody who has just pressed Delete: every refusal on that
   * road returns before writing, so nothing has happened.
   */
  const ACTION_PROBLEM = 'That routine could not be changed. Nothing has been altered.';

  function actionProblem(input) {
    const message = input && typeof input.message === 'string' ? input.message.trim() : '';
    return message || ACTION_PROBLEM;
  }

  const EMPTY = {
    lead: 'No routines yet.',
    // Locked copy. Four options were considered and this is the one picked.
    body: 'Pick a tested skill and give it a schedule. Your agents take it from there.',
    // Agent-agnostic on purpose: this way in belongs to no agent, and the
    // picker it opens spans every agent's skills and names which runs each.
    action: 'Add routine',
    aside: 'Looking at a skill you already trust? You can also schedule it right from its own page.',
  };

  // The next step appended to `editor.UNASSIGNED_REASON` for the
  // only-unassigned-skills variant, named here rather than written inline in
  // the branch that uses it, the same way every other shipped line on this
  // pane lives in `EMPTY` above rather than in `emptyState`'s return.
  //
  // NO SINGULAR PRONOUN, for the reason `UNASSIGNED_REASON` itself carries
  // none: this pane names no particular skill and can hold this state with
  // any number of unassigned skills, so "assign it" would point at nothing
  // with one and be wrong with more than one.
  const UNASSIGNED_NEXT_STEP = 'Assign your skills to an agent and they will show up here.';

  /**
   * WHICH empty state, decided mechanically rather than by taste.
   *
   * THE CHAIN IS WHAT MAKES THIS DECIDABLE. A skill is declared on an agent
   * and a routine schedules a skill, so the three surfaces are a chain: agents,
   * then skills, then routines. An empty one points one step back up that
   * chain, and the FIRST MISSING PREREQUISITE picks the variant.
   *
   * WHY THE LOCKED BODY CANNOT COVER BOTH. "Pick a tested skill and give it a
   * schedule" presupposes a tested skill. Gating quietly guaranteed one: you
   * could not reach this view without having had a routine, and you could not
   * have had a routine without a skill. A permanent rail entry removes the
   * guarantee and exposes a state the locked copy was never written for. Where
   * any skill exists the locked copy is untouched, aside included.
   *
   * BOTH REPLACEMENT LINES ALREADY SHIP, in the routine editor's own
   * zero-skills state, which is the same reader in the same state one screen
   * away. Writing a second sentence for a fact the product already has a
   * sentence for is the drift this reconciliation exists to remove, so these
   * are the editor's strings rather than copies of them.
   *
   * THE CONDITION IS THE PICKER'S OWN QUESTION, `skillChoices`, and not a new
   * one, so the two surfaces cannot disagree about whether a workspace has
   * skills. A skill no agent is assigned cannot be scheduled and therefore
   * does not count, which the picker already decides and this inherits.
   *
   * A THIRD VARIANT, FOR THE CASE THE CHAIN LEAVES OUT. "No skill exists" and
   * "a skill exists and nobody has it" both leave the picker's `options` at
   * zero, and until this pass both took the create-a-skill branch, which told
   * the second workspace to build the skill it already had. `skillChoices`
   * already knows the difference, having walked both `skills` and `options`
   * to answer its own question, so it reports it as `onlyUnassignedSkills`
   * rather than making this file recompute it as a second rule that could
   * disagree with the picker's own.
   *
   * AND IT WAITS. "Skills have not arrived yet" and "there are no skills" are
   * different states and only one of them is an offer. Without the wait, a
   * workspace that does have skills is told to build one for a beat on every
   * open.
   *
   * THE GUIDE ARRIVES AS A NAME, NOT AS A FLAG, and the type here is the
   * whole contract: a caller handed a boolean gets the no-guide variant with
   * nothing thrown, so documentation naming an input this never reads is a
   * silently wrong answer rather than an error.
   *
   * @param {{skills?: any[], loading?: boolean, guideName?: string|null}} [input]
   */
  function emptyState(input) {
    if (input && input.loading) {
      return { lead: EMPTY.lead, body: editor.STEP_LEADS.loading, action: null, actionKind: null, aside: null };
    }
    const choice = editor.skillChoices({ skills: (input && input.skills) || [] });
    // CHECKED BEFORE `createSkill`, because `createSkill` is also true here
    // and would otherwise win the branch first.
    if (choice.onlyUnassignedSkills) {
      return {
        lead: EMPTY.lead,
        // THE MECHANISM IS THE SKILL PAGE'S OWN SENTENCE, not a second one
        // written here: `editor.UNASSIGNED_REASON` is the exact string the
        // skill's own page states in its Schedule card when that skill has
        // no agent, so the two surfaces cannot end up disagreeing about why.
        // `UNASSIGNED_NEXT_STEP`, declared above with the rest of this
        // pane's shipped copy, is the sentence appended to it.
        body: `${editor.UNASSIGNED_REASON} ${UNASSIGNED_NEXT_STEP}`,
        // NEITHER A BUTTON NOR AN ASIDE. Assigning a skill to an agent is
        // existing behaviour this state points at, not a control this pane
        // grows. And the aside the other states carry promises scheduling
        // "right from its own page", which is exactly the thing that page
        // withholds while the skill has no agent; offering it here would
        // have this state contradict the one it is naming.
        action: null,
        actionKind: null,
        aside: null,
      };
    }
    if (choice.createSkill) {
      // THE ACTION GOES WITH THE AGENT THAT FULFILS IT, AND THE NEXT STEP DOES
      // NOT. Dropping the button on its own would leave a line instructing an
      // action with nothing to press, so the agent-independent next step is
      // APPENDED to the shipped line rather than replacing it. The shipped
      // string stays whole: it already carries its own next step ("Build one
      // and it will show up here"), and it is the same string the editor ships
      // one screen away, so splitting it here would be this pass writing a
      // second version of a sentence the product already has.
      //
      // The appended sentence is the Skills pane's own, not a second copy of
      // it: both readers are missing the same fact, which is where a skill is
      // declared.
      const guideName = (input && input.guideName) || null;
      return {
        lead: EMPTY.lead,
        body: guideName ? choice.emptyLead : `${choice.emptyLead} ${skills.EMPTY.nextStepNoGuide}`,
        action: guideName ? choice.createSkillLabel : null,
        actionKind: guideName ? 'build-skill' : null,
        // No aside: the second way in it names is a skill's own page, and this
        // workspace has no skill to have one.
        aside: null,
      };
    }
    return {
      lead: EMPTY.lead, body: EMPTY.body,
      // Add routine opens the picker, which belongs to no agent, so it is not
      // the guide's to fulfil and does not go with them.
      action: EMPTY.action, actionKind: 'add-routine', aside: EMPTY.aside,
    };
  }

  /**
   * How late a run has to be before it is a catch-up rather than the ordinary
   * path.
   *
   * The tick is sixty seconds and measurably jittery, so a run a minute or two
   * after its slot is the scheduler doing its normal work and calling that
   * "caught up" would put the quieter tone on almost every row. Five minutes
   * is several ticks: past it, something kept the machine from serving the
   * slot, which is what the word describes.
   */
  const CATCH_UP_AFTER_MS = 5 * 60 * 1000;

  // THE INSTANT EVERY COMPARISON BELOW USES IS `lastStart`, THE MOMENT THE RUN
  // BEGAN, and the name is deliberate. The scheduler's stored `lastRun` is the
  // moment a finished run ENDED, so measuring against it would fold the run's
  // own duration into how late it was, and an agent run routinely takes longer
  // than the boundary above. A routine that fired exactly on its slot and
  // worked for eleven minutes would read as caught up. The server recovers the
  // start (lastRunStartedAt in lib/scheduler.js) and sends that; nothing here
  // ever sees the completion time, because nothing on this row is about it.

  function asDate(value) {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return isNaN(date.getTime()) ? null : date;
  }

  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  /**
   * The calendar day and clock an instant reads as: on this window's clock,
   * or on `zone`'s when one is given.
   *
   * A zone is given only when the server reads schedules in one this window
   * is not in (rowClock below). Intl is asked for NUMBERS in that zone, never
   * for words, so no locale reaches a row. Null when the runtime cannot answer
   * for the zone, and the row then says no time rather than a wrong one.
   */
  function wallClock(when, zone) {
    if (!zone) {
      return { year: when.getFullYear(), month: when.getMonth(), day: when.getDate(),
        weekday: when.getDay(), hour: when.getHours(), minute: when.getMinutes() };
    }
    try {
      const n = {};
      const options = { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: 'numeric' };
      for (const part of Intl.DateTimeFormat('en-US', options).formatToParts(when)) n[part.type] = Number(part.value);
      if (![n.year, n.month, n.day, n.hour, n.minute].every(Number.isFinite)) return null;
      const weekday = new Date(Date.UTC(n.year, n.month - 1, n.day)).getUTCDay();
      return { year: n.year, month: n.month - 1, day: n.day, weekday, hour: n.hour % 24, minute: n.minute };
    } catch (e) {
      return null;
    }
  }

  /**
   * Whole calendar days from `from` to `to`, counted as days and not as hours.
   *
   * Ten past midnight tomorrow is tomorrow even though it is under three hours
   * away, and half past eleven tonight is today even though it is nearly a
   * day. A millisecond difference divided by 86400000 gets both of those
   * wrong, which is why both ends are flattened to midnight first.
   */
  function dayGap(from, to) {
    return Math.round((Date.UTC(to.year, to.month, to.day) - Date.UTC(from.year, from.month, from.day)) / 86400000);
  }

  /**
   * The day an instant falls on, as a person would say it.
   *
   * Never a formatter. `toLocaleDateString` reads the runner's locale and ICU
   * build, which would make this a statement about the machine rather than
   * about the code, and would make every test of it one too.
   */
  function dayWords(instant, now, zone) {
    const when = asDate(instant);
    const from = asDate(now);
    if (!when || !from) return null;
    const a = wallClock(from, zone);
    const b = wallClock(when, zone);
    if (!a || !b) return null;
    const gap = dayGap(a, b);
    if (gap === 0) return 'today';
    if (gap === 1) return 'tomorrow';
    if (gap === -1) return 'yesterday';
    if (gap > -7 && gap < 7) return DAYS[b.weekday];
    return `${b.day} ${MONTHS[b.month]}`;
  }

  /** The clock, in the same plain words the editor offers times in. */
  function clockWords(instant, zone) {
    const when = asDate(instant);
    const at = when ? wallClock(when, zone) : null;
    if (!at) return null;
    const hour12 = at.hour % 12 === 0 ? 12 : at.hour % 12;
    return `${hour12}:${String(at.minute).padStart(2, '0')}${at.hour < 12 ? 'am' : 'pm'}`;
  }

  /**
   * The zone as the place a person would say, or nothing.
   *
   * Read off the editor's model rather than written again here: one rule about
   * how a zone is said, in one place.
   */
  function zoneWords(zone) {
    return editor.timezoneWords(zone);
  }

  /**
   * "1 November", the date a monthly slot is named by, however near it is,
   * on `zone`'s clock when one is given.
   */
  function dateWords(instant, zone) {
    const when = asDate(instant);
    const at = when ? wallClock(when, zone) : null;
    return at ? `${at.day} ${MONTHS[at.month]}` : null;
  }

  /**
   * "today, 7:00am, London time", the shape every time in this list takes,
   * worked out on `inZone`'s clock when one is given.
   */
  function timeWords(instant, now, zone, inZone) {
    const day = dayWords(instant, now, inZone);
    const clock = clockWords(instant, inZone);
    if (!day || !clock) return null;
    const place = zoneWords(zone);
    return place ? `${day}, ${clock}, ${place} time` : `${day}, ${clock}`;
  }

  /**
   * The zone a row's times are named as, and the zone they are worked out in.
   *
   * A ROUTINE FIRES ON THE SERVER'S CLOCK. When the server reports a zone this
   * window is not in, this window's clock shows the right instant at an hour
   * nobody scheduled: "Every day at 8:00am" beside "Next run: 7:00am". So the
   * times are worked out in the server's zone and named as it, and the time
   * shown is the time the routine fires. Otherwise they are this window's
   * clock, named as the server's zone when it reported one.
   */
  function rowClock(input) {
    const here = (input && input.zone) || null;
    const server = (input && input.serverZone) || null;
    if (server && server !== here) return { zone: server, inZone: server };
    return { zone: server || here, inZone: null };
  }

  /**
   * Whether this window cannot work any time out in `inZone`.
   *
   * A server can report a zone this window's runtime has no data for, which
   * an older browser's zone data can do. Then every time on the row comes back
   * as nothing, so each line that carries one leaves the time out, rather than
   * print an empty word in its place or fall back to this window's clock.
   * Asked of a fixed instant, because whether Intl knows a zone does not
   * depend on when, and this module reads no clock.
   */
  function zoneUnreadable(inZone) {
    return !!inZone && !wallClock(new Date(0), inZone);
  }

  /**
   * The plain sentence a routine reads as: its schedule, then the skill it
   * runs.
   *
   * READ THROUGH THE EDITOR'S OWN REOPEN AND WORDS, never formatted from the
   * string. A schedule the editor never offered has no plain words, so it
   * assembles into nothing rather than into a sentence that reads as though
   * the product understood it, and the row says a schedule exactly as the
   * editor's preview does.
   */
  function scheduleWords(schedule) {
    const words = editor.whenWords(editor.readSchedule(schedule), true);
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : null;
  }

  /**
   * The same sentence, as the two pieces it is made of.
   *
   * WHY THE PARTS RATHER THAN A SPLIT AT THE VIEW. The skill name is the one
   * reachable thing on a row, so the view has to draw it inside its own
   * element. Recovering it from the assembled string means matching
   * user-written text inside escaped markup, which is exactly the class of
   * thing the namesake counter above exists to avoid: a routine may be called
   * "run: something", and a name carrying a bracket or an ampersand does not
   * come back out of escaped markup as it went in.
   *
   * SO THE MODEL RETURNS THE PIECES AND THE VIEW COMPOSES THEM, which keeps
   * every word of this sentence asserted here rather than in a DOM test. The
   * assembled sentence is built FROM the parts rather than beside them, so the
   * two cannot say different things.
   *
   * `lead` carries its own trailing space. A caller that concatenates gets the
   * sentence back exactly; a caller that puts the name in its own element gets
   * the space on the outside of it, where a link's underline does not reach.
   */
  function sentenceParts(input) {
    const words = scheduleWords(input && input.schedule);
    const name = (input && input.name) || null;
    if (!words || !name) return null;
    return { lead: `${words}, run: `, name: name };
  }

  function routineSentence(input) {
    const parts = sentenceParts(input);
    return parts ? `${parts.lead}${parts.name}` : null;
  }

  /**
   * Which of the four states this routine is in, or null.
   *
   * WHAT HAPPENED LAST IS THE LATER OF TWO FACTS, and they come from two
   * stores that are kept apart for a reason stated at each of them: the run
   * state, which says when a run last happened and how it ended, and the slot
   * records, which say a scheduled slot went by while nobody was watching.
   * This reads both and writes to neither.
   *
   * A run still in flight names nothing. The run state holds one slot per
   * routine, so while a run is going there is no completed outcome to report,
   * and the row falls back to the single line revision 6 drew.
   */
  /**
   * Whether the most recent COMPLETED run failed.
   *
   * SEPARATED FROM `outcomeOf` BECAUSE TWO SURFACES ASK TWO DIFFERENT
   * QUESTIONS, and reading them as one question is what made this wrong.
   *
   * A ROW asks what happened most recently, which is the later of a run and a
   * slot that went by unserved, so a miss after a failure is what the row
   * says: it is the newer fact and it is the one that explains why nothing
   * has run since.
   *
   * THE RAIL asks whether the last completed run failed, full stop. A failure
   * followed by a night with the machine shut is still a failure nobody has
   * seen, and letting the miss mask it would hide the only alarming state in
   * the product behind the most ordinary event there is. So the dot is
   * decided here and the row's wording is decided by `outcomeOf`, which leans
   * on this for its own failure branch so the two cannot disagree about what
   * a failure IS while disagreeing about what masks it.
   *
   * A run still in flight has no completed outcome to report, and a routine
   * that has never run has none either.
   */
  function lastCompletedRunFailed(input) {
    const statusWord = (input && input.lastRunStatus) || null;
    if (statusWord === 'running') return false;
    if (!asDate(input && input.lastStart)) return false;
    // A run the process died inside did not succeed. It borrows the failure
    // tone rather than adding a fifth state nothing in the frame draws.
    return statusWord === 'failed' || statusWord === 'interrupted';
  }

  function outcomeOf(input) {
    const started = asDate(input && input.lastStart);
    const missedSlot = asDate(input && input.missedSlot);
    const statusWord = (input && input.lastRunStatus) || null;
    if (statusWord === 'running') return null;
    // A ROUTINE NOBODY TURNED ON DID NOT MISS ANYTHING.
    //
    // The slot store records every scheduled slot that went by unobserved, for
    // every routine, whatever the gate would have said about running it. That
    // split is deliberate: the store keeps the facts, and what to make of them
    // is decided here.
    //
    // Here, the missed line names its own cause: "Rundock was closed at 7:00am
    // yesterday". For a routine nobody has ever turned on, that cause is
    // false. Rundock may have been open all night; the routine was never in
    // service. It would also sit directly above an offer to turn the routine
    // on, so the row would explain an absence by an event that did not happen
    // and then offer to fix a different thing.
    //
    // ONLY THE MISSED OUTCOME IS WITHHELD. A run that happened, or failed, is
    // real history from when this routine was running, and hiding that would
    // be suppressing the truth rather than declining to invent it.
    // WITHHELD, NOT SHORT-CIRCUITED, and the difference is a run somebody
    // needs to see. Returning null here hid the whole status rather than the
    // missed outcome, so a routine that ran, failed, was switched off and then
    // had a slot pass went silent about the failure: the missed slot is the
    // newer fact, so this is the branch taken, and there is a real run
    // underneath it. Skipping only the outcome lets the evaluation below
    // report what actually happened.
    const heldBack = input && input.enabled === false;
    if (missedSlot && (!started || missedSlot > started) && !heldBack) return 'missed';
    if (!started) return null;
    // A DELIBERATE STOP IS ITS OWN OUTCOME, checked before the time-based
    // reading because a stopped run that started on time is not "Ran".
    if (statusWord === 'cancelled') return 'stopped';
    if (lastCompletedRunFailed(input)) return 'failed';
    const lastSlot = asDate(input && input.lastSlot);
    // How late the run STARTED, with nothing about how long it then took.
    if (lastSlot && started - lastSlot >= CATCH_UP_AFTER_MS) return 'caught-up';
    return 'on-time';
  }

  /**
   * What happened last time, in the words and the tone that state gets.
   *
   * Ran late names BOTH times, the actual and the due, so it is legible as a
   * delay rather than an event with no explanation. Missed names the cause,
   * Rundock being closed, and the slot it was closed through.
   *
   * A MONTHLY ROUTINE NAMES DATES. Its slot can be weeks before the run that
   * served it, so the due time carries its date, and a missed slot, which the
   * scheduler records only once its month has closed, says the month ended
   * first. Which form a routine is comes from the server (`scheduleKind`).
   */
  function runStatus(input) {
    const kind = outcomeOf(input);
    if (!kind) return null;
    const now = asDate(input && input.now);
    const { zone, inZone } = rowClock(input);
    const monthly = input.scheduleKind === 'monthly';
    const outcome = OUTCOMES[kind];
    // In a zone this window cannot read, the outcome is said with no time.
    if (zoneUnreadable(inZone)) return { kind: kind, tone: outcome.tone, lead: outcome.lead, text: outcome.lead };
    let text = null;
    if (kind === 'missed') {
      const slot = asDate(input.missedSlot);
      const place = zoneWords(zone);
      const when = `${clockWords(slot, inZone)} ${monthly ? dateWords(slot, inZone) : dayWords(slot, now, inZone)}`;
      text = `Missed: Rundock was closed at ${place ? `${when}, ${place} time` : when}`;
      if (monthly) text += ', and not opened again before the month ended.';
    } else if (kind === 'caught-up') {
      const due = monthly ? `${dateWords(input.lastSlot, inZone)}, ${clockWords(input.lastSlot, inZone)}` : clockWords(input.lastSlot, inZone);
      text = `Ran late: ${timeWords(input.lastStart, now, null, inZone)}. Due ${due}.`;
    } else if (kind === 'failed') {
      text = `Failed: ${timeWords(input.lastStart, now, zone, inZone)}`;
      // From the second in a row, how many and since when, as the notice says.
      const streak = input.streak;
      if (streak && streak.count > 1) text += `. ${streak.count} in a row since ${dateWords(streak.since, inZone)}`;
    } else if (kind === 'stopped') {
      text = `Stopped ${timeWords(input.lastStart, now, zone, inZone)}`;
    } else {
      text = `Ran ${timeWords(input.lastStart, now, zone, inZone)}`;
    }
    return { kind: kind, tone: outcome.tone, lead: outcome.lead, text: text };
  }

  /**
   * Whether anything on the team is in the one state the rail is allowed to
   * alarm about.
   *
   * THIS IS THE THREE-TONE RULING REACHING THE CHROME. A catch-up is a
   * success, a run in flight has no outcome yet, a slot that went by unserved
   * is history, and a paused routine is not going to run. Only a real failure
   * is a failure, and a dot that rose on anything else would teach its reader
   * to ignore the one signal that matters.
   *
   * PAUSED IS EXCLUDED BEFORE THE QUESTION IS ASKED, and it has to be rather
   * than merely happening to be. A paused routine has no next run by
   * definition, so it can never succeed again, so a dot raised by one could
   * never be cleared by the rule that clears dots. It would sit on the rail
   * until the routine was resumed or deleted, which is a permanent alarm about
   * something the user has already decided to stop.
   *
   * A LATER MISSED SLOT DOES NOT MASK A FAILURE HERE, which is where this
   * parts company with what a row says. See `lastCompletedRunFailed`.
   *
   * @param {Array<{lastStart?: any, lastRunStatus?: string|null, lastSlot?: any,
   *   missedSlot?: any, paused?: boolean}>} [list]
   */
  function anyFailure(list) {
    const routines = Array.isArray(list) ? list : [];
    return routines.some(routine => !(routine && routine.paused) && lastCompletedRunFailed(routine));
  }

  /**
   * Whether anything OTHER than the switch would stop this routine running.
   *
   * IT ASKS TWO QUESTIONS AND A CONTRIBUTOR SYNCING IT MUST KEEP BOTH.
   *
   * The first is what the scheduler's own gate would refuse, and that half
   * MIRRORS `routineRefusal` IN lib/scheduler.js: it refuses for paused, then
   * an unsupported run target, then a routine with no prompt to send, then
   * the switch, and getNextRun refuses a schedule it cannot parse. A row that
   * offers to turn a routine on is claiming every one of those would let it
   * through, so those two lists have to be found together. `enabled` is
   * deliberately the word this consumer ignores: it answers what would stop
   * the routine BESIDES the switch the offer is about, and the scheduler
   * reports the switch LAST for exactly this reader, so 'enabled' arriving
   * here means the switch is the only thing in the way and the offer's
   * sentence is true. Reported first, it shadowed a missing prompt or an
   * unsupported target and the offer promised a run the tick would refuse.
   *
   * The second is whether any scheduler would look at this routine at all,
   * which is the workspace check below. It has no counterpart in
   * `routineRefusal` and never will: the gate only ever sees routines from the
   * workspace the server is serving, so a routine somewhere else never reaches
   * it to be refused. Read as a pure mirror, that branch looks like an
   * unmatched extra and the next person to reconcile the two lists deletes it.
   *
   * A BOOLEAN, because that is all the answer is used for. It named the
   * deciding field for a while and nothing ever read the name.
   *
   * IT NEVER DECIDES WHETHER ANYTHING RUNS. It decides whether a sentence on a
   * row is true. The gate is the server's and stays there.
   *
   * The run target is read through the editor's own list rather than a literal
   * here, so which targets work is stated in one place.
   *
   * @param {{paused?: boolean, runOn?: any, schedule?: any, scheduleReadable?: boolean}} [input]
   */
  // The refusal words this row understands, named so the walk that reads the
  // scheduler's routineRefusal out of its source can prove the two lists are
  // one: a reason added there without a word here fails a test.
  const REFUSALS_UNDERSTOOD = ['paused', 'enabled', 'runOn', 'prompt', 'approval'];

  function somethingElseStopsIt(input) {
    if (!input) return false;
    // THE TICK'S OWN ANSWER, published beside the roster, is the single
    // source for the reasons the tick owns. 'enabled' alone does not stop
    // the offer, because flipping enabled is the thing the offer does; any
    // other reason, including one this row has never heard of, stops it,
    // which is the fail-safe direction for a sentence that promises a run.
    if (input.refusal !== undefined) {
      if (input.refusal !== null && input.refusal !== 'enabled') return true;
    } else if (input.paused) return true;
    // ASKED OF THE SCHEDULE ITSELF, NOT OF THE LINE THE ROW WOULD DRAW.
    //
    // This used to lean on scheduleProblem, which deliberately says nothing
    // about a routine whose schedule is absent or blank, on the grounds that
    // telling somebody to change a schedule they never wrote answers a
    // question nobody asked. That is the right rule for what to SAY and the
    // wrong one for what would RUN: a routine with no schedule can never run,
    // so leaning on the wording let the offer promise a run there.
    if (!canProduceARun(input)) return true;
    // AND NEITHER IS A ROUTINE WITH NOTHING TO SEND. The gate refuses it on
    // the same tick it would have run, so an offer here would promise a run
    // that the press cannot deliver, on a row that is already carrying the
    // thing to fix first.
    if (input.refusal === undefined && !hasPromptToRun(input)) return true;
    // A ROUTINE NOTHING IS SERVING IS NOT STARTED BY TURNING IT ON, and the
    // offer's whole value is that it says what pressing it does. There is one
    // scheduler and it is somewhere else, so the switch is not what is holding
    // this routine back and moving it would promise a run that the press
    // cannot deliver.
    if (!isServed(input)) return true;
    // A roster that did not name a run target says nothing, for the same
    // reason an absent scheduleReadable says nothing: silence is not a fault.
    if (input.refusal === undefined && input.runOn !== undefined && input.runOn !== null) {
      const option = editor.runOnOption(input.runOn);
      if (!option || !option.selectable) return true;
    }
    return false;
  }

  /**
   * Whether this routine's schedule could ever produce a run.
   *
   * Two ways it cannot: there is no schedule, or the scheduler has said it
   * cannot read the one there is. The first is answered here because a missing
   * value needs no grammar to judge; the second is the server's answer, and an
   * absent `scheduleReadable` is not taken as a fault.
   */
  function canProduceARun(input) {
    const schedule = input && input.schedule;
    if (typeof schedule !== 'string' || !schedule.trim()) return false;
    return input.scheduleReadable !== false;
  }

  /**
   * Whether the row must say this routine will never fire, and what to change.
   *
   * ASKED OF THE SERVER'S ANSWER, NEVER RE-DERIVED HERE. Whether a schedule
   * parses is the scheduler's question, and its grammar lives beside the tick.
   * A second copy on this side would be free to disagree with the tick about
   * which routines can ever run. It is also not the same question as whether
   * `scheduleWords` has plain words to show: the editor offers times on the
   * half hour, so `every day at 07:03` has no words and runs perfectly well,
   * and a row judging readability that way would accuse a working routine.
   *
   * AN EXPLICIT FALSE AND NOTHING ELSE. A roster that did not carry the field
   * says nothing rather than accusing every routine on it, because the field is
   * new and silence must not become a complaint.
   *
   * AND A ROUTINE WITH NO SCHEDULE AT ALL IS LEFT ALONE. That is a different
   * fault, and telling its owner to change a schedule they never wrote is an
   * answer to a question nobody asked.
   *
   * THE BODY FOR A DAY 29 TO 31 IS THE SERVER'S ANSWER TOO, sent beside the
   * verdict as `unreadableMonthDay`, for the same reason: reading those days
   * here would be a second copy of the grammar.
   *
   * @param {{schedule?: any, scheduleReadable?: boolean, unreadableMonthDay?: {day: number, time: string}|null}} [input]
   */
  function scheduleProblem(input) {
    if (!input || input.scheduleReadable !== false) return null;
    const schedule = input.schedule;
    if (typeof schedule !== 'string' || !schedule.trim()) return null;
    const fact = input.unreadableMonthDay;
    const body = fact
      ? SCHEDULE_PROBLEM.monthDay.replace('{day}', () => String(fact.day)).replace('{time}', () => fact.time)
      : SCHEDULE_PROBLEM.body;
    return { lead: SCHEDULE_PROBLEM.lead, body, text: `${SCHEDULE_PROBLEM.lead} ${body}` };
  }

  /**
   * Whether this routine has an instruction to send.
   *
   * MIRRORS `hasRunnablePrompt` IN lib/agents/routines.js, which is what the
   * tick's refusal gate reads. The two have to agree, and this one is asked
   * here rather than carried on the roster for a reason worth stating, because
   * it is the opposite of the choice `scheduleReadable` makes two functions
   * up: whether a schedule PARSES needs the scheduler's grammar, and a second
   * copy of that grammar on this side would be free to disagree with the tick
   * about which routines can ever run. Whether a value is text needs no
   * grammar, the prompt is already on the roster, and asking a question with
   * one answer produces no second answer to disagree with.
   *
   * A BLANK PROMPT IS THE SAME NOTHING AS AN ABSENT ONE, exactly as the data
   * model has it: a prompt of spaces is not an instruction, and a run spent on
   * one is a run spent asking an agent to act on whitespace.
   *
   * SILENCE IS NOT A FAULT, which is the rule every new row field follows
   * here. A caller that did not send the field at all is not describing a
   * routine with nothing to say, and reading that as one would accuse every
   * row built without a prompt.
   *
   * @param {{prompt?: any}} [input]
   */
  function hasPromptToRun(input) {
    const prompt = input ? input.prompt : undefined;
    if (prompt === undefined) return true;
    return typeof prompt === 'string' && prompt.trim() !== '';
  }

  /**
   * Whether the row must say this routine has nothing to say, and what to add.
   *
   * @param {{prompt?: any}} [input]
   */
  function promptProblem(input) {
    if (hasPromptToRun(input)) return null;
    return { text: `${PROMPT_PROBLEM.lead} ${PROMPT_PROBLEM.body}` };
  }

  /**
   * A workspace path as the name a person would call it.
   *
   * The last segment, split on either separator, because the same folder is
   * written with backslashes on one machine and slashes on another and a
   * reader calls it the same thing on both. Empty segments are dropped, so a
   * trailing separator names the folder rather than nothing.
   */
  function workspaceWords(dir) {
    const parts = workspaceSegments(dir);
    return parts.length ? parts[parts.length - 1] : null;
  }

  /**
   * The two workspaces as names a person could tell apart.
   *
   * WHY THE LAST SEGMENT IS NOT ALWAYS ENOUGH. Two workspaces can be called the
   * same thing: `~/Work/Notes` and `~/Personal/Notes` both reduce to "Notes",
   * and a header reading "These are the routines in Notes. Rundock has moved to
   * Notes" names one workspace twice while the reader's whole problem is
   * telling those two apart. That is worse than the silence this replaced,
   * because it reads as a bug in the product rather than as a fact about it.
   *
   * So when both reduce to the same words, each grows by one segment at a time
   * until they differ or there is nothing left to add. Only as far as it has
   * to: a reader with no collision keeps the short name.
   *
   * @param {any} mine the workspace the listed routines were read from
   * @param {any} serving the workspace the scheduler is serving
   */
  function workspaceNames(mine, serving) {
    const a = workspaceSegments(mine);
    const b = workspaceSegments(serving);
    // Nothing to tell apart: one of them is absent, or they are the same
    // workspace. Growing a name against itself walks to the whole path and
    // hands the reader a file path where a name would do.
    if (!a.length || !b.length || mine === serving) {
      return { mine: workspaceWords(mine), serving: workspaceWords(serving) };
    }
    let depth = 1;
    const say = (parts, n) => parts.slice(Math.max(0, parts.length - n)).join('/');
    while (say(a, depth) === say(b, depth) && (depth < a.length || depth < b.length)) depth++;
    return { mine: say(a, depth), serving: say(b, depth) };
  }

  function workspaceSegments(dir) {
    if (!dir || typeof dir !== 'string') return [];
    return dir.split(/[\\/]+/).filter(Boolean);
  }

  /**
   * Whether the scheduler is serving the workspace these routines came from.
   *
   * BOTH VALUES COME FROM THE SERVER, AND THAT IS THE WHOLE OF WHY THIS CAN BE
   * A STRING COMPARISON. `workspace` is stamped on each routine by the code
   * that read it, out of the server's own workspace root; `servingWorkspace`
   * is that same root, sent by the server on the roster message and on every
   * switch. Two copies of one string, so a trailing separator, a resolved
   * symlink or a separator style cannot make a served routine look dormant.
   *
   * IT IS NOT THE PATH THE WINDOW REMEMBERS OPENING. That value is this
   * window's own record of what its reader picked, and another window can move
   * the server out from under it. Compared against that, a window handed the
   * new workspace's roster would call every routine in it dormant at the exact
   * moment those were the only routines running, which is the inverse of the
   * truth on both sides.
   *
   * SILENCE IS NOT A DISAGREEMENT, the same rule `scheduleReadable` follows. A
   * routine that arrives carrying no workspace, or a caller that did not say
   * which workspace is being served, has not said anything is dormant, and
   * accusing every row on a roster that predates these fields would be a
   * complaint invented out of a missing key.
   *
   * @param {{workspace?: any, servingWorkspace?: any}} [input]
   */
  function isServed(input) {
    const mine = input && input.workspace;
    if (typeof mine !== 'string' || !mine) return true;
    const serving = input ? input.servingWorkspace : undefined;
    // NEVER TOLD. Silence is not a disagreement, the same rule
    // `scheduleReadable` follows: a caller that did not say what is being
    // served has not said this routine is dormant, and accusing every row on a
    // roster that predates the field would be a complaint invented out of a
    // missing key.
    if (serving === undefined) return true;
    // TOLD THAT NOTHING IS. A workspace whose folder has gone leaves the
    // server serving none, and these routines are as dormant as they would be
    // if it had moved somewhere else.
    if (serving === null) return false;
    if (typeof serving !== 'string' || !serving) return true;
    return mine === serving;
  }

  /**
   * Whether the row must say this routine is not being served, and where the
   * scheduler went.
   *
   * A NOTE AND NOT A PROBLEM, which is why it is neither named nor toned like
   * `scheduleProblem`. That one is a fault in the routine that only the person
   * who wrote the file can fix. This is a standing fact about where Rundock
   * currently is, the routine is exactly as it should be, and the moment the
   * server comes back to this workspace the line goes and the row runs.
   *
   * Withheld when the serving path has no readable name, because the whole
   * value of the sentence is naming where Rundock went, and a sentence with an
   * empty slot in it is worse than the silence this replaced.
   *
   * @param {{workspace?: any, servingWorkspace?: any}} [input]
   */
  function workspaceNote(input) {
    if (isServed(input)) return null;
    const serving = workspaceNames(input.workspace, input.servingWorkspace).serving;
    const body = serving
      ? NOT_SERVED.body.replace('{serving}', () => serving)
      : NOT_SERVED.nowhere;
    return { text: `${NOT_SERVED.lead} ${body}` };
  }

  /**
   * The offer to turn a held-back routine on, or nothing.
   *
   * READ OFF AN EXPLICIT FALSE, never off a falsy value. A routine that
   * arrives from somewhere carrying no `enabled` at all is not a routine
   * somebody declined to run; it is a caller that did not send the field, and
   * drawing an offer on a routine that is already running invites a reader to
   * break it. The data model has already turned an absent key into a real
   * false by the time anything here sees it.
   *
   * @param {{enabled?: boolean}} [input]
   */
  /**
   * The sentence and label for a row whose consent has lapsed, or nothing.
   * Answers both pausedState (the consent-paused state) and nextRunLabel
   * (no next run is promised on such a row).
   *
   * SHOWN ONLY ON THE PUBLISHED WORD. The scheduler decides whether a plan is
   * approved (the hash comparison lives beside the tick), and the row
   * consumes its published refusal rather than growing a second copy of the
   * rule. A roster without the field draws no consent line, the honest
   * reading of a server that predates the feature. The sentence names that
   * what the routine runs has changed; the plan itself is the row's first
   * line, so it is not repeated here.
   */
  function approvalOffer(input) {
    if (!input || input.refusal !== 'approval') return null;
    // CHANGED DELIBERATELY. This read "Waiting for your approval ..." beside
    // an Approve link, next to a pause control implying the routine was live.
    // Now the row reads as PAUSED, one sentence and one action, and says WHY:
    // a plan change rendered like a self-applied pause gets resumed
    // reflexively, which is what the mechanism exists to prevent.
    // A routine nobody has ever approved has not changed since anything: it
    // is waiting for its first approval, as every routine a package brings
    // in switched off is. Only an explicit false says so; a roster without
    // the field keeps the changed wording it always had.
    if (input.approvedBefore === false) return { text: PAUSED_WORDS.firstApproval, label: PAUSED_WORDS.consentAction };
    return { text: PAUSED_WORDS.consent, label: PAUSED_WORDS.consentAction };
  }

  // The two ways a row can be paused, in words that differ as the tones do.
  const PAUSED_WORDS = {
    self: 'Paused',
    selfAction: 'Resume',
    consent: 'Paused: what this runs has changed since you last approved it.',
    firstApproval: 'Waiting for your approval before its first run.',
    consentAction: 'Review and resume',
  };

  /**
   * Which of the two paused states this row is in, or nothing. The consent
   * state is READ OFF THE PUBLISHED REFUSAL, never a second copy of the
   * rule; both paused and unapproved reports the pause, the person's latest
   * act. `action` names the message the line's one control sends.
   */
  function pausedState(input) {
    if (!input) return null;
    if (input.paused) {
      return { kind: 'self', text: PAUSED_WORDS.self, label: PAUSED_WORDS.selfAction, action: 'set_routine_paused' };
    }
    const consent = approvalOffer(input);
    if (consent) return { kind: 'consent', text: consent.text, label: consent.label, action: 'approve_routine_plan' };
    return null;
  }

  // What a run in flight says, by who started it.
  const RUNNING_WORDS = { scheduled: 'Still going', manual: 'Running now (started manually)' };

  /**
   * The run going right now, in words, or nothing. Read off the roster's
   * in-flight fact; the state slot's 'running' is the second reading, for a
   * roster that predates the fact, and can only describe a tick's run.
   */
  function liveRun(input) {
    if (!input) return null;
    if (input.running) return { text: input.running.trigger === 'manual' ? RUNNING_WORDS.manual : RUNNING_WORDS.scheduled };
    if (input.lastRunStatus === 'running') return { text: RUNNING_WORDS.scheduled };
    return null;
  }

  /**
   * The Run control: on every row, disabled exactly while a run is in
   * flight. IT READS THE IN-FLIGHT FACT AND DERIVES NOTHING: the state slot
   * ignores a pressed run, and the refusal would withhold it from exactly
   * the routine a person most wants to press Run on.
   */
  function runControl(input) {
    const running = !!(input && input.running);
    return { label: running ? 'Run in progress' : 'Run now', disabled: running };
  }

  function enableOffer(input) {
    if (!input || input.enabled !== false) return null;
    // AND ONLY WHEN TURNING IT ON WOULD ACTUALLY START IT.
    //
    // The offer's whole value is that it says what pressing it does. On a row
    // where something ELSE also stops the routine, that sentence is false:
    // pressing it starts nothing. A routine that predates the scheduler and
    // carries a cron schedule is both at once, and it is not a corner case,
    // it is every pre-existing cron routine after an upgrade, because the
    // migration fills `enabled: false` and never touches a schedule.
    //
    // WITHHELD RATHER THAN REWORDED. There is nothing truthful a Turn on
    // control can promise on a row that will not run once it is pressed, and
    // the row already carries the thing that must be fixed first. When that is
    // fixed the offer appears, which is the order the work has to happen in
    // anyway.
    if (somethingElseStopsIt(input)) return null;
    // The instant is the one the next-run line would have rendered, so the
    // offer and the row cannot disagree about when this routine is due. It is
    // absent exactly when the scheduler has nothing to say, which is when this
    // says nothing too rather than inventing a time.
    const when = asDate(input.nextRun);
    const now = asDate(input.now);
    const clock = rowClock(input);
    let timing = '';
    // In a zone this window cannot read, the offer names no time.
    if (when && now && !zoneUnreadable(clock.inZone)) {
      timing = when <= now
        ? ` ${NOT_ENABLED.catchUpGone}`
        : ` ${NOT_ENABLED.catchUpAhead.replace('{when}', () => timeWords(when, now, clock.zone, clock.inZone))}`;
    }
    return {
      text: `${NOT_ENABLED.lead} ${NOT_ENABLED.body}${timing}`,
      label: NOT_ENABLED.label,
    };
  }

  /**
   * When it runs next, or that it is paused.
   *
   * THE INSTANT IS NOT DECIDED HERE. It arrives already computed, by one path
   * shared by every row, and this renders whatever it is handed. That is what
   * keeps a missed row's next-run value out of reach of a copy decision: a
   * missed row pairs with a next run TODAY, and it does so because the instant
   * says today, not because this function has a branch for it.
   */
  function nextRunLabel(input) {
    if (input && input.paused) return { text: 'Paused', className: 'next-run paused-label' };
    // A routine whose consent was withdrawn is paused too, and promises no
    // next run: the consent line takes this line's place.
    if (approvalOffer(input)) return null;
    // A ROUTINE NOBODY HAS TURNED ON PROMISES NOTHING, and the guard is here
    // rather than at the caller because the instant is real. The server works
    // a next run out from the schedule alone, so a routine the upgrade held
    // back still arrives carrying tomorrow's slot, and rendering it would put
    // "Next run: tomorrow, 7:00am" on something that will never run. That is
    // worse than silence: it is the exact reassurance the reader came for.
    // The offer takes this line's place on the row.
    if (input && input.enabled === false) return null;
    // ROUTINES OFF ON THIS COMPUTER: none of them runs here on a schedule, so
    // every row says so where its next run would be, in a pause's quiet tone.
    // After a routine nobody turned on, whose offer is the same one it gets
    // with routines on: Turn on writes the agent file, which every computer
    // reads. Not when Rundock has moved elsewhere, where the row's note says
    // more.
    if (input && input.offHere && isServed(input)) return { text: HERE.row, className: 'next-run paused-label', off: true };
    // Nor does a routine whose schedule nothing here can read. The server does
    // not supply an instant for one today, so on that path this changes
    // nothing; it is here for the row that carries both, which is a state the
    // combination sweep in test/unit/routines-model.test.js builds and which
    // fails without this line. A time against a routine that will never fire
    // is the same false promise the offer is withheld for.
    if (input && input.scheduleReadable === false) return null;
    // NOR DOES A ROUTINE WITH NO PROMPT. The instant is real here in a way it
    // is not above: the schedule parses, so the server computes a next run and
    // sends it, and the gate then refuses the routine when that instant
    // arrives. Rendering it would put "Next run: tomorrow, 7:00am" on a row
    // that will never run, which is the exact reassurance the reader came for.
    // The fault line takes its place.
    if (!hasPromptToRun(input)) return null;
    // NOR DOES A ROUTINE THE SCHEDULER HAS MOVED AWAY FROM. The instant is
    // real: it is computed from the schedule alone, so a routine read out of
    // any workspace arrives carrying its next slot. Drawing it here would put
    // "Next run: tomorrow, 7:00am" on a routine nothing is going to fire,
    // which is the exact reassurance the reader came for and the one this row
    // must not give. The note below takes its place.
    if (!isServed(input)) return null;
    // A MONTHLY SLOT THE TICK STILL OWES. The server names a monthly slot that
    // has passed only when the tick will fire it (it steps over one that was
    // never owed), so with no refusal it is a catch-up a moment away, and a
    // time in the past would read as a fault. Daily and weekly keep theirs.
    const at = asDate(input.nextRun);
    const now = asDate(input.now);
    const clock = rowClock(input);
    // In a zone this window cannot read, no next run rather than one with no time.
    if (zoneUnreadable(clock.inZone)) return null;
    if (input.scheduleKind === 'monthly' && !input.refusal && at && now && at <= now) {
      return { text: `Next run: shortly. It was due ${dateWords(at, clock.inZone)}, ${clockWords(at, clock.inZone)}.`, className: 'next-run' };
    }
    // A SLOT A SET OF DAYS STILL OWES, which can only be today's: a chosen
    // day's slot is caught up that day or not at all.
    if (input.scheduleKind === 'days' && !input.refusal && at && now && at <= now) {
      return { text: `Next run: shortly. It was due ${dayWords(at, now, clock.inZone)}, ${clockWords(at, clock.inZone)}.`, className: 'next-run' };
    }
    const words = timeWords(input && input.nextRun, input && input.now, clock.zone, clock.inZone);
    if (!words) return null;
    return { text: `Next run: ${words}`, className: 'next-run' };
  }

  /**
   * The list in the order a reader needs it: soonest next run first.
   *
   * WHY THIS IS NOT THE ORDER THE ROSTER HANDS OVER. The roster is file order,
   * which is the order routines happen to have been written in, and that is
   * arbitrary to everyone except whoever wrote the file. Invisible at nine
   * routines and the thing that makes this view unusable at thirty, and no
   * agent filter fixes it: whichever agent is selected, the rows underneath
   * are still in an order nobody chose.
   *
   * THREE BANDS, AND THE THIRD IS THE ONE WITH A RULE ATTACHED. A routine with
   * a next run sorts by it. A routine with none, because its schedule is one
   * the editor never offered and therefore has no computable slot, cannot be
   * placed on the timeline at all, so it sits after everything that can be.
   * Paused routines go last as a group: a paused routine has no next run by
   * definition, and mixing it into the band above would put "nothing is
   * scheduled" and "this will not run" in one undifferentiated tail.
   *
   * STABLE WITHIN EACH BAND, which is the whole of the paused rule and half of
   * the other two. Array sort has been required to be stable since ES2019, so
   * two routines due at the same instant, and every paused routine, keep the
   * order the roster gave them. The alternative is a list that reshuffles
   * itself on every redraw for no reason a reader could see.
   *
   * NOTHING HERE READS A CLOCK. Sorting by instant needs no `now`: which of
   * two runs comes first does not depend on when the question is asked.
   *
   * @param {any[]} list
   * @param {(item: any) => {nextRun?: any, paused?: boolean}} [read] where the
   *   two facts sit on an item. Defaults to the item itself, so this module's
   *   own tests can drive it with the two facts and nothing else, and the view
   *   can hand over its own entry shape without this knowing anything about it.
   */
  function orderByNextRun(list, read) {
    const facts = typeof read === 'function' ? read : (item => item);
    const band = (item) => {
      const f = facts(item) || {};
      if (f.paused) return 2;
      return asDate(f.nextRun) ? 0 : 1;
    };
    // ONLY THE FIRST BAND IS SORTED BY TIME, and the guard is the rule rather
    // than a shortcut. A paused routine can still carry the instant it WOULD
    // have run at, so comparing instants across the paused band puts a paused
    // routine that kept its next run behind one that has none, which is an
    // order derived from a fact the reader was told does not apply. Paused is
    // a band, not a time; so is having no next run at all.
    const at = (item) => asDate((facts(item) || {}).nextRun).getTime();
    // A COPY, NOT THE CALLER'S ARRAY. Array sort reorders in place, and a
    // caller that also holds the roster order for something else would find it
    // silently rewritten. The view counts namesakes in roster order before
    // this runs, and that count is what a delete is addressed by.
    return list.slice().sort((a, b) => {
      const gap = band(a) - band(b);
      if (gap !== 0) return gap;
      return band(a) === 0 ? at(a) - at(b) : 0;
    });
  }

  /** Everything one row shows, as data. */
  function row(input) {
    const option = editor.runOnOption(input && input.runOn);
    return {
      sentence: routineSentence(input),
      // The same sentence in pieces, so the view can make the skill name
      // reachable without matching text back out of its own escaped markup.
      parts: sentenceParts(input),
      meta: (input && input.agentName) || null,
      runsOn: option ? `Runs on ${option.sentence}` : null,
      status: runStatus(input),
      nextRun: nextRunLabel(input),
      // The one row state that carries an action rather than a fact. Null on
      // every other row, so the view draws nothing where there is nothing to
      // offer.
      offer: enableOffer(input),
      // Which paused state the row is in, if either; the run in flight, if
      // one is; and the one-shot control with its disabled state.
      pausedState: pausedState(input),
      live: liveRun(input),
      run: runControl(input),
      // The one thing on a row that is neither history nor a promise: a fault
      // in the routine itself, which only the person who wrote the file can fix.
      scheduleProblem: scheduleProblem(input),
      // The second of the two, and a fault of the same kind: a routine that
      // says when it runs and never says what to do. Its own line rather than
      // a second wording of the schedule fault, because a routine with no
      // prompt usually has a schedule that is perfectly readable.
      promptProblem: promptProblem(input),
      // Where Rundock has gone, said only when it has gone somewhere. Nothing
      // about the routine is wrong, which is why this is a note of its own
      // rather than a second kind of schedule fault.
      workspaceNote: workspaceNote(input),
    };
  }

  /**
   * What deleting this routine stops, said plainly.
   *
   * Names the agent, the routine and the schedule, so the reader knows exactly
   * what will not happen again. Names the thing that does NOT stop, because a
   * user about to delete a routine is entitled to know its output survives.
   * No vague "are you sure".
   */
  function deleteConfirmation(input) {
    const words = scheduleWords(input && input.schedule);
    const agentName = (input && input.agentName) || null;
    const name = (input && input.name) || null;
    const what = agentName && name && words
      ? `This stops ${agentName} running ${name}, ${words.charAt(0).toLowerCase()}${words.slice(1)}. `
      : 'This stops the routine running again. ';
    return {
      title: 'Delete this routine?',
      body: `${what}The file it last updated stays exactly as it is. This can't be undone.`,
      confirmLabel: 'Delete routine',
      cancelLabel: 'Cancel',
    };
  }

  return {
    OUTCOMES, LEAD, HERE, EMPTY, ACTION_PROBLEM, NOT_ENABLED, SCHEDULE_PROBLEM, PROMPT_PROBLEM, NOT_SERVED, CATCH_UP_AFTER_MS,
    actionProblem, emptyState, header, hereSwitch, hereProblem,
    dayWords, clockWords, dateWords, rowClock, zoneWords, timeWords, workspaceWords, workspaceNames,
    scheduleWords, routineSentence, sentenceParts,
    RUN_STATUS_WORDS, REFUSALS_UNDERSTOOD, PAUSED_WORDS, RUNNING_WORDS,
    outcomeOf, lastCompletedRunFailed, anyFailure, runStatus, nextRunLabel, enableOffer, approvalOffer, pausedState, liveRun, runControl, scheduleProblem, promptProblem, isServed, workspaceNote, somethingElseStopsIt, orderByNextRun, row, deleteConfirmation,
  };
}));
