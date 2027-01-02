'use strict';
// Chat view (app.js section 9 plus the session-history and permission-UI
// subsections), extracted verbatim as a Foundations view module. Same UMD
// pattern as markers.js (node-requireable, window-attached); additionally
// republishes every function on the root object, because classic-script
// function declarations were window properties and the callers rely on that:
// the static inline handlers (sendMessage, cancelProcessing, copyAuthCmd), the
// WS dispatch and its effect executors (startProcessing, finishProcessing,
// handleActiveProcesses, handlePermissionRequest, renderSessionHistory,
// addAgentMsg, addSystemMsg, renderAuthErrorCard, the three Codex cards,
// formatToolName, buildActivitySummary, scrollBottom), the conversations view
// (dispatchMessage, setupChat's send-button wiring, renderPendingPermissionCards),
// and the composer's keydown listener (sendMessage).
//
// Shared state stays in app.js and is reached through the global lexical
// environment at call time: ws, agents, conversations, activeConversation,
// convoState, currentView, workingConvos, unread, agentLastActivity, and the
// two permission stores pendingPermissions and pendingPermissionsByConvo (the
// WS dispatch reads them for the permission-timeout and cancel sweeps, so they
// keep their declarations there). userScrolledUp stays for the same reason:
// the DOMContentLoaded scroll listener writes it. Helpers reached the same
// way: esc, formatMd, formatTimeAgo, stripRundockMarkers, getConvoState,
// persistConversation, renderConvoList, updateUnreadBadge, updateWorkingBadge,
// tryMessageAnchor, and the classic-script globals RundockPermissions,
// RundockConversationState and RundockChatMarkup.
//
// buildDelegationDivider moved the other way, from app.js into this module,
// once the markup came out of it: it renders a thread element, and both of its
// other callers (the agent_switch effect executor in app.js, in-memory replay
// in the conversations view) reach it through the root republication.
//
// alwaysAllowedTools is the one piece of view-local state: the session-level
// "always allow" grant set has no reader outside the permission cards, and a
// bare Set allocation keeps the factory side-effect-free.
//
// Every function body is byte-identical to the app.js original at column 0.
(/** @param {any} root @param {() => object} factory */ function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.RundockChatView = factory();
    Object.assign(root, root.RundockChatView);
  }
}(typeof self !== 'undefined' ? self : this, function () {

// Core send helper: pushes a message to server, updates UI, persists metadata
function dispatchMessage(convo, text) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  addUserMsg(text, true, convo.id);
  convo.messages.push({ role: 'user', content: text, timestamp: new Date().toISOString() });
  // Promote from "Previous" to current session when user sends a message
  if (convo.persisted) {
    convo.persisted = false;
    convo.status = 'active';
    renderConvoList();
  }
  startProcessing(convo.id);

  let content = text;

  // Use the last-active agent (e.g. a delegate) if available, otherwise the conversation's base agent.
  // Also resolve the correct session ID for that agent so --resume loads the right context.
  const state = getConvoState(convo.id);
  const resumeAgent = state.activeAgentId || convo.agentId;
  const resumeSessionId = RundockConversationState.resumeSessionFor(convo, resumeAgent);
  const chatMsg = { type: 'chat', content, agent: resumeAgent, conversationId: convo.id };
  if (resumeSessionId) chatMsg.sessionId = resumeSessionId;
  ws.send(JSON.stringify(chatMsg));
  persistConversation(convo);
}

function sendMessage() {
  const input=document.getElementById('msg-input'),text=input.value.trim();
  if(!activeConversation||!ws) return;
  const state = getConvoState(activeConversation.id);
  if(!sendReady(text)||state.isProcessing) return;
  // If the user is continuing a conversation that was marked Done, treat the
  // new message as an implicit reactivation: flip the status back to active so
  // the conversation moves out of the Done section, the badge updates in the
  // chat header, and persistConversation downstream writes the change to disk.
  if (activeConversation.status === 'archived') {
    activeConversation.status = 'active';
    const statusEl = document.getElementById('chat-convo-status');
    if (statusEl) {
      const stateLabel = statusEl.querySelector('.state-label');
      const actionLabel = statusEl.querySelector('.action-label');
      if (stateLabel) stateLabel.textContent = 'Active';
      if (actionLabel) actionLabel.textContent = '→ Archive';
      statusEl.className = 'chat-convo-status active-convo';
    }
  }
  // Bump lastActiveAt locally so the next renderConvoList sort reflects this
  // activity immediately. Without this, the sidebar sort relies on a value
  // that only refreshes when get_conversations re-fetches (workspace open or
  // reload), so a freshly-active conversation stays at its old position in
  // Pinned or in its tier within Active. The server still stamps its own
  // value on save_conversation; the local bump just keeps the client in sync.
  activeConversation.lastActiveAt = new Date().toISOString();
  const promptsEl=document.getElementById('chat-prompts'); if(promptsEl) promptsEl.remove();
  const titleText = text || firstAttachedName(activeConversation.id);
  if(activeConversation.messages.filter(m=>m.role==='user').length===0 && !activeConversation.isSetup) { activeConversation.title=titleText.substring(0,50)+(titleText.length>50?'...':''); document.getElementById('chat-title-input').value=activeConversation.title; renderConvoList(); }
  if (sendWithFiles(activeConversation, text)) return;
  input.value=''; input.style.height='44px'; document.getElementById('send-btn').classList.remove('active');
  dispatchMessage(activeConversation, text);
}
function startProcessing(convoId) {
  const state = getConvoState(convoId);
  state.isProcessing=true; state.latestText=''; state.latestAgentId=null;
  state.lastStreamActivity = Date.now();
  // Safety net: if no streaming activity for 90s, auto-finish to prevent stuck UI.
  // The decision (watchdogVerdict) lives in conversation-state.js where it is
  // unit-tested; each tick re-reads the LIVE state via getConvoState. Never
  // decide on the `state` object captured above: reduce() returns fresh state
  // objects and the glue reassigns convoState[convoId], so a captured
  // reference is orphaned after the first reduced message, its
  // lastStreamActivity freezes, and every turn longer than 90s would be
  // auto-finished mid-stream. Pinned by test/unit/regression.test.js.
  if(state.processingTimeout) clearInterval(state.processingTimeout);
  state.processingTimeout = setInterval(() => {
    const live = getConvoState(convoId);
    const verdict = RundockConversationState.watchdogVerdict(live, Date.now());
    if(verdict.action === 'stop') { clearInterval(live.processingTimeout); live.processingTimeout=null; return; }
    if(verdict.action === 'finish') {
      console.warn(`[Timeout] convo=${convoId} no streaming activity for ${Math.round(verdict.idleMs/1000)}s, auto-finishing`);
      clearInterval(live.processingTimeout); live.processingTimeout=null;
      finishProcessing(convoId);
    }
  }, 10000);
  workingConvos.add(convoId);
  userScrolledUp = false; // Reset: follow the new response from the start
  renderConvoList();
  const isActive = activeConversation?.id === convoId;
  const convo = conversations.find(c=>c.id===convoId);
  if(isActive) {
    document.getElementById('chat-status').textContent='working...'; document.getElementById('chat-status').classList.add('working');
    const sendBtn = document.getElementById('send-btn');
    sendBtn.disabled = false;
    sendBtn.classList.add('cancel');
    sendBtn.classList.remove('active');
    sendBtn.onclick = cancelProcessing;
    sendBtn.title = 'Stop agent';
    sendBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
    // Input stays enabled during processing so a next message can be drafted.
    // Use the active delegate agent during delegation, otherwise the conversation agent
    const activeId = state.activeAgentId || convo?.agentId;
    const a = (activeId && agents.find(x => x.id === activeId)) || convo?.agent || agents[0];
    // ONE INDICATOR, BECAUSE AN ID MEANS ONE. A second element carrying this
    // id can exist: the tool-status path re-creates the indicator below a
    // streaming message, and a handoff then brings the next agent here to make
    // another. getElementById returns the FIRST match, so the newer agent's
    // tool activity was written into the previous agent's bubble while its own
    // showed a bare "Thinking": Ren fetching pages inside Roo's speech bubble.
    const stale = document.getElementById('thinking-indicator'); if (stale) stale.remove();
    const m=document.getElementById('messages'),d=document.createElement('div'); d.className='msg msg-agent'; d.id='thinking-indicator';
    d.innerHTML=RundockChatMarkup.thinkingIndicatorHtml(a, state.gettingReady);
    m.appendChild(d); scrollBottom();
  }
  // Show working status on the active agent (delegate or conversation agent)
  const statusAgentId = state.activeAgentId || convo?.agentId;
  if(statusAgentId) {
    const s=document.querySelector(`[data-status="${statusAgentId}"]`); if(s){s.textContent='working';s.classList.add('working');}
    const od=document.querySelector(`[data-org-status="${statusAgentId}"]`); if(od) od.classList.add('working');
  }
  updateWorkingBadge();
  if (typeof RundockRoomPanel !== 'undefined') RundockRoomPanel.note(convoId);
}
// Whether a reply that ends may put the cursor in the message field: only when
// no dialog is open and the person is not in another field or control. The
// Stop button counts as free, because the end of the reply turns it into Send.
function messageFieldMayTakeFocus() {
  if (typeof RundockNavShortcuts !== 'undefined' && RundockNavShortcuts.dialogOpen(document)) return false;
  const at = document.activeElement;
  return !at || at === document.body || at === document.documentElement || at.id === 'send-btn';
}
function finishProcessing(convoId) {
  // Read first: redrawing the conversation list below drops the focus from a
  // button in it, which would then look like the focus being nowhere.
  const mayTakeFocus = messageFieldMayTakeFocus();
  const state = getConvoState(convoId);
  state.isProcessing=false; state.currentStreamingMsg=null; state.hasStreamingBubble=false; state.gettingReady=false;
  if(state.processingTimeout) { clearInterval(state.processingTimeout); state.processingTimeout=null; }
  workingConvos.delete(convoId);
  // If user isn't viewing this conversation, mark as unread
  const viewingChat = activeConversation?.id === convoId && currentView === 'chat';
  const convoInWorkspace = conversations.some(c => c.id === convoId);
  if (convoInWorkspace && !viewingChat) {
    unread.markMessage(convoId);
    updateUnreadBadge();
  }
  renderConvoList();
  const isActive = activeConversation?.id === convoId;
  const convo = conversations.find(c=>c.id===convoId);
  // Bump lastActiveAt locally + persist on agent finish so the conversation
  // sorts to the top of its tier (or top of Pinned, if pinned) in the sidebar
  // immediately. The server stamps its own value on save; the local update
  // keeps the next render current without waiting for a get_conversations
  // round-trip.
  if (convo) {
    convo.lastActiveAt = new Date().toISOString();
    persistConversation(convo);
  }

  // A summary still showing as under way when the turn ends never finished.
  clearSummarising(convoId);
  if(isActive) {
    const tt=document.getElementById('thinking-indicator'); if(tt) tt.remove();
    document.getElementById('chat-status').textContent=''; document.getElementById('chat-status').classList.remove('working');
    const sendBtn = document.getElementById('send-btn');
    sendBtn.disabled = sendHeld(convoId);
    sendBtn.classList.remove('cancel');
    sendBtn.onclick = sendMessage;
    sendBtn.title = 'Send message';
    sendBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>';
    sendBtn.style.opacity = '';
    const draftInput = document.getElementById('msg-input');
    draftInput.disabled = false;
    // A message drafted while the agent was responding is now ready to send, so
    // reflect its presence on the Send button.
    sendBtn.classList.toggle('active', sendReady(draftInput.value));
    if (mayTakeFocus) draftInput.focus();
  }
  if(convo) {
    // Clear working status on the active agent (delegate or conversation agent)
    const statusAgentId = state.activeAgentId || convo.agentId;
    agentLastActivity[statusAgentId] = { time: new Date(), label: convo.title };
    const s=document.querySelector(`[data-status="${statusAgentId}"]`);
    if(s){s.textContent=formatTimeAgo(new Date());s.classList.remove('working');}
    const od=document.querySelector(`[data-org-status="${statusAgentId}"]`); if(od) od.classList.remove('working');
  }
  updateWorkingBadge();
  if (typeof RundockRoomPanel !== 'undefined') RundockRoomPanel.note(convoId);
  // Refresh file tree after a short delay to let file writes flush to disk
  setTimeout(() => {
    if(ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'get_files' }));
    }
  }, 500);
}

function cancelProcessing() {
  if (!activeConversation || !ws || ws.readyState !== WebSocket.OPEN) return;
  const state = getConvoState(activeConversation.id);
  if (!state.isProcessing) return;
  const mark = typeof RundockRoomPanel !== 'undefined' ? RundockRoomPanel.stopMark(activeConversation.id) : {};
  ws.send(JSON.stringify({ type: 'cancel', conversationId: activeConversation.id, ...mark }));
  // Immediate visual feedback while waiting for server confirmation
  const statusEl = document.getElementById('thinking-status');
  if (statusEl) statusEl.textContent = 'Cancelling...';
  const sendBtn = document.getElementById('send-btn');
  sendBtn.disabled = true;
  sendBtn.style.opacity = '0.5';
}

// Restore processing state after WebSocket reconnect.
// Server sends active_processes with all running Claude processes.
function handleActiveProcesses(active) {
  const activeConvoIds = new Set(active.map(p => p.conversationId));

  // Restore state for conversations with live processes on the server.
  // Non-idle: actively generating output: restore thinking indicator.
  // Idle: specialist waiting for input: record agent identity so
  // header/placeholder reflect the correct recipient, but no indicator.
  for (const proc of active) {
    const convo = conversations.find(c => c.id === proc.conversationId);
    const state = getConvoState(proc.conversationId);
    if (!convo) continue;
    state.activeProcessId = proc.processId;
    state.gettingReady = proc.gettingReady === true;
    if (proc.agentId) {
      state.activeAgentId = proc.agentId;
      state.delegationActive = !!proc.delegation;
    }
    // The lead's helpers, drawn again; while only they work the lead isn't
    // replying, so Send stays.
    if (proc.helpers && typeof RundockRoomPanel !== 'undefined') RundockRoomPanel.changed(proc.conversationId, proc);
    if (proc.idle || proc.replying === false) continue; // No thinking indicator for idle processes
    if (!state.isProcessing) {
      if (proc.responseText) {
        state.streamingRawText = proc.responseText;
      }
      startProcessing(proc.conversationId);
    }
  }

  // Finish any conversations that the client thought were processing but the server has no process for
  for (const [convoId, state] of Object.entries(convoState)) {
    if (state.isProcessing && !activeConvoIds.has(convoId)) {
      // If we have accumulated response text, save it as a message before clearing
      const convo = conversations.find(c => c.id === convoId);
      if (state.streamingRawText && convo) {
        convo.messages.push({ role: 'agent', content: state.streamingRawText, agentId: convo.agentId, timestamp: new Date().toISOString() });
        // If this conversation is visible, render the text (without thinking bubble)
        if (activeConversation?.id === convoId) {
          const existingStream = state.currentStreamingMsg;
          if (existingStream) {
            const streamEl = existingStream.querySelector('.streaming-text');
            if (streamEl) streamEl.innerHTML = formatMd(state.streamingRawText);
          } else {
            addAgentMsg(state.streamingRawText, convo.agentId, false);
          }
        }
      }
      state.streamingRawText = '';
      finishProcessing(convoId);
      console.log(`[Reconnect] Cleared stale processing for convo=${convoId}`);
    }
  }
}

// UI helpers
function addAgentMsg(text,agentId,anim=true,timestamp=null) {
  const a=agents.find(x=>x.id===agentId)||activeConversation?.agent||agents[0],m=document.getElementById('messages'),d=document.createElement('div');
  d.className='msg msg-agent'; if(!anim)d.style.animation='none';
  const t = timestamp ? new Date(timestamp) : new Date();
  d.innerHTML=RundockChatMarkup.agentMessageHtml(a, formatMd(text), RundockChatMarkup.msgTimeHtml(t));
  m.appendChild(d); scrollBottom(); return d;
}
function addUserMsg(text,anim=true,conversationId) { const m=document.getElementById('messages'),d=document.createElement('div'); d.className='msg msg-user'; if(!anim)d.style.animation='none'; d.innerHTML=RundockChatMarkup.userBubbleHtml(esc(text)); if (typeof RundockSentFiles !== 'undefined') RundockSentFiles.drawSentFiles(d, text, conversationId); m.appendChild(d); scrollBottom(true); }
function addSystemMsg(text) { const m=document.getElementById('messages'),d=document.createElement('div'); d.className='msg-system'; d.textContent=text; m.appendChild(d); scrollBottom(); }

