'use strict';
// The check on a release's notes (scripts/check-release-notes.js).
//
// A release's notes cannot be corrected once its tag is cut, so the rules a
// script can measure fail in CI first. Two mistakes matter most here: notes
// that break a rule and pass, and a check that passes because it could not
// find or read what it needed.

const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { LIMITS, faultsIn } = require('../../scripts/check-release-notes.js');

const ROOT = path.join(__dirname, '..', '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

const PATCH = '1.2.3';
const MINOR = '1.3.0';
const MAJOR = '2.0.0';

const words = (n) => Array.from({ length: n }, () => 'word').join(' ');
const entries = (n) => Array.from({ length: n }, (_, i) => `- **Alpha ${i + 1}:** beta.`);

// A changelog whose first release is the one under test, with an older one
// below it that breaks the rules, so a check that reads past its own section
// shows. The release's heading is line 3 and its opening line 5.
const changelog = (version, ...lines) => [
  '# Changelog', '',
  `## ${version}: Alpha (2026-01-02)`, '',
  ...lines, '',
  '## 1.0.0: Beta (2026-01-01)', '',
  'Updating is recommended', '', '### Removed', '',
].join('\n');

const faults = (version, ...lines) => faultsIn(changelog(version, ...lines), version);

function assertOne(found, line, message) {
  assert.strictEqual(found.length, 1, JSON.stringify(found));
  assert.strictEqual(found[0].line, line);
  assert.match(found[0].message, message);
}

describe('sections', () => {
  test('a section other than Added, Changed and Fixed is a fault', () => {
    assertOne(faults(PATCH, 'One.', '', '### Removed', '', '- **Alpha:** beta.'), 7, /"Removed" is not one of Added, Changed, Fixed/);
  });

  test('a section that appears twice is a fault at its second heading', () => {
    assertOne(faults(PATCH, 'One.', '', '### Added', '', '- **Alpha:** beta.', '', '### Added', '', '- **Beta:** alpha.'),
      11, /"Added" appears twice/);
  });

  test('a section out of order is a fault', () => {
    assertOne(faults(PATCH, 'One.', '', '### Fixed', '', '- **Alpha:** beta.', '', '### Changed', '', '- **Beta:** alpha.'),
      11, /"Changed" is out of order/);
  });

  test('a section with no entries is a fault, and an indented item does not fill it', () => {
    assertOne(faults(PATCH, 'One.', '', '### Added', '', '### Fixed', '', '- **Alpha:** beta.'), 7, /"Added" has no entries/);
    assertOne(faults(PATCH, 'One.', '', '### Added', '', '  - **Alpha:** beta.'), 7, /"Added" has no entries/);
  });

  test('an entry before the first section is a fault, with or without a section below it', () => {
    assertOne(faults(PATCH, 'One.', '', '- **Alpha:** beta.', '', '### Added', '', '- **Beta:** alpha.'), 7, /entry before the first section/);
    assertOne(faults(PATCH, 'One.', '', '- **Alpha:** beta.'), 7, /entry before the first section/);
  });
});

describe('the opening', () => {
  const withOpening = (...opening) => faults(PATCH, ...opening, '', '### Added', '', '- **Alpha:** beta.');

  test('no sentences is a fault, whether there is no text or no ending', () => {
    assertOne(faults(PATCH, '### Added', '', '- **Alpha:** beta.'), 3, /opening has no sentences/);
    assertOne(withOpening('One with no end'), 3, /opening has no sentences/);
  });

  test('4 sentences is a fault, however each one ends', () => {
    assertOne(withOpening('One. Two. Three. Four.'), 3, /opening has 4 sentences, and the limit is 3/);
    assertOne(withOpening('One? "Two!" (Three.)', 'Four.'), 3, /opening has 4 sentences/);
  });

  test('a mark inside code or inside a word ends no sentence', () => {
    assert.deepStrictEqual(withOpening('One `a. b? c! d.` and version 1.2.3 of file.txt. Two. Three.'), []);
    assert.deepStrictEqual(withOpening('One ``a ` b. c`` more', '`d. e', 'f. g`. Two. Three.'), []);
  });

  test('all of the notes are the opening when they have no section', () => {
    assert.deepStrictEqual(faults(PATCH, 'One.', '', 'Two. Three.'), []);
    assertOne(faults(PATCH, 'One.', '', 'Two. Three.', '', 'Four.'), 3, /opening has 4 sentences/);
  });
});

describe('the number of entries', () => {
  const withEntries = (version, n) => faults(version, 'One. Two. Three.', '', '### Added', '', ...entries(n));

  test('11 entries in a patch release is a fault', () => {
    assertOne(withEntries(PATCH, 11), 19, /11 entries, and the limit for a patch release is 10/);
  });

  test('16 entries in a minor release is a fault', () => {
    assertOne(withEntries(MINOR, 16), 24, /16 entries, and the limit for a minor release is 15/);
  });

  test('entries are counted across sections', () => {
    assertOne(faults(PATCH, 'One.', '', '### Added', '', ...entries(6), '', '### Fixed', '', ...entries(5)),
      22, /11 entries/);
  });

  test('an indented list item is part of its entry, not one of its own', () => {
    assert.deepStrictEqual(faults(PATCH, 'One.', '', '### Added', '',
      ...entries(10).flatMap((e) => [e, '  - gamma'])), []);
  });

  test('a major release has no limit', () => {
    assert.deepStrictEqual(withEntries(MAJOR, 40), []);
  });
});

describe('each entry', () => {
  const withEntry = (...lines) => faults(PATCH, 'One.', '', '### Added', '', ...lines);

  test('121 words is a fault, title and following lines included', () => {
    assertOne(withEntry(`- **Alpha beta:** ${words(119)}`), 9, /entry has 121 words, and the limit is 120/);
    assertOne(withEntry('- **Alpha beta:** gamma', `  ${words(60)}`, '', `  - ${words(57)}`), 9, /entry has 121 words/);
  });

  test('an entry that does not start with a bold title ending in a colon is a fault', () => {
    for (const entry of [
      '- Alpha beta.', '- **Alpha** beta.', '- **Alpha**: beta.', '- Alpha: beta.', '- **Alpha:**beta.',
      '- **Alpha** beta **gamma:** delta.', '- **:** beta.', '- Alpha **Beta:** gamma.', '* Alpha beta.', '1. Alpha beta.',
    ]) {
      assertOne(withEntry(entry), 9, /entry must start with a title in bold ending in a colon/);
    }
  });
});

describe('the words "Updating is recommended"', () => {
  test('they are a fault in the opening and in an entry, in any capitals and across a line break', () => {
    assertOne(faults(PATCH, 'Updating is recommended.', '', '### Added', '', '- **Alpha:** beta.'), 5, /"Updating is recommended"/);
    assertOne(faults(PATCH, 'One.', '', '### Added', '', '- **Alpha:** beta. UPDATING Is', '  Recommended for all.'), 9, /"Updating is recommended"/);
  });
});

describe('notes at the limits', () => {
  const atLimits = (version, n) => faults(version, 'One. Two. Three.', '', '### Added', '',
    `- **Alpha beta:** ${words(118)}`, '', '### Changed', '', '- **Alpha:** beta.', '', '### Fixed', '', ...entries(n - 2));

  test('a patch release with 10 entries passes', () => {
    assert.deepStrictEqual(atLimits(PATCH, 10), []);
  });

  test('a minor release with 15 entries passes', () => {
    assert.deepStrictEqual(atLimits(MINOR, 15), []);
  });

  test('the limits are the ones the standards were written with', () => {
    assert.deepStrictEqual(LIMITS, { sentences: 3, patchEntries: 10, minorEntries: 15, entryWords: 120 });
  });
});

describe('notes with several faults', () => {
  test('each fault is given, in the order of its line', () => {
    const found = faults(PATCH, 'One. Two. Three. Updating is recommended.', '',
      '### Fixed', '', `- Alpha ${words(120)}`, '', '### Added', '', '### Removed', '', ...entries(10));
    assert.deepStrictEqual(found.map((f) => f.line), [3, 5, 9, 9, 11, 11, 13, 24]);
    const all = found.map((f) => f.message).join('\n');
    for (const rule of [/4 sentences/, /"Updating is recommended"/, /121 words/, /title in bold/, /out of order/, /no entries/, /not one of/, /11 entries/]) {
      assert.match(all, rule);
    }
  });
});

describe('the 0.16.0 notes', () => {
  test('as tagged, they fail on the opening, the number of entries and two long entries', () => {
    const found = faultsIn(read('test', 'fixtures', 'release-notes-0.16.0.md'), '0.16.0');
    assert.deepStrictEqual(found.map((f) => [f.line, f.message.replace(/, .*/, '')]), [
      [1, 'the opening has 5 sentences'],
      [3, 'take out the words "Updating is recommended"'],
      [7, 'the entry has 212 words'],
      [25, 'the entry has 121 words'],
      [28, 'the notes have 17 entries'],
    ]);
  });

  test('as shortened since, they pass', () => {
    assert.deepStrictEqual(faultsIn(read('CHANGELOG.md'), '0.16.0'), []);
  });
});

describe('finding the notes', () => {
  test('a version with no notes gives null, never an empty list of faults', () => {
    assert.strictEqual(faultsIn(changelog('1.2.30', 'One.'), '1.2.3'), null);
    assert.strictEqual(faultsIn('## Unreleased\n\nOne.\n', PATCH), null);
  });
});
