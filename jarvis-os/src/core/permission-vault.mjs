import crypto from 'node:crypto';

const PAYMENT_KEYWORDS_RE = /\b(payment|checkout|wallet|billing|bank|banking|upi|razorpay|stripe|paypal|credit[-_\s]?card|debit[-_\s]?card|cvv|cvc|netbanking|ifsc)\b/i;
const PERSONAL_PATH_RE = /(^|[\\/])(personal[-_\s]?vault|private|secrets?|\.env(\.[^\\/]+)?|id_rsa|id_ed25519)([\\/]|$)|\.(pem|key|pfx|p12)$/i;

const CARD_CANDIDATE_RE = /\b(?:\d[ -]*?){13,19}\b/g;
const UPI_ID_RE = /\b[a-zA-Z0-9._-]{2,}@(?:okaxis|okicici|okhdfcbank|oksbi|ybl|ibl|axl|paytm|upi|apl|icici)\b/gi;
const IFSC_RE = /\b[A-Z]{4}0[A-Z0-9]{6}\b/g;
const PAN_RE = /\b[A-Z]{5}\d{4}[A-Z]\b/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const AADHAAR_RE = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;
const SECRET_ASSIGN_RE = /\b(password|passwd|secret|api[_-]?key|token|otp|pin|cvv)\s*[:=]\s*["']?([^\s"']{3,})["']?/gi;

function isLuhnValid(digits) {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export function redactSensitiveText(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return { redacted: '', redactions: [] };
  }

  let out = text;
  const counts = { payment: 0, personal: 0 };

  out = out.replace(CARD_CANDIDATE_RE, (match) => {
    const digits = match.replace(/[^\d]/g, '');
    if (isLuhnValid(digits)) {
      counts.payment += 1;
      return '[REDACTED_PAYMENT_CARD]';
    }
    return match;
  });

  out = out.replace(UPI_ID_RE, () => {
    counts.payment += 1;
    return '[REDACTED_UPI_ID]';
  });

  out = out.replace(IFSC_RE, () => {
    counts.payment += 1;
    return '[REDACTED_IFSC]';
  });

  out = out.replace(PAN_RE, () => {
    counts.personal += 1;
    return '[REDACTED_PAN]';
  });

  out = out.replace(SSN_RE, () => {
    counts.personal += 1;
    return '[REDACTED_SSN]';
  });

  out = out.replace(AADHAAR_RE, (match) => {
    const digits = match.replace(/[^\d]/g, '');
    if (digits.length === 12) {
      counts.personal += 1;
      return '[REDACTED_AADHAAR]';
    }
    return match;
  });

  out = out.replace(SECRET_ASSIGN_RE, (_, key) => {
    const lower = String(key).toLowerCase();
    if (lower === 'cvv') counts.payment += 1;
    else counts.personal += 1;
    return `${key}=[REDACTED_SECRET]`;
  });

  const redactions = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([category, count]) => ({ category, count }));

  return { redacted: out, redactions };
}

export function classifySensitivity({ action = '', target = '', payload = '' } = {}) {
  const combined = `${action} ${target} ${payload}`;
  const { redactions } = redactSensitiveText(combined);

  if (PAYMENT_KEYWORDS_RE.test(combined) || redactions.some((r) => r.category === 'payment')) {
    return {
      blocked: true,
      category: 'payment',
      reason: 'Payment, banking, card, and UPI data are permanently isolated from AI access.'
    };
  }

  if (PERSONAL_PATH_RE.test(target) || redactions.some((r) => r.category === 'personal')) {
    return {
      blocked: true,
      category: 'personal',
      reason: 'Personal Vault files, IDs, and private credentials are permanently isolated from AI access.'
    };
  }

  return { blocked: false, category: null, reason: null };
}

