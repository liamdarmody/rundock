'use strict';
// The roster the client actually receives, rendered by the view that actually
// renders it.
//
// WHY THIS FILE EXISTS. Every other test of this list builds its routine
// objects by hand, with nextRun, lastStart, lastSlot and missedSlot already on
// them. That proves the view reads those fields. It says nothing about whether
// anything PUTS them there, so the lines in lib/agents/discovery.js that
// attach them could be deleted and Missed and Ran late would become
// unreachable in the real product with the whole suite green.
//
// That is the door class again, in the data flow rather than in the wiring,
// and the answer is the one that ended it there: a thing is tested by the
// surface it actually reaches a user through. The surface here is the roster
// discoverAgents builds, so this walks the whole way: a real workspace, real
// agent files, the scheduler's two real stores, discoverAgents, and then the
// real view with the real stylesheet.
//
// Every instant is built from local components and read back through local
// getters, and the zone is set before the first require, so nothing here
// describes the machine it runs on.
process.env.TZ = 'Europe/London';

const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf-8');
const { agentFile, makeWorkspace, cleanup } = require('../helpers/workspace.js');
const { invalidateAgentCache, discoverAgents, rosterMessage } = require('../../lib/agents/discovery.js');
const sched = require('../../lib/scheduler.js');
const config = require('../../lib/config.js');

after(cleanup);

// Thursday 20 August 2026, twenty past nine. One agent, four routines, all on
// the same schedule, so the only thing separating the rows is what happened.
const NOW = new Date(2026, 7, 20, 9, 20);
const TODAYS_SLOT = new Date(2026, 7, 20, 7, 0);
const YESTERDAYS_SLOT = new Date(2026, 7, 19, 7, 0);
const TOMORROWS_SLOT = new Date(2026, 7, 21, 7, 0);
const SCHEDULE = 'every day at 07:00';
const iso = (d) => d.toISOString();

const NAMES = ['Ran on time', 'Ran late', 'Missed', 'Failed'];

// What the scheduler's two stores hold in each of the four cases. Written as
// the scheduler itself writes them: `lastRun` is the moment a finished run
// ENDED and `duration` is its length in whole seconds, which is why the row
// cannot read lateness off `lastRun` directly.
function seedStores() {
  const state = {
    // Fired on its slot and then worked for eleven minutes, which is an
    // ordinary length for an agent run. Punctual.
    'piper:Ran on time': { lastRun: iso(new Date(2026, 7, 20, 7, 11, 12)), status: 'completed', duration: 11 * 60 },
    // The machine was shut at 7:00 and opened at 9:14, so this one started
    // late and took two minutes.
    'piper:Ran late': { lastRun: iso(new Date(2026, 7, 20, 9, 16)), status: 'completed', duration: 120 },
    // Last ran two days ago; yesterday's slot went by with nobody watching.
    'piper:Missed': { lastRun: iso(new Date(2026, 7, 18, 7, 0, 30)), status: 'completed', duration: 30 },
    'piper:Failed': { lastRun: iso(new Date(2026, 7, 20, 7, 0, 5)), status: 'failed', duration: 5 },
  };
  const slots = {
    'piper:Ran on time': { due: iso(TODAYS_SLOT), schedule: 'daily:7:0', missed: [] },
    'piper:Ran late': { due: iso(TODAYS_SLOT), schedule: 'daily:7:0', missed: [] },
    'piper:Missed': { due: iso(TODAYS_SLOT), schedule: 'daily:7:0', missed: [{ slot: iso(YESTERDAYS_SLOT) }] },
    'piper:Failed': { due: iso(TODAYS_SLOT), schedule: 'daily:7:0', missed: [] },
  };
  for (const key of Object.keys(sched.routineState)) delete sched.routineState[key];
  Object.assign(sched.routineState, state);
  for (const key of Object.keys(sched.routineSlots.routines)) delete sched.routineSlots.routines[key];
  Object.assign(sched.routineSlots.routines, slots);
}

/** The roster a connected client would be sent, from real files and real stores. */
function roster(fn, seed = seedStores, names = NAMES) {
  const dir = makeWorkspace({
    agents: {
      piper: agentFile({
        name: 'piper', displayName: 'Piper', type: 'specialist', order: 1,
        // enabled, out loud. These four have run history, so they are routines
        // somebody turned on; a fixture leaning on the reader's default would
        // draw four rows offering to turn on routines that have already run.
        routines: names.map(name => ({ name, schedule: SCHEDULE, prompt: 'p', enabled: true })),
      }),
    },
  });
  const originalWorkspace = config.getWorkspace();
  config.setWorkspace(dir);
  invalidateAgentCache();
  const previousDeps = sched.wireSchedulerDeps({ now: () => NOW });
  const stateBefore = JSON.parse(JSON.stringify(sched.routineState));
  const slotsBefore = JSON.parse(JSON.stringify(sched.routineSlots));
  try {
    // Discovery migrates a routine's representation lazily on read, so let that
    // happen before the stores are seeded and the roster is taken.
    discoverAgents();
    invalidateAgentCache();
    seed();
    return fn(discoverAgents());
  } finally {
    config.setWorkspace(originalWorkspace);
    invalidateAgentCache();
    sched.wireSchedulerDeps(previousDeps);
    for (const key of Object.keys(sched.routineState)) delete sched.routineState[key];
    Object.assign(sched.routineState, stateBefore);
    for (const key of Object.keys(sched.routineSlots.routines)) delete sched.routineSlots.routines[key];
    Object.assign(sched.routineSlots, slotsBefore);
  }
}

const EDITOR_MODEL_SRC = read('public', 'schedule-days.js') + read('public', 'routine-editor-model.js');
// Loaded before the routines model, which reads the shared no-guide next step
// off it, in the order index.html loads them.
const SKILLS_MODEL_SRC = read('public', 'skills-model.js');
const MODEL_SRC = read('public', 'routines-model.js');
const VIEW_SRC = read('public', 'views', 'routines.js');
const ROUTINES_CSS = read('public', 'styles', 'views', 'routines.css');

/**
 * The client shell, handed exactly what the server sent.
 *
 * The two globals the shell records off a roster message are seeded here the
 * way that message sets them: the workspace the roster was read from, and the
 * workspace the server said it was serving when it sent it. They are the same
 * value at that moment, which is why one argument sets both; they part company
 * only when a switch is announced afterwards, and the test that drives that
 * runs the real dispatch rather than setting anything.
 */
function render(agents, servingWorkspace) {
  const dom = new JSDOM('<!doctype html><html><head><style>' + ROUTINES_CSS + '</style></head><body>'
    + '<nav class="nav-rail"><button class="nav-item" data-nav="routines"></button></nav>'
    + '<div id="view-routines"><div id="routines-content"></div></div>'
    + '</body></html>', { runScripts: 'dangerously' });
  const w = dom.window;
  w.eval(EDITOR_MODEL_SRC);
  w.eval(SKILLS_MODEL_SRC);
  w.eval(MODEL_SRC);
  w.eval(VIEW_SRC);
  w.agents = agents;
  const roster = servingWorkspace !== undefined ? servingWorkspace : config.getWorkspace();
  w.rosterWorkspacePath = roster;
  w.servingWorkspacePath = roster;
  w.esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  w.ws = { send: () => {} };
  w.routinesNow = () => NOW;
  w.Intl = { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: 'Europe/London' }) }) };
  w.renderRoutines();
  return { w, doc: w.document, dom };
}

