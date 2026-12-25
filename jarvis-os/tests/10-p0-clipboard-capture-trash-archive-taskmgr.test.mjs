import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { openDatabase } from '../src/core/db.mjs';
import { createPermissionVault } from '../src/core/permission-vault.mjs';
import { createSystemMetrics } from '../src/core/system-metrics.mjs';
import { createAppLauncher } from '../src/core/app-launcher.mjs';
import { createTrainingManager } from '../src/core/training-manager.mjs';
import { createManagerAgent } from '../src/core/manager-agent.mjs';
import { createDevModule } from '../src/modules/dev.mjs';
import { createDailyP0bRouter } from '../src/modules/daily-p0b-router.mjs';
import { removeDirWithRetry } from './helpers/test-env.mjs';

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-src 'self'"
};

import * as clipboardViewMod from '../public/js/views/clipboard-view.js';
import * as captureViewMod from '../public/js/views/capture-view.js';
import * as trashViewMod from '../public/js/views/trash-view.js';
import * as archiveViewMod from '../public/js/views/archive-view.js';
import * as taskManagerViewMod from '../public/js/views/task-manager-view.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIEWS_DIR = path.resolve(__dirname, '..', 'public', 'js', 'views');

// Valid 1x1 transparent PNG
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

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

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildCustomZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, 'utf8');
    const rawBuf = Buffer.isBuffer(item.raw) ? item.raw : Buffer.from(item.raw || '', 'utf8');
    const method = item.method ?? 0;
    const compBuf = item.compressed
      ? item.compressed
      : method === 8
        ? zlib.deflateRawSync(rawBuf)
        : rawBuf;
    const declaredSize = item.declaredUncompressedSize !== undefined
      ? item.declaredUncompressedSize
      : rawBuf.length;
    const entryCrc = item.crc32 !== undefined ? item.crc32 : crc32(rawBuf);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(entryCrc >>> 0, 14);
    lfh.writeUInt32LE(compBuf.length >>> 0, 18);
    lfh.writeUInt32LE(declaredSize >>> 0, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE((3 << 8) | 20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(entryCrc >>> 0, 16);
    cdh.writeUInt32LE(compBuf.length >>> 0, 20);
    cdh.writeUInt32LE(declaredSize >>> 0, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    cdh.writeUInt32LE(offset >>> 0, 42);

    localParts.push(lfh, nameBuf, compBuf);
    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length >>> 0, 12);
  eocd.writeUInt32LE(offset >>> 0, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

async function createP0bHarness() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-m2-test-'));
  const dbHandle = openDatabase(dataDir);
  const emittedEvents = [];
  const emit = (event, payload) => emittedEvents.push({ event, payload });

  const permissionVault = createPermissionVault({ db: dbHandle.db, emit });
  const appLauncher = createAppLauncher({ db: dbHandle.db, workspaceDir: dbHandle.workspaceDir, emit });
  const systemMetrics = createSystemMetrics({ db: dbHandle.db, dataDir: dbHandle.dataDir, appLauncher });
  const training = createTrainingManager({ db: dbHandle.db, checkpointsDir: dbHandle.checkpointsDir, emit });
  const dev = createDevModule({ workspaceDir: dbHandle.workspaceDir });
  const managerAgent = createManagerAgent({ db: dbHandle.db, dev, appLauncher, emit });

  const router = createDailyP0bRouter({
    db: dbHandle.db,
    dataDir: dbHandle.dataDir,
    workspaceDir: dbHandle.workspaceDir,
    dev,
    systemMetrics,
    appLauncher,
    training,
    managerAgent,
    permissionVault,
    emit
  });

  function makeHttpError(status, code, message) {
    const err = new Error(message);
    err.status = status;
    err.code = code;
    return err;
  }

  function applyHeaders(res) {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      res.setHeader(k, v);
    }
  }

  function sendJson(res, status, payload) {
    applyHeaders(res);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(payload));
  }

  function sendRaw(res, status, contentType, body) {
    applyHeaders(res);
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
      let total = 0;
      req.on('data', (c) => {
        total += c.length;
        if (total > 2 * 1024 * 1024) {
          req.destroy();
          reject(makeHttpError(400, 'VALIDATION_ERROR', 'Request body exceeds 2 MB limit'));
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) return resolve({});
        try {
          resolve(JSON.parse(raw));
        } catch {
          reject(makeHttpError(400, 'BAD_REQUEST', 'Invalid JSON'));
        }
      });
      req.on('error', reject);
    });
  }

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
      const status = Number.isInteger(err?.status) ? err.status : 500;
      sendJson(res, status, { error: err?.message || 'Error', code: err?.code || 'INTERNAL_ERROR' });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function request(urlPath, { method = 'GET', body } = {}) {
    const headers = {};
    let reqBody;
    if (body !== undefined) {
      reqBody = typeof body === 'string' ? body : JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(`${baseUrl}${urlPath}`, { method, headers, body: reqBody });
    const buf = Buffer.from(await res.arrayBuffer());
    const ct = res.headers.get('content-type') || '';
    const json = ct.includes('application/json') ? JSON.parse(buf.toString('utf8')) : null;
    return { status: res.status, headers: res.headers, buffer: buf, text: buf.toString('utf8'), json };
  }

  async function cleanup() {
    await Promise.allSettled([
      router.shutdown(),
      training.shutdown(),
      appLauncher.shutdown(),
      managerAgent.shutdown()
    ]);
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
    dbHandle.close();
    removeDirWithRetry(dataDir);
  }

  return {
    dataDir,
    workspaceDir: dbHandle.workspaceDir,
    db: dbHandle.db,
    router,
    appLauncher,
    training,
    managerAgent,
    emittedEvents,
    request,
    cleanup
  };
}

