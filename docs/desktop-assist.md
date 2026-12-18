# Desktop Assist

Desktop Assist is a guided way to use an application alongside a project in Praxis. For example, launch a test build, open **+ → Desktop Assist** in the composer, choose its window and type `click Save`. Select the matching control and review the window and button in the system dialog. Check the result in the application. Scanning again starts a fresh selection.

The same action is available from the slash menu as `/desktop`. Portuguese users can choose **Assistente de desktop** and try `clique em Salvar` or `clique dois`. Where the host provides speech recognition, press the microphone to dictate a search, then stop it to edit the text. Dictation never approves a control.

## Why this fits Praxis

[OpenSky](https://github.com/saadkamal/opensky) inspired the local commands, numbered choices, target checks and separate confirmation. Its [CLI](https://github.com/saadkamal/opensky/blob/main/docs/cli.md) owns its own model connection, can send desktop screenshots and uses a controlling terminal for approvals. Praxis keeps the conversation's model, the existing microphone controls and the current draft. No OpenSky installation or second provider login is needed.

| Task | Surface |
| --- | --- |
| Start a GUI build from a project | Existing `launch_app` tool and its permission flow |
| Inspect a page, DOM or pixels in a Praxis browser tab | Existing browser tools |
| Choose a named action in another application | Desktop Assist, started by the user |
| Find a control from a description | Optional **Find with AI** using the selected chat model |

## System requirements

The preview has adapters for the following desktop environments. This does not change the [release support matrix](../README.md#download).

| System | Requirements and behavior |
| --- | --- |
| Linux | A graphical user session with the AT-SPI accessibility bus, `/usr/bin/python3`, PyGObject and GTK 3. On Debian or Ubuntu the packages include `at-spi2-core`, `python3-gi` and `gir1.2-gtk-3.0`. Windows must expose named [AT-SPI actions](https://gnome.pages.gitlab.gnome.org/at-spi2-core/libatspi/iface.Action.html). This works independently of pointer coordinates or the display server. |
| Windows | Windows PowerShell 5.1, .NET Framework and applications exposing [UI Automation Invoke](https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.invokepattern.invoke) buttons. Policy restrictions and privilege boundaries can make a window inaccessible. Use a regular user session. |
| macOS | The system JavaScript for Automation interpreter and System Events. Approve the relevant [Accessibility](https://developer.apple.com/library/archive/documentation/LanguagesUtilities/Conceptual/MacAutomationScriptingGuide/AutomatetheUserInterface.html) and Automation requests in System Settings → Privacy & Security. Only named controls with an AXPress action are offered. |

Apps with custom drawing, missing accessibility metadata or very large trees may expose few or no controls. Scans are bounded and list up to 48 choices. The adapters omit duplicate names. Text entry into other apps, raw mouse input, global shortcuts, screen recording and unattended multi-step control are outside this preview.

## Privacy and execution

- The main renderer opens a short-lived helper only when the user starts a scan. It reads window names and enumerates controls in the selected window. Names may include private information. They stay in memory and are never appended to the conversation.
- The microphone uses the existing Web Speech adapter on demand. Speech recognition can involve the system's network service. Text works independently of speech support.
- Local search requires no model. **Find with AI** previews the selected model and all the proposed labels. Only after confirmation does it send the request and numbered control names to that model. It omits the window list, screenshots and conversation history. Review those labels before sending them.
- The model returns a single number as a suggestion. The sidecar rejects output outside the list. It exposes no desktop tool to chat agents, subagents, plugins or scheduled tasks.
- Every activation requires a separate native prompt with cancellation as the default. The helper checks the selected target again and invokes the accessibility action at most once. Changing or closing a window may invalidate the selection. Applications control their own labels, so check the target before accepting.
- Escape closes the picker or cancels the native dialog. Closing the picker stops its helper and pending model request. A scan expires after 90 seconds. If a response is lost, check the application before trying again. A dispatched action cannot be undone by closing the picker.

## Verification

Run the focused suite from the desktop workspace.

```sh
cd apps/desktop
../../node_modules/.bin/vitest run --root ../.. apps/desktop/src/main/desktop-assist apps/desktop/src/renderer/src/features/desktop-assist
```

For a manual check, open an editor with a disposable document on each target system. Verify that a duplicated or disabled control cannot be selected. Cancel a request, then change the target before confirming a second request. Confirm a third request with the original target intact and verify exactly one action in the editor. Test permission denial, microphone availability, provider opt-in and cancellation separately. On macOS, repeat with a signed app under the intended user account.
