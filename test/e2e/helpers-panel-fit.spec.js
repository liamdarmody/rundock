'use strict';
// A helper's row fits its panel, however long the name of the file it is on.
//
// WHAT IS ASSERTED, AND WHERE. In the real page, measured: the conversation
// doesn't scroll sideways, the row's Stop or Details lies inside the panel,
// who it is and its state never run into each other, and the state's words are
// all there, wrapped. In a 900px window, the desktop app's smallest, and with
// the conversation itself 360px wide: the rail and the list are hidden for
// that, since the app keeps both however narrow its window is.
//
// The rows are given to the page as the server sends them, in conversations
// of their own, deleted afterwards. No message is sent and no runtime starts.
const { test, expect } = require('@playwright/test');

// 60 characters, then the longest name a file system allows, with nowhere to
// break but between the characters.
const NAMES = { 'a 60-character name': `${'quarterly-revenue-tables-checked-against-their-sources-2026-'.slice(0, 57)}.md`, 'a 255-character name': `${'q'.repeat(252)}.md` };
const SIZES = { 'a 900px window': { width: 900, height: 700 }, 'a 360px conversation': { width: 360, height: 780 } };
const TASK = 'Check the quarterly revenue tables against the source spreadsheets and say…';
const row = (id, kind, extra) => ({ toolUseId: id, agent: kind === 'teammate' ? 'wren' : 'Explore', kind, task: TASK, state: 'running', step: null, batch: 'b1', file: null, ...extra });
const done = (extra) => ({ state: 'completed', report: 'Found it.', durationMs: 70000, tokens: 12410, ...extra });

async function open(page, size) {
  await page.setViewportSize(SIZES[size] || size);
  await page.goto('/');
  await expect(page.locator('.convo-item').first(), 'the page has drawn its conversations').toBeAttached();
  await expect.poll(() => page.evaluate(() => !document.getElementById('history-loading')), { message: 'the history the page opened has arrived' }).toBe(true);
  await expect.poll(() => page.evaluate(() => agents.some((a) => a.displayName === 'Cos') && agents.some((a) => a.id === 'wren')), { message: 'the page knows its agents' }).toBe(true);
  if (size === 'a 360px conversation') await page.addStyleTag({ content: '.nav-rail, .sidebar { display: none !important; }' });
}

// The rows, drawn in a conversation of their own.
async function draw(page, rows) {
  return page.evaluate((given) => {
    const lead = agents.find((a) => a.displayName === 'Cos').id;
    const c = createConversation(lead, 'Helpers panel fit e2e');
    handle({ type: 'helpers_changed', _conversationId: c.id, agentId: lead, helpers: given.map((r) => ({ ...r, lead })), most: { b1: 2 } });
    return c.id;
  }, rows);
}

// What the first row of the panel measures.
const measure = (page, control) => page.evaluate((selector) => {
  const box = (n) => { const r = n.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
  const words = (n, start, end) => {
    const texts = [];
    const walk = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) texts.push(t);
    const range = document.createRange();
    range.setStart(texts[0], start || 0);
    if (end) range.setEnd(texts[0], Math.min(end, texts[0].length)); else range.setEnd(texts[texts.length - 1], texts[texts.length - 1].length);
    return [...range.getClientRects()].filter((r) => r.width > 0).map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom }));
  };
  const messages = document.getElementById('messages');
  const panel = document.querySelector('#messages .room-panel');
  const first = panel.querySelector('.room-row');
  const state = first.querySelector('.room-state');
  return {
    sideways: messages.scrollWidth - messages.clientWidth,
    panel: box(panel), who: box(first.querySelector('.room-who')), state: box(state), control: box(first.querySelector(selector)),
    stateWords: words(state), opening: words(state, 0, 5), text: state.textContent, task: box(first.querySelector('.room-task')),
  };
}, control);

const apart = (a, b) => a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
const inside = (a, b) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;

function fits(m, control) {
  expect(m.sideways, 'the conversation does not scroll sideways').toBeLessThanOrEqual(0);
  expect(inside(m.control, m.panel), `${control} is inside the panel: ${JSON.stringify([m.control, m.panel])}`).toBe(true);
  expect(m.stateWords.every((r) => inside(r, m.panel)), 'every word of the state is inside the panel').toBe(true);
  expect(apart(m.who, m.state), `who it is and its state are apart: ${JSON.stringify([m.who, m.state])}`).toBe(true);
  expect(m.stateWords.every((r) => apart(r, m.who) && apart(r, m.control)), `no word of the state is drawn over who it is or ${control}`).toBe(true);
}

// The words, all of them and in order, none cut by an ellipsis.
async function wholeWords(page, text) {
  const state = page.locator('#messages .room-row').first().locator('.room-state');
  await expect(state, 'the state\'s words are whole').toHaveText(text);
  const cut = await state.evaluate((n) => [n, ...n.querySelectorAll('*')].some((e) => getComputedStyle(e).textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth));
  expect(cut, 'and none of them is cut').toBe(false);
}

const remove = (page, id) => page.evaluate((c) => deleteConversation(c, { stopPropagation() {} }), id).catch(() => {});

