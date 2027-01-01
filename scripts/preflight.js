#!/usr/bin/env node
'use strict';

/**
 * The cheap half of the gate, run first, reported all at once.
 *
 * WHY THIS EXISTS, measured rather than supposed. One release cost about a
 * dozen gate runs and most of a day. The gate found no product defect in any of
 * them. The three failures it did report were its own bookkeeping: a
 * source-walking test that was not registered, an innerHTML assignment that was
 * not classified, and two counts beside it. Every one of those is decidable in
 * under a second. Every one of them cost a full run, because they live inside
 * the test suite, the suite runs under coverage instrumentation, and the
 * mutation harnesses run after that.
 *
 * TWO PROPERTIES, AND THE SECOND IS THE ONE PEOPLE FORGET.
 *
 * First: these run before anything expensive, so a tree that will fail for a
 * bookkeeping reason never reaches the suite or the harnesses.
 *
 * Second: they all run even when one fails, and every failure is reported
 * together. Stopping at the first would trade one slow discovery for several
 * fast ones, which is the same day back in smaller pieces. On the release this
 * was written for, the three failures arrived one per run, three runs apart.
 *
 * This adds no check and weakens none. Everything here also runs later in the
 * full suite, on the same tree, exactly as before.
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/**
 * Suites that bind a registry, a pinned count, or a document to the code.
 *
 * The rule for belonging here: it fails on a tree with no product defect,
 * because something was added and not written down. That is precisely the class
 * a person can fix in seconds once told, and precisely the class that is most
 * expensive to be told about slowly.
 *
 * A suite that tests BEHAVIOUR does not belong here, however fast it is. This
 * list is not "the quick tests", it is "the bookkeeping", and keeping that
 * distinction is what stops it growing into a second full suite.
 */
