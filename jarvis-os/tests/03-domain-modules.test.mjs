import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp, startEphemeralHttpServer } from './helpers/test-env.mjs';

test('03-domain-modules: Dev workspace path-traversal jail, CRUD, diagnostics & real node --test run', async () => {
  const app = await createTestApp();
  try {
    for (const badPath of ['../../etc/passwd', '../secret.txt', 'C:\\Windows\\win.ini', 'sub/../../outside.js']) {
      const readTraversal = await app.request(`/api/dev/file?path=${encodeURIComponent(badPath)}`);
      assert.equal(readTraversal.status, 403, `Expected 403 for read ${badPath}`);
      assert.equal(readTraversal.json.code, 'PATH_OUTSIDE_WORKSPACE');

      const writeTraversal = await app.request('/api/dev/file', {
        method: 'PUT',
        body: { path: badPath, content: 'x' }
      });
      assert.equal(writeTraversal.status, 403, `Expected 403 for write ${badPath}`);
    }

    const writeMod = await app.request('/api/dev/file', {
      method: 'PUT',
      body: {
        path: 'utils/math.mjs',
        content: 'export function square(n) { return n * n; }\n'
      }
    });
    assert.equal(writeMod.status, 200);

    const writeTest = await app.request('/api/dev/file', {
      method: 'PUT',
      body: {
        path: 'utils/math.test.mjs',
        content:
          "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { square } from './math.mjs';\ntest('square', () => { assert.equal(square(9), 81); });\n"
      }
    });
    assert.equal(writeTest.status, 200);

    const readMod = await app.request('/api/dev/file?path=utils/math.mjs');
    assert.equal(readMod.status, 200);
    assert.match(readMod.json.content, /square/);

    const diagOk = await app.request('/api/dev/diagnostics', {
      method: 'POST',
      body: { path: 'utils/math.mjs' }
    });
    assert.equal(diagOk.status, 200);
    assert.equal(diagOk.json.valid, true);

    const runTest = await app.request('/api/dev/run', {
      method: 'POST',
      body: { path: 'utils/math.test.mjs', mode: 'test' }
    });
    assert.equal(runTest.status, 200);
    assert.equal(runTest.json.exitCode, 0);
    assert.equal(runTest.json.timedOut, false);

    // Also verify failing test exits non-zero and mode:'run' captures stdout accurately
    await app.request('/api/dev/file', {
      method: 'PUT',
      body: {
        path: 'utils/math-fail.test.mjs',
        content:
          "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('fail', () => { assert.equal(1, 2); });\n"
      }
    });
    const failRun = await app.request('/api/dev/run', {
      method: 'POST',
      body: { path: 'utils/math-fail.test.mjs', mode: 'test' }
    });
    assert.equal(failRun.status, 200);
    assert.notEqual(failRun.json.exitCode, 0);

    await app.request('/api/dev/file', {
      method: 'PUT',
      body: {
        path: 'utils/print-square.mjs',
        content: "import { square } from './math.mjs';\nconsole.log('SQUARE_OUT=' + square(9));\n"
      }
    });
    const scriptRun = await app.request('/api/dev/run', {
      method: 'POST',
      body: { path: 'utils/print-square.mjs', mode: 'run' }
    });
    assert.equal(scriptRun.status, 200);
    assert.equal(scriptRun.json.exitCode, 0);
    assert.match(scriptRun.json.stdout, /SQUARE_OUT=81/);
  } finally {
    await app.cleanup();
  }
});

