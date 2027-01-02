'use strict';
// Which connector a reply means when it says its agent couldn't use one, when
// Claude Code's answer about it is dropped, and which of two answers counts.
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const config = require('../../lib/config.js');
const wait = require('../../lib/runtime/connector-wait.js');
const { cardsFor, showConnectorCards } = require('../../lib/agents/connector-cards.js');

const shipped = wait.STATUS_LIMIT_MS;
const workspace = config.getWorkspace();
afterEach(() => { wait.STATUS_LIMIT_MS = shipped; config.setWorkspace(workspace); });

const listed = (...names) => names.map((name) => ({ name, status: 'needs-auth' }));
const LAPSED = [{ name: 'claude.ai Fernmail', lapsed: true }];

test('a connector is matched by any form of its name, and shown by the one Claude Code lists', () => {
  for (const name of ['Fernmail', 'claude.ai Fernmail', 'claude_ai_Fernmail', 'fernmail', 'Claude.AI FERNMAIL', 'CLAUDE_AI_fernmail']) {
    assert.deepStrictEqual(cardsFor([name], listed('notes', 'claude.ai Fernmail')), LAPSED, name);
  }
  assert.deepStrictEqual(cardsFor(['fern_mail_2'], listed('Fern.Mail 2')), [{ name: 'Fern.Mail 2', lapsed: true }]);
  assert.deepStrictEqual(cardsFor(['Fern', 'Fernmail2', 'mcp Fernmail'], listed('claude.ai Fernmail')), []);
  assert.deepStrictEqual(cardsFor(['Fernmail', 'claude_ai_Fernmail'], listed('claude.ai Fernmail')), LAPSED, 'named twice, shown once');
});

test('a name that two listed connectors match is shown for neither', () => {
  assert.deepStrictEqual(cardsFor(['Fernmail', 'notes'], listed('claude.ai Fernmail', 'fernmail', 'notes')), [{ name: 'notes', lapsed: true }]);
});

// A process that has listed the connector, and been asked about it again.
function asked() {
  const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
  const wrote = [];
  proc.stdin = { write: (line) => { wrote.push(JSON.parse(line)); return true; } };
  const answer = () => proc.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'control_response',
    response: { subtype: 'success', request_id: wrote.at(-1).request_id, response: { mcpServers: listed('claude.ai Fernmail') } } }) + '\n'));
  wait.waitForConnectors(proc);
  answer();
  const sent = [];
  const before = listeners(proc);
  showConnectorCards({ process: proc, agentId: 'helper' }, '<!-- RUNDOCK:CONNECTOR_ISSUE name=Fernmail -->', 'c1', (line) => sent.push(JSON.parse(line)));
  return { proc, answer, sent, before };
}
const listeners = (proc) => [proc.stdout, proc].map((e) => e.eventNames().map((name) => [name, e.listenerCount(name)]));
const CARD = { type: 'system', subtype: 'connector_issue', name: 'claude.ai Fernmail', lapsed: true, _agent: 'helper', _conversationId: 'c1' };

test('a card holds the listed name and which card it is, and is sent once', () => {
  const { proc, answer, sent, before } = asked();
  assert.deepStrictEqual(sent, [], 'not before the answer');
  answer();
  answer();
  proc.emit('exit', 0);
  assert.deepStrictEqual(sent, [CARD]);
  assert.deepStrictEqual(listeners(proc), before, 'and nothing is left listening');
});

test('an answer that comes after the workspace was switched is dropped', () => {
  const { answer, sent } = asked();
  config.setWorkspace('/ws/another');
  answer();
  assert.deepStrictEqual(sent, []);
});

test('the latest answer is used when none comes within 20 seconds', (t) => {
  assert.strictEqual(shipped, 20000);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sent } = asked();
  t.mock.timers.tick(19999);
  assert.deepStrictEqual(sent, []);
  t.mock.timers.tick(1);
  assert.deepStrictEqual(sent, [CARD]);
});

// Two replies, the older first, each about the connectors it names. `listed`
// is a process's answer, as [name, status] pairs, and `ended` is a process that
// ends without one. Each reply has its own process, which has listed nothing.
function replies(...named) {
  const sent = [];
  const about = named.map(({ names, convo = 'c1' }) => {
    const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    let id = '';
    proc.stdin = { write: (line) => { id = JSON.parse(line).request_id; return true; } };
    showConnectorCards({ process: proc, agentId: 'helper' }, names.map((name) => `<!-- RUNDOCK:CONNECTOR_ISSUE name=${name} -->`).join(' '), convo, (line) => sent.push(JSON.parse(line)));
    return {
      listed: (...servers) => proc.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'control_response',
        response: { subtype: 'success', request_id: id, response: { mcpServers: servers.map(([name, status]) => ({ name, status })) } } }) + '\n')),
      ended: () => proc.emit('exit', 0),
    };
  });
  return { about, cards: () => sent.map((m) => [m.name, m.lapsed]) };
}
const FERNMAIL = 'claude.ai Fernmail';

for (const [what, answer, given] of [
  ['gave a card', [[FERNMAIL, 'needs-auth']], [[FERNMAIL, true]]],
  ['found it connected', [[FERNMAIL, 'connected']], []],
  ['did not list it', [['notes', 'failed']], []],
  ['listed nothing', [], []],
]) {
  test(`an older reply's answer that comes after a newer one that ${what} changes nothing`, () => {
    const { about: [older, newer], cards } = replies({ names: ['Fernmail'] }, { names: ['claude_ai_Fernmail'] });
    newer.listed(...answer);
    assert.deepStrictEqual(cards(), given);
    older.listed([FERNMAIL, 'failed']);
    assert.deepStrictEqual(cards(), given);
  });
}

test('an older answer still counts for a connector the newer reply did not name, and in another conversation', () => {
  const { about: [elsewhere, older, newer], cards } = replies({ names: ['Fernmail'], convo: 'c2' }, { names: ['Fernmail', 'notes'] }, { names: ['Fernmail'] });
  newer.listed([FERNMAIL, 'needs-auth']);
  older.listed([FERNMAIL, 'failed'], ['notes', 'failed']);
  assert.deepStrictEqual(cards(), [[FERNMAIL, true], ['notes', false]]);
  elsewhere.listed([FERNMAIL, 'failed']);
  assert.deepStrictEqual(cards().slice(2), [[FERNMAIL, false]]);
});

test('a newer reply whose process never listed its connectors settles nothing', () => {
  const { about: [older, newer], cards } = replies({ names: ['Fernmail'] }, { names: ['Fernmail'] });
  newer.ended();
  older.listed([FERNMAIL, 'failed']);
  assert.deepStrictEqual(cards(), [[FERNMAIL, false]]);
});

test('an older reply that falls back on what its process listed before changes nothing after a newer answer', () => {
  const { proc, sent } = asked();
  const { about: [newer], cards } = replies({ names: ['Fernmail'] });
  newer.listed([FERNMAIL, 'failed']);
  assert.deepStrictEqual(cards(), [[FERNMAIL, false]]);
  proc.emit('exit', 0);
  assert.deepStrictEqual(sent, []);
});

test('answers that come in order each count', () => {
  const { about: [older, newer], cards } = replies({ names: ['Fernmail'] }, { names: ['Fernmail'] });
  older.listed([FERNMAIL, 'failed']);
  newer.listed([FERNMAIL, 'needs-auth']);
  assert.deepStrictEqual(cards(), [[FERNMAIL, false], [FERNMAIL, true]]);
});
