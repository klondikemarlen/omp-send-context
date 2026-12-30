import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createServer } from "node:http"
import { pathToFileURL } from "node:url"
import { syncBuiltinESMExports } from "node:module"
import { performance } from "node:perf_hooks"

import { execPluginConfig as fakeOmpConfig } from "./fixtures/diagnostics-plugin-config.mjs"

import { createBridgeRuntime } from "#root/omp/bridge-runtime.js"

const BASE_PORT = 48731

async function withBridge(
  port,
  run,
  {
    flags = {},
    pluginSettings = {},
    platform = process.platform,
    settingsExec: fakeSettingsExec = fakeOmpConfig,
  } = {}
) {
  const originalHome = process.env.HOME
  const originalPort = process.env.OMP_CONTEXT_BRIDGE_PORT
  const originalRuntimeDirectory = process.env.XDG_RUNTIME_DIR
  const homeDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "omp-send-context-"))
  process.env.HOME = homeDirectory
  process.env.OMP_CONTEXT_BRIDGE_PORT = String(port)
  delete process.env.XDG_RUNTIME_DIR
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")
  Object.defineProperty(process, "platform", { ...originalPlatform, value: platform })
  const pluginsLockFile = path.join(homeDirectory, ".omp", "plugins", "omp-plugins.lock.json")
  await fs.mkdir(path.dirname(pluginsLockFile), {
    recursive: true,
  })
  await fs.writeFile(
    pluginsLockFile,
    JSON.stringify({
      settings: {
        "omp-send-context": pluginSettings,
      },
    })
  )

  const handlers = new Map()
  const commands = new Map()
  const sentMessages = []

  try {
    let loadCount = 0

    async function loadExtension() {
      const moduleUrl = pathToFileURL(path.resolve("omp/index.js"))
      const extensionModule = await import(
        `${moduleUrl.href}?bridge-test=${port}-${Date.now()}-${loadCount++}`
      )
      extensionModule.default(extensionApi)
    }

    const extensionApi = {
      registerFlag() {},
      getFlag(name) {
        return flags[name]
      },
      setLabel() {},
      exec(command, args, { cwd }) {
        return fakeSettingsExec(command, args, { cwd, lockFile: pluginsLockFile })
      },
      on(eventName, handler) {
        handlers.set(eventName, (event, context) => {
          if (context && context.cwd === undefined) context.cwd = homeDirectory
          return handler(event, context)
        })
      },
      registerCommand(commandName, command) {
        commands.set(commandName, command)
      },
      async sendUserMessage(prompt, options) {
        sentMessages.push({ prompt, options })
      },
    }
    await loadExtension()

    await run({
      commands,
      handlers,
      homeDirectory,
      sentMessages,
      stateFile: path.join(homeDirectory, ".omp", "agent", "editor-context-bridge.json"),
      pluginsLockFile,
      async reloadExtension(beforeLoad = async () => {}) {
        await handlers.get("session_shutdown")?.()
        await beforeLoad()
        await loadExtension()
      },
    })
  } finally {
    await handlers.get("session_shutdown")?.()
    process.env.HOME = originalHome
    if (originalPort === undefined) {
      delete process.env.OMP_CONTEXT_BRIDGE_PORT
    } else {
      process.env.OMP_CONTEXT_BRIDGE_PORT = originalPort
    }
    if (originalRuntimeDirectory !== undefined) {
      process.env.XDG_RUNTIME_DIR = originalRuntimeDirectory
    }
    Object.defineProperty(process, "platform", originalPlatform)
    await fs.rm(homeDirectory, {
      recursive: true,
      force: true,
    })
  }
}

