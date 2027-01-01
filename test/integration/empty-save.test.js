'use strict';
// An agent or skill save with nothing in it is refused, through the real
// server.
//
// THE DEFECT. Doc changes an agent or a skill by writing a save block in its
// reply, and the server writes the block's content when the turn ends. A reply
// cut short can hold a block with nothing in it, and that replaced the
// person's file with an empty one, or made a new empty file.
//
// WHAT IS ASSERTED, AND WHERE. On the files in the workspace, byte for byte,
// on the line each of two windows is sent, on the history a window is sent when
// it opens the conversation again, on the cards raised in a hand-off, and on
// the exact prompt the next turn is sent.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const h = require('../helpers/harness.js');
const fx = require('../fixtures/stream-json.js');
const { agentFile, standardTeam } = require('../helpers/workspace.js');

let client; // the window that sends every message
let other; // a second window, which only watches
before(async () => {
  await h.boot({ agents: standardTeam() });
  client = await h.connect();
  other = await h.connect();
});
after(async () => h.shutdown());

const claudePath = (...parts) => path.join(h.workspaceDir, '.claude', ...parts);
const KINDS = {
  agent: {
    marker: 'SAVE_AGENT', remove: 'DELETE_AGENT', file: (name) => claudePath('agents', `${name}.md`), root: (name) => claudePath('agents', `${name}.md`),
    body: (name, words) => agentFile({
      name, displayName: 'Helper', role: 'Example Role', description: 'An example agent',
      type: 'specialist', order: 30, reportsTo: 'chief-of-staff', body: words,
    }).trim(),
  },
  skill: {
    marker: 'SAVE_SKILL', remove: 'DELETE_SKILL', file: (name) => claudePath('skills', name, 'SKILL.md'), root: (name) => claudePath('skills', name),
    body: (name, words) => `---\nname: ${name}\ndescription: An example skill.\n---\n\n${words}`,
  },
};
// The body starts on the line after the opening marker, so an empty one is the
// opening marker, a line break, and the closing marker.
const NOTHING = { 'no content': '', 'only spaces, tabs and blank lines': '  \t\n\n \n', 'an empty code fence': '```markdown\n```\n' };
const save = (kind, name, body) => `<!-- RUNDOCK:${KINDS[kind].marker} name=${name} -->\n${body}<!-- /RUNDOCK:${KINDS[kind].marker} -->`;
const saveWhole = (kind, name, words) => save(kind, name, `${KINDS[kind].body(name, words)}\n`);
const remove = (kind, name) => `<!-- RUNDOCK:${KINDS[kind].remove} name=${name} -->`;
const line = (kind, name) => `The save of the ${kind} "${name}" had nothing in it, so nothing was saved and any file it already had is unchanged.`;
const failed = (kind, name) => `- Failed: save ${kind} "${name}", asked by Doc. ${line(kind, name)}`;
const note = (...lines) => `WHAT RUNDOCK DID WITH THE LAST REPLY:\n${lines.join('\n')}\n\n`;

function seed(kind, name) {
  fs.mkdirSync(path.dirname(KINDS[kind].file(name)), { recursive: true });
  fs.writeFileSync(KINDS[kind].file(name), KINDS[kind].body(name, 'Before.'));
  h.internal.invalidateAgentCache();
  return fs.readFileSync(KINDS[kind].file(name));
}
function clear(convoId, kind, ...names) {
  h.reapConvo(convoId);
  for (const name of names) fs.rmSync(KINDS[kind].root(name), { recursive: true, force: true });
  h.internal.invalidateAgentCache();
}

