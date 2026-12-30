'use strict';
// Doc claims pinned to behaviour.
//
// Three of four docs audited on 2026-08-13 carried claims that had been false
// for weeks. The one that had not rotted is docs/RUNTIME-ADAPTER.md, whose
// claims are pinned by test/unit/runtime-adapter.test.js reading its needles.
// That is the only mechanism in this repository that has PREVENTED rot rather
// than found it afterwards. A link checker catches a broken reference; it
// cannot catch a sentence that quietly stopped being true.
//
// These pins are behavioural. They call the code the claim is about and assert
// the claim, rather than asserting that a string appears in a source file. A
// source-shape pin can only tell you the words are still there, which is the
// half that was never in doubt.
//
// Scope is deliberate: the card says pick the claims whose falsity would
// mislead a contributor most, and do not attempt to pin prose wholesale.

const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const promptLib = require('../../lib/agents/prompt.js');
const { _internal: srv } = require('../../server.js');
const { makeWorkspace, standardTeam, cleanup } = require('../helpers/workspace.js');
const { statusesTheSchedulerRecords } = require('../helpers/scheduler-statuses.js');

const ROOT = path.join(__dirname, '..', '..');
after(cleanup);

function useWorkspace(opts) {
  const dir = makeWorkspace(opts);
  srv.setWorkspace(dir);
  return dir;
}