export function createPermissionVault({ db, emit } = {}) {
  const safeEmit = typeof emit === 'function' ? emit : () => {};
  const sessionGrants = new Set();

  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_permission_requests (
      id TEXT PRIMARY KEY,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      summary TEXT NOT NULL,
      status TEXT NOT NULL,
      policy_category TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );
  `);

  function getVaultConfig() {
    const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('ai_vault');
    const defaults = {
      askBeforePcAction: true,
      blockedCategories: ['payment', 'personal'],
      personalVaultPaths: ['~/PersonalVault', 'Personal/', 'Private/', '.env']
    };
    if (!row) return defaults;
    try {
      const parsed = JSON.parse(row.value_json);
      return {
        askBeforePcAction: parsed.askBeforePcAction !== undefined ? Boolean(parsed.askBeforePcAction) : true,
        blockedCategories: ['payment', 'personal'],
        personalVaultPaths: Array.isArray(parsed.personalVaultPaths) ? parsed.personalVaultPaths : defaults.personalVaultPaths
      };
    } catch {
      return defaults;
    }
  }

  function updateVaultConfig({ askBeforePcAction, personalVaultPaths } = {}) {
    const current = getVaultConfig();
    const next = {
      askBeforePcAction: askBeforePcAction !== undefined ? Boolean(askBeforePcAction) : current.askBeforePcAction,
      blockedCategories: ['payment', 'personal'],
      personalVaultPaths: Array.isArray(personalVaultPaths)
        ? personalVaultPaths.map((p) => String(p).trim()).filter(Boolean)
        : current.personalVaultPaths
    };
    db.prepare(`
      INSERT INTO settings (key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `).run('ai_vault', JSON.stringify(next), new Date().toISOString());
    safeEmit('vault:config_updated', next);
    return next;
  }

  function matchesCustomPersonalPath(target) {
    if (!target) return false;
    const norm = String(target).replace(/\\/g, '/').toLowerCase();
    const cfg = getVaultConfig();
    return cfg.personalVaultPaths.some((p) => {
      const clean = String(p).replace(/^~\//, '').replace(/\\/g, '/').toLowerCase();
      return clean && norm.includes(clean);
    });
  }

  function evaluateAiAccess({ actor = 'jarvis-ai', action = '', target = '', payload = '', summary = '' } = {}) {
    const check = classifySensitivity({ action, target, payload });
    if (check.blocked || matchesCustomPersonalPath(target)) {
      const category = check.category || 'personal';
      const reason = check.reason || 'Matched user-configured Personal Vault path; AI access is permanently blocked.';
      const id = `perm_${crypto.randomUUID().slice(0, 8)}`;
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO ai_permission_requests (id, actor, action, target, summary, status, policy_category, created_at, resolved_at)
        VALUES (?, ?, ?, ?, ?, 'denied_by_policy', ?, ?, ?)
      `).run(id, actor, action, target || '(none)', summary || reason, category, now, now);

      const record = { id, actor, action, target, status: 'denied_by_policy', category, reason };
      safeEmit('vault:blocked', record);
      return record;
    }

    const sessionKey = `${actor}:${action}`;
    const cfg = getVaultConfig();
    if (!cfg.askBeforePcAction || sessionGrants.has(sessionKey)) {
      return {
        status: sessionGrants.has(sessionKey) ? 'allow_session' : 'allowed',
        actor,
        action,
        target
      };
    }

    const id = `perm_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const desc = summary || `${actor} requests permission to run "${action}" on "${target || 'system'}"`;
    db.prepare(`
      INSERT INTO ai_permission_requests (id, actor, action, target, summary, status, policy_category, created_at, resolved_at)
      VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)
    `).run(id, actor, action, target || 'system', desc, now);

    const req = { id, actor, action, target: target || 'system', summary: desc, status: 'pending', createdAt: now };
    safeEmit('vault:permission_requested', req);
    return req;
  }

  function resolvePermission(id, decision) {
    const valid = new Set(['allow_once', 'allow_session', 'deny']);
    if (!valid.has(decision)) {
      const err = new Error('Decision must be allow_once, allow_session, or deny');
      err.status = 400;
      throw err;
    }
    const existing = db.prepare('SELECT * FROM ai_permission_requests WHERE id = ?').get(id);
    if (!existing) {
      const err = new Error('Permission request not found');
      err.status = 404;
      throw err;
    }
    if (existing.status === 'denied_by_policy') {
      const err = new Error('Policy-blocked payment/personal items cannot be approved for AI access.');
      err.status = 403;
      err.code = 'DENIED_BY_POLICY';
      throw err;
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE ai_permission_requests SET status = ?, resolved_at = ? WHERE id = ?')
      .run(decision, now, id);

    if (decision === 'allow_session') {
      sessionGrants.add(`${existing.actor}:${existing.action}`);
    }

    const updated = { ...existing, status: decision, resolved_at: now };
    safeEmit('vault:permission_resolved', updated);
    return updated;
  }

  function getVaultState(limit = 30) {
    const config = getVaultConfig();
    const pending = db.prepare("SELECT * FROM ai_permission_requests WHERE status = 'pending' ORDER BY created_at DESC LIMIT 20").all();
    const history = db.prepare('SELECT * FROM ai_permission_requests ORDER BY created_at DESC LIMIT ?').all(limit);
    const blockedCount = db.prepare("SELECT COUNT(*) AS c FROM ai_permission_requests WHERE status = 'denied_by_policy'").get()?.c ?? 0;
    return {
      config,
      pending,
      history,
      blockedCount: Number(blockedCount),
      sessionGrants: Array.from(sessionGrants)
    };
  }

  return {
    evaluateAiAccess,
    resolvePermission,
    getVaultState,
    updateVaultConfig,
    redactSensitiveText,
    classifySensitivity
  };
}
