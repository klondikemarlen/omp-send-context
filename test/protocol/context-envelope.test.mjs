import test from "node:test"
import assert from "node:assert/strict"

import { isContextEnvelope } from "#root/omp/bridge-runtime.js"

test("when an envelope uses an unsupported version, the bridge rejects it", () => {
  // Arrange
  const envelope = {
    version: 2,
    source: "gnome",
    prompt: "selected text",
  }

  // Act
  const accepted = isContextEnvelope(envelope)

  // Assert
  assert.equal(accepted, false)
})

test("when an envelope uses an unsupported source, the bridge rejects it", () => {
  // Arrange
  const envelope = {
    version: 1,
    source: "invalid",
    prompt: "selected text",
  }

  // Act
  const accepted = isContextEnvelope(envelope)

  // Assert
  assert.equal(accepted, false)
})

test("when an envelope has an empty prompt, the bridge rejects it", () => {
  // Arrange
  const envelope = {
    version: 1,
    source: "gnome",
    prompt: "",
  }

  // Act
  const accepted = isContextEnvelope(envelope)

  // Assert
  assert.equal(accepted, false)
})

test("when an envelope uses an array for metadata, the bridge rejects it", () => {
  // Arrange
  const envelope = {
    version: 1,
    source: "gnome",
    prompt: "selected text",
    metadata: [],
  }

  // Act
  const accepted = isContextEnvelope(envelope)

  // Assert
  assert.equal(accepted, false)
})

test("when an envelope metadata URL is not a string, the bridge rejects it", () => {
  // Arrange
  const envelope = {
    version: 1,
    source: "gnome",
    prompt: "selected text",
    metadata: {
      url: 42,
    },
  }

  // Act
  const accepted = isContextEnvelope(envelope)

  // Assert
  assert.equal(accepted, false)
})

test("when an envelope metadata title is not a string, the bridge rejects it", () => {
  // Arrange
  const envelope = {
    version: 1,
    source: "gnome",
    prompt: "selected text",
    metadata: {
      title: 42,
    },
  }

  // Act
  const accepted = isContextEnvelope(envelope)

  // Assert
  assert.equal(accepted, false)
})

test("when an array carries otherwise valid envelope properties, the bridge rejects it", () => {
  // Arrange
  const envelope = []
  Object.assign(envelope, {
    version: 1,
    source: "gnome",
    prompt: "selected text",
  })

  // Act
  const accepted = isContextEnvelope(envelope)

  // Assert
  assert.equal(accepted, false)
})
