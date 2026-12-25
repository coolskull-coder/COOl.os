import crypto from 'node:crypto';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1']);

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

export function normalizeHostname(host) {
  return String(host || '')
    .trim()
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
}

export function isLoopbackHostname(host) {
  return LOOPBACK_HOSTS.has(normalizeHostname(host));
}

export function createPrivacyGuard({ db, emit } = {}) {
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  function readStoredPrivacy() {
    const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('privacy');
    const defaults = {
      telemetryEnabled: false,
      zeroBloatMode: true,
      airGapMode: false
    };
    if (!row) return defaults;
    try {
      const parsed = JSON.parse(row.value_json);
      return {
        telemetryEnabled: Boolean(parsed.telemetryEnabled),
        zeroBloatMode: parsed.zeroBloatMode !== undefined ? Boolean(parsed.zeroBloatMode) : true,
        airGapMode: Boolean(parsed.airGapMode)
      };
    } catch {
      return defaults;
    }
  }

  function getTelemetryAndCdnCounts() {
    const row = db
      .prepare(
        `SELECT
          SUM(CASE WHEN category = 'telemetry' AND allowed = 1 THEN 1 ELSE 0 END) AS telemetry_count,
          SUM(CASE WHEN category = 'external-cdn' AND allowed = 1 THEN 1 ELSE 0 END) AS cdn_count
         FROM network_audit`
      )
      .get();
    return {
      telemetryEventsCount: Number(row?.telemetry_count ?? 0),
      externalCdnCount: Number(row?.cdn_count ?? 0)
    };
  }

  function getSettings() {
    const stored = readStoredPrivacy();
    const counts = getTelemetryAndCdnCounts();
    return {
      ...stored,
      telemetryEventsCount: counts.telemetryEventsCount,
      externalCdnCount: counts.externalCdnCount
    };
  }

  function updateSettings(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Privacy settings patch must be an object');
    }

    const current = readStoredPrivacy();
    const next = { ...current };

    for (const key of ['telemetryEnabled', 'zeroBloatMode', 'airGapMode']) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) {
        if (typeof patch[key] !== 'boolean') {
          throw makeHttpError(400, 'VALIDATION_ERROR', `Field "${key}" must be a boolean`);
        }
        next[key] = patch[key];
      }
    }

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES ('privacy', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(JSON.stringify(next), now);

    safeEmit('privacy:event', {
      category: 'privacy-policy',
      destination: 'local://settings/privacy',
      allowed: true,
      reason: next.airGapMode ? 'AIR_GAP_ENABLED' : 'POLICY_UPDATED',
      createdAt: now
    });

    return getSettings();
  }

  function checkOutbound(rawUrl, { category = 'outbound', method = 'GET' } = {}) {
    let urlObj;
    try {
      urlObj = new URL(String(rawUrl));
    } catch {
      throw makeHttpError(400, 'VALIDATION_ERROR', `Invalid outbound URL: ${rawUrl}`);
    }

    const hostname = normalizeHostname(urlObj.hostname);
    const settings = readStoredPrivacy();
    const now = new Date().toISOString();
    const auditId = crypto.randomUUID();
    const cleanMethod = String(method || 'GET').toUpperCase();
    const cleanCategory = String(category || 'outbound');

    if (settings.airGapMode && !isLoopbackHostname(hostname)) {
      db.prepare(
        `INSERT INTO network_audit (
          id, category, destination, method, allowed, status_code, bytes_out, reason, created_at
        ) VALUES (?, ?, ?, ?, 0, NULL, 0, 'AIR_GAP_BLOCKED', ?)`
      ).run(auditId, cleanCategory, urlObj.toString(), cleanMethod, now);

      safeEmit('privacy:event', {
        category: cleanCategory,
        destination: urlObj.toString(),
        allowed: false,
        reason: 'AIR_GAP_BLOCKED',
        createdAt: now
      });

      return { allowed: false, code: 'AIR_GAP_BLOCKED', auditId };
    }

    db.prepare(
      `INSERT INTO network_audit (
        id, category, destination, method, allowed, status_code, bytes_out, reason, created_at
      ) VALUES (?, ?, ?, ?, 1, NULL, 0, NULL, ?)`
    ).run(auditId, cleanCategory, urlObj.toString(), cleanMethod, now);

    safeEmit('privacy:event', {
      category: cleanCategory,
      destination: urlObj.toString(),
      allowed: true,
      createdAt: now
    });

    return { allowed: true, auditId };
  }

  function recordOutboundResult(entry = {}) {
    const now = entry.createdAt || new Date().toISOString();
    const statusCode =
      entry.statusCode !== undefined && entry.statusCode !== null
        ? Number(entry.statusCode)
        : entry.status_code !== undefined && entry.status_code !== null
          ? Number(entry.status_code)
          : null;
    const bytesOut = Number(entry.bytesOut ?? entry.bytes_out ?? 0) || 0;
    const allowed = entry.allowed === undefined ? true : Boolean(entry.allowed);
    const reason = entry.reason ? String(entry.reason) : null;
    const category = String(entry.category || 'outbound');
    const destination = String(entry.destination || '');
    const method = String(entry.method || 'GET').toUpperCase();

    if (entry.auditId) {
      const existing = db.prepare('SELECT id, category, destination, allowed FROM network_audit WHERE id = ?').get(entry.auditId);
      if (existing) {
        db.prepare(
          `UPDATE network_audit
           SET status_code = ?, bytes_out = ?, reason = COALESCE(?, reason), created_at = ?
           WHERE id = ?`
        ).run(statusCode, bytesOut, reason, now, entry.auditId);

        safeEmit('privacy:event', {
          category: existing.category,
          destination: existing.destination,
          allowed: Boolean(existing.allowed),
          ...(statusCode !== null ? { statusCode } : {}),
          ...(reason ? { reason } : {}),
          createdAt: now
        });
        return { id: entry.auditId, updated: true };
      }
    }

    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO network_audit (
        id, category, destination, method, allowed, status_code, bytes_out, reason, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, category, destination, method, allowed ? 1 : 0, statusCode, bytesOut, reason, now);

    safeEmit('privacy:event', {
      category,
      destination,
      allowed,
      ...(statusCode !== null ? { statusCode } : {}),
      ...(reason ? { reason } : {}),
      createdAt: now
    });

    return { id, updated: false };
  }

  function getAuditReport() {
    const settings = getSettings();
    const totals = db
      .prepare(
        `SELECT
          COUNT(*) AS total_requests,
          SUM(CASE WHEN allowed = 0 THEN 1 ELSE 0 END) AS blocked_requests
         FROM network_audit`
      )
      .get();

    const rows = db
      .prepare(
        `SELECT id, category, destination, method, allowed, status_code, bytes_out, reason, created_at
         FROM network_audit
         ORDER BY created_at DESC, rowid DESC
         LIMIT 50`
      )
      .all();

    const recentLogs = rows.map((r) => ({
      id: r.id,
      category: r.category,
      destination: r.destination,
      method: r.method,
      allowed: Boolean(r.allowed),
      statusCode: r.status_code ?? null,
      bytesOut: Number(r.bytes_out ?? 0),
      reason: r.reason ?? null,
      createdAt: r.created_at
    }));

    return {
      settings,
      telemetryEventsCount: settings.telemetryEventsCount,
      externalCdnCount: settings.externalCdnCount,
      totalRequests: Number(totals?.total_requests ?? 0),
      blockedRequests: Number(totals?.blocked_requests ?? 0),
      recentLogs
    };
  }

  return {
    getSettings,
    updateSettings,
    checkOutbound,
    recordOutboundResult,
    getAuditReport
  };
}
