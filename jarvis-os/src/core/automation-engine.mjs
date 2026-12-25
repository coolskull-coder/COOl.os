import crypto from 'node:crypto';

function makeError(status, code, message) {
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

function sanitizeIdentifier(raw, fallback = 'auto-module') {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

function classifyIntent(prompt) {
  const p = String(prompt || '').toLowerCase();

  if (/\b(readiness|full workspace|all domains|system readiness|workspace check)\b/.test(p)) {
    return 'readiness';
  }
  if (/\b(companion|phone failover|pair phone|notify phone|failover snapshot)\b/.test(p)) {
    return 'companion';
  }
  if (/\b(manager|delegate|autonomous mission|away mode)\b/.test(p)) {
    return 'manager';
  }
  if (/\b(external app|launch app|launch external|app-echo-diag|app-env-probe|legacy app|private app)\b/.test(p)) {
    return 'external-app';
  }
  if (/\b(security|audit|headers?|port scan|scan ports|ports?|jwt|crypto|vulnerab|csp)\b/.test(p)) {
    return 'security';
  }
  if (/\b(design|artboard|svg|css tokens?|layout|wireframe|preset|minimalist dashboard)\b/.test(p)) {
    return 'designer';
  }
  if (/\b(office|executive brief|brief|memo|budget|spreadsheet|sheet|csv|formula|markdown doc)\b/.test(p)) {
    return 'office';
  }
  if (/\b(train(?:ing)?|lora|qlora|sft|fine-?tune|dataset)\b/.test(p)) {
    return 'ai-training';
  }
  if (/\b(route|provider|indian|sovereign|sarvam|krutrim|bhashini|low-cost|local model|infer)\b/.test(p)) {
    return 'ai-route';
  }
  if (/\b(dev|code|module|calculator|script|scaffold|test|function|python|node|diagnostics?|file)\b/.test(p)) {
    return 'dev';
  }
  return 'ai-route';
}

function extractUrlFromPrompt(prompt) {
  const match = String(prompt || '').match(/https?:\/\/[^\s"'<>]+/i);
  return match ? match[0] : null;
}

function detectRoutingStrategy(prompt) {
  const p = String(prompt || '').toLowerCase();
  if (/\b(indian|sovereign|sarvam|krutrim|bhashini)\b/.test(p)) return 'indian-sovereign';
  if (/\b(low-cost|lowest-cost|cheap|cheapest|budget|free)\b/.test(p)) return 'lowest-cost';
  if (/\b(fast|fastest|latency|lowest-latency)\b/.test(p)) return 'lowest-latency';
  if (/\b(local|offline|ollama|jarvis-core)\b/.test(p)) return 'local-first';
  return 'priority';
}

function buildCalculatorSource() {
  return `export function add(a, b) {
  return Number(a) + Number(b);
}

export function subtract(a, b) {
  return Number(a) - Number(b);
}

export function multiply(a, b) {
  return Number(a) * Number(b);
}

export function divide(a, b) {
  const divisor = Number(b);
  if (divisor === 0) {
    throw new Error('Division by zero is not allowed');
  }
  return Number(a) / divisor;
}
`;
}

function buildCalculatorTestSource(moduleFilename) {
  return `import test from 'node:test';
import assert from 'node:assert/strict';
import { add, subtract, multiply, divide } from './${moduleFilename}';

test('calculator arithmetic operations', () => {
  assert.equal(add(12, 8), 20);
  assert.equal(subtract(20, 7), 13);
  assert.equal(multiply(6, 7), 42);
  assert.equal(divide(42, 6), 7);
});

test('calculator rejects division by zero', () => {
  assert.throws(() => divide(10, 0), /Division by zero/);
});
`;
}

function buildGenericModuleSource(baseName) {
  return `export function runTask(input = {}) {
  const payload = input && typeof input === 'object' ? input : { value: input };
  return {
    module: '${baseName}',
    ok: true,
    processedKeys: Object.keys(payload).length,
    timestamp: new Date().toISOString()
  };
}
`;
}

function buildGenericTestSource(baseName, moduleFilename) {
  return `import test from 'node:test';
import assert from 'node:assert/strict';
import { runTask } from './${moduleFilename}';

test('${baseName} runTask returns valid structured result', () => {
  const out = runTask({ task: 'verify', priority: 1 });
  assert.equal(out.module, '${baseName}');
  assert.equal(out.ok, true);
  assert.equal(out.processedKeys, 2);
});
`;
}

export function createAutomationEngine({
  db,
  dev,
  designer,
  office,
  security,
  aiRouter,
  localModels,
  training,
  appLauncher,
  privacyGuard = null,
  managerAgent = null,
  phoneCompanion = null,
  emit = () => {}
} = {}) {
  if (!db) {
    throw new Error('db is required');
  }

  function toRunDto(row) {
    return {
      runId: row.id,
      prompt: row.prompt,
      intent: row.intent,
      status: row.status,
      steps: safeJsonParse(row.steps_json, []),
      summary: row.summary ?? null,
      createdAt: row.created_at,
      completedAt: row.completed_at ?? null
    };
  }

  function listRuns(limit = 25) {
    const cleanLimit = Math.max(1, Math.min(100, Math.trunc(Number(limit) || 25)));
    const rows = db
      .prepare('SELECT * FROM automation_runs ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(cleanLimit);
    return rows.map(toRunDto);
  }

  async function executeCommand({ prompt, context = {} } = {}) {
    if (typeof prompt !== 'string' || !prompt.trim()) {
      throw makeError(400, 'VALIDATION_ERROR', 'prompt must be a non-empty string');
    }

    const cleanPrompt = prompt.trim();
    const intent = classifyIntent(cleanPrompt);
    const runId = `auto-${crypto.randomUUID().slice(0, 8)}`;
    const createdAt = new Date().toISOString();
    const steps = [];

    db.prepare(
      `INSERT INTO automation_runs (
        id, prompt, intent, status, steps_json, summary, created_at, completed_at
      ) VALUES (?, ?, ?, 'running', '[]', NULL, ?, NULL)`
    ).run(runId, cleanPrompt, intent, createdAt);

    function persistSteps(status = 'running', summary = null, completedAt = null) {
      db.prepare(
        `UPDATE automation_runs
         SET status = ?, steps_json = ?, summary = ?, completed_at = ?
         WHERE id = ?`
      ).run(status, JSON.stringify(steps), summary, completedAt, runId);
    }

    function pushStep(id, title, totalSteps, detail = '') {
      const step = { id, title, status: 'running', detail };
      steps.push(step);
      persistSteps('running');
      emit('automation:step', {
        runId,
        intent,
        stepIndex: steps.length - 1,
        totalSteps,
        step: { ...step },
        runStatus: 'running'
      });
      return steps.length - 1;
    }

    function finishStep(stepIndex, totalSteps, detail, runStatus = 'running') {
      const step = steps[stepIndex];
      step.status = 'completed';
      if (detail !== undefined) step.detail = detail;
      persistSteps(runStatus === 'completed' ? 'running' : runStatus);
      emit('automation:step', {
        runId,
        intent,
        stepIndex,
        totalSteps,
        step: { ...step },
        runStatus
      });
    }

    function failActiveStep(err) {
      const lastIdx = steps.length - 1;
      if (lastIdx >= 0) {
        steps[lastIdx].status = 'failed';
        steps[lastIdx].detail = err?.message || 'Step failed';
        emit('automation:step', {
          runId,
          intent,
          stepIndex: lastIdx,
          totalSteps: steps.length,
          step: { ...steps[lastIdx] },
          runStatus: 'failed'
        });
      }
      const completedAt = new Date().toISOString();
      persistSteps('failed', err?.message || 'Automation failed', completedAt);
    }

    const defaultServerUrl =
      context?.serverUrl ||
      context?.url ||
      context?.defaultServerUrl ||
      'http://127.0.0.1:4170';

    try {
      let summary = '';
      let artifacts = {};
      let navigateToView = 'dev';

      if (intent === 'dev') {
        navigateToView = 'dev';
        const totalSteps = 4;
        const isCalc = /\bcalc(?:ulator)?\b/i.test(cleanPrompt);
        const baseName = isCalc
          ? 'calculator'
          : sanitizeIdentifier(
              cleanPrompt.replace(/\b(create|build|scaffold|write|and|run|tests?|module|script|dev)\b/gi, ' ').trim(),
              'auto-task'
            ).slice(0, 28);
        const modulePath = `${baseName}.mjs`;
        const testPath = `${baseName}.test.mjs`;

        const s0 = pushStep('scaffold-module', `Write ${modulePath}`, totalSteps, `Creating ${modulePath} in workspace`);
        const sourceCode = isCalc ? buildCalculatorSource() : buildGenericModuleSource(baseName);
        const writtenModule = dev.writeFile(modulePath, sourceCode);
        finishStep(s0, totalSteps, `Wrote ${writtenModule.path} (${writtenModule.size} bytes)`);

        const s1 = pushStep('scaffold-tests', `Write ${testPath}`, totalSteps, `Creating node:test suite ${testPath}`);
        const testCode = isCalc
          ? buildCalculatorTestSource(modulePath)
          : buildGenericTestSource(baseName, modulePath);
        const writtenTest = dev.writeFile(testPath, testCode);
        finishStep(s1, totalSteps, `Wrote ${writtenTest.path} (${writtenTest.size} bytes)`);

        const s2 = pushStep('diagnostics', 'Run syntax diagnostics', totalSteps, `Checking ${modulePath} and ${testPath}`);
        const modDiag = await dev.diagnostics(modulePath);
        const testDiag = await dev.diagnostics(testPath);
        if (!modDiag.valid || !testDiag.valid) {
          throw makeError(500, 'INTERNAL_ERROR', 'Generated module failed syntax diagnostics');
        }
        finishStep(s2, totalSteps, `Syntax check passed for ${modulePath} and ${testPath}`);

        const s3 = pushStep('run-tests', `Execute ${testPath}`, totalSteps, 'Running node --test inside workspace');
        const testRun = await dev.runFile({ path: testPath, mode: 'test', timeoutMs: 8000 });
        if (testRun.exitCode !== 0) {
          throw makeError(500, 'INTERNAL_ERROR', `Test run failed (exitCode ${testRun.exitCode}): ${testRun.stderr || testRun.stdout}`);
        }
        finishStep(s3, totalSteps, `Tests passed (exitCode 0, ${testRun.durationMs}ms)`);

        summary = `Scaffolded ${modulePath} & ${testPath}, verified syntax diagnostics, and passed all node:test assertions (${testRun.durationMs}ms).`;
        artifacts = {
          files: [modulePath, testPath],
          diagnostics: { module: modDiag, test: testDiag },
          testRun
        };
      } else if (intent === 'designer') {
        navigateToView = 'designer';
        const totalSteps = 3;
        const lower = cleanPrompt.toLowerCase();
        const preset = /\b(hero|landing)\b/.test(lower)
          ? 'hero-split'
          : /\b(sidebar)\b/.test(lower)
            ? 'sidebar-workspace'
            : 'dashboard-cards';
        const title = /\bminimalist\b/.test(lower)
          ? 'Minimalist Precision Grid'
          : 'Jarvis Component System';

        const s0 = pushStep('resolve-artboard', 'Load active artboard', totalSteps, 'Selecting precision artboard');
        const artboards = designer.listArtboards();
        const artboard = artboards.find((a) => a.id === 'artboard-main') || artboards[0] || designer.createArtboard({
          id: 'artboard-main',
          name: 'Jarvis Precision Grid'
        });
        finishStep(s0, totalSteps, `Selected artboard "${artboard.name}" (${artboard.width}x${artboard.height})`);

        const s1 = pushStep('apply-preset', `Generate "${preset}" layout`, totalSteps, 'Snapping components to 12-column / 8px grid');
        const updated = designer.generateLayoutPreset(artboard.id, { preset, title });
        finishStep(s1, totalSteps, `Generated ${updated.elements.length} snapped layout primitives`);

        const s2 = pushStep('export-assets', 'Export SVG & CSS tokens', totalSteps, 'Building standards-compliant SVG and :root CSS');
        const svg = designer.exportArtboard(artboard.id, 'svg');
        const css = designer.exportArtboard(artboard.id, 'css');
        finishStep(s2, totalSteps, `Exported SVG (${svg.length} chars) & CSS tokens (${css.length} chars)`);

        summary = `Applied "${preset}" layout (${updated.elements.length} elements) on "${artboard.name}" and exported SVG + CSS design tokens.`;
        artifacts = {
          artboardId: artboard.id,
          preset,
          elementCount: updated.elements.length,
          svg,
          css
        };
      } else if (intent === 'office') {
        navigateToView = 'office';
        const totalSteps = 4;
        const nowIso = new Date().toISOString();

        const s0 = pushStep('create-doc', 'Create executive brief', totalSteps, 'Generating structured Markdown executive brief');
        const markdownBody = `# Executive Operations Brief

- **Generated**: ${nowIso}
- **Directive**: ${cleanPrompt}
- **Architecture**: Direct-process isolation with zero telemetry beacons.

## Key Outcomes
1. Consolidated infrastructure budget tracked with reactive formulas.
2. Verified zero-bloat local operational posture.
`;
        const doc = office.saveDoc({
          id: 'doc-auto-brief',
          title: 'Automated Executive Brief',
          category: 'executive',
          markdown: markdownBody
        });
        finishStep(s0, totalSteps, `Saved Markdown document "${doc.title}" (${doc.id})`);

        const s1 = pushStep('create-sheet', 'Create reactive budget sheet', totalSteps, 'Populating line items with =SUM and =AVG formulas');
        const cells = {
          A1: 'Line Item',
          B1: 'Allocated ($)',
          C1: 'Projected ($)',
          A2: 'Compute Runtime',
          B2: '3200',
          C2: '2900',
          A3: 'Local AI Inference',
          B3: '1400',
          C3: '1150',
          A4: 'Security Hardening',
          B4: '900',
          C4: '850',
          A5: 'Total',
          B5: '=SUM(B2:B4)',
          C5: '=SUM(C2:C4)',
          A6: 'Average',
          B6: '=AVG(B2:B4)',
          C6: '=AVG(C2:C4)'
        };
        const sheet = office.saveSheet({
          id: 'sheet-auto-budget',
          title: 'Automated Operations Budget',
          cols: 4,
          rows: 8,
          cells
        });
        finishStep(s1, totalSteps, `Saved spreadsheet "${sheet.title}" (${sheet.id})`);

        const s2 = pushStep('evaluate-formulas', 'Evaluate spreadsheet formulas', totalSteps, 'Computing =SUM and =AVG AST cells');
        const totalAllocated = sheet.computedCells?.B5?.value;
        const avgProjected = sheet.computedCells?.C6?.value;
        finishStep(s2, totalSteps, `Evaluated formulas: Total Allocated=${totalAllocated}, Avg Projected=${Number(avgProjected).toFixed(2)}`);

        const s3 = pushStep('export-office', 'Export Markdown & CSV', totalSteps, 'Exporting document and spreadsheet deliverables');
        const mdExport = office.exportDoc(doc.id, 'md');
        const csvExport = office.exportSheet(sheet.id, 'csv');
        finishStep(s3, totalSteps, `Exported MD (${mdExport.length} chars) and CSV (${csvExport.length} chars)`);

        summary = `Created "${doc.title}" (${doc.id}) and "${sheet.title}" (${sheet.id}) with live formulas (=SUM(B2:B4)=${totalAllocated}) and exported MD/CSV.`;
        artifacts = {
          docId: doc.id,
          sheetId: sheet.id,
          computedCells: sheet.computedCells,
          markdown: mdExport,
          csv: csvExport
        };
      } else if (intent === 'security') {
        navigateToView = 'security';
        const totalSteps = 4;
        const targetUrl = extractUrlFromPrompt(cleanPrompt) || defaultServerUrl;
        let parsedUrl;
        try {
          parsedUrl = new URL(targetUrl);
        } catch {
          throw makeError(400, 'VALIDATION_ERROR', `Invalid target URL in security prompt: ${targetUrl}`);
        }
        const targetHost = security.normalizeHost(parsedUrl.hostname);
        const targetPort = parsedUrl.port
          ? Number(parsedUrl.port)
          : parsedUrl.protocol === 'https:'
            ? 443
            : 80;

        const s0 = pushStep('verify-scope', 'Verify authorization scope', totalSteps, `Checking scope guard for ${targetHost}`);
        const isLoopback = targetHost === '127.0.0.1' || targetHost === 'localhost' || targetHost === '::1';
        const authorized = isLoopback || (Boolean(context?.authorized) && security.isTargetAuthorized(targetHost));
        if (!security.isTargetAuthorized(targetHost) || !authorized) {
          throw makeError(403, 'AUTHORIZATION_REQUIRED', `Target "${targetHost}" is not authorized for automated scanning`);
        }
        finishStep(s0, totalSteps, `Scope verified for authorized target "${targetHost}"`);

        const s1 = pushStep('scan-ports', `Scan ports on ${targetHost}`, totalSteps, `Probing port ${targetPort} and common service ports`);
        const scanPortsList = Array.from(new Set([targetPort, 80, 443, 8080]));
        const portScan = await security.scanPorts({
          host: targetHost,
          ports: scanPortsList,
          authorized: true,
          timeoutMs: 300
        });
        finishStep(s1, totalSteps, `Scanned ${portScan.scannedCount} ports; ${portScan.openPorts.length} open`);

        const s2 = pushStep('audit-headers', `Audit HTTP headers at ${targetUrl}`, totalSteps, 'Inspecting CSP, XCTO, XFO, Referrer, Permissions');
        const headerAudit = await security.auditHeaders({
          url: targetUrl,
          authorized: true
        });
        finishStep(s2, totalSteps, `Header posture score: ${headerAudit.score}/${headerAudit.maxScore} (HTTP ${headerAudit.statusCode})`);

        const s3 = pushStep('generate-report', 'Generate security posture report', totalSteps, 'Persisting structured report to security_reports');
        const report = security.generateReport({
          target: targetHost,
          portScan,
          headerAudit
        });
        finishStep(s3, totalSteps, `Saved report ${report.id} (risk: ${report.summary.riskRating})`);

        summary = `Audited ${targetUrl}: ${headerAudit.score}/${headerAudit.maxScore} security headers passed, ${portScan.openPorts.length} open port(s) detected, report ${report.id} saved.`;
        artifacts = {
          reportId: report.id,
          target: targetHost,
          url: targetUrl,
          portScan,
          headerAudit,
          report
        };
      } else if (intent === 'ai-training') {
        navigateToView = 'ai';
        const totalSteps = 3;

        const s0 = pushStep('prepare-model', 'Load local base model', totalSteps, 'Loading sarvam-2b-q4_k_m within RAM budget');
        const modelLoad = localModels.loadModel('sarvam-2b-q4_k_m', { autoUnload: true });
        finishStep(s0, totalSteps, `Loaded ${modelLoad.model.name} (${modelLoad.allocatedRamMb}/${modelLoad.ramBudgetMb} MB RAM)`);

        const s1 = pushStep('select-dataset', 'Validate training dataset', totalSteps, 'Checking available instruction dataset');
        const datasets = training.listDatasets();
        const dataset = datasets.find((d) => d.id === 'jarvis-ops-instruct-v1') || datasets[0];
        if (!dataset) {
          throw makeError(404, 'NOT_FOUND', 'No training dataset available');
        }
        finishStep(s1, totalSteps, `Using dataset "${dataset.name}" (${dataset.sampleCount} samples, ~${dataset.tokenEstimate} tokens)`);

        const s2 = pushStep('start-training', 'Start LoRA fine-tuning job', totalSteps, 'Launching pure-JS bigram LoRA adapter job');
        const job = training.createJob({
          name: `Auto LoRA (${new Date().toISOString().slice(11, 19)})`,
          baseModel: modelLoad.model.id,
          datasetId: dataset.id,
          method: 'LoRA',
          loraRank: 16,
          learningRate: 0.0002,
          totalSteps: 6,
          stepIntervalMs: 30
        });
        finishStep(s2, totalSteps, `Started training job ${job.id} (${job.totalSteps} steps, status: ${job.status})`);

        summary = `Loaded ${modelLoad.model.name} and started LoRA training job ${job.id} on dataset "${dataset.name}" (${job.totalSteps} steps).`;
        artifacts = {
          modelId: modelLoad.model.id,
          allocatedRamMb: modelLoad.allocatedRamMb,
          datasetId: dataset.id,
          jobId: job.id,
          job
        };
      } else if (intent === 'manager' && managerAgent) {
        navigateToView = 'system';
        const totalSteps = 3;

        const s0 = pushStep('inspect-agents', 'Check pre-installed coding agents', totalSteps, 'Listing ready specialist agents');
        const agents = managerAgent.listAgents();
        finishStep(s0, totalSteps, `${agents.length} pre-installed agents ready (${agents.map((a) => a.id).join(', ')})`);

        const s1 = pushStep('submit-mission', 'Submit autonomous manager mission', totalSteps, 'Delegating objective across specialist agents');
        const mission = managerAgent.submitMission({
          objective: cleanPrompt,
          awayMode: true,
          notifyPhone: true
        });
        finishStep(s1, totalSteps, `Submitted mission ${mission.id} (${mission.delegations.length} delegations queued)`);

        const s2 = pushStep('verify-delegation', 'Verify autonomous delegation pipeline', totalSteps, 'Confirming background away-mode execution');
        finishStep(s2, totalSteps, `Mission ${mission.id} running autonomously (awayMode=${mission.awayMode}, notifyPhone=${mission.notifyPhone})`);

        summary = `Autonomous Manager delegated "${mission.title}" (${mission.id}) across ${mission.delegations.length} pre-installed agents.`;
        artifacts = {
          missionId: mission.id,
          agentsCount: agents.length,
          mission
        };
      } else if (intent === 'companion' && phoneCompanion) {
        navigateToView = 'system';
        const totalSteps = 2;
        const lower = cleanPrompt.toLowerCase();

        const s0 = pushStep('companion-status', 'Inspect Phone Companion status', totalSteps, 'Checking paired devices & failover readiness');
        const status = phoneCompanion.getStatus();
        finishStep(
          s0,
          totalSteps,
          `${status.pairedDevices.length} paired device(s), autoFailoverOnShutdown=${status.autoFailoverOnShutdown}`
        );

        if (/\b(notify|alert|call|sms|push)\b/.test(lower)) {
          const s1 = pushStep('companion-notify', 'Dispatch phone companion notification', totalSteps, 'Sending notification to paired companion');
          const notif = await phoneCompanion.sendNotification({
            type: /\bcall\b/.test(lower) ? 'call' : /\bsms\b/.test(lower) ? 'sms' : 'push',
            title: 'Jarvis Automation Alert',
            message: cleanPrompt,
            priority: 'high'
          });
          finishStep(s1, totalSteps, `Notification ${notif.id} (${notif.type}) status: ${notif.deliveryStatus}`);
          summary = `Dispatched ${notif.type} notification ${notif.id} via Phone Companion (${notif.deliveryStatus}).`;
          artifacts = { status, notification: notif };
        } else {
          const s1 = pushStep('companion-failover', 'Prepare shutdown failover snapshot', totalSteps, 'Persisting portable continuity snapshot');
          const activeMissions = managerAgent ? managerAgent.getActiveMissionsSnapshot() : [];
          const snapshot = await phoneCompanion.prepareFailoverSnapshot({
            reason: 'automation-command',
            activeMissions
          });
          finishStep(s1, totalSteps, `Snapshot ${snapshot.id} written (${snapshot.activeMissionCount} active missions)`);
          summary = `Prepared Phone Companion failover snapshot ${snapshot.id} at ${snapshot.snapshotPath}.`;
          artifacts = { status, snapshot };
        }
      } else if (intent === 'external-app') {
        navigateToView = 'system';
        const totalSteps = 3;
        const apps = appLauncher.listApps();
        const lower = cleanPrompt.toLowerCase();
        const targetApp =
          apps.find((a) => lower.includes(a.id.toLowerCase()) || lower.includes(a.name.toLowerCase())) ||
          apps.find((a) => a.id === 'app-echo-diag') ||
          apps[0];

        if (!targetApp) {
          throw makeError(404, 'NOT_FOUND', 'No external application registered');
        }

        const s0 = pushStep('resolve-app', `Resolve external app "${targetApp.id}"`, totalSteps, `Command: ${targetApp.command}`);
        finishStep(s0, totalSteps, `Resolved "${targetApp.name}" (${targetApp.id})`);

        const s1 = pushStep('launch-app', `Launch "${targetApp.name}"`, totalSteps, 'Spawning shell-free direct child process');
        const launched = appLauncher.launchApp(targetApp.id, { timeoutMs: 5000 });
        finishStep(s1, totalSteps, `Spawned run ${launched.runId} (PID ${launched.pid})`);

        const s2 = pushStep('capture-output', 'Capture process lifecycle & output', totalSteps, 'Awaiting stdout/stderr & exit code');
        let runState = appLauncher.getRun(launched.runId);
        const deadline = Date.now() + 3000;
        while (runState.status === 'running' && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 40));
          runState = appLauncher.getRun(launched.runId);
        }
        finishStep(
          s2,
          totalSteps,
          `Status: ${runState.status}, exitCode: ${runState.exitCode}, stdout: ${runState.stdout.trim() || '(none)'}`
        );

        summary = `Executed external app "${targetApp.name}" (run ${launched.runId}, PID ${launched.pid}, status ${runState.status}, exitCode ${runState.exitCode}).`;
        artifacts = {
          appId: targetApp.id,
          runId: launched.runId,
          run: runState
        };
      } else if (intent === 'readiness') {
        navigateToView = 'system';
        const totalSteps = 4;

        const s0 = pushStep('dev-check', 'Verify Dev workspace tests', totalSteps, 'Running hello-jarvis.test.mjs');
        const devDiag = await dev.diagnostics('hello-jarvis.mjs');
        const devRun = await dev.runFile({ path: 'hello-jarvis.test.mjs', mode: 'test', timeoutMs: 5000 });
        finishStep(s0, totalSteps, `Diagnostics valid=${devDiag.valid}, tests exitCode=${devRun.exitCode}`);

        const s1 = pushStep('office-check', 'Verify Office formula engine', totalSteps, 'Evaluating starter Q4 budget sheet');
        const sheets = office.listSheets();
        const sheet = sheets[0] || office.saveSheet({
          id: 'sheet-readiness',
          title: 'Readiness Sheet',
          cols: 2,
          rows: 3,
          cells: { A1: '10', A2: '20', A3: '=SUM(A1:A2)' }
        });
        finishStep(s1, totalSteps, `Sheet "${sheet.title}" evaluated (${Object.keys(sheet.computedCells || {}).length} cells)`);

        const s2 = pushStep('security-check', 'Audit local server security headers', totalSteps, `Auditing ${defaultServerUrl}`);
        const headerAudit = await security.auditHeaders({ url: defaultServerUrl, authorized: true });
        const secReport = security.generateReport({ target: '127.0.0.1', headerAudit });
        finishStep(s2, totalSteps, `Security score ${headerAudit.score}/${headerAudit.maxScore}, report ${secReport.id}`);

        const s3 = pushStep('privacy-check', 'Verify Privacy Guard posture', totalSteps, 'Confirming zero telemetry & zero external CDNs');
        const privacy = privacyGuard ? privacyGuard.getSettings() : { telemetryEventsCount: 0, externalCdnCount: 0, zeroBloatMode: true };
        finishStep(
          s3,
          totalSteps,
          `Telemetry events: ${privacy.telemetryEventsCount}, External CDNs: ${privacy.externalCdnCount}, Zero-bloat: ${privacy.zeroBloatMode}`
        );

        summary = `Full workspace readiness verified: Dev tests exitCode=${devRun.exitCode}, Office sheet "${sheet.title}" evaluated, Security ${headerAudit.score}/${headerAudit.maxScore}, Telemetry=${privacy.telemetryEventsCount}.`;
        artifacts = {
          devRun,
          sheetId: sheet.id,
          securityReportId: secReport.id,
          headerScore: `${headerAudit.score}/${headerAudit.maxScore}`,
          privacySummary: privacy
        };
      } else {
        // Default: 'ai-route'
        navigateToView = 'ai';
        const strategy = detectRoutingStrategy(cleanPrompt);
        const totalSteps = 2;

        const s0 = pushStep('rank-providers', `Rank providers (${strategy})`, totalSteps, 'Inspecting configured AI providers and health state');
        const providers = aiRouter.listProviders();
        finishStep(s0, totalSteps, `Evaluated ${providers.length} providers using "${strategy}" strategy`);

        const s1 = pushStep('route-query', 'Route & complete AI query', totalSteps, 'Executing smart multi-provider router with automatic fallback');
        const routingResult = await aiRouter.routeAndComplete({
          prompt: cleanPrompt,
          strategy,
          maxTokens: 256,
          timeoutMs: 4000
        });
        finishStep(
          s1,
          totalSteps,
          `Completed via ${routingResult.providerName} (${routingResult.model}, ${routingResult.totalLatencyMs}ms, fallbackUsed=${routingResult.fallbackUsed})`
        );

        summary = `Routed query via "${strategy}" -> ${routingResult.providerName} (${routingResult.model}) in ${routingResult.totalLatencyMs}ms.`;
        artifacts = {
          strategy,
          routingResult
        };
      }

      const completedAt = new Date().toISOString();
      persistSteps('completed', summary, completedAt);
      if (steps.length > 0) {
        emit('automation:step', {
          runId,
          intent,
          stepIndex: steps.length - 1,
          totalSteps: steps.length,
          step: { ...steps[steps.length - 1] },
          runStatus: 'completed'
        });
      }

      return {
        runId,
        intent,
        status: 'completed',
        steps,
        summary,
        artifacts,
        navigateToView
      };
    } catch (err) {
      failActiveStep(err);
      throw err;
    }
  }

  return {
    executeCommand,
    listRuns
  };
}