// Build a delegation divider element. Used by live agent_switch (the effect
// executor in app.js), in-memory replay in the conversations view, and history
// replay below. It lived in app.js until the markup came out of it; it is
// chat thread rendering, so it belongs with the rest of the thread.
function buildDelegationDivider(fromAgent, toAgent, opts = {}) {
  const divider = document.createElement('div');
  divider.className = 'msg-delegation handover' + (opts.historyClass ? ' history-msg' : '');
  if (opts.noAnimation) divider.style.animation = 'none';
  divider.innerHTML = RundockChatMarkup.delegationDividerHtml(fromAgent, toAgent, opts.isReturn === true);
  return divider;
}

// The notice for a delegate that stopped before finishing, built from the
// server's line: its first line is the title, the second the reason, and
// anything after them the detail. Every part is set as text, never markup,
// because the names and the detail come from agents. Used live (app.js), in
// the replay when a conversation is opened, and in the history replay below.
function buildDelegateStoppedNotice(content) {
  const SVG = 'http://www.w3.org/2000/svg';
  const n = document.createElement('div');
  n.className = 'msg-stopped';
  n.setAttribute('role', 'status');
  const icon = document.createElementNS(SVG, 'svg');
  for (const [k, v] of [['width', '16'], ['height', '16'], ['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'],
    ['stroke-width', '1.8'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]) icon.setAttribute(k, v);
  const circle = document.createElementNS(SVG, 'circle');
  circle.setAttribute('cx', '12'); circle.setAttribute('cy', '12'); circle.setAttribute('r', '10');
  icon.appendChild(circle);
  for (const d of ['m15 9-6 6', 'm9 9 6 6']) {
    const stroke = document.createElementNS(SVG, 'path');
    stroke.setAttribute('d', d);
    icon.appendChild(stroke);
  }
  n.appendChild(icon);
  const [title = '', reason = '', ...rest] = String(content || '').split('\n');
  const part = (cls, text) => { const el = document.createElement('div'); el.className = cls; el.textContent = text; n.appendChild(el); };
  part('stopped-title', title);
  part('stopped-reason', reason);
  const detail = rest.join('\n');
  if (detail) part('stopped-detail', detail);
  return n;
}

// The notice for a file two helpers of a batch edited, built from the server's
// line: its sentences, and what isn't checked apart from them. Set as text, as
// above: the names and the paths come from agents.
const OVERLAP_UNCHECKED = "Edits made by shell commands aren't checked.";
function buildOverlapNotice(content) {
  const SVG = 'http://www.w3.org/2000/svg';
  const n = document.createElement('div');
  n.className = 'msg-stopped msg-overlap';
  n.setAttribute('role', 'status');
  const icon = document.createElementNS(SVG, 'svg');
  for (const [k, v] of [['width', '16'], ['height', '16'], ['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'],
    ['stroke-width', '1.8'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]) icon.setAttribute(k, v);
  for (const d of ['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3', 'M12 9v4', 'M12 17h.01']) {
    const stroke = document.createElementNS(SVG, 'path');
    stroke.setAttribute('d', d);
    icon.appendChild(stroke);
  }
  n.appendChild(icon);
  const text = String(content || '');
  const told = text.endsWith(OVERLAP_UNCHECKED);
  const part = (cls, words) => { const el = document.createElement('div'); el.className = cls; el.textContent = words; n.appendChild(el); };
  part('overlap-text', told ? text.slice(0, -OVERLAP_UNCHECKED.length).trimEnd() : text);
  if (told) part('overlap-more', OVERLAP_UNCHECKED);
  return n;
}

// Draw either notice at the foot of the open thread, live.
function addOverlapMsg(content) { document.getElementById('messages').appendChild(buildOverlapNotice(content)); scrollBottom(); }
function addDelegateStoppedMsg(content) { document.getElementById('messages').appendChild(buildDelegateStoppedNotice(content)); scrollBottom(); }

// THE CARD SHOWN WHEN CLAUDE CODE'S SESSION HAS EXPIRED (a 401), with one
// button that reconnects it. The desktop app opens a console running `claude`
// through its main process; a browser running from source asks the server to
// (lib/runtime/claude-console.js). The person types nothing. The card cannot
// notice by itself when they have finished: the server learns Claude Code is
// connected only from a turn that works, so the card waits for "I've
// reconnected" and runs that one check then. Where no console can be opened it
// shows the steps to run. Every state is fixed copy, and none says "sign in",
// with one exception: a check that could not start Claude Code because its npm
// package could not be read shows the server's own words for that, as text.
const AUTH_DOCS = '<a href="https://docs.rundock.ai/troubleshooting/authentication" target="_blank" rel="noopener">';
const authTitle = (t, pulse) => `<div class="auth-error-title">${pulse ? '<span class="auth-pulse" aria-hidden="true"></span>' : ''}${t}</div>`;
const authBody = (t) => `<div class="auth-error-body">${t}</div>`;
const authButton = (label, action, ghost) => `<button type="button" class="auth-btn${ghost ? ' auth-btn-ghost' : ''}" data-auth="${action}">${label}</button>`;
const authActions = (...buttons) => `<div class="auth-actions">${buttons.join('')}</div>`;
const AUTH_TROUBLE = `<div class="auth-error-foot">${AUTH_DOCS}Troubleshooting</a></div>`;
const authWaiting = (body, busy) => authTitle('Waiting for Claude', true) + authBody(body) + authActions(
  busy ? '<button type="button" class="auth-btn" aria-busy="true" disabled><span class="auth-pulse" aria-hidden="true"></span>Checking</button>'
    : authButton("I've reconnected", 'check'),
  authButton('Open the window again', 'open', true));
const AUTH_WAIT_COPY = "A window has opened running Claude Code. Finish there, then come back and press I've reconnected.";
const AUTH_NOT_OPENED = authTitle('Rundock could not open the window');
// What the manual steps show and their copy button copies: one string, so the
// two cannot differ.
const AUTH_LOGIN_CMD = 'claude auth login';
const AUTH_CARD = {
  ready: ['', authTitle('Claude needs reconnecting')
    + authBody('Rundock lost its connection to Claude Code. Your conversations are safe. Reconnect, then resend your message.')
    + authActions(authButton('Reconnect Claude', 'open'))
    + `<div class="auth-error-foot">A window opens and runs Claude Code for you. You type nothing. ${AUTH_DOCS}Troubleshooting</a></div>`],
  waiting: ['', authWaiting(AUTH_WAIT_COPY)],
  checking: ['', authWaiting(AUTH_WAIT_COPY, true)],
  notyet: ['', authWaiting("Claude Code isn't connected yet. Finish in the window, then press I've reconnected again.")],
  // A check that failed for a reason other than the sign-in, or got no answer:
  // it learnt nothing, so the card claims nothing.
  unchecked: ['', authWaiting("Rundock couldn't check whether Claude Code is connected. Wait a moment, then press I've reconnected again.")],
  reconnected: ['auth-ok', authTitle('Reconnected') + authBody('Claude Code is connected again. Resend your message to carry on.')],
  notfound: ['auth-bad', AUTH_NOT_OPENED + authBody('Claude Code was not found on this computer. Check it is installed, then try again.')
    + authActions(authButton('Try again', 'open', true)) + AUTH_TROUBLE],
  failed: ['auth-bad', AUTH_NOT_OPENED + authBody('Something stopped it opening. Try again, or follow the troubleshooting steps.')
    + authActions(authButton('Try again', 'open', true)) + AUTH_TROUBLE],
  // Where no console can be opened: the one step to run, Claude Code's own
  // login command (AUTH_LOGIN_CMD), the one the console runs. A bare `claude`
  // with a refused session can start ready to chat and log nobody in.
  manual: ['', authTitle('Claude needs reconnecting')
    + authBody('Rundock lost its connection to Claude Code. This is a Claude Code session, not a Rundock fault, and your conversations are safe. To reconnect:')
    + `<ol class="auth-error-steps"><li>Open a terminal and run <code>${AUTH_LOGIN_CMD}</code> <button class="auth-error-copy" onclick="copyAuthCmd(this)" title="Copy command">copy</button></li></ol>`
    + `<div class="auth-error-foot">Then resend your message. ${AUTH_DOCS}Full steps and details &#x2192;</a></div>`],
};
function drawAuthCard(el, state, said) {
  const [tone, html] = AUTH_CARD[state];
  el.className = 'auth-error-card' + (tone ? ` ${tone}` : '');
  el.innerHTML = html;
  if (said) el.querySelector('.auth-error-body').textContent = said;
  el.querySelectorAll('[data-auth]').forEach(b => b.addEventListener('click', () => authCardAction(el, b.dataset.auth)));
}
// Open the console: through the desktop's main process where there is one,
// otherwise by asking the server. The answer is { ok, reason } either way.
function reconnectClaude() {
  const api = typeof window !== 'undefined' ? window.electronAPI : null;
  if (api && typeof api.reconnectClaude === 'function') return api.reconnectClaude();
  return fetch('/api/claude/reconnect', { method: 'POST' }).then(r => (r.ok ? r.json() : { ok: false, reason: 'failed' }));
}
async function authCardAction(el, action) {
  el.querySelectorAll('button').forEach(b => { b.disabled = true; });
  if (action === 'check') {
    drawAuthCard(el, 'checking');
    const r = await fetch('/api/claude/connection', { method: 'POST' }).then(x => (x.ok ? x.json() : null), () => null);
    const state = r && r.connected === true ? 'reconnected' : (!r || r.known === false ? 'unchecked' : 'notyet');
    drawAuthCard(el, state, state === 'unchecked' && r && typeof r.message === 'string' ? r.message : '');
    return;
  }
  const r = await Promise.resolve().then(reconnectClaude).catch(() => null);
  drawAuthCard(el, r && r.ok ? 'waiting' : ({ 'not-found': 'notfound', unsupported: 'manual' }[r && r.reason] || 'failed'));
}
function renderAuthErrorCard(convoId) {
  if (convoId && activeConversation?.id !== convoId) return;
  const m = document.getElementById('messages');
  if (!m) return;
  const d = document.createElement('div');
  drawAuthCard(d, 'ready');
  m.appendChild(d);
  scrollBottom();
}
function copyAuthCmd(btn) {
  const done = () => { const t = btn.textContent; btn.textContent = 'copied'; setTimeout(() => { btn.textContent = t; }, 2000); };
  if (navigator.clipboard?.writeText) { navigator.clipboard.writeText(AUTH_LOGIN_CMD).then(done).catch(() => {}); }
}

function agentDisplayName(agentId) {
  const a = agents.find(x => x.id === agentId);
  return (a && a.displayName) || agentId || 'This agent';
}

// THE CARD THAT NAMES A CONNECTOR AN AGENT COULDN'T USE. The server sends the
// name and which card it is, both from Claude Code's own answer
// (lib/agents/connector-cards.js). Every word is set as text. Drawn here alone,
// and drawn again in place when a newer answer changes what it says.
//
// ONE WHOSE SIGN-IN HAS LAPSED IS RECONNECTED FROM IT, through the same steps
// as Claude Code's own card above. The step reached is kept on the message, so
// it is there when the conversation is opened again. Whether it worked is
// Claude Code's answer, asked for when the person says they have finished
// (lib/runtime/connector-reconnect.js).
const CONNECTOR_BUTTONS = [["I've reconnected", 'check'], ['Open the browser again', 'open', true]];
const CONNECTOR_STEPS = {
  lapsed: (x, agent) => ({ title: `${x} needs reconnecting`, body: `Its sign-in has lapsed, so ${agent} can't use it. Your conversation is safe. Reconnect, then resend your message.`,
    buttons: [[`Reconnect ${x}`, 'open']], foot: `Your browser opens so you can sign in to ${x}.` }),
  waiting: (x) => ({ pulse: true, title: `Waiting for ${x}`, body: `Your browser opens at ${x}'s sign-in. Finish there, then come back and press I've reconnected.`, buttons: CONNECTOR_BUTTONS }),
  checking: (x) => ({ pulse: true, title: `Checking ${x}`, body: `Asking Claude Code whether ${x} is connected. This takes about 12 seconds.`, buttons: [['Checking', '']] }),
  reconnected: (x) => ({ tone: ' auth-ok', title: 'Reconnected', body: `${x} is connected again. Resend your message to carry on.` }),
  notyet: (x) => ({ title: `${x} isn't connected yet`, body: "Claude Code still can't use it, so nothing has changed. Finish signing in, then press I've reconnected again.", buttons: CONNECTOR_BUTTONS }),
  unchecked: (x) => ({ pulse: true, title: `Waiting for ${x}`, body: `Rundock couldn't check whether ${x} is connected. Wait a moment, then press I've reconnected again.`, buttons: CONNECTOR_BUTTONS }),
  failed: () => ({ tone: ' auth-bad', title: 'Rundock could not open the sign-in', body: 'Something stopped it opening. Try again.', buttons: [['Try again', 'open', true]] }),
  unsure: (x, agent) => ({ title: `${agent} couldn't reach ${x}`, body: `Rundock can't tell why. It may be a short fault at ${x}, so try again in a few minutes. If it keeps happening, check it in Connectors.`,
    buttons: [['Open Connectors', 'connectors', true]] }),
};
// One step's words and buttons, each [label, action, whether it is quiet]. The
// notice of a failing routine says the same ones (public/views/routines.js).
function connectorStep(step, connector, agent) {
  return CONNECTOR_STEPS[step](RundockFailingRoutines.shortName(connector), agent);
}
function drawConnectorCard(el, m) {
  const step = m.step || (m.lapsed ? 'lapsed' : 'unsure');
  const { tone = '', pulse, title, body, buttons = [], foot = '' } = connectorStep(step, m.connector, agentDisplayName(m.agentId));
  el.className = step === 'unsure' ? 'connector-unsure' : `auth-error-card${tone}`;
  el.dataset.connector = m.connector;
  el.innerHTML = authTitle('', pulse) + authBody('') + (buttons.length ? authActions(...buttons.map(([, action, ghost]) => authButton('', action, ghost))) : '')
    + (foot ? '<div class="auth-error-foot"></div>' : '');
  el.querySelector('.auth-error-title').append(title);
  el.querySelector('.auth-error-body').textContent = body;
  if (foot) el.querySelector('.auth-error-foot').textContent = foot;
  el.querySelectorAll('button').forEach((b, i) => {
    const [label, action] = buttons[i];
    b.textContent = label;
    if (!action) {
      b.disabled = true;
      b.setAttribute('aria-busy', 'true');
      b.prepend(el.querySelector('.auth-pulse').cloneNode());
    }
    b.addEventListener('click', () => {
      if (action === 'connectors') { showView('settings'); showSettingsSection('connectors'); } else connectorCardAction(el, m, action);
    });
  });
  return el;
}
function buildConnectorCard(m) { return drawConnectorCard(document.createElement('div'), m); }
// Draw a card again where it stands, when its conversation is the one on screen.
function redrawConnectorCard(m) {
  if (activeConversation?.id !== m.convoId) return;
  const shown = [...document.getElementById('messages').children].find(n => n.dataset.connector === m.connector);
  if (shown) drawConnectorCard(shown, m);
}
function connectorCardAction(el, m, action) {
  if (action === 'open') el.querySelectorAll('button').forEach(b => { b.disabled = true; });
  return connectorPress(m, action, { conversation: m.convoId, name: m.connector }, (step) => { m.step = step; redrawConnectorCard(m); });
}
// One press, asking the server what `asked` says. `reach` is given each step it
// gets to, and keeps it as `kept.step`. Only the latest press's answer moves it
// on, but the latest sign-in can fail long after it opened, and then that is
// said whatever has been pressed since, unless the connector is connected.
// While it is checked, the check's answer comes first.
async function connectorPress(kept, action, asked, reach) {
  const press = kept.press = (kept.press || 0) + 1;
  const ask = (route, signal) => fetch(route, { signal, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(asked) })
    .then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (action === 'check') {
    reach('checking');
    const r = await ask('/api/connector/check');
    const found = { connected: 'reconnected', 'not-yet': 'notyet' }[r && r.result] || 'unchecked';
    // How the sign-in ends no longer matters, so nothing waits to hear.
    if (found === 'reconnected') kept.signIn?.abort();
    reach(found !== 'reconnected' && kept.signInFailed ? 'failed' : found);
    return;
  }
  // One still running is what the server answers with, and is asked about anew.
  kept.signIn?.abort();
  const { signal } = kept.signIn = new AbortController();
  kept.signInFailed = false;
  const r = await ask('/api/connector/sign-in', signal);
  if (signal.aborted) return;
  // A failed run's connector may need no sign-in by now, and the server says so.
  if (r && (r.ok || r.connected)) {
    if (kept.press === press) reach(r.connected ? 'reconnected' : 'waiting');
    if (!r.going) return;
    // It was still running, and may yet fail.
    const end = await ask('/api/connector/sign-in-ended', signal);
    if (signal.aborted || !end || end.ok !== false) return;
  }
  kept.signInFailed = true;
  if (kept.step !== 'checking') reach('failed');
}

// One card for each connector, kept with its own conversation so that opening
// it draws the card again. One for a conversation whose history is still to
// come waits for it (renderSessionHistory), so the card follows the history.
function addConnectorCard(convoId, m) {
  const c = conversations.find(x => x.id === convoId);
  if (!c) return;
  const waits = historyToCome(c);
  const kept = waits ? (c.connectorCards = c.connectorCards || []) : c.messages;
  const el = !waits && activeConversation?.id === convoId ? document.getElementById('messages') : null;
  const had = kept.find(x => x.type === 'connector' && x.connector === m.connector);
  if (had) {
    // The person is part way through reconnecting it: the check will tell.
    if (had.step && had.step !== 'reconnected') return;
    Object.assign(had, m, { step: '' });
    redrawConnectorCard(had);
    return;
  }
  const card = { role: 'system', type: 'connector', content: '', convoId, ...m };
  kept.push(card);
  if (el) { el.appendChild(buildConnectorCard(card)); scrollBottom(); }
}
function takeWaitingConnectorCards(c) {
  for (const m of (c.connectorCards || []).splice(0)) addConnectorCard(c.id, m);
}

// Plan-limit card for Codex agents. Same visual pattern as the Claude
// auth-error card: a limit is expected and self-resolving, so it gets a calm
// explanation with the CLI's own words attached, never a raw error.
function renderCodexQuotaCard(convoId, d) {
  if (convoId && activeConversation?.id !== convoId) return;
  const m = document.getElementById('messages');
  if (!m) return;
  const name = esc(agentDisplayName(d._agent));
  const el = document.createElement('div');
  el.className = 'auth-error-card';
  el.innerHTML =
    `<div class="auth-error-title">ChatGPT plan limit reached</div>` +
    `<div class="auth-error-body">${name} has used this plan's Codex allowance for now. This is a plan limit, not a fault, and your conversation is safe. ${name} can pick this up once the limit resets; your Claude agents are unaffected.</div>` +
    (d.detail ? `<div class="codex-error-detail">Codex: ${esc(d.detail)}</div>` : '') +
    `<div class="auth-error-foot">Then resend your message. <a href="https://docs.rundock.ai/concepts/runtimes" target="_blank" rel="noopener">About runtimes and limits &#x2192;</a></div>`;
  m.appendChild(el);
  scrollBottom();
}

// Guidance card for actionable Codex failures (signed out, unavailable
// model). Same visual grammar as the quota card: what happened, the concrete
// fix, the CLI's own words attached for the curious.
function renderCodexGuidanceCard(convoId, d) {
  if (convoId && activeConversation?.id !== convoId) return;
  const m = document.getElementById('messages');
  if (!m) return;
  const el = document.createElement('div');
  el.className = 'auth-error-card';
  el.innerHTML =
    `<div class="auth-error-title">${esc(d.title || 'Codex needs attention')}</div>` +
    `<div class="auth-error-body">${esc(d.body || '')}</div>` +
    (d.detail ? `<div class="codex-error-detail">Codex: ${esc(d.detail)}</div>` : '') +
    `<div class="auth-error-foot">Then resend your message. <a href="https://docs.rundock.ai/concepts/runtimes" target="_blank" rel="noopener">About runtimes &#x2192;</a></div>`;
  m.appendChild(el);
  scrollBottom();
}

// Classified Codex failure: a friendly pill with the CLI's verbatim text.
// No "Error:" prefix; the sentence explains what happened in plain words.
function renderCodexErrorPill(convoId, d) {
  if (convoId && activeConversation?.id !== convoId) return;
  const name = agentDisplayName(d._agent);
  addSystemMsg(`${name}'s runtime hit a problem and this turn stopped.` + (d.detail ? ` Codex: ${d.detail}` : ''));
}
// ===== SESSION HISTORY =====

function createHistoryDivider() {
  const divider = document.createElement('div');
  divider.id = 'history-divider';
  divider.style.cssText = 'display:flex;align-items:center;gap:8px;padding:16px 0;color:var(--text-2);font-size:var(--caption)';
  divider.innerHTML = `<div style="flex:1;height:1px;background:var(--border)"></div><span>Previous session</span><div style="flex:1;height:1px;background:var(--border)"></div>`;
  return divider;
}

function renderSessionHistory(d) {
  const convo = conversations.find(c => c.id === d.conversationId);
  if (!convo) return;
  if (typeof RundockSentFiles !== 'undefined') RundockSentFiles.mergeSentFiles(d.conversationId, d.files);
  const el = document.getElementById('messages');
  if (!el) return;
  // The reply has come: a later open draws what it holds, or asks again.
  convo.historyAskedOn = null;
  // ONLY ITS OWN VIEW IS DRAWN INTO. A conversation left before its history
  // arrived keeps the messages below and draws them when it is opened again;
  // the view on screen, its loading line included, belongs to another.
  const onScreen = activeConversation?.id === convo.id;

  // Remove the loading indicator
  const loader = onScreen && document.getElementById('history-loading');
  if (loader) loader.remove();

  // If the user already sent a new (non-history) message while history was loading, skip rendering
  if (convo.messages.some(m => !m.isHistory && m.type !== 'connector')) { takeWaitingConnectorCards(convo); return; }

  // Build history messages
  const frag = document.createDocumentFragment();

  // "Load earlier messages" button if there's more history
  if (d.hasMore) {
    const loadMore = document.createElement('div');
    loadMore.className = 'history-load-more';
    loadMore.id = 'history-load-more';
    const alreadyLoaded = (convo._historyCount || 0) + d.messages.length;
    loadMore.textContent = `Load earlier messages (${d.totalCount - alreadyLoaded} more)`;
    loadMore.style.cssText = 'text-align:center;padding:12px 0;font-size:var(--caption);color:var(--accent);cursor:pointer;';
    loadMore.dataset.offset = d.messages.length;
    loadMore.onclick = () => {
      const currentOffset = parseInt(loadMore.dataset.offset);
      loadMore.textContent = 'Loading...';
      loadMore.dataset.offset = currentOffset + 20;
      const loadSessionIds = (convo.sessionIds && convo.sessionIds.length) ? convo.sessionIds : (convo.sessionId ? [{ sessionId: convo.sessionId, agentId: convo.agentId }] : []);
      ws.send(JSON.stringify({
        type: 'get_session_history',
        sessionId: convo.sessionId,
        sessionIds: loadSessionIds,
        conversationId: convo.id,
        limit: 20,
        offset: currentOffset
      }));
    };
    frag.appendChild(loadMore);
  }

  // Render each historical message with per-message agent attribution
  const defaultAgent = convo.agent;
  let lastAgentId = null;
  for (const msg of d.messages) {
    // Skip hidden system messages (workspace analysis blocks, setup instructions)
    if (msg.content && msg.content.includes('[WORKSPACE_ANALYSIS]')) continue;
    // Routing entries: orchestrator immediate-routing turns (no prose). Don't
    // render a chat bubble: the agent-change divider on the next message
    // carries the visible handoff. Update lastAgentId so the divider triggers.
    if (msg.type === 'routing') {
      lastAgentId = msg.agentId || lastAgentId;
      continue;
    }
    // Where the conversation was summarised to make room: its own divider,
    // never a bubble, and never any words the entry carries.
    if (msg.type === 'compaction') {
      appendSummarised(frag, msg.key, onScreen ? el : null);
      continue;
    }
    // A delegate that stopped before finishing, or a file two helpers edited:
    // the server's stored line, drawn as the notice it was live.
    if (msg.type === 'delegation' || msg.type === 'overlap') {
      const notice = msg.type === 'overlap' ? buildOverlapNotice(msg.content || '') : buildDelegateStoppedNotice(msg.content || '');
      notice.classList.add('history-msg');
      notice.style.animation = 'none';
      frag.appendChild(notice);
      continue;
    }
    // A batch of helpers that ran: its folded panel, closed, where it sat.
    if (msg.type === 'helpers') {
      const panel = typeof RundockRoomPanel !== 'undefined' && RundockRoomPanel.recorded(convo.id, msg.helpers, msg.agentId || convo.agentId);
      if (panel) frag.appendChild(panel);
      continue;
    }
    const div = document.createElement('div');
    div.style.animation = 'none';
    if (msg.role === 'system') {
      // What Rundock did with an agent or skill marker, stored by the server.
      div.className = 'msg-system history-msg';
      div.textContent = msg.content || '';
    } else if (msg.role === 'user') {
      div.className = 'msg msg-user history-msg';
      div.innerHTML = RundockChatMarkup.userBubbleHtml(esc(msg.content));
      if (typeof RundockSentFiles !== 'undefined') RundockSentFiles.drawSentFiles(div, msg.content, d.conversationId);
    } else {
      // Use per-message agentId if available (from multi-session merge), fall back to default
      const msgAgent = msg.agentId ? (agents.find(a => a.id === msg.agentId) || defaultAgent) : defaultAgent;
      // NO HANDOVER MARKERS ON REPLAY. A divider is a notification, not
      // content: it tells the person, as it happens, that somebody new has
      // taken the work. Reading a conversation back is not that moment, and
      // every bubble already carries the avatar and name of whoever is
      // speaking, so the thread reads as what it is, several agents and a
      // person talking.
      //
      // This was also the only place that inferred where a handover had been,
      // by comparing one message's agent to the last. The replay used when a
      // conversation is opened infers nothing, so the two disagreed and the
      // markers survived exactly one render. Inferring in neither place is why
      // that cannot come back.
      lastAgentId = msg.agentId || lastAgentId;
      div.className = 'msg msg-agent history-msg';
      const ht = msg.timestamp ? new Date(msg.timestamp) : null;
      // Strip RUNDOCK markers before rendering: the stored copy below strips
      // them (line ~2906), but this first-paint fragment rendered the raw
      // wire text, so a rehydrated Doc turn leaked its SAVE_AGENT payload as
      // visible frontmatter until the user navigated away and back.
      div.innerHTML = RundockChatMarkup.agentMessageHtml(msgAgent, formatMd(stripRundockMarkers(msg.content || '').trim()), RundockChatMarkup.msgTimeHtml(ht));
    }
    frag.appendChild(div);
  }

  // Insert before any existing content (in case of load-more)
  const existingDivider = document.getElementById('history-divider');
  const isLoadMore = !!existingDivider;
  if (!onScreen) {
    // Not drawn: stored below, and replayed when the conversation is opened.
  } else if (isLoadMore) {
    // Load more: capture scroll position, prepend, then restore
    const loadMoreBtn = document.getElementById('history-load-more');
    const scrollAnchor = loadMoreBtn ? loadMoreBtn.nextElementSibling : el.firstChild;
    const anchorTop = scrollAnchor ? scrollAnchor.getBoundingClientRect().top : 0;
    if (loadMoreBtn) loadMoreBtn.remove();
    const first = el.firstElementChild;
    el.insertBefore(frag, el.firstChild);
    // A run of summaries split across the two pages is one line: the one the
    // person already has on screen, so an open explanation stays open.
    const above = first && first.matches('.msg-summarised:not(.summarising)') ? summarisedLineAbove(first) : null;
    if (above) joinSummarised(first, above);
    // Restore scroll so the anchor stays in the same viewport position
    if (scrollAnchor) {
      const newAnchorTop = scrollAnchor.getBoundingClientRect().top;
      el.scrollTop += (newAnchorTop - anchorTop);
    }
  } else {
    // First load: add the divider after history messages
    const divider = createHistoryDivider();
    frag.appendChild(divider);
    el.insertBefore(frag, el.firstChild);
    // Scroll to the divider so the user sees the boundary
    divider.scrollIntoView({ behavior: 'auto', block: 'end' });
  }

  // Store history messages in convo so they persist when navigating away and back.
  // Routing entries keep their dedicated role so sidebar preview filters them out
  // and the replay loop skips them (auto-divider on the following agent triggers).
  const historyMsgs = d.messages.filter(m => !m.content || !m.content.includes('[WORKSPACE_ANALYSIS]')).map(m => ({
    role: m.type === 'routing' ? 'routing' : (m.role === 'user' || m.role === 'system' ? m.role : 'agent'),
    // These lines are the server's own words, kept exactly as stored.
    content: m.type === 'delegation' || m.type === 'overlap' ? (m.content || '') : (m.role !== 'user' ? stripRundockMarkers(m.content || '').trim() : m.content),
    agentId: m.agentId || convo.agentId,
    timestamp: m.timestamp || null,
    isHistory: true,
    ...(m.type === 'compaction' ? { type: 'compaction', key: m.key } : {}),
    ...(m.type === 'delegation' || m.type === 'overlap' ? { type: m.type } : {}),
    ...(m.type === 'helpers' ? { type: 'helpers', helpers: m.helpers } : {})
  }));
  // Prepend to existing messages (load-more adds older messages before existing ones)
  convo.messages = [...historyMsgs, ...convo.messages];
  convo._historyCount = (convo._historyCount || 0) + historyMsgs.length;
  takeWaitingConnectorCards(convo);

  // Set activeAgentId to the conversation's orchestrator on history load,
  // but only if no live process exists (active or idle). If a specialist has
  // a live process, handleActiveProcesses already set the correct activeAgentId
  // and activeProcessId; overriding it here would desync the header/placeholder
  // from actual message routing.
  // THE SAME RULE THE SERVER APPLIES, and it has to be the same or either one
  // alone reproduces the bug. A missing process means the delegate is not
  // running; after a relaunch it does not mean the delegate FINISHED, because
  // the process map died with the server. Only an observed handback says that,
  // and `delegationReturned` is written at the moment one is seen.
  //
  // BOTH DIRECTIONS ARE WRITTEN, which the first version of this got wrong. It
  // narrowed the reset and stopped there, so for the restored case nothing ever
  // seeded this runtime state at all. `state` is a per-session object that does
  // not inherit convo.activeAgentId on its own, and dispatchMessage resolves
  // `state.activeAgentId || convo.agentId`, so a message after a relaunch still
  // went to the orchestrator: the reported bug, unfixed, behind a server-side
  // fix that looked right.
  const state = getConvoState(convo.id);
  if (!state.activeProcessId) {
    state.activeAgentId = restoredActiveAgentId(convo);
  }
  if (onScreen) {
    refreshAttachButton(convo);
    const displayId = state.activeAgentId || convo.agentId;
    const agent = agents.find(a => a.id === displayId) || convo.agent;
    if (agent) {
      document.getElementById('chat-agent-label').textContent = agent.displayName;
      document.getElementById('chat-agent-avatar').style.background = agent.colour;
      document.getElementById('chat-agent-avatar').textContent = agent.icon;
      document.getElementById('msg-input').placeholder = `Message ${agent.displayName}...`;
    }
  }
  // Its sidebar item shows what arrived, on screen or not.
  renderConvoList();

  // Universal search: if this history load was triggered by a search-result
  // click, scroll to (and flash) the matched message now that it's rendered.
  // Off screen there is nothing of it to find, and the view is another's.
  if (onScreen) tryMessageAnchor(d.conversationId);
}

// ===== PERMISSION UI =====

// THE STANDING "ALWAYS ALLOW" ANSWERS, seeded from the workspace.
//
// This was a bare Set, so every answer the person gave was thrown away by a
// page reload, not merely by a restart. A card that offers "always" and means
// "until you refresh" is a promise the product does not keep, and the cost
// lands hardest on whoever runs the most agents.
//
// It is still a Set, and still the only view-local permission state: the
// difference is that it is filled from the workspace on connect and every
// addition is written back. The server remains the record; this is a cache of
// it, so a reload rebuilds rather than forgets.
const alwaysAllowedTools = new Set();

// Requests that have ended, by id, and the held copies of requests that ended
// or were answered before their conversation was next opened. View-local for
// the reason alwaysAllowedTools is: nothing outside the cards reads them.
// The first is what makes a late copy of a card render as over instead of
// answerable; the second is what lets a card that timed out off screen, or
// was answered, be seen settled when its conversation is opened, rather than
// vanishing.
const endedPermissions = new Map();
const endedQueuedPermissions = new Map();

// Replace the cached answers wholesale. The server always sends the full list,
// so there is no merge to get wrong: what the workspace says is what holds.
function setStandingToolAllows(keys) {
  alwaysAllowedTools.clear();
  for (const k of (Array.isArray(keys) ? keys : [])) {
    if (typeof k === 'string' && k) alwaysAllowedTools.add(k);
  }
}

// The server did not save an "Always allow". The answer this tab was already
// holding is dropped, so the next request asks rather than being answered by
// something that is not stored, and the person is told why it will ask again.
function toolAllowFailed(msg) {
  const key = msg && typeof msg.key === 'string' ? msg.key.trim() : '';
  if (key) alwaysAllowedTools.delete(key);
  // The server's reason follows when it gives one: a save refused on purpose,
  // such as a connector send that asks every time, reads differently from one
  // that could not be written. Shown as text, never as markup.
  const why = msg && typeof msg.message === 'string' ? msg.message.trim().slice(0, 300) : '';
  addSystemMsg('Rundock couldn\'t save "Always allow" for this, so it will ask again next time.' + (why ? ` ${why}` : ''));
}

// Permission/trust decision logic lives in permissions.js (unit-tested;
// loaded before this file). The aliases keep historical call sites readable;
// describeToolRequest injects the app's agent-name resolver for WriteFile
// card copy.
function classifyRisk(toolName, input) { return RundockPermissions.classifyRisk(toolName, input); }
function describeToolRequest(toolName, input) {
  return RundockPermissions.describeToolRequest(toolName, input, { agentDisplayName });
}
function toolAllowKey(toolName, input) { return RundockPermissions.toolAllowKey(toolName, input); }

function handlePermissionRequest(d, convoId) {
  const req = d.request || {};
  const requestId = d.request_id || '';
  // A copy of a request that has already ended (a replay, or a buffered copy
  // delivered after the news that it was over) is never queued or answered.
  // On screen it renders as ended, so the conversation still shows it asked.
  if (RundockPermissions.permissionEnded(endedPermissions, requestId)) {
    if (activeConversation?.id === convoId) renderPermissionCard(d, convoId);
    return;
  }
  const toolName = req.tool_name || 'Unknown';
  const input = req.input || {};
  const risk = classifyRisk(toolName, input);
  // In Code mode the hook's verdict decides, and an Asks-once rule is
  // remembered under its own key rather than the command's binary.
  const verdict = req.code_mode_verdict || undefined;
  const key = RundockPermissions.verdictAllowKey(verdict) || toolAllowKey(toolName, input);

  // The auto-allow decision path is a named, unit-tested function in
  // permissions.js: standing "Always allow" grants and the low-risk
  // (read-only) auto-approve policy skip the card; everything else asks.
  // The server asks decidePermission the same question, with the same saved
  // answers and verdict, before it sends a card (serverAnswer in
  // lib/http-router.js), and answers a low-risk read and a saved "Always
  // allow" itself, so either reaches this branch only when the server did not
  // answer it; the branch stays, as the fallback it now is.
  // Auto-allows answer regardless of which conversation is on screen (a
  // standing grant is session-wide); card-worthy requests render only in
  // the active conversation and QUEUE for background ones, where they used
  // to be silently dropped and auto-denied at the server timeout.
  // Workspace-boundary requests NEVER auto-allow client-side: standing
  // folder grants are evaluated by the server before the card is sent, so a
  // boundary request arriving here means no grant covers it and a human
  // must decide.
  // An answer-file write is carded like a boundary request, and for the same
  // reason: the question must reach a person every time. Routed here as well as
  // suppressed at the button, because a key stored from an UNRELATED Write or
  // Edit approval would otherwise answer this one from the session's set, and
  // the user would never see that it had happened.
  const decision = (req.boundary || req.answer_file === true || req.credential === true)
    ? { action: 'card' }
    : RundockPermissions.decidePermission(risk, key, alwaysAllowedTools, verdict, { toolName, input });
  const isActive = activeConversation?.id === convoId;
  const route = RundockPermissions.routePermissionRequest(decision, isActive);
  // A card that will be shown, here or when its conversation opens, is
  // counted toward the hint naming the setting that would stop it.
  if (route !== 'respond-allow') countRepeatCard(d, convoId);
  if (route === 'respond-allow') {
    if (ws) {
      ws.send(JSON.stringify({ type: 'permission_response', requestId, conversationId: convoId, allow: true }));
    }
    return;
  }
  if (route === 'queue') {
    // Keep the request for renderPendingPermissionCards (fires when the
    // conversation opens) and surface the unread signal so the user knows
    // something in that conversation needs their attention.
    RundockPermissions.queuePendingPermission(pendingPermissionsByConvo, convoId, requestId, d);
    unread.markPermission(convoId);
    updateUnreadBadge();
    renderConvoList();
    return;
  }
  renderPermissionCard(d, convoId);
  // Drawn on screen, and held as a background arrival is: switching
  // conversations replaces the page, and the redraw on return draws only what
  // is held. A copy of a card already answered here draws nothing and is not
  // held again.
  if (pendingPermissions.has(requestId)) RundockPermissions.queuePendingPermission(pendingPermissionsByConvo, convoId, requestId, d);
}

// Render one approval card into the active conversation's message list.
// Extracted verbatim from handlePermissionRequest so queued background
// requests render through the exact same path when their conversation opens.
// Named once, used on every outside-workspace card. A folder a team works in
// every day is a fact about the team, not thirty separate approvals, and this
// is the only place in the product where a person is standing in front of that
// problem while it happens.
// ONE SENTENCE, ON EVERY PLATFORM AND IN EVERY MODE.
//
// A second sentence used to follow on macOS, saying the operating system could
// still refuse a terminal write here and that switching mode ended it. Both
// halves stopped being true: a folder named here now reaches the sandbox's
// write list as well as this check, and the sandbox is its own switch rather
// than a side effect of mode. The remedy below is the whole answer.
function nameTheFolderHint() {
  return 'If your agents work here often, name the folder in Settings under Permissions and this check stops asking about it.';
}

// The card a person meets when the operating system, not a path this product
// read, refused a write. There is no folder here to name, so the card says
// which switch is refusing it and where that switch lives.
const SANDBOX_RETRY_HINT = 'This one is the operating system refusing a write outside your workspace, '
  + 'because Keep agents inside this workspace is on in Settings under Permissions.';

// The box that opens a clamped value in full, by the kind of value it holds:
// its label, and the class of the element holding the whole text.
const FULL_TEXT_BOXES = {
  subject: ['Show full subject', 'permission-full-subject'],
  title: ['Show full title', 'permission-full-text'],
  message: ['Show full message', 'permission-full-text'],
  destination: ['Show full value', 'permission-full-text'],
};
function fullTextBox(kind, text) {
  const [label, cls] = FULL_TEXT_BOXES[kind];
  const box = document.createElement('details');
  box.className = 'permission-full';
  const summary = document.createElement('summary');
  summary.textContent = label;
  const whole = document.createElement('div');
  whole.className = cls;
  whole.textContent = text;
  box.append(summary, whole);
  return box;
}

// A VALUE THE BROWSER HAS CUT SHORT CAN ALWAYS BE OPENED. The field box offers
// the whole text when a value passes the model's thresholds, which hold in a
// card the width of the thread. A narrower host, such as the approvals dock,
// clamps shorter values too, and text cut short with nothing to open it is
// text a person approves unread. So once a card is on the page, and again when
// a hidden host is shown, any preview whose content overflows its lines gets
// the same box. A preview under the thresholds holds its whole value, so the
// box is made from what it holds.
function revealClampedText(scope) {
  if (!scope) return;
  for (const shown of scope.querySelectorAll('.permission-fields [data-full]')) {
    const dd = shown.parentElement;
    if (!dd || dd.querySelector(':scope > details.permission-full')) continue;
    if (!(shown.scrollHeight > shown.clientHeight + 1)) continue;
    if (!FULL_TEXT_BOXES[shown.dataset.full]) continue;
    dd.append(fullTextBox(shown.dataset.full, shown.textContent));
  }
}

// A HOST THAT IS SHOWN OR RESIZED IS MEASURED AGAIN. A card drawn while the
// chat is not on screen (the person is in Files or Settings when a send
// arrives) measures nothing, and a window made narrower can clamp a value that
// fitted. Both change the size of the host the card was drawn into, so each
// host is watched, once, and whenever its size changes its cards are measured
// again. Where the browser has no ResizeObserver, cards are measured only when
// drawn and when the dock shows itself.
const watchedCardHosts = new WeakSet();
let cardHostWatcher = null;
function watchCardHost(host) {
  if (!host || watchedCardHosts.has(host) || typeof ResizeObserver !== 'function') return;
  if (!cardHostWatcher) cardHostWatcher = new ResizeObserver((entries) => { for (const entry of entries) revealClampedText(entry.target); });
  cardHostWatcher.observe(host);
  watchedCardHosts.add(host);
}

// A CARD'S BUTTONS WAIT BEFORE THEY TAKE A CLICK. A card that has just
// appeared, or moved because something else in the same host arrived, settled
// or left, sits where the pointer may already be on its way to something else:
// the second click of a double-click on one card's Allow would answer the card
// that slid under it. So every button on such a card waits half a second. It
// is marked aria-disabled, never disabled, which would drop the focus and take
// it out of the tab order, and each click handler checks the mark first. The
// wait is a module attribute so a test can set it; no message or file reaches
// it.
//
// Which cards move depends on the host: in the thread, the ones below the
// change; in the dock, which is pinned by its bottom edge and grows upward,
// the ones above it. So a change waits out every other card in its host.
const cardArming = { ms: 500 };
const cardArmTimers = new WeakMap();
function unarmCard(card) {
  const buttons = card.querySelectorAll('.btn-perm');
  if (!buttons.length || !(cardArming.ms > 0)) return;
  buttons.forEach(b => b.setAttribute('aria-disabled', 'true'));
  clearTimeout(cardArmTimers.get(card));
  cardArmTimers.set(card, setTimeout(() => {
    cardArmTimers.delete(card);
    card.querySelectorAll('.btn-perm').forEach(b => b.removeAttribute('aria-disabled'));
  }, cardArming.ms));
}
// Something in this host has just appeared, changed size or gone, so each
// card in it but the one named waits again.
function unarmCardsIn(host, except) {
  if (!host) return;
  for (const n of host.children) {
    if (n !== except && n.classList.contains('msg-permission')) unarmCard(n);
  }
}
function cardPlaced(card) {
  unarmCard(card);
  unarmCardsIn(card.parentNode, card);
  cardTops.set(card, cardTop(card));
  watchCardMoves(card.parentNode);
}
const cardArmed = (btn) => btn.getAttribute('aria-disabled') !== 'true';

// A CARD WAITS AGAIN WHENEVER IT MOVES. Other cards are not the only thing that
// moves one: another agent's reply streaming in above it, a status line or a
// divider, the thread following the bottom as a reply streams in below it, a
// scroll, a window resize. So each host is watched, once, for a scroll of it,
// for any change inside it and for a resize of the window, and after each one
// every card in it is measured. A card whose top is not where it was last seen
// waits again from that moment, and where it is now is what the next
// measurement is compared with. A card that stays put keeps taking clicks: a
// reply written below a card the person has scrolled up to leaves it armed. A
// settled card has no buttons, so it never waits.
const cardTops = new WeakMap();
const cardTop = (card) => card.getBoundingClientRect().top;
function unarmMovedCards(host) {
  for (const n of host.children) {
    if (!n.classList.contains('msg-permission')) continue;
    const top = cardTop(n);
    const moved = top !== cardTops.get(n);
    cardTops.set(n, top);
    if (moved) unarmCard(n);
  }
}
const cardMoveHosts = new WeakSet();
function watchCardMoves(host) {
  const view = host.ownerDocument.defaultView;
  if (!view || cardMoveHosts.has(host)) return;
  cardMoveHosts.add(host);
  const measure = () => unarmMovedCards(host);
  host.addEventListener('scroll', measure);
  new view.MutationObserver(measure).observe(host, { childList: true, subtree: true, characterData: true, attributes: true });
  view.addEventListener('resize', measure);
}

// THE FIELDS OF A CONNECTOR REQUEST, built as elements with every value set as
// text. Each value is an agent's: an address or a subject can carry markup, a
// right-to-left override or a zero-width character, and none of it may become
// anything but the characters it is. Each address is its own block, so an
// override in one cannot run on into the next, and within it the name and the
// address are isolates of their own, so an override in the name cannot reorder
// the address. The cut-off rules are the model's (public/connector-fields.js).
//
// The box takes the place of the raw request, so it leaves nothing out: a
// field found under more than one name is a row per name, each labelled with
// the key it came under, and every key the model read as none of the fields
// is listed under Other fields.
function connectorFieldsElement(f, toolName) {
  const F = RundockConnectorFields;
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const dl = el('dl', 'permission-fields');
  // A label can be a key the agent chose, so it is text in an isolate too.
  const row = (label, parts) => { const dd = el('dd'); dd.append(...parts); const dt = el('dt'); dt.append(el('bdi', '', label)); dl.append(dt, dd); };
  const empty = (text) => el('span', 'permission-empty', text);
  // While a field went unread that could hold who a request reaches, an empty
  // list of recipients or attendees may only look empty: they can be under a
  // name this card does not know. So that row says where to look rather than
  // "(none)" or "Just you". Only that row: a subject or a message under an
  // unknown name is listed under Other fields and its own row reads as usual,
  // and keys almost every request carries (an id, a calendar) never count.
  const unreadFields = F.hasUnreadFields(f);
  const nobody = (text) => el('span', 'permission-empty', unreadFields ? 'Not recognised: see Other fields' : text);
  const entry = (e) => {
    const n = el('span', 'permission-line');
    if (e.raw !== undefined) n.append(el('bdi', 'permission-as-written', e.raw));
    else if (e.name) n.append(el('bdi', 'permission-name', e.name), ' <', el('bdi', 'permission-address', e.address), '>');
    else n.append(el('bdi', 'permission-address', e.address));
    return n;
  };
  const people = (list, none) => {
    if (!list.length) return [nobody(none)];
    const cut = F.cutList(list);
    const out = cut.shown.map(entry);
    if (cut.more.length) {
      const more = el('details', 'permission-more');
      more.append(el('summary', '', `+${list.length - cut.shown.length} more`), ...cut.more.map(entry));
      if (cut.rest) more.append(el('span', 'permission-line permission-cut', `… and ${cut.rest} more addresses`));
      out.push(more);
    }
    return out;
  };
  // Bcc is shown whole: the people a message is copied to in secret are the
  // ones a person most needs to see, so none of them is folded away.
  const everyone = (list, none) => {
    if (!list.length) return [nobody(none)];
    const out = list.slice(0, F.MAX_LIST).map(entry);
    if (list.length > F.MAX_LIST) out.push(el('span', 'permission-line permission-cut', `… and ${list.length - F.MAX_LIST} more addresses`));
    return out;
  };
  const box = (kind, text) => fullTextBox(kind, text);
  // A clamped value carries the kind of box that opens it, so one the browser
  // cuts shorter than the thresholds expect can be given its box once drawn
  // (revealClampedText).
  const preview = (tag, cls, text, kind) => { const n = el(tag, cls, text); n.dataset.full = kind; return n; };
  const clamped = (text, none, kind) => (text
    ? [preview('span', 'permission-clamp', text, kind), ...(text.length > F.SUBJECT_SOFT ? [box(kind, text)] : [])]
    : [empty(none)]);
  const message = (text) => {
    const body = F.cutText(text);
    const parts = body.full ? [preview('div', 'permission-body', body.preview, 'message')] : [empty('(empty)')];
    if (body.moreLines) parts.push(el('span', 'permission-cut', `… ${body.moreLines} more ${body.moreLines === 1 ? 'line' : 'lines'}`));
    if (body.cut) parts.push(box('message', body.full + (body.overflow ? `\n… (${body.overflow} more characters)` : '')));
    return parts;
  };
  // One row under the field's own label, or, for a field found under more than
  // one name, a row per name under the key it came under.
  const field = (name, label, draw, always) => {
    const all = f.aliases[name];
    if (all) for (const o of all) row(o.key, draw(o.value));
    else if (always || f[name].length) row(label, draw(f[name]));
  };
  if (f.kind === 'email') {
    // Where a send goes when it names a place rather than a person, under the
    // key it came from. Then a message that is not an email has no empty To
    // row (the destination says where it goes) and no empty Subject row,
    // unless an unread field holds an email address: then the To row stays,
    // to say who it may reach is under Other fields.
    // A destination is cut at an address's length, with the whole of it one
    // click away, so a long one cannot swamp the card.
    const place = (v) => (v.length > F.MAX_ADDRESS
      ? [el('bdi', 'permission-destination', `${v.slice(0, F.MAX_ADDRESS)}…`), fullTextBox('destination', v)]
      : [el('bdi', 'permission-destination', v)]);
    for (const d of f.destinations) row(d.key, d.value ? place(d.value) : [empty('(empty)')]);
    field('to', 'To', (list) => people(list, '(none)'), f.emailShaped || !f.destinations.length || f.unreadAddress);
    field('cc', 'Cc', (list) => people(list, '(none)'));
    field('bcc', 'Bcc', (list) => everyone(list, '(none)'));
    field('subject', 'Subject', (text) => clamped(text, '(no subject)', 'subject'), f.emailShaped);
    field('body', 'Message', message, true);
  } else {
    field('title', 'Title', (text) => clamped(text, '(untitled)', 'title'), true);
    const when = (w) => [w ? document.createTextNode(F.formatWhen(w)) : empty('(not set)')];
    const length = !f.aliases.start && !f.aliases.end && F.durationText(f.start, f.end);
    field('start', 'Starts', when, true);
    field('end', 'Ends', (w) => (length ? [...when(w), ' ', el('span', 'permission-cut', `(${length})`)] : when(w)), true);
    field('attendees', 'Attendees', (list) => (list.length ? people(list, '') : [unreadFields ? nobody('') : document.createTextNode('Just you')]), true);
  }
  // Every key the model read as none of the fields, each a block of its own,
  // its key and its value as text.
  // The first ones shown, and every other one, however many, listed one click
  // away and never reduced to a count: past the alias rows and the fields
  // shown is exactly where a recipient can be put out of sight. The card's
  // sentence says when fields are folded away.
  const otherFields = () => {
    const line = (o) => {
      const n = el('span', 'permission-line permission-other');
      n.append(el('bdi', 'permission-other-key', o.key), ': ', el('bdi', '', o.text));
      return n;
    };
    const lines = f.others.slice(0, F.MAX_OTHERS).map(line);
    const rest = f.others.slice(F.MAX_OTHERS);
    if (rest.length) {
      const more = el('details', 'permission-more');
      more.append(el('summary', '', `+${rest.length} more ${rest.length === 1 ? 'field' : 'fields'}`), ...rest.map(line));
      lines.push(more);
    }
    return lines;
  };
  if (f.others.length) row('Other fields', otherFields());
  const raw = el('div', 'permission-raw');
  raw.append(el('b', '', 'Tool name:'), document.createTextNode(' ' + toolName));
  const frag = document.createDocumentFragment();
  frag.append(dl, raw);
  return frag;
}

function renderPermissionCard(d, convoId, host, settled) {
  const req = d.request || {};
  const requestId = d.request_id || '';
  // A WS reconnect re-sends control_request for every pending request, but the
  // DOM (and any existing card) survive the reconnect, so guard against a
  // duplicate card, exactly as renderPendingPermissionCards does.
  if (requestId && document.getElementById('perm-' + requestId)) return;
  // How the request ended, if it has. A card kept to be shown settled brings
  // its own, since the record of ended requests keeps only the latest.
  const ended = settled || RundockPermissions.permissionEnded(endedPermissions, requestId);
  // A change Rundock has already put back has a card of its own, unless the
  // request has ended, which is drawn settled like any other.
  if (req.put_back && !ended) { renderPutBackCard(d, convoId, host); return; }
  const toolName = req.tool_name || 'Unknown';
  const input = req.input || {};
  const risk = classifyRisk(toolName, input);
  let { summary, context, detail } = describeToolRequest(toolName, input);
  // ENDED BEFORE IT WAS SHOWN. Every road to a card passes through here: a
  // live request, one queued for a background conversation, one replayed on
  // reconnect. A request that timed out, was answered, or lost its asker is
  // drawn settled, saying why, with nothing to click. One answered on a card
  // here says what that card said when it settled.
  if (ended) {
    const copy = RundockPermissions.endedPermissionCopy(ended.reason, ended.allow, ended.always);
    const m0 = host || document.getElementById('messages');
    if (!m0) return;
    const done = document.createElement('div');
    done.className = 'msg msg-permission';
    done.id = 'perm-' + requestId;
    if (d._helper) done.dataset.helper = '';
    m0.appendChild(done);
    resolvePermissionCard(requestId, copy.allowed, copy.label, false,
      typeof ended.text === 'string' ? ended.text : [summary, copy.why].filter(Boolean).join('. '));
    return;
  }
  // The command, kept beside a crossing path rather than replaced by it.
  let commandDetail = '';
  const verdict = req.code_mode_verdict || undefined;
  const verdictCopy = RundockPermissions.verdictCardCopy(verdict);
  const key = RundockPermissions.verdictAllowKey(verdict) || toolAllowKey(toolName, input);
  // Workspace-boundary requests get their own copy: the point is WHERE the
  // access lands, not which tool wants it.
  const boundary = req.boundary === true;
  // A write to the workspace's own answer files asks for a different reason,
  // and it is INSIDE the workspace. It used to be classified as a crossing
  // because that was the only thing that forced a card and refused a standing
  // grant, so this card announced that the workspace had been left, above a
  // path plainly within it. Checked before `boundary` so the reason a card
  // states is the reason it exists.
  //
  // A shell redirect into the same file arrives by the other road: the command
  // grader still reports it as a crossing, because a command cannot say which
  // act it performs and that classifier is not worth destabilising for copy.
  // So the heading is decided here instead, and only when EVERY place reached
  // is an answer file. A command that touches one of these AND somewhere
  // genuinely outside has left the workspace, and that is the more urgent fact
  // to lead with.
  const crossingList = Array.isArray(req.crossings) ? req.crossings : [];
  const answerFile = req.answer_file === true
    || (crossingList.length > 0 && crossingList.every(c => c && c.answerFile));
  // A read of a credential file the workspace holds: asked every time, with
  // nothing to remember, and worded as inside, which is where the file is.
  const credential = req.credential === true && !boundary && !answerFile;
  // A standing folder grant is only on offer when the crossing HAS a folder.
  // A shell command denied by the runtime sandbox and retried with the sandbox
  // turned off is a crossing established by the operating system, not by a
  // path, so there is no directory to remember. respondPermission already
  // drops a grant it has no directory for, which would leave the button inert
  // while reading as a standing decision.
  // Every place the request reaches, so the card cannot show one target while
  // the command reaches three. A person approves what they can see.
  const crossings = boundary && Array.isArray(req.crossings) ? req.crossings : [];
  // A crossing established by a shell command, not a path (a sandbox escape
  // retry), has no one folder any grant, narrow or whole, could be about.
  // Computed once, ahead of every use below, rather than only inside the
  // summary-copy branch it originally served.
  const shell = toolName === 'Bash' || toolName === 'PowerShell';
  // A standing folder grant is on offer only when the server names a folder
  // that could answer this request. It never does for a shell command: a
  // folder grant says an agent may touch that folder, while approving here
  // says this command may run, and everything in the command runs rather than
  // only the part touching the folder.
  const grantable = boundary && !!req.grant_dir;
  // The crossing whose tags decide the card's copy, resolved once rather
  // than re-derived below. A secrets-registry hit wins over an ordinary
  // persistence-surface write when a command reaches both.
  const flaggedCrossing = crossings.find(c => c && c.secret) || crossings.find(c => c && c.answerFile)
    || crossings.find(c => c && c.instructionFile) || crossings.find(c => c && c.hiddenHome)
    || crossings.find(c => c && c.persistenceSurface)
    // A write outside that no folder offer could ever answer.
    || (!req.grant_dir && crossings.find(c => c && c.write) ? { unremembered: true } : null);
  // A crossing that can never be remembered asks every time: "Allow once".
  const crossingAlwaysAsks = !!(flaggedCrossing && (flaggedCrossing.instructionFile || flaggedCrossing.hiddenHome || flaggedCrossing.unremembered));
  // No grant may suppress a secrets-registry crossing's card. The hook
  // never sends a whole-folder grantDir for one, but the card enforces this
  // itself too, rather than trusting that upstream alone.
  // NOR FOR AN ANSWER FILE. A request can reach several places at once, so the
  // ordinary grantable crossing can be first while a later one is the file that
  // records permission answers. Offering the folder button then would let one
  // click grant standing authority over the mechanism that stores the answers,
  // which is the whole thing this is preventing.
  const wholeFolderOffered = grantable
    && !(flaggedCrossing && (flaggedCrossing.secret || flaggedCrossing.answerFile))
    && !crossings.some(c => c && c.answerFile);
  // A COMMAND THAT REACHES OUTSIDE WITHOUT TRIPPING THE BOUNDARY CHECK.
  //
  // The boundary check inspects tokens that look like paths, which is the
  // right basis for a decision: it does not guess. A path inside a quoted
  // interpreter argument is not its own token, so `python3 -c
  // "open('/Users/me/.ssh/id_rsa')"` reaches outside without being classified
  // as a crossing. It is still carded, by the risk grader, because invoking an
  // interpreter grades above the read-only commands that auto-approve. So the
  // fact was already on the screen: the command text says exactly what it
  // opens.
  //
  // What failed was the question being asked. The card said "may this command
  // run", which is easy to approve while reading past the path inside it. Said
  // out loud, it becomes "may this command run, knowing it reaches outside
  // your workspace", which is the sentence that makes someone stop.
  //
  // This changes no decision. It adds a line to a card that was already being
  // shown, and the scan behind it is deliberately kept out of every decision
  // path, because it over-matches by design.
  // READ OFF THE REQUEST, where every other field from the hook lives. Read
  // off the top-level message it was always undefined, so the line this exists
  // to add never appeared: the scan ran, the value travelled, and the card was
  // worded as though it had not. `d` is kept as a fallback so a future
  // transport that hoists the field does not silently lose it again.
  const advisoryPaths = Array.isArray(req.advisory_outside_paths) ? req.advisory_outside_paths
    : (Array.isArray(d.advisory_outside_paths) ? d.advisory_outside_paths : []);
  const advisoryOnly = !boundary && advisoryPaths.length > 0;

  if (answerFile) {
    // What is at stake, said plainly. Not which tool, not where the file sits:
    // this request would change the rules that decide what agents may do, or
    // what runs when they act.
    const named = [req.resolved_path, ...crossingList.map(c => c && c.path)].filter(Boolean);
    // A shell startup file is named as `~/.zshrc`, wherever the write reached
    // it, and a folder holding one as that folder, worded as a startup file.
    const startupLabel = req.startup_file || (crossingList.find(c => c && c.startupFile) || {}).startupFile || null;
    summary = RundockPermissions.answerFileSummary(named, startupLabel);
    detail = startupLabel || req.resolved_path || detail;
    context = RundockPermissions.answerFileCopy(named, startupLabel);
  } else if (credential) {
    summary = 'Wants to read a sign-in credential in your workspace';
    if (toolName === 'Bash' && detail) commandDetail = detail;
    detail = req.resolved_path || detail;
    context = RundockPermissions.alwaysAskCopy({ secret: true });
  } else if (boundary) {
    const reads = toolName === 'Read' || toolName === 'Glob' || toolName === 'Grep';
    // A shell crossing does not say which act it is. The command may read,
    // write, or reach a host, and the request carries no direction, so naming
    // one would be a guess printed as a fact. A file tool names its own act,
    // so there it stays specific.
    summary = shell
      ? 'Wants to reach outside your workspace'
      : `Wants to ${reads ? 'read' : 'write'} outside your workspace`;
    if (crossings.length > 1) {
      // Rendered as its own block below, one place per line. Folding the list
      // behind the "Show command" toggle would hide the very thing the copy
      // says is listed, and an inline code element renders the separators as
      // spaces so the paths run together.
      // Same reasoning as the single-crossing branch below: for a command, the
      // list of places answers "where", and only the command answers "what".
      // The first version of this fix covered one branch and not this one, so a
      // multi-path card still hid the command that built the paths.
      if (toolName === 'Bash' && detail) commandDetail = detail;
      detail = crossings.map(c => c.path).join('\n');
      context = 'This reaches more than one place outside your workspace. All of them are listed, and approving allows the whole request.';
    } else {
      // THE COMMAND IS KEPT, not replaced by the path it reached.
      //
      // This branch used to overwrite `detail` with the resolved path, and for
      // a Bash request `detail` WAS the command, so the card asked a person to
      // approve a shell command while showing them only a folder. A user met
      // exactly that: a card naming the folder above their workspace, for a
      // command they could not see, with no way to tell whether it made sense. It
      // did not, and answering took a transcript and twenty minutes.
      //
      // A path answers "where is this going". For a command, the only thing
      // that makes that judgeable is "what is it doing". Both are shown.
      //
      // ONLY WHEN A PATH TAKES THE COMMAND'S PLACE. A sandbox retry carries no
      // path, so the command stays the detail, and keeping a second copy
      // beside it drew the same command twice on one card. That read as two
      // requests folded into one, with nothing saying which one an answer
      // would settle.
      if (req.resolved_path) {
        if (toolName === 'Bash' && detail) commandDetail = detail;
        detail = req.resolved_path;
      }
      context = grantable
        ? 'Outside-workspace access needs your approval. "Always allow this folder" remembers it for this workspace only.'
        : 'Outside-workspace access needs your approval. This one is not remembered: approving it approves this request only.';
    }
    // A secrets-registry or persistence-surface crossing swaps in copy that
    // states the stakes; the whole-folder refusal for a secret is decided
    // above. When more than one place is reached, that fact still matters
    // to the reader, so the two sentences are COMPOSED rather than one
    // replacing the other: dropping the multi-crossing sentence here would
    // leave every place still listed in the detail block while no longer
    // telling the reader that approving allows all of them at once.
    const stakesCopy = RundockPermissions.alwaysAskCopy(flaggedCrossing);
    if (stakesCopy) context = crossings.length > 1 ? `${context} ${stakesCopy}` : stakesCopy;
    // THE CARD AND THE SETTING AGREE, or the setting is undiscoverable at the
    // one moment it would help. This card is where being outside the workspace
    // is actually felt, and the answer to meeting it thirty times in one build
    // is not to approve faster: it is to say where this team works. So the card
    // names the setting, and names it ONLY where naming a folder would in fact
    // change the outcome.
    //
    // Deliberately not shown for a runtime-home crossing, which is what the
    // branch above covers: naming a folder does not move the secrets tier or
    // the persistence surfaces, and offering it there would be advice that
    // quietly does nothing.
    // ONLY WHERE A PATH WAS ACTUALLY RECOGNISED. The sandbox-retry card carries
    // no path at all: the operating system established the crossing, not a
    // target the hook could read. Naming a folder cannot answer that card,
    // because there is no one folder it is about. So a reader who HAS named the
    // folder would meet a card telling them to name it, which is the same
    // mistake the runtime-home branch above exists to avoid.
    else if (crossings.length > 0 || req.resolved_path) context = `${context} ${nameTheFolderHint()}`;
    // No path at all: the sandbox retry. It gets the honest explanation rather
    // than silence, because a card with nothing to say about why it appeared is
    // what sends someone to the setting that cannot help.
    else context = `${context} ${SANDBOX_RETRY_HINT}`;
  }

  // THE CODE-MODE VERDICT'S WORDS. On its own card the reason is the context;
  // on a boundary card (a command both outside and irreversible) the reason
  // and the closing sentence follow the boundary text.
  if (verdictCopy && !answerFile) {
    const said = [verdictCopy.sentence, verdictCopy.closing].filter(Boolean).join(' ');
    context = (boundary || credential) && context ? `${context} ${said}` : said;
  }

  // WHAT A CONNECTOR'S EMAIL OR EVENT SAYS, on the card that approves it. Only
  // where nothing else is the reason for asking: a boundary or answer-file card
  // keeps its own copy.
  //
  // READING AND DRAWING THE FIELDS CAN NEVER COST THE CARD. Every value is an
  // agent's, and a card that throws is a decision the person never gets to
  // make; it would also stop every card queued after it and leave the approvals
  // dock uncounted. So the box is built here, before anything is drawn, and if
  // reading or building it throws, the card is the plain one it would have been.
  let fields = null;
  let fieldsBox = null;
  if (!boundary && !answerFile && !credential && !verdictCopy && typeof RundockConnectorFields !== 'undefined') {
    try {
      fields = RundockConnectorFields.connectorFields(toolName, input);
      if (fields) {
        fieldsBox = connectorFieldsElement(fields, toolName);
        context = RundockConnectorFields.contextFor(fields, RundockPermissions.connectorServerName(toolName));
      }
    } catch (e) {
      fields = null;
      fieldsBox = null;
    }
  }

  // Store callback data for safe event handling (no inline onclick injection).
  // toolInput is echoed back in control_response (required by Claude Code).
  pendingPermissions.set(requestId, { convoId, key, toolInput: input, grantDir: wholeFolderOffered ? req.grant_dir : null });

  const icons = {
    low: '<svg class="permission-icon" width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6.5" stroke="currentColor" stroke-width="1.5"/><path d="M6 8l1.5 1.5L10.5 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    medium: '<svg class="permission-icon" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 1L1 4.5V8c0 3.5 3 6.5 7 7.5 4-1 7-4 7-7.5V4.5L8 1z" stroke="currentColor" stroke-width="1.5" fill="none"/><path d="M6 8l1.5 1.5L10.5 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    high: '<svg class="permission-icon" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 1L1 4.5V8c0 3.5 3 6.5 7 7.5 4-1 7-4 7-7.5V4.5L8 1z" stroke="currentColor" stroke-width="1.5" fill="none"/><path d="M8 5v3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="10.75" r="0.75" fill="currentColor"/></svg>'
  };

  const m = host || document.getElementById('messages');
  if (!m) return;
  const card = document.createElement('div');
  card.className = 'msg msg-permission';
  card.id = 'perm-' + requestId;
  if (d._helper) card.dataset.helper = '';
  if (advisoryOnly) {
    const list = advisoryPaths.join(', ');
    context = context
      ? `${context} This command names a location outside your workspace: ${list}`
      : `This command names a location outside your workspace: ${list}`;
  }
  // Shown at the weight of the question being asked. A command carrying an
  // outside path is not automatically dangerous, and grading it as though it
  // were would put a red card in front of ordinary work until the colour meant
  // nothing.
  const renderRisk = (boundary || credential) ? 'high'
    : (verdict && verdict.verdict === 'always-asks') ? 'high'
      : (verdict && verdict.verdict === 'asks-once') ? 'medium' : risk;
  // A connector send asks every time too: once a message has gone it cannot be
  // called back, so no answer is remembered and the card says "Allow once".
  const connectorSend = !verdict && !boundary && RundockPermissions.isConnectorSend(toolName);
  const allowLabel = (verdictCopy && verdictCopy.allowLabel === 'Allow once') || crossingAlwaysAsks || connectorSend ? 'Allow once' : 'Allow';
  const alwaysLabel = verdictCopy && verdictCopy.alwaysLabel ? verdictCopy.alwaysLabel : 'Always allow';
  // Every value below is model-chosen: the tool name, the command text, the
  // file paths, up to 1500 characters of the content an agent wants to write.
  // All of them land in TEXT position and are esc()'d, which is the right
  // escaper for that position. The one ATTRIBUTE interpolation is the request
  // id, and it takes escAttr instead: esc() leaves both quote characters
  // intact, so it cannot hold an attribute closed. The id is minted server-side
  // as base36 and carries no quote today, so this is the position being escaped
  // for rather than a live hole being closed. It is written that way because
  // the next person to change where an id comes from should not also have to
  // notice that the escaper here was chosen for a value that no longer arrives.
  // WHO IS ASKING, for a card that is not inside the conversation that
  // asked. A routine's card names the routine and the agent that raised it;
  // a card nothing could be matched to says so, rather than implying it
  // belongs anywhere. A conversation's card names the agent that asked, from
  // `_agent`, which the server takes from the asker's hook token and nothing
  // else; an agent this page does not know draws no line rather than a guess.
  const owner = RundockPermissions.permissionOwner(d);
  const asker = owner.kind === 'conversation' && d._agent
    ? (typeof agents !== 'undefined' && Array.isArray(agents) ? agents : []).find(a => a && a.id === d._agent) : null;
  const originHtml = owner.kind === 'routine'
    ? `<div class="permission-origin"><span>${esc(owner.run.routine || 'A routine')}, run by ${esc(agentDisplayName(owner.run.agent))}</span></div>`
    : (owner.kind === 'unattributed'
      ? `<div class="permission-origin unattributed"><span>Unattributed: no conversation or routine could be matched to this request</span></div>`
      : (asker ? RundockChatMarkup.askedByHtml(asker) : ''));
  // A lead's first batch asks on the Allow card: its title, then a line per
  // teammate and the rate line in place of the detail, all drawn as text.
  const allowCard = Array.isArray(req.helpers) && req.helpers.length > 0 && typeof RundockRoomPanel !== 'undefined';
  if (allowCard) {
    summary = RundockRoomWords.allowTitle(agentDisplayName(d._agent), req.helpers.map(h => agentDisplayName(h.agent)));
    context = '';
    fieldsBox = allowCardBody(d, convoId);
  }
  card.innerHTML = `
    <div class="permission-card risk-${renderRisk}">
      ${originHtml}
      <div class="permission-header">
        ${icons[renderRisk]}
        <span class="permission-summary">${esc(summary)}</span>
      </div>
      ${context ? `<div class="permission-context">${esc(context)}</div>` : ''}
      ${fieldsBox ? '<div class="permission-fields-slot"></div>' : crossings.length > 1
        ? `<div class="permission-detail">${crossings.map(c => esc(c.path)).join('<br>')}</div>`
        // An agent's connector change: what it would run, line by line, open
        // and unclipped, since this card is the person's only look at it.
        : (toolName === 'SaveConnector' || toolName === 'DeleteConnector')
          ? `<details class="permission-detail-collapse" open><summary>What it would run</summary><code class="permission-detail">${detail.split('\n').map(esc).join('<br>')}</code></details>`
        // Doc's change to an agent or skill in a hand-off: the whole file, open,
        // unclipped and with its lines kept, since it is written exactly as shown.
        : RundockPermissions.isTeamCard(toolName)
          ? `<details class="permission-detail-collapse" open><summary>${/^Delete/.test(toolName) ? 'What would be deleted' : 'What would be written'}</summary><code class="permission-detail permission-file">${esc(detail)}</code></details>`
        : (toolName === 'Bash' && input.description && detail.length > 60)
          ? `<details class="permission-detail-collapse"><summary>Show command</summary><code class="permission-detail">${esc(detail)}</code></details>`
          : `<code class="permission-detail">${esc(detail)}</code>`}
      ${commandDetail
        ? `<details class="permission-detail-collapse"><summary>Show command</summary><code class="permission-detail">${esc(commandDetail)}</code></details>`
        : ''}
      <div class="permission-actions">
        <button class="btn-perm ${RundockPermissions.allowButtonClass(allowLabel, answerFile)}" data-perm-id="${escAttr(requestId)}" data-perm-action="allow">${esc(allowLabel)}</button>
        ${wholeFolderOffered
          ? `<button class="btn-perm btn-always" data-perm-id="${escAttr(requestId)}" data-perm-action="allow-folder">Always allow this folder</button>`
          : (!boundary && !answerFile && !credential && key && RundockPermissions.offersAlwaysAllow(risk, verdict) ? `<button class="btn-perm btn-always" data-perm-id="${escAttr(requestId)}" data-perm-action="always">${esc(alwaysLabel)}</button>` : '')}
        <button class="btn-perm btn-deny" data-perm-id="${escAttr(requestId)}" data-perm-action="deny">Deny</button>
      </div>
    </div>
  `;
  if (fieldsBox) {
    const slot = card.querySelector('.permission-fields-slot');
    try {
      slot.replaceWith(fieldsBox);
    } catch (e) {
      const plain = document.createElement('code');
      plain.className = 'permission-detail';
      plain.textContent = detail;
      slot.replaceWith(plain);
    }
  }
  // A batch is asked about each time: Allow and Deny, no standing answer.
  if (allowCard) card.querySelectorAll('[data-perm-action="always"]').forEach((b) => b.remove());
  // The people icon heads it, in place of the risk icon.
  if (allowCard) card.querySelector('.permission-header > .permission-icon').replaceWith(RundockRoomPanel.people());
  // A card a helper raised names the helper and the lead it helps.
  if (d._helper && owner.kind === 'conversation' && typeof RundockRoomPanel !== 'undefined') {
    const line = helperOrigin(d);
    const old = card.querySelector('.permission-origin');
    if (old) old.replaceWith(line);
    else card.querySelector('.permission-card').prepend(line);
  }

  // Attach event listeners safely (no inline onclick)
  card.querySelectorAll('[data-perm-action]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!cardArmed(btn)) return;
      const action = btn.dataset.permAction;
      const id = btn.dataset.permId;
      respondPermission(id, action !== 'deny', action === 'always', action === 'allow-folder');
    });
  });

  // A card outside the thread (the approvals dock) has no thread position to
  // take and no thinking indicator to pause.
  if (host) {
    host.appendChild(card);
    cardPlaced(card);
    revealClampedText(card);
    watchCardHost(host);
    return;
  }

  // Pause the thinking indicator while waiting for user decision
  const t = document.getElementById('thinking-indicator');
  if (t) t.style.display = 'none';

  // ABOVE THE RESPONSE BEING WRITTEN, not after it.
  //
  // A streaming bubble takes its place in the list when the agent STARTS
  // speaking, and the final text is rendered back into that same element when
  // the turn ends. Appending cards meanwhile put them below a response that
  // had not been written yet, so a reader saw an agent's conclusion followed
  // by approvals it had already been given before reaching it. Reported from
  // real use: several approvals sitting under a message that could only have
  // come after them.
  //
  // Inserting above the live bubble reads correctly and, unlike moving the
  // finished message to the end, does not shift the text a person is midway
  // through reading. A card belongs next to the work it interrupted.
  // Positioning must never be able to stop a card rendering. getConvoState is
  // an injected global, so a context that does not provide it (or a
  // conversation with no live bubble) falls back to appending, which is the
  // behaviour this replaced. A card in the wrong place is a reading annoyance;
  // a card that throws is a decision the person never gets to make.
  let live = null;
  try {
    live = (convoId && typeof getConvoState === 'function')
      ? (getConvoState(convoId) || {}).currentStreamingMsg || null
      : null;
  } catch (e) { live = null; }
  if (live && live.parentNode === m) m.insertBefore(card, live);
  else m.appendChild(card);
  cardPlaced(card);
  revealClampedText(card);
  watchCardHost(m);
  drawRepeatHint(card, convoId, requestId);
  scrollBottom();
}

