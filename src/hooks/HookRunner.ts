/**
 * Run ONE hook command: payload JSON on stdin, capture stdout/stderr, bound
 * by a timeout, parse the answer. Never rejects — every failure is a
 * `HookOutcome` with `failure` set and noop effects (fail-open; see the plan).
 *
 * The response grammar follows Claude Code (exit 2 = block with stderr as the
 * reason; JSON on stdout for decisions/context) and additionally accepts
 * captAInHook's generic-json adapter shape.
 */

import * as cp from 'child_process';
import { resolveShell } from '../tools/reasonerShellExecutor';
import { HookEntry, HookOutcome, HookPayload } from './types';

export type SpawnFn = (
  command: string,
  options: cp.SpawnOptions,
) => cp.ChildProcess;

export interface HookRunnerDeps {
  spawn?: SpawnFn;
  /** Base environment the hook inherits before `entry.env` is layered on. */
  baseEnv?: NodeJS.ProcessEnv;
  now?: () => number;
}

const MAX_CAPTURE_BYTES = 256 * 1024;

export function hookName(entry: HookEntry): string {
  return `${entry.event}[${entry.index}]`;
}

export function runHook(
  entry: HookEntry,
  payload: HookPayload,
  deps: HookRunnerDeps = {},
): Promise<HookOutcome> {
  const spawn = deps.spawn ?? defaultSpawn;
  const now = deps.now ?? Date.now;
  const name = hookName(entry);
  const started = now();

  return new Promise<HookOutcome>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (partial: Omit<HookOutcome, 'name' | 'durationMs'>) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ name, durationMs: now() - started, ...partial });
    };

    let child: cp.ChildProcess;
    try {
      child = spawn(entry.command, {
        // `env` alone would REPLACE the environment and break most commands.
        env: { ...(deps.baseEnv ?? process.env), ...entry.env },
        ...(entry.cwd ? { cwd: entry.cwd } : { cwd: payload.cwd }),
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: resolveShell(),
      });
    } catch (e: any) {
      finish({ exitCode: null, failure: `spawn failed — ${e.message}`, blocked: false });
      return;
    }

    timer = setTimeout(() => {
      // Record the timeout BEFORE killing: a `close` that follows the kill
      // must not relabel it as a plain exit.
      finish({ exitCode: null, failure: `timed out after ${entry.timeoutMs}ms`, blocked: false });
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, entry.timeoutMs);

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d: Buffer) => { if (stdout.length < MAX_CAPTURE_BYTES) stdout += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { if (stderr.length < MAX_CAPTURE_BYTES) stderr += d.toString(); });

    // A missing binary arrives here, not as a throw (same rule as spawnSync's
    // `error` field — a hook that cannot run must never read as "no answer").
    child.on('error', (err) => {
      finish({ exitCode: null, failure: `spawn error — ${err.message}`, blocked: false });
    });

    child.on('close', (code) => {
      finish(interpret(code, stdout, stderr));
    });

    try {
      child.stdin?.on('error', () => { /* child closed stdin early — fine */ });
      child.stdin?.end(JSON.stringify(payload));
    } catch {
      // stdin already closed; the child decides what to do without a payload.
    }
  });
}

function defaultSpawn(command: string, options: cp.SpawnOptions): cp.ChildProcess {
  return cp.spawn(command, options);
}

/** Exit code + streams → outcome fields. Exported for direct tests. */
export function interpret(
  code: number | null,
  stdout: string,
  stderr: string,
): Omit<HookOutcome, 'name' | 'durationMs'> {
  if (code === 2) {
    return { exitCode: 2, blocked: true, reason: stderr.trim() || 'blocked by hook (no reason given)' };
  }
  if (code !== 0) {
    const tail = stderr.trim().split('\n').slice(-3).join(' | ');
    return { exitCode: code, blocked: false, failure: `exit ${code}${tail ? ` — ${tail}` : ''}` };
  }
  const text = stdout.trim();
  if (!text) return { exitCode: 0, blocked: false };

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { exitCode: 0, blocked: false, failure: `stdout is not JSON: ${text.slice(0, 120)}` };
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return { exitCode: 0, blocked: false, failure: 'stdout JSON is not an object' };
  }
  return { exitCode: 0, ...parseEffect(json as Record<string, unknown>) };
}

function parseEffect(obj: Record<string, unknown>): { blocked: boolean; reason?: string; inject?: string } {
  // ── Claude Code shape ───────────────────────────────────────────────
  if (obj.decision === 'block') {
    return { blocked: true, reason: str(obj.reason) ?? 'blocked by hook' };
  }
  const specific = obj.hookSpecificOutput;
  if (typeof specific === 'object' && specific !== null) {
    const s = specific as Record<string, unknown>;
    const decision = s.permissionDecision;
    if (decision === 'deny' || decision === 'ask') {
      return { blocked: true, reason: str(s.permissionDecisionReason) ?? `permission ${decision}` };
    }
    const inject = str(s.additionalContext);
    return { blocked: false, ...(inject ? { inject } : {}) };
  }
  // ── captAInHook generic-json shape ──────────────────────────────────
  const effect = obj.effect;
  if (typeof effect === 'object' && effect !== null) {
    const e = effect as Record<string, unknown>;
    switch (e.kind) {
      case 'decide': {
        const verdict = str(e.verdict);
        if (verdict === 'block' || verdict === 'deny') {
          return { blocked: true, reason: str(e.reason) ?? 'blocked by hook' };
        }
        return { blocked: false };
      }
      case 'inject':
      case 'replace': {
        const inject = str(e.text);
        return { blocked: false, ...(inject ? { inject } : {}) };
      }
      default:
        return { blocked: false };
    }
  }
  return { blocked: false };
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v : undefined;
}
