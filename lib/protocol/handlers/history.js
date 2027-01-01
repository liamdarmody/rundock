'use strict';
// WS handlers: conversation search, the universal palette, and session
// history assembly. Extracted verbatim from server.js. The search engine,
// its reconcile step, the grep fallback, and the session-history parser are
// root-owned (injected via ctx.store); transcripts and conversation records
// are lib-owned. Workspace read at USE time.
const { getWorkspace } = require('../../config.js');
const { readConversations } = require('../../store/persistence.js');
const { loadTranscript, stripToolSummaryPrefix } = require('../../store/transcripts.js');
const { isRundockPrompt, isRundockReply, shownReply } = require('../../delegation/rundock-lines.js');
const helpers = require('../../delegation/helpers.js');
const store = require('../../attachments/store.js');
const { splitAttachmentLines } = require('../../../public/attachment-lines.js');

// ── CONVERSATION SEARCH: search titles and transcript content ──
function handleSearchConversations(ctx, ws, msg) {
  // Conversation-only search. No in-repo client sends this today
  // (the palette's search_universal replaced the sidebar search field);
  // retained deliberately as a stable WS surface for stale cached
  // clients and a possible sidebar-search reinstatement, and kept
  // honest by the integration suite. Results carry the conversation
  // entry plus matchType/snippet, extended with sessionId/seq anchors
  // on content hits. Grep fallback covers runtimes without node:sqlite.
  (async () => {
    const query = (msg.query || '').toLowerCase().trim();
    if (!getWorkspace() || !query) {
      ws.send(JSON.stringify({ type: 'search_results', results: [], query: msg.query }));
      return;
    }
    const convos = readConversations();
    // First pass: title matches (instant)
    const titleMatches = convos.filter(c => (c.title || '').toLowerCase().includes(query)).map(c => ({ ...c, matchType: 'title' }));
    // Second pass: content matches (FTS index, or the legacy jsonl grep)
    let contentResults = [];
    const engine = ctx.store.ensureSearchEngine();
    if (engine) {
      try {
        ctx.store.reconcileSearchBeforeQuery();
        const byId = new Map(convos.map(c => [c.id, c]));
        // prefix keeps mid-word typing states matching, on par with
        // the old substring grep ("discoun" must find "discount").
        contentResults = engine.searchMessages(msg.query, { limit: 50, prefix: true })
          .filter(h => byId.has(h.conversationId))
          .map(h => ({
            ...byId.get(h.conversationId), matchType: 'content', snippet: h.snippet,
            sessionId: h.sessionId, seq: h.seq, matchCount: h.matchCount,
          }));
      } catch (e) {
        console.warn('[Search] FTS query failed, using grep fallback:', e.message);
        contentResults = await ctx.store.grepSearchTranscripts(msg.query, convos);
      }
    } else {
      contentResults = await ctx.store.grepSearchTranscripts(msg.query, convos);
    }
    // Merge: title matches first, then content-only matches (no duplicates)
    const titleIds = new Set(titleMatches.map(c => c.id));
    const merged = [...titleMatches, ...contentResults.filter(c => !titleIds.has(c.id))];
    ws.send(JSON.stringify({ type: 'search_results', results: merged.slice(0, 50), query: msg.query }));
  })().catch(err => {
    console.warn('[Search] Error:', err.message);
    ws.send(JSON.stringify({ type: 'search_results', results: [], query: msg.query }));
  });
}

function handleSearchUniversal(ctx, ws, msg) {
  // Cmd+K universal palette: one query across files,
  // conversations, agents, and skills, grouped by type.
  ctx.store.runUniversalSearch(msg).then(({ groups, recent }) => {
    ws.send(JSON.stringify({ type: 'search_universal_results', query: (msg.query || '').trim(), reqId: msg.reqId, groups, recent }));
  }).catch(err => {
    // Defensive backstop: each corpus inside runUniversalSearch catches
    // its own failures (degrading to partial results), so a rejection
    // here is unexpected. `error: true` lets the client distinguish a
    // genuine failure from a query with no hits.
    console.warn('[Search] universal error:', err && err.message ? err.message : err);
    ws.send(JSON.stringify({
      type: 'search_universal_results', query: (msg.query || '').trim(), reqId: msg.reqId,
      groups: { files: [], conversations: [], agents: [], skills: [] }, recent: false, error: true,
    }));
  });
}