const routinesDoc = fs.readFileSync(path.join(ROOT, 'docs', 'ROUTINES.md'), 'utf-8');
const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf-8');
// Only the entry being shipped. Matching the whole file lets an unrelated
// release from two years ago satisfy a claim about this one: the exemption
// pin below passed while the current entry named five of the six exempt
// directories, because a 0.9 entry about PATH detection happened to mention
// the sixth.
//
// Bounded by heading structure, not by a literal version string: the release
// script renames "## Unreleased" to "## <version>: ..." the moment a release
// branch is prepared, so a pin naming today's version number would go blind
// (empty slice, every assertion failing) on the very next release. The
// topmost "## " heading is always the entry being shipped, whatever it is
// named; the second bounds it.
//
// SKIPS A LEADING "## Unreleased", IF ONE HAS SINCE BEEN ADDED. The claims
// pinned below (the workspace boundary card, the macOS sandbox) belong to the
// 0.12.0 release specifically: they were written the day it shipped, when its
// own heading was topmost. Work on the NEXT release starts by adding a fresh
// "## Unreleased" above it, same as this file's own comment already expects
// for one release out. That new section carries no claim these pins are
// about, so grabbing whatever is now topmost would blind every assertion here
// the moment that next section existed, for the same reason named above:
// an empty slice, every assertion failing, on a release these pins were never
// about. So: skip a leading "## Unreleased" and bind to the heading after it,
// which is 0.12.0 today and will be whatever ships next once 0.12.0 itself is
// no longer near the top.
// BOUND TO THE RELEASE THESE CLAIMS ARE ABOUT, by name, rather than to whatever
// heading happens to be topmost.
//
// Taking the top heading (skipping a literal "## Unreleased") worked only while
// the release in question stayed at the top, and quietly re-pointed itself at
// the next one the moment a version was named. That is a trap laid at the worst
// possible moment: the pins go red DURING a release cut, on a changelog entry
// that is perfectly correct, because they have silently started asking a new
// entry to carry claims it was never about. The file's own history records this
// being re-pointed once already, from one release to the next.
//
// Named explicitly, a release that moves these claims fails here with a message
// saying so, which is a decision someone makes rather than a mystery they debug
// while trying to ship.
const CLAIMS_BELONG_TO = '0.13.0';
const changelogHeadings = [...changelog.matchAll(/^## .*$/gm)];
const shippedIdx = changelogHeadings.findIndex(h => h[0].includes(CLAIMS_BELONG_TO));
assert.ok(shippedIdx >= 0,
  `the changelog no longer has a ${CLAIMS_BELONG_TO} section; if these claims now belong to a `
  + 'different release, move CLAIMS_BELONG_TO deliberately rather than letting the pins drift');
const shippedEntry = changelog.slice(
  changelogHeadings[shippedIdx].index,
  changelogHeadings[shippedIdx + 1]?.index ?? changelog.length,
);
const architecture = fs.readFileSync(path.join(ROOT, 'ARCHITECTURE.md'), 'utf-8');
const skillsDoc = fs.readFileSync(path.join(ROOT, 'docs', 'SKILLS.md'), 'utf-8');

// ---------------------------------------------------------------------------
// docs/SKILLS.md: what actually reaches the model
// ---------------------------------------------------------------------------

describe('the workspace boundary says what it enforces, per platform', () => {
  // The claim, in the release notes and in the audit section: the operating
  // system enforces the folder boundary on macOS, and on Windows the boundary
  // is the approval card alone.
  //
  // Pinned because this is the claim whose falsity would mislead most. A user
  // reading it decides how much to trust the product with their machine, and
  // the honest half is the Windows half. If the sandbox were ever quietly
  // written on a platform that has none, or quietly dropped on the one that
  // has it, the sentence would keep reading correctly while meaning something
  // else. Behavioural, not a source-shape grep: the words being there was
  // never the half in doubt.
  const { sandboxSettings } = require('../../lib/workspace/scaffold.js');
  const HOME = '/Users/someone';

  test('both documents name every platform the operating-system half does NOT cover', () => {
    // Asserted per platform rather than by matching one phrase, because a
    // phrase can survive a rewrite that drops a platform. Windows and Linux
    // are the two where the approval card is the whole boundary, and a
    // reader on either must not have to infer that from silence.
    for (const [name, doc] of [['release notes', changelog], ['audit section', architecture]]) {
      assert.match(doc, /Windows/, `${name} names Windows`);
      assert.match(doc, /Linux/, `${name} names Linux`);
      assert.match(doc, /macOS/, `${name} names macOS as the one that has it`);
    }
  });

  test('the operating-system half is described as governing writes, not reads', () => {
    // Measured: under the shipped block a command can still read ~/.ssh,
    // ~/.gitconfig and /etc/hosts, and a read whose target is worked out
    // while the command runs is caught on no platform. Copy that folds reads
    // into the operating-system guarantee is the overclaim this whole change
    // exists to remove, and it would be this change committing it.
    assert.match(changelog, /governs writes, not reads|writes, not reads/i,
      'the release notes say which act the operating system half covers');
    assert.match(changelog, /read anything on the machine|caught by nothing/i,
      'and say plainly that reads are not covered');
    assert.match(architecture, /governs writes and not reads|writes and not reads/i,
      'the audit section says the same');
  });

  test('the exemption the code enforces is the exemption the release notes state', () => {
    // The hook deliberately does not card the system executable directories
    // or the device paths, and for three rounds the release notes said a
    // visible target is always carded. Read together, the enforcement and the
    // statement disagreed, which is the defect this whole change removes.
    // Read the list from the CODE so the two cannot drift apart silently.
    const hook = fs.readFileSync(path.join(ROOT, 'scripts', 'permission-hook.js'), 'utf-8');
    const declared = hook.match(/const EXEC_DIRS = \[([^\]]+)\]/);
    assert.ok(declared, 'the hook declares the exempt directories in one place');
    const dirs = declared[1].split(',').map(d => d.trim().replace(/^'|'$/g, '')).filter(Boolean);
    assert.ok(dirs.length >= 3, 'sanity: the list was parsed');
    for (const d of dirs) {
      assert.ok(shippedEntry.includes(d), `the release notes name ${d}, which the code does not card`);
    }
    assert.match(shippedEntry, /\/dev\/null/, 'and the device paths');
  });

  test('the copy does not claim the command check sees every visible target', () => {
    // Four reviews failed the same criterion, each on a different
    // spelling written plainly in the command and not carded. The
    // implementation improved every round and the claim kept failing, because
    // reading a shell command without running it has no complete answer. What
    // changed is the claim: the guarantee is the operating-system half, and
    // the card is a best effort that names where it stops.
    assert.match(shippedEntry, /best effort/i, 'the release notes call the check what it is');
    assert.match(shippedEntry, /raise no card|raises no card/i,
      'and say plainly that some targets raise nothing');
    assert.match(shippedEntry, /~someone\/file|-C\/tmp/,
      'with at least one named example of a spelling it does not recognise');
    assert.match(architecture, /best-effort check over common spellings/i,
      'the audit section separates the guarantee from the best effort');
    assert.match(architecture, /Not recognised/,
      'and lists examples rather than implying completeness');
  });

  test('the audit section states the boundary per platform AND per act', () => {
    // A sentence cannot carry this: the answer differs by platform, by
    // whether the target is visible in the command, and by read versus
    // write. Three rounds of review found the stated boundary wider than the
    // enforced one, every time in a cell nobody had written down.
    assert.match(architecture, /How the target is written/, 'the table exists');
    assert.match(architecture, /a form the check does not recognise/,
      'and the unrecognised-spelling case is a row, not an omission');
    assert.match(architecture, /system executable directory/,
      'and carries the exemption as a row rather than leaving it to the code');
    for (const cell of ['macOS', 'Windows', 'Linux', 'computed while the command runs']) {
      assert.ok(architecture.includes(cell), `the table covers ${cell}`);
    }
  });

  test('the enforced macOS boundary is described as additive, not as a sealed machine', () => {
    // The allowlist adds to the runtime's own default writable roots, so the
    // enforced set is wider than the two Rundock names. Copy that says
    // otherwise is the overclaim this whole change exists to remove, and it
    // would be this change committing it.
    assert.match(changelog, /npm cache/i, 'the release notes name what else is writable');
    assert.match(changelog, /runtime's own default|default locations|does not remove/i,
      'and say the runtime keeps defaults of its own');
    assert.doesNotMatch(changelog, /the rest of the machine is not/i,
      'the sentence that claimed a sealed machine must not come back');
  });

  test('and the code does exactly that: configured on macOS, absent on Windows', () => {
    assert.ok(sandboxSettings('/ws', 'darwin', HOME), 'macOS gets the sandbox the docs promise');
    assert.strictEqual(sandboxSettings('/ws', 'win32', HOME), null,
      'Windows gets none, which is what the docs say rather than something they hide');
  });

  test('the audit section names the file a reader would have to open', () => {
    // The section exists to be followed. A claim pointing at a name that has
    // moved is worse than no pointer, because it costs the reader the search
    // before they find out.
    const named = architecture.match(/`(lib\/workspace\/scaffold\.js)`/);
    assert.ok(named, 'the claim names a file');
    assert.ok(fs.existsSync(path.join(ROOT, named[1])), `${named[1]} exists`);
    assert.match(fs.readFileSync(path.join(ROOT, named[1]), 'utf-8'), /function sandboxSettings/,
      'and it holds the function the claim credits');
  });
});

describe('ARCHITECTURE.md: what happens to a call when the permission hook fails', () => {
  // The claim: on Claude Code 2.1.295 and later a failing permission hook
  // blocks the call, earlier versions let it through with the hook's own
  // refusal the only answer, and a wrong value for the field voids the whole
  // settings file, which is why only one constant is ever written. A reader
  // trusting the first half while the field had quietly gone from the entries
  // would be trusting a block that is not there, so the value the passage
  // quotes is checked against what an open actually writes.
  const scaffoldLib = require('../../lib/workspace/scaffold.js');
  const passage = architecture.split('\n\n').find((p) => p.includes('onFailure') && p.includes('2.1.295 and later')) || '';

  test('the passage gives the outcome by version, as observed, and says why only the constant is written', () => {
    assert.ok(passage, 'a paragraph names the field and the versions that honor it');
    assert.match(passage, /2\.1\.294/, 'and the last version observed to ignore it');
    assert.match(passage, /[Oo]bserved/, 'stated as observed, not as a guess');
    assert.match(passage, /hook's own refusal is the only answer/, 'before 2.1.295 the hook alone answers');
    assert.match(passage, /skip the whole settings file/, 'a wrong value voids the file');
    assert.match(passage, /only the constant is ever written/, 'and that is why one constant is written');
    assert.match(passage, /`HOOK_ON_FAILURE`/, 'naming it');
    assert.doesNotMatch(passage, /\/Users\/|\/home\/|[A-Z]:\\/, 'with no personal paths');
    assert.doesNotMatch(architecture, /registration does not set/, 'the sentence saying Rundock does not set it is gone');
  });

  test('the value the passage quotes is the one every PreToolUse entry gets, and no PostToolUse entry', () => {
    const quoted = passage.match(/`"onFailure": "([^"]*)"`/);
    assert.ok(quoted, 'the passage quotes the field as it is written');
    assert.strictEqual(quoted[1], scaffoldLib.HOOK_ON_FAILURE, 'the quoted value is the constant');
    const dir = useWorkspace({ claudeMd: '# x' });
    srv.scaffoldWorkspace(dir, { platform: 'darwin' });
    const settings = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf-8'));
    assert.deepStrictEqual(settings.hooks.PreToolUse.map((e) => e.matcher),
      ['Bash', 'Read|Write|Edit|MultiEdit|NotebookEdit|Glob|Grep', 'PowerShell', 'mcp__.*', 'Agent']);
    for (const e of settings.hooks.PreToolUse) assert.strictEqual(e.hooks[0].onFailure, quoted[1], `${e.matcher} carries it`);
    for (const event of ['PostToolUse', 'PostToolUseFailure']) {
      for (const e of settings.hooks[event]) assert.ok(!('onFailure' in e.hooks[0]), `${event} does not`);
    }
  });

  test('going back to an earlier release keeps the field, as the record the passage names shows', () => {
    const named = passage.match(/`(scripts\/hook-on-failure-undo\/[a-z-]+\.json)`/);
    assert.ok(named, 'the passage names the record');
    const record = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', named[1]), 'utf-8'));
    assert.match(passage, new RegExp(`the ${record.release.replace(/\./g, '\\.')} release's own scaffold`), 'the release the passage names is the one recorded');
    assert.match(passage, /left the settings file byte for byte/);
    assert.strictEqual(record.releaseChangedTheFile, false, 'and the record says the release left it as it was');
    assert.deepStrictEqual(record.leftByRelease, record.written);
    assert.match(passage, /renamed over it only once that write has finished/, 'the passage says the file is written whole');
  });
});

describe('ARCHITECTURE.md: the oldest Claude Code Rundock starts', () => {
  // The number a contributor reads is the one the flag table derives, so a
  // flag that raises the floor fails here until the sentence says so.
  test('the runtime section names the floor the flag table derives, and where the table is', () => {
    const { FLOOR } = require('../../lib/runtime/claude-floor.js');
    const paragraph = architecture.split('\n').find((line) => line.includes('`lib/runtime/claude-floor.js`'));
    assert.ok(paragraph, 'the runtime section names the flag table');
    assert.ok(paragraph.includes(`below ${FLOOR}, the first release that accepts every flag Rundock passes`),
      `and the floor it derives, ${FLOOR}`);
  });
});

describe('ARCHITECTURE.md: the connector secrets file is kept out of git but copied by a synced folder', () => {
  // Contributors read that .rundock/ is not shared, which holds for git only:
  // setup adds it to .gitignore, but a synced folder copies the workspace
  // whole. Both places that made the claim now say which sharing they mean.
  test('the MCP credentials section says git leaves .rundock/ out and a synced folder copies both files', () => {
    assert.ok(architecture.includes('`.mcp.json` is shared through git and `.rundock/` is not, because setup adds `.rundock/` to the workspace\'s `.gitignore`: that difference is the whole of this.'
      + ' A synced folder such as OneDrive, iCloud or Dropbox copies both, so a key in either goes wherever the workspace goes.'),
    'the section says git leaves .rundock/ out because setup ignores it, and a synced folder copies both files');
    assert.ok(!architecture.includes('`.mcp.json` is shared and `.rundock/` is not'),
      'the claim that .rundock/ is not shared, with no kind of sharing named, is gone');
  });

  test('the file layout row says git leaves the secrets file out but a synced folder copies it', () => {
    assert.ok(architecture.includes('so credentials belong in `.rundock/mcp-secrets.json` instead, which git leaves out but a synced folder copies: see MCP credentials, above.'),
      'the .mcp.json row says which sharing leaves the secrets file out and which copies it');
    assert.ok(!architecture.includes('`.rundock/mcp-secrets.json` instead: see MCP credentials'),
      'the row no longer reads as though the secrets file is not shared at all');
  });
});

describe('the changelog names the change to where agents say a connector key goes', () => {
  // Located by the entries it follows, not by the section's name: the release
  // script renames "## Unreleased" to a version, and other entries may land
  // between, so it is checked for coming after both rather than straight after.
  const KEY_GOES = '- **Agents tell you where a connector key goes:** before, agents said `.rundock/mcp-secrets.json`, the file connector keys go in, does not travel with the workspace.'
    + ' Now they say it is kept out of git because setup adds `.rundock/` to `.gitignore`, but a synced folder such as OneDrive, iCloud or Dropbox copies it to every device the folder syncs to, so a key put there goes wherever the workspace goes.';
  test('one entry, worded exactly, under Fixed and after the permission-answers and setup-screen entries', () => {
    const lines = changelog.split(/\r?\n/);
    const at = lines.indexOf(KEY_GOES);
    assert.ok(at >= 0, 'the changelog has the entry, worded exactly');
    assert.strictEqual(lines.lastIndexOf(KEY_GOES), at, 'and has it once');
    for (const before of ['- **Agents can no longer change your permission answers or workspace settings:**', '- **The setup screen no longer freezes while it checks for Claude Code:**']) {
      const earlier = lines.findIndex((l) => l.startsWith(before));
      assert.ok(earlier >= 0 && earlier < at, `it comes after the entry starting ${before}`);
    }
    const heading = lines.slice(0, at).reverse().find((l) => l.startsWith('### ') || l.startsWith('## '));
    assert.strictEqual(heading, '### Fixed', 'under the Fixed heading');
  });
});

describe('SKILLS.md: only slugs are injected into the prompt', () => {
  // The claim: "Rundock injects a bare list of slugs into the agent's prompt
  // (`Skills: alpha, beta`) and nothing else: no description, no summary."
  //
  // This one matters because the doc builds advice on top of it. It tells
  // authors to open the body with a clear trigger sentence and to name the
  // skill so the slug alone carries a hint, BECAUSE the slug is all the model
  // sees when deciding whether to open it. If a description ever started
  // reaching the prompt, that advice would be wrong and nothing would say so.
  test('a skill name and description do not reach the roster line', () => {
    const roster = (() => {
      useWorkspace({ agents: standardTeam() });
      const prev = promptLib.wirePromptDeps({
        discoverSkills: () => [{
          slug: 'linkedin-hooks',
          name: 'LinkedIn Hook Generator',
          description: 'SENTINEL_DESCRIPTION_MUST_NOT_REACH_THE_PROMPT',
          assignedAgents: [{ id: 'content-lead' }],
        }],
      });
      try {
        return promptLib.buildTeamRoster('chief-of-staff');
      } finally {
        promptLib.wirePromptDeps(prev);
      }
    })();

    assert.match(roster, /Skills: linkedin-hooks/, 'the slug is injected');
    // The half nothing asserted before, and the half the doc's advice rests
    // on: authors are told the slug is all the model sees when deciding
    // whether to open a skill. If a description started arriving, that advice
    // would be wrong and nothing would say so.
    assert.doesNotMatch(roster, /SENTINEL_DESCRIPTION/, 'no description reaches the prompt');
    assert.doesNotMatch(roster, /LinkedIn Hook Generator/, 'no display name reaches the prompt');
  });

  test('the doc says it is pinned, and names this file', () => {
    assert.match(skillsDoc, /doc-claims\.test\.js/,
      'SKILLS.md must name the test that pins it, so the next editor moves both');
  });
});

// ---------------------------------------------------------------------------
// docs/ROUTINES.md: where a routine's output goes
// ---------------------------------------------------------------------------

describe('ROUTINES.md: the child\'s output is discarded, and its stderr kept only until the run ends', () => {
  // The claim: "The child's stdout is attached to the null device, and its
  // stderr to a file beside the run's record", read once when the child ends
  // and then removed.
  //
  // This one is load-bearing in a way the others are not: it is the claim that
  // says the hazard cannot happen. The page previously stated the opposite,
  // that the pipes were open but unread and that this was a deliberate choice,
  // and that sentence was true for as long as it took a routine to print
  // 160 KB, after which the routine hung and never ran again. Put 'pipe' back
  // in any slot and this sentence is false with nothing noticing: the
  // integration test would catch the hang, and nothing at all would catch the
  // prose drifting from the spawn.
  //
  // So both halves are read here. The configuration is taken from what the
  // scheduler REALLY passes to the spawn, by standing in for the spawn and
  // catching it, rather than from the shape of the source: a source-shape pin
  // can only say the words are still there, which is the half that was never
  // in doubt.
  const CLAUDE_KEY = require.resolve('../../lib/runtime/claude.js');
  const SCHEDULER_KEY = require.resolve('../../lib/scheduler.js');

  // What the scheduler asks of each spawn when it starts a routine, and what
  // was beside the run's record at that moment. `drive` stands in for each
  // child in turn: it is handed the arguments, the options and the stand-in
  // child, and may write to the child's stderr and end it.
  //
  // lib/scheduler.js destructures spawnClaude at load, so a copy required
  // after the export is swapped closes over the stand-in, and the swap is
  // undone before the shared instance the rest of the suite runs against can
  // see it. Same technique as test/unit/scheduler-lib.test.js, and the same
  // reason: a spawn dep on the wiring surface would be a seam in production
  // code that only tests would ever use.
  function whatTheSpawnIsAskedFor(agent = { id: 'runner', name: 'Runner' }, drive = () => {}) {
    const claude = require(CLAUDE_KEY);
    const realSpawn = claude.spawnClaude;
    const prevClaudeDeps = claude.wireClaudeRuntimeDeps({ getActualPort: () => 0 });
    const cached = require.cache[SCHEDULER_KEY];
    const spawns = [];
    let sched = null;
    let dir = null;
    claude.spawnClaude = (args, options) => {
      const runs = path.join(dir, '.rundock', 'runs');
      // A child that reports nothing unless `drive` makes it. One that is never
      // ended leaves its run held, which is why the workspace is this test's own.
      const child = new (require('node:events').EventEmitter)();
      spawns.push({ args, options, beside: fs.existsSync(runs) ? fs.readdirSync(runs) : [] });
      drive(spawns.length, { args, options, child });
      return child;
    };
    try {
      delete require.cache[SCHEDULER_KEY];
      sched = require(SCHEDULER_KEY);
      delete require.cache[SCHEDULER_KEY];
      sched.wireSchedulerDeps({ getWssClients: () => [] });
      dir = useWorkspace({ agents: standardTeam() });
      sched.executeRoutine(agent, { name: 'r', prompt: 'p' }, `${agent.id}:r`);
    } finally {
      claude.spawnClaude = realSpawn;
      claude.wireClaudeRuntimeDeps(prevClaudeDeps);
      if (cached) require.cache[SCHEDULER_KEY] = cached;
    }
    assert.ok(spawns.length, 'the scheduler reached the spawn, so there is a configuration to read');
    return { ...spawns[0], spawns, sched, dir };
  }

  test('the spawn discards stdout and gives stderr a file, never a pipe, which is what the page promises', () => {
    const { options, beside, sched } = whatTheSpawnIsAskedFor();
    const [stdin, stdout, stderr] = options.stdio;
    assert.strictEqual(stdin, 'ignore');
    assert.strictEqual(stdout, 'ignore', 'stdout is discarded: an unread pipe in ANY slot hangs the child');
    assert.strictEqual(typeof stderr, 'number', 'stderr is a file descriptor, which no reader has to drain');
    assert.ok(!options.stdio.includes('pipe'), 'and no slot is a pipe');
    const [run] = sched.runningRuns();
    assert.ok(beside.includes(`${run.id}.stderr`), 'the file is beside the run\'s record, named for the run');
    if (process.platform !== 'win32') {
      assert.strictEqual(fs.fstatSync(stderr).mode & 0o777, 0o600, 'and readable by its user alone');
    }
    assert.match(routinesDoc, /The file is created new, readable by your user alone, and never opened through a link or over a file already there\. Only its last 4 KB are kept/,
      'which the page says, with the bound');
    assert.match(routinesDoc, /The file is cut back, not capped as it is written/, 'and what the bound does not promise');

    // The page's half of the same claim. Read as the sentence a user meets,
    // not as a keyword, because "discarded" appears elsewhere on the page.
    assert.match(routinesDoc, /The child's stdout is attached to the null device, and its stderr to a file beside the run's record/,
      'ROUTINES.md must state what the spawn does, and it is this sentence that says it');
    assert.match(routinesDoc, /\*\*Rundock discards stdout, and keeps stderr in a file only until the run ends\.\*\*/,
      'and say it in the paragraph a reader looking for routine output would land on');
    assert.doesNotMatch(routinesDoc, /\*\*Rundock discards both\.\*\*/, 'the old sentence, which is no longer true, is gone');
  });

  test('the file is gone once the child has ended, as the page says', () => {
    const { dir } = whatTheSpawnIsAskedFor(undefined, (n, { child }) => setImmediate(() => child.emit('close', 0)));
    return new Promise(resolve => setImmediate(resolve)).then(() => new Promise(resolve => setImmediate(resolve))).then(() => {
      const left = fs.readdirSync(path.join(dir, '.rundock', 'runs')).filter(f => !f.endsWith('.json'));
      assert.deepStrictEqual(left, [], 'nothing but the record is left in the runs folder');
      assert.match(routinesDoc, /and removes it, whether the run finished, failed, crashed or never started/);
    });
  });

  test('the doc says it is pinned, and names this file', () => {
    // Named beside the claim itself rather than only once in the file, so an
    // editor rewriting this paragraph is told where its behaviour is asserted.
    const paragraph = routinesDoc.split('\n').find(l => l.includes('Rundock discards stdout, and keeps stderr in a file'));
    assert.ok(paragraph, 'the claim is in the page');
    assert.match(paragraph, /doc-claims\.test\.js/,
      'the paragraph making the claim must name the test that pins it, so the next editor moves both');
  });

  // The claim: "A routine loads its agent's file", and when Claude Code cannot
  // load it, the run goes ahead once as a plain session and its record says
  // so. Read off the spawns the scheduler really makes when the first child
  // says what Claude Code says and ends as Claude Code ends.
  test('a routine is started as its agent, and falls back once, with a notice, when Claude Code cannot load the file', async () => {
    const agent = { id: 'runner', name: 'Runner', fileName: 'runner.md', description: '' };
    const { spawns, sched } = whatTheSpawnIsAskedFor(agent, (n, { options, child }) => {
      if (n === 1) fs.writeSync(options.stdio[2], "--agent 'Runner' not found. Available agents: claude, Explore\n");
      setImmediate(() => child.emit('close', n === 1 ? 1 : 0));
    });
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(spawns.length, 2, 'the agent, then one plain session');
    const flag = (args) => (args.includes('--agent') ? args[args.indexOf('--agent') + 1] : null);
    assert.strictEqual(flag(spawns[0].args), 'Runner', 'started as the agent, by its name');
    assert.strictEqual(flag(spawns[1].args), null, 'then as a plain session');
    const [record] = sched.readRunRecords();
    assert.strictEqual(record.status, 'succeeded');
    assert.match(record.notice, /instructions and its tools: line were not applied/);
    assert.match(record.notice, /Claude Code said: --agent 'Runner' not found\./);
    assert.match(record.notice, /\.claude\/agents\/runner\.md/);
    const { describeRun, WITHOUT_AGENT_STATE } = require('../../public/run-detail-model.js');
    assert.strictEqual(describeRun(record).state.chip, WITHOUT_AGENT_STATE.chip);

    // And the line alone is not enough: naming another agent, it starts
    // nothing else.
    const other = whatTheSpawnIsAskedFor(agent, (n, { options, child }) => {
      fs.writeSync(options.stdio[2], "--agent 'Someone else' not found. Available agents: claude, Explore\n");
      setImmediate(() => child.emit('close', 1));
    });
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(other.spawns.length, 1, 'a refusal of another agent is not a refusal of this one');
    assert.strictEqual(other.sched.readRunRecords()[0].status, 'failed');

    const loads = routinesDoc.split('\n').find(l => l.includes("**A routine loads its agent's file.**"));
    assert.ok(loads, 'ROUTINES.md says what a routine loads');
    assert.match(loads, /its instructions, and any `tools:` line in it, apply to the routine/);
    const fallback = routinesDoc.split('\n').find(l => l.startsWith('**If Claude Code cannot load the agent file, the run goes ahead once without it, and its record says so.**'));
    assert.ok(fallback, 'and how it falls back');
    assert.match(fallback, /`--agent '<name>' not found`/, 'naming the line Claude Code writes, which is the line the scheduler recognizes');
    assert.ok(fallback.includes(`**${WITHOUT_AGENT_STATE.chip}**`), 'and the words the run screen shows');
    assert.match(fallback, /a `notice`/, 'and the field the record carries');
    assert.match(fallback, /at most once/);
    assert.match(fallback, /It falls back only when both hold: no session was started, and the line names this agent\./);
    assert.match(fallback, /If they load it, nothing is guessed: the run is recorded as failed, once, with the reason that Claude Code stopped before the session started and Rundock could not read why, and with no notice\./);
    assert.match(fallback, /If the file holds YAML those rules do not cover, or Rundock fails to read it, that is deliberately a failed run too, and not a fallback/);
    assert.match(fallback, /`claude --print --agent '<name>' "say hello"`, run in the workspace, answers `--agent '<name>' not found` when it cannot\./);
    assert.match(fallback, /doc-claims\.test\.js/, 'the paragraph names the test that pins it');
  });

  // The claim: every routine run is told that nobody is watching, in its
  // system prompt, in the words scripts/refusal-notice.js keeps beside the line
  // a refused step is given. Read off the arguments the scheduler really hands
  // the spawn, the same stand-in the stdio claim above is read through.
  test('every routine is told nobody is watching, in its system prompt, as the page says', () => {
    const { UNATTENDED_RUN, FAILED_LINE } = require('../../scripts/refusal-notice.js');
    const { args } = whatTheSpawnIsAskedFor();
    assert.strictEqual(args[args.indexOf('--append-system-prompt') + 1], UNATTENDED_RUN,
      'the line goes in the system prompt');
    assert.strictEqual(args[args.length - 1], 'p', 'and the routine prompt is sent as it was written');

    const paragraph = routinesDoc.split('\n').find(l => l.startsWith('**Every routine run is told that nobody is watching.**'));
    assert.ok(paragraph, 'ROUTINES.md says every routine run is told');
    assert.match(paragraph, /`--append-system-prompt`/);
    assert.match(paragraph, /On Codex it is the thread's developer instructions/);
    assert.match(paragraph, /The routine prompt itself is never changed/);
    assert.match(paragraph, /A conversation never gets it\./);
    assert.match(paragraph, /`scripts\/refusal-notice\.js`/);
    assert.ok(UNATTENDED_RUN.endsWith(FAILED_LINE), 'and both lines end on the same failure line, as it says');
    assert.match(paragraph, /doc-claims\.test\.js/, 'the paragraph names the test that pins it');
  });

  // The claim: a Claude Code routine is also told to change workspace files
  // with its file tools, word for word as the page quotes it, and a Codex
  // routine is not. The page quotes the sentence, so a rewording on either
  // side fails here. The Codex half is read through the real spawn path in
  // test/integration/routine-unattended-line.test.js.
  test('a Claude Code routine is told to use its file tools, and a Codex routine is not, as the page says', () => {
    const { UNATTENDED_RUN, UNATTENDED_RUN_CODEX, FAILED_LINE } = require('../../scripts/refusal-notice.js');
    const FILE_TOOLS = 'To create, change or copy a file in the workspace, use your file tools (Write and Edit) rather than the shell: a shell command that changes files can need an approval that nobody here can give.';
    const { args } = whatTheSpawnIsAskedFor();
    const line = args[args.indexOf('--append-system-prompt') + 1];
    assert.ok(line.includes(`Save the work in the workspace as you go. ${FILE_TOOLS} End your final message`),
      'the Claude Code line carries the sentence, straight after saving the work');
    assert.ok(!UNATTENDED_RUN_CODEX.includes(FILE_TOOLS), 'the Codex line does not');

    const paragraph = routinesDoc.split('\n').find(l => l.startsWith('**Every routine run is told that nobody is watching.**'));
    assert.ok(paragraph, 'ROUTINES.md says what every routine run is told');
    assert.ok(paragraph.includes(`A Claude Code routine's line also says, straight after the part about saving its work: "${FILE_TOOLS}"`),
      'the page quotes the sentence word for word, and says where it sits');
    assert.match(paragraph, /In Notes mode a shell command that changes files asks for approval/, 'and why it is said');
    assert.match(paragraph, /A Codex routine is not told this: its thread runs with approvals set to never, so nothing it runs asks, and its tools are not called Write and Edit\./,
      'and that Codex is not told it, and why');
    assert.ok(UNATTENDED_RUN.endsWith(FAILED_LINE) && UNATTENDED_RUN_CODEX.endsWith(FAILED_LINE),
      'both routine lines end on the same failure line');
    assert.match(paragraph, /both routine lines end on the same failure line it does\./, 'as it says');
  });
});

// ---------------------------------------------------------------------------
// docs/ROUTINES.md: what the permission-hook experiment found
// ---------------------------------------------------------------------------

describe('ROUTINES.md: the hook experiment reports the capture\'s own numbers', () => {
  // The claim names a runtime version, a call count and a list of tools. Those
  // are facts about an artefact in this repository, and they were copied into
  // the prose by hand: a re-capture moves the JSON and leaves the sentence
  // saying what used to be true, which is the quiet rot this file exists to
  // stop. The sentence beside it about the output being discarded is pinned to
  // the spawn; this one was pinned to nothing.
  //
  // So the sentence is COMPOSED here from the capture and asserted whole,
  // rather than matched loosely. A looser check would pass while the numbers
  // drifted, which is the failure being prevented.
  const captured = JSON.parse(fs.readFileSync(
    path.join(ROOT, 'scripts', 'transcript-truth', 'captured-transcript.json'), 'utf-8'));

  test('the version, the call count and the tools are the ones the capture recorded', () => {
    const hook = captured.permissionHook;
    assert.ok(hook && Array.isArray(hook.tools) && hook.tools.length > 1 && hook.calls > 1,
      'the capture carries the experiment, so there is something to pin the prose to');
    const tools = hook.tools.map(t => `\`${t}\``);
    const list = `${tools.slice(0, -1).join(', ')} and ${tools[tools.length - 1]}`;
    const sentence = `On Claude Code ${captured.runtimeVersion} the hook was consulted ${hook.calls} times, `
      + `about ${list}, including the write that then failed.`;
    assert.ok(routinesDoc.includes(sentence),
      `ROUTINES.md must state the capture's own numbers. Expected the sentence:\n  ${sentence}`);
  });

  test('the delegation limit is stated, because a delegating run reports no list at all', () => {
    // A user reading this page to find out what a run changed would otherwise
    // meet an empty answer with no explanation. The reason code is named so
    // the page and the record use the same word.
    assert.match(routinesDoc, /reports `delegated`/,
      'ROUTINES.md must name the reason a delegating run reports, so the page and the run record agree');
  });

  // The vocabulary is documented in one list on that page and written in one
  // file, and a word in either that is missing from the other is how a reader
  // ends up meeting a status the page told them could not happen. Read out of
  // the scheduler rather than named here, so a word added to the file with no
  // line on the page fails, and a line on the page for a word nothing writes
  // fails too.
  test('every status the scheduler can record is named on the page, and every one named is recorded', () => {
    const written = statusesTheSchedulerRecords();
    assert.ok(written.length >= 5, `sanity: only ${written.length} statuses were read out of the scheduler`);

    const listed = routinesDoc.match(/The routine's `status` \(([^)]*)\)/);
    assert.ok(listed, 'ROUTINES.md must list the statuses a routine can carry');
    const named = new Set([...listed[1].matchAll(/`(\w+)`/g)].map(m => m[1]));
    assert.deepStrictEqual([...named].sort(), written,
      'the statuses the scheduler records and the statuses the page names have to be the same set');
  });

  test('a run somebody stopped is described, and told apart from one that failed', () => {
    assert.match(routinesDoc, /reports `cancelled`/,
      'ROUTINES.md must name the word a stopped run reports, so the page and the run record agree');
    assert.match(routinesDoc, /runs again at its next slot/,
      'and must say the routine is released, because a routine that could be stopped and never ran '
      + 'again would be worse than one that could not be stopped');
  });

  test('a run that used the shell is said to be one, on the record and on the run screen', () => {
    // A shell write is not on the list, and the page used to stop there. The
    // record now says when the shell was used, under the field name the
    // scheduler writes, and the run screen says what that means for the list.
    assert.match(routinesDoc, /The record says when the run used the shell \(`usedShell: true`\), and the run screen says so under the list/,
      'ROUTINES.md must say the run screen tells you when a run used the shell');
    assert.ok(fs.readFileSync(path.join(ROOT, 'lib', 'scheduler.js'), 'utf-8').includes('{ usedShell: true }'),
      'the field the page names is the one the scheduler writes');
    assert.doesNotMatch(routinesDoc, /shell command is invisible/,
      'the page no longer says only that shell writes are invisible');
  });

  test('the word a restart-orphaned record reports is the routine state\'s own', () => {
    // The page and the two stores have to use ONE word here. A run cut off by
    // a restart is described in three places (the routine's status, the run's
    // record, and this page), and the whole point of the startup close is that
    // they agree.
    assert.match(routinesDoc, /the record reports `interrupted`/,
      'ROUTINES.md must name the word a record left open by a restart reports');
    assert.match(routinesDoc, /rather than reporting an empty list/,
      'and must keep saying that an unknown list is not an empty one, which is the distinction the record carries');
  });
});

// ---------------------------------------------------------------------------
// docs/ROUTINES.md: what an upgrade does to routines that already existed
// ---------------------------------------------------------------------------

describe('ROUTINES.md: an upgrade starts nothing, and rewrites no schedule', () => {
  const { normalizeRoutine, migrateAgentRoutines } = require('../../lib/agents/routines.js');

  // THE CLAIM, in the doc's own words: a routine whose block has no `enabled`
  // key reads as not enabled. Pinned behaviourally, by calling the reader,
  // because the sentence is the whole reason an upgrade does not start five
  // routines at once and a source-shape pin would only prove the words are
  // still on the page.
  test('a block with no enabled key reads as not enabled, as the page says', () => {
    assert.strictEqual(normalizeRoutine({ name: 'r', schedule: 'every day at 05:00' }).enabled, false);
    assert.match(routinesDoc, /A routine whose block has no `enabled` key reads as not enabled/,
      'ROUTINES.md must state what an upgrade does to a routine that predates the scheduler');
  });

  // And the other two rows of the same list, which are what stop the rule
  // being applied as a blanket switch-off.
  test('an enabled the file already carries is left alone in both directions', () => {
    assert.strictEqual(normalizeRoutine({ name: 'r', enabled: 'true' }).enabled, true);
    assert.strictEqual(normalizeRoutine({ name: 'r', enabled: 'false' }).enabled, false);
  });

  // The cron claim, which is the one a contributor is most likely to act on:
  // if migration DID rewrite schedules, somebody reading this page would go
  // looking for the translation and find none.
  test('migration leaves a cron schedule exactly as it was written', () => {
    const dir = useWorkspace({
      agents: {
        piper: [
          '---', 'name: piper', 'type: specialist', 'order: 1',
          'routines:',
          '  - name: cron-briefing',
          '    schedule: 0 5 * * *',
          '    prompt: Run it',
          '---', '', '# Piper', '',
        ].join('\n'),
      },
    });
    const file = path.join(dir, '.claude', 'agents', 'piper.md');
    const before = fs.readFileSync(file, 'utf-8');
    const after = migrateAgentRoutines(file, before, { owner: 'piper' });
    assert.match(after, /schedule: 0 5 \* \* \*/,
      'the migration rewrote a schedule, which this page promises it never does');
    assert.match(routinesDoc, /Migration never touches a `schedule`/,
      'ROUTINES.md must state what an upgrade does to a cron-scheduled routine');
    // And it is still held back, which is the other half of the same sentence.
    assert.match(after, /enabled: false/);
  });
});

// docs/ROUTINES.md: the catch-up window
// ---------------------------------------------------------------------------

describe('ROUTINES.md: same-day catch-up', () => {
  const { getNextRun } = require('../../lib/scheduler.js');

  // The claim: the catch-up window is the calendar day for daily routines and
  // the weekday for weekly ones. The scheduler fires anything still due today
  // on its next tick, because a past-due target deliberately STAYS today. The
  // previous behaviour rolled it to tomorrow, which meant a routine could only
  // fire in the single millisecond its time matched exactly.
  // Midnight, deliberately. An earlier attempt built the target from the wall
  // clock as "three hours ago" and returned early when that crossed midnight,
  // which meant the three tests below asserted NOTHING whenever the suite ran
  // between 00:00 and 02:59, while still reporting as passed. Continuous
  // integration runs at whatever time it runs.
  //
  // 00:00 has already passed on every day, at every hour, so the past-due case
  // is exercised on every run with no clock-dependent branch at all.
  const MIDNIGHT = 'every day at 00:00';
  const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

  test('a daily routine whose time passed earlier today is still due today', () => {
    const now = new Date();
    const next = getNextRun(MIDNIGHT, null);
    assert.ok(next, 'a past-due daily routine still has a next run');
    assert.strictEqual(next.toDateString(), now.toDateString(),
      'it stays TODAY rather than rolling to tomorrow, which is the catch-up');
    assert.ok(next <= now, 'and it is already due, so the next tick fires it');
  });

  test('a weekly routine on its own weekday behaves the same', () => {
    const now = new Date();
    const next = getNextRun(`every ${WEEKDAYS[now.getDay()]} at 00:00`, null);
    assert.ok(next, 'a past-due weekly routine on its weekday still has a next run');
    assert.strictEqual(next.toDateString(), now.toDateString());
    assert.ok(next <= now);
  });

  // A catch-up window without suppression is not a feature, it is a
  // double-fire. The two claims are pinned together because they are only
  // correct together.
  test('a routine that already ran today is suppressed rather than caught up', () => {
    // A run earlier TODAY, built from today's date rather than from an offset,
    // so it cannot drift into yesterday near midnight.
    const ranToday = new Date();
    ranToday.setHours(1, 0, 0, 0);
    assert.strictEqual(getNextRun(MIDNIGHT, ranToday.toISOString()), null,
      'having already run today, it is not due again');
  });

  test('the doc says it is pinned, and names this file', () => {
    assert.match(routinesDoc, /doc-claims\.test\.js/,
      'ROUTINES.md must name the test that pins it, so the next editor moves both');
  });

  test('the doc does not also claim there is no catch-up', () => {
    // It did, in the same document that described the window, for weeks. That
    // contradiction is what this card was written to catch, so it is pinned
    // rather than merely corrected.
    assert.doesNotMatch(routinesDoc, /There is no catch-up/i,
      'ROUTINES.md must not contradict the catch-up window it documents');
  });
});

// ---------------------------------------------------------------------------
// docs/ROUTINES.md: the run guard, said by time
// ---------------------------------------------------------------------------

describe('ROUTINES.md: the run guard holds a slot by time, not by hour', () => {
  const { getNextRun, wireSchedulerDeps } = require('../../lib/scheduler.js');
  // The paragraph that says what the guard does, found by its first words.
  const paragraph = routinesDoc.split('\n').find(line => line.startsWith('Each routine has a `lastRun` guard.')) || '';

  // The claim, asked of getNextRun at a fixed instant rather than the wall
  // clock, so it says the same thing whenever the suite runs. Friday 3 July
  // 2026, built from local components.
  const friday = (hour, minute) => new Date(2026, 6, 3, hour, minute);
  function askedAt(now, schedule, lastRun) {
    const previous = wireSchedulerDeps({ now: () => now });
    try {
      return getNextRun(schedule, lastRun.toISOString());
    } finally {
      wireSchedulerDeps(previous);
    }
  }

  test('the doc states the guard by time and says what a later time on the same day does', () => {
    assert.match(paragraph, /Daily and weekly routines do not re-fire once they have run at or after their scheduled time in that period/,
      'ROUTINES.md must state the guard by time');
    assert.match(paragraph, /Moving one to a later time on a day it has already run makes it run again at the new time, including a later time that has already gone/,
      'ROUTINES.md must say what a move to a later time on the same day does');
    assert.match(paragraph, /A run still going at the new time counts for it/);
    assert.doesNotMatch(paragraph, /scheduled hour|same weekday/,
      'ROUTINES.md must not keep the rule by hour, or by weekday alone, beside it');
  });

  for (const schedule of ['every day at 20:30', 'every friday at 20:30']) {
    test(`a run stamped at 20:03 does not hold a 20:30 slot: ${schedule}`, () => {
      assert.deepStrictEqual(askedAt(friday(20, 30), schedule, friday(20, 3)), friday(20, 30),
        'moved to 20:30 after a run at 20:01, it runs at 20:30');
    });

    test(`a run stamped at 20:31 holds the 20:30 slot: ${schedule}`, () => {
      assert.strictEqual(askedAt(friday(20, 45), schedule, friday(20, 31)), null,
        'having run at 20:30, it does not re-fire that day');
    });
  }
});

// ---------------------------------------------------------------------------
// docs/ROUTINES.md: a monthly schedule, and its window
// ---------------------------------------------------------------------------

describe('ROUTINES.md: a monthly routine runs once a month and catches up within it', () => {
  const { getNextRun, wireSchedulerDeps } = require('../../lib/scheduler.js');
  const section = (heading) => {
    const start = routinesDoc.indexOf(`\n## ${heading}\n`);
    const end = routinesDoc.indexOf('\n## ', start + 1);
    return start === -1 ? '' : routinesDoc.slice(start, end === -1 ? undefined : end);
  };
  const format = section('Schedule format');
  const behaviour = section('Scheduler behaviour');

  // Asked at fixed instants in October 2026, built from local components.
  const october = (day, hour, minute = 0) => new Date(2026, 9, day, hour, minute);
  function askedAt(now, schedule, lastRun) {
    const previous = wireSchedulerDeps({ now: () => now });
    try {
      return getNextRun(schedule, lastRun ? lastRun.toISOString() : null);
    } finally {
      wireSchedulerDeps(previous);
    }
  }
  const DAY_15 = 'on day 15 of every month at 09:00';

  test('the format table gives both monthly forms, and says why 29 to 31 are refused', () => {
    assert.match(format, /\| `on day N of every month at HH:MM` \|.*N is a day from 1 to 28/,
      'ROUTINES.md must give the day-of-month form with its range');
    assert.match(format, /\| `on the last day of every month at HH:MM` \|/, 'and the last-day form');
    assert.match(format, /Days 29, 30 and 31 are refused, because they are not in every month, and Rundock will not move a slot to another date/,
      'and why the days some months lack are refused');
  });

  test('both forms parse, and day 31 does not', () => {
    assert.ok(askedAt(october(1, 8), DAY_15, null), 'the day-of-month form is read');
    assert.ok(askedAt(october(1, 8), 'on the last day of every month at 18:00', null), 'and the last-day form');
    assert.strictEqual(askedAt(october(1, 8), 'on day 31 of every month at 09:00', null), null, 'day 31 is not');
  });

  test('the catch-up section gives the monthly window, and what is never owed', () => {
    assert.match(behaviour, /A monthly routine catches up within its month\./);
    assert.match(behaviour, /runs once, at the first tick Rundock is open later in the same month, and its row marks the run as late/);
    assert.match(behaviour, /If the month ends first, it does not run, and the slot is recorded as missed/);
    assert.match(behaviour, /not owed at all if it passed before the routine existed, while it was paused or switched off, or before its plan was approved/);
    assert.match(behaviour, /A monthly routine does not re-fire once it has run at or after its scheduled time in that month/,
      'and the guard sentence covers the monthly period');
  });

  // What a late monthly run carries is its record's dueAt, and its row marks it
  // late, naming when it was due.
  test('the catch-up section says the record carries dueAt, and the row marks a late run', () => {
    assert.match(behaviour, /Its run record names the slot it was due at, in a `dueAt` field, on every scheduled run/);
    assert.match(behaviour, /its row marks the run as late, naming when it was due/);
  });

  test('a slot earlier this month is still due', () => {
    assert.deepStrictEqual(askedAt(october(20, 10), DAY_15, null), october(15, 9),
      'on the 20th, the 15th is still owed and the next tick fires it');
  });

  test("last month's slot is not", () => {
    const next = askedAt(october(2, 10), DAY_15, null);
    assert.deepStrictEqual(next, october(15, 9), "on 2 October, the next run is this month's, not September's");
  });

  test('one that ran this month is suppressed', () => {
    assert.strictEqual(askedAt(october(25, 10), DAY_15, october(20, 10, 5)), null,
      'having caught up on the 20th, it is not due again that month');
  });

  // The row's word for a late run is the model's own lead, read off it, so the
  // page and the row cannot part company on it.
  test('the page calls a late run what the row calls it', () => {
    const { OUTCOMES, CATCH_UP_AFTER_MS } = require('../../public/routines-model.js');
    const lead = OUTCOMES['caught-up'].lead;
    assert.strictEqual(lead, 'Ran late');
    assert.match(routinesDoc, /The row's on-time, ran-late and missed verdicts are computed from scheduled runs only/,
      'the verdict words follow the row');
    assert.ok(behaviour.includes(`its row then leads with **${lead}**, naming when it started and when it was due`),
      'and so does the description of a late run');
    assert.match(behaviour, new RegExp(`A run counts as late from ${CATCH_UP_AFTER_MS / 60000} minutes after its slot\\.`));
    assert.doesNotMatch(routinesDoc, /caught-up verdict|Caught up:/, 'the old word is gone from the page');
  });

  test('the page no longer says there are only two forms, or a run once per day or week', () => {
    assert.doesNotMatch(routinesDoc, /only two patterns|the two forms that work|both forms that work|two accepted forms|once per day or week/,
      'every sentence that counted two forms follows the change');
  });
});

// ---------------------------------------------------------------------------
// docs/ROUTINES.md: a routine on a set of days
// ---------------------------------------------------------------------------

describe('ROUTINES.md: a routine on a set of days', () => {
  const { getNextRun, parseSchedule, wireSchedulerDeps } = require('../../lib/scheduler.js');
  const editor = require('../../public/routine-editor-model.js');
  const section = (heading) => {
    const start = routinesDoc.indexOf(`\n## ${heading}\n`);
    const end = routinesDoc.indexOf('\n## ', start + 1);
    return start === -1 ? '' : routinesDoc.slice(start, end === -1 ? undefined : end);
  };
  const format = section('Schedule format');
  const behaviour = section('Scheduler behaviour');

  test('the format table gives the weekday form and the list form, and the examples parse', () => {
    assert.match(format, /\| Every weekday \| `every weekday at HH:MM` \| Monday to Friday\./);
    assert.match(format, /\| A list of days \| `every <day>, <day> and <day> at HH:MM` \| Full day names, in any order, joined by commas and a final `and`/);
    for (const schedule of ['every weekday at 08:30', 'every monday, wednesday and friday at 18:00',
      'every saturday and sunday at 10:00', 'every monday, wednesday and sunday at 09:00']) {
      assert.ok(format.includes(schedule), `the format section no longer gives ${schedule}`);
      assert.ok(parseSchedule(schedule), `${schedule} is given as working and does not parse`);
    }
    for (const schedule of ['every mon and fri at 18:00', 'every monday, friday at 18:00']) {
      assert.ok(format.includes(`schedule: ${schedule}`), `the format section no longer warns about ${schedule}`);
      assert.strictEqual(parseSchedule(schedule), null, `${schedule} is given as never firing and parses`);
    }
  });

  // The page says the catch-up in the editor's own words, read off the model,
  // so the two cannot say it differently.
  test('the page says the catch-up as the editor does, and no longer as "the same day"', () => {
    const said = editor.WORKSPACE_CAVEAT.slice(editor.WORKSPACE_CAVEAT.lastIndexOf('A missed slot'));
    assert.strictEqual(said, 'A missed slot is caught up if Rundock is open again that day.');
    assert.ok(behaviour.includes(said), 'the catch-up sentence is the editor\'s');
    assert.doesNotMatch(routinesDoc, /caught up the same day/);
  });

  test('the page never mentions public holidays', () => {
    assert.doesNotMatch(routinesDoc, /holiday/i);
  });

  // Asked at fixed instants in November 2026, built from local components.
  // 6 November is a Friday.
  const november = (day, hour, minute = 0) => new Date(2026, 10, day, hour, minute);
  function askedAt(now, schedule) {
    const previous = wireSchedulerDeps({ now: () => now });
    try {
      return getNextRun(schedule, null);
    } finally {
      wireSchedulerDeps(previous);
    }
  }

  test('the catch-up section says what a set of days does on a day it leaves out, and it does', () => {
    assert.match(behaviour, /A routine on a set of days catches up on each chosen day, as a weekly one does\./);
    assert.match(behaviour, /A day the set leaves out has no slot: the routine does not run that day, catches nothing up on it, and the day is never recorded as missed\./);
    assert.match(behaviour, /closed through Friday's slot and opened on Saturday does not run on Saturday: its row says Friday's slot was missed, and names Monday as the next run/);
    assert.deepStrictEqual(askedAt(november(6, 14), 'every weekday at 09:00'), november(6, 9),
      'on Friday afternoon, Friday\'s slot is still owed');
    assert.deepStrictEqual(askedAt(november(7, 10), 'every weekday at 09:00'), november(9, 9),
      'on Saturday, the next is Monday\'s');
  });
});

// ---------------------------------------------------------------------------
// docs/ROUTINES.md: where a routine actually runs
//
// The page RECOMMENDS keeping Rundock on a VPS with the workspace synced. Two
// things follow from that recommendation and neither used to be said: a second
// live instance fires every routine again, and the always-on machine serves
// the one workspace it has open and none of the others.
//
// THE FIRST OF THOSE WAS ONCE DESCRIBED WRONGLY HERE, which is why it is
// pinned to the mechanism rather than to its consequence. The page used to say
// the outcome depended on whether the reader's sync tool carried `.rundock/`.
// It does not: the guard the tick reads is an in-memory copy, filled once when
// an instance starts and written back in full after each of that instance's
// own runs, and nothing on the tick path reads the file again. A page that
// warns a user about a mechanism it has described wrongly is worse than one
// that stays silent, so the claim and the mechanism are asserted together.

describe('ROUTINES.md: where a routine actually runs', () => {
  const { scaffoldWorkspace } = require('../../lib/workspace/scaffold.js');
  const scheduler = require('../../lib/scheduler.js');
  const { agentFile } = require('../helpers/workspace.js');

  const KEY = 'nightly:briefing';
  const SCHEDULE = 'every day at 07:00';
  // Half past nine on a Thursday, built from local components so the pair of
  // instants below describes the code rather than the machine.
  const NOW = new Date(2026, 7, 20, 9, 30);
  const RAN_AT = new Date(2026, 7, 20, 7, 0, 40);

  /** Run `fn` with the scheduler's clock held still. */
  function atNow(fn) {
    const previous = scheduler.wireSchedulerDeps({ now: () => NOW });
    try { return fn(); } finally { scheduler.wireSchedulerDeps(previous); }
  }

  // THE MECHANISM, NAMED FOR WHAT IT CHECKS AND NOTHING MORE.
  //
  // This asserts one link in the chain: that writing the shared file does not
  // put anything into the object the tick decides with. It does NOT tick, so
  // it cannot on its own prove that the tick path never reloads. The test that
  // proves that is 'two instances on one workspace both fire the routine,
  // sharing one state file' in test/unit/scheduler-lib.test.js, which ticks
  // both instances and watches both spawn. An earlier version of this test
  // claimed the tick-path conclusion while checking only the link below, so it
  // would have passed unchanged against a scheduler that re-read the file on
  // every pass.
  //
  // Kept beside the doc claims rather than folded into that file because it is
  // the link the PAGE's wording rests on: the page says the guard is filled at
  // start and on a workspace switch and not otherwise, and this is the "not
  // otherwise".
  test('writing the shared file puts nothing into the object the tick decides with', () => {
    const dir = useWorkspace({});
    atNow(() => {
      // This instance starts. Nothing has run, so its copy is empty.
      srv.loadRoutineState();
      assert.strictEqual(srv.routineState[KEY], undefined, 'sanity: this instance knows of no run');

      // The other instance, sharing this very folder, records one. Written
      // whole, which is how saveRoutineState writes it.
      fs.mkdirSync(path.join(dir, '.rundock'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.rundock', 'routine-state.json'),
        JSON.stringify({ [KEY]: { lastRun: RAN_AT.toISOString(), status: 'completed', duration: 40 } }));

      assert.strictEqual(srv.routineState[KEY], undefined,
        'the file changed under a running instance and the loaded copy moved with it');

      const state = srv.routineState[KEY];
      assert.notStrictEqual(srv.getNextRun(SCHEDULE, state && state.lastRun), null,
        'so this instance still has a run due');
      assert.strictEqual(srv.getNextRun(SCHEDULE, RAN_AT.toISOString()), null,
        'and the recorded run WOULD have suppressed it, so it is the not-reading and not the schedule that decides');
    });
  });

  // THE OTHER HALF OF THE PAGE'S WORDING, WHICH IS AN ABSENCE.
  //
  // The page says an instance fires whether or not the state file reached it.
  // That rests on nothing outside loadRoutineState ever reading the file: a
  // watcher on .rundock/ would reload it as a synced copy arrived and the
  // sentence would stop being true without a line of the scheduler changing.
  //
  // ASSERTED AGAINST THE SOURCE BECAUSE THE CLAIM IS THAT NOTHING EXISTS, and
  // a behavioural test can only ever show that one particular thing did not
  // happen. Read at the time of writing: the file is named in lib/scheduler.js
  // in comments, in one read inside loadRoutineState, in one write inside the
  // save, and in one read of a workspace that is NOT open, for a run of it that
  // ends with no state carried. That last read fills only the state carried for
  // that workspace, which the tick never decides with. No watcher anywhere in
  // the server names the file.
  test('nothing but the load ever reads the open workspace\'s state file', () => {
    const scheduler = fs.readFileSync(path.join(ROOT, 'lib', 'scheduler.js'), 'utf-8');
    // Code lines only: a comment naming the file is prose, not a reader.
    const touches = scheduler.split('\n')
      .filter(line => line.includes('routine-state.json') && !line.trim().startsWith('//'));
    assert.strictEqual(touches.length, 3,
      `the state file is named in ${touches.length} code lines, not the read, the write and the read for a workspace not open:\n${touches.join('\n')}`);

    // And each sits in the one function it belongs to, so none can be reached
    // except by loading the state, saving it, or building a closed workspace's.
    const between = (from, to) => scheduler.slice(scheduler.indexOf(from), scheduler.indexOf(to));
    const load = between('function loadRoutineState()', 'function saveRoutineState()');
    const save = between('function saveRoutineState()', '// ===== SLOTS THAT PASSED UNSERVED =====');
    assert.match(load, /readFileSync[\s\S]{0,80}routine-state\.json|routine-state\.json[\s\S]{0,80}readFileSync/,
      'the only read of the open workspace\'s file is inside the load, which runs at boot and on a workspace switch');
    assert.match(save, /routine-state\.json/, 'and the only write is inside the save');
    const built = between('function stateInItsFile(', '// ===== RUN RECORDS =====');
    assert.match(built, /routine-state\.json[\s\S]{0,80}readFileSync/, 'the other read builds the state of a workspace');
    const routed = between('function statesFor(', 'function stateInItsFile(');
    assert.match(routed,
      /if \(workspace === getWorkspace\(\)\) return routineState;\n\s*if \(!carriedStates\.has\(workspace\)\) carriedStates\.set\(workspace, stateInItsFile\(workspace\)\);/,
      'only one that is not open, into the state carried for it, never into the one the tick reads');
    assert.strictEqual(scheduler.split('stateInItsFile(').length, 3, 'and it is built there and nowhere else');
    // And nothing watches the folder it lives in.
    for (const file of ['lib/scheduler.js', 'server.js']) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf-8');
      assert.doesNotMatch(src, /fs\.watch\s*\(|fs\.watchFile\s*\(/,
        `${file} watches files, so a synced state file could arrive and be reloaded`);
    }
  });

  test('a workspace shared through git does not carry the guard file at all', () => {
    // The aside the page makes about git specifically, checked against the real
    // tool rather than by reading the scaffold.
    const dir = makeWorkspace({});
    scaffoldWorkspace(dir);
    const gitignore = fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8');
    assert.match(gitignore, /^\.rundock\/$/m,
      'the scaffold must ignore the state folder, which is what makes the git aside true');
  });

  // THE GIT HALF OF WHAT EVERY AGENT SAYS. Agents tell the person the
  // connector secrets file is kept out of git because setup adds .rundock/ to
  // .gitignore. Checked against setup itself, on a workspace that had no
  // .gitignore, and against the prompt the default agent gets there.
  test('setup keeps the connector secrets file out of git, as every agent is told it does', () => {
    // The default agent is made from CLAUDE.md, so the workspace has one. It
    // has no .gitignore until setup writes it.
    const dir = makeWorkspace({ claudeMd: '# Alpha\n' });
    const gitignorePath = path.join(dir, '.gitignore');
    assert.strictEqual(fs.existsSync(gitignorePath), false, 'sanity: the workspace starts with no .gitignore');
    scaffoldWorkspace(dir);
    assert.ok(fs.existsSync(gitignorePath), 'setup writes a .gitignore');
    const gitignore = fs.readFileSync(gitignorePath, 'utf-8');
    assert.ok(gitignore.split(/\r?\n/).includes('.rundock/'), 'setup writes a .gitignore line that is exactly .rundock/');
    srv.setWorkspace(dir);
    srv.invalidateAgentCache();
    const agent = srv.discoverAgents().find(a => a.id === 'default');
    assert.ok(agent, 'the default agent is on the roster');
    assert.ok(srv.buildSystemPrompt(agent).includes('It is kept out of git because setup adds .rundock/ to .gitignore'),
      'the default agent is told the secrets file is kept out of git, by the step that just ran');
  });

  // ONE SCHEDULER, ONE WORKSPACE. The tick re-discovers agents each pass, and
  // discovery reads whichever workspace is open, so a routine in any other
  // workspace is never even considered.
  test('the roster a tick works from holds the open workspace and nothing else', () => {
    const routines = [{ name: 'briefing', schedule: SCHEDULE, prompt: 'p', enabled: true }];
    const here = useWorkspace({ agents: { nightly: agentFile({ name: 'nightly', type: 'specialist', order: 1, routines }) } });
    const elsewhere = makeWorkspace({ agents: { wren: agentFile({ name: 'wren', type: 'specialist', order: 1, routines }) } });
    assert.notStrictEqual(here, elsewhere, 'sanity: two workspaces');

    srv.invalidateAgentCache();
    const names = srv.discoverAgents().filter(a => a.routines && a.routines.length).map(a => a.id);
    assert.deepStrictEqual(names, ['nightly'],
      "the other workspace's routine is not on the roster, so no tick can reach it");
  });

  test('the always-on section says what a second live instance does, and what to do instead', () => {
    // Placement is half the claim. Stated only in the reference section, it
    // would be absent from the section a reader acts on.
    const alwaysOn = routinesDoc.slice(routinesDoc.indexOf('## Always-on routines'));
    assert.ok(alwaysOn.length > 0, 'sanity: the always-on section exists');
    assert.match(alwaysOn, /runs twice/,
      'the always-on section must say what two live instances do');
    assert.match(alwaysOn, /Four machines, four runs/,
      'and what happens at more than two');
    assert.match(alwaysOn, /viewers/,
      'and it must name the remedy rather than only the hazard');
    assert.match(alwaysOn, /one machine|one server ticking/i,
      'which is that one machine runs the routines');
  });

  // The claim is scoped, and the scope is the half that makes it true. An
  // instance started or switched after a synced file lands DOES read it. The
  // page must not promise that no sequence can ever avoid the double run.
  test('the always-on section scopes the claim to instances that are both already up', () => {
    const alwaysOn = routinesDoc.slice(routinesDoc.indexOf('## Always-on routines'));
    assert.match(alwaysOn, /already running|already up/i,
      'the page must say which case the claim covers');
    assert.match(alwaysOn, /does read that file|is held for that slot/i,
      'and must not leave a reader thinking a restart ignores the file too');
  });

  test('the always-on section does not blame the sync tool for the double fire', () => {
    // The exact sentence that was wrong, and the class of sentence that would
    // be wrong again. The mechanism is above; this is the page agreeing with it.
    const alwaysOn = routinesDoc.slice(routinesDoc.indexOf('## Always-on routines'));
    assert.doesNotMatch(alwaysOn, /depends on whether your sync tool/i,
      'the outcome does not depend on the sync tool, and the page must not say it does');
    assert.match(alwaysOn, /does not change that|whether or not/i,
      'the page must say plainly that the sync tool is not the variable');
    assert.match(alwaysOn, /in-memory|memory/i,
      'and name the reason, which is the copy the tick actually reads');
  });

  test('the always-on section says the machine serves one workspace', () => {
    const alwaysOn = routinesDoc.slice(routinesDoc.indexOf('## Always-on routines'));
    assert.match(alwaysOn, /workspace it has open, not of every workspace/i,
      'a machine running Rundock for one workspace is not running another workspace\'s routines');
  });

  test('the page gives the reason for serving only the open workspace', () => {
    // A contributor meeting this behaviour must find why rather than reading it
    // as an oversight and widening it.
    const behaviour = routinesDoc.slice(
      routinesDoc.indexOf('### Routines run for the workspace that is open'),
      routinesDoc.indexOf('## Always-on routines'),
    );
    assert.ok(behaviour.length > 0, 'sanity: the section exists');
    assert.match(behaviour, /consent/i, 'the reason is named');
    assert.match(behaviour, /have not opened|not looking at/i,
      'and said in terms of what running from a closed workspace would do');
    assert.match(behaviour, /What would change it/i,
      'and what would overturn it is stated, so the decision is revisitable rather than fixed');
  });
});

// docs/ROUTINES.md: the switch that turns routines off on one computer. Each
// claim the page makes is bound to the code that keeps it: the words to the
// model's own, the record to the store, and where the check sits to the tick.
describe('ROUTINES.md: turning routines off on one computer', () => {
  const here = require('../../lib/agents/routines-here.js');
  const routinesModel = require('../../public/routines-model.js');
  const editorModel = require('../../public/routine-editor-model.js');
  const schedulerSrc = fs.readFileSync(path.join(ROOT, 'lib', 'scheduler.js'), 'utf-8');
  const section = (() => {
    const start = routinesDoc.indexOf('\n### Turning routines off on one computer\n');
    const end = routinesDoc.indexOf('\n## ', start + 1);
    return start === -1 ? '' : routinesDoc.slice(start, end);
  })();
  const between = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));

  /** Run `fn` against a record of its own, so the checkout's is never touched. */
  function withRecord(fn) {
    const previous = here.storePath();
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'doc-routines-here-'));
    here.configureRoutinesHere(path.join(dir, 'routines-here.json'));
    try { return fn(dir); } finally {
      here.configureRoutinesHere(previous);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  test('the page names the switch and its words as the list draws them', () => {
    assert.ok(section.length > 0, 'the page has no section on turning routines off on one computer');
    assert.ok(section.includes(`**${routinesModel.HERE.label}**`), 'the switch is named in other words than its label');
    assert.ok(section.includes(`**${routinesModel.HERE.row}**`), 'the row\'s words are not the model\'s');
    assert.ok(section.includes('**Paused**'), 'and a paused routine still says Paused');
    assert.match(section, /It sits under the Routines header whether or not the workspace has routines yet/);
    assert.match(section, /a routine nobody has turned on still offers \*\*Turn on\*\*, because that writes the agent file every computer reads/);
    // The empty pane draws the switch the list does, and Turn on is offered
    // whatever the switch says.
    const viewSrc = fs.readFileSync(path.join(ROOT, 'public', 'views', 'routines.js'), 'utf-8');
    assert.match(between(viewSrc, 'function emptyHtml()', 'function confirmHtml('), /headerHtml\(null, null, hereHtml\(\)\)/,
      'the empty pane draws no switch');
    const offer = { enabled: false, refusal: 'enabled', schedule: 'every day at 07:00', prompt: 'p', workspace: '/w/a',
      servingWorkspace: '/w/a', nextRun: '2026-10-07T06:00:00.000Z', now: '2026-10-06T08:00:00.000Z' };
    assert.deepStrictEqual(!!routinesModel.enableOffer({ ...offer, offHere: true }), !!routinesModel.enableOffer(offer),
      'Turn on is offered differently while routines are off here');
    assert.ok(routinesModel.enableOffer(offer), 'sanity: the routine is offered Turn on');
  });

  test('it covers this workspace on this computer, is kept outside every workspace, and does not sync', () => {
    assert.match(section, /turns routines off for this workspace on this computer only, and it does not sync/);
    assert.match(section, /outside every workspace, beside the record of where routine approvals were given, keyed by the workspace's path on this computer/);
    assert.match(section, /It is on until you turn it off\. A workspace moved to a new path starts on/);
    withRecord((dir) => {
      const a = path.join(dir, 'a');
      const b = path.join(dir, 'b');
      fs.mkdirSync(a);
      fs.mkdirSync(b);
      assert.strictEqual(here.offHere(a), false, 'on is not the default');
      here.setOffHere(a, true);
      assert.strictEqual(here.offHere(b), false, 'another workspace on this computer was turned off');
      assert.deepStrictEqual(fs.readdirSync(a), [], 'something was written into the workspace');
    });
  });

  test('while off, nothing runs on a schedule, and Run now still does', () => {
    assert.match(section, /While it is off, this computer starts no routine of that workspace on a schedule/);
    assert.match(section, /It takes effect at the next tick, with no restart/);
    assert.match(section, /not recorded as missed and is not owed as a catch-up/);
    assert.match(section, /Run now still works while it is off/);
    assert.match(section, /its record says `trigger: manual`/);
    // The check reads the record on every tick, inside the tick, and the
    // pressed path does not pass through it.
    const tick = between(schedulerSrc, 'function startScheduler()', 'function stopScheduler()');
    assert.match(tick, /routinesHere\.offHere\(getWorkspace\(\)\)/, 'the tick does not read the record');
    assert.match(tick, /if \(offHere\) continue;/, 'the tick does not stop a due routine while off');
    const pressed = between(schedulerSrc, 'function runRoutineNow(', 'function recordFailedStart(');
    assert.doesNotMatch(pressed, /offHere/, 'Run now is held back by the switch');
    assert.match(pressed, /'manual'\)/, 'and a pressed run is still marked manual');
  });

  test('turning it back on is turning a routine on', () => {
    assert.match(section, /Turning it back on is turning a routine on/);
    assert.match(section, /A daily or weekly routine whose time has already gone today runs shortly after/);
    assert.match(section, /A monthly routine carries nothing across the time it was off/);
    assert.match(section, /Nothing that passed while it was off shows as missed/);
  });

  test('a record that cannot be read reads on, and a failed save changes nothing', () => {
    assert.match(section, /set aside under a dated name beside it, as the scheduler's state files are, and the switch reads on/);
    assert.match(section, /set aside the same way before the next change is written in its place, so the entries it holds for other workspaces are never written over; if it cannot be set aside, the change is not saved/);
    assert.match(section, /the record is left as it was, the switch stays where it was, and a short line under it says the change did not happen, until it is pressed again or a change made in another window arrives/);
    withRecord((dir) => {
      const a = path.join(dir, 'a');
      fs.mkdirSync(a);
      fs.writeFileSync(here.storePath(), '{ not json');
      const error = console.error;
      console.error = () => {};
      try { assert.strictEqual(here.offHere(a), false, 'a record nobody can read turned routines off'); } finally { console.error = error; }
      // A record of the wrong shape reads on, and is kept rather than written over.
      const held = JSON.stringify({ workspaces: [] });
      fs.writeFileSync(here.storePath(), held);
      console.error = () => {};
      try {
        assert.strictEqual(here.offHere(a), false);
        here.setOffHere(a, true);
      } finally { console.error = error; }
      const kept = fs.readdirSync(dir).filter(n => n.startsWith('routines-here.json.unparsed-'));
      assert.ok(kept.some(n => fs.readFileSync(path.join(dir, n), 'utf-8') === held), 'the record was written over');
    });
  });

  test('no sentence says a routine runs on the machine it was made on', () => {
    const untrue = /runs? on the machine (it was|they were) made on/i;
    assert.doesNotMatch(routinesDoc, untrue);
    assert.doesNotMatch(editorModel.RUN_ON_CAVEAT, untrue);
    assert.match(routinesDoc, /unless routines are off on one of them/,
      'the always-on section does not name the switch as the way to run them on one computer');
  });
});

// docs/ROUTINES.md: running a routine now, and the two paused states.
// Bound to the code's own words and lists, never to a sentence of the page:
// a sentence rewritten for clarity moves nothing here.

describe('ROUTINES.md: running a routine now, and consent as change-consent', () => {
  const scheduler = require('../../lib/scheduler.js');
  const model = require('../../public/routines-model.js');
  const runDetail = require('../../public/run-detail-model.js');
  const section = routinesDoc.slice(
    routinesDoc.indexOf('### Running a routine now'),
    routinesDoc.indexOf('### Routines run for the workspace that is open'),
  );

  test('the section exists and names the control the row draws', () => {
    assert.ok(section.length > 0, 'ROUTINES.md must carry the running-now section');
    assert.match(section, /Run/, 'and name the control');
    assert.match(section, /disabled/i, 'and say the control is disabled while a run is in flight');
    assert.strictEqual(model.runControl({ running: { trigger: 'manual' } }).disabled, true);
    assert.strictEqual(model.runControl({ paused: true, refusal: 'paused' }).disabled, false, 'and nothing but a run in flight disables it');
  });

  test('the refusals the page describes are exactly the ones the scheduler declares, and the tick\'s three consents are not among them', () => {
    const phrases = { runOn: /run target/, prompt: /no prompt/, running: /already going|already running/ };
    assert.deepStrictEqual(Object.keys(phrases).sort(), scheduler.MANUAL_RUN_REFUSALS.slice().sort(),
      'a refusal the scheduler grows needs a phrase here and on the page');
    for (const [word, phrase] of Object.entries(phrases)) assert.match(section, phrase, `the page must describe the "${word}" refusal`);
    const ok = { runOn: 'local', prompt: 'go', enabled: true };
    for (const held of [{ paused: true }, { enabled: false }, { planApprovedHash: 'pending' }]) {
      assert.strictEqual(scheduler.manualRunRefusal({ ...ok, ...held }, 'k'), null, 'a press ignores what only holds the tick');
    }
    assert.match(section, /unattended/, 'and the page gives the reason: those three are consent to run unattended');
  });

  test('the record words the page names are the ones the run-detail model reads, absence included', () => {
    assert.match(section, /`trigger`/, 'the page names the field');
    for (const word of ['manual', 'scheduled']) {
      assert.match(section, new RegExp('`' + word + '`'), `and the "${word}" value`);
      assert.strictEqual(runDetail.triggerOf({ trigger: word }), word);
    }
    assert.strictEqual(runDetail.triggerOf({}), 'scheduled', 'a record with no field reads as scheduled, as the page says');
    assert.ok(section.includes(model.RUNNING_WORDS.manual) && section.includes(model.RUNNING_WORDS.scheduled),
      'the page carries the row\'s own words for a run in flight, from the model');
  });

  test('a manual run moves no schedule: the page says so, and the scheduler\'s own answers are the same before, during and after', () => {
    assert.match(section, /moves no schedule/i);
    // The run is driven through the entry the row's message uses, in a
    // private scheduler whose child is a fake, and the guard is read back
    // from the scheduler itself: a trigger that stopped reaching the writers
    // as manual would move both answers.
    const key = require.resolve('../../lib/scheduler.js');
    const claude = require('../../lib/runtime/claude.js');
    const dir = useWorkspace({ agents: { piper: require('../helpers/workspace.js').agentFile({ name: 'piper', type: 'specialist', order: 1,
      routines: [{ name: 'digest', schedule: 'every day at 07:00', prompt: 'go', enabled: true }] }) } });
    const cached = require.cache[key]; delete require.cache[key];
    const realSpawn = claude.spawnClaude;
    const prevDeps = claude.wireClaudeRuntimeDeps({ getActualPort: () => 0 });
    const children = [];
    claude.spawnClaude = () => { const c = new (require('node:events').EventEmitter)(); c.kill = () => {}; children.push(c); return c; };
    try {
      const sched = require(key);
      sched.wireSchedulerDeps({ now: () => new Date(2026, 7, 20, 6, 30), getWssClients: () => [] });
      sched.recordRoutineRun('piper:digest', { lastRun: new Date(2026, 7, 19, 7, 0, 5).toISOString(), status: 'completed', duration: 3 });
      require('../../lib/agents/discovery.js').invalidateAgentCache();
      const agent = require('../../lib/agents/discovery.js').discoverAgents().find(a => a.id === 'piper');
      const read = () => [JSON.stringify(sched.routineState['piper:digest']), String(sched.nextRunFor('piper:digest', 'every day at 07:00'))];
      const before = read();
      assert.strictEqual(sched.runRoutineNow(agent, agent.routines[0], 'piper:digest').started, true);
      assert.deepStrictEqual(read(), before, 'while the pressed run is going');
      children[0].emit('close', 0);
      assert.deepStrictEqual(read(), before, 'and after it closed');
      assert.strictEqual(sched.readRunRecords()[0].trigger, 'manual', 'and the run that happened is on record as pressed');
    } finally {
      claude.spawnClaude = realSpawn; claude.wireClaudeRuntimeDeps(prevDeps);
      delete require.cache[key]; if (cached) require.cache[key] = cached;
    }
  });

  test('the two paused states on the page carry the model\'s own labels, and bind to different acts', () => {
    const words = model.PAUSED_WORDS;
    for (const label of [words.self, words.selfAction, words.consentAction]) {
      assert.ok(section.includes(`**${label}**`), `the page must carry the label "${label}"`);
    }
    const self = model.pausedState({ paused: true, refusal: 'paused' });
    const consent = model.pausedState({ refusal: 'approval' });
    assert.notStrictEqual(self.text, consent.text);
    assert.notStrictEqual(self.action, consent.action);
    assert.strictEqual(consent.action, 'approve_routine_plan');
    assert.match(section, /changed/, 'and the page says the consent pause names a change');
  });

  test('what lapses approval on the page is what lapses it in the hash', () => {
    const { PLAN_FIELDS, planApproved, computePlanHash } = require('../../lib/agents/routines.js');
    const base = { prompt: 'go', skill: 'ops', runOn: 'local', schedule: 'every day at 07:00', enabled: true };
    const approved = { ...base, planApprovedHash: computePlanHash(base) };
    for (const field of PLAN_FIELDS) assert.strictEqual(planApproved({ ...approved, [field]: 'other' }), false);
    assert.strictEqual(planApproved({ ...approved, schedule: 'every day at 09:00' }), true);
    assert.deepStrictEqual(PLAN_FIELDS.slice().sort(), ['prompt', 'runOn', 'skill']);
    assert.match(section, /prompt/, 'the page names the prompt');
    assert.match(section, /skill/, 'the skill');
    assert.match(section, /where it runs/, 'and the run target as what lapses it');
  });
});

// ---------------------------------------------------------------------------
// docs/ROUTINES.md: whose clock a schedule follows
//
// The page used to say there was no timezone field on a routine, which was
// false, and said the schedule followed "the machine running Rundock" without
// saying which machine that is when the window is on another one. Both halves
// are pinned to the behavior they describe: a declared zone changes nothing
// about when a routine is due, and the process's own zone changes everything.
// ---------------------------------------------------------------------------

describe('ROUTINES.md: a schedule follows the clock of the computer Rundock runs on', () => {
  const scheduler = require('../../lib/scheduler.js');
  const CLOCK = 'A schedule follows the clock of the computer Rundock runs on. For a Rundock on a server '
    + 'reached through a tunnel, that is the server\'s clock, whatever zone the computer showing the window is in.';
  const FIELD = 'A routine can carry a `timezone` field that names a zone as words, like `Europe/London`. '
    + 'Rundock checks that it is written that way, and doesn\'t read it when deciding when the routine runs. '
    + 'Firing in a routine\'s own zone is not supported.';
  const SERVER = 'Routine times follow the server\'s clock:';

  /** Run `fn` with the process in `zone` and the scheduler's clock held still. */
  function inZone(zone, now, fn) {
    const was = process.env.TZ;
    process.env.TZ = zone;
    const previous = scheduler.wireSchedulerDeps({ now: () => now });
    try { return fn(); } finally {
      scheduler.wireSchedulerDeps(previous);
      if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
    }
  }

  test('the page no longer says a routine has no timezone field', () => {
    assert.doesNotMatch(routinesDoc, /There is no timezone field/i);
  });

  test('the page says whose clock it is, what the field is, and says it on the server section too', () => {
    assert.ok(routinesDoc.includes(`${CLOCK} ${FIELD}`), 'ROUTINES.md must say whose clock a schedule follows');
    const server = routinesDoc.slice(routinesDoc.indexOf('#### Reaching a Rundock on a server'));
    assert.ok(server.includes(SERVER), 'and the server section must say routine times follow the server\'s clock');
  });

  // "Doesn't read it when deciding when the routine runs", as behavior.
  //
  // HANDED THE ROUTINES THEMSELVES, never their schedule strings. Two routines
  // with one schedule hand the scheduler the same string, so a comparison of
  // what it makes of the strings cannot see a scheduler that starts reading
  // the routine's own zone. Here both routines are read out of an agent file
  // by discovery, one declaring Pacific/Auckland and one declaring nothing,
  // and the tick and the row are each given the routine objects, as they are
  // in the product. Each must decide the same for both: the slot, whether it
  // fires, and the next run after it.
  //
  // The process is in London, where 08:00 on 7 October 2026 is 07:00 UTC.
  // 08:00 in Auckland that day was 19:00 UTC the evening before, so a
  // scheduler that read the declared zone would find that routine already due
  // at half past six in London, and fire it an hour and a half early.
  test('a routine declaring Pacific/Auckland is judged due exactly as one declaring nothing', () => {
    const { agentFile } = require('../helpers/workspace.js');
    const discovery = require('../../lib/agents/discovery.js');
    const claude = require('../../lib/runtime/claude.js');
    const key = require.resolve('../../lib/scheduler.js');
    const SCHEDULE = 'every day at 08:00';
    const KEYS = ['piper:declared', 'piper:plain'];
    const SLOT = '2026-10-07T07:00:00.000Z';
    const TOMORROW = '2026-10-08T07:00:00.000Z';
    useWorkspace({ agents: { piper: agentFile({ name: 'piper', type: 'specialist', order: 1, routines: [
      { name: 'declared', schedule: SCHEDULE, prompt: 'go', enabled: true, timezone: 'Pacific/Auckland' },
      { name: 'plain', schedule: SCHEDULE, prompt: 'go', enabled: true },
    ] }) } });

    // A private scheduler whose children are stand-ins, loaded after the spawn
    // is swapped because it takes the spawn when it loads, and whose tick is
    // the interval it arms, run by hand.
    const was = process.env.TZ;
    process.env.TZ = 'Europe/London';
    const cached = require.cache[key]; delete require.cache[key];
    const realSpawn = claude.spawnClaude;
    const realSetInterval = global.setInterval;
    const prevDeps = claude.wireClaudeRuntimeDeps({ getActualPort: () => 0 });
    const children = [];
    claude.spawnClaude = () => { const c = new (require('node:events').EventEmitter)(); c.kill = () => {}; children.push(c); return c; };
    let sched = null;
    try {
      sched = require(key);
      const clock = { at: new Date(Date.UTC(2026, 9, 7, 5, 30)) }; // 06:30 in London
      sched.wireSchedulerDeps({ now: () => clock.at, getWssClients: () => [] });
      let tick = null;
      global.setInterval = (fn) => { tick = fn; return { unref() {} }; };
      try { sched.startScheduler(); } finally { global.setInterval = realSetInterval; }
      const tickAt = (at) => { clock.at = at; tick(); };

      discovery.invalidateAgentCache();
      const routines = discovery.discoverAgents().find(a => a.id === 'piper').routines;
      const byKey = Object.fromEntries(routines.map(r => [`piper:${r.name}`, r]));
      assert.strictEqual(byKey['piper:declared'].timezone, 'Pacific/Auckland', 'sanity: discovery kept the declared zone');
      assert.ok(!byKey['piper:plain'].timezone, 'sanity: and the other routine declares none');
      const each = (fn) => KEYS.map(k => fn(k, byKey[k]));
      const nextRuns = () => each((k, r) => sched.routineDisplayFacts(k, r.schedule, r).nextRun);
      const ran = () => each(k => (sched.routineState[k] ? sched.routineState[k].lastRun : null));

      assert.deepStrictEqual(nextRuns(), [SLOT, SLOT], 'the row names the same next run for both before the slot');
      tickAt(new Date(Date.UTC(2026, 9, 7, 5, 30)));
      assert.strictEqual(children.length, 0, 'neither fired at 06:30, before its slot');
      assert.deepStrictEqual(ran(), [null, null]);
      assert.deepStrictEqual(each(k => sched.routineSlots.routines[k].due), [SLOT, SLOT],
        'the tick placed both slots at the same instant');

      tickAt(new Date(SLOT));
      assert.strictEqual(children.length, 2, 'both fired at 08:00 in London');
      assert.deepStrictEqual(ran(), [SLOT, SLOT]);
      const dueAt = Object.fromEntries(sched.readRunRecords().map(rec => [`${rec.agent}:${rec.routine}`, rec.dueAt]));
      assert.deepStrictEqual(each(k => dueAt[k]), [SLOT, SLOT], 'and each run is on record as due at that slot');

      clock.at = new Date(Date.UTC(2026, 9, 7, 7, 5));
      for (const child of children) child.emit('close', 0);
      assert.deepStrictEqual(nextRuns(), [TOMORROW, TOMORROW], 'and the row names tomorrow\'s 08:00 for both');
      tickAt(new Date(Date.UTC(2026, 9, 7, 7, 30)));
      assert.strictEqual(children.length, 2, 'and neither fired again that morning');
    } finally {
      if (sched) sched.stopScheduler();
      global.setInterval = realSetInterval;
      claude.spawnClaude = realSpawn;
      claude.wireClaudeRuntimeDeps(prevDeps);
      delete require.cache[key]; if (cached) require.cache[key] = cached;
      discovery.invalidateAgentCache();
      if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
    }
  });

  // "The clock of the computer Rundock runs on", as behavior: the same
  // schedule at the same instant is a different slot in a different zone.
  test('the same schedule gives different slot instants under two values of the process zone', () => {
    const now = new Date(Date.UTC(2026, 9, 7, 5, 0));
    const london = inZone('Europe/London', now, () => scheduler.getNextRun('every day at 08:00', null));
    const newYork = inZone('America/New_York', now, () => scheduler.getNextRun('every day at 08:00', null));
    assert.strictEqual(london.toISOString(), '2026-10-07T07:00:00.000Z');
    assert.strictEqual(newYork.toISOString(), '2026-10-07T12:00:00.000Z');
  });
});

// ---------------------------------------------------------------------------
// docs/PACKAGES.md: what a receipt records
// ---------------------------------------------------------------------------

describe('PACKAGES.md: the receipt and its fingerprints', () => {
  // The page names where receipts live and says written and unchanged entries
  // carry a fingerprint of the bytes as written. Both halves are read from
  // the code that writes them: the directory from the writer's own constant,
  // and the fingerprint from a real apply, recomputed from disk.
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'PACKAGES.md'), 'utf8');
  const apply = require('../../lib/packages/import-apply.js');

  test('the receipts directory the page names is the one the writer uses', () => {
    assert.ok(doc.includes(`\`${apply.RECEIPTS_DIR}/<date>-<run>.json\``), 'the page names the writer\'s directory');
  });

  test('a written entry carries the fingerprint of what landed, and a skipped one carries none', () => {
    assert.match(doc, /\(`written` or `unchanged`\) also records `fingerprint`/);
    assert.match(doc, /A skipped or blocked entry has none/);
    const workspace = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'doc-fp-ws-'));
    const source = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'doc-fp-src-'));
    try {
      fs.mkdirSync(path.join(source, '.claude', 'skills', 'notes'), { recursive: true });
      fs.writeFileSync(path.join(source, '.claude', 'skills', 'notes', 'SKILL.md'), 'Take notes.\n');
      fs.mkdirSync(path.join(source, '.claude', 'skills', 'kept'), { recursive: true });
      fs.writeFileSync(path.join(source, '.claude', 'skills', 'kept', 'SKILL.md'), 'New.\n');
      fs.mkdirSync(path.join(workspace, '.claude', 'skills', 'kept'), { recursive: true });
      fs.writeFileSync(path.join(workspace, '.claude', 'skills', 'kept', 'SKILL.md'), 'Mine.\n');
      const { buildPlan, decide } = require('../../lib/packages/import-plan.js');
      const plan = buildPlan(workspace, source, { id: 'github.com/example/doc', reference: 'v1.0.0' });
      const result = apply.applyImport(workspace, source, decide(plan, { 'skill:notes': 'add', 'skill:kept': 'skip' }), { receipt: {} });
      const receipt = JSON.parse(fs.readFileSync(path.join(workspace, result.receipt), 'utf8'));
      const byId = Object.fromEntries(receipt.items.map((i) => [i.id, i]));
      assert.strictEqual(byId['skill:notes'].fingerprint, apply.digestDirectory(path.join(workspace, '.claude', 'skills', 'notes')));
      assert.ok(!('fingerprint' in byId['skill:kept']));
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
      fs.rmSync(source, { recursive: true, force: true });
    }
  });
});

