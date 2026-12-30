#!/usr/bin/env node
'use strict';

/**
 * Check a release's notes against the changelog standards a script can measure.
 *
 * The notes are the section of CHANGELOG.md for the version in package.json,
 * and the standards are "Changelog entry standards" in CONTRIBUTING.md, which
 * marks each rule as checked here or left to a reader. Once a version is
 * tagged its notes cannot change without cutting the release again, so the
 * rules are checked before that.
 */

// The numbers CONTRIBUTING.md gives. A test holds the two together.
const LIMITS = { sentences: 3, patchEntries: 10, minorEntries: 15, entryWords: 120 };
const SECTIONS = ['Added', 'Changed', 'Fixed'];

const ENTRY = /^(?:[-*+]|\d+[.)])(?=\s|$)/;
const TITLE = /^- \*\*\S(?:(?!\*\*)[^])*:\*\*\s/;
// Code in backticks, closed by as many as opened it, within one paragraph.
const CODE = /(?<!`)(`+)(?!`)(?:(?!\n\s*\n)[^])*?(?<!`)\1(?!`)/g;
const SENTENCE_END = /[.?!]["'”’»)\]}]*(?=\s|$)/g;
const UPDATING = /\bupdating[\s*_]+is[\s*_]+recommended\b/gi;

const countSentences = (text) => (text.replace(CODE, 'code').match(SENTENCE_END) || []).length;
const countWords = (text) => text.split(/\s+/).filter(Boolean).length;

/** The most entries a release may have, by its kind, or null for a major one. */
function entryLimit(version) {
  const [, minor, patch] = version.split('.').map(Number);
  if (patch) return { kind: 'patch', most: LIMITS.patchEntries };
  return minor ? { kind: 'minor', most: LIMITS.minorEntries } : null;
}

/**
 * Every fault in a version's notes, as `{ line, message }` in line order with
 * lines numbered as in the changelog, or null when it has no notes.
 */
function faultsIn(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## ${version}:`));
  if (start === -1) return null;
  const next = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  const notes = lines.slice(start, next === -1 ? undefined : next);

  const faults = [];
  const fault = (at, message) => faults.push({ line: start + at + 1, message });
  const opening = [];
  const sections = [];
  const entries = [];
  let entry = null;
  notes.forEach((text, at) => {
    if (at === 0) return;
    const section = /^###(?:\s+(.*))?$/.exec(text);
    if (section) sections.push({ at, name: (section[1] || '').trim(), entries: 0 });
    if (!sections.length) opening.push(text);
    if (/^#{1,6}(?:\s|$)/.test(text)) {
      entry = null;
    } else if (ENTRY.test(text)) {
      entry = { at, lines: [text] };
      entries.push(entry);
      if (sections.length) sections[sections.length - 1].entries++;
      else fault(at, 'an entry before the first section: put it under Added, Changed or Fixed');
    } else if (entry) {
      entry.lines.push(text);
    }
  });

  const sentences = countSentences(opening.join('\n'));
  if (!sentences) fault(0, 'the opening has no sentences: say what the user now experiences');
  if (sentences > LIMITS.sentences) fault(0, `the opening has ${sentences} sentences, and the limit is ${LIMITS.sentences}`);

  sections.forEach(({ at, name, entries: count }, i) => {
    const before = sections.slice(0, i).map((s) => s.name);
    const place = SECTIONS.indexOf(name);
    if (place === -1) fault(at, `the section "${name}" is not one of ${SECTIONS.join(', ')}`);
    else if (before.includes(name)) fault(at, `the section "${name}" appears twice`);
    else if (before.some((b) => SECTIONS.indexOf(b) > place)) fault(at, `the section "${name}" is out of order: the order is ${SECTIONS.join(', ')}`);
    if (!count) fault(at, `the section "${name}" has no entries: leave it out`);
  });

  const limit = entryLimit(version);
  if (limit && entries.length > limit.most) {
    fault(entries[limit.most].at, `the notes have ${entries.length} entries, and the limit for a ${limit.kind} release is ${limit.most}`);
  }
  for (const { at, lines: body } of entries) {
    const text = body.join('\n');
    const count = countWords(text.replace(ENTRY, ''));
    if (count > LIMITS.entryWords) fault(at, `the entry has ${count} words, and the limit is ${LIMITS.entryWords}`);
    if (!TITLE.test(text)) fault(at, 'the entry must start with a title in bold ending in a colon, as "- **Title:** " does');
  }

  const whole = notes.join('\n');
  for (const { index } of whole.matchAll(UPDATING)) {
    fault(whole.slice(0, index).split('\n').length - 1, 'take out the words "Updating is recommended", and mention updating only when someone is at risk if they wait');
  }
  return faults.sort((a, b) => a.line - b.line);
}

module.exports = { LIMITS, SECTIONS, faultsIn };
