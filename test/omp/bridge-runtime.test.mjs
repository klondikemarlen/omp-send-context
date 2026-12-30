import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createServer } from "node:http"
import { performance } from "node:perf_hooks"

import { resolveBridgeState } from "../../omp/bridge-discovery.js"
import { createBridgeRuntime } from "../../omp/bridge-runtime.js"

const PACKAGE_FILE = path.resolve("package.json")
const ENVELOPE = {
  version: 1,
  source: "vscode",
  prompt: "@src/example.ts#L1C1",
}

async function availablePort() {
  const server = createServer()
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address()
  await closeServer(server)
  return port
}

async function reservePortRange(size) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const firstPort = await availablePort()
    const servers = []
    try {
      for (let offset = 0; offset < size; offset += 1) {
        const server = createServer()
        await new Promise((resolve, reject) => {
          server.once("error", reject)
          server.listen(firstPort + offset, "127.0.0.1", resolve)
        })
        servers.push(server)
      }
      return { firstPort, servers }
    } catch {
      await Promise.all(servers.map(closeServer))
    }
  }
  throw new Error(`Could not reserve ${size} consecutive local ports`)
}

async function closeServer(server) {
  await new Promise((resolve) => {
    server.close(resolve)
    server.closeAllConnections?.()
  })
}

async function createStateDirectory() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omp-send-context-runtime-"))
  return {
    directory,
    stateFile: path.join(directory, "agent", "editor-context-bridge.json"),
    async cleanup() {
      await fs.rm(directory, { recursive: true, force: true })
    },
  }
}

function createRuntime(stateFile, { delivered = [], defaultPort = 0, onNotify = () => {} } = {}) {
  return createBridgeRuntime({
    deliverPrompt(prompt) {
      delivered.push(prompt)
    },
    notify: onNotify,
    packageFile: PACKAGE_FILE,
    stateFile,
    defaultPort,
  })
}

async function postContext(state, { instanceId, prompt = ENVELOPE.prompt } = {}) {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${state.token}`,
  }
  if (instanceId !== undefined) {
    headers["X-OMP-Instance-Id"] = instanceId
  }
  return fetch(`${state.endpoint}/context`, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...ENVELOPE, prompt }),
  })
}

test("when a bridge claims ownership, it publishes private discovery state", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const defaultPort = await availablePort()
  const runtime = createRuntime(fixture.stateFile, { defaultPort })

  try {
    await runtime.start()

    // Act
    const claimed = await runtime.claim({ force: true })

    // Assert
    assert.equal(claimed, true)
    const state = JSON.parse(await fs.readFile(fixture.stateFile, "utf8"))
    assert.equal(state.endpoint, runtime.endpoint)
    assert.equal(state.version, runtime.version)
    assert.equal(state.claimedAt, runtime.claimedAt)

    const directoryStats = await fs.stat(`${fixture.stateFile}.d`)
    const recordStats = await fs.stat(`${fixture.stateFile}.d/${state.instanceId}.json`)
    assert.equal(directoryStats.mode & 0o777, 0o700)
    assert.equal(recordStats.mode & 0o777, 0o600)
  } finally {
    await runtime.close()
    await fixture.cleanup()
  }
})

test("when a bridge is running, its health response identifies its endpoint", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const runtime = createRuntime(fixture.stateFile)

  try {
    await runtime.start()
    await runtime.claim({ force: true })

    // Act
    const health = await fetch(`${runtime.endpoint}/health`)

    // Assert
    assert.equal(health.status, 200)
    assert.equal((await health.json()).endpoint, runtime.endpoint)
  } finally {
    await runtime.close()
    await fixture.cleanup()
  }
})

test("when context is posted without credentials, the bridge refuses delivery", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const deliveredPrompts = []
  const runtime = createRuntime(fixture.stateFile, { delivered: deliveredPrompts })
  const body = JSON.stringify({ prompt: "ignored" })

  try {
    await runtime.start()
    await runtime.claim({ force: true })

    // Act
    const unauthorized = await fetch(`${runtime.endpoint}/context`, { method: "POST", body })

    // Assert
    assert.equal(unauthorized.status, 401)
    assert.deepEqual(deliveredPrompts, [])
  } finally {
    await runtime.close()
    await fixture.cleanup()
  }
})

test("when authenticated clients post context, only valid prompts are delivered", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const deliveredPrompts = []
  const runtime = createRuntime(fixture.stateFile, { delivered: deliveredPrompts })
  const firefoxEnvelope = {
    version: 1,
    source: "firefox",
    prompt: "github selection",
    metadata: {
      url: "https://github.com/example/repo/pull/1/files#diff-abcR53",
      title: "Pull request",
    },
  }
  const ptyxisEnvelope = {
    version: 1,
    source: "ptyxis",
    prompt: "terminal selection",
    metadata: {
      application: "org.gnome.Ptyxis",
      title: "Terminal",
    },
  }
  const invalidEnvelopes = [
    { prompt: "legacy" },
    { version: 2, source: "vscode", prompt: "unsupported" },
    { version: 1, source: "unknown", prompt: "unsupported" },
    { version: 1, source: "firefox", prompt: "unsupported", metadata: [] },
  ]

  try {
    await runtime.start()
    await runtime.claim({ force: true })
    const state = JSON.parse(await fs.readFile(fixture.stateFile, "utf8"))
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${state.token}`,
    }

    // Act
    const delivered = await postContext(state)

    // Assert
    assert.equal(delivered.status, 200)
    assert.deepEqual(deliveredPrompts, ["@src/example.ts#L1C1"])

    // Act
    const firefoxContext = await fetch(`${runtime.endpoint}/context`, {
      method: "POST",
      headers,
      body: JSON.stringify(firefoxEnvelope),
    })

    // Assert
    assert.equal(firefoxContext.status, 200)

    // Act
    const ptyxisContext = await fetch(`${runtime.endpoint}/context`, {
      method: "POST",
      headers,
      body: JSON.stringify(ptyxisEnvelope),
    })

    // Assert
    assert.equal(ptyxisContext.status, 200)
    assert.deepEqual(deliveredPrompts, [
      "@src/example.ts#L1C1",
      "github selection",
      "terminal selection",
    ])

    for (const body of invalidEnvelopes) {
      // Act
      const invalid = await fetch(`${runtime.endpoint}/context`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      })

      // Assert
      assert.equal(invalid.status, 400)
    }

    assert.deepEqual(deliveredPrompts, [
      "@src/example.ts#L1C1",
      "github selection",
      "terminal selection",
    ])
  } finally {
    await runtime.close()
    await fixture.cleanup()
  }
})

