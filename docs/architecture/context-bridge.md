# Context bridge architecture

This page records the product-level concepts and the architecture boundaries contributors should preserve. It is not a promise that every supported or schema-permitted source has a shipped client. For current user-facing behavior, see [product documentation](../product/editor.md) and [product documentation for Firefox](../product/firefox.md); for observed test coverage, see the [Firefox QA scenario](../qa-scenarios/firefox.md).

## Responsibility boundaries

- A context client owns its source inspection: it reads selection, location, and any source-specific metadata, then builds prompt text. The client does not ask OMP to inspect its editor or browser.
- The OMP plugin owns the local bridge and prompt mutation. It receives context through the bridge and inserts the supplied prompt into OMP's editor; it does not submit the prompt automatically.
- The versioned envelope is the transport boundary between clients and the bridge. It keeps integrations independent of each other's source-specific code.

These are intended design boundaries. The code and its tests describe what the current implementation does; where they differ from this model, use the corresponding source and tests rather than treating this page as implementation evidence.

## Runtime and language boundaries

The integrations share a wire contract, not one execution environment. Keep source language and build ownership aligned with the host:

| Surface             | Execution environment                                                                | Language and build boundary                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Editor client       | VS Code-compatible extension host                                                    | TypeScript is checked by `tsc` and bundled to CommonJS by esbuild.                                                                                                |
| OMP bridge          | OMP extension process; Node-compatible APIs                                          | ESM JavaScript loads directly. The adjacent discovery declaration describes the TypeScript client's view; it does not type-check the JavaScript implementation.   |
| Firefox add-on      | Browser extension background/content contexts                                        | JavaScript is staged into the add-on with source-commit provenance; browser behavior still needs browser QA.                                                      |
| Firefox native host | Node for source-checkout installation; standalone executable for Debian installation | The JavaScript and Go hosts serve different installation paths. Both must preserve the envelope/framing contract; neither implementation's tests prove the other. |

A single-language rewrite would not remove these host APIs or distribution boundaries. The current split avoids adding a compiler to directly loaded integrations while keeping a standalone native host for packaged installs. Change a boundary when an observed correctness, type-safety, or maintenance problem justifies the migration and its installed-artifact checks, not merely to make the repository uniform.

## Request path

1. A user invokes a client action.
2. The client captures its available context and formats a prompt.
3. The client discovers the local OMP bridge and sends a versioned envelope to `POST /context` with bearer authentication.
4. The bridge validates the request and inserts the prompt into the selected OMP console.

For Firefox, the native-messaging host performs bridge discovery and authentication on behalf of the add-on; bearer tokens never enter the browser extension.

The optional Linux desktop shortcut has a separate control path. An opted-in Firefox profile connects to a second native host on its session bus. Only the current `org.gnome.Shell` owner may ask that receiver to prepare or commit a handoff. GNOME requires exactly one receiver and keeps the original window focused between those steps; Firefox owns the active tab, captured document and final delivery decision. The control messages carry request IDs and outcomes, not page content or bridge credentials. A missing commit acknowledgement is not permission to resend.

The bridge is local to the machine, not a public API. It binds to `127.0.0.1`, chooses an available port, and authenticates context requests with a random token. The running OMP process writes private state used by clients for discovery. Never treat the endpoint or a successful health response alone as authorization to send context.

## Envelope and source boundaries

