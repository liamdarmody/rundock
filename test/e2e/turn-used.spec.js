'use strict';
// The line under a finished reply that says what the turn used, in the real
// client against the real server, from each runtime's own result.
//
// WHAT IS ASSERTED, AND WHERE. A stub runtime finishes one turn with a time
// and token counts of its own: Claude Code through the stub claude binary's
// result, Codex through the stub codex app-server's token usage and turn
// completion. On the page: one line under the reply with the time in words,
// and its Details button, which opens and closes the token sentence from the
// keyboard alone (Enter, Escape, Space), focus staying on the button.
//
// Then the panel Details opens, measured to half a pixel: the message above it
// stays as it was, the panel is as wide as it needs up to the message's own
// limit, and the rest of the conversation is laid out as before. Those replies
// are given to the page as the server sends them, so no runtime starts. In a
// 1280px window and with the conversation itself 360px wide, and with the
// scrollbars showing, as they do in the desktop app.
//
// IN CONVERSATIONS OF THEIR OWN, deleted afterwards, never a seeded one: the
// specs share one server and one workspace. The Codex agent and both scenario
// files are removed once the test is over, whatever happened.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const WebSocket = require('ws');
const credentials = require('./credentials.js');

// Playwright hides Chromium's scrollbars, and then they take no space.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

const PORT = Number(process.env.E2E_PORT || 34517);
const STUB_VERSION = '2.1.318-stub';
const CODEX_STUB_VERSION = '0.0.0-stub';
const CODEX_AGENT = 'ash';

