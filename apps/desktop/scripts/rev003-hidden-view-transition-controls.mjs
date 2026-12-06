export const rev003HiddenViewTransitionControls = Object.freeze({
  tab_deselected: "deselect_hosting_tab_factually",
  panel_suppressed_by_overlay: "suppress_panel_with_overlay_factually",
  window_minimized: "minimize_host_window_factually",
  window_hidden: "hide_host_window_factually",
  native_set_visible_false: "set_native_view_invisible_factually",
  conversation_switched: "switch_active_conversation_within_same_run_factually",
});

export const rev003HiddenViewRestoreControls = Object.freeze({
  tab_deselected: "reselect_hosting_tab_factually",
  panel_suppressed_by_overlay: "remove_overlay_factually",
  window_minimized: "restore_host_window_factually",
  window_hidden: "show_host_window_factually",
  native_set_visible_false: "set_native_view_visible_factually",
  conversation_switched: "return_to_original_conversation_factually",
});

export const rev003HiddenViewProofOutcomes = Object.freeze({
  proofPass: "proof_pass",
  proofFailed: "proof_failed",
  infrastructureInconclusive: "infrastructure_inconclusive",
});
