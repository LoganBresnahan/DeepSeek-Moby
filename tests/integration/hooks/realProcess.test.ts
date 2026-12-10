/**
 * The one hooks test that runs a REAL child process. The unit tier mocks
 * spawn and therefore cannot see a wrong shell option, a stdin that is never
 * closed, or an ENOENT that arrives as an event instead of a throw.
 */
import { describe, it, expect } from 'vitest';
import { runHook } from '../../../src/hooks/HookRunner';
import { HookEntry, HookPayload } from '../../../src/hooks/types';

const entry = (command: string, over: Partial<HookEntry> = {}): HookEntry => ({
  event: 'PreToolUse', index: 0, command, timeoutMs: 5000,
  onFailure: 'allow', env: {}, enabled: true, ...over,
});
const payload: HookPayload = {
  hook_event_name: 'PreToolUse', session_id: 's', cwd: process.cwd(), harness: 'moby',
  model: 'm', tool_name: 'run_shell', tool_input: { command: 'rm -rf /' },
};

describe.skipIf(process.platform === 'win32')('hooks against a real shell', () => {
  it('delivers the payload on stdin and reads a JSON answer from stdout', async () => {
    // jq-free: node reads stdin, echoes a Claude-shaped deny naming the tool.
    const script = `node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const p=JSON.parse(s);console.log(JSON.stringify({hookSpecificOutput:{permissionDecision:'deny',permissionDecisionReason:'no '+p.tool_name+' for '+p.tool_input.command}}))})"`;
    const out = await runHook(entry(script), payload);
    expect(out).toMatchObject({ exitCode: 0, blocked: true, reason: 'no run_shell for rm -rf /' });
  });

  it('exit 2 + stderr is a block; the env layer and cwd reach the child', async () => {
    const out = await runHook(entry('echo "denied in $PWD by $WHO" >&2; exit 2', { env: { WHO: 'guard' }, cwd: '/tmp' }), payload);
    expect(out.blocked).toBe(true);
    expect(out.reason).toBe('denied in /tmp by guard');
  });

  it('a missing binary is a named failure, never a clean noop', async () => {
    const out = await runHook(entry('/definitely/not/here/captainShim hook x'), payload);
    expect(out.blocked).toBe(false);
    expect(out.failure).toMatch(/exit 127|ENOENT/);
  });

  it('a hanging hook is killed at the timeout', async () => {
    const started = Date.now();
    const out = await runHook(entry('sleep 30', { timeoutMs: 150 }), payload);
    expect(out.failure).toMatch(/timed out/);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
