'use strict';
// WHICH COPY A WINDOWS LOOKUP FOUND (lib/runtime/windows-lookup.js).
//
// `where.exe` prints in the console's code page and Rundock reads that as
// UTF-8, so the path of a copy in a folder whose name has letters outside
// plain English can come back misread, naming no file. Only then is the copy
// looked for, by its fixed name, in the absolute folders on PATH.
//
// Every path is in its Windows form and every look at the disk is stood in, so
// this runs the same on every platform; isThere alone is run on real files.
const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir, cleanup } = require('../helpers/workspace.js');

after(cleanup);

const MODULE = path.join(__dirname, '..', '..', 'lib', 'runtime', 'windows-lookup.js');

// Asserted before every use, so with the module missing each test fails on
// this assertion rather than on a thrown require.
function load() {
  let found = null;
  try { found = require.resolve(MODULE); } catch { /* asserted next */ }
  assert.ok(found, 'lib/runtime/windows-lookup.js is there to load');
  return require(MODULE);
}

// Each folder name, what its misreading holds, the bytes `where.exe` printed
// for it in code page 437, and what those are read as. The last is valid text
// that merely names no file.
const MISREADINGS = [
  ['Zo\u00eb', 'U+FFFD', [0x5a, 0x6f, 0x89], 'Zo\ufffd'],
  ['Jos\u00e9 Nu\u00f1ez', 'U+FFFD twice', [0x4a, 0x6f, 0x73, 0x82, 0x20, 0x4e, 0x75, 0xa4, 0x65, 0x7a], 'Jos\ufffd Nu\ufffdez'],
  ['\u65e5\u672c', '?? alone', [0x3f, 0x3f], '??'],
  ['Zo\u00eb', 'neither U+FFFD nor ?, only valid text', Buffer.from('Zo\u2030'), 'Zo\u2030'],
];
const folderOf = (name) => `C:\\Users\\${name}\\.local\\bin`;
const REAL = `${folderOf('Zo\u00eb')}\\claude.exe`;
const MISREAD = `${folderOf('Zo\ufffd')}\\claude.exe`;

// A look at the disk that finds only `files`, with every file asked about.
function disk(...files) {
  const asked = [];
  return { asked, isThere: (file) => { asked.push(file); return files.includes(file); } };
}

// An environment that records every look at it.
function watched(env = {}) {
  const looks = [];
  const look = (what) => (target, ...rest) => { looks.push(what); return Reflect[what](target, ...rest); };
  return { looks, env: new Proxy(env, { get: look('get'), has: look('has'), ownKeys: look('ownKeys'), getOwnPropertyDescriptor: look('getOwnPropertyDescriptor') }) };
}

// One choice, for `output`, with `files` there and PATH as `entries`.
function choose(output, { command = 'claude', files = [], entries = [], env = { PATH: entries.join(';') } } = {}) {
  const { copyFound } = load();
  const there = disk(...files);
  return { answer: copyFound(command, output, { env, isThere: there.isThere }), asked: there.asked };
}

describe('the file where.exe named, when it is there', () => {
  test('the choice is the first line ending .exe in any case, else the first ending .cmd, else the first line, each trimmed', () => {
    const cases = [
      ['C:\\npm\\claude\r\nC:\\npm\\claude.cmd\r\nC:\\a\\claude.EXE\r\nC:\\b\\claude.exe\r\n', 'C:\\a\\claude.EXE'],
      ['C:\\npm\\claude\r\n  C:\\npm\\claude.Cmd \r\nC:\\b\\claude.cmd\r\n', 'C:\\npm\\claude.Cmd'],
      ['\r\n  C:\\npm\\claude  \nC:\\b\\claude\n', 'C:\\npm\\claude'],
    ];
    for (const [output, named] of cases) {
      for (const printed of [output, Buffer.from(output)]) {
        assert.deepStrictEqual(choose(printed, { files: [named] }), { answer: named, asked: [named] });
      }
    }
  });

  test('when it is there it is returned, and neither the environment nor any other file is looked at', () => {
    const { copyFound } = load();
    const there = disk(MISREAD, REAL);
    const env = watched({ PATH: folderOf('Zo\u00eb') });
    assert.strictEqual(copyFound('claude', `${MISREAD}\r\n`, { env: env.env, isThere: there.isThere }), MISREAD);
    assert.deepStrictEqual(there.asked, [MISREAD], 'the one file it named');
    assert.deepStrictEqual(env.looks, [], 'and nothing of the environment');
  });
});

