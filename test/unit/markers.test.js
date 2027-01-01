'use strict';
// Unit tests for public/markers.js: the RUNDOCK response-marker scanner.
// This logic triggers real orchestration from the client (agent/skill saves,
// deletes, delegation, returns) and previously lived untested inside
// handleResult. Every behaviour here is the extraction contract: a failure
// means the refactor changed behaviour, which is a defect by definition.
const { test } = require('node:test');
const assert = require('node:assert');

const { scanMarkers, scanConnectorIssues, stripMarkers, stripDelegateTail } =
  require('../../public/markers.js');

// ── scanMarkers: saves ──────────────────────────────────────────────────────

test('a connector marker becomes a save action carrying its entry', () => {
  // MEASURED. Asked to delete a broken connector, an agent tried to edit
  // .mcp.json directly and was refused: Claude Code protects that file wherever
  // it lives, so no agent can write it with a file tool, in any workspace. The
  // Connectors tab hands adding a connector to the guide, so without a path the
  // agent CAN take, that hand-off leads nowhere.
  //
  // The same shape as the agent and skill markers, for the same reason: the
  // agent says what it wants written and Rundock writes it, and Rundock is not
  // subject to the agent's file-tool restrictions.
  const text = 'Adding it.\n<!-- RUNDOCK:SAVE_CONNECTOR name=notion -->\n'
    + '{"command":"npx","args":["-y","@notionhq/notion-mcp-server"]}\n'
    + '<!-- /RUNDOCK:SAVE_CONNECTOR -->';
  assert.deepStrictEqual(scanMarkers(text).actions, [
    { kind: 'save_connector', name: 'notion', content: '{"command":"npx","args":["-y","@notionhq/notion-mcp-server"]}' },
  ]);
});

test('a connector delete marker becomes a delete action', () => {
  assert.deepStrictEqual(scanMarkers('Removing it.\n<!-- RUNDOCK:DELETE_CONNECTOR name=Test -->').actions,
    [{ kind: 'delete_connector', name: 'Test' }]);
});

test('a connector delete quoted inside a save body is not acted on', () => {
  // The masking the agent and skill deletes already get: an agent documenting
  // the marker inside a skill must not delete a connector by describing one.
  const text = '<!-- RUNDOCK:SAVE_SKILL name=howto -->\n'
    + 'To remove one, emit <!-- RUNDOCK:DELETE_CONNECTOR name=Test -->\n'
    + '<!-- /RUNDOCK:SAVE_SKILL -->';
  assert.deepStrictEqual(scanMarkers(text).actions.map(a => a.kind), ['save_skill']);
});

test('SAVE_AGENT marker produces a save_agent action with trimmed content', () => {
  const text = 'Done!\n<!-- RUNDOCK:SAVE_AGENT name=my-agent -->\n---\nname: my-agent\n---\nBody here.\n<!-- /RUNDOCK:SAVE_AGENT -->';
  const { actions } = scanMarkers(text);
  assert.deepStrictEqual(actions, [
    { kind: 'save_agent', name: 'my-agent', content: '---\nname: my-agent\n---\nBody here.' },
  ]);
});

test('legacy CREATE_AGENT marker also saves (backward compatibility)', () => {
  const text = '<!-- RUNDOCK:CREATE_AGENT name=old-style -->\ncontent\n<!-- /RUNDOCK:CREATE_AGENT -->';
  const { actions } = scanMarkers(text);
  assert.strictEqual(actions.length, 1);
  assert.strictEqual(actions[0].kind, 'save_agent');
  assert.strictEqual(actions[0].name, 'old-style');
});

test('cosmetic outer code fence is stripped from save content', () => {
  const text = '<!-- RUNDOCK:SAVE_AGENT name=fenced -->\n```markdown\n---\nname: fenced\n---\n```\n<!-- /RUNDOCK:SAVE_AGENT -->';
  const { actions } = scanMarkers(text);
  assert.strictEqual(actions[0].content, '---\nname: fenced\n---');
});

test('inner code fences in the body are preserved (fences are not delimiters)', () => {
  const body = '---\nname: nested\n---\nUse this template:\n```yaml\nname: example\n```\nEnd.';
  const text = `<!-- RUNDOCK:SAVE_AGENT name=nested -->\n${body}\n<!-- /RUNDOCK:SAVE_AGENT -->`;
  const { actions } = scanMarkers(text);
  assert.ok(actions[0].content.includes('```yaml\nname: example\n```'));
  assert.ok(actions[0].content.endsWith('End.'));
});

