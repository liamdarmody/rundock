'use strict';
// An agent's connectors, on the page as shipped.
//
// While the turn's message waits for them, the thinking line says "Getting
// ready". A reply that says its agent couldn't use one is shown without the
// marker that says so, and the server's answer draws a card, whose button
// signs in to the connector again. public/index.html is loaded in JSDOM with
// exactly its own scripts and driven through its own socket, as the server
// drives it.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { JSDOM } = require('jsdom');
const { showConnectorCards } = require('../../lib/agents/connector-cards.js');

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

// ── the card for a connector an agent couldn't use ──────────────────────────

const issue = (name, lapsed, { convo = CONVO, agent = 'wren' } = {}) => ({ type: 'system', subtype: 'connector_issue', name, lapsed, _agent: agent, _conversationId: convo });
const FERNMAIL = 'claude.ai Fernmail';
const lapsedFor = (x, agent = 'Wren') => [`${x} needs reconnecting`, `Its sign-in has lapsed, so ${agent} can't use it. Your conversation is safe. Reconnect, then resend your message.`, `Reconnect ${x}`, `Your browser opens so you can sign in to ${x}.`];
const LAPSED = lapsedFor('Fernmail');
const UNSURE = ["Wren couldn't reach Fernmail", "Rundock can't tell why. It may be a short fault at Fernmail, so try again in a few minutes. If it keeps happening, check it in Connectors.", 'Open Connectors'];
const cardEls = (page) => [...page.w.document.querySelectorAll('#messages [data-connector]')];
const cards = (page) => cardEls(page).map((el) => [...el.querySelectorAll('.auth-error-title, .auth-error-body, button, .auth-error-foot')].map((part) => part.textContent));

test("the can't-tell card has its words, and its button opens Settings at Connectors", async (t) => {
  const page = await sent(t);
  page.deliver(issue(FERNMAIL, false));
  assert.deepStrictEqual(cards(page), [UNSURE]);
  const [card] = cardEls(page);
  assert.deepStrictEqual([card.className, card.querySelector('button').className], ['connector-unsure', 'auth-btn auth-btn-ghost']);
  card.querySelector('button').click();
  assert.ok(!page.w.document.getElementById('view-settings').classList.contains('hidden'));
  assert.strictEqual(page.w.document.querySelector('.settings-nav-item.active').dataset.settings, 'connectors');
});

test('a connector whose name holds HTML is named as text', async (t) => {
  const page = await sent(t);
  const name = '<img src=x onerror="window.pwned=1"><b>x</b>';
  for (const lapsed of [true, false]) {
    page.deliver(issue(name, lapsed));
    assert.ok(cards(page)[0][0].includes(name) && !cardEls(page)[0].querySelector('img, b'));
  }
});

test('a connector has one card, which takes the words of the newest answer', async (t) => {
  const page = await sent(t);
  page.deliver(issue(FERNMAIL, false));
  page.deliver(issue('notes', true));
  page.deliver(issue(FERNMAIL, false));
  assert.deepStrictEqual(cards(page).map((c) => c[0]), [UNSURE[0], 'notes needs reconnecting']);
  page.deliver(issue(FERNMAIL, true, { agent: 'ash' }));
  const changed = [lapsedFor('Fernmail', 'Ash'), lapsedFor('notes')];
  assert.deepStrictEqual(cards(page), changed);
  page.w.openConversation(OTHER);
  page.w.openConversation(CONVO);
  assert.deepStrictEqual(cards(page), changed, 'and still has when it is opened again');
});

// What the server sends for each reply's answer, given to the page as it is sent.
test('a card stays as it is when a later answer lists its connector as connected, or not at all', async (t) => {
  const page = await sent(t);
  const answers = (...servers) => {
    const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    proc.stdin = { write: (line) => { proc.asked = JSON.parse(line).request_id; return true; } };
    showConnectorCards({ process: proc, agentId: 'wren' }, `<!-- RUNDOCK:CONNECTOR_ISSUE name=${FERNMAIL} -->`, CONVO, (line) => page.deliver(JSON.parse(line)));
    proc.stdout.emit('data', JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: proc.asked, response: { mcpServers: servers } } }) + '\n');
  };
  answers({ name: FERNMAIL, status: 'needs-auth' });
  assert.deepStrictEqual(cards(page), [LAPSED]);
  answers({ name: FERNMAIL, status: 'connected' });
  assert.deepStrictEqual(cards(page), [LAPSED], 'connected');
  answers({ name: 'notes', status: 'failed' });
  assert.deepStrictEqual(cards(page), [LAPSED], 'not listed');
});

