import assert from "node:assert/strict"
import { test } from "node:test"
import {
  appendShipReceipt,
  capReport,
  formatCrewStatus,
  formatShipReceipt,
  inferVerdict,
  parseShipLog,
  truncateText,
  type ShipReceipt,
} from "../src/crew.ts"
import { ROLES, roleByKey } from "../src/roles.ts"
import { ROLE_USAGE, buildRetroTask, buildRoleTask } from "../src/tasks.ts"
import { assistantTextFromMessages } from "../src/transcript.ts"
import { DEFAULT_CREW_CONFIG, setFreeze } from "../src/guard.ts"

test("roles catalog has six unique advisory subagent roles", () => {
  assert.equal(ROLES.length, 6)
  assert.deepEqual(ROLES.map((role) => role.id).sort(), ["architect", "designer", "pm", "qa", "reviewer", "shipper"])
  const ids = new Set<string>()
  const agents = new Set<string>()
  const descriptions = new Set<string>()
  for (const role of ROLES) {
    assert.ok(role.system.length >= 400, `${role.id}: system prompt`)
    assert.match(role.system, /do not edit files|do not edit|never [^.]*edit files/i, `${role.id}: forbids edits`)
    assert.ok(role.description.length >= 60 && role.description.length <= 300, `${role.id}: description length`)
    assert.match(role.system, /user's language/, `${role.id}: language rule`)
    assert.ok(!ids.has(role.id))
    assert.ok(!agents.has(role.agentID))
    assert.ok(!descriptions.has(role.description))
    ids.add(role.id)
    agents.add(role.agentID)
    assert.equal(role.agentID, `forge-${role.id}`)
  }
  assert.equal(ROLES.filter((role) => role.id === "shipper").length, 1)
  assert.ok(ROLES.find((role) => role.id === "shipper")?.system.includes("SHIP or NO-SHIP"))
  assert.ok(ROLES.find((role) => role.id === "shipper")?.system.includes("Retro mode"))
})

test("roleByKey accepts role ids and agent ids", () => {
  assert.equal(roleByKey("pm")?.agentID, "forge-pm")
  assert.equal(roleByKey("forge-reviewer")?.id, "reviewer")
  assert.equal(roleByKey("  ARCHITECT ")?.id, "architect")
  assert.equal(roleByKey("unknown"), undefined)
  assert.equal(roleByKey(undefined), undefined)
})

test("inferVerdict prefers NO-SHIP and falls back to UNKNOWN", () => {
  assert.equal(inferVerdict("Verdict: NO-SHIP\n\nBlockers: tests missing"), "NO-SHIP")
  assert.equal(inferVerdict("NO SHIP until docs are updated"), "NO-SHIP")
  assert.equal(inferVerdict("Verdict: SHIP\n\nAll criteria verified."), "SHIP")
  assert.equal(inferVerdict("Ready to ship after CI."), "SHIP")
  assert.equal(inferVerdict("Looks fine to me."), "UNKNOWN")
})

test("ship log parse/append caps receipts and tolerates malformed entries", () => {
  const receipt: ShipReceipt = {
    sessionID: "ses_1",
    at: 1000,
    head: "abc1234",
    changedFiles: 3,
    verdict: "SHIP",
    report: "Verdict: SHIP",
  }
  assert.deepEqual(parseShipLog(undefined), { version: 1, receipts: [] })
  assert.deepEqual(parseShipLog({ receipts: [{ bad: true }, { sessionID: "x", at: 1, report: "r" }] }).receipts, [
    { sessionID: "x", at: 1, changedFiles: 0, verdict: "UNKNOWN", report: "r" },
  ])
  let log = parseShipLog(undefined)
  for (let index = 0; index < 12; index++) {
    log = appendShipReceipt(log, { ...receipt, at: index })
  }
  assert.equal(log.receipts.length, 10)
  assert.equal(log.receipts[0]?.at, 2)
  assert.equal(log.receipts[9]?.at, 11)

  const formatted = formatShipReceipt(receipt)
  assert.match(formatted, /^SHIP · 3 changed file\(s\) @ abc1234 · 1970-01-01T00:00:01Z$/)
})

test("capReport and truncateText bound long output", () => {
  assert.equal(truncateText("abcdefghij", 5), "abcd…")
  assert.equal(truncateText("short", 10), "short")
  const capped = capReport("x".repeat(100), 40)
  assert.ok(capped.length < 140)
  assert.match(capped, /report truncated: 60 more characters/)
  assert.equal(capReport("short", 40), "short")
})

test("buildRoleTask covers optional and required role inputs", () => {
  assert.match(buildRoleTask("pm", "Build a todo CLI") ?? "", /Office-hours request/)
  assert.equal(buildRoleTask("pm", ""), undefined)
  assert.match(buildRoleTask("architect", "Add rate limiting") ?? "", /Plan or design to review/)
  assert.equal(buildRoleTask("architect", "  "), undefined)
  assert.match(buildRoleTask("designer", "Datepicker dialog") ?? "", /Design review request/)
  assert.equal(buildRoleTask("designer", ""), undefined)
  const review = buildRoleTask("reviewer", "")
  assert.match(review ?? "", /current working tree changes/)
  assert.doesNotMatch(review ?? "", /Extra focus/)
  assert.match(buildRoleTask("reviewer", "focus on auth") ?? "", /Extra focus from the user:\nfocus on auth/)
  assert.match(buildRoleTask("qa", "") ?? "", /Run a focused QA pass/)
  assert.match(buildRoleTask("qa", "check /login") ?? "", /Target\/notes from the user:\ncheck \/login/)
  assert.match(buildRoleTask("shipper", "") ?? "", /Audit readiness to ship/)
  assert.match(buildRoleTask("shipper", "after #42") ?? "", /Notes from the user:\nafter #42/)
  assert.match(buildRetroTask("too many probes"), /engineering retrospective/)
  assert.match(buildRetroTask("too many probes"), /too many probes/)
  assert.equal(Object.keys(ROLE_USAGE).length, 6)
  assert.match(ROLE_USAGE.reviewer, /crew-review/)
})

test("assistantTextFromMessages extracts the last assistant text", () => {
  const messages = [
    { type: "user", text: "task" },
    { type: "assistant", content: [{ type: "reasoning", text: "thinking" }, { type: "text", text: "first draft" }] },
    { type: "synthetic", text: "notice" },
    { type: "assistant", content: [{ type: "text", text: "final answer" }, { type: "tool", name: "shell" }] },
  ]
  assert.equal(assistantTextFromMessages(messages), "final answer")
  assert.equal(assistantTextFromMessages([{ type: "assistant", content: [{ type: "tool", name: "shell" }] }]), "")
  assert.equal(assistantTextFromMessages([{ type: "assistant", content: [{ type: "text", text: "  " }] }]), "")
  assert.equal(assistantTextFromMessages([]), "")
  assert.equal(assistantTextFromMessages([null, "junk", { type: "assistant" }]), "")
})

test("formatCrewStatus summarizes guard, freeze and roles", () => {
  const state = setFreeze({ version: 1, sessions: {} }, "ses_1", "src/components", 1000)
  const text = formatCrewStatus(DEFAULT_CREW_CONFIG, state, "ses_1", "/project")
  assert.match(text, /Guard: mode=ask/)
  assert.match(text, /Freeze: frozen to src\/components since 1970-01-01T00:00:01Z/)
  assert.match(text, /forge-pm, forge-architect, forge-designer, forge-reviewer, forge-qa, forge-shipper/)
  const other = formatCrewStatus(DEFAULT_CREW_CONFIG, state, "ses_other", "/project")
  assert.match(other, /Freeze: not frozen/)
})
