import Gio from "gi://Gio"
import GLib from "gi://GLib"
import Soup from "gi://Soup"

const STATE_FILE_PARTS = [".omp", "agent", "editor-context-bridge.json"]
const LOOPBACK_HOST = "127.0.0.1"
const INVALID_BRIDGE_STATE_MESSAGE = "The active OMP session state is invalid."

Gio._promisify(Gio.File.prototype, "load_contents_async")
Gio._promisify(Soup.Session.prototype, "send_and_read_async", "send_and_read_finish")

export class OmpBridgeClient {
  httpSession = new Soup.Session()

  close() {
    const httpSession = this.httpSession
    if (!httpSession) return

    this.httpSession = null
    httpSession.abort()
  }

  async readState() {
    const path = GLib.build_filenamev([GLib.get_home_dir(), ...STATE_FILE_PARTS])
    let loadedFile
    try {
      const stateFile = Gio.File.new_for_path(path)
      loadedFile = await stateFile.load_contents_async(null)
    } catch {
      throw new Error("No active OMP session was found.")
    }

    const [contents] = loadedFile
    return parseBridgeState(contents)
  }

  async send(bridgeState, envelope) {
    if (!this.httpSession) {
      throw new Error("OMP bridge client is closed.")
    }

    const message = Soup.Message.new("POST", `${bridgeState.endpoint}/context`)
    message.request_headers.append("Authorization", `Bearer ${bridgeState.token}`)

    const payload = new TextEncoder().encode(JSON.stringify(envelope))
    const requestBody = GLib.Bytes.new(payload)
    message.set_request_body_from_bytes("application/json", requestBody)

    await this.httpSession.send_and_read_async(message, GLib.PRIORITY_DEFAULT, null)
    if (message.status_code < 200 || message.status_code >= 300) {
      throw new Error(`OMP bridge returned ${message.status_code}`)
    }
  }
}

function parseBridgeState(contents) {
  let bridgeState
  let endpoint
  try {
    bridgeState = JSON.parse(new TextDecoder().decode(contents))
    endpoint = GLib.Uri.parse(bridgeState.endpoint, GLib.UriFlags.NONE)
  } catch {
    throw new Error(INVALID_BRIDGE_STATE_MESSAGE)
  }

  const port = endpoint.get_port()
  if (
    endpoint.get_scheme() !== "http" ||
    endpoint.get_host() !== LOOPBACK_HOST ||
    port < 0 ||
    typeof bridgeState.token !== "string" ||
    !bridgeState.token
  ) {
    throw new Error(INVALID_BRIDGE_STATE_MESSAGE)
  }

  return {
    endpoint: `http://${LOOPBACK_HOST}:${port}`,
    token: bridgeState.token,
  }

  const port = endpoint.get_port()
  if (
    endpoint.get_scheme() !== "http" ||
    endpoint.get_host() !== HOST ||
    port < 0 ||
    typeof state.token !== "string" ||
    !state.token
  ) {
    throw new Error("The active OMP session state is invalid.")
  }

  return {
    endpoint: `http://${HOST}:${port}`,
    token: state.token,
  }
}
