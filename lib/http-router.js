'use strict';
// The HTTP request router: the page and static-asset routes, the JSON API
// (/api/agents, /api/files, file reads), the binary file transport for the
// viewer registry, the review-sidecar write endpoint, and the permission
// hook bridge (/api/permission-request long-poll that becomes a browser
// permission card).
//
// The workspace root is read at USE time via lib/config.js: a workspace
// switch immediately redirects every later file read. Root-owned
// capabilities arrive through wireHttpRouterDeps BY IDENTITY: live-state
// accessors (chatProcesses, pendingPermissionRequests) return the root's
// own maps, never copies. Unwired deps throw at first use.
//
// ROOT_DIR hops from lib/ to the repo (or app.asar) root: public/ and
// node_modules/ live there, exactly as when this code read __dirname in
// server.js.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { getWorkspace } = require('./config.js');
const { discoverAgents } = require('./agents/discovery.js');
const { crossingCovered, toolAllowsIn, permissionsPathIn } = require('./workspace/boundary.js');
const { extensionFileRefusal } = require('./workspace/extension-file.js');
const { recordEvent } = require('./signals.js');
const auth = require('./auth/index.js');
const { writeFileNoFollow } = require('./workspace/link-safe-write.js');
const { claudeHome } = require('./runtime/claude-home.js');
const store = require('./attachments/store.js');
const helpers = require('./delegation/helpers.js');
const connectorReconnect = require('./runtime/connector-reconnect.js');

const ROOT_DIR = path.join(__dirname, '..');

const unwired = (name) => () => {
  throw new Error(`lib/http-router: ${name} not wired (call wireHttpRouterDeps at boot)`);
};
const deps = {
  chatProcesses: unwired('chatProcesses'),                         // () => Map (BY IDENTITY)
  pendingPermissionRequests: unwired('pendingPermissionRequests'), // () => Map (BY IDENTITY)
  isInsideWorkspace: unwired('isInsideWorkspace'),
  isWritableInWorkspace: unwired('isWritableInWorkspace'),
  getFileTreeCached: unwired('getFileTreeCached'),
  getSearchEngine: unwired('getSearchEngine'),
  fileIndexInProgress: unwired('fileIndexInProgress'),
  safeSend: unwired('safeSend'),
  getPermissionTimeoutMs: unwired('getPermissionTimeoutMs'),
  routineRun: unwired('routineRun'),                              // (runId) => { id, routine, agent, workspace } | null: a live run
  noteRefusedCard: unwired('noteRefusedCard'),                    // (runId) => boolean: count a refused card on its run
  openClaudeConsole: unwired('openClaudeConsole'),                // () => Promise<{ ok, reason? }>
  checkClaudeConnection: unwired('checkClaudeConnection'),        // () => Promise<{ connected }>
};
// The graph endpoint's resolution memo: one entry per link target, valid for
// exactly one cached-tree object. The counter exists for tests, which are the
// only reader: proving "nothing is re-resolved per request" needs a number,
// not an adjective.
let graphMemo = { tree: null, resolved: new Map() };
let graphResolutionCount = 0;
function graphResolutionStats() { return { count: graphResolutionCount }; }

function wireHttpRouterDeps(next) {
  const prev = { ...deps };
  Object.assign(deps, next);
  return prev;
}

// THE RUN A ROUTINE'S REQUEST BELONGS TO, from its hook token alone, or null.
// Each run is started with a token of its own (lib/auth issueRunHookToken),
// so nothing the request says can move its card or its count to another run.
// Null for a token whose run is not going, and for a lookup that fails: the
// request is then refused rather than filed with no run, so this cannot throw.
function routineRunOf(req) {
  try {
    const runId = auth.hookRunOf(req);
    return (runId && deps.routineRun(runId)) || null;
  } catch (e) {
    console.warn(`[Permission] Could not find the run a routine's request belongs to: ${e && e.message ? e.message : e}`);
    return null;
  }
}

// A ROUTINE'S CARD SETTLED AS A REFUSAL IS COUNTED ON ITS RUN, the run its
// token was issued for, so the run's record says how many of its steps were
// refused even when the agent says nothing. One function per request, called
// by whichever settles it as a refusal: the timeout below, or a denial in
// process-control.js. Each takes the request out of the pending map before it
// answers, so a card is settled, and counted, once. Called after the hook has
// its answer, and unable to throw: losing the count never costs the answer or
// the server.
function refusalCounter(run) {
  return () => {
    try { deps.noteRefusedCard(run.id); } catch (e) {
      console.warn(`[Permission] Could not count a refused card for run ${run.id}: ${e && e.message ? e.message : e}`);
    }
  };
}

// A RUN'S CARDS STILL OPEN WHEN IT ENDS are refused then, by the scheduler as
// the run's record closes (endRunRecord), and counted with the run while it is
// still going, so the closed record has them. Its agent can no longer act on
// an answer, and a refusal nobody can count is a refusal the record omits. Each
// leaves the pending map first, its timer stopped, so a later answer or timer
// finds nothing and changes nothing. Telling the windows and answering the
// hook cannot cost the count: a hook whose answer cannot be written is left to
// its own timeout, which it reads as a denial.
function settleRunCards(runId) {
  for (const [requestId, pending] of [...deps.pendingPermissionRequests()]) {
    if (!pending.run || pending.run.id !== runId) continue;
    deps.pendingPermissionRequests().delete(requestId);
    clearTimeout(pending.timer);
    console.log(`[Permission] Refused (its run ended): ${pending.toolName} run=${runId} requestId=${requestId}`);
    try { deps.safeSend(JSON.stringify({ type: 'permission_ended', requestId, reason: 'ended', _conversationId: pending.conversationId })); } catch (e) { /* the windows learn on reconnect */ }
    try {
      pending.res.writeHead(200, { 'Content-Type': 'application/json' });
      pending.res.end(JSON.stringify({ allow: false, reason: 'run-ended' }));
    } catch (e) { /* left to the hook's own timeout */ }
    if (pending.countRefusal) pending.countRefusal();
  }
}

