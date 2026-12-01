import { describe, expect, it } from "vitest";
import { redactRequestUrl, rpcConnectionReceivesEvents } from "./rpc";

describe("redactRequestUrl", () => {
  it("drops the query so the RPC token never reaches logs", () => {
    expect(redactRequestUrl("/?token=secret")).toBe("/?<redacted>");
    expect(redactRequestUrl("/rpc?a=1&token=secret#x")).toBe("/rpc?<redacted>");
    expect(redactRequestUrl("/#token=secret")).toBe("/?<redacted>");
    expect(redactRequestUrl("/health")).toBe("/health");
    expect(redactRequestUrl(undefined)).toBe("/");
  });
});

describe("rpcConnectionReceivesEvents", () => {
  it("keeps broadcasts by default and opts out RPC-only connections", () => {
    expect(rpcConnectionReceivesEvents("/?token=secret")).toBe(true);
    expect(rpcConnectionReceivesEvents(undefined)).toBe(true);
    expect(rpcConnectionReceivesEvents("/?token=secret&events=0")).toBe(false);
  });
});
