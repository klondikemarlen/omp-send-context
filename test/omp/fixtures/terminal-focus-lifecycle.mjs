import { execFileSync } from "node:child_process"
import { once } from "node:events"

import loadExtension from "#root/omp/index.js"

const handlers = new Map()
loadExtension({
  setLabel() {},
  registerFlag() {},
  registerCommand() {},
  getFlag() {},
  exec: async () => ({ code: 0, stdout: '{"diagnostics":false}', stderr: "" }),
  on(name, handler) {
    handlers.set(name, handler)
  },
})

const context = {
  hasUI: true,
  ui: {
    onTerminalInput() {
      return () => {}
    },
  },
}

const readTerminalSettings = () =>
  execFileSync("stty", ["-g"], { stdio: [0, "pipe", "pipe"] }).toString()
const terminalSettingsBefore = process.stdin.isTTY ? readTerminalSettings() : null

const chunks = []
let inputEnded
if (!process.stdin.isTTY) {
  inputEnded = once(process.stdin, "end")
  process.stdin.on("data", (chunk) => chunks.push(chunk))
}

await handlers.get("session_start")({}, context)
process.stderr.write("<started>")
await inputEnded
const input = process.stdin.isTTY ? null : Buffer.concat(chunks).toString()
await handlers.get("session_switch")({}, context)
process.stderr.write("<switched>")
await handlers.get("session_shutdown")()
process.stderr.write("<shutdown>")

const terminalSettingsAfter = process.stdin.isTTY ? readTerminalSettings() : null
process.stdin.pause()
console.log(JSON.stringify({ input, terminalSettingsBefore, terminalSettingsAfter }))
