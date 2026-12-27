// Builds the Chrome Web Store-safe extension (never --cdp) and writes
// tabwhisker-<version>.zip with manifest.json at the archive root.
// Uses only Node.js built-ins (no system zip command).

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getUTCFullYear());
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  return {
    dosTime: (hours << 11) | (minutes << 5) | seconds,
    dosDate: ((year - 1980) << 9) | (month << 5) | day,
  };
}

function collectFiles(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) {
      collectFiles(full, base, out);
    } else if (info.isFile()) {
      const rel = relative(base, full).split(sep).join('/');
      out.push({ full, rel, mtime: info.mtime });
    }
  }
  return out;
}

function assertSafeEntry(relPath) {
  const lower = relPath.toLowerCase();
  if (lower.endsWith('.map')) {
    throw new Error(`refusing to package source map: ${relPath}`);
  }
  if (lower === 'tabwhisker.docx' || lower.endsWith('/tabwhisker.docx')) {
    throw new Error(`refusing to package secret file: ${relPath}`);
  }
  if (lower === '.env' || lower.startsWith('.env.') || lower.includes('/.env')) {
    throw new Error(`refusing to package env file: ${relPath}`);
  }
  if (/\.(?:test|spec)\.[^/]+$/.test(lower) || lower.includes('__tests__/')) {
    throw new Error(`refusing to package test file: ${relPath}`);
  }
}

export function buildZipBuffer(sourceDir) {
  const files = collectFiles(sourceDir).sort((a, b) => a.rel.localeCompare(b.rel));
  if (!files.some((f) => f.rel === 'manifest.json')) {
    throw new Error(`missing manifest.json at root of ${sourceDir}`);
  }
  for (const file of files) {
    assertSafeEntry(file.rel);
  }

  const manifest = JSON.parse(readFileSync(join(sourceDir, 'manifest.json'), 'utf8'));
  const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  if (permissions.includes('debugger')) {
    throw new Error('refusing to package CDP build (debugger permission found in manifest.json)');
  }

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const raw = readFileSync(file.full);
    const compressed = deflateRawSync(raw, { level: 9 });
    const nameBuf = Buffer.from(file.rel, 'utf8');
    const crc = crc32(raw);
    const { dosTime, dosDate } = dosDateTime(file.mtime);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header sig
    localHeader.writeUInt16LE(20, 4);         // version needed (2.0)
    localHeader.writeUInt16LE(0x0800, 6);     // UTF-8 flag
    localHeader.writeUInt16LE(8, 8);          // method: deflate
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);         // extra length

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central dir sig
    centralHeader.writeUInt16LE(20, 4);         // version made by
    centralHeader.writeUInt16LE(20, 6);         // version needed
    centralHeader.writeUInt16LE(0x0800, 8);     // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10);         // method: deflate
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);         // extra length
    centralHeader.writeUInt16LE(0, 32);         // comment length
    centralHeader.writeUInt16LE(0, 34);         // disk number start
    centralHeader.writeUInt16LE(0, 36);         // internal attrs
    centralHeader.writeUInt32LE(0, 38);         // external attrs
    centralHeader.writeUInt32LE(offset, 42);    // local header offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);            // EOCD sig
  eocd.writeUInt16LE(0, 4);                     // disk number
  eocd.writeUInt16LE(0, 6);                     // central dir disk
  eocd.writeUInt16LE(files.length, 8);          // entries on disk
  eocd.writeUInt16LE(files.length, 10);         // total entries
  eocd.writeUInt32LE(centralSize, 12);          // central dir size
  eocd.writeUInt32LE(offset, 16);               // central dir offset
  eocd.writeUInt16LE(0, 20);                    // comment length

  return {
    buffer: Buffer.concat([...localParts, ...centralParts, eocd]),
    entries: files.map((f) => f.rel),
    manifest,
  };
}

const isCli =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isCli) {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const buildEnv = { ...process.env, TABWHISKER_ENABLE_CDP: '0' };
  const result = spawnSync(process.execPath, [resolve(root, 'scripts/build.mjs')], {
    cwd: root,
    env: buildEnv,
    stdio: 'inherit',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);

  const distDir = resolve(root, 'dist');
  const { buffer, entries, manifest } = buildZipBuffer(distDir);
  if (manifest.version !== pkg.version) {
    throw new Error(
      `version mismatch: manifest.json is ${manifest.version}, package.json is ${pkg.version}`,
    );
  }

  const outName = `tabwhisker-${manifest.version}.zip`;
  const outPath = resolve(root, outName);
  writeFileSync(outPath, buffer);

  console.log(`\nzipped -> ${outName} (${buffer.length} bytes, ${entries.length} files):`);
  for (const entry of entries) {
    console.log(`  ${entry}`);
  }
}
