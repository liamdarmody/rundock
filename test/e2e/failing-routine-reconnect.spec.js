'use strict';
// Reconnecting a connector from the notice of a failing routine, in the real
// client against the real server and the stub runtime, with nothing answered
// for the page. The stub's sign-in opens no browser.
//
// THE SCHEDULER STARTS THE RUNS THAT FAIL, since a run somebody pressed gives
// no notice. A daily routine with no history is due once its time has passed
// today, and midnight always has, so the server's own tick starts these. It
// comes once a minute, which is what the setup waits for.
//
// ONE RECORD IS WRITTEN BY HAND, as an agent could write one: it names a
// connector the stub doesn't list, which no run's own record can.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { readAppendedLog } = require('../helpers/appended-log.js');
const WebSocket = require('ws');
const credentials = require('./credentials.js');

const { PORT } = credentials;
const STUB_VERSION = '2.1.318-stub';
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DUE = 'every day at 00:00';
const DAYS_AWAY = `every ${WEEKDAYS[(new Date().getDay() + 3) % 7]} at 07:00`;
const FERNMAIL = 'claude.ai Fernmail';
const LARKBOOK = 'claude.ai Larkbook';
const routine = (name, schedule, prompt) => ({ name, schedule, prompt: `notice e2e: ${prompt}`, runOn: 'local' });
const TRIAGE = routine('Notice triage', DUE, 'read the inbox');
const FORGED = routine('Notice forged', DAYS_AWAY, 'never sent');
const ABOVE = routine('Notice twin', DAYS_AWAY, 'the one above');
const TWIN = routine('Notice twin', DUE, 'the one that failed');

