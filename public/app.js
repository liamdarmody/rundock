/**
 * Rundock Client Application
 *
 * Table of Contents:
 * ─────────────────────────────────────────────
 * 1. CONSTANTS & STATE ............... Global variables, icons, state objects
 * 2. HELPERS ......................... Agent helpers, formatting, escaping
 * 3. WEBSOCKET ....................... connect, setConn
 * 4. MESSAGE HANDLING ................ handle, handleAssistant, handleResult
 * 5. AGENT LIST & SIDEBAR ........... moved to views/team.js
 * 6. ORG CHART ....................... moved to views/team.js (resize listener stays)
 * 7. AGENT PROFILE .................. moved to views/profile.js
 * 8. CONVERSATIONS .................. moved to views/conversations.js (pendingListAdd stays)
 * 9. CHAT & MESSAGING ............... moved to views/chat.js (agent tick, permission stores stay)
 * 10. VIEWS & NAVIGATION ............ switchNav, showView, goHome, toggleTheme
 * 11. FILE TREE & EDITOR ............ moved to views/files.js (tree cache, icon tables, menu listeners stay)
 * 12. MARKDOWN RENDERING ............ moved to markdown-render.js (the wiring,
 *                                     the theme swap and the aliases stay)
 * 13. SKILLS ........................ moved to views/skills.js
 * 14. SETTINGS ...................... moved to views/settings.js
 * 15. WORKSPACE PICKER .............. handleWorkspaces, showWorkspacePicker
 * 16. EVENT LISTENERS & INIT ........ keydown, resize, connect()
 * 17. IN-VIEW FIND BAR .............. moved to views/find.js (findState, initFindBar() call stay)
 * 18. UNIVERSAL SEARCH PALETTE ...... moved to views/palette.js (open/sel flags, group limit stay)
 * ─────────────────────────────────────────────
 */

// ===== 1. CONSTANTS & STATE =====

// Durable key-value persistence. In the desktop app the page's origin is
// http://localhost:<port> with an OS-assigned port, so localStorage is
// scoped to an origin that changes every launch and silently loses
// everything. There, durable state lives in the main process (a file under
// userData): preload exposes a synchronous snapshot, taken before this
// script runs, so boot-time reads like the theme apply without a flash, and
// writes go through IPC. In a plain browser localStorage behaves normally
// and is used as before. Same semantics either way: string in, string out,
// null when absent, and a write that cannot persist never throws.
const persist = (() => {
  const api = typeof window !== 'undefined' && window.electronAPI && window.electronAPI.storage;
  if (api && api.snapshot) {
    return {
      get(key) { return Object.prototype.hasOwnProperty.call(api.snapshot, key) ? api.snapshot[key] : null; },
      set(key, value) {
        api.snapshot[key] = String(value);
        try { api.set(key, String(value)); } catch (e) { /* best-effort */ }
      },
    };
  }
  return {
    get(key) { try { return localStorage.getItem(key); } catch (e) { return null; } },
    set(key, value) { try { localStorage.setItem(key, String(value)); } catch (e) { /* private mode */ } },
  };
})();

const sunIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>`;
const moonIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;

let ws=null, agents=[], conversations=[], activeConversation=null, currentView='home', currentFilePath=null, skills=[], skillsLoaded=false, currentWorkspacePath=null, servingWorkspacePath, rosterWorkspacePath, rosterRoutinesHere=null, workspaceAnalysis=null, workspaceIsEmpty=false, workspaceMode='notes', sandboxManaged=true, setupComplete=true, conversationsLoaded=false, activeSidebarPill='all', convoLists=[];
let runtimeStatus = null; // { defaultRuntime, claude: {installed, authenticated, version}, codex: {...} }
const agentLastActivity = {}; // { agentId: { time: Date, label: string } }
// Per-conversation state: { convoId: { isProcessing, currentStreamingMsg, latestText } }
const convoState = {};
let pendingActiveProcesses = null; // Deferred until conversations are loaded
// Tiptap editor for markdown files. Non-markdown files (.json, .yaml, .png,
// etc.) fall through to the legacy preview/edit pane unchanged.
let activeTiptapEditor = null;
let _tiptapEditorModule = null;
let _tiptapEditorModuleResolved = null;
// THE ONE DEBOUNCED SAVE for whatever file is open: the text editor, the
// rich editor, the board and any writable viewer after them announce a
// change and this decides when to write. See public/save-scheduler.js.
const fileSaves = RundockSaveScheduler.create();
// The server's OS, learned from the server_info handshake. Gates OS-specific
// affordances (e.g. Reveal in Finder) so a dead row never shows off macOS.
let serverPlatform = null;
// The zone the server reads a schedule in, as it reported it beside the last
// roster, or null when it reported none. Never this window's own zone, which
// can differ when the server is on another computer.
let serverZone = null;
// The routines the last roster said are failing, for the notices and the rows.
let rosterFailing = [];
// File-type registry: non-markdown views live in public/viewers/.
// Loaded on demand, same pattern as the editor module above.
let _viewersModule = null, _viewersModuleResolved = null, activeFileViewer = null;
// The file-surface lifecycle that uses these caches (the module loaders,
// Tiptap init/teardown, viewers and artifact-review mounts, the external-edit
// guard, and closeOpenFile) lives in views/files.js; the declarations above
// stay here as shared state for the find bar, the init listeners, and the WS
// dispatch.
// True when the open file has unsaved user edits. This, not a comparison of
// re-serialized content, decides whether a live external change reloads
// seamlessly or prompts a conflict: the rich editor's markdown serializer is
// not byte-idempotent (e.g. it normalises emphasis and list markers), so a
// clean, unedited file would otherwise look "dirty" and false-conflict. Set on
// edit in each surface, cleared on load and on our own save.
let editorDirty = false;

// saveFileGuarded, the external-edit conflict UI, currentLiveContent,
// handleExternalFileChange, destroyTiptapEditorIfActive, and closeOpenFile
// live in views/files.js.

// Session continuity: the conversation that was last opened in this workspace.
// Seeded from the server-persisted value on workspace load, updated on every
// openConversation call. Used by pickDefaultConversation to land the user back
// where they were when they reopen Rundock or switch workspaces.
let lastActiveConversationId = null;
let _persistLastActiveTimer = null;
function persistLastActiveConversation(id) {
  lastActiveConversationId = id;
  // Debounce the server write so rapid switches between conversations collapse
  // into a single .rundock/state.json write.
  clearTimeout(_persistLastActiveTimer);
  _persistLastActiveTimer = setTimeout(() => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'set_last_active_conversation', id }));
    }
  }, 500);
}
// Returns the conversation that should be loaded by default, or null when
// nothing is suitable and the caller should fall through to workspace routing
// (new conversation, team view, setup, etc.). Priority order:
//   1. Any processing (currently working) conversation
//   2. The last-opened conversation if it still exists and is not archived
//   3. The most recently active non-archived conversation (top of "All")
// Replaces the pre-0.8.10 "first pinned" default which became inconsistent with
// the recency-sorted sidebar after the pill-filter rework.
function pickDefaultConversation() {
  const processing = conversations.find(c => getConvoState(c.id).isProcessing);
  if (processing) return processing;
  if (lastActiveConversationId) {
    const last = conversations.find(c => c.id === lastActiveConversationId && c.status !== 'archived');
    if (last) return last;
  }
  const active = conversations.filter(c => c.status !== 'archived');
  if (!active.length) return null;
  return active.reduce((best, c) => {
    const bt = new Date(best.lastActiveAt || best.createdAt || 0).getTime();
    const ct = new Date(c.lastActiveAt || c.createdAt || 0).getTime();
    return ct > bt ? c : best;
  });
}
let orgZoomOffset = 0; // User zoom adjustment: +/- steps of 0.1 on top of auto-fit scale
// Org chart layout: 'vertical' (top-down, the default) or 'horizontal'
// (left-to-right). A viewing preference, so one global setting; anything
// stored other than 'horizontal' reads as vertical.
const ORG_ORIENTATION_KEY = 'rundock.orgOrientation';
let orgOrientation = persist.get(ORG_ORIENTATION_KEY) === 'horizontal' ? 'horizontal' : 'vertical';
// Unread-signal bookkeeping by reason (message vs pending permission) lives in
// unread-state.js (unit-tested), so a permission card timing out clears its own
// contribution without wiping a co-occurring unread message.
const unread = RundockUnread.createUnreadState();
const workingConvos = new Set(); // convoIds with agents actively processing

// ===== 2. HELPERS =====

function updateWorkingBadge() {
  const navBtn = document.querySelector('[data-nav="team"]');
  if (!navBtn) return;
  let badge = navBtn.querySelector('.nav-badge-working');
  const anyWorking = Object.values(convoState).some(s => s.isProcessing);
  if (anyWorking) {
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'nav-badge-working';
      navBtn.appendChild(badge);
    }
  } else {
    if (badge) badge.remove();
  }
}

function updateUnreadBadge() {
  const navBtn = document.querySelector('[data-nav="conversations"]');
  if (!navBtn) return;
  let badge = navBtn.querySelector('.nav-badge');
  if (unread.size() > 0) {
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'nav-badge';
      navBtn.appendChild(badge);
    }
  } else {
    if (badge) badge.remove();
  }
}

// A failed-routine dot used to render here, on the nav rail, so a failure was
// visible without opening the view that governs it. Removed 2026-08-27: it
// read as distracting in practice. `RundockRoutinesModel.anyFailure` (the
// model function this used to ask) stays in routines-model.js, tested, in
// case a quieter signal for this replaces it later.

function esc(t){const d=document.createElement('div');d.textContent=t;return d.innerHTML;}
function escAttr(t){return t.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
function stripMd(t){return t.replace(/\*\*(.*?)\*\*/g,'$1').replace(/\*(.*?)\*/g,'$1').replace(/~~(.*?)~~/g,'$1').replace(/`([^`]+)`/g,'$1').replace(/^#+\s/gm,'').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g,'$2').replace(/\[\[([^\]]+)\]\]/g,'$1').replace(/==(.*?)==/g,'$1');}
// Marker scanning/stripping logic lives in markers.js (unit-tested; loaded
// before this file). This alias keeps the historical call sites readable.
function stripRundockMarkers(t){return RundockMarkers.stripMarkers(t);}

function formatTimeAgo(input) {
  if (!input) return 'never';
  const d = input instanceof Date ? input : new Date(input);
  const diff = Math.floor((Date.now() - d) / 1000);
  if (diff < 60) return 'Just now';
  if (diff < 3600) return `${Math.floor(diff/60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff/3600)}h ago`;
  return `${Math.floor(diff/86400)}d ago`;
}

function getTeamAgents() { return agents.filter(a => a.status === 'onTeam' && a.type !== 'platform'); }
function getPlatformAgents() { return agents.filter(a => a.status === 'onTeam' && a.type === 'platform'); }
function getGuide() { return agents.find(a => a.type === 'platform'); }

// ===== 3. WEBSOCKET =====

// LET IN, OR ONE LINE (public/sign-in-model.js, lib/auth). The desktop
// window is let in by its own main process and never sees any of this. A
// browser opened from the printed link trades the one-time code in the
// fragment for a session token, kept in this page's storage and sent as a
// header, and the code leaves the address bar. A tab the server refuses
// shows one line pointing to the terminal (or, on a Windows launcher
// install, to its icon), and keeps trying, so opening the link in this
// browser brings it back by itself.
let everConnected = false;
const pageStorage = (() => { try { return window.localStorage; } catch (e) { return null; } })();
window.fetch = RundockSignIn.withSessionHeader(window.fetch.bind(window), () => RundockSignIn.readToken(pageStorage), location.origin);
async function signInFromLink() {
  const code = RundockSignIn.codeFromHash(location.hash);
  if (!code) return;
  // Out of the address bar and this history entry before anything else; the
  // code is dead after the exchange below in any case.
  history.replaceState(null, '', location.pathname + location.search);
  // Held in memory and tried until the server itself answers: a server
  // still starting (a slow first start under the Windows launcher) is
  // waited for rather than losing the code.
  for (let attempt = 0; attempt < 45; attempt++) {
    try {
      const res = await fetch('/api/auth/session', { method: 'POST', headers: { 'X-Rundock-Code': code }, credentials: 'same-origin', cache: 'no-store' });
      if (res.ok) { RundockSignIn.keepToken(pageStorage, (await res.json()).token); return; }
      if (RundockSignIn.exchangeFinal(res.status)) return;
    } catch (e) { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 2000));
  }
}
async function showIfSignedOut() {
  let signedIn = null;
  let fromLauncher = false;
  try {
    const status = await (await fetch('/api/auth/status', { cache: 'no-store', credentials: 'same-origin' })).json();
    signedIn = !!status.signedIn;
    fromLauncher = !!status.launcher;
  } catch (e) { return; } // server down: the bar says so
  const el = document.getElementById('signed-out');
  if (!el) return;
  if (signedIn) { el.hidden = true; return; }
  el.textContent = RundockSignIn.signedOutLine(everConnected, fromLauncher);
  el.hidden = false;
}

function connect() {
  const p = location.protocol==='https:'?'wss:':'ws:';
  ws = new WebSocket(`${p}//${location.host}`, RundockSignIn.socketProtocols(RundockSignIn.readToken(pageStorage)));
  ws.onopen = () => { everConnected = true; const so = document.getElementById('signed-out'); if (so) so.hidden = true; setConn('connected'); ws.send(JSON.stringify({type:'get_workspaces'})); };
  ws.onmessage = e => handle(JSON.parse(e.data));
  ws.onclose = () => { setConn('disconnected'); packagesConnectionLost(); extensionFetchesConnectionLost(); linkCreatesConnectionLost(); attachmentsConnectionLost(); showIfSignedOut(); setTimeout(connect, 2000); };
  ws.onerror = () => {}; // Prevent unhandled error; onclose fires next
}
function setConn(s) { const b=document.getElementById('connection-bar'); b.className=`connection-bar ${s}`; b.textContent=s==='connected'?'Connected':s==='disconnected'?'Disconnected. Reconnecting...':'Connecting...'; if(s==='connected')setTimeout(()=>b.style.display='none',2000); else b.style.display='block'; }

// ===== 3b. EXTENSION HOST WIRING =====
//
// The three joins between the sandboxed extension host and the running
// client: the roster hydrates the renderer registry the file view's seam
// reads, a transport fetches a renderer's payload over the socket, and every
// roster arrival reconciles the live mount (reconcileExtensionMount, in the
// file view, which owns the mount). The seam reads two globals,
// window.rundockRendererRegistry and window.rundockExtensionUiFetcher, and
// this section is the only product code that assigns them.

// How long a payload fetch waits for its reply before the seam is told to
// draw the plain surface instead. The seam holds the pane blank until the
// fetch settles, so a reply that never comes must still settle it.
const EXTENSION_UI_TIMEOUT_MS = 15000;

// Each roster arrival takes the next number; the registry it builds is
// installed only if no later roster has arrived since, because the registry
// module loads asynchronously and two rosters in flight can resolve out of
// order. The last roster is the truth, whatever order the promises settle.
let extensionRosterSeq = 0;

// Fetches waiting on a reply, keyed by extension id plus renderer id, so
// two fetches in flight each get the reply that names them.
const extensionUiWaiters = new Map();

// The registry module is an ES module the classic client script reaches by
// dynamic import. Overridable so the wiring can be driven in a test without
// a real import against a URL.
function loadRendererRegistryModule() {
  const loader = window.rundockRendererRegistryLoader;
  if (typeof loader === 'function') return Promise.resolve(loader());
  return import('/renderer-registry.js');
}

// The desktop app calls this when it has stopped an extension frame from
// leaving (electron/extension-frame-guards.js). The navigation never
// happened, so no frame saw a second load: the page ends every live view and
// region service here, so the person sees the view stop with its reason
// rather than a misbehaving extension carrying on quietly. Published on
// window because it is called from the main process by name.
if (typeof window !== 'undefined') {
  window.rundockExtensionFrameLeft = function () {
    const loader = window.rundockExtensionHostLoader;
    Promise.resolve(typeof loader === 'function' ? loader() : import('/extension-host.js'))
      .then((host) => { if (host && typeof host.endViewsForLeaving === 'function') host.endViewsForLeaving(); })
      .catch(() => {});
    const service = window.RundockRegionService;
    if (service && typeof service.endAllForLeaving === 'function') service.endAllForLeaving();
  };
}

// Build a registry with the module's own constructor and install it on the
// global, unless a later roster has arrived meanwhile. Resolves with the
// registry installed, or null when superseded.
function installRendererRegistry(build) {
  const seq = ++extensionRosterSeq;
  return loadRendererRegistryModule().then((mod) => {
    if (seq !== extensionRosterSeq) return null;
    const registry = build(mod);
    window.rundockRendererRegistry = registry;
    // The hidden-path rule, published beside the registry that enforces it,
    // for the one caller that must check it without a claim to ask about:
    // the save an extension view can cause (views/files.js).
    if (typeof mod.isHiddenPath === 'function') window.rundockIsHiddenPath = mod.isHiddenPath;
    return registry;
  });
}

// A roster: the new workspace's registry REPLACES the previous one rather
// than merging into it, and the live mount is reconciled against the roster
// once the registry stands, so a mounted extension that the roster no longer
// names, or names disabled, is torn down. The caller hands in the roster
// array itself, from whichever reply it knows carries one; a reply carrying
// no roster array is nothing to reconcile, never a roster of none, so it
// neither replaces the registry nor tears a live mount down.
function extensionRosterArrived(roster) {
  if (!Array.isArray(roster)) return Promise.resolve(null);
  return installRendererRegistry((mod) => {
    const registry = mod.createRendererRegistry();
    registry.registerFromRoster(roster);
    return registry;
  }).then((registry) => {
    if (registry) reconcileExtensionMount(roster);
    if (registry && typeof reconcileRegionServices === 'function') reconcileRegionServices(roster);
    if (registry && typeof reconcileEmbedMounts === 'function') reconcileEmbedMounts(roster);
    // The roster is the first moment anything knows whether this workspace
    // has an extension that draws. Warming is idle-only and silent, so a
    // person with none installed, or one who never opens a diagram, pays
    // nothing for this line; see warmRegionServices.
    if (registry && typeof warmRegionServices === 'function') warmRegionServices();
    if (registry && typeof watchThemeForRegions === 'function') watchThemeForRegions();
    return registry;
  });
}

// A roster error: an EMPTY registry carrying the reason, never the previous
// workspace's registry, so every lookup answers "unregistered, because the
// roster could not be read". The live mount is left alone: an unreadable
// records file says nothing about the extension already on screen, and
// tearing it down with a reason about its absence would state a falsehood.
function extensionRosterFailed(d) {
  const reason = d && typeof d.reason === 'string' && d.reason
    ? d.reason : 'the extension roster could not be read';
  return installRendererRegistry((mod) => mod.createRendererRegistry({ unavailable: reason }));
}

function extensionUiKey(extensionId, rendererId) {
  return `${extensionId} ${rendererId}`;
}

// The transport the seam calls: send get_extension_ui, resolve with the
// server's reply object forwarded as is. An extension_ui reply carries its
// entry string, which is what the seam mounts; an extension_ui_error carries
// a reason, which the seam shows beside the plain rendering. A reply that
// never arrives, because the socket closed or the clock ran out, resolves
// with a reason too, so the seam always settles.
function requestExtensionUi(extensionId, rendererId, timeoutMs = EXTENSION_UI_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const key = extensionUiKey(extensionId, rendererId);
    const waiter = { settle: null, timer: null };
    waiter.settle = (reply) => {
      clearTimeout(waiter.timer);
      const list = extensionUiWaiters.get(key);
      if (list) {
        const at = list.indexOf(waiter);
        if (at >= 0) list.splice(at, 1);
        if (list.length === 0) extensionUiWaiters.delete(key);
      }
      resolve(reply);
    };
    if (!extensionUiWaiters.has(key)) extensionUiWaiters.set(key, []);
    extensionUiWaiters.get(key).push(waiter);
    waiter.timer = setTimeout(() => {
      waiter.settle({ extensionId, rendererId, reason: `no renderer payload arrived within ${timeoutMs}ms` });
    }, timeoutMs);
    try {
      ws.send(JSON.stringify({ type: 'get_extension_ui', extensionId, rendererId }));
    } catch (e) {
      waiter.settle({ extensionId, rendererId, reason: `the renderer payload could not be requested: ${String(e && e.message || e)}` });
    }
  });
}