/**
 * A named piece of app.js, cut out so it can be RUN rather than matched.
 *
 * The extraction asserts the piece EXISTS, so a renamed or deleted one fails
 * here instead of yielding an empty body that then passes every assertion
 * about what it did not do.
 */
function appPiece(src, pattern, label) {
  const found = src.match(pattern);
  assert.ok(found && found[1] && found[1].trim(), `app.js no longer carries ${label}`);
  return found[1];
}

const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();

// The row for a named routine, rather than the row in a given position. The
// list is ordered by next run, so a position names whichever routine that
// ordering puts there, which is not what a claim about the missed row means.
function rowNamed(doc, name) {
  const found = [...doc.querySelectorAll('.routine-row')]
    .filter(r => text(r.querySelector('.rr-sentence')).includes(name));
  assert.strictEqual(found.length, 1, `expected exactly one row for "${name}"`);
  return found[0];
}

describe('the roster carries what the row renders', () => {
  test('the four rows the locked frame draws come out of a real workspace', () => {
    roster((agents) => {
      const { doc, dom } = render(agents);
      const rows = [...doc.querySelectorAll('.routine-row')];
      assert.strictEqual(rows.length, 4);
      // In next-run order, which puts the missed row first: out of a real
      // workspace, it is the only one of the four due again today.
      assert.deepStrictEqual(rows.map(r => text(r.querySelector('.run-status'))), [
        'Missed: Rundock was closed at 7:00am yesterday, London time',
        'Ran today, 7:00am, London time',
        'Ran late: today, 9:14am. Due 7:00am.',
        'Failed: today, 7:00am, London time',
      ]);
      assert.deepStrictEqual(rows.map(r => r.querySelector('.run-status').className), [
        'run-status neutral', 'run-status ok', 'run-status ok-quiet', 'run-status failed',
      ]);
      assert.deepStrictEqual(rows.map(r => text(r.querySelector('.next-run'))), [
        'Next run: today, 7:00am, London time',
        'Next run: tomorrow, 7:00am, London time',
        'Next run: tomorrow, 7:00am, London time',
        'Next run: tomorrow, 7:00am, London time',
      ]);
      dom.window.close();
    });
  });

  // Each of these is a separate field on the roster, and each has one line in
  // discovery attaching it. Naming them one at a time says which line is load
  // bearing rather than leaving one assertion to cover four.
  test('a run that took eleven minutes still reads as punctual, end to end', () => {
    roster((agents) => {
      const { doc, dom } = render(agents);
      const first = rowNamed(doc, 'Ran on time');
      assert.strictEqual(text(first.querySelector('.run-status')), 'Ran today, 7:00am, London time',
        'the row is reading a completion time, so a long run reads as a late one');
      dom.window.close();
    });
  });

  test('a run that started late reads as ran late, end to end', () => {
    roster((agents) => {
      const { doc, dom } = render(agents);
      const second = rowNamed(doc, 'Ran late');
      assert.match(text(second.querySelector('.run-status')), /^Ran late: today, 9:14am\./);
      dom.window.close();
    });
  });

  test('a slot that passed while the machine was closed reads as missed, end to end', () => {
    roster((agents) => {
      const { doc, dom } = render(agents);
      const third = rowNamed(doc, 'Missed');
      assert.match(text(third.querySelector('.run-status')), /^Missed: Rundock was closed/);
      dom.window.close();
    });
  });

  test('the roster names every fact the row needs, and no completion time', () => {
    roster((agents) => {
      const routines = agents.find(a => a.id === 'piper').routines;
      const byName = Object.fromEntries(routines.map(r => [r.name, r]));
      assert.strictEqual(byName['Ran on time'].lastStart, iso(new Date(2026, 7, 20, 7, 0, 12)),
        'the roster carries when the run BEGAN');
      assert.strictEqual(byName['Ran on time'].lastSlot, iso(TODAYS_SLOT));
      assert.strictEqual(byName['Ran on time'].nextRun, iso(TOMORROWS_SLOT));
      assert.strictEqual(byName['Missed'].missedSlot, iso(YESTERDAYS_SLOT));
      assert.strictEqual(byName['Missed'].nextRun, iso(TODAYS_SLOT),
        'a missed row pairs with today, all the way from the slot store');
    });
  });

  // THE MOMENT A CLOSED MACHINE IS REOPENED, which is the situation the missed
  // row exists to describe and the one a stale anchor gets wrong.
  //
  // The stores here hold exactly what four days of being shut leaves behind:
  // an anchor from the last tick that was ever awake, the misses that tick had
  // recorded, and a run older than both. The client asks for the roster the
  // moment it connects, which is BEFORE the first tick sixty seconds later,
  // and the tick does not rebroadcast. So this is the roster a real user sees
  // first, and the row it draws must not name a next run that has already
  // gone by.
  function seedReopened() {
    for (const key of Object.keys(sched.routineState)) delete sched.routineState[key];
    for (const key of Object.keys(sched.routineSlots.routines)) delete sched.routineSlots.routines[key];
    sched.routineState['piper:Missed'] = {
      lastRun: iso(new Date(2026, 7, 15, 7, 0, 20)), status: 'completed', duration: 20,
    };
    sched.routineSlots.routines['piper:Missed'] = {
      due: iso(new Date(2026, 7, 16, 7, 0)),
      schedule: 'daily:7:0',
      missed: [{ slot: iso(new Date(2026, 7, 19, 7, 0)) }],
    };
  }

  test('a machine reopened after days closed shows today, not a weekday that has gone', () => {
    roster((agents) => {
      const { doc, dom } = render(agents);
      const row = doc.querySelector('.routine-row');
      assert.match(text(row.querySelector('.run-status')), /^Missed: Rundock was closed/);
      assert.strictEqual(text(row.querySelector('.next-run')), 'Next run: today, 7:00am, London time');
      // The named failure, said as itself: no day word on this row is one
      // that has already been and gone.
      const line = text(row.querySelector('.rr-run-line'));
      for (const past of ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']) {
        assert.ok(!line.includes(`Next run: ${past}`), `the next run is ${past}, which has gone`);
      }
      assert.ok(!/Next run: yesterday/.test(line));
      dom.window.close();
    }, seedReopened, ['Missed']);
  });

  // AC-8 at the far end of the same walk: taking the roster and rendering the
  // whole list writes to neither store.
  test('building and rendering the whole list writes to neither store', () => {
    roster((agents) => {
      const stateBefore = JSON.stringify(sched.routineState);
      const slotsBefore = JSON.stringify(sched.routineSlots);
      const { dom } = render(agents);
      invalidateAgentCache();
      discoverAgents();
      assert.strictEqual(JSON.stringify(sched.routineState), stateBefore,
        'the value double-fire suppression reads has been written to');
      assert.strictEqual(JSON.stringify(sched.routineSlots), slotsBefore,
        'the slot records have been written to, and this view only ever reads them');
      dom.window.close();
    });
  });
});

