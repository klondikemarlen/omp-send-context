# GNOME Shell: Ptyxis context

The [OMP Send Context GNOME extension](https://extensions.gnome.org/extension/10625/omp-send-context/) sends PRIMARY selections while a Ptyxis window is focused. [Version 10](https://extensions.gnome.org/review/79349) is available for **GNOME Shell 50**. GNOME's extension version is independent of the OMP plugin version.

The published v8 and v10 companions capture only from Ptyxis. Use the Firefox add-on for browser selections and the editor integration for VS Code and Devin.

[Version 14 release notes](/CHANGELOG.md#gnome-shell-companion-v14) cover the Firefox handoff, shortcut Preferences, and more reliable Ptyxis selection. [GNOME received v14 for review](https://extensions.gnome.org/review/80002/) after the fixes requested in the [v13 review](https://extensions.gnome.org/review/79605/). These changes are not in the public v10 download.

## Install

1. Install the OMP plugin in the same desktop account:

   ```bash
   omp plugin install github:klondikemarlen/omp-send-context
   ```

2. Start a fresh OMP process. See the [editor guide](/docs/product/editor.md#install-or-update) for OMP requirements and updates.
3. Install the companion from its [GNOME Extensions listing](https://extensions.gnome.org/extension/10625/omp-send-context/) on GNOME Shell 50. For a manual download, select Shell 50 and extension version 10, then install that downloaded ZIP:

   ```bash
   gnome-extensions install /path/to/downloaded.shell-extension.zip
   ```

4. A first installation through the website can activate immediately. If Shell has not discovered a manually installed ZIP, it will discover it at your next normal login.
5. Enable it and inspect the installed version and state:

   ```bash
   gnome-extensions enable omp-send-context-gnome@klondikemarlen.github.io
   gnome-extensions info omp-send-context-gnome@klondikemarlen.github.io
   ```

Use the published ZIP for a released installation. Without a ZIP argument, `npm run install:gnome` builds and installs the current checkout instead.

**Already using the shortcut?** Avoid the website’s **Update** button or an uninstall/reinstall during an active session. On GNOME Shell 50, the [website update handler](https://github.com/GNOME/extensions-web/blob/3ec607f022c4795918d8acf2ce95ea9084fa6375/sweettooth/static/js/extensions.js#L193-L242) can remove the working extension before [Shell refuses to import the replacement](https://github.com/GNOME/gnome-shell/blob/50.1/js/ui/extensionSystem.js#L400-L474). Once that happens the extension cannot restore its own shortcut. Installing another ZIP on disk is not proof of recovery; check the running state with `gnome-extensions info`.

For a store installation, you can leave an active companion alone. When extension updates are enabled, GNOME Shell 50’s [routine background check](https://github.com/GNOME/gnome-shell/blob/50.1/js/ui/extensionSystem.js#L74-L94) downloads available updates for a later session. You do not need to click the website’s **Update** button to trigger that check.

To update from a downloaded release ZIP without interrupting a working session, run this from the project checkout:

```bash
node bin/gnome install /path/to/downloaded.shell-extension.zip
```

Keep using the current shortcut. At your next normal login, Shell loads the files on disk; it does not reload them in the running session. If a GNOME update is already pending for this companion, the project installer leaves it alone. If GNOME queues a store update afterward, [Shell applies that update before loading extensions](https://github.com/GNOME/gnome-shell/blob/50.1/js/ui/extensionSystem.js#L654-L679), so you may get the store version instead of the local ZIP. Neither path repairs a session already in `ERROR`.

## Configure your shortcut

There is no shortcut assigned by default. GNOME's **Settings → Keyboard → Custom Shortcuts** launches commands; do not add a second binding there.

**Released versions 8 and 10** do not include the preferences window. To configure those versions from a terminal:

```bash
UUID='omp-send-context-gnome@klondikemarlen.github.io'
SCHEMA_DIR="$HOME/.local/share/gnome-shell/extensions/$UUID/schemas"

GSETTINGS_SCHEMA_DIR="$SCHEMA_DIR" \
  gsettings set org.gnome.shell.extensions.omp-send-context \
  desktop-shortcut "['<Control><Alt><Shift>j']"

GSETTINGS_SCHEMA_DIR="$SCHEMA_DIR" \
  gsettings get org.gnome.shell.extensions.omp-send-context desktop-shortcut
```

GNOME reserves the shortcut globally, even in applications the companion ignores. Versions 8 and 10 handle only Ptyxis: if you also want the independent Firefox or editor command on **Ctrl+Alt+J**, choose a different desktop shortcut. The Firefox context menu remains available.

## Send context

1. Leave a fresh OMP prompt open in the same account. With multiple consoles, run `/ide` in the intended receiving console; later supported terminal activity can change that selection. See [terminal routing](/docs/product/troubleshooting.md).
2. Focus Ptyxis and freshly select harmless terminal text with the mouse. Keep that window focused until delivery completes.
3. Press your configured shortcut once.
4. Confirm the **Context sent to OMP.** notification and one handoff in the intended OMP prompt. Review the text before submitting it to your model.

The handoff includes application identity, window title, and bounded selected text. It does not invent file paths, browser URLs, diagnostics, or line ranges. Delivery failures produce a notification; unlike the editor and Firefox clients, the GNOME companion does **not** copy a fallback packet to CLIPBOARD.

## Selection and privacy limits

PRIMARY is the desktop selection buffer, not the ordinary copy/paste CLIPBOARD. This version checks that Ptyxis is focused, but the global PRIMARY API does not prove which application owns the text. A previous selection can survive a focus change. Always make a new selection in the focused Ptyxis window immediately before invoking the shortcut, and inspect the inserted handoff; do not rely on the focus check as a selection-provenance guarantee.

The companion reads PRIMARY only when you invoke its shortcut in a recognized Ptyxis window. It does not monitor selections in the background or substitute CLIPBOARD content. Selected text and window titles can contain secrets; use non-sensitive content and review the handoff before sending it to a model. Delivery uses the same account's authenticated local OMP bridge.

## Update or remove

Use GNOME Extensions to obtain compatible approved updates. For a downloaded replacement ZIP, use `gnome-extensions install --force /path/to/downloaded.shell-extension.zip`, then log out and back in before exercising the new code. Verify the installed version and state with `gnome-extensions info` as above. Update the OMP plugin separately and restart its consoles.

To remove the companion:

```bash
gnome-extensions uninstall omp-send-context-gnome@klondikemarlen.github.io
```

For contributor candidates, native-runtime checks, and separate-account desktop acceptance, use the [GNOME QA guide](/docs/qa-scenarios/gnome-shell.md). Future uploads still require the [maintainer approval gate](/docs/workflows/release.md#gnome-shell-companion).
