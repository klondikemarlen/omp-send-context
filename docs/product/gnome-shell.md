# GNOME Shell: Ptyxis context

The [OMP Send Context GNOME extension](https://extensions.gnome.org/extension/10625/omp-send-context/) sends PRIMARY selections while a Ptyxis window is focused. [Version 10](https://extensions.gnome.org/review/79349) is available for **GNOME Shell 50**. GNOME's extension version is independent of the OMP plugin version.

The published v8 and v10 companions capture only from Ptyxis. The [Firefox handoff candidate](#use-one-desktop-shortcut-in-firefox-and-ptyxis-candidate) delegates to the Firefox add-on; it does not make GNOME a general desktop capture tool. Use the editor integration for VS Code and Devin.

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

4. Log out and back into this desktop account after installation so a fresh GNOME Shell discovers the extension. Installing a replacement ZIP or disabling/re-enabling an extension does not replace code already imported by the running Shell.
5. Enable it and inspect the installed version and state:

   ```bash
   gnome-extensions enable omp-send-context-gnome@klondikemarlen.github.io
   gnome-extensions info omp-send-context-gnome@klondikemarlen.github.io
   ```

Use the published ZIP, not `npm run install:gnome`, for a released installation. The repository command builds a local development candidate.

## Configure your shortcut

**With the preferences-enabled candidate**, open **Extensions → OMP Send Context → Preferences**. Under **Desktop Shortcut**, choose **Change…** and press your new combination, for example **Ctrl+Alt+Shift+J**. Press **Escape** to keep the old binding, or choose **Clear** to unassign it. Opening preferences does not change your binding.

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

GNOME grabs this shortcut globally. Keep it distinct from the Firefox and editor commands (`Ctrl+Alt+J` by default on Linux). Changing the example from K to J does not change your saved desktop shortcut. The released Ptyxis-only companion does not forward keys to other applications.

### Use one desktop shortcut in Firefox and Ptyxis (candidate)

This requires a GNOME companion with Firefox handoff support, Firefox add-on 1.8.32 or later, and the Linux desktop receiver included with native host 1.7.6 or later. Updating Firefox alone does not add handoff support to an older GNOME companion. Follow the [Firefox host setup](firefox.md#install-the-linux-native-messaging-host), including registration for sandboxed Firefox.

Select **Allow the GNOME shortcut in Firefox** in **one** Firefox profile’s OMP Send Context popup. In Firefox, select a line on a GitHub diff and press your configured **desktop** shortcut. Firefox builds and delivers the same rich handoff as its own command; the website never receives the desktop key and GNOME never reads the browser selection. In Ptyxis, the same shortcut keeps its terminal behavior. Other applications are ignored. If the receiver is unavailable, use **Reconnect** after installing the host. If several profiles are connected, turn off the option in all but one. The Firefox context menu still works without desktop routing.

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
