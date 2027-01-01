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

  /**
   * What one notice says. `clock` is { now, zone, serverZone }, as a row's is,
   * so the two name the same hour. The agent's reason is always after its name
   * and in quotation marks: it is the agent's text, never Rundock's.
   */
  function noticeWords(failing, clock) {
    const { inZone } = routines.rowClock(clock);
    const last = when(failing.last, clock.now, inZone);
    const many = failing.count > 1;
    return {
      title: many ? `${failing.routine} has failed ${failing.count} runs in a row`
        : `${failing.routine} failed${last ? ` ${last}` : ''}`,
      detail: many && last ? `Failing since ${routines.dateWords(failing.since, inZone)}. Last failed ${last}.` : null,
      said: failing.reason ? `${failing.agent} said: ` : '',
      reason: failing.reason ? `\u201c${failing.reason}\u201d` : 'It stopped early and gave no reason.',
      viewLabel: 'View run',
      closeLabel: `Dismiss the notice about ${failing.routine}`,
    };
  }

  return { noticeWords };
}));