// An extension_ui or extension_ui_error reply: settle every fetch waiting
// under the ids it names, and only those. A reply nothing waits for (a fetch
// that already timed out) changes nothing.
function extensionUiReplyArrived(d) {
  const list = extensionUiWaiters.get(extensionUiKey(d.extensionId, d.rendererId));
  if (!list) return;
  for (const waiter of list.slice()) waiter.settle(d);
}

// The socket closed: no reply in flight is coming, so every waiting fetch is
// settled with the reason now rather than left to the clock.
function extensionFetchesConnectionLost() {
  for (const list of [...extensionUiWaiters.values()]) {
    for (const waiter of list.slice()) {
      waiter.settle({ reason: 'the connection closed before the renderer payload arrived' });
    }
  }
  extensionUiWaiters.clear();
}

window.rundockExtensionUiFetcher = requestExtensionUi;

// A package import that landed files changed what Team, Skills and Routines
// show: agents arrive under .claude/agents, skills under .claude/skills,
// and a routine rides inside its agent's frontmatter, so the schedule the
// trust card just disclosed belongs on the Routines page the moment the
// card says the install happened. The server invalidated its caches when
// the apply landed but broadcasts nothing, so the client asks again, the
// way a saved agent does in the chat path. The re-request is scoped to what
// actually landed rather than reloading everything: an agent landing
// re-requests the roster (whose reply redraws Team and Routines) and the
// skills (an arriving agent can claim skills, exactly as save_agent
// re-sends both), and forgets that skills were loaded so the Skills rail
// asks again on its next open; a skill-only landing re-requests the skills
// alone, because no agent file moved and the roster is still true. The
// second-step content result after an extension install arrives on this
// same envelope. A result that wrote nothing (every item skipped, unchanged
// or blocked), and a projection, which shares the envelope and writes
// nothing by definition, ask for nothing.
function packagesImportLanded(d) {
  if (d.type !== 'package_import_result' || d.operation !== 'apply') return;
  const writes = Array.isArray(d.writes) ? d.writes : [];
  if (writes.length === 0) return;
  if (!(ws && ws.readyState === WebSocket.OPEN)) return;
  if (writes.some((w) => w.kind === 'agent')) ws.send(JSON.stringify({ type: 'get_agents' }));
  skillsLoaded = false;
  ws.send(JSON.stringify({ type: 'get_skills' }));
}

// ===== 4. MESSAGE HANDLING =====

// Every reply that changes the installed-extensions state the Packages and
// Extensions pages share.
const EXTENSIONS_PAGE_REPLIES = new Set(['packages_page', 'packages_page_error', 'extension_state', 'package_uninstall_result',
  'extension_install_result', 'extensions', 'package_install_error', 'package_update_status', 'package_update_result']);

// Said after a failed save's own sentence when its previous content could not
// be put back either (`incomplete`).
const INCOMPLETE_SAVE_NOTE = 'Your changes are still here, but the file on disk may now be incomplete. Stay on this file and make any edit to save it again.';

