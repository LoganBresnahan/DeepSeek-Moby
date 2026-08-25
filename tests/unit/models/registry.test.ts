import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  MODEL_REGISTRY,
  DEFAULT_MODEL_ID,
  getCapabilities,
  getRegisteredModelIds,
  getAllRegisteredModels,
  isReasonerModel,
  supportsManualMode,
  registerCustomModels,
  validateCustomModelEntry,
  __resetCustomModelsForTests,
} from '../../../src/models/registry';

describe('model registry', () => {
  describe('MODEL_REGISTRY', () => {
    it('registers deepseek-chat with native tool calling and native-tool shell protocol', () => {
      const caps = MODEL_REGISTRY['deepseek-chat'];
      expect(caps.toolCalling).toBe('native');
      expect(caps.reasoningTokens).toBe('none');
      // Phase 3.75 — V3 chat opted into the run_shell tool path. R1 stays
      // on 'xml-shell'; native-tool models flip to 'native-tool'.
      expect(caps.shellProtocol).toBe('native-tool');
      expect(caps.supportsTemperature).toBe(true);
      expect(caps.maxOutputTokens).toBe(8192);
      expect(caps.maxTokensConfigKey).toBe('maxTokensChatModel');
    });

    it('registers deepseek-reasoner with inline reasoning and xml-shell', () => {
      const caps = MODEL_REGISTRY['deepseek-reasoner'];
      expect(caps.toolCalling).toBe('none');
      expect(caps.reasoningTokens).toBe('inline');
      expect(caps.shellProtocol).toBe('xml-shell');
      expect(caps.supportsTemperature).toBe(false);
      expect(caps.maxOutputTokens).toBe(65536);
      expect(caps.maxTokensConfigKey).toBe('maxTokensReasonerModel');
    });

    // V4 family regression locks. V4 always reasons — the upstream model
    // emits `reasoning_content` regardless of the `thinking` flag, so a
    // separate non-thinking SKU was misleading and 400'd on iter 2 when we
    // didn't echo it back. Lineup is now flash-thinking + pro-thinking only;
    // the "(Thinking)" qualifier is dropped from display labels.
    it('does not register V4 non-thinking entries (dropped — V4 always reasons)', () => {
      expect(MODEL_REGISTRY['deepseek-v4-flash']).toBeUndefined();
      expect(MODEL_REGISTRY['deepseek-v4-pro']).toBeUndefined();
    });

    it('registers V4-flash-thinking with thinking flags + minimal promptStyle + high reasoning effort', () => {
      const caps = MODEL_REGISTRY['deepseek-v4-flash-thinking'];
      expect(caps).toBeDefined();
      expect(caps.toolCalling).toBe('native');
      expect(caps.reasoningTokens).toBe('inline');
      expect(caps.shellProtocol).toBe('native-tool');
      // V4 supports temperature — thinking MODE is what rejects it, which is
      // resolved per request rather than pinned on the model.
      expect(caps.supportsTemperature).toBe(true);
      expect(caps.noSamplingParamsWhenThinking).toBe(true);
      // Declared thinking vocabulary — levels carry their own params.
      expect(caps.wireModelId).toBe('deepseek-v4-flash');
      expect(caps.defaultThinkingLevel).toBe('high');
      expect(Object.keys(caps.thinkingLevels ?? {})).toEqual(['high', 'max']);
      expect(caps.thinkingLevels?.high).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'high' });
      expect(caps.disableThinkingParam).toEqual({ thinking: { type: 'disabled' } });
      expect(caps.reasoningEcho).toBe('required');
      // Phase 3.5 — V4-thinking uses the minimal prompt template.
      expect(caps.promptStyle).toBe('minimal');
      // Phase 4.5 — opted into the streaming-tool-calls pipeline.
      expect(caps.streamingToolCalls).toBe(true);
    });

    it('registers V4-pro-thinking identically to flash-thinking but with max reasoning effort default', () => {
      const caps = MODEL_REGISTRY['deepseek-v4-pro-thinking'];
      expect(caps).toBeDefined();
      expect(caps.reasoningEcho).toBe('required');
      expect(caps.wireModelId).toBe('deepseek-v4-pro');
      expect(caps.defaultThinkingLevel).toBe('max'); // pro defaults to max
      expect(Object.keys(caps.thinkingLevels ?? {})).toEqual(['high', 'max']);
      expect(caps.disableThinkingParam).toEqual({ thinking: { type: 'disabled' } });
      expect(caps.promptStyle).toBe('minimal');
      expect(caps.supportsTemperature).toBe(true);
      expect(caps.noSamplingParamsWhenThinking).toBe(true);
      // Phase 4.5 — opted into the streaming-tool-calls pipeline.
      expect(caps.streamingToolCalls).toBe(true);
    });

    it('keeps streamingToolCalls off on V3 chat (interleaved content+tool_calls cause render-order issues; retiring 2026-07-24)', () => {
      expect(MODEL_REGISTRY['deepseek-chat'].streamingToolCalls).toBe(false);
      expect(MODEL_REGISTRY['deepseek-reasoner'].streamingToolCalls).toBeUndefined();
    });
  });

  describe('getCapabilities', () => {
    it('returns registered capabilities for known models', () => {
      expect(getCapabilities('deepseek-chat').toolCalling).toBe('native');
      expect(getCapabilities('deepseek-reasoner').toolCalling).toBe('none');
    });

    it('falls back to the default model for unknown IDs', () => {
      const unknown = getCapabilities('some-unknown-model');
      const defaults = getCapabilities(DEFAULT_MODEL_ID);
      expect(unknown).toEqual(defaults);
    });
  });

  describe('getRegisteredModelIds', () => {
    it('returns all registered model IDs', () => {
      const ids = getRegisteredModelIds();
      expect(ids).toContain('deepseek-chat');
      expect(ids).toContain('deepseek-reasoner');
    });

    it('excludes subagent-only entries from the main-model cycle', () => {
      expect(getRegisteredModelIds()).not.toContain('deepseek-v4-flash-vision');
    });
  });

  describe('deepseek-v4-flash-vision (built-in image-describe backend)', () => {
    const caps = MODEL_REGISTRY['deepseek-v4-flash-vision'];

    it('passes both router gates for image-describe', () => {
      expect(caps.acceptsImages).toBe(true);
      expect(caps.subagentRoles).toContain('image-describe');
    });

    it('uses the DeepSeek endpoint with no per-model key, so the global key applies', () => {
      expect(caps.apiEndpoint).toBe('https://api.deepseek.com');
      expect(caps.apiKey).toBeUndefined();
      expect(caps.wireModelId).toBe('deepseek-v4-flash-vision-exp');
    });

    it('declares the V4 off-knob (verified live 2026-08-24) but no levels — none are documented', () => {
      // The router forces thinkingMode:'disabled' on every sub call; without
      // the knob the model reasons anyway (~85 reasoning tokens + ~10s per
      // image in the first dev-host run).
      expect(caps.disableThinkingParam).toEqual({ thinking: { type: 'disabled' } });
      expect(caps.thinkingLevels).toBeUndefined();
      expect(caps.toolCalling).toBe('none');
    });

    it('is the package.json default for image-describe, and that default passes both router gates', () => {
      // Pins the settings default to a registered id that can actually serve
      // the role — an id rename or a wire-id retirement applied to the wrong
      // string would otherwise surface only as a placeholder in chat.
      const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../../package.json'), 'utf-8'));
      const subagents = pkg.contributes.configuration.properties['moby.subagents'];
      const objectDefault = subagents.default['image-describe'];
      const propertyDefault = subagents.properties['image-describe'].default;
      expect(objectDefault).toBe('deepseek-v4-flash-vision');
      expect(propertyDefault).toBe(objectDefault);
      const defaultCaps = getCapabilities(objectDefault);
      expect(defaultCaps.acceptsImages).toBe(true);
      expect(defaultCaps.subagentRoles).toContain('image-describe');
      // The schema declares the field the built-in relies on, so a custom
      // entry can use it without an editor squiggle.
      expect(pkg.contributes.configuration.properties['moby.customModels'].items.properties.subagentOnly).toBeDefined();
    });

    it('a custom subagentOnly entry is hidden from the switchModel cycle too, not just the picker', () => {
      registerCustomModels([{
        id: 'vl-only', name: 'VL Only',
        toolCalling: 'none', reasoningTokens: 'none', editProtocol: [], shellProtocol: 'none',
        supportsTemperature: true, maxOutputTokens: 4096, maxTokensConfigKey: 'k',
        streaming: true, apiEndpoint: 'https://x.test/v1', requestFormat: 'openai',
        acceptsImages: true, subagentRoles: ['image-describe'], subagentOnly: true,
      }]);
      expect(getRegisteredModelIds()).not.toContain('vl-only');
      expect(getAllRegisteredModels().find(m => m.id === 'vl-only')?.subagentOnly).toBe(true);
      __resetCustomModelsForTests();
    });

    it('rejects a non-boolean subagentOnly on a custom entry', () => {
      const base = {
        id: 'x', name: 'X', toolCalling: 'none', reasoningTokens: 'none', editProtocol: [], shellProtocol: 'none',
        supportsTemperature: true, maxOutputTokens: 4096, maxTokensConfigKey: 'k',
        streaming: true, apiEndpoint: 'https://x.test/v1', requestFormat: 'openai',
      };
      expect(validateCustomModelEntry({ ...base, subagentOnly: 'yes' } as never).ok).toBe(false);
      expect(validateCustomModelEntry({ ...base, subagentOnly: true } as never).ok).toBe(true);
    });

    it('is listed for pickers but flagged subagentOnly', () => {
      const info = getAllRegisteredModels().find(m => m.id === 'deepseek-v4-flash-vision');
      expect(info).toBeDefined();
      expect(info!.subagentOnly).toBe(true);
      expect(info!.acceptsImages).toBe(true);
      // Main-selectable entries must not carry the flag at all.
      const pro = getAllRegisteredModels().find(m => m.id === 'deepseek-v4-pro-thinking');
      expect(pro!.subagentOnly).toBeUndefined();
    });
  });

  describe('isReasonerModel', () => {
    it('returns true for deepseek-reasoner', () => {
      expect(isReasonerModel('deepseek-reasoner')).toBe(true);
    });

    it('returns false for deepseek-chat', () => {
      expect(isReasonerModel('deepseek-chat')).toBe(false);
    });

    it('returns false for unknown models (fallback is chat-like)', () => {
      expect(isReasonerModel('unknown-model')).toBe(false);
    });
  });

  describe('DEFAULT_MODEL_ID', () => {
    it('points to a registered model', () => {
      expect(MODEL_REGISTRY[DEFAULT_MODEL_ID]).toBeDefined();
    });
  });

  describe('apiEndpoint', () => {
    it('deepseek models use the official DeepSeek base URL (no /v1 suffix)', () => {
      // DeepSeek docs specify base URL without /v1. Keep consistent with
      // working code + /user/balance path compatibility.
      expect(MODEL_REGISTRY['deepseek-chat'].apiEndpoint).toBe('https://api.deepseek.com');
      expect(MODEL_REGISTRY['deepseek-reasoner'].apiEndpoint).toBe('https://api.deepseek.com');
    });

    it('apiKey is optional on capabilities (falls back to secret storage when absent)', () => {
      // Built-in entries don't declare an apiKey — the global secret is used.
      expect(MODEL_REGISTRY['deepseek-chat'].apiKey).toBeUndefined();
      expect(MODEL_REGISTRY['deepseek-reasoner'].apiKey).toBeUndefined();
    });
  });

  describe('supportsManualMode', () => {
    const baseEntry = {
      name: 'Test',
      toolCalling: 'none' as const,
      reasoningTokens: 'none' as const,
      shellProtocol: 'none' as const,
      supportsTemperature: true,
      maxOutputTokens: 4096,
      maxTokensConfigKey: 'maxTokensTest',
      streaming: true,
      apiEndpoint: 'http://localhost/v1',
      requestFormat: 'openai' as const,
    };

    beforeEach(() => __resetCustomModelsForTests());

    it('blocks manual for built-in Chat (toolCalling: native)', () => {
      expect(supportsManualMode('deepseek-chat')).toBe(false);
    });

    it('allows manual for built-in R1 (toolCalling: none)', () => {
      expect(supportsManualMode('deepseek-reasoner')).toBe(true);
    });

    it('blocks manual for built-in V4 entries (toolCalling: native)', () => {
      expect(supportsManualMode('deepseek-v4-flash-thinking')).toBe(false);
      expect(supportsManualMode('deepseek-v4-pro-thinking')).toBe(false);
    });

    it('blocks manual when toolCalling is native (edit protocol does not matter)', () => {
      registerCustomModels([{
        ...baseEntry,
        id: 'custom-native',
        editProtocol: ['native-tool'],
        toolCalling: 'native' as const,
      }]);
      expect(supportsManualMode('custom-native')).toBe(false);
    });

    it('allows manual when toolCalling is none (regardless of editProtocol)', () => {
      registerCustomModels([{
        ...baseEntry,
        id: 'custom-shell-only',
        editProtocol: ['search-replace'],
        toolCalling: 'none' as const,
      }]);
      expect(supportsManualMode('custom-shell-only')).toBe(true);
    });

    it('blocks manual on a hybrid native+sr model when toolCalling is native', () => {
      registerCustomModels([{
        ...baseEntry,
        id: 'custom-native-hybrid',
        editProtocol: ['native-tool', 'search-replace'],
        toolCalling: 'native' as const,
      }]);
      expect(supportsManualMode('custom-native-hybrid')).toBe(false);
    });

    it('allows manual when editProtocol is empty (reference-code-only model)', () => {
      registerCustomModels([{
        ...baseEntry,
        id: 'custom-reference-only',
        editProtocol: [],
      }]);
      expect(supportsManualMode('custom-reference-only')).toBe(true);
    });
  });

  describe('tokenizer', () => {
    it('V3 models declare the deepseek-v3 tokenizer (for exact WASM counting)', () => {
      expect(MODEL_REGISTRY['deepseek-chat'].tokenizer).toBe('deepseek-v3');
      expect(MODEL_REGISTRY['deepseek-reasoner'].tokenizer).toBe('deepseek-v3');
    });

    it('V4 models declare the deepseek-v4 tokenizer (V3 vocab plus added specials)', () => {
      expect(MODEL_REGISTRY['deepseek-v4-flash-thinking'].tokenizer).toBe('deepseek-v4');
      expect(MODEL_REGISTRY['deepseek-v4-pro-thinking'].tokenizer).toBe('deepseek-v4');
    });

    it('tokenizer is optional — unknown models inherit from the default fallback', () => {
      const unknown = getCapabilities('some-unknown-model');
      // Falls back to DEFAULT_MODEL_ID (deepseek-v4-pro-thinking).
      expect(unknown.tokenizer).toBe('deepseek-v4');
    });
  });

  describe('custom models', () => {
    const validEntry = {
      id: 'qwen2.5-coder-local',
      name: 'Qwen 2.5 Coder (Ollama)',
      toolCalling: 'native',
      reasoningTokens: 'none',
      editProtocol: ['native-tool'],
      shellProtocol: 'none',
      supportsTemperature: true,
      maxOutputTokens: 8192,
      maxTokensConfigKey: 'maxTokensCustomQwen',
      streaming: true,
      apiEndpoint: 'http://localhost:11434/v1',
      apiKey: 'ollama',
      requestFormat: 'openai',
    };

    beforeEach(() => {
      __resetCustomModelsForTests();
    });

    describe('validateCustomModelEntry', () => {
      it('accepts a valid entry', () => {
        expect(validateCustomModelEntry(validEntry)).toEqual({ ok: true });
      });

      // ADR 0017 — extraParams is the escape hatch for provider fields Moby
      // doesn't model. Its guard rails are the interesting part.
      it('accepts extraParams with provider-specific fields', () => {
        expect(validateCustomModelEntry({
          ...validEntry, extraParams: { safety_settings: [], service_tier: 'flex' }
        })).toEqual({ ok: true });
      });

      it('accepts both maxTokensParam values and rejects anything else', () => {
        expect(validateCustomModelEntry({ ...validEntry, maxTokensParam: 'max_completion_tokens' })).toEqual({ ok: true });
        expect(validateCustomModelEntry({ ...validEntry, maxTokensParam: 'max_tokens' })).toEqual({ ok: true });
        const bad = validateCustomModelEntry({ ...validEntry, maxTokensParam: 'maxTokens' });
        expect(bad.ok).toBe(false);
      });

      it.each(['model', 'messages', 'stream', 'tools', 'max_tokens', 'max_completion_tokens'])(
        'rejects extraParams that sets the reserved key %s',
        (key) => {
          // Rejected loudly rather than dropped: silently replacing `messages`
          // would corrupt every request with no error to notice.
          const result = validateCustomModelEntry({ ...validEntry, extraParams: { [key]: 'x' } });
          expect(result.ok).toBe(false);
          if (!result.ok) expect(result.error).toMatch(new RegExp(key));
        }
      );

      it('points the token keys at the supported mechanism', () => {
        const result = validateCustomModelEntry({ ...validEntry, extraParams: { max_tokens: 100 } });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatch(/maxTokensParam/);
      });

      it('rejects a non-object extraParams', () => {
        expect(validateCustomModelEntry({ ...validEntry, extraParams: [1, 2] }).ok).toBe(false);
        expect(validateCustomModelEntry({ ...validEntry, extraParams: 'nope' }).ok).toBe(false);
      });

      it('rejects an entry without id', () => {
        const { id, ...rest } = validEntry;
        const result = validateCustomModelEntry(rest);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatch(/id/);
      });

      it('rejects an entry whose id collides with a built-in', () => {
        const result = validateCustomModelEntry({ ...validEntry, id: 'deepseek-chat' });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatch(/conflicts with a built-in/);
      });

      it('rejects invalid enum values (toolCalling)', () => {
        const result = validateCustomModelEntry({ ...validEntry, toolCalling: 'invalid' });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatch(/toolCalling/);
      });

      it('rejects editProtocol array with unknown protocol', () => {
        const result = validateCustomModelEntry({ ...validEntry, editProtocol: ['bogus-protocol'] });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatch(/editProtocol/);
      });

      it('rejects maxOutputTokens below minimum', () => {
        const result = validateCustomModelEntry({ ...validEntry, maxOutputTokens: 10 });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatch(/maxOutputTokens/);
      });

      it('accepts tokenizer omitted (estimation fallback)', () => {
        const { tokenizer, ...rest } = validEntry as typeof validEntry & { tokenizer?: string };
        expect(validateCustomModelEntry(rest)).toEqual({ ok: true });
      });

      it('rejects unknown tokenizer', () => {
        const result = validateCustomModelEntry({ ...validEntry, tokenizer: 'gpt-4' });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatch(/tokenizer/);
      });

      // image-describe Phase 1: the two axes a vision backend needs to declare.
      it('accepts acceptsImages + subagentRoles for a vision backend', () => {
        expect(validateCustomModelEntry({
          ...validEntry,
          acceptsImages: true,
          subagentRoles: ['image-describe']
        })).toEqual({ ok: true });
      });

      it('rejects non-boolean acceptsImages', () => {
        const result = validateCustomModelEntry({ ...validEntry, acceptsImages: 'yes' });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatch(/acceptsImages/);
      });

      it('treats acceptsImages as optional', () => {
        expect(validateCustomModelEntry(validEntry)).toEqual({ ok: true });
      });

      it('accepts a numeric temperatureFixedValue', () => {
        expect(validateCustomModelEntry({ ...validEntry, temperatureFixedValue: 1 })).toEqual({ ok: true });
      });

      it('rejects a non-finite or non-numeric temperatureFixedValue', () => {
        for (const bad of ['1', NaN, Infinity]) {
          const result = validateCustomModelEntry({ ...validEntry, temperatureFixedValue: bad });
          expect(result.ok).toBe(false);
          if (!result.ok) expect(result.error).toMatch(/temperatureFixedValue/);
        }
      });

      it('accepts disableThinkingParam as an object of request params', () => {
        expect(validateCustomModelEntry({
          ...validEntry,
          disableThinkingParam: { enable_thinking: false }
        })).toEqual({ ok: true });
      });

      it('rejects a non-object disableThinkingParam (string, array, null)', () => {
        for (const bad of ['enable_thinking=false', ['enable_thinking'], null]) {
          const result = validateCustomModelEntry({ ...validEntry, disableThinkingParam: bad });
          expect(result.ok).toBe(false);
          if (!result.ok) expect(result.error).toMatch(/disableThinkingParam/);
        }
      });
    });

    describe('registerCustomModels', () => {
      it('registers a valid entry and exposes it via getCapabilities', () => {
        const result = registerCustomModels([validEntry]);
        expect(result.loaded).toBe(1);
        expect(result.errors).toEqual([]);

        const caps = getCapabilities('qwen2.5-coder-local');
        expect(caps.apiEndpoint).toBe('http://localhost:11434/v1');
        expect(caps.apiKey).toBe('ollama');
        expect(caps.toolCalling).toBe('native');
      });

      it('rejects invalid entries but keeps valid ones', () => {
        const invalid = { ...validEntry, id: 'deepseek-chat' }; // collision
        const result = registerCustomModels([validEntry, invalid]);
        expect(result.loaded).toBe(1);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0]).toMatch(/deepseek-chat/);
        expect(result.errors[0]).toMatch(/conflicts/);
      });

      it('replaces previously registered custom models on reload', () => {
        registerCustomModels([validEntry]);
        expect(getCapabilities('qwen2.5-coder-local').apiEndpoint).toBe('http://localhost:11434/v1');

        // Reload with a different entry — old one should be gone.
        const other = { ...validEntry, id: 'lmstudio-local', apiEndpoint: 'http://localhost:1234/v1' };
        registerCustomModels([other]);

        // Previous entry falls through to the fallback (not found)
        expect(getCapabilities('qwen2.5-coder-local')).toEqual(getCapabilities(DEFAULT_MODEL_ID));
        // New entry is active
        expect(getCapabilities('lmstudio-local').apiEndpoint).toBe('http://localhost:1234/v1');
      });

      it('custom models appear in getRegisteredModelIds after built-ins', () => {
        registerCustomModels([validEntry]);
        const ids = getRegisteredModelIds();
        expect(ids).toContain('deepseek-chat');
        expect(ids).toContain('qwen2.5-coder-local');
        // Built-ins first
        expect(ids.indexOf('deepseek-chat')).toBeLessThan(ids.indexOf('qwen2.5-coder-local'));
      });

      it('getAllRegisteredModels returns display info for built-ins and custom entries', () => {
        registerCustomModels([validEntry]);
        const all = getAllRegisteredModels();
        const qwen = all.find(m => m.id === 'qwen2.5-coder-local');
        const chat = all.find(m => m.id === 'deepseek-chat');
        expect(qwen).toBeDefined();
        expect(qwen?.isCustom).toBe(true);
        expect(qwen?.name).toBe('Qwen 2.5 Coder (Ollama)');
        expect(chat?.isCustom).toBe(false);
        // Display name carries a retirement hint since V3 chat/reasoner
        // are scheduled for removal 2026-07-24 (replaced by V4 variants).
        expect(chat?.name).toContain('DeepSeek Chat Style (V4 Flash)');
      });

      it('empty input clears existing custom models', () => {
        registerCustomModels([validEntry]);
        expect(getRegisteredModelIds()).toContain('qwen2.5-coder-local');
        registerCustomModels([]);
        expect(getRegisteredModelIds()).not.toContain('qwen2.5-coder-local');
      });
    });
  });
});
