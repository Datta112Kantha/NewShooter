'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const MAX_CACHE_ENTRIES = 24;
const zipCache = new Map();

/**
 * Recursively find all files in a directory, ignoring hidden files.
 */
function walkDir(currentDir, relDir = '') {
  const results = [];
  if (!fs.existsSync(currentDir)) return results;

  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'Thumbs.db') continue;
    const fullPath = path.join(currentDir, entry.name);
    const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...walkDir(fullPath, relPath));
    } else if (entry.isFile()) {
      results.push({ fullPath, relPath: relPath.replace(/\\/g, '/') });
    }
  }
  return results;
}

/**
 * Calculate the latest mtime among all files in the directory.
 */
function getLatestMtime(files) {
  let maxTime = 0;
  for (const f of files) {
    try {
      const stat = fs.statSync(f.fullPath);
      if (stat.mtimeMs > maxTime) maxTime = stat.mtimeMs;
    } catch {}
  }
  return maxTime;
}

/**
 * Generates extension/lib/server-config.js tailored to a specific controller origin.
 */
function buildServerConfigSource({ wsUrl, httpUrl, baked } = {}) {
  const safeWs = String(wsUrl || 'ws://127.0.0.1:8080').trim();
  const safeHttp = String(httpUrl || safeWs.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:')).trim();
  const isHosted = baked !== undefined
    ? Boolean(baked)
    : !/^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(safeWs);

  return [
    '(function (g) {',
    "  'use strict';",
    '  g.BIN4RY_SERVER_CONFIG = {',
    `    wsUrl: ${JSON.stringify(safeWs)},`,
    `    httpUrl: ${JSON.stringify(safeHttp)},`,
    `    baked: ${JSON.stringify(isHosted)}`,
    '  };',
    "})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this));",
    ''
  ].join('\n');
}

/**
 * Builds a valid ZIP archive Buffer containing all files from sourceDir,
 * optionally overriding or adding in-memory virtualFiles (Map or plain object
 * mapping relative POSIX path -> Buffer | string).
 */
function buildExtensionZip(sourceDir, options = {}) {
  const files = walkDir(sourceDir);
  if (files.length === 0) {
    throw new Error(`No files found to pack in ${sourceDir}`);
  }

  const virtualEntries = [];
  if (options && options.virtualFiles) {
    const entries = options.virtualFiles instanceof Map
      ? Array.from(options.virtualFiles.entries())
      : Object.entries(options.virtualFiles);
    for (const [rawRel, content] of entries) {
      const relPath = String(rawRel || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!relPath) continue;
      const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8');
      virtualEntries.push({ relPath, buf });
    }
  }
  virtualEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const latest = getLatestMtime(files);
  const virtualKey = virtualEntries
    .map((v) => `${v.relPath}:${v.buf.length}:${zlib.crc32(v.buf)}`)
    .join('|');
  const cacheKey = `${path.resolve(sourceDir)}|${latest}|${virtualKey}`;
  if (zipCache.has(cacheKey)) {
    return zipCache.get(cacheKey);
  }

  const virtualMap = new Map(virtualEntries.map((v) => [v.relPath, v.buf]));
  const packList = [];
  const includedPaths = new Set();

  for (const file of files) {
    includedPaths.add(file.relPath);
    if (virtualMap.has(file.relPath)) {
      packList.push({ relPath: file.relPath, raw: virtualMap.get(file.relPath) });
    } else {
      packList.push({ relPath: file.relPath, raw: fs.readFileSync(file.fullPath) });
    }
  }
  for (const v of virtualEntries) {
    if (!includedPaths.has(v.relPath)) {
      packList.push({ relPath: v.relPath, raw: v.buf });
    }
  }

  const localHeaders = [];
  const centralHeaders = [];
  let offset = 0;

  const dateObj = new Date(latest || Date.now());
  const dosTime =
    ((dateObj.getHours() & 0x1f) << 11) |
    ((dateObj.getMinutes() & 0x3f) << 5) |
    ((Math.floor(dateObj.getSeconds() / 2)) & 0x1f);
  const dosDate =
    (((dateObj.getFullYear() - 1980) & 0x7f) << 9) |
    (((dateObj.getMonth() + 1) & 0x0f) << 5) |
    (dateObj.getDate() & 0x1f);

  for (const item of packList) {
    const raw = item.raw;
    const compressed = zlib.deflateRawSync(raw);
    const crc = zlib.crc32(raw);
    const nameBuf = Buffer.from(item.relPath, 'utf8');

    // Local file header: 30 bytes + filename
    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    nameBuf.copy(lfh, 30);

    localHeaders.push(lfh, compressed);

    // Central directory header: 46 bytes + filename
    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);
    nameBuf.copy(cdh, 46);

    centralHeaders.push(cdh);
    offset += lfh.length + compressed.length;
  }

  const centralDirOffset = offset;
  const centralDirSize = centralHeaders.reduce((sum, b) => sum + b.length, 0);

  // End of Central Directory Record: 22 bytes
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(packList.length, 8);
  eocd.writeUInt16LE(packList.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(centralDirOffset, 16);
  eocd.writeUInt16LE(0, 20);

  const zipBuffer = Buffer.concat([...localHeaders, ...centralHeaders, eocd]);
  if (zipCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = zipCache.keys().next().value;
    if (oldestKey !== undefined) zipCache.delete(oldestKey);
  }
  zipCache.set(cacheKey, zipBuffer);
  return zipBuffer;
}

module.exports = {
  buildExtensionZip,
  buildServerConfigSource,
  walkDir
};