test('Clipboard History: CRUD, search, pin/unpin, 100 unpinned ring bound, and Vault exclusion', async () => {
  const h = await createP0bHarness();
  try {
    // Reject secrets-vault sourceApp
    const vaultSourceRes = await h.request('/api/daily/clipboard', {
      method: 'POST',
      body: { content: 'normal text', sourceApp: 'secrets-vault' }
    });
    assert.equal(vaultSourceRes.status, 400);
    assert.equal(vaultSourceRes.json.code, 'VALIDATION_ERROR');

    // Reject sensitive payment & personal data via permissionVault.classifySensitivity
    const sensitiveSamples = [
      'My card is 4111 1111 1111 1111',
      'Send to alice@oksbi via UPI',
      'IFSC code HDFC0001234',
      'PAN ABCDE1234F',
      'SSN 123-45-6789',
      'api_key=sk_test_99887766'
    ];
    for (const sample of sensitiveSamples) {
      const res = await h.request('/api/daily/clipboard', {
        method: 'POST',
        body: { content: sample, sourceApp: 'dev' }
      });
      assert.equal(res.status, 403, `Expected 403 for sample: ${sample}`);
      assert.equal(res.json.code, 'DENIED_BY_POLICY');
    }

    // Add pinned + unpinned items
    const p1 = await h.request('/api/daily/clipboard', {
      method: 'POST',
      body: { content: 'Pinned architecture note', kind: 'text', sourceApp: 'office', pinned: true }
    });
    assert.equal(p1.status, 201);
    assert.equal(p1.json.item.pinned, true);

    const u1 = await h.request('/api/daily/clipboard', {
      method: 'POST',
      body: { content: 'const hello = "jarvis";', kind: 'code', sourceApp: 'dev' }
    });
    assert.equal(u1.status, 201);
    assert.equal(u1.json.item.pinned, false);

    // Search query
    const searchRes = await h.request('/api/daily/clipboard?q=jarvis');
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.json.items.length, 1);
    assert.equal(searchRes.json.items[0].id, u1.json.item.id);

    // Pin & unpin
    const pinRes = await h.request(`/api/daily/clipboard/${u1.json.item.id}`, {
      method: 'PATCH',
      body: { pinned: true }
    });
    assert.equal(pinRes.status, 200);
    assert.equal(pinRes.json.item.pinned, true);

    const unpinRes = await h.request(`/api/daily/clipboard/${u1.json.item.id}`, {
      method: 'PATCH',
      body: { pinned: false }
    });
    assert.equal(unpinRes.status, 200);
    assert.equal(unpinRes.json.item.pinned, false);

    // Ring bound: add 104 more unpinned items -> total unpinned must stay capped at 100 while pinned remains intact
    for (let i = 0; i < 104; i += 1) {
      const r = await h.request('/api/daily/clipboard', {
        method: 'POST',
        body: { content: `ring-item-${i}`, sourceApp: 'terminal' }
      });
      assert.equal(r.status, 201);
    }

    const listAll = await h.request('/api/daily/clipboard');
    assert.equal(listAll.status, 200);
    const unpinnedCount = listAll.json.items.filter((x) => !x.pinned).length;
    const pinnedCount = listAll.json.items.filter((x) => x.pinned).length;
    assert.equal(unpinnedCount, 100);
    assert.equal(pinnedCount, 1);

    // Delete single item
    const lastId = listAll.json.items[listAll.json.items.length - 1].id;
    const delRes = await h.request(`/api/daily/clipboard/${lastId}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.deleted, true);

    // Clear unpinned keeps pinned
    const clearRes = await h.request('/api/daily/clipboard/clear', { method: 'POST', body: {} });
    assert.equal(clearRes.status, 200);
    assert.equal(clearRes.json.clearedCount, 99);

    const afterClear = await h.request('/api/daily/clipboard');
    assert.equal(afterClear.json.items.length, 1);
    assert.equal(afterClear.json.items[0].id, p1.json.item.id);
  } finally {
    await h.cleanup();
  }
});

test('Screen Capture: PNG validation, 1.5 MB limit, workspace/captures storage, image serving & delete', async () => {
  const h = await createP0bHarness();
  try {
    // Reject wrong dataUrl prefix
    const badPrefix = await h.request('/api/daily/captures', {
      method: 'POST',
      body: { title: 'Bad', dataUrl: `data:image/jpeg;base64,${TINY_PNG_BASE64}` }
    });
    assert.equal(badPrefix.status, 400);
    assert.equal(badPrefix.json.code, 'VALIDATION_ERROR');

    // Reject invalid PNG header
    const badHeader = await h.request('/api/daily/captures', {
      method: 'POST',
      body: { title: 'FakePNG', dataUrl: `data:image/png;base64,${Buffer.from('NOT_A_PNG_HEADER').toString('base64')}` }
    });
    assert.equal(badHeader.status, 400);
    assert.equal(badHeader.json.code, 'VALIDATION_ERROR');

    // Reject path traversal in filename
    const travRes = await h.request('/api/daily/captures', {
      method: 'POST',
      body: { title: 'Trav', filename: '../../outside.png', dataUrl: TINY_PNG_DATA_URL }
    });
    assert.equal(travRes.status, 403);
    assert.equal(travRes.json.code, 'PATH_OUTSIDE_WORKSPACE');

    // Reject > 1.5 MB decoded PNG directly at module boundary
    const oversizedBuf = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(Math.floor(1.5 * 1024 * 1024) + 64, 0x41)
    ]);
    assert.throws(
      () => h.router.capture.saveCapture({
        title: 'TooBig',
        dataUrl: `data:image/png;base64,${oversizedBuf.toString('base64')}`
      }),
      (err) => err.status === 400 && err.code === 'VALIDATION_ERROR'
    );

    // Save valid capture
    const saveRes = await h.request('/api/daily/captures', {
      method: 'POST',
      body: { title: 'Desktop Shot', filename: 'shot-1.png', dataUrl: TINY_PNG_DATA_URL, width: 800, height: 450 }
    });
    assert.equal(saveRes.status, 201);
    const cap = saveRes.json.capture;
    assert.ok(cap.id);
    assert.equal(cap.filePath, 'captures/shot-1.png');
    assert.ok(fs.existsSync(path.join(h.workspaceDir, 'captures', 'shot-1.png')));

    // List captures
    const listRes = await h.request('/api/daily/captures');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.captures.length, 1);

    // Serve PNG image
    const imgRes = await h.request(`/api/daily/captures/${cap.id}/image`);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get('content-type'), 'image/png');
    assert.deepEqual(imgRes.buffer, Buffer.from(TINY_PNG_BASE64, 'base64'));

    // Delete capture
    const delRes = await h.request(`/api/daily/captures/${cap.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.deleted, true);
    assert.equal(fs.existsSync(path.join(h.workspaceDir, 'captures', 'shot-1.png')), false);
  } finally {
    await h.cleanup();
  }
});

