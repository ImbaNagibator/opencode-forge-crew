import type { CrewRoleId } from "./roles.ts"

/**
 * Build the task prompt for a role invoked from a /crew-* command. Returns undefined when
 * the role needs user input that was not provided.
 */
export function buildRoleTask(roleID: CrewRoleId, text: string): string | undefined {
  const notes = text.trim()
  switch (roleID) {
    case "pm":
      if (!notes) return undefined
      return `Office-hours request from the user:\n\n${notes}`
    case "architect":
      if (!notes) return undefined
      return `Plan or design to review:\n\n${notes}`
    case "designer":
      if (!notes) return undefined
      return `Design review request:\n\n${notes}`
    case "reviewer":
      return `Review the current working tree changes (git diff, staged and unstaged changes, and relevant untracked files).${notes ? `\n\nExtra focus from the user:\n${notes}` : ""}\n\nInspect the actual diff and relevant files. Report actionable findings with file:line, severity, why it matters, and a suggested fix. If the diff is clean, state what you checked and any residual risks. Do not edit files.`
    case "qa":
      return `Run a focused QA pass.${notes ? `\n\nTarget/notes from the user:\n${notes}` : "\n\nFocus on the current working tree changes and the most relevant user flows."}\n\nUse available tools (shell, tests, browser if available) to check behavior where practical. Report what was tested with commands/steps and observed results, bugs with expected vs actual and severity, and recommended regression tests. Do not edit files.`
    case "shipper":
      return `Audit readiness to ship the current working tree.${notes ? `\n\nNotes from the user:\n${notes}` : ""}\n\nCheck active Forge Contract criteria and evidence (forge_contract status if available), verification runs and suggested checks (forge_verify status/suggest if available), the git diff/status scope, and docs/changelog. Return a clear verdict line containing exactly SHIP or NO-SHIP on its own line, then blockers, the criteria/evidence table, changes, and remaining risks. Do not commit, push, tag, or edit files.`
  }
}

export function buildRetroTask(text: string): string {
  const notes = text.trim()
  return `Run a concise engineering retrospective for the work in this session and repository.${notes ? `\n\nNotes from the user:\n${notes}` : ""}\n\nSummarize what was completed, what slowed delivery, verification/test health, and 2–5 concrete lessons or process changes worth recording (suggest forge_lesson entries where applicable). Do not edit files.`
}

export const ROLE_USAGE: Record<CrewRoleId, string> = {
  pm: "/crew-office-hours <idea or problem>",
  architect: "/crew-plan <task, spec or notes>",
  designer: "/crew-design <component, screen or design notes>",
  reviewer: "/crew-review [extra focus]",
  qa: "/crew-qa [url, command or target]",
  shipper: "/crew-ship [notes]",
}
