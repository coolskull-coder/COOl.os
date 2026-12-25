import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createTestApp, startEphemeralHttpServer, waitUntil } from './helpers/test-env.mjs';

test('02-ai-router-local-train: presets, encrypted/masked API keys & custom provider CRUD', async () => {
  const app = await createTestApp();
  try {
    const listRes = await app.request('/api/ai/providers');
    assert.equal(listRes.status, 200);
    const ids = listRes.json.map((p) => p.id);
    for (const preset of [
      'sarvam-ai',
      'krutrim',
      'bhashini',
      'groq-free',
      'openrouter-free',
      'gemini',
      'openai-compat',
      'local-ollama',
      'local-jarvis-core'
    ]) {
      assert.ok(ids.includes(preset), `Expected preset provider "${preset}"`);
    }

    const secretApiKey = 'sk-jarvis-secret-987654321-xyz';
    const createRes = await app.request('/api/ai/providers', {
      method: 'POST',
      body: {
        name: 'My Sovereign Custom',
        kind: 'sarvam',
        tier: 'low-cost',
        region: 'IN',
        baseUrl: 'http://127.0.0.1:65432/v1',
        model: 'sarvam-m',
        apiKey: secretApiKey,
        costPer1k: 0.0002,
        priority: 5
      }
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.json.hasApiKey, true);
    assert.notEqual(createRes.json.apiKeyMasked, secretApiKey);
    assert.ok(!JSON.stringify(createRes.json).includes(secretApiKey));

    // Confirm GET never leaks plaintext secret
    const afterList = await app.request('/api/ai/providers');
    assert.ok(!afterList.text.includes(secretApiKey));

    // Delete built-in fails, delete custom succeeds
    const delBuiltin = await app.request('/api/ai/providers/sarvam-ai', { method: 'DELETE' });
    assert.equal(delBuiltin.status, 400);
    assert.equal(delBuiltin.json.code, 'BUILTIN_PROTECTED');

    const delCustom = await app.request(`/api/ai/providers/${createRes.json.id}`, { method: 'DELETE' });
    assert.equal(delCustom.status, 200);
    assert.equal(delCustom.json.deleted, true);
  } finally {
    await app.cleanup();
  }
});

test('02-ai-router-local-train: automatic fallback on 429/500, circuit breaker & strategy ranking', async () => {
  const app = await createTestApp();
  let serverFailCount = 0;
  let capturedAuth = null;

  const failingServer = await startEphemeralHttpServer((req, res) => {
    serverFailCount += 1;
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Rate limit exceeded' }));
  });

  const healthyIndianServer = await startEphemeralHttpServer((req, res) => {
    capturedAuth = req.headers.authorization || null;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: 'Namaste from Indian low-cost mock endpoint' } }]
      })
    );
  });

  const cheaperGlobalServer = await startEphemeralHttpServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: 'Response from zero-cost global mock endpoint' } }]
      })
    );
  });

  try {
    const provFail = await app.request('/api/ai/providers', {
      method: 'POST',
      body: {
        name: 'Mock Rate-Limited IN',
        kind: 'sarvam',
        tier: 'low-cost',
        region: 'IN',
        baseUrl: `${failingServer.url}/v1`,
        model: 'sarvam-mock-fail',
        costPer1k: 0.0004,
        priority: 1,
        enabled: true
      }
    });
    assert.equal(provFail.status, 201);

    const provIndianOk = await app.request('/api/ai/providers', {
      method: 'POST',
      body: {
        name: 'Mock Healthy IN',
        kind: 'krutrim',
        tier: 'low-cost',
        region: 'IN',
        baseUrl: `${healthyIndianServer.url}/v1`,
        model: 'krutrim-mock-ok',
        apiKey: 'krutrim-token-123456',
        costPer1k: 0.0005,
        priority: 2,
        enabled: true
      }
    });
    assert.equal(provIndianOk.status, 201);

    const provCheapGlobal = await app.request('/api/ai/providers', {
      method: 'POST',
      body: {
        name: 'Mock Free Global',
        kind: 'openai-compat',
        tier: 'free',
        region: 'GLOBAL',
        baseUrl: `${cheaperGlobalServer.url}/v1`,
        model: 'free-mock',
        costPer1k: 0,
        priority: 50,
        enabled: true
      }
    });
    assert.equal(provCheapGlobal.status, 201);

    // 1. Priority/Indian-sovereign hits provFail (429) -> falls back to provIndianOk (200)
    const routeRes = await app.request('/api/ai/route', {
      method: 'POST',
      body: {
        prompt: 'Test Indian sovereign automatic fallback',
        strategy: 'indian-sovereign'
      }
    });
    assert.equal(routeRes.status, 200);
    assert.equal(routeRes.json.ok, true);
    assert.equal(routeRes.json.fallbackUsed, true);
    assert.equal(routeRes.json.selectedProviderId, provIndianOk.json.id);
    assert.match(routeRes.json.content, /Indian low-cost mock endpoint/);
    assert.equal(routeRes.json.attempts.length, 2);
    assert.equal(routeRes.json.attempts[0].ok, false);
    assert.equal(routeRes.json.attempts[0].status, 429);
    assert.equal(routeRes.json.attempts[1].ok, true);
    assert.equal(capturedAuth, 'Bearer krutrim-token-123456');

    // 2. Lowest-cost strategy selects zero-cost free global endpoint over paid Indian ones
    const cheapRes = await app.request('/api/ai/route', {
      method: 'POST',
      body: {
        prompt: 'Test lowest cost ranking',
        strategy: 'lowest-cost'
      }
    });
    assert.equal(cheapRes.status, 200);
    assert.equal(cheapRes.json.selectedProviderId, provCheapGlobal.json.id);

    // 3. Trip circuit breaker after 3 failures on provFail
    await app.request('/api/ai/route', {
      method: 'POST',
      body: { prompt: 'Trip failure 2', strategy: 'indian-sovereign' }
    });
    await app.request('/api/ai/route', {
      method: 'POST',
      body: { prompt: 'Trip failure 3', strategy: 'indian-sovereign' }
    });

    const providersAfterTrip = await app.request('/api/ai/providers');
    const tripped = providersAfterTrip.json.find((p) => p.id === provFail.json.id);
    assert.equal(tripped.healthStatus, 'open');
    assert.ok(tripped.failureCount >= 3);
    const countAtOpen = serverFailCount;

    // Next request skips open-circuit provider without hitting failingServer again
    const afterOpenRes = await app.request('/api/ai/route', {
      method: 'POST',
      body: { prompt: 'Should skip open circuit', strategy: 'indian-sovereign' }
    });
    assert.equal(afterOpenRes.status, 200);
    assert.equal(afterOpenRes.json.selectedProviderId, provIndianOk.json.id);
    assert.equal(serverFailCount, countAtOpen);
  } finally {
    await failingServer.close();
    await healthyIndianServer.close();
    await cheaperGlobalServer.close();
    await app.cleanup();
  }
});