The canonical wire shape is defined by [`protocol/context-envelope.schema.json`](https://github.com/klondikemarlen/omp-send-context/blob/main/protocol/context-envelope.schema.json), with an example in [`protocol/context-envelope.example.json`](https://github.com/klondikemarlen/omp-send-context/blob/main/protocol/context-envelope.example.json). The envelope carries a version, source name, prompt, and optional metadata such as URL and title. These source links target the repository because the runtime package does not include every client or protocol source.

The schema's source enum is a wire-contract allowance, not an inventory of clients or a claim that every allowed source has the same implementation status. Current source types, validators, and producer behavior must be checked in their implementation files. In particular, a source may be allowed by the shared schema without appearing in the VS Code client's narrower TypeScript source type. Keep wire compatibility separate from client implementation details.

The prompt is the bridge's payload; source-specific inspection remains at the client boundary. Inline content can preserve selected text as captured, while reference-only content is smaller and relies on the target runtime's ability to inspect the referenced file. Handoff packets may include optional workspace or diagnostic context according to client settings and limits; they are explicit user-triggered context, not background collection.

## Discovery, selection, and delivery safety

Each running OMP console owns an endpoint, token, process identity, and instance identity. Per-console records support discovery of multiple running terminals. Resolve the most recently active live record, using the shared pointer for legacy discovery and activity ties, not as an authoritative replacement for the registry. A delayed background startup or shutdown can overwrite that pointer after a newer claim. Discovery validates loopback endpoints and probes `/health` for the expected instance identity. A confirmed dead or reused instance may be skipped; an ambiguous health failure is not proof that the owner is dead and must not silently route context elsewhere.

Records live in `~/.omp/agent/editor-context-bridge.json.d/`; `~/.omp/agent/editor-context-bridge.json` is the shared selected-console pointer. Each record contains the endpoint, bearer token, PID, random instance identity, loaded package version, `protocolVersion`, update timestamp, and `claimedAt` activity time. Activity order is independent of delayed pointer writes; background startup uses zero. State files are mode `0600` and the per-console directory is `0700`, enforced by `omp/bridge-runtime.js`.

The VS Code client and both Firefox native hosts send the discovered instance identity with automatic delivery. The bridge rejects stale identity or selection before insertion. VS Code can rediscover after a definitive authentication or stale-selection rejection; Firefox returns a native-delivery error for that request and the add-on uses its existing clipboard fallback. Neither path replays an ambiguous request failure because the first insertion may have succeeded. Redirects must not carry the request to another destination.

Discovery is bounded to 1.5 seconds, with a 500 ms limit per health probe. The source-checkout Firefox host reuses `omp/bridge-discovery.js`; the standalone packaged Go host implements the same ordering, liveness, identity, and ambiguity contract in `firefox/native-host/discovery.go`. Check both consumers when changing discovery semantics; a working editor client or `/ide` notification does not prove Firefox routing. Exact response handling also lives in `omp/bridge-runtime.js` and `vscode/bridge-client.ts`.

### Cross-process activity and version contract

Routing protocol 1 keeps the existing record fields, loopback health identity, bearer-authenticated `/context`, and version 1 envelopes. Package major versions are not routing protocol versions: compatible packages can coexist without matching their release numbers. Additive metadata must not change selection or authorization; incompatible future changes need an explicit protocol migration rather than silently reinterpreting old records.

`claimedAt` is epoch wall-clock milliseconds captured at the user activity, using `Date.now()`. Zero means no observed activity. Do not persist `performance.timeOrigin + performance.now()`: Linux suspend can leave an older process's performance clock hours behind a newly started process, so later focus never outranks the restarted console. Monotonic performance time remains appropriate for local discovery deadlines, not shared activity ordering. `updatedAt` records a write, not activity; reconnecting must not promote it into a claim.

`GET /health` returns `ok`, `instanceId`, `endpoint`, `pid`, `version` (the running bridge's loaded package version), and `protocolVersion: 1`. It never returns the bearer token or prompt contents and never claims routing. Controllers can match a private registry record to the child's PID, then verify its live health identity before displaying version information. A stale record, reused PID, installed-on-disk version, or missing health field is not proof of the running plugin version. Older health responses without metadata remain valid for existing discovery; external diagnostics should show unavailable fields as unknown.

Version 2.8.0 is the suspend-safe baseline. Pre-baseline processes retain their old activity clock until restarted; a new release cannot replace code already loaded in another process. Once every console reaches that baseline, future protocol-compatible releases may be adopted independently. The instance-control consumer is coordinated in [omp-instance-control #58](https://github.com/klondikemarlen/omp-instance-control/issues/58).

## Session and reload boundaries

Each extension registration owns its bridge, active context, focus listeners, settings watcher, and diagnostics. OMP may register the same imported extension module for multiple sessions, so mutable runtime state must not be shared between those registrations: shutting down one session must not close another registration's endpoint or clear its prompt recipient, autofocus, or diagnostics. A registration only closes the resources it created.

Headless subagent contexts (`hasUI === false` and `agent.kind === "sub"`) are excluded from bridge startup, switching, commands, diagnostics, input capture, and shutdown. An already-interactive registration also ignores forwarded headless contexts regardless of their agent-kind label, so SDK child metadata cannot downgrade its prompt owner or close its bridge. This exclusion does not change standalone headless-main behavior: a separate non-subagent headless registration can own a bridge that rejects delivery when no prompt editor is available.

On module reload in the same process, UI shutdown may hand its observed activity timestamp to the replacement registration. That handoff is scoped to the matching home and session identity, published only by an active UI registration, and consumed by the matching new UI registration; an ignored subagent registration cannot publish or consume it. Restarting or reloading child sessions is not required to repair another console's ownership or routing.

UI session startup, restart, and switching reconnect the registration's bridge and input listener without inventing activity. Only observed focus-in, keyboard input, and explicit `/ide` select a console. Closing a console removes only its own state and can promote a live survivor. The bridge preserves activity if its module is replaced in the same process; a new process is different and receives new endpoint credentials. The `ompi` launcher and its replacement OMP children have separate instance-control identities; those identities do not participate in context discovery.

### Terminal input ownership

An enabled Linux console reattaches its `onTerminalInput` subscription before OMP handles each stdin chunk. OMP owns key and paste dispatch. On [OMP 19.2.1](https://github.com/can1357/oh-my-pi/blob/b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac/packages/coding-agent/src/modes/controllers/extension-ui-controller.ts#L1673-L1691), the extension API forwards only keys and pastes, not terminal focus events. A passive stdin observer therefore recognizes focus reports without modifying or replaying input. If the host forwards the first focus report itself, the raw observer retires. Otherwise stdin supplies focus for that subscription and any later forwarded copy is consumed without claiming twice. Disabling autofocus removes both paths.

`omp/terminal-activity.js` classifies complete terminal events without state, filesystem access, or bridge side effects. On GNOME, Ptyxis may report focus-in for a background tab selection. Routing checks whether a Ptyxis window is active; the [local focus discovery record](#local-terminal-focus-discovery) still counts the raw report. Focus-out is consumed without selecting the console. Every other event is forwarded unchanged, including standalone Escape and bracketed paste containing focus-like text. Capability responses, including SIXEL graphics replies, and SGR/X10 mouse reports are not keyboard activity.

The [OMP 16.5.1 terminal source](https://github.com/can1357/oh-my-pi/blob/v16.5.1/packages/tui/src/terminal.ts) and [OMP 18.12.6 terminal source](https://github.com/can1357/oh-my-pi/blob/v18.12.6/packages/tui/src/terminal.ts) both use `StdinBuffer` to resolve standalone Escape and assemble split raw input before UI dispatch. They deliver bracketed paste as a complete event. Buffering Escape again in an extension hides a resolved key from selectors and may combine it with later typing. Test raw fragmentation through a real PTY; pass complete events to classifier and extension-listener tests.

OMP 18.12.6 also probes terminal capabilities and enables mouse reporting for fullscreen surfaces. Real-runtime PTY QA established that SIXEL replies and mouse motion can reach this plugin's input listener; treating every unrecognized escape sequence as typing therefore changes routing without user intent. Keep classification distinct from bridge ranking: correct registry discovery cannot repair a false activity timestamp.

This boundary matters because OMP can remove extension input listeners before a cancellable session transition. If an earlier extension cancels, Send Context receives neither its before-switch hook nor a completed switch event. A saved unsubscribe function therefore does not prove that OMP still has the listener. The guard is removed on opt-out and shutdown, including module replacement during reload; `/ide` can still explicitly rearm focus reporting and select the console without pinning it.

The runtime ordering is evidenced in OMP 18.11.1's [session preparation](https://github.com/can1357/oh-my-pi/blob/v18.11.1/packages/coding-agent/src/modes/interactive-mode.ts), [cancellable event dispatch](https://github.com/can1357/oh-my-pi/blob/v18.11.1/packages/coding-agent/src/extensibility/extensions/runner.ts), and [terminal stdin handling](https://github.com/can1357/oh-my-pi/blob/v18.11.1/packages/tui/src/terminal.ts). Recheck that ordering when upgrading OMP; see [focus lifecycle QA](/docs/qa-scenarios/omp-focus.md).

On OMP 18.11.1, [`/reload-plugins`](https://github.com/can1357/oh-my-pi/blob/v18.11.1/packages/coding-agent/src/slash-commands/builtin-marketplace.ts) refreshes plugin resources and MCP state but does not replace loaded extension modules. Its success notification is not evidence of new runtime code, even in the console where it was invoked. For runtime-release QA, start a fresh OMP process and reload/restart the client before concluding that the installed artifact is exercised. See the [release workflow](../workflows/release.md).

### Tern on GNOME

The [candidate integration](/gnome-shell/README.md#use-tern-on-gnome-candidate) supplements terminal reports, which Tern 1.0.7 can omit when returning to an open tab. A pane change is not proof of desktop focus. Shell watches only the foreground Tern process while unlocked. Its window plugin runs a GJS helper that accepts requests from the session bus owner of `org.gnome.Shell`. A pane change signals no content; Shell asks for the local pane on activation and on changes.

Shell replaces `$XDG_RUNTIME_DIR/omp-tern-focus-v1.json` with the daemon socket, pane ID and observation times. Only a live, autofocus-enabled OMP registration matching both identifiers acts on a new publication. Reopening a session does not replay the file. This is same-user routing metadata, not a credential or a queue. A daemon command to focus a pane does not count until the foreground window observes it.

Only the shortcut requests text. The plugin names the focused pane explicitly rather than searching for any selection. Shell checks the returned identity against the original pane and sends one `gnome` envelope with the chosen bridge instance ID. A receiver change rejects that send; it never retries another console.

### Local terminal focus discovery

Send Context 2.10.0 publishes focus-only metadata for interactive Linux registrations with autofocus enabled. Local consumers such as OMP Tab Tether can use it independently of context delivery and diagnostics. The record is not a bridge claim: keyboard activity, paste, `/ide`, focus-out, and idle time do not advance it. The existing input path chooses either the OMP host or the raw stdin observer, so the same focus report is not counted twice.

Each participating registration owns one `$XDG_RUNTIME_DIR/omp-terminal-focus-v1/<instance>.json` file. The runtime directory must be absolute, owned by the effective user, and mode `0700`; missing, symlinked, or unsafe directories are not used. The focus directory is also `0700`, and records are atomically replaced with mode `0600`. No fallback path is used. The filename's instance ID is 32 random lowercase hexadecimal characters, independent of bridge or session IDs.

The JSON contains exactly four fields:

- `pid`: the positive integer OMP process ID.
- `startTicks`: the decimal string from field 22 of `/proc/self/stat`.
- `focusNs`: a decimal Linux `CLOCK_MONOTONIC` nanosecond timestamp, initially `"0"`. Node supplies it through `process.hrtime.bigint()`; Bun uses the system clock directly because its `hrtime` starts at process launch.
- `sequence`: the number of focus-in reports observed for this registration, initially `0`. Rapid updates may be combined into the latest record without losing the count.

A successful conversation switch retires the old instance and starts a fresh instance at zero. Autofocus opt-out and orderly shutdown retire the record; re-enabling registers a fresh instance. A cancelled switch or a manual `/ide` rearm does not change the instance. An abrupt termination can leave a stale file: consumers must match both the live PID and its start ticks, and must not treat a zero sequence as new focus. The file has no working directory, prompt, input contents, session history, credentials, or diagnostics.

A terminal can send an initial focus-state report when focus reporting is enabled, as VTE does. The wire format records the report, not whether a compositor focus transition caused it. A client pairing a tab to a console must corroborate the report with an independent focus transition; the report alone is not authorization to pair.

### Passive diagnostics

The global plugin `diagnostics` setting is independent of autofocus. Every interactive console watches it, including consoles with autofocus disabled or forced on by a flag. A diagnostics-only setting change must not rebind input listeners, emit terminal mode controls, start a missing bridge, or claim selection. Headless contexts do not start diagnostic watchers.

`omp/routing-diagnostics.js` owns allowlisted event/snapshot serialization, private per-registration JSON Lines files, bounded rotation, and timer/write cleanup. It samples local metadata and receives categories from the existing input path; it adds no stdin listener, UI input subscription, terminal query, health probe, or recovery path. A stored subscription handle indicates registration, not proof that OMP still retains its callback. Diagnostic I/O failures must not interrupt routing, and arbitrary error messages must not enter the log. Operator controls and retention belong in [Troubleshooting](/docs/product/troubleshooting.md#global-routing-diagnostics).

## Security and privacy boundaries

- Bind the bridge only to loopback; do not expose it on a network interface.
- Treat the bearer token and bridge state as credentials. Keep state files private and do not log tokens or prompt contents.
- Validate endpoint and instance identity before delivery; do not equate timeout with a confirmed-dead owner.
- Context is sent only after an explicit user action. It can include selected text, local paths, and optional diagnostics; the user remains responsible for reviewing the prompt before submitting it to an agent.

The implementation's exact filesystem permissions, validation rules, request bounds, and redaction behavior are code-level facts. Verify those in the bridge/client code and tests before making operational claims here.

## Related knowledge

- [Editor product behavior](../product/editor.md)
- [Firefox product behavior](../product/firefox.md)
- [Troubleshooting](../product/troubleshooting.md)
- [Development workflow](../workflows/development.md)
- [Release workflow](../workflows/release.md)
- [Firefox QA scenario](../qa-scenarios/firefox.md)
