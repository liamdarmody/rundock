'use strict';
// The client's global namespace, guarded.
//
// The ten modules under public/views/ republish every function they export
// onto the root object, because index.html's inline handlers, generated
// onclick attributes and cross-module calls all resolve these names as bare
// window properties. That is deliberate and load-bearing, and it has one sharp
// edge: two modules exporting the same name silently clobber each other, the
// winner decided by script order in index.html, with nothing thrown and
// nothing warned. A function would keep working until someone added a module,
// then quietly become a different function.
//
// Until now this was checked by one person running a throwaway script by hand
// on each extraction slice. The extraction work is finished, so the hand check
// would simply stop being run.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', '..', 'public');
const VIEWS = path.join(PUBLIC, 'views');

// The public surface of each view module, exactly. Adding or removing a name
// here is the deliberate edit: a surface that appears without a matching entry
// fails the manifest test, which is the point. Sorted so diffs stay readable.
const MANIFEST = {
  "chat.js": [
    "addAgentMsg",
    "addConnectorCard",
    "addDelegateStoppedMsg",
    "addOverlapMsg",
    "addSystemMsg",
    "addUserMsg",
    "agentDisplayName",
    "appendSummarised",
    "buildActivitySummary",
    "buildConnectorCard",
    "buildDelegateStoppedNotice",
    "buildDelegationDivider",
    "buildOverlapNotice",
    "cancelProcessing",
    // How long a card's buttons wait after it appears or moves, a setting a
    // page test changes in place.
    "cardArming",
    "classifyRisk",
    "clearSummarising",
    // A connector's reconnect, which the notice of a failing routine shares.
    "connectorPress",
    "connectorStep",
    "copyAuthCmd",
    "createHistoryDivider",
    "createSummarisedDivider",
    "describeToolRequest",
    "dispatchMessage",
    "drawCompactionDivider",
    "endPermissionRequest",
    "finishProcessing",
    "formatToolName",
    "formatToolShort",
    "groupThousands",
    "handleActiveProcesses",
    "handleOwnerlessPermissionRequest",
    "handlePermissionRequest",
    "reconcilePendingPermissions",
    "renderAuthErrorCard",
    "renderCodexErrorPill",
    "renderCodexGuidanceCard",
    "renderCodexQuotaCard",
    "renderPendingPermissionCards",
    "renderPermissionCard",
    "renderSessionHistory",
    "resolvePermissionCard",
    "respondPermission",
    "scrollBottom",
    "sendMessage",
    "setStandingToolAllows",
    "showSummarising",
    "startProcessing",
    "streamTextAfterCut",
    "toolAllowFailed",
    "toolAllowKey",
    "turnWorkedLabel",
  ],
  "conversations.js": [
    "archiveConversation",
    "askFromView",
    "closeConvoMenu",
    "convoMenuEsc",
    "convoStateDot",
    "createConversation",
    "deleteConversation",
    "discardIfEmpty",
    "formatRecency",
    "handlePersistedConversations",
    "historyToCome",
    "maybeShowCodexFirstRun",
    "newConversation",
    "openConversation",
    "openConvoListMenu",
    "openConvoMenu",
    "persistConversation",
    "renameConversation",
    "renderConvoItem",
    "renderConvoList",
    "renderListPills",
    "replayConversationInto",
    "sendPrompt",
    "setSidebarPill",
    "setupChat",
    "showFilesKeptNotice",
    "startConversation",
    "startSetupConversation",
    "toggleConvoListMembership",
    "toggleConvoStatus",
    "togglePin",
  ],
  "graph.js": [
    "mapIndexReady",
    "mapNodeScreenPosition",
    "mapSetFilter",
    "mapZoomFit",
    "mapZoomIn",
    "mapZoomOut",
    "showMapView"
  ],
  "files.js": [
    "attachArtifactReviewForCurrentFile",
    "buildFloatingMenu",
    "buildTree",
    "closeFilesMenu",
    "closeOpenFile",
    "contentForKind",
    "createNoteFromLink",
    "creationRow",
    "currentLiveContent",
    "destroyActiveArtifactReview",
    "destroyActiveFileViewer",
    "destroyTiptapEditorIfActive",
    "drawFileConnections",
    "drawFileConnectionsLoading",
    "editorGoBack",
    "fileConnections",
    "fileConnectionsIndexReady",
    "fileSaveFailed",
    "findFileInTree",
    "flushBoardSave",
    "getFileContentForSave",
    "handleExternalFileChange",
    "hideExternalEditConflict",
    "highlightFileInSidebar",
    "initTiptapEditor",
    "linkCreatePath",
    "linkCreatesConnectionLost",
    "loadFileContent",
    "loadTiptapEditorModule",
    "loadViewersModule",
    "menuIconSvg",
    "mountEmbeds",
    "mountPreviewEmbeds",
    "mountedExtension",
    "noteExtensionRefusal",
    "onTiptapEditorUpdate",
    "openBinaryOrUnsupportedFile",
    "openBoardFile",
    "openCreateMenu",
    "openLegacyTextFile",
    "openMarkdownFile",
    "openRowContextMenu",
    "openSkillFile",
    "openWikilink",
    "openWorkspaceFilePath",
    "paletteFileIcon",
    "promptCreate",
    "recheckExtensionClaim",
    "reconcileEmbedMounts",
    "reconcileExtensionMount",
    "reconcileRegionServices",
    "removeFileConnections",
    "renderEditorContent",
    "renderFileConnections",
    "renderFileTree",
    "saveFileGuarded",
    "saveTiptapFile",
    "setEditorMode",
    "settleLinkCreate",
    "showExternalEditConflict",
    "sourcesReplyArrived",
    "treeIconSvg",
    "updateEditorBackButton",
    "viewStateReplyArrived",
    "wikilinkCandidates",
    "wikilinkResolves",
    "wikilinkSearchName",
    "wikilinkTargetFor",
  ],
  "find.js": [
    "clearArtifactFind",
    "clearFindMatches",
    "closeFindBar",
    "detectFindBackend",
    "ensureArtifactFindStyle",
    "escapeOverlay",
    "frameRangeFor",
    "frameTextIndex",
    "gotoNextFindMatch",
    "gotoPrevFindMatch",
    "initFindBar",
    "isFindHotkey",
    "openFindBar",
    "paintArtifactHighlights",
    "removeTextareaOverlay",
    "runArtifactFind",
    "runFindSearch",
    "runTextareaFind",
    "scrollArtifactMatch",
    "scrollTextareaMatch",
    "searchDomSubtree",
    "setCurrentFindMatch",
    "syncTiptapFindStateFromPlugin",
    "updateFindButtons",
    "updateFindCount",
    "updateTextareaOverlay",
  ],
  "palette.js": [
    "closePalette",
    "handlePaletteResults",
    "hoverPaletteItem",
    "movePaletteSelection",
    "openPalette",
    "openPaletteResult",
    "paletteHl",
    "paletteItemHtml",
    "paletteOpenConversation",
    "paletteOpenFile",
    "paletteOpenSkill",
    "paletteSnippetPlain",
    "renderPalette",
    "renderPaletteStatus",
    "runPaletteSearch",
    "schedulePaletteSearch",
    "setPaletteScope",
    "togglePalette",
    "tryMessageAnchor",
    "updatePaletteSelection",
  ],
  "profile.js": [
    "showProfile",
  ],
  // The routine editor. Its surface is wider than the other views because
  // every step and every field is reached from a generated handler, and a
  // handler resolves by bare name at click time.
  "routine-editor.js": [
    "addRoutine",
    "addRoutineForAgent",
    "addRoutineForSkill",
    "browserTimezone",
    "editRoutineSchedule",
    "openRoutineEditor",
    "renderRoutineEditor",
    "routineEditorBuildSkill",
    "routineEditorContinue",
    "routineEditorFailed",
    "routineEditorHtml",
    "routineEditorLeave",
    "routineEditorPick",
    "routineEditorRunOn",
    "routineEditorSaved",
    "routineEditorSetField",
    "routineEditorSkillsArrived",
    "routineEditorStep",
    "routineEditorToggleDay",
    "routinesListNav",
    "saveRoutine",
  ],
  "routines-panel.js": [
    "renderRoutinesPanel",
    "routinesPanelAdd",
    "routinesPanelReset",
    "routinesScopeAgentId",
    "setRoutinesScope",
  ],
  "routines.js": [
    "renderFailingRoutines",
    "renderHeldStrip",
    "renderRoutines",
    "routinesActionCleared",
    "routinesActionFailed",
    "routinesApprovePlan",
    "routinesAskDelete",
    "routinesCancelDelete",
    "routinesConfirmDelete",
    "routinesEditSchedule",
    "routinesHereFailed",
    "routinesOpenSkill",
    "routinesRunNow",
    "routinesSetEnabled",
    "routinesSetHere",
    "routinesSetPaused",
    "routinesViewLastRun",
    "showRoutinesForAgent",
  ],
  "run-detail.js": [
    "openRunDetail",
    "renderRunDetail",
    "runArrived",
    "runDetailBack",
    "runDetailOpenFile",
    "runDetailRosterUpdated",
    "runDetailStop",
    "runDetailTreeUpdated",
    "stopRequestArrived",
    // The tree path a recorded file opens, which the helpers panel reads too.
    "treePathOf",
  ],
  "settings.js": [
    "changeWorkspace",
    "connectorsBuildRows",
    "connectorsBuildState",
    "connectorsLoad",
    "connectorsParse",
    "connectorsParseToml",
    "connectorsParseUserGlobalJson",
    "connectorsRowHtml",
    "connectorsScopeText",
    "connectorsSectionHtml",
    "connectorsWorkspaceChanged",
    "extensionsOpenPackages",
    "extensionsRenderIfVisible",
    "extensionsSetPaused",
    "extensionsToggle",
    "modeToggleKeydown",
    "openPermissionsAt",
    "packagesAskUninstall",
    "packagesCancel",
    "packagesCancelUninstallPackage",
    "packagesCancelUpdate",
    "packagesCardAction",
    "packagesCardHtml",
    "packagesCheckOne",
    "packagesClearUpdatesFolder",
    "packagesConfirm",
    "packagesConfirmUninstallPackage",
    "packagesConfirmUpdate",
    "packagesConnectionLost",
    "packagesCopyUpdatePrompt",
    "packagesDecline",
    "packagesDismissUpdate",
    "packagesKeepUpdatesFolder",
    "packagesManageHtml",
    "packagesOpenReceiptItem",
    "packagesReplyArrived",
    "packagesRetry",
    "packagesReviewCardHtml",
    "packagesReviewRowHtml",
    "packagesReviewUpdate",
    "packagesServingWorkspaceChanged",
    "packagesSetDecision",
    "packagesStaleCardHtml",
    "packagesSubmit",
    "packagesUninstallHtml",
    "packagesUpdateDoneHtml",
    "packagesUpdateReviewHtml",
    "packagesWorkspaceChanged",
    "renderRuntimesCard",
    "renderSettingsSection",
    "requestToolAllows",
    "revokeToolAllow",
    "revokeToolAllowAt",
    "runtimeRowHtml",
    "runtimesCardHtml",
    "sandboxCancelImport",
    "sandboxConfirmImport",
    "sandboxDismissNotice",
    "sandboxKeepOn",
    "sandboxPanelKeydown",
    "sandboxReviewImport",
    "sandboxStatusArrived",
    "sandboxSwitchClicked",
    "sandboxTurnOff",
    "setWorkspaceMode",
    "showSettingsSection",
    "toolAllowsArrived",
    "workingFolderRowHtml",
    "workingFoldersAdd",
    "workingFoldersArrived",
    "workingFoldersBasename",
    "workingFoldersCoveredBy",
    "workingFoldersExpand",
    "workingFoldersInnerHtml",
    "workingFoldersInputChanged",
    "workingFoldersLoad",
    "workingFoldersRemoveAt",
    "workingFoldersSectionHtml",
    "workingFoldersShort",
    "workingFoldersUndoRemove",
    "workingFoldersWorkspaceChanged",
  ],
  "pins.js": [
    "handlePinsReply",
    "highlightPinRow",
    "isPinned",
    "noteTreeForPins",
    "openPinnedFile",
    "openPinsSection",
    "pinMenuRow",
    "pinRows",
    "renderEditorPinControl",
    "renderPins",
    "requestPins",
    "sendPinToggle",
    "toggleCurrentFilePin",
    "unpinPath",
  ],
  "skills.js": [
    "renderSkills",
    "renderSkillsEmpty",
    "renderSkillsIfEmpty",
    "renderSkillsSidebar",
    "selectSkill",
  ],
  "team.js": [
    "addToTeam",
    "getWorkingAgentIds",
    "orgCardHtml",
    "orgToggleOrientation",
    "orgZoom",
    "renderAgentList",
    "renderConvoEmptyAgents",
    "renderOrgChart",
  ],
  "composer.js": [
    "addFiles",
    "attachmentsConnectionLost",
    "composersWorkspaceChanged",
    "fileSendAnswered",
    "firstAttachedName",
    "openAttachPicker",
    "pickFiles",
    "refreshAttachButton",
    "sendHeld",
    "sendReady",
    "sendWaiting",
    "sendWithFiles",
    "showComposerFor",
  ],};

