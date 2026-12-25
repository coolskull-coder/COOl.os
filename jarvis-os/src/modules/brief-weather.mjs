import crypto from 'node:crypto';

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function tableExists(db, tableName) {
  if (!db) return false;
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row);
}

const CONDITIONS = [
  'Clear',
  'Partly Cloudy',
  'Overcast',
  'Light Breeze',
  'Scattered Showers',
  'Sunny'
];

function computeDeterministicWeather(city, unit = 'C', now = new Date()) {
  const cleanCity = String(city || 'Bengaluru').trim() || 'Bengaluru';
  const cleanUnit = String(unit || 'C').toUpperCase() === 'F' ? 'F' : 'C';
  const dayKey = now.toISOString().slice(0, 10);
  const digest = crypto.createHash('sha256').update(`${cleanCity.toLowerCase()}:${dayKey}`).digest();

  const tempC = 14 + (digest[0] % 21); // 14..34 C
  const condition = CONDITIONS[digest[1] % CONDITIONS.length];
  const humidity = 35 + (digest[2] % 51); // 35..85 %
  const windKph = 5 + (digest[3] % 24); // 5..28 km/h
  const tempDisplay =
    cleanUnit === 'F' ? `${Math.round((tempC * 9) / 5 + 32)}°F` : `${tempC}°C`;

  const forecast = [0, 1, 2].map((offset) => {
    const d = new Date(now.getTime() + offset * 86400_000);
    const highC = tempC + ((digest[4 + offset] % 5) - 1);
    const lowC = highC - (4 + (digest[7 + offset] % 5));
    return {
      dateIso: d.toISOString().slice(0, 10),
      condition: CONDITIONS[(digest[1] + offset) % CONDITIONS.length],
      highC,
      lowC,
      highDisplay: cleanUnit === 'F' ? `${Math.round((highC * 9) / 5 + 32)}°F` : `${highC}°C`,
      lowDisplay: cleanUnit === 'F' ? `${Math.round((lowC * 9) / 5 + 32)}°F` : `${lowC}°C`
    };
  });

  return {
    city: cleanCity,
    unit: cleanUnit,
    tempC,
    tempDisplay,
    condition,
    humidity,
    windKph,
    source: 'offline-profile',
    forecast,
    updatedAt: now.toISOString()
  };
}

function getGreeting(now = new Date()) {
  const hr = now.getHours();
  if (hr < 12) return 'Good morning';
  if (hr < 17) return 'Good afternoon';
  return 'Good evening';
}