async function waitFor(check, timeout = 1_000) {
  const deadline = Date.now() + timeout
  while (!(await check())) {
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for bridge focus claim")
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

async function postContext(state, { prompt, source = "vscode", metadata }) {
  return fetch(`${state.endpoint}/context`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${state.token}`,
    },
    body: JSON.stringify({
      version: 1,
      source,
      prompt,
      ...(metadata === undefined ? {} : { metadata }),
    }),
  })
}

test("when authorized context arrives, the bridge pastes it into the editor", async () => {
  await withBridge(BASE_PORT, async ({ handlers, stateFile }) => {
    // Arrange
    const pastedPrompts = []
    const context = {
      hasUI: true,
      ui: {
        async pasteToEditor(prompt) {
          pastedPrompts.push(prompt)
        },
      },
    }
    await handlers.get("session_start")({}, context)
    const state = JSON.parse(await fs.readFile(stateFile, "utf8"))

    // Act
    const response = await postContext(state, {
      prompt: "@src/example.ts#L1C1",
    })
    const spacedResponse = await postContext(state, {
      prompt: "@src/with-space.ts#L1C1 ",
    })

    // Assert
    assert.equal(response.status, 200)
    assert.equal(spacedResponse.status, 200)
    assert.deepEqual(pastedPrompts, ["@src/example.ts#L1C1", " ", "@src/with-space.ts#L1C1 "])
  })
})

test("when /ide status runs, it reports the loaded version and this console's endpoint", async () => {
  await withBridge(BASE_PORT + 37, async ({ commands, handlers, stateFile }) => {
    // Arrange
    const notifications = []
    const packageJson = JSON.parse(await fs.readFile("package.json", "utf8"))
    const context = {
      hasUI: true,
      ui: {
        notify(message) {
          notifications.push(message)
        },
      },
    }
    await handlers.get("session_start")({}, context)
    const state = JSON.parse(await fs.readFile(stateFile, "utf8"))

    // Act
    await commands.get("ide").handler("status", context)

    // Assert
    assert.ok(notifications[0].includes(state.endpoint))
    assert.ok(notifications[0].includes(packageJson.version))
  })
})

test("when a diagnostics argument is invalid, it does not claim a context destination", async () => {
  await withBridge(0, async ({ commands, stateFile }) => {
    // Arrange
    const warnings = []
    const context = {
      hasUI: true,
      ui: {
        notify(message, level) {
          if (level === "warning") warnings.push(message)
        },
      },
    }

    // Act
    await commands.get("ide").handler("diagnostics of", context)

    // Assert
    assert.match(warnings[0], /\/ide diagnostics/)
    await assert.rejects(fs.access(stateFile), { code: "ENOENT" })
  })
})

test("when /ide diagnostics is switched on and off, the console starts and stops capture", async () => {
  await withBridge(
    0,
    async ({ commands, handlers, homeDirectory, stateFile }) => {
      // Arrange
      const pasted = []
      const context = {
        hasUI: true,
        cwd: homeDirectory,
        ui: {
          notify() {},
          pasteToEditor(prompt) {
            pasted.push(prompt)
          },
        },
      }
      const logsDirectory = path.join(homeDirectory, ".omp", "agent", "send-context-diagnostics")
      await handlers.get("session_start")({}, context)
      const state = JSON.parse(await fs.readFile(stateFile, "utf8"))
      const runIde = commands.get("ide").handler

      // Act
      await runIde("diagnostics on", context)
      await postContext(state, { prompt: "during capture" })
      await runIde("diagnostics off", context)
      await postContext(state, { prompt: "after capture" })
      await handlers.get("session_shutdown")({}, context)

      // Assert
      assert.equal(pasted.join("").trimEnd(), "during capture after capture")
      const [file] = await fs.readdir(logsDirectory)
      const logPath = path.join(logsDirectory, file)
      const records = (await fs.readFile(logPath, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).event)
      const changes = records.filter((event) => ["enabled", "delivery", "disabled"].includes(event))
      assert.deepEqual(changes, ["enabled", "delivery", "disabled"])
    },
    {
      pluginSettings: { claimIdeContextOnFocus: false },
    }
  )
})

test("when a project masks profile opt-in, the console reports off without recording", async () => {
  await withBridge(
    0,
    async ({ commands, handlers, homeDirectory, pluginsLockFile }) => {
      // Arrange
      const notices = []
      const context = {
        hasUI: true,
        cwd: homeDirectory,
        ui: {
          notify(message) {
            notices.push(message)
          },
        },
      }
      const projectSettings = path.join(homeDirectory, ".omp", "plugin-overrides.json")
      await fs.writeFile(
        projectSettings,
        JSON.stringify({
          settings: {
            "omp-send-context": { diagnostics: false },
          },
        })
      )
      await handlers.get("session_start")({}, context)

      // Act
      await commands.get("ide").handler("diagnostics on", context)

      // Assert
      const profile = JSON.parse(await fs.readFile(pluginsLockFile, "utf8"))
      assert.equal(profile.settings["omp-send-context"].diagnostics, true)
      assert.match(notices.at(-1), /Saved routing diagnostics on.*Effective here: off/)
      await assert.rejects(
        fs.access(path.join(homeDirectory, ".omp", "agent", "send-context-diagnostics")),
        { code: "ENOENT" }
      )
    },
    {
      pluginSettings: { claimIdeContextOnFocus: false, diagnostics: false },
    }
  )
})

test("when a live project override turns diagnostics off, the console stops recording", async () => {
  await withBridge(
    0,
    async ({ handlers, homeDirectory, stateFile }) => {
      // Arrange
      const pasted = []
      const context = {
        hasUI: true,
        cwd: homeDirectory,
        ui: {
          pasteToEditor(prompt) {
            pasted.push(prompt)
          },
        },
      }
      const logsDirectory = path.join(homeDirectory, ".omp", "agent", "send-context-diagnostics")
      const projectSettings = path.join(homeDirectory, ".omp", "plugin-overrides.json")
      await handlers.get("session_start")({}, context)
      const state = JSON.parse(await fs.readFile(stateFile, "utf8"))
      const [file] = await fs.readdir(logsDirectory)
      const logPath = path.join(logsDirectory, file)

      // Act
      await fs.writeFile(
        projectSettings,
        JSON.stringify({
          settings: {
            "omp-send-context": { diagnostics: false },
          },
        })
      )
      await waitFor(
        async () => (await fs.readFile(logPath, "utf8")).includes('"event":"disabled"'),
        2_500
      )
      await postContext(state, { prompt: "after override" })
      await handlers.get("session_shutdown")({}, context)

      // Assert
      assert.equal(pasted.join("").trimEnd(), "after override")
      const log = await fs.readFile(logPath, "utf8")
      assert.doesNotMatch(log, /"event":"delivery"/)
    },
    {
      pluginSettings: { claimIdeContextOnFocus: false, diagnostics: true },
    }
  )
})

test("when OMP cannot confirm the effective setting, the console stops capture", async () => {
  let rejectRead = false
  await withBridge(
    0,
    async ({ commands, handlers, homeDirectory }) => {
      // Arrange
      const context = {
        hasUI: true,
        cwd: homeDirectory,
        ui: {
          notify() {},
        },
      }
      const logsDirectory = path.join(homeDirectory, ".omp", "agent", "send-context-diagnostics")
      await handlers.get("session_start")({}, context)
      const [file] = await fs.readdir(logsDirectory)
      const logPath = path.join(logsDirectory, file)
      rejectRead = true

      // Act
      await commands.get("ide").handler("diagnostics status", context)

      // Assert
      assert.match(await fs.readFile(logPath, "utf8"), /"event":"disabled"/)
    },
    {
      pluginSettings: { claimIdeContextOnFocus: false, diagnostics: true },
      settingsExec(command, args, options) {
        if (rejectRead && args[2] === "get") throw new Error("Native read unavailable")
        return fakeOmpConfig(command, args, options)
      },
    }
  )
})

test("when the diagnostics preference read is pending, the bridge still accepts context", async () => {
  // Arrange
  let readStarted = false
  let finishRead
  const preference = new Promise((resolve) => {
    finishRead = resolve
  })
  await withBridge(
    0,
    async ({ handlers, stateFile }) => {
      const pasted = []
      const context = { hasUI: true, ui: { pasteToEditor: (prompt) => pasted.push(prompt) } }

      const startup = handlers.get("session_start")({}, context)
      try {
        await waitFor(() => readStarted)
        await waitFor(() => fs.stat(stateFile).catch(() => false))
        const state = JSON.parse(await fs.readFile(stateFile, "utf8"))

        // Act
        const response = await postContext(state, { prompt: "before diagnostics are ready" })

        // Assert
        assert.equal(response.status, 200)
        assert.equal(pasted.join("").trimEnd(), "before diagnostics are ready")
      } finally {
        finishRead({ code: 0, stdout: '{"diagnostics":false}' })
        await startup
      }
    },
    {
      settingsExec(_command, args) {
        readStarted = args[2] === "get"
        return preference
      },
    }
  )
})

test("when a session switches during its project's initial diagnostics read, the new session records the switch", async () => {
  // Arrange
  let readStarted = false
  let finishRead
  const preference = new Promise((resolve) => {
    finishRead = resolve
  })
  await withBridge(
    0,
    async ({ handlers, homeDirectory, stateFile }) => {
      // Arrange
      const first = {
        hasUI: true,
        cwd: homeDirectory,
        sessionManager: { getSessionId: () => "outgoing-session" },
        ui: {},
      }
      const second = {
        hasUI: true,
        cwd: homeDirectory,
        sessionManager: { getSessionId: () => "incoming-session" },
        ui: {},
      }
      const logs = path.join(homeDirectory, ".omp", "agent", "send-context-diagnostics")
      const startup = handlers.get("session_start")({}, first)
      try {
        await waitFor(() => readStarted)
        await waitFor(() => fs.stat(stateFile).catch(() => false))

        // Act
        const switching = handlers.get("session_switch")({}, second)
        finishRead({ code: 0, stdout: '{"diagnostics":true}' })
        await Promise.all([startup, switching])

        // Assert
        const [file] = await fs.readdir(logs)
        const logPath = path.join(logs, file)
        await waitFor(async () =>
          (await fs.readFile(logPath, "utf8")).includes('"event":"session_switch"')
        )
        const records = (await fs.readFile(logPath, "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
        const lifecycle = records.filter(
          ({ event }) => event === "session_start" || event === "session_switch"
        )
        assert.deepEqual(
          lifecycle.map(({ event }) => event),
          ["session_switch"]
        )
        const snapshot = records
          .slice(0, records.indexOf(lifecycle[0]))
          .findLast(({ event }) => event === "snapshot")
        assert.equal(snapshot?.details.sessionId, "incoming-session")
      } finally {
        finishRead({ code: 0, stdout: '{"diagnostics":true}' })
        await startup
      }
    },
    {
      settingsExec(_command, args) {
        readStarted = args[2] === "get"
        return preference
      },
    }
  )
})

function rejectNativeSettingsWrite(command, args, options) {
  if (args[2] === "set") return { code: 1, stdout: "", stderr: "Native write refused" }

  return fakeOmpConfig(command, args, options)
}

test("when OMP rejects a diagnostics write, the console explains the failure without exposing native stderr", async () => {
  await withBridge(
    0,
    async ({ commands, handlers, homeDirectory }) => {
      // Arrange
      const errors = []
      const context = {
        hasUI: true,
        cwd: homeDirectory,
        ui: {
          notify(message, level) {
            if (level === "error") errors.push(message)
          },
        },
      }
      await handlers.get("session_start")({}, context)

      // Act
      await commands.get("ide").handler("diagnostics on", context)

      // Assert
      assert.equal(errors.length, 1)
      assert.match(errors[0], /could not save routing diagnostics/i)
      assert.doesNotMatch(errors[0], /Native write refused/)
    },
    { settingsExec: rejectNativeSettingsWrite }
  )
})

test("when OMP rejects a diagnostics write, the console keeps recording", async () => {
  await withBridge(
    0,
    async ({ commands, handlers, homeDirectory, stateFile }) => {
      // Arrange
      const errors = []
      const context = {
        hasUI: true,
        cwd: homeDirectory,
        ui: {
          notify(message, level) {
            if (level === "error") errors.push(message)
          },
          pasteToEditor() {},
        },
      }
      const logsDirectory = path.join(homeDirectory, ".omp", "agent", "send-context-diagnostics")
      await handlers.get("session_start")({}, context)
      const [file] = await fs.readdir(logsDirectory)
      const logPath = path.join(logsDirectory, file)
      const state = JSON.parse(await fs.readFile(stateFile, "utf8"))

      // Act
      await commands.get("ide").handler("diagnostics off", context)
      await postContext(state, { prompt: "context after failed write" })

      // Assert
      assert.equal(errors.length, 1)
      await waitFor(async () => (await fs.readFile(logPath, "utf8")).includes('"event":"delivery"'))
      assert.doesNotMatch(await fs.readFile(logPath, "utf8"), /"event":"disabled"/)
    },
    {
      pluginSettings: { claimIdeContextOnFocus: false, diagnostics: true },
      settingsExec: rejectNativeSettingsWrite,
    }
  )
})

test("when diagnostic storage is unavailable, status distinguishes opt-in from recording", async () => {
  await withBridge(
    0,
    async ({ commands, handlers, homeDirectory }) => {
      // Arrange
      const notices = []
      const context = {
        hasUI: true,
        cwd: homeDirectory,
        ui: {
          notify(message) {
            notices.push(message)
          },
        },
      }
      const directory = path.join(homeDirectory, ".omp", "agent")
      await fs.mkdir(directory, { recursive: true })
      await fs.writeFile(path.join(directory, "send-context-diagnostics"), "blocked")
      await handlers.get("session_start")({}, context)

      // Act
      await commands.get("ide").handler("diagnostics", context)

      // Assert
      assert.match(notices.at(-1), /diagnostics are on.*not recording.*log: not created/)
    },
    {
      pluginSettings: { claimIdeContextOnFocus: false, diagnostics: true },
    }
  )
})

test("when a structured Markdown prompt arrives, the bridge adds an edit separator", async () => {
  await withBridge(BASE_PORT + 23, async ({ handlers, stateFile }) => {
    // Arrange
    const pastedPrompts = []
    const markdownPrompt = [
      "# OMP Agent Handoff",
      "",
      "## Goal / constraints / verify with",
      "Goal: preserve exact packet body",
      "Verify with: targeted bridge test",
      "",
      "## Active editor",
      "@src/example.ts#L1C1-L2C3 ",
      "",
      "```ts",
      "const value = 1",
      "```",
      "",
      "",
    ].join("\n")

    await handlers.get("session_start")(
      {},
      {
        hasUI: true,
        ui: {
          async pasteToEditor(prompt) {
            pastedPrompts.push(prompt)
          },
        },
      }
    )

    const state = JSON.parse(await fs.readFile(stateFile, "utf8"))
    // Act
    const response = await postContext(state, {
      prompt: markdownPrompt,
    })

    // Assert
    assert.equal(response.status, 200)
    assert.deepEqual(pastedPrompts, [markdownPrompt, " "])
  })
})

