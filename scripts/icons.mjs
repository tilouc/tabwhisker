// derives the toolbar icons from logo.png. the full logo is a wide scene (cat +
// browser window) that turns to mush at 16px, so we crop to the head and sit it
// on a white rounded chip, which is what the dark ui uses as well.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import sharp from 'sharp';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = resolve(root, 'logo.png');
const outDir = resolve(root, 'public/icons');
mkdirSync(outDir, { recursive: true });

// square crop around the cat's head, in the 1254x1254 source.
const CROP = { left: 285, top: 318, width: 690, height: 690 };
const SIZES = [16, 32, 48, 128];

const head = await sharp(source).extract(CROP).toBuffer();

for (const size of SIZES) {
  const radius = Math.round(size * 0.22);
  const mask = Buffer.from(
    `<svg width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`,
  );
  const inner = Math.round(size * 0.86);
  const art = await sharp(head)
    .resize(inner, inner, { fit: 'cover', kernel: 'lanczos3' })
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

console.log(`icons: wrote ${SIZES.length} files to public/icons`);