// ===== A SCHEDULE THE SCHEDULER CANNOT READ =====
//
// `parseSchedule` accepts daily, weekly and monthly shapes and returns null
// for everything else, at which point `getNextRun` returns null and the tick
// skips the routine with no error, no warning and no log line. A
// cron-scheduled routine therefore sits in a first-class Routines view looking
// exactly like a routine, with nothing saying it will never fire. The silence moved from a log nobody reads to a
// surface everybody reads.
//
// AND MIGRATION NEVER TOUCHES A SCHEDULE, so every such entry survives an
// upgrade exactly as written. Anyone arriving from cron arrives with these.
//
// DRIVEN FROM FRONTMATTER TO RENDERED ROW, which is the only place this can be
// proven. The judgement is the scheduler's grammar, the fact travels on the
// roster, and the words are the model's, so a test at any one of those three
// would pass while the row still drew as ordinary.
describe('a schedule the scheduler cannot read', () => {
  const CRON = '0 7 * * *';

  function cronWorkspace(fn) {
    const dir = makeWorkspace({
      agents: {
        piper: agentFile({
          name: 'piper', displayName: 'Piper', type: 'specialist', order: 1,
          routines: [
            // Written by somebody moving over from cron, exactly as their
            // crontab said it.
            { name: 'Cron briefing', schedule: CRON, prompt: 'p', enabled: true },
            // The contrast, and the whole of a routine that is simply
            // not due yet. Both are enabled, both are unpaused, neither has
            // ever run. The only difference is whether Rundock can read the
            // schedule.
            { name: 'Not due yet', schedule: SCHEDULE, prompt: 'p', enabled: true },
            // Held back by the migration and nothing else, so it makes the
            // offer. Here rather than in a hand-built row because the evidence
            // claims this row comes out of real discovery.
            { name: 'Held back', schedule: SCHEDULE, prompt: 'p' },
            // THE COMBINATION NO FIXTURE IN THIS SUITE HAD. A schedule nothing
            // can read AND no `enabled` key, which is not a corner case: it is
            // every pre-existing cron routine after an upgrade, because the
            // migration fills `enabled: false` and never touches a schedule.
            // Writing the cron row as `enabled: true` above is what let the
            // two halves of this change pass separately while contradicting
            // each other on one row.
            { name: 'Cron and held back', schedule: CRON, prompt: 'p' },
            // Paused AND never turned on. Two reasons not to run, and the row
            // may promise nothing on the strength of either.
            { name: 'Paused and held back', schedule: SCHEDULE, prompt: 'p', paused: true },
            // A NAME, A SCHEDULE AND NOTHING TO SAY, which is what somebody
            // writing a routine by hand produces when they stop after the
            // field they read about first. Written here rather than as a
            // hand-built row because the claim is that it survives the parser,
            // the migration and the roster looking exactly like this.
            { name: 'No prompt', schedule: SCHEDULE, enabled: true },
          ],
        }),
      },
    });
    const originalWorkspace = config.getWorkspace();
    config.setWorkspace(dir);
    invalidateAgentCache();
    const previousDeps = sched.wireSchedulerDeps({ now: () => NOW });
    try {
      discoverAgents();
      invalidateAgentCache();
      const { doc, dom } = render(discoverAgents());
      try {
        return fn(doc);
      } finally {
        dom.window.close();
      }
    } finally {
      config.setWorkspace(originalWorkspace);
      invalidateAgentCache();
      sched.wireSchedulerDeps(previousDeps);
    }
  }

  // AC-9. Fails if the row renders as an ordinary routine.
  test('a cron schedule reaches the row saying it will not run, and what to change', () => {
    cronWorkspace((doc) => {
      const row = rowNamed(doc, 'Cron briefing');
      const words = text(row);
      assert.match(words, /cannot read this schedule/i,
        `the cron row says nothing about its schedule: ${words}`);
      // NAMES WHAT TO CHANGE, rather than only that something is wrong. A row
      // that says "unsupported" sends the reader to the documentation; a row
      // carrying the two shapes that work sends them to the editor.
      assert.match(words, /every day at 07:00/,
        'the row does not name a schedule that would work');
      assert.match(words, /every weekday at 07:00/,
        'the row does not name the weekday shape either');
      assert.match(words, /every Monday and Friday at 07:00/,
        'the row does not name a list of days either');
      // And it does not promise a run, because there is no run to promise.
      assert.ok(!/Next run/.test(words), `the cron row still promises a next run: ${words}`);
    });
  });

  // THE ROW FOR A ROUTINE WITH NOTHING TO SAY, out of a real agent file.
  //
  // The scheduler refuses such a routine, and a refusal nobody can see is the
  // half of the defect that outlives the fix: before it, the row promised a
  // next run and the run it then made handed the agent the word "null"; a
  // refusal alone would leave the row promising a run that never comes. The
  // person who can fix it is the person who wrote the file, so the row is
  // where it has to be said.
  test('a routine with no prompt reaches the row saying it will not run, and what to add', () => {
    cronWorkspace((doc) => {
      const row = rowNamed(doc, 'No prompt');
      const words = text(row);
      assert.match(words, /has no prompt/i,
        `the row says nothing about the missing instruction: ${words}`);
      assert.match(words, /Run the morning briefing/,
        'the row does not name what goes in the field it is asking for');
      // And it does not promise a run, because there is no run to promise.
      assert.strictEqual(row.querySelector('.next-run'), null);
      assert.ok(!/Next run/.test(words), `the row still promises a next run: ${words}`);
      // It is not accused of a schedule fault either: its schedule is one the
      // scheduler reads perfectly well, and sending its owner to change it
      // would answer a question nobody asked.
      assert.ok(!/cannot read this schedule/i.test(words),
        'the row blames the schedule for a missing prompt');
      // The contrast in the same list, from the same workspace: a routine
      // that is merely waiting says none of this.
      assert.ok(!/has no prompt/i.test(text(rowNamed(doc, 'Not due yet'))),
        'a routine with an instruction is accused of having none');
    });
  });

  // A CRON SCHEDULE AND NO `enabled` KEY, which is every pre-existing cron
  // routine after an upgrade: the reader fills an absent key in as false, and
  // nothing ever rewrites a schedule. Both halves of the row have something to
  // say about such a routine, and only one of them can be true.
  test('a cron routine the upgrade held back does not both refuse and promise to run', () => {
    cronWorkspace((doc) => {
      const row = rowNamed(doc, 'Cron and held back');
      const words = text(row);
      // It still says the thing that is true and actionable.
      assert.match(words, /cannot read this schedule/i,
        'the row stopped naming the fault that has to be fixed first');
      // And it does not also promise that turning it on would start it, which
      // is false while the schedule cannot be read.
      assert.ok(!/Rundock starts running it too/.test(words),
        `the row promises a run it cannot make: ${words}`);
      assert.strictEqual(row.querySelector('[data-routines-action="enable"]'), null,
        'the row offers a control whose consequence it cannot state truthfully');
      assert.ok(!/Next run/.test(words));
    });
  });

  // The offer still reaches a row that is held back and nothing else, so the
  // fix above withheld it from the right rows rather than from all of them.
  test('a routine held back by nothing but the switch still carries the offer', () => {
    cronWorkspace((doc) => {
      const row = rowNamed(doc, 'Held back');
      assert.ok(row.querySelector('.rr-offer-text'), 'the offer row lost its offer');
      assert.match(text(row), /Rundock starts running it too/);
      assert.ok(row.querySelector('[data-routines-action="enable"]'), 'no control to press');
      assert.strictEqual(row.querySelector('.next-run'), null,
        'a routine that will not run advertises when it will');
    });
  });

  test('a paused routine that was never turned on says Paused and offers nothing', () => {
    cronWorkspace((doc) => {
      const row = rowNamed(doc, 'Paused and held back');
      assert.strictEqual(text(row.querySelector('.next-run')), 'Paused');
      assert.strictEqual(row.querySelector('[data-routines-action="enable"]'), null,
        'turning it on would leave it paused, so the offer promises a run it cannot make');
      assert.ok(!/Rundock starts running it too/.test(text(row)));
    });
  });

  // AC-8. The two rows, side by side, in the rendered output rather than in
  // the model alone.
  test('the unreadable row is distinguishable from one that is simply not due yet', () => {
    cronWorkspace((doc) => {
      const cron = rowNamed(doc, 'Cron briefing');
      const waiting = rowNamed(doc, 'Not due yet');

      // The ordinary row says when it runs next and carries no complaint.
      assert.strictEqual(text(waiting.querySelector('.next-run')),
        'Next run: today, 7:00am, London time');
      assert.strictEqual(waiting.querySelector('.schedule-problem'), null,
        'a routine that is merely waiting is drawn as one that cannot run');

      // The cron row is the other way round.
      assert.ok(cron.querySelector('.schedule-problem'),
        'the unreadable row carries no mark of its own');
      assert.strictEqual(cron.querySelector('.next-run'), null);

      // Told apart by their WORDS, not only by a class, so the difference
      // survives a stylesheet that renders both the same. Compared by what
      // each row must not say rather than by whole-text inequality: the two
      // rows carry different routine names, so their full texts can never be
      // equal and an inequality between them can never fail.
      assert.ok(!/cannot read this schedule/i.test(text(waiting)),
        'the waiting row claims its schedule cannot be read');
      assert.ok(!/Next run/.test(text(cron)),
        'the unreadable row promises a next run');
    });
  });
});