test("when the only bridge closes, it removes its discovery state", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const runtime = createRuntime(fixture.stateFile)

  try {
    await runtime.start()
    await runtime.claim({ force: true })

    // Act
    await runtime.close()

    // Assert
    await assert.rejects(fs.stat(fixture.stateFile))
    assert.deepEqual(await fs.readdir(`${fixture.stateFile}.d`), [])
  } finally {
    await runtime.close()
    await fixture.cleanup()
  }
})

test("when a GNOME desktop envelope is posted, the bridge delivers its prompt", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const deliveredPrompts = []
  const runtime = createRuntime(fixture.stateFile, {
    delivered: deliveredPrompts,
  })

  try {
    await runtime.start()
    await runtime.claim({ force: true })
    const { endpoint, token, instanceId } = await resolveBridgeState(fixture.stateFile)
    const body = JSON.stringify({
      version: 1,
      source: "gnome",
      prompt: "selected document text",
      metadata: {
        application: "org.example.Editor.desktop",
        title: "Project document",
      },
    })

    // Act
    const response = await fetch(`${endpoint}/context`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "X-OMP-Instance-Id": instanceId,
      },
      body,
    })

    // Assert
    assert.equal(response.status, 200)
    assert.deepEqual(deliveredPrompts, ["selected document text"])
  } finally {
    await runtime.close()
    await fixture.cleanup()
  }
})

test("when unclaimed bridges tie, the bridge named by the pointer stays selected", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const first = createRuntime(fixture.stateFile)
  const second = createRuntime(fixture.stateFile)

  try {
    await first.start()
    const selectedBeforeSecondStart = await resolveBridgeState(fixture.stateFile)

    // Act
    await second.start()
    const secondActivity = second.claimedAt
    const claimed = await second.claim()

    // Assert
    assert.equal(selectedBeforeSecondStart.claimedAt, 0)
    assert.equal(secondActivity, 0)
    assert.equal(claimed, false)
    assert.equal(
      (await resolveBridgeState(fixture.stateFile)).instanceId,
      selectedBeforeSecondStart.instanceId
    )
  } finally {
    await Promise.all([first.close(), second.close()])
    await fixture.cleanup()
  }
})