describe('PATH, when the file where.exe named is not there', () => {
  for (const name of ['PATH', 'Path', 'path']) {
    test(`PATH is read from an environment that names it ${name}`, () => {
      assert.strictEqual(choose(MISREAD, { env: { APPDATA: 'C:\\x', [name]: folderOf('Zo\u00eb'), PATHEXT: '.EXE' }, files: [REAL] }).answer, REAL);
    });
  }

  test('where two keys name PATH, the one a child is given, first in sorted order, is read', () => {
    const { asked } = choose(MISREAD, { env: { Path: 'C:\\b', PATH: 'C:\\a' } });
    assert.deepStrictEqual(asked, [MISREAD, 'C:\\a\\claude.exe', 'C:\\a\\claude.cmd']);
  });

  test('each entry is looked in, in order, for the command\'s .exe and then its .cmd', () => {
    const { answer, asked } = choose(MISREAD, { command: 'codex', entries: ['C:\\a', 'D:/b', '\\\\server\\share'], files: [] });
    assert.deepStrictEqual(asked, [MISREAD,
      'C:\\a\\codex.exe', 'C:\\a\\codex.cmd', 'D:\\b\\codex.exe', 'D:\\b\\codex.cmd',
      '\\\\server\\share\\codex.exe', '\\\\server\\share\\codex.cmd']);
    assert.strictEqual(answer, MISREAD);
  });

  test('the first .exe on any entry is returned, though a .cmd is on an earlier one', () => {
    const files = ['C:\\a\\claude.cmd', 'C:\\b\\claude.exe', 'C:\\c\\claude.exe'];
    assert.strictEqual(choose(MISREAD, { entries: ['C:\\a', 'C:\\b', 'C:\\c'], files }).answer, 'C:\\b\\claude.exe');
  });

  test('with no .exe on any entry the first .cmd is returned', () => {
    const files = ['C:\\b\\claude.cmd', 'C:\\c\\claude.cmd'];
    assert.strictEqual(choose(MISREAD, { entries: ['C:\\a', 'C:\\b', 'C:\\c'], files }).answer, 'C:\\b\\claude.cmd');
  });

  test('one pair of surrounding double quotes is taken off an entry', () => {
    const { answer, asked } = choose(MISREAD, { entries: ['"C:\\Program Files\\a"', '""C:\\b""', '"C:\\c'], files: ['C:\\Program Files\\a\\claude.exe'] });
    assert.strictEqual(answer, 'C:\\Program Files\\a\\claude.exe');
    assert.deepStrictEqual(asked, [MISREAD, 'C:\\Program Files\\a\\claude.exe']);
    assert.deepStrictEqual(choose(MISREAD, { entries: ['""C:\\b""', '"C:\\c', '"'] }).asked, [MISREAD], 'one pair, and only a pair');
  });

  test('with no copy on PATH the choice where.exe gave is returned', () => {
    const output = `C:\\npm\\claude\r\n${MISREAD}\r\n`;
    assert.strictEqual(choose(output, { entries: ['C:\\a', 'C:\\b'] }).answer, MISREAD);
    assert.strictEqual(choose(output, { env: {} }).answer, MISREAD, 'nor when there is no PATH at all');
    assert.strictEqual(choose(output, { env: { PATH: '' } }).answer, MISREAD, 'nor when it is empty');
  });

  test('with no lines at all the answer is null, and PATH is not read', () => {
    const { copyFound } = load();
    for (const output of ['', '\r\n', ' \n\t\r\n ', Buffer.alloc(0)]) {
      const env = watched({ PATH: folderOf('Zo\u00eb') });
      const there = disk(REAL);
      assert.strictEqual(copyFound('claude', output, { env: env.env, isThere: there.isThere }), null);
      assert.deepStrictEqual([env.looks, there.asked], [[], []]);
    }
  });
});

