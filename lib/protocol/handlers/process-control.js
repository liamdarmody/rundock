'use strict';
// WS handlers: permission decisions from the browser and user-initiated
// cancel. Extracted verbatim from server.js. The pending-permission map and
// live process map are root-owned identities on ctx; boundary grants,
// signals, and the process-tree kill are lib-owned direct requires. The
// kill-window MACHINE (transitions, scheduled kills) stays in the root:
// cancel kills immediately and marks entries itself, it never opens a
// transition window.
const { addBoundaryGrant } = require('../../workspace/boundary.js');
const { readWorkingFolders, writeWorkingFolders, normalizeOne } = require('../../workspace/working-folders.js');
const { reconcileSandboxForMode, sandboxShapeFor } = require('../../workspace/scaffold.js');
const { getWorkspace } = require('../../config.js');
const { recordEvent } = require('../../signals.js');
const { killProcessTree } = require('../../runtime/claude.js');
const { allowAnswerFileChange } = require('../../workspace/answer-file-guard.js');
const { SHELL_TOOLS } = require('../../../scripts/permission-hook.js');
const sandboxGrants = require('../../runtime/sandbox-grants.js');
const helpers = require('../../delegation/helpers.js');

// A CHANGE ALLOWED ON THE HOOK'S CARD IS NOT ASKED ABOUT AGAIN. The
// detect-and-restore guard would otherwise put the write back and raise a
// second card about it. Each answer file the card named is marked for the
// conversation (lib/workspace/answer-file-guard.js allowAnswerFileChange),
// with the content the card showed: a Write's content, or an Edit worked out
// against the file as it stands now, and a MultiEdit the same way with each
// edit applied in turn to what the one before it left. A shell command names
// no content, so its mark covers the path. A file tool whose result cannot be
// worked out is not marked, and its change is asked about again as before.
function applyEdit(current, ti) {
  if (!ti || typeof ti.old_string !== 'string' || !ti.old_string || typeof ti.new_string !== 'string') return undefined;
  if (!current.includes(ti.old_string)) return undefined;
  return ti.replace_all === true ? current.split(ti.old_string).join(ti.new_string) : current.replace(ti.old_string, () => ti.new_string);
}
function contentAllowed(toolName, ti, file) {
  if (toolName === 'Write') return typeof ti.content === 'string' ? ti.content : undefined;
  const edits = toolName === 'Edit' ? [ti] : (toolName === 'MultiEdit' && Array.isArray(ti.edits) && ti.edits.length ? ti.edits : null);
  if (!edits) return undefined;
  let current;
  try { current = require('node:fs').readFileSync(file, 'utf-8'); } catch (e) { return undefined; }
  for (const edit of edits) {
    current = applyEdit(current, edit);
    if (current === undefined) return undefined;
  }
  return current;
}
function markAllowedAnswerFiles(pending) {
  const convoId = pending.conversationId;
  if (!convoId) return;
  const files = new Set();
  if (pending.answerFile && pending.resolvedPath) files.add(pending.resolvedPath);
  for (const c of pending.crossings || []) if (c && c.answerFile && c.path) files.add(c.path);
  const shell = SHELL_TOOLS.has(pending.toolName);
  for (const file of files) {
    const content = shell ? null : contentAllowed(pending.toolName, pending.toolInput || {}, file);
    if (content !== undefined) allowAnswerFileChange(file, { convoId, content });
  }
}

