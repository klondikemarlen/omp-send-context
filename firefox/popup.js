const debugButton = document.querySelector("#debug")
const loggingState = document.querySelector("#logging-state")
const copyButton = document.querySelector("#copy")
const status = document.querySelector("#status")
const version = document.querySelector("#version")
const shortcutInstruction = document.querySelector("#shortcut-instruction")
const shortcutKey = document.querySelector("#shortcut-key")
const desktopSection = document.querySelector("#desktop-handoff")
const desktopEnabled = document.querySelector("#desktop-enabled")
const desktopStatus = document.querySelector("#desktop-status")
const desktopReconnect = document.querySelector("#desktop-reconnect")

let desktopRefreshRevision = 0

async function send(message) {
  return browser.runtime.sendMessage(message)
}

function renderLoggingState(enabled) {
  loggingState.textContent = enabled ? "On" : "Off"
  debugButton.setAttribute("aria-pressed", String(enabled))
  status.textContent = ""
}

debugButton.addEventListener("click", async () => {
  const result = await send({ type: "toggle-debug" })
  renderLoggingState(result.enabled)
})

copyButton.addEventListener("click", async () => {
  const result = await send({ type: "copy-debug-log" })
  status.textContent = result.ok
    ? "Debug log copied."
    : (result.message ?? "Unable to copy the log.")
})

async function showFirefoxShortcut() {
  try {
    const commands = await browser.commands.getAll()
    const shortcut = commands.find((command) => command.name === "send-context")?.shortcut
    if (!shortcut) {
      shortcutInstruction.textContent =
        "No Firefox shortcut assigned. Set one in Manage Extension Shortcuts."
      return
    }

    shortcutInstruction.textContent = "Select text on a page, then press"
    shortcutKey.textContent = shortcut
    shortcutKey.hidden = false
  } catch {
    shortcutInstruction.textContent = "Unable to read the Firefox shortcut."
  }
}

function showDesktopHandoff({ supported, enabled, connected }) {
  if (!supported) return

  desktopSection.hidden = false
  desktopEnabled.checked = enabled
  desktopReconnect.hidden = !enabled

  if (!enabled) {
    desktopStatus.textContent = "Off."
  } else if (connected) {
    desktopStatus.textContent = "Enabled. Use the shortcut configured in the GNOME companion."
  } else {
    desktopStatus.textContent =
      "Desktop connection unavailable. Install or update the Firefox host, then reconnect."
  }
}

async function refreshDesktopHandoff(message = { type: "get-desktop-handoff" }) {
  const revision = ++desktopRefreshRevision
  try {
    const desktopHandoff = await send(message)
    if (revision === desktopRefreshRevision) {
      showDesktopHandoff(desktopHandoff)
    }
  } catch {
    if (revision === desktopRefreshRevision) {
      desktopStatus.textContent =
        "Unable to update the desktop shortcut. Reopen this popup and try again."
    }
  }
}

async function updateDesktopHandoff(message) {
  desktopEnabled.disabled = true
  desktopReconnect.disabled = true
  await refreshDesktopHandoff(message)
  desktopEnabled.disabled = false
  desktopReconnect.disabled = false
}

desktopEnabled.addEventListener("change", () =>
  updateDesktopHandoff({ type: "set-desktop-handoff", enabled: desktopEnabled.checked })
)
desktopReconnect.addEventListener("click", () =>
  updateDesktopHandoff({ type: "reconnect-desktop-handoff" })
)
browser.runtime.onMessage.addListener((message) => {
  if (message?.type === "desktop-handoff-changed") {
    void refreshDesktopHandoff()
  }
})

void showFirefoxShortcut()
void refreshDesktopHandoff()

version.textContent = `v${browser.runtime.getManifest().version}`
send({ type: "get-debug-state" })
  .then((result) => renderLoggingState(result.enabled))
  .catch(() => {
    status.textContent = "Unable to read the logging state."
  })
