import assert from "node:assert/strict"
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  watch,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { describe, test } from "node:test"
import { setTimeout } from "node:timers/promises"

const FOCUS_IN = "\x1b[I"
const FOCUS_OUT = "\x1b[O"
const FOCUS_DIRECTORY = "omp-terminal-focus-v1"

async function createHarness(t) {
  const root = await mkdtemp(join(tmpdir(), "omp-focus-registration-"))
  const home = join(root, "home")
  const runtime = join(root, "runtime")
  const directory = join(runtime, FOCUS_DIRECTORY)
  const settingsFile = join(home, ".omp/plugins/omp-plugins.lock.json")
  const registrations = []
  await mkdir(runtime, {
    mode: 0o700,
  })
  await mkdir(dirname(settingsFile), {
    recursive: true,
  })
  t.mock.method(process.stdout, "write", () => true)
  const environment = {
    HOME: home,
    XDG_RUNTIME_DIR: runtime,
    OMP_CONTEXT_BRIDGE_PORT: "0",
    TMPDIR: root,
  }
  const originalEnvironment = {}

  for (const [name, value] of Object.entries(environment)) {
    originalEnvironment[name] = process.env[name]
    process.env[name] = value
  }

  t.after(async () => {
    for (const registration of registrations) {
      await registration.emit("session_shutdown")
    }

    for (const [name, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) {
        delete process.env[name]
      } else {
        process.env[name] = value
      }
    }

    await rm(root, {
      recursive: true,
      force: true,
    })
  })

  const extensionPath = new URL(import.meta.resolve("#root/omp/index.js"))
  extensionPath.searchParams.set("focus-registration", root)
  const { default: registerExtension } = await import(extensionPath.href)

  function register({ hasUI = true } = {}) {
    const events = new Map()
    const commands = new Map()
    let inputListener
    let sessionId = "initial"
    const ctx = {
      hasUI,
      sessionManager: {
        getSessionId: () => sessionId,
      },
      ui: {
        notify() {},
        onTerminalInput(handler) {
          inputListener = handler
          return () => {
            inputListener = undefined
          }
        },
      },
    }
    registerExtension({
      setLabel() {},
      registerFlag() {},
      getFlag: () => false,
      exec: async () => ({ code: 0, stdout: '{"diagnostics":false}', stderr: "" }),
      registerCommand: (name, command) => commands.set(name, command),
      on: (name, handler) => events.set(name, handler),
    })
    const registration = {
      emit(name) {
        return events.get(name)({}, ctx)
      },
      switchTo(nextSessionId) {
        sessionId = nextSessionId
        return events.get("session_switch")({}, ctx)
      },
      dispatch(data) {
        process.stdin.emit("data", data)
        inputListener?.(data)
      },
      dispatchThroughHost(data) {
        inputListener?.(data)
      },
      dropInputSubscription() {
        inputListener = undefined
      },
      manualClaim() {
        return commands.get("ide").handler("", ctx)
      },
    }
    registrations.push(registration)
    return registration
  }

  async function readRecord(name) {
    const path = join(directory, name)
    try {
      return JSON.parse(await readFile(path, "utf8"))
    } catch (error) {
      if (error.code === "ENOENT") return undefined
      throw error
    }
  }

  return {
    directory,
    runtime,
    register,
    readRecord,
    async listRecords() {
      try {
        const names = await readdir(directory)
        return names.filter((name) => name.endsWith(".json"))
      } catch (error) {
        if (error.code === "ENOENT") return []
        throw error
      }
    },
    async setAutofocus(enabled) {
      const settings = {
        settings: {
          "omp-send-context": {
            claimIdeContextOnFocus: enabled,
          },
        },
      }
      await writeFile(settingsFile, JSON.stringify(settings))
    },
  }
}

async function waitFor(read, matches) {
  const deadline = performance.now() + 1_500
  while (true) {
    const actual = await read()
    if (matches(actual)) return actual

    if (performance.now() >= deadline) {
      assert.fail(`Timed out waiting for focus publication; last result: ${JSON.stringify(actual)}`)
    }
    await setTimeout(10)
  }
}

const linuxOnly = {
  skip: process.platform !== "linux",
}

