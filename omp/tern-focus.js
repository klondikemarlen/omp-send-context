import { constants, lstatSync, watch } from "node:fs"
import { open } from "node:fs/promises"
import { isAbsolute, join } from "node:path"

// Published by the foreground adapter in gnome-shell/tern.js.
const FOCUS_FILE = "omp-tern-focus-v1.json"
const MAX_RECORD_BYTES = 4096

export function watchTernFocus(onFocus, readMonotonicNs) {
  const { XDG_RUNTIME_DIR: runtimeDirectory, TERN_PANE: pane } = process.env
  if (!pane || !/^\d+$/.test(pane) || !runtimeDirectory || !isAbsolute(runtimeDirectory)) {
    return undefined
  }

  const daemon =
    process.env.TERN_PANE_SOCKET ||
    process.env.TERN_DAEMON_SOCKET ||
    join(runtimeDirectory, "tern", "daemon.sock")
  if (!isAbsolute(daemon) || readMonotonicNs === undefined) return undefined

  const path = join(runtimeDirectory, FOCUS_FILE)
  let latestFocusNs = readMonotonicNs()
  if (latestFocusNs === undefined) return undefined

  let isWatching = true
  let publication = 0
  let watcher
  try {
    const directory = lstatSync(runtimeDirectory)
    if (
      !directory.isDirectory() ||
      directory.uid !== process.geteuid() ||
      (directory.mode & 0o7777) !== 0o700
    ) {
      return undefined
    }

    // Watch the directory so replacing the file does not detach the observer.
    // Do not read an existing publication when attaching (or reattaching).
    watcher = watch(runtimeDirectory, { persistent: false }, (_event, filename) => {
      if (isWatching && filename === FOCUS_FILE) {
        void observePublication(++publication)
      }
    })
  } catch {
    return undefined
  }

  watcher.on("error", stop)
  return stop

  function stop() {
    isWatching = false
    watcher.close()
  }

  async function observePublication(currentPublication) {
    const record = await readFocusRecord(path)
    if (!isWatching || currentPublication !== publication || record === undefined) return

    const { daemon: focusedDaemon, pane: focusedPane, claimedAt, monotonicUs } = record
    const focusNs = BigInt(monotonicUs) * 1000n
    const nowNs = readMonotonicNs()
    if (
      nowNs === undefined ||
      focusNs <= latestFocusNs ||
      focusNs > nowNs ||
      claimedAt > Date.now()
    ) {
      return
    }

    latestFocusNs = focusNs
    if (focusedDaemon === daemon && focusedPane === pane) {
      onFocus(claimedAt, focusNs)
    }
  }
}

async function readFocusRecord(path) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stats = await file.stat()
      if (!stats.isFile() || stats.uid !== process.geteuid() || stats.size > MAX_RECORD_BYTES) {
        return undefined
      }

      const record = JSON.parse(await file.readFile("utf8"))
      if (
        typeof record?.daemon !== "string" ||
        !isAbsolute(record.daemon) ||
        typeof record.pane !== "string" ||
        !/^\d+$/.test(record.pane) ||
        !Number.isSafeInteger(record.claimedAt) ||
        record.claimedAt <= 0 ||
        !Number.isSafeInteger(record.monotonicUs) ||
        record.monotonicUs <= 0
      ) {
        return undefined
      }

      return record
    } finally {
      await file.close()
    }
  } catch {
    // The optional adapter may be absent, or replace/remove the file during a read.
    return undefined
  }
}
