'use strict';
// An approval card has two columns: its icons, and its words.
//
// WHAT IS ASSERTED, AND WHERE. In the real page, measured to half a pixel: the
// avatar (or the plain helper icon) is centered over the card's own icon, both
// end before the words start, and the line saying who asked, the title, the
// sentence, the command or the fields, "Show command" and the first button
// all start on one edge. In a 1280px window and with the conversation itself
// 360px wide, in both themes, and in the approvals dock for the cards it draws.
//
// The cards are given to the page as the server sends them, in conversations
// of their own, deleted afterwards. No message is sent and no runtime starts.
const { test, expect } = require('@playwright/test');

const HALF = 0.5;
const WIDE = 'a 1280px window';
const NARROW = 'a 360px conversation';
const SIZES = { [WIDE]: { width: 1280, height: 800 }, [NARROW]: { width: 360, height: 780 } };
const THEMES = ['dark', 'light'];
const LONG = 'Quarterly Revenue Tables And Forecasts Checking Specialist A';
const UNBROKEN = 'QuarterlyRevenueTablesAndForecastsCheckingSpecialistNumberAB';

// A command that reaches outside: a title, a sentence, a box and "Show command".
const COMMAND = {
  tool_name: 'Bash', input: { command: 'cat /srv/example/alpha/labels.md | sort | uniq > notes/labels.md', description: 'Read the labels' },
  boundary: true, resolved_path: '/srv/example/alpha/labels.md', grant_dir: null, crossings: [{ path: '/srv/example/alpha/labels.md' }],
};
// A plain command whose words the title takes.
const described = (description) => ({ tool_name: 'Bash', input: { command: `sh scripts/build.sh ${'--with-a-long-flag '.repeat(6)}`, description } });
const EMAIL = { tool_name: 'mcp__example_post__send_message', input: { to: ['sam@example.org'], subject: 'Venue', body: 'Hi Sam,\nthe venue is booked.' } };
const putBack = (outsideTurn) => ({
  tool_name: 'WriteFile', input: { path: '/ws/.rundock/permissions.json', content: '{}', approvalKind: 'fileChange' },
  answer_file: true, resolved_path: '/ws/.rundock/permissions.json', grant_dir: null, crossings: [{ path: '/ws/.rundock/permissions.json', answerFile: true }],
  put_back: { relative: '.rundock/permissions.json', before: '{\n  "a": []\n}\n', after: '{\n  "a": ["b"]\n}\n', runtime: 'claude', outsideTurn },
});
const START = { tool_name: 'Agent', input: {}, helpers: [{ agent: 'wren', task: 'Check the quarterly revenue tables against the source spreadsheets' }, { agent: 'wren', task: 'Draft it' }], helper_others: 0 };

const COMMAND_PARTS = ['origin', 'title', 'sentence', 'box', 'show command', 'button'];
const EMAIL_PARTS = ['origin', 'title', 'sentence', 'box', 'tool name', 'button'];

async function open(page, size, theme) {
  await page.setViewportSize(SIZES[size]);
  await page.goto('/');
  await expect(page.locator('.convo-item').first(), 'the page has drawn its conversations').toBeAttached();
  await expect.poll(() => page.evaluate(() => !document.getElementById('history-loading')), { message: 'the history the page opened has arrived' }).toBe(true);
  await expect.poll(() => page.evaluate(() => agents.some((a) => a.displayName === 'Cos') && agents.some((a) => a.id === 'wren')), { message: 'the page knows its agents' }).toBe(true);
  if (size === NARROW) await page.addStyleTag({ content: '.nav-rail, .sidebar { display: none !important; }' });
  await page.evaluate((light) => document.body.classList.toggle('light', light), theme === 'light');
}

// One card, drawn from the message the server would send. `host` is the
// conversation, or the approvals dock for a request that belongs to none.
async function draw(page, message, { dock = false, names = {} } = {}) {
  const made = await page.evaluate(({ given, inDock, renamed }) => {
    const lead = agents.find((a) => a.displayName === 'Cos').id;
    const c = inDock ? null : createConversation(lead, 'Approval card columns e2e');
    for (const [who, name] of Object.entries(renamed)) agents.find((a) => a.id === (who === 'lead' ? lead : who)).displayName = name;
    const id = 'columns-e2e';
    handle({ type: 'control_request', request_id: id, ...given, ...(c ? { _conversationId: c.id, _agent: lead } : {}) });
    return { convo: c && c.id, light: document.body.classList.contains('light') };
  }, { given: message, inDock: dock, renamed: names });
  const card = page.locator(`${dock ? '#approvals-dock' : '#messages'} #perm-columns-e2e`);
  await expect(card, 'the card is drawn').toBeVisible();
  // Counted, not awaited: an animation's finished promise rejects when it is cancelled.
  await expect.poll(() => card.evaluate((n) => n.getAnimations({ subtree: true }).filter((a) => a.playState !== 'finished').length), { message: 'the card has stopped moving' }).toBe(0);
  return made;
}