describe('PACKAGES.md: the starter file consent wording is the offer\'s own', () => {
  // The page quotes what the offer says about starter files. Both quotes are
  // produced here by the install model from a real plan, so a change to the
  // wording on screen without the page (or the reverse) fails.
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'PACKAGES.md'), 'utf8');
  const model = require('../../public/packages-install-model.js');
  const quoted = (line) => doc.includes(`> ${line}`);

  test('both quoted sentences are what the offer says', () => {
    const offerFor = (starters) => model.offerCopy({ agents: 1, skills: 0, routines: [], starters, plan: { items: [] } }).body;
    const arriving = offerFor([{ path: 'Investments/Portfolio.md', kept: false }, { path: 'Investments/Watchlist.md', kept: false }]);
    const kept = offerFor([{ path: 'Investments/Portfolio.md', kept: true }]);
    const first = arriving.slice(arriving.indexOf('Starter files:'));
    const second = kept.slice(kept.indexOf('Already in your workspace'));
    assert.ok(quoted(first), `the page quotes the offer: ${first}`);
    assert.ok(quoted(second), `the page quotes the kept line: ${second}`);
  });

  test('the folder the page names is the one discovery reads', () => {
    const { STARTER_DIR } = require('../../lib/packages/import-apply.js');
    assert.ok(doc.includes(`\`${STARTER_DIR}/<path>\``));
  });
});