describe('only an absolute entry is looked in', () => {
  const entries = [
    ['a drive path with a backslash', 'C:\\x', 'C:\\x\\claude.exe'],
    ['a drive path with a slash', 'c:/x', 'c:\\x\\claude.exe'],
    ['a drive\'s root', 'C:\\', 'C:\\claude.exe'],
    ['a network path', '\\\\server\\share', '\\\\server\\share\\claude.exe'],
  ];
  for (const [what, entry, file] of entries) {
    test(`${what} is looked in`, () => {
      assert.strictEqual(choose(MISREAD, { entries: [entry], files: [file] }).answer, file);
    });
  }

  // Each with a copy there, however the folder is put together with the name.
  const passed = [['an empty entry', ''], ['the current folder', '.'], ['a relative folder', 'bin'], ['a folder beside the current one', '..\\bin'],
    ['a folder with no drive', '\\x'], ['a drive\'s current folder', 'C:x']];
  for (const [what, entry] of passed) {
    test(`${what} is passed over: ${JSON.stringify(entry)}`, () => {
      const { copyFound } = load();
      for (const written of [entry, `"${entry}"`]) {
        const asked = [];
        const isThere = (file) => { asked.push(file); return file !== MISREAD; };
        assert.strictEqual(copyFound('claude', MISREAD, { env: { PATH: written }, isThere }), MISREAD, 'the choice where.exe gave');
        assert.deepStrictEqual(asked, [MISREAD], 'and nothing looked for there');
      }
    });
  }

  test('an absolute entry after ones that are passed over is still looked in', () => {
    const { answer, asked } = choose(MISREAD, { entries: [...passed.map(([, entry]) => entry), 'C:\\a'], files: ['C:\\a\\claude.exe'] });
    assert.strictEqual(answer, 'C:\\a\\claude.exe');
    assert.deepStrictEqual(asked, [MISREAD, 'C:\\a\\claude.exe']);
  });
});

describe('a misread folder name', () => {
  for (const [name, holds, bytes, misread] of MISREADINGS) {
    test(`the copy on PATH in a folder named ${name} is returned when its name is misread and holds ${holds}`, () => {
      for (const ext of ['.exe', '.cmd']) {
        const real = `${folderOf(name)}\\claude${ext}`;
        assert.strictEqual(choose(`${folderOf(misread)}\\claude${ext}\r\n`, { entries: ['C:\\Windows', folderOf(name)], files: [real] }).answer, real);
      }
      assert.strictEqual(Buffer.from(bytes).toString('utf8'), misread, 'sanity: what the bytes printed for it are read as');
    });
  }
});

// Links need a permission some Windows accounts lack.
const NO_LINKS = (() => {
  const dir = makeTempDir('windows-lookup-links-');
  try { fs.symlinkSync(path.join(dir, 'target'), path.join(dir, 'link')); return false; } catch (e) {
    if (e.code === 'EPERM') return 'this account cannot make links';
    throw e;
  }
})();

// fs.lstatSync stood in while `run` runs, and put back.
function withLstat(lstatSync, run) {
  const real = fs.lstatSync;
  fs.lstatSync = lstatSync;
  try { return run(); } finally { fs.lstatSync = real; }
}

