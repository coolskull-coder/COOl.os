import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openDatabase } from '../src/core/db.mjs';
import { createPermissionVault } from '../src/core/permission-vault.mjs';
import { generateTotpCode } from '../src/core/personal-vault.mjs';
import { createDailyP2Router } from '../src/modules/daily-p2-router.mjs';
import { removeDirWithRetry } from './helpers/test-env.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(payload));
}

function sendRaw(res, status, contentType, body) {
  res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
  res.end(body);
}

function matchPath(pathname, regex) {
  const m = regex.exec(pathname);
  if (!m) return null;
  return m.slice(1).map((v) => decodeURIComponent(v));
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(makeHttpError(400, 'BAD_REQUEST', 'Invalid JSON'));
      }
    });
    req.on('error', (err) => reject(makeHttpError(400, 'BAD_REQUEST', err.message)));
  });
}

async function createIsolatedP2Harness({ withDailyTables = false } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-p2-test-'));
  const dbHandle = openDatabase(dataDir);
  const { db, workspaceDir, secretKey } = dbHandle;
  const events = [];
  const emit = (name, payload) => events.push({ name, payload });
  const permissionVault = createPermissionVault({ db, emit });

  if (withDailyTables) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS calendar_events (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        date_ymd TEXT NOT NULL,
        start_time TEXT,
        end_time TEXT,
        notes TEXT NOT NULL DEFAULT '',
        reminder_minutes INTEGER NOT NULL DEFAULT 15,
        reminder_sent INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS daily_tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        due_date TEXT,
        due_time TEXT,
        priority TEXT NOT NULL DEFAULT 'medium',
        completed INTEGER NOT NULL DEFAULT 0,
        reminder_sent INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS clock_alarms (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        time_hhmm TEXT NOT NULL,
        days_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_triggered_key TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS clock_world_cities (
        id TEXT PRIMARY KEY,
        city TEXT NOT NULL,
        time_zone TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS clipboard_items (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'text',
        source_app TEXT NOT NULL DEFAULT 'desktop',
        pinned INTEGER NOT NULL DEFAULT 0,
        preview TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  const stubCalls = {
    quickSettings: [],
    timers: [],
    alarms: [],
    tasks: [],
    backups: []
  };

  const quickSettings = {
    updateSettings(patch) {
      stubCalls.quickSettings.push(patch);
      return { volume: 60, muted: false, brightness: 90, focusMode: false, ...patch };
    }
  };
  const clock = {
    createTimer(payload) {
      const item = { id: `tmr_${stubCalls.timers.length + 1}`, ...payload };
      stubCalls.timers.push(item);
      return item;
    },
    createAlarm(payload) {
      const item = { id: `alm_${stubCalls.alarms.length + 1}`, ...payload };
      stubCalls.alarms.push(item);
      return item;
    }
  };
  const calendar = {
    createTask(payload) {
      const item = { id: `tsk_${stubCalls.tasks.length + 1}`, ...payload };
      stubCalls.tasks.push(item);
      return item;
    }
  };
  const backup = {
    async createSnapshot(payload) {
      const snap = { id: `bak_${stubCalls.backups.length + 1}`, ...payload };
      stubCalls.backups.push(snap);
      return snap;
    }
  };

  const router = createDailyP2Router({
    db,
    dataDir,
    workspaceDir,
    secretKey,
    permissionVault,
    quickSettings,
    clock,
    calendar,
    backup,
    emit
  });

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const handled = await router.handleRoute(req, res, urlObj, {
        readJsonBody,
        sendJson,
        sendRaw,
        makeHttpError,
        matchPath
      });
      if (!handled) {
        sendJson(res, 404, { error: 'Not found', code: 'NOT_FOUND' });
      }
    } catch (err) {
      sendJson(res, err?.status || 500, {
        error: err?.message || 'Internal error',
        code: err?.code || 'INTERNAL_ERROR'
      });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function request(urlPath, { method = 'GET', body } = {}) {
    const headers = {};
    let reqBody;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      reqBody = JSON.stringify(body);
    }
    const res = await fetch(`${baseUrl}${urlPath}`, { method, headers, body: reqBody });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json, text };
  }

  async function cleanup() {
    router.shutdown();
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    await new Promise((resolve) => server.close(() => resolve()));
    dbHandle.close();
    removeDirWithRetry(dataDir);
  }

  return {
    dataDir,
    workspaceDir,
    db,
    secretKey,
    router,
    events,
    stubCalls,
    request,
    cleanup
  };
}

test('12-p2: Semantic Recall indexes workspace/DB safely and strictly excludes PersonalVault & .env', async () => {
  const h = await createIsolatedP2Harness({ withDailyTables: true });
  try {
    // Safe workspace files
    fs.writeFileSync(
      path.join(h.workspaceDir, 'architecture-notes.md'),
      '# Sovereign AI Architecture\nLocal BM25 and character trigram retrieval ensures zero telemetry.',
      'utf8'
    );
    fs.mkdirSync(path.join(h.workspaceDir, 'captures'), { recursive: true });
    fs.writeFileSync(path.join(h.workspaceDir, 'captures', 'cap-note.txt'), 'CAPTURE_SHOULD_SKIP_THIS', 'utf8');
    fs.writeFileSync(path.join(h.workspaceDir, 'bundle.zip'), 'PK\x03\x04ZIP_SHOULD_SKIP', 'utf8');
    fs.writeFileSync(path.join(h.workspaceDir, 'binary.txt'), Buffer.from([0x41, 0x00, 0x42, 0x43]));

    // Sensitive files that MUST be excluded
    fs.mkdirSync(path.join(h.workspaceDir, 'PersonalVault'), { recursive: true });
    fs.writeFileSync(
      path.join(h.workspaceDir, 'PersonalVault', 'passport.txt'),
      'SECRET_PASSPORT_TOKEN_XYZ999',
      'utf8'
    );
    fs.mkdirSync(path.join(h.workspaceDir, 'Private'), { recursive: true });
    fs.writeFileSync(path.join(h.workspaceDir, 'Private', 'bank.txt'), 'SECRET_PRIVATE_IBAN_123', 'utf8');
    fs.writeFileSync(path.join(h.workspaceDir, '.env'), 'SECRET_ENV_KEY=supersecretvalue', 'utf8');
    fs.writeFileSync(path.join(h.workspaceDir, 'tls.pem'), 'PRIVATE_PEM_MATERIAL', 'utf8');
    fs.writeFileSync(path.join(h.workspaceDir, 'signing.key'), 'PRIVATE_KEY_MATERIAL', 'utf8');

    // Cross-milestone DB rows using exact M1/M2 column schemas
    const now = new Date().toISOString();
    h.db.prepare(`
      INSERT INTO calendar_events (id, title, date_ymd, start_time, notes, created_at, updated_at)
      VALUES ('ev_1', 'Kubernetes Sovereign Audit', '2026-12-26', '09:30', 'Review zero-telemetry posture', ?, ?)
    `).run(now, now);
    h.db.prepare(`
      INSERT INTO daily_tasks (id, title, due_date, priority, completed, created_at, updated_at)
      VALUES ('tsk_1', 'Verify trigram indexing', '2026-12-26', 'high', 0, ?, ?)
    `).run(now, now);
    h.db.prepare(`
      INSERT INTO clipboard_items (id, content, kind, source_app, pinned, preview, created_at, updated_at)
      VALUES ('clip_1', 'Sovereign deployment checklist ready', 'text', 'notepad', 1, 'Sovereign deployment', ?, ?)
    `).run(now, now);
    h.db.prepare(`
      INSERT INTO clipboard_items (id, content, kind, source_app, pinned, preview, created_at, updated_at)
      VALUES ('clip_sec', 'SHOULD_NEVER_INDEX_CLIPBOARD', 'text', 'secrets-vault', 0, 'SHOULD_NEVER', ?, ?)
    `).run(now, now);

    const reindexRes = await h.request('/api/daily/recall/reindex', { method: 'POST', body: {} });
    assert.equal(reindexRes.status, 200);
    assert.ok(reindexRes.json.indexedCount >= 5);
    assert.ok(reindexRes.json.excludedSensitiveCount >= 6);

    // Search safe content
    const hitRes = await h.request('/api/daily/recall/search?q=trigram%20retrieval&limit=10');
    assert.equal(hitRes.status, 200);
    assert.ok(hitRes.json.hits.length >= 1);
    assert.ok(hitRes.json.hits.some((hit) => hit.sourceId === 'architecture-notes.md'));

    // Fuzzy trigram search (slight typo "architectur")
    const fuzzyRes = await h.request('/api/daily/recall/search?q=architectur');
    assert.equal(fuzzyRes.status, 200);
    assert.ok(fuzzyRes.json.hits.length >= 1);

    // Search cross-milestone records
    const calRes = await h.request('/api/daily/recall/search?q=Kubernetes');
    assert.equal(calRes.status, 200);
    assert.ok(calRes.json.hits.some((hit) => hit.sourceType === 'calendar_event'));

    // Ensure sensitive files & captures & secrets-vault clipboard NEVER appear
    for (const secretTerm of [
      'SECRET_PASSPORT_TOKEN_XYZ999',
      'SECRET_PRIVATE_IBAN_123',
      'SECRET_ENV_KEY',
      'PRIVATE_PEM_MATERIAL',
      'PRIVATE_KEY_MATERIAL',
      'CAPTURE_SHOULD_SKIP_THIS',
      'SHOULD_NEVER_INDEX_CLIPBOARD'
    ]) {
      const secSearch = await h.request(`/api/daily/recall/search?q=${encodeURIComponent(secretTerm)}`);
      assert.equal(secSearch.status, 200);
      assert.equal(secSearch.json.hits.length, 0, `Sensitive term leaked into recall: ${secretTerm}`);
    }
  } finally {
    await h.cleanup();
  }
});

test('12-p2: sqlite_master guards prevent errors when M1/M2/M3 tables do not exist', async () => {
  const h = await createIsolatedP2Harness({ withDailyTables: false });
  try {
    const reindexRes = await h.request('/api/daily/recall/reindex', { method: 'POST', body: {} });
    assert.equal(reindexRes.status, 200);
    assert.ok(reindexRes.json.indexedCount >= 1);

    const exportRes = await h.request('/api/daily/sync/export');
    assert.equal(exportRes.status, 200);
    assert.equal(exportRes.json.version, 1);
    assert.ok(exportRes.json.payload.tables.office_docs);
    assert.equal(exportRes.json.payload.tables.calendar_events, undefined);
  } finally {
    await h.cleanup();
  }
});

test('12-p2: Quick Actions deterministic intent parser handles all intents offline', async () => {
  const h = await createIsolatedP2Harness();
  try {
    const cases = [
      { text: 'set timer 5m focus sprint', intent: 'clock.timer' },
      { text: 'set alarm 07:30 wake up', intent: 'clock.alarm' },
      { text: 'remind me to review sovereign PR', intent: 'calendar.reminder' },
      { text: 'add task benchmark BM25 recall', intent: 'calendar.task' },
      { text: 'mute', intent: 'settings.mute' },
      { text: 'unmute', intent: 'settings.unmute' },
      { text: 'volume 50', intent: 'settings.volume' },
      { text: 'brightness 80', intent: 'settings.brightness' },
      { text: 'dnd on', intent: 'settings.dnd' },
      { text: 'snap left', intent: 'window.snap', directiveType: 'snap', zone: 'left' },
      { text: 'snap max', intent: 'window.snap', directiveType: 'snap', zone: 'maximized' },
      { text: 'workspace 2', intent: 'window.workspace', directiveType: 'workspace', workspace: 2 },
      { text: 'open clock', intent: 'window.open', directiveType: 'open-window', windowId: 'clock' },
      { text: 'backup now', intent: 'backup.create' },
      { text: 'lock vault', intent: 'vault.lock', directiveType: 'lock-vault' }
    ];

    for (const c of cases) {
      const res = await h.request('/api/daily/quick-actions/parse', {
        method: 'POST',
        body: { text: c.text }
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.handled, true, `Expected handled=true for "${c.text}"`);
      assert.equal(res.json.intent, c.intent);
      if (c.directiveType) {
        assert.equal(res.json.clientDirective.type, c.directiveType);
      }
      if (c.zone) assert.equal(res.json.clientDirective.zone, c.zone);
      if (c.workspace) assert.equal(res.json.clientDirective.workspace, c.workspace);
      if (c.windowId) assert.equal(res.json.clientDirective.windowId, c.windowId);
    }

    assert.equal(h.stubCalls.timers.length, 1);
    assert.equal(h.stubCalls.timers[0].durationSec, 300);
    assert.equal(h.stubCalls.alarms[0].timeHhmm, '07:30');
    assert.equal(h.stubCalls.tasks.length, 2);
    assert.equal(h.stubCalls.backups.length, 1);
    assert.ok(h.stubCalls.quickSettings.some((p) => p.volume === 50));
    assert.ok(h.stubCalls.quickSettings.some((p) => p.brightness === 80));

    const unknown = await h.request('/api/daily/quick-actions/parse', {
      method: 'POST',
      body: { text: 'sing me a lullaby' }
    });
    assert.equal(unknown.status, 200);
    assert.equal(unknown.json.handled, false);

    const emptyRes = await h.request('/api/daily/quick-actions/parse', {
      method: 'POST',
      body: { text: '   ' }
    });
    assert.equal(emptyRes.status, 400);
    assert.equal(emptyRes.json.code, 'VALIDATION_ERROR');
  } finally {
    await h.cleanup();
  }
});

test('12-p2: Encrypted Personal Vault scrypt+GCM, 401/423, RFC 6238 TOTP, P-256 Passkey, and key zeroing', async () => {
  // Verify RFC 6238 HMAC-SHA1 official test vector directly:
  // ASCII secret "12345678901234567890" -> Base32 "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
  // At T = 59s, RFC 6238 8-digit value is 94287082 -> 6-digit value is "287082".
  const vec = generateTotpCode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59_000, 30);
  assert.equal(vec.code, '287082');
  assert.equal(vec.remainingSec, 1);
  assert.equal(vec.period, 30);

  const h = await createIsolatedP2Harness();
  try {
    // 1. Uninitialized status & 423 locked
    const initStatus = await h.request('/api/daily/personal-vault/status');
    assert.equal(initStatus.status, 200);
    assert.equal(initStatus.json.initialized, false);
    assert.equal(initStatus.json.unlocked, false);

    const lockedGet = await h.request('/api/daily/personal-vault/items');
    assert.equal(lockedGet.status, 423);
    assert.equal(lockedGet.json.code, 'VAULT_LOCKED');

    // 2. Setup
    const setupRes = await h.request('/api/daily/personal-vault/setup', {
      method: 'POST',
      body: { passphrase: 'correct-horse-battery-staple', autoLockMinutes: 10 }
    });
    assert.equal(setupRes.status, 201);
    assert.equal(setupRes.json.initialized, true);
    assert.equal(setupRes.json.unlocked, true);
    assert.equal(h.router.personalVault._getKeyStateForAudit().unlocked, true);

    // 3. Create password + TOTP + passkey items
    const passItem = await h.request('/api/daily/personal-vault/items', {
      method: 'POST',
      body: {
        kind: 'password',
        title: 'GitHub Sovereign',
        username: 'ada@jarvis.local',
        url: 'https://github.com',
        password: 'ultra-secret-password-99',
        totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
        notes: 'Recovery note alpha'
      }
    });
    assert.equal(passItem.status, 201);
    const passId = passItem.json.item.id;

    const pkItem = await h.request('/api/daily/personal-vault/items', {
      method: 'POST',
      body: {
        kind: 'passkey',
        title: 'Jarvis WebAuthn Key',
        username: 'ada',
        url: 'jarvis.local',
        passkeyMeta: { rpId: 'jarvis.local' }
      }
    });
    assert.equal(pkItem.status, 201);
    const pkId = pkItem.json.item.id;
    assert.ok(pkItem.json.item.publicKeyPem.includes('BEGIN PUBLIC KEY'));

    // 4. List items MUST NOT expose raw secrets
    const listRes = await h.request('/api/daily/personal-vault/items');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.items.length, 2);
    const rawListText = JSON.stringify(listRes.json);
    assert.ok(!rawListText.includes('ultra-secret-password-99'));
    assert.ok(!rawListText.includes('GEZDGNBVGY3TQOJQ'));
    assert.ok(!rawListText.includes('PRIVATE KEY'));

    // 5. Patch item
    const patchRes = await h.request(`/api/daily/personal-vault/items/${passId}`, {
      method: 'PATCH',
      body: { title: 'GitHub Enterprise' }
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.json.item.title, 'GitHub Enterprise');

    // 6. TOTP code generation without exposing raw secret
    const totpRes = await h.request(`/api/daily/personal-vault/items/${passId}/totp`, {
      method: 'POST',
      body: { nowMs: 59_000 }
    });
    assert.equal(totpRes.status, 200);
    assert.equal(totpRes.json.code, '287082');
    assert.equal(totpRes.json.period, 30);
    assert.equal(totpRes.json.remainingSec, 1);

    // 7. ECDSA P-256 Passkey challenge sign + cryptographic verify
    const challenge = 'challenge-nonce-2026-12-25';
    const signRes = await h.request(`/api/daily/personal-vault/items/${pkId}/sign`, {
      method: 'POST',
      body: { challenge }
    });
    assert.equal(signRes.status, 200);
    assert.equal(signRes.json.algorithm, 'ES256');
    const verified = crypto.verify(
      'sha256',
      Buffer.from(challenge, 'utf8'),
      signRes.json.publicKeyPem,
      Buffer.from(signRes.json.signature, 'base64url')
    );
    assert.equal(verified, true);

    // 8. Reveal secret
    const revealRes = await h.request(`/api/daily/personal-vault/items/${passId}/reveal`, {
      method: 'POST',
      body: {}
    });
    assert.equal(revealRes.status, 200);
    assert.equal(revealRes.json.secret.password, 'ultra-secret-password-99');

    // 9. Lock zeroes memory key and returns 423 on all protected endpoints
    const lockRes = await h.request('/api/daily/personal-vault/lock', { method: 'POST', body: {} });
    assert.equal(lockRes.status, 200);
    assert.equal(lockRes.json.unlocked, false);
    assert.equal(h.router.personalVault._getKeyStateForAudit().zeroed, true);

    const lockedReveal = await h.request(`/api/daily/personal-vault/items/${passId}/reveal`, {
      method: 'POST',
      body: {}
    });
    assert.equal(lockedReveal.status, 423);
    assert.equal(lockedReveal.json.code, 'VAULT_LOCKED');

    // 10. Wrong passphrase -> 401 INVALID_PASSPHRASE
    const badUnlock = await h.request('/api/daily/personal-vault/unlock', {
      method: 'POST',
      body: { passphrase: 'wrong-password' }
    });
    assert.equal(badUnlock.status, 401);
    assert.equal(badUnlock.json.code, 'INVALID_PASSPHRASE');
    assert.equal(h.router.personalVault._getKeyStateForAudit().zeroed, true);

    // 11. Correct passphrase unlocks, delete works, shutdown zeroes key
    const goodUnlock = await h.request('/api/daily/personal-vault/unlock', {
      method: 'POST',
      body: { passphrase: 'correct-horse-battery-staple' }
    });
    assert.equal(goodUnlock.status, 200);
    assert.equal(goodUnlock.json.unlocked, true);

    const delRes = await h.request(`/api/daily/personal-vault/items/${passId}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.deleted, true);

    h.router.shutdown();
    assert.equal(h.router.personalVault._getKeyStateForAudit().zeroed, true);
  } finally {
    await h.cleanup();
  }
});

test('12-p2: Local State Sync enforces checksum/HMAC, timestamp merge, and excludes secrets', async () => {
  const hA = await createIsolatedP2Harness({ withDailyTables: true });
  const hB = await createIsolatedP2Harness({ withDailyTables: true });
  try {
    // Seed secret in Personal Vault & AI provider API key on A to confirm zero leakage
    await hA.request('/api/daily/personal-vault/setup', {
      method: 'POST',
      body: { passphrase: 'vault-passphrase-alpha' }
    });
    await hA.request('/api/daily/personal-vault/items', {
      method: 'POST',
      body: { kind: 'password', title: 'Bank Secret', password: 'DO_NOT_LEAK_SYNC_PASSWORD' }
    });
    hA.db.prepare("UPDATE ai_providers SET api_key_enc = 'DO_NOT_LEAK_API_KEY' WHERE id = 'gemini'").run();

    // Seed non-secret data on A using exact M1/M2 column schemas
    hA.db.prepare(`
      INSERT INTO calendar_events (id, title, date_ymd, start_time, notes, created_at, updated_at)
      VALUES ('ev_sync_1', 'Newer Event From A', '2026-12-26', '09:00', 'Updated version', '2026-12-25T10:00:00Z', '2026-12-25T12:00:00Z')
    `).run();
    hA.db.prepare(`
      INSERT INTO clipboard_items (id, content, kind, source_app, pinned, preview, created_at, updated_at)
      VALUES ('clip_pin', 'Pinned snippet', 'text', 'notepad', 1, 'Pinned snippet', '2026-12-25T10:00:00Z', '2026-12-25T10:00:00Z')
    `).run();
    hA.db.prepare(`
      INSERT INTO clipboard_items (id, content, kind, source_app, pinned, preview, created_at, updated_at)
      VALUES ('clip_unpin', 'Unpinned transient', 'text', 'notepad', 0, 'Unpinned transient', '2026-12-25T10:00:00Z', '2026-12-25T10:00:00Z')
    `).run();

    // Export with shared passphrase
    const expRes = await hA.request('/api/daily/sync/export?passphrase=sync-shared-secret');
    assert.equal(expRes.status, 200);
    const bundle = expRes.json;
    const bundleText = JSON.stringify(bundle);
    assert.ok(!bundleText.includes('DO_NOT_LEAK_SYNC_PASSWORD'));
    assert.ok(!bundleText.includes('DO_NOT_LEAK_API_KEY'));
    assert.ok(!bundleText.includes('personal_vault'));
    assert.ok(!bundleText.includes('Unpinned transient'));
    assert.ok(bundleText.includes('Pinned snippet'));

    // Tampered payload -> 400 INVALID_SYNC_BUNDLE
    const tamperedPayload = structuredClone(bundle);
    tamperedPayload.payload.tables.office_docs[0].title = 'TAMPERED';
    const bad1 = await hB.request('/api/daily/sync/import', {
      method: 'POST',
      body: { bundle: tamperedPayload, passphrase: 'sync-shared-secret' }
    });
    assert.equal(bad1.status, 400);
    assert.equal(bad1.json.code, 'INVALID_SYNC_BUNDLE');

    // Wrong passphrase -> 400 INVALID_SYNC_BUNDLE
    const badPass = await hB.request('/api/daily/sync/import', {
      method: 'POST',
      body: { bundle, passphrase: 'wrong-sync-secret' }
    });
    assert.equal(badPass.status, 400);
    assert.equal(badPass.json.code, 'INVALID_SYNC_BUNDLE');

    // Put an older version of ev_sync_1 on B and a newer doc on B to test merge
    hB.db.prepare(`
      INSERT INTO calendar_events (id, title, date_ymd, start_time, notes, created_at, updated_at)
      VALUES ('ev_sync_1', 'Older Event On B', '2026-12-26', '09:00', 'Stale', '2026-12-25T08:00:00Z', '2026-12-25T09:00:00Z')
    `).run();
    hB.db.prepare(`
      UPDATE office_docs SET title = 'B Newer Executive Brief', updated_at = '2099-01-01T00:00:00Z'
      WHERE id = 'doc-exec-brief'
    `).run();

    const impRes = await hB.request('/api/daily/sync/import', {
      method: 'POST',
      body: { bundle, passphrase: 'sync-shared-secret' }
    });
    assert.equal(impRes.status, 200);
    assert.ok(impRes.json.imported >= 1);
    assert.ok(impRes.json.updated >= 1);
    assert.ok(impRes.json.skipped >= 1);

    // Newer A event overwrote older B event
    const mergedEv = hB.db.prepare("SELECT title FROM calendar_events WHERE id = 'ev_sync_1'").get();
    assert.equal(mergedEv.title, 'Newer Event From A');

    // Newer B doc was NOT overwritten by older A doc
    const preservedDoc = hB.db.prepare("SELECT title FROM office_docs WHERE id = 'doc-exec-brief'").get();
    assert.equal(preservedDoc.title, 'B Newer Executive Brief');

    const statusRes = await hB.request('/api/daily/sync/status');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.revisionCount, 1);
    assert.equal(statusRes.json.lastBundleChecksum, bundle.checksum);
  } finally {
    await hA.cleanup();
    await hB.cleanup();
  }
});

test('12-p2: Frontend M4 modules follow APP_META, zero inline styles, and zero tacky marker invariants', async () => {
  const recallMod = await import('../public/js/views/recall-view.js');
  const pvaultMod = await import('../public/js/views/secrets-vault-view.js');
  const syncMod = await import('../public/js/views/sync-view.js');
  const quickBarMod = await import('../public/js/quick-actions-bar.js');

  assert.equal(recallMod.APP_META.id, 'recall');
  assert.equal(pvaultMod.APP_META.id, 'secrets-vault');
  assert.equal(syncMod.APP_META.id, 'sync');
  assert.equal(typeof recallMod.createRecallView, 'function');
  assert.equal(typeof pvaultMod.createSecretsVaultView, 'function');
  assert.equal(typeof syncMod.createSyncView, 'function');
  assert.equal(typeof quickBarMod.createQuickActionsBar, 'function');

  const files = [
    'public/js/views/recall-view.js',
    'public/js/views/secrets-vault-view.js',
    'public/js/views/sync-view.js',
    'public/js/quick-actions-bar.js'
  ];

  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    assert.equal(/\.\s*style\s*[.=]/.test(src), false, `Found el.style in ${rel}`);
    assert.equal(/style\s*=\s*["']/.test(src), false, `Found style= attribute in ${rel}`);
    assert.equal(/\u2728|\u{1F916}|\u{1F52E}/u.test(src), false, `Found forbidden emoji in ${rel}`);
    assert.equal(/https?:\/\//i.test(src), false, `Found external URL in ${rel}`);
  }
});
