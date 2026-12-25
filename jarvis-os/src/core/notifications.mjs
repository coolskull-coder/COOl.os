import crypto from 'node:crypto';

const VALID_PRIORITIES = new Set(['low', 'normal', 'high', 'urgent']);

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function mapNotificationRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    source: row.source,
    title: row.title,
    body: row.body,
    priority: row.priority,
    actionView: row.action_view ?? null,
    read: Boolean(row.read),
    suppressedByDnd: Boolean(row.suppressed_by_dnd),
    createdAt: row.created_at
  };
}

export function createNotifications({ db, emit, quickSettings } = {}) {
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  db.exec(`
    CREATE TABLE IF NOT EXISTS os_notifications (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'normal',
      action_view TEXT,
      read INTEGER NOT NULL DEFAULT 0,
      suppressed_by_dnd INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);

  function isDndEnabled() {
    if (quickSettings && typeof quickSettings.getSettings === 'function') {
      return Boolean(quickSettings.getSettings().focusMode);
    }
    const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('quick_settings');
    if (!row) return false;
    try {
      const parsed = JSON.parse(row.value_json);
      return Boolean(parsed.focusMode);
    } catch {
      return false;
    }
  }

  function getUnreadCount() {
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM os_notifications WHERE read = 0').get();
    return Number(row?.cnt ?? 0);
  }

  function listNotifications({ limit = 100 } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Number(limit) || 100));
    const rows = db
      .prepare('SELECT * FROM os_notifications ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(safeLimit);

    return {
      notifications: rows.map(mapNotificationRow),
      unreadCount: getUnreadCount(),
      dndEnabled: isDndEnabled()
    };
  }

  function push({ source = 'system', title, body = '', priority = 'normal', actionView = null } = {}) {
    if (typeof title !== 'string' || !title.trim()) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Notification "title" must be a non-empty string');
    }
    if (typeof source !== 'string' || !source.trim()) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Notification "source" must be a non-empty string');
    }
    if (body !== undefined && body !== null && typeof body !== 'string') {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Notification "body" must be a string');
    }
    const normalizedPriority = String(priority || 'normal').toLowerCase();
    if (!VALID_PRIORITIES.has(normalizedPriority)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Notification "priority" must be low, normal, high, or urgent');
    }
    if (actionView !== null && actionView !== undefined && typeof actionView !== 'string') {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Notification "actionView" must be a string or null');
    }

    const dndEnabled = isDndEnabled();
    const suppressedByDnd = dndEnabled ? 1 : 0;
    const showBanner = !dndEnabled;
    const id = `ntf_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const cleanActionView = actionView && actionView.trim() ? actionView.trim() : null;

    db.prepare(`
      INSERT INTO os_notifications (id, source, title, body, priority, action_view, read, suppressed_by_dnd, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(
      id,
      source.trim().slice(0, 64),
      title.trim().slice(0, 200),
      String(body || '').slice(0, 2000),
      normalizedPriority,
      cleanActionView,
      suppressedByDnd,
      now
    );

    const row = db.prepare('SELECT * FROM os_notifications WHERE id = ?').get(id);
    const notification = mapNotificationRow(row);
    const unreadCount = getUnreadCount();

    safeEmit('daily:notification', {
      notification,
      showBanner,
      unreadCount,
      dndEnabled
    });

    return {
      notification,
      showBanner
    };
  }

  function markRead(id) {
    const existing = db.prepare('SELECT * FROM os_notifications WHERE id = ?').get(id);
    if (!existing) {
      throw makeHttpError(404, 'NOT_FOUND', `Notification "${id}" not found`);
    }
    db.prepare('UPDATE os_notifications SET read = 1 WHERE id = ?').run(id);
    const updated = db.prepare('SELECT * FROM os_notifications WHERE id = ?').get(id);
    return {
      notification: mapNotificationRow(updated)
    };
  }

  function markAllRead() {
    const result = db.prepare('UPDATE os_notifications SET read = 1 WHERE read = 0').run();
    return {
      updatedCount: Number(result?.changes ?? 0)
    };
  }

  function dismiss(id) {
    const result = db.prepare('DELETE FROM os_notifications WHERE id = ?').run(id);
    if (!result || Number(result.changes) === 0) {
      throw makeHttpError(404, 'NOT_FOUND', `Notification "${id}" not found`);
    }
    return {
      deleted: true,
      id
    };
  }

  function clearAll() {
    const result = db.prepare('DELETE FROM os_notifications').run();
    return {
      clearedCount: Number(result?.changes ?? 0)
    };
  }

  return {
    listNotifications,
    push,
    markRead,
    markAllRead,
    dismiss,
    clearAll,
    isDndEnabled
  };
}