// A file whose last section is a fenced example: an agent file ending in a
// sample reply, a skill ending in a template. Only a fence that opens the body
// marks a wrapper, so the last closing fence here is the file's own.
const AGENT_ENDING_IN_FENCE = '---\nname: example-helper\n---\nAn example reply:\n\n```markdown\n## Example\n```';
const SKILL_ENDING_IN_FENCE = '---\nname: example-skill\ndescription: An example skill.\n---\n\nUse this template:\n\n```yaml\nname: alpha\n```';
const saveAgent = (inner) => `Saved.\n<!-- RUNDOCK:SAVE_AGENT name=example-helper -->\n${inner}<!-- /RUNDOCK:SAVE_AGENT -->`;

test('an agent save whose body ends with its own fenced block keeps its closing fence', () => {
  const { actions } = scanMarkers(saveAgent(`${AGENT_ENDING_IN_FENCE}\n`));
  assert.strictEqual(actions[0].content, AGENT_ENDING_IN_FENCE);
});

test('a skill save whose body ends with its own fenced block keeps its closing fence', () => {
  const text = `<!-- RUNDOCK:SAVE_SKILL name=example-skill -->\n${SKILL_ENDING_IN_FENCE}\n<!-- /RUNDOCK:SAVE_SKILL -->`;
  assert.strictEqual(scanMarkers(text).actions[0].content, SKILL_ENDING_IN_FENCE);
});

test('a body that ends with its own fenced block is still trimmed of leading and trailing whitespace', () => {
  const { actions } = scanMarkers(saveAgent(`  \n${AGENT_ENDING_IN_FENCE}\n\n  \n`));
  assert.strictEqual(actions[0].content, AGENT_ENDING_IN_FENCE);
});

test('a wrapper fence with no language is removed', () => {
  const { actions } = scanMarkers(saveAgent('```\n---\nname: example-helper\n---\nBody.\n```\n'));
  assert.strictEqual(actions[0].content, '---\nname: example-helper\n---\nBody.');
});

test('a wrapper fence with a language is removed', () => {
  const { actions } = scanMarkers(saveAgent('```markdown\n---\nname: example-helper\n---\nBody.\n```\n'));
  assert.strictEqual(actions[0].content, '---\nname: example-helper\n---\nBody.');
});

test('a wrapper fence followed by blank lines and spaces after its closing fence is removed', () => {
  const { actions } = scanMarkers(saveAgent('```markdown\n---\nname: example-helper\n---\nBody.\n```  \n\n \t\n'));
  assert.strictEqual(actions[0].content, '---\nname: example-helper\n---\nBody.');
});

test('a wrapper around a body that ends with its own fenced block loses only the wrapper\'s two fences', () => {
  const { actions } = scanMarkers(saveAgent(`\`\`\`markdown\n${AGENT_ENDING_IN_FENCE}\n\`\`\`\n`));
  assert.strictEqual(actions[0].content, AGENT_ENDING_IN_FENCE);
});

test('an opening wrapper fence with no closing fence is removed and the rest of the body kept', () => {
  const { actions } = scanMarkers(saveAgent('```markdown\n---\nname: example-helper\n---\nBody.\n'));
  assert.strictEqual(actions[0].content, '---\nname: example-helper\n---\nBody.');
});

// A wrapper is as long as whoever wrote it chose: a file that holds a fenced
// block of its own is often wrapped in a longer fence.
const fence = (length, char = '`') => char.repeat(length);
const savedAgent = (inner) => scanMarkers(saveAgent(inner)).actions[0].content;

for (const [kind, marker] of [['save_agent', 'SAVE_AGENT'], ['save_skill', 'SAVE_SKILL'], ['save_connector', 'SAVE_CONNECTOR']]) {
  test(`a four-backtick wrapper loses both its lines and the file keeps its own last fence (${kind})`, () => {
    const text = `<!-- RUNDOCK:${marker} name=example -->\n${fence(4)}markdown\n${SKILL_ENDING_IN_FENCE}\n${fence(4)}\n<!-- /RUNDOCK:${marker} -->`;
    assert.deepStrictEqual(scanMarkers(text).actions, [{ kind, name: 'example', content: SKILL_ENDING_IN_FENCE }]);
  });
}

