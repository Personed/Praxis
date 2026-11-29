# Electron → Tauri 3 Migration — Status & Architecture

Decision (2026-11-19): migrate Electron → **Tauri 3** (3.0.0-alpha.6, dist-tag `next`). Keep the React renderer. Branch: `devin/tauri3-migration`.

## Target architecture

```
Tauri 3 shell (Rust)          Node sidecar (TS, Electron-free)
  window + webview     <-->   services currently in src/main/*
        |   ws/json-rpc  (invoke = ipcMain.handle channel, events = webContents.send)
        |
  renderer (React) — window.modus = createModusApi(wsTransport)
```

- `src/preload/index.ts` exports `createModusApi(t: ModusTransport)` — transport-agnostic. Electron entry keeps working unchanged.
- `src/preload/transport.ts` defines `ModusTransport {invoke, on, removeListener, env}`.
- Sidecar gets an `electron` shim module (alias at bundle time) implementing the real used surface: `app`, `BrowserWindow`, `WebContents`/`WebContentsView`, `ipcMain`, `dialog`, `shell`, `safeStorage`, `nativeTheme`, `powerMonitor`, `net`, `protocol`, `screen`, `clipboard`, `Menu`, `Notification`, `utilityProcess`, `Debugger`, `nativeImage`, `Session`.
- Renderer shim: `src/renderer/src/tauri/modus-shim.ts` installs real `createModusApi(wsTransport)` when `window.__MODUS_RPC__` is injected; falls back to stubs otherwise.
- Tauri spawn: Rust spawns sidecar with MODUS_RPC_PORT+TOKEN; renderer discovers via injected `window.__MODUS_RPC__`.

## Rust-native plugin target (2026-11-29)

The Electron migration is now only the compatibility layer. The next target is a Rust-native application in which **every application feature is a plugin**:

```
Tauri 3 shell (runtime/packaging only)
  └─ PluginHost + CapabilityRegistry (crates/modus-plugin-core)
       ├─ core service plugins: updater, appearance, settings, storage/db, workspaces,
       │  files, git, terminal/process, browser, notifications, automations, updates
       ├─ agent plugins: runtime, harness, memory, model providers, MCP, tools, context
       └─ UI contribution plugins (Rust/Dioxus, compiled to WASM)
```

Decisions and migration rules:

- Tauri remains the desktop runtime/packaging layer; Dioxus is the Rust replacement for the React renderer because its component/RSX model is closest to the existing React UI and preserves the current HTML/CSS design system. Tauri and Dioxus solve different layers.
- No feature or visual redesign is part of the migration. Each port must keep IPC/event contracts and user-visible behavior byte-compatible until the TypeScript compatibility layer is removed.
- `crates/modus-plugin-core` owns manifests, trust levels, permissions, capability registration, multi-provider activation/fallback, lifecycle transitions, dependency validation, quarantine, execution provenance, and error semantics. It mirrors the TypeScript harness plugin model but is independent of Node/Electron/Tauri.
- Built-in features are compiled Rust plugins first. External/dynamic plugins reuse the existing Rust/WASM isolation work instead of bypassing the host boundary.
- Migration order: (1) shell-owned services, (2) sidecar service domains in vertical slices, (3) agent/runtime domains, (4) renderer components and design system to Dioxus, (5) delete the Node sidecar and TypeScript runtime path, (6) conformance/performance hardening.
- Optimization is a migration requirement, not a behavior change: prefer streaming, bounded memory, cancellation, zero-copy where safe, measured startup/IPC improvements, and Rust-native concurrency while preserving outputs.

## Done

