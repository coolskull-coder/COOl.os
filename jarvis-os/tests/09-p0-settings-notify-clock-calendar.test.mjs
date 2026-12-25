import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openDatabase } from '../src/core/db.mjs';
import { createDailyP0aRouter } from '../src/modules/daily-p0a-router.mjs';
import { removeDirWithRetry } from './helpers/test-env.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-src 'self'"
});

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function applySecurityHeaders(res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(name, value);
  }
}

function sendJson(res, status, payload) {
  applySecurityHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(payload));
}

function sendRaw(res, status, contentType, body) {
  applySecurityHeaders(res);
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        settled = true;
        req.destroy();
        reject(makeHttpError(400, 'VALIDATION_ERROR', 'Request body exceeds 2 MB limit'));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(makeHttpError(400, 'VALIDATION_ERROR', 'JSON body must be an object'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(makeHttpError(400, 'BAD_REQUEST', 'Invalid JSON request body'));
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(makeHttpError(400, 'BAD_REQUEST', err?.message || 'Failed to read request body'));
    });
  });
}

function matchPath(pathname, regex) {
  const m = regex.exec(pathname);
  if (!m) return null;
  return m.slice(1).map((v) => {
    try {
      return decodeURIComponent(v);
    } catch {
      throw makeHttpError(400, 'BAD_REQUEST', 'Malformed path parameter');
    }
  });
}

