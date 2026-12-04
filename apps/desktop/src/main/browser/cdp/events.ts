/**
 * Typed, redacted projections of CDP events exposed to the agent.
 *
 * Raw CDP payloads are internal-only: headers, cookies, postData, bodies and
 * session/frame identifiers are never copied into these projections. A method
 * without an explicit projection is deliberately omitted from browser_events.
 */

type CdpParams = Record<string, unknown>;

export type RedactedCdpEvent = {
  method: string;
  kind: "navigation" | "network" | "dialog" | "console" | "target" | "crash" | "log";
  at: string;
  url?: string;
  mainFrame?: boolean;
  requestMethod?: string;
  resourceType?: string;
  status?: number;
  mimeType?: string;
  encodedDataLength?: number;
  errorText?: string;
  canceled?: boolean;
  dialogType?: string;
  consoleType?: string;
  logLevel?: string;
  logSource?: string;
  lineNumber?: number;
  targetType?: string;
};

function objectAt(value: unknown, key: string): CdpParams | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const child = (value as CdpParams)[key];
  return child && typeof child === "object" && !Array.isArray(child)
    ? (child as CdpParams)
    : undefined;
}

function stringAt(value: CdpParams | undefined, key: string): string | undefined {
  const child = value?.[key];
  return typeof child === "string" && child ? child : undefined;
}

function numberAt(value: CdpParams | undefined, key: string): number | undefined {
  const child = value?.[key];
  return typeof child === "number" && Number.isFinite(child) ? child : undefined;
}

function booleanAt(value: CdpParams | undefined, key: string): boolean | undefined {
  const child = value?.[key];
  return typeof child === "boolean" ? child : undefined;
}

/** Keep origin+path only; query strings, fragments and credentials often carry tokens. */
function redactUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `${parsed.origin}${parsed.pathname}`;
    }
    if (parsed.href === "about:blank") return "about:blank";
    return parsed.protocol;
  } catch {
    return undefined;
  }
}

type RedactedEventFields = Partial<Omit<RedactedCdpEvent, "method" | "kind" | "at">>;

function setIfDefined<K extends keyof RedactedEventFields>(
  fields: RedactedEventFields,
  key: K,
  value: RedactedEventFields[K] | undefined,
): void {
  if (value !== undefined) {
    Object.assign(fields, { [key]: value });
  }
}

function withCommon(
  method: string,
  kind: RedactedCdpEvent["kind"],
  _sessionId: string | undefined,
  fields: RedactedEventFields = {},
): RedactedCdpEvent {
  return {
    method,
    kind,
    ...fields,
    at: "",
  };
}

/** Returns undefined for methods that have no safe typed projection. */
export function projectCdpEvent(
  method: string,
  params: CdpParams,
  sessionId: string | undefined,
): Omit<RedactedCdpEvent, "at"> | undefined {
  const frame = objectAt(params, "frame");
  const request = objectAt(params, "request");
  const response = objectAt(params, "response");
  const targetInfo = objectAt(params, "targetInfo");
  const entry = objectAt(params, "entry");
  const fields: RedactedEventFields = {};

  switch (method) {
    case "Page.frameStartedNavigating":
    case "Page.frameStartedLoading":
    case "Page.frameStoppedLoading":
    case "Page.loadEventFired":
      return withCommon(method, "navigation", sessionId);
    case "Page.frameNavigated":
      setIfDefined(fields, "url", redactUrl(stringAt(frame, "url")));
      if (frame && !("parentId" in frame)) {
        setIfDefined(fields, "mainFrame", true);
      }
      return withCommon(method, "navigation", sessionId, fields);
    case "Page.navigatedWithinDocument":
      setIfDefined(fields, "url", redactUrl(stringAt(params, "url")));
      return withCommon(method, "navigation", sessionId, fields);
    case "Network.requestWillBeSent":
      setIfDefined(fields, "url", redactUrl(stringAt(request, "url")));
      setIfDefined(fields, "requestMethod", stringAt(request, "method"));
      setIfDefined(fields, "resourceType", stringAt(params, "type"));
      return withCommon(method, "network", sessionId, fields);
    case "Network.responseReceived":
      setIfDefined(fields, "url", redactUrl(stringAt(response, "url")));
      setIfDefined(fields, "status", numberAt(response, "status"));
      setIfDefined(fields, "mimeType", stringAt(response, "mimeType"));
      setIfDefined(fields, "resourceType", stringAt(params, "type"));
      return withCommon(method, "network", sessionId, fields);
    case "Network.loadingFinished":
      setIfDefined(fields, "encodedDataLength", numberAt(params, "encodedDataLength"));
      return withCommon(method, "network", sessionId, fields);
    case "Network.loadingFailed":
      setIfDefined(fields, "errorText", stringAt(params, "errorText"));
      setIfDefined(fields, "canceled", booleanAt(params, "canceled"));
      return withCommon(method, "network", sessionId, fields);
    case "Page.javascriptDialogOpening":
      setIfDefined(fields, "dialogType", stringAt(params, "type"));
      return withCommon(method, "dialog", sessionId, fields);
    case "Runtime.consoleAPICalled":
      setIfDefined(fields, "consoleType", stringAt(params, "type"));
      return withCommon(method, "console", sessionId, fields);
    case "Log.entryAdded":
      setIfDefined(fields, "logLevel", stringAt(entry, "level"));
      setIfDefined(fields, "logSource", stringAt(entry, "source"));
      setIfDefined(fields, "url", redactUrl(stringAt(entry, "url")));
      setIfDefined(fields, "lineNumber", numberAt(entry, "lineNumber"));
      return withCommon(method, "log", sessionId, fields);
    case "Target.attachedToTarget":
    case "Target.detachedFromTarget":
      setIfDefined(fields, "targetType", stringAt(targetInfo, "type"));
      return withCommon(method, "target", sessionId, fields);
    case "Inspector.targetCrashed":
      return withCommon(method, "crash", sessionId);
    default:
      return undefined;
  }
}