test("when prompt paste is unavailable, the bridge appends through setEditorText", async () => {
  await withBridge(BASE_PORT + 22, async ({ handlers, stateFile }) => {
    // Arrange
    let editorText = "draft "

    await handlers.get("session_start")(
      {},
      {
        hasUI: true,
        ui: {
          async getEditorText() {
            return editorText
          },
          async setEditorText(text) {
            editorText = text
          },
        },
      }
    )

    const state = JSON.parse(await fs.readFile(stateFile, "utf8"))
    // Act
    const response = await postContext(state, {
      prompt: "@src/example.ts#L1C1",
    })

    // Assert
    assert.equal(response.status, 200)
    assert.equal(editorText, "draft @src/example.ts#L1C1 ")
  })
})

test("when the OMP prompt editor is unavailable, the bridge rejects context", async () => {
  await withBridge(BASE_PORT + 21, async ({ handlers, sentMessages, stateFile }) => {
    // Arrange
    await handlers.get("session_start")(
      {},
      {
        hasUI: false,
      }
    )

    const state = JSON.parse(await fs.readFile(stateFile, "utf8"))
    // Act
    const response = await postContext(state, {
      prompt: "@src/example.ts#L1C1 ",
    })
    const body = await response.json()

    // Assert
    assert.equal(response.status, 500)
    assert.equal(body.error, "No active OMP prompt editor available")
    assert.deepEqual(sentMessages, [])
  })
})

