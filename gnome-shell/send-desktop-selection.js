import { createDesktopEnvelope } from "./context.js"

export async function sendDesktopSelection({
  selection,
  bridge,
  sourceWindow,
  application,
  isCurrent,
  isSessionCurrent,
}) {
  if (!isCurrent()) return false

  let envelope
  try {
    const windowTitle = sourceWindow.get_title() || ""
    const result = await selection.capture(sourceWindow.get_pid(), windowTitle)
    if (!isCurrent()) return refuseSelection(isSessionCurrent, "focus-changed")
    if (result.reason) return refuseSelection(isSessionCurrent, result.reason)

    envelope = createDesktopEnvelope({
      selectionText: result.text,
      truncated: result.truncated,
      application,
      windowTitle,
    })
  } catch {
    return refuseSelection(isSessionCurrent, "capture-error")
  }

  let bridgeState
  try {
    bridgeState = await bridge.readState()
  } catch {
    return refuseSelection(isSessionCurrent, "bridge-state-unavailable")
  }

  if (!isCurrent()) return refuseSelection(isSessionCurrent, "focus-changed")

  try {
    await bridge.send(bridgeState, envelope)
  } catch {
    if (isSessionCurrent()) {
      console.error("OMP Send Context: desktop handoff unconfirmed (bridge-send-failed)")
    }
    return false
  }

  return isCurrent()
}

function refuseSelection(isSessionCurrent, reason) {
  if (isSessionCurrent()) {
    console.error(`OMP Send Context: selection capture refused (${reason})`)
  }

  return false
}

export default sendDesktopSelection
