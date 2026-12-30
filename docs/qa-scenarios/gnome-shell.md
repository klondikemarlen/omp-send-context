# GNOME Shell Companion QA

This guide covers contributor candidates and release review for the GNOME Shell companion. For approved releases, use the [product installation guide](/docs/product/gnome-shell.md). Keep candidate QA in a separate local test account; do not copy credentials, OMP configuration, bridge state, or extension settings from the primary account.

## Prerequisites

Use the Node version from `.tool-versions` and the repository lockfile. The GJS bridge
scenarios require GJS plus its Soup introspection binding (`gir1.2-soup-3.0`). The full
`npm run test:gnome` check additionally needs `dbus-run-session` and `gnome-shell-test-tool`;
the current extension metadata targets GNOME Shell 50.

## What each check proves

- The native GJS bridge tests read and validate OMP state and exercise authenticated delivery in GJS against an isolated local receiver. Node-only tests do not prove this runtime boundary: GJS 1.88 has no global `URL`, which is available in Node and browsers. This distinction follows the failure recorded in [#177](https://github.com/klondikemarlen/omp-send-context/issues/177), the native-runtime fix and regressions in [#178](https://github.com/klondikemarlen/omp-send-context/pull/178), and separate-account delivery acceptance in [#157](https://github.com/klondikemarlen/omp-send-context/issues/157).
- `npm run test:gnome` runs the native bridge tests, packages the extension, checks that the ZIP excludes `schemas/gschemas.compiled`, then verifies `ACTIVE` in a disposable headless GNOME Shell. It does not exercise the real desktop, focused Ptyxis selection, shortcut handling, or insertion into the active OMP prompt.
- Desktop acceptance below tests the exact locally installed candidate ZIP in a fresh test-account Shell and a fresh OMP process. CI or headless activation is not a substitute for this manual boundary.

The `GNOME native bridge` Quality job installs GJS and Soup bindings and runs the GNOME test files. The ordinary Node suite can skip native scenarios when GJS is absent; a passing run with those skips is not evidence that GJS executed them. See the [development workflow](/docs/workflows/development.md#gnome-shell-development) for this boundary and command ownership.

## Test the exact candidate ZIP

Use an independent checkout and account for local desktop QA. Fast User Switching allows the test account's GNOME session to run while the primary account remains signed in. Keep the test account's `HOME`, OMP state, and extension settings separate; never copy provider credentials or bridge files between accounts.

Changing `HOME` or `XDG_DATA_HOME` alone does not isolate Shell-management commands. `gnome-extensions uninstall` talks to the desktop's running Shell over D-Bus and can remove that account's live extension even when installation used a disposable directory. Run enable, disable, and uninstall checks only in the separate test account's desktop session, not from a temporary-HOME shell in the primary session.

From the repository checkout in the test account, link the local OMP plugin, run the native/package check, then install the exact ZIP it produced:

```bash
npm ci
omp plugin link "$PWD"
npm run test:gnome

ZIP="$(node bin/gnome archive-path)"
sha256sum "$ZIP"
gnome-extensions install --force "$ZIP"
```

`npm run test:gnome` writes the candidate ZIP at that path. `bin/gnome` isolates the output by user ID so a separate test account does not overwrite another account's archive. `npm run install:gnome` packages again before installing; do not use it when the goal is to accept the exact ZIP just checked. Record the ZIP's SHA-256 with the QA result. If source changes after that hash or check, package and test a new candidate, then install that new candidate.

## Static archive review

Before logging out, run these commands from the checkout in the same terminal where `ZIP` was set. Review the candidate that will receive desktop acceptance; do not rebuild it between checks.

Use the repository's asdf Python when available. If `shexli` is not installed, install it with
`python -m pip install -U shexli` using that interpreter.

```bash
unzip -l "$ZIP"
shexli "$PWD/gnome-shell"
shexli "$ZIP"
```

The archive must not contain `schemas/gschemas.compiled`. The `EGO-A-005 manual_review` finding for `St.Clipboard.get_default()` is expected: PRIMARY selection is accessed only after the user-configured shortcut. Explain and resolve every other finding before any publication request. See the [release workflow](/docs/workflows/release.md#gnome-shell-companion) for the separate approval gate.

## Fresh test-account desktop acceptance

After installing the ZIP, log out of the test account only and log back into that account. This starts a new GNOME Shell that discovers the installed ZIP and imports its code. Disabling/enabling an extension or restarting Ptyxis does not unload code already imported by the current Shell. The primary desktop account may remain signed in.

In the fresh test-account Shell, enable and inspect the extension:

```bash
gnome-extensions enable omp-send-context-gnome@klondikemarlen.github.io
gnome-extensions info omp-send-context-gnome@klondikemarlen.github.io
```

In the test account, open the **Extensions** app and open preferences for **OMP Send Context**. A fresh install should show no shortcut; an upgrade should show the existing binding. Start recording, press **Escape**, and confirm nothing changed. Record **Ctrl+Shift+J**, close preferences, then reopen them and confirm the shortcut persisted. Clear it, verify it is unassigned, and record it again for the delivery checks below. Do not add a custom command in GNOME Settings.

Assign the same chord to `ompContext.insertEditorContext` in a test editor. After sending from Firefox and Ptyxis, focus the editor and send a new selection once. Expect one editor handoff, not a terminal handoff or a swallowed keypress. Switch back to each supported app and repeat; the companion must reclaim the binding without changing the saved shortcut. It must not synthesize a replacement key event.

Open a fresh OMP process in the same test account after linking the checkout. OMP loads extension modules at process startup, so an existing process may retain the previously installed plugin even when the link is corrected. Confirm the process uses the checkout-linked plugin, not merely a matching plugin version, and confirm `~/.omp/agent/editor-context-bridge.json` exists without printing or copying its contents.

With a harmless, non-sensitive selection freshly made in a focused Ptyxis window, invoke the configured shortcut once and keep that window focused until delivery completes. **PASS** requires both the visible **Context sent to OMP.** notification and exactly one handoff insertion into that fresh OMP prompt. A headless `ACTIVE` state, successful bridge test, or one of the two desktop observations alone is not a pass. Do not repeat the shortcut just to capture additional evidence. This delivery check does not prove PRIMARY ownership; the released companion's [selection limits](/docs/product/gnome-shell.md#selection-and-privacy-limits) still apply.

### Generic desktop selection in the same session

1. Open a harmless document in LibreOffice Writer. Select a distinctive phrase and press the desktop shortcut once. Expect one **GNOME desktop application** handoff containing that phrase in the intended OMP draft, and the success notification. Repeat in GNOME Text Editor.
2. Clear the selection, keeping unrelated text in the clipboard. Press once. Expect no insertion, clipboard change, or failure banner. Check the diagnostic reason without exposing document contents; silence alone does not prove the shortcut ran.
3. Move focus during a pending capture. Expect no insertion, retry or failure banner. Block the focused app by its exact desktop ID; its own shortcut should then work without any accessibility read.

### Firefox handoff in the same desktop session

1. Register the candidate Linux hosts in the test account. For Snap or Flatpak, use the [sandbox registration](../product/firefox.md#install-the-linux-native-messaging-host). Load the matching Firefox add-on, enable the GNOME shortcut option in its toolbar popup, and keep only that profile connected.
2. In the focused Firefox window, select a harmless source line on a public GitHub PR’s **Files changed** tab. Press the configured **desktop** shortcut once. Expect exactly one unsubmitted Firefox handoff in OMP with the selected code and its line permalink; neither Browser Console nor GitHub search should open. Repeat the Ptyxis check above with the same binding.
3. Turn off the option and retry in Firefox. Expect a receiver-unavailable notice and no insertion or clipboard change. With two connected profiles, expect no insertion in either. Focus a blocked editor and verify the companion releases the binding.
4. Verify the ordinary Firefox command and context menu still work without desktop handoff. Do not treat this check, a simulated Shell caller, or a headless activation as evidence of an actual compositor keypress.
5. With the candidate companion and host 1.7.7, switch tabs in the same focused Firefox window after preparation but before the browser receives the commit. Require a not-delivered notice and no insertion. Use a controlled pause in an isolated test to exercise that timing rather than relying on a fast manual tab switch.
6. Separately, withhold the browser's commit reply after it receives the commit. Require the check-OMP warning, not a definite refusal. Repeat the confirmed-refusal case with the candidate companion and host 1.7.6, and with the previous Firefox-capable companion and host 1.7.7; both mixed-version pairs must keep the uncertainty warning. Confirm no automatic retry in each case. Record the host version and which component versions were paired.

### Tern candidate in the same desktop session

1. Follow [Tern setup](/gnome-shell/README.md#use-tern-on-gnome-candidate). Open two native OMP splits and a `tern plain omp` tab. Focus each in turn, including a return to an open tab, without typing `/ide`. Switch to Firefox or Devin Desktop and send distinct selections. Expand each paste in OMP: require exactly one rich handoff in the intended draft and no submission.
2. With another window active, change the background Tern pane without activating its window. Send again. The previous foreground destination must still receive it. Activate that Tern window without typing and check the newly visible OMP pane now receives the next selection.
3. Select a harmless line of local terminal output. Press the desktop shortcut once and inspect the handoff in the selected OMP draft. Clear the selection, leave an unrelated selection in a different pane, and press again. Expect no new paste. Repeat with an unsupported file block and with no active receiver. Change pane during a pending capture; no text should go to another pane.
4. Repeat the Ptyxis check and [Escape and session cancellation checks](/docs/qa-scenarios/omp-focus.md#escape-and-input-framing). Record Tern and OMP versions, display mode and the exact companion ZIP hash. Distinguish virtual keyboard tests from test-account desktop acceptance.

## Update continuity

In a disposable desktop session, start with the previous public version **active**, an open OMP prompt, and a working shortcut. Use the project update command without disabling or uninstalling the extension. Verify the same Shell and OMP processes stay alive and one press still inserts exactly one unsubmitted handoff. At the next normal login, distinguish the replacement by its behavior or installed bytes, not just the enabled setting.

For live rebinding, press the old and new chords after changing the preference and again after clearing it. Only the assigned chord should deliver, once. Test the website’s remove-then-install behavior separately: it is not the project updater.

## Evidence and privacy

Record the checkout revision, candidate ZIP SHA-256, GJS and GNOME Shell versions, OMP version and confirmation that the linked checkout was loaded, extension state, and PASS/FAIL/BLOCKED for the desktop result. If blocked, name the boundary that could not run; do not describe CI or headless success as desktop acceptance.

Do not include selected text, prompt contents, bridge state or tokens, provider credentials, raw configuration, screenshots containing test content, or machine-session process IDs in public evidence. The user-visible notification need not be independently captured in a screenshot if the maintainer confirms it; report the confirmation accurately.

## Diagnose or remove a local install

To inspect the installed extension, Shell age, and current-session logs, run `npm run diagnose:gnome` from the checkout and inspect GNOME Looking Glass (`Alt+F2`, enter `lg`) for extension errors. If the installed file is newer than the running Shell, create a fresh Shell session before diagnosing new code.

To remove the local test installation:

```bash
gnome-extensions uninstall omp-send-context-gnome@klondikemarlen.github.io
```
