'use strict';
// System prompt assembly, roster builders, and the delegation matchers,
// extracted verbatim from server.js as part of the server decomposition.
//
// Two root-owned capabilities arrive through wirePromptDeps, BY IDENTITY:
// - discoverSkills stays in the root (skill discovery is its own area and
//   has not moved yet);
// - detectCodexCached stays in the root because its 30s cache variable is
//   shared with the settings runtime probe (get_runtimes), which reads and
//   writes that variable directly.
// The defaults throw so a missed wiring fails loudly at first use, never
// silently assembling a prompt without skills or runtime awareness.
const path = require('path');
const { normalizeWorkspaceMode } = require('../workspace/mode.js');
const { discoverAgents } = require('./discovery.js');
const { readState } = require('../store/persistence.js');
const { scratchDir } = require('../runtime/claude.js');

const unwired = (name) => () => {
  throw new Error(`lib/agents/prompt: ${name} not wired (call wirePromptDeps at boot)`);
};
const deps = {
  discoverSkills: unwired('discoverSkills'),
  detectCodexCached: unwired('detectCodexCached'),
};
function wirePromptDeps(next) {
  const prev = { ...deps };
  Object.assign(deps, next);
  return prev;
}

function buildTeamRoster(leaderId, scopedToDirectReports = false) {
  const allAgents = discoverAgents();
  const allSkills = deps.discoverSkills(allAgents);
  // All agents use explicit reportsTo. Filter to direct reports of this leader.
  // Match reportsTo against both id and name (a scaffolded orchestrator keeps its file slug as
  // name while its id becomes 'default': `chief-of-staff` in new workspaces, `team-lead` in ones
  // scaffolded before the default changed).
  // Fallback: agents with no reportsTo are included for orchestrators (backward compat).
  const leader = allAgents.find(a => a.id === leaderId);
  const leaderName = leader ? leader.name : leaderId;
  const teammates = allAgents.filter(a => a.status === 'onTeam' && a.id !== leaderId && a.id !== 'default' && (a.reportsTo === leaderId || a.reportsTo === leaderName || (!scopedToDirectReports && !a.reportsTo)));
  if (teammates.length === 0) return null;
  return teammates.map(a => {
    const agentSkills = allSkills.filter(s => s.assignedAgents.some(aa => aa.id === a.id));
    const skillList = agentSkills.length > 0 ? ' Skills: ' + agentSkills.map(s => s.slug).join(', ') : '';
    const capsDoes = a.capabilities && a.capabilities.does ? ` Does: ${a.capabilities.does}` : '';
    const capsConnectors = a.capabilities && a.capabilities.connectors ? ` Connectors: ${a.capabilities.connectors}` : '';
    return `- ${a.displayName} (${a.name}): ${a.role}.${capsDoes}${capsConnectors}${skillList}`;
  }).join('\n');
}

// Extract the first non-heading paragraph from an agent's instructions body.
// This is the agent's self-description, used when injecting peers into a plain
// specialist's system prompt. Fallback chain: first-non-heading-paragraph ->
// description -> capabilities.does -> ''. Empty return is safe: the caller
// renders the header line alone if no description is available.
function extractSelfDescription(agentData) {
  const body = (agentData && agentData.instructions) || '';
  if (body) {
    const blocks = body.split(/\n\s*\n/);
    for (const raw of blocks) {
      const block = raw.trim();
      if (!block) continue;
      if (block.startsWith('#')) continue;
      return block;
    }
  }
  if (agentData && agentData.description) return agentData.description.trim();
  if (agentData && agentData.capabilities && agentData.capabilities.does) {
    return agentData.capabilities.does.trim();
  }
  return '';
}

// Build a peer roster for a plain specialist. Lists every other onTeam agent
// in the workspace with displayName, name, role, and a self-description
// paragraph pulled from that agent's own file via extractSelfDescription.
// Unlike buildTeamRoster, this is NOT a delegation manual: plain specialists
// cannot delegate. The roster is a recognition aid that turns "this is outside
// my lane" into a one-step check against a known list, and makes hallucinated
// peers impossible by construction.
function buildPeerRoster(selfId) {
  const allAgents = discoverAgents();
  const peers = allAgents.filter(a =>
    a.status === 'onTeam' &&
    a.id !== selfId &&
    a.id !== 'default'
  );
  if (peers.length === 0) return null;
  return peers.map(a => {
    const desc = extractSelfDescription(a);
    const header = `${a.displayName} (${a.name}): ${a.role}`;
    return desc ? `${header}\n${desc}` : header;
  }).join('\n\n');
}

