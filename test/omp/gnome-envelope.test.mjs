import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { createBridgeRuntime } from "#root/omp/bridge-runtime.js"

test("when a GNOME envelope is retried with valid credentials, only the authenticated request delivers it", async (t) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), "omp-gnome-envelope-"))
  const stateFile = join(directory, "editor-context-bridge.json")
  const deliveredPrompts = []
  const runtime = createBridgeRuntime({
    stateFile,
    defaultPort: 0,
    packageFile: fileURLToPath(import.meta.resolve("#root/package.json")),
    deliverPrompt: (prompt) => deliveredPrompts.push(prompt),
    notify: () => {},
  })
  t.after(async () => {
    await runtime.close()
    await rm(directory, { recursive: true, force: true })
  })
  await runtime.start()
  await runtime.claim({
    force: true,
  })
  const { token } = JSON.parse(await readFile(stateFile, "utf8"))
  const body = JSON.stringify({
    version: 1,
    source: "gnome",
    prompt: "Selected GNOME document text",
    metadata: {
      application: "org.gnome.TextEditor.desktop",
      title: "Selected document",
    },
  })

  // Act
  const unauthenticatedResponse = await fetch(`${runtime.endpoint}/context`, {
    method: "POST",
    body,
  })
  const unauthenticatedDeliveryCount = deliveredPrompts.length
  const authenticatedResponse = await fetch(`${runtime.endpoint}/context`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body,
  })

  // Assert
  assert.equal(unauthenticatedResponse.status, 401)
  assert.equal(unauthenticatedDeliveryCount, 0)
  assert.equal(authenticatedResponse.status, 200)
  assert.deepEqual(deliveredPrompts, ["Selected GNOME document text"])
})
