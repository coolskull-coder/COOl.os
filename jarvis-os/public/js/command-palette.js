// Jarvis OS — Command Palette & Automation Timeline Renderer
import { api } from './api.js';
import { trapFocusKeydown } from './a11y.js';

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

export function createCommandPalette({ a11y, onExecuted }) {
  const modalEl = document.getElementById('command-palette-modal');
  const openBtn = document.getElementById('btn-command-palette');
  const closeBtn = document.getElementById('palette-close-btn');
  const formEl = document.getElementById('command-palette-form');
  const inputEl = document.getElementById('command-input');
  const runBtn = document.getElementById('command-run-btn');
  const presetsEl = document.getElementById('palette-presets');
  const drawerFormEl = document.getElementById('drawer-quick-command-form');
  const drawerInputEl = document.getElementById('drawer-command-input');
  const stepsListEl = document.getElementById('automation-steps-list');
  const runStatusEl = document.getElementById('automation-run-status');

  let lastFocused = null;
  let liveSteps = [];
  let activeRunId = null;

  function isOpen() {
    return Boolean(modalEl && !modalEl.hasAttribute('hidden'));
  }

  function openModal() {
    if (!modalEl || isOpen()) return;
    lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modalEl.removeAttribute('hidden');
    if (inputEl) {
      inputEl.focus();
      inputEl.select();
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
    openBtn?.addEventListener('click', openModal);
    closeBtn?.addEventListener('click', closeModal);

    modalEl?.addEventListener('click', (event) => {
      if (event.target === modalEl) closeModal();
    });

    modalEl?.addEventListener('keydown', (event) => {
      trapFocusKeydown(event, modalEl);
    });

    formEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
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
