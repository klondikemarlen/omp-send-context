import Gio from "gi://Gio"
import Meta from "gi://Meta"
import Shell from "gi://Shell"
import St from "gi://St"
import * as Main from "resource:///org/gnome/shell/ui/main.js"
import { Extension } from "resource:///org/gnome/shell/extensions/extension.js"

import { OmpBridgeClient } from "./bridge.js"
import { createEnvelope } from "./context.js"
import { handoffFirefoxContext, isFirefoxApplication } from "./firefox.js"
import { SelectionCapture } from "./selection.js"
import { sendDesktopSelection } from "./send-desktop-selection.js"
import { TernWindow } from "./tern.js"

const EXTENSION_NAME = "OMP Send Context"
const DESKTOP_SHORTCUT = "desktop-shortcut"
const BLOCKED_APPLICATIONS = "blocked-applications"
const FIREFOX_ROUTE = { kind: "firefox" }
const PTYXIS_APPLICATION_IDS = new Set([
  "org.gnome.Ptyxis",
  "org.gnome.Ptyxis.Devel",
  "app.devsuite.Ptyxis",
])

export default class OmpSendContextExtension extends Extension {
  enable() {
    const settings = this.getSettings()
    this.session = new ShortcutSession(settings, this.path)
    this.session.start()
  }

  disable() {
    const { session } = this

    this.session = null
    session.close()
  }
}

class ShortcutSession {
  constructor(settings, extensionPath) {
    this.settings = settings
    this.selection = new SelectionCapture(extensionPath)
    this.bridge = new OmpBridgeClient()
    this.cancellable = new Gio.Cancellable()
    this.captureGeneration = 0
    this.releaseShortcut = null
    this.isSending = false
    this.closed = false
  }

  start() {
    global.display.connectObject(
      "notify::focus-window",
      () => {
        this.captureGeneration += 1
        this.updateShortcutForFocus()
      },
      this
    )
    Main.sessionMode.connectObject(
      "updated",
      () => {
        if (!isDesktopUnlocked()) {
          this.captureGeneration += 1
        }
        this.updateShortcutForFocus()
      },
      this
    )
    this.settings.connectObject(
      `changed::${BLOCKED_APPLICATIONS}`,
      () => this.updateShortcutForFocus(),
      this
    )
    this.updateShortcutForFocus()
  }

  close() {
    this.closed = true
    this.tern?.close()
    this.releaseShortcut?.()
    global.display.disconnectObject(this)
    Main.sessionMode.disconnectObject(this)
    this.settings.disconnectObject(this)
    this.cancellable.cancel()
    this.selection.close()
    this.bridge.close()
  }

  updateShortcutForFocus() {
    const window = global.display.focus_window
    const route = this.focusedRoute(window)
    const ternWindow = route?.kind === "tern" ? window : null
    if (this.tern?.window !== ternWindow) {
      this.tern?.close()
      this.tern = ternWindow ? new TernWindow(ternWindow) : null
    }

    if (!route) {
      this.releaseShortcut?.()
      return
    }
    if (this.releaseShortcut) return

    const releaseShortcut = () => {
      this.releaseShortcut = null
      Main.wm.removeKeybinding(DESKTOP_SHORTCUT)
    }
    const onShortcut = () => {
      if (this.releaseShortcut !== releaseShortcut) return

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

    // Mutter warns if asked to remove a binding that isn't registered.
    if (action === Meta.KeyBindingAction.NONE) return

    this.releaseShortcut = releaseShortcut
  }

  focusedRoute(window) {
    if (this.closed || !isDesktopUnlocked()) return null

    return resolveWindowRoute(window, this.settings)
  }

  async sendFocusedContext() {
    if (this.isSending) return

    const sourceWindow = global.display.focus_window
    const route = this.focusedRoute(sourceWindow)
    if (!route) return

    const { captureGeneration, releaseShortcut } = this
    const isCurrent = () =>
      !this.closed &&
      this.captureGeneration === captureGeneration &&
      this.releaseShortcut === releaseShortcut &&
      global.display.focus_window === sourceWindow &&
      isDesktopUnlocked()

    this.isSending = true
    try {
      await this.sendApplicationContext(route, sourceWindow, isCurrent)
    } catch (error) {
      if (!isCurrent()) return

      console.error(`${EXTENSION_NAME}: ${error.message}`)
      Main.notify(EXTENSION_NAME, error.message)
    } finally {
      this.isSending = false
    }
  }

  async sendApplicationContext({ kind, application }, sourceWindow, isCurrent) {
    if (kind === "ptyxis") {
      return this.sendPtyxisSelection({ sourceWindow, application, isCurrent })
    }

    if (kind === "firefox") {
      return handoffFirefoxContext({
        isCurrent,
        cancellable: this.cancellable,
      })
    }

    if (kind === "tern") {
      const delivered = await this.tern.sendSelection(this.bridge, application, isCurrent)
      if (delivered && isCurrent()) Main.notify(EXTENSION_NAME, "Context sent to OMP.")
      return
    }

    const delivered = await sendDesktopSelection({
      sourceWindow,
      application,
      isCurrent,
      selection: this.selection,
      bridge: this.bridge,
      isSessionCurrent: () => !this.closed,
    })
    if (delivered && isCurrent()) {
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

function resolveWindowRoute(window, settings) {
  if (!window) return null

  const gtkApplication = window.get_gtk_application_id()
  const wmClass = window.get_wm_class()
  const windowApplication = gtkApplication || wmClass
  if (isPtyxisApplication(windowApplication)) {
    return { kind: "ptyxis", application: windowApplication }
  }
  if (isFirefoxApplication(gtkApplication) || isFirefoxApplication(wmClass)) {
    return FIREFOX_ROUTE
  }

  const trackedApplication = Shell.WindowTracker.get_default().get_window_app(window)?.get_id()
  if (isFirefoxApplication(trackedApplication)) return FIREFOX_ROUTE
  if (isPtyxisApplication(trackedApplication)) {
    return { kind: "ptyxis", application: trackedApplication }
  }

  const blocked = settings.get_strv(BLOCKED_APPLICATIONS)
  if (blocked.includes(trackedApplication)) return null
  if (windowApplication === "so.stencil.tern" || trackedApplication === "so.stencil.tern.desktop") {
    if (blocked.includes("so.stencil.tern.desktop") || window.get_pid() <= 0) return null
    return { kind: "tern", application: "so.stencil.tern.desktop" }
  }
  if (!trackedApplication?.endsWith(".desktop")) return null

  return { kind: "desktop", application: trackedApplication }
}

function isPtyxisApplication(application) {
  if (typeof application !== "string") return false

  const applicationId = application.replace(/\.desktop$/, "")
  return PTYXIS_APPLICATION_IDS.has(applicationId)
}

function getPrimarySelectionText() {
  return new Promise((resolve) => {
    St.Clipboard.get_default().get_text(St.ClipboardType.PRIMARY, (_clipboard, text) => {
      resolve(text)
    })
  })
}