function viewModules() {
  return fs.readdirSync(VIEWS).filter(f => f.endsWith('.js')).sort();
}

function exportsOf(file) {
  const p = path.join(VIEWS, file);
  delete require.cache[require.resolve(p)];
  return Object.keys(require(p)).sort();
}

// Every hand-written client script plus index.html, which is where the inline
// handlers live. Vendored trees are third-party and the editor bundle is
// generated, so neither is ours to hold to this.
function clientSources(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (['vendor', 'editor'].includes(entry.name)) continue;
      clientSources(path.join(dir, entry.name), out);
    } else if ((entry.name.endsWith('.js') || entry.name.endsWith('.html')) && !entry.name.endsWith('.min.js')) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

// Comments mention names constantly (module headers list their dependencies),
// and a mention is not a call. Strip them before looking for uses.
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n').map(l => l.replace(/(^|[^:])\/\/.*$/, '$1')).join('\n');
}

function declarationRe(name) {
  return new RegExp('^\\s*(?:async )?function ' + name + '\\b|^\\s*(?:const|let|var) ' + name + '\\b');
}

test('no two view modules claim the same global name', () => {
  const claimedBy = new Map();
  const collisions = [];
  for (const file of viewModules()) {
    for (const name of exportsOf(file)) {
      if (claimedBy.has(name)) collisions.push(`${name}: ${claimedBy.get(name)} and ${file}`);
      else claimedBy.set(name, file);
    }
  }
  assert.deepStrictEqual(collisions, [], 'two modules republish the same name; script order in index.html decides the winner silently');
});

