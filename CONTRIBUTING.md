# Contributing to Rundock

Rundock is early stage. Contributions are welcome, but please read this guide before opening a PR.

## Setting up the dev environment

**Requirements:**

- Node.js 22+ (search uses Node's built-in `node:sqlite`)
- Claude Code installed and signed in (`claude --version` to verify)
- Git
- Optional: the Codex CLI (`npm install -g @openai/codex`, then `codex login`) if you are working on the Codex runtime

**Setup:**

```bash
git clone https://github.com/liamdarmody/rundock.git
cd rundock
npm install
npm start
```

This starts the server and prints a link, `Rundock is running: http://localhost:3000/#c=…`; each browser needs it once, and pressing Enter in that terminal prints a new one. There is no build step. Changes to source files take effect on the next server restart (or page reload for frontend changes).

**Working in a git worktree.** A fresh worktree shares the repository's history but not its `node_modules`, so nothing runs in it until dependencies exist. Either run `npm install` in the worktree, or borrow the main checkout's install with a symlink, which is faster and gives both trees identical dependency versions:

```bash
git worktree add ../rundock-mybranch -b my-branch
ln -s "$(pwd)/node_modules" ../rundock-mybranch/node_modules
```

The symlink is gitignored along with the directory it points at, so it never reaches a commit. If your environment restricts network access at install time, the symlink route works fully offline; a plain `npm install` also survives a restricted network, because the one dependency fetched from outside the npm registry (`ffmpeg-static`, used only by the marketing capture pipeline) is optional, and an install without it still runs every test and the full gate. A worktree prepared either way runs `npm run precommit` unchanged.

## Code structure

Rundock is intentionally simple. A handful of source files, three runtime dependencies, no bundler.

| File | Purpose |
|---|---|
| `server.js` | Node.js HTTP + WebSocket server. Agent/skill discovery, runtime process management, delegation, transcripts, permissions, universal search wiring. |
| `search.js` | Universal search engine: SQLite FTS5 index (via Node's built-in `node:sqlite`) over workspace files and conversation sessions. Pure module, fully unit-testable. See ARCHITECTURE.md, Universal search. |
| `codex.js` | Codex runtime adapter: argv construction, output parsing, binary/auth/sandbox detection, error classification. Pure module, fully unit-testable. |
| `public/app.js` | Single-page client application. Streaming, delegation UI, permission cards, conversation management, search palette. |
| `public/code-language.js` | Language resolution for fenced code blocks (pure UMD module, unit-tested in Node). |
| `public/editor/` | The rich markdown editor: Tiptap-based modules for tables, review annotations (CriticMarkup), and the review panel, behind a byte-for-byte round-trip guarantee. |
| `public/index.html` | Layout, styles, and markup. Nav rail, sidebar, main panel, search palette. |

**Runtime dependencies:** `ws` (WebSocket library), `marked` (markdown renderer), and `electron-updater` (auto-update in the packaged app). Dev dependencies cover testing and packaging only (Playwright, jsdom, electron-builder).

## Reporting issues

Use the [issue templates](https://github.com/liamdarmody/rundock/issues/new/choose) on GitHub. Include steps to reproduce, expected behaviour, and actual behaviour. Screenshots help.

## Pull requests

Before opening a PR:

1. Check existing issues and PRs to avoid duplicating work.
2. For non-trivial changes, open an issue first to discuss the approach.
3. Keep PRs focused. One logical change per PR.

### Conventions

- **No build step.** Rundock ships plain JS. No transpilation, no bundling, no minification. Keep it that way.
- **Changelog entries go under `## Unreleased`.** New entries accumulate at the top of `CHANGELOG.md` under a single `## Unreleased` heading. Start the body with a `**Name:** <release name>` line so the release script can promote it to a titled heading at release time. The release script promotes `## Unreleased` to `## X.Y.Z: <Name> (YYYY-MM-DD)` when you run `npm run release -- bump X.Y.Z` on the release candidate. Entries follow the structure and voice rules in [Changelog entry standards](#changelog-entry-standards) below.
- **No new dependencies** without discussion. The two-dependency footprint is deliberate.
- **Vanilla JS only.** No frameworks, no TypeScript. The codebase is readable without tooling.
- **Commit messages:** Start with a verb in imperative mood. Keep the first line under 72 characters. Examples: `fix permission card timeout race condition`, `add workspace mode toggle to settings panel`.
- **UK spelling** in user-facing strings, comments, and documentation.
- **No internal references.** Comments, tests, and docs should read as plain descriptive language to any external contributor. Do not leave in run codenames, review-round, priority or acceptance-criteria labels (e.g. `P0-1`, `Review R1`, `KAN2`, `HARDEN1`, `AC-3`), private workspace paths, or owner-attributed decision notes. `npm run check:refs` scans the repo for these and runs in CI as the `Hygiene` job; it must pass before merge. If a match is a false positive, reword the line, or as a last resort add an inline `internal-refs-allow` marker. To catch these before you commit, install the optional local hook: `git config core.hooksPath scripts/hooks`.

  The scanner catches labels and paths. It cannot catch a sentence that is entirely ordinary English and still means nothing to somebody who has only this repository, so that half is a review question, not a regex: before opening the PR, read each comment you added and ask whether it helps a reader who has no access to any private document, person or process. A named example of the shape that slips through a scanner: a docblock recording that two acceptance criteria conflicted and that the project's owner ruled between them after a review raised it. Every word of it is plain English; none of it means anything outside the project. A ruling belongs in the project's own records; the code states behaviour, and a comment explains it on its own merits.

### Design conventions

Rundock's interface is built from a fixed set of tokens: colours, type sizes,
radii and durations, all declared in `public/styles/tokens.css`. Read
[DESIGN.md](docs/DESIGN.md) before writing CSS. It names every token with what
it is for, which is usually the question you actually have.

- **Use a token, do not invent a value.** `npm run lint:styles` fails when a
  colour, radius or duration literal appears outside `tokens.css` and is not
  explicitly allowed. It runs in CI and in the release gate.
- **Reach for meaning, not appearance.** `--danger` is for destructive actions
  and errors, not for things that happen to be red. Tokens chosen for their
  colour rather than their purpose are how a palette drifts.
- **Two rules decide a radius**, and they outrank the scale: an element inside a
  rounded container gets `inner = outer - padding`, and a radius over half the
  height is already a pill.
- **Both themes, every time.** Declare on `:root` and override on `body.light`.
  A token declared only in the light theme is undefined in dark, and an
  undefined custom property inherits silently rather than erroring.
- **Some literals are deliberate.** Shadow alphas, dark text on bright fills and
  one-off tints are recorded with their reasons in
  `test/tools/style-drift-allowlist.json`. Do not tidy them away; if you think
  one is wrong, change the reason in the same edit.
- **No styles in `index.html`.** Stylesheets live under `public/styles/`, and
  their link order in `index.html` is the cascade, so moving a link is a real
  change even when no rule text changes.

### Changelog entry standards

Every entry in `CHANGELOG.md` should follow the same shape so release notes read consistently from version to version. The mechanics of the `## Unreleased` heading are covered in Conventions above; this section covers the content. Until a version is tagged, CI checks its notes with `scripts/check-release-notes.js`; each rule below says what that script checks and what is left to a reader.

- **Opening paragraph.** At least 1 sentence and at most 3 sentences, describing what the user now experiences, written from the user's point of view rather than from the implementer's. Lead with the behaviour change, not with what was built. Don't add a general line such as "Updating is recommended": mention updating only when someone is at risk if they wait, and say why. *Checked by the script: the number of sentences, and the words "Updating is recommended"; left to a reader: the rest.*
- **Sections.** Use `### Added`, `### Changed`, and `### Fixed` in that order (per Keep a Changelog). Use each once, put every entry under one, and omit any section with no entries. *Checked by the script.*
- **Bullets.** Each bullet starts with a short title in bold followed by a colon: `- **Short user-visible behaviour title:** body`. The title is a behaviour statement, not an internal component name. *Checked by the script: the bold title and its colon; left to a reader: what the title says.*
- **Bullet body.** At most 120 words an entry, its title included. Use before-and-after framing where relevant ("was X, is now Y"). Be concrete and specific. Technical detail is welcome when it clarifies what actually changed, but it should support the behaviour description, not replace it. *Checked by the script: the number of words; left to a reader: the rest.*
- **Voice.** Plain UK English, user-facing. No marketing language. Refer to agents by their type or role (orchestrator, specialist, platform agent) rather than by workspace-specific names that would only be meaningful in the author's own workspace. *Left to a reader.*
- **Granularity.** Group by user-visible outcome, not by commit or backlog card. If the user experienced one problem and we shipped five commits to fix it, that is one changelog entry, not five. Ask: "Would the user have noticed this as a separate issue?" If not, merge it into the parent entry. *Left to a reader.*
- **Internal changes.** Scaffold improvements, release script fixes, and other tooling changes that users never see directly should be collapsed into a single grouped line (e.g. "Internal: scaffold and release pipeline improvements") or omitted entirely. The git log has the detail. *Left to a reader.*
- **Volume.** At most 10 entries for a patch release and 15 for a minor release; aim for at least 5 and 10. If you are over the limit, you are too granular. Write the changelog at release time from the Done column, not by accumulating one entry per commit during development. *Checked by the script: the most entries; left to a reader: the fewest, and the rest.*

### Testing your changes

Rundock has a substantial automated suite, and PRs are expected to keep it green and extend it:

- **`npm test`**: the full Node suite (500+ tests): unit tests for the pure modules, integration tests that drive the real server against stub runtime binaries, and an editor round-trip suite that boots the real editor under jsdom.
- **`npx playwright test`**: the browser-driven E2E suite. Blocking in CI; run it for any client-facing change.
- **`npm run test:coverage`**: server-side line coverage with a per-area breakdown.
- **`npx playwright test --config scripts/screenshots/look-view.config.mjs`**: one screenshot of one view of this checkout, against a sanitized demo workspace, so you (or a coding agent) can check a visible change without starting the app by hand. Options and examples are in [Look at one view](docs/browser-pass.md#look-at-one-view).

Expectations for a PR: the full suite green on Node 22 and 24 (CI checks both), new behaviour covered by tests (bug fixes include a regression test that fails before the fix), and byte-for-byte guarantees respected if you touch the editor. Then test by hand against a real workspace with agents: verify your change across the team, conversations, skills, and files views as relevant.

**The Code-mode suites need a folder outside every temp folder and git working tree** for their fixture: `/var/tmp` where it is writable, or the folder `RUNDOCK_TEST_OUTSIDE_TEMP_ROOT` names, for example `RUNDOCK_TEST_OUTSIDE_TEMP_ROOT=$HOME/rundock-test-fixtures`. Without one they skip with a one-line notice, and the mutation harness whose rows read them refuses to start rather than report rows that turned nothing red.

**A new mutation row is costed from CI, never from a run on your machine.** CI splits the mutation harnesses across shards by the seconds each row is written down to take in `test/tools/mutation-costs.json`, and a runner's times are not a laptop's, so a row costed from one local run can put its shard past the job's limit. Until CI has run the row, give it the mean cost of the rows that run the same suite, or no cost at all when none does; once it has, take its cost from that run's shard log. The rule is in the doc comment on `targetsFromRows` in `test/tools/mutation-run.js`, and the table's `about` says how to work a cost out.

**If a test fails and then passes on a re-run, read [docs/TEST-TIMING.md](docs/TEST-TIMING.md) before re-running again.** It carries the inventory of every assertion in the suite that depends on timing or on how two things interleave, says which are known to be load-sensitive and which are correct as written, and gives the rule for adding a wait: poll for a condition that must be reached, sleep only to prove something never happens. A test not listed there is a new instance of that class and should be classified rather than re-run until green. Record the flake in [docs/FLAKES.md](docs/FLAKES.md) as well: a test that flakes twice is fixed or quarantined.

### Tests and the launch key

Only Rundock's own window may drive the server: every route except the page's static files, the two routes a browser uses to trade the printed link's code for a session token, and the permission hook's two routes asks for the launch key or a session token (`lib/auth/index.js`). Tests cannot set or read the key through the environment. The one variable the server accepts, `RUNDOCK_LAUNCH_CODE`, exists for the Windows launcher, which starts the server hidden and opens the link itself: it is a one-time code, never the key, removed from the environment at once. A test gets in the way the product does:

- **In-process** (the integration harness, the E2E launcher): read `launchKey()` from `lib/auth`, as the desktop app's main process does. `test/helpers/harness.js` gives `authHeaders()` for requests made as the window and `hookHeaders(conversationId)` for requests made as the permission hook.
- **A server started as a child process:** read the link it prints and trade its code for a session token (`exchangeForSession` in `scripts/sign-in-link.js`), as a page would; each link works once, so take the newest for each browser. `test/integration/pins-restart.test.js` and `test/e2e/browser-sign-in.spec.js` do this.
- **Playwright specs:** every spec's browser starts with the session token (in the page's storage) and media cookie the printed link would give it, from `test/e2e/credentials.js`, which `test/e2e/serve.js` writes, with its own session store, for the port the server got and before it says which.

### Proving a test would have failed

A test written after the fix, while looking at the finished code, tends to assert what the fix obviously does. `scripts/red-first.js` runs that requirement mechanically: it takes your change's source away against the point your branch was cut from, re-runs the tests, and reports whether they actually go red.

```bash
npm run red-first
```

**Run it with no base of its own.** That is the correct invocation, and the reason is worth knowing. Work here is done in git worktrees cut from `origin/main`, and a worktree does not move the local `main` ref that another worktree has checked out, so that ref can sit behind the commit your branch was actually cut from. `--base main` then reverts work that had already merged, reports its tests as proof of your change, and exits 0, with output indistinguishable from a genuine pass. Given no base, the tool takes one from `origin/HEAD` instead, which nothing local can move, and prints it as the run starts.

Flags reach the script through npm after a `--`, as in `npm run red-first -- --tests "npm run test:coverage"`. Naming a base yourself is still allowed; one that reaches back past your branch's fork point is refused rather than measured, and the refusal names what it would have reverted.

Exit 0 only when discrimination is proven. Every other outcome names itself rather than reporting a bare failure: `NOT-PROVABLE` (nothing of yours could go red, which is its own finding), `NOT-DISCRIMINATING` (the tests pass with your source reverted), `INCONCLUSIVE` (the suite was already failing) and `REFUSED` (the run could not be trusted, and it says why). The result folds into `.precommit-gate.json` beside the pre-commit checks, so a reviewer reads one record rather than two that can disagree.

### The last step of any change

Before you report a change done, run:

```bash
npm run lane-done
```

The name comes from a lane: one change carried on a branch of its own, from its first commit to the point it is handed over for review.

Green tests are not the same as finished work. This passes only when:

- no mutation harness, mutation run or red-first run started from this checkout is still going (each records itself in the checkout while it runs, in `.mutation-runs/` or `.tool-runs/`, and removes the record when it ends or is told to stop);
- nothing waits in `.mutation-runs/recovered/`, where a harness keeps what a file held before it puts back the files of a mutation run that never finished: compare each copy with its file, keep what is yours, then delete the folder;
- nothing is staged, unstaged, or untracked outside `.gitignore`;
- every commit since the merge base with `origin/main` passed `npm run precommit` on its own tree;
- `node scripts/leak-scan.js` is clean over those commits.

Each condition that fails prints one line saying what to do, and the command exits non-zero. Whether a run is still going is asked of the operating system by process id, never of `ps`, so the check works where the process table cannot be read.

## Licence

Rundock is licensed under PolyForm Perimeter 1.0.0. By submitting a pull request, you agree that your contribution will be licensed under the same terms. This licence allows any use except building a competing product. Review [LICENSE](LICENSE) before contributing if you have questions about the terms.
