import Meta from "gi://Meta"
import Shell from "gi://Shell"
import * as Main from "resource:///org/gnome/shell/ui/main.js"
import { Extension } from "resource:///org/gnome/shell/extensions/extension.js"

import { OmpBridgeClient } from "./bridge.js"
import { createEnvelope, isApplicationBlocked } from "./context.js"
import { SelectionCapture } from "./selection.js"

const EXTENSION_NAME = "OMP Send Context"

export default class OmpSendContextExtension extends Extension {
  enable() {
    const settings = this.getSettings()
    const captureSession = {
      bridge: new OmpBridgeClient(),
      selection: new SelectionCapture(this.path),
      settings,
      focusGeneration: 0,
      busy: false,
    }
    captureSession.focusSignal = global.display.connect("notify::focus-window", () => {
      captureSession.focusGeneration += 1
    })

    this.captureSession = captureSession
    Main.wm.addKeybinding(
      "desktop-shortcut",
      settings,
      Meta.KeyBindingFlags.NONE,
      Shell.ActionMode.NORMAL,
      () => this.captureFocusedSelection(captureSession)
    )
  }

  disable() {
    const captureSession = this.captureSession

    this.captureSession = null
    Main.wm.removeKeybinding("desktop-shortcut")
    if (captureSession) global.display.disconnect(captureSession.focusSignal)
    captureSession?.selection.close()
    captureSession?.bridge.close()
  }

  async captureFocusedSelection(captureSession) {
    if (!this.isCurrentCaptureSession(captureSession)) return
    if (captureSession.busy) {
      this.notifyCurrentSession(captureSession, "A selection capture is already in progress.")
      return
    }

    captureSession.busy = true
    try {
      await this.sendFocusedSelection(captureSession)
    } catch (error) {
      this.reportFailure(captureSession, error.message)
    } finally {
      captureSession.busy = false
    }
  }

  async sendFocusedSelection(captureSession) {
    const sourceWindow = global.display.focus_window
    const application = requirePermittedApplication(sourceWindow, captureSession.settings)
    const generation = captureSession.focusGeneration
    const windowTitle = sourceWindow.get_title() || ""
    const selectionText = await captureSession.selection.capture(
      sourceWindow.get_pid(),
      windowTitle
    )
    if (!this.isCurrentCaptureSession(captureSession)) return

    this.requireUnchangedFocus(captureSession, sourceWindow, generation)
    const envelope = createEnvelope({ selectionText, application, windowTitle })
    const bridgeState = await captureSession.bridge.readState()
    if (!this.isCurrentCaptureSession(captureSession)) return

    this.requireUnchangedFocus(captureSession, sourceWindow, generation)
    await captureSession.bridge.send(bridgeState, envelope)
    this.notifyCurrentSession(captureSession, "Context sent to OMP.")
  }

  requireUnchangedFocus(captureSession, window, generation) {
    if (global.display.focus_window !== window || captureSession.focusGeneration !== generation) {
      throw new Error("Focus changed during capture. Nothing was sent; select text and try again.")
    }
  }

  isCurrentCaptureSession(captureSession) {
    return this.captureSession === captureSession
  }

  notifyCurrentSession(captureSession, message) {
    if (this.isCurrentCaptureSession(captureSession)) {
      Main.notify(EXTENSION_NAME, message)
    }
  }

  reportFailure(captureSession, message) {
    if (!this.isCurrentCaptureSession(captureSession)) return

    console.error(`${EXTENSION_NAME}: ${message}`)
    Main.notify(EXTENSION_NAME, message)
  }
}

function requirePermittedApplication(window, settings) {
  const trackedApplication = window && Shell.WindowTracker.get_default().get_window_app(window)
  const application = trackedApplication?.get_id()
  if (!application?.endsWith(".desktop")) {
    throw new Error("The focused application could not be identified. Nothing was captured.")
  }

  const blocklist = settings.get_strv("blocked-applications")
  if (isApplicationBlocked(application, blocklist)) {
    throw new Error(
      "This application is blocked. Use its own Send Context integration or adjust the GNOME blocklist."
    )
  }

  return application
}
