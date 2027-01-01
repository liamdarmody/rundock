'use strict';
// Dispatch table for the WS protocol handlers extracted from server.js.
// The composition root builds the table once (buildDispatch) and routes any
// message whose type appears here; the four root shims (chat, delegate,
// end_delegation, flush_buffer) are handled in server.js and never appear.
// The six agent and skill changes (save_agent, its legacy aliases
// create_agent and update_agent, delete_agent, save_skill, delete_skill) all
// map to one refusal: a socket cannot change the team.
const workspace = require('./workspace.js');
const conversations = require('./conversations.js');
const history = require('./history.js');
const team = require('./team.js');
const files = require('./files.js');
const sources = require('./sources.js');
const viewState = require('./view-state.js');
const processControl = require('./process-control.js');
const runs = require('./runs.js');
const packages = require('./packages.js');
const pins = require('./pins.js');
const heldRoutines = require('./held-routines.js');
const routinesHere = require('./routines-here.js');
const failingRoutines = require('./failing-routines.js');

function buildDispatch() {
  return {
    permission_response: processControl.handlePermissionResponse,
    cancel: processControl.handleCancel,
    stop_helper: processControl.handleStopHelper,
    get_workspaces: workspace.handleGetWorkspaces,
    client_render_time: workspace.handleClientRenderTime,
    list_workspaces: workspace.handleListWorkspaces,
    set_workspace: workspace.handleSetWorkspace,
    pick_folder: workspace.handlePickFolder,
    create_workspace: workspace.handleCreateWorkspace,
    set_workspace_mode: workspace.handleSetWorkspaceMode,
    // Keep agents inside this workspace: read what is in force, flip the
    // switch, and dismiss the one-time notice that it stopped following mode.
    get_sandbox_status: workspace.handleGetSandboxStatus,
    set_workspace_sandbox: workspace.handleSetWorkspaceSandbox,
    dismiss_sandbox_notice: workspace.handleDismissSandboxNotice,
    review_sandbox_import: workspace.handleReviewSandboxImport,
    import_sandbox_rules: workspace.handleImportSandboxRules,
    set_working_folders: workspace.handleSetWorkingFolders,
    get_tool_allows: workspace.handleGetToolAllows,
    add_tool_allow: workspace.handleAddToolAllow,
    remove_tool_allow: workspace.handleRemoveToolAllow,
    get_working_folders: workspace.handleGetWorkingFolders,
    get_agents: team.handleGetAgents,
    get_runtime_status: team.handleGetRuntimeStatus,
    get_files: files.handleGetFiles,
    get_skills: team.handleGetSkills,
    get_run: runs.handleGetRun,
    cancel_routine_run: runs.handleCancelRoutineRun,
    run_routine_now: runs.handleRunRoutineNow,
    plan_package_import: packages.handlePlanPackageImport,
    evaluate_package_decisions: packages.handleEvaluatePackageDecisions,
    apply_package_import: packages.handleApplyPackageImport,
    list_extensions: packages.handleListExtensions,
    // An extension view's own state, named by the page from its mount.
    get_view_state: viewState.handleGetViewState,
    set_view_state: viewState.handleSetViewState,
    get_extension_ui: packages.handleGetExtensionUi,
    plan_package_install: packages.handlePlanPackageInstall,
    confirm_extension_install: packages.handleConfirmExtensionInstall,
    confirm_package_install: packages.handleConfirmPackageInstall,
    decline_package_install: packages.handleDeclinePackageInstall,
    check_package_update: packages.handleCheckPackageUpdate,
    plan_package_update: packages.handlePlanPackageUpdate,
    confirm_package_update: packages.handleConfirmPackageUpdate,
    clear_package_updates: packages.handleClearPackageUpdates,
    plan_package_uninstall: packages.handlePlanPackageUninstall,
    confirm_package_uninstall: packages.handleConfirmPackageUninstall,
    set_extension_enabled: packages.handleSetExtensionEnabled,
    set_extensions_all_off: packages.handleSetExtensionsAllOff,
    get_packages_page: packages.handleGetPackagesPage,
    get_conversations: conversations.handleGetConversations,
    set_last_active_conversation: conversations.handleSetLastActiveConversation,
    save_conversation: conversations.handleSaveConversation,
    get_lists: conversations.handleGetLists,
    create_list: conversations.handleCreateList,
    delete_list: conversations.handleDeleteList,
    delete_conversation: conversations.handleDeleteConversation,
    read_file: files.handleReadFile,
    add_to_team: team.handleAddToTeam,
    // Refused from any socket: only Doc's replies change the team, decided
    // on the server at the end of Doc's turn (lib/agents/team-markers.js).
    save_agent: team.handleTeamChangeRefused,
    create_agent: team.handleTeamChangeRefused,
    update_agent: team.handleTeamChangeRefused,
    delete_agent: team.handleTeamChangeRefused,
    save_skill: team.handleTeamChangeRefused,
    save_connector: team.handleSaveConnector,
    delete_connector: team.handleDeleteConnector,
    delete_skill: team.handleTeamChangeRefused,
    save_routine: team.handleSaveRoutine,
    delete_routine: team.handleDeleteRoutine,
    set_routine_paused: team.handleSetRoutinePaused,
    set_routine_enabled: team.handleSetRoutineEnabled,
    approve_routine_plan: team.handleApproveRoutinePlan,
    allow_held_routines: heldRoutines.handleAllowHeldRoutines,
    dismiss_held_routines: heldRoutines.handleDismissHeldRoutines,
    // Routines off on this computer, for the open workspace.
    set_routines_here: routinesHere.handleSetRoutinesHere,
    dismiss_failing_routine: failingRoutines.handleDismissFailingRoutine,
    set_routine_schedule: team.handleSetRoutineSchedule,
    search_conversations: history.handleSearchConversations,
    search_universal: history.handleSearchUniversal,
    get_session_history: history.handleGetSessionHistory,
    save_file: files.handleSaveFile,
    // Named sources for an extension view: the note's list, resolved and
    // watched for the mount, and the one write a view may make to a source.
    get_sources: sources.handleGetSources,
    unwatch_sources: sources.handleUnwatchSources,
    save_source: sources.handleSaveSource,
    create_path: files.handleCreatePath,
    reveal_in_finder: files.handleRevealInFinder,
    // File pins: three messages, one `pins` reply carrying the workspace's
    // whole list. Stored per machine and per user in the home directory.
    get_pins: pins.handleGetPins,
    pin_file: pins.handlePinFile,
    unpin_file: pins.handleUnpinFile,
  };
}

module.exports = { buildDispatch };
