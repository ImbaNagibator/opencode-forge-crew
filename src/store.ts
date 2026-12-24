import { existsSync } from "node:fs"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join, parse, resolve } from "node:path"

/**
 * Walk up from `start` to the nearest project root. A directory counts as a root when it
 * contains `.git` or `.opencode`, so starting OpenCode in a subdirectory shares one Forge
 * state with the rest of the project.
 */
export function resolveProjectRoot(start: string): string {
  let dir = resolve(start)
  const root = parse(dir).root
  while (true) {
    if (existsSync(join(dir, ".git")) || existsSync(join(dir, ".opencode"))) return rootOf(dir) ?? resolve(start)
    if (dir === root) return resolve(start)
    dir = dirname(dir)
  }
}

function rootOf(directory: string): string {
  return directory
}

export function forgeDir(start: string): string {
  return join(resolveProjectRoot(start), ".opencode", "forge")
}

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T
  } catch {
    return fallback
  }
}

/** Write JSON through a temp file + rename so concurrent readers never see a partial file. */
export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8")
  await rename(tmp, file)
}