describe('isThere', () => {
  test('a file is there', () => {
    const { isThere } = load();
    const file = path.join(makeTempDir('windows-lookup-'), 'claude.exe');
    fs.writeFileSync(file, '');
    assert.strictEqual(isThere(file), true);
  });

  test('a link to a file is there', { skip: NO_LINKS }, () => {
    const { isThere } = load();
    const dir = makeTempDir('windows-lookup-');
    fs.writeFileSync(path.join(dir, 'real.exe'), '');
    fs.symlinkSync(path.join(dir, 'real.exe'), path.join(dir, 'claude.exe'));
    assert.strictEqual(isThere(path.join(dir, 'claude.exe')), true);
  });

  test('a link is never followed to find out, so one that cannot be followed is there', { skip: NO_LINKS }, () => {
    const { isThere } = load();
    const dir = makeTempDir('windows-lookup-');
    fs.symlinkSync(path.join(dir, 'nowhere.exe'), path.join(dir, 'claude.exe'));
    assert.strictEqual(isThere(path.join(dir, 'claude.exe')), true);
  });

  test('a folder is not there', () => {
    assert.strictEqual(load().isThere(makeTempDir('windows-lookup-')), false);
  });

  test('nothing is not there', () => {
    const { isThere } = load();
    const dir = makeTempDir('windows-lookup-');
    for (const file of [path.join(dir, 'claude.exe'), path.join(dir, 'gone', 'claude.exe'), '']) assert.strictEqual(isThere(file), false);
  });

  test('a look that fails is not there, and is never thrown', () => {
    const { isThere } = load();
    const file = path.join(makeTempDir('windows-lookup-'), 'claude.exe');
    fs.writeFileSync(file, '');
    for (const code of ['EACCES', 'EPERM', 'EBUSY', 'UNKNOWN']) {
      const fails = () => { throw Object.assign(new Error(code), { code }); };
      assert.strictEqual(withLstat(fails, () => isThere(file)), false, code);
    }
    for (const bad of [`${file}\0`, undefined, null, 7]) assert.strictEqual(isThere(bad), false, 'nor one given nothing it can look at');
    assert.strictEqual(isThere(file), true, 'sanity: the file was there all along');
  });
});

describe('nothing is started and nothing thrown', () => {
  const STARTS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];

  test('whatever the text, copyFound answers with a path or null, and starts no program', (t) => {
    const { copyFound, isThere } = load();
    const started = [];
    const real = STARTS.map((name) => [name, childProcess[name]]);
    t.after(() => { for (const [name, fn] of real) childProcess[name] = fn; });
    for (const name of STARTS) childProcess[name] = () => { started.push(name); throw new Error(`${name} was started`); };
    const texts = ['', '\0', 'C:\\a\0\\claude.exe', '\ud800', '"', '??', '\ufffd', '%PATH%', '..\\..\\claude.exe', 'con', '\\\\', 'C:', '$(whoami)', '`x`',
      '\r', '\n\n\r\n', 'x'.repeat(100000), 'a\n'.repeat(5000), Buffer.from(Array.from({ length: 256 }, (_, i) => i))];
    for (const text of texts) {
      for (const PATH of [undefined, '', ';;', '"', '""', 'C:\\a\0;C:\\b', '\ud800;C:\\\ud800', String(text)]) {
        const answer = copyFound('claude', text, { env: { PATH }, isThere });
        assert.ok(answer === null || (typeof answer === 'string' && answer !== ''), 'a path or null');
      }
    }
    assert.deepStrictEqual(started, []);
  });
});

// ── The two that start chats ──

// A lookup that prints `output` (or throws it, when it is an error) for the
// `expected` command, with every command asked recorded. Anything else throws,
// as a program that isn't there would.
function lookup(expected, output) {
  const asked = [];
  const execSync = (cmd) => {
    asked.push(cmd);
    if (cmd !== expected || output instanceof Error) throw output instanceof Error ? output : new Error(`${cmd}: not found`);
    return output;
  };
  return { asked, execSync };
}

// process.env stood in while `run` runs, and put back.
function withEnv(env, run) {
  const real = process.env;
  process.env = env;
  try { return run(); } finally { process.env = real; }
}

// A private copy of the runtime, so a path it found never carries from one
// test into the next.
const CLAUDE_LIB = require.resolve('../../lib/runtime/claude.js');
function freshClaude() {
  const cached = require.cache[CLAUDE_LIB];
  delete require.cache[CLAUDE_LIB];
  const mod = require(CLAUDE_LIB);
  delete require.cache[CLAUDE_LIB];
  if (cached) require.cache[CLAUDE_LIB] = cached;
  return mod;
}

