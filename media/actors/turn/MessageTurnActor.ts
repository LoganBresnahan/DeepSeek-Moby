/**
 * MessageTurnActor
 *
 * One actor per conversation turn (user or assistant).
 * Extends InterleavedShadowActor to create multiple shadow containers
 * for different content types within the turn:
 *
 * - Text segments (can be split by tool/thinking insertions)
 * - Thinking iterations (chain-of-thought reasoning)
 * - Tool call batches
 * - Shell command executions
 * - Pending file changes
 *
 * Design Goals:
 * - Poolable by VirtualListActor for virtual rendering
 * - Full shadow DOM isolation for each content type
 * - Efficient style sharing via adoptedStyleSheets
 * - Clean reset/bind lifecycle for pool reuse
 *
 * @see InterleavedShadowActor for container management
 * @see VirtualListActor for pooling (future)
 */

import { InterleavedShadowActor, ShadowContainer } from '../../state/InterleavedShadowActor';
import { EventStateManager } from '../../state/EventStateManager';
import { turnActorStyles } from './styles';
import { createLogger } from '../../logging';
import { extractCodeBlocks, hasIncompleteFence } from '../../utils/codeBlocks';
import { highlightCode } from '../../utils/syntaxHighlight';
import MarkdownIt from 'markdown-it';

/**
 * Shared markdown-it instance for rendering assistant prose. Configured for:
 *  - `html: false`  — model-emitted raw HTML (`<a href>`, `<u>`, `<script>`)
 *    is escaped, not rendered. Subsumes the manual `escapeHtml` pass that
 *    the inline-regex pipeline used to do.
 *  - `breaks: true` — single newlines render as `<br>`, matching the chat
 *    UX users had with the regex pipeline.
 *  - `linkify: true` — bare URLs (`https://example.com`) become anchors.
 *  - `typographer: false` — no smart-quote / em-dash mangling. Code-adjacent
 *    chat is full of literal punctuation we don't want auto-replaced.
 *
 * The `code_inline` renderer is overridden to keep the existing
 * `.inline-code` class — webview CSS targets that selector.
 *
 * Fenced code blocks NEVER reach this renderer. They are pre-extracted and
 * replaced with private-use-area placeholder tokens before the prose hits
 * markdown-it; the rendered code-block HTML (with apply/diff/copy buttons +
 * `# File:` language inference) is spliced back in afterwards.
 */
const markdown = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: true,
  typographer: false
});

// Disable linkify-it's fuzzy modes — they treat any `name.tld`-shaped string
// as a bare URL, which mangles common file/symbol names. `tictactoe.py`,
// `server.io`, `build.sh`, `crate.rs`, `main.dev`, `module.co` all match real
// TLDs (.py = Paraguay, .io = British Indian Ocean Territory, etc.) and the
// fuzzy heuristic linkifies them. Restrict autolinking to explicit URLs with
// a scheme (`http://` / `https://`) and explicit `mailto:` addresses.
markdown.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });

// Preserve the `inline-code` class that webview CSS targets.
markdown.renderer.rules.code_inline = (tokens, idx) => {
  const div = document.createElement('div');
  div.textContent = tokens[idx].content;
  return `<code class="inline-code">${div.innerHTML}</code>`;
};
import type {
  TurnRole,
  TurnData,
  TurnAttachment,
  EditMode,
  TextSegment,
  ThinkingIteration,
  ToolBatch,
  ToolCall,
  ToolStatus,
  ShellSegment,
  ShellCommand,
  ShellCommandStatus,
  PendingFile,
  PendingFileStatus,
  PendingFileAction,
  PendingGroup
} from './types';

const log = createLogger('MessageTurnActor');

// ============================================
// Activity Indicator Types
// ============================================

export type ActivityKind = 'thinking' | 'shell' | 'approval' | 'tools' | 'web-search' | 'code-block';

export interface ActivityFrame {
  kind: ActivityKind;
  label: string;
}

// ============================================
// Configuration
// ============================================

export interface MessageTurnActorConfig {
  manager: EventStateManager;
  element: HTMLElement;
  /** Callback for VS Code message posting */
  postMessage?: (message: Record<string, unknown>) => void;
  /** Callback when pending file action is triggered */
  onPendingFileAction?: (action: 'accept' | 'reject' | 'focus', fileId: string, diffId?: string, filePath?: string) => void;
  /** Callback when command approval action is triggered */
  onCommandApprovalAction?: (command: string, decision: 'allowed' | 'blocked', persistent: boolean, prefix: string, approvalId?: string) => void;
}

// ============================================
// Actor Implementation
// ============================================

export class MessageTurnActor extends InterleavedShadowActor {
  // ============================================
  // Turn Identity
  // ============================================

  private _turnId: string | null = null;
  private _role: TurnRole | null = null;
  private _timestamp: number = 0;
  private _model: string | null = null;
  private _files: string[] = [];
  private _attachments: TurnAttachment[] = [];

  // ============================================
  // Text Segment State
  // ============================================

  private _textSegments: Map<string, TextSegment> = new Map();
  private _currentTextContainerId: string | null = null;
  private _textSegmentCounter = 0;
  private _currentSegmentContent = '';
  private _lastFormattedHtml = '';

  // ============================================
  // Thinking State
  // ============================================

  private _thinkingIterations: Map<number, ThinkingIteration> = new Map();
  private _currentThinkingIteration = 0;
  private _thinkingBaseOffset = 0;
  private _lastKnownThinkingLength = 0;
  // Expansion is per coalesced group (keyed by the group's container id), since a
  // section's thinking iterations all share one container.
  private _expandedThinking: Set<string> = new Set();
  // Coalescing: every thinking iteration between two assistant text outputs renders
  // into this one container (the section's single "Thinking" dropdown). Only
  // createTextSegment clears it — interleaved tools/shell/pending do not split it.
  private _activeThinkingGroup: { containerId: string; iterationIndices: number[] } | null = null;
  // Steps that have already played their one-shot append entrance animation, so a
  // later re-render (status/content change) does not replay it.
  private _enteredThinkingSteps: Set<number> = new Set();

  // ============================================
  // Tool Calls State
  // ============================================

  private _toolBatches: Map<string, ToolBatch> = new Map();
  private _currentToolBatch: ToolBatch | null = null;
  private _toolCounter = 0;
  // Coalescing: the section's single tool group. All tool batches between two
  // assistant text outputs merge into this one container; only createTextSegment
  // clears it (interleaved thinking/shell/pending no longer split tools apart).
  private _activeToolGroup: ToolBatch | null = null;
  // Index in _activeToolGroup.calls where the most-recent appended batch begins, so
  // updateTool/updateToolBatch (which use batch-relative indices) map correctly into
  // the merged calls array.
  private _activeToolBatchOffset = 0;
  // Tool-call ids that have already played their one-shot append entrance animation.
  private _enteredToolIds: Set<string> = new Set();

  // ============================================
  // Shell State
  // ============================================

  private _shellSegments: Map<string, ShellSegment> = new Map();
  // Coalescing: the section's single shell group. Consecutive shell executions
  // between two assistant text outputs merge into this one container — mirrors
  // _activeToolGroup. Only createTextSegment clears it.
  private _activeShellGroup: ShellSegment | null = null;
  // Index in _activeShellGroup.commands where the most-recent appended batch
  // begins, so setShellResults/startShellSegment (batch-relative) map into the
  // merged commands array.
  private _activeShellOffset = 0;

  // ============================================
  // Command Approval State
  // ============================================

  private _commandApprovals: Map<string, { id: string; command: string; prefix: string; unknownSubCommand: string; status: 'pending' | 'allowed' | 'blocked'; persistent?: boolean; containerId: string }> = new Map();
  private _approvalCounter = 0;

  // ============================================
  // Pending Files State
  // ============================================

  private _pendingGroups: PendingGroup[] = [];
  private _currentPendingGroup: PendingGroup | null = null;
  private _pendingIteration = 0;

  // ============================================
  // Drawing State
  // ============================================

  private _drawingCounter = 0;

  // ============================================
  // Streaming State
  // ============================================

  private _isStreaming = false;
  private _hasInterleaved = false;

  // ============================================
  // Activity Indicator State
  // ============================================

  // Stack of activity frames (thinking, shell, approval, tools, web-search, code-block).
  // Top of stack wins. If empty, the indicator falls back to text/response state.
  // code-block frames are pushed from updateTextContent when an unclosed fence is
  // detected in the current segment — so the unified indicator shows "Writing X..."
  // instead of an inline placeholder next to the hidden fence content.
  private _activityStack: ActivityFrame[] = [];
  // True while text is actively streaming (a text-append has arrived without a
  // matching text-finalize). Drives the "Writing response..." fallback label.
  private _textActive = false;
  // True once ANY content signal has reached this turn — first streamed text,
  // first reasoning chunk, first pushed activity, or the first tool call.
  // False from startStreaming until that first signal. Drives the "Waiting
  // for response…" fallback label so the user sees motion (Moby spurts) while
  // the request is in flight and we haven't heard back yet. Without this the
  // indicator sits in `.no-label` state (bare whale, no spurt) for however
  // long the model takes to emit its first token — could be 30s+ on thinking
  // models, which looks like the UI has hung.
  private _firstTokenReceived = false;
  // Tracks which code blocks the user has expanded, keyed by text container id.
  // Streaming token updates re-render the container's innerHTML (rebuilds all
  // code-block DOM); this lets us re-apply `.expanded` so user clicks don't
  // get silently undone on the next token.
  private _expandedCodeBlocks = new Map<string, Set<number>>();

  // ============================================
  // Header State
  // ============================================

  /** Whether the role header ("MOBY" / "YOU") has been rendered */
  private _headerRendered = false;

  /** Event sequence number from backend (for fork API) */
  private _sequence: number | null = null;

  // ============================================
  // Configuration
  // ============================================

  private _editMode: EditMode = 'manual';
  private readonly _postMessage: ((message: Record<string, unknown>) => void) | null;
  private readonly _onPendingFileAction: ((action: 'accept' | 'reject' | 'focus', fileId: string, diffId?: string, filePath?: string) => void) | null;
  private readonly _onCommandApprovalAction: ((command: string, decision: 'allowed' | 'blocked', persistent: boolean, prefix: string, approvalId?: string) => void) | null;

  // ============================================
  // Constructor
  // ============================================

  constructor(config: MessageTurnActorConfig) {
    super({
      manager: config.manager,
      element: config.element,
      actorName: 'turn',
      containerStyles: turnActorStyles,
      publications: {
        'turn.id': () => this._turnId,
        'turn.role': () => this._role,
        'turn.streaming': () => this._isStreaming,
        'turn.hasInterleaved': () => this._hasInterleaved,
        'turn.textSegmentCount': () => this._textSegments.size,
        'turn.thinkingCount': () => this._thinkingIterations.size,
        'turn.toolBatchCount': () => this._toolBatches.size,
        'turn.shellSegmentCount': () => this._shellSegments.size,
        // Drives the StatusPanelShadowActor's activity slot in the input bar.
        // Last-writer-wins: only one turn streams at a time, so the singleton
        // shape is fine even though publications are per-actor.
        'activity.streaming': () => this._isStreaming,
        'activity.label': () => this._isStreaming ? this.getActivityLabel() : null
      },
      subscriptions: {}  // MessageTurnActor is controlled directly, not via pub/sub
    });

    this._postMessage = config.postMessage ?? null;
    this._onPendingFileAction = config.onPendingFileAction ?? null;
    this._onCommandApprovalAction = config.onCommandApprovalAction ?? null;
  }

  // ============================================
  // Pool Lifecycle
  // ============================================