// ===========================================================================
// TWO WINDOWS, ONE SERVER, ONE SCHEDULER
// ===========================================================================
//
// There is one scheduler and it serves one workspace: the tick reads the
// roster of whichever workspace the server has open and runs each routine with
// that workspace as its working directory. Routines anywhere else are dormant,
// and every row here used to draw them exactly as it draws one that fires in
// an hour.
//
// THE SEQUENCE THAT PRODUCES THIS, WHICH IS THE ONLY ONE THAT DOES. Several
// windows can look at one server, which is the setup the always-on
// documentation recommends. Window A switches the server from one workspace to
// another; window B, which did not ask, keeps the roster it has. Until this
// change B was told nothing at all, so it went on showing a next-run time
// against every routine on a screen where none of them was going to fire.
//
// AND THE INVERSION THIS FILE EXISTS TO CATCH. Judged against the path B
// REMEMBERED OPENING, the situation reads backwards: the roster B is later
// handed belongs to the workspace that IS being served, so every one of those
// rows would be called dormant at the moment they were the only routines
// running, and the routines B still believed were live would be the ones
// nothing was serving. Both halves wrong. So the sequence below is driven
// through, in order, and both ends are asserted.
//
// It walks the whole way, like the rest of this file: real workspaces on disk,
// real agent files, the real discovery that stamps each routine with where it
// was read, the real dispatch lines out of app.js that record what the server
// said, and then the real view with the real stylesheet.
describe('a window whose server has moved to another workspace', () => {
  const SCHEDULE_TWO = 'every day at 07:00';
  const APP_SRC = read('public', 'app.js');
  const name = (dir) => dir.split('/').pop();

  /**
   * The roster a connected window is sent for a given workspace, out of real
   * files, plus the value the server sends beside it.
   */
  function workspaceRoster(slug, display) {
    const dir = makeWorkspace({
      agents: {
        [slug]: agentFile({
          name: slug, displayName: display, type: 'specialist', order: 1,
          routines: [{ name: `${display} briefing`, schedule: SCHEDULE_TWO, prompt: 'p', enabled: true }],
        }),
      },
    });
    config.setWorkspace(dir);
    invalidateAgentCache();
    // Discovery migrates a routine's representation lazily on read, so let that
    // happen before the roster is taken.
    discoverAgents();
    invalidateAgentCache();
    return { dir, agents: JSON.parse(JSON.stringify(discoverAgents())) };
  }

  function twoWindows(fn) {
    const original = config.getWorkspace();
    const previousDeps = sched.wireSchedulerDeps({ now: () => NOW });
    const stateBefore = JSON.parse(JSON.stringify(sched.routineState));
    try {
      return fn(workspaceRoster('piper', 'Piper'), workspaceRoster('wren', 'Wren'));
    } finally {
      config.setWorkspace(original);
      invalidateAgentCache();
      sched.wireSchedulerDeps(previousDeps);
      for (const key of Object.keys(sched.routineState)) delete sched.routineState[key];
      Object.assign(sched.routineState, stateBefore);
    }
  }

  test('the roster says which workspace each routine was read out of', () => {
    twoWindows((first, second) => {
      assert.strictEqual(first.agents.find(a => a.id === 'piper').routines[0].workspace, first.dir,
        'the routine carries the workspace it was found in');
      assert.strictEqual(second.agents.find(a => a.id === 'wren').routines[0].workspace, second.dir);
      assert.notStrictEqual(first.dir, second.dir, 'sanity: two workspaces');
    });
  });

  // STEP ONE OF THE SEQUENCE. The server is on ws1 and this window was told so.
  // Nothing has moved, so nothing is denied. Step two, the switch itself, is
  // driven through the real dispatch below rather than seeded here.
  test('before the switch, the window shows its routines running', () => {
    twoWindows((first) => {
      const { doc, dom } = render(first.agents, first.dir);
      const row = rowNamed(doc, 'Piper briefing');
      assert.strictEqual(text(row.querySelector('.next-run')),
        'Next run: today, 7:00am, London time');
      assert.strictEqual(row.querySelector('.workspace-note'), null, 'and denies nothing');
      assert.strictEqual(text(doc.querySelector('[data-routines-workspace]')),
        `These are the routines in ${name(first.dir)}. Rundock runs the routines of whichever `
        + 'workspace it has open, so the routines in your other workspaces are not running.');
      dom.window.close();
    });
  });

  // STEP TWO. Another window switched the server to ws2. This window keeps its
  // own roster and is told only where the scheduler went.
  test('after the switch, the routines it is still showing stop promising runs', () => {
    twoWindows((first, second) => {
      // Seeded as the after-switch state the dispatch test drives for real:
      // the roster channel still carries this window's own workspace, and only
      // the serving channel has moved. One argument cannot say both, because
      // render() seeds the two globals the way one roster message sets them.
      const { w, doc, dom } = render(first.agents, first.dir);
      w.servingWorkspacePath = second.dir;
      w.renderRoutines();
      const row = rowNamed(doc, 'Piper briefing');
      assert.strictEqual(row.querySelector('.next-run'), null,
        'a routine nothing is serving promises a run it is not going to get');
      assert.strictEqual(text(row.querySelector('.workspace-note')),
        `Not running. Rundock has moved to ${name(second.dir)} and is running that `
        + "workspace's routines instead.");
      // The header says the same thing one level up: these routines, that
      // workspace, none of it running.
      assert.strictEqual(text(doc.querySelector('[data-routines-workspace]')),
        `These are the routines in ${name(first.dir)}. Rundock has moved to ${name(second.dir)} `
        + "and is running that workspace's routines, so none of these are running.");
      dom.window.close();
    });
  });

  // STEP THREE, AND THE HALF THAT WAS INVERTED. The roster is rebroadcast to
  // every window when a routine's state changes, so this window is handed ws2's
  // rows. Those are the routines that ARE firing, and the header must name ws2
  // rather than the workspace this window opened.
  test('when the served workspace rebroadcasts, its rows are live and the header names it', () => {
    twoWindows((first, second) => {
      const { doc, dom } = render(second.agents, second.dir);
      const row = rowNamed(doc, 'Wren briefing');
      assert.strictEqual(text(row.querySelector('.next-run')),
        'Next run: today, 7:00am, London time',
        'these are the routines the scheduler is serving, so the row says when');
      assert.strictEqual(row.querySelector('.workspace-note'), null,
        'the rows that ARE running are drawn as dormant, which is the inversion this test exists for');

      const header = text(doc.querySelector('[data-routines-workspace]'));
      assert.ok(header.startsWith(`These are the routines in ${name(second.dir)}.`),
        `the header names the roster it heads, not a remembered path: ${header}`);
      assert.doesNotMatch(header, /has moved to/,
        'nothing has moved away from these routines');
      assert.ok(!text(doc.body).includes(name(first.dir)),
        'the workspace this window came from is named as though it still had rows here');
      dom.window.close();
    });
  });

  // THE NOTICE, DRIVEN THROUGH THE SHELL'S OWN DISPATCH, WITH NO RENDER OF OURS.
  //
  // This is the only message a window that did not ask for the switch ever
  // receives, and everything this card claims for that window depends on what
  // the shell does when it arrives. An earlier version of this test called
  // renderRoutines() itself after writing the value, which stood in for a
  // redraw the dispatch did not make: the rows kept their next-run times in the
  // product and the test went green anyway.
  //
  // So the case body is cut out of app.js and run, exactly as the doors suite
  // runs the roster case, and the page is read afterwards. NOTHING BETWEEN THE
  // TWO IS THIS FILE'S: no assignment to the global, no render call. If the
  // case records the path and draws nothing, the row below still carries the
  // next run it was mounted with and this fails.
  test('the switch notice redraws the list, without anything here redrawing it', () => {
    twoWindows((first, second) => {
      // Mounted live: the server is on this window's own workspace and the row
      // promises a run. Every assertion below is a change away from this.
      const { w, doc, dom } = render(first.agents, first.dir);
      const before = rowNamed(doc, 'Piper briefing');
      assert.ok(before.querySelector('.next-run'), 'sanity: the row promises a run before the notice');
      assert.strictEqual(before.querySelector('.workspace-note'), null);

      // The shell's own recorder, and then the shell's own dispatch case.
      w.eval(appPiece(APP_SRC, /(function setServingWorkspace\(path\) \{[\s\S]*?\n\})/,
        'the writer for the serving workspace'));
      const body = appPiece(APP_SRC, /case 'serving_workspace': ([\s\S]*?) break;/,
        'the dispatch case for the serving-workspace notice');
      w.eval(`(function (d) {${body}})({ type: 'serving_workspace', path: ${JSON.stringify(second.dir)} })`);

      const after = rowNamed(doc, 'Piper briefing');
      assert.strictEqual(after.querySelector('.next-run'), null,
        'the notice arrived and the row is still promising a run, so nothing redrew it');
      assert.strictEqual(text(after.querySelector('.workspace-note')),
        `Not running. Rundock has moved to ${name(second.dir)} and is running that `
        + "workspace's routines instead.");
      assert.strictEqual(text(doc.querySelector('[data-routines-workspace]')),
        `These are the routines in ${name(first.dir)}. Rundock has moved to ${name(second.dir)} `
        + "and is running that workspace's routines, so none of these are running.",
        'the header is drawn by the same redraw, so it moves with the rows or not at all');
      dom.window.close();
    });
  });

  // The same walk for a workspace that has gone: the server serves nothing,
  // and a row that stayed silent would promise a run nothing can make.
  test('a notice carrying no workspace stops the rows too', () => {
    twoWindows((first) => {
      const { w, doc, dom } = render(first.agents, first.dir);
      assert.ok(rowNamed(doc, 'Piper briefing').querySelector('.next-run'), 'sanity: promising a run');

      w.eval(appPiece(APP_SRC, /(function setServingWorkspace\(path\) \{[\s\S]*?\n\})/,
        'the writer for the serving workspace'));
      const body = appPiece(APP_SRC, /case 'serving_workspace': ([\s\S]*?) break;/,
        'the dispatch case for the serving-workspace notice');
      w.eval(`(function (d) {${body}})({ type: 'serving_workspace', path: null })`);

      assert.strictEqual(rowNamed(doc, 'Piper briefing').querySelector('.next-run'), null);
      assert.strictEqual(text(rowNamed(doc, 'Piper briefing').querySelector('.workspace-note')),
        'Not running. Rundock has no workspace open, so nothing is running.');
      // The header moves with the rows here too: a heading still reading
      // 'These are the routines in X' with no closed sentence would describe
      // rows the paragraph under it just denied.
      assert.strictEqual(text(doc.querySelector('[data-routines-workspace]')),
        `These are the routines in ${name(first.dir)}. Rundock has no workspace open, `
        + 'so none of these are running.',
        'the closed-state header names the roster workspace and says why nothing under it runs');
      dom.window.close();
    });
  });

  // Two workspaces sharing a name are the case the short name lies about: a
  // note saying "moved to Vault" under a header saying "the routines in
  // Vault" reads as the product contradicting itself. The names grow one
  // segment at a time until they differ, and only as far as they have to.
  test('two workspaces of the same name are told apart, one segment at a time', () => {
    twoWindows((first) => {
      const { w, doc, dom } = render(first.agents, first.dir);
      w.eval(appPiece(APP_SRC, /(function setServingWorkspace\(path\) \{[\s\S]*?\n\})/,
        'the writer for the serving workspace'));
      const body = appPiece(APP_SRC, /case 'serving_workspace': ([\s\S]*?) break;/,
        'the dispatch case for the serving-workspace notice');
      // A different path with the SAME final segment, which is what two vaults
      // named alike actually produce.
      const twin = `/somewhere/else/${name(first.dir)}`;
      w.eval(`(function (d) {${body}})({ type: 'serving_workspace', path: ${JSON.stringify(twin)} })`);

      const mineDeep = first.dir.split('/').filter(Boolean).slice(-2).join('/');
      assert.strictEqual(text(rowNamed(doc, 'Piper briefing').querySelector('.workspace-note')),
        `Not running. Rundock has moved to else/${name(first.dir)} and is running that `
        + "workspace's routines instead.",
        'the moved-to name deepens past the shared basename, so the sentence stops naming this workspace');
      assert.strictEqual(text(doc.querySelector('[data-routines-workspace]')),
        `These are the routines in ${mineDeep}. Rundock has moved to else/${name(first.dir)} `
        + "and is running that workspace's routines, so none of these are running.",
        'and the header deepens both names the same way, so the two are legible as different places');
      dom.window.close();
    });
  });

  // A window that has never been told is not one that was told nothing. The
  // first makes no claim about whether its routines are served; the second
  // stops them. Flattening undefined into null would turn every window whose
  // notice has not arrived yet into one whose workspace has gone.
  test('a window never told the serving workspace keeps its rows promising', () => {
    twoWindows((first) => {
      const { w, doc, dom } = render(first.agents, first.dir);
      // The shell before any notice: the global does not exist at all, which
      // is the state every window is in between load and its first message.
      w.eval('delete window.servingWorkspacePath;');
      w.renderRoutines();
      const row = rowNamed(doc, 'Piper briefing');
      assert.ok(row.querySelector('.next-run'),
        'a window that has heard nothing keeps its promise, because it has nothing truthful to deny');
      assert.strictEqual(row.querySelector('.workspace-note'), null,
        'and draws no moved note, because nothing has been said to have moved');
      dom.window.close();
    });
  });

  // THE ROSTER HALF'S REAL WRITER, driven rather than matched. Every other
  // test here hand-seeds the roster-workspace global, and the view reads it
  // through typeof, so a shell writer that assigned any other name would read
  // as no roster workspace, the header line would vanish, and a source regex
  // would stay green. So the shell's own writer and the shell's own roster
  // case are cut out and run in a page that supplies neither global, and the
  // rendered header is what has to know the workspace afterwards.
  test('the roster case\'s own writer is what puts the workspace on the header', () => {
    twoWindows((first) => {
      const { w, doc, dom } = render(first.agents, first.dir);
      w.eval('delete window.rosterWorkspacePath; delete window.servingWorkspacePath;');
      w.renderRoutines();
      assert.strictEqual(doc.querySelector('[data-routines-workspace]'), null,
        'sanity: with no global written, the header has no workspace to name');

      // The real writer pair and the real dispatch case, with the renderers
      // this list does not own stubbed and the one it does own left real.
      w.eval(appPiece(APP_SRC, /(function setServingWorkspace\(path\) \{[\s\S]*?\n\})/,
        'the writer for the serving workspace'));
      w.eval(appPiece(APP_SRC, /(function setRosterWorkspace\(path\) \{[\s\S]*?\n\})/,
        'the writer for the roster workspace'));
      for (const stub of ['renderAgentList', 'renderOrgChart', 'renderRoutinesPanel',
        'renderConvoList', 'runDetailRosterUpdated']) {
        w.eval(`window.${stub} = () => {};`);
      }
      const body = appPiece(APP_SRC, /case 'agents': ([\s\S]*?) break;/,
        'the roster case of the client dispatch');
      w.d = { type: 'agents', agents: first.agents, workspace: first.dir };
      w.eval(`(function (d) {${body}\n})(window.d)`);

      assert.strictEqual(text(doc.querySelector('[data-routines-workspace]')),
        `These are the routines in ${name(first.dir)}. Rundock runs the routines of whichever `
        + 'workspace it has open, so the routines in your other workspaces are not running.',
        'the workspace beside the roster reached the header through the writer the case really calls');
      dom.window.close();
    });
  });

  // The two places the shell is told, checked against the shell's one writer,
  // so a case that recorded the value some other way would show up here.
  test('the shell records the serving workspace from the server and from nowhere else', () => {
    assert.match(APP_SRC, /case 'serving_workspace': setServingWorkspace\(d\.path\); renderRoutines\(\);/,
      'the switch notice is recorded through the one writer and then drawn');
    assert.match(APP_SRC, /case 'agents':[^\n]*setRosterWorkspace\(d\.workspace\)/,
      'and the workspace that travels beside a roster is recorded with the roster');
    // Written only from server-supplied values. A call taking the path this
    // window remembers opening is the inversion this whole change removes.
    const calls = APP_SRC.match(/setServingWorkspace\(([^)]*)\)/g) || [];
    assert.ok(calls.length >= 3, `sanity: the writer is called somewhere (${calls.length})`);
    for (const call of calls) {
      assert.doesNotMatch(call, /currentWorkspacePath/,
        `${call} records what this window remembers rather than what the server said`);
    }
  });

  // The roster and the workspace beside it are one message, so the value the
  // shell records off it cannot describe a different workspace from the rows.
  test('the roster message the handler emits names the workspace it was read from', () => {
    twoWindows((first) => {
      config.setWorkspace(first.dir);
      invalidateAgentCache();
      const message = rosterMessage();
      assert.strictEqual(message.type, 'agents');
      assert.strictEqual(message.workspace, first.dir,
        'the workspace beside the roster is the one the roster was read from');
      assert.ok(message.agents.some(a => a.id === 'piper'),
        'and the rows in it are that workspace\'s rows');
    });
  });

  // The two values compared are two copies of ONE server string, which is what
  // makes a bare equality check safe: no separator style, resolved symlink or
  // case rule can come between them.
  test('the value the shell records is the string discovery stamps', () => {
    twoWindows((first) => {
      const stamped = first.agents.find(a => a.id === 'piper').routines[0].workspace;
      // What the server sends beside a roster and on a switch is getWorkspace(),
      // which is what discovery stamped. Same call, same string.
      config.setWorkspace(first.dir);
      assert.strictEqual(stamped, config.getWorkspace(),
        'the roster stamp and the path the server announces are the same value');
    });
  });
});

