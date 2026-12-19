# Windows appearance

Praxis uses the Windows 11 [Mica backdrop](https://learn.microsoft.com/en-us/windows/apps/design/style/mica) for its main window. The tint follows the theme and desktop wallpaper. Windows behind Praxis can contain high-contrast menus, separators and text. Those elements must stay out of the chat and the sidebar.

## Window and controls

- On Windows, Tauri keeps the main window hidden during setup. WebView2 starts with the solid canvas color for the resolved theme. Tauri registers the default menu for keyboard shortcuts and hides its bar before applying Mica and showing the window. Otherwise the menu labels can show through around the Praxis logo even on an empty desktop.
- Full mode shows the material through the chat and sidebar. Sidebar mode keeps the chat opaque. Off, high contrast and reduced transparency use solid surfaces.
- On Windows builds below 22621, or when the native material fails, Praxis uses the solid palette. The application keeps the saved preference.
- In a conversation the caption controls, draggable header and inspector toolbar share a 62 px height. The header uses the conversation background without a separate fill or divider. Other views keep the 36 px caption controls. The buttons have their own area excluded from dragging.

## Verification

The Rust and TypeScript appearance tests cover the material, theme and accessibility decisions. The shell tests cover window commands and toolbar height. A packaged startup check confirms that the renderer opens and connects to the local process.

For a visual check on Windows 11, start Praxis on an empty desktop. Check for stray menu labels around the logo on first show, after changing focus and after maximizing and restoring. Verify that the conversation background continues through the title row and that the window buttons and editing shortcuts work.

Repeat with a high-contrast window behind Praxis, both sidebar widths, both themes and Full, Sidebar and Off modes. Check that the underlying text and separators stay out of the chat. Headless renderer tests cannot exercise the Windows desktop compositor.