test('a five-backtick wrapper loses both its lines and the file keeps its own last fence', () => {
  assert.strictEqual(savedAgent(`${fence(5)}markdown\n${AGENT_ENDING_IN_FENCE}\n${fence(5)}\n`), AGENT_ENDING_IN_FENCE);
});

test('only the last line closes a wrapper, so a block in the middle of the file keeps its closing fence', () => {
  const body = `Example:\n${fence(3)}yaml\nname: alpha\n${fence(3)}\nEnd.`;
  assert.strictEqual(savedAgent(`${fence(3)}markdown\n${body}\n${fence(3)}\n`), body);
});

test('a closing fence longer than the opening one closes the wrapper', () => {
  assert.strictEqual(savedAgent(`${fence(3)}markdown\nBody.\n${fence(4)}\n`), 'Body.');
});

test('a wrapper with nothing inside it leaves no fence behind', () => {
  assert.strictEqual(savedAgent(`${fence(4)}\n${fence(4)}\n`), '');
});

test('a longer wrapper with Windows line endings loses both its lines', () => {
  assert.strictEqual(savedAgent(`${fence(4)}markdown\r\nLine one.\r\nLine two.\r\n${fence(4)} \t\r\n\r\n`), 'Line one.\r\nLine two.');
});

test('a last fence shorter than the opening one is the file\'s own and stays', () => {
  assert.strictEqual(savedAgent(`${fence(4)}markdown\n${AGENT_ENDING_IN_FENCE}\n`), AGENT_ENDING_IN_FENCE);
});

test('a last fence of the other character is the file\'s own and stays', () => {
  const body = `Example:\n${fence(3, '~')}\nname: alpha\n${fence(3, '~')}`;
  assert.strictEqual(savedAgent(`${fence(3)}markdown\n${body}\n`), body);
});

test('a last line with other text after its fence characters is the file\'s own and stays', () => {
  const body = `Body.\n${fence(4)} and more`;
  assert.strictEqual(savedAgent(`${fence(4)}markdown\n${body}\n`), body);
});

test('a save with no wrapper that ends with its own four-backtick block is only trimmed', () => {
  const body = `Example:\n\n${fence(4)}markdown\n${fence(3)}\nname: alpha\n${fence(3)}\n${fence(4)}`;
  assert.strictEqual(savedAgent(`\n${body}\n\n`), body);
});

test('a fence after a blank line opens no wrapper, so both its lines stay', () => {
  const body = `${fence(4)}markdown\nBody.\n${fence(4)}`;
  assert.strictEqual(savedAgent(`\n${body}\n`), body);
});

test('a tilde wrapper loses both its lines', () => {
  assert.strictEqual(savedAgent(`${fence(3, '~')}markdown\nBody.\n${fence(3, '~')}\n`), 'Body.');
});

test('a four-tilde wrapper loses both its lines and the file keeps its own last fence', () => {
  const body = `Example:\n\n${fence(3, '~')}yaml\nname: alpha\n${fence(3, '~')}`;
  assert.strictEqual(savedAgent(`${fence(4, '~')}markdown\n${body}\n${fence(4, '~')}\n`), body);
});

test('an opening tilde fence with no closing fence is removed and the rest of the body kept', () => {
  assert.strictEqual(savedAgent(`${fence(3, '~')}markdown\nLine one.\nLine two.\n`), 'Line one.\nLine two.');
});

test('a last backtick fence inside an unclosed tilde wrapper is the file\'s own and stays', () => {
  assert.strictEqual(savedAgent(`${fence(3, '~')}markdown\n${AGENT_ENDING_IN_FENCE}\n`), AGENT_ENDING_IN_FENCE);
});

// A WALL-CLOCK BUDGET, over 400 times what it takes. The scan runs in the window
// as a reply arrives, so a pattern that starts again at every fence character
// stalls it: this run took about 18 seconds, and read once it takes under 5ms.
for (const [name, char] of [['backticks', '`'], ['tildes', '~']]) {
  test(`a save that is one long run of ${name} is read in well under two seconds`, () => {
    const text = saveAgent(fence(200000, char));
    const started = Date.now();
    const { actions } = scanMarkers(text);
    const ms = Date.now() - started;
    assert.strictEqual(actions.length, 1);
    assert.ok(ms < 2000, `${ms}ms to read a run of 200,000 ${name}`);
  });
}

