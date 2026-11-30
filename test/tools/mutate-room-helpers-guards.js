#!/usr/bin/env node
'use strict';
// Break each rule that keeps a lead's helpers to the team the person said yes
// to, in turn, and report which tests notice.
//
// A lead's Agent call reaches Rundock through the permission hook, and only
// while helpers are on. The hook refuses a call it could not check rather than
// letting it start, and gives the lead Rundock's own words for a refusal. The
// server matches each request to the lead's message by its call id, waits for
// that message to end and for nothing else, never lets in a call the lead's
// stream has answered with an error, and refuses a call that names the lead
// itself. Each of those can be lost with most tests still green, which is why
// each is broken on purpose here and a test must go red for it.
//
// A guard whose mutation turns nothing red is reported as a FAILURE rather
// than passed over. An experiment that changes nothing has not been run.
//
//   node test/tools/mutate-room-helpers-guards.js            # report
//   node test/tools/mutate-room-helpers-guards.js --markdown # the same, as a table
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

// The hook, run as the runtime runs it, against a server that answers or not.
const HOOK_SUITE = 'test/unit/permission-hook-agent.test.js';
const HOOK = { src: path.join(ROOT, 'scripts', 'permission-hook.js'), suite: HOOK_SUITE };
// The workspace settings, written with helpers on and off.
const SCAFFOLD = { src: path.join(ROOT, 'lib', 'workspace', 'scaffold.js'), suite: HOOK_SUITE };
// The rule each helper call is checked against.
const RULE = { src: path.join(ROOT, 'lib', 'delegation', 'helpers.js'), suite: 'test/unit/helpers-rule.test.js' };
// The server end to end: a hook request matched to the lead's message.
const MATCH = { src: path.join(ROOT, 'lib', 'delegation', 'helpers.js'), suite: 'test/integration/helpers-card.test.js' };
// The count and the cap, read from task lines and hook answers.
const COUNT = { src: path.join(ROOT, 'lib', 'delegation', 'helpers.js'), suite: 'test/unit/helpers-count.test.js' };
// The lead's stream, its result and its holds, end to end.
const STREAM_SUITE = 'test/integration/helpers-stream.test.js';
const STREAM = { src: path.join(ROOT, 'lib', 'delegation', 'engine.js'), suite: STREAM_SUITE };
const SERVER = { src: path.join(ROOT, 'server.js'), suite: STREAM_SUITE };
// The env every spawn is given.
const SPAWN_ENV = { src: path.join(ROOT, 'lib', 'runtime', 'claude.js'), suite: STREAM_SUITE };
// The count and its hook answers, end to end.
const STREAM_COUNT = { src: path.join(ROOT, 'lib', 'delegation', 'helpers.js'), suite: STREAM_SUITE };
// The server loaded with helpers off, then turned on.
const OFF = { src: path.join(ROOT, 'lib', 'delegation', 'helpers.js'), suite: 'test/integration/helpers-off.test.js' };
// A request waiting for the message its call is in, over a fake process, with
// mock timers: the waits themselves, and the stream they read.
const MATCH_SUITE = 'test/unit/helpers-match.test.js';
const WAIT = { src: path.join(ROOT, 'lib', 'delegation', 'helpers.js'), suite: MATCH_SUITE };
const WAIT_STREAM = { src: path.join(ROOT, 'lib', 'delegation', 'engine.js'), suite: MATCH_SUITE };
// The card itself, raised and taken down by the server.
const CARD = { src: path.join(ROOT, 'server.js'), suite: 'test/integration/helpers-match.test.js' };
// A lone teammate call beside helpers, placed over the real server.
const PLACED = { src: path.join(ROOT, 'lib', 'delegation', 'helpers.js'), suite: 'test/integration/helpers-match.test.js' };
const LONE_RUNNING = 'one teammate call while an earlier helper runs is a helper, the lead\'s process kept, whether its request came after the message ended or before';
const LONE_CAPPED = 'one teammate call after a cap refusal in the open request is a helper, the lead\'s process kept, whether its request came after the message ended or before';
const LONE_RUNNING_EARLY = 'while an earlier helper runs it is a helper, decided at the message\'s end and never handed over';
const LONE_CAPPED_EARLY = 'after a cap refusal in the open request it is a helper, decided at the message\'s end and never handed over';
// A request for a call in an open message, let in as it comes.
const LET_IN_EARLY = [
  '      timeRequest(state, waiter);\n    });\n',
  '      const open = state.open.find((m) => m.ids.has(id));\n'
    + '      if (!open) timeRequest(state, waiter);\n'
    + "      else waiter.found({ kind: 'helpers', lead: askedBy, leadProcess: open.proc, ids: [id], calls: [{ id, input: data.tool_input, verdict: classifyCall(askedBy, data.tool_input) }], answer: Promise.resolve({ allow: true }) });\n"
    + '    });\n',
];
// The lead's heartbeat, driven over a fake process.
const HEARTBEAT = { src: path.join(ROOT, 'lib', 'delegation', 'engine.js'), suite: 'test/unit/helpers-count.test.js' };

