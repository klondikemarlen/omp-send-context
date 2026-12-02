import Gio from "gi://Gio"
import Meta from "gi://Meta"
import Shell from "gi://Shell"
import St from "gi://St"
import * as Main from "resource:///org/gnome/shell/ui/main.js"
import { Extension } from "resource:///org/gnome/shell/extensions/extension.js"

import { OmpBridgeClient } from "./bridge.js"
import { createEnvelope, isPtyxisApplication } from "./context.js"
import { handoffFirefoxContext, isFirefoxApplication } from "./firefox.js"

const EXTENSION_NAME = "OMP Send Context"

export default class OmpSendContextExtension extends Extension {
  enable() {
    const settings = this.getSettings()
    const captureSession = {
      bridge: new OmpBridgeClient(),
      cancellable: new Gio.Cancellable(),
      focusGeneration: 0,
      isSending: false,
    }

    captureSession.focusChangedId = global.display.connect("notify::focus-window", () => {
      captureSession.focusGeneration += 1
    })
    captureSession.sessionModeChangedId = Main.sessionMode.connect("updated", () => {
      if (!isDesktopUnlocked()) {
        captureSession.focusGeneration += 1
      }
    })

    this.captureSession = captureSession
    Main.wm.addKeybinding(
      "desktop-shortcut",
      settings,
      Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
      Shell.ActionMode.NORMAL,
      () => this.sendFocusedContext(captureSession)
    )
  }

  disable() {
    const captureSession = this.captureSession
    if (!captureSession) return

    this.captureSession = null
    Main.wm.removeKeybinding("desktop-shortcut")
    global.display.disconnect(captureSession.focusChangedId)
    Main.sessionMode.disconnect(captureSession.sessionModeChangedId)
    captureSession.cancellable.cancel()
    captureSession.bridge.close()
  }

  async sendFocusedContext(captureSession) {
    if (
      this.captureSession !== captureSession ||
      captureSession.isSending ||
      !isDesktopUnlocked()
    ) {
      return
    }

    const sourceWindow = global.display.focus_window
    if (!sourceWindow) return

    const gtkApplication = sourceWindow.get_gtk_application_id()
    const wmClass = sourceWindow.get_wm_class()
    const application = gtkApplication || wmClass
    const isPtyxis = isPtyxisApplication(application)
    const isFirefox =
      !isPtyxis &&
      (isFirefoxApplication(gtkApplication) ||
        isFirefoxApplication(wmClass) ||
        isFirefoxApplication(
          Shell.WindowTracker.get_default().get_window_app(sourceWindow)?.get_id()
        ))
    if (!isPtyxis && !isFirefox) return

    const { focusGeneration } = captureSession
    const isCurrent = () =>
      this.captureSession === captureSession &&
      captureSession.focusGeneration === focusGeneration &&
      global.display.focus_window === sourceWindow &&
      isDesktopUnlocked()

    captureSession.isSending = true
    try {
      if (isPtyxis) {
        await this.sendPtyxisSelection(captureSession.bridge, {
          sourceWindow,
          application,
          isCurrent,
        })
      } else {
        await handoffFirefoxContext({ isCurrent, cancellable: captureSession.cancellable })
      }
    } catch (error) {
      if (isCurrent()) {
        console.error(`${EXTENSION_NAME}: ${error.message}`)
        Main.notify(EXTENSION_NAME, error.message)
      }
    } finally {
      captureSession.isSending = false
    }
  }

  async sendPtyxisSelection(bridge, { sourceWindow, application, isCurrent }) {
    const windowTitle = sourceWindow.get_title() || "untitled window"

    const selectionText = await getPrimarySelectionText()
    if (!isCurrent()) return

    if (!selectionText || selectionText.trim().length === 0) {
      Main.notify(EXTENSION_NAME, "No selected text in the focused application.")
      return
    }

    const envelope = createEnvelope({ selectionText, application, windowTitle })
    const bridgeState = await bridge.readState()
    if (!isCurrent()) return

    try {
      await bridge.send(bridgeState, envelope)
    } catch (error) {
      throw new Error(`Unable to send context: ${error.message}`)
    }

    if (isCurrent()) {
      Main.notify(EXTENSION_NAME, "Context sent to OMP.")
    }
  }
}

function isDesktopUnlocked() {
  return !Main.sessionMode.isLocked && !Main.sessionMode.isGreeter
}

function getPrimarySelectionText() {
  return new Promise((resolve) => {
    St.Clipboard.get_default().get_text(St.ClipboardType.PRIMARY, (_clipboard, text) => {
      resolve(text)
    })
  })
}