// One reply per step, each to the message that carries the step's token.
const replies = (agent, steps) => h.writeScenario(Object.entries(steps).map(([token, text]) => ({ match: { agent, promptIncludes: token }, turn: [{ text }] })));
async function chat(convoId, agent, content) {
  const since = client.messages.length;
  client.send({ type: 'chat', conversationId: convoId, agent, content });
  await client.waitFor((m) => m.type === 'result' && m._conversationId === convoId, { since, timeout: 8000, label: `the reply to "${content}"` });
}
// What a window was sent for the conversation's changes, once `n` have come.
const OUTCOMES = ['agent_saved', 'skill_saved', 'agent_deleted', 'skill_deleted', 'agent_error', 'skill_error'];
async function sent(convoId, n, from = client) {
  const mine = () => from.messages.filter((m) => OUTCOMES.includes(m.type) && m.conversationId === convoId);
  assert.ok(await h.waitUntil(() => mine().length >= n, { timeout: 8000 }), `${n} outcome(s) sent (got ${JSON.stringify(mine())})`);
  return mine();
}
const error = (kind, convoId, message) => ({ type: `${kind}_error`, message, conversationId: convoId });
// The lines about the team in the history a window is sent when it opens the
// conversation again. The server answers from its copy in memory when it has
// one, so that copy is dropped first and the answer comes from the stored file.
async function reopened(convoId, from) {
  h.internal.convoTranscripts.delete(convoId);
  const since = from.messages.length;
  from.send({ type: 'get_session_history', conversationId: convoId, sessionIds: [], limit: 200 });
  const { msg } = await from.waitFor((m) => m.type === 'session_history' && m.conversationId === convoId, { since, label: 'the history' });
  assert.ok(msg.messages.some((m) => m.role === 'user'), 'the history holds the conversation');
  return msg.messages.filter((m) => m.type === 'team').map((m) => m.content);
}
// Each window was sent exactly these refusals, and the history keeps exactly
// their lines. The history is asked for on the same socket, so anything sent
// before its answer has arrived by the time the window's messages are read.
async function toldAndKept(kind, convoId, lines) {
  for (const [label, window] of [['the window that sent the message', client], ['the other window', other]]) {
    await sent(convoId, lines.length, window);
    assert.deepStrictEqual(await reopened(convoId, window), lines, `${label}: the history keeps one line for each`);
    assert.deepStrictEqual(await sent(convoId, lines.length, window), lines.map((l) => error(kind, convoId, l)), `${label}: one line for each, to this conversation`);
  }
}
const promptWith = (token) => h.readPrompts().filter((p) => p.prompt.includes(token)).map((p) => p.prompt);

