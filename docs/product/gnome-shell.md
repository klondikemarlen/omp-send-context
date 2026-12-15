# GNOME Shell: Ptyxis and Firefox context

The [OMP Send Context GNOME extension](https://extensions.gnome.org/extension/10625/omp-send-context/) lets you assign one desktop shortcut for Ptyxis and opt-in Firefox. [Version 14](https://extensions.gnome.org/review/80002/) is the current approved release for **GNOME Shell 50**. Its version is independent of the OMP plugin and Firefox add-on versions.

[Version 14 adds shortcut Preferences and Firefox support](/CHANGELOG.md#gnome-shell-companion-v14) to the earlier Ptyxis-only releases. It does not capture selections from other desktop applications. Use the [editor extension](editor.md) for VS Code or Devin Desktop.

## Install

1. Install the OMP plugin in the same desktop account:

   ```bash
   omp plugin install github:klondikemarlen/omp-send-context
   ```

2. Start a fresh OMP process. See the [editor guide](/docs/product/editor.md#install-or-update) for OMP requirements and updates.
3. Install the companion from its [GNOME Extensions listing](https://extensions.gnome.org/extension/10625/omp-send-context/) on GNOME Shell 50. For a manual download, select Shell 50 and extension version 14, then install that downloaded ZIP:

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

On a fresh installation, no shortcut is assigned. Upgrading keeps an existing shortcut.

1. In the **Extensions** app, open **Preferences** for **OMP Send Context**.
2. Under **Desktop Shortcut**, select **Change…** and press the keys you want. **Esc** cancels recording; **Clear** removes the shortcut.

Do not add a second binding in GNOME's **Settings → Keyboard → Custom Shortcuts**. Version 14 claims the configured shortcut only while Ptyxis or Firefox is focused. Other applications can use the same keys for their own shortcuts.

## Send context

### Send from Ptyxis

1. Leave a fresh OMP prompt open in the same account. With multiple consoles, run `/ide` in the intended receiving console; later supported terminal activity can change that selection. See [terminal routing](/docs/product/troubleshooting.md).
2. Focus Ptyxis and freshly select harmless terminal text with the mouse. Keep that window focused until delivery completes.
3. Press your configured shortcut once.
4. Confirm the **Context sent to OMP.** notification and one handoff in the intended OMP prompt. Review the text before submitting it to your model.

The handoff includes application identity, window title, and bounded selected text. It does not invent file paths, browser URLs, diagnostics, or line ranges. If Ptyxis delivery fails, GNOME shows a notification and does not copy the packet to your clipboard.

### Send from Firefox

1. Install Firefox add-on **1.8.32 or newer** and [Linux native host **1.7.6 or newer**](firefox.md#install-the-linux-native-messaging-host), including sandbox registration if you use Snap or Flatpak. Restart Firefox after upgrading the host.
2. In exactly one Firefox profile, open the add-on's toolbar popup and enable **Allow the GNOME shortcut in Firefox**. Choose **Reconnect** if the receiver was installed after Firefox started.
3. Focus Firefox, select text on an eligible web page, and press your configured desktop shortcut. The add-on supplies the selection and page link. Review the handoff in OMP, or paste it from the clipboard if the add-on reports clipboard fallback.

Version 14 with native host **1.7.7 or newer** can tell you when Firefox declined before sending, for example after you switched tabs. If delivery is unconfirmed, check OMP before trying again. The companion does not retry automatically. The Firefox add-on's own context-menu command remains available without GNOME handoff.

## Selection and privacy limits

PRIMARY is the desktop selection buffer, not the ordinary copy/paste CLIPBOARD. The companion reads PRIMARY for Ptyxis, not Firefox. Its focus check does not prove which application owns the text: a previous selection can survive a focus change. Always make a new selection in the focused Ptyxis window immediately before invoking the shortcut, and inspect the inserted handoff.

The companion reads PRIMARY only when you invoke its shortcut in a recognized Ptyxis window. It does not monitor selections in the background or substitute CLIPBOARD content. Selected text and window titles can contain secrets; use non-sensitive content and review the handoff before sending it to a model. Delivery uses the same account's authenticated local OMP bridge.

## Update or remove

Let GNOME download compatible store updates for your next login, or [stage a downloaded release ZIP](#install) without interrupting a working session. After logging back in, confirm the version and state with `gnome-extensions info` as above. Update the OMP plugin separately and restart its consoles.

To remove the companion:

```bash
gnome-extensions uninstall omp-send-context-gnome@klondikemarlen.github.io
```

For contributor candidates, native-runtime checks, and separate-account desktop acceptance, use the [GNOME QA guide](/docs/qa-scenarios/gnome-shell.md). Future uploads still require the [maintainer approval gate](/docs/workflows/release.md#gnome-shell-companion).
