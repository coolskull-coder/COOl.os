import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const MAX_STREAM_BYTES = 256 * 1024;

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function parseJsonSafe(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function validateArgs(args, fieldName = 'args') {
  if (args === undefined) return [];
  if (!Array.isArray(args) || args.some((item) => typeof item !== 'string')) {
    throw makeHttpError(400, 'VALIDATION_ERROR', `Field "${fieldName}" must be an array of strings`);
  }
  return [...args];
}

function validateEnv(env) {
  if (env === undefined || env === null) return {};
  if (typeof env !== 'object' || Array.isArray(env)) {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "env" must be a plain key-value object of strings');
  }
  const clean = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof k !== 'string' || typeof v !== 'string') {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'All "env" keys and values must be strings');
    }
    clean[k] = v;
  }
  return clean;
}

function validateCwd(cwd) {
  if (cwd === undefined || cwd === null || cwd === '') return null;
  if (typeof cwd !== 'string') {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "cwd" must be a string path or null');
  }
  const resolved = path.resolve(cwd);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw makeHttpError(400, 'VALIDATION_ERROR', `Working directory does not exist: ${cwd}`);
  }
  return resolved;
}

function formatRunRow(row, liveEntry = null) {
  if (!row) return null;
  return {
    id: row.id,
    appId: row.app_id,
    pid: row.pid ?? null,
    status: row.status,
    exitCode: row.exit_code ?? null,
    stdout: liveEntry ? liveEntry.stdout : row.stdout ?? '',
    stderr: liveEntry ? liveEntry.stderr : row.stderr ?? '',
    startedAt: row.started_at,
    endedAt: row.ended_at ?? null,
    durationMs: row.duration_ms ?? null
  };
}

