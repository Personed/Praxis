import { doomText } from "../../../../shared/doom-text";
import { createDoomInputController } from "./input-controller";
import { loadDoomRuntime } from "./runtime";
import { emitDoomSecurityProbeEvent } from "./security-probe";
import type { DoomRuntime } from "./types";
import { DEFAULT_DOOM_VOLUME, volumeFromPercent } from "./volume";
import "./game-frame.css";

const host = document.getElementById("game")!;
const poster = document.getElementById("poster")!;
const status = document.getElementById("status")!;
const lifecycle = new AbortController();
let runtime: DoomRuntime | undefined;
let pending = false;
let gameVolume = DEFAULT_DOOM_VOLUME / 100;
let locale = "en";
let inputState: "initial" | "ready" | "playing" | "paused" = "initial";
let loading = false;
let errorMessage: string | undefined;
const renderStatus = () => {
  if (inputState === "playing") {
    status.hidden = true;
    return;
  }
  if (errorMessage) {
    status.hidden = false;
    status.textContent = errorMessage;
    return;
  }
  status.hidden = false;
  status.textContent = loading
    ? doomText("doom.loading", locale)
    : inputState === "initial"
      ? doomText("doom.clickToPlay", locale)
      : doomText("doom.clickToContinue", locale);
};
const setLocale = (next: unknown) => {
  if (typeof next !== "string") return;
  locale = next;
  document.documentElement.lang = next;
  host.setAttribute("aria-label", doomText("doom.ariaLabel", locale));
  renderStatus();
};
const notify = (state: string) => parent.postMessage({ type: "modus-doom", state }, "*");
const showError = (message: string) => {
  errorMessage = message;
  status.textContent = message;
  status.hidden = false;
  notify("error");
};
const input = createDoomInputController({
  host,
  returnFocus: () => notify("focus-composer"),
  onError: showError,
  onStatus(state) {
    inputState = state;
    renderStatus();
    notify(state);
  },
  mouseCaptureError: () => doomText("doom.mouseCaptureError", locale),
});
host.setAttribute("aria-label", doomText("doom.ariaLabel", locale));
renderStatus();

function activate(): void {
  if (lifecycle.signal.aborted) return;
  host.focus({ preventScroll: true });
  errorMessage = undefined;
  input.activateFromGesture();
  if (runtime || pending) return;
  pending = true;
  loading = true;
  renderStatus();
  void loadDoomRuntime(
    host,
    lifecycle.signal,
    (message) => {
      input.suspend();
      runtime = undefined;
      poster.hidden = false;
      showError(message);
    },
    gameVolume,
  )
    .then((game) => {
      if (lifecycle.signal.aborted) {
        void game.dispose();
        return;
      }
      game.setVolume(gameVolume);
      runtime = game;
      poster.hidden = true;
      input.attachRuntime(game);
    })
    .catch((error: unknown) => {
      if (lifecycle.signal.aborted) return;
      input.suspend();
      const message = error instanceof Error ? error.message : doomText("doom.startError", locale);
      emitDoomSecurityProbeEvent("doom-runtime-error", { message });
      showError(message);
    })
    .finally(() => {
      pending = false;
      loading = false;
      renderStatus();
    });
}

host.addEventListener("click", activate);
host.addEventListener("keydown", (event) => {
  if ((event.key === "Enter" || event.key === " ") && document.pointerLockElement !== host) {
    event.preventDefault();
    activate();
  }
});
window.addEventListener("message", (event) => {
  if (event.source !== parent) return;
  if (event.data?.type === "modus-doom-pause") {
    input.suspend();
    return;
  }
  if (event.data?.type === "modus-doom-locale") {
    setLocale(event.data.value);
    return;
  }
  if (event.data?.type === "modus-doom-volume") {
    const next = volumeFromPercent(event.data.value);
    if (next === null) return;
    gameVolume = next;
    runtime?.setVolume(next);
  }
});
window.addEventListener(
  "pagehide",
  () => {
    input.dispose();
    lifecycle.abort();
    void runtime?.dispose();
  },
  { once: true },
);
notify("poster");
