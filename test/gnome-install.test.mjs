import test, { describe } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const installer = fileURLToPath(import.meta.resolve("#root/bin/gnome"))
const extensionUuid = "omp-send-context-gnome@klondikemarlen.github.io"
const schemaFile = "org.gnome.shell.extensions.omp-send-context.gschema.xml"
const schemaPath = fileURLToPath(import.meta.resolve(`#root/gnome-shell/schemas/${schemaFile}`))
const productionSchema = readFileSync(schemaPath, "utf8")

// Resolve the interpreter before isolating HOME: version-manager shims depend on it.
const python = spawnSync("python3", ["-I", "-c", "import sys; print(sys.executable)"], {
  encoding: "utf8",
}).stdout?.trim()
const canInstall =
  process.platform === "linux" &&
  Boolean(python) &&
  spawnSync("glib-compile-schemas", ["--version"]).status === 0

function createInstallEnvironment(t) {
  const home = mkdtempSync(join(tmpdir(), "omp-gnome-install-test-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const data = join(home, "data")
  const systemData = join(home, "system-data")
  const extension = join(data, "gnome-shell", "extensions", extensionUuid)
  const interpreterPath = [dirname(python), process.env.PATH].join(delimiter)
  const disconnectedBus = `unix:path=${join(home, "no-bus")}`
  const env = {
    ...process.env,
    HOME: home,
    PATH: interpreterPath,
    XDG_DATA_HOME: data,
    XDG_DATA_DIRS: systemData,
    DBUS_SESSION_BUS_ADDRESS: disconnectedBus,
  }

  return { home, extension, systemData, env }
}

function createArchive(home, { version, uuid = extensionUuid, schema = productionSchema }) {
  const fixture = join(home, `version-${version}`)
  const archive = `version-${version}.shell-extension.zip`
  mkdirSync(join(fixture, "schemas"), { recursive: true })
  writeFileSync(
    join(fixture, "metadata.json"),
    JSON.stringify({
      uuid,
      version,
      name: "OMP Send Context",
      description: "Test extension",
      "shell-version": ["50"],
    })
  )
  writeFileSync(join(fixture, "extension.js"), `export const version = ${version}\n`)
  writeFileSync(join(fixture, "schemas", schemaFile), schema)

  const packaged = spawnSync(
    python,
    ["-I", "-m", "zipfile", "-c", join(home, archive), "metadata.json", "extension.js", "schemas"],
    { cwd: fixture, encoding: "utf8" }
  )
  assert.equal(packaged.status, 0, packaged.stderr)
  return archive
}

function installExtension({ home, env }, ...archivePaths) {
  return spawnSync(process.execPath, [installer, "install", ...archivePaths], {
    cwd: home,
    env,
    encoding: "utf8",
  })
}

function createInstalledVersion(extension) {
  mkdirSync(extension, { recursive: true })
  writeFileSync(join(extension, "extension.js"), "working extension\n")
}

describe("local GNOME ZIP installation", { skip: !canInstall }, () => {
  test("when replacing a local install, the complete new version is installed without a Shell connection", (t) => {
    // Arrange
    const install = createInstallEnvironment(t)
    const originalArchive = createArchive(install.home, { version: 8 })
    const replacementArchive = createArchive(install.home, { version: 11 })
    const initialInstall = installExtension(install, originalArchive)
    assert.equal(initialInstall.status, 0, initialInstall.stderr)
    writeFileSync(join(install.extension, "obsolete.js"), "superseded file\n")

    // Act
    const update = installExtension(install, replacementArchive)

    // Assert
    assert.equal(update.status, 0, update.stderr)
    assert.match(update.stdout, /next GNOME login/)
    assert.equal(
      readFileSync(join(install.extension, "extension.js"), "utf8"),
      "export const version = 11\n"
    )
    const installedMetadata = JSON.parse(
      readFileSync(join(install.extension, "metadata.json"), "utf8")
    )
    assert.equal(installedMetadata.version, 11)
    assert.ok(existsSync(join(install.extension, "schemas", "gschemas.compiled")))
    assert.equal(existsSync(join(install.extension, "obsolete.js")), false)
  })

  test("when GNOME has a pending update, neither the installed extension nor the pending update is replaced", (t) => {
    // Arrange
    const install = createInstallEnvironment(t)
    createInstalledVersion(install.extension)
    const pending = join(install.systemData, "gnome-shell", "extension-updates", extensionUuid)
    mkdirSync(pending, { recursive: true })
    writeFileSync(join(pending, "extension.js"), "GNOME pending extension\n")
    const archive = createArchive(install.home, { version: 11 })

    // Act
    const update = installExtension(install, archive)

    // Assert
    assert.notEqual(update.status, 0)
    assert.match(update.stderr, /GNOME already has a pending update/)
    assert.equal(
      readFileSync(join(install.extension, "extension.js"), "utf8"),
      "working extension\n"
    )
    assert.equal(readFileSync(join(pending, "extension.js"), "utf8"), "GNOME pending extension\n")
  })

  test("when the candidate schema is invalid, the existing extension is not replaced", (t) => {
    // Arrange
    const install = createInstallEnvironment(t)
    createInstalledVersion(install.extension)
    const archive = createArchive(install.home, { version: 11, schema: "not an XML schema" })

    // Act
    const update = installExtension(install, archive)

    // Assert
    assert.notEqual(update.status, 0)
    assert.match(update.stderr, /glib-compile-schemas/)
    assert.equal(
      readFileSync(join(install.extension, "extension.js"), "utf8"),
      "working extension\n"
    )
  })

  test("when the ZIP belongs to another extension, it does not replace OMP Send Context", (t) => {
    // Arrange
    const install = createInstallEnvironment(t)
    createInstalledVersion(install.extension)
    const archive = createArchive(install.home, { version: 11, uuid: "another@example.com" })

    // Act
    const update = installExtension(install, archive)

    // Assert
    assert.notEqual(update.status, 0)
    assert.match(update.stderr, /Expected an OMP Send Context extension archive/)
    assert.equal(
      readFileSync(join(install.extension, "extension.js"), "utf8"),
      "working extension\n"
    )
  })

  const canPackageCheckout = spawnSync("gnome-extensions", ["version"]).status === 0

  test(
    "when installing without a ZIP argument, the checkout is packaged and installed",
    { skip: !canPackageCheckout },
    (t) => {
      // Arrange
      const install = createInstallEnvironment(t)

      // Act
      const installed = installExtension(install)

      // Assert
      assert.equal(installed.status, 0, installed.stderr)
      const checkoutEntry = readFileSync(
        fileURLToPath(import.meta.resolve("#root/gnome-shell/extension.js")),
        "utf8"
      )
      assert.equal(readFileSync(join(install.extension, "extension.js"), "utf8"), checkoutEntry)
      assert.ok(existsSync(join(install.extension, "schemas", "gschemas.compiled")))
    }
  )
})
