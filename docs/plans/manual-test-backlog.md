# Manual Test Backlog

_Last reconciled with code 2026-08-12._

## The 2026-08-04 driver pass — what it discharged, and what it can't

A scripted runtime pass closed most of the image backlog without a human at the keyboard. Two handles from [/verify](../../.claude/skills/verify/SKILL.md): the built webview in headless Chromium (real canvas, so real WebP encoding and real rendition sizes), and the full extension in a real VS Code instance driven over CDP against a **fake OpenAI-compatible backend serving two roles** — a text-only main model and a vision model that returns an `image-describe` digest. The fake server logged every request, so claims below are asserted against what actually went on the wire, not inferred from what the model said.

Discharged this way: **M38 in full but for dedupe**, **M37 S1/S4/S5/S6**, **M34 steps 1–3**, **M39 steps 1–2**, **M35 steps 2 and 6**, and the flatten-to-white half of **M41**. Marked inline below.

What this method **cannot** reach, and why the remaining items are still here:

- **A real vision provider.** The fake backend honours `response_format` by construction, so it says nothing about whether a real VL model does — M37 S3 is exactly that question.
- **A real phone browser.** No driver crosses the QR code, a touch canvas, or a page left open across a settings change.
- **The OS → webview boundary.** Synthesized `DataTransfer` exercises our handler; it does not reproduce what the OS file manager or the VS Code Explorer actually puts on a drag payload.
- **Anything eyes-only** — reflow, animation, whether a thumbnail *looks* right.
- **SQLCipher internals.** The database is unreadable without its secret-storage key, so dedupe, truncation, and blob GC were not observed directly; they have unit coverage but no real-file confirmation.

---

Scenarios that have been implemented but not yet exercised in a VS Code dev host. Once a scenario has been walked through and passes, remove it from here (or move evergreen regressions into [test-scenarios.md](./test-scenarios.md)).

**Purpose:** caught-up list of "what needs eyeballing before shipping." Not a comprehensive regression suite — that's [test-scenarios.md](./test-scenarios.md).

## What the test suite already covers (2026-07-31 reconciliation)

Seven scenarios were removed this pass because tests now pin their pass criteria — M8, M9, M16, M17, M18, M20, M25. Four more were narrowed to the part tests can't reach (M6, M10, M11, M26).

Two limits worth remembering when deciding whether a future item belongs here:

- **The webview e2e specs replay hand-authored event streams.** [webview-rendering.spec.ts](../../tests/e2e/webview-rendering.spec.ts)'s `2G. History Restore Fidelity` group proves the *renderer* handles a `file-modified` event, not that the extension ever *emits* one. Any bug whose root cause is a missing producer on the `src/` side survives a green run — that's why M32 stays.
- **Animation and feel are not assertable.** Golden screenshots ([golden-rendering.spec.ts](../../tests/e2e/golden-rendering.spec.ts)) pin an end state; they say nothing about whether a label crossfaded or snapped. M3, M4, M5, M12 are eyes-only by nature.

---

## M1. Local-model users with no DeepSeek key (P0)

**Why this matters:** the extension must not gate send-button on a DeepSeek key when the user has deliberately configured a local or custom model. Previously the model-change path didn't refresh `apiKeyConfigured`, so switching to Ollama would leave send disabled.

**Setup:**
- Fresh install OR delete the DeepSeek key via *DeepSeek Moby: Set API Key* → empty input.
- Confirm settings popup's "DeepSeek API Key" dot is grey.

**Steps:**
1. Open the chat. Default model should be `deepseek-chat`. Send button should be **disabled** (tooltip: "Send: DeepSeek API key not set").
2. Run *Moby: Add Custom Model* → pick "Ollama — Qwen 2.5 Coder 7B" from the quickPick. Entry lands in `moby.customModels`.
3. Open the model dropdown → select the new Ollama entry.
4. **Send button should now be enabled.** The Ollama template declares `apiKey: 'ollama'` as a registry placeholder, which satisfies `isApiKeyConfigured()`.
5. Type "hello" → send button should turn **green** (primed state).
6. Switch back to `deepseek-chat` in the dropdown → send button should go back to **disabled** (since no DeepSeek key).
7. Switch to Ollama again → enabled.
8. *DeepSeek Moby: Set API Key* → enter a value → "DeepSeek API Key" dot turns green.
9. Switch to `deepseek-chat` → send button enabled now that the key is set.

**Pass criteria:** send-button state flips correctly on every model change. No lingering disabled state when moving onto a model that's properly configured.

---

## M2. Per-model API key set/clear updates send button live (P0)

**Why this matters:** for hosted custom models (Groq, Kimi, OpenAI), the user sets a per-model key via the settings popup. The send-button gate uses that per-model key when the model is active — but previously setting/clearing it only updated the per-model dot, not the send-button state.

**Setup:**
- Add a hosted custom model via *Moby: Add Custom Model* (e.g., Groq template). Do **not** set its key yet.

**Steps:**
1. Select the Groq model. Send button is **disabled** (no key).
2. Open settings popup → "Custom Model API Keys" section → click **Set** next to Groq.
3. Enter a key → dialog closes.
4. **Send button should be enabled immediately** without any other action.
5. Click **Clear** on the Groq entry → **send button should disable immediately**.

**Pass criteria:** send button reflects per-model key state without requiring a reload or model-switch.

---

## M3. Activity monitor + moby whale behavior (P1)

**Why this matters:** recently restructured to keep the whale visible across a whole request (even through internal tool-call roundtrips) and to have the spurt only fire during active activity text.

**Setup:** any prompt that generates multiple iterations — "create a small python script, then run it, then fix any errors" works well on DeepSeek-Reasoner.

**Steps:**
1. Send the prompt.
2. **Moby icon remains visible the entire time**, from first reasoning token through the end of the turn — even during text streaming, between tool calls, across iteration boundaries.
3. Activity label ("Thinking", "Running X", "Writing foo.py", etc.) appears only when there's an explicit activity. When the model is streaming final text, the **label and spurt disappear; whale stays**.
4. When label text changes, it **crossfades** (brief opacity dip), not an instant swap.
5. Spurt droplets animate **continuously** while a label is shown, not as one-shot bursts.
6. No layout jumps above the indicator when activity comes/goes — the slot is reserved via `visibility: hidden`.

**Pass criteria:** whale = persistent presence, spurt = activity indicator, label swaps are smooth.

---

## M4. Streamed response bubble-in (P1)

**Why this matters:** the first text of a response should feel consistent with how dropdowns enter — a scale-and-slide. Previously the text container got `anim-bubble-in` at creation but was invisible (`hidden`), so the animation played without being seen.

**Steps:**
1. Send any prompt that produces a text response.
2. When text first appears, it should **pop in** with a subtle scale (0.95 → 1) and translateY (−5px → 0) over ~300ms — matching the feel of pending-changes, thinking, and tools dropdowns.
3. Subsequent tokens within the same segment should not re-animate (streaming continues smoothly).
4. A new text segment (after a code block, say) should also bubble in on first appearance.

**Pass criteria:** first appearance of streamed content feels "placed" rather than "snapped."

---

## M5. Non-code dropdown slow-open (P1)

**Why this matters:** thinking / tools / shell / pending dropdowns previously snapped open via `display: none` ↔ `display: block`. Now they transition `max-height` + `padding` + `border-top-width` over 0.3s, matching the code dropdown.

**Steps:**
1. Trigger a turn with a reasoning-capable model so a **thinking** dropdown appears. Click the header to collapse/expand → transitions smoothly both ways.
2. Same for **tools** dropdown (any tool call).
3. Same for **shell** dropdown (R1 shell interrupt).
4. Same for **pending** (pending changes after any `edit_file` in ask mode).
5. Code dropdown still animates (regression check).
6. Collapsed state has **no 1px sliver** or phantom padding — the entire body (border + padding + content) collapses cleanly.

**Pass criteria:** all four dropdowns open/close with the same feel as the code dropdown.

---

## M6. Send button primed (green) state (P1)

_Covered by tests: the enabled-with-a-key gate (`TB1` in [workflows.spec.ts](../../tests/e2e/workflows.spec.ts)) and the stop/send swap during streaming (`IA7`, `IA9`). The primed-green state itself has no assertion anywhere — steps 2–4 and 7 are the live part._

**Setup:** DeepSeek API key is set OR a local model is active.

**Steps:**
1. Empty input → send button is default blue/grey (VS Code button background).
2. Type a character → send button turns **green** (`--vscode-terminal-ansiGreen`).
3. Delete the text → back to default.
4. Type only whitespace → should remain default (trimmed check).
5. Type content, click send → during streaming, stop button replaces send.
6. After streaming, send button reappears in default color (no residual primed state on empty input).
7. Remove the API key while input has content → send should go to **disabled** (disabled gate wins over primed).

**Pass criteria:** green tint is a clear "ready to fire" signal without being loud.

---

## M7. API key dots in settings popup reactive (P2)

**Steps:**
1. Open settings popup with no keys set → both "DeepSeek API Key" and "Tavily API Key" have grey dots.
2. Leave popup open. Run *DeepSeek Moby: Set API Key* via command palette → enter a value.
3. **Popup should show the DeepSeek dot flip to green** without needing to close/reopen.
4. Same for Tavily key.
5. Clear the DeepSeek key → dot back to grey, live.
6. Set a per-custom-model key → that entry's green dot updates live in the "Custom Model API Keys" section.

**Pass criteria:** all dots reflect SecretStorage truth without reload.

---

## M10. Input area: expand stays expanded while typing (P2)

**Why this matters:** clicking the expand toggle bumps the textarea to 300px. Previously typing would strip `force-expanded` and auto-resize back to content-height. Now only the collapse state exits on typing.

_Covered by tests: plain auto-resize from the default state (`D3` in [webview-rendering.spec.ts](../../tests/e2e/webview-rendering.spec.ts)), i.e. step 4. Nothing touches `force-expanded` — steps 1–3 and 5 are the live part._

**Steps:**
1. Click the textarea expand toggle (▴) → textarea grows to 300px.
2. Start typing. **Textarea should remain at 300px** (not shrink to fit content).
3. Click the collapse toggle (▾) → goes back to content-height.
4. With an empty textarea (collapsed/default), start typing — auto-resize should still grow it to fit content up to its natural cap.
5. Collapse explicitly (▾), then type — should un-collapse and auto-resize (that behavior is preserved).

**Pass criteria:** manual expand state persists across typing; auto-resize still works from the collapsed state.

---

## M11. Idempotent-edit skip + dropdown dedupe (P2)

**Why this matters:** repeated applies of the same SEARCH/REPLACE to the same file (common when R1 retries after an unrelated error) used to add duplicate rows to the Modified Files dropdown and write the same content multiple times.

