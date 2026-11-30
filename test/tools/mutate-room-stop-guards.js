#!/usr/bin/env node
'use strict';
// Break each rule that keeps a Stop to what the person asked it to stop, in
// turn, and report which tests notice.
//
// A row's Stop ends that helper and no other, and only a row of the
// conversation's own run. The conversation's Stop, where it can, ends only the
// lead's reply: the process, its helpers and their cards carry on, and where it
// can't it stops everyone. It can only where Claude Code was told each helper
// has a stop, said yes and is one that then spares every helper there is; a
// click made on it ends no more than the reply. Stop all ends every helper as the person's, keeps
// every row it ends and answers every call it held. A teammate the person
// stopped stays stopped for the request and no longer. A Codex helper the
// person stopped stays stopped, its lead is told by Rundock and never in the
// person's name, and a stop that failed is never shown as one that worked. A
// lead's end leaves no helper counted, and a call Claude Code refused is
// released only when its error says so. Each of those can be lost with most
// tests still green, which is why each is broken on purpose here and a test
// must go red for it.
//
// A guard whose mutation turns nothing red is reported as a FAILURE rather
// than passed over. An experiment that changes nothing has not been run.
//
//   node test/tools/mutate-room-stop-guards.js            # report
//   node test/tools/mutate-room-stop-guards.js --markdown # the same, as a table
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
const CONTROL = path.join(ROOT, 'lib', 'protocol', 'handlers', 'process-control.js');

// A row's Stop, Stop all and the stopped set, read directly: fast enough to
// run whole for every row, as are the count's suite and the page's.
const ROW = { src: HELPERS, suite: 'test/unit/helpers-stop.test.js' };
const COUNT = { src: HELPERS, suite: 'test/unit/helpers-count.test.js' };
const CARDS = { src: path.join(ROOT, 'public', 'conversation-state.js'), suite: 'test/unit/room-stop-view.test.js' };
// A Codex lead's turns through the wiring a conversation uses, with no server.
const PLACE_SUITE = 'test/unit/codex-helpers-place.test.js';
const MARK = { src: HELPERS, suite: PLACE_SUITE };
const TURNS = { src: path.join(ROOT, 'codex-appserver.js'), suite: PLACE_SUITE };
const WIRING = { src: path.join(ROOT, 'lib', 'runtime', 'codex-glue.js'), suite: PLACE_SUITE };
// The server end to end, against the stub Claude and the stub Codex.
const STOP_SUITE = 'test/integration/helpers-stop.test.js';
const CODEX_SUITE = 'test/integration/codex-helpers.test.js';
const REPLY = { src: CONTROL, suite: STOP_SUITE };
// Where the conversation's Stop is the reply's: what Claude Code is told as it
// starts, the rule, the click and the page.
const RULE = { src: HELPERS, suite: 'test/unit/helpers-reply-stop.test.js' };
const CLICK = { src: CONTROL, suite: RULE.suite };
const TOLD = { src: path.join(ROOT, 'lib', 'runtime', 'claude.js'), suite: 'test/unit/reply-stop-declaration.test.js' };
const REPLY_SUITE = 'test/integration/helpers-reply-stop.test.js';
const OFFERED = { src: HELPERS, suite: REPLY_SUITE };
const ANSWER = { src: path.join(ROOT, 'lib', 'delegation', 'engine.js'), suite: REPLY_SUITE };
const BUTTON = { src: path.join(ROOT, 'public', 'room-panel.js'), suite: CARDS.suite };
const CLAUDE = { src: HELPERS, suite: STOP_SUITE };
const CODEX = { src: HELPERS, suite: CODEX_SUITE };
const SWEEP = { src: path.join(ROOT, 'codex-appserver.js'), suite: CODEX_SUITE };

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

// Named as well: placed without the stopped set, the whole suite waits out a held call.
const PLACED = 'a lone call for a stopped teammate, once no helper runs, is refused and never a handoff';
const LONE = 'a lone call for a stopped teammate, once no helper runs, is refused and starts nobody';

