import assert from "node:assert/strict"
import { execFile, spawnSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const hasGjs = spawnSync("gjs", ["--version"]).status === 0
const fixture = fileURLToPath(new URL("./desktop-selection-client.js", import.meta.url))
const runGjs = promisify(execFile)

async function createWorker(t, { output, exitStatus = 0, delayMs = 0 }) {
  const directory = await mkdtemp(join(tmpdir(), "omp-gnome-selection-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const launchesPath = join(directory, "launches")
  await writeFile(
    join(directory, "selection-worker.js"),
    `import Gio from "gi://Gio"
     import GioUnix from "gi://GioUnix"
     import GLib from "gi://GLib"
     import System from "system"

     const counter = Gio.File.new_for_path(${JSON.stringify(launchesPath)})
     const stream = counter.append_to(Gio.FileCreateFlags.NONE, null)
     stream.write_all(new Uint8Array([1]), null)
     stream.close(null)

     const stdin = new GioUnix.InputStream({ fd: 0 })
     const input = new Gio.DataInputStream({ base_stream: stdin })
     input.read_line_utf8(null)

     const delayMs = ${delayMs}
     if (delayMs > 0) {
       await new Promise((resolve) => {
         GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
           resolve()
           return GLib.SOURCE_REMOVE
         })
       })
     }
     print(${JSON.stringify(JSON.stringify(output))})
     System.exit(${exitStatus})`
  )
  return { directory, launchesPath }
}

async function runDelivery({ directory, launchesPath }, faults = {}) {
  const args = ["-m", fixture, directory, JSON.stringify(faults)]
  const { stdout, stderr } = await runGjs("gjs", args, {
    timeout: 5000,
  })
  const launches = await readFile(launchesPath)
  const delivery = JSON.parse(stdout)

  return {
    ...delivery,
    workerLaunches: launches.length,
    stderr,
  }
}

describe("GNOME generic selection delivery in GJS", { skip: !hasGjs, timeout: 6000 }, () => {
  test("when Text Editor capture succeeds, one desktop handoff is delivered", async (t) => {
    // Arrange
    const worker = await createWorker(t, {
      output: {
        text: "selected document text",
        truncated: false,
      },
    })

    // Act
    const result = await runDelivery(worker)

    // Assert
    assert.equal(result.delivered, true)
    assert.equal(result.workerLaunches, 1)
    assert.equal(result.sent.length, 1)
    assert.equal(result.sent[0].source, "gnome")
    assert.equal(result.sent[0].metadata.application, "org.gnome.TextEditor.desktop")
    assert.match(result.sent[0].prompt, /selected document text/)
  })

  test("when the worker truncates an exact-limit selection, the handoff includes one notice", async (t) => {
    // Arrange
    const boundedText = "a".repeat(128 * 1024)
    const worker = await createWorker(t, {
      output: {
        text: boundedText,
        truncated: true,
      },
    })

    // Act
    const result = await runDelivery(worker)

    // Assert
    assert.equal(result.delivered, true)
    assert.equal(result.sent.length, 1)
    assert.equal(
      result.sent[0].prompt,
      [
        "# OMP Agent Handoff",
        "## GNOME desktop application",
        "- Application: org.gnome.TextEditor.desktop",
        "- Window: Private Document",
        "## Selected text",
        `\`\`\`\n${boundedText}\n[selection truncated]\n\`\`\``,
        "",
      ].join("\n\n")
    )
  })

  test("when there is no selected text, the worker reason is logged and there is no handoff", async (t) => {
    // Arrange
    const worker = await createWorker(t, { output: { reason: "selection-unavailable" } })

    // Act
    const result = await runDelivery(worker)

    // Assert
    assert.equal(result.delivered, false)
    assert.equal(result.workerLaunches, 1)
    assert.equal(result.bridgeReads, 0)
    assert.deepEqual(result.sent, [])
    assert.match(result.stderr, /selection capture refused \(selection-unavailable\)/)
  })

  test("when a focused application exposes no text interface, unsupported capture does not deliver", async (t) => {
    // Arrange
    const worker = await createWorker(t, { output: { reason: "focused-text-not-found" } })

    // Act
    const result = await runDelivery(worker)

    // Assert
    assert.equal(result.delivered, false)
    assert.equal(result.bridgeReads, 0)
    assert.deepEqual(result.sent, [])
    assert.match(result.stderr, /selection capture refused \(focused-text-not-found\)/)
  })

  test("when a worker returns an unknown refusal and text, neither is exposed", async (t) => {
    // Arrange
    const worker = await createWorker(t, {
      output: {
        reason: "Private Document\nBearer private-bridge-token",
        text: "selected document text",
      },
    })

    // Act
    const result = await runDelivery(worker)

    // Assert
    assert.equal(result.delivered, false)
    assert.equal(result.bridgeReads, 0)
    assert.deepEqual(result.sent, [])
    assert.match(result.stderr, /selection capture refused \(invalid-worker-output\)/)
    assert.doesNotMatch(
      result.stderr,
      /Private Document|private-bridge-token|selected document text/
    )
  })

  test("when the worker returns a non-boolean truncation flag, its selection is refused", async (t) => {
    // Arrange
    const worker = await createWorker(t, {
      output: {
        text: "selected document text",
        truncated: "true",
      },
    })

    // Act
    const result = await runDelivery(worker)

    // Assert
    assert.equal(result.delivered, false)
    assert.equal(result.bridgeReads, 0)
    assert.deepEqual(result.sent, [])
    assert.match(result.stderr, /selection capture refused \(invalid-worker-output\)/)
  })

  test("when the worker exits unsuccessfully after producing text, nothing is delivered", async (t) => {
    // Arrange
    const worker = await createWorker(t, {
      output: {
        text: "selected document text",
        truncated: false,
      },
      exitStatus: 1,
    })

    // Act
    const result = await runDelivery(worker)

    // Assert
    assert.equal(result.delivered, false)
    assert.equal(result.bridgeReads, 0)
    assert.deepEqual(result.sent, [])
    assert.match(result.stderr, /selection capture refused \(worker-process-failed\)/)
  })

  test("when the worker times out, it is not retried and the timeout is distinguished", async (t) => {
    // Arrange
    const worker = await createWorker(t, {
      output: {
        text: "late selection",
        truncated: false,
      },
      delayMs: 3500,
    })

    // Act
    const result = await runDelivery(worker)

    // Assert
    assert.equal(result.delivered, false)
    assert.equal(result.workerLaunches, 1)
    assert.equal(result.bridgeReads, 0)
    assert.deepEqual(result.sent, [])
    assert.match(result.stderr, /selection capture refused \(worker-timeout\)/)
  })

  test("when focus changes before bridge state is ready, the captured text is not sent", async (t) => {
    // Arrange
    const worker = await createWorker(t, {
      output: {
        text: "old selection",
        truncated: false,
      },
    })
    const faults = { focusChangesDuringRead: true }

    // Act
    const result = await runDelivery(worker, faults)

    // Assert
    assert.equal(result.delivered, false)
    assert.equal(result.bridgeReads, 1)
    assert.deepEqual(result.sent, [])
    assert.match(result.stderr, /selection capture refused \(focus-changed\)/)
  })

  test("when bridge state cannot be read, generic capture fails without reporting private details", async (t) => {
    // Arrange
    const worker = await createWorker(t, {
      output: {
        text: "selected document text",
        truncated: false,
      },
    })
    const faults = { bridgeReadError: "private-bridge-token" }

    // Act
    const result = await runDelivery(worker, faults)

    // Assert
    assert.equal(result.delivered, false)
    assert.equal(result.bridgeReads, 1)
    assert.deepEqual(result.sent, [])
    assert.match(result.stderr, /selection capture refused \(bridge-state-unavailable\)/)
    assert.doesNotMatch(result.stderr, /private-bridge-token/)
  })

  test("when the bridge send fails, the generic route reports a safe outcome and does not retry", async (t) => {
    // Arrange
    const worker = await createWorker(t, {
      output: {
        text: "selected document text",
        truncated: false,
      },
    })
    const faults = { bridgeSendError: "private-bridge-token" }

    // Act
    const result = await runDelivery(worker, faults)

    // Assert
    assert.equal(result.delivered, false)
    assert.equal(result.sent.length, 1)
    assert.match(result.stderr, /desktop handoff unconfirmed \(bridge-send-failed\)/)
    assert.doesNotMatch(result.stderr, /private-bridge-token/)
  })
})