test("when a selected bridge closes, selection returns to the surviving bridge", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const first = createRuntime(fixture.stateFile)
  const second = createRuntime(fixture.stateFile)
  const runtimes = [first, second]

  try {
    await first.start()
    const firstClaimed = await first.claim({ force: true })
    const firstState = await resolveBridgeState(fixture.stateFile)

    // Act
    await second.start()
    const claimedOnStartup = await second.claim()

    // Assert
    assert.equal(firstClaimed, true)
    assert.equal(claimedOnStartup, false)
    assert.equal((await resolveBridgeState(fixture.stateFile)).instanceId, firstState.instanceId)

    // Act
    const secondClaimed = await second.claim({ force: true })
    const secondState = await resolveBridgeState(fixture.stateFile)

    // Assert
    assert.equal(secondClaimed, true)
    assert.equal(
      JSON.parse(await fs.readFile(fixture.stateFile, "utf8")).instanceId,
      secondState.instanceId
    )
    assert.ok(secondState.claimedAt > firstState.claimedAt)

    // Act
    await fs.writeFile(fixture.stateFile, JSON.stringify(firstState), { mode: 0o600 })

    // Assert
    assert.equal((await resolveBridgeState(fixture.stateFile)).instanceId, secondState.instanceId)

    // Act
    await second.close()

    // Assert
    assert.equal((await resolveBridgeState(fixture.stateFile)).instanceId, firstState.instanceId)
  } finally {
    await Promise.all(runtimes.map((runtime) => runtime.close()))
    await fixture.cleanup()
  }
})

test("when forced claims overlap, the latest activity is visible and persists", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const runtime = createRuntime(fixture.stateFile)

  try {
    await runtime.start()

    // Act
    const firstClaim = runtime.claim({ force: true })
    const firstActivity = runtime.claimedAt
    const secondClaim = runtime.claim({ force: true })
    const latestActivity = runtime.claimedAt

    // Assert
    assert.ok(latestActivity >= firstActivity)
    assert.equal(await firstClaim, true)
    assert.equal(await secondClaim, true)
    assert.equal(runtime.claimedAt, latestActivity)
    const selected = await resolveBridgeState(fixture.stateFile)
    const registryStateFile = `${fixture.stateFile}.d/${selected.instanceId}.json`
    const state = JSON.parse(await fs.readFile(registryStateFile, "utf8"))
    assert.equal(state.claimedAt, latestActivity)
  } finally {
    await runtime.close()
    await fixture.cleanup()
  }
})

test("when an earlier activity arrives late, it keeps its timestamp and rank", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const earlyConsole = createRuntime(fixture.stateFile)
  const laterConsole = createRuntime(fixture.stateFile)

  try {
    await earlyConsole.start()
    const eventTime = performance.timeOrigin + performance.now()

    await laterConsole.start()
    await laterConsole.claim({ force: true })
    const laterState = await resolveBridgeState(fixture.stateFile)

    // Act
    const claimed = await earlyConsole.claim({ force: true, claimedAt: eventTime })

    // Assert
    assert.ok(laterState.claimedAt > eventTime)
    assert.equal(claimed, true)
    assert.equal(earlyConsole.claimedAt, eventTime)
    assert.equal((await resolveBridgeState(fixture.stateFile)).instanceId, laterState.instanceId)
  } finally {
    await Promise.all([earlyConsole.close(), laterConsole.close()])
    await fixture.cleanup()
  }
})

test("when ownership changes, automatic delivery moves but explicit stays pinned", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const delivered = []
  const first = createRuntime(fixture.stateFile, { delivered })
  const second = createRuntime(fixture.stateFile, { delivered })

  try {
    await first.start()
    await first.claim({ force: true })
    const firstState = await resolveBridgeState(fixture.stateFile)
    const explicitFirst = await resolveBridgeState(fixture.stateFile, { endpoint: first.endpoint })

    await second.start()
    await second.claim({ force: true })
    const secondState = await resolveBridgeState(fixture.stateFile)

    // Act
    const staleAutomatic = await postContext(firstState, {
      instanceId: firstState.instanceId,
      prompt: "stale",
    })

    // Assert
    assert.equal(explicitFirst.instanceId, firstState.instanceId)
    assert.equal(staleAutomatic.status, 409)
    assert.deepEqual(delivered, [])

    // Act
    const selected = await postContext(secondState, {
      instanceId: secondState.instanceId,
      prompt: "selected",
    })

    // Assert
    assert.equal(selected.status, 200)
    assert.deepEqual(delivered, ["selected"])

    // Act
    const explicitPinned = await postContext(firstState, { prompt: "explicit" })

    // Assert
    assert.equal(explicitPinned.status, 200)
    assert.deepEqual(delivered, ["selected", "explicit"])
  } finally {
    await Promise.all([first.close(), second.close()])
    await fixture.cleanup()
  }
})

