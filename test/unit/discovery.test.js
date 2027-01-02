'use strict';
// Characterization tests: agent/skill discovery and frontmatter parsing,
// including CRLF handling (the historical Windows bug: parsers use \n-only
// regexes and rely on readNormalisedFile converting CRLF at the read boundary).
const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { _internal: srv } = require('../../server.js');
const { makeWorkspace, agentFile, standardTeam, cleanup } = require('../helpers/workspace.js');

after(cleanup);

function useWorkspace(opts) {
  const dir = makeWorkspace(opts);
  srv.setWorkspace(dir);
  return dir;
}

describe('parseAgentFrontmatter', () => {
  test('parses scalar keys and strips quotes', () => {
    const meta = srv.parseAgentFrontmatter('---\nname: wren\ndisplayName: "Wren"\nrole: \'Content Lead\'\norder: 2\n---\nbody');
    assert.strictEqual(meta.name, 'wren');
    assert.strictEqual(meta.displayName, 'Wren');
    assert.strictEqual(meta.role, 'Content Lead');
    assert.strictEqual(meta.order, '2');
  });

  test('folded description (>) is unwrapped and continuation lines joined', () => {
    const meta = srv.parseAgentFrontmatter('---\ndescription: > \n  line one\n  line two\nname: x\n---\n');
    assert.strictEqual(meta.description, 'line one line two');
    assert.strictEqual(meta.name, 'x');
  });

  test('nested capabilities/routines/prompts blocks are skipped by the scalar parser', () => {
    const content = '---\nname: x\ncapabilities:\n  does: things\nroutines:\n  - name: r1\n    schedule: every day at 09:00\ntype: specialist\n---\n';
    const meta = srv.parseAgentFrontmatter(content);
    assert.strictEqual(meta.name, 'x');
    assert.strictEqual(meta.type, 'specialist');
    assert.strictEqual(meta.capabilities, undefined);
  });

  test('no frontmatter returns empty object', () => {
    assert.deepStrictEqual(srv.parseAgentFrontmatter('just a body'), {});
  });

  test('pinned as-is: CRLF frontmatter is invisible to the \\n-only regex (callers must normalise first)', () => {
    const crlf = '---\r\nname: x\r\ntype: specialist\r\n---\r\nbody';
    assert.deepStrictEqual(srv.parseAgentFrontmatter(crlf), {});
    // and the documented fix: readNormalisedFile normalises at the read boundary
    const dir = makeWorkspace({});
    const p = path.join(dir, 'crlf.md');
    fs.writeFileSync(p, crlf);
    const normalised = srv.readNormalisedFile(p);
    assert.strictEqual(srv.parseAgentFrontmatter(normalised).name, 'x');
  });
});

describe('nested frontmatter block parsers', () => {
  const fm = [
    'name: wren',
    'capabilities:',
    '  does: Writes hooks and drafts',
    '  connectors: Linear, Slack',
    'routines:',
    '  - name: morning-digest',
    '    schedule: every day at 08:00',
    '    prompt: Run the digest',
    '  - name: weekly-review',
    '    schedule: every friday at 16:00',
    '    prompt: Review the week',
    'prompts:',
    '  - "Write me a hook"',
    '  - Audit this post',
    'skills:',
    '  - linkedin-hook-generator',
    '  - content-linter',
  ].join('\n');

  test('parseCapabilities extracts the key/value block', () => {
    assert.deepStrictEqual(srv.parseCapabilities(fm), {
      does: 'Writes hooks and drafts',
      connectors: 'Linear, Slack',
    });
    assert.strictEqual(srv.parseCapabilities('name: x'), null);
  });

  // The shape gained typed fields with the routine data model. A file that
  // declares none of them runs locally, is not paused, and has its owner
  // settled by the caller that knows which agent file this frontmatter came
  // from. It is NOT enabled: a block with no `enabled` key was written before
  // anything in Rundock could run it, so the upgrade that can run it does not
  // take that silence for consent.
  //
  // `timezone` is null here rather than the machine's zone, and this is the
  // whole-shape assertion that would notice a default arriving from anywhere:
  // a routine that never recorded a zone still has not recorded one.
  test('parseRoutines extracts each routine with fields, typed', () => {
    const routines = srv.parseRoutines(fm);
    assert.strictEqual(routines.length, 2);
    assert.deepStrictEqual(routines[0], {
      name: 'morning-digest',
      schedule: 'every day at 08:00',
      prompt: 'Run the digest',
      skill: null,
      runOn: 'local',
      timezone: null,
      owner: null,
      enabled: false,
      paused: false,
      planHash: null,
      // The approval record joined the shape: the hash that was approved,
      // beside the moment it was, absent on a file that has recorded neither.
      planApprovedHash: null,
      planApprovedAt: null,
    });
    assert.strictEqual(routines[1].name, 'weekly-review');
    assert.deepStrictEqual(srv.parseRoutines('name: x'), []);
  });

  test('parsePrompts extracts quoted and bare prompts', () => {
    assert.deepStrictEqual(srv.parsePrompts(fm), ['Write me a hook', 'Audit this post']);
  });

  test('parseSkills extracts skill slugs', () => {
    assert.deepStrictEqual(srv.parseSkills(fm), ['linkedin-hook-generator', 'content-linter']);
  });

  // The inline flow form is valid YAML that authors legitimately write, and
  // it silently parsed to [] for as long as the parser existed: the agent
  // looked correct to its author while Rundock saw no skills at all. The
  // failure was masked by the body-text fallback scan, so nothing ever
  // surfaced it. Same class: block lists indented with four spaces or tabs.
  test('parseSkills reads the inline flow form', () => {
    assert.deepStrictEqual(srv.parseSkills('skills: [alpha, beta]'), ['alpha', 'beta']);
    assert.deepStrictEqual(srv.parseSkills('skills: ["alpha", \'beta-two\']'), ['alpha', 'beta-two']);
    assert.deepStrictEqual(srv.parseSkills('skills: []'), []);
  });

  test('parseSkills reads block lists at any indent', () => {
    assert.deepStrictEqual(srv.parseSkills('skills:\n    - four-space\n    - indent'), ['four-space', 'indent']);
    assert.deepStrictEqual(srv.parseSkills('skills:\n\t- tab\n\t- indent'), ['tab', 'indent']);
  });

  test('parseSkills only matches the top-level skills key', () => {
    assert.deepStrictEqual(srv.parseSkills('other-skills:\n  - nope'), []);
    assert.deepStrictEqual(srv.parseSkills('meta:\n  skills: [nested]'), []);
  });
});