const remove = (page, made) => (made && made.convo
  ? page.evaluate((c) => deleteConversation(c, { stopPropagation() {} }), made.convo).catch(() => {}) : null);

const measure = (page) => page.evaluate(() => {
  const box = (n) => { const r = n.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; };
  const lines = (n) => {
    const range = document.createRange();
    range.selectNodeContents(n);
    return [...range.getClientRects()].filter((r) => r.width > 0).map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom }));
  };
  const card = document.querySelector('#perm-columns-e2e .permission-card');
  const child = (selector) => card.querySelector(`:scope > ${selector}`);
  const starts = {};
  const words = (name, n) => { if (n) starts[name] = lines(n)[0].left; };
  const boxed = (name, n) => { if (n) starts[name] = box(n).left; };
  const origin = child('.permission-origin');
  words('origin', origin.querySelector(':scope > span:not(.avatar)'));
  words('title', card.querySelector('.permission-summary'));
  words('sentence', child('.permission-context'));
  boxed('box', child('.permission-detail') || child('.permission-fields'));
  words('tool name', child('.permission-raw'));
  // The triangle is the marker of the summary's own line, so it starts where
  // the summary's box does as long as it is drawn inside it.
  const summary = card.querySelector(':scope > .permission-detail-collapse > summary');
  boxed('show command', summary);
  const style = summary && getComputedStyle(summary);
  boxed('button', card.querySelector('.permission-actions > button'));
  const rows = [...card.querySelectorAll('.allow-helper')].map((r) => ({ row: box(r).left, avatar: box(r.querySelector('.avatar')).left, width: box(r.querySelector('.avatar')).width }));
  words('rate', card.querySelector('.allow-rate'));
  const mark = origin.querySelector(':scope > .avatar, :scope > svg');
  const scroller = card.closest('#messages, .approvals-dock-list');
  return {
    starts, rows,
    marker: summary ? [style.display, style.listStylePosition, style.paddingLeft] : null,
    mark: mark && box(mark), markIs: mark && (mark.matches('.avatar') ? 'avatar' : 'helper icon'),
    icon: box(card.querySelector('.permission-header > .permission-icon')),
    people: !!card.querySelector('.permission-header > .room-people'),
    originLines: lines(origin.querySelector(':scope > span:not(.avatar)')), titleLines: lines(card.querySelector('.permission-summary')),
    card: box(card), conversation: scroller.clientWidth,
    sideways: Math.max(scroller.scrollWidth - scroller.clientWidth, card.scrollWidth - card.clientWidth),
  };
});

const middle = (b) => (b.left + b.right) / 2;
const near = (a, b, what) => expect(Math.abs(a - b), `${what}: ${a} and ${b}`).toBeLessThanOrEqual(HALF);

// Every part the card has, and no fewer than it should, starts on the title's edge.
function oneTextEdge(m, parts) {
  expect(Object.keys(m.starts).sort(), 'the parts this card has').toEqual([...parts].sort());
  for (const [part, left] of Object.entries(m.starts)) near(left, m.starts.title, `the ${part} starts where the title does`);
  if (m.marker) expect(m.marker, 'the triangle is inside its line, at the start').toEqual(['list-item', 'inside', '0px']);
  expect(m.sideways, 'nothing scrolls sideways').toBeLessThanOrEqual(0);
}

function oneIconColumn(m, kind) {
  expect(m.markIs, 'what stands for who asked').toBe(kind);
  near(middle(m.mark), middle(m.icon), `the ${kind} is centered over the icon`);
  expect(m.mark.bottom, `the ${kind} is above the icon`).toBeLessThanOrEqual(m.icon.top + HALF);
  expect(m.mark.right, `the ${kind} ends before the words`).toBeLessThan(m.starts.title);
  expect(m.icon.right, 'the icon ends before the words').toBeLessThan(m.starts.title);
}

