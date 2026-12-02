import { chmod, mkdir, writeFile } from "node:fs/promises"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { homedir } from "node:os"
import { spawnSync } from "node:child_process"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const HOST_DIRECTORY = resolve(REPO_ROOT, "firefox/native-host")
const HOST_PATH = resolve(HOST_DIRECTORY, "omp-send-context-host.mjs")
const DESKTOP_HOST_PATH = resolve(HOST_DIRECTORY, "omp-send-context-desktop-host.py")
const HOST_NAME = "omp_send_context"
const DESKTOP_HOST_NAME = "omp_send_context_desktop"
const SYSTEM_PYTHON = "/usr/bin/python3"
const EXTENSION_ID = "omp-send-context@klondikemarlen.github.io"
const MANIFEST_PATH = resolve(homedir(), ".mozilla/native-messaging-hosts", `${HOST_NAME}.json`)
const LAUNCHER_PATH = resolve(homedir(), ".local/share/omp-send-context", `${HOST_NAME}-host`)
const PROXY_SERVICE_PATHS = [
  "/usr/share/dbus-1/services/org.freedesktop.NativeMessagingProxy.service",
  "/usr/lib/systemd/user/xdg-native-messaging-proxy.service",
]

export function createHostManifest(hostPath = HOST_PATH) {
  return {
    name: HOST_NAME,
    description: "OMP Send Context Firefox native messaging host",
    path: hostPath,
    type: "stdio",
    allowed_extensions: [EXTENSION_ID],
  }
}

function shellQuote(value) {
  return `'${value.replaceAll("'", "'\"'\"'")}'`
}

export function createHostLauncher(nodePath = process.execPath, hostPath = HOST_PATH) {
  return `#!/bin/sh\nexec ${shellQuote(nodePath)} ${shellQuote(hostPath)} "$@"\n`
}

function commandSucceeds(command, args) {
  return spawnSync(command, args, { stdio: "ignore" }).status === 0
}

export function isSandboxedFirefoxInstalled() {
  return (
    commandSucceeds("snap", ["list", "firefox"]) ||
    commandSucceeds("flatpak", ["info", "org.mozilla.firefox"])
  )
}
export function isNativeMessagingProxyInstalled(servicePaths = PROXY_SERVICE_PATHS) {
  return servicePaths.some((path) => {
    try {
      const content = readFileSync(path, "utf8")
      return (
        content.includes("org.freedesktop.NativeMessagingProxy") &&
        content.includes("xdg-native-messaging-proxy")
      )
    } catch {
      return false
    }
  })
}

function requireSandboxProxy(required, servicePaths) {
  if (required && !isNativeMessagingProxyInstalled(servicePaths)) {
    throw new Error(
      "Sandboxed Firefox requires xdg-native-messaging-proxy. " +
        "Install the equivalent supported package (Ubuntu 26.04/Resolute: sudo apt install xdg-native-messaging-proxy), then rerun npm run install:firefox-host -- --sandboxed."
    )
  }
}

async function installRegistration({ hostPath, launcherPath, launcher, manifestPath, manifest }) {
  await chmod(hostPath, 0o755)
  await mkdir(dirname(launcherPath), { recursive: true })
  await writeFile(launcherPath, launcher, "utf8")
  await chmod(launcherPath, 0o755)
  await mkdir(dirname(manifestPath), { recursive: true })
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8")
}

export async function installFirefoxHost({
  sandboxed = false,
  servicePaths,
  hostPath = HOST_PATH,
  manifestPath = MANIFEST_PATH,
  launcherPath = LAUNCHER_PATH,
  nodePath = process.execPath,
  desktopHostPath = DESKTOP_HOST_PATH,
} = {}) {
  requireSandboxProxy(sandboxed, servicePaths)

  const desktopManifestPath = resolve(dirname(manifestPath), `${DESKTOP_HOST_NAME}.json`)
  const desktopLauncherPath = resolve(dirname(launcherPath), `${DESKTOP_HOST_NAME}-host`)
  const desktopManifest = JSON.parse(
    readFileSync(resolve(HOST_DIRECTORY, `${DESKTOP_HOST_NAME}.json`), "utf8")
  )

  await installRegistration({
    hostPath,
    launcherPath,
    launcher: createHostLauncher(nodePath, hostPath),
    manifestPath,
    manifest: createHostManifest(launcherPath),
  })
  await installRegistration({
    hostPath: desktopHostPath,
    launcherPath: desktopLauncherPath,
    launcher: `#!/bin/sh\nexec ${shellQuote(desktopHostPath)} "$@"\n`,
    manifestPath: desktopManifestPath,
    manifest: { ...desktopManifest, path: desktopLauncherPath },
  })

  return manifestPath
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const sandboxed = process.argv.includes("--sandboxed")
  try {
    const manifestPath = await installFirefoxHost({ sandboxed })
    console.log(`Installed Firefox native host manifest: ${manifestPath}`)
    console.log(
      `Installed Firefox native host manifest: ${resolve(dirname(manifestPath), `${DESKTOP_HOST_NAME}.json`)}`
    )

    if (!commandSucceeds(SYSTEM_PYTHON, ["-I", "-c", "from gi.repository import Gio, GLib"])) {
      console.warn(
        "Firefox desktop shortcut requires system Python with Gio/GLib bindings. " +
          "On Ubuntu, run: sudo apt install python3 python3-gi gir1.2-glib-2.0"
      )
    }

    if (sandboxed) {
      console.log("xdg-native-messaging-proxy D-Bus service is installed for sandboxed Firefox.")
    } else if (isSandboxedFirefoxInstalled() && !isNativeMessagingProxyInstalled()) {
      console.warn(
        "Sandboxed Firefox detected without xdg-native-messaging-proxy; rerun with --sandboxed after installing it."
      )
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
