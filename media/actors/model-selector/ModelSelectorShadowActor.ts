/**
 * ModelSelectorShadowActor
 *
 * Shadow DOM actor for the model selection dropdown.
 * Allows users to switch between models and adjust parameters
 * like temperature, tool iterations, and max tokens.
 *
 * Publications:
 * - model.popup.visible: boolean - whether the popup is open
 * - model.selected: string - currently selected model
 * - model.temperature: number - temperature setting
 * - model.toolLimit: number - tool iteration limit
 * - model.shellIterations: number - shell iteration limit (R1)
 * - model.maxTokens: number - max output tokens
 *
 * Subscriptions:
 * - model.popup.open: boolean - request to open/close popup
 * - model.current: string - current model from extension
 * - model.settings: ModelSettings - settings from extension
 */

import { PopupShadowActor, PopupConfig } from '../../state/PopupShadowActor';
import { EventStateManager } from '../../state/EventStateManager';
import type { VSCodeAPI } from '../../state/types';
import { modelSelectorShadowStyles } from './shadowStyles';

// ============================================
// Types
// ============================================

export interface ModelOption {
  id: string;
  name: string;
  description: string;
  maxTokens: number;
  /** The model's default output size, distinct from `maxTokens` (the API
   *  ceiling / slider bound). A fresh selection uses this. */
  defaultMaxTokens?: number;
  /** Level names this model declares, in display order. One pill each —
   *  so the row can never offer a level the model doesn't have. Absent or
   *  empty = no Effort row. */
  thinkingLevels?: string[];
  /** Whether the model declares an off-knob. Gates the Thinking row: a model
   *  that always reasons (Kimi K3) must not render an Off pill it can't honour. */
  canDisableThinking?: boolean;
  /** Serves subagent roles only (the vision model). Never a main-model choice. */
  subagentOnly?: boolean;
  /** Effective state, resolved extension-side by the same code the request
   *  path uses — never recomputed here, or the two would drift. */
  thinking?: 'on' | 'off';
  thinkingLevel?: string;
}

export interface ModelSettings {
  model: string;
  temperature: number;
  toolLimit: number;
  shellIterations: number;
  fileEditLoops: number;
  maxTokens: number;
}

export type ModelChangeHandler = (model: string) => void;
export type SettingsChangeHandler = (settings: Partial<ModelSettings>) => void;

// ============================================
// Default Models
// ============================================

// Fallback only — replaced by `modelListUpdated` as soon as the extension
// answers. Kept in sync with the registry by the command-parity check.
const DEFAULT_MODELS: ModelOption[] = [
  { id: 'deepseek-v4-pro-thinking', name: 'DeepSeek V4 Pro', description: 'Highest-quality reasoning', maxTokens: 384000, thinkingLevels: ['high', 'max'], canDisableThinking: true, thinking: 'on', thinkingLevel: 'max' },
  { id: 'deepseek-v4-flash-thinking', name: 'DeepSeek V4 Flash', description: 'Fast reasoning', maxTokens: 384000, thinkingLevels: ['high', 'max'], canDisableThinking: true, thinking: 'on', thinkingLevel: 'high' }
];

// ============================================
// ModelSelectorShadowActor
// ============================================

export class ModelSelectorShadowActor extends PopupShadowActor {
  private _models: ModelOption[] = DEFAULT_MODELS;
  private _selectedModel = 'deepseek-v4-pro-thinking';
  private _temperature = 0.7;
  private _toolLimit = 100;
  private _shellIterations = 100;
  private _fileEditLoops = 100;
  private _maxTokens = 65536;
  private _streaming = false;

  // Per-model maxTokens storage — each model remembers its own setting
  private _perModelMaxTokens: Map<string, number> = new Map([
    ['deepseek-v4-pro-thinking', 65536],
    ['deepseek-v4-flash-thinking', 65536]
  ]);

  private _onModelChange: ModelChangeHandler | null = null;
  private _onSettingsChange: SettingsChangeHandler | null = null;