export function createBriefWeather({
  db,
  systemMetrics = null,
  privacyGuard = null,
  backup = null,
  emit = () => {}
} = {}) {
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  function readStoredWeather() {
    if (!db) return computeDeterministicWeather('Bengaluru', 'C');
    const row = db.prepare('SELECT value_json, updated_at FROM settings WHERE key = ?').get('weather_profile');
    if (!row) {
      return computeDeterministicWeather('Bengaluru', 'C');
    }
    try {
      const parsed = JSON.parse(row.value_json);
      const city = String(parsed.city || 'Bengaluru').trim() || 'Bengaluru';
      const unit = String(parsed.unit || 'C').toUpperCase() === 'F' ? 'F' : 'C';
      if (parsed.source === 'live-sync' && Number.isFinite(Number(parsed.tempC))) {
        const tempC = Number(parsed.tempC);
        return {
          city,
          unit,
          tempC,
          tempDisplay: unit === 'F' ? `${Math.round((tempC * 9) / 5 + 32)}°F` : `${tempC}°C`,
          condition: String(parsed.condition || 'Clear'),
          humidity: Number(parsed.humidity ?? 55),
          windKph: Number(parsed.windKph ?? 10),
          source: 'live-sync',
          forecast: Array.isArray(parsed.forecast) ? parsed.forecast : computeDeterministicWeather(city, unit).forecast,
          updatedAt: parsed.updatedAt || row.updated_at
        };
      }
      const offline = computeDeterministicWeather(city, unit);
      return {
        ...offline,
        updatedAt: parsed.updatedAt || row.updated_at
      };
    } catch {
      return computeDeterministicWeather('Bengaluru', 'C');
    }
  }

  function saveWeatherProfile(profile) {
    if (!db) return profile;
    const now = profile.updatedAt || new Date().toISOString();
    db.prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES ('weather_profile', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(JSON.stringify(profile), now);
    return profile;
  }

  function getWeather() {
    return readStoredWeather();
  }

  async function updateWeather(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Weather patch must be an object');
    }

    const current = readStoredWeather();
    let city = current.city;
    let unit = current.unit;

    if (Object.prototype.hasOwnProperty.call(patch, 'city')) {
      if (typeof patch.city !== 'string' || !patch.city.trim() || patch.city.trim().length > 80) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'City must be a non-empty string up to 80 characters');
      }
      city = patch.city.trim();
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'unit')) {
      const normalized = String(patch.unit || '').trim().toUpperCase();
      if (normalized !== 'C' && normalized !== 'F') {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Unit must be "C" or "F"');
      }
      unit = normalized;
    }

    const syncLive = Boolean(patch.syncLive);
    if (syncLive) {
      const liveUrl = `https://wttr.in/${encodeURIComponent(city)}?format=j1`;
      if (privacyGuard && typeof privacyGuard.checkOutbound === 'function') {
        const check = privacyGuard.checkOutbound(liveUrl, { category: 'weather', method: 'GET' });
        if (!check.allowed) {
          throw makeHttpError(
            403,
            check.code || 'AIR_GAP_BLOCKED',
            'Live weather sync is blocked in Air-Gap mode'
          );
        }
        try {
          const res = await fetch(liveUrl, {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(2000)
          });
          if (!res.ok) {
            privacyGuard.recordOutboundResult({
              auditId: check.auditId,
              statusCode: res.status,
              reason: `HTTP_${res.status}`
            });
            const fallback = computeDeterministicWeather(city, unit);
            saveWeatherProfile(fallback);
            return { ...fallback, syncAttempted: true, syncFallback: true };
          }
          const data = await res.json();
          const cur = data?.current_condition?.[0];
          const tempC = Number(cur?.temp_C);
          if (!Number.isFinite(tempC)) {
            throw new Error('Malformed live weather payload');
          }
          privacyGuard.recordOutboundResult({
            auditId: check.auditId,
            statusCode: res.status,
            bytesOut: 0
          });
          const liveProfile = {
            city,
            unit,
            tempC,
            tempDisplay: unit === 'F' ? `${Math.round((tempC * 9) / 5 + 32)}°F` : `${tempC}°C`,
            condition: String(cur?.weatherDesc?.[0]?.value || 'Clear'),
            humidity: Number(cur?.humidity ?? 55) || 55,
            windKph: Number(cur?.windspeedKmph ?? 10) || 10,
            source: 'live-sync',
            forecast: computeDeterministicWeather(city, unit).forecast,
            updatedAt: new Date().toISOString()
          };
          saveWeatherProfile(liveProfile);
          safeEmit('daily:weather_updated', liveProfile);
          return liveProfile;
        } catch (err) {
          privacyGuard.recordOutboundResult({
            auditId: check.auditId,
            statusCode: null,
            reason: err?.message || 'FETCH_FAILED'
          });
          const fallback = computeDeterministicWeather(city, unit);
          saveWeatherProfile(fallback);
          return { ...fallback, syncAttempted: true, syncFallback: true };
        }
      }
    }

    const next = computeDeterministicWeather(city, unit);
    saveWeatherProfile(next);
    safeEmit('daily:weather_updated', next);
    return next;
  }

  function getMorningBrief() {
    const now = new Date();
    const dateIso = now.toISOString().slice(0, 10);
    const localYmd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    let todayEvents = [];
    if (tableExists(db, 'calendar_events')) {
      const rows = db.prepare('SELECT * FROM calendar_events LIMIT 200').all();
      todayEvents = rows.filter((ev) => {
        const candidates = [ev.date_ymd, ev.event_date, ev.date, ev.start_at, ev.start_iso, ev.starts_at, ev.day];
        return candidates.some(
          (val) => typeof val === 'string' && (val.startsWith(dateIso) || val.startsWith(localYmd))
        );
      });
    }

    let pendingTasks = [];
    let dueTasks = [];
    if (tableExists(db, 'daily_tasks')) {
      const rows = db.prepare('SELECT * FROM daily_tasks LIMIT 200').all();
      pendingTasks = rows.filter((t) => {
        const done = t.completed === 1 || t.completed === true || t.status === 'done' || t.status === 'completed';
        return !done;
      });
      const maxToday = localYmd > dateIso ? localYmd : dateIso;
      dueTasks = pendingTasks.filter((t) => {
        const due = t.due_date || t.due_at || t.dueDate || '';
        return typeof due === 'string' && due.length >= 10 && due.slice(0, 10) <= maxToday;
      });
    }

    let unreadNotifications = { count: 0, items: [] };
    if (tableExists(db, 'os_notifications')) {
      const rows = db.prepare('SELECT * FROM os_notifications ORDER BY created_at DESC LIMIT 50').all();
      const unread = rows.filter((n) => {
        if ('read' in n) return Number(n.read) === 0;
        if ('is_read' in n) return Number(n.is_read) === 0;
        if ('read_at' in n) return !n.read_at;
        return true;
      });
      unreadNotifications = {
        count: unread.length,
        items: unread.slice(0, 10)
      };
    }

    const healthSnapshot = systemMetrics && typeof systemMetrics.getHealthSnapshot === 'function'
      ? systemMetrics.getHealthSnapshot()
      : null;

    const systemHealth = healthSnapshot
      ? {
          isolationMode: healthSnapshot.isolationMode,
          cpus: healthSnapshot.os?.cpus ?? 0,
          totalMemMb: healthSnapshot.os?.totalMemMb ?? 0,
          freeMemMb: healthSnapshot.os?.freeMemMb ?? 0,
          rssMb: healthSnapshot.process?.rssMb ?? 0,
          uptimeSec: healthSnapshot.process?.uptimeSec ?? 0
        }
      : null;

    const privacySummary = privacyGuard && typeof privacyGuard.getSettings === 'function'
      ? privacyGuard.getSettings()
      : healthSnapshot?.privacySummary || { telemetryEventsCount: 0, externalCdnCount: 0, airGapMode: false, zeroBloatMode: true };

    let latestBackup = null;
    if (backup && typeof backup.getLatestSnapshot === 'function') {
      latestBackup = backup.getLatestSnapshot();
    } else if (tableExists(db, 'backup_snapshots')) {
      const row = db
        .prepare('SELECT id, label, file_count, total_bytes, manifest_sha256, created_at FROM backup_snapshots ORDER BY created_at DESC, rowid DESC LIMIT 1')
        .get();
      if (row) {
        latestBackup = {
          id: row.id,
          label: row.label,
          fileCount: row.file_count,
          totalBytes: row.total_bytes,
          manifestSha256: row.manifest_sha256,
          createdAt: row.created_at
        };
      }
    }

    return {
      dateIso,
      greeting: getGreeting(now),
      todayEvents,
      pendingTasks,
      dueTasks,
      unreadNotifications,
      systemHealth,
      privacySummary,
      latestBackup,
      weather: getWeather()
    };
  }

  return {
    getWeather,
    updateWeather,
    getMorningBrief
  };
}
