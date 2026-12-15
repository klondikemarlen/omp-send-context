import { unwatchFile, watchFile } from "node:fs"
import { readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { createBridgeRuntime } from "./bridge-runtime.js"
import { createGnomeForegroundCheck } from "./gnome-foreground.js"
import { classifyTerminalActivity } from "./terminal-activity.js"
import { createTerminalFocusObserver } from "./terminal-focus.js"
import { enableTerminalFocusReports } from "./terminal-focus-mode.js"
import { registerTerminalFocus } from "./terminal-focus-registration.js"
import { createRoutingDiagnostics } from "./routing-diagnostics.js"
import {
  describeDiagnosticsSetting,
  DIAGNOSTICS_ACTIONS,
  DiagnosticsWriteError,
  runDiagnosticsSettings,
} from "./run-diagnostics-settings.js"
import { watchDiagnosticsSettings } from "./watch-diagnostics-settings.js"

const PLUGIN_NAME = "omp-send-context"
const PLUGINS_LOCK_FILE = join(process.env.HOME ?? "", ".omp", "plugins", "omp-plugins.lock.json")
const PACKAGE_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json")
const DEFAULT_CLAIM_IDE_CONTEXT_ON_FOCUS = process.platform === "linux"

// Plugin reloads replace this module, but keep the process and terminal alive.
// Carry activity time across that boundary without inventing a new focus event.
const RELOAD_ACTIVITY_KEY = Symbol.for("omp-send-context.reload-activity")

export default function ompSendContextExtension(pi) {
  const checkForeground = createGnomeForegroundCheck()
  let pendingForegroundCheck
  let activeContext
  let bridge
  let focusUnsubscribe
  let observeRawFocus
  let focusReportSource
  let focusRegistration
  let focusRetirement
  let focusSessionId
  let focusSettingsWatcher
  let focusSettingsRefreshTimer
  let startupClaimedAt = 0
  let pendingClaimedAt = 0
  let focusSettingsGeneration = 0
  let routingDiagnostics
  let diagnosticsSettingsScope
  let diagnosticsSettingsQueue = Promise.resolve()
  let observedFocusSetting

  pi.setLabel("Send Context to OMP")

  pi.registerFlag("claim-ide-context-on-focus", {
    description: "On Linux, claim context when this terminal gains focus",
    type: "boolean",
    default: false,
  })

  pi.registerCommand("ide", {
    description: "Restore enabled autofocus; /ide status shows version and endpoint",
    getArgumentCompletions: (argumentPrefix) => {
      const choices = [
        ["status", "Show this console's loaded plugin version and bridge endpoint"],
        ["diagnostics", "Show effective routing diagnostics and this console's log"],
        ["diagnostics status", "Show effective routing diagnostics and this console's log"],
        ["diagnostics on", "Enable routing diagnostics in this OMP profile"],
        ["diagnostics off", "Disable routing diagnostics in this OMP profile"],
      ]
      const matchingChoices = choices
        .filter(([value]) => value.startsWith(argumentPrefix.toLowerCase()))
        .map(([value, description]) => ({ value, label: value, description }))
      return matchingChoices.length === 0 ? null : matchingChoices
    },
    handler: async (args, ctx) => {
      if (isHeadlessChildContext(ctx)) {
        return
      }
      const argument = args.trim()
      const [command, ...options] = argument.split(/\s+/)
      if (command === "diagnostics") {
        await handleDiagnosticsCommand(options, ctx)
        return
      }
      const claimedAt = Date.now()
      activeContext = ctx
      await ensureServer()
      if (argument === "status") {
        ctx.ui.notify(
          `Send Context to OMP ${bridge.version} is listening on ${bridge.endpoint}.`,
          "info"
        )
        return
      }
      cancelForegroundCheck()
      await refreshFocusClaiming(pi, { rebind: true })
      if (await claimCurrentConsole(claimedAt)) {
        const autofocusNotice =
          focusUnsubscribe === undefined
            ? ""
            : " Autofocus restored; future console activity can change the target."
        ctx.ui.notify(
          `Context will target this terminal via ${bridge.endpoint}.${autofocusNotice}`,
          "info"
        )
      }
    },
  })

  pi.on("session_start", async (_event, ctx) => {
    await connectSession(pi, ctx, "session_start")
  })

  pi.on("session_switch", async (_event, ctx) => {
    await connectSession(pi, ctx, "session_switch")
  })

  pi.on("session_shutdown", async (_event, ctx) => {
    if (isHeadlessChildContext(ctx) || activeContext === undefined) {
      return
    }
    routingDiagnostics?.record("session_shutdown")
    if (activeContext.hasUI) {
      globalThis[RELOAD_ACTIVITY_KEY] = {
        home: process.env.HOME,
        sessionId: activeContext.sessionManager?.getSessionId?.(),
        claimedAt: bridge?.claimedAt ?? 0,
      }
    }
    pendingClaimedAt = 0
    stopFocusSettingsWatcher()
    diagnosticsSettingsScope?.stop()
    diagnosticsSettingsScope = undefined
    disableFocusClaiming()
    activeContext = undefined
    await closeServer()
    await focusRetirement
    await routingDiagnostics?.close()
    routingDiagnostics = undefined
  })

  function isHeadlessChildContext(ctx) {
    return ctx?.hasUI === false && (ctx.agent?.kind === "sub" || activeContext?.hasUI === true)
  }

  async function connectSession(pi, ctx, event) {
    if (isHeadlessChildContext(ctx)) {
      return
    }
    if (activeContext === undefined && ctx.hasUI) {
      const reloadActivity = globalThis[RELOAD_ACTIVITY_KEY]
      if (
        reloadActivity?.home === process.env.HOME &&
        reloadActivity.sessionId === ctx.sessionManager?.getSessionId?.()
      ) {
        startupClaimedAt = reloadActivity.claimedAt
        delete globalThis[RELOAD_ACTIVITY_KEY]
      }
    }
    const sessionId = ctx.sessionManager?.getSessionId?.()
    if (event === "session_switch" || sessionId !== focusSessionId) {
      retireFocusRegistration()
    }
    focusSessionId = sessionId
    activeContext = ctx
    if (!ctx.hasUI) {
      await ensureServer()
      await claimBridge()
      return
    }
    routingDiagnostics ??= createRoutingDiagnostics({
      getSnapshot: () => ({
        version: bridge?.version,
        instanceId: bridge?.instanceId,
        endpoint: bridge?.endpoint,
        claimedAt: bridge?.claimedAt,
        hasUI: activeContext?.hasUI,
        focusSubscriptionRegistered: focusUnsubscribe !== undefined,
        stdinGuardPresent: process.stdin.listeners("data").includes(handleStdin),
        sessionId: activeContext?.sessionManager?.getSessionId?.(),
        agentKind: activeContext?.agent?.kind,
        mode: activeContext?.mode,
      }),
    })
    startFocusSettingsWatcher(pi)
    const diagnosticsReady = recordSessionDiagnostics(ctx, event)
    resetFocusInput()
    await refreshObservedFocusSetting(pi)
    await refreshFocusClaiming(pi)
    await ensureServer()
    if (pendingClaimedAt > 0) {
      const claimedAt = pendingClaimedAt
      pendingClaimedAt = 0
      await claimCurrentConsole(claimedAt)
    } else {
      await claimBridge()
    }
    await diagnosticsReady
  }

  async function refreshFocusClaiming(pi, { rebind = false } = {}) {
    if (process.platform !== "linux" || activeContext === undefined) {
      return
    }

    const generation = ++focusSettingsGeneration
    const setting = await readFocusSetting()
    if (generation !== focusSettingsGeneration || activeContext === undefined) {
      return
    }
    const force = pi.getFlag("claim-ide-context-on-focus") === true
    if (force || setting === true) {
      if (rebind) {
        focusUnsubscribe?.()
        focusUnsubscribe = undefined
        observeRawFocus = undefined
      }
      enableFocusClaiming(activeContext, force)
    } else if (setting === false) {
      disableFocusClaiming()
    }
  }

  async function handleDiagnosticsCommand(options, ctx) {
    const [action = "status"] = options
    if (options.length > 1 || !DIAGNOSTICS_ACTIONS.includes(action)) {
      ctx.ui.notify("Usage: /ide diagnostics [status|on|off]", "warning")
      return
    }

    let result
    try {
      result = await refreshConsoleDiagnostics(ctx.cwd ?? process.cwd(), action)
    } catch (error) {
      ctx.ui.notify(error.message, "error")
      return
    }

    const message = describeDiagnosticsSetting(result)
    const logPath = routingDiagnostics?.path ?? "not created"
    const captureStatus = routingDiagnostics?.recording ? "recording" : "not recording"
    const details = `This console: ${captureStatus}; PID ${process.pid}; log: ${logPath}.`
    if (result.saved !== undefined && result.saved !== result.enabled) {
      ctx.ui.notify(`${message} ${details}`, "warning")
      return
    }

    if (action === "status") {
      const nextAction = result.enabled ? "off" : "on"
      ctx.ui.notify(
        `${message} ${details} Change this profile: /ide diagnostics ${nextAction}`,
        "info"
      )
      return
    }
    ctx.ui.notify(`${message} ${details}`, "info")
  }

  async function recordSessionDiagnostics(ctx, event) {
    await watchConsoleDiagnostics(ctx)
    if (activeContext === ctx) routingDiagnostics?.record(event)
  }

  function watchConsoleDiagnostics(ctx) {
    const cwd = ctx.cwd ?? process.cwd()
    if (diagnosticsSettingsScope?.cwd === cwd) return

    if (diagnosticsSettingsScope !== undefined) {
      diagnosticsSettingsScope.stop()
      routingDiagnostics.setEnabled(false)
    }

    function refresh() {
      return refreshConsoleDiagnostics(cwd, "status").catch(() => {})
    }

    const stop = watchDiagnosticsSettings(cwd, refresh)
    diagnosticsSettingsScope = { cwd, stop }
    return refresh()
  }

  function refreshConsoleDiagnostics(cwd, action) {
    const scope = diagnosticsSettingsScope
    const operation = diagnosticsSettingsQueue.then(async () => {
      let result
      try {
        result = await runDiagnosticsSettings(action, { cwd, exec: pi.exec })
      } catch (error) {
        if (!(error instanceof DiagnosticsWriteError)) {
          await applyConsoleDiagnostics(scope, cwd, false)
        }
        throw error
      }
      await applyConsoleDiagnostics(scope, cwd, result.enabled)
      return result
    })
    diagnosticsSettingsQueue = operation.catch(() => {})
    return operation
  }

  function applyConsoleDiagnostics(scope, cwd, enabled) {
    if (
      scope?.cwd !== cwd ||
      scope !== diagnosticsSettingsScope ||
      routingDiagnostics.enabled === enabled
    ) {
      return
    }
    routingDiagnostics.record("settings_changed")
    return routingDiagnostics.setEnabled(enabled)
  }

  async function readFocusSetting() {
    try {
      const config = JSON.parse(await readFile(PLUGINS_LOCK_FILE, "utf8"))
      const setting = config.settings?.[PLUGIN_NAME]?.claimIdeContextOnFocus
      if (setting === undefined) return DEFAULT_CLAIM_IDE_CONTEXT_ON_FOCUS

      return setting === true
    } catch (error) {
      if (error?.code === "ENOENT") return DEFAULT_CLAIM_IDE_CONTEXT_ON_FOCUS
    }
  }

  async function refreshObservedFocusSetting(pi) {
    const setting = await readFocusSetting()
    if (
      setting === undefined ||
      activeContext?.hasUI !== true ||
      observedFocusSetting === setting
    ) {
      return
    }
    observedFocusSetting = setting
    if (process.platform === "linux" && pi.getFlag("claim-ide-context-on-focus") !== true) {
      await refreshFocusClaiming(pi)
    }
  }

  function startFocusSettingsWatcher(pi) {
    if (focusSettingsWatcher !== undefined) {
      return
    }
    const refresh = () => {
      clearTimeout(focusSettingsRefreshTimer)
      focusSettingsRefreshTimer = setTimeout(() => {
        refreshObservedFocusSetting(pi)
      }, 25)
    }
    watchFile(PLUGINS_LOCK_FILE, { persistent: false, interval: 100 }, refresh)
    focusSettingsWatcher = {
      close() {
        unwatchFile(PLUGINS_LOCK_FILE, refresh)
      },
    }
  }

  function stopFocusSettingsWatcher() {
    focusSettingsWatcher?.close()
    focusSettingsWatcher = undefined
    clearTimeout(focusSettingsRefreshTimer)
    focusSettingsRefreshTimer = undefined
  }

  function enableFocusClaiming(ctx, force = false) {
    if (process.platform !== "linux" || !ctx.hasUI || focusUnsubscribe !== undefined) {
      return
    }

    if (typeof ctx.ui?.onTerminalInput !== "function") {
      if (force) {
        ctx.ui.notify("Claim IDE context on focus requires OMP 16.5.1 or newer.", "warning")
      }
      return
    }

    focusUnsubscribe = ctx.ui.onTerminalInput(handleFocusInput)
    focusRegistration ??= registerTerminalFocus(focusRetirement)
    routingDiagnostics?.record("input_guard")
    if (focusReportSource !== "host") {
      observeRawFocus ??= createTerminalFocusObserver(handleRawFocus)
    }
    // Rearm first: OMP can clear extension listeners without sending us a session hook.
    process.stdin.removeListener("data", handleStdin)
    process.stdin.prependListener("data", handleStdin)
    enableTerminalFocusReports()
  }

  function handleStdin(chunk) {
    focusUnsubscribe?.()
    focusUnsubscribe = activeContext.ui.onTerminalInput(handleFocusInput)
    observeRawFocus?.(chunk)
  }

  function handleRawFocus(focused) {
    const observedAt = Date.now()
    if (focusReportSource === "stdin") {
      recordFocus(focused, observedAt)
      return
    }

    let focusNs
    if (focused) {
      focusNs = focusRegistration?.readMonotonicNs()
    }

    // Prefer the host if it forwards this report during dispatch. OMP 19.2
    // forwards only keys and pastes. Choose once, without sniffing its version.
    const observer = observeRawFocus
    queueMicrotask(() => {
      if (observeRawFocus !== observer) return
      focusReportSource = "stdin"
      recordFocus(focused, observedAt, focusNs)
    })
  }

  function disableFocusClaiming() {
    resetFocusInput()
    retireFocusRegistration()
  }

  function retireFocusRegistration() {
    if (focusRegistration === undefined) return

    focusRetirement = focusRegistration.retire()
    focusRegistration = undefined
  }

  function resetFocusInput() {
    cancelForegroundCheck()
    focusSettingsGeneration += 1
    process.stdin.removeListener("data", handleStdin)
    observeRawFocus = undefined
    focusReportSource = undefined
    if (focusUnsubscribe === undefined) {
      return
    }
    focusUnsubscribe()
    focusUnsubscribe = undefined
  }

  function handleFocusInput(data) {
    if (data === "\x1b[I" || data === "\x1b[O") {
      if (focusReportSource !== "stdin") {
        focusReportSource = "host"
        observeRawFocus = undefined
        recordFocus(data === "\x1b[I", Date.now())
      }
      return { consume: true }
    }
    const activity = classifyTerminalActivity(data)
    routingDiagnostics?.observeInput(activity.hasActivity ? "keyboard" : "terminal-report")
    if (activity.hasActivity) {
      cancelForegroundCheck()
      selectOnActivity(Date.now())
    }
    return activity.data.length > 0 ? { data: activity.data } : { consume: true }
  }

  function recordFocus(focused, observedAt, focusNs) {
    routingDiagnostics?.observeInput(focused ? "focus-in" : "focus-out")
    cancelForegroundCheck()
    if (!focused) return
    focusRegistration?.recordFocus(focusNs)

    if (!checkForeground) {
      routingDiagnostics?.record("foreground_not_required")
      selectOnActivity(observedAt)
      return
    }

    const check = new AbortController()
    pendingForegroundCheck = check
    void confirmForeground(check, observedAt)
  }

  async function confirmForeground(check, observedAt) {
    const foreground = await checkForeground({ signal: check.signal })
    if (check.signal.aborted) return

    pendingForegroundCheck = undefined
    if (foreground === true) {
      routingDiagnostics?.record("foreground_confirmed")
      selectOnActivity(observedAt)
      return
    }

    if (foreground === false) {
      routingDiagnostics?.record("foreground_inactive")
      return
    }

    routingDiagnostics?.record("foreground_unknown")
  }

  function cancelForegroundCheck() {
    if (!pendingForegroundCheck) return

    routingDiagnostics?.record("foreground_cancelled")
    pendingForegroundCheck.abort()
    pendingForegroundCheck = undefined
  }

  function selectOnActivity(observedAt) {
    if (bridge?.endpoint === undefined) {
      pendingClaimedAt = Math.max(pendingClaimedAt, observedAt)
      return
    }
    claimCurrentConsole(observedAt).catch((error) => {
      activeContext?.ui.notify(`Could not select this context bridge: ${error.message}`, "warning")
    })
  }

  async function ensureServer() {
    if (bridge === undefined) {
      bridge = createBridgeRuntime({
        deliverPrompt: async (prompt) => {
          try {
            await pasteToPromptEditor(prompt)
            routingDiagnostics?.record("delivery")
          } catch (error) {
            routingDiagnostics?.record("delivery_failed", { errorCode: error?.code })
            throw error
          }
        },
        notify(message, level) {
          activeContext?.ui.notify(message, level)
        },
        packageFile: PACKAGE_FILE,
      })
    }
    const starting = bridge.endpoint === undefined
    try {
      await bridge.start({ claimedAt: startupClaimedAt })
      startupClaimedAt = 0
      if (starting) {
        routingDiagnostics?.record("bridge_started")
      }
    } catch (error) {
      routingDiagnostics?.record("bridge_start_failed", { errorCode: error?.code })
      throw error
    }
  }

  async function claimCurrentConsole(claimedAt = Date.now()) {
    routingDiagnostics?.record("claim_requested")
    const claimed = await (bridge?.claim({ force: true, claimedAt }) ?? false)
    routingDiagnostics?.record("claim_completed")
    return claimed
  }

  async function claimBridge() {
    routingDiagnostics?.record("claim_requested")
    const claimed = await bridge?.claim()
    routingDiagnostics?.record("claim_completed")
    return claimed
  }

  async function pasteToPromptEditor(prompt) {
    if (!activeContext?.hasUI) {
      throw new Error("No active OMP prompt editor available")
    }

    const ui = activeContext.ui
    if (typeof ui?.pasteToEditor === "function") {
      await ui.pasteToEditor(prompt)
      if (!prompt.endsWith(" ")) {
        await ui.pasteToEditor(" ")
      }
      return
    }
    if (typeof ui?.setEditorText !== "function") {
      throw new Error("No active OMP prompt editor available")
    }

    const beforePasteText = typeof ui.getEditorText === "function" ? await ui.getEditorText() : ""
    await ui.setEditorText(`${beforePasteText}${prompt.endsWith(" ") ? prompt : `${prompt} `}`)
  }

  async function closeServer() {
    if (bridge !== undefined) {
      await bridge.close()
      routingDiagnostics?.record("bridge_closed")
    }
    bridge = undefined
  }
}
