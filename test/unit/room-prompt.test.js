'use strict';
// WHAT A LEAD IS TOLD ONCE IT CAN START HELPERS.
//
// Both delegation sections say what is then true: a quick question is answered
// rather than handed over, handoffs happen one at a time while helpers work at
// the same time, and what a helper's brief must hold. The rest follows the
// lead: its runtime, and whether a teammate of its own leads anyone.
//
// Built through the prompt module alone, never the server, so it writes
// nothing into the checkout: the only folder it makes is a temporary
// workspace, removed when the process ends.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');

const config = require('../../lib/config.js');
const prompt = require('../../lib/agents/prompt.js');
const { discoverAgents, invalidateAgentCache } = require('../../lib/agents/discovery.js');
const helpers = require('../../lib/delegation/helpers.js');
const { makeWorkspace, agentFile } = require('../helpers/workspace.js');

// Cos routes for everyone. Ash, Wren and Fern report to Cos; Sky reports to
// Ash, Rowan to Wren and Reed to Fern, so Sky, Rowan and Reed lead nobody.
const TEAM = {
  cos: agentFile({ name: 'cos', displayName: 'Cos', type: 'orchestrator', role: 'Router', order: 0 }),
  ash: agentFile({ name: 'ash', displayName: 'Ash', role: 'Writing', order: 1, reportsTo: 'cos' }),
  sky: agentFile({ name: 'sky', displayName: 'Sky', role: 'Editing', order: 2, reportsTo: 'ash' }),
  wren: agentFile({ name: 'wren', displayName: 'Wren', role: 'Lead', order: 3, reportsTo: 'cos' }),
  'example-research-lead': agentFile({ name: 'example-research-lead', displayName: 'Rowan', role: 'Research', order: 4, reportsTo: 'wren' }),
  fern: agentFile({ name: 'fern', displayName: 'Fern', role: 'Lead', order: 5, reportsTo: 'cos', runtime: 'codex' }),
  reed: agentFile({ name: 'reed', displayName: 'Reed', role: 'Numbers', order: 6, reportsTo: 'fern' }),
};

// The roster is kept for a moment, so a team just opened is read afresh.
function openTeam(agents) {
  config.setWorkspace(makeWorkspace({ agents, seenBefore: false }));
  invalidateAgentCache();
}
const prev = {};
before(() => {
  prev.on = helpers.HELPERS_ENABLED;
  prev.deps = prompt.wirePromptDeps({ discoverSkills: () => [], detectCodexCached: () => ({ installed: false, authenticated: false }) });
  openTeam(TEAM);
});
after(() => {
  helpers.HELPERS_ENABLED = prev.on;
  prompt.wirePromptDeps(prev.deps);
  config.setWorkspace(null);
});

function built(id, on = true) {
  const agent = discoverAgents().find((a) => a.displayName === id);
  assert.ok(agent, `${id} is in the workspace`);
  helpers.HELPERS_ENABLED = on;
  return { agent, lines: prompt.buildSystemPrompt(agent).split('\n') };
}
const lines = (id, on) => built(id, on).lines;
// The one line of a prompt that begins with these words.
function rule(id, start, on) {
  const found = lines(id, on).filter((l) => l.startsWith(start));
  assert.strictEqual(found.length, 1, `${id}: one line begins "${start}"`);
  return found[0];
}
// Said once, whole, in a rule of its delegation section.
function says(id, text) {
  const found = lines(id).filter((l) => l.startsWith('- ') && l.includes(text));
  assert.strictEqual(found.length, 1, `${id} is told once: ${text}`);
}
function saysNothingOf(id, text) {
  assert.ok(!lines(id).some((l) => l.includes(text)), `${id} is not told: ${text}`);
}

const QUICK = "unless it is a quick question: one you can answer by reading a file or two. Answer a quick question yourself, even when it is in a team member's area, and keep the person with you.";
const CLAUDE_HELPERS = "You can start Claude Code's own helpers: general-purpose, Explore, Plan and web-fetch. Agents from the person's own Claude Code setup or from plugins can't run here.";
const BACKGROUND = 'on a lone call, set `run_in_background: true` when the teammate can finish alone from a full brief; leave it off when the person would want to talk to the teammate. If the person says which they want, do that.';
const ALONE = "A teammate you start as a helper works alone and can't start its own team. When a part needs a teammate's team, hand over to that teammate; use helpers for parts one agent can finish alone.";
const CODEX_FILES = "A helper given an image's or a PDF's path may not open it, so describe in the brief what it needs from an attached image or PDF.";
const CODEX_OWN = "Your helpers are your own: they aren't teammates and don't have a teammate's instructions. To bring a teammate in, hand over.";
const LEADS = ['Cos', 'Wren', 'Fern'];
const PEOPLE = [['Cos', 'specialist'], ['Wren', 'team member'], ['Fern', 'team member']];