function handle(d) {
  // TWO FIELDS, AND THEY ARE NOT INTERCHANGEABLE. `_conversationId` tags a
  // message emitted by a running agent process, so it is what the streaming
  // cases route by. `conversationId` is echoed back by the synchronous
  // save/delete replies, carrying the id the request was sent with. A new
  // reply type must pick the one matching how it is produced: reaching for
  // the wrong one is silent, because both are usually the conversation on
  // screen and only diverge when a second conversation is running.
  const convoId = d._conversationId;
  // The Extensions settings page draws from the manage state these replies
  // update, alongside Packages, so it is redrawn once the reply has been
  // handled rather than from inside each arm below.
  if (EXTENSIONS_PAGE_REPLIES.has(d.type) && typeof extensionsRenderIfVisible === 'function') queueMicrotask(extensionsRenderIfVisible);
  switch(d.type) {
    case 'package_import_plan': case 'package_import_result': case 'package_import_error':
    case 'extension_install_plan': case 'package_install_declined': case 'package_install_error':
    case 'package_update_status': case 'package_update_checked': case 'package_update_plan':
      packagesReplyArrived(d); packagesImportLanded(d); break;
    // A landed package update carries the roster when it moved an extension,
    // so a view of it open anywhere is swapped from this very reply; and it
    // changed agents and skills like an import does.
    case 'package_update_result': if (Array.isArray(d.extensions)) extensionRosterArrived(d.extensions); packagesReplyArrived(d); packagesImportLanded({ ...d, type: 'package_import_result', operation: 'apply' }); break;
    // Uninstalling a package: the question's answer reaches the page, and the
    // result carries the roster (its extension left) and changes the team.
    case 'package_uninstall_plan': packagesReplyArrived(d); break;
    case 'package_uninstall_result': if (Array.isArray(d.extensions)) extensionRosterArrived(d.extensions); packagesReplyArrived(d); packagesImportLanded({ type: 'package_import_result', operation: 'apply', writes: (d.removed || []).map((r) => ({ kind: r.kind })) }); break;
    // The replies that carry a fresh roster: the page read, an enablement
    // change, an uninstall, and a completed install or update. Each hydrates
    // the registry and reconciles the live mount exactly as a roster reply
    // does, then reaches the page, so a record that changed under an open
    // view is answered in the same place whichever surface changed it, and
    // an updated extension's live mount swaps from the reply that updated it.
    case 'packages_page': case 'extension_state': case 'extension_install_result':
      extensionRosterArrived(d.extensions); packagesReplyArrived(d); break;
    case 'packages_page_error': packagesReplyArrived(d); break;
    // The extension host's joins: a roster hydrates the renderer registry,
    // a payload reply settles the fetch that asked for it.
    // Also the roster every other window is sent when a record changes, so
    // the manage page follows it as well as the host.
    case 'extensions': extensionRosterArrived(d.extensions); if (typeof packagesReplyArrived === 'function') packagesReplyArrived(d); break;
    case 'extensions_error': extensionRosterFailed(d); break;
    case 'extension_ui': extensionUiReplyArrived(d); break;
    case 'extension_ui_error': extensionUiReplyArrived(d); break;
    case 'workspaces': handleWorkspaces(d); break;
    case 'workspace_set':
      // Start the clock on the renderer's share of opening a workspace. The
      // server times its own phases; without this the client is the one part
      // of a slow startup nobody can see.
      workspaceOpenStartedAt = Date.now();
      onWorkspaceReady(d.path, d.analysis, d.isEmpty, d.workspaceMode, d.scaffoldError, d.setupComplete, d.sandboxManaged);
      break;
    // WHICH WORKSPACE THE SCHEDULER IS SERVING, which is not the same question
    // as which workspace this window opened. There is one scheduler on this
    // server and several windows can be looking at it, so another window
    // switching the server leaves this one showing a workspace nothing is
    // running for. This arrives on every switch, including switches this
    // window did not ask for, and it carries the path only: the reader stays
    // where they were and the routines list stops promising runs.
    // RECORDED AND THEN DRAWN, because a value nothing redraws changes
    // nothing a reader can see. This is the ONLY message a window that did not
    // ask for the switch receives, so if it does not redraw here the routines
    // list goes on promising runs until some unrelated event happens to
    // redraw it, and the roster that eventually arrives carries the other
    // workspace's rows, so the moved state may never appear at all.
    case 'serving_workspace': setServingWorkspace(d.path); renderRoutines(); break;
    case 'folder_picked': if (d.path) selectWorkspace(d.path); break;
    case 'workspace_error': {
      // The plain sentence, and a system error's raw words behind Details.
      const errEl = document.getElementById('workspace-error');
      if (errEl) { RundockReadableError.showIn(errEl, d.message, d.detail); errEl.style.display = 'block'; }
      break;
    }
    // The name is taken, or lost characters: said on the form, nothing made.
    case 'workspace_name_taken': RundockCreateNotice.showNameTaken(document, d); break;
    case 'workspace_name_notice': RundockCreateNotice.showNameNotice(document, d); break;
    // The list the settings surface renders, and the only source of it: the
    // client never predicts the result of its own change, because the server
    // normalises what it is sent.
    case 'working_folders': workingFoldersArrived(d); break;
    // The workspace's standing "always allow" answers. Seeded on connect and
    // refreshed after every grant or revoke, so the cards and the settings list
    // are never reading two different truths.
    case 'tool_allows': toolAllowsArrived(d); break;
    // "Always allow" that the server did not save: the view drops it and says so.
    case 'tool_allow_failed': toolAllowFailed(d); break;
    // What keeps agents inside the workspace, read back from disk after every
    // change the Permissions row asks for.
    case 'sandbox_status': sandboxStatusArrived(d); break;
    case 'workspace_mode_changed':
      workspaceMode = d.mode;
      // REDRAW WHICHEVER SECTION IS OPEN, read from the sidebar rather than
      // assumed. This named 'workspace' because that is where the mode control
      // used to live, so changing mode from anywhere else threw the reader back
      // to a pane they had not asked for. The control moved to Permissions and
      // this did not follow it.
      if (currentView === 'settings') {
        const open = document.querySelector('.settings-nav-item.active')?.getAttribute('data-settings');
        if (open) renderSettingsSection(open);
      }
      break;
    // Takes the chrome down as well as showing the screen. This arrives when
    // the server has no workspace, which can happen after it had one, so the
    // rail cannot be assumed to be down already.
    case 'needs_workspace': setWorkspaceChrome(false); showView('workspace'); break;
    // THE PANEL IS REDRAWN HERE AS WELL AS THE LIST. The roster is what
    // arrives when a routine is added or deleted, so the scope rows and their
    // counts are stale from that moment until something redraws them, and the
    // scope itself may now name an agent that owns nothing.
    //
    // AND THE RAIL, for the same reason one step further out: the roster is
    // also what arrives when a run finishes, which is the only thing that
    // raises or clears the failure dot.
    //
    // THE WORKSPACE THE ROSTER WAS READ FROM ARRIVES WITH IT, on the same
    // message, so the routines list can never compare rows against a workspace
    // value that moved after they did. Assigned before anything draws, and so
    // is the zone the server reads every schedule in.
    case 'agents': agents=d.agents; rosterRoutinesHere=d.routinesHere||null; rosterFailing=d.failing||[]; serverZone=d.zone||null; setRosterWorkspace(d.workspace); renderAgentList(); renderOrgChart(); renderRoutinesPanel(); renderRoutines(); renderConvoList(); runDetailRosterUpdated(); break;
    // renderRoutines as well as renderSkills: the routines empty state asks
    // whether the workspace has a skill, so the reply that answers that
    // question is the reply that has to redraw it. Without this the list sits
    // on its waiting line until the next roster broadcast.
    case 'run': runArrived(d); break;
    case 'routine_run_stop_requested': stopRequestArrived(d); break;
    case 'skills': skills=d.skills; skillsLoaded=true; renderSkills(); renderRoutines(); routineEditorSkillsArrived(d.skills); if(palettePendingSkill){const s=palettePendingSkill;palettePendingSkill=null;selectSkill(s);} break;
    case 'conversations':
      handlePersistedConversations(d.conversations, d.lastActiveConversationId);
      // Conversations are the last of the four payloads the client requests on
      // open, so by here the workspace is on screen. Report once per open.
      if (workspaceOpenStartedAt) {
        const renderMs = Date.now() - workspaceOpenStartedAt;
        workspaceOpenStartedAt = null;
        try { ws.send(JSON.stringify({ type: 'client_render_time', ms: renderMs })); } catch (e) {}
      }
      break;
    case 'lists': {
      const prevIds = new Set(convoLists.map(l => l.id));
      convoLists = d.lists || [];
      // Create-and-add flow: a list created from a conversation's context menu
      // adds that conversation to it once the server confirms creation.
      if (pendingListAdd) {
        const created = convoLists.filter(l => !prevIds.has(l.id));
        if (created.length === 1) toggleConvoListMembership(pendingListAdd, created[0].id);
        pendingListAdd = null;
      }
      renderListPills();
      // If the active pill's list was deleted, fall back to All (via
      // setSidebarPill so the fixed pills' active classes update too).
      if (RundockConvoList.isListPill(activeSidebarPill) && !convoLists.some(l => 'list:' + l.id === activeSidebarPill)) setSidebarPill('all');
      else renderConvoList();
      break;
    }
    case 'system':
      // Decision logic for process lifecycle, session capture, cancellation
      // and delegation lives in RundockConversationState (conversation-state.js);
      // this branch builds the read-only ctx facts, applies the reduced state
      // and executes the returned effects against the DOM/WebSocket.
      //
      // THE INDEX ARRIVING IS NEWS FOR TWO SURFACES. The map and the open
      // file's connections both draw a warming state while the server's
      // index warm-up is in flight, and nothing else tells them it landed.
      // Ready redraws both; the start of a warm-up redraws nothing, because
      // there is nothing new to draw. Each surface is asked for by name and
      // only if it has loaded, so a page without one still dispatches to
      // the other.
      if(d.subtype==='search_index' && d.state==='ready') { if (typeof mapIndexReady === 'function') mapIndexReady(); if (typeof fileConnectionsIndexReady === 'function') fileConnectionsIndexReady(); }
      // Track active process per conversation to ignore stale events
      if(d.subtype==='process_started' && convoId && d._processId) {
        const state = getConvoState(convoId);
        console.log(`[Process] convo=${convoId} process_started pid=${d._processId} prev=${state.activeProcessId} agent=${d._agent||'?'}`);
        const r = RundockConversationState.reduce(state, d, {});
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      // Capture session ID from init message and persist for resume after refresh
      if(d.subtype==='init' && d._sessionId && convoId) {
        const convo = conversations.find(c => c.id === convoId);
        const r = RundockConversationState.reduce(getConvoState(convoId), d, {
          convoExists: !!convo,
          convoAgentId: convo?.agentId,
          hasPrimarySession: !!convo?.sessionId,
          knownSessionIds: (convo?.sessionIds || []).map(s => s.sessionId),
        });
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      // Neutral notice: informational pill with NO side effects. Used for
      // Codex write-request outcomes. Distinct from 'info', which forgets the
      // session it names when it names one.
      if(d.subtype==='notice' && d.content && convoId) {
        const r = RundockConversationState.reduce(getConvoState(convoId), d, {});
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      // A delegate stopped before finishing: the reducer decides whether this
      // is the server's own line (lib/delegation/stopped-line.js).
      if(d.subtype==='delegate_stopped' && convoId) {
        const r = RundockConversationState.reduce(getConvoState(convoId), d, {});
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      // A file two of a lead's helpers edited: the server's own line, the same.
      if(d.subtype==='room_overlap' && convoId) {
        const r = RundockConversationState.reduce(getConvoState(convoId), d, {});
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      // A session Claude Code no longer has: forget it, draw nothing.
      if(d.subtype==='session_expired' && convoId) {
        const r = RundockConversationState.reduce(getConvoState(convoId), d, {});
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      // An informational pill, and the session it names (if any) forgotten
      if(d.subtype==='info' && d.content && convoId) {
        const r = RundockConversationState.reduce(getConvoState(convoId), d, {});
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      // Agent was cancelled by user
      if(d.subtype==='cancelled' && convoId) {
        // The server's cancel sweep has already answered every pending
        // permission request for this conversation. Each held card ends as
        // stopped, so none renders live and a return shows it settled once,
        // whether this or the request's own end arrives first. Where only the
        // lead's reply stopped, its helpers' requests are still pending.
        for (const held of RundockPermissions.pendingPermissionsFor(pendingPermissionsByConvo, convoId)) if (!(d.replyOnly === true && held._helper)) endPermissionRequest(held.request_id, 'cancelled');
        const r = RundockConversationState.reduce(getConvoState(convoId), d, {});
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      // Only finish if this done event is from the currently active process
      if(d.subtype==='done' && convoId) {
        const state = getConvoState(convoId);
        const match = !d._processId || !state.activeProcessId || d._processId === state.activeProcessId;
        console.log(`[Done] convo=${convoId} pid=${d._processId} active=${state.activeProcessId} match=${match} isProcessing=${state.isProcessing}`);
        const r = RundockConversationState.reduce(state, d, {});
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      // Keepalive heartbeat from a quiet Claude Code or Codex turn: the reducer
      // bumps the stream-activity clock (ctx.now keeps it pure) so the 90s
      // watchdog never declares a legitimately working turn dead. No render
      // effect.
      if(d.subtype==='keepalive' && convoId) {
        const r = RundockConversationState.reduce(getConvoState(convoId), d, { now: Date.now() });
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      // The agent's message waits for its connectors, or no longer does. A list
      // of processes still to be restored is kept up to date with it.
      if (d.subtype === 'connectors_waiting' && convoId) {
        const row = (pendingActiveProcesses || []).find(p => p.processId === d._processId);
        if (row) row.gettingReady = d.waiting;
        const r = RundockConversationState.reduce(getConvoState(convoId), d, { isActive: activeConversation?.id === convoId });
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      // A turn the server had to send itself, because the branch that produced
      // it kills the process before any result could carry it.
      if (d.subtype === 'agent_turn' && convoId) {
        const convo = conversations.find(c => c.id === convoId);
        const r = RundockConversationState.reduce(getConvoState(convoId), d, {
          isActive: activeConversation?.id === convoId,
          convoAgentId: convo?.agentId,
        });
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
        break;
      }
      // Agent switch: delegation handoff or return
      if(d.subtype==='agent_switch' && convoId) {
        const toAgent = agents.find(a => a.id === d.toAgent);
        const fromAgent = agents.find(a => a.id === d.fromAgent);
        const convo = conversations.find(c => c.id === convoId);
        const r = RundockConversationState.reduce(getConvoState(convoId), d, {
          isActive: activeConversation?.id === convoId,
          convoAgentId: convo?.agentId,
          toAgentExists: !!toAgent,
          toAgentType: toAgent ? toAgent.type : null,
          fromAgentExists: !!fromAgent,
        });
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      if(d.subtype==='delegation_error' && convoId) {
        addSystemMsgToConvo(d.content || 'Delegation failed', convoId, true);
      }
      if(d.subtype==='auth_error' && convoId) {
        renderAuthErrorCard(convoId);
      }
      // A connector an agent couldn't use, as Claude Code lists it.
      if(d.subtype==='connector_issue' && convoId) {
        addConnectorCard(convoId, { connector: d.name, lapsed: d.lapsed === true, agentId: d._agent });
      }
      if(d.subtype==='codex_quota' && convoId) {
        renderCodexQuotaCard(convoId, d);
        finishProcessing(convoId);
      }
      if(d.subtype==='codex_guidance' && convoId) {
        renderCodexGuidanceCard(convoId, d);
        finishProcessing(convoId);
      }
      if(d.subtype==='codex_error' && convoId) {
        renderCodexErrorPill(convoId, d);
        finishProcessing(convoId);
      }
      // The runtime saying a summary has started, or that one stopped short.
      if(d.subtype==='status' && convoId) {
        const r = RundockConversationState.reduce(getConvoState(convoId), d, {});
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      // A summary the runtime finished: one divider where it fell, and none
      // for a summary this conversation already holds.
      if(d.subtype==='compact_boundary' && convoId) {
        const convo = conversations.find(c => c.id === convoId);
        const r = RundockConversationState.reduce(getConvoState(convoId), d, {
          knownCompactionKeys: (convo?.messages || []).filter(m => m && m.type === 'compaction').map(m => m.key),
        });
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      // A helper's end woke the lead: it is replying again.
      if(d.subtype==='helpers_wake' && convoId) {
        const r = RundockConversationState.reduce(getConvoState(convoId), d, {});
        convoState[convoId] = r.state;
        executeEffects(convoId, r.effects);
      }
      break;
    case 'stream_event':
      if(convoId && !isStaleProcess(d, convoId)) handleStreamEvent(d, convoId);
      break;
    case 'assistant':
      if(convoId && !isStaleProcess(d, convoId)) handleAssistant(d, convoId);
      break;
    case 'result':
      if(convoId && !isStaleProcess(d, convoId)) handleResult(d, convoId);
      break;
    case 'file_tree': {
      // Handed over unconditionally. The tree reconciles against what is
      // already drawn, so an unchanged push produces no operations and touches
      // no DOM. The comparison that used to guard this call was standing in
      // for that, back when rendering meant destroying the tree and rebuilding
      // it, and it only ever hid the cheap case.
      cachedFileTree = d.tree;
      renderFileTree(d.tree);
      // Which of a run's changed files open is decided against this tree.
      runDetailTreeUpdated();
      break;
    }
    case 'pins': handlePinsReply(d.pins); break;
    case 'file_content': noteExtensionRefusal(d.path, d.extensionRefusal); loadFileContent(d.path, d.content); break;
    case 'file_changed': noteExtensionRefusal(d.path, d.extensionRefusal); handleExternalFileChange(d.path, d.content); break;
    case 'sources_resolved': case 'sources_changed': sourcesReplyArrived(d); break;
    case 'view_state': case 'view_state_refused': viewStateReplyArrived(d); break;
    case 'source_saved': { const st = document.getElementById('editor-status'); if (st) { st.style.color = 'var(--success)'; st.textContent = 'Saved'; } break; }
    case 'source_save_refused': {
      sourcesReplyArrived(d);
      const status = document.getElementById('editor-status');
      if (status) {
        status.style.color = 'var(--attention)';
        if (d.detail) RundockReadableError.showIn(status, d.incomplete ? `${d.reason} ${INCOMPLETE_SAVE_NOTE}` : d.reason, d.detail);
        else status.textContent = `Not saved: ${d.reason}`;
      }
      break;
    }
    case 'file_save_failed': {
      // The system refused the write (a locked or read-only file, a full
      // drive): the sentence says so and what to try, the raw words are Details.
      fileSaveFailed(d.path, d.left);
      const status = document.getElementById('editor-status');
      if (status) { status.style.color = 'var(--attention)'; RundockReadableError.showIn(status, d.incomplete ? `${d.message} ${INCOMPLETE_SAVE_NOTE}` : d.message, d.detail); }
      break;
    }
    case 'file_save_refused': {
      // The server refused a save an extension caused: say so, with its rule.
      const status = document.getElementById('editor-status');
      if (status) { status.style.color = 'var(--attention)'; status.textContent = `Not saved: ${d.reason}`; }
      break;
    }
    case 'file_saved':
      document.getElementById('editor-status').textContent = 'Saved';
      // A write to the open file has landed: the file may no longer claim the
      // extension drawing it (a view that wrote its own marker out), and the
      // reason it stood down is said after "Saved", not under it.
      if (d.path === currentFilePath) recheckExtensionClaim();
      break;
    case 'path_created':
      // A note a link asked for opens with a short notice (settleLinkCreate).
      if (settleLinkCreate(d)) break;
      // The tree was refreshed by the preceding file_tree push; open a new
      // note/board in the editor and reveal it. A new folder just appears.
      if (d.kind !== 'folder') { ws.send(JSON.stringify({ type: 'read_file', path: d.path })); }
      setTimeout(() => highlightFileInSidebar(d.path), 0);
      break;
    case 'create_error':
      // A link's note that already exists opens instead; other refusals for
      // a link are said in its notice rather than a dialog.
      if (settleLinkCreate(d)) break;
      // A system error is its plain sentence alone (a dialog has no Details,
      // and a path never goes in the sentence); a guard's refusal keeps its
      // own short words with the name the person typed.
      alert(d.system ? d.reason : 'Could not create "' + d.path + '": ' + d.reason);
      break;
    case 'agent_saved':
      if (!d.updated) setupComplete = true;
      // Non-default runtimes are worth calling out on the confirmation pill.
      addSystemMsgToConvo('Agent "' + (d.agentId || '') + '" ' + (d.updated ? 'updated' : 'created') + (d.runtime === 'codex' ? ' · runs on Codex' : ''), d.conversationId, false, true);
      break;
    case 'runtime_status':
      runtimeStatus = d;
      renderRuntimesCard();
      break;
    case 'agent_error':
      addSystemMsgToConvo(d.message || 'Agent operation failed', d.conversationId, false, true);
      break;
    case 'agent_deleted':
      addSystemMsgToConvo('Agent "' + (d.agentId || '') + '" removed', d.conversationId, false, true);
      break;
    case 'skill_saved':
      addSystemMsgToConvo('Skill "' + (d.skillId || '') + '" ' + (d.updated ? 'updated' : 'created'), d.conversationId, false, true);
      break;
    case 'skill_error':
      addSystemMsgToConvo(d.message || 'Skill operation failed', d.conversationId, false, true);
      break;
    // A connector change an agent asked for: the window sent it with this
    // conversation's id, and the server answers with that id when it is well
    // formed, so each outcome is drawn where it was asked.
    case 'connector_saved':
      addSystemMsgToConvo(connectorSavedLine(d), d.conversationId, false, true);
      break;
    case 'connector_error':
      addSystemMsgToConvo(d.message || 'Connector change failed', d.conversationId, false, true);
      break;
    // A routine write is the one save in this client the user waits on: the
    // editor stays on screen until the server answers, so a refusal has
    // somewhere to land. Both replies go to the editor AND to the message
    // area, the way agent and skill replies do, because the editor may already
    // have been left by hand.
    case 'routine_saved':
      addSystemMsg('Routine "' + (d.name || '') + '" added to ' + (d.agentId || '') );
      routineEditorSaved();
      break;
    case 'routine_error':
      addSystemMsg(d.message || 'Routine could not be saved');
      routineEditorFailed(d.message);
      break;
    // A schedule change lands on the same road a save does, because the reader
    // is in the same place: the editor, with a save in flight, waiting to be
    // told. A refusal arrives as routine_error above, which is why that case
    // needs nothing added for this one.
    case 'routine_rescheduled':
      routinesActionCleared();
      addSystemMsg('Routine "' + (d.name || '') + '" now runs ' + (d.schedule || ''));
      routineEditorSaved();
      break;
    case 'routines_here_failed':
      // The switch that turns routines off on this computer could not be
      // saved. Said under the switch, which stays as the record has it.
      routinesHereFailed(d);
      break;
    case 'routine_action_error':
      // The routines list asked, so the routines list is told. Deliberately
      // NOT routine_error: that one belongs to the save flow, and sending a
      // refused delete down it would call the editor's save-failure callback
      // outside any save and put the only reply in the conversation view.
      routinesActionFailed(d);
      break;
    case 'routine_deleted':
      routinesActionCleared();
      addSystemMsg('Routine "' + (d.name || '') + '" deleted');
      break;
    case 'routine_enabled':
      routinesActionCleared();
      // No message of its own, for the same reason routine_paused has none:
      // the roster broadcast that follows redraws the row, which stops
      // offering to turn the routine on and names its next run instead, and
      // that is the change the reader asked for.
      break;
    case 'routine_paused':
      routinesActionCleared();
      // No message of its own. The roster broadcast that follows redraws the
      // row, which says Paused or names the next run, and that is the change
      // the reader asked for. A line in the conversation as well would be a
      // second answer to a question the list already answers.
      break;
    case 'skill_deleted':
      addSystemMsgToConvo('Skill "' + (d.skillId || '') + '" removed', d.conversationId, false, true);
      break;
    case 'active_processes':
      // Defer until workspace is ready and conversations are loaded
      pendingActiveProcesses = d.processes || [];
      break;
    case 'server_info':
      if (d.version) window._rundockVersion = d.version;
      if (d.platform) serverPlatform = d.platform;
      break;
    case 'held_routines':
      renderHeldStrip(d.routines);
      break;
    case 'control_request':
      // NEVER THE CONVERSATION ON SCREEN. A request with no conversation of
      // its own (a routine's, or one nothing could be matched to) used to fall
      // back to whichever conversation was open, which put a routine's request
      // to change email inside an unrelated chat, one click from approval.
      // The server stopped guessing; this is the other end of the same wire.
      if (convoId) handlePermissionRequest(d, convoId);
      else handleOwnerlessPermissionRequest(d);
      break;
    // A request ended: the server's timeout, an answer (from any window), a
    // stopped conversation, or the asker going away. Expired copies queued for
    // a background conversation must never be answered after this.
    case 'permission_timeout': endPermissionRequest(d.requestId, 'timeout'); break;
    case 'permission_ended': endPermissionRequest(d.requestId, d.reason, d.allow); break;
    case 'pending_permissions': reconcilePendingPermissions(d.requestIds || []); break;
    case 'session_history':
      renderSessionHistory(d);
      break;
    case 'search_universal_results':
      handlePaletteResults(d);
      break;
    case 'error': if(!d.content?.includes('no stdin')) addSystemMsgToConvo(d.content, convoId); break;
    // A deleted conversation whose attached files couldn't be removed: said
    // above the view, where it stays until closed.
    case 'conversation_files_kept': showFilesKeptNotice(d.text); break;
    // The answer to a message sent with files, for the composer that waits.
    case 'chat_stored': case 'chat_refused': fileSendAnswered(d); break;
    // A lead's teammates and helpers changed: their panels and the composer's note.
    case 'helpers_changed': if (convoId && typeof RundockRoomPanel !== 'undefined') RundockRoomPanel.changed(convoId, d); break;
  }
}
function getConvoState(convoId) {
  // Reducer-owned fields come from createState(); currentStreamingMsg is the
  // one DOM field that lives alongside them (the reducer tracks it only as
  // the boolean hasStreamingBubble and carries it through untouched).
  if(!convoState[convoId]) convoState[convoId] = Object.assign(RundockConversationState.createState(), { currentStreamingMsg: null });
  return convoState[convoId];
}

// Execute the declarative effects returned by RundockConversationState.reduce.
// Each executor is the thin DOM/WebSocket glue for one decision the reducer
// made; no decision logic lives here beyond guards on live DOM state that the
// reducer cannot see (e.g. cross-conversation working indicators).
const EFFECT_EXECUTORS = {
  'drop-stale': (convoId, ef) => {
    if (ef.reason === 'stale-done') {
      console.log(`[Done] SKIPPED finishProcessing: process ID mismatch`);
    } else {
      console.warn(`[Stale] convo=${convoId} dropped ${ef.messageType} from pid=${ef.processId} (active=${ef.activeProcessId})`);
    }
  },
  'remove-permission-cards': (convoId, ef) => {
    // Remove stale permission cards from the previous process
    document.querySelectorAll(ef.keepHelpers ? '.msg-permission:not([data-helper])' : '.msg-permission').forEach(el => el.remove());
  },
  'start-processing': (convoId) => startProcessing(convoId),
  'finish-processing': (convoId) => finishProcessing(convoId),
  'set-session': (convoId, ef) => {
    const convo = conversations.find(c => c.id === convoId);
    if (!convo) return;
    if (ef.setPrimary) convo.sessionId = ef.sessionId;
    if (!convo.sessionIds) convo.sessionIds = [];
    if (ef.addToChain) convo.sessionIds.push({ sessionId: ef.sessionId, agentId: ef.agentId });
    persistConversation(convo);
  },
  // A session Claude Code no longer has, dropped from what this window holds
  // and saves back, so the next message never resumes it again.
  'forget-session': (convoId, ef) => {
    const convo = conversations.find(c => c.id === convoId);
    if (convo && RundockConversationState.forgetSession(convo, ef.sessionId)) persistConversation(convo);
  },
  'notice': (convoId, ef) => addSystemMsgToConvo(ef.content, convoId, false),
  'show-delegate-stopped': (convoId, ef) => addDelegateStoppedToConvo(ef.content, convoId),
  'show-overlap': (convoId, ef) => addOverlapToConvo(ef.content, convoId),
  'add-cancelled-badge': (convoId, ef) => {
    // Add a cancelled badge to the current streaming message if there is one
    const streamEl = getConvoState(convoId).currentStreamingMsg;
    if (!streamEl) return;
    const badge = document.createElement('span');
    badge.className = 'cancelled-badge';
    badge.textContent = 'Cancelled';
    const bubble = streamEl.querySelector('.msg-bubble');
    if (bubble) bubble.appendChild(badge);
    const actSummary = buildActivitySummary(ef.toolCalls, ef.turnStartTime, ef.durationMs);
    if (actSummary) streamEl.appendChild(actSummary);
  },
  'clear-outgoing-working': (convoId, ef) => {
    // Clear the outgoing agent's working indicator, but only if it isn't
    // still legitimately working on another conversation. Also stamp
    // last-activity so the sidebar row shows a timestamp instead of blank.
    const outgoingAgentId = ef.outgoingAgentId;
    if (getWorkingAgentIds().has(outgoingAgentId)) return;
    const convo = conversations.find(c => c.id === convoId);
    agentLastActivity[outgoingAgentId] = { time: new Date(), label: convo?.title || '' };
    const outRow = document.querySelector(`[data-status="${outgoingAgentId}"]`);
    if (outRow) { outRow.textContent = formatTimeAgo(new Date()); outRow.classList.remove('working'); }
    const outDot = document.querySelector(`[data-org-status="${outgoingAgentId}"]`);
    if (outDot) outDot.classList.remove('working');
  },
  'promote-handoff-message': (convoId, ef) => {
    // Persist the orchestrator's handoff text and, if the streaming bubble
    // exists in the DOM, promote it to a permanent node by clearing the
    // streaming-text class and re-rendering with final content.
    const convo = conversations.find(c => c.id === convoId);
    const agentId = ef.agentId || convo?.agentId;
    if (convo) {
      convo.messages.push({ role: 'agent', content: ef.text, agentId, timestamp: new Date().toISOString() });
      if (typeof RundockRoomPanel !== 'undefined') RundockRoomPanel.keepFinished(convoId);
    }
    const state = getConvoState(convoId);
    if (activeConversation?.id !== convoId) return;
    const streamEl = state.currentStreamingMsg && state.currentStreamingMsg.querySelector('.streaming-text');
    if (streamEl) {
      streamEl.classList.remove('streaming-text');
      streamEl.innerHTML = formatMd(ef.text);
      return;
    }
    // NO BUBBLE TO PROMOTE, SO ONE IS MADE.
    //
    // This executor's job is that the outgoing agent's words appear as its
    // turn. It only ever did half of that: promoting a bubble that already
    // existed, and silently doing nothing to the screen when there was none.
    // That is the case for an agent that delegates without speaking, and it is
    // why such a handoff was recorded to the transcript, shown correctly on
    // reload, and invisible at the moment it happened.
    addAgentMsg(ef.text, agentId);
  },
  'clear-streaming-bubble': (convoId) => {
    getConvoState(convoId).currentStreamingMsg = null;
  },
  'render-convo-list': () => renderConvoList(),
  'show-delegation-divider': (convoId, ef) => {
    // DRAWN, AND NOT KEPT. A handover is a notification: it tells the person,
    // at the moment it happens, who handed the conversation to whom. It used
    // to be recorded into the conversation so it survived navigating away and
    // back, which made re-reading a conversation behave one way after a
    // navigation and another after a reload, for no reason a person could
    // predict. Both are the same intent, re-reading, and neither is the moment
    // the handover happened. What carries it afterwards is the avatar and name
    // on every bubble, and the departing agent's own sentence saying where the
    // work went.
    const fromAgent = agents.find(a => a.id === ef.fromAgentId);
    const toAgent = agents.find(a => a.id === ef.toAgentId);
    const m = document.getElementById('messages');
    m.appendChild(buildDelegationDivider(fromAgent, toAgent, { isReturn: ef.isReturn === true }));
    scrollBottom();
  },
  'update-chat-header': (convoId, ef) => {
    const toAgent = agents.find(a => a.id === ef.toAgentId);
    if (!toAgent) return;
    const headerLabel = document.getElementById('chat-agent-label');
    const headerAvatar = document.getElementById('chat-agent-avatar');
    if (headerLabel) headerLabel.textContent = toAgent.displayName;
    if (headerAvatar) { headerAvatar.style.background = toAgent.colour; headerAvatar.textContent = toAgent.icon; }
    document.getElementById('msg-input').placeholder = 'Message ' + toAgent.displayName + '...';
    refreshAttachButton(activeConversation);
  },
  'start-streaming-bubble': (convoId, ef) => {
    const state = getConvoState(convoId);
    if (state.currentStreamingMsg) return;
    // Remove thinking indicator, replace with streaming bubble
    const t = document.getElementById('thinking-indicator'); if (t) t.remove();
    const a = agents.find(x => x.id === ef.agentId) || activeConversation?.agent || agents[0];
    const m = document.getElementById('messages'), el = document.createElement('div');
    el.className = 'msg msg-agent';
    el.innerHTML = RundockChatMarkup.agentStreamingMessageHtml(a, '', RundockChatMarkup.msgTimeHtml(new Date()));
    m.appendChild(el);
    state.currentStreamingMsg = el;
    state.streamPrefix = '';
    state.streamedText = '';
  },
  'render-stream-text': (convoId, ef) => {
    const state = getConvoState(convoId);
    const streamEl = state.currentStreamingMsg ? state.currentStreamingMsg.querySelector('.streaming-text') : null;
    // A put-back card may have cut the reply; this bubble shows what follows it.
    state.streamedText = ef.text;
    if (streamEl) streamEl.innerHTML = formatMd(streamTextAfterCut(state, ef.text));
    scrollBottom();
  },
  'ensure-tool-status': (convoId, ef) => {
    let status = document.getElementById('thinking-status');
    if (!status) {
      // Thinking indicator was removed when streaming started; re-add it below the streaming message
      const a = agents.find(x => x.id === ef.agentId) || activeConversation?.agent || agents[0];
      // Same rule as the other creation site: never leave two elements holding
      // this id, or the older one silently receives the newer agent's activity.
      const stale = document.getElementById('thinking-indicator'); if (stale) stale.remove();
      const m = document.getElementById('messages'), el = document.createElement('div');
      el.className = 'msg msg-agent'; el.id = 'thinking-indicator';
      el.innerHTML = RundockChatMarkup.thinkingIndicatorHtml(a);
      m.appendChild(el);
      scrollBottom();
      status = el.querySelector('#thinking-status');
    }
    if (status) status.textContent = formatToolName(ef.toolName);
  },
  'show-getting-ready': (convoId, ef) => {
    const shown = document.getElementById('thinking-indicator');
    if (!shown) return;
    const words = RundockChatMarkup.thinkingWords(ef.gettingReady);
    shown.querySelector('.thinking-label').textContent = words.label;
    shown.querySelector('.thinking-status').textContent = words.status;
  },
  'update-tool-status': (convoId, ef) => {
    const status = document.getElementById('thinking-status');
    if (status) status.textContent = formatToolName(ef.toolName);
    scrollBottom();
  },
  'schedule-file-refresh': () => {
    // Refresh file tree when file-writing tools are used (with delay for disk flush)
    setTimeout(() => {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'get_files' }));
    }, 1000);
  },
  'suppress-silent-park': (convoId) => {
    // Silent-park turn: remove any streaming bubble from the DOM, skip render
    const state = getConvoState(convoId);
    if (state.currentStreamingMsg) state.currentStreamingMsg.remove();
    state.currentStreamingMsg = null;
  },
  'finalize-agent-message': (convoId, ef) => {
    const convo = conversations.find(c => c.id === convoId);
    if (!convo) return;
    convo.messages.push({ role: 'agent', content: ef.text, agentId: ef.agentId, timestamp: new Date().toISOString() });
    if (typeof RundockRoomPanel !== 'undefined') RundockRoomPanel.keepFinished(convoId);
    convo.lastAgentId = ef.agentId;
    // Markers stripped first or a Doc turn's preview reads "<!-- RUNDOCK:SA...".
    convo.lastMessagePreview = stripMd(stripRundockMarkers(ef.text || '')).trim().substring(0, 80);
  },
  'mark-unread': (convoId) => {
    unread.markMessage(convoId);
    updateUnreadBadge();
  },
  'remove-thinking-indicator': () => {
    const t = document.getElementById('thinking-indicator'); if (t) t.remove();
  },
  'finalize-stream-bubble': (convoId, ef) => {
    // Text was already streamed in real-time. Do a final re-render with complete markdown.
    const state = getConvoState(convoId);
    if (!state.currentStreamingMsg) return;
    const streamEl = state.currentStreamingMsg.querySelector('.streaming-text');
    if (streamEl && ef.text) streamEl.innerHTML = formatMd(streamTextAfterCut(state, ef.text));
    const actSummary = buildActivitySummary(ef.toolCalls, ef.turnStartTime, ef.durationMs, ef.usage, ef.runtime);
    if (actSummary) state.currentStreamingMsg.appendChild(actSummary);
  },
  'append-final-message': (convoId, ef) => {
    // No streaming happened (e.g. very short response). Render now.
    const msgEl = addAgentMsg(ef.text, ef.agentId);
    const actSummary = buildActivitySummary(ef.toolCalls, ef.turnStartTime, ef.durationMs, ef.usage, ef.runtime);
    if (actSummary && msgEl) msgEl.appendChild(actSummary);
  },
  // Kept where it fell, as the server keeps it: in a conversation whose
  // messages are loaded, so coming back draws it again (a conversation not
  // loaded yet brings it with its history), and drawn only when on screen.
  'insert-compaction-divider': (convoId, ef) => {
    const convo = conversations.find(c => c.id === convoId);
    if (convo && convo.messages.length) {
      convo.messages.push({ role: 'system', type: 'compaction', key: ef.key, content: '', agentId: null, timestamp: new Date().toISOString() });
    }
    drawCompactionDivider(convoId, ef.key);
  },
  'show-summarising': (convoId) => { showSummarising(convoId); },
  'clear-summarising': (convoId) => clearSummarising(convoId),
};

function executeEffects(convoId, effects) {
  for (const ef of effects) {
    const run = EFFECT_EXECUTORS[ef.type];
    if (run) run(convoId, ef);
    else console.warn('[Effects] Unknown effect type:', ef.type);
  }
}

function isStaleProcess(d, convoId) {
  // The activeProcessId acceptance rule lives in the reducer module; this
  // wrapper adds the diagnostic log and keeps the pre-handler gate in place
  // so stale messages are dropped BEFORE any glue side effects run.
  const state = getConvoState(convoId);
  const stale = RundockConversationState.isStale(state, d);
  if(stale) console.warn(`[Stale] convo=${convoId} dropped ${d.type} from pid=${d._processId} (active=${state.activeProcessId})`);
  return stale;
}

function handleStreamEvent(d, convoId) {
  if(!d.event) return;
  const state = getConvoState(convoId);
  state.lastStreamActivity = Date.now(); // wall clock stays in glue; the reducer is pure
  const r = RundockConversationState.reduce(state, d, { isActive: activeConversation?.id === convoId });
  convoState[convoId] = r.state;
  executeEffects(convoId, r.effects);
}

function handleAssistant(d, convoId) {
  if(!d.message?.content) return;
  const state = getConvoState(convoId);
  state.lastStreamActivity = Date.now();
  const r = RundockConversationState.reduce(state, d, { isActive: activeConversation?.id === convoId });
  convoState[convoId] = r.state;
  executeEffects(convoId, r.effects);
}

function handleResult(d, convoId) {
  const state = getConvoState(convoId);
  const isActive = activeConversation?.id === convoId;
  const convo = conversations.find(c => c.id === convoId);
  let delegationTriggered = false;
  let reduced = null;

  try {
  // Route the reply's connector, delegation and return markers to the server.
  // Prefer streamingRawText: it contains the raw text with HTML comment markers intact.
  // d.result from stream-json is often empty or may strip HTML comments.
  //
  // AGENT AND SKILL MARKERS ARE NOT SENT FROM HERE. The server acts on them at
  // the end of the turn, from the text it collected from the agent's own
  // process, and only when that agent is Doc; every window open on the
  // conversation receives the confirmation or the refusal. A window cannot
  // say who wrote a reply, and every open window used to act on the same one.
  const textToScan = state.streamingRawText || d.result || state.latestText || '';
  if(textToScan && ws) {
    // Marker scanning is pure logic in markers.js (unit-tested); this block
    // owns the WebSocket sends.
    const scan = RundockMarkers.scanMarkers(textToScan);
    const MARKER_SENDS = {
      save_connector:   a => ({ type: 'save_connector', name: a.name, content: a.content }),
      delete_connector: a => ({ type: 'delete_connector', name: a.name }),
    };
    for (const action of scan.actions) {
      if (!MARKER_SENDS[action.kind]) continue;
      // THE CONVERSATION THAT PRODUCED THE MARKER, SENT WITH IT. Without this
      // the reply has nothing to route by, and its confirmation pill lands in
      // whichever conversation happens to be on screen.
      ws.send(JSON.stringify({ ...MARKER_SENDS[action.kind](action), conversationId: convoId }));
      console.log('[Marker]', action.kind + ':', action.name);
    }

    // DELEGATE marker: orchestrator hands off to another agent
    if (scan.delegation) {
      const { targetAgent, context } = scan.delegation;
      console.log('[Delegate] Detected:', targetAgent, 'context:', context.substring(0, 100));
      ws.send(JSON.stringify({ type: 'delegate', conversationId: convoId, targetAgent, context }));
      delegationTriggered = true;
    }

    // RETURN marker: delegate signals task complete, return to orchestrator
    if (scan.hasReturn) {
      console.log('[Delegate] Return detected');
      ws.send(JSON.stringify({ type: 'end_delegation', conversationId: convoId }));
    }

    // Nothing else here asks for a file write: an agent file shown without a
    // marker is a preview, and saving it would write it before the yes. The
    // roster and skills arrive from the server after any change it makes.
  }

  // Everything from here (silent-park heuristic, message finalisation,
  // render decisions, processing finish) is decided by the reducer; the
  // effects are executed against the DOM below. The marker scan above stays
  // in the glue because it owns the WebSocket sends.
  reduced = RundockConversationState.reduce(state, d, {
    isActive,
    viewingChat: isActive && currentView === 'chat',
    convoExists: !!convo,
    convoInWorkspace: conversations.some(c => c.id === convoId),
    delegationTriggered,
  });
  convoState[convoId] = reduced.state;
  executeEffects(convoId, reduced.effects.filter(ef => ef.type !== 'finish-processing' && ef.type !== 'render-convo-list'));

  } catch(err) {
    console.error('[handleResult] Error:', err);
  }
  // The tail runs even when the render half threw, matching the old
  // handler's post-catch lines: reset the streaming bubble, finish
  // processing (unless a delegation is starting) and re-render the list.
  getConvoState(convoId).currentStreamingMsg = null;
  if (reduced) {
    executeEffects(convoId, reduced.effects.filter(ef => ef.type === 'finish-processing' || ef.type === 'render-convo-list'));
  } else {
    // reduce itself failed: fall back to the old unconditional reset
    const st = getConvoState(convoId);
    st.streamingRawText=''; st.latestText=''; st.latestAgentId=null; st.silentTurn=false; st.hasStreamingBubble=false;
    if (!delegationTriggered) finishProcessing(convoId);
    renderConvoList();
  }
}

// `keep`: a line about an agent, skill or connector change, which the server
// also stores in the conversation's history (lib/agents/team-notes.js). It is
// kept with its own conversation when that one's messages are loaded, so coming
// back to it draws it again; one not loaded yet brings it with its history.
function addSystemMsgToConvo(text, convoId, isError = true, keep = false) {
  const c = keep && convoId ? conversations.find(x => x.id === convoId) : null;
  if (c && c.messages.length) c.messages.push({ role: 'system', content: text });
  if(!convoId || activeConversation?.id === convoId) addSystemMsg((isError ? 'Error: ' : '') + text);
}

// A connector change made: the words the server stores for it in the
// conversation's history too (lib/agents/team-notes.js).
function connectorSavedLine(d) {
  const named = 'Connector "' + (d.name || '') + '" ';
  if (d.change === 'remove') return named + 'removed. Agents stop using it the next time they start.';
  return named + (d.change === 'replace' ? 'replaced' : 'added') + '. It starts the next time an agent starts.';
}

// The line saying a delegate stopped, which the server also stores. Kept with
// its own conversation when that one's messages are loaded, so coming back
// draws it again; one not loaded yet brings it with its history.
function addDelegateStoppedToConvo(content, convoId) {
  const c = conversations.find(x => x.id === convoId);
  if (c && c.messages.length) c.messages.push({ role: 'system', type: 'delegation', content });
  if (activeConversation?.id === convoId) addDelegateStoppedMsg(content);
}

// The line naming a file two helpers edited, kept and drawn the same way.
function addOverlapToConvo(content, convoId) {
  const c = conversations.find(x => x.id === convoId);
  if (c && c.messages.length) c.messages.push({ role: 'system', type: 'overlap', content });
  if (activeConversation?.id === convoId) addOverlapMsg(content);
}

// ===== 5. AGENT LIST & SIDEBAR =====
// Moved to public/views/team.js (Foundations view module):
// getWorkingAgentIds, renderAgentList, renderConvoEmptyAgents,
// addToTeam. All resolve via the module's window
// republication.

// ===== 6. ORG CHART =====
// Moved to public/views/team.js alongside the agent list: ORG_PRESETS,
// orgCardHtml, renderOrgChart, orgZoom, orgToggleOrientation. The debounced
// resize listener below stays here: it is top-level window wiring (the same
// call the workspace picker's delegated listeners made), and orgZoomOffset
// and orgOrientation stay in section 1 because this listener and the
// persisted preference need them before the view module runs.

// Debounced resize: reset zoom and re-render
let _orgResizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(_orgResizeTimer);
  _orgResizeTimer = setTimeout(() => { orgZoomOffset = 0; renderOrgChart(); }, 150);
});

// ===== 7. AGENT PROFILE =====
// Moved to public/views/profile.js (Foundations view module). showProfile
// resolves via the module's window republication.

// ===== 8. CONVERSATIONS =====
// View functions live in views/conversations.js (RundockConversationsView,
// republished on window for the inline handlers, the generated row handlers,
// the WS dispatch, routing, and the search palette). No conversation state
// moved: conversations, activeConversation, convoState, the unread and
// working sets, and the list caches all live in section 1 and are written by
// the WS dispatch and the workspace lifecycle. pendingListAdd stays here for
// the same reason: the moved menu writes it, but the WS lists handler reads
// and clears it.

// When a list is created from a conversation's menu, add that conversation to
// it as soon as the server confirms the list exists.
let pendingListAdd = null;

// ===== 9. CHAT & MESSAGING =====
// View functions live in views/chat.js (RundockChatView, republished on window
// for the inline handlers, the WS dispatch and its effect executors, the
// conversations view, and the composer listener). The session-history and
// permission-card subsections moved with it: they are the same surface. What
// stays below is top-level wiring and the state the dispatch owns.

// Tick agent timestamps every 60 seconds without re-rendering
setInterval(() => {
  for (const [agentId, activity] of Object.entries(agentLastActivity)) {
    const el = document.querySelector(`[data-status="${agentId}"]`);
    if (el && !el.classList.contains('working')) {
      el.textContent = formatTimeAgo(activity.time);
    }
  }
}, 60000);

// ===== PERMISSION UI =====
// The cards, the risk aliases, and the respond path live in views/chat.js.
// These two stores stay: the WS dispatch deletes from pendingPermissions when
// a request times out, and reads pendingPermissionsByConvo for the timeout and
// cancel sweeps, so both have retained readers outside the view.

// Pending permission callbacks (avoids inline onclick injection)
const pendingPermissions = new Map();
// Every open permission request a conversation holds, whether it arrived in
// the background or was drawn on screen, drawn again when the conversation
// opens: convoId -> Map(requestId -> the raw control_request payload).
// Entries leave on answer (respondPermission),
// server timeout (permission_timeout), or cancel (the server's cancel sweep
// already answered them). The store's decisions are pure functions in
// permissions.js (unit-tested); this map is the app's single instance.
const pendingPermissionsByConvo = new Map();

// Scroll follow state. scrollBottom lives in views/chat.js; the flag stays
// here because the DOMContentLoaded listener below is its other writer.
let userScrolledUp = false;

// Detect when user scrolls away from the bottom during streaming
document.addEventListener('DOMContentLoaded', () => {
  const m = document.getElementById('messages');
  if (m) m.addEventListener('scroll', () => {
    const atBottom = m.scrollHeight - m.scrollTop - m.clientHeight < 80;
    userScrolledUp = !atBottom;
  });
  initSidebarResize();
});

// Sidebar width: drag-adjustable via a handle on the inner edge, clamped,
// persisted locally as a UI preference. One width shared by every sidebar
// view (team, conversations, skills, files). Same interaction grammar as
// the file editor's review panel resize.
const SIDEBAR_WIDTH_KEY = 'rundock.sidebarWidth';
const SIDEBAR_MIN_W = 200;
const SIDEBAR_MAX_W = 480;
function initSidebarResize() {
  const sidebar = document.querySelector('.sidebar');
  if (!sidebar) return;
  const applySidebarWidth = (w) => {
    const clamped = Math.max(SIDEBAR_MIN_W, Math.min(SIDEBAR_MAX_W, w || 280));
    document.documentElement.style.setProperty('--sidebar-width', `${clamped}px`);
    return clamped;
  };
  let width = applySidebarWidth(Number(persist.get(SIDEBAR_WIDTH_KEY)) || 280);
  const handle = document.createElement('div');
  handle.className = 'sidebar-resize-handle';
  handle.title = 'Drag to resize';
  // Hover intent: the affordance line appears only after 300ms of genuine
  // hover, so cursor transits between sidebar and content never flash it.
  let hoverTimer = null;
  handle.addEventListener('mouseenter', () => {
    hoverTimer = setTimeout(() => handle.classList.add('edge-hover'), 300);
  });
  handle.addEventListener('mouseleave', () => {
    clearTimeout(hoverTimer);
    handle.classList.remove('edge-hover');
  });
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    handle.classList.add('dragging');
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev) => { width = applySidebarWidth(startW + (ev.clientX - startX)); };
    const onUp = () => {
      handle.classList.remove('dragging');
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      persist.set(SIDEBAR_WIDTH_KEY, String(width));
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
  sidebar.appendChild(handle);
}

// ===== 10. VIEWS & NAVIGATION =====

// ===== THE RULE, FOR WHOEVER ADDS THE NEXT DESTINATION =====
//
// Show a view. Do not touch the rail.
//
// The rail is the only thing telling a reader which of the top-level surfaces
// they are on, and keeping it true used to be a second thing every destination
// had to remember: showView revealed a pane and setNavState lit an icon.
// Several destinations forgot the second, and forgetting it was invisible to
// every test, so opening the routine editor lit Team, selecting a skill lit
// nothing, and opening a skill's own file left Skills lit over the editor. The
// comment that used to sit here recorded that callers forgot before setNavState
// existed. They kept forgetting after it existed, because a rule you have to
// remember is not a rule.
//
// So the section is a property of the VIEW rather than of the caller. showView
// resolves it from the table below and sets it, and a new destination cannot
// get this wrong because it no longer does it at all. setNavState has two
// callers and only two: showView, and the workspace switch, which is the one
// moment the chrome is decided before the view is.
//
// ADDING A VIEW: give it a row here. `null` means the view is shown with no
// rail state, which is a decision rather than an omission: the workspace picker
// hides the rail and the sidebar outright, so there is no section to be on.
// Every other view names the section its pane belongs to.
// test/unit/navigation-doors.test.js enumerates every call site of showView in
// the client against this table, and fails if a view is added to one and not
// the other.
//
// WHICH section is the right one is the single judgement no check can make. The
// locked mock's chrome-parity rule decides it: a surface's entry stays active
// across that surface's own screens, which is why the routine editor lights
// Routines and an agent's page lights Team.
const NAV_FOR_VIEW = {
  workspace: null,
  home: 'team',
  profile: 'team',
  chat: 'conversations',
  'convo-empty': 'conversations',
  // THE ONE ROW WITH A SECOND ANSWER. The editor pane serves two lists: the
  // file tree, and the Pins list, which is the Files view with the tree
  // swapped for a short list the reader chose. A file opened from the Pins
  // list keeps Pins lit and the Pins panel up; the same file opened from the
  // tree lights Files. The cell below is the default, and showView reads it
  // beside editorEntry, which every opener sets to say where the reader came
  // in from: 'pins' resolves this row to Pins, anything else to the cell. The
  // table stays the mechanism: nothing sets a section for itself, and the
  // doors test resolves this row under both entries. The read is guarded by
  // typeof so a shell that runs showView without app.js's state resolves to
  // the cell, as skills.js guards skillsLoaded for the same reason.
  editor: 'files',
  pins: 'pins',
  skills: 'skills',
  settings: 'settings',
  'routine-editor': 'routines',
  routines: 'routines',
  'run-detail': 'routines',
  map: 'map',
};

// Sections whose sidebar belongs to another one. Routines sits beside the
// team and the locked mock draws it with the team panel for a reason worth
// keeping: a routine belongs to an agent, and the panel that lists your agents
// is the one that answers "whose?". Its own Routines section already lives
// inside that panel.
// A section reveals the panel of its own name, and there is no map that says
// otherwise. There used to be one, holding a single entry that pointed the
// routines section at the team panel, which is how the two sidebars came to be
// one element. An alias map with nothing in it is a redirection waiting to be
// reintroduced without anybody noticing, so it is gone rather than emptied.
//
// CALLED BY showView, and that is the whole mechanism: a destination shows a
// view and the section comes with it. Called from a destination directly, this
// is half a navigation, and the halves are what came apart. The one other
// caller is the workspace reset, which settles the chrome before it knows which
// view comes next, and says so where it does it.
//
// The panel list below is the only list of sidebar panels in the client. There
// were two: the workspace reset carried a hand-written copy of this function,
// and when a panel was added to one and not the other, switching workspace left
// two panels stacked in the same column. A copy also drops whatever the
// original grows later, which is how that one lost the footer line below and
// left a reader on Conversations with no way to start one.
function setNavState(nav) {
  document.querySelectorAll('.nav-item[data-nav]').forEach(n=>n.classList.remove('active'));
  document.querySelector(`[data-nav="${nav}"]`)?.classList.add('active');
  ['team','conversations','skills','files','settings','routines','pins','map'].forEach(s=>document.getElementById(`sidebar-${s}`).classList.add('hidden'));
  document.getElementById(`sidebar-${nav}`).classList.remove('hidden');
  // The New conversation footer lives at sidebar level (so the update strip
  // can sit above it without ever moving it), which makes its visibility
  // this function's job rather than the panel's.
  document.getElementById('convo-footer')?.classList.toggle('hidden', nav !== 'conversations');
}

function switchNav(nav) {
  // Find bar is a per-view affordance: close on any nav change so highlights
  // and search state don't survive into a context where they no longer make
  // sense or reference DOM that's about to be replaced.
  closeFindBar();
  // No setNavState here. Every arm below shows a view, and the view is what
  // carries the section now, so setting it here as well would be a second
  // opinion able to disagree with the first.
  if(nav==='settings') { showView('settings'); showSettingsSection('workspace'); }
  else if(nav==='files') {
    editorReturnView = 'editor';
    editorEntry = 'files';
    if (currentFilePath) {
      // A file is open: keep it open across the view switch (its editor/viewer
      // is still mounted, just hidden) and re-reveal it in the tree.
      showView('editor');
      highlightFileInSidebar(currentFilePath);
      updateEditorBackButton();
    } else {
      // Nothing open: show the empty state.
      destroyTiptapEditorIfActive();
      document.getElementById('editor-header').classList.add('hidden');
      document.getElementById('editor-content').classList.add('hidden');
      document.getElementById('editor-textarea').classList.add('hidden');
      document.getElementById('tiptap-editor-pane').classList.add('hidden');
      document.getElementById('editor-empty').classList.remove('hidden');
      showView('editor');
    }
  }
  // THE OPENER DRAWS WHEN NOTHING IS DRAWN, and not otherwise. Arriving here
  // used to draw nothing at all when the list had arrived and was empty, which
  // was invisible only because the Skills entry was withdrawn on exactly that
  // workspace: a permanent entry opens onto whatever is here, so what is here
  // cannot depend on how you arrived. Drawing unconditionally fixes that and
  // costs the reader a pane they had scrolled or opened a card on, so the
  // decision is the view's and it is made by asking the page. renderSkills
  // also picks the first skill when none is selected, which is why that branch
  // is gone from here rather than restated: one rule, one place.
  else if(nav==='skills') { showView('skills'); renderSkillsIfEmpty(); if(!skillsLoaded) { ws.send(JSON.stringify({type:'get_skills'})); } }
  else if(nav==='conversations') { if(activeConversation) { showView('chat'); if(unread.clearConvo(activeConversation.id)) { updateUnreadBadge(); renderConvoList(); } } else { const target = pickDefaultConversation(); if(target) { openConversation(target.id); } else { newConversation(); } } }
  else if(nav==='team') { showView('home'); renderOrgChart(); }
  // ONE DESTINATION, AND ARRIVING FROM THE RAIL ARRIVES ON ALL. A filter that
  // survives a visit is a filter that hides a failed overnight run from the
  // person who opened this view to look for one, so the rail passes no agent.
  // A routine row on an agent's profile passes one, which is the deep link
  // that announces itself.
  else if(nav==='routines') { showRoutinesForAgent(null); }
  // A PERMANENT ENTRY OPENS ONTO SOMETHING, and the view decides what: the
  // open file if it is pinned, else the first pin, else the pane that says
  // what pinning is for. The arrival rule lives with the list it reads.
  else if(nav==='pins') { openPinsSection(); }
  // The map is a picture of the whole workspace, drawn from a fresh fetch on
  // every arrival: links change on a content edit and no tree event says so.
  else if(nav==='map') { showMapView(); }
}
function showView(v) { currentView=v; ['workspace','home','profile','chat','convo-empty','editor','pins','skills','settings','routine-editor','routines','run-detail','map'].forEach(id=>{const e=document.getElementById(`view-${id}`);if(e){e.classList.add('hidden');e.style.display='none';e.classList.remove('main-view-transition');}}); const e=document.getElementById(`view-${v}`); if(e){e.classList.remove('hidden');e.style.display='flex';e.classList.add('main-view-transition');} const nav=(v==='editor'&&typeof editorEntry!=='undefined'&&editorEntry==='pins')?'pins':NAV_FOR_VIEW[v]; if(nav) setNavState(nav); }
function goHome() { discardIfEmpty(); activeConversation=null; switchNav('conversations'); }

// Whether there is any chrome at all.
//
// A SECTION AND A SCREEN WITH NO SECTIONS ARE DIFFERENT QUESTIONS, and this is
// the second one. setNavState answers which section you are on; this answers
// whether the rail and the sidebar are on screen to answer it. The workspace
// picker is the only screen where they are not, because a rail entry names a
// section of a workspace and that screen is what you see when there is none.
//
// ONE OWNER, for the reason the panel list has one. The hide and the show were
// written into the two functions that happened to need them, so a third route
// to the picker went through neither: the server clears its workspace when the
// directory stops existing or a switch fails, and the reply that carries that
// news reached the picker with the rail still up and the previous entry still
// lit, over a screen that means you have no workspace to have a section of.
function setWorkspaceChrome(present) {
  const value = present ? '' : 'none';
  document.querySelector('.nav-rail').style.display = value;
  document.querySelector('.sidebar').style.display = value;
  // The top bar itself stays either way: it carries the window's only drag
  // region once the OS title bar is removed. Only search hides, since there is
  // nothing to search yet. Help deliberately remains, because the picker is
  // the screen where a new user is most likely to want it.
  const tbs = document.getElementById('tb-search');
  if (tbs) tbs.style.display = value;
  document.querySelector('.app')?.classList.toggle('no-workspace', !present);
}

// Theme. One function applies it everywhere it shows (body class, toggle
// icon, code highlighting, Windows caption colours); which theme applies is
// decided by chooseTheme (public/theme-choice.js): an explicit choice wins
// forever, and until one exists the app follows the OS setting, live.
function applyTheme(isLight) {
  document.body.classList.toggle('light', isLight);
  const t = document.getElementById('theme-toggle');
  if (t) t.innerHTML = isLight ? moonIcon : sunIcon;
  if (typeof applyHljsTheme === 'function') applyHljsTheme(isLight);
  syncTitleBarOverlay(isLight);
}
function toggleTheme() {
  const isLight = !document.body.classList.contains('light');
  applyTheme(isLight);
  // The toggle is the user choosing. From here on the OS setting no longer
  // moves the theme (the media listener below checks storage before acting).
  persist.set('rundock-theme', isLight ? 'light' : 'dark');
}
// Apply the right theme on load, and follow OS changes only while no
// explicit choice exists.
{
  const osLight = window.matchMedia('(prefers-color-scheme: light)');
  const choice = chooseTheme({ stored: persist.get('rundock-theme'), osPrefersLight: osLight.matches });
  applyTheme(choice.light);
  if (choice.followOs) {
    osLight.addEventListener('change', (e) => {
      const again = chooseTheme({ stored: persist.get('rundock-theme'), osPrefersLight: e.matches });
      if (again.followOs) applyTheme(again.light);
    });
  }
}

// The Windows caption buttons are drawn by the OS from colours we pass, so
// they keep the old ones until re-sent. Every theme change flows through
// applyTheme above, which calls this, so boot, toggle, and OS-follow all
// keep the buttons in step. A no-op off Windows and in a browser.
function syncTitleBarOverlay(isLight) {
  try { window.electronAPI?.setTitleBarOverlay?.(!!isLight); } catch (e) {}
}

// ===== 11. FILE TREE & EDITOR =====
// View functions live in views/files.js (RundockFilesView, republished on
// window for the inline handlers, the delegated wikilink listener registered
// at the foot of this file, and the cross-section callers). What stays below is shared state and top-level
// wiring: the WS dispatch writes the tree cache, switchNav and the palette
// write editorReturnView/fileHistory, the find bar and the init listeners
// read editorMode and the editor surfaces' state. TREE_ICONS and
// CREATABLE_TYPES stay because their declarations read FilesMenuModel at
// load time, which the module's side-effect-free factory cannot do; moved
// functions read them at call time through the global lexical environment.
// The two document-level menu-close listeners stay as top-level wiring
// (registering inside the UMD factory would break clean Node require).

// Set when a workspace opens, cleared once the client has rendered it.
let workspaceOpenStartedAt = null;
let cachedFileTree = null;

// Tree icons keyed by the server-provided file kind, matching the creation
// menu's entity icons (a board file shows the kanban icon, a note the note
// icon), so the tree and the "+" menu speak the same visual language.
const TREE_ICONS = {
  folder:     '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  folderOpen: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
  note:  FilesMenuModel.ICONS.note,
  board: FilesMenuModel.ICONS.board,
  artifact: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="m10 13-2 2 2 2"/><path d="m14 13 2 2-2 2"/>',
  pdf:   '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 12h4"/><path d="M10 16h2"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
  file:  '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
};
// ---- Files-sidebar creation menu ("+" header button and row context menu) ----
// Creatable types and path helpers live in files-menu-model.js (unit-tested);
// this is the DOM menu that consumes them.
const CREATABLE_TYPES = FilesMenuModel.CREATABLE_TYPES;
// Any floating menu (files or the board's lane menu) closes when this fires, so
// opening one always dismisses the others and only one is ever open.
document.addEventListener('rundock:closemenus', closeFilesMenu);
// Outside-click close in the CAPTURE phase, so a board control's
// stopPropagation (e.g. the column collapse chevron) cannot stop it. A click
// INSIDE an open menu lets that item's handler act (it closes itself); a click
// on a menu TRIGGER lets the trigger toggle itself; anything else closes.
document.addEventListener('click', (e) => {
  if (!document.querySelector('.files-menu, .board-lane-popup')) return;
  if (e.target.closest && e.target.closest('.files-menu, .board-lane-popup, #files-add-btn, .board-lane-menu-btn')) return;
  document.dispatchEvent(new CustomEvent('rundock:closemenus'));
}, true);

// Editor
let editorMode='preview', rawFileContent='', fileFrontmatter='', fileBody='';

let editorReturnView = 'editor';
let fileHistory = [];
// Where the open file was entered from: 'files' or 'pins'. Read by showView
// to light the list the reader is in; set by every opener.
let editorEntry = 'files';

// ===== 12. MARKDOWN RENDERING =====

// The renderer itself lives in markdown-render.js so it can be driven directly
// under node --test; this file only wires it to the browser's globals and owns
// the DOM-side behaviour of the markup it emits.
const RundockRenderer = RundockMarkdown.createMarkdownRenderer({
  marked,
  hljs: window.hljs,
  resolveCodeLanguage: window.resolveCodeLanguage,
  emptyOrderedListText: window.emptyOrderedListText,
});

// Swap the highlight.js theme stylesheet to match the app theme.
function applyHljsTheme(isLight) {
  const dark = document.getElementById('hljs-dark');
  const light = document.getElementById('hljs-light');
  if (dark) dark.disabled = !!isLight;
  if (light) light.disabled = !isLight;
}
applyHljsTheme(document.body.classList.contains('light'));

function renderMarkdown(text, options = {}) { return RundockRenderer.renderMarkdown(text, options); }

// Alias for backward compatibility
function formatMd(text) { return renderMarkdown(text); }
function formatMdFull(text) { return renderMarkdown(text, { callouts: true }); }

// ===== 13. SKILLS =====
// View functions live in views/skills.js (RundockSkillsView, republished on
// window for the generated onclick handlers and cross-view callers).
// currentSkillId stays here: routing reads it (switchNav) and the workspace
// lifecycle resets it (onWorkspaceReady), so it is shared state, not
// view-local.

let currentSkillId = null;

// ===== 14. SETTINGS =====
// View functions live in views/settings.js (RundockSettingsView, republished
// on window for the inline handlers, the WS dispatch, and routing). No
// section-local state existed; the view reads shared app.js state at call
// time.

// ===== 15. WORKSPACE PICKER =====

function handleWorkspaces(d) {
  if (d.current) {
    // Server already has a workspace set (env var or previous selection).
    // This path never sends set_workspace, so start the render clock here or
    // the client's share of startup goes unmeasured for these instances.
    workspaceOpenStartedAt = Date.now();
    onWorkspaceReady(d.current, d.analysis, d.isEmpty, d.workspaceMode, d.scaffoldError, d.setupComplete, d.sandboxManaged);
    return;
  }
  // No workspace set, show picker
  showWorkspacePicker(d.recent || [], d.discovered || []);
}

function showWorkspacePicker(recent, discovered) {
  setWorkspaceChrome(false);
  showView('workspace');
  // Reset create form
  const createBtn = document.getElementById('create-workspace-btn');
  const createForm = document.getElementById('create-workspace-form');
  if (createBtn) createBtn.style.display = '';
  if (createForm) createForm.style.display = 'none';

  const recentEl = document.getElementById('workspace-recent');
  const discoveredEl = document.getElementById('workspace-discovered');

  // `subtitle` is inserted as MARKUP by contract: the Recent list passes
  // esc(r.path) and the Discovered list passes a built string. Both callers
  // escape what they pass. `path` is a directory name off the recents file or
  // a scan of the home directory, and it lands in an attribute, so it takes
  // escAttr rather than esc: this screen renders BEFORE a workspace has been
  // chosen, which is before the reader has decided to trust anything.
  const wsCard = (name, subtitle, path) =>
    `<div class="ws-pick-item ws-card" data-ws-path="${escAttr(path)}">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" style="color:var(--text-2);flex-shrink:0"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
      <div class="ws-card-body">
        <div class="ws-card-name">${esc(name)}</div>
        <div class="ws-card-subtitle">${subtitle}</div>
      </div>
    </div>`;

  if (recent.length) {
    recentEl.innerHTML = `<div class="section-label" style="margin-bottom:8px;text-align:left">Recent</div>` +
      recent.map(r => wsCard(r.name, esc(r.path), r.path)).join('');
  } else {
    recentEl.innerHTML = '';
  }

  if (discovered.length) {
    const recentPaths = new Set(recent.map(r => r.path));
    const newDiscovered = discovered.filter(d => !recentPaths.has(d.path));
    if (newDiscovered.length) {
      discoveredEl.innerHTML = `<div class="section-label" style="margin-bottom:8px;text-align:left">Discovered</div>` +
        newDiscovered.map(d => wsCard(d.name, `${d.agentCount} agent${d.agentCount !== 1 ? 's' : ''}${d.hasRundockFrontmatter ? '' : ' (needs setup)'}`, d.path)).join('');
    } else {
      discoveredEl.innerHTML = '';
    }
  } else {
    discoveredEl.innerHTML = '';
  }
}

function openExistingWorkspace() {
  const dir = RundockCreateNotice.openPath(document);
  if (dir) selectWorkspace(dir);
}

function selectWorkspace(dir) {
  const errEl = document.getElementById('workspace-error');
  if (errEl) errEl.style.display = 'none';
  RundockCreateNotice.clear(document);
  ws.send(JSON.stringify({ type: 'set_workspace', path: dir }));
}

// Delegated click handler for workspace picker items (avoids inline path escaping)
document.addEventListener('click', e => {
  const item = e.target.closest('.ws-pick-item');
  if (item && item.dataset.wsPath) selectWorkspace(item.dataset.wsPath);
});

// Delegated click handler for prompt pills
document.addEventListener('click', e => {
  const pill = e.target.closest('.prompt-pill');
  if (pill && pill.dataset.prompt) sendPrompt(pill.dataset.prompt);
});

function showCreateForm() {
  document.getElementById('ws-picker-buttons').style.display = 'none';
  document.getElementById('create-workspace-form').style.display = 'block';
  document.getElementById('create-workspace-name').focus();
}

function createWorkspace() {
  const input = document.getElementById('create-workspace-name');
  const name = input.value.trim();
  if (!name) return;
  const errEl = document.getElementById('workspace-error');
  if (errEl) errEl.style.display = 'none';
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    if (errEl) { errEl.textContent = 'Not connected. Reconnecting...'; errEl.style.display = 'block'; }
    return;
  }
  RundockCreateNotice.clear(document);
  ws.send(JSON.stringify({ type: 'create_workspace', name }));
}

async function openFolder() {
  const errEl = document.getElementById('workspace-error');
  if (errEl) errEl.style.display = 'none';

  if (window.electronAPI && window.electronAPI.selectDirectory) {
    // Electron: native folder picker
    const dir = await window.electronAPI.selectDirectory();
    if (dir) selectWorkspace(dir);
  } else {
    // Browser: ask server to open native macOS folder picker
    ws.send(JSON.stringify({ type: 'pick_folder' }));
  }
}

/**
 * Put the sidebar back to a known state for a workspace that is not the one
 * that was open.
 *
 * IT ROUTES THROUGH THE ROUTER rather than repeating what the router does.
 * This used to carry its own copy of the list of panels to hide, and the copy
 * went stale the moment the routines panel was lifted out of the team one: the
 * router learned about the sixth panel and this did not, so switching
 * workspace while on that view left it on screen stacked above the panel this
 * reveals. Two lists of the same thing is one list that is wrong, and the fix
 * is one list rather than two that agree.
 *
 * Routing here also keeps the New conversation footer in step, which the copy
 * did not touch at all. A switch made from Files left it hidden until the
 * conversations reply landed and something downstream called the router. That
 * was a flicker rather than a defect, and it is one less thing depending on a
 * reply arriving.
 */
function resetSidebarForWorkspace() {
  // The scope is an agent id, and agent ids belong to the workspace that
  // declared them. Carried across, it names an agent the next workspace may
  // not have, and it filters that workspace's routines by it.
  routinesPanelReset();
  setNavState('conversations');
}

/**
 * Record which workspace the server's scheduler is serving, or that it is
 * serving none.
 *
 * THREE STATES, NOT TWO, AND THE THIRD IS WHY THIS IS A FUNCTION. Never having
 * been told is not the same as having been told nothing is served. A window
 * that has heard nothing makes no claim about its routines; a window told the
 * server has no workspace open knows they are not running. Left as one falsy
 * value the second would read as the first, and a workspace whose folder has
 * gone would leave every row promising a run that nothing is going to make.
 *
 * So `undefined` means not told, which is what the global holds until a server
 * says otherwise, and `null` means told that nothing is being served.
 *
 * EVERY CALLER HANDS IT A STRING THE SERVER PRODUCED from its own
 * `getWorkspace()`, which is the same value that travels beside a roster, so
 * the routines list compares two copies of one string rather than two paths
 * spelled independently on two sides.
 *
 * NEVER SET FROM `currentWorkspacePath`, which is what this window asked to
 * open and can be out of date the moment another window switches the server.
 */
function setServingWorkspace(path) {
  servingWorkspacePath = typeof path === 'string' && path ? path : null;
  // The install flow's offer described the workspace this window opened; a
  // switch announced from elsewhere returns it to its start. Guarded because
  // the shell can be assembled without the settings view loaded.
  if (typeof packagesServingWorkspaceChanged === 'function') packagesServingWorkspaceChanged(servingWorkspacePath);
  // Every roster and every switch comes through here, so the notices are drawn here.
  if (typeof renderFailingRoutines === 'function') renderFailingRoutines();
}

/**
 * Record which workspace the roster now on screen was read out of.
 *
 * It arrives on the same message as the roster, so the two cannot describe
 * different workspaces. It is ALSO the serving workspace at the moment the
 * server built that message, which is why this sets both: a roster is only
 * ever read from the workspace the server has open. They part company later,
 * when a switch is announced and no new roster follows, which is exactly the
 * state the routines list has to draw honestly.
 *
 * An absent workspace leaves both alone rather than clearing them: an older
 * server that sends a roster without one has not said anything changed.
 */
function setRosterWorkspace(path) {
  if (typeof path !== 'string' || !path) return;
  rosterWorkspacePath = path;
  setServingWorkspace(path);
}

function onWorkspaceReady(dir, analysis, isEmpty, mode, scaffoldError, isSetupComplete, sandboxIsManaged) {
  const isSameWorkspace = (currentWorkspacePath === dir);
  currentWorkspacePath = dir;
  // The server confirmed this path out of its own root, so it is the serving
  // workspace as well as the one this window now shows. Set here so a window
  // that opens a workspace and never receives another message still knows.
  setServingWorkspace(dir);
  workspaceAnalysis = analysis || null;
  workspaceIsEmpty = !!isEmpty;
  workspaceMode = mode || 'notes';
  // WHETHER THE MODE MEANS WHAT THE PANE SAYS IT MEANS. Rundock never rewrites
  // a sandbox block someone else wrote, so in that workspace the mode switch
  // moves nothing, and the settings pane must stop promising it does. Defaulted
  // to true when a server has not sent it, so an older server produces the copy
  // it always produced rather than a warning nobody can act on.
  sandboxManaged = sandboxIsManaged !== undefined ? !!sandboxIsManaged : true;
  setupComplete = isSetupComplete !== undefined ? !!isSetupComplete : true;

  // Handle scaffold error for new workspaces
  if (scaffoldError) {
    console.warn('[Workspace] Scaffold error:', scaffoldError);
  }
  setWorkspaceChrome(true);
  // Load workspace data
  ws.send(JSON.stringify({ type: 'get_agents' }));
  ws.send(JSON.stringify({ type: 'get_files' }));
  // The installed-extension roster rides the same batch: a file opened from
  // the tree consults the registry the roster builds, so the two must arrive
  // together or the first open of a claimed file renders plain.
  ws.send(JSON.stringify({ type: 'list_extensions' }));
  requestPins(); // keyed by workspace, so the list is asked for with the tree
  ws.send(JSON.stringify({ type: 'get_skills' }));
  ws.send(JSON.stringify({ type: 'get_conversations' }));
  ws.send(JSON.stringify({ type: 'get_lists' }));
  ws.send(JSON.stringify({ type: 'get_runtime_status' }));
  // ASKED HERE, not when the settings pane opens. The whole point of a
  // standing allow is that a reload does not undo it, and the set lives in
  // this page's memory: if the only thing that fetched it were the settings
  // pane, then a person who reloaded and went straight back to work would
  // meet the card they had already answered, which is the defect rather than
  // the fix. Sent with the rest of the workspace's data so it arrives before
  // any permission request for this workspace can be decided.
  ws.send(JSON.stringify({ type: 'get_tool_allows' }));
  skillsLoaded = false;
  currentSkillId = null;
  // A package plan describes one workspace's collision facts and defaults;
  // a different workspace returns the install flow to idle.
  if (!isSameWorkspace) { packagesWorkspaceChanged(); connectorsWorkspaceChanged(); workingFoldersWorkspaceChanged(); composersWorkspaceChanged(); }

  if (isSameWorkspace && currentView !== 'workspace') {
    // Reconnect to same workspace: keep in-memory conversations and active view intact.
    // Processing state will be reconciled by the active_processes message from the server.
    return;
  }

  // Different workspace: reset everything
  // Close any open file so the previous workspace's note/board/artifact does
  // not leak into this one (the keep-your-place behaviour is intentional across
  // view switches within a workspace, but not across workspace switches).
  closeOpenFile();
  conversations = [];
  conversationsLoaded = false;
  activeSidebarPill = 'all';
  convoLists = [];
  renderListPills();
  ['all','unread'].forEach(p => document.getElementById('pill-' + p)?.classList.toggle('active', p === 'all'));
  activeConversation = null;
  // Clear per-conversation client state that keys by convoId. Leftover entries
  // from the previous workspace can leak into nav rail indicators (unread dot,
  // working dot) even though the convoIds no longer exist in this workspace.
  unread.clearAll();
  workingConvos.clear();
  for (const key of Object.keys(convoState)) delete convoState[key];
  // Reconcile the nav rail badge DOM elements now that the Sets are empty.
  updateUnreadBadge();
  updateWorkingBadge();
  const cs = document.getElementById('chat-status');
  if (cs) { cs.textContent = ''; cs.classList.remove('working'); }
  // Activate conversations sidebar; handlePersistedConversations will
  // open a pinned conversation or newConversation() once data arrives.
  //
  // ASKED FOR RATHER THAN REPEATED. The chrome half of this was once four
  // lines here, a hand-written copy of setNavState, which is why it carried a
  // second list of the sidebar panels and never learned about the New
  // conversation footer: a reader who switched workspace from any other
  // section landed on Conversations with no way to start one.
  resetSidebarForWorkspace();
  // Hide the workspace picker immediately, but do not show any view yet.
  // handlePersistedConversations will pick the right destination (chat for
  // an existing pinned/processing conversation, convo-empty for a populated
  // workspace with no conversations to resume, or the team sidebar for a
  // fresh workspace) once the get_conversations reply lands. Until then the
  // main panel stays blank: blank reads as "loading" rather than as
  // "you have nothing here", which is what showing convo-empty prematurely
  // signalled to users with established conversations.
  const workspaceView = document.getElementById('view-workspace');
  if (workspaceView) {
    workspaceView.classList.add('hidden');
    workspaceView.style.display = 'none';
    workspaceView.classList.remove('main-view-transition');
  }
  currentView = null;
}

// ===== 16. EVENT LISTENERS & INIT =====

// Editor save
document.addEventListener('input',e=>{if((e.target.id==='editor-content'||e.target.id==='editor-textarea')&&currentFilePath&&editorMode==='edit'){editorDirty=true;document.getElementById('editor-status').textContent='Unsaved';document.getElementById('editor-status').style.color='var(--attention)';const path=currentFilePath;fileSaves.schedule(path,()=>{saveFileGuarded(path,getFileContentForSave());},1500);}});
const msgInput = document.getElementById('msg-input');
msgInput.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey){
    // While the agent is responding, Enter inserts a newline (draft mode). To
    // send, stop the agent first; then Enter sends as usual.
    if(activeConversation && getConvoState(activeConversation.id).isProcessing) return;
    e.preventDefault();
    sendMessage();
  }
});
msgInput.addEventListener('input',()=>{
  msgInput.style.height='auto'; msgInput.style.height=Math.min(msgInput.scrollHeight, 200)+'px';
  const btn=document.getElementById('send-btn');
  if(!btn.classList.contains('cancel')) {
    btn.classList.toggle('active', sendReady(msgInput.value));
  }
});

// Enter submits workspace picker form
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && currentView === 'workspace' && document.activeElement?.id === 'create-workspace-name') {
    createWorkspace();
  }
});

// Cmd+S / Ctrl+S force-saves the active Tiptap editor, bypassing the
// debounce. Only fires when the Tiptap editor is the active surface.
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key === 's' && activeTiptapEditor) {
    e.preventDefault();
    fileSaves.cancel();
    saveTiptapFile();
  }
});

