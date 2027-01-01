'use strict';
// What every open window is told about a failing routine, through the real
// server: as each run ends, when one window dismisses the notice, and when the
// routine is deleted. What a window draws from it is in
// test/unit/failing-routines.test.js.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/harness.js');
const { agentFile, makeWorkspace } = require('../helpers/workspace.js');
const scheduler = require('../../lib/scheduler.js');
const { discoverAgents, rosterMessage } = require('../../lib/agents/discovery.js');

const TRIAGE = 'Inbox Triage';
const FAILS = 'I read the inbox.\n\nRUN STATUS: failed: Fernmail was shut';
const WORKS = 'All done.';
const routine = (name) => ({ name, schedule: 'every day at 07:00', prompt: name, enabled: true });
const agents = () => ({ wren: agentFile({ name: 'wren', displayName: 'Wren', type: 'specialist', order: 1,
  routines: [routine(TRIAGE), routine('Invoice Check')] }) });

let windows;
before(async () => {
  await h.boot({ agents: agents() });
  h.internal.stopScheduler();
  windows = [await h.connect(), await h.connect()];
});
after(async () => h.shutdown());

const routineIn = (m, name) => m.agents.find((a) => a.id === 'wren').routines.find((r) => r.name === name);

/** Do `act`, and give back the list each window is next sent with a roster `like` this. */
async function toldAfter(act, like = () => true) {
  const since = windows.map((w) => w.messages.length);
  act();
  const rosters = await Promise.all(windows.map((w, i) => w.waitFor((m) => m.type === 'agents' && like(m),
    { since: since[i], label: `a roster in window ${i + 1}` })));
  const [one, two] = rosters.map(({ msg }) => msg);
  assert.strictEqual(one.workspace, h.workspaceDir, 'the list names its workspace');
  assert.deepStrictEqual(one.failing, two.failing, 'the two windows were told different things');
  return one.failing;
}

/** One run of a routine, to its end: what both windows are told when it ends. */
function afterRun(says, { name = TRIAGE, trigger = 'scheduled' } = {}) {
  h.writeScenario([{ match: { agent: 'wren' }, turn: [{ text: says }] }]);
  return toldAfter(() => {
    const agent = discoverAgents().find((a) => a.id === 'wren');
    const r = agent.routines.find((x) => x.name === name);
    assert.ok(scheduler.executeRoutine(agent, r, `wren:${name}`, scheduler.schedulerNow(), trigger));
  }, (m) => routineIn(m, name).running === null);
}
const dismiss = (f, workspace = h.workspaceDir) => windows[0].send({
  type: 'dismiss_failing_routine', workspace, agentId: f.agentId, routine: f.routine, streak: f.streak });
const brief = (list) => list.map((f) => [f.routine, f.count, f.dismissed]);

test('every window is told as runs end and when one window dismisses, and a success by either trigger clears it', async () => {
  const [first] = await afterRun(FAILS);
  assert.deepStrictEqual([first.agent, first.routine, first.count, first.reason, first.dismissed],
    ['Wren', TRIAGE, 1, 'Fernmail was shut', false]);
  const [second, ...more] = await afterRun(FAILS);
  assert.deepStrictEqual(more, [], 'a further failure added a second one');
  assert.deepStrictEqual([second.count, second.streak], [2, first.streak]);
  assert.notStrictEqual(second.runId, first.runId, 'the latest run is the one it opens');
  assert.deepStrictEqual(brief(await afterRun(FAILS, { trigger: 'manual' })), [[TRIAGE, 2, false]], 'a run the person started counted');

  assert.deepStrictEqual(brief(await toldAfter(() => dismiss(second))), [[TRIAGE, 2, true]]);
  assert.deepStrictEqual(brief(await afterRun(FAILS)), [[TRIAGE, 3, true]], 'a further failure brought it back');

  for (const trigger of ['manual', 'scheduled']) {
    assert.deepStrictEqual(await afterRun(WORKS, { trigger }), [], `a ${trigger} success left it`);
    assert.deepStrictEqual(brief(await afterRun(FAILS)), [[TRIAGE, 1, false]], 'a new streak is a new notice');
  }
});

test('a run started from the notice that works takes it away', async () => {
  assert.strictEqual((await afterRun(FAILS)).length, 1);
  h.writeScenario([{ match: { agent: 'wren' }, turn: [{ text: WORKS }] }]);
  const ended = () => scheduler.readRunRecords().filter((r) => r.trigger === 'manual' && r.status === 'succeeded').length;
  const before = ended();
  assert.deepStrictEqual(await toldAfter(() => windows[0].send({ type: 'run_routine_now', agentId: 'wren', name: TRIAGE, occurrence: 0 }),
    (m) => routineIn(m, TRIAGE).running === null && ended() > before), []);
  await afterRun(FAILS);
});

test('a window left on another workspace cannot dismiss one here', async () => {
  const [f] = rosterMessage().failing;
  dismiss(f, makeWorkspace({}));
  // Answered in order, so the roster asked for next is built after it.
  windows[0].send({ type: 'get_agents' });
  const since = windows[0].messages.length;
  const { msg } = await windows[0].waitFor((m) => m.type === 'agents', { since, label: 'the roster asked for' });
  assert.deepStrictEqual(brief(msg.failing), [[TRIAGE, 1, false]]);
});

test('another workspace has none of its own, and it is there on the way back', () => {
  const before = rosterMessage().failing;
  assert.strictEqual(before.length, 1);
  h.internal.setWorkspace(makeWorkspace({ agents: agents() }));
  assert.deepStrictEqual(rosterMessage().failing, [], 'one workspace was told of another\'s');
  h.internal.setWorkspace(h.workspaceDir);
  h.internal.stopScheduler();
  assert.deepStrictEqual(rosterMessage().failing, before);
});

test('every window is told when the failing routine is deleted, by a window or in its file', async () => {
  const gone = (name) => (m) => !routineIn(m, name);
  assert.deepStrictEqual(await toldAfter(() => windows[0].send(
    { type: 'delete_routine', agentId: 'wren', name: TRIAGE, occurrence: 0 }), gone(TRIAGE)), []);

  assert.strictEqual((await afterRun(FAILS, { name: 'Invoice Check' })).length, 1);
  assert.deepStrictEqual(await toldAfter(() => fs.writeFileSync(path.join(h.workspaceDir, '.claude', 'agents', 'wren.md'),
    agentFile({ name: 'wren', displayName: 'Wren', type: 'specialist', order: 1, routines: [routine('Other')] })), gone('Invoice Check')), []);
});
