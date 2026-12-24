# opencode-forge-crew

A role-based workflow plugin for [OpenCode](https://opencode.ai) v2, inspired by gstack-style engineering roles but built as a native OpenCode plugin and wired into the Forge suite. It gives you a small crew of advisory subagents, `/crew-*` commands that delegate work to them, and **enforced** safety rails: a destructive shell-command guard and a per-session edit freeze.

Part of the **Forge** family:

- [`opencode-forge-lessons`](https://github.com/ImbaNagibator/opencode-forge-lessons) — project lessons learned from corrections
- [`opencode-forge-contract`](https://github.com/ImbaNagibator/opencode-forge-contract) — spec-locked acceptance criteria
- [`opencode-forge-pilot`](https://github.com/ImbaNagibator/opencode-forge-pilot) — live session supervision panel
- [`opencode-forge-graph`](https://github.com/ImbaNagibator/opencode-forge-graph) — local TS/JS code graph for impact, callers and traces
- [`opencode-forge-verify`](https://github.com/ImbaNagibator/opencode-forge-verify) — runs verification commands and records evidence on contract criteria
- [`opencode-forge-method`](https://github.com/ImbaNagibator/opencode-forge-method) — skill pack (brainstorm, plan, TDD, debug, review, finish, handoff, UI accessibility)
- [`opencode-forge-crew`](https://github.com/ImbaNagibator/opencode-forge-crew) — role subagents, `/crew-*` commands, enforced guard and edit freeze (this repo)

Crew works on its own; when the other Forge plugins are installed, its role agents inherit them (for example, `forge-shipper` can read Forge Contract and Verify state) and the workflow is tighter.

## Roles (subagents)

The plugin registers six `mode: "subagent"` agents via `ctx.agent.transform`. All of them deny the `edit` and `subagent` permissions: they analyse and report, the primary agent applies fixes. Each replies in the user's language.

| Agent | Role | What it does |
|---|---|---|
| `forge-pm` | Office hours (product) | Challenges the framing, names the real user/job, compares 2–3 options, recommends one, lists non-goals and success signals |
| `forge-architect` | Engineering plan review | Plan summary, verifiable acceptance criteria, ordered steps with files/symbols, data flow, edge cases, test plan, risks |
| `forge-designer` | Design review | Scores 0–10 on hierarchy, interaction states, accessibility, consistency; concrete fixes; calls out AI-slop patterns |
| `forge-reviewer` | Code review | Reads the actual diff and relevant callers/tests; findings ordered Blocker → Nit with `file:line`, why it matters, suggested fix |
| `forge-qa` | QA | Focused test matrix for UI/API/CLI, real checks when tooling is available, expected vs actual, evidence, regression test suggestions |
| `forge-shipper` | Ship & retro | Audits readiness using Contract/Verify evidence, diff scope and docs; returns `SHIP` / `NO-SHIP`, blockers, evidence table; retro mode summarises what slowed delivery and lessons |

You can also use the agents as ordinary OpenCode subagents; model overrides follow normal OpenCode agent configuration.

## Commands and tool

TUI slash commands (also available in the command palette under **Forge**):

| Command | Behaviour |
|---|---|
| `/crew-office-hours <idea>` | Runs `forge-pm`; prompts for input if used from the palette without arguments |
| `/crew-plan <task or spec>` | Runs `forge-architect` |
| `/crew-design <screen or notes>` | Runs `forge-designer` |
| `/crew-review [notes]` | Runs `forge-reviewer` on the current working-tree diff |
| `/crew-qa [target or notes]` | Runs `forge-qa` |
| `/crew-ship [notes]` | Runs `forge-shipper` and, when it finishes, appends a ship receipt |
| `/crew-retro [notes]` | Runs `forge-shipper` in retrospective mode |
| `/crew-freeze [dir]` | Restricts `edit`/`write`/`patch` in this session to `<dir>` (default: project root; prompts when used from the palette) |
| `/crew-unfreeze` | Removes the edit freeze for this session |

Commands are implemented in the **TUI part** using the OpenCode client (`session.create/prompt/wait/context`):

1. `/crew-*` shows a toast, creates a temporary role session with the matching agent and the parent session's model, sends it the task, and waits for completion.
2. When the role finishes, the report opens in a scrollable dialog (`Esc` closes it) and is saved as Markdown to `.opencode/forge/crew/reports/<role>-<timestamp>.md`.
3. The temporary role session is removed. If the role fails or times out, an error dialog is shown instead.
4. Role agents cannot edit files, ask the user questions, or spawn subagents — they state assumptions and report findings. Shell commands run by a role still go through the normal OpenCode permissions and the Crew guard.

Because commands live in the TUI, they are not available in headless `opencode run`; use the tool below there.

Tool `forge_crew` (server, works everywhere):

- `action: "delegate"`, `role` (`pm`, `architect`, `designer`, `reviewer`, `qa`, `shipper`, also accepts `forge-*` ids), `task` — runs the role in a child session and returns its report synchronously as the tool result. The child session inherits the parent session's model unless the role agent has its own model configured.
- `action: "status"` — shows guard/freeze state for the session and available roles.

## Enforced guard

Configure via `.opencode/forge/crew.json` (optional; defaults below):

```jsonc
{
  "version": 1,
  "guard": {
    "mode": "ask",                       // "ask" | "deny" | "off"
    "extraAsk": ["terraform apply*"],
    "extraDeny": ["kubectl delete namespace *"],
    "allow": ["rm -rf ./dist", "rm -rf build"]
  }
}
```

Patterns are case-insensitive globs matched against the whole command (`*` any run, `?` one character); whitespace is collapsed. Matching also tries the command with a leading `sudo [-flags]` stripped.

**Built-in deny (catastrophic):** `rm -rf /`, `rm -rf /*`, `rm -rf ~`, `rm -rf .` (and `-fr`, `$HOME`, `./*` variants), `mkfs*`, `dd if=* of=/dev/*`, `:(){*` (fork bomb), `> /dev/sd*`, `> /dev/disk*`.

**Built-in ask:** recursive delete (`rm -r*`, `rm -fr*`, `rm --recursive*`), `git push --force*`, `git push -f*`, force flags after the remote, `git reset --hard*`, `git clean -*f*`, `chmod -R 777*`, `chmod 777*`, any `sudo *`, `curl|wget … | sh|bash|zsh`, package publishing (`npm|pnpm|yarn|cargo publish*`), `DROP TABLE` / `TRUNCATE TABLE`, writes to `.env*` (`> .env*`, `>> .env*`, `tee .env*`).

Enforced through OpenCode's `permission.hook("evaluate")` (v2.6.x):

- `mode: "ask"` — a matching `allow` decision is escalated to `ask` with an explanatory message; a catastrophic match is always `deny`.
- `mode: "deny"` — ask-tier matches are escalated to `deny` as well.
- `mode: "off"` — our guard adds nothing.
- `extraDeny`/`extraAsk` extend the built-in lists; `allow` exempts commands from our built-in/extra rules.
- An explicit `deny` from the user's own permission rules is final: OpenCode does not call the hook for it, and the hook never downgrades `deny`.
- Guard also applies to shell checks made by other tools through `ctx.permission.assert` (for example, `forge_verify` runs), since those use the `shell` action.

## Freeze (edit boundary)

- `/crew-freeze` (project root) or `/crew-freeze src/components` stores `{ boundary, setAt }` per session in `.opencode/forge/crew-state.json`. The boundary must be an existing directory inside the project root.
- In `permission.hook("evaluate")`, `edit` events (the action behind edit/write/patch) with any resource outside the boundary become `deny` with a message naming the blocked path. Paths are resolved against the project root; absolute resources are supported.
- While frozen, a `context` hook adds a short system note telling the model about the active boundary.
- `/crew-unfreeze` removes it. Freeze is per-session; child role sessions cannot edit anyway because their agents deny `edit`.
- **Honest limit:** the freeze covers the `edit` permission action. It does not sandbox shell commands — a shell command can write files outside the boundary unless your OpenCode permissions block it or the guard catches it. Combine freeze with `shell` permissions for a hard boundary.

## TUI

- While a freeze is active for the current session, the prompt footer shows `crew: frozen <boundary>`.
- Command palette (group **Forge**): **Forge Crew: show guard and freeze status**, **Forge Crew: freeze edits** (prompt for a directory), **Forge Crew: unfreeze edits**. These write the same state file the server hook reads, so changes apply immediately.

## State files

```text
<project>/.opencode/forge/crew.json          # optional guard config
<project>/.opencode/forge/crew-state.json    # per-session freeze
<project>/.opencode/forge/crew/ship.json     # last 10 ship receipts
<project>/.opencode/forge/crew/reports/      # Markdown reports from /crew-* role commands
```

The project root is the nearest ancestor containing `.git` or `.opencode` (falling back to the current directory). Writes are atomic (temp file + rename). `crew-state.json`, `ship.json` and `graph.json` are runtime state — add them to `.gitignore`.

Ship receipt entry:

```jsonc
{
  "sessionID": "ses_...",
  "at": 1766400000000,
  "head": "abc1234",          // optional (git HEAD when running /crew-ship)
  "changedFiles": 3,          // optional git status count
  "verdict": "SHIP",          // SHIP | NO-SHIP | UNKNOWN inferred from the report
  "report": "<full forge-shipper report>"
}
```

## Install

The packages are not published to npm yet. Clone and point OpenCode at the package directory:

```bash
git clone https://github.com/ImbaNagibator/opencode-forge-crew.git ~/src/opencode-forge-crew
cd ~/src/opencode-forge-crew
npm install
```

Add the absolute path to `opencode.json` (or `opencode.jsonc`) — global (`~/.config/opencode/opencode.json`) or project-local:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/Users/you/src/opencode-forge-crew"
  ]
}
```

Add the other Forge plugin paths as well for the full integration. Config reloads live; no restart is needed.

For local development you can symlink the repo into `.opencode/plugins/`.

## Limits and notes

- Crew is **inspired by gstack ideas**, not a port: no gstack prompts or code are vendored. It has no browser driver, no PR creation, no second-model review panel, and no deploy/land steps in v0.1.
- Roles are advisory subagents with `edit` denied; a role cannot apply fixes itself. Use the main agent after reading the report.
- Child role sessions start fresh: they do not see the parent conversation history. Pass the task/spec/notes explicitly in the command argument (or as `task` in `forge_crew`). `/crew-review`, `/crew-qa`, `/crew-ship` inspect the repository/git state themselves.
- Role runs use `session.wait` (marked experimental in the plugin API) plus polling; a run that produces no report within 10 minutes fails with a timeout dialog.
- Reports are written to `.opencode/forge/crew/reports/`; `ship.json` receipts are written only by `/crew-ship` in the TUI, not by headless `forge_crew` delegation.
- Role agents inherit the parent session's model; the `forge_crew` tool respects an explicitly configured model on the role agent, while TUI commands always pass the parent session model.
- Guard patterns are heuristics on command text, not a sandbox: obfuscated commands, scripts executed indirectly, or custom binaries are not inspected. They complement, not replace, OpenCode shell permissions and OS-level sandboxing.
- Freeze only covers edit-type permissions (see above).
- State is file-based; TUI and server are expected to share the project directory (remote servers are not supported yet).

## Development

```bash
npm install
npm run typecheck
npm test
```

- `src/roles.ts` — role definitions (pure data: prompts, descriptions).
- `src/guard.ts` — pure guard/freeze logic (config parsing, glob matching, built-in rules, permission evaluation, boundaries, crew state).
- `src/crew.ts` — ship receipts, report caps, status formatting.
- `src/tasks.ts` — prompts for role commands and usage strings.
- `src/transcript.ts` — assistant text extraction from a session transcript.
- `src/state.ts` — crew config/state/ship files and git snapshot.
- `src/delegate.ts` — server-side role runner for the `forge_crew` tool.
- `src/index.ts` — server part (agents, `forge_crew` tool, permission hook, context hook).
- `src/tui.tsx` — `/crew-*` commands, report dialog, freeze footer indicator and palette commands.
- `test/guard.test.ts`, `test/crew.test.ts` — unit tests.

## License

MIT
