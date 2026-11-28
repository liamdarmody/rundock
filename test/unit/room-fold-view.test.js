'use strict';
// A FINISHED BATCH OF HELPERS, ON THE PAGE.
//
// Once every row of a batch has ended, its panel folds in place to one line,
// the title's words then how the batch ended, with Show, which opens the rest
// of the panel and reads Hide. Each finished row has Details: what its helper
// reported, as text, how long it worked and the tokens its runtime counted.
// The batch is kept in the conversation where its panel sat, so a reopened
// conversation draws it folded again.
//
// Measured on the document through the real reducer, the effect executors and
// the message cases cut from app.js, and the real view functions, the pattern
// of room-panel-view.test.js. formatMd stands in for a Markdown renderer that
// turns marks into markup, so a report drawn through one shows.
const { test, describe, before, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const sj = require('../fixtures/stream-json.js');

const ROOT = path.join(__dirname, '..', '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const CONVERSATIONS = fs.readFileSync(path.join(ROOT, 'public', 'views', 'conversations.js'), 'utf8');
const PANEL = path.join(ROOT, 'public', 'room-panel.js');
const WORDS = path.join(ROOT, 'public', 'room-words.js');

const PID = 'p-wren';
const LIVE = { isActive: true, viewingChat: true, convoExists: true, convoInWorkspace: true, delegationTriggered: false };
const WREN = { id: 'wren', displayName: 'Wren', colour: '#2f7d5b', icon: 'W', type: 'specialist' };
const ASH = { id: 'ash', displayName: 'Ash', colour: '#7a4bd1', icon: 'A', type: 'specialist' };
const ROWAN = { id: 'example-research-lead', displayName: 'Rowan', colour: '#b0632a', icon: 'R', type: 'specialist' };
const FERN = { id: 'fern', displayName: 'Fern', colour: '#2a6fb0', icon: 'F', type: 'specialist' };
const REPORT = 'Three notes cover it.\n\n<img src=x onerror="window.pwned=1">\n**bold** and [a](javascript:alert(1))';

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
let states = {};
let sent = [];
let tree = new Map();

before(() => {
  const dom = new JSDOM('<!doctype html><html><body><div id="messages"></div><div id="chat-status"></div>'
    + '<textarea id="msg-input" placeholder="Message Wren..."></textarea><button id="send-btn" title="Send message"></button>'
    + '<div id="composer-notice" aria-live="polite"></div><span id="chat-agent-label"></span><span id="chat-agent-avatar"></span>'
    + '<input id="chat-title-input"><div id="chat-title"></div><div id="convo-list"></div></body></html>');
  global.window = dom.window;
  global.document = dom.window.document;
  dom.window.Element.prototype.scrollIntoView = function () {};
  global.esc = (t) => { const d = document.createElement('div'); d.textContent = String(t); return d.innerHTML; };
  global.escAttr = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  global.formatMd = (t) => String(t).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  global.userScrolledUp = false;
  global.renderConvoList = () => {};
  global.tryMessageAnchor = () => {};
  global.setActiveAgentPill = () => {};
  global.agents = [WREN, ASH, ROWAN, FERN];
  global.RundockChatMarkup = require(path.join(ROOT, 'public', 'chat-markup.js'));
  global.RundockMarkers = require(path.join(ROOT, 'public', 'markers.js'));
  global.RundockPermissions = require(path.join(ROOT, 'public', 'permissions.js'));
  // Each page module is loaded only where it exists, so a page without one
  // fails a test on its assertion rather than in this hook.
  if (fs.existsSync(WORDS)) global.RundockRoomWords = require(WORDS);
  if (fs.existsSync(PANEL)) global.RundockRoomPanel = require(PANEL);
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
  global.addSystemMsgToConvo = () => {};
  global.treePathOf = (recorded) => tree.get(recorded) || null;
  global.openWorkspaceFilePath = () => {};
  cs = require(path.join(ROOT, 'public', 'conversation-state.js'));
  global.RundockConversationState = cs;
  global.getConvoState = (id) => states[id] || (states[id] = Object.assign(cs.createState(), { currentStreamingMsg: null }));
  chat = require(path.join(ROOT, 'public', 'views', 'chat.js'));
  Object.assign(global, chat);
  Object.assign(global, require(path.join(ROOT, 'public', 'views', 'composer.js')));
  chat.cardArming.ms = 0;
  const table = new Function(`${cut('const EFFECT_EXECUTORS = {', '\n};', 'EFFECT_EXECUTORS')} return EFFECT_EXECUTORS;`)();
  executeEffects = new Function('EFFECT_EXECUTORS', `${cut('function executeEffects(convoId, effects) {', '\n}', 'executeEffects()')} return executeEffects;`)(table);
});

beforeEach(() => {
  document.getElementById('messages').replaceChildren();
  const note = document.getElementById('helpers-note');
  if (note) note.remove();
  states = {};
  global.convoState = states;
  sent = [];
  tree = new Map();
  delete window.pwned;
  global.ws = { readyState: 1, send: (s) => sent.push(JSON.parse(s)) };
  global.conversations = [];
  global.activeConversation = null;
});
afterEach(() => {
  for (const s of Object.values(states)) if (s.processingTimeout) clearInterval(s.processingTimeout);
});

// Each test's conversation is its own, so no room outlives its test.
let seq = 0;
function fresh(agent = WREN) {
  const id = `c-fold-${++seq}`;
  const convo = { id, agentId: agent.id, agent, title: agent.displayName, messages: [{ role: 'user', content: 'hello' }] };
  global.conversations.push(convo);
  global.activeConversation = convo;
  global.getConvoState(id).activeProcessId = PID;
  return id;
}
function feed(convo, message) {
  const r = cs.reduce(global.getConvoState(convo), { _conversationId: convo, ...message }, LIVE);
  states[convo] = r.state;
  executeEffects(convo, r.effects);
}
function handle(d) {
  if (d.type === 'helpers_changed') {
    const body = cut("case 'helpers_changed':", 'break;', 'the helpers_changed case');
    return new Function('d', 'convoId', `switch (d.type) { ${body} }`)(d, d._conversationId);
  }
  return feed(d._conversationId, d);
}
function changed(convo, rows, most = {}, leadId = 'wren') {
  handle({ type: 'helpers_changed', _conversationId: convo, agentId: leadId, helpers: rows, most });
}
const row = (toolUseId, agent, kind, extra = {}) => ({
  toolUseId, agent, kind, task: kind === 'codex' ? null : `Look into ${agent}`, state: 'running', step: null, batch: 'b1', file: null, lead: 'wren', ...extra,
});
const mate = (id, agent, extra) => row(id, agent, 'teammate', extra);
const helper = (id, type, extra) => row(id, type, 'builtin', extra);
const codex = (id, nick, extra) => row(id, nick, 'codex', { role: null, capped: false, firstBatch: false, lead: 'fern', ...extra });
// What an ended row carries.
const left = (extra = {}) => ({ state: 'completed', report: 'Found it.', durationMs: 70000, tokens: 12410, ...extra });
const done = (extra) => left(extra);
const stopped = (extra) => left({ state: 'killed', report: null, tokens: null, ...extra });

function lead(convo, text) {
  feed(convo, sj.contentBlockStartText());
  feed(convo, sj.textDelta(text));
  feed(convo, sj.result({ text }));
}
function one(rootEl, selector, label) {
  const found = rootEl.querySelector(selector);
  assert.ok(found, `${label} is drawn`);
  return found;
}
const panels = () => [...document.querySelectorAll('#messages > .room-panel')];
function panel(batch = 'b1') {
  const found = panels().find((p) => p.getAttribute('data-batch') === batch);
  assert.ok(found, `a panel for batch ${batch}`);
  return found;
}
const shown = (node) => { for (let n = node; n && n.id !== 'messages'; n = n.parentElement) if (n.hidden) return false; return true; };
const fold = (p = panel()) => one(p, '.room-fold', 'the fold line');
const show = (p = panel()) => one(p, '.room-show', 'Show');
const rowEls = (p = panel()) => [...one(p, '.room-rows', 'the rows').children];
const details = (rowEl) => one(rowEl, '.room-details', 'Details');
const buttonState = (b) => [b.textContent, b.type, b.getAttribute('aria-expanded'), b.getAttribute('aria-label')];

// ── Details ────────────────────────────────────────────────────────────────

describe('a finished row\'s Details', () => {
  test('Details is a closed button named for its row, for a teammate, a helper outside the team and a Codex helper', () => {
    const convo = fresh();
    lead(convo, 'Three at once.');
    changed(convo, [mate('t1', 'example-research-lead', done()), helper('t2', 'Explore', done()), codex('f1', 'rates', done({ lead: 'wren' }))], { b1: 3 });
    show().onclick();
    assert.deepStrictEqual(rowEls().map((r) => buttonState(details(r))), [
      ['Details', 'button', 'false', 'Details for Rowan'],
      ['Details', 'button', 'false', 'Details for Search helper'],
      ['Details', 'button', 'false', 'Details for rates'],
    ]);
  });

  test('a click opens Details in place under its row and a second click closes it, and the row keeps its element through a change', () => {
    const convo = fresh();
    lead(convo, 'One helper.');
    const rows = [mate('t1', 'example-research-lead', done())];
    changed(convo, rows, { b1: 1 });
    show().onclick();
    const before = rowEls()[0];
    const detail = one(before, '.room-detail', 'its detail');
    assert.ok(!shown(detail), 'closed at first');
    details(before).onclick();
    assert.deepStrictEqual([details(before).getAttribute('aria-expanded'), shown(detail)], ['true', true]);
    changed(convo, rows, { b1: 1 });
    assert.strictEqual(rowEls()[0], before, 'the same row element');
    assert.ok(shown(one(rowEls()[0], '.room-detail', 'its detail')), 'still open');
    details(before).onclick();
    assert.deepStrictEqual([details(before).getAttribute('aria-expanded'), shown(detail)], ['false', false]);
  });

  test('opened, it shows the report, then the time, then the tokens its runtime counted', () => {
    const convo = fresh();
    lead(convo, 'Two at once.');
    changed(convo, [helper('t1', 'Explore', done({ report: 'Found it in the second file.' })), codex('f1', 'rates', done({ report: 'Flat.', durationMs: 4000, tokens: 8200, lead: 'wren' }))], { b1: 2 });
    show().onclick();
    const parts = rowEls().map((r) => { const d = one(r, '.room-detail', 'its detail'); return [...d.children].map((c) => [c.className, c.textContent]); });
    assert.deepStrictEqual(parts, [
      [['room-report', 'Found it in the second file.'], ['room-worked', 'Worked 1 min 10 s'], ['room-tokens', 'Tokens as Claude Code reported them: 12,410 in all.']],
      [['room-report', 'Flat.'], ['room-worked', 'Worked 4 s'], ['room-tokens', 'Tokens as Codex reported them: 8,200 in all.']],
    ]);
  });

  test('a part with no value is left out, and a missing token count is never shown as 0', () => {
    const convo = fresh();
    lead(convo, 'Three at once.');
    changed(convo, [
      helper('t1', 'Explore', done({ tokens: null })),
      helper('t2', 'Plan', done({ report: null, tokens: null, durationMs: 4000 })),
      helper('t3', 'web-fetch', done({ durationMs: null, tokens: 12410 })),
    ], { b1: 3 });
    show().onclick();
    const kinds = rowEls().map((r) => [...one(r, '.room-detail', 'its detail').children].map((c) => c.className));
    assert.deepStrictEqual(kinds, [['room-report', 'room-worked'], ['room-worked'], ['room-report', 'room-tokens']]);
    assert.ok(!rowEls().some((r) => /\b0 in all/.test(r.textContent)), 'no count of 0');
  });

  test('a row with no report, no time and no tokens has no Details, beside a row that has', () => {
    const convo = fresh();
    lead(convo, 'Two at once.');
    changed(convo, [helper('t1', 'Explore', done({ report: null, durationMs: null, tokens: null })), helper('t2', 'Plan', done())], { b1: 2 });
    show().onclick();
    assert.deepStrictEqual(rowEls().map((r) => !!r.querySelector('.room-details')), [false, true]);
  });

  test('a capped row has no Details though it carries values, beside a finished row that has', () => {
    const convo = fresh();
    lead(convo, 'Two at once.');
    changed(convo, [helper('t1', 'Explore', left({ state: 'killed', capped: true })), helper('t2', 'Plan', done())], { b1: 1 });
    show().onclick();
    assert.deepStrictEqual(rowEls().map((r) => [r.getAttribute('data-state'), !!r.querySelector('.room-details')]), [['capped', false], ['completed', true]]);
  });

  test('a row that still runs has no Details, beside a finished row that has', () => {
    const convo = fresh();
    lead(convo, 'Two at once.');
    changed(convo, [helper('t1', 'Explore', { report: 'So far.' }), helper('t2', 'Plan', done())], { b1: 2 });
    assert.deepStrictEqual(rowEls().map((r) => !!r.querySelector('.room-details')), [false, true]);
  });

  test('a report holding Markdown, a link and markup is drawn as text, in a pre-wrap block with no child elements', () => {
    const convo = fresh();
    lead(convo, 'One helper.');
    changed(convo, [helper('t1', 'Explore', done({ report: REPORT }))], { b1: 1 });
    show().onclick();
    details(rowEls()[0]).onclick();
    const report = one(rowEls()[0], '.room-report', 'the report');
    assert.strictEqual(report.textContent, REPORT, 'exactly as the lead received it');
    assert.strictEqual(report.children.length, 0, 'no elements of its own');
    assert.strictEqual(window.pwned, undefined, 'nothing in it ran');
  });
});

// ── The fold ───────────────────────────────────────────────────────────────

const FOLDS = [
  ['two teammates finished', WREN, [mate('t1', 'ash', done()), mate('t2', 'example-research-lead', done())], 'Wren started 2 teammates. Both have finished.'],
  ['four teammates finished', WREN, [1, 2, 3, 4].map((i) => mate(`t${i}`, 'ash', done())), 'Wren started 4 teammates. All 4 have finished.'],
  ['four teammates, one stopped', WREN, [mate('t1', 'ash', done()), mate('t2', 'ash', stopped()), mate('t3', 'ash', done()), mate('t4', 'ash', done())], 'Wren started 4 teammates. 3 finished, 1 stopped.'],
  ['two teammates, one stopped', WREN, [mate('t1', 'ash', stopped()), mate('t2', 'example-research-lead', done())], 'Wren started 2 teammates. 1 finished, 1 stopped.'],
  ['two teammates, both stopped', WREN, [mate('t1', 'ash', stopped()), mate('t2', 'example-research-lead', stopped({ state: 'failed' }))], 'Wren started 2 teammates. Both stopped.'],
  ['four teammates, all stopped', WREN, [1, 2, 3, 4].map((i) => mate(`t${i}`, 'ash', stopped())), 'Wren started 4 teammates. All 4 stopped.'],
  ['two teammates and a helper finished', WREN, [mate('t1', 'ash', done()), mate('t2', 'example-research-lead', done()), helper('t3', 'Explore', done())], 'Wren started 2 teammates and a helper. All 3 have finished.'],
  ['two helpers on Codex finished', FERN, [codex('f1', 'rates', done()), codex('f2', 'deck', done())], 'Fern started 2 helpers. Both have finished.'],
  ['one teammate finished', WREN, [mate('t1', 'example-research-lead', done())], 'Wren started Rowan. Rowan has finished.'],
  ['one teammate stopped', WREN, [mate('t1', 'example-research-lead', stopped())], 'Wren started Rowan. Rowan stopped.'],
  ['one helper finished', WREN, [helper('t1', 'Explore', done())], 'Wren started a helper. The helper has finished.'],
  ['one helper stopped', WREN, [helper('t1', 'Explore', stopped())], 'Wren started a helper. The helper stopped.'],
  ['a capped helper counts as stopped', WREN, [...[1, 2, 3, 4, 5].map((i) => helper(`t${i}`, 'Explore', done())), helper('t6', 'Explore', stopped({ capped: true }))], 'Wren started 6 helpers. 5 finished, 1 stopped.'],
];
for (const [what, by, rows, line] of FOLDS) {
  test(`a finished batch folds to one line, ${what}: "${line}", with a closed Show and nothing else shown`, () => {
    const convo = fresh(by);
    lead(convo, 'Working.');
    changed(convo, rows.map((r) => ({ ...r, state: 'running', report: undefined, durationMs: undefined, tokens: undefined })), { b1: rows.length }, by.id);
    changed(convo, rows, { b1: rows.length }, by.id);
    const p = panel();
    assert.strictEqual(fold(p).textContent, line);
    assert.ok(shown(fold(p)), 'the line is shown');
    assert.ok(!shown(one(p, '.room-title', 'the title')), 'the title is not');
    assert.deepStrictEqual(buttonState(show(p)).slice(0, 3), ['Show', 'button', 'false']);
    assert.deepStrictEqual(['.room-rate', '.room-rows'].map((s) => shown(one(p, s, s))), [false, false], 'the rest is not shown');
    assert.ok(!p.querySelector('.room-stop, .room-stop-all'), 'no Stop, no Stop all');
  });
}

test('Show opens the panel to its rate line and rows and reads Hide, and Hide closes it again', () => {
  const convo = fresh();
  lead(convo, 'Working.');
  changed(convo, [mate('t1', 'ash'), mate('t2', 'example-research-lead')], { b1: 2 });
  const said = one(panel(), '.room-rate', 'the rate line').textContent;
  assert.ok(said, 'the rate line reads while they work');
  changed(convo, [mate('t1', 'ash', done()), mate('t2', 'example-research-lead', done())], { b1: 2 });
  show().onclick();
  assert.deepStrictEqual(buttonState(show()).slice(0, 3), ['Hide', 'button', 'true']);
  assert.ok(shown(one(panel(), '.room-rate', 'the rate line')) && shown(one(panel(), '.room-rows', 'the rows')), 'the rate line and the rows show');
  assert.strictEqual(one(panel(), '.room-rate', 'the rate line').textContent, said, 'the rate line as it last read');
  assert.deepStrictEqual(rowEls().map((r) => one(r, '.room-state', 'its state').textContent), ['Done', 'Done']);
  assert.ok(!panel().querySelector('.room-stop, .room-stop-all'), 'no Stop, no Stop all');
  show().onclick();
  assert.deepStrictEqual([...buttonState(show()).slice(0, 3), shown(one(panel(), '.room-rows', 'the rows'))], ['Show', 'button', 'false', false]);
});

test('opened, a finished row links its file from the tree and a batch marked first shows its Codex notice, closed neither shows', () => {
  const convo = fresh(FERN);
  lead(convo, 'Two helpers.');
  const rows = [codex('f1', 'rates', done({ firstBatch: true, file: 'out/report.md' })), codex('f2', 'deck', done())];
  changed(convo, rows, { b1: 2 }, 'fern');
  tree = new Map([['out/report.md', 'out/report.md']]);
  changed(convo, rows, { b1: 2 }, 'fern');
  const notice = one(panel(), '.room-notice', 'the notice');
  assert.ok(!shown(notice), 'closed, no notice');
  show().onclick();
  assert.ok(shown(notice) && /^Fern started 2 helpers\. Codex starts helpers straight away/.test(notice.textContent), 'opened, the notice');
  const file = one(rowEls()[0], '.room-file', 'the file link');
  assert.deepStrictEqual([file.textContent, shown(file)], ['report.md', true]);
});

test('while any row runs the panel stays open with no fold, and a finished batch beside it is folded', () => {
  const convo = fresh();
  lead(convo, 'First batch.');
  const first = [mate('t1', 'ash', done()), mate('t2', 'example-research-lead', done())];
  changed(convo, first, { b1: 2 });
  lead(convo, 'Second batch.');
  changed(convo, [...first, helper('t3', 'Explore', { batch: 'b2' }), helper('t4', 'Plan', { batch: 'b2', state: 'completed', report: 'x' })], { b1: 2, b2: 1 });
  assert.ok(shown(fold(panel('b1'))) && !shown(one(panel('b1'), '.room-rows', 'b1 rows')), 'b1 is folded');
  assert.ok(!shown(fold(panel('b2'))) && !shown(show(panel('b2'))) && shown(one(panel('b2'), '.room-title', 'b2 title')), 'b2 is open with its title and no Show');
  assert.ok(shown(one(panel('b2'), '.room-rows', 'b2 rows')) && shown(one(panel('b2'), '.room-stop-all', 'Stop all')), 'its rows and Stop all show');
});

test('a folded panel stays folded, and one opened stays open, when a later batch\'s panel is drawn and the later one runs', () => {
  const convo = fresh();
  lead(convo, 'First batch.');
  const first = [mate('t1', 'ash', done()), mate('t2', 'example-research-lead', done())];
  changed(convo, first, { b1: 2 });
  lead(convo, 'Second batch.');
  changed(convo, [...first, helper('t3', 'Explore', done({ batch: 'b2' }))], { b1: 2, b2: 1 });
  assert.deepStrictEqual([shown(fold(panel('b1'))), shown(one(panel('b1'), '.room-rows', 'b1 rows'))], [true, false], 'b1 stays folded');
  show(panel('b1')).onclick();
  lead(convo, 'Third batch.');
  changed(convo, [...first, helper('t3', 'Explore', done({ batch: 'b2' })), helper('t4', 'Plan', { batch: 'b3' })], { b1: 2, b2: 1, b3: 1 });
  assert.deepStrictEqual([shown(fold(panel('b1'))), shown(one(panel('b1'), '.room-rows', 'b1 rows')), show(panel('b1')).textContent], [true, true, 'Hide'], 'b1 stays opened');
  assert.deepStrictEqual([shown(fold(panel('b2'))), shown(one(panel('b2'), '.room-rows', 'b2 rows'))], [true, false], 'b2 stays folded');
  assert.ok(!shown(fold(panel('b3'))) && shown(one(panel('b3'), '.room-rows', 'b3 rows')), 'b3 runs, open');
});

// ── The batch in the conversation, and both replays ────────────────────────

const AWAY = { ...LIVE, isActive: false, viewingChat: false };
function feedAway(convo, message) {
  const r = cs.reduce(global.getConvoState(convo), { _conversationId: convo, ...message }, AWAY);
  states[convo] = r.state;
  executeEffects(convo, r.effects);
}
const convoOf = (id) => global.conversations.find((c) => c.id === id);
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
// A conversation whose history has not been loaded, opened.
function reloaded(agent = WREN) {
  const id = fresh(agent);
  Object.assign(convoOf(id), { messages: [], persisted: true });
  return id;
}
function history(id, messages) {
  chat.renderSessionHistory({ conversationId: id, messages, hasMore: false, totalCount: messages.length });
}
const asked = (content) => ({ role: 'user', content });
const said = (content, agentId = 'wren') => ({ role: 'assistant', content, agentId, timestamp: '2026-01-01T10:00:00.000Z' });
const kept = (agent, kind, extra = {}) => ({
  agent, kind, role: null, task: kind === 'codex' ? null : `Look into ${agent}`, state: 'completed', file: null,
  report: 'Found it.', durationMs: 70000, tokens: 12410, capped: false, firstBatch: false, ...extra,
});
const record = (batch, rows, extra = {}) => ({
  role: 'system', content: '', agentId: 'wren', type: 'helpers', helpers: { batch, runtime: 'claude', most: 2, rows }, timestamp: '2026-01-01T10:01:00.000Z', ...extra,
});
// The thread on screen, in order: each agent message by its words, each panel
// by its batch and fold line, each other line by its class and words.
function thread() {
  return [...document.querySelectorAll('#messages > *')].filter((n) => n.id !== 'history-divider' && n.id !== 'thinking-indicator').map((n) => {
    if (n.classList.contains('room-panel')) return [n.getAttribute('data-batch'), shown(fold(n)) ? fold(n).textContent : `live: ${one(n, '.room-title', 'the title').textContent}`];
    if (n.classList.contains('msg')) return one(n, '.msg-bubble', 'the bubble').textContent.trim();
    return [n.className, n.textContent];
  });
}
const keptIn = (id) => convoOf(id).messages.map((m) => (m.type === 'helpers' ? ['helpers', m.helpers.batch] : m.content));
const BOTH = 'Wren started 2 teammates. Both have finished.';
const closed = (p) => { assert.deepStrictEqual([...buttonState(show(p)).slice(0, 3), shown(one(p, '.room-rows', 'the rows'))], ['Show', 'button', 'false', false], 'closed'); };
const two = (extra = () => ({})) => [mate('t1', 'ash', extra()), mate('t2', 'example-research-lead', extra())];

test('history draws a batch folded and closed where its record is, with Show and each row\'s Details', () => {
  const convo = reloaded();
  history(convo, [asked('Go'), said('Starting two.'), record('b1', [kept('ash', 'teammate'), kept('example-research-lead', 'teammate', { file: 'out/report.md' })]), said('Both back.')]);
  assert.deepStrictEqual(thread(), ['Go', 'Starting two.', ['b1', BOTH], 'Both back.']);
  closed(panel());
  show().onclick();
  assert.deepStrictEqual(rowEls().map((r) => buttonState(details(r))), [['Details', 'button', 'false', 'Details for Ash'], ['Details', 'button', 'false', 'Details for Rowan']]);
  details(rowEls()[1]).onclick();
  assert.deepStrictEqual([...one(rowEls()[1], '.room-detail', 'its detail').children].map((c) => c.textContent), ['Found it.', 'Worked 1 min 10 s', 'Tokens as Claude Code reported them: 12,410 in all.']);
  assert.ok(one(panel(), '.room-rate', 'the rate line').textContent.startsWith('Ash and Rowan work at the same time'), 'the rate line, from its most at once');
  assert.ok(!panel().querySelector('.room-stop, .room-stop-all'), 'no Stop, no Stop all');
});

test('history draws a Codex batch with its notice, its roles and its tokens as Codex reported them', () => {
  const convo = reloaded(FERN);
  history(convo, [asked('Go'), said('Two helpers.', 'fern'), record('turn-1', [kept('rates', 'codex', { role: 'reviewer', tokens: 8200, firstBatch: true }), kept('deck', 'codex')],
    { agentId: 'fern', helpers: { batch: 'turn-1', runtime: 'codex', most: 2, rows: [kept('rates', 'codex', { role: 'reviewer', tokens: 8200, firstBatch: true }), kept('deck', 'codex')] } })]);
  assert.deepStrictEqual(thread(), ['Go', 'Two helpers.', ['turn-1', 'Fern started 2 helpers. Both have finished.']]);
  const p = panel('turn-1');
  show(p).onclick();
  assert.ok(shown(one(p, '.room-notice', 'the notice')), 'the notice');
  assert.deepStrictEqual([one(rowEls(p)[0], '.room-role', 'the role').textContent, one(rowEls(p)[0], '.room-tokens', 'its tokens').textContent],
    ['reviewer', 'Tokens as Codex reported them: 8,200 in all.']);
});

test('history keeps each record with the conversation, so switching away and back draws the same fold in the same place, and no empty line', () => {
  const convo = reloaded();
  history(convo, [asked('Go'), said('Starting two.'), record('b1', [kept('ash', 'teammate'), kept('example-research-lead', 'teammate')]), said('Both back.')]);
  const before = thread();
  show().onclick();
  const away = fresh(FERN);
  open(away);
  open(convo);
  assert.deepStrictEqual(thread(), before);
  assert.deepStrictEqual(thread(), ['Go', 'Starting two.', ['b1', BOTH], 'Both back.']);
  closed(panel());
  assert.strictEqual(document.querySelectorAll('#messages > .msg-system').length, 0, 'no empty line');
  assert.ok(!panel().classList.contains('history-msg') && document.querySelectorAll('#messages > .history-msg').length === 3, 'the panel is as it was, its messages from history');
});

test('a batch that folds while its lead is still writing is kept directly after that message, and coming back draws the same fold', () => {
  const convo = fresh();
  feed(convo, sj.contentBlockStartText());
  feed(convo, sj.textDelta('Starting two.'));
  changed(convo, two(), { b1: 2 });
  assert.deepStrictEqual(keptIn(convo), ['hello'], 'a running batch is not kept');
  changed(convo, two(() => done({ report: 'Early.' })), { b1: 2 });
  feed(convo, sj.result({ text: 'Starting two.' }));
  assert.deepStrictEqual(keptIn(convo), ['hello', 'Starting two.', ['helpers', 'b1']]);
  changed(convo, two(() => done({ report: 'Found it.' })), { b1: 2 });
  lead(convo, 'Both back.');
  assert.deepStrictEqual(keptIn(convo), ['hello', 'Starting two.', ['helpers', 'b1'], 'Both back.'], 'kept once');
  const held = convoOf(convo).messages[2];
  assert.deepStrictEqual([held.role, held.content, held.agentId, Object.keys(held.helpers), held.helpers.rows[0]],
    ['system', '', 'wren', ['batch', 'runtime', 'most', 'rows'], kept('ash', 'teammate', { role: null, capped: null, firstBatch: null })], 'the rows as they last were');
  open(fresh(FERN));
  open(convo);
  assert.deepStrictEqual(thread(), ['hello', 'Starting two.', ['b1', BOTH], 'Both back.']);
  closed(panel());
  assert.strictEqual(document.querySelectorAll('#messages > .msg-system').length, 0, 'no empty line');
});

test('a batch that folds after later replies is kept after the message it started from, and a batch running beside it is drawn live there', () => {
  const convo = fresh();
  lead(convo, 'Starting two.');
  changed(convo, two(), { b1: 2 });
  lead(convo, 'And one more.');
  changed(convo, [...two(), helper('t3', 'Explore', { batch: 'b2' })], { b1: 2, b2: 1 });
  lead(convo, 'Waiting.');
  changed(convo, [...two(done), helper('t3', 'Explore', { batch: 'b2' })], { b1: 2, b2: 1 });
  assert.deepStrictEqual(keptIn(convo), ['hello', 'Starting two.', ['helpers', 'b1'], 'And one more.', 'Waiting.']);
  open(fresh(FERN));
  open(convo);
  assert.deepStrictEqual(thread(), ['hello', 'Starting two.', ['b1', BOTH], 'And one more.', ['b2', 'live: Wren started a helper'], 'Waiting.']);
});

test('a batch that folds while its conversation is off screen is kept, and drawn when it is opened', () => {
  const convo = fresh();
  lead(convo, 'Starting two.');
  changed(convo, two(), { b1: 2 });
  open(fresh(FERN));
  changed(convo, two(done), { b1: 2 });
  feedAway(convo, sj.contentBlockStartText());
  feedAway(convo, sj.textDelta('Both back.'));
  feedAway(convo, sj.result({ text: 'Both back.' }));
  assert.deepStrictEqual(keptIn(convo), ['hello', 'Starting two.', ['helpers', 'b1'], 'Both back.']);
  open(convo);
  assert.deepStrictEqual(thread(), ['hello', 'Starting two.', ['b1', BOTH], 'Both back.']);
});

test('a batch started before its lead has said anything is kept after its first message, and two under one message are kept in order', () => {
  const convo = fresh();
  changed(convo, two(done), { b1: 2 });
  assert.deepStrictEqual(keptIn(convo), ['hello']);
  changed(convo, [...two(done), helper('t3', 'Explore', done({ batch: 'b2' }))], { b1: 2, b2: 1 });
  lead(convo, 'All back.');
  assert.deepStrictEqual(keptIn(convo), ['hello', 'All back.', ['helpers', 'b1'], ['helpers', 'b2']]);
});

test('a reload mid-batch draws the live panel, which is kept after the message it sits under once it folds', () => {
  const convo = reloaded();
  const proc = (helpers) => [{ conversationId: convo, processId: PID, agentId: 'wren', idle: false, responseText: '', delegation: null, replying: false, most: { b1: 2 }, helpers }];
  global.handleActiveProcesses(proc(two()));
  history(convo, [asked('Go'), said('Starting two.')]);
  assert.deepStrictEqual(thread().filter(Array.isArray), [['b1', 'live: Wren started 2 teammates']], 'live, with no fold');
  changed(convo, two(), { b1: 2 });
  lead(convo, 'Still waiting.');
  changed(convo, two(done), { b1: 2 });
  assert.deepStrictEqual(keptIn(convo), ['Go', 'Starting two.', ['helpers', 'b1'], 'Still waiting.']);
});

test('a reload after the batch ended draws the fold from its record, with no live panel beside it, whether or not the process still lists its rows', () => {
  const rows = [kept('ash', 'teammate'), kept('example-research-lead', 'teammate')];
  const replayed = [asked('Go'), said('Starting two.'), record('b1', rows), said('Both back.')];
  const proc = (id, helpers) => [{ conversationId: id, processId: PID, agentId: 'wren', idle: true, responseText: '', delegation: null, replying: false, most: { b1: 2 }, helpers }];
  const expected = ['Go', 'Starting two.', ['b1', BOTH], 'Both back.'];
  const gone = reloaded();
  history(gone, replayed);
  assert.deepStrictEqual(thread(), expected, 'its process gone');
  document.getElementById('messages').replaceChildren();
  const before = reloaded();
  global.handleActiveProcesses(proc(before, two(done)));
  history(before, replayed);
  assert.deepStrictEqual(thread(), expected, 'its rows listed before its history');
  document.getElementById('messages').replaceChildren();
  const after = reloaded();
  history(after, replayed);
  global.handleActiveProcesses(proc(after, two(done)));
  assert.deepStrictEqual(thread(), expected, 'its rows listed after its history');
  assert.strictEqual(convoOf(after).messages.filter((m) => m.type === 'helpers').length, 1, 'kept once');
});

test('a record holding the wrong types draws only what it can, one whose rows are not a list draws nothing, and the messages around them are drawn', () => {
  const convo = reloaded();
  const odd = { agent: 7, kind: 'boss', role: {}, task: ['x'], state: 'running', file: 3, report: { a: 1 }, durationMs: '4', tokens: -2, capped: 'yes', firstBatch: 1 };
  history(convo, [
    said('One.'), record('b1', 'none'), record('b2', null), { ...record('b3', []), helpers: null }, record('b4', [null, 7]), said('Two.'),
    { ...record('b5', []), helpers: { batch: { x: 1 }, runtime: 4, most: 'many', rows: [odd, kept('Explore', 'builtin', { report: REPORT })] } }, said('Three.'),
  ]);
  assert.deepStrictEqual(thread().map((t) => (Array.isArray(t) ? t[1] : t)), ['One.', 'Two.', 'Wren started 2 helpers. 1 finished, 1 stopped.', 'Three.']);
  const [p] = panels();
  show(p).onclick();
  assert.deepStrictEqual(rowEls(p).map((r) => [one(r, '.room-name', 'its name').textContent, one(r, '.room-task', 'its task').textContent, one(r, '.room-state', 'its state').textContent, !!r.querySelector('.room-details')]),
    [['Helper', '', 'Stopped before finishing', false], ['Search helper', 'Look into Explore', 'Done', true]]);
  assert.deepStrictEqual([one(p, '.room-report', 'the report').textContent, p.querySelectorAll('img, a, strong').length], [REPORT, 0]);
});

test('a conversation\'s count on the agent profile leaves a kept batch out', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="view-profile"><div id="profile-content"></div></div></body></html>', { runScripts: 'dangerously' });
  const w = dom.window;
  try {
    for (const f of [['schedule-days.js'], ['routine-editor-model.js'], ['skills-model.js'], ['routines-model.js'], ['views', 'routines.js'], ['views', 'profile.js']]) w.eval(fs.readFileSync(path.join(ROOT, 'public', ...f), 'utf8'));
    Object.assign(w, {
      agents: [{ id: 'wren', displayName: 'Wren', role: 'Lead', colour: '#888888', icon: 'W', status: 'onTeam', runtime: 'claude', model: 'sonnet', routines: [] }],
      skills: [], esc: (s) => String(s == null ? '' : s), formatTimeAgo: () => 'a while ago', getGuide: () => ({ id: 'doc', displayName: 'Guide' }),
      ws: { send: () => {} }, setNavState: () => {}, showView: () => {}, closeFindBar: () => {},
      conversations: [{ id: 'c1', agentId: 'wren', title: 'Helped', messages: [asked('Go'), said('Starting.'), record('b1', [kept('ash', 'teammate')])] }],
    });
    w.showProfile('wren');
    assert.strictEqual(w.document.querySelector('.profile-existing-meta').textContent, '2 messages');
  } finally { dom.window.close(); }
});