async function createIsolatedP0aHarness(existingDataDir = null) {
  const ownsDataDir = !existingDataDir;
  const dataDir = existingDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-m1-test-'));
  const dbHandle = openDatabase(dataDir);
  const emittedEvents = [];

  function emit(event, payload) {
    emittedEvents.push({ event, payload });
  }

  const router = createDailyP0aRouter({ db: dbHandle.db, emit });
  const helpers = { readJsonBody, sendJson, sendRaw, makeHttpError, matchPath };

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const handled = await router.handleRoute(req, res, urlObj, helpers);
      if (!handled) {
        sendJson(res, 404, { error: 'Not found', code: 'NOT_FOUND' });
      }
    } catch (err) {
      const status = Number.isInteger(err?.status) ? err.status : 500;
      const code = err?.code || 'INTERNAL_ERROR';
      sendJson(res, status, { error: err?.message || 'Internal error', code });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}`;

  async function request(urlPath, { method = 'GET', body } = {}) {
    const headers = {};
    let reqBody;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      reqBody = JSON.stringify(body);
    }
    const res = await fetch(`${url}${urlPath}`, { method, headers, body: reqBody });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, text, json };
  }

  async function close({ keepDir = false } = {}) {
    await router.shutdown();
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    await new Promise((resolve) => server.close(() => resolve()));
    dbHandle.close();
    if (ownsDataDir && !keepDir) {
      removeDirWithRetry(dataDir);
    }
  }

  return {
    dataDir,
    url,
    router,
    emittedEvents,
    request,
    close
  };
}

test('M1 Quick Settings: defaults, validation, network interface inspection, persistence, and SSE emit', async () => {
  const h = await createIsolatedP0aHarness();
  try {
    const initial = await h.request('/api/daily/quick-settings');
    assert.equal(initial.status, 200);
    assert.equal(initial.json.volume, 75);
    assert.equal(initial.json.muted, false);
    assert.equal(initial.json.brightness, 100);
    assert.equal(initial.json.wifiEnabled, true);
    assert.equal(initial.json.focusMode, false);
    assert.equal(initial.json.mediaPlaying, false);
    assert.ok(Array.isArray(initial.json.interfaces));
    assert.ok(initial.json.interfaces.length > 0);
    for (const iface of initial.json.interfaces) {
      assert.equal(typeof iface.name, 'string');
      assert.equal(typeof iface.address, 'string');
      assert.equal(typeof iface.internal, 'boolean');
    }

    // Invalid ranges/types rejected cleanly
    const badVol = await h.request('/api/daily/quick-settings', {
      method: 'PATCH',
      body: { volume: 120 }
    });
    assert.equal(badVol.status, 400);
    assert.equal(badVol.json.code, 'VALIDATION_ERROR');

    const badBright = await h.request('/api/daily/quick-settings', {
      method: 'PATCH',
      body: { brightness: 10 }
    });
    assert.equal(badBright.status, 400);
    assert.equal(badBright.json.code, 'VALIDATION_ERROR');

    const badBool = await h.request('/api/daily/quick-settings', {
      method: 'PATCH',
      body: { muted: 'yes' }
    });
    assert.equal(badBool.status, 400);

    // Valid update + SSE emit
    const updated = await h.request('/api/daily/quick-settings', {
      method: 'PATCH',
      body: {
        volume: 42,
        muted: true,
        brightness: 65,
        wifiEnabled: false,
        focusMode: true,
        mediaPlaying: true,
        mediaTrack: 'Sovereign Lo-Fi Sine',
        mediaPositionSec: 18
      }
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.volume, 42);
    assert.equal(updated.json.muted, true);
    assert.equal(updated.json.brightness, 65);
    assert.equal(updated.json.wifiEnabled, false);
    assert.equal(updated.json.focusMode, true);
    assert.equal(updated.json.mediaPlaying, true);
    assert.equal(updated.json.mediaTrack, 'Sovereign Lo-Fi Sine');
    assert.equal(updated.json.mediaPositionSec, 18);

    const emitted = h.emittedEvents.find((e) => e.event === 'daily:quick_settings');
    assert.ok(emitted);
    assert.equal(emitted.payload.volume, 42);
    assert.equal(emitted.payload.focusMode, true);

    // Reopen DB and verify SQLite persistence
    await h.close({ keepDir: true });
    const h2 = await createIsolatedP0aHarness(h.dataDir);
    try {
      const persisted = await h2.request('/api/daily/quick-settings');
      assert.equal(persisted.status, 200);
      assert.equal(persisted.json.volume, 42);
      assert.equal(persisted.json.brightness, 65);
      assert.equal(persisted.json.focusMode, true);
    } finally {
      await h2.close();
      removeDirWithRetry(h.dataDir);
    }
  } catch (err) {
    await h.close();
    throw err;
  }
});

test('M1 Notifications & DND: push, list, DND suppression sync, read, read-all, dismiss, clear', async () => {
  const h = await createIsolatedP0aHarness();
  try {
    const empty = await h.request('/api/daily/notifications');
    assert.equal(empty.status, 200);
    assert.equal(empty.json.notifications.length, 0);
    assert.equal(empty.json.unreadCount, 0);
    assert.equal(empty.json.dndEnabled, false);

    // Push normal notification (DND off -> showBanner: true)
    const p1 = await h.request('/api/daily/notifications', {
      method: 'POST',
      body: {
        source: 'system',
        title: 'Workspace Ready',
        body: 'All local subsystems initialized.',
        priority: 'normal',
        actionView: 'system'
      }
    });
    assert.equal(p1.status, 201);
    assert.equal(p1.json.showBanner, true);
    assert.equal(p1.json.notification.suppressedByDnd, false);
    assert.equal(p1.json.notification.read, false);

    const ntfEvent = h.emittedEvents.find((e) => e.event === 'daily:notification');
    assert.ok(ntfEvent);
    assert.equal(ntfEvent.payload.showBanner, true);

    // Enable DND via Quick Settings focusMode
    const dndOn = await h.request('/api/daily/quick-settings', {
      method: 'PATCH',
      body: { focusMode: true }
    });
    assert.equal(dndOn.status, 200);

    const p2 = await h.request('/api/daily/notifications', {
      method: 'POST',
      body: {
        source: 'calendar',
        title: 'Standup Reminder',
        body: 'Starts in 10 minutes',
        priority: 'high',
        actionView: 'calendar'
      }
    });
    assert.equal(p2.status, 201);
    assert.equal(p2.json.showBanner, false);
    assert.equal(p2.json.notification.suppressedByDnd, true);

    const list1 = await h.request('/api/daily/notifications');
    assert.equal(list1.json.unreadCount, 2);
    assert.equal(list1.json.dndEnabled, true);

    // Mark single read
    const read1 = await h.request(`/api/daily/notifications/${p1.json.notification.id}/read`, {
      method: 'POST',
      body: {}
    });
    assert.equal(read1.status, 200);
    assert.equal(read1.json.notification.read, true);

    const list2 = await h.request('/api/daily/notifications');
    assert.equal(list2.json.unreadCount, 1);

    // Mark all read
    const readAll = await h.request('/api/daily/notifications/read-all', {
      method: 'POST',
      body: {}
    });
    assert.equal(readAll.status, 200);
    assert.equal(readAll.json.updatedCount, 1);

    // Dismiss single + 404 check
    const delOne = await h.request(`/api/daily/notifications/${p1.json.notification.id}`, {
      method: 'DELETE'
    });
    assert.equal(delOne.status, 200);
    assert.equal(delOne.json.deleted, true);

    const delMissing = await h.request('/api/daily/notifications/nonexistent_id', {
      method: 'DELETE'
    });
    assert.equal(delMissing.status, 404);

    // Clear all
    const cleared = await h.request('/api/daily/notifications', { method: 'DELETE' });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.clearedCount, 1);

    const afterClear = await h.request('/api/daily/notifications');
    assert.equal(afterClear.json.notifications.length, 0);
  } finally {
    await h.close();
  }
});

test('M1 Clock: world cities CRUD, alarms CRUD & deterministic tick, timers lifecycle & notification routing', async () => {
  const h = await createIsolatedP0aHarness();
  try {
    const initial = await h.request('/api/daily/clock/state');
    assert.equal(initial.status, 200);
    assert.ok(initial.json.cities.length >= 1);

    // Invalid timezone rejected
    const badTz = await h.request('/api/daily/clock/cities', {
      method: 'POST',
      body: { city: 'Nowhere', timeZone: 'Mars/Olympus_Mons' }
    });
    assert.equal(badTz.status, 400);
    assert.equal(badTz.json.code, 'VALIDATION_ERROR');

    // Add & delete world city
    const addedCity = await h.request('/api/daily/clock/cities', {
      method: 'POST',
      body: { city: 'Tokyo', timeZone: 'Asia/Tokyo' }
    });
    assert.equal(addedCity.status, 201);
    assert.equal(addedCity.json.city.city, 'Tokyo');
    assert.ok(addedCity.json.city.formattedTime);

    const delCity = await h.request(`/api/daily/clock/cities/${addedCity.json.city.id}`, {
      method: 'DELETE'
    });
    assert.equal(delCity.status, 200);

    // Alarm validation & CRUD
    const badAlarm = await h.request('/api/daily/clock/alarms', {
      method: 'POST',
      body: { label: 'Bad', timeHhmm: '25:99' }
    });
    assert.equal(badAlarm.status, 400);

    const alarm = await h.request('/api/daily/clock/alarms', {
      method: 'POST',
      body: { label: 'Morning Review', timeHhmm: '07:30', days: [1, 2, 3, 4, 5], enabled: true }
    });
    assert.equal(alarm.status, 201);
    const alarmId = alarm.json.alarm.id;

    // Update alarm
    const patchedAlarm = await h.request(`/api/daily/clock/alarms/${alarmId}`, {
      method: 'PATCH',
      body: { enabled: false }
    });
    assert.equal(patchedAlarm.status, 200);
    assert.equal(patchedAlarm.json.alarm.enabled, false);

    // Re-enable for deterministic tick on Monday 2026-12-28 07:30 local time
    await h.request(`/api/daily/clock/alarms/${alarmId}`, {
      method: 'PATCH',
      body: { enabled: true }
    });

    const tickAlarm1 = await h.request('/api/daily/clock/tick', {
      method: 'POST',
      body: { now: '2026-12-28T07:30:00' }
    });
    assert.equal(tickAlarm1.status, 200);
    assert.equal(tickAlarm1.json.triggeredAlarms.length, 1);
    assert.equal(tickAlarm1.json.triggeredAlarms[0].id, alarmId);

    // Same minute should not double-trigger
    const tickAlarm2 = await h.request('/api/daily/clock/tick', {
      method: 'POST',
      body: { now: '2026-12-28T07:30:30' }
    });
    assert.equal(tickAlarm2.status, 200);
    assert.equal(tickAlarm2.json.triggeredAlarms.length, 0);

    // Timer CRUD + start/pause/reset + deterministic completion
    const timerRes = await h.request('/api/daily/clock/timers', {
      method: 'POST',
      body: { label: 'Tea Steep', durationSec: 3, autoStart: false }
    });
    assert.equal(timerRes.status, 201);
    const timerId = timerRes.json.timer.id;
    assert.equal(timerRes.json.timer.status, 'idle');

    const startRes = await h.request(`/api/daily/clock/timers/${timerId}/action`, {
      method: 'POST',
      body: { action: 'start' }
    });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.json.timer.status, 'running');

    const tickStep1 = await h.request('/api/daily/clock/tick', {
      method: 'POST',
      body: { elapsedSec: 1 }
    });
    assert.equal(tickStep1.status, 200);
    assert.equal(tickStep1.json.completedTimers.length, 0);

    const pauseRes = await h.request(`/api/daily/clock/timers/${timerId}/action`, {
      method: 'POST',
      body: { action: 'pause' }
    });
    assert.equal(pauseRes.json.timer.status, 'paused');
    assert.equal(pauseRes.json.timer.remainingSec, 2);

    const resetRes = await h.request(`/api/daily/clock/timers/${timerId}/action`, {
      method: 'POST',
      body: { action: 'reset' }
    });
    assert.equal(resetRes.json.timer.status, 'idle');
    assert.equal(resetRes.json.timer.remainingSec, 3);

    await h.request(`/api/daily/clock/timers/${timerId}/action`, {
      method: 'POST',
      body: { action: 'start' }
    });

    const tickComplete = await h.request('/api/daily/clock/tick', {
      method: 'POST',
      body: { elapsedSec: 3 }
    });
    assert.equal(tickComplete.status, 200);
    assert.equal(tickComplete.json.completedTimers.length, 1);
    assert.equal(tickComplete.json.completedTimers[0].status, 'completed');

    // Verify both alarm and timer notifications arrived in Notification Center
    const ntfs = await h.request('/api/daily/notifications');
    assert.equal(ntfs.status, 200);
    assert.equal(ntfs.json.notifications.length, 2);
    assert.ok(ntfs.json.notifications.some((n) => n.source === 'clock' && n.title === 'Alarm Triggered'));
    assert.ok(ntfs.json.notifications.some((n) => n.source === 'clock' && n.title === 'Timer Completed'));

    // Delete alarm & timer
    assert.equal((await h.request(`/api/daily/clock/alarms/${alarmId}`, { method: 'DELETE' })).status, 200);
    assert.equal((await h.request(`/api/daily/clock/timers/${timerId}`, { method: 'DELETE' })).status, 200);
  } finally {
    await h.close();
  }
});

test('M1 Calendar & Tasks: CRUD, month filter, check-reminders idempotency into notifications', async () => {
  const h = await createIsolatedP0aHarness();
  try {
    const evt1 = await h.request('/api/daily/calendar/events', {
      method: 'POST',
      body: {
        title: 'Architecture Sync',
        dateYmd: '2026-12-25',
        startTime: '14:00',
        endTime: '15:00',
        notes: 'Review daily-driver upgrade',
        reminderMinutes: 15
      }
    });
    assert.equal(evt1.status, 201);
    const evtId = evt1.json.event.id;

    const evt2 = await h.request('/api/daily/calendar/events', {
      method: 'POST',
      body: {
        title: 'January Planning',
        dateYmd: '2027-01-05',
        startTime: '10:00'
      }
    });
    assert.equal(evt2.status, 201);

    const decEvents = await h.request('/api/daily/calendar/events?month=2026-12');
    assert.equal(decEvents.status, 200);
    assert.equal(decEvents.json.events.length, 1);
    assert.equal(decEvents.json.events[0].id, evtId);

    const badMonth = await h.request('/api/daily/calendar/events?month=2026-130');
    assert.equal(badMonth.status, 400);

    const patchedEvt = await h.request(`/api/daily/calendar/events/${evtId}`, {
      method: 'PATCH',
      body: { notes: 'Updated agenda notes' }
    });
    assert.equal(patchedEvt.status, 200);
    assert.equal(patchedEvt.json.event.notes, 'Updated agenda notes');

    // Tasks CRUD
    const task1 = await h.request('/api/daily/tasks', {
      method: 'POST',
      body: {
        title: 'Ship Milestone M1',
        dueDate: '2026-12-25',
        dueTime: '14:00',
        priority: 'high'
      }
    });
    assert.equal(task1.status, 201);
    const taskId = task1.json.task.id;

    const tasksList = await h.request('/api/daily/tasks');
    assert.equal(tasksList.status, 200);
    assert.equal(tasksList.json.tasks.length, 1);

    // Check reminders at 2026-12-25 13:50 (within 15m of 14:00 event; task not yet due until 14:00)
    const rem1 = await h.request('/api/daily/calendar/check-reminders', {
      method: 'POST',
      body: { now: '2026-12-25T13:50:00' }
    });
    assert.equal(rem1.status, 200);
    assert.equal(rem1.json.triggered.length, 1);
    assert.equal(rem1.json.triggered[0].kind, 'event');

    // Check reminders at 2026-12-25 14:05 (task now due, event already reminded)
    const rem2 = await h.request('/api/daily/calendar/check-reminders', {
      method: 'POST',
      body: { now: '2026-12-25T14:05:00' }
    });
    assert.equal(rem2.status, 200);
    assert.equal(rem2.json.triggered.length, 1);
    assert.equal(rem2.json.triggered[0].kind, 'task');

    // Idempotent on repeat check
    const rem3 = await h.request('/api/daily/calendar/check-reminders', {
      method: 'POST',
      body: { now: '2026-12-25T14:10:00' }
    });
    assert.equal(rem3.json.triggered.length, 0);

    // Toggle task completion & delete
    const completed = await h.request(`/api/daily/tasks/${taskId}`, {
      method: 'PATCH',
      body: { completed: true }
    });
    assert.equal(completed.status, 200);
    assert.equal(completed.json.task.completed, true);

    assert.equal((await h.request(`/api/daily/tasks/${taskId}`, { method: 'DELETE' })).status, 200);
    assert.equal((await h.request(`/api/daily/calendar/events/${evtId}`, { method: 'DELETE' })).status, 200);
  } finally {
    await h.close();
  }
});

test('M1 Frontend modules: clean exports, zero inline styles, zero forbidden markers', async () => {
  const files = [
    path.join(ROOT_DIR, 'public/js/notifications-center.js'),
    path.join(ROOT_DIR, 'public/js/views/clock-view.js'),
    path.join(ROOT_DIR, 'public/js/views/calendar-view.js')
  ];

  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    assert.equal(/\.style\./.test(src), false, `Found .style. in ${file}`);
    assert.equal(/\bstyle\s*=/.test(src), false, `Found style= in ${file}`);
    assert.equal(/\u2728|\u{1F916}|\u{1F52E}/u.test(src), false, `Found forbidden emoji in ${file}`);
  }

  const ntfMod = await import('../public/js/notifications-center.js');
  assert.equal(typeof ntfMod.createNotificationCenter, 'function');
  const ntfCtrl = ntfMod.createNotificationCenter({});
  for (const fn of ['init', 'isOpen', 'close', 'toggle', 'refresh', 'handleSseNotification', 'syncQuickSettings']) {
    assert.equal(typeof ntfCtrl[fn], 'function');
  }

  const clockMod = await import('../public/js/views/clock-view.js');
  assert.equal(clockMod.APP_META?.id, 'clock');
  assert.equal(typeof clockMod.createClockView, 'function');
  const clockView = clockMod.createClockView({});
  assert.equal(typeof clockView.init, 'function');
  assert.equal(typeof clockView.refresh, 'function');

  const calMod = await import('../public/js/views/calendar-view.js');
  assert.equal(calMod.APP_META?.id, 'calendar');
  assert.equal(typeof calMod.createCalendarView, 'function');
  const calView = calMod.createCalendarView({});
  assert.equal(typeof calView.init, 'function');
  assert.equal(typeof calView.refresh, 'function');
});