// ONE NAMED TEST, FOR A ROW WHOSE SUITE STARTS A SERVER. The integration suite
// starts a server and agents for every test, and a broken guard can leave
// several of them waiting out their timeouts, so a row that ran all of it
// would cost minutes. Such a row names the test that proves it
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
  // ===== A HELPER RUNDOCK COULD NOT CHECK NEVER STARTS =====
  [HOOK, 'an Agent call Rundock could not be asked about is no longer refused',
    'credentialAccess || agentCall;',
    'credentialAccess;'],

  // ===== A REQUEST IS ANSWERED ONLY BY THE MESSAGE ITS CALL CAME IN =====
  [only(MATCH, 'a request whose id is in no message of the lead is refused as unmatched once the wait is over'),
    'a request is answered by the lead\'s latest message whatever its call id',
    'latest && latest.lead === askedBy && latest.ids.includes(id)',
    'latest'],

  // ===== A REQUEST WAITS FOR ITS OWN MESSAGE TO END, AND FOR NOTHING ELSE =====
  [only(WAIT, 'a request that comes once its block has started waits for the message to end, however far past the match wait, and is answered by its placement'),
    'a request for a call in an open message is timed by the match wait',
    'const wait = open ? module.exports.MESSAGE_WAIT_MS : module.exports.MATCH_WAIT_MS;',
    'const wait = module.exports.MATCH_WAIT_MS;'],
  [only(WAIT, 'a request that comes before its block has started waits for the message to end too, once the start is read'),
    'a request that came before its block is still timed by the match wait once the block is read',
    '  for (const w of state.waiting) if (w.askedBy === entry.agentId && w.id === id) timeRequest(state, w);\n',
    ''],
  [only(WAIT, 'a message ended by its result, with no message_stop, answers the calls it finished'),
    'a request for a call in an open message is answered before the message ends',
    '      timeRequest(state, waiter);\n    });\n',
    '      if (!state.open.some((m) => m.ids.has(id))) timeRequest(state, waiter);\n'
      + "      else waiter.found({ kind: 'helpers', lead: askedBy, leadProcess: null, ids: [id], calls: [{ id, input: data.tool_input, verdict: classifyCall(askedBy, data.tool_input) }] });\n"
      + '    });\n'],
  [only(WAIT, 'an id in another lead\'s message is refused after the match wait, and that lead\'s own request is answered by the message'),
    'a block in another lead\'s message makes a request wait for that message',
    '(m) => m.lead === waiter.askedBy && m.ids.has(waiter.id)',
    '(m) => m.ids.has(waiter.id)'],
  [only(WAIT_STREAM, 'an id in a helper\'s own message is refused after the match wait, and the helper\'s message ends nothing of the lead\'s'),
    'a block in a helper\'s own message is read as the lead\'s',
    "  return helpers.HELPERS_ENABLED && typeof parsed.parent_tool_use_id === 'string' && parsed.parent_tool_use_id !== '';",
    '  return false;'],
  [only(WAIT_STREAM, 'a block that never closed is refused as its message ends, and the message\'s other call starts'),
    'a request for a call its message never placed waits on once the message has ended',
    '          if (helpers.HELPERS_ENABLED) helpers.messageEnded(convoId, entry);\n',
    ''],
  [only(WAIT, 'a call waiting for its message is refused at once when the lead\'s process closes, and another process closing leaves it'),
    'a request waiting for its message is kept once the lead has closed',
    '  messageOver(convoId, (m) => byPerson || !proc || m.proc === proc);\n',
    ''],
  [only(WAIT, 'a call waiting for its message is refused at once when the lead\'s process closes, and another process closing leaves it'),
    'another process closing refuses a request waiting for this lead\'s message',
    '(m) => byPerson || !proc || m.proc === proc',
    '() => true'],
  [only(WAIT, 'a call waiting for its message is refused at once when the person stops everyone'),
    'a request waiting for its message is kept when the person stops everyone',
    '(m) => byPerson || !proc || m.proc === proc',
    '(m) => !byPerson && (!proc || m.proc === proc)'],
  [only(WAIT, 'a call waiting for its message is refused at once when the lead\'s next message begins, and is no part of that one\'s batch'),
    'a request waiting for its message is kept once the lead\'s next message begins',
    '  messageOver(convoId, (m) => m.lead === leadId);\n',
    ''],
  [only(WAIT_STREAM, 'a call waiting for its message is refused at once when the lead\'s next message begins, and is no part of that one\'s batch'),
    'the calls of a message cut off before its end are placed with the next one\'s',
    '              entry.pendingAgentTools = null;\n            }\n',
    '            }\n'],
  [only(WAIT, 'a message that never ends'),
    'a request waits for an open message without a limit',
    '  const wait = open ?',
    '  if (open) return;\n  const wait = open ?'],
  [only(WAIT, 'the same call asked twice before its message ends'),
    'two requests waiting for one call are both answered by its message',
    '  if (state.answered.has(key)) return unmatched;\n  state.answered.add(key);\n',
    '  state.answered.add(key);\n'],
  [only(WAIT, 'an id refused after the match wait is refused when it is asked again, though a message then starts it'),
    'a request refused for matching nothing may be asked again',
    '  state.answered.add(key);\n  if (!placement) return unmatched;\n',
    '  if (!placement) return unmatched;\n  state.answered.add(key);\n'],
  [only(WAIT, 'a call refused while its message was open is refused when it is asked again, and when the message ends it is on no card and starts nothing'),
    'a call already refused is named on its batch\'s card',
    '  for (const c of placement.calls || []) if (state.answered.has(requestKey(placement.lead, c.id))) c.verdict = refused(NOTICES.unmatched);\n',
    ''],

  // ===== A CALL ITS STREAM HAS ANSWERED WITH AN ERROR IS NEVER LET IN =====
  [only(WAIT, 'a reply stopped while its message is written has the calls it had finished refused at once, and the one it was writing as it ends'),
    'a call its stream has answered with an error is let in',
    '    if (id && !row && b.is_error === true) callCutOff(convoId, entry, id);\n',
    ''],
  [only(WAIT, 'a call cut off while it waits for its message is refused at once, is on no card and never starts, and the calls beside it are decided without it'),
    'a call beside one its stream has answered with an error is refused with it',
    '  refuseWaiting(state, lead, [id]);\n',
    '  refuseWaiting(state, lead, message ? [...message.ids] : [id]);\n'],
  [only(WAIT, 'a call cut off while it waits for its message is refused at once, is on no card and never starts, and the calls beside it are decided without it'),
    'a request for a call cut off waits on until its message ends',
    '  refuseWaiting(state, lead, [id]);\n',
    ''],
  [only(WAIT, 'a call cut off before it is asked for is refused at once when it is, while its message is open and after it has ended'),
    'a call cut off before it is asked for is let in when it is',
    '  state.answered.add(key);\n  state.cutOff.add(key);\n',
    '  state.cutOff.add(key);\n'],
  [only(WAIT, 'a call cut off after its message ended and before any of its calls is asked for is on no card'),
    'a call cut off is named on its batch\'s card',
    '  if (call) call.verdict = refused(NOTICES.unmatched);\n',
    ''],
  [only(WAIT, 'a lone teammate call cut off is refused and never handed over, and the error for one Rundock had refused leaves its placement as it was'),
    'a lone call cut off is handed over',
    'busy: cut || helpersBusy(convoId)',
    'busy: helpersBusy(convoId)'],
  [only(WAIT, 'a lone teammate call cut off is refused and never handed over, and the error for one Rundock had refused leaves its placement as it was'),
    'the error that brings back Rundock\'s own refusal cuts the call off',
    '  if (state.answered.has(key) && !onCard) return;\n',
    ''],
  [only(WAIT, 'only an error, and only in the lead\'s own stream, cuts a call off'),
    'an error in another lead\'s stream cuts a call off',
    'state.open.find((m) => m.proc === proc && m.ids.has(id))',
    'state.open.find((m) => m.ids.has(id))'],
  [only(WAIT, 'only an error, and only in the lead\'s own stream, cuts a call off'),
    'an error in another lead\'s stream cuts off a call its message has placed',
    '(p) => p && p.leadProcess === proc && p.ids.includes(id)',
    '(p) => p && p.ids.includes(id)'],
  [only(WAIT, 'only an error, and only in the lead\'s own stream, cuts a call off'),
    'a result that is not an error cuts a call off',
    'if (id && !row && b.is_error === true) callCutOff',
    'if (id && !row) callCutOff'],
  [only(WAIT, 'it is refused at once, and the card is taken down and raised again without it for the calls left'),
    'a card is left as it was when a call on it is cut off',
    '  if (onCard) placement.askAgain();\n',
    ''],
  [only(WAIT, 'with every call on it cut off together, the card is taken down and none is raised in its place'),
    'a second call cut off with the first is left on the card raised again',
    '      done({ again: true });\n',
    '      resolve({ again: true });\n'],
  [only(WAIT, 'the error for a call Rundock refused leaves the card and the calls on it as they were'),
    'the error for a call Rundock refused takes down the card beside it',
    "state.asking.has(placement) && call.verdict.kind !== 'refused'",
    'state.asking.has(placement)'],
  [only(WAIT, 'it is cut off though another lead of the conversation has placed a message since'),
    'a call waiting on its card is cut off only while its message is the latest',
    '[state.latest, ...state.asking].find(',
    '[state.latest].find('],
  [only(WAIT, 'a card raised again and allowed past the hook\'s limit starts nothing, and one allowed inside it does'),
    'a card raised again and allowed past the hook\'s limit lets its calls in',
    '  if (again && Date.now() - came >= module.exports.HOOK_LIMIT_MS) return { allow: false, notice: NOTICES.unmatched };\n',
    ''],
  [only(CARD, 'a call cut off while it waits on its batch\'s card: its request is refused at once, and the window\'s card is ended and raised again for the calls left'),
    'a card taken down can still be answered',
    "    pendingPermissionRequests.delete(requestId);\n    safeSend(JSON.stringify({ type: 'permission_ended', requestId, reason: 'ended', _conversationId: convoId }));\n  };\n",
    "    safeSend(JSON.stringify({ type: 'permission_ended', requestId, reason: 'ended', _conversationId: convoId }));\n  };\n"],

  // ===== BESIDE HELPERS, A LONE TEAMMATE CALL IS A HELPER, HOWEVER EARLY IT ASKS =====
  [only(PLACED, LONE_RUNNING),
    'a lone teammate call while a helper runs is handed over',
    'busy: cut || helpersBusy(convoId)',
    'busy: cut || !!(runs.get(convoId) && runs.get(convoId).capRefused)'],
  [only(WAIT, LONE_RUNNING_EARLY),
    'a lone teammate call asked for early while a helper runs is handed over',
    'busy: cut || helpersBusy(convoId)',
    'busy: cut || !!(runs.get(convoId) && runs.get(convoId).capRefused)'],
  [only(PLACED, LONE_CAPPED),
    'a lone teammate call after a cap refusal is handed over',
    'busy: cut || helpersBusy(convoId)',
    'busy: cut || runningCount(convoId) > 0'],
  [only(WAIT, LONE_CAPPED_EARLY),
    'a lone teammate call asked for early after a cap refusal is handed over',
    'busy: cut || helpersBusy(convoId)',
    'busy: cut || runningCount(convoId) > 0'],
  [only(PLACED, LONE_RUNNING),
    'a lone call while a helper runs is let in before its message has ended, over the real server',
    ...LET_IN_EARLY],
  [only(WAIT, LONE_RUNNING_EARLY),
    'a lone call while a helper runs is let in before its message has ended',
    ...LET_IN_EARLY],
  [only(PLACED, LONE_CAPPED),
    'a lone call after a cap refusal is let in before its message has ended, over the real server',
    ...LET_IN_EARLY],
  [only(WAIT, LONE_CAPPED_EARLY),
    'a lone call after a cap refusal is let in before its message has ended',
    ...LET_IN_EARLY],

  // ===== A HELD CALL IS ANSWERED INSIDE THE HOOK'S LIMIT =====
  [only(WAIT, 'one whose message and card took longer is refused as its request reaches the limit, as a held call past its time is'),
    'a hold at the cap is not cut to the hook\'s limit',
    'Math.min(module.exports.HELPER_HOLD_MS, came + module.exports.HOOK_LIMIT_MS - Date.now())',
    'module.exports.HELPER_HOLD_MS'],
  [only(WAIT, 'one with nothing left is refused at once, as a held call past its time is, and a slot that frees then starts nothing'),
    'a call with nothing left of the hook\'s limit is held all the same',
    '    if (left > 0) hold.timer = setTimeout(late, left);\n    else late();\n',
    '    hold.timer = setTimeout(late, Math.max(1, left));\n'],

  // ===== A LEAD IS NEVER ITS OWN HELPER =====
  [RULE, 'a call naming the lead itself is no longer refused',
    "  if (wanted && [lead.name, lead.id, lead.displayName].some((n) => n && String(n).toLowerCase() === wanted)) {\n"
      + '    const n = nameOf(lead);\n'
      + "    return refused(`${n} can't be ${n}'s own helper. Do this part yourself.`);\n"
      + '  }\n',
    ''],

  // ===== OFF MEANS NO AGENT CALL REACHES THE HOOK =====
  [SCAFFOLD, 'the settings send Agent calls to the hook whether helpers are on or off',
    "if (require('../delegation/helpers.js').HELPERS_ENABLED) PRE_MATCHERS.push('Agent');",
    "if (true) PRE_MATCHERS.push('Agent');"],

  // ===== THE LEAD IS GIVEN RUNDOCK'S OWN WORDS FOR A REFUSAL =====
  [HOOK, 'the hook gives a refused Agent call the general refusal words instead of Rundock\'s',
    "agentCall && typeof result.notice === 'string' ? result.notice\n          : ",
    ''],

  // ===== A HELPER'S OWN LINES STAY OUT OF THE LEAD'S TURN =====
  [only(STREAM, 'with helpers on, a line from a helper never joins the lead\'s reply or its steps'),
    'a line with a parent_tool_use_id is read as the lead\'s',
    '        if (fromHelper(parsed)) continue;\n',
    ''],
  [only(STREAM, 'with helpers on, a line and a result whose parent_tool_use_id is empty are the lead\'s'),
    'a line whose parent_tool_use_id is empty is read as a helper\'s',
    " && parsed.parent_tool_use_id !== '';",
    ';'],

  // ===== NOTHING A REQUEST OR THE PAGE SENDS CHANGES THE COUNT =====
  [only(STREAM_COUNT, 'with helpers on, nothing in a hook request or a page message changes the count or the rows the page is sent'),
    'a request for a call already answered is answered again, and counted again',
    '  state.answered.add(key);\n  if (!placement) return unmatched;\n',
    '  if (!placement) return unmatched;\n'],

  // ===== EVERY READER READS THE SWITCH WHEN IT IS USED =====
  [only(OFF, 'the switch is read when it is used by the stream, the holds and the spawns: turned on after boot, each acts'),
    'a reader of the switch copies it to a local as the module loads',
    'function conversationDisallowedTools(list) {\n  if (!module.exports.HELPERS_ENABLED) return list;',
    'const helpersAtLoad = module.exports.HELPERS_ENABLED;\nfunction conversationDisallowedTools(list) {\n  if (!helpersAtLoad) return list;'],

  // ===== EVERY END LOWERS THE COUNT =====
  [COUNT, 'a helper reported killed stays running in the count',
    "killed: 'killed', failed: 'failed'",
    "failed: 'failed'"],

  // ===== THE REQUEST STAYS OPEN WHILE HELPERS RUN =====
  [only(STREAM, 'with helpers on, the lead\'s result while a helper runs sends no done and leaves it busy, and the first result after the helper ends sends done'),
    'the lead\'s result sends done while its helpers run',
    "if (!helping) safeSend(JSON.stringify({ type: 'system', subtype: 'done'",
    "safeSend(JSON.stringify({ type: 'system', subtype: 'done'"],
  [HEARTBEAT, 'a result held for the lead\'s helpers stops its heartbeat',
    '          if (!helping) stopClaudeTurnKeepalive(entry);\n',
    '          stopClaudeTurnKeepalive(entry);\n'],
  [only(SERVER, 'with helpers on, a lead the person started keeps its handoff marker\'s kill waiting while its helpers run'),
    'a handoff marker\'s kill is scheduled while the lead\'s helpers run',
    '  if (helpers.holdWhileHelping(convoId, () => { if (e.pendingKill && !e.exited) scheduleScopeReturnKill(e, convoId); })) return;\n',
    ''],
  [only(SERVER, 'with helpers on, the reaper keeps a lead whose helpers run, and reaps it once the request ends'),
    'the reaper reaps a lead whose helpers run',
    '    if (helpers.helping(convoId)) continue;\n',
    ''],
  [only(SERVER, 'with helpers on, three handoffs deep, nothing in the chain returns while the deepest lead\'s helpers run, and the hand-backs then return one level at a time'),
    'a kill is scheduled for the deepest lead of a three-deep chain while its helpers run',
    '  if (helpers.holdWhileHelping(convoId, () => { if (e.pendingKill && !e.exited) scheduleScopeReturnKill(e, convoId); })) return;\n',
    ''],
  [only(SERVER, 'the idle probe server.js registers reports the conversation busy while the lead\'s helpers run, and as it always has once they end'),
    'the idle probe reads no process, so a lead whose helpers run reads as idle',
    'auth.setIdleProbe(() => chatProcesses.size === 0 && ',
    'auth.setIdleProbe(() => '],

  // ===== AT MOST FIVE AT ONCE =====
  [COUNT, 'the cap lets a sixth helper start',
    'const HELPER_CAP = 5;',
    'const HELPER_CAP = 6;'],
  [COUNT, 'a held call waits for a slot for a different time by default',
    'HELPER_HOLD_MS: 100000,',
    'HELPER_HOLD_MS: 60000,'],

  // ===== A HELPER CAN'T START HELPERS OF ITS OWN =====
  [only(SPAWN_ENV, 'with helpers on, every conversation spawn carries the depth limit and refuses SendMessage'),
    'a conversation spawn is given no subagent spawn depth',
    "  if (convoId && require('../delegation/helpers.js').HELPERS_ENABLED) env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH = '1';\n",
    ''],
  [only(STREAM_COUNT, 'with helpers on, a running helper\'s Agent call, as Claude Code sends a subagent\'s, is refused through the hook and starts nothing'),
    'a running helper\'s own Agent call is no longer refused for coming from a helper',
    "  if (typeof data.agent_id === 'string') return { allow: false, notice: NOTICES.fromHelper };\n",
    ''],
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'room-helpers-harness-'));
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
