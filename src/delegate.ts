import { Plugin } from "@opencode/plugin"
import { capReport, truncateText } from "./crew.ts"
import type { RoleDefinition } from "./roles.ts"
import { assistantTextFromMessages } from "./transcript.ts"

export type ServerContext = Parameters<Parameters<typeof Plugin.define>[0]["setup"]>[0]

export interface DelegateResult {
  ok: boolean
  text: string
  childSessionID?: string
  error?: string
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

export interface StartRoleOptions {
  parentSessionID: string
  role: RoleDefinition
  task: string
}

/**
 * Create a child session with the role agent and send it the task. OpenCode treats a session
 * with `parentID` as a subagent: its completion notice / background result is delivered to the
 * parent session automatically.
 */
export async function startRoleSession(ctx: ServerContext, options: StartRoleOptions): Promise<{ childSessionID: string }> {
  // Role agents inherit the parent session's model unless the role has its own model configured.
  let model: { providerID: string; id: string; variant?: string } | undefined
  try {
    const agentInfo = await ctx.agent.get({ agentID: options.role.agentID })
    if (!agentInfo.data.model) {
      const parent = await ctx.session.get({ sessionID: options.parentSessionID })
      if (parent.model) {
        model = {
          providerID: parent.model.providerID,
          id: parent.model.id,
          ...(parent.model.variant ? { variant: parent.model.variant } : {}),
        }
      }
    }
  } catch {
    // Fall back to the default model when parent/agent info is unavailable.
  }

  const child = await ctx.session.create({
    parentID: options.parentSessionID,
    title: truncateText(`${options.role.title}: ${options.task}`, 80),
    agent: options.role.agentID,
    ...(model ? { model } : {}),
  })
  await ctx.session.prompt({ sessionID: child.id, text: options.task })
  return { childSessionID: child.id }
}

/** Wait for a child role session to finish and return its final assistant text. */
export async function waitForRole(
  ctx: ServerContext,
  childSessionID: string,
  role: RoleDefinition,
  timeoutMs = 600_000,
): Promise<DelegateResult> {
  try {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        await ctx.session.wait({ sessionID: childSessionID })
      } catch {
        // wait is experimental; fall through to polling below
      }
      await sleep(120)
      const messages = await ctx.session.context({ sessionID: childSessionID })
      const text = assistantTextFromMessages(messages)
      if (text) {
        // Give the session one more chance to settle so we return the final version of the text.
        try {
          await ctx.session.wait({ sessionID: childSessionID })
        } catch {
          // ignore
        }
        await sleep(80)
        const finalMessages = await ctx.session.context({ sessionID: childSessionID })
        const finalText = assistantTextFromMessages(finalMessages)
        return { ok: true, text: capReport(finalText || text), childSessionID }
      }
      try {
        const info = await ctx.session.get({ sessionID: childSessionID })
        if (info.outcome === "failed" || info.outcome === "interrupted") {
          return {
            ok: false,
            text: "",
            childSessionID,
            error: `Role ${role.agentID} ${info.outcome === "failed" ? "failed" : "was interrupted"} before producing a report.`,
          }
        }
      } catch {
        // ignore status read errors and keep polling until the deadline
      }
      await sleep(220)
    }
    return {
      ok: false,
      text: "",
      childSessionID,
      error: `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${role.agentID}.`,
    }
  } catch (error) {
    return {
      ok: false,
      text: "",
      childSessionID,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/** Create a role child session, wait for completion and return its report synchronously. */
export async function runRole(
  ctx: ServerContext,
  options: StartRoleOptions & { timeoutMs?: number },
): Promise<DelegateResult> {
  let childSessionID: string | undefined
  try {
    const started = await startRoleSession(ctx, options)
    childSessionID = started.childSessionID
    return await waitForRole(ctx, childSessionID, options.role, options.timeoutMs)
  } catch (error) {
    return {
      ok: false,
      text: "",
      ...(childSessionID ? { childSessionID } : {}),
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