test('a card that arrives while another conversation is on screen is there when its own is opened', async (t) => {
  const page = await sent(t);
  page.w.startConversation('ash');
  page.deliver(issue(FERNMAIL, true));
  assert.deepStrictEqual(cards(page), [], 'not in the conversation on screen');
  page.w.openConversation(CONVO);
  assert.deepStrictEqual(cards(page), [LAPSED]);
});

// ── reconnecting one from its card ──────────────────────────────────────────

const BOTH = ["I've reconnected", 'Open the browser again'];
const statesFor = (x) => ({
  waiting: [`Waiting for ${x}`, `Your browser opens at ${x}'s sign-in. Finish there, then come back and press I've reconnected.`, ...BOTH],
  checking: [`Checking ${x}`, `Asking Claude Code whether ${x} is connected. This takes about 12 seconds.`, 'Checking'],
  reconnected: ['Reconnected', `${x} is connected again. Resend your message to carry on.`],
  notyet: [`${x} isn't connected yet`, "Claude Code still can't use it, so nothing has changed. Finish signing in, then press I've reconnected again.", ...BOTH],
  unchecked: [`Waiting for ${x}`, `Rundock couldn't check whether ${x} is connected. Wait a moment, then press I've reconnected again.`, ...BOTH],
  failed: ['Rundock could not open the sign-in', 'Something stopped it opening. Try again.', 'Try again'],
});
const STATES = statesFor('Fernmail');
// The page with a lapsed card, and the server answered for by hand: `asked`
// holds each request not yet answered.
async function lapsedPage(t, name = FERNMAIL) {
  const page = await sent(t);
  const asked = [];
  page.w.fetch = (url, init) => new Promise((resolve, reject) => asked.push({ url, method: init.method, body: JSON.parse(init.body), signal: init.signal, resolve, reject }));
  page.deliver(issue(name, true));
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  const press = (label) => cardEls(page)[0].querySelectorAll('button').forEach((b) => { if (b.textContent === label) b.click(); });
  const answer = async (body, ok = true) => {
    const { resolve, reject, signal, ...request } = asked.shift();
    if (body) resolve({ ok, json: async () => body }); else reject(new Error('no answer'));
    await settle();
    return request;
  };
  const leaveAndReturn = () => { page.w.openConversation(OTHER); page.w.openConversation(CONVO); };
  return { page, asked, press, answer, leaveAndReturn, now: () => cards(page)[0], card: () => cardEls(page)[0] };
}
const SIGN_IN = { url: '/api/connector/sign-in', method: 'POST', body: { conversation: CONVO, name: FERNMAIL } };
const CHECK = { ...SIGN_IN, url: '/api/connector/check' };

test('the card signs in, waits, checks and says it is connected again, each step in its own words', async (t) => {
  const { asked, press, answer, leaveAndReturn, now, card } = await lapsedPage(t);
  assert.deepStrictEqual([now(), card().className], [LAPSED, 'auth-error-card']);
  assert.deepStrictEqual(asked, [], 'nothing is asked for before a click');
  press('Reconnect Fernmail');
  assert.ok(card().querySelector('button').disabled, 'pressed once');
  assert.deepStrictEqual(await answer({ ok: true }), SIGN_IN);
  assert.deepStrictEqual(now(), STATES.waiting);
  assert.ok(card().querySelector('.auth-error-title .auth-pulse'));
  press('Open the browser again');
  assert.deepStrictEqual(await answer({ ok: true }), SIGN_IN);
  press("I've reconnected");
  const checking = () => {
    assert.deepStrictEqual(now(), STATES.checking);
    assert.ok(card().querySelector('button').disabled);
    assert.ok(card().querySelector('button .auth-pulse[aria-hidden="true"]'), 'its dot pulses while it checks');
  };
  checking();
  leaveAndReturn();
  checking();
  assert.deepStrictEqual(await answer({ result: 'connected' }), CHECK);
  assert.deepStrictEqual([now(), card().className], [STATES.reconnected, 'auth-error-card auth-ok']);
  leaveAndReturn();
  assert.deepStrictEqual(now(), STATES.reconnected);
});

