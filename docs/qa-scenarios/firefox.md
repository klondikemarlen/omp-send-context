# Firefox Manual QA

Use this guide to verify the Firefox web-page context client and its automatic OMP delivery path. The test covers the user-visible flow that unit tests cannot prove.

## Prerequisites

- Node.js 20 or newer.
- Firefox 142 or newer, matching the extension's declared minimum.
- A GitHub account that can open the target pull request and its **Files changed** view for cases 2–4.
- OMP with the repository plugin installed:

  ```bash
  omp plugin install github:klondikemarlen/omp-send-context
  omp plugin list
  ```

Confirm `omp-send-context@2.0.0` or newer is listed.

- A local checkout with dependencies installed:

  ```bash
  npm ci
  npm test
  npx web-ext lint --source-dir firefox --ignore-files 'native-host/**' 'native-host/' 'scripts/**' 'scripts/'
  ```

- **Native-host installation:** Follow the [Firefox setup guide](/docs/product/firefox.md#install-the-linux-native-messaging-host) for the OBS package on Ubuntu 26.04 (Resolute) `amd64`, sandbox proxy registration for Snap or Flatpak, or the source-checkout install.

### Check Native Host Registration

For a clean system Firefox test of the APT package, use a user without a checkout manifest. Compare the installed files with the [Debian install rules](/firefox/native-host/debian/rules) and the [recorded OBS package check](https://github.com/klondikemarlen/omp-send-context/issues/206#issuecomment-7292554832):

```bash
dpkg -S /usr/lib/mozilla/native-messaging-hosts/omp_send_context.json /usr/bin/omp-send-context-native-host
cat /usr/lib/mozilla/native-messaging-hosts/omp_send_context.json
```

Require `omp-send-context-firefox-host` to own both paths. Require the manifest's `path` to name the packaged executable and its `allowed_extensions` to include the ID in [`firefox/manifest.json`](/firefox/manifest.json). Stop on a mismatch.

For the checkout path, confirm the active manifest points to the executable launcher at `~/.local/share/omp-send-context/omp_send_context-host`. Both manifests must allowlist `omp-send-context@klondikemarlen.github.io`. Do not place the manifest in a Snap/Flatpak-private directory. Reload the add-on or fully restart Firefox if the new registration is not picked up live; start a fresh OMP process and require `native:succeeded` in the debug log for native-delivery QA. Clipboard fallback alone does not pass the native-delivery gate. The [recorded system Firefox check](https://github.com/klondikemarlen/omp-send-context/issues/206#issuecomment-7292639366) does not establish sandbox proxy coverage.

The `selenium-webdriver` development dependency is available for driver-based browser automation. Selenium Manager obtains a compatible geckodriver when the test environment permits it; these manual steps remain the source of truth for user-visible acceptance.

## Fresh-profile setup

Run the extension from a temporary Firefox profile:

```bash
npx web-ext run \
  --source-dir firefox \
  --firefox-binary /snap/firefox/current/usr/lib/firefox/firefox \
  --url https://github.com/OWNER/REPOSITORY/pull/NUMBER/files
```

For Snap Firefox, use the native binary rather than the `/usr/bin/firefox` wrapper:

```bash
--firefox-binary /snap/firefox/current/usr/lib/firefox/firefox
```

The wrapper can start Firefox successfully but prevent `web-ext` from connecting to its temporary remote-debugging endpoint.

If the pull request requires authentication, sign in to the temporary profile before testing. Alternatively, open `about:debugging#/runtime/this-firefox`, select **Load Temporary Add-on**, and choose `firefox/manifest.json`.

Start a fresh OMP process after the native host is installed. Keep its prompt visible.

To capture diagnostics for this release, open the add-on toolbar popup and enable session-only debug logging. After reproducing a failure, use the page context menu item **Copy OMP Send Context debug log**. The exported log contains bounded stage/error codes only; it does not contain selected text, URLs, titles, prompts, bridge state, or bearer tokens. Debug entries disappear when Firefox restarts.

The copied log includes `Extension version`, `Source commit`, and bounded debug entries. `Source commit` is the full SHA for a clean release build, `uncommitted` for a dirty development tree, or `unknown` when Git provenance cannot be resolved; it never includes selected text, URLs, prompts, bridge state, or bearer tokens.

## Test cases

### 1. Generic page context-menu delivery

1. Open an ordinary `https://` or `http://` page, such as an article or local development page. Do not use Firefox-protected pages such as AMO.
2. Select a sentence or code fragment.
3. Open the Firefox page context menu.
4. Choose **Send selection and link to OMP**.
5. Inspect the active OMP prompt.

Expected:

- The prompt contains `# OMP Agent Handoff` and a `## Web page` section.
- It contains the selected text in a fenced block, the document title, and the page URL.
- The packet appears once in the active OMP session.
- Firefox does not display a token, local bridge path, or selected text in diagnostics.

### 2. GitHub context-menu delivery

1. Open the pull request's **Files changed** tab.
2. Select one or more lines of source code.
3. Open the Firefox page context menu.
4. Choose **Send selection and link to OMP**.
5. Inspect the active OMP prompt.

Expected:

- The prompt contains `# OMP Agent Handoff`.
- It contains a `## GitHub` section.
- It contains the selected source text in a fenced block.
- It contains a GitHub pull-request or line/permalink URL.
- The packet appears once in the active OMP session.
- Firefox does not display a token or local bridge path.

### 3. GitHub keyboard-shortcut delivery

1. Select different source text on the same pull request.
2. Press the configured **Send selected GitHub context to OMP** shortcut. The suggested default is `Ctrl+Alt+K` on Linux and Windows, or `Command+Alt+K` on macOS.
3. Inspect the OMP prompt.

Expected: the same packet shape and single insertion as the context-menu path. The shortcut and context menu must capture the current selection, not the previous test selection.

### 4. GitHub link metadata

1. Select a line or range with GitHub's line/permalink link available.
2. Invoke the context-menu action.
3. Inspect the `## GitHub` location and the inserted URL.

Expected: the most specific available HTTP(S) GitHub link is used. If no line link is available, the pull-request page URL is used.

### 5. Clipboard fallback

1. Stop all OMP sessions in the test account so native delivery has no active destination.
2. Select source text on a pull request.
3. Invoke the shortcut or context-menu action.
4. Paste into a text editor.
5. Restart OMP after checking the fallback.

Expected:

- Firefox reports that the OMP host is unavailable and context was copied.
- The clipboard contains the exact packet that automatic delivery would have sent.
- No partial packet or stale selection is copied.

### 6. Unsupported and empty selections

1. On `about:blank`, a `file:` page, AMO, or another protected/unsupported page, invoke the shortcut.
2. On an eligible HTTP(S) page, invoke the action with no selected text.

Expected: no request is sent and a clear user-facing error appears in both cases. Existing clipboard contents remain unchanged for rejected input.

### 7. Multiple OMP sessions

1. Start one plain `omp` console and one `ompi` console in an isolated test account or HOME. Keep ordinary user consoles untouched.
2. Explicitly claim one with `/ide`, then send a unique harmless Firefox context packet.
3. Without focusing or typing in the other console, start, stop, and restart background instances. Send a different marker after each lifecycle change.
4. Run `/ide` in the other live console and send another marker. Repeat with the plain/wrapped roles reversed.
5. Close the selected console, then send a marker to the surviving live console.

Expected: each packet appears once in the intended prompt, never in another console and never submitted automatically. Background lifecycle writes must not override newer activity; later actual focus or typing may legitimately change the target because `/ide` does not pin it.

Exercise both host implementations when changing discovery: `node --test test/firefox/firefox-native-host.test.mjs` and `npm run test:firefox-native-host`. Their isolated fixtures cover stale pointers, dead/reused owners, selection changes before insertion, and ambiguous latest-owner failures. An ambiguous failure must return an error rather than deliver to an older console; do not replay that request. Include an actual framed native-message send to real OMP prompts, not only a pointer or health assertion.

## Result reporting

Record the Firefox version, OMP version, extension version, operating system, and native-host installation path without recording tokens or selected sensitive source text.

Use one result per test case:

- **PASS** — every expected observable behavior occurred.
- **FAIL** — the flow ran but an expected behavior was wrong; include the exact step and visible result.
- **BLOCKED** — the environment prevented the test from running, such as missing Firefox, unavailable GitHub access, missing native host, or Selenium Manager unable to obtain geckodriver.

A release is not interactive-QA complete until test cases 1, 2, 3, 4, and 5 pass in a fresh Firefox profile.
