import { execFile } from "node:child_process"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const SETTINGS_ARGS = ["plugin", "config"]
const SETTING_TARGET = ["omp-send-context", "diagnostics"]
const SETTINGS_TIMEOUT = 10_000

export const DIAGNOSTICS_ACTIONS = ["status", "on", "off"]

export class DiagnosticsWriteError extends Error {}

export async function runDiagnosticsSettings(action, { cwd, exec = execFileAsync } = {}) {
  if (!DIAGNOSTICS_ACTIONS.includes(action)) {
    throw new Error(`Unknown routing diagnostics action: ${action}`)
  }

  let saved
  if (action !== "status") {
    saved = action === "on"
    try {
      await runOmp(exec, cwd, ["set", ...SETTING_TARGET, String(saved)])
    } catch (error) {
      throw new DiagnosticsWriteError(
        `Could not save routing diagnostics in OMP: ${error.message}`,
        {
          cause: error,
        }
      )
    }
  }

  try {
    const stdout = await runOmp(exec, cwd, ["get", ...SETTING_TARGET, "--json"])
    const { diagnostics: enabled } = JSON.parse(stdout)
    if (typeof enabled !== "boolean") {
      throw new Error("OMP did not return a Boolean diagnostics setting.")
    }
    return { enabled, saved }
  } catch (error) {
    let message = "Could not read routing diagnostics from OMP"
    if (saved !== undefined) {
      message = `Saved routing diagnostics ${settingLabel(saved)}, but could not read the effective value from OMP`
    }
    throw new Error(`${message}: ${error.message}`, { cause: error })
  }
}

export function describeDiagnosticsSetting({ enabled, saved }) {
  const effective = settingLabel(enabled)
  if (saved === undefined) return `Routing diagnostics are ${effective} in this directory.`

  const confirmation = `Saved routing diagnostics ${settingLabel(saved)} for this OMP profile.`
  if (saved === enabled) return `${confirmation} Effective here: ${effective}.`

  return `${confirmation} Effective here: ${effective}. Check the project override.`
}

async function runOmp(exec, cwd, args) {
  try {
    const result = await exec("omp", [...SETTINGS_ARGS, ...args], {
      cwd,
      timeout: SETTINGS_TIMEOUT,
    })
    if (result.code !== undefined && result.code !== 0) {
      throw new Error(result.stderr.trim() || `omp exited with status ${result.code}.`)
    }
    return result.stdout
  } catch (error) {
    if (!error.stderr?.trim()) throw error

    throw new Error(error.stderr.trim(), { cause: error })
  }
}

function settingLabel(enabled) {
  if (enabled) return "on"

  return "off"
}

export default runDiagnosticsSettings
