# Rundock routines

A routine in Rundock is a scheduled prompt sent to a specific agent on a cadence. The same prompt the user would type in the conversation panel, fired automatically at a time the user defines.

Routines power the kind of automation that needs to happen unattended: a morning briefing on the orchestrator, an end-of-day sync that processes the day's meeting notes, a weekly research digest that runs before the user is awake. They are the scheduled equivalent of clicking "send" on a prompt every day.

Every routine is declared on the agent it runs for. The agent file's frontmatter has a `routines:` array; each entry is one routine. Rundock discovers routines when it discovers agents, registers them with a per-minute scheduler, and fires them when their schedule comes due.

```
<workspace>/.claude/agents/<slug>.md
  └── frontmatter
      └── routines:
          - name: ...
            schedule: ...
            prompt: ...
            description: ...
```

Routines can be added from the interface as well as by hand. An agent's page has an Add routine button, which opens a two-step editor: pick one of that agent's skills, then say when it runs in one plain sentence. The editor writes the same `routines:` array documented below, so a routine made either way is the same routine. There is no freeform prompt field in the editor: routines schedule skills, and the instruction is derived from the skill that was picked.

Routines are a Rundock concept. The `routines:` array is read by Rundock's scheduler and not acted on by Claude Code. An agent file with routines works in plain Claude Code; the routines just do not run there.

## Frontmatter reference

Each entry in the `routines:` array is a YAML object with five fields. The parser is `parseRoutines` in `lib/agents/discovery.js`. It splits the array on `  - name:` markers, reads each indented `key: value` line within a block, and pushes the result if a `name` was found. Anything else in the block is silently dropped.

