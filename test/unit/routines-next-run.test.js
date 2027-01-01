'use strict';
// The one path that produces every row's next-run time, and the wall it must
// not be read through.
//
// WHY THIS FILE EXISTS SEPARATELY FROM THE MODEL'S TESTS. The routines list is
// the FIRST consumer of the slot records. Until this card there was no reader
// at all, and the separation between the two stores held partly because of
// that. The scheduler keeps `routineState`, whose `lastRun` is the ONLY input
// to double-fire suppression, and it keeps the slot records, which say when a
// routine was due and which slots passed unserved. Reading the slot store's
// `due` into the suppression argument would type-check, would read as a tidy
// simplification, and would silently break catch-up. Nothing mechanical
// prevents it. This file is the mechanism.
//
// EVERY DATE IS BUILT FROM LOCAL COMPONENTS and read back through local
// getters, so nothing here describes the machine it runs on. The zone is set
// before the first require for the same reason the daylight-saving file sets
// one: node --test gives every file its own process, and continuous
// integration runs in UTC.
process.env.TZ = 'Europe/London';

const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { agentFile } = require('../helpers/workspace.js');
const { invalidateAgentCache, discoverAgents } = require('../../lib/agents/discovery.js');
const SCHEDULER_KEY = require.resolve('../../lib/scheduler.js');
const CLAUDE_KEY = require.resolve('../../lib/runtime/claude.js');

// A private copy per test, so wiring never leaks into the shared instance.
function freshScheduler() {
  const cached = require.cache[SCHEDULER_KEY];
  delete require.cache[SCHEDULER_KEY];
  const mod = require(SCHEDULER_KEY);
  delete require.cache[SCHEDULER_KEY];
  if (cached) require.cache[SCHEDULER_KEY] = cached;
  return mod;
}

// The shared instance, wired for the length of one test and put back after.
// Used where the assertion has to travel through discoverAgents, which
// requires the shared module rather than any private copy.
function withSharedScheduler(fn) {
  const sched = require(SCHEDULER_KEY);
  const prev = sched.wireSchedulerDeps({ now: () => NOW });
  const state = JSON.parse(JSON.stringify(sched.routineState));
  const slots = JSON.parse(JSON.stringify(sched.routineSlots));
  try {
    return withWorkspace(() => fn(sched));
  } finally {
    sched.wireSchedulerDeps(prev);
    for (const key of Object.keys(sched.routineState)) delete sched.routineState[key];
    Object.assign(sched.routineState, state);
    for (const key of Object.keys(sched.routineSlots.routines)) delete sched.routineSlots.routines[key];
    Object.assign(sched.routineSlots, slots);
  }
}

const SCHEDULE = 'every day at 07:00';
const KEY = 'piper:Compile the ops summary';

// A workspace holding one agent with one daily routine at 7:00am, torn down
// after. The mock's own setup: one routine, one agent, one execution target.
function withWorkspace(fn, opts = {}) {
  const config = require('../../lib/config.js');
  const original = config.getWorkspace();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'routines-next-run-'));
  config.setWorkspace(ws);
  const dir = path.join(ws, '.claude', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  // A key set to `undefined` in opts.routine is OMITTED from the block rather
  // than written as the word undefined. That is what an absent frontmatter key
  // is, and it is the only way to express the fixture this file needs most: a
  // routine with no `enabled` line at all. Spreading over a default of
  // `enabled: true` silently keeps the default.
  const routine = { name: 'Compile the ops summary', schedule: SCHEDULE, prompt: 'p', enabled: true, ...(opts.routine || {}) };
  for (const [k, v] of Object.entries(routine)) if (v === undefined) delete routine[k];
  fs.writeFileSync(path.join(dir, 'piper.md'), agentFile({
    name: 'piper', displayName: 'Piper', type: 'specialist', order: 1,
    routines: [routine],
  }));
  require('../helpers/approvals.js').seenHere(ws);
  invalidateAgentCache();
  try {
    return fn(freshScheduler(), ws);
  } finally {
    config.setWorkspace(original);
    invalidateAgentCache();
    fs.rmSync(ws, { recursive: true, force: true });
  }
}

// A scheduler whose child processes never reach a real binary. Same technique
// and the same reason as test/unit/scheduler-lib.test.js: the wiring seam
// reaches the clock and the socket, and neither is a child process.
function withFakeSpawn(fn) {
  const claude = require(CLAUDE_KEY);
  const realSpawn = claude.spawnClaude;
  const prevDeps = claude.wireClaudeRuntimeDeps({ getActualPort: () => 0 });
  const started = [];
  claude.spawnClaude = require('../helpers/routine-child.js').answering((args, opts) => {
    started.push({ args, opts });
    const { EventEmitter } = require('node:events');
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    return child;
  });
  try {
    return fn(started);
  } finally {
    claude.spawnClaude = realSpawn;
    claude.wireClaudeRuntimeDeps(prevDeps);
  }
}