// WHAT THE HOOK GRADED AS A PLACE, each of which a person must see: a crossing
// out of the workspace (`boundary`, a secrets-tier path included), a write to
// an answer file, a shell startup file, and a read of a credential file the
// workspace holds (`credential`). A request carrying any of them,
// whatever its value, is never answered by serverAnswer below, however its
// command reads and whatever is saved: the card is how it is asked, as before.
// A Code-mode verdict, which a Keychain line carries in Notes mode too, is not
// one of them: it goes to decidePermission as the window passes it, and that
// cards Always asks ahead of every saved answer and answers Asks once only
// under its own rule.
const HOOK_GRADES = ['boundary', 'answer_file', 'startup_file', 'credential'];

// THE SAVED "ALWAYS ALLOW" ANSWERS THE SERVER APPLIES: only ones Rundock wrote.
//
// A person's answer reaches `.rundock/permissions.json` through
// add_tool_allow, which only a window with the launch key can send. A script
// whose path the hook cannot see can write the file too, and the answer-file
// guard puts that back only at its next check. So the server never applies
// the file as it stands. It runs the guard's check, which takes a write of
// Rundock's own into the guard's baseline and puts any other change back,
// then reads that baseline (answerFileBaseline), which a write landed after
// the check never moves.
//
// THE REQUEST'S OWN WORKSPACE, never the open one. A switch never ends a
// routine, so a run started in one workspace can still be asking after
// another is opened, and the other's answers were never given for it. The
// caller names the workspace the request belongs to (requestWorkspace below),
// and the guard, the check and the baseline read here are that workspace's.
//
// FAILS CLOSED. With that workspace unknown, or no turn's guard watching it,
// there is no check to run, so no saved answer applies; the check or the read
// throwing, the same. An empty set leaves the low-risk answer as it was and
// everything else to the card.
function savedAnswers(workspace) {
  try {
    const guard = require('./workspace/answer-file-guard.js');
    if (!workspace || !guard.answerFilesWatched(workspace)) return new Set();
    guard.checkAnswerFilesNow(workspace);
    return new Set(toolAllowsIn(guard.answerFileBaseline(workspace, permissionsPathIn(workspace))));
  } catch (e) {
    console.warn(`[Permission] Could not read the saved answers, so none is applied: ${e && e.message ? e.message : e}`);
    return new Set();
  }
}

// THE WORKSPACE A REQUEST BELONGS TO, from its hook token alone, or null. A
// routine run's is the folder it started in, recorded on the run. A
// conversation's is the workspace whose guard holds its turn: every Claude
// turn is guarded with its conversation's id, in the workspace it started in,
// and a switch stops every conversation. Null when either is unknown, and the
// saved answers then apply to nothing.
function requestWorkspace(run, convoId) {
  try {
    if (run) return typeof run.workspace === 'string' && run.workspace ? run.workspace : null;
    return require('./workspace/answer-file-guard.js').workspaceOfTurn(convoId);
  } catch (e) {
    console.warn(`[Permission] Could not tell which workspace a request belongs to, so no saved answer is applied: ${e && e.message ? e.message : e}`);
    return null;
  }
}

// THE SERVER'S OWN ANSWER, from the decision the window makes.
//
// The window answers a low-risk read and a saved "Always allow" with no card
// (decidePermission in public/permissions.js), and the server used to leave
// both to it. With no window connected (a routine on a server, a closed tab,
// a script driving the server) the same request was stored, broadcast to
// nobody and refused at the timeout, so a routine's `ls` got a different
// answer from a conversation's, and an answer the person had already given
// was ignored.
//
// So the server asks the same question of the same module, required here
// through its UMD wrapper as the hook requires public/read-only-shell.js: one
// decision, no copy of any list, given the saved answers above, the request's
// verdict and the request itself as the window gives them. The request is
// what a PowerShell command is matched by, part by part. Its key is null for
// a chain that runs two commands besides reads, so by the key alone a chain
// whose every command is saved would wait on a card the window never needs.
// Asked always, not only when no window is open, so the answer never depends
// on whether one is, or connects while a request waits. Of the window's
// allows it gives two: a low-risk read ('read-only') and a saved answer
// ('always-allowed'). A Runs verdict is the hook's to answer, and a high-risk
// request is carded ahead of every saved answer by decidePermission itself.
//
// FAILS CLOSED. A request with any of HOOK_GRADES, one with no tool name or
// no input object, one whose verdict is not shaped as the router relays one,
// and every error (the module failing to load, either function throwing)
// answer null, and the request takes the card path as it always has.
//
// `workspace` is the request's own (requestWorkspace below). Only the saved
// answers depend on it: a low-risk read is answered whatever it is.
function serverAnswer(data, workspace) {
  if (HOOK_GRADES.some(field => data[field] !== undefined)) return null;
  const input = data.tool_input;
  if (typeof data.tool_name !== 'string' || !input || typeof input !== 'object' || Array.isArray(input)) return null;
  const verdict = data.code_mode_verdict;
  if (verdict !== undefined && !(verdict && typeof verdict === 'object' && typeof verdict.verdict === 'string')) return null;
  try {
    const decision = require('../public/permissions.js');
    const risk = decision.classifyRisk(data.tool_name, input);
    const key = decision.verdictAllowKey(verdict) || decision.toolAllowKey(data.tool_name, input);
    const answer = decision.decidePermission(risk, key, savedAnswers(workspace), verdict, { toolName: data.tool_name, input });
    if (!answer || answer.action !== 'allow') return null;
    if (answer.reason === 'low-risk') return 'read-only';
    if (answer.reason === 'always-allowed') return 'always-allowed';
    return null;
  } catch (e) {
    console.warn(`[Permission] Could not grade a request for a no-card answer, so it is asked as before: ${e && e.message ? e.message : e}`);
    return null;
  }
}

const BINARY_FILE_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