for (const kind of ['agent', 'skill']) {
  describe(`In a conversation with Doc, an empty ${kind} save`, () => {
    for (const [what, body] of Object.entries(NOTHING)) {
      test(`${what}: the file is as it was, and each window is told live and in the history`, async () => {
        const convoId = h.freshConvoId('empty');
        const before = seed(kind, 'helper');
        replies('rundock-guide', { 'EMPTY-ONE': `Updating it.\n${save(kind, 'helper', body)}` });
        try {
          await chat(convoId, 'rundock-guide', 'EMPTY-ONE update it');
          await toldAndKept(kind, convoId, [line(kind, 'helper')]);
          assert.deepStrictEqual(fs.readFileSync(KINDS[kind].file('helper')), before, 'the file is byte for byte as it was');
        } finally {
          clear(convoId, kind, 'helper');
        }
      });
    }

    test('for a name that does not exist creates nothing', async () => {
      const convoId = h.freshConvoId('new');
      replies('rundock-guide', { 'NEW-ONE': `Making it.\n${save(kind, 'helper', '')}` });
      try {
        await chat(convoId, 'rundock-guide', 'NEW-ONE make it');
        const told = await sent(convoId, 1);
        assert.strictEqual(fs.existsSync(KINDS[kind].root('helper')), false, 'no file, and no folder for one');
        assert.deepStrictEqual(told, [error(kind, convoId, line(kind, 'helper'))]);
      } finally {
        clear(convoId, kind, 'helper');
      }
    });

    test('does not stop the save with content after it in the same reply', async () => {
      const convoId = h.freshConvoId('both');
      const before = seed(kind, 'helper');
      replies('rundock-guide', { 'BOTH-ONE': `Two changes.\n${save(kind, 'helper', '')}\n${saveWhole(kind, 'notes', 'After.')}` });
      try {
        await chat(convoId, 'rundock-guide', 'BOTH-ONE change both');
        const told = await sent(convoId, 2);
        assert.deepStrictEqual(fs.readFileSync(KINDS[kind].file('helper')), before, 'the empty one changed nothing');
        assert.strictEqual(fs.readFileSync(KINDS[kind].file('notes'), 'utf-8'), KINDS[kind].body('notes', 'After.'), 'the other is written');
        assert.deepStrictEqual(told.map((m) => m.type), [`${kind}_error`, `${kind}_saved`]);
      } finally {
        clear(convoId, kind, 'helper', 'notes');
      }
    });

    test('the next message goes through as usual and tells the agent the save failed because it was empty', async () => {
      const convoId = h.freshConvoId('told');
      replies('rundock-guide', { 'TOLD-ONE': `Updated it.\n${save(kind, 'helper', '')}`, 'TOLD-TWO': 'I will write it again.' });
      try {
        await chat(convoId, 'rundock-guide', 'TOLD-ONE update it');
        await chat(convoId, 'rundock-guide', 'TOLD-TWO did it work?');
        assert.deepStrictEqual(promptWith('TOLD-TWO'), [`${note(failed(kind, 'helper'))}TOLD-TWO did it work?`]);
      } finally {
        clear(convoId, kind, 'helper');
        h.clearPrompts();
      }
    });

    // Rundock acts on a reply when its result arrives. One that never gets
    // there asked for nothing, so there is nothing to refuse or to tell.
    test('in a turn that dies before its result changes nothing, and nothing is sent or kept about it', async () => {
      const convoId = h.freshConvoId('died');
      const before = seed(kind, 'helper');
      const streamed = [fx.contentBlockStartText(), fx.textDelta(`Updating it.\n${save(kind, 'helper', '')}`)].map((e) => JSON.stringify(e)).join('\n');
      h.writeScenario([
        { match: { agent: 'rundock-guide', promptIncludes: 'DIED-ONE' }, crash: 1, crashTail: `${streamed}\n{"type":"stream_event"` },
        { match: { agent: 'rundock-guide', promptIncludes: 'DIED-TWO' }, turn: [{ text: 'Here again.' }] },
      ]);
      try {
        const since = client.messages.length;
        client.send({ type: 'chat', conversationId: convoId, agent: 'rundock-guide', content: 'DIED-ONE update it' });
        await client.waitFor((m) => m.type === 'stream_event' && m._conversationId === convoId && JSON.stringify(m).includes(`/RUNDOCK:${KINDS[kind].marker}`), { since, label: 'the whole save block' });
        const { msg: done } = await client.waitFor((m) => m.type === 'system' && m.subtype === 'done' && m._conversationId === convoId, { since, label: 'the end of the turn' });
        assert.strictEqual(done.code, 1, 'the runtime died');
        await h.delay(300);
        assert.deepStrictEqual(client.messages.filter((m) => m.type === 'result' && m._conversationId === convoId), [], 'with no result');
        assert.deepStrictEqual(fs.readFileSync(KINDS[kind].file('helper')), before, 'the file is byte for byte as it was');
        await toldAndKept(kind, convoId, []);
        await chat(convoId, 'rundock-guide', 'DIED-TWO are you there?');
        const [next] = promptWith('DIED-TWO');
        assert.ok(next && !next.includes('WHAT RUNDOCK DID'), `the next message says nothing of it (got ${JSON.stringify(next)})`);
      } finally {
        clear(convoId, kind, 'helper');
        h.clearPrompts();
      }
    });
  });
}