const MUTATIONS = [
  // ===== A ROW'S STOP ENDS THAT HELPER =====
  [ROW, 'a row\'s Stop does not check the row belongs to the conversation\'s run',
    '  const run = runs.get(convoId);\n  const proc = entry.process;\n  if (!run || !proc || run.proc !== proc || ',
    '  const run = [...runs.values()].find((r) => r.rows.has(toolUseId));\n  const proc = entry.process;\n  if (!run || !proc || '],
  [ROW, 'stop_task names the run\'s first task in place of the row\'s',
    '  const task = [...run.tasks].filter(([, id]) => id === row.toolUseId).map(([taskId]) => taskId).pop();',
    '  const [task] = run.tasks.keys();'],
  [ROW, 'the stopped set is not emptied at the request\'s end',
    '  if (state) state.stopped.clear();\n',
    ''],
  [only(ROW, PLACED), 'a message is placed without the teammates the person stopped',
    '    ...placeCalls(entry.agentId, calls, { stopped: state.stopped, busy: cut || helpersBusy(convoId) }),',
    '    ...placeCalls(entry.agentId, calls, { busy: cut || helpersBusy(convoId) }),'],
  [only(CLAUDE, LONE), 'a message is placed without the teammates the person stopped, through the server',
    '    ...placeCalls(entry.agentId, calls, { stopped: state.stopped, busy: cut || helpersBusy(convoId) }),',
    '    ...placeCalls(entry.agentId, calls, { busy: cut || helpersBusy(convoId) }),'],
  [only(ROW, PLACED), 'a lone call for a stopped teammate is not checked',
    '  const placed = calls.map(({ id, input }) => ({ id, input, verdict: classifyCall(leadId, input, { stopped }) }));',
    '  const placed = calls.map(({ id, input }) => ({ id, input, verdict: classifyCall(leadId, input, { stopped: calls.length > 1 ? stopped : null }) }));'],
  [only(CLAUDE, LONE), 'a lone call for a stopped teammate is not checked, through the server',
    '  const placed = calls.map(({ id, input }) => ({ id, input, verdict: classifyCall(leadId, input, { stopped }) }));',
    '  const placed = calls.map(({ id, input }) => ({ id, input, verdict: classifyCall(leadId, input, { stopped: calls.length > 1 ? stopped : null }) }));'],

  // ===== THE CONVERSATION'S STOP ENDS ONLY THE REPLY =====
  [only(REPLY, 'the reply stops, the batch goes on'), 'the reply\'s Stop kills the process',
    '    refusePending(ctx, convoId, { keepHelpers: true });\n',
    "    refusePending(ctx, convoId, { keepHelpers: true });\n    killProcessTree(entry.process, 'SIGTERM');\n"],
  [only(REPLY, 'the reply stops, the batch goes on'), 'the reply\'s Stop refuses a helper\'s permission',
    '    refusePending(ctx, convoId, { keepHelpers: true });\n',
    '    refusePending(ctx, convoId);\n'],
  [CARDS, 'a stopped reply removes the helpers\' cards',
    "        { type: 'remove-permission-cards', ...(message.replyOnly === true ? { keepHelpers: true } : {}) },",
    "        { type: 'remove-permission-cards' },"],
  [only(CLAUDE, 'reply stop falls back to Stop all: the interrupt is known not to work'), 'REPLY_STOP_WORKS is copied to a local',
    'function spares(convoId, proc) {\n  const told = module.exports.REPLY_STOP_WORKS ? ',
    'const replyStopWorks = true;\nfunction spares(convoId, proc) {\n  const told = replyStopWorks ? '],
  [only(REPLY, 'reply stop falls back to Stop all: the interrupt errors'), 'the interrupt\'s error does not fall back to Stop all',
    "    if (how !== 'success') { handleCancel(ctx, ws, { ...msg, all: true }); return; }\n",
    "    if (how !== 'success') return;\n"],

  // ===== THE REPLY'S STOP IS OFFERED ONLY WHERE IT SPARES EVERY HELPER =====
  [TOLD, 'the declaration is never written',
    '    try { proc.stdin.write(helpers.declaration(proc)); }',
    '    try { helpers.declaration(proc); }'],
  [TOLD, 'the declaration is written twice',
    '    try { proc.stdin.write(helpers.declaration(proc)); }',
    '    try { const line = helpers.declaration(proc); proc.stdin.write(line); proc.stdin.write(line); }'],
  [TOLD, 'the declaration is written after the first message',
    '    try { proc.stdin.write(helpers.declaration(proc)); }',
    '    try { setImmediate(() => proc.stdin.write(helpers.declaration(proc))); }'],
  [TOLD, 'the declaration is written to a routine',
    '  if (convoId && helpers.HELPERS_ENABLED) {\n    try',
    '  if (helpers.HELPERS_ENABLED) {\n    try'],
  [TOLD, 'the declaration is written with helpers off',
    '  if (convoId && helpers.HELPERS_ENABLED) {\n    try',
    '  if (convoId) {\n    try'],
  [only(ANSWER, 'a declaration\'s answer never reaches the page: cut short, as its process ends'), 'an answer a process ends on is sent to the page',
    "entry.buffer.startsWith('{\"type\":\"control_response\"')) entry.buffer = '';",
    "entry.buffer.startsWith('{\"type\":\"control_response\"')) entry.buffer += '';"],
  [RULE, 'the reply\'s Stop is offered with no answer to the declaration',
    '  if (!told || told.accepted !== true || ',
    '  if (!told || told.accepted === false || '],
  [RULE, 'the reply\'s Stop is offered though the declaration was refused',
    '  if (!told || told.accepted !== true || ',
    '  if (!told || told.accepted === null || '],
  [RULE, 'the reply\'s Stop is offered on an older Claude Code',
    '|| !told.version || compareVersions(told.version, SPARES_SINCE) < 0) return false;',
    '|| !told.version) return false;'],
  [RULE, 'the reply\'s Stop is offered on a Claude Code that names no version',
    '|| !told.version || compareVersions(told.version, SPARES_SINCE) < 0) return false;',
    '|| (told.version && compareVersions(told.version, SPARES_SINCE) < 0)) return false;'],
  [RULE, 'the reply\'s Stop is offered beside a foreground helper',
    'ENDED.has(row.state) || keptOf(row).backgrounded === true);',
    'true);'],
  [RULE, 'a helper that says nothing is taken to be in the background',
    'ENDED.has(row.state) || keptOf(row).backgrounded === true);',
    'ENDED.has(row.state) || keptOf(row).backgrounded !== false);'],
  [RULE, 'the page is told the reply can be stopped regardless',
    '...(run.told ? { replyStop: true } : {}) }));',
    '...(run.lead ? { replyStop: true } : {}) }));'],
  [only(OFFERED, 'one foreground helper'), 'a page that reloads is told the reply can be stopped regardless',
    '  const replyStop = spares(convoId, entry && !entry.interrupt && entry.process) ? ',
    '  const replyStop = entry && !entry.interrupt && entry.process ? '],
  [RULE, 'the page is not told again as a helper moves to the background',
    '    tellAgain(convoId);\n  }\n  return true;\n',
    '  }\n  return true;\n'],
  [RULE, 'the page is not told as the declaration is answered',
    "    told.accepted = said.subtype === 'success';\n    tellRunsOf(proc);\n",
    "    told.accepted = said.subtype === 'success';\n"],
  [CLICK, 'a click on the reply\'s Stop is not checked again',
    "    if (ends === 'all' && msg.reply === true && msg.all !== true) { helpers.tellRows(convoId, entry); return; }\n",
    ''],
  [CLICK, 'a click on the reply\'s Stop that stops nobody is not answered',
    '{ helpers.tellRows(convoId, entry); return; }',
    'return;'],
  [CLICK, 'a click whose interrupt errors is checked again as one for the reply',
    ' && msg.reply === true && msg.all !== true) {',
    ' && msg.reply === true) {'],
  [BUTTON, 'a click on the reply\'s Stop is not marked',
    ' : stopsAll(convoId) ? { all: true } : { reply: true });',
    ' : stopsAll(convoId) ? { all: true } : {});'],
  [BUTTON, 'a click that stopped nobody leaves nothing to click',
    '      stop.disabled = false;\n',
    ''],

  // ===== STOP ALL =====
  [ROW, 'Stop all deletes waiting rows',
    "    if (row.state === 'waiting' && !byPerson) run.rows.delete(id);",
    "    if (row.state === 'waiting') run.rows.delete(id);"],
  [only(CLAUDE, 'Stop all refuses held calls'), 'a held call is left open by Stop all',
    '  for (const hold of run.held) { clearTimeout(hold.timer); hold.answer({ allow: false }); }\n',
    '  for (const hold of run.held) clearTimeout(hold.timer);\n'],

  // ===== A CODEX HELPER THE PERSON STOPPED =====
  [only(CODEX, 'the guard interrupts a restart'), 'the Codex guard is removed',
    "  if (rec.stopped && (kind === 'start' || kind === 'turn' || kind === 'update')) {",
    '  if (false) {'],
  [only(CODEX, 'the steer, then the queue: once Fern\'s turn has ended'), 'the line for the lead is stored as the person\'s message',
    "    new Promise((resolve) => resolve(ctl.steer(line))).catch(() => ctl.queue(line));\n    deps.safeSend(JSON.stringify({ type: 'system', subtype: 'notice',",
    "    transcripts.loadTranscript(convoId).push({ role: 'user', agent: 'user', text: line });\n    transcripts.saveTranscript(convoId);\n    new Promise((resolve) => resolve(ctl.steer(line))).catch(() => ctl.queue(line));\n    deps.safeSend(JSON.stringify({ type: 'system', subtype: 'notice',"],
  [only(CODEX, 'interrupt error'), 'an interrupt error is drawn as "Stopped by you"',
    "    if (!worked) {\n      if (row.state === 'running') row.stopFailed = true;",
    "    if (!worked && row.state !== 'running') {\n      if (row.state === 'running') row.stopFailed = true;"],
  [MARK, 'a Codex row\'s Stop marks its helper stopped whenever the interrupt works',
    '    if (entry._turnThreadId === rec.leadThreadId) rec.stopped = true;\n',
    '    rec.stopped = true;\n'],
  [MARK, 'a Codex row\'s Stop never marks its helper stopped',
    '    if (entry._turnThreadId === rec.leadThreadId) rec.stopped = true;\n',
    ''],
  [TURNS, 'a helper given more work in a later turn is still told to the turn that first recorded it',
    '      rec.notify = this._activeTurns.get(rec.leadThreadId).helpers || rec.notify;\n',
    ''],
  [WIRING, 'a turn is never the person\'s to have stopped',
    '      cancelled: () => entry.cancelled === true,\n',
    '      cancelled: () => false,\n'],
  [WIRING, 'whether the person stopped the turn is taken out of the wiring',
    '      cancelled: () => entry.cancelled === true,\n',
    ''],
  [ROW, 'a Codex batch is kept before its row\'s Stop is answered',
    "(row.kind === 'codex' ? !keptOf(row).stopping : ",
    "(row.kind === 'codex' ? true : "],

  // ===== A LEAD'S END, AND A CALL THAT NEVER STARTED =====
  [only(SWEEP, 'a silent thread is swept'), 'the Codex sweep leaves a silent thread running',
    "      Object.assign(rec, { state: 'killed', withLead: true });\n      if (!rec.capped) this.interruptTurn(rec.threadId, rec.turnId).catch(() => {});\n      this._tellHelper(rec, 'end');\n",
    '      if (!rec.capped) this.interruptTurn(rec.threadId, rec.turnId).catch(() => {});\n'],
  [COUNT, 'a refused call is released without is_error',
    '    if (b.is_error === true && neverStarted(convoId, run, row)) ',
    '    if (neverStarted(convoId, run, row)) '],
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'room-stop-harness-'));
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