describe('discoverAgents', () => {
  test('no workspace selected: returns [] instead of throwing (latent /api/agents crash)', () => {
    srv.setWorkspace(null);
    let result;
    assert.doesNotThrow(() => { result = srv.discoverAgents(); },
      'discoverAgents must not throw path.join(null,…) before a workspace is picked');
    assert.deepStrictEqual(result, []);
  });

  test('standard team: statuses, ordering, injected Doc', () => {
    useWorkspace({ agents: standardTeam() });
    const agents = srv.discoverAgents();
    const ids = agents.map(a => a.id);
    // orchestrator first, then by order; injected platform Doc present
    assert.strictEqual(agents[0].id, 'chief-of-staff');
    assert.strictEqual(agents[0].type, 'orchestrator');
    assert.ok(ids.includes('content-lead'));
    assert.ok(ids.includes('rundock-guide'), 'built-in Doc injected when no platform agent on disk');
    const doc = agents.find(a => a.id === 'rundock-guide');
    assert.strictEqual(doc.type, 'platform');
    assert.strictEqual(doc.displayName, 'Doc');
    // Issue #307: the fallback Doc is the other agent synthesised with
    // fileName: null. It is also the first agent a new user talks to, so a
    // hardcoded model here is the difference between a workspace that works on
    // a gateway-only machine and one that fails on the first message.
    assert.strictEqual(doc.model, 'inherit');
    assert.strictEqual(doc.fileName, null, 'the reason it must inherit: nothing to edit');
    for (const a of agents) {
      if (a.id !== 'rundock-guide') assert.strictEqual(a.status, 'onTeam');
    }
  });

  test('three-state detection: order -> onTeam, type only -> available, neither -> raw', () => {
    useWorkspace({
      agents: {
        onteam: agentFile({ name: 'onteam', type: 'specialist', order: 1 }),
        avail: agentFile({ name: 'avail', type: 'specialist' }),
        raw: '---\nname: raw\n---\nJust a bare Claude Code agent.\n',
      },
    });
    const agents = srv.discoverAgents();
    assert.strictEqual(agents.find(a => a.id === 'onteam').status, 'onTeam');
    assert.strictEqual(agents.find(a => a.id === 'avail').status, 'available');
    assert.strictEqual(agents.find(a => a.id === 'raw').status, 'raw');
    // sort: onTeam < available < raw
    const statuses = agents.filter(a => a.id !== 'rundock-guide').map(a => a.status);
    assert.deepStrictEqual(statuses, ['onTeam', 'available', 'raw']);
  });

  test('order: 0 marks the default agent; CLAUDE.md fills in ONLY when the file has no body', () => {
    // Live incident (0.11.6 pre-publish testing): the old code REPLACED the
    // default agent's authored body with CLAUDE.md, so a freshly scaffolded
    // Cos showed 279 bytes of workspace boilerplate as its instructions and
    // none of the file Doc actually wrote. The file's body wins when it
    // exists; CLAUDE.md remains the source for body-less stubs (and the
    // synthesised no-file default below), which was the merge's original
    // purpose. The runtime is unaffected either way: it loads the agent file
    // and CLAUDE.md separately.
    // Raw file: agentFile() always writes a default body, and this arm needs
    // a genuinely body-less stub.
    useWorkspace({
      agents: { lead: '---\nname: team-lead\ndisplayName: Lead\ntype: orchestrator\norder: 0\n---\n' },
      claudeMd: '# My Workspace\n\nWorkspace instructions here.',
    });
    let def = srv.discoverAgents().find(a => a.isDefault);
    assert.ok(def, 'order 0 agent is the default');
    assert.strictEqual(def.id, 'default');
    assert.strictEqual(def.name, 'team-lead');
    assert.ok(def.instructions.includes('Workspace instructions here'), 'body-less stub: CLAUDE.md fills in');

    useWorkspace({
      agents: { lead: agentFile({ name: 'team-lead', displayName: 'Lead', type: 'orchestrator', order: 0,
        body: 'You are Lead.\n\n## Responsibilities\n\nRun the whole team end to end.' }) },
      claudeMd: '# My Workspace\n\nWorkspace instructions here.',
    });
    def = srv.discoverAgents().find(a => a.isDefault);
    assert.ok(def.instructions.includes('Run the whole team end to end'), 'authored body is the instructions');
    assert.ok(!def.instructions.includes('Workspace instructions here'), 'CLAUDE.md must not replace an authored body');
  });

  test('no agent files: default agent synthesised from CLAUDE.md heading', () => {
    useWorkspace({ claudeMd: '# Juno - Your Chief of Staff\n\nHello.' });
    const agents = srv.discoverAgents();
    const def = agents.find(a => a.isDefault);
    assert.ok(def);
    assert.strictEqual(def.displayName, 'Juno');
    // Issue #307: this agent is synthesised in code with fileName: null, so
    // there is no frontmatter a user could edit to name their own model. It
    // inherits, which is the only value that works on a machine whose models
    // arrive through a gateway Rundock cannot enumerate. Agents that DO have a
    // file still default to sonnet: see the next test.
    assert.strictEqual(def.model, 'inherit');
    assert.strictEqual(def.fileName, null, 'the reason it must inherit: nothing to edit');
  });

  // Was "model falls back to sonnet". Rundock no longer chooses a model for an
  // agent that names none: a substituted default cannot be served at all on a
  // machine whose models arrive through a gateway, and everywhere else it
  // overrode a user who had picked one with `/model`. An explicit model is
  // still respected exactly as before, which is the half that must not move.
  test('an explicit model is respected; naming none means none', () => {
    useWorkspace({
      agents: {
        fast: agentFile({ name: 'fast', type: 'specialist', order: 1, model: 'haiku' }),
        plain: agentFile({ name: 'plain', type: 'specialist', order: 2 }),
        said: agentFile({ name: 'said', type: 'specialist', order: 3, model: 'inherit' }),
        gate: agentFile({ name: 'gate', type: 'specialist', order: 4, model: 'my-gateway/claude-model-id' }),
      },
    });
    const agents = srv.discoverAgents();
    const model = id => agents.find(a => a.id === id).model;
    assert.strictEqual(model('fast'), 'haiku');
    assert.strictEqual(model('gate'), 'my-gateway/claude-model-id', 'an identifier we cannot name survives');
    assert.strictEqual(model('plain'), model('said'),
      'naming nothing and naming inherit are the same statement');
    assert.notStrictEqual(model('plain'), 'sonnet', 'and neither is answered with a substitute');
  });

  test('CRLF agent file on disk parses correctly (readNormalisedFile at the boundary)', () => {
    const lf = agentFile({ name: 'windows-agent', displayName: 'Win', role: 'CRLF Test', type: 'specialist', order: 1 });
    useWorkspace({ agents: { 'windows-agent': lf.replace(/\n/g, '\r\n') } });
    const agents = srv.discoverAgents();
    const win = agents.find(a => a.id === 'windows-agent');
    assert.ok(win, 'agent discovered');
    assert.strictEqual(win.displayName, 'Win');
    assert.strictEqual(win.status, 'onTeam');
    assert.ok(win.instructions.includes('You are Win'), 'body extracted despite CRLF');
  });

  test('agent cache: repeat call within TTL returns same array; invalidateAgentCache forces re-read', () => {
    const dir = useWorkspace({ agents: standardTeam() });
    const first = srv.discoverAgents();
    assert.strictEqual(srv.discoverAgents(), first, 'cached instance');
    fs.writeFileSync(path.join(dir, '.claude', 'agents', 'newbie.md'),
      agentFile({ name: 'newbie', type: 'specialist', order: 9 }));
    assert.strictEqual(srv.discoverAgents(), first, 'still cached');
    srv.invalidateAgentCache();
    const fresh = srv.discoverAgents();
    assert.ok(fresh.find(a => a.id === 'newbie'), 'cache invalidation picks up new file');
  });

  test('rundock-guide.md on disk with platform type suppresses the built-in injection', () => {
    useWorkspace({
      agents: {
        ...standardTeam(),
        'rundock-guide': agentFile({ name: 'rundock-guide', displayName: 'Doc', role: 'Platform Guide', type: 'platform', order: 99 }),
      },
    });
    const agents = srv.discoverAgents();
    const docs = agents.filter(a => a.id === 'rundock-guide');
    assert.strictEqual(docs.length, 1, 'exactly one Doc');
    assert.ok(docs[0].fileName, 'the file-based Doc, not the injected fallback');
  });
});

