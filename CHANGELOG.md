# Changelog

## [Unreleased]

## [0.9.2] - 2026-12-10

Security updates, plus one upstream model rename so the built-in DeepSeek models keep working. Moby is now feature-frozen: from here on, releases carry security fixes only.

### DeepSeek V4.1 Flash

DeepSeek replaced V4 Flash with V4.1 Flash, published under a new versionless id, `deepseek-flash`, which also reads images. The old ids still answer as aliases but are no longer listed, so Moby now asks for `deepseek-flash` directly. **DeepSeek V4 Flash** in the model picker and the default image-description model both run on it. Nothing behaves differently and your settings don't change; this keeps both working if DeepSeek retires the old ids.

### Security

Every update stays inside the dependency ranges 0.9.1 already declared.

- **markdown-it 14.3.0 → 14.3.3.** Fixes quadratic-time paths in link handling, where a few hundred KB of crafted markdown could freeze the chat panel for tens of seconds. Moby renders model replies with markdown-it, and a reply can echo text from files or web pages the model read, so this is the update most worth having.
- **MCP SDK 1.30.0 → 1.32.2**, with its dependencies (cross-spawn, zod, fast-uri, hono, body-parser, qs, proxy-addr, ip-address). Most of these advisories are in the SDK's HTTP server code, which Moby doesn't ship: it only uses the SDK's stdio client. The client-side ones only involve MCP servers you configure yourself.
- Build and test tooling (browserslist, js-yaml, brace-expansion, source-map-js, terser, happy-dom). None of it ships in the extension.

### Feature-frozen

Moby is no longer in active development, and no new features are planned. It keeps working with your DeepSeek key or any endpoint you've configured, and security fixes will still ship, best effort, when a vulnerability affects the extension itself. Feature requests and non-security bug reports won't be acted on.

## [0.9.1] - 2026-08-24

The vision release, and a small one: DeepSeek shipped a first-party vision model nine days after 0.9.0, so image description now works with nothing but your DeepSeek key. Plus click-to-enlarge on image attachments and two settings-hygiene fixes found while dogfooding.

### Images work out of the box with your DeepSeek key

