'use strict';
// The repository's own instruments, held to the standard they hold the code
// to: a gate that cannot fail honestly is not a gate.
//
// Five claims live here. Documented steps do not destroy uncommitted work,
// and a new destructive step fails this suite before it finds a victim. Every
// source-walking enumeration in the test tree is registered with the property
// that makes it fail loudly when its extraction goes blind, and a new
// extraction cannot ship unregistered. A mutation harness whose suite output
// cannot be parsed refuses with a named row instead of crashing. The
// internal-reference scanner knows the acceptance-label shape and its amnesty
// list can only shrink. And a fresh checkout works without the one dependency
// fetched from outside the npm registry.
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { parseWorkflow, readWorkflow, runCommands } = require('../helpers/workflow-text.js');

const ROOT = path.join(__dirname, '..', '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

// ---------------------------------------------------------------------------
// Documented steps and uncommitted work
// ---------------------------------------------------------------------------

// Commands that throw away working-tree state. A document that names one is
// telling its reader to run it, whatever the surrounding tense, because a
// reproduce narrative is read as a recipe.
//
// THE VOCABULARY COVERS THE CLASS, NOT ONE SPELLING: checkout with a pathspec
// after any ref or a bare dot, reset --hard, clean with any -f combination,
// and restore in every worktree-touching form, while a staged-only restore, a
// branch switch, and a dry-run clean stay non-hits. Each shape is proven in
// both directions by the specimen block in the test below, so narrowing this
// pattern fails by name.
const DESTRUCTIVE = new RegExp([
  /git checkout (?:\S+ )?--(?=\s|$|`)/.source,
  /git checkout HEAD\b/.source,
  /git checkout \.(?=\s|$|`)/.source,
  /git reset --hard/.source,
  /git clean [^\n`]*-[a-zA-Z]*f/.source,
  /git restore (?!--staged\b(?!.*--worktree))/.source,
].join('|'));

// The one decision the scan makes, callable on supplied lines so the
// classification itself is driven on specimens rather than only exercised by
// whatever the live tree happens to contain. Returns the offender sentences
// and the per-file count of allowlisted hits.
function destructiveOffenders(file, lines) {
  const offenders = [];
  let allowed = 0;
  const entry = ALLOWED_DESTRUCTIVE.find(a => a.file === file);
  lines.forEach((line, i) => {
    if (!DESTRUCTIVE.test(line)) return;
    if (!entry) {
      offenders.push(`${file}:${i + 1} documents a destructive command with no allowlist entry: ${line.trim().slice(0, 100)}`);
      return;
    }
    // The caution must live within a few lines of the command it excuses.
    const nearby = lines.slice(Math.max(0, i - 3), i + 7).join('\n');
    if (!entry.mustContainNearby.test(nearby)) {
      offenders.push(`${file}:${i + 1} carries an allowlisted destructive command whose caution is gone`);
      return;
    }
    allowed += 1;
  });
  return { offenders, allowed };
}

// Every documented destructive command the repository is allowed to carry,
// and what must stand beside it. `mustContainNearby` is required within a few
// lines of the hit, so deleting a caution un-allowlists its command: the
// allowlist entry is the caution's presence, not the file's name alone.
const ALLOWED_DESTRUCTIVE = [
  {
    // Safe by construction rather than by caution: the recipe creates a
    // throwaway worktree two lines earlier and the checkout runs inside it,
    // so what a reader following the page erases is a copy the page itself
    // made. The nearby requirement pins the worktree-add step, so moving the
    // checkout out of the throwaway tree un-allowlists it.
    file: 'docs/evidence/navigation-inventory-evidence.md',
    mustContainNearby: /git worktree add \/tmp\/nav-redfirst/,
    reason: 'the checkout runs inside a throwaway worktree the same recipe creates, so no reader working tree is touched',
    expected: 1,
  },
  {
    file: 'docs/evidence/setup-race-flakes-evidence.md',
    mustContainNearby: /erases any uncommitted\s+work|it is erased, not restored/,
    reason: 'the caution the nearby-requirement enforces converts the recipe: it names the erasure and redirects the reader to copy aside and restore from the copy, so what a reader following the page actually runs is the non-destructive route',
    expected: 2,
  },
];

// The scanned set is DERIVED, never listed: every markdown file git tracks,
// wherever it lives, so a destructive step added to a root document, a
// scaffold instruction that ships into user workspaces, or a directory that
// does not exist yet is scanned the day it appears. No exclusions today; an
// exclusion added later must be named here with its reason. A file git names
// that cannot be read is a failure, not a skip: a scan that quietly drops
// documents is the blindness this suite exists to remove.
function trackedMarkdown() {
  const { execFileSync } = require('node:child_process');
  return execFileSync('git', ['ls-files', '*.md'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter(Boolean);
}

describe('documented steps and uncommitted work', () => {
  test('every gate step has a ceiling, and it matches what CI allows the same work', () => {
    // A GATE IS A CONTROL ONLY WHILE IT CAN FINISH. On 2026-08-28 test:coverage
    // ran for ninety-five minutes with no output, because a worker waited on a
    // port the sandbox would not let it bind; CI caps that job, the local gate
    // had no ceiling, so nothing ended it and nothing said it was stuck. On
    // 2026-09-07 the same step hung again and cost an hour. Both were carded;
    // neither was bounded until now.
    const gate = require('../../scripts/precommit-gate.js');
    for (const step of gate.STEPS) {
      const ms = gate.ceilingFor(step.name);
      assert.ok(Number.isFinite(ms) && ms > 0, `${step.name} has no ceiling, so it can hang forever`);
      assert.ok(ms <= 90 * 60 * 1000, `${step.name}'s ceiling is longer than any step should ever take`);
    }
    // The long steps left the gate for CI, so nothing here needs more than
    // the default, and the ninety-minute mutation ceiling went with its step.
    for (const step of gate.STEPS) {
      assert.strictEqual(gate.ceilingFor(step.name), gate.DEFAULT_STEP_CEILING_MS,
        `${step.name} takes the default rather than a bespoke number nobody maintains`);
    }
    assert.ok(!gate.STEPS.some((s) => s.name === 'mutate:guards'),
      'mutation testing is CI\'s, scoped and sharded there');
  });

  test('the destructive-command pattern bites every covered shape and no neighbour', () => {
    // One positive and one near-miss per shape, so a narrowing of the
    // pattern, or an over-match into the innocent form beside each command,
    // fails here by name before any empty offender list is believed.
    const hits = [
      'Reverted with `git checkout -- scripts/red-first.js`',
      'then `git checkout HEAD~2 -- server.js` to put it back',
      'run `git checkout .` in the repo root',
      '`git reset --hard origin/main` and retry',
      'clear it with `git clean -xfd` first',
      'Reverted with `git restore scripts/red-first.js`',
      'then `git restore .` to reset the tree',
      '`git restore --source=HEAD~1 server.js` restores the old copy',
      'and `git restore --staged --worktree server.js` discards both sides',
    ];
    const nonHits = [
      'run `git checkout -b my-branch` and `git status` first',
      'switch back with `git checkout feature-branch`',
      'open `git checkout .github/workflows/ci.yml` in the editor',
      'unstage with `git restore --staged scripts/red-first.js`',
      'preview with `git clean -n` before anything',
      'a soft `git reset HEAD~1` keeps the tree',
    ];
    for (const line of hits) {
      assert.ok(DESTRUCTIVE.test(line), `the pattern no longer matches a destructive shape: ${line}`);
    }
    for (const line of nonHits) {
      assert.ok(!DESTRUCTIVE.test(line), `the pattern over-matches an innocent command: ${line}`);
    }
  });

  test('the offender decision itself is exercised on specimens, in all three states', () => {
    // The live tree currently carries only allowlisted hits, so without these
    // the branch that reports a NEW destructive step never runs and could be
    // deleted with the suite green, which is the exact silence this criterion
    // exists to end.
    const command = 'Reverted with `git checkout -- scripts/red-first.js`';
    const caution = 'that command erases any uncommitted work in the file, so copy it aside first';

    const fresh = destructiveOffenders('docs/some-new-note.md', ['a step:', command]);
    assert.strictEqual(fresh.offenders.length, 1, 'a destructive command in an unallowlisted file must be an offender');
    assert.ok(fresh.offenders[0].includes('docs/some-new-note.md:2'),
      'the offender names its file and line');

    const excused = destructiveOffenders('docs/evidence/setup-race-flakes-evidence.md', [caution, command]);
    assert.deepStrictEqual(excused.offenders, [], 'an allowlisted command with its caution nearby is not an offender');
    assert.strictEqual(excused.allowed, 1, 'and it counts toward the expected allowlisted hits');

    const stripped = destructiveOffenders('docs/evidence/setup-race-flakes-evidence.md', ['no caution here', command]);
    assert.strictEqual(stripped.offenders.length, 1, 'the same command with its caution removed is an offender again');
  });

  test('every destructive command in the tracked docs stands beside its caution, and nowhere else', () => {
    const docs = trackedMarkdown();
    // Dozens are tracked today (62 at the time of writing); a walk that finds
    // far fewer has stopped finding documents, which must never read as an
    // empty offender list.
    assert.ok(docs.length >= 30, `only ${docs.length} tracked markdown files found; the document walk has gone blind`);

    const offenders = [];
    const allowedHits = new Map(ALLOWED_DESTRUCTIVE.map(a => [a.file, 0]));
    for (const file of docs) {
      const result = destructiveOffenders(file, read(file).split('\n'));
      offenders.push(...result.offenders);
      if (allowedHits.has(file)) allowedHits.set(file, result.allowed);
    }
    assert.deepStrictEqual(offenders, [],
      'a documented step that destroys uncommitted work needs its caution beside it, or needs rewriting: refuse on a dirty tree, or copy the file aside and restore from the copy');
    for (const entry of ALLOWED_DESTRUCTIVE) {
      assert.strictEqual(allowedHits.get(entry.file), entry.expected,
        `${entry.file}: expected ${entry.expected} allowlisted destructive commands, found ${allowedHits.get(entry.file)}; update the entry with the change that moved them`);
    }
  });

  test('the mutation envelope states what a clean tree cannot prove', () => {
    // The check a reader will trust is the check that has the blind spot, so
    // the limitation is stated where the check lives.
    assert.match(read('test', 'tools', 'mutation-run.js'), /cannot tell\s+(?:\/\/\s*)?untouched from erased/,
      'the residue limitation statement has left the mutation envelope header');
  });
});