// The state a routine is in when it has been seen but never run: the tick has
// recorded where its slot is and nothing else.
function anchor(sched, due) {
  sched.routineSlots.observedAt = null;
  sched.routineSlots.routines[KEY] = { due: due.toISOString(), schedule: 'daily:7:0', missed: [] };
}

const NOW = new Date(2026, 7, 20, 9, 20);            // Thursday, twenty past nine
const TODAYS_SLOT = new Date(2026, 7, 20, 7, 0);
const YESTERDAYS_SLOT = new Date(2026, 7, 19, 7, 0);
const TOMORROWS_SLOT = new Date(2026, 7, 21, 7, 0);

describe('one path produces every row\'s next-run time', () => {
  // AC-5 and AC-15, and the value the card warns is constrained rather than
  // copy. A next-run time that has already passed stays on TODAY rather than
  // rolling to tomorrow, which is why a missed row can only ever pair with a
  // next run today. Two design frames wrote tomorrow here and both were wrong.
  test('a slot that has already passed today stays on today', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      anchor(sched, TODAYS_SLOT);
      assert.deepStrictEqual(sched.nextRunFor(KEY, SCHEDULE), TODAYS_SLOT);
    });
  });

  test('a routine created after today\'s slot is not born overdue', () => {
    // MEASURED ON A REAL MACHINE. A routine was created at about 23:30 and
    // scheduled for midnight. Pressing "Approve plan" ran it at 23:44, well
    // before its scheduled time, and looked like the button had triggered a
    // test run. It had not: the routine was already due, because its slot is
    // computed on TODAY'S date and today's midnight had passed sixteen hours
    // before the routine existed. The approval was the only thing holding it
    // back, so lifting it released a run for a slot the routine was never
    // owed. Without the approval gate it would have run on creation.
    //
    // A slot that passed BEFORE a routine was first seen was never owed. A
    // slot that passed while it existed still is, which is the catch-up a
    // sleeping machine needs and is asserted below.
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      // First seen at 09:20 today, scheduled for 07:00: that slot predates it.
      sched.routineSlots.observedAt = null;
      sched.routineSlots.routines[KEY] = {
        due: TODAYS_SLOT.toISOString(), schedule: 'daily:7:0', missed: [],
        since: NOW.toISOString(),
      };
      assert.deepStrictEqual(sched.nextRunFor(KEY, SCHEDULE), TOMORROWS_SLOT,
        'the first run is the next one it could actually keep, not one from before it existed');
    });
  });

  test('a routine that existed through the slot still catches it up today', () => {
    // The other half, and the one AC-5 is about: this routine was there when
    // the slot passed, so it is owed. Rolling it to tomorrow would lose the
    // catch-up a machine that slept through the morning depends on.
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      sched.routineSlots.observedAt = null;
      sched.routineSlots.routines[KEY] = {
        due: TODAYS_SLOT.toISOString(), schedule: 'daily:7:0', missed: [],
        since: YESTERDAYS_SLOT.toISOString(),
      };
      assert.deepStrictEqual(sched.nextRunFor(KEY, SCHEDULE), TODAYS_SLOT,
        'a slot that passed while the routine existed stays on today');
    });
  });

  test('a routine that has already run is judged by its runs, not by when it was first seen', () => {
    // The roll-forward is scoped to routines with NO run history, and this is
    // the case that proves the scope earns its place. A routine first seen at
    // 09:20 today has a lastRun from yesterday, so it plainly existed before
    // then and its first-seen instant says nothing useful. Rolling forward on
    // it would push today's slot to tomorrow and lose a catch-up that is
    // genuinely owed, which is the failure AC-5 exists to prevent.
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      sched.routineSlots.observedAt = null;
      sched.routineSlots.routines[KEY] = {
        due: TODAYS_SLOT.toISOString(), schedule: 'daily:7:0', missed: [],
        since: NOW.toISOString(),
      };
      sched.routineState[KEY] = { lastRun: YESTERDAYS_SLOT.toISOString(), status: 'ok', duration: 1 };
      assert.deepStrictEqual(sched.nextRunFor(KEY, SCHEDULE), TODAYS_SLOT,
        'a routine with runs behind it keeps today, whatever its first-seen says');
    });
  });

  test('an entry written before first-seen was recorded keeps the old behaviour', () => {
    // State files from earlier versions carry no `since`. Guessing one would
    // either invent a history or silently skip a genuine catch-up, so an
    // entry without it is treated exactly as it was before this change.
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      anchor(sched, TODAYS_SLOT);
      assert.deepStrictEqual(sched.nextRunFor(KEY, SCHEDULE), TODAYS_SLOT,
        'no first-seen recorded means no claim about what predates the routine');
    });
  });

  test('a missed row takes its next run from that same path and gets today', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      anchor(sched, TODAYS_SLOT);
      // Missed yesterday, machine closed. The last run was the day before.
      sched.routineSlots.routines[KEY].missed = [{ slot: YESTERDAYS_SLOT.toISOString() }];
      sched.routineState[KEY] = {
        lastRun: new Date(2026, 7, 18, 7, 0).toISOString(), status: 'completed', duration: 3,
      };
      const facts = sched.routineDisplayFacts(KEY, SCHEDULE);
      assert.strictEqual(facts.nextRun, TODAYS_SLOT.toISOString(), 'a missed row pairs with today, never tomorrow');
      assert.strictEqual(facts.missedSlot, YESTERDAYS_SLOT.toISOString());
      // The same instant the path gives on its own, not a value produced for
      // this row by a branch of its own.
      assert.strictEqual(facts.nextRun, sched.nextRunFor(KEY, SCHEDULE).toISOString());
    });
  });

  test('a slot the last run already served moves on to the next one', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      anchor(sched, TODAYS_SLOT);
      sched.routineState[KEY] = { lastRun: new Date(2026, 7, 20, 7, 0, 12).toISOString(), status: 'completed', duration: 3 };
      assert.deepStrictEqual(sched.nextRunFor(KEY, SCHEDULE), TOMORROWS_SLOT);
    });
  });

  test('a run that caught up late still serves the slot it was late for', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      anchor(sched, TODAYS_SLOT);
      sched.routineState[KEY] = { lastRun: new Date(2026, 7, 20, 9, 14).toISOString(), status: 'completed', duration: 3 };
      assert.deepStrictEqual(sched.nextRunFor(KEY, SCHEDULE), TOMORROWS_SLOT);
    });
  });

  test('a failed run has served its slot too, so the row looks forward', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      anchor(sched, TODAYS_SLOT);
      sched.routineState[KEY] = { lastRun: TODAYS_SLOT.toISOString(), status: 'failed', duration: 0 };
      assert.deepStrictEqual(sched.nextRunFor(KEY, SCHEDULE), TOMORROWS_SLOT);
    });
  });

  test('a weekly routine steps a week rather than a day', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      const thisMonday = new Date(2026, 7, 24, 8, 0);   // the coming Monday
      sched.routineState[KEY] = { lastRun: thisMonday.toISOString(), status: 'completed', duration: 0 };
      assert.deepStrictEqual(sched.nextRunFor(KEY, 'every monday at 08:00'), new Date(2026, 7, 31, 8, 0));
    });
  });

  // THE SCENARIO THIS ROW EXISTS FOR, and the one a stale anchor breaks.
  //
  // The slot store's `due` is refreshed by the tick and by nothing else. A
  // machine closed for days reopens with an anchor days old, the client asks
  // for the roster the moment it connects, and the first tick is up to sixty
  // seconds after that and does not rebroadcast. So the anchor a row is built
  // from means "whenever this machine was last awake", and anchoring on it
  // renders a next run in the PAST: a weekday that has already gone.
  //
  // A missed row pairs with a next run TODAY. That value is constrained rather
  // than chosen, and this is precisely the case it is constrained in.
  test('a machine reopened after days closed does not show a next run in the past', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      // Sunday the sixteenth: the last time a tick was awake to record one.
      anchor(sched, new Date(2026, 7, 16, 7, 0));
      sched.routineSlots.routines[KEY].missed = [{ slot: new Date(2026, 7, 16, 7, 0).toISOString() }];
      sched.routineState[KEY] = {
        lastRun: new Date(2026, 7, 15, 7, 0, 20).toISOString(), status: 'completed', duration: 20,
      };
      const next = sched.nextRunFor(KEY, SCHEDULE);
      assert.ok(next >= NOW || next.toDateString() === NOW.toDateString(),
        `a next run of ${next} is already in the past`);
      assert.deepStrictEqual(next, TODAYS_SLOT);
      assert.strictEqual(sched.routineDisplayFacts(KEY, SCHEDULE).nextRun, TODAYS_SLOT.toISOString());
    });
  });

  // The same property said as a rule rather than as one scenario: whatever the
  // slot store was left holding, the row never names an instant that has
  // already gone by on an earlier day.
  test('no anchor the slot store can hold produces a next run on an earlier day', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      for (const stale of [
        new Date(2020, 0, 1, 7, 0), new Date(2026, 7, 16, 7, 0),
        new Date(2026, 7, 19, 7, 0), TODAYS_SLOT, new Date(2026, 8, 1, 7, 0),
      ]) {
        anchor(sched, stale);
        const next = sched.nextRunFor(KEY, SCHEDULE);
        assert.ok(next.toDateString() === NOW.toDateString() || next > NOW,
          `an anchor of ${stale.toISOString()} produced ${next.toISOString()}`);
      }
    });
  });

  test('a routine the slot records have never seen still knows when it runs next', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      // A routine made a moment ago, before the first tick has ever seen it.
      // Its schedule and the clock are enough, which is the whole reason the
      // anchor is not read out of a store that a tick has to fill in first.
      assert.deepStrictEqual(sched.nextRunFor(KEY, SCHEDULE), TODAYS_SLOT);
      assert.deepStrictEqual(sched.routineDisplayFacts(KEY, SCHEDULE),
        { nextRun: TODAYS_SLOT.toISOString(), lastStart: null, lastSlot: null, missedSlot: null,
          scheduleReadable: true, scheduleKind: 'daily' });
    });
  });

  test('a schedule nothing can parse names no next run', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      anchor(sched, TODAYS_SLOT);
      assert.strictEqual(sched.nextRunFor(KEY, '0 7 * * *'), null);
      // AND IT SAYS SO, which is the half that was missing. A null next run
      // means several things: already ran this period, paused, or a schedule
      // nothing here understands. Only the last is permanent and only the last
      // is something the file's author can fix, so the fact travels rather
      // than being inferred from an absent instant.
      assert.deepStrictEqual(sched.routineDisplayFacts(KEY, '0 7 * * *'),
        { nextRun: null, lastStart: null, lastSlot: null, missedSlot: null,
          scheduleReadable: false, unreadableMonthDay: null });
    });
  });

  test('a slot record with nothing readable in it does not stop the row', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      // A hand edit or a truncated write. The anchor never came from here, so
      // an unreadable record costs the row its missed slot and nothing else.
      sched.routineSlots.routines[KEY] = { due: 'not a time', schedule: 'daily:7:0', missed: [] };
      assert.deepStrictEqual(sched.nextRunFor(KEY, SCHEDULE), TODAYS_SLOT);
    });
  });

  // What a clock set wrong or a restored backup produces. The row used to step
  // over every slot at or before the stamp, so a run stamped years ahead
  // walked until a bound stopped it, while the tick fired the routine that
  // morning. A run serves only the slot of its own period, which no stamp
  // years away is in, so the row names today's slot: the one the tick fires.
  test('a last run absurdly far in the future serves nothing today, so the row names today\'s slot', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      anchor(sched, TODAYS_SLOT);
      sched.routineState[KEY] = {
        lastRun: new Date(2030, 0, 1, 7, 0).toISOString(), status: 'completed', duration: 3,
      };
      assert.deepStrictEqual(sched.nextRunFor(KEY, SCHEDULE), TODAYS_SLOT);
      assert.deepStrictEqual(sched.getNextRun(SCHEDULE, sched.routineState[KEY].lastRun), TODAYS_SLOT,
        'which is the slot the tick fires');
    });
  });

  test('the slot the last run served is named, so a late run can be told from a punctual one', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      anchor(sched, TODAYS_SLOT);
      sched.routineState[KEY] = { lastRun: new Date(2026, 7, 20, 9, 14).toISOString(), status: 'completed', duration: 3 };
      assert.strictEqual(sched.routineDisplayFacts(KEY, SCHEDULE).lastSlot, TODAYS_SLOT.toISOString());
    });
  });

  test('a last run that is not a time names no slot', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      anchor(sched, TODAYS_SLOT);
      sched.routineState[KEY] = { lastRun: 'not a time', status: 'completed', duration: 3 };
      assert.strictEqual(sched.routineDisplayFacts(KEY, SCHEDULE).lastSlot, null);
      assert.deepStrictEqual(sched.nextRunFor(KEY, SCHEDULE), TODAYS_SLOT);
    });
  });
});

