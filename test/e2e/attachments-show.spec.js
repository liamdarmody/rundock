'use strict';
// A sent message's files in the real client against the real server: a PNG
// and a PDF sent, drawn in the bubble as a thumbnail and a chip, each opened
// larger from the keyboard and closed with Escape back to its button. Then a
// follow-up, a reload that draws the same from the history, and, once the
// PNG is deleted, a reload that shows it as not available.
//
// IN A CONVERSATION OF ITS OWN, created here and deleted afterwards, with its
// files written to a temporary folder of this test's own: the specs share one
// server and one workspace. Deleting the conversation removes its stored
// attachments too, and its transcript is removed here.
const base = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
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

// A real, decodable solid PNG of the given size, so the thumbnail's image can
// be seen to have been served and decoded.
function buildPng(width, height) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit depth, truecolour
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x4a)]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'latin1');

// Every chat_stored answer the page receives, oldest first. Registered before
// the page loads so no frame is missed.
function collectStored(page) {
  const stored = [];
  page.on('websocket', (socket) => {
    socket.on('framereceived', (frame) => {
      try {
        const msg = JSON.parse(frame.payload);
        if (msg && msg.type === 'chat_stored') stored.push(msg);
      } catch (e) { /* binary or non-JSON frame */ }
    });
  });
  return stored;
}

function fixtureFiles() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-show-'));
  const write = (name, bytes) => { const file = path.join(dir, name); fs.writeFileSync(file, bytes); return file; };
  return { dir, png: write('diagram.png', buildPng(320, 200)), pdf: write('report.pdf', PDF) };
}

const TEXT = 'the diagram and the report';

// The bubble the files were sent in, as its files and its text.
async function expectBothFiles(page) {
  const bubble = page.locator('#messages .msg-user', { hasText: TEXT });
  await expect(bubble).toHaveCount(1);
  await expect(bubble.locator('.msg-files > *')).toHaveCount(2);
  const thumb = bubble.locator('.msg-files > button.msg-thumb');
  await expect(thumb).toHaveAttribute('aria-label', 'Open diagram.png');
  const img = thumb.locator('img');
  await expect(img).toHaveAttribute('alt', 'diagram.png');
  await expect(img).toHaveAttribute('width', '224');
  await expect(img).toHaveAttribute('height', '140');
  // Served by the file route and decoded, at its own size.
  await expect.poll(() => img.evaluate((node) => node.naturalWidth)).toBe(320);
  const chip = bubble.locator('.msg-files > button.att-chip');
  await expect(chip).toHaveAttribute('aria-label', 'Open report.pdf');
  await expect(chip.locator('.att-name')).toHaveText('report.pdf');
  await expect(chip.locator('.att-meta')).toHaveText(/^PDF · \d+ KB$/);
  await expect(bubble).not.toContainText('[Attached: ');
  return { bubble, thumb, chip };
}

// Focus the button, open it with the key, check what the open file shows, and
// close it with Escape back to the button.
async function openAndClose(page, button, key, name, shows) {
  await button.focus();
  await page.keyboard.press(key);
  const dialog = page.locator('.sent-file[role="dialog"]');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('aria-label', name);
  await expect(dialog.locator('.sent-file-name')).toHaveText(name);
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  await shows(dialog);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
}

// The image shown larger by its name, served and decoded at its own size.
const showsImage = async (dialog) => {
  const image = dialog.locator('img');
  await expect(image).toHaveAttribute('alt', 'diagram.png');
  await expect.poll(() => image.evaluate((node) => node.naturalWidth)).toBe(320);
};

// The PDF in a frame on the file route.
const showsPdf = (convoId, file) => async (dialog) => {
  await expect(dialog.locator('iframe')).toHaveAttribute('src',
    `/workspace-file?path=${encodeURIComponent(`.rundock/attachments/${convoId}/${file}`)}#navpanes=0`);
};

async function reopen(page, convoId) {
  await page.reload();
  await expect(page.locator('.convo-item').first()).toBeVisible();
  await page.evaluate((id) => openConversation(id), convoId);
  await expect(page.locator('#view-chat')).toBeVisible();
}

