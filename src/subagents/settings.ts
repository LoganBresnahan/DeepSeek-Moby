/**
 * `moby.subagents` is an object setting whose keys are role names and whose
 * values are model ids (or "off"). VS Code's `getConfiguration('moby')
 * .get('subagents')` returns the configuration TREE node, which also folds in
 * the separately-registered leaf `moby.subagents.webSearchDigest.maxResults`
 * as `{ webSearchDigest: { maxResults } }`. A read-modify-write that spreads
 * the raw read therefore persists that nested object into the user's
 * settings.json, where it is a schema violation and reads as a role.
 */

/** Keep only role → model-id string entries; drop anything the tree folded in. */
export function roleEntriesOnly(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}
