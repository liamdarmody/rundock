'use strict';
// A CONNECTOR AN AGENT COULDN'T USE IS NAMED IN ITS CONVERSATION.
//
// An agent that couldn't use a connector (an MCP server) ends its reply with a
// CONNECTOR_ISSUE marker. The marker only says the agent had trouble, and the
// agent may be repeating somebody else's words, so nothing it wrote is shown:
// its name picks one connector from Claude Code's own list, and the card's
// name and what it says both come from that list. A connector that is
// connected, one that is not listed and a name that fits two get no card.
//
// The windows draw the card (addConnectorCard in public/views/chat.js).
const { scanConnectorIssues } = require('../../public/markers.js');
const { getWorkspace } = require('../config.js');
const { connectorStatuses } = require('../runtime/connector-wait.js');

// A connector's name as its tools carry it: an account connector, listed as
// "claude.ai Example", has tools named `mcp__claude_ai_Example__...`.
/** @param {string} name */
const comparable = (name) => name.replace(/^claude(?:\.ai |_ai_)/i, '').toLowerCase().replace(/[^\p{L}\p{Nd}]/gu, '_');

/**
 * The cards for the connectors a reply names, each once.
 * @param {string[]} names as the agent wrote them
 * @param {{name: string, status: string}[]} listed as Claude Code lists them
 */
function cardsFor(names, listed) {
  const cards = new Map();
  for (const name of names) {
    const fits = listed.filter((c) => comparable(c.name) === comparable(name));
    if (fits.length !== 1 || fits[0].status === 'connected') continue;
    cards.set(fits[0].name, { name: fits[0].name, lapsed: fits[0].status === 'needs-auth' });
  }
  return [...cards.values()];
}

// The replies whose answer is still to come, oldest first. An answer can come
// after a newer reply's, which then counts for each connector that reply named.
/** @type {{conversationId: string, names: string[]}[]} */
const unanswered = [];

/**
 * The connector a routine's final message says it couldn't use, when Claude
 * Code gave its sign-in as lapsed: the first, as Claude Code lists it, or null.
 * @param {string} text the message
 * @param {{name: string, status: string}[] | null} listed what the run's process last listed
 */
function lapsedIn(text, listed) {
  const card = cardsFor(scanConnectorIssues(text), listed || []).find((c) => c.lapsed);
  return card ? card.name : null;
}

/**
 * Send the cards a stored reply calls for, once its process has answered.
 * Called before the process is ended, where the reply ends it.
 * @param {any} entry the process entry whose reply it is
 * @param {string} text the reply
 * @param {string} conversationId
 * @param {(payload: string) => void} send to every window
 */
function showConnectorCards(entry, text, conversationId, send) {
  const names = scanConnectorIssues(text);
  if (!names.length) return;
  const { agentId } = entry;
  const reply = { conversationId, names };
  unanswered.push(reply);
  const workspace = getWorkspace();
  connectorStatuses(entry.process, (listed) => {
    const older = unanswered.slice(0, unanswered.indexOf(reply)).filter((r) => r.conversationId === conversationId);
    unanswered.splice(unanswered.indexOf(reply), 1);
    if (getWorkspace() !== workspace) return; // the conversation is another workspace's
    if (!listed) return; // no answer, so an older reply's still counts
    const settled = reply.names.map(comparable);
    for (const r of older) r.names = r.names.filter((name) => !settled.includes(comparable(name)));
    for (const card of cardsFor(reply.names, listed)) {
      send(JSON.stringify({ type: 'system', subtype: 'connector_issue', ...card, _agent: agentId, _conversationId: conversationId }));
    }
  });
}

module.exports = { cardsFor, lapsedIn, showConnectorCards };