const REGISTRY_SUITES = [
  // Every source-walking extraction is registered with a fail-loud property.
  'test/unit/sdlc-gate-hardening.test.js',
  // No test may POST a permission card to a live Rundock: the hook defaults to
  // port 3000, so an unpinned test storms whoever is running the app.
  'test/unit/no-live-server-in-tests.test.js',
  // Only the scheduler starts an agent with no conversation, which is what
  // tells a routine's refused card apart from a conversation's.
  'test/unit/unattended-spawn-paths.test.js',
  // Every write to a child's stdin goes to a child whose stdin was given its
  // error handler where it started, so a write to one that has stopped is
  // logged and never ends the server.
  'test/unit/child-stdin-inventory.test.js',
  // Every mutation harness starts a row's suite through the bounded runner and
  // reports a row whose suite did not finish as its own outcome, so a harness
  // added with a runner of its own fails here.
  'test/unit/mutation-harness-runner.test.js',
  // No test keeps a child it starts out of coverage by deleting the key,
  // which Node puts back: each sets it to an empty value.
  'test/unit/child-coverage-switch.test.js',
  // Every innerHTML assignment is classified, and the totals beside it.
  'test/unit/innerhtml-inventory.test.js',
  // Documents that state the code's own numbers, names and lists.
  'test/unit/doc-claims.test.js',
  'test/unit/design-doc.test.js',
  'test/unit/doc-links.test.js',
  // Every path that resumes an agent carries the catch-up it owes that agent.
  'test/unit/room-context-delta.test.js',
  // The handoff markers the server recognises and the contract that names
  // them: a marker in one and not the other is silently ignored at runtime.
  'test/unit/handback-intent.test.js',
  // Every place that creates the thinking indicator clears the previous one.
  'test/unit/single-thinking-indicator.test.js',
  // The advisory label reaches the card and no decision line.
  'test/unit/advisory-outside-paths.test.js',
  // The client's global namespace and its stylesheet manifest.
  'test/unit/client-namespace.test.js',
  'test/unit/client-styles.test.js',
  // The danger token's split: which declarations may take the fill and which
  // must take the text token, and the contrast ratios recomputed from the
  // declared values rather than quoted from a report. It boots no document
  // and writes nothing: it reads the stylesheets and does arithmetic, which
  // is the membership rule for this phase exactly.
  'test/unit/danger-token.test.js',
  'test/unit/attention-token.test.js',
  'test/unit/danger-text-card-contrast.test.js',
  // The same arithmetic over the handover divider and the stopped-delegate line.
  'test/unit/delegation-divider-contrast.test.js',
  // The same arithmetic over the colours links in a note are drawn in.
  'test/unit/editor-link-contrast.test.js',
  // The same arithmetic over the routine screens' text, badges and focus
  // ring, in both themes.
  'test/unit/routine-screens-contrast.test.js',
  // Manifest equality over discovered call sites and doors. Each of these fails
  // when something is ADDED and not written down, which is the membership rule,
  // and each was previously reported only after the suite had run under coverage.
  // Chosen by the rule rather than by which ones happened to bite: the three that
  // cost a release a run each are no more deserving than the ones that have not
  // bitten yet.
  'test/unit/navigation-doors.test.js',
  'test/unit/routine-editor-doors.test.js',
  'test/unit/run-detail-doors.test.js',
  'test/unit/routines-view-doors.test.js',
  'test/unit/scheduler-lifecycle-doors.test.js',
  'test/unit/app-retentions.test.js',
  'test/unit/token-references.test.js',
  // Registry-to-document equality, both directions.
  'test/unit/workspace-boundary.test.js',
  'test/unit/extension-host.test.js',
  'test/unit/packaging.test.js',
  'test/unit/config.test.js',
  'test/unit/map-foothold.test.js',
  // Pinned counts and set-equality bindings the repository's own extraction
  // registry classifies as such. Named here rather than left out because a
  // broken pinned count in any of them is decidable in the same second as the
  // ones above, and waiting for the suite to report it costs the same full run.
  'test/unit/regression.test.js',
  'test/unit/workspace-modes.test.js',
  'test/unit/routines-truth.test.js',
  'test/unit/session-transcript-capture.test.js',
  'test/unit/renderer-registry.test.js',
  'test/unit/scaffold-integrity.test.js',
  'test/unit/style-drift.test.js',
  'test/unit/markdown-render.test.js',
  // Pure, and it decides what the expensive step is allowed to skip.
  'test/unit/mutation-scope.test.js',
  // The hostile fixtures name no real destination and read no real workspace.
  'test/unit/confinement-fixtures.test.js',
  // Reads the CI workflow's job names; GitHub is a fake, so nothing leaves the machine.
  'test/unit/release-ci.test.js',
  // Reads the prove workflow beside ci.yml and package.json, so a change to the
  // test job's Node versions or to npm test's preloads that it does not follow
  // is named here; nothing runs and nothing leaves the machine.
  'test/unit/prove-workflow-static.test.js',
  // Runs the prove workflow's test-user steps on fake system calls made inside
  // the test, so a step reshaped past what the fakes allow is named here;
  // nothing is started and nothing leaves the machine.
  'test/unit/prove-steps.test.js',
  // Reads the retry workflow and recorded run fixtures; nothing leaves the machine.
  'test/unit/ci-verdict.test.js',
  // A browser-spec retry that docs/FLAKES.md does not name, or a register row
  // whose test or retry has gone.
  'test/unit/flake-register.test.js',
  // A reader that joins Claude Code's folder onto home instead of asking where
  // it is; runs against a made-up home in a fraction of a second.
  'test/unit/claude-home.test.js',
  // The changelog limits CONTRIBUTING.md gives, held to the ones the release
  // notes check uses; GitHub is a fake, so nothing leaves the machine.
  'test/unit/check-release-notes.test.js',
];

/**
 * Registry suites deliberately NOT in the cheap phase, each with its reason.
 *
 * THE LIST ABOVE IS CHECKED AGAINST THE REPOSITORY'S OWN INVENTORY, so a suite
 * that inventory classifies as a pinned count or a set-equality binding must be
 * in one list or the other. Being absent from both fails, on the day it is
 * added, which is the same rule this phase exists to enforce on everything else.
 * A phase that decides its own membership by hand is the unregistered-check
 * pathology wearing the uniform of the fix for it.
 */