// WHERE A FRAME ON THE APP'S OWN PAGE MAY GO: only to this origin.
//
// An extension runs in a sandboxed frame, and a sandboxed frame is always
// allowed to navigate itself: measured delivering an opened file to another
// origin in Chromium and in the shipped Electron. The frame's own policy
// cannot stop that, because it governs what the frame loads, not the frame
// being replaced. This header, on the page that CONTAINS the frame, can: with
// it the navigation is refused before any request leaves. `srcdoc` frames
// (extension views, region renderers, the HTML file preview) and the
// same-origin PDF viewer all still load.
//
// Nothing in the app embeds another origin in a frame, which is what makes
// it free.
//
// AND WHERE THE PAGE MAY SEND ANYTHING. A browser keeps the session token in
// this page's storage (lib/auth), so a script that ever got into the page
// could read it: the page connects only to its own server, embeds no plugin,
// cannot have its base address moved and submits no form elsewhere. Scripts
// themselves are not restricted yet: the markup carries inline handlers,
// which `script-src 'self'` would stop.
const PAGE_FRAME_POLICY = "frame-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'";

// THE ROUTES THAT NEED NO KEY. The page itself and its static scripts, styles
// and fonts (a browser must load them before it can sign in), the two sign-in
// routes, and the permission hook's three routes, which check a token of their
// own below. Every other route, including any added later, is closed unless
// the request comes from Rundock's own window: the server asks lib/auth before
// handing a request here, for anything this says is not open.
const STATIC_PATHS = new Set(['/', '/index.html', '/rundock-ui/gallery', '/favicon.svg', '/marked.min.js', '/app.js']);
const STATIC_MODULE = /^\/[\w-]+\.m?js$/;
const STATIC_ASSET = /^\/(editor|styles|vendor|viewers|views)\/[\w./-]+\.(m?js|css|woff2)$/;
function isOpenRoute(req) {
  const url = String((req && req.url) || '');
  const method = String((req && req.method) || 'GET').toUpperCase();
  const pathOnly = url.split('?')[0];
  if (method === 'GET' || method === 'HEAD') {
    if (STATIC_PATHS.has(pathOnly) && (pathOnly === '/' || pathOnly === '/index.html' || url === pathOnly)) return true;
    if (STATIC_MODULE.test(url) || STATIC_ASSET.test(url)) return true;
    if (url === '/api/auth/status') return true;
    if (url.startsWith('/api/agent-notice?')) return true;
  }
  if (method === 'POST' && (url === '/api/auth/session' || url === '/api/permission-request' || url === '/api/sandbox-grant')) return true;
  return false;
}

