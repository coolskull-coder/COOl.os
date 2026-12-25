import os from 'node:os';

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function sampleCpuTotals() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const times = cpu.times || {};
    const t =
      Number(times.user || 0) +
      Number(times.nice || 0) +
      Number(times.sys || 0) +
      Number(times.idle || 0) +
      Number(times.irq || 0);
    idle += Number(times.idle || 0);
    total += t;
  }
  return { cores: cpus.length, idle, total };
}

function toMb(bytes) {
  return Number((Number(bytes || 0) / (1024 * 1024)).toFixed(2));
}

function isActiveStatus(status) {
  return status === 'running' || status === 'paused' || status === 'pending';
}

export function createTaskManagerModule({
  db,
  systemMetrics = null,
  appLauncher = null,
  training = null,
  managerAgent = null,
  emit = () => {}
} = {}) {
  if (!db) {
    throw new Error('db is required');
  }
  const safeEmit = typeof emit === 'function' ? emit : () => {};
  let prevCpu = sampleCpuTotals();

  function computeCpuStats() {
    const curr = sampleCpuTotals();
    const totalDelta = curr.total - prevCpu.total;
    const idleDelta = curr.idle - prevCpu.idle;
    prevCpu = curr;

    let pct = 0;
    if (totalDelta > 0) {
      pct = ((totalDelta - idleDelta) / totalDelta) * 100;
    } else if (curr.total > 0) {
      pct = ((curr.total - curr.idle) / curr.total) * 100;
    }
    const cpuPercent = Number(Math.max(0, Math.min(100, pct)).toFixed(1));
    return { cpuPercent, cpuCores: curr.cores };
  }

  function listExternalRuns() {
    try {
      const rows = db
        .prepare(
          `SELECT r.id, r.app_id, a.name AS app_name, r.pid, r.status,
                  r.exit_code, r.started_at, r.ended_at, r.duration_ms
           FROM app_runs r
           LEFT JOIN external_apps a ON a.id = r.app_id
           ORDER BY CASE WHEN r.status = 'running' THEN 0 ELSE 1 END,
                    r.started_at DESC, r.rowid DESC
           LIMIT 25`
        )
        .all();
      return rows.map((row) => ({
        id: row.id,
        appId: row.app_id,
        appName: row.app_name || row.app_id,
        pid: row.pid ?? null,
        status: row.status,
        exitCode: row.exit_code ?? null,
        startedAt: row.started_at,
        endedAt: row.ended_at ?? null,
        durationMs: row.duration_ms ?? null
      }));
    } catch {
      return [];
    }
  }

  function listTrainingJobs() {
    let jobs = [];
    if (training && typeof training.listJobs === 'function') {
      jobs = training.listJobs();
    } else {
      try {
        jobs = db.prepare('SELECT id, name, base_model, method, status, current_step, total_steps, created_at, updated_at FROM training_jobs ORDER BY created_at DESC LIMIT 25').all()
          .map((r) => ({
            id: r.id,
            name: r.name,
            baseModel: r.base_model,
            method: r.method,
            status: r.status,
            currentStep: Number(r.current_step ?? 0),
            totalSteps: Number(r.total_steps ?? 0),
            createdAt: r.created_at,
            updatedAt: r.updated_at
          }));
      } catch {
        jobs = [];
      }
    }
    return [...jobs]
      .sort((a, b) => Number(isActiveStatus(b.status)) - Number(isActiveStatus(a.status)))
      .slice(0, 25);
  }

  function listMissions() {
    let missions = [];
    if (managerAgent && typeof managerAgent.listMissions === 'function') {
      missions = managerAgent.listMissions();
    } else {
      try {
        missions = db.prepare('SELECT id, title, objective, status, summary, created_at, updated_at, completed_at FROM manager_missions ORDER BY created_at DESC LIMIT 25').all()
          .map((r) => ({
            id: r.id,
            title: r.title,
            objective: r.objective,
            status: r.status,
            summary: r.summary ?? null,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
            completedAt: r.completed_at ?? null
          }));
      } catch {
        missions = [];
      }
    }
    return [...missions]
      .sort((a, b) => Number(isActiveStatus(b.status)) - Number(isActiveStatus(a.status)))
      .slice(0, 25);
  }

  function getSnapshot() {
    const { cpuPercent, cpuCores } = computeCpuStats();
    const totalBytes = os.totalmem();
    const freeBytes = os.freemem();
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const memTotalMb = toMb(totalBytes);
    const memUsedMb = toMb(usedBytes);
    const memPercent = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0;

    const health = systemMetrics && typeof systemMetrics.getHealthSnapshot === 'function'
      ? systemMetrics.getHealthSnapshot()
      : null;
    const memUsage = process.memoryUsage();
    const nodeProcess = health?.process || {
      pid: process.pid,
      nodeVersion: process.version,
      rssMb: toMb(memUsage.rss),
      heapUsedMb: toMb(memUsage.heapUsed),
      heapTotalMb: toMb(memUsage.heapTotal),
      externalMb: toMb(memUsage.external),
      uptimeSec: Math.floor(process.uptime())
    };
    const storage = health?.storage || {
      dbBytes: 0,
      workspaceBytes: 0
    };

    return {
      cpuPercent,
      cpuCores,
      memTotalMb,
      memUsedMb,
      memPercent,
      nodeProcess,
      storage,
      externalRuns: listExternalRuns(),
      trainingJobs: listTrainingJobs(),
      missions: listMissions()
    };
  }

  async function endTask({ kind, id } = {}) {
    if (typeof id !== 'string' || !id.trim()) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "id" is required');
    }
    const cleanId = id.trim();

    if (kind === 'external-run') {
      if (!appLauncher || typeof appLauncher.stopRun !== 'function') {
        throw makeHttpError(400, 'BAD_REQUEST', 'External app launcher is not available');
      }
      const run = await appLauncher.stopRun(cleanId);
      const res = { ok: true, kind, id: cleanId, status: run?.status || 'stopped' };
      safeEmit('daily:task_manager', res);
      return res;
    }

    if (kind === 'training-job') {
      if (!training || typeof training.cancelJob !== 'function') {
        throw makeHttpError(400, 'BAD_REQUEST', 'Training manager is not available');
      }
      const job = await training.cancelJob(cleanId);
      const res = { ok: true, kind, id: cleanId, status: job?.status || 'cancelled' };
      safeEmit('daily:task_manager', res);
      return res;
    }

    if (kind === 'mission') {
      if (!managerAgent || typeof managerAgent.cancelMission !== 'function') {
        throw makeHttpError(400, 'BAD_REQUEST', 'Manager agent is not available');
      }
      const mission = await managerAgent.cancelMission(cleanId);
      const res = { ok: true, kind, id: cleanId, status: mission?.status || 'cancelled' };
      safeEmit('daily:task_manager', res);
      return res;
    }

    throw makeHttpError(
      400,
      'VALIDATION_ERROR',
      'Field "kind" must be one of: external-run, training-job, mission'
    );
  }

  return {
    getSnapshot,
    endTask
  };
}