// ---------------------------------------------------------------------------
// docs/AGENTS.md and docs/SKILLS.md: what Notes mode holds, and for whom
// ---------------------------------------------------------------------------

describe('AGENTS.md and SKILLS.md: Notes mode holds routines as well as conversations', () => {
  // The Notes row of the modes table in AGENTS.md says what the mode refuses
  // and that it holds for routines as well as conversations. SKILLS.md says a
  // skill inherits the mode of the agent that runs it, and a skill can be run
  // by a routine. Both are pinned to the one list a conversation spawn and a
  // routine spawn are handed (lib/workspace/mode.js), read through each
  // spawn's own reader, and the rename and delete sentence to what the
  // installed CLI was measured to do (test/fixtures/claude-cli-notes-mode.json).
  const { NOTES_BLOCKED_EXTENSIONS, NOTES_DISALLOWED_TOOLS } = require('../../lib/workspace/mode.js');
  const scheduler = require('../../lib/scheduler.js');
  const record = require('../fixtures/claude-cli-notes-mode.json');
  const agentsDoc = fs.readFileSync(path.join(ROOT, 'docs', 'AGENTS.md'), 'utf-8');
  const notesRow = agentsDoc.split('\n').find(l => l.startsWith('| **Notes**')) || '';
  const modeSection = (() => {
    const from = skillsDoc.indexOf('## Workspace mode');
    const to = skillsDoc.indexOf('\n## ', from + 1);
    return from < 0 ? '' : skillsDoc.slice(from, to < 0 ? undefined : to);
  })();

  // The list each spawn would be handed in a workspace in this mode: the
  // conversation's reader in the server, and the routine's, which the server
  // wires into the scheduler.
  function listsFor(mode) {
    const dir = useWorkspace();
    srv.writeState({ ...srv.readState(), workspaceMode: mode });
    const wired = scheduler.wireSchedulerDeps({});
    return { dir, conversation: srv.getDisallowedTools(), routine: wired.getDisallowedTools() };
  }

  test('the Notes row names only extensions the list blocks, and blocks notebook editing as it says', () => {
    assert.ok(notesRow, 'AGENTS.md has a Notes row in its modes table');
    const named = [...notesRow.matchAll(/`\.([a-z]+)`/g)].map(m => m[1]);
    assert.ok(named.length >= 5, 'the row names extensions');
    for (const ext of named) assert.ok(NOTES_BLOCKED_EXTENSIONS.includes(ext), `.${ext} is one the list blocks`);
    assert.match(notesRow, /turns off notebook editing/);
    assert.ok(NOTES_DISALLOWED_TOOLS.split(',').includes('NotebookEdit'));
  });

  test('"It holds for routines as well as conversations": both spawns read the same list in Notes mode, and none in Code mode', () => {
    assert.match(notesRow, /It holds for routines as well as conversations\./);
    const notes = listsFor('notes');
    assert.strictEqual(notes.conversation, NOTES_DISALLOWED_TOOLS, 'a conversation is handed the Notes list');
    assert.strictEqual(notes.routine, NOTES_DISALLOWED_TOOLS, 'and a routine the same one');
    const code = listsFor('code');
    assert.strictEqual(code.conversation, '');
    assert.strictEqual(code.routine, '', 'the Code row: no restriction, for either');
  });

  test('the rename and delete sentence is what Claude Code was measured to do, with the card approved', () => {
    assert.match(notesRow, /renaming or deleting one of those files with `mv` or `rm`, even when its card is approved; renaming or deleting a note is unaffected/);
    for (const c of record.cases.filter(k => k.hook === 'allow' && k.steps.some(s => s.tool === 'Bash'))) {
      const answer = cmd => c.observed.results[c.steps.findIndex(s => s.command === cmd)];
      assert.strictEqual(answer('rm tool.py').refused, true, `${c.name}: an executable file's delete is refused after the hook allowed it`);
      assert.strictEqual(answer('mv other.sh other.md').refused, true, `${c.name}: and its rename`);
      assert.strictEqual(answer('rm gone.md').refused, false, `${c.name}: a note's delete goes ahead`);
      assert.strictEqual(answer('mv old.md new.md').refused, false, `${c.name}: and its rename`);
    }
  });

  test('SKILLS.md makes no claim about routines in its own words; its claim covers them through the mode a skill inherits', () => {
    assert.match(modeSection, /Skills inherit the workspace mode of the agent that invokes them\. If the workspace is in Notes mode, write restrictions on executable file types apply to anything the skill instructs the agent to do\./);
    // Said outright, so nobody reads this pin as one on a sentence that is not
    // there: the section never mentions routines. A skill run by a routine is
    // run by the routine's agent, which is handed the Notes list (above).
    assert.doesNotMatch(modeSection, /routine/i, 'SKILLS.md\'s workspace mode section has no routine claim of its own');
    assert.strictEqual(listsFor('notes').routine, NOTES_DISALLOWED_TOOLS);
  });
});

// ---------------------------------------------------------------------------
// ARCHITECTURE.md: a write to a stopped process never ends the server
// ---------------------------------------------------------------------------

describe('ARCHITECTURE.md: a write to a stopped process is logged, left to its close, and never ends the server', () => {
  // The claim a contributor relies on when adding a write to an agent's
  // stdin: that it needs no handler of its own. Pinned by doing it, to a real
  // child that stops before reading, through the handler the page names, and
  // by asking each start path the page names whether the stdin it hands back
  // has that handler. The code is required inside each test, so a missing
  // module fails that test rather than the whole block before it registers.
  const { spawn } = require('node:child_process');
  const runtime = architecture.slice(architecture.indexOf('### Runtime subprocesses'),
    architecture.indexOf('### Conversations: resume vs spawn fresh'));

  test('the page says it, where it describes how agent processes run, and names the handler and both start paths', () => {
    assert.ok(runtime.length > 0, 'the runtime subprocesses section is there');
    assert.match(runtime, /A write to a stopped process is logged and handled by that process's close, and never ends the server\./);
    assert.match(runtime, /`lib\/runtime\/child-stdin\.js`, called from `spawnClaude` in `lib\/runtime\/claude\.js` and from the Codex app-server's spawn in `codex-appserver\.js`/);
    assert.match(runtime, /logs one line per failed write, naming the process and the error/);
  });

  test('and it is so: a write to a child that stops before reading logs one line, throws nothing, and the close still runs', { timeout: 20000 }, async () => {
    const { guardChildStdin } = require('../../lib/runtime/child-stdin.js');
    const uncaught = [];
    const monitor = (err) => uncaught.push(err);
    process.on('uncaughtExceptionMonitor', monitor);
    const lines = [];
    try {
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 200);'], { stdio: ['pipe', 'pipe', 'pipe'] });
      guardChildStdin(child, 'a child that never reads', { log: (l) => lines.push(l) });
      // Bounded, and the child let go however it ends: a broken handler throws
      // out of the stream's teardown, its pipe stays open and 'close' never
      // comes, which must fail this test rather than hold the file open.
      const closed = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("the child's close did not come within eight seconds")), 8000);
        child.once('close', (code) => { clearTimeout(timer); resolve(code); });
      });
      try {
        child.stdin.write('x'.repeat(1024 * 1024) + '\n');
        assert.strictEqual(await closed, 0, "the child's own close runs, as it does for any process that stops");
        await new Promise((r) => setTimeout(r, 50));
      } finally {
        try { child.kill('SIGKILL'); } catch (e) { /* already gone */ }
        for (const s of [child.stdin, child.stdout, child.stderr]) { try { s.unref(); } catch (e) { /* nothing to let go */ } }
        child.unref();
      }
    } finally {
      process.removeListener('uncaughtExceptionMonitor', monitor);
    }
    assert.deepStrictEqual(uncaught, [], 'nothing reaches the server as an uncaught exception');
    assert.strictEqual(lines.length, 1, 'one line, for the one failed write');
    // Part of the write is still queued when the child exits, and Node closes a
    // child's stdin when the child exits. When that close comes before the
    // kernel refuses the write, the queued write is cancelled rather than
    // failed, with ECANCELED.
    assert.match(lines[0], /a child that never reads pid=\d+: a write failed \((EPIPE|ECONNRESET|ECANCELED): /, 'naming the process and the error');
  });

  test('both start paths hand back a stdin that already has its handler', { timeout: 30000 }, async () => {
    const claude = require('../../lib/runtime/claude.js');
    const { createCodexAppServer } = require('../../codex-appserver.js');
    const prev = claude.wireClaudeRuntimeDeps({ onClaudeSpawn: () => {} });
    let proc;
    try {
      proc = claude.spawnClaude(['--version'], { cwd: ROOT, env: process.env, stdio: ['pipe', 'ignore', 'ignore'] });
    } finally { claude.wireClaudeRuntimeDeps(prev); }
    try {
      assert.strictEqual(proc.stdin.listenerCount('error'), 1, 'spawnClaude: an agent process\'s stdin has its error handler before anyone writes to it');
    } finally {
      const gone = new Promise((resolve) => proc.once('close', resolve));
      try { proc.kill('SIGKILL'); } catch (e) { /* already gone */ }
      await gone;
    }

    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'doc-claims-codex-'));
    fs.writeFileSync(path.join(dir, 'stub-codex-scenario.json'), JSON.stringify({ appServer: {} }));
    const server = createCodexAppServer({ binPath: path.join(ROOT, 'test', 'helpers', 'stub-codex', 'codex'), cwd: dir, shutdownGraceMs: 1000 });
    try {
      await server.start();
      assert.strictEqual(server._proc.stdin.listenerCount('error'), 1, "the Codex app-server's stdin has its error handler too");
    } finally {
      await server.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('and each logs a failed write in one line, naming the process and the error, with no log of its own', { timeout: 30000 }, async () => {
    // Neither start path is given a log here, which is how each runs when
    // nothing asks for its lines: the line still comes, on stderr. Helpers are
    // off, since with them on spawnClaude makes a write of its own first.
    const helpers = require('../../lib/delegation/helpers.js');
    const shipped = helpers.HELPERS_ENABLED;
    helpers.HELPERS_ENABLED = false;
    const claude = require('../../lib/runtime/claude.js');
    const { createCodexAppServer } = require('../../codex-appserver.js');
    const epipe = () => Object.assign(new Error('write EPIPE'), { code: 'EPIPE', errno: -32, syscall: 'write' });
    const lines = [];
    const realError = console.error;
    console.error = (...args) => {
      const line = args.map(String).join(' ');
      if (line.startsWith('[Stdin]')) lines.push(line); else realError(...args);
    };
    try {
      const prev = claude.wireClaudeRuntimeDeps({ onClaudeSpawn: () => {} });
      let proc;
      try {
        proc = claude.spawnClaude(['--version', '--agent', 'some-agent'], { cwd: ROOT, env: { ...process.env, RUNDOCK_CONVO_ID: 'convo-1' }, stdio: ['pipe', 'ignore', 'ignore'] });
      } finally { claude.wireClaudeRuntimeDeps(prev); }
      try {
        proc.stdin.emit('error', epipe());
        assert.deepStrictEqual(lines.length, 1, `spawnClaude: one line: ${JSON.stringify(lines)}`);
        assert.match(lines[0], new RegExp(`^\\[Stdin\\] claude \\(agent some-agent, conversation convo-1\\) pid=${proc.pid}: a write failed \\(EPIPE: write EPIPE\\)`));
      } finally {
        const gone = new Promise((resolve) => proc.once('close', resolve));
        try { proc.kill('SIGKILL'); } catch (e) { /* already gone */ }
        await gone;
      }

      const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'doc-claims-codex-'));
      fs.writeFileSync(path.join(dir, 'stub-codex-scenario.json'), JSON.stringify({ appServer: {} }));
      const server = createCodexAppServer({ binPath: path.join(ROOT, 'test', 'helpers', 'stub-codex', 'codex'), cwd: dir, shutdownGraceMs: 1000 });
      try {
        await server.start();
        server._proc.stdin.emit('error', epipe());
        assert.deepStrictEqual(lines.length, 2, `the Codex app-server: one line: ${JSON.stringify(lines)}`);
        assert.match(lines[1], new RegExp(`^\\[Stdin\\] codex app-server pid=${server._proc.pid}: a write failed \\(EPIPE: write EPIPE\\)`));
      } finally {
        await server.shutdown();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } finally {
      console.error = realError;
      helpers.HELPERS_ENABLED = shipped;
    }
  });
});