- Tauri 3 scaffold: `apps/desktop/src-tauri/` (member of root Cargo workspace), `tauri.conf.json` identifier `dev.modus.desktop`.
- **Rust plugin foundation**: `crates/modus-plugin-core` implements manifest validation, capability/provider registration, semver dependency checks, multi-provider activation and fallback, quarantine, lifecycle management, execution provenance, and rollback of failed loads. Covered by integration tests.
- **Updater as a production Rust plugin**: the Tauri updater behavior now lives in `src-tauri/src/plugins/updater.rs` behind `PluginHost` capabilities (`update.get-state`, `update.check`, `update.install`, `update.dismiss`, `update.restart`, `update.open-release`). The existing `modus_update_*` commands and `update:state-event` contract remain unchanged for the renderer.
- **UI language as a production Rust plugin**: `src-tauri/src/plugins/ui_language.rs` owns `ui-language.json`, system-locale resolution, live change events, focus refresh, and the flash-free first-frame argument. `ui-language:get/set` and `ui-language:event` route to Tauri; remaining Node services read the same preference file for dialog/notification locales.
- **Window controls as a production Rust plugin**: `src-tauri/src/plugins/window_controls.rs` owns main-window minimize, maximize toggling, state queries, and `window:state-event` emission. The custom titlebar now operates on the real Tauri window instead of the sidecar shim; `window:close` remains in the compatibility layer only because it is still coupled to pending permission/question denial.
- **Shell information as a production Rust plugin**: `src-tauri/src/plugins/shell_info.rs` owns `app:version` and `app:security-state` through the capability host. The renderer contract is unchanged, and the sidecar no longer registers duplicate shell-information handlers.
- **Image clipboard/dialog tools as a production Rust plugin**: `src-tauri/src/plugins/image_tools.rs` validates PNG payloads, decodes them for native clipboard writes, and owns the localized PNG save dialog plus `{saved,path}` contract. `clipboard:write-image` and `dialog:save-image` route to Tauri, while `ws-transport` encodes byte arrays with a compact internal base64 sentinel instead of Tauri's JSON number-array representation; sidecar image handlers and their TypeScript schemas were removed.
- **Workspace file opening as a production Rust plugin**: `src-tauri/src/plugins/file_open.rs` owns `file:open`, including path normalization, workspace sandbox enforcement, and launching the OS default application. The sidecar no longer registers the duplicate handler or schema.
- **Renderer startup metrics as a production Rust plugin**: `src-tauri/src/plugins/startup_metrics.rs` owns `app:startup-metric`, preserving milestone validation, first-event deduplication, and the existing startup log format while measuring process elapsed time in the Rust shell.
- **Global personalization as a production Rust plugin**: `src-tauri/src/plugins/personalization.rs` owns `personalization:get/save/open`, including override selection, size validation, file creation, and opening the active guidance file in the OS default application.
- **Workspace binary previews as a production Rust plugin**: `src-tauri/src/plugins/preview.rs` owns `preview:read`, including workspace containment, the 50 MiB cap, authoritative magic/OOXML preview-kind detection, MIME selection, and compact base64 binary transport decoded back to `Uint8Array` in the renderer.
- **Workspace file list/read as a production Rust plugin**: `src-tauri/src/plugins/files.rs` owns `files:list`, `files:read`, and `files:write`, including workspace containment, symlink-aware directory ordering, binary detection, UTF-8 lossy decoding, the two-megabyte read cap, atomic text replacement, and coordinated `git:event`/`files:event` notifications. Workspace watching remains in TypeScript until the watcher domain migrates.
- **Configuration open actions as a production Rust plugin**: `src-tauri/src/plugins/config_openers.rs` owns `mcp:open-config`, `skills:open-dir`, and `subagents:open-dir`, including template/directory creation and launching the OS default file manager or editor. Broader MCP, skill, and subagent synchronization remains in TypeScript until those domains migrate.
- **Workspace rules settings as a production Rust plugin**: `src-tauri/src/plugins/rules.rs` owns `rules:list/get-agents/save-agents`, including `.mdc` frontmatter mode detection, workspace `AGENTS.md` editing state, and bounded saves. Agent prompt assembly still reads rules through the shared TypeScript runtime until the agent domain migrates.
- **Workspace skills settings as a production Rust plugin**: `src-tauri/src/plugins/skills.rs` owns `skills:list/get/create`, including builtin/user/workspace discovery, SKILL.md frontmatter parsing, override ordering, and scaffolding of `.modus/skills/<name>/SKILL.md`. Agent prompt assembly and synchronization still use the shared TypeScript runtime until the agent domain migrates.
- **Workspace subagent settings as a production Rust plugin**: `src-tauri/src/plugins/subagents.rs` owns `subagents:list/get/create/update/delete`, including user/workspace Markdown discovery, built-in default rows, raw frontmatter capabilities, `.modus` delete permissions, and CRUD rendering. Agent runtime resolution, UI/UX capability enforcement, and prompt-manifest generation still use the shared TypeScript runtime until the agent domain migrates.
- **Raw MCP entry lookup as a production Rust plugin**: `src-tauri/src/plugins/mcp_config.rs` owns `mcp:entry`, preserving workspace-over-user precedence, all accepted server-map shapes, invalid-file fallback, raw `${env:...}` placeholders, and the `undefined` missing-entry contract. MCP runtime connections, trust, synchronization, and write actions remain in TypeScript until the broader MCP domain migrates.
- **Read-only Git queries as a production Rust plugin**: `src-tauri/src/plugins/git.rs` owns `git:is-repository` and `git:log`, including hardened non-interactive git execution, WSL-aware binary resolution, bounded history input validation, and the All-commits graph fields. Branch checkout, repository initialization, watching, and write operations remain in TypeScript until the broader git domain migrates.
- **Appearance as a production Rust plugin**: `src-tauri/src/plugins/appearance.rs` owns `appearance.json`, per-field migration, transparency/theme resolution, OS accessibility probes, live change events, the flash-free first-frame argument, and native window material application. `appearance:get/set` and `appearance:event` route to Tauri; the sidecar no longer registers a duplicate appearance IPC controller.
- **Bootstrap parity hardening**: the Tauri shell now injects a random sidecar RPC token, Electron-compatible platform names (`darwin`/`win32`), and the real OS version used by window-appearance resolution.
- Standalone renderer build: `vite.renderer.config.ts` → `out/renderer-web`; scripts `build:renderer-web`, `dev:renderer-web`, `dev:tauri`, `build:tauri`.
- Renderer boots inside Tauri/WebKitGTK (Doom easter egg renders). Needed: `requestIdleCallback` polyfill (WebKitGTK lacks it) + `window.modus` stub.
- `createModusApi` transport refactor (typecheck+biome clean); split into `src/preload/api.ts` (Electron-free) + `src/preload/index.ts` (Electron entry).
- `src/sidecar/`: `electron-shim.ts` (~640 lines: app/BrowserWindow/WebContents/ipcMain/dialog/shell/safeStorage/nativeTheme/powerMonitor/net/protocol/screen/clipboard/Menu/Notification/utilityProcess→spawn), `rpc.ts` (RFC6455 WS server, `?token=` auth, invoke/event messages), `index.ts` (boot mirroring main/index.ts: registerTrustedSender, openDatabaseAtStartup, registerAppIpc, automation service; prints `MODUS_RPC_READY <port>`).
- `src/renderer/src/tauri/ws-transport.ts`: `createWsTransport()` — WebSocket JSON-RPC client with reconnect; `__modus_undefined` sentinel preserves `undefined` args across JSON.
- Tauri `lib.rs`: `spawn_sidecar()` (reads `MODUS_RPC_READY`, drains stdout to `[sidecar]` log), `serve_frontend()` (tiny_http static server on `127.0.0.1:0` — required because `tauri://` is opaque in WebKitGTK and CSP/`dangerous_use_http_scheme` doesn't cover Linux), window `WebviewUrl::External(http://127.0.0.1:<port>/)`, init script injects `__MODUS_RPC__`+`__MODUS_ENV__`.
- **End-to-end working**: renderer → ws://127.0.0.1/?token → sidecar → real services (agent:list, workspaces, model settings all resolve).
- **Remote browser working**: `src/sidecar/chromium.ts` (ChromiumManager: finds chrome/chromium binary or `MODUS_CHROMIUM_PATH`, spawns `--headless=new --remote-debugging-port=0`, one `Target.createBrowserContext` per workspace partition); `src/sidecar/remote-view.ts` (`RemoteWebContentsView`/`RemoteWebContents`/`RemoteDebugger`/`RemoteSession` over `src/sidecar/cdp-client.ts`); shim `WebContentsView` = the remote view. Pixels: `Page.startScreencast` → `browser:frame` WS events → `RemoteBrowserSurface` canvas in `BrowserPanel`. Input: `browser:input` channel → `dispatchBrowserInput` → `Input.dispatchMouseEvent/dispatchKeyEvent`. Verified end-to-end via `apps/desktop/scripts/smoke-remote-browser.mjs` (create-tab → show → JPEG frames arrive).
- **Sidecar OS services real**: `dialog.showOpenDialog`/`showSaveDialog` via zenity/osascript; `Notification` via notify-send/osascript/PowerShell; `shell.open*` via xdg-open/open/explorer; `safeStorage` AES-GCM keyed by a machine key in userData; `net.fetch` → global fetch; `utilityProcess.fork` → `spawn(node, [worker], {ipc})`.
- **Updater moved to the shell**: `tauri-plugin-updater` 3.0.0-alpha.3 + `tauri-plugin-process` registered in `src-tauri`; commands `modus_update_{get_state,check,install,dismiss,restart,open_release}` emit `update:state-event` to the webview (same UpdateState contract). The Rust updater plugin also owns `update:save-ui-state`/`update:take-restored-ui-state`: it validates the strict restore payload and byte cap, consumes `updater/restore-snapshot.json` once at startup, writes it atomically on quit only while a downloaded update is pending, and preserves the one-shot restart contract. `ws-transport` routes `update:*` invoke/event channels to `@tauri-apps/api` (everything else still goes to the sidecar). Signing keypair generated at `~/.tauri/modus-updater.key[.pub]` — pubkey committed in `tauri.conf.json`; **private key + password must go to CI secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) before releases ship**. Endpoint: `releases/latest/download/latest.json` on Personed/Praxis.

