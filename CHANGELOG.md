# Changelog

All notable changes to Rundock are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/).

> Versions prior to 0.7.1 used minor bumps for all changes. From 0.7.1 onward, minor = new capabilities, patch = refinements and fixes.

## 0.16.1: Tidier Replies and Attachments (2026-12-31)

Opening a reply's Details no longer moves the reply: the steps and token counts now open in a panel of their own underneath. If you add a PDF for an agent on Codex, Rundock now says why it can't be used and leaves it out, so you can still send your message. An image or PDF you open larger now sits below the top bar, so the whole of its X works.

### Changed

- **Opening Details no longer moves the reply:** before, a short reply could widen when you opened its Details, and the time at its top right moved. Now the steps and the token counts open in an outlined panel under the reply, and the reply stays where it was.

### Fixed

- **A PDF no longer holds up your message to an agent on Codex:** Codex can't read PDFs yet. Before, a PDF was added to your message anyway, and you couldn't send until you removed it. Now Rundock leaves it out as you add it and tells you why, so you can send your text and your other files.
- **You can close an enlarged attachment with any part of its X:** before, its name and its X sat across the top bar, where the desktop app has the window's own buttons, so clicking part of the X might do nothing. Now both sit below the bar.
- **Approval cards line up:** before, parts of a card started at three different distances from the left, the "Asked by" line included. Now the icons sit in one column and the words in another, with the agent's avatar above the warning icon.
- **Skills and agents saved by Doc no longer end with stray backticks:** before, a file that ended with a code example could be saved with an extra line of backticks at the bottom. Now that line is left out.
- **Doc works from your workspace when it makes a skill:** before, when you asked for a simple skill, Doc could go looking in your other folders, with a card asking for access each time. Now Doc's instructions tell it to use the workspace's own files, and to look elsewhere only when you ask.

## 0.16.0: Teammates at Once (2026-12-29)

An agent that leads others can now start up to five teammates and helpers at once, and a panel shows who is working on what, with Stop on each. You can attach images, PDFs and text files to a message, and see how long each reply took and the tokens it used. Agents can no longer change your permission answers or workspace settings by editing Rundock's own files.

### Added

- **Attach files to a message:** add images, PDFs and text, Markdown or CSV files with the + button, or by pasting or dropping them onto the conversation, up to 5 files and 20 MB per message. If Rundock can't take a file, it says why as you add it. Sent files stay with the conversation, open larger when you click an image or PDF, and are removed when you delete the conversation. Large images are scaled down first, and the agent sees only the first frame of an animated one. Agents on Codex can't read PDFs yet, and take up to 20 images or 10 MB of images in a conversation.
- **Teammates and helpers working at once:** an agent that leads others can now start up to five teammates and helpers at the same time, while you stay with the agent you were talking to. A panel in the conversation shows who is working and on what, with Stop on each. A helper that stops before finishing, or two that edit the same file, are named in the conversation.
- **See what each reply used:** each agent reply now says how long the agent worked on it, such as "Worked 4 min 05 s". Details lists the steps it took and the tokens Claude Code or Codex reported for that reply. The line shows on replies that arrive while the conversation is open, as the step list did.

### Changed

- **Handovers you can follow:** when one agent hands the conversation to another, a line now says who handed over to whom and who handed it back. If a teammate stops before finishing, Rundock says so in the conversation, with the reason, instead of carrying on as if the work were done. On Codex this replaces the separate error card, so you see one notice.
- **Approvals say who asked:** each approval card in a conversation now names the agent that asked for it, with their avatar. A card's buttons wait half a second after it appears or moves, so a click meant for one card can't land on the next.
- **The editor stops a save larger than 28 MB:** the file on disk is left as it was, and the editor says why it wasn't saved.

### Fixed

- **Agents can no longer change your permission answers or workspace settings:** before, when an agent edited the files that hold them, Rundock showed a card, and allowing it saved whatever the agent had written, "Always allow" answers included. Now the edit is refused with no card, and the agent tells you what it wanted to change, so you can make the change yourself in Rundock. A shell command that writes those files still asks.
- **The setup screen no longer freezes while it checks for Claude Code:** before, on Windows, the first start of a new Claude Code could hold the whole window for a minute, and a copy that was slow to start was reported as not installed. Now the window keeps answering, a copy that is installed but slow to start is shown as such, and Rundock adds its folder to your user PATH with every existing entry kept as it was, so a new PowerShell window recognises `claude`.
- **Claude Code and Codex are found on Windows when your user name has accented letters:** before, if your user name had letters outside plain English, such as Zoë, José or 日本, Rundock misread the folder Claude Code and Codex were installed in, so setup never finished and no chat started. Now Rundock finds both there.
- **Agents tell you where a connector key goes:** before, agents said `.rundock/mcp-secrets.json`, the file connector keys go in, does not travel with the workspace. Now they say it is kept out of git because setup adds `.rundock/` to `.gitignore`, but a synced folder such as OneDrive, iCloud or Dropbox copies it to every device the folder syncs to, so a key put there goes wherever the workspace goes.
- **A reply that ends after you switch workspace is saved where it belongs:** it is saved with its conversation in the workspace you left, and nothing from that conversation is written into the one you opened.
- **You're told when an agent is given a shortened copy of a long conversation:** before, an agent brought into a long conversation was handed only a shortened copy of it, and nothing told you. Now a line in the conversation names the agent and says how to give it what it needs from earlier: paste it again, or save it as a file in the workspace.
- **Connector changes show what they do, and do only that:** before, the card for an agent's change showed only the new version, allowing it could overwrite something you hadn't seen, and nothing told you how it ended. Now the card shows the connector as it is and as it would be, with the values of its environment variables and headers hidden, and warns when a variable can change what runs on your computer. Allow saves only that change, or nothing if your connectors changed while the card waited. The conversation then says whether it was saved, refused or failed, and the agent is told too.
- **An agent no longer picks up a teammate's session:** before, once the earlier session of the agent leading a conversation had expired, your next message to it could resume the session of a teammate it had brought in, so the teammate's work carried on under the lead's name and, if the teammate was Doc, its changes to the team were refused. Now each agent resumes only its own session, or starts a new one.
- **A command you approve to run outside the sandbox now runs:** before, approving the card for a command an agent wanted to run outside the sandbox did nothing, because Claude Code asked again and nothing answered it, so the command never ran. Now your approval lets that one command run, once. If Claude Code refuses it anyway, the conversation says so and tells you that you can run it yourself in a terminal.

## 0.15.9: Sign-In That Says Why (2026-11-18)

Rundock now works with a Claude Code folder moved by `CLAUDE_CONFIG_DIR`, and the setup screen tells you why sign-in failed when you ask. Agents can no longer reach your Claude Code or Codex sign-in files by spelling the path another way, and wherever the sandbox is on, it now refuses those reads itself. Notes suggest links as you type `[[`, the nav rail has keyboard shortcuts, and a Claude Code or Codex installed through npm now starts on Windows. Updating is recommended.

### Added

- **Link to a note as you type:** typing `[[` in a note opens a list of notes to link to, narrowed as you type. The arrow keys move through it, and Enter, Tab or a click puts the link in, which one undo takes out again. Escape closes the list and leaves what you typed. Notes that share a name show their folder.
- **Keyboard shortcuts for the nav rail:** Cmd+1 to Cmd+7 open Conversations, Team, Skills, Routines, Files, Pins and Map, and Cmd+, opens Settings. On Windows and Linux it's Ctrl. Each rail icon's tooltip shows its shortcut.
- **See where a conversation was summarised:** when a conversation grows too long, the runtime summarises the earlier part to make room. A quiet line now marks the spot, "Earlier messages were summarised to make room", with a Why? that explains what that means. While a summary runs, the line says so.
- **The setup screen says why sign-in failed, when you ask:** once Sign in to Claude has opened the terminal, a new I've finished signing in button checks straight away. If sign-in still hasn't worked, the step shows Claude Code's own words, such as "Not logged in · Please run /login", and on a Mac a hint about `CLAUDE_CONFIG_DIR`. The checks Rundock makes by itself while you sign in stay quiet. Reported by @ryantaylor16.

### Changed

- **Rundock follows a moved Claude Code folder:** the Mac app opened from Finder or the Dock doesn't see variables set in your shell profile, so with `CLAUDE_CONFIG_DIR` set there, the setup screen looped on sign-in. Rundock now reads the variable from your login shell, only after a sign-in check fails, and uses it when it names Claude Code's usual folder, as in the report. With the variable set, past conversations, the Connectors view and the sandbox status now read from the folder it names, and the card for secrets covers the sign-in files kept there. A folder elsewhere isn't taken from your shell profile yet: set it with `launchctl setenv` for now. Reported by @ryantaylor16.

### Fixed

- **Your sign-in files are better protected:** a command that named Claude Code's or Codex's sign-in file with joined quotes or escapes, such as `cat ~/.claude/".credentials.json"`, could read it with no card. It now raises the card for secrets. So does reading one from a workspace opened at your home folder, through a link in the workspace, or in Claude Code's backups folder. When Rundock's permission check can't reach Rundock, a read of a sign-in file is now refused, where it was allowed. Wherever the sandbox is on, it now refuses reads of the sign-in files as well as writes, so a command that reaches one in a way the check doesn't spot is still stopped. Workspaces are updated the next time you open them.
- **A permission card stays when you switch conversations:** a card that arrived while its conversation was on screen was lost if you switched away and back, and the request was denied when it timed out. It now stays until you answer it, and the conversation shows a dot in the list while it waits.
- **Claude Code and Codex installed through npm start on Windows:** Rundock couldn't start npm's `claude.cmd` or `codex.cmd`, so a runtime installed only that way never started a chat. Rundock now starts the program the package names directly.
- **A PowerShell Always allow covers only what it names:** on Windows, an Always allow saved for one PowerShell command could answer later commands that only began the same way, a write included. It now covers only the command it was saved for.
- **Agents point you to Add routine:** asked to schedule one of their skills, agents wrote out a `routines:` block and told you to ask Doc to add it. Every agent now points you to Add routine, under Routines in the rail or on the agent's page, which schedules the skill and approves the routine when you save it. Doc writes a routine by hand only when it runs no skill, and tells you it waits in Routines until you approve it.
- **A routine that searches with `find` no longer stops on a card:** a search for a file named by a shell variable, such as `find . -path ./.rundock -prune -o -name "$t.md" -print`, was judged as possibly changing every folder it named. Because it named Rundock's own settings folder, if only to skip it, the card asked every time, so a routine with nobody there to answer stopped. A variable in double quotes that is the name or path pattern `find` matches against now counts as part of a read. Any other variable in a command still raises a card.
- **Sign in to Claude goes straight to the browser:** Sign in to Claude on the setup screen now opens Claude Code's sign-in in the browser and finishes there, as Reconnect Claude does, rather than starting Claude Code in a terminal that asks whether you trust your home folder. A Claude Code older than 2.1.41, which doesn't have that sign-in command, still opens as before.
- **A quiet Claude Code agent stays shown as working:** while a Claude Code agent summarised earlier messages, thought, ran a long command or waited for you to answer a card, it could go quiet for more than 90 seconds. The conversation then went back to ready, and the answer arrived later with no sign it was coming. The conversation now stays shown as working until the agent finishes, as it already did for Codex agents.
- **Smaller fixes:** a saved conversation you leave before its history loads no longer drops out of the sidebar, and its history no longer appears in the conversation you switched to. A saved agent or skill file that ends with a code example keeps its closing fence. Doc now types `<`, `>` and `&` as themselves rather than as `&lt;`, `&gt;` and `&amp;`. The README now says Rundock works with your Claude and ChatGPT subscriptions.

## 0.15.8: Routines That Run Without You (2026-11-13)

Routines can now run on the days you choose or once a month, can be switched off on one computer, and keep going when you switch workspace. With nobody watching, a routine now gets through its reads and the commands you've already allowed, and carries on or says it failed when a step is refused. Only Doc can now change your agents and skills, and it asks you first when another agent brings it in. This release also closes several ways an agent could run a command or change a file without asking, so updating is recommended.

### Added

- **Run a routine on the days you choose, or once a month:** in the routine editor, Week now has a box for each day, so a routine can run on weekdays, at weekends or on any mix of days, at one time. Month runs it on a day from the 1st to the 28th, or on the last day of the month. If Rundock was closed when a routine was due, it runs once when you next open Rundock that day, or that month for a monthly routine, and its row says Ran late. Earlier versions of Rundock can't read these schedules and don't run them.
- **Turn routines off on one computer:** a switch at the top of the Routines list, Routines on this computer, turns a workspace's routines off on the computer in front of you only. It doesn't sync, so other computers sharing the workspace keep running them. While it's off, nothing is recorded as missed, and Run still works.
- **Open the files a routine changed:** on a routine's run screen, each changed file the Files view can show is now a link that opens it. A run that used the shell now says so, because files written that way aren't listed, where it used to say the run changed no files.

### Changed

- **Routines finish with nobody watching:** with Rundock on a server or its window closed, a routine used to wait on a card nobody could see, and was refused, because only the window could answer it. Rundock now answers a routine's read-only commands, such as listing a folder, and applies the Always allow answers you've saved, with or without a window. Everything else still asks as before, and a saved answer applies only in the workspace you saved it in. In Notes mode, sorting a listing or a file and printing the date now count as reads too. When a step is refused, a routine now carries on without it or says the run failed and why, where it used to stop with nothing saved while its run read as finished. Rundock itself still has to be running, and runs the routines of the workspace you have open.
- **Routines run as their agent:** a routine now loads its agent's file, as a conversation does, so the agent's own instructions and tools apply. If Claude Code can't load the file, the routine runs that time without it, and its run screen says so and which file to fix. In Notes mode, a routine now has the same block on writing code and executable files as a conversation.
- **Only Doc changes your agents and skills:** any agent could save or delete an agent or skill file, sometimes from a reply that only showed you the file. Now only Doc does, and only when its reply asks to. Another agent that tries is refused and told to hand the change to Doc or ask you. When another agent brings Doc in, each change waits for you on a card that shows the whole file, with Allow and Deny only. Talking to Doc yourself works as before. If a change is refused or can't be made, the agent is told on its next turn, so it doesn't tell you it was done, and the line saying what happened stays in the conversation.
- **A permission check that can't run now blocks the action:** if Rundock's permission check meets an error it didn't expect or a request it can't read, the request is now refused, where it used to go ahead. On Claude Code 2.1.295 or later, a check that can't start or doesn't answer in time blocks the action too, in every Claude Code session in the workspace, including one you start in a terminal. So if the check's files have gone, for example because you moved the Rundock app, tool calls in that workspace are refused, naming the cause, until Rundock opens it again. Workspaces are updated the next time you open them.

### Fixed

- **Commands that should have asked now ask:** a command written with certain quotes or escapes could pass as only reading when it changed files or ran a program, and in Notes mode an Always allow you'd saved for one command could also cover a line that runs hidden code. Rundock now reads a command the way the shell will run it, so those lines ask, in Notes and Code mode. On Windows, a PowerShell command now runs without a card only when every part of it is a known read. And saving or removing an Always allow now builds on the version of your saved answers that Rundock last checked, so an answer an agent slipped into that file is never kept by your save.
- **Your sign-in files and shell startup files are better protected:** in Code mode, a command could read Claude Code's or Codex's sign-in file without a card when it reached the file indirectly. Those commands now raise the card for secrets in both modes, which no saved answer or folder grant covers. Agents also ask every time before changing your shell startup files, such as `~/.zshrc`, which run whenever you open a terminal, with Allow and Deny only. A change you didn't allow that gets past the card during a turn, for example from a script, is put back, and you're asked whether to keep it. Workspaces are updated the next time you open them.
- **A routine keeps going when you switch workspace:** switching workspace could end a routine running in the one you left, and its result could be recorded in the wrong workspace. A running routine now finishes and records into the workspace it started in, and a card it raises shows in the window you have open.
- **A routine runs at the time it shows:** a routine moved to a later time on a day it had already run waited until the next day, or the next week, instead of running at its new time. It now runs at the new time. With Rundock on a server in another time zone, the routine editor now names the server's zone, since that's the clock routines run on.
- **A Claude Code too old for Rundock gets a notice that says what to do:** when the first copy of Claude Code that Rundock found was too old, every chat failed with a raw error, even with a newer copy installed elsewhere. Rundock now says which copy it found and where, the version it needs, and how to update it or install a current one where Rundock looks first. Reported by @timgaunt.
- **Fewer cards for harmless steps:** agents now keep their scratch files in the workspace's own scratch folder, so saving one no longer raises a card, and some short Python scripts that only read no longer ask.
- **Smaller fixes:** routines no longer run a second time in a day after a crash or a full disk cuts a save short. A message to an agent that had just stopped no longer takes down Rundock and its conversations. A conversation kept only in Claude Code's own history now opens with its messages instead of an empty page. The routine screens are now easy to read in the light theme, and the routines sidebar works from the keyboard.

## 0.15.7: See What You Approve (2026-11-02)

Connector cards now show who an email goes to and what it says before you allow it, and in Notes mode a Claude Code agent's connector action with send as a whole word in its name always asks. An expired Claude session reconnects from the app. Code in a here-document raises fewer of the false cards that stopped routines, and agents now ask before changing the files that decide what runs outside the sandbox.

### Added

- **Connector cards show what an agent is about to do:** a card for drafting, sending, replying to or forwarding an email shows the recipients (the first three, then how many more, with Bcc always shown in full), the subject and the first lines of the message, with the whole message one click away. A calendar card shows the title, start, end and attendees, and how many people will be emailed an invitation. A send, reply or forward shows where it goes when the card can read a recipient, subject or message in the request. On these cards, any field the card doesn't read is listed under Other fields, a card never says there's no one to send to when an unread field could hold recipients, and, except on a draft, an email address in an unread field is called out. A request the card can't read this way keeps the plain card, which shows only the action's name.
- **Reconnect Claude from the app:** when Claude Code's session has expired, the card now reads "Claude needs reconnecting". On Claude Code 2.1.41 or later, Reconnect Claude opens a window that runs Claude Code's login, and you finish in your browser without typing anything. On an older version, or one Rundock can't identify, the window opens Claude Code itself, where you may need to type `/login`. Then press I've reconnected. Where no window can be opened, the card shows the one command to run.
- **Links in properties you can click:** wikilinks inside property values, including an unquoted `[[Note]]`, lists, aliases and headings, are now clickable in the properties panel.
- **Clicking a link to a missing note creates it:** in the properties panel or the note body, as Obsidian does. A bare name is created in the current note's folder, and a path counts from the workspace root. Links to missing notes are drawn muted with a dashed underline.

### Changed

- **In Notes mode, a Claude Code agent's connector action with send, reply, forward or delete as a whole word in its name always asks:** the card has no Always allow, a send, reply or forward says Allow once, and an Always allow saved earlier for these no longer applies. When Rundock can't ask, they're refused. A few close words, such as `resend`, `remove`, `archive` and `cancel`, ask the same way. Other names, such as `sendmail`, `replies_create` or `post_message`, are graded like any other action.
- **Suggesting a meeting time no longer asks:** finding a time from calendar availability is a read, like listing events.

### Fixed

