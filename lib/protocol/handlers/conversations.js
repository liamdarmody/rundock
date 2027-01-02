'use strict';
// WS handlers: conversation metadata, lists, and last-active persistence.
// Extracted verbatim from server.js. Persistence primitives are lib-owned
// (direct require); the live process map, message-count/search capabilities
// are root-owned and injected via ctx. Workspace read at USE time.
const { getWorkspace } = require('../../config.js');
const {
  readConversations, writeConversations,
  readLists, writeLists, deleteListEverywhere,
  readState, writeState,
} = require('../../store/persistence.js');
const fs = require('fs');
const path = require('path');
const { loadTranscript, transcriptDir } = require('../../store/transcripts.js');
const { isExpired } = require('../../runtime/missing-session.js');
const { deleteAttachments } = require('../../attachments/store.js');
const { filesLeft, whenReceived } = require('../../attachments/receive.js');
// ONE IMPLEMENTATION OF THE RESTORE RULE, used by the server here and by the
// view in the browser. It was written twice before, and the two copies
// disagreed: the server preserved the specialist on disk while the client sent
// the next message to the orchestrator. Requiring a public/ module from lib is
// the shape this repository already uses for a rule both sides need, as in
// lib/packages/import-plan.js.
const { restoredActiveAgentId } = require('../../../public/delegation-restore.js');
const { stripConnectorIssues } = require('../../../public/markers.js');

