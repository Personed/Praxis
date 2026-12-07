const probeEnabled =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("modusSecurityProbe") === "1";

function sanitizeUrl(value: string | undefined): string {
  try {
    const parsed = new URL(value ?? "", window.location.href);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return "";
  }
}

export function emitDoomSecurityProbeEvent(
  event: "doom-game-ready" | "doom-runtime-error" | "csp-violation" | "doom-csp-effective",
  details: Record<string, unknown> = {},
): void {
  if (!probeEnabled) return;
  parent.postMessage({ type: "modus-security-probe-event", event, details }, "*");
}

export function installDoomSecurityProbeCspObserver(): void {
  if (!probeEnabled) return;
  document.addEventListener(
    "securitypolicyviolation",
    (event) => {
      emitDoomSecurityProbeEvent("csp-violation", {
        effectiveDirective: event.effectiveDirective,
        violatedDirective: event.violatedDirective,
        disposition: event.disposition,
        blockedUrl: sanitizeUrl(event.blockedURI),
        documentUrl: sanitizeUrl(event.documentURI),
      });
    },
    true,
  );
}

function emitDoomSecurityProbeEffectiveCsp(): void {
  if (!probeEnabled) return;
  const meta = Array.from(document.getElementsByTagName("meta")).find(
    (candidate) =>
      candidate.getAttribute("http-equiv")?.toLowerCase() === "content-security-policy",
  );
  emitDoomSecurityProbeEvent("doom-csp-effective", {
    present: Boolean(meta),
    policy: meta?.getAttribute("content") ?? "",
  });
}

installDoomSecurityProbeCspObserver();
emitDoomSecurityProbeEffectiveCsp();
