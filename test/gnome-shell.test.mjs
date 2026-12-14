import test from "node:test"
import assert from "node:assert/strict"

import { createEnvelope, formatPrompt, isPtyxisApplication } from "#root/gnome-shell/context.js"

test("when creating a Ptyxis envelope, selected text and window metadata are included", () => {
  // Arrange
  const context = {
    selectionText: "selected terminal text",
    application: "org.gnome.Ptyxis",
    windowTitle: "Project terminal",
  }

  // Act
  const envelope = createEnvelope(context)

  // Assert
  assert.deepEqual(envelope.metadata, {
    application: "org.gnome.Ptyxis",
    title: "Project terminal",
  })
  assert.match(envelope.prompt, /selected terminal text/)
})

test("when checking an application name, Ptyxis is recognized and other terminals are not", () => {
  // Arrange
  const ptyxisApplication = "org.gnome.Ptyxis"
  const otherTerminalApplication = "org.gnome.Terminal"

  // Act
  const isPtyxis = isPtyxisApplication(ptyxisApplication)
  const isOtherTerminalPtyxis = isPtyxisApplication(otherTerminalApplication)

  // Assert
  assert.equal(isPtyxis, true)
  assert.equal(isOtherTerminalPtyxis, false)
})

test("when checking desktop IDs, only exact supported Ptyxis identities match", () => {
  // Arrange
  const supportedIds = ["org.gnome.Ptyxis", "org.gnome.Ptyxis.Devel", "app.devsuite.Ptyxis"]
  const supportedNames = supportedIds.flatMap((id) => [id, `${id}.desktop`])
  const applicationNames = [...supportedNames, "org.example.PtyxisEditor.desktop"]

  // Act
  const recognizedNames = applicationNames.filter(isPtyxisApplication)

  // Assert
  assert.deepEqual(recognizedNames, supportedNames)
})

test("when the terminal selection limit splits an emoji, the handoff omits the whole emoji", () => {
  // Arrange
  const prefix = "a".repeat(128 * 1024 - 1)
  const context = {
    selectionText: `${prefix}\u{1f642}`,
    application: "org.gnome.Ptyxis",
    windowTitle: "Terminal",
  }

  // Act
  const { prompt } = createEnvelope(context)

  // Assert
  assert.equal(
    prompt,
    [
      "# OMP Agent Handoff",
      "## Ptyxis terminal",
      "- Application: org.gnome.Ptyxis",
      "- Window: Terminal",
      "## Selected text",
      `\`\`\`\n${prefix}\n[selection truncated]\n\`\`\``,
      "",
    ].join("\n\n")
  )
})

test("when creating an envelope with an empty selection, a selection error is thrown", () => {
  // Arrange
  const context = {
    selectionText: " \n",
    application: "terminal",
    windowTitle: "Terminal",
  }

  // Act and Assert
  assert.throws(() => createEnvelope(context), Error)
})

test("when selected text contains backticks, the prompt fence is longer than the selection run", () => {
  // Arrange
  const context = {
    selectionText: "contains ```",
    application: "terminal",
    windowTitle: "Terminal",
  }

  // Act
  const prompt = formatPrompt(context)

  // Assert
  assert.match(prompt, /````\ncontains ```\n````/)
})

test("when selected text has a long backtick run, the prompt fence remains longer", () => {
  // Arrange
  const context = {
    selectionText: "`".repeat(4096),
    application: "terminal",
    windowTitle: "Terminal",
  }

  // Act
  const prompt = formatPrompt(context)

  // Assert
  assert.match(prompt, /`{4097}/)
})