// ===== 17. IN-VIEW FIND BAR (Cmd+F / Ctrl+F) =====
// The find bar itself moved to views/find.js. What stays here, and why:
//   findState       views/files.js reads it on an editor mode change, to close
//                   the bar when the search backend would otherwise change
//                   underneath it
//   initFindBar()   the call below is top-level wiring, not view code; the
//                   function it calls now lives in the module and is reached
//                   through the root republication, same as every other
//                   cross-module call in this file
const findState = {
  open: false,
  query: '',
  matches: [],          // <mark> elements for DOM backends
  currentIndex: 0,
  backend: null,        // 'conversation' | 'tiptap' | 'legacy-preview' | 'artifact' | 'textarea' | null
  inputTimer: null,
  _propCount: 0,        // tiptap backend: leading matches that are properties-panel DOM marks
};

initFindBar();

// Rendered wikilinks used to carry their own onclick. One delegated listener
// replaces every one of them, so the target is never written into the page as
// code. Registered once, here, because the markup it serves is rewritten with
// innerHTML on every streaming frame in chat and on every file preview.
RundockMarkdown.attachWikilinkHandler(document, (target) => openWikilink(target));

// Same move for the copy button on a rendered code block: the renderer wrote
// an onclick, and now one listener serves every block it will ever render.
RundockMarkdown.attachCodeCopyHandler(document);

