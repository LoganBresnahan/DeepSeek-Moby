/**
 * ImagePreviewModalActor
 *
 * Enlarges an attached image on click. The bytes come straight off the
 * clicked <img> — the stored 512px archive rendition (ADR 0014) is the
 * largest copy that exists, so no fetch and no extension round-trip.
 *
 * Publications:
 * - imagePreview.modal.visible: boolean
 *
 * Subscriptions:
 * - imagePreview.request: ImagePreviewRequest (opens with that image)
 * - imagePreview.modal.open: boolean (base-class open/close)
 */

import { ModalShadowActor, ModalConfig } from '../../state/ModalShadowActor';
import { EventStateManager } from '../../state/EventStateManager';
import type { VSCodeAPI } from '../../state/types';
import { imagePreviewShadowStyles } from './shadowStyles';

export interface ImagePreviewRequest {
  /** Must be an image data URL — the thumb's own src. */
  dataUrl: string;
  name: string;
  width?: number;
  height?: number;
  /** Monotonic per sender so two clicks on the same image are two requests. */
  seq: number;
}

export class ImagePreviewModalActor extends ModalShadowActor {
  private _image: ImagePreviewRequest | null = null;

  constructor(manager: EventStateManager, element: HTMLElement, vscode: VSCodeAPI) {
    const config: ModalConfig = {
      manager,
      element,
      vscode,
      title: 'Image',
      titleIcon: '\u{1F5BC}',
      maxWidth: 'none',
      maxHeight: '90vh',
      publications: {},
      subscriptions: {
        'imagePreview.request': (value: unknown) => this.handleRequest(value)
      },
      additionalStyles: imagePreviewShadowStyles,
      openRequestKey: 'imagePreview.modal.open',
      visibleStateKey: 'imagePreview.modal.visible',
    };
    super(config);
  }

  private handleRequest(value: unknown): void {
    const req = value as Partial<ImagePreviewRequest> | null;
    // Only an image data URL is ever rendered — a stray value can't become
    // a request to an arbitrary URL from inside the webview.
    if (!req || typeof req.dataUrl !== 'string' || !req.dataUrl.startsWith('data:image/')) return;
    this._image = {
      dataUrl: req.dataUrl,
      name: typeof req.name === 'string' && req.name ? req.name : 'image',
      width: typeof req.width === 'number' ? req.width : undefined,
      height: typeof req.height === 'number' ? req.height : undefined,
      seq: typeof req.seq === 'number' ? req.seq : 0,
    };
    const title = this.query<HTMLElement>('.modal-title span:last-child');
    if (title) title.textContent = this._image.name;
    this.updateBodyContent(this.renderModalContent());
    this.open();
  }

  protected renderModalContent(): string {
    if (!this._image) return '';
    const { dataUrl, name, width, height } = this._image;
    const dims = width && height ? `<span class="image-preview-dims">${width}×${height}</span>` : '';
    return `
      <div class="image-preview">
        <img class="image-preview-img" src="${this.escapeAttr(dataUrl)}" alt="${this.escapeAttr(name)}">
      </div>
      <div class="image-preview-caption"><span>${this.escapeHtml(name)}</span>${dims}</div>
    `;
  }

  protected setupModalEvents(): void {
    // Base class handles close button, backdrop, and Escape.
  }

  protected onClose(): void {
    // Drop the data URL so a closed modal isn't holding a base64 copy.
    this._image = null;
    this.updateBodyContent('');
  }

  /** Current image, for tests and the inspector. */
  get currentImage(): ImagePreviewRequest | null {
    return this._image;
  }

  private escapeAttr(value: string): string {
    return this.escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
}