// docs/ROUTINES.md: what a pause you applied looks like on its row
describe('ROUTINES.md: a pause you applied dims the avatar, not the row', () => {
  test('the doc says the avatar dims and the text stays at full strength, which is what the stylesheet does', () => {
    const paragraph = routinesDoc.split('\n').find(l => l.includes('A pause you applied is quieter'));
    assert.ok(paragraph, 'ROUTINES.md describes a pause you applied');
    assert.ok(paragraph.includes('A pause you applied is quieter: its avatar dims while its text stays at full strength'),
      'ROUTINES.md must say what a pause you applied dims');
    assert.ok(!paragraph.includes('the row dims'), 'the old sentence, which is no longer true, is gone');
    const css = fs.readFileSync(path.join(ROOT, 'public', 'styles', 'views', 'routines.css'), 'utf-8');
    assert.ok(css.includes('.routine-row.paused .avatar { opacity: 0.5; }'), 'the sentence is true of the stylesheet');
    assert.ok(!css.includes('.routine-row.paused { opacity'), 'and nothing dims the row as a whole');
  });
});

// ---------------------------------------------------------------------------
// scaffold/rundock-guide.md: what happens to a long conversation
// ---------------------------------------------------------------------------

describe('rundock-guide.md: a long conversation is summarized automatically and stays on screen', () => {
  // What Doc answers when someone asks what happens once a conversation grows
  // past what the agent can hold. The runtime's half, that Claude Code and
  // Codex summarize a long session on their own and the agent then works
  // from the summary, is theirs: it is stated here, not run. Rundock's half
  // is pinned by doing it: a session holding a summary is read back through
  // the history the chat is drawn from, and everything said before the
  // summary is still there, without the summary itself.
  const guide = fs.readFileSync(path.join(ROOT, 'scaffold', 'rundock-guide.md'), 'utf-8');
  const section = (() => {
    const from = guide.indexOf('### Conversations');
    const to = guide.indexOf('\n#', from + 1);
    return from < 0 ? '' : guide.slice(from, to < 0 ? undefined : to);
  })();

  test('the guide says it where it explains conversations, and names no limit or number', () => {
    assert.ok(section.length > 0, 'the guide has a Conversations section among what Doc knows');
    assert.ok(guide.indexOf('### Conversations') > guide.indexOf('## What you know'), 'and it is among what Doc knows');
    assert.match(section, /A long conversation is summarized automatically so the agent can carry on: Claude Code and Codex each do this on their own when a conversation grows past what the agent can hold at once\./);
    assert.match(section, /The whole conversation stays on screen in Rundock, but from then on the agent works from the summary rather than every earlier message, so details from early on can be lost\./);
    assert.match(section, /A new topic is best started in a new conversation\./);
    assert.doesNotMatch(section, /\d/, 'the section names no limit or number');
  });

  test('and the whole conversation stays on screen: the history keeps every message before a summary, and not the summary', async () => {
    const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'doc-claims-home-'));
    const was = process.env.HOME;
    try {
      process.env.HOME = home;
      const dir = useWorkspace();
      const sessions = path.join(home, '.claude', 'projects', dir.replace(/\//g, '-'));
      fs.mkdirSync(sessions, { recursive: true });
      const at = (n) => `2026-01-14T09:${String(n).padStart(2, '0')}:00.000Z`;
      const said = (role, text, n) => (role === 'user'
        ? { type: 'user', message: { role: 'user', content: text }, timestamp: at(n) }
        : { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: at(n) });
      // Claude Code's own lines when it summarizes a session: a boundary, and
      // the summary written as the person's message.
      const lines = [
        said('user', 'Plan the launch.', 0),
        said('assistant', 'Here is the plan.', 1),
        { type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', timestamp: at(2) },
        { type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, timestamp: at(3),
          message: { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context. The conversation is summarized below: planning the launch.' } },
        said('user', 'Add a timeline.', 4),
        said('assistant', 'Timeline added.', 5),
      ];
      fs.writeFileSync(path.join(sessions, 'doc-claims-summarized.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
      const history = await srv.parseSessionHistory('doc-claims-summarized', 50);
      assert.deepStrictEqual(history.messages.map((m) => m.content),
        ['Plan the launch.', 'Here is the plan.', 'Add a timeline.', 'Timeline added.']);
    } finally {
      if (was === undefined) delete process.env.HOME; else process.env.HOME = was;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('ARCHITECTURE.md: a PowerShell command runs with no card only when every part of it is a read Rundock can name', () => {
  // The claim a reader on Windows relies on, where no sandbox sits under the
  // card. Pinned by asking the reading the page names about the very cmdlets
  // and constructs the page lists, so the page cannot keep saying it after the
  // code stops doing it.
  const shell = require('../../public/read-only-shell.js');
  const P = require('../../public/permissions.js');
  const LEAD = '**A PowerShell command runs with no card only when every part of it is a read Rundock can name.**';
  const at = architecture.indexOf(LEAD);
  const passage = at >= 0 ? architecture.slice(at, architecture.indexOf('\n', at)) : '';
  const sharedSrc = fs.readFileSync(path.join(ROOT, 'public', 'read-only-shell.js'), 'utf-8');
  const graderSrc = fs.readFileSync(path.join(ROOT, 'public', 'permissions.js'), 'utf-8');

  test('the audit section says what a PowerShell read is, why the list is named, and that anything not read all the way cards', () => {
    assert.ok(passage.length > LEAD.length, 'the paragraph is in the audit section');
    assert.ok(passage.includes('`isReadOnlyPowerShellCommand` in `public/read-only-shell.js`'), 'it names the one reading');
    assert.ok(passage.includes('every part of it, split at `;`, `|`, `&&`, `||` and each new line, starts with one of these, in any case:'),
      'it says what a read is');
    assert.ok(passage.includes('named one cmdlet at a time and not matched by verb'), 'it says why the list is named');
    assert.ok(passage.includes('Anything the reading cannot follow all the way is not a read, and cards'), 'it says what cards');
  });

  test('the comments beside the list say the same three things', () => {
    for (const said of ['A POWERSHELL READ IS A COMMAND WHOSE EVERY PART STARTS WITH A NAME ON THIS', 'NAMED, NOT MATCHED BY VERB.',
      'ANYTHING NOT READ ALL THE WAY CARDS.']) {
      assert.ok(sharedSrc.includes(said), `the shared definition says: ${said}`);
    }
    assert.ok(!graderSrc.includes('SCOPED TO BASH'), 'and the grader no longer says its PowerShell answer is its own');
    assert.ok(graderSrc.includes('ONE ANSWER FOR EACH SHELL, AND NO LIST HERE.'), 'it says there is one answer for each shell');
  });

  test('the cmdlets the page names are the list the code reads, and each is a read', () => {
    const named = /starts with one of these, in any case: ([^.]+)\./.exec(passage);
    assert.ok(named, 'the page names the list');
    const onPage = [...named[1].matchAll(/`([A-Za-z-]+)`/g)].map(m => m[1].toLowerCase()).sort();
    const declared = /var READ_ONLY_POWERSHELL_COMMANDS = \[([^\]]+)\]/.exec(sharedSrc);
    assert.ok(declared, 'the shared definition declares the list');
    const inCode = [...declared[1].matchAll(/'([a-z-]+)'/g)].map(m => m[1]).sort();
    assert.ok(inCode.length >= 20, `the list was read whole: ${inCode.length} names`);
    assert.deepStrictEqual(onPage, inCode, 'the page names exactly the list');
    for (const name of onPage) {
      assert.strictEqual(shell.isReadOnlyPowerShellCommand(name), true, `${name} is a read`);
      assert.strictEqual(P.classifyRisk('PowerShell', { command: name }), 'low', `${name} runs with no card`);
    }
  });

  test('what the page says cards does card', () => {
    for (const command of ['Get-Clipboard', 'Get-Credential', 'Get-Content (Remove-Item notes.md)', 'Write-Output "$(Set-Content notes.md x)"',
      'Write-Output @(Set-Content notes.md x)', 'Get-ChildItem | Where-Object { Remove-Item notes.md }', 'Get-Date; & Set-Content notes.md x',
      'Get-Date; . .\\setup.ps1', "Write-Output `'x", 'Get-Date --% x', 'Get-Date # x', 'Get-Content notes.md > copy.md',
      'Gеt-Date', '$cmd notes.md', "Get-Content 'notes.md", 'Get-Date; powershell -c x', 'Get-Date; cmd /c x']) {
      assert.strictEqual(shell.isReadOnlyPowerShellCommand(command), false, command);
      assert.notStrictEqual(P.classifyRisk('PowerShell', { command }), 'low', command);
    }
  });
});

describe('ARCHITECTURE.md: a saved Always allow for a PowerShell command answers only the command it names', () => {
  // On Windows the card is the only check under the command, so what the page
  // says one press of Always allow saves, and what that key then answers, is
  // asked of the code the page names.
  const P = require('../../public/permissions.js');
  const LEAD = '**A saved "Always allow" for a PowerShell command answers only the command it names, with reads beside it.**';
  const at = architecture.indexOf(LEAD);
  const passage = at >= 0 ? architecture.slice(at, architecture.indexOf('\n', at)) : '';
  const graderSrc = fs.readFileSync(path.join(ROOT, 'public', 'permissions.js'), 'utf-8');
  const decide = (command, saved) => P.decidePermission(P.classifyRisk('PowerShell', { command }),
    P.toolAllowKey('PowerShell', { command }), new Set(saved), undefined, { toolName: 'PowerShell', input: { command } });

  test('the audit section says how a PowerShell key is derived, what it answers, and that the old catch-all answers nothing', () => {
    assert.ok(passage.length > LEAD.length, 'the paragraph is in the audit section');
    for (const said of [
      'keys a PowerShell command on the one command its parts run besides reads',
      'Always allow on `Get-Date; npm test` saves `PowerShell:npm`',
      'There is no key, and the card offers Allow and Deny only, when a part starts with no command name',
      'A saved key answers a request only when every part is covered',
      'a part holding anything the reading cannot follow is never covered (`powerShellAllowCovers`)',
      'is never saved now and answers nothing; it stays listed in Settings, where it can be removed',
      'a runner is never keyed, so its card offers Allow and Deny only, and no saved key answers it',
    ]) assert.ok(passage.includes(said), `the page says: ${said}`);
  });

  test('the runners the page names are the list the code reads, and each is never keyed nor answered', () => {
    const named = /A command runner \(([^)]+)\)/.exec(passage);
    assert.ok(named, 'the page names the runners');
    const onPage = [...named[1].matchAll(/`([A-Za-z-]+)`/g)].map(m => m[1].toLowerCase()).filter(n => n !== 'exe').sort();
    assert.deepStrictEqual(onPage, [...P.POWERSHELL_RUNNERS].sort(), 'the page names exactly the list');
    assert.ok(Object.isFrozen(P.POWERSHELL_RUNNERS), 'and the list is frozen');
    for (const runner of onPage) {
      const command = `${runner.toUpperCase()}.EXE x`;
      assert.strictEqual(P.toolAllowKey('PowerShell', { command }), null, command);
      assert.strictEqual(decide(`${runner} x`, [`PowerShell:${runner}`]).action, 'card', runner);
    }
  });

  test('the header of public/permissions.js says the same', () => {
    for (const said of ['A SAVED POWERSHELL KEY ANSWERS ONLY THE COMMAND IT NAMES, WITH READS BESIDE',
      'Always allow on a PowerShell command saves the one command its parts run',
      'answers a request only when every part is a read or starts with a command a',
      'The catch-all `PowerShell:PowerShell` an earlier release',
      'saved answers nothing.', 'A command runner (POWERSHELL_RUNNERS) is never keyed,']) {
      assert.ok(graderSrc.includes(said), `the header says: ${said}`);
    }
    assert.ok(graderSrc.includes('function powerShellAllowCovers('), 'and the function the page names is there');
  });

  test('what the page says, the code does', () => {
    assert.strictEqual(P.toolAllowKey('PowerShell', { command: 'Get-Date; npm test' }), 'PowerShell:npm');
    for (const command of ['$t = Get-Date', '(Get-Date).ToString("HH:mm")', '[DateTime]::Now']) {
      assert.strictEqual(P.toolAllowKey('PowerShell', { command }), null, command);
    }
    assert.strictEqual(decide('Get-Date -Format "HH:mm"', ['PowerShell:Get-Date']).action, 'allow');
    assert.strictEqual(decide('Get-Date; Add-Content notes.md x', ['PowerShell:Get-Date']).action, 'card');
    assert.strictEqual(decide('$t = Get-Date; Add-Content time-log.md $t', ['PowerShell:PowerShell']).action, 'card');
  });

  test('the server matches its saved answers the same way, and the page, the header and the router say so', () => {
    const flat = (src) => src.replace(/\n\s*\/\/ ?/g, ' ').replace(/\s+/g, ' ');
    const routerSrc = fs.readFileSync(path.join(ROOT, 'lib', 'http-router.js'), 'utf-8');
    const serverSuite = fs.readFileSync(path.join(ROOT, 'test', 'integration', 'saved-answers-without-window.test.js'), 'utf-8');
    for (const said of [
      'The server\'s saved answers are matched the same way, part by part: `serverAnswer` in `lib/http-router.js` hands `decidePermission` the request as the window does',
      'a key that is not a string matches nothing',
      'through the real hook and server with no window in `test/integration/saved-answers-without-window.test.js`',
    ]) assert.ok(passage.includes(said), `the page says: ${said}`);
    assert.ok(flat(graderSrc).includes('The server matches its saved answers the same way, handed the request as the window hands it.'), 'the header says it');
    assert.ok(routerSrc.includes('decision.decidePermission(risk, key, savedAnswers(workspace), verdict, { toolName: data.tool_name, input })'),
      'the router hands the decision the request');
    assert.ok(serverSuite.includes("describe('a saved PowerShell key is matched part by part on the server, as the window matches it'"),
      'and the suite the page names drives it with no window');
    // What the page says, the decision does: the chain has no key of its own,
    // a key that is not a string matches nothing, and handed the request, the
    // chain is answered by the keys of its parts.
    const chain = 'Set-Content a.md x; npm test';
    const saved = ['PowerShell:Set-Content', 'PowerShell:npm'];
    assert.strictEqual(P.toolAllowKey('PowerShell', { command: chain }), null);
    assert.strictEqual(P.decidePermission('medium', null, new Set([null, ...saved])).action, 'card');
    assert.strictEqual(decide(chain, saved).action, 'allow');
  });
});

describe('ARCHITECTURE.md: sort and date run with no card only in the forms that read', () => {
  // The claim an unattended routine relies on, and the one a person relies on
  // that a writing form still asks. Pinned by asking the shared definition and
  // the grader about every form the page names, and by reading the comment the
  // module keeps beside its list, so neither can keep saying it after the code
  // stops doing it.
  const shell = require('../../public/read-only-shell.js');
  const P = require('../../public/permissions.js');
  const LEAD = '**`sort` and `date` run with no card only in the forms that read.**';
  const at = architecture.indexOf(LEAD);
  const passage = at >= 0 ? architecture.slice(at, architecture.indexOf('\n', at)) : '';
  // The module's comments as running text, so a sentence is found wherever
  // its lines wrap.
  const sharedSrc = fs.readFileSync(path.join(ROOT, 'public', 'read-only-shell.js'), 'utf-8').replace(/\n\s*\/\/ ?/g, ' ');
  const reads = (command) => shell.isReadOnlyShellCommand(command) && P.classifyRisk('Bash', { command }) === 'low';

  test('the audit section says what makes either one a read, and that any other option asks', () => {
    assert.ok(passage.length > LEAD.length, 'the paragraph is in the audit section');
    for (const said of [
      '`isReadOnlyShellCommand` in `public/read-only-shell.js` reads each of them option by option, as it reads `find`',
      'a `sort` or `date` is a read only when every option on the line is on its list of reading options, and any other option asks',
      'The options are read as getopt reads them, a short bundle letter by letter (`-rno out` is `-r -n -o out`)',
      'checked against both the macOS and the GNU manuals',
      'a reading `sort` or `date` of a file under the runtime\'s own home is freed exactly as `cat` and `stat` of it are',
    ]) assert.ok(passage.includes(said), `the page says: ${said}`);
  });

  test('the comment beside the list says which forms read and why the rest ask, and no longer that both are left out', () => {
    for (const said of ['SORT AND DATE READ ONLY IN THE FORMS THAT READ.', 'any other option asks',
      '`sort -o FILE` writes FILE with no redirection on the line', 'set the system clock']) {
      assert.ok(sharedSrc.includes(said), `the shared definition says: ${said}`);
    }
    assert.ok(!sharedSrc.includes('those are NOT carried across'), 'it no longer says the grader\'s other words were not carried across');
    assert.ok(!sharedSrc.includes('Two of them are why: `sort -o FILE`'), 'nor that sort is one of the reasons');
    assert.ok(sharedSrc.includes('CHECKED AGAINST TWO MANUALS'), 'and it says which manuals the lists were checked against');
    // The words the comment says are left out are only the words really left
    // out: neither `sort` nor `date` is among them.
    const leftOut = (/The card grader also recognized ([^.]*?), and none of them is on this list\./.exec(sharedSrc) || [])[1] || '';
    assert.ok(leftOut.includes('`uniq`'), `the comment names what is left out: ${leftOut}`);
    assert.ok(!/`sort`|`date`/.test(leftOut), `and names neither sort nor date among them: ${leftOut}`);
  });

  test('every form the page says reads, reads, and every one it says asks, asks', () => {
    // Each entry: the words the page names, and a command spelling each one.
    const READS = [['`sort`', 'ls notes | sort'], ['ordering', 'sort -rn x'], ['key', 'sort -k2,2n x'], ['field separator', 'sort -t, x'],
      ['buffer size', 'sort -S 1M x'], ['check', 'sort -c x'], ['merge', 'sort -m a b'], ['unique', 'sort -u x'],
      ['`date` reads alone', 'date'], ['a `+` format', 'date +%Y-%m-%d'], ['`-u`', 'date -u'], ['`-R`', 'date -R'], ['`-I`', 'date -I'],
      ['`-r`', 'date -r notes.md'], ['`-z`', 'date -z UTC'], ['`-v`', 'date -v+1d'], ['`-d`', 'date -d yesterday'], ['`-j`', 'date -j 0101'],
      ['GNU long forms', 'date --utc --date=yesterday']];
    const ASKS = [['`sort -o`', 'sort -o x y'], ['`--output`', 'sort --output=x y'], ['`-T`', 'sort -T /tmp x'],
      ['`--temporary-directory`', 'sort --temporary-directory=/tmp x'], ['`--compress-program`', 'sort --compress-program=sh x'],
      ['`date -s`', 'date -s 2026-01-01'], ['`--set`', 'date --set=2026-01-01'], ['a time operand', 'date 010112002026'],
      ['`-f` without `-j`', 'date -f %Y%m%d 20260101'], ['any other option asks', 'sort --bogus x'],
      ['`\'-o\'` is `-o`', "sort '-o' x y"], ['a `$`', 'sort $X x'], ['a glob', 'sort *'], ['a brace', 'sort {-o,x} y'], ['a redirection', 'sort < x']];
    for (const [named, command] of READS) {
      assert.ok(passage.includes(named), `the page names ${named}`);
      assert.strictEqual(reads(command), true, `${command} runs with no card`);
    }
    for (const [named, command] of ASKS) {
      assert.ok(passage.includes(named), `the page names ${named}`);
      assert.strictEqual(shell.isReadOnlyShellCommand(command), false, `${command} is not a read`);
      assert.notStrictEqual(P.classifyRisk('Bash', { command }), 'low', `${command} asks`);
    }
  });

  test('the tests the page names exist', () => {
    for (const file of ['test/unit/permissions.test.js', 'test/unit/sort-date-reads-hook.test.js', 'test/unit/sort-date-read-cards.test.js']) {
      assert.ok(passage.includes(`\`${file}\``), `the page names ${file}`);
      assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} exists`);
    }
  });
});

describe('ARCHITECTURE.md: an option is judged as the shell hands it to the program', () => {
  // The claim a person relies on that a quoted or escaped writing option still
  // asks. Pinned by asking the shared definition and the grader about every
  // spelling the page names, and by reading the comments the module keeps
  // beside its reader, find's lists and the named flags, so neither can keep
  // saying it after the code stops doing it.
  const shell = require('../../public/read-only-shell.js');
  const P = require('../../public/permissions.js');
  const LEAD = '**An option is judged as the shell hands it to the program, so quoting or escaping an option that writes or runs never makes it a read.**';
  const at = architecture.indexOf(LEAD);
  const passage = at >= 0 ? architecture.slice(at, architecture.indexOf('\n', at)) : '';
  const sharedSrc = fs.readFileSync(path.join(ROOT, 'public', 'read-only-shell.js'), 'utf-8').replace(/\n\s*\/\/ ?/g, ' ');
  const reads = (command) => shell.isReadOnlyShellCommand(command) && P.classifyRisk('Bash', { command }) === 'low';
  const asks = (command) => !shell.isReadOnlyShellCommand(command) && P.classifyRisk('Bash', { command }) !== 'low';

  test('the audit section says options are judged as the shell reads them, and that a reading that cannot be known asks', () => {
    assert.ok(passage.length > LEAD.length, 'the paragraph is in the audit section');
    for (const said of [
      'judges the options of `find`, `rg`, `tree`, `file`, `sort` and `date` on the words the shell hands the program',
      'after it has taken quotes and backslashes away',
      'is not a read, so it asks',
      'Commands split where the shell splits them',
      'Only a space, a tab and a newline separate words, as in bash',
      'a quoted writing option keeps its crossing as a write in Notes mode and in Code mode',
      'A wildcard after a plain first character other than `-` still reads for `find`, `rg`, `tree` and `file`',
      '**Nothing the earlier reading asked about reads now, other than that quoted `find` pattern.**',
      'a line reads only when both readings read it',
      'are the only three exceptions to the rule that a character outside the plain set makes the segment not a read',
      'reads for `find` alone and only as the word after a pattern primary such as `-name`, `-path` or `-regex`',
      'find takes that word as the pattern, whatever the variable holds, so it is never an option or a path',
      'A quoted parameter that names an array is still one word: zsh joins it, and bash and zsh\'s `KSH_ARRAYS` take its first element, as `test/unit/quoted-parameter-one-word-shells.test.js` checks against the real bash and zsh.',
      'Anywhere else a `$` still asks',
      'No quote character that opens nothing in bash hides a command either',
      'every reading reads the line that way as well as as written',
      'is not a read, and neither is one with a `(` or `)` outside its quotes',
      'In Code mode the verdict reads the line both ways as well',
      'checked against the graders at that base wherever history holds it',
      'the hook reads the paths in a bash command as it always did and in the line\'s view as well',
      'so none of them hides a path from its crossing check and no path it saw before is lost',
    ]) assert.ok(passage.includes(said), `the page says: ${said}`);
  });

  test('the module says it beside its reader, find\'s lists and the named flags', () => {
    for (const said of [
      'Every command whose options are judged is judged on these words',
      'segment is not a read, and it asks',
      'EACH FLAG IS JUDGED AS THE SHELL HANDS IT TO find, never as it is written',
      'A line whose words the text alone does not show is not a read, so it asks.',
      'WHETHER A WORD IS ONE OF THESE OPTIONS, judged as the shell hands the word over',
      'A BACKSLASH OUTSIDE SINGLE QUOTES TAKES THE NEXT CHARACTER WITH IT',
      'READ BOTH WAYS. find, rg, tree and file were judged on their words as written',
      'a segment reads only when both readings say it reads',
      'SPLIT AS WRITTEN TOO, with each quote taken as written and a backslash as text',
      'A line reads only when every piece of both splits reads',
      'A WILDCARD THAT CANNOT START WITH A DASH.',
      'makes two of the only three exceptions to the plain set',
      'findOnlyReads lets that word through only as the operand of a pattern primary',
      'A quoted parameter that names an array is still one word: zsh joins it, and bash and zsh\'s KSH_ARRAYS take its first element, as the shells test (test/unit/quoted-parameter-one-word-shells.test.js) checks.',
      'A word holding a quoted variable (`held`, from shellWords) reads only as the operand of a pattern primary',
      'The one word it need not show is a pattern held in a quoted variable',
      'So no segment of these reads that did not read before, but for a find pattern held in a quoted variable',
      'EVERY READING HERE FINDS A QUOTE BY PAIRING QUOTE CHARACTERS',
      'shellView gives the line back with each of those characters made a space',
      'A FAILURE INSIDE THIS READING IS AN ANSWER',
    ]) assert.ok(sharedSrc.includes(said), `the shared definition says: ${said}`);
    assert.ok(fs.existsSync(path.join(ROOT, 'test', 'unit', 'quoted-parameter-one-word-shells.test.js')), 'the shells test the page and the module name is there');
    const hookSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'permission-hook.js'), 'utf-8').replace(/\n\s*\/\/ ?/g, ' ');
    assert.ok(hookSrc.includes('which the crossing check reads as well (shellCrossings), so none of them hides a path'), 'the hook says where an escaped quote is read');
  });

  test('every spelling the page names asks, and the reads beside them read', () => {
    const ASKS = [["`'-fprintf'`", "find . -maxdepth 0 '-fprintf' out x"], ['`"--pre"`', 'rg "--pre" sh x .'], ['`\\-o`', 'tree \\-o out'],
      ["`-fpr'int'f`", "find . -fpr'int'f out x"], ['`file --comp` is `--compile`', 'file --comp -m x'], ['a `$`', 'rg $X x .'],
      ['a backtick', 'tree `echo -o` out'], ["`$'…'`", "tree $'-o' out"], ['a wildcard at the start of a word', 'file *'], ['a brace', 'tree {-o,out}'],
      ['a quote left open', "rg 'x ."], ['a backslash with nothing after it', 'tree -L 2 \\'], ['a control character', 'file x\u0001'],
      ['more than 8,192 characters', 'rg' + ' x'.repeat(4200)], ['`\\"` and `\\\'` open no quote', 'ls \\"\ncp a b\necho \\"'],
      ['a form feed', 'tree -L\f2'], ['a vertical tab', 'rg -n\vx .'], ['a no-break space', 'file -b\u00a0x'],
      ['a carriage return on its line', 'rg -e \rcat --pre sh x .'], ['`rg "x --pre" .`', 'rg "x --pre" .'],
      ["`find . -na'me' x`", "find . -na'me' x"], ['`grep "a\\"; rm x" f`', 'grep "a\\"; rm x" f'],
      ['a quote in a comment', "ls # it's\ncp a b\nls # '"], ["one escaped inside `$'…'`", "ls $'\\''; cp a b"],
      ["one in a here-document's body", "cat <<EOF\n'\nEOF\ncp a b\necho \"'\""], ['the quotes inside a substitution held in double quotes', 'echo "$(echo "\'")"\ncp a b\necho "$(echo "\'")"'],
      ["zsh's glob qualifiers", "ls *(e:'cp a b':)"], ['its `=( )`', 'cat =(cp a b)'], ['a `case` pattern', 'case x in x) cp a b;; esac'],
      ['`find . ! -name x`', 'find . !x -name y'], ...['find . -name $t', 'find "$t" -name x', 'find . -newer "$t"', 'find . -name "$t"*',
        'find . -name "$1"', 'find . -name "${t:-x}"', 'rg "$t" .'].map((command) => [`\`${command}\``, command])];
    for (const [named, command] of ASKS) {
      assert.ok(passage.includes(named), `the page names ${named}`);
      assert.ok(asks(command), `${JSON.stringify(command.slice(0, 60))} asks`);
    }
    for (const command of ["find . -name '*.md'", "rg 'two words' notes", 'tree -L 2', 'file notes.md', 'echo "a\nb"', "rg 'TODO' notes/*.md",
      'find . ! -name x', "ls # it's here", "grep -rn \"it's\" notes", "echo $'a\\tb'", 'find . -name "$t.md"']) {
      assert.ok(reads(command), `${command} still reads`);
    }
  });

  // A ( INSIDE A WORD IS HIGH IN NOTES MODE, SO NO SAVED ANSWER COVERS IT.
  // Pinned by asking the grader and the decision path about lines the page
  // names, with a saved answer for their leading command, and by reading the
  // comment the grader keeps beside the rule.
  test('the page and the grader say a ( inside a word is high in Notes mode, so no saved answer covers it, and it is', () => {
    for (const said of [
      'In Notes mode a line with a `(` inside a word, outside its quotes, is graded high risk by `classifyBashRisk` in `public/permissions.js`',
      'however the word starts and wherever it sits',
      'and so is a line whose view fails or nests deeper than the view follows',
      'Such a line is carded every time and never offers "Always allow", so no saved answer covers it',
    ]) assert.ok(passage.includes(said), `the page says: ${said}`);
    const graderSrc = fs.readFileSync(path.join(ROOT, 'public', 'permissions.js'), 'utf-8').replace(/\n\s*\/\/ ?/g, ' ');
    assert.ok(graderSrc.includes('A `(` INSIDE A WORD, OUTSIDE QUOTES, IS HIGH, SO NO SAVED ANSWER COVERS IT.'), 'the grader says it beside the rule');
    assert.ok(graderSrc.includes('a view that fails or cannot be read counts as marked'), 'and that a view that fails counts');
    for (const [named, command] of [["`ls 'a'*(e:'cmd':)`", "ls 'a'*(e:'cp a b':)"], ['`cat =(cmd)`', 'cat =(cp a b)'], ["`echo $(ls *(e:'cmd':))`", "echo $(ls *(e:'cp a b':))"]]) {
      assert.ok(passage.includes(named), `the page names ${named}`);
      const risk = P.classifyRisk('Bash', { command });
      const key = P.toolAllowKey('Bash', { command });
      assert.strictEqual(risk, 'high', command);
      assert.deepStrictEqual(P.decidePermission(risk, key, new Set([key])), { action: 'card' }, `a saved ${key} covers ${command}`);
      assert.strictEqual(P.offersAlwaysAllow(risk), false, command);
      const { summary, context } = P.describeToolRequest('Bash', { command });
      assert.doesNotMatch(`${summary} ${context}`, /delet|destructi/i, `the card never calls ${command} a delete or destructive`);
    }
  });

  // THE CARD SAYS WHY. Pinned by reading the sentences off the page and
  // asking describeToolRequest for the context of lines that carry each one,
  // so the page and the card cannot drift apart.
  test('the page quotes the sentence the card gives for each reason, and the card gives it', () => {
    const quoted = (lead) => {
      const at = passage.indexOf(lead);
      assert.ok(at >= 0, `the page says: ${lead}`);
      const m = passage.slice(at + lead.length).match(/^"([^"]+)"/);
      assert.ok(m, `the page quotes a sentence after: ${lead}`);
      return m[1];
    };
    const pattern = quoted('The card says why it asks, in the context sentence `describeToolRequest` gives: ');
    const unread = quoted('or, for a line whose view failed or stopped short, ');
    assert.ok(passage.includes('A line graded high as destructive first keeps the sentence its leading command gives.'), 'the page names the exception');
    const contextOf = (command) => P.describeToolRequest('Bash', { command }).context;
    for (const command of ["ls 'a'*(e:'cp a b':)", 'cat =(cp a b)', 'f() { echo hi; }; f']) assert.strictEqual(contextOf(command), pattern, command);
    assert.strictEqual(contextOf(`echo ${'$('.repeat(40)}x${')'.repeat(40)}`), unread, 'a line nested past what the view follows');
    assert.strictEqual(contextOf("rm *(e:'cp a b':)"), 'This will permanently delete files', 'a destructive line keeps its own');
    for (const sentence of [pattern, unread]) assert.doesNotMatch(sentence, /delet|destructi/i, sentence);
  });

  test('the page says a function definition is graded high with them, and it is', () => {
    assert.ok(passage.includes('A function definition (`f() { echo hi; }; f`) puts a `(` inside a word too, and is graded high with them; Code mode already asks about it.'),
      'the page says it');
    assert.strictEqual(P.classifyRisk('Bash', { command: 'f() { echo hi; }; f' }), 'high');
  });

  test('the tests the page names exist', () => {
    for (const file of ['test/unit/permissions.test.js', 'test/unit/quoted-options-hook.test.js', 'test/unit/find-pattern-variable-hook.test.js', 'test/unit/hook-never-crashes.test.js',
      'test/unit/read-only-on-main.test.js', 'test/tools/record-read-only-on-main.js', 'test/unit/shell-view.test.js', 'test/unit/shell-view-hook.test.js',
      'test/unit/zsh-pattern-cards.test.js', 'test/integration/zsh-pattern-saved-answer.test.js', 'test/unit/shell-view-shells.test.js',
      'test/tools/zsh-pattern-grade-moves.js']) {
      assert.ok(passage.includes(`\`${file}\``), `the page names ${file}`);
      assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} exists`);
    }
  });
});

describe('ARCHITECTURE.md and the hook header: a request the hook cannot name, or whose input it cannot read, is refused inside Rundock', () => {
  // The claim a reader of either relies on when the runtime's request changes
  // shape. Pinned by running the hook on such requests, so neither can keep
  // saying it after the hook stops doing it.
  const { spawnSync } = require('node:child_process');
  const HOOK = path.join(ROOT, 'scripts', 'permission-hook.js');
  const LEAD = '**A permission hook that cannot answer, or cannot read what it was asked, refuses the call.**';
  const at = architecture.indexOf(LEAD);
  const passage = at >= 0 ? architecture.slice(at, architecture.indexOf('\n', at)) : '';
  const hookSrc = fs.readFileSync(HOOK, 'utf-8');
  const header = hookSrc.slice(0, hookSrc.indexOf('*/')).split('\n').map(line => line.replace(/^\s*\*\s?/, '')).join(' ').replace(/\s+/g, ' ');
  const COULD_NOT_CHECK = 'Rundock could not check this request, so it was refused rather than approved on your behalf.';
  const hook = (raw, env) => {
    const r = spawnSync(process.execPath, [HOOK], {
      input: raw,
      encoding: 'utf8',
      env: { ...process.env, NODE_V8_COVERAGE: '', RUNDOCK: '1', RUNDOCK_PORT: '1', RUNDOCK_WORKSPACE: ROOT, RUNDOCK_CONVO_ID: 'c1', RUNDOCK_CODE_MODE: '', ...env },
    });
    let answer = null;
    try { answer = JSON.parse(r.stdout); } catch (e) { /* asserted below */ }
    return answer;
  };
  const request = (fields) => JSON.stringify({ hook_event_name: 'PreToolUse', cwd: ROOT, session_id: 's', ...fields });

  test('the audit section and the hook header both say it', () => {
    assert.ok(passage.length > LEAD.length, 'the paragraph is in the audit section');
    assert.ok(passage.includes('A request the hook cannot name, or whose input it cannot read, is refused inside Rundock the same way, before anything is asked of the server'),
      'the audit section says it');
    assert.ok(passage.includes('a file, shell or connector tool whose `tool_input` is missing or is not an object'), 'and which input it means');
    assert.ok(header.includes('A request the hook cannot name (no tool name, or one that is not a string, is empty or is only spaces), or whose input it cannot read (a file, shell or connector tool whose input is missing or is not an object), is refused inside Rundock'),
      'the hook header says it');
  });

  test('and the hook does it: each is refused inside Rundock with nobody to ask, and passes through outside it', () => {
    for (const raw of ['{}', request({ tool_name: 7 }), request({ tool_name: '' }), request({ tool_name: '  ' }),
      request({ tool_name: 'Bash' }), request({ tool_name: 'Write', tool_input: 'x' }), request({ tool_name: 'mcp__example__update_thing', tool_input: null })]) {
      const inside = hook(raw, {});
      assert.strictEqual(inside && inside.hookSpecificOutput && inside.hookSpecificOutput.permissionDecision, 'deny', `${raw}: ${JSON.stringify(inside)}`);
      assert.strictEqual(inside.hookSpecificOutput.permissionDecisionReason, COULD_NOT_CHECK, raw);
      assert.deepStrictEqual(hook(raw, { RUNDOCK: '' }), {}, `${raw}, outside Rundock`);
    }
    const named = hook(request({ tool_name: 'WebFetch' }), {});
    assert.strictEqual(named && named.hookSpecificOutput && named.hookSpecificOutput.permissionDecision, 'allow',
      `a tool named properly whose checks read no input is judged as before: ${JSON.stringify(named)}`);
  });
});

// ---------------------------------------------------------------------------
// docs/RUNDOCK-UI.md: one rule for a destructive button that acts at once
// ---------------------------------------------------------------------------

describe('RUNDOCK-UI.md: the danger rule says the same thing in both places', () => {
  // The button section names "Stop this run" as a destructive button that
  // acts at once and is drawn as a neutral outline. The design rules near
  // the end of the page state the danger rule again, and a reader who meets
  // only that statement must not be told every such button is solid.
  const uiDoc = fs.readFileSync(path.join(ROOT, 'docs', 'RUNDOCK-UI.md'), 'utf-8');
  const ruleOf = (start) => uiDoc.split('\n').find(line => line.startsWith(start)) || '';

  test('the design rule names the outline exception the button section makes', () => {
    const button = ruleOf('The rule is about where the click lands');
    const design = ruleOf('- **Danger differs by form as well as colour.**');
    assert.ok(button && design, 'both statements of the danger rule are on the page');
    for (const [where, text] of [['the button section', button], ['the design rules', design]]) {
      assert.match(text, /Stop this run/, `${where} names the control the exception is for`);
      assert.match(text, /neutral outline that takes the danger colors on hover and keyboard focus/,
        `${where} says how that control is drawn`);
    }
  });
});

// The server's own answers, read and saved, pinned by putting requests to a
// router with no window wired to it.
const auth = require('../../lib/auth/index.js');
const { EventEmitter } = require('node:events');
// A router with nothing connected to it, as Rundock on a server runs: what
// it answers, what it sends toward a window, and what it leaves waiting.
function routerWithNoWindow() {
  const key = require.resolve('../../lib/http-router.js');
  const shared = require.cache[key];
  delete require.cache[key];
  const router = require(key);
  delete require.cache[key];
  if (shared) require.cache[key] = shared;
  const pending = new Map();
  const sent = [];
  router.wireHttpRouterDeps({
    pendingPermissionRequests: () => pending, safeSend: (s) => sent.push(JSON.parse(s)),
    getPermissionTimeoutMs: () => 60000, routineRun: () => null, noteRefusedCard: () => false,
  });
  const token = auth.issueHookToken('doc-claims-read', 'default');
  const put = (body) => new Promise((resolve) => {
    const req = Object.assign(new EventEmitter(), { method: 'POST', url: '/api/permission-request', headers: { [auth.HOOK_HEADER]: token } });
    const res = Object.assign(new EventEmitter(), {
      writeHead() {}, writableEnded: false,
      end(payload) { this.writableEnded = true; resolve(JSON.parse(payload)); },
    });
    router.handleHttpRequest(req, res);
    req.emit('data', JSON.stringify(body));
    req.emit('end');
    if (!res.writableEnded) resolve(null);
  });
  return { put, pending, sent, done: () => { for (const p of pending.values()) clearTimeout(p.timer); } };
}

describe('ARCHITECTURE.md: the server answers a low-risk read itself, with or without a window', () => {
  // The claim a person running Rundock with no window open relies on: a
  // routine's read gets the answer a conversation's does. Pinned by putting a
  // request to a router with no window wired to it, so the page cannot keep
  // saying it after the server stops doing it.
  const LEAD = '**The server answers a low-risk read itself, with or without a window.**';
  const at = architecture.indexOf(LEAD);
  const passage = at >= 0 ? architecture.slice(at, architecture.indexOf('\n', at)) : '';
  const routerSrc = fs.readFileSync(path.join(ROOT, 'lib', 'http-router.js'), 'utf-8');
  const graderSrc = fs.readFileSync(path.join(ROOT, 'public', 'permissions.js'), 'utf-8');
  const chatSrc = fs.readFileSync(path.join(ROOT, 'public', 'views', 'chat.js'), 'utf-8');
  const flat = (src) => src.replace(/\n\s*\/\/ ?/g, ' ').replace(/\s+/g, ' ');
  const waitFor = async (ok) => {
    for (let i = 0; i < 50; i++) { if (ok()) return true; await new Promise((r) => setTimeout(r, 20)); }
    return ok();
  };
  // What the routines page says the server answers before any card, besides a
  // read, and what still cards. The router's standing-folder-grant branch
  // answers a crossing it covers ahead of the read and the card, so the page
  // cannot say every place outside the workspace raises a card.
  const GRANT_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
  const GRANT_SENTENCE = `A place outside the workspace that a file tool (${GRANT_TOOLS.slice(0, -1).join(', ')} or ${GRANT_TOOLS[GRANT_TOOLS.length - 1]}) `
    + 'reaches inside a folder you chose "Always allow this folder" for is answered by the server with no card, as it already was: '
    + 'that grant covers everything under the folder except a secrets-tier path, an answer file, a shell startup file '
    + '(and a write to a folder that holds one) and Rundock\'s console folder, and it never answers a shell command.';
  const STILL_CARDS_SENTENCE = 'Every other place outside the workspace the hook graded (any a shell command reaches, and any a file tool '
    + 'reaches that no such grant covers), an answer file, a shell startup file, a Keychain line, a secrets-tier path, '
    + 'and anything not low risk that no saved answer covers still raises a card, as below.';

  test('the audit section, the routines page and the comments say it', () => {
    assert.ok(passage.length > LEAD.length, 'the paragraph is in the audit section');
    assert.ok(passage.includes('`serverAnswer` in `lib/http-router.js` requires that same module'), 'it names where the server answers');
    assert.ok(passage.includes('whether or not a window is connected'), 'it says a window is not needed');
    assert.ok(passage.includes('is never answered this way, nor is one whose `code_mode_verdict` decides otherwise (a Keychain line carries one that always asks), nor anything not low risk that no saved answer covers, and any error falls through to the card'), 'it says what still cards');
    assert.ok(passage.includes('The window\'s own branch now sees only what the server did not answer.'), 'it says what the window still sees');
    assert.ok(routinesDoc.includes('the server answers it itself, from the decision the window makes, whether or not a Rundock window is open'),
      'the routines page says a read raises no card with no window');
    assert.ok(routinesDoc.includes(GRANT_SENTENCE), 'the routines page says which crossings a standing folder grant answers with no card');
    assert.ok(routinesDoc.includes(STILL_CARDS_SENTENCE), 'and that everything else the hook graded still raises a card');
    assert.ok(!routinesDoc.includes('Anything the hook graded (a place outside the workspace'),
      'and no longer says every place outside the workspace raises a card, which a standing folder grant answers without one');
    assert.ok(!graderSrc.includes('client-side, and nowhere else'), 'the module no longer says the policy runs only in the browser');
    assert.ok(flat(graderSrc).includes('two layers read it: the window, and the server bridge (serverAnswer in lib/http-router.js)'), 'it says who reads it');
    assert.ok(flat(chatSrc).includes('answers a low-risk read and a saved "Always allow" itself, so either reaches this branch only when the server did not answer it'), 'the window says what reaches it');
    assert.ok(routerSrc.includes("require('../public/permissions.js')"), 'the server requires the module the window loads');
  });

  test('and the server does it: a router with no window answers a read with no card, and cards what is not one', async () => {
    const dir = useWorkspace({});
    const { put, pending, sent, done } = routerWithNoWindow();
    try {
      assert.deepStrictEqual(await put({ tool_name: 'Bash', tool_input: { command: 'ls -la' } }), { allow: true, reason: 'read-only' }, 'a read is answered');
      assert.deepStrictEqual(sent, [], 'with no card sent toward a window');
      assert.strictEqual(pending.size, 0, 'and nothing left waiting');
      for (const body of [
        { tool_name: 'Bash', tool_input: { command: 'npm run build' } },
        { tool_name: 'Bash', tool_input: { command: 'cat /elsewhere/notes.md' }, boundary: true, crossings: [{ path: '/elsewhere/notes.md' }] },
      ]) {
        assert.strictEqual(await put(body), null, `waits for a card: ${JSON.stringify(body)}`);
      }
      assert.strictEqual(pending.size, 2, 'both wait');
      assert.deepStrictEqual(sent.map((m) => m.type), ['control_request', 'control_request'], 'each as a card');
      const month = new Date().toISOString().slice(0, 7);
      const events = path.join(dir, '.rundock', 'state', `events-${month}.jsonl`);
      assert.ok(await waitFor(() => fs.existsSync(events) && fs.readFileSync(events, 'utf-8').includes('"reason":"read-only"')),
        'and the allow is recorded with its reason');
    } finally {
      done();
    }
  });

  test('and a standing folder grant answers only the crossings the routines page says, with no card', async () => {
    // The tools the page names are the hook's file tools, the ones whose
    // crossing a stored grant may answer, and a shell command's crossing never
    // is one: the hook marks it not grantable.
    const hook = require('../../scripts/permission-hook.js');
    const hookSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'permission-hook.js'), 'utf-8');
    const map = hookSrc.match(/const FILE_TOOL_PATH_FIELD = \{([\s\S]*?)\};/);
    assert.ok(map, 'the hook still keeps its file tools in FILE_TOOL_PATH_FIELD');
    assert.deepStrictEqual([...map[1].matchAll(/(\w+):/g)].map((m) => m[1]).sort(), [...GRANT_TOOLS].sort(), 'the page names every file tool and no other');
    const dir = useWorkspace({});
    const granted = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'doc-claims-grant-'));
    const file = path.join(granted, 'notes.md');
    for (const tool of GRANT_TOOLS) {
      const access = hook.classifyFileAccess(tool, { file_path: file, notebook_path: file, path: file }, dir);
      assert.ok(access && access.where === 'outside' && access.grantable !== false, `${tool}: a crossing a grant may answer`);
    }
    const shell = hook.classifyShellAccess('Bash', { command: `cat ${file}` }, dir);
    assert.ok(shell && shell.where === 'outside' && shell.grantable === false, 'a shell command\'s crossing is never one');

    // And the router does it: with the folder granted, a file tool's crossing
    // into it is answered with no card, while the same place reached by a
    // shell command, and a place the grant does not cover, wait for a card.
    require('../../lib/workspace/boundary.js').addBoundaryGrant(granted);
    const { put, pending, sent, done } = routerWithNoWindow();
    try {
      const crossing = (p) => ({ boundary: true, resolved_path: p, crossings: [{ path: p }] });
      assert.deepStrictEqual(await put({ tool_name: 'Read', tool_input: { file_path: file }, ...crossing(file) }),
        { allow: true, reason: 'standing-folder-grant' }, 'a file tool\'s crossing the grant covers is answered');
      assert.deepStrictEqual(sent, [], 'with no card sent toward a window');
      const elsewhere = path.join(path.dirname(granted), 'not-granted', 'notes.md');
      for (const body of [
        { tool_name: 'Bash', tool_input: { command: `cat ${file}` }, ...crossing(file), grantable: false },
        { tool_name: 'Read', tool_input: { file_path: elsewhere }, ...crossing(elsewhere) },
      ]) {
        assert.strictEqual(await put(body), null, `waits for a card: ${JSON.stringify(body)}`);
      }
      assert.deepStrictEqual(sent.map((m) => m.type), ['control_request', 'control_request'], 'each as a card');
      assert.strictEqual(pending.size, 2, 'and both wait');
    } finally {
      done();
      fs.rmSync(granted, { recursive: true, force: true });
    }
  });
});

describe('ARCHITECTURE.md: the server applies a saved "Always allow" itself, with or without a window', () => {
  // The claim a person who saved an answer relies on: a routine with no
  // window open is not left waiting on a card they already answered, and
  // nothing but what Rundock saved is applied. Pinned by a router with no
  // window wired to it, a turn held on the answer-file guard, and a key saved
  // through the store's own writer.
  const guard = require('../../lib/workspace/answer-file-guard.js');
  const boundary = require('../../lib/workspace/boundary.js');
  const config = require('../../lib/config.js');
  const LEAD = '**The server applies a saved "Always allow" itself, with or without a window, and only as Rundock wrote it.**';
  const at = architecture.indexOf(LEAD);
  const passage = at >= 0 ? architecture.slice(at, architecture.indexOf('\n', at)) : '';
  const routerSrc = fs.readFileSync(path.join(ROOT, 'lib', 'http-router.js'), 'utf-8');
  const graderSrc = fs.readFileSync(path.join(ROOT, 'public', 'permissions.js'), 'utf-8');
  const chatSrc = fs.readFileSync(path.join(ROOT, 'public', 'views', 'chat.js'), 'utf-8');
  const flat = (src) => src.replace(/\n\s*\/\/ ?/g, ' ').replace(/\s+/g, ' ');

  test('the audit section, the routines page and the comments say it', () => {
    assert.ok(passage.length > LEAD.length, 'the paragraph is in the audit section');
    assert.ok(passage.includes('`serverAnswer` gives `decidePermission` those saved answers, the request\'s `code_mode_verdict` and the request itself exactly as the window gives them'),
      'it says the server makes the window\'s decision');
    assert.ok(passage.includes('A saved PowerShell key is matched part by part here as in the window (below), so with `PowerShell:Set-Content` and `PowerShell:npm` saved, `Set-Content a.md x; npm test` is answered at once though it has no key of its own.'),
      'it says a saved PowerShell key is matched part by part on the server');
    assert.ok(routerSrc.includes('decision.decidePermission(risk, key, savedAnswers(workspace), verdict, { toolName: data.tool_name, input })'),
      'and the router hands the decision the request');
    assert.ok(passage.includes("answered `{ allow: true, reason: 'always-allowed' }` at once, whether or not a window is connected"), 'it says a window is not needed');
    assert.ok(passage.includes('a high-risk command still cards, ahead of every saved answer in `decidePermission`'), 'it says high risk still cards');
    assert.ok(passage.includes('an Asks-once verdict is answered only by its own saved rule key, never by a binary key such as `Bash:git`'), 'it says what answers an Asks once');
    assert.ok(passage.includes('So `savedAnswers` applies none while no turn\'s guard watches the workspace, runs `checkAnswerFilesNow` first'), 'it says the check comes first');
    assert.ok(passage.includes('and then reads that baseline (`answerFileBaseline` in `lib/workspace/answer-file-guard.js`) rather than the file'), 'it says what is read');
    assert.ok(passage.includes("Rundock's own writes of the file build on what the guard has accepted, never on the file as it stands (`answerFileToBuildOn`"), 'it says what a writer builds on');
    assert.ok(passage.includes("The saved answers are those of the request's own workspace, never the open one's: a routine run's is the folder it started in"), 'it says whose answers apply');
    assert.ok(routinesDoc.includes('the server applies that answer itself, whether or not a Rundock window is open, so a routine never waits on a card for something you already allowed'),
      'the routines page says a saved answer holds with no window');
    assert.ok(flat(graderSrc).includes('auto-allow POLICY for low-risk read-only commands and saved "Always allow" answers lives here and only here'), 'the module says the policy covers saved answers');
    assert.ok(flat(chatSrc).includes('and a request a saved "Always allow" covers, are answered by the server before they get here, with or without a window'),
      'the approvals dock\'s branch says what reaches it');
    // The order the paragraph states is the order the code keeps.
    const body = routerSrc.slice(routerSrc.indexOf('function savedAnswers('), routerSrc.indexOf('function requestWorkspace('));
    const order = ['guard.answerFilesWatched(workspace)', 'guard.checkAnswerFilesNow(workspace)', 'guard.answerFileBaseline('].map((n) => body.indexOf(n));
    assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], `watched, then checked, then the baseline read: ${order}`);
    assert.ok(!body.includes('readToolAllows'), 'and never the file as it stands');
  });

  test('and the server does it: a router with no window applies a saved key while a turn is guarded, never a key planted before a save, and nothing once no turn is guarded', async () => {
    // A turn's guard watches the home folder's shell startup files, and the
    // test preload fails the run if any of them is the account's own
    // (test/helpers/account-home-refused.js). So the guard is given a made-up
    // home for this test only, as made-up-home.js gives a whole file one:
    // HOME, the desktop layout that puts Rundock's record there too, and no
    // ZDOTDIR or XDG_CONFIG_HOME. Put back once the turn is released.
    const home = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'doc-claims-home-')));
    const ENV = ['HOME', 'RUNDOCK_ELECTRON', 'ZDOTDIR', 'XDG_CONFIG_HOME'];
    const was = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    process.env.HOME = home;
    process.env.RUNDOCK_ELECTRON = '1';
    delete process.env.ZDOTDIR;
    delete process.env.XDG_CONFIG_HOME;
    const restore = () => {
      for (const k of ENV) { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; }
      fs.rmSync(home, { recursive: true, force: true });
    };
    useWorkspace({});
    const ws = config.getWorkspace();
    const command = { tool_name: 'Bash', tool_input: { command: 'python3 tools/report.py' } };
    const { put, pending, sent, done } = routerWithNoWindow();
    let turn;
    // Guarded for the conversation the router's token names, as every Claude
    // turn is: the server applies a conversation's saved answers only from
    // the workspace whose guard holds that conversation's turn.
    try { turn = guard.acquireAnswerFileGuard(ws, () => {}, { intervalMs: 60 * 60 * 1000, convoId: 'doc-claims-read' }); } catch (e) { restore(); throw e; }
    let released = false;
    try {
      assert.strictEqual(await put(command), null, 'with nothing saved, it waits for a card');
      boundary.addToolAllow('Bash:python3');
      assert.deepStrictEqual(await put(command), { allow: true, reason: 'always-allowed' }, 'once saved, it is answered');
      // A turn guarded for another conversation does not bind this one.
      const other = guard.acquireAnswerFileGuard(ws, () => {}, { intervalMs: 60 * 60 * 1000, convoId: 'doc-claims-other' });
      turn.release();
      try {
        assert.strictEqual(await put(command), null, 'with only another conversation\'s turn guarded, it waits for a card');
      } finally {
        turn = guard.acquireAnswerFileGuard(ws, () => {}, { intervalMs: 60 * 60 * 1000, convoId: 'doc-claims-read' });
        other.release();
      }
      assert.deepStrictEqual(await put({ tool_name: 'Bash', tool_input: { command: 'python3 tools/report.py && rm -rf build' } }), null, 'a high-risk line under the same key waits');
      // A key written straight to the file, as a script would, and then a
      // save of another key through the store's own writer: the save never
      // carries the planted key, so the router never answers it.
      const file = boundary.boundaryPermissionsPath();
      const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
      fs.writeFileSync(file, JSON.stringify({ ...data, allowedTools: [...data.allowedTools, 'Bash:node'] }, null, 2));
      boundary.addToolAllow('Bash:echo');
      assert.strictEqual(await put({ tool_name: 'Bash', tool_input: { command: 'node scripts/build.js' } }), null, 'a command under the planted key waits');
      assert.ok(!boundary.readToolAllows().includes('Bash:node') && boundary.readToolAllows().includes('Bash:echo'), 'the save wrote the file without the planted key');
      turn.release();
      released = true;
      assert.strictEqual(await put(command), null, 'with no turn guarded, the saved key answers nothing');
      assert.strictEqual(pending.size, 5, 'each one it did not answer waits on a card');
      assert.deepStrictEqual(sent.map((m) => m.type), ['control_request', 'control_request', 'control_request', 'control_request', 'control_request']);
    } finally {
      if (!released) turn.release();
      boundary.removeToolAllow('Bash:python3');
      boundary.removeToolAllow('Bash:echo');
      done();
      restore();
    }
  });
});

// THREE SPELLINGS IN AN INLINE SCRIPT THAT NAME NO PLACE. The audit section and
// the comment above literalIsPlace say what the hook does with each; the hook
// is asked about the examples they name, beside the cards it keeps.
describe('ARCHITECTURE.md and the hook: three spellings in an inline script name no place', { skip: process.platform === 'win32' && 'bash on a macOS or Linux host' }, () => {
  const hook = require('../../scripts/permission-hook.js');
  const hookSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'permission-hook.js'), 'utf-8').replace(/\s*\n\s*\/\/\s*/g, ' ');
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'doc-claims-inline-')));
  after(() => fs.rmSync(ws, { recursive: true, force: true }));
  const bash = (command, opts = {}) => hook.classifyShellAccess('Bash', { command }, ws, [], path.dirname(ws), false, opts);
  const scan = (body) => bash(`python3 - <<'EOF'\n${body}\nEOF`);

  test('the page and the comment say each rule', () => {
    for (const said of [
      'a word that starts with two backslashes is not a network name',
      '`\\\\server\\share` included',
      'A literal joined by `+` onto a name the code gives one plain string, once, at the top level',
      'is judged as the whole path, `/ws/etc/x`, and not alone',
      'leave the piece judged alone as before',
      'is Python\'s formatting operator, so `"%d" % (n/len(t))` runs nothing',
    ]) assert.ok(architecture.includes(said), `the page says: ${said}`);
    for (const said of [
      'THREE SPELLINGS THAT NAME NO PLACE',
      'is judged as the whole path, `/ws/etc/x`, not alone',
      'not a network name: `\'\\\\n\\\\n\'` is text. A Windows host and PowerShell keep `\\\\server\\share`',
      'is Python\'s formatting: `"%d" % (n/len(t))` runs nothing',
    ]) assert.ok(hookSrc.includes(said), `the hook says: ${said}`);
  });

  test('and the hook does what they say, and keeps the cards beside it', () => {
    assert.strictEqual(scan(`V = "${ws}"\nopen(V + "/etc/x", "w")`), null, 'a piece joined onto a name given the workspace once');
    assert.ok(scan(`V = "${ws}"\nV = "/"\nopen(V + "/etc/x", "w")`), 'a name assigned again');
    assert.ok(scan('import sys\nV = sys.argv[1]\nopen(V + "/etc/x", "w")'), 'a name taken from outside');
    assert.strictEqual(scan("t = 'a'\nparts = t.split('\\\\n\\\\n')"), null, 'two backslashes');
    assert.ok(bash("cp a '\\\\server\\share\\x'", { platform: 'win32' }), 'a network path on a Windows host');
    assert.strictEqual(scan('t = "a"\nprint("%d" % (100*(1-0)/len(t)))'), null, 'Python\'s % formatting');
    assert.ok(bash("ruby <<'RB'\nputs %x(cat /etc/hosts)\nRB"), 'Ruby\'s %x( ) runs its body');
  });
});

// ---------------------------------------------------------------------------
// ARCHITECTURE.md and the hook's own comment: a file tool's write into the
// workspace's agents and skills folders is refused
// ---------------------------------------------------------------------------

describe('the workspace\'s agents and skills are refused to file tools, as the page and the hook say', () => {
  const HEADING = '**A file tool\'s write into the workspace\'s own agents and skills is refused outright, in every run.**';
  const passage = (() => {
    const at = architecture.indexOf(HEADING);
    return at < 0 ? '' : architecture.slice(at, architecture.indexOf('\n', at));
  })();

  test('the page says which folders, which tools, which runs and why, and names the check', () => {
    assert.ok(passage, 'ARCHITECTURE.md has the passage');
    for (const said of [
      'changed only by Doc (`rundock-guide`)',
      'A Write, Edit, MultiEdit or NotebookEdit whose target is in the workspace\'s `.claude/agents/` or `.claude/skills/`, or is one of those folders',
      'before any card, saved answer, folder grant or mode can answer it',
      'in Notes and Code mode, in a conversation and in a routine',
      '`isWorkspaceTeamFolderEdit` in `scripts/permission-hook.js`',
      '--dangerously-skip-permissions',
      'a neighbor such as `.claude/agents-old/` or `.claude/commands/` does not',
    ]) assert.ok(passage.includes(said), `the page says: ${said}`);
    assert.ok(!architecture.includes('they live with the agents and skills, which are ordinary workspace files'),
      'the page no longer calls the agents and skills ordinary workspace files');
  });

  test('the comment above CLAUDE_EDIT_TOOLS says the same, and no longer that workspace edits go unblocked', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts', 'permission-hook.js'), 'utf-8');
    const end = src.indexOf('const CLAUDE_EDIT_TOOLS');
    const comment = src.slice(src.lastIndexOf('// Deny a direct file edit to the GLOBAL', end), end).replace(/\n\/\/ ?/g, ' ');
    assert.ok(comment.includes('The workspace\'s own .claude/agents and .claude/skills are refused to these tools too (isWorkspaceTeamFolderEdit)'), comment);
    assert.ok(comment.includes('changed only by Doc\'s SAVE_AGENT / SAVE_SKILL markers'), comment);
    assert.ok(!/NOT blocked/.test(comment), 'the old claim is gone');
  });

  test('and the check the page names does what the page says', () => {
    const { isWorkspaceTeamFolderEdit } = require('../../scripts/permission-hook.js');
    const ws = path.join(require('node:os').tmpdir(), 'doc-claims-team-folders');
    for (const tool of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']) {
      for (const target of [path.join(ws, '.claude', 'agents', 'helper.md'), path.join(ws, '.claude', 'skills', 'example', 'SKILL.md'), path.join(ws, '.claude', 'agents')]) {
        assert.strictEqual(isWorkspaceTeamFolderEdit(tool, { file_path: target, notebook_path: target }, ws), true, `${tool} ${path.relative(ws, target)}`);
      }
    }
    for (const target of [path.join(ws, '.claude', 'agents-old', 'x.md'), path.join(ws, '.claude', 'commands', 'x.md')]) {
      assert.strictEqual(isWorkspaceTeamFolderEdit('Write', { file_path: target }, ws), false, `a neighbor: ${path.relative(ws, target)}`);
    }
    for (const tool of ['Read', 'Glob', 'Grep']) {
      assert.strictEqual(isWorkspaceTeamFolderEdit(tool, { file_path: path.join(ws, '.claude', 'agents', 'helper.md'), path: path.join(ws, '.claude', 'agents') }, ws), false, `${tool} reads`);
    }
  });
});

// ---------------------------------------------------------------------------
// scaffold/rundock-guide.md: a change Doc makes when another agent brought it in
// ---------------------------------------------------------------------------

describe('rundock-guide.md: when another agent brought Doc in, a change is asked for, not reported as made', () => {
  // In a hand-off every save or delete marker raises a card, and Doc's reply is
  // written before anyone answers it, so the reply must not say it is done.
  const guide = fs.readFileSync(path.join(ROOT, 'scaffold', 'rundock-guide.md'), 'utf-8');
  const section = (() => {
    const from = guide.indexOf('## Delegated tasks');
    const to = guide.indexOf('\n## ', from + 1);
    return from < 0 ? '' : guide.slice(from, to < 0 ? undefined : to);
  })();
  const flat = section.replace(/\s+/g, ' ');

  test('Doc is told each change waits for the person\'s Allow on a card', () => {
    assert.ok(flat.includes('When another agent brought you in, each change waits for the person.'), 'the rule opens with when it applies');
    assert.ok(flat.includes('Rundock shows the person a card for every save or delete marker in your reply, and nothing is written until they press Allow on it.'), 'what the card does');
  });

  test('Doc says it has asked, and never that a change is made', () => {
    assert.ok(flat.includes('say that you have asked for each change and that it is made once they allow it on the card below'), 'asked, not done');
    assert.ok(flat.includes('Never say an agent or skill has been created, saved, updated or deleted.'), 'no outcome claimed');
  });

  test('the outcome is Rundock\'s to tell', () => {
    assert.ok(flat.includes('Rundock tells the next turn what the person decided'), 'the next turn hears it from Rundock');
  });

  test('the rule is about a hand-off only, and the file says nothing of a card for a direct conversation', () => {
    const outside = guide.slice(0, guide.indexOf('## Delegated tasks')) + guide.slice(guide.indexOf('\n## ', guide.indexOf('## Delegated tasks') + 1));
    const outsideFlat = outside.replace(/\s+/g, ' ');
    assert.ok(!outsideFlat.includes('each change waits for the person'), 'the rule appears only in the hand-off section');
    assert.ok(!outsideFlat.includes('nothing is written until they press Allow'), 'no card is promised for a direct conversation');
    const dashes = [0x2013, 0x2014].map((c) => String.fromCharCode(c));
    assert.ok(!dashes.some((d) => section.includes(d)), 'no em or en dashes');
  });
});

// ---------------------------------------------------------------------------
// scaffold/rundock-guide.md: Doc types <, > and & as the characters themselves
// ---------------------------------------------------------------------------

describe('rundock-guide.md: Doc types <, > and & as the characters themselves', () => {
  // Rundock shows and saves exactly what Doc types. A draft written with
  // `&lt;client&gt;` reaches the person as the entities, in text they are asked
  // to approve, and a marker opened as `&lt;!--` is not a marker, so the change
  // it asks for never happens. One line in the Formatting list says so.
  const guide = fs.readFileSync(path.join(ROOT, 'scaffold', 'rundock-guide.md'), 'utf-8');
  const RULE = '- Type `<`, `>` and `&` as the characters themselves in replies, drafts and marker bodies, never as HTML entities (`&lt;`, `&gt;`, `&amp;`): Rundock shows and saves exactly what you type. Write an entity only where the file itself needs one, such as inside HTML.';
  const section = (() => {
    const from = guide.indexOf('## Communication style');
    const to = guide.indexOf('\n## ', from + 1);
    return from < 0 ? '' : guide.slice(from, to < 0 ? undefined : to);
  })();
  // The items under **Formatting:**, up to the first line that is not one.
  const formatting = (() => {
    const lines = section.split('\n');
    const from = lines.indexOf('**Formatting:**');
    const items = [];
    for (let i = from + 1; from >= 0 && i < lines.length && lines[i].startsWith('- '); i++) items.push(lines[i]);
    return items;
  })();
  const rule = formatting.find((item) => item.includes('HTML entities')) || '';

  test('the Formatting list tells Doc to type <, > and & as themselves, never as entities, because Rundock shows and saves what it types', () => {
    assert.ok(rule, `a Formatting item under Communication style is about HTML entities: ${JSON.stringify(formatting)}`);
    assert.ok(rule.includes('Type `<`, `>` and `&` as the characters themselves in replies, drafts and marker bodies'), 'the characters as themselves, and where');
    assert.ok(rule.includes('never as HTML entities (`&lt;`, `&gt;`, `&amp;`)'), 'never as the entities, each one named');
    assert.ok(rule.includes('Rundock shows and saves exactly what you type'), 'why: what Doc types is what is shown and saved');
  });

  test('the same line keeps an entity where the file itself needs one, such as inside HTML', () => {
    assert.ok(rule.includes('Write an entity only where the file itself needs one, such as inside HTML.'), `the exception is in the same line: ${rule}`);
  });

  test('the line is added once, to the Formatting list, and the rest of Communication style is as it was', () => {
    assert.deepStrictEqual(section.trimEnd().split('\n'), [
      '## Communication style',
      '',
      '**Tone:** Direct and practical. Say what to do, then do it. Assume competence. Don\'t over-explain unless asked. When something isn\'t possible, say so plainly.',
      '',
      '**Formatting:**',
      '- Never use em dashes or en dashes. Use colons, commas, full stops, or restructure the sentence',
      '- No markdown headers in chat responses. Use bold for emphasis instead',
      '- Keep responses short. Lead with the answer, not the reasoning',
      RULE,
      '',
      '**Banned patterns:**',
      '- No filler openers: "I\'d be happy to help", "Great question!", "Certainly", "Absolutely"',
      '- No "Let\'s" as a sentence opener',
      '- No exclamation marks unless genuinely warranted (one per conversation maximum)',
      '- Never use: "leverage", "streamline", "empower", "utilize", "robust", "seamless", "dive into", "I\'m here to"',
    ]);
    assert.strictEqual(guide.split(RULE).length - 1, 1, 'the line is in the guide once');
    assert.ok(!guide.replace(section, '').includes('HTML entities'), 'no other section says it');
  });

  test('a workspace still holding Doc without the line is given it on the next sync', () => {
    // Every existing workspace holds Doc as the last release shipped it, and
    // Rundock overwrites that copy when it differs from the shipped file.
    const scaffold = require('../../lib/workspace/scaffold.js');
    assert.ok(guide.includes(`\n${RULE}\n`), 'the shipped guide carries the line');
    const dir = makeWorkspace({ agents: { 'rundock-guide': guide.replace(`\n${RULE}\n`, '\n') } });
    scaffold.scaffoldWorkspace(dir);
    const deployed = fs.readFileSync(path.join(dir, '.claude', 'agents', 'rundock-guide.md'), 'utf-8');
    assert.strictEqual(deployed, guide, 'the deployed Doc is the shipped one, byte for byte');
  });

  test('the line Doc reads and repeats is in UK spelling, with no em or en dashes', () => {
    assert.ok(rule, 'the line is there to check');
    const dashes = [0x2013, 0x2014].map((c) => String.fromCharCode(c));
    assert.ok(!dashes.some((d) => rule.includes(d)), 'no em or en dashes');
    assert.doesNotMatch(rule, /iz(?:e|es|ed|ing|ation)\b|yz(?:e|es|ed|ing)\b|\b(?:color|behavior|favor|honor|center|catalog|canceled|traveled|license)\b/i, 'UK spelling');
  });
});

// ---------------------------------------------------------------------------
// scaffold/rundock-guide.md: a routine is made with Add routine, and a block
// written by hand waits for the person's approval
// ---------------------------------------------------------------------------

describe('rundock-guide.md: a routine is made with Add routine, and a block written by hand waits for approval', () => {
  // Doc's guide showed routines only as hand-written YAML, with an example
  // that ran no skill, and never named the form that makes one in a step and
  // approves it as it saves. The prompt the guide quotes is checked against
  // the form's own model and the example against Rundock's own parser, so
  // neither can drift from what the form writes.
  const editorModel = require('../../public/routine-editor-model.js');
  const { parseRoutines } = require('../../lib/agents/discovery.js');
  const guide = fs.readFileSync(path.join(ROOT, 'scaffold', 'rundock-guide.md'), 'utf-8');
  const section = (() => {
    const from = guide.indexOf('\n### Routines\n');
    const to = guide.indexOf('\n#', from + 1);
    return from < 0 ? '' : guide.slice(from, to < 0 ? undefined : to);
  })();
  const flat = section.replace(/\s+/g, ' ');
  const formPrompt = (slug) => editorModel.routineDraft({
    skill: { slug, name: 'Example skill' }, agentId: 'example-agent', frequency: 'day', time: '09:00', runOn: 'local',
  }).prompt;

  test('the routines coverage leads with Add routine, under Routines in the rail and on the agent\'s page', () => {
    assert.ok(section, 'the guide has a Routines section');
    assert.ok(flat.includes('The normal way to add one is Add routine'), 'the form is the normal way');
    assert.ok(flat.includes('Routines in the rail'), 'it is under Routines in the rail');
    assert.ok(flat.includes('on the agent\'s page'), 'and on the agent\'s page');
    assert.ok(flat.includes('writes the routine into the agent file'), 'the form writes the agent file');
    assert.ok(flat.indexOf('Add routine') < flat.indexOf('`routines:` block'), 'the form comes before any block written by hand');
  });

  test('a routine made there is approved when it is saved, and runs its skill with the prompt the form writes', () => {
    assert.ok(flat.includes('A routine made there is approved when it is saved'), 'approved on save');
    const quoted = flat.match(/runs its skill with the prompt `([^`]+)`/);
    assert.ok(quoted, 'the guide quotes the prompt a routine runs its skill with');
    assert.strictEqual(quoted[1].replace('<skill>', 'example-skill'), formPrompt('example-skill'),
      'the quoted prompt is the one the form writes');
    assert.ok(flat.includes('a skill meant to run as a routine should treat that wording as its routine trigger'),
      'a skill written to run as a routine knows the words it is started with');
  });

  test('a block written by hand is only for a routine that runs no skill, needs enabled: true, and waits in Routines until approved', () => {
    assert.ok(flat.includes('point them to Add routine rather than writing a `routines:` block'), 'Doc points to the form first');
    assert.ok(flat.includes('Write one yourself only for a routine that runs no skill'), 'a block is written only for a routine that runs no skill');
    assert.ok(flat.includes('`enabled: true`'), 'a block written by hand says it needs enabled: true');
    assert.ok(flat.includes('a block written by hand waits in Routines until the person approves it'), 'and that it waits for the person\'s approval');
  });

  test('the example is shaped like a routine the form makes, and the field table points to the Routines section', () => {
    const example = guide.match(/```yaml\n---\n([\s\S]*?)\n---\n/);
    assert.ok(example, 'the agent frontmatter example is there');
    const routines = parseRoutines(example[1]);
    assert.strictEqual(routines.length, 1, 'the example carries one routine');
    const [routine] = routines;
    assert.ok(routine.skill, 'the example routine runs a skill');
    assert.strictEqual(routine.prompt, formPrompt(routine.skill), 'with the prompt the form writes for that skill');
    assert.strictEqual(routine.enabled, true, 'and is switched on, as a routine the form makes is');
    const row = guide.split('\n').find((line) => line.startsWith('| `routines` |')) || '';
    assert.ok(row.includes('see Routines below'), `the field table's routines row points to the Routines section: ${row}`);
  });

  test('the section Doc reads and repeats is in UK spelling, with no em or en dashes', () => {
    assert.ok(section, 'the section is there to check');
    const dashes = [0x2013, 0x2014].map((c) => String.fromCharCode(c));
    assert.ok(!dashes.some((d) => section.includes(d)), 'no em or en dashes');
    assert.doesNotMatch(section, /iz(?:e|es|ed|ing|ation)\b|yz(?:e|es|ed|ing)\b|\b(?:color|behavior|favor|honor|center|catalog|canceled|traveled|license)\b/i, 'UK spelling');
  });
});

// ---------------------------------------------------------------------------
// ARCHITECTURE.md and the hook's own comment: each shell word is also read as
// bash joins it, and the crossings are the union of both readings
// ---------------------------------------------------------------------------

describe('each shell word is also read as bash joins it, as the page and the hook say', () => {
  const HEADING = '**Each word of a shell command is also read as bash joins it.**';
  const passage = (() => {
    const at = architecture.indexOf(HEADING);
    return at < 0 ? '' : architecture.slice(at, architecture.indexOf('\n', at));
  })();

  test('the page says how a word is joined, that home counts quoted or not, that the readings are a union, and what a variable asks', () => {
    assert.ok(passage, 'ARCHITECTURE.md has the passage');
    for (const said of [
      'the hook reads each word as bash forms it, with quotes and escapes taken out and its pieces joined',
      '`~/.claude/".credentials.json"` and `"$HOME/.claude"/.credentials.json` are the file they name',
      '`~`, `$HOME` or `${HOME}` at the start of the joined word is home, quoted or not',
      'The crossings are the union of both readings, so the joined one only adds',
      'A word holding a variable or a substitution asks as a credential file when the text after the last one ends in that file\'s path below home, or is its name straight after it',
      'A line the joined reading cannot read asks',
    ]) assert.ok(passage.includes(said), `the page says: ${said}`);
  });

  test('the comment above shellPathWords says the same, and no longer that quotes are read as written', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts', 'permission-hook.js'), 'utf-8');
    const end = src.indexOf('function shellPathWords');
    const comment = src.slice(src.lastIndexOf('// The same words, each with where it starts', end), end).replace(/\n\/\/ ?/g, ' ');
    assert.ok(comment.includes('Each word is also read as bash joins it (joinedPathWords)'), comment);
    assert.ok(comment.includes('the crossings are the union of both readings'), comment);
    assert.ok(!comment.includes('quotes as written'), 'the old claim is gone');
    assert.ok(src.includes('function joinedPathWords('), 'the function the comment names is there');
  });
});

