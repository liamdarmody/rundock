'use strict';
// Which connector a reply means when it says its agent couldn't use one, and
// when Claude Code's answer about it is dropped.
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