  /**
   * Reset all state for pool reuse.
   * Call this before releasing back to pool.
   */
  reset(): void {
    // Clear all containers
    this.clearContainers();

    // Reset turn identity
    this._turnId = null;
    this._role = null;
    this._timestamp = 0;
    this._model = null;
    this._files = [];
    this._attachments = [];

    // Reset text segments
    this._textSegments.clear();
    this._currentTextContainerId = null;
    this._textSegmentCounter = 0;
    this._currentSegmentContent = '';
    this._lastFormattedHtml = '';
    this._expandedCodeBlocks.clear();

    // Reset thinking
    this._thinkingIterations.clear();
    this._currentThinkingIteration = 0;
    this._thinkingBaseOffset = 0;
    this._lastKnownThinkingLength = 0;
    this._expandedThinking.clear();
    this._activeThinkingGroup = null;
    this._enteredThinkingSteps.clear();

    // Reset tools
    this._toolBatches.clear();
    this._currentToolBatch = null;
    this._activeToolGroup = null;
    this._activeToolBatchOffset = 0;
    this._enteredToolIds.clear();
    this._toolCounter = 0;

    // Reset shell
    this._shellSegments.clear();
    this._activeShellGroup = null;
    this._activeShellOffset = 0;

    // Reset pending files
    this._pendingGroups = [];
    this._currentPendingGroup = null;
    this._pendingIteration = 0;

    // Reset command approvals
    this._commandApprovals.clear();
    this._approvalCounter = 0;

    // Reset drawing
    this._drawingCounter = 0;

    // Reset streaming state
    this._isStreaming = false;
    this._hasInterleaved = false;
    this._headerRendered = false;

    // Reset activity indicator state. The DOM lives in the input-bar
    // StatusPanelShadowActor, which gets a fresh `activity.label = null`
    // publish on the next render cycle.
    this._activityStack = [];
    this._textActive = false;

    // Remove data attributes
    this.element.removeAttribute('data-turn-id');
    this.element.removeAttribute('data-role');
  }

  /**
   * Bind this actor to a new turn.
   * Call this after acquiring from pool.
   */
  bind(data: TurnData): void {
    this.reset();

    this._turnId = data.turnId;
    this._role = data.role;
    this._timestamp = data.timestamp;
    this._model = data.model ?? null;
    this._files = data.files ?? [];
    this._attachments = data.attachments ?? [];
    this._sequence = data.sequence ?? null;

    this.element.setAttribute('data-turn-id', data.turnId);
    this.element.setAttribute('data-role', data.role);

    this.publish({
      'turn.id': data.turnId,
      'turn.role': data.role
    });
  }

  // ============================================
  // Turn Identity Accessors
  // ============================================

  get turnId(): string | null {
    return this._turnId;
  }

  get role(): TurnRole | null {
    return this._role;
  }

  get isUser(): boolean {
    return this._role === 'user';
  }

  get isAssistant(): boolean {
    return this._role === 'assistant';
  }

  // ============================================
  // Streaming State
  // ============================================

  startStreaming(): void {
    this._isStreaming = true;
    this._hasInterleaved = false;
    this._firstTokenReceived = false;
    this.publish({ 'turn.streaming': true });

    // Render role header immediately so the turn has visible height from the start.
    // Without this, V3 (Chat) assistant turns stay empty until the first API chunk arrives,
    // creating a visible gap. R1 doesn't have this issue because iterationStart fires
    // before the API call, triggering startThinkingIteration → ensureRoleHeader().
    // ensureRoleHeader() is idempotent (checks _headerRendered), so subsequent calls are no-ops.
    this.ensureRoleHeader();

    // Publish initial activity state ('Waiting for response…' label) so the
    // status-panel whale starts spurting the moment streaming begins.
    this.renderActivity();

    log.debug('startStreaming:', this._turnId, `role=${this._role}`);
  }

  endStreaming(): void {
    this._isStreaming = false;
    this._firstTokenReceived = false;

    // Tear down activity state on turn end. The status-panel subscription
    // sees `activity.streaming = false` + `activity.label = null` and goes
    // idle; no DOM lives in the turn anymore.
    this._activityStack = [];
    this._textActive = false;
    this.renderActivity();

    // Mark current text segment as complete and re-render to remove
    // the "Seeking/Developing..." animation (formatContent skips it
    // when _isStreaming is false, but the old HTML is still in the DOM)
    if (this._currentTextContainerId) {
      const container = this.getContainer(this._currentTextContainerId);
      if (container) {
        container.host.classList.remove('streaming');
        const contentEl = container.content.querySelector('.content');
        if (contentEl && this._currentSegmentContent) {
          const formatted = this.formatContent(this._currentSegmentContent);
          contentEl.innerHTML = formatted;
          this._lastFormattedHtml = formatted;
          this.restoreExpandedCodeBlocks(this._currentTextContainerId);
        }
      }
    }

    // Mark current thinking iteration as complete
    const thinking = this._thinkingIterations.get(this._currentThinkingIteration);
    if (thinking && !thinking.complete) {
      thinking.complete = true;
      this.renderThinkingGroup(thinking.containerId);
    }

    // Mark tool batches as complete
    if (this._currentToolBatch && !this._currentToolBatch.complete) {
      this._currentToolBatch.complete = true;
      this.renderToolBatch(this._currentToolBatch.id);
    }

    this.publish({ 'turn.streaming': false });
  }

  isStreaming(): boolean {
    return this._isStreaming;
  }

  // ============================================
  // Activity Indicator
  // ============================================

  /**
   * Push a higher-priority activity onto the indicator stack. The top of the
   * stack is what gets shown. Idempotent per kind — if the same kind is
   * already on the stack, its label is updated instead of pushing a duplicate.
   */
  /** Flip `_firstTokenReceived` true on the first content signal of this
   *  turn. No-op after the first call. Centralized so every entry point
   *  (push, text, thinking, tools, shell) can mark it consistently. */
  private markFirstTokenReceived(): void {
    this._firstTokenReceived = true;
  }

  pushActivity(kind: ActivityKind, label: string): void {
    // Any push means the API has started doing something — first reasoning
    // token, first tool call, code-block fence detected. Mark the "we've
    // heard back" flag so the indicator moves past the waiting-state label.
    this.markFirstTokenReceived();
    const existing = this._activityStack.find(f => f.kind === kind);
    if (existing) {
      if (existing.label === label) return; // No-op if unchanged — preserves animation state
      existing.label = label;
    } else {
      this._activityStack.push({ kind, label });
    }
    this.renderActivity();
  }

  /**
   * Pop the newest frame matching the given kind. No-op if the kind isn't on
   * the stack (defensive — out-of-order complete events shouldn't crash).
   */
  popActivity(kind: ActivityKind): void {
    let removed = false;
    for (let i = this._activityStack.length - 1; i >= 0; i--) {
      if (this._activityStack[i].kind === kind) {
        this._activityStack.splice(i, 1);
        removed = true;
        break;
      }
    }
    // Only re-render when we actually mutated state. Streaming text fires
    // popActivity('tools') + popActivity('thinking') per token as defensive
    // cleanup; without this guard both would re-render and thrash the
    // indicator's position/animation every token.
    if (removed) this.renderActivity();
  }

  /**
   * Toggle the "text is streaming" fallback state. When the stack is empty,
   * this drives the label between "Writing response..." and "Waiting for
   * response...".
   */
  setTextActive(on: boolean): void {
    if (this._textActive === on) return;
    this._textActive = on;
    // The first time text goes active, content has started streaming — flip
    // out of the waiting-state label so the indicator goes to its bare-whale
    // `.no-label` state (response text itself takes over as the visible
    // signal). Leaving `on === false` unchanged is correct: that's the
    // finalize signal, and _firstTokenReceived is already true by then.
    if (on) this.markFirstTokenReceived();
    this.renderActivity();
  }

  /** Empty the stack and clear text-active. Used on turn end. */
  clearActivity(): void {
    this._activityStack = [];
    this._textActive = false;
    this.renderActivity();
  }

