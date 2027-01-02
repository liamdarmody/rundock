'use strict';
// WS handler: dismiss the notice that a routine is failing
// (lib/agents/failing-routines.js).
//
//   dismiss_failing_routine { workspace, agentId, routine, streak }
//
// Every window is told on the roster, so a second window's notice goes too.
// A window still showing another workspace has no notice of this one's, so a
// request naming another workspace is ignored. A dismissal that cannot be
// saved leaves the notice where it is, and the log says why.
const { getWorkspace } = require('../../config.js');
const failingRoutines = require('../../agents/failing-routines.js');

function handleDismissFailingRoutine(ctx, ws, msg) {
  const workspace = getWorkspace();
  if (!workspace || !msg || msg.workspace !== workspace) return;
  try {
    failingRoutines.dismiss(msg);
  } catch (e) {
    console.error(`[Routines] Could not save a dismissed notice: ${e.message}`);
    return;
  }
  const { rosterMessage } = require('../../agents/discovery.js');
  ctx.broadcast(JSON.stringify(rosterMessage()));
}

module.exports = { handleDismissFailingRoutine };