// The durable half of "Always allow this folder": the folder joins the Working
// folders, which is where a person goes to see or revoke it, and which is what
// the permission card's own hint already tells them to use.
//
// GOES THROUGH THE SAME DOOR THE SETTINGS PANE USES, deliberately: one
// normalisation, one store, one sandbox reconcile, one broadcast. A second
// writer with its own spelling of any of those is how the two lists drift into
// disagreeing about what a person chose.
//
// WHEN IT TAKES EFFECT. The stored list is read at every agent spawn, so the
// folder covers shell commands from the next spawn rather than mid-command. The
// boundary grant stored beside it is consulted server-side at decision time and
// covers file access immediately, so nothing regresses in the meantime.
//
// Already-named folders are left alone rather than appended twice: approving a
// folder twice is an ordinary thing to do and must not grow the list.
function adoptWorkingFolder(ctx, dir) {
  const normalized = normalizeOne(dir);
  if (!normalized) return;
  const existing = readWorkingFolders();
  if (existing.some(d => d === normalized)) return;
  const folders = writeWorkingFolders([...existing, normalized]);
  // The operating system is told in a file, the hook at every spawn. Warned
  // rather than raised: the list is stored and in effect for the next spawn
  // either way, and the next workspace open reconciles the block again.
  try {
    const ws = getWorkspace();
    if (ws) reconcileSandboxForMode(ws, sandboxShapeFor(ws), process.platform);
  } catch (e) {
    console.warn(`  Working folder added, but the sandbox was not updated: ${e.message}`);
  }
  console.log(`[Permission] Standing folder grant added for this workspace: ${normalized}`);
  // So the Settings pane shows it without a reload, in every open window.
  if (ctx && typeof ctx.broadcast === 'function') {
    ctx.broadcast(JSON.stringify({
      type: 'working_folders',
      folders: folders.map(d => ({ path: d, missing: !require('node:fs').existsSync(d) })),
      rejected: [],
      home: require('node:os').homedir(),
    }));
  }
}

// Permission response: user approved/denied a tool in the browser UI.
// Resolves the pending HTTP long-poll from the PreToolUse hook script.
function handlePermissionResponse(ctx, ws, msg) {
  const pending = ctx.pendingPermissions.get(msg.requestId);
  if (pending) {
    clearTimeout(pending.timer);
    ctx.pendingPermissions.delete(msg.requestId);
    // THE ANSWER, READ ONCE. Only `true` approves: anything else, the string
    // "true" included, refuses. This one value answers the hook and is the
    // one every line below logs, records and announces, so the agent can
    // never be let through on an answer recorded as a refusal, or the reverse.
    const allow = msg.allow === true;
    // "Always allow this folder": the user chose a standing grant along
    // with the approval. Folder-level, this workspace only.
    //
    // BOTH STORES, because they cover different things and the button's promise
    // needs both. Reported from the field: a person approved a folder, watched
    // the very next command raise a card for a path inside it, and then went
    // looking for the folder in Settings and could not find it.
    //
    // A boundary grant is consulted server-side at decision time, so it takes
    // effect instantly, but it is never consulted for a SHELL command (see the
    // grantable note in http-router.js: a folder grant says an agent may touch
    // a folder, approving a command says that command may run, and the second
    // cannot be inferred from the first). A working folder is handed to the
    // runtime at spawn, so it covers the shell too, and it is the thing the
    // Settings list shows and the card's own hint points people at.
    //
    // Storing only the grant meant the button quietly did the weaker half of
    // what its label said, and left no trace anywhere a person could look.
    if (allow && msg.grantDir) {
      addBoundaryGrant(msg.grantDir);
      try { adoptWorkingFolder(ctx, msg.grantDir); } catch (e) {
        // The grant is already stored and already in effect for file access.
        // Losing the durable half is worth a warning, never the approval the
        // person just gave.
        console.warn(`[Permission] Folder approved, but not added to Working folders: ${e.message}`);
      }
    }
    const card = allow && msg.card === true;
    if (pending.res) {
      // Marked before the hook hears the answer, so the write it lets run can
      // never be checked before its mark is there.
      if (card) { try { markAllowedAnswerFiles(pending); } catch (e) { console.warn(`[Permission] Could not mark the allowed change: ${e.message}`); } }
      // A person approved a card for a command outside the sandbox: one use of
      // that exact command, for the conversation and agent the card was filed
      // for, which the hook's PermissionRequest answer spends (see
      // lib/runtime/sandbox-grants.js). Never for a routine's card. Recorded
      // before the hook hears the answer, so its ask can never come first.
      if (card && !pending.run) {
        try {
          sandboxGrants.recordGrant({ conversationId: pending.conversationId, agentId: pending.agentId, toolName: pending.toolName, toolInput: pending.toolInput });
        } catch (e) { console.warn(`[Permission] Could not record the approval: ${e.message}`); }
      }
      // Hook-originated request: answer the held HTTP response.
      pending.res.writeHead(200, { 'Content-Type': 'application/json' });
      // `card` says a person answered a card, as opposed to the window
      // allowing by a rule without showing one; the agent is told only of
      // the first (scripts/refusal-notice.js approvalNotice).
      pending.res.end(JSON.stringify(card ? { allow: true, card: true } : { allow }));
      // A routine's card refused is counted on its run, once, after the answer
      // is sent (refusalCounter in lib/http-router.js); it cannot throw.
      if (!allow && pending.countRefusal) pending.countRefusal();
    } else if (pending.onDecision) {
      // Server-originated request (e.g. Codex write markers): callback.
      try { pending.onDecision(allow, 'user', { card }); } catch (e) { console.error('[Permission] onDecision threw:', e); }
    }
    console.log(`[Permission] convo=${msg.conversationId} requestId=${msg.requestId} decision=${allow ? 'allow' : 'deny'}`);
    // Recorded against the agent the server filed the card for, never one
    // the window's message names.
    recordEvent('permission', { conv: msg.conversationId, agent: pending.agentId, d: { tool: pending.toolName, decision: allow ? 'allow' : 'deny' } });
    // Every window is told, not only the one that answered, so a second
    // window holding the same card settles it instead of offering an answer
    // to a question that has already been answered.
    ctx.broadcast(JSON.stringify({ type: 'permission_ended', requestId: msg.requestId, reason: 'answered', allow, _conversationId: pending.conversationId || '' }));
  } else {
    console.warn(`[Permission] No pending request for requestId=${msg.requestId} (expired or already resolved)`);
    // The card that was clicked is for a request nothing is waiting on. Said
    // back to the window that clicked, so the card shows it was too late
    // rather than appearing to have done something.
    try { ws.send(JSON.stringify({ type: 'permission_ended', requestId: msg.requestId, reason: 'not-pending' })); } catch (e) {}
  }
}