  constructor(manager: EventStateManager, element: HTMLElement, vscode: VSCodeAPI) {
    const config: PopupConfig = {
      manager,
      element,
      vscode,
      position: 'bottom-right',
      width: '300px',
      publications: {
        'model.selected': () => this._selectedModel,
        'model.temperature': () => this._temperature,
        'model.toolLimit': () => this._toolLimit,
        'model.shellIterations': () => this._shellIterations,
        'model.fileEditLoops': () => this._fileEditLoops,
        'model.maxTokens': () => this._maxTokens
      },
      subscriptions: {
        'model.current': (value: unknown) => this.handleModelChange(value as string),
        'model.settings': (value: unknown) => this.handleSettingsUpdate(value as ModelSettings),
        'model.list': (value: unknown) => {
          // Extension sends the full registered-model list (built-ins + custom)
          // on webview load and after moby.customModels changes.
          if (Array.isArray(value)) this.setModels(value as ModelOption[]);
        },
        'streaming.active': (value: unknown) => this.handleStreamingChange(value as boolean)
      },
      additionalStyles: modelSelectorShadowStyles,
      openRequestKey: 'model.popup.open',
      visibleStateKey: 'model.popup.visible'
    };

    super(config);

    // Re-render now that instance properties are initialized
    // (base class renders during construction when properties are undefined)
    this.updateBodyContent(this.renderPopupContent());
  }

  // ============================================
  // Streaming Guard
  // ============================================

  private handleStreamingChange(streaming: boolean): void {
    this._streaming = streaming;
    if (streaming && this._visible) {
      this.close();
    }
    // Disable/enable the trigger button (sibling of our host element)
    const modelBtn = this.element.parentElement?.querySelector<HTMLButtonElement>('#modelBtn');
    if (modelBtn) {
      modelBtn.disabled = streaming;
      modelBtn.style.opacity = streaming ? '0.4' : '';
      modelBtn.style.pointerEvents = streaming ? 'none' : '';
    }
  }

  override open(): void {
    if (this._streaming) return;
    super.open();
  }

  // ============================================
  // Abstract Method Implementations
  // ============================================

  protected renderPopupContent(): string {
    // Defensive checks: properties may be undefined during base class construction
    const models = this._models || [];
    const temperature = this._temperature ?? 0.7;
    const toolLimit = this._toolLimit ?? 100;
    const shellIterations = this._shellIterations ?? 100;
    const fileEditLoops = this._fileEditLoops ?? 100;
    const maxTokens = this._maxTokens ?? 8192;
    const isReasoner = (this._selectedModel || 'deepseek-v4-pro-thinking') === 'deepseek-reasoner';

    // Use the selected model's max tokens as the slider maximum
    const modelMaxTokens = this.getSelectedModelMaxTokens();

    return `
      ${models.map(model => this.renderModelOption(model)).join('')}
      <div class="model-add-custom-row">
        <button class="model-add-custom-btn" data-action="addCustomModel">+ Add custom model…</button>
      </div>
      <div class="model-dropdown-divider"></div>
      ${!isReasoner ? this.renderParameterControl('temperature', 'Temperature', temperature.toString(), 0, 2, 0.1, 'Controls randomness. 0 = deterministic, 2 = very creative') : ''}
      ${isReasoner
        ? this.renderParameterControl('shellIterations', 'Shell Iterations', this.formatIterations(shellIterations), 1, 100, 1, 'Limits R1 shell command loops')
        : this.renderParameterControl('toolLimit', 'Tool Iterations', this.formatIterations(toolLimit), 5, 100, 5, 'Limits tool calling loops')}
      ${isReasoner
        ? this.renderParameterControl('fileEditLoops', 'File Edit Loops', this.formatIterations(fileEditLoops), 1, 100, 1, 'Allows R1 to keep working after producing file edits (e.g., to run install/build commands)')
        : ''}
      <div class="model-dropdown-divider"></div>
      ${this.renderParameterControl('maxTokens', 'Max Output Tokens', this.formatTokens(maxTokens), 256, modelMaxTokens, 256, this.getTokenHint())}
    `;
  }

  private renderModelOption(model: ModelOption): string {
    const selectedModel = this._selectedModel || 'deepseek-v4-pro-thinking';
    const isSelected = model.id === selectedModel;
    // Reasoning-effort sub-control: only on the active model AND only when
    // the model is thinking-capable (registry default present). Inactive
    // models hide the control to keep the dropdown compact.
    return `
      <div class="model-option ${isSelected ? 'selected' : ''}" data-model="${this.escapeHtml(model.id)}">
        <span class="model-option-name">${this.escapeHtml(model.name)}</span>
        <span class="model-option-desc">${this.escapeHtml(model.description)}</span>
      </div>
      ${isSelected ? this.renderThinkingControls(model) : ''}
    `;
  }