test('an opening fence that is the only line of the save leaves nothing', () => {
  for (const only of [fence(4), `${fence(5)}markdown${fence(4)}`, fence(4, '~'), `${fence(3, '~')}markdown`]) {
    assert.strictEqual(savedAgent(only), '', only);
  }
});

test('a last fence followed by white space other than spaces and tabs is the file\'s own and stays', () => {
  for (const char of ['`', '~']) {
    for (const space of ['\u00a0', ' \u00a0', '\f', '\u3000']) {
      assert.strictEqual(savedAgent(`${fence(4, char)}markdown\nBody.\n${fence(4, char)}${space}\n`), `Body.\n${fence(4, char)}`, JSON.stringify(space));
    }
  }
});

test('SAVE_SKILL marker produces a save_skill action', () => {
  const text = '<!-- RUNDOCK:SAVE_SKILL name=my-skill -->\nSkill body.\n<!-- /RUNDOCK:SAVE_SKILL -->';
  const { actions } = scanMarkers(text);
  assert.deepStrictEqual(actions, [{ kind: 'save_skill', name: 'my-skill', content: 'Skill body.' }]);
});

test('multiple markers scan in kind order then text order (send-order contract)', () => {
  const text = [
    '<!-- RUNDOCK:DELETE_AGENT name=gone-agent -->',
    '<!-- RUNDOCK:SAVE_SKILL name=skill-b -->\nB\n<!-- /RUNDOCK:SAVE_SKILL -->',
    '<!-- RUNDOCK:SAVE_AGENT name=agent-a -->\nA\n<!-- /RUNDOCK:SAVE_AGENT -->',
    '<!-- RUNDOCK:DELETE_SKILL name=gone-skill -->',
    '<!-- RUNDOCK:SAVE_AGENT name=agent-b -->\nA2\n<!-- /RUNDOCK:SAVE_AGENT -->',
  ].join('\n');
  const { actions } = scanMarkers(text);
  assert.deepStrictEqual(actions.map(a => `${a.kind}:${a.name}`), [
    'save_agent:agent-a', 'save_agent:agent-b',
    'save_skill:skill-b',
    'delete_skill:gone-skill',
    'delete_agent:gone-agent',
  ]);
});

// ── scanMarkers: delegation and return ──────────────────────────────────────

test('DELEGATE marker yields target and trimmed context', () => {
  const text = 'Handing off.\n<!-- RUNDOCK:DELEGATE agent=content-lead -->\n  Write the hooks.  \n<!-- /RUNDOCK:DELEGATE -->\ntrailing';
  const { delegation } = scanMarkers(text);
  assert.deepStrictEqual(delegation, { targetAgent: 'content-lead', context: 'Write the hooks.' });
});

test('only the FIRST delegate marker is honoured', () => {
  const text = '<!-- RUNDOCK:DELEGATE agent=first -->\nctx1\n<!-- /RUNDOCK:DELEGATE -->\n<!-- RUNDOCK:DELEGATE agent=second -->\nctx2\n<!-- /RUNDOCK:DELEGATE -->';
  const { delegation } = scanMarkers(text);
  assert.strictEqual(delegation.targetAgent, 'first');
});

test('RETURN marker sets hasReturn', () => {
  assert.strictEqual(scanMarkers('All done. <!-- RUNDOCK:RETURN -->').hasReturn, true);
  assert.strictEqual(scanMarkers('No markers here.').hasReturn, false);
});

test('no markers yields empty actions, null delegation, no return', () => {
  const result = scanMarkers('Just a normal reply.');
  assert.deepStrictEqual(result, { actions: [], delegation: null, hasReturn: false });
});

test('non-string input is tolerated', () => {
  assert.deepStrictEqual(scanMarkers(undefined), { actions: [], delegation: null, hasReturn: false });
  assert.deepStrictEqual(scanMarkers(null).actions, []);
});

// ── display strippers ───────────────────────────────────────────────────────

test('stripMarkers removes save blocks, delete lines, and return markers', () => {
  const text = 'Before. <!-- RUNDOCK:RETURN -->\n<!-- RUNDOCK:SAVE_AGENT name=x -->\nhidden\n<!-- /RUNDOCK:SAVE_AGENT -->\n<!-- RUNDOCK:DELETE_SKILL name=y -->\nAfter.';
  const stripped = stripMarkers(text);
  assert.ok(!stripped.includes('RUNDOCK'));
  assert.ok(!stripped.includes('hidden'));
  assert.ok(stripped.includes('Before.'));
  assert.ok(stripped.includes('After.'));
});