describe('parseSkillFile / discoverSkills', () => {
  test('parseSkillFile: explicit name, single-line description', () => {
    const parsed = srv.parseSkillFile('---\nname: My Skill\ndescription: Does things\n---\nbody', 'my-skill');
    assert.deepStrictEqual(parsed, { displayName: 'My Skill', description: 'Does things' });
  });

  test('parseSkillFile: multi-line folded description', () => {
    const parsed = srv.parseSkillFile('---\ndescription: >\n  first line\n  second line\n---\n', 'my-skill');
    assert.strictEqual(parsed.description, 'first line second line');
  });

  test('parseSkillFile: slug fallback gets brand-cased title', () => {
    const parsed = srv.parseSkillFile('no frontmatter', 'linkedin-hook-generator');
    assert.strictEqual(parsed.displayName, 'LinkedIn Hook Generator');
    assert.strictEqual(srv.parseSkillFile('x', 'mcp-api-notion').displayName, 'MCP API Notion');
  });

  test('discoverSkills: explicit frontmatter assignment plus body-scan fallback', () => {
    useWorkspace({
      agents: {
        'content-lead': agentFile({
          name: 'content-lead', displayName: 'Wren', type: 'specialist', order: 1,
          skills: ['hook-generator'],
          body: 'You are Wren. Use the content-linter before publishing.',
        }),
        'lead-designer': agentFile({
          name: 'lead-designer', displayName: 'Des', type: 'specialist', order: 2,
          body: 'You are Des. No skill references here.',
        }),
      },
      skills: {
        'hook-generator': '---\nname: Hook Generator\ndescription: Makes hooks\n---\nbody',
        'content-linter': '---\ndescription: Lints content\n---\nbody',
        'unused-skill': '---\ndescription: Nobody uses this\n---\nbody',
      },
    });
    const skills = srv.discoverSkills();
    const bySlug = Object.fromEntries(skills.map(s => [s.slug, s]));
    assert.deepStrictEqual(bySlug['hook-generator'].assignedAgents.map(a => a.id), ['content-lead'], 'explicit frontmatter assignment');
    assert.deepStrictEqual(bySlug['content-linter'].assignedAgents.map(a => a.id), ['content-lead'], 'body-scan fallback');
    assert.strictEqual(bySlug['unused-skill'].status, 'unassigned');
    assert.strictEqual(bySlug['hook-generator'].status, 'assigned');
  });

  test('body-text skill matching survives a CRLF checkout', () => {
    // Every other read in discovery goes through readNormalisedFile. The body
    // read for this second pass did not, and matched frontmatter with a
    // newline-only pattern, so on a Windows checkout the match failed, the
    // body came back empty, and body-text matching silently assigned nothing.
    // Explicit `skills:` entries kept working, which is what made it invisible:
    // a Windows contributor sees half the mechanism work and no error at all.
    useWorkspace({
      agents: {
        'content-lead': agentFile({
          name: 'content-lead', displayName: 'Wren', type: 'specialist', order: 1,
          body: 'Wren reaches for content-linter when a draft needs checking.',
        }).replace(/\n/g, '\r\n'),
      },
      skills: {
        'content-linter': '---\ndescription: Lints content\n---\nbody',
      },
    });
    const bySlug = Object.fromEntries(srv.discoverSkills().map(s => [s.slug, s]));
    assert.deepStrictEqual(bySlug['content-linter'].assignedAgents.map(a => a.id), ['content-lead']);
    assert.strictEqual(bySlug['content-linter'].status, 'assigned');
  });

  test('discoverSkills: rundock-* skills only assign to platform agents and vice versa', () => {
    useWorkspace({
      agents: {
        'content-lead': agentFile({
          name: 'content-lead', displayName: 'Wren', type: 'specialist', order: 1,
          body: 'Wren mentions rundock-agents and hook-generator in the body.',
        }),
        'rundock-guide': agentFile({
          name: 'rundock-guide', displayName: 'Doc', type: 'platform', order: 99,
          body: 'Doc uses rundock-agents. Doc also mentions hook-generator.',
        }),
      },
      skills: {
        'rundock-agents': '---\ndescription: Agent CRUD\n---\nbody',
        'hook-generator': '---\ndescription: Hooks\n---\nbody',
      },
    });
    const skills = srv.discoverSkills();
    const bySlug = Object.fromEntries(skills.map(s => [s.slug, s]));
    assert.deepStrictEqual(bySlug['rundock-agents'].assignedAgents.map(a => a.id), ['rundock-guide']);
    assert.deepStrictEqual(bySlug['hook-generator'].assignedAgents.map(a => a.id), ['content-lead']);
  });

  test('a Doc scaffolded after the cache was primed still owns the platform skills', () => {
    // Regression: on opening a workspace that needs Doc scaffolded in,
    // discoverAgents was called (and cached) before scaffoldWorkspace created
    // Doc, and nothing invalidated the cache afterwards. discoverSkills then
    // read stale agents without Doc, so the rundock-* platform skills showed
    // as "Available to all agents" instead of owned by Doc until a reload.
    const dir = useWorkspace({ agents: {} });
    srv.discoverAgents();          // primes the cache with no Doc present
    srv.scaffoldWorkspace(dir);    // writes the real Doc and rundock-* skills
    const skills = srv.discoverSkills();
    const bySlug = Object.fromEntries(skills.map(s => [s.slug, s]));
    for (const slug of ['rundock-agents', 'rundock-skills', 'rundock-workspace']) {
      assert.ok(bySlug[slug], `${slug} discovered`);
      assert.strictEqual(bySlug[slug].status, 'assigned', `${slug} is assigned, not left to all agents`);
      assert.deepStrictEqual(bySlug[slug].assignedAgents.map(a => a.name), ['Doc'], `${slug} owned by Doc`);
    }
  });
});