function overWs(fn) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${PORT}`, { headers: credentials.sessionHeaders() });
    const messages = [];
    const waitFor = (pred) => new Promise((ok, no) => {
      const timer = setTimeout(() => no(new Error('timed out waiting over the socket')), 10000);
      const check = () => { const m = messages.find(pred); if (m) { clearTimeout(timer); ok(m); return true; } return false; };
      if (!check()) ws.on('message', check);
    });
    ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
    ws.on('error', reject);
    ws.on('open', () => fn({ send: (o) => ws.send(JSON.stringify(o)), waitFor }).then((v) => { ws.close(); resolve(v); }, reject));
  });
}

let workspace = null;
let codexVersion = null;
const scenarioFile = () => path.join(workspace, 'stub-scenario.json');
const codexScenarioFile = () => path.join(workspace, 'stub-codex-scenario.json');
const codexAgentFile = () => path.join(workspace, '.claude', 'agents', `${CODEX_AGENT}.md`);

// The roster as the server reads it now: its cache expires on its own.
const rosterHas = (id) => overWs(async ({ send, waitFor }) => {
  send({ type: 'get_agents' });
  const roster = await waitFor((m) => m.type === 'agents');
  return roster.agents.some((a) => a.id === id && (id !== CODEX_AGENT || a.runtime === 'codex'));
});

test.beforeAll(async () => {
  const found = await overWs(async ({ send, waitFor }) => {
    send({ type: 'get_runtime_status' });
    const status = await waitFor((m) => m.type === 'runtime_status');
    if (!(status.claude && status.claude.version === STUB_VERSION)) return null;
    send({ type: 'get_workspaces' });
    const set = await waitFor((m) => m.type === 'workspaces' && m.current);
    return { workspace: set.current, codexVersion: status.codex ? status.codex.version : null };
  });
  if (found) ({ workspace, codexVersion } = found);
});

test.afterAll(async () => {
  if (!workspace) return;
  fs.rmSync(scenarioFile(), { force: true });
  fs.rmSync(codexScenarioFile(), { force: true });
  fs.rmSync(codexAgentFile(), { force: true });
  // Leave the server's roster as the next spec expects it.
  await expect.poll(() => rosterHas(CODEX_AGENT), { timeout: 15000, message: 'the Codex agent has left the roster' }).toBe(false);
});

// Every message the page receives, from before it loads.
function watch(page) {
  const received = [];
  page.on('websocket', (socket) => socket.on('framereceived', (f) => { try { received.push(JSON.parse(f.payload)); } catch (e) { /* not JSON */ } }));
  return received;
}

async function cleanUp(page, ids) {
  for (const id of ids) {
    if (id) await page.evaluate((c) => deleteConversation(c, { stopPropagation() {} }), id).catch(() => {});
  }
}

// A new conversation with the agent, opened once the page has settled, and
// the message sent from the composer.
async function start(page, agentId, title, prompt) {
  await page.goto('/');
  await expect(page.locator('.convo-item').first(), 'the page has drawn its conversations').toBeVisible();
  await expect.poll(() => page.evaluate(() => !document.getElementById('history-loading')), { message: 'the history the page opened has arrived' }).toBe(true);
  await expect.poll(() => page.evaluate((a) => agents.some((x) => x.id === a), agentId), { message: `the page knows ${agentId}` }).toBe(true);
  const id = await page.evaluate(({ a, t }) => createConversation(a, t).id, { a: agentId, t: title });
  expect(await page.evaluate(() => activeConversation && activeConversation.agentId), 'the new conversation is with the agent asked for').toBe(agentId);
  await page.locator('#msg-input').fill(prompt);
  await page.locator('#send-btn').click();
  return id;
}

// The line under the reply, then its Details button from the keyboard alone.
async function checkLine(page, { worked, tokens }) {
  const used = page.locator('#messages .turn-used');
  await expect(used, 'one line under the reply says what the turn used').toHaveCount(1);
  await expect(used.locator('.turn-used-line'), 'the line gives the time worked in words').toHaveText(worked);

  const details = used.locator('button.turn-details');
  const panel = used.locator('.turn-tokens');
  const sentence = panel.locator('.turn-tokens-line');
  await expect(details, 'the line has one Details button').toHaveCount(1);
  await expect(details, 'the button reads Details').toHaveText('Details');
  await expect(details, 'Details starts shut').toHaveAttribute('aria-expanded', 'false');
  expect(await details.getAttribute('aria-controls'), 'Details controls the token sentence').toBe(await panel.getAttribute('id'));
  await expect(panel, 'the token sentence starts hidden').toBeHidden();

  const isFocused = () => details.evaluate((el) => document.activeElement === el);
  const open = async (how) => {
    await expect(details, `${how} opens Details`).toHaveAttribute('aria-expanded', 'true');
    await expect(panel, `${how} shows the token sentence`).toBeVisible();
    await expect(sentence, `${how} shows the counts as the runtime reported them`).toHaveText(tokens);
    expect(await isFocused(), `focus stays on Details after ${how}`).toBe(true);
  };

  await details.focus();
  expect(await isFocused(), 'Details takes focus').toBe(true);
  await page.keyboard.press('Enter');
  await open('Enter');
  await page.keyboard.press('Escape');
  await expect(details, 'Escape closes Details').toHaveAttribute('aria-expanded', 'false');
  await expect(panel, 'Escape hides the token sentence').toBeHidden();
  expect(await isFocused(), 'focus stays on Details after Escape').toBe(true);
  await page.keyboard.press('Space');
  await open('Space');
  await expect(used, 'opening Details adds no second line').toHaveCount(1);
}

test('a Claude Code reply: one line with the time worked, and Details opens its token counts from the keyboard', async ({ page }) => {
  expect(workspace, 'the server must resolve the stub runtime, or nothing may be sent').toBeTruthy();
  const received = watch(page);
  const ids = [];
  try {
    fs.writeFileSync(scenarioFile(), JSON.stringify({ rules: [{
      match: { agent: 'wren', promptIncludes: 'TURN-USED-CLAUDE' },
      turn: [{ text: 'A reply from Wren.' }],
      resultExtra: { duration_ms: 245137, usage: { input_tokens: 18243, cache_read_input_tokens: 2071, output_tokens: 3917 } },
    }] }));
    const id = await start(page, 'wren', 'Turn used Claude e2e', 'TURN-USED-CLAUDE say something short');
    ids.push(id);

    const finished = (m) => m.type === 'result' && m._conversationId === id;
    await expect.poll(() => received.some(finished), { message: 'the turn\'s result reached the page' }).toBe(true);
    const result = received.find(finished);
    expect(result.duration_ms, 'the result carries the runtime\'s own time').toBe(245137);
    expect(result._runtime === undefined || result._runtime === 'claude', 'the result is Claude Code\'s').toBe(true);
    await expect(page.locator('#messages'), 'the reply is drawn').toContainText('A reply from Wren.');

    await checkLine(page, {
      worked: 'Worked 4 min 05 s',
      tokens: 'Tokens as Claude Code reported them: 18,243 input, 3,917 output, 2,071 read from cache.',
    });
  } finally {
    fs.rmSync(scenarioFile(), { force: true });
    await cleanUp(page, ids);
  }
});

test('a Codex reply: one line with the time worked, and Details opens its token counts from the keyboard', async ({ page }) => {
  expect(workspace, 'the server must resolve the stub runtime, or nothing may be sent').toBeTruthy();
  expect(codexVersion, 'the server must resolve the stub Codex, or nothing may be sent').toBe(CODEX_STUB_VERSION);
  const received = watch(page);
  const ids = [];
  try {
    fs.writeFileSync(codexAgentFile(), [
      '---', `name: ${CODEX_AGENT}`, 'displayName: Ash', 'role: Researcher', 'description: Researches suppliers',
      'type: specialist', 'order: 5', 'reportsTo: chief-of-staff', 'runtime: codex', '---',
      'You are Ash, the researcher.', '',
    ].join('\n'));
    fs.writeFileSync(codexScenarioFile(), JSON.stringify({ appServer: { rules: [{
      match: { promptIncludes: 'TURN-USED-CODEX' },
      text: 'A reply from Ash.',
      usage: { inputTokens: 52619, outputTokens: 6047 },
    }] } }));
    await expect.poll(() => rosterHas(CODEX_AGENT), { timeout: 15000, message: 'the server reads the Codex agent' }).toBe(true);

    const id = await start(page, CODEX_AGENT, 'Turn used Codex e2e', 'TURN-USED-CODEX say something short');
    ids.push(id);

    const finished = (m) => m.type === 'result' && m._conversationId === id;
    await expect.poll(() => received.some(finished), { timeout: 20000, message: 'the turn\'s result reached the page' }).toBe(true);
    const result = received.find(finished);
    expect(result._runtime, 'the result is Codex\'s').toBe('codex');
    expect(result.usage, 'the result carries the counts Codex reported').toEqual({ inputTokens: 52619, cachedInputTokens: 0, outputTokens: 6047, reasoningOutputTokens: 0 });
    await expect(page.locator('#messages'), 'the reply is drawn').toContainText('A reply from Ash.');

    await checkLine(page, {
      worked: 'Worked under 1 s',
      tokens: 'Tokens as Codex reported them: 52,619 input, 0 cached input, 6,047 output, 0 reasoning output.',
    });
  } finally {
    fs.rmSync(codexScenarioFile(), { force: true });
    fs.rmSync(codexAgentFile(), { force: true });
    await cleanUp(page, ids);
  }
});

// ===== THE PANEL =====
const HALF = 0.5;
const NARROW = 'a 360px conversation';
const SIZES = { 'a 1280px window': { width: 1280, height: 800 }, [NARROW]: { width: 360, height: 780 } };
const REPLIES = {
  'a one-word reply': 'Done.',
  'a one-sentence reply': 'The labels are in the notes folder.',
  'a reply of several paragraphs': [
    'The labels are in the notes folder, sorted by date, with the oldest one first and every duplicate taken out before the list was written, so nothing is counted twice.',
    'Two of them had no date, so they are at the end.',
    'The next step is to check the totals.',
  ].join('\n\n'),
};
const step = (tool) => ({ tool, time: 1700000001000, arg: '' });
const STEPS = { _toolCalls: [step('Read'), step('Grep')], _turnStartTime: 1700000000000 };
const ONE_STEP = { ...STEPS, _toolCalls: [step('Read')] };
// Counts long enough for a sentence wider than the limit on one line.
const MOST = Number.MAX_SAFE_INTEGER;
const LONG_USAGE = { usage: { input_tokens: MOST, output_tokens: MOST, cache_read_input_tokens: MOST, cache_creation_input_tokens: MOST } };
const SHORT_USAGE = { usage: { input_tokens: 12, output_tokens: 3 } };

// The space the page's scrollbar takes, on a box of its own that always has
// one, so it says nothing about the conversation's rules.
const scrollbarWidth = (page) => page.evaluate(() => {
  const probe = document.createElement('div');
  probe.style.cssText = 'position: fixed; width: 100px; height: 100px; overflow-y: scroll;';
  document.body.append(probe);
  const width = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return width;
});

// The page at a size, with nothing in it moving and its scrollbars showing.
async function openAt(page, size) {
  await page.setViewportSize(SIZES[size]);
  await page.goto('/');
  await expect(page.locator('.convo-item').first(), 'the page has drawn its conversations').toBeAttached();
  await expect.poll(() => page.evaluate(() => !document.getElementById('history-loading')), { message: 'the history the page opened has arrived' }).toBe(true);
  await expect.poll(() => page.evaluate(() => agents.some((a) => a.id === 'wren')), { message: 'the page knows its agents' }).toBe(true);
  const hidden = size === NARROW ? '.nav-rail, .sidebar { display: none !important; }' : '';
  await page.addStyleTag({ content: `*, *::before, *::after { animation: none !important; transition: none !important; } ${hidden}` });
  expect(await scrollbarWidth(page), 'the scrollbar takes 6px: at 0 the browser is hiding it, and these measurements mean nothing').toBe(6);
}

// One finished reply in a conversation of its own, from its result message.
async function drawReply(page, text, fields) {
  const id = await page.evaluate(({ words, extra }) => {
    const c = createConversation('wren', 'Reply details panel e2e');
    handle({ type: 'result', subtype: 'success', is_error: false, result: words, duration_ms: 245137, _conversationId: c.id, _agent: 'wren', ...extra });
    return c.id;
  }, { words: text, extra: fields });
  await expect(page.locator('#messages .turn-used'), 'the reply is drawn with its line').toHaveCount(1);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  return id;
}

// What the one reply measures. The limit is 85% of the conversation's width
// inside its padding, worked out here and not read from the panel.
const measureReply = (page) => page.evaluate(() => {
  const box = (n) => { const r = n.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
  const lines = (n) => {
    const range = document.createRange();
    range.selectNodeContents(n);
    return [...range.getClientRects()].filter((r) => r.width > 0).map((r) => ({ left: r.left, right: r.right, top: r.top }));
  };
  const messages = document.getElementById('messages');
  const style = getComputedStyle(messages);
  const inside = messages.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const reply = messages.querySelector('.msg-agent:has(.turn-used)');
  const find = (selector) => reply.querySelector(selector);
  const panel = find('.turn-tokens');
  const rows = [...panel.querySelectorAll('.activity-row')];
  const sentence = panel.querySelector('.turn-tokens-line');
  return {
    still: { message: box(find('.msg-bubble')), time: box(find('.msg-time')), line: box(find('.turn-used-line')), details: box(find('.turn-details')) },
    row: box(find('.turn-used-row')), panel: box(panel),
    steps: rows.map((r) => ({ row: box(r), left: box(r.querySelector('.activity-time')).left, right: box(r.querySelector('.activity-tool')).right, name: lines(r.querySelector('.activity-tool')) })),
    sentence: sentence && box(sentence), sentenceLines: sentence ? new Set(lines(sentence).map((r) => Math.round(r.top))).size : 0,
    inside, limit: inside * 0.85,
    // The whole box, the scrollbar's space included.
    conversation: box(messages).width, sideways: messages.scrollWidth - messages.clientWidth,
    // How much taller than its window it is, and how far down it is scrolled.
    over: messages.scrollHeight - messages.clientHeight, scrollTop: messages.scrollTop,
  };
});

const near = (got, want, what) => expect(Math.abs(got - want), `${what}: ${got} and ${want}`).toBeLessThanOrEqual(HALF);

function unmoved(now, before, when) {
  for (const [part, was] of Object.entries(before)) {
    for (const side of Object.keys(was)) near(now[part][side], was[side], `${when}, the ${part}'s ${side} is as it was`);
  }
}

