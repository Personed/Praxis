const REPLACEMENT_CHARACTER = "\uFFFD";

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Incremental UTF-16 input encoder for terminal writes.
 *
 * Browser/xterm events are JavaScript UTF-16 strings and may split an emoji's
 * surrogate pair across two `onData` events. Rust/serde_json correctly rejects
 * a frame containing only one half of that pair, so each terminal input stream
 * retains at most one trailing high surrogate until the next event. Truly
 * unpaired surrogates are replaced with U+FFFD; valid scalar input is passed
 * through byte-for-byte as UTF-16 text.
 */
export class TerminalInputCodec {
  private pendingHighSurrogate: string | undefined;

  /** Encode one input event. An empty result means a high surrogate is pending. */
  encode(data: string): string {
    const input = this.pendingHighSurrogate ? this.pendingHighSurrogate + data : data;
    this.pendingHighSurrogate = undefined;
    let output = "";
    let segmentStart = 0;
    let index = 0;

    while (index < input.length) {
      const code = input.charCodeAt(index);
      if (isHighSurrogate(code)) {
        const next = input.charCodeAt(index + 1);
        if (isLowSurrogate(next)) {
          index += 2;
          continue;
        }
        if (index === input.length - 1) {
          output += input.slice(segmentStart, index);
          this.pendingHighSurrogate = input[index];
          segmentStart = input.length;
          break;
        }
        output += input.slice(segmentStart, index);
        output += REPLACEMENT_CHARACTER;
        index += 1;
        segmentStart = index;
        continue;
      }
      if (isLowSurrogate(code)) {
        output += input.slice(segmentStart, index);
        output += REPLACEMENT_CHARACTER;
        index += 1;
        segmentStart = index;
        continue;
      }
      index += 1;
    }

    if (segmentStart < input.length) {
      output += input.slice(segmentStart);
    }
    return output;
  }

  /** Boundedly flush an incomplete trailing surrogate when the stream is closed. */
  flush(): string {
    if (!this.pendingHighSurrogate) return "";
    this.pendingHighSurrogate = undefined;
    return REPLACEMENT_CHARACTER;
  }

  reset(): void {
    this.pendingHighSurrogate = undefined;
  }
}
