# VS Code-compatible editor

Use the editor client to send a selection from the focused text editor in VS Code or Devin Desktop. In version 2.12.1 the default is `Ctrl+Alt+J` on Linux and Windows, or `Cmd+Alt+J` on macOS. Version 2.7.3 uses `Ctrl+Alt+K` or `Cmd+Alt+K`. To check or change the binding for your installation, find **OMP Context: Insert Editor Context** in Keyboard Shortcuts.

## Install or update

Install [`klondikemarlen.omp-send-context`](https://marketplace.visualstudio.com/items?itemName=klondikemarlen.omp-send-context) through the Extensions view or CLI. It requires VS Code 1.94 or newer and also works in Devin Desktop. The name changed from **Oh My Pi Send Context** (2.7.3) to **OMP Send Context** (2.12.1); the ID did not change.

```bash
# Devin Desktop
devin-desktop --install-extension klondikemarlen.omp-send-context --force

# VS Code
code --install-extension klondikemarlen.omp-send-context --force
```

Marketplace installs normally update automatically unless extension auto-update is disabled. To check the installed version in Devin Desktop:

```bash
devin-desktop --list-extensions --show-versions | grep '^klondikemarlen.omp-send-context@'
```

The editor extension and OMP plugin are separate installs. For direct delivery, run OMP in the same environment as the editor extension host so the client can reach its local bridge. Install or update the OMP plugin from GitHub with:

```bash
omp plugin install github:klondikemarlen/omp-send-context
```

If the old `omp-vscode-context` package is installed, uninstall it once before installing the renamed package:

```bash
omp plugin uninstall omp-vscode-context
omp plugin install github:klondikemarlen/omp-send-context
```

After changing the OMP plugin, restart every running OMP console. On OMP 18.11.1, `/reload-plugins` refreshes plugin resources but does not replace this extension's loaded JavaScript module. The supported OMP runtime floor is 16.3.7; Linux focus routing requires OMP 16.5.1 or newer.

## Choose what the shortcut sends

Configure these in **Settings → Extensions → OMP Send Context for VS Code** (or in settings JSON):

- `ompContext.insertMode`: controls `Ctrl+Alt+J` / `Cmd+Alt+J`.
  - `agentHandoff` (default) inserts a bounded `# OMP Agent Handoff` packet with the active editor reference and workspace root.
  - `editorContext` inserts the smaller active-file/selection prompt.
- `ompContext.contentMode`: controls how selected text is represented in either mode.
  - `inline` (default) includes the `@file#LxCy-LxCy` reference and selected text in a fenced code block. This preserves the selection directly in the prompt, subject to the handoff packet's byte limit.
  - `reference` sends only the file/selection reference, allowing OMP to read the file instead.
- `ompContext.handoffIncludeDiagnostics`: includes VS Code diagnostics in handoff packets; default is `false`.

The separate **OMP Context: Insert Agent Handoff Packet** command is a one-time handoff override even when the shortcut is configured for `editorContext`.

Advanced settings:

- `ompContext.endpoint`: optional pinned loopback endpoint (`http://127.0.0.1:<port>`). Empty (default) discovers the most recently active live OMP console. A configured endpoint remains pinned and uses that console's discovered credentials; it does not fall back to an arbitrary default port.
- `ompContext.handoffMaxBytes`: maximum handoff packet size; default `20000` bytes.
- `ompContext.handoffMaxDiagnostics`: maximum included diagnostics when diagnostics are enabled; default `20`.

## Multiple OMP terminals

Each OMP terminal has its own authenticated local bridge. The editor extension discovers the most recently active live console and checks process identity before sending, so a restarted console or reused port is not silently treated as the same target.

Terminal focus-in and keyboard activity on Linux can select the current console. Starting, restarting, or switching a session does not itself claim routing; reconnecting a background console must not overwrite newer activity elsewhere. Closing the selected console promotes the most recently active live survivor. Use `/ide` in a terminal to select that console once and restore its enabled autofocus listener. `/ide` does not pin future routing: activity in another console may select it next. An explicit autofocus opt-out remains disabled.

Use `/ide status` to display the loaded plugin version and endpoint. In the TUI, type `/ide ` and press Tab to complete `status`.

Read-only `GET /health` metadata also exposes the running bridge's loaded version, PID, and routing protocol for instance controllers. This does not select a terminal, unlike typing a command in its editor. Version-list integration is tracked in [omp-instance-control #58](https://github.com/klondikemarlen/omp-instance-control/issues/58); `/ide status` remains available in both native and wrapped consoles.

On Linux, **Claim IDE context on focus** in OMP **Settings → Plugins → omp-send-context** is enabled by default. Set it to `false` to disable automatic routing, or launch OMP with `--claim-ide-context-on-focus` to force it on for that process. The setting takes effect without a reload and does not turn off focus notifications used by other plugins.

In GNOME with Ptyxis, displaying a linked terminal tab while Firefox has keyboard focus should leave the destination unchanged. Send Context checks whether Ptyxis has an active window before accepting a terminal focus report. If that check is unavailable, type in the intended terminal or select it with `/ide`. This check distinguishes applications, not windows within one Ptyxis process.

Focus-out never selects a console, including the first report after startup. Keyboard input selects a console, but terminal capability replies and mouse reports do not: hovering over an unfocused terminal is not keyboard focus. Enabled autofocus automatically restores its input subscription after a cancelled session transition, even when another plugin cancels before Send Context receives any switch hook. A terminal already focused before reporting begins needs keyboard input or a subsequent focus-in to establish activity. With a multiplexer, forward xterm focus reports if focus-only routing is needed; otherwise keyboard interaction and `/ide` remain available.

`ompi` restarts replace the OMP child in the same terminal. Its instance-control identity and this plugin's bridge identity are separate; restarting one must not require reconnecting other terminals. Upgrade every existing console once to Send Context 2.8.0 or newer: older processes can use an activity clock that falls behind after suspend. After that baseline, different package versions can coexist when they preserve routing protocol 1; matching package versions are not required. Updating `ompi`, the Firefox add-on, or the native host does not replace this OMP plugin.

Optional [global routing diagnostics](/docs/product/troubleshooting.md#global-routing-diagnostics) records passive metadata across updated consoles using one on/off setting. It is disabled by default and does not change terminal selection.

After updating the extension or OMP plugin, restart every OMP console and reload the editor window so existing processes do not continue using code loaded before the update.

## Privacy and delivery

Sending is explicit. The handoff packet may include selected text, local workspace paths, and—only when enabled—VS Code diagnostics. Obvious `token=`, `secret=`, `password=`, `apiKey=`, and `authorization=` diagnostic values are redacted, but review the prompt before submitting sensitive workspace data.

If the OMP bridge cannot be reached, the extension copies the same context packet to the clipboard. For delivery issues see [Troubleshooting](troubleshooting.md).
