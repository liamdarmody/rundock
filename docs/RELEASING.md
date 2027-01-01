# Releasing

A release is one pull request and four commands: bump, tag, the push of the
tag, and publish. The candidate carries its own version bump and promoted
changelog, CI runs the required checks on it, the release gate runs what CI
cannot on the same tree, and the merged commit is tagged. The commands and the reasons they are separate are documented at the
top of `scripts/release.js`.

```
npm run release -- bump <version>       # version + promoted changelog, committed with the candidate
...push the candidate and open its pull request; wait for CI to finish on it...
npm run walk                            # the release walk: use the product (the gate runs it too)
npm run release:gate                    # what CI cannot do, on the candidate's exact tree
...write the release summary in the pull request; where it flags a hands-on check, try the candidate from source...
npm run release -- signoff <version> --confirm <version>   # sign off this tree, at a terminal
...or, when the sign-off is given in chat, the agent records it with --on-instruction (see below)...
...merge the pull request...
npm run release -- tag <version>        # tag the merged commit, here only; it prints the push
git push origin refs/tags/v<version>    # push the tag, as its own bare command: this starts the build
npm run release -- publish <version> --confirm <version>   # publish the reviewed draft
```

## Steps that run outside the sandbox

An agent's commands usually run in a sandbox, and four of the steps cannot
work in there:

- `npm run walk`: it starts a browser.
- `npm run release:gate`: it starts a browser and reads the real runtime.
- `git push origin refs/tags/v<version>`: it needs the GitHub sign-in.
- `npm run release -- publish`: it starts `gh`, which cannot check GitHub's
  certificate in there.

`bump`, `signoff` and `tag` do not need to run outside it.

Run each of the four as one bare command. The sandbox leaves it outside when
its exclusions name it; otherwise it needs the person's approval to run
outside. An agent running the release gives the person this list at the start,
before the first step, so that each approval is expected.

## Tagging and the push

`release -- tag` checks the merged commit (on main, clean, the same as
`origin/main`, the version and the notes, the gate record and the sign-off),
creates the tag on it here, and stops. On a detached HEAD, a checkout on no
branch, it refuses and says to switch to main (`git switch main`). It never pushes. It prints the push on
a line of its own, exactly as it is to be run:

```
git push origin refs/tags/v<version>
```

Run that as one bare command, with nothing before or after it: no `cd`, no
`&&`, no pipe. The push is what starts the build, and it needs the credential
a sandboxed command does not have, which is why it is a step of its own. It
names the tag by its full ref, so a branch that shares the tag's name cannot
make the push ambiguous.