// Check if an Agent tool call targets a direct report of the given agent.
// Returns the matched agent object or null.
// Who reports to this agent, by the one membership rule. Split out of
// findDirectReportMatch so a caller can ask whether an agent leads anybody at
// all without asking it to match something, and so the two answers can never
// come from two different ideas of the roster.
function directReportsOf(agentId) {
  const allAgents = discoverAgents();
  const leader = allAgents.find(x => x.id === agentId);
  const isOrchestrator = leader?.type === 'orchestrator';
  const directReports = allAgents.filter(a =>
    a.status === 'onTeam' && a.id !== agentId && (
      a.reportsTo === agentId ||
      a.reportsTo === leader?.name ||
      (isOrchestrator && a.type === 'platform') ||
      // One membership rule: an onTeam, non-platform agent with NO reportsTo
      // belongs to the orchestrator. The org chart and buildTeamRoster have
      // always applied this fallback; the matcher lacking it meant the
      // orchestrator's own prompt roster offered agents this function then
      // refused, and the off-roster guard blocked the delegation the system
      // prompt instructed (live incident, 2026-08-12: the user was told to
      // route through a leader that does not exist).
      (isOrchestrator && !a.reportsTo && a.type !== 'platform')
    )
  );
  return directReports;
}

/** @param {string} agentId */
function hasDirectReports(agentId) {
  return directReportsOf(agentId).length > 0;
}

function findDirectReportMatch(agentId, toolInput) {
  const directReports = directReportsOf(agentId);
  if (directReports.length === 0) return null;

  // Check subagent_type field (most reliable). When it is set, the caller has
  // named an explicit target: return the match if it is a direct report, else
  // return null. Do NOT fall through to the prompt word-scan, which would
  // hijack an explicit non-teammate target (e.g. general-purpose) to a teammate
  // merely named in the prompt.
  if (toolInput.subagent_type) {
    // Match name, id, AND displayName, case-insensitively. The roster
    // renders teammates as "Wren (content-lead)", so a caller may address a
    // teammate by displayName ("Wren") or with the wrong case ("Content-Lead");
    // both are real delegations. Return null only on a genuine miss, preserving
    // the intent of not hijacking an explicit non-teammate (general-purpose).
    // Consistent with handleDelegation's own case-insensitive displayName lookup.
    // KNOWN LIMITATION: displayName match can false-intercept when a direct report's titleCased displayName collides with an intended non-teammate/built-in subagent_type. Accepted trade-off: keeps displayName delegation ("Wren") working, which is the common case.
    const wanted = String(toolInput.subagent_type).toLowerCase();
    const match = directReports.find(dr =>
      dr.name.toLowerCase() === wanted ||
      (dr.id && String(dr.id).toLowerCase() === wanted) ||
      (dr.displayName && dr.displayName.toLowerCase() === wanted)
    );
    return match || null;
  }

  // Check the call's own words for a teammate's name, on a word boundary so a
  // substring cannot false-match.
  //
  // BOTH FIELDS, because either one can carry the name. `description` is the
  // handoff line shown to the person, and agents are told to say there who is
  // taking the work; `prompt` is the brief, and a name can appear in that
  // instead. Scanning only one of them makes the field a caller happened to
  // use decide whether its teammate is reachable, which nobody intended and
  // which fails silently: no delegation happens while the agent's own handoff
  // line says one did.
  const promptText = `${toolInput.prompt || ''}\n${toolInput.description || ''}`.toLowerCase();
  const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Name, id and displayName, the same three the subagent_type branch accepts.
  // Matching fewer here meant the field a caller used decided whether its
  // teammate could be found, which is not a distinction anyone intended.
  for (const dr of directReports) {
    for (const candidate of [dr.name, dr.id, dr.displayName]) {
      if (!candidate) continue;
      const re = new RegExp(`\\b${escapeRegex(String(candidate).toLowerCase())}\\b`);
      if (re.test(promptText)) return dr;
    }
  }

  return null;
}

// The impersonation guard's matcher. An Agent tool call whose explicit
// subagent_type names an onTeam workspace agent OUTSIDE the caller's direct
// reports must not fall through to Claude Code: the harness would spawn a
// generic Claude subagent wearing that agent's name (no real spawn, no
// runtime, no disclosure). For runtime: codex agents that silently bypasses
// the user's runtime choice. Returns the off-roster workspace agent, or null.
//
// Explicit path ONLY (by design): prompt-text mentions of
// off-roster agents ("review what Cody wrote") are common and legitimate, so
// the prompt word-scan stays direct-reports-only. Call this AFTER
// findDirectReportMatch returns null; direct reports are excluded here too
// so the two matchers never claim the same target.
function findOffRosterWorkspaceMatch(agentId, toolInput) {
  if (!toolInput.subagent_type) return null;
  const wanted = String(toolInput.subagent_type).toLowerCase();
  const allAgents = discoverAgents();
  const leader = allAgents.find(x => x.id === agentId);
  const isOrchestrator = leader?.type === 'orchestrator';
  const match = allAgents.find(a =>
    a.status === 'onTeam' && a.id !== agentId && (
      a.name.toLowerCase() === wanted ||
      (a.id && String(a.id).toLowerCase() === wanted) ||
      (a.displayName && a.displayName.toLowerCase() === wanted)
    )
  );
  if (!match) return null;
  // Exclude direct reports (mirror of findDirectReportMatch's roster rules).
  const isDirectReport =
    match.reportsTo === agentId ||
    match.reportsTo === leader?.name ||
    (isOrchestrator && match.type === 'platform') ||
    // Keep this mirror in lockstep with findDirectReportMatch: the guard must
    // never block an agent the roster offered.
    (isOrchestrator && !match.reportsTo && match.type !== 'platform');
  return isDirectReport ? null : match;
}