- **A save the drive cuts short is never reported as saved:** on a nearly full drive, a save could keep only part of a note, lose what it held before, and still say "Saved". This affected the editor and boards from 0.15.4 and extension views from 0.15.0. A save now writes the whole note or says it failed, and when it fails, Rundock puts the note's previous version back. If even that isn't possible, your changes stay on screen and a line says the file on disk may be incomplete. Saves that work are unchanged.
- **Fewer false "outside your workspace" cards from code inside a command:** a here-document raised cards for text that only looked like a path, and those cards stopped scheduled routines. Code in a here-document, other than shell code, is now judged by the quoted paths it names, not by its other words. `python3 -c` and `node -e` code is now read the same way, which it wasn't before: a quoted path that starts at a real folder outside the workspace counts as an outside path in Notes and Code mode, even if the code only prints it. A `cd` partway through a command is followed when `&&` comes next.
- **Earlier messages stay in view after a new message:** a conversation whose earlier messages were only in Claude Code's session file (imported, or from before Rundock kept its own record) showed only the newest turn once you sent a message. Nothing was lost on disk. It's all shown now, in order, with Rundock's own internal prompts kept out of view.
- **A conversation whose Claude Code session has gone no longer gets stuck:** when Claude Code had removed a conversation's stored session, every message, even starting fresh with the same agent, failed with "No conversation found with session ID". Rundock now forgets the old session, starts the agent fresh with the conversation so far, carries over a message you sent in the meantime, and never shows the raw error.
- **Agents ask before changing the files that decide what runs:** an agent could change `.mcp.json`, the per-user connector file or the hook scripts in `.claude/hooks/` without a card, and those files start programs outside the sandbox. A change that names any of them, or the project's Claude settings, now asks every time, with Allow and Deny only, in Notes and Code mode, through a file tool, a shell command or code written into a command. A change that names the launcher Rundock's permission checks start through is refused outright. A script, or a command that doesn't name the file plainly, such as a path built from a variable or a write inside `sed` or `awk`, isn't read this way: in Notes mode it asks like any other command, and in Code mode it can run without a card. If a change gets past the card during a turn, for example from a script or a Codex agent, Rundock puts it back. A connector an agent asks Rundock to add or remove raises a card showing exactly what it would run. Workspaces are updated the next time you open them.
- **Keychain commands always ask:** on macOS, a `security` command from a Claude Code agent that reads or changes a Keychain item now asks every time, in Notes and Code mode, with Allow and Deny only, and that answer can't be remembered. One that only lists keychains, shows settings or identities, checks a certificate or prints help is judged like any other command. A script, code handed to an interpreter, text piped into a shell, or `security` reached another way, such as `xcrun security`, isn't read this way: in Notes mode it asks like any other command, and in Code mode it can run without a card.
- **A permission check that stops partway now refuses the request:** if Rundock's check crashed, or the app's reply broke off after it had started, the request went on without the check. It's now refused, and the agent is told why. If the app can't be reached, goes away before it replies, or sends a reply Rundock can't read, an ordinary request still goes ahead, and a request that always asks is refused.
- **Code mode no longer removes Rundock's own folder without asking:** `git clean` with `-x` ran without a card when nothing untracked would be lost, and could remove `.rundock` with your permission settings in it. It now asks while that folder is in reach.
- **Putting a file back never follows a swapped-in link out of the workspace:** if a folder in the workspace had been swapped for a link, putting back a protected file could write to, or remove, the file the link led to, such as your own Claude settings. Rundock now removes the swapped-in link first.
- **How Rundock was started can't change how it grades commands:** settings inherited from the way Rundock was launched could put a Notes workspace under Code mode grading. They're now cleared, and `launchctl` changes to launch settings always ask.
- **More of Claude Code's protected paths stay protected on every version:** on macOS, while Keep agents inside this workspace is on, Rundock's sandbox now denies writes to Claude Code's own settings, hooks, plugins, skills, agents, commands and backups itself, rather than relying on the version you have.

## 0.15.6: Nothing Lost (2026-10-11)

Rundock now asks before anything git can't bring back is thrown away, never writes over a workspace you already have, tells an agent when you approved its card, and stops shell commands from changing the files that hold your credentials and Claude's own settings.

### Fixed

- **Restoring a file asks before throwing away your changes:** in Code mode, an agent restoring one named file from git (with `restore`, or `checkout` and a file name) ran without a card even when the file had changes git had never saved, so it could discard edits you had made by hand. It now asks, naming the file, as restoring a whole folder already did. Restoring a file with nothing unsaved still runs. Reported by @Praveendante.
- **Every other discard asks too:** in Code mode, switching branches by force or with the option that throws away changes, restoring the files listed in a separate file, and restoring the files a quoted pattern matches ran without a card even when they threw away changes git had never saved. They now ask, naming the files, and still run with nothing unsaved. A path using git's special path prefixes, or a file list Rundock can't read, always asks.
- **Deleting a file asks when git can't bring it back:** in Code mode, deleting one named file (`rm`, `unlink`, `Remove-Item`, `del`) never asked, even for a file git had never saved or a file outside any repository. It now asks, naming the file, when the file has unsaved changes, git has never saved it, it is an ignored `.env` file, or it isn't in a repository. The card says which it is: changes git has never saved, or a file git has never saved. The same applies to removing a file from git by force and to securely erasing a file's contents, and deleting a symlink is judged by the link, not by the file it points to. A file git holds unchanged still deletes without a card, as do files in temp folders, package caches and Rundock's scratch folder.
- **Creating a workspace never writes over one you already have:** creating a workspace with a name already used in `~/Documents/Rundock` replaced that workspace's CLAUDE.md and started its setup again. Now nothing on disk changes: Rundock says a workspace with that name exists and offers **Open it**. When characters have to be removed from a name, Rundock now says which ones and where the folder will go, and makes it when you press Create again.
- **An agent knows when you approved its card:** after you approved a permission card, the agent couldn't tell a card had been raised, so it could tell you the safety check never fired. It is now told, in the same step, that you approved it in Rundock. This applies to Claude Code and Codex agents. Nothing is said when something is allowed by a rule you set earlier.
- **Shell commands can't change your credentials or Claude's settings file:** on macOS, the sandbox now refuses shell commands that write Claude's or Codex's credential file, or Claude's own settings file (`~/.claude.json`), where an MCP server added by a command would have started outside the sandbox in your next session. Agents now ask every time before reading or changing that settings file, and that answer can't be remembered. Claude Code still saves its own settings and refreshes its credentials as before. Workspaces made with earlier versions are updated the next time you open them.

## 0.15.5: Fewer Dead Ends (2026-10-08)

When Rundock stops you, or stops an agent, it now says why and what to do next: the setting that would stop repeated cards, a clear instruction to the agent to ask you after a refusal, and errors from your computer in plain words.

### Added

- **Rundock names the setting that would stop repeated cards:** on the third permission card in a conversation within ten minutes that a setting could have saved you, a one-line hint under the card says which one: add the folder as a Working folder, switch to Code mode (from Notes mode, for everyday commands), or turn off Keep agents inside this workspace, with what that costs in the same sentence. Its link opens Settings, Permissions with that control ringed and, for a folder, the path filled in; nothing changes until you press Add, choose Code or confirm turning the switch off yourself. You can dismiss it, and it comes back only at the sixth and twelfth card. Cards for commands that can't be undone never count and never get the hint.

### Fixed

- **Errors from your computer are said in plain words:** when Windows or macOS refused something Rundock was doing, such as removing a file another program had open, you saw the raw error, for example `EPERM, Permission denied:` followed by a long path. Rundock now says what it was doing, why it failed and what to try next, for example "Rundock couldn't remove a file because another program is using it. Close the program that has it open, then try again." The original error, with its code and path, is under **Details** beneath the sentence. This covers installing, updating and removing packages and extensions, the Packages and Extensions pages, saving a file in the editor or from an extension view, opening or creating a workspace, saving working folders, starting a routine with Run, and a run that failed. Creating a file or folder shows the sentence on its own. A save the system refused used to leave the editor saying Unsaved with no reason; it now says why.
- **An agent stops and asks after a refusal:** when you denied a permission card, left one unanswered, or the sandbox blocked a command, the agent often tried another way round it, raising another card or hitting another block each time, and each attempt used your credits. An unanswered card even told it to try again. Now the agent is told in that same step that the refusal was deliberate, and to stop and ask you what to do. This applies to Claude Code agents, and to Codex agents refused at a card; an older Codex that can't be told mid-turn hears it at the start of its next turn.
- **Pasting the link into a tab that's already open now lets you in:** running from source, a browser tab already showing "Open Rundock from the link in your terminal" ignored a new link pasted into it, because only the part after `#` changed and the page didn't reload. It now reads the new link straight away.

## 0.15.4: Safer, With Less Friction (2026-10-07)

Only Rundock's own window can now drive Rundock: answer your permission cards, change your settings, or read and write your files through it. The desktop app looks and works exactly as before. Running from source, you open Rundock once per browser from the link it prints in the terminal.

### Changed

- **Running from source, open Rundock from the link in the terminal:** starting Rundock from source now prints `Rundock is running: http://localhost:3000/#c=…`. Each browser needs the link once: after that, new tabs, server restarts and browser restarts all open Rundock as before. Each link works once and for fifteen minutes; press Enter in the terminal for a new one for another browser. A tab left open from before this version shows "Disconnected" until you reload it. The Windows launcher installed from source opens the link for you, waits for a slow first start, and, opened again while Rundock has nothing running, restarts it to hand that browser a fresh link. A browser that has never had the link shows one line, "Open Rundock from the link in your terminal", and a tab left open across a restart that needs the link again says "Rundock restarted. Open it from the link in your terminal", then carries on by itself once the link is opened. Rundock never opens a tab by itself.

### Fixed

- **A routine runs only where you approved it:** a routine's approval used to be written into its agent file, so it travelled with the file: a copied folder, a cloned repository or a template could arrive with its routines approved, and anything overdue ran as soon as the workspace opened. Rundock now keeps its own record of where you approved each routine, and only that counts. A workspace you have already opened on this computer carries on exactly as before. A workspace this computer has never opened arrives with its routines held, and one line at the top names the ones that were switched on, with a button to allow them all and **Review** to go through them one by one; an allowed routine runs at its next scheduled time, never on the click. A moved workspace keeps its approvals; a copy does not.
- **Other programs on your computer can no longer act as you in Rundock:** Rundock's local server used to accept any program running on your computer, including an agent, as if it were you. It now refuses anything that does not come from Rundock's own window: answering a permission card, adding an always-allow or a working folder, switching to Code mode or turning the sandbox off, reading or writing workspace files, starting a chat, approving a routine and confirming a package install. An agent's own permission requests still reach you as cards, and only in its own conversation.
- **Rundock never writes through a link that leads out of your workspace:** a save to a file that is a link (symlink) to somewhere outside the workspace, or that sits inside a linked folder outside it, is now refused with a message, and nothing is written there. Opening such a file to read it works as before.

## 0.15.3: Team Chart On Its Side (2026-10-05)

The team chart can now be laid out from left to right as well as from the top down, and Rundock remembers which you chose.

### Added

- **Turn the team chart on its side:** a "Switch layout" button under the zoom controls puts the orchestrator on the left and each level of reports in a column to its right, which suits a deep team or a tall window, and the same button switches back. Its icon shows the layout you will switch to. Switching fits the whole team to the window again and clears any zoom. The choice is kept between sessions, the Rundock Agents row stays below the chart, and the button is only shown when there is a team. Contributed by @dougseven.

### Changed

- **More room beside the orchestrator:** on a team of more than ten specialists, an agent whose manager isn't on the team sits on the same row as the orchestrator, and the orchestrator's larger card came close enough to touch it. That row is now spaced a little wider so the two cards sit apart.

### Fixed

- **Websites can no longer reach Rundock's local server:** Rundock's server only accepted connections from your own computer, but a web page open in your browser could still send it requests. It now answers only Rundock's own window and the tools it runs itself, and refuses requests from any other site. Nothing changes in how you open or use Rundock.

## 0.15.2: Packages On Windows (2026-10-02)

### Fixed

- **Packages install on Windows:** adding a package from a GitHub link failed every time on Windows with a raw permission error (`EPERM`). Git marks some of the files it downloads as read-only, and Windows wouldn't let Rundock delete them when it tidied up after the download; the clean-up after that failed the same way and hid the real reason the install stopped. Rundock now makes the downloaded files writable before removing them and tries again if one is briefly in use. If a clean-up still fails, Rundock notes it and carries on, so an install that worked is never failed by it, and when a download really fails you see why.

## 0.15.1: Fewer Cards In Code Mode (2026-09-29)

Code mode now asks for permission far less during development work. Everyday commands such as git, installs, test runs, builds and reads now run without a card in your workspace and working folders, and what still asks is what can't be undone, plus a short list of things other people see first. In a replay of a real development session from 0.15.0, cards went from 38 to 9 with Claude Code, and from an estimated 37 to 7 with Codex.

### Changed

- **Inside your workspace and working folders, Code mode asks only about what can't be undone:** in 0.15.0, pushing a branch, rebasing, installing packages or deleting build output raised a card, most of them with no Always allow. Commands you could get back with tools you already have, such as git, a rebuild or a reinstall, now run without asking. Commands that lose something for good, such as a force push, deleting files git has never saved, `sudo` or publishing a package, ask every time, with a card saying why and an Allow once button. A few that other people see first, such as pushing to the default branch or deleting a remote branch, ask once and can be remembered, and each one you remember is listed in words under Settings, Permissions, where you can revoke it. If Rundock can't save one, it says so. Rundock checks the commands agents type; it does not read inside your project's own scripts.

- **Working folders work the way you'd expect:** a relative path was read from the workspace rather than from where the command ran, so `ls ..` or `cat ../other/README.md` inside a repository in a working folder asked. Relative paths are now read from where the command runs, and working folders are passed to Claude Code as additional directories, so a `cd` into one carries over to the next command. In Code mode the system temp folder, package caches (npm, pip, Yarn, pnpm, Cargo) and reads of your git settings no longer ask either. `~/.ssh` and the other hidden folders in your home folder still ask every time, and the card says why.

- **Codex follows the same rules:** in 0.15.0 every Codex file change that reached Rundock asked, with no Always allow, including every change in a working folder; changes in a working folder now don't ask, in either mode. A Codex agent's commands are judged by the same rules as Claude Code's in Code mode. If a Codex agent changes the workspace's own permission files, Rundock puts them back straight away and asks whether to keep the change, and if Codex asks to widen its sandbox for the rest of a turn, Rundock refuses and says so in the conversation. Codex still runs deletes inside the workspace itself, and reads anywhere, without asking; both are known gaps.

- **Your global instruction files ask every time:** a change to `~/.claude/CLAUDE.md`, `rules/` or `output-styles/`, or to Codex's `~/.codex/AGENTS.md` or `rules/`, was treated like any other file outside your workspace, so an allowed folder could cover it. These files are loaded by every later session, including routines that run unattended, so a change to one now asks every time, in both modes, and can't be remembered. Reading them doesn't ask.

- **Permission cards are easier to read:** Deny, Always allow and Allow once were faint in one theme or the other, and now read clearly in both. On a card that always asks, Allow once is an outline rather than the usual solid Allow, and every card button shows a focus ring when you reach it with the keyboard.

- **Settings say what Code mode and the sandbox switch do:** the Code mode description now reads "Agents can edit code and run everyday development commands without asking. Commands that can't be undone still ask every time." The "Keep agents inside this workspace" switch says what turning it on or off changes. Turning it off removes the wall macOS enforces, but Rundock still asks before each change outside your workspace. If you use Code mode for projects outside your workspace, name the folder, for example `~/Projects`, under Settings, Permissions, "Folders agents can also change", or click "Always allow this folder" on a card once.

### Fixed

- **The setup window fits its contents:** the window that walks you through installing and signing in to Claude Code and Codex was too small for its own text, so the heading could sit out of view and the steps needed scrolling. It is now larger, fits itself to your screen, and shows every step without scrolling. Once Claude Code is installed, its install command is no longer shown.

- **A card never offers your home folder, or a folder that doesn't exist:** a read of a file directly in your home folder offered to allow the whole home folder, and a relative path could offer a folder beside the workspace that isn't there. Allowing your home folder also covered `~/.ssh` and the other hidden folders in it; it no longer does. Name a hidden folder yourself if you want agents working in it.

- **Agents can no longer change permission files to grant themselves permissions:** when a working folder held other Rundock workspaces, an agent in one could change another's saved permission answers, or its agents and skills, without asking. Those now ask, and so does this workspace's own `.claude/settings.json`. Rundock also puts back any change to this workspace's own permission files that it didn't make, however it was written, and asks whether to keep it. A change you make to its Claude Code settings outside Rundock is left alone. The agent is told when its change is put back, so it doesn't report it as done, and commands that only read these files no longer ask.

- **Fewer phantom places on the outside-the-workspace card:** a `/` used as a separator (`tr`, `cut -d`, `awk -F`), a word printed by `echo` or `printf`, an escape sequence, or a top-level path that doesn't exist, named by a command that only reads, was listed as a place the command reached. These produced a card listing `/` with no Always allow. The card now offers the folder the command really reaches.

## 0.15.0: Build On Rundock (2026-09-26)

You can now add agents, skills and extensions to your workspace from a GitHub link, and build and publish your own. A package brings new teammates and the skills they use, and an extension opens a kind of file in its own view, so a note or a CSV file can become a dashboard or a table that looks and works like the rest of Rundock. Updates keep your edits, and keeping agents inside your workspace is now a switch of its own.

### Added

- **Install a package from a link:** paste a GitHub link into Settings, Packages. Before anything is written, Rundock shows what the package contains: its agents and skills, each routine and its schedule, and any hooks or MCP servers that act on their own. Where a package item shares a name with one of yours, you choose which to keep, item by item, and a package's own orchestrator can join your team as a specialist under yours. It appears in Team and Skills straight away. Investment Partner is an example to try: a portfolio dashboard, a risk control panel, a decision board and three agents that stress-test positions against your limits. Originating design proposal for packages and extensions (#199), and Investment Partner's first design and build, from @dougseven.

- **Open files in an extension's view:** an extension claims a kind of file, such as every `.csv` file or the notes carrying a frontmatter key it names, and opens it in its own view. Extensions can also draw a code block inside a note as a diagram, turn a line of embedded files into a dashboard, and draft a message to one of your agents for you to send. Each runs in a sandboxed frame and opens a file, a link or a draft only after you click in its view, or after you confirm Rundock's "Open …?" prompt. Settings, Extensions lists each one with an On/Off switch. Pause all extensions stops every one at once, and when you resume, each goes back to its own setting.

- **Extension views look and work like Rundock:** extension views use the buttons, tables, cards, menus and other controls Rundock itself uses, matched to both themes. Tables can be edited in place, with the extension accepting or refusing each change, and their columns size themselves, with the main column taking any spare room, can be resized, and keep the widths you set for each note. An extension can remember other choices the same way, such as a chosen tab, kept in Rundock's own folder, never in your note.

- **Update or uninstall a package, and keep your edits:** the Packages page shows each installed package as a card with its version and what it brought. It checks for updates when you open it or press Check for updates, and offers one when the author tags a newer release. The review says what will change before anything does. Your own edits stay, with the author's version saved alongside, and a copyable prompt asks an agent to merge the two for you. Uninstall lists what goes and what stays, and anything you edited stays. Starter files, the files a package brings for its agents to work on, are never replaced by an update or removed by an uninstall; when the author changes one, the new template arrives beside yours, such as `Portfolio (v1.3.0).md`.

- **Build and publish your own package:** a package is a GitHub repository with a `rundock.json`. Its `displayName` is shown on the install screen, its card and the Extensions page, and people are offered an update when you tag a newer version. The manifest says which files its extension opens (`declares`, `draws`), which files a note hands it (`sources`), which agents it can draft to (`asks`), whether it saves (`writes`), and which starter files it brings (`starter/`). A view declares `"rundockUi": "1.0"` to use Rundock's components, each shown at `/rundock-ui/gallery` on a running Rundock. `Rundock.viewState` keeps a view's per-note preferences, and a table with a `stateKey` remembers its column widths through it. A view that lists `handles: ['theme']` in its ready message is restyled in place when the theme changes, keeping unsaved edits.

