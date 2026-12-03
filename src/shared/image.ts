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

/**
 * downscales a captured tab to jpeg. runs in the ui document, where there is a
 * dom; the service worker hands over the raw capture data url.
 */
export async function downscale(dataUrl: string, maxEdge = MAX_EDGE): Promise<string> {
  const blob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const target = fitWithin({ width: bitmap.width, height: bitmap.height }, maxEdge);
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
