# Firefox

The Firefox add-on sends selected web-page context to OMP only when you explicitly invoke it. It supports Firefox 142 or newer. Install **OMP Send Context** from the [Mozilla Add-ons listing](https://addons.mozilla.org/en-CA/firefox/addon/omp-send-context/); the add-on, OMP plugin, and Linux native-messaging host are separate components.

## Send page context

On an ordinary `http://` or `https://` page:

1. Select text.
2. Press `Ctrl+Alt+J` (Linux/Windows) or `Command+Alt+J` (macOS), or open the page context menu and choose **Send selection and link to OMP**.
3. Check the active OMP prompt. For a different binding, use Firefox's **about:addons → Manage Extension Shortcuts**. A custom binding takes precedence over the suggested default. For a shortcut that a website cannot intercept, see the [GNOME desktop handoff](gnome-shell.md#use-one-desktop-shortcut-in-firefox-and-ptyxis-candidate).

A generic web page packet contains the document title when available, the page URL, and selected text in a fenced block under `## Web page`. On GitHub pull-request pages, the packet uses `## GitHub` and can include a selected diff file, version (`original` or `modified`), change kind, lines, a permalink, and a head commit SHA only when the page exposes it. The URL is retained even when the richer diff metadata is unavailable.

Firefox-protected pages (including Firefox internal pages and AMO), `file:` pages, unsupported URLs, and empty selections are rejected without delivery. The add-on does not request local-file access. It requests access to ordinary HTTP(S) pages so the shortcut works without first clicking the toolbar button.

## Install the Linux native-messaging host

On Ubuntu 26.04 (Resolute) `amd64`, install `omp-send-context-firefox-host` through APT from the project's Open Build Service (OBS) archive. See the [archive and upgrade verification](https://github.com/klondikemarlen/omp-send-context/issues/206#issuecomment-7292554832) and the [system Firefox delivery check](https://github.com/klondikemarlen/omp-send-context/issues/206#issuecomment-7292639366) for the first OBS release.

1. Download the project's [`omp-send-context.sources`](https://raw.githubusercontent.com/klondikemarlen/omp-send-context/main/docs/product/omp-send-context.sources). It embeds the archive key in `Signed-By`, so the key is trusted only for this source. The verified key fingerprint is `9CB2 A1E5 FD2D 8AAB 09E2 F7EF 63D3 9F6D FDEC F84E`.
2. From the directory containing the downloaded file, add it and refresh APT. If the old Launchpad PPA is configured, leave it enabled for now.

   ```bash
   sudo install -m 0644 omp-send-context.sources /etc/apt/sources.list.d/omp-send-context.sources
   sudo apt update -o APT::Update::Error-Mode=any
   apt-cache policy omp-send-context-firefox-host
   ```

3. In the `apt-cache policy` version table, require OBS to be the only archive listed for the candidate version. Look for `download.opensuse.org/repositories/home:/klondikemarlen:/omp-send-context/xUbuntu_26.04`. If replacing the PPA install, also require the candidate to be newer than the version on the `Installed:` line (compare Debian versions with `dpkg --compare-versions CANDIDATE gt INSTALLED`, substituting the listed versions). Stop if the refresh or either applicable check fails. Otherwise install and confirm the version printed by `dpkg-query` matches the candidate:

   ```bash
   sudo apt install omp-send-context-firefox-host
   dpkg-query -W omp-send-context-firefox-host
   ```

4. After verifying the OBS installation, you can disable the old `ppa:klondikemarlen/omp-send-context` entry in `/etc/apt/sources.list.d/`. For a deb822 `.sources` file, set `Enabled: no` in its PPA stanza; for a `.list` file, comment out only the PPA line. Refresh APT and check that `apt-cache policy omp-send-context-firefox-host` still lists OBS. The old archive remains available but does not receive new releases.

For system Firefox, restart the browser and send a known text selection to a fresh OMP prompt. Confirm the selection arrives in the prompt without pasting from the clipboard. If it does not, use the [native host QA checks](/docs/qa-scenarios/firefox.md#check-native-host-registration) to diagnose registration. For Firefox installed through Snap or Flatpak, install the sandbox proxy and register its per-user manifest:

```bash
sudo apt install xdg-native-messaging-proxy
omp-send-context-install-firefox-host --sandboxed
```

Run `omp-send-context-install-firefox-host --sandboxed` as your normal desktop user, not with `sudo`. On other distributions install the equivalent `xdg-native-messaging-proxy` package when needed. Review the [proxy security warning](https://github.com/flatpak/xdg-native-messaging-proxy#readme) before enabling it.

For development or on other distributions, [set up Node.js 20 or newer](/docs/qa-scenarios/firefox.md#prerequisites) and install from a checkout:

```bash
# System Firefox
npm run install:firefox-host

# Snap or Flatpak Firefox, after installing xdg-native-messaging-proxy
npm run install:firefox-host -- --sandboxed
```

The checkout installer creates `~/.local/share/omp-send-context/omp_send_context-host` and registers `~/.mozilla/native-messaging-hosts/omp_send_context.json`. The manifest allowlists the extension ID `omp-send-context@klondikemarlen.github.io`. Do not copy it into `~/snap/firefox/` or another sandbox-private directory; the proxy discovers the normal host-manifest location.

The optional GNOME handoff uses a second allowlisted native host, `omp_send_context_desktop`, in the same manifest directory. For checkout installs, its executable needs `/usr/bin/python3` with Gio (`python3-gi` and `gir1.2-glib-2.0` on Ubuntu). It carries shortcut requests, not selected text. Ordinary Firefox sends do not need this receiver.

After host registration, start a fresh OMP process and restart Firefox if it has not picked up the registration. Native delivery requires both the Firefox add-on and this host. For troubleshooting delivery, see [Troubleshooting](troubleshooting.md).

## Choose the OMP terminal

Run `/ide` in the intended OMP terminal, then send the selected page context. This selects that console once; later real activity in another console can change the destination. Both native-host installation routes discover the most recently active live console, including across other `omp` or `ompi` instances starting, stopping, or restarting in the background.

If Firefox still delivers to another terminal after `/ide`, update the **native host**, not only the OMP plugin or Firefox add-on. For an APT installation, repeat the [APT candidate and install checks](#install-the-linux-native-messaging-host) before updating. For the checkout installation, update the checkout used by its launcher. Restart Firefox if it retains an older host connection. See the [multiple-session QA scenario](/docs/qa-scenarios/firefox.md#7-multiple-omp-sessions) for the routing acceptance check.

## Clipboard fallback

When the native host is unavailable or rejects delivery, the add-on copies the exact prompt packet to the clipboard and reports that native delivery was unavailable. This keeps context sending usable without the host, but does not establish that native delivery works. When native delivery is successful, the session debug log contains `native:succeeded`.

## Logging and privacy

The add-on does not send page data automatically, persist captured page context, or collect telemetry. Firefox's manifest declares no required data collection. Page context is captured for an explicit send action and delivered locally through native messaging; if native delivery fails, the exact packet is copied to the clipboard. The host accepts only `http://127.0.0.1:<port>` bridge endpoints and does not log prompts or bearer tokens. Firefox does not receive the bridge token.

The toolbar popup lets you enable opt-in, session-only debug logging. Entries disappear when Firefox restarts. With logging enabled, the **Copy OMP Send Context debug log** action exports bounded stage and error codes plus extension version and source-commit provenance. It does not include selected text, page URLs or titles, prompts, bridge state, or bearer tokens. Debug output exists to help diagnose delivery failures; it is not a page-context history.

## Temporary installation for local testing

For development only, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `firefox/manifest.json`. Firefox removes temporary add-ons when it restarts. For release acceptance procedures, use the [Firefox manual QA scenario](../qa-scenarios/firefox.md).