test('02-ai-router-local-train: local model install, RAM budget 409, load/unload & local inference', async () => {
  const app = await createTestApp();
  try {
    const installA = await app.request('/api/ai/local-models/install', {
      method: 'POST',
      body: {
        name: 'custom-indic-5g',
        family: 'sarvam',
        quantization: 'Q4_K_M',
        paramsB: 5,
        ramMb: 5120,
        runtime: 'jarvis-gguf'
      }
    });
    assert.equal(installA.status, 201);
    assert.equal(installA.json.status, 'installed');
    assert.ok(fs.existsSync(installA.json.manifestPath));

    const installB = await app.request('/api/ai/local-models/install', {
      method: 'POST',
      body: {
        name: 'custom-coder-4g',
        family: 'qwen',
        quantization: 'Q4_K_M',
        paramsB: 4,
        ramMb: 4096,
        runtime: 'jarvis-gguf'
      }
    });
    assert.equal(installB.status, 201);

    // Inferring before load fails with 409 MODEL_NOT_LOADED
    const inferUnloaded = await app.request(`/api/ai/local-models/${installA.json.id}/infer`, {
      method: 'POST',
      body: { prompt: 'Hello' }
    });
    assert.equal(inferUnloaded.status, 409);
    assert.equal(inferUnloaded.json.code, 'MODEL_NOT_LOADED');

    // Load model A (5120 / 8192 MB)
    const loadA = await app.request(`/api/ai/local-models/${installA.json.id}/load`, {
      method: 'POST',
      body: {}
    });
    assert.equal(loadA.status, 200);
    assert.equal(loadA.json.allocatedRamMb, 5120);

    // Loading model B (5120 + 4096 > 8192) without autoUnload fails with 409 RAM_BUDGET_EXCEEDED
    const loadBConflict = await app.request(`/api/ai/local-models/${installB.json.id}/load`, {
      method: 'POST',
      body: { autoUnload: false }
    });
    assert.equal(loadBConflict.status, 409);
    assert.equal(loadBConflict.json.code, 'RAM_BUDGET_EXCEEDED');

    // Loading model B with autoUnload: true succeeds and frees model A
    const loadBAuto = await app.request(`/api/ai/local-models/${installB.json.id}/load`, {
      method: 'POST',
      body: { autoUnload: true }
    });
    assert.equal(loadBAuto.status, 200);
    assert.equal(loadBAuto.json.allocatedRamMb, 4096);

    const inferB = await app.request(`/api/ai/local-models/${installB.json.id}/infer`, {
      method: 'POST',
      body: { prompt: 'Generate deterministic local diagnostic response' }
    });
    assert.equal(inferB.status, 200);
    assert.equal(inferB.json.modelId, installB.json.id);
    assert.ok(inferB.json.tokensGenerated > 0);
    assert.match(inferB.json.output, /custom-coder-4g/);

    const unloadB = await app.request(`/api/ai/local-models/${installB.json.id}/unload`, {
      method: 'POST'
    });
    assert.equal(unloadB.status, 200);
    assert.equal(unloadB.json.allocatedRamMb, 0);
  } finally {
    await app.cleanup();
  }
});

