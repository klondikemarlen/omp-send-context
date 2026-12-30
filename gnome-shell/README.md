# GNOME Shell Companion

This directory owns the GNOME Shell companion candidate. See the [GNOME product guide](/docs/product/gnome-shell.md) for released installation, shortcuts, and selection limits.

The companion reads global PRIMARY selection while a recognized Ptyxis window is focused and sends it through the active OMP bridge. The focus check does not establish selection ownership. It does not patch or inject into Ptyxis; Ptyxis has no supported plugin ABI for this integration. Firefox owns its own selection. For the shared shortcut and Firefox opt-in released in version 14, follow the [product guide](/docs/product/gnome-shell.md#configure-your-shortcut). The current metadata targets GNOME Shell 50.

## Send a desktop application selection (candidate)

This candidate was tested with OMP Send Context 2.11.0 loaded in OMP. Select text in LibreOffice Writer or GNOME Text Editor, keep the window focused, and press the configured shortcut once. On success the prompt contains a **GNOME desktop application** handoff. The companion does not use the clipboard for these applications. If accessibility cannot supply a stable selection, it sends nothing, shows no error banner, and records a diagnostic reason without the selected text or window title.

The `blocked-applications` GSettings key contains exact desktop IDs (for example, `code.desktop`). Adding an application releases the shortcut there, even if its window is already focused. It also disables the companion’s Tern integration for `so.stencil.tern.desktop`. Firefox and Ptyxis retain their dedicated routes.

## Use Tern on GNOME (candidate)

This requires the matching checkout’s GNOME companion, **not** the published v14. In a separate test account, follow [candidate setup](/docs/qa-scenarios/gnome-shell.md#test-the-exact-candidate-zip) with OMP Send Context 2.13.0 and install the window plugin from that checkout:

```bash
tern plugin install "$PWD/tern"
tern plugin list
```

Use local Linux Tern 1.0.7 windows with `gjs` on PATH. Start fresh OMP consoles with autofocus on. Focus the destination OMP tab or split, then switch to Firefox or your editor and send as usual. For terminal output, select text in a local Tern terminal and press the configured GNOME shortcut. Review the handoff in the last active OMP draft. Nothing is submitted.

The plugin can also quote selections Tern exposes as agent text, not arbitrary interface text, file or diff blocks, or remote panes. An empty or unsupported selection never falls back to another pane or the clipboard. If a pane has no OMP receiver it does not become a destination. Without the plugin, ordinary terminal reporting still works but can miss tab returns; use `/ide` to select your console explicitly. Remove the window plugin with `tern plugin remove omp-send-context`.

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
