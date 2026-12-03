// derives the extension icons and header logo mark from logo.png.
// keeps the entire logo intact (cat, whiskers, magenta sparks, and browser tab)
// using `fit: 'contain'` on a clean white rounded chip so nothing is ever cropped.

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import sharp from 'sharp';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = resolve(root, 'logo.png');
const outDir = resolve(root, 'public/icons');
mkdirSync(outDir, { recursive: true });

const SIZES = [16, 32, 48, 128];

// trim outer white margin tightly to the full logo artwork (all whiskers, sparks, and tab).
const trimmed = await sharp(source)
  .flatten({ background: '#ffffff' })
  .trim({ background: '#ffffff', threshold: 18 })
  .png()
  .toBuffer();

for (const size of SIZES) {
  const radius = Math.round(size * 0.22);
  const mask = Buffer.from(
    `<svg width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`,
  );

  // leave small balanced padding so whiskers and rounded corners never clip.
  const padX = Math.max(1, Math.round(size * 0.06));
  const padY = Math.max(1, Math.round(size * 0.1));
  const innerW = Math.max(1, size - padX * 2);
  const innerH = Math.max(1, size - padY * 2);

  const art = await sharp(trimmed)
    .resize(innerW, innerH, {
      fit: 'contain',
      background: '#ffffff',
      kernel: 'lanczos3',
    })
    .flatten({ background: '#ffffff' })
    .toBuffer();

  await sharp({
    create: { width: size, height: size, channels: 4, background: '#ffffff' },
  })
    .composite([
      { input: art, gravity: 'centre' },
      { input: mask, blend: 'dest-in' },
    ])
    .png()
    .toFile(resolve(outDir, `icon-${size}.png`));
}

// crisp landscape mark for the ui header chip and empty states (preserves full 2:1 art).
await sharp(trimmed)
  .resize(256, 128, {
    fit: 'contain',
    background: '#ffffff',
    kernel: 'lanczos3',
  })
  .flatten({ background: '#ffffff' })
  .png()
  .toFile(resolve(outDir, 'logo-mark.png'));

console.log(`icons: wrote ${SIZES.length} icons + logo-mark.png to public/icons`);
