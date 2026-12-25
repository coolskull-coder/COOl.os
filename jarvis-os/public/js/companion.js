// Jarvis OS — Mobile-First Phone Companion & Autonomous Manager Client

const THEMES = ['slate', 'paper', 'high-contrast'];
const THEME_LABELS = {
  slate: 'Theme: Slate',
  paper: 'Theme: Paper',
  'high-contrast': 'Theme: High Contrast'
};

async function requestJson(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body !== undefined && typeof options.body !== 'string') {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, {
    ...options,
    headers,
    body:
      options.body !== undefined && typeof options.body !== 'string'
        ? JSON.stringify(options.body)
        : options.body
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg = (data && typeof data === 'object' && data.error) || res.statusText || 'Request failed';
    const err = new Error(msg);
    err.status = res.status;
    err.code = (data && typeof data === 'object' && data.code) || 'HTTP_ERROR';
    throw err;
  }
  return data;
}

function unwrapList(payload, key) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload[key])) return payload[key];
  return [];
}

function pillClassForStatus(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'ready' || s === 'completed' || s === 'paired' || s === 'delivered_local' || s === 'delivered_relay') {
    return 'pill pill-ok';
  }
  if (s === 'running' || s === 'pending') {
    return 'pill pill-accent';
  }
  if (s === 'paused' || s === 'relay_unreachable' || s === 'relay_error') {
    return 'pill pill-warn';
  }
  if (s === 'failed' || s === 'cancelled' || s === 'blocked_air_gap') {
    return 'pill pill-danger';
  }
  return 'pill';
}

function makeEl(tag, className, textContent) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (textContent !== undefined && textContent !== null) {
    el.textContent = String(textContent);
  }
  return el;
}

