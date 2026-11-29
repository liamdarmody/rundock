'use strict';
// A LEAD WHOSE REPLY CAN BE STOPPED BY ITSELF: the one default for every test
// of the reply's Stop that is about something else.
//
// The reply's Stop is offered only where the lead's Claude Code accepted its
// declaration, is new enough to act on it, and has every helper it started in
// the background. The first two are here: `declaredScenario` is the stub's
// top-level options for such a lead, and `declareLead` makes one of a fake
// process. The helpers are each suite's own, so each says they are in the
// background (the stub's "backgrounded", a task_started's is_backgrounded).
const fx = require('../fixtures/stream-json.js');
const helpers = require('../../lib/delegation/helpers.js');

// The oldest Claude Code whose interrupt spares a background helper.
const VERSION = '2.1.246';

// Options of a scenario's own are added; its `control` adds to the answer.
function declaredScenario({ control, ...extra } = {}) {
  return { version: VERSION, ...extra, control: { initialize: 'success', ...control } };
}

// `answer` is 'success', 'error' or null for none, and `version` is what its
// init line names, or null for no init line. Returns the declaration's line, or
// null for code that makes none, so a test of it fails on what it asserts.
function declareLead(proc, { answer = 'success', version = VERSION } = {}) {
  if (typeof helpers.declaration !== 'function') return null;
  const line = JSON.parse(helpers.declaration(proc));
  if (answer) helpers.readControlAnswer(proc, fx.controlResponse(line.request_id, answer));
  if (version !== null && typeof helpers.readInit === 'function') helpers.readInit(proc, fx.init('s1', version));
  return line;
}

module.exports = { VERSION, declaredScenario, declareLead };