// ── The setting that would stop repeated cards ────────────────────────────
// What counts, when the hint shows and what it says are decided in
// repeat-hint-model.js; this draws it under the card, outside it, and opens
// Settings at the control it names. The link never changes a setting.
let repeatHintTracker = null;
function repeatHintModel() {
  if (typeof RundockRepeatHint !== 'undefined') return RundockRepeatHint;
  return (typeof module === 'object' && module.exports) ? require('../repeat-hint-model.js') : null;
}
function countRepeatCard(d, convoId) {
  const model = repeatHintModel();
  if (!model || !convoId) return;
  if (!repeatHintTracker) repeatHintTracker = model.createTracker();
  const fix = model.fixFor(d.request || {}, typeof workspaceMode === 'string' ? workspaceMode : 'notes');
  model.recordCard(repeatHintTracker, convoId, d.request_id || '', fix, Date.now());
}
// The agent that asked: a delegate when one is working, else the conversation's.
function repeatHintAgent(convoId) {
  let id = null;
  try { id = (typeof getConvoState === 'function' && (getConvoState(convoId) || {}).activeAgentId) || null; } catch (e) { id = null; }
  const convo = (typeof conversations !== 'undefined' && Array.isArray(conversations)) ? conversations.find(c => c.id === convoId) : null;
  const who = id || (convo && convo.agentId) || '';
  return who ? agentDisplayName(who) : '';
}
const REPEAT_HINT_ICON = [['circle', { cx: '12', cy: '12', r: '9' }], ['polyline', { points: '12 7 12 12 15.5 14' }]];
// A hint the person dismisses takes its space with it, so the cards around it
// wait again. (One replaced by a newer hint goes as a card is drawn, which
// already makes them wait.)
function dropRepeatHint(el) {
  const host = el.parentNode;
  el.remove();
  unarmCardsIn(host);
}
function drawRepeatHint(card, convoId, requestId) {
  const model = repeatHintModel();
  const hint = model && repeatHintTracker && model.hintFor(repeatHintTracker, convoId, requestId);
  if (!hint) return;
  // One hint at a time: a later one replaces an earlier one still on screen.
  document.querySelectorAll('.repeat-hint').forEach(el => el.remove());
  const folderLabel = hint.fix.folder && typeof workingFoldersShort === 'function' ? workingFoldersShort(hint.fix.folder) : '';
  const copy = model.hintCopy(hint, { agent: repeatHintAgent(convoId), folderLabel });
  const el = document.createElement('div');
  el.className = 'repeat-hint' + (copy.caution ? ' caution' : '');
  el.dataset.fix = copy.kind;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  for (const [tag, attrs] of REPEAT_HINT_ICON) {
    const s = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
    svg.appendChild(s);
  }
  const body = document.createElement('div');
  for (const p of copy.parts) {
    if (p.strong !== undefined) { const b = document.createElement('b'); b.textContent = p.strong; body.appendChild(b); }
    else if (p.link !== undefined) {
      const a = document.createElement('a');
      a.className = 'hint-link';
      a.href = '#';
      a.textContent = p.link;
      a.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof openPermissionsAt === 'function') openPermissionsAt(copy.kind, hint.fix.folder || null);
      });
      body.appendChild(a);
    } else body.appendChild(document.createTextNode(p.text));
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'repeat-hint-x';
  close.setAttribute('aria-label', 'Dismiss');
  close.textContent = '×';
  close.addEventListener('click', () => { model.dismiss(repeatHintTracker, convoId); dropRepeatHint(el); });
  el.append(svg, body, close);
  card.after(el);
}

