// screenshots go to the model as jpeg with the longest edge capped, which is
// where most of the token saving on an image request comes from.

/** the cap the vision providers stop gaining detail past. */
export const MAX_EDGE = 1568;
export const JPEG_QUALITY = 0.82;

export interface Size {
  width: number;
  height: number;
}

/** the size an image should be resampled to; unchanged when already small. */
export function fitWithin(size: Size, maxEdge = MAX_EDGE): Size {
  const longest = Math.max(size.width, size.height);
  if (longest <= maxEdge || longest === 0) {
    return { width: Math.round(size.width), height: Math.round(size.height) };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  };
}

/** splits `data:image/png;base64,iVBOR…` into its media type and payload. */
export function parseDataUrl(dataUrl: string): { mediaType: string; base64: string } | null {
  const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl.trim());
  if (!match) return null;
  const mediaType = match[1]!;
  const body = match[3]!;
  return { mediaType, base64: match[2] ? body : btoa(decodeURIComponent(body)) };
}

export function toDataUrl(mediaType: string, base64: string): string {
  return `data:${mediaType};base64,${base64}`;
}

/** rough byte count of a base64 payload, for the "how big is this" readout. */
export function base64Bytes(base64: string): number {
  const body = base64.replace(/=+$/, '');
  return Math.floor((body.length * 3) / 4);
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) return null;
  const binary = atob(parsed.base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: parsed.mediaType });
}

/**
 * crops a captured visible tab screenshot to a client-coordinate region and
 * downscales to jpeg. works in both the ui document and mv3 service worker.
 */
export async function cropAndDownscale(
  dataUrl: string,
  rect: { x: number; y: number; width: number; height: number; viewportWidth: number; viewportHeight: number },
  maxEdge = MAX_EDGE,
): Promise<string> {
  const blob = dataUrlToBlob(dataUrl) ?? (await (await fetch(dataUrl)).blob());
  const bitmap = await createImageBitmap(blob);
  try {
    const scaleX = rect.viewportWidth > 0 ? bitmap.width / rect.viewportWidth : 1;
    const scaleY = rect.viewportHeight > 0 ? bitmap.height / rect.viewportHeight : 1;

    const sx = Math.max(0, Math.min(bitmap.width - 1, Math.round(rect.x * scaleX)));
    const sy = Math.max(0, Math.min(bitmap.height - 1, Math.round(rect.y * scaleY)));
    const sw = Math.max(1, Math.min(bitmap.width - sx, Math.round(rect.width * scaleX)));
    const sh = Math.max(1, Math.min(bitmap.height - sy, Math.round(rect.height * scaleY)));

    const target = fitWithin({ width: sw, height: sh }, maxEdge);
    if (typeof document === 'undefined' && typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(target.width, target.height);
      const context = canvas.getContext('2d');
      if (!context) return dataUrl;
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, sx, sy, sw, sh, 0, 0, target.width, target.height);
      const jpegBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
      return toDataUrl('image/jpeg', await blobToBase64(jpegBlob));
    }
    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    const context = canvas.getContext('2d');
    if (!context) return dataUrl;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, sx, sy, sw, sh, 0, 0, target.width, target.height);
    return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  } finally {
    bitmap.close();
  }
}

/**
 * downscales a captured tab to jpeg. works in both the ui document (HTMLCanvas)
 * and the mv3 service worker (OffscreenCanvas) for headless autofill.
 */
export async function downscale(dataUrl: string, maxEdge = MAX_EDGE): Promise<string> {
  const blob = dataUrlToBlob(dataUrl) ?? (await (await fetch(dataUrl)).blob());
  const bitmap = await createImageBitmap(blob);
  try {
    const target = fitWithin({ width: bitmap.width, height: bitmap.height }, maxEdge);
    if (typeof document === 'undefined' && typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(target.width, target.height);
      const context = canvas.getContext('2d');
      if (!context) return dataUrl;
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, target.width, target.height);
      const jpegBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
      return toDataUrl('image/jpeg', await blobToBase64(jpegBlob));
    }
    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    const context = canvas.getContext('2d');
    if (!context) return dataUrl;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, target.width, target.height);
    return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  } finally {
    bitmap.close();
  }
}
