/**
 * Release gate: every built-in model's wire id is still what the API serves.
 *
 * Two upstream changes this catches, both observed 2026-08-24:
 *   - a listed id disappearing or being renamed (`deepseek-v4-flash-vision-exp`
 *     carries an experimental suffix and will be renamed);
 *   - an id that still answers but as a DIFFERENT model — `deepseek-chat` and
 *     `deepseek-reasoner` now return `model: "deepseek-v4-flash"`, so the V3/R1
 *     entries silently drive V4 Flash with V3/R1 capabilities.
 *
 * It fired on 2026-12-10: V4.1 Flash shipped as the versionless
 * `deepseek-flash`, `/models` dropped `deepseek-v4-flash` and the `-exp` vision
 * id (both still answer, as aliases), and every alias now serves
 * `deepseek-flash`. The Flash entries were re-pointed to it for 0.9.2.
 *
 * Real API, real key, ~2 tiny completions — runs only under the full
 * `test:e2e` tier (the release gate) and self-skips keyless like its siblings.
 * No VS Code launched.
 */

import { test, expect } from '@playwright/test';
import { MODEL_REGISTRY } from '../../src/models/registry';

const API_KEY = process.env.DEEPSEEK_API_KEY;
const BASE = 'https://api.deepseek.com';

/**
 * Ids the API accepts but serves as another model. A wire id here must
 * answer with exactly this `model` — if upstream re-points or retires the
 * alias, this fails and the registry entry gets a decision, not a surprise.
 * Tracked in CLAUDE.md Active Bugs (V3/R1 alias finding).
 */
const KNOWN_ALIASES: Record<string, string> = {
  'deepseek-chat': 'deepseek-flash',
  'deepseek-reasoner': 'deepseek-flash',
};

test.describe('Release gate: built-in wire ids vs the live API', () => {
  test.skip(!API_KEY, 'DEEPSEEK_API_KEY not set');

  const builtins = Object.entries(MODEL_REGISTRY)
    .filter(([, caps]) => caps.apiEndpoint === BASE)
    .map(([id, caps]) => ({ id, wire: caps.wireModelId ?? id }));

  let served: string[] = [];

  test.beforeAll(async () => {
    const res = await fetch(`${BASE}/models`, { headers: { Authorization: `Bearer ${API_KEY}` } });
    expect(res.status, 'GET /models must succeed').toBe(200);
    const body = await res.json() as { data?: Array<{ id: string }> };
    served = (body.data ?? []).map(m => m.id);
    expect(served.length, '/models returned an empty list').toBeGreaterThan(0);
  });

  test('every wire id is either listed by /models or a known, unchanged alias', async () => {
    const missing = builtins.filter(b => !served.includes(b.wire) && !(b.wire in KNOWN_ALIASES));
    expect(
      missing,
      `Not served and not a known alias — rename or retire these entries. /models lists: ${served.join(', ')}`
    ).toEqual([]);
  });

  test('every listed wire id answers as itself', async () => {
    for (const b of builtins.filter(b => served.includes(b.wire))) {
      const model = await servedModelFor(b.wire);
      expect(model, `${b.id} (wire ${b.wire}) answered as a different model`).toBe(b.wire);
    }
  });

  test('every known alias still answers, and as the model the registry expects', async () => {
    for (const b of builtins.filter(b => b.wire in KNOWN_ALIASES)) {
      const model = await servedModelFor(b.wire);
      expect(model, `${b.id}: alias re-pointed upstream — update KNOWN_ALIASES and the tracker`).toBe(KNOWN_ALIASES[b.wire]);
    }
  });
});

/** One minimal completion; returns the `model` the server says it used, or the error message. */
async function servedModelFor(wire: string): Promise<string> {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: wire, messages: [{ role: 'user', content: 'ok' }], max_tokens: 1 }),
  });
  const body = await res.json() as { model?: string; error?: { message?: string } };
  if (!res.ok) return `HTTP ${res.status}: ${body.error?.message ?? 'no message'}`;
  return body.model ?? 'no model field in response';
}