// THE PUT-BACK CARD. Rundock has already put back a change to one of the
// workspace's permission files, so the card says what happened, in the past
// tense, and asks whether to keep the change instead. "Leave it restored" is
// the default and answers no (the restore stands); "Keep the change" answers
// yes. Neither is remembered.
//
// AFTER THE COMMAND, BEFORE THE REPLY. An ordinary card waits on something not
// yet done, so it goes above the reply being written. This one reports
// something already done, so it goes after what the agent has said so far,
// and whatever the agent says next starts a new bubble below it
// (streamTextAfterCut keeps the two apart).
const PUT_BACK_ICON = '<svg class="permission-icon" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M4 4.5V8h3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M4.6 8.4a5 5 0 1 0 1.3-4.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>';
function renderPutBackCard(d, convoId, host) {
  const req = d.request || {};
  const requestId = d.request_id || '';
  const pb = req.put_back || {};
  const copy = RundockPermissions.putBackCardCopy(pb);
  const input = req.input || {};
  pendingPermissions.set(requestId, { convoId, key: null, toolInput: input, grantDir: null });
  const diff = RundockPermissions.putBackDiffLines(pb.before === undefined ? null : pb.before, pb.after === undefined ? null : pb.after);
  const sign = { ctx: ' ', del: '-', add: '+' };
  const diffHtml = diff.map(l => (l.kind === 'gap'
    ? '<span class="diff-line diff-gap">…</span>'
    : `<span class="diff-line diff-${l.kind}">${esc(`${sign[l.kind]} ${l.text}`)}</span>`)).join('');
  const card = document.createElement('div');
  card.className = 'msg msg-permission';
  card.id = 'perm-' + requestId;
  if (d._helper) card.dataset.helper = '';
  card.innerHTML = `
    <div class="permission-card risk-medium">
      <div class="permission-origin${copy.unattributed ? ' unattributed' : ''}"><span>${esc(copy.origin)}</span></div>
      <div class="permission-header">
        ${PUT_BACK_ICON}
        <span class="permission-summary">${esc(copy.heading)}</span>
      </div>
      <div class="permission-context">${esc(copy.body)}</div>
      <code class="permission-detail">${esc(pb.relative || '')}</code>
      ${diff.length ? `<details class="permission-detail-collapse"><summary>${esc(copy.disclosure)}</summary><div class="permission-detail permission-diff">${diffHtml}</div></details>` : ''}
      <div class="permission-actions">
        <button class="btn-perm btn-leave-restored" data-perm-id="${escAttr(requestId)}" data-perm-action="deny">${esc(copy.leave)}</button>
        <button class="btn-perm btn-keep-change" data-perm-id="${escAttr(requestId)}" data-perm-action="allow">${esc(copy.keep)}</button>
      </div>
    </div>
  `;
  card.querySelectorAll('[data-perm-action]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (cardArmed(btn)) respondPermission(btn.dataset.permId, btn.dataset.permAction !== 'deny', false, false);
    });
  });
  if (host) { host.appendChild(card); cardPlaced(card); return; }
  const m = document.getElementById('messages');
  if (!m) return;
  const t = document.getElementById('thinking-indicator');
  if (t) t.style.display = 'none';
  let state = null;
  try { state = (convoId && typeof getConvoState === 'function') ? getConvoState(convoId) : null; } catch (e) { state = null; }
  const live = state && state.currentStreamingMsg && state.currentStreamingMsg.parentNode === m ? state.currentStreamingMsg : null;
  if (live) {
    // What the agent has said so far stays above; a new bubble below the card
    // takes the rest of the reply.
    live.after(card);
    const next = live.cloneNode(true);
    const text = next.querySelector('.streaming-text');
    if (text) text.innerHTML = '';
    next.querySelectorAll('.activity-summary').forEach(el => el.remove());
    card.after(next);
    state.streamPrefix = typeof state.streamedText === 'string' ? state.streamedText : '';
    state.currentStreamingMsg = next;
  } else {
    m.appendChild(card);
  }
  cardPlaced(card);
  scrollBottom();
}

