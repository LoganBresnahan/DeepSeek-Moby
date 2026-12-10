import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { interpret, runHook, SpawnFn } from '../../../src/hooks/HookRunner';
import { HookEntry, HookPayload } from '../../../src/hooks/types';

const entry = (over: Partial<HookEntry> = {}): HookEntry => ({
  event: 'PreToolUse', index: 0, command: 'guard', timeoutMs: 200,
  onFailure: 'allow', env: {}, enabled: true, ...over,
});
const payload: HookPayload = {
  hook_event_name: 'PreToolUse', session_id: 's1', cwd: '/w', harness: 'moby',
  model: 'm', tool_name: 'run_shell', tool_input: { command: 'ls' },
};

/** A fake child: scripts what it writes and how it exits. */
function fakeSpawn(script: (child: any) => void): { spawn: SpawnFn; calls: any[] } {
  const calls: any[] = [];
  const spawn: SpawnFn = (command, options) => {
    calls.push({ command, options });
    const child: any = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = vi.fn(() => { child.emit('close', null); });
    // Let the runner attach listeners first.
    setImmediate(() => script(child));
    return child;
  };
  return { spawn, calls };
}

describe('interpret — the response grammar', () => {
  it('exit 2 blocks with stderr as the reason', () => {
    expect(interpret(2, '', 'nope\n')).toMatchObject({ blocked: true, reason: 'nope' });
    expect(interpret(2, '', '')).toMatchObject({ blocked: true, reason: expect.stringMatching(/no reason/) });
  });
  it('other non-zero exits are failures, never blocks', () => {
    expect(interpret(1, '', 'boom')).toMatchObject({ blocked: false, failure: 'exit 1 — boom' });
    expect(interpret(127, '', '')).toMatchObject({ blocked: false, failure: 'exit 127' });
  });
  it('exit 0 with empty stdout is noop', () => {
    expect(interpret(0, '  \n', '')).toEqual({ exitCode: 0, blocked: false });
  });
  it('Claude shape: decision block, permissionDecision deny/ask, additionalContext', () => {
    expect(interpret(0, '{"decision":"block","reason":"r"}', '')).toMatchObject({ blocked: true, reason: 'r' });
    expect(interpret(0, '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"d"}}', ''))
      .toMatchObject({ blocked: true, reason: 'd' });
    expect(interpret(0, '{"hookSpecificOutput":{"permissionDecision":"ask"}}', ''))
      .toMatchObject({ blocked: true, reason: 'permission ask' });
    expect(interpret(0, '{"hookSpecificOutput":{"permissionDecision":"allow","additionalContext":"ctx"}}', ''))
      .toMatchObject({ blocked: false, inject: 'ctx' });
  });
  it('captAInHook generic-json shape: decide / inject / replace / noop', () => {
    const gen = (effect: unknown) => JSON.stringify({ event: 'PreToolUse', effect });
    expect(interpret(0, gen({ kind: 'decide', verdict: 'block', reason: 'g' }), '')).toMatchObject({ blocked: true, reason: 'g' });
    expect(interpret(0, gen({ kind: 'decide', verdict: 'allow' }), '')).toMatchObject({ blocked: false });
    expect(interpret(0, gen({ kind: 'inject', text: 't' }), '')).toMatchObject({ inject: 't' });
    expect(interpret(0, gen({ kind: 'replace', text: 'u' }), '')).toMatchObject({ inject: 'u' });
    expect(interpret(0, gen({ kind: 'noop' }), '')).toEqual({ exitCode: 0, blocked: false });
  });
  it('non-JSON or non-object stdout is a failure (logged, noop), not a guess', () => {
    expect(interpret(0, 'hello', '')).toMatchObject({ blocked: false, failure: expect.stringMatching(/not JSON/) });
    expect(interpret(0, '[1]', '')).toMatchObject({ blocked: false, failure: expect.stringMatching(/not an object/) });
  });
});

describe('runHook — process handling', () => {
  it('writes the payload to stdin and merges env over the base env', async () => {
    let received = '';
    const { spawn, calls } = fakeSpawn(child => {
      child.stdin.on('data', (d: Buffer) => { received += d.toString(); });
      child.stdin.on('end', () => { child.stdout.write('{}'); child.emit('close', 0); });
    });
    const out = await runHook(entry({ env: { X: '1' } }), payload, { spawn, baseEnv: { PATH: '/p' } });
    expect(out).toMatchObject({ name: 'PreToolUse[0]', exitCode: 0, blocked: false });
    expect(JSON.parse(received)).toEqual(payload);
    expect(calls[0].options.env).toEqual({ PATH: '/p', X: '1' });
    expect(calls[0].options.cwd).toBe('/w');
  });

  it('a missing binary arrives as an error EVENT — reported as failure, not as "no answer"', async () => {
    const { spawn } = fakeSpawn(child => { child.emit('error', new Error('spawn captainShim ENOENT')); });
    const out = await runHook(entry(), payload, { spawn });
    expect(out.failure).toMatch(/ENOENT/);
    expect(out.blocked).toBe(false);
    expect(out.exitCode).toBeNull();
  });

  it('kills and reports a timeout when the child never closes', async () => {
    const { spawn } = fakeSpawn(() => { /* hangs */ });
    const out = await runHook(entry({ timeoutMs: 30 }), payload, { spawn });
    expect(out.failure).toMatch(/timed out after 30ms/);
    expect(out.blocked).toBe(false);
  });

  it('resolves exactly once even if close follows the timeout kill', async () => {
    const { spawn } = fakeSpawn(() => {});
    const out = await runHook(entry({ timeoutMs: 20 }), payload, { spawn });
    expect(out.failure).toMatch(/timed out/);
  });

  it('a synchronous spawn throw is a failure too', async () => {
    const spawn: SpawnFn = () => { throw new Error('EACCES'); };
    const out = await runHook(entry(), payload, { spawn });
    expect(out.failure).toMatch(/spawn failed — EACCES/);
  });
});
