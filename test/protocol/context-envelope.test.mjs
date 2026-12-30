import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"

import { isContextEnvelope } from "#root/omp/bridge-runtime.js"
import { assertEnvelope } from "../../firefox/native-host/omp-send-context-host.mjs"

const fixture = JSON.parse(
  await readFile(new URL("../../protocol/context-envelope.example.json", import.meta.url), "utf8")
)

test("when the envelope schema is loaded, it declares the shared field contract", async () => {
  // Arrange
  const schemaFile = new URL("../../protocol/context-envelope.schema.json", import.meta.url)

  // Act
  const schema = JSON.parse(await readFile(schemaFile, "utf8"))

  // Assert
  assert.equal(schema.type, "object")
  assert.deepEqual(schema.required, ["version", "source", "prompt"])
  assert.equal(schema.properties.version.const, 1)
  assert.deepEqual(schema.properties.source.enum, ["vscode", "firefox", "ptyxis", "gnome"])
  assert.equal(schema.properties.prompt.minLength, 1)
  assert.equal(schema.properties.metadata.type, "object")
  assert.equal(schema.properties.metadata.properties.url.type, "string")
  assert.equal(schema.properties.metadata.properties.title.type, "string")
})

test("when given a valid context envelope, the bridge and native host accept it", () => {
  // Arrange
  const ptyxisEnvelope = {
    ...fixture,
    source: "ptyxis",
    metadata: { application: "org.gnome.Ptyxis", title: "Terminal" },
  }

  for (const envelope of [fixture, ptyxisEnvelope]) {
    // Act
    const accepted = isContextEnvelope(envelope)

    // Assert
    assert.equal(accepted, true)
    assert.doesNotThrow(() => assertEnvelope(envelope))
  }
})

test("when a generic GNOME envelope is sent, the bridge accepts the desktop source", () => {
  // Arrange
  const envelope = {
    version: 1,
    source: "gnome",
    prompt: "selected document text",
    metadata: {
      application: "org.example.Editor.desktop",
      title: "Project document",
    },
  }

  // Act
  const accepted = isContextEnvelope(envelope)

  // Assert
  assert.equal(accepted, true)
})

test("when envelope fields are invalid, the bridge and native host reject them", () => {
  // Arrange
  const invalidEnvelopes = [
    [{ ...fixture, version: 2 }, /version 1 context envelope/],
    [{ ...fixture, prompt: "" }, /version 1 context envelope/],
    [{ ...fixture, metadata: [] }, /object metadata/],
    [{ ...fixture, metadata: { url: 42 } }, /string metadata URL/],
    [{ ...fixture, metadata: { title: 42 } }, /string metadata title/],
  ]

  for (const [envelope, error] of invalidEnvelopes) {
    // Act
    const accepted = isContextEnvelope(envelope)

    // Assert
    assert.equal(accepted, false)
    assert.throws(() => assertEnvelope(envelope), error)
  }
})

test("when an envelope source is unknown, the bridge and native host reject it", () => {
  // Arrange
  const envelope = { ...fixture, source: "invalid" }

  // Act
  const accepted = isContextEnvelope(envelope)

  // Assert
  assert.equal(accepted, false)
  assert.throws(() => assertEnvelope(envelope), /version 1 context envelope/)
})

test("when an envelope is an array, the bridge and native host reject it", () => {
  // Arrange
  const envelope = []
  envelope.version = 1
  envelope.source = "vscode"
  envelope.prompt = "context"

  // Act
  const accepted = isContextEnvelope(envelope)

  // Assert
  assert.equal(accepted, false)
  assert.throws(() => assertEnvelope(envelope), /context envelope/)
})