test('Trash: move file/dir, path jail, collision-safe restore, purge & empty', async () => {
  const h = await createP0bHarness();
  try {
    // Reject path outside workspace
    const outsideRes = await h.request('/api/daily/trash/move', {
      method: 'POST',
      body: { path: '../jarvis.db' }
    });
    assert.equal(outsideRes.status, 403);
    assert.equal(outsideRes.json.code, 'PATH_OUTSIDE_WORKSPACE');

    // Create file & folder in workspace
    fs.writeFileSync(path.join(h.workspaceDir, 'report.txt'), 'original-content', 'utf8');
    fs.mkdirSync(path.join(h.workspaceDir, 'tempdir'), { recursive: true });
    fs.writeFileSync(path.join(h.workspaceDir, 'tempdir', 'inner.txt'), 'dir-content', 'utf8');

    // Move file to trash
    const moveFileRes = await h.request('/api/daily/trash/move', {
      method: 'POST',
      body: { path: 'report.txt' }
    });
    assert.equal(moveFileRes.status, 200);
    const fileTrashId = moveFileRes.json.item.id;
    assert.equal(fs.existsSync(path.join(h.workspaceDir, 'report.txt')), false);
    assert.equal(fs.existsSync(path.join(h.dataDir, 'trash', fileTrashId)), true);

    // Move dir to trash
    const moveDirRes = await h.request('/api/daily/trash/move', {
      method: 'POST',
      body: { path: 'tempdir' }
    });
    assert.equal(moveDirRes.status, 200);
    const dirTrashId = moveDirRes.json.item.id;
    assert.equal(fs.existsSync(path.join(h.workspaceDir, 'tempdir')), false);
    assert.equal(fs.existsSync(path.join(h.dataDir, 'trash', dirTrashId, 'inner.txt')), true);

    // List trash
    const listRes = await h.request('/api/daily/trash');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.items.length, 2);

    // Create colliding file at report.txt before restoring
    fs.writeFileSync(path.join(h.workspaceDir, 'report.txt'), 'newer-file-do-not-overwrite', 'utf8');

    // Reject restore outside workspace
    const badRestore = await h.request(`/api/daily/trash/${fileTrashId}/restore`, {
      method: 'POST',
      body: { targetPath: '../../evil.txt' }
    });
    assert.equal(badRestore.status, 403);
    assert.equal(badRestore.json.code, 'PATH_OUTSIDE_WORKSPACE');

    // Collision-safe restore
    const restoreRes = await h.request(`/api/daily/trash/${fileTrashId}/restore`, {
      method: 'POST',
      body: {}
    });
    assert.equal(restoreRes.status, 200);
    assert.notEqual(restoreRes.json.restoredPath, 'report.txt');
    assert.equal(fs.readFileSync(path.join(h.workspaceDir, 'report.txt'), 'utf8'), 'newer-file-do-not-overwrite');
    assert.equal(fs.readFileSync(path.join(h.workspaceDir, restoreRes.json.restoredPath), 'utf8'), 'original-content');

    // Purge directory from trash
    const purgeRes = await h.request(`/api/daily/trash/${dirTrashId}`, { method: 'DELETE' });
    assert.equal(purgeRes.status, 200);
    assert.equal(purgeRes.json.purged, true);
    assert.equal(fs.existsSync(path.join(h.dataDir, 'trash', dirTrashId)), false);

    // Add another file and test emptyTrash
    fs.writeFileSync(path.join(h.workspaceDir, 'temp-empty.txt'), 'bye', 'utf8');
    await h.request('/api/daily/trash/move', { method: 'POST', body: { path: 'temp-empty.txt' } });
    const emptyRes = await h.request('/api/daily/trash/empty', { method: 'POST', body: {} });
    assert.equal(emptyRes.status, 200);
    assert.equal(emptyRes.json.purgedCount, 1);
    const listAfterEmpty = await h.request('/api/daily/trash');
    assert.equal(listAfterEmpty.json.items.length, 0);
  } finally {
    await h.cleanup();
  }
});

