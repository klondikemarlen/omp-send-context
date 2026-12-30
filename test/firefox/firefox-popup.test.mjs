import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import vm from "node:vm"

const popupSource = await fs.readFile(new URL("../../firefox/popup.js", import.meta.url), "utf8")

function openPopup({ shortcut = "", version = "1.8.7", desktop = { supported: false } } = {}) {
  const elements = new Map()
  let onMessage
  let debugEnabled = false
  const element = (selector) => {
    if (!elements.has(selector)) {
      elements.set(selector, {
        textContent: "",
        hidden: true,
        setAttribute(name, value) {
          this[name] = value
        },
        addEventListener(type, listener) {
          this[type] = listener
        },
      })
    }
    return elements.get(selector)
  }

  vm.runInNewContext(popupSource, {
    document: { querySelector: element },
    browser: {
      commands: { getAll: async () => [{ name: "send-context", shortcut }] },
      runtime: {
        getManifest: () => ({ version }),
        onMessage: {
          addListener(listener) {
            onMessage = listener
          },
        },
        async sendMessage(message) {
          switch (message.type) {
            case "get-debug-state":
              return { enabled: debugEnabled }
            case "toggle-debug":
              debugEnabled = !debugEnabled
              return { enabled: debugEnabled }
            case "get-desktop-handoff":
              return desktop
            case "set-desktop-handoff":
              desktop = { ...desktop, enabled: message.enabled, connected: false }
              return desktop
            case "reconnect-desktop-handoff":
              desktop = { ...desktop, connected: true }
              return desktop
          }
        },
      },
    },
  })

  return {
    element,
    disconnectHost() {
      desktop = { ...desktop, connected: false }
      onMessage({ type: "desktop-handoff-changed" })
    },
  }
}

const settled = () => new Promise((resolve) => setImmediate(resolve))

test("when the user toggles debug logging on, the popup marks the button as pressed and shows On", async () => {
  // Arrange
  const { element } = openPopup()
  await settled()
  const debugButton = element("#debug")
  const initialPressed = debugButton["aria-pressed"]
  const initialLabel = element("#logging-state").textContent

  // Act
  await debugButton.click()

  // Assert
  assert.equal(initialPressed, "false")
  assert.equal(initialLabel, "Off")
  assert.equal(debugButton["aria-pressed"], "true")
  assert.equal(element("#logging-state").textContent, "On")
})

test("when the popup opens, it displays the installed add-on version", () => {
  // Arrange
  const version = "1.8.7"

  // Act
  const { element } = openPopup({ version })

  // Assert
  assert.equal(element("#version").textContent, "v1.8.7")
})

test("when Firefox assigns a custom shortcut, the popup displays that binding", async () => {
  // Arrange
  const shortcut = "Alt+Shift+Y"

  // Act
  const { element } = openPopup({ shortcut })
  await settled()

  // Assert
  assert.equal(element("#shortcut-key").textContent, "Alt+Shift+Y")
  assert.equal(element("#shortcut-key").hidden, false)
})

test("when Firefox has no assigned shortcut, the popup shows instructions instead of a key", async () => {
  // Arrange
  const shortcut = ""

  // Act
  const { element } = openPopup({ shortcut })
  await settled()

  // Assert
  assert.match(element("#shortcut-instruction").textContent, /No Firefox shortcut assigned/)
  assert.equal(element("#shortcut-key").hidden, true)
})

test("when desktop handoff is unsupported, the popup hides its controls", async () => {
  // Arrange
  const desktop = { supported: false }

  // Act
  const { element } = openPopup({ desktop })
  await settled()

  // Assert
  assert.equal(element("#desktop-handoff").hidden, true)
})

test("when desktop handoff is supported but not enabled, the popup offers opt-in without reconnect", async () => {
  // Arrange
  const desktop = { supported: true, enabled: false, connected: false }

  // Act
  const { element } = openPopup({ desktop })
  await settled()

  // Assert
  assert.equal(element("#desktop-handoff").hidden, false)
  assert.equal(element("#desktop-enabled").checked, false)
  assert.equal(element("#desktop-reconnect").hidden, true)
})

test("when the user opts in but the desktop host is unavailable, the popup offers help and reconnect", async () => {
  // Arrange
  const { element } = openPopup({
    desktop: { supported: true, enabled: false, connected: false },
  })
  await settled()
  const checkbox = element("#desktop-enabled")

  // Act
  checkbox.checked = true
  await checkbox.change()

  // Assert
  assert.match(element("#desktop-status").textContent, /Install or update the Firefox host/)
  assert.equal(element("#desktop-reconnect").hidden, false)
})

test("when the user reconnects after an unsuccessful desktop opt-in, the popup reports the enabled connection", async () => {
  // Arrange
  const { element } = openPopup({
    desktop: { supported: true, enabled: false, connected: false },
  })
  await settled()
  const checkbox = element("#desktop-enabled")
  checkbox.checked = true
  await checkbox.change()

  // Act
  await element("#desktop-reconnect").click()

  // Assert
  assert.match(element("#desktop-status").textContent, /^Enabled\./)
})

test("when the desktop host disconnects after reconnecting, the popup reports the lost connection", async () => {
  // Arrange
  const { element, disconnectHost } = openPopup({
    desktop: { supported: true, enabled: true, connected: false },
  })
  await settled()
  await element("#desktop-reconnect").click()
  const connectedStatus = element("#desktop-status").textContent

  // Act
  disconnectHost()
  await settled()

  // Assert
  assert.match(connectedStatus, /^Enabled\./)
  assert.match(element("#desktop-status").textContent, /Desktop connection unavailable/)
})

test("when the user opts out after the desktop host disconnects, the popup shows Off and hides reconnect", async () => {
  // Arrange
  const { element, disconnectHost } = openPopup({
    desktop: { supported: true, enabled: true, connected: true },
  })
  await settled()
  disconnectHost()
  await settled()
  const disconnectedStatus = element("#desktop-status").textContent
  const checkbox = element("#desktop-enabled")

  // Act
  checkbox.checked = false
  await checkbox.change()

  // Assert
  assert.match(disconnectedStatus, /Desktop connection unavailable/)
  assert.equal(element("#desktop-status").textContent, "Off.")
  assert.equal(element("#desktop-reconnect").hidden, true)
})