test('a check that finds it still signed out, or that could not tell, says which and can be pressed again', async (t) => {
  const { press, answer, now } = await lapsedPage(t);
  press('Reconnect Fernmail');
  await answer({ ok: true });
  for (const [body, ok, state] of [
    [{ result: 'not-yet' }, true, 'notyet'], [{ result: 'unknown' }, true, 'unchecked'], [{}, true, 'unchecked'],
    [{ result: 'connected' }, false, 'unchecked'], [null, false, 'unchecked'], [{ result: 'connected' }, true, 'reconnected'],
  ]) {
    press("I've reconnected");
    await answer(body, ok);
    assert.deepStrictEqual(now(), STATES[state], JSON.stringify([body, ok]));
  }
});

test('a sign-in that could not be opened says so, and Try again opens it', async (t) => {
  const { press, answer, now, card } = await lapsedPage(t);
  press('Reconnect Fernmail');
  for (const [body, ok] of [[{ ok: false }, true], [{ ok: true }, false], [null, false]]) {
    await answer(body, ok);
    assert.deepStrictEqual([now(), card().className], [STATES.failed, 'auth-error-card auth-bad']);
    press('Try again');
  }
  await answer({ ok: true });
  assert.deepStrictEqual(now(), STATES.waiting);
});

const GOING = { ok: true, going: true };
const REFUSED = { ok: false };

test('a sign-in that fails once the card waits says so, also when its conversation is opened again', async (t) => {
  const { page, press, answer, now, leaveAndReturn } = await lapsedPage(t);
  press('Reconnect Fernmail');
  for (const away of [false, true]) {
    await answer(GOING);
    assert.deepStrictEqual(now(), STATES.waiting);
    if (away) page.w.openConversation(OTHER);
    assert.deepStrictEqual(await answer({ ok: false }), { ...SIGN_IN, url: '/api/connector/sign-in-ended' });
    if (away) { assert.deepStrictEqual(cards(page), []); page.w.openConversation(CONVO); }
    assert.deepStrictEqual(now(), STATES.failed);
    leaveAndReturn();
    assert.deepStrictEqual(now(), STATES.failed);
    press('Try again');
  }
});

test('the card still waits when its sign-in ends without failing, or nobody can say how it ended', async (t) => {
  const { asked, press, answer, now } = await lapsedPage(t);
  press('Reconnect Fernmail');
  for (const [body, ok] of [[{ ok: true }, true], [{ ok: false }, false], [null, false]]) {
    await answer(GOING);
    await answer(body, ok);
    assert.deepStrictEqual(now(), STATES.waiting, JSON.stringify([body, ok]));
    press('Open the browser again');
  }
  await answer({ ok: true });
  assert.deepStrictEqual(asked, [], 'one that is over is not asked about');
});

const ENDED = { ...SIGN_IN, url: '/api/connector/sign-in-ended' };
// The card with a sign-in still running, whose end is asked about.
async function runningPage(t) {
  const lapsed = await lapsedPage(t);
  lapsed.press('Reconnect Fernmail');
  await lapsed.answer(GOING);
  return lapsed;
}

for (const [body, state] of [
  [{ result: 'connected' }, 'reconnected'], [{ result: 'not-yet' }, 'failed'], [{ result: 'unknown' }, 'failed'], [null, 'failed'],
]) {
  test(`a sign-in that fails while the card is checked leaves it to the answer: ${body ? body.result : 'none'}`, async (t) => {
    const { asked, press, answer, now, leaveAndReturn } = await runningPage(t);
    press("I've reconnected");
    assert.deepStrictEqual(await answer({ ok: false }), ENDED);
    assert.deepStrictEqual(now(), STATES.checking);
    assert.deepStrictEqual(await answer(body), CHECK);
    assert.deepStrictEqual(now(), STATES[state]);
    leaveAndReturn();
    assert.deepStrictEqual([now(), asked], [STATES[state], []]);
  });
}