// ===== THE ROW AND THE TICK AGREE ABOUT A ROUTINE MOVED ON A DAY IT RAN =====
//
// A routine keeps its run stamp when its schedule moves, and two readers then
// ask that stamp whether the new slot has been served: the tick, which decides
// whether to fire it, and the row, which tells a reader when it will run. They
// used to ask different questions. The tick compared the stamp's hour for a
// daily routine and its weekday alone for a weekly one, while the row compared
// full times, so a routine moved to a later minute in the same hour, or to any
// later time on a weekly routine's own day, showed a next run the tick never
// fired, and nothing on the row said why.
//
// THE RULE THE TABLE HOLDS THEM TO. Wherever the tick names a slot, the row
// names that slot. Wherever the tick holds the routine, the row names a slot in
// a later period. Each case also states what the tick says, because two
// readers that agree on the wrong answer would satisfy the rule alone.
//
// Every case starts from the same morning: a routine scheduled for 20:01 on
// Friday 6 November 2026 ran then and was stamped at 20:03, when it finished.
describe('the row and the tick agree about a routine moved on a day it ran', () => {
  const friday = (hour, minute) => new Date(2026, 10, 6, hour, minute);
  const thursday = (hour, minute) => new Date(2026, 10, 5, hour, minute);
  const saturday = (hour, minute) => new Date(2026, 10, 7, hour, minute);
  const nextThursday = (hour, minute) => new Date(2026, 10, 12, hour, minute);
  const nextFriday = (hour, minute) => new Date(2026, 10, 13, hour, minute);
  const RAN = friday(20, 3);

  // [what changed, the schedule it now has, the stamp, [[asked at, what the tick says]]]
  const CASES = [
    ['a daily routine moved later in the same hour', 'every day at 20:30', RAN,
      [[friday(20, 29), friday(20, 30)], [friday(20, 30), friday(20, 30)], [friday(20, 31), friday(20, 30)]]],
    ['a daily routine moved later, into another hour', 'every day at 21:30', RAN,
      [[friday(21, 29), friday(21, 30)], [friday(21, 30), friday(21, 30)], [friday(21, 31), friday(21, 30)]]],
    ['a daily routine moved earlier', 'every day at 19:00', RAN,
      [[friday(20, 10), null], [saturday(18, 59), saturday(19, 0)], [saturday(19, 0), saturday(19, 0)], [saturday(19, 1), saturday(19, 0)]]],
    ['a daily routine moved to a time already gone, after the run finished', 'every day at 20:05', RAN,
      [[friday(20, 10), friday(20, 5)], [friday(20, 11), friday(20, 5)]]],
    ['a daily routine moved to a time already gone, while the run was still going', 'every day at 20:02', RAN,
      [[friday(20, 10), null], [saturday(20, 1), saturday(20, 2)], [saturday(20, 2), saturday(20, 2)], [saturday(20, 3), saturday(20, 2)]]],
    ['a daily routine moved to a time already gone, with no run that day', 'every day at 19:00', thursday(20, 3),
      [[friday(20, 10), friday(19, 0)], [friday(20, 11), friday(19, 0)]]],
    ['a weekly routine moved later on its own day', 'every friday at 20:30', RAN,
      [[friday(20, 29), friday(20, 30)], [friday(20, 30), friday(20, 30)], [friday(20, 31), friday(20, 30)]]],
    ['a weekly routine moved later on its own day, into another hour', 'every friday at 23:00', RAN,
      [[friday(22, 59), friday(23, 0)], [friday(23, 0), friday(23, 0)], [friday(23, 1), friday(23, 0)]]],
    ['a weekly routine moved earlier on its own day', 'every friday at 19:00', RAN,
      [[friday(20, 10), null], [nextFriday(18, 59), nextFriday(19, 0)], [nextFriday(19, 0), nextFriday(19, 0)], [nextFriday(19, 1), nextFriday(19, 0)]]],
    ['a weekly routine moved to a later weekday', 'every saturday at 20:01', RAN,
      [[friday(20, 10), saturday(20, 1)], [saturday(20, 0), saturday(20, 1)], [saturday(20, 1), saturday(20, 1)], [saturday(20, 2), saturday(20, 1)]]],
    ['a weekly routine moved to an earlier weekday', 'every thursday at 20:01', RAN,
      [[friday(20, 10), nextThursday(20, 1)], [nextThursday(20, 0), nextThursday(20, 1)], [nextThursday(20, 1), nextThursday(20, 1)]]],
  ];

  for (const [change, schedule, stamp, probes] of CASES) {
    test(change, () => {
      for (const [now, fires] of probes) {
        const sched = freshScheduler();
        sched.wireSchedulerDeps({ now: () => now });
        sched.routineState[KEY] = { lastRun: stamp.toISOString(), status: 'completed', duration: 120 };
        const when = `${schedule}, asked at ${now.toString().slice(0, 21)}`;

        const tick = sched.getNextRun(schedule, sched.routineState[KEY].lastRun);
        const row = sched.routineDisplayFacts(KEY, schedule).nextRun;
        if (tick) {
          assert.strictEqual(row, tick.toISOString(), `${when}: the row names the slot the tick fires`);
        } else {
          const next = new Date(row);
          assert.ok(next > now && next.toDateString() !== now.toDateString(),
            `${when}: the tick holds the routine, so the row names a later period, not ${row}`);
        }
        assert.deepStrictEqual(tick, fires, `${when}: the tick`);
      }
    });
  }

  // A STAMP FROM THE FUTURE SERVES NOTHING TODAY, which a clock set wrong or a
  // restored backup can produce. A run serves the slot of its own period and
  // no other, so a run stamped tomorrow, or next Friday, is at or after
  // today's slot without having served it. Both readers say so: the tick fires
  // today's slot, and the row names it.
  test('a run stamped on a later day holds nothing today, for the tick or the row', () => {
    for (const [schedule, stamp] of [['every day at 20:30', saturday(20, 40)], ['every friday at 20:30', nextFriday(20, 40)]]) {
      const sched = freshScheduler();
      const now = friday(20, 31);
      sched.wireSchedulerDeps({ now: () => now });
      sched.routineState[KEY] = { lastRun: stamp.toISOString(), status: 'completed', duration: 120 };
      assert.deepStrictEqual(sched.getNextRun(schedule, sched.routineState[KEY].lastRun), friday(20, 30),
        `${schedule}: a run stamped ${stamp.toDateString()} held today's slot at the tick`);
      assert.strictEqual(sched.routineDisplayFacts(KEY, schedule).nextRun, friday(20, 30).toISOString(),
        `${schedule}: and the row named another`);
    }
  });
});