// WHEN THE TRANSCRIPT BEGAN, known only when it opens with the person's own
// message. Rundock records a chat message (appendTranscript, server.js) before
// Claude Code is sent it, so no line Claude Code writes for that turn or any
// later one is stamped earlier. A transcript that opens with an agent turn was
// started by a prompt Rundock sent, which says nothing about what came before,
// so it claims no start. Milliseconds, or NaN when unknown: no time compares
// as earlier than NaN, so then nothing is taken for earlier history.
function transcriptStart(transcript) {
  const first = transcript[0];
  return first && first.role === 'user' ? Date.parse(first.timestamp) : NaN;
}
// How far before the start a line must be to count as earlier history.
//
// The cost, stated: a real earlier message stamped less than a second before
// the start falls inside the margin, joins the lines the transcript's turns are
// matched among, and since the transcript does not name it, is hidden. That is
// acceptable because the start is the person's own new message to a
// conversation Rundock had not been running: had Rundock been running it, its
// turns would be in the transcript. So the history before it ended before the
// person opened it here, and a reply that finished within a second of their
// next message is not a case that arises. The margin's other side is a message
// shown twice whenever a clock steps back, which does.
const EARLIER_MARGIN_MS = 1000;

// HOW MANY OF EACH FILE'S LINES THE TRANSCRIPT'S TURNS ARE MATCHED AMONG: the
// newest, from the transcript's time, as when the parser was asked for no
// more. Each turn is looked up by a scan of those lines, so a whole long file
// makes a capped transcript's rebuild grow with the square of the file:
// measured, a 1,000-entry transcript over 50,000 lines took about a second,
// against four milliseconds within this window. Earlier history, and a
// conversation with no transcript, are read in full: neither is searched turn
// by turn, and 50,000 earlier lines take about seventy milliseconds.
const MATCH_WINDOW = 999;

// When a transcript entry or a session line was written, in milliseconds, or
// NaN with no time. Every comparison with NaN is false.
const timeOf = (m) => Date.parse(m.timestamp);

// A MESSAGE WITH NO TIME THAT REPEATS THE ONE BEFORE IT: the same whole words
// as the person's message just before it, with nothing said between. Every
// message Rundock records has a time, so two with a time are two messages; one
// with none can be an old line that a resume wrote again. `before` is the
// person's last message, or null once anyone has replied.
const isReplay = (m, words, before) => Number.isNaN(timeOf(m)) && words === before;

// History the session files alone hold, as bubbles, in the order given. Used
// for a conversation with no transcript at all, and for what a conversation
// said before its transcript began. Each message the person sent is shown,
// however often they said the same, but for a replay (isReplay).
function sessionOnlyHistory(entries) {
  let personSaid = null;
  const out = [];
  for (const m of entries) {
    if (m.role === 'user' && isReplay(m, m.content, personSaid)) continue;
    personSaid = m.role === 'user' ? m.content : null;
    out.push({ role: m.role, content: m.content, agentId: null, timestamp: m.timestamp || null });
  }
  return out;
}

// The fewest characters an entry holds if its text was shortened. Old
// transcripts cut long messages, and had no times.
const SHORTENED_MIN = 200;

// THE SESSION LINE FOR THE PERSON'S MESSAGE AT transcript[i]: one with the same
// whole words, or for an old entry with no time, one its text is the cut-off
// start of. Messages can share their words, so time says whose a line is:
// Claude Code writes a message's line after Rundock records it, so a line from
// before this entry, or from after the next one that says the same, is another
// message's. With no line of its own, an entry shows its own words and time.
function lineFor(pool, transcript, i) {
  const words = transcript[i].text || '';
  const sent = timeOf(transcript[i]);
  const next = transcript.find((t, j) => j > i && t.role === 'user' && t.text === words && timeOf(t) >= 0);
  const until = next ? timeOf(next) : NaN;
  const free = (m) => !m._used && m.role === 'user' && !(timeOf(m) < sent - EARLIER_MARGIN_MS) && !(timeOf(m) >= until);
  const whole = pool.find((m) => m.content === words && free(m));
  if (whole || !Number.isNaN(sent) || words.length < SHORTENED_MIN) return whole;
  return pool.find((m) => m.content.startsWith(words) && free(m));
}

