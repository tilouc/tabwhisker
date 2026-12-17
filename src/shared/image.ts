// screenshots go to the model as jpeg with the longest edge capped, which is
// where most of the token saving on an image request comes from.

import type { SnapshotField } from './autofill';

/** the cap the vision providers stop gaining detail past. */
export const MAX_EDGE = 1568;
export const JPEG_QUALITY = 0.82;
export const AGENT_SCREENSHOT_MAX_BYTES = 3_000_000;

export type NormalizedImageResult =
  | {
      ok: true;
      dataUrl: string;
      mediaType: 'image/jpeg' | 'image/png';
      base64: string;
      width: number;
      height: number;
      bytes: number;
    }
  | { ok: false; error: string };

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
 * decodes a data URL to a Blob using native C++ fetch() first (avoids a slow
 * JS charCodeAt loop over multi-megabyte screenshots), falling back cleanly.
 */
async function decodeDataUrlBlob(dataUrl: string): Promise<Blob | null> {
  if (typeof fetch === 'function' && dataUrl.startsWith('data:')) {
    try {
      const response = await fetch(dataUrl);
      if (response.ok) return await response.blob();
    } catch {
      // fall back to JS base64 decode below
    }
  }
  return dataUrlToBlob(dataUrl);
}

/** already-compressed JPEG under this base64 length skips redundant canvas re-encoding when <= maxEdge. */
const PASSTHROUGH_JPEG_MAX_CHARS = 480_000;

function isCompactJpegDataUrl(dataUrl: string): boolean {
  return dataUrl.startsWith('data:image/jpeg;base64,') && dataUrl.length <= PASSTHROUGH_JPEG_MAX_CHARS;
}

function visibleSomFields(fields: readonly SnapshotField[], maxMarks: number): SnapshotField[] {
  return fields
    .filter(
      (f) =>
        f.rect.w > 0 &&
        f.rect.h > 0 &&
        f.rect.x >= 0 &&
        f.rect.y >= 0 &&
        f.rect.x < 1000 &&
        f.rect.y < 1000,
    )
    .slice(0, maxMarks);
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
  const blob = await decodeDataUrlBlob(dataUrl);
  if (!blob) return dataUrl;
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
      // Flatten alpha against white so transparent regions never turn black in JPEG.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, target.width, target.height);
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
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, target.width, target.height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, sx, sy, sw, sh, 0, 0, target.width, target.height);
    return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  } finally {
    bitmap.close();
  }
}

async function renderWhiteBackgroundJpeg(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  quality: number,
): Promise<{ dataUrl: string; base64: string; bytes: number } | null> {
  if (typeof document === 'undefined' && typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    const jpegBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    const base64 = await blobToBase64(jpegBlob);
    return { dataUrl: toDataUrl('image/jpeg', base64), base64, bytes: base64Bytes(base64) };
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const parsed = parseDataUrl(dataUrl);
    if (!parsed) return null;
    return { dataUrl, base64: parsed.base64, bytes: base64Bytes(parsed.base64) };
  }
  return null;
}

/**
 * downscales a captured tab to jpeg. works in both the ui document (HTMLCanvas)
 * and the mv3 service worker (OffscreenCanvas) for headless autofill.
 * skips redundant re-encoding when the input is already a compact JPEG <= maxEdge.
 */
export async function downscale(dataUrl: string, maxEdge = MAX_EDGE): Promise<string> {
  const blob = await decodeDataUrlBlob(dataUrl);
  if (!blob) return dataUrl;
  const bitmap = await createImageBitmap(blob);
  try {
    if (isCompactJpegDataUrl(dataUrl) && Math.max(bitmap.width, bitmap.height) <= maxEdge) {
      return dataUrl;
    }
    const target = fitWithin({ width: bitmap.width, height: bitmap.height }, maxEdge);
    const rendered = await renderWhiteBackgroundJpeg(bitmap, target.width, target.height, JPEG_QUALITY);
    return rendered ? rendered.dataUrl : dataUrl;
  } finally {
    bitmap.close();
  }
}

