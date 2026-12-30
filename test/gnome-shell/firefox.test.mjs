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

function assertSingleHandoff(desktopCalls) {
  assert.deepEqual(
    desktopCalls.map(({ method }) => method),
    ["Prepare", "Commit"]
  )
  const [prepare, commit] = desktopCalls
  assert.match(prepare.id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
  assert.equal(commit.id, prepare.id)
  assert.match(prepare.destination, /^:/)
  assert.equal(commit.destination, prepare.destination)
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
        assertSingleHandoff(desktopCalls)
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

    for (const [condition, action, methods] of [
      ["there is no focused window", "no-focus", []],
      ["the session is locked", "locked", []],
      ["the session locks and unlocks during preparation", "lock-and-unlock", ["Prepare"]],
      ["the Firefox window loses focus during preparation", "lose-focus", ["Prepare"]],
      ["focus leaves Firefox and returns during preparation", "return-to-focus", ["Prepare"]],
      ["the extension is disabled and re-enabled during preparation", "disable", ["Prepare"]],
    ]) {
      test(`when ${condition}, there is no commit or notification`, async () => {
        // Arrange
        const application = { wmClass: "firefox" }

        // Act
        const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(
          action,
          application
        )

        // Assert
        assert.deepEqual(
          desktopCalls.map(({ method }) => method),
          methods
        )
        assert.deepEqual(notifications, [])
        assert.equal(clipboardReads, 0)
      })
    }

    for (const [condition, action, methods, message] of [
      ["no Firefox profile is connected", "unavailable", [], /enable desktop handoff/i],
      ["multiple Firefox profiles are connected", "ambiguous", [], /only one profile/i],
      ["Firefox declines the capture", "prepare-refused", ["Prepare"], /active tab/i],
      [
        "the D-Bus owner changes during preparation",
        "replace-connection",
        ["Prepare"],
        /connection changed/i,
      ],
      [
        "a second Firefox profile connects during preparation",
        "late-ambiguity",
        ["Prepare"],
        /only one profile/i,
      ],
    ]) {
      test(`when ${condition}, the shortcut reports the problem without committing`, async () => {
        // Arrange
        const application = { wmClass: "firefox" }

        // Act
        const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(
          action,
          application
        )

        // Assert
        assert.deepEqual(
          desktopCalls.map(({ method }) => method),
          methods
        )
        assert.equal(notifications.length, 1)
        assert.match(notifications[0], message)
        assert.equal(clipboardReads, 0)
      })
    }

    test("when a second press overlaps commitment, only one handoff reaches Firefox", async () => {
      // Arrange
      const action = "overlapping-press"

      // Act
      const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(action)

      // Assert
      assertSingleHandoff(desktopCalls)
      assert.deepEqual(notifications, [])
      assert.equal(clipboardReads, 0)
    })

    test("when Firefox explicitly declines commit, the shortcut reports nothing was sent and does not retry", async () => {
      // Arrange
      const action = "commit-declined"

      // Act
      const { desktopCalls, notifications } = await sendDesktopShortcut(action)

      // Assert
      assertSingleHandoff(desktopCalls)
      assert.deepEqual(notifications, ["Firefox declined the handoff. No context was sent."])
    })

    for (const [condition, action] of [
      ["an older connector returns false", "commit-refused"],
      ["a D-Bus error interrupts commit", "commit-error"],
      ["commit times out", "commit-timeout"],
    ]) {
      test(`when ${condition}, the shortcut does not retry and directs the user to check OMP`, async () => {
        // Arrange
        const application = { wmClass: "firefox" }

        // Act
        const { desktopCalls, notifications, clipboardReads } = await sendDesktopShortcut(
          action,
          application
        )

        // Assert
        assertSingleHandoff(desktopCalls)
        assert.equal(notifications.length, 1)
        assert.match(notifications[0], /check OMP before trying again/i)
        assert.equal(clipboardReads, 0)
      })
    }

    test("when focus is lost during a failed commit, the shortcut stays silent without retrying", async () => {
      // Arrange
      const action = "lose-focus-during-commit"

      // Act
      const result = await sendDesktopShortcut(action)

      // Assert
      assertSingleHandoff(result.desktopCalls)
      assert.deepEqual(result.notifications, [])
      assert.equal(result.clipboardReads, 0)
    })
  }
)