DeepSeek shipped a first-party vision model (`deepseek-v4-flash-vision-exp`, [vision guide](https://api-docs.deepseek.com/guides/vision)) on the same endpoint and the same API key as the text models. Moby now registers it as the built-in `deepseek-v4-flash-vision` and makes it the **default** `image-describe` backend — attach a screenshot and it is described with no custom-model setup. Custom vision backends (Kimi K3, Gemini, OpenAI, …) still work exactly as before; pick them, or *Off*, under **Settings → Image Description (Vision)**.

- Descriptions run with reasoning off (the V4 off-knob, verified against the live endpoint) — about half the completion tokens and a fraction of the latency of the model's default.
- The model is subagent-only: it never appears in the main-model picker or the `Moby: Switch Model` cycle.
- The wire id carries DeepSeek's `-exp` suffix. When DeepSeek renames it, Moby ships a one-string update; the stable `deepseek-v4-flash-vision` id in your settings keeps working.
- Image descriptions now spend tokens on your DeepSeek key by default. Set `moby.subagents.image-describe` to `"off"` to opt out.
- New setting `moby.maxTokensV4FlashVision` (default 4,096).
- New custom-model field `subagentOnly` — a vision-only or digest-only entry can stay out of the main-model picker and the `Moby: Switch Model` cycle while remaining available to the subagent pickers.

### V3 and R1 are gone upstream — the entries are relabelled

DeepSeek's `/models` no longer lists V3 or R1; the `deepseek-chat` and `deepseek-reasoner` ids still answer, but as **V4 Flash**. Moby keeps both entries (your settings and saved sessions reference the ids) and relabels them **DeepSeek Chat Style (V4 Flash)** and **DeepSeek Reasoner Style (V4 Flash)** so the picker says what actually answers. Their limits and protocols are unchanged for now; a decision on retiring them is queued for 0.10. The release gate now checks every built-in wire id against the live `/models` list, so the next upstream rename is caught before a tag, not after.

### Settings hygiene

- Changing a subagent model no longer writes a stray `webSearchDigest: { maxResults }` object into `moby.subagents`. VS Code folds the separate `moby.subagents.webSearchDigest.maxResults` setting into the object read, and the read-modify-write persisted it back — a schema violation that read as a role. Delete the nested block if it's in your settings.json; it was inert.
- Picking a thinking level retires the 0.8.0 `reasoningEffort` key for that model instead of leaving both side by side.

### Click an image to enlarge it

Image attachments — in the transcript and in the composer before you send — open in a preview modal on click, at natural size capped to the viewport. Escape, the backdrop or ✕ closes it. The preview shows the stored 512px rendition (the largest copy Moby keeps), so it is readable rather than a thumbnail, not the original.

## [0.9.0] - 2026-08-15

The reasoning-control release. Thinking is now something you steer rather than something the model decides for you: every reasoning-capable model gets Thinking On/Off and an Effort row in the model picker, including DeepSeek V4 Flash and Pro, whose non-thinking mode existed in the API and had no way to reach it.

Underneath, models stopped being matched against DeepSeek's wire format and started **declaring their own**. A survey of six providers found six different reasoning shapes and four structurally different ways to turn reasoning off — plus two models with no off state at all. All of it is now expressed as data on a model entry, so a provider shipping a new level is a settings edit rather than a Moby release.

Minor, not patch: new features, new settings, ten refreshed provider stencils. No breaking changes — the `moby.modelOptions.<id>.reasoningEffort` key written by 0.8.0 is still read.

### Thinking controls in the model picker

Select a reasoning-capable model and two rows appear under it:

```
DeepSeek V4 Pro          Highest-quality reasoning
Thinking:  [ On ] [ Off ]
Effort:    [ High ] [ Max ]
```

Turning thinking off sends the provider's own disable params and drops the reasoning block; the answer comes back faster and cheaper. Effort grades it when it's on.

Both rows render **from what the model declares**, which is the point rather than an implementation detail:

- The Off row appears only when the model declares an off-knob. Kimi K3 always reasons, so it gets no Off pill — a control that can't work is not shown rather than shown and ignored.
- One Effort pill per declared level, labelled from the level name. A provider that offers `medium` renders *Medium* with no code change here.
- Off **dims** the Effort row instead of hiding it, and your level is remembered across the toggle. That's why thinking and level are two separate settings keys.

The same resolver decides what the picker shows and what the request sends, so a pill can't display a level the wire isn't using. Settings that name a state the model can't reach — off on a model with no off-knob, or an undeclared level — are refused rather than persisted, because a setting that reads as authoritative while every request ignores it is worse than no setting.

### Models declare their reasoning vocabulary (ADR 0017)

`thinkingLevels` maps a level name to the request params that level sends; `disableThinkingParam` holds whatever turns reasoning off. Moby merges them verbatim and never invents a knob, because a wrong guess is a 400 rather than a slow answer. Six shapes, one mechanism:

| Provider | Shape |
| --- | --- |
| DeepSeek V4 | a `thinking` wrapper alongside `reasoning_effort` |
| Kimi K3 | `reasoning_effort` bare — and no off state at all |
| GLM (Zhipu) | `reasoning_effort` plus a sibling `enable_thinking` boolean |
| OpenAI GPT-5.x | `reasoning_effort`, where `"none"` *is* the off switch |
| Gemini | `reasoning_effort`; the 3.x line cannot be disabled |
| OpenRouter | a nested `reasoning: { effort }` object |

**Absence is meaningful.** An entry that declares no `disableThinkingParam` is declaring that the model cannot be turned off — a real capability, not a missing field.

Two escape hatches come with it. `extraParams` merges provider fields Moby doesn't model (routing preferences, safety settings, a local runner's knobs) into every request, so an unanticipated backend is a settings edit rather than an issue report; structural keys are rejected at validation instead of silently clobbering the request. `maxTokensParam` names the max-output field, because OpenAI's reasoning models reject `max_tokens` outright. That one is deliberately *not* an alias: `max_completion_tokens` is spent on the reasoning trace as well as the answer, so treating them as interchangeable would silently change what your number means.

The rule behind both, for anyone adding an axis later: a field earns a named capability only when Moby's own code must read it. Everything else is pass-through.

### Ten provider stencils, all dated

`Moby: Add Custom Model` now offers Ollama, LM Studio, llama.cpp, vLLM, OpenAI, Kimi, Gemini, GLM, Groq, and OpenRouter — each carrying the date its facts were checked, because a stencil that looks authoritative while being wrong is worse than no stencil.

Three were pointing at superseded models and Groq's was worse: `llama-3.3-70b-versatile` had been **deprecated upstream on 2026-06-17**, so that stencil handed out a dead model id. The Kimi pair collapsed into one `kimi-k3` entry, which is natively multimodal and serves both the main loop and image description.

Every hosted stencil now declares `contextWindow`. None of the previous five did, so they all silently fell back to 128,000 — harmless on a small local model, wrong by an order of magnitude on anything modern, and invisible because nothing errored.

The stencils also moved into their own module and gained tests, having previously had none: each is checked against the same validator a hand-written entry faces, and against the two shapes that caused real bugs — an output cap that leaves no room for the conversation, and a reasoning model that forgets to say it reasons.

### Fixed

- **Your message could be silently discarded and the model would answer anyway.** The conversation budget is the context window minus the reserved output size, and a model whose maximum output *equals* its context window (Kimi K3: both 1,048,576) drove it to zero — every message dropped, including the one you just typed, with the request sent regardless. The reply looked like a non-sequitur. Three causes, all fixed: the model picker defaulted a new model to the API's *ceiling* rather than its default; the budget was allowed to reach zero; and total starvation was logged identically to ordinary trimming. A context that cannot hold your turn now says so.
- **Two turns could start at once.** The guard against concurrent sends tested a flag that the send path doesn't set until roughly a hundred lines and an `await` later, so two sends arriving together both passed it. Only the provider's concurrency limit caught the second. The related teardown signal had the same shape and had to move with it.
- **Starting a new chat twice in quick succession created two sessions** and orphaned one — three entry points reached the same un-serialized code.
- **Custom reasoning models lost their reasoning.** A gate written when DeepSeek R1 was the only such model meant any other model's `reasoning_content` was dropped before it could be stored — and for providers that require it echoed back, that surfaces as a failure on the *second* tool iteration, not the first.
- The custom-models guide documented two fields that no longer exist and omitted nine that do; `promptStyle` was valid at runtime but rejected by the settings schema.

### Known limitations

- The refreshed stencils' model ids and limits come from vendor documentation rather than a live request for every provider. Values not yet confirmed against a real API are marked `UNVERIFIED` in the stencil itself. A wrong id fails loudly on the first turn.
- Whether `max_completion_tokens` is honoured or quietly ignored is still unconfirmed for Kimi; the value currently matches the vendor default, which makes the two indistinguishable.

## [0.8.0] - 2026-08-11

The extensibility release. Moby becomes an **MCP client**, so the tools available to the model are no longer a closed set the extension ships — you declare servers in your settings and their tools merge into every request. Alongside it: typed invocation in the composer (`/` commands, `@` files, `:` emoji), a rebuilt LSP availability probe that stops declaring working language servers dead, and two new navigation tools.

Minor, not patch: new features, a new setting, new tools. No breaking changes, and no database migration this time.

### MCP client — your servers' tools, dispatched like built-ins (ADR 0016)

Declare stdio MCP servers under `moby.mcpServers` and their tools join the model's tool array, namespaced `mcp__<server>__<tool>`. Server-declared `instructions` reach the system prompt, workspace folders are served as `roots`, and `tools/list_changed` refreshes the cache live.

The decisions that shape it, since several look arbitrary without the reasoning:

- **Config is read from user scope only** — `inspect().globalValue`, never the merged view. That single read is the entire security boundary: the trust model is "you typed this command into your own settings, so no per-call approval," which only holds if a cloned repo's `.vscode/settings.json` can't register a spawnable command. A workspace-scope value is detected and ignored with one warning naming why. The contribution is window-scoped, so each VS Code profile carries its own server list.
- **Sampling and elicitation are declined.** Server-initiated model calls invert the trust model; we declare no such capabilities.
- **Failures are always a named `Error:` string, never silence.** A crash mid-call, a settings edit that removes a server mid-turn, a tool name that vanished after a `list_changed` — each comes back as text the model can react to on its next iteration. Non-text content blocks become named placeholders; results cap at 100K chars with a marker.
- **Restart policy is asymmetric by failure kind.** A server that never completed a handshake is never restarted — a wrong `command` cannot become right by retrying. One that crashes *after* being ready gets 2 restarts with `[2s, 10s]` backoff, and the budget resets only after 60s of stable uptime, because resetting on every `ready` would let a handshake-then-exit loop restart forever.
- **A respawn always waits for the previous child to exit.** The SDK closes gracefully (up to 4s), so restarting inside that window runs two copies — and a server holding a port or lockfile then fails to start *before* a handshake, which the restart policy correctly refuses to retry. That would leave it dead until the next config edit.
- **Server-authored instructions are untrusted prompt input.** Injected verbatim except that delimiter-shaped lines are defanged, so a server can't close the `--- MCP SERVERS ---` block early and have its text read as a first-class Moby prompt section. Installing a binary is not the same as trusting its runtime output.

**Moby: MCP Servers** shows what every configured server is doing — ready with a tool count, failed with the reason, disabled — and its checkboxes turn servers on and off by writing `enabled` to settings, so the existing config reconciliation does the starting and stopping. **Moby: Refresh MCP Servers** restarts everything, for a server you fixed outside VS Code.

Not in this release: HTTP/SSE transports, and MCP prompts/resources (they ride the composer autocomplete surface below, in a later phase).

### Typed invocation in the composer (ADR 0015)

Type `/` for commands, `@` for workspace files, `:` for emoji (1,913 shortcodes). One overlay, one provider registry, and the textarea stays a plain textarea — accepting converts to a chip, a command, or inserted text, never an inline token. The overlay opens only on *keyed* input, and its keyboard arbitration is a document-capture listener attached only while it's visible, so a closed overlay leaves the composer byte-for-byte unchanged.

Known limitation: queries are single-token — whitespace ends a span, so `/export logs` isn't expressible.

### LSP: the probe stops condemning working languages, plus `hover` and `get_diagnostics`

A language whose sampled file happened to be a four-line comment-only stub was marked "no LSP" for the whole session, and the retry re-probed *the same file*, so it could never recover. Two outcomes had been collapsed into one: an empty **array** is a provider answering "this file has no symbols", while `undefined` is nothing handling the request at all. They now mean different things — discovery also samples up to three files per language, richest first, and the retry deliberately picks one it hasn't tried.

The more damaging half was invisible: the availability check gated the LSP **tools themselves**, so a mis-marked workspace lost them entirely — and with no tools there are no tool results, so the feedback loop that exists to correct the map could never fire.

Two tools added. `hover` gives a symbol's resolved type signature and docs. `get_diagnostics` reports current errors and warnings for a file or the whole workspace — useful for checking an edit actually compiled. It reads VS Code's diagnostic collection directly rather than issuing an LSP request, so it also works for linters that expose no symbol provider; a file VS Code hasn't analyzed yet reports nothing, which the tool says plainly rather than implying the file is clean.

### Fixed

- **`Map` values never survived the webview state manager.** `deepClone` had no `Map`/`Set` branch, so a Map fell through the plain-object path and came out `{}`; `deepEqual` had the same gap, which meant **any two Maps compared equal** and a state change carrying one never notified subscribers. Found by dogfooding `@`-autocomplete: accepting a file attached it silently, with no chip. The composer's context-file chip row was also dead UI — its render method had zero callers repo-wide.
- Custom models without native tool calling no longer pay for every turn twice (the legacy pipeline ran a probe that could never return a tool call, then discarded the answer).
- A multi-file drop attached in encode-completion order, so a small image could overtake a large one — and the vision calls and digests followed that scrambled order into the model's context. Both ingest paths are now sequential.

## [0.7.0] - 2026-08-04

The images release. You can attach a screenshot and ask about it, and the model answers — despite DeepSeek's API being text-only, which it still is. Getting there took a persistence layer for attachments, a second model in the loop, and a database migration. Alongside it: the freeform drawing pad comes back after being parked since before vision existed, custom-model entries can now describe three provider quirks they previously couldn't, and five bugs found while exercising all of the above are fixed.

Minor, not patch: new features, new settings, and a one-way database upgrade. No breaking changes to existing configuration.

### Images reach the model as a text digest from a vision model you choose (ADR 0014)

DeepSeek's first-party API accepts no image input, and no amount of client work changes that. So Moby routes instead: a **separate vision model you configure** describes the image, and the main model reads only that description — labelled as second-hand, so the assistant knows it is working from another model's account rather than from the image itself. Attach via the paperclip, drag-and-drop, or the phone drawing pad; `.png`, `.jpg`, `.webp`, `.gif`, and `.bmp` all work.

Several design points are load-bearing and look arbitrary without the reasoning:

- **Digests resolve *before* the turn is recorded**, not after. That is what makes them persist on the attachment and replay by construction — reload a session or fork it and the model's view of the image is unchanged, because it is reading the same stored text it read live. ([src/subagents/roles/imageDescribe.ts](src/subagents/roles/imageDescribe.ts), [requestOrchestrator.ts](src/providers/requestOrchestrator.ts))
- **Two renditions from one decode.** A ~1024px copy goes to the vision model and is **never persisted**; a 512px archive is the only copy stored. Reversing these is invisible — everything works, transcripts just bloat until hydration crawls — so which one reaches the table is pinned by test and was verified against real canvas encoding. ([InputAreaShadowActor.ts](media/actors/input-area/InputAreaShadowActor.ts))
- **Attachment bodies are content-addressed blobs, not inline JSON.** `events.data` carries only a reference, so hydration stays cheap; bodies live in a new `attachment_blobs` table keyed by sha256 and linked through `event_blobs`. Not sidecar files — those would break zero-copy fork refcounting and leave SQLCipher's envelope. Bodies over 256KB truncate with an explicit marker rather than silently. ([ADR 0014](docs/architecture/decisions/0014-attachment-persistence-and-replay.md))
- **One injection point.** `formatAttachmentsForContext` has a single call site, and the live injection in the orchestrator was **deleted** — record-before-read means two callers would double-inject the current turn. ([attachmentContext.ts](src/events/attachmentContext.ts))
- **A failed route becomes a named placeholder, never silence.** No vision model configured, or one that can't accept images, and the main model is told exactly that plus the setting to fix — so it says it cannot see the image instead of inventing one. An ineligible backend is refused *before* the request, so an `image_url` block can never reach a text-only endpoint and 400 it.
- **`assertNoArrayContent` guards the one choke point** every pipeline flows through, keeping `image_url` content blocks away from the main model no matter which path a turn takes.
- **Transcript thumbnails share one render path** between live and restore, because a restore-only path is the failure mode that passes every live test. Blobs are fetched lazily, once per blob per session view, into a box reserved at its final size so arrival causes no reflow.

Setup is one custom-model entry declaring `"acceptsImages": true` and `"subagentRoles": ["image-describe"]` — there's a **Kimi Vision (Moonshot)** template that does both — then pick it under **Settings → Image Description (Vision)**. The picker filters on *both* gates the router enforces, so a model that would be refused at request time never appears as an option.

**Database upgrade, one-way.** This release migrates the database from schema v1 to v2 — the first versioned upgrade. It is additive, but not reversible: a database opened by this build and then by an older build loses its blob rows. ([migrations.ts](src/events/migrations.ts))

### The freeform drawing pad is back, gated on a live vision model

The `/draw` canvas has been dark behind a compile-time flag since before vision existed — an image nothing could read was worth nothing. Now it produces an ordinary image attachment: it lands in the composer as a chip, gets described, thumbnails in the transcript, and replays on reload, exactly like a screenshot. It no longer mints a transcript-only drawing turn that the model never saw.

Availability is checked per request at four points — the pad button, the `/draw` route, `/health`, and the upload itself — so a phone page opened before you changed the setting refuses with a named reason instead of dead-ending. The QR popup says which mode you're in. The ASCII editor is never gated. Drawings are also flattened onto opaque white at export: the canvas is transparent where undrawn, so an exported drawing used to composite onto the chat's dark background and hand the vision model alpha to interpret. ([drawingServer.ts](src/providers/drawingServer.ts), [availability.ts](src/subagents/availability.ts))

### Custom models can declare three provider quirks they previously couldn't

Real third-party endpoints disagree with the OpenAI shape in small ways that a boolean can't express. Three new optional axes on a `moby.customModels` entry:

- **`temperatureFixedValue`** pins the request temperature per model. Moonshot's Kimi accepts only `1`; the previous boolean could say "supports temperature" or "doesn't", which forced the *global* temperature to 1 for every model to satisfy one of them. Both Kimi templates now carry it, and the client logs when the pin overrides a differing global.
- **`disableThinkingParam`** is an object of request params (e.g. `{"enable_thinking": false}`) merged in whenever a caller asks for `thinkingMode: 'disabled'` — which every subagent role does. Moby still never *invents* such a param, because a wrong guess is a 400: no declaration, no merge. This closes a 30s image digest that was burning reasoning tokens the router had explicitly asked to skip.
- **`streamingToolCalls`** was already valid at runtime but absent from the JSON schema, so declaring it was an editor error. Now declarable. The shipped Kimi templates deliberately do **not** enable it until a real Moonshot turn confirms it streams tool deltas.

Practical guidance unchanged: point subagent roles at a fast non-reasoning model. An entry that declares no off-knob keeps paying the reasoning tax on every sub-call.

### Requests survive slow providers, and failures name the right one

- **`moby.requestTimeoutMs`** (default 60000, floor 5000) replaces a hardcoded timeout that lost whole turns mid-loop on slow backends. Resolved **per request** rather than pinned at construction — `HttpClient`s are cached per endpoint, so a fixed value would freeze whatever the setting happened to be when that endpoint was first used.
- **Abort and timeout now reach every request shape.** `httpClient` combines the caller's signal with the timeout via `AbortSignal.any` instead of choosing one, so a user abort keeps its `AbortError` identity while only the timeout maps to `ECONNABORTED`; `chat()` forwards `options.signal`, so Stop cancels a non-streaming probe; and `streamChat`'s inactivity watchdog now **rejects** on its zero-data branch. That branch previously did nothing and never re-armed — the actual mechanism behind "a hung stream never self-terminates". ([ADR 0008](docs/architecture/decisions/0008-request-scoped-stream-lifecycle-and-interrupt-teardown.md) follow-up)
- **401 / 500 / ENOTFOUND name the active provider**, derived from the failing model's endpoint host rather than always saying DeepSeek. Custom models are pointed at *Set Custom Model API Key* instead of the DeepSeek key setting.

### Token accounting counts what the API actually bills

An investigation into "image turns over-count by ~2.4×" ended with the image hypothesis **falsified** — the image bytes never entered any counted payload — and two real defects in its place. The probe's `crossValidateTokens` counted the tools-definition JSON while the streaming site passed no `tools` at all, producing a disagreement equal to the entire tools share (~11 schemas ≈ 4K tokens). And the calibration sample's character count covered message content only, while `prompt_tokens` bills messages *and* tools, so every short tool-bearing turn inflated the ratio. Image turns correlated only because they are short turns where the tools share dominates.

`countRequestChars` now mirrors `countRequestTokens`' traversal, and the streaming validate site passes its tools array. The `(with images)` request log was also relabelled "(attachments on this turn)" — it was attachment metadata, never wire content, and it sent an entire day's investigation chasing a leak that never existed.

### Two defects found by the dev-host verification pass

Both surfaced while exercising the image work against a fake OpenAI-compatible backend in a real VS Code instance, and neither was visible to any test tier.

- **Custom models without native tool calling paid for every turn twice.** The legacy pipeline branch keyed on "not a reasoner", so any entry without `streamingToolCalls` entered `runToolLoop` — including entries declaring `toolCalling: 'none'`. The client only attaches tools for native tool callers, so those probes went out with no tools, could never return a tool call, and had their entire answer discarded when the streaming pass regenerated it. Two billed generations per turn, every turn. Now gated on native tool calling, which leaves V3 chat untouched and makes non-native entries behave like R1, which already skipped the loop. Like R1, they now sit outside [ADR 0011](docs/architecture/decisions/0011-verification-gated-turn-completion.md)'s native-tool-loop verification gate.
- **A multi-file drop attached in encode-completion order.** Each file appended its chip when its own decode finished, so a small image overtook a large one — three dropped screenshots became chips ordered 1, 3, 2, and the digests reached the model in that same scrambled order with nothing signalling it. Both ingest paths are now sequential.

### Testing

The Playwright suite is now **tiered by cost**, because the config has no project filter and `playwright test` meant all of it: `test:e2e:harness` (~45 tests, no VS Code, no model calls) runs on every check, `test:e2e:vscode` when the extension host changed, and the full `test:e2e` (~7.5 minutes, real tokens) as a release gate. The workflow suite itself went from 102 failures to zero — the failures were test-infrastructure staleness rather than product bugs, and the invariants learned repairing it (never count rendered turns, never select a session by list position, tolerate either edit mechanism) are recorded in [CLAUDE.md](CLAUDE.md).

## [0.6.1] - 2026-07-04

A bug-fix patch: plans now write to (and inject from) the right place, history restore matches the live render, the startup API-key prompt stops nagging keyed setups, and deleting a session updates the list instantly. No new features or config; no breaking changes.

### Plans write to `.moby-plans/` and inject every turn — not only after the popup is opened (ADR 0009)

Two failures in the active-plan path, both observed 2026-07-03. When asked to "save the plan into the plan file," a tool-calling model resolved the bare filename to the **workspace root** and `createFile` silently `mkdir -p`'d a stray copy there, leaving the real `.moby-plans/<name>.md` untouched. Separately, an active plan on disk wasn't injected into the prompt until the Plans popup had been opened once in the session (the only thing that scanned disk).

- **The plan path is now explicit at every mention.** A `.moby-plans/` constant threads through `getActivePlansContext`/`getActivePlanReminder`, the truncation marker, and the injected block headers (`## .moby-plans/<name>`), and the intro instruction tells the model to `write_file`/`edit_file` to that exact path — not a bare filename at the repo root. ([src/providers/planManager.ts](src/providers/planManager.ts))
- **Active plans inject without opening the popup.** Both context getters now `scanPlans()` (disk read, no UI emit) on every read, so a plan that's active on disk — or one the model just wrote to `.moby-plans/` mid-turn — is injected from the next turn on. A `webviewReady` `refresh()` warms the toolbar badge on a fresh webview. ([src/providers/planManager.ts](src/providers/planManager.ts), [src/providers/chatProvider.ts](src/providers/chatProvider.ts)) Design sketch for a future plan-specific tool: [docs/plans/plan-tools.md](docs/plans/plan-tools.md).

### History restore now matches the live render — modified files present, one dropdown per code block, correct file status (ADR 0003)

The restore path (persisted events → `projectFull`) diverged from the live stream (`projectIncremental`), which ADR 0003 says must be identical. Three root causes:

- **`write_file`- and shell-touched files were missing on restore.** They only populated the live `autoAppliedFiles` side-channel and never fired `onCodeApplied`, the sole producer of a *persisted* `file-modified` event. A new `diffManager.onFileRegistered` event — fired from all four `register{Tool,Shell}{Created,Modified,Deleted}` methods — is persisted by the orchestrator as a `file-modified` structural event, so restore shows the same Modified Files as live. ([src/providers/diffManager.ts](src/providers/diffManager.ts), [src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts))
- **The created/modified/deleted distinction was lost on restore** (everything read back as "edited"). The `action` that drives those labels lived only in the live side-channel; it's now carried through the whole persist→restore path — the shared `file-modified` event, both projector sites, and the gateway render. ([shared/events/TurnEvent.ts](shared/events/TurnEvent.ts), [media/events/TurnProjector.ts](media/events/TurnProjector.ts), [media/actors/message-gateway/VirtualMessageGatewayActor.ts](media/actors/message-gateway/VirtualMessageGatewayActor.ts))
- **Code blocks doubled on restore.** `text-append` keeps the raw fence *and* a separate `code-block` event is extracted from it; the live stream never emits `code-block`, so restore rendered a second dropdown. The `code-block` case in the gateway is now a no-op — the fence is already in the text segment. ([media/actors/message-gateway/VirtualMessageGatewayActor.ts](media/actors/message-gateway/VirtualMessageGatewayActor.ts))
- Tests: per-kind `onFileRegistered` payloads and orchestrator persistence ([tests/unit/providers/diffManager.test.ts](tests/unit/providers/diffManager.test.ts), [tests/unit/providers/requestOrchestrator.test.ts](tests/unit/providers/requestOrchestrator.test.ts)), restore action passthrough ([tests/actors/message-gateway/VirtualMessageGatewayActor.test.ts](tests/actors/message-gateway/VirtualMessageGatewayActor.test.ts)).

### The startup API-key prompt respects the active model's effective key

`checkApiKey` only checked the global `moby.apiKey` secret, so it nagged "API key is not set" even when the active model was already usable — a custom model with its own per-model key, a local model with a registry placeholder (e.g. Ollama), or `DEEPSEEK_API_KEY` in the environment. It now routes through the same model-aware `isApiKeyConfigured()` the send button uses, so the toast fires only when the active model genuinely has no key. ([src/extension.ts](src/extension.ts))

### Deleting a history session updates the list instantly + a batched-broadcast correctness fix

Deleting a session from the history modal didn't remove the row until the modal was closed and reopened. Two fixes:

- **Optimistic removal (direct).** `confirmDeleteSession` relied entirely on the extension's `historySessions` echo to re-render — a single point of failure. It now drops the row locally and re-renders immediately (mirroring `cancelDeleteSession`); the echo still reconciles. ([media/actors/history/HistoryShadowActor.ts](media/actors/history/HistoryShadowActor.ts))
- **Batched broadcasts no longer drop co-published updates (root cause).** `EventStateManager.flushPendingBroadcasts` merged changed keys from *all* pending publishes under a single `lastSource`, and `broadcast()` skips the source actor for every key it's handed — so an actor that co-published any key in the same rAF frame was wrongly skipped for keys **other** sources published (and, symmetrically, could be echoed its own publish). The modal's `open()` publishes `history.modal.visible` in the same frame as an incoming `history.sessions`, so the list could render stale until a reopen. Pending broadcasts are now grouped **by source**, keeping each broadcast's skip correct. This only manifests with `batchBroadcasts: true` (the production default), which is why the synchronous test suite never caught it. ([media/state/EventStateManager.ts](media/state/EventStateManager.ts))
- Tests: optimistic delete without an echo ([tests/actors/history/HistoryShadowActor.test.ts](tests/actors/history/HistoryShadowActor.test.ts)) and a batching-mode regression proving co-published keys are delivered and self-publishes are not echoed ([tests/unit/state/EventStateManager.batching.test.ts](tests/unit/state/EventStateManager.batching.test.ts)).

## [0.6.0] - 2026-06-21

### Temporal grounding now covers data you *write*, not just answers you give (ADR 0013)

A traced run built an app and populated it with **stale** real-world data (an old World Cup), calling `web_search` zero times — and the miss happened at the very first iteration, with the ADR 0007 temporal directive already fresh at the top of the prompt. So it wasn't salience decay; it was **task misclassification** — the model filed "seed this app with real-world facts" as a coding task, not as a time-sensitive lookup.

- **The temporal directive now names written data explicitly.** A clause added to the always-present `TEMPORAL CONTEXT` block states that seeding/populating/hard-coding real-world facts (rosters, fixtures, standings, prices, versions, officeholders) into a source or data file *is* a time-sensitive lookup — verify with `web_search` before writing, don't seed from memory. The fix sits at **primacy** (the iteration-1 decision point where the miss occurs), not in a recency re-pin: an adversarial design pass rejected mirroring ADR 0009's plan-reminder re-pin here, because the date is *static* within a turn — re-pinning it just re-states wording the model already ignored while diluting the *dynamic* plan reminder sharing that slot. ([src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts)) Decision, the rejected re-pin designs, and the deferred behavioral backstop: [ADR 0013](docs/architecture/decisions/0013-temporal-grounding-data-seeding.md). New regression test in [tests/unit/providers/requestOrchestrator.test.ts](tests/unit/providers/requestOrchestrator.test.ts).

### Project-root awareness — works when the project lives in a subdirectory (ADR 0012)

Fixes a cluster of bugs that all stem from one assumption — that the workspace root is the project root — broken when `dotnet new` (or any scaffolder) creates the project one level down. Surfaced together in a traced session whose `.csproj` sat in a subdirectory.

- **Build artifacts no longer pollute the file pipeline.** `shouldIgnoreWatcherPath` was build-dir-aware only at the path's first segment, so a *nested* project's `obj/`/`bin/Debug/` leaked into the Modified Files list, history, and the verification gate (≈40 webview `file not found` warnings, and the ADR 0011 gate holding turns open chasing empty MSBuild `.cache` files). `.NET` artifacts (`obj/` at any depth, `bin/<config>/`) are now caught structurally, and the broader build dirs (`dist`/`build`/`out`/`target`) are anchored at the resolved project root — preserving the "don't false-ignore a deep `src/build/`" safety. ([src/utils/workspacePaths.ts](src/utils/workspacePaths.ts), [src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts))
- **The verification gate (ADR 0011) only verifies real deliverables.** Generated build output is filtered out of the present-but-empty check, so an empty `obj/…cache` can never hold a turn open. ([src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts))
- **Edit safety (ADR 0006) is no longer silently dormant on a subdirectory project.** `discoverCheckCommand` now resolves the nearest project root and runs the check there, instead of probing only the workspace root and finding no `.csproj`. ([src/providers/editValidation.ts](src/providers/editValidation.ts))
- **File-context attachment resolves against project roots.** Attaching a path relative to a nested project (e.g. `Program.cs` when the `.csproj` is in `app/`) now finds the file. ([src/providers/fileContextManager.ts](src/providers/fileContextManager.ts))
- New `findProjectRoots` (bounded BFS, fast path for root-level repos) + `resolveWorkspacePath` underpin all of the above. Decision + alternatives: [ADR 0012](docs/architecture/decisions/0012-project-root-awareness.md). 21 new tests: the resolver/ignore/path-resolution unit suite ([tests/unit/utils/workspacePaths.test.ts](tests/unit/utils/workspacePaths.test.ts)), nested-project check discovery ([tests/unit/providers/editValidation.test.ts](tests/unit/providers/editValidation.test.ts)), and the verify-gate artifact filter ([tests/unit/providers/requestOrchestrator.test.ts](tests/unit/providers/requestOrchestrator.test.ts)).

### Shell commands coalesce into one dropdown per text response

Consecutive shell executions within a text-delimited section now merge into a single "Ran N commands" dropdown — the same coalescing tool calls and thinking iterations already use. Previously every shell execution opened its own dropdown, fragmenting a multi-command turn. Mirrors the existing tool-batch grouping (`_activeShellGroup`, reset on each text segment), with batch-relative result routing so each command's output lands on the right row. ([media/actors/turn/MessageTurnActor.ts](media/actors/turn/MessageTurnActor.ts)); 4 new tests in [tests/actors/turn/MessageTurnActor.test.ts](tests/actors/turn/MessageTurnActor.test.ts).

### ASCII diagrams land in the composer instead of auto-sending; drawing page hidden

- **A diagram from the phone now stages in the input box for review.** Previously an ASCII diagram sent from the drawing-pad phone page was code-fenced and **auto-sent** as its own turn the instant it arrived. It now **appends into the composer** (below anything already typed, blank-line separated, focused) so you can wrap a prompt around it and send when ready. Adds `InputAreaShadowActor.appendText()`; the ASCII handler stages instead of posting `sendMessage`. ([media/actors/input-area/InputAreaShadowActor.ts](media/actors/input-area/InputAreaShadowActor.ts), [media/actors/message-gateway/VirtualMessageGatewayActor.ts](media/actors/message-gateway/VirtualMessageGatewayActor.ts))
- **The color drawing page is hidden until image support exists.** The drawing pad renders an image in chat but it is never sent to the model (no multimodal support yet) — a dead end. The "Draw Mode" button is removed from the ASCII editor and the `/draw` route redirects to it, both gated behind a single `IMAGE_MODE_ENABLED` flag so the page (`DRAWING_HTML`) is retained and re-enabling is a one-line flip. ([src/providers/drawingServer.ts](src/providers/drawingServer.ts))

### Active-plan recency pinning — the current step stays next to the live action (ADR 0009)

Closes the `914pm` plan-drift: with an active plan in `.moby-plans/`, the model followed it for the first few iterations of a long agentic turn, then began improvising — skipping a step, re-doing a completed one, and declaring "done" with checklist items untouched. The plan was in context the *whole time*; the failure was **salience, not absence**. The active plan was injected only into the system prompt (primacy), where it stays frozen at the head while 15+ iterations of reasoning and tool output pile between it and the model's current decision — classic "lost in the middle".

- **The full plan stays at primacy (orientation), now size-capped.** `getActivePlansContext` still injects active plans into the system prompt, but each plan body is capped (~1,500 chars, `… (truncated; full plan in .moby-plans/<name>)`) so an over-long plan can't crowd out the rest of the prompt. ([src/providers/planManager.ts](src/providers/planManager.ts))
- **A terse "current step" reminder is pinned at recency (steering).** A new `getActivePlanReminder()` derives `step N of M` + the *remaining* (unchecked) items from the plan's checklist (`[ ]`/`[x]` items, optionally numbered) and pins that compact block at the tail of the last user message — next to the model's live action. It carries only the derived pointer, never the prose, so there is no second copy to contradict the system-prompt one. Write your plan as a checklist (`- [ ]` items or a numbered `## Steps`) and Moby tracks the step and checks items off as it works; a free-form plan degrades gracefully to naming the plan with no pointer. ([src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts))
- **Re-pinned across the turn — change-driven, with a fade backstop.** At each iteration boundary the reminder is recomputed from `PlanManager` and re-pinned when the step pointer moves (the model ticked a box). A pure change-gate has a failure mode that is *exactly the drift this targets* — if the model stops ticking boxes, the pointer never moves, the gate never fires, and salience decays again — so a fade backstop re-anchors the reminder after 6 unchanged iterations regardless. It re-pins only the terse block (not the prose) and the floor resets on any change, so a steadily-advancing turn never pays for it. Wired into both the streaming and legacy `runToolLoop` agentic paths. Decision + alternatives: [ADR 0009](docs/architecture/decisions/0009-active-plan-recency-pinning.md); reference: [docs/architecture/integration/active-plan-context.md](docs/architecture/integration/active-plan-context.md).
- 24 new tests: `PlanManager` checklist parsing (`step N of M` from `[ ]`/`[x]` and numbered lists, free-form/empty-template degradation, all-complete, remaining-cap) and the `maxChars` truncation; the request-build split (terse reminder at recency, full plan in the system prompt, no prose duplication, PlanManager-tracking) and `maybeRepinPlanReminder`'s change-gate + fade backstop, plus a loop-driven wiring test ([tests/unit/providers/planManager.test.ts](tests/unit/providers/planManager.test.ts), [tests/unit/providers/requestOrchestrator.test.ts](tests/unit/providers/requestOrchestrator.test.ts)).

### Interrupting a generation no longer kills the new turn or races a second backend loop (ADR 0008)

Closes the on-stage interrupt failure: interrupting a running generation left the new turn's UI dead (`shellExecuting: NO CURRENT TURN ID — dropping message`) and, worse, let **two model loops run concurrently** and race on the same `write_file`, clobbering a file down to an empty shell. Two coordinated fixes:

- **Awaited teardown serialization.** `stopGeneration()` is now async and fires `generationStopped` only **after** the in-flight loop reaches its `finally` (a per-turn teardown signal resolved there). The webview's stop→`generationStopped`→send interrupt flow therefore can't begin the next turn while the prior loop is still unwinding, and the `sendMessage` handler also tears down + awaits any in-flight turn before starting (covering a bare concurrent send with no preceding stop). Only one `handleMessage` loop ever runs — the concurrent-`write_file` race is closed at the source. ([src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts), [src/providers/chatProvider.ts](src/providers/chatProvider.ts))
- **Request-scoped lifecycle events.** Every turn now carries a `requestId`; the chatProvider relay stamps it on the `startResponse` / `endResponse` / `shellExecuting` messages (read synchronously at fire time, so a dying request's late event carries its *own* id). The webview (`VirtualMessageGatewayActor`) routes turn state by it: a late `endResponse` from a **superseded** request is ignored instead of clearing the live turn, and a superseded shell event is dropped quietly instead of logging the misleading `NO CURRENT TURN ID`. This is defense-in-depth + diagnostics layered on top of the serialization. ([media/actors/message-gateway/VirtualMessageGatewayActor.ts](media/actors/message-gateway/VirtualMessageGatewayActor.ts))
- Decision + alternatives: [ADR 0008](docs/architecture/decisions/0008-request-scoped-stream-lifecycle-and-interrupt-teardown.md); reference: [docs/plans/interrupt-lifecycle.md](docs/plans/interrupt-lifecycle.md).
- Tests: teardown ordering (`generationStopped` fires only after the loop's `finally`) ([tests/unit/providers/requestOrchestrator.test.ts](tests/unit/providers/requestOrchestrator.test.ts)) and requestId scoping — stale end is a no-op, matching end clears, a superseded shell is not routed, version-skew back-compat ([tests/actors/message-gateway/VirtualMessageGatewayActor.test.ts](tests/actors/message-gateway/VirtualMessageGatewayActor.test.ts)).

### Verification-gated turn completion (ADR 0011)

A turn can no longer report **done** on a broken build or an empty/missing deliverable. This extends ADR 0006's invariant ("never report success on an edit that broke the build") from the edit-*batch* boundary to the *turn-completion* boundary, and closes the exact `914pm` failure: `Slide3Demo.razor` was clobbered down to an empty `<div>`, which **compiles fine**, so the build verdict was `clean` and the turn completed "successfully" — the user had to ask to restore it the next session. Build-pass ≠ artifact-produced.

- **Re-consults the build verdict at stop.** `EditValidator` now remembers its last batch verdict (`getLastVerdict`/`getLastBatch`); at the loop's terminal break, a trailing no-edit "done" after a `regression` gets one bounded repair pass (the captured build errors fed back) instead of completing on a broken tree. ([src/providers/editValidator.ts](src/providers/editValidator.ts))
- **Language-agnostic artifact-presence check.** A file the turn just wrote that reads back empty/whitespace holds the turn open with a "re-read and produce the content" nudge. Deliberately loose — it confirms only "present and non-empty," never "correct" — and ships **zero** language knowledge. It flags only *present-but-empty* files, never *missing* ones (a missing file is ambiguous — an intentional delete, or an unresolved path). ([src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts))
- **No new loop primitive.** Bounded by the budgets ADR 0006 already owns — the per-file `maxRepairAttempts` repair tracker (an empty file `maxRepairAttempts`× in a row stops re-injecting and warns) plus the iteration cap — and a one-shot guard for the regression re-inject so it can't loop even under an unbounded (`maxToolCalls ≥ 100`) iteration cap. Yields to 0006's terminal halt; never fights it. Wired into the streaming and legacy `runToolLoop` paths; the R1 reasoner-shell path is a documented follow-up. Config: `moby.editSafety.verifyOnStop` (default `true`). Decision: [ADR 0011](docs/architecture/decisions/0011-verification-gated-turn-completion.md); reference: [edit-safety.md](docs/architecture/integration/edit-safety.md).
- 13 new tests: `EditValidator` last-verdict accessors ([tests/unit/providers/editValidator.test.ts](tests/unit/providers/editValidator.test.ts)) and the stop-boundary gate — regression re-inject (one-shot), clean+non-empty accepts, clean-but-empty holds open, per-file budget bound + warning, inconclusive accepts, missing-not-flagged, `verifyOnStop:false`, non-auto no-op ([tests/unit/providers/requestOrchestrator.test.ts](tests/unit/providers/requestOrchestrator.test.ts)).

### Web search — query ledger + near-duplicate cache (ADR 0010)

Stops the near-duplicate **search storm**: a traced auto-mode turn issued **71 `web_search` calls** (≈140 `deepseek-v4-flash` digest calls), the overwhelming majority trivial rephrasings of the same handful of targets. Pairs with ADR 0007, which deliberately makes the model search *more* for time-sensitive facts — this bounds that so it can't degenerate into a storm.

- **Normalized cache key (cost).** The web-search cache key was exact-match (`query.toLowerCase().trim()`), so `worldcup2026 schedule` and `what is the worldcup2026 schedule` were different keys and the second sailed past the cache as a miss — re-running both the provider fetch **and** the digest subagent. A conservative `normalizeQueryKey` now collapses trivial rephrasings (lowercase, punctuation→space so `salah/worldcup2026` ≡ `salah worldcup2026`, whitespace-collapse, a tiny stopword strip). It is conservative by direction: a wrong normalization degrades to a cache **miss** (harmless re-fetch), never a wrong-answer **hit** — and it deliberately does **not** token-sort, so order-distinct queries (`dog bites man` ≠ `man bites dog`) don't collide. Because a hit returns the stored post-digest string, a near-duplicate now reaches **neither** the provider **nor** the subagent — zero fetches, zero digest calls. Settings (`depth`/`maxResults`) stay in the key, so a settings change still re-fetches. ([src/providers/webSearchManager.ts](src/providers/webSearchManager.ts))
- **Per-turn search ledger (behavior).** A cache only makes a redundant search *cheap* — the model still *issues* it and burns iterations. `WebSearchManager` now keeps a per-turn ledger of the searches the model ran (keyed by normalized query, with a one-line outcome incl. `0 results (nothing found…)` dead-end notes), reset each turn in `setRecentUserPrompt`. The orchestrator appends `renderSearchLedger()` to the `web_search` tool result (`dispatchToolCall`, and the R1 path) — on the result rather than the system prompt, because the prompt is built once per turn and can't carry a ledger that grows *during* the tool loop. **A ledger, not a limit:** a hard block reads as a dead end and makes the model stop the turn; the ledger informs without halting, so it declines the redundant call but keeps working. ([src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts))
- Decision + alternatives: [ADR 0010](docs/architecture/decisions/0010-web-search-query-ledger-and-cache.md); full pipeline + settings: [docs/guides/web-search.md](docs/guides/web-search.md). The `read_file` generalization is a deliberate guarded fast-follow (it's correctness-sensitive — a wrong "unchanged" feeds stale content), tracked in the ADR.
- 17 new tests: `normalizeQueryKey` (collapse, the order-distinct false-collision guard, degenerate fallback), normalized hits skipping provider + subagent, settings/TTL/`clearCache` partitioning, the per-turn ledger (rendering, near-duplicate collapse, zero-result/error dead ends, turn reset, cross-turn cache-hit ledgering) ([tests/unit/providers/webSearchManager.test.ts](tests/unit/providers/webSearchManager.test.ts)), and the orchestrator ledger-append wiring ([tests/unit/providers/requestOrchestrator.test.ts](tests/unit/providers/requestOrchestrator.test.ts)).

### System-prompt temporal grounding — always-present date + staleness directive (ADR 0007)

Closes the *confidently-stale* failure mode: a model answering a time-sensitive question from training memory and never reaching for `web_search`, because nothing in the prompt told it its knowledge might predate the event (the traced 9:14pm session asserted "the 2026 World Cup hasn't happened yet" and never searched).

- **Today's date and a staleness directive are now in the system prompt on _every_ turn**, not only when a manual-mode web search happened to pre-fetch results. Previously the date entered the prompt in exactly one place — the `--- WEB SEARCH RESULTS (<date>) ---` header — so a normal (non-search) turn carried no date and no "your knowledge may be stale" cue at all. A new always-present **`--- TEMPORAL CONTEXT ---`** block (section 4.5 of `buildSystemPrompt`, between the web-search section and active plans) supplies today's date plus an explicit instruction: for time-sensitive facts — current events, live scores/standings, prices, latest library versions, who currently holds a title — do **not** answer from memory; call `web_search` first and prefer fresh results over prior knowledge. The directive is model-agnostic ("may be out of date", no hard-coded cutoff) since Moby runs an open model registry, and degrades gracefully when search is unavailable that turn. Decision + alternatives: [ADR 0007](docs/architecture/decisions/0007-system-prompt-temporal-grounding.md); section-by-section reference: [docs/guides/system-prompt.md](docs/guides/system-prompt.md). ([src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts))
- **One source of truth for the date.** `new Date().toLocaleDateString(...)` is hoisted out of the `if (webSearchContext)` branch so it is computed once per prompt build; the temporal block and the web-search header share that single value and can't drift.
- **Subagent prompts stay clean.** Per-role subagent prompts (e.g. the web-search-digest role) are built separately and do **not** inherit the temporal block — a digester ranking already-fetched results must not be told to "search first". Locked in by test.
- Pairs with [ADR 0010](docs/architecture/decisions/0010-web-search-query-ledger-and-cache.md) (per-turn search ledger + near-duplicate cache), which bounds the extra searches this directive encourages — 0007 raises search propensity, 0010 caps the cost.
- 6 new tests: temporal block present on a no-search turn, a deterministic date under a mocked clock, ordering before active plans, a single shared date source on a web-search turn, presence on the reasoner path ([tests/unit/providers/requestOrchestrator.test.ts](tests/unit/providers/requestOrchestrator.test.ts)), and the subagent exemption ([tests/unit/subagents/roles/webSearchDigest.test.ts](tests/unit/subagents/roles/webSearchDigest.test.ts)).

## [0.5.0] - 2026-06-19

### Edit safety — checkpoint + differential validation gate (ADR 0006)

Closes the *match-but-garbled* corruption case (a SEARCH that matches but a REPLACE the model emitted with dropped/mangled tokens — diagnosis in [docs/plans/improve-file-corruption.md](docs/plans/improve-file-corruption.md)). Invariant: never leave a file worse than found; never report success on an edit that broke the build.

- **Auto-mode edits are now wrapped in a fail-safe transaction.** Before each auto-applied edit — both `edit_file` SEARCH/REPLACE and `write_file` full rewrites — the file's pre-edit content is checkpointed; the tool-iteration's edits form an atomic batch. After the batch, the project's **own** check command — discovered from workspace markers (`dotnet build` / `npm run build|typecheck|test` / `make check|build` / `cargo check` / `go build`), gated by the command-approval system, no bundled language parsers — runs once. **Auto mode stays Auto** — it never demotes to per-edit approval; when an edit can't be applied safely the turn **halts** with files at last-good. Disable via `moby.editSafety.validate = off`; checkpoint-only via `moby.editSafety.checkpoint`. Decision + alternatives: [ADR 0006](docs/architecture/decisions/0006-edit-safety-checkpoint-and-validation.md); reference + test matrix: [edit-safety.md](docs/architecture/integration/edit-safety.md). ([src/providers/diffManager.ts](src/providers/diffManager.ts), [src/providers/editValidation.ts](src/providers/editValidation.ts), [src/providers/editValidator.ts](src/providers/editValidator.ts), [src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts))
- **Differential attribution — works from any starting state, not just a clean one.** The gate measures the project on the *pristine* tree before the turn's first edit (a one-time baseline probe), then classifies each batch against it: `clean` (builds), `regression` (clean→broken, or a *new* compiler error that wasn't there before — **reverted**), `held` (still broken but no new error — **kept**; the model is making progress), or `inconclusive` (no command / timeout / unapproved / unparseable — committed with a note, **never** reverted). Errors are compared as a line-shift-invariant set, so an edit that merely moves an existing error down the file isn't mistaken for a new one. The effect is a ratchet: a model fixing an already-broken file ratchets its errors down without false reverts, and only a batch that introduces a *new* break is rolled back — even from a broken start.
- **A regression reverts the batch to last-good and feeds the build errors back to the model to repair, autonomously, in the same turn.** The repair budget is **per file**: a file halts the turn only when *it* reverts with the **same** error `moby.editSafety.maxRepairAttempts` (default 3) times in a row — independent failures across different files never accumulate, and a *changing* error resets that file's budget (progress earns fresh attempts). Files repaired earlier in the turn stay committed.
- **`applyEdit` rejections no longer masquerade as success** — an edit the editor declines is no longer saved-and-reported-as-applied; it fails so the re-read loop retries.
- Reviewed adversarially before landing: a user **Stop** during the validation build, a missing toolchain (`ENOENT`), and idempotent no-op applies are all treated as inconclusive (commit, no spurious revert), never regressions. `dotnet build` / `make check` / `make build` are in the default command allowlist so the gate isn't dormant out-of-the-box. Validated end to end across every verdict (clean→clean, clean→regression→revert, broken→held, broken→clean). Known follow-ups (reverted-file "Modified Files" UX, last-iteration repair messaging, a `go build` error matcher) tracked in ADR 0006.

### Fixes — streamed responses no longer drop data on chunk boundaries

- **An SSE frame split across a network chunk boundary was silently dropped.** `streamChat` decoded and `split('\n')` each `fetch` chunk in isolation with no carryover buffer, so when one `data:` frame straddled two chunks the truncated tail failed `JSON.parse` (swallowed) and the head of the next chunk no longer started with `data: ` — losing the whole delta (content, reasoning, or a tool-call argument fragment). A multibyte UTF-8 character split across a `Buffer` boundary also decoded to U+FFFD. The stream is now framed with a persistent line buffer and a streaming `TextDecoder` (which retains an incomplete trailing code point), processing only complete newline-terminated lines and flushing any trailing partial line on stream end; CRLF endings are tolerated. This is independent of the diff-engine corruption work — model garble applies via exact match — but is documented alongside it in [docs/plans/improve-file-corruption.md](docs/plans/improve-file-corruption.md). ([src/deepseekClient.ts](src/deepseekClient.ts))
- 6 new regression tests: a content frame and a tool-call args frame each split mid-line across two chunks, complete-lines-plus-trailing-partial carryover, a multibyte char split across a byte boundary, a final frame without a trailing newline flushed on end, and CRLF framing. ([tests/unit/deepseekClient.streamChat.test.ts](tests/unit/deepseekClient.streamChat.test.ts))

## [0.4.1] - 2026-06-18

### Fixes — live "Modified Files" dropdown

- **The final auto-applied file could be missing from the live "Modified Files" dropdown** (it still showed correctly after a reload). The live dropdown is driven by a batched notification flushed at tool-batch boundaries, while restore replays the per-file `file-modified` structural events — so the last file's batch flush could be skipped before the turn ended, leaving the live dropdown one short. A final, idempotent `emitAutoAppliedChanges()` flush now runs before each end-of-response (normal / stop / error). It's incremental (`_lastNotifiedDiffIndex`), so it's a no-op when the tail was already sent, and it never touches the persisted events (restore is unaffected). Root cause and the planned single-source fix are documented as **Phase 3c** in [ADR 0003](docs/architecture/decisions/0003-events-table-sole-source-of-truth.md). ([src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts))

### Sessions open at the latest message

- **Opening a chat now lands at the bottom (the most recent turn) instead of the top**, as if you'd scrolled all the way through. The wrinkle was the virtual list: off-screen turns carry an estimated height until they bind and measure, so the running total — and thus the true bottom — only settles as the tail turns render. `VirtualListActor.scrollToEnd()` jumps to the bottom, binds and measures the tail, and repeats synchronously until the height stabilizes, so the first paint is already pinned to the bottom with no top-then-jump flash. Called at the end of `handleLoadHistory`. ([media/actors/virtual-list/VirtualListActor.ts](media/actors/virtual-list/VirtualListActor.ts), [media/actors/message-gateway/VirtualMessageGatewayActor.ts](media/actors/message-gateway/VirtualMessageGatewayActor.ts))

### Fixes — edit application no longer silently corrupts files

- **Auto-applied edits could clobber a file and still report success.** The diff engine's last-resort *location/anchor* matching reconstructed the target region from a few distinctive lines and wrote the model's REPLACE block over it — so a single misremembered line in the SEARCH (e.g. `this.turn` rewritten as an invented `this.current`) overwrote the file's real line instead of being rejected. Compounding it, a total no-match hit the idempotent-skip path in `applyCodeDirectlyForAutoMode` and returned `true`, so the model was told the edit applied and never re-read — driving a retry-then-corrupt loop. Now: location/anchor matching is **removed**, patch matching runs at `fuzzFactor: 0` (strict context; only whitespace differences tolerated), and an unmatched block **hard-fails** (`success: false`, file unchanged) so `RequestOrchestrator` surfaces its "re-read and resend a verbatim SEARCH" guidance. ([src/utils/diff.ts](src/utils/diff.ts), [src/providers/diffManager.ts](src/providers/diffManager.ts), [src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts))
- **Malformed `edit_file` payloads no longer masquerade as success.** A JSON parse failure on the tool arguments was logged and swallowed, leaving the generic tool acknowledgement in place; it now returns a parseable failure so the model resends. ([src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts))
- 6 new regression tests covering the above: no-clobber on a misremembered SEARCH and whitespace-only edits still applying ([tests/unit/utils/diff.test.ts](tests/unit/utils/diff.test.ts)); no-match returns false, writes nothing, and increments the failed-apply count ([tests/unit/providers/diffManager.test.ts](tests/unit/providers/diffManager.test.ts)); auto `edit_file` surfaces the re-read guidance to the model on failure ([tests/unit/providers/requestOrchestrator.test.ts](tests/unit/providers/requestOrchestrator.test.ts)).

### Fixes — sticky scroll

- **Auto-scroll now follows every kind of streamed content, not just markdown prose.** The follow used to depend on a cached `_nearBottom` flag plus a `mousemove` handler that disengaged on any mouse nudge during streaming, so discrete content — a dropdown host or a new text container appearing in one height jump — often failed to stick the way token-by-token text did. Follow is now driven purely by an `_autoScroll` intent: it sticks while engaged, disengages only on a genuine **drag-up** (a scroll that *decreases* `scrollTop` away from the bottom — content growth and programmatic follow never qualify), and re-engages when the user returns within 100px of the bottom. The `mousemove`-to-disengage behavior is removed. Still hard-gated on `_isStreaming`, so idle virtual-list churn never scrolls the viewport. ([media/actors/scroll/ScrollActor.ts](media/actors/scroll/ScrollActor.ts))
- **A debounced follow could yank a reader who scrolled away mid-window.** `trailScroll` is queued on a 16ms debounce; it now re-checks engagement at fire time so a drag-up during that window can't snap the user back to the bottom. A numeric `scroll.request` also syncs the drag-up baseline so a programmatic jump isn't misread as a user gesture.
- **The view settled a few pixels short of the bottom when a response finished.** The end-of-stream re-renders (finalizing the last markdown, dropping the streaming cursor, completing the thinking/tool dropdowns) nudge the height *after* `_isStreaming` flips off, so the resize-driven follow ignored them. On stream end, if the user was still following, the viewport now re-snaps to the true bottom once those renders settle.
- **The "Thinking" dropdown no longer steals your scroll.** When a new reasoning step arrived, coalescing replaced the dropdown's `innerHTML` and recreated the inner scroll body at the top — yanking a reader to the top of the dropdown. `renderThinkingGroup` now preserves the body's scroll position across the re-render (pinned to the bottom if you were following it, otherwise your exact offset), and a redundant double-render per step was dropped. ([media/actors/turn/MessageTurnActor.ts](media/actors/turn/MessageTurnActor.ts))
- New `ScrollActor`/`MessageTurnActor` regression tests: follow on discrete growth, no-yank after drag-up, the debounce-window race, the scroll-request baseline, mouse-move no longer disengaging, and thinking-body scroll preservation. Change cleared a three-lens adversarial review (regression / follow / coalescing).

## [0.4.0] - 2026-06-17

### Subagent web-search digest

- **Tool-routing compression layer for web search.** Verbose web-search output is now routed through a cheap secondary model that digests it before it reaches the main model, with a fully transparent fallback to raw output on any failure (worst case it's a no-op). Entry point `SubagentRouter.route()` ([src/subagents/router.ts](src/subagents/router.ts)); the `web-search-digest` role ([src/subagents/roles/webSearchDigest.ts](src/subagents/roles/webSearchDigest.ts)); wired into both the manual (`searchForMessage`) and auto (`searchByQuery`) paths of [src/providers/webSearchManager.ts](src/providers/webSearchManager.ts). Off by default (`moby.subagents.web-search-digest`), with a user-tunable max-results cap. Declared on `deepseek-v4-flash-thinking` and `deepseek-v4-pro-thinking`.
- Added auto-mode (`searchByQuery`) routing tests, closing the prior coverage gap.

### UI — smooth dropdown open animations

- **Thinking, tools, shell, and pending dropdowns now open with the same smooth `max-height` transition as the code block.** Root cause: their click handlers re-rendered `innerHTML` on toggle, destroying the element mid-transition so it snapped open. They now flip the host `expanded` class + toggle glyph on the *persistent* element instead ([media/actors/turn/MessageTurnActor.ts](media/actors/turn/MessageTurnActor.ts)), while streaming-driven re-renders still restore the open state from the persisted flag.

### UI — coalesced thinking & tool dropdowns

- **Thinking iterations and tool batches now collapse into one dropdown per text-delimited section.** Assistant text output is the sole section delimiter; within a section every tool batch merges into a single "Used N tools" container and every reasoning pass merges into one "Thinking — N steps" container, generalizing the existing Modified/Pending Files coalescing. Previously the R1 reason→act loop produced a separate dropdown per iteration, scattering one logical turn across many boxes; interleaved tools/thinking no longer split each other. Contained entirely to [media/actors/turn/MessageTurnActor.ts](media/actors/turn/MessageTurnActor.ts) — live streaming, history restore, and scroll-rebind all funnel through the same `startToolBatch` / `startThinkingIteration` methods, so all three paths coalesce identically. Single-iteration sections render byte-identically to before.
- **Appended items slide in.** A tool call or thinking step joining an already-visible dropdown plays a one-shot entrance (`.item-enter`) instead of popping when the body re-renders; the first item of a fresh dropdown rides the container's bubble-in, status/content re-renders never replay the animation, and history restore stays silent (gated to live streaming).
- 9 new `MessageTurnActor` regression tests (merge, section split, offset-mapped status updates, group toggle, append animation, restore silence); the thinking-coalescing change additionally cleared a three-lens adversarial review (restore / streaming / CSS) with zero findings.

### Model selector defaults to V4

- The webview pre-load model state now defaults to `deepseek-v4-pro-thinking` instead of the legacy `deepseek-chat`, so fresh installs land on a current model. Reasoner-specific controls remain intact when `deepseek-reasoner` is selected. ([media/actors/model-selector/ModelSelectorShadowActor.ts](media/actors/model-selector/ModelSelectorShadowActor.ts))

### Fixes

- **V4 context budget was silently capped at 128K.** `ContextBuilder` now sources each model's input budget from the model registry's new `contextWindow` capability instead of a separate hardcoded table that never knew about V4. V4 Pro/Flash budget off their real 1,048,576-token window (reserve = the model's registered max output); Reasoner's reserve matches its registered 65K output. ([src/context/contextBuilder.ts](src/context/contextBuilder.ts), [src/models/registry.ts](src/models/registry.ts))
- **"Modified files" dropdown missing on history restore.** Auto-mode edits now always pass `filePath` to `sendCodeAppliedStatus`, so the `file-modified` structural event records — the only input that drives the restore dropdown. The previous gate on `!skipNotification` dropped it, since the real auto path passes `skipNotification=true`. ([src/providers/diffManager.ts](src/providers/diffManager.ts))
- **Sticky scroll stopped following streamed content.** User-driven scroll re-engages auto-scroll on the 100px near-bottom threshold (was an unreachable 5px while content streams), while passive content-resize stays strict so reading just above the bottom isn't yanked down. Combined with the earlier idle-scroll fix (resize-driven follow now gated on `_isStreaming`), the viewport only chases new content when you're actually at the bottom of a live stream. ([media/actors/scroll/ScrollActor.ts](media/actors/scroll/ScrollActor.ts))
- **Max output tokens slider looked dead.** `setMaxTokens` was the only slider bypassing `SettingsManager`, so it emitted no debug output and appeared to do nothing; it now logs via `settingsChanged`, sends the model id to avoid a wrong per-model-key write, and the slider label divides by 1000. ([src/providers/chatProvider.ts](src/providers/chatProvider.ts), [media/actors/model-selector/ModelSelectorShadowActor.ts](media/actors/model-selector/ModelSelectorShadowActor.ts))
- **Crash on ask-mode multi-tool batches.** An ask-mode `edit_file` opens a blocking diff approval that resets the batch mid-iteration (`closesBatch`); a later tool in the same iteration then indexed into the emptied array (`TypeError: Cannot set properties of undefined`), error-finalizing the turn. The running-status update is now wrapped in the same bounds guard the final-status block already used, in both `runStreamingToolCallsLoop` and `runToolLoop`. ([src/providers/requestOrchestrator.ts](src/providers/requestOrchestrator.ts))

### Housekeeping

- Dropped the invalid `"AI"` marketplace category (not an official VS Code category).
- Added `shared/**` to `.vscodeignore`.

## [0.3.0] - 2026-05-01 (Pre-Release)

### Markdown rendering — markdown-it integration

- **Replaced inline regex transforms with `markdown-it`** ([media/actors/turn/MessageTurnActor.ts](media/actors/turn/MessageTurnActor.ts) `formatContent`). The previous pipeline did a manual `escapeHtml` pass plus regexes for `<code class="inline-code">`, `<strong>`, `<em>`, and `<br>`; everything else (tables, headings, lists, blockquotes, links) leaked through as literal text. Now markdown-it (`html: false, breaks: true, linkify: true, typographer: false`) handles the prose end-to-end:
  - Tables (`| a | b |`) render properly.
  - Headings (`#`, `##`, etc.) render as `<h1>`/`<h2>`.
  - Bullet and numbered lists render as `<ul>`/`<ol>`.
  - Blockquotes (`>`) render as `<blockquote>`.
  - Links (`[text](url)`) render as anchors; bare URLs with an explicit scheme (`https://...`) auto-linkify.
  - Nested bold/italic (`**outer *inner* outer**`) handled cleanly — the previous regex couldn't.
- **HTML-escape pass subsumed.** `html: false` is markdown-it's built-in escape, so model-emitted raw HTML (`<a>`, `<u>`, `<font>`, `<script>`) still lands as escaped text rather than live DOM. Drops the manual two-pass `escapeHtml` middleware that shipped earlier in the 0.3.0 cycle as a stopgap. Closes the "purple highlighting" bug originally observed when V4-thinking emitted raw `<a href>` anchors for layout under `reasoning_effort=max`.
- **Linkify-it fuzzy modes disabled** (`fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false`). Without this, linkify-it auto-links any `name.tld`-shaped string — `tictactoe.py`, `server.io`, `build.sh`, `crate.rs`, `main.dev`, `module.co` are all real ccTLDs and were rendering as live links pointing at speculative URLs. Explicit `https://...` URLs and `[label](url)` markdown still autolink.
- **Code blocks unchanged in shape and behavior.** Fenced blocks are still pre-extracted with the apply/diff/copy buttons + `# File:` language inference + R1 fence-flip and orphan-fence guards from before. They never reach markdown-it — placeholders are surrounded by blank lines so they render as their own paragraph and the rendered code-block `<div>` doesn't end up nested inside `<p>`.
- **`.inline-code` class preserved** via a markdown-it `code_inline` renderer override; existing CSS keeps hitting.
- **Streaming-safe.** Trailing unclosed fence still stripped before markdown-it sees the prose, so mid-stream backticks don't leak as malformed inline code. Partial bold/italic mid-stream renders as text until the closer arrives — same behavior as before. Streaming code blocks themselves remain hidden until the closer arrives; the activity label still signals "Generating code..." at the turn level. Inline streaming code-block design captured in [docs/plans/streaming-code-blocks.md](docs/plans/streaming-code-blocks.md) for a future release.
- System-prompt nudge: *"Output renders as markdown. Use markdown syntax (links, tables, lists), not raw HTML tags."* added to both minimal and standard prompt variants.
- 117 `MessageTurnActor` tests pass — including 4 new linkify regression cases (file-name patterns don't autolink, explicit URLs and markdown links still do) and the existing HTML-escape guards (`<a>raw</a>` rendering as text, `<script>` not executing).

### Context cleanup — orientation-only editor header

- **Editor context shrunk to a 4-line orientation header.** `FileContextManager.getEditorContext` ([src/providers/fileContextManager.ts](src/providers/fileContextManager.ts)) now returns only `Current File / Full Path / Language / Total Lines`. Removed in this pass:
  - `--- FULL FILE CONTENT ---` block (was 20-200K+ tokens per turn for non-trivial files)
  - `--- RELATED FILES IN WORKSPACE ---` block (paths-without-content, marginal value)
  - `findRelatedFiles` subprocess work — up to 6 `find` / `rg` / `grep` spawns per request with 2-3s timeouts each (worst-case ~15s of subprocess work before the LLM call even started; typical 100-500ms)
  - `Cursor at line N` line
  - `Selected code (lines A-B): <text>` block — was a Ctrl+A / large-selection blast-radius hazard
- **Why all of it:** native-tool models (V4 series, V3 chat) have `read_file`, `outline`, `find_symbol`, `get_symbol_source`, `find_definition`, `find_references`. They can fetch precisely what they need on demand cheaper than always-on injection. R1's shell tool covers the same ground via `cat`/`sed`/etc. The orientation header still names the file the user has focused, so the model has the entry point.
- **Token impact:** sessions with the active editor open used to pay 20-40K tokens per turn for a 5K-line file (up to 200K for a 50K-line file). Now ~20 tokens regardless of file size or selection. Ctrl+A no longer matters.
- **Latency impact:** removes the per-request subprocess spend entirely.
- 40 fileContextManager unit tests still pass; tests directly asserting on the removed blocks were rewritten as regression guards (no body, no related-files, no cursor, no selection text, no `spawnSync` calls).
- See [docs/plans/context-cleanup.md](docs/plans/context-cleanup.md) for the full audit + remaining phases (instrumentation, snapshot keyFacts wiring, dead-write cleanup).

### LSP integration

- **Five LSP-backed navigation tools** for native-tool models (V3 chat, V4-flash-thinking, V4-pro-thinking):
  - `outline(path)` — symbol tree of a file (functions, classes, methods) without reading bodies. Cheap orientation for large files.
  - `get_symbol_source(path, symbol)` — slice one symbol's body without reading the whole file. Handles overloads (returns all matches).
  - `find_symbol(name, maxResults?)` — workspace-wide symbol search via `executeWorkspaceSymbolProvider`.
  - `find_definition(path, line?|symbol?, maxResults?)` — jump from a reference to its declaration. Accepts `(file, line)` or `(file, symbol)`. Handles modern `LocationLink` and legacy `Location` shapes.
  - `find_references(path, line?|symbol?, maxResults?)` — list every place a symbol is used. More accurate than grep on names; ignores comments; handles dynamic dispatch through interfaces.
- All tools call VS Code's command proxies (`executeDocumentSymbolProvider` / `executeDefinitionProvider` / `executeReferenceProvider` / `executeWorkspaceSymbolProvider`). No custom indexer, no daemon. The LSP is already running for any language the user has installed.
- Per-model gating via new `lspTools?: boolean` capability axis. Default `false`. R1 explicitly excluded (xml-shell transport doesn't surface LSP results).
- Result formatter returns absolute paths (ADR 0004 B-pattern), trimmed snippet per match, configurable `maxResults` cap (default 20, max 100), truncation note when over.
- **Per-language `LspAvailability` service** ([src/services/lspAvailability.ts](src/services/lspAvailability.ts)) — replaces the earlier global `LspProbe` (Phase 3a) which lied in mixed-language workspaces because the built-in TypeScript server made any JS-containing repo report `true` regardless of what the other languages had. The new service maps each languageId in the workspace to one of three states (`available` / `unavailable` / `untested`), feeds the partition into the system prompt as *"LSP works for: X. No LSP for: Y. Untested: Z."*, and self-corrects on every tool call via `reportToolResult(languageId, hadSymbols)`. `false → true` flips immediately on success; `true → false` requires two consecutive empties so a single stub file can't poison a whole language.
- **Reactive recovery for cold + late-installed language servers.** Five triggers populate or refresh the map: activation + 3s warmup, `onDidChangeWorkspaceFolders`, `vscode.extensions.onDidChange`, a 30s post-discovery retry that catches slow-cold servers (rust-analyzer, gopls, kotlin-lsp routinely exceed the 5s probe timeout on first launch), and an `onDidChangeActiveTextEditor` listener that schedules a 1s retry probe when the user focuses a tab in a language currently marked unavailable — so fixing your LSP setup mid-session (`gem install`, `asdf install`, editing `~/.profile`) gets reflected as soon as you click a relevant file.
- **Timeout safety wrapper** ([src/utils/lspTimeout.ts](src/utils/lspTimeout.ts)) — every `vscode.commands.executeCommand` call into an LSP is wrapped in `withLspTimeout` (5s). VS Code's command proxy doesn't expose a timeout natively, so a deadlocked Pylance / hung gopls indexer / mid-cold-start rust-analyzer would otherwise leave a tool call awaiting forever and stall the chat. Tools surface `Error: LSP request timed out after 5s — try again or fall back to grep + read_file` so the model can recover; the probe treats timeout as `unavailable` and lets the post-discovery retry catch slow-cold cases.
- **`Moby: Refresh LSP Availability` command** for users who install LSP support outside VS Code (`gem install`, `asdf install`, etc.) where no `extensions.onDidChange` event fires.
- 80 unit tests covering tool dispatch, position resolution, multi-result truncation, error paths, no-LSP fallbacks, timeout behavior, adaptive feedback, the editor-focus listener, post-discovery retry firing, and per-language threshold flips.
- See [docs/architecture/integration/lsp-integration.md](docs/architecture/integration/lsp-integration.md) for the runtime architecture and [docs/plans/partial/lsp-integration.md](docs/plans/partial/lsp-integration.md) for the design/rationale.

### DeepSeek V4 tokenizer

- **Bundled `deepseek-v4.json.br`** (1.37 MB brotli-compressed). V4 shares V3's BPE base (same 128K vocab, same merges, same pre-tokenizer/decoder/normalizer) but adds 465 new special tokens (`<think>`, `</think>`, `｜DSML｜`, file/repo markers, multimodal placeholders). Counting V4 with V3's vocab missed those tokens.
- **Auto-load on activation + session-restore.** Previously `tokenService.selectModel()` fired only on the webview's model-dropdown click — extension activation defaulted to V3 even when the restored model was V4. Now activation calls `selectModel(restoredModel)` after `initialize()`, and `chatProvider.onModelChanged` also routes to it so any model-switch path keeps the WASM vocab in sync.
- TokenCV delta on V4 turns drops from ~77% (V3 vocab) to ~10% (V4 vocab + remaining gap from server-side chat-template wrappers and tool-array overhead).
- TokenService log line includes vocab name on load: `[TokenService] Loaded "deepseek-v4" in 372ms (128000 tokens)` and emits a `Switched active vocab X → Y` line on switches.

### Database recovery

- **Auto-recovery from `SQLITE_NOTADB`** on activation. If `moby.db` exists but can't be decrypted (typically a crashed first activation that left a partial file), `openDbWithRecovery` quarantines files ≤4096 bytes (one SQLite page — structurally cannot hold user data) and starts fresh. Larger files surface a descriptive error pointing at `Moby: Manage Database Encryption Key` rather than auto-deleting potentially-real history.
- Reproduced on a clean M1 Mac install: extension crashed during first activation after creating an empty `moby.db`, leaving a zero/garbage file; subsequent activations couldn't decrypt it. Auto-recovery path resolves this case without data loss.
- Helper extracted to [src/events/dbRecovery.ts](src/events/dbRecovery.ts) for testing against real SQLCipher (8 unit tests covering both quarantine and refuse-to-discard branches).
- New user-facing guide: [docs/guides/database-recovery.md](docs/guides/database-recovery.md) with mermaid flowcharts of the auto-recovery decision tree and per-OS database file paths.

### Logging fixes

- **`[ApiCall] iter=N` counter mislabel.** `logger.setIteration` is now wired in both the streaming-tool-calls loop and the legacy `runToolLoop`. Previously only R1's shell loop pushed to the counter, so V4 turns logged `iter=1` for every iteration regardless of how many ran. The summary line now shows the actual loop iteration.
- **`VirtualList` "actor NOT bound" warnings** during session restore downgraded from WARN to debug. Off-screen turns bind only when scrolled into view; the bind-time replay loop reconstructs stored data correctly. The old WARN message (*"will be stored but not rendered"*) was misleading — data IS rendered at bind. Updated message clarifies the deferred-render pattern.

### Developer experience

- **F5 launches an isolated VS Code profile.** `.vscode/launch.json` "Run Extension" now passes `--profile=moby-dev`, so the Extension Development Host gets its own clean profile (no marketplace Moby, no inherited extensions) without needing to disable extensions globally. Survives across F5 runs; persists settings within the profile.
- **README Help section** links to recovery guides (database, custom models, logging, shell execution) plus a pointer to `Moby: Show Logs` for issue triage.
- Plan docs reorganized: completed plans moved to [docs/plans/completed/](docs/plans/completed/); partial/in-progress plans (LSP integration) live in [docs/plans/partial/](docs/plans/partial/).

## [0.1.2] - 2026-04-27 (Pre-Release)

### Fixed

- **Model selector dropdown showed only V3 + R1 on fresh installs.** `sendModelList()` was only called from `loadCurrentSessionHistory()`, which early-returns when there's no active session — so the webview kept its hardcoded V3+R1 fallback list, and V4 entries from `moby.customModels` never reached the UI. Now fires on `webviewReady` regardless of session state.

## [0.1.1] - 2026-04-27 (Pre-Release)

### Fixed

- **Extension hung in "Activating..." with no logs after 0.1.0 install.** `node_modules/node-gyp-build` was excluded from the VSIX by `.vscodeignore`, but `@signalapp/sqlcipher`'s entry module requires it at load time to locate the prebuild. Result: silent `Cannot find module 'node-gyp-build'` thrown before the extension's logger could initialize. `.vscodeignore` now whitelists `node_modules/node-gyp-build/**` alongside `@signalapp/**`.
- **`list_directory`, `read_file`, `file_metadata` failed on absolute paths inside the workspace.** `path.join(workspacePath, '/abs/path')` produced `/workspace/abs/path` (POSIX `path.join` doesn't reset on absolute second args). V4 emits absolute paths often; tools returned `Error: Directory not found` 50%+ of the time. Switched to `path.resolve` + `path.relative` boundary check so absolute-paths-inside-workspace resolve correctly while traversal escapes still get blocked.
- **VSIX shipped a 10 MB README preview gif and stale compiled `vitest.config.js`.** Added `dist/media/*.gif` and `dist/media/*.mp4` to `.vscodeignore`; build script no longer copies preview media into `dist/`. VSIX size dropped 18.97 MB → 8.95 MB.

## [0.1.0] - 2026-04-27 (Pre-Release)

### Models

- DeepSeek V4 — `deepseek-v4-flash-thinking` and `deepseek-v4-pro-thinking` — registered with full capability metadata (1M-token context, 384K-token output cap, native tool calling, inline reasoning, streaming-tool-calls pipeline)
- Default model is now `deepseek-v4-pro-thinking` — most capable native-tool + inline-reasoning + shell-access tier
- Display labels drop the "(Thinking)" qualifier (`DeepSeek V4 Pro` / `DeepSeek V4 Flash`) — V4 always reasons, the distinction was misleading and the non-thinking SKUs 400'd on iter 2 when the API expected `reasoning_content` to be echoed back
- DeepSeek V3 (`deepseek-chat`) and R1 (`deepseek-reasoner`) remain available, flagged as retiring 2026-07-24
- Per-model `reasoningEffort` override (`high` / `max`) via `moby.modelOptions` for V4 entries
- `thinking: { type: 'enabled' }` request param + `reasoning_content` echoing on tool turns for V4 compliance

### Streaming Pipeline (Phase 4.5)

- Single streaming pipeline for the V4 family: content + reasoning + tool_calls deltas surface in parallel, tools dispatch inline as they arrive, no separate non-streaming probe
- Replaces the runToolLoop + streamAndIterate split for any model with `streamingToolCalls: true` — all V4 entries opt in
- V3 chat (`deepseek-chat`) stays on the legacy split. V3 interleaves `delta.content` and `delta.tool_calls` in the same SSE stream, which can render text segments out of order relative to tool dropdowns. V3 retires 2026-07-24, so the fix would land on a sunsetting model — punting in favor of V4
- Reasoning tokens stream live during tool decisions on `-thinking` variants — visible work instead of silent gaps
- Pre-announce on tool-call metadata (id + name) so the user sees `write_file` immediately rather than waiting for argument streaming to complete
- Iteration-boundary tool-batch close mirrors the Modified Files dropdown — back-to-back tool calls collapse into one batch, breaks across iterations split into separate dropdowns
- Per-index tool-call accumulator handles fragmented OpenAI-format streaming deltas correctly

### Custom Models

- `moby.customModels` setting registers any OpenAI-compatible endpoint as a first-class model (Ollama, LM Studio, llama.cpp Server, OpenAI, Groq, Moonshot/Kimi, OpenRouter, etc.)
- Capability flags (`toolCalling`, `reasoningTokens`, `editProtocol`, `shellProtocol`, `streamingToolCalls`, `sendThinkingParam`, `reasoningEffort`, `reasoningEcho`, `promptStyle`) decide which protocols each model supports
- New commands: **Add Custom Model**, **Set Custom Model API Key**, **Clear Custom Model API Key**
- Per-model API keys stored encrypted in VS Code SecretStorage; falls back to global `moby.apiKey` when omitted
- Walkthrough docs at [docs/guides/custom-models.md](docs/guides/custom-models.md) covering Ollama, LM Studio, llama.cpp, OpenAI, Groq, Kimi

### Web Search

- Provider abstraction — `moby.webSearch.provider` toggles between `tavily` (hosted, paid) and `searxng` (self-hosted, free, no API key)
- SearXNG support: `moby.webSearch.searxng.endpoint` for instance URL, `moby.webSearch.searxng.engines` for engine selection (default: google, bing, duckduckgo)
- New **Set SearXNG Endpoint** command for one-shot config
- Tavily configuration unchanged: `moby.tavilySearchDepth`, `moby.tavilySearchesPerPrompt`

### Persistence (ADR 0003)

- Events table is the sole source of truth for session history — blob-based persistence path retired
- Session-agnostic events table + `event_sessions` join table provides M:N mapping with per-session sequencing
- Zero-copy session forking via `INSERT...SELECT` on the join table; fork metadata (`parent_session_id`, `fork_sequence`) carried separately
- Crash-recovery: partial assistant content restores with a distinct `*[Interrupted by shutdown — partial response restored]*` marker on next launch
- Live structural events == hydrated `turnEvents` round-trip pinned by fidelity tests
- Hydration perf: 10K events ~340ms

### R1 Reasoner

- Path-semantics guards (ADR 0004) — prompt rules + absolute-path ground truth in shell tool results, prevents thrash from cwd confusion across `<shell>` heredocs and SEARCH/REPLACE blocks
- `isLongRunningCommand` strips heredoc bodies before pattern matching (ADR 0002) — large heredocs no longer trigger spurious long-running detection
- File Edit Loops budget (`moby.maxFileEditLoops`) for R1 post-edit continuations
- Stop marker unification — extension owns the marker text consistently across user-stop / backend-abort / shutdown paths

### UI

- Stop button discards partial content on user-initiated stop (ADR 0001) — `*[User interrupted]*` marker without partial leakage; backend aborts keep partial content with `*[Generation stopped]*`
- Inline `<shell>` execution with per-command approval gate
- Directory click in Modified Files dropdown reveals in explorer (was erroring)
- Unfenced SEARCH/REPLACE markers no longer leak to chat UI

### Core (carried from earlier 0.1.0 snapshot)

- DeepSeek V3 (Chat) and R1 (Reasoner) model support with per-model settings
- Event-sourced conversation database with SQLCipher encryption (AES-256-CBC)
- WASM tokenizer with per-model vocabulary support
- Platform-specific VSIX packaging (6 targets)
- Three edit modes: Auto (apply immediately), Ask (accept/reject), Manual (VS Code diff tabs)
- SEARCH/REPLACE diff engine with exact, patch, fuzzy, and location-based matching
- Accept/Reject buttons in diff editor toolbar
- File watcher for shell-modified and deleted files
- Auto-continuation when code edits fail to apply (file creation nudge)

### Shell Security

- Three-layer command validation: regex blocklist, approval rules, user prompts
- Per-command approval with persistent allow/block rules
- Command Rules modal for managing rules
- Git Bash detection on Windows for cross-platform compatibility

### Sidebar / Webview

- Shadow DOM actor architecture with EventStateManager pub/sub
- Virtual scroll with actor pooling for large conversations
- Thinking dropdowns with per-iteration content
- Shell command dropdowns with output display
- Modified/Pending Files dropdowns with per-file status (applied, rejected, expired, deleted)
- Code block rendering with syntax highlighting, copy, diff, and apply actions
- "Seeking/Developing/Diving..." animation during code generation
- Expand/collapse toggle for input area

### History & Sessions

- Auto-save conversations to encrypted database
- Session forking with fork metadata
- History modal with search, date grouping, rename, export (JSON/Markdown/TXT), delete
- Expired status for unresolved pending changes on history restore

### Commands

- 26 commands under "Moby" category
- Drawing server for phone-based sketching input
- Unified log export (extension Logger + TraceCollector + WebviewTracer + WebviewLogBuffer)
- `Moby: Export Turn as JSON (Debug)` for live event-stream snapshots in devMode

### Known Limitations

- WSL2 file watcher may miss deletion events from chained shell commands (B25)
- Cross-platform coverage is incomplete — primary development is on Linux/WSL2; macOS and native Windows paths have had limited manual exercise
- Real R1 trace fixtures for regression testing are still synthetic (parked follow-up)
- V3 chat may occasionally render text segments out of order relative to tool dropdowns when content and tool_calls interleave mid-stream. V3 stays on the legacy non-streaming tool path to avoid this; V4 family uses the streaming pipeline and is unaffected
