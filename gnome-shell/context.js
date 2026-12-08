import { MAX_SELECTION_LENGTH } from "./selection-limits.js"

const MAX_METADATA_LENGTH = 256

const PTYXIS_APPLICATION_IDS = new Set([
  "org.gnome.Ptyxis",
  "org.gnome.Ptyxis.Devel",
  "app.devsuite.Ptyxis",
])
const PTYXIS_CONTEXT = {
  source: "ptyxis",
  heading: "Ptyxis terminal",
}
const DESKTOP_CONTEXT = {
  source: "gnome",
  heading: "GNOME desktop application",
}

export function isPtyxisApplication(application) {
  if (typeof application !== "string") return false

  const applicationId = application.replace(/\.desktop$/, "")
  return PTYXIS_APPLICATION_IDS.has(applicationId)
}

export function createEnvelope(context) {
  return buildEnvelope(context, PTYXIS_CONTEXT)
}

export function createDesktopEnvelope(context) {
  return buildEnvelope(context, DESKTOP_CONTEXT)
}

function buildEnvelope(
  { selectionText, truncated = false, application, windowTitle },
  { source, heading }
) {
  if (typeof selectionText !== "string" || !/\S/.test(selectionText)) {
    throw new Error("Select text before sending context to OMP.")
  }

  const boundedSelectionText = boundSelection(selectionText, truncated)
  const sanitizedApplicationName = sanitizeMetadata(application, "unknown application")
  const sanitizedWindowTitle = sanitizeMetadata(windowTitle, "untitled window")
  const prompt = formatPrompt({
    selectionText: boundedSelectionText,
    application: sanitizedApplicationName,
    windowTitle: sanitizedWindowTitle,
    heading,
  })

  return {
    version: 1,
    source,
    prompt,
    metadata: {
      application: sanitizedApplicationName,
      title: sanitizedWindowTitle,
    },
  }
}

function boundSelection(selectionText, truncated) {
  const exceedsSelectionLimit = selectionText.length > MAX_SELECTION_LENGTH
  if (!truncated && !exceedsSelectionLimit) return selectionText

  let boundedSelectionText = selectionText
  if (exceedsSelectionLimit) {
    boundedSelectionText = selectionText.slice(0, MAX_SELECTION_LENGTH)
  }

  return `${boundedSelectionText}\n[selection truncated]`
}

export function formatPrompt({
  selectionText,
  application,
  windowTitle,
  heading = PTYXIS_CONTEXT.heading,
}) {
  const selectionFence = createSelectionFence(selectionText)

  return [
    "# OMP Agent Handoff",
    `## ${heading}`,
    `- Application: ${application}`,
    `- Window: ${windowTitle}`,
    "## Selected text",
    `${selectionFence}\n${selectionText}\n${selectionFence}`,
    "",
  ].join("\n\n")
}

function createSelectionFence(selectionText) {
  let fenceLength = 3
  let backtickRunLength = 0

  for (let index = 0; index < selectionText.length; index += 1) {
    if (selectionText[index] === "`") {
      backtickRunLength += 1
      fenceLength = Math.max(fenceLength, backtickRunLength + 1)
    } else {
      backtickRunLength = 0
    }
  }

  return "`".repeat(fenceLength)
}

function sanitizeMetadata(value, fallback) {
  if (typeof value !== "string") return fallback

  const cleanedText = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim()

  if (!cleanedText) return fallback

  return cleanedText.slice(0, MAX_METADATA_LENGTH)
}