// ===== A MONTHLY ROUTINE, END TO END =====
//
// Real agent files, the real stores, discoverAgents, and then the real
// routines list with the real routine editor beside it in one window, so a
// press on the row opens the editor on what the roster carried.
const EDITOR_VIEW_SRC = read('public', 'views', 'routine-editor.js');

function monthlyWorkspace(routines, fn, now = NOW, seed = () => {}) {
  const dir = makeWorkspace({
    agents: { piper: agentFile({ name: 'piper', displayName: 'Piper', type: 'specialist', order: 1, routines }) },
  });
  const file = path.join(dir, '.claude', 'agents', 'piper.md');
  const originalWorkspace = config.getWorkspace();
  config.setWorkspace(dir);
  invalidateAgentCache();
  const previousDeps = sched.wireSchedulerDeps({ now: () => now });
  const stateBefore = JSON.parse(JSON.stringify(sched.routineState));
  const slotsBefore = JSON.parse(JSON.stringify(sched.routineSlots.routines));
  try {
    discoverAgents();
    invalidateAgentCache();
    seed();
    return fn({ dir, file });
  } finally {
    config.setWorkspace(originalWorkspace);
    invalidateAgentCache();
    sched.wireSchedulerDeps(previousDeps);
    for (const key of Object.keys(sched.routineState)) delete sched.routineState[key];
    Object.assign(sched.routineState, stateBefore);
    for (const key of Object.keys(sched.routineSlots.routines)) delete sched.routineSlots.routines[key];
    Object.assign(sched.routineSlots.routines, slotsBefore);
  }
}

