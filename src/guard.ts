import { existsSync, statSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"

export type GuardMode = "ask" | "deny" | "off"
export type PermissionEffect = "allow" | "ask" | "deny"
export type GuardSeverity = "ask" | "deny"

export interface GuardRule {
  pattern: string
  label: string
  severity: GuardSeverity
}

export interface GuardConfig {
  mode: GuardMode
  extraAsk: string[]
  extraDeny: string[]
  allow: string[]
}

export interface CrewConfig {
  version: 1
  guard: GuardConfig
}

export interface FreezeState {
  /** Project-relative directory ("." means the project root) or an absolute path inside the project. */
  boundary: string
  setAt: number
}

export interface CrewSessionState {
  freeze?: FreezeState
}

export interface CrewState {
  version: 1
  sessions: Record<string, CrewSessionState>
}

export const DEFAULT_CREW_CONFIG: CrewConfig = {
  version: 1,
  guard: { mode: "ask", extraAsk: [], extraDeny: [], allow: [] },
}

export const BUILTIN_DENY: readonly GuardRule[] = [
  { pattern: "rm -rf /", label: "recursive delete of the filesystem root", severity: "deny" },
  { pattern: "rm -rf /*", label: "recursive delete of the filesystem root", severity: "deny" },
  { pattern: "rm -fr /", label: "recursive delete of the filesystem root", severity: "deny" },
  { pattern: "rm -fr /*", label: "recursive delete of the filesystem root", severity: "deny" },
  { pattern: "rm -rf ~", label: "recursive delete of the home directory", severity: "deny" },
  { pattern: "rm -rf ~/*", label: "recursive delete of the home directory", severity: "deny" },
  { pattern: "rm -fr ~", label: "recursive delete of the home directory", severity: "deny" },
  { pattern: "rm -fr ~/*", label: "recursive delete of the home directory", severity: "deny" },
  { pattern: "rm -rf $home", label: "recursive delete of the home directory", severity: "deny" },
  { pattern: "rm -rf $home/*", label: "recursive delete of the home directory", severity: "deny" },
  { pattern: "rm -rf .", label: "recursive delete of the current directory", severity: "deny" },
  { pattern: "rm -rf ./*", label: "recursive delete of the current directory", severity: "deny" },
  { pattern: "rm -fr .", label: "recursive delete of the current directory", severity: "deny" },
  { pattern: "rm -fr ./*", label: "recursive delete of the current directory", severity: "deny" },
  { pattern: "mkfs*", label: "filesystem formatting", severity: "deny" },
  { pattern: "dd if=* of=/dev/*", label: "raw write to a device", severity: "deny" },
  { pattern: ":(){*", label: "fork bomb", severity: "deny" },
  { pattern: "> /dev/sd*", label: "raw write to a disk device", severity: "deny" },
  { pattern: "> /dev/disk*", label: "raw write to a disk device", severity: "deny" },
]

export const BUILTIN_ASK: readonly GuardRule[] = [
  { pattern: "rm -r*", label: "recursive delete", severity: "ask" },
  { pattern: "rm -fr*", label: "recursive forced delete", severity: "ask" },
  { pattern: "rm --recursive*", label: "recursive delete", severity: "ask" },
  { pattern: "git push --force*", label: "force push", severity: "ask" },
  { pattern: "git push -f*", label: "force push", severity: "ask" },
  { pattern: "git push * --force*", label: "force push", severity: "ask" },
  { pattern: "git push * -f*", label: "force push", severity: "ask" },
  { pattern: "git reset --hard*", label: "destructive git reset", severity: "ask" },
  { pattern: "git clean -*f*", label: "destructive git clean", severity: "ask" },
  { pattern: "chmod -r 777*", label: "world-writable permissions", severity: "ask" },
  { pattern: "chmod 777*", label: "world-writable permissions", severity: "ask" },
  { pattern: "sudo *", label: "elevated privileges", severity: "ask" },
  { pattern: "curl * | sh*", label: "pipes a remote script into a shell", severity: "ask" },
  { pattern: "curl * | bash*", label: "pipes a remote script into a shell", severity: "ask" },
  { pattern: "curl * | zsh*", label: "pipes a remote script into a shell", severity: "ask" },
  { pattern: "wget * | sh*", label: "pipes a remote script into a shell", severity: "ask" },
  { pattern: "wget * | bash*", label: "pipes a remote script into a shell", severity: "ask" },
  { pattern: "wget * | zsh*", label: "pipes a remote script into a shell", severity: "ask" },
  { pattern: "npm publish*", label: "publishes a package", severity: "ask" },
  { pattern: "pnpm publish*", label: "publishes a package", severity: "ask" },
  { pattern: "yarn publish*", label: "publishes a package", severity: "ask" },
  { pattern: "cargo publish*", label: "publishes a package", severity: "ask" },
  { pattern: "*drop table*", label: "destructive SQL", severity: "ask" },
  { pattern: "*truncate table*", label: "destructive SQL", severity: "ask" },
  { pattern: "*> .env*", label: "modifies .env", severity: "ask" },
  { pattern: "*>> .env*", label: "modifies .env", severity: "ask" },
  { pattern: "*tee .env*", label: "modifies .env", severity: "ask" },
]

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
}