// ===== 18. UNIVERSAL SEARCH PALETTE (Cmd+K / Ctrl+K) =====
// The palette itself moved to views/palette.js. What stays here, and why:
//   paletteOpen           the find bar's Escape handler defers to it, and the
//                         keydown wiring at the foot of this file reads it
//   paletteSel            the palette input's Enter handler reads it
//   palettePendingSkill   the WS `skills` handler replays a pending selection
//   pendingMessageAnchor  openConversation clears it (views/conversations.js)
//   PALETTE_GROUP_LIMIT   reads RundockPalette at load; evaluating it inside
//                         the view factory would throw under a Node require
//   IS_MAC                the top bar's shortcut hint below reads it
// The window chrome insets and the update strip that follow are separate
// concerns that happened to sit inside this section; with the palette body
// gone, each banner now owns the block beneath it.

let paletteOpen = false;
let paletteSel = 0;
let palettePendingSkill = null;
var pendingMessageAnchor = null; // {convoId, text, fragment}: var: openConversation clears it and runs before this section during load-order-sensitive paths

// Group order/labels/limit live in palette-model.js (unit-tested).
const PALETTE_GROUP_LIMIT = RundockPalette.GROUP_LIMIT;
const IS_MAC = /Mac/i.test(navigator.platform);

// ── Window chrome insets ─────────────────────────────────────────────────────
//
// macOS puts its window controls top-left, Windows top-right. Rather than two
// layouts, the top bar reserves an inset on each side and these two variables
// carry the entire difference. The DECISION lives in chrome-insets.js (pure,
// unit-tested across the platform matrix); this is only the plumbing that
// feeds it real values and writes the result to CSS.
//
// In a browser both stay 0, which is also the Linux case, so nothing here
// needs a browser-versus-Electron branch.
function applyChromeInsets() {
  if (typeof computeChromeInsets !== 'function') return;
  const overlay = navigator.windowControlsOverlay;
  const insets = computeChromeInsets({
    platform: window.electronAPI?.platform ?? null,
    viewportWidth: window.innerWidth,
    fullScreen: document.body.classList.contains('is-fullscreen'),
    // getTitlebarAreaRect is only meaningful once the overlay is enabled and
    // laid out; computeChromeInsets treats a non-visible overlay as zero.
    overlay: overlay ? { visible: overlay.visible, rect: overlay.getTitlebarAreaRect?.() } : null,
  });
  const root = document.documentElement.style;
  root.setProperty('--chrome-inset-left', insets.left + 'px');
  root.setProperty('--chrome-inset-right', insets.right + 'px');
}

