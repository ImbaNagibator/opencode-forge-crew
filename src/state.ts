import { execFileSync } from "node:child_process"
import { join } from "node:path"
import type { ShipLog, ShipReceipt } from "./crew.ts"
import { appendShipReceipt, parseShipLog } from "./crew.ts"
import { forgeDir, readJson, writeJson } from "./store.ts"
import { parseCrewConfig, parseCrewState, type CrewConfig, type CrewState } from "./guard.ts"

export function crewConfigFile(directory: string): string {
  return join(forgeDir(directory), "crew.json")
}

export function crewStateFile(directory: string): string {
  return join(forgeDir(directory), "crew-state.json")
}

export function shipLogFile(directory: string): string {
  return join(forgeDir(directory), "crew", "ship.json")
}

export async function readCrewConfig(file: string): Promise<CrewConfig> {
  return parseCrewConfig(await readJson<unknown>(file, undefined))
}

export async function writeCrewConfig(file: string, config: CrewConfig): Promise<void> {
  await writeJson(file, config)
}

export async function readCrewState(file: string): Promise<CrewState> {
  return parseCrewState(await readJson<unknown>(file, undefined))
}

export async function writeCrewState(file: string, state: CrewState): Promise<void> {
  await writeJson(file, state)
}

export async function readShipLog(file: string): Promise<ShipLog> {
  return parseShipLog(await readJson<unknown>(file, undefined))
}

export async function appendShipLog(file: string, receipt: ShipReceipt): Promise<ShipLog> {
  const log = await readShipLog(file)
  const next = appendShipReceipt(log, receipt)
  await writeJson(file, next)
  return next
}

export function gitSnapshot(root: string): { head?: string; changedFiles: number } {
  let head: string | undefined
  let changedFiles = 0
  try {
    head = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
  } catch {
    head = undefined
  }
  try {
    const status = execFileSync("git", ["status", "--porcelain"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
    changedFiles = status.split("\n").filter((line) => line.trim().length > 0).length
  } catch {
    changedFiles = 0
  }
  return { ...(head ? { head } : {}), changedFiles }
}
