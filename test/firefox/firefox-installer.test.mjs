import test from "node:test"
import assert from "node:assert/strict"
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { installFirefoxHost } from "../../firefox/scripts/install-firefox-host.mjs"

const execFileAsync = promisify(execFile)

test("when registered from a checkout, the legacy send host still answers native messages", async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), "omp's-firefox-home-"))
  const installer = fileURLToPath(
    import.meta.resolve("#root/firefox/scripts/install-firefox-host.mjs")
  )
  const manifestDirectory = join(directory, ".mozilla", "native-messaging-hosts")

  try {
    await execFileAsync(process.execPath, [installer], {
      cwd: directory,
      env: { ...process.env, HOME: directory },
    })
    const sendManifest = JSON.parse(
      await readFile(join(manifestDirectory, "omp_send_context.json"), "utf8")
    )
    const desktopManifest = JSON.parse(
      await readFile(join(manifestDirectory, "omp_send_context_desktop.json"), "utf8")
    )

    // Act
    const sendHost = execFileAsync(sendManifest.path)
    sendHost.child.stdin.end(Buffer.from([2, 0, 0, 0, 123, 125])) // A framed empty JSON object.
    const { stdout } = await sendHost

    // Assert
    assert.equal(sendManifest.name, "omp_send_context")
    assert.equal(desktopManifest.name, "omp_send_context_desktop")
    assert.notEqual(desktopManifest.path, sendManifest.path)
    assert.deepEqual(desktopManifest.allowed_extensions, [
      "omp-send-context@klondikemarlen.github.io",
    ])
    assert.deepEqual(sendManifest.allowed_extensions, desktopManifest.allowed_extensions)
    assert.equal(JSON.parse(stdout.slice(4)).ok, false)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("when the sandbox proxy is missing, the source installer refuses sandboxed registration", async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), "omp-send-context-"))
  const servicePath = join(directory, "org.freedesktop.NativeMessagingProxy.service")
  const manifestPath = join(directory, "manifest.json")

  try {
    // Act
    const registration = installFirefoxHost({
      sandboxed: true,
      servicePaths: [servicePath],
      manifestPath,
    })

    // Assert
    await assert.rejects(registration, /requires xdg-native-messaging-proxy/)
    await assert.rejects(readFile(manifestPath), { code: "ENOENT" })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("when the packaged helper registers hosts per user, Firefox gets both system manifests", async () => {
  // Arrange
  const helper = fileURLToPath(
    import.meta.resolve("#root/firefox/native-host/omp-send-context-install-firefox-host")
  )
  const directory = await mkdtemp(join(tmpdir(), "omp-send-context-package-home-"))
  const packagePrefix = join(directory, "usr")
  const registrationCommand = join(packagePrefix, "bin", "omp-send-context-install-firefox-host")
  const systemManifests = join(packagePrefix, "lib", "mozilla", "native-messaging-hosts")
  const userManifests = join(directory, ".mozilla", "native-messaging-hosts")
  const registeredHosts = {
    omp_send_context: "/usr/bin/omp-send-context-native-host",
    omp_send_context_desktop: "/usr/bin/omp-send-context-desktop-host",
  }

  try {
    await mkdir(systemManifests, { recursive: true })
    await mkdir(join(packagePrefix, "bin"), { recursive: true })
    await copyFile(helper, registrationCommand)
    await chmod(registrationCommand, 0o755)

    for (const name of Object.keys(registeredHosts)) {
      await copyFile(join(dirname(helper), `${name}.json`), join(systemManifests, `${name}.json`))
    }

    // Act
    await execFileAsync(registrationCommand, [], { env: { ...process.env, HOME: directory } })

    // Assert
    for (const [name, path] of Object.entries(registeredHosts)) {
      const manifest = JSON.parse(await readFile(join(userManifests, `${name}.json`), "utf8"))
      assert.equal(manifest.name, name)
      assert.equal(manifest.path, path)
      assert.equal(manifest.type, "stdio")
      assert.deepEqual(manifest.allowed_extensions, ["omp-send-context@klondikemarlen.github.io"])
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
