/** Payload helpers shared by every hook call site. */

import * as vscode from 'vscode';
import { HookEvent, HookPayload, MAX_TOOL_RESPONSE_CHARS } from './types';

/** The first workspace folder, or the extension host's cwd when none is open. */
export function hookCwd(): string {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
}

export function basePayload(
  event: HookEvent,
  sessionId: string | null,
  model: string,
  extra: Partial<HookPayload> = {},
): HookPayload {
  return {
    hook_event_name: event,
    session_id: sessionId,
    cwd: hookCwd(),
    harness: 'moby',
    model,
    ...extra,
  };
}

/** Tool arguments arrive as a JSON string; hand hooks the object, or the raw string if it won't parse. */
export function parseToolInput(argumentsJson: string): unknown {
  try {
    return JSON.parse(argumentsJson);
  } catch {
    return argumentsJson;
  }
}

export function capToolResponse(result: string): string {
  return result.length > MAX_TOOL_RESPONSE_CHARS
    ? `${result.slice(0, MAX_TOOL_RESPONSE_CHARS)}\n… [truncated ${result.length - MAX_TOOL_RESPONSE_CHARS} chars]`
    : result;
}
