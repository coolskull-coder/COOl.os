import { api as defaultApi, requestJson } from '../api.js';

export const APP_META = {
  id: 'taskmanager',
  label: 'Task Manager',
  title: 'Task Manager & Resource Monitor',
  defaultRect: { width: 900, height: 620 },
  keywords: ['task', 'manager', 'cpu', 'ram', 'memory', 'processes', 'monitor', 'kill']
};

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function createTaskManagerView({ a11y, api = defaultApi, windowManager = null } = {}) {
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-taskmanager') : null;
  let initialized = false;
  let domBuilt = false;

  let refreshBtnEl = null;
  let statusEl = null;
  let cpuValEl = null;
  let ramValEl = null;
  let nodeValEl = null;
  let storageValEl = null;
  let windowsBodyEl = null;
  let runsBodyEl = null;
  let jobsBodyEl = null;
  let missionsBodyEl = null;

  function fetchSnapshot() {
    if (typeof api?.getTaskManager === 'function') return api.getTaskManager();
    return requestJson('/api/daily/task-manager');
  }

  function postEndTask(kind, id) {
    if (typeof api?.endTask === 'function') return api.endTask({ kind, id });
    return requestJson('/api/daily/task-manager/end-task', {
      method: 'POST',
      body: { kind, id }
    });
  }

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function statusPill(status) {
    const s = String(status || 'unknown');
    if (s === 'running') return makeEl('span', 'pill pill-ok mono', s);
    if (s === 'paused' || s === 'pending') return makeEl('span', 'pill pill-warn mono', s);
    if (s === 'failed' || s === 'cancelled' || s === 'stopped') return makeEl('span', 'pill pill-danger mono', s);
    return makeEl('span', 'pill mono', s);
  }

  function buildTableCard(title, headers, bodyId) {
    const card = makeEl('div', 'card stack-sm');
    card.appendChild(makeEl('h2', 'card-title', title));
    const table = makeEl('table', 'data-table');
    const thead = document.createElement('thead');
    const tr = document.createElement('tr');
    for (const h of headers) {
      tr.appendChild(makeEl('th', null, h));
    }
    thead.appendChild(tr);
    const tbody = document.createElement('tbody');
    tbody.id = bodyId;
    table.append(thead, tbody);
    card.appendChild(table);
    return { card, tbody };
  }

  function ensureDom() {
    if (!panelEl || domBuilt) return;
    domBuilt = true;
    panelEl.textContent = '';

    const header = makeEl('div', 'panel-header');
    const titleWrap = document.createElement('div');
    titleWrap.append(
      makeEl('h1', 'panel-title', 'Task Manager & Resource Monitor'),
      makeEl('p', 'panel-subtitle', 'Live host CPU/RAM telemetry, virtual windows, external processes, training jobs, and missions.')
    );
    const toolbar = makeEl('div', 'panel-toolbar');
    refreshBtnEl = makeEl('button', 'btn btn-primary btn-sm', 'Refresh Telemetry');
    refreshBtnEl.type = 'button';
    refreshBtnEl.id = 'taskmgr-refresh-btn';
    toolbar.appendChild(refreshBtnEl);
    header.append(titleWrap, toolbar);

    statusEl = makeEl('div', 'small-note mono', 'Ready.');
    statusEl.id = 'taskmgr-status';

    // Top 4 metric tiles
    const metricsGrid = makeEl('div', 'grid-2');
    const makeMetricTile = (labelText, valueId) => {
      const tile = makeEl('div', 'metric-tile');
      tile.appendChild(makeEl('div', 'metric-label', labelText));
      const val = makeEl('div', 'metric-value', '--');
      val.id = valueId;
      tile.appendChild(val);
      return { tile, val };
    };
    const mCpu = makeMetricTile('CPU Utilization', 'taskmgr-cpu-val');
    const mRam = makeMetricTile('Host Memory (RAM)', 'taskmgr-ram-val');
    const mNode = makeMetricTile('Jarvis Process (RSS / Heap)', 'taskmgr-node-val');
    const mStorage = makeMetricTile('Workspace & SQLite Storage', 'taskmgr-storage-val');
    cpuValEl = mCpu.val;
    ramValEl = mRam.val;
    nodeValEl = mNode.val;
    storageValEl = mStorage.val;
    metricsGrid.append(mCpu.tile, mRam.tile, mNode.tile, mStorage.tile);

    const tablesStack = makeEl('div', 'stack');
    const winTbl = buildTableCard('Open Jarvis OS Windows', ['Window', 'Status', 'Workspace', 'Action'], 'taskmgr-windows-body');
    const runTbl = buildTableCard('External App Runs', ['App / Run ID', 'PID', 'Status', 'Action'], 'taskmgr-runs-body');
    const jobTbl = buildTableCard('Local LoRA Training Jobs', ['Job', 'Progress', 'Status', 'Action'], 'taskmgr-jobs-body');
    const misTbl = buildTableCard('Autonomous Manager Missions', ['Mission', 'Status', 'Updated', 'Action'], 'taskmgr-missions-body');

    windowsBodyEl = winTbl.tbody;
    runsBodyEl = runTbl.tbody;
    jobsBodyEl = jobTbl.tbody;
    missionsBodyEl = misTbl.tbody;

    tablesStack.append(winTbl.card, runTbl.card, jobTbl.card, misTbl.card);
    panelEl.append(header, statusEl, metricsGrid, tablesStack);
    bindEvents();
  }

  function appendEmptyRow(tbody, cols, text) {
    const tr = document.createElement('tr');
    const td = makeEl('td', 'muted', text);
    td.colSpan = cols;
    tr.appendChild(td);
    tbody.appendChild(tr);
  }

  function makeEndTaskButton(kind, id, label = 'End Task') {
    const btn = makeEl('button', 'btn btn-danger btn-sm', label);
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const res = await postEndTask(kind, id);
        if (statusEl) statusEl.textContent = `Ended ${kind} ${id} (${res.status}).`;
        a11y?.announce?.(`Ended ${kind} ${id}.`, 'polite');
        await refresh();
      } catch (err) {
        if (statusEl) statusEl.textContent = `End task failed: ${err.message}`;
        btn.disabled = false;
      }
    });
    return btn;
  }

  function renderSnapshot(data) {
    if (!data) return;
    if (cpuValEl) {
      cpuValEl.textContent = `${data.cpuPercent ?? 0}% (${data.cpuCores ?? 1} cores)`;
    }
    if (ramValEl) {
      ramValEl.textContent = `${data.memUsedMb ?? 0} / ${data.memTotalMb ?? 0} MB (${data.memPercent ?? 0}%)`;
    }
    if (nodeValEl) {
      const np = data.nodeProcess || {};
      nodeValEl.textContent = `${np.rssMb ?? 0} MB RSS · ${np.heapUsedMb ?? 0} MB Heap (PID ${np.pid ?? '-'})`;
    }
    if (storageValEl) {
      const st = data.storage || {};
      storageValEl.textContent = `DB ${formatBytes(st.dbBytes)} · Workspace ${formatBytes(st.workspaceBytes)}`;
    }

    if (windowsBodyEl) {
      windowsBodyEl.textContent = '';
      const openWins = windowManager?.getOpenWindows?.() || [];
      if (openWins.length === 0) {
        appendEmptyRow(windowsBodyEl, 4, 'No open virtual windows.');
      } else {
        for (const win of openWins) {
          const tr = document.createElement('tr');
          tr.append(
            makeEl('td', 'mono', win.title || win.id),
            makeEl('td', 'mono', win.isMinimized ? 'minimized' : 'open'),
            makeEl('td', 'mono', `WS ${win.workspaceIndex || 1}`)
          );
          const actionTd = document.createElement('td');
          const focusBtn = makeEl('button', 'btn btn-sm', 'Focus');
          focusBtn.type = 'button';
          focusBtn.addEventListener('click', () => {
            windowManager?.focusWindow?.(win.id);
          });
          actionTd.appendChild(focusBtn);
          tr.appendChild(actionTd);
          windowsBodyEl.appendChild(tr);
        }
      }
    }

    if (runsBodyEl) {
      runsBodyEl.textContent = '';
      const runs = Array.isArray(data.externalRuns) ? data.externalRuns : [];
      if (runs.length === 0) {
        appendEmptyRow(runsBodyEl, 4, 'No external app runs recorded.');
      } else {
        for (const run of runs) {
          const tr = document.createElement('tr');
          tr.append(
            makeEl('td', 'mono', `${run.appName || run.appId} (${run.id})`),
            makeEl('td', 'mono', run.pid ?? '-'),
          );
          const stTd = document.createElement('td');
          stTd.appendChild(statusPill(run.status));
          const actTd = document.createElement('td');
          if (run.status === 'running') {
            actTd.appendChild(makeEndTaskButton('external-run', run.id));
          } else {
            actTd.appendChild(makeEl('span', 'small-note', run.exitCode !== null ? `exit ${run.exitCode}` : 'done'));
          }
          tr.append(stTd, actTd);
          runsBodyEl.appendChild(tr);
        }
      }
    }

    if (jobsBodyEl) {
      jobsBodyEl.textContent = '';
      const jobs = Array.isArray(data.trainingJobs) ? data.trainingJobs : [];
      if (jobs.length === 0) {
        appendEmptyRow(jobsBodyEl, 4, 'No training jobs recorded.');
      } else {
        for (const job of jobs) {
          const tr = document.createElement('tr');
          tr.append(
            makeEl('td', 'mono', `${job.name} (${job.id})`),
            makeEl('td', 'mono', `${job.currentStep ?? 0}/${job.totalSteps ?? 0}`)
          );
          const stTd = document.createElement('td');
          stTd.appendChild(statusPill(job.status));
          const actTd = document.createElement('td');
          if (job.status === 'running' || job.status === 'paused') {
            actTd.appendChild(makeEndTaskButton('training-job', job.id, 'Cancel Job'));
          } else {
            actTd.appendChild(makeEl('span', 'small-note', job.status));
          }
          tr.append(stTd, actTd);
          jobsBodyEl.appendChild(tr);
        }
      }
    }

    if (missionsBodyEl) {
      missionsBodyEl.textContent = '';
      const missions = Array.isArray(data.missions) ? data.missions : [];
      if (missions.length === 0) {
        appendEmptyRow(missionsBodyEl, 4, 'No autonomous missions recorded.');
      } else {
        for (const mission of missions) {
          const tr = document.createElement('tr');
          tr.append(
            makeEl('td', 'mono', `${mission.title} (${mission.id})`)
          );
          const stTd = document.createElement('td');
          stTd.appendChild(statusPill(mission.status));
          tr.appendChild(stTd);
          tr.appendChild(makeEl('td', 'mono', mission.updatedAt || mission.createdAt || ''));
          const actTd = document.createElement('td');
          if (mission.status === 'running' || mission.status === 'paused') {
            actTd.appendChild(makeEndTaskButton('mission', mission.id, 'Cancel Mission'));
          } else {
            actTd.appendChild(makeEl('span', 'small-note', mission.status));
          }
          tr.appendChild(actTd);
          missionsBodyEl.appendChild(tr);
        }
      }
    }
  }

  function bindEvents() {
    refreshBtnEl?.addEventListener('click', () => void refresh());
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;
    try {
      const data = await fetchSnapshot();
      renderSnapshot(data);
    } catch (err) {
      if (statusEl) statusEl.textContent = `Task Manager unavailable: ${err.message}`;
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;
    ensureDom();
  }

  return {
    init,
    refresh,
    save: refresh,
    runPrimary: refresh
  };
}
