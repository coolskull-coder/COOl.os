import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import {
  createTestApp,
  removeDirWithRetry,
  startEphemeralHttpServer,
  waitUntil
} from './helpers/test-env.mjs';
import { findBrowserExecutable, launchHeadlessBrowser } from './helpers/cdp.mjs';

test('06-manager-companion-followup: 5 pre-installed coding agents & autonomous away-mode mission', async () => {
  const app = await createTestApp();
  try {
    const agentsRes = await app.request('/api/agents');
    assert.equal(agentsRes.status, 200);
    const agents = agentsRes.json.agents;
    assert.equal(agents.length, 5);

    const expectedIds = [
      'agent-architect',
      'agent-coder',
      'agent-reviewer',
      'agent-tester',
      'agent-sec-auditor'
    ];
    for (const id of expectedIds) {
      const found = agents.find((a) => a.id === id);
      assert.ok(found, `Expected pre-installed agent ${id}`);
      assert.equal(found.status, 'ready');
    }

    // Submit autonomous away-mode mission with notifyPhone enabled
    const submitRes = await app.request('/api/manager/missions', {
      method: 'POST',
      body: {
        title: 'Autonomous Telemetry Module',
        objective: 'Create telemetry helper module with automated tests and security verification',
        awayMode: true,
        notifyPhone: true,
        stepIntervalMs: 15
      }
    });
    assert.equal(submitRes.status, 201);
    assert.equal(submitRes.json.awayMode, true);
    assert.equal(submitRes.json.notifyPhone, true);
    assert.equal(submitRes.json.delegations.length, 5);

    const missionId = submitRes.json.id;
    const completed = await waitUntil(async () => {
      const r = await app.request(`/api/manager/missions/${missionId}`);
      return r.json?.status === 'completed' ? r.json : null;
    }, { timeoutMs: 10000, label: 'autonomous manager mission completion' });

    assert.equal(completed.status, 'completed');
    assert.ok(completed.completedAt);
    assert.ok(completed.delegations.every((d) => d.status === 'completed'));
    assert.ok(completed.artifacts.some((a) => a.type === 'dev-file'));
    assert.ok(completed.artifacts.some((a) => a.type === 'test-report' && a.exitCode === 0));
    assert.ok(completed.artifacts.some((a) => a.type === 'office-doc'));

    // Verify all 5 agents incremented tasksCompleted
    const afterAgents = await app.request('/api/agents');
    for (const id of expectedIds) {
      const found = afterAgents.json.agents.find((a) => a.id === id);
      assert.ok(found.tasksCompleted >= 1, `Expected ${id} tasksCompleted >= 1`);
    }

    // Verify automatic phone push notification was dispatched on mission completion
    const statusRes = await app.request('/api/companion/status');
    assert.equal(statusRes.status, 200);
    const completionNotif = statusRes.json.recentNotifications.find(
      (n) => n.type === 'push' && n.title.includes('Mission Completed')
    );
    assert.ok(completionNotif, 'Expected automatic push notification on mission completion');

    // Verify pause / resume / cancel lifecycle
    const slowRes = await app.request('/api/manager/missions', {
      method: 'POST',
      body: {
        title: 'Pausable Mission',
        objective: 'Verify pause resume cancel lifecycle cleanly',
        awayMode: true,
        notifyPhone: false,
        stepIntervalMs: 150
      }
    });
    assert.equal(slowRes.status, 201);

    const pauseRes = await app.request(`/api/manager/missions/${slowRes.json.id}/pause`, {
      method: 'POST',
      body: {}
    });
    assert.equal(pauseRes.status, 200);
    assert.equal(pauseRes.json.status, 'paused');

    const resumeRes = await app.request(`/api/manager/missions/${slowRes.json.id}/resume`, {
      method: 'POST',
      body: {}
    });
    assert.equal(resumeRes.status, 200);
    assert.equal(resumeRes.json.status, 'running');

    const cancelRes = await app.request(`/api/manager/missions/${slowRes.json.id}/cancel`, {
      method: 'POST',
      body: {}
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.status, 'cancelled');

    // Regression: pause during active in-flight mission + resume must complete ALL 5 delegations (zero skipped steps)
    const pauseResumeRes = await app.request('/api/manager/missions', {
      method: 'POST',
      body: {
        title: 'In-Flight Pause Resume Mission',
        objective: 'Ensure pausing mid-execution and resuming completes every single delegation',
        awayMode: true,
        notifyPhone: false,
        stepIntervalMs: 35
      }
    });
    assert.equal(pauseResumeRes.status, 201);
    const prId = pauseResumeRes.json.id;

    await waitUntil(async () => {
      const m = await app.request(`/api/manager/missions/${prId}`);
      return m.json?.delegations?.some((d) => d.status === 'running' || d.status === 'completed');
    }, { timeoutMs: 5000, label: 'in-flight delegation start before pause' });

    const prPaused = await app.request(`/api/manager/missions/${prId}/pause`, {
      method: 'POST',
      body: {}
    });
    assert.equal(prPaused.status, 200);
    assert.equal(prPaused.json.status, 'paused');

    const prResumed = await app.request(`/api/manager/missions/${prId}/resume`, {
      method: 'POST',
      body: {}
    });
    assert.equal(prResumed.status, 200);
    assert.equal(prResumed.json.status, 'running');

    const prCompleted = await waitUntil(async () => {
      const m = await app.request(`/api/manager/missions/${prId}`);
      return m.json?.status === 'completed' ? m.json : null;
    }, { timeoutMs: 10000, label: 'resumed mission full completion' });

    assert.equal(prCompleted.delegations.length, 5);
    assert.ok(
      prCompleted.delegations.every((d) => d.status === 'completed'),
      `Expected all 5 delegations completed after pause/resume, got: ${JSON.stringify(
        prCompleted.delegations.map((d) => ({ step: d.stepOrder, status: d.status }))
      )}`
    );
  } finally {
    await app.cleanup();
  }
});

test('06-manager-companion-followup: phone pairing, call/sms/push dispatch & air-gap relay blocking', async () => {
  const app = await createTestApp();
  const relayPayloads = [];
  const relayServer = await startEphemeralHttpServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        relayPayloads.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        relayPayloads.push(null);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ delivered: true }));
    });
  });

  try {
    const pairRes = await app.request('/api/companion/pair', {
      method: 'POST',
      body: {
        name: 'Pixel 9 Pro',
        phoneNumber: '+91 98765 43210',
        platform: 'android',
        relayUrl: `${relayServer.url}/relay`,
        autoFailoverOnShutdown: true
      }
    });
    assert.equal(pairRes.status, 201);
    assert.match(pairRes.json.pairingCode, /^\d{6}$/);
    assert.ok(pairRes.json.deviceToken && pairRes.json.deviceToken.length >= 32);
    assert.match(pairRes.json.phoneNumberMasked, /\*+3210$/);
    assert.ok(!pairRes.json.phoneNumberMasked.includes('98765'));

    // Status masks token (deviceToken must never appear in GET /api/companion/status)
    const statusRes = await app.request('/api/companion/status');
    assert.equal(statusRes.status, 200);
    assert.ok(!statusRes.text.includes(pairRes.json.deviceToken));

    // Dispatch call, sms, and push to loopback relay
    for (const type of ['call', 'sms', 'push']) {
      const nRes = await app.request('/api/companion/notify', {
        method: 'POST',
        body: {
          type,
          title: `Test ${type}`,
          message: `Checking ${type} channel`,
          priority: 'high',
          deviceId: pairRes.json.id
        }
      });
      assert.equal(nRes.status, 201);
      assert.equal(nRes.json.type, type);
      assert.equal(nRes.json.deliveryStatus, 'delivered_relay');
    }
    assert.equal(relayPayloads.length, 3);
    assert.deepEqual(
      relayPayloads.map((p) => p.type),
      ['call', 'sms', 'push']
    );

    // Pair external non-loopback relay and verify Air-Gap mode blocks outbound relay cleanly
    const extPair = await app.request('/api/companion/pair', {
      method: 'POST',
      body: {
        name: 'External Cloud Phone',
        phoneNumber: '+1 555 010 9988',
        platform: 'ios',
        relayUrl: 'https://relay.external-blocked.invalid/hook'
      }
    });
    assert.equal(extPair.status, 201);

    await app.request('/api/system/privacy', {
      method: 'PATCH',
      body: { airGapMode: true }
    });

    const blockedNotif = await app.request('/api/companion/notify', {
      method: 'POST',
      body: {
        type: 'push',
        title: 'Air-Gap Test',
        message: 'Should be blocked by privacy guard',
        deviceId: extPair.json.id
      }
    });
    assert.equal(blockedNotif.status, 201);
    assert.equal(blockedNotif.json.deliveryStatus, 'blocked_air_gap');

    const audit = await app.request('/api/system/privacy-audit');
    assert.ok(
      audit.json.recentLogs.some(
        (l) => l.category === 'phone-companion' && l.allowed === false && l.reason === 'AIR_GAP_BLOCKED'
      )
    );
  } finally {
    await relayServer.close();
    await app.cleanup();
  }
});