test('no view module claims a name app.js already declares at top level', () => {
  // app.js is a classic script too, so its top-level declarations are window
  // properties competing in the same namespace.
  const src = stripComments(fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf-8'));
  const appTop = new Set();
  for (const line of src.split('\n')) {
    const m = /^(?:async )?function (\w+)|^(?:const|let|var) (\w+)/.exec(line);
    if (m) appTop.add(m[1] || m[2]);
  }
  assert.ok(appTop.size > 50, `sanity: found ${appTop.size} top-level declarations in app.js`);
  const clashes = [];
  for (const file of viewModules()) {
    for (const name of exportsOf(file)) if (appTop.has(name)) clashes.push(`${name}: app.js and ${file}`);
  }
  assert.deepStrictEqual(clashes, [], 'a view module republishes a name app.js also declares');
});

test('the republished surface matches the manifest exactly', () => {
  const actual = {};
  for (const file of viewModules()) actual[file] = exportsOf(file);
  assert.deepStrictEqual(actual, MANIFEST);
});

test('every republished name is used somewhere by its bare name', () => {
  // Republication exists so that a BARE name resolves. A member access through
  // a namespace (RundockPalette.normAnchorText) needs no republication, so it
  // is not evidence the republished name is used; the lookbehind excludes it.
  //
  // A file that declares its own version of the name is skipped, because by JS
  // scoping a bare call inside it resolves to that local declaration and not to
  // the global. Without this the check reports a dead wrapper as alive whenever
  // some other module happens to define the same name, which is exactly how the
  // records came to claim the wrong two functions were dead.
  const owner = new Map();
  for (const file of viewModules()) for (const name of exportsOf(file)) owner.set(name, file);

  const sources = clientSources(PUBLIC)
    .concat(clientSources(path.join(__dirname, '..', '..', 'test')))
    .map(f => [f, stripComments(fs.readFileSync(f, 'utf-8')).split('\n')]);

  const unused = [];
  for (const [name, file] of owner) {
    const ownerPath = path.join(VIEWS, file);
    const decl = declarationRe(name);
    const bare = new RegExp('(?<![.\\w$])' + name + '\\b');
    let used = false;
    for (const [f, lines] of sources) {
      if (f !== ownerPath && lines.some(l => decl.test(l))) continue;
      let exportStart = -1, exportEnd = -1;
      if (f === ownerPath) {
        for (let i = lines.length - 1; i >= 0; i--) if (/^\s*return \{/.test(lines[i])) { exportStart = i; break; }
        if (exportStart >= 0) for (let i = exportStart; i < lines.length; i++) if (/^\s*\};/.test(lines[i])) { exportEnd = i; break; }
      }
      for (let i = 0; i < lines.length; i++) {
        if (!bare.test(lines[i])) continue;
        if (f === ownerPath) {
          if (decl.test(lines[i])) continue;
          if (exportStart >= 0 && i >= exportStart && i <= exportEnd) continue;
        }
        used = true; break;
      }
      if (used) break;
    }
    if (!used) unused.push(`${name} (${file})`);
  }
  assert.deepStrictEqual(unused.sort(), [], 'republished but never called by its bare name: delete it, or stop exporting it');
});

test('every view-module function app.js calls by its bare name is republished', () => {
  // The other direction. A function a view module declares but does not
  // return is private to its factory, so a bare call to it from app.js is a
  // ReferenceError at the moment it runs: inside the message switch, that
  // drops the reply silently and whoever was waiting for it times out.
  const src = stripComments(fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf-8'));
  const appTop = new Set();
  for (const line of src.split('\n')) {
    const m = /^(?:async )?function (\w+)|^(?:const|let|var) (\w+)/.exec(line);
    if (m) appTop.add(m[1] || m[2]);
  }
  const exported = new Set();
  for (const file of viewModules()) for (const name of exportsOf(file)) exported.add(name);
  // Known and not yet decided: app.js calls these only behind a
  // `typeof name === 'function'` guard, so today they are skipped rather than
  // thrown. Whether they should run is a separate change; this list is the
  // record of it, and shrinks when they are republished or the calls go.
  const KNOWN = new Set(['warmRegionServices', 'watchThemeForRegions']);
  const missing = [];
  for (const file of viewModules()) {
    const lines = stripComments(fs.readFileSync(path.join(VIEWS, file), 'utf-8')).split('\n');
    for (const line of lines) {
      const m = /^(?:async )?function (\w+)/.exec(line);
      if (!m) continue;
      const name = m[1];
      if (exported.has(name) || appTop.has(name) || KNOWN.has(name)) continue;
      if (new RegExp('(?<![.\\w$])' + name + '\\s*\\(').test(src)) missing.push(`${name} (${file})`);
    }
  }
  assert.deepStrictEqual(missing.sort(), [], 'app.js calls a view-module function its module never republishes');
});
