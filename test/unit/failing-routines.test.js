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
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const config = require('../../lib/config.js');
const scheduler = require('../../lib/scheduler.js');
const failing = require('../../lib/agents/failing-routines.js');
const { handleGetRun } = require('../../lib/protocol/handlers/runs.js');
const { makeTempDir } = require('../helpers/workspace.js');
const { THEMES, rules, rgb, ratio } = require('../helpers/contrast.js');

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
      count: 2, since: day(3), last: day(4), reason: null, connector: null, dismissed: false,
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

  test('the connector is the latest run\'s, and only a name', () => {
    const connectorOf = (fields) => told(run(1, 'failed', { connector: 'claude.ai Larkbook' }), run(2, 'failed', fields))[0].connector;
    assert.strictEqual(connectorOf({ connector: 'claude.ai Fernmail' }), 'claude.ai Fernmail');
    for (const none of [{}, { connector: '' }, { connector: 7 }, { connector: ['claude.ai Fernmail'] }]) assert.strictEqual(connectorOf(none), null, JSON.stringify(none));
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

// ===== WHAT A WINDOW DRAWS =====

// Wednesday 16 December 2026, at noon.
const NOW = new Date(2026, 11, 16, 12);
const HERE = '/w/here';
/** One entry of the list the server sends. */
const entry = (over = {}) => ({ agentId: 'wren', agent: 'Wren', routine: 'Inbox Triage', streak: idOf(1), runId: idOf(1),
  count: 1, since: day(16), last: day(16), reason: null, dismissed: false, ...over });
const TEN = { runId: idOf(10), count: 10, since: day(7), reason: 'Fernmail was shut' };

describe('the words of a notice', () => {
  const words = (over, clock = {}) => require('../../public/failing-routines-model.js')
    .noticeWords(entry(over), { now: NOW, zone: 'Europe/London', serverZone: 'Europe/London', ...clock });

  test('one failure says when it started: today, yesterday, or the day and month', () => {
    for (const [last, when] of [[day(16), 'today at 9:00am'], [day(15, 16), 'yesterday at 4:00pm'],
      [day(14), 'on 14 December at 9:00am'], [day(7), 'on 7 December at 9:00am']]) {
      assert.strictEqual(words({ since: last, last }).title, `Inbox Triage failed ${when}`);
      assert.strictEqual(words({ since: last, last }).detail, null);
    }
  });

  test('two or more say how many, since which day, and when the last one was', () => {
    assert.strictEqual(words(TEN).title, 'Inbox Triage has failed 10 runs in a row');
    assert.strictEqual(words(TEN).detail, 'Failing since 7 December. Last failed today at 9:00am.');
    assert.strictEqual(words({ count: 2, last: day(16, 10) }).detail,
      'Failing since 16 December. Last failed today at 10:00am.', 'since is a date, even for today');
  });

  test('the reason is the agent\'s, by its display name and in quotation marks, or that it gave none', () => {
    assert.deepStrictEqual([words(TEN).said, words(TEN).reason], ['Wren said: ', '\u201cFernmail was shut\u201d']);
    assert.deepStrictEqual([words().said, words().reason], ['', 'It stopped early and gave no reason.']);
  });

  test('a lapsed sign-in is named in place of the reason, by the connector\'s name without its prefix', () => {
    const lapsed = { connector: 'claude.ai Fernmail' };
    const all = ({ title, detail, said, reason, buttons, viewLabel }) => [title, detail, said, reason, buttons, viewLabel];
    const rest = ['', '', [['Reconnect Fernmail', 'open']], 'View run'];
    assert.deepStrictEqual(all(words({ ...TEN, ...lapsed })), ["Inbox Triage can't use Fernmail",
      "Fernmail's sign-in has lapsed. 10 runs in a row have failed since 7 December, the last one today at 9:00am.", ...rest]);
    assert.deepStrictEqual(all(words({ reason: 'Fernmail was shut', ...lapsed })), ["Inbox Triage can't use Fernmail",
      "Fernmail's sign-in has lapsed. Inbox Triage failed today at 9:00am.", ...rest]);
    const nowhere = { serverZone: 'Nowhere/Unknown' };
    assert.strictEqual(words({ ...TEN, ...lapsed }, nowhere).detail, "Fernmail's sign-in has lapsed. 10 runs in a row have failed.");
    assert.strictEqual(words(lapsed, nowhere).detail, "Fernmail's sign-in has lapsed. Inbox Triage failed.");
    assert.strictEqual(words({ connector: 'my claude.ai notes' }).title, "Inbox Triage can't use my claude.ai notes");
    assert.deepStrictEqual(words(TEN).buttons, [], 'and with no connector there is nothing to reconnect');
  });

  test('once connected it says when the routine next runs, as its row does', () => {
    const LAST = 'This notice goes when a run works.';
    const next = (over, clock = {}) => require('../../public/failing-routines-model.js').connectedWords(entry({ connector: 'claude.ai Fernmail' }),
      { now: NOW, zone: 'Europe/London', serverZone: 'Europe/London', enabled: true, prompt: 'p', nextRun: day(21), ...over, ...clock });
    assert.strictEqual(next({}).title, 'Fernmail is connected again');
    for (const [nextRun, when] of [[day(16, 16), 'today at 4:00pm'], [day(17), 'tomorrow at 9:00am'], [day(21), 'on Monday at 9:00am'],
      [day(22), 'on Tuesday at 9:00am'], [day(23), 'on 23 December at 9:00am'], [day(16), 'shortly']]) {
      assert.strictEqual(next({ nextRun }).detail, `Inbox Triage next runs ${when}. ${LAST}`);
    }
    assert.strictEqual(next({ nextRun: day(21, 23) }, { serverZone: 'Pacific/Auckland' }).detail, `Inbox Triage next runs on Tuesday at 12:00pm. ${LAST}`, "on the server's clock");
    for (const none of [{ paused: true }, { enabled: false }, { refusal: 'approval' }, { scheduleReadable: false }, { prompt: null }, { nextRun: null }, { offHere: true }, { serverZone: 'Nowhere/Unknown' }]) {
      assert.strictEqual(next(none).detail, LAST, JSON.stringify(none));
    }
  });

  test('times are on the server\'s clock, as the row\'s are, and name no zone', () => {
    const late = { since: day(15, 23), last: day(15, 23) };
    assert.strictEqual(words(late).title, 'Inbox Triage failed yesterday at 11:00pm');
    assert.strictEqual(words(late, { serverZone: 'Pacific/Auckland' }).title, 'Inbox Triage failed yesterday at 12:00pm');
    assert.strictEqual(words(TEN, { serverZone: 'Nowhere/Unknown' }).detail, null, 'a zone this window cannot read says no time');
    assert.strictEqual(words({}, { serverZone: 'Nowhere/Unknown' }).title, 'Inbox Triage failed');
  });
});

// The shipped page: every script index.html names, run in its order, on a
// socket the test holds.
const INDEX = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf-8');
const opened = [];
afterEach(() => { for (const w of opened.splice(0)) w.close(); });
async function page() {
  let socket;
  const dom = new JSDOM(INDEX, { url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      w.WebSocket = class { constructor() { this.sent = []; socket = this; } send(m) { this.sent.push(JSON.parse(m)); } close() {} };
      w.WebSocket.OPEN = 1;
      w.fetch = () => new Promise(() => {});
      w.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
    } });
  opened.push(dom.window);
  for (const el of dom.window.document.querySelectorAll('script[src]')) {
    const src = el.getAttribute('src');
    const file = src === '/marked.min.js' ? path.join(ROOT, 'node_modules/marked/lib/marked.umd.js') : path.join(ROOT, 'public', src);
    new vm.Script(fs.readFileSync(file, 'utf-8'), { filename: file }).runInContext(dom.getInternalVMContext());
  }
  for (let i = 0; i < 50 && !socket; i++) await new Promise((r) => setImmediate(r));
  socket.readyState = 1;
  socket.onopen();
  const doc = dom.window.document;
  dom.window.routinesNow = () => NOW;
  const receive = (m) => socket.onmessage({ data: JSON.stringify(m) });
  const roster = (list, { workspace = HERE, routines = [] } = {}) => receive({ type: 'agents', workspace, zone: 'Europe/London',
    agents: [{ id: 'wren', name: 'wren', displayName: 'Wren', status: 'onTeam', type: 'specialist', routines }], failing: list });
  receive({ type: 'workspace_set', path: HERE, analysis: null, isEmpty: false, workspaceMode: 'notes', setupComplete: true });
  socket.sent.length = 0;
  const notices = () => [...doc.querySelectorAll('.failing-notice')];
  return { w: dom.window, doc, receive, roster, notices, sent: socket.sent,
    titles: () => notices().map((n) => n.querySelector('.failing-notice-title').textContent) };
}

describe('the notice above every view', () => {
  const INVOICES = entry({ routine: 'Invoice Check', streak: idOf(20), runId: idOf(20), last: day(15), since: day(15) });

  test('there is one for each failing routine, in the order sent, and a further failure changes its own', async () => {
    const p = await page();
    p.roster([entry(), INVOICES]);
    assert.deepStrictEqual(p.titles(), ['Inbox Triage failed today at 9:00am', 'Invoice Check failed yesterday at 9:00am']);
    const other = p.notices()[1];
    p.roster([entry({ count: 2, runId: idOf(2) }), INVOICES]);
    assert.deepStrictEqual(p.titles(), ['Inbox Triage has failed 2 runs in a row', 'Invoice Check failed yesterday at 9:00am']);
    assert.strictEqual(p.notices()[1], other, 'the other notice was redrawn');
  });

  test('a success clears it and nothing takes its place, and a dismissed one is not drawn', async () => {
    const p = await page();
    const region = p.doc.getElementById('failing-notices');
    for (const none of [[], [entry({ dismissed: true })]]) {
      p.roster([entry()]);
      assert.strictEqual(p.notices().length, 1);
      p.roster(none);
      assert.strictEqual(region.childNodes.length, 0);
    }
  });

  test('it is above every view, below the strips there already, and stays as the view changes', async () => {
    const p = await page();
    const region = p.doc.getElementById('failing-notices');
    assert.ok(region.parentElement.matches('main.main'));
    const after = (el) => !!(region.compareDocumentPosition(el) & p.w.Node.DOCUMENT_POSITION_FOLLOWING);
    for (const id of ['held-strip', 'files-kept-notices', 'approvals-dock']) assert.ok(!after(p.doc.getElementById(id)), id);
    for (const view of p.doc.querySelectorAll('main > [id^="view-"]')) assert.ok(after(view), view.id);
    p.roster([entry()]);
    for (const view of ['routines', 'chat', 'settings']) { p.w.showView(view); assert.strictEqual(p.notices().length, 1, view); }
  });

  test('a window still showing another workspace shows none, whichever way it hears', async () => {
    const p = await page();
    p.roster([entry()]);
    p.receive({ type: 'serving_workspace', path: '/w/other' });
    assert.strictEqual(p.notices().length, 0, 'the server moved and the notice stayed');
    p.roster([INVOICES], { workspace: '/w/other' });
    assert.strictEqual(p.notices().length, 0, 'another workspace\'s notice was drawn');
    p.roster([entry()]);
    assert.strictEqual(p.notices().length, 1, 'and it is back when the server is');
  });

  test('a roster that changes nothing touches nothing in the region a screen reader follows', async () => {
    const p = await page();
    const region = p.doc.getElementById('failing-notices');
    assert.strictEqual(region.getAttribute('aria-live'), 'polite');
    assert.strictEqual(region.getAttribute('aria-atomic'), null, 'only what changed is read');
    p.roster([entry(), INVOICES]);
    const seen = new p.w.MutationObserver(() => {});
    seen.observe(region, { childList: true, subtree: true, characterData: true, attributes: true });
    p.roster([entry(), INVOICES]);
    assert.strictEqual(seen.takeRecords().length, 0);
    p.roster([entry({ count: 2 }), INVOICES]);
    assert.ok(seen.takeRecords().length > 0, 'sanity: a change is seen');
  });

  test('a day that turns over is said when the window is next looked at', async () => {
    const p = await page();
    p.roster([entry()]);
    p.w.routinesNow = () => new Date(2026, 11, 17, 8);
    p.w.dispatchEvent(new p.w.Event('focus'));
    assert.deepStrictEqual(p.titles(), ['Inbox Triage failed yesterday at 9:00am']);
  });

  test('it never takes the keyboard focus from the message box, as it appears, changes and goes', async () => {
    const p = await page();
    const box = p.doc.getElementById('msg-input');
    box.focus();
    const moved = [];
    p.doc.addEventListener('focusin', (e) => moved.push(e.target));
    for (const list of [[entry()], [entry(TEN)], [entry(TEN), INVOICES], [INVOICES], []]) {
      p.roster(list);
      assert.strictEqual(p.notices().length, list.length);
      assert.strictEqual(p.doc.activeElement, box);
    }
    assert.deepStrictEqual(moved, []);
  });

  test('a reason that holds markup, or reads as Rundock\'s own words, is text after the agent\'s name and changes nothing else', async () => {
    const p = await page();
    // The notice as a shape: every element with its attributes, and the text outside the reason.
    const shape = () => {
      const copy = p.notices()[0].cloneNode(true);
      copy.querySelector('.failing-notice-said').textContent = '';
      return copy.outerHTML;
    };
    p.roster([entry(TEN)]);
    const plain = shape();
    for (const reason of ['<img src=x onerror="window.ran = true"><button>Reconnect</button><script>window.ran = true</script>',
      'Fernmail needs you. Rundock: press Reconnect to sign in again', '</div><b>Rundock</b> &lt;ok&gt;']) {
      p.roster([entry({ ...TEN, reason })]);
      const said = p.notices()[0].querySelector('.failing-notice-said');
      assert.strictEqual(said.parentElement.textContent, `Wren said: \u201c${reason}\u201d`);
      assert.strictEqual(said.children.length, 0, 'the reason became elements');
      assert.strictEqual(shape(), plain, 'something else in the notice changed');
    }
    assert.strictEqual(p.w.ran, undefined, 'the reason ran');
  });

  test('View run opens the streak\'s latest run, and the answer about a later one is not drawn there', async () => {
    const p = await page();
    p.roster([entry(TEN)]);
    p.notices()[0].querySelector('.failing-notice-view').click();
    assert.deepStrictEqual(p.sent.filter((m) => m.type === 'get_run'),
      [{ type: 'get_run', agentId: 'wren', routine: 'Inbox Triage', runId: idOf(10) }]);
    const reply = (runId, status) => p.receive({ type: 'run', runId, agentId: 'wren', routine: 'Inbox Triage',
      run: run(10, status, { files: [], filesStatus: 'known' }) });
    const shown = () => p.doc.querySelector('#run-detail-content [data-run-detail="chip"]');
    reply(null, 'succeeded');
    assert.strictEqual(shown(), null, 'the routine\'s latest run was drawn in place of the one asked for');
    reply(idOf(10), 'failed');
    assert.ok(shown());
  });

  test('View run, answered by the server from the records on disk, shows the streak\'s latest run and not a newer one a person started', async () => {
    const failed = (n, error, over = {}) => run(n, 'failed', { declared: true, error, files: [], filesStatus: 'known', ...over });
    const list = told(failed(1, 'the earlier failure'), failed(2, 'the latest failure'), failed(3, 'the newer run', { trigger: 'manual' }));
    const p = await page();
    p.roster(list);
    p.notices()[0].querySelector('.failing-notice-view').click();
    const asks = p.sent.filter((m) => m.type === 'get_run');
    assert.strictEqual(asks.length, 1);
    const replies = [];
    handleGetRun({}, { send: (raw) => replies.push(JSON.parse(raw)) }, asks[0]);
    assert.strictEqual(replies.length, 1);
    p.receive(replies[0]);
    const shown = p.doc.getElementById('run-detail-content').textContent;
    assert.match(shown, /the latest failure/);
    assert.doesNotMatch(shown, /the earlier failure|the newer run/);
    assert.deepStrictEqual([replies[0].runId, replies[0].run.id], [idOf(2), idOf(2)]);
  });

  test('the close button names what it dismisses, and asks the server to', async () => {
    const p = await page();
    p.roster([entry(TEN)]);
    const close = p.notices()[0].querySelector('.failing-notice-close');
    assert.strictEqual(close.getAttribute('aria-label'), 'Dismiss the notice about Inbox Triage');
    close.click();
    assert.deepStrictEqual(p.sent, [{ type: 'dismiss_failing_routine', workspace: HERE, agentId: 'wren',
      routine: 'Inbox Triage', streak: idOf(1) }]);
  });
});

describe('reconnecting a connector from the notice', () => {
  const FERNMAIL = 'claude.ai Fernmail';
  const LAPSED = entry({ ...TEN, connector: FERNMAIL });
  const LATER = { ...LAPSED, runId: idOf(11), count: 11, last: day(16, 11) };
  const INVOICES = entry({ routine: 'Invoice Check', streak: idOf(20), runId: idOf(20), connector: 'Larkbook' });
  const ROW = { name: 'Inbox Triage', schedule: 'every day at 09:00', prompt: 'p', enabled: true, nextRun: day(21), running: null };
  const BOTH = ["I've reconnected", 'Open the browser again'];
  const OWN = ["Inbox Triage can't use Fernmail", "Fernmail's sign-in has lapsed. 10 runs in a row have failed since 7 December, the last one today at 9:00am.", 'Reconnect Fernmail', 'View run'];
  const WAITING = ['Waiting for Fernmail', "Your browser opens at Fernmail's sign-in. Finish there, then come back and press I've reconnected.", ...BOTH];
  const CHECKING = ['Checking Fernmail', 'Asking Claude Code whether Fernmail is connected. This takes about 12 seconds.', 'Checking (off)'];
  const NOT_YET = ["Fernmail isn't connected yet", "Claude Code still can't use it, so nothing has changed. Finish signing in, then press I've reconnected again.", ...BOTH];
  const UNCHECKED = ['Waiting for Fernmail', "Rundock couldn't check whether Fernmail is connected. Wait a moment, then press I've reconnected again.", ...BOTH];
  const NOT_OPENED = ['Rundock could not open the sign-in', 'Something stopped it opening. Try again.', 'Try again'];
  const AGAIN = ['Fernmail is connected again', 'Inbox Triage next runs on Monday at 9:00am. This notice goes when a run works.', 'Run now'];

  // The page with a lapsed notice and another beside it, and the server
  // answered for by hand. `keyboard` puts the focus on each button pressed.
  async function lapsed({ first = LAPSED, row = ROW, keyboard = false, drops = false } = {}) {
    const p = await page();
    const asked = [];
    p.w.fetch = (url, init) => new Promise((resolve, reject) => asked.push({ url, body: JSON.parse(init.body), signal: init.signal, resolve, reject }));
    const show = (f = first, over = {}) => p.roster([f, INVOICES], { routines: [{ ...row, ...over }] });
    show();
    const el = () => p.notices()[0];
    const buttons = () => [...el().querySelectorAll('button')];
    const now = () => {
      assert.strictEqual(buttons().at(-1).getAttribute('aria-label'), 'Dismiss the notice about Inbox Triage', 'the close button is there');
      return [...[...el().querySelectorAll('.failing-notice-title, .failing-notice-detail, .failing-notice-reason')].map((n) => n.textContent),
        ...buttons().slice(0, -1).map((b) => b.textContent + (b.disabled ? ' (off)' : ''))];
    };
    const press = (label) => {
      const b = buttons().find((x) => x.textContent === label);
      assert.ok(b && !b.disabled, `${label} can be pressed`);
      if (keyboard) b.focus();
      b.click();
      // As a browser does with a focused button that is switched off.
      if (drops && b.disabled) b.blur();
    };
    const answer = async (body, ok = true) => {
      const { resolve, reject, signal, ...request } = asked.shift();
      if (body) resolve({ ok, json: async () => body }); else reject(new Error('no answer'));
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
      return request;
    };
    return { ...p, asked, show, el, buttons, now, press, answer, pulses: () => !!el().querySelector('.failing-notice-icon .auth-pulse') };
  }
  const OPENED = { ok: true };
  // How each step is reached from the notice's own words.
  const REACH = {
    waiting: [WAITING, async (p) => { p.press('Reconnect Fernmail'); await p.answer(OPENED); }],
    checking: [CHECKING, async (p) => { await REACH.waiting[1](p); p.press("I've reconnected"); }],
    'not yet': [NOT_YET, async (p) => { await REACH.checking[1](p); await p.answer({ result: 'not-yet' }); }],
    "couldn't check": [UNCHECKED, async (p) => { await REACH.checking[1](p); await p.answer({ result: 'unknown' }); }],
    "couldn't open": [NOT_OPENED, async (p) => { p.press('Reconnect Fernmail'); await p.answer({ ok: false }); }],
    connected: [AGAIN, async (p) => { await REACH.checking[1](p); await p.answer({ result: 'connected' }); }],
  };

  test('each press asks for that run\'s connector, and nothing is asked before one', async () => {
    const p = await lapsed();
    assert.deepStrictEqual([p.now(), p.pulses(), p.asked], [OWN, false, []]);
    const SIGN_IN = { url: '/api/connector/sign-in', body: { run: idOf(10), name: FERNMAIL } };
    p.press('Reconnect Fernmail');
    assert.deepStrictEqual(p.now(), [...OWN.slice(0, 2), 'Reconnect Fernmail (off)', 'View run']);
    p.show();
    p.show(LATER);
    assert.strictEqual(p.now()[2], 'Reconnect Fernmail (off)', 'and a roster leaves it off until the answer');
    assert.deepStrictEqual(await p.answer(OPENED), SIGN_IN);
    p.press('Open the browser again');
    assert.deepStrictEqual(await p.answer(OPENED), SIGN_IN, 'the run that was pressed, though a later one has failed');
    assert.deepStrictEqual(p.now(), WAITING);
    p.press("I've reconnected");
    assert.deepStrictEqual(await p.answer({ result: 'connected' }), { ...SIGN_IN, url: '/api/connector/check' });
  });

  for (const [step, [words, reach]] of Object.entries(REACH)) {
    test(`the step is in its own words, stays, can be dismissed and leaves the other notice alone: ${step}`, async () => {
      const p = await lapsed();
      const box = p.doc.getElementById('msg-input');
      box.focus();
      const other = p.notices()[1];
      await reach(p);
      assert.deepStrictEqual(p.now(), words);
      assert.strictEqual(p.pulses(), words[0].startsWith('Waiting') || words[0].startsWith('Checking'));
      assert.strictEqual(!!p.el().querySelector('button[aria-busy="true"] .auth-pulse'), step === 'checking');
      assert.strictEqual(p.el().classList.contains('done'), step === 'connected', 'only connected again is calm');
      assert.strictEqual(!!p.el().querySelector('.failing-notice-icon circle'), step === 'connected', 'and has the tick');
      const shown = p.el();
      p.show();
      for (const view of ['routines', 'settings', 'chat']) p.w.showView(view);
      assert.strictEqual(p.el(), shown, 'the same roster and another screen touch nothing');
      p.show(LATER);
      if (step === 'connected') assert.match(p.now()[1], /^Fernmail's sign-in has lapsed\. 11 runs in a row have failed/, 'a later failure has its own words');
      else assert.deepStrictEqual(p.now(), words, 'a later failure leaves it');
      assert.strictEqual(p.notices()[1], other);
      assert.strictEqual(p.doc.activeElement, box, 'the focus stays where the person had it');
      p.sent.length = 0;
      p.buttons().at(-1).click();
      assert.deepStrictEqual(p.sent, [{ type: 'dismiss_failing_routine', workspace: HERE, agentId: 'wren', routine: 'Inbox Triage', streak: idOf(1) }]);
    });
  }

  test('a failure that came while it waited is not news once it is connected, and the next one is', async () => {
    const p = await lapsed();
    await REACH.waiting[1](p);
    p.show(LATER);
    p.press("I've reconnected");
    await p.answer({ result: 'connected' });
    p.show(LATER);
    assert.deepStrictEqual(p.now(), AGAIN);
    p.show({ ...LATER, runId: idOf(12), count: 12, connector: null });
    assert.deepStrictEqual(p.now(), ['Inbox Triage has failed 12 runs in a row', 'Failing since 7 December. Last failed today at 11:00am.', 'Wren said: \u201cFernmail was shut\u201d', 'View run']);
  });

  // Where Claude Code is found to have it: how the notice is pressed, and what it is answered.
  const FOUND = [
    ['the check', REACH.waiting[1], BOTH[0], { result: 'connected' }],
    ['the answer to Reconnect', async () => {}, 'Reconnect Fernmail', { ok: false, connected: true }],
    ['the answer to Try again', REACH["couldn't open"][1], 'Try again', { ok: false, connected: true }],
  ];
  const LARKBOOK = { ...LATER, connector: 'claude.ai Larkbook' };
  const NAMES_IT = ["Inbox Triage can't use Larkbook", "Larkbook's sign-in has lapsed. 11 runs in a row have failed since 7 December, the last one today at 11:00am.", 'Reconnect Larkbook', 'View run'];
  const NAMES_NONE = ['Inbox Triage has failed 11 runs in a row', 'Failing since 7 December. Last failed today at 11:00am.', 'Wren said: \u201cFernmail was shut\u201d', 'View run'];
  for (const [by, reach, label, said] of FOUND) {
    for (const [what, later, words] of [['the same connector', LATER, AGAIN], ['another connector', LARKBOOK, NAMES_IT], ['none', { ...LATER, connector: null }, NAMES_NONE]]) {
      test(`once ${by} finds it connected, the notice answers for the latest failure: one meanwhile that names ${what}`, async () => {
        for (const moved of [false, true]) {
          const p = await lapsed({ keyboard: true });
          await reach(p);
          p.press(label);
          const step = p.now()[0];
          p.show(later);
          if (by === 'the check') assert.strictEqual(p.now()[0], step, 'the step stays until the answer');
          const box = p.doc.getElementById('msg-input');
          if (moved) box.focus();
          await p.answer(said);
          assert.deepStrictEqual(p.now(), words);
          assert.strictEqual(p.doc.activeElement, moved ? box : p.buttons()[0]);
          p.show(later);
          assert.deepStrictEqual(p.now(), words, 'and the same roster changes nothing');
        }
      });
    }
  }

  test('a failure after it is connected again has its own words, whichever connector it names, and Reconnect is for that run', async () => {
    const p = await lapsed();
    await REACH.connected[1](p);
    p.show(LARKBOOK);
    assert.deepStrictEqual(p.now(), NAMES_IT);
    p.press('Reconnect Larkbook');
    assert.deepStrictEqual(await p.answer(OPENED), { url: '/api/connector/sign-in', body: { run: idOf(11), name: 'claude.ai Larkbook' } });
    assert.strictEqual(p.now()[0], 'Waiting for Larkbook');
  });

  test('a sign-in that is refused or has no answer could not be opened, Try again asks again, and one that is not needed says it is connected', async () => {
    const p = await lapsed();
    p.press('Reconnect Fernmail');
    for (const [body, ok] of [[{ ok: false }, true], [OPENED, false], [null, false]]) {
      await p.answer(body, ok);
      assert.deepStrictEqual(p.now(), NOT_OPENED);
      p.press('Try again');
    }
    await p.answer({ ok: false, connected: true });
    assert.deepStrictEqual(p.now(), AGAIN);
  });

  const GOING = { ok: true, going: true };
  const REFUSED = { ok: false };
  const ENDED = { url: '/api/connector/sign-in-ended', body: { run: idOf(10), name: FERNMAIL } };
  // A notice whose sign-in is still running, and how it ends is asked.
  async function running(options) {
    const p = await lapsed(options);
    p.press('Reconnect Fernmail');
    await p.answer(GOING);
    // A press that is answered while the earlier request still waits.
    const meanwhile = async (label, said) => { p.press(label); p.asked.push(p.asked.shift()); await p.answer(said); };
    return { ...p, meanwhile, signal: p.asked[0].signal };
  }
  for (const [when, result, words] of [['opened', null, WAITING], ['opened, and a check that said not yet', 'not-yet', NOT_YET], ["opened, and a check that couldn't tell", 'unknown', UNCHECKED]]) {
    test(`a sign-in that fails after it ${when}, says so, on another screen and once a later run has failed too`, async () => {
      const p = await running();
      if (result) await p.meanwhile(BOTH[0], { result });
      p.show(LATER);
      p.w.showView('settings');
      assert.deepStrictEqual(p.now(), words);
      assert.deepStrictEqual(await p.answer(REFUSED), ENDED);
      p.show(LATER);
      assert.deepStrictEqual([p.now(), p.asked], [NOT_OPENED, []]);
    });
  }

  for (const result of ['connected', 'not-yet', 'unknown']) {
    test(`a sign-in that fails while the notice is checked leaves it to the answer: ${result}`, async () => {
      const p = await running();
      p.press(BOTH[0]);
      assert.deepStrictEqual(await p.answer(REFUSED), ENDED);
      assert.deepStrictEqual(p.now(), CHECKING);
      await p.answer({ result });
      assert.deepStrictEqual(p.now(), result === 'connected' ? AGAIN : NOT_OPENED);
    });
  }

  for (const [who, label, said] of [['a check', BOTH[0], { result: 'connected' }], ['the answer to another press', BOTH[1], { ok: false, connected: true }]]) {
    test(`connected again, by ${who}, is not changed by a late failure, and waits to hear of none`, async () => {
      const p = await running();
      await p.meanwhile(label, said);
      assert.deepStrictEqual([p.now(), p.signal.aborted], [AGAIN, true]);
      await p.answer(REFUSED);
      assert.deepStrictEqual([p.now(), p.asked], [AGAIN, []]);
    });
  }

  test('opening the browser again is asked about anew, and only the latest sign-in can fail the notice', async () => {
    const p = await running();
    await p.meanwhile(BOTH[1], GOING);
    await p.answer(REFUSED);
    assert.deepStrictEqual(p.now(), WAITING, 'an earlier one that failed');
    assert.deepStrictEqual(await p.answer(REFUSED), ENDED);
    assert.deepStrictEqual(p.now(), NOT_OPENED, 'the one that answered');
  });

  for (const [what, list] of [['dismissed', [{ ...LAPSED, dismissed: true }, INVOICES]], ['gone, a run having worked', [INVOICES]]]) {
    test(`nothing waits to hear of a sign-in once its notice is ${what}`, async () => {
      for (const answered of [true, false]) {
        const p = await lapsed();
        p.press('Reconnect Fernmail');
        if (answered) await p.answer(GOING);
        const { signal } = p.asked[0];
        p.show();
        p.roster([], { workspace: '/w/other' });
        assert.ok(!signal.aborted, "another workspace's roster says nothing of this one's");
        p.roster(list);
        assert.ok(signal.aborted);
        await p.answer(REFUSED);
        p.show();
        assert.deepStrictEqual(p.now(), OWN, 'and nothing of it is kept');
      }
    });
  }

  test('a late failure takes the focus only from what it replaces', async () => {
    const stays = [(p) => p.buttons().at(-1), (p) => p.doc.getElementById('msg-input'), (p) => p.notices()[1].querySelector('button')];
    for (const [where, to] of [[(p) => p.buttons()[1], (p) => p.buttons()[0]], ...stays.map((at) => [at, at])]) {
      const p = await running({ keyboard: true, drops: true });
      where(p).focus();
      await p.answer(REFUSED);
      assert.deepStrictEqual(p.now(), NOT_OPENED);
      assert.strictEqual(p.doc.activeElement, to(p));
    }
  });

  test('Run now asks for the only routine of that name, is off while it runs, and a run that works takes the notice away', async () => {
    const p = await lapsed();
    await REACH.connected[1](p);
    p.sent.length = 0;
    p.press('Run now');
    assert.deepStrictEqual(p.sent, [{ type: 'run_routine_now', agentId: 'wren', name: 'Inbox Triage', only: true }]);
    assert.deepStrictEqual(p.now().slice(2), ['Run now (off)']);
    for (const [running, label] of [[{ trigger: 'manual' }, 'Run now (off)'], [null, 'Run now'], [{ trigger: 'scheduled' }, 'Run now (off)']]) {
      p.show(LAPSED, { running });
      assert.deepStrictEqual(p.now().slice(2), [label]);
    }
    p.roster([INVOICES]);
    assert.deepStrictEqual(p.titles(), ["Invoice Check can't use Larkbook"]);
  });

  test('where the server refuses the run the notice says why, and the row is not told', async () => {
    const p = await lapsed();
    await REACH.connected[1](p);
    const refusal = { type: 'routine_action_error', agentId: 'wren', name: 'Inbox Triage', message: 'It has <b>nothing</b> to send.' };
    p.press('Run now');
    p.receive(refusal);
    assert.deepStrictEqual(p.now(), [AGAIN[0], AGAIN[1], refusal.message, 'Run now']);
    assert.strictEqual(p.doc.querySelector('[data-routines-problem]'), null);
    p.receive(refusal);
    assert.ok(p.doc.querySelector('[data-routines-problem]'), 'one the notice did not ask for is the row\'s');
    p.press('Run now');
    p.show(LAPSED, { running: { trigger: 'manual' } });
    assert.deepStrictEqual(p.now(), [...AGAIN.slice(0, 2), 'Run now (off)'], 'and it goes once a run starts');
  });

  test('a routine whose row shows no next run has the second sentence alone', async () => {
    const p = await lapsed({ row: { ...ROW, paused: true } });
    await REACH.connected[1](p);
    assert.strictEqual(p.now()[1], 'This notice goes when a run works.');
  });

  test('with two routines of its name it says nothing of when it next runs, and is off while either runs', async () => {
    const p = await lapsed();
    const show = (...running) => p.roster([LAPSED, INVOICES], { routines: running.map((r, i) => ({ ...ROW, nextRun: day(17 + i), running: r })) });
    show(null, null);
    await REACH.connected[1](p);
    const ALONE = [AGAIN[0], 'This notice goes when a run works.'];
    assert.deepStrictEqual(p.now(), [...ALONE, 'Run now']);
    for (const running of [[{ trigger: 'manual' }, null], [null, { trigger: 'manual' }]]) {
      show(...running);
      assert.deepStrictEqual(p.now(), [...ALONE, 'Run now (off)']);
    }
  });

  test('a connector\'s name that holds HTML is text in every step', async () => {
    const name = '<img src=x onerror="window.ran = true"><b>x</b>';
    for (const [, [, reach]] of Object.entries(REACH)) {
      const p = await lapsed({ first: { ...LAPSED, connector: name } });
      const press = p.press;
      await reach({ ...p, press: (label) => press(label.replace('Fernmail', name)) });
      assert.strictEqual(p.el().querySelector('img, b'), null);
      if (p.now()[0] !== NOT_OPENED[0]) assert.ok(p.now()[0].includes(name));
      assert.strictEqual(p.w.ran, undefined);
    }
  });

  // A browser takes the focus off a button that is switched off; some keep it.
  for (const drops of [true, false]) {
    test(`the focus goes with the steps when it was on the button pressed, and a button that is switched off ${drops ? 'drops' : 'keeps'} it`, async () => {
      const p = await lapsed({ keyboard: true, drops });
      const at = () => { const a = p.doc.activeElement; return p.el().contains(a) ? a.textContent : a.tagName; };
      const CLOSE = '\u00d7';
      p.press('Reconnect Fernmail');
      await p.answer({ ok: false });
      assert.strictEqual(at(), 'Try again');
      p.press('Try again');
      await p.answer(OPENED);
      assert.strictEqual(at(), BOTH[0]);
      p.press(BOTH[1]);
      await p.answer(OPENED);
      assert.strictEqual(at(), BOTH[0]);
      for (const result of ['not-yet', 'unknown', 'connected']) {
        p.press(BOTH[0]);
        assert.strictEqual(at(), CLOSE, 'Checking has no other to give it to');
        p.show(LATER);
        assert.strictEqual(at(), CLOSE);
        await p.answer({ result });
        assert.strictEqual(at(), result === 'connected' ? 'Run now' : BOTH[0], result);
      }
      p.press('Run now');
      p.show(LATER, { running: { trigger: 'manual' } });
      assert.strictEqual(at(), CLOSE);
      p.show({ ...LATER, runId: idOf(12) });
      assert.strictEqual(at(), CLOSE, 'and stays there, where its own words have one too');
    });

    test(`the focus is left where the person moved it while a step was coming, and a button that is switched off ${drops ? 'drops' : 'keeps'} it`, async () => {
      const box = (p) => p.doc.getElementById('msg-input');
      for (const [where, still] of [
        [box, box],
        [(p) => p.buttons().at(-1), (p) => p.buttons().at(-1)],
        [(p) => p.notices()[1].querySelector('button'), (p) => p.notices()[1].querySelector('button')],
      ]) {
        const p = await lapsed({ keyboard: true, drops });
        p.press('Reconnect Fernmail');
        where(p).focus();
        await p.answer(OPENED);
        assert.strictEqual(p.doc.activeElement, still(p));
        p.press(BOTH[0]);
        box(p).focus();
        await p.answer({ result: 'connected' });
        assert.strictEqual(p.doc.activeElement, box(p));
      }
    });
  }
});

describe('how the notice looks', () => {
  const CSS = rules('public/styles/components/failing-routines.css');
  const value = (selector, property) => {
    assert.ok(CSS.has(selector) && CSS.get(selector).has(property), `no ${property} on ${selector}`);
    return CSS.get(selector).get(property);
  };

  // --attention-glow is see-through, so the fill is that much of it over --elevated.
  function fillIn(theme) {
    assert.strictEqual(value('.failing-notice', 'background'),
      'linear-gradient(var(--attention-glow), var(--attention-glow)), var(--elevated)');
    const [r, g, b, a] = theme.get('--attention-glow').match(/[\d.]+/g).map(Number);
    return rgb('var(--elevated)', theme, 'fill').map((c, i) => [r, g, b][i] * a + c * (1 - a));
  }

  for (const [name, theme] of Object.entries(THEMES)) {
    test(`its text, icon and outline read, ${name}`, () => {
      const fill = fillIn(theme);
      const clears = (selector, property, bar, on = fill) => {
        const token = /var\(--[\w-]+\)/.exec(value(selector, property));
        assert.ok(token, `${selector} ${property} takes no token`);
        const r = ratio(rgb(token[0], theme, selector), on);
        assert.ok(r >= bar, `${selector} ${property} measures ${r.toFixed(2)}:1, needs ${bar}`);
      };
      clears('.failing-notice-title', 'color', 4.5);
      clears('.failing-notice-text', 'color', 4.5);
      clears('.failing-notice-reason', 'color', 4.5);
      clears('.failing-notice-view', 'color', 4.5);
      clears('.failing-notice-icon', 'color', 3);
      clears('.failing-notice-close', 'color', 3);
      clears('.failing-notice', 'border', 3, rgb('var(--elevated)', theme, 'around it'));
      assert.strictEqual(value('.failing-notice.done', 'background'), 'var(--card)');
      const card = rgb('var(--card)', theme, 'the fill once connected');
      for (const text of ['-title', '-text']) clears(`.failing-notice${text}`, 'color', 4.5, card);
      clears('.failing-notice.done .failing-notice-icon', 'color', 3, card);
      clears('.failing-notice-close', 'color', 3, card);
      clears('.failing-notice.done', 'border-color', 3, rgb('var(--elevated)', theme, 'around it'));
    });
  }

  test('the words of a filled button read on it, pointed at or not', () => {
    for (const selector of ['.failing-notice-act', '.failing-notice-act:hover:not(:disabled)']) {
      for (const [name, theme] of Object.entries(THEMES)) {
        assert.ok(ratio([255, 255, 255], rgb(value(selector, 'background'), theme, selector)) >= 4.5, `${selector}, ${name}`);
      }
    }
    assert.strictEqual(value('.failing-notice-act', 'color'), 'white');
  });

  test('it takes its own space, and only the reason is cut, at two lines', () => {
    for (const [selector, decls] of CSS) {
      for (const property of ['position', 'float', 'transform']) assert.ok(!decls.has(property), `${selector} sets ${property}`);
      assert.strictEqual(decls.has('-webkit-line-clamp'), selector === '.failing-notice-reason', selector);
    }
    assert.strictEqual(value('.failing-notice-reason', '-webkit-line-clamp'), '2');
    assert.strictEqual(value('.failing-notices', 'flex-shrink'), '0');
  });
});

describe('the routine\'s row on the Routines screen', () => {
  const NAME = 'Inbox Triage';
  const row = (status, over = {}) => ({ name: NAME, schedule: 'every day at 09:00', prompt: 'p', enabled: true,
    workspace: HERE, state: { status }, lastStart: day(16), lastSlot: day(16), missedSlot: null, ...over });
  async function lineOf(routine, list) {
    const p = await page();
    p.roster(list, { routines: [routine] });
    p.w.renderRoutines();
    return p.doc.querySelector('.run-status').textContent;
  }

  test('from the second failure on it adds the count and the day, dismissed or not', async () => {
    const failed = 'Failed: today, 9:00am, London time';
    assert.strictEqual(await lineOf(row('failed'), [entry()]), failed);
    assert.strictEqual(await lineOf(row('failed'), [entry(TEN)]), `${failed}. 10 in a row since 7 December`);
    assert.strictEqual(await lineOf(row('failed'), [entry({ ...TEN, dismissed: true })]), `${failed}. 10 in a row since 7 December`);
    assert.strictEqual(await lineOf(row('failed'), [entry({ ...TEN, routine: 'Invoice Check' })]), failed, 'another routine\'s count');
  });

  test('a row in any other state is unchanged by it', async () => {
    for (const other of [row('completed'), row('cancelled'), row('completed', { lastStart: day(16, 11) }),
      row('failed', { missedSlot: day(16, 11) }), row('running', { running: { trigger: 'manual' } })]) {
      assert.strictEqual(await lineOf(other, [entry(TEN)]), await lineOf(other, []));
    }
  });
});