- **Routine approvals and failures:** a permission card raised by a routine appears in an approvals dock over whatever screen you have open, named for the routine and its agent. A routine that could not do its job can end with `RUN STATUS: failed: <reason>`, and the run is recorded as failed with that reason.

### Changed

- **Mode and keeping agents inside the workspace are separate settings:** the mode control was Knowledge or Code, and is now Notes or Code; a Knowledge workspace carries on as Notes. Mode sets which file types agents can touch and whether everyday commands need your approval. Keeping agents inside the workspace used to follow the mode, so choosing Code turned it off. It is now its own switch in Settings, Permissions. On macOS it uses the system sandbox, starts on for new workspaces, and shows what is actually in force. Existing workspaces keep their setting. Working folders sit under the switch as "Folders agents can also change", and custom sandbox rules can be brought across after Rundock shows what will carry over.

- **Web links open in your browser:** some links opened inside the Rundock window. A web link anywhere in the app now opens in your browser, or a new tab in browser mode. A relative link to a workspace file opens that file in Rundock.

- **Buttons are easier to read:** filled buttons use a darker orange that white text reads clearly on, in both themes. A button that starts something destructive, such as Uninstall, is a red outline, and the button that finally does it is solid red.

### Fixed

- **Finished work goes back to the lead that asked for it:** in a team with a lead between the orchestrator and a specialist, a specialist's handback went to the orchestrator and cut the lead's work off midway. Finished work, and work with more to do, now returns to the lead. Co-authored with @dougseven.

- **Changing theme keeps unsaved work in an extension view:** a theme change, including your system switching at dusk, rebuilt every extension view and lost unsaved edits. Extension views that support it are now restyled in place and keep them.

- **Smaller fixes:** unsent text stays with the conversation you typed it in. A permission card whose request has ended says so. The map draws a workspace with no links. Copying from a code block copies only the code. Open folder says when it fails. A link on a board card opens the link, and a link in the HTML preview opens once.

## 0.14.0: Map & Pins (2026-09-19)

Two new places in the rail: one for the handful of files you keep coming back to, and one that shows you the shape of the whole workspace.

### Added

- **Pin the files you live in:** a Pins entry sits in the rail directly below Files. Pin the file you have open using the pin at the top right, or right-click any file in the sidebar and choose Pin. The Pins list shows your pinned files flat, in the order you pinned them, each with its folder underneath and an unpin control that appears when you hover the row. Pins are kept with the workspace, in `.rundock/pins.json`, so they travel with it: open the same workspace on another machine and your pins are there, and move or rename the folder and they follow. That directory is ignored by git, so a shared repository does not carry one person's list to everyone else. They survive restarting Rundock. A pinned file that has since been deleted or renamed stays in the list, struck through with the reason and an explicit Remove, because silently losing a pin would read as Rundock forgetting it. Opening a file from Pins keeps Pins lit; arriving at Pins with pins present opens the first one. With nothing pinned, the sidebar says so in a line and the pane says what pinning is for and names both ways to do it.

- **Map: see your workspace as a graph:** a Map entry sits last in the rail, a lens over what the other entries contain. It draws every file as a node and every resolved link between files as an edge, on one canvas filling the pane, with the sidebar out of the way. Files that link to each other cluster together, and the clusters are spread by how many files they hold, so a dense group takes the room it needs rather than crowding the centre. Files nothing links to sit in a band around the outside rather than being hidden or scattered through the middle. Recency is shown as light: five steps from warm, for a file changed recently, to dim, for one untouched in a long while. A node's size grows with how many links it has, and more of the workspace comes into view as you zoom in. Type a keyword to narrow the readout to matching files, hover a node for its name, and click one to open it: it lands in the editor on the same file a link inside a document would open. Pan by dragging or two-finger scroll; zoom with a pinch or Ctrl and the wheel, anchored on the cursor. The map follows the theme, and a small workspace fills the frame rather than sitting as a speck in the middle of it. In the first moments after opening a workspace the link index is still filling, and the map says so rather than drawing a half-truth, then rebuilds itself once the index is ready.

### Fixed

- **The connections list no longer says "None" while links are still being indexed:** in the moments after opening a workspace the index is still filling, and an empty answer then is not a fact about the file. The list now says the links are still being indexed and redraws itself the moment the index is ready.

- **A rail label is no longer drawn behind the view it sits over:** hovering a rail entry names it, and on a view whose own content sat at the same depth the name was painted underneath that content instead of over it. The rail and its labels now sit above the view in every case, while menus, the command palette and the find bar still sit above the rail.

## 0.13.3: Everyone In The Room (2026-09-15)

### Fixed

- **A conversation with several agents now reads like a conversation.** Agents handed work to each other in silence: the thread jumped to a new name with nothing saying who was taking over or why, and the brief they had written for each other was never shown to you at all. Now whoever is handing over says what they are passing on and to whom, in their own words, at the moment it happens, and the work reaches whoever they named instead of stopping where it was while the handover reads as done. Whoever picks it up is told what they walked into, whether they are joining for the first time or coming back, so they stop repeating work that is already done. An agent arriving is announced once; an agent already in the conversation simply speaks, because the name on the message says who it is. Alongside that: a specialist can finish its part without ending the whole request, each agent's work appears in its own bubble rather than inside the previous agent's, and a handover that was in flight when you quit the app still works when you come back. A handover also costs the same whichever way it started, instead of occasionally handing the next agent the whole conversation.

- **You answer a permission question once.** Answering "Always allow" held only until you refreshed the page, and then the same card came back; it is now kept with your workspace, and Settings lists the tools you have allowed, with a way to take any of those back. Naming your working folders and switching to Code mode was meant to end the cards for those folders and for some people did not, because Rundock controls only one of several places the operating system sandbox is configured; it now states your folders whichever mode you are in. A file an agent saved and read back could raise a card every single time, with no way to answer once. And an approval for a command now tells you when that command reaches outside your workspace, rather than only asking whether it may run. A command that only reads no longer asks at all: naming a working folder ended the folder question, but an ordinary search, listing or file read still raised a card, and so did any of them preceded by a change of directory, because a second check graded a command on its name against a much shorter list than the one the boundary already used. The file holding your permissions is also no longer something an agent can quietly edit: changing it asks you first, every time, with no option to stop being asked. And a command that only looks like it reads now asks as well: a search or a listing can be told to delete or to run things as it goes, and those spellings were being waved through as ordinary reads.

- **Cards stop asking about work that never left your workspace.** A command that stepped into a subfolder and then referred to something beside it was read as reaching outside, so an agent looking at your own agents and skills asked permission to do it, naming a file that in some cases did not exist. Summarising your team or your skills was treated as changing them, because a loop was graded as a write whatever it did inside. Reading your own permission settings asked as well. And asking what folders are in a directory raised a card naming something like `/$`, because the pattern the command searched for was read as a place it was reaching: the ordinary way to list folders produced a card about a path that does not exist. All of these now go through without a card, and a folder you approve stops asking on the very next command instead of the next conversation.

- **"Always allow this folder" does what it says.** It used to remember your answer for file access only, so the next command touching the same folder asked again, and the folder appeared nowhere in Settings afterwards. It now names the folder as a working folder, which covers commands too, and the folder shows up in the list where you would look for it. The offer also appears on the cards where you actually meet the problem: most approvals come from commands, and those never offered it at all. Because it now carries that much more weight, it is no longer offered for hidden folders in your home directory such as `~/.ssh` or `~/.aws`: a question about one file in there used to come with a button that would have allowed the whole folder, keys included, forever. Those still ask, and connecting to a server, copying files or pushing to git never asked in the first place, so nothing you do is slower. If you want agents working in a folder like that, you can still name it yourself under Settings.

- **Commands that cannot be undone still ask, even in Code mode.** Code mode approves ordinary work without interrupting you, which is the point of it, but deleting, forcing and elevating were going through on the same ticket: `rm -rf` inside your own workspace ran with nothing shown and nothing recorded. Those now reach you, while running tests, checking status and reading files stay silent. If Rundock cannot ask you because it is not running, they are refused rather than run. Agents were also being told, and repeating to you, that such commands were not supported and would never reach you for approval. That was never something an agent could know, since from inside a turn an approval you gave and a question never asked look the same, and it is no longer in what they are told.

- **Code mode turns the operating-system write block off, as it has always said it does.** It previously stayed silent about the setting instead of switching it off, and silence loses to any other place the sandbox is configured, so tools that start their own processes, such as a headless browser, kept failing in the mode documented as the one where they work. Where your sandbox is set up outside Rundock, Settings now tells you so rather than promising a change it cannot make.

- **Agents can read their own configuration without asking.** Reading the settings for the Codex runtime raised a card while the same file for Claude did not, so the answer to "what are my current permissions" depended on which runtime happened to be asking. Credentials still ask, in both, and cannot be covered by approving the folder around them.

- **Confirmations appear in the conversation that earned them**, and approvals appear beside the work they interrupted. Creating or deleting an agent or a skill used to announce itself in whichever conversation happened to be on screen, and an approval could appear below a response that had not been written yet.

- **An agent's message reads the way the agent wrote it.** Paragraphs either side of a tool call ran together, so the last word of one joined the first word of the next, and reopening a conversation could show a fragment of Rundock's own record of the tools an agent ran sitting in front of its words. Both are gone, and the second is fixed for conversations you already have.

- **Text that isn't formatting stays text.** A run of equals signs in an agent's message was partly swallowed and partly left behind, so a line came out looking broken. It now reads exactly as written.

### Added

- **Run a routine now:** a routine can be run on demand rather than only on its schedule, and asks for your approval only when the plan has changed since you last agreed to it.

## 0.13.2: Callouts That Read (2026-09-09)

### Fixed

- **Callouts show their formatting instead of their punctuation:** text inside a callout was displayed exactly as typed, so a bold phrase kept its asterisks, an italic one kept its own, and a list showed its hyphens, while the same writing rendered properly everywhere else in the document. Callout titles had it too, and a callout inside a callout inherited it. It is one cause rather than three faults, and it is fixed in one place, so bold, italics, inline code, links and lists now render inside a callout exactly as they do outside one, in the title as well as the body, however deeply the callouts are nested. Links inside a callout work like links anywhere else: a wikilink opens the page it names, resolved against the file you clicked it in exactly as it would be outside a callout, and an ordinary web link or an email address opens where you would expect. Anything a callout cannot render, such as a script tag, is still shown as plain text rather than acted on. A callout you have not edited still saves back byte for byte identical, which is checked on every build rather than assumed: the point of this change is that your writing appears the way you wrote it, not that it gets rewritten on your behalf.

## 0.13.1: Working Folders (2026-09-08)

### Added

- **Tell Rundock which folders your agents work in, and stop approving them one at a time:** if your workspace holds your team and your actual work lives elsewhere, every project you own counted as outside it, and no approval ever caught up: a build is almost all terminal commands, and those are approved for that one request only, never remembered. Settings under Workspace now takes a list of the folders your agents work in besides the workspace itself. Name a parent such as `~/Projects` and everything beneath it is covered, including projects you start next month, so this is something you set once rather than revisit. Naming a folder stops the approval cards that check paths, for everything beneath it, and changes nothing else. Two limits, both stated where you name the folder: in Knowledge mode on macOS a terminal write outside your workspace is still refused by the operating system and the retry still raises a card, so Code mode is where those end; and agents running on Codex are not affected by this setting at all. Claude Code's own folder is never included either, so your Claude account credentials still ask on every single access, whatever you name. Removing a folder applies to conversations you start afterwards, with no restart; one already running keeps the folders it started with. A folder that has gone is shown as missing rather than quietly dropped, and starts covering again if it comes back. Approval cards for a path outside your workspace now point at this setting, so the way to stop being asked is named where you are being asked.

## 0.13.0: Permissions & Connections (2026-09-06)

Rundock stops asking permission for its own plumbing, and starts showing you what things are connected to.

### Added

- **A routine you write is scheduled the moment you write it, and speaks up only if something else changes what it does:** creating a routine is consenting to it, so nothing is asked of you at creation and it runs at the time you set. What Rundock still watches for is a change to what a routine actually does, since agents can edit routines too: if something alters which skill it runs, the instruction it runs, or where it runs, that routine stops and says so before it next fires unattended. Changing when it runs, or editing the body of a skill it calls, asks nothing. The record is kept beside the routine in the agent file, so it travels with the workspace and survives a restart, and routines you already had keep running exactly as they were.
- **See what your workspace is wired to, across both runtimes:** a Connectors tab lists every server your agents can reach, gathered from all four places they are configured: this workspace's own file, the same for the other runtime, and the two equivalents held for your whole machine. Each connector appears once, saying which runtimes reach it and whether it travels with the folder or belongs to you on this machine. Where the two runtimes define the same connector differently, the row says so and shows both, which nothing previously could tell you. Credential keys are named without ever showing their values. Configuration that is broken is shown as an error rather than as an empty list, so a typo cannot look like "nothing configured", and adding a connector will not silently replace one that already has that name. Connectors added at claude.ai are not listed, because their state cannot be read honestly from your machine; the tab says so and links to where they are managed.
- **See what links to a file:** the file view now carries a connections list, showing both what links to this file and what this file links to. Clicking an entry opens the same file that clicking the link inside a document opens.
- **What Rundock asks permission for now follows the workspace mode:** Knowledge mode, the default, keeps the strongest protection the machine can give. On macOS that includes the operating system itself refusing writes outside your workspace, on top of the approval cards. Code mode withdraws that block, because tools that launch their own processes, a headless browser being the common one, cannot run under it whatever the folder permissions say. The mode description now states this where you choose, so a tool that will not run is a named trade rather than a mystery. The behaviour is the same on macOS, Windows and Linux, in the desktop apps and in the browser; macOS simply adds the operating system's own enforcement in Knowledge mode.
- **Stop a routine that's already running:** previously the only way to stop a misbehaving routine was quitting Rundock entirely. A run in progress now shows "Still going" on its row, with a way to open it for the first time while it's still running, and its own screen carries a Stop control that reaches the run directly, including in the brief window before its process has actually started. Its record shows it was stopped, with a real duration, since the ending was witnessed.

### Fixed

- **Rundock stops asking permission for its own plumbing:** since 0.12.0 a workspace could produce a wall of approval cards for paths you never chose and never see, and on some machines refuse to write at all. There were two causes and both are fixed. Rundock's own working files, its session records, caches and task output, were treated as though they were somewhere you had asked it to stay out of, so each one raised a card or an error even though you had never made a decision about them. And a workspace reached through a shortcut, or spelled with different capitalisation, was not recognised as the same folder, so Rundock asked permission to touch its own contents. That hit synced and linked folders hardest, where the shortcut is how the folder is normally reached.
- **Rundock's own folder is graded by what a request would do there, not by treating the whole thing as off-limits:** an agent reading its own transcripts, cache, a global agent file, or a global skill file no longer raises a card, in either mode, because that is no different from what the same agent already reads in a terminal. Writing to a global agent or skill is refused outright rather than asked about: Rundock only ever reads the agents and skills inside your open workspace, so an edit to the global copies would land somewhere the app never looks, report success, and change nothing, which is the bug this closes. Writing to something else that would run again later, a plugin, a command, a hook, or the global settings file, is refused outright as well when an agent edits the file directly, because Claude Code protects its own configuration folder and rejects such a write whatever anyone approves: asking you first and being overruled afterwards taught you that the question meant nothing. The refusal says so, and points at your workspace's own copy, which is what Rundock actually reads. A shell command reaching the same place still asks, and the request says plainly that a write there carries into every later session and every other workspace, including an unattended routine run. Your Claude account credentials are the one exception with no exception of their own: any request that touches them, reading or writing, always asks, in every mode, and nothing you have approved before can answer for it.
- **What the command check can and cannot see, said plainly rather than implied:** working out what a shell command will touch by reading it has no complete answer, so that check is a best effort over the spellings people actually write, and on macOS the operating-system write block is what genuinely holds the line. Some things deliberately raise no card, because a command running a program or discarding its output is not reaching into your files: the system executable directories (`/bin`, `/sbin`, `/usr/bin`, `/usr/sbin`, `/usr/local/bin`, `/opt/homebrew/bin`) and device paths such as `/dev/null`. Some things it will simply miss, such as a path written as `~someone/file`, or one tucked inside a flag as `-C/tmp`. On macOS the write block catches those anyway. On Windows and Linux the card is the whole boundary, which is why this is described as a best effort and not a guarantee.
- **A link written as a bare name now opens the one next to it:** a workspace with a README in most folders, linked as `[[README]]`, sent every one of those links to the README at the very top of the workspace. A bare name now finds the file nearest the link's own folder and only looks further out when there is nothing closer, so a link written inside a project reaches that project's own page. Writing the path out still points exactly where it says.
- **The connections list no longer moves the page when it arrives:** it took seconds to appear and shifted whatever you were reading when it did. It now takes its place immediately and fills in, and the wait itself is mostly gone: opening a file used to re-work out where every link in the entire workspace pointed, not just the ones on the page in front of you.
- **A wikilink now opens the file it names:** a fully qualified link such as `[[folder/note]]` could open a different file that happened to share the same name elsewhere in the workspace. Roughly one in three fully qualified links opened the wrong file, and had done for as long as the feature existed. Exact paths are now matched across the whole workspace before any name-only match is considered, and where two files genuinely share a name the shorter path wins. A link that works no longer shows as dead.
- **A routine created in the evening for a morning time no longer runs immediately:** a routine's next run was worked out on today's date, so one written at half past eleven at night for a midnight schedule was already sixteen hours late and ran the moment it was allowed to, which looked like the approval control having triggered a test run. A time that passed before a routine existed was never owed. One that passed while it existed still is, so a machine that slept through the morning still catches up on what it missed.
- **Your agents can add and remove connectors again:** the Connectors tab hands adding a connector to your workspace guide, and the guide could not do it, because the file connectors live in is protected from every agent's own editing tools whatever you approve. Connectors now go the same way agents and skills already do: the agent says what it wants written and Rundock writes it. A connector you add never disturbs the ones already there, a file Rundock cannot read or make sense of is left exactly as it is rather than replaced, and asking to remove something that was never configured says so instead of reporting a removal that did not happen.
- **A shell command with a pattern in quotes, or one throwing its error output away, no longer draws a card:** two parts of Rundock read command text and had learned different things about it, so an ordinary listing or a search whose pattern contained a pipe was treated as risky by one of them even after the other had been taught otherwise. Both now read a command the same way. Commands that genuinely write, including one hiding a removal behind a harmless first word, are unchanged.
- **Windows gets the same quiet as macOS:** the rules deciding whether a command merely reads had been written for one platform, so on Windows an ordinary listing of your global agents and skills was treated as a write and raised the same wall of approvals this release exists to end. Listing a hidden folder, which on Windows requires a flag that elsewhere means force, was additionally warned about as though it might overwrite or delete. Both are fixed, and a command that really can destroy is warned about exactly as before.
- **Your agents stop refusing work they are allowed to do:** the rules told every agent not to touch anything in a `.claude` folder, when the rule was only ever about two folders inside it, so agents declined ordinary edits in your own workspace and explained it with machinery that was not what stopped them. They now attempt a file operation and tell you what actually happened, rather than declining on a guess.
- **A file that cannot contain links no longer says it links to nothing:** the connections list showed an empty "Links to" section under files the link index never reads links from, which is not an empty list but a question that cannot apply. That section is now absent for those files, and the list no longer sits flush against the sidebar in the file viewer.
- **Listing your global agents and skills no longer asks permission:** a command that threw its own error output away, written as `2>/dev/null`, was read as though the discarded output were a file being written, so an ordinary listing was treated as a write to somewhere that persists and raised a card naming two places at once. Discarding output writes nothing, and neither does pointing one output stream at another, so neither counts against a command any more. Every other redirection still does, including one pointing into the folder being read.
- **A destructive command can no longer ride in behind a harmless one:** two commands joined by a single `&` were judged together by whichever came first, so a listing followed by a deletion was read as a listing and asked nothing. Each command a line runs is now judged on its own, exactly as it already was for the other ways of joining two commands, and one command that is not a plain read is enough to raise the card for the whole line.
- **Code mode no longer answers the questions that were never meant to be asked:** the refusals that protect your global agents and skills were being approved automatically in Code mode, so an edit there was allowed, landed where the app never reads, and reported success. Those refusals now run before anything else can speak for them, in every mode. Code mode still approves ordinary work inside your workspace as it always has.
- **A workspace inside Claude Code's own folder works normally again:** opening a folder there, which someone writing a plugin does, meant every ordinary file you saved was refused, with no way past it. What a workspace holds is yours to edit, whatever it sits inside.
- **Adding a connector is now a conversation:** the two boxes on the Connectors tab could not describe what a connector needs to start, since most take arguments, a web address, or credentials, so the usual result was an entry that looked accepted and could never run. The tab now hands this to your workspace guide, who can work out which kind it is, write it, and tell you what is still missing.
- **A window that did not ask to switch workspace now finds out at once:** moving the server to another workspace told the window that asked and nobody else, so every other window kept showing next-run times for routines that were no longer going to fire, until something unrelated happened to redraw the list. The notice now redraws the routines list the moment it arrives, a switch that fails retracts its own announcement so no window is left describing a workspace the server is not serving, and two workspaces that share a name are told apart by as much of their paths as it takes.

