import { DiagnosticsWriteError, runDiagnosticsSettings } from "./run-diagnostics-settings.js"
import { watchDiagnosticsSettings } from "./watch-diagnostics-settings.js"

export function createConsoleDiagnosticsSettings(exec) {
  let currentScope
  let queue = Promise.resolve()

  function watch(cwd, recorder) {
    if (currentScope?.cwd === cwd) return currentScope.ready

    if (currentScope !== undefined) {
      currentScope.stop()
      currentScope.recorder.setEnabled(false)
    }

    function refresh() {
      return update(cwd, "status").catch(() => {})
    }

    const stop = watchDiagnosticsSettings(cwd, refresh)
    currentScope = { cwd, recorder, stop }
    currentScope.ready = refresh()
    return currentScope.ready
  }

  function update(cwd, action) {
    const scope = currentScope
    const operation = queue.then(async () => {
      let result
      try {
        result = await runDiagnosticsSettings(action, { cwd, exec })
      } catch (error) {
        if (!(error instanceof DiagnosticsWriteError)) {
          await apply(scope, cwd, false)
        }
        throw error
      }
      await apply(scope, cwd, result.enabled)
      return result
    })
    queue = operation.catch(() => {})
    return operation
  }

  function apply(scope, cwd, enabled) {
    if (scope?.cwd !== cwd || scope !== currentScope) {
      return
    }
    if (scope.recorder.enabled === enabled) return

    scope.recorder.record("settings_changed")
    return scope.recorder.setEnabled(enabled)
  }

  function stop() {
    currentScope?.stop()
    currentScope = undefined
  }

  return { watch, update, stop }
}

export default createConsoleDiagnosticsSettings
