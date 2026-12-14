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
const DESKTOP_SHORTCUT = "desktop-shortcut"

export default class OmpSendContextExtension extends Extension {
  enable() {
    const captureSession = {
      settings: this.getSettings(),
      bridge: new OmpBridgeClient(),
      cancellable: new Gio.Cancellable(),
      captureGeneration: 0,
      releaseShortcut: null,
      isSending: false,
    }

    global.display.connectObject(
      "notify::focus-window",
      () => {
        captureSession.captureGeneration += 1
        this.#updateShortcutForFocus(captureSession)
      },
      this
    )
    Main.sessionMode.connectObject(
      "updated",
      () => {
        if (!isDesktopUnlocked()) {
          captureSession.captureGeneration += 1
        }
        this.#updateShortcutForFocus(captureSession)
      },
      this
    )

    this.captureSession = captureSession
    this.#updateShortcutForFocus(captureSession)
  }

  disable() {
    const captureSession = this.captureSession

    this.captureSession = null
    captureSession.releaseShortcut?.()
    global.display.disconnectObject(this)
    Main.sessionMode.disconnectObject(this)
    captureSession.cancellable.cancel()
    captureSession.bridge.close()
  }

  #updateShortcutForFocus(captureSession) {
    if (!isDesktopUnlocked() || !getSupportedWindowApplication(global.display.focus_window)) {
      captureSession.releaseShortcut?.()
      return
    }
    if (captureSession.releaseShortcut) return

    const releaseShortcut = () => {
      captureSession.releaseShortcut = null
      Main.wm.removeKeybinding(DESKTOP_SHORTCUT)
    }
    const onShortcut = () => {
      if (captureSession.releaseShortcut !== releaseShortcut) return

      return this.sendFocusedContext(captureSession)
    }

    // Mutter watches this setting for edits and treats an empty list as unassigned.
    const action = Main.wm.addKeybinding(
      DESKTOP_SHORTCUT,
      captureSession.settings,
      Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
      Shell.ActionMode.NORMAL,
      onShortcut
    )

    // Mutter warns if asked to remove a binding that isn't registered.
    if (action === Meta.KeyBindingAction.NONE) return

    captureSession.releaseShortcut = releaseShortcut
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
    const application = getSupportedWindowApplication(sourceWindow)
    if (!application) return

    const { captureGeneration } = captureSession
    const isCurrent = () =>
      this.captureSession === captureSession &&
      captureSession.captureGeneration === captureGeneration &&
      global.display.focus_window === sourceWindow &&
      isDesktopUnlocked()

    captureSession.isSending = true
    try {
      if (isPtyxisApplication(application)) {
        await this.sendPtyxisSelection(captureSession.bridge, {
          sourceWindow,
          application,
          isCurrent,
        })
      } else {
        await handoffFirefoxContext({ isCurrent, cancellable: captureSession.cancellable })
      }
    } catch (error) {
      if (!isCurrent()) return

      console.error(`${EXTENSION_NAME}: ${error.message}`)
      Main.notify(EXTENSION_NAME, error.message)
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

function getSupportedWindowApplication(window) {
  if (!window) return null

  const gtkApplication = window.get_gtk_application_id()
  const wmClass = window.get_wm_class()
  const application = gtkApplication || wmClass
  if (isPtyxisApplication(application)) return application
  if (isFirefoxApplication(gtkApplication)) return gtkApplication
  if (isFirefoxApplication(wmClass)) return wmClass

  const trackedApplication = Shell.WindowTracker.get_default().get_window_app(window)?.get_id()
  if (isPtyxisApplication(trackedApplication)) return trackedApplication
  if (isFirefoxApplication(trackedApplication)) return trackedApplication

  return null
}

function getPrimarySelectionText() {
  return new Promise((resolve) => {
    St.Clipboard.get_default().get_text(St.ClipboardType.PRIMARY, (_clipboard, text) => {
      resolve(text)
    })
  })
}
