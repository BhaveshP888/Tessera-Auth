import { MAX_EMBEDDED_IMAGE_DATA_URI_LENGTH } from '@tessera/schemas';
import { isSafeEmbeddedImageDataUri } from '@tessera/core';

export interface CompressedImageResult {
  dataUri: string;
  mimeType: string;
  width: number;
  height: number;
  approxBytes: number;
}

const TARGET_MAX_URI_LENGTH = 360_000;
const ALLOWED_PASSTHROUGH_TYPES = new Set(['image/webp', 'image/jpeg', 'image/png', 'image/gif']);

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Failed to read image data'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Unsupported or corrupted image format'));
    img.src = dataUrl;
  });
}

function estimateBytesFromDataUri(dataUri: string): number {
  const commaIdx = dataUri.indexOf(',');
  const b64Len = commaIdx >= 0 ? dataUri.length - commaIdx - 1 : dataUri.length;
  return Math.floor((b64Len * 3) / 4);
}

/**
 * Compresses a pasted, dropped, or uploaded image strictly on-device so it fits
 * safely inside an E2EE SyncDelta without requiring external object storage.
 */
export async function compressImageForE2ee(file: Blob): Promise<CompressedImageResult> {
  const rawType = (file.type || '').toLowerCase();
  if (!rawType.startsWith('image/')) {
    throw new Error('Please paste or select an image file.');
  }
  if (rawType === 'image/svg+xml') {
    throw new Error('SVG files are not embedded directly for security. Use a PNG, JPG, WebP, or GIF.');
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const safePassthrough =
    ALLOWED_PASSTHROUGH_TYPES.has(rawType) &&
    rawDataUrl.length <= TARGET_MAX_URI_LENGTH &&
    isSafeEmbeddedImageDataUri(rawDataUrl);

  const img = await loadImageElement(rawDataUrl);
  const naturalWidth = img.naturalWidth || img.width;
  const naturalHeight = img.naturalHeight || img.height;

  // Keep small raster files (including animated GIFs) verbatim when already compact.
  if (safePassthrough) {
    return {
      dataUri: safePassthrough,
      mimeType: rawType,
      width: naturalWidth,
      height: naturalHeight,
      approxBytes: estimateBytesFromDataUri(safePassthrough),
    };
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas compression is unavailable in this browser.');
  }

  const maxDims = [1600, 1280, 960, 720, 560];
  const qualities = [0.84, 0.72, 0.6, 0.48];
  const mimeCandidates = ['image/webp', 'image/jpeg'];

  for (const maxDim of maxDims) {
    const scale = Math.min(1, maxDim / Math.max(naturalWidth || 1, naturalHeight || 1));
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    canvas.width = width;
    canvas.height = height;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    for (const mime of mimeCandidates) {
      for (const quality of qualities) {
        const candidate = canvas.toDataURL(mime, quality);
        const safe = isSafeEmbeddedImageDataUri(candidate);
        if (safe && safe.length <= MAX_EMBEDDED_IMAGE_DATA_URI_LENGTH && safe.length <= TARGET_MAX_URI_LENGTH) {
          return {
            dataUri: safe,
            mimeType: mime,
            width,
            height,
            approxBytes: estimateBytesFromDataUri(safe),
          };
        }
      }
    }
  }

  throw new Error('Image is too large to embed safely in E2EE sync. Try a smaller image or link its URL.');
}
