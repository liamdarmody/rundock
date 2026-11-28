'use strict';
// A HELPER'S ROW FILE, READ FROM ITS OWN LINE WITH THE HELPERS MODULE ALONE.
//
// The step is the line's latest tool call; the file is the latest write with
// a path anywhere in the line, so a write followed by a read still names it.
// This file reaches that through the module's own exports and never loads the
// server, so it writes nothing into the checkout: the only folder it makes is
// a temporary workspace, removed when the process ends.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const config = require('../../lib/config.js');
const { makeWorkspace, agentFile } = require('../helpers/workspace.js');
const fx = require('../fixtures/stream-json.js');

const HELPERS = path.join(__dirname, '..', '..', 'lib', 'delegation', 'helpers.js');
// Each name is asserted before it is called, so a module without it fails on
// that assertion, never on a call that throws.
function names(...wanted) {
  assert.ok(fs.existsSync(HELPERS), 'lib/delegation/helpers.js exists');
  const m = require(HELPERS);
  for (const name of wanted) assert.strictEqual(typeof m[name], 'function', `helpers.${name} is exported`);
  return m;
}

const convo = '1764000000001';
const lead = { agentId: 'wren', process: null };
let wasEnabled = false;
before(() => {
  config.setWorkspace(makeWorkspace({
    agents: { wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 1 }) },
    seenBefore: false,
  }));
  if (fs.existsSync(HELPERS)) {
    const m = require(HELPERS);
    wasEnabled = m.HELPERS_ENABLED;
    m.HELPERS_ENABLED = true;
  }
});
after(() => {
  if (fs.existsSync(HELPERS)) {
    const m = require(HELPERS);
    if (typeof m.leadClosed === 'function') m.leadClosed(convo, null);
    m.HELPERS_ENABLED = wasEnabled;
  }
  config.setWorkspace(null);
});

test('a helper line holding a Write of out/report.md then a Read of notes.md gives the Read as the step and out/report.md as the file, without the server', async () => {
  const m = names('placeMessage', 'answerAgentRequest', 'readHelperLine', 'helperRows');
  const onlyRow = () => {
    const rows = m.helperRows(convo);
    assert.strictEqual(rows.length, 1, 'one row, for the helper');
    return rows[0];
  };
  const call = { id: 't1', input: { subagent_type: 'Explore', description: 'Look around', prompt: 'Find the config.' } };
  m.placeMessage(convo, lead, [call]);
  const answer = await m.answerAgentRequest({ convoId: convo, askedBy: 'wren', data: { tool_use_id: call.id, tool_input: call.input } });
  assert.deepStrictEqual(answer, { allow: true }, 'the helper starts');
  m.readHelperLine(convo, fx.helperLine({ type: 'assistant', message: { role: 'assistant', content: [
    { type: 'tool_use', id: 'toolu_w', name: 'Write', input: { file_path: 'out/report.md', content: 'The report.' } },
    { type: 'tool_use', id: 'toolu_r', name: 'Read', input: { file_path: 'notes.md' } },
  ] } }, call.id));
  let row = onlyRow();
  assert.deepStrictEqual([row.step, row.file], [{ type: 'Read', detail: 'notes.md' }, 'out/report.md']);
  m.readHelperLine(convo, fx.helperToolUse(call.id, 'Grep', { pattern: 'total' }));
  row = onlyRow();
  assert.deepStrictEqual([row.step, row.file], [{ type: 'Grep', detail: null }, 'out/report.md'], 'a line with no write keeps the file');
});