// Agent message: match by content prefix (transcript stores ~200 chars)
const isReplyLine = (m, cleanPrefix) => !m._used && m.role === 'assistant' &&
  m.content && m.content.trim() && (
  m.content.substring(0, 100).includes(cleanPrefix.substring(0, 60)) ||
  cleanPrefix.includes(m.content.substring(0, 60))
);

// WHETHER THE REPLY THAT FOLLOWS transcript[i] CAME BEFORE `line`, and after
// `last`, the line of the person's message before it. Then `line` is a later
// message's: two entries shortened alike cannot say which of them it is. Lines
// are ordered by time, or by their place in the pool when either has none.
function repliedBetween(pool, transcript, i, last, line) {
  const reply = transcript.find((t, j) => j > i && t.role !== 'user' && !t.type);
  const prefix = reply ? stripToolSummaryPrefix(reply.text || '').trim().substring(0, 100) : '';
  if (!last || !prefix) return false;
  const follows = (b, a) => {
    const gap = timeOf(b) - timeOf(a);
    return gap ? gap > 0 : pool.indexOf(b) > pool.indexOf(a);
  };
  return pool.some((m) => isReplyLine(m, prefix) && follows(m, last) && follows(line, m));
}

function handleGetSessionHistory(ctx, ws, msg) {
  const { sessionId, sessionIds, conversationId, limit, offset } = msg;

  // Multi-session merge: load JSONL content from all sessions, then use the
  // conversation transcript as the ordering and attribution authority.
  // The transcript records the correct interleaved order from live use;
  // JSONL sessions group messages per-process and can reorder across agents.
  //
  // AND WITH NO SESSION AT ALL. A conversation whose every session Claude Code
  // removed is kept for its transcript, and asks with no session to name. The
  // transcript is merged as it would be beside sessions, with nothing to match.
  const sessions = Array.isArray(sessionIds) ? sessionIds : [];
  if (sessions.length > 0 || (!sessionId && conversationId)) {
    Promise.all(sessions.map(async (s) => {
      // Every line: the parser reads the whole file either way, and paging
      // reaches back through history of any length (see MATCH_WINDOW for the
      // part that must stay bounded).
      const result = await ctx.store.parseSessionHistory(s.sessionId, Infinity, 0).catch(() => ({ messages: [] }));
      return result.messages;
    })).then(allSessions => {
      const transcript = loadTranscript(conversationId);

      // Build a pool of JSONL messages for content lookup
      // THE SHARED ONE. This was a regex that stopped at the first `]`, so a
      // command carrying a bracket left the rest of the summary in front of the
      // agent's words AND poisoned the prefix this rebuilder looks a turn up
      // by, which is why the lookup below failed and fell back to itself.
      const stripToolSummaries = (s) => stripToolSummaryPrefix(s).trim();
      // WHICH LINES CAME BEFORE THE TRANSCRIPT BEGAN (transcriptStart),
      // decided per file as it is read, before any line is filtered out.
      //
      // More than EARLIER_MARGIN_MS before the start: Rundock and Claude Code
      // stamp on the same clock, but a clock stepped back between the two
      // would put the turn's own line a few milliseconds early, and taken for
      // earlier history it would be shown twice.
      //
      // A line with no time is earlier while its file has not yet reached a
      // line stamped at or after that point: compared by time it would never
      // be earlier, and would vanish. It is ordered by the last earlier time
      // before it in its own file, so it stays beside its neighbours.
      const hasTranscript = !!(transcript && transcript.length > 0);
      const cut = hasTranscript ? transcriptStart(transcript) - EARLIER_MARGIN_MS : NaN;
      // An exact copy, the same words from the same side at the same moment, in
      // a second file is one line: a resumed session's new file can repeat the
      // lines of the one before it. Left in, it would show twice, or be taken
      // for the next message that says the same. Within one file each line is
      // its own, for two messages can be sent at the same moment: so a line is
      // kept as many times as the file holding the most of it holds it.
      const keptLines = new Map();
      const jsonlPool = [];
      for (const sessionMsgs of allSessions) {
        const kept = [];
        let reached = false;
        let lastEarlier = -Infinity;
        for (const m of sessionMsgs) {
          const at = Date.parse(m.timestamp);
          const timed = Number.isFinite(at);
          if (timed && at >= cut) reached = true;
          const isEarlier = timed ? at < cut : !reached && Number.isFinite(cut);
          if (timed && isEarlier) lastEarlier = at;
          // Skip whitespace-only content. Without this filter, an entry
          // whose content is just a space character falsely matches any
          // cleanPrefix that contains a space (i.e. virtually all of
          // them), so real transcript text gets replaced by empty
          // bubbles. Whitespace entries are artifacts of tool-heavy
          // assistant turns where parseSessionHistory joined empty
          // `text` blocks into a single whitespace string.
          if (!m.content || !m.content.trim()) continue;
          // Skip Rundock's own lines: the prompts it sends agents, catch-up
          // headings and all, and the <silent> sentinel and resume ghosts on
          // the reply side. The one list the message counts use too.
          if (m.role === 'user' && isRundockPrompt(m.content)) continue;
          if (m.role === 'assistant' && isRundockReply(m.content)) continue;
          const content = m.role === 'assistant' ? shownReply(m.content) : m.content;
          kept.push({ ...m, content, _used: false, _earlier: isEarlier, _at: timed ? at : lastEarlier });
        }
        // Where there is a transcript, its turns are matched among this
        // file's newest MATCH_WINDOW lines from its time; the earlier lines
        // are all kept. With no transcript, nothing is matched and all is kept.
        let past = hasTranscript ? kept.filter((m) => !m._earlier).length - MATCH_WINDOW : 0;
        const inThisFile = new Map();
        for (const m of kept) {
          if (!m._earlier && past > 0) { past--; continue; }
          const line = `${m.role}\u0000${m.timestamp}\u0000${m.content}`;
          const nth = (inThisFile.get(line) || 0) + 1;
          inThisFile.set(line, nth);
          if (m.timestamp && nth <= (keptLines.get(line) || 0)) continue;
          keptLines.set(line, nth);
          jsonlPool.push(m);
        }
      }

      // If we have a transcript, use it as the ordering authority
      const merged = [];
      if (transcript && transcript.length > 0) {
        // HISTORY FROM BEFORE THE TRANSCRIPT BEGAN. A conversation imported,
        // seeded, or older than transcripts has its earlier history in the
        // session files alone, and its first new message starts a transcript.
        // Matching only the transcript's turns left all of that out of view.
        // Lines from before the transcript began (marked above) are set aside
        // first, so a turn the transcript records is never matched to an
        // earlier line that opens with the same words, and shown ahead of the
        // transcript's turns. What came after it began is still the
        // transcript's to show: lines it does not name stay hidden as before.
        //
        // In time order across files (a stable sort, so a file keeps its own
        // order). Read file by file, a specialist's replies land after
        // everything the orchestrator said, the ordering fault the transcript
        // was made the authority to end; before the transcript, time is what
        // orders them.
        const before = jsonlPool.filter((m) => m._earlier).sort((a, b) => a._at - b._at);
        const earlier = new Set(before);
        const pool = jsonlPool.filter((m) => !earlier.has(m));
        merged.push(...sessionOnlyHistory(before));
        // The person's message just before, or null once anyone has replied: its
        // whole words, its entry's own, and its session line if it had one.
        let personSaid = null;
        let entrySaid = null;
        let lastLine = null;
        const seenCompactions = new Set();
        for (const [i, t] of transcript.entries()) {
          const role = t.role === 'user' ? 'user' : 'assistant';
          const tText = t.text || '';

          // Routing entries: orchestrator turn that was an immediate Agent-tool
          // call with no prose. Pass through with type so the client preserves
          // the agent change for divider rendering but skips the chat bubble.
          if (t.type === 'routing') {
            merged.push({ role: 'assistant', content: tText, agentId: t.agent || null, type: 'routing', timestamp: t.timestamp || null });
            continue;
          }
          // What Rundock did with an agent or skill marker: its own line, drawn
          // as one, never an agent's bubble (lib/agents/team-notes.js).
          if (t.type === 'team') {
            merged.push({ role: 'system', content: tText, agentId: null, type: 'team', timestamp: t.timestamp || null });
            continue;
          }
          // A delegate that stopped before finishing: the server's own line
          // (lib/delegation/stopped-line.js), drawn as its notice, never a bubble.
          if (t.type === 'delegation') {
            merged.push({ role: 'system', content: tText, agentId: null, type: 'delegation', timestamp: t.timestamp || null });
            continue;
          }
          // A file two helpers of a batch edited: the server's own line too,
          // drawn as its notice.
          if (t.type === 'overlap') {
            if (helpers.HELPERS_ENABLED) merged.push({ role: 'system', content: tText, agentId: null, type: 'overlap', timestamp: t.timestamp || null });
            continue;
          }
          // Where the runtime summarised the conversation to make room
          // (appendCompaction): drawn as a divider where it fell, once per
          // key, and never with any text the entry might hold.
          if (t.type === 'compaction') {
            if (typeof t.key === 'string' && t.key && !seenCompactions.has(t.key)) {
              seenCompactions.add(t.key);
              merged.push({ role: 'system', content: '', agentId: null, type: 'compaction', key: t.key, timestamp: t.timestamp || null });
            }
            continue;
          }
          // A batch of helpers that ran (lib/delegation/helpers.js): its folded
          // panel, drawn where the panel sat, from the record's own fields only.
          if (t.type === 'helpers') {
            if (helpers.HELPERS_ENABLED) {
              merged.push({ role: 'system', content: '', agentId: t.agent || null, type: 'helpers', helpers: { batch: t.batch, runtime: t.runtime, most: t.most, rows: t.rows }, timestamp: t.timestamp || null });
            }
            continue;
          }

          if (role === 'user') {
            // The line first, for an old entry can hold only the start of a
            // message. With no line of its own, an entry that repeats the one
            // before it is a replay of it.
            const repeats = isReplay(t, tText, entrySaid);
            let match = lineFor(pool, transcript, i);
            if (match && repeats && repliedBetween(pool, transcript, i, lastLine, match)) match = undefined;
            if (match) match._used = true;
            if (isReplay(t, match ? match.content : tText, personSaid) || (repeats && !match)) continue;
            personSaid = match ? match.content : tText;
            entrySaid = tText;
            lastLine = match;
            if (match) {
              merged.push({ role: 'user', content: match.content, agentId: null, timestamp: match.timestamp || t.timestamp || null });
            } else if (tText) {
              merged.push({ role: 'user', content: tText, agentId: null, timestamp: t.timestamp || null });
            }
          } else {
            const cleanPrefix = stripToolSummaries(tText).substring(0, 100);
            if (!cleanPrefix) continue;
            personSaid = null;
            entrySaid = null;
            const match = pool.find((m) => isReplyLine(m, cleanPrefix));
            if (match) {
              match._used = true;
              // A transcript entry holds a whole agent TURN. The session file
              // splits that same turn into one entry per stretch of text
              // between tool calls, so a turn shaped text, tool, text, tool,
              // summary arrives here as several entries. Claiming one of them
              // per turn showed the opening stretch and silently dropped the
              // rest, which is why long working turns lost their closing
              // summary on reload while short ones were fine.
              //
              // Absorb the stretches that follow, but only while their opening
              // text is present in this turn's own transcript text. That check
              // is doing real work: a second agent replying straight after the
              // first, with no user message between, is ordinary, and without
              // it that reply would be swallowed into this bubble and
              // attributed to the wrong agent.
              // Walk FORWARD through the turn text rather than asking whether
              // each stretch appears anywhere in it. A plain containment test
              // would absorb a following agent's short reply whose opening
              // happens to repeat a phrase from earlier in this turn, which is
              // not far-fetched between agents that share a house style. Each
              // stretch must appear after the one before it, which is the only
              // arrangement the accumulator can actually have produced.
              const parts = [match.content];
              const turnText = stripToolSummaries(tText);
              // Advance past the WHOLE stretch, not merely the head matched on.
              // Advancing by the head alone leaves the rest of that stretch in
              // range, so a later stretch could match inside text already
              // claimed. The accumulator concatenates stretches verbatim, so
              // the whole of one is present at the position its head was found.
              const headOf = (m) => m.content.trim().substring(0, 60);
              const advance = (m, at) => at + m.content.trim().length;
              const firstAt = turnText.indexOf(headOf(match));
              let searchFrom = firstAt < 0 ? 0 : advance(match, firstAt);
              for (let k = pool.indexOf(match) + 1; k < pool.length; k += 1) {
                const next = pool[k];
                if (next.role === 'user' || next._used) break;
                const head = headOf(next);
                const at = head ? turnText.indexOf(head, searchFrom) : -1;
                if (at < 0) break;
                next._used = true;
                parts.push(next.content);
                searchFrom = advance(next, at);
              }
              merged.push({ role: 'assistant', content: parts.join('\n\n'), agentId: t.agent || null, timestamp: match.timestamp || t.timestamp || null });
            } else {
              // No JSONL match: use transcript text (may be truncated but better than dropping)
              const cleanText = stripToolSummaries(tText);
              if (cleanText) {
                merged.push({ role: 'assistant', content: cleanText, agentId: t.agent || null, timestamp: t.timestamp || null });
              }
            }
          }
        }
      } else {
        // No transcript: the session files are the whole history.
        merged.push(...sessionOnlyHistory(jsonlPool));
      }

      const total = merged.length;
      const lim = limit || 200;
      const off = offset || 0;
      const start = Math.max(0, total - lim - off);
      const end = Math.max(0, total - off);
      const messages = merged.slice(start, end);
      ws.send(JSON.stringify({
        type: 'session_history',
        conversationId,
        messages,
        totalCount: total,
        hasMore: start > 0,
        files: filesNamedIn(conversationId, messages)
      }));
    }).catch(err => {
      console.warn('[Session history] Multi-session merge error:', err.message);
      ws.send(JSON.stringify({ type: 'session_history', conversationId, messages: [], totalCount: 0, hasMore: false, files: {} }));
    });
  } else {
    // Fallback: single session (backward compatible)
    ctx.store.parseSessionHistory(sessionId, limit || 20, offset || 0).then(result => {
      ws.send(JSON.stringify({
        type: 'session_history',
        conversationId,
        messages: result.messages,
        totalCount: result.totalCount,
        hasMore: result.hasMore,
        files: filesNamedIn(conversationId, result.messages)
      }));
    }).catch(err => {
      console.warn('[Session history] Parse error:', err.message);
      ws.send(JSON.stringify({ type: 'session_history', conversationId, messages: [], totalCount: 0, hasMore: false, files: {} }));
    });
  }
}

