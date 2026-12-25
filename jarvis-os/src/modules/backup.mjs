import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

const EXCLUDED_TABLES = new Set([
  'backup_snapshots',
  'personal_vault_meta',
  'personal_vault_items',
  'sqlite_sequence',
  'sqlite_stat1'
]);

const SENSITIVE_FILE_RE = /(^|[\\/])(personal[-_\s]?vault|private|secrets?|\.env(\.[^\\/]+)?|id_rsa|id_ed25519)([\\/]|$)|\.(pem|key|pfx|p12)$/i;

// Parent-before-child ordering to satisfy PRAGMA foreign_keys = ON cleanly
const FK_SAFE_TABLE_ORDER = [
  'settings',
  'ai_providers',
  'local_models',
  'datasets',
  'training_jobs',
  'artboards',
  'office_docs',
  'office_sheets',
  'security_targets',
  'security_reports',
  'external_apps',
  'app_runs',
  'automation_runs',
  'network_audit',
  'coding_agents',
  'manager_missions',
  'manager_delegations',
  'paired_devices',
  'companion_notifications',
  'failover_snapshots',
  'ai_permission_requests',
  'multios_history',
  'os_notifications',
  'clock_world_cities',
  'clock_alarms',
  'clock_timers',
  'calendar_events',
  'daily_tasks',
  'clipboard_items',
  'captures',
  'trash_items',
  'semantic_chunks',
  'sync_revisions'
];

function isSameOrInside(targetPath, rootPath) {
  const normTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
  const normRoot = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath;
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  return normTarget.startsWith(prefix);
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function quoteIdent(ident) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(ident)) {
    throw makeHttpError(400, 'VALIDATION_ERROR', `Invalid SQL identifier: ${ident}`);
  }
  return `"${ident}"`;
}

function walkWorkspaceFiles(workspaceDir) {
  if (!workspaceDir || !fs.existsSync(workspaceDir)) return [];
  const root = fs.realpathSync(workspaceDir);
  const visited = new Set([process.platform === 'win32' ? root.toLowerCase() : root]);
  const files = [];

  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      let real;
      try {
        real = fs.realpathSync(full);
      } catch {
        continue;
      }
      if (!isSameOrInside(real, root)) continue;
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (SENSITIVE_FILE_RE.test(rel)) continue;

      const stat = fs.statSync(real);
      if (stat.isDirectory()) {
        const key = process.platform === 'win32' ? real.toLowerCase() : real;
        if (visited.has(key)) continue;
        visited.add(key);
        walk(full);
      } else if (stat.isFile()) {
        files.push({
          relPath: rel,
          absPath: real,
          size: stat.size
        });
      }
    }
  }

  walk(root);
  return files;
}

function resolveSnapshotSubpath(baseDir, relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.includes('\0')) {
    throw makeHttpError(400, 'CHECKSUM_MISMATCH', 'Invalid snapshot file path in manifest');
  }
  if (/^[a-zA-Z]:/.test(relPath) || path.isAbsolute(relPath) || relPath.startsWith('\\\\')) {
    throw makeHttpError(400, 'CHECKSUM_MISMATCH', 'Unsafe absolute file path in snapshot manifest');
  }
  const normalized = relPath.split('/').join(path.sep);
  const target = path.resolve(baseDir, normalized);
  if (!isSameOrInside(target, baseDir) || path.resolve(baseDir) === target) {
    throw makeHttpError(400, 'CHECKSUM_MISMATCH', 'Snapshot file path escapes snapshot directory');
  }
  return target;
}