describe('both delegation sections', () => {
  test('the first rule keeps a quick question with the lead', () => {
    assert.strictEqual(rule('Cos', '- Delegate immediately when a specialist covers the domain'),
      `- Delegate immediately when a specialist covers the domain, ${QUICK} The Agent tool call must be in the same response as your decision to delegate.`);
    for (const id of ['Wren', 'Fern']) {
      assert.ok(rule(id, "- Delegate when a task matches a team member's speciality").startsWith(`- Delegate when a task matches a team member's speciality, ${QUICK} Do it yourself only`), id);
    }
  });

  test('the lines that limit doing it yourself name a quick question too', () => {
    assert.strictEqual(rule('Cos', '- Handle it yourself only'), '- Handle it yourself only when no specialist fits, when it is a quick question, or when coordinating across multiple specialists.');
    for (const id of ['Wren', 'Fern']) {
      assert.ok(rule(id, "- Delegate when a task matches a team member's speciality").endsWith(' Do it yourself only for tasks in YOUR core domain, or for a quick question.'), id);
    }
  });

  test('handoffs happen one at a time and helpers work at the same time', () => {
    for (const [id, who] of PEOPLE) {
      assert.strictEqual(rule(id, '- Handoffs happen one at a time'),
        `- Handoffs happen one at a time; helpers work at the same time and report to you. You hand off to one ${who}, they complete their work, then you can hand off to the next. When the person should talk to more than one ${who}, promise them one at a time, named in the order you will bring them in.`);
      for (const gone of ['Delegation is sequential', 'Never describe delegated work as concurrent', 'none works while you do']) saysNothingOf(id, gone);
    }
  });

  test('hand off, use helpers or do it yourself', () => {
    for (const id of LEADS) says(id, 'Hand off when the person should talk to the teammate; use helpers for two to five independent parts; do it yourself when it is quick.');
  });

  test('what each brief must hold', () => {
    for (const id of LEADS) {
      says(id, "Write each brief for someone who hasn't seen the conversation: the facts, the file paths (the person's attachments as paths) and what to return: a file, plus a report of about 100 words. Say that the helper can't ask the person anything. Write the call's description as the task in a few words.");
      // The line each already has for a handoff's description still stands.
      says(id, "`description` field IS YOUR HANDOFF LINE");
      says(id, "A handoff's description is still your handoff line.");
    }
  });

  test('nothing about a part until its result, then each file linked', () => {
    for (const id of LEADS) says(id, "Say nothing about a helper's part until its result arrives. When all have finished, sum up and link each file.");
  });

  test('a stopped helper is never restarted, and what wasn\'t covered is said for a stopped or failed one alike', () => {
    for (const id of LEADS) says(id, "Never restart a helper the person stopped. For a stopped or failed helper alike, say plainly what wasn't covered.");
  });

  test('asked for a teammate while helpers run, the lead offers the choice', () => {
    for (const id of LEADS) says(id, 'Asked for a teammate while helpers run: say who is still working and offer the choice: hand over once they finish, or stop them now and hand over.');
  });
});