// Each runtime's lookup of its binary: `asks` is what it runs on Windows and
// elsewhere, and `resolver` a lookup on `platform`, given an environment, that
// reads what `exec` prints and looks for files with `isThere`.
const RUNTIMES = [
  { name: 'resolveClaudeBin', command: 'claude',
    resolver: ({ platform, env, execSync, isThere }) => {
      const rt = freshClaude();
      rt.wireClaudeRuntimeDeps({ lookupPlatform: () => platform, execSync, isThere });
      return () => withEnv(env, () => rt.resolveClaudeBin());
    } },
  { name: 'resolveCodexBin', command: 'codex',
    resolver: ({ platform, env, execSync, isThere }) => () => require('../../codex.js').resolveCodexBin({ platform, env, execSync, isThere }) },
];

for (const { name, command, resolver } of RUNTIMES) {
  describe(`${name} on Windows`, () => {
    for (const ext of ['.exe', '.cmd']) {
      test(`${name} finds a ${command}${ext} where.exe misread by its real path, for each name`, () => {
        for (const [folder, , , misread] of MISREADINGS) {
          const real = `${folderOf(folder)}\\${command}${ext}`;
          const asked = lookup(`where.exe ${command}`, `${folderOf(misread)}\\${command}${ext}\r\n`);
          const resolve = resolver({ platform: 'win32', env: { Path: `C:\\Windows;${folderOf(folder)}` }, execSync: asked.execSync, isThere: disk(real).isThere });
          assert.strictEqual(resolve(), real, folder);
          assert.deepStrictEqual(asked.asked, [`where.exe ${command}`], 'one lookup, and nothing else run');
        }
      });
    }

    test(`${name}, with the file where.exe named there, returns it and reads no PATH`, () => {
      const output = `C:\\npm\\${command}\r\nC:\\npm\\${command}.cmd\r\nC:\\a\\${command}.exe\r\n`;
      const there = disk(`C:\\a\\${command}.exe`, `C:\\b\\${command}.exe`);
      const env = watched({ PATH: 'C:\\b' });
      const resolve = resolver({ platform: 'win32', env: env.env, execSync: lookup(`where.exe ${command}`, output).execSync, isThere: there.isThere });
      assert.strictEqual(resolve(), `C:\\a\\${command}.exe`);
      assert.deepStrictEqual(there.asked, [`C:\\a\\${command}.exe`], 'the one file it named is looked at');
      assert.deepStrictEqual(env.looks, []);
    });

    test(`${name}, with no copy on PATH either, returns what where.exe gave`, () => {
      const there = disk();
      const resolve = resolver({ platform: 'win32', env: { PATH: 'C:\\a' }, execSync: lookup(`where.exe ${command}`, `${MISREAD}\r\n`).execSync, isThere: there.isThere });
      assert.strictEqual(resolve(), MISREAD);
      assert.deepStrictEqual(there.asked, [MISREAD, `C:\\a\\${command}.exe`, `C:\\a\\${command}.cmd`]);
    });

    // Passes before the change, by design: it pins what stays as it was. Its
    // sibling `${name} finds a ${command}.exe where.exe misread by its real
    // path, for each name` fails there.
    test(`${name}, when the Windows lookup fails or names nothing, returns ${command} and looks no further`, () => {
      for (const output of [new Error('not found'), '', '\r\n']) {
        const there = disk(`C:\\a\\${command}.exe`);
        const env = watched({ PATH: 'C:\\a' });
        const resolve = resolver({ platform: 'win32', env: env.env, execSync: lookup(`where.exe ${command}`, output).execSync, isThere: there.isThere });
        assert.strictEqual(resolve(), command);
        assert.deepStrictEqual([there.asked, env.looks], [[], []]);
      }
    });
  });

  // Passes before the change, by design: it pins what stays as it was. Its
  // sibling `${name} finds a ${command}.exe where.exe misread by its real
  // path, for each name` fails there.
  test(`${name} on macOS and Linux uses which's answer as it is, and neither the file nor PATH is looked at`, () => {
    for (const platform of ['darwin', 'linux']) {
      const there = disk(`C:\\a\\${command}.exe`);
      const env = watched({ PATH: 'C:\\a' });
      const asked = lookup(`which ${command}`, `/opt/example/bin/${command}\n`);
      const resolve = resolver({ platform, env: env.env, execSync: asked.execSync, isThere: there.isThere });
      assert.strictEqual(resolve(), `/opt/example/bin/${command}`);
      assert.deepStrictEqual(asked.asked, [`which ${command}`]);
      assert.deepStrictEqual([there.asked, env.looks], [[], []], platform);
    }
  });
}