const NOT_CHEAP = {
  // Add an entry here only with a reason a reader can check.
  //
  // Every one of these is inventoried as carrying a pinned count, and every one
  // of them is primarily a BEHAVIOUR suite that happens to pin something. The
  // membership rule for the cheap phase is narrow on purpose: it fails on a tree
  // with no product defect, because something was added and not written down.
  // A suite that boots a document, writes files, or drives a flow does not meet
  // that rule however fast it happens to be, and admitting them would grow this
  // phase into a second full suite, which is the thing the phase must not become.
  'test/unit/approve-once.test.js': 'behaviour: drives the permission grant flow, not a bookkeeping check',
  'test/unit/approval-store.test.js': 'behaviour: builds workspaces on disk, decides and moves their approval records, and draws the held-routines strip in a document. It evaluates the routines view to draw it, which is why the inventory names it, but the evaluation serves a rendered check',
  'test/unit/failing-routines.test.js': 'behavior: writes run records to disk, boots the shipped page and drives the notice and the row through its socket. It reads the notice\'s stylesheet to measure its colors, which is why the inventory names it, but most of the file drives those two',
  'test/unit/launcher-code.test.js': 'behaviour: starts the server as a child process with a launcher code and reads what it prints and answers. It cuts the generated launcher out of the Windows installer, which is why the inventory names it, but the cut serves text checks on that launcher rather than a bookkeeping one',
  'test/unit/collision-decisions.test.js': 'behaviour: drives the import review flow through correlated protocol messages and presses the decisions. It walks the review card\'s stylesheet section to hold the danger tone to one surface, which is why the inventory names it, but the walk serves a driven check rather than a bookkeeping one',
  'test/unit/extension-install.test.js': 'behaviour: builds repositories on disk and installs from them, writing files and reading the result back',
  'test/unit/host-wiring.test.js': 'behaviour: boots documents, mounts extension frames and dispatches real message events through the seam',
  'test/unit/page-ready.test.js': 'behaviour: drives the smoke journeys\' page helpers against a page that is slow in the ways a loaded machine is. It reads the persona journey\'s orchestrator file out of its source, which is why the inventory names it, but the read serves one check on that journey rather than a bookkeeping one',
  'test/unit/packages-manage.test.js': 'behaviour: boots a document, renders the Packages section through the shipped settings view and presses its controls. It counts the settings nav entries it cuts out of index.html, which is why the inventory names it, but the count serves a rendered check',
  'test/unit/permissions.test.js': 'behaviour: grades real command text against the risk rules',
  'test/unit/claude-version-floor.test.js': 'behavior: starts stub Claude Code binaries through spawnClaude, one of them a probe that stalls for its whole timeout. It reads the flags the spawn paths pass to hold each to a row in the flag table, which is why the inventory names it, but most of the file drives spawns',
  'test/unit/scheduler-state-writes.test.js': 'behavior: builds workspaces on disk and drives the real state writers, with their filesystem calls recorded or made to fail. It reads the write calls out of lib/ to hold the state files to the whole-file helper, which is why the inventory names it, but most of the file drives writes',
  'test/unit/hook-never-crashes.test.js': 'behavior: runs the real permission hook as its own process, over and over, with failures forced into it. It reads the test-only names out of the hook source to show the hook has no switch of its own for those failures, which is why the inventory names it',
  'test/unit/permissions-view.test.js': 'behaviour: boots a document and renders the settings pane, then presses what it drew. It walks the stylesheets to prove no class is left unstyled, which is why the inventory names it, but the walk is in service of a rendered check rather than a bookkeeping one',
  'test/unit/working-folders-view.test.js': 'behaviour: boots a document and presses controls',
  'test/unit/pins-view.test.js': 'behaviour: boots a document and drives the shipped pins view, pressing the header control and the row affordance and asserting what was sent. It counts the panes it cuts out of index.html, which is why the inventory names it, but the count is in service of a rendered check rather than a bookkeeping one',
  'test/unit/map-view.test.js': 'behaviour: boots a document, stands a recording canvas context in place of the one jsdom lacks, and drives the map through it. It counts the script tags and rail entries it cuts out of index.html, which is why the inventory names it, but the count serves a rendered check',
  'test/unit/live-handoff-render.test.js': 'behaviour: boots a document and drives the delegation render path',
  'test/unit/replay-no-dividers.test.js': 'behaviour: boots a document and replays a conversation through the real renderer',
  'test/unit/engine-live-delivery.test.js': 'behaviour: drives a real stdout stream through the engine',
  'test/unit/delegation-target-match.test.js': 'behaviour: builds a workspace and resolves a roster through the real matcher',
  'test/unit/standing-allows-client.test.js': 'behaviour: boots a document and drives the permission decision path',
  'test/unit/approvals-asked-by-card.test.js': 'behavior: boots a document, draws permission cards and clicks them on a mocked clock. It walks the stylesheets for the rule a waiting button is drawn with, which is why the inventory names it, but the walk serves a rendered check',
  'test/unit/package-import-apply.test.js': 'behaviour: writes agent files and reads them back',
  'test/unit/profile-boxes.test.js': 'behaviour: boots a document and renders panels',
  'test/unit/routine-schedule-edit.test.js': 'behaviour: edits a routine and asserts what was written',
  'test/unit/routine-timezone.test.js': 'behaviour: resolves schedules against a constructed clock',
  'test/unit/routine-write.test.js': 'behaviour: writes routine files and reads them back',
  'test/unit/routines-end-to-end.test.js': 'behaviour: drives a routine from creation to run',
  'test/unit/routines-view.test.js': 'behaviour: boots a document and presses the routine rows',
  'test/unit/routines-here-view.test.js': 'behavior: boots a document and presses the switch that turns routines off on this computer',
  'test/unit/run-detail-model.test.js': 'behaviour: reduces run events into the shape a screen renders',
  'test/unit/team-sidebar.test.js': 'behaviour: boots a document and renders the roster',
  'test/unit/schedule-zone.test.js': 'behavior: builds workspaces, ticks the scheduler, and boots a document that renders the roster and the routine editor',
  'test/unit/style-resolve-diff.test.js': 'deliberately not wired into the gate at all, so the cheap phase '
    + 'is not where it starts running',
  'test/unit/guide-name.test.js': 'behaviour: resolves the workspace guide by type against real agent files',
  'test/unit/precommit-gate.test.js': 'behaviour: runs the real gate against throwaway repositories. It reads the CI job names to check the owners its record names, which is why the inventory names it, but the read serves that one check',
  // THE PHASE CANNOT CHECK ITSELF FROM INSIDE ITSELF. This suite reads the
  // inventory to prove the list below is complete; running it inside the very
  // phase it audits would mean a failure there reported by the thing it is
  // auditing. It runs in the suite, where an independent step reports it.
  'test/unit/preflight.test.js': 'audits this phase, so it is reported by the suite rather than by the phase it checks',
  'test/unit/routine-editor-view.test.js': 'behaviour: boots a document and drives the routine editor',
  'test/unit/routines-panel.test.js': 'behaviour: boots a document and renders the routines panel',
  'test/unit/run-detail-view.test.js': 'behaviour: boots a document and renders a run',
  'test/unit/skills-empty.test.js': 'behaviour: boots a document and renders the empty skills state',
  'test/unit/artifact-review-attach.test.js': 'behavior: runs the files view\'s review attach against a stand-in frame and a stubbed fetch, in each order the frame\'s document and the comments can arrive. It cuts that function out of files.js, which is why the inventory names it, but the cut serves a driven check rather than a bookkeeping one',
  'test/unit/open-card-switch.test.js': 'behavior: boots a document and drives permission cards through conversation switches, presses them and asserts what was sent. It cuts the stop and request-end handling out of app.js and discardIfEmpty out of conversations.js, which is why the inventory names it, but each cut serves a driven check rather than a bookkeeping one',
  'test/unit/sign-in-reason-wiring.test.js': 'behavior: runs the desktop\'s sign-in check and the wizard\'s runtime answer together with the real reason module, and asserts a failed check\'s reason reaches the answer. It cuts those pieces out of electron/main.js and counts the reason holder, which is why the inventory names it, but the cuts serve a driven check rather than a bookkeeping one',
  'test/unit/setup-check-wiring.test.js': 'behavior: runs the desktop\'s setup check and the wizard\'s runtime answer with the real module and stand-in children, and drives the launch gate against a check that answers a turn later. It cuts those pieces out of electron/main.js, which is why the inventory names it, but the cuts serve a driven check rather than a bookkeeping one',
  'test/unit/claude-console.test.js': 'behavior: opens each Claude Code console through a fake spawn, writes the macOS scripts into made-up homes, and drives the setup screen\'s Sign in to Claude from a click in a booted document through the desktop to the opener. It cuts that path\'s pieces out of electron/main.js and electron/preload.js, which is why the inventory names it, but the cuts serve a driven check rather than a bookkeeping one',
  'test/unit/delegate-stopped-view.test.js': 'behavior: boots a document and draws the line saying a delegate stopped through the real view functions, live, on reopening and from the history. It cuts the routing helper out of app.js, which is why the inventory names it, but the cut serves a rendered check rather than a bookkeeping one',
  'test/unit/stub-claude-sandbox-override-matches-cli.test.js': 'behavior: runs the stub Claude Code as a child process for each case a real Claude Code was recorded on, and compares what the stub streams and asks with the record. It cuts the conversation spawn\'s words out of server.js, which is why the inventory names it, but the cut serves one check on the record rather than a bookkeeping one',
};

