import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { openDatabase } from '../src/core/db.mjs';
import { createPrivacyGuard } from '../src/core/privacy-guard.mjs';
import { createSystemMetrics } from '../src/core/system-metrics.mjs';
import { createPermissionVault } from '../src/core/permission-vault.mjs';
import { createDevModule } from '../src/modules/dev.mjs';
import { createDailyP1Router } from '../src/modules/daily-p1-router.mjs';

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function sendRaw(res, status, contentType, body) {
  res.writeHead(status, { 'Content-Type': contentType });
  res.end(body);
}

function matchPath(pathname, regex) {
  const m = regex.exec(pathname);
  if (!m) return null;
  return m.slice(1).map((v) => decodeURIComponent(v));
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function buildMinimalZip(entries) {
  // Pure JS minimal store ZIP builder for Quick Look archive testing
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const crc = zlib.crc32(dataBuf) >>> 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(0, 8); // store
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, dataBuf);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(dataBuf.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

async function createP1Harness({ archive = null } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-p1-test-'));
  const dbHandle = openDatabase(dataDir);
  const emitted = [];
  const emit = (event, payload) => emitted.push({ event, payload });

  const privacyGuard = createPrivacyGuard({ db: dbHandle.db, emit });
  const permissionVault = createPermissionVault({ db: dbHandle.db, emit });
  const systemMetrics = createSystemMetrics({ db: dbHandle.db, dataDir, privacyGuard });
  const dev = createDevModule({ workspaceDir: dbHandle.workspaceDir });

  const router = createDailyP1Router({
    db: dbHandle.db,
    dataDir: dbHandle.dataDir,
    workspaceDir: dbHandle.workspaceDir,
    dev,
    archive,
    systemMetrics,
    privacyGuard,
    permissionVault,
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
        sendJson(res, 404, { error: 'Route not found', code: 'NOT_FOUND' });
      }
    } catch (err) {
      sendJson(res, err?.status || 500, {
        error: err?.message || 'Internal error',
        code: err?.code || 'INTERNAL_ERROR'
      });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}`;

  async function request(urlPath, { method = 'GET', body } = {}) {
    const res = await fetch(`${url}${urlPath}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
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
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
    dbHandle.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }

  return {
    dataDir,
    workspaceDir: dbHandle.workspaceDir,
    db: dbHandle.db,
    privacyGuard,
    router,
    emitted,
    request,
    cleanup
  };
}

test('M3: Safe recursive-descent math parser rejects injection & evaluates expressions + units', async () => {
  const h = await createP1Harness();
  try {
    // Valid arithmetic
    const r1 = await h.request('/api/daily/eval', {
      method: 'POST',
      body: { expression: '2 + 3 * (4 ^ 2) - sqrt(16) + max(10, 20, 5) % 7' }
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.json.ok, true);
    assert.equal(r1.json.kind, 'math');
    // 2 + 48 - 4 + (20 % 7 = 6) = 52
    assert.equal(r1.json.output, 52);

    const rConst = await h.request('/api/daily/eval', {
      method: 'POST',
      body: { expression: 'round(pi * 100) + abs(-5)' }
    });
    assert.equal(rConst.status, 200);
    assert.equal(rConst.json.output, 319);

    // Injection / code execution attempts MUST be rejected with 400 VALIDATION_ERROR
    const malicious = [
      'process.exit(1)',
      '(() => 1)()',
      'require("fs").readFileSync("/etc/passwd")',
      '2 + 2; console.log(1)',
      'globalThis.constructor',
      '1 / 0',
      'sqrt(-9)'
    ];
    for (const expr of malicious) {
      const bad = await h.request('/api/daily/eval', {
        method: 'POST',
        body: { expression: expr }
      });
      assert.equal(bad.status, 400, `Expected 400 for expression: ${expr}`);
      assert.equal(bad.json.code, 'VALIDATION_ERROR');
    }

    // Unit conversions
    const kmToMi = await h.request('/api/daily/eval', {
      method: 'POST',
      body: { expression: '10 km to mi' }
    });
    assert.equal(kmToMi.status, 200);
    assert.equal(kmToMi.json.kind, 'unit');
    assert.ok(Math.abs(kmToMi.json.output - 6.21371192237) < 1e-6);

    const cToF = await h.request('/api/daily/eval', {
      method: 'POST',
      body: { expression: '100 c to f' }
    });
    assert.equal(cToF.status, 200);
    assert.equal(cToF.json.output, 212);

    const kToC = await h.request('/api/daily/eval', {
      method: 'POST',
      body: { expression: '273.15 k in c' }
    });
    assert.equal(kToC.status, 200);
    assert.equal(kToC.json.output, 0);

    const gbToMb = await h.request('/api/daily/eval', {
      method: 'POST',
      body: { expression: '2 gb to mb' }
    });
    assert.equal(gbToMb.status, 200);
    assert.equal(gbToMb.json.output, 2048);

    const minToH = await h.request('/api/daily/eval', {
      method: 'POST',
      body: { expression: '90 min to h' }
    });
    assert.equal(minToH.status, 200);
    assert.equal(minToH.json.output, 1.5);

    const kgToLb = await h.request('/api/daily/eval', {
      method: 'POST',
      body: { expression: '10 kg to lb' }
    });
    assert.equal(kgToLb.status, 200);
    assert.ok(Math.abs(kgToLb.json.output - 22.0462262) < 1e-4);

    const fx = await h.request('/api/daily/eval', {
      method: 'POST',
      body: { expression: '100 usd to inr' }
    });
    assert.equal(fx.status, 200);
    assert.equal(fx.json.kind, 'unit');
    assert.match(fx.json.note, /offline reference/i);
    assert.equal(fx.json.output, 8450);
  } finally {
    await h.cleanup();
  }
});

test('M3: Global search handles sqlite_master guards, inline eval, and strict vault exclusion', async () => {
  const h = await createP1Harness();
  try {
    // Create safe and sensitive files in workspace
    fs.mkdirSync(path.join(h.workspaceDir, 'PersonalVault'), { recursive: true });
    fs.mkdirSync(path.join(h.workspaceDir, 'Private'), { recursive: true });
    fs.writeFileSync(path.join(h.workspaceDir, 'project-roadmap.md'), '# Jarvis Roadmap\nMilestone notes', 'utf8');
    fs.writeFileSync(path.join(h.workspaceDir, 'PersonalVault', 'roadmap-secret.txt'), 'secret roadmap', 'utf8');
    fs.writeFileSync(path.join(h.workspaceDir, 'Private', 'roadmap-private.txt'), 'private roadmap', 'utf8');
    fs.writeFileSync(path.join(h.workspaceDir, '.env'), 'ROADMAP_API_KEY=secret123', 'utf8');
    fs.writeFileSync(path.join(h.workspaceDir, 'roadmap.pem'), 'PRIVATE KEY', 'utf8');
    fs.writeFileSync(path.join(h.workspaceDir, 'roadmap.key'), 'PRIVATE KEY', 'utf8');

    // Search without M1/M2 tables present -> must succeed cleanly
    const res1 = await h.request('/api/daily/search?q=roadmap');
    assert.equal(res1.status, 200);
    assert.equal(res1.json.evalResult, null);
    assert.ok(res1.json.results.files.some((f) => f.path === 'project-roadmap.md'));
    assert.equal(res1.json.results.files.length, 1, 'Sensitive paths must be strictly excluded');
    assert.deepEqual(res1.json.results.calendar, []);
    assert.deepEqual(res1.json.results.tasks, []);
    assert.deepEqual(res1.json.results.clipboard, []);

    // Search with math expression
    const resMath = await h.request('/api/daily/search?q=' + encodeURIComponent('15 * 4'));
    assert.equal(resMath.status, 200);
    assert.equal(resMath.json.evalResult.output, 60);

    // Search matching core seeded docs & artboards
    const resExec = await h.request('/api/daily/search?q=Executive');
    assert.equal(resExec.status, 200);
    assert.ok(resExec.json.results.docs.some((d) => d.id === 'doc-exec-brief'));

    // Now create M1/M2 tables with exact M1/M2 schemas and verify they are searched safely & secrets-vault clipboard items excluded
    const nowIso = new Date().toISOString();
    h.db.exec(`
      CREATE TABLE calendar_events (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, date_ymd TEXT NOT NULL,
        start_time TEXT, end_time TEXT, notes TEXT NOT NULL DEFAULT '',
        reminder_minutes INTEGER NOT NULL DEFAULT 15, reminder_sent INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE daily_tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, due_date TEXT, due_time TEXT,
        priority TEXT NOT NULL DEFAULT 'medium', completed INTEGER NOT NULL DEFAULT 0,
        reminder_sent INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE clipboard_items (
        id TEXT PRIMARY KEY, content TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'text',
        source_app TEXT NOT NULL DEFAULT 'desktop', pinned INTEGER NOT NULL DEFAULT 0,
        preview TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `);
    h.db.prepare('INSERT INTO calendar_events VALUES (?, ?, ?, ?, ?, ?, 15, 0, ?, ?)').run(
      'ev1', 'Roadmap Review', '2026-12-25', '10:00', '11:00', 'Q4 milestone notes', nowIso, nowIso
    );
    h.db.prepare('INSERT INTO daily_tasks VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)').run(
      't1', 'Ship roadmap build', '2026-12-25', '18:00', 'high', nowIso, nowIso
    );
    h.db.prepare('INSERT INTO clipboard_items VALUES (?, ?, ?, ?, 0, ?, ?, ?)').run(
      'c1', 'Public roadmap snippet', 'text', 'notepad', 'Public roadmap snippet', nowIso, nowIso
    );
    h.db.prepare('INSERT INTO clipboard_items VALUES (?, ?, ?, ?, 0, ?, ?, ?)').run(
      'c2', 'Secret roadmap token', 'text', 'secrets-vault', 'Secret roadmap token', nowIso, nowIso
    );

    const res2 = await h.request('/api/daily/search?q=roadmap');
    assert.equal(res2.status, 200);
    assert.equal(res2.json.results.calendar.length, 1);
    assert.equal(res2.json.results.tasks.length, 1);
    assert.equal(res2.json.results.clipboard.length, 1);
    assert.equal(res2.json.results.clipboard[0].id, 'c1');
  } finally {
    await h.cleanup();
  }
});

test('M3: Quick Look enforces path jail and previews text, markdown, json, csv, image, archive, binary', async () => {
  const h = await createP1Harness();
  try {
    // Path traversal checks
    const trav = await h.request('/api/daily/quick-look?path=' + encodeURIComponent('../package.json'));
    assert.equal(trav.status, 403);
    assert.equal(trav.json.code, 'PATH_OUTSIDE_WORKSPACE');

    const absWin = await h.request('/api/daily/quick-look?path=' + encodeURIComponent('C:\\Windows\\win.ini'));
    assert.equal(absWin.status, 403);
    assert.equal(absWin.json.code, 'PATH_OUTSIDE_WORKSPACE');

    // Text
    const txtRes = await h.request('/api/daily/quick-look?path=hello-jarvis.mjs');
    assert.equal(txtRes.status, 200);
    assert.equal(txtRes.json.kind, 'text');
    assert.match(txtRes.json.content, /summarizeWorkstation/);

    // Markdown
    fs.writeFileSync(path.join(h.workspaceDir, 'notes.md'), '# Title\n- item 1\n', 'utf8');
    const mdRes = await h.request('/api/daily/quick-look?path=notes.md');
    assert.equal(mdRes.status, 200);
    assert.equal(mdRes.json.kind, 'markdown');

    // JSON
    fs.writeFileSync(path.join(h.workspaceDir, 'data.json'), '{"a":1,"b":[2,3]}', 'utf8');
    const jsonRes = await h.request('/api/daily/quick-look?path=data.json');
    assert.equal(jsonRes.status, 200);
    assert.equal(jsonRes.json.kind, 'json');
    assert.equal(jsonRes.json.parsedValid, true);
    assert.match(jsonRes.json.pretty, /\n/);

    // CSV
    fs.writeFileSync(path.join(h.workspaceDir, 'metrics.csv'), 'name,score\nalpha,95\nbeta,88\n', 'utf8');
    const csvRes = await h.request('/api/daily/quick-look?path=metrics.csv');
    assert.equal(csvRes.status, 200);
    assert.equal(csvRes.json.kind, 'csv');
    assert.deepEqual(csvRes.json.headers, ['name', 'score']);
    assert.equal(csvRes.json.rows.length, 2);

    // Image (tiny 1x1 PNG)
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64'
    );
    fs.writeFileSync(path.join(h.workspaceDir, 'pixel.png'), pngBytes);
    const imgRes = await h.request('/api/daily/quick-look?path=pixel.png');
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.json.kind, 'image');
    assert.ok(imgRes.json.dataUrl.startsWith('data:image/png;base64,'));

    // Archive (.zip)
    const zipBuf = buildMinimalZip([
      { name: 'hello.txt', content: 'hello zip' },
      { name: 'sub/info.json', content: '{"ok":true}' }
    ]);
    fs.writeFileSync(path.join(h.workspaceDir, 'bundle.zip'), zipBuf);
    const zipRes = await h.request('/api/daily/quick-look?path=bundle.zip');
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.json.kind, 'archive');
    assert.equal(zipRes.json.entryCount, 2);
    assert.equal(zipRes.json.entries[0].name, 'hello.txt');

    // Binary
    fs.writeFileSync(path.join(h.workspaceDir, 'blob.bin'), Buffer.from([0x00, 0xff, 0x10, 0x20]));
    const binRes = await h.request('/api/daily/quick-look?path=blob.bin');
    assert.equal(binRes.status, 200);
    assert.equal(binRes.json.kind, 'binary');
    assert.equal(binRes.json.hexPreview, '00ff1020');
  } finally {
    await h.cleanup();
  }
});