function handleGetConversations(ctx, ws, msg) {
  if (!getWorkspace()) return;
  // Clean up empty conversations (no sessionId means no message was ever sent)
  // Only remove if older than 5 minutes to avoid race with sessionId assignment
  const convos = readConversations();
  const fiveMinAgo = Date.now() - 5 * 60 * 1000;
  // A TRANSCRIPT IS A MESSAGE THAT WAS SENT, with or without a session. A
  // conversation whose only session Claude Code removed has no session id
  // left, and it is still a conversation: deleting it as never used would lose
  // its title and its history from the sidebar for good.
  const hasTranscript = (c) => fs.existsSync(path.join(transcriptDir(), `${c.id}.json`));
  // A LEAD THE PERSON ALLOWED HELPERS FOR is kept too. Only the server writes
  // that list, and only on the person's yes, which may come before the window
  // has saved anything; deleting the record would ask them again.
  const allowedHelpers = (c) => Array.isArray(c.helpersAllowed) && c.helpersAllowed.length > 0;
  // So is a Codex lead whose first helpers were marked for the notice
  // (lib/delegation/helpers.js), or the next batch would be marked again.
  const noticedHelpers = (c) => Array.isArray(c.helpersNoticed) && c.helpersNoticed.length > 0;
  const cleaned = convos.filter(c => c.sessionId || hasTranscript(c) || allowedHelpers(c) || noticedHelpers(c) || new Date(c.lastActiveAt || c.createdAt).getTime() > fiveMinAgo);
  let convosChanged = cleaned.length < convos.length;
  // A record that only holds outcomes or open cards no window has saved yet (lib/agents/team-notes.js),
  // or the leads allowed helpers (lib/delegation/helpers.js), is not a conversation a window can show;
  // it is kept on disk and left out of the list.
  const outcomesOnly = new Set(cleaned.filter((c) => Object.keys(c).every((k) => k === 'id' || k === 'teamOutcomes' || k === 'teamCards' || k === 'helpersAllowed' || k === 'helpersNoticed')).map((c) => c.id));
  // Reconcile activeAgentId on load, on an OBSERVED HANDBACK rather than on the
  // absence of a process.
  //
  // WHY ABSENCE IS NOT EVIDENCE. The process map is in memory and dies with the
  // server. After a page reload the delegate is still parked and reported idle,
  // so "no process" did mean "the delegate finished". After a RELAUNCH it means
  // nothing at all, and reading it as a finished delegation recorded every
  // in-flight one as done, wrote that to disk, and sent the orchestrator back to
  // ask a specialist for work it had already delivered. Reported by a daily user.
  //
  // `delegationReturned` is written when a handback is actually seen, so the two
  // cases the old rule could not tell apart are now distinct: a delegate that
  // handed back, and an app that quit. A live process is still skipped, because
  // a running delegate's pointer is legitimate whatever the flag says.
  for (const c of cleaned) {
    // A live delegate's pointer is legitimate whatever the record says, so a
    // conversation with a running process is left alone entirely.
    if (ctx.processes.has(c.id)) continue;
    const restored = restoredActiveAgentId(c);
    if (c.activeAgentId && c.activeAgentId !== restored) {
      c.activeAgentId = restored;
      convosChanged = true;
    }
  }
  // Persist at most once per load, and only when something changed
  // (previously wrote unconditionally, up to twice per load).
  if (convosChanged) writeConversations(cleaned);
  // Strip markdown formatting for plain-text previews (mirrors frontend stripMd)
  function stripMdServer(t) {
    return t
      .replace(/\*\*(.*?)\*\*/g, '$1')       // bold
      .replace(/\*(.*?)\*/g, '$1')            // italic *
      .replace(/_(.*?)_/g, '$1')              // italic _
      .replace(/~~(.*?)~~/g, '$1')            // strikethrough
      .replace(/`([^`]+)`/g, '$1')            // inline code
      .replace(/^#+\s*/gm, '')                // headings
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // links
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2') // wikilinks with alias
      .replace(/\[\[([^\]]+)\]\]/g, '$1')     // wikilinks
      .replace(/==(.*?)==/g, '$1')             // highlights
      .replace(/^[\s]*[-*+]\s/gm, '');         // list markers
  }
  // Enrich each conversation for sidebar/profile display. Two passes:
  //   1. messageCount: sum of user/assistant chat-bubble turns across
  //      every Claude Code session JSONL the conversation touches. This
  //      is the canonical source: Rundock's own transcript only covers
  //      messages emitted after appendTranscript started running and is
  //      partial or missing for older conversations.
  //   2. lastAgentId / lastMessagePreview: still sourced from the
  //      transcript, which is the only place the orchestrator/specialist
  //      attribution is recorded for the last visible turn.
  for (const c of cleaned) {
    try { c.messageCount = ctx.store.countConversationMessages(c); }
    catch (e) { c.messageCount = 0; }
    // Whether there is history to show when no session is left to read it from.
    c.hasTranscript = hasTranscript(c);
    // A held catch-up is the server's own, for the next process it starts:
    // never sent to a window, which has no use for it and never saves it back.
    delete c.freshCatchUp;
    delete c.teamOutcomes;
    delete c.teamCards;
    delete c.helpersAllowed;
    delete c.helpersNoticed;
    try {
      const transcript = loadTranscript(c.id);
      if (!transcript || !transcript.length) continue;
      for (let i = transcript.length - 1; i >= 0; i--) {
        const entry = transcript[i];
        if (entry.role === 'agent' && entry.text) {
          c.lastAgentId = entry.agent || null;
          c.lastMessagePreview = stripMdServer(
            stripConnectorIssues(entry.text)
              .replace(/<!-- RUNDOCK:(?:SAVE|CREATE)_AGENT name=[\w-]+ -->[\s\S]*?<!-- \/RUNDOCK:(?:SAVE|CREATE)_AGENT -->/g, '')
              .replace(/<!-- RUNDOCK:SAVE_SKILL name=[\w-]+ -->[\s\S]*?<!-- \/RUNDOCK:SAVE_SKILL -->/g, '')
              .replace(/<!--[\s\S]*?-->/g, '')
              .replace(/\n/g, ' ')
              .replace(/^(\s*\[[^\]]+\]\s*)+/, '')
          ).trim().substring(0, 80);
          break;
        }
      }
    } catch (e) { /* preview enrichment is best-effort */ }
  }
  const lastActiveConversationId = readState().lastActiveConversationId || null;
  ws.send(JSON.stringify({ type: 'conversations', conversations: cleaned.filter((c) => !outcomesOnly.has(c.id)), lastActiveConversationId }));
}

function handleSetLastActiveConversation(ctx, ws, msg) {
  if (!getWorkspace()) return;
  const state = readState();
  if (msg.id) state.lastActiveConversationId = msg.id;
  else delete state.lastActiveConversationId;
  writeState(state);
}

function handleSaveConversation(ctx, ws, msg) {
  if (!getWorkspace() || !msg.conversation || !msg.conversation.id) return;
  const convos = readConversations();
  const idx = convos.findIndex(c => c.id === msg.conversation.id);
  // SERVER-OWNED, AND CARRIED FORWARD RATHER THAN ACCEPTED FROM THE CLIENT.
  //
  // This rebuilds the record from a whitelist and replaces the whole entry, so a
  // field the whitelist forgets is silently dropped. delegationReturned is
  // written by the engine when it observes a handback, and the client sends
  // save_conversation after essentially every turn: left out, a rename, a pin or
  // an ordinary finished turn would wipe the one signal that says a delegation
  // ended, and the conversation would stay pointed at a specialist that had
  // already handed back.
  //
  // Taken from the STORED record, never from the message. The client has no
  // business asserting that a handback happened; only the engine observes one.
  const stored = idx >= 0 ? convos[idx] : null;
  // Only persist metadata, never message content
  const entry = {
    id: msg.conversation.id,
    agentId: msg.conversation.agentId,
    delegationReturned: stored ? stored.delegationReturned === true : false,
    activeAgentId: msg.conversation.activeAgentId || null,
    // A SESSION CLAUDE CODE HAS SAID IT NO LONGER HAS IS NEVER WRITTEN BACK.
    // The server forgets it the moment it is refused, and a window that has
    // not heard yet (a save already in flight, a second window) would
    // otherwise put it straight back for the next delegation to resume.
    sessionId: isExpired(msg.conversation.sessionId) ? null : (msg.conversation.sessionId || null),
    sessionIds: (msg.conversation.sessionIds || []).filter(s => !(s && isExpired(s.sessionId))),
    title: msg.conversation.title,
    status: msg.conversation.status || 'active',
    pinned: msg.conversation.pinned || false,
    pinnedAt: msg.conversation.pinnedAt || null,
    listIds: Array.isArray(msg.conversation.listIds) ? msg.conversation.listIds.filter(x => typeof x === 'string') : [],
    createdAt: msg.conversation.createdAt || new Date().toISOString(),
    lastActiveAt: new Date().toISOString()
  };
  // A catch-up held for the next message is server-owned too: carried, never
  // taken from the window, or the save that follows a fresh start would drop it.
  if (stored && stored.freshCatchUp !== undefined) entry.freshCatchUp = stored.freshCatchUp;
  // So are the team outcomes waiting for the next turn (lib/agents/team-notes.js).
  if (stored && stored.teamOutcomes !== undefined) entry.teamOutcomes = stored.teamOutcomes;
  if (stored && stored.teamCards !== undefined) entry.teamCards = stored.teamCards;
  // And the leads the person allowed to start helpers: only the server writes them.
  if (stored && stored.helpersAllowed !== undefined) entry.helpersAllowed = stored.helpersAllowed;
  // And the Codex leads whose first helpers were marked for the notice.
  if (stored && stored.helpersNoticed !== undefined) entry.helpersNoticed = stored.helpersNoticed;
  if (idx >= 0) { convos[idx] = entry; } else { convos.unshift(entry); }
  // Cap at 100 conversations
  writeConversations(convos.slice(0, 100));
}

// ── CONVERSATION LISTS: named many-to-many sidebar groupings ──
function handleGetLists(ctx, ws, msg) {
  if (!getWorkspace()) return;
  ws.send(JSON.stringify({ type: 'lists', lists: readLists() }));
}

function handleCreateList(ctx, ws, msg) {
  if (!getWorkspace()) return;
  const name = typeof msg.name === 'string' ? msg.name.trim().slice(0, 60) : '';
  if (!name) return;
  const lists = readLists();
  // Same name twice is a no-op rather than a duplicate pill.
  if (!lists.some(l => l.name.toLowerCase() === name.toLowerCase())) {
    lists.push({ id: 'list-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, createdAt: new Date().toISOString() });
    writeLists(lists);
  }
  ws.send(JSON.stringify({ type: 'lists', lists }));
}

function handleDeleteList(ctx, ws, msg) {
  if (!getWorkspace() || typeof msg.id !== 'string') return;
  deleteListEverywhere(msg.id);
  ws.send(JSON.stringify({ type: 'lists', lists: readLists() }));
}

// The conversation's own delete always completes: its attachments go after
// the messages with files already on their way, and a refusal to remove them
// only adds a notice. The dispatcher ignores the returned promise, so every
// error is caught here.
async function handleDeleteConversation(ctx, ws, msg) {
  try {
    await deleteConversation(ctx, ws, msg);
  } catch (e) {
    console.error('[Conversations] delete failed:', e && e.message);
  }
}

async function deleteConversation(ctx, ws, msg) {
  const workspace = getWorkspace();
  if (!workspace || !msg.id) return;
  const convos = readConversations().filter(c => c.id !== msg.id);
  writeConversations(convos);
  // Drop the conversation's rows from the search index, so a deleted
  // conversation no longer appears in results.
  const engine = ctx.store.ensureSearchEngine();
  if (engine) {
    try { engine.removeConversation(msg.id); } catch (e) { /* rebuild covers it */ }
  }
  await whenReceived(msg.id);
  const kept = await deleteAttachments(workspace, msg.id).then(() => false,
    (e) => !!e && e.code === 'delete-refused' && filesLeft(workspace, msg.id));
  ws.send(JSON.stringify({ type: 'conversation_deleted', id: msg.id }));
  if (kept) {
    ws.send(JSON.stringify({ type: 'conversation_files_kept', id: msg.id,
      text: `Rundock deleted the conversation but couldn't remove its attached files. They're still in .rundock/attachments/${msg.id}/.` }));
  }
}

module.exports = { handleGetConversations, handleSetLastActiveConversation, handleSaveConversation, handleGetLists, handleCreateList, handleDeleteList, handleDeleteConversation };
