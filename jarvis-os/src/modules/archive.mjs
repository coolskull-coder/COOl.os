import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createDevModule } from './dev.mjs';

const MAX_ARCHIVE_ENTRIES = 500;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB
const LFH_SIG = 0x04034b50;
const CDH_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function isSameOrInside(targetPath, rootPath) {
  const normTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
  const normRoot = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath;
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  return normTarget.startsWith(prefix);
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(dateInput = new Date()) {
  const d = dateInput instanceof Date && !Number.isNaN(dateInput.getTime()) ? dateInput : new Date();
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const dosTime =
    ((d.getHours() & 0x1f) << 11) |
    ((d.getMinutes() & 0x3f) << 5) |
    ((d.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((d.getMonth() + 1) & 0x0f) << 5) |
    (d.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function validateZipEntryName(rawName) {
  if (typeof rawName !== 'string' || rawName.length === 0) {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Archive contains an empty entry name');
  }
  if (rawName.includes('\0')) {
    throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Archive entry contains forbidden null byte');
  }
  if (/^[a-zA-Z]:/.test(rawName) || rawName.startsWith('/') || rawName.startsWith('\\')) {
    throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', `Archive entry uses forbidden absolute or drive path: ${rawName}`);
  }
  const segments = rawName.split(/[\\/]+/).filter((s) => s.length > 0);
  if (segments.length === 0 || segments.some((seg) => seg === '..')) {
    throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', `Zip-Slip path traversal rejected: ${rawName}`);
  }
  return segments.join('/');
}

function findEocdOffset(buf) {
  if (buf.length < 22) return -1;
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  for (let offset = buf.length - 22; offset >= minOffset; offset -= 1) {
    if (buf.readUInt32LE(offset) === EOCD_SIG) {
      const commentLen = buf.readUInt16LE(offset + 20);
      if (offset + 22 + commentLen === buf.length) {
        return offset;
      }
    }
  }
  return -1;
}

function parseZipCentralDirectory(buf) {
  const eocdOffset = findEocdOffset(buf);
  if (eocdOffset < 0) {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Invalid ZIP archive: EOCD signature not found');
  }

  const diskNumber = buf.readUInt16LE(eocdOffset + 4);
  const cdDisk = buf.readUInt16LE(eocdOffset + 6);
  const diskEntries = buf.readUInt16LE(eocdOffset + 8);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Multi-disk ZIP archives are not supported');
  }
  if (totalEntries > MAX_ARCHIVE_ENTRIES) {
    throw makeHttpError(
      400,
      'VALIDATION_ERROR',
      `Archive entry count (${totalEntries}) exceeds limit of ${MAX_ARCHIVE_ENTRIES}`
    );
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Corrupted ZIP Central Directory offsets');
  }

  const entries = [];
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;

  while (cursor < cdEnd) {
    if (cursor + 46 > cdEnd || buf.readUInt32LE(cursor) !== CDH_SIG) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Corrupted ZIP Central Directory header');
    }

    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const crc32 = buf.readUInt32LE(cursor + 16);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttrs = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nextCursor = nameStart + nameLen + extraLen + commentLen;
    if (nextCursor > cdEnd) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Truncated ZIP Central Directory entry');
    }

    const rawName = buf
      .subarray(nameStart, nameStart + nameLen)
      .toString((flags & UTF8_FLAG) !== 0 ? 'utf8' : 'latin1');

    const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\') || ((externalAttrs & 0x10) !== 0 && uncompressedSize === 0);

    entries.push({
      rawName,
      flags,
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      isDirectory,
      localHeaderOffset
    });

    if (entries.length > MAX_ARCHIVE_ENTRIES) {
      throw makeHttpError(
        400,
        'VALIDATION_ERROR',
        `Archive exceeds maximum ${MAX_ARCHIVE_ENTRIES} entries`
      );
    }

    cursor = nextCursor;
  }

  return entries;
}

export function createArchiveModule({ workspaceDir, dev = null, emit = () => {} } = {}) {
  const devGuard = dev && typeof dev.resolveSafe === 'function'
    ? dev
    : createDevModule({ workspaceDir });
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  function collectInputsForCompression(pathsList, outputAbsPath) {
    if (!Array.isArray(pathsList) || pathsList.length === 0) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "paths" must be a non-empty array of workspace paths');
    }

    const collected = [];
    const seenNames = new Set();
    let totalBytes = 0;

    function pushEntry(entry) {
      if (seenNames.has(entry.archiveName)) return;
      seenNames.add(entry.archiveName);
      if (collected.length + 1 > MAX_ARCHIVE_ENTRIES) {
        throw makeHttpError(
          400,
          'VALIDATION_ERROR',
          `Archive cannot exceed ${MAX_ARCHIVE_ENTRIES} entries`
        );
      }
      totalBytes += entry.size;
      if (totalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw makeHttpError(
          400,
          'VALIDATION_ERROR',
          `Total uncompressed size exceeds 50 MB limit`
        );
      }
      collected.push(entry);
    }

    const normOut = process.platform === 'win32' ? outputAbsPath.toLowerCase() : outputAbsPath;

    function walkDir(dirAbs, dirRel, rootReal) {
      const items = fs.readdirSync(dirAbs, { withFileTypes: true });
      items.sort((a, b) => a.name.localeCompare(b.name));
      if (items.length === 0) {
        const st = fs.statSync(dirAbs);
        pushEntry({
          archiveName: `${dirRel}/`,
          isDirectory: true,
          absPath: dirAbs,
          size: 0,
          mtime: st.mtime
        });
        return;
      }

      for (const item of items) {
        const itemAbs = path.join(dirAbs, item.name);
        const normItem = process.platform === 'win32' ? itemAbs.toLowerCase() : itemAbs;
        if (normItem === normOut) continue;

        let realItem;
        try {
          realItem = fs.realpathSync(itemAbs);
        } catch {
          continue;
        }
        if (!isSameOrInside(realItem, rootReal)) {
          throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', `Symlink target escapes workspace: ${item.name}`);
        }
        const st = fs.statSync(realItem);
        const itemRel = `${dirRel}/${item.name}`.split(path.sep).join('/');
        if (st.isDirectory()) {
          walkDir(itemAbs, itemRel, rootReal);
        } else if (st.isFile()) {
          pushEntry({
            archiveName: itemRel,
            isDirectory: false,
            absPath: realItem,
            size: st.size,
            mtime: st.mtime
          });
        }
      }
    }

    for (const rawPath of pathsList) {
      const resolved = devGuard.resolveSafe(rawPath, { allowRoot: false });
      if (!fs.existsSync(resolved.absPath)) {
        throw makeHttpError(404, 'NOT_FOUND', `Source path not found: ${resolved.relPath}`);
      }
      const realItem = fs.realpathSync(resolved.absPath);
      if (!isSameOrInside(realItem, resolved.realRoot)) {
        throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', `Path escapes workspace: ${resolved.relPath}`);
      }
      const normItem = process.platform === 'win32' ? resolved.absPath.toLowerCase() : resolved.absPath;
      if (normItem === normOut) continue;

      const st = fs.statSync(realItem);
      if (st.isDirectory()) {
        walkDir(resolved.absPath, resolved.relPath, resolved.realRoot);
      } else if (st.isFile()) {
        pushEntry({
          archiveName: resolved.relPath,
          isDirectory: false,
          absPath: realItem,
          size: st.size,
          mtime: st.mtime
        });
      }
    }

    if (collected.length === 0) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'No files found to compress');
    }

    return { entries: collected, totalBytes };
  }

  function compressPaths({ paths: inputPaths, outputPath } = {}) {
    if (typeof outputPath !== 'string' || !outputPath.trim()) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "outputPath" is required');
    }
    const cleanOutPath = outputPath.trim().toLowerCase().endsWith('.zip')
      ? outputPath.trim()
      : `${outputPath.trim()}.zip`;
    const resolvedOut = devGuard.resolveSafe(cleanOutPath, { allowRoot: false });

    const { entries, totalBytes } = collectInputsForCompression(inputPaths, resolvedOut.absPath);

    const localParts = [];
    const centralParts = [];
    let offset = 0;
    let compressedBytes = 0;

    for (const entry of entries) {
      const nameBuf = Buffer.from(entry.archiveName, 'utf8');
      const rawBuf = entry.isDirectory ? Buffer.alloc(0) : fs.readFileSync(entry.absPath);
      const crc = entry.isDirectory ? 0 : computeCrc32(rawBuf);

      let method = 0;
      let payloadBuf = rawBuf;
      if (!entry.isDirectory && rawBuf.length > 0) {
        const deflated = zlib.deflateRawSync(rawBuf);
        if (deflated.length < rawBuf.length) {
          method = 8;
          payloadBuf = deflated;
        }
      }

      compressedBytes += payloadBuf.length;
      const { dosTime, dosDate } = toDosDateTime(entry.mtime);

      const lfh = Buffer.alloc(30);
      lfh.writeUInt32LE(LFH_SIG, 0);
      lfh.writeUInt16LE(20, 4);
      lfh.writeUInt16LE(UTF8_FLAG, 6);
      lfh.writeUInt16LE(method, 8);
      lfh.writeUInt16LE(dosTime, 10);
      lfh.writeUInt16LE(dosDate, 12);
      lfh.writeUInt32LE(crc >>> 0, 14);
      lfh.writeUInt32LE(payloadBuf.length >>> 0, 18);
      lfh.writeUInt32LE(rawBuf.length >>> 0, 22);
      lfh.writeUInt16LE(nameBuf.length, 26);
      lfh.writeUInt16LE(0, 28);

      const cdh = Buffer.alloc(46);
      cdh.writeUInt32LE(CDH_SIG, 0);
      cdh.writeUInt16LE((3 << 8) | 20, 4);
      cdh.writeUInt16LE(20, 6);
      cdh.writeUInt16LE(UTF8_FLAG, 8);
      cdh.writeUInt16LE(method, 10);
      cdh.writeUInt16LE(dosTime, 12);
      cdh.writeUInt16LE(dosDate, 14);
      cdh.writeUInt32LE(crc >>> 0, 16);
      cdh.writeUInt32LE(payloadBuf.length >>> 0, 20);
      cdh.writeUInt32LE(rawBuf.length >>> 0, 24);
      cdh.writeUInt16LE(nameBuf.length, 28);
      cdh.writeUInt16LE(0, 30);
      cdh.writeUInt16LE(0, 32);
      cdh.writeUInt16LE(0, 34);
      cdh.writeUInt16LE(0, 36);
      const extAttrs = entry.isDirectory ? ((0o040755 << 16) | 0x10) >>> 0 : (0o100644 << 16) >>> 0;
      cdh.writeUInt32LE(extAttrs, 38);
      cdh.writeUInt32LE(offset >>> 0, 42);

      localParts.push(lfh, nameBuf, payloadBuf);
      centralParts.push(cdh, nameBuf);
      offset += lfh.length + nameBuf.length + payloadBuf.length;
    }

    const cdBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(EOCD_SIG, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length >>> 0, 12);
    eocd.writeUInt32LE(offset >>> 0, 16);
    eocd.writeUInt16LE(0, 20);

    const zipBuffer = Buffer.concat([...localParts, cdBuf, eocd]);
    fs.mkdirSync(path.dirname(resolvedOut.absPath), { recursive: true });
    fs.writeFileSync(resolvedOut.absPath, zipBuffer);

    const result = {
      outputPath: resolvedOut.relPath,
      entryCount: entries.length,
      totalBytes,
      compressedBytes
    };
    safeEmit('daily:archive', { action: 'compressed', ...result });
    return result;
  }

  function listArchive(relPath) {
    const resolved = devGuard.resolveSafe(relPath, { allowRoot: false });
    if (!fs.existsSync(resolved.absPath)) {
      throw makeHttpError(404, 'NOT_FOUND', `Archive not found: ${resolved.relPath}`);
    }
    const st = fs.statSync(resolved.absPath);
    if (!st.isFile()) {
      throw makeHttpError(400, 'BAD_REQUEST', `Path is not a file: ${resolved.relPath}`);
    }
    const buf = fs.readFileSync(resolved.absPath);
    const rawEntries = parseZipCentralDirectory(buf);
    const entries = rawEntries.map((entry) => ({
      name: entry.rawName,
      size: entry.uncompressedSize,
      compressedSize: entry.compressedSize,
      isDirectory: entry.isDirectory,
      method: entry.method === 8 ? 'deflate' : entry.method === 0 ? 'store' : `method-${entry.method}`
    }));

    return {
      path: resolved.relPath,
      entries
    };
  }

  function extractArchive({ archivePath, destDir = '.' } = {}) {
    const resolvedArchive = devGuard.resolveSafe(archivePath, { allowRoot: false });
    if (!fs.existsSync(resolvedArchive.absPath)) {
      throw makeHttpError(404, 'NOT_FOUND', `Archive not found: ${resolvedArchive.relPath}`);
    }
    const destInput = typeof destDir === 'string' && destDir.trim() ? destDir.trim() : '.';
    const resolvedDest = devGuard.resolveSafe(destInput, { allowRoot: true });

    const buf = fs.readFileSync(resolvedArchive.absPath);
    const entries = parseZipCentralDirectory(buf);

    // Phase 1: Validate all paths (Zip-Slip) and declared uncompressed total (Zip-Bomb)
    let declaredTotal = 0;
    const validatedMeta = [];

    for (const entry of entries) {
      const cleanEntryRel = validateZipEntryName(entry.rawName);
      const targetRel = resolvedDest.relPath
        ? `${resolvedDest.relPath}/${cleanEntryRel}`
        : cleanEntryRel;
      const resolvedTarget = devGuard.resolveSafe(targetRel, { allowRoot: false });
      if (!isSameOrInside(resolvedTarget.absPath, resolvedDest.absPath)) {
        throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', `Zip-Slip target escapes destination: ${entry.rawName}`);
      }

      declaredTotal += entry.uncompressedSize;
      if (declaredTotal > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw makeHttpError(
          400,
          'VALIDATION_ERROR',
          'Archive declared uncompressed size exceeds 50 MB limit'
        );
      }

      validatedMeta.push({
        entry,
        cleanEntryRel,
        resolvedTarget
      });
    }

    // Phase 2: Bounded decompression (protects against spoofed header sizes / zip bombs)
    let actualTotal = 0;
    const materialized = [];

    for (const item of validatedMeta) {
      const { entry, resolvedTarget } = item;
      const lfhOffset = entry.localHeaderOffset;
      if (lfhOffset + 30 > buf.length || buf.readUInt32LE(lfhOffset) !== LFH_SIG) {
        throw makeHttpError(400, 'VALIDATION_ERROR', `Corrupted local file header for ${entry.rawName}`);
      }

      const lfhNameLen = buf.readUInt16LE(lfhOffset + 26);
      const lfhExtraLen = buf.readUInt16LE(lfhOffset + 28);
      const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
      const dataEnd = dataStart + entry.compressedSize;
      if (dataEnd > buf.length) {
        throw makeHttpError(400, 'VALIDATION_ERROR', `Truncated compressed payload for ${entry.rawName}`);
      }

      const compBuf = buf.subarray(dataStart, dataEnd);
      const maxRemainingBytes = MAX_TOTAL_UNCOMPRESSED_BYTES - actualTotal;

      if (entry.isDirectory) {
        materialized.push({
          absPath: resolvedTarget.absPath,
          relPath: resolvedTarget.relPath,
          isDirectory: true,
          data: null
        });
        continue;
      }

      let outBuf;
      if (entry.method === 0) {
        if (compBuf.length > maxRemainingBytes) {
          throw makeHttpError(
            400,
            'VALIDATION_ERROR',
            'Archive uncompressed payload exceeds 50 MB limit'
          );
        }
        outBuf = compBuf;
      } else if (entry.method === 8) {
        try {
          outBuf = zlib.inflateRawSync(compBuf, { maxOutputLength: maxRemainingBytes });
        } catch (err) {
          if (err?.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) {
            throw makeHttpError(
              400,
              'VALIDATION_ERROR',
              'Archive decompressed payload exceeds 50 MB zip-bomb safety limit'
            );
          }
          throw makeHttpError(
            400,
            'VALIDATION_ERROR',
            `Failed to inflate archive entry "${entry.rawName}": ${err.message}`
          );
        }
      } else {
        throw makeHttpError(
          400,
          'VALIDATION_ERROR',
          `Unsupported ZIP compression method ${entry.method} for ${entry.rawName}`
        );
      }

      if (outBuf.length > maxRemainingBytes) {
        throw makeHttpError(
          400,
          'VALIDATION_ERROR',
          'Archive uncompressed payload exceeds 50 MB limit'
        );
      }

      const actualCrc = computeCrc32(outBuf);
      if ((actualCrc >>> 0) !== (entry.crc32 >>> 0)) {
        throw makeHttpError(
          400,
          'VALIDATION_ERROR',
          `CRC32 checksum mismatch for archive entry "${entry.rawName}"`
        );
      }

      actualTotal += outBuf.length;
      materialized.push({
        absPath: resolvedTarget.absPath,
        relPath: resolvedTarget.relPath,
        isDirectory: false,
        data: outBuf
      });
    }

    // Phase 3: Write validated entries to workspace
    fs.mkdirSync(resolvedDest.absPath, { recursive: true });
    const extractedFiles = [];
    for (const item of materialized) {
      if (item.isDirectory) {
        fs.mkdirSync(item.absPath, { recursive: true });
      } else {
        fs.mkdirSync(path.dirname(item.absPath), { recursive: true });
        fs.writeFileSync(item.absPath, item.data);
        extractedFiles.push(item.relPath);
      }
    }

    const result = {
      destDir: resolvedDest.relPath || '.',
      extractedFiles
    };
    safeEmit('daily:archive', { action: 'extracted', archivePath: resolvedArchive.relPath, ...result });
    return result;
  }

  return {
    compressPaths,
    listArchive,
    extractArchive
  };
}
