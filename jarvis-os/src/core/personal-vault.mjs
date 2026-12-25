import crypto from 'node:crypto';

const VERIFIER_PLAINTEXT = 'JARVIS_PERSONAL_VAULT_VERIFIER_V1';
const VALID_KINDS = new Set(['password', 'totp', 'passkey', 'note']);
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function makeError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function deriveKeyFromPassphrase(passphrase, saltBuf) {
  return crypto.scryptSync(String(passphrase), saltBuf, 32, { N: 16384, r: 8, p: 1 });
}

function encryptWithKey(keyBuf, plaintext, aad = '') {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  if (aad) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
}

function decryptWithKey(keyBuf, encoded, aad = '') {
  if (!encoded || typeof encoded !== 'string') {
    throw new Error('Missing ciphertext');
  }
  const parts = encoded.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed ciphertext');
  }
  const [ivHex, tagHex, ctHex] = parts;
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, Buffer.from(ivHex, 'hex'));
  if (aad) {
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(ctHex, 'hex')),
    decipher.final()
  ]);
  return plain.toString('utf8');
}

export function decodeBase32(input) {
  const cleaned = String(input || '')
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/=+$/, '');
  if (!cleaned) {
    throw makeError(400, 'VALIDATION_ERROR', 'TOTP secret cannot be empty');
  }
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (let i = 0; i < cleaned.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) {
      throw makeError(400, 'VALIDATION_ERROR', 'TOTP secret must be valid Base32');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpCode(secretBase32, nowMs = Date.now(), period = 30) {
  const key = decodeBase32(secretBase32);
  const unixSec = Math.floor(Number(nowMs) / 1000);
  const counter = Math.floor(unixSec / period);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const code = String(binary % 1_000_000).padStart(6, '0');
  const elapsed = unixSec % period;
  const remainingSec = period - elapsed;
  return { code, remainingSec, period };
}

export function createPersonalVault({ db, emit } = {}) {
  if (!db) throw new Error('createPersonalVault requires db');
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  db.exec(`
    CREATE TABLE IF NOT EXISTS personal_vault_meta (
      id TEXT PRIMARY KEY,
      salt_hex TEXT NOT NULL,
      verifier_enc TEXT NOT NULL,
      auto_lock_minutes INTEGER NOT NULL DEFAULT 15,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS personal_vault_items (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      username TEXT,
      url TEXT,
      payload_enc TEXT NOT NULL,
      public_key_pem TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  let activeKeyBuf = null;
  let autoLockTimer = null;

  function clearAutoLockTimer() {
    if (autoLockTimer) {
      clearTimeout(autoLockTimer);
      autoLockTimer = null;
    }
  }

  function getMeta() {
    return db.prepare('SELECT * FROM personal_vault_meta WHERE id = ?').get('default') || null;
  }

  function scheduleAutoLock(minutesInput) {
    clearAutoLockTimer();
    const minutes = Math.max(1, Math.min(240, Number(minutesInput) || 15));
    autoLockTimer = setTimeout(() => {
      lock();
    }, minutes * 60_000);
    autoLockTimer.unref();
  }

  function requireUnlocked() {
    const meta = getMeta();
    if (!meta) {
      throw makeError(423, 'VAULT_LOCKED', 'Personal Vault is not initialized yet');
    }
    if (!activeKeyBuf) {
      throw makeError(423, 'VAULT_LOCKED', 'Personal Vault is locked; unlock with your master passphrase');
    }
    scheduleAutoLock(meta.auto_lock_minutes);
    return meta;
  }

  function sanitizeMetadata(row) {
    return {
      id: row.id,
      kind: row.kind,
      title: row.title,
      username: row.username || '',
      url: row.url || '',
      hasPublicKey: Boolean(row.public_key_pem),
      publicKeyPem: row.public_key_pem || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function getStatus() {
    const meta = getMeta();
    const countRow = db.prepare('SELECT COUNT(*) AS c FROM personal_vault_items').get();
    return {
      initialized: Boolean(meta),
      unlocked: Boolean(activeKeyBuf),
      autoLockMinutes: meta ? Number(meta.auto_lock_minutes) : 15,
      itemCount: Number(countRow?.c || 0)
    };
  }

  function setup({ passphrase, autoLockMinutes = 15 } = {}) {
    if (getMeta()) {
      throw makeError(409, 'CONFLICT', 'Personal Vault is already initialized');
    }
    if (typeof passphrase !== 'string' || passphrase.length < 4) {
      throw makeError(400, 'VALIDATION_ERROR', 'Passphrase must be at least 4 characters');
    }
    const mins = Math.max(1, Math.min(240, Number(autoLockMinutes) || 15));
    const salt = crypto.randomBytes(16);
    const derived = deriveKeyFromPassphrase(passphrase, salt);
    const verifierEnc = encryptWithKey(derived, VERIFIER_PLAINTEXT, 'meta:default');
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO personal_vault_meta (id, salt_hex, verifier_enc, auto_lock_minutes, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?, ?)
    `).run(salt.toString('hex'), verifierEnc, mins, now, now);

    if (activeKeyBuf) activeKeyBuf.fill(0);
    activeKeyBuf = derived;
    scheduleAutoLock(mins);
    safeEmit('daily:personal_vault_unlocked', { unlocked: true, autoLockMinutes: mins });

    return {
      initialized: true,
      unlocked: true,
      autoLockMinutes: mins
    };
  }

  function unlock({ passphrase } = {}) {
    const meta = getMeta();
    if (!meta) {
      throw makeError(400, 'VALIDATION_ERROR', 'Personal Vault is not initialized');
    }
    if (typeof passphrase !== 'string' || !passphrase) {
      throw makeError(401, 'INVALID_PASSPHRASE', 'Passphrase is required');
    }

    const salt = Buffer.from(meta.salt_hex, 'hex');
    const candidateKey = deriveKeyFromPassphrase(passphrase, salt);
    let decrypted;
    try {
      decrypted = decryptWithKey(candidateKey, meta.verifier_enc, 'meta:default');
    } catch {
      candidateKey.fill(0);
      throw makeError(401, 'INVALID_PASSPHRASE', 'Invalid Personal Vault master passphrase');
    }

    const a = Buffer.from(decrypted, 'utf8');
    const b = Buffer.from(VERIFIER_PLAINTEXT, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      candidateKey.fill(0);
      throw makeError(401, 'INVALID_PASSPHRASE', 'Invalid Personal Vault master passphrase');
    }

    if (activeKeyBuf) activeKeyBuf.fill(0);
    activeKeyBuf = candidateKey;
    scheduleAutoLock(meta.auto_lock_minutes);
    safeEmit('daily:personal_vault_unlocked', {
      unlocked: true,
      autoLockMinutes: Number(meta.auto_lock_minutes)
    });

    return {
      unlocked: true,
      autoLockMinutes: Number(meta.auto_lock_minutes)
    };
  }

  function lock() {
    clearAutoLockTimer();
    if (activeKeyBuf) {
      activeKeyBuf.fill(0);
      activeKeyBuf = null;
    }
    safeEmit('daily:personal_vault_locked', { unlocked: false });
    return { unlocked: false };
  }

  function listItems() {
    requireUnlocked();
    const rows = db
      .prepare('SELECT id, kind, title, username, url, public_key_pem, created_at, updated_at FROM personal_vault_items ORDER BY updated_at DESC')
      .all();
    return {
      items: rows.map(sanitizeMetadata)
    };
  }

  function createItem({
    kind,
    title,
    username = '',
    url = '',
    password = '',
    totpSecret = '',
    passkeyMeta = null,
    notes = ''
  } = {}) {
    requireUnlocked();
    if (!VALID_KINDS.has(kind)) {
      throw makeError(400, 'VALIDATION_ERROR', 'kind must be password, totp, passkey, or note');
    }
    if (typeof title !== 'string' || !title.trim()) {
      throw makeError(400, 'VALIDATION_ERROR', 'title is required');
    }

    if (totpSecret) {
      decodeBase32(totpSecret);
    }

    const id = `pv_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    let publicKeyPem = null;
    let privateKeyPem = null;

    if (kind === 'passkey') {
      const pair = crypto.generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
      });
      publicKeyPem = pair.publicKey;
      privateKeyPem = pair.privateKey;
    }

    const secretPayload = {
      password: password ? String(password) : '',
      totpSecret: totpSecret ? String(totpSecret).replace(/[\s-]+/g, '').toUpperCase() : '',
      passkeyMeta: passkeyMeta && typeof passkeyMeta === 'object' ? passkeyMeta : null,
      privateKeyPem,
      notes: notes ? String(notes) : ''
    };

    const payloadEnc = encryptWithKey(activeKeyBuf, JSON.stringify(secretPayload), id);
    db.prepare(`
      INSERT INTO personal_vault_items (
        id, kind, title, username, url, payload_enc, public_key_pem, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      kind,
      title.trim(),
      String(username || '').trim(),
      String(url || '').trim(),
      payloadEnc,
      publicKeyPem,
      now,
      now
    );

    const row = db.prepare('SELECT * FROM personal_vault_items WHERE id = ?').get(id);
    return { item: sanitizeMetadata(row) };
  }

  function updateItem(id, patch = {}) {
    requireUnlocked();
    const existing = db.prepare('SELECT * FROM personal_vault_items WHERE id = ?').get(id);
    if (!existing) {
      throw makeError(404, 'NOT_FOUND', 'Personal Vault item not found');
    }

    const decrypted = JSON.parse(decryptWithKey(activeKeyBuf, existing.payload_enc, existing.id));
    if (patch.totpSecret !== undefined && patch.totpSecret !== '') {
      decodeBase32(patch.totpSecret);
    }

    const nextPayload = {
      password: patch.password !== undefined ? String(patch.password) : decrypted.password,
      totpSecret:
        patch.totpSecret !== undefined
          ? String(patch.totpSecret).replace(/[\s-]+/g, '').toUpperCase()
          : decrypted.totpSecret,
      passkeyMeta: patch.passkeyMeta !== undefined ? patch.passkeyMeta : decrypted.passkeyMeta,
      privateKeyPem: decrypted.privateKeyPem || null,
      notes: patch.notes !== undefined ? String(patch.notes) : decrypted.notes
    };

    const nextTitle = patch.title !== undefined ? String(patch.title).trim() : existing.title;
    if (!nextTitle) {
      throw makeError(400, 'VALIDATION_ERROR', 'title cannot be empty');
    }
    const nextUsername = patch.username !== undefined ? String(patch.username).trim() : existing.username;
    const nextUrl = patch.url !== undefined ? String(patch.url).trim() : existing.url;
    const now = new Date().toISOString();
    const payloadEnc = encryptWithKey(activeKeyBuf, JSON.stringify(nextPayload), existing.id);

    db.prepare(`
      UPDATE personal_vault_items
      SET title = ?, username = ?, url = ?, payload_enc = ?, updated_at = ?
      WHERE id = ?
    `).run(nextTitle, nextUsername, nextUrl, payloadEnc, now, existing.id);

    const updated = db.prepare('SELECT * FROM personal_vault_items WHERE id = ?').get(existing.id);
    return { item: sanitizeMetadata(updated) };
  }

  function getTotp(id, { nowMs = Date.now() } = {}) {
    requireUnlocked();
    const existing = db.prepare('SELECT * FROM personal_vault_items WHERE id = ?').get(id);
    if (!existing) {
      throw makeError(404, 'NOT_FOUND', 'Personal Vault item not found');
    }
    const decrypted = JSON.parse(decryptWithKey(activeKeyBuf, existing.payload_enc, existing.id));
    if (!decrypted.totpSecret) {
      throw makeError(400, 'VALIDATION_ERROR', 'Item does not have a TOTP secret');
    }
    const totp = generateTotpCode(decrypted.totpSecret, nowMs, 30);
    return {
      id: existing.id,
      ...totp
    };
  }

  function signChallenge(id, { challenge } = {}) {
    requireUnlocked();
    if (typeof challenge !== 'string' || !challenge) {
      throw makeError(400, 'VALIDATION_ERROR', 'challenge string is required');
    }
    const existing = db.prepare('SELECT * FROM personal_vault_items WHERE id = ?').get(id);
    if (!existing) {
      throw makeError(404, 'NOT_FOUND', 'Personal Vault item not found');
    }
    const decrypted = JSON.parse(decryptWithKey(activeKeyBuf, existing.payload_enc, existing.id));
    let privateKeyPem = decrypted.privateKeyPem;
    let publicKeyPem = existing.public_key_pem;

    if (!privateKeyPem || !publicKeyPem) {
      if (existing.kind !== 'passkey') {
        throw makeError(400, 'VALIDATION_ERROR', 'Only passkey items support challenge signing');
      }
      const pair = crypto.generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
      });
      publicKeyPem = pair.publicKey;
      privateKeyPem = pair.privateKey;
      decrypted.privateKeyPem = privateKeyPem;
      const reEncrypted = encryptWithKey(activeKeyBuf, JSON.stringify(decrypted), existing.id);
      db.prepare('UPDATE personal_vault_items SET payload_enc = ?, public_key_pem = ?, updated_at = ? WHERE id = ?')
        .run(reEncrypted, publicKeyPem, new Date().toISOString(), existing.id);
    }

    const signature = crypto.sign('sha256', Buffer.from(challenge, 'utf8'), privateKeyPem).toString('base64url');
    return {
      id: existing.id,
      algorithm: 'ES256',
      signature,
      publicKeyPem
    };
  }

  function revealItem(id) {
    requireUnlocked();
    const existing = db.prepare('SELECT * FROM personal_vault_items WHERE id = ?').get(id);
    if (!existing) {
      throw makeError(404, 'NOT_FOUND', 'Personal Vault item not found');
    }
    const decrypted = JSON.parse(decryptWithKey(activeKeyBuf, existing.payload_enc, existing.id));
    const secret = {};
    if (decrypted.password) secret.password = decrypted.password;
    if (decrypted.totpSecret) secret.totpSecret = decrypted.totpSecret;
    if (decrypted.notes) secret.notes = decrypted.notes;
    if (decrypted.passkeyMeta) secret.passkeyMeta = decrypted.passkeyMeta;
    if (existing.public_key_pem) secret.publicKeyPem = existing.public_key_pem;

    return {
      id: existing.id,
      kind: existing.kind,
      title: existing.title,
      secret
    };
  }

  function deleteItem(id) {
    requireUnlocked();
    const existing = db.prepare('SELECT id FROM personal_vault_items WHERE id = ?').get(id);
    if (!existing) {
      throw makeError(404, 'NOT_FOUND', 'Personal Vault item not found');
    }
    db.prepare('DELETE FROM personal_vault_items WHERE id = ?').run(id);
    return { deleted: true, id };
  }

  function _getKeyStateForAudit() {
    return {
      unlocked: Boolean(activeKeyBuf),
      zeroed: activeKeyBuf === null
    };
  }

  function shutdown() {
    lock();
  }

  return {
    getStatus,
    setup,
    unlock,
    lock,
    listItems,
    createItem,
    updateItem,
    getTotp,
    signChallenge,
    revealItem,
    deleteItem,
    shutdown,
    _getKeyStateForAudit
  };
}
