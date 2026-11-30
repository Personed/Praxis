import type { SpeechRecognitionLike } from "./speechRecognitionAdapter";

/** Scriptable stand-in for the Web Speech API used by dictation tests. */
export class FakeRecognition implements SpeechRecognitionLike {
  static instances: FakeRecognition[] = [];
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: SpeechRecognitionLike["onresult"] = null;
  onerror: SpeechRecognitionLike["onerror"] = null;
  onend: SpeechRecognitionLike["onend"] = null;
  started = false;
  endOnStop = true;

  constructor() {
    FakeRecognition.instances.push(this);
  }

  start() {
    this.started = true;
  }

  stop() {
    if (this.endOnStop) this.onend?.();
  }

  abort() {
    this.onend?.();
  }

  emit(results: Array<{ transcript: string; isFinal: boolean }>, resultIndex = 0) {
    const list = results.map((result) =>
      Object.assign([{ transcript: result.transcript }], { isFinal: result.isFinal }),
    );
    this.onresult?.({ resultIndex, results: Object.assign(list, { length: list.length }) });
  }

  fail(error: string) {
    this.onerror?.({ error });
  }

  static latest(): FakeRecognition {
    const instance = FakeRecognition.instances.at(-1);
    if (!instance) throw new Error("no recognition started");
    return instance;
  }
}
