import { Plugin } from "@opencode/plugin"
import { capReport, formatCrewStatus } from "./crew.ts"
import { runRole } from "./delegate.ts"
import { evaluatePermission, getFreeze } from "./guard.ts"
import { ROLES, roleByKey } from "./roles.ts"
import { crewConfigFile, crewStateFile, readCrewConfig, readCrewState } from "./state.ts"
import { resolveProjectRoot } from "./store.ts"

interface CrewToolInput {
  action?: string
  role?: string
  task?: string
}

const TOOL_DESCRIPTION = [
  "Delegate work to a Forge Crew role agent or inspect Crew state.",
  'Action "delegate" runs `task` in a child session with the chosen role agent and returns its report synchronously. Roles: pm (office hours / product), architect (plan review), designer (design review), reviewer (adversarial code review), qa (testing), shipper (ship audit / retro).',
  'Action "status" shows guard/freeze state for this session and the available roles.',
  "Use it when the user asks for a role review (product pushback, engineering plan, design review, code review, QA, readiness to ship). Roles are advisory: they do not edit files, ask the user questions, or spawn subagents.",
].join(" ")

export default Plugin.define({
  id: "opencode-forge-crew",
  async setup(ctx) {
    const directory = ctx.location.directory
    const root = resolveProjectRoot(directory)
    const configFile = crewConfigFile(directory)
    const stateFile = crewStateFile(directory)

    const agents = await ctx.agent.transform((editor) => {
      for (const role of ROLES) {
        editor.update(role.agentID, (agent) => {
          agent.description = role.description
          agent.mode = "subagent"
          agent.system = role.system
          const denies = [
            { action: "edit", resource: "*", effect: "deny" as const },
            { action: "subagent", resource: "*", effect: "deny" as const },
            { action: "question", resource: "*", effect: "deny" as const },
          ]
          const existing = agent.permissions.filter(
            (rule) => !denies.some((deny) => deny.action === rule.action && deny.resource === rule.resource),
          )
          agent.permissions = [...existing, ...denies]
        })
      }
    })

    const tools = await ctx.tool.transform((editor) => {
      editor.add({
        name: "forge_crew",
        description: TOOL_DESCRIPTION,
        input: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["delegate", "status"],
              description: '"delegate" runs a role in a child session; "status" shows Crew state.',
            },
            role: {
              type: "string",
              description: 'Role for "delegate": pm, architect, designer, reviewer, qa, or shipper (also accepts forge-* ids).',
            },
            task: {
              type: "string",
              description: 'Task, question or context for the role (required for "delegate").',
            },
          },
          required: ["action"],
          additionalProperties: false,
        },
        execute: async (raw, toolCtx) => {
          const input = (raw ?? {}) as CrewToolInput
          const sessionID = String(toolCtx.sessionID)
          if (input.action === "status") {
            const [config, state] = await Promise.all([readCrewConfig(configFile), readCrewState(stateFile)])
            return { content: formatCrewStatus(config, state, sessionID, root) }
          }
          if (input.action === "delegate") {
            const role = roleByKey(input.role)
            if (!role) {
              return {
                content: `Error: unknown role "${String(input.role ?? "")}". Use one of: ${ROLES.map((item) => item.id).join(", ")}.`,
              }
            }
            const task = input.task?.trim()
            if (!task) return { content: 'Error: "task" is required for action "delegate".' }
            const result = await runRole(ctx, { parentSessionID: sessionID, role, task })
            if (!result.ok) {
              return {
                content: `Error: ${role.title} (${role.agentID}) failed: ${result.error}${result.childSessionID ? ` (child session ${result.childSessionID})` : ""}`,
              }
            }
            return {
              content: `Report from ${role.title} (${role.agentID}, child session ${result.childSessionID ?? "n/a"}):\n\n${capReport(result.text)}`,
            }
          }
          return { content: `Error: unknown action "${String(input.action ?? "")}". Use "delegate" or "status".` }
        },
      })
    })

    const permissionHook = await ctx.permission.hook("evaluate", async (event) => {
      try {
        const [config, state] = await Promise.all([readCrewConfig(configFile), readCrewState(stateFile)])
        const freeze = getFreeze(state, String(event.sessionID))
        const decision = evaluatePermission(
          {
            action: event.action,
            resources: event.resources,
            effect: event.effect,
            ...(event.message !== undefined ? { message: event.message } : {}),
          },
          { root, config, ...(freeze ? { freeze } : {}) },
        )
        if (!decision) return
        event.effect = decision.effect
        if (decision.message !== undefined) event.message = decision.message
      } catch (error) {
        console.error("[forge-crew] permission evaluate hook failed:", error)
      }
    })

    const contextHook = await ctx.session.hook("context", async (event) => {
      try {
        const state = await readCrewState(stateFile)
        const freeze = getFreeze(state, String(event.sessionID))
        if (!freeze) return
        event.system.push({
          type: "text",
          text: [
            "## Forge Crew freeze",
            `File edits in this session are restricted to ${freeze.boundary === "." ? "the project root" : freeze.boundary}. Do not try to edit files outside this boundary; if the user asks to edit elsewhere, tell them to run /crew-unfreeze first.`,
          ].join("\n"),
        })
      } catch (error) {
        console.error("[forge-crew] context hook failed:", error)
      }
    })

    return async () => {
      await agents.dispose()
      await tools.dispose()
      await permissionHook.dispose()
      await contextHook.dispose()
    }
  },
})