export function parseCrewConfig(raw: unknown): CrewConfig {
  const base: CrewConfig = {
    version: 1,
    guard: { mode: "ask", extraAsk: [], extraDeny: [], allow: [] },
  }
  if (!raw || typeof raw !== "object") return base
  const guard = (raw as Record<string, unknown>).guard
  if (!guard || typeof guard !== "object") return base
  const record = guard as Record<string, unknown>
  const mode: GuardMode = record.mode === "deny" || record.mode === "off" || record.mode === "ask" ? record.mode : "ask"
  return {
    version: 1,
    guard: {
      mode,
      extraAsk: stringArray(record.extraAsk),
      extraDeny: stringArray(record.extraDeny),
      allow: stringArray(record.allow),
    },
  }
}

export function parseCrewState(raw: unknown): CrewState {
  const state: CrewState = { version: 1, sessions: {} }
  if (!raw || typeof raw !== "object") return state
  const sessions = (raw as Record<string, unknown>).sessions
  if (!sessions || typeof sessions !== "object") return state
  for (const [sessionID, value] of Object.entries(sessions as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue
    const freeze = (value as Record<string, unknown>).freeze
    if (!freeze || typeof freeze !== "object") continue
    const record = freeze as Record<string, unknown>
    if (typeof record.boundary !== "string" || typeof record.setAt !== "number") continue
    state.sessions[sessionID] = { freeze: { boundary: record.boundary, setAt: record.setAt } }
  }
  return state
}

export function getFreeze(state: CrewState, sessionID: string): FreezeState | undefined {
  return state.sessions[sessionID]?.freeze
}

export function setFreeze(state: CrewState, sessionID: string, boundary: string, now: number = Date.now()): CrewState {
  return {
    version: 1,
    sessions: {
      ...state.sessions,
      [sessionID]: { ...state.sessions[sessionID], freeze: { boundary, setAt: now } },
    },
  }
}

export function clearFreeze(state: CrewState, sessionID: string): CrewState {
  const existing = state.sessions[sessionID]
  if (!existing) return state
  const next = { ...state.sessions }
  const updated = { ...existing }
  delete updated.freeze
  if (Object.keys(updated).length === 0) delete next[sessionID]
  else next[sessionID] = updated
  return { version: 1, sessions: next }
}

export interface BoundaryResult {
  ok: boolean
  boundary?: string
  absolute?: string
  label?: string
  error?: string
}

/**
 * Resolve a user-supplied freeze boundary to a project-relative label ("." for the project
 * root) and an absolute path. The boundary must be an existing directory inside the project.
 */
export function resolveBoundary(projectRoot: string, input?: string): BoundaryResult {
  const root = resolve(projectRoot)
  const raw = input?.trim() || "."
  const absolute = isAbsolute(raw) ? resolve(raw) : resolve(root, raw)
  const rel = relative(root, absolute)
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { ok: false, error: `Freeze boundary must be inside the project root (${root}).` }
  }
  if (!existsSync(absolute)) return { ok: false, error: `Freeze boundary does not exist: ${raw}` }
  let isDirectory = false
  try {
    isDirectory = statSync(absolute).isDirectory()
  } catch {
    isDirectory = false
  }
  if (!isDirectory) return { ok: false, error: `Freeze boundary must be a directory: ${raw}` }
  const label = rel === "" ? "." : rel.split(sep).join("/")
  return { ok: true, boundary: label, absolute, label }
}

export function isPathAllowed(boundary: FreezeState, projectRoot: string, resourcePath: string): boolean {
  const root = resolve(projectRoot)
  const boundaryAbsolute = isAbsolute(boundary.boundary) ? resolve(boundary.boundary) : resolve(root, boundary.boundary)
  const target = isAbsolute(resourcePath) ? resolve(resourcePath) : resolve(root, resourcePath)
  const rel = relative(boundaryAbsolute, target)
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))
}

function normalizeCommand(command: string): string {
  return command.replace(/\s+/g, " ").trim().toLowerCase()
}

