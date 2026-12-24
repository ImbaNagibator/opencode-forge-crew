import { getFreeze, type CrewConfig, type CrewState } from "./guard.ts"

export type ShipVerdict = "SHIP" | "NO-SHIP" | "UNKNOWN"

export interface ShipReceipt {
  sessionID: string
  at: number
  head?: string
  changedFiles: number
  verdict: ShipVerdict
  report: string
}

export interface ShipLog {
  version: 1
  receipts: ShipReceipt[]
}

export function parseShipLog(raw: unknown): ShipLog {
  const receipts: ShipReceipt[] = []
  if (raw && typeof raw === "object") {
    const list = (raw as Record<string, unknown>).receipts
    if (Array.isArray(list)) {
      for (const item of list) {
        if (!item || typeof item !== "object") continue
        const record = item as Record<string, unknown>
        if (typeof record.sessionID !== "string" || typeof record.report !== "string" || typeof record.at !== "number") {
          continue
        }
        receipts.push({
          sessionID: record.sessionID,
          at: record.at,
          ...(typeof record.head === "string" ? { head: record.head } : {}),
          changedFiles: typeof record.changedFiles === "number" ? record.changedFiles : 0,
          verdict: record.verdict === "SHIP" || record.verdict === "NO-SHIP" ? record.verdict : "UNKNOWN",
          report: record.report,
        })
      }
    }
  }
  return { version: 1, receipts }
}

export function inferVerdict(report: string): ShipVerdict {
  if (/\bNO[- ]SHIP\b/i.test(report)) return "NO-SHIP"
  if (/\bSHIP\b/i.test(report)) return "SHIP"
  return "UNKNOWN"
}

export function appendShipReceipt(log: ShipLog, receipt: ShipReceipt, limit = 10): ShipLog {
  const receipts = [...log.receipts, receipt]
  return { version: 1, receipts: receipts.slice(-limit) }
}

export function formatShipReceipt(receipt: ShipReceipt): string {
  const head = receipt.head ? ` @ ${receipt.head}` : ""
  return `${receipt.verdict} · ${receipt.changedFiles} changed file(s)${head} · ${new Date(receipt.at).toISOString().replace(/\.\d+Z$/, "Z")}`
}

export function truncateText(value: string, max: number): string {
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

/** Limit a delegated role report before returning it to the parent session/tool result. */
export function capReport(text: string, max = 24_000): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n\n… (report truncated: ${text.length - max} more characters in the child session)`
}

export function formatCrewStatus(config: CrewConfig, state: CrewState, sessionID: string, root: string): string {
  const freeze = getFreeze(state, sessionID)
  const lines = [
    "Forge Crew",
    `Guard: mode=${config.guard.mode} · extraAsk=${config.guard.extraAsk.length} · extraDeny=${config.guard.extraDeny.length} · allow=${config.guard.allow.length}`,
    `Freeze: ${
      freeze
        ? `frozen to ${freeze.boundary === "." ? `project root (${root})` : freeze.boundary} since ${new Date(freeze.setAt).toISOString().replace(/\.\d+Z$/, "Z")}`
        : "not frozen"
    }`,
    "Roles: forge-pm, forge-architect, forge-designer, forge-reviewer, forge-qa, forge-shipper",
    'Use /crew-office-hours, /crew-plan, /crew-review, /crew-qa, /crew-ship, /crew-retro, /crew-freeze, /crew-unfreeze, or the forge_crew tool.',
  ]
  return lines.join("\n")
}