test('Archive: Pure-Node ZIP compress/list/extract, Zip-Slip rejection & Zip-Bomb bounds', async () => {
  const h = await createP0bHarness();
  try {
    fs.mkdirSync(path.join(h.workspaceDir, 'docs'), { recursive: true });
    const bigText = 'Jarvis OS zero-dependency compression test line.\n'.repeat(200);
    fs.writeFileSync(path.join(h.workspaceDir, 'docs', 'guide.txt'), bigText, 'utf8');
    fs.writeFileSync(path.join(h.workspaceDir, 'tiny.txt'), 'abc', 'utf8');

    // Compress
    const compRes = await h.request('/api/daily/archive/compress', {
      method: 'POST',
      body: { paths: ['docs', 'tiny.txt'], outputPath: 'bundle.zip' }
    });
    assert.equal(compRes.status, 201);
    assert.equal(compRes.json.outputPath, 'bundle.zip');
    assert.equal(compRes.json.entryCount, 2);
    assert.ok(compRes.json.compressedBytes < compRes.json.totalBytes);

    // List entries
    const listRes = await h.request('/api/daily/archive/list?path=bundle.zip');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.entries.length, 2);
    const guideEntry = listRes.json.entries.find((e) => e.name === 'docs/guide.txt');
    const tinyEntry = listRes.json.entries.find((e) => e.name === 'tiny.txt');
    assert.equal(guideEntry.method, 'deflate');
    assert.equal(tinyEntry.method, 'store');

    // Extract to workspace/extracted
    const extRes = await h.request('/api/daily/archive/extract', {
      method: 'POST',
      body: { archivePath: 'bundle.zip', destDir: 'extracted' }
    });
    assert.equal(extRes.status, 200);
    assert.equal(extRes.json.extractedFiles.length, 2);
    assert.equal(
      fs.readFileSync(path.join(h.workspaceDir, 'extracted', 'docs', 'guide.txt'), 'utf8'),
      bigText
    );
    assert.equal(fs.readFileSync(path.join(h.workspaceDir, 'extracted', 'tiny.txt'), 'utf8'), 'abc');

    // Zip-Slip rejection (.., absolute, drive letter, null byte)
    const zipSlipPayloads = [
      '../../escape.txt',
      '/etc/passwd',
      'C:\\Windows\\evil.txt',
      'safe\0evil.txt'
    ];
    for (const badName of zipSlipPayloads) {
      const zipBuf = buildCustomZip([
        { name: 'ok.txt', raw: 'safe' },
        { name: badName, raw: 'pwned' }
      ]);
      fs.writeFileSync(path.join(h.workspaceDir, 'slip.zip'), zipBuf);
      const slipRes = await h.request('/api/daily/archive/extract', {
        method: 'POST',
        body: { archivePath: 'slip.zip', destDir: 'slip-out' }
      });
      assert.equal(slipRes.status, 403, `Expected 403 Zip-Slip rejection for ${badName}`);
      assert.equal(slipRes.json.code, 'PATH_OUTSIDE_WORKSPACE');
      // Atomic validation ensures ok.txt was NOT extracted either
      assert.equal(fs.existsSync(path.join(h.workspaceDir, 'slip-out', 'ok.txt')), false);
    }

    // Zip-Bomb 1: > 500 entries
    const manyEntries = Array.from({ length: 505 }, (_, i) => ({ name: `f${i}.txt`, raw: 'x' }));
    fs.writeFileSync(path.join(h.workspaceDir, 'many.zip'), buildCustomZip(manyEntries));
    const manyRes = await h.request('/api/daily/archive/extract', {
      method: 'POST',
      body: { archivePath: 'many.zip', destDir: 'many-out' }
    });
    assert.equal(manyRes.status, 400);
    assert.equal(manyRes.json.code, 'VALIDATION_ERROR');

    // Zip-Bomb 2: Spoofed uncompressedSize=100 in header, actual deflate stream > 50 MB
    const bombRaw = Buffer.alloc(51 * 1024 * 1024, 0);
    const bombCompressed = zlib.deflateRawSync(bombRaw);
    const bombZip = buildCustomZip([
      {
        name: 'bomb.bin',
        method: 8,
        compressed: bombCompressed,
        declaredUncompressedSize: 100,
        crc32: crc32(bombRaw)
      }
    ]);
    fs.writeFileSync(path.join(h.workspaceDir, 'bomb.zip'), bombZip);
    const bombRes = await h.request('/api/daily/archive/extract', {
      method: 'POST',
      body: { archivePath: 'bomb.zip', destDir: 'bomb-out' }
    });
    assert.equal(bombRes.status, 400);
    assert.equal(bombRes.json.code, 'VALIDATION_ERROR');
  } finally {
    await h.cleanup();
  }
});

