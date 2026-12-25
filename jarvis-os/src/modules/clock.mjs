import crypto from 'node:crypto';

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function validateTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "timeZone" must be a non-empty IANA timezone string');
  }
  const clean = timeZone.trim();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: clean }).format(new Date());
  } catch {
    throw makeHttpError(400, 'VALIDATION_ERROR', `Invalid IANA timeZone: "${clean}"`);
  }
  return clean;
}

function formatCityTime(nowDate, timeZone) {
  try {
    const timeFmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
    const dateFmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      month: 'short',
      day: 'numeric'
    });
    return {
      formattedTime: timeFmt.format(nowDate),
      formattedDate: dateFmt.format(nowDate)
    };
  } catch {
    return {
      formattedTime: nowDate.toISOString().slice(11, 19),
      formattedDate: nowDate.toISOString().slice(0, 10)
    };
  }
}

function normalizeDays(days) {
  if (days === undefined || days === null) return [];
  if (!Array.isArray(days)) {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "days" must be an array of weekday indices (0..6)');
  }
  const normalized = [];
  for (const d of days) {
    const n = Number(d);
    if (!Number.isInteger(n) || n < 0 || n > 6) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Each day entry must be an integer between 0 (Sun) and 6 (Sat)');
    }
    if (!normalized.includes(n)) normalized.push(n);
  }
  return normalized.sort((a, b) => a - b);
}

function mapAlarmRow(row) {
  if (!row) return null;
  let days = [];
  try {
    const parsed = JSON.parse(row.days_json || '[]');
    if (Array.isArray(parsed)) days = parsed;
  } catch {
    days = [];
  }
  return {
    id: row.id,
    label: row.label,
    timeHhmm: row.time_hhmm,
    days,
    enabled: Boolean(row.enabled),
    lastTriggeredKey: row.last_triggered_key || null,
    createdAt: row.created_at
  };
}

function mapTimerRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    label: row.label,
    durationSec: Number(row.duration_sec),
    remainingSec: Number(row.remaining_sec),
    status: row.status,
    createdAt: row.created_at
  };
}

