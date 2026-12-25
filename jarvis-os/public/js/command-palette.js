// Jarvis OS — Command Palette, Global Search, Math/Unit Eval, Quick Actions & Automation Timeline
import { api } from './api.js';
import { trapFocusKeydown } from './a11y.js';
import { createQuickActionsBar } from './quick-actions-bar.js';

export function renderAutomationSteps(stepsListEl, statusEl, { steps = [], runStatus = 'standby', summary = '' } = {}) {
  if (statusEl) {
    statusEl.textContent = runStatus;
    statusEl.className = 'pill';
    if (runStatus === 'completed') statusEl.classList.add('pill-ok');
    else if (runStatus === 'running') statusEl.classList.add('pill-warn');
    else if (runStatus === 'failed') statusEl.classList.add('pill-danger');
  }
  if (!stepsListEl) return;
  stepsListEl.textContent = '';

  if (!steps.length && !summary) {
    const empty = document.createElement('li');
    empty.className = 'timeline-item';
    empty.textContent = 'No automation steps recorded yet.';
    stepsListEl.appendChild(empty);
    return;
  }

  for (const step of steps) {
    const li = document.createElement('li');
    li.className = 'timeline-item';

    const header = document.createElement('div');
    header.className = 'timeline-item-header';

    const title = document.createElement('span');
    title.className = 'timeline-title';
    title.textContent = step.title || step.id || 'Step';

    const badge = document.createElement('span');
    badge.className = 'pill';
    badge.textContent = step.status || 'done';
    if (step.status === 'completed') badge.classList.add('pill-ok');
    else if (step.status === 'running') badge.classList.add('pill-warn');
    else if (step.status === 'failed') badge.classList.add('pill-danger');

    header.append(title, badge);
    li.appendChild(header);

    if (step.detail) {
      const detail = document.createElement('div');
      detail.className = 'timeline-detail';
      detail.textContent = step.detail;
      li.appendChild(detail);
    }
    stepsListEl.appendChild(li);
  }

  if (summary) {
    const li = document.createElement('li');
    li.className = 'timeline-item';
    const header = document.createElement('div');
    header.className = 'timeline-item-header';
    const title = document.createElement('span');
    title.className = 'timeline-title';
    title.textContent = 'Summary';
    const badge = document.createElement('span');
    badge.className = 'pill pill-ok';
    badge.textContent = 'done';
    header.append(title, badge);
    const detail = document.createElement('div');
    detail.className = 'timeline-detail';
    detail.textContent = summary;
    li.append(header, detail);
    stepsListEl.appendChild(li);
  }
}