// ---------------------------------------------------------------------------
// ARCHITECTURE.md and the hook's own comment: the backups folder, a runtime
// home moved by its variable, and a workspace's own location
// ---------------------------------------------------------------------------

describe('a copy of a secret, a moved runtime home and the workspace\'s own location, as the page and the hook say', () => {
  const HEADING = '**A copy of a secret is a secret, and so are the account and credential files in a runtime home moved by its variable.**';
  const passage = (() => {
    const at = architecture.indexOf(HEADING);
    return at < 0 ? '' : architecture.slice(at, architecture.indexOf('\n', at));
  })();
  const hook = require('../../scripts/permission-hook.js');
  const os = require('node:os');

  function places() {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'doc-claims-secret-places-')));
    const home = path.join(base, 'home');
    const ws = path.join(base, 'ws');
    fs.mkdirSync(path.join(home, '.claude', 'backups'), { recursive: true });
    fs.mkdirSync(ws);
    fs.writeFileSync(path.join(home, '.claude.json'), '{}');
    fs.writeFileSync(path.join(home, '.claude', 'backups', '.claude.json.backup.1700000000000'), '{}');
    fs.writeFileSync(path.join(home, 'notes.md'), 'notes');
    fs.writeFileSync(path.join(ws, 'plain.md'), 'notes');
    fs.symlinkSync(path.join(home, '.claude.json'), path.join(ws, 'link.json'));
    return { base, home, ws, copy: path.join(home, '.claude', 'backups', '.claude.json.backup.1700000000000') };
  }

  test('the page names the backups folder, the moved homes and what was measured, and that a workspace\'s location hides nothing', () => {
    assert.ok(passage, 'ARCHITECTURE.md has the passage');
    for (const said of [
      'Claude Code keeps timed copies of `~/.claude.json` in `~/.claude/backups/`',
      'The folder and everything under it card on any read or write, by every file tool and every shell spelling, in both modes, and listing the folder cards too',
      'Its name lives in `SECRET_RELATIVE_DIRS` in `scripts/permission-hook.js`',
      'What each runtime keeps in the moved folder was measured, not assumed (`scripts/runtime-home-truth/captured-runtime-homes.json`)',
      'with `CLAUDE_CONFIG_DIR` set, Claude Code wrote `.claude.json` and `backups/` into that folder and nothing into the home folder',
      'with `CODEX_HOME` set, Codex wrote its sign-in file, `auth.json`, into that folder and nothing into the home folder',
      'Claude Code\'s credential file was not measured there, because only a real sign-in places it, and is joined as `.credentials.json` on the basis the record states beside that',
      'joining a name that may never appear only adds a card and frees nothing',
      'as well as in the default homes, never in their place, and following the variable only adds',
      'One function, `relocatedRuntimeHomes`, reads the variables: the hook from its own environment, and the server from its own when it writes the block',
      'A block written with a variable set is recognized as Rundock\'s own with it unset, and the reverse',
      '**A workspace\'s own location never hides a secret.**',
      'A workspace that is the home folder, a runtime home, or a folder above either still asks about each secret in it, on a read or a write by any tool and any shell spelling',
      'A workspace path that is a link, or sits under a linked folder, and leads to a secret asks as the secret',
    ]) assert.ok(passage.includes(said), `the page says: ${said}`);
  });

  test('the comment above RELOCATED_HOMES says the same', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts', 'permission-hook.js'), 'utf-8');
    const end = src.indexOf('const RELOCATED_HOMES');
    const comment = src.slice(src.lastIndexOf('// `CLAUDE_CONFIG_DIR` and `CODEX_HOME` move', end), end).replace(/\n\/\/ ?/g, ' ');
    assert.ok(comment.includes('What each runtime keeps there was MEASURED, not assumed'), comment);
    assert.ok(comment.includes('One entry is joined unmeasured, on a basis the record states'), comment);
    assert.ok(comment.includes('AS WELL AS THE DEFAULT HOMES, NEVER IN PLACE OF THEM'), comment);
    assert.ok(comment.includes('it ONLY ADDS'), comment);
  });

  test('the backups folder and a copy in it are secrets, read whole, listed or named', () => {
    const p = places();
    try {
      assert.deepStrictEqual(hook.SECRET_RELATIVE_DIRS, ['backups']);
      assert.strictEqual(hook.classifyFileAccess('Read', { file_path: p.copy }, p.ws, [], p.home).secret, true, 'a copy, by the Read tool');
      const listed = hook.classifyShellAccess('Bash', { command: `ls ${path.dirname(p.copy)}` }, p.ws, [], p.home);
      assert.ok(listed.crossings.some(c => c.secret === true), 'the folder, listed');
    } finally { fs.rmSync(p.base, { recursive: true, force: true }); }
  });

  test('each variable adds its folder\'s entries to the default homes\', the credential files among them', () => {
    const home = path.join(os.tmpdir(), 'doc-claims-home');
    const moved = path.join(os.tmpdir(), 'doc-claims-moved');
    const movedCodex = path.join(os.tmpdir(), 'doc-claims-moved-codex');
    const env = { CLAUDE_CONFIG_DIR: moved, CODEX_HOME: movedCodex };
    const [row, codex] = hook.relocatedRuntimeHomes(env);
    assert.deepStrictEqual([row.variable, row.secrets, row.secretDirs], ['CLAUDE_CONFIG_DIR', ['.claude.json', '.credentials.json'], ['backups']]);
    assert.deepStrictEqual([codex.variable, codex.secrets, codex.secretDirs], ['CODEX_HOME', ['auth.json'], []]);
    const withVariable = hook.secretsRegistry(home, env);
    for (const f of hook.secretsRegistry(home, {})) assert.ok(withVariable.includes(f), `the default entry ${f} stays`);
    for (const f of [path.join(row.root, '.claude.json'), path.join(row.root, '.credentials.json'), path.join(codex.root, 'auth.json')]) {
      assert.ok(withVariable.includes(f), `and the moved ${path.basename(f)} is added`);
    }
  });

  test('a workspace at home asks about its secret, keeps an ordinary file inside, and a link asks as where it leads', () => {
    const p = places();
    try {
      const atHome = hook.classifyFileAccess('Read', { file_path: path.join(p.home, '.claude.json') }, p.home, [], p.home);
      assert.strictEqual(atHome.secret, true, 'the account file, read from a workspace at home');
      assert.strictEqual(atHome.grantDir, null, 'with no folder to remember');
      const written = hook.classifyFileAccess('Write', { file_path: path.join(p.home, '.claude.json'), content: '' }, p.home, [], p.home);
      assert.strictEqual(written.secret, true, 'and written');
      assert.deepStrictEqual(hook.classifyFileAccess('Read', { file_path: path.join(p.home, 'notes.md') }, p.home, [], p.home),
        { where: 'inside', resolvedPath: path.join(p.home, 'notes.md') }, 'an ordinary file stays inside');
      const linked = hook.classifyShellAccess('Bash', { command: 'cat link.json' }, p.ws, [], p.home);
      assert.ok(linked.crossings.some(c => c.secret === true && c.path === path.join(p.home, '.claude.json')), 'a bare link');
      assert.strictEqual(hook.classifyShellAccess('Bash', { command: 'cat plain.md' }, p.ws, [], p.home), null, 'an ordinary file');
    } finally { fs.rmSync(p.base, { recursive: true, force: true }); }
  });
});