describe('when the last run began', () => {
  // `routineState.lastRun` is the moment a finished run ENDED, and `duration`
  // is how long it took. A row that measured lateness against the stamp would
  // be measuring the run's own length as much as its lateness, and an agent
  // run routinely lasts longer than the boundary the row uses.
  test('a finished run reports the moment it started, not the moment it ended', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      anchor(sched, TODAYS_SLOT);
      // Fired on its slot, worked for eleven minutes.
      sched.routineState[KEY] = {
        lastRun: new Date(2026, 7, 20, 7, 11, 12).toISOString(), status: 'completed', duration: 11 * 60,
      };
      assert.strictEqual(sched.lastRunStartedAt(KEY).toISOString(),
        new Date(2026, 7, 20, 7, 0, 12).toISOString());
      assert.strictEqual(sched.routineDisplayFacts(KEY, SCHEDULE).lastStart,
        new Date(2026, 7, 20, 7, 0, 12).toISOString());
    });
  });

  // Every writer that leaves the duration unset has already stamped the start:
  // a run in flight, one a dead process left behind, and a start that threw.
  //
  // The last two entries are not writers, they are FILES. routine-state.json
  // is on the user's disk, survives upgrades, and can be hand edited, so a
  // duration that is missing or is not a number is reachable without any code
  // producing it. Subtracting one of those gives an invalid date, and the row
  // would lose its whole second line rather than saying anything wrong, which
  // is the kind of failure nobody reports.
  test('a stamp with no duration is already the start', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      anchor(sched, TODAYS_SLOT);
      for (const state of [
        { lastRun: TODAYS_SLOT.toISOString(), status: 'running', duration: null },
        { lastRun: TODAYS_SLOT.toISOString(), status: 'interrupted', duration: null },
        { lastRun: TODAYS_SLOT.toISOString(), status: 'failed', duration: 0, error: 'spawn refused' },
        { lastRun: TODAYS_SLOT.toISOString(), status: 'completed' },
        { lastRun: TODAYS_SLOT.toISOString(), status: 'completed', duration: 'fast' },
      ]) {
        sched.routineState[KEY] = state;
        assert.strictEqual(sched.lastRunStartedAt(KEY).toISOString(), TODAYS_SLOT.toISOString(),
          `${state.status} moved the start`);
      }
    });
  });

  test('a routine that has never run has no start', () => {
    withWorkspace((sched) => {
      sched.wireSchedulerDeps({ now: () => NOW });
      assert.strictEqual(sched.lastRunStartedAt(KEY), null);
      sched.routineState[KEY] = { lastRun: 'not a time', status: 'completed', duration: 3 };
      assert.strictEqual(sched.lastRunStartedAt(KEY), null);
    });
  });

  // A run that began at 23:58 and finished after midnight served the slot on
  // the day it STARTED. Taking the slot from the end names the wrong day, and
  // the row would call a punctual run late by a whole period.
  test('the slot a run served is the one on the day it started', () => {
    withWorkspace((sched) => {
      const lateNight = new Date(2026, 7, 20, 23, 58);
      sched.wireSchedulerDeps({ now: () => new Date(2026, 7, 21, 9, 0) });
      sched.routineSlots.routines[KEY] = {
        due: new Date(2026, 7, 21, 23, 58).toISOString(), schedule: 'daily:23:58', missed: [],
      };
      sched.routineState[KEY] = {
        // Started 23:58 on the twentieth, ran nine minutes, finished on the
        // twenty first.
        lastRun: new Date(2026, 7, 21, 0, 7).toISOString(), status: 'completed', duration: 9 * 60,
      };
      const facts = sched.routineDisplayFacts(KEY, 'every day at 23:58');
      assert.strictEqual(facts.lastSlot, lateNight.toISOString(),
        'the slot was taken from the day the run ended rather than the day it began');
      assert.strictEqual(facts.lastStart, lateNight.toISOString());
    });
  });
});