/**
 * Validates, alpha-flattens against white, downscales, and byte-caps an agent screenshot
 * so large HiDPI captures or corrupt payloads never trigger provider HTTP 400 rejections.
 */
export async function normalizeAgentScreenshot(
  dataUrl: string,
  options: { maxEdge?: number; maxBytes?: number } = {},
): Promise<NormalizedImageResult> {
  const maxEdge = options.maxEdge ?? MAX_EDGE;
  const maxBytes = options.maxBytes ?? AGENT_SCREENSHOT_MAX_BYTES;
  const parsed = parseDataUrl(dataUrl);
  if (!parsed || !/^image\/(jpeg|jpg|png|webp|gif)$/i.test(parsed.mediaType) || !parsed.base64.trim()) {
    return { ok: false, error: 'screenshot is not a valid image data URL.' };
  }
  const rawBytes = base64Bytes(parsed.base64);
  if (rawBytes <= 0) {
    return { ok: false, error: 'screenshot payload is empty.' };
  }

  if (typeof createImageBitmap !== 'function') {
    if (rawBytes > maxBytes) {
      return { ok: false, error: 'screenshot exceeds maximum allowed size.' };
    }
    return {
      ok: true,
      dataUrl,
      mediaType: parsed.mediaType.toLowerCase() === 'image/png' ? 'image/png' : 'image/jpeg',
      base64: parsed.base64,
      width: 0,
      height: 0,
      bytes: rawBytes,
    };
  }

  const blob = await decodeDataUrlBlob(dataUrl);
  if (!blob) {
    return { ok: false, error: 'screenshot could not be decoded.' };
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    return { ok: false, error: 'screenshot could not be decoded.' };
  }

  try {
    if (bitmap.width <= 0 || bitmap.height <= 0) {
      return { ok: false, error: 'screenshot has zero dimensions.' };
    }
    if (
      parsed.mediaType.toLowerCase() === 'image/jpeg' &&
      Math.max(bitmap.width, bitmap.height) <= maxEdge &&
      rawBytes <= Math.min(maxBytes, 360_000)
    ) {
      return {
        ok: true,
        dataUrl,
        mediaType: 'image/jpeg',
        base64: parsed.base64,
        width: bitmap.width,
        height: bitmap.height,
        bytes: rawBytes,
      };
    }

    const target = fitWithin({ width: bitmap.width, height: bitmap.height }, maxEdge);
    for (const quality of [JPEG_QUALITY, 0.68, 0.54]) {
      const encoded = await renderWhiteBackgroundJpeg(bitmap, target.width, target.height, quality);
      if (!encoded) break;
      if (encoded.bytes <= maxBytes) {
        return {
          ok: true,
          dataUrl: encoded.dataUrl,
          mediaType: 'image/jpeg',
          base64: encoded.base64,
          width: target.width,
          height: target.height,
          bytes: encoded.bytes,
        };
      }
    }

    const smallerEdge = Math.max(640, Math.round(maxEdge * 0.72));
    const smallerTarget = fitWithin({ width: bitmap.width, height: bitmap.height }, smallerEdge);
    const smaller = await renderWhiteBackgroundJpeg(bitmap, smallerTarget.width, smallerTarget.height, 0.55);
    if (smaller && smaller.bytes <= maxBytes) {
      return {
        ok: true,
        dataUrl: smaller.dataUrl,
        mediaType: 'image/jpeg',
        base64: smaller.base64,
        width: smallerTarget.width,
        height: smallerTarget.height,
        bytes: smaller.bytes,
      };
    }

    if (rawBytes <= maxBytes) {
      return {
        ok: true,
        dataUrl,
        mediaType: parsed.mediaType.toLowerCase() === 'image/png' ? 'image/png' : 'image/jpeg',
        base64: parsed.base64,
        width: bitmap.width,
        height: bitmap.height,
        bytes: rawBytes,
      };
    }
    return { ok: false, error: 'screenshot exceeds maximum allowed size.' };
  } finally {
    bitmap.close();
  }
}

