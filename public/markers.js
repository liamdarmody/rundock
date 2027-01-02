'use strict';
// RUNDOCK response-marker scanning. Pure decision logic, extracted from
// handleResult in app.js so it is unit-testable under node --test (the same
// UMD pattern as code-language.js: loads as a classic script in the browser,
// requires directly in Node).
//
// Agents drive real orchestration from their response text: HTML-comment
// markers request agent/skill saves and deletes, delegation handoffs, and
// delegation returns. This module turns raw response text into typed
// actions; the caller (app.js) owns the WebSocket sends and DOM effects.
//
// Behaviour contract (pinned by test/unit/markers.test.js):
//   - SAVE and legacy CREATE agent markers both upsert.
//   - Code fences directly inside a save block, of backticks or tildes, are
//     cosmetic formatting and are stripped; inner fences in the body are
//     preserved (fences are NOT parsing delimiters, so frontmatter templates
//     with fenced examples survive intact). The closing fence goes
//     only with an opening one, and only when it is the same character and at
//     least as long, so a body that ends with its own fenced block keeps it.
//   - Action order matches the historical scan order: agent saves, skill
//     saves, skill deletes, agent deletes, in text order within each kind.
//   - DELEGATE honours the FIRST marker only; RETURN is a boolean.
//   - Only a marker is an action. An agent file shown without one, fenced
//     or not, is text, so a reply that previews a file saves nothing.
(/** @param {any} root @param {() => object} factory */ function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RundockMarkers = factory();
}(typeof self !== 'undefined' ? self : this, function () {

  // Strip a single cosmetic code fence wrapping a save block's content. A
  // closing fence is the wrapper's only when an opening fence starts the
  // content, and only when it is the same character and at least as long: a
  // body that ends with its own fenced block keeps its last fence.
  /** @param {string} content */
  function stripCosmeticFence(content) {
    // The pattern stops at the fence characters: with the rest of the line in
    // it, a long run with no line break was read again from every length.
    const opening = /^(?:`{3,}|~{3,})/.exec(content);
    const lineBreak = content.indexOf('\n');
    if (!opening) return content.trim();
    if (lineBreak === -1) return '';
    const body = content.slice(lineBreak + 1);
    const lastLine = body.trimEnd().lastIndexOf('\n') + 1;
    // Read from the untrimmed body: only spaces and tabs may follow a closing
    // fence, and a carriage return there is part of the line ending.
    const last = /^(`+|~+)[ \t]*\r?(?:\n|$)/.exec(body.slice(lastLine));
    const closes = last !== null && last[1].startsWith(opening[0]);
    return (closes ? body.slice(0, lastLine) : body).trim();
  }

  // The text with every SAVE block taken out, body and all.
  /** @param {string} t */
  function withoutSaveBlocks(t) {
    return t
      .replace(/<!-- RUNDOCK:(?:SAVE|CREATE)_AGENT name=[\w-]+ -->[\s\S]*?<!-- \/RUNDOCK:(?:SAVE|CREATE)_AGENT -->/g, '')
      .replace(/<!-- RUNDOCK:SAVE_SKILL name=[\w-]+ -->[\s\S]*?<!-- \/RUNDOCK:SAVE_SKILL -->/g, '')
      .replace(/<!-- RUNDOCK:SAVE_CONNECTOR name=[\w.-]+ -->[\s\S]*?<!-- \/RUNDOCK:SAVE_CONNECTOR -->/g, '');
  }

  // The connectors a reply says its agent couldn't use, as it names them. The
  // name is the agent's, so it only picks one the runtime lists
  // (lib/agents/connector-cards.js). It can hold spaces and dots, is bounded,
  // and never runs into another comment. One quoted in a SAVE block is text.
  /** @param {string} text @returns {string[]} */
  function scanConnectorIssues(text) {
    const t = typeof text === 'string' ? withoutSaveBlocks(text) : '';
    return [...t.matchAll(/<!-- RUNDOCK:CONNECTOR_ISSUE name=((?:(?!<!--|-->)[^\r\n]){1,200}?) -->/g)].map((m) => m[1]);
  }

  // Remove them all, including one the scan above would not read. One with no
  // end goes up to the next comment, or to the end of the text.
  /** @param {string} t */
  function stripConnectorIssues(t) {
    return t.replace(/<!--\s*RUNDOCK:CONNECTOR_ISSUE\b(?:(?!<!--)[\s\S])*?(?:-->|(?=<!--)|$)/g, '');
  }

  // Scan response text for RUNDOCK markers. Returns:
  //   {
  //     actions: [{ kind: 'save_agent'|'save_skill'|'delete_skill'|'delete_agent',
  //                 name, content? }],   // content on saves only
  //     delegation: { targetAgent, context } | null,
  //     hasReturn: boolean,
  //   }
  /** @param {string} text */
  function scanMarkers(text) {
    const actions = [];
    const t = typeof text === 'string' ? text : '';

    // SAVE_AGENT and CREATE_AGENT markers (both upsert).
    const agentMarkerPattern = /<!-- RUNDOCK:(?:SAVE|CREATE)_AGENT name=([\w-]+) -->\n([\s\S]*?)<!-- \/RUNDOCK:(?:SAVE|CREATE)_AGENT -->/g;
    let match;
    while ((match = agentMarkerPattern.exec(t)) !== null) {
      actions.push({ kind: 'save_agent', name: match[1], content: stripCosmeticFence(match[2]) });
    }

    // SAVE_SKILL markers (same fence handling).
    const skillMarkerPattern = /<!-- RUNDOCK:SAVE_SKILL name=([\w-]+) -->\n([\s\S]*?)<!-- \/RUNDOCK:SAVE_SKILL -->/g;
    while ((match = skillMarkerPattern.exec(t)) !== null) {
      actions.push({ kind: 'save_skill', name: match[1], content: stripCosmeticFence(match[2]) });
    }

    // SAVE_CONNECTOR markers. A connector is the one thing a workspace can be
    // wired to that an agent CANNOT write for itself: Claude Code protects
    // .mcp.json wherever it lives, so a file tool is refused in any workspace.
    // The agent says what it wants written and Rundock writes it, which is the
    // same division the agent and skill markers already use.
    //
    // The name is looser than a slug on purpose: a connector's name is whatever
    // the server is called, and real ones carry dots and underscores. The
    // handler validates it against what .mcp.json can actually hold.
    const connectorMarkerPattern = /<!-- RUNDOCK:SAVE_CONNECTOR name=([\w.-]+) -->\n([\s\S]*?)<!-- \/RUNDOCK:SAVE_CONNECTOR -->/g;
    while ((match = connectorMarkerPattern.exec(t)) !== null) {
      actions.push({ kind: 'save_connector', name: match[1], content: stripCosmeticFence(match[2]) });
    }

    // DELETE markers (name only). Scanned over the text with SAVE block spans
    // masked out, so a DELETE marker quoted inside a save body (documentation,
    // an echoed template) is not executed as a live delete.
    const deleteScanText = withoutSaveBlocks(t);
    const deleteSkillPattern = /<!-- RUNDOCK:DELETE_SKILL name=([\w-]+) -->/g;
    while ((match = deleteSkillPattern.exec(deleteScanText)) !== null) {
      actions.push({ kind: 'delete_skill', name: match[1] });
    }
    const deleteConnectorPattern = /<!-- RUNDOCK:DELETE_CONNECTOR name=([\w.-]+) -->/g;
    while ((match = deleteConnectorPattern.exec(deleteScanText)) !== null) {
      actions.push({ kind: 'delete_connector', name: match[1] });
    }
    const deleteAgentPattern = /<!-- RUNDOCK:DELETE_AGENT name=([\w-]+) -->/g;
    while ((match = deleteAgentPattern.exec(deleteScanText)) !== null) {
      actions.push({ kind: 'delete_agent', name: match[1] });
    }

    // DELEGATE: orchestrator hands off to another agent. First marker wins.
    const delegateMatch = t.match(/<!-- RUNDOCK:DELEGATE agent=([\w-]+) -->\n?([\s\S]*?)<!-- \/RUNDOCK:DELEGATE -->/);
    const delegation = delegateMatch
      ? { targetAgent: delegateMatch[1], context: delegateMatch[2].trim() }
      : null;

    // RETURN: delegate signals task complete.
    const hasReturn = /<!-- RUNDOCK:RETURN -->/.test(t);

    return { actions, delegation, hasReturn };
  }

  // Remove marker syntax from display text: RETURN markers, whole
  // SAVE_AGENT/SAVE_SKILL blocks, DELETE lines and connector issues.
  /** @param {string} t */
  function stripMarkers(t) {
    // EVERY HANDOFF MARKER, not the one that came first. A marker left in the
    // text reaches two places it should not: the handback payload an
    // orchestrator is given as the specialist's "final message", and the
    // preview line a person reads in the conversation list. COMPLETE was
    // already missing here before CONTINUE was added, which is how a list of
    // literals drifts from the list the resolver actually recognises.
    return stripConnectorIssues(t)
      .replace(/<!-- RUNDOCK:RETURN -->/g, '')
      .replace(/<!-- RUNDOCK:COMPLETE -->/g, '')
      .replace(/<!-- RUNDOCK:CONTINUE -->/g, '')
      .replace(/<!-- RUNDOCK:(?:SAVE|CREATE)_AGENT name=[\w-]+ -->[\s\S]*?<!-- \/RUNDOCK:(?:SAVE|CREATE)_AGENT -->/g, '')
      .replace(/<!-- RUNDOCK:SAVE_SKILL name=[\w-]+ -->[\s\S]*?<!-- \/RUNDOCK:SAVE_SKILL -->/g, '')
      .replace(/<!-- RUNDOCK:DELETE_(?:SKILL|AGENT) name=[\w-]+ -->/g, '');
  }

  // Remove a DELEGATE marker AND everything after it: once an orchestrator
  // delegates, any trailing text belongs to the handoff, not the user.
  /** @param {string} t */
  function stripDelegateTail(t) {
    return t.replace(/<!-- RUNDOCK:DELEGATE agent=[\w-]+ -->\n?[\s\S]*/g, '');
  }

  return { scanMarkers, scanConnectorIssues, stripConnectorIssues, stripMarkers, stripDelegateTail };
}));