for (const [result, state] of [['not-yet', 'notyet'], ['unknown', 'unchecked']]) {
  test(`a sign-in that fails after a check that said ${result} says so, also when its conversation is opened again`, async (t) => {
    for (const away of [false, true]) {
      const { page, asked, press, answer, now } = await runningPage(t);
      press("I've reconnected");
      asked.push(asked.shift());
      await answer({ result });
      assert.deepStrictEqual(now(), STATES[state]);
      if (away) page.w.openConversation(OTHER);
      assert.deepStrictEqual(await answer({ ok: false }), ENDED);
      if (away) { assert.deepStrictEqual(cards(page), []); page.w.openConversation(CONVO); }
      assert.deepStrictEqual(now(), STATES.failed);
    }
  });
}

test('a card that says reconnected is not changed by a late failure, and waits to hear of none', async (t) => {
  const { page, asked, press, answer, now } = await runningPage(t);
  const { signal } = asked[0];
  press("I've reconnected");
  asked.push(asked.shift());
  await answer({ result: 'connected' });
  assert.ok(signal.aborted);
  page.deliver(issue(FERNMAIL, true));
  assert.deepStrictEqual(now(), LAPSED, 'a new lapse');
  await answer({ ok: false });
  assert.deepStrictEqual(now(), LAPSED);
});

test('opening the browser again is asked about anew, and only the latest sign-in can fail the card', async (t) => {
  const { asked, press, answer, now } = await runningPage(t);
  const { signal } = asked[0];
  press('Open the browser again');
  assert.ok(signal.aborted, 'the page no longer waits to hear of it from before');
  await answer({ ok: false });
  assert.deepStrictEqual(now(), STATES.waiting, 'an earlier one that failed');
  await answer(GOING);
  assert.deepStrictEqual(await answer({ ok: false }), ENDED);
  assert.deepStrictEqual(now(), STATES.failed, 'the one that answered');
  press('Try again');
  await answer(GOING);
  press('Open the browser again');
  asked.push(asked.shift());
  await answer({ ok: true });
  await answer({ ok: false });
  assert.deepStrictEqual(now(), STATES.waiting, 'an earlier one, after a later one opened');
});

test('a sign-in first answered once the card has moved on is still heard to fail', async (t) => {
  for (const end of [[REFUSED], [GOING, REFUSED]]) {
    const { press, answer, now, leaveAndReturn, asked } = await lapsedPage(t);
    press('Reconnect Fernmail');
    await answer({ ok: true });
    press('Open the browser again');
    leaveAndReturn();
    press("I've reconnected");
    asked.push(asked.shift());
    await answer({ result: 'not-yet' });
    for (const body of end) {
      assert.deepStrictEqual(now(), STATES.notyet);
      await answer(body);
    }
    assert.deepStrictEqual(now(), STATES.failed);
  }
});

test('deleting a conversation stops waiting to hear how its sign-in ends', async (t) => {
  const { page, asked } = await runningPage(t);
  page.w.deleteConversation(OTHER, { stopPropagation() {} });
  assert.ok(!asked[0].signal.aborted);
  page.w.deleteConversation(CONVO, { stopPropagation() {} });
  assert.ok(asked[0].signal.aborted);
});

test('a newer answer changes nothing until the connector has been reconnected, and then a lapse is a new one', async (t) => {
  const { page, press, answer, leaveAndReturn, now } = await lapsedPage(t);
  press('Reconnect Fernmail');
  await answer({ ok: true });
  const newer = (state) => {
    for (const lapsed of [true, false]) {
      page.deliver(issue(FERNMAIL, lapsed, { agent: 'ash' }));
      assert.deepStrictEqual(now(), STATES[state], `${state}, and a card that says lapsed: ${lapsed}`);
    }
    leaveAndReturn();
    assert.deepStrictEqual(now(), STATES[state]);
  };
  newer('waiting');
  press("I've reconnected");
  newer('checking');
  await answer({ result: 'not-yet' });
  newer('notyet');
  press("I've reconnected");
  await answer({ result: 'connected' });
  page.deliver(issue(FERNMAIL, true, { agent: 'ash' }));
  assert.deepStrictEqual(now(), lapsedFor('Fernmail', 'Ash'));
});

test('an answer that comes while another conversation is open, or after a later press, draws nothing out of place', async (t) => {
  const { page, press, answer, leaveAndReturn, now } = await lapsedPage(t);
  press('Reconnect Fernmail');
  page.w.openConversation(OTHER);
  await answer({ ok: true });
  assert.deepStrictEqual(cards(page), []);
  page.w.openConversation(CONVO);
  assert.deepStrictEqual(now(), STATES.waiting);
  press('Open the browser again');
  leaveAndReturn();
  press("I've reconnected");
  await answer({ ok: true });
  assert.deepStrictEqual(now(), STATES.checking, 'the sign-in asked for before it');
  await answer({ result: 'connected' });
  assert.deepStrictEqual(now(), STATES.reconnected);
});