test("when another live bridge owns the claim, session_start does not steal it", async () => {
  await withBridge(BASE_PORT + 5, async ({ handlers, stateFile }) => {
    // Arrange
    const ownerPort = BASE_PORT + 6
    const ownerServer = createServer((_request, response) => {
      response.writeHead(200, {
        "Content-Type": "application/json",
      })
      response.end(JSON.stringify({ ok: true, instanceId: "owner-instance" }))
    })
    await new Promise((resolve) => ownerServer.listen(ownerPort, "127.0.0.1", resolve))

    try {
      await fs.mkdir(path.dirname(stateFile), {
        recursive: true,
      })
      await fs.writeFile(
        stateFile,
        JSON.stringify({
          endpoint: `http://127.0.0.1:${ownerPort}`,
          token: "owner-token",
          instanceId: "owner-instance",
        })
      )

      // Act
      await handlers.get("session_start")(
        {},
        {
          hasUI: true,
          ui: {
            notify() {},
          },
        }
      )

      // Assert
      const state = JSON.parse(await fs.readFile(stateFile, "utf8"))
      assert.equal(state.instanceId, "owner-instance")
    } finally {
      await new Promise((resolve) => ownerServer.close(resolve))
    }
  })
})

test("when shutdown races with a successor claim, it cannot delete that claim", async () => {
  const originalRename = fs.rename
  // Arrange
  let stateFile
  let releaseRename
  const allowRename = new Promise((resolve) => {
    releaseRename = resolve
  })
  let renameReachedResolve
  let renameReachedReject
  const renameReached = new Promise((resolve, reject) => {
    renameReachedResolve = resolve
    renameReachedReject = reject
  })
  let renameTimeout

  fs.rename = async (source, destination) => {
    if (source === stateFile && String(destination).includes(".closing")) {
      renameReachedResolve()
      await allowRename
    }
    return originalRename(source, destination)
  }
  syncBuiltinESMExports()

  // Act
  try {
    await withBridge(BASE_PORT + 10, async ({ handlers, stateFile: bridgeStateFile }) => {
      stateFile = bridgeStateFile
      await handlers.get("session_start")(
        {},
        {
          hasUI: true,
          ui: {},
        }
      )

      // Pause after the shutdown has confirmed ownership but before its atomic move.
      const shutdown = handlers.get("session_shutdown")()
      renameTimeout = setTimeout(() => {
        renameReachedReject(new Error("cleanup rename was not reached"))
      }, 1000)
      await renameReached
      clearTimeout(renameTimeout)

      const successorState = {
        endpoint: "http://127.0.0.1:49875",
        instanceId: "successor-instance",
      }
      const successorStateFile = `${stateFile}.successor`
      await fs.writeFile(successorStateFile, JSON.stringify(successorState))
      await originalRename(successorStateFile, stateFile)
      releaseRename()
      await shutdown

      // Assert
      assert.deepEqual(JSON.parse(await fs.readFile(stateFile, "utf8")), successorState)
    })
  } finally {
    fs.rename = originalRename
    syncBuiltinESMExports()
  }
})

test("when running on Linux with defaults, focus routing is enabled", async () => {
  await withBridge(BASE_PORT + 6, async ({ handlers }) => {
    // Arrange
    let subscribed = false
    // Act
    await handlers.get("session_start")(
      {},
      {
        hasUI: true,
        ui: {
          onTerminalInput() {
            subscribed = true
            return () => {}
          },
        },
      }
    )
    // Assert
    assert.equal(subscribed, true)
  })
})

