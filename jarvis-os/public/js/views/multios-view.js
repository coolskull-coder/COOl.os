// Jarvis OS — 4-Split Multi-OS Desk, Persona Modes & AI Permission Vault View
import { requestJson as api } from '../api.js';

export function createMultiOsView({ a11y }) {
  const panelEl = document.getElementById('panel-multios');
  const modesEl = document.getElementById('multios-mode-buttons');
  const layoutSelect = document.getElementById('multios-layout-select');
  const gridEl = document.getElementById('multios-split-grid');
  const vaultBlockedCountEl = document.getElementById('vault-blocked-count');
  const vaultPendingListEl = document.getElementById('vault-pending-list');
  const vaultAskToggle = document.getElementById('vault-ask-toggle');
  const vaultTestForm = document.getElementById('vault-test-form');
  const vaultTestTarget = document.getElementById('vault-test-target');
  const vaultTestResultEl = document.getElementById('vault-test-result');

  let currentState = {
    deskMode: 'dev',
    layout: '4-split',
    focusedPane: 'windows',
    activePanes: ['windows', 'linux', 'mobile', 'raspberry-pi']
  };
  let capabilities = null;
  const paneOutputs = new Map();

  function renderModes() {
    if (!modesEl || !capabilities) return;
    modesEl.textContent = '';
    for (const mode of capabilities.deskModes || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = mode.id === currentState.deskMode ? 'btn btn-primary btn-sm' : 'btn btn-sm';
      btn.setAttribute('data-desk-mode', mode.id);
      btn.setAttribute('aria-pressed', mode.id === currentState.deskMode ? 'true' : 'false');
      btn.textContent = mode.label;
      btn.title = mode.tagline;
      btn.addEventListener('click', async () => {
        await updateState({ deskMode: mode.id, layout: mode.defaultLayout, activePanes: mode.recommendedPanes });
        a11y.announce(`Switched desk mode to ${mode.label}.`, 'polite');
      });
      modesEl.appendChild(btn);
    }

    const tileBtn = document.createElement('button');
    tileBtn.type = 'button';
    tileBtn.className = 'btn btn-sm';
    tileBtn.textContent = 'Tile 4-Split Windows';
    tileBtn.title = 'Open and snap Terminal, File Explorer, Brave, and Companion into a 2x2 grid';
    tileBtn.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('jarvis:tile-four-split', {
        detail: { ids: ['terminal', 'explorer', 'brave', 'companion'] }
      }));
    });
    modesEl.appendChild(tileBtn);
  }

  function renderGrid() {
    if (!gridEl || !capabilities) return;
    gridEl.textContent = '';
    gridEl.setAttribute('data-layout', currentState.layout);

    const panes = capabilities.panes || [];
    const visiblePanes = currentState.layout === 'single'
      ? panes.filter((p) => p.id === currentState.focusedPane)
      : currentState.layout === '2-split'
        ? panes.filter((p) => currentState.activePanes.slice(0, 2).includes(p.id))
        : panes;

    for (const pane of visiblePanes) {
      const card = document.createElement('div');
      card.className = 'card stack-sm multios-pane';
      card.setAttribute('data-pane-id', pane.id);

      const header = document.createElement('div');
      header.className = 'card-header';
      const titleGroup = document.createElement('div');
      titleGroup.className = 'row-wrap';
      const badge = document.createElement('span');
      badge.className = 'pill mono';
      badge.textContent = pane.shortLabel;
      const title = document.createElement('h3');
      title.className = 'card-title';
      title.textContent = pane.name;
      titleGroup.append(badge, title);

      const runtimePill = document.createElement('span');
      runtimePill.className = 'pill';
      runtimePill.textContent = pane.runtimeLabel;
      header.append(titleGroup, runtimePill);

      const quickRow = document.createElement('div');
      quickRow.className = 'row-wrap';
      for (const qc of pane.quickCommands || []) {
        const qbtn = document.createElement('button');
        qbtn.type = 'button';
        qbtn.className = 'btn btn-sm';
        qbtn.textContent = qc.label;
        qbtn.addEventListener('click', () => executePaneCmd(pane.id, qc.cmd));
        quickRow.appendChild(qbtn);
      }

      const form = document.createElement('form');
      form.className = 'row-wrap';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'input';
      input.setAttribute('aria-label', `${pane.name} pane command`);
      input.placeholder = `Run command in ${pane.name} pane (e.g. node -v)...`;
      const runBtn = document.createElement('button');
      runBtn.type = 'submit';
      runBtn.className = 'btn btn-primary btn-sm';
      runBtn.textContent = 'Run';
      form.append(input, runBtn);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!input.value.trim()) return;
        await executePaneCmd(pane.id, input.value.trim());
        input.value = '';
      });

      const out = document.createElement('pre');
      out.className = 'terminal-output';
      out.textContent = paneOutputs.get(pane.id) || `${pane.name} pane ready (${pane.runtimeLabel}).`;

      card.append(header, quickRow, form, out);
      gridEl.appendChild(card);
    }
  }

  async function executePaneCmd(paneId, command) {
    try {
      const res = await api('/api/multios/exec', {
        method: 'POST',
        body: { paneId, command, initiatedBy: 'user' }
      });
      const lines = [];
      if (res.beginnerHint) lines.push(`[Guide] ${res.beginnerHint}`);
      if (res.stdout) lines.push(res.stdout.trim());
      if (res.stderr) lines.push(`[stderr] ${res.stderr.trim()}`);
      lines.push(`[exit ${res.exitCode}]`);
      paneOutputs.set(paneId, lines.join('\n'));
    } catch (err) {
      paneOutputs.set(paneId, `[Blocked/Error] ${err.message}`);
    }
    renderGrid();
  }

  function renderVault(vaultState) {
    if (!vaultState) return;
    if (vaultBlockedCountEl) {
      vaultBlockedCountEl.textContent = `${vaultState.blockedCount || 0} blocked`;
    }
    if (vaultAskToggle) {
      vaultAskToggle.checked = Boolean(vaultState.config?.askBeforePcAction);
    }
    if (!vaultPendingListEl) return;
    vaultPendingListEl.textContent = '';

    const pending = vaultState.pending || [];
    if (pending.length === 0) {
      const li = document.createElement('li');
      li.className = 'list-item';
      li.textContent = 'No pending AI permission requests. Payment & Personal Vault remain permanently locked.';
      vaultPendingListEl.appendChild(li);
      return;
    }

    for (const req of pending) {
      const li = document.createElement('li');
      li.className = 'list-item row-between';
      const info = document.createElement('span');
      info.textContent = `${req.actor}: ${req.summary}`;
      const actions = document.createElement('div');
      actions.className = 'row-wrap';

      for (const [decision, label] of [['allow_once', 'Allow Once'], ['allow_session', 'Allow Session'], ['deny', 'Deny']]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = decision === 'deny' ? 'btn btn-sm' : 'btn btn-primary btn-sm';
        b.textContent = label;
        b.addEventListener('click', async () => {
          await api('/api/vault/resolve', { method: 'POST', body: { id: req.id, decision } });
          await refreshVault();
        });
        actions.appendChild(b);
      }
      li.append(info, actions);
      vaultPendingListEl.appendChild(li);
    }
  }

  async function refreshVault() {
    try {
      const state = await api('/api/vault/state');
      renderVault(state);
    } catch {
      // ignore transient error
    }
  }

  function syncUiFromState(state) {
    if (!state || typeof state !== 'object') return;
    currentState = { ...currentState, ...state };
    if (layoutSelect && currentState.layout) {
      layoutSelect.value = currentState.layout;
    }
    if (capabilities) {
      renderModes();
      renderGrid();
    }
  }

  async function updateState(patch) {
    const nextState = await api('/api/multios/state', { method: 'PATCH', body: patch });
    syncUiFromState(nextState);
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('jarvis:desk-state-changed', { detail: currentState }));
    }
  }

  async function refresh() {
    if (!panelEl) return;
    const [caps, state, vault] = await Promise.all([
      api('/api/multios/capabilities'),
      api('/api/multios/state'),
      api('/api/vault/state')
    ]);
    capabilities = caps;
    syncUiFromState(state);
    renderVault(vault);
  }

  function init() {
    layoutSelect?.addEventListener('change', async () => {
      await updateState({ layout: layoutSelect.value });
    });

    vaultAskToggle?.addEventListener('change', async () => {
      await api('/api/vault/config', {
        method: 'PATCH',
        body: { askBeforePcAction: vaultAskToggle.checked }
      });
      await refreshVault();
    });

    vaultTestForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const target = vaultTestTarget?.value?.trim() || 'workspace/demo.js';
      const res = await api('/api/vault/evaluate', {
        method: 'POST',
        body: { actor: 'jarvis-ai', action: 'pc.access', target }
      });
      if (vaultTestResultEl) {
        vaultTestResultEl.textContent = res.status === 'denied_by_policy'
          ? `HARD BLOCKED (${res.category}): ${res.reason}`
          : `Status: ${res.status} (${res.id || 'session/auto'})`;
      }
      await refreshVault();
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('jarvis:desk-state-changed', (event) => {
        const next = event?.detail;
        if (!next || typeof next !== 'object') return;
        syncUiFromState(next);
        if (!capabilities && panelEl && !panelEl.hasAttribute('hidden')) {
          void refresh();
        }
      });
    }
  }

  return {
    init,
    refresh,
    save: () => updateState({}),
    runPrimary: () => refresh()
  };
}