// The two columns, wherever the conversation draws a card.
const ASKED = [
  ['an agent\'s command', { request: COMMAND }, 'avatar', COMMAND_PARTS],
  ['an agent\'s email', { request: EMAIL }, 'avatar', EMAIL_PARTS],
  ['a teammate helper\'s command', { request: COMMAND, _helper: { agentId: 'h1', agentType: 'wren' } }, 'avatar', COMMAND_PARTS],
  ['a plain helper\'s command', { request: COMMAND, _helper: { agentId: 'h2', agentType: 'Explore' } }, 'helper icon', COMMAND_PARTS],
];
for (const size of Object.keys(SIZES)) {
  for (const theme of THEMES) {
    for (const [what, message, kind, parts] of ASKED) {
      test(`${size}, ${theme}: ${what} has its ${kind} over its icon and every word on one edge`, async ({ page }) => {
        await open(page, size, theme);
        const made = await draw(page, message);
        try {
          expect(made.light, 'the theme is the one named').toBe(theme === 'light');
          const m = await measure(page);
          if (size === NARROW) expect(m.conversation, 'the conversation is 360px wide').toBe(360);
          oneIconColumn(m, kind);
          oneTextEdge(m, parts);
        } finally { await remove(page, made); }
      });
    }

    test(`${size}, ${theme}: the card that asks to start teammates has the asker over the people icon and its rows on the text edge`, async ({ page }) => {
      await open(page, size, theme);
      const made = await draw(page, { request: START });
      try {
        const m = await measure(page);
        expect(m.people, 'the people icon heads it').toBe(true);
        oneIconColumn(m, 'avatar');
        oneTextEdge(m, ['origin', 'title', 'rate', 'button']);
        expect(m.rows, 'a row per teammate').toHaveLength(2);
        for (const r of m.rows) {
          near(r.row, m.starts.title, 'a teammate\'s row starts on the text edge');
          near(r.avatar, m.starts.title, 'with its own avatar first');
        }
      } finally { await remove(page, made); }
    });

    // Passes with the styles as they were, by design: a line with no avatar
    // already starts on the text edge, and must not move into the icon column.
    test(`${size}, ${theme}: the card for a change put back has no avatar and keeps every word on one edge`, async ({ page }) => {
      await open(page, size, theme);
      const made = await draw(page, { request: putBack(false) });
      try {
        const m = await measure(page);
        expect(m.mark, 'no avatar and no helper icon').toBeNull();
        oneTextEdge(m, COMMAND_PARTS);
      } finally { await remove(page, made); }
    });
  }
}

// Pass with the styles as they were, by design, as the card above does.
const OWNERLESS = [
  ['a routine\'s card', { request: COMMAND, _run: { id: 'r1', routine: 'Weekly labels', agent: 'wren' } }, 'Weekly labels, run by Wren'],
  ['a card matched to no conversation', { request: COMMAND }, 'Unattributed: no conversation or routine could be matched to this request'],
  ['the card for a change put back while no agent ran', { request: putBack(true) }, 'No agent was running when this happened'],
];
for (const theme of THEMES) {
  for (const [what, message, line] of OWNERLESS) {
    test(`the approvals dock, ${theme}: ${what} has no avatar and keeps every word on one edge`, async ({ page }) => {
      await open(page, WIDE, theme);
      await draw(page, message, { dock: true });
      await expect(page.locator('#approvals-dock .permission-origin')).toHaveText(line);
      const m = await measure(page);
      expect(m.mark, 'no avatar and no helper icon').toBeNull();
      oneTextEdge(m, COMMAND_PARTS);
    });
  }
}

// Words an agent chose, planted long: neither column moves for them.
const oneLeft = (lines, what) => {
  expect(new Set(lines.map((l) => Math.round(l.top))).size, `${what} wraps`).toBeGreaterThan(1);
  for (const l of lines) near(l.left, lines[0].left, `each line of ${what} starts where the first does`);
};
for (const [kind, name] of [['60 characters', LONG], ['60 characters and no space', UNBROKEN]]) {
  test(`${NARROW}: a name of ${kind} wraps on the text edge, beside an avatar that keeps its size`, async ({ page }) => {
    expect(name).toHaveLength(60);
    await open(page, NARROW, 'dark');
    const made = await draw(page, { request: COMMAND }, { names: { lead: name } });
    try {
      await expect(page.locator('#messages .permission-origin')).toHaveText(`Asked by ${name}`);
      const m = await measure(page);
      oneIconColumn(m, 'avatar');
      oneTextEdge(m, COMMAND_PARTS);
      oneLeft(m.originLines, 'the line saying who asked');
      expect(m.mark.width, 'the avatar keeps its 18px').toBe(18);
      const across = (b) => (b.top + b.bottom) / 2;
      expect(Math.abs(across(m.mark) - across(m.originLines[0])), 'the avatar is beside the first line').toBeLessThanOrEqual(1);
    } finally { await remove(page, made); }
  });

  test(`${NARROW}: a teammate's name of ${kind} keeps its row inside the card that asks to start teammates`, async ({ page }) => {
    await open(page, NARROW, 'dark');
    const made = await draw(page, { request: START }, { names: { wren: name } });
    try {
      const m = await measure(page);
      oneIconColumn(m, 'avatar');
      oneTextEdge(m, ['origin', 'title', 'rate', 'button']);
      for (const r of m.rows) {
        near(r.avatar, m.starts.title, 'the row starts on the text edge');
        expect(r.width, 'its avatar keeps its 18px').toBe(18);
      }
    } finally { await remove(page, made); }
  });
}

test(`${NARROW}: a title with nowhere to break wraps on the text edge`, async ({ page }) => {
  await open(page, NARROW, 'dark');
  const made = await draw(page, { request: described('q'.repeat(200)) });
  try {
    const m = await measure(page);
    oneIconColumn(m, 'avatar');
    oneTextEdge(m, ['origin', 'title', 'show command', 'button']);
    oneLeft(m.titleLines, 'the title');
  } finally { await remove(page, made); }
});
