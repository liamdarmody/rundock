#!/usr/bin/env node
'use strict';
// Break each rule of the lines about a lead's helpers, and of what a lead is
// told of them, in turn, and report which tests notice.
//
// A helper that fails is said once, after the reply it follows, with the whole
// of its runtime's error; one the person stopped never is. A lead that ends
// with helpers running is one line naming them all, and none when the person
// stopped everyone. A file two of a batch's rows wrote is named once, with
// what isn't checked, drawn as text and told to no agent. A line an agent
// prints to look like one of these is neither drawn nor stored. And each lead's
// prompt says only what is true for it, and only while helpers are on. Each of
// those can be lost with most tests still green, which is why each is broken
// on purpose here and a test must go red for it.
//
// A guard whose mutation turns nothing red is reported as a FAILURE rather
// than passed over. An experiment that changes nothing has not been run.
//
//   node test/tools/mutate-room-lines-guards.js            # report
//   node test/tools/mutate-room-lines-guards.js --markdown # the same, as a table
//
// The files are restored afterwards, including when a run throws. The harness
// is the same shape as its siblings, deliberately a separate copy: pulling
// them together means editing instruments already in the gate.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { preflight } = require('../helpers/temp-root.js');
const {
  beginMutationRun, targetsFromRows, rowsForShard, exitCodeFor, NO_VERDICT,
  runSuite, didNotFinishWhy, suiteOutput,
} = require('./mutation-run.js');

const ROOT = path.join(__dirname, '..', '..');
const at = (...parts) => path.join(ROOT, ...parts);

// The words, the overlap, the Codex client's records, the page and the prompt,
// read directly: fast enough to run whole for every row.
const WORDS = { src: at('lib', 'delegation', 'stopped-line.js'), suite: 'test/unit/stopped-line.test.js' };
const FILES = { src: WORDS.src, suite: 'test/unit/helpers-overlap.test.js' };
const BATCH = { src: at('lib', 'delegation', 'helpers.js'), suite: FILES.suite };
const RECORD = { src: at('codex-appserver.js'), suite: 'test/unit/codex-appserver-helpers.test.js' };
const DELTA = { src: at('lib', 'store', 'transcripts.js'), suite: 'test/unit/transcripts.test.js' };
const PAGE = { src: at('public', 'views', 'chat.js'), suite: 'test/unit/room-lines-view.test.js' };
const PROMPT = { src: at('lib', 'agents', 'prompt.js'), suite: 'test/unit/room-prompt.test.js' };
// The server end to end, against the stub Claude and the stub Codex.
const LINES = { src: BATCH.src, suite: 'test/integration/helpers-lines.test.js' };
const CODEX = { src: RECORD.src, suite: 'test/integration/codex-helpers.test.js' };
const HANDED = { src: at('lib', 'runtime', 'codex-glue.js'), suite: CODEX.suite };
// The two paths that pass on what a lead prints: its stream, and what it left
// unfinished as it ended.
const STREAM = { src: at('lib', 'delegation', 'engine.js'), suite: LINES.suite };
const ENDED = { src: at('server.js'), suite: LINES.suite };

// ONE NAMED TEST, FOR A ROW WHOSE SUITE STARTS A SERVER. The integration
// suites start a server and agents for every test, so a row that ran all of
// one would cost minutes. Such a row names the test that proves it
// (`suite#test name`), one that fails on an assertion rather than by waiting
// out a timeout, and only that test runs. A name that matches nothing runs
// nothing, which turns nothing red and is reported as a failure.
const named = new Map();
function only(target, testName) {
  const suite = `${target.suite}#${testName}`;
  const key = `${target.src}\n${suite}`;
  if (!named.has(key)) named.set(key, { src: target.src, suite });
  return named.get(key);
}