## 0.12.0: Routine Editor & Reliability (2026-08-27)

You can now schedule a skill to run on a cadence through a form, and change that schedule later without deleting and recreating it. This release also closes two real risks: agent-controlled content can no longer inject executable markup into the interface, and MCP credentials can be kept out of the file your team shares.

### Added

- **Schedule a skill to run on a cadence, through a form:** pick an agent, the skill, and how often to run it, and Rundock writes the routine into the agent's file and runs it on its own server, so it behaves the same on macOS, Windows and Linux. Before this, setting one up meant hand-editing frontmatter or asking Doc in conversation. An existing routine's schedule can be changed in the same form, without deleting and recreating it.
- **See what a routine actually did:** every run leaves a record of the files it changed, when it started, how long it took, and how it ended, reachable from a "View last run" link. A run cut short by Rundock closing shows as unfinished rather than failed, since it may have completed moments before closing.
- **Keep MCP API keys out of the file your team shares:** `.mcp.json` sits in the shared workspace folder, so a key written there travelled with every git clone and stayed in history even after deletion. Values now live in `.rundock/mcp-secrets.json`, already excluded from git, and are injected only when an agent starts. A key already written in `.mcp.json` keeps working until you move it.

### Fixed

- **A comment inside a code block no longer corrupts the file:** commenting inside or around a fenced block used to close it early, turning the rest of the document into escaped prose. Rundock now refuses a comment anchored inside a fenced block with a clear reason, and writes blocks back with their original fence.
- **A routine with no prompt no longer runs its agent on the word "null":** a routine that declared a schedule but no prompt fired anyway, unattended, asking its agent to act on the four characters `null`, with no warning anywhere. Such a routine is now refused before it runs, and its row names what to add.
- **Switching workspace no longer shows a live run as cut short:** the routines panel and agent profile could report a run as interrupted for as long as it was running, in either workspace, correcting itself only once it finished. Rundock now knows which runs it started and has not yet finished.
- **Upgrading no longer starts routines you never asked it to run:** a routine written by hand before Rundock had a scheduler used to go live the moment Rundock first ran in that workspace, duplicating work your own cron job or script was already doing. Such a routine now waits until you turn it on, and says plainly what doing so will start.
- **A routine with an unreadable schedule now says so:** a cron line or other unsupported format used to be accepted and silently skipped forever. Its row now names the two schedule formats Rundock understands.
- **Routines now say which workspace they belong to:** only the open workspace's routines run; the rest sit dormant with nothing saying so. The Routines list now names the workspace its rows came from, states plainly when Rundock has moved elsewhere, and drops next-run times and the Turn-on control so it never promises work that will not happen.
- **Navigation and display fixes:** the sidebar icon now always matches the screen you're on; switching workspace no longer hides the New Conversation button; and the workspace picker no longer appears with a stale sidebar drawn underneath it.
- **Agent output can no longer run code in the app:** anything an agent wrote into a conversation or a note rendered as literal page markup, reachable without your involvement since routines make agents produce content on a schedule. Six injection paths are closed, and a tag inside a code block or at the start of a line now renders correctly too.

### Changed

- **The always-on setup guide now explains the double-run risk correctly:** it previously blamed your sync tool for a second instance firing every routine again; the actual cause is that each running Rundock reads the last-run guard only at startup. The guide now names the real mechanism and the fix: run routines on one machine and reach it from your other devices.
- **Opening a skill's own file now moves you to Files**, where the editor lives, rather than leaving the Skills icon lit over an unrelated screen.
- **Rundock ships a current, offline-pinned browser engine**, closing several security backports relevant now that agents can produce unattended content on a schedule.
- **A command reaching outside your workspace now asks first, everywhere a file edit already would:** a shell command touching your home directory or elsewhere on the machine previously ran with no approval card in Code-mode workspaces. Rundock now reads each command for paths outside your workspace and raises the boundary card naming them. This is a best effort over how a path is normally written: a destination built while the command runs, or an unusual spelling such as `~someone/file` or `-C/tmp`, raises no card. Two places it deliberately stays quiet regardless: the system executable directories (`/bin`, `/sbin`, `/usr/bin`, `/usr/sbin`, `/usr/local/bin`, `/opt/homebrew/bin`) and device paths such as `/dev/null`, since carding those would teach you to click through the one warning that matters.
- **On macOS, the operating system itself now refuses writes outside your workspace, independent of the approval card above:** this governs writes, not reads: you can still read anything on the machine, and nothing here stops that. Rundock's runtime is given the exact list of writable folders: your workspace, the npm cache, and the runtime's own default locations, which it keeps and does not remove. A write anywhere else fails at the OS level regardless of how the destination was spelled. Available only where your installed Claude Code supports it and your workspace has no conflicting sandbox settings of its own; the approval card remains the whole boundary on Windows, Linux, and macOS outside those conditions.

## 0.11.8: Editor Hardening (2026-08-20)

### Fixed

- **A long document under review keeps its properties panel out of the text:** opening a note with frontmatter and adding a review comment could draw the heading and the first paragraphs on top of the properties box, so both were unreadable and the file looked corrupted. The document on disk was never touched: the review sidebar rearranges the page into two columns, and in that arrangement the properties box was allowed to claim far less height than it actually needed. It now takes the room it uses, and the body starts below it as it always did. Short notes were never affected, which is why this looked intermittent.
- **A long link in a review reply stays inside its card:** replying to a review comment with a long web address pushed the text out through the side of the card and across whatever sat next to it. Comment bodies themselves always wrapped correctly; replies were the one place nothing told the text where it was allowed to break.
- **Accepting a review suggestion keeps its formatting:** if a suggested replacement contained bold text, code in backticks or a link to another note, accepting it wrote backslashes into your document instead: `**bold**` came back as visible asterisks and slashes. The suggestion was being put back as plain characters rather than as the formatting it was written in, so saving the file dutifully escaped it. Wikilinks were affected more quietly, arriving as text that looked right but no longer opened anything. Accepted suggestions now keep exactly the formatting they were written with, and a wikilink resolves.
- **A long agent turn keeps all of it when you reopen the conversation:** a turn where the agent wrote, used a tool, wrote again and finished with a summary showed in full while it was happening, then collapsed to its opening line once the conversation was reopened. The summary is usually the part worth keeping, so what survived was the least useful fragment. Nothing was ever lost from disk: Rundock stores such a turn as one entry while the session file splits it into several, and rebuilding the conversation took the first and stopped. It now gathers every part, in order.
- **An agent's own working files stop raising approval cards:** an agent would write a working file, read it back a step later, and the read raised an outside-the-workspace approval card for a file the agent had created seconds earlier. The card was right to appear; putting the file outside the workspace was the mistake. Working files now stay inside the workspace, and old ones are cleared away without touching a session still using them.
- **Tab no longer jumps you out of the editor:** pressing Tab anywhere the editor had nothing to indent, in a heading, an ordinary paragraph, or the first item of a list, moved you out of the document entirely and into the browser's address bar mid-sentence. Notes containing callouts made it look like a callout problem, because a callout's controls were simply the nearest thing for the cursor to land on. Tab stays in the document now, and still indents and outdents list items and moves between table cells exactly as before.

## 0.11.7: Foundations & File Tree Stability (2026-08-17)

### Fixed

- **The file tree stops flickering and losing your place while an agent works:** every time an agent created or deleted a file, the whole sidebar tree was thrown away and drawn again. Folders you had opened snapped shut, the highlight on the file you were reading was lost, and the list jumped back to the top, several times a minute during a busy conversation. The tree now updates only the part that changed, so what you had open, selected and scrolled to stays exactly where it was.
- **Skills assigned by name in an agent's instructions now work on Windows:** Rundock assigns a skill to an agent two ways, from an explicit list and by finding the skill's name written in the agent's instructions. The second one did nothing at all on Windows, silently, because of how line endings differ there. Explicit lists kept working, so the failure looked like the feature simply not matching rather than being broken.
- **Several faint labels and controls now read as intended:** the hover controls on a conversation row, the find bar's placeholder and two permission surfaces were written to use a dimmer tone that had never actually been defined. They quietly took the colour of whatever surrounded them instead, in every version since 0.5.0.
- **A callout edit that cannot be saved now stays flagged:** typing an invalid callout heading and clicking away keeps your text and marks the box, as before, but the mark used to fade after about half a second. Look away and it looked fine while the edit sat there unsaved. It now stays until you start fixing it.
- **File icons stay the right size however deep the file sits:** in a nested folder the icon in the sidebar was quietly squeezed to make room for the filename, and the deeper the file, the smaller it got. On a narrow sidebar a file four folders down had no visible icon at all. Icons now hold their size at any depth and any sidebar width, and a name too long for the row is shortened with an ellipsis instead. The full name is still there for screen readers.
- **The team's org chart no longer needs an internet connection:** the layout library behind the chart was fetched from a public CDN every time the app started, so on a machine with no connection the team view failed to draw at all. It now ships with Rundock, as the code highlighting already did.
- **The app always looks the same, on any machine and offline:** the typeface was downloaded from Google on every launch, so a slow connection or no connection quietly swapped it for whatever the operating system offered, and every launch told a third party you had opened the app. Inter now ships with Rundock. Nothing about the interface is fetched from the internet any more.
- **Opening a broken workspace now tells you what is wrong:** choosing a folder whose `.rundock` entry is a file (not the directory Rundock expects) used to leave the app hanging on a spinner with no reply, half-switched away from your previous workspace. Rundock now refuses up front with a message naming the problem file, and any other failure during a workspace switch rolls back to the workspace you were in and reports the error.
- **"Add to team" now works for minimal agents:** an agent file with only a name and description gained its team position OUTSIDE the file's settings block, where Rundock never saw it, so the join silently did nothing. The position now lands in the right place and the agent appears on the team immediately.
- **Adding an agent to your team shows their place immediately:** the roster sent back after "Add to team" was built from a snapshot taken just before the join, so the new member could appear still off-team until a later refresh. The response now reflects the join at once.
- **Opening a workspace no longer risks a spurious agent restart moments later:** when Rundock updates its own built-in agent or skill files during workspace open, that write was briefly mistaken for an external edit, which could restart a busy agent mid-conversation about two seconds in. The server's own writes are now recognised as its own.
- **Setup completes when your team exists, however it was created:** the workspace used to leave "setup pending" only when agents were created through the standard onboarding flow. A team created any other way (an agent writing the files directly, or you dropping agent files into place) now completes setup too, within a couple of seconds of the files appearing.

### Changed

- **Releases are validated before they exist:** every release candidate now passes a full gauntlet (the complete test suite with coverage, end-to-end browser tests, the release smoke including a real-model run, scripted user journeys for first-run onboarding and vault imports, type checking, packaging, and internal-reference hygiene) before its version tag can be created, and publishing is a single verified command. You see this as fewer, better-tested releases rather than a new button, and it is the first piece of a release built on stronger foundations.

## 0.11.6: Team Integrity (2026-08-11)

> **Updating from 0.11.5:** this is the first release delivered by the new updater. Rundock shows the download with real progress in the sidebar, then asks before restarting: Restart now installs immediately, Later keeps a quiet reminder.

### Added

- **Your agents can no longer touch files outside your workspace without asking:** file access has a real boundary now. Anything inside your workspace stays as frictionless as before; anything outside produces a permission card naming the exact path, with three choices: allow once, deny, or "Always allow this folder", which remembers that folder for this workspace only, never your whole machine. Standing folder grants are stored in the workspace itself, so they travel with it and keep working even with no browser open. Until now, agents could silently write anywhere your account could.
- **Your workspace now keeps a private log of how your team behaves:** delegations, handbacks, permission decisions, routine outcomes, and skill use are recorded as small structured events in `.rundock/state/` inside your workspace, alongside a per-skill usage count. The log holds structure only, never message content or tool arguments, rotates monthly, prunes itself after six months, and never leaves your machine. Nothing reads it yet; it is the evidence base future team-health features will rest on, accruing from today so they arrive with history instead of amnesia.
- **Doc can tune up your team's instructions:** ask Doc for an instruction tuneup and it audits every agent and skill against guidance for the current model generation, then proposes precise deletions, rewrites, and judgement calls for you to approve item by item in chat. Instructions that made older models behave (forced double-checking, "keep it simple" rules, retired model names) quietly degrade current ones; now they are found and fixed without you learning prompt engineering. Nothing changes without your approval, and the criteria ship with the app so the audit is repeatable.
- **Agents tell you the truth about unreachable connectors:** when a connector like a meeting-notes or file-storage service drops its authorisation, its tools silently vanish from the agent's session, and agents used to guess at why, sometimes inventing Rundock settings that do not exist. Every agent now knows the honest cause and the terminal-free fix: reconnect the connector at claude.ai under Settings, then Connectors, and a fresh conversation picks it up.

### Changed

- **New workspaces start with Cos, a Chief of Staff:** the starter orchestrator created during onboarding is now Cos (Chief of Staff) rather than Ted (Team Lead), matching the team structure Rundock's guides teach. Existing workspaces keep their orchestrator exactly as configured; nothing changes on update.
- **Agents describe Rundock in your language:** ask any agent what Rundock is and the answer now leads with what you can do (build and manage a team of AI agents in files you own, no terminal needed) instead of naming the machinery underneath. The machinery is still documented; it just is not the introduction.

### Fixed

- **Your orchestrator's profile now shows the instructions it was actually given:** an orchestrator that doubles as the workspace default agent had its authored instructions replaced by the workspace's CLAUDE.md in the profile and in team rosters, so a freshly created Chief of Staff appeared to have almost no instructions at all. The agent file's own body now wins; CLAUDE.md fills in only for agents that genuinely have none.
- **Agents the org chart shows on your team are now actually delegable:** an agent file without a `reportsTo` line was displayed under your orchestrator and listed in its own team roster, but the delegation engine refused the handoff and told the orchestrator to route through a leader that did not exist. One membership rule now governs the chart, the roster, and the delegation engine together.
- **Editing agent files outside Rundock now reaches running agents:** hand edits (your editor, git, a sync client) update the sidebar and chart within seconds, and live agents now pick up the new roster on their next message instead of holding a stale one until they happened to restart.
- **Reopening a conversation where Doc created agents no longer shows raw file internals:** the first paint of a reopened conversation rendered the agent file's frontmatter as message text; it now renders exactly like the live view did.
- **A specialist's handback now carries everything it produced, not just its sign-off:** when a specialist worked across several messages and then handed back, the agent who delegated received only the final message, so a full analysis could arrive as a one-line goodbye and you ended up copying the real work across by hand. The handback now includes every message from the delegation, and if it is ever too long to pass whole, the receiving agent is told exactly what was trimmed and where to read the rest.
- **Agents no longer claim to run work "in parallel" they cannot run:** delegation runs one specialist at a time, but team leads were never told, so they promised simultaneous work that quietly never happened. Leads now know the rule, and when one turn tries to hand work to several specialists at once, the extra handoffs are queued and named instead of silently vanishing: the lead is told exactly which ones still need sequencing.
- **Opening an existing organised vault no longer writes starter folders into it:** Rundock scaffolds its default folders for new and empty workspaces, but a well-organised vault that simply lacked a CLAUDE.md counted as empty, so onboarding could pollute a workspace you had already structured. Rundock now recognises your file structure as structure and leaves it alone; genuinely new or near-empty folders still get the full starter scaffold.
- **An edit made outside Rundock right after opening a file can no longer be missed:** the watcher that pushes external changes into an open file had a startup gap where a change landing at just the wrong moment was absorbed silently and never shown. The watch is now armed against exactly the content you were sent, before you could possibly react to it.
- **Skills declared on one line now count:** an agent file declaring `skills: [research, writing]` on a single line, or with a list indented by anything other than exactly two spaces, silently parsed as having no skills while looking perfectly correct. Both forms now parse; nothing in the wild was affected, this closes the trap before anyone falls in.
- **The scaffolded guide no longer points at things that do not exist:** the workspace guide Doc ships with referenced a skill that was never created and carried instructions that contradicted its own audit; both repaired, and a test now proves every reference in the scaffold resolves to something real.
- **The draft release is named and filled by a step that actually does it:** the 0.11.5 draft arrived untitled and empty despite the pipeline claiming otherwise, because the build tool ignored the metadata it was passed. A dedicated step now writes the title and notes from this changelog after both builds finish, so the next draft arrives ready to review with no manual step.

## 0.11.5: Updater & Polish (2026-08-08)