/**
 * Suites the repository's inventory classifies as a pinned count or an import
 * binding that neither list above holds.
 *
 * THE MEMBERSHIP RULE, APPLIED BY THE PHASE AS WELL AS BY ITS AUDIT.
 * preflight.test.js applies it in the suite, and the suite is the step a
 * cancelled CI run never reaches, so a new suite missing from both lists was
 * found only by diagnosis. Reading one file and matching its rows costs a
 * millisecond. A row proven by mutation is a harness's, not this phase's.
 */
const INVENTORY = 'test/unit/sdlc-gate-hardening.test.js';
const INVENTORY_ROW = /\{\s*file:\s*'(test\/unit\/[^']+)'[^}]*?failLoudBy:\s*'(count|imports|mutation)'/g;
function unregisteredSuites({
  inventory = fs.readFileSync(path.join(ROOT, INVENTORY), 'utf8'),
  registry = REGISTRY_SUITES, notCheap = NOT_CHEAP,
} = {}) {
  const held = new Set(registry);
  const missing = [];
  for (const [, file, kind] of inventory.matchAll(INVENTORY_ROW)) {
    if (kind === 'mutation' || held.has(file) || Object.prototype.hasOwnProperty.call(notCheap, file)) continue;
    if (!missing.includes(file)) missing.push(file);
  }
  return missing;
}