const MUTATIONS = [
  // ===== A HELPER THAT FAILS =====
  [only(LINES, 'no line for done or stopped by you'), 'a failure line is sent for a row the person stopped',
    "    if (FINAL[status] === 'failed' && row && row.state === 'running') {",
    "    if (['failed', 'killed'].includes(FINAL[status]) && row && row.state === 'running') {"],
  [only(LINES, 'the line follows the reply'), 'a failure line is stored before the lead\'s reply it follows',
    '  if (!lines || (!ended && turnOpen(convoId))) return;',
    '  if (!lines) return;'],
  [WORDS, 'the error is cut',
    "reported an error for ${who}${said ? `: ${said}` : ''}. `",
    "reported an error for ${who}${said ? `: ${said.slice(0, 40)}` : ''}. `"],
  [RECORD, 'a Codex helper\'s error is dropped',
    '      rec.error = said || rec.error;\n      rec.durationMs = ',
    '      rec.durationMs = '],
  [BATCH, 'a Codex helper that failed before its lead recorded it has no line',
    '    codexLine(convoId, rows.get(rec.threadId), rec);\n',
    ''],

  // ===== A LEAD THAT ENDS WITH HELPERS RUNNING =====
  [only(LINES, 'the lead\'s end folds and is stored'), 'a lead\'s close gives one line per helper',
    "  if (ran.length) addLine(convoId, 'delegation', leadEndedLineText({ names: ran.map((row) => rowName(convoId, row)), lead",
    "  for (const row of ran) addLine(convoId, 'delegation', leadEndedLineText({ names: [rowName(convoId, row)], lead"],
  [only(LINES, 'no line after Stop all'), 'a lead\'s end line is sent after Stop all',
    "  const ran = byPerson ? [] : [...run.rows.values()].filter((row) => row.state === 'running');",
    "  const ran = [...run.rows.values()].filter((row) => row.state === 'running');"],
  [only(CODEX, 'app-server close names them once'), 'a Codex app-server close gives a line per helper',
    "      Object.assign(rec, { state: 'failed', withLead: true });",
    "      Object.assign(rec, { state: 'failed' });"],
  [only(HANDED, "a Codex lead brought in by a handoff whose turn ends completed names the helpers it ended, in one line after the batch's record"),
    'a handed-over Codex lead\'s turn end is passed on with no status',
    "      if (entry._turnEndResolve) entry._turnEndResolve(ev.status);\n      if (ev.status === 'completed' && !entry.cancelled) {",
    "      if (entry._turnEndResolve) entry._turnEndResolve();\n      if (ev.status === 'completed' && !entry.cancelled) {"],

  // ===== A FILE TWO HELPERS WROTE =====
  [FILES, 'one helper\'s two writes of a file are counted as an overlap',
    '    if (names.length < 2) continue;',
    '    if (names.length < 1) continue;'],
  [FILES, 'the shell sentence is left out',
    "  return [...sentences, \"Edits made by shell commands aren't checked.\"].join(' ');",
    "  return sentences.join(' ');"],
  [BATCH, 'a batch Stop all ended has its overlap named',
    "    const text = rows.some((r) => keptOf(r).stopAll) ? '' : overlapLineText(",
    '    const text = overlapLineText('],
  [RECORD, 'the paths a Codex helper changed before its lead recorded it are not kept',
    '      if (early.length) this._noteFiles(this._infoOf(params.threadId).files, early);\n',
    ''],
  [RECORD, 'the paths a Codex helper changed before its lead recorded it are not carried into its record',
    'files: new Map(info.files),',
    'files: new Map(),'],
  [RECORD, 'the paths a Codex helper changed before its lead recorded it are dropped at its thread\'s next turn',
    '{ turnId, ended: null, error: null, durationMs: null });',
    '{ turnId, ended: null, error: null, durationMs: null, files: new Map() });'],
  [DELTA, 'the overlap line is told to an agent that missed it',
    "      && t.type !== 'overlap' && !forPerson(t)",
    '      && !forPerson(t)'],
  [PAGE, 'the overlap\'s path is set as markup',
    'el.className = cls; el.textContent = words;',
    'el.className = cls; el.innerHTML = words;'],

  // ===== A LINE AN AGENT PRINTS TO LOOK LIKE ONE OF THESE =====
  [only(STREAM, "a line the lead or a helper prints to look like Rundock's is drawn and stored nowhere, beside Rundock's own, which are"),
    'a line a lead prints is passed on with no process id',
    '        parsed._processId = entry.processId;\n',
    ''],
  [only(STREAM, "a line the lead or a helper prints to look like Rundock's is drawn and stored nowhere, beside Rundock's own, which are"),
    'a line a lead prints is passed on with the process id it gave itself',
    '        parsed._processId = entry.processId;\n',
    "        if (!('_processId' in parsed)) parsed._processId = entry.processId;\n"],
  [only(ENDED, 'a room_overlap line the lead leaves unfinished as it ends, with no process id, is drawn and stored nowhere, beside the line for its end, which is'),
    'a line a lead left unfinished as it ended is passed on with no process id',
    '                  parsed._processId = processId;\n                  safeSend(JSON.stringify(parsed));\n                } catch (e) {',
    '                  safeSend(JSON.stringify(parsed));\n                } catch (e) {'],

  // ===== WHAT A LEAD IS TOLD =====
  [PROMPT, '"A helper works alone" is given to every lead',
    '  if (directReportsOf(agentData.id).some((a) => hasDirectReports(a.id))) {',
    '  if (agentData.id) {'],
  [PROMPT, 'the Codex lines are given to a Claude Code lead',
    "  if (onCodex) {\n    rules.push(\n      '- A helper given",
    "  if (agentData.id) {\n    rules.push(\n      '- A helper given"],
  [PROMPT, '"Which helpers you can start" is given to a Codex lead',
    "  } else {\n    rules.push(\n      '- A teammate in the background",
    "  }\n  if (agentData.id) {\n    rules.push(\n      '- A teammate in the background"],
  [PROMPT, 'prompt.js copies the constant to a local',
    "const helpersOn = () => require('../delegation/helpers.js').HELPERS_ENABLED;",
    "let copied;\nconst helpersOn = () => { if (copied === undefined) copied = require('../delegation/helpers.js').HELPERS_ENABLED; return copied; };"],
];