- **Electron removed from runtime + build** (`e001a899`): `src/main/index.ts`, `src/preload/index.ts`, `electron.vite.config.ts`, `electron-builder.config.ts`, package-mac/package-win/release workflows, and the whole electron-updater engine (`electron-updater-source`, `mac-zip-installer`, `mac-install-*`) deleted. `update-service.ts` reduced to an idle updater-engine facade (channels route to the Tauri shell); the TypeScript UI snapshot keeper was deleted after the Rust updater plugin took ownership. `electron` stays in devDependencies **for types only** — ~57 main files `import ... from "electron"`; the sidecar esbuild aliases them to `electron-shim.ts` at runtime. Full removal needs porting the main process's `Electron.*` type usages to shim types.
- `RELEASE_REPO` now `{owner:"Personed", repo:"Praxis"}` (the fork); `release-repo.test.ts` validates it against `tauri.conf.json`'s updater endpoint.

- **Packaged layout verified**: `tauri.conf.json` maps `out/sidecar`→`sidecar`, `out/renderer-web`→`renderer`, `out/bundle-bin`→`bin`. `lib.rs` resolves resource dir (dev fallback), sets `MODUS_RESOURCES_PATH`; shim sets `isPackaged`/`process.resourcesPath` from it. `scripts/stage-bundle-bin.mjs` stages node binary + modus-* cargo binaries + codegraph + onnxruntime-node (platform binaries only, under `sidecar/node_modules`). Sidecar now bundles all JS deps (esbuild externals: onnxruntime-node, vite, vitest) with a `createRequire` banner for CJS deps. Verified: extracted .deb boots, RPC ready, ONNX rerank03 loads. Remote-browser profile locks: sidecar adopts a live Chromium via `DevToolsActivePort`, clears dead-PID Singleton locks.
- **Release workflow** `.github/workflows/release.yml`: tag `v*.*.*` → per-OS matrix (macos-14/13, windows, ubuntu-22.04) → `npm run build` + stage-bundle-bin + `tauri build` → upload bundles → release job generates `latest.json` (`scripts/release/latest-json.mjs`) and `gh release create`s with all bundles. Requires repo secrets `TAURI_SIGNING_PRIVATE_KEY` + `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (the minisign key; dev bot cannot set repo secrets — user must add them). Unsigned OS-level builds (no notarization/codesign certs).
- **Bundled Chromium**: `stage-bundle-bin.mjs` downloads `chrome-headless-shell` from Chrome-for-Testing's `last-known-good-versions-with-downloads.json` into `out/bundle-bin/chrome-headless-shell/` (~280 MB); `src/sidecar/chromium.ts` prefers `MODUS_CHROMIUM_PATH` → `<resources>/bin/chrome-headless-shell` → PATH names. `MODUS_SKIP_CHROMIUM_DOWNLOAD=1` skips the download; `MODUS_CFT_PLATFORM` overrides the CfT platform. Packaged users no longer need a system Chrome.
- **`nativeTheme` real**: shim probes OS dark mode — gsettings `org.gnome.desktop.interface color-scheme` (Linux), `defaults read -g AppleInterfaceStyle` (macOS), `reg query AppsUseLightTheme` (Windows) — polled every 5s while `themeSource==="system"`, emits `updated` on change/set.
- **`powerMonitor` real**: clock-jump detection — 15s timer, a >45s gap fires `suspend`+`resume` (consumers: `wakeAutomationService`). `getSystemIdleTime/State` remain best-effort stubs.
- **App menu**: `tauri::menu::Menu::default` + `window.set_menu` in `src-tauri/lib.rs` (the Electron `installApplicationMenu` was dead code).
- **ONNX tool filter ported to Rust**: `crates/modus-tool-filter` (binary `modus-tool-filter`) replaces `tool-filter-worker.ts` — same worker protocol over newline-delimited JSON on stdio (the JS worker uses structured-clone IPC). `ort` 2.0.0-rc.15 with `load-dynamic`; dylib resolved via `MODUS_ONNX_DYLIB`/`ORT_DYLIB_PATH` → `exe_dir/libonnxruntime.*` → `exe_dir/../sidecar/node_modules/onnxruntime-node/bin/napi-v6/<plat>/<arch>` (the onnxruntime-node libs already staged) → repo `node_modules`. Byte-compatible embed cache (`embeddings.json` v2, identity-prefixed keys, LRU 2000). Host chooses it via `toolFilterBinPath()` (env → `<resources>/bin` → cargo `target/release`) → `spawnBinaryModelProcess` in `tool-filter-host.ts`; JS worker stays the fallback. `load` message carries `cacheIdentity`/`docMaxLength`/`queryMaxLength` for the Rust worker (JS ignores extras). `npm run build:tool-filter` is part of `npm run build`; staged to `bin/` for packaging. PTY (`modus-pty-host`), plugin/REA supervisors and `codegraph` were already Rust; SQLite uses `node:sqlite` (stdlib — no port needed). **The repo no longer has any Node-native module on the user path.**

## Remaining (order)
4. Replace Electron-only features: `protocol.handle` (doom scheme; renderer already falls back to /doom.html under http — verified).
5. ~~Port-to-Rust candidates~~ DONE (modus-tool-filter; SQLite is node:sqlite, PTY/codegraph already Rust).
6. ~~drop the `electron` types devDep~~ DONE.
7. ~~Chromium binary for packaged users~~ DONE (bundled chrome-headless-shell).

## Gotchas discovered

- **CSP meta blocks the WS transport**: `index.html` `connect-src` allowed only `ws://localhost:*` — `ws://127.0.0.1` threw `SecurityError: The operation is insecure` at `new WebSocket` (pre-network, silent). Fix: added `http://127.0.0.1:* ws://127.0.0.1:* http://[::1]:* ws://[::1]:*` to `connect-src`. Init-script probes bypass the page CSP, so test in page context.
- **JSON drops `undefined`**: `invoke(channel, undefined)` arrives as `null` and fails Zod schemas that accept `undefined` but not `null` (e.g. `agent:list` → "expected object, received null"). Wire format uses `{__modus_undefined:true}` sentinel mapped back server-side.
- `pkill -f 'release/app'` matches the shell's own cmdline — kill by PID from `pgrep -f 'release/app$'` (or bracket trick `'release/ap[p]$'`).
- WebKitGTK: no `requestIdleCallback`; inspector env `WEBKIT_INSPECTOR_SERVER` listens but doesn't serve HTTP in release; use `tauri dev` for devtools.
- Root Cargo workspace required adding `apps/desktop/src-tauri` to `members`.
- Bundle identifier must not end in `.app`.
- `window.modus.app.appearance`/`uiLanguage` are objects `{initial,get,set,onChange}`, not scalars; `model.settings()` must return `{providers:[],models:[]}`.
