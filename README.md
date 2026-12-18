<p align="center">
  <img src="./docs/media/modus-logo.png" width="88" height="88" alt="Praxis logo">
</p>

<h1 align="center">Praxis</h1>

<p align="center">
  <strong>Your projects. Your models. One place to work.</strong><br>
  A focused desktop workspace for AI-assisted development.
</p>

<p align="center">
  <a href="https://github.com/Personed/Praxis/releases/latest"><img src="https://img.shields.io/github/v/release/Personed/Praxis?style=flat-square&amp;color=8b5cf6&amp;label=release" alt="Latest release"></a>
  <a href="https://github.com/Personed/Praxis/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Personed/Praxis/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI status"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-8b5cf6?style=flat-square" alt="Apache 2.0 license"></a>
  <a href="#download"><img src="https://img.shields.io/badge/desktop-Linux%20x86__64-18181b?style=flat-square" alt="Linux x86_64"></a>
</p>

<p align="center">
  <a href="#download"><strong>Download</strong></a> ·
  <a href="#what-you-can-do">Features</a> ·
  <a href="#start-working">Quick start</a> ·
  <a href="#build-from-source">Build from source</a> ·
  <a href="#roadmap">Roadmap</a> ·
  <a href="./CONTRIBUTING.md">Contribute</a>
</p>

<br>

<p align="center">
  <sub>Workspace preview from the repository. Some interface labels still use Modus.</sub>
</p>

Open a project, choose a model, and describe what you want to build. Praxis brings conversation, agents, code, terminal, browser, and Git into one workspace, with context and activity close at hand throughout the work.

Download