  /**
   * Thinking controls for the active model. Every pill is rendered FROM a
   * declaration: the Off row only when the model declares an off-knob, one
   * effort pill per declared level. A control therefore cannot exist without
   * params behind it — which is the bug the old `reasoningEffortDefault` gate
   * had, where a custom model rendered a High/Max row that reached no wire.
   *
   * Only the active model shows these, to keep the dropdown compact.
   */
  private renderThinkingControls(model: ModelOption): string {
    const levels = model.thinkingLevels ?? [];
    if (!model.canDisableThinking && levels.length === 0) return '';

    const isOff = model.thinking === 'off';
    const modelAttr = this.escapeHtml(model.id);

    const thinkingRow = model.canDisableThinking
      ? `
      <div class="thinking-control" data-model="${modelAttr}">
        <span class="thinking-control-label">Thinking:</span>
        <button class="thinking-pill ${isOff ? '' : 'active'}" data-action="setThinking" data-thinking="on">On</button>
        <button class="thinking-pill ${isOff ? 'active' : ''}" data-action="setThinking" data-thinking="off">Off</button>
      </div>`
      : '';

    // Dimmed rather than hidden when thinking is off: the level is remembered
    // and comes back on re-enable, so hiding it would read as "lost".
    const levelRow = levels.length > 0
      ? `
      <div class="thinking-control ${isOff ? 'disabled' : ''}" data-model="${modelAttr}">
        <span class="thinking-control-label">Effort:</span>
        ${levels.map(level => `
        <button class="thinking-pill ${!isOff && model.thinkingLevel === level ? 'active' : ''}"
                data-action="setThinkingLevel" data-level="${this.escapeHtml(level)}"
                ${isOff ? 'disabled' : ''}>${this.escapeHtml(this.formatLevelLabel(level))}</button>`).join('')}
      </div>`
      : '';

    return thinkingRow + levelRow;
  }

  /** Levels are provider-declared strings (`low`, `max`, a custom `medium`),
   *  so the label is derived, never mapped from a fixed list. */
  private formatLevelLabel(level: string): string {
    return level.charAt(0).toUpperCase() + level.slice(1);
  }

  private renderParameterControl(
    id: string,
    label: string,
    value: string,
    min: number,
    max: number,
    step: number,
    hint: string
  ): string {
    const currentValue = this.getParameterValue(id);
    return `
      <div class="parameter-control">
        <div class="parameter-label">
          <span>${this.escapeHtml(label)}</span>
          <span class="parameter-value" data-value="${id}">${value}</span>
        </div>
        <input
          type="range"
          class="parameter-slider"
          data-param="${id}"
          min="${min}"
          max="${max}"
          step="${step}"
          value="${currentValue}"
        />
        <div class="parameter-hint">${this.escapeHtml(hint)}</div>
      </div>
    `;
  }

  private getParameterValue(id: string): number {
    switch (id) {
      case 'temperature': return this._temperature ?? 0.7;
      case 'toolLimit': return this._toolLimit ?? 100;
      case 'shellIterations': return this._shellIterations ?? 100;
      case 'fileEditLoops': return this._fileEditLoops ?? 100;
      case 'maxTokens': return this._maxTokens ?? 8192;
      default: return 0;
    }
  }