test('06-manager-companion-followup: PC shutdown failover snapshot & restart continuity', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-failover-'));
  let app1 = null;
  let app2 = null;

  try {
    app1 = await createApp({ dataDir, host: '127.0.0.1', port: 0 });

    // Pair a phone with autoFailoverOnShutdown enabled
    const pairRes = await fetch(`${app1.url}/api/companion/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Failover Backup Phone',
        phoneNumber: '+91 90000 11223',
        platform: 'android',
        autoFailoverOnShutdown: true
      })
    });
    assert.equal(pairRes.status, 201);

    // Explicit manual failover endpoint works
    const manualFailover = await fetch(`${app1.url}/api/companion/failover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'manual-check' })
    });
    assert.equal(manualFailover.status, 201);
    const manualJson = await manualFailover.json();
    assert.equal(manualJson.continuityReady, true);

    // Launch a slower autonomous mission so it is active when PC shuts down
    const activeMissionRes = await fetch(`${app1.url}/api/manager/missions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'In-Flight Continuity Mission',
        objective: 'Run long background verification across PC shutdown boundary',
        awayMode: true,
        notifyPhone: true,
        stepIntervalMs: 800
      })
    });
    assert.equal(activeMissionRes.status, 201);

    // Simulate clean PC shutdown via app1.close()
    await app1.close();
    app1 = null;

    const snapshotFile = path.join(dataDir, 'failover-snapshot.json');
    assert.ok(fs.existsSync(snapshotFile), 'Expected failover-snapshot.json on shutdown');
    const diskSnapshot = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
    assert.equal(diskSnapshot.reason, 'pc-shutdown');
    assert.equal(diskSnapshot.continuityReady, true);
    assert.ok(diskSnapshot.activeMissionCount >= 1);
    assert.ok(diskSnapshot.pairedDevices.length >= 1);

    // Restart server on the same dataDir and verify continuity endpoint
    app2 = await createApp({ dataDir, host: '127.0.0.1', port: 0 });
    const latestRes = await fetch(`${app2.url}/api/companion/failover/latest`);
    assert.equal(latestRes.status, 200);
    const latest = await latestRes.json();
    assert.equal(latest.reason, 'pc-shutdown');
    assert.equal(latest.continuityReady, true);
    assert.ok(latest.activeMissionCount >= 1);
    assert.ok(latest.state.activeMissions.length >= 1);
  } finally {
    if (app1) await app1.close().catch(() => {});
    if (app2) await app2.close().catch(() => {});
    removeDirWithRetry(dataDir);
  }
});

test('06-manager-companion-followup: minimal performance impact, /companion security headers & headless CDP UI', async () => {
  const browserExe = findBrowserExecutable();
  assert.ok(browserExe, 'Chrome or Edge must be installed for /companion CDP verification');

  const app = await createTestApp();
  const browser = await launchHeadlessBrowser();

  try {
    // 1. Minimal PC performance impact guardrail (< 256 MB RSS)
    const health = await app.request('/api/system/health');
    assert.equal(health.status, 200);
    assert.ok(
      health.json.process.rssMb < 256,
      `Expected lightweight RSS < 256 MB, got ${health.json.process.rssMb} MB`
    );

    // 2. GET /companion serves mobile-first HTML with strict security & CSP headers
    const compRes = await app.request('/companion');
    assert.equal(compRes.status, 200);
    assert.match(compRes.headers.get('content-type') || '', /text\/html/);
    assert.equal(compRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(compRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(compRes.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(compRes.headers.get('permissions-policy'));
    assert.ok((compRes.headers.get('content-security-policy') || '').includes("script-src 'self'"));

    // 3. Real CDP check on /companion page
    await browser.navigate(`${app.url}/companion`);
    await browser.waitFor(
      "document.querySelectorAll('#companion-agents-list [data-agent-id]').length === 5 && document.getElementById('agents-ready-count')?.textContent?.includes('5 ready')",
      { label: '5 pre-installed agents rendered on /companion' }
    );

    await browser.waitFor(
      "document.getElementById('companion-sse-badge')?.textContent?.includes('Connected')",
      { label: 'companion SSE connected' }
    );

    // Click Prepare Failover Snapshot button in UI
    await browser.evaluate("document.getElementById('companion-failover-btn').click()");
    await browser.waitFor(
      "document.getElementById('companion-failover-status')?.textContent?.includes('continuity-ready')",
      { label: 'companion failover UI status' }
    );

    // Zero inline style attributes, zero console/page/CSP errors, zero external CDNs
    const inlineCount = await browser.evaluate("document.querySelectorAll('[style]').length");
    assert.equal(inlineCount, 0);

    const diag = browser.getDiagnostics();
    assert.deepEqual(diag.consoleErrors, [], `Console errors: ${diag.consoleErrors.join('; ')}`);
    assert.deepEqual(diag.pageExceptions, [], `Page exceptions: ${diag.pageExceptions.join('; ')}`);
    assert.deepEqual(diag.cspOrLogErrors, [], `CSP/Log errors: ${diag.cspOrLogErrors.join('; ')}`);

    const externalRequests = diag.networkRequests.filter(
      (r) => !r.url.startsWith(app.url) && !r.url.startsWith('data:') && !r.url.startsWith('blob:') && r.url !== 'about:blank'
    );
    assert.deepEqual(externalRequests, []);
  } finally {
    await browser.close();
    await app.cleanup();
  }
});