// `fn` is given what sends, and what waits for a message like one.
function overWs(fn) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${PORT}`, { headers: credentials.sessionHeaders() });
    const messages = [];
    const waitFor = (pred, ms = 10000) => new Promise((ok, no) => {
      const timer = setTimeout(() => no(new Error('timed out waiting over the socket')), ms);
      const check = () => { const m = messages.find(pred); if (m) { clearTimeout(timer); ok(m); return true; } return false; };
      if (!check()) ws.on('message', check);
    });
    ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
    ws.on('error', reject);
    ws.on('open', () => fn({ send: (o) => ws.send(JSON.stringify(o)), waitFor }).then((v) => { ws.close(); resolve(v); }, reject));
  });
}

// The setup's runs happen once a day, so after a failure the rest are skipped.
test.describe.configure({ mode: 'serial' });

let workspace;
let agentBefore;
let recordsBefore;
let loginsBefore;
const at = (...parts) => path.join(workspace, ...parts);
const agentFile = () => at('.claude', 'agents', 'wren.md');
const records = () => (fs.existsSync(at('.rundock', 'runs')) ? fs.readdirSync(at('.rundock', 'runs')) : []);
// Every process started, and the sign-ins among them.
const started = () => readAppendedLog(at('stub-invocations.jsonl')).map((i) => i.argv);
const logins = () => started().filter((argv) => argv[0] === 'mcp');
// What each run was sent, and the agent it was sent to.
const runs = () => readAppendedLog(at('stub-prompts.jsonl')).filter((p) => p.prompt.includes('notice e2e')).map((p) => [p.agent, p.prompt]);

function scenario(says) {
  const signedOut = (name) => ({ name, status: 'needs-auth', reconnected: 'connected' });
  fs.writeFileSync(at('stub-scenario.json'), JSON.stringify({
    control: { mcp_status: [{ servers: [signedOut(FERNMAIL), signedOut(LARKBOOK)] }] },
    rules: [TRIAGE, TWIN, ABOVE].map(({ prompt }) => ({ match: { agent: 'wren', promptIncludes: prompt }, turn: [{ text: says(prompt) }] })),
  }));
}

test.beforeAll(async () => {
  test.setTimeout(120_000); // the scheduler's next tick, up to a minute away
  await overWs(async ({ send, waitFor }) => {
    send({ type: 'get_runtime_status' });
    const status = await waitFor((m) => m.type === 'runtime_status');
    expect(status.claude && status.claude.version, 'the server must resolve the stub runtime, or nothing may be run').toBe(STUB_VERSION);
    send({ type: 'get_workspaces' });
    workspace = (await waitFor((m) => m.type === 'workspaces' && m.current)).current;
    agentBefore = fs.readFileSync(agentFile(), 'utf-8');
    recordsBefore = records();
    loginsBefore = logins().length;
    const id = '7d1e0c52-0000-4000-8000-00000000e2e0';
    fs.mkdirSync(at('.rundock', 'runs'), { recursive: true });
    fs.writeFileSync(at('.rundock', 'runs', `${id}.json`), JSON.stringify({ id, agent: 'wren', routine: FORGED.name,
      trigger: 'scheduled', status: 'failed', startedAt: new Date().toISOString(), connector: 'claude.ai Madeup' }));
    scenario((prompt) => `<!-- RUNDOCK:CONNECTOR_ISSUE name=${prompt === TRIAGE.prompt ? 'Fernmail' : 'Larkbook'} -->\nRUN STATUS: failed: it was shut`);
    for (const r of [TRIAGE, FORGED, ABOVE, TWIN]) send({ type: 'save_routine', agentId: 'wren', routine: r });
    const has = (m, name) => m.type === 'agents' && m.failing.some((f) => f.routine === name);
    await waitFor((m) => has(m, TRIAGE.name) && has(m, TWIN.name) && has(m, FORGED.name), 90_000);
  });
  expect(runs().map(([, prompt]) => prompt).sort(), 'the scheduler ran the two that were due, and no other').toEqual([TRIAGE.prompt, TWIN.prompt].sort());
  scenario(() => 'All done.');
});

// Leave the shared workspace as the next spec expects it.
test.afterAll(async () => {
  if (!agentBefore) return;
  await overWs(async ({ send, waitFor }) => {
    fs.writeFileSync(agentFile(), agentBefore);
    await expect.poll(() => fs.readdirSync(at('.rundock', 'runs')).filter((f) => f.endsWith('.json'))
      .every((f) => !fs.readFileSync(at('.rundock', 'runs', f), 'utf-8').includes('"running"')), 'every run has ended').toBe(true);
    for (const f of records()) if (!recordsBefore.includes(f)) fs.rmSync(at('.rundock', 'runs', f), { recursive: true, force: true });
    fs.rmSync(at('stub-scenario.json'), { force: true });
    await new Promise((r) => setTimeout(r, 2100)); // the roster is kept for two seconds
    send({ type: 'get_agents' });
    await waitFor((m) => m.type === 'agents' && !m.agents.some((a) => (a.routines || []).some((r) => r.name.startsWith('Notice '))));
  });
});

// A routine's notice, and what is done in it. Its close button names the
// routine in every step.
function noticeOf(page, { name }) {
  const el = page.locator('.failing-notice').filter({ has: page.getByLabel(`Dismiss the notice about ${name}`, { exact: true }) });
  return { el, title: el.locator('.failing-notice-title'), press: (label) => el.locator('button', { hasText: label }).click() };
}

test('Reconnect signs in to the connector the run couldn\'t use, and Run now starts the routine as its row does', async ({ page }) => {
  await page.goto('/');
  const notice = noticeOf(page, TRIAGE);
  await expect(notice.title).toHaveText('Notice triage can\'t use Fernmail');
  await page.waitForTimeout(500); // long enough for one the marker started to show
  expect(logins().slice(loginsBefore)).toEqual([]);

  const before = started().length;
  await notice.press('Reconnect Fernmail');
  await expect(notice.title).toHaveText('Waiting for Fernmail');
  expect(started().slice(before), 'at once, for the run that was told').toEqual([['mcp', 'login', FERNMAIL]]);
  await notice.press('I\'ve reconnected');
  await expect(notice.title).toHaveText('Fernmail is connected again');

  const ran = runs().length;
  await notice.press('Run now');
  await expect(notice.el).toHaveCount(0);
  expect(runs().slice(ran)).toEqual([['wren', TRIAGE.prompt]]);

  await page.click('.nav-item[data-nav="routines"]');
  await page.locator('.routine-row', { hasText: TRIAGE.name }).locator('[data-routines-action="run"]').click();
  await expect.poll(() => runs().slice(ran)).toEqual(Array(2).fill(['wren', TRIAGE.prompt]));
});

test('a record that names a connector Claude Code doesn\'t list starts no sign-in, and the notice says it could not be opened', async ({ page }) => {
  await page.goto('/');
  const notice = noticeOf(page, FORGED);
  await expect(notice.title).toHaveText('Notice forged can\'t use Madeup');
  const before = started().length;
  await notice.press('Reconnect Madeup');
  await expect(notice.title).toHaveText('Rundock could not open the sign-in');
  await page.waitForTimeout(500); // long enough for one it started to show
  const [asked, ...more] = started().slice(before);
  expect(asked, 'Claude Code was asked for its list').toContain('--print');
  expect(more).toEqual([]);
});

test('with two routines of one name, Run now in the notice starts neither and says why, and the row\'s button starts its own', async ({ page }) => {
  await page.goto('/');
  const notice = noticeOf(page, TWIN);
  await notice.press('Reconnect Larkbook');
  await expect(notice.title).toHaveText('Waiting for Larkbook');
  await notice.press('I\'ve reconnected');
  await expect(notice.title).toHaveText('Larkbook is connected again');
  const ran = runs().length;
  await notice.press('Run now');
  await expect(notice.el.locator('.failing-notice-detail')).toHaveText(['This notice goes when a run works.',
    'Wren has more than one routine called Notice twin. Press Run now on the row of the one you want.']);
  await page.waitForTimeout(500); // long enough for a run it started to show
  expect(runs().slice(ran)).toEqual([]);

  await page.click('.nav-item[data-nav="routines"]');
  await page.locator('.routine-row', { hasText: TWIN.name }).filter({ hasText: 'every day' }).locator('[data-routines-action="run"]').click();
  await expect(notice.el).toHaveCount(0);
  expect(runs().slice(ran)).toEqual([['wren', TWIN.prompt]]);
});