// The routines list and the editor in one window, drawn from a fresh roster.
function listAndEditor(now = NOW) {
  invalidateAgentCache();
  const dom = new JSDOM('<!doctype html><html><head><style>' + ROUTINES_CSS + '</style></head><body>'
    + '<nav class="nav-rail"><button class="nav-item" data-nav="routines"></button></nav>'
    + '<div id="view-routines"><div id="routines-content"></div></div>'
    + '<div id="view-routine-editor"><div id="routine-editor-content"></div></div>'
    + '</body></html>', { runScripts: 'dangerously' });
  const w = dom.window;
  w.eval(EDITOR_MODEL_SRC);
  w.eval(SKILLS_MODEL_SRC);
  w.eval(MODEL_SRC);
  w.eval(VIEW_SRC);
  w.eval(EDITOR_VIEW_SRC);
  w.agents = discoverAgents();
  w.rosterWorkspacePath = config.getWorkspace();
  w.servingWorkspacePath = config.getWorkspace();
  w.esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  w.sent = [];
  w.ws = { send: (m) => w.sent.push(JSON.parse(m)) };
  w.showView = () => {};
  w.switchNav = () => {};
  w.setNavState = () => {};
  w.routinesNow = () => now;
  w.Intl = { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: 'Europe/London' }) }) };
  w.renderRoutines();
  return { w, doc: w.document, dom };
}