// The caption width is NOT a constant: it changes with DPI scaling and again
// when the window maximises. geometrychange is how Windows tells us, and
// hardcoding 138 instead is the classic bug this avoids.
navigator.windowControlsOverlay?.addEventListener?.('geometrychange', applyChromeInsets);
window.addEventListener('resize', applyChromeInsets);

// macOS hides the traffic lights in fullscreen; keeping the inset would leave
// a permanent empty gap at the top-left.
window.electronAPI?.onFullScreenChange?.((isFullScreen) => {
  document.body.classList.toggle('is-fullscreen', !!isFullScreen);
  applyChromeInsets();
});

applyChromeInsets();

// ===== UPDATE STRIP =====
// The sidebar's update surface. The main process decides what the user
// should know (its decision object arrives on the update channel); the pure
// view module decides how the strip presents it; this code only draws.
// "Later" defers the ready row to a quiet chip for this session; it never
// dismisses, because the pending update stays pending regardless, and the
// next launch re-offers the prompt.
let _updateUi = null;
let _updateDeferred = false;

// Radial progress ring, 18px. r=7 so the circumference is 43.98; the arc is
// drawn from 12 o'clock via the -90 degree rotation. A null percent renders
// the indeterminate spinner (a fixed arc the CSS rotates).
function updateRingSvg(percent) {
  const base = '<circle cx="9" cy="9" r="7" fill="none" stroke="var(--border)" stroke-width="2"/>';
  if (percent === null) {
    return `<span class="u-ring indet"><svg width="18" height="18" viewBox="0 0 18 18">${base}<circle cx="9" cy="9" r="7" fill="none" stroke="var(--working)" stroke-width="2" stroke-linecap="round" stroke-dasharray="11 33"/></svg></span>`;
  }
  const C = 43.98;
  const off = (C * (1 - Math.max(0, Math.min(100, percent)) / 100)).toFixed(2);
  return `<span class="u-ring"><svg width="18" height="18" viewBox="0 0 18 18">${base}<circle cx="9" cy="9" r="7" fill="none" stroke="var(--working)" stroke-width="2" stroke-linecap="round" stroke-dasharray="43.98" stroke-dashoffset="${off}" transform="rotate(-90 9 9)"/></svg></span>`;
}

