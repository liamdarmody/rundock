'use strict';
// "Getting ready", on the page as shipped.
//
// While the turn's message waits for the agent's connectors, the thinking line
// says so. public/index.html is loaded in JSDOM with exactly its own scripts
// and driven through its own socket, as the server drives it.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const INDEX = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const SERVED = { '/marked.min.js': path.join(ROOT, 'node_modules', 'marked', 'lib', 'marked.umd.js') };
const CONVO = 'c-page';
const OTHER = 'c-other';
const MINE = { _conversationId: CONVO, _processId: 'p-wren', _agent: 'wren' };
const AGENTS = [
  { id: 'wren', name: 'wren', displayName: 'Wren', colour: '#2f7d5b', icon: 'W', type: 'orchestrator', status: 'onTeam' },
  { id: 'ash', name: 'ash', displayName: 'Ash', colour: '#7a4bd1', icon: 'A', type: 'specialist', status: 'onTeam', reportsTo: 'wren' },
];

async function loadPage(t) {
  const dom = new JSDOM(INDEX, { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  t.after(() => w.close());
  const opened = [];
  w.WebSocket = Object.assign(class { constructor() { this.readyState = 1; opened.push(this); } send() {} close() {} }, { OPEN: 1 });
  w.fetch = () => new Promise(() => {});
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.Element.prototype.scrollIntoView = function () {};
  w.console.log = () => {};
  for (const script of w.document.querySelectorAll('script[src]')) {
    const src = script.getAttribute('src');
    const file = SERVED[src] || path.join(ROOT, 'public', ...src.replace(/^\//, '').split('/'));
    new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file }).runInContext(dom.getInternalVMContext());
  }
  for (let i = 0; i < 50 && !opened.length; i++) await new Promise((r) => setImmediate(r));
  const deliver = (message) => opened[0].onmessage({ data: JSON.stringify(message) });
  const conversations = () => deliver({ type: 'conversations', lastActiveConversationId: CONVO,
    conversations: [CONVO, OTHER].map((id) => ({ id, agentId: 'wren', title: id, status: 'active' })) });
  deliver({ type: 'agents', agents: AGENTS, workspace: '/ws/example' });
  const line = () => {
    const shown = w.document.querySelectorAll('#thinking-indicator');
    if (!shown.length) return null;
    assert.strictEqual(shown.length, 1);
    return [shown[0].querySelector('.thinking-label').textContent, shown[0].querySelector('#thinking-status').textContent];
  };
  return { w, deliver, conversations, line };
}
const waiting = (on, mine = MINE) => ({ type: 'system', subtype: 'connectors_waiting', waiting: on, ...mine });
const active = (gettingReady) => ({ type: 'active_processes', processes: [{ conversationId: CONVO, processId: 'p-wren', agentId: 'wren', idle: false, responseText: '', gettingReady, delegation: null }] });
const THINKING = ['Thinking', ''];
const READY = ['Getting ready', 'Waiting for connectors to load'];

// The page with a message just sent to Wren.
async function sent(t) {
  const page = await loadPage(t);
  page.conversations();
  page.w.openConversation(CONVO);
  page.w.startProcessing(CONVO);
  page.deliver({ type: 'system', subtype: 'process_started', ...MINE });
  assert.deepStrictEqual(page.line(), THINKING);
  return page;
}

test('the thinking line says Getting ready while the message waits, and Thinking again once it is written', async (t) => {
  const page = await sent(t);
  page.deliver(waiting(true));
  assert.deepStrictEqual(page.line(), READY);
  page.deliver(waiting(true, { ...MINE, _conversationId: OTHER, _processId: 'p-other' }));
  page.deliver(waiting(false, { ...MINE, _conversationId: OTHER, _processId: 'p-other' }));
  page.deliver(waiting(false, { ...MINE, _processId: 'p-replaced' }));
  assert.deepStrictEqual(page.line(), READY, 'another conversation, or a replaced process, changes nothing here');
  page.deliver(waiting(false));
  assert.deepStrictEqual(page.line(), THINKING);
});

test('opening another conversation and coming back during the wait says Getting ready, and after it Thinking', async (t) => {
  const page = await sent(t);
  page.deliver(waiting(true));
  page.w.openConversation(OTHER);
  assert.strictEqual(page.line(), null);
  page.w.openConversation(CONVO);
  assert.deepStrictEqual(page.line(), READY);
  page.w.openConversation(OTHER);
  page.deliver(waiting(false));
  page.w.openConversation(CONVO);
  assert.deepStrictEqual(page.line(), THINKING);
  page.w.openConversation(OTHER);
  page.deliver(waiting(true));
  page.w.openConversation(CONVO);
  assert.deepStrictEqual(page.line(), READY, 'a wait that began while away');
});

for (const [what, before, between, after] of [
  ['during the wait', true, [], READY],
  ['after it', false, [], THINKING],
  ['as it ends, before the conversations arrive', true, [waiting(false)], THINKING],
  ['as it begins, before the conversations arrive', false, [waiting(true)], READY],
]) {
  test(`a window reloaded ${what} says what is so`, async (t) => {
    const page = await loadPage(t);
    page.deliver(active(before));
    for (const message of between) page.deliver(message);
    page.conversations();
    assert.deepStrictEqual(page.line(), after);
  });
}

test('a wait that was still on when its turn ended says nothing of the next turn', async (t) => {
  const page = await sent(t);
  page.deliver(waiting(true));
  page.deliver({ type: 'system', subtype: 'done', code: 1, ...MINE });
  assert.strictEqual(page.w.document.querySelector('.thinking-label')?.textContent || null, null);
  page.w.startProcessing(CONVO);
  assert.deepStrictEqual(page.line(), THINKING);
});

test('the agent handed to waits under its own name', async (t) => {
  const page = await sent(t);
  const hers = { _conversationId: CONVO, _processId: 'p-ash', _agent: 'ash' };
  page.deliver({ type: 'system', subtype: 'agent_switch', fromAgent: 'wren', toAgent: 'ash', ...hers });
  page.deliver({ type: 'system', subtype: 'process_started', ...hers });
  page.deliver(waiting(true, hers));
  assert.deepStrictEqual(page.line(), READY);
  assert.match(page.w.document.getElementById('thinking-indicator').textContent, /Ash/);
});