  protected setupPopupEvents(): void {
    // Model option click (via delegation)
    this.delegate('click', '.model-option', (e, element) => {
      const modelId = element.getAttribute('data-model');
      if (modelId && modelId !== this._selectedModel) {
        this.selectModel(modelId);
      }
    });

    // "+ Add custom model..." link: dispatches to the quickPick command
    // so users can pick a provider template without editing JSON.
    this.delegate('click', '[data-action="addCustomModel"]', () => {
      this._vscode.postMessage({
        type: 'executeCommand',
        command: 'moby.addCustomModel'
      });
      this.close();
    });

    // Thinking pills — write through to settings.json on the extension side.
    // `resolveThinking` reads the setting fresh on every request, so the change
    // takes effect on the next turn with no local cache to invalidate. We
    // optimistically update the local entry so the pill flips immediately; the
    // canonical `modelListUpdated` arriving after the config-change listener
    // fires will overwrite it (and should match).
    this.delegate('click', '.thinking-pill', (e, element) => {
      e.stopPropagation();
      if (element.hasAttribute('disabled')) return;
      const wrapper = element.closest<HTMLElement>('.thinking-control');
      const modelId = wrapper?.getAttribute('data-model');
      if (!modelId) return;
      const target = this._models.find(m => m.id === modelId);

      const thinking = element.getAttribute('data-thinking') as 'on' | 'off' | null;
      if (thinking) {
        this._vscode.postMessage({ type: 'setThinking', model: modelId, thinking });
        if (target) target.thinking = thinking;
      } else {
        const level = element.getAttribute('data-level');
        if (!level) return;
        this._vscode.postMessage({ type: 'setThinkingLevel', model: modelId, level });
        if (target) target.thinkingLevel = level;
      }
      this.updateBodyContent(this.renderPopupContent());
    });

    // Slider input (via delegation)
    this.delegate('input', '.parameter-slider', (e) => {
      const slider = e.target as HTMLInputElement;
      const param = slider.getAttribute('data-param');
      const value = parseFloat(slider.value);

      if (param) {
        this.updateParameter(param, value);
      }
    });
  }

  // ============================================
  // Subscription Handlers
  // ============================================

  private handleModelChange(model: string): void {
    if (model && model !== this._selectedModel) {
      this._selectedModel = model;
      // Re-render popup content (works whether popup is open or closed)
      this.updateBodyContent(this.renderPopupContent());
      this.publish({ 'model.selected': model });
    }
  }

  private handleSettingsUpdate(settings: ModelSettings): void {
    if (!settings) return;

    let changed = false;

    if (settings.model && settings.model !== this._selectedModel) {
      this._selectedModel = settings.model;
      changed = true;
    }

    if (typeof settings.temperature === 'number' && settings.temperature !== this._temperature) {
      this._temperature = settings.temperature;
      changed = true;
    }

    if (typeof settings.toolLimit === 'number' && settings.toolLimit !== this._toolLimit) {
      this._toolLimit = settings.toolLimit;
      changed = true;
    }

    if (typeof settings.shellIterations === 'number' && settings.shellIterations !== this._shellIterations) {
      this._shellIterations = settings.shellIterations;
      changed = true;
    }

    if (typeof settings.fileEditLoops === 'number' && settings.fileEditLoops !== this._fileEditLoops) {
      this._fileEditLoops = settings.fileEditLoops;
      changed = true;
    }

    if (typeof settings.maxTokens === 'number' && settings.maxTokens !== this._maxTokens) {
      this._maxTokens = settings.maxTokens;
      this._perModelMaxTokens.set(this._selectedModel, settings.maxTokens);
      changed = true;
    }

    if (changed) {
      this.updateBodyContent(this.renderPopupContent());
    }
  }

  // ============================================
  // Model & Parameter Updates
  // ============================================

  private selectModel(modelId: string): void {
    // Save current model's maxTokens before switching
    this._perModelMaxTokens.set(this._selectedModel, this._maxTokens);

    this._selectedModel = modelId;

    // Restore the target model's maxTokens (or clamp to its limit). With no
    // saved value this used to fall back to the slider's UPPER BOUND, which is
    // the API's ceiling, not a sane default — on a model whose ceiling equals
    // its context window (Kimi K3: both 1,048,576) that left zero budget for
    // the conversation and every message was dropped. Default to the model's
    // own default instead; the cap stays the slider's max.
    const newModelMaxTokens = this.getSelectedModelMaxTokens();
    const savedTokens = this._perModelMaxTokens.get(modelId);
    this._maxTokens = savedTokens !== undefined
      ? Math.min(savedTokens, newModelMaxTokens)
      : Math.min(this.getSelectedModelDefaultMaxTokens(), newModelMaxTokens);

    // Notify extension of the restored value
    this._vscode.postMessage({ type: 'setMaxTokens', maxTokens: this._maxTokens, model: this._selectedModel });
    this.publish({ 'model.maxTokens': this._maxTokens });

    // Re-render to update slider max and hint
    this.updateBodyContent(this.renderPopupContent());

    // Notify handlers
    if (this._onModelChange) {
      this._onModelChange(modelId);
    }

    // Send to extension
    this._vscode.postMessage({ type: 'selectModel', model: modelId });

    // Publish state
    this.publish({ 'model.selected': modelId });
  }

