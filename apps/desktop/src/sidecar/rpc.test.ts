import { describe, expect, it } from "vitest";
import { redactRequestUrl } from "./rpc";

describe("redactRequestUrl", () => {
  it("drops the query so the RPC token never reaches logs", () => {
    expect(redactRequestUrl("/?token=secret")).toBe("/?<redacted>");
    expect(redactRequestUrl("/rpc?a=1&token=secret#x")).toBe("/rpc?<redacted>");
    expect(redactRequestUrl("/#token=secret")).toBe("/?<redacted>");
    expect(redactRequestUrl("/health")).toBe("/health");
    expect(redactRequestUrl(undefined)).toBe("/");
  });
});
