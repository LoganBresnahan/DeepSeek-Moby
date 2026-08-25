/**
 * roleEntriesOnly — the guard that keeps a `moby.subagents` read-modify-write
 * from persisting the `webSearchDigest.maxResults` leaf VS Code folds into
 * the object read. Observed in a real settings.json (2026-08-24).
 */

import { describe, it, expect } from 'vitest';
import { roleEntriesOnly } from '../../../src/subagents/settings';

describe('roleEntriesOnly', () => {
  it('drops the nested leaf the configuration tree folds in, keeps role strings', () => {
    const raw = {
      'web-search-digest': 'off',
      'image-describe': 'deepseek-v4-flash-vision',
      webSearchDigest: { maxResults: 2 },
    };
    expect(roleEntriesOnly(raw)).toEqual({
      'web-search-digest': 'off',
      'image-describe': 'deepseek-v4-flash-vision',
    });
  });

  it('drops non-string role values rather than persisting a misconfiguration', () => {
    expect(roleEntriesOnly({ 'image-describe': ['a'], 'web-search-digest': 3, x: null })).toEqual({});
  });

  it('tolerates a missing or non-object read', () => {
    expect(roleEntriesOnly(undefined)).toEqual({});
    expect(roleEntriesOnly(null)).toEqual({});
    expect(roleEntriesOnly('off')).toEqual({});
  });

  it('returns a fresh object, never the input', () => {
    const raw = { 'image-describe': 'x' };
    const out = roleEntriesOnly(raw);
    expect(out).not.toBe(raw);
    out['image-describe'] = 'y';
    expect(raw['image-describe']).toBe('x');
  });
});