describe("private Linux terminal focus registration", linuxOnly, () => {
  test("when a live interactive session reports focus, only focus-in advances its private record", async (t) => {
    // Arrange
    const harness = await createHarness(t)
    const terminal = harness.register()
    const processStat = await readFile(`/proc/${process.pid}/stat`, "utf8")
    const processFields = processStat.match(/^\d+ \(.*\) (.*)$/s)[1].split(" ")
    await terminal.emit("session_start")
    const [name] = await waitFor(harness.listRecords, (names) => names.length === 1)

    // Act
    terminal.dispatch("draft")
    terminal.dispatch(`\x1b[200~${FOCUS_IN}\x1b[201~`)
    await terminal.manualClaim()
    const beforeFocus = process.hrtime.bigint()
    const before = await harness.readRecord(name)
    terminal.dispatch(FOCUS_IN)
    const afterFocus = process.hrtime.bigint()
    const after = await waitFor(
      () => harness.readRecord(name),
      (record) => record?.sequence > 0
    )
    terminal.dispatch(FOCUS_OUT)
    terminal.dropInputSubscription()
    terminal.dispatch(FOCUS_IN)
    const afterCancelledSwitch = await waitFor(
      () => harness.readRecord(name),
      (record) => record?.sequence >= 2
    )

    // Assert
    assert.match(name, /^[0-9a-f]{32}\.json$/)
    assert.equal((await stat(harness.directory)).mode & 0o7777, 0o700)
    assert.equal((await stat(join(harness.directory, name))).mode & 0o7777, 0o600)
    assert.deepEqual(before, {
      pid: process.pid,
      startTicks: processFields[19],
      focusNs: "0",
      sequence: 0,
    })
    assert.deepEqual(after, {
      pid: process.pid,
      startTicks: processFields[19],
      focusNs: after.focusNs,
      sequence: 1,
    })
    assert.match(after.focusNs, /^\d+$/)
    assert.ok(BigInt(after.focusNs) >= beforeFocus && BigInt(after.focusNs) <= afterFocus)
    assert.equal(afterCancelledSwitch.sequence, 2)
    assert.deepEqual(await harness.listRecords(), [name])
  })

  test("when stdin supplies focus and the host forwards a late copy, only one report is published", async (t) => {
    // Arrange
    const harness = await createHarness(t)
    const terminal = harness.register()
    await terminal.emit("session_start")
    const [name] = await waitFor(harness.listRecords, (names) => names.length === 1)

    // Act
    process.stdin.emit("data", Buffer.from("\x1b["))
    process.stdin.emit("data", Buffer.from("I"))
    await waitFor(
      () => harness.readRecord(name),
      (record) => record?.sequence > 0
    )
    terminal.dispatchThroughHost(FOCUS_IN)
    process.stdin.emit("data", Buffer.from(FOCUS_OUT))
    process.stdin.emit("data", Buffer.from(`${FOCUS_IN}${FOCUS_OUT}${FOCUS_IN}`))
    const after = await waitFor(
      () => harness.readRecord(name),
      (record) => record?.sequence >= 3
    )

    // Assert
    assert.equal(after.sequence, 3)
    assert.deepEqual(await readdir(harness.directory), [name])
  })

  test("when two registrations are live, switching and shutting one down leaves the other untouched", async (t) => {
    // Arrange
    const harness = await createHarness(t)
    const first = harness.register()
    const second = harness.register()
    await first.emit("session_start")
    const [firstName] = await waitFor(harness.listRecords, (names) => names.length === 1)
    await second.emit("session_start")
    const bothNames = await waitFor(harness.listRecords, (names) => names.length === 2)
    const secondName = bothNames.find((name) => name !== firstName)
    const secondBefore = await harness.readRecord(secondName)

    // Act
    first.dispatchThroughHost(FOCUS_IN)
    await first.switchTo("replacement")
    const replacementNames = await waitFor(
      harness.listRecords,
      (names) => names.length === 2 && !names.includes(firstName)
    )
    const replacementName = replacementNames.find((name) => name !== secondName)
    const replacement = await harness.readRecord(replacementName)
    first.dispatchThroughHost(FOCUS_IN)
    await first.emit("session_shutdown")

    // Assert
    assert.equal(await harness.readRecord(firstName), undefined)
    assert.deepEqual(replacement, secondBefore)
    assert.equal(replacement.sequence, 0)
    assert.deepEqual(await readdir(harness.directory), [secondName])
    assert.deepEqual(await harness.readRecord(secondName), secondBefore)
  })

  test("when autofocus is opted out and restored, the focus record restarts at zero", async (t) => {
    // Arrange
    const harness = await createHarness(t)
    const terminal = harness.register()
    await terminal.emit("session_start")
    const [name] = await waitFor(harness.listRecords, (names) => names.length === 1)
    terminal.dispatch(FOCUS_IN)
    await waitFor(
      () => harness.readRecord(name),
      (record) => record?.sequence === 1
    )

    // Act
    await harness.setAutofocus(false)
    await waitFor(harness.listRecords, (names) => names.length === 0)
    terminal.dispatch(FOCUS_IN)
    await terminal.manualClaim()
    const optedOut = await readdir(harness.directory)
    await harness.setAutofocus(true)
    const [restoredName] = await waitFor(harness.listRecords, (names) => names.length === 1)

    // Assert
    assert.deepEqual(optedOut, [])
    assert.notEqual(restoredName, name)
    assert.equal((await harness.readRecord(restoredName)).focusNs, "0")
  })

  test("when XDG_RUNTIME_DIR is missing, the publisher does not fall back to the temp directory", async (t) => {
    // Arrange
    const harness = await createHarness(t)
    const tempDirectory = process.env.TMPDIR
    delete process.env.XDG_RUNTIME_DIR
    const terminal = harness.register()

    // Act
    await terminal.emit("session_start")
    terminal.dispatch(FOCUS_IN)
    await terminal.manualClaim()
    await terminal.emit("session_shutdown")

    // Assert
    assert.deepEqual((await readdir(tempDirectory)).sort(), ["home", "runtime"])
    assert.deepEqual(await readdir(harness.runtime), [])
  })

  test("when the runtime directory is writable by other users, no focus directory is created", async (t) => {
    // Arrange
    const harness = await createHarness(t)
    await chmod(harness.runtime, 0o777)
    const terminal = harness.register()

    // Act
    await terminal.emit("session_start")
    terminal.dispatch(FOCUS_IN)
    await terminal.manualClaim()
    await terminal.emit("session_shutdown")

    // Assert
    assert.deepEqual(await readdir(harness.runtime), [])
  })

  test("when the runtime directory path is a symlink, no focus directory is created", async (t) => {
    // Arrange
    const harness = await createHarness(t)
    const link = `${harness.runtime}-link`
    await symlink(harness.runtime, link)
    process.env.XDG_RUNTIME_DIR = `${link}/`
    const terminal = harness.register()

    // Act
    await terminal.emit("session_start")
    terminal.dispatch(FOCUS_IN)
    await terminal.manualClaim()
    await terminal.emit("session_shutdown")

    // Assert
    assert.deepEqual(await readdir(harness.runtime), [])
  })

  test("when the focus directory is a symlink, the publisher does not follow it", async (t) => {
    // Arrange
    const harness = await createHarness(t)
    const target = `${harness.runtime}-target`
    await mkdir(target, {
      mode: 0o700,
    })
    await symlink(target, harness.directory)
    const watcher = new AbortController()
    const changes = watch(target, {
      signal: watcher.signal,
    })
    const firstChange = changes.next().then(
      ({ value }) => value,
      (error) => {
        if (error.name !== "AbortError") throw error
        return undefined
      }
    )
    t.after(() => watcher.abort())
    const terminal = harness.register()

    // Act
    await terminal.emit("session_start")
    terminal.dispatch(FOCUS_IN)
    await terminal.manualClaim()
    await terminal.emit("session_shutdown")
    watcher.abort()

    // Assert
    assert.equal(await firstChange, undefined)
    assert.deepEqual(await readdir(target), [])
  })

  test("when the OMP registration is headless, it does not create focus discovery state", async (t) => {
    // Arrange
    const harness = await createHarness(t)
    const terminal = harness.register({
      hasUI: false,
    })

    // Act
    await terminal.emit("session_start")
    process.stdin.emit("data", FOCUS_IN)
    await terminal.emit("session_shutdown")

    // Assert
    assert.deepEqual(await readdir(harness.runtime), [])
  })
})
