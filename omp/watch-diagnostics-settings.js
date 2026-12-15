import { unwatchFile, watchFile } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const SETTINGS_WATCH_INTERVAL = 1_000
const SETTINGS_CHANGE_DEBOUNCE = 25

export function watchDiagnosticsSettings(cwd, refresh) {
  const files = settingsWatchPaths(cwd)
  let timer
  let isRefreshing = false
  let isRefreshPending = false

  function scheduleRefresh(current, previous) {
    if (current.nlink === 0 && previous.nlink === 0) return

    isRefreshPending = true
    if (isRefreshing || timer !== undefined) return

    timer = setTimeout(() => {
      timer = undefined
      refreshUntilCurrent()
    }, SETTINGS_CHANGE_DEBOUNCE)
  }

  async function refreshUntilCurrent() {
    isRefreshing = true
    while (isRefreshPending) {
      isRefreshPending = false
      await refresh()
    }
    isRefreshing = false
  }

  for (const file of files) {
    watchFile(file, { persistent: false, interval: SETTINGS_WATCH_INTERVAL }, scheduleRefresh)
  }

  return () => {
    for (const file of files) unwatchFile(file, scheduleRefresh)
    clearTimeout(timer)
    isRefreshPending = false
  }
}

function settingsWatchPaths(cwd) {
  const profile = (process.env.OMP_PROFILE ?? process.env.PI_PROFILE)?.trim()
  const homeConfig = join(homedir(), process.env.PI_CONFIG_DIR || ".omp")
  const roots = [homeConfig]
  if (
    process.env.XDG_DATA_HOME &&
    (process.platform === "linux" || process.platform === "darwin")
  ) {
    roots.push(join(process.env.XDG_DATA_HOME, "omp"))
  }

  // These files only invalidate the cached recording decision. OMP resolves which source wins.
  const projectOverridesFile = join(cwd, ".omp", "plugin-overrides.json")
  const files = new Set([projectOverridesFile])
  for (const root of roots) {
    let profileRoot = root
    if (profile && profile !== "default") profileRoot = join(root, "profiles", profile)

    files.add(join(profileRoot, "plugins", "omp-plugins.lock.json"))
  }
  return files
}

export default watchDiagnosticsSettings