const NOTICE_LEAD = 'Rundock cannot read this schedule, so this routine will not run.';
const DAY_31_BODY = 'Day 31 is not in every month, and Rundock will not pick another day for you. '
  + 'To run on the last day of every month, change it to on the last day of every month at 09:00, '
  + 'or use Edit schedule.';

describe('a monthly routine, end to end', () => {
  // The path failing: a day typed by hand that no month is sure to have. The
  // server names the day beside its verdict, and the row tells the reader the
  // form to write instead.
  test('a hand-typed day 31 reaches the row with the day 29 to 31 body, and no next run', () => {
    monthlyWorkspace([{ name: 'Month end', schedule: 'on day 31 of every month at 09:00', prompt: 'p', enabled: true }], () => {
      const { doc, dom } = listAndEditor();
      const row = rowNamed(doc, 'Month end');
      assert.strictEqual(text(row.querySelector('.schedule-problem-lead')), NOTICE_LEAD);
      assert.strictEqual(text(row.querySelector('.schedule-problem-body')), DAY_31_BODY);
      assert.strictEqual(row.querySelector('.next-run'), null, 'a routine that never runs promises no run');
      dom.window.close();
    });
  });

  // The undo: opening Edit schedule on it and leaving changes nothing.
  test('Edit schedule on a day 31 routine, then leaving, leaves the file byte-identical and the notice on the row', () => {
    monthlyWorkspace([{ name: 'Month end', schedule: 'on day 31 of every month at 09:00', prompt: 'p', enabled: true }], ({ file }) => {
      const before = fs.readFileSync(file, 'utf-8');
      const { doc, w, dom } = listAndEditor();
      rowNamed(doc, 'Month end').querySelector('[data-routines-action="edit"]').click();
      assert.strictEqual(doc.querySelector('select[data-routine-field="frequency"]').value, 'month');
      assert.strictEqual(doc.querySelector('select[data-routine-field="day"]').value, 'last');
      assert.match(doc.querySelector('[data-routine-editor="stored-schedule"]').textContent,
        /The last day of the month is selected instead\. Saving replaces it\./);
      doc.querySelector('.re-actions .settings-btn-primary').click();
      doc.querySelector('[data-routine-editor="back"]').click();
      assert.deepStrictEqual(w.sent, [], 'nothing was asked of the server');
      assert.strictEqual(fs.readFileSync(file, 'utf-8'), before, 'the agent file changed without a save');
      dom.window.close();
      const again = listAndEditor();
      assert.strictEqual(text(rowNamed(again.doc, 'Month end').querySelector('.schedule-problem-body')), DAY_31_BODY);
      again.dom.window.close();
    });
  });
});

// Saturday 14 November 2026, ten past ten. The stores are seeded the way the
// tick writes them, and the row is read off what discovery then sends.
describe('a monthly row, out of a real roster', () => {
  const NOV = new Date(2026, 10, 14, 10, 10);
  const FIRST = new Date(2026, 10, 1, 9, 0);
  const LEDGER = [{ name: 'Ledger', schedule: 'on day 1 of every month at 09:00', prompt: 'p', enabled: true }];
  const slots = (entry) => () => {
    sched.routineSlots.routines['piper:Ledger'] = { due: iso(FIRST), schedule: 'monthly:1:9:0', missed: [], ...entry };
  };
  const nextRunOf = (seed) => monthlyWorkspace(LEDGER, () => {
    const { doc, dom } = listAndEditor(NOV);
    const line = rowNamed(doc, 'Ledger').querySelector('.next-run');
    dom.window.close();
    return line ? text(line) : null;
  }, NOV, seed);

  test('a slot the tick still owes reads as shortly, with the date it was due', () => {
    assert.strictEqual(nextRunOf(slots({ since: iso(new Date(2026, 9, 1)) })),
      'Next run: shortly. It was due 1 November, 9:00am.');
  });

  test('a slot that was never owed names next month instead', () => {
    // First seen after the slot, and held through it.
    assert.strictEqual(nextRunOf(slots({ since: iso(new Date(2026, 10, 5)) })), 'Next run: 1 December, 9:00am, London time');
    assert.strictEqual(nextRunOf(slots({ since: iso(new Date(2026, 9, 1)), heldAt: iso(new Date(2026, 10, 10)) })),
      'Next run: 1 December, 9:00am, London time');
  });

  test('a late run names the date it was due, and a month that closed unserved says so', () => {
    const late = () => {
      slots({ since: iso(new Date(2026, 9, 1)) })();
      sched.routineState['piper:Ledger'] = { lastRun: iso(new Date(2026, 10, 14, 9, 4)), status: 'completed', duration: 120 };
    };
    monthlyWorkspace(LEDGER, () => {
      const { doc, dom } = listAndEditor(NOV);
      assert.strictEqual(text(rowNamed(doc, 'Ledger').querySelector('.run-status')), 'Ran late: today, 9:02am. Due 1 November, 9:00am.');
      assert.strictEqual(text(rowNamed(doc, 'Ledger').querySelector('.next-run')), 'Next run: 1 December, 9:00am, London time');
      dom.window.close();
    }, NOV, late);
    const missed = () => {
      slots({ since: iso(new Date(2026, 8, 1)), missed: [{ slot: iso(new Date(2026, 9, 1, 9, 0)) }] })();
      sched.routineState['piper:Ledger'] = { lastRun: iso(new Date(2026, 8, 1, 9, 2)), status: 'completed', duration: 120 };
    };
    monthlyWorkspace(LEDGER, () => {
      const { doc, dom } = listAndEditor(NOV);
      assert.strictEqual(text(rowNamed(doc, 'Ledger').querySelector('.run-status')),
        'Missed: Rundock was closed at 9:00am 1 October, London time, and not opened again before the month ended.');
      dom.window.close();
    }, NOV, missed);
  });
});

// ===== MADE IN THE EDITOR, RUN AT ITS SLOT =====
//
// A private scheduler whose children are the test's, loaded after the spawn is
// stood in for, because the scheduler takes its spawn when it loads. Discovery
// reads the scheduler at call time, so the roster is this one's for the
// length of the test. Everything is put back before it returns.
const SCHEDULER_KEY = require.resolve('../../lib/scheduler.js');
const CLAUDE_KEY = require.resolve('../../lib/runtime/claude.js');
const { EventEmitter } = require('node:events');
const { answering } = require('../helpers/routine-child.js');
const { handleSaveRoutine, handleSetRoutineSchedule } = require('../../lib/protocol/handlers/team.js');

function withPrivateScheduler(fn) {
  const children = [];
  const claude = require(CLAUDE_KEY);
  const real = { spawnClaude: claude.spawnClaude, killProcessTree: claude.killProcessTree };
  const prevClaudeDeps = claude.wireClaudeRuntimeDeps({ getActualPort: () => 0 });
  claude.spawnClaude = answering(() => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    children.push(child);
    return child;
  });
  claude.killProcessTree = () => {};
  const cached = require.cache[SCHEDULER_KEY];
  delete require.cache[SCHEDULER_KEY];
  try {
    const priv = require(SCHEDULER_KEY);
    const clock = { at: null };
    priv.wireSchedulerDeps({ now: () => clock.at, getWssClients: () => [] });
    return fn(priv, clock, children);
  } finally {
    delete require.cache[SCHEDULER_KEY];
    if (cached) require.cache[SCHEDULER_KEY] = cached;
    Object.assign(claude, real);
    claude.wireClaudeRuntimeDeps(prevClaudeDeps);
  }
}