describe('the two stores stay apart', () => {
  // AC-8. Everything this view adds is a READ. The value double-fire
  // suppression depends on is untouched by all of it, and so is the slot
  // store: a display that wrote back into either would be the defect this
  // whole card was warned about.
  test('nothing this view adds writes to either store', () => {
    // The SHARED instance, not a private copy, because the assertion below
    // travels through discoverAgents, and discovery requires the shared module
    // at use time. A private copy would leave the roster reading a different
    // pair of stores from the ones this test wrote to, which would pass while
    // proving nothing. The wiring is put back afterwards.
    withSharedScheduler((sched) => {
      anchor(sched, TODAYS_SLOT);
      sched.routineSlots.routines[KEY].missed = [{ slot: YESTERDAYS_SLOT.toISOString() }];
      sched.routineState[KEY] = {
        lastRun: new Date(2026, 7, 18, 7, 0).toISOString(), status: 'completed', duration: 3,
      };
      const stateBefore = JSON.stringify(sched.routineState);
      const slotsBefore = JSON.stringify(sched.routineSlots);

      sched.nextRunFor(KEY, SCHEDULE);
      sched.routineDisplayFacts(KEY, SCHEDULE);
      // And through the surface the client actually receives it on.
      const agents = discoverAgents();
      const routine = agents.find(a => a.id === 'piper').routines[0];
      assert.strictEqual(routine.nextRun, TODAYS_SLOT.toISOString(), 'the roster carries the value');

      assert.strictEqual(JSON.stringify(sched.routineState), stateBefore,
        'the value double-fire suppression reads has been written to');
      assert.strictEqual(JSON.stringify(sched.routineSlots), slotsBefore,
        'the slot records have been written to, and this view only ever reads them');
    });
  });


  // AC-9. The separation, proven by a test rather than asserted in a comment.
  //
  // THE MUTATION THIS EXISTS TO CATCH, in its exact form: in the tick, change
  //   getNextRun(routine.schedule, routineState[key]?.lastRun)
  // to
  //   getNextRun(routine.schedule, routineSlots.routines[key]?.due)
  // The types match, it reads as a tidy simplification, and it turns this test
  // red because the slot store's `due` is today's slot, which the daily
  // suppression then reads as "already ran today" and the catch-up run this
  // routine is still owed never happens.
  test('a slot already gone today is still caught up when nothing has run', () => {
    // The fake spawn is installed BEFORE the scheduler is loaded: the module
    // destructures spawnClaude at load, so a copy made first holds the real
    // one and this test would reach whatever binary happens to be on the
    // machine.
    withFakeSpawn((started) => {
      withWorkspace((sched) => {
        sched.wireSchedulerDeps({ now: () => NOW, getWssClients: () => [] });
        // Nothing has run. The machine was closed at 7:00am and opened at
        // twenty past nine, which is the ordinary case for a laptop.
        assert.deepStrictEqual(sched.routineState, {});

        const timer = { fn: null };
        const realSetInterval = global.setInterval;
        global.setInterval = (fn) => { timer.fn = fn; return { unref() {} }; };
        try {
          sched.startScheduler();
        } finally {
          global.setInterval = realSetInterval;
        }
        timer.fn();
        sched.stopScheduler();

        assert.strictEqual(started.length, 1,
          'the slot that went by while the machine was closed was not caught up');
        assert.strictEqual(sched.routineState[KEY].status, 'running');
        // And the anchor the tick left behind is today's slot, which is what
        // the row renders and what must never be fed back in above.
        assert.strictEqual(sched.routineSlots.routines[KEY].due, TODAYS_SLOT.toISOString());
      });
    });
  });
});

