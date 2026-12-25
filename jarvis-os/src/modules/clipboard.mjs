import crypto from 'node:crypto';
import { classifySensitivity } from '../core/permission-vault.mjs';

const MAX_UNPINNED_ITEMS = 100;
const MAX_CLIPBOARD_BYTES = 256 * 1024;
const ALLOWED_KINDS = new Set(['text', 'code', 'url', 'snippet', 'json']);

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function makePreview(text) {
  const singleLine = String(text || '').replace(/\s+/g, ' ').trim();
  if (singleLine.length <= 120) return singleLine;
  return `${singleLine.slice(0, 117)}...`;
}

function toDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    content: row.content,
    kind: row.kind,
    sourceApp: row.source_app,
    pinned: Number(row.pinned) === 1,
    preview: row.preview,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function createClipboardModule({ db, permissionVault = null, emit = () => {} } = {}) {
  if (!db) {
    throw new Error('db is required');
  }
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  db.exec(`
    CREATE TABLE IF NOT EXISTS clipboard_items (
      id TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'text',
      source_app TEXT NOT NULL DEFAULT 'desktop',
      pinned INTEGER NOT NULL DEFAULT 0,
      preview TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  function pruneUnpinned() {
    const rows = db
      .prepare(
        `SELECT id FROM clipboard_items
         WHERE pinned = 0
         ORDER BY updated_at DESC, rowid DESC`
      )
      .all();
    if (rows.length <= MAX_UNPINNED_ITEMS) return;
    const delStmt = db.prepare('DELETE FROM clipboard_items WHERE id = ?');
    for (let i = MAX_UNPINNED_ITEMS; i < rows.length; i += 1) {
      delStmt.run(rows[i].id);
    }
  }

  function listItems(query = '') {
    const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
    const rows = db
      .prepare(
        `SELECT * FROM clipboard_items
         ORDER BY pinned DESC, updated_at DESC, rowid DESC`
      )
      .all();
    const mapped = rows.map(toDto);
    if (!q) return mapped;
    return mapped.filter(
      (item) =>
        item.content.toLowerCase().includes(q) ||
        item.sourceApp.toLowerCase().includes(q) ||
        item.kind.toLowerCase().includes(q)
    );
  }

  function addItem({ content, kind = 'text', sourceApp = 'desktop', pinned = false } = {}) {
    if (typeof content !== 'string' || content.length === 0) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "content" must be a non-empty string');
    }
    if (Buffer.byteLength(content, 'utf8') > MAX_CLIPBOARD_BYTES) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Clipboard content exceeds 256 KB limit');
    }

    const cleanSourceApp =
      typeof sourceApp === 'string' && sourceApp.trim() ? sourceApp.trim() : 'desktop';
    if (cleanSourceApp.toLowerCase() === 'secrets-vault') {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Clipboard capture from secrets-vault is not allowed');
    }

    const classifier =
      permissionVault && typeof permissionVault.classifySensitivity === 'function'
        ? permissionVault.classifySensitivity
        : classifySensitivity;
    const check = classifier({
      action: 'clipboard.copy',
      target: cleanSourceApp,
      payload: content
    });
    if (check?.blocked && (check.category === 'payment' || check.category === 'personal')) {
      throw makeHttpError(
        403,
        'DENIED_BY_POLICY',
        check.reason || `Sensitive ${check.category} data is excluded from clipboard history`
      );
    }

    const cleanKind =
      typeof kind === 'string' && ALLOWED_KINDS.has(kind.trim().toLowerCase())
        ? kind.trim().toLowerCase()
        : 'text';
    const isPinned = Boolean(pinned);
    const id = `clip-${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const preview = makePreview(content);

    db.prepare(
      `INSERT INTO clipboard_items (
        id, content, kind, source_app, pinned, preview, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, content, cleanKind, cleanSourceApp, isPinned ? 1 : 0, preview, now, now);

    if (!isPinned) {
      pruneUnpinned();
    }

    const row = db.prepare('SELECT * FROM clipboard_items WHERE id = ?').get(id);
    const item = toDto(row);
    safeEmit('daily:clipboard', { action: 'added', item });
    return item;
  }

  function setPinned(id, pinned) {
    if (typeof pinned !== 'boolean') {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "pinned" must be a boolean');
    }
    const existing = db.prepare('SELECT * FROM clipboard_items WHERE id = ?').get(String(id || ''));
    if (!existing) {
      throw makeHttpError(404, 'NOT_FOUND', `Clipboard item "${id}" not found`);
    }
    const now = new Date().toISOString();
    db.prepare('UPDATE clipboard_items SET pinned = ?, updated_at = ? WHERE id = ?').run(
      pinned ? 1 : 0,
      now,
      existing.id
    );
    if (!pinned) {
      pruneUnpinned();
    }
    const row = db.prepare('SELECT * FROM clipboard_items WHERE id = ?').get(existing.id);
    const item = toDto(row);
    safeEmit('daily:clipboard', { action: 'updated', item });
    return item;
  }

  function deleteItem(id) {
    const existing = db.prepare('SELECT id FROM clipboard_items WHERE id = ?').get(String(id || ''));
    if (!existing) {
      throw makeHttpError(404, 'NOT_FOUND', `Clipboard item "${id}" not found`);
    }
    db.prepare('DELETE FROM clipboard_items WHERE id = ?').run(existing.id);
    safeEmit('daily:clipboard', { action: 'deleted', id: existing.id });
    return { deleted: true, id: existing.id };
  }

  function clearUnpinned() {
    const info = db.prepare('DELETE FROM clipboard_items WHERE pinned = 0').run();
    const clearedCount = Number(info.changes ?? 0);
    safeEmit('daily:clipboard', { action: 'cleared', clearedCount });
    return { clearedCount };
  }

  return {
    listItems,
    addItem,
    setPinned,
    deleteItem,
    clearUnpinned
  };
}