If the push fails, or is skipped, the tag stays here. Fix what stopped it and
push again. Running `release -- tag` again is safe too: it finds its own tag on
the commit being tagged, checks everything again, creates nothing new and
prints the push again. A tag left here on another commit, from an earlier run
or cut, is refused, naming both commits and the command that deletes it. Once
the tag is on the remote, `tag` refuses and says it has been pushed: its build
started then. A tag on the remote on another commit is refused too, naming
both commits: choose a new version, or recut (see [A recut](#a-recut)),
deleting it here and on the remote first.

## Which checks come from CI

CI runs the suite on Node 22 and 24, coverage with its floors, the browser
suite (E2E), typecheck and hygiene as required checks on the pull request.
Hygiene includes the release's notes: until the version is tagged,
`scripts/check-release-notes.js` checks them against the limits in
[Changelog entry standards](../CONTRIBUTING.md#changelog-entry-standards). The
release gate does not run them again. It asks GitHub for CI's results on the
exact tree it gates and refuses, naming the check, unless each of those jobs
passed there. A push or dispatched run counts for the tree of its commit; a
pull request run counts only when the branch already contains main, because CI
tests the merge, and that merge has the branch's tree only then. A job that
passed on a re-run counts, and so does a green job inside a run that was
cancelled overall.

The gate runs what CI cannot: the runtime truth captures (they need the real
CLI), the Electron steps (CI runs no Electron), the case-insensitive disk and
volume checks, smoke and personas against the stub and the live runtime, and
the packaged build's boot. Before any of them it names any process already
holding a port the smoke steps need.

## The version and the gate record

The candidate's `package.json` is exactly one release past the latest tag (the
next patch, minor or major), and the top heading of `CHANGELOG.md` names that
version: `npm run release -- bump <version>` writes both from the
`## Unreleased` section. The gate refuses any other version.

The gate record, `rundock-release-gate.json` in git's common directory,
records the tree the gate passed on. `release -- tag` accepts it when the
merged commit has that tree, so a merge that makes a new commit with the same
content needs no second gate, and any difference is refused. If main moved
under the pull request, the merged tree differs: run the gate again on main
once CI has finished there.

The common directory is shared by every worktree of the repository, so a gate
run in a release worktree is seen by the checkout of main that tags, with
nothing to copy, and the record can never be committed. There is one record
per repository: the last gate to pass is the one `tag` reads, and it is the
only place a pass is read from. A record there that cannot be read is
refused, naming the file, and nothing is read in its place: run the gate
again. Gates before this one wrote `.release-gate.json` in the folder they ran
in. `tag` never reads that file as a pass, since any folder can hold one:
when there is no record, the refusal names any it finds, in the checkout that
tags or in a worktree git lists, as written by an older gate, and the gate has
to be run again.

## The release summary

Once the gate has passed, the candidate gets a short summary in the release
pull request's description: what changed, what is risky, what was tested,
and whether a hands-on check is worth it. The summary flags the hands-on
check for this release. It is required when the release changes security,
permissions or data-loss behaviour, and optional otherwise. The pull
requests merged into the release are reported there too (see
[Pull requests and merges](#pull-requests-and-merges)).

## The hands-on check and its sign-off

Where the summary calls for a hands-on check, do it before the cut, and never
after the build: start Rundock from the release branch on your own machine,
signed in to the real runtime, and try the short test list for this release
in the browser. The desktop draft that `tag` builds is a final smoke test,
not the place to find a release blocker, because a finding there costs a
full recut.

Then sign the tree off. `release -- tag` refuses without a sign-off for
exactly the tree it tags, naming the command, whether or not the release
called for a hands-on check. A sign-off is given in one of two ways.

**In the terminal**, by running it yourself:

```
npm run release -- signoff <version> --confirm <version>
```

`--confirm` must name the version; the command refuses inside an agent
session (Claude Code sets `CLAUDECODE` for every command it runs); and it
asks one thing, an optional note, read from the controlling terminal, never
from stdin or arguments, so nothing can be piped into it and a shell without
a terminal is refused. Copying a printed command satisfies none of these.

**In chat**, by telling the agent running the release. The agent records it
with the words verbatim, on stdin, through a here-document whose quoted
delimiter keeps the shell from expanding anything in them:

```
npm run release -- signoff <version> --confirm <version> --on-instruction - <<'END_OF_SIGNOFF_WORDS'
<their words>
END_OF_SIGNOFF_WORDS
```

Everything between the first line and the closing `END_OF_SIGNOFF_WORDS`
line is recorded as given, backticks, `$` and quotes included; the newline
before it is not part of the words. If any line of the words is exactly
`END_OF_SIGNOFF_WORDS`, choose another delimiter, in both places: a line
that matches it ends the here-document early. `-` reads until the end of
input, so use it only with the here-document or a pipe: with a terminal on
stdin it is refused rather than left waiting. This is the form every
sign-off refusal prints.

The words can also be given inline, as the argument after the flag,
single-quoted: `--on-instruction '<their words>'`. A `'` inside the words
is then written `'\''`. Inline words that begin with `--` are refused,
because they read as the next flag; on stdin they are fine. Never put the
words in double quotes: the shell substitutes backticks and expands `$`
inside them before the command sees them.

This lifts the agent-session and terminal refusals and nothing else:
`--confirm` must still name the version, and the tree must be clean and
carry that version. Of the forms that could record something other than
the words given, every form the command can recognise is refused:
`--on-instruction=<their words>`, the flag given twice, the placeholder
`<their words>` left as printed, and words with nothing visible in them
(only whitespace, zero-width characters or a byte-order mark). It cannot
recognise words a shell has already rewritten
in double quotes, or a here-document cut short by its own delimiter, which
is why the forms above are the ones to use. Publishing is run the same way,
on an instruction given in chat, with `--confirm`.

**What each proves.** A terminal sign-off shows it was typed at the machine.
A chat sign-off records that an agent acted on an instruction given in chat:
it is an audit trail, not proof of who typed the words, because on one
machine under one identity nothing local can tell the two apart. Both bind
to the exact tree.

Either way the record goes to `rundock-release-signoff.json` in git's common
directory, with how it was given (`terminal` or `chat`), the tree, the
version, the time, and the note or the instruction. A sign-off made in a
worktree on the release branch is seen by the checkout that tags, and the
record can never be committed. The instruction stays in that local record:
the tag step logs only which kind of sign-off it accepted, and the words
never reach the tag, the build or the release notes. A record written before
sign-offs said how they were given counts as a terminal sign-off. A fix
merged after the sign-off changes the tree, so it needs signing off again,
and the hands-on check again where the summary calls for one.

**Tests go through the real handler.** Both blockers of the first 0.15.1 cut
passed every gate because their tests reached the store, not the handler
that the page and the runtime call. A test for a surface a release touches
drives the real entry point: the protocol dispatch table, the HTTP router, or
the spawned hook. `test/unit/rule-key-allows.test.js` saves each Code-mode
rule key through the `add_tool_allow` handler, and
`test/unit/putback-same-step.test.js` runs the real permission hook against
the real router; both fail on the code of that first cut.

## Pull requests and merges

Opening a pull request needs no separate go: once a change is ready, its
branch is pushed and the pull request opened.

An agent may merge a pull request when CI is green on it and an independent
review, by a reviewer that did not write the change, has passed. A person
merges any pull request that changes what releases the product or decides
whether it ships:

- anything under `.github/`;
- any script the release workflow, or the `release`, `release:gate` or
  `walk` npm scripts, run or load, including `scripts/release*.js`,
  `scripts/verify-release-draft.js` and everything under `scripts/walk/`;
- the `package.json` entries for those npm scripts;
- the repository's settings.

Merges are reported in the release summary.

## A recut

To recut an unpublished draft: delete the draft release, delete the tag here
and on the remote (`git tag -d v<version>`, `git push origin :refs/tags/v<version>`),
merge the fix with its note under the release's changelog heading, run the gate
on main once CI is green there, sign the fixed tree off (trying it from
source first where the summary calls for a hands-on check), tag again, and
push the tag, as before, with the bare command `tag` prints.
With the tag gone, the version on main is one release past the latest tag
again, which is all the gate asks.

## The release walk

`npm run walk` is a scripted session that uses the release candidate the way
a person does, before the release gate and the merge. It boots `server.js` from source on a fresh
scratch workspace with a scratch `HOME` and the stub runtime first on `PATH`,
drives the real page through Playwright over the real socket and HTTP
surfaces, and reads the disk the server wrote. Every step records PASS or
FAIL with a screenshot, a step whose precondition is missing fails by name
with the reason and takes its dependents with it, and the command exits
non-zero when any step failed.

It walks the surfaces the release touches: the two example packages
installed from their GitHub tags (`liamdarmody/lean-agent-team` as agents
and skills, `liamdarmody/rundock-csv-extension` as a sandboxed renderer,
each checked against the expectations stated in `scripts/walk/repos.js`
before the product is touched), the extension rendering, disabled and
uninstalled, a pin made from the editor header and opened from the rail, the
map filtered to one file and clicked, and a routine created through the
editor and run by hand.

**It needs network access to GitHub**, because the installs clone the real
tagged repositories. It runs locally on the release engineer's machine, not
in CI, and it is a step of the release gate, so a walk that has rotted fails
the gate instead of being skipped. Its checks of where the product keeps
things (a package card's key, the pins file) are held to the product's own
code by `test/unit/release-walk-checks.test.js`, so a move in the product
turns a unit test red before it turns the walk red.

**The report is attached to the release pull request.** The walk writes
`.walk/report.md` and `.walk/report.json` (the directory is ignored by git),
naming the server commit, the tags installed, and for each step its verdict,
its screenshot path and, on failure, the reason. Attach `report.md` to the
release pull request, with the screenshots for any step that failed and was
judged acceptable. A walk with a failed step is a reason not to merge the
release until the failure is understood.

The runner lives under `scripts/walk/`: `runner.js` is the step engine
(pinned by `test/unit/release-walk.test.js`), `steps.js` the walked steps,
`workspace.js` the seeded scratch workspace, `repos.js` the repository
expectations, and `run.js` the entry the npm script names.