// The part of a turn's streamed text that belongs in the current bubble: all
// of it, unless a put-back card cut the reply, in which case what was already
// shown above the card is left out.
function streamTextAfterCut(state, text) {
  const t = typeof text === 'string' ? text : '';
  const prefix = state && typeof state.streamPrefix === 'string' ? state.streamPrefix : '';
  return prefix && t.startsWith(prefix) ? t.slice(prefix.length) : t;
}

// Append cards for every approval request this conversation holds, whether it
// arrived in the background or was drawn while the conversation was on
// screen. Idempotent: a card already in the DOM is skipped, and entries stay
// held until answered or ended, so switching away and back re-renders them.
// Called when a conversation becomes the active view (openConversation, and
// createConversation for a new one).
function renderPendingPermissionCards(convoId) {
  if (activeConversation?.id !== convoId) return;
  // A conversation left with a card still open waits on the person, as one
  // whose card arrived in the background does.
  const waiting = RundockPermissions.waitingConversations(pendingPermissionsByConvo, convoId);
  for (const id of waiting) unread.markPermission(id);
  if (waiting.length) updateUnreadBadge();
  if (!document.getElementById('messages')) return;
  // Requests that ended, or were answered here, since this conversation was
  // last drawn are shown once, settled, so the thread says it asked and what
  // came of it. Once drawn they are dropped, and a later return draws none.
  const ended = endedQueuedPermissions.get(convoId);
  if (ended) {
    endedQueuedPermissions.delete(convoId);
    for (const kept of ended.values()) renderPermissionCard(kept.payload, convoId, undefined, kept.outcome);
  }
  for (const d of RundockPermissions.pendingPermissionsFor(pendingPermissionsByConvo, convoId)) {
    if (document.getElementById('perm-' + (d.request_id || ''))) continue;
    renderPermissionCard(d, convoId);
  }
}