describe('what follows the lead', () => {
  test('a Claude Code lead is told of a teammate in the background', () => {
    for (const id of ['Cos', 'Wren']) says(id, BACKGROUND);
    saysNothingOf('Fern', 'run_in_background');
    says('Fern', CODEX_OWN);
  });

  test('a Claude Code lead is told to name a teammate exactly, by its own roster and no fixed name', () => {
    for (const [id, team] of [['Cos', 'YOUR TEAM'], ['Wren', 'YOUR SUPPORT TEAM']]) {
      assert.ok(lines(id).includes(`${team}:`), `${id}'s roster is headed ${team}`);
      says(id, `set the agent to the teammate's exact name as ${team} lists it, the one in brackets, and never put a teammate's name in a general helper's description; to have a teammate do the work, start the teammate.`);
      // Its own line names no agent, this team's or any other's.
      const line = rule(id, '- Name teammates exactly');
      for (const name of [...Object.keys(TEAM), 'ai-research-lead']) assert.ok(!new RegExp(`\\b${name}\\b`).test(line), `${id}: ${name} is not in it`);
    }
    saysNothingOf('Fern', "the teammate's exact name");
    says('Fern', CODEX_OWN);
  });

  test('a Claude Code lead is told which helpers it can start', () => {
    for (const id of ['Cos', 'Wren']) says(id, CLAUDE_HELPERS);
    saysNothingOf('Fern', "Claude Code's own helpers");
    says('Fern', CODEX_OWN);
  });

  test('a lead with a teammate that leads others is told a helper works alone, and no other lead is', () => {
    says('Cos', ALONE);
    for (const id of ['Ash', 'Wren', 'Fern']) {
      saysNothingOf(id, 'works alone');
      says(id, "Say nothing about a helper's part until its result arrives.");
    }
  });

  test('it is a teammate\'s own team that gives the line: a lead under a lead has it, and an orchestrator of agents with none does not', () => {
    try {
      const { cos, ash } = TEAM;
      openTeam({ cos, ash, sky: agentFile({ name: 'sky', displayName: 'Sky', role: 'Editing', order: 2, reportsTo: 'cos' }) });
      saysNothingOf('Cos', 'works alone');
      says('Cos', CLAUDE_HELPERS);
      openTeam({ ...TEAM, cedar: agentFile({ name: 'cedar', displayName: 'Cedar', role: 'Proofs', order: 7, reportsTo: 'sky' }) });
      says('Ash', ALONE);
    } finally {
      openTeam(TEAM);
    }
  });

  test('a Codex lead is told what its helpers can\'t open, and that they are its own', () => {
    for (const text of [CODEX_FILES, CODEX_OWN]) {
      says('Fern', text);
      for (const id of ['Cos', 'Wren', 'Ash']) saysNothingOf(id, text);
    }
    for (const id of ['Cos', 'Wren', 'Ash']) says(id, CLAUDE_HELPERS);
  });

  test('an agent with no team gets no new line', () => {
    for (const id of ['Sky', 'Rowan', 'Reed']) {
      assert.deepStrictEqual(lines(id, true), lines(id, false), id);
      saysNothingOf(id, 'quick question');
    }
    // Beside a lead, whose prompt changes and only by what it is told of helpers.
    assert.notDeepStrictEqual(lines('Wren', true), lines('Wren', false));
  });

  test('an orchestrator whose file says it runs on Codex runs on Claude Code and is told so', () => {
    try {
      openTeam({ ...TEAM, cos: agentFile({ name: 'cos', displayName: 'Cos', type: 'orchestrator', role: 'Router', order: 0, runtime: 'codex' }) });
      for (const text of [BACKGROUND, CLAUDE_HELPERS, "the teammate's exact name as YOUR TEAM lists it", ALONE]) says('Cos', text);
      for (const text of [CODEX_FILES, CODEX_OWN]) saysNothingOf('Cos', text);
      // Whatever runtime it is handed with, too.
      helpers.HELPERS_ENABLED = true;
      assert.ok(prompt.buildSystemPrompt({ ...built('Cos').agent, runtime: 'codex' }).includes(CLAUDE_HELPERS));
    } finally {
      openTeam(TEAM);
    }
  });
});

describe('only while helpers are on', () => {
  test('the switch is read when a prompt is built: on, off and on again, each lead\'s prompt follows it', () => {
    for (const id of LEADS) {
      const on = lines(id, true);
      const off = lines(id, false);
      assert.ok(on.some((l) => l.startsWith('- Handoffs happen one at a time')), `${id}: on`);
      assert.ok(off.some((l) => l.startsWith('- Delegation is sequential')), `${id}: off`);
      assert.ok(!off.some((l) => /helper|quick question|run_in_background/.test(l)), `${id}: off, nothing of helpers`);
      assert.deepStrictEqual(lines(id, true), on, `${id}: on again`);
      // Outside its delegation section nothing differs.
      const only = (a, b) => a.filter((l) => !b.includes(l));
      assert.ok([...only(on, off), ...only(off, on)].every((l) => l.startsWith('- ')), `${id}: only rules differ`);
    }
  });
});
