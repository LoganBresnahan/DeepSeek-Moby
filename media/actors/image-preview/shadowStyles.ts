/**
 * ImagePreviewModalActor styles.
 *
 * The container shrinks to the image: natural size, capped to the viewport.
 * A 300×200 blob stretched to 90vw reads as broken; contained it reads as
 * small and honest.
 */
export const imagePreviewShadowStyles = `
  .modal-container {
    width: auto;
    min-width: 240px;
  }

  .image-preview {
    display: flex;
    justify-content: center;
    align-items: center;
    padding: 12px;
    background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
  }

  .image-preview-img {
    display: block;
    width: auto;
    height: auto;
    max-width: min(90vw, 1024px);
    max-height: 72vh;
    object-fit: contain;
    border-radius: 4px;
  }

  .image-preview-caption {
    display: flex;
    justify-content: space-between;
    gap: 16px;
    padding: 8px 12px 12px;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
    overflow-wrap: anywhere;
  }

  .image-preview-dims {
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }
`;