test("when the latest owner is dead, discovery selects the live survivor", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const survivor = createRuntime(fixture.stateFile)

  try {
    await survivor.start()
    await survivor.claim({ force: true })
    const survivorState = await resolveBridgeState(fixture.stateFile)
    const deadPort = await availablePort()
    const deadState = {
      endpoint: `http://127.0.0.1:${deadPort}`,
      port: deadPort,
      token: "dead-token",
      pid: 999999,
      instanceId: "dead-owner",
      version: "old",
      updatedAt: new Date().toISOString(),
      claimedAt: survivorState.claimedAt + 1,
    }
    await fs.mkdir(`${fixture.stateFile}.d`, { recursive: true, mode: 0o700 })
    await fs.writeFile(`${fixture.stateFile}.d/dead-owner.json`, JSON.stringify(deadState), {
      mode: 0o600,
    })
    await fs.writeFile(fixture.stateFile, JSON.stringify(deadState), { mode: 0o600 })

    // Act
    const selected = await resolveBridgeState(fixture.stateFile)

    // Assert
    assert.equal(selected.instanceId, survivorState.instanceId)
    assert.equal(JSON.parse(await fs.readFile(fixture.stateFile, "utf8")).instanceId, "dead-owner")
  } finally {
    await survivor.close()
    await fixture.cleanup()
  }
})

test("when the latest owner times out, discovery returns no older console", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const survivor = createRuntime(fixture.stateFile)
  let busyOwner

  try {
    await survivor.start()
    await survivor.claim({ force: true })
    const survivorState = await resolveBridgeState(fixture.stateFile)

    busyOwner = createServer(() => {})
    await new Promise((resolve) => busyOwner.listen(0, "127.0.0.1", resolve))
    const busyState = {
      endpoint: `http://127.0.0.1:${busyOwner.address().port}`,
      token: "busy-token",
      instanceId: "busy-owner",
      claimedAt: survivorState.claimedAt + 1,
    }
    await fs.writeFile(`${fixture.stateFile}.d/busy-owner.json`, JSON.stringify(busyState), {
      mode: 0o600,
    })
    await fs.writeFile(fixture.stateFile, JSON.stringify(busyState), { mode: 0o600 })

    // Act
    const selectedWhileBusy = await resolveBridgeState(fixture.stateFile)

    // Assert
    assert.equal(selectedWhileBusy, undefined)

    // Act
    await closeServer(busyOwner)
    busyOwner = undefined
    await fs.rm(`${fixture.stateFile}.d/busy-owner.json`)
    await fs.writeFile(fixture.stateFile, JSON.stringify(survivorState), { mode: 0o600 })
    const selectedAfterRemoval = await resolveBridgeState(fixture.stateFile)

    // Assert
    assert.equal(selectedAfterRemoval.instanceId, survivorState.instanceId)
  } finally {
    if (busyOwner !== undefined) {
      await closeServer(busyOwner)
    }
    await survivor.close()
    await fixture.cleanup()
  }
})

test("when only a legacy pointer exists, discovery honors configured endpoints", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const runtime = createRuntime(fixture.stateFile)

  try {
    await runtime.start()
    await runtime.claim({ force: true })
    const legacyState = JSON.parse(await fs.readFile(fixture.stateFile, "utf8"))
    delete legacyState.claimedAt
    await fs.rm(`${fixture.stateFile}.d/${legacyState.instanceId}.json`)
    await fs.writeFile(fixture.stateFile, JSON.stringify(legacyState), { mode: 0o600 })

    // Act
    const discovered = await resolveBridgeState(fixture.stateFile)
    const discoveredAtMatchingEndpoint = await resolveBridgeState(fixture.stateFile, {
      endpoint: legacyState.endpoint,
    })
    const discoveredAtDifferentEndpoint = await resolveBridgeState(fixture.stateFile, {
      endpoint: "http://127.0.0.1:1",
    })

    // Assert
    assert.equal(discovered.instanceId, legacyState.instanceId)
    assert.equal(discovered.claimedAt, undefined)
    assert.equal(discoveredAtMatchingEndpoint.instanceId, legacyState.instanceId)
    assert.equal(discoveredAtDifferentEndpoint, undefined)
  } finally {
    await runtime.close()
    await fixture.cleanup()
  }
})

