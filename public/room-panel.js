'use strict';
// The panel under a lead's message while its teammates and helpers work, one
// per batch: a title saying who started what, a line saying how fast the
// plan's allowance goes, and a row for each with who it is, its task, what it
// is doing now and Stop. And the note under the composer while only helpers
// work. Same UMD pattern as markers.js: a classic script in the browser,
// required in Node.
//
// Everything a helper or agent wrote (a task, a step, a file name, a nickname,
// a role) is drawn with textContent, never markup. A finished row's file is a
// link only while treePathOf finds it in the workspace's tree, asked again at
// click time, and it opens through openWorkspaceFilePath.
//
// Reached at call time: activeConversation, agents, getConvoState, ws,
// treePathOf, openWorkspaceFilePath, RundockRoomWords and RundockChatMarkup.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RundockRoomPanel = factory();
}(typeof self !== 'undefined' ? self : this, function () {

  const SVG_NS = 'http://www.w3.org/2000/svg';
  // Conversation id to { batches }: each batch's lead, its rows, its most at
  // once, whoever else ran beside it, and its panel once drawn.
  const rooms = new Map();

  const words = () => RundockRoomWords;
  const unfinished = (row) => !row.capped && (row.state === 'running' || row.state === 'waiting');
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
    const room = rooms.get(convoId) || { batches: new Map() };
    rooms.set(convoId, room);
    const rows = Array.isArray(msg.helpers) ? msg.helpers : [];
    const groups = new Map();
    for (const row of rows) groups.set(row.batch || row.toolUseId, (groups.get(row.batch || row.toolUseId) || []).concat(row));
    const fresh = new Set();
    for (const [key, list] of groups) {
      if (room.batches.has(key)) continue;
      fresh.add(key);
      // Live, the lead message in the thread as its first row arrives is
      // recorded, on screen or not; a reloaded row has no such record.
      const anchor = msg.type === 'helpers_changed' ? anchorNow(convoId) : null;
      room.batches.set(key, { lead: list[0].lead || msg.agentId || null, rows: [], most: 0, others: new Map(), el: null, anchor });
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
    const room = rooms.get(convoId);
    const messages = document.getElementById('messages');
    if (room && messages && typeof activeConversation !== 'undefined' && activeConversation && activeConversation.id === convoId) {
      for (const [key, batch] of room.batches) {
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
    const panel = el('div', 'room-panel');
    panel.setAttribute('data-batch', key);
    const streaming = getConvoState(convoId).currentStreamingMsg;
    let at = (anchor && recordedAt(convoId, messages, anchor))
      || (streaming && streaming.parentNode === messages ? streaming : agentEls(messages).pop());
    while (at && at.nextElementSibling && at.nextElementSibling.classList.contains('room-panel')) at = at.nextElementSibling;
    if (at) at.after(panel);
    else messages.appendChild(panel);
    const head = el('div', 'room-head');
    head.append(el('span', 'room-title'));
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
    if (rows.some(unfinished) && !stopAll) head.append(button('room-stop-all', 'Stop all', () => send({ type: 'cancel', conversationId: convoId })));
    if (!rows.some(unfinished) && stopAll) stopAll.remove();
    const others = W.names(lead, [...batch.others.values()]);
    setText(panel.querySelector('.room-rate'), W.rateLine(lead, rows.filter((r) => !r.capped).map((r) => member(r, batch.lead)), batch.most + 1, others));
    const notice = panel.querySelector('.room-notice');
    setText(notice, rows.some((r) => r.firstBatch) ? W.codexNotice(lead, rows.length) : '');
    notice.hidden = !notice.textContent;
    // A row is drawn again only when something in it changed, so a step that
    // changes is read once.
    const box = panel.querySelector('.room-rows');
    const labels = labelsOf(rows);
    const old = [...box.children];
    rows.forEach((row, i) => {
      const drawn = rowEl(convoId, row, labels[i]);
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

  function rowEl(convoId, row, label) {
    const box = el('div', 'room-row');
    box.setAttribute('data-state', row.capped ? 'capped' : String(row.state));
    const who = el('span', 'room-who');
    who.append(row.kind === 'teammate' ? avatar(row.agent) : bolt(), el('span', 'room-name', label));
    if (row.kind === 'codex' && row.role) who.append(el('span', 'room-role', String(row.role)));
    box.append(who);
    if (row.kind !== 'codex') box.append(el('div', 'room-task', String(row.task || '')));
    box.append(stateEl(row));
    if (unfinished(row)) {
      const stop = button('room-stop', 'Stop', () => send({ type: 'stop_helper', conversationId: convoId, toolUseId: row.toolUseId }));
      stop.setAttribute('aria-label', words().stopLabel(label));
      box.append(stop);
    }
    return box;
  }

  // "Done: <name>", the name a link while the tree has the file.
  function stateEl(row) {
    const W = words();
    const state = el('div', 'room-state', W.stateWords(row));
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

  // While a row runs and the lead isn't replying, who still works and where a
  // message goes.
  function note(convoId) {
    if (typeof activeConversation === 'undefined' || !activeConversation || activeConversation.id !== convoId) return;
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

  return { changed, draw, note, bolt, avatar, running, people };
}));
