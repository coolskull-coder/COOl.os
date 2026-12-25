// Jarvis OS — System Telemetry, OS Pain-Point Solutions, External App Launcher & Autonomous Companion View
import { api, unwrapList } from '../api.js';

function normalizePainPoints(matrix) {
  if (Array.isArray(matrix)) return matrix;
  if (matrix && Array.isArray(matrix.solutions)) return matrix.solutions;
  if (matrix && Array.isArray(matrix.items)) return matrix.items;
  if (matrix && typeof matrix === 'object') {
    return Object.entries(matrix).map(([key, val]) => {
      if (val && typeof val === 'object') {
        return { id: key, ...val };
      }
      return { id: key, title: key, status: String(val) };
    });
  }
  return [];
}

export function createSystemView({ a11y, onPrivacyStatus }) {
  const panelEl = document.getElementById('panel-system');
  const privacySummaryEl = document.getElementById('sys-privacy-summary');
  const osSolutionsEl = document.getElementById('sys-os-solutions');
  const airGapToggle = document.getElementById('sys-airgap-toggle');
  const refreshBtn = document.getElementById('sys-refresh-btn');

  const registerForm = document.getElementById('ext-app-register-form');
  const appNameInput = document.getElementById('ext-app-name');
  const appCommandInput = document.getElementById('ext-app-command');
  const appArgsInput = document.getElementById('ext-app-args');
  const appCategoryInput = document.getElementById('ext-app-category');
  const appsListEl = document.getElementById('ext-apps-list');
  const runStatusEl = document.getElementById('ext-app-run-status');
  const runOutputEl = document.getElementById('ext-app-run-output');

  let activeRunId = null;
  let activeRunState = null;
  let latestPrivacyDetail = { telemetryEventsCount: 0, airGapMode: false };

  // Dynamic Autonomous Manager & Phone Companion card refs
  let companionStatusBadgeEl = null;
  let agentsListEl = null;
  let missionsListEl = null;
  let companionMetaEl = null;
  let missionObjectiveInput = null;
  let missionSubmitBtn = null;
  let failoverBtn = null;
  let companionFeedbackEl = null;

  function ensureManagerCompanionCard() {
    if (!panelEl || document.getElementById('sys-manager-companion-card')) return;
    const leftStack = panelEl.querySelector('.grid-2 > .stack');
    if (!leftStack) return;

    const card = document.createElement('div');
    card.id = 'sys-manager-companion-card';
    card.className = 'card stack-sm';

    const header = document.createElement('div');
    header.className = 'card-header';

    const title = document.createElement('h2');
    title.className = 'card-title';
    title.textContent = 'Autonomous Manager & Phone Companion';

    companionStatusBadgeEl = document.createElement('span');
    companionStatusBadgeEl.className = 'pill mono';
    companionStatusBadgeEl.textContent = 'checking';

    header.append(title, companionStatusBadgeEl);

    companionMetaEl = document.createElement('div');
    companionMetaEl.className = 'timeline-detail';
    companionMetaEl.textContent = 'Loading pre-installed coding agents and companion failover status...';

    agentsListEl = document.createElement('div');
    agentsListEl.className = 'row-wrap';

    missionsListEl = document.createElement('ul');
    missionsListEl.className = 'list-stack';
    missionsListEl.setAttribute('aria-label', 'Recent autonomous manager missions');

    const missionForm = document.createElement('form');
    missionForm.className = 'stack-sm';

    const objLabel = document.createElement('label');
    objLabel.className = 'field';
    const objSpan = document.createElement('span');
    objSpan.className = 'field-label';
    objSpan.textContent = 'Away-Mode Mission Objective';
    missionObjectiveInput = document.createElement('input');
    missionObjectiveInput.type = 'text';
    missionObjectiveInput.className = 'input';
    missionObjectiveInput.placeholder = 'e.g. Build and verify health reporter module while away';
    objLabel.append(objSpan, missionObjectiveInput);

    const actionsRow = document.createElement('div');
    actionsRow.className = 'row-wrap';

    missionSubmitBtn = document.createElement('button');
    missionSubmitBtn.type = 'submit';
    missionSubmitBtn.className = 'btn btn-primary btn-sm';
    missionSubmitBtn.textContent = 'Submit Away-Mode Mission';

    failoverBtn = document.createElement('button');
    failoverBtn.type = 'button';
    failoverBtn.className = 'btn btn-sm';
    failoverBtn.textContent = 'Prepare Shutdown Failover';

    const consoleLink = document.createElement('a');
    consoleLink.href = '/companion';
    consoleLink.className = 'btn btn-sm';
    consoleLink.textContent = 'Open Phone Companion & Manager Console';

    actionsRow.append(missionSubmitBtn, failoverBtn, consoleLink);
    missionForm.append(objLabel, actionsRow);

    companionFeedbackEl = document.createElement('div');
    companionFeedbackEl.className = 'small-note mono';

    missionForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const objective = (missionObjectiveInput?.value || '').trim() ||
        'Run autonomous coding verification and workspace audit';
      if (missionSubmitBtn) missionSubmitBtn.disabled = true;
      try {
        const created = await api.submitMission({
          objective,
          awayMode: true,
          notifyPhone: true
        });
        if (missionObjectiveInput) missionObjectiveInput.value = '';
        if (companionFeedbackEl) {
          companionFeedbackEl.textContent = `Mission ${created.id || ''} (${created.status || 'submitted'})`;
        }
        a11y.announce(`Autonomous away-mode mission submitted: ${created.title || objective}.`, 'polite');
        await refreshManagerAndCompanion();
      } catch (err) {
        if (companionFeedbackEl) {
          companionFeedbackEl.textContent = `Mission unavailable: ${err.message}`;
        }
        a11y.announce(`Mission submit failed: ${err.message}`, 'assertive');
      } finally {
        if (missionSubmitBtn) missionSubmitBtn.disabled = false;
      }
    });

    failoverBtn.addEventListener('click', async () => {
      failoverBtn.disabled = true;
      try {
        const snapshot = await api.prepareFailover({ reason: 'workstation-manual-failover' });
        if (companionFeedbackEl) {
          companionFeedbackEl.textContent = `Failover ready: ${snapshot.id} (${snapshot.activeMissionCount ?? 0} missions)`;
        }
        a11y.announce('Shutdown failover continuity snapshot prepared.', 'polite');
        await refreshManagerAndCompanion();
      } catch (err) {
        if (companionFeedbackEl) {
          companionFeedbackEl.textContent = `Failover unavailable: ${err.message}`;
        }
        a11y.announce(`Failover failed: ${err.message}`, 'assertive');
      } finally {
        failoverBtn.disabled = false;
      }
    });

    card.append(
      header,
      companionMetaEl,
      agentsListEl,
      missionsListEl,
      missionForm,
      companionFeedbackEl
    );
    leftStack.appendChild(card);
  }

  function renderManagerAndCompanion({ agentsRes, missionsRes, companionRes }) {
    if (!companionMetaEl || !agentsListEl || !missionsListEl) return;

    const agentsOk = agentsRes.status === 'fulfilled';
    const missionsOk = missionsRes.status === 'fulfilled';
    const companionOk = companionRes.status === 'fulfilled';

    const agents = agentsOk ? unwrapList(agentsRes.value, 'agents') : [];
    const readyCount = agents.filter((a) => a.status === 'ready').length;
    const missions = missionsOk ? unwrapList(missionsRes.value, 'missions') : [];
    const companion = companionOk ? companionRes.value : null;

    if (companionStatusBadgeEl) {
      if (!agentsOk && !companionOk) {
        companionStatusBadgeEl.textContent = 'offline';
        companionStatusBadgeEl.className = 'pill mono';
      } else {
        const pairedCount = Array.isArray(companion?.pairedDevices) ? companion.pairedDevices.length : 0;
        companionStatusBadgeEl.textContent = `${readyCount} agents · ${pairedCount} paired`;
        companionStatusBadgeEl.className = 'pill pill-ok mono';
      }
    }

    const latestFailover = companion?.latestFailover;
    const failoverInfo = latestFailover
      ? `Failover: ${latestFailover.id} (${latestFailover.reason})`
      : (companionOk ? `Failover: ${companion?.autoFailoverOnShutdown !== false ? 'armed on shutdown' : 'manual'}` : 'Companion API unavailable');
    const pairedNames = Array.isArray(companion?.pairedDevices) && companion.pairedDevices.length > 0
      ? companion.pairedDevices.map((d) => `${d.name} (${d.phoneNumberMasked || 'paired'})`).join(', ')
      : 'No phone paired yet';
    companionMetaEl.textContent = `Pre-installed Agents: ${readyCount}/${agents.length} ready · Phone: ${pairedNames} · ${failoverInfo}`;

    agentsListEl.textContent = '';
    for (const agent of agents) {
      const pill = document.createElement('span');
      pill.className = agent.status === 'ready' ? 'pill pill-ok' : 'pill';
      pill.textContent = `${agent.name || agent.id}: ${agent.status || 'ready'}`;
      agentsListEl.appendChild(pill);
    }

    missionsListEl.textContent = '';
    const recent = missions.slice(0, 3);
    if (recent.length === 0) {
      const li = document.createElement('li');
      li.className = 'small-note';
      li.textContent = missionsOk ? 'No autonomous missions launched yet.' : 'Manager missions endpoint unavailable.';
      missionsListEl.appendChild(li);
    } else {
      for (const m of recent) {
        const li = document.createElement('li');
        li.className = 'timeline-item';
        const row = document.createElement('div');
        row.className = 'timeline-item-header';
        const mTitle = document.createElement('span');
        mTitle.className = 'timeline-title';
        mTitle.textContent = m.title || m.objective || m.id;
        const mStatus = document.createElement('span');
        mStatus.className = 'pill';
        mStatus.textContent = m.status || 'pending';
        if (m.status === 'completed') mStatus.classList.add('pill-ok');
        else if (m.status === 'running') mStatus.classList.add('pill-warn');
        else if (m.status === 'failed') mStatus.classList.add('pill-danger');
        row.append(mTitle, mStatus);
        li.appendChild(row);
        missionsListEl.appendChild(li);
      }
    }
  }

  async function refreshManagerAndCompanion() {
    ensureManagerCompanionCard();
    const [agentsRes, missionsRes, companionRes] = await Promise.allSettled([
      api.listAgents(),
      api.listMissions(),
      api.getCompanionStatus()
    ]);
    renderManagerAndCompanion({ agentsRes, missionsRes, companionRes });
  }

  function renderPrivacyAndHealth(health, audit) {
    const settings = audit?.settings || health?.privacySummary || {};
    const airGap = Boolean(settings.airGapMode);
    const telemetryEventsCount = audit?.telemetryEventsCount ?? settings.telemetryEventsCount ?? 0;
    latestPrivacyDetail = { telemetryEventsCount, airGapMode: airGap };
    if (airGapToggle) airGapToggle.checked = airGap;
    if (typeof onPrivacyStatus === 'function') {
      onPrivacyStatus({
        telemetryEventsCount,
        airGapMode: airGap
      });
    }

    if (!privacySummaryEl) return;
    privacySummaryEl.textContent = '';

    const metricsGrid = document.createElement('div');
    metricsGrid.className = 'grid-3';

    const rssMb = health?.process?.rssMb ?? health?.overheadComparison?.jarvisDirectProcessRssMb ?? 0;
    const reduction = health?.overheadComparison?.ioOverheadReductionPct ?? 90;
    const telemetryCount = audit?.telemetryEventsCount ?? 0;
    const cdnCount = audit?.externalCdnCount ?? 0;
    const blockedCount = audit?.blockedRequests ?? 0;

    const tiles = [
      { label: 'Telemetry Events', value: `${telemetryCount} (Zero)` },
      { label: 'External CDNs', value: `${cdnCount} (Local)` },
      { label: 'Direct Process RSS', value: `${rssMb} MB` },
      { label: 'Isolation Mode', value: health?.isolationMode || 'direct-process-sandbox' },
      { label: 'VM/Docker Savings', value: `${reduction}%` },
      { label: 'Air-Gap Blocked', value: String(blockedCount) }
    ];

    for (const t of tiles) {
      const tile = document.createElement('div');
      tile.className = 'metric-tile';
      const lbl = document.createElement('div');
      lbl.className = 'metric-label';
      lbl.textContent = t.label;
      const val = document.createElement('div');
      val.className = 'metric-value';
      val.textContent = t.value;
      tile.append(lbl, val);
      metricsGrid.appendChild(tile);
    }

    privacySummaryEl.appendChild(metricsGrid);

    const recentLogs = Array.isArray(audit?.recentLogs) ? audit.recentLogs.slice(0, 5) : [];
    if (recentLogs.length > 0) {
      const auditBox = document.createElement('div');
      auditBox.className = 'stack-sm';
      const heading = document.createElement('div');
      heading.className = 'field-label';
      heading.textContent = 'Recent Network Audit Entries';
      auditBox.appendChild(heading);

      for (const entry of recentLogs) {
        const row = document.createElement('div');
        row.className = 'timeline-item';
        const allowed = entry.allowed === 1 || entry.allowed === true;
        row.textContent = `${allowed ? 'ALLOW' : 'BLOCK'} · ${entry.method || 'GET'} ${entry.destination} (${entry.reason || entry.category || 'audit'})`;
        auditBox.appendChild(row);
      }
      privacySummaryEl.appendChild(auditBox);
    }
  }

  function renderOsSolutions(matrix) {
    if (!osSolutionsEl) return;
    osSolutionsEl.textContent = '';

    const items = normalizePainPoints(matrix);
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'small-note';
      empty.textContent = 'No OS solution entries available.';
      osSolutionsEl.appendChild(empty);
      return;
    }

    for (const item of items) {
      const card = document.createElement('div');
      card.className = 'timeline-item';

      const header = document.createElement('div');
      header.className = 'timeline-item-header';

      const title = document.createElement('span');
      title.className = 'timeline-title';
      title.textContent = item.title || item.painPoint || item.problem || item.id;

      const status = document.createElement('span');
      status.className = item.status === 'warning' ? 'pill pill-warn' : 'pill pill-ok';
      status.textContent = item.status || 'resolved';

      header.append(title, status);

      const solutionText = item.jarvisSolution || item.solution || item.description || '';
      const detail = document.createElement('div');
      detail.className = 'timeline-detail';
      detail.textContent = item.legacyProblem && solutionText
        ? `${solutionText} (Replaces: ${item.legacyProblem})`
        : (solutionText || item.id || '');

      card.append(header, detail);
      osSolutionsEl.appendChild(card);
    }
  }

  function formatRunOutput(run) {
    if (!run) return;
    const status = run.status || 'unknown';
    const exitCode = run.exitCode ?? run.exit_code;
    const pid = run.pid;
    const duration = run.durationMs ?? run.duration_ms;

    if (runStatusEl) {
      runStatusEl.textContent = `${status}${exitCode !== null && exitCode !== undefined ? ` (exit ${exitCode})` : ''}`;
      runStatusEl.className = 'pill';
      if (status === 'exited' && exitCode === 0) runStatusEl.classList.add('pill-ok');
      else if (status === 'running') runStatusEl.classList.add('pill-warn');
      else if (status === 'failed' || status === 'stopped') runStatusEl.classList.add('pill-danger');
    }

    if (runOutputEl) {
      const lines = [
        `Run ID: ${run.id || run.runId || ''} | PID: ${pid ?? 'n/a'} | Status: ${status} | Exit Code: ${exitCode ?? 'n/a'}${duration !== null && duration !== undefined ? ` | Duration: ${duration}ms` : ''}`,
        run.stdout ? `--- STDOUT ---\n${run.stdout}` : '',
        run.stderr ? `--- STDERR ---\n${run.stderr}` : ''
      ].filter(Boolean);
      runOutputEl.textContent = lines.join('\n\n');
    }
  }

  function renderApps(apps) {
    if (!appsListEl) return;
    appsListEl.textContent = '';

    for (const app of apps) {
      const card = document.createElement('div');
      card.className = 'timeline-item';

      const header = document.createElement('div');
      header.className = 'timeline-item-header';

      const title = document.createElement('span');
      title.className = 'timeline-title';
      title.textContent = `${app.name} (${app.id})`;

      const catPill = document.createElement('span');
      catPill.className = 'pill';
      catPill.textContent = app.category || 'private';

      header.append(title, catPill);

      const detail = document.createElement('div');
      detail.className = 'timeline-detail';
      detail.textContent = app.description || `${app.command} ${Array.isArray(app.args) ? app.args.join(' ') : ''}`;

      const actions = document.createElement('div');
      actions.className = 'row-wrap';

      const launchBtn = document.createElement('button');
      launchBtn.type = 'button';
      launchBtn.className = 'btn btn-primary btn-sm';
      launchBtn.setAttribute('data-testid', `launch-app-${app.id}`);
      launchBtn.textContent = 'Launch';
      launchBtn.addEventListener('click', () => launchApp(app.id));
      actions.appendChild(launchBtn);

      if (activeRunState && activeRunState.appId === app.id && activeRunState.status === 'running') {
        const stopBtn = document.createElement('button');
        stopBtn.type = 'button';
        stopBtn.className = 'btn btn-danger btn-sm';
        stopBtn.textContent = 'Stop';
        stopBtn.addEventListener('click', () => stopActiveRun());
        actions.appendChild(stopBtn);
      }

      if (!app.isBuiltin && !app.is_builtin) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger btn-sm';
        delBtn.textContent = 'Remove';
        delBtn.addEventListener('click', async () => {
          try {
            await api.deleteApp(app.id);
            await refreshApps();
            a11y.announce(`Removed external app ${app.name}.`, 'polite');
          } catch (err) {
            a11y.announce(`Remove failed: ${err.message}`, 'assertive');
          }
        });
        actions.appendChild(delBtn);
      }

      card.append(header, detail, actions);
      appsListEl.appendChild(card);
    }
  }

  async function launchApp(appId) {
    try {
      const launched = await api.launchApp(appId, {});
      activeRunId = launched.runId;
      activeRunState = {
        id: launched.runId,
        appId,
        pid: launched.pid,
        status: launched.status || 'running',
        exitCode: null,
        stdout: '',
        stderr: ''
      };
      formatRunOutput(activeRunState);
      a11y.announce(`Launched external app ${appId} (PID ${launched.pid}).`, 'polite');

      for (let i = 0; i < 15; i += 1) {
        await new Promise((r) => window.setTimeout(r, 100));
        if (activeRunId !== launched.runId) break;
        const latest = await api.getAppRun(launched.runId);
        activeRunState = {
          ...latest,
          appId: latest.appId || latest.app_id || appId
        };
        formatRunOutput(activeRunState);
        if (latest.status && latest.status !== 'running') {
          break;
        }
      }
      await refreshApps();
    } catch (err) {
      if (runStatusEl) {
        runStatusEl.textContent = 'error';
        runStatusEl.className = 'pill pill-danger';
      }
      if (runOutputEl) runOutputEl.textContent = `Launch error: ${err.message}`;
      a11y.announce(`Failed to launch ${appId}: ${err.message}`, 'assertive');
    }
  }

  async function stopActiveRun() {
    if (!activeRunId) return;
    try {
      const res = await api.stopAppRun(activeRunId);
      activeRunState = { ...res, appId: res.appId || res.app_id || activeRunState?.appId };
      formatRunOutput(activeRunState);
      await refreshApps();
      a11y.announce('External app process stopped.', 'polite');
    } catch (err) {
      if (runOutputEl) runOutputEl.textContent = `Stop error: ${err.message}`;
    }
  }

  async function refreshApps() {
    const data = await api.listApps();
    renderApps(unwrapList(data, 'apps'));
  }

  async function refresh() {
    try {
      const [health, solutions, audit, appsData] = await Promise.all([
        api.getSystemHealth(),
        api.getOsSolutions(),
        api.getPrivacyAudit(),
        api.listApps()
      ]);
      renderPrivacyAndHealth(health, audit);
      renderOsSolutions(solutions);
      renderApps(unwrapList(appsData, 'apps'));
      await refreshManagerAndCompanion();
    } catch (err) {
      if (runOutputEl) runOutputEl.textContent = `System load error: ${err.message}`;
    }
  }

  function handleAppOutput(payload) {
    if (!payload || payload.runId !== activeRunId || !activeRunState) return;
    if (payload.stream === 'stderr') {
      activeRunState.stderr = (activeRunState.stderr || '') + (payload.chunk || '');
    } else {
      activeRunState.stdout = (activeRunState.stdout || '') + (payload.chunk || '');
    }
    formatRunOutput(activeRunState);
  }

  function handleAppExit(payload) {
    if (!payload || payload.runId !== activeRunId || !activeRunState) return;
    activeRunState.status = payload.status || 'exited';
    activeRunState.exitCode = payload.exitCode;
    activeRunState.durationMs = payload.durationMs;
    formatRunOutput(activeRunState);
  }

  function init() {
    ensureManagerCompanionCard();
    refreshBtn?.addEventListener('click', refresh);

    airGapToggle?.addEventListener('change', async () => {
      try {
        const nextAirGap = Boolean(airGapToggle.checked);
        const updated = await api.updatePrivacy({ airGapMode: nextAirGap });
        await refresh();
        const detail = {
          airGapMode: Boolean(updated?.airGapMode ?? latestPrivacyDetail.airGapMode ?? nextAirGap),
          telemetryEventsCount: updated?.telemetryEventsCount ?? latestPrivacyDetail.telemetryEventsCount ?? 0
        };
        if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
          window.dispatchEvent(new CustomEvent('jarvis:privacy-changed', { detail }));
        }
        a11y.announce(`Air-Gap mode ${detail.airGapMode ? 'enabled' : 'disabled'}.`, 'polite');
      } catch (err) {
        if (airGapToggle) airGapToggle.checked = latestPrivacyDetail.airGapMode;
        a11y.announce(`Privacy update failed: ${err.message}`, 'assertive');
      }
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('jarvis:privacy-changed', (event) => {
        const detail = event?.detail;
        if (!detail || typeof detail !== 'object') return;
        if (detail.airGapMode !== undefined) {
          latestPrivacyDetail.airGapMode = Boolean(detail.airGapMode);
          if (airGapToggle) {
            airGapToggle.checked = latestPrivacyDetail.airGapMode;
          }
        }
        if (detail.telemetryEventsCount !== undefined) {
          latestPrivacyDetail.telemetryEventsCount = Number(detail.telemetryEventsCount) || 0;
        }
        if (panelEl && !panelEl.hasAttribute('hidden')) {
          Promise.all([api.getSystemHealth(), api.getPrivacyAudit()])
            .then(([health, audit]) => renderPrivacyAndHealth(health, audit))
            .catch(() => {});
        }
      });
    }

    registerForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = (appNameInput?.value || '').trim();
      const command = (appCommandInput?.value || '').trim();
      const argsRaw = (appArgsInput?.value || '').trim();
      const args = argsRaw ? argsRaw.split(/\s+/) : [];
      const category = (appCategoryInput?.value || 'private').trim();
      if (!name || !command) return;

      try {
        await api.registerApp({ name, command, args, category });
        registerForm.reset();
        if (appCategoryInput) appCategoryInput.value = 'private';
        await refreshApps();
        a11y.announce(`Registered external app ${name}.`, 'polite');
      } catch (err) {
        if (runOutputEl) runOutputEl.textContent = `Register app failed: ${err.message}`;
        a11y.announce(`Register app failed: ${err.message}`, 'assertive');
      }
    });
  }

  return {
    init,
    refresh,
    save: refresh,
    runPrimary: refresh,
    handleAppOutput,
    handleAppExit,
    refreshManagerAndCompanion
  };
}
