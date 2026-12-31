'use strict';
// The check on a release's notes (scripts/check-release-notes.js).
//
// A release's notes cannot be corrected once its tag is cut, so the rules a
// script can measure fail in CI first. Two mistakes matter most here: notes
// that break a rule and pass, and a check that passes because it could not
// find or read what it needed.

const { test, describe } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { LIMITS, SECTIONS, faultsIn, isTagged, main } = require('../../scripts/check-release-notes.js');

const { REQUIRED_CI_CHECKS } = require('../../scripts/release-ci.js');
const { readWorkflow } = require('../helpers/workflow-text.js');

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

  test('a mark after an escaped backtick ends a sentence, so a fourth one there is a fault', () => {
    assertOne(withOpening('One. Two. Three. \\`Four. more\\` '), 3, /opening has 4 sentences, and the limit is 3/);
  });

  test('sentences between two escaped backticks are counted with the ones around them', () => {
    assertOne(withOpening('One. A literal \\`two. three. four.\\` appears here.'), 3, /opening has 4 sentences, and the limit is 3/);
  });

  test('a backtick opens code after an even number of backslashes, and not after an odd one', () => {
    assert.deepStrictEqual(withOpening('One \\\\`a. b? c! d.` more. Two. Three.'), []);
    assertOne(withOpening('One \\\\\\`a. b? c! d\\` more.'), 3, /opening has 4 sentences/);
  });

  test('a backslash inside code does not stop the next backtick from closing it', () => {
    assert.deepStrictEqual(withOpening('One `a. b. c\\` more. Two.'), []);
    assertOne(withOpening('One `a\\` more. Two. Three. Four `b`.'), 3, /opening has 4 sentences/);
  });

  test('an escaped backtick directly before code leaves it as code', () => {
    assert.deepStrictEqual(withOpening('One \\``a. b? c! d.` more. Two. Three.'), []);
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

describe('whether the version is tagged', () => {
  const answering = (stdout) => () => stdout;

  test('GitHub is asked for the tag by its full name', () => {
    const asked = [];
    isTagged(PATCH, (args) => { asked.push(args); return ''; });
    assert.deepStrictEqual(asked, [['ls-remote', '--tags', 'origin', 'refs/tags/v1.2.3']]);
  });

  test('the tag counts only by its full name', () => {
    assert.strictEqual(isTagged(PATCH, answering('abc123\trefs/tags/v1.2.3\n')), true);
    assert.strictEqual(isTagged(PATCH, answering('')), false);
    assert.strictEqual(isTagged(PATCH, answering('abc123\trefs/tags/v1.2.30\ndef456\trefs/tags/old/refs/tags/v1.2.3\n')), false);
  });
});

describe('the command', () => {
  const GOOD = ['One.', '', '### Added', '', '- **Alpha:** beta.'];
  const TAGGED = () => 'abc123\trefs/tags/v1.2.3\n';
  const UNTAGGED = () => '';

  // A folder holding a package.json and a changelog, each left out when null.
  function folder(t, pkg, notes) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-release-notes-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    if (pkg !== null) fs.writeFileSync(path.join(root, 'package.json'), pkg);
    if (notes !== null) fs.writeFileSync(path.join(root, 'CHANGELOG.md'), notes);
    return root;
  }
  function run(root, git) {
    const said = [];
    const code = main({ root, git, log: (line) => said.push(line) });
    return { code, said };
  }
  const pkg = (version) => JSON.stringify({ version });

  test('an untagged version with good notes passes', (t) => {
    const { code, said } = run(folder(t, pkg(PATCH), changelog(PATCH, ...GOOD)), UNTAGGED);
    assert.strictEqual(code, 0, said.join('\n'));
    assert.match(said.join('\n'), /1\.2\.3 keep to the standards/);
  });

  test('an untagged version with faults fails, with a line for each', (t) => {
    const { code, said } = run(folder(t, pkg(PATCH), changelog(PATCH, 'One.', '', '### Removed', '', '- Alpha.')), UNTAGGED);
    assert.strictEqual(code, 1);
    assert.strictEqual(said.filter((l) => /^CHANGELOG\.md:7: .*"Removed"/.test(l)).length, 1);
    assert.strictEqual(said.filter((l) => /^CHANGELOG\.md:9: .*title in bold/.test(l)).length, 1);
  });

  test('a tagged version passes whatever its notes say, and says there is nothing to check', (t) => {
    for (const notes of [changelog(PATCH, '### Removed'), changelog('1.2.2', ...GOOD)]) {
      const { code, said } = run(folder(t, pkg(PATCH), notes), TAGGED);
      assert.strictEqual(code, 0);
      assert.match(said.join('\n'), /v1\.2\.3 is already tagged on GitHub, so there is nothing to check/);
    }
  });

  test('it fails with the reason when the tags cannot be read, however good the notes', (t) => {
    const { code, said } = run(folder(t, pkg(PATCH), changelog(PATCH, ...GOOD)), () => { throw new Error('could not reach the host'); });
    assert.strictEqual(code, 1);
    assert.match(said.join('\n'), /could not read the tags on GitHub: could not reach the host/);
  });

  test('it fails with the reason when the version cannot be read, and asks GitHub nothing', (t) => {
    for (const bad of [null, 'not json', 'null', '{}', pkg('next'), pkg('1.2'), pkg(123)]) {
      const { code, said } = run(folder(t, bad, changelog(PATCH, ...GOOD)), () => assert.fail('GitHub was asked'));
      assert.strictEqual(code, 1, String(bad));
      assert.match(said.join('\n'), /could not read the version in package\.json/, String(bad));
    }
  });

  test('it fails with the reason when an untagged version has no notes', (t) => {
    for (const notes of [changelog('1.2.2', ...GOOD), changelog('1.2.30', ...GOOD), '']) {
      const { code, said } = run(folder(t, pkg(PATCH), notes), UNTAGGED);
      assert.strictEqual(code, 1);
      assert.match(said.join('\n'), /CHANGELOG\.md has no notes for 1\.2\.3/);
    }
  });

  test('it fails with the reason when the changelog cannot be read', (t) => {
    const { code, said } = run(folder(t, pkg(PATCH), null), UNTAGGED);
    assert.strictEqual(code, 1);
    assert.match(said.join('\n'), /could not read CHANGELOG\.md/);
  });

  test('run as a command, a failure is its exit code', (t) => {
    // A copy of the script beside a package.json with no version, so it stops
    // before it asks GitHub anything.
    const root = folder(t, '{}', null);
    fs.mkdirSync(path.join(root, 'scripts'));
    const script = path.join(root, 'scripts', 'check-release-notes.js');
    fs.copyFileSync(path.join(ROOT, 'scripts', 'check-release-notes.js'), script);
    const ran = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
    assert.strictEqual(ran.status, 1, ran.stderr);
    assert.match(ran.stdout + ran.stderr, /could not read the version in package\.json/);
  });
});

describe('the CI job that runs it', () => {
  test('the hygiene job runs it as a step of its own, on every run, and its failure counts', () => {
    const { hygiene } = readWorkflow('ci.yml').jobs;
    const steps = hygiene.steps.filter((s) => (s.run || '').includes('check-release-notes'));
    assert.deepStrictEqual(steps.map((s) => s.run), ['node scripts/check-release-notes.js']);
    assert.strictEqual(steps[0].if, undefined);
    assert.strictEqual(steps[0].continueOnError, undefined);
    assert.strictEqual(hygiene.if, undefined);
    assert.strictEqual(hygiene.continueOnError, undefined);
    assert.ok(REQUIRED_CI_CHECKS.includes(hygiene.name), `a release does not need the job "${hygiene.name}"`);
  });

  test('CI runs on each pull request and on main', () => {
    const on = read('.github', 'workflows', 'ci.yml').split('\non:\n')[1].split('\npermissions:')[0];
    assert.ok(on.includes('  push:\n    branches: [main]\n'));
    assert.ok(/^ {2}pull_request:\n(?! {4})/m.test(on));
  });
});

describe('the written standards', () => {
  const standards = () => {
    const section = read('CONTRIBUTING.md').split('\n### Changelog entry standards\n')[1];
    assert.ok(section, 'CONTRIBUTING.md no longer has its changelog standards');
    return section.split(/\n#{1,3} /)[0];
  };

  // The number each limit is written with, refusing one not written once.
  const PATTERNS = {
    sentences: /at most (\d+) sentences/gi,
    patchEntries: /at most (\d+) entries for a patch release/gi,
    minorEntries: /at most \d+ entries for a patch release and (\d+) for a minor release/gi,
    entryWords: /at most (\d+) words an entry/gi,
  };
  const limitsWritten = (text) => Object.fromEntries(Object.entries(PATTERNS).map(([limit, pattern]) => {
    const found = [...text.matchAll(pattern)];
    assert.strictEqual(found.length, 1, `the standards must give the limit "${limit}" once`);
    return [limit, Number(found[0][1])];
  }));

  test('each limit is the one the script holds notes to', () => {
    assert.deepStrictEqual(limitsWritten(standards()), LIMITS);
  });

  test('a limit that differs, or is missing, is noticed', () => {
    const text = standards();
    for (const limit of Object.keys(PATTERNS)) {
      const other = text.replace(PATTERNS[limit], (all, n) => all.replace(new RegExp(`${n}(?!.*\\b${n}\\b)`), String(Number(n) + 1)));
      assert.notDeepStrictEqual(limitsWritten(other), LIMITS, limit);
      assert.throws(() => limitsWritten(text.replace(PATTERNS[limit], '')), /must give the limit/, limit);
    }
  });

  test('5 and 10 stay the fewest entries to aim for', () => {
    assert.match(standards(), /aim for at least 5 and 10/i);
  });

  test('the sections and the words the script looks for are written there', () => {
    assert.ok(standards().includes(SECTIONS.map((s) => `\`### ${s}\``).join(', ').replace(/, (?=[^,]*$)/, ', and ')));
    assert.ok(standards().includes('"Updating is recommended"'));
  });

  test('each rule says what the script checks and what is left to a reader', () => {
    const marks = Object.fromEntries(standards().split('\n').filter((l) => l.startsWith('- **')).map((rule) => [
      rule.split('**')[1],
      [/\*Checked by the script/.test(rule) && 'script', /\*Left to a reader|; left to a reader/.test(rule) && 'reader'].filter(Boolean).join(' and '),
    ]));
    assert.deepStrictEqual(marks, {
      'Opening paragraph.': 'script and reader',
      'Sections.': 'script',
      'Bullets.': 'script and reader',
      'Bullet body.': 'script and reader',
      'Voice.': 'reader',
      'Granularity.': 'reader',
      'Internal changes.': 'reader',
      'Volume.': 'script and reader',
    });
  });

  test('the release guide lists the notes among the checks that come from CI', () => {
    const section = read('docs', 'RELEASING.md').split('\n## Which checks come from CI\n')[1].split('\n## ')[0];
    assert.match(section, /release's notes/);
    assert.match(section, /scripts\/check-release-notes\.js/);
  });
});
