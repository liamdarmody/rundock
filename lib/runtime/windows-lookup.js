'use strict';
// WHICH COPY A WINDOWS LOOKUP FOUND.
//
// `where.exe` prints in the console's code page, and Rundock reads that as
// UTF-8. So the path of a copy in a folder whose name has letters outside
// plain English can come back misread, and name no file: each such letter as
// U+FFFD, or as `?` where the code page can't write it. Rereading the bytes
// can't put back a letter that was never printed, so the rule is the file
// itself: when the one `where.exe` named isn't there, the copy is looked for
// in PATH's own folders, whose names Rundock has as they are.
//
// That search is for a fixed file name in the absolute folders on PATH only,
// never the current folder or a relative one, and it starts no program.
const fs = require('fs');
const { win32 } = require('path');

// A file, or a link to one. A link is never followed to find out: a Windows
// app's own alias can't be followed, and starts. A look that fails is a no.
function isThere(file) {
  try {
    const found = fs.lstatSync(file);
    return found.isFile() || found.isSymbolicLink();
  } catch { return false; }
}

// A drive's path, C:\x or C:/x, or a network one, \\server\share. Not \x or
// C:x, which depend on the current folder.
const ABSOLUTE = /^(?:[a-z]:[\\/]|\\\\)/i;

// The folders on `env`'s PATH that are looked in, in order. Windows names the
// variable in any case, and where two keys name it a child is given the first
// in sorted order, so that is the one `where.exe` searched.
function foldersOnPath(env) {
  const name = Object.keys(env).sort().find((key) => key.toUpperCase() === 'PATH');
  return String((name && env[name]) || '').split(';')
    .map((entry) => entry.replace(/^"(.*)"$/s, '$1'))
    .filter((entry) => ABSOLUTE.test(entry));
}

// The copy of `command` that `output`, what `where.exe` printed, names: a
// claude.exe from the PowerShell installer wins over an npm claude.cmd. When
// that file isn't there, the copy on `env`'s PATH, chosen the same way, or the
// one it named when PATH holds none. Null when it named nothing.
function copyFound(command, output, { env, isThere: there }) {
  const lines = String(output).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const ending = (ext) => lines.find((line) => line.toLowerCase().endsWith(ext));
  const named = ending('.exe') || ending('.cmd') || lines[0] || null;
  if (!named || there(named)) return named;
  let cmd = null;
  for (const folder of foldersOnPath(env)) {
    const at = (ext) => win32.join(folder, command + ext);
    if (there(at('.exe'))) return at('.exe');
    if (!cmd && there(at('.cmd'))) cmd = at('.cmd');
  }
  return cmd || named;
}

module.exports = { copyFound, isThere };
