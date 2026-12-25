import crypto from 'node:crypto';
import { redactSensitiveText } from './permission-vault.mjs';

export const AI_PROVIDER_KINDS = Object.freeze([
  'local-builtin',
  'ollama',
  'openai-compat',
  'sarvam',
  'krutrim',
  'bhashini',
  'gemini',
  'custom',
]);

const VALID_KINDS = new Set(AI_PROVIDER_KINDS);
const VALID_TIERS = new Set(['free', 'low-cost', 'paid', 'local', 'custom']);
const VALID_REGIONS = new Set(['IN', 'GLOBAL', 'LOCAL']);
const VALID_STRATEGIES = new Set([
  'priority',
  'lowest-cost',
  'lowest-latency',
  'indian-sovereign',
  'local-first',
]);

const CIRCUIT_OPEN_DURATION_MS = 30_000;
const CIRCUIT_FAILURE_THRESHOLD = 3;

function makeError(status, code, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function normalizeSecretKey(secretKey) {
  if (Buffer.isBuffer(secretKey) && secretKey.length === 32) {
    return secretKey;
  }
  if (secretKey instanceof Uint8Array && secretKey.length === 32) {
    return Buffer.from(secretKey);
  }
  if (typeof secretKey === 'string' && secretKey.length > 0) {
    if (/^[0-9a-fA-F]{64}$/.test(secretKey)) {
      return Buffer.from(secretKey, 'hex');
    }
    return crypto.createHash('sha256').update(secretKey, 'utf8').digest();
  }
  throw new Error('createAiRouter requires a 32-byte secretKey');
}

function encryptSecret(keyBuf, plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
}

function decryptSecret(keyBuf, encoded) {
  if (!encoded || typeof encoded !== 'string') return null;
  const parts = encoded.split(':');
  if (parts.length !== 3) return null;
  const [ivHex, tagHex, ctHex] = parts;
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(ctHex, 'hex')),
    decipher.final(),
  ]);
  return plain.toString('utf8');
}

function maskApiKey(plaintext) {
  if (!plaintext || typeof plaintext !== 'string') return '***';
  if (plaintext.length <= 8) return '***';
  return `${plaintext.slice(0, 2)}***${plaintext.slice(-3)}`;
}