describe('An empty save refused for another reason keeps that reason\'s line', () => {
  test('another agent\'s save, Doc\'s own file, a platform agent, and an invalid name', async () => {
    const docConvo = h.freshConvoId('reasons');
    const otherConvo = h.freshConvoId('other');
    seed('agent', 'helper');
    fs.writeFileSync(KINDS.agent.file('helper'), KINDS.agent.body('helper', 'Before.').replace('type: specialist', 'type: platform'));
    h.internal.invalidateAgentCache();
    replies('rundock-guide', { 'REASONS-ONE': ['rundock-guide', 'helper', 'Bad_Name'].map((name) => save('agent', name, '')).join('\n') + save('skill', 'Bad_Name', '') });
    try {
      await chat(docConvo, 'rundock-guide', 'REASONS-ONE change them');
      const platform = (name) => `Doc asked to save the agent "${name}", but Doc's own file and platform agents cannot be changed from a reply, so nothing was saved.`;
      const invalid = (kind) => `Invalid ${kind} name. Use lowercase letters, numbers, and hyphens only.`;
      assert.deepStrictEqual((await sent(docConvo, 4)).map((m) => m.message), [platform('rundock-guide'), platform('helper'), invalid('agent'), invalid('skill')]);
      replies('content-lead', { 'OTHER-ONE': save('agent', 'notes', '') });
      await chat(otherConvo, 'content-lead', 'OTHER-ONE save it');
      const [refused] = await sent(otherConvo, 1);
      assert.match(refused.message, /asked to save the agent "notes", but only Doc can change the team/);
    } finally {
      clear(docConvo, 'agent', 'helper');
      h.reapConvo(otherConvo);
    }
  });
});

const isCard = (convoId) => (m) => m.type === 'control_request' && m._conversationId === convoId;
describe('In a hand-off, an empty save raises no card', () => {
  for (const kind of ['agent', 'skill']) {
    test(`${kind}: nothing is changed or made, each window is told, and so is the agent handed the conversation back`, async () => {
      const convoId = h.freshConvoId('handoff');
      const before = seed(kind, 'helper');
      h.writeScenario([
        { match: { agent: 'chief-of-staff', promptIncludes: 'HANDOFF-ASK' },
          turn: [{ agentTool: { subagent_type: 'rundock-guide', prompt: 'HANDOFF-BRIEF change the team' } }] },
        { match: { agent: 'rundock-guide', promptIncludes: 'HANDOFF-BRIEF' },
          turn: [{ text: `HANDOFF-DONE updated them.\n${save(kind, 'helper', '')}\n${save(kind, 'notes', NOTHING['an empty code fence'])}` }] },
        { match: { agent: 'chief-of-staff', promptIncludes: '[SYSTEM: pipeline-complete]' }, turn: [{ text: '<silent>' }] },
      ]);
      const cards = () => client.messages.filter(isCard(convoId));
      const handBacks = () => promptWith('HANDOFF-DONE').filter((p) => p.includes('[SYSTEM: pipeline-complete]'));
      try {
        client.send({ type: 'chat', conversationId: convoId, agent: 'chief-of-staff', content: 'HANDOFF-ASK change the team' });
        assert.ok(await h.waitUntil(() => cards().length > 0 || handBacks().length > 0, { timeout: 15000 }), 'Doc\'s reply was acted on');
        assert.deepStrictEqual(cards(), [], 'no card was raised');
        const lines = [line(kind, 'helper'), line(kind, 'notes')];
        await toldAndKept(kind, convoId, lines);
        assert.ok(handBacks()[0].startsWith(note(failed(kind, 'helper'), failed(kind, 'notes'))), `the hand-back opens with both (got ${JSON.stringify(handBacks()[0].slice(0, 400))})`);
        assert.deepStrictEqual(fs.readFileSync(KINDS[kind].file('helper')), before, 'the file is byte for byte as it was');
        assert.strictEqual(fs.existsSync(KINDS[kind].root('notes')), false, 'and nothing was made');
      } finally {
        clear(convoId, kind, 'helper', 'notes');
        h.clearPrompts();
      }
    });
  }
});

