// Only 1-based positions in the current snapshot cross back to the helper.
// No executable text, coordinates, native object references or keyboard events.
export type DesktopAssistRequest = { session: string } & (
  | { kind: "open"; language: "en" | "pt-BR" }
  | { kind: "inspect" | "activate"; index: number }
  | { kind: "suggest"; model: string; query: string }
  | { kind: "close" }
);

export type DesktopAssistReply =
  | { kind: "windows" | "controls"; items: string[] }
  | { kind: "suggestion"; index: number }
  | {
      kind:
        | "activated"
        | "cancelled"
        | "changed"
        | "expired"
        | "unavailable"
        | "uncertain"
        | "model-error";
    };
