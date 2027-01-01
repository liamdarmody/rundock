'use strict';
// E2E for the message composer: you can draft your next message while an agent
// is still responding. The input stays enabled during processing, the button
// stays Stop, and Enter does not send until you stop the agent (at which point
// the button becomes Send, active when the field has text).
const base = require('@playwright/test');
const { appendRawCoverage, writeLcov, isClientEntry } = require('./coverage.js');

const test = base.test.extend({
  page: async ({ page }, use) => {
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    await use(page);
    const entries = await page.coverage.stopJSCoverage();
    appendRawCoverage(entries.filter(e => isClientEntry(e.url)));
  },
});
const { expect } = base;

test.afterAll(async () => { await writeLcov(); });

async function boot(page) {
  await page.goto('/');
  await expect(page.locator('.convo-item').first()).toBeVisible();
}

// Open a conversation and drive it into the processing state through the real
// startProcessing path, without needing a live agent turn.
async function openProcessing(page) {
  await page.evaluate(() => openConversation('c1'));
  await expect(page.locator('#view-chat')).toBeVisible();
  await page.evaluate(() => startProcessing('c1'));
}

test('the input stays enabled while an agent is responding, so you can draft', async ({ page }) => {
  await boot(page);
  await openProcessing(page);
  const input = page.locator('#msg-input');
  const sendBtn = page.locator('#send-btn');
  // Input is editable; the button is the Stop control.
  await expect(input).toBeEnabled();
  await expect(sendBtn).toHaveClass(/\bcancel\b/);
  // Draft a next message while the agent works.
  await input.fill('my next question');
  await expect(input).toHaveValue('my next question');
  // Enter does not send while the agent runs (the draft is kept, no new user
  // message is appended); it inserts a newline instead.
  await input.focus();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(input).toHaveValue(/my next question\n/);
  // The button is still Stop (drafting does not flip it to Send).
  await expect(sendBtn).toHaveClass(/\bcancel\b/);
});

test('stopping the agent flips the button to Send with the draft preserved and active', async ({ page }) => {
  await boot(page);
  await openProcessing(page);
  const input = page.locator('#msg-input');
  const sendBtn = page.locator('#send-btn');
  await input.fill('drafted while thinking');
  // Simulate the agent turn ending (stop or natural finish reaches this path).
  await page.evaluate(() => finishProcessing('c1'));
  // The draft survives, the button is Send and active because the field has text.
  await expect(input).toHaveValue('drafted while thinking');
  await expect(input).toBeEnabled();
  await expect(sendBtn).not.toHaveClass(/\bcancel\b/);
  await expect(sendBtn).toHaveClass(/\bactive\b/);
});

test('finishing with an empty field leaves the Send button inactive', async ({ page }) => {
  await boot(page);
  await openProcessing(page);
  await page.locator('#msg-input').fill('');
  await page.evaluate(() => finishProcessing('c1'));
  await expect(page.locator('#send-btn')).not.toHaveClass(/\bcancel\b/);
  await expect(page.locator('#send-btn')).not.toHaveClass(/\bactive\b/);
});

// WHERE THE CURSOR IS WHEN A REPLY ENDS. It goes to the message field only when
// the person isn't using something else.
const endReply = (page) => page.evaluate(() => finishProcessing('c1'));

// Leaves the focus nowhere on the page, as a click on plain text does.
async function focusNothing(page) {
  await page.evaluate(() => document.activeElement.blur());
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
}

test('a reply that ends with the search box open and nothing focused leaves the message field alone', async ({ page }) => {
  await boot(page);
  await openProcessing(page);
  await page.locator('#tb-search').click();
  await expect(page.locator('#palette-overlay')).toBeVisible();
  await focusNothing(page);
  await endReply(page);
  await expect(page.locator('#msg-input')).not.toBeFocused();
  await page.keyboard.type('hello');
  await expect(page.locator('#msg-input')).toHaveValue('');
});

test('a reply that ends leaves the focus in the find field', async ({ page }) => {
  await boot(page);
  await openProcessing(page);
  await page.evaluate(() => openFindBar());
  await expect(page.locator('#find-input')).toBeFocused();
  await endReply(page);
  await page.keyboard.type('board');
  await expect(page.locator('#find-input')).toBeFocused();
  await expect(page.locator('#find-input')).toHaveValue('board');
  await expect(page.locator('#msg-input')).toHaveValue('');
});

test('a reply that ends leaves the focus on a button in the conversation', async ({ page }) => {
  await boot(page);
  await openProcessing(page);
  // In one step, so the history arriving can't redraw the button in between.
  const focused = await page.evaluate(() => {
    const button = addAgentMsg('```js\nlet a = 1;\n```', activeConversation.agentId).querySelector('.copy-code-btn');
    button.focus();
    const before = document.activeElement === button;
    finishProcessing('c1');
    return { before, after: document.activeElement === button };
  });
  expect(focused).toEqual({ before: true, after: true });
});

test('a reply that ends while a button in the conversation list has the focus does not move it to the message field', async ({ page }) => {
  await boot(page);
  await openProcessing(page);
  // In one step, so nothing else can redraw the list in between.
  const focused = await page.evaluate(() => {
    const pin = document.querySelector('.convo-pin[data-convo-id="c1"]');
    pin.focus();
    const before = document.activeElement === pin;
    finishProcessing('c1');
    return { before, field: document.activeElement.id === 'msg-input' };
  });
  expect(focused).toEqual({ before: true, field: false });
});

test('a reply that ends with the focus nowhere on the page puts it in the message field', async ({ page }) => {
  await boot(page);
  await openProcessing(page);
  await focusNothing(page);
  await endReply(page);
  await expect(page.locator('#msg-input')).toBeFocused();
});

test('a reply that ends with the focus on Stop puts it in the message field', async ({ page }) => {
  await boot(page);
  await openProcessing(page);
  await page.locator('#send-btn').focus();
  await expect(page.locator('#send-btn')).toBeFocused();
  await endReply(page);
  await expect(page.locator('#msg-input')).toBeFocused();
});

test('a reply that ends with the focus in the message field leaves it there', async ({ page }) => {
  await boot(page);
  await openProcessing(page);
  await page.locator('#msg-input').focus();
  await endReply(page);
  await expect(page.locator('#msg-input')).toBeFocused();
});
