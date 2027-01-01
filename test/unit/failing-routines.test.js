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
    });
  }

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
