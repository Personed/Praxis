import { describe, expect, it } from "vitest";
import { darkFromDarwinAppleInterfaceProbe } from "./native-theme-probe";

describe("darkFromDarwinAppleInterfaceProbe", () => {
  it("treats a Dark probe result as dark", () => {
    expect(
      darkFromDarwinAppleInterfaceProbe({
        status: 0,
        stdout: "Dark\n",
        stderr: "",
        failedToLaunch: false,
      }),
    ).toBe(true);
  });

  it("treats the missing AppleInterfaceStyle key as light", () => {
    expect(
      darkFromDarwinAppleInterfaceProbe({
        status: 1,
        stdout: "",
        stderr:
          "The domain/default pair of (kCFPreferencesAnyApplication, AppleInterfaceStyle) does not exist\n",
        failedToLaunch: false,
      }),
    ).toBe(false);
  });

  it("keeps the prior dark fallback for unexpected probe failures", () => {
    expect(
      darkFromDarwinAppleInterfaceProbe({
        status: 1,
        stdout: "",
        stderr: "unexpected failure",
        failedToLaunch: false,
      }),
    ).toBe(true);
    expect(
      darkFromDarwinAppleInterfaceProbe({
        status: null,
        stdout: "",
        stderr: "",
        failedToLaunch: true,
      }),
    ).toBe(true);
  });
});
