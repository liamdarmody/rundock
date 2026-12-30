'use strict';
// A workspace made before Doc was told to make a skill from the workspace's own
// files is given those words when it is opened.
//
// HOW IT IS DRIVEN. Nothing in the server is stubbed. The workspace is opened
// as the window opens it, with set_workspace over the socket, through the real
// open path, which replaces a copy of Doc's files that differs from the
// shipped one. The home folder is the harness's temporary one.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers/harness.js');
const { makeWorkspace } = require('../helpers/workspace.js');
const config = require('../../lib/config.js');

const SCAFFOLD = path.join(__dirname, '..', '..', 'scaffold');
const RULE = 'Make a skill from the workspace\'s own files and no others, unless the user asked you to use one. '
  + 'To make it, never list or read anything outside the workspace, such as the home folder, other projects or the folder Rundock is installed in, '
  + 'except a file or folder the user asked you to use.';

const sectionOf = (text, heading, next) => {
  const from = text.indexOf(`\n${heading}\n`);
  const to = text.indexOf(next, from + 1 + heading.length);
  return from < 0 ? '' : text.slice(from, to < 0 ? undefined : to);
};
// The text as it was before the words and the named listing hints.
const olderText = (text) => text.replace(`\n${RULE}\n`, '\n')
  .replace('Run `ls` on the workspace root if unsure', 'Run `ls` if unsure')
  .replace('(verify with `ls` from the workspace root)', '(verify with `ls`)');

const files = [
  { name: 'rundock-guide.md', heading: '### Creating and editing skills', next: '\n#', target: ['.claude', 'agents', 'rundock-guide.md'] },
  { name: 'rundock-skills.md', heading: '## Create a skill', next: '\n## ', target: ['.claude', 'skills', 'rundock-skills', 'SKILL.md'] },
].map((file) => ({ ...file, shipped: fs.readFileSync(path.join(SCAFFOLD, file.name), 'utf-8') }));

before(async () => {
  await h.boot({ workspace: false });
});
after(async () => {
  await h.shutdown();
});

test('opening a workspace that holds the older text of Doc\'s guide and skill steps gives it the new words in both sections', async () => {
  const [guide, skills] = files;
  const dir = makeWorkspace({
    claudeMd: '# Opened before\n',
    agents: { 'rundock-guide': olderText(guide.shipped) },
    skills: { 'rundock-skills': olderText(skills.shipped) },
  });
  const held = (file) => fs.readFileSync(path.join(dir, ...file.target), 'utf-8');
  for (const file of files) {
    assert.notStrictEqual(held(file), file.shipped, `${file.name}: the copy on disk is not the shipped one`);
    assert.ok(sectionOf(held(file), file.heading, file.next), `${file.name}: the section is there`);
    assert.ok(!held(file).includes('outside the workspace, such as'), `${file.name}: without the new words`);
  }

  const client = await h.connect();
  try {
    const since = client.messages.length;
    client.send({ type: 'set_workspace', path: dir });
    const { msg } = await client.waitFor((m) => m.type === 'workspace_set' || m.type === 'workspace_error', { since, label: 'the workspace to open' });
    assert.strictEqual(msg.type, 'workspace_set', `opening it failed: ${msg.message}`);
    assert.strictEqual(config.getWorkspace(), dir, 'the workspace is open');
  } finally {
    client.close();
  }

  for (const file of files) {
    assert.ok(sectionOf(held(file), file.heading, file.next).includes(`\n${RULE}\n`), `${file.name}: the new words are in its section`);
    assert.strictEqual(held(file), file.shipped, `${file.name}: the copy is the shipped one, byte for byte`);
  }
});
