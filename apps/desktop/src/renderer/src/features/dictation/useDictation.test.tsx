// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startDictationSession } from "./speechRecognitionAdapter";
import { FakeRecognition } from "./testRecognition";
import { useDictation } from "./useDictation";

const SUPPORTED = { recognition: true, microphone: false };
const win = { navigator: { language: "en-US" }, webkitSpeechRecognition: FakeRecognition } as never;
const startSession: typeof startDictationSession = (handlers, options) =>
  startDictationSession(handlers, { ...options, win });

afterEach(() => {
  vi.useRealTimers();
  FakeRecognition.instances = [];
});

describe("useDictation", () => {
  it("stays in the safe unavailable phase when the runtime cannot dictate", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useDictation({ onCommit, support: { recognition: false, microphone: true } }),
    );
    expect(result.current.phase).toBe("unavailable");
    act(() => result.current.toggle());
    expect(result.current.phase).toBe("unavailable");
    expect(FakeRecognition.instances).toHaveLength(0);
  });

  it("commits the transcript once on stop", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useDictation({ onCommit, support: SUPPORTED, startSession }),
    );
    act(() => result.current.toggle());
    expect(result.current.phase).toBe("listening");
    act(() => FakeRecognition.latest().emit([{ transcript: "add a test", isFinal: false }]));
    expect(result.current.words).toEqual(["add", "a", "test"]);
    act(() => result.current.toggle());
    expect(onCommit).toHaveBeenCalledExactlyOnceWith("add a test");
    expect(result.current.phase).toBe("idle");
    expect(result.current.words).toEqual([]);
  });

  it("leaves finishing when the recognition end event is never delivered", () => {
    vi.useFakeTimers();
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useDictation({ onCommit, support: SUPPORTED, startSession }),
    );
    act(() => result.current.start());
    act(() => FakeRecognition.latest().emit([{ transcript: "final words", isFinal: true }]));
    FakeRecognition.latest().endOnStop = false;
    act(() => result.current.stop());
    expect(result.current.phase).toBe("finishing");
    act(() => vi.advanceTimersByTime(1800));
    expect(result.current.phase).toBe("idle");
    expect(onCommit).toHaveBeenCalledExactlyOnceWith("final words");
  });

  it("closes after stop even when recognition reports an error during finish", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useDictation({ onCommit, support: SUPPORTED, startSession }),
    );
    act(() => result.current.start());
    act(() => FakeRecognition.latest().emit([{ transcript: "kept words", isFinal: true }]));
    FakeRecognition.latest().endOnStop = false;
    act(() => result.current.stop());
    expect(result.current.phase).toBe("finishing");
    act(() => {
      const recognition = FakeRecognition.latest();
      recognition.fail("not-allowed");
      recognition.onend?.();
    });
    expect(result.current.phase).toBe("idle");
    expect(result.current.error).toEqual({ key: "dictation.error.notAllowed" });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith("kept words");
  });

  it("discards the transcript on cancel", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useDictation({ onCommit, support: SUPPORTED, startSession }),
    );
    act(() => result.current.start());
    act(() => FakeRecognition.latest().emit([{ transcript: "nope", isFinal: true }]));
    act(() => result.current.cancel());
    expect(onCommit).not.toHaveBeenCalled();
    expect(result.current.phase).toBe("idle");
  });

  it("surfaces recognition errors and keeps already heard text", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useDictation({ onCommit, support: SUPPORTED, startSession }),
    );
    act(() => result.current.start());
    act(() => {
      const recognition = FakeRecognition.latest();
      recognition.emit([{ transcript: "partial", isFinal: true }]);
      recognition.fail("network");
      recognition.onend?.();
    });
    expect(result.current.phase).toBe("error");
    expect(result.current.error).toEqual({ key: "dictation.error.network" });
    expect(onCommit).toHaveBeenCalledWith("partial");
  });

  it("aborts the live session on unmount", () => {
    const { result, unmount } = renderHook(() =>
      useDictation({ onCommit: vi.fn(), support: SUPPORTED, startSession }),
    );
    act(() => result.current.start());
    const abort = vi.spyOn(FakeRecognition.latest(), "abort");
    unmount();
    expect(abort).toHaveBeenCalled();
  });
});
