import test from "node:test"
import assert from "node:assert/strict"

import { createGnomeForegroundCheck } from "#root/omp/gnome-foreground.js"

const SESSION_BUS = "unix:path=/run/user/1000/bus"
const ACCESSIBILITY_BUS =
  "unix:path=/run/user/1000/at-spi/bus,guid=0123456789abcdef0123456789abcdef"
const ACCESSIBLE_ROOT = "/org/a11y/atspi/accessible/root"
const PTYXIS_APP = "org.gnome.Ptyxis"
const PTYXIS_PEER = ":1.8"
const FIREFOX_PEER = ":1.7"
const PTYXIS_PID = 1234
const FIRST_WINDOW = "/org/gnome/Ptyxis/a11y/9abc_1234"
const SECOND_WINDOW = "/org/gnome/Ptyxis/a11y/5def_5678"
const VISIBLE = 1 << 30
const ACTIVE = 1 << 1
const DEFUNCT = 1 << 6
const ENV = {
  DBUS_SESSION_BUS_ADDRESS: SESSION_BUS,
  XDG_CURRENT_DESKTOP: "ubuntu:GNOME",
  PTYXIS_VERSION: "50.1",
}

test("when Firefox keeps keyboard focus after a Ptyxis tab is shown, visible Ptyxis windows do not corroborate focus", async () => {
  // Arrange
  const { check } = foregroundFixture({
    states: new Map([
      [FIRST_WINDOW, [VISIBLE, 0]],
      [SECOND_WINDOW, [VISIBLE, 0]],
    ]),
  })

  // Act
  const foreground = await check()

  // Assert
  assert.equal(foreground, false)
})

test("when the user manually focuses a Ptyxis window, a new check corroborates it without keyboard input", async () => {
  // Arrange
  const states = new Map([
    [FIRST_WINDOW, [VISIBLE, 0]],
    [SECOND_WINDOW, [VISIBLE, 0]],
  ])
  const { check } = foregroundFixture({ states })

  // Act
  const beforeFocus = await check()
  states.set(SECOND_WINDOW, [VISIBLE | ACTIVE, 0])
  const afterFocus = await check()

  // Assert
  assert.equal(beforeFocus, false)
  assert.equal(afterFocus, true)
})

test("when a previously verified accessibility name belongs to a different PID, it cannot corroborate focus", async () => {
  // Arrange
  const states = new Map([[FIRST_WINDOW, [VISIBLE | ACTIVE, 0]]])
  const { check, accessibilityPids } = foregroundFixture({ states })

  // Act
  const verified = await check()
  accessibilityPids.set(PTYXIS_PEER, 5678)
  const unrelated = await check()

  // Assert
  assert.equal(verified, true)
  assert.equal(unrelated, undefined)
})

test("when a previously active window becomes defunct, the probe no longer corroborates focus", async () => {
  // Arrange
  const states = new Map([[FIRST_WINDOW, [VISIBLE | ACTIVE, 0]]])
  const { check } = foregroundFixture({ states })

  // Act
  const live = await check()
  states.set(FIRST_WINDOW, [ACTIVE | DEFUNCT, 0])
  const defunct = await check()

  // Assert
  assert.equal(live, true)
  assert.equal(defunct, undefined)
})

test("when the focus event is cancelled during the window query, a late active reply is not evidence", async () => {
  // Arrange
  const controller = new AbortController()
  const stateRequested = Promise.withResolvers()
  const activeReply = Promise.withResolvers()
  const { check } = foregroundFixture({
    states: new Map([[FIRST_WINDOW, activeReply.promise]]),
    onGetState: stateRequested.resolve,
  })

  // Act
  const foreground = check({ signal: controller.signal })
  const firstResult = await Promise.race([stateRequested.promise.then(() => "state"), foreground])
  assert.equal(firstResult, "state")
  controller.abort()
  activeReply.resolve([VISIBLE | ACTIVE, 0])

  // Assert
  assert.equal(await foreground, undefined)
})

test("when the accessibility service is unavailable, terminal visibility remains unverified", async () => {
  // Arrange
  const { check } = foregroundFixture({ accessibilityAddress: null })

  // Act
  const foreground = await check()

  // Assert
  assert.equal(foreground, undefined)
})

for (const [scenario, options] of [
  ["the system is not Linux", { platform: "darwin" }],
  ["the desktop is not GNOME", { env: { ...ENV, XDG_CURRENT_DESKTOP: "KDE" } }],
  ["the terminal is not Ptyxis", { env: { ...ENV, PTYXIS_VERSION: undefined } }],
  ["stdin is not a TTY", { isTerminal: false }],
]) {
  test(`when ${scenario}, the caller keeps its ordinary terminal-focus routing`, () => {
    // Arrange
    const environment = { env: ENV, platform: "linux", isTerminal: true, ...options }

    // Act
    const check = createGnomeForegroundCheck(environment)

    // Assert
    assert.equal(check, undefined)
  })
}

function foregroundFixture({
  states = new Map(),
  accessibilityAddress = ACCESSIBILITY_BUS,
  onGetState = () => {},
} = {}) {
  const accessibilityPids = new Map([
    [FIREFOX_PEER, 3123],
    [PTYXIS_PEER, PTYXIS_PID],
  ])
  const check = createGnomeForegroundCheck({ env: ENV, platform: "linux", isTerminal: true, run })
  return { check, accessibilityPids }

  async function run(_command, args) {
    const [destination, path, iface, method, , parameter] = args.slice(args.indexOf("call") + 1)
    const isSessionBus = args[0] === `--address=${SESSION_BUS}`
    const isAccessibilityBus = args[0] === `--address=${ACCESSIBILITY_BUS}`

    if (destination === "org.freedesktop.DBus" && iface === destination) {
      if (isSessionBus && method === "ListNames") return reply("as", [PTYXIS_APP])
      if (isSessionBus && method === "GetConnectionUnixProcessID" && parameter === PTYXIS_APP) {
        return reply("u", PTYXIS_PID)
      }
      if (isAccessibilityBus && method === "GetConnectionUnixProcessID") {
        return reply("u", accessibilityPids.get(parameter))
      }
    }

    if (isSessionBus && destination === "org.a11y.Bus" && method === "GetAddress") {
      if (accessibilityAddress === null) throw new Error("No accessibility service")

      return reply("s", accessibilityAddress)
    }

    if (isAccessibilityBus && iface === "org.a11y.atspi.Accessible") {
      if (method === "GetChildren" && path === ACCESSIBLE_ROOT) {
        if (destination === "org.a11y.atspi.Registry") {
          return reply("a(so)", [
            [FIREFOX_PEER, ACCESSIBLE_ROOT],
            [PTYXIS_PEER, ACCESSIBLE_ROOT],
          ])
        }
        if (destination === PTYXIS_PEER) {
          return reply(
            "a(so)",
            Array.from(states.keys(), (window) => [PTYXIS_PEER, window])
          )
        }
      }

      if (destination === PTYXIS_PEER && method === "GetState" && states.has(path)) {
        onGetState()
        return reply("au", await states.get(path))
      }
    }

    throw new Error("Unknown target or method")
  }
}

function reply(type, result) {
  return { stdout: JSON.stringify({ type, data: [result] }) }
}