test('a name that holds HTML is text in every step', async (t) => {
  const name = '<img src=x onerror="window.pwned=1"><b>x</b>';
  const { page, press, answer, now, card } = await lapsedPage(t, name);
  const states = statesFor(name);
  const shows = (words) => {
    assert.deepStrictEqual(now(), words);
    assert.ok(!card().querySelector('img, b') && !page.w.pwned);
  };
  shows(lapsedFor(name));
  press(`Reconnect ${name}`);
  await answer(null);
  shows(states.failed);
  press('Try again');
  await answer({ ok: true });
  shows(states.waiting);
  for (const [result, state] of [['not-yet', 'notyet'], ['unknown', 'unchecked'], ['connected', 'reconnected']]) {
    press("I've reconnected");
    shows(states.checking);
    await answer({ result });
    shows(states[state]);
  }
});

const text = (page) => page.w.document.getElementById('messages').textContent;
const SAID = `I couldn't look. <!-- RUNDOCK:CONNECTOR_ISSUE name=${FERNMAIL} -->`;
const history = (convo, messages) => ({ type: 'session_history', conversationId: convo, messages, totalCount: messages.length, hasMore: false });

for (const when of ['before it is opened', 'while its history is on its way', 'after it was left with its history on its way']) {
  test(`a card for a saved conversation that arrives ${when} follows the history, and the marker is not shown`, async (t) => {
    const page = await loadPage(t);
    page.deliver({ type: 'conversations', lastActiveConversationId: CONVO,
      conversations: [CONVO, OTHER].map((id) => ({ id, agentId: 'wren', title: id, status: 'active', sessionId: `s-${id}` })) });
    if (when.startsWith('before')) page.deliver(issue(FERNMAIL, true, { convo: OTHER }));
    page.w.openConversation(OTHER);
    if (when.startsWith('after')) page.w.openConversation(CONVO);
    if (!when.startsWith('before')) page.deliver(issue(FERNMAIL, true, { convo: OTHER }));
    page.deliver(history(OTHER, [{ role: 'user', content: 'Look it up' }, { role: 'agent', agentId: 'wren', content: SAID }]));
    page.w.openConversation(OTHER);
    for (const again of [false, true]) {
      if (again) { page.w.openConversation(CONVO); page.w.openConversation(OTHER); }
      assert.match(text(page), /Look it up[\s\S]*I couldn't look\.[\s\S]*Fernmail needs reconnecting/);
      assert.ok(!page.w.document.getElementById('messages').innerHTML.includes('CONNECTOR_ISSUE'));
      assert.deepStrictEqual(cards(page), [LAPSED]);
    }
    page.deliver(history(OTHER, [{ role: 'user', content: 'Much earlier' }]));
    assert.match(text(page), /Much earlier[\s\S]*Look it up/, 'earlier messages still load above it');
  });
}

for (const [what, said] of [['', SAID], [' it never finished', SAID.replace(' -->', '')]]) {
  test(`a reply is shown without the marker${what}, live and when its conversation is opened again`, async (t) => {
    const page = await sent(t);
    const noMarker = (when) => {
      assert.match(text(page), /I couldn't look\./, when);
      assert.ok(!page.w.document.getElementById('messages').innerHTML.includes('CONNECTOR_ISSUE') && !text(page).includes('Fernmail'), when);
    };
    page.deliver({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: said } }, ...MINE });
    noMarker('as it is written');
    page.deliver({ type: 'result', subtype: 'success', result: said, ...MINE });
    page.deliver({ type: 'system', subtype: 'done', code: 0, ...MINE });
    noMarker('once it is over');
    assert.ok(!page.w.document.getElementById('convo-list').innerHTML.includes('CONNECTOR_ISSUE'), 'nor in the list');
    page.w.openConversation(OTHER);
    page.w.openConversation(CONVO);
    noMarker('opened again');
    page.deliver(history(OTHER, [{ role: 'user', content: 'Look it up' }, { role: 'agent', agentId: 'wren', content: said }]));
    page.w.openConversation(OTHER);
    noMarker('from its history');
  });
}
