import test from "node:test"
import assert from "node:assert/strict"
import { execFile, spawnSync } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const python = "/usr/bin/python3"
const hasPrivateBus = spawnSync("dbus-run-session", ["--version"], { stdio: "ignore" }).status === 0
const hasPythonGio =
  spawnSync(python, ["-I", "-c", "from gi.repository import Gio, GLib"], {
    stdio: "ignore",
  }).status === 0

test(
  "when Firefox launches the checkout connector, the isolated bus enforces Shell ownership and the native request protocol",
  { skip: (!hasPrivateBus || !hasPythonGio) && "Requires dbus-run-session and system Python Gio" },
  async () => {
    // Arrange
    const home = await mkdtemp(join(tmpdir(), "omp's-firefox-desktop-home-"))
    const installer = fileURLToPath(
      import.meta.resolve("#root/firefox/scripts/install-firefox-host.mjs")
    )
    const scenarios = fileURLToPath(new URL("./desktop-host-scenarios.py", import.meta.url))

    try {
      await execFileAsync(process.execPath, [installer], {
        cwd: home,
        env: { ...process.env, HOME: home },
      })
      const manifestPath = join(
        home,
        ".mozilla/native-messaging-hosts/omp_send_context_desktop.json"
      )
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"))

      // Act
      const { stderr } = await execFileAsync(
        "dbus-run-session",
        ["--", python, "-I", scenarios, manifest.path],
        { cwd: home, timeout: 10000 }
      )

      // Assert: the scenarios check D-Bus results and native frames directly.
      assert.match(stderr, /^Ran [1-9]\d* tests? /m)
      assert.match(stderr, /^OK$/m)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
)
