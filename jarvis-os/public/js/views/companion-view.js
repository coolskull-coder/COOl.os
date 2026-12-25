// Jarvis OS — Dedicated Phone Companion & Autonomous Manager Window View (#panel-companion)
import { api, requestJson, unwrapList } from '../api.js';

export function createCompanionView({ a11y } = {}) {
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-companion') : null;

  let initialized = false;
  let domBuilt = false;

  // Unique companion-win-* element references (never duplicates #sys-* or companion.html IDs)
  let statusPillEl = null;
  let refreshBtnEl = null;
  let feedbackEl = null;
  let agentsListEl = null;

  let missionFormEl = null;
  let missionTitleEl = null;
  let missionObjectiveEl = null;
  let missionAwayEl = null;
  let missionNotifyEl = null;
  let missionsListEl = null;

  let pairFormEl = null;
  let pairNameEl = null;
  let pairPhoneEl = null;
  let pairPlatformEl = null;
  let pairRelayEl = null;
  let pairFailoverEl = null;
  let devicesListEl = null;

  let notifyFormEl = null;
  let notifyTypeEl = null;
  let notifyPriorityEl = null;
  let notifyTitleEl = null;
  let notifyMessageEl = null;
  let notificationsListEl = null;

  let failoverBtnEl = null;
  let failoverLatestBtnEl = null;
  let failoverBoxEl = null;

  function fetchAgents() {
    return typeof api.listAgents === 'function'
      ? api.listAgents()
      : requestJson('/api/agents');
  }

  function fetchMissions() {
    return typeof api.listMissions === 'function'
      ? api.listMissions()
      : requestJson('/api/manager/missions');
  }

  function postCreateMission(body) {
    if (typeof api.createMission === 'function') return api.createMission(body);
    if (typeof api.submitMission === 'function') return api.submitMission(body);
    return requestJson('/api/manager/missions', { method: 'POST', body });
  }

  function postMissionControl(id, action) {
    return requestJson(`/api/manager/missions/${encodeURIComponent(id)}/${action}`, {
      method: 'POST',
      body: {}
    });
  }

  function fetchCompanionStatus() {
    return typeof api.getCompanionStatus === 'function'
      ? api.getCompanionStatus()
      : requestJson('/api/companion/status');
  }

  function postPairCompanion(body) {
    return typeof api.pairCompanion === 'function'
      ? api.pairCompanion(body)
      : requestJson('/api/companion/pair', { method: 'POST', body });
  }

  function postNotifyCompanion(body) {
    return typeof api.notifyCompanion === 'function'
      ? api.notifyCompanion(body)
      : requestJson('/api/companion/notify', { method: 'POST', body });
  }

  function postPrepareFailover(body) {
    return typeof api.prepareFailover === 'function'
      ? api.prepareFailover(body)
      : requestJson('/api/companion/failover', { method: 'POST', body });
  }

  function fetchLatestFailover() {
    return typeof api.getLatestFailover === 'function'
      ? api.getLatestFailover()
      : requestJson('/api/companion/failover/latest');
  }

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function pillClass(status) {
    const s = String(status || '').toLowerCase();
    if (
      s === 'ready' ||
      s === 'completed' ||
      s === 'paired' ||
      s === 'delivered_local' ||
      s === 'delivered_relay'
    ) {
      return 'pill pill-ok';
    }
    if (s === 'running' || s === 'pending' || s === 'paused' || s === 'relay_unreachable') {
      return 'pill pill-warn';
    }
    if (s === 'failed' || s === 'cancelled' || s === 'blocked_air_gap' || s === 'relay_error') {
      return 'pill pill-danger';
    }
    return 'pill';
  }

  function ensureDom() {
    if (!panelEl || domBuilt) return;
    domBuilt = true;
    panelEl.textContent = '';

    // Header
    const header = makeEl('div', 'panel-header');
    const titleWrap = document.createElement('div');
    titleWrap.append(
      makeEl('h1', 'panel-title', 'Phone Companion & Autonomous Manager'),
      makeEl(
        'p',
        'panel-subtitle',
        'Pre-installed coding agents, away-mode missions, phone pairing, call/SMS/push alerts, and shutdown failover.'
      )
    );

    const toolbar = makeEl('div', 'panel-toolbar');
    statusPillEl = makeEl('span', 'pill mono', 'checking');
    statusPillEl.id = 'companion-win-status-pill';

    refreshBtnEl = makeEl('button', 'btn btn-sm', 'Refresh Companion');
    refreshBtnEl.type = 'button';
    refreshBtnEl.id = 'companion-win-refresh-btn';

    const openMobileLink = makeEl('a', 'btn btn-sm', 'Mobile Console (/companion)');
    openMobileLink.href = '/companion';

    toolbar.append(statusPillEl, refreshBtnEl, openMobileLink);
    header.append(titleWrap, toolbar);

    feedbackEl = makeEl('div', 'small-note mono');
    feedbackEl.id = 'companion-win-feedback';

    const mainGrid = makeEl('div', 'grid-2');
    const leftCol = makeEl('div', 'stack');
    const rightCol = makeEl('div', 'stack');

    // Left 1: Pre-Installed Agents
    const agentsCard = makeEl('div', 'card stack-sm');
    const agentsHeader = makeEl('div', 'card-header');
    agentsHeader.append(makeEl('h2', 'card-title', 'Pre-Installed Coding Agents'));
    agentsListEl = makeEl('ul', 'list-stack');
    agentsListEl.id = 'companion-win-agents-list';
    agentsListEl.setAttribute('aria-label', 'Pre-installed coding agents');
    agentsCard.append(agentsHeader, agentsListEl);

    // Left 2: Away-Mode Missions
    const missionsCard = makeEl('div', 'card stack-sm');
    const missionsHeader = makeEl('div', 'card-header');
    missionsHeader.append(makeEl('h2', 'card-title', 'Away-Mode Autonomous Missions'));

    missionFormEl = makeEl('form', 'stack-sm');
    missionFormEl.id = 'companion-win-mission-form';

    const mTitleField = makeEl('label', 'field');
    mTitleField.append(makeEl('span', 'field-label', 'Mission Title (optional)'));
    missionTitleEl = document.createElement('input');
    missionTitleEl.type = 'text';
    missionTitleEl.id = 'companion-win-mission-title';
    missionTitleEl.className = 'input';
    missionTitleEl.placeholder = 'e.g. Nightly Security & Module Verification';
    mTitleField.appendChild(missionTitleEl);

    const mObjField = makeEl('label', 'field');
    mObjField.append(makeEl('span', 'field-label', 'Mission Objective'));
    missionObjectiveEl = document.createElement('input');
    missionObjectiveEl.type = 'text';
    missionObjectiveEl.id = 'companion-win-mission-objective';
    missionObjectiveEl.className = 'input';
    missionObjectiveEl.placeholder = 'Build and verify health reporter module while away';
    missionObjectiveEl.required = true;
    mObjField.appendChild(missionObjectiveEl);

    const mChecksRow = makeEl('div', 'row-wrap');
    const awayLabel = makeEl('label', 'checkbox-row');
    missionAwayEl = document.createElement('input');
    missionAwayEl.type = 'checkbox';
    missionAwayEl.id = 'companion-win-mission-away';
    missionAwayEl.checked = true;
    awayLabel.append(missionAwayEl, makeEl('span', null, 'Away Mode'));

    const notifyLabel = makeEl('label', 'checkbox-row');
    missionNotifyEl = document.createElement('input');
    missionNotifyEl.type = 'checkbox';
    missionNotifyEl.id = 'companion-win-mission-notify';
    missionNotifyEl.checked = true;
    notifyLabel.append(missionNotifyEl, makeEl('span', null, 'Notify Paired Phone'));

    const launchMissionBtn = makeEl('button', 'btn btn-primary btn-sm', 'Launch Away Mission');
    launchMissionBtn.type = 'submit';
    mChecksRow.append(awayLabel, notifyLabel, launchMissionBtn);
    missionFormEl.append(mTitleField, mObjField, mChecksRow);

    missionsListEl = makeEl('ul', 'list-stack');
    missionsListEl.id = 'companion-win-missions-list';
    missionsListEl.setAttribute('aria-label', 'Autonomous missions list');

    missionsCard.append(missionsHeader, missionFormEl, missionsListEl);

    // Right 1: Phone Device Pairing
    const pairCard = makeEl('div', 'card stack-sm');
    const pairHeader = makeEl('div', 'card-header');
    pairHeader.append(makeEl('h2', 'card-title', 'Phone Pairing'));

    pairFormEl = makeEl('form', 'stack-sm');
    pairFormEl.id = 'companion-win-pair-form';

    const pairRow1 = makeEl('div', 'grid-2');
    const pNameField = makeEl('label', 'field');
    pNameField.append(makeEl('span', 'field-label', 'Device Name'));
    pairNameEl = document.createElement('input');
    pairNameEl.type = 'text';
    pairNameEl.id = 'companion-win-pair-name';
    pairNameEl.className = 'input';
    pairNameEl.placeholder = 'Pixel 9 Pro';
    pairNameEl.required = true;
    pNameField.appendChild(pairNameEl);

    const pPhoneField = makeEl('label', 'field');
    pPhoneField.append(makeEl('span', 'field-label', 'Phone Number'));
    pairPhoneEl = document.createElement('input');
    pairPhoneEl.type = 'text';
    pairPhoneEl.id = 'companion-win-pair-phone';
    pairPhoneEl.className = 'input input-mono';
    pairPhoneEl.placeholder = '+91-9876543210';
    pairPhoneEl.required = true;
    pPhoneField.appendChild(pairPhoneEl);
    pairRow1.append(pNameField, pPhoneField);

    const pairRow2 = makeEl('div', 'grid-2');
    const pPlatField = makeEl('label', 'field');
    pPlatField.append(makeEl('span', 'field-label', 'Platform'));
    pairPlatformEl = document.createElement('select');
    pairPlatformEl.id = 'companion-win-pair-platform';
    pairPlatformEl.className = 'select';
    for (const [val, lbl] of [
      ['android', 'Android'],
      ['ios', 'iOS'],
      ['web', 'Mobile Web']
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      pairPlatformEl.appendChild(opt);
    }
    pPlatField.appendChild(pairPlatformEl);

    const pRelayField = makeEl('label', 'field');
    pRelayField.append(makeEl('span', 'field-label', 'Optional Relay URL'));
    pairRelayEl = document.createElement('input');
    pairRelayEl.type = 'url';
    pairRelayEl.id = 'companion-win-pair-relay';
    pairRelayEl.className = 'input input-mono';
    pairRelayEl.placeholder = 'http://127.0.0.1:4190/relay';
    pRelayField.appendChild(pairRelayEl);
    pairRow2.append(pPlatField, pRelayField);

    const pairRow3 = makeEl('div', 'row-between');
    const pFailLabel = makeEl('label', 'checkbox-row');
    pairFailoverEl = document.createElement('input');
    pairFailoverEl.type = 'checkbox';
    pairFailoverEl.id = 'companion-win-pair-failover';
    pairFailoverEl.checked = true;
    pFailLabel.append(pairFailoverEl, makeEl('span', null, 'Auto-failover on PC shutdown'));

    const pairSubmitBtn = makeEl('button', 'btn btn-primary btn-sm', 'Pair Phone');
    pairSubmitBtn.type = 'submit';
    pairRow3.append(pFailLabel, pairSubmitBtn);

    pairFormEl.append(pairRow1, pairRow2, pairRow3);

    devicesListEl = makeEl('ul', 'list-stack');
    devicesListEl.id = 'companion-win-devices-list';
    devicesListEl.setAttribute('aria-label', 'Paired phone devices');
    pairCard.append(pairHeader, pairFormEl, devicesListEl);

    // Right 2: Companion Alerts & Notifications
    const notifyCard = makeEl('div', 'card stack-sm');
    const notifyHeader = makeEl('div', 'card-header');
    notifyHeader.append(makeEl('h2', 'card-title', 'Phone Alerts (Call / SMS / Push)'));

    notifyFormEl = makeEl('form', 'stack-sm');
    notifyFormEl.id = 'companion-win-notify-form';

    const nRow1 = makeEl('div', 'grid-2');
    const nTypeField = makeEl('label', 'field');
    nTypeField.append(makeEl('span', 'field-label', 'Alert Type'));
    notifyTypeEl = document.createElement('select');
    notifyTypeEl.id = 'companion-win-notify-type';
    notifyTypeEl.className = 'select';
    for (const [val, lbl] of [
      ['push', 'Push Notification'],
      ['sms', 'SMS Alert'],
      ['call', 'Call Alert']
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      notifyTypeEl.appendChild(opt);
    }
    nTypeField.appendChild(notifyTypeEl);

    const nPrioField = makeEl('label', 'field');
    nPrioField.append(makeEl('span', 'field-label', 'Priority'));
    notifyPriorityEl = document.createElement('select');
    notifyPriorityEl.id = 'companion-win-notify-priority';
    notifyPriorityEl.className = 'select';
    for (const val of ['normal', 'high', 'urgent', 'low']) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = val;
      notifyPriorityEl.appendChild(opt);
    }
    nPrioField.appendChild(notifyPriorityEl);
    nRow1.append(nTypeField, nPrioField);

    const nTitleField = makeEl('label', 'field');
    nTitleField.append(makeEl('span', 'field-label', 'Alert Title'));
    notifyTitleEl = document.createElement('input');
    notifyTitleEl.type = 'text';
    notifyTitleEl.id = 'companion-win-notify-title';
    notifyTitleEl.className = 'input';
    notifyTitleEl.placeholder = 'Mission Update';
    notifyTitleEl.required = true;
    nTitleField.appendChild(notifyTitleEl);

    const nMsgField = makeEl('label', 'field');
    nMsgField.append(makeEl('span', 'field-label', 'Message'));
    notifyMessageEl = document.createElement('input');
    notifyMessageEl.type = 'text';
    notifyMessageEl.id = 'companion-win-notify-message';
    notifyMessageEl.className = 'input';
    notifyMessageEl.placeholder = 'All workspace checks passed.';
    notifyMessageEl.required = true;
    nMsgField.appendChild(notifyMessageEl);

    const notifySubmitBtn = makeEl('button', 'btn btn-sm', 'Send Phone Notification');
    notifySubmitBtn.type = 'submit';
    notifyFormEl.append(nRow1, nTitleField, nMsgField, notifySubmitBtn);

    notificationsListEl = makeEl('ul', 'list-stack');
    notificationsListEl.id = 'companion-win-notifications-list';
    notificationsListEl.setAttribute('aria-label', 'Recent companion notifications');
    notifyCard.append(notifyHeader, notifyFormEl, notificationsListEl);

    // Right 3: Shutdown Failover Continuity
    const failoverCard = makeEl('div', 'card stack-sm');
    const failoverHeader = makeEl('div', 'card-header');
    failoverHeader.append(makeEl('h2', 'card-title', 'Shutdown Failover Continuity'));

    const failoverActions = makeEl('div', 'row-wrap');
    failoverBtnEl = makeEl('button', 'btn btn-primary btn-sm', 'Prepare Failover Snapshot');
    failoverBtnEl.type = 'button';
    failoverBtnEl.id = 'companion-win-failover-btn';

    failoverLatestBtnEl = makeEl('button', 'btn btn-sm', 'Check Latest Snapshot');
    failoverLatestBtnEl.type = 'button';
    failoverLatestBtnEl.id = 'companion-win-failover-latest-btn';
    failoverActions.append(failoverBtnEl, failoverLatestBtnEl);

    failoverBoxEl = makeEl(
      'pre',
      'terminal-output',
      'No shutdown failover snapshot loaded yet.'
    );
    failoverBoxEl.id = 'companion-win-failover-box';
    failoverCard.append(failoverHeader, failoverActions, failoverBoxEl);

    leftCol.append(agentsCard, missionsCard);
    rightCol.append(pairCard, notifyCard, failoverCard);
    mainGrid.append(leftCol, rightCol);
    panelEl.append(header, feedbackEl, mainGrid);

    bindEvents();
  }

  function renderAgents(agents) {
    if (!agentsListEl) return;
    agentsListEl.textContent = '';
    if (agents.length === 0) {
      agentsListEl.appendChild(makeEl('li', 'timeline-item', 'No coding agents available.'));
      return;
    }

    for (const agent of agents) {
      const li = makeEl('li', 'timeline-item');
      const top = makeEl('div', 'timeline-item-header');
      top.append(
        makeEl('span', 'timeline-title', `${agent.name} · ${agent.role}`),
        makeEl('span', pillClass(agent.status), agent.status || 'ready')
      );
      const caps = Array.isArray(agent.capabilities) ? agent.capabilities.join(', ') : '';
      const detail = makeEl(
        'div',
        'timeline-detail',
        `domain=${agent.domain} · completed=${agent.tasksCompleted ?? 0}${caps ? ` · [${caps}]` : ''}`
      );
      li.append(top, detail);
      agentsListEl.appendChild(li);
    }
  }

  function renderMissions(missions) {
    if (!missionsListEl) return;
    missionsListEl.textContent = '';
    if (missions.length === 0) {
      missionsListEl.appendChild(makeEl('li', 'timeline-item', 'No away-mode missions launched yet.'));
      return;
    }

    for (const m of missions.slice(0, 6)) {
      const li = makeEl('li', 'timeline-item stack-sm');
      const top = makeEl('div', 'timeline-item-header');
      top.append(
        makeEl('span', 'timeline-title', m.title || m.objective || m.id),
        makeEl('span', pillClass(m.status), m.status || 'pending')
      );
      const detail = makeEl(
        'div',
        'timeline-detail',
        m.summary || m.objective || m.id
      );

      const actions = makeEl('div', 'row-wrap');
      if (m.status === 'running') {
        const pauseBtn = makeEl('button', 'btn btn-sm', 'Pause');
        pauseBtn.type = 'button';
        pauseBtn.addEventListener('click', async () => {
          await postMissionControl(m.id, 'pause');
          await refresh();
        });
        actions.appendChild(pauseBtn);
      } else if (m.status === 'paused') {
        const resumeBtn = makeEl('button', 'btn btn-primary btn-sm', 'Resume');
        resumeBtn.type = 'button';
        resumeBtn.addEventListener('click', async () => {
          await postMissionControl(m.id, 'resume');
          await refresh();
        });
        actions.appendChild(resumeBtn);
      }

      if (m.status === 'running' || m.status === 'paused') {
        const cancelBtn = makeEl('button', 'btn btn-danger btn-sm', 'Cancel');
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', async () => {
          await postMissionControl(m.id, 'cancel');
          await refresh();
        });
        actions.appendChild(cancelBtn);
      }

      li.append(top, detail);
      if (actions.childElementCount > 0) li.appendChild(actions);
      missionsListEl.appendChild(li);
    }
  }

  function renderCompanionStatus(status) {
    const devices = Array.isArray(status?.pairedDevices) ? status.pairedDevices : [];
    const notifications = Array.isArray(status?.recentNotifications) ? status.recentNotifications : [];

    if (devicesListEl) {
      devicesListEl.textContent = '';
      if (devices.length === 0) {
        devicesListEl.appendChild(makeEl('li', 'timeline-item', 'No phone devices paired yet.'));
      } else {
        for (const d of devices) {
          const li = makeEl('li', 'timeline-item');
          const top = makeEl('div', 'timeline-item-header');
          top.append(
            makeEl('span', 'timeline-title', `${d.name} (${d.platform})`),
            makeEl('span', pillClass(d.status), `Code: ${d.pairingCode}`)
          );
          const detail = makeEl(
            'div',
            'timeline-detail',
            `${d.phoneNumberMasked} · failover=${d.autoFailoverOnShutdown ? 'on' : 'off'}${d.relayUrl ? ` · ${d.relayUrl}` : ' · local-relay'}`
          );
          li.append(top, detail);
          devicesListEl.appendChild(li);
        }
      }
    }

    if (notificationsListEl) {
      notificationsListEl.textContent = '';
      if (notifications.length === 0) {
        notificationsListEl.appendChild(makeEl('li', 'timeline-item', 'No companion alerts sent yet.'));
      } else {
        for (const n of notifications.slice(0, 8)) {
          const li = makeEl('li', 'timeline-item');
          const top = makeEl('div', 'timeline-item-header');
          top.append(
            makeEl('span', 'timeline-title', `[${String(n.type || 'push').toUpperCase()}] ${n.title}`),
            makeEl('span', pillClass(n.deliveryStatus), n.deliveryStatus)
          );
          const detail = makeEl('div', 'timeline-detail', `${n.message} (priority=${n.priority})`);
          li.append(top, detail);
          notificationsListEl.appendChild(li);
        }
      }
    }

    renderFailover(status?.latestFailover || null);
  }

  function renderFailover(snapshot) {
    if (!failoverBoxEl) return;
    if (!snapshot) {
      failoverBoxEl.textContent =
        'No shutdown failover snapshot recorded yet. Click "Prepare Failover Snapshot" to capture continuity state.';
      return;
    }
    failoverBoxEl.textContent = JSON.stringify(
      {
        id: snapshot.id,
        reason: snapshot.reason,
        continuityReady: snapshot.continuityReady,
        activeMissionCount: snapshot.activeMissionCount,
        snapshotPath: snapshot.snapshotPath,
        createdAt: snapshot.createdAt
      },
      null,
      2
    );
  }

  function bindEvents() {
    refreshBtnEl?.addEventListener('click', () => {
      void refresh();
    });

    missionFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const title = missionTitleEl?.value?.trim() || '';
      const objective = missionObjectiveEl?.value?.trim() || '';
      if (!objective) return;
      try {
        const created = await postCreateMission({
          title,
          objective,
          awayMode: Boolean(missionAwayEl?.checked),
          notifyPhone: Boolean(missionNotifyEl?.checked)
        });
        if (missionTitleEl) missionTitleEl.value = '';
        if (missionObjectiveEl) missionObjectiveEl.value = '';
        if (feedbackEl) feedbackEl.textContent = `Mission launched: ${created.id} (${created.status})`;
        a11y?.announce?.(`Autonomous away-mode mission launched: ${created.title || objective}.`, 'polite');
        await refresh();
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Mission error: ${err.message}`;
        a11y?.announce?.(`Mission launch failed: ${err.message}`, 'assertive');
      }
    });

    pairFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = pairNameEl?.value?.trim() || '';
      const phoneNumber = pairPhoneEl?.value?.trim() || '';
      const platform = pairPlatformEl?.value || 'android';
      const relayUrl = pairRelayEl?.value?.trim() || null;
      const autoFailoverOnShutdown = Boolean(pairFailoverEl?.checked);
      if (!name || !phoneNumber) return;

      try {
        const paired = await postPairCompanion({
          name,
          phoneNumber,
          platform,
          relayUrl,
          autoFailoverOnShutdown
        });
        if (pairNameEl) pairNameEl.value = '';
        if (pairPhoneEl) pairPhoneEl.value = '';
        if (pairRelayEl) pairRelayEl.value = '';
        if (feedbackEl) {
          feedbackEl.textContent = `Paired ${paired.name} · Pairing code ${paired.pairingCode}`;
        }
        a11y?.announce?.(`Paired phone ${paired.name}.`, 'polite');
        await refresh();
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Pairing error: ${err.message}`;
        a11y?.announce?.(`Phone pairing failed: ${err.message}`, 'assertive');
      }
    });

    notifyFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const type = notifyTypeEl?.value || 'push';
      const priority = notifyPriorityEl?.value || 'normal';
      const title = notifyTitleEl?.value?.trim() || '';
      const message = notifyMessageEl?.value?.trim() || '';
      if (!title || !message) return;

      try {
        const notif = await postNotifyCompanion({ type, priority, title, message });
        if (notifyTitleEl) notifyTitleEl.value = '';
        if (notifyMessageEl) notifyMessageEl.value = '';
        if (feedbackEl) {
          feedbackEl.textContent = `Notification ${notif.type.toUpperCase()} -> ${notif.deliveryStatus}`;
        }
        a11y?.announce?.(`Companion notification sent: ${notif.deliveryStatus}.`, 'polite');
        await refresh();
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Notification error: ${err.message}`;
        a11y?.announce?.(`Notification failed: ${err.message}`, 'assertive');
      }
    });

    failoverBtnEl?.addEventListener('click', async () => {
      failoverBtnEl.disabled = true;
      try {
        const snapshot = await postPrepareFailover({ reason: 'companion-window-failover' });
        renderFailover(snapshot);
        if (feedbackEl) feedbackEl.textContent = `Failover snapshot ready: ${snapshot.id}`;
        a11y?.announce?.('Shutdown failover continuity snapshot prepared.', 'polite');
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Failover error: ${err.message}`;
        a11y?.announce?.(`Failover failed: ${err.message}`, 'assertive');
      } finally {
        failoverBtnEl.disabled = false;
      }
    });

    failoverLatestBtnEl?.addEventListener('click', async () => {
      try {
        const latest = await fetchLatestFailover();
        renderFailover(latest);
        if (feedbackEl) feedbackEl.textContent = `Loaded latest failover: ${latest.id}`;
      } catch (err) {
        if (failoverBoxEl) failoverBoxEl.textContent = `No latest failover snapshot (${err.message}).`;
      }
    });
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;

    const [agentsRes, missionsRes, statusRes] = await Promise.allSettled([
      fetchAgents(),
      fetchMissions(),
      fetchCompanionStatus()
    ]);

    const agents = agentsRes.status === 'fulfilled' ? unwrapList(agentsRes.value, 'agents') : [];
    const missions = missionsRes.status === 'fulfilled' ? unwrapList(missionsRes.value, 'missions') : [];
    const status = statusRes.status === 'fulfilled' ? statusRes.value : null;

    renderAgents(agents);
    renderMissions(missions);
    renderCompanionStatus(status);

    if (statusPillEl) {
      const readyCount = agents.filter((a) => a.status === 'ready').length;
      const pairedCount = Array.isArray(status?.pairedDevices) ? status.pairedDevices.length : 0;
      if (agentsRes.status === 'rejected' && statusRes.status === 'rejected') {
        statusPillEl.textContent = 'offline';
        statusPillEl.className = 'pill pill-danger mono';
      } else {
        statusPillEl.textContent = `${readyCount} agents · ${pairedCount} paired`;
        statusPillEl.className = 'pill pill-ok mono';
      }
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
