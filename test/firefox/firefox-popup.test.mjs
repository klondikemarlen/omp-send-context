import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import vm from "node:vm"

const popupSource = await fs.readFile(new URL("../../firefox/popup.js", import.meta.url), "utf8")

function openPopup({ shortcut = "", desktop = { supported: false } } = {}) {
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
        getManifest: () => ({ version: "1.8.7" }),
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

test("when the user toggles debug logging, the popup updates its pressed state", async () => {
  const { element } = openPopup()
  await settled()

  const debugButton = element("#debug")
  assert.equal(debugButton["aria-pressed"], "false")
  assert.equal(element("#logging-state").textContent, "Off")

  await debugButton.click()

  assert.equal(debugButton["aria-pressed"], "true")
  assert.equal(element("#logging-state").textContent, "On")
})

test("when the popup opens, it displays the installed add-on version", () => {
  const { element } = openPopup()
  assert.equal(element("#version").textContent, "v1.8.7")
})

test("the popup displays Firefox's actual command binding, not the suggested default", async () => {
  const { element } = openPopup({ shortcut: "Alt+Shift+Y" })
  await settled()

  assert.equal(element("#shortcut-key").textContent, "Alt+Shift+Y")
  assert.equal(element("#shortcut-key").hidden, false)
})

test("an unbound command is labelled unassigned and the Linux-only controls stay hidden", async () => {
  const { element } = openPopup()
  await settled()

  assert.match(element("#shortcut-instruction").textContent, /No Firefox shortcut assigned/)
  assert.equal(element("#shortcut-key").hidden, true)
  assert.equal(element("#desktop-handoff").hidden, true)
})

test("the Linux opt-in offers reconnect after host failure and updates when the host disconnects", async () => {
  const { element, disconnectHost } = openPopup({
    desktop: { supported: true, enabled: false, connected: false },
  })
  await settled()

  const checkbox = element("#desktop-enabled")
  const reconnect = element("#desktop-reconnect")
  const status = element("#desktop-status")
  assert.equal(element("#desktop-handoff").hidden, false)
  assert.equal(checkbox.checked, false)
  assert.equal(reconnect.hidden, true)

  checkbox.checked = true
  await checkbox.change()
  assert.match(status.textContent, /Install or update the Firefox host/)
  assert.equal(reconnect.hidden, false)

  await reconnect.click()
  assert.match(status.textContent, /^Enabled\./)
  disconnectHost()
  await settled()
  assert.match(status.textContent, /Desktop connection unavailable/)

  checkbox.checked = false
  await checkbox.change()
  assert.equal(status.textContent, "Off.")
  assert.equal(reconnect.hidden, true)
})