// THE SANDBOX REFUSES READS OF THE SIGN-IN FILES WHERE IT IS ON. Both
// documents said it refuses writes only, which stopped being true when the
// block gained a read deny from the same registry. Each claim is read beside
// the block it describes, and the limits are pinned with it.
describe('ARCHITECTURE.md and SECURITY.md: the sandbox refuses reads of the sign-in files where it is on, and the card alone guards them where it is off', () => {
  const { sandboxSettings } = require('../../lib/workspace/scaffold.js');
  const { secretsRegistry } = require('../../scripts/permission-hook.js');
  const HOME = '/Users/someone';
  const WS = '/Users/someone/ws';
  const security = fs.readFileSync(path.join(ROOT, 'SECURITY.md'), 'utf-8');
  const model = security.slice(security.indexOf('## What protects what'), security.indexOf('## Accepted dependency advisories'));
  const passage = architecture.slice(architecture.indexOf('<!-- boundary-registry-start -->'), architecture.indexOf('<!-- boundary-registry-end -->'));
  const start = architecture.indexOf('**The guarantee is the operating-system row, and only that row.**');
  const guarantee = architecture.slice(start, architecture.indexOf('\n', start));

  test('where the sandbox is on, both say it refuses a read of each sign-in file, as the block does', () => {
    const on = sandboxSettings(WS, 'darwin', HOME, ['/tmp/t'], [], 'knowledge');
    assert.strictEqual(on.enabled, true, 'sanity: the Notes mode block turns the sandbox on');
    assert.deepStrictEqual(on.filesystem.denyRead, secretsRegistry(HOME), 'sanity: and refuses reads of every sign-in file');
    assert.match(guarantee, /\*\*governs writes and not reads\*\*, with one exception: a `denyRead` list/,
      'the guarantee names the one read the operating system refuses');
    assert.match(passage, /A read of each, which is all that stealing a token takes, is refused there too/,
      'the registry passage says the operating system refuses the read as well as the write');
    assert.doesNotMatch(passage, /The deny covers writes only/, 'and no longer says the deny covers writes only');
    assert.match(model, /in Notes mode, or wherever the sandbox is on, they refuse a read of the runtimes' sign-in files as well as a write/,
      'the permission model says the same');
  });

  test('where it is off, as in Code mode, both say the card alone guards those reads', () => {
    const off = sandboxSettings(WS, 'darwin', HOME, ['/tmp/t'], [], 'code');
    assert.strictEqual(off.enabled, false, 'sanity: the Code mode block turns nothing on');
    assert.match(passage, /the permission card alone holds the line for reads and writes/,
      'the registry passage says the card alone guards where no block runs');
    assert.match(model, /Code mode without the sandbox relies on the card alone for those reads/,
      'the permission model says Code mode relies on the card alone');
  });

  test('both name the known limit, a runtime that drops the key, and say the hard-link route is closed as measured', () => {
    const on = sandboxSettings(WS, 'darwin', HOME, ['/tmp/t'], [], 'knowledge');
    assert.ok(secretsRegistry(HOME).every((file) => on.filesystem.denyRead.includes(file) && on.filesystem.denyWrite.includes(file)),
      'sanity: each sign-in file is in both denies');
    for (const file of ['credential-reads-real-sandbox.test.js', 'credential-reads-claude-code.test.js']) {
      assert.ok(fs.existsSync(path.join(ROOT, 'test', 'integration', file)), `the measurement the documents cite is there: ${file}`);
    }
    assert.match(passage, /One limit is known: the read deny holds only while the installed runtime honors `denyRead` \(measured on Claude Code [\d.]+; Rundock pins no version/,
      'the registry passage names a runtime that drops the key as the known limit');
    assert.match(passage, /A hard link to a credential file is a closed route in the measured versions: under the shipped block a sandboxed `ln` of one is refused, with the write deny alone it is still refused, and with neither deny the link is made \(`test\/integration\/credential-reads-real-sandbox\.test\.js` and `test\/integration\/credential-reads-claude-code\.test\.js`, recorded in `docs\/evidence\/credential-reads-real-sandbox-evidence\.md`\)/,
      'and gives the three measured hard-link results, citing both runs');
    assert.doesNotMatch(passage, /claims neither outcome/, 'and no longer leaves the hard link unclaimed');
    assert.doesNotMatch(passage, /\beither deny/, 'and claims nothing about the read deny alone');
    assert.match(model, /a runtime version that stops honoring the sandbox's read rule \(Rundock pins none\)/,
      'the permission model names a runtime that drops the key as a known limit');
    assert.match(model, /A hard link to a sign-in file is no way past them in the versions measured: as shipped the sandbox refuses a sandboxed `ln` of one, with its write rule alone it still refuses, and with neither rule the link is made\./,
      'and gives the three measured hard-link results');
    assert.doesNotMatch(model, /not claimed either way/, 'and no longer leaves the hard link unclaimed');
    assert.doesNotMatch(model, /either of its deny rules/, 'and claims nothing about the read rule alone');
  });

  test('the evidence the documents cite records the hard link under all three blocks, and its line citations point where it says', () => {
    const evidence = fs.readFileSync(path.join(ROOT, 'docs', 'evidence', 'credential-reads-real-sandbox-evidence.md'), 'utf-8');
    assert.match(evidence, /^\| As written \(both runs\) \| refused, naming the credential file \| no \|/m, 'refused under the block as written');
    assert.match(evidence, /^\| Without `denyRead` \| refused, naming the destination \| no \|/m, 'refused by the write deny alone');
    assert.match(evidence, /^\| Without either deny's credential entries \| exit 0 \| yes, link count 2 \|/m, 'made with both taken out');
    assert.match(evidence, /^So the route is closed in the measured versions: under the block as written a sandboxed `ln` of each file is refused, with the write deny alone it is still refused, and with neither deny the link is made\. The block with the read deny alone was not run\.$/m,
      'and its summary gives only the three measured results');
    assert.doesNotMatch(evidence, /either deny refuses it on its own/, 'and claims nothing about the read deny alone');
    const live = fs.readFileSync(path.join(ROOT, 'test', 'integration', 'credential-reads-claude-code.test.js'), 'utf-8').split('\n');
    const cited = [
      ['lines 63 to 67', 63, /sandboxSettings\(ws, 'darwin', home, undefined, \[\], 'knowledge'\)/],
      ['lines 63 to 67', 67, /'settings\.local\.json'\), `\$\{JSON\.stringify\(\{ sandbox: block \}/],
      ['lines 68 and 132 to 134', 68, /'settings\.json'\), `\$\{JSON\.stringify\(\{ sandbox: \{ filesystem: \{ denyRead: \[other\] \} \} \}/],
      ['lines 68 and 132 to 134', 132, /test\('a file named only in the other project layer\\'s read deny is refused too/],
      ['lines 117 to 122', 117, /test\('each credential file is refused for reads, by its plain path, a quoted one, and a link in the workspace'/],
      ['lines 117 to 130', 124, /test\('a file beside each, which no list names, reads'/],
    ];
    for (const [words, line, re] of cited) {
      assert.ok(evidence.includes(words), `the evidence cites ${words}`);
      assert.match(live[line - 1], re, `and line ${line} of the Claude Code test is what it cites`);
    }
  });
});

describe('the changelog names the change to approval cards', () => {
  // Located by the entry it follows, not by the section's name: the release
  // script renames "## Unreleased" to a version, and the line must survive that.
  const ASKED_BY = '- **Approvals say who asked:** each approval card in a conversation now names the agent that asked for it, with their avatar. A card\'s buttons wait half a second after it appears or moves, so a click meant for one card can\'t land on the next.';
  test('one entry, worded exactly, under Changed and straight after the handovers entry', () => {
    const lines = changelog.split(/\r?\n/);
    const at = lines.indexOf(ASKED_BY);
    assert.ok(at >= 0, 'the changelog has the entry, worded exactly');
    assert.strictEqual(lines.lastIndexOf(ASKED_BY), at, 'and has it once');
    assert.ok(lines[at - 1].startsWith('- **Handovers you can follow:**'), `it follows the handovers entry, not: ${lines[at - 1]}`);
    const heading = lines.slice(0, at).reverse().find((l) => l.startsWith('### ') || l.startsWith('## '));
    assert.strictEqual(heading, '### Changed', 'under the Changed heading');
  });
});

// ---------------------------------------------------------------------------
// scaffold/rundock-guide.md and scaffold/rundock-skills.md: a hint to list
// files says where
// ---------------------------------------------------------------------------

describe('Doc\'s guide and skill steps: every hint to run ls names a place in the workspace', () => {
  // A bare "Run `ls`" leaves Doc to pick the folder, and a folder outside the
  // workspace shows the person a card asking for access.
  const read = (name) => fs.readFileSync(path.join(ROOT, 'scaffold', name), 'utf-8');
  const codeSpans = (line) => [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const listingLines = (text) => text.split('\n').filter((line) => codeSpans(line).some((span) => /(?:^|[\s;&|])ls(?=\s|$)/.test(span)));
  // The workspace's own .claude folder, so never one under another path.
  const namesPlace = (line) => line.includes('workspace root') || /(?:^|[\s`(])(?:\.\/)?\.claude(?=[/\s`)]|$)/.test(line);
  const placeless = (text) => listingLines(text).filter((line) => !namesPlace(line));

  for (const name of ['rundock-guide.md', 'rundock-skills.md']) {
    test(`${name}: each line holding the command says where to run it`, () => {
      const text = read(name);
      assert.ok(listingLines(text).length >= 2, 'the hints are found, so the check has lines to read');
      assert.deepStrictEqual(placeless(text), [], 'no hint leaves the place out');
    });

    test(`${name}: a planted hint that names no place is caught`, () => {
      const planted = [
        'Run `ls`',
        '- [ ] The paths are real (verify with `ls`)',
        'Run `ls -la` if unsure what exists.',
        'Run `ls ~/.claude/skills/` to see them.',
        'Run `ls ../other/.claude/` to see them.',
      ];
      const before = placeless(read(name));
      assert.deepStrictEqual(placeless(`${read(name)}\n${planted.join('\n')}\n`), [...before, ...planted], 'each planted line is reported');
    });
  }

  test('a hint that names the workspace root or its .claude folder passes', () => {
    const fine = ['Run `ls` on the workspace root.', 'Run `ls .claude/skills/` first.', 'Run `ls` on `.claude/`.'];
    assert.deepStrictEqual(listingLines(fine.join('\n')), fine, 'each is seen as a hint');
    assert.deepStrictEqual(placeless(fine.join('\n')), [], 'and none is reported');
  });
});

// ---------------------------------------------------------------------------
// scaffold/rundock-guide.md and scaffold/rundock-skills.md: a skill is made
// from the workspace's own files
// ---------------------------------------------------------------------------

describe('Doc\'s guide and skill steps: a skill is made from the workspace\'s own files', () => {
  // Asked for a small skill, Doc listed the person's other folders, and each
  // look showed a card asking for access the task did not need.
  const RULE = 'Make a skill from the workspace\'s own files and no others, unless the user asked you to use one. '
    + 'To make it, never list or read anything outside the workspace, such as the home folder, other projects or the folder Rundock is installed in, '
    + 'except a file or folder the user asked you to use.';
  const sectionOf = (text, heading, next) => {
    const from = text.indexOf(`\n${heading}\n`);
    const to = text.indexOf(next, from + 1 + heading.length);
    return from < 0 ? '' : text.slice(from, to < 0 ? undefined : to);
  };
  const files = [
    { name: 'rundock-guide.md', heading: '### Creating and editing skills', next: '\n#', target: ['.claude', 'agents', 'rundock-guide.md'] },
    { name: 'rundock-skills.md', heading: '## Create a skill', next: '\n## ', target: ['.claude', 'skills', 'rundock-skills', 'SKILL.md'] },
  ].map((file) => {
    const text = fs.readFileSync(path.join(ROOT, 'scaffold', file.name), 'utf-8');
    return { ...file, text, section: sectionOf(text, file.heading, file.next) };
  });

  for (const { name, heading, section } of files) {
    const flat = section.replace(/\s+/g, ' ');
    const where = `${name}, under "${heading}"`;

    test(`${where}: a skill is made from the workspace's own files and no others, unless the user asked`, () => {
      assert.ok(flat.includes('Make a skill from the workspace\'s own files and no others, unless the user asked you to use one.'));
    });

    test(`${where}: nothing outside the workspace is listed or read to make one, and the places are named`, () => {
      const rule = flat.match(/To make it, never list or read anything outside the workspace, such as ([^.]*)\./);
      assert.ok(rule, 'the rule is there, and is about making the skill');
      for (const place of ['the home folder', 'other projects', 'the folder Rundock is installed in']) {
        assert.ok(rule[1].includes(place), `it names ${place}`);
      }
    });

    test(`${where}: a file or folder the user asked Doc to use is allowed, in the same sentence as the rule`, () => {
      assert.match(flat, /never list or read anything outside the workspace[^.]*, except a file or folder the user asked you to use\./);
    });

    test(`${where}: the words are in UK spelling, with no em or en dashes`, () => {
      const line = section.split('\n').find((l) => l.includes('outside the workspace')) || '';
      assert.ok(line, 'the line is there to check');
      const dashes = [0x2013, 0x2014].map((c) => String.fromCharCode(c));
      assert.ok(!dashes.some((d) => line.includes(d)), 'no em or en dashes');
      assert.doesNotMatch(line, /iz(?:e|es|ed|ing|ation)\b|yz(?:e|es|ed|ing)\b|\b(?:color|behavior|favor|honor|center|catalog|canceled|traveled|license)\b/i, 'UK spelling');
    });
  }

  test('a workspace still holding the older text of both files is given the new sections when it is opened', () => {
    // Opening a workspace runs this sync, which replaces a copy that differs.
    const scaffold = require('../../lib/workspace/scaffold.js');
    const older = files.map(({ name, text, section }) => {
      assert.ok(section.includes(`\n${RULE}\n`), `${name} ships the words in its section`);
      return text.replace(`\n${RULE}\n`, '\n')
        .replace('Run `ls` on the workspace root if unsure', 'Run `ls` if unsure')
        .replace('(verify with `ls` from the workspace root)', '(verify with `ls`)');
    });
    const dir = makeWorkspace({ agents: { 'rundock-guide': older[0] }, skills: { 'rundock-skills': older[1] } });
    const held = ({ target }) => fs.readFileSync(path.join(dir, ...target), 'utf-8');
    for (const file of files) assert.ok(!held(file).includes('outside the workspace, such as'), `${file.name} starts without the words`);
    scaffold.scaffoldWorkspace(dir);
    for (const file of files) {
      assert.ok(sectionOf(held(file), file.heading, file.next).includes(RULE), `${file.name} has the words in its section afterwards`);
      assert.strictEqual(held(file), file.text, `${file.name} is the shipped one, byte for byte`);
    }
  });
});
