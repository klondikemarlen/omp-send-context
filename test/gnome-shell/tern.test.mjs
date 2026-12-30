import assert from "node:assert/strict"
import { execFile, spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const hasGjs = spawnSync("gjs", ["--version"]).status === 0
const runFile = promisify(execFile)
const client = fileURLToPath(new URL("./tern-client.js", import.meta.url))
const helper = fileURLToPath(import.meta.resolve("#root/tern/helper.js"))

async function runShortcut(t, action) {
  const home = await mkdtemp(join(tmpdir(), "omp-gnome-tern-"))
  t.after(() => rm(home, { recursive: true, force: true }))
  const requests = []
  const server = createServer(async (request, response) => {
    let body = ""
    request.setEncoding("utf8")
    for await (const chunk of request) body += chunk
    requests.push({ instance: request.headers["x-omp-instance-id"], envelope: JSON.parse(body) })
    response.writeHead(action === "stale-target" ? 409 : 200)
    response.end()
  })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const directory = join(home, ".omp", "agent")
  await mkdir(directory, { recursive: true })
  const state = {
    endpoint: `http://127.0.0.1:${server.address().port}`,
    instanceId: "chosen-console",
    token: "test-token",
    claimedAt: action === "no-target" ? 0 : Date.now(),
  }
  await writeFile(join(directory, "editor-context-bridge.json"), JSON.stringify(state))

  const daemon = join(home, "test.sock")
  const args = ["--", "gjs", "-m", client, helper, action]
  const { stdout } = await runFile("dbus-run-session", args, {
    env: { ...process.env, HOME: home, XDG_RUNTIME_DIR: home, TERN_DAEMON_SOCKET: daemon },
    timeout: 4000,
  })
  const focus = JSON.parse(await readFile(join(home, "omp-tern-focus-v1.json"), "utf8"))
  return { result: JSON.parse(stdout), requests, focus, daemon }
}

describe("Tern desktop shortcut in GJS", { skip: !hasGjs }, () => {
  test("when the focused pane supplies selected text, one handoff targets the chosen console", async (t) => {
    // Arrange
    const action = "send"

    // Act
    const { result, requests, focus, daemon } = await runShortcut(t, action)

    // Assert
    assert.deepEqual(result, { delivered: true })
    assert.equal(focus.daemon, daemon)
    assert.equal(focus.pane, "71")
    assert.equal(requests.length, 1)
    const [{ instance, envelope }] = requests
    assert.equal(instance, "chosen-console")
    assert.equal(envelope.source, "gnome")
    assert.equal(envelope.metadata.application, "so.stencil.tern.desktop")
    assert.match(envelope.prompt, /selected λ\n\[selection truncated\]/)
  })

  for (const [condition, action, expected] of [
    ["no console has claimed focus", "no-target", { error: "Focus an OMP console first." }],
    ["the source loses focus", "lost-focus", { delivered: false }],
    [
      "a different pane answers",
      "changed-pane",
      { error: "Tern focus changed. Select the text again." },
    ],
    ["nothing is selected", "empty", { error: "Select text in the focused Tern pane." }],
  ]) {
    test(`when ${condition}, no handoff reaches the bridge`, async (t) => {
      // Arrange
      const expectedRequests = []

      // Act
      const { result, requests } = await runShortcut(t, action)

      // Assert
      assert.deepEqual(result, expected)
      assert.deepEqual(requests, expectedRequests)
    })
  }

  test("when OMP rejects a stale target, the shortcut does not retry another console", async (t) => {
    // Arrange
    const action = "stale-target"

    // Act
    const { result, requests } = await runShortcut(t, action)

    // Assert
    assert.deepEqual(result, { error: "OMP bridge returned 409" })
    assert.deepEqual(
      requests.map((request) => request.instance),
      ["chosen-console"]
    )
  })
})
