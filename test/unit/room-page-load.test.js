'use strict';
// THE HELPERS PANEL IN THE PAGE AS SHIPPED.
//
// The other page tests hand the panel's modules to the views with require
// and write the page's globals by hand, so a page that never loads a module,
// has no #composer-notice, or never publishes a function the panel calls
// would pass them all while the person saw no panel, no note, no link and an
// ordinary Agent card. Here public/index.html is loaded in JSDOM with its own
// markup and stylesheet links, and exactly the scripts it lists are run, in
// its order, from public/, as the classic scripts a browser runs. The page is
// then driven through its own socket as the server drives it: the workspace
// and its tree as the app receives them, the lead's words, helpers_changed,
// the lead's result and a control_request.
//
// No network: the page's socket and fetch are stand-ins that never leave the
// process, and JSDOM fetches no file. The stylesheets the page links are read
// from public/ and applied where they are linked.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');

const PUBLIC = path.join(__dirname, '..', '..', 'public');
const INDEX = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const CONVO = 'c-page';
const PID = 'p-wren';
const ROOT = '/ws/example';
const AGENTS = [
  { id: 'wren', name: 'wren', displayName: 'Wren', colour: '#2f7d5b', icon: 'W', type: 'specialist', status: 'onTeam' },
  { id: 'ash', name: 'ash', displayName: 'Ash', colour: '#7a4bd1', icon: 'A', type: 'specialist', status: 'onTeam', reportsTo: 'wren' },
];
// The workspace's tree as the server sends it.
const TREE = [{ type: 'folder', name: 'out', path: 'out', children: [{ type: 'file', name: 'report.md', path: 'out/report.md', kind: 'note' }] }];

// The file a page path names, under public/, apart from the one script the
// server serves from its package (lib/http-router.js, '/marked.min.js').
const SERVED = { '/marked.min.js': path.join(__dirname, '..', '..', 'node_modules', 'marked', 'lib', 'marked.umd.js') };
const fileOf = (href) => SERVED[href] || path.join(PUBLIC, ...String(href).replace(/^\//, '').split('/'));

// The page's socket: what the page sends is kept, and nothing is connected.
class PageSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 1;
    this.sent = [];
    PageSocket.opened.push(this);
  }
  send(text) { this.sent.push(JSON.parse(text)); }
  close() {}
}
Object.assign(PageSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, opened: [] });

// The shipped page with conversation CONVO open on Wren, in workspace ROOT.
// `deliver` hands it a server message through its own socket handler; what
// that throws is kept in `thrown`, so a page missing a module fails on what it
// doesn't draw.
async function loadPage(t) {
  const thrown = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => { if (!/Could not parse CSS stylesheet/.test(e.message)) thrown.push(e); });
  const dom = new JSDOM(INDEX, { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
  const w = dom.window;
  t.after(() => w.close());
  // What a browser gives a page and JSDOM doesn't.
  PageSocket.opened = [];
  w.WebSocket = PageSocket;
  w.fetch = () => new Promise(() => {});
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  w.Element.prototype.scrollIntoView = function () {};
  // Its stylesheets, each applied where it is linked.
  for (const link of w.document.querySelectorAll('link[rel="stylesheet"]')) {
    const style = w.document.createElement('style');
    if (link.getAttribute('media')) style.setAttribute('media', link.getAttribute('media'));
    style.textContent = fs.readFileSync(fileOf(link.getAttribute('href')), 'utf8');
    link.after(style);
  }
  // Exactly its scripts, in its order.
  const context = dom.getInternalVMContext();
  for (const script of w.document.querySelectorAll('script[src]')) {
    const file = fileOf(script.getAttribute('src'));
    new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file }).runInContext(context);
  }
  // The socket opens once the page has read its sign-in link.
  for (let i = 0; i < 50 && !PageSocket.opened.length; i++) await new Promise((r) => setImmediate(r));
  const socket = PageSocket.opened[0];
  assert.ok(socket, 'the page opened its socket');
  const deliver = (message) => {
    try {
      socket.onmessage({ data: JSON.stringify(message) });
    } catch (e) {
      thrown.push(e);
    }
  };
  deliver({ type: 'agents', agents: AGENTS, workspace: ROOT });
  deliver({ type: 'file_tree', tree: TREE });
  deliver({ type: 'conversations', conversations: [{ id: CONVO, agentId: 'wren', title: 'Wren', status: 'active' }], lastActiveConversationId: CONVO });
  w.openConversation(CONVO);
  return { w, doc: w.document, socket, deliver, thrown };
}

const row = (toolUseId, agent, kind, extra = {}) => ({
  toolUseId, agent, kind, task: 'Look into it', state: 'running', step: null, batch: 't1', file: null, lead: 'wren', ...extra,
});
const errors = (thrown) => thrown.map((e) => String((e && e.stack) || e));

// ── A finished row's file, with the page's own treePathOf ──────────────────