function handleHttpRequest(req, res) {
  const port = req.socket && req.socket.localPort;
  if (req.method === 'POST' && req.url === '/api/auth/session') {
    auth.signInBrowser(req, res, port);
    return;
  }
  if (req.url === '/api/auth/status') {
    auth.sessionStatus(req, res, port);
    return;
  }
  if (req.url === '/' || req.url === '/index.html' || req.url.startsWith('/?') || req.url.startsWith('/index.html?')) {
    res.writeHead(200, {
      'Content-Type': 'text/html',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Content-Security-Policy': PAGE_FRAME_POLICY,
    });
    res.end(fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html')));
  } else if (req.url === '/rundock-ui/gallery') {
    // Rundock UI's gallery (docs/RUNDOCK-UI.md): every component in both
    // themes, drawn inside frames the extension host builds. A static page
    // under the same frame policy as the app's own.
    res.writeHead(200, {
      'Content-Type': 'text/html',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Content-Security-Policy': PAGE_FRAME_POLICY, // the gallery frames extension documents too
    });
    res.end(fs.readFileSync(path.join(ROOT_DIR, 'public', 'rundock-ui-gallery.html')));
  } else if (req.url === '/favicon.svg') {
    res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
    res.end(fs.readFileSync(path.join(ROOT_DIR, 'public', 'favicon.svg')));
  } else if (req.url === '/marked.min.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript' });
    res.end(fs.readFileSync(path.join(ROOT_DIR, 'node_modules', 'marked', 'lib', 'marked.umd.js')));
  } else if (req.url === '/app.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-cache, no-store, must-revalidate' });
    res.end(fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js')));
  } else if (req.url === '/api/agents') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(discoverAgents()));
  } else if (req.url === '/api/files') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(deps.getFileTreeCached()));
  } else if (req.url === '/api/graph' || req.url.startsWith('/api/graph?')) {
    // The workspace's graph: nodes from the cached tree, edges from the links
    // table, each edge carrying what its target resolves to. Resolution goes
    // through the same resolver every click goes through, and it is MEMOISED
    // PER TREE GENERATION: a target is resolved at most once for a given
    // cached tree object, so a request against an unchanged tree recomputes
    // nothing, and a new tree (the server replaces the cached object when the
    // workspace changes) empties the memo because every answer may have
    // moved. The per-request work is reading the table and looking answers
    // up.
    //
    // No index is a statement, not an error: the search engine is absent on
    // runtimes without node:sqlite, and a consumer is told the capability is
    // missing rather than handed an empty graph indistinguishable from an
    // unlinked workspace.
    try {
      const engine = deps.getSearchEngine();
      if (!engine) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ indexed: false, nodes: [], links: [] }));
        return;
      }
      const resolver = require('../public/views/files.js');
      const tree = deps.getFileTreeCached() || [];
      if (graphMemo.tree !== tree) graphMemo = { tree, resolved: new Map() };
      // Keyed by source AND target, not target alone: the same bare target
      // written in two different files can now resolve to two different
      // files (the one nearest each source), so the memo must not hand one
      // source the other's answer.
      const resolveOnce = (src, target) => {
        const key = JSON.stringify([src, target]);
        if (!graphMemo.resolved.has(key)) {
          graphResolutionCount += 1;
          graphMemo.resolved.set(key, resolver.findFileInTree(tree, resolver.wikilinkSearchName(target), src));
        }
        return graphMemo.resolved.get(key);
      };
      // Each node carries its modified time from a stat of the file, because
      // the tree holds names and paths only and the map ranks files by
      // recency. A stat that fails (a file gone between the tree and this
      // request) is null: not zero, which would rank it as the oldest thing
      // in the workspace, and not an omission, which would leave the client
      // guessing which of the two it was.
      const workspaceRoot = getWorkspace();
      const modifiedOf = (rel) => {
        try { return Math.round(fs.statSync(path.resolve(workspaceRoot, rel)).mtimeMs); } catch (e) { return null; }
      };
      const nodes = [];
      (function walk(items) {
        for (const item of items) {
          if (item.type === 'file') nodes.push({ path: item.path, name: item.name, modified: modifiedOf(item.path) });
          else if (item.type === 'folder' && item.children) walk(item.children);
        }
      })(tree);
      const links = engine.allLinks().map((link) => ({ ...link, resolved: resolveOnce(link.src, link.target) }));
      // THE THIRD STATE. While the server's incremental warm-up is in flight
      // the links table is still filling, so an indexed answer with few
      // links is not yet a fact about the workspace. The payload says so,
      // and a consumer draws a warming state rather than an empty one.
      const warming = !!deps.fileIndexInProgress();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ indexed: true, warming, nodes, links }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String((e && e.message) || e) }));
    }
  } else if (req.url.startsWith('/workspace-file?path=')) {
    // Binary transport for the file-type registry's image and PDF viewers.
    // Allowlist-only; bytes are served raw (the WS read_file path utf-8
    // normalises and would corrupt them). Boundary guard mirrors /api/file.
    // decodeURIComponent throws a URIError on malformed escapes (e.g. a lone
    // '%'); guard it so one bad request cannot take the process down.
    let filePath;
    try { filePath = decodeURIComponent(req.url.split('path=')[1]); }
    catch { res.writeHead(400); res.end('Bad request'); return; }
    const fullPath = path.resolve(getWorkspace(), filePath);
    const mime = BINARY_FILE_TYPES[path.extname(fullPath).toLowerCase()];
    // Let in by the media cookie alone, which a browser can send to other
    // servers on localhost by mistake: only a file whose real place is inside
    // the workspace or a folder it names, never one reached through a link.
    const inside = req.rundockAuthorisedBy === 'media' ? deps.isWritableInWorkspace(fullPath) : deps.isInsideWorkspace(fullPath);
    const stored = storedFileSegments(fullPath);
    if (stored) { serveStoredFile(res, stored, inside); return; }
    if (mime && inside && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      res.writeHead(200, {
        'Content-Type': mime,
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': 'inline',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      });
      res.end(fs.readFileSync(fullPath));
    } else {
      res.writeHead(404);
      res.end('File not found');
    }
  // Review-sidecar writes: the WS save_file path expects existing parent
  // directories; sidecars live under .rundock/reviews/ which is created on
  // first use. Constrained to exactly that directory, flat filenames only.
  } else if (req.method === 'POST' && req.url === '/api/review-sidecar') {
    let body = '';
    let tooBig = false;
    // Cap the accumulated body: an unbounded string is a memory/disk DoS
    // primitive. Review sidecars are small; 4 MB is generous headroom.
    const SIDECAR_MAX_BYTES = 4 * 1024 * 1024;
    req.on('data', chunk => {
      if (tooBig) return;
      body += chunk;
      if (body.length > SIDECAR_MAX_BYTES) {
        tooBig = true;
        body = ''; // release; stop accumulating (remaining chunks are ignored)
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Sidecar too large' }));
      }
    });
    req.on('end', () => {
      if (tooBig) return;
      try {
        const data = JSON.parse(body);
        const relPath = String(data.path || '');
        if (!/^\.rundock\/reviews\/[\w.-]+\.json$/.test(relPath) || typeof data.content !== 'string') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid sidecar request' }));
          return;
        }
        const fullPath = path.resolve(getWorkspace(), relPath);
        // Checked before the folder is made and again after, because making
        // it follows a link too: a write lands only where it really is
        // inside the workspace, and never through a link at the last step.
        if (!deps.isWritableInWorkspace(fullPath)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid path' }));
          return;
        }
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        if (!deps.isWritableInWorkspace(fullPath)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid path' }));
          return;
        }
        writeFileNoFollow(fullPath, data.content);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ saved: true }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid request' }));
      }
    });

  } else if (req.method === 'POST' && (req.url === '/api/claude/reconnect' || req.url === '/api/claude/connection')) {
    // RECONNECTING CLAUDE CODE from the chat's card, for a browser running from
    // source (the desktop app opens its console through its own main process).
    // One opens a console running `claude` on this machine; the other runs the
    // one turn that says whether Claude Code is connected again. Both are
    // privileged, and neither is in isOpenRoute: only Rundock's own window gets
    // here, never an agent and never the permission hook's token (lib/auth).
    const answer = req.url === '/api/claude/reconnect' ? deps.openClaudeConsole() : deps.checkClaudeConnection();
    Promise.resolve(answer).then((body) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    }, () => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'failed' }));
    });

  } else if (req.method === 'POST' && ['/api/connector/sign-in', '/api/connector/sign-in-ended', '/api/connector/check'].includes(req.url || '')) {
    // RECONNECTING A CONNECTOR from its card, or from the notice of a routine
    // whose run couldn't use it, which names the run instead. One starts Claude
    // Code's own sign-in, which opens the person's browser; one is answered once
    // a sign-in that was still running then has ended; and one asks Claude Code
    // whether the connector is connected again. Closed like the two above: only Rundock's
    // own window gets here. Which connector they may be for is decided from
    // Claude Code's answers, never from what is asked
    // (lib/runtime/connector-reconnect.js).
    let body = '';
    req.on('data', (chunk) => { if (body.length <= 65536) body += chunk; });
    req.on('end', () => {
      let asked = null;
      try { asked = JSON.parse(body); } catch (e) { /* not JSON: refused below */ }
      const { conversation, run, name } = asked || {};
      // A run has no process of its own, whatever conversation is named beside it.
      const current = () => {
        const entry = !run && deps.chatProcesses().get(conversation);
        return entry && !entry.exited && entry.process;
      };
      const answering = req.url === '/api/connector/sign-in-ended' ? connectorReconnect.signInEnded(name)
        : req.url === '/api/connector/check' ? connectorReconnect.check(run ? { run } : { conversation }, name, current)
        : run ? connectorReconnect.signInForRun(run, name) : connectorReconnect.signIn({ conversation }, name);
      answering.then((answer) => {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(answer));
      });
    });

  } else if (req.url === '/api/connectors/machine') {
    // The Connectors tab's user-global sources (piece one of the Connections
    // work): the operator's personal reach, present in every workspace on
    // this machine, as opposed to the workspace's own .mcp.json and
    // .codex/config.toml (both already reachable through /api/file, which is
    // deliberately workspace-scoped). Unlike /api/file this endpoint takes NO
    // path from the client at all: it reads exactly two locations the server
    // works out for itself and nothing else, so it carries none of the
    // traversal surface a path parameter would. Claude Code's account file is
    // `.claude.json` in home, or at the top of CLAUDE_CONFIG_DIR's folder when
    // that is set (lib/runtime/claude-home.js). If that cannot be worked out,
    // the source is unreadable: home is not read instead.
    //
    // Raw text goes back for each source, same as /api/file: parsing and
    // rendering (including the never-render-a-value rule for ~/.claude.json,
    // which can carry OAuth tokens) live entirely in the settings view's pure
    // half, the one place the connectors tab's other sources are already
    // parsed and merged.
    const home = os.homedir();
    const readOne = (fullPath) => {
      try {
        return { text: fs.readFileSync(fullPath, 'utf-8'), missing: false, error: null };
      } catch (e) {
        if (e && e.code === 'ENOENT') return { text: null, missing: true, error: null };
        return { text: null, missing: false, error: `Could not read ${fullPath}.` };
      }
    };
    let claudeUserGlobal;
    try {
      claudeUserGlobal = readOne(claudeHome(home).accountState);
    } catch (e) {
      claudeUserGlobal = { text: null, missing: false, error: 'Could not work out where Claude Code keeps its account file, so your user-global Claude Code connectors are not shown here.' };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      claudeUserGlobal,
      codexUserGlobal: readOne(path.join(home, '.codex', 'config.toml')),
    }));

  } else if (req.url.startsWith('/api/file?path=')) {
    // Guard decodeURIComponent: a malformed escape (lone '%') throws a
    // URIError that would otherwise crash the process (no top-level handler).
    let filePath;
    try { filePath = decodeURIComponent(req.url.split('path=')[1]); }
    catch { res.writeHead(400); res.end('Bad request'); return; }
    const fullPath = path.resolve(getWorkspace(), filePath);
    if (deps.isInsideWorkspace(fullPath) && fs.existsSync(fullPath)) {
      // Whether an extension may be handed these bytes, decided here from the
      // file's own metadata, always stated: an embed mounts an extension only
      // on an explicit 'none', so a reply without the header is never read as
      // permission.
      const refusal = extensionFileRefusal(getWorkspace(), filePath);
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'X-Rundock-Extension-Refusal': refusal ? encodeURIComponent(refusal) : 'none',
      });
      res.end(fs.readFileSync(fullPath, 'utf-8'));
    } else {
      res.writeHead(404);
      res.end('File not found');
    }

  // The line Rundock left for a conversation's agent (lib/runtime/agent-notices.js),
  // asked for by the permission hook on each tool call and handed over once.
  // With `check=1`, sent as a tool call finishes (PostToolUse), the permission
  // files are checked first, so a change that call made is put back and told
  // in the same step.
  //
  // Only for the conversation the hook's token was issued to (lib/auth): any
  // other process gets nothing, and an agent can collect only its own line,
  // which it was going to be handed anyway. The query's conversation is not
  // trusted; the token says whose line it is.
  } else if (req.method === 'GET' && req.url.startsWith('/api/agent-notice?')) {
    const scope = auth.hookScopeOf(req);
    if (scope === undefined) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text: null }));
      return;
    }
    // A conversation agent's token names its conversation; a run's names none.
    const id = scope ? scope.conversationId : '';
    let checkFirst = false;
    try {
      checkFirst = new URL(req.url, 'http://127.0.0.1').searchParams.get('check') === '1';
    } catch (e) { /* no check */ }
    if (checkFirst) require('./workspace/answer-file-guard.js').checkAnswerFilesNow(getWorkspace(), { finishedFor: id || null });
    const text = id ? require('./runtime/agent-notices.js').takeAgentNotice(id) : null;
    if (text) console.log(`[Permission] Agent notice handed to conversation ${id}`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ text }));

  // ONE USE OF AN APPROVED COMMAND OUTSIDE THE SANDBOX, spent for the hook's
  // PermissionRequest answer (lib/runtime/sandbox-grants.js). Only with a
  // hook's token, and only for the conversation and agent it was issued to:
  // the body is read for the tool and the call alone, so nothing it names can
  // move a grant. This route spends and never records; only a person's click
  // on a card records (lib/protocol/handlers/process-control.js).
  } else if (req.method === 'POST' && req.url === '/api/sandbox-grant') {
    const scope = auth.hookScopeOf(req);
    if (scope === undefined) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ spent: false }));
      return;
    }
    const reply = (spent) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ spent }));
    };
    let body = '';
    let tooLong = false;
    req.on('data', (chunk) => {
      if (tooLong) return;
      body += chunk;
      if (body.length > 65536) tooLong = true;
    });
    req.on('end', () => {
      // A routine run's token names no conversation, so it has nothing to spend.
      if (!scope || tooLong) { reply(false); return; }
      let data = null;
      try { data = JSON.parse(body); } catch (e) { /* not JSON */ }
      const input = data && typeof data === 'object' && !Array.isArray(data) ? data.tool_input : null;
      if (!input || typeof input !== 'object' || Array.isArray(input)) { reply(false); return; }
      const spent = require('./runtime/sandbox-grants.js').spendGrant({
        conversationId: scope.conversationId,
        agentId: scope.agentId,
        toolName: data.tool_name,
        toolInput: { command: input.command, dangerouslyDisableSandbox: input.dangerouslyDisableSandbox },
      });
      if (spent) console.log(`[Permission] Approved command outside the sandbox handed to its call: ${data.tool_name} convo=${scope.conversationId}`);
      reply(spent);
    });

  // Permission hook endpoint: receives tool requests from the PreToolUse hook script,
  // answers a standing folder grant, a low-risk read or a saved "Always allow"
  // itself, forwards the rest to the browser as permission cards, and holds the
  // connection open until the user clicks Allow or Deny (or the 120s timeout
  // fires).
  //
  // ONLY WITH A HOOK'S TOKEN, and only into the conversation or the run it
  // was issued to (lib/auth). The conversation or run the request names is not
  // trusted: a token issued to one conversation files its card there and
  // nowhere else, and a routine run's token files its card on that run, and
  // only while the run is going. Asking is all the hook can do; nothing sent
  // here answers a card.
  } else if (req.method === 'POST' && req.url === '/api/permission-request') {
    const scope = auth.hookScopeOf(req);
    if (scope === undefined) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not a request from an agent Rundock started' }));
      return;
    }
    const run = scope === null ? routineRunOf(req) : null;
    if (scope === null && !run) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not a request from a run Rundock has going' }));
      return;
    }
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      // CHECKED AGAIN ONCE THE BODY HAS ARRIVED. A client can hold back the
      // last bytes of its body for as long as it likes, and the run its token
      // named when the request began may have ended meanwhile and its token
      // been retired. Nothing from here to the card waits, so this is the run
      // the card is filed on: the token must still name the same live run, or
      // the request is refused as above, with no card and no count.
      const still = run && routineRunOf(req);
      if (run && (!still || still.id !== run.id)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not a request from a run Rundock has going' }));
        return;
      }
      try {
        const data = JSON.parse(body);
        // Drawn as the server's own request ids are: an answer names the
        // request by this id, so it is 128 bits from the operating system's
        // random source rather than a timestamp and a predictable suffix.
        const requestId = 'perm-' + crypto.randomBytes(16).toString('hex');
        // Attribute the request to its conversation: the one the hook's token
        // was issued to, never the one the request names, so it can never be
        // misattributed to whatever conversation is on screen.
        const convoId = scope ? scope.conversationId : '';
        // WHO ASKED, by the same rule: the agent the token was issued to at
        // its spawn. A field of the request naming an agent is never read, so
        // an agent cannot have its card read as another's. A run has none.
        const askedBy = scope ? scope.agentId : '';
        // A ROUTINE HAS NO CONVERSATION, so its request is attributed to the
        // run its token was issued for (found above). The card can then name
        // the routine and the agent instead of landing in whatever
        // conversation happens to be open, which is where a person once nearly
        // approved a routine's email change believing it belonged to an
        // unrelated chat.
        if (run) {
          console.log(`[Permission] Routine request: "${run.routine}" run=${run.id} agent=${run.agent} ${data.tool_name} requestId=${requestId}`);
        }
        if (helpers.HELPERS_ENABLED && data.tool_name === 'Agent') { answerAgentCall(res, data, { convoId, askedBy, run }); return; }

        // Workspace boundary: a standing folder grant answers without a card,
        // which also keeps granted folders working when no browser is open.
        //
        // EVERY crossing has to be covered, not just the one the request
        // happens to name first. A shell command can reach several places at
        // once, and answering from a grant that covers only the first would
        // let the rest through with no card: the grant was given for one
        // folder and would be silently spending itself on another. The card
        // is raised for the first UNCOVERED crossing, so it names the target
        // the user has not already decided about rather than one they have.
        // The hook is the only producer of boundary requests and always sends
        // `crossings`, so an absent list means none rather than "reconstruct
        // it from resolved_path".
        //
        // `grantable` is false for every shell command, and the reason is the
        // load-bearing one: a folder grant says an agent may touch a folder,
        // while approving a shell request says a command may run. Answering
        // the second from the first would let `rm -rf * ; touch <granted>/x`
        // run with nothing shown, retiring a per-command card that already
        // existed. Grants keep working exactly as before for file access.
        const crossings = Array.isArray(data.crossings) ? data.crossings.filter(c => c && c.path) : [];
        const grantable = data.grantable !== false;
        // crossingCovered (lib/workspace/boundary.js) decides this: a
        // crossing the secrets registry names is covered by no stored grant,
        // however broad, so a standing grant over the whole runtime home
        // still cards the credential file that lives inside it.
        const uncovered = grantable ? crossings.filter(c => !crossingCovered(c)) : crossings;
        if (data.boundary && grantable && crossings.length && uncovered.length === 0) {
          console.log(`[Permission] Standing folder grants cover ${crossings.map(c => c.path).join(', ')}: allowed without a card`);
          recordEvent('permission', { conv: convoId || undefined, agent: askedBy, d: { tool: data.tool_name, decision: 'allow' } });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ allow: true, reason: 'standing-folder-grant' }));
          return;
        }

        // A LOW-RISK READ OR A SAVED ANSWER is answered here with no card, from
        // the window's own decision (serverAnswer above), whether or not a
        // window is open. It is never stored or broadcast, so no timeout can
        // later deny it and no routine counts it as refused. Only after the
        // token checks above, so a request whose run has ended is refused as
        // before.
        const answered = serverAnswer(data, requestWorkspace(run, convoId));
        if (answered) {
          console.log(`[Permission] ${answered === 'read-only' ? 'Read-only' : 'Always allowed'}, answered without a card: ${data.tool_name} ${run ? `routine "${run.routine}" run=${run.id}` : `convo=${convoId}`} requestId=${requestId}`);
          recordEvent('permission', { conv: convoId || undefined, agent: askedBy, d: { tool: data.tool_name, decision: 'allow', reason: answered } });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ allow: true, reason: answered }));
          return;
        }
        const chosen = uncovered[0] || null;
        const boundaryPath = data.boundary ? (chosen ? chosen.path : null) : null;
        // A write to the workspace's own answer files. Not a crossing, so it
        // has no `chosen` crossing to take a path from, and it carries its own
        // resolved path instead. Relayed under its own name for the same reason
        // the advisory list is: this object is a whitelist, and a field the
        // hook sends is dropped unless it is named.
        const answerFile = data.answer_file === true;
        const answerFilePath = answerFile ? (data.resolved_path || null) : null;
        // A read of a credential file the workspace holds, the same way.
        const credential = data.credential === true && !data.boundary;
        const credentialPath = credential ? (data.resolved_path || null) : null;
        // A shell startup file's name as the card spells it (`~/.zshrc`): a label, relayed by name.
        const startupFile = typeof data.startup_file === 'string' && data.startup_file ? data.startup_file : null;
        // THE FOLDER THE BUTTON WOULD NAME, from whichever half of the request
        // knows it.
        //
        // A file tool tags its own crossing with the folder holding the file. A
        // shell command has no single crossing to tag, so the hook works one out
        // from all of them and sends it as `grant_dir` on the request instead.
        // Reading only the crossing dropped that on the floor, so the card for a
        // command arrived with no folder and drew no button, which is 68% of
        // boundary cards in real use: the offer existed and was unreachable.
        //
        // It is deliberately NOT copied onto the crossings. `crossingCovered`
        // reads those when deciding whether a STORED grant already covers a
        // request, and a shell request must never be answered that way. This
        // value draws a button; `grantable` decides what a stored grant may
        // answer. Two questions, two fields, and they stay apart.
        const boundaryGrantDir = data.boundary
          ? ((chosen && chosen.grantDir) || data.grant_dir || null)
          : null;

        // Store the pending HTTP response (resolved when user decides)
        deps.pendingPermissionRequests().set(requestId, {
          res,
          conversationId: convoId,
          agentId: askedBy,
          // The run's names, which every card for it carries, here and when
          // it is replayed; the folder it started in stays with the run.
          run: run ? { id: run.id, routine: run.routine, agent: run.agent } : null,
          // Only a routine's card is counted: a conversation's has a person
          // in it, who sees what they refused.
          ...(run ? { countRefusal: refusalCounter(run) } : {}),
          toolName: data.tool_name,
          toolInput: data.tool_input,
          boundary: !!data.boundary,
          answerFile,
          credential,
          startupFile,
          resolvedPath: boundaryPath || answerFilePath || credentialPath,
          grantDir: boundaryGrantDir,
          crossings: data.boundary ? uncovered : [],
          // The helper that asked, kept for the replay.
          ...(helperOf(data)._helper ? { helper: helperOf(data)._helper } : {}),
          timer: setTimeout(() => {
            const pending = deps.pendingPermissionRequests().get(requestId);
            if (pending) {
              deps.pendingPermissionRequests().delete(requestId);
              console.log(`[Permission] Auto-denied (timeout): ${data.tool_name} convo=${convoId} requestId=${requestId}`);
              recordEvent('permission', { conv: convoId, agent: askedBy, d: { tool: data.tool_name, decision: 'timeout' } });
              // Send denied indicator to browser
              deps.safeSend(JSON.stringify({
                type: 'permission_timeout',
                requestId,
                _conversationId: convoId
              }));
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ allow: false, reason: 'timeout' }));
              if (pending.countRefusal) pending.countRefusal();
            }
          }, deps.getPermissionTimeoutMs())
        });

        // Forward to browser as a control_request (existing permission card UI handles this)
        deps.safeSend(JSON.stringify({
          type: 'control_request',
          request_id: requestId,
          request: {
            subtype: 'can_use_tool',
            tool_name: data.tool_name,
            input: data.tool_input || {},
            ...(data.boundary ? { boundary: true, resolved_path: boundaryPath, grant_dir: boundaryGrantDir, crossings: uncovered } : {}),
            ...(answerFile && !data.boundary ? { answer_file: true, resolved_path: answerFilePath, grant_dir: null } : {}),
            ...(credential ? { credential: true, resolved_path: credentialPath, grant_dir: null } : {}),
            ...(startupFile ? { startup_file: startupFile } : {}),
            // A LABEL, RELAYED EXPLICITLY. This object is built from a
            // whitelist, so a field the hook sends is dropped unless it is
            // named here: the advisory list was computed, sent, and discarded,
            // and the card it was meant to word never changed. It is carried
            // under its own name and stays out of every decision path; the
            // router still decides from `crossings` and `grantable` alone.
            ...(Array.isArray(data.advisory_outside_paths) && data.advisory_outside_paths.length
              ? { advisory_outside_paths: data.advisory_outside_paths } : {}),
            // THE CODE-MODE VERDICT, relayed by name for the same reason: the
            // browser draws the card's class, copy and rule key from it. Only
            // a verdict-shaped object passes; anything else is dropped.
            ...(data.code_mode_verdict && typeof data.code_mode_verdict === 'object' && typeof data.code_mode_verdict.verdict === 'string'
              ? { code_mode_verdict: data.code_mode_verdict } : {})
          },
          _conversationId: convoId,
          ...(askedBy ? { _agent: askedBy } : {}),
          ...helperOf(data),
          // The card names the run, the routine and the agent; the folder
          // the run started in stays on the server.
          ...(run ? { _run: { id: run.id, routine: run.routine, agent: run.agent } } : {})
        }));

        // THE ASKER WENT AWAY. The hook holds this connection open for as long
        // as the request waits, so the connection closing before an answer
        // means the process that asked has ended: stopped, crashed, or its run
        // finished. Nothing is left to receive an answer, so the request ends
        // here and every window is told, rather than leaving a card that
        // accepts a click until the timeout.
        res.on('close', () => {
          const pending = deps.pendingPermissionRequests().get(requestId);
          if (!pending || pending.res !== res || res.writableEnded) return;
          clearTimeout(pending.timer);
          deps.pendingPermissionRequests().delete(requestId);
          console.log(`[Permission] Ended (asker gone): ${data.tool_name} convo=${convoId} requestId=${requestId}`);
          deps.safeSend(JSON.stringify({ type: 'permission_ended', requestId, reason: 'ended', _conversationId: convoId }));
        });

        console.log(`[Permission] Hook request: ${data.tool_name} convo=${convoId} requestId=${requestId}`);
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid request' }));
      }
    });

  } else if (/^\/[\w-]+\.m?js$/.test(req.url)) {
    // Top-level client modules under public/ (code-language.js, markers.js,
    // and future extracted modules). The pattern allows no slashes and no
    // dots outside the extension, so traversal cannot be expressed; the
    // realpath prefix check guards anything that somehow gets past it.
    // Regression note: code-language.js shipped in 0.10.0 with a script tag
    // but no route, so browsers 404ed it and a defensive fallback in app.js
    // silently masked the loss. The index-html-to-route test pins every
    // script tag to a live route now.
    const publicRoot = path.resolve(ROOT_DIR, 'public');
    const filePath = path.resolve(publicRoot, req.url.slice(1));
    if (filePath.startsWith(publicRoot + path.sep) && fs.existsSync(filePath)) {
      res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-cache, no-store, must-revalidate' });
      res.end(fs.readFileSync(filePath));
    } else {
      res.writeHead(404);
      res.end('Not found');
    }
  } else if (/^\/(editor|styles|vendor|viewers|views)\/[\w./-]+\.(m?js|css|woff2)$/.test(req.url)) {
    // Static JS/MJS/CSS files for the Tiptap editor module, its vendor bundle,
    // vendored assets (e.g. highlight.js), the file-type registry, the
    // extracted view modules under /views/, and the stylesheets under
    // /styles/, plus the vendored typeface. Path is constrained to
    // /editor/..., /styles/..., /vendor/..., /viewers/... and /views/... under
    // public/, with only .js/.mjs/.css/.woff2 extensions and only
    // word chars + dot/slash/hyphen in the path. The realpath check below blocks
    // any directory traversal that somehow gets past the regex.
    const publicRoot = path.resolve(ROOT_DIR, 'public');
    const filePath = path.resolve(publicRoot, req.url.slice(1));
    if (filePath.startsWith(publicRoot + path.sep) && fs.existsSync(filePath)) {
      const contentType = filePath.endsWith('.css') ? 'text/css'
        : filePath.endsWith('.woff2') ? 'font/woff2'
        : 'application/javascript';
      res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache, no-store, must-revalidate' });
      res.end(fs.readFileSync(filePath));
    } else {
      res.writeHead(404);
      res.end('Not found');
    }
  } else {
    res.writeHead(404);
    res.end('Not found');
  }
}