interface PlacedBadge {
  x: number;
  y: number;
  w: number;
  h: number;
}

function rectsOverlap(a: PlacedBadge, b: PlacedBadge): boolean {
  return a.x < b.x + b.w + 2 && a.x + a.w + 2 > b.x && a.y < b.y + b.h + 2 && a.y + a.h + 2 > b.y;
}

function drawSetOfMarkOverlay(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
  fields: readonly SnapshotField[],
  accent: string,
): void {
  const fontSize = Math.max(11, Math.min(14, Math.round(Math.min(width, height) * 0.014)));
  const badgeH = fontSize + 6;
  const padX = 5;
  const placed: PlacedBadge[] = [];

  ctx.save();
  ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const field of fields) {
    const px = Math.round((field.rect.x / 1000) * width);
    const py = Math.round((field.rect.y / 1000) * height);
    const pw = Math.round((field.rect.w / 1000) * width);
    const ph = Math.round((field.rect.h / 1000) * height);
    if (pw < 6 || ph < 6) continue;
    if (px >= width || py >= height || px + pw <= 0 || py + ph <= 0) continue;

    // subtle crisp outline around the control so the model sees its exact bounds.
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(
      Math.max(1, px) + 0.5,
      Math.max(1, py) + 0.5,
      Math.min(width - Math.max(1, px) - 1, pw),
      Math.min(height - Math.max(1, py) - 1, ph),
    );
    ctx.globalAlpha = 1;

    const text = String(field.index);
    const textW = Math.ceil(ctx.measureText(text).width);
    const badgeW = Math.max(badgeH, textW + padX * 2);

    // prefer anchoring just outside the top-left corner; shift neatly if colliding.
    const candidates: { x: number; y: number }[] = [
      { x: Math.max(2, Math.min(width - badgeW - 2, px - 2)), y: Math.max(2, py - badgeH + 3) },
      { x: Math.max(2, Math.min(width - badgeW - 2, px + pw - badgeW + 2)), y: Math.max(2, py - badgeH + 3) },
      { x: Math.max(2, Math.min(width - badgeW - 2, px + 2)), y: Math.max(2, Math.min(height - badgeH - 2, py + 2)) },
      { x: Math.max(2, Math.min(width - badgeW - 2, px - 2)), y: Math.max(2, Math.min(height - badgeH - 2, py + ph - 2)) },
    ];

    let chosen: PlacedBadge = { ...candidates[0]!, w: badgeW, h: badgeH };
    for (const candidate of candidates) {
      const box: PlacedBadge = { x: candidate.x, y: candidate.y, w: badgeW, h: badgeH };
      if (!placed.some((other) => rectsOverlap(other, box))) {
        chosen = box;
        break;
      }
    }
    placed.push(chosen);

    // dark high-contrast pill with accent border and crisp white number.
    ctx.fillStyle = 'rgba(17, 17, 22, 0.92)';
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(chosen.x, chosen.y, chosen.w, chosen.h, 4);
    } else {
      ctx.rect(chosen.x, chosen.y, chosen.w, chosen.h);
    }
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = accent;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, chosen.x + chosen.w / 2, chosen.y + chosen.h / 2 + 0.5);
  }

  ctx.restore();
}

export interface DownscaleAndAnnotateResult {
  /** clean shrunken JPEG data URL (empty string only when `includeClean` is false and `annotated` succeeded). */
  clean: string;
  /** Set-of-Mark annotated JPEG data URL, or null when no visible fields were stamped. */
  annotated: string | null;
}

/**
 * single-pass downscale + off-DOM Set-of-Mark annotation.
 * decodes the screenshot bitmap ONCE and draws onto ONE canvas (avoiding the
 * double decode + double JPEG compression of calling `downscale` then `annotateSetOfMark`).
 */
