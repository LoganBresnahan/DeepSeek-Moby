/**
 * `moby.hooks` — read and validate user-declared lifecycle hooks.
 *
 * SECURITY (load-bearing, mirrors src/mcp/config.ts): entries are read from
 * the **global (user) scope only**, never the merged configuration view. A
 * hook command runs with no approval and — for SessionStart — with no user
 * action at all, so a cloned repo's `.vscode/settings.json` must never be
 * able to contribute one. `readHooksSetting` IS the whole boundary.
 *
 * Validation collects descriptive errors and skips bad entries, never throws.
 */

import * as vscode from 'vscode';
import {
  BLOCKING_EVENTS,
  DEFAULT_HOOK_TIMEOUT_MS,
  HookEntry,
  HookEvent,
  isHookEvent,
  MATCHER_EVENTS,
  MAX_HOOK_TIMEOUT_MS,
} from './types';

export interface HooksConfigLoadResult {
  hooks: HookEntry[];
  errors: string[];
  /** True when a workspace/folder scope declared hooks we deliberately ignored. */
  ignoredNonGlobalScope: boolean;
}

export function readHooksSetting(): { raw: unknown; ignoredNonGlobalScope: boolean } {
  const inspected = vscode.workspace.getConfiguration('moby').inspect<unknown>('hooks');
  const ignoredNonGlobalScope =
    hasEntries(inspected?.workspaceValue) || hasEntries(inspected?.workspaceFolderValue);
  return { raw: inspected?.globalValue, ignoredNonGlobalScope };
}

function hasEntries(value: unknown): boolean {
  return isPlainObject(value) && Object.keys(value).length > 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateHooks(raw: unknown): { hooks: HookEntry[]; errors: string[] } {
  const hooks: HookEntry[] = [];
  const errors: string[] = [];

  if (raw === undefined || raw === null) return { hooks, errors };
  if (!isPlainObject(raw)) {
    return { hooks, errors: ['moby.hooks must be an object mapping event names to arrays of hooks'] };
  }

  for (const [eventName, list] of Object.entries(raw)) {
    if (!isHookEvent(eventName)) {
      errors.push(`"${eventName}": unknown hook event (expected SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop, SessionEnd)`);
      continue;
    }
    if (!Array.isArray(list)) {
      errors.push(`"${eventName}": must be an array of hook entries`);
      continue;
    }
    list.forEach((value, index) => {
      const entry = validateEntry(eventName, index, value, errors);
      if (entry) hooks.push(entry);
    });
  }

  return { hooks, errors };
}

function validateEntry(
  event: HookEvent,
  index: number,
  value: unknown,
  errors: string[],
): HookEntry | null {
  const label = `"${event}[${index}]"`;
  if (!isPlainObject(value)) {
    errors.push(`${label}: entry must be an object`);
    return null;
  }

  const command = value.command;
  if (typeof command !== 'string' || command.trim() === '') {
    errors.push(`${label}: "command" is required and must be a non-empty string`);
    return null;
  }

  const matcher = value.matcher;
  if (matcher !== undefined) {
    if (typeof matcher !== 'string') {
      errors.push(`${label}: "matcher" must be a string (regex source)`);
      return null;
    }
    if (!MATCHER_EVENTS.has(event)) {
      errors.push(`${label}: "matcher" only applies to PreToolUse / PostToolUse`);
      return null;
    }
    try {
      new RegExp(matcher);
    } catch (e: any) {
      errors.push(`${label}: "matcher" is not a valid regex — ${e.message}`);
      return null;
    }
  }

  const timeoutMs = value.timeoutMs;
  if (timeoutMs !== undefined && !(typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0)) {
    errors.push(`${label}: "timeoutMs" must be a positive number`);
    return null;
  }

  const onFailure = value.onFailure;
  if (onFailure !== undefined) {
    if (onFailure !== 'allow' && onFailure !== 'deny') {
      errors.push(`${label}: "onFailure" must be "allow" or "deny"`);
      return null;
    }
    if (onFailure === 'deny' && !BLOCKING_EVENTS.has(event)) {
      errors.push(`${label}: "onFailure": "deny" only applies to UserPromptSubmit / PreToolUse (nothing to deny on ${event})`);
      return null;
    }
  }

  const env = value.env;
  if (env !== undefined && !(isPlainObject(env) && Object.values(env).every(v => typeof v === 'string'))) {
    errors.push(`${label}: "env" must be an object of string values`);
    return null;
  }

  const cwd = value.cwd;
  if (cwd !== undefined && typeof cwd !== 'string') {
    errors.push(`${label}: "cwd" must be a string`);
    return null;
  }

  const enabled = value.enabled;
  if (enabled !== undefined && typeof enabled !== 'boolean') {
    errors.push(`${label}: "enabled" must be a boolean`);
    return null;
  }

  return {
    event,
    index,
    command,
    ...(matcher !== undefined ? { matcher: matcher as string } : {}),
    timeoutMs: Math.min((timeoutMs as number | undefined) ?? DEFAULT_HOOK_TIMEOUT_MS, MAX_HOOK_TIMEOUT_MS),
    onFailure: (onFailure as 'allow' | 'deny' | undefined) ?? 'allow',
    env: (env as Record<string, string> | undefined) ?? {},
    ...(cwd !== undefined ? { cwd: cwd as string } : {}),
    enabled: enabled !== false,
  };
}

/** Read + validate in one call. Global scope only — see the module note. */
export function loadHooks(): HooksConfigLoadResult {
  const { raw, ignoredNonGlobalScope } = readHooksSetting();
  const { hooks, errors } = validateHooks(raw);
  return { hooks, errors, ignoredNonGlobalScope };
}