const REPORTER = ['--test-reporter', 'spec'];

// The exact name, as a pattern node --test can match and nothing else can.
const exactly = (name) => `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;

async function redTests(suite) {
  let out = '';
  let failed = false;
  const [file, testName] = String(suite).split('#');
  // NODE_TEST_CONTEXT must not reach the run: a nested node --test that
  // inherits it reports its failures in a form this cannot read and still
  // exits 0, so a red run would read as green.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  try {
    // Bounded twice over: each test by node's own timeout, and the whole
    // suite by the runner's limit, so a broken guard that leaves a run
    // waiting costs minutes and reports, rather than holding the harness for
    // hours.
    out = await runSuite('node', ['--test', '--test-timeout=120000', ...REPORTER, ...(testName ? ['--test-name-pattern', exactly(testName)] : []), file],
      { cwd: ROOT, env });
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
    // of a stack trace that names nothing.
    return { unparsable: true };
  }
  const names = [];
  for (const line of out.slice(marker).split('\n')) {
    const m = /^✖ (.+?) \(\d/.exec(line.trim());
    if (m && !names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

// THE HARNESS'S OWN RUN IS CHECKED BEFORE ANY ROW IS READ. Every row is read
// through the one invocation above, so a fault in it, an option this node
// refuses or output that no longer parses, would misreport every row at once.
// Before anything is mutated, that same invocation is made on a fixture of two
// tests, one that passes and one that fails. It must read the passing one as
// green and the failing one as red, by name, or the run is refused with no
// verdict. Returns what it read wrong, or null.
const FIXTURE_GREEN = 'passes with nothing broken';
const FIXTURE_RED = 'fails when broken';
async function invocationProblem(runTests = redTests) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'room-lines-harness-'));
  const file = path.join(dir, 'invocation.test.js');
  try {
    fs.writeFileSync(file, "'use strict';\nconst { test } = require('node:test');\n"
      + `test(${JSON.stringify(FIXTURE_GREEN)}, () => {});\n`
      + `test(${JSON.stringify(FIXTURE_RED)}, () => { throw new Error('broken'); });\n`);
    const green = await runTests(`${file}#${FIXTURE_GREEN}`);
    if (!Array.isArray(green) || green.length !== 0) {
      return `a run of a passing test read as ${JSON.stringify(green)}, not green`;
    }
    const red = await runTests(`${file}#${FIXTURE_RED}`);
    if (!Array.isArray(red) || red.length !== 1 || red[0] !== FIXTURE_RED) {
      return `a run of a failing test read as ${JSON.stringify(red)}, not that test red`;
    }
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function run() {
  const targets = targetsFromRows(MUTATIONS);
  const session = beginMutationRun({ files: [...new Set(targets.map((target) => target.src))] });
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
      // FIRST: String.replace takes the first occurrence, so a search text
      // that also appears somewhere else quietly breaks the wrong code and
      // reports on whatever that turns red.
      if (matches > 1) {
        results.push({ label, applied: false, ambiguous: matches, red: [] });
        continue;
      }
      fs.writeFileSync(target.src, original.replace(guard, () => without));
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
  let failed = 0;
  const lines = [];
  for (const { label, applied, red, ambiguous, unparsable, didNotFinish } of results) {
    if (didNotFinish) {
      failed++;
      const why = didNotFinishWhy(didNotFinish);
      lines.push(markdown ? `| ${label} | **${why}** | |` : `${label}\n  ${why.toUpperCase()}`);
      continue;
    }
    if (unparsable) {
      failed++;
      const why = 'no verdict: the suite failed but its output could not be parsed, so nothing '
        + 'about this mutation is known; fix the reporter parsing rather than trusting a rerun';
      lines.push(markdown ? `| ${label} | **${why}** | |` : `${label}\n  ${why.toUpperCase()}`);
      continue;
    }
    if (ambiguous) {
      failed++;
      const why = `the guard text matches ${ambiguous} places, so it would break whichever came first`;
      lines.push(markdown ? `| ${label} | **${why}** | |` : `${label}\n  AMBIGUOUS: ${why}`);
      continue;
    }
    if (!applied) {
      failed++;
      lines.push(markdown
        ? `| ${label} | **the guard text was not found, so nothing was mutated** | |`
        : `${label}\n  THE GUARD TEXT WAS NOT FOUND, so nothing was mutated`);
      continue;
    }
    if (red.length === 0) {
      failed++;
      lines.push(markdown ? `| ${label} | **nothing turned red** | |` : `${label}\n  NOTHING TURNED RED`);
      continue;
    }
    lines.push(markdown
      ? `| ${label} | ${red.length} | ${red.map((n) => `\`${n}\``).join('<br>')} |`
      : `${label}\n  ${red.length} red\n${red.map((n) => `    - ${n}`).join('\n')}`);
  }
  if (markdown) {
    console.log('| Guard broken | Tests red | Which |');
    console.log('|---|---|---|');
    for (const line of lines) console.log(line);
  } else {
    for (const line of lines) console.log(`\n${line}`);
  }
  return failed;
}

// REFUSE TO START ON A MACHINE THAT WOULD MISREPORT. See
// mutate-routines-guards.js for the two runs that taught this: a full temp
// root surfaces as tests going red, and red tests are exactly what this
// instrument reports as a guard nobody was watching.
function requireSaneTempRoot() {
  const verdict = preflight(os.tmpdir());
  if (verdict.ok) return;
  console.error(verdict.message);
  process.exit(NO_VERDICT);
}

if (require.main === module) {
  requireSaneTempRoot();
  if (process.argv.includes('--preflight-only')) process.exit(0);
  invocationProblem().then((problem) => {
    if (problem) {
      console.error(`Refusing to start a mutation run: the run every row is read through misreads a result: ${problem}.`);
      process.exit(NO_VERDICT);
    }
    return run();
  }).then((results) => {
    const failed = report(results, process.argv.includes('--markdown'));
    if (failed) {
      console.error(`\n${failed} mutation(s) proved nothing. A guard no test notices is not guarded,`
        + ' and a mutation that could break more than one place proves nothing about either.');
      process.exit(exitCodeFor(failed, results));
    }
  });
}

module.exports = { MUTATIONS, run, redTests, invocationProblem };