test('02-ai-router-local-train: dataset creation, LoRA training lifecycle, decreasing loss & checkpoint file', async () => {
  const app = await createTestApp();
  try {
    const dsRes = await app.request('/api/ai/datasets', {
      method: 'POST',
      body: {
        name: 'jarvis-custom-lora-ds',
        format: 'alpaca-jsonl',
        samples: [
          {
            instruction: 'Audit CSP headers on localhost',
            output: 'Ensure default-src self and no unsafe-inline scripts.'
          },
          {
            instruction: 'Route AI request via Indian sovereign provider',
            output: 'Select sarvam-ai or krutrim with automatic fallback.'
          },
          {
            instruction: 'Evaluate budget spreadsheet formulas',
            output: 'Compute SUM and AVG deterministically without eval.'
          }
        ]
      }
    });
    assert.equal(dsRes.status, 201);
    assert.equal(dsRes.json.sampleCount, 3);

    const jobRes = await app.request('/api/ai/training/jobs', {
      method: 'POST',
      body: {
        name: 'lora-smoke-job',
        baseModel: 'sarvam-2b-q4_k_m',
        datasetId: dsRes.json.id,
        method: 'LoRA',
        loraRank: 16,
        learningRate: 0.0004,
        totalSteps: 8,
        stepIntervalMs: 15
      }
    });
    assert.equal(jobRes.status, 201);
    assert.equal(jobRes.json.status, 'running');

    const completedJob = await waitUntil(async () => {
      const r = await app.request(`/api/ai/training/jobs/${jobRes.json.id}`);
      return r.json?.status === 'completed' ? r.json : null;
    }, { timeoutMs: 8000, label: 'training job completion' });

    assert.equal(completedJob.currentStep, 8);
    assert.equal(completedJob.totalSteps, 8);
    assert.ok(completedJob.metrics.history.length === 8);
    const firstLoss = completedJob.metrics.history[0].loss;
    const finalLoss = completedJob.metrics.history[7].loss;
    assert.ok(finalLoss < firstLoss, `Expected decreasing loss (${firstLoss} -> ${finalLoss})`);
    assert.ok(completedJob.checkpointPath && fs.existsSync(completedJob.checkpointPath));

    const ckpt = JSON.parse(fs.readFileSync(completedJob.checkpointPath, 'utf8'));
    assert.equal(ckpt.jobId, completedJob.id);
    assert.equal(ckpt.method, 'LoRA');
    assert.ok(Array.isArray(ckpt.topBigrams) && ckpt.topBigrams.length > 0);
  } finally {
    await app.cleanup();
  }
});

test('02-ai-router-local-train: concurrent routing failures atomically count 3 failures & log 3 outbound audit rows', async () => {
  const app = await createTestApp();
  const errServer = await startEphemeralHttpServer((_req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Upstream 500' }));
  });

  try {
    const prov = await app.request('/api/ai/providers', {
      method: 'POST',
      body: {
        name: 'Concurrent 500 Mock',
        kind: 'openai-compat',
        tier: 'custom',
        region: 'GLOBAL',
        baseUrl: `${errServer.url}/v1`,
        model: 'mock-500',
        priority: 1,
        enabled: true
      }
    });
    assert.equal(prov.status, 201);

    const results = await Promise.all([
      app.request('/api/ai/route', { method: 'POST', body: { prompt: 'Concurrent req 1', strategy: 'priority' } }),
      app.request('/api/ai/route', { method: 'POST', body: { prompt: 'Concurrent req 2', strategy: 'priority' } }),
      app.request('/api/ai/route', { method: 'POST', body: { prompt: 'Concurrent req 3', strategy: 'priority' } })
    ]);

    for (const r of results) {
      assert.equal(r.status, 200);
      assert.equal(r.json.selectedProviderId, 'local-jarvis-core');
      assert.equal(r.json.fallbackUsed, true);
    }

    const providersAfter = await app.request('/api/ai/providers');
    const updated = providersAfter.json.find((p) => p.id === prov.json.id);
    assert.equal(updated.failureCount, 3);
    assert.equal(updated.healthStatus, 'open');

    const audit = await app.request('/api/system/privacy-audit');
    assert.equal(audit.status, 200);
    const matchingLogs = audit.json.recentLogs.filter((l) => l.destination.startsWith(errServer.url));
    assert.equal(matchingLogs.length, 3, `Expected exactly 3 outbound audit rows, got ${matchingLogs.length}`);
  } finally {
    await errServer.close();
    await app.cleanup();
  }
});
