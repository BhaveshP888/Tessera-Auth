import { MAX_AVATAR_DATA_URI_LENGTH } from '@tessera/schemas';

const AVATAR_SIZE_PX = 128;
const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);

/**
 * Center-crops and resizes an uploaded image to a 128×128 raster WebP (or JPEG fallback)
 * via HTML <canvas>, which automatically strips all EXIF/GPS metadata client-side.
 */
export async function processAvatarImageFile(
  file: File,
): Promise<{ success: true; dataUrl: string } | { success: false; error: string }> {
  if (!ALLOWED_MIME_TYPES.has(file.type.toLowerCase())) {
    return {
      success: false,
      error: 'Please select a PNG, JPEG, WebP, or GIF image (SVG is not allowed).',
    };
  }
  if (file.size === 0 || file.size > MAX_SOURCE_BYTES) {
    return { success: false, error: 'Image file must be smaller than 10 MB.' };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image file.'));
      el.src = objectUrl;
    });

    if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
      return { success: false, error: 'Image dimensions are invalid.' };
    }

    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_SIZE_PX;
    canvas.height = AVATAR_SIZE_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { success: false, error: 'Browser canvas is unavailable.' };
    }

    // Center square crop preserving aspect ratio.
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const sx = (img.naturalWidth - side) / 2;
    const sy = (img.naturalHeight - side) / 2;
    ctx.drawImage(img, sx, sy, side, side, 0, 0, AVATAR_SIZE_PX, AVATAR_SIZE_PX);

    // Prefer WebP; fall back to JPEG at progressive qualities to stay under server cap.
    const attempts: Array<[string, number]> = [
      ['image/webp', 0.84],
      ['image/webp', 0.68],
      ['image/jpeg', 0.8],
      ['image/jpeg', 0.6],
    ];
    for (const [mime, quality] of attempts) {
      const dataUrl = canvas.toDataURL(mime, quality);
      if (dataUrl.startsWith('data:image/') && dataUrl.length <= MAX_AVATAR_DATA_URI_LENGTH) {
        return { success: true, dataUrl };
      }
    }

    return {
      success: false,
      error: 'Compressed avatar is still too large. Please try a simpler image.',
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to process avatar image.',
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function isSafeAvatarDataUrl(url: string | null | undefined): url is string {
  if (!url || typeof url !== 'string' || url.length > MAX_AVATAR_DATA_URI_LENGTH) return false;
  return /^data:image\/(?:webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/.test(url);
}
