#!/usr/bin/env node
'use strict';
// Break each rule that keeps a finished batch of helpers truthful and safe, in
// turn, and report which tests notice.
//
// A finished row's Details shows its helper's report as text only, leaves out
// a token count its runtime never gave, and is never drawn on a row the cap
// stopped. A finished batch folds to one line that counts a capped row as
// stopped and says "Both" of two alone, and Show says whether it is open. The
// batch is kept once, after the entry its lead's turn stored, no agent is told
// of it, and a conversation drawn again, from history or in the session, draws
// its fold and never an empty line. A background helper's report is its
// notification's, never the words its call was launched with, and one that
// arrives after its row has ended still brings what it carries. What a Codex
// helper leaves survives arriving before its lead records it, its time is its
// own turn's, and its batch is kept where its own turn's wiring says. Each of
// those can be lost with most tests still green, which is why each is broken
// on purpose here and a test must go red for it.
//
// A guard whose mutation turns nothing red is reported as a FAILURE rather
// than passed over. An experiment that changes nothing has not been run.
//
//   node test/tools/mutate-room-record-guards.js            # report
//   node test/tools/mutate-room-record-guards.js --markdown # the same, as a table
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

// The page, under JSDOM: fast enough to run whole for every row.
const FOLD_SUITE = 'test/unit/room-fold-view.test.js';
const PANEL = { src: path.join(ROOT, 'public', 'room-panel.js'), suite: FOLD_SUITE };
const HISTORY = { src: path.join(ROOT, 'public', 'views', 'chat.js'), suite: FOLD_SUITE };
const REPLAY = { src: path.join(ROOT, 'public', 'views', 'conversations.js'), suite: FOLD_SUITE };
const WORDS = { src: path.join(ROOT, 'public', 'room-words.js'), suite: 'test/unit/room-words.test.js' };
// The record, and what an agent is told, read directly.
const RECORD_SUITE = 'test/unit/helpers-record-store.test.js';
const STORE = { src: path.join(ROOT, 'lib', 'store', 'transcripts.js'), suite: RECORD_SUITE };
const ONCE = { src: path.join(ROOT, 'lib', 'delegation', 'helpers.js'), suite: RECORD_SUITE };
const DELTA = { src: path.join(ROOT, 'lib', 'store', 'transcripts.js'), suite: 'test/unit/room-context-delta.test.js' };
// The Codex runtime client against fed protocol lines, and a Codex turn's
// wiring on a private copy of the host.
const CLIENT = { src: path.join(ROOT, 'codex-appserver.js'), suite: 'test/unit/codex-appserver-helpers.test.js' };
const PLACE = { src: path.join(ROOT, 'lib', 'runtime', 'codex-glue.js'), suite: 'test/unit/codex-helpers-place.test.js' };
// The server end to end, against the stub Claude.
const REPORT = { src: path.join(ROOT, 'lib', 'delegation', 'helpers.js'), suite: 'test/integration/helpers-stream.test.js' };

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
  // ===== DETAILS SHOWS WHAT THE HELPER LEFT, AS TEXT =====
  [PANEL, 'a report is set through innerHTML',
    "    if (reported(row)) detail.append(el('div', 'room-report', row.report));",
    "    if (reported(row)) { const report = el('div', 'room-report'); report.innerHTML = row.report; detail.append(report); }"],
  [PANEL, 'a report is rendered through formatMd',
    "    if (reported(row)) detail.append(el('div', 'room-report', row.report));",
    "    if (reported(row)) { const report = el('div', 'room-report'); report.innerHTML = formatMd(row.report); detail.append(report); }"],
  [PANEL, 'a missing token count is shown as 0',
    "    if (hasTokens(row)) detail.append(el('div', 'room-tokens', W.tokensLine(row.kind === 'codex' ? 'codex' : 'claude', groupThousands(row.tokens))));",
    "    detail.append(el('div', 'room-tokens', W.tokensLine(row.kind === 'codex' ? 'codex' : 'claude', groupThousands(row.tokens || 0))));"],
  [PANEL, 'Details is drawn on a capped row',
    '  const hasDetails = (row) => ended(row) && !row.capped && (',
    '  const hasDetails = (row) => ended(row) && ('],

  // ===== THE FOLD =====
  [PANEL, 'the fold counts a capped row as finished',
    "finished: r.state === 'completed' && !r.capped",
    "finished: r.state === 'completed' || r.capped === true"],
  [WORDS, '"Both" is said of a batch of three',
    "    const all = n === 2 ? 'Both' : `All ${n}`;",
    "    const all = n <= 3 ? 'Both' : `All ${n}`;"],
  [PANEL, 'Show never says it is open',
    "    show.setAttribute('aria-expanded', String(batch.shown));",
    "    show.setAttribute('aria-expanded', 'false');"],

  // ===== THE RECORD: ONCE, IN ITS PLACE, AND NO AGENT'S =====
  [STORE, 'a record is appended in place of put after its starting entry',
    '  let at = after ? transcript.indexOf(after) : -1;',
    '  let at = -1;'],
  [ONCE, 'a record is written twice for one batch',
    '    if (meta.written) continue;\n',
    ''],
  [DELTA, 'what a returning agent is told lets a record through',
    "  const forPerson = (t) => !!t && t.type === 'helpers';",
    '  const forPerson = () => false;'],

  // ===== BOTH REPLAYS =====
  [REPLAY, 'the in-session replay draws a record as a system message',
    "    else if (m.type === 'helpers') { const p = typeof RundockRoomPanel !== 'undefined' && RundockRoomPanel.recorded(c.id, m.helpers, m.agentId); if (p) el.appendChild(p); }\n",
    ''],
  [HISTORY, 'the history mapping drops a record\'s type',
    "    ...(m.type === 'helpers' ? { type: 'helpers', helpers: m.helpers } : {})\n",
    ''],

  // ===== A BACKGROUND HELPER'S REPORT =====
  [only(REPORT, 'with helpers on, a background helper\'s report is its notification\'s summary, never the launch words its tool_result carried'),
    'a background call\'s report is read from its tool_result',
    '  const report = k.background ? note.summary : k.result;',
    '  const report = k.result;'],

  // ===== A NOTIFICATION AFTER ITS ROW HAS ENDED =====
  [ONCE, 'a notification that arrives after another line ended its row brings it nothing',
    '    if (note && before && left(row) !== left(leaves(row))) changed(convoId);\n',
    ''],

  // ===== WHAT A CODEX HELPER LEFT BEFORE ITS LEAD RECORDED IT =====
  [CLIENT, 'a report that arrived before the lead recorded the helper is dropped',
    'report: info.report ?? null,',
    'report: null,'],
  [CLIENT, 'a token total that arrived before the lead recorded the helper is dropped',
    'tokens: info.tokens ?? null,',
    'tokens: null,'],
  [CLIENT, 'the time of a turn that ended before the lead recorded the helper is dropped',
    'durationMs: info.durationMs ?? null,',
    'durationMs: null,'],
  [CLIENT, 'before the lead records the helper, a newer turn keeps the earlier turn\'s time',
    '{ turnId, ended: null, error: null, durationMs: null });',
    '{ turnId, ended: null, error: null });'],
  [CLIENT, 'before the lead records the helper, a newer turn keeps the earlier turn\'s end',
    '{ turnId, ended: null, error: null, durationMs: null });',
    '{ turnId, error: null, durationMs: null });'],
  [ONCE, 'a helper recorded already ended is timed by the clock from when it was recorded',
    "    keptOf(rec).start = rec.state === 'running' ? Date.now() : null;",
    '    keptOf(rec).start = Date.now();'],

  // ===== A CODEX HELPER GIVEN MORE WORK =====
  [CLIENT, 'a recorded helper\'s newer turn keeps the earlier turn\'s time',
    '      rec.durationMs = null;\n',
    ''],

  // ===== WHERE A CODEX BATCH IS KEPT, AS ITS TURN'S WIRING SAYS =====
  [PLACE, 'a Codex turn\'s end is told no place in the transcript',
    'helpers.turnStored(convoId, entry.agentId, mark, entry.subscription',
    'helpers.turnStored(convoId, entry.agentId, null, entry.subscription'],
  [PLACE, 'a Codex turn\'s place is taken once its reply is stored, so its batch has none and is added at the end',
    'helpers.turnStored(convoId, entry.agentId, mark, entry.subscription',
    'helpers.turnStored(convoId, entry.agentId, helpers.transcriptMark(convoId), entry.subscription'],
  [PLACE, 'a Codex turn\'s end places every batch of the lead\'s, not its own alone',
    'mark, entry.subscription && entry.subscription.turnId, status));',
    'mark, undefined, status));'],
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'room-record-harness-'));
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
