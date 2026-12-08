import Adw from "gi://Adw"
import Gdk from "gi://Gdk"
import Gtk from "gi://Gtk"
import { ExtensionPreferences } from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js"

const DESKTOP_SHORTCUT_KEY = "desktop-shortcut"
const REQUIRED_MODIFIER_MASK =
  Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.ALT_MASK | Gdk.ModifierType.SUPER_MASK

export default class OmpSendContextPreferences extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    const settings = this.getSettings()
    const page = new Adw.PreferencesPage({
      title: "Shortcuts",
    })
    const group = new Adw.PreferencesGroup()
    const row = createDesktopShortcutRow(window, settings)

    group.add(row)
    page.add(group)
    window.add(page)
  }
}

function createDesktopShortcutRow(window, settings) {
  const row = new Adw.ActionRow({
    title: "Desktop Shortcut",
    use_markup: false,
  })
  const changeButton = new Gtk.Button({
    label: "Change…",
    valign: Gtk.Align.CENTER,
  })
  const clearButton = new Gtk.Button({
    label: "Clear",
    valign: Gtk.Align.CENTER,
  })

  let shortcutSettingsChangedId

  function refreshShortcutRow() {
    const shortcuts = settings.get_strv(DESKTOP_SHORTCUT)
    const hasShortcut = shortcuts.length > 0
    if (hasShortcut) {
      row.subtitle = shortcuts.map(shortcutLabel).join(", ")
    } else {
      row.subtitle = "Unassigned"
    }

    clearButton.sensitive = hasShortcut
  }

  function watchShortcutSettings() {
    shortcutSettingsChangedId = settings.connect(`changed::${DESKTOP_SHORTCUT}`, refreshShortcutRow)
    refreshShortcutRow()
  }

  changeButton.connect("clicked", () => {
    recordShortcut(window, (shortcut) => {
      settings.set_strv(DESKTOP_SHORTCUT, [shortcut])
    })
  })
  clearButton.connect("clicked", () => {
    settings.set_strv(DESKTOP_SHORTCUT, [])
  })

  row.connect("map", watchShortcutSettings)
  row.connect("unmap", () => settings.disconnect(shortcutSettingsChangedId))

  row.add_suffix(changeButton)
  row.add_suffix(clearButton)
  row.activatable_widget = changeButton

  return row
}

function recordShortcut(window, onShortcutRecorded) {
  const dialog = new Adw.AlertDialog({
    heading: "Set Desktop Shortcut",
    body: "Press a key combination with Ctrl, Alt, or Super. Press Escape to cancel.",
    close_response: "cancel",
  })
  dialog.add_response("cancel", "Cancel")

  const keyController = new Gtk.EventControllerKey({
    propagation_phase: Gtk.PropagationPhase.CAPTURE,
  })
  let capturedKey

  function captureKeyPress(controller, keyval, keycode, state) {
    if (keyval === Gdk.KEY_Escape) {
      capturedKey = {
        keycode,
      }
      return Gdk.EVENT_STOP
    }

    if (capturedKey || controller.get_current_event().is_modifier()) return Gdk.EVENT_STOP

    const shortcut = shortcutFromKey(keyval, state)
    if (shortcut) {
      capturedKey = {
        keycode,
        shortcut,
      }
    } else {
      dialog.body = "Use Ctrl, Alt, or Super with another key. Press Escape to cancel."
    }

    return Gdk.EVENT_STOP
  }

  // Wait for release so a held key cannot repeat into the preferences page.
  function finishOnKeyRelease(_controller, _keyval, keycode) {
    if (capturedKey?.keycode !== keycode) return

    if (capturedKey.shortcut) {
      onShortcutRecorded(capturedKey.shortcut)
    }

    dialog.close()
  }

  keyController.connect("key-pressed", captureKeyPress)
  keyController.connect("key-released", finishOnKeyRelease)

  dialog.add_controller(keyController)
  dialog.present(window)
}

function shortcutFromKey(keyValue, modifierState) {
  const modifiers = modifierState & Gtk.accelerator_get_default_mod_mask()
  const key = Gdk.keyval_to_lower(keyValue)

  if (!(modifiers & REQUIRED_MODIFIER_MASK) || !Gtk.accelerator_valid(key, modifiers)) {
    return null
  }

  return Gtk.accelerator_name(key, modifiers)
}

function shortcutLabel(shortcut) {
  const [parsed, key, modifiers] = Gtk.accelerator_parse(shortcut)
  if (!parsed) return shortcut

  return Gtk.accelerator_get_label(key, modifiers)
}
