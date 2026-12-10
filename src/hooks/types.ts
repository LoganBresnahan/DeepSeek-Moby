/**
 * Lifecycle hooks — shared types. See docs/plans/lifecycle-hooks.md.
 *
 * Event names and payload field names are Claude Code's on purpose: a hook
 * command written for one host runs unchanged under the other, and
 * captAInHook (the first consumer) already speaks this vocabulary.
 */

export const HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Stop',
  'SessionEnd',
] as const;

export type HookEvent = (typeof HOOK_EVENTS)[number];

export function isHookEvent(value: string): value is HookEvent {
  return (HOOK_EVENTS as readonly string[]).includes(value);
}

/** Events whose `matcher` is tested against `tool_name`. */
export const MATCHER_EVENTS: ReadonlySet<HookEvent> = new Set(['PreToolUse', 'PostToolUse']);

/** Events that honour a block/deny verdict. Everything else is observe-only. */
export const BLOCKING_EVENTS: ReadonlySet<HookEvent> = new Set(['UserPromptSubmit', 'PreToolUse']);

/** Events that honour injected context. */
export const INJECT_EVENTS: ReadonlySet<HookEvent> = new Set([
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
]);

export const DEFAULT_HOOK_TIMEOUT_MS = 10_000;
export const MAX_HOOK_TIMEOUT_MS = 60_000;
/** `tool_response` is capped so a huge read_file result doesn't flood stdin. */
export const MAX_TOOL_RESPONSE_CHARS = 32 * 1024;

export interface HookEntry {
  event: HookEvent;
  /** Position within the event's array — used for stable naming + ordering. */
  index: number;
  /** Shell string, run through the platform shell (Claude Code semantics). */
  command: string;
  /** Regex source tested against `tool_name`; Pre/PostToolUse only. */
  matcher?: string;
  timeoutMs: number;
  /** What a failure (timeout, spawn error, bad exit) counts as on a blocking event. */
  onFailure: 'allow' | 'deny';
  env: Record<string, string>;
  cwd?: string;
  enabled: boolean;
}

/** What goes on the child's stdin. Field names mirror Claude Code's. */
export interface HookPayload {
  hook_event_name: HookEvent;
  session_id: string | null;
  cwd: string;
  harness: 'moby';
  model: string;
  turn_id?: string;
  source?: 'startup' | 'new' | 'resume';
  prompt?: string;
  tool_name?: string;
  tool_input?: unknown;
  tool_response?: string;
  stop_hook_active?: boolean;
}

/** One hook's parsed answer. */
export interface HookOutcome {
  /** `${event}[${index}]` — stable across runs, for logs and traces. */
  name: string;
  /** `null` when the child never produced an exit code (timeout / spawn failure). */
  exitCode: number | null;
  durationMs: number;
  /** Set when the hook could not run or misbehaved; the outcome is then noop. */
  failure?: string;
  blocked: boolean;
  reason?: string;
  inject?: string;
}

/** The merged answer for one event. */
export interface HookDispatchResult {
  ran: number;
  blocked: boolean;
  reason?: string;
  /** Injected context, config order, already filtered to non-empty. */
  inject: string[];
  outcomes: HookOutcome[];
}

export const EMPTY_DISPATCH: HookDispatchResult = Object.freeze({
  ran: 0, blocked: false, inject: [], outcomes: [],
}) as HookDispatchResult;