test('Task Manager: live CPU/RAM snapshot and end-task for external-run, training-job, and mission', async () => {
  const h = await createP0bHarness();
  try {
    // 1. Register & launch a long-running external app
    const regApp = h.appLauncher.registerApp({
      name: 'Sleep Probe',
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 10000)']
    });
    const run = h.appLauncher.launchApp(regApp.id, { timeoutMs: 15000 });

    // 2. Start a training job
    const job = h.training.createJob({
      name: 'TaskMgr Cancel Test Job',
      baseModel: 'sarvam-2b-q4_k_m',
      datasetId: 'jarvis-ops-instruct-v1',
      totalSteps: 20,
      stepIntervalMs: 150
    });

    // 3. Start an autonomous manager mission
    const mission = h.managerAgent.submitMission({
      title: 'TaskMgr Cancel Mission',
      objective: 'Verify task manager can cancel running missions cleanly',
      notifyPhone: false,
      stepIntervalMs: 150
    });

    const snap = await h.request('/api/daily/task-manager');
    assert.equal(snap.status, 200);
    assert.equal(typeof snap.json.cpuPercent, 'number');
    assert.ok(snap.json.cpuCores >= 1);
    assert.ok(snap.json.memTotalMb > 0);
    assert.ok(snap.json.nodeProcess.rssMb > 0);
    assert.ok(snap.json.externalRuns.some((r) => r.id === run.runId && r.status === 'running'));
    assert.ok(snap.json.trainingJobs.some((j) => j.id === job.id));
    assert.ok(snap.json.missions.some((m) => m.id === mission.id));

    // End external run
    const endRun = await h.request('/api/daily/task-manager/end-task', {
      method: 'POST',
      body: { kind: 'external-run', id: run.runId }
    });
    assert.equal(endRun.status, 200);
    assert.equal(endRun.json.ok, true);
    assert.equal(endRun.json.status, 'stopped');

    // End training job
    const endJob = await h.request('/api/daily/task-manager/end-task', {
      method: 'POST',
      body: { kind: 'training-job', id: job.id }
    });
    assert.equal(endJob.status, 200);
    assert.equal(endJob.json.ok, true);
    assert.equal(endJob.json.status, 'cancelled');

    // End mission
    const endMission = await h.request('/api/daily/task-manager/end-task', {
      method: 'POST',
      body: { kind: 'mission', id: mission.id }
    });
    assert.equal(endMission.status, 200);
    assert.equal(endMission.json.ok, true);
    assert.equal(endMission.json.status, 'cancelled');

    // Invalid kind rejected
    const badKind = await h.request('/api/daily/task-manager/end-task', {
      method: 'POST',
      body: { kind: 'invalid-kind', id: 'x' }
    });
    assert.equal(badKind.status, 400);
    assert.equal(badKind.json.code, 'VALIDATION_ERROR');
  } finally {
    await h.cleanup();
  }
});

