import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from './helpers/test-env.mjs';
import { findBrowserExecutable, launchHeadlessBrowser } from './helpers/cdp.mjs';

test('07-multios-vault: Payment & Personal data are hard-blocked and redacted from AI', async () => {
  const app = await createTestApp();
  try {
    // 1. Payment & UPI hard-blocked
    const payRes = await app.request('/api/vault/evaluate', {
      method: 'POST',
      body: { actor: 'jarvis-ai', action: 'browser.read', target: 'https://shop.local/checkout/upi' }
    });
    assert.equal(payRes.status, 200);
    assert.equal(payRes.json.status, 'denied_by_policy');
    assert.equal(payRes.json.category, 'payment');

    // Cannot override policy-blocked item
    const overrideRes = await app.request('/api/vault/resolve', {
      method: 'POST',
      body: { id: payRes.json.id, decision: 'allow_once' }
    });
    assert.equal(overrideRes.status, 403);

    // 2. Personal Vault hard-blocked
    const personalRes = await app.request('/api/vault/evaluate', {
      method: 'POST',
      body: { actor: 'jarvis-ai', action: 'file.read', target: 'C:/Users/Demo/PersonalVault/passport.pdf' }
    });
    assert.equal(personalRes.status, 200);
    assert.equal(personalRes.json.status, 'denied_by_policy');
    assert.equal(personalRes.json.category, 'personal');

    // 3. Redaction strips UPI, PAN, and secret tokens
    const redactRes = await app.request('/api/vault/redact', {
      method: 'POST',
      body: { text: 'Pay alice@okaxis with PAN ABCDE1234F and password=supersecret' }
    });
    assert.equal(redactRes.status, 200);
    assert.ok(redactRes.json.redacted.includes('[REDACTED_UPI_ID]'));
    assert.ok(redactRes.json.redacted.includes('[REDACTED_PAN]'));
    assert.ok(redactRes.json.redacted.includes('password=[REDACTED_SECRET]'));
    assert.ok(!redactRes.json.redacted.includes('alice@okaxis'));
    assert.ok(!redactRes.json.redacted.includes('supersecret'));

    // 4. Normal workspace action asks permission and can be allowed once
    const askRes = await app.request('/api/vault/evaluate', {
      method: 'POST',
      body: { actor: 'jarvis-ai', action: 'file.write', target: 'workspace/hello.js' }
    });
    assert.equal(askRes.status, 200);
    assert.equal(askRes.json.status, 'pending');

    const approveRes = await app.request('/api/vault/resolve', {
      method: 'POST',
      body: { id: askRes.json.id, decision: 'allow_once' }
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.json.status, 'allow_once');
  } finally {
    await app.close();
  }
});

test('07-multios-vault: 4-Split Multi-OS panes, Desk Modes, and New-Dev beginner hints', async () => {
  const app = await createTestApp();
  try {
    const capsRes = await app.request('/api/multios/capabilities');
    assert.equal(capsRes.status, 200);
    assert.deepEqual(
      capsRes.json.panes.map((p) => p.id),
      ['windows', 'linux', 'mobile', 'raspberry-pi']
    );
    assert.deepEqual(
      capsRes.json.deskModes.map((m) => m.id),
      ['dev', 'new-dev', 'hacker', 'office']
    );

    // Switch to new-dev mode
    const modeRes = await app.request('/api/multios/state', {
      method: 'PATCH',
      body: { deskMode: 'new-dev', layout: '4-split' }
    });
    assert.equal(modeRes.status, 200);
    assert.equal(modeRes.json.deskMode, 'new-dev');
    assert.equal(modeRes.json.layout, '4-split');

    // Execute safe command in linux pane and verify beginnerHint
    const execRes = await app.request('/api/multios/exec', {
      method: 'POST',
      body: { paneId: 'linux', command: 'node -v', initiatedBy: 'user' }
    });
    assert.equal(execRes.status, 200);
    assert.equal(execRes.json.exitCode, 0);
    assert.match(execRes.json.stdout, /^v\d+\./);
    assert.ok(execRes.json.beginnerHint && execRes.json.beginnerHint.includes('Linux'));

    // Payment command blocked
    const blockedExec = await app.request('/api/multios/exec', {
      method: 'POST',
      body: { paneId: 'windows', command: 'node -e "console.log(\'upi\')"', initiatedBy: 'user' }
    });
    assert.equal(blockedExec.status, 403);
  } finally {
    await app.close();
  }
});

test('07-multios-vault: Browser E2E renders 4-Split Multi-OS grid and blocks PersonalVault', async (t) => {
  const exe = findBrowserExecutable();
  if (!exe) {
    t.skip('No Chromium/Edge/Chrome executable found on host');
    return;
  }

  const app = await createTestApp();
  const browser = await launchHeadlessBrowser();
  try {
    await browser.navigate(app.url);
    await browser.waitFor(
      "document.readyState === 'complete' && Boolean(document.getElementById('tab-multios')) && document.getElementById('privacy-status-badge')?.textContent?.includes('Zero Telemetry')",
      { label: 'Jarvis OS shell and bootstrap ready' }
    );

    await browser.evaluate(`(() => {
      document.getElementById('tab-multios').click();
      return true;
    })()`);

    await browser.waitFor("document.querySelectorAll('#multios-split-grid .multios-pane').length === 4", {
      label: '4-split OS panes rendered'
    });

    const paneCount = await browser.evaluate("document.querySelectorAll('#multios-split-grid .multios-pane').length");
    assert.equal(paneCount, 4);

    // Test PersonalVault policy check in UI
    await browser.evaluate(`(() => {
      const input = document.getElementById('vault-test-target');
      input.value = 'PersonalVault/aadhaar.pdf';
      document.getElementById('vault-test-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      return true;
    })()`);

    await browser.waitFor("(document.getElementById('vault-test-result')?.textContent || '').includes('HARD BLOCKED')", {
      label: 'PersonalVault hard-block message shown'
    });
    const resultText = await browser.evaluate("document.getElementById('vault-test-result').textContent");
    assert.ok(resultText.includes('HARD BLOCKED'));

    const diag = browser.getDiagnostics();
    assert.equal(diag.consoleErrors.length, 0, `Unexpected console errors: ${JSON.stringify(diag.consoleErrors)}`);
    assert.equal(diag.pageExceptions.length, 0, `Unexpected page exceptions: ${JSON.stringify(diag.pageExceptions)}`);
    assert.equal(diag.cspOrLogErrors.length, 0, `Unexpected CSP errors: ${JSON.stringify(diag.cspOrLogErrors)}`);
  } finally {
    await browser.close();
    await app.close();
  }
});
