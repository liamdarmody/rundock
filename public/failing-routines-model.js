// The words of the notice that a routine is failing. Pure: no DOM, following
// public/held-routines-model.js. The server works out the streak
// (lib/agents/failing-routines.js) and sends it on the roster.

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./routines-model.js'));
  else root.RundockFailingRoutines = factory(root.RundockRoutinesModel);
}(typeof self !== 'undefined' ? self : this, function (routines) {

  // "today at 9:00am", "yesterday at 4:00pm" or "on 7 December at 9:00am", or
  // null in a zone this window cannot read.
  function when(instant, now, inZone) {
    const clock = routines.clockWords(instant, inZone);
    if (!clock) return null;
    const day = routines.dayWords(instant, now, inZone);
    const near = day === 'today' || day === 'yesterday';
    return `${near ? day : `on ${routines.dateWords(instant, inZone)}`} at ${clock}`;
  }

  /** A connector as a person knows it: an account's own is listed as "claude.ai Example". */
  const shortName = (connector) => connector.replace(/^claude\.ai /i, '');

  /**
   * What one notice says. `clock` is { now, zone, serverZone }, as a row's is,
   * so the two name the same hour. The agent's reason is always after its name
   * and in quotation marks: it is the agent's text, never Rundock's. Where the
   * run's record names a connector whose sign-in had lapsed, that takes the
   * reason's place. `buttons` are its steps, each [label, action].
   */
  function noticeWords(failing, clock) {
    const { inZone } = routines.rowClock(clock);
    const last = when(failing.last, clock.now, inZone);
    const many = failing.count > 1;
    const always = { viewLabel: 'View run', closeLabel: `Dismiss the notice about ${failing.routine}` };
    if (failing.connector) {
      const x = shortName(failing.connector);
      const runs = many ? `${failing.count} runs in a row have failed${last ? ` since ${routines.dateWords(failing.since, inZone)}, the last one ${last}` : ''}`
        : `${failing.routine} failed${last ? ` ${last}` : ''}`;
      return { ...always, title: `${failing.routine} can't use ${x}`, detail: `${x}'s sign-in has lapsed. ${runs}.`, said: '', reason: '', buttons: [[`Reconnect ${x}`, 'open']] };
    }
    return {
      ...always,
      title: many ? `${failing.routine} has failed ${failing.count} runs in a row`
        : `${failing.routine} failed${last ? ` ${last}` : ''}`,
      detail: many && last ? `Failing since ${routines.dateWords(failing.since, inZone)}. Last failed ${last}.` : null,
      said: failing.reason ? `${failing.agent} said: ` : '',
      reason: failing.reason ? `\u201c${failing.reason}\u201d` : 'It stopped early and gave no reason.',
      buttons: [],
    };
  }

  /**
   * What it says once `failing.connector` is connected again. `row` is what the
   * routine's row is drawn from, so the two agree on whether it runs next.
   */
  function connectedWords(failing, row) {
    const shown = row && routines.nextRunLabel(row);
    let next = '';
    if (shown && shown.className === 'next-run') {
      const { inZone } = routines.rowClock(row);
      const day = routines.dayWords(row.nextRun, row.now, inZone);
      // One that has passed is a run the scheduler still owes, a moment away.
      const at = new Date(row.nextRun) <= row.now ? 'shortly'
        : `${day === 'today' || day === 'tomorrow' ? day : `on ${day}`} at ${routines.clockWords(row.nextRun, inZone)}`;
      next = `${failing.routine} next runs ${at}. `;
    }
    return { title: `${shortName(failing.connector)} is connected again`, detail: `${next}This notice goes when a run works.`, done: true, buttons: [['Run now', 'run']] };
  }

  return { noticeWords, connectedWords, shortName };
}));