test("when Linux focus routing is explicitly disabled, the plugin leaves it disabled", async () => {
  await withBridge(
    BASE_PORT + 7,
    async ({ commands, handlers }) => {
      // Arrange
      let subscribed = false
      const context = {
        hasUI: true,
        ui: {
          notify() {},
          onTerminalInput() {
            subscribed = true
            return () => {}
          },
        },
      }
      // Act
      await handlers.get("session_start")({}, context)
      await commands.get("ide").handler("", context)
      process.stdin.emit("data", "\x1b[I")

      // Assert
      assert.equal(subscribed, false)
    },
    {
      pluginSettings: {
        claimIdeContextOnFocus: false,
      },
    }
  )
})

test("when diagnostics toggles with forced focus, capture changes without repairing a lost subscription", async () => {
  await withBridge(
    BASE_PORT + 31,
    async ({ handlers, homeDirectory, pluginsLockFile, stateFile }) => {
      // Arrange
      const inputHandlers = new Set()
      const context = {
        hasUI: true,
        ui: {
          onTerminalInput(handler) {
            inputHandlers.add(handler)
            return () => inputHandlers.delete(handler)
          },
        },
      }
      await handlers.get("session_start")({}, context)
      inputHandlers.clear()
      const originalState = await fs.readFile(stateFile, "utf8")
      const logsDirectory = path.join(homeDirectory, ".omp", "agent", "send-context-diagnostics")
      let logPath

      // Act
      await fs.writeFile(
        pluginsLockFile,
        JSON.stringify({
          settings: {
            "omp-send-context": { claimIdeContextOnFocus: false, diagnostics: true },
          },
        })
      )
      await waitFor(async () => {
        const files = await fs.readdir(logsDirectory).catch(() => [])
        logPath = files[0] === undefined ? undefined : path.join(logsDirectory, files[0])
        return (
          logPath !== undefined &&
          (await fs.readFile(logPath, "utf8")).includes('"event":"enabled"')
        )
      })
      await fs.writeFile(
        pluginsLockFile,
        JSON.stringify({
          settings: {
            "omp-send-context": { claimIdeContextOnFocus: false, diagnostics: false },
          },
        })
      )
      await waitFor(async () => (await fs.readFile(logPath, "utf8")).includes('"event":"disabled"'))

      // Assert
      assert.equal(inputHandlers.size, 0)
      assert.equal(await fs.readFile(stateFile, "utf8"), originalState)
    },
    {
      flags: { "claim-ide-context-on-focus": true },
      pluginSettings: { claimIdeContextOnFocus: false },
    }
  )
})