// ── The approvals dock ─────────────────────────────────────────────────────
// PROVISIONAL SURFACE. Requests that belong to no conversation (a routine's,
// or one nothing could be matched to) are shown here, over whatever screen is
// open, and never inside a chat. The dock is the place those cards live and
// the notice that reaches a person wherever they are. It is one container, so
// moving these cards somewhere else later is a change of host, not of card.
function approvalsDock() {
  return document.getElementById('approvals-dock');
}
function approvalsDockList() {
  const dock = approvalsDock();
  return dock ? dock.querySelector('.approvals-dock-list') : null;
}
// Shown while it holds anything, with a count of what still waits.
function updateApprovalsDock() {
  const dock = approvalsDock();
  const list = approvalsDockList();
  if (!dock || !list) return;
  const waiting = list.querySelectorAll('[data-perm-action="allow"]').length;
  dock.hidden = list.children.length === 0;
  // A card drawn while the dock was hidden measured nothing; measure it now.
  if (!dock.hidden) revealClampedText(list);
  const count = dock.querySelector('.approvals-dock-count');
  if (count) count.textContent = waiting === 1 ? '1 waiting' : `${waiting} waiting`;
}

// A request that names no conversation. Never placed in the conversation on
// screen: that fallback is the misattribution this replaces. A routine's
// low-risk read, and a request a saved "Always allow" covers, are answered by
// the server before they get here, with or without a window, so what arrives
// is what the server did not answer; the same decision is asked again below,
// as in handlePermissionRequest.
function handleOwnerlessPermissionRequest(d) {
  const req = d.request || {};
  const requestId = d.request_id || '';
  const list = approvalsDockList();
  if (RundockPermissions.permissionEnded(endedPermissions, requestId)) return;
  const toolName = req.tool_name || 'Unknown';
  const input = req.input || {};
  const decision = (req.boundary || req.answer_file === true || req.credential === true)
    ? { action: 'card' }
    : RundockPermissions.decidePermission(classifyRisk(toolName, input),
      RundockPermissions.verdictAllowKey(req.code_mode_verdict) || toolAllowKey(toolName, input), alwaysAllowedTools, req.code_mode_verdict || undefined,
      { toolName, input });
  if (decision && decision.action === 'allow') {
    if (ws) ws.send(JSON.stringify({ type: 'permission_response', requestId, conversationId: '', allow: true }));
    return;
  }
  if (!list) return;
  renderPermissionCard(d, '', list);
  updateApprovalsDock();
}

