import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createDevModule } from './dev.mjs';

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function lstatSafe(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch {
    return null;
  }
}

function getDirBytes(dirPath) {
  let total = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    try {
      const st = fs.lstatSync(full);
      if (st.isDirectory()) {
        total += getDirBytes(full);
      } else if (st.isFile()) {
        total += st.size;
      }
    } catch {
      // ignore transient files
    }
  }
  return total;
}

function movePathSync(srcPath, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  try {
    fs.renameSync(srcPath, destPath);
  } catch (err) {
    if (err && (err.code === 'EXDEV' || err.code === 'EPERM')) {
      const st = fs.lstatSync(srcPath);
      if (st.isDirectory()) {
        fs.cpSync(srcPath, destPath, { recursive: true });
        fs.rmSync(srcPath, { recursive: true, force: true });
      } else {
        fs.copyFileSync(srcPath, destPath);
        fs.unlinkSync(srcPath);
      }
    } else {
      throw err;
    }
  }
}

function toDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    originalPath: row.original_path,
    name: row.name,
    itemType: row.item_type,
    sizeBytes: Number(row.size_bytes ?? 0),
    deletedAt: row.deleted_at
  };
}

export function createTrashModule({ db, dataDir, workspaceDir, dev = null, emit = () => {} } = {}) {
  if (!db) {
    throw new Error('db is required');
  }
  if (!dataDir && !workspaceDir) {
    throw new Error('dataDir or workspaceDir is required');
  }

  const resolvedDataDir = path.resolve(dataDir || path.dirname(workspaceDir));
  const trashDir = path.join(resolvedDataDir, 'trash');
  fs.mkdirSync(trashDir, { recursive: true });

  const devGuard = dev && typeof dev.resolveSafe === 'function'
    ? dev
    : createDevModule({ workspaceDir: workspaceDir || path.join(resolvedDataDir, 'workspace') });
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  db.exec(`
    CREATE TABLE IF NOT EXISTS trash_items (
      id TEXT PRIMARY KEY,
      original_path TEXT NOT NULL,
      name TEXT NOT NULL,
      item_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      storage_path TEXT NOT NULL,
      deleted_at TEXT NOT NULL
    );
  `);

  function listItems() {
    const rows = db
      .prepare('SELECT * FROM trash_items ORDER BY deleted_at DESC, rowid DESC')
      .all();
    return rows.map(toDto);
  }

  function moveToTrash(relPath) {
    const { absPath, relPath: normRel } = devGuard.resolveSafe(relPath, { allowRoot: false });
    const stat = lstatSafe(absPath);
    if (!stat) {
      throw makeHttpError(404, 'NOT_FOUND', `Path not found in workspace: ${normRel}`);
    }

    const itemType = stat.isDirectory() ? 'dir' : 'file';
    const sizeBytes = itemType === 'dir' ? getDirBytes(absPath) : Number(stat.size ?? 0);
    const id = `trash-${crypto.randomUUID().slice(0, 10)}`;
    const storagePath = path.join(trashDir, id);
    const name = path.basename(normRel);
    const deletedAt = new Date().toISOString();

    movePathSync(absPath, storagePath);

    db.prepare(
      `INSERT INTO trash_items (
        id, original_path, name, item_type, size_bytes, storage_path, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, normRel, name, itemType, sizeBytes, storagePath, deletedAt);

    const row = db.prepare('SELECT * FROM trash_items WHERE id = ?').get(id);
    const item = toDto(row);
    safeEmit('daily:trash', { action: 'moved', item });
    return { item };
  }

  function resolveNonCollidingTarget(desiredRel, itemType) {
    const initial = devGuard.resolveSafe(desiredRel, { allowRoot: false });
    if (!lstatSafe(initial.absPath)) {
      return initial;
    }

    const parsed = path.posix.parse(initial.relPath);
    const ext = itemType === 'dir' ? '' : parsed.ext;
    const stem = itemType === 'dir' ? parsed.base : parsed.name;

    for (let i = 1; i <= 9999; i += 1) {
      const candidateName = `${stem} (restored ${i})${ext}`;
      const candidateRel = parsed.dir ? `${parsed.dir}/${candidateName}` : candidateName;
      const resolved = devGuard.resolveSafe(candidateRel, { allowRoot: false });
      if (!lstatSafe(resolved.absPath)) {
        return resolved;
      }
    }
    throw makeHttpError(409, 'CONFLICT', `Unable to find non-colliding restore path for ${desiredRel}`);
  }

  function restoreItem(id, targetPath) {
    const row = db.prepare('SELECT * FROM trash_items WHERE id = ?').get(String(id || ''));
    if (!row) {
      throw makeHttpError(404, 'NOT_FOUND', `Trash item "${id}" not found`);
    }

    const desiredRel =
      typeof targetPath === 'string' && targetPath.trim() ? targetPath.trim() : row.original_path;
    const resolvedTarget = resolveNonCollidingTarget(desiredRel, row.item_type);

    if (!lstatSafe(row.storage_path)) {
      throw makeHttpError(404, 'NOT_FOUND', `Trashed payload missing on disk for "${id}"`);
    }

    movePathSync(row.storage_path, resolvedTarget.absPath);
    db.prepare('DELETE FROM trash_items WHERE id = ?').run(row.id);

    const item = toDto(row);
    safeEmit('daily:trash', { action: 'restored', id: row.id, restoredPath: resolvedTarget.relPath });
    return {
      restoredPath: resolvedTarget.relPath,
      item
    };
  }

  function purgeItem(id) {
    const row = db.prepare('SELECT * FROM trash_items WHERE id = ?').get(String(id || ''));
    if (!row) {
      throw makeHttpError(404, 'NOT_FOUND', `Trash item "${id}" not found`);
    }
    if (lstatSafe(row.storage_path)) {
      fs.rmSync(row.storage_path, { recursive: true, force: true });
    }
    db.prepare('DELETE FROM trash_items WHERE id = ?').run(row.id);
    safeEmit('daily:trash', { action: 'purged', id: row.id });
    return { purged: true, id: row.id };
  }

  function emptyTrash() {
    const rows = db.prepare('SELECT id, storage_path FROM trash_items').all();
    for (const row of rows) {
      if (lstatSafe(row.storage_path)) {
        fs.rmSync(row.storage_path, { recursive: true, force: true });
      }
    }
    const info = db.prepare('DELETE FROM trash_items').run();
    const purgedCount = Number(info.changes ?? rows.length);
    safeEmit('daily:trash', { action: 'emptied', purgedCount });
    return { purgedCount };
  }

  return {
    listItems,
    moveToTrash,
    restoreItem,
    purgeItem,
    emptyTrash
  };
}