test("when diagnostics is enabled with autofocus opted out, capture starts without focus listeners", async () => {
  await withBridge(
    BASE_PORT + 32,
    async ({ handlers, homeDirectory, pluginsLockFile }) => {
      // Arrange
      await handlers.get("session_start")({}, { hasUI: true, ui: {} })
      const logsDirectory = path.join(homeDirectory, ".omp", "agent", "send-context-diagnostics")
      let logPath

      // Act
      await fs.writeFile(
        pluginsLockFile,
        JSON.stringify({
          settings: {
            "omp-send-context": { claimIdeContextOnFocus: false, diagnostics: true },
          },
        })
      )
      await waitFor(async () => {
        const files = await fs.readdir(logsDirectory).catch(() => [])
        logPath = files[0] === undefined ? undefined : path.join(logsDirectory, files[0])
        return (
          logPath !== undefined &&
          (await fs.readFile(logPath, "utf8")).includes('"event":"snapshot"')
        )
      })

      // Assert
      const records = (await fs.readFile(logPath, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
      const snapshot = records.find((record) => record.event === "snapshot")
      assert.equal(snapshot.details.focusSubscriptionRegistered, false)
      assert.equal(snapshot.details.stdinGuardPresent, false)
    },
    { pluginSettings: { claimIdeContextOnFocus: false } }
  )
})

test("when plugin settings change in a running Linux session, focus routing follows them", async () => {
  await withBridge(
    BASE_PORT + 13,
    async ({ handlers, pluginsLockFile }) => {
      // Arrange
      let focusHandler
      let focusUnsubscribed = false
      await handlers.get("session_start")(
        {},
        {
          hasUI: true,
          ui: {
            onTerminalInput(handler) {
              focusHandler = handler
              return () => {
                focusUnsubscribed = true
              }
            },
          },
        }
      )

      assert.equal(focusHandler, undefined)

      // Act
      await fs.writeFile(
        pluginsLockFile,
        JSON.stringify({
          settings: {
            "omp-send-context": {
              claimIdeContextOnFocus: true,
            },
          },
        })
      )
      await waitFor(() => typeof focusHandler === "function")

      await fs.writeFile(
        pluginsLockFile,
        JSON.stringify({
          settings: {
            "omp-send-context": {
              claimIdeContextOnFocus: false,
            },
          },
        })
      )
      // Assert
      await waitFor(() => focusUnsubscribed)
    },
    {
      pluginSettings: {
        claimIdeContextOnFocus: false,
      },
    }
  )
})

test("when running outside Linux by default, focus routing is disabled", async () => {
  await withBridge(
    BASE_PORT + 12,
    async ({ commands, handlers }) => {
      // Arrange
      let subscribed = false
      const context = {
        hasUI: true,
        ui: {
          notify() {},
          onTerminalInput() {
            subscribed = true
            return () => {}
          },
        },
      }
      // Act
      await handlers.get("session_start")({}, context)
      await commands.get("ide").handler("", context)
      process.stdin.emit("data", "\x1b[I")

      // Assert
      assert.equal(subscribed, false)
    },
    {
      platform: "darwin",
    }
  )
})

test("when terminal input listeners are unavailable, focus routing warns", async () => {
  await withBridge(
    BASE_PORT + 9,
    async ({ handlers }) => {
      // Arrange
      const notifications = []
      // Act
      await handlers.get("session_start")(
        {},
        {
          hasUI: true,
          ui: {
            notify(message, type) {
              notifications.push({ message, type })
            },
          },
        }
      )
      // Assert
      assert.equal(notifications[0]?.type, "warning")
    },
    {
      flags: {
        "claim-ide-context-on-focus": true,
      },
    }
  )
})

test("when the focus flag is enabled, an xterm focus report claims the bridge", async () => {
  await withBridge(
    BASE_PORT + 7,
    async ({ handlers, stateFile }) => {
      // Arrange
      const ownerPort = BASE_PORT + 8
      const ownerServer = createServer((_request, response) => {
        response.writeHead(200, {
          "Content-Type": "application/json",
        })
        response.end(JSON.stringify({ ok: true, instanceId: "owner-instance" }))
      })
      await new Promise((resolve) => ownerServer.listen(ownerPort, "127.0.0.1", resolve))

      let focusHandler
      let focusUnsubscribed = false
      try {
        await fs.mkdir(path.dirname(stateFile), {
          recursive: true,
        })
        await fs.writeFile(
          stateFile,
          JSON.stringify({
            endpoint: `http://127.0.0.1:${ownerPort}`,
            token: "owner-token",
            instanceId: "owner-instance",
          })
        )
        await handlers.get("session_start")(
          {},
          {
            hasUI: true,
            ui: {
              onTerminalInput(handler) {
                focusHandler = handler
                return () => {
                  focusUnsubscribed = true
                }
              },
            },
          }
        )

        // Act
        const focusResult = focusHandler("\x1b[I")
        await waitFor(
          async () =>
            JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint ===
            `http://127.0.0.1:${BASE_PORT + 7}`
        )

        // Assert
        assert.deepEqual(focusResult, { consume: true })
        await handlers.get("session_shutdown")()
        assert.equal(focusUnsubscribed, true)
      } finally {
        await new Promise((resolve) => ownerServer.close(resolve))
      }
    },
    {
      flags: {
        "claim-ide-context-on-focus": true,
      },
    }
  )
})

async function withOtherConsole(stateFile, run) {
  const runtime = createBridgeRuntime({
    deliverPrompt() {},
    notify() {},
    packageFile: path.resolve("package.json"),
    stateFile,
    defaultPort: 0,
  })
  try {
    await runtime.start()
    await runtime.claim({ force: true })
    await run(runtime)
  } finally {
    await runtime.close()
  }
}

test("when ordinary focus selects a console, its local log distinguishes selection from delivery", async (t) => {
  // Arrange
  const ptyxisVersion = process.env.PTYXIS_VERSION
  if (ptyxisVersion !== undefined) {
    delete process.env.PTYXIS_VERSION
    t.after(() => {
      process.env.PTYXIS_VERSION = ptyxisVersion
    })
  }

  await withBridge(
    0,
    async ({ handlers, stateFile, homeDirectory }) => {
      let reportInput
      const context = {
        hasUI: true,
        ui: {
          onTerminalInput(handler) {
            reportInput = handler
            return () => {}
          },
        },
      }
      await handlers.get("session_start")({}, context)
      const directory = path.join(homeDirectory, ".omp", "agent", "send-context-diagnostics")
      const [filename] = await fs.readdir(directory)
      await withOtherConsole(stateFile, async (otherConsole) => {
        // Act
        reportInput("\x1b[I")
        await waitFor(
          async () =>
            JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint !== otherConsole.endpoint
        )
        await handlers.get("session_shutdown")()

        // Assert
        const records = (await fs.readFile(path.join(directory, filename), "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
        const focusIndex = records.findIndex((record) => record.details?.operation === "focus-in")
        assert.notEqual(focusIndex, -1)
        const events = records.slice(focusIndex + 1).map((record) => record.event)
        assert.deepEqual(
          events.filter((event) => event.startsWith("foreground_")),
          ["foreground_not_required"]
        )
        assert.ok(events.indexOf("claim_completed") > events.indexOf("foreground_not_required"))
        assert.ok(!events.includes("delivery"))
      })
    },
    { platform: "linux", pluginSettings: { diagnostics: true } }
  )
})

test("when typing in an already-focused console, it selects without treating probes as activity", async () => {
  await withBridge(BASE_PORT + 30, async ({ handlers, stateFile }) => {
    // Arrange
    await withOtherConsole(stateFile, async (otherConsole) => {
      let inputHandler
      let editorText = ""
      const context = {
        hasUI: true,
        ui: {
          onTerminalInput(handler) {
            inputHandler = handler
            return () => {}
          },
          async pasteToEditor(text) {
            editorText += text
          },
        },
      }
      // Act
      await handlers.get("session_start")({}, context)
      inputHandler("\x1b[1;1R\x1b[?1;2c\x1b[?1u\x1b[?1004;1$y\x1b]10;rgb:ffff/ffff/ffff\x1b\\")
      // Assert
      assert.equal(JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint, otherConsole.endpoint)

      assert.deepEqual(inputHandler("draft"), { data: "draft" })
      await waitFor(
        async () =>
          JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint !== otherConsole.endpoint
      )
      const selected = JSON.parse(await fs.readFile(stateFile, "utf8"))
      assert.equal((await postContext(selected, { prompt: "typed-console-context" })).status, 200)
      assert.equal(editorText, "typed-console-context ")
    })
  })
})

test("when an older process resumes after suspend, focus selects it over a restarted console", async (t) => {
  await withBridge(BASE_PORT + 39, async ({ handlers, stateFile }) => {
    // Arrange
    await withOtherConsole(stateFile, async (otherConsole) => {
      let inputHandler
      let editorText = ""
      const context = {
        hasUI: true,
        ui: {
          onTerminalInput(handler) {
            inputHandler = handler
            return () => {}
          },
          async pasteToEditor(text) {
            editorText += text
          },
        },
      }
      await handlers.get("session_start")({}, context)
      await otherConsole.claim({ force: true, claimedAt: Date.now() - 1000 })
      const originalNow = performance.now.bind(performance)
      t.mock.method(performance, "now", () => originalNow() - 28_027_833)

      // Act
      inputHandler("\x1b[I")
      await waitFor(
        async () =>
          JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint !== otherConsole.endpoint
      )
      const selected = JSON.parse(await fs.readFile(stateFile, "utf8"))
      const response = await postContext(selected, { prompt: "resumed-console-context" })

      // Assert
      assert.equal(response.status, 200)
      assert.equal(editorText, "resumed-console-context ")
    })
  })
})

test("when OMP clears the input subscription, a session switch restores it", async () => {
  await withBridge(BASE_PORT + 31, async ({ handlers, stateFile }) => {
    // Arrange
    await withOtherConsole(stateFile, async (otherConsole) => {
      let inputHandler
      let editorText = ""
      const context = {
        hasUI: true,
        ui: {
          onTerminalInput(handler) {
            inputHandler = handler
            return () => {
              inputHandler = undefined
            }
          },
          async pasteToEditor(text) {
            editorText += text
          },
        },
      }
      await handlers.get("session_start")({}, context)
      // Act
      // New-session creation clears listeners before emitting session_switch.
      inputHandler = undefined
      await handlers.get("session_switch")({}, context)
      await otherConsole.claim({ force: true })
      inputHandler("\x1b[I")
      // Assert
      await waitFor(
        async () =>
          JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint !== otherConsole.endpoint
      )
      const selected = JSON.parse(await fs.readFile(stateFile, "utf8"))
      assert.equal((await postContext(selected, { prompt: "new-session-context" })).status, 200)
      assert.equal(editorText, "new-session-context ")
    })
  })
})

test("when a session switch is cancelled, keyboard activity restores routing without claiming on rearm", async () => {
  await withBridge(BASE_PORT + 34, async ({ commands, handlers, stateFile }) => {
    // Arrange
    await withOtherConsole(stateFile, async (otherConsole) => {
      let inputHandler
      let editorText = ""
      const context = {
        hasUI: true,
        ui: {
          notify() {},
          onTerminalInput(handler) {
            inputHandler = handler
            return () => {
              inputHandler = undefined
            }
          },
          async pasteToEditor(text) {
            editorText += text
          },
        },
      }
      await handlers.get("session_start")({}, context)
      // Act
      // OMP clears listeners before its cancellable session_before_switch event.
      inputHandler = undefined
      process.stdin.emit("data", "draft")
      await commands.get("ide").handler("status", context)
      assert.equal(JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint, otherConsole.endpoint)

      inputHandler("draft")
      // Assert
      await waitFor(
        async () =>
          JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint !== otherConsole.endpoint
      )
      const selected = JSON.parse(await fs.readFile(stateFile, "utf8"))
      assert.equal(
        (await postContext(selected, { prompt: "cancelled-session-context" })).status,
        200
      )
      assert.equal(editorText, "cancelled-session-context ")
    })
  })
})

test("when the host omits focus, stdin selects the draft and a late host copy cannot reclaim it", async () => {
  await withBridge(BASE_PORT + 36, async ({ commands, handlers, stateFile }) => {
    // Arrange
    await withOtherConsole(stateFile, async (otherConsole) => {
      let inputHandler
      let draft = ""
      const context = {
        hasUI: true,
        ui: {
          notify() {},
          onTerminalInput(handler) {
            inputHandler = handler
            return () => {}
          },
          pasteToEditor(text) {
            draft += text
          },
        },
      }
      await handlers.get("session_start")({}, context)

      // Act
      process.stdin.emit("data", Buffer.from("\x1b["))
      process.stdin.emit("data", Buffer.from("I"))
      await waitFor(async () => {
        const selected = JSON.parse(await fs.readFile(stateFile, "utf8"))
        return selected.endpoint !== otherConsole.endpoint
      })
      const selected = JSON.parse(await fs.readFile(stateFile, "utf8"))
      const response = await postContext(selected, {
        prompt: "focus-only handoff",
      })
      await otherConsole.claim({ force: true })
      inputHandler("\x1b[I")
      await commands.get("ide").handler("status", context)

      // Assert
      assert.equal(response.status, 200)
      assert.equal(draft, "focus-only handoff ")
      assert.equal(JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint, otherConsole.endpoint)
    })
  })
})

test("when earlier cancellation skips session hooks, stdin activity restores autofocus", async (t) => {
  await withBridge(BASE_PORT + 36, async ({ commands, handlers, stateFile }) => {
    // Arrange
    await withOtherConsole(stateFile, async (otherConsole) => {
      let inputHandler
      let editorText = ""

      const dispatchInput = (data) => inputHandler?.(data)
      // Register the dispatcher without putting the test runner's stdin into flowing mode.
      process.stdin.prependListener("data", dispatchInput)
      t.after(() => process.stdin.removeListener("data", dispatchInput))

      const context = {
        hasUI: true,
        ui: {
          notify() {},
          onTerminalInput(handler) {
            inputHandler = handler
            return () => {
              inputHandler = undefined
            }
          },
          async pasteToEditor(text) {
            editorText += text
          },
        },
      }

      await handlers.get("session_start")({}, context)
      process.stdin.emit("data", "\x1b[I")
      await commands.get("ide").handler("status", context)
      const otherClaimedAt = Date.now() + 1
      await otherConsole.claim({
        force: true,
        claimedAt: otherClaimedAt,
      })
      assert.equal(JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint, otherConsole.endpoint)

      // Act
      // OMP clears input; an earlier cancellation skips both of our switch hooks.
      inputHandler = undefined
      // Model a strictly later focus-in, not a same-millisecond activity tie.
      const focusClock = t.mock.method(Date, "now", () => otherClaimedAt + 1)
      try {
        // Node dispatches stdin before OMP delivers the report to its input listeners.
        process.stdin.emit("data", "\x1b[I")
      } finally {
        focusClock.mock.restore()
      }
      await waitFor(
        async () =>
          JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint !== otherConsole.endpoint
      )

      // Assert
      const selected = JSON.parse(await fs.readFile(stateFile, "utf8"))
      assert.equal((await postContext(selected, { prompt: "skipped-hook-context" })).status, 200)
      assert.equal(editorText, "skipped-hook-context ")

      await otherConsole.claim({
        force: true,
        claimedAt: otherClaimedAt + 2,
      })
      process.stdin.emit("data", "\x1b[O")
      await commands.get("ide").handler("status", context)
      assert.equal(JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint, otherConsole.endpoint)
    })
  })
})

test("when enabled autofocus loses its input subscription, /ide repairs it without later focus-out claims", async () => {
  await withBridge(BASE_PORT + 35, async ({ commands, handlers, stateFile }) => {
    // Arrange
    await withOtherConsole(stateFile, async (otherConsole) => {
      let inputHandler
      let editorText = ""
      const context = {
        hasUI: true,
        ui: {
          notify() {},
          onTerminalInput(handler) {
            inputHandler = handler
            return () => {
              inputHandler = undefined
            }
          },
          async pasteToEditor(text) {
            editorText += text
          },
        },
      }
      await handlers.get("session_start")({}, context)
      // Act
      inputHandler("\x1b[I")
      inputHandler = undefined
      await commands.get("ide").handler("", context)
      const manuallySelected = JSON.parse(await fs.readFile(stateFile, "utf8"))
      assert.equal((await postContext(manuallySelected, { prompt: "manual-context" })).status, 200)

      await otherConsole.claim({ force: true })
      inputHandler("\x1b[O")
      await commands.get("ide").handler("status", context)
      assert.equal(JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint, otherConsole.endpoint)

      inputHandler("\x1b[I")
      // Assert
      await waitFor(
        async () =>
          JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint !== otherConsole.endpoint
      )
      const automaticallySelected = JSON.parse(await fs.readFile(stateFile, "utf8"))
      assert.equal(automaticallySelected.instanceId, manuallySelected.instanceId)
      assert.equal(
        (await postContext(automaticallySelected, { prompt: "automatic-context" })).status,
        200
      )
      assert.equal(editorText, "manual-context automatic-context ")
    })
  })
})

test("when the plugin reloads, it retains activity order without stealing newer console activity", async () => {
  await withBridge(BASE_PORT + 32, async ({ commands, handlers, stateFile, reloadExtension }) => {
    // Arrange
    await withOtherConsole(stateFile, async (otherConsole) => {
      let editorText = ""
      let inputHandler
      const context = {
        hasUI: true,
        ui: {
          notify() {},
          onTerminalInput(handler) {
            inputHandler = handler
            return () => {
              inputHandler = undefined
            }
          },
          async pasteToEditor(text) {
            editorText += text
          },
        },
      }
      await handlers.get("session_start")({}, context)
      // Act
      await commands.get("ide").handler("", context)
      const original = JSON.parse(await fs.readFile(stateFile, "utf8"))

      await reloadExtension()
      await handlers.get("session_start")({}, context)
      const reloaded = JSON.parse(await fs.readFile(stateFile, "utf8"))
      assert.notEqual(reloaded.instanceId, original.instanceId)
      assert.equal(reloaded.claimedAt, original.claimedAt)
      assert.equal((await postContext(reloaded, { prompt: "after-reload" })).status, 200)
      assert.equal(editorText, "after-reload ")

      await reloadExtension(() => {
        process.stdin.emit("data", "\x1b[I")
        return otherConsole.claim({ force: true })
      })
      await handlers.get("session_start")({}, context)
      assert.equal(JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint, otherConsole.endpoint)

      process.stdin.emit("data", "\x1b[I")
      inputHandler("\x1b[I")
      await waitFor(
        async () =>
          JSON.parse(await fs.readFile(stateFile, "utf8")).endpoint !== otherConsole.endpoint
      )

      // Assert
      const selected = JSON.parse(await fs.readFile(stateFile, "utf8"))
      assert.equal((await postContext(selected, { prompt: "refocused-after-reload" })).status, 200)
      assert.equal(editorText, "after-reload refocused-after-reload ")
    })
  })
})

test("when a background restart receives capability and mouse reports, the active console keeps delivery", async () => {
  await withBridge(BASE_PORT + 37, async ({ commands, handlers, stateFile }) => {
    // Arrange
    await withOtherConsole(stateFile, async (otherConsole) => {
      let inputHandler
      const context = {
        hasUI: true,
        ui: {
          notify() {},
          onTerminalInput(handler) {
            inputHandler = handler
            return () => {}
          },
        },
      }
      await handlers.get("session_start")({}, context)

      // Act
      inputHandler("\x1b[?2;0;256S")
      inputHandler("\x1b[<35;12;5M")
      inputHandler("\x1b[<0;12;5m")
      await commands.get("ide").handler("status", context)

      // Assert
      const selected = JSON.parse(await fs.readFile(stateFile, "utf8"))
      assert.equal(selected.endpoint, otherConsole.endpoint)
    })
  })
})

test("when a background session finishes switching, newer terminal activity keeps ownership", async () => {
  await withBridge(BASE_PORT + 38, async ({ handlers, stateFile }) => {
    // Arrange
    await withOtherConsole(stateFile, async (otherConsole) => {
      const context = {
        hasUI: true,
        ui: {
          onTerminalInput() {
            return () => {}
          },
        },
      }
      await handlers.get("session_start")({}, context)

      // Act
      await otherConsole.claim({ force: true })
      await handlers.get("session_switch")({}, context)

      // Assert
      const selected = JSON.parse(await fs.readFile(stateFile, "utf8"))
      assert.equal(selected.endpoint, otherConsole.endpoint)
    })
  })
})

test("when a restarted console sends its first focus-out after another focus-in, it does not steal delivery", async () => {
  await withBridge(BASE_PORT + 33, async ({ commands, handlers, stateFile }) => {
    // Arrange
    await withOtherConsole(stateFile, async (otherConsole) => {
      let inputHandler
      const context = {
        hasUI: true,
        ui: {
          notify() {},
          onTerminalInput(handler) {
            inputHandler = handler
            return () => {}
          },
        },
      }
      await handlers.get("session_start")({}, context)
      await otherConsole.claim({ force: true })

      // Act
      inputHandler("\x1b[O")
      await commands.get("ide").handler("status", context)

      // Assert
      const selected = JSON.parse(await fs.readFile(stateFile, "utf8"))
      assert.equal(selected.endpoint, otherConsole.endpoint)
    })
  })
})