// ---------------------------------------------------------------------------
// Source-walking enumerations
// ---------------------------------------------------------------------------

// Every file in the test tree that derives values by walking source text with
// a pattern, each with the property that makes a blind extraction loud:
//
//   'count'    the extraction's completeness is asserted: a set equality in
//              both directions, a floor or exact count, a specimen the
//              pattern must still match, or an extraction that refuses when
//              its target is missing (the appPiece idiom).
//   'imports'  the values come from require/import and the pattern is
//              secondary.
//   'mutation' a harness row removes a member and a named test reddens.
//
// A file that walks source and appears in none of these rows fails the test
// below. That is the point: an enumeration nobody has broken on purpose is an
// unexecuted experiment, and this registry is where the experiment's name is
// recorded.
const ENUMERATIONS = [
  { file: 'test/unit/failing-routines.test.js', extraction: 'the numbers of a see-through token, and the token a declaration takes', failLoudBy: 'count', where: 'each declaration is asserted there and to take a token before it is measured, and the fill is held to its exact value, so a read that stops matching fails rather than measuring nothing', anchor: '`no ${property} on ${selector}`' },
  { file: 'test/unit/approval-store.test.js', extraction: 'the routines view read whole and evaluated in a page, to draw the held-routines strip', failLoudBy: 'imports', where: 'the strip is drawn by the evaluated module\'s own exported renderHeldStrip, so a read that missed it fails as a missing function rather than a short list', anchor: "w.renderHeldStrip([{ name: '<b>Sweep</b>', agent: 'Wren' }]);" },
  { file: 'test/unit/launcher-code.test.js', extraction: 'the generated Windows launcher body out of install-windows-source.ps1', failLoudBy: 'count', where: 'the body is asserted found (both delimiters present, in order) before any line of it is checked', anchor: 'assert.ok(start > 0 && end > start);' },
  { file: 'test/unit/personal-data.test.js', extraction: 'every capture write out of the two capture scripts', failLoudBy: 'mutation', where: 'at least one write is asserted found in each script before each is required to go through the scrubber, and test/tools/mutate-sdlc-gate-guards.js removes the scrubber from each script\'s capture write, each reddening this suite', anchor: 'every capture write goes through the scrubber' },
  { file: 'test/unit/confinement-fixtures.test.js', extraction: 'every destination named in the hostile extension fixtures, and every extension record in the repository', failLoudBy: 'count', where: 'a floor on the fixture count before the scan is trusted, and a specimen set of planted external addresses, in every form the scan reads, that it must flag', anchor: 'the check sees a planted external address, in every form' },
  { file: 'test/unit/approve-once.test.js', extraction: "the client's getGuide declaration and body out of app.js, and the startConversation declaration out of conversations.js", failLoudBy: 'count', where: 'the declaration match is asserted found, so a pattern that stops matching fails rather than skipping, and the extracted body is run against a specimen team and must resolve the platform agent carrying an id', anchor: "resolved.id, 'agent-doc-1'" },
  { file: 'test/unit/map-foothold.test.js', extraction: "the view's link-source file kinds, out of files.js", failLoudBy: 'count', where: 'the declaration match is asserted found before it is parsed, and the parsed set is compared for equality in both directions against the index\'s own INDEXED_EXTENSIONS', anchor: "a kind missing here hides a group that should fill" },
  { file: 'test/unit/map-view.test.js', extraction: 'script tags and the rail out of index.html, and the search_index arm and the nav lists cut out of app.js', failLoudBy: 'count', where: 'every script the load-order test names is asserted found before its position is compared, and the cut arm refuses when the case or the arm is missing and is then run against both states', anchor: 'app.js no longer carries the search_index arm' },
  { file: 'test/unit/permissions.test.js', extraction: 'the discarding-redirect rule declared in the shared read-only module, and its absence from the hook and the client grader', failLoudBy: 'count', where: 'the shared declaration is asserted found before the other two files are asserted to carry none, so a pattern that stops matching fails rather than proving a copy gone by matching nothing anywhere, and the rule is then exercised for behaviour on the shapes that matter', anchor: "the shared module declares the rule" },
  { file: 'test/unit/room-context-delta.test.js', extraction: 'the mid-level parent prompt sites that must carry the catch-up, read out of engine.js', failLoudBy: 'count', where: "the collected sites are compared with an exact strictEqual against the three prompts that resume the same parent, so a site that stops matching fails rather than proving them all covered by finding none", anchor: "resume, complete and normal exit all resume the same parent" },
  { file: 'test/unit/handback-intent.test.js', extraction: 'the handoff markers named in the delegation contract, read out of prompt.js', failLoudBy: 'count', where: "the named list is floored at three before it is used, so a contract read that stops matching fails rather than proving every marker recognised by finding none", anchor: "the contract should name all three" },
  { file: 'test/unit/single-thinking-indicator.test.js', extraction: 'every site that creates the thinking indicator, read out of the client sources', failLoudBy: 'count', where: "the collected sites are compared with an exact strictEqual against the three that exist, so a site that stops matching fails rather than proving them all guarded by finding none. Two of the three were fixed before the third was found by counting them", anchor: "expected three creation sites" },
  { file: 'test/unit/advisory-outside-paths.test.js', extraction: 'every mention of the advisory field in the router, read out of http-router.js', failLoudBy: 'count', where: "the relay itself is asserted present before the mentions are walked, so a read that stops matching fails rather than proving no mention sits on a decision line by finding no mentions at all", anchor: "the field must be relayed, or the card cannot show it" },
  { file: 'test/unit/client-styles.test.js', extraction: 'stylesheet links out of index.html', failLoudBy: 'count', where: 'sheets.length floor beside the extraction', anchor: 'sheets.length' },
  { file: 'test/unit/config.test.js', extraction: 'workspace-root assignments out of server.js', failLoudBy: 'count', where: 'exact deepStrictEqual against the two permitted assignments', anchor: 'assignments.map(s => s.trim())' },
  { file: 'test/unit/design-doc.test.js', extraction: 'declared tokens and documented tokens', failLoudBy: 'count', where: 'set difference asserted empty in both directions', anchor: 'two empty sets' },
  { file: 'test/unit/doc-claims.test.js', extraction: 'changelog headings, hook directory list, doc-named files and statuses', failLoudBy: 'count', where: 'each match asserted found, list sizes floored, status sets equal', anchor: 'dirs.length >= 3' },
  { file: 'test/unit/standing-allows-client.test.js', extraction: "the workspace-open send sequence out of app.js, and the revoke handler attributes out of the rendered settings rows", failLoudBy: 'count', where: "the onWorkspaceReady match is asserted found before the body is sliced, since a slice from indexOf(-1) matches nothing and would pass by having nothing to read; the collected sends are then floored and checked for membership rather than searched for as a substring, and the rendered handlers are floored at two before each is required to contain an index and nothing else", anchor: "sanity: the open sequence was read and has sends" },
  { file: 'test/unit/live-handoff-render.test.js', extraction: "every `continue` in the delegation engine's stdout handler, which is what suppresses an end-of-message envelope, and the promote-handoff-message and show-delegation-divider executors read out of app.js", failLoudBy: 'count', where: "the suppressing blocks are floored before they are judged, so a walk that stops matching fails rather than proving every branch delivers by finding none; each executor extraction asserts it was found before it is run; and the rule was measured by deleting each delivery in turn and watching it redden, after three earlier shapes stayed green", anchor: "sanity: the interception still has branches that continue" },
  { file: 'test/unit/working-folders-view.test.js', extraction: "the working_folders dispatch arm out of app.js", failLoudBy: 'count', where: 'the dispatch match is asserted found before it is evaluated, so a routing line that is renamed or removed fails here rather than leaving the arm untested while every direct-call test stays green', anchor: "app.js still routes working_folders" },
  { file: 'test/unit/permissions-view.test.js', extraction: "every .css file under public/styles, and the settings sidebar order out of index.html", failLoudBy: 'count', where: 'the class-coverage guard asserts the pane rendered more than five classes before it looks for orphans, so a render that silently produces nothing fails there rather than reporting an empty orphan list as a pass; the sidebar walk asserts the section was found before comparing its position', anchor: 'the pane rendered something to check' },
  { file: 'test/unit/no-live-server-in-tests.test.js', extraction: "every env object in the test tree that arms the real permission hook, read out of the test sources", failLoudBy: 'count', where: 'the armed sites are floored at four before the offender list is judged, so a pattern that stops matching fails rather than reporting no offenders and passing forever, which is the precise failure this guard exists to prevent elsewhere', anchor: "ENV_OBJECT has stopped matching" },
  { file: 'test/unit/preflight.test.js', extraction: "the extraction registry's own rows, read out of sdlc-gate-hardening.test.js to check the cheap phase covers every pinned-count suite", failLoudBy: 'count', where: 'the row count is floored before the rows are used, so a read that stops matching fails rather than proving every suite covered by finding none', anchor: "sanity: the inventory was read and has rows" },
  { file: 'test/unit/release-ci.test.js', extraction: "the job names out of .github/workflows/ci.yml, with the Node matrix expanded", failLoudBy: 'count', where: 'the expanded names and the matrix are floored before each required check is looked up, so a read that stops matching fails rather than reporting every check missing from an empty list', anchor: "sanity: the workflow's job names were read" },
  { file: 'test/unit/prove-workflow-static.test.js', extraction: "the top-level keys, each job's steps by name, the expression lines, the modules each node step loads and the environment variables it reads, read out of .github/workflows/prove.yml, and the Node versions out of ci.yml's test job", failLoudBy: 'count', where: "the top-level keys, each job's node steps and the variables each node step reads are held to exact lists, an expression line the env pattern does not match fails rather than being skipped, each node step is floored on what it loads, and ci.yml's test matrix must yield 24, so a pattern that stops matching fails rather than passing on nothing read", anchor: 'the node steps of ${job.id} are the ones held here' },
  { file: 'test/unit/prove-steps.test.js', extraction: "each test-user step's whole run: text, cut out of .github/workflows/prove.yml by the helper and run on fake system calls, and the stop-commands fence out of what a step prints", failLoudBy: 'count', where: "the helper refuses a job with no single step of the name, and each job's happy chain is held to the exact last line of every step and to the evidence of all three runs, so a step that stops being found or stops running fails rather than passing on nothing run", anchor: 'the test user left nothing behind, and each run' },
  { file: 'test/unit/precommit-gate.test.js', extraction: "the job names out of .github/workflows/ci.yml, with the Node matrix expanded, to check every CI owner the gate record names", failLoudBy: 'count', where: 'the expanded names and the ownership list are floored before any owner is looked up, so a read that stops matching fails rather than reporting every owner missing from an empty list', anchor: "sanity: the workflow's job names were read" },
  { file: 'test/integration/harness-log-readers.test.js', extraction: 'every split on newlines followed by a JSON.parse, in each file under test/ that names a stub log', failLoudBy: 'count', where: 'the pattern must find each reader shape in a specimen, and the files naming a log are floored at four, before the offender list is judged, so a pattern that stops matching fails rather than reporting no readers of their own', anchor: 'sanity: the logs are named in' },
  { file: 'test/unit/scheduler-state-writes.test.js', extraction: 'every write call in lib/ and the path it writes, in each file that names a state file', failLoudBy: 'count', where: 'the call pattern and the argument reader must find the writes in a specimen, the files naming a state file are held to exactly the scheduler and the runtime, and the writes found in them are held to exact equality with the listed ones, so a pattern that stops matching fails rather than finding no direct write', anchor: 'sanity: the stores are named in the scheduler and the runtime' },
  { file: 'test/unit/flake-register.test.js', extraction: 'the rows of docs/FLAKES.md, and every retry configured in the browser specs', failLoudBy: 'count', where: 'the register is floored at one row and the retries at one before either is trusted, so a read that stops matching fails rather than finding nothing to object to', anchor: 'sanity: the seeded test has its retry' },
  { file: 'test/unit/page-ready.test.js', extraction: "the orchestrator file the persona journey writes, out of scripts/smoke/personas.mjs", failLoudBy: 'count', where: 'the file is asserted found before its frontmatter is judged, so a read that stops matching fails rather than passing on nothing', anchor: 'the journey writes an orchestrator file' },
  { file: 'test/unit/ci-verdict.test.js', extraction: "the permissions block out of .github/workflows/ci-retry.yml", failLoudBy: 'count', where: 'the block is asserted found before its grants are read, and the write grants are held to exact equality, so a read that stops matching fails rather than finding no write permission to object to', anchor: "the workflow declares its permissions" },
  { file: 'test/unit/doc-links.test.js', extraction: 'relative markdown links across the docs', failLoudBy: 'count', where: 'checked-links floor beside the scan', anchor: 'checked >=' },
  { file: 'test/unit/navigation-doors.test.js', extraction: 'inline handlers and call sites out of index.html and the client', failLoudBy: 'count', where: 'manifest equality over the collected sites', anchor: 'DESTINATIONS.map(d => d.site).sort()' },
  { file: 'test/unit/collision-decisions.test.js', extraction: "reason literals out of import-evaluate.js and its blocked-array construction, the classes reviewRowClass returns out of packages-install-model.js, and the review card's rules out of settings.css", failLoudBy: 'count', where: 'each parse is floored (reasons >= 4, rules > 10) or held to exact set equality (the blocked-array reasons, the returned classes, the danger selectors), and every slice is asserted non-empty before it is read, so a pattern or marker that stops matching fails naming itself rather than agreeing with an empty list', anchor: 'an empty read here is a broken instrument' },
  { file: 'test/unit/pins-view.test.js', extraction: 'the rail, the sidebar, the editor pane and the pins pane out of index.html', failLoudBy: 'count', where: 'each match is asserted found before the shell is built, so a page that stops carrying one of them fails by name rather than yielding an empty shell that passes', anchor: 'index.html no longer carries' },
  { file: 'test/unit/package-import-apply.test.js', extraction: 'frontmatter field counts out of written agent files', failLoudBy: 'count', where: 'exact strictEqual on each match count', anchor: 'written.match(/^source:/gm).length, 1' },
  { file: 'test/unit/packaging.test.js', extraction: 'local requires and asset tags out of server.js, electron/main.js and index.html', failLoudBy: 'count', where: 'require-coverage refusals per file plus an entry-requires floor', anchor: 'entryRequires.length >= 1' },
  { file: 'test/unit/profile-boxes.test.js', extraction: 'app.js arms cut out for pressing', failLoudBy: 'count', where: 'appPiece refuses when a piece is missing', anchor: 'appPiece(' },
  { file: 'test/unit/regression.test.js', extraction: 'pinned call-shape occurrences in client source', failLoudBy: 'count', where: 'every match wrapped in an exact or floored count assertion', anchor: 'each engine scope-return/auto-return kill window arms the shared scheduler' },
  { file: 'test/unit/settings-contrast.test.js', extraction: 'the tokens and the settings stylesheet rules each measured pairing names', failLoudBy: 'mutation', where: 'every named rule is asserted present before it is resolved and a specimen known to fail must measure below the bar; test/tools/mutate-packages-manage-guards.js moves Uninstall back to the raw danger token, reddening this suite', anchor: 'settings.css has no' },
  { file: 'test/unit/settings-surface.test.js', extraction: 'every .css file under public/styles, and the one-side borders in settings.css', failLoudBy: 'mutation', where: 'each rendered state is floored before orphans are looked for, and the border scan must catch its specimen; test/tools/mutate-workspace-boundary-guards.js renames the rule behind the row\u2019s captions, reddening this suite', anchor: 'the pane rendered something to check' },
  { file: 'test/unit/extensions-page.test.js', extraction: 'the settings sidebar out of index.html, and the replies that redraw the Extensions page out of app.js', failLoudBy: 'mutation', where: 'the sidebar walk is floored and the reply set asserted found; test/tools/mutate-packages-manage-guards.js removes the switch from a row that could not load, dims a row and wires an update check, each reddening this suite', anchor: 'the sidebar walk found its items' },
  { file: 'test/unit/settings-reasons.test.js', extraction: 'the reason literals in the roster builder and the shared renderer registry, and the error prefixes in the workspace handlers', failLoudBy: 'mutation', where: 'each read is floored before it is judged and the scan must classify its own specimens; test/tools/mutate-packages-manage-guards.js lowercases a roster reason and drops the display capitalisation, each reddening this suite', anchor: 'the reasons were rendered' },
  { file: 'test/unit/routine-editor-doors.test.js', extraction: 'editor entry calls and rendered handler names', failLoudBy: 'count', where: 'found-vs-DOORS equality and a handlers.size floor', anchor: 'handlers.size' },
  { file: 'test/unit/routine-schedule-edit.test.js', extraction: 'routines-section counts out of written files', failLoudBy: 'count', where: 'exact strictEqual on each match count', anchor: 'match(/- name: morning-digest/g) || []).length, 1' },
  { file: 'test/unit/routine-timezone.test.js', extraction: 'frontmatter block out of a written file', failLoudBy: 'count', where: 'indexing the match throws when the pattern misses', anchor: 'frontmatterOf(' },
  { file: 'test/unit/routine-write.test.js', extraction: 'routines-section counts and frontmatter out of written files', failLoudBy: 'count', where: 'exact counts asserted; missing frontmatter throws', anchor: 'exactly one section' },
  { file: 'test/unit/routines-end-to-end.test.js', extraction: 'app.js pieces cut out for pressing', failLoudBy: 'count', where: 'appPiece refuses when a piece is missing', anchor: 'appPiece(' },
  { file: 'test/unit/extension-install.test.js', extraction: "the onclick names inside packagesSectionHtml out of settings.js, and the packages reply dispatch case cut out of app.js and run", failLoudBy: 'count', where: 'the section match is asserted found before it is parsed, a specimen name the markup must carry is asserted in the parsed set, and the dispatch case is asserted found before it is turned into the function every rendered-view test routes replies through, so a pattern that stops matching fails rather than routing nothing', anchor: 'app.js no longer carries the packages reply dispatch case' },
  { file: 'test/unit/rundock-ui-contrast.test.js', extraction: 'the colour declarations of every Rundock UI component out of rundock-ui.css, and the dark and light token blocks out of tokens.css', failLoudBy: 'mutation', where: 'every pairing names its rule and property and refuses when either is missing, and test/tools/mutate-rundock-ui-guards.js removes a measured rule and requires this suite to redden', anchor: 'if the rule moved, move this row with it' },
  { file: 'test/unit/permission-card-contrast.test.js', extraction: 'the permission card button rules out of chat.css, and the dark and light token blocks out of tokens.css', failLoudBy: 'mutation', where: 'every pairing names its rule and property and refuses when either is missing, and test/tools/mutate-workspace-boundary-guards.js removes the Deny edge and the light success text and requires this suite to redden', anchor: 'declares no ${prop}' },
  { file: 'test/unit/run-screen-contrast.test.js', extraction: 'the run screen rules out of run-detail.css, and the :root and body.light token blocks out of tokens.css', failLoudBy: 'mutation', where: 'every pairing names its rule and property and refuses when either is missing, a specimen known to fail must measure below the bar, and test/tools/mutate-run-detail-guards.js takes body.light out of the link color\u2019s rule, leaving it declared on the root alone so the light theme inherits the dark mix, reddening this suite', anchor: 'run-detail.css has no' },
  { file: 'test/unit/editor-link-contrast.test.js', extraction: 'the link and value colour rules out of editor.css, the pane background out of base.css, and the dark and light token blocks out of tokens.css', failLoudBy: 'count', where: 'every pairing names its rule and property and refuses when either is missing, and each token read refuses when tokens.css does not declare it', anchor: 'if the rule moved, move this row with it' },
  { file: 'test/unit/full-bleed.test.js', extraction: 'the full-bleed rules out of editor.css, extension-frame.css, embed.css and extension-base.css', failLoudBy: 'mutation', where: 'every rule it reads refuses when missing, and test/tools/mutate-rundock-ui-guards.js removes the pane padding rule, the frame and document colours and the document padding, each reddening this suite', anchor: 'has no rule for' },
  { file: 'test/unit/rundock-ui-frame.test.js', extraction: "the frame document's scripts, styles and policy out of the srcdoc the host builds", failLoudBy: 'mutation', where: 'exact counts of scripts and styles in their order, and test/tools/mutate-rundock-ui-guards.js removes the library from each builder and reorders it, each reddening this suite', anchor: 'bootstrap, library, entry' },
  { file: 'test/unit/rundock-ui-parity.test.js', extraction: "the app's own rules and Rundock UI's copies of them, out of the stylesheets", failLoudBy: 'mutation', where: 'each row refuses when either rule or any named declaration is missing, and test/tools/mutate-rundock-ui-guards.js removes a copied rule and changes an original, each reddening this suite', anchor: 'has no rule for' },
  { file: 'test/unit/extension-host.test.js', extraction: "the contract document message table and the shape fields it declares", failLoudBy: 'count', where: 'set equality both ways against the imported message tables, and per-message field equality', anchor: 'EXTENSION_MESSAGES' },
  { file: 'test/unit/host-wiring.test.js', extraction: 'the extension wiring cut out of app.js, and the seam, its reconcile and the wikilink resolver cut out of files.js', failLoudBy: 'count', where: 'appPiece and cutFiles refuse when a piece is missing, and every cut is then run against a stub socket or a real host rather than matched', anchor: 'appPiece(' },
  { file: 'test/unit/renderer-registry.test.js', extraction: 'registry claims and refusals read back from the registry itself', failLoudBy: 'count', where: 'exact counts on refusals, notes and mounts', anchor: "r.refusals().length, 1" },
  { file: 'test/unit/routines-truth.test.js', extraction: 'status literals out of the scheduler writers and refusal returns', failLoudBy: 'count', where: 'set equality against the declared vocabulary; every return accounted for', anchor: 'statusesTheSchedulerRecords' },
  { file: 'test/unit/routines-view-doors.test.js', extraction: 'navigation calls across the client and the palette', failLoudBy: 'count', where: 'specimen self-test beside the prohibition scan; palette set equality', anchor: 'NAV_CALL' },
  { file: 'test/unit/routines-view.test.js', extraction: 'app.js arms cut out for pressing', failLoudBy: 'count', where: 'appPiece refuses when a piece is missing', anchor: 'appPiece(' },
  { file: 'test/unit/routines-here-view.test.js', extraction: "the routines view panel cut out of index.html to draw the switch row in, the stylesheet's own rules for that row, read rule by rule, and app.js's roster case, switch failure case and workspace writers cut out and run", failLoudBy: 'count', where: 'the panel cut is asserted found before a page is built, the row\'s rules are floored at five before any is checked for an alarm token, and appPiece refuses when a case or writer is missing', anchor: 'index.html no longer carries the routines view panel' },
  { file: 'test/unit/run-detail-doors.test.js', extraction: 'run-detail entry calls across the client', failLoudBy: 'count', where: 'found-vs-manifest equality', anchor: '[...new Set(DOORS.map(' },
  { file: 'test/unit/run-detail-model.test.js', extraction: 'unknown-reason words out of the transcript reader and scheduler', failLoudBy: 'count', where: 'floor asserted against the scan, per its own comment', anchor: 'emitted.size >= 9' },
  { file: 'test/unit/scaffold-integrity.test.js', extraction: 'skill references out of scaffold markdown', failLoudBy: 'count', where: 'specimen self-test beside the prohibition scan', anchor: 'SKILL_REF' },
  { file: 'test/unit/session-transcript-capture.test.js', extraction: 'the content-block union out of types.d.ts', failLoudBy: 'count', where: 'size floor and set equality against the known block types', anchor: 'the block types the reader knows are the union the type model declares' },
  { file: 'test/unit/style-resolve-diff.test.js', extraction: 'var() fallbacks out of stylesheets', failLoudBy: 'count', where: 'a dedicated that-check-can-actually-fail specimen pair', anchor: '<<UNRESOLVED>>' },
  { file: 'test/unit/team-sidebar.test.js', extraction: 'the roster dispatch case cut out of app.js', failLoudBy: 'count', where: 'appPiece refuses when the case is missing', anchor: 'appPiece(' },
  { file: 'test/unit/schedule-zone.test.js', extraction: 'the roster dispatch case cut out of app.js', failLoudBy: 'count', where: 'the cut refuses when the case is missing', anchor: 'no longer carries the roster case' },
  { file: 'test/unit/token-references.test.js', extraction: 'declared and referenced custom properties across public/', failLoudBy: 'count', where: 'used.size floor and a named-token canary', anchor: 'used.size' },
  { file: 'test/unit/unattended-spawn-paths.test.js', extraction: 'every process launch in the files the app loads (Node\'s launchers and spawnClaude, keyed by file, function and call), every getSpawnEnv call, the files that load child_process, and every write of a RUNDOCK variable, to hold the spawn inventory to the source', failLoudBy: 'count', where: 'the launches are held to exact set equality with the inventory in both directions and to its exact size, getSpawnEnv calls to the exact number of agent spawns, and the child_process files to an exact list, so a pattern that stops matching fails rather than finding nothing to check', anchor: 'every process the app starts is listed' },
  { file: 'test/unit/child-stdin-inventory.test.js', extraction: "every write to a child's stdin in the files the app loads (keyed by file, function and what it writes to), every conversation entry's process, the app-server's process field, every guardChildStdin call and every replacement of a stdin's write, to hold the write inventory to the source", failLoudBy: 'count', where: 'the writes are held to exact set equality with the inventory in both directions and to its exact size of twenty, the entries given a process to an exact count of seven, the guard calls and the write replacements to exact lists, and both patterns are proven on specimens, so a pattern that stops matching fails rather than finding nothing to check', anchor: 'assert.strictEqual(found.length, 20)' },
  { file: 'test/unit/workspace-boundary.test.js', extraction: 'the path names the boundary passage cites, out of the marked passage in ARCHITECTURE.md', failLoudBy: 'imports', where: 'set equality in both directions against the registry the hook exports, so a name in the passage with no registry entry and a registry entry the passage never names each fail; the passage markers are asserted present, so a deleted passage refuses rather than matching nothing', anchor: 'boundary-registry-start' },
  { file: 'test/unit/workspace-modes.test.js', extraction: 'gitignore entry count', failLoudBy: 'count', where: 'exact strictEqual on the match count', anchor: '(gitignore.match(/\\.rundock\\//g) || []).length, 1' },
  { file: 'test/tools/coverage-areas.js', extraction: 'SF and DA records out of the lcov', failLoudBy: 'count', where: 'a floored area that was not measured raises a violation', anchor: 'has a floor (' },
  { file: 'test/tools/style-drift.js', extraction: 'colour, function and radius literals out of stylesheets', failLoudBy: 'count', where: 'stale allowlist entries error when a listed literal is no longer found', anchor: 'which is no longer written. Remove it.' },
  { file: 'test/tools/style-resolve-diff.js', extraction: 'declarations and rule blocks out of stylesheets', failLoudBy: 'count', where: 'its companion test file proves the patterns on specimens', anchor: 'tokensAt' },
  { file: 'test/unit/sdlc-gate-hardening.test.js', extraction: 'destructive commands in tracked markdown, redTests and report bodies out of the harnesses, scanner rules out of check-internal-refs', failLoudBy: 'count', where: 'specimen self-tests, document and per-directory floors, and exact extraction counts throughout this file', anchor: 'looksLikeExtraction' },
  { file: 'test/helpers/scheduler-statuses.js', extraction: 'status literals out of the scheduler writers', failLoudBy: 'count', where: 'its consumers assert the vocabulary in both directions (profile-boxes) and drive every word', anchor: 'statusesTheSchedulerRecords' },
  { file: 'test/helpers/workflow-text.js', extraction: 'jobs, steps and the commands each step runs, out of the workflow files, with each run or env alias replaced by the value its anchor names', failLoudBy: 'count', where: 'it refuses a workflow with no jobs and a job with no steps, and every anchor, alias or merge key but a run or env alias of an anchor before it, its consumers floor the jobs and commands they read and find each mutation job exactly once, mutation-workflows.test.js proves it on a specimen workflow, and prove-workflow-static.test.js proves each alias refusal on an inline workflow', anchor: 'the workflow text has no jobs' },
  { file: 'test/integration/held-catch-up-restart.test.js', extraction: "the sign-in link out of each server's startup output", failLoudBy: 'count', where: 'a server whose output never matches the banner rejects its boot with that output, so a pattern that stops matching fails the test rather than reading nothing', anchor: 'no banner within' },
  { file: 'test/integration/team-notes-restart.test.js', extraction: "the sign-in link out of each server's startup output", failLoudBy: 'count', where: 'a server whose output never matches the banner rejects its boot with that output, so a pattern that stops matching fails the test rather than reading nothing', anchor: 'no banner within' },
  { file: 'test/integration/team-handoff-card-restart.test.js', extraction: "the sign-in link out of each server's startup output", failLoudBy: 'count', where: 'a server whose output never matches the banner rejects its boot with that output, so a pattern that stops matching fails the test rather than reading nothing', anchor: 'no banner within' },
  { file: 'test/integration/http-api.test.js', extraction: 'script and stylesheet links out of served index.html', failLoudBy: 'count', where: 'floors on both lists plus a token-sheet canary', anchor: 'tokens.css' },
  { file: 'test/integration/powershell-read-approvals.test.js', extraction: "the socket message handler, the conversation line of handle() and its control_request arm, cut out of app.js and run on the real server's frames", failLoudBy: 'count', where: "appPiece refuses when a piece is missing, and the cut dispatch is then run on the real socket, so a request it stops handing on leaves the reads unanswered and the chains uncarded; test/tools/mutate-workspace-boundary-guards.js removes the dispatch and reddens this suite", anchor: 'app.js no longer has ' },
  { file: 'test/integration/zsh-pattern-saved-answer.test.js', extraction: "the socket message handler, the conversation line of handle() and its control_request arm, cut out of app.js and run on the real server's frames", failLoudBy: 'count', where: "appPiece refuses when a piece is missing, and the cut dispatch is then run on the real socket, so a request it stops handing on leaves the writing listing unanswered under its saved answer and the file pattern line uncarded, and both tests fail", anchor: 'app.js no longer has ' },
  { file: 'test/integration/ws-handler-edges.test.js', extraction: 'frontmatter and order lines out of written agent files', failLoudBy: 'count', where: 'exact match counts; missing frontmatter refuses', anchor: 'exactly one order line' },
  { file: 'test/tools/innerhtml-sites.js', extraction: 'innerHTML assignment sites across the client', failLoudBy: 'count', where: 'pinned per-file totals in innerhtml-inventory.test.js', anchor: 'ASSIGNMENT.source' },
  { file: 'test/unit/app-retentions.test.js', extraction: 'DOM-writing functions out of app.js', failLoudBy: 'count', where: 'owners.size floor plus the stale-manifest check in both directions', anchor: 'owners.size' },
  { file: 'test/unit/client-namespace.test.js', extraction: 'top-level declarations and uses across client sources', failLoudBy: 'count', where: 'declaration-count floor beside the extraction', anchor: 'appTop.size' },
  { file: 'test/unit/guide-name.test.js', extraction: 'pronoun scan over rendered surfaces', failLoudBy: 'count', where: 'specimen pair beside the pattern, added with this registry row', anchor: 'no longer matches its own specimen' },
  { file: 'test/unit/markdown-render.test.js', extraction: 'renderer call sites and script tags out of client sources', failLoudBy: 'count', where: 'call-site and script-count floors beside each scan', anchor: 'call sites' },
  { file: 'test/unit/routine-editor-view.test.js', extraction: 'navigation arms cut out of app.js', failLoudBy: 'count', where: 'the cut refuses when the arm is missing', anchor: 'has no arm' },
  { file: 'test/unit/routines-panel.test.js', extraction: 'markup regions cut out of index.html and app.js', failLoudBy: 'count', where: 'every cut refuses when its region is missing', anchor: 'no longer carries' },
  { file: 'test/unit/run-detail-view.test.js', extraction: 'the run-detail panel cut out of index.html', failLoudBy: 'count', where: 'the cut refuses when the panel is missing', anchor: 'no longer carries' },
  { file: 'test/unit/scheduler-lifecycle-doors.test.js', extraction: 'lifecycle call sites and their enclosing functions out of the server sources', failLoudBy: 'count', where: 'manifest equality plus a self-arming floor', anchor: 'selfArming.length' },
  { file: 'test/unit/skills-empty.test.js', extraction: 'markup regions cut out of index.html', failLoudBy: 'count', where: 'every cut refuses when its region is missing', anchor: 'no longer carries' },
  { file: 'test/unit/style-drift.test.js', extraction: 'value literals out of allowlist reasons', failLoudBy: 'count', where: 'specimen beside the pattern, added with this registry row', anchor: 'no longer matches its own specimen' },
  { file: 'test/unit/attention-token.test.js', extraction: 'the theme token blocks out of tokens.css, and the new-workspace notice rules out of workspace.css', failLoudBy: 'count', where: 'the token parse is floored before any ratio is computed, each value refuses a shape it cannot read, and each rule lookup asserts its selector is found', anchor: 'the attention token parse found almost nothing' },
  { file: 'test/unit/danger-text-card-contrast.test.js', extraction: 'the theme token blocks out of tokens.css, and the settings content rule out of settings.css', failLoudBy: 'count', where: 'the token parse is floored before any ratio is computed, each value refuses a shape it cannot resolve, and the settings recipe is asserted present by value', anchor: 'the token parse found almost nothing in :root' },
  { file: 'test/unit/danger-token.test.js', extraction: 'text-coloured declarations that reference the danger fill, and the danger-family references, out of the stylesheets', failLoudBy: 'count', where: 'specimen self-test beside the prohibition scan, biting on every text shape and silent on every fill or edge shape; a per-file floor of one and a total floor on the family references', anchor: 'the text-on-fill pattern no longer matches its own specimen' },
  { file: 'test/unit/packages-manage.test.js', extraction: "the Packages page stylesheet block cut between its two markers and read rule by rule, the settings nav items out of index.html, and the roster-carrying dispatch arms and the roster wiring cut out of app.js and run", failLoudBy: 'count', where: 'the block is asserted found and floored on its rule count before any literal scan, each rule lookup refuses when its selector is missing, the nav parse is held to exact order equality, and appPiece refuses when an arm or function is missing before it is run against a stub window', anchor: 'an empty read here is a broken instrument' },
  { file: 'test/unit/claude-version-floor.test.js', extraction: "every quoted '--flag' literal in the four files that start Claude Code, to hold each to a row in the flag table", failLoudBy: 'count', where: 'the read is floored on its size and must find five named specimens before any flag is checked for a row, so a pattern that stops matching fails rather than passing on an empty inventory', anchor: 'the inventory read no flags: the pattern has gone blind' },
  { file: 'test/unit/routine-screens-contrast.test.js', extraction: 'the rules of tokens.css and of the routine screens\' four stylesheets, read rule by rule, and each token resolved in each theme', failLoudBy: 'count', where: 'the token parse is floored on :root and on body.light before anything is measured, each rule lookup refuses when its selector or property is missing, and a token taken out of a specimen tokens.css fails its row by name', anchor: 'the token parse found almost nothing on :root, so nothing below is measured' },
  { file: 'test/unit/hook-never-crashes.test.js', extraction: "the test-only environment names the permission hook reads, out of permission-hook.js", failLoudBy: 'count', where: 'the collected names are compared with an exact deepStrictEqual against the Keychain platform pair, so a pattern that stops matching fails rather than proving the hook has no other switch by finding none', anchor: "['RUNDOCK_TEST_PLATFORM', 'RUNDOCK_TEST_SEAMS']" },
  { file: 'test/unit/mutation-harness-runner.test.js', extraction: 'the calls that start a process, the runner import and the awaited calls out of every mutation harness, read past string and comment text, and each harness\'s redTests, push site and report cut out and driven', failLoudBy: 'count', where: 'a floor on the harness count, a specimen the literal reader must classify, each harness\'s redTests, entry point and exports found as code exactly once before its calls are trusted, and every cut-out asserted found exactly once', anchor: 'assert.ok(HARNESS_FILES.length >= 35' },
  { file: 'test/unit/child-coverage-switch.test.js', extraction: 'every line in the test tree that deletes the coverage key from a child\'s environment, and every file that sets it to an empty value', failLoudBy: 'count', where: 'the deletion pattern must match a specimen in every form it is written and miss the forms that are not one, and the walk is floored on the files it reads and on the files that set the key to an empty value', anchor: 'a deletion the scan must see' },
  { file: 'test/unit/artifact-review-attach.test.js', extraction: "the files view's attachArtifactReviewForCurrentFile, cut out of files.js and run against a stand-in frame", failLoudBy: 'count', where: 'the cut asserts the function is found and still imports the review module the way the test stubs it, so a rename fails by name rather than testing nothing', anchor: 'public/views/files.js no longer carries attachArtifactReviewForCurrentFile' },
  { file: 'test/unit/open-card-switch.test.js', extraction: "the client's handling of a stopped conversation and of a request's end, cut out of app.js, and discardIfEmpty, cut out of conversations.js, each run against the real card code", failLoudBy: 'count', where: 'every cut asserts it found its piece, so a rename fails by name rather than testing nothing', anchor: 'the client no longer carries' },
  { file: 'test/helpers/fake-login-shell.js', extraction: 'the token out of the command a read of CLAUDE_CONFIG_DIR hands the login shell, and the arguments the fake shell recorded, never source', failLoudBy: 'count', where: 'tokenOf refuses a command it finds no token in, so a change to the command\'s shape fails by name rather than handing back nothing', anchor: "the read's command carries no token" },
  { file: 'test/integration/shell-config-dir-sign-in.test.js', extraction: "the lines that load and make the desktop's setup check, cut out of electron/main.js and run with the real module", failLoudBy: 'count', where: 'both cuts are asserted found before they are run, and the check they make must answer signed out without the value before it is run again with it', anchor: 'electron/main.js makes its setup check' },
  { file: 'test/integration/sign-in-reason-check.test.js', extraction: "the lines that load and make the desktop's setup check and the wizard's runtime-check handler, cut out of electron/main.js and run against the stub claude", failLoudBy: 'count', where: 'each cut is asserted found by name before it is run, and the first test needs the handler to answer with what the stub said, so a cut that missed fails rather than testing nothing', anchor: "electron/main.js answers the wizard's runtime check" },
  { file: 'test/unit/sign-in-reason-wiring.test.js', extraction: "the lines that load the reason module and make the reason holder, the lines that load and make the setup check and the wizard's runtime-check handler, cut out of electron/main.js and run together, and every mention of signInReason in it and in electron/setup-check.js", failLoudBy: 'count', where: 'each cut refuses by name when its piece is missing, the module load and the holder are counted exactly once, and the mention scan must find the setup check\'s reads of the holder before it judges the rest', anchor: 'electron/main.js no longer carries' },
  { file: 'test/unit/setup-check-wiring.test.js', extraction: "the lines that load and make the setup check, the wizard's runtime-check handler and the launch gate, cut out of electron/main.js and run", failLoudBy: 'count', where: 'each cut refuses by name when its piece is missing, before it is run, and the handler must answer with what the stand-in children said and the gate must ask the check it is given, so a cut that missed fails rather than testing nothing', anchor: 'electron/main.js no longer carries' },
  { file: 'test/unit/claude-console.test.js', extraction: "the lines that load and make the setup check, launchClaudeSignIn and the setup screen's wizard-check-runtimes and wizard-signin-claude handler lines, cut out of electron/main.js, and checkRuntimes and signInClaude, cut out of electron/preload.js, run together from the wizard's load and click; and the window title read out of the command the fake spawn recorded, never source", failLoudBy: 'count', where: "piece() asserts each cut found and refuses by name when its piece is missing, before any of them is run, and the click must then reach the opener exactly once; the title's match is indexed, so a command it does not match throws rather than reading nothing", anchor: 'electron/${file} no longer carries ${what}' },
  { file: 'test/unit/claude-home.test.js', extraction: "every join of Claude Code's folder or account file onto a home folder, read past comments out of the four readers", failLoudBy: 'count', where: 'the scan must flag ten specimens, one for each way of writing such a join, and must pass ten workspace joins, comments and labels, before any reader is judged, and each reader must also name the shared function, so a pattern that stops matching fails on its specimens rather than passing every reader by finding nothing', anchor: 'the inventory flags every way of joining onto home' },
  { file: 'test/integration/claude-config-dir.test.js', extraction: "the address out of the started server's banner", failLoudBy: 'count', where: 'a banner the pattern no longer matches rejects the start with the output attached once the wait runs out, so it fails rather than running the checks against no server', anchor: 'no banner within' },
  { file: 'test/unit/delegation-divider-contrast.test.js', extraction: 'the rules of tokens.css and of chat.css, read rule by rule (and the reduced-motion block of chat.css), and each token resolved in each theme', failLoudBy: 'count', where: 'the token parse is floored on :root and on body.light and the chat.css parse is floored before anything is measured, and each rule lookup refuses when its selector or property is missing', anchor: 'the token parse found almost nothing in :root, so nothing below is measured' },
  { file: 'test/unit/approvals-asked-by-card.test.js', extraction: 'every rule in the app\'s stylesheets whose selector names both .btn-perm and aria-disabled, read rule by rule with its declarations', failLoudBy: 'count', where: 'the rules found are held to an exact list of one rule, file, selector and declarations, so a walk that went blind finds none and fails', anchor: "selector: '.btn-perm[aria-disabled=\"true\"]'," },
  { file: 'test/tools/mutate-attachments-followup-guards.js', extraction: "the page from the files-kept strip's line to the message view, cut out of index.html to build the row that moves the strip inside the message view", failLoudBy: 'count', where: 'a page missing either end gives a search text that stands in it nowhere, so the row is reported as not found and the harness fails rather than breaking something else', anchor: "if (end === -1) return [STRIP_LINE + MESSAGES, ''];" },
  { file: 'test/tools/mutate-attachments-turn-guards.js', extraction: "the names of the failing tests, read with exec out of the test runner's output; readFileSync stands in the file only inside the replacement texts of the two rows that break how a stored file is read, and never runs here", failLoudBy: 'count', where: 'before any row is mutated, the same read is made of a fixture with one passing and one failing test and must name the failing one, or the run is refused with no verdict; a failed run whose output it cannot read is reported as a row with no verdict, never as green', anchor: 'return `a run of a failing test read as ${JSON.stringify(red)}, not that test red`;' },
  { file: 'test/integration/attachments-codex.test.js', extraction: "the image lines out of the text of each turn/start the stub Codex logged, to pair each with its localImage item; readFileSync here reads only what the server stored, never source", failLoudBy: 'count', where: 'the pairing is checked both ways after every test, so a pattern that stops matching leaves each logged localImage item without its line and fails rather than finding no line to check', anchor: 'for (const got of items) assert.ok(named.has(got), `the item for ${got} has its line`);' },
  { file: 'test/unit/stub-claude-sandbox-override-matches-cli.test.js', extraction: "the conversation spawn's argument list cut out of server.js, and the quoted words in it, to hold the record's spawn to the one the server builds", failLoudBy: 'count', where: 'the cut is held to exactly one conversation spawn before its words are read, and the words to exact order equality with the non-empty list the probe builds, so a pattern that stops matching fails rather than comparing nothing', anchor: "'one conversation spawn in server.js'" },
  { file: 'test/helpers/contrast.js', extraction: 'the theme token blocks out of tokens.css, and a stylesheet read rule by rule, for the contrast rows of the tests that use it', failLoudBy: 'count', where: 'each row looks up its own selector, property and token by name: a missing token block refuses, a rule or property the parse did not find refuses, a declaration that reads another token refuses, and a token tokens.css did not yield refuses, so a parse that went blind fails every row by name rather than measuring nothing', anchor: 'if the rule moved, move this row with it' },
  { file: 'test/unit/check-release-notes.test.js', extraction: "each limit's number out of the changelog standards in CONTRIBUTING.md, to hold it to the script's", failLoudBy: 'count', where: 'each limit must be found exactly once before its number is read, and a specimen with a limit taken out must be refused', anchor: 'the standards must give the limit' },
  { file: 'test/integration/browser-suite-port.test.js', extraction: "the port out of the line the browser suite's server prints, with the pattern in playwright.config.js, and every line of the browser suite and its harnesses that gives a port a number", failLoudBy: 'count', where: 'a server whose output never matches rejects its start with that output, so a pattern that stops matching fails the test rather than reading no port, and the fixed-port check must find each of three planted lines before any file is read', anchor: 'for (const line of planted)' },
];

