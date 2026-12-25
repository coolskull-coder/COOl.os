import crypto from 'node:crypto';

const ALLOWED_SETTINGS_KEYS = [
  'accessibility',
  'quick_settings',
  'weather_profile',
  'backup_policy',
  'multios_desk'
];

function makeError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function tableExists(db, tableName) {
  const row = db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row);
}

function getTableColumns(db, tableName) {
  return db
    .prepare(`PRAGMA table_info(${tableName})`)
    .all()
    .map((c) => c.name);
}

function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(',')}}`;
}

function normalizeSecretKey(secretKey) {
  if (Buffer.isBuffer(secretKey) && secretKey.length === 32) return secretKey;
  if (secretKey instanceof Uint8Array && secretKey.length === 32) return Buffer.from(secretKey);
  if (typeof secretKey === 'string' && /^[0-9a-fA-F]{64}$/.test(secretKey)) {
    return Buffer.from(secretKey, 'hex');
  }
  return crypto.createHash('sha256').update(String(secretKey || 'jarvis-sync-default'), 'utf8').digest();
}

function deriveSyncKey(secretKey, passphrase) {
  if (typeof passphrase === 'string' && passphrase.length > 0) {
    return crypto.createHash('sha256').update(`jarvis-sync:${passphrase}`, 'utf8').digest();
  }
  return normalizeSecretKey(secretKey);
}

export function createLocalSync({ db, secretKey, emit } = {}) {
  if (!db) throw new Error('createLocalSync requires db');
  const safeEmit = typeof emit === 'function' ? emit : () => {};
  const instanceSecret = normalizeSecretKey(secretKey);
  const instanceId = crypto.createHash('sha256').update(instanceSecret).digest('hex').slice(0, 16);

  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_revisions (
      id TEXT PRIMARY KEY,
      direction TEXT NOT NULL,
      checksum TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  function updateSyncMeta({ lastSyncAt, lastBundleChecksum }) {
    db.prepare(`
      INSERT INTO settings (key, value_json, updated_at)
      VALUES ('sync_meta', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `).run(
      JSON.stringify({ lastSyncAt, lastBundleChecksum }),
      lastSyncAt
    );
  }

  function getStatus() {
    const revCountRow = db.prepare('SELECT COUNT(*) AS c FROM sync_revisions').get();
    const metaRow = db.prepare("SELECT value_json FROM settings WHERE key = 'sync_meta'").get();
    let meta = {};
    if (metaRow?.value_json) {
      try {
        meta = JSON.parse(metaRow.value_json);
      } catch {
        meta = {};
      }
    }
    return {
      revisionCount: Number(revCountRow?.c || 0),
      lastSyncAt: meta.lastSyncAt || null,
      lastBundleChecksum: meta.lastBundleChecksum || null
    };
  }

  function exportBundle({ passphrase = '' } = {}) {
    const exportedAt = new Date().toISOString();
    const tables = {};

    if (tableExists(db, 'settings')) {
      const placeholders = ALLOWED_SETTINGS_KEYS.map(() => '?').join(', ');
      tables.settings = db
        .prepare(`SELECT key, value_json, updated_at FROM settings WHERE key IN (${placeholders}) ORDER BY key`)
        .all(...ALLOWED_SETTINGS_KEYS);
    }

    const entityTables = [
      { name: 'calendar_events', where: '' },
      { name: 'daily_tasks', where: '' },
      { name: 'clock_alarms', where: '' },
      { name: 'clock_world_cities', where: '' },
      { name: 'clipboard_items', where: 'WHERE pinned = 1' },
      { name: 'office_docs', where: '' },
      { name: 'office_sheets', where: '' },
      { name: 'artboards', where: '' }
    ];

    for (const tbl of entityTables) {
      if (!tableExists(db, tbl.name)) continue;
      tables[tbl.name] = db.prepare(`SELECT * FROM ${tbl.name} ${tbl.where}`).all();
    }

    const payload = {
      exportedAt,
      tables
    };
    const canonical = canonicalStringify(payload);
    const checksum = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const hmacKey = deriveSyncKey(instanceSecret, passphrase);
    const hmac = crypto.createHmac('sha256', hmacKey).update(checksum, 'utf8').digest('hex');
    const hmacMode = passphrase ? 'passphrase' : 'instance';

    const revId = `sync_${crypto.randomUUID().slice(0, 12)}`;
    db.prepare(`
      INSERT INTO sync_revisions (id, direction, checksum, summary_json, created_at)
      VALUES (?, 'export', ?, ?, ?)
    `).run(revId, checksum, JSON.stringify({ tables: Object.keys(tables) }), exportedAt);
    updateSyncMeta({ lastSyncAt: exportedAt, lastBundleChecksum: checksum });

    return {
      version: 1,
      instanceId,
      hmacMode,
      exportedAt,
      checksum,
      hmac,
      payload
    };
  }

  function mergeRowsForTable(tableName, rows, pkCol) {
    if (!Array.isArray(rows) || !tableExists(db, tableName)) {
      return { imported: 0, updated: 0, skipped: 0 };
    }
    const cols = getTableColumns(db, tableName);
    const colSet = new Set(cols);
    let imported = 0;
    let updated = 0;
    let skipped = 0;

    for (const row of rows) {
      if (!row || typeof row !== 'object') {
        skipped += 1;
        continue;
      }
      const pkVal = row[pkCol];
      if (!pkVal) {
        skipped += 1;
        continue;
      }

      if (tableName === 'settings' && !ALLOWED_SETTINGS_KEYS.includes(pkVal)) {
        skipped += 1;
        continue;
      }
      if (tableName === 'clipboard_items' && Number(row.pinned) !== 1) {
        skipped += 1;
        continue;
      }

      const validCols = Object.keys(row).filter((c) => colSet.has(c));
      if (!validCols.includes(pkCol)) {
        skipped += 1;
        continue;
      }

      const existing = db.prepare(`SELECT * FROM ${tableName} WHERE ${pkCol} = ?`).get(pkVal);
      if (!existing) {
        const colSql = validCols.join(', ');
        const qSql = validCols.map(() => '?').join(', ');
        db.prepare(`INSERT INTO ${tableName} (${colSql}) VALUES (${qSql})`).run(
          ...validCols.map((c) => row[c])
        );
        imported += 1;
        continue;
      }

      const incomingTs = String(row.updated_at || row.created_at || '');
      const existingTs = String(existing.updated_at || existing.created_at || '');
      if (incomingTs > existingTs) {
        const updateCols = validCols.filter((c) => c !== pkCol);
        if (updateCols.length === 0) {
          skipped += 1;
          continue;
        }
        const setSql = updateCols.map((c) => `${c} = ?`).join(', ');
        db.prepare(`UPDATE ${tableName} SET ${setSql} WHERE ${pkCol} = ?`).run(
          ...updateCols.map((c) => row[c]),
          pkVal
        );
        updated += 1;
      } else {
        skipped += 1;
      }
    }

    return { imported, updated, skipped };
  }

  function importBundle({ bundle, passphrase = '' } = {}) {
    if (!bundle || typeof bundle !== 'object' || bundle.version !== 1 || !bundle.payload || typeof bundle.payload !== 'object') {
      throw makeError(400, 'INVALID_SYNC_BUNDLE', 'Sync bundle is malformed or unsupported version');
    }
    if (typeof bundle.checksum !== 'string' || !/^[0-9a-f]{64}$/i.test(bundle.checksum)) {
      throw makeError(400, 'INVALID_SYNC_BUNDLE', 'Sync bundle missing valid SHA-256 checksum');
    }
    if (typeof bundle.hmac !== 'string' || !/^[0-9a-f]{64}$/i.test(bundle.hmac)) {
      throw makeError(400, 'INVALID_SYNC_BUNDLE', 'Sync bundle missing valid HMAC signature');
    }

    const expectedChecksum = crypto
      .createHash('sha256')
      .update(canonicalStringify(bundle.payload), 'utf8')
      .digest('hex');

    if (expectedChecksum.toLowerCase() !== bundle.checksum.toLowerCase()) {
      throw makeError(400, 'INVALID_SYNC_BUNDLE', 'Sync bundle checksum verification failed');
    }

    const shouldVerifyHmac =
      Boolean(passphrase) ||
      bundle.hmacMode === 'passphrase' ||
      !bundle.instanceId ||
      bundle.instanceId === instanceId;

    if (shouldVerifyHmac) {
      const hmacKey = deriveSyncKey(instanceSecret, passphrase);
      const expectedHmac = crypto
        .createHmac('sha256', hmacKey)
        .update(expectedChecksum, 'utf8')
        .digest('hex');
      const a = Buffer.from(expectedHmac, 'hex');
      const b = Buffer.from(bundle.hmac, 'hex');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        throw makeError(400, 'INVALID_SYNC_BUNDLE', 'Sync bundle HMAC verification failed');
      }
    }

    const tables = bundle.payload.tables && typeof bundle.payload.tables === 'object' ? bundle.payload.tables : {};
    const allowlist = [
      ['settings', 'key'],
      ['calendar_events', 'id'],
      ['daily_tasks', 'id'],
      ['clock_alarms', 'id'],
      ['clock_world_cities', 'id'],
      ['clipboard_items', 'id'],
      ['office_docs', 'id'],
      ['office_sheets', 'id'],
      ['artboards', 'id']
    ];

    let imported = 0;
    let updated = 0;
    let skipped = 0;

    db.exec('BEGIN');
    try {
      for (const [tableName, pkCol] of allowlist) {
        if (!Array.isArray(tables[tableName])) continue;
        const stats = mergeRowsForTable(tableName, tables[tableName], pkCol);
        imported += stats.imported;
        updated += stats.updated;
        skipped += stats.skipped;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const now = new Date().toISOString();
    const revId = `sync_${crypto.randomUUID().slice(0, 12)}`;
    db.prepare(`
      INSERT INTO sync_revisions (id, direction, checksum, summary_json, created_at)
      VALUES (?, 'import', ?, ?, ?)
    `).run(revId, expectedChecksum, JSON.stringify({ imported, updated, skipped }), now);
    updateSyncMeta({ lastSyncAt: now, lastBundleChecksum: expectedChecksum });

    const result = {
      imported,
      updated,
      skipped,
      checksum: expectedChecksum
    };
    safeEmit('daily:sync_completed', result);
    return result;
  }

  return {
    getStatus,
    exportBundle,
    importBundle
  };
}