// ===== A ROUTINE NOBODY TURNED ON IS OWED NO MISSED SLOTS =====
//
// The row withholds the missed line while a routine is not enabled, because
// "Rundock was closed at 7:00am yesterday" names a cause that did not apply: a
// routine that was never in service did not miss anything.
//
// THAT WITHHOLDING IS WORTHLESS IF THE RECORDS SURVIVE. Slot observation runs
// on every tick for every routine with a readable schedule, so a routine held
// back for a week accumulates a week of missed slots, and the moment somebody
// presses Turn on the row starts reporting them. The false cause returns at
// exactly the moment the person acted, which is the worst time for it.
//
// So nothing is recorded while the routine is not enabled, and the anchor still
// moves, which is why this is not a skipped call: freezing the anchor would
// leave every slot since waiting, and the first tick after it is turned on
// would enumerate the lot.
//
// PAUSED IS DELIBERATELY NOT COVERED. A paused routine WAS in service and its
// owner suspended it; that it keeps accruing records is a decision this project
// already took, and test/unit/scheduler-lib.test.js pins it.
describe('a routine that was never turned on records no missed slots', () => {
  const OBSERVED_TUESDAY_NIGHT = new Date(2026, 7, 18, 22, 0);
  const TUESDAYS_SLOT = new Date(2026, 7, 18, 7, 0);

  // Last seen on Tuesday evening, so WEDNESDAY's 7:00am slot went by with
  // nobody watching. Deliberately not today's slot: a slot on the current date
  // is never recorded as missed because it is still catchable today, so a
  // fixture built around it would report an empty list whatever the gate did.
  function seenTwoNightsAgo(sched) {
    sched.routineSlots.observedAt = OBSERVED_TUESDAY_NIGHT.toISOString();
    sched.routineSlots.routines[KEY] = {
      due: TUESDAYS_SLOT.toISOString(), schedule: 'daily:7:0', missed: [],
    };
  }

  function tick(sched) {
    const realSetInterval = global.setInterval;
    let fn = null;
    global.setInterval = (f) => { fn = f; return { unref() {} }; };
    try { sched.startScheduler(); } finally { global.setInterval = realSetInterval; }
    fn();
    sched.stopScheduler();
  }

  const missedOf = (sched) => sched.routineSlots.routines[KEY].missed.map(m => m.slot);

  test('a routine with no enabled key accrues nothing while it waits', () => {
    withFakeSpawn(() => {
      withWorkspace((sched) => {
        sched.wireSchedulerDeps({ now: () => NOW, getWssClients: () => [] });
        seenTwoNightsAgo(sched);
        tick(sched);
        assert.deepStrictEqual(missedOf(sched), [],
          'a routine that was never going to run was recorded as having missed a slot');
        // And the anchor moved anyway, so turning it on later does not produce
        // a burst of misses for the days it sat waiting.
        assert.strictEqual(sched.routineSlots.routines[KEY].due, TODAYS_SLOT.toISOString(),
          'the anchor froze, so the first tick after it is turned on reports a backlog');
      }, { routine: { enabled: undefined } });
    });
  });

  // THE TRANSITION, which is the whole point. Nothing accrued while it waited,
  // so nothing surfaces when it is turned on.
  test('turning one on surfaces no missed slot from the days it was waiting', () => {
    withFakeSpawn(() => {
      withWorkspace((sched, ws) => {
        sched.wireSchedulerDeps({ now: () => NOW, getWssClients: () => [] });
        seenTwoNightsAgo(sched);
        tick(sched);

        // Somebody presses Turn on, which writes the key into the file.
        fs.writeFileSync(path.join(ws, '.claude', 'agents', 'piper.md'), agentFile({
          name: 'piper', displayName: 'Piper', type: 'specialist', order: 1,
          routines: [{ name: 'Compile the ops summary', schedule: SCHEDULE, prompt: 'p', enabled: true }],
        }));
        invalidateAgentCache();
        tick(sched);

        assert.deepStrictEqual(missedOf(sched), [],
          'the days it spent waiting came back as slots Rundock was closed for');
      }, { routine: { enabled: undefined } });
    });
  });

  // The control. Without it "nothing was recorded" is satisfied by observation
  // that stopped working altogether.
  test('a routine in service still records the slot it missed', () => {
    withFakeSpawn(() => {
      withWorkspace((sched) => {
        sched.wireSchedulerDeps({ now: () => NOW, getWssClients: () => [] });
        seenTwoNightsAgo(sched);
        tick(sched);
        assert.deepStrictEqual(missedOf(sched), [YESTERDAYS_SLOT.toISOString()],
          'the slot that went by while nobody was watching stopped being recorded');
      }, { routine: { enabled: true } });
    });
  });
});