// A STORED FILE IS SERVED ONLY AS ITS RECORD DESCRIBES IT. A path whose first
// two segments under the workspace are `.rundock` and `attachments`, in any
// case, is a stored-file request however it was let in, and its answer comes
// from the record check alone: the bytes that check read in its one open, or
// 404. A read by path would serve whatever is there when the image loads: a
// link at the name or on the way, a file rewritten or grown since it was
// sent, a file the record doesn't list.
const sameSegment = (segment, name) => typeof segment === 'string' && segment.toLowerCase() === name;

// The path's segments under the workspace when it is a stored-file request,
// otherwise null.
function storedFileSegments(fullPath) {
  const segments = path.relative(getWorkspace(), fullPath).split(path.sep);
  return sameSegment(segments[0], '.rundock') && sameSegment(segments[1], 'attachments') ? segments : null;
}

// Only `.rundock/attachments/<id>/<stored name>`, an image or a PDF, inside
// by the route's own check, and present with the type its name gives. A
// record check that throws is answered as one the file fails: 404, with
// nothing about why in the body, and a log line that names only the kind of
// request.
function serveStoredFile(res, segments, inside) {
  const [, , id, file] = segments;
  const name = segments.length === 4 && store.ID_PATTERN.test(id) ? store.STORED_NAME.exec(file) : null;
  const mime = name && BINARY_FILE_TYPES['.' + name[1]];
  let answer = null;
  try {
    answer = mime && inside ? store.readRecordedFile(getWorkspace(), id, file, { keep: true }) : null;
  } catch (e) {
    console.warn(`[Workspace file] A stored-file request was answered 404: its record check failed (${e && typeof e.code === 'string' ? e.code : 'no code'}).`);
  }
  if (answer && answer.state === 'present' && answer.described.type === name[1]) {
    res.writeHead(200, { 'Content-Type': mime, 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline', 'Cache-Control': 'no-cache, no-store, must-revalidate' });
    res.end(answer.bytes);
    return;
  }
  res.writeHead(404);
  res.end('File not found');
}

// AN AGENT CALL IS ANSWERED BY THE LEAD'S MESSAGE it belongs to
// (lib/delegation/helpers.js), before any folder grant or saved rule could
// answer it, so a yes given to some other request never starts a teammate.
// A routine's own calls start, as they always have: there is nobody to ask.
function answerAgentCall(res, data, { convoId, askedBy, run }) {
  const reply = (answer) => {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(answer));
  };
  if (run) { reply({ allow: true, reason: 'routine' }); return; }
  helpers.answerAgentRequest({ convoId, askedBy, data }).then(reply, (e) => {
    console.error(`[Permission] Could not answer an Agent call: ${e && e.message}`);
    reply({ allow: false });
  });
}

// A request from inside a helper names the helper, so the card can say who
// asked. Only string fields pass, and only while helpers are on.
function helperOf(data) {
  if (!helpers.HELPERS_ENABLED || typeof data.agent_id !== 'string') return {};
  return { _helper: { agentId: data.agent_id, agentType: typeof data.agent_type === 'string' ? data.agent_type : null } };
}

module.exports = {
  PAGE_FRAME_POLICY, isOpenRoute,
  graphResolutionStats, wireHttpRouterDeps, handleHttpRequest, settleRunCards };
