import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { HookDispatcher, renderHookContextBlock } from '../../../src/hooks/HookDispatcher';
import { SpawnFn } from '../../../src/hooks/HookRunner';
import { HookEntry, HookPayload } from '../../../src/hooks/types';

const entry = (over: Partial<HookEntry>): HookEntry => ({
  event: 'PreToolUse', index: 0, command: 'x', timeoutMs: 200,
  onFailure: 'allow', env: {}, enabled: true, ...over,
});
const payload = (over: Partial<HookPayload> = {}): HookPayload => ({
  hook_event_name: 'PreToolUse', session_id: 's1', cwd: '/w', harness: 'moby',
  model: 'm', tool_name: 'run_shell', ...over,
});

/** Spawn stub keyed by command: each command scripts its stdout/exit. */
function stubSpawn(scripts: Record<string, { stdout?: string; stderr?: string; exit?: number | null; hang?: boolean }>) {
  const spawned: string[] = [];
  const spawn: SpawnFn = (command) => {
    spawned.push(command);
    const s = scripts[command] ?? {};
    const child: any = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = vi.fn(() => child.emit('close', null));
    setImmediate(() => {
      if (s.hang) return;
      if (s.stdout) child.stdout.write(s.stdout);
      if (s.stderr) child.stderr.write(s.stderr);
      setImmediate(() => child.emit('close', s.exit ?? 0));
    });
    return child;
  };
  return { spawn, spawned };
}

function make(hooks: HookEntry[], scripts: Parameters<typeof stubSpawn>[0]) {
  const { spawn, spawned } = stubSpawn(scripts);
  const d = HookDispatcher.createForTest({
    spawn,
    load: () => ({ hooks, errors: [], ignoredNonGlobalScope: false }),
  });
  return { d, spawned };
}

describe('selection', () => {
  it('runs nothing and spawns nothing when no hook matches the event', async () => {
    const { d, spawned } = make([entry({ event: 'Stop' })], {});
    const r = await d.run(payload());
    expect(r.ran).toBe(0);
    expect(spawned).toEqual([]);
  });

  it('honours matcher against tool_name, and ignores disabled entries', async () => {
    const { d, spawned } = make([
      entry({ command: 'shell-only', matcher: '^run_shell$' }),
      entry({ command: 'mcp-only', index: 1, matcher: '^mcp__' }),
      entry({ command: 'off', index: 2, enabled: false }),
    ], {});
    await d.run(payload({ tool_name: 'run_shell' }));
    expect(spawned).toEqual(['shell-only']);
  });
});

describe('merge', () => {
  it('any block wins over injects and the first blocker supplies the reason', async () => {
    const { d } = make([
      entry({ command: 'inj' }),
      entry({ command: 'blk', index: 1 }),
    ], {
      inj: { stdout: '{"hookSpecificOutput":{"additionalContext":"ctx"}}' },
      blk: { exit: 2, stderr: 'no deploys on friday' },
    });
    const r = await d.run(payload());
    expect(r).toMatchObject({ ran: 2, blocked: true, reason: 'no deploys on friday' });
  });

  it('injects concatenate in config order', async () => {
    const { d } = make([
      entry({ event: 'PostToolUse', command: 'a' }),
      entry({ event: 'PostToolUse', command: 'b', index: 1 }),
    ], {
      a: { stdout: '{"hookSpecificOutput":{"additionalContext":"one"}}' },
      b: { stdout: '{"event":"PostToolUse","effect":{"kind":"inject","text":"two"}}' },
    });
    const r = await d.run(payload({ hook_event_name: 'PostToolUse' }));
    expect(r.inject).toEqual(['one', 'two']);
    expect(r.blocked).toBe(false);
  });

  it('a block on an observe-only event is dropped, not honoured', async () => {
    const { d } = make([entry({ event: 'Stop', command: 'blk' })], { blk: { exit: 2, stderr: 'keep going' } });
    const r = await d.run(payload({ hook_event_name: 'Stop' }));
    expect(r.blocked).toBe(false);
    expect(r.outcomes[0].blocked).toBe(true); // the raw outcome is still visible for logs
  });
});

describe('failure posture', () => {
  it('fail-open by default: a crashed hook is a noop', async () => {
    const { d } = make([entry({ command: 'crash' })], { crash: { exit: 1, stderr: 'boom' } });
    const r = await d.run(payload());
    expect(r.blocked).toBe(false);
    expect(r.outcomes[0].failure).toMatch(/exit 1/);
  });

  it('onFailure: deny turns a failure into a block on a blocking event', async () => {
    const { d } = make([entry({ command: 'crash', onFailure: 'deny' })], { crash: { exit: 1 } });
    const r = await d.run(payload());
    expect(r.blocked).toBe(true);
    expect(r.reason).toMatch(/failed .* onFailure: deny/);
  });

  it('onFailure: deny on a timeout also blocks', async () => {
    const { d } = make([entry({ command: 'hang', onFailure: 'deny', timeoutMs: 20 })], { hang: { hang: true } });
    const r = await d.run(payload());
    expect(r.blocked).toBe(true);
    expect(r.reason).toMatch(/timed out/);
  });
});

describe('SessionStart inject cache', () => {
  const orient = { stdout: '{"hookSpecificOutput":{"additionalContext":"git: main, clean"}}' };

  it('fireSessionStart returns immediately and the inject is available to the first take', async () => {
    const { d } = make([entry({ event: 'SessionStart', command: 'orient' })], { orient });
    d.fireSessionStart(payload({ hook_event_name: 'SessionStart', session_id: 'sA', source: 'new' }));
    expect(d.takeSessionStartInject('sA', false)).toEqual([]); // not yet answered
    await new Promise(r => setTimeout(r, 30));
    expect(d.takeSessionStartInject('sA', false)).toEqual(['git: main, clean']);
    expect(d.takeSessionStartInject('sA', false)).toEqual([]); // consumed
  });

  it('the activation-time (null) inject is drained only by a turn that asks for it', async () => {
    const { d } = make([entry({ event: 'SessionStart', command: 'orient' })], { orient });
    d.fireSessionStart(payload({ hook_event_name: 'SessionStart', session_id: null, source: 'startup' }));
    await new Promise(r => setTimeout(r, 30));
    expect(d.takeSessionStartInject('sB', false)).toEqual([]);
    expect(d.takeSessionStartInject('sB', true)).toEqual(['git: main, clean']);
    expect(d.takeSessionStartInject('sC', true)).toEqual([]);
  });

  it('a new fire for the same session drops the stale answer', async () => {
    const { d } = make([entry({ event: 'SessionStart', command: 'orient' })], { orient });
    d.fireSessionStart(payload({ hook_event_name: 'SessionStart', session_id: 'sA' }));
    await new Promise(r => setTimeout(r, 30));
    d.fireSessionStart(payload({ hook_event_name: 'SessionStart', session_id: 'sA' }));
    expect(d.takeSessionStartInject('sA', false)).toEqual([]);
  });
});

describe('renderHookContextBlock', () => {
  it('is empty for nothing and wraps injects otherwise', () => {
    expect(renderHookContextBlock([])).toBe('');
    expect(renderHookContextBlock(['a', 'b'])).toContain('--- HOOK CONTEXT ---\na\n\nb\n--- END HOOK CONTEXT ---');
  });
});
