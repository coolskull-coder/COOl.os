// Jarvis OS — Dedicated Privacy & AI Permission Vault Window View (#panel-vault)
import { api, requestJson } from '../api.js';

export function createVaultView({ a11y } = {}) {
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-vault') : null;

  let initialized = false;
  let domBuilt = false;

  // Unique vault-win-* element references (never duplicates #vault-* IDs from #panel-multios)
  let modePillEl = null;
  let blockedCountEl = null;
  let refreshBtnEl = null;
  let askToggleEl = null;
  let pathsInputEl = null;
  let pathsFormEl = null;
  let policyCategoriesEl = null;
  let sessionGrantsEl = null;
  let pendingListEl = null;
  let historyListEl = null;
  let evalFormEl = null;
  let evalActorEl = null;
  let evalActionEl = null;
  let evalTargetEl = null;
  let evalPayloadEl = null;
  let evalResultEl = null;
  let redactFormEl = null;
  let redactInputEl = null;
  let redactResultEl = null;
  let feedbackEl = null;

  function fetchVaultState() {
    return typeof api.getVaultState === 'function'
      ? api.getVaultState()
      : requestJson('/api/vault/state');
  }

  function patchVaultConfig(patch) {
    return typeof api.updateVaultConfig === 'function'
      ? api.updateVaultConfig(patch)
      : requestJson('/api/vault/config', { method: 'PATCH', body: patch });
  }

  function postEvaluateAction(body) {
    return typeof api.evaluateVaultAction === 'function'
      ? api.evaluateVaultAction(body)
      : requestJson('/api/vault/evaluate', { method: 'POST', body });
  }

  function postResolvePermission(id, decision) {
    if (typeof api.resolveVaultPermission === 'function') {
      return api.resolveVaultPermission.length >= 2
        ? api.resolveVaultPermission(id, decision)
        : api.resolveVaultPermission({ id, decision });
    }
    return requestJson('/api/vault/resolve', { method: 'POST', body: { id, decision } });
  }

  function postRedactText(text) {
    if (typeof api.redactVaultText === 'function') {
      return api.redactVaultText({ text });
    }
    return requestJson('/api/vault/redact', { method: 'POST', body: { text } });
  }

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function statusPillClass(status) {
    if (status === 'allowed' || status === 'allow_once' || status === 'allow_session') {
      return 'pill pill-ok';
    }
    if (status === 'pending') {
      return 'pill pill-warn';
    }
    if (status === 'deny' || status === 'denied_by_policy') {
      return 'pill pill-danger';
    }
    return 'pill';
  }

  function ensureDom() {
    if (!panelEl || domBuilt) return;
    domBuilt = true;
    panelEl.textContent = '';

    // Panel Header
    const header = makeEl('div', 'panel-header');
    const titleWrap = document.createElement('div');
    const h1 = makeEl('h1', 'panel-title', 'Privacy & AI Permission Vault');
    const sub = makeEl(
      'p',
      'panel-subtitle',
      'Hard-isolated Payment/Personal Vault policies, explicit AI action approval queue, and local PII/secret redaction.'
    );
    titleWrap.append(h1, sub);

    const toolbar = makeEl('div', 'panel-toolbar');
    modePillEl = makeEl('span', 'pill pill-ok mono', 'Gate: Ask Before Action');
    modePillEl.id = 'vault-win-mode-pill';

    blockedCountEl = makeEl('span', 'pill pill-danger mono', '0 blocked');
    blockedCountEl.id = 'vault-win-blocked-count';

    refreshBtnEl = makeEl('button', 'btn btn-sm', 'Refresh Vault');
    refreshBtnEl.type = 'button';
    refreshBtnEl.id = 'vault-win-refresh-btn';

    toolbar.append(modePillEl, blockedCountEl, refreshBtnEl);
    header.append(titleWrap, toolbar);

    feedbackEl = makeEl('div', 'small-note mono');
    feedbackEl.id = 'vault-win-feedback';

    const mainGrid = makeEl('div', 'grid-2');
    const leftCol = makeEl('div', 'stack');
    const rightCol = makeEl('div', 'stack');

    // Card 1: Policy & Isolation Rules
    const policyCard = makeEl('div', 'card stack-sm');
    const policyHeader = makeEl('div', 'card-header');
    policyHeader.append(
      makeEl('h2', 'card-title', 'AI Permission Gate & Hard-Lock Rules'),
      makeEl('span', 'pill mono', 'Zero AI Access to Vault')
    );

    const askRow = makeEl('label', 'checkbox-row');
    askToggleEl = document.createElement('input');
    askToggleEl.type = 'checkbox';
    askToggleEl.id = 'vault-win-ask-toggle';
    askToggleEl.checked = true;
    askRow.append(
      askToggleEl,
      makeEl('span', null, 'Ask explicit permission before AI executes PC actions')
    );

    policyCategoriesEl = makeEl('div', 'row-wrap');
    policyCategoriesEl.id = 'vault-win-policy-categories';

    pathsFormEl = makeEl('form', 'stack-sm');
    pathsFormEl.id = 'vault-win-paths-form';
    const pathsField = makeEl('label', 'field');
    pathsField.append(makeEl('span', 'field-label', 'Locked Personal Vault Paths (comma-separated)'));
    pathsInputEl = document.createElement('input');
    pathsInputEl.type = 'text';
    pathsInputEl.id = 'vault-win-paths-input';
    pathsInputEl.className = 'input input-mono';
    pathsInputEl.placeholder = '~/PersonalVault, Personal/, Private/, .env';
    pathsField.appendChild(pathsInputEl);

    const savePathsBtn = makeEl('button', 'btn btn-sm', 'Save Vault Paths');
    savePathsBtn.type = 'submit';
    pathsFormEl.append(pathsField, savePathsBtn);

    sessionGrantsEl = makeEl('div', 'row-wrap');
    sessionGrantsEl.id = 'vault-win-session-grants';

    policyCard.append(policyHeader, askRow, policyCategoriesEl, pathsFormEl, sessionGrantsEl);

    // Card 2: Pending Approval Requests
    const pendingCard = makeEl('div', 'card stack-sm');
    const pendingHeader = makeEl('div', 'card-header');
    pendingHeader.append(makeEl('h2', 'card-title', 'Pending AI Permission Requests'));
    pendingListEl = makeEl('ul', 'list-stack');
    pendingListEl.id = 'vault-win-pending-list';
    pendingListEl.setAttribute('aria-label', 'Pending AI permission approvals');
    pendingCard.append(pendingHeader, pendingListEl);

    // Card 3: Policy Evaluation Tester
    const evalCard = makeEl('div', 'card stack-sm');
    const evalHeader = makeEl('div', 'card-header');
    evalHeader.append(makeEl('h2', 'card-title', 'Action Policy Evaluation Tester'));

    evalFormEl = makeEl('form', 'stack-sm');
    evalFormEl.id = 'vault-win-eval-form';
    const evalRow1 = makeEl('div', 'grid-2');

    const actorField = makeEl('label', 'field');
    actorField.append(makeEl('span', 'field-label', 'Actor'));
    evalActorEl = document.createElement('input');
    evalActorEl.type = 'text';
    evalActorEl.id = 'vault-win-eval-actor';
    evalActorEl.className = 'input input-mono';
    evalActorEl.value = 'jarvis-ai';
    actorField.appendChild(evalActorEl);

    const actionField = makeEl('label', 'field');
    actionField.append(makeEl('span', 'field-label', 'Action'));
    evalActionEl = document.createElement('input');
    evalActionEl.type = 'text';
    evalActionEl.id = 'vault-win-eval-action';
    evalActionEl.className = 'input input-mono';
    evalActionEl.value = 'pc.access';
    actionField.appendChild(evalActionEl);

    evalRow1.append(actorField, actionField);

    const targetField = makeEl('label', 'field');
    targetField.append(makeEl('span', 'field-label', 'Target Path or Resource'));
    evalTargetEl = document.createElement('input');
    evalTargetEl.type = 'text';
    evalTargetEl.id = 'vault-win-eval-target';
    evalTargetEl.className = 'input input-mono';
    evalTargetEl.placeholder = 'e.g. PersonalVault/passport.txt or workspace/app.mjs';
    targetField.appendChild(evalTargetEl);

    const payloadField = makeEl('label', 'field');
    payloadField.append(makeEl('span', 'field-label', 'Optional Payload Sample'));
    evalPayloadEl = document.createElement('input');
    evalPayloadEl.type = 'text';
    evalPayloadEl.id = 'vault-win-eval-payload';
    evalPayloadEl.className = 'input input-mono';
    evalPayloadEl.placeholder = 'Optional text/command payload to inspect';
    payloadField.appendChild(evalPayloadEl);

    const evalSubmitBtn = makeEl('button', 'btn btn-primary btn-sm', 'Evaluate AI Action');
    evalSubmitBtn.type = 'submit';
    evalFormEl.append(evalRow1, targetField, payloadField, evalSubmitBtn);

    evalResultEl = makeEl('pre', 'terminal-output', 'Submit an action to test Vault policy enforcement.');
    evalResultEl.id = 'vault-win-eval-result';
    evalCard.append(evalHeader, evalFormEl, evalResultEl);

    // Card 4: PII & Secret Redaction Tester
    const redactCard = makeEl('div', 'card stack-sm');
    const redactHeader = makeEl('div', 'card-header');
    redactHeader.append(makeEl('h2', 'card-title', 'PII, Payment & Secret Redaction Tester'));

    redactFormEl = makeEl('form', 'stack-sm');
    redactFormEl.id = 'vault-win-redact-form';
    const redactField = makeEl('label', 'field');
    redactField.append(makeEl('span', 'field-label', 'Input Text to Sanitize'));
    redactInputEl = document.createElement('textarea');
    redactInputEl.id = 'vault-win-redact-input';
    redactInputEl.className = 'textarea textarea-mono';
    redactInputEl.placeholder = 'Paste text containing UPI IDs, cards, PAN, Aadhaar, or api_key=...';
    redactField.appendChild(redactInputEl);

    const redactSubmitBtn = makeEl('button', 'btn btn-sm', 'Redact Sensitive Data');
    redactSubmitBtn.type = 'submit';
    redactFormEl.append(redactField, redactSubmitBtn);

    redactResultEl = makeEl('pre', 'terminal-output', 'Redacted output and category counts will appear here.');
    redactResultEl.id = 'vault-win-redact-result';
    redactCard.append(redactHeader, redactFormEl, redactResultEl);

    // Card 5: Recent Vault Audit Log
    const historyCard = makeEl('div', 'card stack-sm');
    const historyHeader = makeEl('div', 'card-header');
    historyHeader.append(makeEl('h2', 'card-title', 'Recent Vault Decisions & Blocks'));
    historyListEl = makeEl('ul', 'list-stack');
    historyListEl.id = 'vault-win-history-list';
    historyListEl.setAttribute('aria-label', 'Vault decision history');
    historyCard.append(historyHeader, historyListEl);

    leftCol.append(policyCard, pendingCard, historyCard);
    rightCol.append(evalCard, redactCard);
    mainGrid.append(leftCol, rightCol);
    panelEl.append(header, feedbackEl, mainGrid);

    bindEvents();
  }

  function renderState(state) {
    if (!state) return;
    const cfg = state.config || {};
    const askEnabled = cfg.askBeforePcAction !== false;

    if (modePillEl) {
      modePillEl.textContent = askEnabled ? 'Gate: Ask Before Action' : 'Gate: Session Auto-Allow (Non-Vault)';
      modePillEl.className = askEnabled ? 'pill pill-ok mono' : 'pill pill-warn mono';
    }
    if (blockedCountEl) {
      blockedCountEl.textContent = `${state.blockedCount || 0} blocked`;
    }
    if (askToggleEl) {
      askToggleEl.checked = askEnabled;
    }
    if (pathsInputEl && document.activeElement !== pathsInputEl) {
      pathsInputEl.value = Array.isArray(cfg.personalVaultPaths) ? cfg.personalVaultPaths.join(', ') : '';
    }

    if (policyCategoriesEl) {
      policyCategoriesEl.textContent = '';
      const categories = Array.isArray(cfg.blockedCategories) ? cfg.blockedCategories : ['payment', 'personal'];
      for (const cat of categories) {
        policyCategoriesEl.appendChild(makeEl('span', 'pill pill-danger mono', `HARD LOCKED: ${cat}`));
      }
    }

    if (sessionGrantsEl) {
      sessionGrantsEl.textContent = '';
      const grants = Array.isArray(state.sessionGrants) ? state.sessionGrants : [];
      if (grants.length === 0) {
        sessionGrantsEl.appendChild(makeEl('span', 'small-note', 'Active session grants: none'));
      } else {
        for (const grant of grants) {
          sessionGrantsEl.appendChild(makeEl('span', 'pill pill-ok mono', `Session: ${grant}`));
        }
      }
    }

    if (pendingListEl) {
      pendingListEl.textContent = '';
      const pending = Array.isArray(state.pending) ? state.pending : [];
      if (pending.length === 0) {
        pendingListEl.appendChild(
          makeEl('li', 'timeline-item', 'No pending AI permission requests.')
        );
      } else {
        for (const req of pending) {
          const li = makeEl('li', 'timeline-item stack-sm');
          const top = makeEl('div', 'timeline-item-header');
          top.append(
            makeEl('span', 'timeline-title', `${req.actor}: ${req.action}`),
            makeEl('span', 'pill pill-warn', 'pending')
          );
          const detail = makeEl('div', 'timeline-detail', `${req.summary} (target: ${req.target})`);
          const actions = makeEl('div', 'row-wrap');

          for (const [decision, label, cls] of [
            ['allow_once', 'Allow Once', 'btn btn-primary btn-sm'],
            ['allow_session', 'Allow Session', 'btn btn-sm'],
            ['deny', 'Deny', 'btn btn-danger btn-sm']
          ]) {
            const btn = makeEl('button', cls, label);
            btn.type = 'button';
            btn.addEventListener('click', async () => {
              btn.disabled = true;
              try {
                await postResolvePermission(req.id, decision);
                if (feedbackEl) feedbackEl.textContent = `Resolved ${req.id} as ${decision}.`;
                a11y?.announce?.(`Permission request ${req.id} resolved as ${decision}.`, 'polite');
                await refresh();
              } catch (err) {
                if (feedbackEl) feedbackEl.textContent = `Resolve failed: ${err.message}`;
                a11y?.announce?.(`Permission resolve failed: ${err.message}`, 'assertive');
              }
            });
            actions.appendChild(btn);
          }

          li.append(top, detail, actions);
          pendingListEl.appendChild(li);
        }
      }
    }

    if (historyListEl) {
      historyListEl.textContent = '';
      const history = Array.isArray(state.history) ? state.history.slice(0, 8) : [];
      if (history.length === 0) {
        historyListEl.appendChild(makeEl('li', 'timeline-item', 'No vault events recorded yet.'));
      } else {
        for (const item of history) {
          const li = makeEl('li', 'timeline-item');
          const top = makeEl('div', 'timeline-item-header');
          top.append(
            makeEl('span', 'timeline-title', `${item.actor} -> ${item.target}`),
            makeEl('span', statusPillClass(item.status), item.status)
          );
          const detail = makeEl(
            'div',
            'timeline-detail',
            item.policy_category ? `[${item.policy_category}] ${item.summary}` : item.summary
          );
          li.append(top, detail);
          historyListEl.appendChild(li);
        }
      }
    }
  }

  function bindEvents() {
    refreshBtnEl?.addEventListener('click', () => {
      void refresh();
    });

    askToggleEl?.addEventListener('change', async () => {
      try {
        await patchVaultConfig({ askBeforePcAction: Boolean(askToggleEl.checked) });
        if (feedbackEl) {
          feedbackEl.textContent = `Permission gate updated: ${askToggleEl.checked ? 'Ask before PC action' : 'Auto-allow non-vault actions'}.`;
        }
        a11y?.announce?.(
          `AI permission gate ${askToggleEl.checked ? 'enabled' : 'set to auto-allow non-vault actions'}.`,
          'polite'
        );
        await refresh();
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Config update failed: ${err.message}`;
        a11y?.announce?.(`Vault config failed: ${err.message}`, 'assertive');
      }
    });

    pathsFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const raw = pathsInputEl?.value || '';
      const personalVaultPaths = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      try {
        await patchVaultConfig({ personalVaultPaths });
        if (feedbackEl) feedbackEl.textContent = `Saved ${personalVaultPaths.length} protected vault paths.`;
        a11y?.announce?.('Protected Personal Vault paths saved.', 'polite');
        await refresh();
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Save paths failed: ${err.message}`;
        a11y?.announce?.(`Save paths failed: ${err.message}`, 'assertive');
      }
    });

    evalFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const actor = evalActorEl?.value?.trim() || 'jarvis-ai';
      const action = evalActionEl?.value?.trim() || 'pc.access';
      const target = evalTargetEl?.value?.trim() || 'workspace/demo.mjs';
      const payload = evalPayloadEl?.value || '';
      try {
        const res = await postEvaluateAction({ actor, action, target, payload });
        if (evalResultEl) {
          evalResultEl.textContent = JSON.stringify(res, null, 2);
        }
        a11y?.announce?.(`Vault evaluation status: ${res.status}.`, 'polite');
        await refresh();
      } catch (err) {
        if (evalResultEl) evalResultEl.textContent = `Evaluation error: ${err.message}`;
        a11y?.announce?.(`Vault evaluation failed: ${err.message}`, 'assertive');
      }
    });

    redactFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = redactInputEl?.value || '';
      try {
        const res = await postRedactText(text);
        if (redactResultEl) {
          redactResultEl.textContent = JSON.stringify(res, null, 2);
        }
        a11y?.announce?.('Sensitive text redaction completed.', 'polite');
      } catch (err) {
        if (redactResultEl) redactResultEl.textContent = `Redaction error: ${err.message}`;
        a11y?.announce?.(`Redaction failed: ${err.message}`, 'assertive');
      }
    });
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;
    try {
      const state = await fetchVaultState();
      renderState(state);
    } catch (err) {
      if (feedbackEl) feedbackEl.textContent = `Vault unavailable: ${err.message}`;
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