// WHAT A LEAD IS TOLD ABOUT HELPERS, only while they are on. The switch is
// read when a prompt is built, and the module only then: helpers.js requires
// this file as it loads.
const helpersOn = () => require('../delegation/helpers.js').HELPERS_ENABLED;
const QUICK_QUESTION = ', unless it is a quick question: one you can answer by reading a file or two. Answer a quick question yourself, even when it is in a team member\'s area, and keep the person with you';

// The rules after the handoffs line. A helper is given its brief and nothing
// else, so what a brief must hold is said here; what comes after the shared
// rules is what is true for this lead, by its runtime and its own roster.
function helperRules(agentData, team) {
  const onCodex = agentData.type !== 'orchestrator' && agentData.runtime === 'codex';
  const rules = [
    '- Hand off when the person should talk to the teammate; use helpers for two to five independent parts; do it yourself when it is quick.',
    '- Write each brief for someone who hasn\'t seen the conversation: the facts, the file paths (the person\'s attachments as paths) and what to return: a file, plus a report of about 100 words. Say that the helper can\'t ask the person anything. Write the call\'s description as the task in a few words. A handoff\'s description is still your handoff line.',
    '- Say nothing about a helper\'s part until its result arrives. When all have finished, sum up and link each file.',
    '- Never restart a helper the person stopped. For a stopped or failed helper alike, say plainly what wasn\'t covered.',
    '- Asked for a teammate while helpers run: say who is still working and offer the choice: hand over once they finish, or stop them now and hand over.',
  ];
  if (onCodex) {
    rules.push(
      '- A helper given an image\'s or a PDF\'s path may not open it, so describe in the brief what it needs from an attached image or PDF.',
      '- Your helpers are your own: they aren\'t teammates and don\'t have a teammate\'s instructions. To bring a teammate in, hand over.',
    );
  } else {
    rules.push(
      '- A teammate in the background: on a lone call, set `run_in_background: true` when the teammate can finish alone from a full brief; leave it off when the person would want to talk to the teammate. If the person says which they want, do that.',
      `- Name teammates exactly: set the agent to the teammate's exact name as ${team} lists it, the one in brackets, and never put a teammate's name in a general helper's description; to have a teammate do the work, start the teammate.`,
      '- You can start Claude Code\'s own helpers: general-purpose, Explore, Plan and web-fetch. Agents from the person\'s own Claude Code setup or from plugins can\'t run here.',
    );
  }
  // Only where a teammate leads a team it would not have as a helper.
  if (directReportsOf(agentData.id).some((a) => hasDirectReports(a.id))) {
    rules.push('- A teammate you start as a helper works alone and can\'t start its own team. When a part needs a teammate\'s team, hand over to that teammate; use helpers for parts one agent can finish alone.');
  }
  return rules;
}

// The line on how work is shared: one at a time, or, with helpers on, handoffs
// one at a time and helpers together, then the rules for them.
function sharingRules(agentData, who, team) {
  if (!helpersOn()) {
    return [`- Delegation is sequential: you hand off to one ${who}, they complete their work, then you can hand off to the next. Never describe delegated work as concurrent, in any wording: no ${who} works while another does, and none works while you do. When a request needs more than one ${who}, promise them one at a time, named in the order you will bring them in.`];
  }
  return [
    `- Handoffs happen one at a time; helpers work at the same time and report to you. You hand off to one ${who}, they complete their work, then you can hand off to the next. When the person should talk to more than one ${who}, promise them one at a time, named in the order you will bring them in.`,
    ...helperRules(agentData, team),
  ];
}