test('in the shipped page a finished row\'s file outside the workspace draws no link, and one in it opens the tree\'s path', async (t) => {
  const page = await loadPage(t);
  const outside = {
    'an absolute path outside the workspace': '/elsewhere/out/report.md',
    'a ../ traversal out of it': `${ROOT}/../elsewhere/out/report.md`,
    'a sibling folder sharing its prefix': `${ROOT}-other/out/report.md`,
  };
  const rows = Object.values(outside).map((file, i) => row(`t${i}`, 'general-purpose', 'builtin', { state: 'completed', file }));
  rows.push(row('t9', 'general-purpose', 'builtin', { state: 'completed', file: `${ROOT}/out/report.md` }));
  page.deliver({ type: 'helpers_changed', _conversationId: CONVO, agentId: 'wren', most: { t1: 4 }, helpers: rows });
  const states = [...page.doc.querySelectorAll('#messages > .room-panel .room-state')];
  assert.strictEqual(states.length, 4, 'a row each');
  Object.keys(outside).forEach((what, i) => {
    assert.strictEqual(states[i].textContent, 'Done: report.md', what);
    assert.strictEqual(states[i].querySelector('button, a'), null, `${what}: nothing to click`);
  });
  assert.deepStrictEqual(page.socket.sent.filter((m) => m.type === 'read_file'), [], 'nothing opened');
  const link = states[3].querySelector('button.room-file');
  assert.ok(link, 'the file in the workspace is a link');
  assert.strictEqual(link.textContent, 'report.md');
  link.click();
  assert.deepStrictEqual(page.socket.sent.filter((m) => m.type === 'read_file'), [{ type: 'read_file', path: 'out/report.md' }],
    'the page\'s openWorkspaceFilePath is given the tree\'s path');
  assert.deepStrictEqual(errors(page.thrown), [], 'nothing the page ran threw');
});

// ── The panel, the note and the Allow card ─────────────────────────────────

// Each of room-words.js, room-panel.js and the room-panel.css link turns this
// red when index.html loses it: the panel's words, the panel itself, or its
// rules. A finished row's link shows the panel reaches the page's own
// functions as well as its modules.
test('the shipped page draws a lead\'s helpers in a panel, the note beside its own #composer-notice, and an Allow card with no Always allow', async (t) => {
  const page = await loadPage(t);
  const { doc, w } = page;
  const lead = { _conversationId: CONVO, _processId: PID, _agent: 'wren' };
  // The lead's words, its helpers, then its result, held while they work.
  page.deliver({ type: 'system', subtype: 'process_started', ...lead });
  page.deliver({ type: 'stream_event', ...lead, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
  page.deliver({ type: 'stream_event', ...lead, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Starting three.' } } });
  page.deliver({
    type: 'helpers_changed', _conversationId: CONVO, agentId: 'wren', most: { t1: 2 },
    helpers: [row('t1', 'ash', 'teammate'), row('t2', 'Explore', 'builtin'),
      row('t3', 'general-purpose', 'builtin', { state: 'completed', file: `${ROOT}/out/report.md` })],
  });
  page.deliver({ type: 'result', subtype: 'success', result: 'Starting three.', ...lead });

  const panel = doc.querySelector('#messages > .room-panel');
  assert.ok(panel, 'a .room-panel is in the thread');
  assert.ok(panel.previousElementSibling && panel.previousElementSibling.matches('.msg.msg-agent'), 'under the lead\'s message');
  const title = panel.querySelector('.room-title');
  assert.strictEqual(title && title.textContent, 'Wren started Ash and 2 helpers');
  assert.strictEqual(w.getComputedStyle(title).fontWeight, '600', 'room-panel.css is applied');
  assert.ok(panel.querySelector('button.room-file'), 'a finished row\'s file in the workspace is a link');

  const notice = doc.getElementById('composer-notice');
  assert.ok(notice, 'the page\'s own #composer-notice');
  const note = doc.getElementById('helpers-note');
  assert.ok(note, 'the note is drawn');
  assert.strictEqual(notice.nextElementSibling, note, 'beside #composer-notice');
  assert.strictEqual(note.hidden, false);
  assert.strictEqual(note.textContent, 'Ash and Wren\'s helper are still working. Your message goes to Wren.');

  page.deliver({
    type: 'control_request', request_id: 'perm-first-batch', _conversationId: CONVO, _agent: 'wren',
    request: { subtype: 'can_use_tool', tool_name: 'Agent', input: {}, helpers: [{ agent: 'ash', task: 'Draft the summary' }], helper_others: 1 },
  });
  const card = doc.getElementById('perm-perm-first-batch');
  assert.ok(card, 'the Allow card is drawn');
  assert.strictEqual(card.querySelector('.permission-summary').textContent, 'Wren wants to start Ash');
  assert.deepStrictEqual([...card.querySelectorAll('[data-perm-action]')].map((b) => b.getAttribute('data-perm-action')), ['allow', 'deny'], 'no Always allow');

  assert.ok(doc.querySelector('link[rel="stylesheet"][href="/styles/components/room-panel.css"]'), 'room-panel.css is linked');
  assert.deepStrictEqual(errors(page.thrown), [], 'nothing the page ran threw');
});
