import { afterEach, describe, expect, it, vi } from "vitest";
import {
  detectDictationSupport,
  MAC_SHELL_BLOCKED_REASON,
  startDictationSession,
} from "./speechRecognitionAdapter";
import { FakeRecognition } from "./testRecognition";

type FakeWindow = NonNullable<Parameters<typeof detectDictationSupport>[0]>;

function fakeWindow(
  extra: Record<string, unknown> = {},
  nav: Record<string, unknown> = {},
): FakeWindow {
  return {
    navigator: { platform: "Win32", userAgent: "Windows", language: "pt-BR", ...nav },
    ...extra,
  } as unknown as FakeWindow;
}

afterEach(() => {
  FakeRecognition.instances = [];
});

describe("detectDictationSupport", () => {
  it("reports recognition and microphone presence", () => {
    expect(detectDictationSupport(fakeWindow())).toEqual({
      recognition: false,
      microphone: false,
      hostBlockedReason: undefined,
    });
    const win = fakeWindow(
      { webkitSpeechRecognition: FakeRecognition },
      { mediaDevices: { getUserMedia: () => {} } },
    );
    expect(detectDictationSupport(win)).toMatchObject({ recognition: true, microphone: true });
  });

  it("runs in the macOS desktop shell unless the host vetoes the microphone", () => {
    const mac = { platform: "MacIntel", userAgent: "Mac OS X" };
    const shell = fakeWindow({ SpeechRecognition: FakeRecognition, __TAURI_INTERNALS__: {} }, mac);
    expect(detectDictationSupport(shell).hostBlockedReason).toBeUndefined();
    const vetoed = fakeWindow(
      {
        SpeechRecognition: FakeRecognition,
        __TAURI_INTERNALS__: {},
        __MODUS_ENV__: { capabilities: { microphone: false } },
      },
      mac,
    );
    expect(detectDictationSupport(vetoed).hostBlockedReason).toBe(MAC_SHELL_BLOCKED_REASON);
    const browser = fakeWindow({ SpeechRecognition: FakeRecognition }, { platform: "MacIntel" });
    expect(detectDictationSupport(browser).hostBlockedReason).toBeUndefined();
  });
});

describe("startDictationSession", () => {
  it("streams final + interim text and ends once", () => {
    const handlers = { onTranscript: vi.fn(), onLevel: vi.fn(), onError: vi.fn(), onEnd: vi.fn() };
    const session = startDictationSession(handlers, {
      win: fakeWindow({ webkitSpeechRecognition: FakeRecognition }),
    });
    const recognition = FakeRecognition.latest();
    expect(recognition).toMatchObject({
      started: true,
      continuous: true,
      interimResults: true,
      lang: "pt-BR",
    });

    recognition.emit([
      { transcript: "hello", isFinal: true },
      { transcript: "wor", isFinal: false },
    ]);
    expect(handlers.onTranscript).toHaveBeenLastCalledWith("hello", "wor");

    recognition.fail("no-speech");
    recognition.fail("not-allowed");
    expect(handlers.onError).toHaveBeenCalledTimes(1);
    expect(handlers.onError).toHaveBeenCalledWith({ key: "dictation.error.notAllowed" });

    session.stop();
    session.stop();
    expect(handlers.onEnd).toHaveBeenCalledTimes(1);
    expect(handlers.onLevel).toHaveBeenLastCalledWith(0);
  });

  it("throws when recognition is missing", () => {
    const handlers = { onTranscript: vi.fn(), onLevel: vi.fn(), onError: vi.fn(), onEnd: vi.fn() };
    expect(() => startDictationSession(handlers, { win: fakeWindow() })).toThrow(/not available/);
  });
});
