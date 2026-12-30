import { randomBytes } from "node:crypto"
import { constants } from "node:fs"
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises"
import { isAbsolute, join, resolve } from "node:path"

const FOCUS_DIRECTORY = "omp-terminal-focus-v1"
const OPEN_DIRECTORY = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
const CLOCK_MONOTONIC = 1

let readBunMonotonicNs

export function registerTerminalFocus(previousRetirement) {
  const runtimeDirectory = process.env.XDG_RUNTIME_DIR
  if (!runtimeDirectory || !isAbsolute(runtimeDirectory)) {
    return undefined
  }

  let readMonotonicNs
  try {
    readMonotonicNs = getMonotonicClock()
  } catch {
    // A process-relative fallback would make discovery pick the wrong console.
    return undefined
  }

  if (readMonotonicNs === undefined) return undefined

  let registration
  let focusNs = 0n
  let sequence = 0
  let isWriteQueued = false
  let isRetired = false
  let pendingWrite = initialize()

  return {
    readMonotonicNs,
    recordFocus(observedAt = readMonotonicNs()) {
      // A delayed desktop notification must not outrank newer terminal focus.
      if (observedAt === undefined || observedAt <= focusNs) return

      focusNs = observedAt
      sequence++
      if (isWriteQueued) return

      isWriteQueued = true
      pendingWrite = pendingWrite.then(publishLatestFocus)
    },
    retire() {
      isRetired = true
      return pendingWrite.then(removeRegistration)
    },
  }

  async function initialize() {
    try {
      await previousRetirement
      if (isRetired) return

      const startTicks = await readStartTicks()
      if (startTicks === undefined || isRetired) return

      const instance = randomBytes(16).toString("hex")
      const directory = await openFocusDirectory(resolve(runtimeDirectory))
      if (directory === undefined) return

      registration = {
        directory,
        path: `/proc/self/fd/${directory.fd}/${instance}.json`,
        startTicks,
      }
      if (isRetired) return

      await publishRecord(0n, 0)
    } catch {
      // Discovery is optional and must not change context delivery.
      await removeRegistration()
    }
  }

  async function publishLatestFocus() {
    try {
      while (!isRetired && registration !== undefined) {
        const writingSequence = sequence
        await publishRecord(focusNs, writingSequence)
        if (writingSequence === sequence) break
      }
    } catch {
      await removeRegistration()
    } finally {
      isWriteQueued = false
    }
  }

  async function publishRecord(observedAt, writtenSequence) {
    const focusNs = observedAt.toString()
    const contents = JSON.stringify({
      pid: process.pid,
      startTicks: registration.startTicks,
      focusNs,
      sequence: writtenSequence,
    })
    const temporaryPath = `${registration.path}.tmp`
    const temporaryFile = await open(temporaryPath, "wx", 0o600)
    let isPublished = false
    try {
      await temporaryFile.chmod(0o600)
      await temporaryFile.writeFile(contents, "utf8")
      if (isRetired) return

      await rename(temporaryPath, registration.path)
      isPublished = true
    } finally {
      await temporaryFile.close().catch(() => {})
      if (!isPublished) await unlink(temporaryPath).catch(() => {})
    }
  }

  async function removeRegistration() {
    if (registration === undefined) return

    await unlink(registration.path).catch(() => {})
    await registration.directory.close().catch(() => {})
    registration = undefined
  }
}

function getMonotonicClock() {
  if (!process.versions.bun) {
    return process.hrtime.bigint
  }
  if (readBunMonotonicNs !== undefined) {
    return readBunMonotonicNs
  }

  // Bun's hrtime is relative to process startup, not comparable between consoles.
  const { dlopen } = process.getBuiltinModule("bun:ffi")
  const libc = dlopen("libc.so.6", {
    clock_gettime: {
      args: ["i32", "ptr"],
      returns: "i32",
    },
  })
  const timespec = new BigInt64Array(2)
  const readMonotonicNs = () => {
    if (libc.symbols.clock_gettime(CLOCK_MONOTONIC, timespec) !== 0) {
      return undefined
    }

    return timespec[0] * 1_000_000_000n + timespec[1]
  }
  if (readMonotonicNs() === undefined) {
    libc.close()
    return undefined
  }

  readBunMonotonicNs = readMonotonicNs
  return readMonotonicNs
}

async function readStartTicks() {
  const stat = await readFile("/proc/self/stat", "utf8")
  // The process name can contain spaces and parentheses. Field 3 follows the final ") ".
  const nameEnd = stat.lastIndexOf(") ")
  if (nameEnd === -1) {
    return undefined
  }

  const startTicks = stat.slice(nameEnd + 2).split(" ")[19]
  if (!/^\d+$/.test(startTicks)) {
    return undefined
  }

  return startTicks
}

async function openFocusDirectory(runtimeDirectory) {
  const runtime = await openPrivateDirectory(runtimeDirectory)
  if (runtime === undefined) {
    return undefined
  }

  // Resolve writes through the checked directory descriptors, not through a replaceable path.
  try {
    const focusPath = join(`/proc/self/fd/${runtime.fd}`, FOCUS_DIRECTORY)
    try {
      await mkdir(focusPath, {
        mode: 0o700,
      })
    } catch (error) {
      if (error.code !== "EEXIST") throw error
    }
    return await openPrivateDirectory(focusPath)
  } finally {
    await runtime.close().catch(() => {})
  }
}

async function openPrivateDirectory(path) {
  const directory = await open(path, OPEN_DIRECTORY)
  const stats = await directory.stat().catch(() => undefined)
  if (stats?.uid === process.geteuid() && (stats.mode & 0o7777) === 0o700) {
    return directory
  }

  await directory.close()
  return undefined
}
