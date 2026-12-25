import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createTestApp, waitUntil } from './helpers/test-env.mjs';

test('01-core-api-and-r4: health, strict security headers, zero-telemetry defaults & SSE', async () => {
  const app = await createTestApp();
  try {
    const health = await app.request('/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.json, { ok: true, name: 'Jarvis OS', version: '1.0.0' });

    const htmlRes = await app.request('/');
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(htmlRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(htmlRes.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(htmlRes.headers.get('permissions-policy'));
    const csp = htmlRes.headers.get('content-security-policy');
    assert.ok(csp && csp.includes("default-src 'self'") && csp.includes("script-src 'self'"));

    const audit = await app.request('/api/system/privacy-audit');
    assert.equal(audit.status, 200);
    assert.equal(audit.json.telemetryEventsCount, 0);
    assert.equal(audit.json.externalCdnCount, 0);
    assert.equal(audit.json.settings.telemetryEnabled, false);
    assert.equal(audit.json.settings.zeroBloatMode, true);
    assert.equal(audit.json.settings.airGapMode, false);

    // SSE endpoint emits connected event promptly
    const ac = new AbortController();
    const sseRes = await fetch(`${app.url}/api/events`, { signal: ac.signal });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
    const reader = sseRes.body.getReader();
    const { value } = await reader.read();
    const chunk = new TextDecoder().decode(value);
    assert.match(chunk, /event:\s*connected/);
    ac.abort();
    await reader.cancel().catch(() => {});
  } finally {
    await app.cleanup();
  }
});

test('01-core-api-and-r4: air-gap mode blocks outbound non-loopback URLs and logs audit entry', async () => {
  const app = await createTestApp();
  try {
    const patchRes = await app.request('/api/system/privacy', {
      method: 'PATCH',
      body: { airGapMode: true }
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.json.airGapMode, true);

    // Add a non-loopback custom AI provider and route explicitly to it
    const addProv = await app.request('/api/ai/providers', {
      method: 'POST',
      body: {
        name: 'Blocked External Endpoint',
        kind: 'openai-compat',
        baseUrl: 'https://blocked-external.invalid/v1',
        model: 'test-model',
        tier: 'custom',
        region: 'GLOBAL',
        priority: 1,
        enabled: true
      }
    });
    assert.equal(addProv.status, 201);

    const routeRes = await app.request('/api/ai/route', {
      method: 'POST',
      body: {
        prompt: 'Attempt blocked outbound request',
        preferredProviderId: addProv.json.id
      }
    });
    // Preferred external provider is blocked by Air-Gap, falls back to local-jarvis-core
    assert.equal(routeRes.status, 200);
    assert.equal(routeRes.json.selectedProviderId, 'local-jarvis-core');
    assert.equal(routeRes.json.fallbackUsed, true);
    assert.equal(routeRes.json.attempts[0].ok, false);
    assert.equal(routeRes.json.attempts[0].error, 'AIR_GAP_BLOCKED');

    // Also authorize an external host in Security and confirm audit-headers returns 403 AIR_GAP_BLOCKED
    await app.request('/api/security/targets', {
      method: 'POST',
      body: { host: 'blocked-external.invalid', label: 'Test External', authorized: true }
    });
    const secAudit = await app.request('/api/security/audit-headers', {
      method: 'POST',
      body: { url: 'https://blocked-external.invalid/', authorized: true }
    });
    assert.equal(secAudit.status, 403);
    assert.equal(secAudit.json.code, 'AIR_GAP_BLOCKED');

    const audit = await app.request('/api/system/privacy-audit');
    assert.equal(audit.status, 200);
    assert.ok(audit.json.blockedRequests >= 2);
    const blockedLog = audit.json.recentLogs.find(
      (entry) => entry.allowed === false && entry.reason === 'AIR_GAP_BLOCKED'
    );
    assert.ok(blockedLog, 'Expected blocked entry in network_audit');
  } finally {
    await app.cleanup();
  }
});

test('01-core-api-and-r4: direct-process isolation metrics & OS pain-points matrix', async () => {
  const app = await createTestApp();
  try {
    const health = await app.request('/api/system/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.isolationMode, 'direct-process-sandbox');
    assert.ok(health.json.process.pid > 0);
    assert.ok(health.json.overheadComparison.jarvisDirectProcessRssMb < 512);
    assert.ok(health.json.overheadComparison.ioOverheadReductionPct > 50);
    assert.equal(health.json.privacySummary.telemetryEventsCount, 0);

    const matrix = await app.request('/api/system/os-solutions');
    assert.equal(matrix.status, 200);
    assert.equal(matrix.json.isolationMode, 'direct-process-sandbox');
    assert.equal(matrix.json.allVerified, true);
    const ids = matrix.json.solutions.map((s) => s.id);
    for (const expectedId of [
      'bloatware_telemetry',
      'ui_inconsistency',
      'vm_io_overhead',
      'cross_platform_fragmentation',
      'legacy_app_lockin'
    ]) {
      assert.ok(ids.includes(expectedId), `Missing OS solution: ${expectedId}`);
    }
  } finally {
    await app.cleanup();
  }
});

test('01-core-api-and-r4: external app launcher lifecycle (register, launch, capture stdout/stderr, stop without orphans)', async () => {
  const app = await createTestApp();
  try {
    // Built-in apps cannot be deleted
    const delBuiltin = await app.request('/api/apps/app-echo-diag', { method: 'DELETE' });
    assert.equal(delBuiltin.status, 400);
    assert.equal(delBuiltin.json.code, 'BUILTIN_PROTECTED');

    // Register a custom Node external app that writes both stdout and stderr and exits 0
    const customApp = await app.request('/api/apps', {
      method: 'POST',
      body: {
        name: 'Custom Diag CLI',
        command: process.execPath,
        args: ['-e', "console.log('CUSTOM_STDOUT_LINE'); console.error('CUSTOM_STDERR_LINE');"],
        category: 'private',
        description: 'Black-box test external CLI'
      }
    });
    assert.equal(customApp.status, 201);
    const appId = customApp.json.id;

    const launchRes = await app.request(`/api/apps/${appId}/launch`, {
      method: 'POST',
      body: {}
    });
    assert.equal(launchRes.status, 201);
    assert.ok(launchRes.json.pid > 0);

    const finishedRun = await waitUntil(async () => {
      const r = await app.request(`/api/apps/runs/${launchRes.json.runId}`);
      return r.json?.status !== 'running' ? r.json : null;
    }, { label: 'custom external app exit' });

    assert.equal(finishedRun.status, 'exited');
    assert.equal(finishedRun.exitCode, 0);
    assert.match(finishedRun.stdout, /CUSTOM_STDOUT_LINE/);
    assert.match(finishedRun.stderr, /CUSTOM_STDERR_LINE/);
    assert.ok(typeof finishedRun.durationMs === 'number' && finishedRun.durationMs >= 0);

    // Register a long-running child process and verify deterministic stop + no orphan
    const longApp = await app.request('/api/apps', {
      method: 'POST',
      body: {
        name: 'Long Running Worker',
        command: process.execPath,
        args: ['-e', "console.log('WORKER_READY'); setInterval(() => {}, 1000);"]
      }
    });
    assert.equal(longApp.status, 201);

    const longLaunch = await app.request(`/api/apps/${longApp.json.id}/launch`, {
      method: 'POST',
      body: { timeoutMs: 30000 }
    });
    assert.equal(longLaunch.status, 201);
    const workerPid = longLaunch.json.pid;
    assert.ok(workerPid > 0);

    await waitUntil(async () => {
      const r = await app.request(`/api/apps/runs/${longLaunch.json.runId}`);
      return r.json?.stdout?.includes('WORKER_READY');
    }, { label: 'long-running worker stdout' });

    const stopRes = await app.request(`/api/apps/runs/${longLaunch.json.runId}/stop`, {
      method: 'POST'
    });
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.json.status, 'stopped');

    // Confirm OS process is truly gone
    assert.throws(() => process.kill(workerPid, 0), { code: 'ESRCH' });

    // Delete custom app cleanly
    const delRes = await app.request(`/api/apps/${longApp.json.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.deleted, true);

    // Verify a static path traversal attempt is rejected (backslash escape %5c triggers 403 PATH_OUTSIDE_WORKSPACE)
    const traversalRes = await app.request('/..%5cpackage.json');
    assert.equal(traversalRes.status, 403);
    assert.equal(traversalRes.json.code, 'PATH_OUTSIDE_WORKSPACE');
    assert.ok(fs.existsSync(path.join(app.dataDir, 'jarvis.db')));
  } finally {
    await app.cleanup();
  }
});