test('a sent PNG and PDF show in their bubble, open larger and close back to their button, after a reload too, and a deleted file shows as not available', async ({ page }) => {
  const files = fixtureFiles();
  let convoId = null;
  let workspace = null;
  try {
    const stored = collectStored(page);
    await page.goto('/');
    await expect(page.locator('.convo-item').first()).toBeVisible();
    convoId = await page.evaluate(() => createConversation('default', 'Sent files e2e').id);
    workspace = await page.evaluate(() => currentWorkspacePath);
    await expect(page.locator('#view-chat')).toBeVisible();

    const input = page.locator('#msg-input');
    const sendBtn = page.locator('#send-btn');
    await page.locator('#attach-input').setInputFiles([files.png, files.pdf]);
    await expect(page.locator('#composer-chips .composer-chip')).toHaveCount(2);
    await input.fill(TEXT);
    await sendBtn.click();
    await expect.poll(() => stored.filter((m) => m.conversationId === convoId).length).toBe(1);
    const { entry } = stored.find((m) => m.conversationId === convoId);
    expect(entry.files.map((f) => f.name)).toEqual(['diagram.png', 'report.pdf']);

    // As sent: the thumbnail opens with Enter and shows the image by its name,
    // the chip opens with Space and shows the PDF in a frame.
    const showsReport = showsPdf(convoId, entry.files[1].file);
    let shown = await expectBothFiles(page);
    await openAndClose(page, shown.thumb, 'Enter', 'diagram.png', showsImage);
    await openAndClose(page, shown.chip, 'Space', 'report.pdf', showsReport);

    // A follow-up of text alone is drawn as text.
    await expect(sendBtn).not.toHaveClass(/\bcancel\b/);
    await input.fill('and one more thing');
    await sendBtn.click();
    const followUp = page.locator('#messages .msg-user', { hasText: 'and one more thing' });
    await expect(followUp).toHaveCount(1);
    await expect(followUp.locator('.msg-files')).toHaveCount(0);
    await expect(sendBtn).not.toHaveClass(/\bcancel\b/);

    // After a reload, the history draws the same.
    await reopen(page, convoId);
    shown = await expectBothFiles(page);
    await openAndClose(page, shown.thumb, 'Enter', 'diagram.png', showsImage);
    await openAndClose(page, shown.chip, 'Space', 'report.pdf', showsReport);

    // The PNG deleted and the page reloaded: in its place, not available.
    fs.rmSync(path.join(workspace, '.rundock', 'attachments', convoId, entry.files[0].file));
    await reopen(page, convoId);
    const bubble = page.locator('#messages .msg-user', { hasText: TEXT });
    await expect(bubble.locator('.msg-files > *')).toHaveCount(2);
    await expect(bubble.locator('.msg-thumb')).toHaveCount(0);
    const gone = bubble.locator('.msg-files > .att-chip.gone');
    await expect(gone.locator('.att-name')).toHaveText('diagram.png');
    await expect(gone.locator('.att-meta')).toHaveText('File not available');
    await expect(bubble.locator('.msg-files > button.att-chip')).toHaveAttribute('aria-label', 'Open report.pdf');
  } finally {
    if (convoId) await page.evaluate((id) => deleteConversation(id, { stopPropagation() {} }), convoId).catch(() => {});
    // Deleting keeps the conversation's transcript on disk, so it goes too.
    if (convoId && workspace) fs.rmSync(path.join(workspace, '.rundock', 'transcripts', `${convoId}.json`), { force: true });
    fs.rmSync(files.dir, { recursive: true, force: true });
  }
});

// WHERE AN OPEN FILE SITS. Below the top bar, so its name and its X are clear
// of the window's own buttons, and 20px from the window's other edges, on a
// scrim that still covers the whole window.