| Field | Type | Scope | Required | Purpose | Example |
|---|---|---|---|---|---|
| `name` | string | Rundock-only | Yes | Display name for the routine. Shown in the Routines panel, on the agent profile, and in the scheduler logs. Required: a routine without a `name` is dropped during parse. | `name: Morning briefing` |
| `schedule` | string | Rundock-only | Yes | When the routine runs. Accepts only the human-readable forms documented below. A schedule in any other form never runs, and the routine's row in the Routines list says so and gives a daily, a weekday, a list of days and a monthly form that works. | `schedule: every day at 05:00` |
| `prompt` | string | Rundock-only | Yes | The instruction sent to the agent when the routine fires. Treated as a single user message: the same text the user would type. A routine with no `prompt`, or one that is blank, is refused when its time comes rather than run, and the routine's row in the Routines list says so and shows no next run. | `prompt: Run the morning briefing` |
| `description` | string | Rundock-only | No | One-line plain English explanation of the routine, surfaced on the agent profile. Optional: omitting it does not break the routine. | `description: Triage today's tasks, calendar, and content pipeline.` |
| `enabled` | boolean | Rundock-only | No | Whether the scheduler may run this routine. `true`, `yes` and `on` all mean yes; `false`, `no` and `off` all mean no, in any case and with or without quotes. **An absent key, or a value that is not a boolean in any of those spellings, means not enabled**, so the routine is listed and waits to be turned on. See [Upgrading a workspace that already has routines](#upgrading-a-workspace-that-already-has-routines). The editor writes it explicitly, so a routine created there is live at once. | `enabled: true` |

The whole `routines` block is Rundock-only. Claude Code does not act on it, and other tools that read agent frontmatter ignore it. **Claude Code does read it as YAML,** though, with everything else between the `---` lines, and a routine value it cannot read makes it drop the whole agent file: the instructions and the `tools:` line with it. A colon followed by a space inside a value (`prompt: Summarize: inbox`), a value starting with a backtick, and a value starting with a quotation mark that closes before the value ends all do that. So a value like that belongs in double quotes: `prompt: "Summarize: inbox"`. Rundock quotes any value it writes that YAML would misread, and only those, so an ordinary routine is written exactly as before. It reads its own quoting back off, so the value is unchanged by it, and the plan an approval was given for is the same plan. A double-quoted value whose text did not need the quotes is read as it always was, quotation marks and all. The one value read differently from before is a hand-written double-quoted value whose text did need its quotes: it used to be read with its quotation marks and is now read without them, so a routine prompt written that way asks for approval once more.

A routine written by hand needs `name`, `schedule`, `prompt` and `enabled: true`. The first three make it a routine; the fourth is what makes Rundock run it, and without it the routine is listed as waiting to be turned on. `description` is for the user reading the profile, not for the scheduler.

## Schedule format

The `schedule` field accepts only the six patterns below: daily, weekly on one day, every weekday, a list of days, and two monthly forms. Each is an exact regex match.

| Pattern | Format | Notes |
|---|---|---|
| Daily | `every day at HH:MM` | Hour and minute must be two-digit, zero-padded. `09:00` works; `9:00` does not match. |
| Weekly | `every <weekday> at HH:MM` | Weekday must be one of `monday`, `tuesday`, `wednesday`, `thursday`, `friday`, `saturday`, `sunday`, lowercase, full word. Two-digit zero-padded time. |
| Every weekday | `every weekday at HH:MM` | Monday to Friday. Two-digit zero-padded time. |
| A list of days | `every <day>, <day> and <day> at HH:MM` | Full day names, in any order, joined by commas and a final `and`: `every saturday and sunday at 10:00`, `every monday, wednesday and sunday at 09:00`. A day misspelled, shortened or named twice, a comma before the `and`, or no day at all, and the schedule never runs. All seven days are the same schedule as every day. Two-digit zero-padded time. |
| Monthly, on a day | `on day N of every month at HH:MM` | N is a day from 1 to 28, with or without one leading zero (`5` and `05` are the same schedule). Two-digit zero-padded time. |
| Monthly, on the last day | `on the last day of every month at HH:MM` | Each month's own last day: 31 January, 28 February (29 in a leap year), 30 April. Two-digit zero-padded time. |

The routine editor offers these as day, week and month. Week has a box for each day under the sentence, and saves each set of days in one form: all seven as `every day`, exactly Monday to Friday as `every weekday`, one day by its name, and any other set as its days from Monday, in full lowercase names, with commas and a final `and`. A list typed by hand in another order or case runs as written, and is saved in that form the next time its schedule is saved in the editor.

Days 29, 30 and 31 are refused, because they are not in every month, and Rundock will not move a slot to another date. Rundock refuses to save one, with a message saying so, and one typed into the file by hand is a schedule Rundock cannot read, which never runs. Its row says that day is not in every month and names the last-day form at the same time, and Edit schedule opens on the last day, saying so, without changing the file until you save. For a routine at month end, use the last-day form.

Examples that work:

```yaml
schedule: every day at 05:00
schedule: every day at 21:30
schedule: every monday at 09:00
schedule: every friday at 04:00
schedule: every saturday at 03:00
schedule: every weekday at 08:30
schedule: every monday, wednesday and friday at 18:00
schedule: on day 1 of every month at 09:00
schedule: on the last day of every month at 18:00
```

Examples that look correct but silently never fire:

```yaml
schedule: 0 5 * * *                # cron: not supported
schedule: every day at 9:00        # missing leading zero on the hour
schedule: every mon and fri at 18:00         # day names are full words
schedule: every monday, friday at 18:00      # a list ends with "and"
schedule: every day @ 05:00        # only "at" is recognised
schedule: on day 31 of every month at 09:00  # not in every month: use the last-day form
schedule: every month at 09:00     # a monthly schedule names its day
```

Cron expressions are not supported. The parser does not raise an error on a cron schedule and the scheduler's next-run calculation returns null, so the routine is skipped on every tick. That much is unchanged; what is no longer silent is the reporting. The routine's row in the Routines list says Rundock cannot read the schedule and gives a daily, a weekday, a list of days and a monthly form that works, and it shows no next run, so a routine that will never fire is distinguishable from one that is simply not due yet.

A schedule follows the clock of the computer Rundock runs on. For a Rundock on a server reached through a tunnel, that is the server's clock, whatever zone the computer showing the window is in. A routine can carry a `timezone` field that names a zone as words, like `Europe/London`. Rundock checks that it is written that way, and doesn't read it when deciding when the routine runs. Firing in a routine's own zone is not supported.

## Upgrading a workspace that already has routines

If a workspace already carried routines before Rundock could run them, the upgrade is the moment they all become live at once. That is rarely what anyone wants: routines written by hand usually sat next to a cron job that was already doing the work, and starting them means the morning briefing goes out twice.

So it does not happen. **A routine whose block has no `enabled` key reads as not enabled.** It is listed, it keeps every word of its file, and it does not run until somebody turns it on. The Routines list shows the offer on the row, and the offer says what accepting it does: Rundock will start running the routine on its schedule.

Absence is the only marker. Nothing looks at run history or at whether the workspace has been seen before:

- A block that says `enabled: true` is live, and the upgrade leaves it alone.
- A block that says `enabled: false` stays off, and the upgrade leaves that alone too.
- A block that says nothing is held back, because nothing had ever offered it the field.
- A block written `enabled: yes` or `enabled: on` is live, like one written `enabled: true`. Those are booleans in YAML and are read as ones, so a routine somebody deliberately switched on is not switched off by upgrading.
- A block whose value is not a boolean in any of those spellings is held back, because nothing can tell what was meant and waiting is the safe answer.

Routines made in the editor are unaffected. The editor writes `enabled` explicitly when it creates a routine, so a routine made today is live from the moment it is saved and needs no second act.

The first read of an agent file also fills the absent keys in, so the file ends up saying `enabled: false` where it used to say nothing. That write is best effort: on a workspace that cannot be written to, the routine is still read as not enabled and still does not run. The rule is the read's, not the write's.

### What an upgrade does to a cron-scheduled routine

Nothing at all, which is the point. **Migration never touches a `schedule`, so a cron expression survives an upgrade exactly as it was written.** It is not translated, not rewritten, and not removed.

It also still does not run, and it never did: cron is not one of the accepted forms, so the next-run calculation returns null and every tick skips the routine. What has changed is that the silence is over. The routine's row in the Routines list now says Rundock cannot read the schedule, and gives a daily, a weekday, a list of days and a monthly form that works, so a routine that will never fire is told apart from one that is simply not due yet.

A cron-scheduled routine is therefore held back twice over: its schedule cannot be read, and, if its block never carried `enabled`, it is not enabled either. Fixing the schedule is the part that matters, because a routine turned on with a schedule nothing can read still never runs.

## Scheduler behaviour

The scheduler ticks every 60 seconds. On each tick:

1. Rundock re-discovers all agents (this picks up routine changes without a restart).
2. For every routine on every agent, the scheduler computes `getNextRun(schedule, lastRun)`.
3. If the next run time has come due (the current time has passed it), Rundock fires the routine.

A routine that has come due is still refused if its own fields say it should not run: it is paused, it is not enabled, it names a run target this release cannot run, or it has no prompt to send. A refusal is announced in the log once, naming the field that decided, and records no run, so a refused routine keeps whatever history it already had. A routine with no prompt says so on its own row in the Routines list, in the same place and the same tone a schedule nothing can read says so, and neither row shows a next run.

Each routine has a `lastRun` guard. Daily and weekly routines do not re-fire once they have run at or after their scheduled time in that period, which is the calendar day that time falls on. A routine on a set of days is held the same way on each of its days. A monthly routine does not re-fire once it has run at or after its scheduled time in that month. Moving one to a later time on a day it has already run makes it run again at the new time, including a later time that has already gone, which then runs once, late, on the next tick. A run still going at the new time counts for it. (Pinned by `test/unit/doc-claims.test.js`.) The guard the tick reads is held in memory. It is filled from `.rundock/routine-state.json` in the workspace when Rundock starts and when you switch workspace, and written back in full after every run, so it survives a restart and a routine is not fired twice by one. Nothing on the tick path re-reads that file, which is what the always-on section below is about.

**Routines fire only while Rundock is running. A missed slot is caught up if Rundock is open again that day.** If Rundock is closed at 05:00 and you open it at 09:00, the 05:00 routine fires shortly after launch. A next-run time that has already passed stays on today rather than rolling forward to tomorrow, and the scheduler fires anything already due on its next tick.

The catch-up window is the calendar day for daily routines and the weekday for weekly ones. (Pinned by `test/unit/doc-claims.test.js`: change the scheduler's window and that test fails, so this sentence and the behaviour move together.) Closed all of Tuesday means Tuesday's daily run is lost: you get one run on Wednesday, not two. Closed all of Friday means a Friday weekly routine waits until the following Friday.

**A routine on a set of days catches up on each chosen day, as a weekly one does.** A day the set leaves out has no slot: the routine does not run that day, catches nothing up on it, and the day is never recorded as missed. An `every weekday` routine closed through Friday's slot and opened on Saturday does not run on Saturday: its row says Friday's slot was missed, and names Monday as the next run. While a chosen day's slot is still owed later that day, its row reads `Next run: shortly`, with the time it was due.

**A monthly routine catches up within its month.** If Rundock is closed when its slot comes due, it runs once, at the first tick Rundock is open later in the same month, and its row marks the run as late, naming when it was due. If the month ends first, it does not run, and the slot is recorded as missed, which its row says (Rundock was closed and not opened again before the month ended): closed from the 14th to the 2nd of the next month, a routine due on the 15th never runs for that month. Its run record names the slot it was due at, in a `dueAt` field, on every scheduled run, so a late run can be told from an on-time one there. A monthly slot is not owed at all if it passed before the routine existed, while it was paused or switched off, or before its plan was approved, so making, resuming, turning on or approving a routine after its day never runs it for that month: it waits for next month's slot, which its row names. Whether it was paused or off is known only from what the scheduler saw while Rundock was running on this computer. A routine paused and resumed while Rundock was closed here, for example on another computer sharing the workspace, is still owed the slot that passed in between, and runs it late.

Catch-up means routines run late, not on time. A 05:00 briefing on a machine opened at 09:00 runs at 09:00, and its row then leads with **Ran late**, naming when it started and when it was due: `Ran late: today, 9:00am. Due 5:00am.` A monthly routine's row names the date it was due as well, and while its catch-up is owed it reads `Next run: shortly`, with that date. A run counts as late from 5 minutes after its slot. Its run screen says **Ran late.** under the start time, with the date and time it was due, and adds that Rundock was closed then only when its record says no tick saw the slot pass (`dueUnobserved`); a run that was late for another reason gets the first sentence alone. If the timing matters rather than the fact that it ran, see the always-on options below.

The scheduler runs each routine by spawning a headless Claude Code subprocess with the routine's prompt as the input message. **The prompt waits briefly for the agent's connectors.** Claude Code loads its connectors (MCP servers) in the background as it starts, so an agent set to work at once may say that one is unavailable when it is connected. So the subprocess is started without the prompt, and is given it on stdin once no connector is still loading: at most 8 seconds after Claude Code first says how they stand, or 20 seconds after the start if it never says. Stopping the routine during the wait means the prompt is never given. **A routine loads its agent's file.** The agent's `name:` is passed with `--agent`, as it is in a conversation, so Claude Code loads that agent's file: its instructions, and any `tools:` line in it, apply to the routine as they apply to a conversation. That includes the orchestrator's routines, and a specialist whose file name differs from its `name:` is found by its `name:`. An agent with no file of its own (the fallback a workspace with a `CLAUDE.md` and no agents gets) passes no `--agent`. The subprocess runs with `--dangerously-skip-permissions` because there is no user available to approve tool calls in real time.

**If Claude Code cannot load the agent file, the run goes ahead once without it, and its record says so.** Claude Code drops an agent file it cannot read, without a word: one with no `name:` line, one with no `description:` line, or one whose frontmatter is YAML it cannot read (a value holding a colon followed by a space, starting with a backtick, or with quotation marks that do not close; see [Frontmatter reference](#frontmatter-reference)). It is as silent when a prompt is held for stdin, so before it gives a routine its prompt Rundock asks Claude Code which agents it loaded. When the answer does not name this agent or is an error, when the subprocess ends before it answers, or when 20 seconds pass with no answer, that subprocess is stopped with no prompt given, and the routine is started once more with its prompt on the command line, in a session of its own and without the wait for connectors. Started that way as an agent that did not load, a routine stops at once, before any session exists, and Claude Code writes `--agent '<name>' not found` to stderr. Rundock recognizes that line, and runs the routine once more as a plain session, the way every routine ran before routines loaded their agent's file. It falls back only when both hold: no session was started, and the line names this agent. A plain session runs without the file's `tools:` line, so a run whose session had started keeps its failure whatever it printed, and so does a line that names another agent. The run's record carries a `notice` saying, in plain words, that the agent's instructions and its `tools:` line were not applied, what Claude Code said, which file to fix, and how. The run screen shows a plain session that finished as **Ran without its agent**, never as **Finished**. It falls back at most once: a plain session that then fails is recorded as failed with its own reason, with the notice still on the record, and nothing is started again. Only that failure falls back: a run that fails any other way is recorded exactly as it was before. If what Claude Code said cannot be kept or read back, Rundock reads the agent file itself, by the same rules Claude Code was measured to load files by. If those rules refuse the file, the run falls back once, and the notice says the reason could not be read. If they load it, nothing is guessed: the run is recorded as failed, once, with the reason that Claude Code stopped before the session started and Rundock could not read why, and with no notice. If the file holds YAML those rules do not cover, or Rundock fails to read it, that is deliberately a failed run too, and not a fallback: a plain session would drop the file's `tools:` line, and a file Rundock could not check is no evidence that Claude Code refused it. So the reason names the file, says Rundock could not check its YAML (with the line, when it has one), and gives the command that shows whether Claude Code loads it: `claude --print --agent '<name>' "say hello"`, run in the workspace, answers `--agent '<name>' not found` when it cannot. Fix the file and the next run loads it, with no notice. (Pinned by `test/unit/doc-claims.test.js`.)

**Every routine run is told that nobody is watching.** One fixed line is added to its system prompt: nobody can answer a question or approve a step, so it should not ask or wait for a reply, should carry on with the rest of the job when a step is refused, should save its work in the workspace as it goes, and should end its final message on a `RUN STATUS` line (see [A run can say it failed](#a-run-can-say-it-failed)). On Claude Code it is passed with `--append-system-prompt`. On Codex it is the thread's developer instructions, the session-level channel Codex has in place of that flag. A Claude Code routine's line also says, straight after the part about saving its work: "To create, change or copy a file in the workspace, use your file tools (Write and Edit) rather than the shell: a shell command that changes files can need an approval that nobody here can give." It is also asked to mark each connector it could not use, on a line of its own above the `RUN STATUS` line (see [A failing routine has a notice](#where-routine-output-goes)). In Notes mode a shell command that changes files asks for approval, nobody is there to give it, and the refusal that follows says not to try another way, so a run that moved or copied a file with the shell would stop there. A Codex routine is not told this: its thread runs with approvals set to never, so nothing it runs asks, and its tools are not called Write and Edit. The routine prompt itself is never changed, and it reaches the model as the turn input it always was, because it is the plan an approval was given for. A run you press gets the line too: you can watch it, but nothing you type can reach it. A conversation never gets it. The words live in `scripts/refusal-notice.js`, beside the line a refused step is given, and both routine lines end on the same failure line it does. (Pinned by `test/unit/doc-claims.test.js`.)

If you want routines to fire while you are away from your computer, see [Always-on routines: VPS or Claude routines](#always-on-routines-vps-or-claude-routines) for two practical paths.

### Running a routine now

Every row on the Routines list carries a **Run** control, first in its group of controls, and pressing it runs the routine once, immediately, while you watch. It goes through the same path a scheduled run takes, so what it does, the record it leaves and the way it can be stopped are the same. It is available on every row, including a routine that is paused, not enabled, or whose plan is waiting for approval: those three hold the scheduler back because they are consent to run *unattended*, and a run you pressed is attended. Running a routine first is how you decide whether to approve it at all. The control is disabled while a run of that routine is in flight, whether the scheduler started it or you did, and a second press during a run starts nothing.

A press is refused only when nothing could run: the routine names a run target this release cannot run, it has no prompt to send, or a run of it is already going. The refusal is drawn on the row you pressed, saying which of those it was.

**A manual run moves no schedule.** The routine's `lastRun` guard is not written, the slot records are not written, and the next run stays at exactly the instant it was going to be. A test run at two in the afternoon does not satisfy that evening's slot: the scheduler fires it when it comes, as if the press had never happened. The row's on-time, ran-late and missed verdicts are computed from scheduled runs only, so a test run that fails does not turn the row red; its outcome is on its own record.

**The record says the run was manual.** Every run record carries a `trigger` field, `manual` for a pressed run and `scheduled` for the scheduler's, written when the run opens and again when it closes. A record from before the field existed is read as scheduled, because nothing but the scheduler could start a run then. The run's own page names a pressed run on the line that says when it started, and the row says "Running now (started manually)" while one is going, where a scheduled run says "Still going".

### Approval is consent to a changed plan

A routine made through the editor is approved from the moment it exists: making it is the consent, and nothing is asked of you. What is asked is a **change** to what the routine runs. Editing the prompt, the skill it runs or where it runs lapses the approval, because an agent can edit a routine and a person who does not know an edit happened has nothing to pause. Editing when it runs, its timezone, pausing it, turning it on or off, and editing the skill's own file leave the approval standing: those change when or whether, not what.

A routine whose approval has lapsed shows as **paused**, and it does not look like a pause you applied yourself. The row keeps its full weight, takes the attention colour, and says that what this runs has changed since you last approved it, with one action: **Review and resume**, which approves the plan as it stands on disk at that moment. A routine nobody has approved yet, such as one a package brought in switched off, says instead that it is waiting for your approval before its first run, with the same **Review and resume**. A pause you applied is quieter: its avatar dims while its text stays at full strength, the word is simply **Paused**, and the way back is **Resume**. The two are told apart by words as well as colour on purpose, because a changed routine that looked like an ordinary pause would be resumed without a glance, which is the outcome the approval exists to prevent. Pausing is a switch on the row, off beside Run and on beside the word Paused, and it is the only control that sets or clears `paused`; the play glyph belongs to Run alone.

### An approval counts only where it was given

Rundock keeps its own record of which routines you approved, in which workspace, outside every workspace. The `planApprovedHash` field in an agent file is a readable copy of that approval, kept for older versions; on its own it approves nothing. So a routine runs unattended only on the computer and in the workspace where it was approved: by making it, by **Review and resume**, by agreeing to a package's install card, or by allowing it from the strip below. A copied folder, a cloned repository, a template, or an agent file edited to carry an approval arrives with its routines waiting.

**A workspace this computer has opened before keeps everything.** The first time this version opens a workspace you have used on this computer, at the same place, its approved routines, and those written before approvals existed, carry on exactly as before, and nothing is asked.

**A workspace this computer has never opened** arrives with its routines held. If any of them were switched on and would otherwise have run, one line at the top of the window names them: "This workspace came with 2 routines switched on: Inbox sweep (Wren) and Weekly digest (Reese). They won't run on this computer until you allow them." **Allow both** approves them here; each then runs at its next scheduled time, never on the click. **Review** opens Routines, where each has its approve step. Closing the line leaves them held, and it does not come back for that workspace. Nothing else is blocked while it shows. A workspace synced to a second computer is held there the same way, which is also what stops it running every routine twice.

**A moved workspace keeps its approvals; a copy does not.** If the place a workspace was last opened from no longer exists, it was moved, and its approvals follow it. If it still exists, the new folder is a copy. Close a workspace before moving it, so nothing recreates the old folder in the meantime. Renaming a routine by editing its file makes it a different routine to this record, so it asks for approval again.

### Routines run for the workspace that is open

There is one scheduler and it serves one workspace. Each tick re-discovers the agents of whichever workspace is currently open, and runs each routine with that workspace as its working directory. A workspace you are not in has no scheduler of its own.

So a user with routines in three workspaces has, at any moment, at most one workspace's routines running. The other two are dormant. Switching workspace stops the first set and starts the second, and the newly opened one catches up the slots it missed within its catch-up window. A run already going when you switch is not stopped by it: it finishes, and records its outcome into the workspace it started in, never into the one you switched to. A permission card it raises before then shows in the window you have open, naming its routine and agent.

This is a decision rather than an oversight, and the reason is consent rather than effort. Serving every workspace Rundock knows about would mean running agents out of a workspace you have not opened, under that workspace's tool permissions, against files you are not looking at. Rundock's boundary is that the open workspace is the one you consented to, and running work out of a closed one moves that boundary without asking. It is the same rule as the one that stops a routine written before Rundock could run routines from starting by itself after an upgrade: Rundock does not begin executing something on your behalf that you did not knowingly turn on.

What would change it is a user who genuinely needs routines across several workspaces on one machine, where the answer is neither "open the workspace that matters" nor "run a second instance". That would make serving several workspaces a piece of work with the permission question answered first, rather than a shape adopted because it was easier to build.

Three surfaces say so. The Routines list names the workspace the routines it is showing were read from, and says whether Rundock is still serving that workspace. When Rundock has moved elsewhere, every row on that screen shows no next-run time, says which workspace Rundock went to, and is offered no Turn on control, because pressing it would start nothing. And the scheduling step of the routine editor says the same thing to anybody setting a routine up, which is the surface every route into a new routine passes through.

The comparison that decides this is between two values the server produced: the workspace each routine was read from, and the workspace the scheduler is serving. It is never made against the workspace a window remembers opening. Several windows can look at one server, so when one of them switches the workspace the others are still showing the one their reader chose, and the server tells them where it went. They are not moved: a reader's screen is not another window's to change. What changes is that the routines on it stop claiming they are about to run.

### Turning routines off on one computer

A routine carries no computer. Every computer that has a workspace open runs its routines, so one workspace synced to a laptop and a server, through a sync folder or by opening it on both, runs every routine once on each. Pausing a routine cannot pick one of them, because `paused` is in the agent file and the file syncs: it pauses the routine everywhere.

**The switch at the top of the Routines list turns routines off for this workspace on this computer only, and it does not sync.** It sits under the Routines header whether or not the workspace has routines yet, labeled **Routines on this computer**, with its state beside it, and the hint under its title names the workspace and the computer it applies to. The computer's name is read by the Rundock server, so in a browser reaching Rundock on a server it names the server. The setting is kept in this install's own record outside every workspace, beside the record of where routine approvals were given, keyed by the workspace's path on this computer. Nothing is written into the workspace, so no sync tool carries it, other workspaces on this computer keep running, and the other computers sharing this workspace are not affected. It is on until you turn it off. A workspace moved to a new path starts on, as a new one does.

**While it is off, this computer starts no routine of that workspace on a schedule.** It takes effect at the next tick, with no restart. A slot that passes while it is off is not recorded as missed and is not owed as a catch-up, and nothing is written to `.rundock/routine-state.json` for it. Every row says **Off on this computer** where its next run would be, and the line above the list says none of them are running here. A routine you paused still says **Paused**, and a routine nobody has turned on still offers **Turn on**, because that writes the agent file every computer reads.

**Run now still works while it is off.** A pressed run is attended, so it starts on this computer as it always does, and its record says `trigger: manual`.

**Turning it back on is turning a routine on.** A daily or weekly routine whose time has already gone today runs shortly after, on the next tick, as the same-day catch-up above describes. A monthly routine carries nothing across the time it was off: a slot that passed then is not run, and it waits for next month's. Nothing that passed while it was off shows as missed.

If the record does not parse, it is set aside under a dated name beside it, as the scheduler's state files are, and the switch reads on, so the list shows On and routines run. A record that cannot be read at all, or is not a record's shape, also reads on, and it is set aside the same way before the next change is written in its place, so the entries it holds for other workspaces are never written over; if it cannot be set aside, the change is not saved. A routine that runs twice is a duplicate you can see and fix; one that silently runs nowhere is not. If turning it off or on cannot be saved, the record is left as it was, the switch stays where it was, and a short line under it says the change did not happen, until it is pressed again or a change made in another window arrives. (Pinned by `test/unit/doc-claims.test.js`.)

## Always-on routines: VPS or Claude routines

The constraint is real, though narrower than it looks. Rundock's scheduler runs in-process, so routines only fire while the Rundock server is up on your machine. Same-day catch-up covers the common case: close the laptop at night, open it in the morning, and the 04:00 routine runs when you open it. What it cannot do is run at 04:00, or run at all on a day you never open Rundock. There are two practical ways around this, and each has a real cost: one is a small monthly fee plus initial setup time, the other is a separate subscription tier on a different scheduling system. Pick the one that matches the routine you are trying to run.

### Option 1: Run Rundock on a VPS

Keep Rundock running on a small cloud server (Hetzner, DigitalOcean, Hostinger, etc) and reach it from any device through a browser. The scheduler ticks 24/7, routines fire on cadence regardless of whether your laptop is open, and the workspace stays in sync via Obsidian Sync.

A working setup has four parts: a small Linux server (for example Ubuntu 24.04), Claude Code installed and authenticated on it, basic server hardening (a firewall, fail2ban, unattended upgrades), a sync tool for the workspace, and a systemd service so Rundock comes back up after a reboot. The general pattern (VPS plus authenticated Claude Code plus Rundock as a service) is durable; the specific provider, hardening commands, and pricing will drift, so verify each step against current docs before running it on a fresh server.

**A second Rundock left running on the same workspace runs every routine a second time, unless routines are off on one of them.** A routine records what it does and when, and nothing about where it was made, and there is no coordination between two copies of one workspace. If you keep Rundock open on the VPS and on your laptop with the workspace synced between them, both schedulers tick and both fire, so the routine runs twice. Four machines, four runs. The switch under [Turning routines off on one computer](#turning-routines-off-on-one-computer) is what picks one: turn routines off on the laptop and only the VPS runs them.

**Your sync tool does not change that, and it is worth being clear about why.** The guard the tick reads is the in-memory copy described under [Scheduler behaviour](#scheduler-behaviour): each instance fills it when it starts, and again if you switch workspace, and writes it back in full after each of its own runs. Nothing on the tick path reads the file again. So an instance that is already up decides using a copy that was current when it started, and it fires whether or not `.rundock/routine-state.json` reached it, and whether it reached it in a second or an hour. (Pinned by `test/unit/scheduler-lib.test.js`, which runs two schedulers against one shared directory and watches both fire.)

The qualifier that makes that exact rather than merely alarming: this is about instances that are **both already running**, which is the always-on case. An instance you start, or switch workspace on, after a synced state file has landed does read that file on the way in, and is held for that slot like any other restart. What no sync tool can do is reach inside a Rundock that is already up. For the record, a workspace shared through git does not carry `.rundock/` at all: Rundock adds it to the workspace `.gitignore` when it sets one up.

**So run routines on one machine and use the others as viewers.** Pick the always-on machine as the one that runs them, and reach it from your laptop and your phone through the browser rather than starting a second Rundock beside it. That is what the VPS setup is for: one server ticking, every other device looking at it. If you would rather run Rundock locally as well, turn routines off on this computer from the Routines list on every machine but the always-on one, close it while the always-on machine is up, or accept a run per machine.

**And the always-on machine runs the routines of the workspace it has open, not of every workspace you own.** One scheduler, one workspace, as under [Scheduler behaviour](#scheduler-behaviour). A server holding your main workspace open is running that workspace's routines and none of the routines in your other workspaces, however well those are synced onto the same disk. If two workspaces both need routines firing around the clock, that is two instances, each with its own workspace open, and each of them is a machine that will double-fire anything the other also has open.

What this gives you:

- Routines fire 24/7. The morning briefing runs at 05:00 whether you are awake, on a flight, or off the laptop entirely.
- Rundock is reachable from any device with a browser, including phone and tablet.
- Token usage from routines happens on the VPS, outside your interactive sessions, so heavy off-hours work does not eat into the conversation context you are using during the day.

What it costs:

- A small monthly VPS fee. Around £5 to £10 per month at the cheapest reliable tiers.
- One-time setup time. The first setup is a couple of hours if you are comfortable with a Linux terminal, longer if you are not.
- Ongoing maintenance. OS updates, the occasional service restart, and keeping Claude Code authenticated.

#### Reaching a Rundock on a server

Rundock listens on the server itself only (`127.0.0.1`), so nothing on the internet can reach it directly. Reach it from your own computer through an SSH tunnel, which carries the connection over SSH and lets your browser use `localhost` exactly as if Rundock were running on your computer:

```bash
ssh -N -L 3000:localhost:3000 you@your-server
```

Leave that running, and open Rundock in your browser at `localhost:3000`. Keep the browser on `localhost`: Rundock answers only requests addressed to `localhost:<port>` or `127.0.0.1:<port>`, so the address of the server itself, or any other name for it, is refused. If port 3000 is already taken on your computer, change the first number (`-L 3100:localhost:3000`) and the port in the link to match.

**Routine times follow the server's clock:** a routine set for 08:00 runs at 08:00 in the server's time zone, whatever zone your own computer is in, and the routine editor and the Routines list name that zone.

**The link Rundock prints when it starts.** Each browser needs it once; after that, new tabs and restarts open Rundock as before. When Rundock runs as a systemd service, its output goes to the service's journal, so that is where the link is:

```bash
journalctl -u <service> | grep "Rundock is running"
```

Use the most recent line, and use it soon: each link works once, and only for fifteen minutes. A service prints one each time it starts, and only then, so for another browser, or once fifteen minutes have passed, restart the service (`systemctl restart <service>`) and take the new line. Open it in your browser as `localhost:3000/#c=…` through the tunnel (if you changed the local port above, change it in the link too). Without it, the page shows only "Open Rundock from the link in your terminal". Started by hand in a terminal instead, Rundock prints another link whenever you press Enter there.

**What another program on the server can still do.** The journal keeps every line it is given, so it holds each link until it is used or its fifteen minutes run out, and any program running as the same user, or in a group that may read the journal, can read it in that time and let itself in. Run Rundock on an account no other program uses, and open the link straight after the service starts.

**Web proxies are refused.** A reverse proxy or tunnelling service that passes its own host name on to Rundock (for example `rundock.example.com`) is refused by the same check that keeps other web pages out. An SSH tunnel is the supported way in for now. Proper remote access, with encryption between your device and the server, is planned.

### Option 2: Anthropic Claude Code Routines

Anthropic shipped a managed routines feature, currently in research preview, that runs Claude Code sessions on their cloud infrastructure on a schedule, on an HTTP trigger, or in response to GitHub events. See the official docs at [code.claude.com/docs/en/routines](https://code.claude.com/docs/en/routines).

What it is:

- A scheduling layer on Anthropic's side that fires saved Claude Code configurations (prompt + repositories + connectors + environment) on a cadence. Schedules are managed at [claude.ai/code/routines](https://claude.ai/code/routines) or via the `/schedule` CLI command.
- Available on Pro, Max, Team, and Enterprise plans with Claude Code on the web enabled. Daily run caps apply; the minimum recurring interval is one hour.
- Routines run as full Claude Code cloud sessions with skipped approvals, scoped by the repositories, environment, and MCP connectors you attach.

How it relates to Rundock's routines: complementary, not a replacement. Rundock routines fire prompts at agents inside your local agent team, with full read and write access to the workspace (vault, project folders, local files, configured MCP servers). Anthropic's Routines run inside a Claude Code cloud environment with access to whatever you wire into that environment, primarily GitHub repositories and remote connectors. They do not see your local vault or your Rundock agent definitions.

The split that tends to make sense in practice: keep workspace-bound work (morning briefings that read the daily note, end-of-day syncs that write to your vault, anything that depends on local files or a Rundock agent's system prompt) on Rundock's local routines (and host Rundock on a VPS if you need 24/7 firing). Move repo-bound work (PR triage, scheduled code review, release notes) to Anthropic's Routines, which is built for that shape.

### An example setup

One pattern that works: run Rundock on a VPS and schedule context-heavy routines outside working hours, so they do not consume tokens during interactive sessions. The morning briefing, end-of-day sync, and weekly research digests all fire on the VPS while the laptop is closed. By the time the day starts, the daily note has been written and the inbox has been triaged.

### When not to bother

Neither option is worth the setup cost for most laptop-only setups, and same-day catch-up is why. The orchestrator's morning briefing is scheduled for 05:00; if you open Rundock at 09:00, it runs at 09:00. The daily note is written and the inbox triaged by the time you have made coffee, which is usually what the routine was for.

Two cases genuinely need an always-on host. The first is when the hour itself matters and not merely that the work happened: a briefing that must be sitting there at 05:00 cannot be produced by a machine that boots at 09:00. The second is a day you never open Rundock at all, because a daily routine missed for a whole calendar day is not replayed the next day.

If neither applies, schedule routines for whenever you tend to be at the machine and let catch-up absorb the rest.

## Where routine output goes

When a routine fires, the spawned Claude Code subprocess produces output on stdout (stream-json) and stderr. **Rundock discards stdout, and keeps stderr in a file only until the run ends.** The child's stdout is a pipe that Rundock reads for as long as the child runs, keeping none of it, and its stderr goes to a file beside the run's record in `.rundock/runs/`. All Rundock looks for on stdout is whether the agent and its connectors have loaded, before the prompt is given, and it remembers only each connector's name and status (see [Scheduler behaviour](#scheduler-behaviour)); a routine started with its prompt on the command line has its stdout attached to the null device. So a routine can print as much as it likes and every write completes: a file, unlike a pipe, has no reader to wait for. The file is created new, readable by your user alone, and never opened through a link or over a file already there. Only its last 4 KB are kept, because Claude Code's refusal is the last thing it writes: every 50 ms while the child runs, a file holding more than that has its last 4 KB kept in memory and is emptied. The file is cut back, not capped as it is written: a child that writes fast enough, or a Rundock busy enough to look late, can leave more than 4 KB in it between two looks, and a write that lands in the moment the file is being cut is lost with it. A hard limit would need a pipe, and an unread pipe is the hang described below. When the child ends, Rundock reads the last 4 KB once, through the descriptor it opened, for the one line that says Claude Code could not load the agent file (see [Scheduler behaviour](#scheduler-behaviour)), and removes it, whether the run finished, failed, crashed or never started. A file left by a Rundock that died mid-run is removed at the next startup. If the file cannot be created, stderr goes to the null device. (Pinned by `test/unit/doc-claims.test.js`, which reads this sentence and the configuration the scheduler really passes to the spawn, and fails if either moves without the other.) The model's response and its running commentary do not flow back into a Rundock conversation or notification. What the run *changed* is a separate question with a separate answer: see **What a run can say it changed**, below.

This page used to say the pipes were open but unread, and described that as a deliberate choice. It was a hang. Nothing was reading them, and an unread pipe fills: past roughly 128 KB of output the subprocess could no longer complete its writes and so never exited, so the run never recorded an outcome, the routine stayed marked as in flight, and it did not run again until Rundock was restarted. Verbose stream output passes that in the opening list of available tools alone, and stderr filled the same way. Reading stdout until the child has exited, and writing stderr to a file rather than a pipe, removes the hazard. Whether Rundock should learn from that output what a run did was left open here, and the answer is no: it reads Claude Code's session transcript, which needs nothing from the spawn and is the only source that records whether a write succeeded rather than only that the model asked for one. The one line read from stderr is read after the child has ended, from a file, and never from a pipe.

What Rundock does record:

- The routine's `lastRun` timestamp.
- The routine's `status` (`running`, `completed`, `failed`, `cancelled`, or `interrupted`). `completed` and `failed` normally follow the subprocess exit code, with one exception: a run whose agent declares that it failed is recorded as `failed` (see [A run can say it failed](#a-run-can-say-it-failed)). `cancelled` is written when the run was stopped from outside it, which is a different fact from a run that failed and is recorded as one. `interrupted` is written when a run left marked `running` is loaded back and nothing in the running process answers for it, so a routine killed mid-run is distinguishable from one that failed. A run that is still going in the process doing the loading is left alone: **switching workspace no longer reports a run in flight as cut short**, because the process knows which runs it started and has not yet ended, and that run goes on reporting `running` until it really ends.
- The routine's `duration` in seconds.
- A `notice` on the run's record, written only when Claude Code could not load the agent file and the run went ahead as a plain session: see [Scheduler behaviour](#scheduler-behaviour).
- An `error` string, written only when a start never produced a subprocess at all. A routine whose spawn throws is recorded as `failed` with the reason the failure gave, and with a `duration` of zero, because nothing ran. Its `lastRun` is the instant the start was attempted, so the ordinary guard holds it for the rest of its period rather than retrying it every 60 seconds; the next period attempts it again. One routine failing this way does not stop any other routine on the same tick.

These fields update in the Routines panel and on the agent profile in real time over the WebSocket, after a failed start as after any other.

### A run can say it failed

An agent that runs into trouble usually says so in its final message and then exits cleanly, and a clean exit on its own would be recorded as a success. Rundock does not read intent from prose, so a routine that wants a failure recorded says it in one fixed form: **the last line of the agent's final message is**

```
RUN STATUS: failed: <reason>
```

The run is then recorded as `failed`, with `<reason>` as its `error`, and the routine's own status reads `failed` too. The run's record also carries `declared: true`, and the run screen shows it as **Reported failed** with the reason, apart from a run whose process failed, which reads **Stopped early**. The reason is optional: `RUN STATUS: failed` on its own records the failure with a sentence saying no reason was given.

The rules, stated exactly because a skill author depends on them:

- Only the **last non-empty line** of the **final** message counts. A declaration followed by more text, or a run that ends on a tool call rather than a message, declares nothing.
- `RUN STATUS` is matched without regard to case, and markdown emphasis or a code span around the line is ignored, because a model adds them unasked. Any other wording is not a declaration.
- `RUN STATUS: succeeded` is accepted and changes nothing.
- A run that declares nothing is recorded exactly as it was before this existed: a clean exit is `completed`, and its record has no `declared` field. No existing routine changes state because of this.
- A run that was stopped from outside stays `cancelled`, whatever it declared.
- It is read from the run's session transcript, so it applies to Claude runs. A Codex run leaves no transcript and cannot declare a failure this way yet.

A skill that runs as a routine should end with the line whenever it could not do its job, for example: `RUN STATUS: failed: labels could not be applied (the keychain was unavailable)`.

### What a run can say it changed

Every run keeps a record of its own under `.rundock/runs/`, and that record lists the files the run changed: the path, the tool that touched it, whether the file was created or edited, and when. It also says who started the run, in its `trigger` field: see [Running a routine now](#running-a-routine-now).

It comes from the session transcript Claude Code writes for the run, not from the run's output. Each run tells Claude Code which session to be, so its transcript is found by an identity the run chose rather than by looking for whatever changed most recently, which would answer with another run's files and look perfectly plausible doing it. The transcript records each tool call's outcome, so a write that failed is not listed as a file the run changed.

Three limits, stated rather than implied. A file written through a shell command is not on the list, because there is no path argument to read: the list covers the file tools and nothing else. The record says when the run used the shell (`usedShell: true`), and the run screen says so under the list: that the list may be incomplete, or, on an empty list, that no files were changed through the editor and files written through the shell are not counted. A run whose changes cannot be established reports that it does not know, which is a different answer from a run that changed nothing; nothing here turns the first into the second. And a run that **delegated work to a subagent** reports that it does not know, for the reason below.

**A run the process died inside.** A record is opened when a run starts and closed when it ends, and the closing only ever runs from a live handler. So a Rundock that quits, sleeps or is killed mid-run leaves that record open. On the next startup Rundock closes it: the record reports `interrupted`, the same word the routine's own status uses, so the two never disagree about whether that run is still going. The transcript is usually still on disk, which was one of the reasons for reading the transcript rather than the run's output, so an interrupted run can normally still say what it changed. Where the transcript is gone it reports that it does not know and names why, rather than reporting an empty list. It does not report when the run ended, because nothing knows: the process that would have written that instant is the one that died.

**A run somebody stopped.** A run in flight can be reached from outside it, by the id its record is filed under, and stopped. On a Claude run that signals the whole process tree the run started, not only the process Rundock spawned, because the agent starts children of its own. On a Codex run it interrupts that run's turn rather than the shared app-server, which other runs and your own conversations are using. The record then reports `cancelled`, and so does the routine's own status, so the two agree in one word as they do for an interrupted run. **`cancelled` means a stop was asked for before the run ended, not that the stop is what ended it.** Nothing can tell those apart: the signal is delivered by the operating system and the interrupt by another process, and neither reports back which of them an ending was caused by. So a run that was already finishing when you stopped it, one that traps the signal and exits cleanly on its way out, and one whose stop could not be sent at all and then ended by itself, all read as stopped. The alternative would be to describe a routine you stopped as one that simply completed, in the case where you most need to see that your stop is what ended it. A stopped run carries a real ending and a real duration, unlike an interrupted one, because this ending was witnessed. **The routine is released, and runs again at its next slot.** It does not run again in the period it was stopped in: stopping a run does not undo the fact that it ran, so the ordinary once-per-period guard holds for the rest of that day, or that weekday. Stopping a run that has already finished does nothing at all, signals nothing, and leaves the record it already wrote exactly as it was.

**Delegation.** When a run hands work to a subagent, the subagent gets a session transcript of its own, filed under a directory named for the run's session rather than inside the run's own transcript. That file records which tool the subagent asked for and the file it named, and it records the outcome as an English sentence with no structured payload at all. So Rundock can see that a subagent asked to change a file and cannot say what came of it, and reading the sentence to decide whether a file was created or overwritten would be a guess. A run whose subagent asked to change any file therefore reports `delegated`: its changes are not known. A run that delegated work which touched no files keeps its list.

**Web tools.** A run that searches the web is read normally. This was an open question, because a research digest is the leading example of a routine and every one of them searches: on Claude Code 2.1.240 a web search appears in the transcript as an ordinary tool call and produces no shape the reader refuses. The capture that settles it exercises a search on every re-capture, so the day that stops being true the capture fails rather than the product going quiet.

The second limit covers more than a missing file. The transcript format belongs to Claude Code, so Rundock pins it to a transcript captured from a real run (`scripts/transcript-truth`, re-captured with `npm run transcript:truth -- --capture`). If a run's transcript arrives in a shape that capture has not shown, the run reports that it does not know rather than reporting a shorter list. A quietly incomplete list would be worse than no list, because the record is what a later revert would act on.

### Do the permission hooks run for a routine?

**Yes.** A routine spawns with `--dangerously-skip-permissions`, and it is reasonable to assume that means Claude Code's `PreToolUse` hooks are skipped too. They are not: the hooks still run, and they still run *before* the tool does.

This was established by running it rather than by reading, and it is re-run every time the transcript capture is taken, so the answer carries a runtime version instead of a date. The capture harness configures a `PreToolUse` hook in the shape Rundock scaffolds (matchers `Bash` and `Read|Write|Edit|MultiEdit|NotebookEdit|Glob|Grep`, a fail-open script that records what it was asked about and exits 0), spawns a real run in the routine's own shape (`--print --output-format stream-json --verbose --dangerously-skip-permissions --session-id <uuid>`, output discarded), and records what the hook saw:

```
npm run transcript:truth -- --capture
```

On Claude Code 2.1.287 the hook was consulted 9 times, about `Edit`, `NotebookEdit`, `Read` and `Write`, including the write that then failed. Each payload named the tool about to run and the path of the run's own transcript. (These numbers are read out of the capture by `test/unit/doc-claims.test.js` and asserted against this sentence, so a re-capture that moves them fails rather than leaving the prose stale.) The recorded answer, the matchers, the spawn shape and the tools it was consulted about all live in `scripts/transcript-truth/captured-transcript.json` under `permissionHook`, and `test/unit/session-transcript-capture.test.js` asserts them.

Why it matters beyond the curiosity: a hook is the only thing that runs *before* a write, so it is the only place that can copy a file's bytes before they are overwritten. Reading a transcript afterwards can say what changed but never what it used to be. Any future feature that needs to undo a routine's work depends on the answer above being yes.

The practical implication: any routine that needs to leave a trace should write that trace itself, through the agent's tools. A morning briefing that creates a file in the daily note, a research digest that writes a markdown report to a folder, an end-of-day sync that updates a task manager via MCP: all of these work because the agent's system prompt instructs the agent to write its output to a known location. A routine that simply asks the model to think out loud will produce output that nobody ever reads.

**Where a routine's permission card appears.** A routine has no conversation, so a card its agent raises is attributed to its run by the hook token the run was started with, and is shown in the **approvals dock**, over whatever screen is open, under the routine's name and the agent's ("Morning Briefing, run by Ada"). It never appears inside a conversation. A low-risk read raises no card at all: the server answers it itself, from the decision the window makes, whether or not a Rundock window is open, so a routine on a server or with its tab closed runs its reads rather than waiting on a card nobody can answer. So does a command an "Always allow" you saved covers: the server applies that answer itself, whether or not a Rundock window is open, so a routine never waits on a card for something you already allowed. Only an answer Rundock saved is applied, and a high-risk command and anything that asks every time, a Keychain line among them, still raise a card under any saved answer. A place outside the workspace that a file tool (Read, Glob, Grep, Write, Edit, MultiEdit or NotebookEdit) reaches inside a folder you chose "Always allow this folder" for is answered by the server with no card, as it already was: that grant covers everything under the folder except a secrets-tier path, an answer file, a shell startup file (and a write to a folder that holds one) and Rundock's console folder, and it never answers a shell command. Every other place outside the workspace the hook graded (any a shell command reaches, and any a file tool reaches that no such grant covers), an answer file, a shell startup file, a Keychain line, a secrets-tier path, and anything not low risk that no saved answer covers still raises a card, as below. Each run gets a token of its own when it starts, held only in Rundock's memory, and Rundock decides which run a request belongs to from that token alone, never from anything the request says, so one routine cannot raise a card that names another. A subagent the run's agent starts with its Task tool, and a `claude` started from the run's own shell, carry the run's token too, so their cards are the run's. The token is retired when the run ends: a request carrying it after that is refused, as is a request whose run Rundock cannot find. An unanswered card is denied at the usual timeout, the same as a conversation's, and once a request has timed out, been answered in any window, or lost the process that asked, its card says so and can no longer be answered.

**What a routine is told when a card is refused.** In a conversation, a refusal (a card denied or left unanswered, or a command the sandbox blocked) tells the agent not to retry it or find another way round, and to stop and ask you what to do. A routine has nobody to ask: what it says goes nowhere, and no reply can reach it, so those words used to end the run there, with nothing saved, and the run still read as finished. A routine's agent is told instead to carry on with the rest of the job without that step, or, if it cannot finish without it, to make the last line of its final message `RUN STATUS: failed: <one-line reason>`, which records the run as failed with that reason (see [A run can say it failed](#a-run-can-say-it-failed)). It is still told not to retry the refused step or work round it. A run counts as a routine's when its agent was started with no conversation, which only the scheduler does; an agent delegated to inside a conversation belongs to that conversation and is told to stop and ask. The same holds when Rundock cannot check a request at all (the check fails, or its answer never arrives): the request is refused, and a routine is told what to do next in the same words.

**The record counts the refused cards.** A run's record carries `refusedCards`: how many of the cards its agent raised were denied or left until they timed out. Rundock counts them as each card is settled, on the run whose token the card's request carried, so the number is there whatever the agent says or leaves out, and no request can move it to another run. Each card is counted once, and a step asked again raises a new card that is counted again. A subagent the routine's agent starts with its Task tool, and a `claude` started from the run's own shell, carry the run's token, so their cards are the run's and are counted on its record too. An approved card is not counted, and nor is one whose agent ended before it was answered. A card still open when its run ends, because something the run started is still waiting on it, is refused as the run's record closes: whatever asked is told no, every window takes the card down, and it is counted with the run, so the closed record includes it. An answer that arrives for it afterwards, from a person or from its timer, changes nothing, and the closed record is never written to again. Only an answer of `true` approves a card: any other answer refuses it, and is counted as the refusal it is. The open record is rewritten with each refusal, so a run read while it is still going, or one Rundock closes as `interrupted` on its next startup, carries the count so far. A run with no refused cards has no `refusedCards` field, as did every record before the count existed. The run's own page shows the count under how long the run took ("2 permission cards were refused or left unanswered."), and shows nothing for a run with none, so an older record reads as it always did. If the record cannot be written, the count is lost, and the answer the agent was given and the run's outcome are not changed.

**A failing routine has a notice.** A routine is failing when the newest scheduled run that either worked or failed is one that failed, and no run has worked since. Rundock then shows one notice for it above whichever view is open, in every window showing that workspace, and keeps it there after a restart. It says how many scheduled runs have failed in a row, since which day, and the reason the agent gave for the latest one, in quotation marks after the agent's name. A further failure changes that notice and never adds a second. Where a run on Claude Code failed and named a connector whose sign-in had lapsed, the notice names that connector instead of the agent's reason, and you can sign in to it again from there and then run the routine. Where the agent has more than one routine of that name, the notice can't tell which one failed, so you run it from its own row instead. After a restart Rundock asks Claude Code whether the sign-in has lapsed before it opens one. Runs that were cancelled or interrupted, and failed runs you started yourself, are not counted and do not end it.

**View run** opens the latest failed run. Closing the notice closes it in every window, and it stays closed while the same routine goes on failing. Any run that works clears it, whether you started the run or the schedule did, and a failure after that is a new notice. Closing it does not change the routine's row in the Routines panel, which goes on saying how many runs have failed in a row and since which day. Notices you have closed are kept in the workspace, in `.rundock/dismissed-failures.json`.

There is no built-in notification when a routine completes. The user notices a routine ran by either seeing the timestamp update in the Routines panel, or seeing the file the agent wrote, or seeing the tasks the agent created.

## The Routines panel

The Routines panel sits at the bottom of the left sidebar, beneath the team list and the platform agent list. It is workspace-level: routines from every agent in the workspace are aggregated into one flat list.

Each row in the panel shows three things:

- The owning agent's avatar (icon and colour from the agent's frontmatter).
- The routine's `name`.
- A short formatted schedule: `5:00 AM` for daily, `Fri 4:00 AM` for weekly.

While the scheduler is running a routine, the schedule text is replaced with a `Running...` indicator in the workspace's working colour. A run you pressed is shown on the Routines list's own row, which reads the in-flight fact; the panel follows the scheduler's runs only.

The panel is display-only: rows there are not clickable. The controls live on the Routines list itself, which each row reaches: Run, the pause switch, Edit schedule and Delete, in that order, with Run first because it is the control reached for most while a routine is being set up (see [Running a routine now](#running-a-routine-now)). A routine that is not enabled carries a **Turn on** control on its row, and the offer says what pressing it does, including that a routine whose time has already gone today runs shortly after being turned on rather than waiting for tomorrow. The offer is withheld where turning it on would not actually start the routine, such as a routine that is also paused or whose schedule cannot be read, because there is nothing truthful a Turn on control can promise on a row that will not run once it is pressed.

The agent profile page shows a richer Routines card for each agent that owns routines. Each entry on the profile shows the routine's `name`, the raw `schedule` string, and a status line: `Last run: <relative time> (<status>)` once a run has occurred, or `Not yet run` before the first run.

## Complete example

This is an example `chief-of-staff.md` agent. It owns one routine: the morning briefing. Every field is one Rundock reads.

```yaml
---
name: chief-of-staff
displayName: Cos
role: Chief of Staff
type: orchestrator
order: 0
icon: ★
colour: "#E87A5A"
description: >
  Chief orchestrator. Protects the user's time, routes work to specialists,
  manages priorities, and runs daily briefings.
capabilities:
  does: Routes work to specialists, manages priorities, daily briefings, session starts, challenges low-leverage tasks
  reads: Entire workspace, task list, calendar, meeting notes, reading highlights
  writes: Daily briefings, meeting notes, knowledge graph updates, task management
  connectors: Tasks, Calendar, Meeting notes
routines:
  - name: Morning briefing
    schedule: every day at 05:00
    enabled: true
    prompt: Run the morning briefing
    description: Triage today's tasks, calendar, and content pipeline at 5am.
model: opus
---
```

Notes on this routine:

- The schedule uses the daily form, two-digit zero-padded. The scheduler matches it on the first tick that follows 05:00 each day.
- The prompt is short. It assumes the agent's system prompt knows what "the morning briefing" means and how to produce it, so the routine names the job and the agent's own instructions carry the detail. A prompt that had to restate the whole procedure would be a prompt the agent file should have held.
- The description appears on Cos's profile under the Routines card. It does not affect the scheduler.

## Common patterns

A handful of patterns that work well in practice. Each one is a small recipe.

**Morning briefing on the orchestrator.** Fires at 5am, runs whatever the orchestrator's body defines as "session start". The orchestrator writes the briefing to the day's daily note so the user sees it when they open the workspace.

```yaml
routines:
  - name: Morning briefing
    schedule: every day at 05:00
    enabled: true
    prompt: Run the morning briefing
    description: Triage today's tasks, calendar, and content pipeline at 5am.
```

**End-of-day sync on the executive assistant.** Fires at 9pm, pulls the day's meetings from the meeting-notes connector, writes meeting notes, creates action items in the task manager, updates the people graph.

```yaml
routines:
  - name: End-of-day sync
    schedule: every day at 21:00
    enabled: true
    prompt: Run the end-of-day sync
    description: Pull today's meetings and write notes, tasks, and people updates.
```

**Weekly research digest on a research-focused agent.** Fires once a week before the user is awake. The agent runs a long pipeline (LinkedIn analysis, competitor scan, trending research) and writes a digest to a known folder.

```yaml
routines:
  - name: Weekly research digest
    schedule: every friday at 04:00
    enabled: true
    prompt: Run the full weekly research pipeline and produce a digest
    description: Weekly content opportunities digest. Runs Friday before the working day starts.
```

**Weekly AI intelligence digest on the AI research lead.** Fires once a week on a different day so the two long-running weekly routines do not collide.

```yaml
routines:
  - name: Weekly AI intelligence digest
    schedule: every saturday at 03:00
    enabled: true
    prompt: Run the full AI research pipeline and produce the weekly signal digest
    description: Weekly AI intelligence digest covering frontier labs, open-source LLMs, and Rundock competitors.
```

**Multiple routines on one agent.** An agent can own as many routines as needed. Use distinct `name` fields and stagger the times so two routines on the same agent do not fire in the same minute.

```yaml
routines:
  - name: Morning sweep
    schedule: every day at 06:00
    enabled: true
    prompt: Run the morning sweep
  - name: Afternoon sweep
    schedule: every day at 14:00
    enabled: true
    prompt: Run the afternoon sweep
```

## Common pitfalls

A few specific things that go wrong silently.

**Cron expressions never fire.** The scheduler does not understand cron. A routine with `schedule: 0 5 * * *` parses fine, registers fine, and never runs. There is still no error and no log line, but it is no longer invisible: the routine's row in the Routines list reports the unreadable schedule and gives a daily, a weekly and a monthly form that works. If a routine appears to do nothing, its row is the first place to look and the schedule string is the first thing to check.

**Hours without a leading zero never fire.** The pattern is exact. `every day at 9:00` does not match `every day at (\d{2}):(\d{2})`. Always zero-pad.

**Capitalised weekdays never fire.** The schedule string is lowercased before matching, so `every Friday at 04:00` works in practice. But the parser only matches one full lowercased weekday word. `every Fri at 04:00` and `every Mon-Fri at 09:00` do not match. For Monday to Friday, write `every weekday at 09:00`; for other days, list them in full, as in `every monday and thursday at 09:00`.

**Rundock is closed for a whole day when the schedule comes due.** The scheduler is in-process, so a routine can only fire while Rundock is running. If Rundock is shut at 05:00 but opened later the same day, the morning briefing fires when you open it: that is the catch-up window described above. What is lost is a day Rundock is never opened at all, because the window is the calendar day and it does not carry over. Routines are best suited to cadences you keep Rundock running through; for one that must never miss a slot, schedule it when Rundock is reliably open.

**Routines that need their output read.** Rundock discards the routine's stdout. If the agent does not write its output somewhere durable through tools (file system, a task manager, a notes app, etc), the run produces nothing the user can find later. Always design routines so the agent writes a trace.

**Two routines on the same agent fire in the same minute.** Both routines spawn Claude Code subprocesses concurrently. They do not share context, conversation history, or file locks. Stagger the schedules unless the routines are genuinely independent and idempotent.

**A routine takes longer than the next scheduler tick.** Long-running routines (a weekly research digest can run for many minutes) are fine. The scheduler runs every 60 seconds, but the schedule guards prevent the same routine being launched twice in the same window. The next-run calculation only fires once per period (a day, a week, one of a set's days, or a month), regardless of how long the previous run took.

**Routine name changed after first run.** The routine's lastRun guard is keyed on `agentId:name`. Renaming a routine creates a new key, which means the new name has no run history and may fire immediately on the next tick if its schedule has already passed. To rename a routine without an immediate re-fire, do it just after a known successful run rather than just before the next due time.

## Pointers

- [AGENTS.md](AGENTS.md): the agent frontmatter reference, including a brief on the `routines:` array that points back here.
- [ARCHITECTURE.md](../ARCHITECTURE.md): where the scheduler sits in the server's process model and what `.rundock/` does and does not persist.
- The agent files in `.claude/agents/`: the canonical reference for what works in practice.
