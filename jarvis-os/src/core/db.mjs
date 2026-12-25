import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function loadOrCreateSecretKey(dataDir) {
  const secretPath = path.join(dataDir, '.secret');
  if (fs.existsSync(secretPath)) {
    const raw = fs.readFileSync(secretPath, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(secretPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(secretPath, 0o600);
  } catch {
    // Best-effort on Windows filesystems
  }
  return key;
}

function estimateTokens(samples) {
  const text = JSON.stringify(samples);
  return Math.max(1, Math.ceil(text.length / 4));
}

function seedStarterWorkspace(workspaceDir) {
  const existing = fs.readdirSync(workspaceDir);
  if (existing.length > 0) {
    return;
  }

  const moduleSource = `export function summarizeWorkstation(metrics = {}) {
  const memoryMb = Number(metrics.memoryMb ?? 64);
  const activeTasks = Number(metrics.activeTasks ?? 1);
  return {
    status: 'operational',
    isolation: 'direct-process-sandbox',
    memoryMb,
    activeTasks,
    efficiencyRatio: Number((activeTasks / Math.max(1, memoryMb)).toFixed(4))
  };
}

export function greetOperator(name = 'Operator') {
  return \`Jarvis OS ready for \${String(name).trim() || 'Operator'}\`;
}
`;

  const testSource = `import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeWorkstation, greetOperator } from './hello-jarvis.mjs';

test('greetOperator returns clean greeting', () => {
  assert.equal(greetOperator('Ada'), 'Jarvis OS ready for Ada');
});

test('summarizeWorkstation computes direct-process metrics', () => {
  const summary = summarizeWorkstation({ memoryMb: 50, activeTasks: 2 });
  assert.equal(summary.status, 'operational');
  assert.equal(summary.isolation, 'direct-process-sandbox');
  assert.equal(summary.efficiencyRatio, 0.04);
});
`;

  fs.writeFileSync(path.join(workspaceDir, 'hello-jarvis.mjs'), moduleSource, 'utf8');
  fs.writeFileSync(path.join(workspaceDir, 'hello-jarvis.test.mjs'), testSource, 'utf8');
}

function seedDatabase(db, modelsDir, workspaceDir) {
  const now = new Date().toISOString();

  // 1. Default settings
  const insertSetting = db.prepare(`
    INSERT OR IGNORE INTO settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `);

  insertSetting.run(
    'accessibility',
    JSON.stringify({
      theme: 'slate',
      fontScale: 1,
      reducedMotion: false,
      screenReaderHints: true,
      keyboardMap: 'windows'
    }),
    now
  );

  insertSetting.run(
    'privacy',
    JSON.stringify({
      telemetryEnabled: false,
      zeroBloatMode: true,
      airGapMode: false
    }),
    now
  );

  // 2. Built-in AI providers
  const insertProvider = db.prepare(`
    INSERT OR IGNORE INTO ai_providers (
      id, name, kind, tier, region, base_url, model, api_key_enc,
      cost_per_1k, priority, enabled, health_status, last_latency_ms,
      failure_count, circuit_open_until, is_builtin, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'ready', NULL, 0, NULL, 1, ?)
  `);

  const builtinProviders = [
    ['sarvam-ai', 'Sarvam AI (India)', 'sarvam', 'low-cost', 'IN', 'https://api.sarvam.ai/v1', 'sarvam-m', 0.0005, 10, 0],
    ['krutrim', 'Ola Krutrim (India)', 'krutrim', 'low-cost', 'IN', 'https://cloud.olakrutrim.com/v1', 'Krutrim-spectre-v2', 0.0006, 15, 0],
    ['bhashini', 'Bhashini Sovereign API (India)', 'bhashini', 'free', 'IN', 'https://dhruva-api.bhashini.gov.in/services/inference/pipeline', 'bhashini-nmt-indic', 0, 20, 0],
    ['groq-free', 'Groq Free Tier', 'openai-compat', 'free', 'GLOBAL', 'https://api.groq.com/openai/v1', 'llama-3.3-70b-versatile', 0, 25, 0],
    ['openrouter-free', 'OpenRouter Free Tier', 'openai-compat', 'free', 'GLOBAL', 'https://openrouter.ai/api/v1', 'meta-llama/llama-3.3-70b-instruct:free', 0, 30, 0],
    ['gemini', 'Google Gemini', 'gemini', 'paid', 'GLOBAL', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-2.5-flash', 0.0003, 35, 0],
    ['openai-compat', 'OpenAI Compatible', 'openai-compat', 'paid', 'GLOBAL', 'https://api.openai.com/v1', 'gpt-4o-mini', 0.0006, 40, 0],
    ['local-ollama', 'Local Ollama Daemon', 'ollama', 'local', 'LOCAL', 'http://127.0.0.1:11434', 'qwen2.5-coder:7b', 0, 80, 0],
    ['omniroute-ultron', 'OpenUltron OmniRoute (jarvis-free)', 'openai-compat', 'free', 'LOCAL', 'http://127.0.0.1:20128/v1', 'jarvis-free', 0, 85, 0],
    ['local-jarvis-core', 'Jarvis Local Core', 'local-builtin', 'local', 'LOCAL', 'http://127.0.0.1/local-jarvis-core', 'jarvis-local-core-v1', 0, 100, 1]
  ];

  for (const p of builtinProviders) {
    insertProvider.run(...p, now);
  }

  // 3. Built-in local models
  const sarvamManifestPath = path.join(modelsDir, 'sarvam-2b-q4_k_m.manifest.json');
  if (!fs.existsSync(sarvamManifestPath)) {
    fs.writeFileSync(
      sarvamManifestPath,
      JSON.stringify(
        {
          id: 'sarvam-2b-q4_k_m',
          name: 'Sarvam 2B Q4_K_M',
          family: 'sarvam',
          quantization: 'Q4_K_M',
          paramsB: 2.0,
          ramMb: 1650,
          runtime: 'jarvis-gguf',
          contextLength: 8192,
          installedAt: now
        },
        null,
        2
      ),
      'utf8'
    );
  }

  const insertModel = db.prepare(`
    INSERT OR IGNORE INTO local_models (
      id, name, family, quantization, params_b, ram_mb, status,
      runtime, context_length, manifest_path, loaded_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
  `);

  const builtinModels = [
    ['sarvam-2b-q4_k_m', 'Sarvam 2B Q4_K_M', 'sarvam', 'Q4_K_M', 2.0, 1650, 'installed', 'jarvis-gguf', 8192, sarvamManifestPath],
    ['qwen2.5-coder-7b-q4_k_m', 'Qwen 2.5 Coder 7B Q4_K_M', 'qwen', 'Q4_K_M', 7.0, 4800, 'available', 'jarvis-gguf', 32768, null],
    ['phi-3.5-mini-q4_k_m', 'Phi-3.5 Mini Q4_K_M', 'phi', 'Q4_K_M', 3.8, 2560, 'available', 'jarvis-gguf', 16384, null],
    ['llama-3.2-3b-q8_0', 'Llama 3.2 3B Q8_0', 'llama', 'Q8_0', 3.2, 3600, 'available', 'jarvis-gguf', 8192, null]
  ];

  for (const m of builtinModels) {
    insertModel.run(...m, now);
  }

  // 4. Built-in training dataset
  const starterSamples = [
    {
      instruction: 'Route an AI prompt prioritizing Indian sovereign endpoints.',
      input: 'strategy=indian-sovereign',
      output: 'Select region=IN providers ordered by priority, falling back cleanly on HTTP 429 or 5xx.'
    },
    {
      instruction: 'Validate a developer workspace path before file write.',
      input: 'path=../../etc/passwd',
      output: 'Reject traversal outside the workspace root with HTTP 403 PATH_OUTSIDE_WORKSPACE.'
    },
    {
      instruction: 'Evaluate a spreadsheet budget formula safely without dynamic eval.',
      input: '=SUM(B2:B4)',
      output: 'Tokenize range B2:B4, parse AST, and return deterministic numeric sum.'
    },
    {
      instruction: 'Enforce ethical security scan authorization.',
      input: 'host=example.com, authorized=false',
      output: 'Block active port or header scan with 403 AUTHORIZATION_REQUIRED unless explicitly authorized.'
    },
    {
      instruction: 'Launch a private legacy external CLI tool safely on Windows.',
      input: 'command=node, args=["-v"]',
      output: 'Spawn process with shell=false, windowsHide=true, and inherited environment variables.'
    },
    {
      instruction: 'Enforce zero-telemetry and air-gap policy for outbound requests.',
      input: 'airGapMode=true, destination=https://api.example.org',
      output: 'Block non-loopback outbound connection and record AIR_GAP_BLOCKED in network_audit.'
    }
  ];

  db.prepare(`
    INSERT OR IGNORE INTO datasets (
      id, name, format, sample_count, token_estimate, samples_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    'jarvis-ops-instruct-v1',
    'Jarvis Ops Instruct v1',
    'alpaca-jsonl',
    starterSamples.length,
    estimateTokens(starterSamples),
    JSON.stringify(starterSamples),
    now
  );

  // 5. Starter Dev workspace files (only if workspaceDir is empty)
  seedStarterWorkspace(workspaceDir);

  // 6. Starter Designer artboard
  const starterTokens = {
    'bg-canvas': '#0D1015',
    'bg-surface': '#141922',
    'bg-elevated': '#1B222E',
    'border-hairline': 'rgba(255,255,255,0.09)',
    'text-primary': '#EEF2F6',
    'text-secondary': '#9AA5B4',
    accent: '#3B82F6',
    'grid-unit': '8px'
  };
  const starterElements = [
    {
      id: 'el-frame-header',
      type: 'rect',
      x: 40,
      y: 40,
      width: 1120,
      height: 72,
      fill: '#141922',
      stroke: '#2A3444',
      rx: 8,
      label: 'Top Command Strip'
    },
    {
      id: 'el-title-text',
      type: 'text',
      x: 64,
      y: 84,
      text: 'JARVIS // PRECISION WORKSTATION GRID',
      fill: '#EEF2F6',
      fontSize: 18
    },
    {
      id: 'el-card-left',
      type: 'rect',
      x: 40,
      y: 136,
      width: 544,
      height: 240,
      fill: '#141922',
      stroke: '#3B82F6',
      rx: 8,
      label: 'Compute Telemetry'
    },
    {
      id: 'el-card-right',
      type: 'rect',
      x: 616,
      y: 136,
      width: 544,
      height: 240,
      fill: '#141922',
      stroke: '#2A3444',
      rx: 8,
      label: 'Routing & Sovereign AI'
    }
  ];

  db.prepare(`
    INSERT OR IGNORE INTO artboards (
      id, name, width, height, background, tokens_json, elements_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'artboard-main',
    'Jarvis Precision Grid',
    1200,
    720,
    '#0D1015',
    JSON.stringify(starterTokens),
    JSON.stringify(starterElements),
    now
  );

  // 7. Starter Office document & spreadsheet
  const starterMarkdown = `# Jarvis OS Executive Operations Brief

## Summary
- **Runtime Architecture**: Direct-process sandbox isolation with zero VM or container daemon overhead.
- **Privacy Posture**: Zero telemetry beacons, zero external CDNs, full air-gap readiness.
- **AI Strategy**: Multi-provider routing across Indian sovereign endpoints (Sarvam AI, Krutrim, Bhashini), global low-cost tiers, and local GGUF inference.

## Immediate Readiness Checklist
1. Verify local workspace diagnostics in **Dev**.
2. Confirm precision grid tokens in **Designer**.
3. Review Q4 infrastructure budget formulas in **Office**.
4. Audit loopback security headers in **Security**.
`;

  db.prepare(`
    INSERT OR IGNORE INTO office_docs (id, title, category, markdown, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `).run('doc-exec-brief', 'Executive Operations Brief', 'executive', starterMarkdown, now);

  const starterCells = {
    A1: 'Workstream',
    B1: 'Q3 Actual ($)',
    C1: 'Q4 Budget ($)',
    A2: 'Direct Process Runtime',
    B2: '4200',
    C2: '3800',
    A3: 'Local Model Storage',
    B3: '1100',
    C3: '950',
    A4: 'Sovereign AI Routing',
    B4: '1850',
    C4: '1250',
    A5: 'Total',
    B5: '=SUM(B2:B4)',
    C5: '=SUM(C2:C4)',
    A6: 'Average',
    B6: '=AVG(B2:B4)',
    C6: '=AVG(C2:C4)'
  };

  db.prepare(`
    INSERT OR IGNORE INTO office_sheets (id, title, cols, rows, cells_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('sheet-q4-ops', 'Q4 Infrastructure & AI Budget', 6, 10, JSON.stringify(starterCells), now);

  // 8. Default Security authorized targets
  const insertTarget = db.prepare(`
    INSERT OR IGNORE INTO security_targets (id, host, label, authorized, created_at)
    VALUES (?, ?, ?, 1, ?)
  `);
  insertTarget.run('target-loopback-v4', '127.0.0.1', 'Local Loopback IPv4', now);
  insertTarget.run('target-localhost', 'localhost', 'Localhost Hostname', now);

  // 9. Built-in safe External App demos (never spawn during openDatabase)
  const insertApp = db.prepare(`
    INSERT OR IGNORE INTO external_apps (
      id, name, command, args_json, cwd, env_json, category, description, is_builtin, created_at
    ) VALUES (?, ?, ?, ?, NULL, '{}', ?, ?, 1, ?)
  `);

  insertApp.run(
    'app-echo-diag',
    'Diagnostic Echo Probe',
    process.execPath,
    JSON.stringify(['-e', "console.log('JARVIS_EXT_OK'); console.error('DIAG_WARN_SAMPLE');"]),
    'diagnostics',
    'Verifies direct-process external app stdout/stderr capture and clean exit telemetry.',
    now
  );

  insertApp.run(
    'app-env-probe',
    'Runtime Environment Probe',
    process.execPath,
    JSON.stringify(['-e', 'console.log(JSON.stringify({ node: process.version, platform: process.platform }))']),
    'system',
    'Reports Node.js runtime version and host platform via inherited environment.',
    now
  );
}

export function openDatabase(dataDirInput) {
  const dataDir = path.resolve(dataDirInput || '.jarvis-data');
  const workspaceDir = path.join(dataDir, 'workspace');
  const modelsDir = path.join(dataDir, 'models');
  const checkpointsDir = path.join(dataDir, 'checkpoints');

  ensureDir(dataDir);
  ensureDir(workspaceDir);
  ensureDir(modelsDir);
  ensureDir(checkpointsDir);

  const secretKey = loadOrCreateSecretKey(dataDir);
  const dbPath = path.join(dataDir, 'jarvis.db');
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      tier TEXT NOT NULL,
      region TEXT NOT NULL,
      base_url TEXT NOT NULL,
      model TEXT NOT NULL,
      api_key_enc TEXT,
      cost_per_1k REAL NOT NULL DEFAULT 0,
      priority INTEGER NOT NULL DEFAULT 100,
      enabled INTEGER NOT NULL DEFAULT 1,
      health_status TEXT NOT NULL DEFAULT 'ready',
      last_latency_ms INTEGER,
      failure_count INTEGER NOT NULL DEFAULT 0,
      circuit_open_until TEXT,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_models (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      family TEXT NOT NULL,
      quantization TEXT NOT NULL,
      params_b REAL NOT NULL,
      ram_mb INTEGER NOT NULL,
      status TEXT NOT NULL,
      runtime TEXT NOT NULL,
      context_length INTEGER NOT NULL,
      manifest_path TEXT,
      loaded_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS datasets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      format TEXT NOT NULL,
      sample_count INTEGER NOT NULL,
      token_estimate INTEGER NOT NULL,
      samples_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS training_jobs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      base_model TEXT NOT NULL,
      dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
      method TEXT NOT NULL,
      config_json TEXT NOT NULL,
      status TEXT NOT NULL,
      current_step INTEGER NOT NULL,
      total_steps INTEGER NOT NULL,
      metrics_json TEXT NOT NULL,
      checkpoint_path TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS artboards (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      background TEXT NOT NULL,
      tokens_json TEXT NOT NULL,
      elements_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS office_docs (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      markdown TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS office_sheets (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      cols INTEGER NOT NULL,
      rows INTEGER NOT NULL,
      cells_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS security_targets (
      id TEXT PRIMARY KEY,
      host TEXT NOT NULL,
      label TEXT NOT NULL,
      authorized INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS security_reports (
      id TEXT PRIMARY KEY,
      target TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      markdown_report TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS external_apps (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      args_json TEXT NOT NULL,
      cwd TEXT,
      env_json TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_runs (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL REFERENCES external_apps(id) ON DELETE CASCADE,
      pid INTEGER,
      status TEXT NOT NULL,
      exit_code INTEGER,
      stdout TEXT NOT NULL DEFAULT '',
      stderr TEXT NOT NULL DEFAULT '',
      started_at TEXT NOT NULL,
      ended_at TEXT,
      duration_ms INTEGER
    );

    CREATE TABLE IF NOT EXISTS automation_runs (
      id TEXT PRIMARY KEY,
      prompt TEXT NOT NULL,
      intent TEXT NOT NULL,
      status TEXT NOT NULL,
      steps_json TEXT NOT NULL,
      summary TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS network_audit (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      destination TEXT NOT NULL,
      method TEXT NOT NULL,
      allowed INTEGER NOT NULL,
      status_code INTEGER,
      bytes_out INTEGER NOT NULL DEFAULT 0,
      reason TEXT,
      created_at TEXT NOT NULL
    );
  `);

  seedDatabase(db, modelsDir, workspaceDir);

  let closed = false;
  return {
    db,
    dataDir,
    workspaceDir,
    modelsDir,
    checkpointsDir,
    secretKey,
    close() {
      if (!closed) {
        closed = true;
        db.close();
      }
    }
  };
}
