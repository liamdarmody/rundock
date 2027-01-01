'use strict';
// Which routines are failing, the notice each one gets above every view, and
// the count its row on the Routines screen carries.
//
// The server half reads run records from a real workspace folder. The page
// half evaluates the shipped files in a document and hands it messages through
// the client's own cases, cut out of app.js and run.
process.env.TZ = 'Europe/London';

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const config = require('../../lib/config.js');
const scheduler = require('../../lib/scheduler.js');
const failing = require('../../lib/agents/failing-routines.js');
const { makeTempDir } = require('../helpers/workspace.js');

const SILENT = scheduler.declaredOutcome({ kind: 'text', text: 'RUN STATUS: failed' }).reason;
const idOf = (n) => `7d1e0c52-0000-4000-8000-${String(n).padStart(12, '0')}`;
const day = (n, hour = 9) => new Date(2026, 11, n, hour).toISOString();

/** Run `n` of one routine, on 1 December plus n days. A `trigger` of null leaves the field out, as an old record does. */
function run(n, status, { trigger = 'scheduled', ...fields } = {}) {
  return { id: idOf(n), agent: 'wren', routine: 'Inbox Triage', status, startedAt: day(1 + n), error: null,
    ...(trigger ? { trigger } : {}), ...fields };
}

const ROSTER = [{ id: 'wren', displayName: 'Wren', routines: [{ name: 'Inbox Triage' }, { name: 'Invoice Check' }] }];

let dir;
let previous;
beforeEach(() => {
  previous = config.getWorkspace();
  dir = makeTempDir('failing-routines-');
  config.setWorkspace(dir);
  failing.forget();
});
afterEach(() => { config.setWorkspace(previous); failing.forget(); });

/** The records on disk, and what the server then says of them. */
function write(...records) {
  const runs = path.join(dir, '.rundock', 'runs');
  fs.rmSync(runs, { recursive: true, force: true });
  fs.mkdirSync(runs, { recursive: true });
  for (const r of records) fs.writeFileSync(path.join(runs, `${r.id}.json`), JSON.stringify(r));
  failing.forget();
}
function told(...records) {
  write(...records);
  return failing.failingRoutines(ROSTER);
}
const counts = (...records) => told(...records).map((f) => f.count);

describe('what failing means', () => {
  const FAILED = [run(1, 'succeeded'), run(2, 'failed'), run(3, 'failed')];

  test('the streak is every scheduled run that failed since the last success', () => {
    const [streak, ...rest] = told(run(0, 'failed'), ...FAILED);
    assert.deepStrictEqual(rest, []);
    assert.deepStrictEqual(streak, {
      agentId: 'wren', agent: 'Wren', routine: 'Inbox Triage', streak: idOf(2), runId: idOf(3),
      count: 2, since: day(3), last: day(4), reason: null, dismissed: false,
    });
  });

  test('a success by either trigger ends it, and a later scheduled failure starts another', () => {
    for (const trigger of ['scheduled', 'manual', null]) {
      assert.deepStrictEqual(counts(...FAILED, run(4, 'succeeded', { trigger })), [], `${trigger}`);
      assert.deepStrictEqual(told(...FAILED, run(4, 'succeeded', { trigger }), run(5, 'failed')).map((f) => [f.count, f.streak]),
        [[1, idOf(5)]], `${trigger}`);
    }
  });

  test('a cancelled, interrupted or running run, by either trigger, neither starts, lengthens nor ends one', () => {
    for (const status of ['cancelled', 'interrupted', 'running']) {
      for (const trigger of ['scheduled', 'manual', null]) {
        const other = (n) => run(n, status, { trigger });
        assert.deepStrictEqual(counts(other(1)), [], `${status} ${trigger} started one`);
        assert.deepStrictEqual(counts(run(1, 'succeeded'), other(2)), [], `${status} ${trigger} started one`);
        const [f] = told(run(1, 'failed'), other(2), run(3, 'failed'), other(4));
        assert.deepStrictEqual([f.count, f.streak, f.runId], [2, idOf(1), idOf(3)], `${status} ${trigger}`);
      }
    }
  });

  test('a failed run the person started neither starts, lengthens nor ends one', () => {
    const pressed = (n) => run(n, 'failed', { trigger: 'manual', declared: true, error: 'pressed' });
    assert.deepStrictEqual(counts(pressed(1)), []);
    const [f] = told(run(1, 'failed', { declared: true, error: 'Fernmail was shut' }), pressed(2));
    assert.deepStrictEqual([f.count, f.runId, f.last, f.reason], [1, idOf(1), day(2), 'Fernmail was shut']);
  });

  test('a record with no trigger counts as scheduled', () => {
    assert.deepStrictEqual(counts(run(1, 'failed', { trigger: null }), run(2, 'failed')), [2]);
  });

  test('two routines of one agent that share a name count as one; another name or agent counts apart', () => {
    write(run(1, 'failed'), run(2, 'failed'), run(3, 'failed', { routine: 'Invoice Check' }), run(4, 'failed', { agent: 'heron' }));
    const roster = [{ ...ROSTER[0], routines: [{ name: 'Inbox Triage' }, { name: 'Inbox Triage' }, { name: 'Invoice Check' }] },
      { id: 'heron', displayName: 'Heron', routines: [{ name: 'Inbox Triage' }] }];
    assert.deepStrictEqual(failing.failingRoutines(roster).map((f) => [f.agent, f.routine, f.count]),
      [['Heron', 'Inbox Triage', 1], ['Wren', 'Invoice Check', 1], ['Wren', 'Inbox Triage', 2]], 'the latest failure is first');
  });

  test('the reason is the latest run\'s, and only one the agent gave', () => {
    const reasonOf = (fields) => told(run(1, 'failed', { declared: true, error: 'an older one' }), run(2, 'failed', fields))[0].reason;
    assert.strictEqual(reasonOf({ declared: true, error: 'Fernmail was shut' }), 'Fernmail was shut');
    assert.strictEqual(reasonOf({ declared: true, error: SILENT }), null, 'the fixed sentence is not a reason');
    assert.strictEqual(reasonOf({ error: 'spawn ENOENT' }), null, 'a failure the agent did not declare has none');
  });

  test('a routine that is gone from the workspace, or whose agent is, is not listed', () => {
    write(run(1, 'failed'));
    assert.strictEqual(failing.failingRoutines(ROSTER).length, 1);
    assert.deepStrictEqual(failing.failingRoutines([{ ...ROSTER[0], routines: [{ name: 'Invoice Check' }] }]), []);
    assert.deepStrictEqual(failing.failingRoutines([]), []);
  });

  test('with no workspace open nothing is failing', () => {
    config.setWorkspace(null);
    assert.deepStrictEqual(failing.failingRoutines(ROSTER), []);
  });
});