for (const size of Object.keys(SIZES)) {
  for (const [which, text] of Object.entries(REPLIES)) {
    test(`${size}: ${which} doesn't move while its Details is open, nor once it is shut, and the panel is under the line`, async ({ page }) => {
      await openAt(page, size);
      const id = await drawReply(page, text, { ...STEPS, ...LONG_USAGE });
      try {
        const details = page.locator('#messages .turn-details');
        const panel = page.locator('#messages .turn-tokens');
        await expect(panel, 'the panel starts hidden').toBeHidden();
        const before = await measureReply(page);
        if (size === NARROW) expect(before.conversation, 'the conversation is 360px wide').toBe(360);

        await details.click();
        await expect(panel, 'Details opens the panel').toBeVisible();
        const open = await measureReply(page);
        expect(open.over, 'it all fits, so nothing scrolled').toBeLessThanOrEqual(0);
        unmoved(open.still, before.still, 'open');
        near(open.panel.left, open.still.message.left, 'the panel starts at the bubble\'s left edge');
        near(open.panel.top - open.row.bottom, 8, 'the panel is 8px below the line\'s row');
        expect(open.sideways, 'the conversation does not scroll sideways').toBeLessThanOrEqual(0);

        await details.click();
        await expect(panel, 'Details shuts the panel').toBeHidden();
        unmoved((await measureReply(page)).still, before.still, 'shut');
      } finally { await cleanUp(page, [id]); }
    });
  }

  test(`${size}: a reply of several paragraphs doesn't move when opening its Details makes the conversation scroll`, async ({ page }) => {
    await openAt(page, size);
    const id = await drawReply(page, REPLIES['a reply of several paragraphs'], { ...STEPS, ...LONG_USAGE });
    try {
      const details = page.locator('#messages .turn-details');
      const panel = page.locator('#messages .turn-tokens');
      // A window 20px taller than the conversation needs with the panel shut,
      // which is less than the panel's own padding, gap and text take.
      const spare = 20;
      const room = () => page.evaluate(() => {
        const messages = document.getElementById('messages');
        const bottom = Math.max(...[...messages.children].map((n) => n.getBoundingClientRect().bottom));
        return messages.getBoundingClientRect().bottom - bottom - parseFloat(getComputedStyle(messages).paddingBottom);
      });
      const height = SIZES[size].height - Math.round(await room() - spare);
      await page.setViewportSize({ width: SIZES[size].width, height });
      await expect.poll(async () => Math.abs(await room() - spare), { message: 'the window is just taller than the conversation' }).toBeLessThanOrEqual(1);

      const before = await measureReply(page);
      expect(before.over, 'shut, the conversation fits').toBeLessThanOrEqual(0);
      expect(before.scrollTop, 'and is not scrolled').toBe(0);
      if (size === NARROW) expect(before.conversation, 'the conversation is 360px wide').toBe(360);

      await details.click();
      await expect(panel, 'Details opens the panel').toBeVisible();
      const open = await measureReply(page);
      expect(open.over, 'open, it is taller than its window').toBeGreaterThan(0);
      expect(open.scrollTop, 'and still not scrolled').toBe(0);
      unmoved(open.still, before.still, 'open');
      expect(open.sideways, 'the conversation does not scroll sideways').toBeLessThanOrEqual(0);

      await details.click();
      await expect(panel, 'Details shuts the panel').toBeHidden();
      const shut = await measureReply(page);
      expect(shut.over, 'shut again, the conversation fits').toBeLessThanOrEqual(0);
      expect(shut.scrollTop, 'and is not scrolled').toBe(0);
      unmoved(shut.still, before.still, 'shut');
    } finally { await cleanUp(page, [id]); }
  });

  test(`${size}: a panel with one short step is as wide as that step`, async ({ page }) => {
    await openAt(page, size);
    const id = await drawReply(page, REPLIES['a one-word reply'], ONE_STEP);
    try {
      await page.locator('#messages .turn-details').click();
      const m = await measureReply(page);
      expect(m.steps, 'one step').toHaveLength(1);
      expect(m.sentence, 'and no token sentence').toBe(null);
      // 16px of padding and 1px of outline on each side.
      near(m.panel.width, m.steps[0].right - m.steps[0].left + 34, 'the panel is the step, its padding and its outline');
      expect(m.sideways, 'the conversation does not scroll sideways').toBeLessThanOrEqual(0);
    } finally { await cleanUp(page, [id]); }
  });

  test(`${size}: a panel whose token sentence is too long for one line is as wide as a message may be, and the sentence wraps`, async ({ page }) => {
    await openAt(page, size);
    const id = await drawReply(page, REPLIES['a one-word reply'], { ...ONE_STEP, ...LONG_USAGE });
    try {
      await page.locator('#messages .turn-details').click();
      const m = await measureReply(page);
      near(m.panel.width, m.limit, 'the panel is as wide as the limit');
      expect(m.sentenceLines, 'the sentence wraps').toBeGreaterThan(1);
      expect(m.sentence.right, 'inside the panel').toBeLessThanOrEqual(m.panel.right + HALF);
      expect(m.sideways, 'the conversation does not scroll sideways').toBeLessThanOrEqual(0);
    } finally { await cleanUp(page, [id]); }
  });

  test(`${size}: a step whose name has nowhere to break wraps inside the panel`, async ({ page }) => {
    await openAt(page, size);
    const id = await drawReply(page, REPLIES['a one-word reply'], { ...STEPS, _toolCalls: [step(`mcp__${'q'.repeat(200)}__read`)] });
    try {
      await page.locator('#messages .turn-details').click();
      const m = await measureReply(page);
      near(m.panel.width, m.limit, 'the panel is as wide as the limit');
      expect(m.steps[0].name.length, 'the name wraps').toBeGreaterThan(1);
      for (const line of m.steps[0].name) expect(line.right, 'each line of it is inside the panel').toBeLessThanOrEqual(m.panel.right + HALF);
      expect(m.sideways, 'the conversation does not scroll sideways').toBeLessThanOrEqual(0);
    } finally { await cleanUp(page, [id]); }
  });
}