for (const size of Object.keys(SIZES)) {
  for (const [which, name] of Object.entries(NAMES)) {
    test(`${size}: a running row reading a file with ${which} fits, its Stop inside the panel`, async ({ page }) => {
      await open(page, size);
      const id = await draw(page, [row('t1', 'teammate', { step: { type: 'Read', detail: `notes/${name}` } }), row('t2', 'builtin')]);
      try {
        await wholeWords(page, `Working: reading ${name}`);
        fits(await measure(page, '.room-stop'), 'Stop');
      } finally { await remove(page, id); }
    });

    for (const linked of [true, false]) {
      test(`${size}: a finished row whose file has ${which} fits, the name ${linked ? 'a link' : 'plain text'}, its Details inside the panel`, async ({ page }) => {
        await open(page, size);
        // The second row still works, so the panel stays open.
        await page.evaluate((isLinked) => {
          window.opened = [];
          window.treePathOf = (p) => (isLinked ? p : null);
          window.openWorkspaceFilePath = (p) => { window.opened.push(p); };
        }, linked);
        const id = await draw(page, [row('t1', 'teammate', done({ file: `notes/${name}` })), row('t2', 'builtin')]);
        try {
          await wholeWords(page, `Done: ${name}`);
          const m = await measure(page, '.room-details');
          fits(m, 'Details');
          expect(m.opening, '"Done:" stays in one piece').toHaveLength(1);
          const link = page.locator('#messages .room-row').first().locator('.room-file');
          await expect(link, linked ? 'the name is a link' : 'the name is no link').toHaveCount(linked ? 1 : 0);
          if (linked) {
            await link.click();
            expect(await page.evaluate(() => window.opened), 'it opens the file').toEqual([`notes/${name}`]);
            await link.focus();
            await page.keyboard.press('Shift+Tab');
            await page.keyboard.press('Tab');
            expect(await link.evaluate((n) => document.activeElement === n && getComputedStyle(n).outlineStyle), 'it keeps its focus outline').toBe('solid');
          }
        } finally { await remove(page, id); }
      });
    }
  }
}

for (const [what, extra] of [['finished', done()], ['stopped', done({ state: 'killed', stoppedBy: 'person', report: 'Half of it.' })]]) {
  test(`a 360px conversation: Details of a row that ${what} is beside the name, and what it opens is the panel's full width`, async ({ page }) => {
    await open(page, 'a 360px conversation');
    const id = await draw(page, [row('t1', 'teammate', extra), row('t2', 'builtin')]);
    try {
      const m = await measure(page, '.room-details');
      fits(m, 'Details');
      expect(m.control.top < m.who.bottom && m.control.bottom > m.who.top, `Details is on the name's line: ${JSON.stringify([m.who, m.control])}`).toBe(true);
      const details = page.locator('#messages .room-row').first().locator('.room-details');
      await details.click();
      const opened = await page.evaluate(() => {
        const first = document.querySelector('#messages .room-row');
        const detail = first.querySelector('.room-detail');
        return { hidden: detail.hidden, below: detail.getBoundingClientRect().top >= first.querySelector('.room-state').getBoundingClientRect().bottom - 0.5,
          width: Math.abs(detail.getBoundingClientRect().width - first.getBoundingClientRect().width) };
      });
      expect(opened.hidden, 'Details opens').toBe(false);
      expect(opened.below, 'under the row').toBe(true);
      expect(opened.width, 'at its full width').toBeLessThanOrEqual(1);
    } finally { await remove(page, id); }
  });
}

// Passes with the styles as they were, by design: a short state keeps its one
// line. Its sibling, "a 900px window: a running row reading a file with a
// 60-character name fits, its Stop inside the panel", shares its set-up, the
// same open and draw, and fails.
for (const [words, extra, control] of [
  ['Working', {}, '.room-stop'],
  ['Working: searching the workspace', { step: { type: 'Grep' } }, '.room-stop'],
  ['Waiting. Starts when one finishes', { state: 'waiting' }, '.room-stop'],
  ['Done', done(), '.room-details'],
  ['Done: plan.md', done({ file: 'notes/plan.md' }), '.room-details'],
  ['Stopped by you', done({ state: 'killed', stoppedBy: 'person', report: 'Half of it.' }), '.room-details'],
]) {
  test(`a 1280px window: a row that reads "${words}" keeps its one line`, async ({ page }) => {
    await open(page, { width: 1280, height: 800 });
    await page.evaluate(() => { window.treePathOf = (p) => p; });
    const id = await draw(page, [row('t1', 'teammate', extra), row('t2', 'builtin')]);
    try {
      await wholeWords(page, words);
      const m = await measure(page, control);
      fits(m, control);
      expect(new Set(m.stateWords.map((r) => Math.round(r.top))).size, 'the state is one line').toBe(1);
      const middle = (b) => (b.top + b.bottom) / 2;
      for (const b of [m.task, m.state, m.control]) expect(Math.abs(middle(b) - middle(m.who)), 'on the name\'s line').toBeLessThanOrEqual(2);
    } finally { await remove(page, id); }
  });
}

// Passes with the styles as they were, by design. Its siblings, "a 900px
// window: a running row reading a file with a 60-character name fits, its Stop
// inside the panel" and the same in "a 360px conversation", share its set-up,
// the same open and draw at the same sizes, and fail.
for (const size of Object.keys(SIZES)) {
  test(`${size}: "Stop all" stays on the title's line, and a row whose Stop failed wraps with its Stop kept`, async ({ page }) => {
    await open(page, size);
    const id = await draw(page, [row('t1', 'teammate', { stopFailed: true }), row('t2', 'builtin')]);
    try {
      await wholeWords(page, 'Couldn\'t stop Wren. Use Stop all to stop everyone.');
      const m = await measure(page, '.room-stop');
      fits(m, 'Stop');
      const lines = await page.evaluate(() => {
        const title = document.querySelector('#messages .room-title').getBoundingClientRect();
        const all = document.querySelector('#messages .room-stop-all').getBoundingClientRect();
        return all.top < title.bottom && all.bottom > title.top;
      });
      expect(lines, 'Stop all is on the title\'s line').toBe(true);
      expect(m.control.top < m.who.bottom && m.control.bottom > m.who.top, 'the row\'s Stop is on the name\'s line').toBe(true);
    } finally { await remove(page, id); }
  });
}
