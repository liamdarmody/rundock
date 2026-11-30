'use strict';
// The panel under a lead's message while its teammates and helpers work, one
// per batch: a title saying who started what, a line saying how fast the
// plan's allowance goes, and a row for each with who it is, its task, what it
// is doing now and Stop. And the note under the composer while only helpers
// work, and the composer's own Stop while any of them runs or waits. Same UMD
// pattern as markers.js: a classic script in the browser, required in Node.
//
// Everything a helper or agent wrote (a task, a step, a file name, a nickname,
// a role, a report) is drawn with textContent, never markup. A finished row's
// file is a link only while treePathOf finds it in the workspace's tree, asked
// again at click time, and it opens through openWorkspaceFilePath. Once every
// row has ended the panel folds to one line, opened with Show, and each
// finished row has Details: what its helper reported, how long it worked and
// the tokens its runtime counted.
//
// Reached at call time: activeConversation, agents, getConvoState, ws,
// treePathOf, openWorkspaceFilePath, turnWorkedLabel, groupThousands,
// RundockRoomWords and RundockChatMarkup.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RundockRoomPanel = factory();
}(typeof self !== 'undefined' ? self : this, function () {

  const SVG_NS = 'http://www.w3.org/2000/svg';
  // Conversation id to { batches, replyStop, asked }: each batch's lead, its
  // rows, its most at once, whoever else ran beside it, and its panel once
  // drawn; whether the lead's reply can be stopped by itself; and the rows
  // whose Stop was clicked and not listed since.
  const rooms = new Map();
  function roomOf(convoId) {
    if (!rooms.has(convoId)) rooms.set(convoId, { batches: new Map(), replyStop: false, asked: new Set() });
    return rooms.get(convoId);
  }

  const words = () => RundockRoomWords;
  const byPerson = (row) => row.state === 'killed' && row.stoppedBy === 'person';
  const unfinished = (row) => !row.capped && (row.state === 'running' || row.state === 'waiting');
  const ended = (row) => ['completed', 'failed', 'killed'].includes(row.state);
  const counted = (n) => Number.isSafeInteger(n) && n >= 0;
  const reported = (row) => typeof row.report === 'string' && row.report !== '';
  const hasTokens = (row) => counted(row.tokens) && row.tokens > 0;
  // A finished row has Details when it ran and left something to show.
  const hasDetails = (row) => ended(row) && !row.capped && (reported(row) || counted(row.durationMs) || hasTokens(row));
  const agentOf = (id) => (typeof agents !== 'undefined' ? agents : []).find((a) => a && a.id === id) || null;
  const nameOf = (id) => (agentOf(id) ? agentOf(id).displayName : String(id || ''));
  // A row as the words name it: a teammate by name, any other helper as its
  // batch's lead's.
  const member = (row, lead) => ({ name: row.kind === 'teammate' ? nameOf(row.agent) : null, lead: nameOf(lead) });
  const batchOf = (room, row) => room.batches.get(row.batch || row.toolUseId);
  // Each running row of the conversation, named under its own batch's lead.
  const runningIn = (room) => [...room.batches.values()].flatMap((b) => b.rows.filter((r) => r.state === 'running').map((r) => member(r, b.lead)));
  const send = (msg) => { if (typeof ws !== 'undefined' && ws) ws.send(JSON.stringify(msg)); };
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(className, text, onclick) {
    const b = el('button', className, text);
    b.type = 'button';
    b.onclick = onclick;
    return b;
  }

  // A fixed icon drawn as stroked shapes: constant markup that holds no value
  // from a message.
  function icon(className, shapes, size) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    const attributes = { class: className, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', ...(size ? { width: size, height: size } : {}) };
    for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, value);
    for (const [tag, shape] of shapes) {
      const node = document.createElementNS(SVG_NS, tag);
      for (const [key, value] of Object.entries(shape)) node.setAttribute(key, value);
      svg.appendChild(node);
    }
    return svg;
  }
  // The helper icon: a bolt, for every helper outside the team.
  const bolt = () => icon('room-bolt', [['path', { d: 'M13 2 3 14h9l-1 8 10-12h-9l1-8z' }]]);
  // The clock before the words of a row waiting for a slot.
  const clock = () => icon('room-clock', [['circle', { cx: '12', cy: '12', r: '10' }], ['polyline', { points: '12 6 12 12 16 14' }]]);
  // The people icon heading the Allow card, in place of the risk icon.
  const people = () => icon('permission-icon room-people', [['path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }],
    ['circle', { cx: '9', cy: '7', r: '4' }], ['path', { d: 'M22 21v-2a4 4 0 0 0-3-3.87' }], ['path', { d: 'M16 3.13a4 4 0 0 1 0 7.75' }]], '16');

  // A teammate's avatar, its glyph drawn by CSS from data-icon.
  function avatar(id) {
    const agent = agentOf(id) || {};
    const span = el('span', 'avatar xs');
    span.style.background = RundockChatMarkup.safeColour(agent.colour);
    span.setAttribute('aria-hidden', 'true');
    span.setAttribute('data-icon', String(agent.icon || '?'));
    return span;
  }

  // A helpers_changed, or a reloaded row of active_processes. Each batch it
  // carries takes its rows and its most at once, which never goes down; a
  // batch it leaves out keeps its finished rows. A batch's lead is set the first
  // time it is seen, from the lead its rows name, and nothing later changes
  // it: the message's own agent can be another lead, or on a reload the
  // agent whose process is active.
  function changed(convoId, msg) {
    const room = roomOf(convoId);
    const rows = Array.isArray(msg.helpers) ? msg.helpers : [];
    room.replyStop = msg.replyStop === true;
    for (const row of rows) room.asked.delete(row.toolUseId);
    const groups = new Map();
    for (const row of rows) groups.set(row.batch || row.toolUseId, (groups.get(row.batch || row.toolUseId) || []).concat(row));
    // A batch drawn from its record is as it ended: live rows change nothing.
    for (const key of groups.keys()) if (room.batches.has(key) && room.batches.get(key).recorded) groups.delete(key);
    const fresh = new Set();
    for (const [key, list] of groups) {
      if (room.batches.has(key)) continue;
      fresh.add(key);
      // Live, the lead message in the thread as its first row arrives is
      // recorded, on screen or not; a reloaded row has no such record.
      const anchor = msg.type === 'helpers_changed' ? anchorNow(convoId) : null;
      room.batches.set(key, { lead: list[0].lead || msg.agentId || null, rows: [], most: 0, others: new Map(), el: null, anchor, shown: false, open: new Set() });
    }
    // Each message lists every row the server holds for the conversation, so
    // a row it leaves out was removed: a lead's close drops its waiting rows
    // and a withdrawn Codex helper goes. One still running or waiting is shown
    // ended, so it has no Stop and counts nowhere as working; one that had
    // finished stays as it was, as after a request ends.
    for (const [key, batch] of room.batches) batch.rows = kept(batch.rows, groups.get(key) || []);
    for (const [key, list] of groups) {
      const batch = room.batches.get(key);
      batch.most = Math.max(batch.most, Number(msg.most && msg.most[key]) || 0);
      // Whoever else runs while this batch runs, named by a batch of one,
      // each under its own batch's lead.
      if (list.some((r) => r.state === 'running')) {
        for (const r of rows) if (!list.includes(r) && r.state === 'running') batch.others.set(r.toolUseId, member(r, batchOf(room, r).lead));
      }
    }
    draw(convoId, fresh);
  }

  // A FINISHED BATCH IN THE CONVERSATION. Once it has folded it is kept in the
  // conversation's messages, directly after the message its panel sits under,
  // so the conversation drawn again in this session draws its fold there. That
  // message is recorded only as the lead's turn ends, so this is asked again
  // whenever one is, and a batch first seen on a reload is under the last one.
  function keepFinished(convoId) {
    const room = rooms.get(convoId);
    for (const [key, batch] of room ? room.batches : []) {
      if (!batch.anchor && agentMessagesOf(convoId).length) batch.anchor = anchorNow(convoId);
      if (batch.anchor) keep(convoId, key, batch);
    }
  }
  const ROW_FIELDS = ['agent', 'kind', 'role', 'task', 'state', 'file', 'report', 'durationMs', 'tokens', 'capped', 'firstBatch'];
  function keep(convoId, key, batch) {
    if (batch.recorded || !batch.rows.length || !batch.rows.every(ended)) return;
    const convo = (typeof conversations !== 'undefined' ? conversations : []).find((c) => c && c.id === convoId);
    if (!convo || !Array.isArray(convo.messages)) return;
    const helpers = {
      batch: key, runtime: batch.rows.some((r) => r.kind === 'codex') ? 'codex' : 'claude', most: batch.most,
      rows: batch.rows.map((r) => ({ ...Object.fromEntries(ROW_FIELDS.map((f) => [f, r[f] === undefined ? null : r[f]])), ...(byPerson(r) ? { stoppedBy: 'person' } : {}) })),
    };
    const held = convo.messages.find((m) => m && m.type === 'helpers' && m.helpers && m.helpers.batch === key);
    if (held) { held.helpers = helpers; return; }
    const said = agentMessagesOf(convoId);
    const { before, next } = batch.anchor;
    const i = before ? said.indexOf(before) : -1;
    if (before && i === -1) return;
    const under = next || !before ? said[i + 1] : before;
    if (!under) return;
    let at = convo.messages.indexOf(under) + 1;
    while (convo.messages[at] && convo.messages[at].type === 'helpers') at += 1;
    // The line under an earlier session's messages stays where it is.
    if (at < (convo._historyCount || 0)) convo._historyCount += 1;
    convo.messages.splice(at, 0, { role: 'system', type: 'helpers', content: '', agentId: batch.lead, helpers, timestamp: new Date().toISOString() });
  }

  // A kept batch, or one history sent, drawn as its folded panel, closed, from
  // its record: the batch already here is drawn again in its place. Only the
  // fields a record holds are read, each of the right type, and a record with
  // no rows draws nothing.
  function recorded(convoId, record, leadId) {
    const rows = record && Array.isArray(record.rows) ? rowsOf(record.rows) : [];
    if (!rows.length) return null;
    const room = roomOf(convoId);
    const key = typeof record.batch === 'string' && record.batch ? record.batch : `record-${++recordSeq}`;
    let batch = room.batches.get(key);
    if (!batch) {
      batch = { lead: leadId || null, rows, most: counted(record.most) ? record.most : 0, others: new Map(), el: null, anchor: null, recorded: true };
      room.batches.set(key, batch);
    }
    if (batch.el) batch.el.remove();
    Object.assign(batch, { shown: false, open: new Set() });
    batch.el = shell(key);
    fill(convoId, batch);
    return batch.el;
  }
  function rowsOf(rows) {
    const str = (v) => (typeof v === 'string' ? v : null);
    const num = (v) => (counted(v) ? v : null);
    return rows.filter((r) => r && typeof r === 'object').map((r) => ({
      agent: str(r.agent) || '', kind: ['teammate', 'builtin', 'codex'].includes(r.kind) ? r.kind : 'builtin', role: str(r.role), task: str(r.task),
      state: ended(r) ? r.state : 'killed', step: null, file: str(r.file), report: str(r.report), durationMs: num(r.durationMs), tokens: num(r.tokens),
      capped: r.capped === true, firstBatch: r.firstBatch === true, ...(byPerson(r) ? { stoppedBy: 'person' } : {}),
    }));
  }
  let recordSeq = 0;

  // The lead message in the thread now: the one still being written, else the
  // last one the conversation recorded. Kept as the agent message before it
  // and whether it is the next one, since the one being written is recorded
  // only once it ends.
  function anchorNow(convoId) {
    const said = agentMessagesOf(convoId);
    return { before: said[said.length - 1] || null, next: !!getConvoState(convoId).streamingRawText };
  }
  function agentMessagesOf(convoId) {
    const convo = (typeof conversations !== 'undefined' ? conversations : []).find((c) => c && c.id === convoId);
    return convo && Array.isArray(convo.messages) ? convo.messages.filter((m) => m && m.role === 'agent') : [];
  }
  const agentEls = (messages) => [...messages.children].filter((n) => n.matches('.msg.msg-agent') && n.id !== 'thinking-indicator');

  // The element of a recorded lead message. A conversation drawn again draws
  // one element per agent message it recorded, in order, then the one still
  // being written, so the message's place among them finds it.
  function recordedAt(convoId, messages, anchor) {
    const said = agentMessagesOf(convoId);
    const before = anchor.before ? said.indexOf(anchor.before) : -1;
    if (anchor.before && before === -1) return null;
    return agentEls(messages)[before + (anchor.next ? 1 : 0)] || null;
  }

  // A batch's rows after a message: each as the message lists it, then any it
  // lists anew; one it leaves out is shown ended if it hadn't finished.
  function kept(before, listed) {
    const byId = new Map(listed.map((r) => [r.toolUseId, r]));
    const rows = before.map((r) => byId.get(r.toolUseId) || (unfinished(r) ? { ...r, state: 'killed' } : r));
    return rows.concat(listed.filter((r) => !before.some((b) => b.toolUseId === r.toolUseId)));
  }

  // Each batch's panel in the conversation on screen, put in place the first
  // time and filled again each time; then the note under the composer.
  // `fresh` holds the batches this message showed first.
  function draw(convoId, fresh) {
    keepFinished(convoId);
    const room = rooms.get(convoId);
    const messages = document.getElementById('messages');
    if (room && messages && typeof activeConversation !== 'undefined' && activeConversation && activeConversation.id === convoId) {
      for (const [key, batch] of room.batches) {
        // A recorded batch is drawn only where its record is.
        if (batch.recorded && !batch.el.isConnected) continue;
        if (!batch.el || !batch.el.isConnected) batch.el = place(convoId, messages, key, fresh && fresh.has(key) ? null : batch.anchor);
        fill(convoId, batch);
      }
    }
    note(convoId);
  }

  // Directly after the lead's message in the thread as the batch's first row
  // arrives, the streaming message or else the last agent message, and after
  // any panel already there. It keeps that place as later messages arrive,
  // and a later draw, once the conversation is opened again, puts it under
  // the message recorded for it. Only a batch with no record, first seen on a
  // reload, goes after the last agent message.
  function place(convoId, messages, key, anchor) {
    const panel = shell(key);
    const streaming = getConvoState(convoId).currentStreamingMsg;
    let at = (anchor && recordedAt(convoId, messages, anchor))
      || (streaming && streaming.parentNode === messages ? streaming : agentEls(messages).pop());
    while (at && at.nextElementSibling && at.nextElementSibling.classList.contains('room-panel')) at = at.nextElementSibling;
    if (at) at.after(panel);
    else messages.appendChild(panel);
    return panel;
  }
  // A panel's parts: the title line, with the fold line and Show beside it
  // for when the batch has finished, then the rate line, the notice and the rows.
  function shell(key) {
    const panel = el('div', 'room-panel');
    panel.setAttribute('data-batch', key);
    const head = el('div', 'room-head');
    const fold = el('span', 'room-fold');
    const show = button('room-show', 'Show');
    fold.hidden = true;
    show.hidden = true;
    head.append(el('span', 'room-title'), fold, show);
    const rows = el('div', 'room-rows');
    rows.setAttribute('aria-live', 'polite');
    panel.append(head, el('div', 'room-rate'), el('div', 'room-notice'), rows);
    return panel;
  }

  // The batch's title, rate line and Codex notice all name the lead that
  // started it.
  function fill(convoId, batch) {
    const W = words();
    const lead = nameOf(batch.lead);
    const { rows, el: panel } = batch;
    const head = panel.querySelector('.room-head');
    setText(head.querySelector('.room-title'), W.title(lead, rows.filter((r) => r.kind === 'teammate').map((r) => nameOf(r.agent)), rows.filter((r) => r.kind !== 'teammate').length));
    const stopAll = head.querySelector('.room-stop-all');
    if (rows.some(unfinished) && !stopAll) head.append(button('room-stop-all', 'Stop all', () => send({ type: 'cancel', conversationId: convoId, all: true })));
    if (!rows.some(unfinished) && stopAll) stopAll.remove();
    const others = W.names(lead, [...batch.others.values()]);
    setText(panel.querySelector('.room-rate'), W.rateLine(lead, rows.filter((r) => !r.capped).map((r) => member(r, batch.lead)), batch.most + 1, others));
    const notice = panel.querySelector('.room-notice');
    setText(notice, rows.some((r) => r.firstBatch) ? W.codexNotice(lead, rows.length) : '');
    const box = panel.querySelector('.room-rows');
    // Once every row has ended the panel is one line, the title's words then
    // how the batch ended, with Show; opened, the rest shows as it last read.
    const folded = rows.length > 0 && rows.every(ended);
    const open = !folded || batch.shown;
    const title = head.querySelector('.room-title');
    const fold = head.querySelector('.room-fold');
    const show = head.querySelector('.room-show');
    title.hidden = folded;
    fold.hidden = !folded;
    show.hidden = !folded;
    setText(fold, folded ? W.foldLine(title.textContent, W.outcome(rows.map((r) => ({ name: r.kind === 'teammate' ? nameOf(r.agent) : null, finished: r.state === 'completed' && !r.capped })))) : '');
    setText(show, batch.shown ? 'Hide' : 'Show');
    show.setAttribute('aria-expanded', String(batch.shown));
    show.onclick = () => { batch.shown = !batch.shown; fill(convoId, batch); };
    panel.querySelector('.room-rate').hidden = !open;
    notice.hidden = !open || !notice.textContent;
    box.hidden = !open;
    // A row is drawn again only when something in it changed, so a step that
    // changes is read once.
    const labels = labelsOf(rows);
    const old = [...box.children];
    rows.forEach((row, i) => {
      const drawn = rowEl(convoId, row, labels[i], batch, i);
      if (old[i] && old[i].outerHTML === drawn.outerHTML) return;
      if (old[i]) old[i].replaceWith(drawn);
      else box.append(drawn);
    });
    for (const extra of old.slice(rows.length)) extra.remove();
  }

  // Who each row is: a teammate by name, a Codex helper by its nickname, any
  // other helper by its label, a repeated label taking its number.
  function labelsOf(rows) {
    const W = words();
    const labels = W.numbered(rows.filter((r) => r.kind === 'builtin').map((r) => W.helperLabel(r.agent)));
    return rows.map((r) => (r.kind === 'teammate' ? nameOf(r.agent) : r.kind === 'builtin' ? labels.shift() : String(r.agent || '')));
  }

  function rowEl(convoId, row, label, batch, at) {
    const box = el('div', 'room-row');
    box.setAttribute('data-state', row.capped ? 'capped' : String(row.state));
    const who = el('span', 'room-who');
    who.append(row.kind === 'teammate' ? avatar(row.agent) : bolt(), el('span', 'room-name', label));
    if (row.kind === 'codex' && row.role) who.append(el('span', 'room-role', String(row.role)));
    box.append(who);
    if (row.kind !== 'codex') box.append(el('div', 'room-task', String(row.task || '')));
    box.append(stateEl(row, label));
    if (row.state === 'running' && row.stopFailed === true) box.setAttribute('data-stop', 'failed');
    if (unfinished(row)) {
      // One click sends one message: the next list with this row in it, which
      // says what came of the stop, makes its Stop ready again.
      const { asked } = roomOf(convoId);
      const stop = button('room-stop', 'Stop', () => {
        if (asked.has(row.toolUseId)) return;
        asked.add(row.toolUseId);
        stop.setAttribute('aria-disabled', 'true');
        send({ type: 'stop_helper', conversationId: convoId, toolUseId: row.toolUseId });
      });
      stop.setAttribute('aria-label', words().stopLabel(label));
      if (asked.has(row.toolUseId)) stop.setAttribute('aria-disabled', 'true');
      box.append(stop);
    }
    if (hasDetails(row)) box.append(...detailsEls(row, label, batch, at));
    return box;
  }

  // Details, which opens in place under its row what the helper reported, how
  // long it worked and the tokens its runtime counted. Whether a row is open
  // is kept with the batch, so a row drawn again stays as it was.
  function detailsEls(row, label, batch, at) {
    const W = words();
    const detail = el('div', 'room-detail');
    // Text only: its Markdown marks, links and markup show as typed.
    if (reported(row)) detail.append(el('div', 'room-report', row.report));
    if (counted(row.durationMs)) detail.append(el('div', 'room-worked', turnWorkedLabel(row.durationMs)));
    if (hasTokens(row)) detail.append(el('div', 'room-tokens', W.tokensLine(row.kind === 'codex' ? 'codex' : 'claude', groupThousands(row.tokens))));
    const details = button('room-details', 'Details', () => {
      if (!batch.open.delete(at)) batch.open.add(at);
      set();
    });
    const set = () => {
      details.setAttribute('aria-expanded', String(batch.open.has(at)));
      detail.hidden = !batch.open.has(at);
    };
    details.setAttribute('aria-label', W.detailsLabel(label));
    set();
    return [details, detail];
  }

  // "Done: <name>", the name a link while the tree has the file.
  function stateEl(row, label) {
    const W = words();
    const state = el('div', 'room-state', W.stateWords(row, label));
    if (row.state === 'waiting' && !row.capped) state.prepend(clock());
    if (row.state !== 'completed' || !row.file || row.capped) return state;
    const name = W.fileName(row.file);
    state.textContent = 'Done: ';
    if (typeof treePathOf !== 'function' || !treePathOf(row.file)) {
      state.append(name);
      return state;
    }
    const link = button('room-file', name, () => {
      const found = treePathOf(row.file);
      if (found && typeof openWorkspaceFilePath === 'function') openWorkspaceFilePath(found);
    });
    state.append(link);
    return state;
  }

  // Whether the composer's Stop stops everyone: while any row runs or waits,
  // unless the lead's reply can be stopped by itself.
  const working = (convoId) => rooms.has(convoId) && [...rooms.get(convoId).batches.values()].some((b) => b.rows.some(unfinished));
  const stopsAll = (convoId) => working(convoId) && !rooms.get(convoId).replyStop;
  // What a click on it is marked as: what it showed, so one made on the
  // reply's Stop is never read as one for everyone.
  const stopMark = (convoId) => (!working(convoId) ? {} : stopsAll(convoId) ? { all: true } : { reply: true });
  // While any row runs or waits the composer's Stop says which it does. The
  // words for everyone are shown in place of its icon.
  function composerStop(convoId) {
    const stop = document.getElementById('send-btn');
    if (!stop) return;
    const says = stop.classList.contains('cancel') && working(convoId);
    const all = says && stopsAll(convoId);
    const shown = stop.querySelector('.send-stop-all');
    stop.classList.toggle('stop-all', all);
    if (all && !shown) {
      stop.append(el('span', 'send-stop-all', words().composerStop(true)));
      // A click on the reply's Stop that stopped nobody is answered by this.
      stop.disabled = false;
      stop.style.opacity = '';
      const status = document.getElementById('thinking-status');
      if (status && status.textContent === 'Cancelling...') status.textContent = '';
    }
    if (!all && shown) shown.remove();
    if (says) stop.setAttribute('aria-label', words().composerStop(all));
    else stop.removeAttribute('aria-label');
  }

  // While a row runs and the lead isn't replying, who still works and where a
  // message goes; and what the composer's Stop does.
  function note(convoId) {
    if (typeof activeConversation === 'undefined' || !activeConversation || activeConversation.id !== convoId) return;
    composerStop(convoId);
    const after = document.getElementById('composer-notice');
    let box = document.getElementById('helpers-note');
    if (!box && after) {
      box = el('div', 'helpers-note');
      box.id = 'helpers-note';
      box.setAttribute('aria-live', 'polite');
      after.after(box);
    }
    if (!box) return;
    const room = rooms.get(convoId);
    const state = getConvoState(convoId);
    const running = room && !state.isProcessing ? runningIn(room) : [];
    const to = nameOf(state.activeAgentId || activeConversation.agentId);
    setText(box, running.length ? words().noteWords(to, to, running) : '');
    box.hidden = !running.length;
  }

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  // Who runs in a conversation now, as a rate line names them.
  function running(convoId) {
    const room = rooms.get(convoId);
    return room ? runningIn(room) : [];
  }

  return { changed, draw, note, stopMark, bolt, avatar, running, people, recorded, keepFinished };
}));
