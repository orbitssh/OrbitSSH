# OrbitSSH Android · Midnight

This is the current Android design specification. The mobile UI shares the desktop OrbitSSH Midnight design language; it is not a scaled-down desktop layout. Mac, Windows and Linux layouts are unchanged.

## Source of truth

Use the desktop Midnight preset in [uiThemes.ts](infrastructure/config/uiThemes.ts) and the paired `ui-midnight` terminal in [modern.ts](infrastructure/config/terminalThemes/modern.ts). The Android token mirror is [design.tokens.json](design.tokens.json); runtime colors and typography live in the shared Compose theme and the terminal bundle. Keep those role values in sync. Use the original OrbitSSH artwork (`public/icon.png`) without recoloring.

## Surfaces and type

Use a blue-gray canvas, lightly outlined panels, neutral secondary controls, and Orbit blue for the primary action and active indicators. On blue use dark ink. The terminal has its own background, foreground, selection and cursor colors. Prefer the Android system sans for labels, system monospace for connection details and terminal data. Do not change the case of hostnames, user-entered text, terminal commands, or file paths.

## Mobile layout

- **Hosts:** brand bar, a short centered Add host button, search, desktop-style underlined All/Favorites/Recent tabs; name above the address; favorites on the trailing edge.
- **Host form:** back affordance, one bordered form, username and port beside each other when room permits, compact Save/Cancel. Keep Delete confirmation and the explicit SSH authentication flow.
- **Sessions:** show only actual live connections. Keep the desktop visual treatment without implying Android supports multiple open sessions in this build.
- **Terminal:** short header with host/status and Files/Disconnect; retain actual terminal area and touch shortcuts with horizontal scrolling. Do not remove clipboard safeguards.
- **SFTP:** one directory at a time; short Upload, up/path/refresh, distinct empty/loading/error handling, and icons plus textual file names. No desktop two-pane imitation.
- **Settings / lock:** simple local-security panel and readable app-lock forms. The unlock view looks the same for either configured password and does not reveal the selected workspace.

Use at least 48 dp interactive targets; the visible chrome can be smaller. Let text reflow at increased system font scale. Keep the app usable without an account. No decorative charts or metrics, no new sync or team controls in this styling update.
