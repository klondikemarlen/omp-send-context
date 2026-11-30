import Meta from "gi://Meta"
import Shell from "gi://Shell"
import St from "gi://St"
import * as Main from "resource:///org/gnome/shell/ui/main.js"
import { Extension } from "resource:///org/gnome/shell/extensions/extension.js"

import { OmpBridgeClient } from "./bridge.js"
import { createEnvelope, isPtyxisApplication } from "./context.js"

const EXTENSION_NAME = "OMP Send Context"

export default class OmpSendContextExtension extends Extension {
  enable() {
    const settings = this.getSettings()
    const captureSession = { bridge: new OmpBridgeClient() }

    this.captureSession = captureSession
    Main.wm.addKeybinding(
      "desktop-shortcut",
      settings,
      Meta.KeyBindingFlags.NONE,
      Shell.ActionMode.ALL,
      () => this.captureFocusedPtyxisSelection(captureSession)
    )
  }

  disable() {
    const captureSession = this.captureSession

    this.captureSession = null
    Main.wm.removeKeybinding("desktop-shortcut")
    captureSession?.bridge.close()
  }

  async captureFocusedPtyxisSelection(captureSession) {
    const ptyxisContext = findFocusedPtyxisContext()
    if (!ptyxisContext) return

    const { sourceWindow, application, windowTitle } = ptyxisContext

    const selectionText = await getPrimarySelectionText()
    if (!this.isCaptureStillCurrent(captureSession, sourceWindow)) return

    if (!selectionText || selectionText.trim().length === 0) {
      Main.notify(EXTENSION_NAME, "No selected text in the focused application.")
      return
    }

    const envelope = createEnvelope({ selectionText, application, windowTitle })
    let bridgeState
    try {
      bridgeState = await captureSession.bridge.readState()
    } catch (error) {
      this.reportFailure(captureSession, error.message)
      return
    }

    if (!this.isCaptureStillCurrent(captureSession, sourceWindow)) return

    try {
      await captureSession.bridge.send(bridgeState, envelope)
      if (this.isCaptureStillCurrent(captureSession, sourceWindow)) {
        Main.notify(EXTENSION_NAME, "Context sent to OMP.")
      }
    } catch (error) {
      this.reportFailure(captureSession, `Unable to send context: ${error.message}`)
    }
  }

  isCurrentCaptureSession(captureSession) {
    return this.captureSession === captureSession
  }

  isCaptureStillCurrent(captureSession, sourceWindow) {
    return (
      this.isCurrentCaptureSession(captureSession) && global.display.focus_window === sourceWindow
    )
  }

  reportFailure(captureSession, message) {
    if (!this.isCurrentCaptureSession(captureSession)) return

    console.error(`${EXTENSION_NAME}: ${message}`)
    Main.notify(EXTENSION_NAME, message)
  }
}

function findFocusedPtyxisContext() {
  const focusWindow = global.display.focus_window
  if (!focusWindow) {
    return null
  }

  const application =
    focusWindow.get_gtk_application_id() || focusWindow.get_wm_class() || "unknown application"
  if (!isPtyxisApplication(application)) {
    return null
  }

  return {
    sourceWindow: focusWindow,
    application,
    windowTitle: focusWindow.get_title() || "untitled window",
  }
}

function getPrimarySelectionText() {
  return new Promise((resolve) => {
    St.Clipboard.get_default().get_text(St.ClipboardType.PRIMARY, (_clipboard, text) => {
      resolve(text)
    })
  })
}