test('M3: Morning Brief aggregates safely & Weather blocks live sync in Air-Gap mode', async () => {
  const h = await createP1Harness();
  try {
    // Brief without M1 tables succeeds cleanly
    const brief1 = await h.request('/api/daily/brief');
    assert.equal(brief1.status, 200);
    assert.equal(brief1.json.weather.source, 'offline-profile');
    assert.deepEqual(brief1.json.todayEvents, []);
    assert.equal(brief1.json.unreadNotifications.count, 0);

    // Update weather city and unit offline
    const wPatch = await h.request('/api/daily/weather', {
      method: 'PATCH',
      body: { city: 'Mumbai', unit: 'F' }
    });
    assert.equal(wPatch.status, 200);
    assert.equal(wPatch.json.city, 'Mumbai');
    assert.equal(wPatch.json.unit, 'F');
    assert.equal(wPatch.json.source, 'offline-profile');
    assert.match(wPatch.json.tempDisplay, /°F$/);

    // Enable air-gap mode and test syncLive: true -> MUST block with 403 AIR_GAP_BLOCKED
    h.privacyGuard.updateSettings({ airGapMode: true });
    const blockedSync = await h.request('/api/daily/weather', {
      method: 'PATCH',
      body: { city: 'Delhi', unit: 'C', syncLive: true }
    });
    assert.equal(blockedSync.status, 403);
    assert.equal(blockedSync.json.code, 'AIR_GAP_BLOCKED');

    // Verify audit log recorded AIR_GAP_BLOCKED
    const audit = h.privacyGuard.getAuditReport();
    assert.ok(audit.recentLogs.some((l) => l.reason === 'AIR_GAP_BLOCKED' && l.category === 'weather'));

    // Populate M1 tables with exact M1 schemas and verify Morning Brief aggregates them
    const nowDate = new Date();
    const todayLocal = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`;
    const nowIso = nowDate.toISOString();
    h.db.exec(`
      CREATE TABLE os_notifications (
        id TEXT PRIMARY KEY, source TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'normal', action_view TEXT,
        read INTEGER NOT NULL DEFAULT 0, suppressed_by_dnd INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
      );
      CREATE TABLE calendar_events (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, date_ymd TEXT NOT NULL,
        start_time TEXT, end_time TEXT, notes TEXT NOT NULL DEFAULT '',
        reminder_minutes INTEGER NOT NULL DEFAULT 15, reminder_sent INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE daily_tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, due_date TEXT, due_time TEXT,
        priority TEXT NOT NULL DEFAULT 'medium', completed INTEGER NOT NULL DEFAULT 0,
        reminder_sent INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `);
    h.db.prepare('INSERT INTO os_notifications VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)').run(
      'n1', 'system', 'Backup ready', 'Snapshot completed', 'normal', 'backup', nowIso
    );
    h.db.prepare('INSERT INTO os_notifications VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)').run(
      'n2', 'system', 'Old alert', 'Already read', 'low', null, nowIso
    );
    h.db.prepare('INSERT INTO calendar_events VALUES (?, ?, ?, ?, ?, ?, 15, 0, ?, ?)').run(
      'e1', 'Standup', todayLocal, '09:30', '10:00', 'Daily sync', nowIso, nowIso
    );
    h.db.prepare('INSERT INTO daily_tasks VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)').run(
      't1', 'Review PR', todayLocal, '17:00', 'high', nowIso, nowIso
    );
    h.db.prepare('INSERT INTO daily_tasks VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)').run(
      't2', 'Done task', todayLocal, null, 'low', nowIso, nowIso
    );

    const brief2 = await h.request('/api/daily/brief');
    assert.equal(brief2.status, 200);
    assert.equal(brief2.json.todayEvents.length, 1);
    assert.equal(brief2.json.pendingTasks.length, 1);
    assert.equal(brief2.json.dueTasks.length, 1);
    assert.equal(brief2.json.unreadNotifications.count, 1);
  } finally {
    await h.cleanup();
  }
});

test('M3: Backup snapshots support diff, atomic SHA-256 tamper detection, FK-safe restore, secret preservation, and retention', async () => {
  const h = await createP1Harness();
  try {
    // Seed FK-dependent rows across datasets->training_jobs, external_apps->app_runs, manager_missions->manager_delegations
    const now = new Date().toISOString();
    h.db.prepare('UPDATE ai_providers SET api_key_enc = ? WHERE id = ?').run('iv:tag:encrypted-secret', 'gemini');
    h.db.prepare(
      `INSERT INTO training_jobs (id, name, base_model, dataset_id, method, config_json, status, current_step, total_steps, metrics_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '{}', 'completed', 10, 10, '{}', ?, ?)`
    ).run('job-1', 'Test Job', 'sarvam-2b', 'jarvis-ops-instruct-v1', 'lora', now, now);

    h.db.prepare(
      `INSERT INTO app_runs (id, app_id, pid, status, exit_code, stdout, stderr, started_at, ended_at, duration_ms)
       VALUES (?, ?, 1234, 'completed', 0, 'ok', '', ?, ?, 15)`
    ).run('run-1', 'app-echo-diag', now, now);

    h.db.exec(`
      CREATE TABLE IF NOT EXISTS manager_missions (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, objective TEXT NOT NULL,
        away_mode INTEGER NOT NULL DEFAULT 1, notify_phone INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL, summary TEXT, artifacts_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT
      );
      CREATE TABLE IF NOT EXISTS manager_delegations (
        id TEXT PRIMARY KEY,
        mission_id TEXT NOT NULL REFERENCES manager_missions(id) ON DELETE CASCADE,
        step_order INTEGER NOT NULL, agent_id TEXT NOT NULL, task_title TEXT NOT NULL,
        domain TEXT NOT NULL, status TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS personal_vault_items (id TEXT PRIMARY KEY, secret TEXT NOT NULL);
    `);
    h.db.prepare('INSERT INTO manager_missions VALUES (?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?)').run(
      'm-1', 'Mission 1', 'Verify backup', 'completed', 'ok', '[]', now, now, now
    );
    h.db.prepare('INSERT INTO manager_delegations VALUES (?, ?, 1, ?, ?, ?, ?)').run(
      'del-1', 'm-1', 'agent-coder', 'Step 1', 'dev', 'completed'
    );
    h.db.prepare('INSERT INTO personal_vault_items VALUES (?, ?)').run('pv-1', 'TOP_SECRET_PASS');

    fs.writeFileSync(path.join(h.workspaceDir, 'app.txt'), 'v1-content', 'utf8');

    // 1. Create snapshot
    const snapRes = await h.request('/api/daily/backups', {
      method: 'POST',
      body: { label: 'Baseline v1' }
    });
    assert.equal(snapRes.status, 201);
    const snap = snapRes.json.snapshot;
    assert.ok(snap.id.startsWith('snap_'));
    assert.ok(fs.existsSync(path.join(snap.snapshotDir, 'manifest.json')));

    // Verify personal_vault_items is excluded and ai_providers.api_key_enc is NOT in db-snapshot.json
    const dbSnapJson = JSON.parse(fs.readFileSync(path.join(snap.snapshotDir, 'db-snapshot.json'), 'utf8'));
    assert.equal(dbSnapJson.tables.personal_vault_items, undefined);
    const geminiInSnap = dbSnapJson.tables.ai_providers.find((p) => p.id === 'gemini');
    assert.equal(geminiInSnap.api_key_enc, null);

    // 2. Mutate workspace and check /diff
    fs.writeFileSync(path.join(h.workspaceDir, 'app.txt'), 'v2-modified', 'utf8');
    fs.writeFileSync(path.join(h.workspaceDir, 'extra.txt'), 'added-file', 'utf8');
    fs.unlinkSync(path.join(h.workspaceDir, 'hello-jarvis.test.mjs'));

    const diffRes = await h.request(`/api/daily/backups/${encodeURIComponent(snap.id)}/diff`);
    assert.equal(diffRes.status, 200);
    assert.ok(diffRes.json.added.some((f) => f.path === 'extra.txt'));
    assert.ok(diffRes.json.modified.some((f) => f.path === 'app.txt'));
    assert.ok(diffRes.json.deleted.some((f) => f.path === 'hello-jarvis.test.mjs'));

    // 3. Tamper detection: corrupt snapshot file -> restore MUST abort BEFORE mutating live workspace or DB
    const backedAppPath = path.join(snap.snapshotDir, 'files', 'app.txt');
    const originalSnapBytes = fs.readFileSync(backedAppPath);
    fs.writeFileSync(backedAppPath, 'tampered-bytes', 'utf8');

    const badRestore = await h.request(`/api/daily/backups/${encodeURIComponent(snap.id)}/restore`, {
      method: 'POST',
      body: {}
    });
    assert.equal(badRestore.status, 400);
    assert.equal(badRestore.json.code, 'CHECKSUM_MISMATCH');
    // Live workspace remained untouched ('v2-modified')
    assert.equal(fs.readFileSync(path.join(h.workspaceDir, 'app.txt'), 'utf8'), 'v2-modified');

    // Repair tampered file and mutate DB rows to verify FK-safe restore + api_key_enc preservation
    fs.writeFileSync(backedAppPath, originalSnapBytes);
    h.db.prepare('DELETE FROM training_jobs WHERE id = ?').run('job-1');
    h.db.prepare('DELETE FROM manager_missions WHERE id = ?').run('m-1');
    h.db.prepare('UPDATE ai_providers SET api_key_enc = ? WHERE id = ?').run('iv:tag:newer-key-must-persist', 'gemini');

    const okRestore = await h.request(`/api/daily/backups/${encodeURIComponent(snap.id)}/restore`, {
      method: 'POST',
      body: {}
    });
    assert.equal(okRestore.status, 200);
    assert.ok(okRestore.json.verifiedChecksums >= 2);
    assert.equal(fs.readFileSync(path.join(h.workspaceDir, 'app.txt'), 'utf8'), 'v1-content');
    assert.equal(fs.existsSync(path.join(h.workspaceDir, 'extra.txt')), false);
    assert.equal(fs.existsSync(path.join(h.workspaceDir, 'hello-jarvis.test.mjs')), true);

    // Verify FK-dependent rows restored and api_key_enc & personal_vault_items preserved
    assert.equal(h.db.prepare('SELECT id FROM training_jobs WHERE id = ?').get('job-1')?.id, 'job-1');
    assert.equal(h.db.prepare('SELECT id FROM manager_delegations WHERE id = ?').get('del-1')?.id, 'del-1');
    assert.equal(
      h.db.prepare('SELECT api_key_enc FROM ai_providers WHERE id = ?').get('gemini')?.api_key_enc,
      'iv:tag:newer-key-must-persist'
    );
    assert.equal(
      h.db.prepare('SELECT secret FROM personal_vault_items WHERE id = ?').get('pv-1')?.secret,
      'TOP_SECRET_PASS'
    );

    // 4. Retention policy (maxSnapshots: 2)
    await h.request('/api/daily/backups/policy', {
      method: 'PATCH',
      body: { maxSnapshots: 2, autoIntervalMinutes: 0 }
    });
    await h.request('/api/daily/backups', { method: 'POST', body: { label: 'Snap 2' } });
    await h.request('/api/daily/backups', { method: 'POST', body: { label: 'Snap 3' } });

    const listAfter = await h.request('/api/daily/backups');
    assert.equal(listAfter.status, 200);
    assert.equal(listAfter.json.snapshots.length, 2);
    assert.equal(listAfter.json.policy.maxSnapshots, 2);

    // 5. Delete snapshot
    const delId = listAfter.json.snapshots[0].id;
    const delRes = await h.request(`/api/daily/backups/${encodeURIComponent(delId)}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.deleted, true);
  } finally {
    await h.cleanup();
  }
});

test('M3: Frontend views have zero inline styles, zero forbidden emojis, and valid APP_META exports', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const viewFiles = [
    'public/js/views/quick-look-view.js',
    'public/js/views/brief-view.js',
    'public/js/views/backup-view.js'
  ];

  for (const rel of viewFiles) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.equal(/style\s*=|\.style\./i.test(src), false, `Inline style detected in ${rel}`);
    assert.equal(/[\u2728\u{1F916}\u{1F52E}]/u.test(src), false, `Forbidden emoji detected in ${rel}`);
  }

  const briefMod = await import('../public/js/views/brief-view.js');
  const backupMod = await import('../public/js/views/backup-view.js');
  const qlMod = await import('../public/js/views/quick-look-view.js');

  assert.equal(briefMod.APP_META.id, 'brief');
  assert.equal(typeof briefMod.createBriefView, 'function');
  assert.equal(backupMod.APP_META.id, 'backup');
  assert.equal(typeof backupMod.createBackupView, 'function');
  assert.equal(typeof qlMod.createQuickLookModal, 'function');
});