// A conversation of its own with both files sent, deleted when the test ends.
async function withBothFiles(page, run) {
  const files = fixtureFiles();
  let convoId = null;
  let workspace = null;
  try {
    const stored = collectStored(page);
    await page.goto('/');
    await expect(page.locator('.convo-item').first()).toBeVisible();
    convoId = await page.evaluate(() => createConversation('default', 'Open file place e2e').id);
    workspace = await page.evaluate(() => currentWorkspacePath);
    await page.locator('#attach-input').setInputFiles([files.png, files.pdf]);
    await expect(page.locator('#composer-chips .composer-chip')).toHaveCount(2);
    await page.locator('#msg-input').fill(TEXT);
    await page.locator('#send-btn').click();
    await expect.poll(() => stored.filter((m) => m.conversationId === convoId).length).toBe(1);
    await expect(page.locator('#send-btn')).not.toHaveClass(/\bcancel\b/);
    await run(await expectBothFiles(page));
  } finally {
    if (convoId) await page.evaluate((id) => deleteConversation(id, { stopPropagation() {} }), convoId).catch(() => {});
    if (convoId && workspace) fs.rmSync(path.join(workspace, '.rundock', 'transcripts', `${convoId}.json`), { force: true });
    fs.rmSync(files.dir, { recursive: true, force: true });
  }
}

async function openFile(page, button) {
  await button.focus();
  await page.keyboard.press('Enter');
  const dialog = page.locator('.sent-file[role="dialog"]');
  await expect(dialog).toBeVisible();
  return dialog;
}

const edges = (locator) => locator.evaluate((node) => {
  const { left, top, right, bottom } = node.getBoundingClientRect();
  return { left, top, right, bottom };
});

async function expectPlace(page, dialog) {
  const bar = await edges(page.locator('#topbar'));
  const box = await edges(dialog);
  const view = page.viewportSize();
  expect(box.top - bar.bottom).toBeGreaterThanOrEqual(4);
  expect(box.top - bar.bottom).toBeLessThanOrEqual(20);
  expect({ left: box.left, right: view.width - box.right, bottom: view.height - box.bottom })
    .toEqual({ left: 20, right: 20, bottom: 20 });
  return { bar, box };
}

test('an open file starts just below the top bar, follows the bar\'s height, and keeps 20px at its other edges', async ({ page }) => {
  await withBothFiles(page, async ({ thumb }) => {
    const dialog = await openFile(page, thumb);
    const before = await expectPlace(page, dialog);
    await page.evaluate(() => document.documentElement.style.setProperty('--topbar-height', '90px'));
    const after = await expectPlace(page, dialog);
    expect(before.bar.bottom).toBe(50);
    expect(after.bar.bottom).toBe(90);
    expect(after.box.top - before.box.top).toBe(40);
  });
});

