import os from 'node:os';

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

const DEFAULT_SETTINGS = Object.freeze({
  volume: 75,
  muted: false,
  brightness: 100,
  wifiEnabled: true,
  wifiNetwork: 'Jarvis-Local-WLAN',
  focusMode: false,
  mediaPlaying: false,
  mediaTrack: 'Jarvis Ambient — Calm Focus',
  mediaPositionSec: 0
});

function inspectNetworkInterfaces() {
  const raw = os.networkInterfaces();
  const list = [];
  for (const [name, addrs] of Object.entries(raw || {})) {
    if (!Array.isArray(addrs)) continue;
    for (const entry of addrs) {
      if (!entry || !entry.address) continue;
      list.push({
        name,
        address: entry.address,
        internal: Boolean(entry.internal)
      });
    }
  }
  return list;
}

function clampNumber(val, min, max, field) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw makeHttpError(400, 'VALIDATION_ERROR', `Field "${field}" must be a finite number`);
  }
  if (val < min || val > max) {
    throw makeHttpError(400, 'VALIDATION_ERROR', `Field "${field}" must be between ${min} and ${max}`);
  }
  return Math.round(val);
}

export function createQuickSettings({ db, emit } = {}) {
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  function readStored() {
    const row = db.prepare('SELECT value_json, updated_at FROM settings WHERE key = ?').get('quick_settings');
    if (!row) {
      return {
        ...DEFAULT_SETTINGS,
        updatedAt: null
      };
    }
    try {
      const parsed = JSON.parse(row.value_json);
      return {
        volume:
          typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
            ? Math.min(100, Math.max(0, Math.round(parsed.volume)))
            : DEFAULT_SETTINGS.volume,
        muted: parsed.muted !== undefined ? Boolean(parsed.muted) : DEFAULT_SETTINGS.muted,
        brightness:
          typeof parsed.brightness === 'number' && Number.isFinite(parsed.brightness)
            ? Math.min(100, Math.max(20, Math.round(parsed.brightness)))
            : DEFAULT_SETTINGS.brightness,
        wifiEnabled: parsed.wifiEnabled !== undefined ? Boolean(parsed.wifiEnabled) : DEFAULT_SETTINGS.wifiEnabled,
        wifiNetwork:
          typeof parsed.wifiNetwork === 'string' && parsed.wifiNetwork.trim()
            ? parsed.wifiNetwork.trim()
            : DEFAULT_SETTINGS.wifiNetwork,
        focusMode: parsed.focusMode !== undefined ? Boolean(parsed.focusMode) : DEFAULT_SETTINGS.focusMode,
        mediaPlaying: parsed.mediaPlaying !== undefined ? Boolean(parsed.mediaPlaying) : DEFAULT_SETTINGS.mediaPlaying,
        mediaTrack:
          typeof parsed.mediaTrack === 'string' && parsed.mediaTrack.trim()
            ? parsed.mediaTrack.trim()
            : DEFAULT_SETTINGS.mediaTrack,
        mediaPositionSec:
          typeof parsed.mediaPositionSec === 'number' && Number.isFinite(parsed.mediaPositionSec) && parsed.mediaPositionSec >= 0
            ? Math.round(parsed.mediaPositionSec)
            : DEFAULT_SETTINGS.mediaPositionSec,
        updatedAt: row.updated_at || null
      };
    } catch {
      return {
        ...DEFAULT_SETTINGS,
        updatedAt: row.updated_at || null
      };
    }
  }

  function getSettings() {
    const stored = readStored();
    const interfaces = inspectNetworkInterfaces();
    return {
      ...stored,
      interfaces
    };
  }

  function updateSettings(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Quick settings patch must be an object');
    }

    const current = readStored();
    const next = {
      volume: current.volume,
      muted: current.muted,
      brightness: current.brightness,
      wifiEnabled: current.wifiEnabled,
      wifiNetwork: current.wifiNetwork,
      focusMode: current.focusMode,
      mediaPlaying: current.mediaPlaying,
      mediaTrack: current.mediaTrack,
      mediaPositionSec: current.mediaPositionSec
    };

    if (Object.prototype.hasOwnProperty.call(patch, 'volume')) {
      next.volume = clampNumber(patch.volume, 0, 100, 'volume');
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'brightness')) {
      next.brightness = clampNumber(patch.brightness, 20, 100, 'brightness');
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'mediaPositionSec')) {
      if (typeof patch.mediaPositionSec !== 'number' || !Number.isFinite(patch.mediaPositionSec) || patch.mediaPositionSec < 0) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "mediaPositionSec" must be a non-negative number');
      }
      next.mediaPositionSec = Math.round(patch.mediaPositionSec);
    }

    for (const boolField of ['muted', 'wifiEnabled', 'focusMode', 'mediaPlaying']) {
      if (Object.prototype.hasOwnProperty.call(patch, boolField)) {
        if (typeof patch[boolField] !== 'boolean') {
          throw makeHttpError(400, 'VALIDATION_ERROR', `Field "${boolField}" must be a boolean`);
        }
        next[boolField] = patch[boolField];
      }
    }

    for (const strField of ['wifiNetwork', 'mediaTrack']) {
      if (Object.prototype.hasOwnProperty.call(patch, strField)) {
        if (typeof patch[strField] !== 'string' || !patch[strField].trim()) {
          throw makeHttpError(400, 'VALIDATION_ERROR', `Field "${strField}" must be a non-empty string`);
        }
        if (patch[strField].trim().length > 200) {
          throw makeHttpError(400, 'VALIDATION_ERROR', `Field "${strField}" exceeds 200 characters`);
        }
        next[strField] = patch[strField].trim();
      }
    }

    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO settings (key, value_json, updated_at)
      VALUES ('quick_settings', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `).run(JSON.stringify(next), now);

    const result = {
      ...next,
      interfaces: inspectNetworkInterfaces(),
      updatedAt: now
    };
    safeEmit('daily:quick_settings', result);
    return result;
  }

  return {
    getSettings,
    updateSettings
  };
}