describe('a dismissal', () => {
  const dismiss = (streak) => failing.dismiss({ agentId: 'wren', routine: 'Inbox Triage', streak });
  const shown = () => failing.failingRoutines(ROSTER).map((f) => [f.count, f.dismissed]);

  // What a server started afresh on this folder says, in a process of its own.
  function afterRestart() {
    const script = `require('./lib/config.js').setWorkspace(process.argv[1]);
      process.stdout.write(JSON.stringify(require('./lib/agents/failing-routines.js').failingRoutines(JSON.parse(process.argv[2]))))`;
    return JSON.parse(execFileSync(process.execPath, ['-e', script, dir, JSON.stringify(ROSTER)], { cwd: ROOT, encoding: 'utf-8' }))
      .map((f) => [f.count, f.dismissed]);
  }

  test('holds through a restart and further failures, and a new streak is a new notice', () => {
    write(run(1, 'failed'));
    assert.deepStrictEqual(afterRestart(), [[1, false]]);
    dismiss(idOf(1));
    assert.deepStrictEqual(shown(), [[1, true]]);
    assert.deepStrictEqual(afterRestart(), [[1, true]], 'forgotten by a restart');
    write(run(1, 'failed'), run(2, 'failed'));
    assert.deepStrictEqual(shown(), [[2, true]], 'a further failure brought it back');
    write(run(1, 'failed'), run(2, 'succeeded'), run(3, 'failed'));
    assert.deepStrictEqual(shown(), [[1, false]], 'a new streak stayed dismissed');
  });

  test('is for one routine, and for the streak it names', () => {
    write(run(1, 'failed'), run(2, 'failed', { routine: 'Invoice Check' }));
    dismiss(idOf(9));
    assert.deepStrictEqual(shown(), [[1, false], [1, false]], 'a dismissal of a streak that has ended hid this one');
    dismiss(idOf(1));
    assert.deepStrictEqual(failing.failingRoutines(ROSTER).map((f) => [f.routine, f.dismissed]),
      [['Invoice Check', false], ['Inbox Triage', true]]);
  });

  test('a damaged record of them is set aside and reads as none, and the next one is kept', (t) => {
    t.mock.method(console, 'error', () => {});
    write(run(1, 'failed'));
    for (const damaged of ['{"wren', '[]', 'null']) {
      fs.writeFileSync(path.join(dir, '.rundock', 'dismissed-failures.json'), damaged);
      failing.forget();
      assert.deepStrictEqual(shown(), [[1, false]], damaged);
      dismiss(idOf(1));
      assert.deepStrictEqual(afterRestart(), [[1, true]], damaged);
    }
  });
});

test('the records are read once, not for every roster, until something changes', (t) => {
  write(run(1, 'failed'));
  const read = t.mock.method(scheduler, 'readRunRecords');
  for (let i = 0; i < 3; i++) failing.failingRoutines(ROSTER);
  assert.strictEqual(read.mock.callCount(), 1);
  failing.forget();
  failing.failingRoutines(ROSTER);
  assert.strictEqual(read.mock.callCount(), 2);
});