export function createBackupManager({
  db,
  dataDir,
  workspaceDir,
  dev = null,
  emit = () => {}
} = {}) {
  if (!db) throw new Error('db is required');
  if (!dataDir) throw new Error('dataDir is required');
  if (!workspaceDir) throw new Error('workspaceDir is required');

  const safeEmit = typeof emit === 'function' ? emit : () => {};
  const backupsRoot = path.resolve(dataDir, 'backups');
  fs.mkdirSync(backupsRoot, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });

  db.exec(`
    CREATE TABLE IF NOT EXISTS backup_snapshots (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      snapshot_dir TEXT NOT NULL,
      file_count INTEGER NOT NULL,
      total_bytes INTEGER NOT NULL,
      manifest_sha256 TEXT NOT NULL,
      tables_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  let autoTimer = null;

  function getPolicy() {
    const defaults = { maxSnapshots: 10, autoIntervalMinutes: 0 };
    const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('backup_policy');
    if (!row) return defaults;
    try {
      const parsed = JSON.parse(row.value_json);
      const maxSnapshots = Number.isInteger(Number(parsed.maxSnapshots))
        ? Math.max(1, Math.min(100, Number(parsed.maxSnapshots)))
        : defaults.maxSnapshots;
      const autoIntervalMinutes = Number.isInteger(Number(parsed.autoIntervalMinutes))
        ? Math.max(0, Math.min(1440, Number(parsed.autoIntervalMinutes)))
        : defaults.autoIntervalMinutes;
      return { maxSnapshots, autoIntervalMinutes };
    } catch {
      return defaults;
    }
  }

  function scheduleAutoBackup() {
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
    const policy = getPolicy();
    if (policy.autoIntervalMinutes > 0) {
      autoTimer = setInterval(() => {
        try {
          createSnapshot({ label: 'Scheduled Auto-Backup' });
        } catch {
          // Best-effort background schedule
        }
      }, policy.autoIntervalMinutes * 60_000);
      autoTimer.unref();
    }
  }

  function updatePolicy(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Backup policy patch must be an object');
    }
    const current = getPolicy();
    const next = { ...current };

    if (Object.prototype.hasOwnProperty.call(patch, 'maxSnapshots')) {
      const n = Number(patch.maxSnapshots);
      if (!Number.isInteger(n) || n < 1 || n > 100) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'maxSnapshots must be an integer between 1 and 100');
      }
      next.maxSnapshots = n;
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'autoIntervalMinutes')) {
      const n = Number(patch.autoIntervalMinutes);
      if (!Number.isInteger(n) || n < 0 || n > 1440) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'autoIntervalMinutes must be an integer between 0 and 1440');
      }
      next.autoIntervalMinutes = n;
    }

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES ('backup_policy', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(JSON.stringify(next), now);

    enforceRetention(next.maxSnapshots);
    scheduleAutoBackup();
    return next;
  }

  function rowToDto(row) {
    let tables = [];
    try {
      tables = JSON.parse(row.tables_json);
    } catch {
      tables = [];
    }
    return {
      id: row.id,
      label: row.label,
      snapshotDir: row.snapshot_dir,
      fileCount: Number(row.file_count ?? 0),
      totalBytes: Number(row.total_bytes ?? 0),
      manifestSha256: row.manifest_sha256,
      tables,
      createdAt: row.created_at
    };
  }

  function getLatestSnapshot() {
    const row = db
      .prepare('SELECT * FROM backup_snapshots ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get();
    return row ? rowToDto(row) : null;
  }

  function listSnapshots() {
    const rows = db
      .prepare('SELECT * FROM backup_snapshots ORDER BY created_at DESC, rowid DESC')
      .all();
    return {
      snapshots: rows.map(rowToDto),
      policy: getPolicy()
    };
  }

  function removeSnapshotDirAndRow(row) {
    db.prepare('DELETE FROM backup_snapshots WHERE id = ?').run(row.id);
    if (row.snapshot_dir && isSameOrInside(path.resolve(row.snapshot_dir), backupsRoot)) {
      fs.rmSync(row.snapshot_dir, { recursive: true, force: true });
    }
  }

  function enforceRetention(maxSnapshots = getPolicy().maxSnapshots) {
    const rows = db
      .prepare('SELECT * FROM backup_snapshots ORDER BY created_at DESC, rowid DESC')
      .all();
    if (rows.length <= maxSnapshots) return 0;
    let deleted = 0;
    for (let i = maxSnapshots; i < rows.length; i++) {
      removeSnapshotDirAndRow(rows[i]);
      deleted += 1;
    }
    return deleted;
  }

  function getExportableTableNames() {
    const existing = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name)
      .filter((name) => !name.startsWith('sqlite_') && !name.startsWith('personal_vault_') && !EXCLUDED_TABLES.has(name));

    const existingSet = new Set(existing);
    const ordered = [];
    for (const name of FK_SAFE_TABLE_ORDER) {
      if (existingSet.has(name)) {
        ordered.push(name);
        existingSet.delete(name);
      }
    }
    for (const name of Array.from(existingSet).sort()) {
      ordered.push(name);
    }
    return ordered;
  }

  function exportDbTables() {
    const tableNames = getExportableTableNames();
    const tables = {};
    for (const tableName of tableNames) {
      const rows = db.prepare(`SELECT * FROM ${quoteIdent(tableName)}`).all();
      if (tableName === 'ai_providers') {
        tables[tableName] = rows.map((r) => ({
          ...r,
          api_key_enc: null
        }));
      } else if (tableName === 'settings') {
        tables[tableName] = rows.filter((r) => !String(r.key || '').startsWith('personal_vault_'));
      } else {
        tables[tableName] = rows;
      }
    }
    return { tableNames, tables };
  }

  function createSnapshot({ label } = {}) {
    const cleanLabel =
      typeof label === 'string' && label.trim()
        ? label.trim().slice(0, 120)
        : `Snapshot ${new Date().toISOString()}`;
    const id = `snap_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const snapshotDir = path.join(backupsRoot, id);
    const filesDir = path.join(snapshotDir, 'files');
    fs.mkdirSync(filesDir, { recursive: true });

    const workspaceFiles = walkWorkspaceFiles(workspaceDir);
    const manifestFiles = [];
    let totalBytes = 0;

    for (const f of workspaceFiles) {
      const buf = fs.readFileSync(f.absPath);
      const digest = sha256Buffer(buf);
      const destPath = resolveSnapshotSubpath(filesDir, f.relPath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, buf);
      totalBytes += buf.length;
      manifestFiles.push({
        path: f.relPath,
        size: buf.length,
        sha256: digest
      });
    }

    const { tableNames, tables } = exportDbTables();
    const dbPayload = JSON.stringify({ version: 1, tables }, null, 2);
    const dbSnapshotPath = path.join(snapshotDir, 'db-snapshot.json');
    fs.writeFileSync(dbSnapshotPath, dbPayload, 'utf8');
    const dbSnapshotSha256 = sha256Buffer(Buffer.from(dbPayload, 'utf8'));

    const createdAt = new Date().toISOString();
    const manifest = {
      version: 1,
      id,
      label: cleanLabel,
      createdAt,
      files: manifestFiles,
      dbSnapshot: {
        file: 'db-snapshot.json',
        sha256: dbSnapshotSha256,
        tables: tableNames
      }
    };
    const manifestJson = JSON.stringify(manifest, null, 2);
    fs.writeFileSync(path.join(snapshotDir, 'manifest.json'), manifestJson, 'utf8');
    const manifestSha256 = sha256Buffer(Buffer.from(manifestJson, 'utf8'));

    db.prepare(
      `INSERT INTO backup_snapshots (
        id, label, snapshot_dir, file_count, total_bytes, manifest_sha256, tables_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      cleanLabel,
      snapshotDir,
      manifestFiles.length,
      totalBytes,
      manifestSha256,
      JSON.stringify(tableNames),
      createdAt
    );

    enforceRetention();

    const dto = rowToDto(db.prepare('SELECT * FROM backup_snapshots WHERE id = ?').get(id));
    safeEmit('daily:backup_created', dto);
    return dto;
  }

  function loadSnapshotRecord(id) {
    if (!id || typeof id !== 'string') {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Snapshot id is required');
    }
    const row = db.prepare('SELECT * FROM backup_snapshots WHERE id = ?').get(id);
    if (!row) {
      throw makeHttpError(404, 'NOT_FOUND', `Backup snapshot not found: ${id}`);
    }
    const manifestPath = path.join(row.snapshot_dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw makeHttpError(400, 'CHECKSUM_MISMATCH', 'Snapshot manifest.json is missing');
    }
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      throw makeHttpError(400, 'CHECKSUM_MISMATCH', 'Snapshot manifest.json is corrupted');
    }
    return { row, manifest };
  }

  function diffSnapshot(id) {
    const { manifest } = loadSnapshotRecord(id);
    const snapMap = new Map((manifest.files || []).map((f) => [f.path, f]));
    const liveFiles = walkWorkspaceFiles(workspaceDir);
    const liveMap = new Map();

    for (const lf of liveFiles) {
      liveMap.set(lf.relPath, {
        path: lf.relPath,
        size: lf.size,
        sha256: sha256File(lf.absPath)
      });
    }

    const added = [];
    const modified = [];
    const deleted = [];

    for (const [relPath, liveInfo] of liveMap.entries()) {
      const snapInfo = snapMap.get(relPath);
      if (!snapInfo) {
        added.push({ path: relPath, size: liveInfo.size });
      } else if (snapInfo.sha256 !== liveInfo.sha256 || snapInfo.size !== liveInfo.size) {
        modified.push({
          path: relPath,
          snapshotSize: snapInfo.size,
          liveSize: liveInfo.size
        });
      }
    }

    for (const [relPath, snapInfo] of snapMap.entries()) {
      if (!liveMap.has(relPath)) {
        deleted.push({ path: relPath, size: snapInfo.size });
      }
    }

    return {
      snapshotId: id,
      added,
      modified,
      deleted
    };
  }

  function restoreSnapshot(id) {
    const { row, manifest } = loadSnapshotRecord(id);
    const manifestRaw = fs.readFileSync(path.join(row.snapshot_dir, 'manifest.json'));
    if (sha256Buffer(manifestRaw) !== row.manifest_sha256) {
      throw makeHttpError(400, 'CHECKSUM_MISMATCH', 'Checksum mismatch for manifest.json');
    }
    const filesDir = path.join(row.snapshot_dir, 'files');

    // Phase 1: Atomic SHA-256 pre-verification BEFORE mutating workspaceDir or DB
    const verifiedFiles = [];
    let verifiedChecksums = 0;

    for (const entry of manifest.files || []) {
      const snapFilePath = resolveSnapshotSubpath(filesDir, entry.path);
      if (!fs.existsSync(snapFilePath)) {
        throw makeHttpError(400, 'CHECKSUM_MISMATCH', `Missing snapshot file: ${entry.path}`);
      }
      const buf = fs.readFileSync(snapFilePath);
      const actualSha = sha256Buffer(buf);
      if (actualSha !== entry.sha256) {
        throw makeHttpError(
          400,
          'CHECKSUM_MISMATCH',
          `Checksum mismatch for file ${entry.path}`
        );
      }
      // Also verify destination path inside workspaceDir is safe before any mutation
      if (dev && typeof dev.resolveSafe === 'function') {
        dev.resolveSafe(entry.path, { allowRoot: false });
      }
      verifiedFiles.push({ relPath: entry.path, buf });
      verifiedChecksums += 1;
    }

    const dbSnapInfo = manifest.dbSnapshot;
    if (!dbSnapInfo || !dbSnapInfo.file || !dbSnapInfo.sha256) {
      throw makeHttpError(400, 'CHECKSUM_MISMATCH', 'Snapshot DB metadata missing from manifest');
    }
    const dbSnapPath = resolveSnapshotSubpath(row.snapshot_dir, dbSnapInfo.file);
    if (!fs.existsSync(dbSnapPath)) {
      throw makeHttpError(400, 'CHECKSUM_MISMATCH', 'db-snapshot.json is missing');
    }
    const dbSnapBuf = fs.readFileSync(dbSnapPath);
    if (sha256Buffer(dbSnapBuf) !== dbSnapInfo.sha256) {
      throw makeHttpError(400, 'CHECKSUM_MISMATCH', 'Checksum mismatch for db-snapshot.json');
    }
    verifiedChecksums += 1;

    let parsedDbSnap;
    try {
      parsedDbSnap = JSON.parse(dbSnapBuf.toString('utf8'));
    } catch {
      throw makeHttpError(400, 'CHECKSUM_MISMATCH', 'Corrupted db-snapshot.json payload');
    }
    const snapTables = parsedDbSnap?.tables || {};

    // Phase 2: Restore SQLite tables in FK-safe order inside a transaction
    const liveTables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((r) => r.name)
    );

    const orderedTablesToRestore = [];
    const snapTableSet = new Set(
      Object.keys(snapTables).filter(
        (t) => liveTables.has(t) && !EXCLUDED_TABLES.has(t) && !t.startsWith('personal_vault_')
      )
    );

    for (const t of FK_SAFE_TABLE_ORDER) {
      if (snapTableSet.has(t)) {
        orderedTablesToRestore.push(t);
        snapTableSet.delete(t);
      }
    }
    for (const t of Array.from(snapTableSet).sort()) {
      orderedTablesToRestore.push(t);
    }

    // Preserve existing ai_providers.api_key_enc before replacing ai_providers
    const existingProviderKeys = new Map();
    if (liveTables.has('ai_providers')) {
      const provRows = db.prepare('SELECT id, api_key_enc FROM ai_providers').all();
      for (const p of provRows) {
        existingProviderKeys.set(p.id, p.api_key_enc ?? null);
      }
    }

    // Preserve current backup_policy
    const existingBackupPolicy = liveTables.has('settings')
      ? db.prepare('SELECT key, value_json, updated_at FROM settings WHERE key = ?').get('backup_policy')
      : null;

    db.exec('BEGIN IMMEDIATE');
    try {
      // Delete children before parents
      for (let i = orderedTablesToRestore.length - 1; i >= 0; i--) {
        const t = orderedTablesToRestore[i];
        db.exec(`DELETE FROM ${quoteIdent(t)}`);
      }

      // Insert parents before children
      for (const t of orderedTablesToRestore) {
        const rows = Array.isArray(snapTables[t]) ? snapTables[t] : [];
        if (rows.length === 0) continue;

        const liveCols = db
          .prepare(`PRAGMA table_info(${quoteIdent(t)})`)
          .all()
          .map((c) => c.name);
        const liveColSet = new Set(liveCols);

        for (const r of rows) {
          const rowCopy = { ...r };
          if (t === 'ai_providers') {
            rowCopy.api_key_enc = existingProviderKeys.get(rowCopy.id) ?? null;
          }
          const cols = Object.keys(rowCopy).filter((c) => liveColSet.has(c));
          if (cols.length === 0) continue;
          const placeholders = cols.map(() => '?').join(', ');
          const colList = cols.map((c) => quoteIdent(c)).join(', ');
          const vals = cols.map((c) => rowCopy[c]);
          db.prepare(`INSERT INTO ${quoteIdent(t)} (${colList}) VALUES (${placeholders})`).run(...vals);
        }
      }

      if (existingBackupPolicy) {
        db.prepare(
          `INSERT INTO settings (key, value_json, updated_at)
           VALUES ('backup_policy', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
        ).run(existingBackupPolicy.value_json, existingBackupPolicy.updated_at);
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    // Phase 3: Restore workspaceDir files cleanly
    const snapshotRelSet = new Set(verifiedFiles.map((f) => f.relPath));
    const currentLiveFiles = walkWorkspaceFiles(workspaceDir);
    for (const lf of currentLiveFiles) {
      if (!snapshotRelSet.has(lf.relPath)) {
        fs.rmSync(lf.absPath, { force: true });
      }
    }

    const realWorkspaceRoot = fs.realpathSync(workspaceDir);
    for (const vf of verifiedFiles) {
      const targetPath = resolveSnapshotSubpath(realWorkspaceRoot, vf.relPath);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, vf.buf);
    }

    safeEmit('daily:backup_restored', { snapshotId: id, restoredFilesCount: verifiedFiles.length });
    return {
      snapshotId: id,
      restoredFilesCount: verifiedFiles.length,
      verifiedChecksums
    };
  }

  function deleteSnapshot(id) {
    const row = db.prepare('SELECT * FROM backup_snapshots WHERE id = ?').get(id);
    if (!row) {
      throw makeHttpError(404, 'NOT_FOUND', `Backup snapshot not found: ${id}`);
    }
    removeSnapshotDirAndRow(row);
    return { deleted: true, id };
  }

  function shutdown() {
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
  }

  scheduleAutoBackup();

  return {
    getPolicy,
    updatePolicy,
    getLatestSnapshot,
    listSnapshots,
    createSnapshot,
    diffSnapshot,
    restoreSnapshot,
    deleteSnapshot,
    shutdown
  };
}
