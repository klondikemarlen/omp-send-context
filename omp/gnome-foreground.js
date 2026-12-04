import { execFile } from "node:child_process"
import { promisify } from "node:util"

export function createGnomeForegroundCheck({
  env = process.env,
  platform = process.platform,
  isTerminal = process.stdin.isTTY,
  run = runCommand,
} = {}) {
  const isGnome = env.XDG_CURRENT_DESKTOP?.split(":").some((desktop) => desktop === "GNOME")
  if (platform !== "linux" || !isTerminal || !isGnome || !env.PTYXIS_VERSION) return undefined

  let cachedPeer

  // true: an active Ptyxis window; false: all observed windows are inactive;
  // undefined: no reliable evidence. This corroborates the application, not a tab.
  return async function checkGnomeForeground({ signal } = {}) {
    const sessionAddress = env.DBUS_SESSION_BUS_ADDRESS
    if (!isLocalBusAddress(sessionAddress)) return undefined

    const deadline = AbortSignal.timeout(PROBE_TIMEOUT_MS)
    const probeSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
    const sessionCall = createBusCall(sessionAddress, probeSignal, run)
    const [ptyxisPid, accessibilityAddress] = await Promise.all([
      getPtyxisPid(sessionCall),
      sessionCall("org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus.GetAddress", "s"),
    ])
    if (ptyxisPid === undefined || !isLocalBusAddress(accessibilityAddress)) return undefined

    const accessibilityCall = createBusCall(accessibilityAddress, probeSignal, run)
    const peerAtStart = cachedPeer
    let peerName
    if (peerAtStart?.address === accessibilityAddress && peerAtStart.pid === ptyxisPid) {
      const peerPid = await getBusPid(accessibilityCall, peerAtStart.name)
      if (peerPid === ptyxisPid) peerName = peerAtStart.name
    }
    peerName ??= await findAccessibilityPeer(accessibilityCall, ptyxisPid, probeSignal)
    if (peerName === undefined || probeSignal.aborted) return undefined

    cachedPeer = { address: accessibilityAddress, pid: ptyxisPid, name: peerName }
    const windows = await getAccessibleChildren(accessibilityCall, peerName)
    if (windows === undefined || windows.length === 0 || windows.length > MAX_TOPLEVELS) {
      return undefined
    }

    const states = await Promise.all(
      windows.map(([name, path]) => {
        if (name !== peerName || path === ACCESSIBLE_ROOT || !DBUS_OBJECT_PATH.test(path)) {
          return undefined
        }

        return accessibilityCall(peerName, path, `${ACCESSIBLE_INTERFACE}.GetState`, "au")
      })
    )
    if (probeSignal.aborted) return undefined

    let hasUnknownWindowState = false

    for (const state of states) {
      if (!isLiveWindowState(state)) {
        hasUnknownWindowState = true
      } else if ((state[0] & ATSPI_STATE_ACTIVE) !== 0) {
        return true
      }
    }

    return hasUnknownWindowState ? undefined : false
  }
}

async function getPtyxisPid(call) {
  const names = await call(DBUS, DBUS_PATH, `${DBUS}.ListNames`, "as")
  if (!Array.isArray(names)) return undefined

  const applications = PTYXIS_APP_IDS.filter((appId) => names.includes(appId))
  if (applications.length !== 1) return undefined

  return getBusPid(call, applications[0])
}

async function getBusPid(call, name) {
  const pid = await call(DBUS, DBUS_PATH, `${DBUS}.GetConnectionUnixProcessID`, "u", "s", name)
  return Number.isInteger(pid) && pid > 0 ? pid : undefined
}

async function findAccessibilityPeer(call, ptyxisPid, signal) {
  // Match the registry's unique application names to the PID supplied by the
  // session bus. An accessibility application's self-reported name is not identity.
  const applications = await getAccessibleChildren(call, "org.a11y.atspi.Registry")
  if (applications === undefined) return undefined

  const applicationCount = Math.min(applications.length, MAX_APPLICATIONS)
  for (let offset = 0; offset < applicationCount && !signal.aborted; offset += PID_BATCH_SIZE) {
    const pids = []
    const end = Math.min(offset + PID_BATCH_SIZE, applicationCount)
    for (let index = offset; index < end; index++) {
      const [name, path] = applications[index]
      let pid
      if (path === ACCESSIBLE_ROOT && UNIQUE_BUS_NAME.test(name)) {
        pid = getBusPid(call, name)
      }
      pids.push(pid)
    }

    const matchedIndex = (await Promise.all(pids)).indexOf(ptyxisPid)
    if (matchedIndex !== -1) return applications[offset + matchedIndex][0]
  }
}

async function getAccessibleChildren(call, name) {
  const children = await call(name, ACCESSIBLE_ROOT, `${ACCESSIBLE_INTERFACE}.GetChildren`, "a(so)")
  if (!Array.isArray(children)) return undefined
  if (!children.every((child) => Array.isArray(child) && child.length === 2)) return undefined
  if (
    !children.every(([busName, path]) => typeof busName === "string" && typeof path === "string")
  ) {
    return undefined
  }

  return children
}

function isLiveWindowState(state) {
  if (!Array.isArray(state) || state.length !== 2) return false
  if (!state.every((word) => Number.isInteger(word) && word >= 0 && word <= 0xffffffff))
    return false

  return (state[0] & (ATSPI_STATE_DEFUNCT | ATSPI_STATE_STALE)) === 0
}

function createBusCall(address, signal, run) {
  return async function call(destination, path, method, replyType, ...parameters) {
    if (signal.aborted) return undefined

    const separator = method.lastIndexOf(".")
    const iface = method.slice(0, separator)
    const member = method.slice(separator + 1)
    try {
      const { stdout } = await run(
        "busctl",
        [
          `--address=${address}`,
          "--auto-start=no",
          "--allow-interactive-authorization=no",
          "--json=short",
          "call",
          destination,
          path,
          iface,
          member,
          ...parameters,
        ],
        { signal, maxBuffer: 64 * 1024 }
      )
      const reply = JSON.parse(stdout)
      if (signal.aborted || reply?.type !== replyType || !Array.isArray(reply.data))
        return undefined
      if (reply.data.length !== 1) return undefined

      return reply.data[0]
    } catch {
      // An optional, read-only source cannot corroborate when the bus, peer or CLI disappears.
      return undefined
    }
  }
}

function isLocalBusAddress(address) {
  return typeof address === "string" && /^unix:(?:path|abstract)=[^;\r\n]+$/.test(address)
}

const runCommand = promisify(execFile)
const PROBE_TIMEOUT_MS = 400
const PID_BATCH_SIZE = 8
const MAX_APPLICATIONS = 64
const MAX_TOPLEVELS = 32
const DBUS = "org.freedesktop.DBus"
const DBUS_PATH = "/org/freedesktop/DBus"
const ACCESSIBLE_INTERFACE = "org.a11y.atspi.Accessible"
const ACCESSIBLE_ROOT = "/org/a11y/atspi/accessible/root"
const DBUS_OBJECT_PATH = /^(?:\/[A-Za-z0-9_]+)+$/
const UNIQUE_BUS_NAME = /^:\d+\.\d+$/
const PTYXIS_APP_IDS = ["org.gnome.Ptyxis", "org.gnome.Ptyxis.Devel", "app.devsuite.Ptyxis"]
// AT-SPI GetState returns two uint32 words; state enum values are bit indices.
const ATSPI_STATE_ACTIVE = 1 << 1
const ATSPI_STATE_DEFUNCT = 1 << 6
const ATSPI_STATE_STALE = 1 << 27