// A request is over: it timed out, was answered here or in another window,
// its conversation was stopped, or the process that asked went away. Every
// copy of its card settles, whichever road it arrived by, and a copy still
// queued for a background conversation is kept to be shown as ended.
function endPermissionRequest(requestId, reason, allow) {
  if (!requestId) return;
  // Already known to be over: nothing new to say. The one exception is a
  // click the server says came too late, which the card must then admit.
  if (RundockPermissions.permissionEnded(endedPermissions, requestId) && reason !== 'not-pending') return;
  const queued = RundockPermissions.findPendingPermission(pendingPermissionsByConvo, requestId);
  // Answered in THIS window: the card already says what was chosen, and the
  // broadcast that follows every answer must not relabel it as another
  // window's. It is still recorded as ended, so a late copy cannot revive it.
  const answeredHere = reason === 'answered' && !pendingPermissions.has(requestId) && !queued;
  RundockPermissions.markPermissionEnded(endedPermissions, requestId, reason, allow);
  const copy = RundockPermissions.endedPermissionCopy(reason, allow);
  if (!answeredHere) resolvePermissionCard(requestId, copy.allowed, copy.label, false);
  pendingPermissions.delete(requestId);
  const convoId = RundockPermissions.removePendingPermission(pendingPermissionsByConvo, requestId);
  if (queued && convoId) keepEndedCard(convoId, requestId, queued.payload);
  // A card already kept says how it ended last: answered here, then too late.
  for (const kept of endedQueuedPermissions.values()) {
    const entry = kept.get(requestId);
    if (entry) entry.outcome = RundockPermissions.permissionEnded(endedPermissions, requestId);
  }
  // L4: a background card that ended must clear its own contribution to the
  // unread badge. Only once the conversation has no other pending card, and
  // only the permission reason so a co-occurring unread message survives.
  if (convoId && RundockPermissions.pendingPermissionsFor(pendingPermissionsByConvo, convoId).length === 0) {
    unread.resolvePermission(convoId);
    updateUnreadBadge();
    renderConvoList();
  }
  const t = document.getElementById('thinking-indicator');
  if (t) t.style.display = '';
}

// A request that ended, or was answered, while its card was held for a
// conversation, kept to be shown once, settled, the next time that
// conversation is opened. It keeps how it ended, so it never depends on the
// record of ended requests, which forgets the oldest.
function keepEndedCard(convoId, requestId, payload) {
  let m = endedQueuedPermissions.get(convoId);
  if (!m) { m = new Map(); endedQueuedPermissions.set(convoId, m); }
  m.set(requestId, { payload, outcome: RundockPermissions.permissionEnded(endedPermissions, requestId) });
}

// After a reconnect the server names every request still pending. Anything
// this window holds that is not named ended while it was away.
function reconcilePendingPermissions(pendingIds) {
  const held = [...pendingPermissions.keys()];
  for (const entry of pendingPermissionsByConvo) held.push(...entry[1].keys());
  for (const id of RundockPermissions.staleRequestIds(held, pendingIds)) endPermissionRequest(id, 'ended');
}

function respondPermission(requestId, allow, always, allowFolder) {
  const pending = pendingPermissions.get(requestId);
  if (!pending || !ws) return;
  if (RundockPermissions.permissionEnded(endedPermissions, requestId)) return;
  pendingPermissions.delete(requestId);
  // Answered: the copy held for its conversation must never render live
  // again. It is kept to be shown once more, settled, on the next return.
  const held = RundockPermissions.findPendingPermission(pendingPermissionsByConvo, requestId);
  RundockPermissions.removePendingPermission(pendingPermissionsByConvo, requestId);

  ws.send(JSON.stringify({
    type: 'permission_response',
    requestId: requestId,
    conversationId: pending.convoId,
    ...(allowFolder && pending.grantDir ? { grantDir: pending.grantDir } : {}),
    allow: allow,
    // Answered on a card a person saw, so the agent can be told it was
    // approved. The auto-allow paths above never send it.
    card: true,
    toolInput: pending.toolInput || {}
  }));

  // Store always-allow pattern if requested. A request with no key has no
  // Always allow on its card, and saves nothing however it is answered.
  if (allow && always && pending.key) {
    alwaysAllowedTools.add(pending.key);
    // Written back so the answer outlives this tab. The cache is updated first
    // so the next card in the same session is silent whether or not the write
    // lands; if it fails, the server tells the interface and the answer is
    // asked again next time rather than being silently kept.
    try { ws.send(JSON.stringify({ type: 'add_tool_allow', key: pending.key })); } catch (e) {}
  }

  // Replace the card with a resolved indicator. One held for its conversation
  // is recorded as answered, with what it said, so any later copy of it is
  // drawn just as settled, and the next return to that conversation shows it.
  const copy = RundockPermissions.endedPermissionCopy('answered-here', allow, always);
  const said = resolvePermissionCard(requestId, copy.allowed, copy.label, true);
  if (held) {
    RundockPermissions.markPermissionAnswered(endedPermissions, requestId, allow, always, said);
    keepEndedCard(held.convoId, requestId, held.payload);
  }

  // Resume thinking indicator
  const t = document.getElementById('thinking-indicator');
  if (t) t.style.display = '';
}

// Replace an answered permission card with its resolved indicator. Shared with
// the WS permission_timeout branch in app.js, which answers the same card when
// the server auto-denies it: that branch used to write its own markup, which
// had drifted to a different shape from this one.
//
// keepSummary decides whether the card's own summary text is carried into the
// resolved state. The user-answered path keeps it so the thread still reads as
// a record of what was approved; the timeout path never showed it. Returns
// the words the settled card shows beside its label.
function resolvePermissionCard(requestId, allowed, label, keepSummary, text) {
  const card = document.getElementById('perm-' + requestId);
  if (!card) return;
  // A card in the approvals dock keeps its summary whichever way it settled:
  // there is no thread around it to say what it was about. `text`, when
  // given, is what the settled card says instead: a card drawn already over
  // has no live summary to read back, so it is told what it was.
  const inDock = !!card.closest('#approvals-dock');
  const summary = typeof text === 'string' ? text
    : ((keepSummary || inDock) ? (card.querySelector('.permission-summary')?.textContent || '') : '');
  card.innerHTML = RundockChatMarkup.permissionResolvedHtml(allowed, label, summary ? esc(summary) : '');
  // A settled card is smaller, and one that leaves takes its space with it:
  // either way the cards around it move.
  unarmCardsIn(card.parentNode, card);
  if (inDock) {
    // Settled cards leave the dock after a moment, long enough to read.
    setTimeout(() => { const list = card.parentNode; card.remove(); unarmCardsIn(list); updateApprovalsDock(); }, 4000);
    updateApprovalsDock();
  }
  return summary;
}

function formatToolName(name) {
  const labels = {
    'Read': 'Reading files...', 'Glob': 'Searching files...', 'Grep': 'Searching content...',
    'Bash': 'Running a command...', 'Write': 'Writing a file...', 'Edit': 'Editing a file...',
    'WebSearch': 'Searching the web...', 'WebFetch': 'Fetching a page...',
    'Agent': 'Delegating to a specialist...', 'Skill': 'Running a skill...',
    'TodoWrite': 'Updating tasks...', 'NotebookEdit': 'Editing notebook...',
    'ListMcpResourcesTool': 'Checking connectors...', 'ReadMcpResourceTool': 'Reading from connector...',
    'ToolSearch': 'Looking up tools...'
  };
  // Check for MCP tools (mcp__service__tool format)
  if(name.startsWith('mcp__')) {
    const parts = name.split('__');
    const service = parts[1] || '';
    return `Checking ${service}...`;
  }
  return labels[name] || `Working...`;
}
function formatToolShort(name) {
  if (name.startsWith('mcp__')) {
    const parts = name.split('__');
    return parts[1] || 'MCP';
  }
  return name;
}

// ===== TURN USED =====
// What one reply used: how long the agent worked on it, as its runtime
// reported it, and behind Details the steps it took and the tokens the
// runtime reported for it. It is only drawn: nothing here is kept with the
// message or sent to any agent. A value that isn't a valid number is left out.
let turnTokensSeq = 0;

const TURN_TOKEN_KEYS = {
  claude: ['Claude Code', [['input_tokens', 'input'], ['output_tokens', 'output'], ['cache_read_input_tokens', 'read from cache'], ['cache_creation_input_tokens', 'written to cache']]],
  codex: ['Codex', [['inputTokens', 'input'], ['cachedInputTokens', 'cached input'], ['outputTokens', 'output'], ['reasoningOutputTokens', 'reasoning output']]],
};

function isTurnDuration(ms) {
  return Number.isFinite(ms) && ms >= 0 && ms <= Number.MAX_SAFE_INTEGER;
}

function isTurnCount(n) {
  return Number.isSafeInteger(n) && n >= 0;
}

// Whole seconds, rounded down: a reply that took 59.9 s worked 59 s.
function turnWorkedLabel(ms) {
  const s = Math.floor(ms / 1000);
  const two = (n) => String(n).padStart(2, '0');
  if (s < 1) return 'Worked under 1 s';
  if (s < 60) return `Worked ${s} s`;
  if (s < 3600) return `Worked ${Math.floor(s / 60)} min ${two(s % 60)} s`;
  return `Worked ${Math.floor(s / 3600)} h ${two(Math.floor(s / 60) % 60)} min`;
}

// Commas every three digits, whatever the locale.
function groupThousands(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// The counts the runtime reported, as a sentence, or '' when it reported none.
// Each runtime's own keys only: Codex's are camelCase.
function turnTokenSentence(usage, runtime) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return '';
  const [name, keys] = TURN_TOKEN_KEYS[runtime === 'codex' ? 'codex' : 'claude'];
  const parts = keys.filter(([key]) => isTurnCount(usage[key])).map(([key, label]) => `${groupThousands(usage[key])} ${label}`);
  return parts.length ? `Tokens as ${name} reported them: ${parts.join(', ')}.` : '';
}