function formatTs(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

document.addEventListener('DOMContentLoaded', () => {
  const agentsListEl = document.getElementById('companion-agents-list');
  const agentsReadyCountEl = document.getElementById('agents-ready-count');
  const missionsListEl = document.getElementById('companion-missions-list');
  const missionFormEl = document.getElementById('companion-mission-form');
  const missionTitleEl = document.getElementById('mission-title-input');
  const missionObjectiveEl = document.getElementById('mission-objective-input');
  const missionAwayEl = document.getElementById('mission-away-checkbox');
  const missionNotifyEl = document.getElementById('mission-notify-checkbox');
  const missionFormStatusEl = document.getElementById('mission-form-status');

  const pairFormEl = document.getElementById('companion-pair-form');
  const pairNameEl = document.getElementById('pair-name-input');
  const pairPhoneEl = document.getElementById('pair-phone-input');
  const pairPlatformEl = document.getElementById('pair-platform-select');
  const pairRelayEl = document.getElementById('pair-relay-input');
  const pairFailoverEl = document.getElementById('pair-failover-checkbox');
  const pairFormStatusEl = document.getElementById('pair-form-status');
  const devicesListEl = document.getElementById('companion-devices-list');

  const notifyFormEl = document.getElementById('companion-notify-form');
  const notifyTypeEl = document.getElementById('notify-type-select');
  const notifyPriorityEl = document.getElementById('notify-priority-select');
  const notifyTitleEl = document.getElementById('notify-title-input');
  const notifyMessageEl = document.getElementById('notify-message-input');
  const notifyFormStatusEl = document.getElementById('notify-form-status');
  const notificationsListEl = document.getElementById('companion-notifications-list');

  const failoverStatusEl = document.getElementById('companion-failover-status');
  const failoverBtnEl = document.getElementById('companion-failover-btn');
  const refreshBtnEl = document.getElementById('companion-refresh-btn');
  const sseBadgeEl = document.getElementById('companion-sse-badge');
  const themeBtnEl = document.getElementById('companion-theme-btn');
  const liveRegionEl = document.getElementById('companion-live-region');

  function announce(message) {
    if (!liveRegionEl) return;
    liveRegionEl.textContent = '';
    liveRegionEl.textContent = message;
  }

  function setSseBadge(connected) {
    if (!sseBadgeEl) return;
    sseBadgeEl.textContent = '';
    sseBadgeEl.className = connected ? 'status-badge status-badge-ok' : 'status-badge status-badge-warn';
    const dot = makeEl('span', connected ? 'status-dot status-dot-ok' : 'status-dot status-dot-warn');
    dot.setAttribute('aria-hidden', 'true');
    const label = makeEl('span', null, connected ? 'Live Relay Connected' : 'Reconnecting...');
    sseBadgeEl.append(dot, label);
  }

  function applyTheme(theme) {
    const clean = THEMES.includes(theme) ? theme : 'slate';
    document.documentElement.setAttribute('data-theme', clean);
    if (themeBtnEl) {
      themeBtnEl.textContent = THEME_LABELS[clean] || 'Theme';
    }
  }

  function renderAgents(agents) {
    if (!agentsListEl) return;
    agentsListEl.textContent = '';
    const readyCount = agents.filter((a) => a.status === 'ready').length;
    if (agentsReadyCountEl) {
      agentsReadyCountEl.textContent = `${readyCount} ready`;
    }
    if (agents.length === 0) {
      agentsListEl.append(makeEl('li', 'muted', 'No coding agents registered.'));
      return;
    }

    for (const agent of agents) {
      const li = makeEl('li', 'agent-item');
      li.setAttribute('data-agent-id', agent.id);

      const top = makeEl('div', 'item-top');
      top.append(
        makeEl('span', 'item-title', `${agent.name} · ${agent.role}`),
        makeEl('span', pillClassForStatus(agent.status), agent.status)
      );

      const meta = makeEl(
        'div',
        'item-meta',
        `id=${agent.id} · domain=${agent.domain} · tasksCompleted=${agent.tasksCompleted ?? 0}`
      );

      const caps = makeEl('div', 'cap-row');
      for (const cap of agent.capabilities || []) {
        caps.append(makeEl('span', 'pill', cap));
      }

      li.append(top, meta, caps);
      agentsListEl.append(li);
    }
  }

  function renderMissions(missions) {
    if (!missionsListEl) return;
    missionsListEl.textContent = '';

    if (missions.length === 0) {
      missionsListEl.append(
        makeEl('p', 'muted', 'No autonomous missions yet. Launch one above to delegate to the 5 coding agents.')
      );
      return;
    }

    for (const mission of missions) {
      const card = makeEl('article', 'mission-card');
      card.setAttribute('data-mission-id', mission.id);

      const top = makeEl('div', 'item-top');
      top.append(makeEl('span', 'item-title', mission.title));

      const badges = makeEl('div', 'cap-row');
      badges.append(makeEl('span', pillClassForStatus(mission.status), mission.status));
      if (mission.awayMode) {
        badges.append(makeEl('span', 'pill pill-accent', 'away-mode'));
      }
      if (mission.notifyPhone) {
        badges.append(makeEl('span', 'pill', 'phone-notify'));
      }
      top.append(badges);

      const objEl = makeEl('p', 'muted', mission.objective);
      const metaEl = makeEl(
        'div',
        'item-meta',
        `id=${mission.id} · updated=${formatTs(mission.updatedAt)}${mission.summary ? ` · ${mission.summary}` : ''}`
      );

      const delList = makeEl('ul', 'delegation-list');
      for (const del of mission.delegations || []) {
        const row = makeEl('li', 'delegation-row');
        const head = makeEl('div', 'delegation-head');
        head.append(
          makeEl('span', 'mono', `${del.stepOrder}. [${del.agentId}] ${del.taskTitle}`),
          makeEl('span', pillClassForStatus(del.status), del.status)
        );
        row.append(head);
        if (del.outputSummary) {
          row.append(makeEl('div', 'item-meta', del.outputSummary));
        }
        delList.append(row);
      }

      const actions = makeEl('div', 'mission-actions');
      if (mission.status === 'running') {
        const pauseBtn = makeEl('button', 'btn btn-sm', 'Pause');
        pauseBtn.type = 'button';
        pauseBtn.addEventListener('click', () => handleMissionAction(mission.id, 'pause'));
        actions.append(pauseBtn);
      } else if (mission.status === 'paused') {
        const resumeBtn = makeEl('button', 'btn btn-primary btn-sm', 'Resume');
        resumeBtn.type = 'button';
        resumeBtn.addEventListener('click', () => handleMissionAction(mission.id, 'resume'));
        actions.append(resumeBtn);
      }

      if (mission.status === 'running' || mission.status === 'paused') {
        const cancelBtn = makeEl('button', 'btn btn-danger btn-sm', 'Cancel');
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', () => handleMissionAction(mission.id, 'cancel'));
        actions.append(cancelBtn);
      }

      card.append(top, objEl, metaEl, delList);
      if (actions.childElementCount > 0) {
        card.append(actions);
      }
      missionsListEl.append(card);
    }
  }

  function renderDevices(devices) {
    if (!devicesListEl) return;
    devicesListEl.textContent = '';

    if (devices.length === 0) {
      devicesListEl.append(makeEl('li', 'muted', 'No phone devices paired yet.'));
      return;
    }

    for (const device of devices) {
      const li = makeEl('li', 'compact-item');
      const top = makeEl('div', 'item-top');
      top.append(
        makeEl('span', 'item-title', `${device.name} (${device.platform})`),
        makeEl('span', pillClassForStatus(device.status), `code: ${device.pairingCode}`)
      );
      const meta = makeEl(
        'div',
        'item-meta',
        `${device.phoneNumberMasked} · failover=${device.autoFailoverOnShutdown ? 'on' : 'off'}${
          device.relayUrl ? ` · relay=${device.relayUrl}` : ' · local-relay'
        }`
      );
      li.append(top, meta);
      devicesListEl.append(li);
    }
  }

  function renderNotifications(notifications) {
    if (!notificationsListEl) return;
    notificationsListEl.textContent = '';

    if (notifications.length === 0) {
      notificationsListEl.append(makeEl('li', 'muted', 'No notifications dispatched yet.'));
      return;
    }

    for (const notif of notifications) {
      const li = makeEl('li', 'compact-item');
      const top = makeEl('div', 'item-top');
      top.append(
        makeEl('span', 'item-title', `[${String(notif.type).toUpperCase()}] ${notif.title}`),
        makeEl('span', pillClassForStatus(notif.deliveryStatus), notif.deliveryStatus)
      );
      const msg = makeEl('p', 'muted', notif.message);
      const meta = makeEl(
        'div',
        'item-meta',
        `priority=${notif.priority} · at=${formatTs(notif.createdAt)}`
      );
      li.append(top, msg, meta);
      notificationsListEl.append(li);
    }
  }

  function renderFailover(snapshot) {
    if (!failoverStatusEl) return;
    failoverStatusEl.textContent = '';

    if (!snapshot) {
      failoverStatusEl.append(
        makeEl(
          'p',
          'muted',
          'No shutdown failover snapshot recorded yet. Click "Prepare Failover Snapshot" or shut down the PC server cleanly to generate one automatically.'
        )
      );
      return;
    }

    const header = makeEl('div', 'item-top');
    header.append(
      makeEl('span', 'item-title', `Continuity Snapshot ${snapshot.id}`),
      makeEl(
        'span',
        snapshot.continuityReady ? 'pill pill-ok' : 'pill pill-warn',
        snapshot.continuityReady ? 'continuity-ready' : 'pending'
      )
    );

    const grid = makeEl('div', 'failover-metrics');

    const m1 = makeEl('div', 'metric-chip');
    m1.append(makeEl('div', 'metric-chip-label', 'Reason'), makeEl('div', 'metric-chip-value', snapshot.reason));

    const m2 = makeEl('div', 'metric-chip');
    m2.append(
      makeEl('div', 'metric-chip-label', 'Active Missions'),
      makeEl('div', 'metric-chip-value', String(snapshot.activeMissionCount ?? 0))
    );

    const m3 = makeEl('div', 'metric-chip');
    m3.append(
      makeEl('div', 'metric-chip-label', 'Captured At'),
      makeEl('div', 'metric-chip-value', formatTs(snapshot.createdAt))
    );

    grid.append(m1, m2, m3);
    const pathNote = makeEl('div', 'item-meta', `path=${snapshot.snapshotPath || 'failover-snapshot.json'}`);
    failoverStatusEl.append(header, grid, pathNote);
  }

  async function refreshAgents() {
    const data = await requestJson('/api/agents');
    renderAgents(unwrapList(data, 'agents'));
  }

  async function refreshMissions() {
    const data = await requestJson('/api/manager/missions');
    renderMissions(unwrapList(data, 'missions'));
  }

  async function refreshCompanionStatus() {
    const status = await requestJson('/api/companion/status');
    renderDevices(status.pairedDevices || []);
    renderNotifications(status.recentNotifications || []);
    renderFailover(status.latestFailover || null);
  }

  async function refreshAll() {
    await Promise.allSettled([
      refreshAgents(),
      refreshMissions(),
      refreshCompanionStatus()
    ]);
  }

  async function handleMissionAction(id, action) {
    try {
      await requestJson(`/api/manager/missions/${encodeURIComponent(id)}/${action}`, {
        method: 'POST',
        body: {}
      });
      await Promise.all([refreshMissions(), refreshAgents()]);
      announce(`Mission ${id} ${action}d.`);
    } catch (err) {
      if (missionFormStatusEl) {
        missionFormStatusEl.textContent = `Error: ${err.message}`;
      }
    }
  }

  if (missionFormEl) {
    missionFormEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = missionTitleEl?.value?.trim() || '';
      const objective = missionObjectiveEl?.value?.trim() || '';
      if (!objective) return;
      if (missionFormStatusEl) missionFormStatusEl.textContent = 'Submitting mission...';
      try {
        const created = await requestJson('/api/manager/missions', {
          method: 'POST',
          body: {
            title,
            objective,
            awayMode: Boolean(missionAwayEl?.checked),
            notifyPhone: Boolean(missionNotifyEl?.checked)
          }
        });
        if (missionTitleEl) missionTitleEl.value = '';
        if (missionObjectiveEl) missionObjectiveEl.value = '';
        if (missionFormStatusEl) {
          missionFormStatusEl.textContent = `Launched ${created.id} (${created.status})`;
        }
        announce(`Autonomous mission ${created.title} launched.`);
        await refreshMissions();
      } catch (err) {
        if (missionFormStatusEl) missionFormStatusEl.textContent = `Error: ${err.message}`;
      }
    });
  }

  if (pairFormEl) {
    pairFormEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = pairNameEl?.value?.trim() || '';
      const phoneNumber = pairPhoneEl?.value?.trim() || '';
      const platform = pairPlatformEl?.value || 'android';
      const relayUrl = pairRelayEl?.value?.trim() || null;
      const autoFailoverOnShutdown = Boolean(pairFailoverEl?.checked);
      if (pairFormStatusEl) pairFormStatusEl.textContent = 'Pairing device...';
      try {
        const paired = await requestJson('/api/companion/pair', {
          method: 'POST',
          body: { name, phoneNumber, platform, relayUrl, autoFailoverOnShutdown }
        });
        if (pairNameEl) pairNameEl.value = '';
        if (pairPhoneEl) pairPhoneEl.value = '';
        if (pairRelayEl) pairRelayEl.value = '';
        if (pairFormStatusEl) {
          pairFormStatusEl.textContent = `Paired ${paired.name} · Code ${paired.pairingCode}`;
        }
        announce(`Paired phone ${paired.name} with code ${paired.pairingCode}.`);
        await refreshCompanionStatus();
      } catch (err) {
        if (pairFormStatusEl) pairFormStatusEl.textContent = `Error: ${err.message}`;
      }
    });
  }

  if (notifyFormEl) {
    notifyFormEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      const type = notifyTypeEl?.value || 'push';
      const priority = notifyPriorityEl?.value || 'normal';
      const title = notifyTitleEl?.value?.trim() || '';
      const message = notifyMessageEl?.value?.trim() || '';
      if (notifyFormStatusEl) notifyFormStatusEl.textContent = 'Dispatching alert...';
      try {
        const notif = await requestJson('/api/companion/notify', {
          method: 'POST',
          body: { type, priority, title, message }
        });
        if (notifyTitleEl) notifyTitleEl.value = '';
        if (notifyMessageEl) notifyMessageEl.value = '';
        if (notifyFormStatusEl) {
          notifyFormStatusEl.textContent = `${notif.type.toUpperCase()} -> ${notif.deliveryStatus}`;
        }
        announce(`Notification ${notif.title} status: ${notif.deliveryStatus}.`);
        await refreshCompanionStatus();
      } catch (err) {
        if (notifyFormStatusEl) notifyFormStatusEl.textContent = `Error: ${err.message}`;
      }
    });
  }

  if (failoverBtnEl) {
    failoverBtnEl.addEventListener('click', async () => {
      failoverBtnEl.disabled = true;
      try {
        const snapshot = await requestJson('/api/companion/failover', {
          method: 'POST',
          body: { reason: 'manual-companion-handoff' }
        });
        renderFailover(snapshot);
        announce(`Failover snapshot ${snapshot.id} ready.`);
      } catch (err) {
        if (failoverStatusEl) {
          failoverStatusEl.textContent = '';
          failoverStatusEl.append(makeEl('p', 'muted', `Failover error: ${err.message}`));
        }
      } finally {
        failoverBtnEl.disabled = false;
      }
    });
  }

  if (refreshBtnEl) {
    refreshBtnEl.addEventListener('click', () => {
      void refreshAll();
    });
  }

  if (themeBtnEl) {
    themeBtnEl.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') || 'slate';
      const next = THEMES[(THEMES.indexOf(current) + 1) % THEMES.length];
      applyTheme(next);
    });
  }

  // Subscribe to SSE for real-time updates (zero idle polling)
  const source = new EventSource('/api/events');
  source.addEventListener('connected', () => setSseBadge(true));
  source.addEventListener('manager:mission', () => {
    void refreshMissions();
    void refreshAgents();
  });
  source.addEventListener('companion:event', () => {
    void refreshCompanionStatus();
  });
  source.addEventListener('error', () => setSseBadge(false));

  // Initial load
  void requestJson('/api/system/accessibility')
    .then((a11y) => {
      if (a11y?.theme) applyTheme(a11y.theme);
      if (a11y?.fontScale) {
        document.documentElement.setAttribute('data-font-scale', String(a11y.fontScale));
      }
      if (a11y?.reducedMotion !== undefined) {
        document.documentElement.setAttribute('data-reduced-motion', String(Boolean(a11y.reducedMotion)));
      }
    })
    .catch(() => {});

  void refreshAll();
});
