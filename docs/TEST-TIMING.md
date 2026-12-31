# Test timing and flakiness

A test that passes alone and fails when the machine is busy is not a flaky
test. It is a test that asserts something about scheduling instead of
something about behaviour, and the load is what makes that visible.

This document is the inventory of every place in `test/` where an assertion
depends on timing or on how two things interleave, what each one is standing
in for, and what we decided to do about it. It exists so that the next person
who hits an intermittent failure can find out in one place whether it is
known, and so that a new one gets classified rather than re-run until green.

Read [The rule](#the-rule) before writing any new wait.

## Start here: a test just failed and passed on re-run

Look it up in [The inventory](#the-inventory). If it is listed as **accepted**,
the entry says what the failure means and what the real ceiling is. If it is
listed as **fixed**, a genuine failure is now a real finding and should not be
re-run away.

If it is not listed at all, it is a new instance of this class. Classify it
using the rule below, add it here, and fix or accept it in the same change.
Re-running until green and moving on is how this class grew in the first
place.

Either way, record the flake in [FLAKES.md](FLAKES.md), the register of every
test that has flaked: a test that flakes twice is fixed or quarantined.

**Do not silence a flake by widening its assertion.** A test that no longer
fails under load and no longer fails when the behaviour breaks has been
deleted, not fixed. Every fix in this document was checked by breaking the
behaviour it guards and confirming the test still goes red.

## The rule

Almost every timing bug in this suite reduces to one question: **is the
assertion that a state is REACHED, or that a state is NEVER reached?**

**Reached: never sleep. Wait for the condition.** A fixed sleep before a
positive assertion is a bet that the machine is at least as fast as the author
guessed. It is the single largest source of load-sensitivity in this suite.
Use `h.waitUntil(predicate)`, `client.waitFor(pred)`, or `h.waitForPidExit(pid)`.
All three poll, all three are bounded, and all three fail with something
readable.

**Never reached: real elapsed time is the only proof.** You cannot poll for
the absence of an event. `h.delay(ms)` is correct here, and the constant should
be a stated multiple of the interval the behaviour runs on, not a round number
that felt long enough. A negative proved by too short a sleep passes
vacuously, which is worse than failing, so say what the sleep outlives.

**Better than either: remove the clock.** `t.mock.timers` advances a
production interval with no wall-clock cost and makes exact counts
deterministic. `test/unit/root-remainder-edges.test.js` drives a 10-second
production failsafe this way; `test/unit/scheduler-lib.test.js` and
`test/unit/scheduler-slots-dst.test.js` use it throughout. Where a duration
belongs to production code, prefer injecting it (`codex-appserver.test.js`
passes millisecond budgets in as options) over sleeping past it.

### Two failure shapes worth naming

**A count that races.** `assert.strictEqual(invs.length, 1)` reads a log
written by a child process, at an instant the test chose. It cannot see a
second entry that has not been written yet. A lower bound (`>= 1`) or a
barrier before the read (wait for a control event that must arrive after the
one in question) both fix it; the barrier is stronger.

**A measurement window with a poller in it.** Any counter armed for the
duration of a request counts whatever else the server does during that
request. Two things in this server run on fixed 2s intervals: the
agents-directory poller and the file-tree poller. On an idle machine the
window is under a millisecond and they never collide; under contention the
window stretches until one lands inside it. Attribute reads to the caller, or
exclude the paths the code under test provably never touches.

## The inventory

Every entry is `file:line`, the test, and what the constant stands in for.
Three classifications:

- **fixed**: was load-sensitive, now waits on a condition or attributes its
  measurement properly. A failure is a real finding.
- **accept**: timing-dependent by nature and correct as written. The reason is
  stated. Usually a negative proof, where elapsed time is the only evidence.
- **isolate**: correct in itself, but competes for the machine and should not
  run beside a full suite.

### Has actually failed

These are the documented instances. Evidence is in `docs/evidence/` and in commit
messages.

| Test | Evidence | Status |
|---|---|---|
| `test/integration/file-tree-cache.test.js` "an unchanged workspace is not re-walked", "editing file CONTENTS does not force a re-walk" | Counter included `.claude`, racing the 2s agents poller | **fixed** |
| `test/integration/search-warmup.test.js` all three tests | Blocked a card's gate five times; 6,000-file index against an 8s default | **fixed** |
| `test/unit/red-first.test.js` "an interrupt during the reverted run does not leave the tree reverted" | Signal fired after a guessed 150ms | **fixed** |
| `test/unit/red-first.test.js` "a test command that traps SIGINT does not hold the tree hostage" | Same shape at 300ms; recorded as a flake in `docs/evidence/scheduler-lifecycle-evidence.md` | **fixed** |
| `test/unit/red-first-orphans.test.js` "a second start is refused..." | Failed on CI Node 24 under load: first because `sleep 25` was a budget for the test's own duration; later because it read the run record once, as soon as the suite's shell had written its pids, and the tool names the group in the record only after the spawn returns, so the read could see `group: null`. It now waits for the record to name the group the shell heads. See [FLAKES.md](FLAKES.md) | **fixed** |
| Playwright browser suite | 2026-08-14, traced to contention | **isolate** (see below) |
| `test/e2e/packages-manage.spec.js` "a package is a card; opening Packages checks for updates; a package updates, then uninstalls, from its card" | Passed its 60-second test timeout on a CI runner, 2026-10-11; the longest single test in the browser suite | **retry once**, see [FLAKES.md](FLAKES.md) |
| `test/e2e/packages-install.spec.js` "switching workspace returns the flow to idle, discarding the previous plan" | Failed on main 2026-09-29, 2026-10-02 and 2026-10-11: the setup conversation of a fresh workspace took the screen mid-click, and an unbounded click on the hidden item outlasted its poll | **fixed**, see [FLAKES.md](FLAKES.md) |
| `test/e2e/trust-boundary-app.spec.js` "a source edited on disk after mount raises the reload-theirs or keep-mine choice instead of being overwritten" | Failed in CI 2026-10-28, reading the source as empty: `isVisible({ timeout })` does not wait, so a retry could see the banner the previous attempt raised late and read the file mid-save. Each attempt now waits for its own outcome, the banner raised or the view's save on disk, before the next one starts | **fixed**, see [FLAKES.md](FLAKES.md) |
| `test/integration/delegation.test.js` "agent CRUD while an orchestrator is live flags it..." | Spawn count 1, saw 2, twice during gate runs; `docs/evidence/scheduler-lifecycle-evidence.md` | **not fixed**, see below |
| `test/integration/process-lifecycle.test.js` | Failed once in setup; `docs/evidence/navigation-inventory-evidence.md` | **not fixed**, see below |

The server already carries one fix of this exact class: `rebaselineAgentsWatcher`
in `server.js` exists because the arm-then-scaffold order guaranteed a roster
refresh about 2s into every workspace entry, which surfaced as a CI spawn-count
flake on main (2026-08-11). The comment there is worth reading before touching
anything that involves the agents poller.

### Fixed in this pass

**`test/integration/file-tree-cache.test.js`** counted every `readdirSync`
under the workspace, `.claude` included, while the agents-directory poller
reads `.claude/agents` every 2s. Measured: over a 5-second window the counter
saw exactly two reads, both of `.claude/agents`, and zero belonging to the
tree. The real measurement window is under a millisecond on an idle machine,
which is why 65 runs under artificial CPU load did not reproduce it; under
real contention the window stretches until a 2s tick lands in it. The counter
now excludes dotfolders, which costs no coverage because `getFileTree` filters
`!item.name.startsWith('.')` before recursing and so cannot read one. The
sibling suite `test/integration/external-tree-changes.test.js` already counted
this way for the same reason.

Removing that noise then exposed a second defect underneath it, in the same
file's precondition `first.dirReads > 0`. The cache is WARM from the moment
`armFileTreeWatcher` arms it at boot, and the only reason the first request
walked at all was that scaffolding wrote into the workspace afterwards and
bumped the root mtime. That is boot ordering, not a property of the test, and
the old counter had been papering over it: a `.claude/agents` read landing in
the window made `dirReads` non-zero whatever the cache did. With the count
honest, a tree-poll tick warming the cache before the first request drops it to
zero and the precondition fails, which is what a full-suite run on this branch
did. Two changes make it deterministic: the external-change poll is pushed out
of reach for this file, since it is a competing writer to the cache under
measurement and has its own suite elsewhere, and the test now creates a file to
make the cache stale on purpose rather than inheriting staleness from the boot
sequence. Verified with 24 parallel runs under saturated CPU, all green, and
still red when the cache is disabled.

**`test/integration/search-warmup.test.js`** waits on `search_index ready`
with the harness default of 8000ms, after writing 6,000 markdown files and
indexing them, three times over. Measured idle: 1.5 to 2.2 seconds per test.
That is four-fold headroom on the heaviest fixture in the suite, on the
assumption that CI disks behave like a local SSD. The waits now carry an
explicit timeout that names the work it covers. This weakens nothing: a
warm-up that genuinely never completes still fails, just later.

**`test/unit/red-first.test.js`** fired SIGINT a fixed 150ms (and, in the
sibling test, 300ms) after the phrase `restoring the source` appeared on
stdout. The sleep is a guess at how far past that line the unlink is. Both now
wait for the state the interrupt is supposed to catch.

**`test/unit/red-first-orphans.test.js`** "AC-5, AC-6" held its first run open
with `sleep 25`, then asserted mid-flight that the run was still alive. 25
seconds is a budget for everything the test does in between, including a
synchronous `spawnSync` that runs git. On a slow runner the sleep ends first
and the assertion fails for a reason unrelated to what it tests. It now uses
`LONG`, the duration the rest of that file already uses for a suite that must
not end on its own.

**`test/unit/style-drift.test.js`** wrote its fixture to one fixed path,
`public/styles/__drift-fixture.css`, for the length of each test, because the
lint reads files relative to the repository root. Two runs at once in the same
checkout (a gate in one window, a card's own run in another) could write, read
and delete each other's file, and any suite that walks the stylesheets could
meet a half-written fixture full of deliberately wrong colours. The fixture is
now named for the writing process (`__drift-fixture-<pid>.css`, from
`test/helpers/drift-fixture.js`), and the lint's own scan and every suite that
walks the stylesheets pass over any file of that shape. A test writes a second
process's fixture beside its own and proves each run reads only its own.

### The remaining duration budgets in `red-first-orphans.test.js`

Four stand-in suites in that file still carry a foreground duration, and they
are not all the same shape. Listed because the fix above removed only the one
that had failed.

- **`sleep 30` at lines 303, 386 and 437** is the same budget as the one fixed,
  and only survives because those three tests do far less between starting the
  run and asserting on it: no nested `spawnSync`, no second tool invocation.
  Nothing makes 30 seconds correct, it is just further from the edge. If one of
  these fails on a loaded runner, it is this, and the fix is the one applied to
  AC-5, AC-6.
- **`sleep 3` at line 698** is a different case and must NOT be given `LONG`.
  Two starts race, one must be refused and the other must reach a conclusion,
  so the winner is required to FINISH inside the test. A duration nothing can
  outrun would hang the winner and turn `concluded.length === 1` red. The
  exposure is real and inverted: the refusal has to land inside those three
  seconds, and on a slow runner the winner can finish and give back its claim
  before the loser gets there, at which point the loser concludes instead of
  being refused. Fixing it needs a barrier the test can wait on, not a
  different constant.

### Accepted, with reason

A fixed sleep before a NEGATIVE assertion is correct: there is no condition to
poll for. These are listed so that a future reader does not "fix" them into
polls, which would make them prove nothing.

| Location | Sleep | Outlives |
|---|---|---|
| `test/integration/boundary-permissions.test.js:65,101,138,221,242` | 300 | "no permission card is coming" |
| `test/integration/claude-keepalive.test.js:80` | `KEEPALIVE_MS * 4` | "the heartbeat has stopped" |
| `test/integration/codex-approvals.test.js:185,207` | 200, 300 | "no duplicate `done` envelope is coming" |
| `test/integration/codex-delegation.test.js:145,180` | 400 | "the stale `end_delegation` did not kill the restored parent" |
| `test/integration/codex-keepalive.test.js:80` | `KEEPALIVE_MS * 4` | "the heartbeat has stopped" |
| `test/integration/delegation.test.js:109` | 300 | "no second spawn for a duplicate delegation" |
| `test/integration/delegation.test.js:432` | 1200 | "the circuit breaker stopped a fourth hop" |
| `test/integration/external-tree-changes.test.js:241,263,293,317,380` | `POLL_MS * 6` | six poll intervals with no push |
| `test/integration/kill-window.test.js:226` | 800 | "no stray routing-prompt result" |
| `test/integration/process-lifecycle.test.js:70` | `REAP_MS * 5` | "the sweep did not take a conversation with a background task" |
| `test/integration/reaper-disabled.test.js:40` | `WOULD_HAVE_REAPED_MS * 6` | "no sweep is armed at all" |
| `test/integration/scheduler-workspace-lifecycle.test.js:498` | 500 | "the new start did not re-fire a mid-run routine" |
| `test/integration/smoke-plan.test.js:104` | 600 | "no auto-resume turn started" |
| `test/integration/watcher-baseline.test.js:55` | 4500 | two full watcher polls from boot |
| `test/integration/workspace-move.test.js:110,155` | 150, 200 | "orphan cleanup signalled nothing", "no rebuild started" |
| `test/integration/workspace-rollback-poll.test.js:149` | `POLL_MS * 6` | "the rollback re-baselined the poll, so nothing was pushed" |
| `test/integration/live-refresh.test.js:41,59` | `timeout: 1600` | a deliberate `waitFor` expiry inside `assert.rejects` |
| `test/unit/codex-appserver.test.js:817` | 150 | "no auto-restart fired" |
| `test/unit/startup-file-guard.test.js:207` | 200, five 40ms intervals | "one card, not one per workspace" |
| `test/unit/startup-file-guard.test.js:501,537` | 200, ten 20ms intervals | "a check that keeps failing is not asked about again at every pass" |
| `test/unit/scheduler-lib.test.js:648,1285,1294,1522` | `until(() => false, N)` | "no release / no death / nothing stronger sent" |
| `test/e2e/viewers.spec.js:482,539,569,915` | 200, 300, 900, 2000 | "no toolbar", "no spurious autosave", "the flag outlived the old 600ms clear", "no false conflict past the watcher poll" |
| `test/e2e/search.spec.js:93` | 600 | "the flash animation did not replay" |
| `test/unit/wait-for.test.js:73` | `>= 50` against a 60ms budget | "the helper did not short-circuit its deadline" |

`h.delay()`'s own doc comment in `test/helpers/harness.js` states this rule and
records the flake that produced it: `REAP_SWEEP_MS` is floored at 1000ms in
`server.js` regardless of `RUNDOCK_IDLE_REAP_MS`, so a test that sleeps a
multiple of the idle window is racing that floor rather than the behaviour.
That race failed CI on Node 24 while Node 22 passed the same commit.

Two accepted entries are weaker than they look and are recorded as such rather
than changed here:

- **`test/integration/process-lifecycle.test.js:169`** sleeps `REAP_MS * 3`
  (900ms) against that same 1000ms sweep floor, so the window can contain zero
  real sweeps and the negative can pass vacuously. It proves less than it
  appears to.
- **`test/integration/reaper-disabled.test.js:40`** compares against a notional
  interval: with the reaper disabled no sweep is armed at all, so the constant
  is measured against nothing.

### Timing-dependent but sound

These are load-sensitive in principle and correct in construction, because the
timing is a seam rather than a sleep. Listed so the inventory is complete.

- **Injected budgets.** `test/unit/codex-appserver.test.js` passes
  `requestTimeoutMs`, `overloadRetry`, `restartBackoff` and `shutdownGraceMs`
  in as options, so backoff and timeout paths run in milliseconds. Its
  `nextEvent` default of 15000 is deliberately generous and its comment records
  the observed flake it answers ("`done` after interrupt landing just beyond
  5s"). `test/integration/codex-cancel-followup.test.js` injects `FAILSAFE_MS`
  and `RETRY_MS` the same way.
- **Mocked clocks.** `test/unit/scheduler.test.js` pins `Date` for the whole
  file. `test/unit/scheduler-slots-dst.test.js` proves DST behaviour with zero
  elapsed time. `test/unit/root-remainder-edges.test.js` advances a 10s
  production failsafe virtually. `test/unit/routines-next-run.test.js` gets the
  same determinism by swapping `global.setInterval` by hand.
- **Injected clocks.** `test/unit/fixture-hygiene.test.js` proves stale-fixture
  sweeping by passing `now` forward, never by waiting.
- **Bounded polls.** `test/unit/signals.test.js` and `signals-lib.test.js`
  (2000/25), `test/unit/red-first-orphans.test.js`'s `until` (15000/50),
  `test/unit/precommit-gate-orphans.test.js`'s `until` (20000/25),
  `test/unit/codex-appserver.test.js`'s `waitForInvocation` (2000/10),
  `test/unit/page-ready.test.js`'s page waits (2000/10, against a page that
  changes at 120 to 150ms; its one lower bound, `>= 140`, can be missed only
  by a wait that returned before the page changed; its frozen-page waits run
  at 80ms inside a 1000ms ceiling that only a hang reaches; and its two upper
  bounds, under 800ms for a 500ms wait, sit between the wait's limit and the
  900ms or more that asks given the whole timeout would take). All the right
  shape.
- **Long-lived children as negative devices.** `setInterval(() => {}, 1e9)` and
  `sleep ${LONG}` in `test/helpers/stub-claude/claude`,
  `test/unit/pid-file.test.js`, `test/unit/red-first-orphans.test.js` and
  `test/unit/precommit-gate-orphans.test.js` exist so that a process cannot end
  on its own, which is what makes "still running" attributable to a leak.
  `LONG` is deliberately non-round so a `ps` match cannot collide with an
  unrelated sleep.
- **A test that must outlast a grace period.** In
  `test/unit/precommit-gate-orphans.test.js`, "a step that ignores SIGTERM is
  ended anyway" takes about six seconds, and that is the assertion rather than
  a delay in front of it: the step traps SIGTERM, so the only thing that can
  end it is the escalation to SIGKILL after `STEP_END_GRACE_MS`. Shortening it
  removes the only proof of the escalation. The other tests in that file are
  around a second each where `ps` can be spawned; where it cannot, the signal
  cases also pay the full grace, because "has the group gone" has no answer
  without a process table. That is a slow test on a locked-down machine, not a
  flaky one.
- **Ordering assertions.** `test/integration/search-warmup.test.js`'s
  `answered < ready` is an ordering claim, not a speed claim, and holds
  regardless of machine speed once the wait itself is bounded properly.

### Exact counts that could race

Every one of these reads a count at an instant the test chose. Most are
preceded by a barrier that makes them sound; the ones without a barrier are
the exposure. None has been changed in this pass.

The best-constructed instance in the suite is
`test/integration/scheduler-single-flight.test.js:211`, which waits for a
*control* routine's spawn from the same tick to land in the child-written log
before reading the count. That guarantees the log is current. Copy that shape.

Counts with no barrier, ranked by exposure:

| Location | Count | Exposure |
|---|---|---|
| `test/integration/delegation.test.js:775` | `invs.length === 1` | The known flake. See below. |
| `test/integration/delegation.test.js:567,569` | `1`, `0` | Rests on a follow-up landing inside an unenforced 500ms production auto-return window. |
| `test/integration/codex-status-cache.test.js:68,75` | `3` | Valid only if the file runs inside an uninjected 60s production cache window. |
| `test/integration/codex-spawn-error.test.js:88` | `1` | Valid only if both spawn attempts fall inside an uninjected 30s dedupe window. |
| `test/integration/conversation-enrichment.test.js:172` | `0` file reads | A global `fs` monkey-patch armed for a window: the same shape as the file-tree-cache defect, and it does not exclude dotfolders either. Has not been observed to fail. |
| `test/integration/process-lifecycle.test.js:109` | `CONVOS` live entries | Races the reaper it is about to test. |
| `test/integration/codex-delegate-edges.test.js:89,111,130` | `1`, `0`, `1` | Read with no settling window; a second error in flight would be missed. |
| `test/integration/chat-basic.test.js:59,138` | `1` | Child-written log, so the count lags the server. |
| `test/e2e/file-tree-state.spec.js:66` | `toBeGreaterThan(before)` | A non-retrying count comparison, protected only by a 600ms sleep. |

### Wall-clock budgets

Seven places in the suite gate on elapsed real time. All seven are
**accept**, with the caveats stated.

- **`test/integration/workspace-rollback-poll.test.js:185`**:
  `Date.now() - wroteAt <= PUSH_WINDOW_MS` (480ms). The most exposed assertion
  in the directory: four poll intervals plus a tree walk plus a WebSocket
  round-trip, with a hard real-time ceiling. It is the only thing proving the
  server honours the configured 120ms interval rather than its 2s production
  default, so the ceiling is the point and cannot simply be raised. If this
  starts failing, it needs a different proof, not a bigger number.
- **`test/unit/search-perf.test.js:75,89`**: `avgMs < 100` and `ms < 50`.
  Budgets against observed times of 1 to 5ms, so 20x to 100x headroom. Note
  that line 89's budget is strictly weaker than the `sessionsRead === 0`
  assertion two lines above it, which proves the same property exactly. The
  build measurement at line 51 is logged and never asserted, so it will never
  catch a regression.
- **`test/unit/keychain-commands.test.js`**, "a long chain of xargs and sudo is
  read quickly, and still asks": `Date.now() - started < 1000`. A budget
  against observed times of 2 to 8ms, so over 100x headroom. It stands for a
  cost rather than a behaviour: reading past each elevation once re-read the
  rest of the line, which took 172ms at 500 elevations deep and overflowed the
  stack at 2000. The overflow is also caught by the verdict asserted beside
  the budget; the slow half is caught only by the budget.
- **`test/unit/connector-fields.test.js`**, "ten long values with no address
  are looked through in well under 200ms": `Date.now() - started < 200`. A
  budget against an observed time under 1ms, so over 200x headroom. It stands
  for a cost rather than a behaviour: a connector card looks through every
  field it does not read for an email address, on the window's main thread,
  and the pattern it used restarted an unbounded run at every position of a
  value with no "@", which took 0.9s for one 20,000-character value and
  10.6s for ten. A mutation row puts that pattern back and turns this red.
  If it fails, check the address pattern for a run before the "@" before
  raising the number.
- **`test/unit/markers.test.js`**, "a save that is one long run of backticks is
  read in well under two seconds", and the same for tildes:
  `Date.now() - started < 2000`. A budget against observed times under 5ms, so
  over 400x headroom. It stands for a cost rather than a behaviour: the scan
  runs in the window as a reply arrives, and the pattern that read a wrapper's
  opening line went over the run again from every length when no line break
  followed, which took 18s for 200,000 characters. If it fails, check that
  pattern for a run with more to match after it before raising the number.
- **`test/integration/http-api.test.js:351`**:
  `Date.now() - t0 >= PERM_TIMEOUT - 50`. A lower bound proving the server did
  not short-circuit its own timeout. Correct shape; the `- 50` is a bare
  tolerance for timer coarseness.
- **`test/unit/shell-code-timing.test.js`**: the permission hook's shell
  check must grow linearly with the command. Making a chain of commands after
  a `cd` eight times longer (250 to 2,000) and a here-document fed to a shell
  eight times longer (500 to 4,000 lines) may take at most 24 times as long,
  with 50ms of slack for timer coarseness. Each size is run once to warm it
  up and then timed five times, the two sizes taking turns, and the best of
  each is kept, so a busy stretch slows both sizes alike rather than only the
  one being timed. The larger size must also finish under 5s, checked after
  its first run so that a check gone quadratic fails in seconds. Measured on
  a laptop at about 150ms and 185ms for the larger sizes, against 24s and 32s
  on the same laptop, busy with other work, when the check re-read the
  command for every word. The ratio is the claim: linear growth comes out
  near 8 (nearer 6 on a laptop, where a fixed cost in each check weighs on
  the smaller size) and quadratic growth near 64, so the bound of 24, three
  times linear and below half of quadratic (32), is clear of both. The
  mutation row that re-reads the command for every word stops at the ceiling
  before the ratio is reached, so the bound is held on its own: the decision
  is `withinBound`, and the file's second group of tests checks it with no
  clock. Linear growth, and the worst ratios CI measured with nothing wrong
  scaled to the eightfold step, pass; quadratic growth, and a mildly
  quadratic cost far under the ceiling, fail; and `linear`, given a modeled
  clock, is shown to ask it. A mutation row that loosens the bound to 1000
  turns those tests red. With the ceiling taken out by hand, the row that
  re-reads the command for every word measured 65 and 50 against the bound.
  The step was a doubling first, against a bound of 3, and a shared CI runner
  measured linear growth at 3.7 there. It was then fourfold, against a bound
  of 8, with every run of the larger size timed before the smaller one, and
  CI Node 22 measured linear growth at 8.7 and 10.9 (962ms against 110ms,
  667ms against 61ms). Each of those failed the test with nothing wrong.
  Measured on 2026-11-10: the file takes 3.4s alone, and 20 runs in a row
  alongside `npm test` all passed, at 10.5s to 25.9s each. If this fails,
  first check whether both sizes slowed alike, which is load rather than
  growth.

### Isolate

**The Playwright browser suite** (`test/e2e/`) is the one part of this
repository that should not run concurrently with anything else on the machine.
It drives a real browser against a real server, and its waits are calibrated
against animation durations and save round-trips: `viewers.spec.js` alone
carries seven bare 300ms settles standing in for a `save_file` landing on
disk, with no acknowledgement to wait for. The 2026-08-14 failure was traced
to contention rather than to any assertion in it.

It is already separated by command (`npx playwright test`, not `npm test`), so
the isolation to preserve is operational: do not run it beside another card's
suite on the same machine. The `.tool.js` files in that directory are skipped
unless `RUN_TOOLS` is set and are instruments rather than tests, which is why
their three different constants for the same 0.2s transition (450, 500, 600)
are recorded here but not reconciled.

### Known, not fixed

**`test/integration/delegation.test.js:775`**, "agent CRUD while an
orchestrator is live flags it". Asserts a spawn count of one; observed two,
twice, during gate runs taken while a disk cleanup was running. The prior
investigation in `docs/evidence/scheduler-lifecycle-evidence.md` established
structurally that the scheduler cannot contribute an invocation in that file
(`standardTeam()` declares no routines) and empirically that ten full runs on a
quiet machine are green. The second invocation's origin is therefore still
open. Candidates worth checking first: a stub write from the previous spawn
landing after `clearInvocations()`, and the agents poller re-flagging the
conversation between the save and the follow-up. Not fixed here because
guessing at it would produce a change that cannot be shown to help.

**`test/integration/process-lifecycle.test.js:109`**, the precondition *every
completed conversation leaves a live process*. Recorded in
`docs/evidence/navigation-inventory-evidence.md` as failing once in its own setup
rather than in an assertion, and passing on re-run. It failed again during a
full-suite run on this branch, which finally gives it a captured message and a
mechanism.

The mechanism is the test racing the reaper it is about to test. The file sets
`RUNDOCK_IDLE_REAP_MS` to 300ms, then completes four turns in sequence and
asserts all four processes are still live. A conversation becomes reapable
300ms after it goes idle and the sweep runs about every second, so the moment
the four turns take longer than that between them, the earliest conversation is
already eligible and a sweep can take it before the count is read. On an idle
machine the four turns finish well inside the window; under contention they do
not.

Not fixed here because the honest fix needs a seam that does not exist.
`reapIdleAgents(now)` in `server.js` already accepts an injected clock, which
is exactly what a deterministic version of this test would drive: set an idle
window nothing can cross during setup, assert the four are live, then call the
sweep directly with time advanced. It is not on `module.exports._internal`, so
exposing it is a production change and a design decision rather than a test
repair, and it belongs to whoever picks this up rather than being smuggled in
here. Widening the precondition instead would delete the property it states.

## Adding a wait

Before you write one, check whether you need it at all. In order of
preference:

1. **Assert on a structural fact instead.**
   `test/unit/codex-runtime.test.js` pins a timing pathology (a probe hanging
   on an open stdin) by asserting the `stdio` argument shape. No clock.
2. **Mock or inject the clock.** `t.mock.timers`, or pass the duration in as
   an option.
3. **Wait for the condition.** `h.waitUntil`, `client.waitFor`,
   `h.waitForPidExit`, or Playwright's `expect.poll` and auto-retrying
   assertions.
4. **Sleep, only for a negative**, with a comment naming the interval it
   outlives and why that multiple.

If you add a wait that falls outside those four, add it to this document with
its classification in the same commit.