[Get the latest release →](https://github.com/Personed/Praxis/releases/latest)

**v1 is supported on Linux x86_64 only.** No other operating system or architecture
combination is a supported or announced v1 target. The release pipeline mechanically
produces Windows and macOS artifacts (see the release documentation for signing and
updater details), but those artifacts are not a supported or announced v1 platform.

Platform

Architecture

Packages

Linux

x86_64

.AppImage · .deb

The AppImage is the updater-enabled artifact — the preferred install for automatic
updates — and ships with its `.sig` Tauri updater signature. The deb is a
package-manager install whose updates are manual or assisted, as documented in the
release notes: deb installations cannot replace themselves without root, so the app
offers the release page instead. The pipeline can also upload an RPM as a manual
artifact, but it is not a validated or recommended v1 package. A clean-install probe
on Ubuntu 24.04 is the documented validation target for the Linux x86_64 packages
where applicable.

[!IMPORTANT]
The `.sig` files are Tauri updater signatures, not OS-level package signatures. See
signing and update details.

Release assets and some application labels still use Modus. Package names and configuration paths also retain the modus namespace.

What you can do

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Choose your models</h3>
      <p>Connect supported providers, configure compatible custom endpoints, or use local models. Select the model, provider, and reasoning settings available for your workflow.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Turn a plan into working code</h3>
      <p>Start in <strong>Plan</strong>, answer structured questions, and move into <strong>Build</strong>. Use the built-in <code>define-goal</code> skill to keep objectives, completion criteria, and evidence attached to a session.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Work with a team of agents</h3>
      <p>Reuse agents with animated avatars, delegate to specialized subagents, and inspect their worktrees. Agent Groups bring a coordinator and a shared conversation to collaborative work.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Keep the project in context</h3>
      <p>Bring files, folders, images, documents, diffs, terminal output, browser state, and selected page elements into the conversation. Fast Codebase, project memory, and context compaction help carry work across turns.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Review and act in one window</h3>
      <p>Explore files, inspect diffs and commit history, switch branches, commit, and push. Work in a PTY terminal or the integrated browser with tabs and DevTools. Restore workspace checkpoints from the timeline.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Make the workflow yours</h3>
      <p>Connect MCP servers and apps, invoke skills with <code>/</code>, and apply supported AGENTS, Claude, and Cursor rule files. Choose light, dark, or system appearance, configurable transparency, and an English or Brazilian Portuguese interface with a live language selector.</p>
    </td>
  </tr>
</table>

Behind the conversation, the Harness coordinates context, task state, verification evidence, and recovery. Fast Codebase provides a local code map to help agents navigate your project.

Start working

Open your project. Choose a local workspace or start a standalone chat.

Connect a model. Select your provider and model in Settings → Model & Provider.

Describe the result. Send a prompt in Build, or start in Plan. Review changes and activity as the agent works.

Manage global and project approval settings in Settings → General.

Desktop Assist (preview)

Choose **+ → Desktop Assist** or select **/desktop** in the composer. Pick an open window,
then type or dictate a control name or number. Try `click Save` or `clique 2`.
Review the target in the system dialog before activating it. [Setup, privacy and platform limits](./docs/desktop-assist.md).

Models and integrations

Configure providers in Settings → Model & Provider, and extensions in Settings → MCP & Integrations. Skills and project rules have their own Settings sections.

For **SubQ**, create an [API key](https://console.subq.ai/) and enter it under **Settings → Model & Provider → SubQ**.
You can also set `SUBQ_API_KEY` before launching Praxis. Enable **SubQ Savant 1.4** and select it in the model picker.
Savant supports text, images, tool calls, and three reasoning levels (`low`, `high`, and `max`).
The default [Chat Completions](https://docs.subq.ai/endpoints/chat-completions-api/) endpoint is
`https://api.subq.ai/v1/chat/completions`.

The local tool filter is enabled by default on supported machines. Its initial background setup downloads approximately 415 MB. You can turn it off or cancel the download in Settings → General → Local tool filter.

<details>
<summary><strong>Local tool filter — on-device tool ranking</strong></summary>

RERANK-03 uses ONNX Runtime on CPU in a separate model process to rank the tools a request is likely to need.

Core tools stay available, and the agent can expand the selection.

If the filter is unavailable, busy, or too slow, Praxis sends the full allowed tool set.

Model, tokenizer, and license files are checked against pinned SHA-256 hashes. Inference runs locally after setup.

Local tool filtering is unavailable on Intel Macs.

Windows requires the Microsoft Visual C++ Redistributable (2015–2022).

The filter selects tools; your chosen coding model and provider remain in use.

</details>

<details>
<summary><strong>MCP, connected apps, and skills</strong></summary>

Praxis reads MCP server configuration from:

~/.modus/mcp.json
<workspace>/.modus/mcp.json

MCP configuration from other applications is not imported automatically. Connected-app authentication uses Composio when configured.

Invoke skills with / and manage supported project instructions in Settings. The configuration paths above retain their existing modus names.

</details>

<details>
<summary><strong>REA — optional reverse-engineering tools</strong></summary>

REA is disabled by default. Enable it explicitly in Settings → MCP & Integrations; it starts only after an approved REA tool call.

Node.js and npm must be on the application's PATH. The pinned REA runtime supports:

Node.js series

Supported versions

22.x

22.19+

24.x

24.11+

26 and later

26+

Analysis engines such as Ghidra, IDA, and JADX have their own setup requirements.

On first approved use, Praxis installs REA's pinned npm dependency tree with install scripts disabled. Each call follows the normal mcp.call approval policy. REA runs with your normal user permissions; its session process is not a sandbox.

</details>

Data and permissions

Area

Behavior

Session data

Stored locally.

Model requests

Sent to the provider you select.

Enabled integrations

Can communicate with their respective services.

Approvals

Configurable globally and per project in Settings → General.

External/community plugins

Not executed in v1. Linux worker-isolation evidence is enforcement/admission plumbing only; external plugin admission remains fail-closed.

See the desktop security baseline for the current boundaries and SECURITY.md for private vulnerability reports.

Build from source

Prerequisites

Node.js 24 LTS recommended; repository minimum: 22.22.3.

Rust 1.95+ and Cargo, with edition 2024 support.

npm and Git.

Your operating system's C/C++ build tools and Tauri platform dependencies. The release workflow documents the build environment, including Linux packages.

Set up the workspace

git clone https://github.com/Personed/Praxis.git
cd Praxis

npm ci
npm --workspace @modus/desktop run prepare:fast-codebase
npm --workspace @modus/desktop run build
npm --workspace @modus/desktop run dev -- --no-dev-server-wait

The desktop build prepares the renderer, Node sidecar, PTY host, tool filter, and supervisor binaries. The current shell serves the built renderer itself; --no-dev-server-wait skips waiting for the separate Vite URL in the Tauri configuration. Rebuild the relevant assets or native components after changing their sources.

<details>
<summary><strong>Development commands</strong></summary>

Command

Purpose

npm --workspace @modus/desktop run dev -- --no-dev-server-wait

Start the desktop using the built renderer

npm run check

Run Biome and workspace TypeScript checks

npm --workspace @modus/desktop run build

Build renderer, sidecar, and native service binaries

npm --workspace @modus/desktop run build:pty

Rebuild the PTY host

npm --workspace @modus/desktop run build:plugin-supervisor

Rebuild the plugin supervisor

npm --workspace @modus/desktop run build:rea-supervisor

Rebuild the REA supervisor

npm --workspace @modus/desktop run build:tool-filter

Rebuild the native tool filter

Run targeted tests for the code you change. See Contributing and the CI configuration for existing checks. Security probes and adversarial workflows retain their manual authorization gates.

</details>

<details>
<summary><strong>Build installers</strong></summary>

Run one command on its matching operating system. Each command prepares Fast Codebase, builds the app, stages its runtime, and invokes Tauri packaging.

# Windows
npm --workspace @modus/desktop run package:win

# macOS
npm --workspace @modus/desktop run package:mac

# Linux
npm --workspace @modus/desktop run package:linux

Bundles are written under target/release/bundle/, or target/<triple>/release/bundle/ when an explicit Rust target is used. Creating updater artifacts requires the configured Tauri signing key.

See release documentation for release automation, updater artifacts, and platform signing limitations, and the desktop scripts for the current build pipeline.

</details>

Under the hood

The current desktop uses Tauri and Rust, a React / TypeScript interface, and a Node.js sidecar. The migration notes track the ongoing move of services and UI components into Rust.

Path

Contents

apps/desktop/

Desktop application, React interface, sidecar services, and shared contracts

apps/desktop/src-tauri/

Tauri shell, native integrations, and bundle configuration

apps/site/

Static website

crates/

Rust services, PTY host, supervisors, plugin infrastructure, and runtime components

catalog/

Generated model and provider catalog

scripts/

Catalog generation and development utilities

docs/

Architecture, integrations, releases, planning, and media

Also built with Pi SDK, SQLite, ONNX Runtime, Tailwind CSS, Monaco, xterm.js, and the MCP SDK.

Roadmap

Super Reviewer

In development. An on-demand review agent designed to receive a session's context, investigate changes in its own Kiri environment, and return findings, test results, and supporting images or videos to the originating session. The plan also covers optional fixes and reuse of components from Persona.

Implementation and platform qualification are tracked in the plan and its issues. Availability depends on the documented acceptance gates.

Read the Super Reviewer plan → · Track implementation →

Contribute

Bug reports, focused fixes, documentation improvements, and feature proposals are welcome.

Report a bug or request a feature: open an issue.

Contribute code or documentation: read CONTRIBUTING.md.

Report a security vulnerability privately: follow SECURITY.md.

## License

Praxis is licensed under Apache-2.0. Bundled components and built-in skills retain their own licenses; see Third-party notices.

<p align="center">
  <strong>Praxis</strong><br>
  Your projects. Your models. One place to work.<br><br>
  <a href="https://github.com/Personed/Praxis/releases/latest">Download</a> ·
  <a href="https://github.com/Personed/Praxis/issues">Issues</a> ·
  <a href="./CONTRIBUTING.md">Contribute</a>
</p>