describe('In a hand-off, a save with content is written once its card is allowed', () => {
  for (const kind of ['agent', 'skill']) {
    test(`${kind}: the file holds exactly the bytes of the save`, async () => {
      const convoId = h.freshConvoId('allowed');
      const before = seed(kind, 'helper');
      h.writeScenario([
        { match: { agent: 'chief-of-staff', promptIncludes: 'ALLOWED-ASK' },
          turn: [{ agentTool: { subagent_type: 'rundock-guide', prompt: 'ALLOWED-BRIEF change the team' } }] },
        { match: { agent: 'rundock-guide', promptIncludes: 'ALLOWED-BRIEF' }, turn: [{ text: `Updating it.\n${saveWhole(kind, 'helper', 'After.')}` }] },
        { match: { agent: 'chief-of-staff', promptIncludes: '[SYSTEM: pipeline-complete]' }, turn: [{ text: '<silent>' }] },
      ]);
      try {
        const since = client.messages.length;
        client.send({ type: 'chat', conversationId: convoId, agent: 'chief-of-staff', content: 'ALLOWED-ASK change the team' });
        const { msg: card } = await client.waitFor(isCard(convoId), { since, timeout: 15000, label: 'the card' });
        assert.deepStrictEqual(fs.readFileSync(KINDS[kind].file('helper')), before, 'nothing is written while the card waits');
        client.send({ type: 'permission_response', requestId: card.request_id, conversationId: convoId, allow: true, card: true });
        assert.deepStrictEqual((await sent(convoId, 1)).map((m) => [m.type, m.updated]), [[`${kind}_saved`, true]], 'saved over the one there');
        assert.deepStrictEqual(fs.readFileSync(KINDS[kind].file('helper')), Buffer.from(KINDS[kind].body('helper', 'After.')), 'byte for byte what was saved');
      } finally {
        clear(convoId, kind, 'helper');
        h.clearPrompts();
      }
    });
  }
});

describe('After an empty save is refused', () => {
  for (const kind of ['agent', 'skill']) {
    test(`the same ${kind} save with content is written`, async () => {
      const convoId = h.freshConvoId('retry');
      const before = seed(kind, 'helper');
      replies('rundock-guide', { 'RETRY-ONE': save(kind, 'helper', ''), 'RETRY-TWO': saveWhole(kind, 'helper', 'After.') });
      try {
        await chat(convoId, 'rundock-guide', 'RETRY-ONE update it');
        await sent(convoId, 1);
        assert.deepStrictEqual(fs.readFileSync(KINDS[kind].file('helper')), before);
        await chat(convoId, 'rundock-guide', 'RETRY-TWO try again');
        assert.deepStrictEqual((await sent(convoId, 2)).map((m) => m.type), [`${kind}_error`, `${kind}_saved`]);
        assert.strictEqual(fs.readFileSync(KINDS[kind].file('helper'), 'utf-8'), KINDS[kind].body('helper', 'After.'));
      } finally {
        clear(convoId, kind, 'helper');
      }
    });

    test(`deleting the same ${kind} still deletes it`, async () => {
      const convoId = h.freshConvoId('inverse');
      const before = seed(kind, 'helper');
      replies('rundock-guide', { 'INVERSE-ONE': save(kind, 'helper', ''), 'INVERSE-TWO': remove(kind, 'helper') });
      try {
        await chat(convoId, 'rundock-guide', 'INVERSE-ONE update it');
        await sent(convoId, 1);
        assert.deepStrictEqual(fs.readFileSync(KINDS[kind].file('helper')), before);
        await chat(convoId, 'rundock-guide', 'INVERSE-TWO remove it');
        assert.deepStrictEqual((await sent(convoId, 2)).map((m) => m.type), [`${kind}_error`, `${kind}_deleted`]);
        assert.strictEqual(fs.existsSync(KINDS[kind].root('helper')), false);
      } finally {
        clear(convoId, kind, 'helper');
      }
    });
  }
});