// How the panel is drawn, beside what the tokens say in the theme showing.
const drawnAs = (page) => page.evaluate(() => {
  const probe = document.createElement('div');
  probe.style.cssText = 'color: var(--border); border-radius: var(--radius-sm) var(--radius-xl) var(--radius-xl) var(--radius-xl);';
  document.getElementById('messages').append(probe);
  const corners = (s) => [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius];
  const edge = (s, side) => [s[`border${side}Width`], s[`border${side}Style`], s[`border${side}Color`]].join(' ');
  const given = getComputedStyle(probe);
  const want = { line: `1px solid ${given.color}`, corners: corners(given) };
  probe.remove();
  const node = document.querySelector('#messages .turn-tokens');
  const s = getComputedStyle(node);
  const inner = node.querySelector('.turn-tokens-line');
  return {
    want, light: document.body.classList.contains('light'),
    fill: [s.backgroundColor, s.backgroundImage], edges: ['Top', 'Right', 'Bottom', 'Left'].map((side) => edge(s, side)),
    corners: corners(s), padding: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft],
    divider: inner && edge(getComputedStyle(inner), 'Top'), dividerWidth: inner && parseFloat(getComputedStyle(inner).borderTopWidth),
    abovePadding: inner && parseFloat(getComputedStyle(inner).paddingTop),
  };
});