function stripLeadingSudo(command: string): string {
  return normalizeCommand(command).replace(/^sudo\s+(?:-[^\s]+\s+)*/, "")
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** Simple glob matcher: `*` = any run, `?` = one char; case-insensitive, full-string. */
export function globMatch(pattern: string, value: string): boolean {
  const normalizedPattern = pattern.replace(/\s+/g, " ").trim().toLowerCase()
  const normalizedValue = value.replace(/\s+/g, " ").trim().toLowerCase()
  let regex = "^"
  for (let index = 0; index < normalizedPattern.length; index++) {
    const char = normalizedPattern[index]!
    if (char === "*") {
      regex += ".*"
    } else if (char === "?") {
      regex += "."
    } else {
      regex += escapeRegex(char)
    }
  }
  regex += "$"
  return new RegExp(regex, "i").test(normalizedValue)
}

function matchesAny(patterns: readonly string[], values: readonly string[]): string | undefined {
  for (const pattern of patterns) {
    for (const value of values) {
      if (globMatch(pattern, value)) return pattern
    }
  }
  return undefined
}

export interface GuardEvaluation {
  severity: "allow" | "ask" | "deny"
  reason?: string
  pattern?: string
}

export function evaluateGuardCommand(command: string, config: GuardConfig): GuardEvaluation {
  const normalized = normalizeCommand(command)
  if (!normalized) return { severity: "allow" }
  if (config.mode === "off") return { severity: "allow" }

  const candidates = [normalized]
  const stripped = stripLeadingSudo(normalized)
  if (stripped && stripped !== normalized) candidates.push(stripped)

  const allowed = matchesAny(config.allow, candidates)
  if (allowed !== undefined) return { severity: "allow", pattern: allowed }

  const denyRules: GuardRule[] = [
    ...BUILTIN_DENY,
    ...config.extraDeny.map((pattern) => ({ pattern, label: "custom deny rule", severity: "deny" as const })),
  ]
  for (const rule of denyRules) {
    if (matchesAny([rule.pattern], candidates) !== undefined) {
      return { severity: "deny", reason: `blocked: ${rule.label}`, pattern: rule.pattern }
    }
  }

  const askRules: GuardRule[] = [
    ...BUILTIN_ASK,
    ...config.extraAsk.map((pattern) => ({ pattern, label: "custom ask rule", severity: "ask" as const })),
  ]
  for (const rule of askRules) {
    if (matchesAny([rule.pattern], candidates) !== undefined) {
      const severity = config.mode === "deny" ? "deny" : "ask"
      return { severity, reason: `${severity === "deny" ? "blocked" : "needs approval"}: ${rule.label}`, pattern: rule.pattern }
    }
  }

  return { severity: "allow" }
}

export interface PermissionEventLike {
  action: string
  resources: readonly string[]
  effect: PermissionEffect
  message?: string
}

export interface PermissionOptions {
  root: string
  config: CrewConfig
  freeze?: FreezeState
}

/**
 * Compute the new permission effect/message for a permission "evaluate" event. Returns
 * undefined when the event should stay untouched. Explicit "deny" is never downgraded.
 */
export function evaluatePermission(
  event: PermissionEventLike,
  options: PermissionOptions,
): { effect: PermissionEffect; message?: string } | undefined {
  if (event.effect === "deny") return undefined

  if (event.action === "edit" && options.freeze) {
    const blocked = event.resources.find((resource) => !isPathAllowed(options.freeze!, options.root, resource))
    if (blocked !== undefined) {
      const boundary = options.freeze.boundary === "." ? "the project root" : options.freeze.boundary
      return {
        effect: "deny",
        message: `Forge Crew freeze: edits are limited to ${boundary}; blocked path: ${blocked}. Run /crew-unfreeze or /crew-freeze <dir> to change the boundary.`,
      }
    }
    return undefined
  }

  if (event.action !== "shell") return undefined
  if (options.config.guard.mode === "off") return undefined

  let worst: GuardEvaluation | undefined
  for (const resource of event.resources) {
    const evaluation = evaluateGuardCommand(resource, options.config.guard)
    if (evaluation.severity === "allow") continue
    if (!worst || (evaluation.severity === "deny" && worst.severity !== "deny")) worst = evaluation
  }
  if (!worst) return undefined
  if (worst.severity === "ask" && event.effect === "ask") return undefined
  const message = `Forge Crew guard: ${worst.reason ?? "risky command"} (pattern: \`${worst.pattern ?? "?"}\`). Adjust .opencode/forge/crew.json to change guard rules.`
  if (worst.severity === "deny") return { effect: "deny", message: `Forge Crew guard: ${worst.reason ?? "risky command"} (pattern: \`${worst.pattern ?? "?"}\`). This command is blocked by Forge Crew.` }
  return { effect: "ask", message }
}

export function describeGuardRules(): string[] {
  return [
    ...BUILTIN_DENY.map((rule) => `deny  ${rule.pattern} — ${rule.label}`),
    ...BUILTIN_ASK.map((rule) => `ask   ${rule.pattern} — ${rule.label}`),
  ]
}