// The decided text carries the version inside a plain sentence; bolding just
// that phrase is presentation, so it happens here, after escaping.
function updateTextHtml(text, version) {
  const safe = esc(text || '');
  if (!version) return safe;
  const phrase = esc('Rundock ' + version);
  return safe.replace(phrase, `<b>${phrase}</b>`);
}

function renderUpdateStrip() {
  const el = document.getElementById('update-strip');
  if (!el || typeof updateStripView !== 'function') return;
  const view = updateStripView(_updateUi, _updateDeferred);
  if (!view.show) {
    el.style.display = 'none';
    el.className = 'u-strip';
    el.innerHTML = '';
    el.removeAttribute('tabindex');
    return;
  }
  el.style.display = '';
  if (view.mode === 'download') {
    const pctNum = view.indeterminate ? null : Math.round(view.percent);
    el.className = 'u-strip collapsed dl';
    // Focusable so keyboard users can expand the collapsed ring, matching
    // the pointer's hover.
    el.setAttribute('tabindex', '0');
    el.innerHTML = `
      <div class="u-collapsed-row">${updateRingSvg(pctNum)}${pctNum === null ? '' : `<span class="u-collapsed-pct">${pctNum}%</span>`}</div>
      <div class="u-row u-expanded-row">${updateRingSvg(pctNum)}<span class="u-text">${updateTextHtml(view.text, _updateUi && _updateUi.version)}</span>${pctNum === null ? '' : `<span class="u-pct">${pctNum}%</span>`}</div>`;
    return;
  }
  if (view.mode === 'chip') {
    el.className = 'u-strip collapsed';
    el.removeAttribute('tabindex');
    // The dot alone was reviewed as too cryptic: two quiet words state the
    // fact and keep the nudge alive without nagging.
    el.innerHTML = `<button class="u-collapsed-row" onclick="undeferUpdateStrip()" aria-label="An update is ready; show details"><span class="u-dot"></span><span class="u-collapsed-label">Update ready</span></button>`;
    return;
  }
  // ready (and stuck, which presents the same and cannot be deferred)
  el.className = 'u-strip expanded';
  el.removeAttribute('tabindex');
  const restartSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 4v6h-6"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>';
  el.innerHTML = `
    <div class="u-row"><span class="u-dot"></span><span class="u-text ready">${updateTextHtml(view.text, _updateUi && _updateUi.version)}</span></div>
    <div class="u-actions">
      <button class="u-restart-btn" onclick="updateRestartNow()">${restartSvg}Restart</button>
      ${_updateUi && _updateUi.kind === 'ready' ? '<button class="u-collapse-link" onclick="deferUpdateStrip()">Later</button>' : ''}
    </div>`;
}