  /**
   * Extract a label for an unclosed fence at the end of content, if any.
   * Returns null when there is no open fence (content is prose-only or the
   * fence is closed). Uses hasIncompleteFence for proper CommonMark pair-
   * tracking — a trailing closed fence shouldn't trigger "Generating code...".
   */
  private extractCodeBlockActivityLabel(content: string): string | null {
    const { incomplete, lastOpenIndex } = hasIncompleteFence(content);
    if (!incomplete || lastOpenIndex < 0) return null;
    const fenceBody = content.slice(lastOpenIndex);

    const fileMatch = fenceBody.match(/^```\w*\n#\s*File:\s*(\S+)/);
    if (fileMatch) return `Writing ${fileMatch[1]}...`;

    const heredocMatch = fenceBody.match(/cat\s+>+\s+(\S+)\s+<</);
    if (heredocMatch) {
      const fullPath = heredocMatch[1];
      const fileName = fullPath.split('/').pop() || fullPath;
      return `Creating ${fileName}...`;
    }

    return 'Generating code...';
  }

  /** Visible-for-testing peek at the current indicator label, or null if hidden. */
  getActivityLabel(): string | null {
    if (!this._isStreaming) return null;
    if (this._activityStack.length > 0) {
      return this._activityStack[this._activityStack.length - 1].label;
    }
    // Pre-first-token: show a "waiting" label so the indicator spurts and
    // the user can tell the request is in flight. Flips to null (bare
    // whale, no spurt) once any content signal has arrived. Response text
    // itself takes over the visible state from that point forward.
    if (!this._firstTokenReceived) {
      return 'Waiting for response…';
    }
    // Previously returned "Writing response..." while text streamed. Removed
    // because the response text itself is visible right below the indicator,
    // and the CSS animation reset on rapid re-renders caused visible flicker.
    // Code-block activity (pushed by fence detection) still shows file-name
    // context via the stack path above.
    return null;
  }

  /**
   * After innerHTML has rebuilt the text container's children, re-apply
   * `.expanded` to code blocks the user had toggled open. Without this,
   * streaming token updates collapse code blocks mid-read.
   */
  private restoreExpandedCodeBlocks(containerId: string): void {
    const expandedSet = this._expandedCodeBlocks.get(containerId);
    if (!expandedSet || expandedSet.size === 0) return;
    const container = this.getContainer(containerId);
    if (!container) return;
    const blocks = container.content.querySelectorAll('.code-block');
    // Drop stale indexes (fewer blocks than expected, e.g., segment shrank).
    for (const index of expandedSet) {
      if (index >= blocks.length) {
        expandedSet.delete(index);
        continue;
      }
      blocks[index].classList.add('expanded');
    }
  }

  /**
   * Publish current activity state to the EventStateManager. The
   * StatusPanelShadowActor in the input bar subscribes and renders. Moving
   * the indicator out of the turn DOM eliminates per-token layout shift,
   * which made streaming feel hectic.
   */
  private renderActivity(): void {
    this.publish({
      'activity.streaming': this._isStreaming,
      'activity.label': this._isStreaming ? this.getActivityLabel() : null
    });
  }

  /** Check if ANY turn is currently streaming (global state). */
  private isGlobalStreaming(): boolean {
    return !!this.manager.getState('streaming.active');
  }

  hasInterleaved(): boolean {
    return this._hasInterleaved;
  }

  /**
   * Reset diff/apply button state on all code blocks.
   * Called when the diff tab is manually closed by the user.
   */
  resetDiffState(): void {
    // Code blocks are inside shadow DOM containers — must query within each shadow root
    this.containers.forEach(container => {
      const diffedBlocks = container.content.querySelectorAll('.code-block.diffed');
      diffedBlocks.forEach(block => {
        block.classList.remove('diffed');
        const diffBtn = block.querySelector('.diff-btn');
        if (diffBtn) diffBtn.classList.remove('active');
      });
    });
  }

  /**
   * Mark a code block as applied by matching its # File: header against the file path.
   * Called when a diff is accepted from the editor toolbar or pending files dropdown.
   */
  markCodeBlockApplied(filePath: string): void {
    const fileName = filePath.split('/').pop() ?? filePath;
    this.containers.forEach(container => {
      const codeBlocks = container.content.querySelectorAll('.code-block');
      codeBlocks.forEach(block => {
        if (block.classList.contains('applied')) return;
        const codeEl = block.querySelector('code');
        if (!codeEl) return;
        const text = codeEl.textContent || '';
        // Match if the code contains a # File: header matching the file path
        if (text.includes(`# File: ${filePath}`) || text.includes(`# File: ${fileName}`)) {
          block.classList.add('applied');
          block.classList.remove('diffed');
          const applyBtn = block.querySelector('.apply-btn') as HTMLElement | null;
          if (applyBtn) applyBtn.textContent = 'Applied';
          const diffBtn = block.querySelector('.diff-btn') as HTMLElement | null;
          if (diffBtn) diffBtn.classList.remove('active');
        }
      });
    });
  }

  // ============================================
  // Text Segment Methods
  // ============================================

  /**
   * Create the first text segment for this turn.
   * For user messages, renders immediately.
   * For assistant messages, creates streaming structure.
   */
  createTextSegment(content: string = '', options?: { isContinuation?: boolean }): string {
    this.markFirstTokenReceived();
    // Text is the SOLE section delimiter: close the section's coalesced groups so the
    // next thinking/tools/etc. start fresh containers below this text output.
    this._currentPendingGroup = null;
    this._activeToolGroup = null;
    this._activeToolBatchOffset = 0;
    this._activeShellGroup = null;
    this._activeShellOffset = 0;
    this._activeThinkingGroup = null;
    this._textSegmentCounter++;
    const segmentId = `${this._turnId}-text-${this._textSegmentCounter}`;
    const isContinuation = options?.isContinuation ?? false;

    const hostClasses = [this._role === 'user' ? 'user' : 'assistant'];
    if (isContinuation) hostClasses.push('continuation');
    if (this._isStreaming) hostClasses.push('streaming');

    const container = this.createContainer('message', {
      hostClasses: ['text-container', ...hostClasses],
      dataAttributes: {
        'segment-id': segmentId,
        'turn-id': this._turnId ?? ''
      }
    });

    const segment: TextSegment = {
      id: segmentId,
      content,
      containerId: container.id,
      isContinuation,
      complete: !this._isStreaming
    };

    this._textSegments.set(segmentId, segment);
    this._currentTextContainerId = container.id;
    this._currentSegmentContent = content;
    this._lastFormattedHtml = '';

    this.renderTextSegment(segment, container);
    this.setupTextSegmentHandlers(container.id);

    // Hide container if created with empty content (will show when content
    // arrives) — unless the row carries attachment chips: an image sent
    // without a caption must not hide its own thumbnail.
    if (!content.trim() && !this.hasAttachmentChrome()) {
      container.host.setAttribute('hidden', '');
    }

    this.publish({ 'turn.textSegmentCount': this._textSegments.size });

    return segmentId;
  }

  /**
   * Update the current text segment with new content.
   * Creates segment lazily if it doesn't exist.
   */
  updateTextContent(content: string): void {
    // Lazy creation - create segment when content first arrives
    if (!this._currentTextContainerId) {
      this.createTextSegment(content);
      return;
    }

    const container = this.getContainer(this._currentTextContainerId);
    if (!container) return;

    const contentEl = container.content.querySelector('.content');
    if (contentEl) {
      const formatted = this.formatContent(content);
      // Skip DOM update if output unchanged (preserves CSS animations on placeholder)
      if (formatted !== this._lastFormattedHtml) {
        contentEl.innerHTML = formatted;
        this._lastFormattedHtml = formatted;
        this.restoreExpandedCodeBlocks(this._currentTextContainerId);
      }
    }

    // Hide container when content is empty (e.g., shell tags stripped),
    // show it again when content arrives. If we're transitioning from
    // hidden → visible, re-fire the bubble-in animation so the first
    // visible response feels consistent with how dropdowns slide in —
    // the initial animation at createContainer() played while the host
    // was `display: none`, so it was invisible to the user.
    const isEmpty = !content.trim() && !this.hasAttachmentChrome();
    if (isEmpty) {
      container.host.setAttribute('hidden', '');
    } else if (container.host.hasAttribute('hidden')) {
      container.host.removeAttribute('hidden');
      container.host.classList.remove('anim-bubble-in');
      void container.host.offsetWidth;
      container.host.classList.add('anim-bubble-in');
      window.setTimeout(() => container.host.classList.remove('anim-bubble-in'), 320);
    }

    this._currentSegmentContent = content;

    // Update segment data
    for (const segment of this._textSegments.values()) {
      if (segment.containerId === this._currentTextContainerId) {
        segment.content = content;
        break;
      }
    }

    // Sync the unified activity indicator with the current fence state:
    // if an unclosed fence is detected, show "Writing X..." / "Creating X..."
    // / "Generating code..." in the activity line instead of rendering an
    // inline placeholder inside the text segment.
    const label = this.extractCodeBlockActivityLabel(content);
    if (label) {
      this.pushActivity('code-block', label);
    } else {
      this.popActivity('code-block');
    }
  }

  /**
   * Get the content accumulated in the current segment.
   */
  getCurrentSegmentContent(): string {
    return this._currentSegmentContent;
  }

  /**
   * Finalize the current text segment mid-turn. The turn-level `_isStreaming`
   * flag stays true; only this segment drops its streaming affordances (the
   * animated placeholder for an unclosed code fence and the `streaming` class).
   * Called when a text segment closes before a shell/tool run so the prior
   * segment doesn't keep a live-looking animation above newly rendered content.
   */
  completeCurrentTextSegment(): void {
    if (!this._currentTextContainerId) return;
    const container = this.getContainer(this._currentTextContainerId);
    if (!container) return;

    for (const segment of this._textSegments.values()) {
      if (segment.containerId === this._currentTextContainerId) {
        segment.complete = true;
        break;
      }
    }

    container.host.classList.remove('streaming');

    const contentEl = container.content.querySelector('.content');
    if (contentEl) {
      const formatted = this.formatContent(this._currentSegmentContent);
      contentEl.innerHTML = formatted;
      this._lastFormattedHtml = formatted;
      this.restoreExpandedCodeBlocks(this._currentTextContainerId);
    }

    // Segment finalized — pop the code-block activity frame (no-op if not on
    // the stack). The unified activity line stops showing "Writing X..." for
    // this segment even if a new segment picks up streaming immediately.
    this.popActivity('code-block');
  }

  // ============================================
  // Role Header
  // ============================================

  /**
   * Ensure the role header divider ("MOBY" / "YOU") is rendered.
   * Called before thinking/tool containers so the header always appears first.
   * If a text segment is created first, it renders the header itself.
   */
  private ensureRoleHeader(): void {
    if (this._headerRendered) return;

    const roleLabel = this._role === 'user' ? 'YOU' : 'MOBY';

    const container = this.createContainer('header', {
      hostClasses: ['header-container', this._role === 'user' ? 'user' : 'assistant'],
      skipAnimation: true
    });

    const forkBtn = this._sequence ? `<button class="fork-btn" data-sequence="${this._sequence}" title="Fork from here">\u{1F374}</button>` : '';
    container.content.innerHTML = `
      <div class="message ${this._role}">
        <div class="message-divider">
          <span class="message-divider-label">${roleLabel}</span>
          ${forkBtn}
        </div>
      </div>
    `;

    if (this._sequence) {
      this.setupForkHandlers(container.id);
    }

    this._headerRendered = true;
  }

  // ============================================
  // Thinking Methods
  // ============================================

  /**
   * Start a new thinking iteration.
   */
  startThinkingIteration(): number {
    this.markFirstTokenReceived();
    this.ensureRoleHeader();
    this._currentPendingGroup = null;

    // Complete the previous thinking iteration (stops pulse animation).
    const prev = this._thinkingIterations.get(this._currentThinkingIteration);
    if (prev && !prev.complete) {
      prev.complete = true;
      // If prev is in the active (same-section) group, the coalesced append render
      // below already redraws it as complete — skip the redundant re-render, which
      // would otherwise disturb the body scroll twice. Only render here when prev
      // belongs to a different (prior-section) container.
      if (!this._activeThinkingGroup || prev.containerId !== this._activeThinkingGroup.containerId) {
        this.renderThinkingGroup(prev.containerId);
      }
    }

    this._currentThinkingIteration++;
    this._thinkingBaseOffset = this._lastKnownThinkingLength;

    // Coalesce: within a text-delimited section, every thinking iteration merges
    // into one container as an additional step. createTextSegment is the only thing
    // that clears _activeThinkingGroup (interleaved tools/shell do not split it).
    if (this._activeThinkingGroup) {
      const iteration: ThinkingIteration = {
        index: this._currentThinkingIteration,
        content: '',
        containerId: this._activeThinkingGroup.containerId,
        complete: false
      };
      this._thinkingIterations.set(this._currentThinkingIteration, iteration);
      this._activeThinkingGroup.iterationIndices.push(this._currentThinkingIteration);
      this.renderThinkingGroup(this._activeThinkingGroup.containerId, { animateNew: true });
      this.publish({ 'turn.thinkingCount': this._thinkingIterations.size });
      return this._currentThinkingIteration;
    }

    const container = this.createContainer('message', {
      hostClasses: ['thinking-container', 'streaming'],
      dataAttributes: {
        'iteration': this._currentThinkingIteration.toString(),
        'turn-id': this._turnId ?? ''
      }
    });

    const iteration: ThinkingIteration = {
      index: this._currentThinkingIteration,
      content: '',
      containerId: container.id,
      complete: false
    };

    this._thinkingIterations.set(this._currentThinkingIteration, iteration);
    this._activeThinkingGroup = { containerId: container.id, iterationIndices: [this._currentThinkingIteration] };
    this.renderThinkingGroup(container.id);
    this.setupThinkingHandlers(container.id);

    this.publish({ 'turn.thinkingCount': this._thinkingIterations.size });

    return this._currentThinkingIteration;
  }

  /**
   * Update thinking content for the current iteration.
   * In virtual mode, content is already the current iteration's content.
   * In legacy mode (via subscription), it would be the full accumulated content.
   *
   * Optimization: During streaming, only update the body text instead of
   * re-rendering the entire container. This prevents click handlers from
   * being blocked by rapid DOM replacements.
   */
  updateThinkingContent(content: string): void {
    // Track length for offset calculation (legacy compatibility)
    this._lastKnownThinkingLength = content.length;

    const iteration = this._thinkingIterations.get(this._currentThinkingIteration);
    if (!iteration) return;

    iteration.content = content;

    // During streaming, only update the body text for better performance
    // and to avoid blocking click handlers with rapid DOM replacement
    if (this._isStreaming) {
      const container = this.getContainer(iteration.containerId);
      if (container) {
        // Target only the current step's text node (single-step: the .thinking-body
        // itself carries data-step; multi-step: the .thinking-step-text does).
        const target = container.content.querySelector(
          `[data-step="${this._currentThinkingIteration}"]`
        ) as HTMLElement | null;
        const scroller = container.content.querySelector('.thinking-body') as HTMLElement | null;
        const preview = container.content.querySelector('.thinking-preview');

        if (target) {
          // Check if user is at (or near) the bottom before updating
          const isAtBottom = scroller
            ? scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 30
            : true;

          target.textContent = content;

          // Only auto-scroll if user was already following at the bottom
          if (isAtBottom && scroller) {
            scroller.scrollTop = scroller.scrollHeight;
          }

          // Show the start of thinking text (CSS ellipsis handles overflow)
          if (preview) {
            preview.textContent = content.replace(/\n/g, ' ').trim();
          }
          return;
        }
      }
    }

    // Full re-render for non-streaming updates (initial render, completion, etc.)
    this.renderThinkingGroup(iteration.containerId);
  }

  /**
   * Complete the current thinking iteration.
   */
  completeThinkingIteration(): void {
    const iteration = this._thinkingIterations.get(this._currentThinkingIteration);
    if (iteration) {
      iteration.complete = true;
      this.renderThinkingGroup(iteration.containerId);
    }
  }

  /**
   * Toggle expansion of the coalesced thinking group that owns the given iteration.
   */
  toggleThinkingExpanded(index: number): void {
    const iteration = this._thinkingIterations.get(index);
    if (!iteration) return;
    const containerId = iteration.containerId;
    if (this._expandedThinking.has(containerId)) {
      this._expandedThinking.delete(containerId);
    } else {
      this._expandedThinking.add(containerId);
    }
    this.renderThinkingGroup(containerId);
  }

  // ============================================
  // Tool Calls Methods
  // ============================================

  /**
   * Start a new tool batch.
   */
  startToolBatch(tools: Array<{ name: string; detail: string }>): string {
    this.markFirstTokenReceived();
    this.ensureRoleHeader();

    const newCalls: ToolCall[] = tools.map(tool => ({
      id: `tool-${++this._toolCounter}`,
      name: tool.name,
      detail: tool.detail,
      status: 'running' as ToolStatus
    }));

    // Coalesce: within a text-delimited section, every tool batch merges into one
    // container. _activeToolBatchOffset records where this batch's calls start so the
    // batch-relative indices from updateTool/updateToolBatch resolve in the merged
    // array. createTextSegment is the only thing that clears _activeToolGroup.
    if (this._activeToolGroup) {
      this._activeToolBatchOffset = this._activeToolGroup.calls.length;
      this._activeToolGroup.calls.push(...newCalls);
      this._activeToolGroup.complete = false; // new running tools re-open the group
      this._currentToolBatch = this._activeToolGroup;
      this.renderToolBatch(this._activeToolGroup.id, { animateNew: true });
      return this._activeToolGroup.id;
    }

    const container = this.createContainer('message', {
      hostClasses: ['tools-container'],
      dataAttributes: { 'turn-id': this._turnId ?? '' }
    });

    const batch: ToolBatch = {
      id: container.id,
      calls: newCalls,
      containerId: container.id,
      expanded: false,
      complete: false
    };

    this._toolBatches.set(batch.id, batch);
    this._currentToolBatch = batch;
    this._activeToolGroup = batch;
    this._activeToolBatchOffset = 0;

    this.renderToolBatch(batch.id);
    this.setupToolBatchHandlers(container.id);

    this.publish({ 'turn.toolBatchCount': this._toolBatches.size });

    return batch.id;
  }

  /**
   * Update a tool's status.
   */
  updateTool(index: number, status: ToolStatus): void {
    if (!this._currentToolBatch) return;

    // index is relative to the most-recent appended batch within the coalesced
    // group; shift it past earlier batches via the offset.
    const call = this._currentToolBatch.calls[this._activeToolBatchOffset + index];
    if (call) {
      call.status = status;
      this.renderToolBatch(this._currentToolBatch.id);
    }
  }

  /**
   * Update multiple tools at once.
   */
  updateToolBatch(tools: Array<{ name: string; detail: string; status: ToolStatus }>): void {
    if (!this._currentToolBatch) return;

    // Replace only the current batch's slice (from the offset) within the coalesced
    // group, leaving earlier batches in this section intact.
    const head = this._currentToolBatch.calls.slice(0, this._activeToolBatchOffset);
    const newTail = tools.map((tool, i) => ({
      id: this._currentToolBatch!.calls[this._activeToolBatchOffset + i]?.id ?? `tool-${++this._toolCounter}`,
      name: tool.name,
      detail: tool.detail,
      status: tool.status
    }));
    this._currentToolBatch.calls = [...head, ...newTail];

    this.renderToolBatch(this._currentToolBatch.id);
  }

  /**
   * Complete the current tool batch.
   */
  completeToolBatch(): void {
    if (!this._currentToolBatch) return;

    this._currentToolBatch.complete = true;
    this.renderToolBatch(this._currentToolBatch.id);
  }

  // ============================================
  // Shell Methods
  // ============================================

  /**
   * Create a shell segment.
   */
  createShellSegment(commands: Array<{ command: string; cwd?: string }>): string {
    this.markFirstTokenReceived();
    this._currentPendingGroup = null;
    log.debug(`createShellSegment: creating with ${commands.length} commands`);

    const shellCommands: ShellCommand[] = commands.map(cmd => ({
      command: cmd.command,
      cwd: cmd.cwd,
      status: 'pending' as ShellCommandStatus
    }));

    // Coalesce: within a text-delimited section, consecutive shell executions
    // merge into one container (parity with tool batches and thinking). The
    // offset records where this batch begins so batch-relative setShellResults
    // resolves in the merged array. createTextSegment clears _activeShellGroup.
    if (this._activeShellGroup) {
      this._activeShellOffset = this._activeShellGroup.commands.length;
      this._activeShellGroup.commands.push(...shellCommands);
      this._activeShellGroup.complete = false; // a new running command re-opens the group
      this.renderShellSegment(this._activeShellGroup.id);
      log.debug(`createShellSegment: coalesced into ${this._activeShellGroup.id} at offset ${this._activeShellOffset}`);
      return this._activeShellGroup.id;
    }

    const container = this.createContainer('message', {
      hostClasses: ['shell-container'],
      dataAttributes: { 'turn-id': this._turnId ?? '' }
    });

    log.debug(`createShellSegment: container created with id ${container.id}`);

    const segment: ShellSegment = {
      id: container.id,
      commands: shellCommands,
      containerId: container.id,
      expanded: false,
      complete: false
    };

    this._shellSegments.set(segment.id, segment);
    this._activeShellGroup = segment;
    this._activeShellOffset = 0;

    this.renderShellSegment(segment.id);
    this.setupShellHandlers(container.id);

    log.debug(`createShellSegment: rendered and setup handlers for ${segment.id}`);

    this.publish({ 'turn.shellSegmentCount': this._shellSegments.size });

    return segment.id;
  }

  /**
   * Start shell segment (mark as running).
   */
  startShellSegment(segmentId: string): void {
    const segment = this._shellSegments.get(segmentId);
    if (!segment) return;

    // Only the most-recently-appended batch starts running; commands from
    // earlier batches in a coalesced group keep their (done) status.
    const offset = segment === this._activeShellGroup ? this._activeShellOffset : 0;
    for (let i = offset; i < segment.commands.length; i++) {
      segment.commands[i].status = 'running';
    }

    this.renderShellSegment(segmentId);
  }

  /**
   * Set shell results.
   */
  setShellResults(segmentId: string, results: Array<{ output: string; success: boolean }>): void {
    const segment = this._shellSegments.get(segmentId);
    if (!segment) return;

    // Results belong to the most-recently-appended batch within a coalesced
    // group; shift past earlier commands via the offset (mirrors updateTool).
    const offset = segment === this._activeShellGroup ? this._activeShellOffset : 0;
    results.forEach((result, i) => {
      const cmd = segment.commands[offset + i];
      if (cmd) {
        cmd.output = result.output;
        // Detect timeout — command ran but was killed after timeout (not a real failure)
        const isTimeout = !result.success && result.output.includes('timed out after');
        cmd.success = result.success || isTimeout;
        cmd.status = result.success ? 'done' : isTimeout ? 'done' : 'error';
      }
    });

    segment.complete = true;
    this.renderShellSegment(segmentId);
  }

  // ============================================
  // Pending Files Methods
  // ============================================

  /**
   * Add a pending file.
   */
  addPendingFile(file: { filePath: string; diffId?: string; status?: PendingFileStatus; action?: PendingFileAction; editMode?: EditMode }): string {
    // Show workspace-relative path (e.g., "src/game.ts" not just "game.ts")
    // For directories (no extension, no dots in last segment), append trailing slash
    let fileName = file.filePath;
    const lastSegment = fileName.split('/').pop() ?? '';
    if (lastSegment && !lastSegment.includes('.')) {
      fileName = fileName.endsWith('/') ? fileName : fileName + '/';
    }
    const fileId = `pending-${Date.now()}-${this._pendingIteration}`;

    this._pendingIteration++;

    const pendingFile: PendingFile = {
      id: fileId,
      filePath: file.filePath,
      fileName,
      diffId: file.diffId,
      status: file.status ?? 'pending',
      action: file.action,
      iteration: this._pendingIteration
    };

    // Use explicit editMode if provided (e.g., from VirtualListActor restore),
    // otherwise fall back to current global mode
    const groupEditMode = file.editMode ?? this._editMode;

    // Create new group if needed (no current group = after non-pending content)
    if (!this._currentPendingGroup) {
      const container = this.createContainer('message', {
        hostClasses: ['pending-container', 'expanded'],
        dataAttributes: { 'turn-id': this._turnId ?? '' }
      });
      this._currentPendingGroup = { containerId: container.id, files: new Map(), editMode: groupEditMode };
      this._pendingGroups.push(this._currentPendingGroup);
      this.setupPendingHandlers(container.id);
    }

    this._currentPendingGroup.files.set(fileId, pendingFile);
    this.renderPendingGroup(this._currentPendingGroup);

    // During streaming, move the text container to the end so the
    // "Seeking..." animation always stays below file dropdowns.
    if (this._isStreaming && this._currentTextContainerId) {
      const textContainer = this.getContainer(this._currentTextContainerId);
      if (textContainer) {
        this.element.appendChild(textContainer.host);
      }
    }

    return fileId;
  }

  /**
   * Update pending file status.
   */
  updatePendingStatus(fileId: string, status: PendingFileStatus, diffId?: string, filePath?: string): void {
    // Search across ALL pending groups for the file
    for (const group of this._pendingGroups) {
      let file = group.files.get(fileId);
      let matchedBy = file ? 'fileId' : '';
      // Fallback: VirtualListActor uses different IDs than MessageTurnActor,
      // so look up by diffId or filePath when the fileId doesn't match.
      // IMPORTANT: Prefer diffId over filePath to avoid matching the wrong group
      // when multiple groups have files with the same path (e.g., retries).
      if (!file && (diffId || filePath)) {
        for (const f of group.files.values()) {
          if (diffId) {
            if (f.diffId === diffId) {
              file = f;
              matchedBy = 'diffId';
              break;
            }
          } else if (filePath && f.filePath === filePath) {
            file = f;
            matchedBy = 'filePath';
            break;
          }
        }
      }
      if (file) {
        const oldStatus = file.status;
        file.status = status;
        if (diffId && file.diffId !== diffId) {
          log.debug(`updatePendingStatus: updating diffId ${file.diffId}→${diffId}`);
          file.diffId = diffId;
        }
        log.debug(`updatePendingStatus: ${file.filePath} ${oldStatus}→${status} (matched by ${matchedBy})`);
        this.renderPendingGroup(group);
        return;
      }
    }
    log.warn(`updatePendingStatus: file not found — fileId=${fileId} diffId=${diffId} filePath=${filePath}`);
  }

  /**
   * Set edit mode for pending files display.
   */
  setEditMode(mode: EditMode): void {
    this._editMode = mode;

    // Update existing code blocks (these reflect current mode for new actions)
    this.containers.forEach(container => {
      const codeBlocks = container.content.querySelectorAll('.code-block');
      codeBlocks.forEach(block => {
        block.setAttribute('data-edit-mode', mode);
      });
    });

    // NOTE: Pending groups are NOT re-rendered here. Each group retains its
    // original editMode (set at creation time) so switching modes doesn't
    // retroactively change how existing file changes are displayed.
  }

  // ============================================
  // Private Render Methods
  // ============================================

  private renderTextSegment(segment: TextSegment, container: ShadowContainer): void {
    const isUser = this._role === 'user';
    const roleLabel = isUser ? 'YOU' : 'MOBY';
    // Show divider unless it's a continuation or the header was already rendered
    // (e.g., by ensureRoleHeader() before a thinking iteration)
    const showDivider = !segment.isContinuation && !this._headerRendered;

    let html = `<div class="message ${this._role}${segment.isContinuation ? ' continuation' : ''}">`;

    // Divider (not for continuations, not if header already rendered)
    if (showDivider) {
      const forkBtn = this._sequence ? `<button class="fork-btn" data-sequence="${this._sequence}" title="Fork from here">\u{1F374}</button>` : '';
      html += `<div class="message-divider">`;
      html += `<span class="message-divider-label">${roleLabel}</span>`;
      html += forkBtn;
      html += `</div>`;
      this._headerRendered = true;
    }

    // Attachments (user messages only). Rich attachment data renders images
    // as thumbnails; the name-only `files` shape is the fallback for turns
    // that never carried attachment metadata (e.g. plain addMessage).
    if (isUser && (this._attachments.length > 0 || this._files.length > 0)) {
      html += `<div class="files">`;
      if (this._attachments.length > 0) {
        for (const att of this._attachments) {
          // An image with neither bytes nor a blob to fetch (e.g. its data
          // URI never decoded at persist time) degrades to a name tag —
          // never an empty placeholder that can't fill.
          html += att.type === 'image' && (att.dataUrl || att.blobId)
            ? this.renderAttachmentThumb(att)
            : `<span class="file-tag">${this.escapeHtml(att.name)}</span>`;
        }
      } else {
        for (const file of this._files) {
          html += `<span class="file-tag">${this.escapeHtml(file)}</span>`;
        }
      }
      html += `</div>`;
    }

    // Content
    html += `<div class="content">${this.formatContent(segment.content)}</div>`;
    html += `</div>`;

    container.content.innerHTML = html;
  }

  /** A user turn with attachment chips has visible content even with no text. */
  private hasAttachmentChrome(): boolean {
    return this._role === 'user' && (this._attachments.length > 0 || this._files.length > 0);
  }

  /**
   * Image attachment chip. The box size comes from persisted metadata, so a
   * lazily-fetched blob (restore path) fills in without reflowing the list;
   * the live path has the data URL in hand and produces identical DOM.
   */
  /** Monotonic across turns so a repeat click is never deduped as unchanged. */
  private static _previewSeq = 0;

  private renderAttachmentThumb(att: TurnAttachment): string {
    const { width, height } = this.thumbDisplaySize(att);
    const src = att.dataUrl ? ` src="${this.escapeAttr(att.dataUrl)}"` : '';
    const blobId = att.blobId ? ` data-blob-id="${this.escapeAttr(att.blobId)}"` : '';
    const name = this.escapeAttr(att.name);
    // CSS-lock the box on EVERY thumb. With `height: auto` in the stylesheet,
    // the loaded image's intrinsic ratio replaces the attribute-derived one —
    // so any blob whose dimensions disagree with the persisted metadata
    // (legacy dimensionless rows, or a corrupt/substituted blob) would
    // resize the box on arrival. Locking makes no-reflow hold by
    // construction; object-fit crops a mismatch instead. Verified live in
    // the /verify harness: an unlocked 128×72 box snapped to 128×128 when a
    // mismatched blob loaded.
    const lock = ` style="width:${width}px;height:${height}px"`;
    return `<img class="attachment-thumb"${src}${blobId}${lock} width="${width}" height="${height}" alt="${name}" title="${name}">`;
  }

  /**
   * escapeHtml is a textContent round-trip, which never escapes quotes —
   * fine between tags, an injection vector inside an attribute (a filename
   * may legally contain `"`). This adds the quote escaping.
   */
  private escapeAttr(value: string): string {
    return this.escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** Scale stored dimensions down to chip size, never up. */
  private thumbDisplaySize(att: TurnAttachment): { width: number; height: number } {
    const THUMB_MAX_EDGE = 128;
    const w = att.width ?? 0;
    const h = att.height ?? 0;
    if (w <= 0 || h <= 0) return { width: 64, height: 64 };
    const scale = Math.min(1, THUMB_MAX_EDGE / Math.max(w, h));
    return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
  }

  /**
   * Fill a lazily-fetched blob into its placeholder(s). Reserved width/height
   * attributes keep the box unchanged — no reflow on arrival.
   */
  updateAttachmentBlob(blobId: string, dataUrl: string): void {
    for (const att of this._attachments) {
      if (att.blobId === blobId) att.dataUrl = dataUrl;
    }
    for (const container of this.containers.values()) {
      const imgs = container.content.querySelectorAll<HTMLImageElement>(
        `img.attachment-thumb[data-blob-id="${blobId}"]`
      );
      imgs.forEach(img => {
        if (!img.getAttribute('src')) img.src = dataUrl;
      });
    }
  }

  /**
   * Render the coalesced thinking group that owns `containerId` — all the section's
   * thinking iterations in one dropdown. A single step renders exactly as before
   * (one .thinking-body); multiple steps stack inside one scrollable body with a
   * "Thinking — N steps" header.
   */
  private renderThinkingGroup(containerId: string, opts?: { animateNew?: boolean }): void {
    const container = this.getContainer(containerId);
    if (!container) return;

    // Gather this group's iterations, in index order.
    const steps = [...this._thinkingIterations.values()]
      .filter(it => it.containerId === containerId)
      .sort((a, b) => a.index - b.index);
    if (steps.length === 0) return;

    const isExpanded = this._expandedThinking.has(containerId);
    const allComplete = steps.every(s => s.complete);
    const toggle = isExpanded ? '−' : '+';
    const emoji = '💭';
    const label = steps.length > 1 ? `Thinking — ${steps.length} steps` : 'Thinking';

    // Preview: the latest step's text (CSS ellipsis handles overflow).
    const last = steps[steps.length - 1];
    const previewText = last.content.replace(/\n/g, ' ').trim();

    container.host.classList.toggle('expanded', isExpanded);
    container.host.classList.toggle('streaming', !allComplete);

    // Animate only genuinely-new steps and only when a coalesced append asked for it
    // during live streaming. The first step rides the container bubble-in.
    const animateNew = !!opts?.animateNew && this._isStreaming;
    let bodyHtml: string;
    if (steps.length === 1) {
      // Single step: identical structure to the pre-coalescing render (plus data-step
      // so the streaming fast-path can target it).
      bodyHtml = `<div class="thinking-body scrollable" data-step="${steps[0].index}">${this.escapeHtml(steps[0].content)}</div>`;
    } else {
      const stepsHtml = steps.map((s, i) => {
        const enter = animateNew && !this._enteredThinkingSteps.has(s.index) ? ' item-enter' : '';
        return `
        <div class="thinking-step${s.complete ? '' : ' streaming'}${enter}">
          <div class="thinking-step-label">Step ${i + 1}</div>
          <div class="thinking-step-text" data-step="${s.index}">${this.escapeHtml(s.content)}</div>
        </div>
      `;
      }).join('');
      bodyHtml = `<div class="thinking-body scrollable">${stepsHtml}</div>`;
    }
    // Mark every current step as entered so future re-renders don't replay it.
    steps.forEach(s => this._enteredThinkingSteps.add(s.index));

    // Preserve the reader's position in the scrollable body across the innerHTML
    // replacement. Without this, adding a step (a new "blurb") recreates the body at
    // scrollTop=0 and yanks a user who was reading earlier reasoning to the top. If
    // they were following at the bottom, stay pinned to the bottom; otherwise keep
    // their exact offset.
    const prevBody = container.content.querySelector('.thinking-body') as HTMLElement | null;
    const hadPrevBody = !!prevBody;
    const prevScrollTop = prevBody ? prevBody.scrollTop : 0;
    const prevAtBottom = prevBody
      ? prevBody.scrollHeight - prevBody.scrollTop - prevBody.clientHeight < 30
      : false;

    container.content.innerHTML = `
      <div class="thinking-header">
        <span class="thinking-toggle">${toggle}</span>
        <span class="thinking-emoji">${emoji}</span>
        <span class="thinking-label">${label}</span>
        <span class="thinking-preview">${this.escapeHtml(previewText)}</span>
      </div>
      ${bodyHtml}
    `;

    if (hadPrevBody) {
      const newBody = container.content.querySelector('.thinking-body') as HTMLElement | null;
      if (newBody) {
        newBody.scrollTop = prevAtBottom ? newBody.scrollHeight : prevScrollTop;
      }
    }
  }

  private renderToolBatch(batchId: string, opts?: { animateNew?: boolean }): void {
    const batch = this._toolBatches.get(batchId);
    if (!batch) return;

    const container = this.getContainer(batch.containerId);
    if (!container) return;

    const toggle = batch.expanded ? '−' : '+';
    const doneCount = batch.calls.filter(c => c.status === 'done').length;
    const errorCount = batch.calls.filter(c => c.status === 'error').length;

    let title: string;
    let iconClass = 'status-running';
    if (batch.complete) {
      title = `Used ${batch.calls.length} tool${batch.calls.length > 1 ? 's' : ''}`;
      if (errorCount > 0 && doneCount > 0) {
        title += ` (${errorCount} failed)`;
        iconClass = 'status-mixed';
      } else if (errorCount > 0) {
        title += ` (${errorCount} failed)`;
        iconClass = 'status-error';
      } else {
        iconClass = 'status-success';
      }
    } else {
      title = `Using ${batch.calls.length} tool${batch.calls.length > 1 ? 's' : ''}...`;
      if (doneCount > 0) title += ` (${doneCount}/${batch.calls.length} done)`;
    }

    // Preview: first 3 tool names
    const preview = batch.calls.slice(0, 3).map(c => c.name).join(', ');
    const previewText = batch.calls.length > 3 ? preview + '...' : preview;

    container.host.classList.toggle('expanded', batch.expanded);
    container.host.classList.toggle('complete', batch.complete);
    container.host.classList.toggle('has-errors', errorCount > 0);

    // Animate only items that are genuinely new (not yet entered) and only when a
    // coalesced append asked for it during live streaming — never on restore or on
    // status-only re-renders. The first batch's items ride the container bubble-in.
    const animateNew = !!opts?.animateNew && this._isStreaming;
    let itemsHtml = '';
    batch.calls.forEach((call, i) => {
      const tree = i === batch.calls.length - 1 ? '└─' : '├─';
      const statusIcon = this.getStatusIcon(call.status);
      const enter = animateNew && !this._enteredToolIds.has(call.id) ? ' item-enter' : '';
      itemsHtml += `
        <div class="tool-item${enter}" data-status="${call.status}">
          <span class="tool-tree">${tree}</span>
          <span class="tool-status">${statusIcon}</span>
          <span class="tool-name">${this.escapeHtml(call.name)}</span>
          <span class="tool-detail">${this.escapeHtml(call.detail)}</span>
        </div>
      `;
    });
    // Mark every current item as entered so future re-renders don't replay it.
    batch.calls.forEach(call => this._enteredToolIds.add(call.id));

    container.content.innerHTML = `
      <div class="tools-header">
        <span class="tools-toggle">${toggle}</span>
        <span class="tools-icon status-square ${iconClass}"></span>
        <span class="tools-title">${title}</span>
        <span class="tools-preview">${this.escapeHtml(previewText)}</span>
      </div>
      <div class="tools-body">${itemsHtml}</div>
    `;
  }

  private renderShellSegment(segmentId: string): void {
    const segment = this._shellSegments.get(segmentId);
    if (!segment) return;

    const container = this.getContainer(segment.containerId);
    if (!container) return;

    const toggle = segment.expanded ? '−' : '+';
    const hasErrors = segment.commands.some(c => c.status === 'error');

    const successCount = segment.commands.filter(c => c.success === true).length;
    const failCount = segment.commands.filter(c => c.success === false && c.status !== 'running').length;

    let title: string;
    let iconClass = 'status-running';
    if (segment.complete) {
      title = `Ran ${segment.commands.length} command${segment.commands.length > 1 ? 's' : ''}`;
      if (failCount > 0 && successCount > 0) {
        iconClass = 'status-mixed';
      } else if (failCount > 0) {
        iconClass = 'status-error';
      } else {
        iconClass = 'status-success';
      }
    } else {
      const running = segment.commands.filter(c => c.status === 'running').length;
      title = running > 0 ? `Running ${running} command${running > 1 ? 's' : ''}...` : 'Shell commands';
    }

    // Preview: first command
    const preview = segment.commands[0]?.command ?? '';
    const previewText = preview.length > 40 ? preview.slice(0, 40) + '...' : preview;

    container.host.classList.toggle('expanded', segment.expanded);
    container.host.classList.toggle('complete', segment.complete);
    container.host.classList.toggle('has-errors', hasErrors);

    let itemsHtml = '';
    segment.commands.forEach((cmd, i) => {
      const tree = i === segment.commands.length - 1 ? '└─' : '├─';
      const statusIcon = this.getStatusIcon(cmd.status);
      let outputHtml = '';
      if (cmd.output) {
        // Detect timeout — command ran but was killed after timeout (not a real failure)
        const isTimeout = !cmd.success && cmd.output.includes('timed out after');
        const outputClass = cmd.success ? 'success' : isTimeout ? 'success' : 'error';
        outputHtml = `<div class="shell-output scrollable"><span class="${outputClass}">${this.escapeHtml(cmd.output)}</span></div>`;
      }

      itemsHtml += `
        <div class="shell-item" data-status="${cmd.status}">
          <div class="shell-item-row">
            <span class="shell-tree">${tree}</span>
            <span class="shell-status">${statusIcon}</span>
            <span class="shell-command">${this.escapeHtml(cmd.command)}</span>
          </div>
          ${outputHtml}
        </div>
      `;
    });

    container.content.innerHTML = `
      <div class="shell-header">
        <span class="shell-toggle">${toggle}</span>
        <span class="shell-icon status-square ${iconClass}"></span>
        <span class="shell-title">${title}</span>
        <span class="shell-preview">${this.escapeHtml(previewText)}</span>
      </div>
      <div class="shell-body">${itemsHtml}</div>
    `;
  }

  private renderPendingGroup(group: PendingGroup): void {
    const container = this.getContainer(group.containerId);
    if (!container) return;

    const files = Array.from(group.files.values());
    const pendingCount = files.filter(f => f.status === 'pending').length;
    const appliedCount = files.filter(f => f.status === 'applied').length;

    // Hide when empty
    if (files.length === 0) {
      container.host.setAttribute('hidden', '');
      return;
    }

    // Use the group's edit mode (set at creation time), not the current global mode.
    // This ensures groups retain their original display style when the user switches modes.
    const groupMode = group.editMode;

    // In manual mode, only show if there are resolved files (applied/rejected from history
    // or completed actions). Hide if all files are still pending (user manages via diff view).
    const hasResolvedFiles = files.some(f => f.status === 'applied' || f.status === 'rejected' || f.status === 'deleted' || f.status === 'expired');
    if (groupMode === 'manual' && !hasResolvedFiles) {
      container.host.setAttribute('hidden', '');
      return;
    }
    container.host.removeAttribute('hidden');

    const isAuto = groupMode === 'auto' || (groupMode === 'manual' && hasResolvedFiles);
    const title = isAuto ? 'Modified Files' : 'Pending Changes';
    const icon = isAuto ? '📂' : '📝';
    const isExpanded = container.host.classList.contains('expanded');
    const toggle = isExpanded ? '−' : '+';

    // Count label with status- and action-specific coloring.
    const rejectedCount = files.filter(f => f.status === 'rejected').length;
    const deletedCount = files.filter(f => f.status === 'deleted' || (f.status === 'applied' && f.action === 'deleted')).length;
    const createdCount = files.filter(f => f.status === 'applied' && f.action === 'created').length;
    const editedCount = files.filter(f => f.status === 'applied' && (f.action === 'modified' || f.action === undefined)).length;
    const errorCount = files.filter(f => f.status === 'error').length;
    const failureCount = errorCount + rejectedCount;

    let countLabel: string;
    if (isAuto) {
      const parts: string[] = [];
      if (createdCount > 0) parts.push(`<span class="count-created">${createdCount} created</span>`);
      if (editedCount > 0) parts.push(`<span class="count-applied">${editedCount} edited</span>`);
      if (deletedCount > 0) parts.push(`<span class="count-deleted">${deletedCount} deleted</span>`);
      if (errorCount > 0) parts.push(`<span class="count-error">${errorCount} failed</span>`);
      countLabel = parts.length > 0 ? parts.join(', ') : `${files.length} file${files.length > 1 ? 's' : ''}`;
    } else if (pendingCount > 0) {
      countLabel = `${pendingCount} pending`;
    } else {
      const expiredCount = files.filter(f => f.status === 'expired').length;
      const parts: string[] = [];
      if (appliedCount > 0) parts.push(`<span class="count-applied">${appliedCount} applied</span>`);
      if (rejectedCount > 0) parts.push(`<span class="count-rejected">${rejectedCount} rejected</span>`);
      if (expiredCount > 0) parts.push(`<span class="count-expired">${expiredCount} expired</span>`);
      countLabel = parts.length > 0 ? parts.join(', ') : `${files.length} file${files.length > 1 ? 's' : ''}`;
    }

    container.host.classList.toggle('auto-mode', isAuto);

    // Status classes for container styling (used by tests and CSS)
    const allApplied = files.length > 0 && pendingCount === 0 && failureCount === 0;
    container.host.classList.toggle('all-applied', allApplied);
    container.host.classList.toggle('has-errors', errorCount > 0);
    container.host.classList.toggle('has-rejected', rejectedCount > 0);

    let itemsHtml = '';
    files.forEach((file, i) => {
      const tree = i === files.length - 1 ? '└─' : '├─';
      // In auto mode with applied status, show green checkmark
      const effectiveStatus = isAuto && file.status === 'applied' ? 'applied' : file.status;
      const statusIcon = this.getPendingStatusIcon(effectiveStatus, file.action);
      const statusClass = this.getPendingStatusClass(effectiveStatus, file.action);

      let actionsHtml = '';
      if (!isAuto && file.status === 'pending') {
        // Pending changes group — show action word + accept/reject buttons.
        const actionWord = this.getActionLabel(file.action);
        actionsHtml = `
          <span class="pending-label action-${file.action ?? 'modified'}">${actionWord}</span>
          <div class="pending-actions">
            <button class="pending-btn accept-btn" data-file-id="${file.id}" data-diff-id="${this.escapeAttr(file.diffId ?? '')}">Accept</button>
            <button class="pending-btn reject-btn" data-file-id="${file.id}" data-diff-id="${this.escapeAttr(file.diffId ?? '')}">Reject</button>
          </div>
        `;
      } else if (file.status === 'expired') {
        actionsHtml = `<span class="pending-label expired">Expired</span>`;
      } else if (file.status === 'rejected') {
        actionsHtml = `<span class="pending-label rejected">Rejected</span>`;
      } else if (file.status === 'error') {
        actionsHtml = `<span class="pending-label error">Error</span>`;
      } else if (file.action === 'deleted' || file.status === 'deleted') {
        actionsHtml = `<span class="pending-label deleted">Deleted</span>`;
      } else if (file.action === 'created') {
        actionsHtml = `<span class="pending-label created">Created</span>`;
      } else if (file.status === 'applied') {
        actionsHtml = isAuto
          ? `<span class="pending-label auto-applied">Auto Applied</span>`
          : `<span class="pending-label applied">Edited</span>`;
      }

      itemsHtml += `
        <div class="pending-item" data-status="${effectiveStatus}" data-action="${file.action ?? ''}" data-superseded="${file.status === 'superseded'}">
          <span class="pending-tree">${tree}</span>
          <span class="pending-status ${statusClass}">${statusIcon}</span>
          <span class="pending-file" data-file-id="${file.id}" data-diff-id="${this.escapeAttr(file.diffId ?? '')}" data-file-path="${this.escapeAttr(file.filePath)}">${this.escapeHtml(file.fileName)}</span>
          ${actionsHtml}
        </div>
      `;
    });

    container.content.innerHTML = `
      <div class="pending-header">
        <span class="pending-toggle">${toggle}</span>
        <span class="pending-icon">${icon}</span>
        <span class="pending-title">${title}</span>
        <span class="pending-count">${countLabel}</span>
      </div>
      <div class="pending-body">${itemsHtml}</div>
    `;
  }

  // ============================================
  // Event Handlers Setup
  // ============================================

  private setupTextSegmentHandlers(containerId: string): void {
    // Fork button (may be present in divider)
    if (this._sequence) {
      this.setupForkHandlers(containerId);
    }

    // Image attachment → preview modal. The src IS the largest copy that
    // exists (the 512px archive rendition), so the request carries the bytes
    // and needs no fetch. A placeholder whose blob hasn't arrived has no src
    // and nothing to show — no-op rather than an empty modal.
    this.delegateInContainer(containerId, 'click', 'img.attachment-thumb', (_, img) => {
      const src = img.getAttribute('src');
      if (!src) return;
      const blobId = img.getAttribute('data-blob-id');
      const att = this._attachments.find(a => (blobId && a.blobId === blobId) || a.dataUrl === src);
      this.manager.publishDirect('imagePreview.request', {
        dataUrl: src,
        name: att?.name ?? img.getAttribute('title') ?? 'image',
        width: att?.width,
        height: att?.height,
        seq: ++MessageTurnActor._previewSeq,
      }, this.actorId);
    });

    // Code block toggle
    this.delegateInContainer(containerId, 'click', '.code-header', (e, header) => {
      const target = e.target as HTMLElement;
      if (target.closest('.code-actions')) return;

      const codeBlock = header.closest('.code-block') as HTMLElement;
      if (!codeBlock) return;

      // Determine the block's position among siblings so we can re-apply
      // expanded state after streaming re-renders the container's innerHTML.
      const container = this.getContainer(containerId);
      if (!container) return;
      const allBlocks = Array.from(container.content.querySelectorAll('.code-block'));
      const index = allBlocks.indexOf(codeBlock);
      if (index < 0) return;

      const nowExpanded = !codeBlock.classList.contains('expanded');
      codeBlock.classList.toggle('expanded', nowExpanded);

      let expandedSet = this._expandedCodeBlocks.get(containerId);
      if (!expandedSet) {
        expandedSet = new Set<number>();
        this._expandedCodeBlocks.set(containerId, expandedSet);
      }
      if (nowExpanded) {
        expandedSet.add(index);
      } else {
        expandedSet.delete(index);
      }
    });

    // Copy button
    this.delegateInContainer(containerId, 'click', '.copy-btn', (e, btn) => {
      e.stopPropagation();
      const codeBlock = btn.closest('.code-block');
      const code = codeBlock?.querySelector('code')?.textContent;
      if (code) {
        navigator.clipboard.writeText(code);
        btn.textContent = 'Copied!';
        btn.classList.add('copied');
        setTimeout(() => {
          btn.textContent = 'Copy';
          btn.classList.remove('copied');
        }, 1500);
      }
    });

    // Diff/Apply buttons
    this.delegateInContainer(containerId, 'click', '.diff-btn', (e, btn) => {
      e.stopPropagation();
      const codeBlock = btn.closest('.code-block');
      const code = codeBlock?.querySelector('code')?.textContent;
      const lang = codeBlock?.getAttribute('data-lang') || 'text';

      if (code) {
        const isActive = btn.classList.toggle('active');
        codeBlock?.classList.toggle('diffed', isActive);

        if (isActive && this._postMessage) {
          this._postMessage({ type: 'showDiff', code, language: lang });
        }
      }
    });

    this.delegateInContainer(containerId, 'click', '.apply-btn', (e, btn) => {
      e.stopPropagation();
      if (this.isGlobalStreaming()) return;
      const codeBlock = btn.closest('.code-block');
      if (!codeBlock?.classList.contains('diffed') || codeBlock?.classList.contains('applied')) return;

      const code = codeBlock?.querySelector('code')?.textContent;
      const lang = codeBlock?.getAttribute('data-lang') || 'text';

      if (code && this._postMessage) {
        this._postMessage({ type: 'applyCode', code, language: lang });

        // Permanent applied state
        codeBlock?.classList.add('applied');
        codeBlock?.classList.remove('diffed');
        btn.textContent = 'Applied';
        const diffBtn = codeBlock?.querySelector('.diff-btn') as HTMLElement | null;
        if (diffBtn) {
          diffBtn.classList.remove('active');
        }
      }
    });
  }

  private setupThinkingHandlers(containerId: string): void {
    this.delegateInContainer(containerId, 'click', '.thinking-header', () => {
      const container = this.getContainer(containerId);
      if (!container) return;
      // Flip only the host class + toggle glyph on the persistent element so the
      // CSS max-height transition animates. Keep _expandedThinking (keyed by the
      // group's container id) in sync so a later streaming-driven renderThinkingGroup()
      // restores the open state.
      const nowExpanded = !this._expandedThinking.has(containerId);
      if (nowExpanded) {
        this._expandedThinking.add(containerId);
      } else {
        this._expandedThinking.delete(containerId);
      }
      container.host.classList.toggle('expanded', nowExpanded);
      const toggleEl = container.content.querySelector('.thinking-toggle');
      if (toggleEl) toggleEl.textContent = nowExpanded ? '−' : '+';
    });
  }

  private setupToolBatchHandlers(containerId: string): void {
    this.delegateInContainer(containerId, 'click', '.tools-header', () => {
      const batch = this._toolBatches.get(containerId);
      if (!batch) return;
      const container = this.getContainer(batch.containerId);
      if (!container) return;
      // Flip only the host class + toggle glyph on the persistent element so the
      // CSS max-height transition animates. The expanded flag stays in sync so a
      // later streaming-driven renderToolBatch() restores the correct open state.
      batch.expanded = !batch.expanded;
      container.host.classList.toggle('expanded', batch.expanded);
      const toggleEl = container.content.querySelector('.tools-toggle');
      if (toggleEl) toggleEl.textContent = batch.expanded ? '−' : '+';
    });
  }

  private setupShellHandlers(containerId: string): void {
    this.delegateInContainer(containerId, 'click', '.shell-header', () => {
      const segment = this._shellSegments.get(containerId);
      if (!segment) return;
      const container = this.getContainer(segment.containerId);
      if (!container) return;
      // Flip only the host class + toggle glyph on the persistent element so the
      // CSS max-height transition animates. The expanded flag stays in sync so a
      // later streaming-driven renderShellSegment() restores the correct open state.
      segment.expanded = !segment.expanded;
      container.host.classList.toggle('expanded', segment.expanded);
      const toggleEl = container.content.querySelector('.shell-toggle');
      if (toggleEl) toggleEl.textContent = segment.expanded ? '−' : '+';
    });
  }

  private setupPendingHandlers(containerId: string): void {
    // Toggle expansion
    this.delegateInContainer(containerId, 'click', '.pending-header', () => {
      const container = this.getContainer(containerId);
      if (!container) return;
      // Flip only the host class + toggle glyph on the persistent element so the
      // CSS max-height transition animates. The host's `expanded` class is the
      // persisted state that a later streaming-driven renderPendingGroup() reads
      // (it derives isExpanded from container.host.classList), so the open state
      // survives content updates without re-rendering on the user click.
      const nowExpanded = container.host.classList.toggle('expanded');
      const toggleEl = container.content.querySelector('.pending-toggle');
      if (toggleEl) toggleEl.textContent = nowExpanded ? '−' : '+';
    });

    // File click - focus in editor
    this.delegateInContainer(containerId, 'click', '.pending-file', (_, el) => {
      const fileId = el.getAttribute('data-file-id');
      const diffId = el.getAttribute('data-diff-id');
      const filePath = el.getAttribute('data-file-path');
      if (fileId && this._onPendingFileAction) {
        this._onPendingFileAction('focus', fileId, diffId || undefined, filePath || undefined);
      }
    });

    // Accept button — no streaming guard: these buttons unblock the stream
    this.delegateInContainer(containerId, 'click', '.accept-btn', (e, btn) => {
      e.stopPropagation();
      const fileId = btn.getAttribute('data-file-id');
      const diffId = btn.getAttribute('data-diff-id');
      // Get filePath from the sibling .pending-file element
      const fileEntry = btn.closest('.pending-item');
      const filePath = fileEntry?.querySelector('.pending-file')?.getAttribute('data-file-path');
      if (fileId && this._onPendingFileAction) {
        this._onPendingFileAction('accept', fileId, diffId || undefined, filePath || undefined);
      }
    });

    // Reject button — no streaming guard: these buttons unblock the stream
    this.delegateInContainer(containerId, 'click', '.reject-btn', (e, btn) => {
      e.stopPropagation();
      const fileId = btn.getAttribute('data-file-id');
      const diffId = btn.getAttribute('data-diff-id');
      const fileEntry = btn.closest('.pending-item');
      const filePath = fileEntry?.querySelector('.pending-file')?.getAttribute('data-file-path');
      if (fileId && this._onPendingFileAction) {
        this._onPendingFileAction('reject', fileId, diffId || undefined, filePath || undefined);
      }
    });
  }

  // ============================================
  // Command Approval Methods
  // ============================================

  /**
   * Create an inline command approval widget.
   */
  createCommandApproval(command: string, prefix: string, unknownSubCommand: string): string {
    // Break any pending group chain
    this._currentPendingGroup = null;

    const container = this.createContainer('message', {
      hostClasses: ['approval-container'],
      dataAttributes: { 'turn-id': this._turnId ?? '' }
    });

    const approvalId = container.id;
    this._approvalCounter++;

    this._commandApprovals.set(approvalId, {
      id: approvalId,
      command,
      prefix,
      unknownSubCommand,
      status: 'pending',
      containerId: container.id,
    });

    this.renderCommandApproval(approvalId);
    this.setupApprovalHandlers(container.id);

    return approvalId;
  }

  /**
   * Resolve a command approval (update status).
   */
  resolveCommandApproval(approvalId: string, decision: 'allowed' | 'blocked', persistent?: boolean): void {
    const approval = this._commandApprovals.get(approvalId);
    if (!approval) return;

    approval.status = decision;
    if (persistent !== undefined) {
      approval.persistent = persistent;
    }
    this.renderCommandApproval(approvalId);
  }

  private renderCommandApproval(approvalId: string): void {
    const approval = this._commandApprovals.get(approvalId);
    if (!approval) return;

    const container = this.getContainer(approval.containerId);
    if (!container) return;

    const isPending = approval.status === 'pending';
    const isAllowed = approval.status === 'allowed';

    container.host.classList.toggle('resolved', !isPending);
    container.host.classList.toggle('allowed', isAllowed);
    container.host.classList.toggle('blocked', approval.status === 'blocked');

    if (isPending) {
      const commandHtml = this.highlightUnknownSubCommand(approval.command, approval.unknownSubCommand);
      container.content.innerHTML = `
        <div class="approval-header">
          <span class="approval-icon">⚡</span>
          <span class="approval-title">Command approval required</span>
        </div>
        <div class="approval-command">
          <code>$ ${commandHtml}</code>
        </div>
        <div class="approval-actions">
          <button class="approval-btn allow-once" data-approval-id="${approvalId}" data-decision="allowed" data-persistent="false">Allow Once</button>
          <button class="approval-btn always-allow" data-approval-id="${approvalId}" data-decision="allowed" data-persistent="true">Always Allow "${this.escapeHtml(approval.prefix)}"</button>
          <button class="approval-btn block-once" data-approval-id="${approvalId}" data-decision="blocked" data-persistent="false">Block Once</button>
          <button class="approval-btn always-block" data-approval-id="${approvalId}" data-decision="blocked" data-persistent="true">Always Block "${this.escapeHtml(approval.prefix)}"</button>
        </div>
      `;
    } else {
      const icon = isAllowed ? '✓' : '✗';
      let displayText: string;
      if (approval.persistent) {
        // Persistent rule — show the prefix that was saved
        const action = isAllowed ? 'Always allowed' : 'Always blocked';
        displayText = `${action}: <code>${this.escapeHtml(approval.prefix)}</code>`;
      } else {
        // One-time decision — show the full command
        const action = isAllowed ? 'Allowed' : 'Blocked';
        displayText = `${action}: <code>${this.escapeHtml(approval.command)}</code>`;
      }
      container.content.innerHTML = `
        <div class="approval-header resolved">
          <span class="approval-icon">${icon}</span>
          <span class="approval-title">${displayText}</span>
        </div>
      `;
    }
  }

  private setupApprovalHandlers(containerId: string): void {
    this.delegateInContainer(containerId, 'click', '.approval-btn', (e, btn) => {
      e.stopPropagation();
      const approvalId = btn.getAttribute('data-approval-id');
      const decision = btn.getAttribute('data-decision') as 'allowed' | 'blocked';
      const persistent = btn.getAttribute('data-persistent') === 'true';

      if (!approvalId || !decision) return;

      const approval = this._commandApprovals.get(approvalId);
      if (!approval || approval.status !== 'pending') return;

      // Update the widget immediately for instant visual feedback
      // (don't wait for the extension round-trip)
      this.resolveCommandApproval(approvalId, decision, persistent);

      if (this._onCommandApprovalAction) {
        this._onCommandApprovalAction(approval.command, decision, persistent, approval.prefix, approvalId);
      }
    });
  }

  // ============================================
  // Drawing Methods
  // ============================================

  /**
   * Create a drawing segment displaying a phone drawing image.
   */
  createDrawingSegment(imageDataUrl: string): string {
    this._currentPendingGroup = null;
    this._drawingCounter++;
    const segmentId = `${this._turnId}-drawing-${this._drawingCounter}`;

    this.ensureRoleHeader();

    const container = this.createContainer('message', {
      hostClasses: ['drawing-container', 'user'],
      dataAttributes: {
        'segment-id': segmentId,
        'turn-id': this._turnId ?? ''
      }
    });

    container.content.innerHTML = `
      <div class="drawing-wrapper">
        <img
          src="${imageDataUrl}"
          alt="Phone drawing"
          class="drawing-image"
        />
      </div>
    `;

    // Right-click → save drawing
    const img = container.content.querySelector('.drawing-image') as HTMLImageElement;
    if (img) {
      img.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.showDrawingContextMenu(container.content, e, imageDataUrl);
      });
    }

    return segmentId;
  }

  private showDrawingContextMenu(root: HTMLElement, e: MouseEvent, imageDataUrl: string): void {
    // Remove any existing context menu
    root.querySelector('.drawing-context-menu')?.remove();

    const menu = document.createElement('div');
    menu.className = 'drawing-context-menu';

    const saveItem = document.createElement('div');
    saveItem.className = 'drawing-context-menu-item';
    saveItem.textContent = 'Save Drawing As...';
    menu.appendChild(saveItem);

    // Position relative to wrapper
    const wrapper = root.querySelector('.drawing-wrapper') as HTMLElement;
    const rect = wrapper.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    menu.style.left = `${e.clientX - rootRect.left}px`;
    menu.style.top = `${e.clientY - rootRect.top}px`;

    wrapper.appendChild(menu);

    saveItem.addEventListener('click', () => {
      menu.remove();
      if (this._postMessage) {
        this._postMessage({ type: 'saveDrawing', imageDataUrl });
      }
    });

    // Close on click outside or escape
    const close = () => {
      menu.remove();
      document.removeEventListener('click', close, true);
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') close();
    };
    setTimeout(() => {
      document.addEventListener('click', close, true);
      document.addEventListener('keydown', onKey);
    }, 0);
  }

  // ============================================
  // Utility Methods
  // ============================================

  /**
   * Render the full command with the unknown sub-command highlighted.
   * If unknownSubCommand equals the full command (simple, non-compound),
   * just escape and return as-is. Otherwise wrap the unknown portion
   * in a <span class="unknown-subcmd"> highlight.
   */
  private highlightUnknownSubCommand(command: string, unknownSubCommand: string): string {
    if (!unknownSubCommand || unknownSubCommand === command) {
      return this.escapeHtml(command);
    }

    const idx = command.indexOf(unknownSubCommand);
    if (idx === -1) {
      return this.escapeHtml(command);
    }

    const before = command.substring(0, idx);
    const match = command.substring(idx, idx + unknownSubCommand.length);
    const after = command.substring(idx + unknownSubCommand.length);

    return `${this.escapeHtml(before)}<span class="unknown-subcmd">${this.escapeHtml(match)}</span>${this.escapeHtml(after)}`;
  }

  private getStatusIcon(status: ToolStatus | ShellCommandStatus): string {
    switch (status) {
      case 'pending': return '○';
      case 'running': return '⏳';
      case 'done': return '✓';
      case 'error': return '✗';
      default: return '○';
    }
  }

  private getPendingStatusIcon(status: PendingFileStatus, action?: PendingFileAction): string {
    // Action-resolved applied: distinguish create/edit/delete.
    if (status === 'applied') {
      if (action === 'created') return '✚';
      if (action === 'deleted') return '✕';
      return '✓';
    }
    // Legacy: shell/delete path sets status='deleted' directly.
    if (status === 'deleted') return '✕';
    if (status === 'rejected') return '⊘';
    switch (status) {
      case 'pending': return '●';
      case 'superseded': return '⊘';
      case 'expired': return '○';
      case 'error': return '✗';
      default: return '●';
    }
  }

  /** Resolve a display CSS class suffix (`.pending-status.<x>`) for status+action. */
  private getPendingStatusClass(status: PendingFileStatus, action?: PendingFileAction): string {
    if (status === 'applied') {
      if (action === 'created') return 'created';
      if (action === 'deleted') return 'deleted';
      return 'applied';
    }
    return status;
  }

  /** Human-readable action label for the right-hand `.pending-label` span. */
  private getActionLabel(action?: PendingFileAction): string {
    if (action === 'created') return 'Create';
    if (action === 'deleted') return 'Delete';
    return 'Edit';
  }

  private formatContent(content: string): string {
    if (!content) return '';

    const startExpanded = this._editMode === 'manual' || this._role === 'user';

    // Normalize adjacent fence pairs with no newline between them. R1 sometimes
    // emits ```\n...\n``````ruby\n — a close fence followed by an open fence
    // on the same logical break. CommonMark treats the run of backticks as one
    // lexer event and the block rendering flips/flops as tokens stream, which
    // looks to the user like "the code dropdown appeared, disappeared, and
    // came back". Split the run into close + open separated by blank lines so
    // the parser sees two distinct fences.
    content = content.replace(/(`{3,})(`{3,})(\w*)/g, '$1\n\n$2$3');

    // Normalize orphan fences: R1 sometimes emits "prose:```css" on one line
    // (no newline before the fence). CommonMark fence detection in
    // extractCodeBlocks requires fences at the start of a line, so orphan
    // fences are invisible to the parser and their content leaks as prose.
    // Insert a newline before any inline ``` so the parser can find them.
    content = content.replace(/([^\n])(`{3,}(?:\w*)?)/g, '$1\n$2');

    // Fenced code blocks (complete only) — fence-length-aware (CommonMark spec)
    const blocks = extractCodeBlocks(content);

    // Two-pass strategy: replace each fenced block with a placeholder using
    // private-use-area unicode chars (which survive escapeHtml unchanged),
    // then escape HTML across the prose, then run markdown inline
    // transforms, then swap the rendered code-block HTML back in.
    //
    // Why escape: V4-thinking (and other models) sometimes emit raw HTML
    // tags in their prose — `<a href>...</a>`, `<u>`, etc. — which leak
    // straight into the DOM as real elements when not escaped. The
    // formatContent pipeline only knows fenced blocks, inline code, bold,
    // and italic; everything else used to ride through verbatim. Escaping
    // the prose locks the model out of injecting arbitrary HTML.
    const renderedBlocks: string[] = [];
    const PLACEHOLDER_OPEN = '';
    const PLACEHOLDER_CLOSE = '';
    let withPlaceholders = content;

    // Replace from last to first to preserve string indices
    for (let bi = blocks.length - 1; bi >= 0; bi--) {
      const block = blocks[bi];
      let language = block.language || 'text';
      const code = block.content;

      // Infer language from # File: header when fence language is generic (bash, text, plaintext)
      if (['bash', 'text', 'plaintext', 'sh'].includes(language.toLowerCase())) {
        const fileMatch = code.match(/^#\s*File:\s*(\S+)/m);
        if (fileMatch) {
          const ext = fileMatch[1].split('.').pop()?.toLowerCase();
          const extMap: Record<string, string> = {
            ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
            json: 'json', md: 'markdown', py: 'python', rs: 'rust', go: 'go',
            java: 'java', rb: 'ruby', css: 'css', html: 'html', yml: 'yaml', yaml: 'yaml',
            sh: 'bash', xml: 'xml', sql: 'sql', c: 'c', cpp: 'cpp', cs: 'csharp',
            swift: 'swift', kt: 'kotlin', php: 'php', r: 'r', toml: 'toml'
          };
          if (ext && extMap[ext]) {
            language = extMap[ext];
          }
        }
      }
      const highlightedCode = highlightCode(code.trimEnd(), language);
      const expandedClass = startExpanded ? ' expanded' : '';

      const firstLine = code.trim().split('\n')[0] || '';
      const preview = firstLine.length > 60 ? firstLine.substring(0, 60) + '...' : firstLine;
      const escapedPreview = this.escapeHtml(preview);

      const html = `<div class="code-block entering${expandedClass}" data-lang="${language}" data-edit-mode="${this._editMode}"><div class="code-header"><span class="code-toggle">▶</span><span class="code-lang">${language}</span><span class="code-preview">${escapedPreview}</span><div class="code-actions"><button class="code-action-btn diff-btn">Diff</button><button class="code-action-btn apply-btn">Apply</button><button class="code-action-btn copy-btn">Copy</button></div></div><div class="code-body"><pre><code class="language-${language}">${highlightedCode}</code></pre></div></div>`;
      renderedBlocks[bi] = html;
      // Surround the placeholder with blank lines so markdown-it puts it
      // in its own `<p>` rather than mid-paragraph. Otherwise we end up
      // with `<p>...prose...{placeholder}...</p>` and inserting a block-
      // level <div> there produces invalid (browser-corrected) HTML.
      withPlaceholders =
        withPlaceholders.substring(0, block.startIndex) +
        `\n\n${PLACEHOLDER_OPEN}${bi}${PLACEHOLDER_CLOSE}\n\n` +
        withPlaceholders.substring(block.endIndex);
    }

    // Always strip any trailing unclosed fence from the prose before it
    // hits markdown-it. The unified activity line already signals
    // "Writing X..." / "Creating X..." / "Generating code..." at the turn
    // level — we don't render an inline placeholder in the text segment
    // anymore. Stripping here prevents raw backticks + partial content
    // from leaking as a malformed inline fence when the fence is mid-stream
    // or when a turn aborts before the fence closes.
    withPlaceholders = withPlaceholders.replace(/```\w*(?:\n[\s\S]*)?$/, '');

    // Collapse 3+ consecutive newlines to 2 (preserves CommonMark paragraph
    // breaks but avoids huge gaps from streaming chunk boundaries).
    withPlaceholders = withPlaceholders.replace(/\n{3,}/g, '\n\n');

    // Render the prose through markdown-it. Tables, headings, lists,
    // blockquotes, autolinks, nested bold/italic all handled. HTML escape
    // is built in via `html: false`. Fenced code is already pre-extracted
    // into placeholders that markdown-it treats as plain text.
    let result = markdown.render(withPlaceholders);

    // Unwrap placeholder paragraphs first — when markdown-it sees a
    // placeholder on its own line (we surrounded it with `\n\n` above) it
    // emits `<p>{placeholder}</p>`. Strip the wrapping <p> so the code-
    // block <div> doesn't end up nested inside an invalid <p>. Function
    // replacer avoids `$&` / `$1` interpretation when generated HTML
    // contains `$` characters.
    result = result.replace(
      new RegExp(`<p>${PLACEHOLDER_OPEN}(\\d+)${PLACEHOLDER_CLOSE}</p>\\s*`, 'g'),
      (_match, idx) => renderedBlocks[Number(idx)] ?? ''
    );
    // Fallback for any placeholder that didn't get wrapped (e.g. mid-line
    // — shouldn't happen given the surrounding `\n\n`, but safety net).
    result = result.replace(
      new RegExp(`${PLACEHOLDER_OPEN}(\\d+)${PLACEHOLDER_CLOSE}`, 'g'),
      (_match, idx) => renderedBlocks[Number(idx)] ?? ''
    );

    // Trim leading/trailing whitespace from the rendered output.
    return result.trim();
  }

  /** Pre-built HTML for the code-generating placeholder (static, cached once) */
  // ============================================
  // Fork Methods
  // ============================================

  /**
   * Update the event sequence number (called after live turn save).
   * Injects fork button into the rendered divider if not already present.
   */
  updateSequence(sequence: number): void {
    this._sequence = sequence;
    // Find the rendered divider, inject button if missing
    // containers is a Map<string, ShadowContainer> — iterate values
    for (const [containerId, container] of this.containers) {
      const divider = container.content.querySelector('.message-divider');
      if (divider && !divider.querySelector('.fork-btn')) {
        const btn = document.createElement('button');
        btn.className = 'fork-btn';
        btn.dataset.sequence = String(sequence);
        btn.title = 'Fork from here';
        btn.textContent = '\u{1F374}';
        divider.appendChild(btn);
        this.setupForkHandlers(containerId);
        break;
      }
    }
  }

  private setupForkHandlers(containerId: string): void {
    this.delegateInContainer(containerId, 'click', '.fork-btn', (e, btn) => {
      e.stopPropagation();
      if (this.isGlobalStreaming()) return;
      const seq = parseInt(btn.getAttribute('data-sequence') || '0', 10);
      if (seq > 0) this.showForkPopup(btn as HTMLElement, seq);
    });
  }

  private showForkPopup(anchor: HTMLElement, sequence: number): void {
    // Remove existing popup
    document.querySelector('.fork-popup')?.remove();

    const popup = document.createElement('div');
    popup.className = 'fork-popup';
    popup.innerHTML = `<div class="fork-popup-item"><span class="fork-popup-icon">\u{1F374}</span> Fork here</div>`;

    // Position below the button
    const rect = anchor.getBoundingClientRect();
    popup.style.position = 'fixed';
    popup.style.top = `${rect.bottom + 4}px`;
    popup.style.left = `${rect.left}px`;
    document.body.appendChild(popup);

    // "Fork here" click
    popup.querySelector('.fork-popup-item')!.addEventListener('click', () => {
      popup.remove();
      if (this._postMessage) {
        this._postMessage({ type: 'forkSession', atSequence: sequence });
      }
    });

    // Close on outside click / Escape
    const close = () => {
      popup.remove();
      document.removeEventListener('click', close, true);
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') close();
    };
    setTimeout(() => {
      document.addEventListener('click', close, true);
      document.addEventListener('keydown', onKey);
    }, 0);
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  // ============================================
  // Lifecycle
  // ============================================

  destroy(): void {
    this.reset();
    super.destroy();
  }
}
