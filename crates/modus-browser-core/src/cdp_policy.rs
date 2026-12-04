//! Stable production-intent decision API for SEC-03 raw CDP admission.
//!
//! Pure input-to-decision functions; the TypeScript CDP bridge remains the live
//! enforcement path until the Rust browser plugin is wired. Unknown domains and
//! methods fail closed.

use serde::Serialize;

use crate::security::is_navigable_url;

const CATALOGUED_METHODS: &[&str] = &[
    "Accessibility.disable",
    "Accessibility.enable",
    "Accessibility.getFullAXTree",
    "Accessibility.getPartialAXTree",
    "Accessibility.queryAXTree",
    "Animation.disable",
    "Animation.enable",
    "Animation.getPlaybackRate",
    "Animation.resolveAnimation",
    "CSS.createStyleSheet",
    "CSS.disable",
    "CSS.enable",
    "CSS.escape",
    "CSS.getComputedStyleForNode",
    "CSS.getInlineStylesForNode",
    "CSS.getMatchedStylesForNode",
    "CSS.getMediaQueries",
    "CSS.getPlatformFontsForNode",
    "CSS.getStyleSheetText",
    "CSS.setEffectivePropertyValueForNode",
    "CSS.setKeyframeKey",
    "CSS.setMediaText",
    "CSS.setRuleSelector",
    "CSS.setStyleSheetText",
    "CSS.setSupportsText",
    "CSS.supports",
    "CSS.takeComputedStyleUpdates",
    "CSS.trackComputedStyleUpdates",
    "Console.clearMessages",
    "Console.disable",
    "Console.enable",
    "DOM.describeNode",
    "DOM.disable",
    "DOM.discardSearchResults",
    "DOM.enable",
    "DOM.focus",
    "DOM.getAttributes",
    "DOM.getBoxModel",
    "DOM.getContentQuads",
    "DOM.getDocument",
    "DOM.getFrameOwner",
    "DOM.getNodeForLocation",
    "DOM.getOuterHTML",
    "DOM.getSearchResults",
    "DOM.performSearch",
    "DOM.pushNodesByBackendIdsToFrontend",
    "DOM.querySelector",
    "DOM.querySelectorAll",
    "DOM.removeNode",
    "DOM.requestChildNodes",
    "DOM.requestNode",
    "DOM.resolveNode",
    "DOM.scrollIntoViewIfNeeded",
    "DOM.setAttributeValue",
    "DOM.setAttributesAsText",
    "DOM.setNodeValue",
    "DOM.setOuterHTML",
    "DOMSnapshot.captureSnapshot",
    "Emulation.clearDeviceMetricsOverride",
    "Emulation.setAutoDarkModeOverride",
    "Emulation.setCPUThrottlingRate",
    "Emulation.setDefaultBackgroundColorOverride",
    "Emulation.setDeviceMetricsOverride",
    "Emulation.setEmulatedMedia",
    "Emulation.setFocusEmulationEnabled",
    "Emulation.setTouchEmulationEnabled",
    "Emulation.setUserAgentOverride",
    "Input.dispatchKeyEvent",
    "Input.dispatchMouseEvent",
    "Input.dispatchTouchEvent",
    "Input.insertText",
    "Input.synthesizeTapGesture",
    "Log.clear",
    "Log.disable",
    "Log.enable",
    "Log.startViolationsReport",
    "Log.stopViolationsReport",
    "Network.disable",
    "Network.emulateNetworkConditions",
    "Network.enable",
    "Network.setCacheDisabled",
    "Overlay.disable",
    "Overlay.enable",
    "Overlay.getHighlightObjectForTest",
    "Overlay.hideHighlight",
    "Overlay.highlightNode",
    "Overlay.highlightQuad",
    "Overlay.highlightRect",
    "Overlay.setInspectMode",
    "Overlay.setShowViewportSizeOnResize",
    "Page.bringToFront",
    "Page.captureScreenshot",
    "Page.captureSnapshot",
    "Page.createIsolatedWorld",
    "Page.disable",
    "Page.enable",
    "Page.getFrameTree",
    "Page.getLayoutMetrics",
    "Page.getNavigationHistory",
    "Page.getResourceContent",
    "Page.getResourceTree",
    "Page.handleJavaScriptDialog",
    "Page.navigate",
    "Page.navigateToHistoryEntry",
    "Page.reload",
    "Page.screencastFrameAck",
    "Page.setLifecycleEventsEnabled",
    "Page.setWebLifecycleState",
    "Page.startScreencast",
    "Page.stopLoading",
    "Page.stopScreencast",
    "Performance.disable",
    "Performance.enable",
    "Performance.getMetrics",
    "Profiler.disable",
    "Profiler.enable",
    "Profiler.getBestEffortCoverage",
    "Profiler.start",
    "Profiler.startPreciseCoverage",
    "Profiler.stop",
    "Profiler.stopPreciseCoverage",
    "Profiler.takePreciseCoverage",
    "Runtime.awaitPromise",
    "Runtime.callFunctionOn",
    "Runtime.disable",
    "Runtime.enable",
    "Runtime.evaluate",
    "Runtime.getHeapUsage",
    "Runtime.getProperties",
    "Runtime.globalLexicalScopeNames",
    "Runtime.queryObjects",
    "Runtime.releaseObject",
    "Runtime.releaseObjectGroup",
    "Runtime.runIfWaitingForDebugger",
];

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpDecision {
    pub allowed: bool,
    pub reason: &'static str,
    pub read_only: bool,
}

fn allow(read_only: bool) -> CdpDecision {
    CdpDecision {
        allowed: true,
        reason: "within-page-automation-contract",
        read_only,
    }
}

fn deny(reason: &'static str, read_only: bool) -> CdpDecision {
    CdpDecision {
        allowed: false,
        reason,
        read_only,
    }
}

/// Decision for one raw CDP method, before any navigation parameter is read.
pub fn decide_cdp_method(method: &str) -> CdpDecision {
    let mut parts = method.split('.');
    let _domain = parts.next().unwrap_or_default();
    let verb = parts.next().unwrap_or_default();
    let read_only = matches!(
        verb,
        verb if verb.starts_with("get")
            || verb.starts_with("query")
            || verb == "queryAll"
            || verb.starts_with("resolve")
            || verb.starts_with("collect")
            || verb.starts_with("capture")
            || verb.starts_with("describe")
            || verb.starts_with("snapshot")
            || verb.starts_with("is")
    );
    if method.is_empty() || verb.is_empty() {
        return deny("malformed-method", read_only);
    }
    if !CATALOGUED_METHODS.contains(&method) {
        return deny("method-outside-exact-catalog", read_only);
    }
    allow(read_only)
}

/// Decision for a raw CDP command. `url` is required when method is
/// `Page.navigate`; for every other method it is ignored.
pub fn decide_cdp_command(method: &str, url: Option<&str>) -> CdpDecision {
    let method_decision = decide_cdp_method(method);
    if !method_decision.allowed {
        return method_decision;
    }
    if method != "Page.navigate" {
        return method_decision;
    }
    let Some(url) = url.filter(|url| !url.is_empty()) else {
        return deny("missing-navigation-url", method_decision.read_only);
    };
    if !is_navigable_url(url) {
        return deny(
            "navigation-url-outside-browser-policy",
            method_decision.read_only,
        );
    }
    method_decision
}