for (const theme of ['dark', 'light']) {
  test(`${theme}: the panel is an outline with no fill, and one line separates the steps from the token sentence`, async ({ page }) => {
    await openAt(page, 'a 1280px window');
    await page.evaluate((light) => document.body.classList.toggle('light', light), theme === 'light');
    const ids = [];
    const drawn = async (fields) => {
      ids.push(await drawReply(page, REPLIES['a one-word reply'], fields));
      await page.locator('#messages .turn-details').click();
      return { look: await drawnAs(page), m: await measureReply(page) };
    };
    // The box itself, and its content's edges: 1px of outline and its padding.
    const outlined = ({ look, m }, first, last) => {
      expect(look.light, 'the theme is the one named').toBe(theme === 'light');
      expect(look.fill, 'no fill').toEqual(['rgba(0, 0, 0, 0)', 'none']);
      expect(look.edges, 'a 1px outline in the border color').toEqual(Array(4).fill(look.want.line));
      expect(look.corners, 'the corners').toEqual(look.want.corners);
      expect(look.padding, 'the padding').toEqual(['8px', '16px', '10px', '16px']);
      near(first.top - m.panel.top, 9, 'the first thing in it starts at the padding');
      near(first.left - m.panel.left, 17, 'and at its left');
      near(m.panel.bottom - last.bottom, 11, 'the last ends at the padding');
    };
    try {
      const both = await drawn({ ...STEPS, ...SHORT_USAGE });
      const lastStep = both.m.steps[1].row;
      outlined(both, both.m.steps[0].row, both.m.sentence);
      expect(both.look.divider, 'one line between the two, in the border color').toBe(both.look.want.line);
      near(both.m.sentence.top - lastStep.bottom, 8, 'the line is 8px below the last step');
      near(both.look.abovePadding, 8, 'and the sentence 8px below the line');

      const steps = await drawn(STEPS);
      outlined(steps, steps.m.steps[0].row, steps.m.steps[1].row);

      const tokens = await drawn(SHORT_USAGE);
      outlined(tokens, tokens.m.sentence, tokens.m.sentence);
      expect([tokens.look.dividerWidth, tokens.look.abovePadding], 'no line above a sentence on its own').toEqual([0, 0]);
    } finally { await cleanUp(page, ids); }
  });
}

