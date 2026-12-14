# GNOME Shell Companion

This directory owns the GNOME Shell companion candidate. See the [GNOME product guide](/docs/product/gnome-shell.md) for released installation, shortcuts, and selection limits.

The companion reads global PRIMARY selection while a recognized Ptyxis window is focused and sends it through the active OMP bridge. The focus check does not establish selection ownership. It does not patch or inject into Ptyxis; Ptyxis has no supported plugin ABI for this integration. The current metadata targets GNOME Shell 50.

## Use one desktop shortcut in Firefox and Ptyxis (candidate)

Install the companion candidate and Firefox add-on 1.8.32 or later. Native host 1.7.6 or later supports the shortcut; use native host 1.7.7 or later to distinguish a confirmed refusal from an unknown delivery result. Follow the [native host setup](/docs/product/firefox.md#install-the-linux-native-messaging-host), including registration for sandboxed Firefox. After upgrading the host, restart Firefox so it starts the updated receiver.

1. In **Extensions → OMP Send Context → Preferences → Desktop Shortcut**, choose **Change…** and press the chord you want, for example **Ctrl+Shift+J**. Escape cancels; Clear unassigns. New installations start unassigned.
2. Enable **Allow the GNOME shortcut in Firefox** in exactly one Firefox profile. If the receiver was installed after Firefox started, choose **Reconnect**.
3. Select text in focused Firefox or Ptyxis and press the shortcut once. Firefox supplies its own selection and page metadata; Ptyxis keeps its terminal behavior. While Firefox has focus, the GNOME shortcut takes precedence over a browser shortcut such as **Ctrl+Shift+J** for Browser Console.
4. To use the same chord in Devin or VS Code, assign it to `ompContext.insertEditorContext` in the editor’s keyboard shortcuts. The companion releases the binding in excluded desktop applications; the editor receives the original keypress.

If you switch tabs in the same Firefox window before the handoff is committed, Firefox can decline it before delivery. The candidate with the updated host reports that nothing was delivered when it receives that confirmation. If the reply is lost, or either component is older, check OMP before sending again: the companion cannot distinguish that failure from an unconfirmed delivery. It does not retry automatically.

## Send a desktop application selection (candidate)

This candidate was tested with OMP Send Context 2.11.0 loaded in OMP. Select text in LibreOffice Writer or GNOME Text Editor, keep the window focused, and press the configured shortcut once. On success the prompt contains a **GNOME desktop application** handoff. The companion does not use the clipboard for these applications. If accessibility cannot supply a stable selection, it sends nothing, shows no error banner, and records a diagnostic reason without the selected text or window title.

The `blocked-applications` GSettings key contains exact desktop IDs (for example, `code.desktop`). Adding an application releases the shortcut there, even if its window is already focused. This list governs generic capture only; Firefox and Ptyxis retain their dedicated routes.

## Architecture and runtime

The companion runs in GNOME Shell’s GJS runtime. A short-lived GJS worker performs synchronous accessibility reads outside the compositor. Shell can stop that worker on timeout or disable without freezing the desktop.

Firefox owns its selected text, tab identity and delivery. Shell asks one connected receiver to prepare and commit a handoff while the original window remains focused. If the receiver refuses, Shell does not try the clipboard or accessibility. After a commit, if native delivery fails, the Firefox add-on tries to copy the handoff to the clipboard so the user can paste it into OMP.

For desktop selections:

- `extension.js` owns GNOME Shell lifecycle and focused-window interaction, including the user-invoked shortcut and notification.
- `context.js` labels each handoff by its capture route: **Ptyxis terminal** or **GNOME desktop application**. The Ptyxis label does not identify which application owns PRIMARY.
- `bridge.js` reads and validates OMP bridge state, then sends the authenticated envelope using GJS's Gio, GLib, and Soup APIs.

Each asynchronous capture is scoped to the Shell-side session that started it. Once that session is invalidated, later completions and errors are ignored rather than notifying or logging stale work. Closing the bridge client is idempotent and aborts in-flight HTTP requests; it cannot retract a handoff the local OMP bridge has already accepted.

GJS is not interchangeable with Node.js or a browser. In particular, GJS 1.88 does not provide the global `URL` used by Node and browsers. Bridge URI parsing therefore uses `GLib.Uri`; Node-only tests can miss incompatibilities with the extension's actual runtime.

## Package and discovery

The extension is packaged as a GNOME Shell ZIP with its metadata and settings schema. Installing or replacing that ZIP does not replace code already imported by the running Shell. The native-runtime checks and exact-ZIP desktop acceptance procedure are in the [GNOME Shell QA guide](/docs/qa-scenarios/gnome-shell.md); contributor checks are in the [development workflow](/docs/workflows/development.md), and publication approval remains covered by the [release workflow](/docs/workflows/release.md).
