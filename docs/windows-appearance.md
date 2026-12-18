# Windows appearance

Praxis uses the Windows 11 [Mica backdrop](https://learn.microsoft.com/en-us/windows/apps/design/style/mica) for its main window. The tint follows the theme and desktop wallpaper. Windows behind Praxis can contain high-contrast menus, separators and text. Those elements must stay out of the chat and the sidebar.

## Window and controls

- The Tauri shell starts WebView2 with the solid canvas color for the resolved theme. It enables transparency after Windows accepts Mica.
- Full mode shows the material through the chat and sidebar. Sidebar mode keeps the chat opaque. Off, high contrast and reduced transparency use solid surfaces.
- On Windows builds below 22621, or when the native material fails, Praxis uses the solid palette. The application keeps the saved preference.
- The window controls and the draggable toolbar share a 36 px height. The buttons have their own area excluded from dragging.

## Verification

The Rust and TypeScript appearance tests cover the material, theme and accessibility decisions. The shell tests cover window commands and toolbar height. A packaged startup check confirms that the renderer opens and connects to the local process.

For a visual check on Windows 11, place a window with bright text and a horizontal menu separator behind Praxis. Move it and switch focus. Check the first chat message and both sidebar widths in Full, Sidebar and Off modes. Repeat in both themes and with the window maximized. The menu must remain invisible and the window controls must stay clickable. Headless renderer tests cannot exercise the Windows desktop compositor.