// ── CANCEL: User interrupts a running agent ────────────
function handleCancel(ctx, ws, msg) {
  const convoId = msg.conversationId;
  const entry = ctx.processes.get(convoId);
  if (!entry || entry.exited) {
    console.log(`[Cancel] convo=${convoId} no active process to cancel`);
  } else if (entry.idle && !(entry.teamCards && entry.teamCards.open > 0)) {
    // Idle, unless Doc's hand-back waits on its cards: a cancel then refuses them below.
    console.log(`[Cancel] convo=${convoId} process is idle, nothing to cancel`);
  } else {
    const ends = msg.all === true && helpers.HELPERS_ENABLED ? 'all' : helpers.replyStop(convoId, entry);
    if (ends === 'nothing') return;
    if (ends === 'reply') { stopReply(ctx, ws, msg, entry); return; }
    // A click made on the reply's Stop never ends more than the reply.
    if (ends === 'all' && msg.reply === true && msg.all !== true) { helpers.tellRows(convoId, entry); return; }
    console.log(`[Cancel] convo=${convoId} proc=${entry.processId} agent=${entry.agentId} killing`);

    // Stop all: the lead's helpers end as the person's before anything else does.
    if (ends === 'all') helpers.leadClosed(convoId, entry.process, { byPerson: true });

    refusePending(ctx, convoId);

    // Mark as cancelled so delegation close handlers skip parent restoration
    entry.cancelled = true;
    entry.exited = true;
    // A Claude Code turn's heartbeat stops with it, not at the next tick.
    if (entry.stopTurnKeepalive) entry.stopTurnKeepalive();

    // Send cancelled event before kill so client gets it before the done event
    ctx.broadcast(JSON.stringify(cancelledMessage(convoId, entry)));

    // Stop the active work. Runtime-aware: Codex entries interrupt
    // their turn on the SHARED app-server (never kill it on a
    // conversation cancel); Claude entries kill their child process.
    if (entry.interrupt) {
      entry.interrupt();
    } else {
      try { killProcessTree(entry.process, 'SIGTERM'); } catch (e) {}
      // Safety net: SIGKILL after 2 seconds
      setTimeout(() => {
        try { killProcessTree(entry.process, 'SIGKILL'); } catch (e) {}
      }, 2000);
    }

    // If this is a delegate, also kill every parked ANCESTOR. Walk the
    // full parent chain rather than only orchestratorEntry, which is null
    // for non-intercepted nested WS-delegate chains and would otherwise
    // leak the grandparent orchestrator as a live process.
    if (entry.delegation) {
      const killParked = (e) => {
        if (!e || e.exited) return;
        e.exited = true;
        e.cancelled = true;
        if (e.interrupt) {
          e.interrupt();
        } else if (e.process) {
          try { killProcessTree(e.process, 'SIGTERM'); } catch (err) {}
          setTimeout(() => { try { killProcessTree(e.process, 'SIGKILL'); } catch (err) {} }, 2000);
        }
        console.log(`[Cancel] convo=${convoId} also killed parked ancestor agent=${e.agentId}`);
      };
      const seen = new Set([entry]);
      let d = entry.delegation;
      let depth = 0;
      while (d && depth++ < 50) {
        if (d.orchestratorEntry && !seen.has(d.orchestratorEntry)) {
          seen.add(d.orchestratorEntry);
          killParked(d.orchestratorEntry);
        }
        const parent = d.originalEntry;
        if (!parent || seen.has(parent)) break;
        seen.add(parent);
        killParked(parent);
        d = parent.delegation;
      }
    }

    // Clean up from the map immediately (close handler will also try but we guard with exited flag)
    ctx.processes.delete(convoId);

    // Send done so client unblocks
    ctx.broadcast(JSON.stringify({
      type: 'system', subtype: 'done', code: null,
      _conversationId: convoId, _processId: entry.processId, _agent: entry.agentId
    }));
  }
}

