import Gio from "gi://Gio"
import Meta from "gi://Meta"
import Shell from "gi://Shell"
import St from "gi://St"
import * as Main from "resource:///org/gnome/shell/ui/main.js"
import { Extension } from "resource:///org/gnome/shell/extensions/extension.js"

import { OmpBridgeClient } from "./bridge.js"
import { createEnvelope, isPtyxisApplication } from "./context.js"
import { handoffFirefoxContext, isFirefoxApplication } from "./firefox.js"
import { SelectionCapture } from "./selection.js"
import { sendDesktopSelection } from "./send-desktop-selection.js"

const EXTENSION_NAME = "OMP Send Context"
const DESKTOP_SHORTCUT = "desktop-shortcut"
const BLOCKED_APPLICATIONS = "blocked-applications"

export default class OmpSendContextExtension extends Extension {
  enable() {
    this.session = new ShortcutSession(this.getSettings(), this.path)
    this.session.start()
  }

  disable() {
    this.session?.close()
    this.session = null
  }
}

class ShortcutSession {
  constructor(settings, extensionPath) {
    this.settings = settings
    this.selection = new SelectionCapture(extensionPath)
    this.bridge = new OmpBridgeClient()
    this.cancellable = new Gio.Cancellable()
    this.focusGeneration = 0
    this.isSending = false
    this.closed = false
  }

  start() {
    const refresh = () => {
      this.focusGeneration += 1
      this.syncShortcut()
    }

    this.focusChangedId = global.display.connect("notify::focus-window", refresh)
    this.sessionModeChangedId = Main.sessionMode.connect("updated", refresh)
    this.blocklistChangedId = this.settings.connect(`changed::${BLOCKED_APPLICATIONS}`, () =>
      this.syncShortcut()
    )
    this.syncShortcut()
  }

  close() {
    this.closed = true
    this.removeShortcut()
    global.display.disconnect(this.focusChangedId)
    Main.sessionMode.disconnect(this.sessionModeChangedId)
    this.settings.disconnect(this.blocklistChangedId)
    this.cancellable.cancel()
    this.selection.close()
    this.bridge.close()
  }

  syncShortcut() {
    if (!this.focusedApplication()) {
      this.removeShortcut()
      return
    }
    if (this.shortcutCallback) return

    const releaseShortcut = () => {
      captureSession.releaseShortcut = null
      Main.wm.removeKeybinding(DESKTOP_SHORTCUT)
    }
    const onShortcut = () => {
      if (this.shortcutCallback !== onShortcut) return

      return this.sendFocusedContext()
    }

    // Mutter watches this setting for edits and treats an empty list as unassigned.
    const action = Main.wm.addKeybinding(
      DESKTOP_SHORTCUT,
      this.settings,
      Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
      Shell.ActionMode.NORMAL,
      onShortcut
    )
    if (action !== Meta.KeyBindingAction.NONE) {
      this.shortcutCallback = onShortcut
    }
  }

  removeShortcut() {
    if (!this.shortcutCallback) return

    this.shortcutCallback = null
    Main.wm.removeKeybinding(DESKTOP_SHORTCUT)
  }

  focusedApplication() {
    if (this.closed || !isDesktopUnlocked()) return null

    return getSupportedWindowApplication(global.display.focus_window, this.settings)
  }

  async sendFocusedContext() {
    if (this.isSending) return

    const sourceWindow = global.display.focus_window
    const application = this.focusedApplication()
    if (!application) return

    const { focusGeneration, shortcutCallback } = this
    const isCurrent = () =>
      !this.closed &&
      this.focusGeneration === focusGeneration &&
      this.shortcutCallback === shortcutCallback &&
      global.display.focus_window === sourceWindow &&
      isDesktopUnlocked()

    const context = {
      sourceWindow,
      application,
      isCurrent,
    }

    this.isSending = true
    try {
      await this.sendApplicationContext(context)
    } catch (error) {
      if (!isCurrent()) return

      console.error(`${EXTENSION_NAME}: ${error.message}`)
      Main.notify(EXTENSION_NAME, error.message)
    } finally {
      this.isSending = false
    }
  }

  async sendApplicationContext(context) {
    if (isPtyxisApplication(context.application)) {
      return this.sendPtyxisSelection(context)
    }

    if (isFirefoxApplication(context.application)) {
      return handoffFirefoxContext({
        isCurrent: context.isCurrent,
        cancellable: this.cancellable,
      })
    }

    const delivered = await sendDesktopSelection({
      ...context,
      selection: this.selection,
      bridge: this.bridge,
      isSessionCurrent: () => !this.closed,
    })
    if (delivered && context.isCurrent()) {
      Main.notify(EXTENSION_NAME, "Context sent to OMP.")
    }
  }

  async sendPtyxisSelection({ sourceWindow, application, isCurrent }) {
    const windowTitle = sourceWindow.get_title() || "untitled window"

    const selectionText = await getPrimarySelectionText()
    if (!isCurrent()) return

    if (!selectionText || selectionText.trim().length === 0) {
      Main.notify(EXTENSION_NAME, "No selected text in the focused application.")
      return
    }

    const envelope = createEnvelope({
      selectionText,
      application,
      windowTitle,
    })
    const bridgeState = await this.bridge.readState()
    if (!isCurrent()) return

    try {
      await this.bridge.send(bridgeState, envelope)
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

function getSupportedWindowApplication(window, settings) {
  if (!window) return null

  const gtkApplication = window.get_gtk_application_id()
  const wmClass = window.get_wm_class()
  const application = gtkApplication || wmClass
  if (isPtyxisApplication(application)) return application
  if (isFirefoxApplication(gtkApplication)) return gtkApplication
  if (isFirefoxApplication(wmClass)) return wmClass

  const trackedApplication = Shell.WindowTracker.get_default().get_window_app(window)?.get_id()
  if (isFirefoxApplication(trackedApplication)) return trackedApplication
  if (!trackedApplication?.endsWith(".desktop")) return null
  if (settings.get_strv(BLOCKED_APPLICATIONS).includes(trackedApplication)) return null

  return trackedApplication
}

function getPrimarySelectionText() {
  return new Promise((resolve) => {
    St.Clipboard.get_default().get_text(St.ClipboardType.PRIMARY, (_clipboard, text) => {
      resolve(text)
    })
  })
}
