import { describe, expect, it } from "vitest";
import { TerminalInputCodec } from "./terminal-input-codec";

describe("TerminalInputCodec", () => {
  it("passes ASCII and complete Unicode through unchanged", () => {
    const codec = new TerminalInputCodec();
    expect(codec.encode("echo ASCII_123\n")).toBe("echo ASCII_123\n");
    expect(codec.encode("echo RENDER_UNICODE_🚀 é 中\n")).toBe("echo RENDER_UNICODE_🚀 é 中\n");
  });

  it("batches a surrogate pair split across input events", () => {
    const codec = new TerminalInputCodec();
    expect(codec.encode("echo RENDER_UNICODE_🚀".slice(0, -1))).toBe("echo RENDER_UNICODE_");
    expect(codec.encode("🚀".slice(1))).toBe("🚀");
  });

  it("preserves surrounding text across multiple split events", () => {
    const codec = new TerminalInputCodec();
    expect(codec.encode(`prefix ${"🚀"[0]}`)).toBe("prefix ");
    expect(codec.encode(`${"🚀"[1]} suffix`)).toBe("🚀 suffix");
  });

  it("replaces invalid lone surrogates without dropping following input", () => {
    const codec = new TerminalInputCodec();
    expect(codec.encode(`${"🚀"[0]}x`)).toBe("�x");
    expect(codec.encode("🚀"[1] ?? "")).toBe("�");
    expect(codec.encode("ok")).toBe("ok");
  });

  it("flushes an incomplete trailing surrogate as one replacement", () => {
    const codec = new TerminalInputCodec();
    expect(codec.encode("🚀"[0] ?? "")).toBe("");
    expect(codec.flush()).toBe("�");
    expect(codec.flush()).toBe("");
  });
});