// A cancel withdraws the conversation's pending permission requests: every
// one, or with the reply alone stopped, all but the ones a helper asked.
function refusePending(ctx, convoId, { keepHelpers = false } = {}) {
  for (const [reqId, pending] of ctx.pendingPermissions) {
    if (pending.conversationId === convoId && !(keepHelpers && pending.helper)) {
      clearTimeout(pending.timer);
      ctx.pendingPermissions.delete(reqId);
      ctx.broadcast(JSON.stringify({ type: 'permission_ended', requestId: reqId, reason: 'cancelled', _conversationId: convoId }));
      try {
        if (pending.res) {
          pending.res.writeHead(200, { 'Content-Type': 'application/json' });
          pending.res.end(JSON.stringify({ allow: false, reason: 'cancelled' }));
        } else if (pending.onDecision) {
          pending.onDecision(false, 'cancelled');
        }
      } catch (e) {}
    }
  }
}

function cancelledMessage(convoId, entry) {
  return {
    type: 'system', subtype: 'cancelled',
    _conversationId: convoId, _processId: entry.processId, _agent: entry.agentId,
    _toolCalls: entry.toolCalls || [], _turnStartTime: entry.turnStartTime || null,
    ...(Number.isFinite(entry.turnStartTime) ? { duration_ms: Date.now() - entry.turnStartTime } : {})
  };
}

// The lead's reply ends and its helpers run on: one control line to its
// process, which is never killed, and its held result follows as any does.
// An interrupt that errors or isn't answered stops everyone instead.
function stopReply(ctx, ws, msg, entry) {
  const convoId = msg.conversationId;
  if (entry.stoppingReply) return;
  entry.stoppingReply = true;
  helpers.interruptWritten(convoId);
  entry.process.stdin.write(helpers.controlLine(entry.process, { subtype: 'interrupt' }, (how) => {
    entry.stoppingReply = false;
    if (ctx.processes.get(convoId) !== entry || entry.exited) return;
    if (how !== 'success') { handleCancel(ctx, ws, { ...msg, all: true }); return; }
    refusePending(ctx, convoId, { keepHelpers: true });
    ctx.broadcast(JSON.stringify({ ...cancelledMessage(convoId, entry), replyOnly: true }));
  }));
}

// ── STOP ONE HELPER: the row's own Stop ────────────────
// The page names a conversation and a row. Only a row of the conversation's
// own run, under the lead that is running now, is stopped; anything else the
// page sends is ignored.
function handleStopHelper(ctx, ws, msg) {
  if (!helpers.HELPERS_ENABLED) return;
  const entry = ctx.processes.get(msg.conversationId);
  if (entry && !entry.exited) helpers.stopHelper(msg.conversationId, msg.toolUseId, entry);
}

module.exports = { handlePermissionResponse, handleCancel, handleStopHelper };
