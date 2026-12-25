import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const VALID_NOTIFICATION_TYPES = new Set(['call', 'sms', 'push']);
const VALID_PRIORITIES = new Set(['low', 'normal', 'high', 'urgent']);

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function safeJsonParse(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function maskPhoneNumber(phoneNumber) {
  const raw = String(phoneNumber || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length <= 4) {
    return '****';
  }
  const tail = digits.slice(-4);
  const prefix = raw.startsWith('+') ? '+' : '';
  const maskedLen = Math.max(4, digits.length - 4);
  return `${prefix}${'*'.repeat(maskedLen)}${tail}`;
}

function validateRelayUrl(relayUrl) {
  if (relayUrl === null || relayUrl === undefined || String(relayUrl).trim() === '') {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(String(relayUrl).trim());
  } catch {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'relayUrl must be a valid http: or https: URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'relayUrl must use http: or https: protocol');
  }
  return parsed.toString();
}

export function createPhoneCompanion({
  db,
  dataDir = path.resolve('.jarvis-data'),
  systemMetrics = null,
  privacyGuard = null,
  emit = () => {}
} = {}) {
  if (!db) {
    throw new Error('db is required');
  }

  const safeEmit = typeof emit === 'function' ? emit : () => {};
  const resolvedDataDir = path.resolve(dataDir || '.jarvis-data');

  db.exec(`
    CREATE TABLE IF NOT EXISTS paired_devices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone_number_masked TEXT NOT NULL,
      platform TEXT NOT NULL,
      relay_url TEXT,
      pairing_code TEXT NOT NULL,
      device_token_hash TEXT NOT NULL,
      auto_failover_on_shutdown INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'paired',
      paired_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS companion_notifications (
      id TEXT PRIMARY KEY,
      device_id TEXT,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      priority TEXT NOT NULL,
      delivery_status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS failover_snapshots (
      id TEXT PRIMARY KEY,
      reason TEXT NOT NULL,
      snapshot_path TEXT NOT NULL,
      active_mission_count INTEGER NOT NULL,
      summary_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  function toDeviceDto(row) {
    return {
      id: row.id,
      name: row.name,
      phoneNumberMasked: row.phone_number_masked,
      platform: row.platform,
      relayUrl: row.relay_url ?? null,
      pairingCode: row.pairing_code,
      autoFailoverOnShutdown: Number(row.auto_failover_on_shutdown) === 1,
      status: row.status,
      pairedAt: row.paired_at
    };
  }

  function toNotificationDto(row) {
    return {
      id: row.id,
      deviceId: row.device_id ?? null,
      type: row.type,
      title: row.title,
      message: row.message,
      priority: row.priority,
      deliveryStatus: row.delivery_status,
      createdAt: row.created_at
    };
  }

  function toFailoverDto(row) {
    if (!row) return null;
    const state = safeJsonParse(row.summary_json, {});
    return {
      id: row.id,
      reason: row.reason,
      snapshotPath: row.snapshot_path,
      activeMissionCount: Number(row.active_mission_count ?? 0),
      createdAt: row.created_at,
      continuityReady: true,
      state
    };
  }

  function listPairedDevices() {
    const rows = db
      .prepare('SELECT * FROM paired_devices ORDER BY paired_at DESC, rowid DESC')
      .all();
    return rows.map(toDeviceDto);
  }

  function listRecentNotifications(limit = 30) {
    const cleanLimit = Math.max(1, Math.min(100, Math.trunc(Number(limit) || 30)));
    const rows = db
      .prepare('SELECT * FROM companion_notifications ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(cleanLimit);
    return rows.map(toNotificationDto);
  }

  function getLatestFailover() {
    const row = db
      .prepare('SELECT * FROM failover_snapshots ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get();
    return toFailoverDto(row);
  }

  function getStatus() {
    const pairedDevices = listPairedDevices();
    const recentNotifications = listRecentNotifications(25);
    const latestFailover = getLatestFailover();
    const autoFailoverOnShutdown =
      pairedDevices.length > 0
        ? pairedDevices.some((d) => d.autoFailoverOnShutdown)
        : true;

    return {
      pairedDevices,
      recentNotifications,
      latestFailover,
      autoFailoverOnShutdown,
      companionUrl: '/companion'
    };
  }

  function pairDevice({
    name,
    phoneNumber,
    platform = 'android',
    relayUrl = null,
    autoFailoverOnShutdown = true
  } = {}) {
    if (typeof name !== 'string' || !name.trim()) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Device name is required');
    }
    if (typeof phoneNumber !== 'string' || !phoneNumber.trim()) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'phoneNumber is required');
    }

    const cleanName = name.trim();
    const cleanPlatform =
      typeof platform === 'string' && platform.trim()
        ? platform.trim().toLowerCase()
        : 'android';
    const normalizedRelayUrl = validateRelayUrl(relayUrl);
    const phoneNumberMasked = maskPhoneNumber(phoneNumber);
    const pairingCode = String(crypto.randomInt(100000, 1000000));
    const deviceToken = crypto.randomBytes(24).toString('hex');
    const deviceTokenHash = crypto.createHash('sha256').update(deviceToken, 'utf8').digest('hex');
    const autoFailoverFlag = autoFailoverOnShutdown !== false ? 1 : 0;
    const id = `dev-${crypto.randomUUID().slice(0, 8)}`;
    const pairedAt = new Date().toISOString();

    db.prepare(`
      INSERT INTO paired_devices (
        id, name, phone_number_masked, platform, relay_url,
        pairing_code, device_token_hash, auto_failover_on_shutdown, status, paired_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'paired', ?)
    `).run(
      id,
      cleanName,
      phoneNumberMasked,
      cleanPlatform,
      normalizedRelayUrl,
      pairingCode,
      deviceTokenHash,
      autoFailoverFlag,
      pairedAt
    );

    const row = db.prepare('SELECT * FROM paired_devices WHERE id = ?').get(id);
    const deviceDto = toDeviceDto(row);

    safeEmit('companion:event', {
      eventType: 'paired',
      device: deviceDto
    });

    return {
      ...deviceDto,
      deviceToken
    };
  }

  async function sendNotification({
    type = 'push',
    title,
    message,
    priority = 'normal',
    deviceId = null
  } = {}) {
    const cleanType = typeof type === 'string' ? type.trim().toLowerCase() : 'push';
    if (!VALID_NOTIFICATION_TYPES.has(cleanType)) {
      throw makeHttpError(
        400,
        'VALIDATION_ERROR',
        `Notification type must be one of: call, sms, push (received "${type}")`
      );
    }
    if (typeof title !== 'string' || !title.trim()) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Notification title is required');
    }
    if (typeof message !== 'string' || !message.trim()) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Notification message is required');
    }

    const cleanPriority =
      typeof priority === 'string' && VALID_PRIORITIES.has(priority.trim().toLowerCase())
        ? priority.trim().toLowerCase()
        : 'normal';

    let targetDevice = null;
    if (deviceId !== null && deviceId !== undefined && String(deviceId).trim() !== '') {
      const row = db
        .prepare('SELECT * FROM paired_devices WHERE id = ?')
        .get(String(deviceId).trim());
      if (!row) {
        throw makeHttpError(404, 'NOT_FOUND', `Paired device "${deviceId}" not found`);
      }
      targetDevice = toDeviceDto(row);
    } else {
      const row = db
        .prepare('SELECT * FROM paired_devices ORDER BY paired_at DESC, rowid DESC LIMIT 1')
        .get();
      if (row) {
        targetDevice = toDeviceDto(row);
      }
    }

    const id = `notif-${crypto.randomUUID().slice(0, 8)}`;
    const createdAt = new Date().toISOString();
    const cleanTitle = title.trim();
    const cleanMessage = message.trim();
    let deliveryStatus = 'delivered_local';

    if (targetDevice?.relayUrl) {
      let allowed = true;
      let auditId = null;

      if (privacyGuard && typeof privacyGuard.checkOutbound === 'function') {
        const check = privacyGuard.checkOutbound(targetDevice.relayUrl, {
          category: 'phone-companion',
          method: 'POST'
        });
        allowed = Boolean(check?.allowed);
        auditId = check?.auditId ?? null;
      }

      if (!allowed) {
        deliveryStatus = 'blocked_air_gap';
      } else {
        try {
          const response = await fetch(targetDevice.relayUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id,
              type: cleanType,
              title: cleanTitle,
              message: cleanMessage,
              priority: cleanPriority,
              deviceId: targetDevice.id,
              createdAt
            }),
            signal: AbortSignal.timeout(1500)
          });

          deliveryStatus = response.ok ? 'delivered_relay' : 'relay_error';

          if (privacyGuard && typeof privacyGuard.recordOutboundResult === 'function') {
            privacyGuard.recordOutboundResult({
              auditId,
              category: 'phone-companion',
              destination: targetDevice.relayUrl,
              method: 'POST',
              allowed: true,
              statusCode: response.status,
              bytesOut: Buffer.byteLength(cleanMessage, 'utf8')
            });
          }
          await response.body?.cancel().catch(() => {});
        } catch {
          deliveryStatus = 'relay_unreachable';
        }
      }
    }

    db.prepare(`
      INSERT INTO companion_notifications (
        id, device_id, type, title, message, priority, delivery_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      targetDevice?.id ?? null,
      cleanType,
      cleanTitle,
      cleanMessage,
      cleanPriority,
      deliveryStatus,
      createdAt
    );

    const row = db.prepare('SELECT * FROM companion_notifications WHERE id = ?').get(id);
    const notification = toNotificationDto(row);

    safeEmit('companion:event', {
      eventType: 'notification',
      notification
    });

    return notification;
  }

  async function prepareFailoverSnapshot({
    reason = 'pc-shutdown',
    activeMissions = []
  } = {}) {
    const cleanReason =
      typeof reason === 'string' && reason.trim() ? reason.trim() : 'pc-shutdown';
    const missionsList = Array.isArray(activeMissions) ? activeMissions : [];
    const createdAt = new Date().toISOString();
    const id = `failover-${crypto.randomUUID().slice(0, 8)}`;

    let health = null;
    if (systemMetrics && typeof systemMetrics.getHealthSnapshot === 'function') {
      try {
        health = systemMetrics.getHealthSnapshot();
      } catch {
        health = null;
      }
    }

    const pairedDevices = listPairedDevices();
    const recentNotifications = listRecentNotifications(15);

    const state = {
      id,
      reason: cleanReason,
      continuityReady: true,
      createdAt,
      activeMissionCount: missionsList.length,
      activeMissions: missionsList,
      pairedDevices,
      recentNotifications,
      systemHealth: health
    };

    fs.mkdirSync(resolvedDataDir, { recursive: true });
    const snapshotPath = path.join(resolvedDataDir, 'failover-snapshot.json');
    fs.writeFileSync(snapshotPath, JSON.stringify(state, null, 2), 'utf8');

    db.prepare(`
      INSERT INTO failover_snapshots (
        id, reason, snapshot_path, active_mission_count, summary_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      id,
      cleanReason,
      snapshotPath,
      missionsList.length,
      JSON.stringify(state),
      createdAt
    );

    const snapshot = {
      id,
      reason: cleanReason,
      snapshotPath,
      activeMissionCount: missionsList.length,
      createdAt,
      continuityReady: true,
      state
    };

    safeEmit('companion:event', {
      eventType: 'failover',
      snapshot
    });

    return snapshot;
  }

  return {
    getStatus,
    pairDevice,
    sendNotification,
    prepareFailoverSnapshot,
    getLatestFailover
  };
}
