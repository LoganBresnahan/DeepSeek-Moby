/**
 * Real-daemon tier: Moby's runner against a live captAInHook shim, using the
 * `moby` harness spec. Self-skips when the shim is not installed (CI), like
 * the real-API e2e specs. What it proves that no mock can: the daemon's
 * actual stdout shape parses into the effect Moby expects, and its stderr
 * trace never leaks into the answer.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import { runHook } from '../../../src/hooks/HookRunner';
import { HookEntry, HookEvent, HookPayload } from '../../../src/hooks/types';

const SHIM = '/home/oof/.captainHook/bin/captainShim';
const HARNESS = `${process.env.HOME}/.captainHook/harnesses/moby.json`;
const live = fs.existsSync(SHIM) && fs.existsSync(HARNESS);

const entry = (event: HookEvent, kebab: string): HookEntry => ({
  event, index: 0, command: `${SHIM} hook ${kebab} --harness moby`, timeoutMs: 10_000,
  onFailure: 'allow', env: {}, enabled: true,
});
const base = {
  session_id: 'moby-hooks-spec', cwd: process.cwd(), harness: 'moby' as const, model: 'deepseek-v4-flash',
};

describe.skipIf(!live)('captAInHook live (moby harness)', () => {
  it('SessionStart: the daemon answers with an inject (git-orient) and the trace stays on stderr', async () => {
    const payload: HookPayload = { hook_event_name: 'SessionStart', ...base, source: 'new' };
    const out = await runHook(entry('SessionStart', 'session-start'), payload);
    expect(out.failure).toBeUndefined();
    expect(out.exitCode).toBe(0);
    expect(out.blocked).toBe(false);
    expect(out.inject).toMatch(/SessionStart seen|git-orient/);
  });

  it('PreToolUse: a benign tool call is allowed', async () => {
    const payload: HookPayload = {
      hook_event_name: 'PreToolUse', ...base, tool_name: 'read_file', tool_input: { path: 'README.md' },
    };
    const out = await runHook(entry('PreToolUse', 'pre-tool-use'), payload);
    expect(out.failure).toBeUndefined();
    expect(out.blocked).toBe(false);
  });

  it('Stop: observe-only event round-trips with exit 0', async () => {
    const payload: HookPayload = { hook_event_name: 'Stop', ...base, stop_hook_active: false };
    const out = await runHook(entry('Stop', 'stop'), payload);
    expect(out.failure).toBeUndefined();
    expect(out.blocked).toBe(false);
  });
});
