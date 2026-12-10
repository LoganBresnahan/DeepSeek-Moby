# Lifecycle event hooks

**Status:** design accepted 2026-08-25; code-complete. **Parked 2026-12-10, never released** — the project froze after 0.9.2 and this work lives only on the `feat/lifecycle-hooks` branch. To resume: rebase onto main, re-run the gates, then walk M51. Decision record: [ADR 0018](../architecture/decisions/0018-lifecycle-hooks.md).

User-configured commands that run at fixed points in a turn — the same idea as
Claude Code's hooks, and deliberately the same wire contract, so a hook written
for one host works in the other. First consumer and test rig: captAInHook
(`/home/oof/captAInHook`), a running daemon whose ingress is exactly
"spawn `captainShim hook <event>`, JSON on stdin, one JSON object on stdout".

## Why this shape

Three facts from the pre-design survey decide most of it:

1. **captAInHook's only ingress is process + stdin.** Its socket name is a hash
   over .NET assembly MVIDs (not computable from TypeScript) and its HTTP API
   refuses mail/hook ingress by design ("observation is not delivery"). So a
   hook *is* a spawned command. Anything fancier would be Moby-only and
   untestable against the daemon.
2. **Moby already has the event stream.** `RequestOrchestrator` publishes
   `onStartResponse / onEndResponse / onToolCall* / onSessionCreated / …`, and
   [`wireStructuralRecorder()`](../../src/providers/requestOrchestrator.ts#L557)
   is a working reference consumer. The one thing an emitter subscriber cannot
   do is *block*: a `PreToolUse` deny has to live inside
   [`dispatchToolCall`](../../src/providers/requestOrchestrator.ts#L3096), the
   only layer that holds the `AbortSignal` and returns the model-facing result.
3. **The security precedent is `moby.mcpServers`** ([ADR 0016](../architecture/decisions/0016-mcp-client-integration.md) d2):
   window scope, read via `inspect().globalValue` only, never the merged view,
   because a cloned repo's `.vscode/settings.json` must not be able to register
   a command that runs on folder-open. The argument is *stronger* for hooks —
   a `SessionStart` hook runs with no model and no user action in the loop.

## The contract

### Setting

```jsonc
"moby.hooks": {
  "PreToolUse": [
    { "command": "/home/oof/.captainHook/bin/captainShim hook pre-tool-use --harness moby",
      "matcher": "run_shell|mcp__.*",     // optional regex on tool_name (Pre/PostToolUse only)
      "timeoutMs": 10000 }                // optional, default 10000, cap 60000
  ],
  "SessionStart": [ { "command": "…" } ]
}
```

Per entry: `command` (a shell string — run through the platform shell, like
Claude Code), `matcher?`, `timeoutMs?`, `onFailure?` (`allow` | `deny`, default
`allow`), `env?`, `cwd?`, `enabled?`. Validation collects errors and skips bad
entries, never throws.

**The security consideration, stated plainly.** VS Code merges user,
workspace, and folder settings, so a plain `get('hooks')` would let a cloned
repo's `.vscode/settings.json` register a command that runs on folder-open
with no model and no click in the loop. `moby.hooks` is therefore read from
**user scope only** (`inspect().globalValue`), and workspace-scope entries are
ignored with a log warning (`ignoredNonGlobalScope`). This is the identical
boundary `moby.mcpServers` draws (ADR 0016 d2) and it is the *whole* of the
trust model: the user typed it, so it runs with the user's permissions — no
sandbox, no allowlist, no approval prompt.

### Events (v1) — Claude Code's names, on purpose

| Event | Fires | Effects honoured |
| --- | --- | --- |
| `SessionStart` | activation (`source: startup`), new chat (`new`), history restore (`resume`) | inject |
| `UserPromptSubmit` | after the session exists, **before** the user message is recorded | inject, block |
| `PreToolUse` | inside `dispatchToolCall`, before the tool runs (native, MCP, web_search) | deny, inject |
| `PostToolUse` | inside `dispatchToolCall`, after the result | inject |
| `Stop` | after a turn completes normally (not on user interrupt / error) | *observe only* |
| `SessionEnd` | `deactivate()` | *observe only* |

Not covered in v1: the R1 `<shell>` path (it is not a tool call; command
approval already gates it), edit apply/accept, model switch. Revisit triggers
below.

### Payload (stdin, one JSON object)

Claude Code's field names, plus a `harness` discriminator so a hook can tell
hosts apart:

```
hook_event_name, session_id, cwd, harness: "moby", model,
turn_id?            (UserPromptSubmit, Pre/PostToolUse, Stop)
source              (SessionStart: startup | new | resume)
prompt              (UserPromptSubmit)
tool_name, tool_input (Pre/PostToolUse; tool_input is the parsed arguments object)
tool_response       (PostToolUse; string, capped at 32KB)
stop_hook_active    (Stop; always false in v1)
```

### Response

- **exit 0** — stdout may carry one JSON object (below); empty stdout is noop.
- **exit 2** — *block*, stderr is the reason (Claude Code's convention).
- **any other exit / timeout / spawn failure** — hook failure: logged as a
  warning. Default **fail-open** (treated as noop): a broken or missing hook
  must not wedge the editor, and a misconfiguration should cost a log line, not
  every tool call. A guard that must hold even when its daemon is down sets
  `"onFailure": "deny"` — on a blocking event a failure then counts as a block
  with the failure text as the reason. On observe-only events `onFailure` has
  nothing to deny and is rejected at validation, like `matcher` off its events.

JSON shapes accepted, checked in this order:

1. Claude: `{"decision":"block","reason":"…"}`;
   `{"hookSpecificOutput":{"additionalContext":"…","permissionDecision":"allow|deny|ask","permissionDecisionReason":"…"}}`
   (`ask` is treated as `deny` — Moby has no per-tool approval prompt).
2. captAInHook generic-json: `{"event":"…","effect":{"kind":"inject|decide|replace|noop","text"|"verdict"|"reason"}}`.

Anything else on stdout is logged and ignored.

### Effect semantics

- **inject** — `SessionStart` / `UserPromptSubmit` text is appended to that
  turn's system prompt as a `--- HOOK CONTEXT ---` block (SessionStart's
  survives until the session changes). `Pre/PostToolUse` text is appended to
  the tool result. Multiple injects concatenate in config order.
- **block / deny** — `UserPromptSubmit`: the turn is refused before anything is
  recorded; the UI gets a warning and an assistant marker
  `*[Blocked by hook: <reason>]*`. `PreToolUse`: the tool does not run and the
  model receives `Error: Tool call blocked by hook — <reason>` (the existing
  `Error:` prefix convention, so the loop treats it as a failed call). Any
  block wins over any number of injects.
- `Stop` / `SessionEnd` ignore effects (a `block` is logged as unsupported).

### Execution

**Only `UserPromptSubmit` and `PreToolUse` ever block, and only up to
`timeoutMs`** (decided 2026-08-25: observe + blocking, not observe-only — a
guard that cannot deny is not a guard, and captAInHook's `deploy-guard` and
mail digest both need an answer). All hooks for one event run concurrently
and the event awaits all of them. `PostToolUse` waits too, but only because
its inject rides the tool result the loop is about to consume.

`SessionStart`, `Stop`, `SessionEnd` are fire-and-forget — activation must not
wait on a child process and `deactivate()` cannot await. `SessionStart`'s
inject is **cached, not discarded**: the dispatcher keeps the answer keyed by
session id, and the first `handleMessage` for that session appends it under
`--- HOOK CONTEXT ---`. If the user sends before the hook answers, that turn
goes without it — nothing ever waits on SessionStart. The cache is dropped
whenever the session id changes, so a stale orient can't leak across
sessions.

Each run is a `hook.execute` trace span (name, event, exit, duration,
effect) and an `info` log line; failures are `warn`. `Moby: Show Logs` is the
debugging surface.

## Module layout

```
src/hooks/
  types.ts          HookEvent union, HookEntry, HookPayload, HookOutcome
  config.ts         moby.hooks read (globalValue only) + validation  ← mirrors src/mcp/config.ts
  HookRunner.ts     spawn one hook: stdin write, stdout/stderr capture, timeout, parse → HookOutcome
  HookDispatcher.ts singleton; run(event, payload) → merged { blocked?, reason?, inject[] }
```

`HookRunner` takes an injectable `spawn` so the unit tier never touches a real
process; one integration test runs a real script (the "pair the mock with one
real run" convention from CLAUDE.md).

## Phases

1. **Config + types** — `src/hooks/config.ts`, package.json schema (window
   scope), extension.ts reporter + `onDidChangeConfiguration` reload. Tests:
   scope isolation (the security boundary), validation.
2. **Runner + dispatcher** — spawn/parse/timeout/merge, trace span. Tests: both
   response shapes, exit 2, timeout, spawn ENOENT, merge precedence, matcher.
3. **Wiring**, in this order: `PreToolUse` deny inside `dispatchToolCall`
   (proves the blocking seam), `PostToolUse` inject, `UserPromptSubmit`
   block/inject + `Stop` in `handleMessage`, then `SessionStart` ×3 with the
   inject cache and `SessionEnd`. Tests on the orchestrator: blocked prompt
   records nothing; denied tool returns `Error:` without dispatching; inject
   lands in the system prompt / tool result; a cached SessionStart inject
   lands on the first turn only.
4. **Live verification against captAInHook** — a `moby` harness spec in
   `~/.captainHook/harnesses/moby.json`, `captainShim hook … --harness moby`
   configured for every event, then a dev-host turn: `git-orient` inject on
   SessionStart, `deploy-guard` deny on PreToolUse, the mail digest on
   UserPromptSubmit. Manual-test backlog entry M51.
5. **Docs** — ADR 0018, README, `docs/guides/hooks.md`, CLAUDE.md tracker.

## Revisit triggers

- **`Stop` continue-on-block.** Claude Code feeds a blocked Stop's reason back
  as a new user turn. Needs a loop re-entry that doesn't exist yet; add when a
  real hook wants it.
- **R1 `<shell>` as `PreToolUse`.** Emit with `tool_name: "run_shell"` from the
  shell executor so a guard covers both paths.
- **Multi-token matcher / `PreEditApply`** — when the first user asks.
- **Receiving mail.** Moby as an attended member (status-bar count from
  `captainHook mail status`) is a separate, small feature — captAInHook's own
  2026-08-17 field report names the gap.