test('stripDelegateTail removes the marker and everything after it', () => {
  const text = 'I will hand this to Dev.\n<!-- RUNDOCK:DELEGATE agent=dev -->\nbrief\n<!-- /RUNDOCK:DELEGATE -->\nnever shown';
  const stripped = stripDelegateTail(text).trim();
  assert.strictEqual(stripped, 'I will hand this to Dev.');
});

test('a DELETE marker inside a SAVE block body is not executed as a live delete', () => {
  const text = [
    '<!-- RUNDOCK:SAVE_AGENT name=docs-agent -->',
    'Here is how deletion works, for example:',
    '<!-- RUNDOCK:DELETE_SKILL name=important-skill -->',
    '<!-- /RUNDOCK:SAVE_AGENT -->',
  ].join('\n');
  const { actions } = scanMarkers(text);
  assert.ok(actions.some(a => a.kind === 'save_agent' && a.name === 'docs-agent'), 'the save still runs');
  assert.ok(!actions.some(a => a.kind === 'delete_skill'), 'a DELETE quoted inside a save body is not a live delete');
});

test('a DELETE marker outside any SAVE block still fires', () => {
  const text = 'Removing the old skill.\n<!-- RUNDOCK:DELETE_SKILL name=old-skill -->';
  const { actions } = scanMarkers(text);
  assert.ok(actions.some(a => a.kind === 'delete_skill' && a.name === 'old-skill'), 'a real delete still fires');
});

// ── a connector an agent couldn't use ───────────────────────────────────────

const issue = (name) => `<!-- RUNDOCK:CONNECTOR_ISSUE name=${name} -->`;

test('a connector issue is read by its name, spaces and dots included, one for each marker', () => {
  const text = `I couldn't look.\n${issue('claude.ai Fernmail')} ${issue('notes-2')}\n${issue('claude_ai_Fernmail')}`;
  assert.deepStrictEqual(scanConnectorIssues(text), ['claude.ai Fernmail', 'notes-2', 'claude_ai_Fernmail']);
  assert.deepStrictEqual(scanConnectorIssues(undefined), []);
});

test('a connector issue with no end, no name or an overlong one names nothing, and never runs into the next', () => {
  const open = '<!-- RUNDOCK:CONNECTOR_ISSUE name=notes';
  assert.deepStrictEqual(scanConnectorIssues(`${open} ${issue('Fernmail')}`), ['Fernmail']);
  assert.deepStrictEqual(scanConnectorIssues(`${open}\n -->${issue('')}${issue('x'.repeat(201))}${issue('x'.repeat(200))}`), ['x'.repeat(200)]);
});

test('a connector issue quoted inside a saved agent or skill is documentation', () => {
  for (const kind of ['SAVE_AGENT', 'SAVE_SKILL']) {
    assert.deepStrictEqual(scanConnectorIssues(`<!-- RUNDOCK:${kind} name=x -->\n${issue('notes')}\n<!-- /RUNDOCK:${kind} -->\n${issue('Fernmail')}`), ['Fernmail'], kind);
  }
});

test('stripMarkers removes each connector issue, whatever its name, and keeps the words around it', () => {
  for (const name of ['claude.ai Fernmail', 'a > b', '', 'x'.repeat(500)]) {
    assert.strictEqual(stripMarkers(`Before.${issue(name)} Between.${issue('notes')} After.`), 'Before. Between. After.', name.slice(0, 20));
  }
});

test('stripMarkers removes a connector issue with no end, up to the end of the reply or the next comment', () => {
  const open = '<!-- RUNDOCK:CONNECTOR_ISSUE name=claude.ai Fernmail';
  for (const unfinished of ['<!-- RUNDOCK:CONNECTOR_ISSUE', open, `${open} --`, `${open}\nand more`]) {
    assert.strictEqual(stripMarkers(`Before.${unfinished}`), 'Before.', unfinished);
    assert.strictEqual(stripMarkers(`Before.${unfinished}<!-- RUNDOCK:COMPLETE --> After.`), 'Before. After.', unfinished);
    assert.strictEqual(stripMarkers(`Before.${unfinished}${issue('notes')} After.`), 'Before. After.', unfinished);
  }
});