describe('the copy of Claude Code found', () => {
  test('a real path found for a misread one is kept for the next call', () => {
    const asked = lookup('where.exe claude', `${MISREAD}\r\n`);
    const there = disk(REAL);
    const rt = freshClaude();
    rt.wireClaudeRuntimeDeps({ lookupPlatform: () => 'win32', execSync: asked.execSync, isThere: there.isThere });
    const env = { PATH: folderOf('Zo\u00eb') };
    assert.strictEqual(withEnv(env, () => rt.resolveClaudeBin()), REAL);
    const looks = there.asked.length;
    assert.strictEqual(withEnv({}, () => rt.resolveClaudeBin()), REAL, 'the same path, with PATH gone');
    assert.deepStrictEqual(asked.asked, ['where.exe claude'], 'looked up once');
    assert.strictEqual(there.asked.length, looks, 'and looked for once');
  });

  test('it is let go when another look at the disk is stood in, so the lookup is asked again', () => {
    const asked = lookup('where.exe claude', `${MISREAD}\r\n`);
    const rt = freshClaude();
    rt.wireClaudeRuntimeDeps({ lookupPlatform: () => 'win32', execSync: asked.execSync, isThere: disk().isThere });
    const env = { PATH: folderOf('Zo\u00eb') };
    assert.strictEqual(withEnv(env, () => rt.resolveClaudeBin()), MISREAD);
    rt.wireClaudeRuntimeDeps({ isThere: disk(REAL).isThere });
    assert.strictEqual(withEnv(env, () => rt.resolveClaudeBin()), REAL);
    assert.deepStrictEqual(asked.asked, ['where.exe claude', 'where.exe claude']);
  });
});

describe('the copy of Codex found', () => {
  const real = `${folderOf('Zo\u00eb')}\\codex.exe`;

  test('with no environment given, the search reads the process\'s own', () => {
    const { execSync } = lookup('where.exe codex', `${folderOf('Zo\ufffd')}\\codex.exe\r\n`);
    const found = withEnv({ Path: folderOf('Zo\u00eb') }, () => require('../../codex.js').resolveCodexBin({ platform: 'win32', execSync, isThere: disk(real).isThere }));
    assert.strictEqual(found, real);
  });

  test('detectCodex asks the real copy for its version, found on the PATH of the environment it was given', () => {
    const asked = [];
    const execSync = (cmd) => {
      asked.push(cmd);
      if (cmd === 'where.exe codex') return `${folderOf('Zo\ufffd')}\\codex.exe\r\n`;
      if (cmd === `"${real}" --version`) return 'codex-cli 0.144.4\n';
      throw new Error(`${cmd}: not found`);
    };
    const found = require('../../codex.js').detectCodex({
      platform: 'win32', env: { PATH: folderOf('Zo\u00eb'), CODEX_HOME: makeTempDir('windows-lookup-codex-') },
      execSync, existsSync: () => false, isThere: disk(real).isThere,
    });
    assert.strictEqual(found.installed, true);
    assert.strictEqual(found.version, '0.144.4');
    assert.deepStrictEqual(asked, ['where.exe codex', `"${real}" --version`], 'one lookup and one version run, as before');
  });
});