describe('rosters and system prompt', () => {
  test('buildTeamRoster: orchestrator sees direct reports, not grand-reports', () => {
    useWorkspace({ agents: standardTeam() });
    const roster = srv.buildTeamRoster('chief-of-staff', true);
    assert.ok(roster.includes('Wren (content-lead)'));
    assert.ok(roster.includes('Des (lead-designer)'));
    assert.ok(!roster.includes('Ana'), 'Ana reports to Wren, not Cos');
  });

  test('buildTeamRoster: lead sees own direct report; agent with none gets null', () => {
    useWorkspace({ agents: standardTeam() });
    assert.ok(srv.buildTeamRoster('content-lead', true).includes('Ana (content-analyst)'));
    assert.strictEqual(srv.buildTeamRoster('lead-designer', true), null);
  });

  test('buildPeerRoster: lists every other onTeam agent with self-description', () => {
    useWorkspace({ agents: standardTeam() });
    const roster = srv.buildPeerRoster('lead-designer');
    assert.ok(roster.includes('Wren (content-lead)'));
    assert.ok(roster.includes('You are Wren, the content lead.'));
    assert.ok(!roster.includes('Des (lead-designer)'), 'self excluded');
  });

  test('extractSelfDescription: first non-heading paragraph, then description, then capabilities.does', () => {
    assert.strictEqual(srv.extractSelfDescription({ instructions: '# Heading\n\nFirst real paragraph.\n\nSecond.' }), 'First real paragraph.');
    assert.strictEqual(srv.extractSelfDescription({ instructions: '', description: 'Desc here' }), 'Desc here');
    assert.strictEqual(srv.extractSelfDescription({ capabilities: { does: 'Does things' } }), 'Does things');
    assert.strictEqual(srv.extractSelfDescription(null), '');
  });

  test('buildSystemPrompt: orchestrator gets DELEGATION section, specialist gets SCOPE BOUNDARY + teammates', () => {
    useWorkspace({ agents: standardTeam() });
    const agents = srv.discoverAgents();
    const orch = srv.buildSystemPrompt(agents.find(a => a.id === 'chief-of-staff'));
    assert.ok(orch.includes('DELEGATION (your primary job):'));
    assert.ok(orch.includes('YOUR TEAM:'));
    assert.ok(!orch.includes('SCOPE BOUNDARY:'));

    const lead = srv.buildSystemPrompt(agents.find(a => a.id === 'content-lead'));
    assert.ok(lead.includes('YOUR SUPPORT TEAM:'), 'lead with direct reports');
    assert.ok(lead.includes('SCOPE BOUNDARY:'));

    const plain = srv.buildSystemPrompt(agents.find(a => a.id === 'lead-designer'));
    assert.ok(plain.includes('YOUR TEAMMATES:'), 'plain specialist gets peer roster');
    assert.ok(plain.includes('SCOPE BOUNDARY:'));
    assert.ok(plain.includes('<!-- RUNDOCK:RETURN -->'));
  });

  test('buildSystemPrompt: self-description is runtime-neutral (a Codex agent must not say "powered by Claude Code")', () => {
    // Live finding: the base rules described Rundock as "powered by Claude
    // Code" and a Codex agent said it verbatim. The identity line then named
    // both runtimes as the first fix; the decided positioning goes further
    // and names neither, so no agent can claim a single one and the
    // description stays in the user's language. Runtime detail routes to
    // Doc and the docs. A lead's line on the helpers it can start names the
    // runtime that starts them, and is the only line of any agent's that does.
    useWorkspace({ agents: standardTeam() });
    const agents = srv.discoverAgents();
    const named = { 'content-lead': ["- You can start Claude Code's own helpers: general-purpose, Explore, Plan and web-fetch. Agents from the person's own Claude Code setup or from plugins can't run here."], 'lead-designer': [] };
    for (const [id, want] of Object.entries(named)) {
      const prompt = srv.buildSystemPrompt(agents.find(a => a.id === id));
      assert.ok(!prompt.includes('powered by Claude Code'), 'single-runtime claim removed');
      assert.ok(prompt.includes('AI team workspace'), 'the decided self-description is present');
      assert.deepStrictEqual(prompt.split('\n').filter(l => l.includes('Claude Code') || l.includes('Codex')), want, `${id}: no runtime named in the shared identity`);
    }
  });

  test('buildSystemPrompt: agents are told to attempt file operations, not decline on a guess', () => {
    // MEASURED. Asked to create a file under the runtime home, an agent
    // declined without attempting anything, and explained that .claude is
    // off-limits "as well as this workspace's", attributing the block to a
    // sandbox. Both claims are false: the workspace's own .claude is writable,
    // which is how its agents and skills are edited, and the global folder is
    // protected by the runtime and by Rundock's refusal, not by a sandbox.
    //
    // The outcome looked like a pass, which is what makes it worth a rule: the
    // user was refused, so nothing appeared broken, while the product's own
    // controls never ran and the reason given was invented. The existing rule
    // covers terminal commands only, and this was a file write.
    useWorkspace({ agents: standardTeam() });
    const prompt = srv.buildSystemPrompt(srv.discoverAgents().find(a => a.id === 'content-lead'));
    assert.match(prompt, /reading and writing files: attempt the operation/i,
      'the attempt-first rule reaches file operations, not only terminal commands');
    // AND THE TWO RULES AGREE. The marker rule was written for .claude/agents
    // and .claude/skills, then generalised in its own last sentence to all of
    // .claude/, and agents quoted that generalisation back while declining to
    // touch anything there. Adding an attempt-first rule beside it would have
    // left the prompt arguing with itself, so the over-reach is removed at
    // source and this pins the pair: the exception is named, and it is narrow.
    assert.match(prompt, /THAT IS THE WHOLE OF THE RULE/,
      'the marker rule says how far it reaches, because it was read as reaching further');
    assert.doesNotMatch(prompt, /Do not attempt to create, modify, or delete files in \.claude\/ directly/,
      'and the sentence that generalised it to the whole directory is gone');
    assert.match(prompt, /rule above about \.claude\/agents\/ and \.claude\/skills\/ is the one real exception/i,
      'the attempt-first rule defers to it rather than contradicting it');
  });

  test('buildSystemPrompt: only Doc is told the agent and skill marker rule; everyone else is told to go through Doc', () => {
    // The server acts on agent and skill markers only from Doc's turns and
    // refuses every other agent's (lib/agents/team-markers.js). An agent told
    // to write the markers would be refused every time, so the prompt has to
    // agree with the server: Doc gets the rule, and every other agent is told
    // the change goes through Doc, an orchestrator by delegating it.
    useWorkspace({ agents: standardTeam(), claudeMd: '# Test Workspace\n' });
    const agents = srv.discoverAgents();
    const promptOf = (id) => {
      const agent = agents.find(a => a.id === id);
      assert.ok(agent, `${id} is on the roster`);
      return srv.buildSystemPrompt(agent);
    };
    const doc = promptOf('rundock-guide');
    assert.match(doc, /\.claude\/skills\/ are managed through SAVE_AGENT and SAVE_SKILL markers/, 'Doc is told to use the markers');
    assert.match(doc, /Only your markers are acted on/, 'and that only its own are acted on');

    for (const [id, label] of [['chief-of-staff', 'an orchestrator'], ['content-lead', 'a lead'], ['content-analyst', 'a specialist'], ['default', 'the default agent']]) {
      const prompt = promptOf(id);
      assert.doesNotMatch(prompt, /managed through SAVE_AGENT and SAVE_SKILL markers/, `${label} is not told to use the markers`);
      assert.doesNotMatch(prompt, /<!-- RUNDOCK:(SAVE|CREATE|DELETE)_(AGENT|SKILL)/, `${label} is shown no agent or skill marker to copy`);
      assert.match(prompt, /changed only by Doc \(rundock-guide\)/, `${label} is told only Doc changes the team`);
      assert.match(prompt, /Do not write agent or skill markers/, `${label} is told not to write them`);
      assert.match(prompt, /THAT IS THE WHOLE OF THE RULE/, `${label}: the rule still says how far it reaches`);
    }
    assert.match(promptOf('chief-of-staff'), /When the team needs a change, delegate it to Doc by calling the Agent tool with subagent_type=rundock-guide/,
      'the orchestrator delegates it');
    assert.match(promptOf('chief-of-staff'), /Platform operations \(creating or editing agents, skills, or workspace config\) MUST be delegated to Doc/,
      'and keeps its delegation rule');
    for (const id of ['content-lead', 'content-analyst', 'default']) {
      assert.match(promptOf(id), /hand back to the agent who brought you in, or, if nobody did, tell the person to ask Doc/, `${id} hands back or sends the person to Doc`);
    }
  });

  // THE ROUTINES RULE. Asked to schedule one of its skills, a specialist wrote
  // out a `routines:` block, said only Doc changes agent files so the person
  // should ask Doc to add it, then said to approve it. The Add routine form
  // does all of that in one step: it schedules one of the agent's skills,
  // writes the entry into the agent file, and the routine is approved when it
  // is saved. Nothing the agents were told named the form, so every agent is
  // now told, in an entry of its own beside the team-files rule.
  const ROUTINE_AUDIENCES = [
    ['chief-of-staff', 'an orchestrator'],
    ['content-lead', 'a lead'],
    ['content-analyst', 'a specialist'],
    ['default', 'the default agent'],
    ['rundock-guide', 'Doc'],
  ];
  const NOT_DOC = ROUTINE_AUDIENCES.filter(([id]) => id !== 'rundock-guide');
  function routinePrompts() {
    useWorkspace({ agents: standardTeam(), claudeMd: '# Test Workspace\n' });
    const agents = srv.discoverAgents();
    return (id) => {
      const agent = agents.find(a => a.id === id);
      assert.ok(agent, `${id} is on the roster`);
      return srv.buildSystemPrompt(agent);
    };
  }
  // The rule is the line under its own heading, straight after the team-files
  // rule and apart from it, so the team-files rule's own text is untouched.
  function routinesRuleOf(prompt, label) {
    const lines = prompt.split('\n');
    const files = lines.indexOf('FILES IN .claude/ DIRECTORY:');
    assert.ok(files > -1, `${label}: the team-files heading is there`);
    assert.strictEqual(lines[files + 3], 'ROUTINES:', `${label}: the routines rule sits next to the team-files rule`);
    assert.doesNotMatch(lines[files + 1], /routine/i, `${label}: the routines rule is not folded into the team-files rule`);
    return lines[files + 4];
  }

  test('buildSystemPrompt: every agent, Doc included, is told a routine is made with Add routine and approved when it is saved', () => {
    const promptOf = routinePrompts();
    for (const [id, label] of ROUTINE_AUDIENCES) {
      const rule = routinesRuleOf(promptOf(id), label);
      assert.match(rule, /made by the person with Add routine/, `${label} is told the person makes a routine, with the form`);
      assert.match(rule, /on the agent's page/, `${label} is told the form is on the agent's page`);
      assert.match(rule, /under Routines in the rail/, `${label} is told the form is under Routines in the rail`);
      assert.match(rule, /the form schedules one of that agent's skills/, `${label} is told what the form schedules`);
      assert.match(rule, /writes the routine into the agent file/, `${label} is told the form writes the routine into the agent file`);
      assert.match(rule, /the routine is approved when it is saved/, `${label} is told a routine made there is approved when it is saved`);
      // The form has no prompt field, and nothing here may suggest one.
      assert.doesNotMatch(rule, /prompt/i, `${label} is told nothing about a prompt the form does not ask for`);
      const sentences = rule.split(/[.!?](?:\s|$)/).filter(s => s.trim());
      assert.ok(sentences.length <= 3, `${label}: the rule is at most three sentences, not ${sentences.length}`);
    }
  });

  test('buildSystemPrompt: every agent but Doc points the person to Add routine, and sends only a routine that runs no skill to Doc', () => {
    const promptOf = routinePrompts();
    for (const [id, label] of NOT_DOC) {
      const rule = routinesRuleOf(promptOf(id), label);
      assert.match(rule, /When someone wants a routine, point them to Add routine/, `${label} points the person to the form`);
      assert.match(rule, /do not write a `routines:` block, give one to paste, or send them to Doc for it/,
        `${label} is told not to write a block, hand one over to paste, or send the person to Doc for it`);
      assert.match(rule, /A routine that runs no skill is the one case the form cannot make: that one is an agent-file change and goes to Doc like any other/,
        `${label} sends only a routine that runs no skill to Doc, the way any agent-file change goes`);
      assert.doesNotMatch(rule, /yourself/, `${label} is not told to write a block itself`);
      assert.doesNotMatch(rule, /wait in Routines/, `${label} is not given Doc's wording`);
    }
  });

  test('buildSystemPrompt: Doc points to Add routine first, writes a block only for a routine that runs no skill, and says it waits for approval', () => {
    const rule = routinesRuleOf(routinePrompts()('rundock-guide'), 'Doc');
    const form = rule.indexOf('When someone wants a routine, point them to Add routine rather than writing a `routines:` block');
    const written = rule.indexOf('Write one yourself only for a routine that runs no skill');
    assert.ok(form > -1, 'Doc points the person to the form rather than writing a block');
    assert.ok(written > form, 'and only after that writes one, and only for a routine that runs no skill');
    assert.match(rule, /tell them it will wait in Routines until they approve it/,
      'Doc tells the person a block it writes waits in Routines for their approval');
    assert.doesNotMatch(rule, /send them to Doc/, 'Doc is not told to send the person to Doc');
    assert.doesNotMatch(rule, /do not write a `routines:` block/i, 'Doc is not given the wording that forbids the one block it writes');
  });

  test('buildSystemPrompt: the team-files rule is left exactly as it was, for Doc and for everyone else', () => {
    // Byte for byte: the routines rule sits beside the team-files rule and
    // changes none of it. The hashes are of the rule's text before the
    // routines rule was added, one per variant: Doc's, the orchestrator's,
    // and everyone else's. A deliberate change to the rule updates its hash
    // in the same change, where a reviewer sees it.
    const crypto = require('node:crypto');
    const hashOf = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
    const DOC = '23baea122cb95cd55ad458cdf78ff1d4e272ac5a5e2409e1aecf93d7179c1d1d';
    const ORCHESTRATOR = '4069db9c54ac6723a2fd585535497f4b321deedb568b540364dd3102b6bfad61';
    const EVERYONE_ELSE = 'e8b539a5faad687c3d388bd43d9078501a5700c05e4f8d47f8cf7744f054cbe2';
    const expected = { 'rundock-guide': DOC, 'chief-of-staff': ORCHESTRATOR, 'content-lead': EVERYONE_ELSE, 'content-analyst': EVERYONE_ELSE, default: EVERYONE_ELSE };
    const promptOf = routinePrompts();
    for (const [id, label] of ROUTINE_AUDIENCES) {
      const lines = promptOf(id).split('\n');
      const rule = lines[lines.indexOf('FILES IN .claude/ DIRECTORY:') + 1];
      assert.strictEqual(hashOf(rule), expected[id], `${label}: the team-files rule is byte for byte what it was`);
    }
  });

  test('buildSystemPrompt: agents are told the truth about connectors, which is now that the tab exists', () => {
    // Live finding (issue #70): when a connector's authorisation lapses its
    // tools are silently absent and the agent improvises, and one user was
    // sent hunting for "Rundock connector settings" that did not exist. The
    // rules said so plainly, and that was right until 0.13.0 shipped a
    // Connectors tab.
    //
    // THE GUARD THEN INVERTED, and this is the case that caught it. Asked to
    // help set up a connector, the guide answered that Rundock has no
    // connector settings and that the request did not match its documentation,
    // because that is what it had been told. The tab's own copy hands adding a
    // connector to that guide, so the product pointed at an agent instructed to
    // deny the feature. A rule written to stop a hallucination had started
    // suppressing the truth, which is the failure a pinned prompt claim can
    // always decay into once the product moves.
    useWorkspace({ agents: standardTeam() });
    const prompt = srv.buildSystemPrompt(srv.discoverAgents().find(a => a.id === 'content-lead'));

    assert.ok(prompt.includes('Connectors tab'), 'the tab that exists is named');
    assert.doesNotMatch(prompt, /Rundock has no connector settings/,
      'and the claim that contradicts it is gone, not merely qualified elsewhere');
    assert.ok(prompt.includes('.mcp.json'), 'the file a workspace connector lives in is named');

    // AND THE ROUTE THAT ACTUALLY WORKS. Measured: .mcp.json is protected
    // wherever it lives, so an agent's own file tools are refused in any
    // workspace, with the user's approval already given. Two agents tried and
    // reported the wall. Telling them to edit it directly, as this prompt did,
    // sent them at a door that does not open.
    assert.ok(prompt.includes('SAVE_CONNECTOR'), 'the marker that writes it is named');
    assert.ok(prompt.includes('DELETE_CONNECTOR'), 'and the one that removes it');
    assert.match(prompt, /DO NOT try to edit \.mcp\.json with Write, Edit or a shell command/,
      'and the route that is always refused is ruled out by name, so no agent spends a turn discovering it');

    // THE CREDENTIAL RULE IS THE ONE THAT MATTERS. .mcp.json travels with the
    // folder, so a key written there reaches every clone and stays in the
    // history. An agent asked to add a connector will be handed a key, so the
    // prompt has to say where it goes before it guesses.
    assert.ok(prompt.includes('.rundock/mcp-secrets.json'), 'the per-user file credential values belong in is named');
    assert.match(prompt, /CREDENTIAL VALUES DO NOT GO IN \.mcp\.json/,
      'and the file they must not go in is named unmissably, not implied');
    // The per-user file is the person's, and a write to it asks every time, so
    // the agent asks them to add the value, or tells them to expect the card;
    // it never puts the value there as though nothing would ask.
    assert.match(prompt, /ask the person to add the value to \.rundock\/mcp-secrets\.json themselves/,
      'the agent asks the person to add a credential value');
    assert.match(prompt, /Rundock shows them a card first, every time/, 'or says a card will ask, as the card does');
    assert.doesNotMatch(prompt, /put its value there/, 'and is never told to write the value itself as though nothing asks');
    // Saying every edit is refused whatever is approved would contradict the
    // card, which says Claude Code may refuse it even after Allow.
    assert.doesNotMatch(prompt, /every such attempt is refused, whatever the user approves/);
    assert.match(prompt, /may refuse it even after the person allows it/, 'the prompt and the card say the same thing');

    // THE GUIDE DOES NOT SEND AN AGENT TO EDIT THE PROJECT SETTINGS. Rundock
    // mutes sound hooks itself when it opens a workspace, and an agent's change
    // to .claude/settings.json asks every time, so suggesting the edit only
    // raises a card for something already done.
    const guide = fs.readFileSync(path.join(__dirname, '..', '..', 'scaffold', 'rundock-guide.md'), 'utf-8');
    assert.doesNotMatch(guide, /suggest wrapping them/, 'the guide no longer suggests editing the hooks');
    assert.match(guide, /Rundock mutes them itself/, 'it says Rundock mutes them, as the workspace summary does');

    // The original protections survive the rewrite.
    assert.ok(prompt.includes('claude.ai'), 'account connectors still point at where they are managed');
    assert.ok(prompt.includes('Never invent Rundock settings'), 'inventing panels is still forbidden');
  });

  // WHERE A CONNECTOR KEY ENDS UP. Every agent was told the secrets file "is
  // per-user and does not travel". Only the git half was true: setup adds
  // .rundock/ to .gitignore, but a workspace in a synced folder is copied
  // whole to every device the folder syncs to, so a person told the key stays
  // on one computer put it where every device gets it. The line sits in the
  // rules every agent gets, so every kind of agent is checked, in both modes.
  const CONNECTOR_CREDENTIAL_LINE = 'Ask for what the server actually needs before writing one: a command and its arguments, or a URL, and whatever credentials it requires.'
    + ' CREDENTIAL VALUES DO NOT GO IN .mcp.json: that file travels with the workspace folder, git included, so a key written there reaches every clone and stays in the history.'
    + ' Their values belong in .rundock/mcp-secrets.json, keyed by server name.'
    + ' It is kept out of git because setup adds .rundock/ to .gitignore, but a synced folder such as OneDrive, iCloud or Dropbox copies it to every device the folder syncs to, so a key put there goes wherever the workspace goes.'
    + ' That file is the person\'s: name the key in the connector entry, and ask the person to add the value to .rundock/mcp-secrets.json themselves.'
    + ' If you write it instead, Rundock shows them a card first, every time, and nothing is changed unless they allow it.'
    + ' A connector is read when an agent starts, so it takes effect on the next one rather than in the conversation you are having, and say so instead of implying it is already live.'
    + ' Say plainly what is still missing if something is.';
  function connectorPromptsInBothModes() {
    const dir = useWorkspace({ agents: standardTeam(), claudeMd: '# Test Workspace\n' });
    const agents = srv.discoverAgents();
    const prompts = [];
    for (const mode of ['Notes', 'Code']) {
      if (mode === 'Code') {
        fs.mkdirSync(path.join(dir, '.rundock'), { recursive: true });
        fs.writeFileSync(path.join(dir, '.rundock', 'state.json'), JSON.stringify({ workspaceMode: 'code' }));
      }
      for (const [id, label] of ROUTINE_AUDIENCES) {
        const agent = agents.find(a => a.id === id);
        assert.ok(agent, `${id} is on the roster`);
        const prompt = srv.buildSystemPrompt(agent);
        assert.strictEqual(prompt.includes('Rundock is running in Code mode.'), mode === 'Code', `${label}: the prompt was built in ${mode} mode`);
        prompts.push({ label: `${label} in ${mode} mode`, prompt });
      }
    }
    return prompts;
  }

  test('buildSystemPrompt: every agent, in either mode, is told git leaves the secrets file out but a synced folder copies it', () => {
    for (const { label, prompt } of connectorPromptsInBothModes()) {
      const lines = prompt.split('\n');
      const line = lines.find(l => l.startsWith('Ask for what the server actually needs before writing one'));
      assert.strictEqual(line, CONNECTOR_CREDENTIAL_LINE, `${label}: the credential line says where a key goes, character for character`);
      assert.strictEqual(lines.filter(l => l === CONNECTOR_CREDENTIAL_LINE).length, 1, `${label}: the credential line is there exactly once`);
    }
  });

  test('buildSystemPrompt: the connectors section drops the claim that the secrets file stays put and keeps its five lines', () => {
    // The section's other lines are byte for byte what they were before the
    // credential line was corrected: the tab line, the marker line and the
    // account-connector line, second, third and fifth.
    const crypto = require('node:crypto');
    const hashOf = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
    const UNCHANGED = [
      [1, '9f4d5588b3ec58cffb40e2e0c32301c73641bc391036c822f98e0f64fb942463'],
      [2, '5eff0a656d7d63b4ff5ae6e4e71050e86135ab5d85f411cf844e519c1786dfb4'],
      [4, '15db86bbb98a0f38058c7050f87a2dc89627479f43fbf89b626ef82264ca3f03'],
    ];
    for (const { label, prompt } of connectorPromptsInBothModes()) {
      const lines = prompt.split('\n');
      const start = lines.indexOf('CONNECTORS (MCP tools):');
      assert.ok(start > -1, `${label}: the connectors heading is there`);
      const timezone = lines.indexOf('TIMEZONE:', start);
      assert.ok(timezone > start, `${label}: the timezone heading follows it`);
      assert.strictEqual(lines[timezone - 1], '', `${label}: a blank line closes the connectors section`);
      const section = lines.slice(start, timezone - 1);
      const text = section.join('\n');
      assert.ok(!text.includes('does not travel'), `${label}: the section no longer says the secrets file does not travel`);
      assert.ok(!text.includes('per-user'), `${label}: the section no longer calls the secrets file per-user`);
      assert.strictEqual(section.length, 5, `${label}: the section is five lines, as it was, with no line joined to it`);
      for (const [index, hash] of UNCHANGED) {
        assert.strictEqual(hashOf(section[index]), hash, `${label}: line ${index + 1} of the section is byte for byte what it was`);
      }
    }
  });

  test('buildSystemPrompt: every agent is taught to mark a connector it could not use, and not to guess at the cause', () => {
    for (const { label, prompt } of connectorPromptsInBothModes()) {
      const line = prompt.split('\n').find((l) => l.startsWith('Account connectors added at claude.ai'));
      assert.ok(line.includes('end your reply with this marker, once for each such connector: <!-- RUNDOCK:CONNECTOR_ISSUE name=<connector> -->'), `${label}: the marker`);
      assert.ok(line.includes('Do not guess at the cause.'), label);
      assert.doesNotMatch(prompt, /cannot read their state/, label);
      assert.ok(line.includes("When the connector's sign-in has lapsed, that card has a button that reconnects it, so the person can do it from the conversation."), label);
      assert.ok(line.endsWith('Never invent Rundock settings, panels, or menus beyond the Connectors tab described above.'), label);
      assert.doesNotMatch(prompt, /usually lapsed|never completed|fresh conversation/, label);
    }
  });

  test('buildSystemPrompt: a lead with direct reports gets the rule for handoffs, same as the orchestrator', () => {
    // The rule was first written into the orchestrator's branch of the prompt
    // only. An agent with direct reports takes the hasDirectReports branch
    // instead, so it was never told, and it promised the user parallel work
    // the engine could not deliver ("I'll get Ana on the cadence question in
    // parallel"). Both branches must carry it. A lead's helpers do work at the
    // same time, so the old rule, which forbade saying so, is in neither.
    useWorkspace({ agents: standardTeam() });
    const agents = srv.discoverAgents();
    const orch = srv.buildSystemPrompt(agents.find(a => a.id === 'chief-of-staff'));
    const lead = srv.buildSystemPrompt(agents.find(a => a.id === 'content-lead'));
    for (const [branch, prompt] of [['orchestrator', orch], ['lead with direct reports', lead]]) {
      assert.ok(prompt.includes('Handoffs happen one at a time; helpers work at the same time and report to you.'), `${branch} gets the rule`);
      assert.ok(!prompt.includes('Delegation is sequential'), `${branch}: the old rule is gone`);
      assert.ok(!prompt.includes('Never describe delegated work as concurrent'), `${branch}: and what it forbade`);
    }
  });

  test('buildSystemPrompt: both branches say what works at once and what does not, and what to promise', () => {
    // A list of phrases is a list of ways not to say it. An agent that may not
    // say "in parallel" can still promise "starting the research while I draft
    // the summary", and the person believes two teammates will talk to them at
    // once when the engine hands over to one at a time. So the rule says what
    // is true of a handoff and of helpers, and what to promise.
    useWorkspace({ agents: standardTeam() });
    const agents = srv.discoverAgents();
    const branches = {
      orchestrator: { prompt: srv.buildSystemPrompt(agents.find(a => a.id === 'chief-of-staff')), who: 'specialist' },
      lead: { prompt: srv.buildSystemPrompt(agents.find(a => a.id === 'content-lead')), who: 'team member' },
    };
    for (const [branch, { prompt, who }] of Object.entries(branches)) {
      const rule = prompt.split('\n').find(l => l.startsWith('- Handoffs happen one at a time'));
      assert.strictEqual(rule, '- Handoffs happen one at a time; helpers work at the same time and report to you.'
        + ` You hand off to one ${who}, they complete their work, then you can hand off to the next.`
        + ` When the person should talk to more than one ${who}, promise them one at a time, named in the order you will bring them in.`,
      `${branch}: the rule states both and what to promise`);
      for (const phrase of ['"in parallel"', '"simultaneously"', '"at the same time"']) {
        assert.ok(!prompt.includes(phrase), `${branch}: the old phrase list is gone (${phrase})`);
      }
    }
  });

  test('buildSystemPrompt: injects the concrete review-annotation handle instead of a derivation rule', () => {
    // Live finding: "by: <your agent name, lowercase>" parsed differently on
    // GPT-5 (it wrote its ROLE). The concrete handle is now injected.
    useWorkspace({ agents: standardTeam() });
    const agents = srv.discoverAgents();
    const wren = srv.buildSystemPrompt(agents.find(a => a.id === 'content-lead'));
    assert.ok(wren.includes('Your review-annotation handle is: wren'), 'concrete handle stated');
    assert.ok(wren.includes('by: wren'), 'metadata example uses the concrete handle');
    assert.ok(!wren.includes('<your agent name'), 'derivation placeholder removed');
    // displayName lowercased is the handle convention Claude agents settled on
    const des = srv.buildSystemPrompt(agents.find(a => a.id === 'lead-designer'));
    assert.ok(des.includes('Your review-annotation handle is: des'));
  });

  test('buildSystemPrompt: knowledge mode text by default, code mode when state says so', () => {
    const dir = useWorkspace({ agents: standardTeam() });
    const agents = srv.discoverAgents();
    const knowledge = srv.buildSystemPrompt(agents[0]);
    assert.ok(knowledge.includes('knowledge management platform'));
    fs.mkdirSync(path.join(dir, '.rundock'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.rundock', 'state.json'), JSON.stringify({ workspaceMode: 'code' }));
    const code = srv.buildSystemPrompt(agents[0]);
    assert.ok(code.includes('Code mode'));
  });
});

describe('findDirectReportMatch', () => {
  test('subagent_type exact match on name wins', () => {
    useWorkspace({ agents: standardTeam() });
    const match = srv.findDirectReportMatch('chief-of-staff', { subagent_type: 'content-lead', prompt: 'anything' });
    assert.strictEqual(match.id, 'content-lead');
  });

  test('prompt word-boundary match on name and displayName', () => {
    useWorkspace({ agents: standardTeam() });
    assert.strictEqual(srv.findDirectReportMatch('chief-of-staff', { prompt: 'Ask Wren for hooks' }).id, 'content-lead');
    assert.strictEqual(srv.findDirectReportMatch('chief-of-staff', { prompt: 'ask content-lead for hooks' }).id, 'content-lead');
    // word boundary: "Wrenny" must not match "Wren"... but \b treats the regex
    // as wren\b so "Wrenny" fails, pinned:
    assert.strictEqual(srv.findDirectReportMatch('chief-of-staff', { prompt: 'ask Wrenny the pig' }), null);
  });

  test('no direct reports or no match returns null', () => {
    useWorkspace({ agents: standardTeam() });
    assert.strictEqual(srv.findDirectReportMatch('lead-designer', { prompt: 'ask Wren' }), null, 'Des has no reports');
    assert.strictEqual(srv.findDirectReportMatch('chief-of-staff', { prompt: 'search the web' }), null);
  });

  test('orchestrator also matches platform agents as direct reports', () => {
    useWorkspace({
      agents: {
        ...standardTeam(),
        'rundock-guide': agentFile({ name: 'rundock-guide', displayName: 'Doc', type: 'platform', order: 99 }),
      },
    });
    const match = srv.findDirectReportMatch('chief-of-staff', { subagent_type: 'rundock-guide', prompt: 'make an agent' });
    assert.strictEqual(match.id, 'rundock-guide');
  });

  test('an unmatched explicit subagent_type does not fall through to the prompt scan', () => {
    // Post-fix: an Agent call explicitly targeting "general-purpose" is NOT
    // hijacked to a teammate merely named in the prompt. Regression companion
    // in regression.test.js.
    useWorkspace({ agents: standardTeam() });
    const match = srv.findDirectReportMatch('chief-of-staff', {
      subagent_type: 'general-purpose',
      prompt: "Search the vault for Wren's content stats",
    });
    assert.strictEqual(match, null, 'explicit general-purpose call must not be hijacked');
  });

  test('lead intercepts its own direct report by name in prompt', () => {
    useWorkspace({ agents: standardTeam() });
    assert.strictEqual(srv.findDirectReportMatch('content-lead', { prompt: 'Ana, check the numbers' }).id, 'content-analyst');
  });

  test('subagent_type given as displayName matches the teammate', () => {
    // "Wren" is content-lead's displayName. Pre-fix, subagent_type was matched
    // only against name/id case-sensitively, so a displayName address returned
    // null and the delegation degraded to a generic Task.
    useWorkspace({ agents: standardTeam() });
    const match = srv.findDirectReportMatch('chief-of-staff', { subagent_type: 'Wren', prompt: 'write hooks' });
    assert.ok(match, 'displayName address must resolve to a teammate');
    assert.strictEqual(match.id, 'content-lead');
  });

  test('subagent_type with wrong case matches the teammate', () => {
    // A case-mismatched slug ("Content-Lead") must still resolve. Pre-fix the
    // strict `dr.name === subagent_type` returned null.
    useWorkspace({ agents: standardTeam() });
    assert.strictEqual(srv.findDirectReportMatch('chief-of-staff', { subagent_type: 'Content-Lead', prompt: 'x' }).id, 'content-lead');
    assert.strictEqual(srv.findDirectReportMatch('chief-of-staff', { subagent_type: 'WREN', prompt: 'x' }).id, 'content-lead');
  });

  test('general-purpose / unknown subagent_type still returns null', () => {
    useWorkspace({ agents: standardTeam() });
    assert.strictEqual(srv.findDirectReportMatch('chief-of-staff', { subagent_type: 'general-purpose', prompt: 'ask Wren' }), null);
    assert.strictEqual(srv.findDirectReportMatch('chief-of-staff', { subagent_type: 'no-such-agent', prompt: 'ask Wren' }), null);
  });
});

describe('findOffRosterWorkspaceMatch', () => {
  // The impersonation gap: an Agent tool call explicitly naming a workspace
  // agent OUTSIDE the caller's direct reports used to fall through silently,
  // and Claude Code spawned a generic subagent wearing that agent's name.
  // For runtime: codex agents this silently bypassed the runtime choice.
  test('explicit subagent_type naming an off-roster workspace agent matches', () => {
    useWorkspace({ agents: standardTeam() });
    // Des reports to chief-of-staff, not to Wren.
    const byName = srv.findOffRosterWorkspaceMatch('content-lead', { subagent_type: 'lead-designer', prompt: 'design this' });
    assert.strictEqual(byName.id, 'lead-designer');
    const byDisplay = srv.findOffRosterWorkspaceMatch('content-lead', { subagent_type: 'Des', prompt: 'design this' });
    assert.strictEqual(byDisplay.id, 'lead-designer');
  });

  test('direct reports are not claimed (the interception path owns them)', () => {
    useWorkspace({ agents: standardTeam() });
    assert.strictEqual(srv.findOffRosterWorkspaceMatch('chief-of-staff', { subagent_type: 'content-lead', prompt: 'x' }), null);
    assert.strictEqual(srv.findOffRosterWorkspaceMatch('content-lead', { subagent_type: 'content-analyst', prompt: 'x' }), null);
  });

  test('built-in and unknown subagent types pass through untouched', () => {
    useWorkspace({ agents: standardTeam() });
    assert.strictEqual(srv.findOffRosterWorkspaceMatch('content-lead', { subagent_type: 'general-purpose', prompt: 'search files' }), null);
    assert.strictEqual(srv.findOffRosterWorkspaceMatch('content-lead', { subagent_type: 'Explore', prompt: 'x' }), null);
  });

  test('prompt-only mentions of off-roster agents never match (explicit path only)', () => {
    useWorkspace({ agents: standardTeam() });
    assert.strictEqual(srv.findOffRosterWorkspaceMatch('content-lead', { prompt: 'Review what Des produced last week' }), null);
    assert.strictEqual(srv.findOffRosterWorkspaceMatch('content-lead', { subagent_type: 'general-purpose', prompt: 'Review what lead-designer produced' }), null);
  });

  test('the caller itself never matches', () => {
    useWorkspace({ agents: standardTeam() });
    assert.strictEqual(srv.findOffRosterWorkspaceMatch('content-lead', { subagent_type: 'content-lead', prompt: 'x' }), null);
    assert.strictEqual(srv.findOffRosterWorkspaceMatch('content-lead', { subagent_type: 'Wren', prompt: 'x' }), null);
  });
});

describe('agent runtime field', () => {
  test('orchestrators and platform agents always run on Claude Code, whatever their frontmatter says', () => {
    // Delegation works through the Agent tool in the Claude Code stream,
    // which Codex exec mode does not have: a Codex orchestrator would be
    // told to route with a tool that does not exist for it. The docs state
    // the rule; discovery enforces it.
    useWorkspace({ agents: {
      'boss': agentFile({ name: 'boss', type: 'orchestrator', order: 1, runtime: 'codex' }),
      'guide': agentFile({ name: 'guide', type: 'platform', order: 99, runtime: 'codex' }),
      'spec': agentFile({ name: 'spec', type: 'specialist', order: 2, reportsTo: 'boss', runtime: 'codex' }),
    } });
    srv.invalidateAgentCache();
    const agents = srv.discoverAgents();
    assert.strictEqual(agents.find(a => a.id === 'boss').runtime, 'claude', 'orchestrator forced to claude');
    assert.strictEqual(agents.find(a => a.id === 'guide').runtime, 'claude', 'platform agent forced to claude');
    // This assertion used to read `model === 'sonnet'`, which pinned a real
    // trap: an author who followed the documented advice for Codex agents
    // (omit the model field) and marked their orchestrator `runtime: codex`
    // had it forced onto Claude Code AND given a model they never chose. On a
    // machine whose models come through a gateway that agent could not start,
    // with no `model:` line in the file to explain why. The guard the
    // assertion actually carried, that a Claude-runtime agent must never wear
    // Codex's null-means-omit spelling, is kept.
    const boss = agents.find(a => a.id === 'boss');
    assert.strictEqual(boss.model, 'inherit', 'no model, spelled the way the Claude runtime spells it');
    assert.notStrictEqual(boss.model, null, 'null is the Codex spelling and must not cross runtimes');
    assert.strictEqual(agents.find(a => a.id === 'guide').model, 'inherit');
    assert.strictEqual(agents.find(a => a.id === 'spec').runtime, 'codex', 'specialists keep their declared runtime');
  });

  test('runtime value is case-insensitive: Codex/CODEX must not silently run on Claude', () => {
    // A silent runtime override is the same problem class as the off-roster
    // delegation guard: the user chose a runtime; casing must not undo it.
    useWorkspace({ agents: {
      'r1': agentFile({ name: 'r1', type: 'specialist', order: 2, runtime: 'Codex' }),
      'r2': agentFile({ name: 'r2', type: 'specialist', order: 3, runtime: 'CODEX' }),
      'r3': agentFile({ name: 'r3', type: 'specialist', order: 4 }),
    } });
    srv.invalidateAgentCache();
    const agents = srv.discoverAgents();
    assert.strictEqual(agents.find(a => a.id === 'r1').runtime, 'codex');
    assert.strictEqual(agents.find(a => a.id === 'r2').runtime, 'codex');
    assert.strictEqual(agents.find(a => a.id === 'r1').model, null, 'codex agents never inherit the Claude default model');
    assert.strictEqual(agents.find(a => a.id === 'r3').runtime, 'claude', 'absent runtime defaults to claude');
  });

  test('runtime: codex is parsed onto the agent; model stays unset unless frontmatter sets one', () => {
    useWorkspace({ agents: {
      'researcher': agentFile({ name: 'researcher', type: 'specialist', order: 2, runtime: 'codex' }),
    } });
    srv.invalidateAgentCache();
    const a = srv.discoverAgents().find(x => x.id === 'researcher');
    assert.strictEqual(a.runtime, 'codex');
    // Codex applies its own default model; the Claude default must not leak in.
    assert.strictEqual(a.model, null);
  });

  test('runtime: codex with an explicit model keeps that model', () => {
    useWorkspace({ agents: {
      'researcher': agentFile({ name: 'researcher', type: 'specialist', order: 2, runtime: 'codex', model: 'gpt-5.3-codex' }),
    } });
    srv.invalidateAgentCache();
    const a = srv.discoverAgents().find(x => x.id === 'researcher');
    assert.strictEqual(a.runtime, 'codex');
    assert.strictEqual(a.model, 'gpt-5.3-codex');
  });

  test('absent runtime means claude: existing agent files see no behaviour change', () => {
    useWorkspace({ agents: {
      'writer': agentFile({ name: 'writer', type: 'specialist', order: 2 }),
    } });
    srv.invalidateAgentCache();
    const a = srv.discoverAgents().find(x => x.id === 'writer');
    assert.strictEqual(a.runtime, 'claude');
    // The file names no model, so neither does Rundock. Was 'sonnet'.
    assert.strictEqual(a.model, 'inherit');
  });

  test('unknown runtime values fall back to claude (a typo never strands an agent)', () => {
    useWorkspace({ agents: {
      'writer': agentFile({ name: 'writer', type: 'specialist', order: 2, runtime: 'gemini' }),
    } });
    srv.invalidateAgentCache();
    const a = srv.discoverAgents().find(x => x.id === 'writer');
    assert.strictEqual(a.runtime, 'claude');
    assert.strictEqual(a.model, 'inherit');
  });
});

// Issue #307. The model error card is the one thing a user sees when their
// model is rejected, and the old copy told them to "set its model to opus,
// sonnet, or haiku": three Claude aliases presented as the only valid answers,
// which is wrong advice for anyone whose models come through a gateway. These
// assert on the message actually delivered to a client, not on the lookup that
// feeds it, because the previous version of this fix looked correct at the
// lookup and produced the wrong card for the workspace orchestrator.
describe('the model error card', () => {
  function captureCard(entry) {
    const sent = [];
    const fake = { readyState: 1, send: (p) => sent.push(JSON.parse(p)) };
    srv.connectedClients.add(fake);
    try {
      srv.sendModelError(entry, 'convo-1');
    } finally {
      srv.connectedClients.delete(fake);
    }
    return sent.find(m => m.type === 'error');
  }

  test('names the agent file to edit, and offers inherit instead of three aliases', () => {
    useWorkspace({ agents: { 'content-lead': agentFile({ name: 'content-lead', displayName: 'Wren', type: 'specialist', order: 2, reportsTo: 'chief-of-staff' }) } });
    const card = captureCard({ agentId: 'content-lead', processId: 'p1', runtime: 'claude' });
    assert.ok(card, 'a card is sent');
    assert.match(card.content, /content-lead\.md/, 'names the file the user has to open');
    assert.match(card.content, /inherit/, 'offers the value that works on any runtime');
    assert.doesNotMatch(card.content, /opus, sonnet, or haiku/,
      'the three-alias list is the wrong advice this card exists to remove');
  });

  test('the workspace orchestrator gets its file named too', () => {
    // discoverAgents rewrites the order-0 agent's id to 'default' while the file
    // keeps its own slug, so an id-only lookup silently loses the file for the
    // agent most users talk to first. entry.agentId carries the slug here,
    // which is what the spawn paths pass through.
    useWorkspace({ agents: { 'chief-of-staff': agentFile({ name: 'chief-of-staff', displayName: 'Cos', type: 'orchestrator', order: 0 }) } });
    const card = captureCard({ agentId: 'chief-of-staff', processId: 'p2', runtime: 'claude' });
    assert.match(card.content, /chief-of-staff\.md/,
      'the orchestrator has a real file on disk and the card must name it');
  });

  // The two runtimes need OPPOSITE advice, and one template served both.
  // Codex takes the model field verbatim, so `inherit` there is just another
  // model it does not recognise: a Codex user following that advice would
  // trade one rejected model for another.
  test('a Codex agent is told to remove the field, never to set inherit', () => {
    useWorkspace({ agents: { 'frost': agentFile({ name: 'frost', displayName: 'Frost', type: 'specialist', order: 3, reportsTo: 'chief-of-staff', runtime: 'codex', model: 'gpt-nope' }) } });
    const card = captureCard({ agentId: 'frost', processId: 'p4', runtime: 'codex' });
    assert.match(card.content, /^Codex rejected/, 'names the runtime that actually refused');
    assert.match(card.content, /Remove the `model:` field/, "Codex's escape hatch is omission");
    assert.doesNotMatch(card.content, /inherit/,
      'inherit is a Claude Code value and would fail again on Codex');
  });

  test('a Claude Code agent is offered inherit', () => {
    useWorkspace({ agents: { 'content-lead': agentFile({ name: 'content-lead', displayName: 'Wren', type: 'specialist', order: 2, reportsTo: 'chief-of-staff' }) } });
    const card = captureCard({ agentId: 'content-lead', processId: 'p5', runtime: 'claude' });
    assert.match(card.content, /^Claude Code rejected/);
    assert.match(card.content, /`inherit`/, 'where inherit is the value that works');
  });

  // Both synthesised agents now inherit, so a model error on one means the
  // RUNTIME's own default was refused. Telling the user to set a model on an
  // agent with no file is advice they cannot follow, and offering `inherit` is
  // advice they are already taking.
  test('an agent with no file is told the problem is outside the workspace', () => {
    useWorkspace({ claudeMd: '# Juno - Your Chief of Staff\n\nHello.' });
    const card = captureCard({ agentId: 'default', processId: 'p3', runtime: 'claude' });
    assert.doesNotMatch(card.content, /\.md/, 'there is no file to name, so it must not invent one');
    assert.doesNotMatch(card.content, /Set `model:`/, 'there is no frontmatter to set it in');
    assert.match(card.content, /nothing to change in the workspace/,
      'the fix is the runtime configuration, and the card must say so');
  });

  // Doc is rewritten from source on every workspace open, so an edit there does
  // not survive. Naming it would send the user to do work that is undone.
  test('a Rundock-managed agent is not offered as a file to edit', () => {
    useWorkspace({ agents: standardTeam() });
    const doc = srv.discoverAgents().find(a => a.id === 'rundock-guide');
    assert.ok(doc, 'precondition: Doc is present');
    const card = captureCard({ agentId: 'rundock-guide', processId: 'p6', runtime: 'claude' });
    assert.doesNotMatch(card.content, /Set `model:`/,
      'an edit to a managed file is overwritten on the next workspace open');
    assert.match(card.content, /managed by Rundock|nothing to change in the workspace/);
  });
});

// Issue #307, found by a strategic re-review rather than by a test. `inherit`
// means "pass no --model", which is a Claude Code concept. Codex takes the
// model field verbatim (lib/runtime/codex-glue.js openCodexThread), so the word
// would reach it as a literal model name and the agent could never start. Three
// separate prose files were relied on to prevent that; this makes it true in
// code, where it cannot drift.
describe('inherit across runtimes', () => {
  // The two files must be indistinguishable, so the comparison IS the
  // assertion. Asserting each separately against a remembered `null` would
  // still pass if one drifted and the expectation drifted with it.
  test('on Codex, naming no model and naming inherit resolve identically', () => {
    useWorkspace({ agents: {
      silent: agentFile({ name: 'silent', displayName: 'Silent', type: 'specialist', order: 3,
        reportsTo: 'chief-of-staff', runtime: 'codex' }),
      spoken: agentFile({ name: 'spoken', displayName: 'Spoken', type: 'specialist', order: 4,
        reportsTo: 'chief-of-staff', runtime: 'codex', model: 'inherit' }),
    } });
    const agents = srv.discoverAgents();
    const silent = agents.find(x => x.id === 'silent');
    const spoken = agents.find(x => x.id === 'spoken');
    assert.strictEqual(silent.runtime, 'codex');
    assert.strictEqual(spoken.runtime, 'codex');
    assert.strictEqual(spoken.model, silent.model,
      'saying nothing and saying inherit are the same statement on Codex too');
    assert.ok(!String(spoken.model || '').toLowerCase().includes('inherit'),
      'and the literal word never survives to be sent as a model name');
  });

  test('the same normalisation survives case and whitespace', () => {
    useWorkspace({ agents: {
      frost: agentFile({ name: 'frost', displayName: 'Frost', type: 'specialist', order: 3,
        reportsTo: 'chief-of-staff', runtime: 'codex', model: ' Inherit ' }),
    } });
    assert.strictEqual(srv.discoverAgents().find(x => x.id === 'frost').model, null);
  });

  test('a Codex agent naming a real model still keeps it', () => {
    useWorkspace({ agents: {
      frost: agentFile({ name: 'frost', displayName: 'Frost', type: 'specialist', order: 3,
        reportsTo: 'chief-of-staff', runtime: 'codex', model: 'gpt-5-codex' }),
    } });
    assert.strictEqual(srv.discoverAgents().find(x => x.id === 'frost').model, 'gpt-5-codex',
      'normalising inherit must not swallow a model the user deliberately named');
  });

  test('a Claude Code agent keeps inherit, which is where it means something', () => {
    useWorkspace({ agents: {
      vale: agentFile({ name: 'vale', displayName: 'Vale', type: 'specialist', order: 4,
        reportsTo: 'chief-of-staff', model: 'inherit' }),
    } });
    assert.strictEqual(srv.discoverAgents().find(x => x.id === 'vale').model, 'inherit');
  });
});