test("when a port is reused, stale bridge identity cannot discover or deliver", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const reusedPort = await availablePort()
  const delivered = []
  const oldRuntime = createRuntime(fixture.stateFile, { defaultPort: reusedPort })
  let replacement

  try {
    await oldRuntime.start()
    await oldRuntime.claim({ force: true })
    const staleState = JSON.parse(await fs.readFile(fixture.stateFile, "utf8"))
    await oldRuntime.close()

    replacement = createRuntime(fixture.stateFile, { defaultPort: reusedPort, delivered })
    await replacement.start()
    await replacement.claim({ force: true })
    const replacementState = await resolveBridgeState(fixture.stateFile)

    const stalePointerFile = path.join(fixture.directory, "stale-pointer.json")
    await fs.writeFile(stalePointerFile, JSON.stringify(staleState), { mode: 0o600 })

    // Act
    const staleDiscovery = await resolveBridgeState(stalePointerFile)
    const staleRequest = await postContext(staleState, {
      instanceId: staleState.instanceId,
      prompt: "stale",
    })

    // Assert
    assert.notEqual(replacementState.instanceId, staleState.instanceId)
    assert.equal(replacementState.endpoint, staleState.endpoint)
    assert.equal(staleDiscovery, undefined)
    assert.equal(staleRequest.status, 401)
    assert.deepEqual(delivered, [])

    // Act
    const currentRequest = await postContext(replacementState, {
      instanceId: replacementState.instanceId,
      prompt: "current",
    })

    // Assert
    assert.equal(currentRequest.status, 200)
    assert.deepEqual(delivered, ["current"])
  } finally {
    await Promise.all([oldRuntime.close(), replacement?.close()])
    await fixture.cleanup()
  }
})

test("when a bridge restarts, seeded activity persists without taking ownership", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const original = createRuntime(fixture.stateFile)
  let restarted
  const newerOwner = createRuntime(fixture.stateFile)

  try {
    await original.start()
    await original.claim({ force: true })
    const inheritedActivity = original.claimedAt
    await original.close()

    await newerOwner.start()
    await newerOwner.claim({ force: true })
    const newerOwnerId = (await resolveBridgeState(fixture.stateFile)).instanceId

    restarted = createBridgeRuntime({
      deliverPrompt() {},
      notify() {},
      packageFile: PACKAGE_FILE,
      stateFile: fixture.stateFile,
      defaultPort: 0,
    })

    // Act
    await restarted.start({ claimedAt: inheritedActivity })
    const restartedActivity = restarted.claimedAt
    const claimed = await restarted.claim()

    // Assert
    assert.equal(restartedActivity, inheritedActivity)
    assert.equal(claimed, false)
    assert.equal((await resolveBridgeState(fixture.stateFile)).instanceId, newerOwnerId)

    // Act
    await newerOwner.close()

    // Assert
    assert.equal((await resolveBridgeState(fixture.stateFile)).claimedAt, inheritedActivity)
  } finally {
    await Promise.all([original.close(), newerOwner.close(), restarted?.close()])
    await fixture.cleanup()
  }
})

test("when a pending claim overlaps shutdown, it cannot restore the closed owner", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const survivor = createRuntime(fixture.stateFile)
  const closing = createRuntime(fixture.stateFile)

  try {
    await survivor.start()
    await survivor.claim({ force: true })
    const survivorId = (await resolveBridgeState(fixture.stateFile)).instanceId
    await closing.start()

    // Act
    const pendingClaim = closing.claim({ force: true })
    const pendingClose = closing.close()
    const claimed = await pendingClaim
    await pendingClose

    // Assert
    assert.equal(claimed, true)
    const selected = await resolveBridgeState(fixture.stateFile)
    assert.equal(selected.instanceId, survivorId)
    const registryEntries = await fs.readdir(`${fixture.stateFile}.d`)
    assert.equal(registryEntries.length, 1)
    const pointer = JSON.parse(await fs.readFile(fixture.stateFile, "utf8"))
    assert.equal(pointer.instanceId, selected.instanceId)
  } finally {
    await Promise.all([survivor.close(), closing.close()])
    await fixture.cleanup()
  }
})

test("when the preferred port range is exhausted, the bridge uses an OS port", async () => {
  // Arrange
  const fixture = await createStateDirectory()
  const reserved = await reservePortRange(20)
  const runtime = createRuntime(fixture.stateFile, { defaultPort: reserved.firstPort })

  try {
    // Act
    await runtime.start()

    // Assert
    assert.ok(runtime.endpoint)
    const runtimePort = Number(new URL(runtime.endpoint).port)
    assert.equal(
      reserved.servers.some((server) => server.address().port === runtimePort),
      false
    )
    assert.equal((await fetch(`${runtime.endpoint}/health`)).status, 200)
  } finally {
    await runtime.close()
    await Promise.all(reserved.servers.map(closeServer))
    await fixture.cleanup()
  }
})
