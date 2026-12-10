# Lifecycle hooks

Moby can run commands you configure at fixed points in a turn. Each hook gets a JSON payload on stdin and can answer on stdout — inject context, or block the thing about to happen. The contract is Claude Code's, so a hook script written for Claude Code works here unchanged, and vice versa.

Decision record: [ADR 0018](../architecture/decisions/0018-lifecycle-hooks.md). Design: [docs/plans/lifecycle-hooks.md](../plans/lifecycle-hooks.md).

## Configure

In your **user** settings (`moby.hooks`). Hooks declared in a workspace's `.vscode/settings.json` are ignored, with a warning in `Moby: Show Logs` — a repo you clone must not be able to run a command on your machine.

```jsonc
"moby.hooks": {
  "SessionStart":     [ { "command": "~/bin/orient.sh" } ],
  "UserPromptSubmit": [ { "command": "captainHook mail digest --role me", "timeoutMs": 2000 } ],
  "PreToolUse": [
    { "command": "~/bin/deploy-guard.sh", "matcher": "^run_shell$", "onFailure": "deny" }
  ],
  "Stop":             [ { "command": "~/bin/pulse.sh", "enabled": false } ]
}
```

| Field | Meaning |
| --- | --- |
| `command` | Shell command line (runs through your shell, like Claude Code). Required. |
| `matcher` | Regex tested against `tool_name`. `PreToolUse` / `PostToolUse` only; omit to match every tool. |
| `timeoutMs` | Kill after this long and treat as a no-op. Default 10000, max 60000. |
| `onFailure` | `allow` (default) or `deny`. `deny` turns a failure into a block — legal only on `UserPromptSubmit` / `PreToolUse`. |
| `env`, `cwd` | Extra environment / working directory. `cwd` defaults to the workspace root. |
| `enabled` | `false` keeps the entry without running it. |

Changes take effect on the next event — no reload.

## Events

| Event | When | Waits? | Can |
| --- | --- | --- | --- |
| `SessionStart` | activation (`source: startup`), new chat (`new`), history restore (`resume`) | no | inject (lands on the session's first turn if the hook answers before you send) |
| `UserPromptSubmit` | after you send, before anything is recorded | **yes** | inject, block |
| `PreToolUse` | before a tool runs (built-in, MCP, web search) | **yes** | deny, inject |
| `PostToolUse` | after a tool returns | yes | inject (appended to the result) |
| `Stop` | after a turn completes normally | no | observe |
| `SessionEnd` | window close | no | observe |

Not covered: the R1 `<shell>` path (command approval gates it), edit apply/accept, model switch.

## Payload (stdin)

```json
{ "hook_event_name": "PreToolUse", "session_id": "…", "cwd": "/path/to/workspace",
  "harness": "moby", "model": "deepseek-v4-flash", "turn_id": "…",
  "tool_name": "run_shell", "tool_input": { "command": "git push" } }
```

Per event: `source` (SessionStart), `prompt` (UserPromptSubmit), `tool_name` + `tool_input` (Pre/PostToolUse), `tool_response` (PostToolUse, capped at 32KB), `stop_hook_active` (Stop, always `false`).

## Answer (exit code + stdout)

- **exit 0**, empty stdout — nothing.
- **exit 0**, JSON on stdout:
  - `{"hookSpecificOutput":{"additionalContext":"…"}}` — inject.
  - `{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"…"}}` — deny (`ask` counts as deny; Moby has no per-tool prompt).
  - `{"decision":"block","reason":"…"}` — block.
  - captAInHook's `{"event":"…","effect":{"kind":"inject|decide|noop",…}}` is accepted too.
- **exit 2** — block; stderr is the reason.
- anything else — the hook failed. Logged as a warning; ignored unless `onFailure: "deny"`.

Where an inject goes: `SessionStart` and `UserPromptSubmit` text is appended to that turn's system prompt under `--- HOOK CONTEXT ---`; `Pre`/`PostToolUse` text is appended to the tool result under the same marker. A block on `UserPromptSubmit` shows `*[Blocked by hook: reason]*` in the chat and records nothing; a deny on `PreToolUse` gives the model `Error: Tool call blocked by hook — reason`.

## Debugging

`Moby: Show Logs` has one `[Hooks]` line per run (`exit`, duration, effect) and a warning per failure. Each run is also a `hook.execute` trace span in the exported logs.

## With captAInHook

Drop a harness spec at `~/.captainHook/harnesses/moby.json` (the `claude-code` one with `"name": "moby"` and the events above) and point every event at the shim:

```json
"PreToolUse": [ { "command": "~/.captainHook/bin/captainShim hook pre-tool-use --harness moby" } ]
```

Handlers that key on Claude's tool names (`"tool_name":"Bash"`) need Moby's (`run_shell`, `edit_file`, `mcp__<server>__<tool>`…) — the payload is passed through verbatim.
