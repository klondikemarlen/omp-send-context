const MAX_SELECTION_LENGTH = 128 * 1024
const MAX_METADATA_LENGTH = 256

const PTYXIS_APPLICATION_IDS = new Set([
  "org.gnome.Ptyxis",
  "org.gnome.Ptyxis.Devel",
  "app.devsuite.Ptyxis",
])

export function isPtyxisApplication(application) {
  if (typeof application !== "string") return false

  return PTYXIS_APPLICATION_IDS.has(application.replace(/\.desktop$/, ""))
}

export function createEnvelope({ selectionText, application, windowTitle }) {
  if (typeof selectionText !== "string" || selectionText.trim().length === 0) {
    throw new Error("Select text before sending context to OMP.")
  }

  let boundedSelectionText = selectionText
  if (selectionText.length > MAX_SELECTION_LENGTH) {
    // If the last available UTF-16 unit starts a pair, omit the whole character.
    const splitsCharacter = selectionText.codePointAt(MAX_SELECTION_LENGTH - 1) > 0xffff
    const end = splitsCharacter ? MAX_SELECTION_LENGTH - 1 : MAX_SELECTION_LENGTH
    boundedSelectionText = `${selectionText.slice(0, end)}\n[selection truncated]`
  }

  const sanitizedApplicationName = sanitizeMetadata(application, "unknown application")
  const sanitizedWindowTitle = sanitizeMetadata(windowTitle, "untitled window")

  return {
    version: 1,
    source: "ptyxis",
    prompt: formatPrompt({
      selectionText: boundedSelectionText,
      application: sanitizedApplicationName,
      windowTitle: sanitizedWindowTitle,
    }),
    metadata: {
      application: sanitizedApplicationName,
      title: sanitizedWindowTitle,
    },
  }
}

export function formatPrompt({ selectionText, application: applicationName, windowTitle }) {
  const selectionFence = createSelectionFence(selectionText)

  return [
    "# OMP Agent Handoff",
    "## Ptyxis terminal",
    `- Application: ${applicationName}`,
    `- Window: ${windowTitle}`,
    "## Selected text",
    `${selectionFence}\n${selectionText}\n${selectionFence}`,
    "",
  ].join("\n\n")
}

function createSelectionFence(selectionText) {
  const longestBacktickRun = (selectionText.match(/`+/g) ?? []).reduce(
    (longestRun, backtickRun) => Math.max(longestRun, backtickRun.length),
    0
  )

  return "`".repeat(Math.max(3, longestBacktickRun + 1))
}

function sanitizeMetadata(value, fallback) {
  if (typeof value !== "string") return fallback

  const cleanedText = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim()

  if (!cleanedText) return fallback

  return cleanedText.slice(0, MAX_METADATA_LENGTH)
}