test('03-domain-modules: Designer artboard update, layout preset, valid SVG & CSS tokens export', async () => {
  const app = await createTestApp();
  try {
    const list = await app.request('/api/designer/artboards');
    assert.equal(list.status, 200);
    assert.ok(list.json.length >= 1);
    const id = list.json[0].id;

    const updated = await app.request(`/api/designer/artboards/${id}`, {
      method: 'PUT',
      body: {
        name: 'Swiss Precision Grid',
        width: 1280,
        height: 760
      }
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.width, 1280);

    const preset = await app.request(`/api/designer/artboards/${id}/preset`, {
      method: 'POST',
      body: { preset: 'dashboard-cards', title: 'Jarvis Telemetry <Safe>' }
    });
    assert.equal(preset.status, 200);
    assert.ok(preset.json.elements.length >= 6);

    const svgRes = await app.request(`/api/designer/artboards/${id}/export?format=svg`);
    assert.equal(svgRes.status, 200);
    assert.match(svgRes.headers.get('content-type') || '', /image\/svg\+xml/);
    assert.match(svgRes.text, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(svgRes.text, /Jarvis Telemetry &lt;Safe&gt;/);
    assert.match(svgRes.text, /<\/svg>$/);

    const cssRes = await app.request(`/api/designer/artboards/${id}/export?format=css`);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get('content-type') || '', /text\/css/);
    assert.match(cssRes.text, /^:root \{/);
    assert.match(cssRes.text, /--artboard-width: 1280px;/);
  } finally {
    await app.cleanup();
  }
});

test('03-domain-modules: Office markdown doc, reactive AST formulas (=SUM/=AVG/#CYCLE!/#DIV/0!) & exports', async () => {
  const app = await createTestApp();
  try {
    const docRes = await app.request('/api/office/docs', {
      method: 'POST',
      body: {
        id: 'doc-q1-review',
        title: 'Q1 Executive Review',
        category: 'executive',
        markdown: '# Q1 Executive Review\n\n- Zero telemetry verified.\n'
      }
    });
    assert.equal(docRes.status, 200);

    const mdExport = await app.request('/api/office/docs/doc-q1-review/export?format=md');
    assert.equal(mdExport.status, 200);
    assert.match(mdExport.headers.get('content-type') || '', /text\/markdown/);
    assert.match(mdExport.text, /# Q1 Executive Review/);

    // Evaluate formulas directly (including cycles and division by zero)
    const evalRes = await app.request('/api/office/sheets/evaluate', {
      method: 'POST',
      body: {
        cells: {
          A1: 'Budget',
          B1: '100',
          B2: '200',
          B3: '300',
          B4: '=SUM(B1:B3)',
          B5: '=AVG(B1:B3)',
          B6: '=ROUND(B5/3, 2)',
          C1: '=C2+1',
          C2: '=C1+1',
          D1: '=B1/0'
        }
      }
    });
    assert.equal(evalRes.status, 200);
    assert.equal(evalRes.json.computedCells.B4.value, 600);
    assert.equal(evalRes.json.computedCells.B5.value, 200);
    assert.equal(evalRes.json.computedCells.B6.value, 66.67);
    assert.equal(evalRes.json.computedCells.C1.error, '#CYCLE!');
    assert.equal(evalRes.json.computedCells.C2.error, '#CYCLE!');
    assert.equal(evalRes.json.computedCells.D1.error, '#DIV/0!');

    // Save sheet and export CSV & JSON
    const savedSheet = await app.request('/api/office/sheets', {
      method: 'POST',
      body: {
        id: 'sheet-test-ops',
        title: 'Ops Metrics',
        cols: 3,
        rows: 5,
        cells: {
          A1: 'Metric',
          B1: '10',
          B2: '20',
          B3: '30',
          B4: '=SUM(B1:B3)',
          B5: '=AVG(B1:B3)'
        }
      }
    });
    assert.equal(savedSheet.status, 200);
    assert.equal(savedSheet.json.computedCells.B4.value, 60);
    assert.equal(savedSheet.json.computedCells.B5.value, 20);

    const csvRes = await app.request('/api/office/sheets/sheet-test-ops/export?format=csv');
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type') || '', /text\/csv/);
    assert.match(csvRes.text, /,60/);
    assert.match(csvRes.text, /,20/);

    const jsonRes = await app.request('/api/office/sheets/sheet-test-ops/export?format=json');
    assert.equal(jsonRes.status, 200);
    assert.equal(jsonRes.json.computedCells.B4.value, 60);
  } finally {
    await app.cleanup();
  }
});

test('03-domain-modules: Security scope guard, port scan, header audit, crypto inspection & report', async () => {
  const app = await createTestApp();
  const targetServer = await startEphemeralHttpServer((req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/plain',
      'X-Content-Type-Options': 'nosniff',
      Server: 'MockServer/1.0'
    });
    res.end('ok');
  });

  try {
    // 1. Scope guard rejects unauthorized external target
    const unauthPort = await app.request('/api/security/scan-ports', {
      method: 'POST',
      body: { host: 'example.com', ports: [80, 443], authorized: true }
    });
    assert.equal(unauthPort.status, 403);
    assert.equal(unauthPort.json.code, 'AUTHORIZATION_REQUIRED');

    const unauthHeaders = await app.request('/api/security/audit-headers', {
      method: 'POST',
      body: { url: 'https://example.com', authorized: true }
    });
    assert.equal(unauthHeaders.status, 403);
    assert.equal(unauthHeaders.json.code, 'AUTHORIZATION_REQUIRED');

    // Also rejects loopback if authorized !== true
    const missingConsent = await app.request('/api/security/scan-ports', {
      method: 'POST',
      body: { host: '127.0.0.1', ports: [targetServer.port], authorized: false }
    });
    assert.equal(missingConsent.status, 403);
    assert.equal(missingConsent.json.code, 'AUTHORIZATION_REQUIRED');

    // 2. Real port scan detects open ephemeral server port
    const portScan = await app.request('/api/security/scan-ports', {
      method: 'POST',
      body: { host: '127.0.0.1', ports: [targetServer.port], authorized: true }
    });
    assert.equal(portScan.status, 200);
    assert.equal(portScan.json.openPorts.length, 1);
    assert.equal(portScan.json.openPorts[0].port, targetServer.port);

    // 3. Header audit detects missing CSP/XFO/Referrer/Permissions on mock server vs 100% on Jarvis OS itself
    const mockAudit = await app.request('/api/security/audit-headers', {
      method: 'POST',
      body: { url: targetServer.url, authorized: true }
    });
    assert.equal(mockAudit.status, 200);
    assert.ok(mockAudit.json.score < mockAudit.json.maxScore);
    const cspFinding = mockAudit.json.findings.find((f) => f.header === 'content-security-policy');
    assert.equal(cspFinding.status, 'fail');

    const selfAudit = await app.request('/api/security/audit-headers', {
      method: 'POST',
      body: { url: app.url, authorized: true }
    });
    assert.equal(selfAudit.status, 200);
    assert.equal(selfAudit.json.score, selfAudit.json.maxScore);

    // 4. Crypto inspection: password entropy, alg:none JWT, SHA-256/512
    const pwRes = await app.request('/api/security/inspect-crypto', {
      method: 'POST',
      body: { mode: 'password', input: 'Tr0ub4dor&Jarvis!2026' }
    });
    assert.equal(pwRes.status, 200);
    assert.ok(pwRes.json.entropyBits >= 75);
    assert.equal(pwRes.json.strengthGrade, 'strong');

    const headerB64 = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payloadB64 = Buffer.from(JSON.stringify({ user: 'admin' })).toString('base64url');
    const jwtRes = await app.request('/api/security/inspect-crypto', {
      method: 'POST',
      body: { mode: 'jwt', input: `${headerB64}.${payloadB64}.` }
    });
    assert.equal(jwtRes.status, 200);
    assert.equal(jwtRes.json.riskLevel, 'critical');
    assert.ok(jwtRes.json.warnings.some((w) => w.code === 'JWT_ALG_NONE'));

    const hashRes = await app.request('/api/security/inspect-crypto', {
      method: 'POST',
      body: { mode: 'hash', input: 'jarvis-os' }
    });
    assert.equal(hashRes.status, 200);
    assert.equal(hashRes.json.sha256.length, 64);
    assert.equal(hashRes.json.sha512.length, 128);

    // 5. Generate & persist report
    const reportRes = await app.request('/api/security/report', {
      method: 'POST',
      body: {
        target: '127.0.0.1',
        portScan: portScan.json,
        headerAudit: mockAudit.json,
        cryptoFindings: jwtRes.json
      }
    });
    assert.equal(reportRes.status, 201);
    assert.match(reportRes.json.markdownReport, /# Jarvis Security Audit Report/);

    const reportsList = await app.request('/api/security/reports');
    assert.equal(reportsList.status, 200);
    assert.ok(reportsList.json.some((r) => r.id === reportRes.json.id));
  } finally {
    await targetServer.close();
    await app.cleanup();
  }
});
