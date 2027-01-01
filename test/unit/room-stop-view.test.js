'use strict';
// STOPPING HELPERS, ON THE PAGE.
//
// A row the person stopped reads "Stopped by you", live and wherever its batch
// is drawn again; a stop that failed says so and keeps its Stop; one click
// sends one message. While helpers run or wait the composer's Stop says what
// it stops: the lead's reply, or everyone. Where only the reply stops, the
// helpers' cards stay answerable and the lead's go.
//
// Measured on the document through the real reducer, the effect executors and
// the message cases cut from app.js, and the real view functions, the pattern
// of room-panel-view.test.js. Every value a helper or agent wrote is given
// here holding markup once, so a value drawn as anything but text shows.
const { test, describe, before, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const sj = require('../fixtures/stream-json.js');

const ROOT = path.join(__dirname, '..', '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const CONVERSATIONS = fs.readFileSync(path.join(ROOT, 'public', 'views', 'conversations.js'), 'utf8');

const PID = 'p-wren';
const LIVE = { isActive: true, viewingChat: true, convoExists: true, convoInWorkspace: true, delegationTriggered: false };
const WREN = { id: 'wren', displayName: 'Wren', colour: '#2f7d5b', icon: 'W', type: 'specialist' };
const ASH = { id: 'ash', displayName: 'Ash', colour: '#7a4bd1', icon: 'A', type: 'specialist' };
const ROWAN = { id: 'example-research-lead', displayName: 'Rowan', colour: '#b0632a', icon: 'R', type: 'specialist' };
const FERN = { id: 'fern', displayName: 'Fern', colour: '#2a6fb0', icon: 'F', type: 'specialist' };
const MARKUP = '<img src=x onerror="window.pwned=1"><b>bold</b>';

const cutFrom = (src, file, start, end, label) => {
  const at = src.indexOf(start);
  assert.ok(at > -1, `${label} found in ${file}`);
  const stop = src.indexOf(end, at);
  assert.ok(stop > -1, `${label} ends in ${file}`);
  return src.slice(at, stop + end.length);
};
const cut = (start, end, label) => cutFrom(APP, 'app.js', start, end, label);

let cs;
let chat;
let executeEffects;
let setupChat;
let states = {};
let sent = [];

before(() => {
  const dom = new JSDOM('<!doctype html><html><body><div id="messages"></div><div id="chat-status"></div>'
    + '<textarea id="msg-input"></textarea><button id="send-btn" title="Send message"></button>'
    + '<div id="composer-notice" aria-live="polite"></div><span id="chat-agent-label"></span><span id="chat-agent-avatar"></span>'
    + '<div id="chat-convo-status"><span class="state-label"></span><span class="action-label"></span></div>'
    + '<input id="chat-title-input"><div id="chat-title"></div><div id="convo-list"></div></body></html>');
  global.window = dom.window;
  global.document = dom.window.document;
  dom.window.Element.prototype.scrollIntoView = function () {};
  global.esc = (t) => { const d = document.createElement('div'); d.textContent = String(t); return d.innerHTML; };
  global.escAttr = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  global.formatMd = (t) => global.esc(t);
  global.userScrolledUp = false;
  global.renderConvoList = () => {};
  global.tryMessageAnchor = () => {};
  global.setActiveAgentPill = () => {};
  global.agents = [WREN, ASH, ROWAN, FERN];
  global.RundockChatMarkup = require(path.join(ROOT, 'public', 'chat-markup.js'));
  global.RundockMarkers = require(path.join(ROOT, 'public', 'markers.js'));
  global.RundockPermissions = require(path.join(ROOT, 'public', 'permissions.js'));
  global.RundockRoomWords = require(path.join(ROOT, 'public', 'room-words.js'));
  global.RundockRoomPanel = require(path.join(ROOT, 'public', 'room-panel.js'));
  global.stripRundockMarkers = (t) => global.RundockMarkers.stripMarkers(String(t || ''));
  global.restoredActiveAgentId = require(path.join(ROOT, 'public', 'delegation-restore.js')).restoredActiveAgentId;
  global.pendingPermissions = new Map();
  global.pendingPermissionsByConvo = new Map();
  global.unread = { markMessage() {}, markPermission() {}, resolvePermission() {} };
  global.updateUnreadBadge = () => {};
  global.updateWorkingBadge = () => {};
  global.persistConversation = () => {};
  global.formatTimeAgo = () => 'just now';
  global.agentLastActivity = {};
  global.workingConvos = new Set();
  global.currentView = 'chat';
  global.workspaceMode = 'code';
  global.serverPlatform = 'darwin';
  global.WebSocket = { OPEN: 1 };
  global.stripMd = (t) => String(t);
  global.treePathOf = () => null;
  global.openWorkspaceFilePath = () => {};
  cs = require(path.join(ROOT, 'public', 'conversation-state.js'));
  global.RundockConversationState = cs;
  global.getConvoState = (id) => states[id] || (states[id] = Object.assign(cs.createState(), { currentStreamingMsg: null }));
  chat = require(path.join(ROOT, 'public', 'views', 'chat.js'));
  Object.assign(global, chat);
  Object.assign(global, require(path.join(ROOT, 'public', 'views', 'composer.js')));
  chat.cardArming.ms = 0;
  global.addSystemMsgToConvo = new Function(`${cut('function addSystemMsgToConvo(', '\n}', 'addSystemMsgToConvo()')} return addSystemMsgToConvo;`)();
  const table = new Function(`${cut('const EFFECT_EXECUTORS = {', '\n};', 'EFFECT_EXECUTORS')} return EFFECT_EXECUTORS;`)();
  executeEffects = new Function('EFFECT_EXECUTORS', `${cut('function executeEffects(convoId, effects) {', '\n}', 'executeEffects()')} return executeEffects;`)(table);
  const setup = cutFrom(CONVERSATIONS, 'conversations.js', 'const composerDrafts = new Map();', '\nfunction renameConversation', 'setupChat()').replace(/\nfunction renameConversation$/, '');
  setupChat = new Function(`${setup}\nreturn setupChat;`)();
});

beforeEach(() => {
  document.getElementById('messages').replaceChildren();
  const note = document.getElementById('helpers-note');
  if (note) note.remove();
  states = {};
  global.convoState = states;
  sent = [];
  delete window.pwned;
  global.ws = { readyState: 1, send: (s) => sent.push(JSON.parse(s)) };
  global.conversations = [];
  global.activeConversation = null;
  global.pendingPermissions.clear();
  global.pendingPermissionsByConvo.clear();
  const send = sendBtn();
  send.title = 'Send message';
  send.onclick = null;
  send.className = 'send-btn';
  send.replaceChildren();
  send.removeAttribute('aria-label');
});
afterEach(() => {
  for (const s of Object.values(states)) if (s.processingTimeout) clearInterval(s.processingTimeout);
});

// Each test's conversation is its own, so no room outlives its test.
let seq = 0;
function fresh(agent = WREN) {
  const id = `c-stop-${++seq}`;
  const convo = { id, agentId: agent.id, agent, title: agent.displayName, messages: [{ role: 'user', content: 'hello' }], status: 'active' };
  global.conversations.push(convo);
  global.activeConversation = convo;
  global.getConvoState(id).activeProcessId = PID;
  return id;
}
const convoOf = (id) => global.conversations.find((c) => c.id === id);
function feed(convo, message) {
  const active = !!global.activeConversation && global.activeConversation.id === convo;
  const r = cs.reduce(global.getConvoState(convo), { _conversationId: convo, ...message }, { ...LIVE, isActive: active, viewingChat: active });
  states[convo] = r.state;
  executeEffects(convo, r.effects);
}
// The message cases app.js adds, cut from it and run as it runs them.
function handle(d) {
  const convoId = d._conversationId;
  if (d.type === 'helpers_changed') {
    const body = cut("case 'helpers_changed':", 'break;', 'the helpers_changed case');
    return new Function('d', 'convoId', `switch (d.type) { ${body} }`)(d, convoId);
  }
  if (d.subtype === 'cancelled') {
    const body = cut("if(d.subtype==='cancelled' && convoId) {", '\n      }', 'the cancelled dispatch');
    return new Function('d', 'convoId', 'convoState', 'executeEffects', body)(d, convoId, states, executeEffects);
  }
  return feed(convoId, d);
}
function changed(convo, rows, extra = {}, leadId = 'wren') {
  handle({ type: 'helpers_changed', _conversationId: convo, agentId: leadId, helpers: rows, most: { b1: rows.length }, ...extra });
}
const cancelled = (convo, extra = {}) => handle({ type: 'system', subtype: 'cancelled', _conversationId: convo, _processId: PID, _agent: 'wren', ...extra });
const row = (toolUseId, agent, kind, extra = {}) => ({
  toolUseId, agent, kind, task: kind === 'codex' ? null : `Look into ${agent}`, state: 'running', step: null, batch: 'b1', file: null, lead: 'wren', ...extra,
});
const mate = (id, agent, extra) => row(id, agent, 'teammate', extra);
const helper = (id, type, extra) => row(id, type, 'builtin', extra);
const codex = (id, nick, extra) => row(id, nick, 'codex', { role: null, capped: false, firstBatch: false, lead: 'fern', ...extra });
const left = (extra = {}) => ({ state: 'completed', report: 'Found it.', durationMs: 70000, tokens: 12410, ...extra });
const theirs = (extra = {}) => ({ state: 'killed', stoppedBy: 'person', report: null, durationMs: 4000, tokens: null, ...extra });

// The lead's words, streamed and finished, as one agent message.
function lead(convo, text) {
  feed(convo, sj.contentBlockStartText());
  feed(convo, sj.textDelta(text));
  feed(convo, sj.result({ text }));
}
function replying(convo, text = 'On it.') {
  global.startProcessing(convo);
  feed(convo, sj.contentBlockStartText());
  feed(convo, sj.textDelta(text));
}
// Opening a conversation as openConversation does: its thread drawn again
// from its messages, then its panels.
function open(id) {
  const c = convoOf(id);
  global.activeConversation = c;
  const el = document.getElementById('messages');
  el.replaceChildren();
  const replay = cutFrom(CONVERSATIONS, 'conversations.js', 'function replayConversationInto(el, c) {', '\n}', 'replayConversationInto()');
  new Function('el', 'c', `${replay}\nreplayConversationInto(el, c);`)(el, c);
  const line = cutFrom(CONVERSATIONS, 'conversations.js', 'if (typeof RundockRoomPanel !==', 'RundockRoomPanel.draw(id);', 'the panels drawn on open');
  new Function('id', line)(id);
}

function one(rootEl, selector, label) {
  const found = rootEl.querySelector(selector);
  assert.ok(found, `${label} is drawn`);
  return found;
}
const panel = () => one(document, '#messages > .room-panel', 'the panel');
const rowEls = () => [...one(panel(), '.room-rows', 'the rows').children];
const stateOf = (r) => one(r, '.room-state', 'its state').textContent;
const stopOf = (r) => r.querySelector('.room-stop');
const said = () => rowEls().map(stateOf);
const fold = () => one(panel(), '.room-fold', 'the fold line').textContent;
const show = () => one(panel(), '.room-show', 'Show').click();
const sendBtn = () => document.getElementById('send-btn');
const composer = () => [sendBtn().textContent, sendBtn().getAttribute('aria-label'), sendBtn().classList.contains('stop-all')];
const STOP = ['', 'Stop', false];
const STOP_ALL = ['Stop all', 'Stop all', true];
const PLAIN = ['', null, false];
const cancels = () => sent.filter((m) => m.type === 'cancel');
const noteText = () => {
  const note = document.getElementById('helpers-note');
  return note && !note.hidden ? note.textContent : '';
};

// ── A row the person stopped ───────────────────────────────────────────────

describe('a row the person stopped', () => {
  test('reads "Stopped by you" with no Stop, beside a row that runs and rows that ended without finishing', () => {
    const convo = fresh();
    lead(convo, 'Four.');
    changed(convo, [mate('t1', 'ash', theirs()), mate('t2', 'example-research-lead'), helper('t3', 'Explore', left({ state: 'killed' })), helper('t4', 'Plan', left({ state: 'failed' }))]);
    assert.deepStrictEqual(said(), ['Stopped by you', 'Working', 'Stopped before finishing', 'Stopped before finishing']);
    assert.deepStrictEqual(rowEls().map((r) => !!stopOf(r)), [false, true, false, false]);
  });

  test('a waiting row and a Codex row the person stopped read the same', () => {
    const convo = fresh(FERN);
    lead(convo, 'Two.');
    changed(convo, [mate('t1', 'ash', theirs({ durationMs: null })), codex('f1', 'rates', theirs())], {}, 'fern');
    assert.deepStrictEqual(said(), ['Stopped by you', 'Stopped by you']);
  });

  test('a capped row reads as it always has, whoever stopped the rest', () => {
    const convo = fresh();
    lead(convo, 'Two.');
    changed(convo, [mate('t1', 'ash', theirs()), helper('t2', 'Explore', { state: 'killed', capped: true })]);
    assert.deepStrictEqual(said(), ['Stopped by you', 'Stopped. At most five helpers run at once.']);
  });

  test('is counted as stopped in the fold, and opened it reads "Stopped by you" beside its Details', () => {
    const convo = fresh();
    lead(convo, 'Two.');
    changed(convo, [mate('t1', 'ash', theirs()), mate('t2', 'example-research-lead', left())]);
    assert.strictEqual(fold(), 'Wren started 2 teammates. 1 finished, 1 stopped.');
    show();
    assert.deepStrictEqual(said(), ['Stopped by you', 'Done']);
    one(rowEls()[0], '.room-details', 'its Details').click();
    assert.deepStrictEqual([stateOf(rowEls()[0]), stopOf(rowEls()[0]), [...one(rowEls()[0], '.room-detail', 'its detail').children].map((c) => c.textContent)],
      ['Stopped by you', null, ['Worked 4 s']]);
  });

  test('reads "Stopped by you" when its conversation is opened again in this session', () => {
    const convo = fresh();
    lead(convo, 'Two.');
    changed(convo, [mate('t1', 'ash', theirs()), mate('t2', 'example-research-lead', theirs({ stoppedBy: undefined }))]);
    fresh(FERN);
    open(convo);
    assert.strictEqual(fold(), 'Wren started 2 teammates. Both stopped.');
    show();
    assert.deepStrictEqual(said(), ['Stopped by you', 'Stopped before finishing']);
    assert.strictEqual(panel().querySelector('.room-stop, .room-stop-all'), null, 'no Stop');
  });

  test('reads "Stopped by you" when history draws its record, and no other value says so', () => {
    const convo = fresh();
    Object.assign(convoOf(convo), { messages: [], persisted: true });
    const kept = (agent, extra) => ({ agent, kind: 'teammate', role: null, task: 'Look', state: 'killed', file: null, report: null, durationMs: 4000, tokens: null, capped: false, firstBatch: false, ...extra });
    const rows = [kept('ash', { stoppedBy: 'person' }), kept('example-research-lead', { stoppedBy: 'someone' }), kept('wren', { state: 'completed', stoppedBy: 'person' })];
    const messages = [{ role: 'user', content: 'Go' }, { role: 'assistant', content: 'Three.', agentId: 'wren', timestamp: '2026-01-01T10:00:00.000Z' },
      { role: 'system', content: '', agentId: 'wren', type: 'helpers', helpers: { batch: 'b1', runtime: 'claude', most: 3, rows }, timestamp: '2026-01-01T10:01:00.000Z' }];
    chat.renderSessionHistory({ conversationId: convo, messages, hasMore: false, totalCount: messages.length });
    show();
    assert.deepStrictEqual(said(), ['Stopped by you', 'Stopped before finishing', 'Done']);
  });
});

// ── A stop that failed ─────────────────────────────────────────────────────

describe('a stop that failed', () => {
  const FAILED = [
    ['a teammate', WREN, mate('t1', 'ash', { stopFailed: true }), 'Couldn\'t stop Ash. Use Stop all to stop everyone.'],
    ['a helper outside the team', WREN, helper('t1', 'Explore', { stopFailed: true }), 'Couldn\'t stop Search helper. Use Stop all to stop everyone.'],
    ['a Codex helper', FERN, codex('t1', 'rates', { stopFailed: true }), 'Couldn\'t stop rates. Use Stop all to stop everyone.'],
  ];
  for (const [what, by, failed, words] of FAILED) {
    test(`keeps its Stop and says so, for ${what}: "${words}"`, () => {
      const convo = fresh(by);
      lead(convo, 'One.');
      changed(convo, [failed], {}, by.id);
      assert.deepStrictEqual(said(), [words]);
      assert.strictEqual(one(rowEls()[0], '.room-stop', 'Stop').getAttribute('aria-disabled'), null, 'ready to be clicked again');
    });
  }

  test('says so until a later Stop clears it, and a row that ends says how it ended', () => {
    const convo = fresh();
    lead(convo, 'Two.');
    const now = (a, b) => { changed(convo, [mate('t1', 'ash', a), helper('t2', 'Explore', b)]); return said(); };
    assert.deepStrictEqual(now({ stopFailed: true }, { stopFailed: true }), ['Couldn\'t stop Ash. Use Stop all to stop everyone.', 'Couldn\'t stop Search helper. Use Stop all to stop everyone.']);
    assert.deepStrictEqual(now({}, { stopFailed: true, state: 'completed' }), ['Working', 'Done']);
    assert.deepStrictEqual(now(theirs({ stopFailed: true }), { state: 'completed' }), ['Stopped by you', 'Done']);
  });

  test('a name holding markup is drawn as text', () => {
    const convo = fresh(FERN);
    lead(convo, 'One.');
    changed(convo, [codex('f1', MARKUP, { stopFailed: true })], {}, 'fern');
    assert.deepStrictEqual(said(), [`Couldn't stop ${MARKUP}. Use Stop all to stop everyone.`]);
    assert.deepStrictEqual([panel().querySelector('img, b'), window.pwned], [null, undefined]);
  });
});

// ── One click, one message ─────────────────────────────────────────────────

describe('a row\'s Stop', () => {
  test('one click sends one message: it is aria-disabled until the next list with its row in it', () => {
    const convo = fresh();
    lead(convo, 'Two.');
    const rows = [mate('t1', 'ash'), helper('t2', 'Explore')];
    changed(convo, rows);
    const stop = (i) => one(rowEls()[i], '.room-stop', 'Stop');
    stop(0).click();
    stop(0).click();
    const asked = () => sent.filter((m) => m.type === 'stop_helper').map((m) => m.toolUseId);
    assert.deepStrictEqual(asked(), ['t1']);
    assert.deepStrictEqual([stop(0).getAttribute('aria-disabled'), stop(1).getAttribute('aria-disabled')], ['true', null], 'that row\'s alone');
    stop(1).click();
    assert.deepStrictEqual(asked(), ['t1', 't2'], 'the other row\'s still works');
    changed(convo, rows);
    assert.deepStrictEqual([stop(0).getAttribute('aria-disabled'), stop(1).getAttribute('aria-disabled')], [null, null]);
    stop(0).click();
    assert.deepStrictEqual(asked(), ['t1', 't2', 't1']);
  });

  test('stays aria-disabled through a redraw, a list for another conversation, and opening its conversation again', () => {
    const convo = fresh();
    lead(convo, 'Two.');
    changed(convo, [mate('t1', 'ash')]);
    one(rowEls()[0], '.room-stop', 'Stop').click();
    global.RundockRoomPanel.draw(convo);
    changed(fresh(FERN), [mate('t1', 'ash')]);
    open(convo);
    const again = one(rowEls()[0], '.room-stop', 'Stop');
    again.click();
    assert.deepStrictEqual([again.getAttribute('aria-disabled'), sent.filter((m) => m.type === 'stop_helper').length], ['true', 1]);
  });
});

// ── The notice ─────────────────────────────────────────────────────────────

test('the notice "You stopped rates" is drawn once, as a system notice, and isn\'t kept when the conversation is reopened', () => {
  const convo = fresh(FERN);
  lead(convo, 'One.');
  assert.strictEqual(typeof global.RundockRoomWords.youStopped, 'function', 'the notice has its words');
  handle({ type: 'system', subtype: 'notice', _conversationId: convo, content: global.RundockRoomWords.youStopped('rates') });
  const lines = () => [...document.querySelectorAll('#messages .msg-system')].map((n) => n.textContent.trim());
  assert.deepStrictEqual(lines(), ['You stopped rates']);
  fresh();
  open(convo);
  assert.deepStrictEqual(lines(), []);
  assert.deepStrictEqual(convoOf(convo).messages.map((m) => m.content), ['hello', 'One.']);
});

// A warning Claude Code wrote, as the server sends it, through the page's own
// notice dispatch.
function warned(convoId, content) {
  const body = cut("if(d.subtype==='notice' && d.content && convoId) {", '\n      }', 'the notice dispatch');
  new Function('d', 'convoId', 'convoState', 'executeEffects', body)(
    { type: 'system', subtype: 'notice', content, _conversationId: convoId }, convoId, states, executeEffects);
}

test('a Claude Code warning in the conversation on screen is drawn there as it is, without "Error:"', () => {
  for (const warning of ['\u26a0 The notes folder is nearly full', 'Warning: the notes folder is nearly full']) {
    document.getElementById('messages').replaceChildren();
    warned(fresh(), warning);
    assert.strictEqual(document.getElementById('messages').textContent, warning);
    assert.strictEqual(document.querySelectorAll('#messages .msg-system').length, 1);
  }
});

test('a Claude Code warning in another conversation draws nothing in the one on screen', () => {
  const other = fresh();
  const onScreen = fresh(ASH);
  lead(onScreen, 'One.');
  const before = document.getElementById('messages').innerHTML;
  assert.ok(before.includes('One.'));
  warned(other, '\u26a0 The notes folder is nearly full');
  assert.strictEqual(document.getElementById('messages').innerHTML, before);
});

// ── The composer's Stop ────────────────────────────────────────────────────

describe('the composer\'s Stop', () => {
  test('the composer reads Stop: while the lead replies and its reply can be stopped by itself', () => {
    const convo = fresh();
    replying(convo);
    changed(convo, [mate('t1', 'ash')], { replyStop: true });
    assert.deepStrictEqual(composer(), STOP);
    assert.strictEqual(sendBtn().querySelectorAll('svg').length, 1, 'its icon stays');
    sendBtn().onclick();
    assert.deepStrictEqual(cancels(), [{ type: 'cancel', conversationId: convo, reply: true }]);
  });

  const ALL = [
    ['a Codex lead', FERN, (convo) => changed(convo, [codex('f1', 'rates')], {}, 'fern')],
    ['a reply that can\'t be stopped by itself', WREN, (convo) => changed(convo, [mate('t1', 'ash')])],
    ['a row that only waits', WREN, (convo) => changed(convo, [helper('t1', 'Explore', { state: 'waiting' })])],
    ['replyStop holding anything but true', WREN, (convo) => changed(convo, [mate('t1', 'ash')], { replyStop: 'yes' })],
    ['a reload', WREN, (convo) => global.handleActiveProcesses([{ conversationId: convo, processId: PID, agentId: 'wren', idle: false, responseText: '', delegation: null,
      replying: true, most: { b1: 1 }, helpers: [mate('t1', 'ash')] }])],
  ];
  for (const [what, by, list] of ALL) {
    test(`the composer reads Stop all: ${what}`, () => {
      const convo = fresh(by);
      replying(convo);
      list(convo);
      assert.deepStrictEqual(composer(), STOP_ALL);
      sendBtn().onclick();
      assert.deepStrictEqual(cancels(), [{ type: 'cancel', conversationId: convo, all: true }]);
    });
  }

  test('a reload that says the reply can be stopped by itself reads Stop', () => {
    const convo = fresh();
    lead(convo, 'Started one.');
    global.handleActiveProcesses([{ conversationId: convo, processId: PID, agentId: 'wren', idle: false, responseText: '', delegation: null,
      replying: true, replyStop: true, most: { b1: 1 }, helpers: [mate('t1', 'ash')] }]);
    assert.deepStrictEqual(composer(), STOP);
    sendBtn().onclick();
    assert.deepStrictEqual(cancels(), [{ type: 'cancel', conversationId: convo, reply: true }]);
  });

  // Each step of a lead's turn as the server tells it, with what the composer
  // reads and what a click on it then is.
  function reads(convo, shows, mark) {
    assert.deepStrictEqual(composer(), shows);
    sendBtn().onclick();
    assert.deepStrictEqual(cancels().pop(), { type: 'cancel', conversationId: convo, ...mark });
  }
  test('the composer and its click follow the declaration\'s answer, and a foreground helper that starts and ends', () => {
    const convo = fresh();
    replying(convo);
    reads(convo, PLAIN, {});
    const ash = mate('t1', 'ash');
    changed(convo, [ash]);
    reads(convo, STOP_ALL, { all: true });
    changed(convo, [ash], { replyStop: true });
    reads(convo, STOP, { reply: true });
    changed(convo, [ash, helper('t2', 'Explore')]);
    reads(convo, STOP_ALL, { all: true });
    changed(convo, [ash, helper('t2', 'Explore', left())], { replyStop: true });
    reads(convo, STOP, { reply: true });
    changed(convo, [mate('t1', 'ash', left()), helper('t2', 'Explore', left())], { replyStop: true });
    reads(convo, PLAIN, {});
  });

  test('the composer and its click follow a reload the same way, and the lists after it', () => {
    const convo = fresh();
    lead(convo, 'Started two.');
    const rows = [mate('t1', 'ash'), helper('t2', 'Explore')];
    const reload = (extra) => global.handleActiveProcesses([{ conversationId: convo, processId: PID, agentId: 'wren', idle: false, responseText: '', delegation: null, replying: true, most: { b1: 2 }, helpers: rows, ...extra }]);
    reload({});
    reads(convo, STOP_ALL, { all: true });
    changed(convo, [rows[0], helper('t2', 'Explore', left())], { replyStop: true });
    reads(convo, STOP, { reply: true });
    reload({ replyStop: true });
    reads(convo, STOP, { reply: true });
    changed(convo, rows);
    reads(convo, STOP_ALL, { all: true });
  });

  test('a click on the reply\'s Stop that stopped nobody leaves a Stop all to click', () => {
    const convo = fresh();
    replying(convo);
    global.RundockRoomPanel.note(convo);
    const status = document.createElement('div');
    status.id = 'thinking-status';
    document.getElementById('messages').append(status);
    changed(convo, [mate('t1', 'ash')], { replyStop: true });
    reads(convo, STOP, { reply: true });
    assert.deepStrictEqual([sendBtn().disabled, sendBtn().style.opacity, status.textContent], [true, '0.5', 'Cancelling...'], 'until the server answers');
    changed(convo, [mate('t1', 'ash'), helper('t2', 'Explore')]);
    assert.deepStrictEqual([sendBtn().disabled, sendBtn().style.opacity, status.textContent], [false, '', ''], 'with who is working and what its Stop is');
    reads(convo, STOP_ALL, { all: true });
    changed(convo, [mate('t1', 'ash'), helper('t2', 'Explore')]);
    assert.deepStrictEqual([sendBtn().disabled, status.textContent], [true, 'Cancelling...'], 'and a click on that is never undone by a list');
  });

  test('each list decides it again, and once no row runs or waits it is the Stop it always was', () => {
    const convo = fresh();
    replying(convo);
    assert.deepStrictEqual(composer(), PLAIN, 'with no helper');
    changed(convo, [mate('t1', 'ash')]);
    assert.deepStrictEqual(composer(), STOP_ALL);
    changed(convo, [mate('t1', 'ash')], { replyStop: true });
    assert.deepStrictEqual(composer(), STOP);
    changed(convo, [mate('t1', 'ash')]);
    assert.deepStrictEqual(composer(), STOP_ALL);
    changed(convo, [mate('t1', 'ash', left())]);
    assert.deepStrictEqual(composer(), PLAIN);
    assert.deepStrictEqual([sendBtn().title, sendBtn().querySelectorAll('svg').length], ['Stop agent', 1]);
    sendBtn().onclick();
    assert.deepStrictEqual(cancels(), [{ type: 'cancel', conversationId: convo }]);
  });

  test('while only helpers work the composer is Send, and it reads Stop all again when the lead replies', () => {
    const convo = fresh();
    replying(convo);
    changed(convo, [mate('t1', 'ash')]);
    assert.deepStrictEqual(composer(), STOP_ALL);
    feed(convo, sj.result({ text: 'On it.' }));
    assert.deepStrictEqual([composer(), sendBtn().title], [PLAIN, 'Send message']);
    global.startProcessing(convo);
    assert.deepStrictEqual(composer(), STOP_ALL);
  });

  test('another conversation\'s composer reads as it always has, and this one\'s reads Stop all when it is opened again', () => {
    const convo = fresh();
    replying(convo);
    changed(convo, [mate('t1', 'ash')]);
    assert.deepStrictEqual(composer(), STOP_ALL);
    const other = fresh(FERN);
    setupChat(convoOf(other));
    assert.deepStrictEqual([composer(), sendBtn().title], [PLAIN, 'Send message'], 'a conversation with nothing running');
    const third = fresh(FERN);
    global.getConvoState(third).isProcessing = true;
    setupChat(convoOf(third));
    assert.deepStrictEqual([composer(), sendBtn().title], [PLAIN, 'Stop agent'], 'one whose agent is replying');
    global.activeConversation = convoOf(convo);
    setupChat(convoOf(convo));
    assert.deepStrictEqual(composer(), STOP_ALL);
  });
});

// ── Stopping the reply alone ───────────────────────────────────────────────

describe('a Stop that ended only the lead\'s reply', () => {
  const request = (convo, id, extra = {}) => ({
    type: 'control_request', request_id: id, _conversationId: convo, _agent: 'wren',
    request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'node tools/build.js' } }, ...extra,
  });
  const HELPER = { _helper: { agentId: 'agent-1', agentType: 'Explore' } };
  // One card from the lead and one from its helper, as the page is sent them.
  function cards(convo, tag) {
    const ids = { lead: `${tag}-lead`, helper: `${tag}-helper` };
    chat.handlePermissionRequest(request(convo, ids.lead), convo);
    chat.handlePermissionRequest(request(convo, ids.helper, HELPER), convo);
    return ids;
  }
  const card = (id) => document.getElementById(`perm-${id}`);
  const held = (convo) => global.RundockPermissions.pendingPermissionsFor(global.pendingPermissionsByConvo, convo).map((d) => d.request_id);
  const answers = () => sent.filter((m) => m.type === 'permission_response').map((m) => [m.requestId, m.allow]);

  test('replyOnly keeps helpers\' cards, answerable, and removes the lead\'s', () => {
    const convo = fresh();
    replying(convo);
    changed(convo, [helper('t1', 'Explore')], { replyStop: true });
    const ids = cards(convo, 'reply');
    assert.ok(card(ids.lead) && card(ids.helper), 'both are drawn');
    cancelled(convo, { replyOnly: true });
    assert.deepStrictEqual([card(ids.lead), !!card(ids.helper)], [null, true]);
    assert.deepStrictEqual(held(convo), [ids.helper], 'the helper\'s is still held');
    one(card(ids.helper), '[data-perm-action="allow"]', 'Allow').click();
    assert.deepStrictEqual(answers(), [[ids.helper, true]]);
    cancelled(convo, { replyOnly: true });
    assert.ok(card(ids.helper), 'answered, it stays as it was answered');
  });

  test('without replyOnly every card goes, its helpers\' among them', () => {
    const convo = fresh();
    replying(convo);
    const ids = cards(convo, 'kept');
    cancelled(convo, { replyOnly: true });
    assert.ok(card(ids.helper), 'kept while only the reply stopped');
    cancelled(convo);
    assert.deepStrictEqual([document.querySelectorAll('.msg-permission').length, held(convo)], [0, []]);
  });

  test('a change already put back, raised by a helper, keeps its card too', () => {
    const convo = fresh();
    replying(convo);
    const put = request(convo, 'put-back', HELPER);
    put.request.put_back = { relative: 'notes.md', before: 'one', after: 'two' };
    chat.handlePermissionRequest(put, convo);
    chat.handlePermissionRequest(request(convo, 'put-lead'), convo);
    cancelled(convo, { replyOnly: true });
    assert.deepStrictEqual([!!card('put-back'), card('put-lead')], [true, null]);
  });

  test('in a conversation that isn\'t open, the helper\'s card still waits to be drawn and the lead\'s has ended', () => {
    const convo = fresh();
    fresh(FERN);
    const ids = cards(convo, 'away');
    assert.deepStrictEqual(held(convo), [ids.lead, ids.helper]);
    cancelled(convo, { replyOnly: true });
    assert.deepStrictEqual(held(convo), [ids.helper]);
    open(convo);
    chat.renderPendingPermissionCards(convo);
    assert.deepStrictEqual([!!card(ids.lead).querySelector('[data-perm-action]'), !!card(ids.helper).querySelector('[data-perm-action="allow"]')], [false, true]);
  });

  test('its turn\'s held result returns the composer to Send, and the note says who still works', () => {
    const convo = fresh();
    replying(convo, 'Starting Ash, then');
    changed(convo, [mate('t1', 'ash')], { replyStop: true });
    assert.deepStrictEqual(composer(), STOP);
    sendBtn().onclick();
    cancelled(convo, { replyOnly: true });
    assert.strictEqual(sendBtn().disabled, true, 'until its result arrives');
    feed(convo, sj.result({ text: '', isError: true }));
    assert.deepStrictEqual([composer(), sendBtn().title, sendBtn().disabled], [PLAIN, 'Send message', false]);
    assert.strictEqual(noteText(), 'Ash is still working. Your message goes to Wren.');
    assert.deepStrictEqual(said(), ['Working'], 'and its row carries on');
  });
});
