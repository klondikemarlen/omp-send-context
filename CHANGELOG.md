# Changelog

## Unreleased

- Contributors can run `npm run lint:python` with Pyflakes to catch undefined names and unused imports before CI.
- With the Tern window plugin and GNOME companion candidate, switch OMP tabs before sending from Firefox or an editor, or use the desktop shortcut to quote a selection from the focused Tern pane. The published GNOME v14 does not include this integration.
- Contributor installs no longer pull in SQL formatting tools. The existing `npm run format` and `npm run check-format` commands are unchanged.
- The GNOME candidate can send focused desktop selections through accessibility while keeping Firefox, Ptyxis and editor shortcuts on their existing paths. An unavailable generic selection no longer interrupts the desktop with a failure banner.
- Run local OMP development and the headless GNOME activation check in disposable profiles without replacing the working plugin or sharing its desktop session.
- Keep the Firefox selection and debug context-menu actions available after restarting the browser.
- Use `Ctrl+Alt+J` (`Cmd+Alt+J` on macOS) as the Firefox shortcut default. Existing custom bindings stay under your control.
- Clarify how to distinguish a superseded GNOME submission from a reviewer rejection and check which version users can install.
- Firefox no longer labels an older commit from GitHub’s commit picker as the pull request head. If the diff does not identify the head, the handoff keeps the selected code and location without a head SHA.
- Find the send shortcut, logging controls, and clipboard feedback in a redesigned Firefox popup that matches OMP Tab Tether.
- Keep the Firefox native host on APT for Ubuntu 26.04 `amd64`, with updates from the dedicated OBS archive and a documented upgrade path from the Launchpad PPA.
- Give Firefox Send Context a cobalt arrow entering a navy terminal, matching the Tab Tether icon family while keeping the two toolbar actions distinct.
- Check maintained JavaScript for correctness errors with `npm run lint` as part of the development and CI test gate.
- Document the approved GNOME Shell version 8 installation path, explicit shortcut configuration, and PRIMARY selection limits; retain the approval gate for future uploads.
- Run test files in isolated Node processes and expose a finite TypeScript runtime check through the repository-owned test wrapper.
- Remove source/copy-pinning and signing-argument tests; keep behavioral coverage while allowing the development suite to run from dirty checkouts.
- Add Node test/build and Go native-host CI jobs, explicit verifier configuration, and test-authoring guidance.
- Document runtime/language ownership and the distinction between repository-only quality releases and changed product artifacts.
- Parse GNOME companion bridge state with GJS-native URI support, and cover valid authenticated delivery plus invalid-state rejection in the native runtime.
- Clarify GNOME runtime ownership, native-test coverage boundaries, exact-ZIP desktop QA, and the explicit publication-approval gate.
- Make GNOME bridge shutdown idempotent, reject delivery after close, and suppress stale capture failures after extension reload.
- Use explanatory selection/session names, exercise cancellation and stale failures under GJS, and require native GJS coverage in CI.
- Isolate GNOME packaging output by user and give package, install, and smoke commands one readable entry point.
- Align GNOME tests with shared runtime suites, focused scenarios, and explicit setup/action/assertions; resolve Node-side source paths through a portable package-root alias.

## 2.12.1 — VS Code Marketplace

- Look for **OMP Send Context** and the blue arrow entering a terminal in the Extensions view. The extension ID is unchanged; existing installs update in place.
- The editor shortcut now defaults to `Ctrl+Alt+J` on Linux and Windows or `Cmd+Alt+J` on macOS. To change it, find **OMP Context: Insert Editor Context** in Keyboard Shortcuts.

## GNOME Shell companion v14