// What makes a file a source-walking extraction. Deliberately the same
// heuristic a person would use scanning for the shape: it reads a file and
// runs a pattern over the text. Over-collection is handled by registering the
// file with what its extraction actually is, never by narrowing the detector.
//
// WHAT THIS CANNOT SEE, stated beside the check the way the residue scan's
// blind spot is: an extraction that splits on a delimiter instead of matching,
// one that walks with indexOf, or a pattern assembled at runtime from pieces.
// A new extraction idiom belongs in the predicate with a specimen below, not
// in a registry row on trust.
const EXTRACTION_IDIOMS = /\.matchAll\(|\.match\(\/|\.match\([A-Z_]|\.exec\(|appPiece\(/;
function looksLikeExtraction(src) {
  return src.includes('readFileSync(') && EXTRACTION_IDIOMS.test(src);
}

// The WHOLE test tree, recursively, so an extraction lands in the walk
// wherever it lands in the tree. node_modules is the one exclusion, with the
// obvious reason: dependencies are not this repository's instruments.
function detectorHits() {
  const hits = [];
  const walked = new Set();
  const walk = (dir) => {
    walked.add(dir);
    for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(rel);
        continue;
      }
      if (!entry.name.endsWith('.js')) continue;
      if (looksLikeExtraction(read(rel))) hits.push(rel);
    }
  };
  walk('test');
  return { hits: hits.sort(), walked };
}

describe('source-walking enumerations', () => {
  test('the detection predicate fires on every recognised idiom and not on a plain read', () => {
    // The predicate is what decides the registration gate's whole reach, so
    // each idiom it claims to recognise is proven on a specimen, and a file
    // that merely reads bytes is proven invisible. A predicate that silently
    // stops recognising an idiom fails here, by name, before an empty
    // unregistered list is believed.
    const reads = "const src = fs.readFileSync('a.js', 'utf8');\n";
    const specimens = {
      'matchAll': reads + 'for (const m of src.matchAll(/x/g)) {}',
      'match with a literal': reads + 'const m = src.match(/^function (\\w+)/);',
      'match with a named pattern': reads + 'const m = src.match(CALL_SHAPE);',
      'exec': reads + 'const m = RE.exec(src);',
      'appPiece': reads + "const body = appPiece(/case 'x':/, 'the x case');",
    };
    for (const [idiom, snippet] of Object.entries(specimens)) {
      assert.ok(looksLikeExtraction(snippet), `the predicate no longer recognises the ${idiom} idiom`);
    }
    assert.ok(!looksLikeExtraction(reads + 'const n = src.length;'),
      'the predicate fires on a file that reads bytes and extracts nothing');
  });

  test('every extraction in the test tree is registered with a fail-loud property', () => {
    const { hits, walked } = detectorHits();
    // The walk's reach is asserted directly, so losing a directory from the
    // recursion is loud rather than absorbed by the total.
    for (const dir of ['test/unit', 'test/tools', 'test/e2e', 'test/integration', 'test/helpers']) {
      assert.ok(walked.has(dir), `the detector no longer walks ${dir}`);
    }
    const byDir = (d) => hits.filter(h => h.startsWith(d + '/')).length;
    assert.ok(byDir('test/unit') >= 20, `only ${byDir('test/unit')} unit extraction files detected; the detector has gone blind there`);
    assert.ok(byDir('test/tools') >= 3, `only ${byDir('test/tools')} tools extraction files detected; the detector has gone blind there`);
    assert.ok(byDir('test/integration') >= 2, `only ${byDir('test/integration')} integration extraction files detected; the detector has gone blind there`);
    assert.ok(byDir('test/helpers') >= 1, `only ${byDir('test/helpers')} helper extraction files detected; the detector has gone blind there`);

    const registered = new Set(ENUMERATIONS.map(e => e.file));
    const unregistered = hits.filter(h => !registered.has(h));
    assert.deepStrictEqual(unregistered, [],
      'a file walks source with a pattern and is not in the ENUMERATIONS registry. An extraction '
      + 'can stop matching and return a short list that agrees with itself, so register it here '
      + 'with the property that makes that loud: a count or specimen, imported values, or a '
      + 'mutation row that removes a member');
  });

  test('every registered enumeration still walks source', () => {
    const hits = new Set(detectorHits().hits);
    const gone = ENUMERATIONS.filter(e => !hits.has(e.file)).map(e => e.file);
    assert.deepStrictEqual(gone, [],
      'a registered file no longer walks source (or no longer exists); remove its row so the registry stays true');
  });

  // `where` is descriptive prose pointing a reader at the guard; `anchor` is
  // the machine-checkable half: a literal that lives inside the named guard,
  // so a deleted floor, specimen or set-equality fails here by row instead of
  // leaving the inventory silently untrue. The prose is not verified; the
  // anchor is.
  test('every registry row is well formed and its anchor still stands in the file', () => {
    for (const e of ENUMERATIONS) {
      assert.ok(['count', 'imports', 'mutation'].includes(e.failLoudBy),
        `${e.file}: failLoudBy must be count, imports or mutation`);
      assert.ok(e.extraction && e.where && e.anchor,
        `${e.file}: the registry row must say what is extracted, where its guard lives, and an anchor inside that guard`);
      assert.ok(read(e.file).includes(e.anchor),
        `${e.file}: the anchor "${e.anchor}" is gone, so the guard this row claims may be gone with it; `
        + 'restore the guard or re-anchor the row against whatever now holds the property');
    }
  });
});

// ---------------------------------------------------------------------------
// Mutation harness output parsing
// ---------------------------------------------------------------------------

const HARNESSES = fs.readdirSync(path.join(ROOT, 'test', 'tools'))
  .filter(f => /^mutate-.*-guards\.js$/.test(f))
  .map(f => `test/tools/${f}`)
  .sort();

// The workflow steps that ask the selector for every harness, read from what
// each step runs: a comment that names the command is not a step.
const allHarnessRuns = (workflow) => runCommands(workflow).filter((r) => /mutation-scope\.js --all\b/.test(r.run));
const unplannedAllRuns = (workflow) => allHarnessRuns(workflow).filter((r) => !/--plan(?=\s|$)/.test(r.run));

// THE ROLL IS THE DIRECTORY. A hand-kept chain of every harness used to sit in
// package.json beside this list, so adding a harness meant editing two places
// and forgetting one meant a harness that never ran. The selector, CI and the
// nightly sweep (`mutation-scope.js --all`) all discover harnesses from
// test/tools/ now, so what is bound below is that the selector sees exactly
// what is on disk, and that nothing runs a list of its own instead.
const DISCOVERED_HARNESSES = require('../../scripts/mutation-scope.js')
  .harnessFiles(path.join(ROOT, 'test', 'tools')).map(f => `test/tools/${f}`).sort();

// EVERY claim below is generated per harness, so a short or empty list would
// register fewer tests and pass having proven nothing, which is the exact
// defect this file forbids in every other enumeration. Asserted AT LOAD,
// before any generated test exists to be relied on: a suite that would
// generate zero per-harness tests dies here instead of passing. The floor is
// today's count; a new harness raises it in the same change that adds the
// harness.
assert.ok(HARNESSES.length >= 14,
  `only ${HARNESSES.length} mutation harnesses discovered; the pattern or the directory walk has gone blind`);
assert.deepStrictEqual(HARNESSES, DISCOVERED_HARNESSES,
  'the harnesses on disk and the harnesses the selector discovers must be the same set: one on disk '
  + 'but undiscovered never runs, and every uniformity proof below is generated from this list');

// The redTests copy in each harness, cut out and built with its dependencies
// stubbed, so the parser can be fed output it cannot read without running a
// suite. The copies are deliberate (a shared module would put an instrument
// already in the gate inside every feature diff), which is exactly why this
// drives all of them: uniformity is a claim, and a claim needs a test.
function buildRedTests(file) {
  const src = read(file);
  const m = src.match(/async function redTests\((?:suite)?\) \{[\s\S]*?\n\}/);
  assert.ok(m, `${file}: redTests could not be cut out; if it moved or was renamed, update this extraction`);
  const body = m[0];
  return (fakeRun) => {
    const factory = new Function('runSuite', 'REPORTER', 'ROOT', 'SUITE', `${body}; return redTests;`);
    return factory(fakeRun, [], ROOT, 'stub-suite');
  };
}

describe('a mutation result that cannot be parsed is a refusal, not a crash', () => {
  const failWith = (stdout) => () => {
    const err = new Error('suite failed');
    err.stdout = stdout;
    err.stderr = '';
    throw err;
  };
  const WELL_FORMED = 'something\nfailing tests:\n\n✖ the guard was noticed (12.5ms)\n';
  const GARBAGE = 'Bootstrapping… progress 42%\ninterleaved output with no summary at all\n';

  for (const file of HARNESSES) {
    test(`${path.basename(file)} refuses unreadable output and reads readable output`, async () => {
      const build = buildRedTests(file);

      const unparsable = await build(failWith(GARBAGE))();
      assert.deepStrictEqual(unparsable, { unparsable: true },
        `${file}: a failed suite with no readable summary must come back as a named refusal, never a throw`);

      const red = await build(failWith(WELL_FORMED))();
      assert.deepStrictEqual(red, ['the guard was noticed'],
        `${file}: a well-formed summary must still yield the red test names`);

      const green = await build(() => 'all fine\n')();
      assert.deepStrictEqual(green, [], `${file}: a passing suite reads as no red tests`);
    });
  }

  // The parser refusing is half the rule; the report is where a person reads
  // the verdict, and one harness proved the two can drift: its parser refused
  // and its report printed the refusal as a guard nobody was watching. So the
  // whole seam is driven per harness: the row fed to report() is NOT a
  // fixture written here, it is constructed by the harness's own run() code,
  // cut out at the push site and evaluated with the parser's refusal in hand.
  // A harness that renames or drops the refusal flag between parser and
  // report therefore fails here by name, which a hand-written probe could
  // never show.
  function rowRunConstructs(file) {
    const src = read(file);
    const m = src.match(/results\.push\(red && red\.unparsable[\s\S]*?\);/);
    assert.ok(m, `${file}: the run() push site for a parser refusal could not be cut out; update this extraction with the new shape`);
    const factory = new Function('red', 'label', 'matches', 'target', 'suiteOutput',
      `const rows = []; const results = { push: (r) => rows.push(r) }; ${m[0]}; return rows[0];`);
    return factory({ unparsable: true }, 'probe-mutation', 1, { suite: 'stub-suite' }, () => null);
  }

  for (const file of HARNESSES) {
    test(`${path.basename(file)} reports a refusal as no verdict, in both shapes`, () => {
      const src = read(file);
      const m = src.match(/function report\(results, markdown\) \{[\s\S]*?\n\}/);
      assert.ok(m, `${file}: report could not be cut out; if it moved or was renamed, update this extraction`);
      const row = rowRunConstructs(file);
      assert.strictEqual(row && row.label, 'probe-mutation',
        `${file}: run() dropped the label between the parser and the report`);
      for (const markdown of [true, false]) {
        const said = [];
        const fakeConsole = { log: (line) => said.push(String(line)), error: (line) => said.push(String(line)) };
        // The copies may print module-level extras after their table (the
        // fence harness lists what it deliberately does not mutate); those
        // identifiers are stubbed empty so the refusal row itself is what is
        // driven.
        const factory = new Function('console', 'NOT_MUTATED', `${m[0]}; return report;`);
        const failures = factory(fakeConsole, [])([row], markdown);
        const out = said.join('\n');
        assert.ok(out.includes('probe-mutation'),
          `${file}: the ${markdown ? 'markdown' : 'plain'} report does not name the mutation that got no verdict`);
        assert.match(out, /no verdict/i,
          `${file}: the ${markdown ? 'markdown' : 'plain'} report must say no verdict was obtained, not a definite result`);
        assert.doesNotMatch(out, /NOTHING TURNED RED/,
          `${file}: a refusal must never be printed as a mutation nothing noticed`);
        assert.ok(failures >= 1,
          `${file}: a refusal row must count as a failure so the gate stays red`);
      }
    });
  }

  test('the scoped selector discovers every harness on disk, both ways', () => {
    assert.deepStrictEqual(DISCOVERED_HARNESSES, HARNESSES,
      'the selector sees exactly the harnesses on disk, in both directions');
    assert.ok(HARNESSES.length >= 14, 'the harness floor moved without this file learning why');
  });

  test('no second roll of harnesses exists to drift from the directory', () => {
    // Adding a harness touches only the harness. The old chain in
    // package.json is gone, and the nightly sweep asks the selector for
    // every harness rather than naming them.
    const pkg = JSON.parse(read('package.json'));
    assert.strictEqual(pkg.scripts['mutate:guards:all'], undefined,
      'a hand-kept chain of harnesses is back in package.json');
    for (const [name, cmd] of Object.entries(pkg.scripts)) {
      assert.doesNotMatch(cmd, /test\/tools\/mutate-[\w-]+-guards\.js/,
        `package.json script ${name} names a harness by hand`);
    }
    assert.ok(allHarnessRuns(readWorkflow('mutation-nightly.yml')).some((r) => r.run.startsWith('node scripts/mutation-scope.js --all')),
      'the nightly sweep no longer asks the selector for every harness');
  });

  // THE SCAN FOR --all READS WHAT RUNS. Read over the whole file, a comment
  // that names the command (one explaining why the sweep plans, say) was read
  // as a step running every harness in one job, and a command folded over two
  // lines was not read at all.
  test('the nightly scan for every harness reads what each step runs, never a comment', () => {
    const specimen = parseWorkflow([
      'jobs:',
      '  sweep:',
      '    steps:',
      '      # node scripts/mutation-scope.js --all, named in a comment',
      '      - run: node scripts/mutation-scope.js --all --plan --out plan.json',
      '      - run: >-',
      '          node scripts/mutation-scope.js',
      '          --all',
      '',
    ].join('\n'), 'specimen');
    assert.deepStrictEqual(allHarnessRuns(specimen).map((r) => r.run), [
      'node scripts/mutation-scope.js --all --plan --out plan.json',
      'node scripts/mutation-scope.js --all',
    ], 'the planned command and the folded one are read, and the comment is not');
    assert.deepStrictEqual(unplannedAllRuns(specimen).map((r) => r.run), ['node scripts/mutation-scope.js --all'],
      'only the folded command runs every harness unplanned');
  });

  // ONE JOB OUTGREW ITS CLOCK. Run end to end in a single job, the complete set
  // was cut off at the job's timeout with rows unrun. The nightly has the
  // scoped run's shape instead: a plan job shards every harness and publishes
  // the matrix, each shard runs only its slice of that plan, and a verdict job
  // that runs always() reads every shard's verdict into one outcome.
  test('the nightly sweep runs the complete set as planned shards with one verdict', () => {
    const nightly = read('.github', 'workflows', 'mutation-nightly.yml');
    const jobs = {};
    let current = null;
    for (const line of nightly.slice(nightly.search(/^jobs:\s*$/m)).split('\n').slice(1)) {
      if (/^\S/.test(line)) break;
      const head = /^ {2}([\w-]+):\s*$/.exec(line);
      if (head) current = head[1];
      else if (current && !/^ {2}#/.test(line)) jobs[current] = `${jobs[current] || ''}${line}\n`;
    }
    const names = Object.keys(jobs);
    const workflow = readWorkflow('mutation-nightly.yml');
    assert.deepStrictEqual(unplannedAllRuns(workflow), [],
      'a nightly step runs every harness in one job; the complete set must be planned into shards');
    const planned = allHarnessRuns(workflow).map((r) => r.job);
    const plan = names.find((n) => planned.includes(n)
      && /^ +matrix: \$\{\{ steps\.[\w-]+\.outputs\.matrix \}\}/m.test(jobs[n]));
    assert.ok(plan, 'no nightly job plans every harness (--all --plan) and publishes the matrix');
    const shard = names.find((n) => jobs[n].includes(`fromJSON(needs.${plan}.outputs.matrix)`));
    assert.ok(shard, `no nightly job takes its matrix from the ${plan} job`);
    assert.match(jobs[shard], /mutation-scope\.js --shard "\$SHARD\/\$SHARDS"\s+--plan-file /,
      'a nightly shard must run its slice of the plan file, never a second selection of its own');
    const verdict = names.find((n) => /mutation-scope\.js --aggregate\b/.test(jobs[n]));
    assert.ok(verdict, 'no nightly job reads every shard verdict into one outcome');
    const needs = ((/^ {4}needs: \[([^\]]*)\]/m.exec(jobs[verdict]) || [])[1] || '').split(',').map((s) => s.trim());
    assert.ok(needs.includes(plan) && needs.includes(shard),
      `the nightly verdict job must need both ${plan} and ${shard}, so it reads every shard`);
    assert.match(jobs[verdict], /^ {4}if: always\(\)\s*$/m,
      'the nightly verdict job must run always(): a shard that died is no verdict, never a skipped check');
  });
});

// ---------------------------------------------------------------------------
// The internal-reference scanner
// ---------------------------------------------------------------------------

// The scanner has no exports and exits at top level, so its rule table and
// line scanner are cut from source and built directly. The extraction asserts
// what it found, per the registry above.
function buildScanner() {
  const src = read('scripts', 'check-internal-refs.js');
  const amnesty = src.match(/const AC_LABEL_AMNESTY = new Set\(\[[\s\S]*?\]\);/);
  const rules = src.match(/const RULES = \[[\s\S]*?\n\];/);
  const scan = src.match(/function scanLines\(label, text[\s\S]*?\n\}/);
  assert.ok(amnesty, 'the amnesty set could not be cut out of check-internal-refs.js');
  assert.ok(rules, 'the RULES table could not be cut out of check-internal-refs.js');
  assert.ok(scan, 'scanLines could not be cut out of check-internal-refs.js');
  const factory = new Function(`${amnesty[0]}\n${rules[0]}\n${scan[0]}\nreturn { scanLines, RULES, AC_LABEL_AMNESTY };`);
  return factory();
}

describe('the internal-reference scanner and the acceptance-label shape', () => {
  test('an acceptance label in a new file is a finding; in an amnestied file it is not; a lookalike never is', () => {
    const { scanLines, AC_LABEL_AMNESTY } = buildScanner();
    // The specimen is assembled at runtime so this file's own source never
    // carries the shape the rule forbids in new files, this one included.
    const line = '// covers the third acceptance criterion, ' + 'AC' + '-3, end to end';

    const fresh = scanLines('test/unit/some-new-file.test.js', line)
      .filter(f => f.label.includes('acceptance-criteria'));
    assert.strictEqual(fresh.length, 1, 'the label shape in a file off the amnesty must be a finding');

    // The ratchet's success state is an empty amnesty; on that day there is
    // no amnestied file to probe and this branch trivially passes, while the
    // fresh-hit and lookalike cases above and below keep the rule itself
    // proven.
    const amnestied = [...AC_LABEL_AMNESTY][0];
    if (amnestied) {
      const excused = scanLines(amnestied, line).filter(f => f.label.includes('acceptance-criteria'));
      assert.deepStrictEqual(excused, [], `a hit in ${amnestied} is amnestied until that file burns its labels down`);
    }

    const lookalike = scanLines('test/unit/some-new-file.test.js', '// the MAC-1 frame offset')
      .filter(f => f.label.includes('acceptance-criteria'));
    assert.deepStrictEqual(lookalike, [], 'a label shape embedded in a longer word must not trip the rule');
  });

  test('the amnesty list only shrinks, by membership and not by count', () => {
    const { AC_LABEL_AMNESTY } = buildScanner();
    // The exact membership on the day the ratchet was added. A size cap would
    // let one file leave and another arrive with the count holding, so the
    // check is subset: every current member must be one of these, and burning
    // a file down means removing it from the scanner's list (this copy needs
    // no edit; it is the ceiling, not the state). A new member here means a
    // new file shipped the shape, which the rule exists to stop: reword the
    // file instead.
    const RATCHETED = new Set([
    'docs/TEST-TIMING.md',
    'docs/evidence/red-first-orphans-evidence.md',
    'docs/evidence/scheduler-lifecycle-evidence.md',
    'docs/evidence/setup-race-flakes-evidence.md',
    'scripts/red-first.js',
    'test/e2e/file-tree-icons.spec.js',
    'test/e2e/theme.spec.js',
    'test/integration/scheduler-gating.test.js',
    'test/integration/scheduler-output-drain.test.js',
    'test/integration/scheduler-predating-routines.test.js',
    'test/integration/scheduler-run-observation.test.js',
    'test/integration/scheduler-run-records.test.js',
    'test/integration/scheduler-workspace-lifecycle.test.js',
    'test/tools/mutate-routines-guards.js',
    'test/tools/mutate-run-detail-guards.js',
    'test/unit/boundary.test.js',
    'test/unit/guide-name.test.js',
    'test/unit/profile-boxes.test.js',
    'test/unit/red-first-orphans.test.js',
    'test/unit/red-first.test.js',
    'test/unit/routine-actions.test.js',
    'test/unit/routine-editor-contract.test.js',
    'test/unit/routine-editor-doors.test.js',
    'test/unit/routine-editor-model.test.js',
    'test/unit/routine-editor-view.test.js',
    'test/unit/routine-model.test.js',
    'test/unit/routine-timezone.test.js',
    'test/unit/routines-end-to-end.test.js',
    'test/unit/routines-model.test.js',
    'test/unit/routines-next-run.test.js',
    'test/unit/routines-panel.test.js',
    'test/unit/routines-view-doors.test.js',
    'test/unit/routines-view.test.js',
    'test/unit/scheduler-lib.test.js',
    'test/unit/scheduler-lifecycle-doors.test.js',
    'test/unit/session-transcript-capture.test.js',
    'test/unit/session-transcript.test.js',
    'test/unit/team-sidebar.test.js',
    ]);
    const arrivals = [...AC_LABEL_AMNESTY].filter(f => !RATCHETED.has(f));
    assert.deepStrictEqual(arrivals, [],
      'a file joined the amnesty after the ratchet date; the list may only burn down');
  });
});

// ---------------------------------------------------------------------------
// The optional encoder
// ---------------------------------------------------------------------------

// The criterion's named proof, measured 2026-09-03 rather than reasoned: a
// clean `npm ci --omit=optional --ignore-scripts` against this manifest
// completed (318 packages, no encoder), and this suite's own green run was
// made in a working tree whose encoder download had been refused by a
// restricted network at install time, which is the environment the criterion
// describes running the focused gate.
describe('a fresh install works without the media encoder', () => {
  test('ffmpeg-static is optional, and its consumer guards the require', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.ok(!(pkg.dependencies || {})['ffmpeg-static'],
      'ffmpeg-static must not be a hard dependency: it downloads from outside the npm registry at install time, and nothing the tests need uses it');
    assert.strictEqual((pkg.optionalDependencies || {})['ffmpeg-static'], '^5.2.0',
      'the capture pipeline still wants the encoder where the optional install succeeds');
    // The property, not the formatting: the optional require must sit inside
    // a try block so its absence degrades instead of throwing, whatever the
    // statement's spacing or the local names around it.
    assert.match(read('scripts', 'screenshots', 'motion.mjs'),
      /try\s*\{[^{}]*require\('ffmpeg-static'\)[^{}]*\}\s*catch/,
      'motion.mjs must keep guarding the require, so an install without the optional package still runs');
  });

  test('the packaged application carries nothing the encoder alone dragged into the production tree', () => {
    // Measured 2026-09-03: moving the encoder to optionalDependencies
    // promoted its WHOLE transitive closure into the production tree, not
    // just the package, and the desktop build packs the production tree. So
    // the closure is computed here, from the lockfile, and every member the
    // encoder alone reaches must be unselected by the build's own file
    // rules, while a member a real runtime dependency also needs is shown
    // and left packed. A future lockfile refresh that adds or renames a
    // transitive member fails this test instead of shipping it.
    const pkg = JSON.parse(read('package.json'));
    const lock = JSON.parse(read('package-lock.json'));
    const depsOf = (name) => {
      const entry = lock.packages['node_modules/' + name];
      return entry ? Object.keys({ ...(entry.dependencies || {}), ...(entry.optionalDependencies || {}) }) : [];
    };
    const closure = (roots) => {
      const seen = new Set();
      const queue = [...roots];
      while (queue.length) {
        const name = queue.shift();
        if (seen.has(name)) continue;
        seen.add(name);
        queue.push(...depsOf(name));
      }
      return seen;
    };
    const runtime = closure(Object.keys(pkg.dependencies || {}));
    const encoder = closure(['ffmpeg-static']);
    const encoderOnly = [...encoder].filter(n => !runtime.has(n)).sort();
    const shared = [...encoder].filter(n => runtime.has(n)).sort();
    assert.ok(encoderOnly.includes('ffmpeg-static'), 'sanity: the encoder reaches itself');
    assert.ok(encoderOnly.length >= 10,
      `only ${encoderOnly.length} encoder-only packages computed; the closure walk has gone blind`);

    // THE EFFECT, NOT THE SPELLING, judged with the matcher the packer
    // actually uses: electron-builder resolves its file globs through
    // minimatch with dot files included, so the same library from this tree,
    // configured the same way, is what decides selection here. A path is
    // packed when a positive pattern selects it and no negation deselects
    // it. Each package is probed on more than one representative path,
    // including a nested one, so a pattern that selects by subdirectory or
    // extension is exercised rather than dodged.
    const { minimatch } = require('minimatch');
    const MM = { dot: true };
    const positives = pkg.build.files.filter(f => !f.startsWith('!'));
    const negatives = pkg.build.files.filter(f => f.startsWith('!')).map(f => f.slice(1));
    const packed = (rel) => positives.some(g => minimatch(rel, g, MM))
      && !negatives.some(g => minimatch(rel, g, MM));

    // The matcher model is validated against selections known true of the
    // real build before it judges anything: the entry file packs, a dotfile
    // under an excluded tree does not, and the screenshots pipeline is out.
    assert.ok(packed('server.js'), 'matcher validation: the entry file must select');
    assert.ok(packed('node_modules/express/index.js'), 'matcher validation: a runtime dependency must select');
    assert.ok(!packed('scripts/screenshots/run.mjs'), 'matcher validation: the excluded pipeline must not select');
    assert.ok(!packed('node_modules/ffmpeg-static/.npmignore'), 'matcher validation: a dotfile under an excluded tree must not select');

    const probes = (name) => [
      `node_modules/${name}/index.js`,
      `node_modules/${name}/lib/nested/deep.bin`,
      `node_modules/${name}/package.json`,
    ];
    const shipped = encoderOnly.filter(name => probes(name).some(packed));
    assert.deepStrictEqual(shipped, [],
      'these packages are in the production tree only because of the optional encoder, and the build '
      + 'rules still select them: exclude each, or show which runtime dependency really needs it');
    // The two sides of the line: what a real dependency needs stays packed,
    // named here so the decision is visible rather than implied.
    for (const name of shared) {
      assert.ok(probes(name).every(packed),
        `${name} is needed by a real runtime dependency and must stay packed; an exclusion has caught it`);
    }
  });
});
