'use strict';
// THE LINES ABOUT A LEAD'S HELPERS, ON THE PAGE.
//
// A helper that failed and a lead that ended with helpers running are drawn as
// the notice a stopped delegate is; a file two helpers edited has a caution
// notice of its own. Each is drawn live, when its conversation is opened again
// and in the history after a reload, with every part set as text.
//
// Measured on the document through the real reducer, the dispatch and the
// executors cut from app.js, and the real view functions, the pattern of
// delegate-stopped-view.test.js. The words are the server's own builders'.
const { test, describe, before, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const sj = require('../fixtures/stream-json.js');
const stoppedLine = require('../../lib/delegation/stopped-line.js');
const { rules } = require('../helpers/contrast.js');

const ROOT = path.join(__dirname, '..', '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const cs = require(path.join(ROOT, 'public', 'conversation-state.js'));

const WREN = { id: 'wren', displayName: 'Wren', colour: '#2f7d5b', icon: 'W', type: 'specialist' };
const HOSTILE = '<img src=x onerror="window.pwned=1">';
const SHELL = "Edits made by shell commands aren't checked.";
const CONVO = 'c-lines';

// The server's own words, its builder asserted before it is called.
function words(name, args) {
  assert.strictEqual(typeof stoppedLine[name], 'function', `stopped-line.js exports ${name}`);
  return stoppedLine[name](args);
}
const failure = (name = 'Ash', error = 'out of memory') => words('helperStoppedLineText', { name, runtime: 'claude', error });
const leadEnded = () => words('leadEndedLineText', { names: ['Ash', 'Rowan'], lead: 'Wren', reason: 'exit code 1' });
const overlap = (file = 'Acme-Proposal-Draft.md', names = ['Ash', 'Rowan']) => words('overlapLineText', names.map((name, i) => ({ name, files: new Map([[file, i + 1]]) })));

function cut(start, end, label) {
  const at = APP.indexOf(start);
  assert.ok(at > -1, `${label} found in app.js`);
  const stop = APP.indexOf(end, at);
  assert.ok(stop > -1, `${label} ends in app.js`);
  return APP.slice(at, stop + end.length);
}

let chat;
let convos;
let executeEffects;
let handle;
let states = {};

before(() => {
  const dom = new JSDOM('<!doctype html><html><body><div id="messages"></div><div id="chat-status"></div><textarea id="msg-input"></textarea>'
    + '<button id="send-btn"></button><span id="chat-agent-label"></span><span id="chat-agent-avatar"></span><div id="composer-notice"></div>'
    + '<div id="chat-convo-status"><span class="state-label"></span><span class="action-label"></span></div>'
    + '<input id="chat-title-input"><div id="chat-title"></div><div id="convo-list"></div></body></html>');
  global.window = dom.window;
  global.document = dom.window.document;
  dom.window.Element.prototype.scrollIntoView = function () {};
  global.esc = (t) => { const d = document.createElement('div'); d.textContent = String(t); return d.innerHTML; };
  global.escAttr = global.esc;
  global.formatMd = (t) => global.esc(t);
  global.stripMd = (t) => String(t);
  global.userScrolledUp = false;
  global.createHistoryDivider = () => document.createElement('hr');
  for (const name of ['renderConvoList', 'tryMessageAnchor', 'setActiveAgentPill', 'renderPendingPermissionCards', 'updateUnreadBadge', 'updateWorkingBadge', 'persistConversation', 'openWorkspaceFilePath']) global[name] = () => {};
  global.formatTimeAgo = () => 'just now';
  global.agentLastActivity = {};
  global.workingConvos = new Set();
  global.currentView = 'chat';
  global.workspaceMode = 'code';
  global.serverPlatform = 'darwin';
  global.agents = [WREN];
  global.WebSocket = { OPEN: 1 };
  global.ws = { readyState: 1, send() {} };
  global.unread = { markMessage() {}, markPermission() {}, resolvePermission() {} };
  global.pendingPermissions = new Map();
  global.pendingPermissionsByConvo = new Map();
  global.RundockChatMarkup = require(path.join(ROOT, 'public', 'chat-markup.js'));
  global.RundockMarkers = require(path.join(ROOT, 'public', 'markers.js'));
  global.RundockPermissions = require(path.join(ROOT, 'public', 'permissions.js'));
  global.RundockRoomWords = require(path.join(ROOT, 'public', 'room-words.js'));
  global.RundockConversationState = cs;
  global.stripRundockMarkers = (t) => global.RundockMarkers.stripMarkers(String(t || ''));
  global.restoredActiveAgentId = require(path.join(ROOT, 'public', 'delegation-restore.js')).restoredActiveAgentId;
  global.getConvoState = (id) => states[id] || (states[id] = Object.assign(cs.createState(), { currentStreamingMsg: null }));
  chat = require(path.join(ROOT, 'public', 'views', 'chat.js'));
  Object.assign(global, chat);
  Object.assign(global, require(path.join(ROOT, 'public', 'views', 'composer.js')));
  convos = require(path.join(ROOT, 'public', 'views', 'conversations.js'));
  /* eslint-disable no-new-func */
  for (const name of ['addDelegateStoppedToConvo', 'addOverlapToConvo']) {
    global[name] = APP.includes(`function ${name}(`) ? new Function(`${cut(`function ${name}(`, '\n}', `${name}()`)} return ${name};`)() : undefined;
  }
  const table = new Function(`${cut('const EFFECT_EXECUTORS = {', '\n};', 'EFFECT_EXECUTORS')} return EFFECT_EXECUTORS;`)();
  executeEffects = new Function('EFFECT_EXECUTORS', `${cut('function executeEffects(convoId, effects) {', '\n}', 'executeEffects()')} return executeEffects;`)(table);
  const replies = new Function(`${cut('const EXTENSIONS_PAGE_REPLIES = new Set(', ']);', 'EXTENSIONS_PAGE_REPLIES')} return EXTENSIONS_PAGE_REPLIES;`)();
  handle = (d) => new Function('EXTENSIONS_PAGE_REPLIES', 'RundockConversationState', 'convoState', 'getConvoState', 'executeEffects',
    `${cut('function handle(d) {', '\n}', 'handle()')} return handle;`)(replies, cs, states, global.getConvoState, executeEffects)(d);
  /* eslint-enable no-new-func */
});

let convo;
let other;
beforeEach(() => {
  messagesEl().replaceChildren();
  states = {};
  delete window.pwned;
  convo = { id: CONVO, agentId: 'wren', agent: WREN, title: 'Wren', status: 'active', messages: [{ role: 'user', content: 'draft both' }] };
  other = { id: 'c-other', agentId: 'wren', agent: WREN, title: 'Other', status: 'active', messages: [{ role: 'user', content: 'hello' }] };
  global.conversations = [convo, other];
  global.activeConversation = convo;
});
afterEach(() => {
  for (const s of Object.values(states)) if (s.processingTimeout) clearInterval(s.processingTimeout);
});

const messagesEl = () => document.getElementById('messages');
const notices = () => [...messagesEl().querySelectorAll('.msg-stopped')];
const overlaps = () => [...messagesEl().querySelectorAll('.msg-overlap')];
const line = (subtype, content, extra) => ({ type: 'system', subtype, _conversationId: CONVO, content, ...extra });
function overlapBuilder() {
  assert.strictEqual(typeof chat.buildOverlapNotice, 'function', 'the view builds the overlap notice');
  return chat.buildOverlapNotice;
}
// A line by the server, live: the page's dispatch, its reducer and executors.
function live(type, content) {
  handle(line(type === 'overlap' ? 'room_overlap' : 'delegate_stopped', content));
}
// The same line where a conversation is opened again from what the page kept.
function reopened(type, content) {
  convo.messages.push({ role: 'system', type, content });
  convos.replayConversationInto(messagesEl(), convo);
}
// And in the history after a reload.
function reloaded(type, content) {
  convo.messages = [];
  chat.renderSessionHistory({ conversationId: CONVO, hasMore: false, totalCount: 2, messages: [
    { role: 'user', content: 'draft both' }, { role: 'system', type, content, agentId: null },
  ] });
}
const WAYS = [['live', live], ['opened again', reopened], ['in the history', reloaded]];
// The line drawn each way, from a page that holds nothing of the way before.
function eachWay(type, content, check) {
  for (const [way, draw] of WAYS) {
    messagesEl().replaceChildren();
    convo.messages = [{ role: 'user', content: 'draft both' }];
    draw(type, content);
    check(way);
  }
}

// What is drawn says the words it was given, and made nothing of its markup.
function drawnAsText(notice, text, way) {
  assert.ok(notice, `${way}: a notice is drawn`);
  assert.strictEqual(messagesEl().querySelector('img'), null, `${way}: no image is made`);
  assert.strictEqual(window.pwned, undefined, `${way}: nothing ran`);
  assert.strictEqual([...notice.children].filter((el) => el.tagName !== 'svg').map((el) => el.textContent).filter(Boolean).join('|'), text, way);
}

describe('a helper that failed', () => {
  test('markup in a failure line', () => {
    const content = failure(`Ash ${HOSTILE}`, `bad ${HOSTILE} path`);
    const [title, body] = content.split('\n');
    eachWay('delegation', content, (way) => {
      assert.strictEqual(notices().length, 1, `${way}: one notice`);
      drawnAsText(notices()[0], `${title}|${body}`, way);
      assert.ok(notices()[0].querySelector('.stopped-title').textContent.includes(HOSTILE), `${way}: the name as characters`);
      assert.ok(notices()[0].querySelector('.stopped-reason').textContent.includes(`bad ${HOSTILE} path`), `${way}: the error as characters`);
    });
  });

  test('a failure line is drawn as a stopped delegate\'s notice is, with its title and its reason', () => {
    live('delegation', failure());
    const [n] = notices();
    assert.deepStrictEqual([n.getAttribute('role'), n.classList.contains('msg-overlap')], ['status', false]);
    assert.strictEqual(n.querySelector('.stopped-title').textContent, 'Ash stopped before finishing');
    assert.strictEqual(n.querySelector('.stopped-reason').textContent, 'Claude Code reported an error for Ash: out of memory. Anything Ash changed before stopping is still in your workspace.');
    assert.strictEqual(n.querySelector('.stopped-detail'), null);
  });

  test('a long error wraps inside the notice', () => {
    live('delegation', failure('Ash', `${'x'.repeat(900)} end`));
    assert.ok(notices()[0].querySelector('.stopped-reason').textContent.includes(`${'x'.repeat(900)} end`), 'the whole error');
    const sheet = rules('public/styles/components/room-panel.css');
    for (const selector of ['.stopped-title', '.stopped-reason']) {
      assert.ok(sheet.get(selector), `room-panel.css has a ${selector} rule`);
      assert.strictEqual(sheet.get(selector).get('overflow-wrap'), 'anywhere', selector);
    }
  });
});

describe('a lead that ended with helpers running', () => {
  test('is drawn as the notice\'s title alone', () => {
    const content = leadEnded();
    eachWay('delegation', content, (way) => {
      assert.strictEqual(notices().length, 1, `${way}: one notice`);
      drawnAsText(notices()[0], content, way);
      assert.strictEqual(notices()[0].querySelector('.stopped-title').textContent, "Ash and Rowan stopped before finishing, because Wren's session ended (exit code 1). Anything they changed before stopping is still in your workspace.");
      assert.strictEqual(notices()[0].querySelector('.stopped-detail'), null);
    });
    // Its empty second line takes no room of its own.
    const empty = rules('public/styles/components/room-panel.css').get('.stopped-reason:empty');
    assert.ok(empty, 'room-panel.css has a .stopped-reason:empty rule');
    assert.strictEqual(empty.get('display'), 'none');
  });
});

describe('the notice for a file two helpers edited', () => {
  test('is a status with a hidden caution icon, its sentences and what isn\'t checked', () => {
    const n = overlapBuilder()(overlap());
    assert.strictEqual(n.tagName, 'DIV');
    assert.deepStrictEqual([...n.classList], ['msg-stopped', 'msg-overlap']);
    assert.strictEqual(n.getAttribute('role'), 'status');
    const svg = n.querySelector('svg');
    assert.ok(svg, 'an icon');
    assert.strictEqual(svg.getAttribute('aria-hidden'), 'true');
    assert.strictEqual(svg.querySelectorAll('circle').length, 0, 'not the stopped notice\'s');
    assert.strictEqual(svg.querySelectorAll('path').length, 3, 'a warning triangle');
    assert.strictEqual(n.querySelector('.overlap-text').textContent, "Ash and Rowan both edited Acme-Proposal-Draft.md, so one may have overwritten the other's changes.");
    assert.strictEqual(n.querySelector('.overlap-more').textContent, SHELL);
  });

  test('keeps every sentence, and only its own last one apart', () => {
    const several = words('overlapLineText', [
      { name: 'Ash', files: new Map([[`${SHELL}.md`, 1], ['B.md', 2]]) },
      { name: 'Rowan', files: new Map([[`${SHELL}.md`, 3]]) },
      { name: 'Helper', files: new Map([['B.md', 4]]) },
    ]);
    const n = overlapBuilder()(several);
    assert.strictEqual(n.querySelector('.overlap-text').textContent, several.slice(0, -SHELL.length - 1));
    assert.strictEqual(n.querySelector('.overlap-more').textContent, SHELL);
    const bare = overlapBuilder()('Words with no such ending.');
    assert.strictEqual(bare.querySelector('.overlap-text').textContent, 'Words with no such ending.');
    assert.strictEqual(bare.querySelector('.overlap-more'), null);
    assert.strictEqual(overlapBuilder()(undefined).querySelector('.overlap-text').textContent, '', 'no words');
  });

  test('a path, a name or an error holding markup draws as those characters', () => {
    const content = overlap(`docs/${HOSTILE}.md`, [`Ash ${HOSTILE}`, 'Rowan']);
    eachWay('overlap', content, (way) => {
      assert.strictEqual(overlaps().length, 1, `${way}: one notice`);
      drawnAsText(overlaps()[0], `${content.slice(0, -SHELL.length - 1)}|${SHELL}`, way);
      assert.ok(overlaps()[0].querySelector('.overlap-text').textContent.includes(`docs/${HOSTILE}.md`), way);
    });
  });

  test('a long path wraps inside the notice, whole, with no sideways scroll', () => {
    const file = `${'a/'.repeat(400)}${'b'.repeat(300)}.md`;
    const n = overlapBuilder()(overlap(file));
    assert.ok(n.querySelector('.overlap-text').textContent.includes(file), 'the whole path');
    const sheet = rules('public/styles/components/room-panel.css');
    for (const selector of ['.overlap-text', '.overlap-more']) assert.ok(sheet.get(selector), `room-panel.css has a ${selector} rule`);
    assert.strictEqual(sheet.get('.overlap-text').get('overflow-wrap'), 'anywhere');
    for (const prop of ['white-space', 'overflow-x', 'overflow']) assert.strictEqual(sheet.get('.overlap-text').get(prop), undefined, prop);
    assert.match(rules('public/styles/views/chat.css').get('.msg-stopped').get('grid-template-columns'), /minmax\(0, 1fr\)$/, 'in a column that can be narrower than its words');
  });

  test('is drawn once for the conversation on screen, kept with it, and drawn again on coming back', () => {
    live('overlap', overlap());
    assert.strictEqual(overlaps().length, 1);
    assert.deepStrictEqual(convo.messages.slice(1), [{ role: 'system', type: 'overlap', content: overlap() }]);
    messagesEl().replaceChildren();
    convos.replayConversationInto(messagesEl(), convo);
    assert.strictEqual(overlaps().length, 1, 'drawn again from what was kept');
    assert.strictEqual(messagesEl().querySelectorAll('.msg-system').length, 0, 'and not as a plain line');
  });

  test('for another conversation is kept with that one, and with none whose history isn\'t loaded', () => {
    global.activeConversation = other;
    live('overlap', overlap());
    assert.strictEqual(overlaps().length, 0, 'not drawn here');
    assert.strictEqual(other.messages.length, 1, 'nothing kept with the one on screen');
    assert.deepStrictEqual(convo.messages.slice(1).map((m) => m.type), ['overlap'], 'kept with its own');
    convo.messages = [];
    live('overlap', overlap());
    assert.deepStrictEqual(convo.messages, [], 'the history brings it');
  });

  test('the history after a reload keeps its words unchanged, draws it as history, and again on coming back', () => {
    const content = overlap('notes/<!-- RUNDOCK:COMPLETE -->.md');
    reloaded('overlap', content);
    assert.strictEqual(overlaps().length, 1);
    assert.ok(overlaps()[0].classList.contains('history-msg'), 'drawn as history');
    assert.deepStrictEqual(convo.messages.filter((m) => m.type === 'overlap').map((m) => [m.role, m.content]), [['system', content]], 'kept with its words unchanged');
    messagesEl().replaceChildren();
    convos.replayConversationInto(messagesEl(), convo);
    assert.strictEqual(overlaps().length, 1);
    assert.ok(overlaps()[0].querySelector('.overlap-text').textContent.includes('<!-- RUNDOCK:COMPLETE -->'));
  });
});

describe('what an agent prints', () => {
  // Its own words, streamed and finished, through the reducer and executors.
  function reply(text) {
    const ctx = { isActive: true, viewingChat: true, convoExists: true, convoInWorkspace: true, delegationTriggered: false };
    for (const m of [sj.contentBlockStartText(), sj.textDelta(text), sj.result({ text })]) {
      const r = cs.reduce(global.getConvoState(CONVO), { _conversationId: CONVO, ...m }, ctx);
      states[CONVO] = r.state;
      executeEffects(CONVO, r.effects);
    }
  }

  test('a line that reads like either is drawn as part of its reply, never as a notice', () => {
    for (const [type, text] of [['delegation', failure()], ['delegation', leadEnded()], ['overlap', overlap()]]) {
      messagesEl().replaceChildren();
      states = {};
      reply(`All done.\n${text}`);
      const bubbles = [...messagesEl().querySelectorAll('.msg-agent')];
      assert.strictEqual(bubbles.length, 1, 'one reply');
      assert.ok(bubbles[0].textContent.includes(text.split('\n')[0]), 'holding the words');
      assert.strictEqual(notices().length, 0, 'and no notice');
      // The server's own words, beside it, are one.
      live(type, text);
      assert.strictEqual(notices().length, 1, 'the server\'s line is a notice');
      assert.strictEqual(messagesEl().querySelectorAll('.msg-agent').length, 1);
    }
  });

  test('a message shaped like the server\'s, with a process id, draws nothing and keeps nothing', () => {
    for (const pid of ['p1', null]) {
      handle(line('room_overlap', overlap(), { _processId: pid }));
      assert.deepStrictEqual([notices().length, convo.messages.length], [0, 1], `process id ${JSON.stringify(pid)}`);
    }
    live('overlap', overlap());
    assert.deepStrictEqual([overlaps().length, convo.messages.length], [1, 2], 'the server\'s own does both');
  });
});