export function createClock({ db, emit, notifications } = {}) {
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  db.exec(`
    CREATE TABLE IF NOT EXISTS clock_world_cities (
      id TEXT PRIMARY KEY,
      city TEXT NOT NULL,
      time_zone TEXT NOT NULL,
      created_at TEXT NOT NULL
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

    CREATE TABLE IF NOT EXISTS clock_timers (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      duration_sec INTEGER NOT NULL,
      remaining_sec INTEGER NOT NULL,
      status TEXT NOT NULL,
      last_tick_ms INTEGER,
      completed_notified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);

  // Seed default world cities once per DB
  const seededRow = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('clock_seeded');
  if (!seededRow) {
    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM clock_world_cities').get();
    if (Number(countRow?.cnt ?? 0) === 0) {
      const now = new Date().toISOString();
      const insertCity = db.prepare(`
        INSERT INTO clock_world_cities (id, city, time_zone, created_at)
        VALUES (?, ?, ?, ?)
      `);
      insertCity.run('city_utc', 'UTC', 'UTC', now);
      insertCity.run('city_del', 'New Delhi', 'Asia/Kolkata', now);
      insertCity.run('city_nyc', 'New York', 'America/New_York', now);
      insertCity.run('city_lon', 'London', 'Europe/London', now);
    }
    db.prepare(`
      INSERT INTO settings (key, value_json, updated_at)
      VALUES ('clock_seeded', 'true', ?)
      ON CONFLICT(key) DO NOTHING
    `).run(new Date().toISOString());
  }

  function getState(nowDate = new Date()) {
    const cityRows = db.prepare('SELECT * FROM clock_world_cities ORDER BY created_at ASC, rowid ASC').all();
    const alarmRows = db.prepare('SELECT * FROM clock_alarms ORDER BY time_hhmm ASC, created_at ASC').all();
    const timerRows = db.prepare('SELECT * FROM clock_timers ORDER BY created_at DESC, rowid DESC').all();

    return {
      nowIso: nowDate.toISOString(),
      cities: cityRows.map((row) => ({
        id: row.id,
        city: row.city,
        timeZone: row.time_zone,
        ...formatCityTime(nowDate, row.time_zone),
        createdAt: row.created_at
      })),
      alarms: alarmRows.map(mapAlarmRow),
      timers: timerRows.map(mapTimerRow)
    };
  }

  function addCity({ city, timeZone } = {}) {
    if (typeof city !== 'string' || !city.trim()) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "city" must be a non-empty string');
    }
    const cleanTz = validateTimeZone(timeZone);
    const id = `city_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO clock_world_cities (id, city, time_zone, created_at)
      VALUES (?, ?, ?, ?)
    `).run(id, city.trim().slice(0, 100), cleanTz, now);

    const row = db.prepare('SELECT * FROM clock_world_cities WHERE id = ?').get(id);
    return {
      city: {
        id: row.id,
        city: row.city,
        timeZone: row.time_zone,
        ...formatCityTime(new Date(), row.time_zone),
        createdAt: row.created_at
      }
    };
  }

  function deleteCity(id) {
    const res = db.prepare('DELETE FROM clock_world_cities WHERE id = ?').run(id);
    if (!res || Number(res.changes) === 0) {
      throw makeHttpError(404, 'NOT_FOUND', `World city "${id}" not found`);
    }
    return { deleted: true, id };
  }

  function createAlarm({ label = 'Alarm', timeHhmm, days = [], enabled = true } = {}) {
    if (typeof label !== 'string' || !label.trim()) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "label" must be a non-empty string');
    }
    if (typeof timeHhmm !== 'string' || !HHMM_RE.test(timeHhmm.trim())) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "timeHhmm" must match HH:MM (24-hour format)');
    }
    if (typeof enabled !== 'boolean') {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "enabled" must be a boolean');
    }
    const normalizedDays = normalizeDays(days);
    const id = `alm_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO clock_alarms (id, label, time_hhmm, days_json, enabled, last_triggered_key, created_at)
      VALUES (?, ?, ?, ?, ?, NULL, ?)
    `).run(id, label.trim().slice(0, 120), timeHhmm.trim(), JSON.stringify(normalizedDays), enabled ? 1 : 0, now);

    return {
      alarm: mapAlarmRow(db.prepare('SELECT * FROM clock_alarms WHERE id = ?').get(id))
    };
  }

  function updateAlarm(id, patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Alarm update patch must be an object');
    }
    const existing = db.prepare('SELECT * FROM clock_alarms WHERE id = ?').get(id);
    if (!existing) {
      throw makeHttpError(404, 'NOT_FOUND', `Alarm "${id}" not found`);
    }

    let nextLabel = existing.label;
    let nextTime = existing.time_hhmm;
    let nextDaysJson = existing.days_json;
    let nextEnabled = Boolean(existing.enabled);
    let nextTriggerKey = existing.last_triggered_key;

    if (Object.prototype.hasOwnProperty.call(patch, 'label')) {
      if (typeof patch.label !== 'string' || !patch.label.trim()) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "label" must be a non-empty string');
      }
      nextLabel = patch.label.trim().slice(0, 120);
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'timeHhmm')) {
      if (typeof patch.timeHhmm !== 'string' || !HHMM_RE.test(patch.timeHhmm.trim())) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "timeHhmm" must match HH:MM (24-hour format)');
      }
      nextTime = patch.timeHhmm.trim();
      nextTriggerKey = null;
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'days')) {
      nextDaysJson = JSON.stringify(normalizeDays(patch.days));
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'enabled')) {
      if (typeof patch.enabled !== 'boolean') {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "enabled" must be a boolean');
      }
      nextEnabled = patch.enabled;
    }

    db.prepare(`
      UPDATE clock_alarms
      SET label = ?, time_hhmm = ?, days_json = ?, enabled = ?, last_triggered_key = ?
      WHERE id = ?
    `).run(nextLabel, nextTime, nextDaysJson, nextEnabled ? 1 : 0, nextTriggerKey, id);

    return {
      alarm: mapAlarmRow(db.prepare('SELECT * FROM clock_alarms WHERE id = ?').get(id))
    };
  }

  function deleteAlarm(id) {
    const res = db.prepare('DELETE FROM clock_alarms WHERE id = ?').run(id);
    if (!res || Number(res.changes) === 0) {
      throw makeHttpError(404, 'NOT_FOUND', `Alarm "${id}" not found`);
    }
    return { deleted: true, id };
  }

  function createTimer({ label = 'Timer', durationSec, autoStart = false } = {}) {
    if (typeof label !== 'string' || !label.trim()) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "label" must be a non-empty string');
    }
    const dur = Number(durationSec);
    if (!Number.isInteger(dur) || dur < 1 || dur > 604800) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "durationSec" must be an integer between 1 and 604800');
    }
    if (typeof autoStart !== 'boolean') {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "autoStart" must be a boolean');
    }

    const id = `tmr_${crypto.randomUUID().slice(0, 10)}`;
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const status = autoStart ? 'running' : 'idle';
    const lastTickMs = autoStart ? nowMs : null;

    db.prepare(`
      INSERT INTO clock_timers (id, label, duration_sec, remaining_sec, status, last_tick_ms, completed_notified, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?)
    `).run(id, label.trim().slice(0, 120), dur, dur, status, lastTickMs, now);

    return {
      timer: mapTimerRow(db.prepare('SELECT * FROM clock_timers WHERE id = ?').get(id))
    };
  }

  function timerAction(id, action) {
    if (!['start', 'pause', 'reset'].includes(action)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Timer action must be "start", "pause", or "reset"');
    }
    const existing = db.prepare('SELECT * FROM clock_timers WHERE id = ?').get(id);
    if (!existing) {
      throw makeHttpError(404, 'NOT_FOUND', `Timer "${id}" not found`);
    }

    const nowMs = Date.now();
    if (action === 'start') {
      const nextRemaining = existing.remaining_sec <= 0 ? existing.duration_sec : existing.remaining_sec;
      db.prepare(`
        UPDATE clock_timers
        SET status = 'running', remaining_sec = ?, last_tick_ms = ?, completed_notified = 0
        WHERE id = ?
      `).run(nextRemaining, nowMs, id);
    } else if (action === 'pause') {
      if (existing.status === 'running') {
        db.prepare(`
          UPDATE clock_timers
          SET status = 'paused', last_tick_ms = NULL
          WHERE id = ?
        `).run(id);
      }
    } else if (action === 'reset') {
      db.prepare(`
        UPDATE clock_timers
        SET status = 'idle', remaining_sec = duration_sec, last_tick_ms = NULL, completed_notified = 0
        WHERE id = ?
      `).run(id);
    }

    return {
      timer: mapTimerRow(db.prepare('SELECT * FROM clock_timers WHERE id = ?').get(id))
    };
  }

  function deleteTimer(id) {
    const res = db.prepare('DELETE FROM clock_timers WHERE id = ?').run(id);
    if (!res || Number(res.changes) === 0) {
      throw makeHttpError(404, 'NOT_FOUND', `Timer "${id}" not found`);
    }
    return { deleted: true, id };
  }

  function tick({ now, elapsedSec, nowHhmm, fromInterval = false } = {}) {
    let nowDate;
    if (now !== undefined && now !== null) {
      nowDate = now instanceof Date ? now : new Date(now);
      if (Number.isNaN(nowDate.getTime())) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "now" must be a valid ISO date string or timestamp');
      }
    } else {
      nowDate = new Date();
    }

    if (elapsedSec !== undefined) {
      if (typeof elapsedSec !== 'number' || !Number.isFinite(elapsedSec) || elapsedSec < 0) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "elapsedSec" must be a non-negative number');
      }
    }

    if (nowHhmm !== undefined && (typeof nowHhmm !== 'string' || !HHMM_RE.test(nowHhmm.trim()))) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "nowHhmm" must match HH:MM');
    }

    const nowMs = nowDate.getTime();
    const triggeredAlarms = [];
    const completedTimers = [];

    // 1. Advance running timers
    const runningTimers = db.prepare("SELECT * FROM clock_timers WHERE status = 'running'").all();
    for (const row of runningTimers) {
      let stepSec = 0;
      if (elapsedSec !== undefined) {
        stepSec = Math.round(elapsedSec);
      } else if (!fromInterval) {
        const deltaMs = row.last_tick_ms ? Math.max(0, nowMs - Number(row.last_tick_ms)) : 0;
        stepSec = Math.max(1, Math.floor(deltaMs / 1000));
      } else {
        const lastMs = Number(row.last_tick_ms || nowMs);
        stepSec = Math.floor(Math.max(0, nowMs - lastMs) / 1000);
      }

      if (stepSec <= 0) continue;

      const nextRemaining = Math.max(0, Number(row.remaining_sec) - stepSec);
      if (nextRemaining === 0) {
        db.prepare(`
          UPDATE clock_timers
          SET remaining_sec = 0, status = 'completed', last_tick_ms = NULL, completed_notified = 1
          WHERE id = ?
        `).run(row.id);

        const completed = mapTimerRow(db.prepare('SELECT * FROM clock_timers WHERE id = ?').get(row.id));
        completedTimers.push(completed);

        if (!row.completed_notified && notifications && typeof notifications.push === 'function') {
          notifications.push({
            source: 'clock',
            title: 'Timer Completed',
            body: `${completed.label} (${completed.durationSec}s) finished.`,
            priority: 'high',
            actionView: 'clock'
          });
        }
      } else {
        const nextLastTick = fromInterval
          ? Number(row.last_tick_ms || nowMs) + stepSec * 1000
          : nowMs;
        db.prepare(`
          UPDATE clock_timers
          SET remaining_sec = ?, last_tick_ms = ?
          WHERE id = ?
        `).run(nextRemaining, nextLastTick, row.id);
      }
    }

    // 2. Evaluate enabled alarms
    const currentHhmm = nowHhmm
      ? nowHhmm.trim()
      : `${pad2(nowDate.getHours())}:${pad2(nowDate.getMinutes())}`;
    const ymd = `${nowDate.getFullYear()}-${pad2(nowDate.getMonth() + 1)}-${pad2(nowDate.getDate())}`;
    const minuteKey = `${ymd} ${currentHhmm}`;
    const weekday = nowDate.getDay();

    const enabledAlarms = db.prepare('SELECT * FROM clock_alarms WHERE enabled = 1').all();
    for (const row of enabledAlarms) {
      if (row.time_hhmm !== currentHhmm) continue;
      if (row.last_triggered_key === minuteKey) continue;

      let days = [];
      try {
        const parsed = JSON.parse(row.days_json || '[]');
        if (Array.isArray(parsed)) days = parsed;
      } catch {
        days = [];
      }
      if (days.length > 0 && !days.includes(weekday)) continue;

      db.prepare('UPDATE clock_alarms SET last_triggered_key = ? WHERE id = ?').run(minuteKey, row.id);
      const triggered = mapAlarmRow(db.prepare('SELECT * FROM clock_alarms WHERE id = ?').get(row.id));
      triggeredAlarms.push(triggered);

      if (notifications && typeof notifications.push === 'function') {
        notifications.push({
          source: 'clock',
          title: 'Alarm Triggered',
          body: `${triggered.label} (${triggered.timeHhmm})`,
          priority: 'high',
          actionView: 'clock'
        });
      }
    }

    if (triggeredAlarms.length > 0 || completedTimers.length > 0) {
      safeEmit('daily:clock_tick', {
        nowIso: nowDate.toISOString(),
        triggeredAlarms,
        completedTimers
      });
    }

    return {
      triggeredAlarms,
      completedTimers
    };
  }

  const intervalId = setInterval(() => {
    try {
      tick({ fromInterval: true });
    } catch {
      // Keep background tick resilient
    }
  }, 1000);
  if (typeof intervalId.unref === 'function') {
    intervalId.unref();
  }

  function shutdown() {
    clearInterval(intervalId);
  }

  return {
    getState,
    addCity,
    deleteCity,
    createAlarm,
    updateAlarm,
    deleteAlarm,
    createTimer,
    timerAction,
    deleteTimer,
    tick,
    shutdown
  };
}
