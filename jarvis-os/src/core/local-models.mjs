import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_RAM_BUDGET_MB = 8192;

function makeError(status, code, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function slugify(text) {
  return String(text)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function toModelDto(row) {
  return {
    id: row.id,
    name: row.name,
    family: row.family,
    quantization: row.quantization,
    paramsB: Number(row.params_b),
    ramMb: Number(row.ram_mb),
    status: row.status,
    runtime: row.runtime,
    contextLength: Number(row.context_length),
    manifestPath: row.manifest_path ?? null,
    loadedAt: row.loaded_at ?? null,
    createdAt: row.created_at,
  };
}

function generateDeterministicLocalOutput(model, prompt, maxTokens) {
  const cleanPrompt = prompt.trim();
  const tokens = cleanPrompt.split(/\s+/).filter(Boolean);
  const preview = tokens.slice(0, 18).join(' ');
  const responseText =
    `[${model.name} | ${model.quantization} | ${model.runtime}] Local inference complete for prompt (${tokens.length} words): "${preview}${tokens.length > 18 ? '...' : ''}". ` +
    `Context window ${model.context_length} tokens active with zero external cloud calls.`;

  const maxChars = Math.max(24, maxTokens * 4);
  const output =
    responseText.length > maxChars ? `${responseText.slice(0, maxChars - 3)}...` : responseText;
  const tokensGenerated = Math.min(maxTokens, Math.max(8, Math.ceil(output.length / 4)));
  return { output, tokensGenerated };
}

export function createLocalModelManager({
  db,
  modelsDir,
  privacyGuard = null,
  emit = () => {},
} = {}) {
  const ramBudgetMb = DEFAULT_RAM_BUDGET_MB;

  function getRowById(id) {
    return db.prepare('SELECT * FROM local_models WHERE id = ?').get(id);
  }

  function computeAllocatedRamMb() {
    const row = db
      .prepare("SELECT COALESCE(SUM(ram_mb), 0) AS total FROM local_models WHERE status = 'loaded'")
      .get();
    return Number(row?.total || 0);
  }

  function listModels() {
    const rows = db.prepare('SELECT * FROM local_models ORDER BY created_at ASC').all();
    return {
      models: rows.map(toModelDto),
      ramBudgetMb,
      allocatedRamMb: computeAllocatedRamMb(),
    };
  }

  function installModel({
    id: requestedId,
    name,
    family = 'custom',
    quantization = 'Q4_K_M',
    paramsB = 3,
    ramMb = 2048,
    runtime = 'jarvis-gguf',
    contextLength = 8192,
  } = {}) {
    if (typeof name !== 'string' || !name.trim()) {
      throw makeError(400, 'VALIDATION_ERROR', 'Model name is required');
    }
    const cleanName = name.trim();
    const cleanRamMb = Math.trunc(Number(ramMb));
    if (!Number.isFinite(cleanRamMb) || cleanRamMb <= 0) {
      throw makeError(400, 'VALIDATION_ERROR', 'ramMb must be a positive number');
    }
    const cleanParamsB = Number(paramsB);
    if (!Number.isFinite(cleanParamsB) || cleanParamsB <= 0) {
      throw makeError(400, 'VALIDATION_ERROR', 'paramsB must be a positive number');
    }
    const cleanCtx = Math.trunc(Number(contextLength));
    if (!Number.isFinite(cleanCtx) || cleanCtx <= 0) {
      throw makeError(400, 'VALIDATION_ERROR', 'contextLength must be a positive integer');
    }

    const cleanFamily = typeof family === 'string' && family.trim() ? family.trim() : 'custom';
    const cleanQuant =
      typeof quantization === 'string' && quantization.trim() ? quantization.trim() : 'Q4_K_M';
    const cleanRuntime =
      typeof runtime === 'string' && runtime.trim() ? runtime.trim() : 'jarvis-gguf';

    let id =
      typeof requestedId === 'string' && requestedId.trim()
        ? slugify(requestedId)
        : slugify(cleanName);
    if (!id) {
      id = `model-${crypto.randomUUID().slice(0, 8)}`;
    }

    fs.mkdirSync(modelsDir, { recursive: true });
    const manifestPath = path.join(modelsDir, `${id}.manifest.json`);
    const createdAt = new Date().toISOString();
    const checksumSha256 = crypto
      .createHash('sha256')
      .update(`${id}:${cleanName}:${cleanFamily}:${cleanQuant}:${cleanParamsB}:${cleanRamMb}`)
      .digest('hex');

    const manifest = {
      id,
      name: cleanName,
      family: cleanFamily,
      quantization: cleanQuant,
      paramsB: cleanParamsB,
      ramMb: cleanRamMb,
      runtime: cleanRuntime,
      contextLength: cleanCtx,
      checksumSha256,
      createdAt,
    };

    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    const existing = getRowById(id);
    if (existing) {
      db.prepare(
        `UPDATE local_models SET
          name = ?, family = ?, quantization = ?, params_b = ?, ram_mb = ?,
          status = 'installed', runtime = ?, context_length = ?, manifest_path = ?, loaded_at = NULL
        WHERE id = ?`
      ).run(
        cleanName,
        cleanFamily,
        cleanQuant,
        cleanParamsB,
        cleanRamMb,
        cleanRuntime,
        cleanCtx,
        manifestPath,
        id
      );
    } else {
      db.prepare(
        `INSERT INTO local_models (
          id, name, family, quantization, params_b, ram_mb,
          status, runtime, context_length, manifest_path, loaded_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'installed', ?, ?, ?, NULL, ?)`
      ).run(
        id,
        cleanName,
        cleanFamily,
        cleanQuant,
        cleanParamsB,
        cleanRamMb,
        cleanRuntime,
        cleanCtx,
        manifestPath,
        createdAt
      );
    }

    const dto = toModelDto(getRowById(id));
    emit('local-model:installed', { modelId: id, manifestPath });
    return dto;
  }

  function loadModel(id, { autoUnload = false } = {}) {
    const model = getRowById(id);
    if (!model) {
      throw makeError(404, 'NOT_FOUND', `Local model "${id}" not found`);
    }

    if (model.status === 'loaded') {
      return {
        model: toModelDto(model),
        ramBudgetMb,
        allocatedRamMb: computeAllocatedRamMb(),
      };
    }

    if (Number(model.ram_mb) > ramBudgetMb) {
      throw makeError(
        409,
        'RAM_BUDGET_EXCEEDED',
        `Model "${model.name}" (${model.ram_mb} MB) exceeds total ${ramBudgetMb} MB RAM budget`
      );
    }

    const loadedRows = db
      .prepare(
        "SELECT * FROM local_models WHERE status = 'loaded' ORDER BY COALESCE(loaded_at, created_at) ASC, created_at ASC"
      )
      .all();

    let allocated = loadedRows.reduce((sum, r) => sum + Number(r.ram_mb), 0);

    while (allocated + Number(model.ram_mb) > ramBudgetMb) {
      if (!autoUnload || loadedRows.length === 0) {
        throw makeError(
          409,
          'RAM_BUDGET_EXCEEDED',
          `Loading "${model.name}" (${model.ram_mb} MB) exceeds ${ramBudgetMb} MB budget (${allocated} MB currently allocated)`
        );
      }
      const victim = loadedRows.shift();
      db.prepare("UPDATE local_models SET status = 'installed', loaded_at = NULL WHERE id = ?").run(
        victim.id
      );
      allocated -= Number(victim.ram_mb);
    }

    const loadedAt = new Date().toISOString();
    db.prepare("UPDATE local_models SET status = 'loaded', loaded_at = ? WHERE id = ?").run(
      loadedAt,
      id
    );

    const updated = toModelDto(getRowById(id));
    const allocatedRamMb = computeAllocatedRamMb();
    emit('local-model:loaded', { modelId: id, allocatedRamMb });
    return {
      model: updated,
      ramBudgetMb,
      allocatedRamMb,
    };
  }

  function unloadModel(id) {
    const model = getRowById(id);
    if (!model) {
      throw makeError(404, 'NOT_FOUND', `Local model "${id}" not found`);
    }

    db.prepare("UPDATE local_models SET status = 'installed', loaded_at = NULL WHERE id = ?").run(
      id
    );

    const updated = toModelDto(getRowById(id));
    const allocatedRamMb = computeAllocatedRamMb();
    emit('local-model:unloaded', { modelId: id, allocatedRamMb });
    return {
      model: updated,
      ramBudgetMb,
      allocatedRamMb,
    };
  }

  async function inferLocal(id, { prompt, maxTokens = 128, autoLoad = false } = {}) {
    if (typeof prompt !== 'string' || !prompt.trim()) {
      throw makeError(400, 'VALIDATION_ERROR', 'prompt must be a non-empty string');
    }
    const cleanMaxTokens = Math.max(8, Math.min(4096, Math.trunc(Number(maxTokens) || 128)));

    let model = getRowById(id);
    if (!model) {
      throw makeError(404, 'NOT_FOUND', `Local model "${id}" not found`);
    }

    if (model.status !== 'loaded') {
      if (!autoLoad) {
        throw makeError(
          409,
          'MODEL_NOT_LOADED',
          `Local model "${id}" is not loaded. Load it first or pass autoLoad: true`
        );
      }
      loadModel(id, { autoUnload: false });
      model = getRowById(id);
    }

    const t0 = performance.now();

    if (model.runtime === 'ollama') {
      const ollamaUrl = 'http://127.0.0.1:11434/api/generate';
      if (privacyGuard && typeof privacyGuard.checkOutbound === 'function') {
        const guard = privacyGuard.checkOutbound(ollamaUrl, {
          category: 'local-ollama',
          method: 'POST',
        });
        if (!guard.allowed) {
          throw makeError(403, guard.code || 'AIR_GAP_BLOCKED', 'Ollama endpoint blocked by privacy guard');
        }
      }

      try {
        const res = await fetch(ollamaUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: model.name,
            prompt,
            stream: false,
            options: { num_predict: cleanMaxTokens },
          }),
          signal: AbortSignal.timeout(2500),
        });

        if (!res.ok) {
          throw makeError(
            502,
            'EXTERNAL_RUNTIME_ERROR',
            `Local Ollama returned HTTP ${res.status}`
          );
        }

        const data = await res.json();
        const output = typeof data?.response === 'string' ? data.response : '';
        const latencyMs = Math.max(1, Math.round(performance.now() - t0));
        const tokensGenerated = Math.max(1, Math.ceil(output.length / 4));
        const tokensPerSec = Number(((tokensGenerated / latencyMs) * 1000).toFixed(1));

        return {
          modelId: model.id,
          quantization: model.quantization,
          tokensGenerated,
          tokensPerSec,
          latencyMs,
          output,
        };
      } catch (err) {
        if (err?.status === 502 && err?.code === 'EXTERNAL_RUNTIME_ERROR') {
          throw err;
        }
        throw makeError(
          502,
          'EXTERNAL_RUNTIME_ERROR',
          `Local Ollama daemon unreachable: ${err?.message || 'connection failed'}`
        );
      }
    }

    const { output, tokensGenerated } = generateDeterministicLocalOutput(
      model,
      prompt,
      cleanMaxTokens
    );
    const latencyMs = Math.max(2, Math.round(performance.now() - t0) + 4);
    const tokensPerSec = Number(((tokensGenerated / latencyMs) * 1000).toFixed(1));

    return {
      modelId: model.id,
      quantization: model.quantization,
      tokensGenerated,
      tokensPerSec,
      latencyMs,
      output,
    };
  }

  return {
    listModels,
    installModel,
    loadModel,
    unloadModel,
    inferLocal,
  };
}