export function createCommandPalette({
  a11y,
  onExecuted,
  apps = [],
  onOpenApp = null,
  onQuickLook = null,
  onQuickActionExecuted = null,
  onClientDirective = null
}) {
  const modalEl = document.getElementById('command-palette-modal');
  const openBtn = document.getElementById('btn-command-palette');
  const closeBtn = document.getElementById('palette-close-btn');
  const formEl = document.getElementById('command-palette-form');
  const inputEl = document.getElementById('command-input');
  const runBtn = document.getElementById('command-run-btn');
  const presetsEl = document.getElementById('palette-presets');
  const evalBannerEl = document.getElementById('palette-eval-banner');
  const searchResultsEl = document.getElementById('palette-search-results');
  const quickActionsSlotEl = document.getElementById('palette-quick-actions-slot');
  const drawerFormEl = document.getElementById('drawer-quick-command-form');
  const drawerInputEl = document.getElementById('drawer-command-input');
  const stepsListEl = document.getElementById('automation-steps-list');
  const runStatusEl = document.getElementById('automation-run-status');

  let lastFocused = null;
  let liveSteps = [];
  let activeRunId = null;
  let searchTimer = null;
  let searchSeq = 0;
  let selectedSuggestionIdx = -1;
  let suggestionItems = [];
  let quickActionsBar = null;

  function isOpen() {
    return Boolean(modalEl && !modalEl.hasAttribute('hidden'));
  }

  function clearLiveSearch() {
    selectedSuggestionIdx = -1;
    suggestionItems = [];
    if (evalBannerEl) {
      evalBannerEl.textContent = '';
      evalBannerEl.setAttribute('hidden', '');
    }
    if (searchResultsEl) {
      searchResultsEl.textContent = '';
      searchResultsEl.setAttribute('hidden', '');
    }
  }

  function renderEvalBanner(evalResult) {
    if (!evalBannerEl) return;
    evalBannerEl.textContent = '';
    if (!evalResult || !evalResult.ok) {
      evalBannerEl.setAttribute('hidden', '');
      return;
    }
    const left = document.createElement('div');
    left.className = 'row-wrap';
    const badge = document.createElement('span');
    badge.className = 'pill pill-ok mono';
    badge.textContent = evalResult.kind === 'unit' ? 'UNIT' : 'CALC';
    const outText = document.createElement('strong');
    outText.className = 'mono';
    outText.textContent = `= ${evalResult.output}${evalResult.unit ? ` ${evalResult.unit}` : ''}`;
    left.append(badge, outText);
    if (evalResult.note) {
      const note = document.createElement('span');
      note.className = 'small-note';
      note.textContent = evalResult.note;
      left.appendChild(note);
    }

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-sm';
    copyBtn.textContent = 'Copy Result';
    copyBtn.addEventListener('click', () => {
      const text = `${evalResult.output}${evalResult.unit ? ` ${evalResult.unit}` : ''}`;
      navigator.clipboard?.writeText?.(text).catch(() => {});
      a11y?.announce?.(`Copied ${text}`, 'polite');
    });

    evalBannerEl.append(left, copyBtn);
    evalBannerEl.removeAttribute('hidden');
  }

  function updateSuggestionSelection() {
    const btns = searchResultsEl ? Array.from(searchResultsEl.querySelectorAll('.palette-result-btn')) : [];
    btns.forEach((btn, idx) => {
      btn.setAttribute('aria-selected', idx === selectedSuggestionIdx ? 'true' : 'false');
    });
    if (selectedSuggestionIdx >= 0 && btns[selectedSuggestionIdx]) {
      btns[selectedSuggestionIdx].scrollIntoView?.({ block: 'nearest' });
    }
  }

  function renderSearchResults(query, data) {
    if (!searchResultsEl) return;
    searchResultsEl.textContent = '';
    selectedSuggestionIdx = -1;
    suggestionItems = [];

    const qLower = String(query || '').trim().toLowerCase();
    if (!qLower) {
      searchResultsEl.setAttribute('hidden', '');
      return;
    }

    const items = [];
    for (const app of apps) {
      const hay = [app.label, app.title, app.id, ...(app.keywords || [])].join(' ').toLowerCase();
      if (hay.includes(qLower)) {
        items.push({
          group: 'App',
          title: app.label || app.id,
          meta: app.title || app.id,
          onSelect: () => {
            closeModal();
            onOpenApp?.(app.id);
          }
        });
        if (items.length >= 4) break;
      }
    }

    const res = data?.results || {};
    for (const f of (res.files || []).slice(0, 4)) {
      items.push({
        group: 'File (Quick Look)',
        title: f.path || f.name,
        meta: `${f.size ?? 0} B`,
        onSelect: () => {
          closeModal();
          if (typeof onQuickLook === 'function') {
            onQuickLook(f.path);
          } else {
            onOpenApp?.('explorer');
          }
        }
      });
    }
    for (const d of (res.docs || []).slice(0, 3)) {
      items.push({
        group: 'Office Doc',
        title: d.title || d.id,
        meta: d.category || 'doc',
        onSelect: () => {
          closeModal();
          onOpenApp?.('office');
        }
      });
    }
    for (const b of (res.artboards || []).slice(0, 2)) {
      items.push({
        group: 'Artboard',
        title: b.name || b.id,
        meta: `${b.width}×${b.height}`,
        onSelect: () => {
          closeModal();
          onOpenApp?.('designer');
        }
      });
    }
    for (const ev of (res.calendar || []).slice(0, 2)) {
      items.push({
        group: 'Calendar',
        title: ev.title || 'Event',
        meta: ev.date_ymd || ev.dateYmd || '',
        onSelect: () => {
          closeModal();
          onOpenApp?.('calendar');
        }
      });
    }
    for (const t of (res.tasks || []).slice(0, 2)) {
      items.push({
        group: 'Task',
        title: t.title || 'Task',
        meta: t.priority || '',
        onSelect: () => {
          closeModal();
          onOpenApp?.('calendar');
        }
      });
    }
    for (const c of (res.clipboard || []).slice(0, 2)) {
      items.push({
        group: 'Clipboard',
        title: String(c.content || '').slice(0, 60),
        meta: c.kind || 'text',
        onSelect: () => {
          closeModal();
          onOpenApp?.('clipboard');
        }
      });
    }

    if (items.length === 0) {
      searchResultsEl.setAttribute('hidden', '');
      return;
    }

    suggestionItems = items;
    items.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'option';
      btn.className = 'palette-result-btn';
      btn.setAttribute('aria-selected', 'false');
      btn.dataset.suggestionIndex = String(idx);

      const left = document.createElement('span');
      left.textContent = item.title;
      const right = document.createElement('span');
      right.className = 'pill mono';
      right.textContent = `${item.group}${item.meta ? ` · ${item.meta}` : ''}`;

      btn.append(left, right);
      btn.addEventListener('click', () => {
        item.onSelect();
      });
      searchResultsEl.appendChild(btn);
    });

    searchResultsEl.removeAttribute('hidden');
  }

  async function runLiveSearch(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!q) {
      clearLiveSearch();
      return;
    }
    const seq = ++searchSeq;
    try {
      const data = await api.globalSearch(q);
      if (seq !== searchSeq) return;
      renderEvalBanner(data?.evalResult || null);
      renderSearchResults(q, data);
    } catch {
      if (seq === searchSeq) {
        renderSearchResults(q, { results: {} });
      }
    }
  }

  function openModal() {
    if (!modalEl || isOpen()) return;
    lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    selectedSuggestionIdx = -1;
    modalEl.removeAttribute('hidden');
    if (inputEl) {
      inputEl.focus();
      inputEl.select();
      if (inputEl.value.trim()) {
        void runLiveSearch(inputEl.value);
      } else {
        clearLiveSearch();
      }
    }
    a11y.announce('Command palette opened.', 'polite');
  }

  function closeModal() {
    if (!modalEl || !isOpen()) return;
    modalEl.setAttribute('hidden', '');
    if (lastFocused && typeof lastFocused.focus === 'function') {
      lastFocused.focus();
    } else if (openBtn) {
      openBtn.focus();
    }
    lastFocused = null;
    a11y.announce('Command palette closed.', 'polite');
  }

  function toggleModal() {
    if (isOpen()) closeModal();
    else openModal();
  }

  async function executePrompt(rawPrompt) {
    const prompt = String(rawPrompt || '').trim();
    if (!prompt) {
      a11y.announce('Enter a command to execute.', 'assertive');
      return null;
    }

    if (runBtn) runBtn.disabled = true;
    liveSteps = [{ id: 'dispatch', title: 'Dispatching automation command', status: 'running', detail: prompt }];
    renderAutomationSteps(stepsListEl, runStatusEl, { steps: liveSteps, runStatus: 'running' });
    a11y.announce(`Executing automation: ${prompt}`, 'polite');

    if (isOpen()) {
      closeModal();
    }

    try {
      const result = await api.executeAutomation(prompt);
      activeRunId = result.runId || null;
      liveSteps = Array.isArray(result.steps) ? result.steps : [];
      renderAutomationSteps(stepsListEl, runStatusEl, {
        steps: liveSteps,
        runStatus: result.status || 'completed',
        summary: result.summary || ''
      });
      a11y.announce(`Automation completed: ${result.summary || result.intent}`, 'polite');
      if (typeof onExecuted === 'function') {
        await onExecuted(result);
      }
      return result;
    } catch (err) {
      liveSteps = [
        ...liveSteps,
        { id: 'error', title: 'Automation failed', status: 'failed', detail: err.message }
      ];
      renderAutomationSteps(stepsListEl, runStatusEl, {
        steps: liveSteps,
        runStatus: 'failed'
      });
      a11y.announce(`Automation failed: ${err.message}`, 'assertive');
      return null;
    } finally {
      if (runBtn) runBtn.disabled = false;
    }
  }

  function handleSseStep(payload) {
    if (!payload || !payload.step) return;
    if (activeRunId && payload.runId && payload.runId !== activeRunId) return;
    const idx = liveSteps.findIndex((s) => s.id === payload.step.id);
    if (idx >= 0) {
      liveSteps[idx] = payload.step;
    } else {
      liveSteps = [...liveSteps, payload.step];
    }
    renderAutomationSteps(stepsListEl, runStatusEl, {
      steps: liveSteps,
      runStatus: payload.runStatus || 'running'
    });
  }

  function init() {
    if (quickActionsSlotEl && !quickActionsBar) {
      quickActionsBar = createQuickActionsBar({
        a11y,
        onExecuted: (res) => {
          onQuickActionExecuted?.(res);
        },
        onClientDirective: (directive, res) => {
          if (directive && directive.type !== 'none') {
            closeModal();
          }
          return onClientDirective?.(directive, res);
        }
      });
      quickActionsBar.mount(quickActionsSlotEl);
    }

    openBtn?.addEventListener('click', openModal);
    closeBtn?.addEventListener('click', closeModal);

    modalEl?.addEventListener('click', (event) => {
      if (event.target === modalEl) closeModal();
    });

    modalEl?.addEventListener('keydown', (event) => {
      trapFocusKeydown(event, modalEl);
    });

    inputEl?.addEventListener('input', () => {
      selectedSuggestionIdx = -1;
      if (searchTimer) window.clearTimeout(searchTimer);
      const val = inputEl.value;
      if (!val.trim()) {
        clearLiveSearch();
        return;
      }
      searchTimer = window.setTimeout(() => {
        void runLiveSearch(val);
      }, 120);
    });

    inputEl?.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' && suggestionItems.length > 0) {
        event.preventDefault();
        selectedSuggestionIdx = (selectedSuggestionIdx + 1) % suggestionItems.length;
        updateSuggestionSelection();
      } else if (event.key === 'ArrowUp' && suggestionItems.length > 0) {
        event.preventDefault();
        selectedSuggestionIdx = selectedSuggestionIdx <= 0 ? suggestionItems.length - 1 : selectedSuggestionIdx - 1;
        updateSuggestionSelection();
      }
    });

    formEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (selectedSuggestionIdx >= 0 && suggestionItems[selectedSuggestionIdx]) {
        const chosen = suggestionItems[selectedSuggestionIdx];
        selectedSuggestionIdx = -1;
        chosen.onSelect();
        return;
      }
      await executePrompt(inputEl?.value || '');
    });

    drawerFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const val = drawerInputEl?.value || '';
      await executePrompt(val);
      if (drawerInputEl) drawerInputEl.value = '';
    });

    presetsEl?.addEventListener('click', async (event) => {
      const btn = event.target instanceof HTMLElement ? event.target.closest('[data-command]') : null;
      if (!btn) return;
      const cmd = btn.getAttribute('data-command');
      if (inputEl) inputEl.value = cmd || '';
      await executePrompt(cmd || '');
    });
  }

  return {
    init,
    isOpen,
    openModal,
    closeModal,
    toggleModal,
    executeCurrent: () => executePrompt(inputEl?.value || ''),
    executePrompt,
    handleSseStep
  };
}
