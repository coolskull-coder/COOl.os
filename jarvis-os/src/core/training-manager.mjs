import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_VOCAB_SIZE = 512;

function makeError(status, code, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function tokenizeText(text) {
  if (typeof text !== 'string' || !text) return [];
  return text.toLowerCase().match(/[a-z0-9_'-]+|[.,!?;:()[\]{}]/g) || [];
}

function extractSampleText(sample) {
  if (!sample || typeof sample !== 'object') return '';
  if (Array.isArray(sample.messages)) {
    return sample.messages
      .map((m) => (m && typeof m.content === 'string' ? m.content : ''))
      .filter(Boolean)
      .join(' ');
  }
  return [sample.instruction, sample.input, sample.output]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ');
}

function validateSamples(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw makeError(400, 'VALIDATION_ERROR', 'samples must be a non-empty array');
  }
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    const hasAlpaca =
      s &&
      typeof s.instruction === 'string' &&
      s.instruction.trim().length > 0 &&
      typeof s.output === 'string' &&
      s.output.trim().length > 0;
    const hasMessages =
      s &&
      Array.isArray(s.messages) &&
      s.messages.length > 0 &&
      s.messages.every(
        (m) => m && typeof m.content === 'string' && m.content.trim().length > 0
      );

    if (!hasAlpaca && !hasMessages) {
      throw makeError(
        400,
        'VALIDATION_ERROR',
        `Sample at index ${i} must provide { instruction, output } or non-empty { messages }`
      );
    }
  }
}

function buildBigramTrainerState(samples, { learningRate, loraRank, totalSteps }) {
  const tokenSeqs = [];
  const freq = new Map();

  for (const sample of samples) {
    const tokens = ['<bos>', ...tokenizeText(extractSampleText(sample)), '<eos>'];
    tokenSeqs.push(tokens);
    for (const tok of tokens) {
      freq.set(tok, (freq.get(tok) || 0) + 1);
    }
  }

  const sortedTokens = [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_VOCAB_SIZE - 1)
    .map(([tok]) => tok);

  const vocab = ['<unk>', ...sortedTokens];
  const tokenToId = new Map(vocab.map((tok, idx) => [tok, idx]));
  const vocabSize = vocab.length;

  // Build empirical bigram counts: context u -> Map<v, count>
  const contextCounts = new Map();
  let totalBigrams = 0;

  for (const seq of tokenSeqs) {
    for (let i = 0; i < seq.length - 1; i += 1) {
      const u = tokenToId.has(seq[i]) ? tokenToId.get(seq[i]) : 0;
      const v = tokenToId.has(seq[i + 1]) ? tokenToId.get(seq[i + 1]) : 0;
      let row = contextCounts.get(u);
      if (!row) {
        row = { total: 0, targets: new Map(), logits: new Float64Array(vocabSize) };
        contextCounts.set(u, row);
      }
      row.total += 1;
      row.targets.set(v, (row.targets.get(v) || 0) + 1);
      totalBigrams += 1;
    }
  }

  const effectiveTotalBigrams = Math.max(1, totalBigrams);
  const rankFactor = Math.max(0.5, Math.min(2.5, Number(loraRank) / 16));
  const lrFactor = Math.max(0.4, Math.min(2.5, Number(learningRate) / 0.0002));
  const stepHorizonScale = Math.max(0.4, Math.min(1.6, 10 / Math.max(4, totalSteps)));
  const eta = Math.min(1.4, Math.max(0.25, 0.75 * rankFactor * lrFactor * stepHorizonScale));

  return {
    vocab,
    vocabSize,
    contextCounts,
    totalBigrams: effectiveTotalBigrams,
    sampleCount: samples.length,
    eta,
  };
}

function runBigramStep(trainer) {
  const t0 = performance.now();
  const { vocabSize, contextCounts, totalBigrams, sampleCount, eta } = trainer;
  const probs = new Float64Array(vocabSize);

  let totalNll = 0;
  let gradSqSum = 0;

  for (const row of contextCounts.values()) {
    const logits = row.logits;
    let maxLogit = -Infinity;
    for (let j = 0; j < vocabSize; j += 1) {
      if (logits[j] > maxLogit) maxLogit = logits[j];
    }

    let expSum = 0;
    for (let j = 0; j < vocabSize; j += 1) {
      const e = Math.exp(logits[j] - maxLogit);
      probs[j] = e;
      expSum += e;
    }

    for (let j = 0; j < vocabSize; j += 1) {
      probs[j] /= expSum;
    }

    // Cross-entropy contribution on current parameters
    for (const [targetId, count] of row.targets.entries()) {
      const p = Math.max(1e-12, probs[targetId]);
      totalNll += -count * Math.log(p);
    }

    // Gradient w.r.t. context logits: P(v|u) - P_emp(v|u)
    const invRowTotal = 1 / row.total;
    for (let j = 0; j < vocabSize; j += 1) {
      const empProb = (row.targets.get(j) || 0) * invRowTotal;
      const g = probs[j] - empProb;
      gradSqSum += g * g * (row.total / totalBigrams);
      logits[j] -= eta * g;
    }
  }

  // Re-evaluate post-update loss for accurate step reporting (guaranteed monotonic decrease on convex NLL)
  let postUpdateNll = 0;
  for (const row of contextCounts.values()) {
    const logits = row.logits;
    let maxLogit = -Infinity;
    for (let j = 0; j < vocabSize; j += 1) {
      if (logits[j] > maxLogit) maxLogit = logits[j];
    }
    let expSum = 0;
    for (let j = 0; j < vocabSize; j += 1) {
      expSum += Math.exp(logits[j] - maxLogit);
    }
    const logZ = maxLogit + Math.log(expSum);
    for (const [targetId, count] of row.targets.entries()) {
      const logP = logits[targetId] - logZ;
      postUpdateNll += -count * logP;
    }
  }

  const loss = Number((postUpdateNll / totalBigrams).toFixed(4));
  const perplexity = Number(Math.exp(Math.min(20, loss)).toFixed(3));
  const gradNorm = Number(Math.sqrt(gradSqSum).toFixed(4));
  const elapsedSec = Math.max(0.005, (performance.now() - t0) / 1000);
  const samplesPerSec = Number((sampleCount / elapsedSec).toFixed(1));

  return {
    loss,
    initialStepLoss: Number((totalNll / totalBigrams).toFixed(4)),
    perplexity,
    gradNorm,
    samplesPerSec,
  };
}

function summarizeLearnedBigrams(trainer, limit = 16) {
  const { vocab, vocabSize, contextCounts } = trainer;
  const entries = [];

  for (const [u, row] of contextCounts.entries()) {
    let bestV = 0;
    let bestLogit = -Infinity;
    let maxLogit = -Infinity;
    for (let j = 0; j < vocabSize; j += 1) {
      if (row.logits[j] > maxLogit) maxLogit = row.logits[j];
      if (row.logits[j] > bestLogit) {
        bestLogit = row.logits[j];
        bestV = j;
      }
    }
    let expSum = 0;
    for (let j = 0; j < vocabSize; j += 1) {
      expSum += Math.exp(row.logits[j] - maxLogit);
    }
    const prob = Math.exp(bestLogit - maxLogit) / expSum;
    entries.push({
      context: vocab[u],
      predictedNext: vocab[bestV],
      probability: Number(prob.toFixed(4)),
      occurrences: row.total,
    });
  }

  return entries
    .sort((a, b) => b.occurrences - a.occurrences || b.probability - a.probability)
    .slice(0, limit);
}

export function createTrainingManager({ db, checkpointsDir, emit = () => {} } = {}) {
  let isShutdown = false;
  const jobsRuntime = new Map();

  function toDatasetDto(row) {
    let samples = [];
    try {
      samples = JSON.parse(row.samples_json);
    } catch {
      samples = [];
    }
    return {
      id: row.id,
      name: row.name,
      format: row.format,
      sampleCount: Number(row.sample_count),
      tokenEstimate: Number(row.token_estimate),
      samples,
      createdAt: row.created_at,
    };
  }

  function toJobDto(row) {
    let config = {};
    let metrics = {};
    try {
      config = JSON.parse(row.config_json);
    } catch {
      config = {};
    }
    try {
      metrics = JSON.parse(row.metrics_json);
    } catch {
      metrics = {};
    }
    return {
      id: row.id,
      name: row.name,
      baseModel: row.base_model,
      datasetId: row.dataset_id,
      method: row.method,
      config,
      status: row.status,
      currentStep: Number(row.current_step),
      totalSteps: Number(row.total_steps),
      metrics,
      checkpointPath: row.checkpoint_path ?? null,
      error: row.error ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function getDatasetRow(id) {
    return db.prepare('SELECT * FROM datasets WHERE id = ?').get(id);
  }

  function getJobRow(id) {
    return db.prepare('SELECT * FROM training_jobs WHERE id = ?').get(id);
  }

  function listDatasets() {
    const rows = db.prepare('SELECT * FROM datasets ORDER BY created_at DESC').all();
    return rows.map(toDatasetDto);
  }

  function createDataset({ name, format = 'alpaca-jsonl', samples } = {}) {
    if (typeof name !== 'string' || !name.trim()) {
      throw makeError(400, 'VALIDATION_ERROR', 'Dataset name is required');
    }
    validateSamples(samples);

    const cleanFormat =
      typeof format === 'string' && format.trim() ? format.trim() : 'alpaca-jsonl';
    let tokenCount = 0;
    for (const s of samples) {
      tokenCount += tokenizeText(extractSampleText(s)).length;
    }

    const id = `ds-${crypto.randomUUID().slice(0, 8)}`;
    const createdAt = new Date().toISOString();
    const samplesJson = JSON.stringify(samples);
    const tokenEstimate = Math.max(samples.length, tokenCount);

    db.prepare(
      `INSERT INTO datasets (id, name, format, sample_count, token_estimate, samples_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, name.trim(), cleanFormat, samples.length, tokenEstimate, samplesJson, createdAt);

    return toDatasetDto(getDatasetRow(id));
  }

  function listJobs() {
    const rows = db.prepare('SELECT * FROM training_jobs ORDER BY created_at DESC').all();
    return rows.map(toJobDto);
  }

  function getJob(id) {
    const row = getJobRow(id);
    if (!row) {
      throw makeError(404, 'NOT_FOUND', `Training job "${id}" not found`);
    }
    return toJobDto(row);
  }

  function scheduleNextStep(jobId, delayMs) {
    if (isShutdown) return;
    const rt = jobsRuntime.get(jobId);
    if (!rt || rt.paused || rt.cancelled) return;
    if (rt.timer) {
      clearTimeout(rt.timer);
      rt.timer = null;
    }
    rt.timer = setTimeout(() => {
      rt.timer = null;
      void executeStep(jobId);
    }, delayMs);
    rt.timer.unref?.();
  }

  async function executeStep(jobId) {
    if (isShutdown) return;
    const rt = jobsRuntime.get(jobId);
    if (!rt || rt.paused || rt.cancelled) return;

    const runPromise = (async () => {
      if (isShutdown || rt.paused || rt.cancelled) return;

      const stepResult = runBigramStep(rt.trainer);
      rt.currentStep += 1;
      rt.history.push({
        step: rt.currentStep,
        loss: stepResult.loss,
        perplexity: stepResult.perplexity,
        gradNorm: stepResult.gradNorm,
        samplesPerSec: stepResult.samplesPerSec,
      });

      const isFinal = rt.currentStep >= rt.totalSteps;
      let checkpointPath = null;
      let status = 'running';

      if (isFinal) {
        if (isShutdown || rt.cancelled) return;
        const jobCheckpointDir = path.join(checkpointsDir, jobId);
        fs.mkdirSync(jobCheckpointDir, { recursive: true });
        checkpointPath = path.join(jobCheckpointDir, 'checkpoint-final.json');

        const checkpointPayload = {
          jobId,
          name: rt.meta.name,
          baseModel: rt.meta.baseModel,
          datasetId: rt.meta.datasetId,
          method: rt.meta.method,
          config: rt.meta.config,
          vocabSize: rt.trainer.vocabSize,
          totalBigrams: rt.trainer.totalBigrams,
          topBigrams: summarizeLearnedBigrams(rt.trainer, 20),
          lossHistory: rt.history,
          finalLoss: stepResult.loss,
          finalPerplexity: stepResult.perplexity,
          completedAt: new Date().toISOString(),
        };
        fs.writeFileSync(checkpointPath, JSON.stringify(checkpointPayload, null, 2), 'utf8');
        status = 'completed';
      }

      if (isShutdown || rt.cancelled) return;

      const metricsObj = {
        loss: stepResult.loss,
        perplexity: stepResult.perplexity,
        gradNorm: stepResult.gradNorm,
        samplesPerSec: stepResult.samplesPerSec,
        vocabSize: rt.trainer.vocabSize,
        history: rt.history,
      };
      const updatedAt = new Date().toISOString();

      db.prepare(
        `UPDATE training_jobs
         SET status = ?, current_step = ?, metrics_json = ?, checkpoint_path = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        status,
        rt.currentStep,
        JSON.stringify(metricsObj),
        checkpointPath,
        updatedAt,
        jobId
      );

      emit('training:progress', {
        jobId,
        status,
        currentStep: rt.currentStep,
        totalSteps: rt.totalSteps,
        loss: stepResult.loss,
        perplexity: stepResult.perplexity,
        gradNorm: stepResult.gradNorm,
        samplesPerSec: stepResult.samplesPerSec,
        ...(checkpointPath ? { checkpointPath } : {}),
      });

      if (isFinal) {
        jobsRuntime.delete(jobId);
      } else if (!rt.paused && !rt.cancelled && !isShutdown) {
        scheduleNextStep(jobId, rt.stepIntervalMs);
      }
    })();

    rt.inFlight = runPromise;
    try {
      await runPromise;
    } catch (err) {
      if (!isShutdown) {
        try {
          db.prepare(
            "UPDATE training_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?"
          ).run(err?.message || 'Training step failed', new Date().toISOString(), jobId);
        } catch {
          // Ignore DB errors during shutdown
        }
      }
      jobsRuntime.delete(jobId);
    } finally {
      if (rt.inFlight === runPromise) {
        rt.inFlight = null;
      }
    }
  }

  function createJob({
    name,
    baseModel,
    datasetId,
    method = 'LoRA',
    loraRank = 16,
    learningRate = 0.0002,
    epochs = 3,
    batchSize = 4,
    totalSteps = 10,
    stepIntervalMs = 40,
  } = {}) {
    if (isShutdown) {
      throw makeError(409, 'CONFLICT', 'Training manager is shutting down');
    }

    if (typeof name !== 'string' || !name.trim()) {
      throw makeError(400, 'VALIDATION_ERROR', 'Job name is required');
    }
    if (typeof baseModel !== 'string' || !baseModel.trim()) {
      throw makeError(400, 'VALIDATION_ERROR', 'baseModel is required');
    }
    if (typeof datasetId !== 'string' || !datasetId.trim()) {
      throw makeError(400, 'VALIDATION_ERROR', 'datasetId is required');
    }

    const cleanTotalSteps = Math.trunc(Number(totalSteps));
    if (!Number.isFinite(cleanTotalSteps) || cleanTotalSteps < 1 || cleanTotalSteps > 200) {
      throw makeError(400, 'VALIDATION_ERROR', 'totalSteps must be an integer between 1 and 200');
    }

    const datasetRow = getDatasetRow(datasetId.trim());
    if (!datasetRow) {
      throw makeError(404, 'NOT_FOUND', `Dataset "${datasetId}" not found`);
    }

    let samples;
    try {
      samples = JSON.parse(datasetRow.samples_json);
    } catch {
      throw makeError(400, 'VALIDATION_ERROR', 'Dataset samples_json is corrupted');
    }
    validateSamples(samples);

    const cleanRank = Math.max(1, Math.min(256, Math.trunc(Number(loraRank) || 16)));
    const cleanLr = Number(learningRate) > 0 ? Number(learningRate) : 0.0002;
    const cleanEpochs = Math.max(1, Math.trunc(Number(epochs) || 3));
    const cleanBatchSize = Math.max(1, Math.trunc(Number(batchSize) || 4));
    const cleanStepIntervalMs = Math.max(5, Math.min(5000, Math.trunc(Number(stepIntervalMs) || 40)));
    const cleanMethod = typeof method === 'string' && method.trim() ? method.trim() : 'LoRA';

    const trainer = buildBigramTrainerState(samples, {
      learningRate: cleanLr,
      loraRank: cleanRank,
      totalSteps: cleanTotalSteps,
    });

    const id = `job-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const config = {
      loraRank: cleanRank,
      learningRate: cleanLr,
      epochs: cleanEpochs,
      batchSize: cleanBatchSize,
      stepIntervalMs: cleanStepIntervalMs,
    };
    const initialMetrics = {
      loss: Number(Math.log(Math.max(2, trainer.vocabSize)).toFixed(4)),
      perplexity: Number(Math.max(2, trainer.vocabSize).toFixed(3)),
      gradNorm: 0,
      samplesPerSec: 0,
      vocabSize: trainer.vocabSize,
      history: [],
    };

    db.prepare(
      `INSERT INTO training_jobs (
        id, name, base_model, dataset_id, method, config_json,
        status, current_step, total_steps, metrics_json, checkpoint_path, error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'running', 0, ?, ?, NULL, NULL, ?, ?)`
    ).run(
      id,
      name.trim(),
      baseModel.trim(),
      datasetRow.id,
      cleanMethod,
      JSON.stringify(config),
      cleanTotalSteps,
      JSON.stringify(initialMetrics),
      now,
      now
    );

    jobsRuntime.set(id, {
      timer: null,
      inFlight: null,
      paused: false,
      cancelled: false,
      currentStep: 0,
      totalSteps: cleanTotalSteps,
      stepIntervalMs: cleanStepIntervalMs,
      trainer,
      history: [],
      meta: {
        name: name.trim(),
        baseModel: baseModel.trim(),
        datasetId: datasetRow.id,
        method: cleanMethod,
        config,
      },
    });

    scheduleNextStep(id, cleanStepIntervalMs);
    return getJob(id);
  }

  async function pauseJob(id) {
    const row = getJobRow(id);
    if (!row) {
      throw makeError(404, 'NOT_FOUND', `Training job "${id}" not found`);
    }
    if (row.status === 'completed' || row.status === 'cancelled' || row.status === 'failed') {
      throw makeError(409, 'CONFLICT', `Cannot pause job in "${row.status}" state`);
    }
    if (row.status === 'paused') {
      return toJobDto(row);
    }

    const rt = jobsRuntime.get(id);
    if (rt) {
      rt.paused = true;
      if (rt.timer) {
        clearTimeout(rt.timer);
        rt.timer = null;
      }
      if (rt.inFlight) {
        await rt.inFlight;
      }
    }

    const latest = getJobRow(id);
    if (latest && latest.status === 'running') {
      db.prepare("UPDATE training_jobs SET status = 'paused', updated_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        id
      );
    }
    return getJob(id);
  }

  function resumeJob(id) {
    if (isShutdown) {
      throw makeError(409, 'CONFLICT', 'Training manager is shutting down');
    }
    const row = getJobRow(id);
    if (!row) {
      throw makeError(404, 'NOT_FOUND', `Training job "${id}" not found`);
    }
    if (row.status === 'completed' || row.status === 'cancelled' || row.status === 'failed') {
      throw makeError(409, 'CONFLICT', `Cannot resume job in "${row.status}" state`);
    }
    if (row.status === 'running' && jobsRuntime.has(id) && !jobsRuntime.get(id).paused) {
      return toJobDto(row);
    }

    let rt = jobsRuntime.get(id);
    if (!rt) {
      const datasetRow = getDatasetRow(row.dataset_id);
      if (!datasetRow) {
        throw makeError(404, 'NOT_FOUND', `Dataset "${row.dataset_id}" not found`);
      }
      const samples = JSON.parse(datasetRow.samples_json);
      const config = JSON.parse(row.config_json);
      const metrics = JSON.parse(row.metrics_json);
      const trainer = buildBigramTrainerState(samples, {
        learningRate: config.learningRate || 0.0002,
        loraRank: config.loraRank || 16,
        totalSteps: row.total_steps,
      });
      // Advance trainer state to match current_step
      for (let s = 0; s < Number(row.current_step); s += 1) {
        runBigramStep(trainer);
      }
      rt = {
        timer: null,
        inFlight: null,
        paused: false,
        cancelled: false,
        currentStep: Number(row.current_step),
        totalSteps: Number(row.total_steps),
        stepIntervalMs: Number(config.stepIntervalMs || 40),
        trainer,
        history: Array.isArray(metrics.history) ? [...metrics.history] : [],
        meta: {
          name: row.name,
          baseModel: row.base_model,
          datasetId: row.dataset_id,
          method: row.method,
          config,
        },
      };
      jobsRuntime.set(id, rt);
    }

    rt.paused = false;
    db.prepare("UPDATE training_jobs SET status = 'running', updated_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      id
    );
    scheduleNextStep(id, rt.stepIntervalMs);
    return getJob(id);
  }

  async function cancelJob(id) {
    const row = getJobRow(id);
    if (!row) {
      throw makeError(404, 'NOT_FOUND', `Training job "${id}" not found`);
    }
    if (row.status === 'completed') {
      throw makeError(409, 'CONFLICT', 'Cannot cancel an already completed job');
    }
    if (row.status === 'cancelled') {
      return toJobDto(row);
    }

    const rt = jobsRuntime.get(id);
    if (rt) {
      rt.cancelled = true;
      if (rt.timer) {
        clearTimeout(rt.timer);
        rt.timer = null;
      }
      if (rt.inFlight) {
        await rt.inFlight;
      }
      jobsRuntime.delete(id);
    }

    db.prepare("UPDATE training_jobs SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      id
    );
    return getJob(id);
  }

  async function shutdown() {
    isShutdown = true;
    const inFlightList = [];
    for (const rt of jobsRuntime.values()) {
      if (rt.timer) {
        clearTimeout(rt.timer);
        rt.timer = null;
      }
      if (rt.inFlight) {
        inFlightList.push(rt.inFlight);
      }
    }
    if (inFlightList.length > 0) {
      await Promise.allSettled(inFlightList);
    }
    jobsRuntime.clear();
  }

  return {
    listDatasets,
    createDataset,
    listJobs,
    getJob,
    createJob,
    pauseJob,
    resumeJob,
    cancelJob,
    shutdown,
  };
}