function updateRestartNow() { try { window.electronAPI?.updateRestart?.(); } catch (e) { /* main handles logging */ } }
function deferUpdateStrip() { _updateDeferred = true; renderUpdateStrip(); }
function undeferUpdateStrip() { _updateDeferred = false; renderUpdateStrip(); }

window.electronAPI?.onUpdate?.((ui) => {
  _updateUi = ui;
  // A fresh download supersedes any earlier "Later": the deferral belonged
  // to the update it deferred.
  if (ui && ui.kind === 'progress') _updateDeferred = false;
  renderUpdateStrip();
});

// The top bar's search field teaches the shortcut with the right modifier per
// platform (the Windows and Linux builds have no Cmd key). It sits inline in
// the field rather than in a tooltip, so it does not have to be hovered to be
// discovered, which was the weakness of the rail icon it replaced.
{
  const kbd = document.getElementById('tb-search-kbd');
  if (kbd) kbd.textContent = IS_MAC ? '⌘K' : 'Ctrl K';
}

// Documentation was reachable only from three authentication error states and
// nowhere else in the interface.
//
// No IPC needed: main.js already installs a setWindowOpenHandler that hands
// any window.open to shell.openExternal and denies the popup, so this opens
// the default browser in Electron and a new tab in the browser build, from
// one line that knows about neither.
function openDocs() {
  window.open('https://docs.rundock.ai/', '_blank', 'noopener');
}

// ── Keyboard wiring ─────────────────────────────────────────────────────────

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    togglePalette();
    return;
  }
  if (!paletteOpen) return;
  if (e.key === 'Escape') { e.preventDefault(); closePalette(); return; }
  // Focus trap: while the palette is open, Tab cycles through its own
  // controls (input + scope chips) instead of escaping into the page
  // behind the overlay. Result rows stay arrow-key territory.
  if (e.key === 'Tab') {
    const focusables = [...document.querySelectorAll('#palette-overlay input, #palette-overlay button')]
      .filter(el => el.offsetParent !== null);
    if (!focusables.length) return;
    const idx = focusables.indexOf(document.activeElement);
    e.preventDefault();
    const next = e.shiftKey
      ? focusables[(idx - 1 + focusables.length) % focusables.length]
      : focusables[(idx + 1) % focusables.length];
    next.focus();
  }
});

document.getElementById('palette-input')?.addEventListener('input', () => schedulePaletteSearch());
document.getElementById('palette-input')?.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); movePaletteSelection(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); movePaletteSelection(-1); }
  else if (e.key === 'Enter') { e.preventDefault(); openPaletteResult(paletteSel); }
});

// The nav rail's shortcuts: Cmd/Ctrl with a digit opens the rail's main views
// by their place in it, and Cmd/Ctrl+, opens Settings (nav-shortcuts.js). The
// modifier is this client's, read from the navigator, never the server's
// platform. A key goes through switchNav, the path a click takes, and does
// nothing while the palette is open. The hints rebuild themselves whenever
// the rail's main group changes.
const NAV_SHORTCUT_MODIFIER = RundockNavShortcuts.modifierFor(navigator);
RundockNavShortcuts.installHints(document, NAV_SHORTCUT_MODIFIER);
document.addEventListener('keydown', RundockNavShortcuts.createKeydownHandler({
  doc: document,
  modifier: NAV_SHORTCUT_MODIFIER,
  switchNav: (nav) => switchNav(nav),
  blocked: () => paletteOpen,
}));

signInFromLink().finally(connect);
// A link pasted into a tab that is already open on Rundock changes only the
// fragment, which does not reload the page, so the code would never be read.
// Read it here too. Once the token is kept, the reconnect that keeps trying
// on a refused tab picks it up and lets the tab in.
window.addEventListener('hashchange', () => { signInFromLink(); });
