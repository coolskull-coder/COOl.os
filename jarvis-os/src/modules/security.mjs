import crypto from 'node:crypto';
import net from 'node:net';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const MAX_SCAN_PORTS = 64;

function httpError(status, code, message) {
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

function probePort(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const start = performance.now();
    const socket = new net.Socket();
    let settled = false;

    const done = (open) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve({
        port,
        open,
        latencyMs: Math.max(0, Math.round(performance.now() - start))
      });
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));

    try {
      socket.connect(port, host);
    } catch {
      done(false);
    }
  });
}

function computeShannonBits(str) {
  if (!str) return 0;
  const freq = new Map();
  for (const ch of str) {
    freq.set(ch, (freq.get(ch) || 0) + 1);
  }
  let perChar = 0;
  const len = str.length;
  for (const count of freq.values()) {
    const p = count / len;
    perChar -= p * Math.log2(p);
  }
  return Math.round(perChar * len * 100) / 100;
}

export function createSecurityModule({ db, privacyGuard }) {
  if (!db) {
    throw new Error('db is required');
  }

  function normalizeHost(host) {
    if (typeof host !== 'string') return '';
    return host.trim().replace(/^\[|\]$/g, '').toLowerCase();
  }

  function isTargetAuthorized(host) {
    const norm = normalizeHost(host);
    if (!norm) return false;
    if (LOOPBACK_HOSTS.has(norm)) return true;

    const rows = db.prepare('SELECT host, authorized FROM security_targets').all();
    for (const row of rows) {
      if (normalizeHost(row.host) === norm && Number(row.authorized) === 1) {
        return true;
      }
    }
    return false;
  }

  function listTargets() {
    const rows = db.prepare('SELECT * FROM security_targets ORDER BY created_at DESC').all();
    return rows.map((row) => ({
      id: row.id,
      host: row.host,
      label: row.label,
      authorized: Number(row.authorized) === 1,
      createdAt: row.created_at
    }));
  }

  function registerTarget({ host, label = '', authorized = true } = {}) {
    const norm = normalizeHost(host);
    if (!norm) {
      throw httpError(400, 'VALIDATION_ERROR', 'host is required');
    }
    const cleanLabel = typeof label === 'string' && label.trim() ? label.trim() : norm;
    const authInt = authorized ? 1 : 0;
    const now = new Date().toISOString();

    const rows = db.prepare('SELECT * FROM security_targets').all();
    const existing = rows.find((r) => normalizeHost(r.host) === norm);

    if (existing) {
      db.prepare('UPDATE security_targets SET host = ?, label = ?, authorized = ? WHERE id = ?')
        .run(norm, cleanLabel, authInt, existing.id);
      return {
        id: existing.id,
        host: norm,
        label: cleanLabel,
        authorized: authInt === 1,
        createdAt: existing.created_at
      };
    }

    const id = `tgt-${crypto.randomUUID().slice(0, 8)}`;
    db.prepare(`
      INSERT INTO security_targets (id, host, label, authorized, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, norm, cleanLabel, authInt, now);

    return {
      id,
      host: norm,
      label: cleanLabel,
      authorized: authInt === 1,
      createdAt: now
    };
  }

  async function scanPorts({ host, ports = [80, 443, 3000, 4170, 8080], authorized, timeoutMs = 350 } = {}) {
    const norm = normalizeHost(host);
    if (!norm) {
      throw httpError(400, 'VALIDATION_ERROR', 'host is required');
    }
    if (authorized !== true || !isTargetAuthorized(norm)) {
      throw httpError(403, 'AUTHORIZATION_REQUIRED', `Target "${norm}" requires explicit authorization before scanning`);
    }
    if (!Array.isArray(ports) || ports.length === 0) {
      throw httpError(400, 'VALIDATION_ERROR', 'ports must be a non-empty array');
    }

    const uniquePorts = [];
    const seen = new Set();
    for (const rawPort of ports) {
      const p = Number(rawPort);
      if (Number.isInteger(p) && p >= 1 && p <= 65535 && !seen.has(p)) {
        seen.add(p);
        uniquePorts.push(p);
        if (uniquePorts.length >= MAX_SCAN_PORTS) break;
      }
    }
    if (uniquePorts.length === 0) {
      throw httpError(400, 'VALIDATION_ERROR', 'No valid TCP ports (1-65535) provided');
    }

    const effectiveTimeout = Math.max(50, Math.min(Number(timeoutMs) || 350, 3000));
    const results = await Promise.all(uniquePorts.map((port) => probePort(norm, port, effectiveTimeout)));

    const openPorts = results
      .filter((r) => r.open)
      .map((r) => ({ port: r.port, latencyMs: r.latencyMs }))
      .sort((a, b) => a.port - b.port);

    const closedPorts = results
      .filter((r) => !r.open)
      .map((r) => r.port)
      .sort((a, b) => a - b);

    return {
      host: norm,
      scannedCount: uniquePorts.length,
      openPorts,
      closedPorts
    };
  }

  async function auditHeaders({ url, authorized } = {}) {
    if (typeof url !== 'string' || !url.trim()) {
      throw httpError(400, 'VALIDATION_ERROR', 'url is required');
    }
    let urlObj;
    try {
      urlObj = new URL(url.trim());
    } catch {
      throw httpError(400, 'VALIDATION_ERROR', `Invalid URL: ${url}`);
    }

    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
      throw httpError(400, 'VALIDATION_ERROR', 'Only http: and https: URLs are supported');
    }

    const targetHost = normalizeHost(urlObj.hostname);
    if (authorized !== true || !isTargetAuthorized(targetHost)) {
      throw httpError(403, 'AUTHORIZATION_REQUIRED', `Target "${targetHost}" requires explicit authorization before auditing`);
    }

    let gate = null;
    if (privacyGuard) {
      gate = privacyGuard.checkOutbound(urlObj.toString(), {
        category: 'security-audit',
        method: 'GET'
      });
      if (!gate.allowed) {
        throw httpError(403, gate.code || 'AIR_GAP_BLOCKED', 'Outbound audit blocked by Privacy Guard Air-Gap mode');
      }
    }

    let response;
    try {
      response = await fetch(urlObj.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(3000)
      });
    } catch (err) {
      throw httpError(502, 'EXTERNAL_RUNTIME_ERROR', `Failed to reach target URL: ${err?.message || 'network error'}`);
    }

    try {
      if (privacyGuard?.recordOutboundResult) {
        privacyGuard.recordOutboundResult({
          auditId: gate?.auditId,
          category: 'security-audit',
          destination: urlObj.toString(),
          method: 'GET',
          allowed: true,
          statusCode: response.status,
          bytesOut: 0
        });
      }
      await response.body?.cancel().catch(() => {});
    } catch {
      // ignore body cancel errors
    }

    const headers = response.headers;
    const findings = [];

    const csp = headers.get('content-security-policy');
    findings.push({
      header: 'content-security-policy',
      status: csp ? 'pass' : 'fail',
      severity: 'high',
      value: csp || null,
      recommendation: csp ? 'CSP policy configured' : 'Set Content-Security-Policy to restrict script and resource origins'
    });

    const xcto = headers.get('x-content-type-options');
    const xctoOk = typeof xcto === 'string' && xcto.trim().toLowerCase() === 'nosniff';
    findings.push({
      header: 'x-content-type-options',
      status: xctoOk ? 'pass' : 'fail',
      severity: 'medium',
      value: xcto || null,
      recommendation: xctoOk ? 'MIME sniffing disabled' : 'Set X-Content-Type-Options: nosniff'
    });

    const xfo = headers.get('x-frame-options');
    const xfoOk = typeof xfo === 'string' && /^(deny|sameorigin)$/i.test(xfo.trim());
    findings.push({
      header: 'x-frame-options',
      status: xfoOk ? 'pass' : 'fail',
      severity: 'medium',
      value: xfo || null,
      recommendation: xfoOk ? 'Clickjacking protection configured' : 'Set X-Frame-Options: DENY or SAMEORIGIN'
    });

    const refPol = headers.get('referrer-policy');
    findings.push({
      header: 'referrer-policy',
      status: refPol ? 'pass' : 'fail',
      severity: 'low',
      value: refPol || null,
      recommendation: refPol ? 'Referrer policy configured' : 'Set Referrer-Policy: no-referrer or strict-origin-when-cross-origin'
    });

    const permPol = headers.get('permissions-policy');
    findings.push({
      header: 'permissions-policy',
      status: permPol ? 'pass' : 'fail',
      severity: 'low',
      value: permPol || null,
      recommendation: permPol ? 'Permissions policy configured' : 'Set Permissions-Policy to disable unused device APIs'
    });

    const serverHdr = headers.get('server');
    const serverClean = !serverHdr;
    findings.push({
      header: 'server',
      status: serverClean ? 'pass' : 'warn',
      severity: 'info',
      value: serverHdr || null,
      recommendation: serverClean ? 'Server banner omitted' : 'Omit or minimize Server header to reduce fingerprinting'
    });

    if (urlObj.protocol === 'http:') {
      findings.push({
        header: 'strict-transport-security',
        status: 'na',
        severity: 'info',
        value: null,
        recommendation: 'N/A (HTTP)'
      });
    } else {
      const hsts = headers.get('strict-transport-security');
      const hstsOk = typeof hsts === 'string' && /max-age=\d+/i.test(hsts);
      findings.push({
        header: 'strict-transport-security',
        status: hstsOk ? 'pass' : 'fail',
        severity: 'high',
        value: hsts || null,
        recommendation: hstsOk ? 'HSTS configured' : 'Set Strict-Transport-Security with max-age>=31536000'
      });
    }

    const scorable = findings.filter((f) => f.status !== 'na');
    const maxScore = scorable.length;
    const score = scorable.filter((f) => f.status === 'pass').length;

    return {
      url: urlObj.toString(),
      statusCode: response.status,
      score,
      maxScore,
      findings
    };
  }

  function inspectCrypto({ mode, input } = {}) {
    if (typeof input !== 'string') {
      throw httpError(400, 'VALIDATION_ERROR', 'input must be a string');
    }

    if (mode === 'password') {
      const length = input.length;
      let charsetSize = 0;
      if (/[a-z]/.test(input)) charsetSize += 26;
      if (/[A-Z]/.test(input)) charsetSize += 26;
      if (/[0-9]/.test(input)) charsetSize += 10;
      if (/[^a-zA-Z0-9\u0080-\uffff]/.test(input)) charsetSize += 32;
      if (/[\u0080-\uffff]/.test(input)) charsetSize += 64;

      const poolEntropyBits = length > 0 && charsetSize > 0
        ? Math.round(length * Math.log2(charsetSize) * 100) / 100
        : 0;
      const shannonEntropyBits = computeShannonBits(input);
      const entropyBits = Math.min(poolEntropyBits, Math.max(shannonEntropyBits, Math.round(poolEntropyBits * 0.75 * 100) / 100));

      let strengthGrade = 'weak';
      if (length >= 14 && entropyBits >= 75) strengthGrade = 'strong';
      else if (length >= 10 && entropyBits >= 50) strengthGrade = 'good';
      else if (length >= 8 && entropyBits >= 30) strengthGrade = 'fair';

      const sha256Full = crypto.createHash('sha256').update(input, 'utf8').digest('hex');
      return {
        mode: 'password',
        length,
        charsetSize,
        entropyBits,
        shannonEntropyBits,
        strengthGrade,
        sha256Preview: `${sha256Full.slice(0, 16)}...`
      };
    }

    if (mode === 'jwt') {
      const parts = input.trim().split('.');
      if (parts.length < 2 || parts.length > 3) {
        throw httpError(400, 'VALIDATION_ERROR', 'Invalid JWT format');
      }
      let header;
      let payload;
      try {
        header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
        payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      } catch {
        throw httpError(400, 'VALIDATION_ERROR', 'JWT header or payload is not valid base64url JSON');
      }

      const warnings = [];
      const alg = String(header?.alg || '').trim();
      if (!alg || alg.toLowerCase() === 'none') {
        warnings.push({
          code: 'JWT_ALG_NONE',
          severity: 'critical',
          message: 'JWT uses unsigned alg=none; signature verification can be bypassed'
        });
      }
      if (payload?.exp === undefined) {
        warnings.push({
          code: 'JWT_NO_EXP',
          severity: 'medium',
          message: 'JWT payload omits exp (expiration) claim'
        });
      } else if (typeof payload.exp === 'number' && payload.exp * 1000 < Date.now()) {
        warnings.push({
          code: 'JWT_EXPIRED',
          severity: 'high',
          message: 'JWT token is expired'
        });
      }
      if (!payload?.iss) {
        warnings.push({
          code: 'JWT_NO_ISS',
          severity: 'low',
          message: 'JWT payload omits iss (issuer) claim'
        });
      }
      if (!payload?.sub) {
        warnings.push({
          code: 'JWT_NO_SUB',
          severity: 'low',
          message: 'JWT payload omits sub (subject) claim'
        });
      }

      return {
        mode: 'jwt',
        header,
        payload,
        hasSignature: Boolean(parts[2]),
        warnings,
        riskLevel: warnings.some((w) => w.severity === 'critical')
          ? 'critical'
          : warnings.some((w) => w.severity === 'high')
            ? 'high'
            : warnings.length > 0
              ? 'medium'
              : 'low'
      };
    }

    if (mode === 'hash') {
      const sha256 = crypto.createHash('sha256').update(input, 'utf8').digest('hex');
      const sha512 = crypto.createHash('sha512').update(input, 'utf8').digest('hex');
      return {
        mode: 'hash',
        byteLength: Buffer.byteLength(input, 'utf8'),
        sha256,
        sha512
      };
    }

    throw httpError(400, 'VALIDATION_ERROR', `Unsupported inspectCrypto mode: ${mode}`);
  }

  function listReports() {
    const rows = db.prepare('SELECT * FROM security_reports ORDER BY created_at DESC').all();
    return rows.map((row) => ({
      id: row.id,
      target: row.target,
      summary: safeJsonParse(row.summary_json, {}),
      markdownReport: row.markdown_report,
      createdAt: row.created_at
    }));
  }

  function generateReport({ target = 'localhost', portScan = null, headerAudit = null, cryptoFindings = null } = {}) {
    const cleanTarget = String(target || 'localhost').trim();
    const createdAt = new Date().toISOString();
    const id = `sec-${crypto.randomUUID().slice(0, 8)}`;

    const recommendations = [];
    if (headerAudit?.findings) {
      for (const f of headerAudit.findings) {
        if (f.status === 'fail' || f.status === 'warn') {
          recommendations.push(`[${String(f.severity || 'info').toUpperCase()}] ${f.header}: ${f.recommendation}`);
        }
      }
    }
    if (cryptoFindings?.warnings) {
      for (const w of cryptoFindings.warnings) {
        recommendations.push(`[${String(w.severity || 'medium').toUpperCase()}] ${w.code}: ${w.message}`);
      }
    }

    let riskRating = 'low';
    if (
      cryptoFindings?.riskLevel === 'critical' ||
      headerAudit?.findings?.some((f) => f.status === 'fail' && f.severity === 'high')
    ) {
      riskRating = 'high';
    } else if (recommendations.length > 0) {
      riskRating = 'medium';
    }

    const summary = {
      target: cleanTarget,
      generatedAt: createdAt,
      riskRating,
      portScan,
      headerAudit,
      cryptoFindings,
      recommendations
    };

    const mdLines = [
      `# Jarvis Security Audit Report — ${cleanTarget}`,
      '',
      `- **Report ID**: \`${id}\``,
      `- **Generated At**: ${createdAt}`,
      `- **Risk Rating**: **${riskRating.toUpperCase()}**`,
      ''
    ];

    if (portScan) {
      mdLines.push('## Port Scan Summary', '');
      mdLines.push(`- Host: \`${portScan.host}\` (${portScan.scannedCount} ports scanned)`);
      const openList = (portScan.openPorts || []).map((p) => `${p.port} (${p.latencyMs}ms)`).join(', ') || 'None';
      mdLines.push(`- Open Ports: ${openList}`);
      mdLines.push('');
    }

    if (headerAudit) {
      mdLines.push('## HTTP Security Header Audit', '');
      mdLines.push(`- URL: \`${headerAudit.url}\` (HTTP ${headerAudit.statusCode})`);
      mdLines.push(`- Score: **${headerAudit.score}/${headerAudit.maxScore}**`);
      mdLines.push('');
      mdLines.push('| Header | Status | Severity | Recommendation |');
      mdLines.push('| :--- | :--- | :--- | :--- |');
      for (const f of headerAudit.findings || []) {
        mdLines.push(`| \`${f.header}\` | ${f.status} | ${f.severity} | ${f.recommendation} |`);
      }
      mdLines.push('');
    }

    if (cryptoFindings) {
      mdLines.push('## Cryptographic Inspection', '');
      mdLines.push('```json');
      mdLines.push(JSON.stringify(cryptoFindings, null, 2));
      mdLines.push('```');
      mdLines.push('');
    }

    if (recommendations.length > 0) {
      mdLines.push('## Recommendations', '');
      for (const rec of recommendations) {
        mdLines.push(`- ${rec}`);
      }
      mdLines.push('');
    }

    const markdownReport = mdLines.join('\n');

    db.prepare(`
      INSERT INTO security_reports (id, target, summary_json, markdown_report, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, cleanTarget, JSON.stringify(summary), markdownReport, createdAt);

    return {
      id,
      target: cleanTarget,
      summary,
      markdownReport,
      createdAt
    };
  }

  return {
    normalizeHost,
    isTargetAuthorized,
    listTargets,
    registerTarget,
    scanPorts,
    auditHeaders,
    inspectCrypto,
    listReports,
    generateReport
  };
}