test('Frontend M2 views: exports, APP_META, zero inline styles, and zero forbidden emojis', () => {
  const viewModules = [
    { mod: clipboardViewMod, fn: 'createClipboardView', id: 'clipboard', file: 'clipboard-view.js' },
    { mod: captureViewMod, fn: 'createCaptureView', id: 'capture', file: 'capture-view.js' },
    { mod: trashViewMod, fn: 'createTrashView', id: 'trash', file: 'trash-view.js' },
    { mod: archiveViewMod, fn: 'createArchiveView', id: 'archive', file: 'archive-view.js' },
    { mod: taskManagerViewMod, fn: 'createTaskManagerView', id: 'taskmanager', file: 'task-manager-view.js' }
  ];

  for (const entry of viewModules) {
    assert.ok(entry.mod.APP_META, `${entry.file} must export APP_META`);
    assert.equal(entry.mod.APP_META.id, entry.id);
    assert.ok(entry.mod.APP_META.label && entry.mod.APP_META.title);
    assert.ok(entry.mod.APP_META.defaultRect?.width > 0);
    assert.ok(Array.isArray(entry.mod.APP_META.keywords));
    assert.equal(typeof entry.mod[entry.fn], 'function');

    // Verify graceful initialization in headless Node (no document)
    const ctrl = entry.mod[entry.fn]({});
    assert.equal(typeof ctrl.init, 'function');
    assert.equal(typeof ctrl.refresh, 'function');
    ctrl.init();

    const source = fs.readFileSync(path.join(VIEWS_DIR, entry.file), 'utf8');
    assert.equal(/\bstyle\s*=/.test(source), false, `${entry.file} must not contain inline style= attributes`);
    assert.equal(/\.style\./.test(source), false, `${entry.file} must not mutate el.style.*`);
    assert.equal(/<style/i.test(source), false, `${entry.file} must not inject <style> tags`);
    assert.equal(/\u2728|\u{1F916}|\u{1F52E}/u.test(source), false, `${entry.file} must not contain forbidden emojis`);
  }
});
