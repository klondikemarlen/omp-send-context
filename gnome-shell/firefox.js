import Gio from "gi://Gio"
import GLib from "gi://GLib"

const BUS_DAEMON = {
  destination: "org.freedesktop.DBus",
  interfaceName: "org.freedesktop.DBus",
  path: "/org/freedesktop/DBus",
}
const FIREFOX_INTERFACE = "io.github.klondikemarlen.OmpSendContext.Firefox"
const FIREFOX_PATH = "/io/github/klondikemarlen/OmpSendContext/Firefox"
const FIREFOX_CONNECTION_NAME =
  /^io\.github\.klondikemarlen\.OmpSendContext\.Firefox\.p[1-9][0-9]*$/
const CALL_TIMEOUT_MS = 2500

const FIREFOX_APPLICATION_IDS = new Set([
  "firefox",
  "firefox-esr",
  "firefox_firefox",
  "org.mozilla.firefox",
  "org.mozilla.firefox-esr",
])

Gio._promisify(Gio.DBusConnection.prototype, "call")

export function isFirefoxApplication(applicationId) {
  const normalizedApplicationId = applicationId?.toLowerCase().replace(/\.desktop$/, "")
  return FIREFOX_APPLICATION_IDS.has(normalizedApplicationId)
}

export async function handoffFirefoxContext({ isCurrent, cancellable }) {
  const bus = Gio.DBus.session

  function callSessionBus(target, method, parameters, replyType) {
    return callBus(bus, cancellable, target, method, parameters, replyType)
  }

  const connection = await findFirefoxConnection(callSessionBus)
  if (!isCurrent()) return

  const firefoxAddress = {
    destination: connection.owner,
    interfaceName: FIREFOX_INTERFACE,
    path: FIREFOX_PATH,
  }
  const requestId = GLib.uuid_string_random()
  const request = new GLib.Variant("(s)", [requestId])

  function callFirefox(method) {
    return callSessionBus(firefoxAddress, method, request, "(b)")
  }

  const isReady = await prepareFirefoxHandoff(callFirefox)
  if (!isCurrent()) return

  if (!isReady) {
    throw new Error("Firefox could not capture context. Make sure its active tab allows capture.")
  }

  const currentConnection = await findFirefoxConnection(callSessionBus)
  if (!isCurrent()) return

  if (currentConnection.name !== connection.name || currentConnection.owner !== connection.owner) {
    throw new Error("The Firefox desktop connection changed before context could be sent.")
  }

  await commitFirefoxHandoff(callFirefox)
}

async function prepareFirefoxHandoff(callFirefox) {
  try {
    return await callFirefox("Prepare")
  } catch {
    throw new Error("Firefox did not respond. Check the desktop handoff connection in Firefox.")
  }
}

async function commitFirefoxHandoff(callFirefox) {
  try {
    if (await callFirefox("Commit")) return
  } catch (error) {
    if (
      error instanceof GLib.Error &&
      Gio.DBusError.get_remote_error(error) === `${FIREFOX_INTERFACE}.Declined`
    ) {
      throw new Error("Firefox declined the handoff. No context was sent.")
    }
  }

  // Older connectors return false even on a lost reply, so neither failure is safe to retry.
  throw new Error("Could not confirm Firefox delivery. Check OMP before trying again.")
}

async function findFirefoxConnection(callSessionBus) {
  let names
  try {
    names = await callSessionBus(BUS_DAEMON, "ListNames", null, "(as)")
  } catch {
    throw new Error("Could not look up the Firefox desktop connection.")
  }

  let connectionName

  for (const name of names) {
    if (!FIREFOX_CONNECTION_NAME.test(name)) continue

    if (connectionName) {
      throw new Error(
        "More than one Firefox desktop connection. Enable handoff in only one profile."
      )
    }

    connectionName = name
  }

  if (!connectionName) {
    throw new Error("No Firefox desktop connection. Enable desktop handoff in the Firefox add-on.")
  }

  const parameters = new GLib.Variant("(s)", [connectionName])
  let owner
  try {
    owner = await callSessionBus(BUS_DAEMON, "GetNameOwner", parameters, "(s)")
  } catch {
    throw new Error("The Firefox desktop connection is no longer available.")
  }

  return {
    name: connectionName,
    owner,
  }
}

async function callBus(
  bus,
  cancellable,
  { destination, path, interfaceName },
  method,
  parameters,
  replyType
) {
  const reply = await bus.call(
    destination,
    path,
    interfaceName,
    method,
    parameters,
    new GLib.VariantType(replyType),
    Gio.DBusCallFlags.NO_AUTO_START,
    CALL_TIMEOUT_MS,
    cancellable
  )
  return reply.deepUnpack()[0]
}