[Approved December 15, 2026 for GNOME Shell 50](https://extensions.gnome.org/review/80002/) · [Previous public version: v10](https://extensions.gnome.org/review/79349)

- **Share a shortcut between Ptyxis and Firefox.** Compared with v10, you can change or clear the shortcut in GNOME extension Preferences. To send the Firefox selection and page link, enable **Allow the GNOME shortcut in Firefox** in one profile (Firefox add-on 1.8.32 or later; native host 1.7.6 or later). Other apps keep their own shortcuts.
- **Send the selected terminal text.** The shortcut recognizes Ptyxis by its exact application ID, including when only GNOME’s window tracker identifies it. Truncating a long selection no longer sends half an emoji.
- **Keep your current binding.** Existing shortcuts are preserved; fresh installs start unassigned. After GNOME downloads the approved update, it takes effect at your next normal login. You don’t need to uninstall the working version. See the [update guide](/docs/product/gnome-shell.md#install).

## GNOME Shell companion v13

[Rejected December 8, 2026](https://extensions.gnome.org/review/79605/) · [Public version: v10](https://extensions.gnome.org/review/79349)

- Leave Preferences open while changing the shortcut in another settings client. The displayed binding and **Clear** button now update without reopening the window.
- Compared with v10, v13 also includes the [Firefox handoff, setup requirements and staged update instructions from v12](#gnome-shell-companion-v12). No new binding is required.

## GNOME Shell companion v12

[Submitted December 7, 2026](https://extensions.gnome.org/review/79604/) · [Previous public version: v10](https://extensions.gnome.org/review/79349)

- **One shortcut for Firefox and Ptyxis.** Compared with v10, v12 includes the [Firefox opt-in and shortcut preferences introduced in v11](#gnome-shell-companion-v11). Existing bindings are preserved; fresh installs start unassigned.
- **Know whether to try again.** With native host 1.7.7 or later, if Firefox declines before sending (for example, because you switched tabs), the companion says nothing was sent. If the reply is lost or the host cannot distinguish those outcomes, check OMP before trying again. The companion never retries the handoff automatically.
- **Keep a working session open.** Follow the [GNOME update instructions](/docs/product/gnome-shell.md#install) rather than uninstalling the active extension. A staged update takes effect at your next normal login.

## GNOME Shell companion v11

[GNOME review and availability](https://extensions.gnome.org/review/79601) · [Previous version: v10](https://extensions.gnome.org/review/79349)

- **Send from Firefox as well as Ptyxis.** In Firefox, the shortcut asks the add-on for the selection and page link instead of reading the desktop selection. Enable **Allow the GNOME shortcut in Firefox** in one Firefox profile. Requires Firefox add-on 1.8.32 or later and native host 1.7.6 or later.
- **Choose your shortcut in Preferences.** Change or clear it without a terminal command. An upgrade keeps your existing binding; a fresh installation starts unassigned.
- **Use the same keys in your editor.** The companion claims the shortcut only when Firefox or Ptyxis is focused. In other apps, the keys go to the app as usual.

## 2.12.0

- Change the same routing diagnostics preference from OMP Settings, `/ide diagnostics on|off`, or the new `omp-send-context diagnostics` CLI. A project override can keep recording on or off. Use `/ide diagnostics` to see whether this console is recording and where.

## 2.11.1

- Stop routing diagnostics for all consoles with `/ide diagnostics off`. The status message shows the command when recording is enabled.

## 2.10.3

- The OMP console's opt-in local routing log now explains why a focus report did or did not trigger selection. No extra desktop queries or remote telemetry.

## 2.10.2

- Restore focus-only selection when OMP redirects output to its log. Displaying a background Ptyxis tab on GNOME must not redirect the next send away from the terminal you selected.

## 2.10.0

- Let local tab-pairing clients discover which participating Linux OMP console was focused. The private focus record does not contain input, prompts, or diagnostics, and does not change context routing.

## 2.9.2

- Select the receiving console on Linux focus-in without typing or running `/ide` on OMP 19.2, which no longer forwards focus reports to extension input listeners.

## 2.9.1

- Isolate bridge, prompt context, autofocus subscriptions, settings watchers, and diagnostics per extension registration so child sessions cannot overwrite or close the main console's bridge.
- Exclude headless subagents from bridge startup, selection, commands, and shutdown; retain explicit `/ide` recovery and headless main-session behavior without adding automatic restarts.
- Match reload activity handoff to the interactive session and keep headless subagents from consuming or publishing that handoff.

## 2.9.0

- Add globally controlled, opt-in passive routing diagnostics across updated OMP/`ompi` consoles, with live on/off changes and `/ide diagnostics` status/autocomplete.
- Keep capture private and bounded per registration, exclude prompts, typed text, and credentials, and avoid terminal queries or routing/subscription repair so intermittent failures remain observable.
- Document fleet activation and failure reporting. The intermittent wrong-terminal routing investigation remains open; this release adds evidence capture, not a claimed fix.

## 2.8.0

- Keep genuine terminal activity comparable across Linux suspend and partial OMP/`ompi` restarts by recording epoch wall time rather than process-relative performance time.
- Expose loaded plugin version, routing protocol, and PID in read-only health metadata; document mixed-version compatibility and coordinate instance-controller version visibility.

## 2.7.6

- Preserve standalone Escape and bracketed-paste contents by classifying OMP's completed terminal events without a second input buffer.
- Remove pending-prefix state and lifecycle resets; verify raw focus fragmentation through OMP rather than injecting incomplete bytes into extension listeners.

## 2.7.5

- Keep context on the last genuinely focused or keyboard-active console across independent OMP/`ompi` restarts; do not treat capability replies, mouse reports, first focus-out, or session reconnection as new activity.
- Separate terminal-event classification from session/bridge lifecycle, remove duplicated session activation, and document nine-console restart QA and wrapper isolation boundaries.

## Firefox native host 1.7.5

- Keep Firefox native delivery on the most recently active live OMP console even when background instance lifecycle writes leave the shared selection pointer stale.
- Make the Node source host and packaged Go host verify registry ownership and instance identity before delivery, reject ambiguous owners without rerouting, and refuse redirects or automatic replay.
- Add native-host lifecycle regressions and document Firefox-specific terminal selection, separate host upgrades, and published-host installation evidence.

## 2.7.4

- Preserve enabled Linux autofocus after another plugin cancels a session change before Send Context receives any switch hook; subsequent focus or keyboard input reconnects automatically without `/ide`.
- Keep activity parsing and console selection on the existing input path, preserve prior focus observation, and remove the pre-input subscription guard on opt-out and shutdown.
- Document terminal-input ownership and add cancellation-order, multi-console delivery, opt-out, and reload checks to focus lifecycle and installed-release QA.
- Correct update instructions for OMP 18.11.1: `/reload-plugins` refreshes resources but does not replace the extension module; restart each console to activate a runtime update.

## 2.7.3

- Simplify the README around released editor and Firefox setup, and organize detailed product, architecture, development, release, and QA knowledge under `docs/`.
- Move unreleased desktop companion guidance and submission safeguards beside its source instead of presenting it as core product documentation.
- Shorten Firefox listing copy and point setup/development links to the current knowledge-base pages.
- Refresh the Marketplace's bundled description from the reduced README; runtime behavior is unchanged.

## 2.7.2

- Expose `/ide status` in the command description and argument autocomplete so the loaded plugin version and bridge endpoint are discoverable in the TUI.

## 2.7.1

- Make `/ide` restore enabled autofocus while selecting the console through the same effect as automatic activity; it never pins future routing.
- Reattach focus input during cancellable session changes when OMP delivers the recovery hook. If an earlier plugin cancels first, `/ide` repairs the cleared listener.

## 2.7.0

- Keep VS Code/Devin delivery on the most recently active live OMP console across new sessions, console shutdowns/crashes, and plugin reloads.
- Restore terminal-input listeners after session switches and recognize already-focused startup consoles, keyboard activity, and split focus reports without treating terminal probe replies as activity.
- Discover authenticated per-console identities instead of guessing a default port; safely rediscover after stale-selection rejection without replaying ambiguous pastes.
- Preserve pinned endpoint credentials and support more consoles than the preferred port range.

## 2.6.0

- Cover stale GNOME Shell bridge-state reads across disable/re-enable.

## 2.5.0

- Refine GNOME Shell capture-session lifecycle handling and stale callback coverage.
- Format the repository with the shared Prettier configuration and write VSIX packages to `/tmp`.

## 2.4.0

- Document Devin Desktop as the project's VS Code-compatible Marketplace client and its install/version commands.

## 2.3.0

- Document the extension-local GSettings schema path required to configure the local GNOME Shell shortcut.

## 2.2.0

- Correct GNOME Extensions upload guidance to name the automated project command while preserving the external-review boundary.

## 2.1.0

- Add the GNOME Shell companion for explicit selected Ptyxis terminal context handoffs.
- Add Secret Service-backed GNOME Extensions ZIP submission with in-memory web-form CSRF/session authentication.

## 2.0.4

- Add an optional Ko-fi maintenance-support link to the repository and published package.

## 1.8.28

- Remove support and maintenance claims from Firefox listing copy.

## 1.8.27

- Document and package the optional Linux Firefox native-messaging host.
- Normalize alternating blank lines introduced by browser DOM selection.

## 1.8.26

- Include the full source commit in Firefox debug logs for signed builds.

## 2.0.3

- Show the diagnostics opt-in directly in VS Code extension settings.

## 2.0.2

- Add opt-in VS Code diagnostics for agent handoff packets; diagnostics are disabled by default.

## 1.8.25

- Publish the explicit mixed GitHub diff file labels as the listed Firefox release.

## 1.8.24

- Put the original or modified file label before each mixed GitHub diff range.

## 1.8.23

- Make GitHub diff line ranges explicitly identify the original or modified file.

## 1.8.22

- Keep original-only and modified-only GitHub diff selections on their selected side.
- Read the pull request head SHA from GitHub's commit metadata when available.
- Move VS Code implementation into the `vscode/` namespace.

## 1.8.21

- Add human-readable GitHub diff file, version, change, line, and head-commit context.

## 1.8.20

- Publish the GitHub PR diff permalink context feature as a listed Firefox release.

## 1.8.19

- Include exact GitHub PR diff permalinks in context handoffs.

## 1.8.18

- Include GitHub PR diff file, line, and side context in handoffs.

## 1.8.17

- Remove unnecessary local-file access while preserving HTTP(S) shortcut capture.

## 1.8.16

- Clarify that Firefox blocks add-ons from copying context on protected pages.

## 1.8.15

- Explain protected-page limits directly in the Firefox notification.

## 1.8.14

- Treat Firefox-restricted Mozilla domains as unsupported instead of attempting capture.

## 1.8.13

- Show actionable reload guidance when an existing tab has no capture content listener.

## 1.8.12

- Preload the capture content script so generic-page shortcuts do not depend on runtime injection.

## 1.8.11

- Broaden Firefox page access and add bounded diagnostics for capture permission failures.

## 1.8.10

- Request generic HTTP(S) page access for the Firefox shortcut.
- Keep notification and popup status text within their available viewport.
- Clarify that context is sent only after explicit shortcut or context-menu invocation.

## 1.8.9

- Submit the refreshed Firefox toolbar artwork and compact popup controls for public AMO review.

## 1.8.8

- Prepare the refreshed Firefox toolbar artwork and compact popup controls as a signed unlisted AMO validation artifact.

## 1.8.7

- Refresh Firefox toolbar artwork with the OMP send-context terminal mark.
- Redesign the Firefox popup around the dark technical-minimal visual system with compact delivery, context, and debug controls.
- Add focused coverage for the popup's branded surface, version display, and debug-state controls.

## 1.8.6

- Promote the Firefox add-on to supported release status.
- Update AMO listing metadata to mark the add-on as a supported release.

## 1.8.5

- Publish the prompt-boundary fix after AMO reserved 1.8.4 for unlisted validation.

## 1.8.4

- Terminate Firefox handoff prompts with a blank line so follow-up comments stay outside the selected-text fence.

## 1.8.3

- Keep Firefox debug state and diagnostic entries in memory for the current browser session only.
- Remove persistent GitHub page access and static page injection; capture uses click-time `activeTab` access on eligible HTTP(S) pages.
- Refresh the normal and debug toolbar artwork.

## 1.8.2

- Prepare the listed AMO review submission after the signed unlisted 1.8.1 validation build.

## 1.8.1

- Add the GitHub repository as the Firefox add-on homepage for AMO submissions.

## 1.8.0

- Capture selected text, page URL, and document title from ordinary HTTP(S) pages while retaining GitHub pull-request metadata.
- Use click-time `activeTab` injection for generic shortcut capture without adding permanent access to every website.

## 2.0.1

- Enable Linux terminal focus routing by default while preserving explicit opt-out and non-Linux behavior.

## 2.0.0

- Cut over the VS Code Marketplace and OMP plugin identities to `omp-send-context`.

## 1.7.7

- Fix Firefox native-delivery fallback to verify clipboard writes and report failure instead of claiming success.
- Register a launcher with the installer so Snap/Flatpak Firefox can start the native host outside the interactive shell environment.

## 1.7.6

- Add a Linux Firefox native-host installer with an explicit `xdg-native-messaging-proxy` check for Snap and Flatpak Firefox.

## 1.7.4

- Document the one-time OMP plugin migration required after the repository rename.

## 1.7.3

- Align the README branding with the `omp-send-context` repository name.

## 1.7.2

- Rename the repository to `omp-send-context` and preserve compatibility-sensitive VS Code and OMP package identifiers.

## 1.7.1

- Add Selenium WebDriver as a development dependency and document Firefox manual QA and AMO publishing workflows.

## 1.7.0

- Add a source-agnostic protocol-v1 envelope for context clients.
- Add a Firefox GitHub pull-request client with permalink metadata and clipboard fallback.
- Add a secure native-messaging host for direct Firefox-to-OMP delivery.

## 1.6.10

- Isolate the bridge runtime from OMP event registration.

## 1.6.9

- Group the bridge status command under `/ide status`.

## 1.6.8

- Apply the Linux terminal-focus setting immediately to running OMP sessions.

## 1.6.7

- Add opt-in Linux terminal-focus routing so VS Code context follows the OMP terminal that reports xterm focus.

## 1.6.6

- Add an OMP-side cosmetic paste separator so typing after a context paste does not run into the paste badge.

## 1.6.5

- End handoff packets with an edit-friendly blank line and move the endpoint override into advanced settings.

## 1.6.4

- Make the bounded agent handoff packet the default `Ctrl+Alt+K` mode, with minimal token fallbacks still available through settings.

## 1.6.3

- Remove low-value handoff packet settings and omit visible editor references from handoff output.

## 1.6.2

- Prioritize `ompContext.insertMode` in VS Code settings and mark handoff-only tuning settings as advanced.

## 1.6.1

- Add `ompContext.insertMode` so `Ctrl+Alt+K` can opt into handoff packets, and quiet handoff output by omitting empty sections and duplicate active-editor references.

## 1.6.0

- Add the `OMP Context: Insert Agent Handoff Packet` command for bounded Markdown handoffs with active editor context, workspace root, visible editor references, capped diagnostics, byte caps, and clipboard fallback.

## 1.5.1

- Document the Devin Desktop CLI as a Marketplace install fallback when `code` is unavailable.

## 1.5.0

- Clarify that inline mode is stale-safe because it sends both the file reference and exact selected text.

## 1.4.0

- Document OMP 16.3.7+ as the supported runtime floor and remove the older prompt repaint workaround from the bridge.

## 1.3.3

- Make inline context the default so selected text is pasted with the file reference; keep reference mode as the compact optimization.

## 1.3.2

- Remove the redundant `ompContext.delivery` setting and hidden non-paste bridge delivery paths.

## 1.3.1

- Remove the `selection` content mode to keep context formatting settings focused on reference and inline modes.
- Document the post-publish Marketplace polling and reinstall verification step.

## 1.3.0

- Add `selection` content mode for sending only selected text as a fenced code block.
- Document the issue-to-merge feature workflow.

## 1.2.2

- Improve the prompt repaint workaround for older OMP builds.

## 1.2.1

- Wait for delayed OMP prompt paste state before forcing repaint.

## 1.2.0

- Rename OMP routing commands to `/ide` and `/ide-status`.
- Preserve the active live bridge when multiple OMP terminals are open.
- Force prompt repaint after VS Code context paste so inserted text is visible immediately.

## 1.0.1

- Refresh OMP prompt rendering after VS Code context paste.
- Send only the delivery mode and prompt text over the bridge.

## 1.0.0

- Remove the leading `In` from inserted context references.
- Reduce routine success notifications from VS Code and the OMP bridge.

## 0.1.6

- Update VS Code and OMP install instructions; re-running `omp plugin install` now refreshes existing GitHub plugins.

## 0.1.5

- Clarify normal OMP plugin install and update commands.
- Document local development linking with `omp plugin link`.

## 0.1.4

- Include character positions in file references.
- Add a trailing space after inserted references for continued typing.

## 0.1.3

- Add OMP commands for routing VS Code context to a chosen terminal.
- Document GitHub plugin updates through Bun's plugin lockfile.
- Include the plugin version in the OMP bridge state and status command.

## 0.1.2

- Improve Marketplace metadata and README install instructions.
- Document Marketplace, publisher hub, and GitHub links.

## 0.1.1

- Default selected code to file references instead of inline code blocks.
- Add `ompContext.contentMode` for opting back into inline selected text.

## 0.1.0

- Publish the initial VS Code command for sending active editor context to OMP.
- Include the companion OMP loopback bridge extension for prompt insertion.
- Document the bridge concepts, data contract, security model, and delivery modes.