export function createAppLauncher({ db, workspaceDir, emit } = {}) {
  const safeEmit = typeof emit === 'function' ? emit : () => {};
  const activeRuns = new Map();

  function getActiveRunCount() {
    return activeRuns.size;
  }

  function listApps() {
    const apps = db
      .prepare(
        `SELECT id, name, command, args_json, cwd, env_json, category, description, is_builtin, created_at
         FROM external_apps
         ORDER BY is_builtin DESC, created_at ASC`
      )
      .all();

    const latestRunStmt = db.prepare(
      `SELECT id, app_id, pid, status, exit_code, stdout, stderr, started_at, ended_at, duration_ms
       FROM app_runs
       WHERE app_id = ?
       ORDER BY started_at DESC, rowid DESC
       LIMIT 1`
    );

    return apps.map((app) => {
      const latest = latestRunStmt.get(app.id);
      const liveEntry = latest ? activeRuns.get(latest.id) : null;
      return {
        id: app.id,
        name: app.name,
        command: app.command,
        args: parseJsonSafe(app.args_json, []),
        cwd: app.cwd ?? null,
        env: parseJsonSafe(app.env_json, {}),
        category: app.category,
        description: app.description,
        isBuiltin: Boolean(app.is_builtin),
        createdAt: app.created_at,
        latestRun: formatRunRow(latest, liveEntry)
      };
    });
  }

  function registerApp(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Request body must be an object');
    }

    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    if (!name) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "name" is required');
    }
    if (!command) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "command" is required');
    }

    const args = validateArgs(input.args, 'args');
    const cwd = validateCwd(input.cwd);
    const env = validateEnv(input.env);
    const category =
      typeof input.category === 'string' && input.category.trim() ? input.category.trim() : 'private';
    const description = typeof input.description === 'string' ? input.description.trim() : '';

    const id = `app-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO external_apps (
        id, name, command, args_json, cwd, env_json, category, description, is_builtin, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(id, name, command, JSON.stringify(args), cwd, JSON.stringify(env), category, description, now);

    return {
      id,
      name,
      command,
      args,
      cwd,
      env,
      category,
      description,
      isBuiltin: false,
      createdAt: now,
      latestRun: null
    };
  }

  async function deleteApp(id) {
    const app = db.prepare('SELECT id, is_builtin FROM external_apps WHERE id = ?').get(id);
    if (!app) {
      throw makeHttpError(404, 'NOT_FOUND', `External app "${id}" not found`);
    }
    if (app.is_builtin) {
      throw makeHttpError(400, 'BUILTIN_PROTECTED', `Built-in app "${id}" cannot be deleted`);
    }

    const runsToStop = [];
    for (const [runId, entry] of activeRuns.entries()) {
      if (entry.appId === id) {
        runsToStop.push(runId);
      }
    }
    for (const runId of runsToStop) {
      await stopRun(runId);
    }

    db.prepare('DELETE FROM external_apps WHERE id = ?').run(id);
    return { deleted: true, id };
  }

  function getRun(runId) {
    const row = db
      .prepare(
        `SELECT id, app_id, pid, status, exit_code, stdout, stderr, started_at, ended_at, duration_ms
         FROM app_runs
         WHERE id = ?`
      )
      .get(runId);
    if (!row) {
      throw makeHttpError(404, 'NOT_FOUND', `App run "${runId}" not found`);
    }
    const liveEntry = activeRuns.get(runId) || null;
    return formatRunRow(row, liveEntry);
  }

  function listRuns(appId) {
    const app = db.prepare('SELECT id FROM external_apps WHERE id = ?').get(appId);
    if (!app) {
      throw makeHttpError(404, 'NOT_FOUND', `External app "${appId}" not found`);
    }
    const rows = db
      .prepare(
        `SELECT id, app_id, pid, status, exit_code, stdout, stderr, started_at, ended_at, duration_ms
         FROM app_runs
         WHERE app_id = ?
         ORDER BY started_at DESC, rowid DESC
         LIMIT 25`
      )
      .all(appId);

    return rows.map((row) => formatRunRow(row, activeRuns.get(row.id) || null));
  }

  function launchApp(id, opts = {}) {
    const app = db
      .prepare(
        `SELECT id, name, command, args_json, cwd, env_json
         FROM external_apps
         WHERE id = ?`
      )
      .get(id);
    if (!app) {
      throw makeHttpError(404, 'NOT_FOUND', `External app "${id}" not found`);
    }

    const command = typeof app.command === 'string' ? app.command.trim() : '';
    if (!command) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Registered app has an empty command');
    }

    const baseArgs = parseJsonSafe(app.args_json, []);
    const args =
      opts && opts.overrideArgs !== undefined ? validateArgs(opts.overrideArgs, 'overrideArgs') : baseArgs;

    const appEnv = validateEnv(parseJsonSafe(app.env_json, {}));
    const childEnv = { ...process.env, ...appEnv };
    if (!Object.prototype.hasOwnProperty.call(appEnv, 'NODE_TEST_CONTEXT')) {
      delete childEnv.NODE_TEST_CONTEXT;
    }
    if (!Object.prototype.hasOwnProperty.call(appEnv, 'NODE_TEST_WORKER_ID')) {
      delete childEnv.NODE_TEST_WORKER_ID;
    }

    const effectiveCwd = app.cwd ? validateCwd(app.cwd) : validateCwd(workspaceDir || process.cwd());

    const rawTimeout = opts && opts.timeoutMs !== undefined ? Number(opts.timeoutMs) : 15000;
    if (!Number.isFinite(rawTimeout) || rawTimeout <= 0) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "timeoutMs" must be a positive number');
    }
    const timeoutMs = Math.min(rawTimeout, 120000);

    const runId = `run-${crypto.randomUUID().slice(0, 10)}`;
    const startedAtMs = Date.now();
    const startedAt = new Date(startedAtMs).toISOString();

    let child;
    try {
      child = spawn(command, args, {
        shell: false,
        cwd: effectiveCwd,
        env: childEnv,
        windowsHide: true
      });
    } catch (err) {
      throw makeHttpError(502, 'EXTERNAL_RUNTIME_ERROR', `Failed to spawn command: ${err.message}`);
    }

    const pid = child.pid ?? null;

    db.prepare(
      `INSERT INTO app_runs (
        id, app_id, pid, status, exit_code, stdout, stderr, started_at, ended_at, duration_ms
      ) VALUES (?, ?, ?, 'running', NULL, '', '', ?, NULL, NULL)`
    ).run(runId, id, pid, startedAt);

    let resolveExit;
    const exitPromise = new Promise((resolve) => {
      resolveExit = resolve;
    });

    const entry = {
      runId,
      appId: id,
      child,
      timer: null,
      stopRequested: false,
      exitPromise,
      resolveExit,
      startedAtMs,
      stdout: '',
      stderr: '',
      stdoutBytes: 0,
      stderrBytes: 0,
      finalized: false,
      lastExitCode: null
    };

    activeRuns.set(runId, entry);

    function appendChunk(streamName, data) {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
      if (buf.length === 0) return;

      const bytesKey = streamName === 'stdout' ? 'stdoutBytes' : 'stderrBytes';
      const remaining = MAX_STREAM_BYTES - entry[bytesKey];
      if (remaining <= 0) return;

      const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
      const chunk = slice.toString('utf8');
      entry[bytesKey] += slice.length;
      entry[streamName] += chunk;

      safeEmit('app:output', {
        runId,
        appId: id,
        stream: streamName,
        chunk
      });
    }

    function finalize(code) {
      if (entry.finalized) return;
      entry.finalized = true;

      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }

      const endedAtMs = Date.now();
      const endedAt = new Date(endedAtMs).toISOString();
      const durationMs = Math.max(0, endedAtMs - startedAtMs);
      const effectiveCode = code !== undefined ? code : entry.lastExitCode;
      const finalStatus = entry.stopRequested
        ? 'stopped'
        : effectiveCode === 0
          ? 'exited'
          : 'failed';

      try {
        db.prepare(
          `UPDATE app_runs
           SET status = ?, exit_code = ?, stdout = ?, stderr = ?, ended_at = ?, duration_ms = ?
           WHERE id = ?`
        ).run(
          finalStatus,
          effectiveCode ?? null,
          entry.stdout,
          entry.stderr,
          endedAt,
          durationMs,
          runId
        );
      } catch {
        // Ignore if DB closed during abrupt teardown
      }

      activeRuns.delete(runId);

      safeEmit('app:exit', {
        runId,
        appId: id,
        status: finalStatus,
        exitCode: effectiveCode ?? null,
        durationMs
      });

      resolveExit({
        runId,
        appId: id,
        status: finalStatus,
        exitCode: effectiveCode ?? null,
        durationMs
      });
    }

    if (child.stdout) {
      child.stdout.on('data', (chunk) => appendChunk('stdout', chunk));
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => appendChunk('stderr', chunk));
    }

    child.on('error', (err) => {
      appendChunk('stderr', `${err.message}\n`);
      finalize(null);
    });

    child.on('exit', (code) => {
      entry.lastExitCode = code ?? null;
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
    });

    child.on('close', (code) => {
      finalize(code ?? entry.lastExitCode);
    });

    entry.timer = setTimeout(() => {
      stopRun(runId).catch(() => {});
    }, timeoutMs);
    entry.timer.unref();

    return {
      runId,
      appId: id,
      pid,
      status: 'running'
    };
  }

  async function stopRun(runId) {
    const existing = db.prepare('SELECT id FROM app_runs WHERE id = ?').get(runId);
    if (!existing) {
      throw makeHttpError(404, 'NOT_FOUND', `App run "${runId}" not found`);
    }

    const entry = activeRuns.get(runId);
    if (!entry) {
      return getRun(runId);
    }

    entry.stopRequested = true;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }

    try {
      entry.child.kill('SIGTERM');
    } catch {
      // Child may already be exiting
    }

    const killTimer = setTimeout(() => {
      try {
        entry.child.kill('SIGKILL');
      } catch {
        // Ignore
      }
    }, 1000);
    killTimer.unref();

    let waitTimer;
    try {
      await Promise.race([
        entry.exitPromise,
        new Promise((resolve) => {
          waitTimer = setTimeout(resolve, 2500);
          waitTimer.unref();
        })
      ]);
    } finally {
      clearTimeout(killTimer);
      if (waitTimer) clearTimeout(waitTimer);
    }

    if (!entry.finalized) {
      entry.finalized = true;
      try {
        entry.child.kill('SIGKILL');
      } catch {
        // Ignore
      }
      const endedAtMs = Date.now();
      const endedAt = new Date(endedAtMs).toISOString();
      const durationMs = Math.max(0, endedAtMs - entry.startedAtMs);
      try {
        db.prepare(
          `UPDATE app_runs
           SET status = 'stopped', stdout = ?, stderr = ?, ended_at = COALESCE(ended_at, ?), duration_ms = COALESCE(duration_ms, ?)
           WHERE id = ? AND status = 'running'`
        ).run(entry.stdout, entry.stderr, endedAt, durationMs, runId);
      } catch {
        // Ignore if DB closed during abrupt teardown
      }
      activeRuns.delete(runId);
      safeEmit('app:exit', {
        runId,
        appId: entry.appId,
        status: 'stopped',
        exitCode: entry.lastExitCode ?? null,
        durationMs
      });
      entry.resolveExit?.({
        runId,
        appId: entry.appId,
        status: 'stopped',
        exitCode: entry.lastExitCode ?? null,
        durationMs
      });
    }

    return getRun(runId);
  }

  async function shutdown() {
    const runIds = Array.from(activeRuns.keys());
    for (const entry of activeRuns.values()) {
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
    }
    await Promise.allSettled(runIds.map((runId) => stopRun(runId)));
  }

  return {
    listApps,
    registerApp,
    deleteApp,
    launchApp,
    stopRun,
    getRun,
    listRuns,
    getActiveRunCount,
    shutdown
  };
}