function membership() {
  let missing;
  try { missing = unregisteredSuites(); } catch (e) {
    return { label: 'membership', ok: false, ms: 0, output: `${INVENTORY} could not be read (${e.message}).` };
  }
  return {
    label: 'membership',
    ok: !missing.length,
    ms: 0,
    output: missing.map((file) => `${file} is inventoried in ${INVENTORY} but not registered: `
      + 'add it to REGISTRY_SUITES in scripts/preflight.js, or to NOT_CHEAP there with a reason.').join('\n'),
  };
}

// Checks that are already their own commands, and already fast.
const CHECKS = [
  { name: 'check:refs', args: ['run', 'check:refs'] },
  { name: 'lint:styles', args: ['run', 'lint:styles'] },
  // A BROKEN TYPE IS A CHEAP FAILURE TOO, and leaving it as a later step meant
  // a tree with a registry problem and a type error reported one on this run
  // and the other on the next: the one-per-run pattern this phase exists to
  // end, reproduced inside the fix for it. It costs a third of a second.
  { name: 'typecheck', args: ['run', 'typecheck'] },
];

/**
 * Captures of another program's behaviour, and the version each was taken from.
 *
 * WHY THIS IS A CHEAP CHECK. Each of these records what a real CLI actually did,
 * and is only evidence while the installed CLI still matches. When it moves, the
 * capture must be re-taken, and that is decidable by reading one field and
 * running `--version`: milliseconds.
 *
 * It was not cheap in practice. The release gate checks them one at a time,
 * deep in a run, so a CLI upgrade blocked a release, cost a full cycle, and then
 * blocked it again on the SECOND stale capture for the same reason. Twice in two
 * days, same cause, discovered serially. Reported together here, before anything
 * expensive starts.
 *
 * NOW A WARNING. The runtime kept shipping most days and every re-capture came
 * back unchanged, so a mismatch is reported here and never fails the phase.
 * Whether the runtime's behaviour moved is a scheduled question, not a commit's.
 */
const PINNED_RUNTIMES = [
  { name: 'stream grammar', capture: 'scripts/stream-truth/captured-grammar.json', recapture: 'npm run stream:truth -- --capture' },
  { name: 'transcript', capture: 'scripts/transcript-truth/captured-transcript.json', recapture: 'npm run transcript:truth -- --capture' },
  { name: 'shell call', capture: 'scripts/transcript-truth/captured-shell-call.json', recapture: 'npm run transcript:truth -- --capture' },
];

