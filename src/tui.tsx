import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Show, createSignal } from "solid-js"
import { Plugin } from "@opencode/plugin/tui"
import {
  formatCrewStatus,
  formatShipReceipt,
  inferVerdict,
  truncateText,
  type ShipReceipt,
} from "./crew.ts"
import {
  clearFreeze,
  DEFAULT_CREW_CONFIG,
  getFreeze,
  parseCrewConfig,
  parseCrewState,
  resolveBoundary,
  setFreeze,
  type CrewConfig,
  type CrewState,
} from "./guard.ts"
import { ROLES, type CrewRoleId, type RoleDefinition } from "./roles.ts"
import {
  appendShipLog,
  crewConfigFile,
  crewStateFile,
  gitSnapshot,
  readCrewConfig,
  readCrewState,
  shipLogFile,
  writeCrewState,
} from "./state.ts"
import { ROLE_USAGE, buildRetroTask, buildRoleTask } from "./tasks.ts"
import { assistantTextFromMessages } from "./transcript.ts"
import { forgeDir, resolveProjectRoot } from "./store.ts"

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

export default Plugin.define({
  id: "forge.crew",
  async setup(context) {
    const directory = context.location?.directory ?? context.data.location.default().directory
    const root = resolveProjectRoot(directory)
    const configFile = crewConfigFile(directory)
    const stateFile = crewStateFile(directory)
    const shipFile = shipLogFile(directory)
    const reportsDir = join(forgeDir(directory), "crew", "reports")

    const [config, setConfig] = createSignal<CrewConfig>(parseCrewConfig(undefined) ?? DEFAULT_CREW_CONFIG)
    const [state, setState] = createSignal<CrewState>(parseCrewState(undefined))

    const currentSession = (): string | undefined => {
      const route = context.ui.router.current()
      return route.type === "session" ? route.sessionID : undefined
    }

    let lastFreezeBySession: Record<string, string | undefined> = {}

    const refresh = async (announce = false) => {
      try {
        const [nextConfig, nextState] = await Promise.all([readCrewConfig(configFile), readCrewState(stateFile)])
        setConfig(nextConfig)
        setState(nextState)
        const sessionID = currentSession()
        if (sessionID) {
          const boundary = getFreeze(nextState, sessionID)?.boundary
          if (announce && lastFreezeBySession[sessionID] !== undefined && boundary !== lastFreezeBySession[sessionID]) {
            if (boundary === undefined) {
              context.ui.toast.show({ title: "Forge Crew", message: "Edit freeze removed.", variant: "info" })
            } else {
              context.ui.toast.show({
                title: "Forge Crew",
                message: `Edits frozen to ${boundary === "." ? "project root" : boundary}`,
                variant: "success",
              })
            }
          }
          for (const id of Object.keys(lastFreezeBySession)) {
            if (!getFreeze(nextState, id)) delete lastFreezeBySession[id]
          }
          if (boundary !== undefined) lastFreezeBySession[sessionID] = boundary
          else delete lastFreezeBySession[sessionID]
        }
      } catch {
        // Keep the last known state; the next poll retries.
      }
    }
    await refresh(false)
    const timer = setInterval(() => void refresh(true), 1500)

    const saveReport = async (role: RoleDefinition, report: string, extra: string): Promise<string> => {
      await mkdir(reportsDir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, "-")
      const file = join(reportsDir, `${role.id}-${stamp}.md`)
      await writeFile(file, `# ${role.title} (${role.agentID})\n\n${report}${extra}\n`, "utf8")
      return file
    }

    const showReport = (title: string, report: string, file: string) => {
      const ReportView = () => (
        <box flexDirection="column" gap={1} padding={1} flexGrow={1}>
          <text fg={context.theme.text.feedback.info.base}>{title}</text>
          <scrollbox flexGrow={1} scrollY={true}>
            <text fg={context.theme.text.base}>{report}</text>
          </scrollbox>
          <text fg={context.theme.text.faint}>Saved: {file} · Esc to close</text>
        </box>
      )
      context.ui.dialog.show(() => <ReportView />)
      context.ui.dialog.set({ size: "xlarge", centered: true })
    }

    const requireInput = async (input: string | undefined, title: string, placeholder: string): Promise<string | undefined> => {
      if (input?.trim()) return input.trim()
      const value = await context.ui.dialog.prompt({
        title,
        description: "What should the crew look at?",
        placeholder,
      })
      if (value === undefined) return undefined
      return value.trim() || undefined
    }

    const runRoleTask = async (
      roleID: CrewRoleId,
      task: string,
      options: { saveShip?: boolean } = {},
    ): Promise<void> => {
      const role = ROLES.find((item) => item.id === roleID)!
      const sessionID = currentSession()
      if (!sessionID) {
        context.ui.toast.show({ title: "Forge Crew", message: "Open a session first.", variant: "warning" })
        return
      }
      context.ui.toast.show({
        title: "Forge Crew",
        message: `${role.title} is working…`,
        variant: "info",
        duration: 2500,
      })

      let roleSessionID: string | undefined
      try {
        const parent = await context.client.session.get({ sessionID })
        const model = parent.model
          ? {
              providerID: parent.model.providerID,
              id: parent.model.id,
              ...(parent.model.variant ? { variant: parent.model.variant } : {}),
            }
          : undefined
        const child = await context.client.session.create({
          title: truncateText(`${role.title}: ${task}`, 80),
          agent: role.agentID,
          ...(model ? { model } : {}),
        })
        roleSessionID = child.id
        await context.client.session.prompt({ sessionID: child.id, text: task })

        const deadline = Date.now() + 600_000
        let report = ""
        while (Date.now() < deadline) {
          try {
            await context.client.session.wait({ sessionID: child.id })
          } catch {
            // wait is experimental; polling below still works
          }
          await sleep(120)
          const messages = await context.client.session.context({ sessionID: child.id })
          const text = assistantTextFromMessages(messages)
          if (text) {
            try {
              await context.client.session.wait({ sessionID: child.id })
            } catch {
              // ignore
            }
            await sleep(80)
            const finalMessages = await context.client.session.context({ sessionID: child.id })
            report = assistantTextFromMessages(finalMessages) || text
            break
          }
          const info = await context.client.session.get({ sessionID: child.id })
          if (info.outcome === "failed" || info.outcome === "interrupted") {
            throw new Error(`Role ${role.agentID} ${info.outcome === "failed" ? "failed" : "was interrupted"} before producing a report.`)
          }
          await sleep(220)
        }
        if (!report) throw new Error(`Timed out waiting for ${role.agentID} to produce a report.`)

        let extra = ""
        if (role.id === "shipper" && options.saveShip) {
          const git = gitSnapshot(root)
          const receipt: ShipReceipt = {
            sessionID,
            at: Date.now(),
            ...(git.head ? { head: git.head } : {}),
            changedFiles: git.changedFiles,
            verdict: inferVerdict(report),
            report,
          }
          await appendShipLog(shipFile, receipt)
          extra = `\n\n---\nShip receipt: ${formatShipReceipt(receipt)}`
        }

        const file = await saveReport(role, report, extra)
        showReport(`${role.title} (${role.agentID})`, `${report}${extra}`, file)
        try {
          await context.client.session.remove({ sessionID: child.id })
        } catch {
          // Leaving the role session around is harmless if removal fails.
        }
      } catch (error) {
        if (roleSessionID) {
          try {
            await context.client.session.remove({ sessionID: roleSessionID })
          } catch {
            // ignore cleanup failure
          }
        }
        await context.ui.dialog.alert({
          title: `Forge Crew — ${role.title}`,
          message: `Failed: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }

    const runRoleCommand = async (roleID: CrewRoleId, input: string | undefined, options: { saveShip?: boolean } = {}) => {
      const role = ROLES.find((item) => item.id === roleID)!
      const needsInput = roleID === "pm" || roleID === "architect" || roleID === "designer"
      let text = input ?? ""
      if (needsInput) {
        const value = await requireInput(input, `Forge Crew: ${role.title}`, "Describe the idea, task or screen to review")
        if (value === undefined) {
          if (!input?.trim()) return
          await context.ui.dialog.alert({
            title: "Forge Crew",
            message: `Usage: ${ROLE_USAGE[roleID]}`,
          })
          return
        }
        text = value
      }
      const task = roleID === "shipper" && !options.saveShip ? buildRetroTask(text) : buildRoleTask(roleID, text)
      if (!task) {
        await context.ui.dialog.alert({ title: "Forge Crew", message: `Usage: ${ROLE_USAGE[roleID]}` })
        return
      }
      await runRoleTask(roleID, task, options)
    }

    const freezeEdits = async (input?: string) => {
      const sessionID = currentSession()
      if (!sessionID) {
        context.ui.toast.show({ title: "Forge Crew", message: "Open a session first.", variant: "warning" })
        return
      }
      let boundaryInput = input?.trim()
      if (!boundaryInput) {
        const value = await context.ui.dialog.prompt({
          title: "Forge Crew: freeze edits",
          description: "Restrict edits in this session to a directory inside the project (relative path, or . for the project root)",
          placeholder: "src/components",
          value: ".",
        })
        if (value === undefined) return
        boundaryInput = value.trim() || "."
      }
      const boundary = resolveBoundary(root, boundaryInput)
      if (!boundary.ok || !boundary.boundary) {
        context.ui.toast.show({
          title: "Forge Crew",
          message: boundary.error ?? "Invalid boundary",
          variant: "warning",
        })
        return
      }
      const latest = await readCrewState(stateFile)
      await writeCrewState(stateFile, setFreeze(latest, sessionID, boundary.boundary))
      lastFreezeBySession[sessionID] = boundary.boundary
      await refresh(false)
      context.ui.toast.show({
        title: "Forge Crew",
        message: `Edits frozen to ${boundary.boundary === "." ? "project root" : boundary.boundary}`,
        variant: "success",
      })
    }

    const unfreezeEdits = async () => {
      const sessionID = currentSession()
      if (!sessionID) {
        context.ui.toast.show({ title: "Forge Crew", message: "Open a session first.", variant: "warning" })
        return
      }
      const latest = await readCrewState(stateFile)
      await writeCrewState(stateFile, clearFreeze(latest, sessionID))
      delete lastFreezeBySession[sessionID]
      await refresh(false)
      context.ui.toast.show({ title: "Forge Crew", message: "Edit freeze removed.", variant: "info" })
    }

    const showStatus = async () => {
      const sessionID = currentSession()
      if (!sessionID) {
        context.ui.toast.show({ title: "Forge Crew", message: "Open a session first.", variant: "warning" })
        return
      }
      await refresh(false)
      await context.ui.dialog.alert({
        title: "Forge Crew",
        message: formatCrewStatus(config(), state(), sessionID, root),
      })
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "forge-crew.office-hours",
          title: "Forge Crew: office hours (product review)",
          description: "Challenge the framing of an idea with forge-pm",
          group: "Forge",
          palette: true,
          slash: { name: "crew-office-hours", arguments: true },
          run: (input) => runRoleCommand("pm", input),
        },
        {
          id: "forge-crew.plan",
          title: "Forge Crew: engineering plan review",
          description: "Plan summary, criteria, steps and test plan with forge-architect",
          group: "Forge",
          palette: true,
          slash: { name: "crew-plan", arguments: true },
          run: (input) => runRoleCommand("architect", input),
        },
        {
          id: "forge-crew.design",
          title: "Forge Crew: design review",
          description: "UI/UX, states and accessibility review with forge-designer",
          group: "Forge",
          palette: true,
          slash: { name: "crew-design", arguments: true },
          run: (input) => runRoleCommand("designer", input),
        },
        {
          id: "forge-crew.review",
          title: "Forge Crew: code review of the current diff",
          description: "Adversarial code review with forge-reviewer",
          group: "Forge",
          palette: true,
          slash: { name: "crew-review", arguments: true },
          run: (input) => runRoleCommand("reviewer", input),
        },
        {
          id: "forge-crew.qa",
          title: "Forge Crew: QA pass",
          description: "Test matrix, checks and bug report with forge-qa",
          group: "Forge",
          palette: true,
          slash: { name: "crew-qa", arguments: true },
          run: (input) => runRoleCommand("qa", input),
        },
        {
          id: "forge-crew.ship",
          title: "Forge Crew: ship audit",
          description: "Readiness audit with forge-shipper; saves a ship receipt",
          group: "Forge",
          palette: true,
          slash: { name: "crew-ship", arguments: true },
          run: (input) => runRoleCommand("shipper", input, { saveShip: true }),
        },
        {
          id: "forge-crew.retro",
          title: "Forge Crew: retro",
          description: "Engineering retrospective with forge-shipper",
          group: "Forge",
          palette: true,
          slash: { name: "crew-retro", arguments: true },
          run: (input) => runRoleCommand("shipper", input, { saveShip: false }),
        },
        {
          id: "forge-crew.status",
          title: "Forge Crew: show guard and freeze status",
          description: "Show active guard mode, freeze boundary and available roles for this session",
          group: "Forge",
          palette: true,
          run: () => showStatus(),
        },
        {
          id: "forge-crew.freeze",
          title: "Forge Crew: freeze edits",
          description: "Restrict edit/write/patch in this session to a directory",
          group: "Forge",
          palette: true,
          slash: { name: "crew-freeze", arguments: true },
          run: (input) => freezeEdits(input),
        },
        {
          id: "forge-crew.unfreeze",
          title: "Forge Crew: unfreeze edits",
          description: "Remove the edit boundary for this session",
          group: "Forge",
          palette: true,
          slash: { name: "crew-unfreeze" },
          run: () => unfreezeEdits(),
        },
      ],
    }))

    const removeSlot = context.ui.slot({
      append: "prompt.footer.status",
      render: (props) => {
        const label = () => {
          const sessionID = props.sessionID
          if (!sessionID) return undefined
          const freeze = getFreeze(state(), sessionID)
          if (!freeze) return undefined
          return freeze.boundary === "." ? "project root" : freeze.boundary
        }
        return (
          <Show when={label()}>
            {(value) => <text fg={context.theme.text.feedback.warning.base}>crew: frozen {value()}</text>}
          </Show>
        )
      },
    })

    return () => {
      clearInterval(timer)
      removeSlot()
    }
  },
})