// What a save handler is handed: the real cache, and a socket that keeps what
// it is told.
function handlerContext(dir) {
  const sent = [];
  return {
    sent,
    ctx: {
      agents: { invalidateAgentCache, discoverSkills: () => [], flagRosterRefresh: () => {} },
      workspace: { isInsideWorkspace: (p) => p.startsWith(dir) },
    },
    ws: { send: (m) => sent.push(JSON.parse(m)), readyState: 1 },
  };
}

function chooseIn(w, field, value) {
  const select = w.document.querySelector(`select[data-routine-field="${field}"]`);
  assert.ok(select, `there is no ${field} dropdown to choose from`);
  select.value = value;
  assert.strictEqual(select.value, value, `the ${field} dropdown offers no ${value}`);
  select.dispatchEvent(new w.Event('change'));
}

const OPS_SKILL = { id: 'ops-summary', slug: 'ops-summary', name: 'Compile the ops summary',
  assignedAgents: [{ id: 'piper', name: 'Piper' }] };

describe('a monthly routine made in the editor', () => {
  test('saved, it reads as its sentence and next run, runs once at its slot, and then reads as ran with next month next', (t) => {
    withPrivateScheduler((priv, clock, children) => {
      const created = new Date(2026, 10, 2, 10, 0);
      clock.at = created;
      const dir = makeWorkspace({
        agents: { piper: agentFile({ name: 'piper', displayName: 'Piper', type: 'specialist', order: 1 }) },
      });
      const originalWorkspace = config.getWorkspace();
      config.setWorkspace(dir);
      require('../helpers/approvals.js').seenHere(dir);
      invalidateAgentCache();
      try {
        // In the editor: month, the 15th, 9:00am, saved.
        const page = listAndEditor(created);
        page.w.openRoutineEditor({ agentId: 'piper', agentName: 'Piper', skills: [OPS_SKILL], zone: 'Europe/London' });
        page.w.routineEditorPick('ops-summary:piper');
        page.w.routineEditorStep('schedule');
        chooseIn(page.w, 'frequency', 'month');
        chooseIn(page.w, 'day', '15');
        chooseIn(page.w, 'time', '09:00');
        page.doc.querySelector('.re-actions .settings-btn-primary').click();
        page.doc.querySelector('[data-routine-editor="save"]').click();
        assert.strictEqual(page.w.sent.length, 1);
        assert.strictEqual(page.w.sent[0].routine.schedule, 'on day 15 of every month at 09:00');
        page.dom.window.close();
        const h = handlerContext(dir);
        handleSaveRoutine(h.ctx, h.ws, page.w.sent[0]);
        assert.ok(h.sent.some((m) => m.type === 'routine_saved'), `the save went through: ${JSON.stringify(h.sent)}`);

        const rowAt = (now) => {
          const view = listAndEditor(now);
          const row = view.doc.querySelector('.routine-row');
          const read = {
            sentence: text(row.querySelector('.rr-sentence')),
            status: row.querySelector('.run-status') ? text(row.querySelector('.run-status')) : null,
            next: row.querySelector('.next-run') ? text(row.querySelector('.next-run')) : null,
          };
          view.dom.window.close();
          return read;
        };
        assert.deepStrictEqual(rowAt(created), {
          sentence: 'Every month on the 15th at 9:00am, run: Compile the ops summary',
          status: null,
          next: 'Next run: 15 November, 9:00am, London time',
        });

        t.mock.timers.enable({ apis: ['setInterval'] });
        priv.startScheduler();
        try {
          const tickAt = (when) => { clock.at = when; t.mock.timers.tick(60_000); };
          tickAt(new Date(2026, 10, 2, 10, 1));
          tickAt(new Date(2026, 10, 14, 9, 0));
          tickAt(new Date(2026, 10, 15, 8, 59));
          assert.strictEqual(children.length, 0, 'nothing before the slot');
          tickAt(new Date(2026, 10, 15, 9, 0));
          assert.strictEqual(children.length, 1, 'one run at the slot');
          clock.at = new Date(2026, 10, 15, 9, 2);
          children[0].emit('close', 0);
          for (const when of [new Date(2026, 10, 15, 9, 3), new Date(2026, 10, 15, 21, 0), new Date(2026, 10, 20, 9, 0)]) tickAt(when);
          assert.strictEqual(children.length, 1, 'and no second run that month');
        } finally {
          priv.stopScheduler();
          t.mock.timers.reset();
        }

        const after = rowAt(new Date(2026, 10, 20, 9, 5));
        assert.strictEqual(after.status, 'Ran Sunday, 9:00am, London time');
        assert.strictEqual(after.next, 'Next run: 15 December, 9:00am, London time');
        assert.strictEqual(rowAt(new Date(2026, 10, 15, 9, 5)).status, 'Ran today, 9:00am, London time');
      } finally {
        config.setWorkspace(originalWorkspace);
        invalidateAgentCache();
      }
    });
  });

  // The inverse action, through the row and the editor: monthly back to daily.
  test('changed back to daily through Edit schedule, it saves the daily words and reopens as daily', () => {
    monthlyWorkspace([{ name: 'Ledger', schedule: 'on day 15 of every month at 09:00', prompt: 'p', enabled: true }], ({ dir, file }) => {
      const page = listAndEditor();
      rowNamed(page.doc, 'Ledger').querySelector('[data-routines-action="edit"]').click();
      assert.strictEqual(page.doc.querySelector('select[data-routine-field="day"]').value, '15');
      chooseIn(page.w, 'frequency', 'day');
      assert.strictEqual(page.doc.querySelector('select[data-routine-field="day"]'), null, 'no day for a daily routine');
      assert.strictEqual(page.doc.querySelector('select[data-routine-field="time"]').value, '09:00', 'the time is kept');
      page.doc.querySelector('.re-actions .settings-btn-primary').click();
      page.doc.querySelector('[data-routine-editor="save"]').click();
      assert.strictEqual(page.w.sent.length, 1);
      assert.strictEqual(page.w.sent[0].type, 'set_routine_schedule');
      assert.strictEqual(page.w.sent[0].schedule, 'every day at 09:00');
      page.dom.window.close();
      const h = handlerContext(dir);
      handleSetRoutineSchedule(h.ctx, h.ws, page.w.sent[0]);
      assert.ok(h.sent.some((m) => m.type === 'routine_rescheduled'), `the save went through: ${JSON.stringify(h.sent)}`);
      assert.match(fs.readFileSync(file, 'utf-8'), /schedule: every day at 09:00/);

      const again = listAndEditor();
      assert.match(text(rowNamed(again.doc, 'Ledger').querySelector('.rr-sentence')), /^Every day at 9:00am, run: Ledger/);
      rowNamed(again.doc, 'Ledger').querySelector('[data-routines-action="edit"]').click();
      assert.strictEqual(again.doc.querySelector('select[data-routine-field="frequency"]').value, 'day');
      assert.strictEqual(again.doc.querySelector('select[data-routine-field="time"]').value, '09:00');
      assert.strictEqual(again.doc.querySelector('select[data-routine-field="day"]'), null);
      again.dom.window.close();
    });
  });
});
