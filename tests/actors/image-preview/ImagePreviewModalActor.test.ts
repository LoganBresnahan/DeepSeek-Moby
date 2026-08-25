/**
 * Tests for ImagePreviewModalActor.
 *
 * The modal opens from an `imagePreview.request` carrying the thumb's own
 * data URL. Pins:
 *   - a request opens the modal with that src, the filename as title +
 *     caption, and dimensions when known
 *   - a repeat request for the same image (new seq) still opens after close
 *   - only image data URLs are honoured — anything else is a no-op
 *   - closing drops the image so no base64 copy lingers in the DOM
 *   - Escape closes
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ImagePreviewModalActor } from '../../../media/actors/image-preview/ImagePreviewModalActor';
import { EventStateManager } from '../../../media/state/EventStateManager';
import { ShadowActor } from '../../../media/state/ShadowActor';

const createMockVSCode = () => ({ postMessage: vi.fn() });
const waitForRegistration = () => new Promise(resolve => queueMicrotask(resolve));
const DATA_URL = 'data:image/webp;base64,UklGRg==';

describe('ImagePreviewModalActor', () => {
  let manager: EventStateManager;
  let element: HTMLElement;
  let actor: ImagePreviewModalActor;

  beforeEach(async () => {
    manager = new EventStateManager({ batchBroadcasts: false });
    element = document.createElement('div');
    document.body.appendChild(element);
    ShadowActor.resetInstanceCount();
    actor = new ImagePreviewModalActor(manager, element, createMockVSCode());
    await waitForRegistration();
  });

  afterEach(() => {
    actor?.destroy();
    document.body.innerHTML = '';
  });

  const backdrop = () => element.shadowRoot?.querySelector('.modal-backdrop');
  const img = () => element.shadowRoot?.querySelector('img.image-preview-img') as HTMLImageElement | null;

  function request(overrides: Record<string, unknown> = {}) {
    manager.publishDirect('imagePreview.request', {
      dataUrl: DATA_URL, name: 'shot.png', width: 512, height: 288, seq: 1, ...overrides
    });
  }

  it('opens with the requested image, filename and dimensions', () => {
    request();

    expect(backdrop()?.classList.contains('visible')).toBe(true);
    expect(img()?.getAttribute('src')).toBe(DATA_URL);
    expect(element.shadowRoot?.querySelector('.modal-title')?.textContent).toContain('shot.png');
    const caption = element.shadowRoot?.querySelector('.image-preview-caption')?.textContent ?? '';
    expect(caption).toContain('shot.png');
    expect(caption).toContain('512×288');
    expect(manager.getState('imagePreview.modal.visible')).toBe(true);
  });

  it('renders the image at natural size — no width/height attributes forcing a stretch', () => {
    request();
    expect(img()?.getAttribute('width')).toBeNull();
    expect(img()?.getAttribute('height')).toBeNull();
  });

  it('omits the dimension badge when dimensions are unknown', () => {
    request({ width: undefined, height: undefined });
    expect(element.shadowRoot?.querySelector('.image-preview-dims')).toBeNull();
    expect(img()?.getAttribute('src')).toBe(DATA_URL);
  });

  it('ignores anything that is not an image data URL', () => {
    request({ dataUrl: 'https://example.test/x.png' });
    expect(backdrop()?.classList.contains('visible')).toBe(false);
    request({ dataUrl: 'javascript:alert(1)' });
    expect(backdrop()?.classList.contains('visible')).toBe(false);
    expect(img()).toBeNull();
  });

  it('closing drops the image, and a repeat request for the same image reopens', () => {
    request({ seq: 1 });
    actor.close();
    expect(backdrop()?.classList.contains('visible')).toBe(false);
    expect(img()).toBeNull();
    expect(actor.currentImage).toBeNull();

    request({ seq: 2 });
    expect(backdrop()?.classList.contains('visible')).toBe(true);
    expect(img()?.getAttribute('src')).toBe(DATA_URL);
  });

  it('a request while open swaps the image without closing', () => {
    request({ seq: 1 });
    request({ seq: 2, name: 'other.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' });
    expect(backdrop()?.classList.contains('visible')).toBe(true);
    expect(img()?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(element.shadowRoot?.querySelector('.modal-title')?.textContent).toContain('other.png');
  });

  it('escapes a filename that carries markup', () => {
    request({ name: '<b>x</b>"y' });
    expect(element.shadowRoot?.querySelector('.image-preview-caption b')).toBeNull();
    expect(img()?.getAttribute('alt')).toBe('<b>x</b>"y');
  });

  it('closes on Escape', () => {
    request();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(backdrop()?.classList.contains('visible')).toBe(false);
  });
});
