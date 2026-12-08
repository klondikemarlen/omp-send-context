import test from "node:test"
import assert from "node:assert/strict"

import {
  createDesktopEnvelope,
  createEnvelope,
  formatPrompt,
  isPtyxisApplication,
} from "#root/gnome-shell/context.js"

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
  assert.equal(envelope.version, 1)
  assert.equal(envelope.source, "ptyxis")
  assert.deepEqual(envelope.metadata, {
    application: "org.gnome.Ptyxis",
    title: "Project terminal",
  })
  assert.match(envelope.prompt, /^## Ptyxis terminal$/m)
  assert.match(envelope.prompt, /selected terminal text/)
})

test("when creating a desktop envelope, it describes the GNOME application without browser metadata", () => {
  // Arrange
  const context = {
    selectionText: "selected application text",
    application: "org.example.Editor.desktop",
    windowTitle: "Project document\nDraft",
  }

  // Act
  const envelope = createDesktopEnvelope(context)

  // Assert
  assert.deepEqual(envelope, {
    version: 1,
    source: "gnome",
    prompt: [
      "# OMP Agent Handoff",
      "## GNOME desktop application",
      "- Application: org.example.Editor.desktop",
      "- Window: Project document Draft",
      "## Selected text",
      "```\nselected application text\n```",
      "",
    ].join("\n\n"),
    metadata: {
      application: "org.example.Editor.desktop",
      title: "Project document Draft",
    },
  })
})

test("when checking known Ptyxis app and desktop IDs, they are recognized", () => {
  // Arrange
  const ptyxisApplications = [
    "org.gnome.Ptyxis",
    "org.gnome.Ptyxis.desktop",
    "org.gnome.Ptyxis.Devel",
    "org.gnome.Ptyxis.Devel.desktop",
    "app.devsuite.Ptyxis",
    "app.devsuite.Ptyxis.desktop",
  ]

  // Act
  const recognized = ptyxisApplications.filter(isPtyxisApplication)

  // Assert
  assert.deepEqual(recognized, ptyxisApplications)
})

test("when GNOME Terminal is focused, it is not classified as Ptyxis", () => {
  // Arrange
  const application = "org.gnome.Terminal"

  // Act
  const isPtyxis = isPtyxisApplication(application)

  // Assert
  assert.equal(isPtyxis, false)
})

test("when an unrelated desktop ID contains Ptyxis, it is not treated as a terminal", () => {
  // Arrange
  const application = "org.example.PtyxisEditor.desktop"

  // Act
  const isPtyxis = isPtyxisApplication(application)

  // Assert
  assert.equal(isPtyxis, false)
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

test("when a desktop selection exceeds the limit, only the bounded selection is sent", () => {
  // Arrange
  const boundedText = "a".repeat(128 * 1024)
  const context = {
    selectionText: `${boundedText}not sent`,
    application: "org.example.Editor.desktop",
    windowTitle: "Editor",
  }

  // Act
  const envelope = createDesktopEnvelope(context)

  // Assert
  assert.ok(envelope.prompt.endsWith(`\`\`\`\n${boundedText}\n[selection truncated]\n\`\`\`\n\n`))
})

test("when selected text contains backticks, the prompt fence is longer than the selection run", () => {
  // Arrange
  const context = {
    selectionText: "first line\n````\nsecond line",
    application: "org.example.Editor.desktop",
    windowTitle: "Editor",
  }

  // Act
  const { prompt } = createDesktopEnvelope(context)

  // Assert
  assert.match(prompt, /^`````\nfirst line\n````\nsecond line\n`````$/m)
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