> **Updating from 0.11.4:** this update still arrives through the old update flow, so it may take a quit and relaunch or two to apply. If it refuses, download it directly from [rundock.ai/download](https://rundock.ai/download). From this version onward, the new flow below takes over.

### Added

- **Rundock now tells you what its updater is doing, and asks before restarting:** updating used to be a silent gamble. The download happened invisibly, and installing it depended on quitting at the right moment, sometimes several times. Now a small indicator at the bottom of the sidebar shows an update downloading, with real progress, and when it is ready Rundock asks: Restart now, or Later. Restart now installs immediately. Later keeps a quiet reminder in the sidebar for whenever suits.
- **If an update keeps failing to install, Rundock says so plainly:** after several restarts with an update downloaded but not applied, the app stops promising that the next restart will work and offers a direct download link instead. No more silent failure loops.
- **The app follows your system's light or dark appearance:** until you pick a theme yourself, Rundock matches your OS setting, including when it changes mid-session. The moment you choose a theme with the toggle, your choice wins and stays.

### Changed

- **The top bar is shorter and the window controls sit on an even inset:** the bar drops from 60px to 50px, sized so the search field reads as evenly padded on screen, and the macOS traffic lights sit the same distance from the left edge as from the top, so the corner reads as one deliberate inset. The divider between the theme and settings buttons in the nav rail is gone; the gap does the job.
- **State is now shown with dots and fills, not coloured edge bars:** four places used a coloured stripe down the side of an element to signal state. A working agent is now a pulsing green dot and an unread conversation a still one; the selected search result gets its own tinted fill instead of a thin edge on the same background as hover; tool activity carries its state in a small icon ring; and the message box marks focus with a neutral outline rather than a colour change.
- **Search results show the `.md` extension, matching the file tree:** the tree said `Roadmap.md` while search said `Roadmap`, two names for one file on the same screen. Both now show the real filename. This deliberately reverses 0.11.4's tidier-search decision: consistency between two panes you see at once beats per-pane neatness. Typing a name with or without the extension finds the file, exactly as before.

### Fixed

- **Your settings survive a restart:** theme choice and sidebar width silently reset on every launch of the desktop app, because the browser storage they lived in was tied to an address that changes each launch. They now live with the app itself and simply persist.
- **Large synced vaults no longer freeze the file tree:** rebuilding the tree used to open every note to decide its icon, and on a cloud-synced vault (iCloud, OneDrive, Dropbox) each open can force a download. Rundock now only opens files that have actually changed; a rebuild over an unchanged vault opens none at all.
- **Releases are safer to cut:** the draft release now arrives with its title and notes filled in from this changelog, and no release can publish unless the packaged app has actually booted on the build machine first. A packaging mistake that once shipped a broken build now stops the pipeline instead.

## 0.11.4: Window Chrome & Search (2026-08-05)

### Added

- **The window controls now sit inside Rundock, not in a strip above it:** the desktop app used to be framed by the standard system title bar, which took a band of vertical space and made the window look bolted together rather than designed. The buttons are now the real system ones, in their usual place for your platform (left on a Mac, right on Windows), sitting inside Rundock's own top bar. Dragging, fullscreen, maximise and snap all behave exactly as before. Linux is unchanged and keeps its standard title bar.
- **Search has moved to a bar across the top of the window:** it used to be a magnifying glass tucked into the left rail below Files, which is a hard place to notice, and the keyboard shortcut was only mentioned in a tooltip you had to hover to find. There is now a search field across the top of the window with the shortcut written into it. Cmd+K, or Ctrl+K, works exactly as before.
- **Search opens where you clicked it:** choosing the search field expands it in place into the results panel, at the same width and in the same spot, rather than opening a separate box in the middle of the screen. Escape closes it and puts the cursor back in the field.
- **Help is now one click away:** the top bar carries a help control that opens the documentation. Until now the docs were only linked from a few error messages, so there was no way to reach them from the app unless something had already gone wrong.
- **Copy a code block from a note in one click:** hovering a fenced code block while viewing or editing a file now shows a copy control in its corner, the same one chat messages have had. It copies the contents of the fence only, without the backtick markers or the language label, and confirms with a tick. Previously the only way to get a snippet out of a note was to select it by hand inside the editor.
- **Right-click now works wherever you type:** the desktop app had no right-click menu in the editor or the message box, so there was no Cut, Copy, Paste or Select All, and a word the spellchecker had underlined could only be fixed by retyping it. Right-clicking editable text now offers the standard editing actions, and right-clicking an underlined word offers the corrections your system suggests, plus "Add to Dictionary" for words it should stop flagging. Added words are remembered after a restart. Right-clicking a conversation or a file in the sidebar still shows the menu it always did, and only that one.
- **The file tree shows which folder a file belongs to:** a soft vertical line now runs down each open folder, linking everything inside it back to the folder itself, so several levels of nesting stay readable at a glance. Previously nothing connected a file to its parent, and past two or three levels you had to compare indentation by eye to work out where you were. Spacing is unchanged, so nothing shifts position.

### Fixed

- **The search filters no longer show a stray scrollbar:** the row of All / Files / Conversations / Agents / Skills filters drew a small horizontal scrollbar beneath itself on narrower windows, taking space from the results and looking like a mistake.
- **A reply that is only a number stays inside its message bubble:** an agent answering with just a number, such as `4471.`, was read as the opening of a numbered list. The number was then drawn as the list's marker rather than as the message itself, which put it outside the bubble, beside an empty one. A reply like that now reads as the number. Genuine numbered lists are untouched, and a list counting past ninety-nine now keeps its numbers inside the bubble too, which it did not always do before.
- **Adding a property value no longer loses it if you click away:** typing a new item into a list property (tags, for example) and then clicking elsewhere instead of pressing Enter silently discarded it, and left the half-finished box sitting open as though it had worked. The item is now saved either way. Present since 0.11.0.
- **Files that differ only by type are no longer identical in search:** a report kept as a PDF, a web page and two images produced four results with the same name, the same generic icon, and nothing to tell them apart. Results now show the file type, and each type draws its own icon, the same one the file tree uses. Notes keep their clean name, since almost every file is a note and its extension never told two of them apart. How search matches is unchanged: typing a full file name including its type already worked, and still does.

## 0.11.3: Long Sessions & Large Workspaces (2026-08-02)

Rundock no longer gets slower the longer it stays open, and a large workspace no longer freezes the window while it builds its search index. Agent processes are released once a conversation has been idle for a while, the file tree is cached instead of re-scanned every time an agent writes a file, and a workspace that has been moved or copied now repairs its own state instead of quietly doing double work on every launch.

### Added

- **A startup log you can send when something is slow:** every workspace open now records how long each phase took, both in the console and in a small capped file at `.rundock/startup.log`. The search index and the interface report their own timings too, and anything unusually slow is flagged in the line. The file contains only phase names and numbers, no paths, filenames or content, so it is safe to share without reading it first. Previously there was no log file at all and console output was invisible in the packaged app, which made a slow start impossible to diagnose without a terminal.

### Fixed

- **Rundock stops slowing down the longer it stays open:** an agent process was kept for every conversation you touched, for as long as the app was running, and each one held its own set of tool servers. Open a dozen conversations across a working day and a dozen agent process trees were still resident that evening. A conversation left untouched for an hour now releases its processes, along with any agent parked behind a handoff, and resumes with its history intact the next time you use it. Archiving a conversation previously reclaimed nothing, because archiving only set a status flag.
- **Nothing is released while it is still working:** an agent part way through a turn is never released, however long that turn runs, and neither is a conversation whose agent has started a task in the background, since that work outlives the turn that began it and would otherwise be cut short. If you would rather Rundock never released anything, setting `RUNDOCK_IDLE_REAP_MS=0` switches the behaviour off.
- **Cancelling or quitting no longer leaves processes behind:** stopping an agent signalled only the agent itself, so the tool servers it had started survived, were adopted by the system, and kept consuming memory until the machine was restarted. The whole process tree is now stopped together, on macOS, Windows and Linux.
- **The interface no longer freezes while an agent works with files:** the whole workspace was re-scanned from disk every time an agent wrote a file and again at the end of every turn, on the same thread that draws the window. On a workspace of a few thousand notes that was around two thirds of a second of frozen interface per file written. The scan result is now reused unless something has actually been created, deleted or renamed.
- **The file tree stops collapsing while an agent writes files:** every refresh rebuilt the tree from scratch, so folders you had opened snapped shut and a file revealed by clicking a link was lost, roughly once a second during active work. Identical data is now left alone, and folders you have opened stay open when the tree genuinely changes.
- **A large workspace stays usable while it indexes:** the first search index was built in one uninterruptible pass on the thread that draws the window, so the app appeared and then froze until it finished. Indexing now runs in the background and the app stays responsive throughout, with search falling back to a direct file scan until the index is ready. An index interrupted part way also keeps the work it had already done instead of starting again from nothing, so a workspace too large to finish in one go can now finish across several attempts.
- **A moved or copied workspace repairs itself:** moving a workspace, renaming it, or copying it to another machine left behind a search index built against the old file locations and process records belonging to the old machine. Every launch then treated every file as new and every indexed entry as deleted, roughly twice the necessary work, forever. Rundock now notices that a workspace has opened somewhere new, rebuilds the index once, and discards the stale process records. Conversations and their transcripts are untouched.
- **The conversation list stops getting slower as history grows:** opening a workspace, or simply reconnecting after a laptop wakes, re-read and re-counted every session file for every conversation you had ever had. Counts are now remembered until the underlying file actually changes, so the cost reflects what has changed rather than how much history you have kept.

## 0.11.2: Chat & Profile Polish (2026-07-23)

### Changed

- **Instructions on a profile open in full:** expanding "Instructions" on an agent or skill profile now reveals the whole set of instructions and scrolls with the page, instead of scrolling inside a fixed, shorter panel.

### Fixed

- **Wide tables stay inside the chat message:** a wide table in a reply now scrolls sideways within its own message instead of stretching the bubble and forcing the whole conversation to scroll sideways.
- **Plain text is no longer shown as code in some other language:** a long plain-text block inside a bare code fence (for example a drafted post) now renders as plain text, still in a copyable code block, rather than being colour-highlighted as Rust or another language.
- **Approval cards appear in the conversation they came from:** a permission request that arrived without a conversation attached is now shown in the conversation whose agent raised it, resolved from that agent's running session, instead of appearing in whichever conversation happened to be on screen.
- **The unread marker clears when a background approval expires:** if an approval raised in a conversation you are not viewing times out unanswered, that conversation stops showing as unread, without clearing a genuine unread message in the same conversation.

## 0.11.1: Editor & Board Polish (2026-07-22)

### Added

- **Turn text into any block from the toolbar:** the formatting toolbar gains a "Text" dropdown that converts the selection to a heading (H1 to H3), a bullet list, a numbered list, or a checklist, with the current block type shown as its label. Checklists were previously only creatable by typing `- [ ]` and so were effectively hidden; they are now one click away.

### Changed

- **Edit links inside Rundock, not in an OS dialog:** the link button now opens a small in-app popover anchored to the toolbar, pre-filled with the current link, where Enter applies (a bare domain such as `rundock.ai` becomes an `https://` link), Escape cancels, and an unlink button clears it, replacing the browser's native prompt box.
- **New Kanban boards start ready to use:** creating a board now seeds it with To Do, In Progress, and Done columns and shows an "Add a list" control, instead of opening an empty board with no way to add columns.
- **Checklist checkboxes match the board:** a checkbox in a note now uses the same accent tick as Kanban cards, and ticking an item greys its text to read as done, without the board's strike-through.
- **New files start with a sensible name:** creating a note, board, or folder pre-fills the name field with a default (for example "New note") rather than leaving it blank.

### Fixed

- **Switching workspaces closes the file you had open:** any open file (note, board, HTML or SVG artifact, PDF, or image) from the previous workspace is now closed when you switch workspaces, instead of staying open and reappearing in the new one. Switching views within the same workspace still reopens your file.
- **Checklist text no longer wraps under the checkbox:** a checklist item now lays its checkbox and text out on one line.
- **The toolbar dropdown and link popover stay on screen:** near the foot of a file they now open upward instead of spilling past the visible area, and their shadows are softer, adapt to the light theme, and no longer wash over the toolbar.

## 0.11.0: Files, Boards & Streaming (2026-07-21)

### Added

- **See and work with any file type, not just markdown:** clicking an HTML or SVG file shows the real rendered page (its own styles, layout, and fonts) in a locked-down preview where scripts never run and the page cannot phone home; a PNG, JPEG, GIF, WebP, or PDF opens as the actual image or a readable document, PDFs with the pages panel collapsed for more reading room. File types Rundock cannot preview say so clearly instead of showing garbled bytes, and the Edit toggle still shows editable raw source for text and HTML.
- **Manage Kanban boards inside Rundock:** a markdown file that is an Obsidian Kanban board opens as a real column board. Drag cards between columns, add and edit cards in place (with live formatting for bold, links, and wikilinks, and a plain editor for cards it cannot represent losslessly), tick them off, delete with a quick undo, and rename, move, sort, archive, collapse, and delete columns from a per-column menu. Card text shows styled markdown, tags, and dates rather than raw syntax, and wikilinks navigate. Everything writes back as the exact same markdown the Obsidian Kanban plugin produces, so the same board edits interchangeably in Rundock and Obsidian without either one reformatting the other, and multi-line tag and alias frontmatter is preserved untouched.
- **Review agent-produced HTML and SVG files with inline comments:** select a passage in the rendered preview, press Comment, and the same review sidebar handles threads, replies, and resolve. Feedback anchors to the exact text you selected and lives in an open JSON file under the workspace's `.rundock/reviews/` folder (the file itself is never touched); agents know how to read it, act on it, and resolve it; a comment whose passage was edited away is kept and labelled Orphaned rather than dropped; and SVG text stays visible when commented.
- **Edit frontmatter properties in the panel:** click a value to edit it in place, toggle booleans, add and remove list items inline, and follow property wikilinks (a `related:` list navigates on click; dead links look visibly dead), all without touching raw YAML. Edits are byte-honest: changing one property changes only that property's lines, quote styles are preserved, and an edit that could corrupt the frontmatter is refused rather than guessed.
- **Obsidian callouts render and edit in place:** typed, coloured admonition boxes with titles, working expand/collapse for `+`/`-` fold markers, and nested callouts as real nested boxes, never literal `[!type]` text. An edit control opens a callout's markdown inline and reparses it back to a rendered box, byte-for-byte.
- **Search and find across every surface:** Cmd+K now finds text inside HTML and SVG artifacts (visible text only, never markup, scripts, or styles) and matches frontmatter property values, not just their names; Cmd+F finds inside a rendered artifact preview, its source view, and the frontmatter panel, not just the markdown body. Snippets read cleanly with no tags, class names, or raw YAML, and the artifact preview stays fully locked down.
- **The Files sidebar creates files and keeps your place:** a plus button and right-click menu create notes, boards, and folders (and, on macOS, reveal a file in Finder), each row and tree entry carrying an icon for its type. The file you have open stays open when you switch views and comes back, and it is revealed and highlighted in the tree so you always see where it lives.
- **Files refresh live, and Rundock warns before overwriting one changed outside it:** a file you have open updates in place when it changes on disk (an agent, Obsidian, another window), and if you have unsaved edits when that happens, the next save offers a visible choice, reload theirs or keep mine, instead of silently overwriting.
- **Organise conversations with Lists:** right-click any conversation to add it to a named list (or create one on the spot); lists appear as pills beside All and Unread and filter the sidebar with the usual pinned-first ordering. A conversation can belong to several lists, lists survive reloads and workspace switches, and deleting a list never deletes conversations: they simply leave the grouping.
- **First-run setup adapts to the runtimes you have:** the wizard detects both Claude Code and Codex. A Codex user is told plainly why Claude Code is still needed (it runs your team's orchestrator and the setup guide) instead of a bare install instruction, and once Claude Code is signed in, a machine with the Codex CLI gets an optional step to sign in to Codex so specialists can run on a ChatGPT plan, skippable and available later from Settings. Machines without Codex see the setup flow exactly as before.

### Changed

- **Draft your next message while an agent is still responding:** the message box no longer locks while the agent works, so you can start writing your follow-up immediately. The button stays a Stop control during the response; to send a drafted message, stop the agent first and it becomes Send (active when the box has text). Pressing Enter while the agent is responding inserts a newline instead of sending.
- **Codex agents stream, approve, and cancel like Claude agents:** replies now type into the conversation as the agent thinks, over one long-lived runtime process per set of Codex conversations, so follow-up turns start faster and a crash recovers automatically. Any action needing extra access (a command outside the sandbox, or a write it normally cannot make, including all writes on Windows without the native sandbox config) raises the familiar permission card mid-turn, and an ignored request is declined automatically so a turn can never hang. Cancelling interrupts the running turn instantly and withdraws any open approval card, and stopping then immediately sending another message is handled cleanly rather than hanging or erroring.
- **Fresh installs no longer print security warnings:** the packaged Electron runtime moved from 35 to 42, clearing the cluster of published advisories that `npm audit` reported against every contributor install. No user-visible behaviour change; the full suite, browser tests, and a locally built packaged app were verified on the new runtime.

### Removed

- **The separate Codex write-request mechanism is gone,** subsumed by per-action approvals. Windows Codex agents no longer describe file writes in their reply for approval after the turn ends; the write is requested and approved while the agent works, on every platform, through the same cards as everything else.

### Fixed

- **Editing a note no longer reformats or corrupts its markdown:** the editor's save path now preserves task-list checkboxes (`- [ ]`/`- [x]`, previously escaped to `- \[ \]`), the bullet-list marker you used (`*`/`+`/`-`), thematic-break style (`***`/`___`/`---`), literal brackets in prose, and already-escaped punctuation, and headings four to six and `$inline$`/`$$block$$` LaTeX survive byte-exact (previously deeper headings flattened to plain text and maths had its backslashes doubled on every save). Images (`![alt](url)`), inline and block HTML, hard line breaks (both trailing-space and backslash), and tab-indented list nesting now round-trip exactly too, where each was previously dropped, entity-escaped, deleted so lines merged, or rewritten to spaces. Common markdown round-trips through the editor byte-for-byte.
- **Editing a Kanban board, searching, and editing properties no longer lose content in edge cases:** a board saved with Windows line endings renders instead of failing, malformed board settings are kept instead of wiped, a file whose frontmatter opens with a `comments`, `review`, or `suggestions` key stays fully searchable instead of having its body dropped, and a property edit that cannot be made without corrupting the frontmatter (a trailing comment, an anchor or alias) is refused rather than guessed.
- **Pressing Enter next to a wikilink no longer deletes the rest of the line:** editing a note and hitting Enter at the end of a line containing `[[wikilinks]]` kept only the first link and silently dropped the surrounding text and any other links, and autosave persisted the loss. The line is preserved and the new line is created normally.
- **Tighter approvals and safer artifact previews:** running `node -e` or `python -c` now raises a permission card instead of being auto-allowed as a read-only command; cancelling a turn withdraws its open approval cards so a cancelled action leaves no standing grant; a permission card is no longer duplicated when the connection drops and reconnects; a delete instruction quoted inside a save block is no longer executed; and in the artifact preview, external links open in your browser while internal links open in Rundock, over a further-locked-down sandbox.
- **A follow-up sent while a directly-messaged specialist hands the conversation back is delivered instead of being lost:** the queued-message rule that guards delegation handoffs now also covers the direct hand-back path, so a message racing that handoff supersedes the automatic routing prompt and drives the incoming orchestrator itself.
- **A message sent in the moment an agent handoff completes reaches the restored agent instead of being lost:** conversations pass through an explicit killing/restoring state while a handoff finishes, and any message arriving in that window is queued and replayed to the incoming agent the instant it is ready.
- **Approval cards for conversations you are not looking at queue up, badge the conversation, and appear when you switch to it:** a permission request raised in a background conversation now marks it unread and renders its card the moment you open it, answerable until it expires, instead of being silently discarded and timing out to a denial.
- **Scheduled routines fire reliably and never twice:** routine run state persists in the workspace's `.rundock/` folder, so reopening Rundock after a routine has run cannot fire it again the same day, and a routine whose scheduled time has passed now fires on the next scheduler tick (previously the timing comparison was so strict they effectively never fired on their own). An interrupted run shows as "interrupted" rather than appearing to still run.

## 0.10.0: Search, Review & Codex (2026-07-14)

One palette searches everything you have, files agents produce can be reviewed where they live, and any specialist can run on your ChatGPT plan alongside your Claude agents. The biggest release since launch: universal search, an in-editor review loop, and a second runtime.

### Added

- **Universal search across the workspace:** press Cmd+K (Ctrl+K on Windows and Linux) and one keyboard-first palette finds file contents and names, conversation messages and titles, and agent and skill names, ranked and grouped with highlighted excerpts. Matching is forgiving (partial words as you type; "rdmp" finds "Roadmap-2026"), an empty query shows recent items, and every result opens at the right place: conversations scroll to the matched message and highlight it.
- **Search works on every setup:** the index is a small local file inside the workspace's `.rundock/` folder, rebuilt automatically; where the index engine isn't available, search falls back to a simpler scan rather than failing.
- **Markdown tables render and edit in the editor:** click into any cell and type. Your file's exact formatting (padding, alignment, spacing) is preserved on save, an edited cell changes only its own text, and wide tables scroll in place.
- **Review files without leaving Rundock:** select text and press Comment to leave anchored feedback; agents propose inline edits with Accept and Reject buttons; replies thread and resolve; a review panel lists everything open. Feedback is stored in the file itself as CriticMarkup with a small metadata block (plain text, readable in any editor, no lock-in), attributed honestly: you show as "Me", agents under their names. Every agent knows the format out of the box, refers to feedback by quoting it, and review content is searchable while raw annotation syntax never leaks into results.
- **Agents on the Codex runtime:** `runtime: codex` in a specialist's file runs it on the official Codex CLI under your ChatGPT plan, with thread memory, delegation both directions, and attributed file review. Settings show each runtime's status with the evidence behind it (sign-in is detected by the presence of a credentials file, never by reading it), and Codex problems (signed out, unavailable model, plan limit) show a card with the exact fix instead of a raw error.
- **Codex file writes on Windows are first-class:** with one config line they happen directly inside the sandbox, as on macOS; without it, writes arrive as permission cards you approve. Never silently read-only either way.
- **Agents cannot impersonate teammates:** a handoff to an agent outside the caller's own reports is blocked with a visible notice, so work attributed to an agent is always done by that agent, on its own runtime.
- **Search finds what Codex agents said,** including in mixed conversations where a Claude orchestrator delegated to a Codex specialist.
- **The sidebar and review panel are resizable:** drag to the width you want; it's remembered between sessions.

### Changed

- **Building or running from source now requires Node.js 22 or newer** (search uses Node's built-in SQLite, absent on Node 20). Packaged app users are unaffected.
- **Pinned conversations now stay at the top of the sidebar,** always grouped first and marked with a pin. The sidebar filter is now All and Unread; the separate Pinned filter is gone since pins are always in view.
- **The per-view search boxes (conversations, files, skills) are replaced by universal search,** which covers everything they did from one place.
- **Internal:** browser-driven end-to-end tests with client coverage measurement, and an editor round-trip harness enforcing the byte-for-byte guarantee.

### Fixed

- **Files no longer change on save when you haven't changed them:** three long-standing bugs (the blank line after frontmatter, stray padding on long ordered lists, the stripped final newline) are fixed, with tests locking the exact-bytes guarantee. Undoing a review decision likewise restores the document and the file's review records consistently.
- **Shell commands work again on Windows machines with Git installed:** the permission hook was written for one Windows shell while recent Claude Code versions run it under another, so every terminal command was silently refused; the hook now pins its shell explicitly.
- **Short agent replies no longer vanish:** a reply under ten characters ("Forty.") was mistaken for internal turn plumbing and never rendered; concise answers now display like any other.
- **Plain text is no longer labelled "Visual Basic .NET":** unlabelled code blocks auto-detect over a curated set with a confidence gate, so real code still highlights and everything else displays as plain text labelled "text". Explicit language tags behave as before.
- **Agent file mistakes are forgiven:** `runtime: Codex` (any casing) runs on Codex instead of silently falling back to Claude, an orchestrator declaring a Codex runtime is kept on Claude Code where delegation actually works, and an agent whose reports-to line names a missing agent appears at the root of the org chart instead of disappearing.
- **Installing from source on a fresh Windows machine works end to end:** the bootstrap script no longer trips over PowerShell's default script policy, and installs the Node version the app requires.
- **No stray focus outline after searching:** navigating somewhere from universal search no longer leaves a keyboard focus ring on the previous view's nav icon.

## 0.9.2: Delegation Reliability & Hardening (2026-07-03)

### Fixed

- **Specialist hand-offs are more reliable.** Several edge cases in how agents hand work back and forth are fixed: a specialist returning control is no longer occasionally missed (which could leave the conversation stuck with the wrong agent), a message you send just as an agent is finishing is no longer lost, and the orchestrator is correctly restored if a specialist fails to start. A hand-off marker that appears earlier in a longer reply is now always recognised.
- **Your conversation history is safer.** If a transcript file is ever left partially written, Rundock now salvages the readable history instead of clearing it, and a message is no longer duplicated when a conversation is resumed after its session has expired.
- **New agents show up immediately.** After you create an agent it now appears in your team straight away rather than only after a reload, and creating an agent whose file has no description no longer scrambles its name and role.
- **Tighter workspace file boundaries.** The safeguard that keeps file reads and writes inside your workspace is hardened so a path can't slip out to a sibling folder that happens to share the workspace's name.
- **Smaller reliability fixes.** Choosing a workspace folder no longer briefly freezes the app, every dropped connection is now cleaned up promptly, and after a sign-in or model error later unrelated messages surface correctly instead of being suppressed.

### Changed

- **Automated tests and continuous integration.** Rundock now has an automated test suite covering the agent delegation engine and core server behaviour, run on every change and required to pass before a release is built. This doesn't change the app itself; it makes future changes safer to ship.

## 0.9.1: Predictable Model Selection (2026-06-30)

### Fixed

- **Agents now run on the model they declare.** Each agent's model (Opus, Sonnet, or Haiku, the one shown in its profile) is now passed to Claude Code on every turn, so the choice is honoured instead of being left to whatever model the environment happens to resolve. Agents that don't specify a model default to Sonnet, and a model is now always shown in the profile. This also resolves an error some setups hit where an invalid model name was used.

## 0.9.0: Windows Support (2026-06-26)

### Added

- **Rundock runs on Windows.** A native Windows build is now available: a standard installer that creates Desktop and Start Menu shortcuts, plus a portable executable. First-run setup matches the Mac app, including detecting Claude Code and walking you through sign-in.
- **One-click sign-in to Claude in first-run setup.** Setup now has a "Sign in to Claude" button that opens Claude Code's sign-in for you, so you no longer need to run any terminal commands to get started. It guides you through the steps and continues automatically once you're done. Applies on both Windows and Mac.

### Fixed

- **Setup no longer skips the sign-in step.** Previously, if Claude Code was installed but you had never signed in, Rundock skipped the setup wizard and you hit an authentication error the first time an agent ran. Setup now also checks that you're signed in, and only continues once Claude Code is both installed and authenticated.
- **Windows: `claude` is recognised in the terminal after setup.** Anthropic's Windows installer doesn't add Claude Code to your PATH, so `claude` wasn't found in a terminal. Rundock now adds it during setup, so `claude` works in a new terminal.
- **Windows: native window and menus.** The first-run window no longer shows a broken title bar or an unnecessary menu bar, and the app menu uses the standard Windows File / Edit / View / Help layout.
- **Permission cards work on machines without Node installed.** The tool-permission system relied on a system `node` to run its hook, which packaged Windows (and non-developer Mac) users don't have. As a result permission cards never appeared and tool calls ran unchecked. Rundock now runs the hook with its own bundled runtime, so the permission system works everywhere with nothing extra to install.
- **Windows: shell commands go through the permission system.** On Windows, Claude Code runs shell commands through its PowerShell tool, which Rundock's permission hook didn't intercept, so those commands skipped permission cards entirely. The hook now covers the PowerShell tool too: read-only commands auto-approve, and writes or destructive commands show a permission card and are risk-classified, exactly as Bash is on Mac.

## 0.8.14: Universal Mac Build (2026-06-25)

### Added

- **Intel Mac support via a universal build.** The Mac download is now a single universal build that runs natively on both Apple Silicon and Intel Macs. Intel users can download and run Rundock directly instead of building from source. One download works on any Mac, so there's no architecture to choose.

## 0.8.13: Auth Recovery, MCP Permissions & Code Blocks (2026-06-25)

### Added

- **Clear recovery guidance when your Claude Code sign-in expires.** When a Claude Code session expires, requests fail with a 401 authentication error. Rundock used to surface the raw error, which looked like a crash. It now detects this specific case and shows a short recovery card explaining that the sign-in expired (not a Rundock fault, conversations are safe), with the exact steps to reconnect (`claude` in a terminal, then sign out and back in) and a link to the troubleshooting docs.
- **Syntax highlighting and a copy button on chat code blocks.** Fenced code blocks in chat now render with token-level syntax highlighting (highlight.js, with an Atom One theme that follows the app's light/dark setting) and a header bar showing the language and a one-click copy button. Highlight.js is bundled with Rundock, so this works offline. Originating contributions from @dougseven (#6/#7 copy button, #10/#11 highlighting).

### Changed

- **MCP tools now follow knowledge-mode permissions consistently.** In knowledge mode, read-style MCP actions (such as checking your calendar or searching Notion) run automatically, while actions that change something (sending an email, creating or deleting an event) ask for approval with a permission card first. This applies uniformly to every MCP source: workspace servers, your own global servers, and Claude.ai connectors. Previously, connector and global actions prompted on every call regardless of what they did, while workspace actions were approved silently. Code mode is unchanged and still runs everything without prompts.

## 0.8.12: MCP & Profile Card Fixes (2026-06-22)

### Fixed

- **MCP tools are auto-approved again on Claude Code v2.1.166 and later.** Rundock previously passed a blanket `mcp__*` allow rule for MCP tools. Claude Code v2.1.166 tightened wildcard validation: allow rules must name each server scope (e.g. `mcp__my-server__*`) rather than a global `mcp__*` wildcard, which it now rejects with an error before every response. Rundock now reads the active workspace's `.mcp.json` at each session start and expands the registered server names into per-server allow rules, so MCP tools run without a permission prompt on every invocation. Workspaces with no MCP servers are unaffected.
- **Agent profile cards render Reads from and Writes to consistently.** The Writes to section displayed its paths as a single comma-joined line while Reads from showed each entry separately. Both now list each entry on its own line, every entry is HTML-escaped, and the split preserves entries that contain commas inside parentheses (e.g. a list of subreddits) instead of breaking them apart.

## 0.8.11: Rich Markdown Editor & Find (2026-05-28)

### Added

- **A rich markdown editor for files.** Markdown files (`.md`, `.mdx`) now open into an editor that formats text as you type, replacing the previous Preview/Edit toggle. Wikilinks render as styled links you can click to navigate. Callouts like `> [!note] body` render as coloured blocks. Frontmatter appears in a properties panel above the editor (read-only for now). Selecting text brings up a floating toolbar with bold, italic, code, link, and heading buttons. Cmd+S (Ctrl+S on Windows and Linux) forces an immediate save. Non-markdown files (`.json`, `.yaml`, `.png`, etc.) keep using the existing preview/edit pane unchanged.

- **Find in view (Cmd+F / Ctrl+F).** Press Cmd+F (Ctrl+F on Windows and Linux) to search the active panel: the current conversation, an open markdown file, or a non-markdown file preview. The find bar appears in the top-right, highlights every match inline with stronger emphasis on the current one, and shows position as you go (e.g. *3 of 12*). Enter and Shift+Enter walk through matches with wrap-around at the ends. The count updates live as you type, including while you type new content in the editor. Esc closes and clears all highlights.

### Changed

- **Reopening Rundock lands on the conversation you were last in.** Previously, reopening Rundock or refreshing the page loaded the top pinned conversation, even when you'd been working in a different one further down the recency-sorted sidebar. Rundock now remembers the last-opened conversation per workspace and reopens to it. If that conversation has since been deleted or archived, it falls back to the most-recently-active non-archived conversation.

- **The selected conversation in the sidebar is easier to spot.** Selection used the same neutral background as hover, which made the selected row hard to distinguish when scanning the list. Selection now uses a subtle terracotta tint; hovering the already-selected row deepens the tint slightly so the active conversation stays identifiable at any moment.

### Fixed

- **Claude Code is detected on Windows when installed via npm.** Windows users who installed Claude Code with `npm install -g @anthropic-ai/claude-code` previously hit a first-run wizard error saying Claude was not installed, even though it was. Rundock now recognises the `.cmd` shim that npm produces alongside the `.exe` from Anthropic's PowerShell installer, so both Windows install paths work end-to-end.

- **Old agent messages no longer render as blank bubbles on reload.** A bug in how Rundock reassembled conversation history was pairing real agent responses with whitespace-only entries from the underlying session log, producing empty bubbles where the original messages should have appeared. The reassembly now skips whitespace entries so previous agent replies show in full when you reopen a conversation.

- **Long conversations show more of their history on reopen.** Reopening a conversation used to load only the most recent 50 messages, hiding earlier turns even when they were still on disk. Rundock now loads up to 200 messages on open, so you see the full thread for any conversation that has been used across a multi-day arc.

- **Conversations retain up to 1000 messages before older ones get trimmed.** The previous limit of 100 was too aggressive for daily-use conversations: long threads silently lost middle history as they grew past the cap. Rundock now keeps up to 1000 messages per conversation, which covers virtually all real-world conversations with comfortable headroom. The change is forward-protective: conversations that already exceeded the previous cap don't recover the lost middle history, but new conversations from this version onward will retain it.

## 0.8.10: Sidebar Polish & Archive (2026-05-13)

### Added

- **Filter pills for the conversation sidebar.** Three pills (All, Unread, Pinned) sit between the search box and the conversation list. The list is flat, recency-sorted, and the pills narrow it to what needs attention right now. The Unread pill auto-hides when there's nothing unread, so the row stays clean.

- **Recency labels on every conversation row.** Each idle conversation shows when it was last active: `HH:MM` for today, "Yesterday", day name (Monday, Tuesday...) for 2 to 6 days ago, `DD/MM/YYYY` for older. Working conversations show the pulsing green dot instead; the indicator already communicates "right now."

- **Archive from the sidebar.** Hover any non-archived conversation and a ✓ button appears in the top-right. One click archives the conversation without having to open it. The bin icon now only shows on conversations you've already archived, ready for permanent delete.

### Changed

- **Done is now called Archive.** "Done" implied completion; the state actually does what Gmail's archive does: sets a conversation aside, keeps it findable, and reactivates it when you send a new message. Renamed throughout: the chat-header badge reads "Archived" with "Unarchive" on hover, the sidebar section is "Archived", and the action everywhere is "Archive". Existing archived conversations on your disk migrate automatically on first open; a backup of the pre-migration state is preserved at `.rundock/conversations.json.pre-archive-backup` for manual recovery if needed.

- **Conversations show their state via a coloured left border.** Green for a working agent or unread messages. Orange for a pinned conversation that's neither working nor unread. No border otherwise. Replaces the older 2px pinned-only border with a colour-coded system you can scan in a single look.

- **Sidebar search narrows by your active pill.** Type into search on the Unread or Pinned pill and the results stay within that filter. On the All pill, search still spans every conversation including archived, so you can still find old threads by content.

- **Sidebar action tooltips appear immediately and read cleaner.** Pin / Unpin / Archive / Delete tooltips show the moment you hover (no more 500ms native-tooltip delay), and the redundant "conversation" noun is dropped: you're already in the Conversations sidebar.

### Fixed

- **The sidebar search clear button is vertically centred.** It used to sit 5px below the input's centre on every search across conversations, skills, and files. Now it lands on the centre.

- **Empty state no longer flashes when opening a workspace.** The "Start a conversation" placeholder used to appear briefly between selecting a workspace and the conversation list loading. The main panel now stays blank until conversations have arrived, then opens the right destination directly.

- **Clicking an archived conversation no longer un-archives it.** Opening an archived conversation to read its past context used to silently flip it back to Active. Status now only changes on deliberate signals: clicking Unarchive in the chat header, or sending a new message.

## 0.8.9: Sidebar Polish & Windows Readiness (2026-05-05)

### Added

- **One-command Windows install for non-developer users.** Until the full Windows installer ships, Windows users can run a single PowerShell line that installs Rundock end-to-end: it checks for and installs Node.js, Git, and Claude Code if any are missing, clones Rundock to your home directory, and creates Desktop and Start Menu shortcuts so Rundock launches like any other app. Documented in the README's "Run on Windows (interim)" section.

- **Every agent knows the basics about Rundock.** Ask any specialist "What is Rundock?" or "Who created Rundock?" and you get a real answer rather than "I don't know". Doc's About section is more complete, and other agents route deeper meta questions to docs.rundock.ai when they're asked.

### Changed

- **Continuing a Done conversation reactivates it; opening one to read does not.** Sending a new message in a conversation marked Done now flips its status back to Active, similar to replying to an archived email. Opening a Done conversation just to look at past context no longer reactivates it (previous behaviour silently flipped the status the moment you clicked the row, defeating the user's explicit "I'm done with this" state). Status changes only on deliberate signals: sending a new message, or clicking the Active/Done badge in the chat header.

- **Conversation sidebar prioritises what needs attention.** Pinned conversations sort by last activity. Active conversations show working agents first, then unread, then idle. Idle conversations older than seven days fold under a collapsible "Older" section. Done collapses at the bottom and shows an unread dot when any done conversation has unread messages. Pinned conversations whose agent is currently busy show a green left border so you can see at a glance which work is in flight.

- **Mark Done / Mark Active toggle is easier to find.** The Active/Done badge in the chat header now reveals "Mark Done" or "Mark Active" on hover, so the toggle is discoverable rather than hidden.

### Fixed

- **Sidebar position updates immediately when a conversation becomes active.** Sending a message in a pinned conversation, or having an agent finish in any conversation, now floats that conversation to the top of its section right away. Previously the sidebar position only refreshed on workspace reload, so an actively-used pinned conversation stayed wherever it was when you last opened Rundock.

- **Clearer message when Claude Code can't start.** When Rundock can't start Claude Code for any reason (not installed, PATH issue, permissions), the chat now explains the cause and how to fix it, rather than disconnecting and reconnecting silently with no information. The conversation also unblocks straight away rather than spinning on the "thinking" indicator after the error appears.

- **Doc never shows up twice in the sidebar.** Doc appears once in the agents list even if its agent file has malformed frontmatter, rather than showing twice with the same name and icon.

- **Agent and skill files parse correctly on Windows.** Files with Windows-style line endings (the default in Git for Windows) used to fail to parse, which made Doc appear as "Rundock Guide" with the wrong icon, lose its built-in role, and show up twice in the sidebar. Frontmatter now reads correctly regardless of line-ending style on every platform. Existing Windows users: re-clone the repo to pick up the fix.

- **Workspace picker hides immediately on selection.** Choosing a workspace used to leave the picker visible in the main panel for a beat as conversations loaded, producing a noticeable shift-snap. The picker now disappears the moment the workspace is set, with conversations populating the sidebar as they arrive.

## 0.8.8: Conversation Polish (2026-04-29)

A handful of fixes that make conversations behave the way users expect and make agent profiles a useful place to find your work. Multi-paragraph messages survive Send, every message in a transcript shows its own timestamp, orchestrator handoffs persist properly through reload, and agent profiles now list every conversation an agent participated in with an accurate message count.

### Fixed

- **Line breaks preserved in sent messages:** Multi-paragraph messages composed with Shift+Enter or pasted from elsewhere previously arrived as a single flattened paragraph in the chat bubble, transcript, and agent prompt. Line breaks now survive end-to-end through the send pipeline and render with paragraph spacing in chat.

- **Orchestrator handoff text persists in transcript:** When the orchestrator routed a request via the Agent tool and a specialist took over, the orchestrator's brief handoff message ("Routing to Dev") would appear briefly during the live turn, then disappear when the specialist's first message rendered. On any subsequent reload the orchestrator's turn was completely missing from the conversation. Handoff text now persists correctly during the live turn and through page refresh; orchestrator routing turns with no prose write a transcript entry too, so re-renders no longer skip them.

- **Each message shows its own send timestamp:** Every message in a conversation rendered with the same timestamp on rehydrate (for example, all 19:51 if the conversation was reopened at 19:51). Per-message timestamps are now sourced from the session transcript, captured at message-send time for live messages, and rendered correctly in both live and rehydrated views.

- **Existing Conversations moved below Instructions on agent profile:** The conversation list previously sat above Capabilities, Skills, and Instructions, making the page read as a conversation index rather than a profile. The list now renders at the bottom of the profile, after the agent's configuration sections.

- **Agent profile lists every conversation the agent participated in:** Previously, a profile only listed conversations that started with that agent: almost always an empty list for specialists, who join conversations via delegation rather than starting them. The profile now includes every conversation the agent participated in, ordered by most recent activity.

- **Accurate message counts on agent profile listings:** The message count badge next to each conversation showed "0 msg" until the conversation was opened. Counts are now sourced from session transcripts at workspace load, sum across every delegated session, and render correctly on first paint. Label updated to "1 message" / "N messages" with proper plurality.

## 0.8.7: Delegation Memory (2026-04-18)

After a specialist finishes, the orchestrator remembers what they delivered. Follow-up questions get informed answers instead of blank-slate re-delegation, and the transition between agents is visually clean with no phantom UI.

### Fixed

- **Orchestrator remembers specialist output after delegation completes:** Asking the orchestrator a follow-up after a specialist finished would get a blank-slate response: re-offering work already completed, describing delivered output as planned, or invoking file-reading tools to discover results the specialist had already surfaced. The orchestrator's session now includes the specialist's final message, so it responds with full awareness of what was delivered.

- **Clean transitions when specialists finish:** When a specialist completed and control returned to the orchestrator, a brief "Thinking" flash, an empty chat bubble, or a full re-narration of the specialist's output would appear before settling. The internal bookkeeping turn is now fully suppressed. Delegation dividers ("joined" on forward delegation, "resumed" on return) show the correct label and persist when navigating between conversations.

---

## 0.8.6: Conversation Continuity (2026-04-17)

Conversations are now coherent end to end. Specialists retain the context they built in earlier turns so they do not re-derive state on re-delegation. The sidebar shows who actually spoke last in each conversation, the chat input labels the agent who will receive your next message, and delegation handoffs are visible during the turn in which they occur.

### Fixed

- **Specialists retain context on re-delegation:** When the orchestrator delegates to a specialist who already has a session in the current conversation, the specialist now resumes their prior session instead of cold-starting. Tool results, reasoning, and working state from earlier turns carry forward, so follow-up questions do not cause the specialist to re-read files, re-run searches, or rebuild state that already exists in their session context. Platform agents continue to use their transactional one-shot pattern.

- **Sidebar shows the last speaker and their last message:** Before, every persisted conversation in the sidebar showed the orchestrator and "No messages yet", even when a specialist had spoken last and the conversation had substantial content. The sidebar now shows the avatar and name of the agent who wrote the most recent message, and a plain-text preview of what they said. The preview strips tool-call markers, internal save markers, markdown formatting, and file-definition payloads that are not meaningful outside the chat view. During live delegation the sidebar reflects the currently-active agent; when a conversation idles, it returns to showing the last speaker.

- **Chat input and header match the actual message recipient:** After a page refresh in a conversation where a specialist still had a live process, the chat input placeholder and header showed the orchestrator while messages silently routed to the specialist. The chat surface now reflects the agent who will actually receive the next message: idle-but-alive specialists are preserved through the reload rather than being overwritten by the default orchestrator attribution.

- **Orchestrator handoff text and "agent joined" divider render on live delegations:** When the orchestrator delegated mid-stream, its brief handoff message and the "[specialist] joined" divider were both missing from the live view, even though the transcript stored them correctly. Both now render in the right position during the delegation turn.

- **Sidebar header and search area separated from scrollable content:** The conversations, skills, and files sidebars now each have a visible horizontal rule below the search input, matching the treatment applied to the footer.

---

## 0.8.5: Conversation Integrity (2026-04-17)

Conversations are now reliable end to end. Delegation no longer loops or silently re-invokes specialists after they finish. Page refresh preserves message order and agent attribution from the live session instead of reordering or injecting ghost messages. Error messages describe what happened factually, so agents stop inventing platform rules from a single tool failure. The platform guide now proposes changes before executing them and creates well-formed skill files from the start.

### Added

- **Explicit skill-to-agent assignment via frontmatter:** Agent files now support a `skills:` frontmatter field listing skill slugs that the agent owns. This gives workspace authors explicit control over skill assignment without needing to mention the slug in the agent's body text. Both methods coexist: frontmatter matches take priority, body-text matches fill in the rest, and duplicates are suppressed.

### Fixed

- **Delegation no longer loops or silently re-invokes specialists:** Multiple interacting bugs caused the orchestrator to loop after a specialist finished: auto-resuming with a hidden prompt the model ignored, re-delegating to the specialist that just returned, or bouncing between specialists indefinitely. 0.8.5 introduces a layered fix: the orchestrator is left idle after a specialist completes (no hidden prompt), a same-specialist re-delegation guard covers all return paths, and a circuit breaker auto-pauses after three consecutive agent resumes with no user input. The orchestrator scaffold now constrains delegation to the runtime roster and states that delegation is sequential, preventing hallucinated agent names and false parallel claims.

- **Page refresh preserves message order and agent attribution:** Refreshing a conversation with delegation history previously reordered messages (grouping specialist responses at the bottom instead of interleaving them), injected ghost "No response requested" bubbles, and could show the wrong agent in the header. The rehydrate path now uses the conversation transcript as the ordering authority instead of reconstructing order from JSONL session files. Stale agent pointers from pre-0.8.3 delegations are reconciled on load and persisted so they only correct once.

- **Page refresh no longer re-invokes the orchestrator on completed conversations:** After a specialist finished, the orchestrator's parked process was not marked as idle. On browser refresh, the client found this non-idle process and started a new invocation on a conversation that had already completed. The parked process is now marked idle so the client skips it on reconnect.

- **Platform guide proposes before executing:** The platform guide previously executed immediately on any request, including requests for recommendations, because the delegation context told it to complete work in a single response. It now waits for explicit confirmation ("create it", "go ahead") before emitting markers that create, modify, or delete workspace objects. Multi-turn proposal flows (propose a plan, wait for confirmation, then execute) are now supported without losing context between turns.

- **Agent and skill save markers handle complex file content:** The marker parser previously truncated agent files at inner code fences (e.g. scaffold templates containing triple backticks). The parser now extracts content between the HTML comment markers and treats code fences as cosmetic formatting. Skill files created without YAML frontmatter now display their full content as instructions instead of showing a blank detail view. Newly created skills include proper frontmatter by default.

- **Neutral error messaging:** System prompts and permission hook messages no longer use loaded words ("blocked", "denied", "not allowed") that invite the model to invent generalised platform rules from a single tool failure. Error strings now describe what happened factually without ascribing cause.

- **Working indicators and agent labels update correctly during handoffs:** The orchestrator's working indicator now clears when delegation starts, and the specialist's indicator appears immediately. Spurious "[Agent] resumed" badges no longer appear when the orchestrator is parked silently after a specialist completes. Agent identity is included in all process events so the frontend can attribute indicators correctly.

- **Skills panel updates without requiring a page refresh:** The "Used By" list on a skill's detail view now reflects changes immediately after an agent's skill assignments are modified. Saving a skill during a conversation no longer pulls the user out of the chat and into the skills detail page.

- **Workspace picker handles renames and deletions:** Deleted workspace directories no longer appear in the picker. Renamed directories show the current name instead of the name from first open. Opening a deleted workspace returns to the picker instead of creating a ghost directory.

- **Sidebar footer redesign:** The conversations sidebar footer now uses a fixed height aligned with adjacent panels, a full-width button with an SVG icon, and a subtle hover treatment. Scroll content no longer bleeds into the button area.

- **Internal: scaffold and release pipeline improvements.** The platform guide scaffold includes audit guidance for detecting and fixing missing frontmatter on existing agents and skills. New specialists created in existing workspaces now receive the correct orchestrator slug from the runtime roster instead of a hardcoded onboarding default. The release script auto-commits, auto-pushes, and uses deterministic tag naming.

---

## 0.8.4: Structural Teammate Awareness (2026-04-14)

Specialists now recognise when a request belongs to someone else on the team and hand it back cleanly. When you talk to a specialist directly about work outside their domain, they no longer attempt the work themselves or refer to a teammate that does not exist in your workspace. The handback routes your original request to the right specialist without you having to repeat yourself.

### Added

- **Specialists know who their teammates are:** Before 0.8.4 a specialist only knew its own role. Asked to do work outside its scope, it would either attempt the task anyway or confidently mention handing it to a peer whether or not that peer was actually in the workspace. Specialists now receive a list of every other agent in the current workspace as part of their instructions at spawn time, with a rich description of what each one does pulled from that agent's own file. The list reflects the live state of `.claude/agents/`: adding, removing, or renaming an agent updates every other specialist's view automatically on the next turn. A specialist can only reference teammates that actually exist.

### Fixed

- **Direct handback to the orchestrator routes without repeating yourself:** When you talk to a specialist directly and ask for something outside its scope, the specialist now emits a return marker, the orchestrator joins the same conversation, and your original request is routed to the right specialist automatically. You do not need to re-explain what you wanted. This path was wired into the server during 0.8.3 without explicit coverage; 0.8.4 verifies it end-to-end and makes it reliable by structural means rather than through prompt-level instructions alone.

---

## 0.8.3: Permission Hook Repair and Delegation Hygiene (2026-04-14)

Packaged builds now ship with a working permission hook, so tool auto-approval actually works in installed copies of Rundock. Existing installs auto-heal their workspace settings on first launch. Plus a substantial round of delegation fixes: specialists no longer narrate handoff briefs in chat, multi-step specialist pipelines return control to the orchestrator cleanly, and the UI clears stale working and unread indicators when you switch workspaces.

### Fixed

- **Permission hook is now bundled into packaged builds:** Every installed copy of Rundock since the hook architecture shipped was missing `scripts/permission-hook.js` entirely. Claude Code tried to execute a non-existent script as its pre-tool-use hook, so every tool call appeared to time out and auto-approval was silently broken in both Code mode and Knowledge mode. The script is now included in the `.app` bundle and extracted to a location where it can actually run. Existing installs are also repaired automatically: when you open a workspace in 0.8.3, Rundock detects a stale hook entry in your workspace settings and rewrites it to the correct path. No manual action required.

- **Specialists no longer narrate delegation briefs to the user:** When a specialist with direct reports handed a task to a sub-agent, it was writing the full brief into chat first: a paragraph referring to the user in the third person, followed by the actual Agent tool call. Specialists now treat each delegation as a routing decision: at most a one-sentence handoff in chat, with the full brief passed inside the tool call itself.

- **Multi-step specialist work returns control to the orchestrator:** When the orchestrator delegated a multi-step task to a specialist that then delegated to a sub-agent and resumed after it finished, the conversation could get stuck attributing subsequent user messages to the wrong agent. The sub-agent would appear to stay active in the UI and receive messages intended for the orchestrator. Specialists now signal pipeline completion explicitly, and the server routes control back through the same machinery used for out-of-scope returns, so the UI and message routing stay in sync.

- **Silent resume after a specialist finishes:** When a specialist completed a delegated pipeline, the orchestrator used to spin up a fresh process and re-read the original user message, which caused it to run the same specialist again or narrate invented "next steps". On pipeline completion the orchestrator now resumes silently with no tool calls and no new chat output, simply waiting for the next user message.

- **Pipeline completion and out-of-scope returns are now distinct:** Specialists were using a single marker for two different situations, "user asked for something outside my domain" and "the delegated work is done". The latter clause fired at every human-review gate, so specialists would hand back control mid-pipeline whenever they presented options or drafts for approval. These are now two separate markers with explicit instructions about when each applies, so review gates no longer trigger a premature hand-back.

- **Re-delegation after a clean pipeline completion:** After a specialist cleanly finished its work, the orchestrator could be blocked from routing the user's next message back to the same specialist by a guard that only applies to out-of-scope returns. Completion returns now leave that guard unset, so any next message is free to route anywhere.

- **No stray "routing" text when control returns to the orchestrator:** On some scope returns, the orchestrator emitted placeholder filler into the transcript ("No response requested.") before invoking its next tool call. The routing prompt now explicitly forbids any user-facing text on that turn, so the transition is clean.

- **Delegation briefs no longer replay as user messages on session resume:** Briefs written straight to a specialist's input were being stored in the session history as plain user messages. On resume, the rehydrate step was replaying them as if the user had typed the brief. Briefs are now tagged so the rehydrate filter drops them.

- **Working indicator clears on the outgoing agent during handoffs:** When a conversation handed off from one agent to another, the outgoing agent's sidebar row and org chart dot stayed pinned to the "working" state until the next full re-render. On return handoffs this could persist indefinitely. The agent switch now explicitly clears the working state on the outgoing agent, while leaving it alone if that agent is still processing another conversation.

- **Chat header clears on workspace switch:** The conversation header status element is a single DOM node. Switching workspaces while a reply was in flight left stale "working..." text in the header on the new workspace. The header now resets alongside the rest of the workspace state.

- **Nav rail indicators no longer carry over between workspaces:** The orange unread dot on Conversations and the working dot on Team were tracked in client-side state that persisted across workspace switches. Opening a different workspace could show an unread dot on a freshly created workspace before any conversation existed, and opening the current workspace's conversation would not clear it because the stale indicator belonged to a conversation from the previous workspace. Workspace switching now resets the indicator state and reconciles the nav rail badges so each workspace starts from a clean slate.

- **Late responses no longer dirty unread state on the wrong workspace:** If a response completed after you had already navigated to a different workspace, the unread mark could land on an unrelated conversation in the newly loaded workspace. Unread marks are now gated on the conversation still belonging to the currently loaded workspace, so late arrivals from a workspace you have left are dropped.

---

## 0.8.2: Faster Scope Return (2026-04-13)

Scope return after long specialist sessions is now near-instant. Plus a fix to the "Check for Updates" menu action so it actually confirms the result.

### Fixed

- **Scope return is now near-instant after long specialist sessions:** When a specialist handed scope back to the orchestrator for re-routing, the full conversation transcript was being prepended to the orchestrator's next prompt. On long or code-heavy sessions this bloated the context and made the LLM call slow. The transcript is no longer prepended on handoff; the orchestrator only needs the pending request to choose the next specialist. When the orchestrator delegates mid-conversation to another specialist, that specialist now receives the task brief rather than the full transcript. Delegations that start fresh are unchanged and still receive the full conversation history.

- **"Check for Updates" now confirms the result:** Clicking "Check for Updates" from the menu used to silently poll the update feed, making it impossible to tell whether the check had actually run. The menu action now shows a clear dialog in all cases: up to date, update available (downloading in background), or error. The silent startup check is unchanged and still runs quietly.

---

## 0.8.1: Reliable Delegation (2026-04-11)

Orchestrators now produce a real handoff to the platform agent when you ask for workspace, agent, or skill operations. Plus a handful of UX fixes across the message composer, external links, and the Skills detail page.

### Fixed

- **Orchestrators hand off to the platform agent for real:** Asking an orchestrator to create an agent, edit a skill, or change workspace config used to produce a convincing-looking narration ("Handing to Doc, he'll ask you three things...") without the platform agent ever actually joining the conversation. The orchestrator was describing the handoff instead of invoking it. The platform agent now appears as a full first-class participant with its own message bubble, asks its own questions, and stays in the conversation until the task is done.
- **Skill and agent instructions render on the detail page:** Skills and agents created by the platform agent sometimes showed up in the sidebar list but opened to an empty detail page. The file reader expected a trailing newline after the closing frontmatter separator, which isn't always written. The reader is now tolerant of missing newlines and CRLF line endings, so affected files render correctly on next load.
- **Mouse scroll in the message composer:** Pasting a long message into the composer used to cap the textarea's height but leave the hidden overflow unreachable by mouse or trackpad. Only the keyboard caret could move through it. The composer now accepts wheel and trackpad scroll, with the scrollbar itself hidden to keep the input area visually clean.
- **External links open in the default browser:** Clicking an external link inside the Rundock window now launches the link in your default browser instead of navigating the main window away from Rundock or spawning a second Electron window.

---

## 0.8.0: Onboarding and Stability (2026-04-09)

Rundock now adapts its first-run experience to the workspace it opens, distinguishes between knowledge and code workspaces, and delegates between agents reliably. Distributed as a signed and notarised .dmg.

### Added

- **Conversational onboarding:** New empty workspaces open straight into a conversation with Doc. No intermediary screens. Doc proposes an agent team, creates agents and skills, and configures the workspace through conversation.
- **Workspace mode detection:** Rundock detects whether a workspace is for knowledge work or code and adjusts permissions accordingly. Knowledge mode auto-approves file edits. Code mode auto-approves read-only commands. Toggle available in settings.
- **Smart default view:** Configured workspaces land on Conversations view. Workspaces with files but no agents land on Team view with detected context. Empty workspaces go straight into Doc onboarding.
- **Skills UI redesign:** Replaced the flat skills panel with a sidebar list and detail page pattern. Shows skill instructions, assigned agent, and role context.
- **Workspace audit:** Validates that skills have instructions, agents have assigned skills, and file references resolve correctly. Surfaces issues in the Team view so users can fix gaps before they cause routing failures.
- **Signed .dmg installer:** Download, drag to Applications, and open. No Gatekeeper warnings, no terminal, no manual setup. macOS recognises Rundock as trusted software from a verified developer.

### Changed

- **Agent tool delegation:** Replaced marker-based delegation with Agent tool interception. The server intercepts Agent tool calls mid-stream and routes to the correct specialist. More reliable, and agent files stay Rundock-agnostic.
- **Delegate context:** Delegates now receive the full system prompt instead of a hardcoded subset. Eliminates token duplication and ensures delegates get their complete role and scope instructions.
- **Tool action summaries:** Conversation history now includes a summary of tool calls (files read, edited, commands run). The next agent in the chain sees what was done, not just what was said.
- **Delegation history persistence:** Orchestrator responses are preserved during agent handoffs. Conversation history loads correctly on page refresh regardless of how many handoffs occurred.

### Fixed

- **Orphaned process cleanup:** Claude Code processes are cleaned up on crash or restart instead of accumulating.
- **Permission restoration on reconnect:** Pending permission prompts and active agent state restore correctly after WebSocket reconnection.
- **MCP tool permissions:** Added PreToolUse hook for MCP tools so they go through the permission card UI.
- **Faster subprocess startup:** Agent processes start faster by skipping unnecessary shell profile loading.

---

## 0.7.3: Desktop App (2026-04-03)

Rundock is now available as a native macOS desktop app. Download the .dmg, drag to Applications, and open. No terminal, no git clone, no npm install.

### Added

- **Desktop app:** Electron wrapper with embedded local server. Launches on a dynamic port with no terminal setup required.
- **First-run wizard:** Checks for Claude Code installation and authentication on first launch. Guides users through setup before opening the main window.
- **Tray icon:** Menu bar icon for quick access. Close the window and reopen from the tray.
- **Auto-update scaffolding:** Update checks via GitHub Releases. Gracefully disabled when running unsigned builds.
- **No lock-in section:** Added to README and website. Agents and skills are standard Claude Code files, fully portable without Rundock.
- **Download button:** Rundock.ai hero and getting started section updated with desktop app as the primary install path.

### Fixed

- **PATH detection in packaged app:** Electron apps don't inherit the user's shell PATH. Added common install locations (~/.local/bin, /opt/homebrew/bin) so Claude Code is found.
- **Recent workspaces in packaged app:** File was being written to the read-only asar archive. Redirected to home directory when running in Electron.
- **Agent naming convention:** Scaffolding now enforces that slug, filename, and role all refer to the same thing. Shipped to all users via managed scaffold sync.

---

## 0.7.2: Pinned Conversations and Scope Return (2026-03-31)

Pinned conversations persist across refresh and sort to top of the active list. Specialists can now hand work back to the orchestrator when asked to do something outside their domain.

### Added

- **Pinned conversations:** Pin conversations to keep them across refresh. Pinned conversations sort to the top of the active list by most recent activity. Unpin to return to default behaviour.
- **File wikilink navigation:** Clicking a wikilink opens the file in the in-app viewer with a back history stack. Agents are instructed to use wikilink syntax for file references. Markdown relative file links are intercepted as in-app wikilinks.
- **Specialist scope return:** When a specialist (started directly, not via delegation) recognises work is outside their domain, they emit a RETURN marker. The platform kills the specialist process, spawns the orchestrator, passes the conversation transcript and pending request, and the orchestrator routes to the correct specialist. Includes loop prevention to stop the orchestrator delegating back to the agent that just returned.
- **Platform timezone:** Every agent's system prompt now includes the server's IANA timezone (auto-detected via `Intl.DateTimeFormat`). Applies to all workspaces and all MCP tools (calendars, task managers, and so on).
- **Scope boundary prompt:** All non-orchestrator agents receive instructions to return when asked to do work outside their domain. Applies regardless of how the conversation started.

### Changed

- **Default landing view:** Nav rail reordered with Conversations first. Opening a workspace lands on conversations instead of the team view.
- **Delete active conversation:** Deleting the active conversation opens the next pinned conversation or starts a new one, instead of showing an empty home view.
- **Activity summary duration format:** Durations above 60 seconds display as Xm Ys (e.g. "2m 15s") instead of raw seconds. Zero seconds omitted (e.g. "3m" not "3m 0s").
- **Tool call reset between turns:** Server resets tool call tracking on each follow-up message so activity summaries only show the current turn's tools.
- **Working status on reconnect:** All active processes now trigger working indicators (sidebar, org chart, nav badge) on WebSocket reconnect, not just the visible conversation.
- **Unread clears on nav:** Navigating to the conversations view clears the unread dot for the active conversation without requiring a click.

### Fixed

- **Profile back button:** Returns to team view correctly instead of navigating to a stale home state.
- **Workspace loading resilience:** Permission errors in agent, skill, or file discovery no longer silently break the workspace loading flow.
- **Conversation delete confirmation:** Removed the native browser `confirm()` dialog. Trash icon now deletes immediately (soft delete, session files preserved on disk).

---

## 0.7.1: Activity Summary (2026-03-31)

Diagnostics, permission refinements, and versioning convention. Agent responses now show what tools were used and how long the turn took. Read-only Bash commands skip the permission card. Resolved permission cards are cleaner.

### Added

- **Activity summary:** Collapsed summary below each agent response showing tool count and wall clock duration (process start to response delivery). Expands to show individual tool calls with timestamps relative to turn start. Tracked server-side for reliability across delegation chains and WebSocket reconnections.
- **Low-risk auto-approve:** Read-only Bash commands (grep, find, ls, cat, head, tail, etc.) auto-approve without showing a permission card. Activity summary provides visibility. Medium and high-risk commands still require approval.

### Changed

- **Resolved permission cards:** Stripped to a single-line confirmation (e.g. "✓ Run npm install"). No "Show command" toggle on resolved cards. Pending cards still show the collapsible command detail.

---

## 0.7.0: Multi-Level Teams (2026-03-30)

Multi-level delegation, agent interruption, conversation transcripts, and a suite of reliability fixes. Specialists can now lead their own sub-teams, users can cancel running agents, and sidebar conversations show the correct active agent on page load.

### Added

- **Multi-level delegation:** Specialists with direct reports can delegate to their own sub-teams. The orchestrator delegates to a lead, the lead delegates to a support agent, and out-of-scope returns skip back to the orchestrator. Uses the `reportsTo` frontmatter field to define the chain.
- **Agent interrupt/cancel:** A stop button replaces the send button while an agent is working. Click to cancel the running process immediately. Cleans up pending permission requests, parked parent processes, and delegate chains. Partial response text is preserved with a "Cancelled" badge.
- **Conversation transcripts:** Server-side transcript system tracks all messages across the delegation chain. Used for context passing between agents, sidebar attribution, and conversation search. Capped at 20 entries with original request preserved.
- **Sidebar agent attribution:** Previous conversations show the last active agent (not the orchestrator) in the sidebar immediately on page load, before clicking. Uses transcript enrichment on the server.
- **Conversation delete:** Hover trash icon on Previous and Done conversations. Soft delete removes from the conversation list; session files stay on disk.
- **Collapsible permission commands:** Long Bash commands in permission cards collapse behind a "Show command" toggle on the approval prompt.
- **Capabilities in team roster:** Agent `capabilities.does` and `capabilities.connectors` are now surfaced in the orchestrator's dynamic team roster, improving routing accuracy.
- **Unread message indicators:** Amber dot on the Conversations nav icon and accent dot on conversation preview cards when an agent responds in a non-visible conversation. Clears when the conversation is opened.
- **Agent working status dot:** Green pulsing dot on org chart cards when an agent is actively processing. Hidden when idle.
- **Working status nav badge:** Green pulsing dot on Team nav icon when any agent is processing.

### Changed

- **Delegation extraction:** The delegation handler is now a standalone function (`handleDelegation`) instead of a closure inside the WebSocket message handler. Eliminates stale WebSocket reference bugs on reconnect.
- **Agent name matching:** Agent interception uses word-boundary regex matching to prevent false positives (e.g. short agent names matching inside longer words).
- **Agent discovery caching:** `discoverAgents()` cached with a 2-second TTL to avoid redundant filesystem scans during delegation flows.
- **Orchestrator delegation prompt:** Strengthened to prevent orchestrators from answering questions that belong to specialists. Router-first behaviour enforced.
- **Specialist delegation prompt:** Specialists with direct reports receive scoped delegation instructions with mandatory delegation triggers and honest naming rules.
- **Session history limit:** Increased from 20 to 50 messages per load.
- **Transcript context on delegation:** Delegates receive the full conversation transcript (excluding their own prior messages) for continuity.

### Fixed

- **Double done event:** `wireProcessHandlers` sent done on result, then the close handler sent done again. Added `resultSent` flag with guards on interactive, legacy, and delegate close handlers.
- **Accordion state lost on re-render:** Previous and Done sections collapsed when the sidebar re-rendered. Now preserves open/close state across renders.
- **Delete re-adding conversations:** Server was sending the full conversation list on delete, which `handlePersistedConversations` re-added. Changed to a targeted `conversation_deleted` acknowledgement.
- **Transcript preserves original request:** Transcript rotation keeps the first entry (the user's original request) so delegates always have full context.
- **Attribution matching tightened:** Content prefix storage increased from 100 to 200 characters with a minimum length guard to reduce false matches.
- **Empty transcript caching:** Failed transcript loads are cached to avoid repeated disk reads.
- **Streaming text after tool use:** Text deltas following a tool call now insert a paragraph break so they don't run into the previous content.
- **Org chart reportsTo resolution:** Node map now indexes by both id and name slug so `reportsTo` matches work regardless of which is used.
- **Background stream capture:** Stream events now accumulate text for all conversations, not just the active one. Previously, switching away from a conversation while an agent was responding would lose the entire response.
- **Agent working status colour:** Working indicators (sidebar text, chat header) use green instead of blue for clearer active/idle distinction.

---

## 0.6.0: Delegation and Search (2026-03-29)

Agent delegation, skill lifecycle, a scalable org chart, and sidebar search. Orchestrators can now route work to specialists mid-conversation, Doc can create and edit skills directly, and conversations and files are searchable from the sidebar.

### Added

- **Specialist delegation:** Orchestrators hand off conversations to specialist agents when a request matches their domain. The specialist stays active for follow-up questions. When the user asks something outside the specialist's scope, it hands back to the orchestrator, which automatically routes the request to the correct agent. No repeated questions, no dead air.
- **Platform delegation:** Orchestrators delegate platform operations (creating, editing, deleting agents and skills) to Doc. Platform delegates are transactional: complete the task and return. Specialist delegates are conversational: stay until the user moves on.
- **Skill lifecycle markers:** Doc can now create, edit, and delete skills via `RUNDOCK:SAVE_SKILL` and `RUNDOCK:DELETE_SKILL` markers, bypassing Claude Code's `.claude/` write restriction. Same marker pattern used for agents.
- **Dynamic team roster:** The orchestrator's system prompt includes a live roster of all agents and their skills. When agents or skills change mid-session, the orchestrator respawns with an updated roster.
- **Sidebar delegation preview:** The conversation list shows the currently active agent's name and icon during delegation, not the original orchestrator.
- **Org chart zoom:** +/- controls in the bottom-right corner. Zoom in enables scroll with auto-centering on the orchestrator. Window resize resets to auto-fit.
- **Org chart d3-hierarchy layout:** Replaced CSS flexbox layout with d3-hierarchy tree positioning. Supports any team size and multi-level hierarchies via the `reportsTo` frontmatter field.
- **Conversation search:** Search bar in the conversations sidebar. Matches conversation titles instantly, then searches transcript content for deeper matches. Results show a snippet with context around the match.
- **File search:** Search bar in the files sidebar. Type a filename and matching files appear as a flat list with their directory path for quick navigation.

### Changed

- **Org chart rendering:** All card dimensions, font sizes, padding, and connector positions are now computed in JavaScript at the target scale before rendering HTML. No CSS transforms. Eliminates phantom scroll space, misaligned connectors, and centering issues from the previous approach.
- **Permission mode:** Changed from `default` to `acceptEdits`. Write and Edit operations on knowledge files (markdown, YAML, JSON) no longer require manual approval. Executable file restrictions remain hard-blocked via disallowed-tools.
- **Agent marker renamed:** `RUNDOCK:CREATE_AGENT` renamed to `RUNDOCK:SAVE_AGENT` for consistency. Works for both creating new agents and updating existing ones.
- **Scaffold consolidated:** `rundock-agent-onboarding.md` and `rundock-workspace-setup.md` removed. Their capabilities are now built into `rundock-guide.md` with dedicated skill files (`rundock-workspace`, `rundock-agents`, `rundock-skills`).

### Fixed

- **Skill files couldn't be saved:** Doc couldn't write to `.claude/skills/` because Claude Code blocks Write/Edit operations on the `.claude/` directory. Fixed by adding server-side marker handling for skill files, matching the existing pattern for agent files.
- **Stale scaffold hooks:** Previous versions installed PreToolUse hooks for Write and Edit in `.claude/settings.local.json`. These are now cleaned up automatically on workspace connect.
- **Specialists naming other specialists:** A specialist would reference another specialist by name instead of handing back to the orchestrator for routing. Delegation context now instructs specialists not to name other agents.
- **Orchestrator not responding after specialist return:** Fixed with auto-continue: the server sends the user's pending request to the orchestrator when a specialist hands back.
- **Org chart breaking at scale:** Cards overlapping, connector lines misaligned, content clipped on smaller screens. Replaced entirely with d3-hierarchy coordinate layout and SVG connectors.

---

## 0.5.0: Session History (2026-03-28)

Session history on resume, idle process handling, and conversation cleanup. Previous conversations now load their full message history from Claude Code's transcripts.

### Added

- **Session history on resume:** Opening a previous conversation loads the message history from Claude Code's JSONL transcript files on disk. Messages render with faded styling and a "Previous session" divider separating history from new messages.
- **Paginated history loading:** Long conversations show a "Load earlier messages" button that loads older messages in batches of 20, with scroll position preserved.
- **Lazy conversation creation:** New conversations are only persisted to disk when the first message is sent. Navigating away from an empty conversation silently discards it.
- **Empty conversation cleanup:** On workspace load, persisted conversations with no session ID (and older than 5 minutes) are automatically removed.

### Fixed

- **Stale process thinking mode:** Idle Claude Code processes (waiting for input between turns) were reported as "active" on page reload, causing conversations to get stuck in thinking mode with a disabled input field. Processes now track idle state and are excluded from the active process list when not mid-response.

---

## 0.4.0: Permissions (2026-03-27)

Interactive mode and browser-based permission cards. Conversations now use a persistent process, and terminal commands require user approval through an in-conversation permission UI.

### Added

- **Permission cards:** When an agent needs to run a terminal command, a permission card appears in the conversation showing the command, risk level, and Allow/Deny/Always Allow buttons. Powered by Claude Code's PreToolUse hook system bridged to the browser via HTTP long-poll.
- **Permission timeout:** Cards auto-deny after 120 seconds if the user doesn't respond. Claude is told the request timed out (not denied) so it retries on the next ask.
- **Always Allow:** Session-scoped pattern matching. Click "Always Allow" on a command type and subsequent matching commands auto-approve without showing a card. Resets on page refresh.
- **Risk classification:** Commands are classified as low (ls, cat, grep), medium (npm, git), or high risk (rm, sudo, chmod). High-risk cards omit the "Always Allow" option.

### Changed

- **Interactive mode (Deliverable A):** Claude Code processes now stay alive between messages. Follow-up messages push to stdin instead of spawning new processes. Faster response times and proper conversation continuity.
- **Permission model:** Bash commands are no longer silently blocked by `--disallowed-tools`. They go through the permission card UI so the user decides. Executable file restrictions (Write/Edit on .js, .py, .sh, etc.) remain hard-blocked.
- **Allowed tools:** Write and Edit added to allowed-tools for knowledge files. Disallowed-tools still blocks executable file extensions.
- **System prompt:** Updated to encourage agents to use Bash when appropriate and let the user decide via permission cards, rather than self-censoring.
- **Legacy rollback:** Set `RUNDOCK_LEGACY_SPAWN=1` to revert to the previous one-process-per-message model.

### Technical

- `scripts/permission-hook.js`: PreToolUse hook script that bridges Claude Code to Rundock's browser UI via `POST /api/permission-request`.
- `POST /api/permission-request`: HTTP endpoint that holds the connection open until the user clicks Allow/Deny or the 120s timeout fires.
- Workspace scaffold writes `.claude/settings.local.json` with hook configuration on first open.
- Spawn env passes `RUNDOCK_PORT` and `RUNDOCK_CONVO_ID` to child processes for hook routing.

---

## 0.3.0: Resilience (2026-03-25)

Reconnect recovery, safety guardrails, and agent quality enforcement. Rundock now handles disconnects gracefully, restricts what agents can do, and ensures consistent output formatting across all workspaces.

### Added

- **WebSocket reconnect recovery:** Close the tab mid-conversation and reopen. Response text is preserved, streaming resumes, and the thinking indicator restores correctly.
- **Session persistence:** Conversations survive page reloads. Metadata (title, agent, session ID) stored in `.rundock/` per workspace. Previous sessions appear in a collapsible sidebar section and resume on click.
- **Workspace analysis:** Seven-signal scan (identity, skills, integrations, folder structure, user profile, hooks, existing agents) runs before onboarding. Doc receives structured data instead of guessing.
- **Agent creation via markers:** Agents are created through `RUNDOCK:CREATE_AGENT` markers in chat responses. Supports detection of raw YAML frontmatter as fallback. Org chart and skills update automatically.
- **Agent deletion:** Remove agents from the profile card. Confirmation required. File deleted from `.claude/agents/`.
- **Permission UX:** Risk-tiered permission cards (low/medium/high) with allow, always-allow, and deny actions. Designed and styled. Now fully functional in 0.4.0 via PreToolUse hooks.
- **File type restrictions:** Agents cannot write executable code (.js, .ts, .py, .sh, etc.) or run destructive commands (rm, sudo, chmod). Rundock is designed for knowledge work.
- **System prompt injection:** All agents receive formatting rules (no em dashes, UK spelling) and platform context via `--append-system-prompt`.
- **File tree auto-refresh:** File tree updates automatically when agents create or modify files, both mid-response and on completion.
- **Managed scaffold sync:** Rundock-owned files (Doc agent, platform skills) sync from `scaffold/` on every workspace open. User files are never touched.
- **Hook muting:** Sound hooks in workspace settings are automatically wrapped with a `$RUNDOCK` guard so they only fire in terminal, not in the browser.
- **Nav tooltips:** Delayed, styled tooltips on nav rail icons replace browser-native title attributes.

### Changed

- **Orchestrator identity:** The `--agent` flag is now correctly passed for orchestrator agents. Previously, the ID remapping to 'default' caused the orchestrator to lose its identity.
- **Doc rewrite:** Complete overhaul of the platform guide. Two-beat onboarding flow (propose team, then create agents). Quality rules for agent creation: no skill overlap, character-style names, rich instructions, formatting enforcement.
- **Org chart responsive scaling:** Cards scale down on smaller screens via CSS transform. Breathing room added to prevent edge clipping.
- **Routine permissions:** Changed from `bypassPermissions` to `dangerously-skip-permissions` flag for unattended routine execution.
- **Disconnect buffer:** Messages sent while no client is connected are buffered and delivered on reconnect. Stream events are filtered (covered by response text snapshot); result and system messages are preserved.

### Fixed

- **Org chart connector line:** Vertical trunk line between orchestrator and specialists now renders correctly. Handles odd and even specialist counts.
- **Thinking bubble mid-response:** Thinking indicator reappears when an agent makes tool calls partway through a response, instead of disappearing permanently.
- **Thinking bubble on reconnect:** No longer shows a stuck thinking indicator when the process has already completed while disconnected.
- **Workspace picker dismissal:** Selecting the current workspace no longer keeps the picker visible.
- **Stuck input after response:** `finishProcessing` now always runs even if response handling throws an error. The message input can no longer get permanently locked.
- **Previous conversation promotion:** Resuming a conversation from a previous session moves it out of the "Previous" section immediately.
- **Em dash enforcement:** Agent source files cleaned of em dashes. System prompt rule strengthened with explicit wrong/right examples. Doc's quality rules now require clean formatting in generated agent files.

---

## 0.2.0: Doc (2026-03-24)

The platform guide, starter prompts, and workspace scaffolding. Doc helps users set up workspaces and create agent teams.

### Added

- **Doc agent:** New workspaces automatically get a platform guide agent with workspace setup and agent onboarding skills.
- **Starter prompts:** Agents can define `prompts` in frontmatter. Clickable prompt pills appear when starting a conversation.
- **Conversation routing:** New conversations auto-start with the orchestrator, Doc (empty workspace), or show an agent picker.
- **Skills on profiles:** Agent profile cards show assigned skills with navigation to the Skills tab.
- **Workspace structure guidance:** Workspace Setup skill suggests PARA, Functional, or Minimal folder structures.

### Fixed

- **Avatar visibility:** Inset shadow border prevents colour-on-background blending in both themes.
- **Frontmatter parsing:** Quote stripping for YAML values, prompt extraction from final frontmatter block.
- **Workspace picker flash:** Nav rail hidden until workspace loads.

---

## 0.1.0: First light

The foundation. Agent teams, conversations, skills, and file browsing in the browser.

### Added

- **Agent team management:** Visual org chart from `.claude/agents/`. Supports orchestrator, specialist, and platform agent types with custom icons, colours, and ordering.
- **Conversations:** Chat with any agent via WebSocket bridge to Claude Code. Session continuity via `--resume`. Independent concurrent conversations.
- **Skills browser:** Discovers skills from `.claude/skills/` and `System/Playbooks/`. Dynamic agent-to-skill mapping via body text matching.
- **File browser:** Workspace file tree with markdown preview (wikilinks, callouts, highlights, tags) and raw edit mode with auto-save.
- **Agent profiles:** Capabilities, routines with schedules, model info, assigned skills, collapsible instructions.
- **Routines:** Server-side scheduler for daily and weekly agent tasks parsed from frontmatter.
- **Workspace picker:** Auto-discovers workspaces from common locations. Create new workspaces from the UI. Remembers recent selections.
- **Dark and light themes:** Toggle in nav rail with localStorage persistence.
- **Empty state onboarding:** Contextual empty states with calls to action across all tabs.