// ===== THE REST OF THE CONVERSATION =====
// The panel is measured against the conversation, and the scrollbar's space is
// kept in it, which takes rules on the conversation itself. Undone together in
// the page, nothing else may change while the conversation fits; while it
// scrolls, it is 6px wider inside than it was, and nothing more.
const UNDONE = { containerType: 'normal', scrollbarGutter: 'auto', paddingRight: '24px' };
const setOnConversation = (page, values) => page.evaluate((want) => {
  const messages = document.getElementById('messages');
  const read = () => Object.fromEntries(Object.keys(want).map((p) => [p, getComputedStyle(messages)[p]]));
  const had = read();
  Object.assign(messages.style, want);
  return { had, has: read() };
}, values);
const undoRules = async (page) => {
  const { had, has } = await setOnConversation(page, UNDONE);
  expect(had, 'the rules were there').toEqual({ containerType: 'inline-size', scrollbarGutter: 'stable', paddingRight: '18px' });
  expect(has, 'and are undone').toEqual(UNDONE);
};

for (const size of Object.keys(SIZES)) {
  test(`${size}: a reply with no Details, an approval card and the message field are where they were without the conversation's new rules`, async ({ page }) => {
    await openAt(page, size);
    // Tall enough for the reply and the card together at either width.
    await page.setViewportSize({ width: SIZES[size].width, height: 1200 });
    const id = await drawReply(page, REPLIES['a reply of several paragraphs'], {});
    try {
      await expect(page.locator('#messages .turn-details'), 'the reply has no Details').toHaveCount(0);
      await page.evaluate((c) => handle({
        type: 'control_request', request_id: 'panel-e2e', _conversationId: c, _agent: 'wren',
        request: { tool_name: 'Bash', input: { command: 'sh scripts/build.sh --with-a-long-flag --with-another', description: 'Build the site' } },
      }), id);
      await expect(page.locator('#perm-panel-e2e .permission-card'), 'the approval card is drawn').toBeVisible();
      const places = () => page.evaluate(() => Object.fromEntries([
        '#messages', '#messages .msg-agent:has(.turn-used)', '#messages .msg-agent:has(.turn-used) .msg-bubble', '#messages .turn-used',
        '#perm-panel-e2e', '#perm-panel-e2e .permission-card', '.composer-field', '#msg-input',
      ].map((selector) => {
        const r = document.querySelector(selector).getBoundingClientRect();
        return [selector, [r.left, r.top, r.width, r.height]];
      })));
      const over = () => page.evaluate(() => { const m = document.getElementById('messages'); return m.scrollHeight - m.clientHeight; });

      expect(await over(), 'the conversation fits').toBeLessThanOrEqual(0);
      const now = await places();
      await undoRules(page);
      expect(await over(), 'and still fits').toBeLessThanOrEqual(0);
      expect(await places(), 'and nothing is anywhere else').toEqual(now);
      // A rule that did move them would be seen.
      await setOnConversation(page, { paddingLeft: '25px' });
      expect(await places(), 'one pixel of padding is noticed').not.toEqual(now);
    } finally { await cleanUp(page, [id]); }
  });

  test(`${size}: a conversation that scrolls is as wide inside as one that fits, 6px more than without the new rules, and the message field stays put`, async ({ page }) => {
    await openAt(page, size);
    const id = await drawReply(page, REPLIES['a reply of several paragraphs'], STEPS);
    try {
      const field = () => page.evaluate(() => ['.composer-field', '#msg-input'].map((selector) => {
        const r = document.querySelector(selector).getBoundingClientRect();
        return [selector, [r.left, r.top, r.width, r.height]];
      }));
      const fits = await measureReply(page);
      const fieldWas = await field();
      expect(fits.over, 'with one reply the conversation fits').toBeLessThanOrEqual(0);

      // The same reply again and again, until it is taller than its window.
      await page.evaluate(() => {
        const messages = document.getElementById('messages');
        const reply = messages.querySelector('.msg-agent:has(.turn-used)');
        for (let i = 0; i < 50 && messages.scrollHeight <= messages.clientHeight; i += 1) messages.append(reply.cloneNode(true));
      });
      const scrolls = await measureReply(page);
      expect(scrolls.over, 'with more of them it scrolls').toBeGreaterThan(0);
      near(scrolls.inside, fits.inside, 'it is as wide inside its padding as when it fits');
      expect(await field(), 'and the message field has not moved').toEqual(fieldWas);

      await undoRules(page);
      const without = await measureReply(page);
      expect(without.over, 'it scrolls without the rules too').toBeGreaterThan(0);
      near(scrolls.inside - without.inside, 6, 'the rules make it 6px wider inside');
      expect(await field(), 'and the message field is where it was without them').toEqual(fieldWas);
    } finally { await cleanUp(page, [id]); }
  });
}