  private updateParameter(param: string, value: number): void {
    const valueEl = this.query<HTMLElement>(`[data-value="${param}"]`);

    switch (param) {
      case 'temperature':
        this._temperature = value;
        if (valueEl) valueEl.textContent = value.toString();
        this._vscode.postMessage({ type: 'setTemperature', temperature: value });
        this.publish({ 'model.temperature': value });
        break;

      case 'toolLimit':
        this._toolLimit = value;
        if (valueEl) valueEl.textContent = this.formatIterations(value);
        this._vscode.postMessage({ type: 'setToolLimit', toolLimit: value });
        this.publish({ 'model.toolLimit': value });
        break;

      case 'shellIterations':
        this._shellIterations = value;
        if (valueEl) valueEl.textContent = this.formatIterations(value);
        this._vscode.postMessage({ type: 'setShellIterations', shellIterations: value });
        this.publish({ 'model.shellIterations': value });
        break;

      case 'fileEditLoops':
        this._fileEditLoops = value;
        if (valueEl) valueEl.textContent = this.formatIterations(value);
        this._vscode.postMessage({ type: 'setFileEditLoops', fileEditLoops: value });
        this.publish({ 'model.fileEditLoops': value });
        break;

      case 'maxTokens':
        this._maxTokens = value;
        this._perModelMaxTokens.set(this._selectedModel, value);
        if (valueEl) valueEl.textContent = this.formatTokens(value);
        this._vscode.postMessage({ type: 'setMaxTokens', maxTokens: value, model: this._selectedModel });
        this.publish({ 'model.maxTokens': value });
        break;
    }

    // Notify handler
    if (this._onSettingsChange) {
      this._onSettingsChange({ [param]: value });
    }
  }

  // ============================================
  // Utilities
  // ============================================

  private formatTokens(value: number): string {
    return value >= 1000 ? `${(value / 1000).toFixed(1)}K` : value.toString();
  }

  private formatIterations(value: number): string {
    return value >= 100 ? 'No Limit' : value.toString();
  }

  private getTokenHint(): string {
    const selectedModel = this._selectedModel || 'deepseek-v4-pro-thinking';
    return `Maximum tokens in response. ${selectedModel === 'deepseek-reasoner' ? 'Reasoner: 64K' : 'V4: up to 384K'}`;
  }

  /**
   * Get the max tokens limit for the currently selected model.
   */
  private getSelectedModelMaxTokens(): number {
    const models = this._models || [];
    const selectedModel = this._selectedModel || 'deepseek-v4-pro-thinking';
    const model = models.find(m => m.id === selectedModel);
    return model?.maxTokens ?? 8192;
  }

  /** The model's own default output size — what a fresh selection should get.
   *  Distinct from {@link getSelectedModelMaxTokens}, which is the API ceiling
   *  and only ever the slider's upper bound. */
  private getSelectedModelDefaultMaxTokens(): number {
    const models = this._models || [];
    const selectedModel = this._selectedModel || 'deepseek-v4-pro-thinking';
    const model = models.find(m => m.id === selectedModel);
    return model?.defaultMaxTokens ?? model?.maxTokens ?? 8192;
  }

  // ============================================
  // Public API
  // ============================================

  /**
   * Set handler for model changes.
   */
  onModelChange(handler: ModelChangeHandler): void {
    this._onModelChange = handler;
  }

  /**
   * Set handler for settings changes.
   */
  onSettingsChange(handler: SettingsChangeHandler): void {
    this._onSettingsChange = handler;
  }

  /**
   * Get current model.
   */
  getSelectedModel(): string {
    return this._selectedModel;
  }

  /**
   * Get current settings.
   */
  getSettings(): ModelSettings {
    return {
      model: this._selectedModel,
      temperature: this._temperature,
      toolLimit: this._toolLimit,
      shellIterations: this._shellIterations,
      fileEditLoops: this._fileEditLoops,
      maxTokens: this._maxTokens
    };
  }

  /**
   * Set models list.
   */
  setModels(models: ModelOption[]): void {
    // `model.list` carries every registered model because the settings
    // popup's vision picker reads the same channel; only main-selectable
    // entries belong in this popup.
    this._models = models.filter(m => !m.subagentOnly);
    this.updateBodyContent(this.renderPopupContent());
  }
}