function installedRuntimeVersion() {
  const r = spawnSync('claude', ['--version'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) return null;
  const m = String(r.stdout || '').match(/\d+\.\d+\.\d+/);
  return m ? m[0] : null;
}

/**
 * Every capture whose runtime has moved, named together with how to re-take it.
 *
 * A version that cannot be read is NOT a failure: the CLI may not be installed
 * on this machine, and refusing there would make the repository unusable to
 * anyone without it. The release gate still checks properly.
 */
function staleCaptures() {
  const installed = installedRuntimeVersion();
  if (!installed) return { skipped: 'the runtime is not installed here, so its captures cannot be checked' };
  const stale = [];
  for (const pin of PINNED_RUNTIMES) {
    let recorded = null;
    try { recorded = JSON.parse(fs.readFileSync(path.join(ROOT, pin.capture), 'utf8')).runtimeVersion; } catch { continue; }
    if (recorded && recorded !== installed) stale.push({ ...pin, recorded, installed });
  }
  return { stale };
}

/**
 * A child that is itself a test run must not inherit ours.
 *
 * With NODE_TEST_CONTEXT set, a nested `node --test` reports to the parent
 * runner instead of exiting on its own result. So this phase, run from inside a
 * test (which its own test does, and which continuous integration does when the
 * suite runs under coverage), had its registry results attributed to the OUTER
 * report: a suite appeared as both passed and failed in the same run, and the
 * phase's own exit code stopped meaning anything. Measured on a red build of the
 * trunk, having been fixed in the test and not in the tool.
 */
function cleanEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  return env;
}

function run(label, command, args) {
  const started = Date.now();
  const r = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', env: cleanEnv() });
  const ms = Date.now() - started;
  const ok = r.status === 0;
  process.stdout.write(`[preflight] ${label}... ${ok ? 'ok' : 'FAILED'} (${(ms / 1000).toFixed(1)}s)\n`);
  return { label, ok, ms, output: `${r.stdout || ''}${r.stderr || ''}` };
}

function main() {
  const results = [];
  for (const c of CHECKS) results.push(run(c.name, 'npm', c.args));
  // One process for all the registry suites: they are small, and the node test
  // runner reports each file's failures without stopping at the first.
  // ONE AT A TIME, BECAUSE THIS RUNS INSIDE A TEST RUN TOO.
  //
  // preflight.test.js spawns this whole script to prove the phase really
  // executes the suites it names, and it does so while the outer suite is
  // running those same suites. Both copies then read the same source tree and
  // temp roots at once, and the registry suites are the ones that walk files.
  // Measured: three separate gate runs failed here on a change that touched
  // only CHANGELOG.md, and every one of those suites passed alone immediately
  // afterwards.
  //
  // Serialising the nested run removes the contention rather than waiting it
  // out. The suites are small: the step costs a few seconds more and stops
  // failing for reasons that have nothing to do with the change under test.
  results.push(run('registries', process.execPath,
    ['--test', '--test-concurrency=1', '--test-reporter=spec', ...REGISTRY_SUITES]));
  const member = membership();
  process.stdout.write(`[preflight] membership... ${member.ok ? 'ok' : 'FAILED'} (0.0s)\n`);
  results.push(member);

  // The captures, checked together and reported with the rest.
  const captures = staleCaptures();
  if (captures.skipped) {
    process.stdout.write(`[preflight] runtime captures... skipped (${captures.skipped})\n`);
  } else if (captures.stale.length) {
    // A WARNING, NOT A FAILURE: a newer runtime is not a changed one. See
    // scripts/stream-truth/run.mjs. The harnesses still hold the stub and the
    // reader to the committed captures, which is what a commit can break.
    process.stdout.write('[preflight] runtime captures... warning (0.0s)\n'
      + captures.stale.map(c => `  ${c.name}: captured from ${c.recorded}, installed is ${c.installed}; `
        + `to see whether it moved: ${c.recapture}`).join('\n') + '\n');
  } else {
    process.stdout.write('[preflight] runtime captures... ok (0.0s)\n');
  }

  const failed = results.filter(r => !r.ok);
  const total = results.reduce((sum, r) => sum + r.ms, 0);
  if (!failed.length) {
    process.stdout.write(`[preflight] PASS in ${(total / 1000).toFixed(1)}s. `
      + 'The expensive steps are worth starting.\n');
    return 0;
  }

  // NAMED TOGETHER, WITH THEIR OUTPUT. The point of running them all is that a
  // person fixes everything in one pass, so everything has to be on the screen
  // at once rather than one thing per run.
  process.stdout.write(`\n[preflight] ${failed.length} of ${results.length} failed, `
    + `in ${(total / 1000).toFixed(1)}s. All of them, so this is one pass rather than several:\n\n`);
  for (const f of failed) {
    process.stdout.write(`──── ${f.label} ────\n${f.output.trim()}\n\n`);
  }
  process.stdout.write('[preflight] Nothing expensive was started. Fix these and run again.\n');
  return 1;
}

module.exports = { REGISTRY_SUITES, CHECKS, NOT_CHEAP, PINNED_RUNTIMES, staleCaptures, unregisteredSuites };

if (require.main === module) process.exit(main());
