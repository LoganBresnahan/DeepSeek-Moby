/**
 * HookDispatcher — the one place lifecycle events fan out to configured
 * hook commands. Config is re-read on `reload()` (wired to
 * onDidChangeConfiguration in extension.ts), so a settings edit is live on
 * the next event without a restart.
 *
 * `run()` never rejects: hooks are fail-open, and a broken hook must not
 * wedge a turn. Blocking semantics only exist where the caller can act on
 * them (UserPromptSubmit, PreToolUse) — everywhere else a block is logged as
 * unsupported and dropped.
 */

import { logger } from '../utils/logger';
import { tracer } from '../tracing/TraceCollector';
import { loadHooks } from './config';
import { HookRunnerDeps, runHook } from './HookRunner';
import {
  BLOCKING_EVENTS,
  EMPTY_DISPATCH,
  HookDispatchResult,
  HookEntry,
  HookEvent,
  HookOutcome,
  HookPayload,
  INJECT_EVENTS,
  MATCHER_EVENTS,
} from './types';

export interface HookDispatcherDeps extends HookRunnerDeps {
  /** Config source; defaults to the global-scope `moby.hooks` read. */
  load?: () => { hooks: HookEntry[]; errors: string[]; ignoredNonGlobalScope: boolean };
}

export class HookDispatcher {
  private static instance: HookDispatcher | undefined;

  static getInstance(): HookDispatcher {
    if (!HookDispatcher.instance) HookDispatcher.instance = new HookDispatcher({});
    return HookDispatcher.instance;
  }

  static createForTest(deps: HookDispatcherDeps): HookDispatcher {
    return new HookDispatcher(deps);
  }

  /** Tests only — the singleton is process-wide. */
  static resetInstance(): void {
    HookDispatcher.instance = undefined;
  }

  private hooks: HookEntry[] = [];
  private loaded = false;

  private constructor(private readonly deps: HookDispatcherDeps) {}

  /** Re-read config. Returns the load report so callers can log it once. */
  reload(): { hooks: HookEntry[]; errors: string[]; ignoredNonGlobalScope: boolean } {
    const report = (this.deps.load ?? loadHooks)();
    this.hooks = report.hooks.filter(h => h.enabled);
    this.loaded = true;
    return report;
  }

  // ── SessionStart inject cache ─────────────────────────────────────────
  // SessionStart never blocks anything, so its inject is kept here and picked
  // up by the first turn of that session. Keyed by session id (null = the
  // activation-time hook, before any session exists) so a stale answer can't
  // cross sessions.
  private sessionStartInject = new Map<string | null, string[]>();

  /**
   * Fire SessionStart without waiting. The answer (if any, and if it arrives
   * before the first send) is cached for `takeSessionStartInject`.
   */
  fireSessionStart(payload: HookPayload): void {
    this.sessionStartInject.delete(payload.session_id);
    if (!this.hasHooks('SessionStart')) return;
    void this.run(payload).then(result => {
      if (result.inject.length > 0) this.sessionStartInject.set(payload.session_id, result.inject);
    });
  }

  /**
   * Consume the cached inject for a session. A turn that creates its session
   * also drains the activation-time (null-keyed) entry, so a `startup` orient
   * lands on the first turn instead of nowhere.
   */
  takeSessionStartInject(sessionId: string | null, includeStartup: boolean): string[] {
    const own = this.sessionStartInject.get(sessionId) ?? [];
    this.sessionStartInject.delete(sessionId);
    if (!includeStartup) return own;
    const startup = this.sessionStartInject.get(null) ?? [];
    this.sessionStartInject.delete(null);
    return [...startup, ...own];
  }

  /** Fire an observe-only event without waiting (Stop, SessionEnd). */
  fireAndForget(payload: HookPayload): void {
    if (!this.hasHooks(payload.hook_event_name)) return;
    void this.run(payload);
  }

  /** Cheap pre-check so call sites can skip payload assembly. */
  hasHooks(event: HookEvent): boolean {
    if (!this.loaded) this.reload();
    return this.hooks.some(h => h.event === event);
  }

  private select(event: HookEvent, toolName: string | undefined): HookEntry[] {
    if (!this.loaded) this.reload();
    return this.hooks.filter(h => {
      if (h.event !== event) return false;
      if (h.matcher === undefined || !MATCHER_EVENTS.has(event)) return true;
      return new RegExp(h.matcher).test(toolName ?? '');
    });
  }

  /**
   * Fan the event out to every matching hook concurrently and merge:
   * any block wins (first in config order supplies the reason); injects
   * concatenate in config order. Blocks on observe-only events are dropped
   * with a warning so a misconfigured hook is visible, not silently inert.
   */
  async run(payload: HookPayload): Promise<HookDispatchResult> {
    const event = payload.hook_event_name;
    const selected = this.select(event, payload.tool_name);
    if (selected.length === 0) return EMPTY_DISPATCH;

    const outcomes = await Promise.all(selected.map(async entry => {
      const outcome = await this.runOne(entry, payload);
      // onFailure: "deny" — a guard that must hold even when its daemon is
      // down. Only meaningful on blocking events; validation rejects it elsewhere.
      if (outcome.failure && entry.onFailure === 'deny' && BLOCKING_EVENTS.has(event)) {
        return { ...outcome, blocked: true, reason: `hook ${outcome.name} failed (${outcome.failure}) and is configured onFailure: deny` };
      }
      return outcome;
    }));

    const blockedBy = outcomes.find(o => o.blocked);
    const blocked = blockedBy !== undefined && BLOCKING_EVENTS.has(event);
    if (blockedBy && !blocked) {
      logger.warn(`[Hooks] ${blockedBy.name} returned a block on ${event}, which does not support blocking — ignored (${blockedBy.reason})`);
    }
    const inject = INJECT_EVENTS.has(event)
      ? outcomes.map(o => o.inject).filter((s): s is string => !!s)
      : [];

    return {
      ran: outcomes.length,
      blocked,
      ...(blocked ? { reason: blockedBy!.reason } : {}),
      inject,
      outcomes,
    };
  }

  private async runOne(entry: HookEntry, payload: HookPayload): Promise<HookOutcome> {
    const spanId = tracer.startSpan('hook.execute', `${entry.event}[${entry.index}]`, {
      data: { event: entry.event, command: entry.command, tool: payload.tool_name },
    });
    const outcome = await runHook(entry, payload, this.deps);
    const summary = outcome.failure
      ? `FAILED (${outcome.failure})`
      : outcome.blocked
        ? `block — ${outcome.reason}`
        : outcome.inject
          ? `inject ${outcome.inject.length} chars`
          : 'noop';
    if (outcome.failure) {
      logger.warn(`[Hooks] ${outcome.name} ${summary} — treated as noop`);
    } else {
      logger.info(`[Hooks] ${outcome.name} exit=${outcome.exitCode} ${outcome.durationMs}ms → ${summary}`);
    }
    tracer.endSpan(spanId, {
      status: outcome.failure ? 'failed' : 'completed',
      ...(outcome.failure ? { error: outcome.failure } : {}),
      data: { exitCode: outcome.exitCode, blocked: outcome.blocked, injectChars: outcome.inject?.length ?? 0 },
    });
    return outcome;
  }
}

/** Render injected context for the system prompt. Empty when nothing was injected. */
export function renderHookContextBlock(inject: string[]): string {
  if (inject.length === 0) return '';
  return `\n\n--- HOOK CONTEXT ---\n${inject.join('\n\n')}\n--- END HOOK CONTEXT ---\n`;
}
