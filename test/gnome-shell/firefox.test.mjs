import assert from "node:assert/strict"
import { execFile, spawnSync } from "node:child_process"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const runFile = promisify(execFile)
const hasGjs = spawnSync("gjs", ["--version"]).status === 0
const worker = fileURLToPath(new URL("./extension-client.js", import.meta.url))
const extensionSource = fileURLToPath(import.meta.resolve("#root/gnome-shell/extension.js"))

async function sendDesktopShortcut(action, application = { wmClass: "firefox" }) {
  const { stdout } = await runFile(
    "dbus-run-session",
    ["--", "gjs", "-m", worker, action, extensionSource, JSON.stringify(application)],
    { timeout: 4000 }
  )
  return JSON.parse(stdout)
}

describe(
  "GNOME Firefox shortcut on an isolated D-Bus session",
  // The suite starts a private bus per case and exercises a real 2.5 s commit timeout.
  { skip: !hasGjs, timeout: 15_000 },
  () => {
    for (const [name, application] of [
      ["Firefox", { wmClass: "firefox" }],
      ["Firefox ESR", { wmClass: "Firefox-ESR" }],
      ["Firefox Snap", { desktopId: "firefox_firefox.desktop" }],
      ["Firefox Flatpak", { gtkId: "org.mozilla.firefox" }],
    ]) {
      test(`when ${name} is focused, the shortcut uses one pinned D-Bus handoff`, async () => {
        // Arrange
        const action = "send"

        // Act
        const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(
          action,
          application
        )

        // Assert
        const [{ id, destination }] = desktopCalls
        assert.match(id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
        assert.match(destination, /^:/)
        assert.deepEqual(desktopCalls, [
          { method: "Prepare", id, destination },
          { method: "Commit", id, destination },
        ])
        assert.deepEqual(notifications, [])
        assert.equal(clipboardReads, 0)
      })
    }

    test("when another app contains Firefox in its ID, the shortcut is silent", async () => {
      // Arrange
      const application = {
        desktopId: "com.example.firefox-helper.desktop",
        wmClass: "firefox-helper",
      }

      // Act
      const result = await sendDesktopShortcut("send", application)

      // Assert
      assert.deepEqual(result, {
        desktopCalls: [],
        notifications: [],
        clipboardReads: 0,
      })
    })

    test("when there is no focused window, the shortcut stays inactive", async () => {
      // Arrange
      const action = "no-focus"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      assert.deepEqual(desktopCalls, [])
      assert.deepEqual(notifications, [])
      assert.equal(clipboardReads, 0)
    })

    test("when the session is locked, the shortcut stays inactive", async () => {
      // Arrange
      const action = "locked"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      assert.deepEqual(desktopCalls, [])
      assert.deepEqual(notifications, [])
      assert.equal(clipboardReads, 0)
    })

    test("when the session locks and unlocks during preparation, the shortcut cancels silently", async () => {
      // Arrange
      const action = "lock-and-unlock"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      assert.deepEqual(
        desktopCalls.map(({ method }) => method),
        ["Prepare"]
      )
      assert.deepEqual(notifications, [])
      assert.equal(clipboardReads, 0)
    })

    test("when the Firefox window loses focus during preparation, the shortcut cancels silently", async () => {
      // Arrange
      const action = "lose-focus"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      assert.deepEqual(
        desktopCalls.map(({ method }) => method),
        ["Prepare"]
      )
      assert.deepEqual(notifications, [])
      assert.equal(clipboardReads, 0)
    })

    test("when focus leaves Firefox and returns during preparation, the shortcut cancels silently", async () => {
      // Arrange
      const action = "return-to-focus"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      assert.deepEqual(
        desktopCalls.map(({ method }) => method),
        ["Prepare"]
      )
      assert.deepEqual(notifications, [])
      assert.equal(clipboardReads, 0)
    })

    test("when the extension is disabled and re-enabled during preparation, the shortcut cancels silently", async () => {
      // Arrange
      const action = "disable"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      assert.deepEqual(
        desktopCalls.map(({ method }) => method),
        ["Prepare"]
      )
      assert.deepEqual(notifications, [])
      assert.equal(clipboardReads, 0)
    })

    test("when no Firefox profile is connected, the shortcut reports the problem without committing", async () => {
      // Arrange
      const action = "unavailable"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      assert.deepEqual(desktopCalls, [])
      assert.equal(notifications.length, 1)
      assert.match(notifications[0], /enable desktop handoff/i)
      assert.equal(clipboardReads, 0)
    })

    test("when multiple Firefox profiles are connected, the shortcut reports the problem without committing", async () => {
      // Arrange
      const action = "ambiguous"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      assert.deepEqual(desktopCalls, [])
      assert.equal(notifications.length, 1)
      assert.match(notifications[0], /only one profile/i)
      assert.equal(clipboardReads, 0)
    })

    test("when Firefox declines the capture, the shortcut reports the problem without committing", async () => {
      // Arrange
      const action = "prepare-refused"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      assert.deepEqual(
        desktopCalls.map(({ method }) => method),
        ["Prepare"]
      )
      assert.equal(notifications.length, 1)
      assert.match(notifications[0], /active tab/i)
      assert.equal(clipboardReads, 0)
    })

    test("when the D-Bus owner changes during preparation, the shortcut reports the problem without committing", async () => {
      // Arrange
      const action = "replace-connection"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      assert.deepEqual(
        desktopCalls.map(({ method }) => method),
        ["Prepare"]
      )
      assert.equal(notifications.length, 1)
      assert.match(notifications[0], /connection changed/i)
      assert.equal(clipboardReads, 0)
    })

    test("when a second Firefox profile connects during preparation, the shortcut reports the problem without committing", async () => {
      // Arrange
      const action = "late-ambiguity"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      assert.deepEqual(
        desktopCalls.map(({ method }) => method),
        ["Prepare"]
      )
      assert.equal(notifications.length, 1)
      assert.match(notifications[0], /only one profile/i)
      assert.equal(clipboardReads, 0)
    })

    test("when a second press overlaps commitment, only one handoff reaches Firefox", async () => {
      // Arrange
      const action = "overlapping-press"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      const [{ id, destination }] = desktopCalls
      assert.match(id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
      assert.match(destination, /^:/)
      assert.deepEqual(desktopCalls, [
        { method: "Prepare", id, destination },
        { method: "Commit", id, destination },
      ])
      assert.deepEqual(notifications, [])
      assert.equal(clipboardReads, 0)
    })

    test("when Firefox explicitly declines commit, the shortcut reports nothing was sent and does not retry", async () => {
      // Arrange
      const action = "commit-declined"

      // Act
      const { desktopCalls, notifications } = await sendDesktopShortcut(action)

      // Assert
      const [{ id, destination }] = desktopCalls
      assert.match(id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
      assert.match(destination, /^:/)
      assert.deepEqual(desktopCalls, [
        { method: "Prepare", id, destination },
        { method: "Commit", id, destination },
      ])
      assert.deepEqual(notifications, ["Firefox declined the handoff. No context was sent."])
    })

    test("when an older connector returns false, the shortcut warns without retrying", async () => {
      // Arrange
      const action = "commit-refused"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      const [{ id, destination }] = desktopCalls
      assert.match(id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
      assert.match(destination, /^:/)
      assert.deepEqual(desktopCalls, [
        { method: "Prepare", id, destination },
        { method: "Commit", id, destination },
      ])
      assert.equal(notifications.length, 1)
      assert.match(notifications[0], /check OMP before trying again/i)
      assert.equal(clipboardReads, 0)
    })

    test("when a D-Bus error interrupts commit, the shortcut warns without retrying", async () => {
      // Arrange
      const action = "commit-error"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      const [{ id, destination }] = desktopCalls
      assert.match(id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
      assert.match(destination, /^:/)
      assert.deepEqual(desktopCalls, [
        { method: "Prepare", id, destination },
        { method: "Commit", id, destination },
      ])
      assert.equal(notifications.length, 1)
      assert.match(notifications[0], /check OMP before trying again/i)
      assert.equal(clipboardReads, 0)
    })

    test("when commit times out, the shortcut warns without retrying", async () => {
      // Arrange
      const action = "commit-timeout"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      const [{ id, destination }] = desktopCalls
      assert.match(id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
      assert.match(destination, /^:/)
      assert.deepEqual(desktopCalls, [
        { method: "Prepare", id, destination },
        { method: "Commit", id, destination },
      ])
      assert.equal(notifications.length, 1)
      assert.match(notifications[0], /check OMP before trying again/i)
      assert.equal(clipboardReads, 0)
    })

    test("when focus is lost during a failed commit, the shortcut stays silent without retrying", async () => {
      // Arrange
      const action = "lose-focus-during-commit"

      // Act
      const result = await sendDesktopShortcut(action)

      // Assert
      const [{ id, destination }] = result.desktopCalls
      assert.match(id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
      assert.match(destination, /^:/)
      assert.deepEqual(result.desktopCalls, [
        { method: "Prepare", id, destination },
        { method: "Commit", id, destination },
      ])
      assert.deepEqual(result.notifications, [])
      assert.equal(result.clipboardReads, 0)
    })
  }
)
