# 0018. Lifecycle hooks speak Claude Code's contract, block on two seams, fail open

**Status:** Accepted
**Date:** 2026-08-25

## Context

Moby had no way for anything outside the extension to observe or influence a turn. captAInHook — a running hook-dispatch daemon on the maintainer's machine — is the concrete first consumer: it fans one lifecycle event out to N handlers (git orientation, a deploy guard, a mail digest) and merges their answers into one effect. Its ingress is a spawned process with JSON on stdin and one JSON object on stdout; its socket name is derived from .NET assembly hashes and its HTTP API refuses event ingress by design, so a process is the only door.

Three forces shaped the design. **Reuse**: Claude Code already defines a hook contract (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, `SessionEnd`; `hook_event_name`/`session_id`/`tool_name` fields; exit 2 = block) and both captAInHook and existing user scripts speak it. **Blocking**: a guard that cannot deny is not a guard, but blocking puts a child process on the turn's critical path. **Trust**: VS Code merges user, workspace, and folder settings, so a naive read would let a cloned repo's `.vscode/settings.json` run a command on folder-open with no model and no click in the loop — the same hazard `moby.mcpServers` closed in [ADR 0016](0016-mcp-client-integration.md) d2.

## Decision

1. **Moby's hooks are Claude Code's contract, verbatim.** Same six event names, same payload field names (plus `harness: "moby"` as a discriminator), same response grammar (exit 2 + stderr = block; `decision`/`hookSpecificOutput` JSON on stdout), plus captAInHook's `generic-json` shape. A hook written for one host runs unchanged under the other.
2. **Observe + blocking, on exactly two seams.** `UserPromptSubmit` (block / inject) and `PreToolUse` (deny / inject) are awaited, bounded by a per-entry `timeoutMs` (default 10s, cap 60s). `PostToolUse` is awaited only because its inject rides the tool result. `SessionStart`, `Stop`, `SessionEnd` are fire-and-forget; `SessionStart`'s inject is cached per session and lands on that session's first turn if it arrives in time — nothing ever waits on it.
3. **Fail-open by default, `onFailure: "deny"` opt-in.** A timed-out, crashed, or missing hook is a warning and a no-op: a misconfiguration costs a log line, not every tool call. A guard that must hold when its daemon is down declares `onFailure: "deny"`, which is validated as legal only on the two blocking events.
4. **User scope only.** `moby.hooks` is window-scoped and read via `inspect().globalValue`; workspace and folder values are ignored with a log warning. This one read is the whole trust model: the user typed it, so it runs with the user's permissions — no sandbox, no allowlist, no approval prompt.
5. **Blocking lives where the answer can be acted on.** `PreToolUse` runs inside `dispatchToolCall` — the only layer holding the abort signal and returning the model-facing string — and a deny becomes an `Error:`-prefixed result, the loop's existing failed-call convention. `UserPromptSubmit` runs after the session exists (hooks key on `session_id`) and before anything is recorded, so a refused turn leaves no history.

## Alternatives considered

### A. Observe-only v1
Emit every event, honour no answer. Simplest, and no child process on the critical path. Rejected: captAInHook's deploy guard and mail digest both need an answer, and a spec that says `decide` while the host ignores it is the dead-control shape ADR 0017 exists to prevent.

### B. A Moby-native event vocabulary
`turn.start`, `tool.before`, … mapped onto Claude's names by an adapter. Rejected: the adapter would be Moby's alone, every consumer would need it, and captAInHook's own ADR-0003 notes that the canonical names *are* Claude's until a second real harness lands — Moby is that harness, and adopting the names is cheaper than translating them.

### C. Fail-closed by default
Silence = deny. Rejected as the default because the first failure most users hit is a typo in `command`, and fail-closed turns that into "no tool call ever runs" with the cause visible only in the log. Kept as the per-entry opt-in.

### D. Await SessionStart at activation
Would guarantee the orient lands on the first turn. Rejected: activation latency is user-visible and a hung hook would wedge extension load. The cache gets the same result whenever the hook is faster than the user, which is nearly always.

## Consequences

**Positive:**
- captAInHook works with a one-file harness spec and no daemon changes; `git-orient`, the mail digest, and any Claude Code hook script are reusable as-is.
- Guards are real: a `PreToolUse` deny provably stops the tool (mutation-tested), and `onFailure: "deny"` makes the guarantee survive a dead daemon.
- The trust boundary is a single tested read, shared with MCP.

**Negative / accepted costs:**
- Blocking hooks add up to `timeoutMs` per tool call in the worst case. The default is deliberately short.
- `Stop` cannot continue the turn (Claude Code feeds a blocked Stop's reason back as a new user turn). Needs loop re-entry that doesn't exist yet.
- The R1 `<shell>` path is not a tool call and is not covered; command approval gates it instead.
- Handlers keyed on Claude's tool names (captAInHook's `deploy-guard` matches `"tool_name":"Bash"`) see Moby's names (`run_shell`) and silently no-op until adapted.

**Follow-ups:**
- Dev-host walk: M51 in the manual-test backlog.
- Revisit triggers in [docs/plans/lifecycle-hooks.md](../../plans/lifecycle-hooks.md): Stop continue-on-block, R1 shell as `PreToolUse`, receiving mail (Moby as an attended captAInHook member).
