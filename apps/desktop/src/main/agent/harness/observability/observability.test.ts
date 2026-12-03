import { afterEach, describe, expect, it } from "vitest";
import { HarnessObserver } from "./harness-observer";

describe("HarnessObserver session lifetimes", () => {
  afterEach(() => {
    HarnessObserver.resetInstance();
  });

  it("tracks only the current session lifetime", () => {
    const observer = HarnessObserver.getInstance();
    const first = observer.beginSession("session-a");
    const second = observer.beginSession("session-a");

    expect(observer.isSessionCurrent("session-a", first)).toBe(false);
    expect(observer.isSessionCurrent("session-a", second)).toBe(true);
  });

  it("releases a matching token without invalidating a recreated session", () => {
    const observer = HarnessObserver.getInstance();
    const stale = observer.beginSession("session-a");
    const current = observer.beginSession("session-a");

    observer.releaseSession("session-a", stale);
    expect(observer.isSessionCurrent("session-a", current)).toBe(true);

    observer.releaseSession("session-a", current);
    expect(observer.isSessionCurrent("session-a", current)).toBe(false);
  });

  it("releases the current lifetime when no token is supplied", () => {
    const observer = HarnessObserver.getInstance();
    const token = observer.beginSession("session-a");

    observer.releaseSession("session-a");

    expect(observer.isSessionCurrent("session-a", token)).toBe(false);
  });
});
