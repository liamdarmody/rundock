'use strict';
// The changelog and the runtime adapter contract name the line under each
// reply: the changelog says what a person now sees, and the contract says what
// a runtime's usage and time mean on the result. Both files are read as lines
// and table cells, so a reworded entry or a moved row fails by name.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const lines = (file) => fs.readFileSync(path.join(ROOT, file), 'utf-8').split('\n');

const ENTRY = '- **See what each reply used:** each agent reply now says how long the agent worked on it, such as "Worked 4 min 05 s". Details lists the steps it took and the tokens Claude Code or Codex reported for that reply. The line shows on replies that arrive while the conversation is open, as the step list did.';
const ATTACHMENTS = '- **Attach files to a message:**';

// The entry is found by its own words and the headings are read above it, so
// the check holds whichever release the section is named for.
function checkEntry(all) {
  assert.strictEqual(all.filter((l) => l === ENTRY).length, 1, ONCE);
  const at = all.indexOf(ENTRY);
  const heading = all.findLastIndex((l, i) => i < at && (l.startsWith('## ') || l.startsWith('### ')));
  assert.strictEqual(all[heading], '### Added', UNDER_ADDED);
  assert.ok(all.slice(heading + 1, at).some((l) => l.startsWith(ATTACHMENTS)), AFTER);
}

// The repository's changelog, with where its entry, the attachments entry and
// the heading of the release holding both are. The copies below are edits of
// it, made in memory.
function original() {
  const all = lines('CHANGELOG.md');
  const at = all.indexOf(ENTRY);
  const release = all.findLastIndex((l, i) => i < at && l.startsWith('## '));
  const attachments = all.findIndex((l, i) => i > release && l.startsWith(ATTACHMENTS));
  assert.ok(release !== -1 && attachments !== -1 && attachments < at, 'sanity: the changelog has both entries, in order, under a release');
  return { all, at, release, attachments };
}

// Where a subsection's list starts, in the release headed at `release`.
function under(all, release, subsection) {
  const heading = all.indexOf(subsection, release);
  const next = all.findIndex((l, i) => i > release && l.startsWith('## '));
  assert.ok(heading !== -1 && (next === -1 || heading < next), `sanity: the release has ${subsection}`);
  return heading + 1;
}

const NAMED = '## 9.9.9: A Name (2030-01-01)';
function named() {
  const { all, release } = original();
  return all.with(release, NAMED);
}

const ONCE = 'the entry appears once, word for word';
const UNDER_ADDED = 'the entry sits under Added';
const AFTER = 'the entry sits after the attachments entry, under the same Added heading';
// Fails for the reason named: Node may add a diff after the message.
const fails = (copy, message) => assert.throws(() => checkEntry(copy), (e) => e.message.startsWith(message));

test('the changelog adds the entry once, under Added, after the attachments entry', () => {
  checkEntry(lines('CHANGELOG.md'));
});

test('the entry is found once its release is named', () => {
  checkEntry(named());
});

test('the entry is found in a named release with the next one started above it', () => {
  const all = named();
  checkEntry(all.toSpliced(all.indexOf(NAMED), 0, '## Unreleased', '', '### Added', '', '- **Something new:** an entry of the next release.', ''));
});

test('the entry missing, there twice or with one word changed fails', () => {
  const { all, at } = original();
  fails(all.toSpliced(at, 1), ONCE);
  fails(all.toSpliced(at, 0, ENTRY), ONCE);
  const changed = ENTRY.replace('the steps it took', 'the steps it made');
  assert.notStrictEqual(changed, ENTRY, 'sanity: the word was there to change');
  fails(all.with(at, changed), ONCE);
});

test('the entry under Fixed fails', () => {
  const { all, at, release } = original();
  const without = all.toSpliced(at, 1);
  fails(without.toSpliced(under(without, release, '### Fixed'), 0, ENTRY), UNDER_ADDED);
});

test('the attachments entry below the entry, under Fixed or in the release below fails', () => {
  const { all, at, release, attachments } = original();
  const line = all[attachments];
  const without = all.toSpliced(attachments, 1);
  assert.strictEqual(without[at - 1], ENTRY, 'sanity: the entry moved up one line');
  fails(without.toSpliced(at, 0, line), AFTER);
  fails(without.toSpliced(under(without, release, '### Fixed'), 0, line), AFTER);
  const below = without.findIndex((l, i) => i > at && l.startsWith('## '));
  assert.ok(below !== -1, 'sanity: there is a release below');
  fails(without.toSpliced(under(without, below, '### Added'), 0, line), AFTER);
});

test('a heading between the attachments entry and the entry fails', () => {
  const { all, at } = original();
  fails(all.toSpliced(at, 0, '### Added'), AFTER);
  fails(all.toSpliced(at, 0, NAMED), UNDER_ADDED);
});

// The cells of every row of the adapter contract's event table.
function eventRows() {
  const all = lines('docs/RUNTIME-ADAPTER.md');
  const head = all.indexOf('| Event | Meaning | Client-visible result |');
  assert.ok(head >= 0, 'the adapter contract has its event table');
  const rows = [];
  for (let i = head + 2; i < all.length && all[i].startsWith('|'); i += 1) {
    rows.push(all[i].split('|').slice(1, -1).map((c) => c.trim()));
  }
  return rows;
}

test('the adapter contract says usage holds only the counts the runtime reported, and adds the time worked after it', () => {
  const rows = eventRows();
  const usage = rows.findIndex((r) => r[0] === 'usage');
  assert.ok(usage >= 0, 'the event table has a usage row');
  assert.deepStrictEqual(rows[usage], [
    'usage',
    'token counts the runtime reported for the turn (subscription units, never dollars); a count it didn\'t report is left out, never zero',
    'usage on the `result`',
  ]);
  assert.deepStrictEqual(rows[usage + 1], [
    'time worked',
    'how long the turn ran in milliseconds, as the runtime reported it or, when it didn\'t, as the server measured it',
    '`duration_ms` on the `result`',
  ], 'the time worked row follows the usage row');
});