_Covered by tests: the idempotent-skip path itself — no disk write when content is unchanged ([diffManager.test.ts:451](../../tests/unit/providers/diffManager.test.ts#L451), [:499](../../tests/unit/providers/diffManager.test.ts#L499)). The dropdown side is untested: nothing asserts one row per file, so step 2's "no extra dropdown row" and step 3's update-in-place are the live part._

**Steps:**
1. On R1, trigger a scenario where the model emits the same fix for the same file twice in the same turn. (Or force it: ask for a fix, let it apply, then ask "apply that same fix again.")
2. **Second apply**: extension logs "Skipped idempotent apply for <file> (content unchanged)" — no disk write, no extra dropdown row.
3. If the second apply *does* produce different content (different diff), both applies should be reflected; the row should **update in place** rather than duplicating.

**Pass criteria:** dropdown has one row per file; repeated identical applies are no-ops.

---

## M12. R1 inline code-block fence normalization (P2)

**Why this matters:** R1 sometimes emits ```` ``` ``` ```` (close-fence immediately followed by open-fence, no newline between). The markdown parser flip-flopped and the code block visibly disappeared/reappeared during streaming.

**Steps:**
1. R1 prompt that typically produces consecutive code blocks: "Write a Python script, then write a separate Rust script that does the same thing."
2. Watch the streaming render. Code blocks should **not flicker** (appear → disappear → reappear).
3. Each code block renders as a proper dropdown.

**Pass criteria:** no mid-stream code-block flicker.

---

## M13. Local model end-to-end round-trip (P0)

**Why this matters:** M1 verifies the UI send-button gate flips correctly for local models. This scenario verifies the **full request path** — that the extension actually talks to the local endpoint, streams tokens back, and renders them like it does for DeepSeek. A local backend like Ollama exposes an OpenAI-compatible API at `http://localhost:11434/v1`; the registry's `apiEndpoint` field routes the request there instead of `api.deepseek.com`.

**Setup:**
- Install and start Ollama: `ollama serve` (default port 11434).
- Pull a small model: `ollama pull qwen2.5-coder:7b-instruct` (or whatever template matches).
- Run *Moby: Add Custom Model* → pick the Ollama template. Edit the `id` field in `settings.json` if needed to match the locally-pulled model tag.
- Confirm `apiEndpoint` in the entry points at `http://localhost:11434/v1` and `apiKey` is the placeholder `"ollama"`.

**Steps:**
1. Switch to the Ollama model in the dropdown.
2. Send a simple prompt: "Write a Python hello world."
3. **Watch for streaming tokens** in the chat — they should arrive progressively, not as a single dump.
4. Code block renders as a proper dropdown (click to expand; syntax highlighted).
5. Manual mode: verify the code-block actions (Diff / Apply / Copy) work — specifically that Apply lands the SEARCH/REPLACE block against a real file if the model emits one.
6. Check the Output channel ("DeepSeek Moby") — should show `[HTTP] POST http://localhost:11434/v1/chat/completions` (or similar), `[Timing] First token after Xms`, successful completion.
7. No DeepSeek-specific errors (wrong endpoint, 401, etc.).
8. Kill the Ollama server (`pkill ollama`) and send another message → extension should surface a reachability error gracefully (not silently hang).
9. Restart Ollama → next send recovers without needing extension reload.

**Pass criteria:** local backend round-trips work identically to DeepSeek from the user's perspective, including streaming, code blocks, edits, and tool-call-equivalent behaviors. Repeat the same for LM Studio and llama.cpp if time permits — each has its own transport quirks.

---

## M14. SearXNG web-search provider (P1)

**Why this matters:** covers Phase 2 of [web-search-providers.md](./completed/web-search-providers.md) (now marked completed). Validates that the provider abstraction works end-to-end with a non-Tavily backend, and that users can run the extension with zero cloud-search dependencies.

**Status (reconciled 2026-06-16):** the SearXNG provider has **shipped** — `SearxngClient` ([src/clients/searxngClient.ts](../../src/clients/searxngClient.ts)) is registered in [src/clients/webSearchProviderRegistry.ts:29](../../src/clients/webSearchProviderRegistry.ts), the `moby.webSearch.provider` enum includes `"searxng"`, and `moby.webSearch.searxng.endpoint`/`.engines` settings exist ([package.json:466-484](../../package.json)). Steps 1-9 and 12-14 below are now live and should be run. Steps 10-11 are still **not implemented**: there is no `nativeWebSearchEnable` translator, no `model-native` webSearch mode, and no "Search via" picker in the code — skip those two steps until that work lands.

**Setup:**
- Run a SearXNG instance locally. Easiest: `docker run -d --name searxng -p 8080:8080 searxng/searxng` (official image).
- Confirm `http://localhost:8080/search?q=test&format=json` returns JSON.
- In settings, set `moby.webSearch.provider` to `"searxng"` and `moby.webSearch.searxng.endpoint` to `http://localhost:8080`.
- Leave the Tavily key blank or set it — both providers should coexist via the registry; the active one is whichever `provider` is set to.

**Steps:**
1. Open settings popup → **"SearXNG Endpoint"** row shows with a green dot (endpoint reachable). Tavily's own row keeps its own labelling and dot (regression check on the plan doc's explicit "don't hide provider names" rule).
2. Open the web-search popup (button left of send) → **provider-specific section** renders. With SearXNG selected: endpoint field + engine checkboxes (google/bing/ddg/etc.), no basic/advanced depth toggle. Click **Test connection** → flashes green.
3. Switch provider setting to Tavily in the popup → popup re-renders with Tavily's basic/advanced + credits section, no engine checkboxes. Test connection works here too.
4. Back to SearXNG. Set web-search mode to `manual`, toggle the toolbar web-search button on.
5. Send a query that needs current info: "What's the latest version of Node.js?"
6. Extension logs `[WebSearch] SearXNG: N results for "..."` — results prepended to the system prompt. Model answers using them.
7. Switch web-search mode to `auto` on a tool-calling model (e.g. `deepseek-chat`).
8. Send: "Search the web for the React 19 release notes."
9. Model calls `web_search({ query: "..." })` → extension routes it through SearXNG → tool result comes back → model uses it.
10. On a `model-native` custom model where we have a `nativeWebSearchEnable` translator (Groq, if configured): open popup → **"Search via" picker** appears with two options (model's built-in / SearXNG). Default is "model's built-in" because the translator exists. Send a query → model uses its own search, SearXNG is not called. Flip the picker to "SearXNG" → next send routes through SearXNG via our `provider-tool` path; model's native search does not fire. Flip back to native → behavior returns.
11. On a `model-native` model *without* a translator (e.g., an OpenAI browse-capable entry): popup shows only the provider option (SearXNG/Tavily); the "model's built-in" choice is absent. Web search works via the provider path. No native request is attempted.
12. On a `webSearch: 'none'` model: both toolbar toggle and popup fully disabled with tooltip.
13. Stop SearXNG (`docker stop searxng`) → **Test connection** flashes red. Next live web-search request surfaces a connection error as a tool result (not a silent hang).
14. Switch provider back to `tavily` → Tavily path works as before (regression).

**Pass criteria:** SearXNG is a first-class alternative to Tavily across manual, auto-with-tool, and auto-with-XML dispatch paths. Provider switching is a settings toggle, not a reload. Tavily behavior is unchanged.

---

## M15, M19. V4 `run_shell` native-tool path (Phase 3.75)

These exercise the `run_shell` tool for native-tool-calling models (V4, V3 Chat, custom). All tests use a V4 model (flash or flash-thinking) with `shellProtocol: 'native-tool'`.

M16, M17, M18 and M20 were removed on 2026-07-31: `run_shell` routes through the *same* pipeline as R1's `<shell>` ([workspaceTools.ts:252](../../src/tools/workspaceTools.ts#L252)), so long-running detection, the `allowAllShellCommands` bypass, the ADR-0004 absolute-path block and the shellProtocol-gated tools array are all pinned by [reasonerShellExecutor.test.ts](../../tests/unit/tools/reasonerShellExecutor.test.ts) and [fidelity.test.ts](../../tests/unit/providers/fidelity.test.ts). What's left here is model behaviour, which no test can assert.

### M15. V4 model runs tests via `run_shell`

**Setup:** A workspace with a project that has tests (any language — Ruby rspec, Python pytest, Node mocha).

**Steps:**
1. Send: "Run the tests and tell me if they pass."
2. Verify model calls `run_shell` with the correct test command.
3. Command appears in the approval UI (ask mode) or executes automatically (auto mode).
4. Test output flows back into the conversation.
5. Model interprets the results and reports pass/fail.

**Pass criteria:** `run_shell` dispatches through the existing approval + execution pipeline; test output is visible in the shell-results dropdown.

### M19. Interrupt during shell execution

**Steps:**
1. On a V4 model, trigger a `run_shell` with `sleep 30 && echo done`.
2. Click Stop during the sleep.
3. Turn ends cleanly with `*[User interrupted]*` marker.
4. No partial shell output leaks into subsequent turns.

**Pass criteria:** Abort during `run_shell` cancels cleanly — same path R1 uses.

---

## M21–M24, M26–M27. V4 streaming tool calls (Phase 4.5)

M25 (V3 legacy `runToolLoop` path with `streamingToolCalls: false`) was removed on 2026-07-31 — it's a pure code-path switch, covered by [requestOrchestrator.test.ts](../../tests/unit/providers/requestOrchestrator.test.ts) and [fidelity.test.ts](../../tests/unit/providers/fidelity.test.ts).

### M21. Visible reasoning during tool decisions

**Steps:**
1. Send a creation-heavy prompt on V4-flash-thinking: "Build me a small web app."
2. Watch the thinking dropdown during the first iteration.
3. Reasoning text appears **before** the tool call resolves — not just at the end.
4. Check `[ApiCall]` log line: `reasoning_chunks > 0`.

**Pass criteria:** Thinking text streams live during the tool-decision phase (the whole point of Phase 4.5).

### M22. Multi-tool batch in one iteration

**Steps:**
1. Prompt V4-flash-thinking to perform multiple reads in one turn: "Read package.json and tsconfig.json."
2. Verify both `read_file` calls appear as separate tools in the same batch dropdown.
3. Both execute and return results correctly (no missing or merged calls).

**Pass criteria:** Multi-tool batches accumulate and dispatch correctly from streaming deltas.

### M23. Multi-iteration tool loop closes cleanly

**Steps:**
1. Send a prompt that requires multiple iterations: "Create a Python script, test it, fix any errors."
2. Verify the loop runs multiple iterations (visible as separate tool batch dropdowns).
3. Final iteration ends with `finish_reason: 'stop'` and a single history-save.

**Pass criteria:** Multi-iteration streaming loop terminates cleanly without orphaned batches.

### M24. Abort mid-streaming-tool-call

**Steps:**
1. Start a turn on V4-flash-thinking that will produce a tool call (e.g., building a large file).
2. Click Stop before the tool call's arguments finish streaming (`finish_reason: 'tool_calls'` hasn't been emitted yet).
3. Verify `*[User interrupted]*` marker appears.
4. No half-executed tool (partial arguments are discarded).

**Pass criteria:** Partial tool calls are discarded on abort; no half-baked file writes.

### M26. `reasoningEcho` round-trip — no live 400s (narrowed)

_Covered by tests: that the request body carries `reasoning_content` on prior assistant-with-tool-calls messages ([deepseekClient.streamChat.test.ts](../../tests/unit/deepseekClient.streamChat.test.ts), [requestOrchestrator.test.ts](../../tests/unit/providers/requestOrchestrator.test.ts)). Only the wire outcome needs eyes — whether the real API accepts what we send._

**Steps:**
1. Start a multi-turn conversation on V4-flash-thinking with tool calls.
2. Send a second message that triggers more tools.
3. Check logs — no `400` errors mentioning `reasoning_content must be passed back`.

**Pass criteria:** `reasoningEcho: 'required'` constraint satisfied against the live API across multi-turn tool loops.

### M27. Wall-clock reduction on no-tool turns

**Steps:**
1. Send a simple question on V4-flash: "What is 2+2?"
2. Check the `[ApiCall]` log — only one `streamChat` call, no `chat()` probe.
3. Compare wall-clock time against the pre-Phase-4.5 baseline (should be ~30–50% faster on no-tool turns).

**Pass criteria:** No duplicate generation on no-tool turns; single `streamChat` call.

---

## M28–M29. V4 end-to-end scenarios (Phase 5)

### M28. V4-flash plain chat (non-thinking, no tools)

**Steps:**
1. Select `deepseek-v4-flash`.
2. Send a simple question: "Explain the visitor pattern in 2 sentences."
3. Verify streaming response, no tool calls, clean finish.

**Pass criteria:** V4 non-thinking works as a drop-in replacement for V3 Chat.

### M28a. V4-flash-thinking single turn (no tools)

**Steps:**
1. Select `deepseek-v4-flash-thinking`.
2. Send a read-only question: "What does the visitor pattern optimize for?"
3. Verify reasoning content streams in the thinking dropdown during the response.
4. Verify final answer appears, no tool calls made, no 400 errors.

**Pass criteria:** Single-turn thinking mode works without tool involvement.

### M29. V4-pro-thinking multi-turn with tools

**Steps:**
1. Select `deepseek-v4-pro-thinking`.
2. Send: "Create a markdown file README.md with a project overview, then add a LICENSE file."
3. Verify multiple tool calls across iterations, reasoning streams live, edits apply.
4. Verify `reasoningEffort: max` is active (check log for `reasoning_effort=max`).
5. Switch to `high` via the model-selector pills → next request uses `reasoning_effort=high`.

**Pass criteria:** Pro-thinking end-to-end with max effort, tool loops, and effort toggle.

---

## M30. LSP per-language availability + reactive recovery (P0)

**Why this matters:** Phase 4 of [docs/plans/partial/lsp-integration.md](partial/lsp-integration.md) shipped a per-language `LspAvailability` service that gates the LSP tools (`outline`, `get_symbol_source`, `find_symbol`, `find_definition`, `find_references`) and feeds the system prompt's *"LSP works for: X. No LSP for: Y."* declaration. Five real-world recovery paths need eyeballing in a dev host because mocks can't reproduce cold rust-analyzer / language-server-not-installed scenarios.

**Setup:**
- Open a polyglot workspace with at least one language whose LSP is installed and one whose isn't (e.g. a Rails repo with `.rb` + `.ts`, or any project plus a Ruby file when `shopify.ruby-lsp` is uninstalled).
- Tail the *DeepSeek Moby* output channel — all LspAvailability log lines are prefixed `[LspAvailability]`.

**Steps:**

1. **Cold-start discovery.** Reload the window. Within ~30s of activation, look for:
   ```
   [LspAvailability] Discovery complete in <ms> — available=[…] unavailable=[…] untested=[…]
   ```
   The list should match what's actually installed (TypeScript almost always available; Ruby/Elixir/Rust depend on installed extensions + tools).

2. **Cold-LSP retry.** If a language's LSP boots slowly (rust-analyzer, gopls), the initial probe times out and reports unavailable. ~30s later you should see:
   ```
   [LspAvailability] Retrying probe for rust (…)
   [LspAvailability] rust now available after retry
   ```
   Send an LSP-aware question afterwards (e.g. *"outline src/main.rs"*) and verify the model uses `outline` rather than falling back to grep.

3. **Editor-focus retry.** With ruby still marked unavailable (e.g. ruby-lsp not yet installed), open a `.rb` file in the editor. Expect:
   ```
   [LspAvailability] ruby marked unavailable; editor focus triggers retry probe
   [LspAvailability] Retrying probe for ruby (…)
   [LspAvailability] ruby still unavailable after retry  (debug)
   ```
   Now install `shopify.ruby-lsp` (and its gem). Focus the `.rb` tab again. Within ~1s:
   ```
   [LspAvailability] ruby now available after retry  (info)
   ```

4. **System-prompt declaration updates per request.** With ruby in `available` after step 3, send any user message. In the request log (or via *Moby: Export Turn as JSON (Debug)*) confirm the system prompt contains `LSP works for: …, ruby` and the LSP tool definitions are attached. Without manually invalidating, edit the gem to break it and run *Moby: Refresh LSP Availability* — next request should drop ruby from `LSP works for:` and add it to `No LSP for:`.

5. **Timeout safety.** Hardest to provoke deliberately, easiest to verify visually with a misbehaving LSP. If a tool call (`find_symbol`, `find_definition`, etc.) takes >5s to return, the tool result must be:
   ```
   Error: LSP request timed out after 5s. The language server may be cold-starting, indexing, or hung. Try again in a few seconds, or fall back to grep + read_file for this query.
   ```
   The chat must NOT hang waiting for the LSP — the request should complete with the timeout-error tool result and the model proceeds (typically by falling back to grep). Closest natural reproduction: open a fresh huge Rust workspace, immediately ask the model to `find_symbol "main"` while rust-analyzer is still indexing.

**Pass criteria:**
- Discovery log matches the actual installed LSP picture (no false positives, no false negatives).
- Cold-LSP recovery happens within the 30s post-discovery retry OR on the next editor focus.
- System prompt declaration tracks `LspAvailability.getDeclaredAvailability()` per request — visible in exported turn JSON.
- A hung LSP returns a `timed out after 5s` error rather than stalling the chat indefinitely.
- `Moby: Refresh LSP Availability` command flushes + re-discovers.

**Failure modes to look for:**
- Discovery silently lists `untested=[…]` languages forever — means findFiles missed their extensions or `openTextDocument` failed; check `PROBE_FILE_GLOB` in [src/services/lspAvailability.ts](../../src/services/lspAvailability.ts).
- LSP tools advertised in the prompt for a language with no symbol provider — means `lspTools` capability is on but `available` list is wrong. Check `reportToolResult` is firing on every tool call.
- Chat freezes on tool execution and only Stop button recovers — the timeout wrapper isn't engaging; verify [src/utils/lspTimeout.ts](../../src/utils/lspTimeout.ts) is imported by every `executeCommand` site.

---

---

## Subagent web-search-digest — Phase 1 first ship (P0)

**Why this matters:** first subagent role lands. Routing happens inside `webSearchManager.searchByQuery`; main agent loop is unchanged. Off-by-default — must verify no behavior change when setting is absent / `"off"`, and a real digest when enabled. See [docs/plans/subagents.md](./subagents.md).

**Setup:**
- Have a Tavily key OR a configured SearXNG endpoint (`moby.webSearch.provider`). Web search mode = `auto`.
- DeepSeek API key set (the V4-flash-thinking subagent uses it).

**S1. Setting off → no behavior change.**
1. Confirm `moby.subagents` is unset OR `"web-search-digest": "off"`.
2. Run a turn that triggers `web_search` (e.g. *"Search the web for the latest TypeScript 6 release notes."*).
3. Watch the Tool dropdown: web search result text should match today's `formatSearchResults` output (header line, separator, per-result title/URL/content blocks).
4. *Moby: Show Logs* → no `[Subagent]` lines. Trace export shows no `subagent.route` events.

**S2. Setting on → digest replaces raw output.**
1. Add `"moby.subagents": { "web-search-digest": "deepseek-v4-flash-thinking" }` in user settings.
2. Run the same turn from S1.
3. Tool dropdown's web search result should now show the digested format: each entry includes a `Why relevant: ...` line, plus a trailing `(Subagent considered N results; M omitted as less relevant.)` note when applicable.
4. Logs include `[WebSearch] Tool-triggered search complete: ... (digested by subagent)`. Trace export contains a `subagent.route` span with `validationResult: 'ok'` and a `digestBytes` value smaller than `inputBytes`.

**S3. Sub failure falls back gracefully.**
1. Temporarily set `"web-search-digest": "deepseek-chat"` (a model that does NOT declare `subagentRoles: ['web-search-digest']`).
2. Run the same turn.
3. Tool dropdown's web search result should show the raw `formatSearchResults` output unchanged. Main response should be normal — model has no idea routing was attempted.
4. Logs include `[Subagent] Model "deepseek-chat" is not declared for role "web-search-digest". Falling back to raw input.` Trace export does NOT contain a `subagent.route` span (router exits before opening one in this branch).

**Pass criteria:** all three scenarios behave as described, no regressions in non-search turns, and the main model's behavior is identical between S1 and S3 (proves invisibility of routing failures).

---

## Subagent web-search-digest — manual-mode routing (P0)

**Why this matters:** Phase 1 first ship only wired the auto-mode `web_search` tool path. Manual ("forced") mode uses a separate entry point (`webSearchManager.searchForMessage`) and was bypassing routing entirely. Phase 1 polish fix wires the router into manual mode too. See [docs/plans/subagents.md](./subagents.md) — "Phase 1 polish".

**Setup:** same as the prior P0 entry (Tavily key OR SearXNG endpoint, web search mode `manual`).

**S1. Manual mode + subagent enabled → digest replaces formatMultiSearchResults output.**
1. Set `"moby.subagents": { "web-search-digest": "deepseek-v4-flash-thinking" }`.
2. Toggle web search to **manual** mode in the popup, then click the search toggle so it's enabled.
3. Type a prompt that's a question (e.g. *"latest news in jquery"*). Send.
4. Logs include `[WebSearch] Manual-mode results digested by subagent`. Trace export contains a `subagent.route` span with `validationResult: 'ok'`.
5. The injected web search context (visible via *Moby: Export Turn as JSON*) shows the digest format (per-entry `Why relevant:` lines + trailing `(Subagent considered N results...)` note when applicable), not the raw `formatMultiSearchResults` output.

**S2. Manual mode + subagent off → unchanged behavior.**
1. Set `"moby.subagents": { "web-search-digest": "off" }` (or remove the key).
2. Repeat the manual-mode search from S1.
3. Injected web search context matches today's `formatMultiSearchResults` output (header + dedup'd results, no `Why relevant:` lines, no subagent footer).
4. No `[Subagent]` log lines, no `subagent.route` trace span.

