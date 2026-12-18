(() => {
  if (window.top !== window || window.__MODUS_SECURITY_RUNTIME_PROBE__) return;

  const endpoint = "/__modus-security-runtime-probe";
  const queue = [];
  let sequence = 0;
  let rendererSettled = false;
  let cspMeasured = false;
  let sidecarOpen = false;
  let completionScheduled = false;
  let probeCompleted = false;

  function sanitizeUrl(value) {
    try {
      const parsed = new URL(String(value || ""), window.location.href);
      return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    } catch {
      return "";
    }
  }

  function emit(type, details = {}) {
    sequence += 1;
    const event = {
      schemaVersion: 1,
      type,
      sequence,
      time: new Date().toISOString(),
      href: sanitizeUrl(window.location.href),
      details,
    };
    queue.push(event);
    flush();
  }

  function postEvent(event) {
    const body = JSON.stringify(event);
    try {
      if (navigator.sendBeacon?.(endpoint, new Blob([body], { type: "application/json" }))) {
        return true;
      }
    } catch {
      // Fall through to fetch; beacons are best-effort in some webviews.
    }
    return false;
  }

  function flush() {
    while (queue.length > 0) {
      const event = queue.shift();
      if (postEvent(event)) continue;
      const body = JSON.stringify(event);
      fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body,
      }).catch(() => {
        queue.unshift(event);
        setTimeout(flush, 250);
      });
    }
  }

  function probeEmit(type, details = {}) {
    if (type === "renderer-boot") {
      settleRendererBoot(details);
      return;
    }
    emit(type, details);
  }

  window.__MODUS_SECURITY_RUNTIME_PROBE__ = { emit: probeEmit };

  function cspDetails(event) {
    return {
      effectiveDirective: String(event.effectiveDirective || ""),
      violatedDirective: String(event.violatedDirective || ""),
      disposition: String(event.disposition || ""),
      blockedUrl: sanitizeUrl(event.blockedURI || ""),
      documentUrl: sanitizeUrl(event.documentURI || window.location.href),
    };
  }

  document.addEventListener(
    "securitypolicyviolation",
    (event) => emit("csp-violation", cspDetails(event)),
    true,
  );

  function completeProbe(reason) {
    if (probeCompleted) return;
    probeCompleted = true;
    emit("probe-complete", { reason });
  }

  // The socket can open before the renderer commits, or vice versa.
  // Keep observing briefly for policy violations after both become ready.
  function finishWhenReady() {
    if (completionScheduled || !rendererSettled || !cspMeasured || !sidecarOpen) return;
    completionScheduled = true;
    setTimeout(() => completeProbe("renderer-and-sidecar"), 1000);
  }

  function settleRendererBoot(details = {}) {
    if (rendererSettled) return;
    rendererSettled = true;
    emit("renderer-boot", details);
    finishWhenReady();
  }

  function settleRendererBootTimeout() {
    if (rendererSettled) return;
    rendererSettled = true;
    emit("renderer-boot-timeout", { timeoutMs: 10000 });
    finishWhenReady();
  }

  function emitEffectiveCsp() {
    const metas = Array.from(document.getElementsByTagName("meta"));
    const meta = metas.find(
      (candidate) =>
        String(candidate.getAttribute("http-equiv") || "").toLowerCase() ===
        "content-security-policy",
    );
    emit("csp-effective", {
      present: Boolean(meta),
      policy: String(meta?.getAttribute("content") || ""),
    });
  }

  function startRendererObservation() {
    emitEffectiveCsp();
    cspMeasured = true;
    finishWhenReady();
    setTimeout(settleRendererBootTimeout, 10000);
    setTimeout(() => completeProbe("probe-timeout"), 45000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startRendererObservation, { once: true });
  } else {
    startRendererObservation();
  }

  const NativeWebSocket = window.WebSocket;
  if (NativeWebSocket) {
    const sidecarDetails = (url) => {
      let parsed;
      try {
        parsed = new URL(String(url), window.location.href);
      } catch {
        return undefined;
      }
      const rpcPort = String(window.__MODUS_RPC__?.port || "");
      const isSidecar =
        parsed.port === rpcPort &&
        (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
      if (!isSidecar) return undefined;
      return {
        url: sanitizeUrl(parsed),
        host: parsed.host,
        hostname: parsed.hostname,
        port: parsed.port,
      };
    };
    const observeSocket = (socket, url) => {
      const details = sidecarDetails(url);
      if (!details) return;
      socket.addEventListener("open", () => {
        emit("sidecar-websocket-open", details);
        sidecarOpen = true;
        finishWhenReady();
      });
      socket.addEventListener("error", () => emit("sidecar-websocket-error", details));
      socket.addEventListener("close", (event) =>
        emit("sidecar-websocket-close", {
          ...details,
          code: event.code,
          wasClean: event.wasClean,
        }),
      );
    };
    window.WebSocket = new Proxy(NativeWebSocket, {
      construct(target, args) {
        try {
          const socket = Reflect.construct(target, args);
          observeSocket(socket, args[0]);
          return socket;
        } catch (error) {
          const details = sidecarDetails(args[0]);
          if (details) {
            emit("sidecar-websocket-error", {
              ...details,
              message: error instanceof Error ? error.message : String(error),
            });
          }
          throw error;
        }
      },
    });
  }

  emit("probe-init");
})();
