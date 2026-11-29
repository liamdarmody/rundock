#!/usr/bin/env node
'use strict';
// Break each rule that keeps a request open until the lead has had its turn for
// every helper's report, in turn, and report which tests notice.
//
// A background helper's end owes the lead a turn, and while any is owed a
// result ends a turn and not the request. A wake's result clears the turn it
// names and every one owed before it, and one that answers nothing is never
// shown. A message the person sends is ended by the result that names it. A
// turn that never comes holds nothing open for good, and one that does is never
// cut short. Each of those can be lost with most tests still green, which is why
// each is broken on purpose here and a test must go red for it.
//
// A guard whose mutation turns nothing red is reported as a FAILURE rather
// than passed over. An experiment that changes nothing has not been run.
//
//   node test/tools/mutate-room-wake-guards.js            # report
//   node test/tools/mutate-room-wake-guards.js --markdown # the same, as a table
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
const HELPERS = path.join(ROOT, 'lib', 'delegation', 'helpers.js');

// The rules, driven over a fake process with no server: fast enough to run
// whole for every row.
const UNIT = 'test/unit/helpers-wake.test.js';
const OWED = { src: HELPERS, suite: UNIT };
const ENGINE = path.join(ROOT, 'lib', 'delegation', 'engine.js');
const LINES = { src: ENGINE, suite: UNIT };
const REPLY = { src: path.join(ROOT, 'lib', 'protocol', 'handlers', 'process-control.js'), suite: UNIT };
// The server end to end, against the stub Claude.
const SUITE = 'test/integration/helpers-wake.test.js';
const THROUGH = { src: HELPERS, suite: SUITE };
const THROUGH_LINES = { src: ENGINE, suite: SUITE };
const SERVER = { src: path.join(ROOT, 'server.js'), suite: SUITE };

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
  // ===== A RESULT WITH A TURN OWED DOESN'T END THE REQUEST =====
  [OWED, 'a wake\'s result ends the request, whatever else is owed',
    '  return !!run && (helping(convoId) || run.owed.length > 0 || messageWaits(run));\n',
    '  return !!run && (helping(convoId) || messageWaits(run));\n'],
  [only(THROUGH, 'one that ends inside the wake for another'), 'a wake\'s result ends the request, whatever else is owed, through the server',
    '  return !!run && (helping(convoId) || run.owed.length > 0 || messageWaits(run));\n',
    '  return !!run && (helping(convoId) || messageWaits(run));\n'],
  [OWED, 'a foreground helper owes a turn',
    '  if (runId && backgrounded && !run.interrupted) run.owed.push(runId);\n',
    '  if (runId && !run.interrupted) run.owed.push(runId);\n'],
  [OWED, 'a helper moved to the background while it runs owes none',
    '    if (row && parsed.patch) runsAs(row, { is_backgrounded: parsed.patch.is_backgrounded });\n',
    ''],

  // ===== A WAKE CLEARS WHAT IT ANSWERS, AND NOTHING ELSE =====
  [OWED, 'the turns owed before the one a wake names are not cleared',
    'run.owed.splice(0, cleared) : []',
    'run.owed.splice(cleared - 1, 1) : []'],
  [OWED, 'a wake for a run that no row has clears the first one owed',
    'wake ? run.owed.indexOf(parsed.origin.runId) + 1\n',
    'wake ? Math.max(1, run.owed.indexOf(parsed.origin.runId) + 1)\n'],
  [OWED, 'a wake with no origin clears nothing',
    'run.resultHeld && !waiting.size ? run.owed.length : 0;',
    '0;'],
  [OWED, 'a message\'s own result clears the turn owed too',
    'run.resultHeld && !waiting.size ?',
    'run.resultHeld ?'],
  [OWED, 'a turn begun some other way clears what is owed',
    '    : !parsed.origin && run.resultHeld',
    '    : run.resultHeld'],
  [OWED, 'a wake\'s result that comes again is read as another',
    '  const again = wake && !cleared && !answered && read.has(parsed.origin.runId) && !entry.responseText;\n',
    '  const again = false;\n'],
  [OWED, 'a wake\'s result that comes again is dropped with the message it answers',
    '  const again = wake && !cleared && !answered && ',
    '  const again = wake && !cleared && '],

  // ===== A RESULT THAT ANSWERS NOTHING ADDS NOTHING =====
  [OWED, 'an empty wake\'s result is forwarded',
    '  return empty || (!!wake && again);\n',
    '  return !!wake && again;\n'],
  [LINES, 'an empty wake\'s result that clears the last one owed leaves the request open',
    '          if (helpers.heldRequestOver(convoId)) endRequest(entry, convoId);\n          else ',
    '          '],

  // ===== WHAT CLAUDE CODE SAYS OF A MESSAGE REACHES NO PAGE =====
  [LINES, 'a command_lifecycle line is forwarded',
    "        if (helpers.HELPERS_ENABLED && parsed.type === 'command_lifecycle') continue;\n",
    ''],
  [only(THROUGH_LINES, 'the lines Claude Code writes about a message reach no page and no record'), 'a command_lifecycle line is forwarded, through the server',
    "        if (helpers.HELPERS_ENABLED && parsed.type === 'command_lifecycle') continue;\n",
    ''],
  [LINES, 'a command_lifecycle line is dropped with helpers off',
    "        if (helpers.HELPERS_ENABLED && parsed.type === 'command_lifecycle') continue;\n",
    "        if (parsed.type === 'command_lifecycle') continue;\n"],
  [only(SERVER, 'a line about a message that a lead leaves as it closes reaches no page'), 'a command_lifecycle line left as the process closes is forwarded',
    "if (!helpers.HELPERS_ENABLED || parsed.type !== 'command_lifecycle') safeSend",
    'safeSend'],
  [only(THROUGH_LINES, 'a line about a message that a teammate leaves as it closes reaches no page'), 'a command_lifecycle line left as a teammate\'s process closes is forwarded',
    "if (!helpers.HELPERS_ENABLED || parsed.type !== 'command_lifecycle') safeSend",
    'safeSend'],

  // ===== THE PERSON'S MESSAGE IS ENDED BY THE RESULT THAT ANSWERS IT =====
  [OWED, 'the person\'s message is ended by a wake\'s result that doesn\'t name it',
    '  if (!named.length && !wake) waiting.clear();\n',
    '  if (!named.length) waiting.clear();\n'],
  [OWED, 'a message is ended by a result that names another',
    '  if (!named.length && !wake) waiting.clear();\n',
    '  if (!wake) waiting.clear();\n'],
  [OWED, 'a message is kept waiting after a result that names it',
    '  const answered = named.filter((id) => waiting.delete(id)).length > 0;\n',
    '  const answered = named.filter((id) => waiting.has(id)).length > 0;\n'],
  [only(THROUGH, 'a message answered inside a wake\'s turn'), 'a message is kept waiting after the wake\'s result that names it, through the server',
    '  const answered = named.filter((id) => waiting.delete(id)).length > 0;\n',
    '  const answered = !wake && named.filter((id) => waiting.delete(id)).length > 0;\n'],
  [OWED, 'a message is kept waiting after a result that names none and is no wake\'s',
    '  if (!named.length && !wake) waiting.clear();\n',
    ''],
  [OWED, 'only the first message a result names is read',
    '[parsed.user_message_uuids, parsed.user_message_uuid].flat()',
    '[parsed.user_message_uuid].flat()'],
  [OWED, 'only a result\'s list of messages is read',
    '[parsed.user_message_uuids, parsed.user_message_uuid].flat()',
    '[parsed.user_message_uuids].flat()'],
  [OWED, 'a message waits whichever process it was written to',
    'const waitingFor = (proc) => unanswered.get(proc) || new Set();\n',
    'const waitingFor = () => (unanswered.all = unanswered.all || new Set());\n'],
  [OWED, 'a message holds the request for a helper that never ran',
    ' && [...run.rows.values()].some((row) => !keptOf(row).neverRan);\n',
    ';\n'],
  [only(SERVER, 'a message sent as the last helper ends'), 'a follow-up is written with no id',
    "{ type: 'user', ...helpers.messageWritten(convoId, existing.process), message",
    "{ type: 'user', message"],
  [only(SERVER, 'each message the person sends carries an id of its own, the first and a follow-up'), 'the first message is written with no id',
    "{ type: 'user', ...helpers.messageWritten(convoId, proc), message",
    "{ type: 'user', message"],

  // ===== NOTHING HOLDS IT OPEN FOR GOOD =====
  [OWED, 'the wait never ends',
    '    run.end(run.owed.splice(0));\n',
    ''],
  [OWED, 'a message that waits is kept when the wait is over',
    '    waitingFor(run.proc).clear();\n',
    ''],
  [OWED, 'the wait is read once, as the module loads',
    '  }, module.exports.WAKE_WAIT_MS);\n',
    '  }, 30000);\n'],
  [LINES, 'the wait is not stopped by a line of the lead\'s turn',
    '        if (helpers.HELPERS_ENABLED) helpers.readLeadLine(convoId, parsed);\n',
    ''],
  [OWED, 'the wait is stopped by a line that is nobody\'s turn',
    "(parsed.type === 'system' && parsed.subtype === 'init')",
    "parsed.type === 'system'"],
  [OWED, 'a result that answers nothing begins the wait in an open turn',
    '  if (end && run.resultHeld && !run.turnOpen) run.end = end;\n',
    '  if (end && run.resultHeld) run.end = end;\n'],
  [OWED, 'an open turn is closed by a result that answers nothing',
    '  if (run && !empty) run.interrupted = run.turnOpen = false;\n',
    '  if (run && !empty) run.interrupted = false;\n  if (run) run.turnOpen = false;\n'],
  [OWED, 'an open turn is not closed by its own result',
    '  if (run && !empty) run.interrupted = run.turnOpen = false;\n',
    '  if (run && !empty) run.interrupted = false;\n'],
  [OWED, 'a turn is not opened by Claude Code\'s first line',
    "  if (parsed.type !== 'result') run.turnOpen = true;\n",
    "  if (parsed.type !== 'result' && parsed.type !== 'system') run.turnOpen = true;\n"],
  [OWED, 'a turn is opened by Claude Code\'s first line alone',
    "  if (parsed.type !== 'result') run.turnOpen = true;\n",
    "  if (parsed.type === 'system') run.turnOpen = true;\n"],
  [OWED, 'a result that answers nothing opens a turn',
    "  if (parsed.type !== 'result') run.turnOpen = true;\n",
    '  run.turnOpen = true;\n'],
  [OWED, 'an open turn outlives the process that leads',
    'interrupted: false, turnOpen: false, wait: null,',
    'interrupted: false, wait: null,'],
  [OWED, 'the wait does not begin when the last helper ends between turns',
    '  changed(convoId);\n  waitForWake(convoId);\n',
    '  changed(convoId);\n'],
  [OWED, 'the wait runs for a turn that is owed and not for a message',
    '  const due = () => !!run.end && holding(convoId) && !helping(convoId);\n',
    '  const due = () => !!run.end && run.owed.length > 0 && !helping(convoId);\n'],
  [OWED, 'a message written while the wait runs leaves it to run out',
    '  if (run) { clearTimeout(run.wait); run.wait = null; }\n',
    ''],
  [OWED, 'the wait runs while a helper does',
    '  const due = () => !!run.end && holding(convoId) && !helping(convoId);\n',
    '  const due = () => !!run.end && holding(convoId);\n'],
  [OWED, 'the wait keeps the process alive',
    '  if (run.wait && run.wait.unref) run.wait.unref();\n',
    ''],
  [OWED, 'the wait outlives its run',
    '  if (runs.has(convoId)) clearTimeout(runs.get(convoId).wait);\n',
    ''],
  [OWED, 'the wait outlives the process that leads',
    '    clearTimeout(run.wait);\n    Object.assign(run, owing());\n',
    '    Object.assign(run, owing());\n'],
  [OWED, 'what is owed is kept when another process leads',
    '    Object.assign(run, owing());\n',
    ''],
  [only(THROUGH, 'Stop all drops what is owed'), 'what is owed is kept after Stop all',
    '  runs.delete(convoId);\n  const state = conversations.get(convoId);\n  if (state) state.stopped.clear();\n',
    '  const { owed = [] } = runs.get(convoId) || {};\n  runs.delete(convoId);\n  if (owed.length) runFor(convoId).owed = owed;\n  const state = conversations.get(convoId);\n  if (state) state.stopped.clear();\n'],
  [REPLY, 'a helper an interrupt ended owes a turn',
    '  helpers.interruptWritten(convoId);\n',
    ''],

  // ===== WHILE A TURN IS OWED, THE LEAD COUNTS AS WORKING =====
  [LINES, 'the page is not told at a result held only for a turn',
    '          const told = helping && !helpers.helping(convoId);\n',
    '          const told = false;\n'],
  [only(THROUGH_LINES, 'while a turn is owed the lead is neither idle, listed as idle nor reaped, and the page is told once, at the held result'), 'the page is not told at a result held only for a turn, through the server',
    '          if (told) tellWake(entry, convoId);\n',
    ''],
  [LINES, 'the page is told at a result held for a helper that runs',
    '          const told = helping && !helpers.helping(convoId);\n',
    '          const told = helping;\n'],
  [LINES, 'the page is told of a turn again at its first line',
    '  if (!told && (own || helpers.owesTurn(convoId))) tellWake(entry, convoId);\n',
    '  if (own || helpers.owesTurn(convoId)) tellWake(entry, convoId);\n'],
  [LINES, 'the page is not told of a wake that comes before the person\'s message',
    '  if (!told && (own || helpers.owesTurn(convoId))) tellWake(entry, convoId);\n',
    '  if (!told && own) tellWake(entry, convoId);\n'],
  [OWED, 'a window that opens before the turn is told the lead is not replying',
    'entry.helpersWake && !entry.helpersWake.told && ',
    'entry.helpersWake && '],
  [LINES, 'the lead is idle while a turn is owed',
    '            entry.idle = false; entry.idleSince = null; entry.helpersWake = ',
    '            entry.helpersWake = '],
  [OWED, 'the active row is idle while a turn is owed',
    'idle: holding(convoId) ? false : row.idle,',
    'idle: helping(convoId) ? false : row.idle,'],
  [OWED, 'a step is not held while a turn is owed',
    '  if (!run || (!holding(convoId) && !run.resultHeld)) return false;\n',
    '  if (!run || !helping(convoId)) return false;\n'],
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'room-wake-harness-'));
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