**Pass criteria:** S1 digests, S2 doesn't. Both produce coherent main-model responses.

---

## Scroll investigation (not yet a test, still an audit item)

See the scroll-audit findings in conversation history. Top suspect is that any mouse movement during streaming breaks auto-scroll (via [ScrollActor.ts:309-324](../../media/actors/scroll/ScrollActor.ts#L309-L324)), and when combined with a large content jump (code block landing), the user can end up >100px from the bottom with `_userScrolled=true`, locking out automatic re-engagement.

Before fixing, instrument `handleContentResize()` and reproduce: start a turn that will produce a code block, move the mouse during streaming, check whether the `_userScrolled` flip is the culprit.

Not a pass/fail scenario yet — investigation only.

---

## M31. Active-plan injection carries the `.moby-plans/` path (P1)

**Why this matters:** the plan feature stores files in `.moby-plans/` but the model was only ever told the plan's bare filename (`## cobweb_update.md`) via the injected active-plan context — never the directory. Asked to "save/update the plan file," the model resolved the bare name to the **workspace root** and silently created a stray copy there (`write_file`/`createFile` auto-creates the parent dir, so no error), leaving the real `.moby-plans/<name>.md` untouched. Fix: [planManager.ts](../../src/providers/planManager.ts) now surfaces the workspace-relative path (`.moby-plans/<name>`) in both the system-prompt orientation block (`getActivePlansContext`) and the recency reminder (`getActivePlanReminder`), plus an explicit "write to that exact path, not the repo root" instruction.

**Setup:**
- Open a workspace, create a plan via the plans UI (*New Plan*) — this writes an empty template to `.moby-plans/<name>.md` and auto-activates it.
- Use a chat/V4 model (has `write_file`/`edit_file`).

**Steps:**
1. Ask the model to draft a plan for some task, then in a follow-up turn: *"save that plan into the plan file."*
2. **Pass:** the model writes to `.moby-plans/<name>.md` (the active plan file updates in place). **Fail (old bug):** a same-named file appears at the repo root and the `.moby-plans/` file stays empty.
3. Sanity-check the injected context via *Moby: Export Turn as JSON (Debug)* or logs: the `--- ACTIVE PLANS ---` block heading should read `## .moby-plans/<name>` and the `--- ACTIVE PLAN (reminder) ---` line should name `.moby-plans/<name>`.

---

## M32. History restore parity: modified files + no duplicate code dropdowns (P1)

**Why this matters:** the live render path and the history-restore path diverged (ADR 0003 says they should be identical). Two root causes, both fixed:
1. **Missing modified files.** `write_file`-created and shell-touched files only populated the live `autoAppliedFiles` side-channel (`onAutoAppliedFilesChanged` → `diffListChanged`); they never fired `onCodeApplied`, the sole producer of a *persisted* `file-modified` event. So they showed live but vanished on restore. Fixed by a new `diffManager.onFileRegistered` event fired from all four `register{Tool,Shell}{Created,Modified,Deleted}` methods, which [requestOrchestrator.ts](../../src/providers/requestOrchestrator.ts) persists as `file-modified` structural events. (`edit_file` already persisted via the diff engine.)
2. **Duplicated code dropdowns.** `text-append` keeps the raw ``` fence *and* a separate `code-block` event is extracted from the same text. The live webview stream never emits `code-block` events, so live renders one dropdown (from the text via `formatContent`); restore replayed the persisted `code-block` segment too → a second dropdown. Fixed by making the `code-block` case in [VirtualMessageGatewayActor.ts](../../media/actors/message-gateway/VirtualMessageGatewayActor.ts) a no-op (the fence is already in the text segment).

**Setup:** run a turn that (a) creates a file via `write_file`, (b) modifies a file via a shell command, (c) edits a file via `edit_file`, and (d) emits at least one fenced code block. Note the live "Modified Files" dropdown contents and the number of code-block dropdowns.

**Steps:**
1. During the live turn: confirm the Modified Files dropdown lists the write_file, shell, and edit_file targets, and each code block shows exactly one dropdown.
2. Switch to another session, then reload this one from the history sidebar (restore path).
3. **Pass:** the restored turn shows the **same** Modified Files (all three kinds, not just edit_file) and each code block still shows **exactly one** dropdown. **Fail (old bug):** write_file/shell files missing from the dropdown, and/or code blocks doubled.
4. Also restore a turn that deleted a file (via tool or shell) — it should show with `deleted` status, not vanish.

---

## M33. History modal: delete removes the row instantly + batched-broadcast fix (P1)

**Why this matters:** user report — deleting a session from the history modal didn't remove the row from the list until the modal was closed and reopened. Two fixes, one direct and one root-cause:

1. **Optimistic removal (direct).** `confirmDeleteSession` in [HistoryShadowActor.ts](../../media/actors/history/HistoryShadowActor.ts) previously only posted `deleteSession` and relied entirely on the extension's `historySessions` echo to re-render — a single point of failure with no local fallback. It now drops the row from `_sessions`/`_filteredSessions` and calls `updateHistoryList()` immediately (mirroring `cancelDeleteSession`); the echo still arrives and reconciles.

2. **Batched-broadcast correctness (root cause).** [EventStateManager.ts](../../media/state/EventStateManager.ts) `flushPendingBroadcasts` merged changed keys from *all* pending publishes under a single `lastSource`, then `broadcast()` skips the source actor for *every* key it's given. So an actor that co-published any key in the same rAF frame was wrongly skipped for keys **other** sources published — dropping updates it subscribes to (and, symmetrically, echoing an actor its own publish). The history modal's `open()` publishes `history.modal.visible` in the same frame as an incoming `history.sessions`, so the list could render stale until a reopen. Fixed by grouping pending broadcasts **by source** so each broadcast's skip is correct. Deterministic regression test: [EventStateManager.batching.test.ts](../../tests/unit/state/EventStateManager.batching.test.ts) (only reproduces with `batchBroadcasts: true`, the production default — the rest of the suite runs synchronous).

**Steps:**
1. Open the history modal with ≥2 sessions. Delete one via ⋮ → Delete → Yes.
2. **Pass:** the row disappears immediately, no reopen needed; the footer count decrements. Delete down to zero → "No chat history found" shows without reopening.
3. Delete the currently-active session and a non-active session — both remove instantly.
4. Reload the window, open the history modal → the list populates on the first open (not blank-until-reopen).

---

## M34. Attachment persistence + replay (ADR 0014) (P0)

**Steps 1–3 discharged 2026-08-04** (driver pass, real VS Code + real DB). Step 1: the model answered from the attachment. Step 2: the user message carried **exactly one** `--- Attached Images ---` block — no double-inject. Step 3: after the webview was disposed and recreated, the follow-up request still carried the full digest, proven in the wire log rather than inferred from the answer. **Still owed: steps 4 (fork), 5 (>256KB truncation), 6 (dedupe), 7 (blob GC)** — all four need either a real fork or DB observation the driver can't do.

**Why this matters:** attachments were never persisted — `recordUserMessage` dropped them and the `--- Attached Files ---` block was appended to the ephemeral per-request array. A reloaded session rebuilt model context *without* the attachment, silently differing from the conversation that actually happened. ADR 0014 persists bodies as content-addressed blobs and makes `getSessionMessagesCompat` the single place the context block is materialized. Unit tests pin byte-identical replay, exactly-once emission, fork carry-over, and GC — but nothing exercises the real DB file, a real reload, or the webview's restored view, which is precisely the path that used to break silently.

**Setup:** a workspace with a text file of a few KB. Tail the *DeepSeek Moby* output channel.

**Steps:**
1. New chat. Attach the text file, send a message that requires reading it (e.g. *"summarize the attached file"*). Model answers using the content — confirms the block still reaches the model now that the live injection is gone.
2. *Moby: Export Turn as JSON (Debug)* → the user message's context contains **exactly one** `--- Attached Files ---` block. **Fail (the double-inject regression):** two blocks.
3. Switch to another session, then restore this one from the history sidebar. Ask a follow-up that depends on the attachment (*"what was the third bullet in that file?"*). **Pass:** the model still knows. **Fail (old bug):** it has no idea what file you mean.
4. Fork the session at that turn → same follow-up → still answered.
5. Attach a file larger than 256KB. **Pass:** the model sees the head of the file plus a `[... truncated: N of M bytes omitted ...]` marker, and says so if asked. Logs show `[Attachments] Truncated "<name>" for persistence`.
6. Attach the *same* file twice in one session → only one row lands in `attachment_blobs` (content-addressed dedupe). Check via the DB or by confirming no size jump.
7. Delete the session from the history modal → its blobs are collected (`[AttachmentBlobStore] Collected N orphaned blob(s)` in the log). Delete a *forked* session while the parent survives → blobs are **kept**, and the parent's attachment still replays.

**Pass criteria:** the model's view of an attachment is identical live, after reload, and after fork; the block appears exactly once; oversized bodies truncate visibly; blob lifetime follows event lifetime in both directions.

**Note on the migration:** this run upgrades the database v1 → v2. Additive-only, but one-way — a DB touched by this build then opened by an older build loses blob rows.

---

## M35. Image attach — capture, downscale, chip (image-describe Phase 1) (P1)

**Steps 2 and 6 discharged 2026-08-04** (headless Chromium, real canvas). A 7MB source PNG became a 107.4KB chip with a rendered thumbnail — the downscale and WebP encode genuinely ran. A file that isn't a decodable image was rejected with *"Could not read … as an image"* and **no chip added**. **Still owed: steps 1 (picker offers images), 3 (mixed batch), 4 (remove ×), 5 (`.gif`/`.bmp`), 7 (enormous image), 8 (no data URI in the event JSON — though M38 step 2 now covers the same claim).**

**Why this matters:** the file picker now accepts `.png/.jpg/.jpeg/.webp/.gif/.bmp`. The webview downscales to a 1024px longest edge, re-encodes to WebP q0.8, and enforces a 1.5MB cap *after* re-encoding (a clipped image decodes to garbage, so oversize is rejected rather than truncated). Unit tests mock the canvas — happy-dom has no real encoder — so the actual downscale, the WebP encode, and the thumbnail rendering have never run.

**Interim behaviour, expected:** nothing routes the image to a model yet (that's phase 3). The image is stored and shown as a chip; the model is told nothing about it. Don't file that as a bug.

**Steps:**
1. Click attach → the picker offers image files alongside source files.
2. Attach a large screenshot (>2MB, e.g. a full 4K capture). **Pass:** a chip appears within a beat showing a **thumbnail of the image**, its name, and a size in the tens-to-low-hundreds of KB — i.e. the downscale ran. **Fail:** multi-MB size, or a 📄 icon instead of a thumbnail.
3. Attach a text file in the same batch → it still shows the 📄 icon and its own size. Both chips coexist.
4. Remove the image chip via × → it disappears; the text chip is unaffected.
5. Attach a `.gif` and a `.bmp` → both attach (canvas decodes them; they re-encode to WebP).
6. Rename a non-image file to `.png` and attach it → a VS Code error notification reads *"Could not read … as an image"*, and **no chip is added**.
7. Attach an enormous image (e.g. a 20000×20000 PNG, if you can produce one) → either it attaches downscaled, or a *"too large to attach"* notification appears. Never a silent no-op.
8. Send a message with an image attached → the turn sends normally and the model responds to the text. Reload the session → the turn restores. Check *Moby: Export Turn as JSON*: the persisted attachment carries a `blobId` and a small `bytes` value, **not** a base64 data URI.

**Pass criteria:** images downscale visibly, chips render thumbnails, non-images are rejected loudly, and no data URI ever lands in the event JSON.

---

## M36. Drag-and-drop attach (Phase 1b) (P1)

**Partially discharged 2026-08-04** (driver pass): a synthesized `DataTransfer` carrying real `File` objects was dropped on the input box **in a real VS Code instance**, and the image attached, downscaled, digested, and persisted end to end — so the handler and the image branch work against the live extension, not just a mock. A three-file drop also confirmed the new drop-order guarantee. **This does not touch the OS or Explorer payloads, which is the whole risk of this item** — steps 1–3 and 7–10 still need real drags, and **step 4 (the off-target drop guard) is untouched and remains the dangerous one**: an unhandled drop navigates the frame and blanks the chat.

**Why this matters:** the automated tests synthesize a `DataTransfer` and dispatch `drop`, which exercises our handler, the image-vs-text branch, the highlight counter and the navigation guard. **Nothing automated can cross the real OS → webview boundary**, and nothing can reproduce what the VS Code Explorer actually puts on a drag payload — the `text/uri-list` round-trip is built against a documented assumption that has never been observed running.

**The dangerous failure mode is step 4.** An unhandled drop makes the webview frame navigate to the dropped file, blanking the chat and losing the in-flight turn. The document-level guard exists solely to prevent that.

**Steps:**
1. Drag an image from the OS file manager onto the **input box**. Chip appears with a thumbnail; size is tens-to-low-hundreds of KB (the downscale ran).
2. Drag a source file from the OS file manager onto the input box → 📄 chip with its name. Send a message → the model can quote the file's contents.
3. Drag a file **from the VS Code Explorer** onto the input box → same result. This is the `text/uri-list` path: the webview can't read it, so the extension does. Try both a text file and an image (e.g. `media/icon.png`).
4. **Drag a file over the transcript / header / anywhere that is not the input box, and drop it.** Nothing should attach — and critically **the chat must not disappear or navigate away**. If the panel goes blank, the guard isn't engaging.
5. While dragging over the input box, move the pointer across the textarea and over existing chips. The dashed highlight must stay **steady**, not flicker — that's the depth counter.
6. Drag over the input box then drag back out without dropping → highlight clears.
7. Drop a **folder** from the Explorer → warning notification, nothing attached.
8. Drop a very large file (>10MB) → warning naming the 10MB limit, nothing attached.
9. Drop several files at once (mixed image + text) → all attach, correct chip types.
10. Regression: the paperclip picker still works, and dropping still works after switching sessions (listeners survive re-render).

**Pass criteria:** both drop sources attach, off-target drops are inert and never navigate, the highlight is steady, and folder/oversize cases warn instead of failing silently.

**Not implemented, deliberately:** modifier keys. Shift+drop does nothing special — plain drop attaches, that's the whole interaction.

---

## M37. Image describe — vision digest end to end (Phases 2–3) (P0)

**Largely discharged. S3 is the only substantive item left, and it needs a real VL backend.**

**2026-08-03** (dev-host, `kimi-k3`): **S2** — two routes, `validationResult: 'ok'`, digest reached the main model, accurate unprompted description on both a `deepseek-v4-flash-thinking` main and a `kimi-k3` main.

**2026-08-04** (driver pass, fake dual-role backend), asserted against the wire log:

- **S1** — with `moby.subagents` unset: **zero** vision calls, and the main model received `[Image "shot-1.png" was attached but could not be described — no vision backend is configured (set \`moby.subagents.image-describe\`). You cannot see this image; say so rather than guessing at its contents.]`
- **S4** — pointed at a model declaring the role but not `acceptsImages`: **zero requests reached it**, so a 400 is structurally impossible, and the placeholder named `acceptsImages`.
- **S5** — after a webview dispose/recreate, the follow-up request still carried the full digest.
- **S6** — three images produced three concurrent vision calls, each carrying its own `image_url`, resolving into one main turn.
- **The headline pass criterion, hard:** across every main-model request in the pass, **zero** array content, **zero** `image_url`, **zero** base64 in any string.

**Still owed: S0** (the four picker states — cheap, do it while you're in there) and **S3** (below). Two costs observed and tracked in CLAUDE.md rather than here: the digest blocks the turn for **15–20s** on Kimi (the `thinkingMode: 'disabled'` no-op), and a Kimi *main* pays that twice via the legacy non-streaming probe.

**Why this matters:** the whole point of the feature. Everything up to now stored and displayed images; this is where an attached image finally reaches the model — as a *text digest* produced by a separate vision model, since DeepSeek's API is text-only. Two things no test can check: whether a real VL backend honours `jsonMode` (the plan's open empirical question), and whether the digests are actually *good enough* to answer questions from.

**Setup:** add a vision-capable custom model in `moby.customModels` — must declare `"acceptsImages": true` and `"subagentRoles": ["image-describe"]`. Worked example is SiliconFlow `deepseek-ai/deepseek-vl2`. Then pick it in **Settings → Image Description (Vision)** (or set `"moby.subagents": { "image-describe": "<id>" }` by hand).

**S0. The picker.**
1. Before adding any vision model, open the settings popup → the Image Description section reads *"No vision-capable models registered"* with the required JSON keys. No empty dropdown.
2. Add the vision model to `moby.customModels`, reopen → it appears in the dropdown. Text-only models (Chat, Reasoner, a custom text model) must **not** appear.
3. Select it → `moby.subagents.image-describe` updates in settings.json. Reopen the popup → the selection persisted.
4. Select **Off** → the setting becomes `"off"` (not empty), and attaching an image falls back to the S1 placeholder.

**S1. No backend configured → explicit placeholder.**
1. Leave `moby.subagents.image-describe` unset. Attach a screenshot, ask *"what does this show?"*
2. **Pass:** the model says it cannot see the image and names the setting. **Fail:** it hallucinates a description, or ignores the image entirely.

**S2. Backend configured → real digest.**
1. Attach a screenshot of a UI with visible text. Ask *"what does the error message say?"*
2. Status shows **"Analyzing image..."** while routing, then clears.
3. **Pass:** the model quotes the error text accurately. That text came through the digest's `text` field.
4. *Moby: Show Logs* → a `subagent.route` span with `role: image-describe`, `validationResult: 'ok'`.

**S3. jsonMode on the VL backend — ANSWERED for Kimi 2026-08-03, still open for other backends.**

Two `image-describe` routes on `kimi-k3` both returned `validationResult: 'ok'` (digestBytes 975 and 1,396). The per-role `jsonMode` opt-out contingency was **not** built. What remains is confirming the same on a *second* backend, and reading the new recovery label.

1. Check the route span for `parse-fail` or `schema-fail`.
2. Read `jsonRecovery` on a successful span: `none` = the backend honoured `response_format`; `fence` or `brace-scan` = it did not and `tolerantJsonParse` covered for it (still a pass, but the signal that matters). An info log names the recovery when it fires. **Before this field existed a recovered fence was indistinguishable from clean JSON** — which is why the Kimi run above can't say which happened.
3. **If `fence`/`brace-scan` is persistent on a backend**, revisit the per-role `jsonMode` opt-out plus a plain-text `formatForMain` — see the plan's risk list.
4. Worth one route against SiliconFlow `deepseek-vl2` before treating this as settled — one backend is not a population.

**S4. Ineligible model → refuses rather than 400s.**
1. Point `moby.subagents.image-describe` at a text-only model that declares the role but not `acceptsImages`.
2. **Pass:** placeholder mentioning `acceptsImages`, log line naming it, and **no 400 in the logs** — we must never send an `image_url` block to a text-only backend.

**S5. Replay (the reload-drift guard).**
1. With a backend configured, attach an image and get an answer.
2. Switch sessions, restore this one, ask a follow-up about the image (*"what colour was the button?"*).
3. **Pass:** the model still knows — it's reading the persisted digest. **Fail:** it has no idea, meaning the digest didn't persist.
4. Fork at that turn → same follow-up → still answered.

**S6. Multiple images + failure isolation.**
1. Attach three images in one turn → all three digests appear; they resolve concurrently, so this should not take 3× one image.
2. Attach one valid image and one that will fail (e.g. point at an unreachable endpoint mid-turn) → the good one still describes, the bad one becomes a placeholder, **the turn still completes**.

**Pass criteria:** an attached image reliably reaches the model as usable text, failures are always named rather than silent, no `image_url` ever reaches the main model, and digests survive reload and fork.

---

## M38. Archive rendition — the silent one (Phase 4) (P0)

**DISCHARGED 2026-08-04 except step 6** (headless Chromium for the encode, real VS Code + real DB for what got stored). A 3200×1800 source produced a **512×288** archive at **35,070 bytes** against a **110,010-byte** subagent copy — markedly smaller (step 3), aspect-correct rather than squared (step 4). A 200×150 image stayed 200×150, not upscaled (step 5). The restored transcript served that thumbnail with an intrinsic **512×288**, which is direct evidence the archive — not the 1024px copy — is what reached the table (step 2), and the digest still replayed afterward (step 7). `attachmentContext.ts:84` prefers `archive.dataUrl` with a logged fallback, confirming the mechanism.

**Still owed: step 6 (attach the same image twice → one row in `attachment_blobs`).** Content-addressed dedupe has unit coverage but was never observed against a real SQLCipher file.

**Why this matters:** the webview now builds **two** copies of every attached image from one decode — a ~1024px copy the vision subagent reads (**never persisted**) and a 512px archive (**the only one stored**). Getting this backwards is invisible: everything works, transcripts just quietly bloat until hydration crawls. Unit tests pin which rendition reaches the table, but nothing exercises real canvas encoding, so the actual byte sizes have never been observed.

**Steps:**
1. Attach a large screenshot (>2MB). Chip shows a thumbnail; the size on the chip is the **subagent** copy (expect low hundreds of KB).
2. Send the turn, then run *Moby: Export Turn as JSON (Debug)*. The persisted attachment must carry **`blobId`, `bytes`, `width`, `height`** and **no** `content` field — no base64 anywhere in the event JSON.
3. **`bytes` should be markedly smaller than the chip size** — the 512px archive, not the 1024px copy. If they're equal, the archive fell back (a `[Attachments] No archive rendition` warning will say so).
4. `width` should be ≤512 with the aspect ratio preserved — a 16:9 screenshot gives roughly 512×288, **not** 512×512.
5. Attach a small image (e.g. 200×150). It must **not** be upscaled — `width`/`height` stay 200×150.
6. Attach the same image twice → one row in `attachment_blobs` (content-addressed dedupe still holds with the archive).
7. Reload the session → the digest still replays (Phase 3 behaviour must be unaffected).

**Pass criteria:** only the 512px archive is stored, dimensions are recorded and aspect-correct, small images are untouched, and no base64 ever appears in `events.data`.

---

## M39. Transcript thumbnails — live/restore parity + lazy blob fetch (Phase 5) (P0)

**Partially discharged 2026-08-03** (headless harness against the built bundle, `/verify` Handle 1): restore-path render from metadata, reserved dimensions, exactly-one `requestAttachmentBlob` per shared blob, blob reply filling every referencing turn, no-reflow on arrival, image-only turns visible, no re-fetch. **The run also caught and fixed a real bug:** a blob whose intrinsic ratio disagrees with the persisted metadata resized the box on load (`height: auto` let the intrinsic ratio win) — thumbs are now CSS-locked unconditionally and a mismatch crops via `object-fit` instead.

**Steps 1–2 discharged 2026-08-04** (driver pass, real VS Code + real DB): the live turn rendered a thumbnail at 128×72, and after a webview dispose/recreate the same turn rendered the **same thumbnail at the same 128×72**, with an intrinsic 512×288 fetched from a real SQLCipher blob. That is live/restore parity across a real reload — the failure mode this phase was most exposed to.

**Still owed: steps 3 (no reflow on a long session), 4 (scroll-recycle → no second fetch), 5 (fork), 6 (same image twice), 7 (GC), 8 (pre-phase-5 sessions), 9 (legacy 1024px rows).**

**Why this matters:** a restored user turn now renders image attachments as thumbnails. Live and restore share one render path by design, but the phase's whole risk is that live testing can't catch a restore-only divergence — and no automated test crosses a real reload with a real DB. The lazy fetch (`requestAttachmentBlob` → `attachmentBlob`) has also never run against real SQLCipher blobs, only mocks.

**Setup:** vision backend optional (thumbnails render regardless of digest routing). Attach any image.

**Steps:**
1. Attach an image and send. **The user turn in the transcript shows a thumbnail chip** (not just a name tag) — this is the live path, drawn from the composer's 512px archive copy. A text file attached in the same turn shows a name tag beside it.
2. Note the thumbnail's rendered size. Switch to another session, restore this one. **Pass:** the same turn shows the same thumbnail at the same size. **Fail:** name tag only, doubled chips, or a blank box that never fills.
3. Watch for reflow: on restore of a long session, scroll so the image turn enters the viewport. The thumbnail box must be reserved at its final size *before* the image paints — no visible layout jump when bytes arrive.
4. Scroll the image turn far off-screen and back (virtual list recycles at ~20 turns). The thumbnail must re-render — and the log must show **no second** `requestAttachmentBlob` for the same blob (cache hit).
5. Fork the session at or after the image turn → the forked transcript shows the thumbnail too (blob shared by hash).
6. Attach the same image twice in two turns → both render; only one fetch on restore.
7. Delete the session that owns the blob while a fork survives → the fork still renders the thumbnail (GC keeps referenced blobs).
8. Old sessions (pre-phase-5) restore with name tags only — no errors from missing attachment metadata.
9. **Legacy image rows** (attached between phase 1 and phase 4, i.e. before the archive rendition existed): these persisted the full ~1024px copy with no dimensions. On restore they render a fixed 64×64 box (cropped via object-fit, CSS-locked — must NOT resize when bytes arrive) and the fetched blob can be up to 1.5MB — watch for a noticeable stall on a session with many of them.

**Pass criteria:** live and restored turns are visually identical, placeholders reserve exact dimensions, each blob is fetched at most once per session view, and forks/dedupe/GC behave per ADR 0014.

---

## M40. Release-gate fixes — real-provider residuals (P1)

**Why this matters:** all five release-gate bugs are fixed and verified against a **fake** OpenAI-compatible server in a real VS Code instance (2026-08-03 `/verify`: streamed turn end-to-end, `temperatureFixedValue` on every wire request, 401 naming the custom host + *Set Custom Model API Key*, and the 30s hung-stream watchdog self-terminating with a clean recovery send). What a fake server cannot prove is real-provider behaviour:

1. **`disableThinkingParam` against a real knob.** Add the provider's actual off-param to a custom entry (e.g. a Qwen-style `{"enable_thinking": false}`), point a subagent role at it, and confirm the backend honours it — reasoning chars ≈ 0 on the route span and the digest latency drops accordingly. A provider that 400s on the declared param is the failure to catch.
2. **Moonshot streams tool deltas?** Add `"streamingToolCalls": true` to a Kimi entry, run a tool-using turn, and verify tool calls stream (single pipeline, no probe). If Moonshot doesn't stream them, the turn breaks — that's why the shipped templates don't enable it. On success, update the templates.
3. ~~**Kimi temperature pin.**~~ **DISCHARGED 2026-08-04 (dev-host, real Moonshot):** with the global temperature at 0.5 and `temperatureFixedValue: 1` on the entry, the send succeeded — Moonshot rejects any non-1 temperature, so the wire can only have carried the pinned value. Future runs are explicit: the client now logs `[Temperature] Pinned to N for <model> (global setting is M)` whenever the pin overrides a differing global.
4. **Watchdog against a real slow provider.** A reasoning model that legitimately takes >30s before its FIRST streamed byte (zero chunks, no keep-alives) would now be cut off at 30s and read as a hung stream. Kimi's first token came at ~10s; if any configured provider gets cut, the watchdog needs to become configurable rather than reverted.

**Pass criteria:** declared knobs verified against their real providers; no legitimate slow provider tripped by the watchdog.

---

## M41. Phone drawing → composer attach + availability gating (P1)

**Why this matters:** the freeform `/draw` page is back after being parked pre-vision, and drawings now enter the same pipeline as picked/dropped images. Unit tests drive the real HTTP server and the gateway routing, but nothing automated crosses a real phone browser, the QR flow, or the canvas touch surface — and the whole feature is gated on live config, which only a dev host exercises end to end.

**Flatten-to-white discharged 2026-08-04** (headless Chromium driving the real `/draw` page): a drawn stroke exported with **zero transparent pixels across all 341,040**, all four corners opaque white, stroke intact. Everything else below needs the phone.

**Setup:** vision subagent configured (e.g. your kimi entry); *Moby: Start Drawing Server*; phone on the same LAN (or WSL2 port-forward per the popup).

**Steps:**
1. QR popup shows **"ASCII editor + freeform draw"** while the subagent is set. Set the picker to Off, stop/start the server popup → hint flips to **"ASCII editor only…"**.
2. With the subagent ON: phone loads the ASCII editor; the pencil (Draw Mode) button is present → tap → canvas page. Draw something, Send → **a chip appears in the composer** (thumbnail, `drawing-<timestamp>.png`), nothing auto-sends. **Check the thumbnail's background is white, not the chat's dark background showing through** — the canvas is transparent where undrawn, and the flatten-on-export exists to stop that. Verified headless; this is the real-device confirmation.
3. Send the message → digest routes ("Analyzing image…"), model describes the drawing. **Ask it what colour the background is** — a transparent export that slipped through would read as black or dark grey. Reload the session → the turn shows the drawing's thumbnail (phase-5 path).
4. With the subagent OFF: reload the phone page → pencil button gone; `/draw` typed directly redirects to the ASCII editor.
5. **Stale-page race:** open `/draw` with the subagent ON, then turn it OFF in VS Code, then hit Send on the phone → the button shows "!" and an alert names the fix ("No vision model is configured…"). Nothing lands in the composer.
6. ASCII flow regression: ASCII editor Send still stages the fenced diagram in the composer regardless of the subagent setting.

**Pass criteria:** drawings become ordinary image attachments end to end; availability is visible at the QR popup, the page buttons, and the upload gate; the ASCII editor is never gated.

---

## M42. Non-native custom models skip the tool loop (P1)

**Why this matters:** the 2026-08-04 verify pass found that any custom entry declaring `toolCalling: 'none'` was entering `runToolLoop` anyway. The client only attaches tools for native tool callers, so that probe went out with no tools, could never return a tool call, and its entire answer was discarded when the streaming pass regenerated it — **two billed generations per turn, every turn**. The branch is now gated on native tool calling.

Confirmed against a fake backend (four main-model requests for a two-turn session became two) and pinned by a unit regression. What neither covers is a **real** non-native provider actually producing a good turn on the changed path — the shipped `llama.cpp Server` template is the one built-in affected, and local models are a supported audience (M1, M13).

Two consequences to watch for, not just the token saving:

- **The ADR 0011 verification gate no longer runs for these models.** They now match R1, which was always outside it, and the ADR's scope was always "the native-tool loops". But if you rely on Auto mode catching a broken build with a local model, that backstop is gone — that is the change most likely to surprise someone.
- **DSML recovery no longer applies to them.** DSML is a DeepSeek V3 text-format quirk and V3 is native, so this should be a no-op; it is listed because it was the one behaviour the removed path also provided.

**Steps:**
1. Register a local model with `"toolCalling": "none"` (the **llama.cpp Server** template, or Ollama with the flag flipped). Point `moby.model` at it.
2. Send a plain question. **Pass:** one streamed answer, and *Moby: Show Logs* shows **one** `[ApiCall]` for the turn. **Fail (the old behaviour):** two calls, the first non-streaming.
3. Ask for a file edit. The model should answer with a SEARCH/REPLACE block and the edit should apply normally — the tool loop was never what drove edits for these models.
4. Compare wall-clock against 0.6.1 on the same prompt. It should be roughly halved.
5. In Auto mode, have it make an edit that breaks the build. **Expected:** the turn completes without the verification gate re-injecting feedback. This is now correct-by-design, not a regression — confirm it doesn't manifest as something worse (a silent half-edit, a turn that hangs).

**Pass criteria:** one generation per turn, edits still land, and the absent verification gate degrades gracefully.

---

## M43. Composer autocomplete — typed invocation (ADR 0015) (P0)

**Why this matters:** `/` commands, `@` files and `:` emoji in the composer. Phases 1–5 have shipped and the automated coverage is unusually deep for a webview feature — 133 unit tests plus 37 harness specs driving the built bundle in real Chromium, including layout geometry. So this entry deliberately does **not** re-walk what those cover. What is left is the residue no tier can reach: a real IME, real fonts, the real VS Code sidebar's proportions, and cross-talk with the files popup against a real workspace.

Two of these matter more than the rest. **S1 (IME)** is the one with a known revisit trigger attached in ADR 0015, and **S5 (files-popup cross-talk)** is the one the design flagged as risky from the start because both surfaces share the `files.searchResults` channel and it carries no query token.

**Setup:** any workspace with a few source files. Open the Moby sidebar. For S1 you need a CJK input method installed (macOS Japanese/Pinyin, Windows IME, or ibus/fcitx on Linux).

**S0. It exists and behaves.** Sanity pass before the rest — type `:smi`, `/exp`, `@` in turn and confirm each opens an overlay. If any does not, stop; the rest of this entry is moot.

**S1. Real IME composition (P0 — has a revisit trigger).**
1. Switch to a CJK input method. Click into the composer and type a word that requires composition (e.g. Japanese `にほんご`, or Pinyin `nihao` → 你好).
2. **Pass:** the候補/candidate window behaves normally, committed text lands intact, and the autocomplete overlay **never appears mid-composition**. **Fail:** the overlay opens over the IME candidate list, Enter gets stolen from the IME, or committed text is mangled/duplicated.
3. Now compose a word *immediately after* a `:` (i.e. `:` then start composing). The overlay must stay shut while composing.
4. Type `:smi` with the IME active but not composing → the overlay should open normally.
5. **If anything here fails**, ADR 0015 names the likely fix: the composition guard needs to extend to `selectionchange` handling, not just `input`. Record what you saw before changing code.

**S2. Emoji font rendering.**
1. Type `:smi` and look at the list. Each row shows the emoji as its own icon.
2. **Pass:** glyphs render as emoji, not tofu boxes (□) or monochrome outlines. Check a few categories — `:rocket:`, `:fire:`, `:+1:`, `:flag` — since coverage varies by platform font.
3. Accept one and confirm it renders the same in the composer *and* in the sent message bubble.
4. Note the platform if anything renders as tofu; the dataset is GitHub's, so a gap is a font issue, not a data issue.

**S3. Positioning feel in the real sidebar.**
1. With the sidebar at its normal width, open the overlay. It should be a full-width bar sitting **above** the composer, flush with it.
2. Drag the sidebar **narrow** (~250px) and reopen — the overlay tracks the width, and long file paths ellipsize instead of wrapping.
3. Drag the Moby panel **short** (few hundred px tall) and reopen. The overlay must stay fully on screen — it caps its height and, if there is genuinely no room above, **flips below** the composer. **Fail:** any part renders off-screen or overlaps the composer. (This is the bug the harness tier caught at `y = -231`; the fix needs confirming at real sidebar proportions.)
4. Type enough to make the textarea auto-grow to several lines while the overlay is open. The overlay must stay glued to the composer as it grows, not drift or overlap.
5. Scroll the transcript while the overlay is open — it should stay put.

**S4. Attach round trip against a real workspace.**
1. Type `@` plus part of a real filename. Results should be real workspace paths.
2. Accept one. **Pass:** the trigger text disappears and a chip appears in the `Context:` row naming the file. (The 2026-08-05 dogfooding bug was that no chip appeared — the attach worked but was invisible.)
3. Send a message asking about that file's contents. The model should answer from it — proving the chip is not merely cosmetic.
4. Remove the chip with `×`, then ask again in a new turn. The model should no longer have the file. **Fail:** it still does, meaning removal did not reach the extension.
5. Attach a file whose name contains spaces. Note: the *query* cannot contain a space (whitespace ends the trigger), so search by the first token. Confirm the file still attaches correctly.

**S5. Files-popup cross-talk (P0 — the flagged risk).**
1. Open the files popup (paperclip/context button) and type a search there. Leave it open.
2. Without closing it, click into the composer and type `@` plus a *different* query.
3. **Pass:** each surface shows its own results. The popup's list must not be replaced by the composer's matches, and the overlay must not show the popup's. **Fail:** either list is populated by the other's search.
4. Reverse the order — start an `@` query, then search in the popup — and confirm again.
5. Attach a file from the popup and one via `@` in the same turn. Both chips appear in the `Context:` row; both files reach the model.

**S6. Command invocation parity.**
1. `/` and pick **Export Logs** → the same thing happens as clicking it in the commands popup.
2. `/system` → **System Prompt** opens the system-prompt modal (this one routes to a webview-local modal, not the extension — the path most likely to break silently).
3. Same for **System Rules** and **Account Stats**.
4. Open the commands popup and confirm it still lists exactly what `/` lists — both read one catalog, so a divergence means the shared source was bypassed.

**S7. The composer is unharmed (regression).**
1. With no overlay open, Enter sends. Shift+Enter makes a newline. Escape does whatever it did before.
2. Force-expand the textarea with the ▴ toggle, then type `:smi`. The overlay opens and the textarea **stays expanded** (M10 territory — the two features share the composer).
3. Paste text containing `:smile` and `@path` → **no overlay opens**. A further keystroke may open one; the paste alone must not.
4. Type a message with a colon in prose ("note: this is fine") and send it. No overlay, no interference.

**Pass criteria:** IME input is untouched by the overlay; the overlay is always fully on screen and glued to the composer; `@` attachments are visible as chips and actually reach the model; the two file surfaces never populate each other; and the composer's own keyboard behaviour is unchanged whenever the overlay is closed.

---

## M44. MCP client integration — pharos in a real dev host (P0)

**Why this matters:** all five MCP phases shipped with 66 automated tests across two tiers, but every one of them runs against the in-memory transport or the fixture child. What no tier reaches: a real VS Code settings UI driving reconciliation, a real long-lived server (pharos) across a real session, the prompt block inside an actual model turn, and the built-in-LSP comparison that [ADR 0016](../architecture/decisions/0016-mcp-client-integration.md) leaves gated on this walk. **Known trap from the Phase 2 smoke:** `pharos` on PATH is a Node *launcher* whose BEAM grandchild holds the stdio pipes — killing the launcher kills nothing and no close fires. Kill the `beam.smp` process to exercise crash paths. And never assert pharos's tool count — it's behind a config-driven allowlist and varies.

**Partially discharged by an organic dogfood session, 2026-08-11 (unified log export reviewed):** pharos + V4 Flash Thinking on a real Haskell workspace, 12 iterations, heavy `mcp__pharos__*` use (hover / goto_definition / find_references / diagnostics / symbols / inlay_hints), pharos spawning HLS on demand. Discharged: **S0** (boot → `ready — 37 tool(s), instructions declared`), **most of S2** (`tools=47` in every request, calls round-tripped, `semantic_tokens` failure came back as a named error and the turn continued — prompt-block presence and the R1-absence check still unverified), and one edge no scripted step even asked for: **the 30s call timeout fired live** (`get_diagnostics`, HLS never published) and pharos's *late* response ~100ms after the SDK forgot the request id produced `onerror: unknown message ID` — logged, **no eviction, connection kept serving**. Also produced the first S6 data point: in the same session the built-in `LspAvailability` declared javascript/csharp/yaml all unavailable (the known probe false-negative) while pharos delivered real navigation throughout. **Still to walk deliberately:** S1 (scope boundary), S2's prompt-block checks, S3 (incl. the double-save case), S4 (beam.smp kill), S5, and the S6 side-by-side ledger.

**Setup:** dev host via `/verify`'s WSLg recipe, `--profile=moby-dev`. Add pharos under `moby.mcpServers` in the **profile's user settings** (not workspace — workspace entries must be ignored with a warning, which is itself S1's first check). A native-tool-calling model (V3/V4) selected.

**S0. Boot and roster.** ~~Reload the window. Within a few seconds of activation (+3s warmup) the log shows `[MCP] pharos: ready — … tool(s), instructions declared`.~~ *Observed live 2026-08-11.* `Moby: Refresh MCP Servers` reporting it is still unchecked. **Fail:** stuck `starting`, or ENOENT (PATH differs inside the dev host — record what PATH was).

**S1. Scope boundary.** Put an `moby.mcpServers` entry in the *workspace* `.vscode/settings.json`. **Pass:** one warning log naming the setting, server never spawns. Remove it. Then confirm the window-scope behavior: the profile's own user settings are what's read (this is the per-profile decision from Phase 3).

**S2. Tools reach a real turn.** ~~Ask the model something navigation-shaped ("find the definition of X using pharos"). **Pass:** the request log shows `mcp__pharos__*` in the tools array, the call round-trips, and the result renders as a normal tool result.~~ *Observed live 2026-08-11 — dozens of calls across 12 iterations, tool failures named, turn survived a 30s call timeout.* Still unchecked: the system prompt export shows the `--- MCP SERVERS ---` block with pharos's instructions, and it's absent when you switch to R1.

**S3. Live reconciliation.** With pharos ready, edit its entry (add a harmless arg) and save. **Pass:** log shows `settings changed — restarting`, brief `starting`, then `ready` again — one child throughout (watch `pgrep -f beam.smp`). Then the Phase 5 case: make **two quick saves** (change the arg, save, change again, save within ~2s). **Pass:** exactly one replacement child, running the last config. **Fail signature:** a `failed to start` from a port/lock conflict, or two beam.smp pids.

**S4. Crash → policy → refresh.** `kill <beam.smp pid>`. **Pass:** log shows connection closed + tools removed, restart attempts fire with backoff; if it keeps dying (hold the binary hostage), it exhausts the budget and stays `failed`. Mid-turn variant: kill it while a `mcp__pharos__*` call is in flight — the turn must get `Error: MCP server "pharos" — …` and continue, not hang. Then `Moby: Refresh MCP Servers` revives it.

**S5. Roots.** Open a multi-folder workspace, confirm pharos still handshakes (declaring roots must not disturb a server that never asks). Add/remove a folder; no errors in the log (the notify-failure catch is debug-level).

**S6. Built-in-vs-pharos quality comparison (no longer a survival gate).** The deprecation question was **decided 2026-08-11 — keep both** ([ADR 0016](../architecture/decisions/0016-mcp-client-integration.md) § "Built-in LSP deprecation"), and the probe bug is fixed, so this is now a quality read rather than a life-or-death verdict. Run the same workflows through both surfaces: outline a file, find a symbol's definition, find references, hover a symbol, get diagnostics — once with the built-in LSP tools, once steering the model to `mcp__pharos__*`. **Record per workflow:** did it complete, latency feel, result quality. Two things specifically worth watching now that both can be present at once: whether the model picks sensibly between two overlapping tool sets, and whether the built-in tools are actually **offered** (before the fix, an all-unavailable verdict silently removed them from the array — confirm the prompt's LSP declaration and the tool list agree).

**S7. The `Moby: MCP Servers` picker (added 2026-08-11 — highest-consequence untested surface in the release).** This is the only command that **writes your settings**, so a bug here corrupts `moby.mcpServers` rather than merely misreporting.
1. Run it with pharos ready. **Pass:** one row per *configured* server showing `ready · N tools (pharos 0.1.2)`. A **disabled** server must still be listed (unchecked) — if disabled servers are hidden there is no way to switch one back on.
2. Uncheck pharos, confirm. **Pass:** log shows it stopping, `getToolsForRequest` drops its tools, and the next turn's request has no `mcp__pharos__*`. Check `settings.json`: the entry gained `"enabled": false` and **`command`, `args`, `env`, and `cwd` are all still intact** — the write clones and patches rather than rebuilding, and this is the step that proves it.
3. Re-check it, confirm. **Pass:** it starts and reaches `ready` (a re-enabled entry gets a fresh restart budget by design).
4. Open the picker, then press **Escape**. **Pass:** nothing changes. Escape and "unchecked everything" are different intents and must not be conflated — conflating them would silently disable every server.
5. With a deliberately broken server (bad `command`), open the picker. **Pass:** the row reads `failed — spawn ENOENT` and the detail line shows the command. This reason is otherwise only in the output channel.
6. Run the command with no servers configured. **Pass:** an informational message pointing at the setting — no empty picker.

**Pass criteria:** pharos survives a real session end to end (boot → turns → edit → crash → refresh) with one child at a time and named errors on every failure; the prompt block appears for native-tool models only; workspace-scope config never spawns; the picker's writes never damage an entry; and S6's ledger is written down (in the tracker or the ADR), whatever the answer is.

---

## M45. LSP probe rewrite + `hover` / `get_diagnostics` (P0)

**Why this matters:** the availability probe used to mark a whole language dead when its sampled file legitimately had no symbols, and the retry re-probed the same file so it could never recover. Worse, the availability check gated the **tools themselves** — a mis-marked workspace silently lost all LSP tools, and with no tools there were no tool results, so the feedback loop that exists to fix the map could never fire. That is now three-way (available / unavailable / untested), samples up to three files per language, and retries a *different* one. All of it is unit-tested against a mocked VS Code; **none of it has run against real language servers except one dogfood session.** Related: [M30](#m30-lsp-per-language-availability--reactive-recovery-p0) is the older availability entry and has never been walked — this supersedes its probe half.

**Setup:** dev host on a **polyglot** workspace — ideally one containing a language whose only files are trivial (a lone 4-line `.js`, a `.yaml`), since that is the exact case that used to fail. Debug logging on.

**S1. The verdict is right.** Reload and read `[LspAvailability] Discovery complete` — check `available` / `unavailable` / `untested` against what you actually have installed. **Pass:** languages with a working extension appear in `available`; ones with no server in `unavailable`; a language whose files are genuinely symbol-less in `untested`, *not* `unavailable`. Each unavailable line should read `N file(s) sampled` with N > 1 where more than one file of that language exists.

**S2. The tools are actually offered.** With at least one language `available` or `untested`, start a turn and export the system prompt. **Pass:** the `LSP works for: …` / `Untested: …` declaration is present **and** the LSP tools are in the request. The old bug was these disagreeing — a declaration promising LSP with no tools behind it.

**S3. Recovery.** For a language reported `untested` or `unavailable`, open a *substantial* real file of that language and wait ~30s. **Pass:** the editor-focus retry probes **that file** (visible in the debug log) and flips the language to available if a server answers. **Fail:** the log names the same file discovery already tried.

**S4. `hover`.** Ask the model for a function's exact signature. **Pass:** it calls `hover` and reports the resolved type, generics and all — not a guess reconstructed from the source text.

**S5. `get_diagnostics`.** Ask it to check whether the workspace has errors (no `path`), then introduce a deliberate type error, save, and ask again scoped to that file. **Pass:** the workspace call lists real problems; the scoped call finds the new one with the right line and message. Note the honest limit — a file VS Code has not analyzed reports nothing, and the tool says so rather than claiming the file is clean.

**S6. Probe cost.** Compare `Discovery complete in …ms` against the pre-fix baseline of ~7000ms on the same workspace. **Pass:** noticeably lower — only the first candidate per language now pays the 250ms registration delay.

**Pass criteria:** the probe's verdicts match reality on a polyglot workspace, symbol-less files no longer condemn a language, the prompt declaration and the offered tools agree, retries pick fresh files, and both new tools return real language-server data.

---

## M46. Stop clears the moby status panel (P1)

**Why this matters:** reported from dogfooding 2026-08-12 — after hitting Stop, whatever the status panel was showing (`Thinking...`, `Running npm test`, `Waiting for approval`) stayed pinned until the next message was sent. The activity label is the only status slot with **no auto-clear timer**, and until now the only thing that cleared it was `endResponse` → `endStreamingTurn()` → the turn's own `endStreaming()`. `handleGenerationStopped` just flipped the stop button back. Stop now owns the teardown directly.

**The honest caveat, and the reason this entry exists:** the headless harness **could not reproduce the stuck label**. Pre-fix it cleared anyway, ~50ms after `generationStopped` — asynchronously, and *not* from anything in `handleGenerationStopped`, which does nothing to the activity slot. The most likely mechanism is that the harness's tiny viewport lets `VirtualListActor` recycle the streaming turn's bound actor, and the fresh actor republishes `activity.label: null` as a side effect. In a real dev host the streaming turn stays on screen and stays bound, so its `_isStreaming` stays true and `renderActivity()` keeps republishing the label — which is what the user sees. **That mechanism is inferred, not observed.** These steps are what confirm it.

**Setup:** dev host, any model. Debug logging on.

**S1. Stop during reasoning.** Send a prompt to a reasoning model, wait for `Thinking...` in the status panel, hit Stop. **Pass:** the label clears immediately, the whale stops spurting, and the panel is idle. **Fail:** the label survives until the next send — the original report, meaning the fix missed the real path.

**S2. Stop during a shell command.** Trigger a long shell command, wait for `Running …`, hit Stop. **Pass:** as S1. This is the case most likely to leave a stale label, since the shell activity sits on the activity *stack* rather than being the pre-first-token default.

**S3. Stop while an approval is pending.** Get a command-approval prompt (`Waiting for approval`) and hit Stop instead of answering. **Pass:** label clears. This path is the strongest candidate for never firing an `endResponse` at all, so it is the one that most needs a stop-owned teardown.

**S4. Warnings and errors survive.** Trigger a warning or error in the status panel (right side), then start a turn and hit Stop. **Pass:** the activity label and any left-side info message clear, but the warning/error stays — that was the explicit scope call, since an error raised just before a stop is still worth reading.

**S5. Two stops in a row.** Stop a turn, send another, stop again. **Pass:** the panel clears both times. The `status.clearMessage` signal is a monotonic token precisely because `EventStateManager` dedupes by `deepEqual` — a constant would fire once and then silently never again.

**Pass criteria:** every stop leaves the status panel idle apart from warnings/errors, in all three activity shapes (reasoning, shell, approval), repeatably.

---

## Removing items from this backlog

When a scenario has been verified in a dev host:
- If it's a one-time verification of a recent change → delete the section.
- If it's worth keeping as an evergreen regression → move it to [test-scenarios.md](./test-scenarios.md) with full numbering.

## M47. Kimi K3 stencil + declarative thinking levels (P1)

**Why this matters:** phase 1 of [thinking-modes-and-levels](thinking-modes-and-levels.md) rewired how every model's reasoning params reach the wire, and replaced the `moonshot-v1-128k` stencil pair with one `kimi-k3` entry. The extension-side claims are unit-tested (including a falsification pass — every mutation killed the right tests), but three things no mock can reach: whether a real provider accepts what we now send, whether the K3 field values are right, and whether the V4 default path is genuinely unchanged against the live API rather than just against the test harness.

**Setup:** dev host. A Moonshot API key for S3–S5; a DeepSeek key for S1–S2.

**S1. V4 default path is unchanged.** V4 Pro, default settings, ordinary turn with a tool call or two. **Pass:** identical behavior to 0.8.0 — reasoning renders, `reasoning_effort=max` in the request log, no 400 on iteration 2. **Fail:** any 400 mentioning `reasoning_content` means the echo gate is now reading the mode wrong. This is the regression that matters most; everything else here is new surface.

**S2. V4 with the High pill.** Flip the existing Reasoning-effort pill to High and send. **Pass:** `reasoning_effort=high` in the log — the legacy `moby.modelOptions.<id>.reasoningEffort` key still drives the level after the rewrite. **Fail:** the pill going inert means the back-compat read broke, which would silently reset every existing user's choice.

**S3. Add the K3 stencil.** Run `Moby: Add Custom Model` → *Kimi K3 (Moonshot)*, set the key. **Pass:** the entry lands in `moby.customModels` with **no editor squiggles** — that is the phase-5 schema work (`thinkingLevels`, `reasoningEcho`, `contextWindow`, `maxOutputTokensCap`, `lspTools` were all `additionalProperties: false` errors before). **Fail:** a squiggle names whichever field is still missing from the schema.

**S4. K3 multi-turn tool loop.** Select K3, ask something that takes at least two tool-calling iterations. **Pass:** iteration 2 succeeds. **Fail:** a 400 saying reasoning content must be passed back means `reasoningEcho: 'required'` isn't reaching the serializer for custom models — the exact failure the old stencil would have shipped, and it does **not** show on turn one.

**S5. K3 levels, and the no-off-knob degradation.** Set `"thinkingLevel": "low"` for K3 in `moby.modelOptions`, send a turn; then trigger a subagent call (a web search, or attach an image to use image-describe). **Pass:** the main turn logs `reasoning_effort=low`; the sub-call logs `cannot be disabled; using cheapest declared level "low"` rather than an invented off-param. **Fail:** any `enable_thinking` or `thinking` field on a K3 request — we'd be guessing at a knob the vendor doesn't document, which is a 400.

**S6. Verify the K3 numbers.** Confirm against a real response that the context window and output cap in the stencil are right (1M / 131,072 default, 1,048,576 cap), and that omitting `temperature` is accepted. **These came from vendor docs, not from a turn we ran** — the whole reason the old stencil was wrong is that nobody re-checked it.

**S7. The pills, which are the point.** Open the model picker with V4 Pro selected. **Pass:** two rows under the active model — `Thinking: [On] [Off]` and `Effort: [High] [Max]`, with Max active. Click Off: the Thinking row flips, the Effort row **dims but stays visible** with Max still shown as the remembered choice, and `moby.modelOptions` gains `{"deepseek-v4-pro-thinking": {"thinking": "off"}}`. Send a turn. **Pass:** no reasoning block renders, the request log shows `thinking: {type: disabled}` and **no** `reasoning_effort`. Click On again: Max comes back, not the registry default — that is the entire reason `thinking` and `thinkingLevel` are separate keys.

**S8. K3 shows no Off pill.** Select the K3 entry and open the picker. **Pass:** an Effort row with **three** pills (Low/High/Max) and **no Thinking row at all** — K3 can't be turned off, so a control for it would be a lie. **Fail:** an Off pill appearing means the render stopped keying off `canDisableThinking`, and clicking it would write a setting every request ignores.

**S9. Clicking a level pill takes effect on the next turn.** With K3 selected, click Low, then send. **Pass:** the request log shows `reasoning_effort: low` on **that** turn — the setting is read per request, so no reload should be needed. **Fail:** needing a reload means something cached the value.

**Not covered here:** DeepSeek's `low` level, which is deliberately **undeclared** on the V4 entries until one real request confirms the OpenAI-format `reasoning_effort` field accepts it. That probe is its own step, and if it 400s the level stays undeclared and no pill ever offers it.

## M48. Refreshed custom-model stencils (P1)

**Why this matters:** phase 7 replaced three stale stencils and added two providers. Structural correctness is now unit-tested (56 tests — validation, endpoint/description agreement, context-window presence, the starvation and dropped-reasoning shapes), but **no test can check a stencil against a live API**, and that is exactly where the old Kimi entry was wrong. Every value below marked UNVERIFIED came from vendor docs rather than a turn we ran.

**Setup:** dev host, `Moby: Add Custom Model`, an API key per provider you want to check. Each step is independent — do the ones you have keys for.

**S1. Every stencil lands clean.** Add each of the eight in turn. **Pass:** entry appears in `moby.customModels` with **no editor squiggles**, and `[Registry] Loaded N custom model(s)` counts it. **Fail:** a squiggle names a field still missing from the schema; a rejection line names the validator rule.

**S2. OpenAI GPT-5.6 — the `max_completion_tokens` claim.** Send a turn. **Pass:** completes. **Fail:** a 400 naming `max_tokens` means `maxTokensParam` isn't reaching the wire; a 400 naming `max_completion_tokens` means the direction is wrong for this model. Then set max tokens to ~2,000 and ask for a long answer — **if the reply runs well past 2,000, the param is being ignored**, which is the open question from the K3 survey and would apply to Kimi too.

**S3. OpenAI `reasoning_effort` on /chat/completions.** Click through the effort pills and watch the request log. **Pass:** each level reaches the wire and the turn completes. **Fail:** a 400 means effort is Responses-API-only on this endpoint — drop `thinkingLevels` from the stencil rather than guessing at another field.

**S4. Gemini limits.** Confirm 3.6-flash's real context window and max output; the stencil carries 3.5-flash's numbers as the closest documented sibling. Also confirm the picker shows **no Off pill** — 3.x cannot disable reasoning.

**S5. GLM model id + endpoint.** The likeliest wrong field in the set: Zhipu's own line is `glm-<version>` but resellers publish `zai-org/GLM-5.2` and similar. **Pass:** a turn completes against `https://open.bigmodel.cn/api/paas/v4/`. Then flip Thinking off — **pass:** `enable_thinking: false` appears in the request log, the third disable mechanism in the survey.

**S6. Groq gpt-oss reasoning.** **Pass:** a turn completes with `reasoning_effort` in the body. **Fail:** a 400 means Groq doesn't accept it on its OpenAI-compat surface — remove `thinkingLevels` from that stencil; don't substitute a guess.

**S7. Ollama context.** `qwen3-coder:30b` declares a 262,144 context window, but **Ollama's own `num_ctx` default is far smaller** — the model won't actually see that much unless the server is configured for it. Confirm behaviour on a long conversation, and if it truncates, the stencil comment should say so more loudly (or set it via `extraParams`).

## M49. DeepSeek first-party vision as the default image-describe backend (P0) — DISCHARGED 2026-08-24

**All steps walked in the dev host 2026-08-24 (user): S0 default surfaces on a clean config, S1 round-trip, S2 picker hygiene, S3 off placeholder, S5 answered by direct probe. Kept for the record.**

**Why this matters:** `deepseek-v4-flash-vision` (wire `deepseek-v4-flash-vision-exp`) is now the **default** for every user with a DeepSeek key, and it was added from the [vision guide](https://api-docs.deepseek.com/guides/vision) alone — no turn has been run against it. The guide documents neither `response_format` nor `thinking` for the model, so the two things the router sends/omits are exactly the unknowns. This is M37 S3 (jsonMode on a *second* VL backend), finally answerable for free.

**Setup:** dev host, a DeepSeek key, **no** `moby.subagents` override in settings (so the package.json default is what's exercised), `Moby: Show Logs` open.

**S0. The default actually applies.** Fresh settings → open **Settings → Image Description (Vision)**. **Pass:** the picker shows *DeepSeek V4 Flash Vision* selected, and the QR popup / `/health` report draw mode available. **Fail:** *Off* selected means VS Code did not surface the nested object default through `getConfiguration('moby').get('subagents')` — then the default has to move into code (`getSubagentModelId` / `isImageDescribeAvailable` treating an absent key as the built-in), not stay in package.json.

**S1. One image round-trip — PASSED 2026-08-24** (first dev-host run: `finish=stop`, prompt=719, completion=1,186, 9.8s, digest reached V4 Flash and the answer followed). `jsonRecovery` not yet read — it's on the trace span, not the INFO log; check via `Export Logs` next run.

**S1 (original).** Attach a screenshot with visible text, ask what it says. **Pass:** the log shows a `subagent.route` span for `image-describe` on `deepseek-v4-flash-vision`, `validationResult: 'ok'`, and the main model's answer reflects the digest. Note the **`jsonRecovery`** field: `none` means the model honoured `response_format`; persistent `fence` / `brace-scan` means it doesn't and the lenient parser is carrying it — worth recording either way. **Fail:** a 400 on the sub call names the field to drop (the body carries `response_format`, `max_tokens`, `temperature` and **no** `thinking` param); a `parse-fail` placeholder in chat means the JSON instruction isn't being followed.

**S2. Main picker hygiene.** Open the model picker and run `Moby: Switch Model` a few times. **Pass:** the vision model never appears in either. It **does** appear in the vision picker in Settings.

**S3. Off still works.** Set `moby.subagents.image-describe` to `"off"`, attach an image. **Pass:** the *named* placeholder (`no vision backend is configured`) reaches the model and it says it cannot see the image.

**S5. ~~The model reasons, and we can't turn it off.~~ ANSWERED 2026-08-24 — two direct requests against the live endpoint: `thinking:{type:'disabled'}` → 200, no `reasoning_content`, 55 completion tokens, 1.1s; baseline → 392 chars of reasoning (85 reasoning tokens), 103 completion tokens. `response_format: json_object` honoured in both. The entry now declares `disableThinkingParam`. Original text follows.** The first run logged `reasoning=2237 chars` and `[Thinking] deepseek-v4-flash-vision → cannot be disabled; reasoning runs unchanged` — 1,186 completion tokens and ~10s for one description, the same reasoning tax the Kimi digest paid before `disableThinkingParam`. The entry deliberately declares no off-knob because the vision guide documents none. **Probe:** send one request with `thinking: {type: 'disabled'}` (the V4 text-model knob). **Pass:** 200 with no `reasoning_content` → add `disableThinkingParam: { thinking: { type: 'disabled' } }` to the entry. **Fail:** 400 → leave undeclared; the cost is real but named in the log.

**S4. Cost sanity.** Read `usage.prompt_tokens` on the sub call for a 512px rendition. The guide caps at 384 tokens per image; anything far above that means the `detail` default is upscaling and the request should pin `detail: 'low'` via `extraParams`.

## M50. Image preview modal (P2) — DISCHARGED 2026-08-24

**Walked in the dev host 2026-08-24 (user): transcript thumb, restored turn, composer chip, narrow panel all good. Kept for the record.**

**Why this matters:** the modal reads the thumb's own `src`, so the only things a unit test can't see are layout (natural size capped to the viewport, in a narrow sidebar) and the real click path through the shadow DOM.

**S1. Transcript thumb.** Attach an image, send, click the thumbnail in the user turn. **Pass:** modal opens centred, image at natural size (≤512px) — not stretched to the panel width — filename as title and caption, `W×H` badge, `cursor: zoom-in` on hover. Escape, backdrop click and ✕ each close it. Click the same thumb again: it reopens (the seq token is what makes that work).

**S2. Restored turn.** Reload the window, click a thumb in a restored session. **Pass:** same modal — the lazily-fetched blob fills the src, and the click reads it. Clicking before the blob arrives does nothing (no empty modal).

**S3. Composer chip.** Attach an image, click its 20px chip thumbnail **before** sending. **Pass:** same modal; the × on the chip still removes it without opening the preview.

**S4. Narrow panel.** Sidebar at ~300px wide. **Pass:** the image shrinks to fit with margins, no horizontal scroll, close button reachable.

## M51. Lifecycle hooks against a live captAInHook (P0)

**Why this matters:** every tier below the dev host is satisfied — mocked spawn (37 tests), a real shell (4), and the live daemon through Moby's runner (3). What none of them can see is the **extension host**: whether `spawn` with `shell: resolveShell()` finds `captainShim` under the host's PATH (not the login shell's — the `grep`/`rg` lesson), whether the blocked-prompt marker renders, and whether the SessionStart cache actually beats the user to the first send.

Setup: `~/.captainHook/harnesses/moby.json` exists (created 2026-08-25); in user settings, point each of the six events at `/home/oof/.captainHook/bin/captainShim hook <event-kebab> --harness moby`.

**S0. Config surfaces.** Open the dev host. **Pass:** `Moby: Show Logs` has `[Hooks] 6 hook(s) configured: …` and no `Entry rejected`. Add the same block to the workspace `.vscode/settings.json`: the `Ignoring moby.hooks entries declared in workspace settings` warning appears and nothing extra runs.

**S1. SessionStart(startup) inject lands on the first turn.** Fresh window, wait 2s, send `hi`. **Pass:** `Moby: Export Turn as JSON` / the request log shows `--- HOOK CONTEXT ---` with `git-orient: main @ …` in the system prompt of turn 1 and **not** turn 2. The captAInHook trail (`GET /api/v1/events` or the `/ui`) shows a `SessionStart` from harness `moby`.

**S2. New chat / restore.** `Moby: New Chat` then send; then restore an older session and send. **Pass:** each first turn carries the orient block once; the trail shows `source: new` / `source: resume`.

**S3. UserPromptSubmit.** With mail on the bus (`captainHook mail send …` to your role), send a prompt. **Pass:** the mail digest is in that turn's system prompt under the hook-context marker. Then register a one-line blocking handler (exit 2) on `user-prompt-submit`: the chat shows `*[Blocked by hook: …]*`, the history has no user turn for it, and the next send works.

**S4. PreToolUse deny.** Register a handler that denies `run_shell` when the command mentions `rm -rf`. Ask the model to delete a scratch directory with a shell command. **Pass:** the tool result in the transcript is `Error: Tool call blocked by hook — …`, the directory still exists, and the model reports the refusal rather than retrying blindly. Then `onFailure: "deny"` + stop the daemon: the same call is denied with the failure text as the reason; restart the daemon.

**S5. Latency.** Watch the `[Hooks] … Nms` lines during a 10-tool agentic turn. **Pass:** each PreToolUse under ~50ms warm; nothing over `timeoutMs`; no `timed out` warnings.

**S6. Stop / SessionEnd are observed.** After a normal turn the trail shows `Stop`; after closing the window it shows `SessionEnd`. Stopping a turn with the button does **not** fire `Stop`.

