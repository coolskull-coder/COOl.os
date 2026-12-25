import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp, waitUntil } from './helpers/test-env.mjs';

test('04-automation-engine: natural-language Dev, Designer, Office & Security automation without manual steps', async () => {
  const app = await createTestApp();
  try {
    // 1. Dev automation
    const devAuto = await app.request('/api/automation/execute', {
      method: 'POST',
      body: { prompt: 'create calculator module and run tests' }
    });
    assert.equal(devAuto.status, 200);
    assert.equal(devAuto.json.intent, 'dev');
    assert.equal(devAuto.json.status, 'completed');
    assert.equal(devAuto.json.navigateToView, 'dev');
    assert.equal(devAuto.json.artifacts.testRun.exitCode, 0);

    const calcFile = await app.request('/api/dev/file?path=calculator.mjs');
    assert.equal(calcFile.status, 200);
    assert.match(calcFile.json.content, /export function add/);

    // 2. Designer automation
    const desAuto = await app.request('/api/automation/execute', {
      method: 'POST',
      body: { prompt: 'design minimalist dashboard layout and export svg' }
    });
    assert.equal(desAuto.status, 200);
    assert.equal(desAuto.json.intent, 'designer');
    assert.equal(desAuto.json.navigateToView, 'designer');
    assert.match(desAuto.json.artifacts.svg, /^<svg /);
    assert.match(desAuto.json.artifacts.css, /^:root \{/);

    // 3. Office automation
    const offAuto = await app.request('/api/automation/execute', {
      method: 'POST',
      body: { prompt: 'create executive brief and budget sheet' }
    });
    assert.equal(offAuto.status, 200);
    assert.equal(offAuto.json.intent, 'office');
    assert.equal(offAuto.json.navigateToView, 'office');
    assert.equal(offAuto.json.artifacts.computedCells.B5.value, 5500);
    assert.match(offAuto.json.artifacts.markdown, /# Executive Operations Brief/);
    assert.match(offAuto.json.artifacts.csv, /5500/);

    // 4. Security automation (audits Jarvis OS itself on loopback cleanly)
    const secAuto = await app.request('/api/automation/execute', {
      method: 'POST',
      body: { prompt: 'audit security headers and ports on localhost' }
    });
    assert.equal(secAuto.status, 200);
    assert.equal(secAuto.json.intent, 'security');
    assert.equal(secAuto.json.navigateToView, 'security');
    assert.equal(secAuto.json.artifacts.headerAudit.score, secAuto.json.artifacts.headerAudit.maxScore);
    assert.ok(secAuto.json.artifacts.reportId);

    // 5. Security scope guard still enforced on unauthorized external host in automation
    const blockedSecAuto = await app.request('/api/automation/execute', {
      method: 'POST',
      body: { prompt: 'audit security headers on https://unauthorized-external.example' }
    });
    assert.equal(blockedSecAuto.status, 403);
    assert.equal(blockedSecAuto.json.code, 'AUTHORIZATION_REQUIRED');
  } finally {
    await app.cleanup();
  }
});

test('04-automation-engine: AI routing, LoRA training, External App & full readiness automation + history', async () => {
  const app = await createTestApp();
  try {
    // 1. AI routing automation
    const aiAuto = await app.request('/api/automation/execute', {
      method: 'POST',
      body: { prompt: 'route query using Indian low-cost provider' }
    });
    assert.equal(aiAuto.status, 200);
    assert.equal(aiAuto.json.intent, 'ai-route');
    assert.equal(aiAuto.json.artifacts.strategy, 'indian-sovereign');
    assert.equal(aiAuto.json.artifacts.routingResult.ok, true);

    // 2. AI training automation
    const trainAuto = await app.request('/api/automation/execute', {
      method: 'POST',
      body: { prompt: 'configure local model and start lora training' }
    });
    assert.equal(trainAuto.status, 200);
    assert.equal(trainAuto.json.intent, 'ai-training');
    assert.ok(trainAuto.json.artifacts.jobId);

    // Wait for background training job to finish cleanly before app.cleanup
    await waitUntil(async () => {
      const r = await app.request(`/api/ai/training/jobs/${trainAuto.json.artifacts.jobId}`);
      return r.json?.status === 'completed';
    }, { label: 'automated training job completion' });

    // 3. External app automation
    const appAuto = await app.request('/api/automation/execute', {
      method: 'POST',
      body: { prompt: 'launch external app app-echo-diag' }
    });
    assert.equal(appAuto.status, 200);
    assert.equal(appAuto.json.intent, 'external-app');
    assert.equal(appAuto.json.artifacts.run.status, 'exited');
    assert.equal(appAuto.json.artifacts.run.exitCode, 0);
    assert.match(appAuto.json.artifacts.run.stdout, /JARVIS_EXT_OK/);

    // 4. Full workspace readiness check (cross-domain)
    const readyAuto = await app.request('/api/automation/execute', {
      method: 'POST',
      body: { prompt: 'run full workspace readiness check' }
    });
    assert.equal(readyAuto.status, 200);
    assert.equal(readyAuto.json.intent, 'readiness');
    assert.equal(readyAuto.json.artifacts.devRun.exitCode, 0);
    assert.equal(readyAuto.json.artifacts.privacySummary.telemetryEventsCount, 0);

    // 5. Automation runs history persisted
    const runs = await app.request('/api/automation/runs');
    assert.equal(runs.status, 200);
    assert.ok(runs.json.length >= 4);
    assert.ok(runs.json.every((r) => Array.isArray(r.steps) && r.steps.length >= 2));
  } finally {
    await app.cleanup();
  }
});