// WHICH OF THE FILES A REPLY NAMES ARE STILL THERE, keyed by stored name, for
// the page to draw each one's chip from. Only the files the person's own
// messages in this reply name, each with a line for this conversation, and
// each read once against the record. A line naming another conversation, and
// the forms a turn writes in place of a line, name nothing here; nothing else
// the record lists goes in. A conversation id off the pattern reads nothing.
function filesNamedIn(conversationId, messages) {
  const files = {};
  if (typeof conversationId !== 'string' || !store.ID_PATTERN.test(conversationId)) return files;
  for (const m of messages) {
    if (m.role !== 'user') continue;
    for (const line of splitAttachmentLines(m.content).files) {
      if (line.kind !== 'attached' || line.id !== conversationId || Object.hasOwn(files, line.file)) continue;
      files[line.file] = recordedFile(conversationId, line.file);
    }
  }
  return files;
}

// A stored file as the record describes it and its state, which is `missing`
// when the record gives it a type other than its name's: the store never
// writes one, so it is not the person's file.
function recordedFile(conversationId, file) {
  const { state, described } = store.readRecordedFile(getWorkspace(), conversationId, file);
  if (!described) return { state };
  const { name, type, bytes } = described;
  const value = { name, type, bytes, state: type === store.STORED_NAME.exec(file)[1] ? state : 'missing' };
  if (described.width !== undefined) value.width = described.width;
  if (described.height !== undefined) value.height = described.height;
  return value;
}

module.exports = { handleSearchConversations, handleSearchUniversal, handleGetSessionHistory };
