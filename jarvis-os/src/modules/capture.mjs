import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createDevModule } from './dev.mjs';

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';
const MAX_PNG_BYTES = Math.floor(1.5 * 1024 * 1024); // 1.5 MB
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function isValidPngBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < PNG_SIGNATURE.length) {
    return false;
  }
  return buf.subarray(0, 8).equals(PNG_SIGNATURE);
}

function sanitizeBaseName(rawName, fallbackName) {
  if (rawName === undefined || rawName === null || String(rawName).trim() === '') {
    return fallbackName;
  }
  const str = String(rawName).trim();
  if (str.includes('\0') || /^[a-zA-Z]:/.test(str) || str.startsWith('/') || str.startsWith('\\')) {
    throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Capture filename cannot be absolute or contain null bytes');
  }
  const stripped = str.replace(/^captures[\\/]/i, '');
  if (!stripped || stripped === '.' || stripped === '..') {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Invalid capture filename');
  }
  return stripped.toLowerCase().endsWith('.png') ? stripped : `${stripped}.png`;
}

function toDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    filePath: row.file_path,
    width: Number(row.width ?? 0),
    height: Number(row.height ?? 0),
    sizeBytes: Number(row.size_bytes ?? 0),
    imageUrl: `/api/daily/captures/${encodeURIComponent(row.id)}/image`,
    createdAt: row.created_at
  };
}

export function createCaptureModule({ db, workspaceDir, dev = null, emit = () => {} } = {}) {
  if (!db) {
    throw new Error('db is required');
  }
  const devGuard = dev && typeof dev.resolveSafe === 'function'
    ? dev
    : createDevModule({ workspaceDir });
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  db.exec(`
    CREATE TABLE IF NOT EXISTS captures (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      file_path TEXT NOT NULL,
      width INTEGER NOT NULL DEFAULT 0,
      height INTEGER NOT NULL DEFAULT 0,
      size_bytes INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  function listCaptures() {
    const rows = db
      .prepare('SELECT * FROM captures ORDER BY created_at DESC, rowid DESC')
      .all();
    return rows.map(toDto);
  }

  function saveCapture({ title, filename, dataUrl, width = 0, height = 0 } = {}) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "dataUrl" must start with "data:image/png;base64,"');
    }

    const base64Part = dataUrl.slice(PNG_DATA_URL_PREFIX.length).replace(/\s+/g, '');
    if (!base64Part || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64Part)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Capture dataUrl contains invalid base64 payload');
    }

    const approxBytes = Math.floor((base64Part.length * 3) / 4);
    if (approxBytes > MAX_PNG_BYTES + 4) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Decoded PNG exceeds 1.5 MB limit');
    }

    const pngBuf = Buffer.from(base64Part, 'base64');
    if (pngBuf.length === 0 || pngBuf.length > MAX_PNG_BYTES) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Decoded PNG must be between 1 byte and 1.5 MB');
    }
    if (!isValidPngBuffer(pngBuf)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Decoded payload does not have a valid PNG header');
    }

    const id = `cap-${crypto.randomUUID().slice(0, 10)}`;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeFilename = sanitizeBaseName(filename, `capture-${stamp}-${id.slice(-4)}.png`);
    const targetRel = `captures/${safeFilename}`;

    const resolvedCapturesRoot = devGuard.resolveSafe('captures', { allowRoot: false });
    const resolvedFile = devGuard.resolveSafe(targetRel, { allowRoot: false });
    const normRoot = process.platform === 'win32'
      ? resolvedCapturesRoot.absPath.toLowerCase()
      : resolvedCapturesRoot.absPath;
    const normTarget = process.platform === 'win32'
      ? resolvedFile.absPath.toLowerCase()
      : resolvedFile.absPath;
    if (!normTarget.startsWith(normRoot + path.sep)) {
      throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Capture path must remain inside workspace/captures');
    }

    fs.mkdirSync(path.dirname(resolvedFile.absPath), { recursive: true });
    fs.writeFileSync(resolvedFile.absPath, pngBuf);

    const cleanTitle =
      typeof title === 'string' && title.trim()
        ? title.trim().slice(0, 140)
        : path.basename(resolvedFile.relPath, '.png');
    const cleanWidth = Number.isFinite(Number(width)) && Number(width) >= 0 ? Math.trunc(Number(width)) : 0;
    const cleanHeight = Number.isFinite(Number(height)) && Number(height) >= 0 ? Math.trunc(Number(height)) : 0;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO captures (
        id, title, file_path, width, height, size_bytes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, cleanTitle, resolvedFile.relPath, cleanWidth, cleanHeight, pngBuf.length, now);

    const row = db.prepare('SELECT * FROM captures WHERE id = ?').get(id);
    const capture = toDto(row);
    safeEmit('daily:capture', { action: 'saved', capture });
    return capture;
  }

  function getCaptureImage(id) {
    const row = db.prepare('SELECT * FROM captures WHERE id = ?').get(String(id || ''));
    if (!row) {
      throw makeHttpError(404, 'NOT_FOUND', `Capture "${id}" not found`);
    }
    const { absPath } = devGuard.resolveSafe(row.file_path, { allowRoot: false });
    if (!fs.existsSync(absPath)) {
      throw makeHttpError(404, 'NOT_FOUND', `Capture image file missing: ${row.file_path}`);
    }
    const buffer = fs.readFileSync(absPath);
    return {
      capture: toDto(row),
      buffer,
      mimeType: 'image/png'
    };
  }

  function deleteCapture(id) {
    const row = db.prepare('SELECT * FROM captures WHERE id = ?').get(String(id || ''));
    if (!row) {
      throw makeHttpError(404, 'NOT_FOUND', `Capture "${id}" not found`);
    }
    try {
      const { absPath } = devGuard.resolveSafe(row.file_path, { allowRoot: false });
      if (fs.existsSync(absPath)) {
        fs.unlinkSync(absPath);
      }
    } catch {
      // Ignore missing or already removed file when deleting record
    }
    db.prepare('DELETE FROM captures WHERE id = ?').run(row.id);
    safeEmit('daily:capture', { action: 'deleted', id: row.id });
    return { deleted: true, id: row.id };
  }

  return {
    listCaptures,
    saveCapture,
    getCaptureImage,
    deleteCapture
  };
}
