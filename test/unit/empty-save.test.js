'use strict';
// What counts as a save with nothing in it, measured on the two handlers that
// write. The marker scan trims a block before it reaches them, so only a
// direct call shows that the handlers decide this for themselves.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const config = require('../../lib/config.js');
const { handleSaveAgent, handleSaveSkill } = require('../../lib/protocol/handlers/team.js');

// The first reply to a save of `helper`, and what is under .claude after it.
function saved(handler, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-save-'));
  const original = config.getWorkspace();
  const sent = [];
  const ctx = {
    workspace: { isInsideWorkspace: () => true },
    agents: { validateAgentSlug: () => true, invalidateAgentCache() {}, discoverSkills: () => [], flagRosterRefresh() {}, maybeCompleteSetup() {} },
  };
  try {
    config.setWorkspace(dir);
    handler(ctx, { send: (m) => sent.push(JSON.parse(m)) }, { name: 'helper', content });
    return { type: sent[0].type, made: fs.readdirSync(dir) };
  } finally {
    config.setWorkspace(original);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

for (const [kind, handler] of [['agent', handleSaveAgent], ['skill', handleSaveSkill]]) {
  test(`${kind}: a save of nothing, or only white space, is refused and makes no file or folder`, () => {
    for (const content of ['', ' ', '\t\n', '\r\n\r\n', undefined]) {
      assert.deepStrictEqual(saved(handler, content), { type: `${kind}_error`, made: [] }, JSON.stringify(content));
    }
  });

  test(`${kind}: a save that only starts with a blank line is written`, () => {
    assert.deepStrictEqual(saved(handler, '\n\n# Helper\n'), { type: `${kind}_saved`, made: ['.claude'] });
  });
}