export async function downscaleAndAnnotate(
  dataUrl: string,
  fields: readonly SnapshotField[],
  options: { maxEdge?: number; maxMarks?: number; accent?: string; includeClean?: boolean } = {},
): Promise<DownscaleAndAnnotateResult> {
  const maxEdge = options.maxEdge ?? MAX_EDGE;
  const includeClean = options.includeClean !== false;
  const visible = visibleSomFields(fields, options.maxMarks ?? 40);

  if (!visible.length || typeof createImageBitmap !== 'function') {
    return { clean: await downscale(dataUrl, maxEdge), annotated: null };
  }

  const blob = await decodeDataUrlBlob(dataUrl);
  if (!blob) return { clean: dataUrl, annotated: null };

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    return { clean: dataUrl, annotated: null };
  }

  const accent = options.accent?.trim() || '#dd2f7f';
  try {
    const target = fitWithin({ width: bitmap.width, height: bitmap.height }, maxEdge);
    const canPassthroughClean =
      includeClean &&
      isCompactJpegDataUrl(dataUrl) &&
      Math.max(bitmap.width, bitmap.height) <= maxEdge;

    if (typeof document === 'undefined' && typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(target.width, target.height);
      const context = canvas.getContext('2d');
      if (!context) return { clean: dataUrl, annotated: null };
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, target.width, target.height);

      let clean = canPassthroughClean ? dataUrl : '';
      if (includeClean && !clean) {
        const cleanBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
        clean = toDataUrl('image/jpeg', await blobToBase64(cleanBlob));
      }

      drawSetOfMarkOverlay(context, target.width, target.height, visible, accent);
      const somBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
      const annotated = toDataUrl('image/jpeg', await blobToBase64(somBlob));
      return { clean: clean || annotated, annotated };
    }

    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = target.width;
      canvas.height = target.height;
      const context = canvas.getContext('2d');
      if (!context) return { clean: dataUrl, annotated: null };
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, target.width, target.height);

      const clean = includeClean
        ? canPassthroughClean
          ? dataUrl
          : canvas.toDataURL('image/jpeg', JPEG_QUALITY)
        : '';

      drawSetOfMarkOverlay(context, target.width, target.height, visible, accent);
      const annotated = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
      return { clean: clean || annotated, annotated };
    }

    return { clean: dataUrl, annotated: null };
  } catch {
    return { clean: dataUrl, annotated: null };
  } finally {
    bitmap.close();
  }
}

/**
 * stamps compact numbered Set-of-Mark (SoM) badges onto a downscaled screenshot
 * entirely off-DOM (OffscreenCanvas / HTMLCanvasElement) so multimodal models
 * can visually match [1], [2], … controls with zero page DOM mutation.
 */
export async function annotateSetOfMark(
  dataUrl: string,
  fields: readonly SnapshotField[],
  options: { maxMarks?: number; accent?: string } = {},
): Promise<string> {
  if (!fields.length) return dataUrl;
  if (typeof createImageBitmap !== 'function') return dataUrl;

  const accent = options.accent?.trim() || '#dd2f7f';
  const visible = visibleSomFields(fields, options.maxMarks ?? 40);
  if (!visible.length) return dataUrl;

  const blob = await decodeDataUrlBlob(dataUrl);
  if (!blob) return dataUrl;

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    return dataUrl;
  }

  try {
    if (typeof document === 'undefined' && typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      if (!context) return dataUrl;
      context.drawImage(bitmap, 0, 0);
      drawSetOfMarkOverlay(context, bitmap.width, bitmap.height, visible, accent);
      const jpegBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
      return toDataUrl('image/jpeg', await blobToBase64(jpegBlob));
    }
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d');
      if (!context) return dataUrl;
      context.drawImage(bitmap, 0, 0);
      drawSetOfMarkOverlay(context, bitmap.width, bitmap.height, visible, accent);
      return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    }
    return dataUrl;
  } catch {
    return dataUrl;
  } finally {
    bitmap.close();
  }
}