function isLoopbackHost(urlString) {
  try {
    const parsed = new URL(urlString);
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

function validateHttpUrl(rawUrl, fieldName = 'baseUrl') {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw makeError(400, 'VALIDATION_ERROR', `${fieldName} must be a non-empty URL`);
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw makeError(400, 'VALIDATION_ERROR', `${fieldName} is not a valid URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw makeError(400, 'VALIDATION_ERROR', `${fieldName} must use http or https protocol`);
  }
  return parsed.toString();
}

function normalizeFlag(val, defaultVal = 1) {
  if (val === undefined || val === null) return defaultVal;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number') return val ? 1 : 0;
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    if (lower === 'false' || lower === '0' || lower === '') return 0;
    return 1;
  }
  return val ? 1 : 0;
}

function defaultTierForKind(kind) {
  if (kind === 'local-builtin' || kind === 'ollama') return 'local';
  if (kind === 'sarvam' || kind === 'krutrim') return 'low-cost';
  if (kind === 'bhashini') return 'free';
  return 'custom';
}

function defaultRegionForKind(kind, tier) {
  if (tier === 'local' || kind === 'local-builtin' || kind === 'ollama') return 'LOCAL';
  if (kind === 'sarvam' || kind === 'krutrim' || kind === 'bhashini') return 'IN';
  return 'GLOBAL';
}

function buildLocalBuiltinResponse(prompt, maxTokens) {
  const cleanPrompt = prompt.trim();
  const lower = cleanPrompt.toLowerCase();
  let reply;

  if (lower.includes('status') || lower.includes('health') || lower.includes('ready')) {
    reply =
      'Jarvis Local Core v1 online. Direct-process runtime active with zero external telemetry and local privacy guard enforced.';
  } else if (lower.includes('security') || lower.includes('audit') || lower.includes('scan')) {
    reply =
      'Local security advisory: enforce strict CSP without unsafe-inline, verify authorized target scope before active probing, and keep secrets encrypted at rest.';
  } else if (lower.includes('code') || lower.includes('test') || lower.includes('function')) {
    reply =
      `Jarvis Local Core recommendation for "${cleanPrompt.slice(0, 80)}": isolate side effects, validate inputs explicitly, and cover edge cases with deterministic unit tests.`;
  } else {
    reply =
      `[Jarvis Local Core] Processed request locally (${cleanPrompt.length} chars): "${cleanPrompt.slice(0, 140)}"`;
  }

  const maxChars = Math.max(32, Number(maxTokens || 256) * 4);
  return reply.length > maxChars ? `${reply.slice(0, maxChars - 3)}...` : reply;
}

function buildProviderRequest(row, prompt, maxTokens) {
  const cleanBase = row.base_url.replace(/\/+$/, '');
  const kind = row.kind;

  if (kind === 'ollama') {
    const isDirect = /\/(api\/generate|api\/chat|chat\/completions)$/i.test(cleanBase);
    const endpoint = isDirect ? cleanBase : `${cleanBase}/api/generate`;
    const isChat = /\/(api\/chat|chat\/completions)$/i.test(endpoint);
    const payload = isChat
      ? {
          model: row.model,
          messages: [{ role: 'user', content: prompt }],
          stream: false,
        }
      : {
          model: row.model,
          prompt,
          stream: false,
        };
    return { endpoint, payload };
  }

  if (kind === 'bhashini') {
    return {
      endpoint: row.base_url,
      payload: {
        pipelineTasks: [{ taskType: 'translation' }],
        inputData: { input: [{ source: prompt }] },
      },
    };
  }

  if (kind === 'gemini' && /:generateContent$/i.test(cleanBase)) {
    return {
      endpoint: row.base_url,
      payload: {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: maxTokens },
      },
    };
  }

  const isDirect = /\/(chat\/completions|generate|pipeline)$/i.test(cleanBase);
  const endpoint = isDirect ? cleanBase : `${cleanBase}/chat/completions`;
  return {
    endpoint,
    payload: {
      model: row.model,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: maxTokens,
    },
  };
}

function extractResponseContent(data, rawText) {
  if (data && typeof data === 'object') {
    if (typeof data?.choices?.[0]?.message?.content === 'string') {
      return data.choices[0].message.content;
    }
    if (typeof data?.choices?.[0]?.text === 'string') {
      return data.choices[0].text;
    }
    if (typeof data?.response === 'string') {
      return data.response;
    }
    if (typeof data?.output === 'string') {
      return data.output;
    }
    if (typeof data?.text === 'string') {
      return data.text;
    }
    if (typeof data?.reply === 'string') {
      return data.reply;
    }
    if (typeof data?.candidates?.[0]?.content?.parts?.[0]?.text === 'string') {
      return data.candidates[0].content.parts[0].text;
    }
    if (typeof data?.pipelineResponse?.[0]?.output?.[0]?.target === 'string') {
      return data.pipelineResponse[0].output[0].target;
    }
  }
  return typeof rawText === 'string' ? rawText : '';
}

export function createAiRouter({ db, secretKey, privacyGuard = null, emit = () => {} }) {
  const keyBuf = normalizeSecretKey(secretKey);

  function toProviderDto(row) {
    let apiKeyMasked = null;
    const hasApiKey = Boolean(row.api_key_enc);
    if (hasApiKey) {
      try {
        const plain = decryptSecret(keyBuf, row.api_key_enc);
        apiKeyMasked = maskApiKey(plain);
      } catch {
        apiKeyMasked = '***';
      }
    }

    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      tier: row.tier,
      region: row.region,
      baseUrl: row.base_url,
      model: row.model,
      hasApiKey,
      apiKeyMasked,
      costPer1k: Number(row.cost_per_1k),
      priority: Number(row.priority),
      enabled: Boolean(row.enabled),
      healthStatus: row.health_status,
      lastLatencyMs: row.last_latency_ms === null ? null : Number(row.last_latency_ms),
      failureCount: Number(row.failure_count),
      circuitOpenUntil: row.circuit_open_until ?? null,
      isBuiltin: Boolean(row.is_builtin),
      createdAt: row.created_at,
    };
  }

  function getRowById(id) {
    return db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(id);
  }

  function listProviders() {
    const rows = db
      .prepare('SELECT * FROM ai_providers ORDER BY priority ASC, created_at ASC')
      .all();
    return rows.map(toProviderDto);
  }

  function addProvider(input = {}) {
    if (!input || typeof input !== 'object') {
      throw makeError(400, 'VALIDATION_ERROR', 'Provider payload must be an object');
    }

    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) {
      throw makeError(400, 'VALIDATION_ERROR', 'Provider name is required');
    }

    const kind = input.kind ? String(input.kind).trim() : 'custom';
    if (!VALID_KINDS.has(kind)) {
      throw makeError(400, 'VALIDATION_ERROR', `Invalid provider kind: ${kind}`);
    }

    const model = typeof input.model === 'string' ? input.model.trim() : '';
    if (!model) {
      throw makeError(400, 'VALIDATION_ERROR', 'Provider model is required');
    }

    const baseUrl =
      kind === 'local-builtin' && !input.baseUrl
        ? 'http://127.0.0.1/local-jarvis-core'
        : validateHttpUrl(input.baseUrl, 'baseUrl');

    const tier = input.tier ? String(input.tier).trim() : defaultTierForKind(kind);
    if (!VALID_TIERS.has(tier)) {
      throw makeError(400, 'VALIDATION_ERROR', `Invalid provider tier: ${tier}`);
    }

    const region = input.region ? String(input.region).trim().toUpperCase() : defaultRegionForKind(kind, tier);
    if (!VALID_REGIONS.has(region)) {
      throw makeError(400, 'VALIDATION_ERROR', `Invalid provider region: ${region}`);
    }

    const costPer1k =
      input.costPer1k === undefined || input.costPer1k === null ? 0 : Number(input.costPer1k);
    if (!Number.isFinite(costPer1k) || costPer1k < 0) {
      throw makeError(400, 'VALIDATION_ERROR', 'costPer1k must be a non-negative number');
    }

    const priority =
      input.priority === undefined || input.priority === null ? 50 : Math.trunc(Number(input.priority));
    if (!Number.isFinite(priority)) {
      throw makeError(400, 'VALIDATION_ERROR', 'priority must be a finite integer');
    }

    const enabled = normalizeFlag(input.enabled, 1);

    let apiKeyEnc = null;
    if (input.apiKey !== undefined && input.apiKey !== null && input.apiKey !== '') {
      if (typeof input.apiKey !== 'string') {
        throw makeError(400, 'VALIDATION_ERROR', 'apiKey must be a string');
      }
      apiKeyEnc = encryptSecret(keyBuf, input.apiKey);
    }

    let id =
      typeof input.id === 'string' && input.id.trim()
        ? input.id
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9-_]+/g, '-')
            .replace(/^-+|-+$/g, '')
        : `prov-${crypto.randomUUID().slice(0, 8)}`;

    if (!id) {
      id = `prov-${crypto.randomUUID().slice(0, 8)}`;
    }

    if (getRowById(id)) {
      throw makeError(409, 'CONFLICT', `Provider with id "${id}" already exists`);
    }

    const createdAt = new Date().toISOString();
    db.prepare(
      `INSERT INTO ai_providers (
        id, name, kind, tier, region, base_url, model, api_key_enc,
        cost_per_1k, priority, enabled, health_status, last_latency_ms,
        failure_count, circuit_open_until, is_builtin, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', NULL, 0, NULL, 0, ?)`
    ).run(id, name, kind, tier, region, baseUrl, model, apiKeyEnc, costPer1k, priority, enabled, createdAt);

    return toProviderDto(getRowById(id));
  }

  function updateProvider(id, patch = {}) {
    const existing = getRowById(id);
    if (!existing) {
      throw makeError(404, 'NOT_FOUND', `Provider "${id}" not found`);
    }
    if (!patch || typeof patch !== 'object') {
      throw makeError(400, 'VALIDATION_ERROR', 'Update patch must be an object');
    }

    let name = existing.name;
    if (patch.name !== undefined) {
      if (typeof patch.name !== 'string' || !patch.name.trim()) {
        throw makeError(400, 'VALIDATION_ERROR', 'Provider name cannot be empty');
      }
      name = patch.name.trim();
    }

    let kind = existing.kind;
    if (patch.kind !== undefined) {
      const k = String(patch.kind).trim();
      if (!VALID_KINDS.has(k)) {
        throw makeError(400, 'VALIDATION_ERROR', `Invalid provider kind: ${k}`);
      }
      kind = k;
    }

    let tier = existing.tier;
    if (patch.tier !== undefined) {
      const t = String(patch.tier).trim();
      if (!VALID_TIERS.has(t)) {
        throw makeError(400, 'VALIDATION_ERROR', `Invalid provider tier: ${t}`);
      }
      tier = t;
    }

    let region = existing.region;
    if (patch.region !== undefined) {
      const r = String(patch.region).trim().toUpperCase();
      if (!VALID_REGIONS.has(r)) {
        throw makeError(400, 'VALIDATION_ERROR', `Invalid provider region: ${r}`);
      }
      region = r;
    }

    let baseUrl = existing.base_url;
    let shouldResetCircuit = false;
    if (patch.baseUrl !== undefined) {
      baseUrl = validateHttpUrl(patch.baseUrl, 'baseUrl');
      shouldResetCircuit = true;
    }

    let model = existing.model;
    if (patch.model !== undefined) {
      if (typeof patch.model !== 'string' || !patch.model.trim()) {
        throw makeError(400, 'VALIDATION_ERROR', 'Provider model cannot be empty');
      }
      model = patch.model.trim();
    }

    let apiKeyEnc = existing.api_key_enc;
    if (patch.apiKey !== undefined) {
      if (patch.apiKey === null || patch.apiKey === '') {
        apiKeyEnc = null;
      } else if (typeof patch.apiKey === 'string') {
        apiKeyEnc = encryptSecret(keyBuf, patch.apiKey);
      } else {
        throw makeError(400, 'VALIDATION_ERROR', 'apiKey must be a string or null');
      }
      shouldResetCircuit = true;
    }

    let costPer1k = existing.cost_per_1k;
    if (patch.costPer1k !== undefined) {
      const c = Number(patch.costPer1k);
      if (!Number.isFinite(c) || c < 0) {
        throw makeError(400, 'VALIDATION_ERROR', 'costPer1k must be a non-negative number');
      }
      costPer1k = c;
    }

    let priority = existing.priority;
    if (patch.priority !== undefined) {
      const p = Math.trunc(Number(patch.priority));
      if (!Number.isFinite(p)) {
        throw makeError(400, 'VALIDATION_ERROR', 'priority must be a finite integer');
      }
      priority = p;
    }

    let enabled = existing.enabled;
    if (patch.enabled !== undefined) {
      enabled = normalizeFlag(patch.enabled, existing.enabled);
      shouldResetCircuit = true;
    }

    if (patch.resetCircuit === true) {
      shouldResetCircuit = true;
    }

    const failureCount = shouldResetCircuit ? 0 : existing.failure_count;
    const circuitOpenUntil = shouldResetCircuit ? null : existing.circuit_open_until;
    const healthStatus = shouldResetCircuit ? 'ready' : existing.health_status;

    db.prepare(
      `UPDATE ai_providers SET
        name = ?, kind = ?, tier = ?, region = ?, base_url = ?, model = ?,
        api_key_enc = ?, cost_per_1k = ?, priority = ?, enabled = ?,
        health_status = ?, failure_count = ?, circuit_open_until = ?
      WHERE id = ?`
    ).run(
      name,
      kind,
      tier,
      region,
      baseUrl,
      model,
      apiKeyEnc,
      costPer1k,
      priority,
      enabled,
      healthStatus,
      failureCount,
      circuitOpenUntil,
      id
    );

    return toProviderDto(getRowById(id));
  }

  function deleteProvider(id) {
    const existing = getRowById(id);
    if (!existing) {
      throw makeError(404, 'NOT_FOUND', `Provider "${id}" not found`);
    }
    if (existing.is_builtin === 1) {
      throw makeError(400, 'BUILTIN_PROTECTED', 'Built-in AI providers cannot be deleted');
    }
    db.prepare('DELETE FROM ai_providers WHERE id = ?').run(id);
    return { deleted: true, id };
  }

  function isCircuitOpen(row, nowMs) {
    if (!row.circuit_open_until) return false;
    const untilMs = Date.parse(row.circuit_open_until);
    return Number.isFinite(untilMs) && nowMs < untilMs;
  }

  function isUnkeyedBuiltinCloud(row) {
    return (
      row.is_builtin === 1 &&
      !row.api_key_enc &&
      row.kind !== 'local-builtin' &&
      !isLoopbackHost(row.base_url)
    );
  }

  function sortCandidates(rows, strategy) {
    const isLocalRow = (r) =>
      r.tier === 'local' || r.kind === 'local-builtin' || r.kind === 'ollama';

    return [...rows].sort((a, b) => {
      if (strategy === 'lowest-cost') {
        const diff = Number(a.cost_per_1k) - Number(b.cost_per_1k);
        if (diff !== 0) return diff;
      } else if (strategy === 'lowest-latency') {
        const la = a.last_latency_ms === null ? 500 : Number(a.last_latency_ms);
        const lb = b.last_latency_ms === null ? 500 : Number(b.last_latency_ms);
        if (la !== lb) return la - lb;
      } else if (strategy === 'indian-sovereign') {
        const ra = a.region === 'IN' ? 0 : 1;
        const rb = b.region === 'IN' ? 0 : 1;
        if (ra !== rb) return ra - rb;
      } else if (strategy === 'local-first') {
        const la = isLocalRow(a) ? 0 : 1;
        const lb = isLocalRow(b) ? 0 : 1;
        if (la !== lb) return la - lb;
      }
      return Number(a.priority) - Number(b.priority);
    });
  }

  function recordFailure(row, latencyMs) {
    const openUntil = new Date(Date.now() + CIRCUIT_OPEN_DURATION_MS).toISOString();
    db.prepare(
      `UPDATE ai_providers
       SET failure_count = failure_count + 1,
           last_latency_ms = ?,
           health_status = CASE WHEN failure_count + 1 >= ? THEN 'open' ELSE 'degraded' END,
           circuit_open_until = CASE WHEN failure_count + 1 >= ? THEN ? ELSE circuit_open_until END
       WHERE id = ?`
    ).run(
      latencyMs,
      CIRCUIT_FAILURE_THRESHOLD,
      CIRCUIT_FAILURE_THRESHOLD,
      openUntil,
      row.id
    );
  }

  function recordSuccess(row, latencyMs) {
    db.prepare(
      `UPDATE ai_providers
       SET failure_count = 0, health_status = 'healthy', circuit_open_until = NULL, last_latency_ms = ?
       WHERE id = ?`
    ).run(latencyMs, row.id);
  }

  async function routeAndComplete({
    prompt,
    strategy = 'priority',
    preferredProviderId = null,
    maxTokens = 256,
    timeoutMs = 4000,
  } = {}) {
    if (typeof prompt !== 'string' || !prompt.trim()) {
      throw makeError(400, 'VALIDATION_ERROR', 'prompt must be a non-empty string');
    }
    const { redacted: sanitizedPrompt, redactions } = redactSensitiveText(prompt);
    prompt = sanitizedPrompt;
    const cleanStrategy = strategy ? String(strategy).trim() : 'priority';
    if (!VALID_STRATEGIES.has(cleanStrategy)) {
      throw makeError(400, 'VALIDATION_ERROR', `Invalid routing strategy: ${cleanStrategy}`);
    }

    const cleanMaxTokens = Math.max(16, Math.min(4096, Math.trunc(Number(maxTokens) || 256)));
    const cleanTimeoutMs = Math.max(100, Math.min(30000, Math.trunc(Number(timeoutMs) || 4000)));
    const prefId =
      typeof preferredProviderId === 'string' && preferredProviderId.trim()
        ? preferredProviderId.trim()
        : null;

    const allRows = db.prepare('SELECT * FROM ai_providers').all();
    const nowMs = Date.now();

    const regularCandidates = sortCandidates(
      allRows.filter(
        (row) =>
          row.enabled === 1 && !isCircuitOpen(row, nowMs) && !isUnkeyedBuiltinCloud(row)
      ),
      cleanStrategy
    );

    const candidates = [];
    if (prefId) {
      const prefRow = allRows.find((r) => r.id === prefId);
      if (!prefRow) {
        throw makeError(404, 'NOT_FOUND', `Preferred provider "${prefId}" not found`);
      }
      if (!isCircuitOpen(prefRow, nowMs)) {
        candidates.push(prefRow);
      }
      for (const row of regularCandidates) {
        if (row.id !== prefId) candidates.push(row);
      }
    } else {
      candidates.push(...regularCandidates);
    }

    const routeStart = performance.now();
    const attempts = [];

    if (candidates.length === 0) {
      throw makeError(502, 'AI_ROUTING_FAILED', 'No eligible AI providers available', {
        attempts,
      });
    }

    for (const row of candidates) {
      const t0 = performance.now();

      if (row.kind === 'local-builtin') {
        const content = buildLocalBuiltinResponse(prompt, cleanMaxTokens);
        const latencyMs = Math.max(1, Math.round(performance.now() - t0));
        recordSuccess(row, latencyMs);
        attempts.push({
          providerId: row.id,
          name: row.name,
          ok: true,
          status: 200,
          latencyMs,
        });
        return {
          ok: true,
          selectedProviderId: row.id,
          providerName: row.name,
          model: row.model,
          strategy: cleanStrategy,
          fallbackUsed: attempts.length > 1,
          content,
          attempts,
          totalLatencyMs: Math.max(1, Math.round(performance.now() - routeStart)),
        };
      }

      let auditId = null;
      if (privacyGuard && typeof privacyGuard.checkOutbound === 'function') {
        const guard = privacyGuard.checkOutbound(row.base_url, {
          category: 'ai-provider',
          method: 'POST',
        });
        auditId = guard.auditId ?? null;
        if (!guard.allowed) {
          const latencyMs = Math.max(1, Math.round(performance.now() - t0));
          attempts.push({
            providerId: row.id,
            name: row.name,
            ok: false,
            status: 403,
            error: guard.code || 'AIR_GAP_BLOCKED',
            latencyMs,
          });
          continue;
        }
      }

      const { endpoint, payload } = buildProviderRequest(row, prompt, cleanMaxTokens);
      const bodyStr = JSON.stringify(payload);
      const headers = { 'Content-Type': 'application/json' };

      if (row.api_key_enc) {
        try {
          const plainKey = decryptSecret(keyBuf, row.api_key_enc);
          if (plainKey) {
            headers.Authorization = `Bearer ${plainKey}`;
          }
        } catch {
          // If decryption fails, proceed without Authorization header
        }
      }

      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: bodyStr,
          signal: AbortSignal.timeout(cleanTimeoutMs),
        });

        const latencyMs = Math.max(1, Math.round(performance.now() - t0));

        if (privacyGuard && typeof privacyGuard.recordOutboundResult === 'function') {
          try {
            privacyGuard.recordOutboundResult({
              auditId,
              category: 'ai-provider',
              destination: endpoint,
              method: 'POST',
              allowed: 1,
              statusCode: response.status,
              bytesOut: Buffer.byteLength(bodyStr, 'utf8'),
            });
          } catch {
            // Non-fatal audit logging failure
          }
        }

        const rawText = await response.text();
        let parsedJson = null;
        try {
          parsedJson = rawText ? JSON.parse(rawText) : null;
        } catch {
          parsedJson = null;
        }

        if (!response.ok) {
          recordFailure(row, latencyMs);
          attempts.push({
            providerId: row.id,
            name: row.name,
            ok: false,
            status: response.status,
            error: `HTTP_${response.status}`,
            latencyMs,
          });
          emit('ai:fallback', {
            providerId: row.id,
            status: response.status,
            latencyMs,
          });
          continue;
        }

        const content = extractResponseContent(parsedJson, rawText);
        recordSuccess(row, latencyMs);
        attempts.push({
          providerId: row.id,
          name: row.name,
          ok: true,
          status: response.status,
          latencyMs,
        });

        return {
          ok: true,
          selectedProviderId: row.id,
          providerName: row.name,
          model: row.model,
          strategy: cleanStrategy,
          fallbackUsed: attempts.length > 1,
          content,
          attempts,
          totalLatencyMs: Math.max(1, Math.round(performance.now() - routeStart)),
        };
      } catch (err) {
        const latencyMs = Math.max(1, Math.round(performance.now() - t0));
        recordFailure(row, latencyMs);
        const errorCode =
          err?.name === 'TimeoutError' || err?.name === 'AbortError'
            ? 'TIMEOUT'
            : err?.message || 'NETWORK_ERROR';
        if (auditId && privacyGuard && typeof privacyGuard.recordOutboundResult === 'function') {
          try {
            privacyGuard.recordOutboundResult({
              auditId,
              category: 'ai-provider',
              destination: endpoint,
              method: 'POST',
              allowed: 1,
              statusCode: null,
              bytesOut: 0,
              reason: errorCode,
            });
          } catch {
            // Non-fatal audit logging failure
          }
        }
        attempts.push({
          providerId: row.id,
          name: row.name,
          ok: false,
          status: 0,
          error: errorCode,
          latencyMs,
        });
        emit('ai:fallback', {
          providerId: row.id,
          status: 0,
          error: errorCode,
          latencyMs,
        });
      }
    }

    throw makeError(502, 'AI_ROUTING_FAILED', 'All candidate providers failed', { attempts });
  }

  return {
    listProviders,
    addProvider,
    updateProvider,
    deleteProvider,
    routeAndComplete,
  };
}