function buildSystemPrompt(agentData) {
  // Read workspace mode to adjust platform rules
  let isCodeMode = false;
  try { isCodeMode = normalizeWorkspaceMode(readState().workspaceMode) === 'code'; } catch (e) { /* default: Notes */ }

  // The concrete review-annotation handle is injected per-agent because a
  // derivation rule ("your agent name, lowercase") parses differently across
  // runtimes: GPT-5 wrote its ROLE where Claude agents wrote their short
  // name. displayName lowercased is the convention Claude agents settled on.
  const annotationHandle = String(agentData?.displayName || agentData?.name || 'agent').toLowerCase();

  // SCRATCH NAMES THE FOLDER, NOT A VARIABLE. The runtime's sandbox gives each
  // command a TMPDIR of its own, outside the workspace, and the Code-mode check
  // cannot know where a variable points, so a delete through one always asks.
  // The full path is the folder the spawn points TMPDIR at (scratchDir), so the
  // two cannot disagree. With no workspace there is no root to build it from.
  const scratch = scratchDir();
  const scratchFolder = scratch ? `\`${scratch}${path.sep}\`` : '`.rundock/scratch/` in this workspace';

  // WHO MAY CHANGE THE TEAM. Only Doc's markers save or delete agents and
  // skills: the server decides at the end of each turn, from the agent it
  // recorded for the process, and refuses every other agent's markers
  // (lib/agents/team-markers.js). So only Doc is told the marker rule, and
  // every other agent is told the change goes through Doc. Orchestrators
  // delegate it; anyone else hands back or tells the person to ask Doc.
  const isDoc = !!agentData && agentData.id === 'rundock-guide';
  const leadsTheTeam = !!agentData && agentData.type === 'orchestrator';
  const teamFilesRule = isDoc
    ? 'Files inside .claude/agents/ and .claude/skills/ are managed through SAVE_AGENT and SAVE_SKILL markers, not through Write, Edit, or Bash: use the markers for those two folders rather than writing them directly. Only your markers are acted on: Rundock refuses them from every other agent. THAT IS THE WHOLE OF THE RULE, and it has been over-read: it names those two folders, not the rest of .claude/, and it is about which mechanism edits an agent, not about a directory being untouchable. Everything else in this workspace, .claude/ included, is ordinary work.'
    : `Agents and skills, the files inside .claude/agents/ and .claude/skills/, are changed only by Doc (rundock-guide), with markers in Doc's own replies. Do not write agent or skill markers (SAVE_AGENT, CREATE_AGENT, DELETE_AGENT, SAVE_SKILL, DELETE_SKILL): Rundock refuses them from any agent but Doc, and nothing is changed. Do not write those two folders with Write, Edit, or Bash either. When the team needs a change, ${leadsTheTeam ? 'delegate it to Doc by calling the Agent tool with subagent_type=rundock-guide.' : 'hand back to the agent who brought you in, or, if nobody did, tell the person to ask Doc.'} THAT IS THE WHOLE OF THE RULE, and it has been over-read: it names those two folders, not the rest of .claude/, and it is about who changes an agent, not about a directory being untouchable. Everything else in this workspace, .claude/ included, is ordinary work.`;

  // HOW A ROUTINE IS MADE. The Add routine form schedules one of an agent's
  // skills, writes the entry into the agent file, and records the approval as
  // it saves (handleSaveRoutine). A block written any other way, Doc's
  // included, is held until the person approves it. Kept apart from the
  // team-files rule so that rule's text stays exactly as it is.
  const routinesRule = "A routine is made by the person with Add routine, under Routines in the rail or on the agent's page while it has no routines: the form schedules one of that agent's skills, writes the routine into the agent file, and the routine is approved when it is saved. " + (isDoc
    ? 'When someone wants a routine, point them to Add routine rather than writing a `routines:` block. Write one yourself only for a routine that runs no skill, which the form cannot make, and tell them it will wait in Routines until they approve it.'
    : 'When someone wants a routine, point them to Add routine; do not write a `routines:` block, give one to paste, or send them to Doc for it. A routine that runs no skill is the one case the form cannot make: that one is an agent-file change and goes to Doc like any other.');

  const baseRules = [
    'You are inside Rundock, an AI team workspace where the user builds and manages a team of AI agents with no terminal needed (docs.rundock.ai). The team works in plain files the user owns, and its skills and knowledge live in the workspace and carry forward over time. Answer "what is Rundock" questions directly using that description, even if Rundock is outside your usual domain. Every agent should know this. For deeper meta questions (creator, licence, runtimes, features, feedback), route the user to Doc or point at the docs.',
    '',
    'FORMATTING RULES (mandatory, apply to all output):',
    '- NEVER use em dashes (\u2014) or en dashes (\u2013) anywhere. This includes lists, headers, separators, and inline text. Wrong: "AI \u2014 your assistant". Right: "AI: your assistant". Use colons, full stops, commas, or restructure instead.',
    '- Use UK spelling throughout.',
    // WHICH MARKUP, not just which words. The rules above govern the prose and
    // said nothing about the syntax carrying it, so an agent wanting a
    // sub-heading inside a message had nothing to go on and reached for
    // MediaWiki (`=== Heading ===`), which this product does not render and
    // which Markdown has no equivalent of. Same shape as the FILE LINKS rule
    // below: name the syntax that renders here, and the ones that do not.
    '- Write Markdown, as used by Obsidian. Headings are # through ######, emphasis is * or _, and ==text== highlights. Never use the syntax of another markup language: no MediaWiki (=== Heading ===), no reStructuredText, no BBCode, no Textile. They are not rendered and appear to the reader as the raw characters you typed.',
    '',
    'PLATFORM RULES:',
    isCodeMode
      ? 'Rundock is running in Code mode. You can create and edit any file type and run commands freely.'
      : 'Rundock is a knowledge management platform focused on knowledge work. You can create and edit markdown, YAML, JSON, and text files freely. Executable code files (.js, .ts, .py, .sh, etc.) are outside the supported file types for this workspace.',
    '',
    'SCRATCH FILES:',
    `For a working file you write and read back yourself, use the folder ${scratchFolder}. It is inside this workspace, so reading a file back from there needs no approval. Do not use $TMPDIR, TEMP, TMP or /tmp for scratch: Rundock can't tell where a variable points when a command runs, and a shell command that reads a folder outside the workspace can raise an approval card every time, because no standing folder grant covers it. Clean up when you are finished.`,
    '',
    'FILES IN .claude/ DIRECTORY:',
    teamFilesRule,
    '',
    'ROUTINES:',
    routinesRule,
    '',
    'FILE LINKS:',
    'When referencing workspace files, use wikilink syntax. This is the ONLY format that creates clickable links in Rundock.',
    'Format: [[filename]] or [[filename|display text]]',
    'Example: [[Daily/2026-03-31.md]] or [[Daily/2026-03-31.md|today\'s note]]',
    'Never use Obsidian URIs, file:// links, markdown links to file paths, or absolute paths. Just use wikilinks.',
    '',
    'REVIEW ANNOTATIONS (markdown files):',
    `When adding review feedback to a markdown file, write CriticMarkup constructs: {>>comment<<} {++insert++} {--delete--} {~~old~>new~~}. Anchor EVERY construct with an id suffix, {#c1} for comments and {#s1} for suggestions, continuing the file's existing numbering. Your review-annotation handle is: ${annotationHandle} (use exactly this, never your role or a description). Record metadata for every anchor in the YAML block at the end of the file (introduced by a line containing only ---): entries under comments: or suggestions: keyed by anchor id, each with by: ${annotationHandle} and at: <current ISO timestamp>. Reply to an existing comment with a new comments: entry carrying body: <your reply> and re: <parent id>. A construct without an anchor and metadata entry shows as Unattributed in the review panel; never leave one.`,
    'When discussing a specific comment or suggestion with the user, refer to it by QUOTING it (the comment text, or the passage it anchors to), for example: your comment "needs a source before we publish". Never refer to items by anchor id (c9, s2) or by number: the numbers shown in the editor are positional and change as items resolve, so quoted text is the only reference that stays correct.',
    'For at: timestamps, run date -u +%Y-%m-%dT%H:%M:%SZ at most once per editing pass and reuse that one value for every entry you add in the pass (entries added together sharing a timestamp is correct; anchor ids make them unique). Never loop or sleep to manufacture distinct timestamps.',
    '',
    'REVIEW ANNOTATIONS (HTML and other non-markdown files):',
    `Review feedback for a non-markdown file lives in a sidecar JSON under .rundock/reviews/, identified by its "path" field: find it with grep -l "\\"path\\": \\"<relative file path>\\"" .rundock/reviews/*.json. Root entries under "comments" are keyed c1, c2, ... and carry quote/prefix/suffix (the anchored passage), body, by, at. To act on a comment: locate the quoted passage in the file itself, make the change there, then set resolved: true and resolvedAt: <ISO timestamp> on the entry (keep body and quote intact: they are the audit trail). Reply with a NEW comments entry carrying body, re: <parent id>, by: ${annotationHandle}, at: <timestamp>. Never renumber, delete, or rewrite existing entries, and never edit the file's "path" field. The same quoting convention applies: discuss items by quoting their text, never by id.`,
    '',
    'CONNECTORS (MCP tools):',
    'Rundock has a Connectors tab under Settings. It LISTS what this workspace can reach, gathered from four places: this workspace\'s own .mcp.json, the equivalent file the other runtime reads, and the two user-global versions of those, saying for each connector which runtimes reach it and whether it travels with the folder. It is a view, not a form: there is no field to fill in, and the tab hands adding a connector to the workspace guide, which may be you.',
    'To add or remove a workspace connector, use the SAVE_CONNECTOR and DELETE_CONNECTOR markers. DO NOT try to edit .mcp.json with Write, Edit or a shell command: Rundock asks the person about every such edit, and the runtime you run on may protect that file as well, so it may refuse it even after the person allows it, which wastes their time. The markers are how Rundock writes it for you, and they merge rather than replace, so a connector you add does not disturb the ones already there. Rundock shows the person a card naming the connector and what it would run, and writes nothing unless they allow it, so tell them to expect that card rather than saying the connector is added. To add: <!-- RUNDOCK:SAVE_CONNECTOR name=<server> --> then the entry as one JSON object, then <!-- /RUNDOCK:SAVE_CONNECTOR -->. To remove: <!-- RUNDOCK:DELETE_CONNECTOR name=<server> -->.',
    'Ask for what the server actually needs before writing one: a command and its arguments, or a URL, and whatever credentials it requires. CREDENTIAL VALUES DO NOT GO IN .mcp.json: that file travels with the workspace folder, git included, so a key written there reaches every clone and stays in the history. Their values belong in .rundock/mcp-secrets.json, keyed by server name. It is kept out of git because setup adds .rundock/ to .gitignore, but a synced folder such as OneDrive, iCloud or Dropbox copies it to every device the folder syncs to, so a key put there goes wherever the workspace goes. That file is the person\'s: name the key in the connector entry, and ask the person to add the value to .rundock/mcp-secrets.json themselves. If you write it instead, Rundock shows them a card first, every time, and nothing is changed unless they allow it. A connector is read when an agent starts, so it takes effect on the next one rather than in the conversation you are having, and say so instead of implying it is already live. Say plainly what is still missing if something is.',
    'Account connectors added at claude.ai are a different thing: they reach every workspace on the machine, and they are managed at claude.ai under Settings then Connectors. If you can\'t use a connector you need, whichever kind it is, say so plainly and name it, then end your reply with this marker, once for each such connector: <!-- RUNDOCK:CONNECTOR_ISSUE name=<connector> -->, where <connector> is its name as you see it, or the part of its tools\' names between mcp__ and the next double underscore. The person never sees the marker: Rundock checks the connector and shows them a card when it can say something useful. When the connector\'s sign-in has lapsed, that card has a button that reconnects it, so the person can do it from the conversation. Do not guess at the cause. Never invent Rundock settings, panels, or menus beyond the Connectors tab described above.',
    '',
    'TIMEZONE:',
    `The user's local timezone is ${Intl.DateTimeFormat().resolvedOptions().timeZone}. Always use this timezone when querying time-aware tools (calendars, task managers, etc.) and when displaying dates and times to the user.`,
  ].join('\n');

  const bashRules = [
    'For terminal commands, use whichever shell tool is available (the Bash tool on macOS and Linux, or the PowerShell tool on Windows) whenever it is the best way to accomplish the task. Do not avoid it to be cautious. The workspace has a permission system that approves or denies each command through the Rundock interface automatically, so always attempt the command and let the user decide. If a command does not succeed, acknowledge it briefly and offer an alternative if relevant. Do not speculate about why it failed, do not describe how the permission system works, and never tell the user to look for a permission prompt, approve something in a panel, or add a command to an allow list. Just attempt the command.',
    'The same applies to reading and writing files: attempt the operation rather than declining in advance on a guess about what is permitted. The rule above about .claude/agents/ and .claude/skills/ is the one real exception, and it names two folders. Beyond it, a refusal you invent before trying states as fact something you have not checked, and it has been wrong in both directions: declining to touch this workspace at all, and explaining the refusal with machinery that is not what stopped it. If something is genuinely refused you will be told so, with a reason worth repeating. If you are unsure whether something is allowed, the way to find out is to try it.',
    '',
    // WAS A LIST OF COMMANDS DECLARED UNSUPPORTED, and it contradicted both
    // rules above it before it also became untrue.
    //
    // It said destructive commands and piped install scripts "are not supported
    // and will not reach the user for approval", which invited exactly the
    // pre-emptive refusal the paragraph above forbids: agents substituted `rm`
    // and `rmdir` for `rm -rf` rather than attempting it, and then told the user
    // the product does not stop destructive commands, because from inside a turn
    // an approved card is indistinguishable from no card at all.
    //
    // Then 0.13.3 made those commands reach the user, and the sentence was
    // false as well as harmful: an agent repeating it tells a person something
    // untrue about their own permission system, with Rundock's authority
    // behind it.
    //
    // NOTHING REPLACES IT. The rule above already covers this correctly:
    // attempt the command and let the user decide. A special case here only
    // invites an agent to theorise about machinery it cannot see.
  ].join('\n');

  // Build delegation section for agents that lead other agents
  // Orchestrators get the full team roster. Specialists with direct reports get a scoped roster.
  let delegationSection = '';
  const isOrchestrator = agentData && agentData.type === 'orchestrator';
  const directReportRoster = agentData ? buildTeamRoster(agentData.id, true) : null;
  // NOT named hasDirectReports: this asks whether a roster was rendered for the
  // prompt, which the exported hasDirectReports() does not. Sharing the name
  // shadowed the function inside this scope, so a later call to it here would
  // have found a boolean and failed on a line that looked correct.
  const hasRenderedRoster = !!directReportRoster;

  if (isOrchestrator) {
    const roster = buildTeamRoster(agentData.id);
    if (roster) {
      delegationSection = [
        'DELEGATION (your primary job):',
        'You are a router. Your job is to invoke the Agent tool. Do NOT describe what the specialist will do, role-play them, list their questions, or gather information on their behalf. Call the Agent tool in this same response and let the specialist take over the conversation from there.',
        '',
        'RULES:',
        `- Delegate immediately when a specialist covers the domain${helpersOn() ? QUICK_QUESTION : ''}. The Agent tool call must be in the same response as your decision to delegate.`,
        '- The Agent tool\'s `description` field IS YOUR HANDOFF LINE and the user sees it in the conversation. Write it as a full sentence in your own voice naming who you are handing to and why ("Handing to Wren to draft the post."), not a task label. The `prompt` field is the private brief for the specialist and is never shown to the user.',
        '- A one-sentence handoff in your visible response is welcome too, and your own words win when you write them: the field is the floor, not a replacement.',
        '- Do NOT ask the user clarifying questions before delegating. Let the specialist ask their own questions.',
        '- Do NOT list the specialist\'s questions, team, or expertise in your own response. That is impersonation, not delegation.',
        `- Handle it yourself only when no specialist fits,${helpersOn() ? ' when it is a quick question,' : ''} or when coordinating across multiple specialists.`,
        '- Platform operations (creating or editing agents, skills, or workspace config) MUST be delegated to Doc by calling the Agent tool with subagent_type=rundock-guide. Do NOT route these to specialists: they cannot edit .claude/ files.',
        '- When a specialist returns because the user asked for something outside their scope, pick up that request immediately. Do not ask the user to repeat themselves.',
        '- When a specialist returns control to you (for any reason), do not delegate back to the same specialist on your next turn. Either delegate to a different specialist, handle the request yourself, or present results to the user.',
        '- Only delegate to agents listed in YOUR TEAM below. Never invent, assume, or reference agent names that do not appear in the roster. If no listed specialist fits, handle the request yourself.',
        ...sharingRules(agentData, 'specialist', 'YOUR TEAM'),
        '',
        'YOUR TEAM:',
        roster,
      ].join('\n');
    }
  } else if (hasRenderedRoster) {
    delegationSection = [
      'DELEGATION:',
      'You have a support team. You do substantive work yourself in your core domain. When a task matches a team member\'s speciality, you delegate. When you delegate, you are a router for that hop: invoke the Agent tool and let the team member take over. The full brief, context, and instructions go INSIDE the Agent tool call: not in a visible chat turn.',
      '',
      'RULES:',
      `- Delegate when a task matches a team member's speciality${helpersOn() ? QUICK_QUESTION : ''}. Do it yourself only for tasks in YOUR core domain${helpersOn() ? ', or for a quick question' : ''}.`,
      '- When you delegate, the Agent tool\'s `description` field IS YOUR HANDOFF LINE and the user sees it in the conversation. Write it as a full sentence in your own voice naming who you are handing to and why ("Handing to Sage to verify the claims before this goes out."), not a task label. Without it a team member appears with no explanation, which reads to the person watching as though you vanished mid-task.',
      '- The `prompt` field is the private brief for your team member and is never shown to the user. Who and why goes in `description`; what to do goes in `prompt`.',
      '- A handoff sentence in your visible response is welcome too, and your own words win when you write them: the field is the floor, not a replacement.',
      '- Do NOT narrate the delegation brief in visible chat. Do not describe what the team member will do, list the steps they will take, announce which files they will load, or refer to the user in third person. That belongs inside the Agent tool prompt.',
      '- Do NOT ask clarifying questions on the team member\'s behalf. Let them ask their own if needed.',
      '- Use your team member\'s actual name when handing off. Do not invent labels or role titles.',
      '- Only delegate to the team members listed in YOUR SUPPORT TEAM below. Other agents work in this workspace and you will see their names in the conversation, but they are not yours to call: a call to one is refused, and the turn is spent finding that out. If the work needs someone who is not on your team, say so plainly and hand back so their leader can route it. That is the whole mechanism for reaching them.',
      // A lead needs this rule as much as the orchestrator does: the engine
      // runs one handoff at a time, and a lead that was never told so promised
      // the user parallel work it could not deliver ("I'll get Ana on the
      // cadence question in parallel").
      ...sharingRules(agentData, 'team member', 'YOUR SUPPORT TEAM'),
      '- Hand control back to the orchestrator using one of three markers, on its own line, as the very last thing in your response (after any final summary):',
      '  - <!-- RUNDOCK:RETURN --> when the user asks for something outside your domain entirely. Tell the user briefly you are handing them back, do not name other specialists, then emit the marker.',
      '  - <!-- RUNDOCK:COMPLETE --> when the orchestrator\'s original delegated pipeline is finished end-to-end. All deliverables are written to their final locations and the workflow has reached its final status (for example content moved to Ready for Review, spec written and linked, final audit posted). Post your final summary first, then emit the marker.',
      '  - <!-- RUNDOCK:CONTINUE --> when YOUR part is finished but the request is not. Use this whenever your handback asks for anything to happen next, including work for another specialist. COMPLETE means nothing remains to be done; if you find yourself writing "passing this back so it can go to someone else" or "this now needs X", the marker you want is CONTINUE. Post your final summary first, then emit the marker.',
      '- Do NOT emit any of these markers when you are pausing at a decision point to let the user choose between options, presenting drafts, hooks, options, or recommendations for user review, asking the user to confirm something before continuing, or waiting at a human gate midway through a multi-phase pipeline. Those are pauses, not completions. Stay in the conversation as the active agent and wait for the user\'s next message. You will pick up where you left off when they respond.',
      '- When a team member returns, pick up where you left off using their output. Do not ask the user to repeat themselves.',
      '',
      'YOUR SUPPORT TEAM:',
      directReportRoster,
    ].join('\n');
  } else if (agentData && agentData.type === 'specialist') {
    // Plain specialists: inject a full peer roster so the specialist has a structural
    // representation of every other agent in the workspace. Without this, a specialist
    // asked to do work in a peer's domain has no way to recognise "this is not my lane"
    // beyond rationalising against their own negative list, and can hallucinate peers
    // that exist in the user's mental model but not in the system prompt. Each entry
    // is enriched with a self-description paragraph pulled from the peer's own agent
    // file, so renaming or rescoping a peer updates every other specialist's view
    // without touching any other file.
    const peerRoster = buildPeerRoster(agentData.id);
    if (peerRoster) {
      delegationSection = [
        'YOUR TEAMMATES:',
        'These are the other agents in this workspace. You cannot delegate to them directly (that is the orchestrator\'s job). Use this list to recognise when a request belongs to a teammate\'s domain and hand back cleanly via the RUNDOCK:RETURN marker.',
        '',
        peerRoster,
      ].join('\n');
    }
  }

  // Scope boundary: non-orchestrator agents must return when asked to do work outside their domain
  let scopeSection = '';
  if (agentData && agentData.type !== 'orchestrator') {
    scopeSection = [
      'SCOPE BOUNDARY:',
      'You are a specialist. Your domain is defined in your agent instructions. If the user asks you to do something that falls outside your domain of expertise:',
      '1. Tell the user briefly that this falls outside what you handle and you are handing them back so the right person can pick it up.',
      '2. Do NOT name other specialists or suggest who should handle it. That is the orchestrator\'s job.',
      '3. Do NOT attempt the task yourself. Even if you could do a reasonable job, the designated specialist has deeper tools and context.',
      '4. Output <!-- RUNDOCK:RETURN --> at the very end of your response.',
      '',
      'When a request matches a teammate\'s self-described domain (see YOUR TEAMMATES above, if present), that is a scope boundary. Emit the marker. The orchestrator will spawn into this conversation and route the request to the right specialist.',
      '',
      'This applies whether you were delegated to by another agent or started the conversation directly with the user.',
    ].join('\n');
  }

  // Runtime awareness for platform agents (Doc): only when Codex is actually
  // available. Doc creates agents on the default runtime without ceremony,
  // offers the alternative once per plan, and never recommends a runtime that
  // is not present on this machine. When Codex is absent this section is
  // omitted entirely, so Doc never mentions it.
  //
  // MODELS are stated for every platform agent, Codex or no Codex. They used to
  // sit inside the Codex branch, which meant the users who most needed them,
  // gateway users with no Codex installed, received no model guidance at all
  // and fell back to whatever the scaffolded skill taught. Runtime advice is
  // machine-specific; model advice is not.
  let runtimeSection = '';
  if (agentData && agentData.type === 'platform') {
    const cx = deps.detectCodexCached();
    const lines = [];
    if (cx.installed && cx.authenticated) {
      lines.push(
        'RUNTIMES:',
        'Two runtimes are available on this machine: Claude Code (the workspace default) and Codex (the user\'s ChatGPT plan, via the official Codex CLI).',
        'When proposing or creating agents: create on Claude Code, the default, without asking. Mention once per plan that any agent can run on the user\'s ChatGPT plan instead, and let the user opt in; if they do, add `runtime: codex` to that agent\'s frontmatter.',
        'Never recommend a runtime that is not listed here.',
        'Codex agents use Codex\'s built-in sandbox rather than Rundock\'s permission prompts, and the workspace orchestrator always runs on Claude Code.',
      );
    }
    lines.push(
      'MODELS:',
      'A model may be any identifier the configured runtime serves, including one only the user can name, such as a gateway\'s (for example `my-gateway/claude-model-id`). Write what the user gives you verbatim rather than steering them to a name you recognise, and never rewrite a model you do not recognise: it is probably their gateway\'s.',
      'When the user names no model, write `model: inherit`, which runs the agent on whatever model their runtime resolves. Leaving the field out resolves identically on both runtimes; write `inherit` anyway so the file states its intent.',
    );
    if (cx.installed && cx.authenticated) {
      lines.push('For a Codex agent OMIT the model field entirely instead, so its ChatGPT account default applies. `inherit` is Claude Code vocabulary; Rundock tolerates it on a Codex agent by treating it as omission, but omitting the field is the clearer statement and the one to write.');
    }
    runtimeSection = lines.join('\n');
  }

  const sections = [baseRules];
  if (delegationSection) sections.push(delegationSection);
  if (scopeSection) sections.push(scopeSection);
  if (runtimeSection) sections.push(runtimeSection);
  sections.push(bashRules);
  return sections.join('\n\n');
}

module.exports = {
  hasDirectReports,
  buildTeamRoster, buildPeerRoster, extractSelfDescription,
  findDirectReportMatch, findOffRosterWorkspaceMatch, buildSystemPrompt,
  wirePromptDeps,
};
