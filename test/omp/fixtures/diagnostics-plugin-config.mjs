import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

export async function execPluginConfig(command, args, { lockFile, cwd }) {
  const [area, topic, action, plugin, key, value] = args
  if (
    command !== "omp" ||
    area !== "plugin" ||
    topic !== "config" ||
    plugin !== "omp-send-context" ||
    key !== "diagnostics"
  ) {
    throw new Error("Unsupported OMP config command")
  }

  const config = JSON.parse(await readFile(lockFile, "utf8"))
  const settings = config.settings[plugin]
  if (action === "set" && (value === "true" || value === "false")) {
    settings.diagnostics = value === "true"
    await writeFile(lockFile, JSON.stringify(config))
    return { code: 0, stdout: "Set diagnostics\n", stderr: "" }
  }

  if (action === "get" && value === "--json") {
    const overrides = await readProjectOverride(cwd, plugin)
    const diagnostics = overrides ?? settings.diagnostics ?? false
    const stdout = JSON.stringify({ diagnostics })
    return { code: 0, stdout, stderr: "" }
  }

  throw new Error("Unsupported diagnostics action")
}

async function readProjectOverride(cwd, plugin) {
  try {
    const overrides = JSON.parse(await readFile(join(cwd, ".omp", "plugin-overrides.json"), "utf8"))
    return overrides.settings?.[plugin]?.diagnostics
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
}