// The line under a reply: "6 steps \u00b7 Worked 4 min 05 s", then Details, which
// opens the step rows and the token sentence in place. Null when the turn has
// neither steps nor a valid time.
function buildActivitySummary(toolCalls, turnStartTime, durationMs, usage, runtime) {
  const steps = Array.isArray(toolCalls) ? toolCalls : [];
  const worked = isTurnDuration(durationMs) ? turnWorkedLabel(durationMs) : '';
  const words = [steps.length ? `${steps.length} step${steps.length === 1 ? '' : 's'}` : '', worked].filter(Boolean).join(' \u00b7 ');
  if (!words) return null;
  const tokens = turnTokenSentence(usage, runtime);

  const used = document.createElement('div');
  used.className = 'turn-used activity-summary';
  const row = document.createElement('div');
  row.className = 'turn-used-row';
  const line = document.createElement('span');
  line.className = 'turn-used-line';
  line.textContent = words;
  row.appendChild(line);
  used.appendChild(row);
  if (!steps.length && !tokens) return used;

  const panel = document.createElement('div');
  panel.className = 'turn-tokens';
  panel.id = `turn-tokens-${++turnTokensSeq}`;
  panel.hidden = true;
  // Focusable by a click, never by Tab, so Escape works from inside it too.
  panel.tabIndex = -1;
  if (steps.length) {
    const list = document.createElement('div');
    list.className = 'activity-list';
    for (const tc of steps) {
      const elapsedSec = (tc.time - turnStartTime) / 1000;
      const elapsedLabel = !turnStartTime ? '' : elapsedSec >= 60 ? Math.floor(elapsedSec / 60) + 'm' + (Math.round(elapsedSec % 60) ? ' ' + Math.round(elapsedSec % 60) + 's' : '') : elapsedSec.toFixed(1) + 's';
      const stepRow = document.createElement('div');
      stepRow.className = 'activity-row';
      stepRow.innerHTML = `<span class="activity-time">${elapsedLabel}</span><span class="activity-tool">${esc(formatToolShort(tc.tool))}</span>`;
      list.appendChild(stepRow);
    }
    panel.appendChild(list);
  }
  if (tokens) {
    const sentence = document.createElement('div');
    sentence.className = 'turn-tokens-line';
    sentence.textContent = tokens;
    panel.appendChild(sentence);
  }

  const details = document.createElement('button');
  details.type = 'button';
  details.className = 'turn-details';
  details.setAttribute('aria-expanded', 'false');
  details.setAttribute('aria-controls', panel.id);
  details.textContent = 'Details';
  const setOpen = (open) => { details.setAttribute('aria-expanded', String(open)); panel.hidden = !open; };
  details.addEventListener('click', () => setOpen(details.getAttribute('aria-expanded') !== 'true'));
  // Escape closes it from the button or from inside it, and hands focus back
  // to the button. With it shut, Escape is left for the find bar.
  const closeOnEscape = (e) => {
    if (e.key !== 'Escape' || panel.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
    details.focus();
  };
  details.addEventListener('keydown', closeOnEscape);
  panel.addEventListener('keydown', closeOnEscape);
  row.appendChild(details);
  used.appendChild(panel);
  return used;
}

function scrollBottom(force) {
  const m=document.getElementById('messages'); if(!m) return;
  if (force) { userScrolledUp = false; m.scrollTop=m.scrollHeight; return; }
  if (!userScrolledUp) m.scrollTop=m.scrollHeight;
}

// ===== SUMMARISED DIVIDER =====
// Where a long conversation was summarised to make room: the runtime kept a
// summary of the turns above and carries on from it. Drawn only from a
// compaction entry, live or stored, never from any text. The row holds a
// button, so it is not marked as a separator. "Why?" opens the explanation
// beneath, in place, and closes it again. Summaries with nothing drawn between
// them are one line with a count (joinSummarised).
let summarisedExplainSeq = 0;
const SUMMARISED_EXPLANATION = 'Long conversations are summarised so the agent can carry on. It keeps a summary of everything above, and may not recall every detail. For a new topic, start a new conversation.';

function summarisedGlyph() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const attrs = { class: 'summarised-glyph', viewBox: '0 0 24 24', width: '12', height: '12', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' };
  for (const [name, value] of Object.entries(attrs)) svg.setAttribute(name, value);
  for (const d of ['m7 20 5-5 5 5', 'm7 4 5 5 5-5']) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

function summarisedNowrap(...parts) {
  const span = document.createElement('span');
  span.className = 'summarised-nowrap';
  span.append(...parts);
  return span;
}

// The words and the "Why?" button, written into a divider's label.
function fillSummarisedLabel(divider) {
  const label = divider.querySelector('.summarised-label');
  const explain = divider.querySelector('.summarised-explain');
  const why = document.createElement('button');
  why.type = 'button';
  why.className = 'summarised-why';
  why.setAttribute('aria-expanded', 'false');
  why.setAttribute('aria-controls', explain.id);
  why.textContent = 'Why?';
  const setOpen = (open) => { why.setAttribute('aria-expanded', String(open)); explain.hidden = !open; };
  why.addEventListener('click', () => setOpen(why.getAttribute('aria-expanded') !== 'true'));
  // Escape closes it while it has focus, and does nothing else: the find bar's
  // document-level Escape is left for when the explanation is already shut.
  why.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || why.getAttribute('aria-expanded') !== 'true') return;
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
  });
  // Empty until a summary joins this line live (joinSummarised): a screen
  // reader says what is written into a status region already in the page, and
  // an empty one says nothing when a conversation is opened.
  const said = document.createElement('span');
  said.className = 'summarised-said';
  said.setAttribute('role', 'status');
  const last = document.createElement('span');
  last.className = 'summarised-last';
  last.textContent = 'room';
  label.replaceChildren(said, summarisedNowrap(summarisedGlyph(), 'Earlier'), ' messages were summarised to make ', summarisedNowrap(last, why));
}

function createSummarisedDivider(opts) {
  const o = opts || {};
  const divider = document.createElement('div');
  divider.className = 'msg-summarised';
  if (typeof o.key === 'string' && o.key) divider.dataset.compactionKey = o.key;
  const row = document.createElement('div');
  row.className = 'summarised-row';
  const line = () => { const l = document.createElement('div'); l.className = 'summarised-line'; return l; };
  const label = document.createElement('div');
  label.className = 'summarised-label';
  row.append(line(), label, line());
  const explain = document.createElement('div');
  explain.className = 'summarised-explain';
  explain.id = `summarised-explain-${++summarisedExplainSeq}`;
  explain.hidden = true;
  explain.textContent = SUMMARISED_EXPLANATION;
  divider.append(row, explain);
  fillSummarisedLabel(divider);
  return divider;
}

// Every summary a line stands for: the one it was drawn for, then each that
// joined it. summariesIn reads them from all the lines drawn in a container.
function summarisedKeys(line) {
  return [line.dataset.compactionKey, ...JSON.parse(line.dataset.joinedKeys || '[]')].filter(Boolean);
}

function summariesIn(box) {
  return [...box.children].filter(el => el.classList.contains('msg-summarised')).flatMap(summarisedKeys);
}

// The summary line directly above an element, or null when anything the person
// can see is between them. The rest of a cut reply is out of sight until it
// has words, by the same test as the stylesheet's.
function summarisedLineAbove(el) {
  let at = el.previousElementSibling;
  while (at && at.matches('.msg-agent.summarised-continuation:has(.streaming-text:empty):not(:has(.activity-summary))')) at = at.previousElementSibling;
  return at && at.matches('.msg-summarised:not(.summarising)') ? at : null;
}

// Two lines with nothing between them become one: `kept` counts what `gone`
// counted, and `gone` leaves the page. The "Why?" button is never moved or
// redrawn, so it keeps its focus and its explanation stays as it was.
function joinSummarised(kept, gone, live) {
  kept.dataset.joinedKeys = JSON.stringify([...summarisedKeys(kept).slice(1), ...summarisedKeys(gone)]);
  gone.remove();
  kept.querySelector('.summarised-last').textContent = `room (${summarisedKeys(kept).length} times)`;
  const said = live && kept.querySelector('.summarised-said');
  if (!said || said.firstChild) return;
  // The line's words move into its status region, which was in the page first.
  const [, earlier, words, end] = kept.querySelector('.summarised-label').childNodes;
  said.append(earlier, words, end.firstChild);
}

// A stored summary drawn at the end of a conversation being drawn again, from
// the server's history or from the messages the window holds. Nothing for one
// that a line here, or on the page it is going into, already counts.
function appendSummarised(box, key, page) {
  if (typeof key !== 'string' || !key || summariesIn(box).includes(key) || (page && summariesIn(page).includes(key))) return;
  const line = createSummarisedDivider({ key });
  box.appendChild(line);
  const above = summarisedLineAbove(line);
  if (above) joinSummarised(above, line);
}

// Where a row goes in the conversation on screen: after what the agent has
// said so far, and before the thinking indicator, which stays last while the
// agent works.
function placeSummarisedRow(m, row) {
  const t = document.getElementById('thinking-indicator');
  if (t && t.parentNode === m) t.before(row);
  else m.appendChild(row);
}

// A summary the runtime finished, drawn in the conversation on screen and
// nowhere else. Each key is counted once, whatever is already drawn. With
// nothing between it and the line above, it joins that line, and a reply cut
// there already goes on below it. Otherwise it has its own, and one in
// the middle of a reply ends that reply's bubble here: the divider follows it,
// and the rest of the reply starts a new bubble below with its own sender
// line. streamTextAfterCut keeps the two apart, as it does for a put-back card.
function drawCompactionDivider(convoId, key) {
  const m = document.getElementById('messages');
  if (!m || typeof key !== 'string' || !key || activeConversation?.id !== convoId) return null;
  if (summariesIn(m).includes(key)) { clearSummarising(convoId); return null; }
  const settling = summarisingRow(m, convoId);
  const divider = settling ? settleSummarising(settling, key) : createSummarisedDivider({ key });
  if (!settling) placeSummarisedRow(m, divider);
  const above = summarisedLineAbove(divider);
  if (above) { joinSummarised(above, divider, true); scrollBottom(); return above; }
  let state = null;
  try { state = typeof getConvoState === 'function' ? getConvoState(convoId) : null; } catch (e) { state = null; }
  const live = state && state.currentStreamingMsg && state.currentStreamingMsg.parentNode === m ? state.currentStreamingMsg : null;
  const FOLLOWING = 4; // Node.DOCUMENT_POSITION_FOLLOWING
  if (live && (live.compareDocumentPosition(divider) & FOLLOWING)) {
    const next = live.cloneNode(true);
    const text = next.querySelector('.streaming-text');
    if (text) text.replaceChildren();
    next.querySelectorAll('.activity-summary').forEach(el => el.remove());
    // Hidden by the stylesheet until the rest of the reply arrives, so no
    // empty bubble sits under the divider while the agent picks up again.
    next.classList.add('summarised-continuation');
    divider.after(next);
    state.streamPrefix = typeof state.streamedText === 'string' ? state.streamedText : '';
    state.currentStreamingMsg = next;
  }
  scrollBottom();
  return divider;
}

// WHILE THE RUNTIME SUMMARISES, only from its own announcement that it has
// started: the row the divider will settle into, saying so in a status region
// a screen reader hears, with the reconnect card's waiting dot (held still
// under reduced motion). One per conversation, drawn only when on screen.
function summarisingRow(m, convoId) {
  return [...m.querySelectorAll('.msg-summarised.summarising')].find(el => el.dataset.summarisingConvo === convoId) || null;
}

function showSummarising(convoId) {
  const m = document.getElementById('messages');
  if (!m || typeof convoId !== 'string' || activeConversation?.id !== convoId) return null;
  const existing = summarisingRow(m, convoId);
  if (existing) return existing;
  const row = document.createElement('div');
  row.className = 'msg-summarised summarising';
  row.dataset.summarisingConvo = convoId;
  const inner = document.createElement('div');
  inner.className = 'summarised-row';
  const line = () => { const l = document.createElement('div'); l.className = 'summarised-line'; return l; };
  const label = document.createElement('div');
  label.className = 'summarised-label';
  label.setAttribute('role', 'status');
  const dot = document.createElement('span');
  dot.className = 'auth-pulse';
  dot.setAttribute('aria-hidden', 'true');
  label.append(dot, 'Summarising earlier messages…');
  inner.append(line(), label, line());
  row.append(inner);
  placeSummarisedRow(m, row);
  scrollBottom();
  return row;
}

// Finished: the same row becomes the divider in place. Its label stays the
// status region, so a screen reader hears the finish as it heard the start.
function settleSummarising(row, key) {
  const done = createSummarisedDivider({ key });
  row.classList.remove('summarising');
  delete row.dataset.summarisingConvo;
  row.dataset.compactionKey = key;
  done.querySelector('.summarised-said').remove();
  row.querySelector('.summarised-label').replaceChildren(...done.querySelector('.summarised-label').childNodes);
  row.append(done.querySelector('.summarised-explain'));
  return row;
}

// A summary that will not finish: the runtime said so, or the turn ended,
// failed or was stopped first. The live row goes, and no divider is drawn.
function clearSummarising(convoId) {
  const m = document.getElementById('messages');
  const row = m ? summarisingRow(m, convoId) : null;
  if (row) row.remove();
}

// The Allow card's body: a line per teammate with its avatar, name and task,
// then how fast the plan's allowance would go, counting the teammates, the
// helpers beside them and whoever already runs in the conversation, plus one.
function allowCardBody(d, convoId) {
  const words = RundockRoomWords;
  const req = d.request;
  const box = document.createElement('div');
  box.className = 'allow-helpers';
  for (const h of req.helpers) {
    const line = document.createElement('div');
    line.className = 'allow-helper';
    const name = document.createElement('span');
    name.className = 'allow-helper-name';
    name.textContent = agentDisplayName(h.agent);
    const task = document.createElement('span');
    task.className = 'allow-helper-task';
    task.textContent = String(h.task || '');
    line.append(RundockRoomPanel.avatar(h.agent), name, task);
    box.append(line);
  }
  const lead = agentDisplayName(d._agent);
  const running = RundockRoomPanel.running(convoId);
  const members = req.helpers.map(h => ({ name: agentDisplayName(h.agent) }))
    .concat(Array.from({ length: Number(req.helper_others) || 0 }, () => ({ name: null })));
  const rate = document.createElement('div');
  rate.className = 'allow-rate';
  rate.textContent = words.rateLine(lead, members, members.length + running.length + 1, words.names(lead, running));
  box.append(rate);
  return box;
}

// "Asked by <helper>, helping <lead>": a teammate after its avatar, any other
// helper after the bolt by its label, a Codex helper by its nickname.
function helperOrigin(d) {
  const h = d._helper || {};
  const codex = h.runtime === 'codex';
  // Claude Code's type for a teammate is its agent name, which can differ
  // from its id; a type naming no agent is a helper outside the team.
  const mate = codex ? null : (agents.find(a => a && a.name === h.agentType) || agents.find(a => a && a.id === h.agentType));
  const line = document.createElement('div');
  line.className = 'permission-origin';
  const words = document.createElement('span');
  const name = mate ? agentDisplayName(mate.id) : (codex ? String(h.agentType || '') : RundockRoomWords.helperLabel(h.agentType));
  words.textContent = RundockRoomWords.askedBy(name, agentDisplayName(d._agent));
  line.append(mate ? RundockRoomPanel.avatar(mate.id) : RundockRoomPanel.bolt(), words);
  return line;
}

return {
  dispatchMessage, sendMessage, startProcessing, finishProcessing,
  cancelProcessing, handleActiveProcesses, addAgentMsg, addUserMsg,
  addSystemMsg, addDelegateStoppedMsg, addOverlapMsg, toolAllowFailed, streamTextAfterCut, buildDelegationDivider, buildDelegateStoppedNotice, buildOverlapNotice, renderAuthErrorCard, copyAuthCmd, agentDisplayName,
  renderCodexQuotaCard, renderCodexGuidanceCard, renderCodexErrorPill, buildConnectorCard, addConnectorCard, connectorStep, connectorPress,
  createHistoryDivider, renderSessionHistory, classifyRisk,
  describeToolRequest, toolAllowKey, handlePermissionRequest, setStandingToolAllows,
  renderPermissionCard, renderPendingPermissionCards, respondPermission,
  resolvePermissionCard, handleOwnerlessPermissionRequest, endPermissionRequest,
  reconcilePendingPermissions, cardArming,
  formatToolName, formatToolShort, buildActivitySummary, scrollBottom,
  createSummarisedDivider, appendSummarised, drawCompactionDivider, showSummarising, clearSummarising,
  turnWorkedLabel, groupThousands,
};
}));