test('the scrim of an open file covers the top bar, which stays visible, and a click on the search field does not open the search', async ({ page }) => {
  await withBothFiles(page, async ({ thumb }) => {
    const search = await page.locator('#tb-search').boundingBox();
    const middle = [search.x + search.width / 2, search.y + search.height / 2];
    await openFile(page, thumb);
    const scrim = page.locator('.palette-overlay:has(> .sent-file)');
    const view = page.viewportSize();
    expect(await edges(scrim)).toEqual({ left: 0, top: 0, right: view.width, bottom: view.height });
    // Dimmed and still seen through: a color that is neither clear nor solid.
    const alpha = await scrim.evaluate((node) => Number(/^rgba\(.*, ([\d.]+)\)$/.exec(getComputedStyle(node).backgroundColor)?.[1]));
    expect(alpha).toBeGreaterThan(0);
    expect(alpha).toBeLessThan(1);
    await expect(page.locator('#topbar')).toBeVisible();
    await expect(page.locator('#tb-search')).toBeVisible();
    // Every part of the bar a pointer could land on is under the scrim.
    const bar = await edges(page.locator('#topbar'));
    const uncovered = await scrim.evaluate((node, { right, bottom }) => {
      const out = [];
      for (let x = 1; x < right; x += 20) {
        for (const y of [1, bottom / 2, bottom - 1]) if (document.elementFromPoint(x, y) !== node) out.push([x, y]);
      }
      return out;
    }, bar);
    expect(uncovered).toEqual([]);
    await page.mouse.click(...middle);
    await expect(page.locator('#palette-overlay')).toBeHidden();
    // The same click opens the search once no file is open.
    await page.keyboard.press('Escape');
    await expect(page.locator('.sent-file')).toHaveCount(0);
    await page.mouse.click(...middle);
    await expect(page.locator('#palette-overlay')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#palette-overlay')).toBeHidden();
  });
});

test('a click near any corner of the X closes an open file', async ({ page }) => {
  await withBothFiles(page, async ({ thumb }) => {
    for (const [right, bottom] of [[false, false], [true, false], [false, true], [true, true]]) {
      const dialog = await openFile(page, thumb);
      const x = await edges(dialog.getByRole('button', { name: 'Close' }));
      await page.mouse.click(right ? x.right - 3 : x.left + 3, bottom ? x.bottom - 3 : x.top + 3);
      await expect(dialog).toHaveCount(0);
    }
  });
});

test('Escape and a click on the scrim beside or below an open file close it, back to the button that opened it', async ({ page }) => {
  await withBothFiles(page, async ({ thumb, chip }) => {
    const { width, height } = page.viewportSize();
    const ways = [
      () => page.keyboard.press('Escape'),
      () => page.mouse.click(10, height / 2),
      () => page.mouse.click(width - 10, height / 2),
      () => page.mouse.click(width / 2, height - 10),
    ];
    for (const button of [thumb, chip]) {
      for (const close of ways) {
        const dialog = await openFile(page, button);
        await close();
        await expect(dialog).toHaveCount(0);
        await expect(button).toBeFocused();
      }
    }
  });
});

test('in a 900 by 600 window an open image and an open PDF keep their place, with the name, the X and the file inside', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await withBothFiles(page, async ({ thumb, chip }) => {
    for (const [button, file] of [[thumb, 'img'], [chip, 'iframe']]) {
      const dialog = await openFile(page, button);
      await expect(dialog.locator(file)).toBeVisible();
      const { box } = await expectPlace(page, dialog);
      for (const part of ['.sent-file-name', '.sent-file-close', '.sent-file-body']) {
        const inner = await edges(dialog.locator(part));
        expect(inner.right - inner.left, part).toBeGreaterThan(0);
        expect(inner.bottom - inner.top, part).toBeGreaterThan(0);
        expect(inner.left, part).toBeGreaterThanOrEqual(box.left);
        expect(inner.top, part).toBeGreaterThanOrEqual(box.top);
        expect(inner.right, part).toBeLessThanOrEqual(box.right);
        expect(inner.bottom, part).toBeLessThanOrEqual(box.bottom);
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }
  });
});

// A REPLY THAT ENDS WHILE A FILE IS OPEN. The focus stays out of the message
// field behind the file, so nothing typed lands in a message out of sight.
const startReply = (page) => page.evaluate(() => startProcessing(activeConversation.id));
const endReply = (page) => page.evaluate(() => finishProcessing(activeConversation.id));

test('a reply that ends with a file open leaves the focus on the file\'s Close button', async ({ page }) => {
  await withBothFiles(page, async ({ thumb }) => {
    await startReply(page);
    const close = (await openFile(page, thumb)).getByRole('button', { name: 'Close' });
    await expect(close).toBeFocused();
    await endReply(page);
    await expect(close).toBeFocused();
    await page.keyboard.type('hello');
    await expect(page.locator('#msg-input')).toHaveValue('');
  });
});

test('a reply that ends with a file open and nothing focused leaves the message field alone, and Send ready for a draft', async ({ page }) => {
  await withBothFiles(page, async ({ thumb }) => {
    const input = page.locator('#msg-input');
    const sendBtn = page.locator('#send-btn');
    await startReply(page);
    await input.fill('a draft');
    await openFile(page, thumb);
    await page.evaluate(() => document.activeElement.blur());
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await expect(sendBtn).toHaveClass(/\bcancel\b/);
    await expect(page.locator('#chat-status')).toHaveText('working...');
    await endReply(page);
    await expect(input).not.toBeFocused();
    await page.keyboard.type('hello');
    await expect(input).toHaveValue('a draft');
    // Everything else the end of a reply sets is set.
    await expect(input).toBeEnabled();
    await expect(sendBtn).toBeEnabled();
    await expect(sendBtn).toHaveClass(/\bactive\b/);
    await expect(sendBtn).not.toHaveClass(/\bcancel\b/);
    await expect(sendBtn).toHaveAttribute('title', 'Send message');
    await expect(page.locator('#chat-status')).toHaveText('');
  });
});
