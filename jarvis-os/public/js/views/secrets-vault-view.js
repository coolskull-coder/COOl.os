// Jarvis OS — Encrypted Personal Vault & TOTP/Passkey Manager (#panel-secrets-vault)
import { requestJson } from '../api.js';

export const APP_META = Object.freeze({
  id: 'secrets-vault',
  label: 'Personal Vault',
  title: 'Encrypted Personal Vault & TOTP',
  defaultRect: { width: 860, height: 620 },
  keywords: ['vault', 'secrets', 'password', 'totp', '2fa', 'passkey', 'credentials']
});

export function createSecretsVaultView({ a11y, api: customApi } = {}) {
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-secrets-vault') : null;

  let initialized = false;
  let domBuilt = false;
  let statusPillEl = null;
  let countPillEl = null;
  let lockBtnEl = null;
  let refreshBtnEl = null;
  let feedbackEl = null;

  let setupCardEl = null;
  let setupFormEl = null;
  let setupPassEl = null;
  let setupAutoLockEl = null;

  let unlockCardEl = null;
  let unlockFormEl = null;
  let unlockPassEl = null;

  let unlockedSectionEl = null;
  let addFormEl = null;
  let kindSelectEl = null;
  let titleInputEl = null;
  let userInputEl = null;
  let urlInputEl = null;
  let secretInputEl = null;
  let totpInputEl = null;
  let notesInputEl = null;

  let itemsListEl = null;
  let totpBoxEl = null;
  let totpCodeEl = null;
  let totpCountdownEl = null;
  let revealBoxEl = null;
  let revealTextEl = null;
  let revealCountdownEl = null;
  let revealClearBtnEl = null;
  let revealCopyBtnEl = null;

  let passkeySignFormEl = null;
  let passkeyItemSelectEl = null;
  let passkeyChallengeEl = null;
  let passkeyResultEl = null;

  let activeTotpItemId = null;
  let totpRemaining = 0;
  let totpInterval = null;
  let revealTimer = null;
  let revealClearSeconds = 0;
  let activeRevealedCopyText = '';
  let clipboardClearTimer = null;

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function callStatus() {
    return typeof customApi?.getPersonalVaultStatus === 'function'
      ? customApi.getPersonalVaultStatus()
      : requestJson('/api/daily/personal-vault/status');
  }
  function callSetup(body) {
    return typeof customApi?.setupPersonalVault === 'function'
      ? customApi.setupPersonalVault(body)
      : requestJson('/api/daily/personal-vault/setup', { method: 'POST', body });
  }
  function callUnlock(body) {
    return typeof customApi?.unlockPersonalVault === 'function'
      ? customApi.unlockPersonalVault(body)
      : requestJson('/api/daily/personal-vault/unlock', { method: 'POST', body });
  }
  function callLock() {
    return typeof customApi?.lockPersonalVault === 'function'
      ? customApi.lockPersonalVault()
      : requestJson('/api/daily/personal-vault/lock', { method: 'POST', body: {} });
  }
  function callListItems() {
    return typeof customApi?.listPersonalVaultItems === 'function'
      ? customApi.listPersonalVaultItems()
      : requestJson('/api/daily/personal-vault/items');
  }
  function callCreateItem(body) {
    return typeof customApi?.createPersonalVaultItem === 'function'
      ? customApi.createPersonalVaultItem(body)
      : requestJson('/api/daily/personal-vault/items', { method: 'POST', body });
  }
  function callGetTotp(id) {
    return typeof customApi?.getPersonalVaultTotp === 'function'
      ? customApi.getPersonalVaultTotp(id)
      : requestJson(`/api/daily/personal-vault/items/${encodeURIComponent(id)}/totp`, { method: 'POST', body: {} });
  }
  function callSign(id, challenge) {
    return typeof customApi?.signPersonalVaultChallenge === 'function'
      ? customApi.signPersonalVaultChallenge(id, { challenge })
      : requestJson(`/api/daily/personal-vault/items/${encodeURIComponent(id)}/sign`, { method: 'POST', body: { challenge } });
  }
  function callReveal(id) {
    return typeof customApi?.revealPersonalVaultItem === 'function'
      ? customApi.revealPersonalVaultItem(id)
      : requestJson(`/api/daily/personal-vault/items/${encodeURIComponent(id)}/reveal`, { method: 'POST', body: {} });
  }
  function callDeleteItem(id) {
    return typeof customApi?.deletePersonalVaultItem === 'function'
      ? customApi.deletePersonalVaultItem(id)
      : requestJson(`/api/daily/personal-vault/items/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  function clearRevealedSecret() {
    if (revealTimer) {
      clearInterval(revealTimer);
      revealTimer = null;
    }
    revealClearSeconds = 0;
    activeRevealedCopyText = '';
    if (revealTextEl) revealTextEl.textContent = '';
    if (revealCountdownEl) revealCountdownEl.textContent = '';
    if (revealBoxEl) revealBoxEl.setAttribute('hidden', '');
  }

  function clearTotpPolling() {
    if (totpInterval) {
      clearInterval(totpInterval);
      totpInterval = null;
    }
    activeTotpItemId = null;
    totpRemaining = 0;
    if (totpCodeEl) totpCodeEl.textContent = '------';
    if (totpCountdownEl) totpCountdownEl.textContent = '';
    if (totpBoxEl) totpBoxEl.setAttribute('hidden', '');
  }

  async function startTotpLoop(id) {
    clearTotpPolling();
    activeTotpItemId = id;
    const fetchCode = async () => {
      if (!activeTotpItemId) return;
      try {
        const res = await callGetTotp(activeTotpItemId);
        if (totpCodeEl) totpCodeEl.textContent = res.code;
        totpRemaining = Number(res.remainingSec || 30);
        if (totpCountdownEl) totpCountdownEl.textContent = `Refreshes in ${totpRemaining}s`;
        if (totpBoxEl) totpBoxEl.removeAttribute('hidden');
      } catch (err) {
        clearTotpPolling();
        if (feedbackEl) feedbackEl.textContent = `TOTP unavailable: ${err.message}`;
      }
    };
    await fetchCode();
    totpInterval = setInterval(() => {
      if (!activeTotpItemId) return;
      totpRemaining -= 1;
      if (totpRemaining <= 0) {
        void fetchCode();
      } else if (totpCountdownEl) {
        totpCountdownEl.textContent = `Refreshes in ${totpRemaining}s`;
      }
    }, 1000);
  }

  async function revealItemSecret(id) {
    clearRevealedSecret();
    try {
      const res = await callReveal(id);
      const sec = res.secret || {};
      const lines = [];
      if (sec.password) lines.push(`Password: ${sec.password}`);
      if (sec.totpSecret) lines.push(`TOTP Seed: ${sec.totpSecret}`);
      if (sec.notes) lines.push(`Notes: ${sec.notes}`);
      if (sec.publicKeyPem) lines.push(`Public Key:\n${sec.publicKeyPem}`);
      const formatted = lines.join('\n') || '(empty)';
      activeRevealedCopyText = sec.password || sec.totpSecret || sec.notes || '';
      if (revealTextEl) revealTextEl.textContent = formatted;
      revealClearSeconds = 15;
      if (revealCountdownEl) revealCountdownEl.textContent = 'Auto-clears in 15s';
      if (revealBoxEl) revealBoxEl.removeAttribute('hidden');
      a11y?.announce?.('Secret revealed temporarily. Auto-clears in 15 seconds.', 'polite');

      revealTimer = setInterval(() => {
        revealClearSeconds -= 1;
        if (revealClearSeconds <= 0) {
          clearRevealedSecret();
        } else if (revealCountdownEl) {
          revealCountdownEl.textContent = `Auto-clears in ${revealClearSeconds}s`;
        }
      }, 1000);
    } catch (err) {
      if (feedbackEl) feedbackEl.textContent = `Reveal failed: ${err.message}`;
    }
  }

  function ensureDom() {
    if (!panelEl || domBuilt) return;
    domBuilt = true;
    panelEl.textContent = '';

    const header = makeEl('div', 'panel-header');
    const titleWrap = document.createElement('div');
    titleWrap.append(
      makeEl('h1', 'panel-title', 'Encrypted Personal Vault & Passkeys'),
      makeEl(
        'p',
        'panel-subtitle',
        'scrypt + AES-256-GCM memory-only key lifecycle, RFC 6238 TOTP codes, local ECDSA P-256 passkey signing, and 15s auto-clear secrets.'
      )
    );

    const toolbar = makeEl('div', 'panel-toolbar');
    statusPillEl = makeEl('span', 'pill pill-warn mono', 'Locked');
    statusPillEl.id = 'secrets-vault-status-pill';
    countPillEl = makeEl('span', 'pill mono', '0 items');
    countPillEl.id = 'secrets-vault-count-pill';
    lockBtnEl = makeEl('button', 'btn btn-danger btn-sm', 'Lock Vault');
    lockBtnEl.type = 'button';
    lockBtnEl.id = 'secrets-vault-lock-btn';
    lockBtnEl.setAttribute('hidden', '');
    refreshBtnEl = makeEl('button', 'btn btn-sm', 'Refresh');
    refreshBtnEl.type = 'button';
    refreshBtnEl.id = 'secrets-vault-refresh-btn';
    toolbar.append(statusPillEl, countPillEl, lockBtnEl, refreshBtnEl);
    header.append(titleWrap, toolbar);

    feedbackEl = makeEl('div', 'small-note mono');
    feedbackEl.id = 'secrets-vault-feedback';

    // Setup card
    setupCardEl = makeEl('div', 'card stack-sm');
    setupCardEl.id = 'secrets-vault-setup-card';
    setupCardEl.setAttribute('hidden', '');
    setupCardEl.appendChild(makeEl('h2', 'card-title', 'Initialize Master Passphrase'));
    setupFormEl = makeEl('form', 'stack-sm');
    setupFormEl.id = 'secrets-vault-setup-form';
    const setupPassField = makeEl('label', 'field');
    setupPassField.appendChild(makeEl('span', 'field-label', 'Master Passphrase (never written to disk)'));
    setupPassEl = document.createElement('input');
    setupPassEl.type = 'password';
    setupPassEl.id = 'secrets-vault-setup-pass';
    setupPassEl.className = 'input';
    setupPassEl.autocomplete = 'new-password';
    setupPassField.appendChild(setupPassEl);

    const autoLockField = makeEl('label', 'field');
    autoLockField.appendChild(makeEl('span', 'field-label', 'Auto-Lock Timeout (minutes)'));
    setupAutoLockEl = document.createElement('input');
    setupAutoLockEl.type = 'number';
    setupAutoLockEl.min = '1';
    setupAutoLockEl.max = '240';
    setupAutoLockEl.value = '15';
    setupAutoLockEl.id = 'secrets-vault-autolock-input';
    setupAutoLockEl.className = 'input input-sm';
    autoLockField.appendChild(setupAutoLockEl);

    const setupBtn = makeEl('button', 'btn btn-primary btn-sm', 'Create Encrypted Vault');
    setupBtn.type = 'submit';
    setupFormEl.append(setupPassField, autoLockField, setupBtn);
    setupCardEl.appendChild(setupFormEl);

    // Unlock card
    unlockCardEl = makeEl('div', 'card stack-sm');
    unlockCardEl.id = 'secrets-vault-unlock-card';
    unlockCardEl.setAttribute('hidden', '');
    unlockCardEl.appendChild(makeEl('h2', 'card-title', 'Unlock Personal Vault'));
    unlockFormEl = makeEl('form', 'row-wrap');
    unlockFormEl.id = 'secrets-vault-unlock-form';
    unlockPassEl = document.createElement('input');
    unlockPassEl.type = 'password';
    unlockPassEl.id = 'secrets-vault-unlock-pass';
    unlockPassEl.className = 'input';
    unlockPassEl.placeholder = 'Enter master passphrase...';
    unlockPassEl.autocomplete = 'current-password';
    const unlockBtn = makeEl('button', 'btn btn-primary btn-sm', 'Unlock');
    unlockBtn.type = 'submit';
    unlockFormEl.append(unlockPassEl, unlockBtn);
    unlockCardEl.appendChild(unlockFormEl);

    // Unlocked workspace
    unlockedSectionEl = makeEl('div', 'grid-2');
    unlockedSectionEl.id = 'secrets-vault-unlocked';
    unlockedSectionEl.setAttribute('hidden', '');

    const leftCol = makeEl('div', 'stack');
    const rightCol = makeEl('div', 'stack');

    // Add item card
    const addCard = makeEl('div', 'card stack-sm');
    addCard.appendChild(makeEl('h2', 'card-title', 'Add Credential / TOTP / Passkey'));
    addFormEl = makeEl('form', 'stack-sm');
    addFormEl.id = 'secrets-vault-add-form';

    const row1 = makeEl('div', 'grid-2');
    const kindField = makeEl('label', 'field');
    kindField.appendChild(makeEl('span', 'field-label', 'Kind'));
    kindSelectEl = document.createElement('select');
    kindSelectEl.id = 'secrets-vault-kind';
    kindSelectEl.className = 'select';
    for (const [val, lbl] of [
      ['password', 'Password'],
      ['totp', 'TOTP (2FA)'],
      ['passkey', 'Passkey (ES256)'],
      ['note', 'Secure Note']
    ]) {
      const opt = makeEl('option', null, lbl);
      opt.value = val;
      kindSelectEl.appendChild(opt);
    }
    kindField.appendChild(kindSelectEl);

    const titleField = makeEl('label', 'field');
    titleField.appendChild(makeEl('span', 'field-label', 'Title'));
    titleInputEl = document.createElement('input');
    titleInputEl.type = 'text';
    titleInputEl.id = 'secrets-vault-title';
    titleInputEl.className = 'input';
    titleInputEl.placeholder = 'e.g. GitHub Account';
    titleField.appendChild(titleInputEl);
    row1.append(kindField, titleField);

    const row2 = makeEl('div', 'grid-2');
    const userField = makeEl('label', 'field');
    userField.appendChild(makeEl('span', 'field-label', 'Username / RP ID'));
    userInputEl = document.createElement('input');
    userInputEl.type = 'text';
    userInputEl.id = 'secrets-vault-username';
    userInputEl.className = 'input';
    userField.appendChild(userInputEl);

    const urlField = makeEl('label', 'field');
    urlField.appendChild(makeEl('span', 'field-label', 'URL'));
    urlInputEl = document.createElement('input');
    urlInputEl.type = 'text';
    urlInputEl.id = 'secrets-vault-url';
    urlInputEl.className = 'input';
    urlField.appendChild(urlInputEl);
    row2.append(userField, urlField);

    const secretField = makeEl('label', 'field');
    secretField.appendChild(makeEl('span', 'field-label', 'Password (optional)'));
    secretInputEl = document.createElement('input');
    secretInputEl.type = 'password';
    secretInputEl.id = 'secrets-vault-password';
    secretInputEl.className = 'input input-mono';
    secretField.appendChild(secretInputEl);

    const totpField = makeEl('label', 'field');
    totpField.appendChild(makeEl('span', 'field-label', 'Base32 TOTP Secret (optional)'));
    totpInputEl = document.createElement('input');
    totpInputEl.type = 'password';
    totpInputEl.id = 'secrets-vault-totp-secret';
    totpInputEl.className = 'input input-mono';
    totpField.appendChild(totpInputEl);

    const notesField = makeEl('label', 'field');
    notesField.appendChild(makeEl('span', 'field-label', 'Private Notes (optional)'));
    notesInputEl = document.createElement('textarea');
    notesInputEl.id = 'secrets-vault-notes';
    notesInputEl.className = 'textarea';
    notesField.appendChild(notesInputEl);

    const addBtn = makeEl('button', 'btn btn-primary btn-sm', 'Encrypt & Store');
    addBtn.type = 'submit';
    addFormEl.append(row1, row2, secretField, totpField, notesField, addBtn);
    addCard.appendChild(addFormEl);

    // Passkey sign tester
    const passkeyCard = makeEl('div', 'card stack-sm');
    passkeyCard.appendChild(makeEl('h2', 'card-title', 'Local Passkey Challenge Sign (ECDSA P-256)'));
    passkeySignFormEl = makeEl('form', 'stack-sm');
    passkeySignFormEl.id = 'secrets-vault-sign-form';
    passkeyItemSelectEl = document.createElement('select');
    passkeyItemSelectEl.id = 'secrets-vault-passkey-select';
    passkeyItemSelectEl.className = 'select';
    passkeyChallengeEl = document.createElement('input');
    passkeyChallengeEl.type = 'text';
    passkeyChallengeEl.id = 'secrets-vault-challenge';
    passkeyChallengeEl.className = 'input input-mono';
    passkeyChallengeEl.value = 'jarvis-webauthn-challenge-demo';
    const signBtn = makeEl('button', 'btn btn-sm', 'Sign Challenge');
    signBtn.type = 'submit';
    passkeyResultEl = makeEl('pre', 'terminal-output', 'Select a passkey item and sign a challenge.');
    passkeyResultEl.id = 'secrets-vault-sign-result';
    passkeySignFormEl.append(passkeyItemSelectEl, passkeyChallengeEl, signBtn);
    passkeyCard.append(passkeySignFormEl, passkeyResultEl);

    leftCol.append(addCard, passkeyCard);

    // Right column: Items + TOTP + Ephemeral Reveal
    const itemsCard = makeEl('div', 'card stack-sm');
    itemsCard.appendChild(makeEl('h2', 'card-title', 'Stored Vault Items (Metadata Only)'));
    itemsListEl = makeEl('ul', 'list-stack');
    itemsListEl.id = 'secrets-vault-items-list';
    itemsCard.appendChild(itemsListEl);

    totpBoxEl = makeEl('div', 'card stack-sm');
    totpBoxEl.id = 'secrets-vault-totp-box';
    totpBoxEl.setAttribute('hidden', '');
    totpBoxEl.appendChild(makeEl('h2', 'card-title', 'Live TOTP Code (RFC 6238)'));
    totpCodeEl = makeEl('div', 'metric-value mono', '------');
    totpCodeEl.id = 'secrets-vault-totp-code';
    totpCountdownEl = makeEl('div', 'small-note mono', '');
    totpCountdownEl.id = 'secrets-vault-totp-countdown';
    totpBoxEl.append(totpCodeEl, totpCountdownEl);

    revealBoxEl = makeEl('div', 'card stack-sm');
    revealBoxEl.id = 'secrets-vault-reveal-box';
    revealBoxEl.setAttribute('hidden', '');
    const revealHeader = makeEl('div', 'card-header');
    revealHeader.appendChild(makeEl('h2', 'card-title', 'Ephemeral Secret Reveal'));
    revealCountdownEl = makeEl('span', 'pill pill-warn mono', 'Auto-clears in 15s');
    revealHeader.appendChild(revealCountdownEl);
    revealTextEl = makeEl('pre', 'terminal-output', '');
    revealTextEl.id = 'secrets-vault-reveal-text';
    const revealActions = makeEl('div', 'row-wrap');
    revealCopyBtnEl = makeEl('button', 'btn btn-sm', 'Copy Secret (15s clear)');
    revealCopyBtnEl.type = 'button';
    revealClearBtnEl = makeEl('button', 'btn btn-danger btn-sm', 'Clear Now');
    revealClearBtnEl.type = 'button';
    revealActions.append(revealCopyBtnEl, revealClearBtnEl);
    revealBoxEl.append(revealHeader, revealTextEl, revealActions);

    rightCol.append(totpBoxEl, revealBoxEl, itemsCard);
    unlockedSectionEl.append(leftCol, rightCol);

    panelEl.append(header, feedbackEl, setupCardEl, unlockCardEl, unlockedSectionEl);
    bindEvents();
  }

  function renderItems(items) {
    if (!itemsListEl) return;
    itemsListEl.textContent = '';
    if (passkeyItemSelectEl) passkeyItemSelectEl.textContent = '';

    const list = Array.isArray(items) ? items : [];
    const passkeys = list.filter((it) => it.kind === 'passkey');
    if (passkeyItemSelectEl) {
      if (passkeys.length === 0) {
        const opt = makeEl('option', null, 'No passkeys stored');
        opt.value = '';
        passkeyItemSelectEl.appendChild(opt);
      } else {
        for (const pk of passkeys) {
          const opt = makeEl('option', null, `${pk.title} (${pk.username || pk.id})`);
          opt.value = pk.id;
          passkeyItemSelectEl.appendChild(opt);
        }
      }
    }

    if (list.length === 0) {
      itemsListEl.appendChild(makeEl('li', 'timeline-item', 'No encrypted items stored yet.'));
      return;
    }

    for (const item of list) {
      const li = makeEl('li', 'timeline-item stack-sm');
      const top = makeEl('div', 'timeline-item-header');
      top.append(
        makeEl('span', 'timeline-title', item.title),
        makeEl('span', 'pill mono', item.kind)
      );
      const detail = makeEl(
        'div',
        'timeline-detail',
        `${item.username ? `user: ${item.username} ` : ''}${item.url ? `url: ${item.url}` : ''}`.trim() || item.id
      );
      const actions = makeEl('div', 'row-wrap');

      const revealBtn = makeEl('button', 'btn btn-sm', 'Reveal (15s)');
      revealBtn.type = 'button';
      revealBtn.addEventListener('click', () => {
        void revealItemSecret(item.id);
      });
      actions.appendChild(revealBtn);

      if (item.kind === 'totp' || item.kind === 'password') {
        const totpBtn = makeEl('button', 'btn btn-sm', 'TOTP');
        totpBtn.type = 'button';
        totpBtn.addEventListener('click', () => {
          void startTotpLoop(item.id);
        });
        actions.appendChild(totpBtn);
      }

      const delBtn = makeEl('button', 'btn btn-danger btn-sm', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        try {
          await callDeleteItem(item.id);
          if (activeTotpItemId === item.id) clearTotpPolling();
          clearRevealedSecret();
          await refresh();
        } catch (err) {
          if (feedbackEl) feedbackEl.textContent = `Delete failed: ${err.message}`;
        }
      });
      actions.appendChild(delBtn);

      li.append(top, detail, actions);
      itemsListEl.appendChild(li);
    }
  }

  function bindEvents() {
    refreshBtnEl?.addEventListener('click', () => {
      void refresh();
    });

    lockBtnEl?.addEventListener('click', async () => {
      clearRevealedSecret();
      clearTotpPolling();
      await callLock();
      if (feedbackEl) feedbackEl.textContent = 'Vault locked and memory key zeroed.';
      a11y?.announce?.('Personal Vault locked.', 'polite');
      await refresh();
    });

    setupFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const passphrase = setupPassEl?.value || '';
      const autoLockMinutes = Number(setupAutoLockEl?.value || 15);
      try {
        await callSetup({ passphrase, autoLockMinutes });
        if (setupPassEl) setupPassEl.value = '';
        if (feedbackEl) feedbackEl.textContent = 'Personal Vault initialized and unlocked.';
        a11y?.announce?.('Personal Vault created and unlocked.', 'polite');
        await refresh();
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Setup failed: ${err.message}`;
        a11y?.announce?.(`Vault setup failed: ${err.message}`, 'assertive');
      }
    });

    unlockFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const passphrase = unlockPassEl?.value || '';
      try {
        await callUnlock({ passphrase });
        if (unlockPassEl) unlockPassEl.value = '';
        if (feedbackEl) feedbackEl.textContent = 'Personal Vault unlocked.';
        a11y?.announce?.('Personal Vault unlocked.', 'polite');
        await refresh();
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Unlock failed: ${err.message}`;
        a11y?.announce?.(`Unlock failed: ${err.message}`, 'assertive');
      }
    });

    addFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await callCreateItem({
          kind: kindSelectEl?.value || 'password',
          title: titleInputEl?.value?.trim() || '',
          username: userInputEl?.value?.trim() || '',
          url: urlInputEl?.value?.trim() || '',
          password: secretInputEl?.value || '',
          totpSecret: totpInputEl?.value || '',
          notes: notesInputEl?.value || ''
        });
        if (titleInputEl) titleInputEl.value = '';
        if (userInputEl) userInputEl.value = '';
        if (urlInputEl) urlInputEl.value = '';
        if (secretInputEl) secretInputEl.value = '';
        if (totpInputEl) totpInputEl.value = '';
        if (notesInputEl) notesInputEl.value = '';
        if (feedbackEl) feedbackEl.textContent = 'Encrypted item saved.';
        await refresh();
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Save failed: ${err.message}`;
        a11y?.announce?.(`Save failed: ${err.message}`, 'assertive');
      }
    });

    passkeySignFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const id = passkeyItemSelectEl?.value || '';
      const challenge = passkeyChallengeEl?.value || '';
      if (!id) {
        if (passkeyResultEl) passkeyResultEl.textContent = 'Create a passkey item first.';
        return;
      }
      try {
        const res = await callSign(id, challenge);
        if (passkeyResultEl) passkeyResultEl.textContent = JSON.stringify(res, null, 2);
      } catch (err) {
        if (passkeyResultEl) passkeyResultEl.textContent = `Sign error: ${err.message}`;
      }
    });

    revealClearBtnEl?.addEventListener('click', () => {
      clearRevealedSecret();
    });

    revealCopyBtnEl?.addEventListener('click', async () => {
      if (!activeRevealedCopyText) return;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(activeRevealedCopyText);
          if (clipboardClearTimer) clearTimeout(clipboardClearTimer);
          clipboardClearTimer = setTimeout(() => {
            navigator.clipboard?.writeText?.('').catch(() => {});
          }, 15000);
          if (feedbackEl) feedbackEl.textContent = 'Secret copied ephemerally (auto-clears in 15s; never logged to Clipboard History).';
        }
      } catch {
        if (feedbackEl) feedbackEl.textContent = 'Clipboard API unavailable; view secret in panel.';
      }
    });
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;
    try {
      const status = await callStatus();
      if (countPillEl) countPillEl.textContent = `${status.itemCount} items`;

      if (!status.initialized) {
        if (statusPillEl) {
          statusPillEl.textContent = 'Uninitialized';
          statusPillEl.className = 'pill pill-warn mono';
        }
        setupCardEl?.removeAttribute('hidden');
        unlockCardEl?.setAttribute('hidden', '');
        unlockedSectionEl?.setAttribute('hidden', '');
        lockBtnEl?.setAttribute('hidden', '');
        clearRevealedSecret();
        clearTotpPolling();
        return;
      }

      setupCardEl?.setAttribute('hidden', '');
      if (!status.unlocked) {
        if (statusPillEl) {
          statusPillEl.textContent = 'Locked';
          statusPillEl.className = 'pill pill-danger mono';
        }
        unlockCardEl?.removeAttribute('hidden');
        unlockedSectionEl?.setAttribute('hidden', '');
        lockBtnEl?.setAttribute('hidden', '');
        clearRevealedSecret();
        clearTotpPolling();
        return;
      }

      if (statusPillEl) {
        statusPillEl.textContent = `Unlocked (${status.autoLockMinutes}m auto-lock)`;
        statusPillEl.className = 'pill pill-ok mono';
      }
      unlockCardEl?.setAttribute('hidden', '');
      unlockedSectionEl?.removeAttribute('hidden');
      lockBtnEl?.removeAttribute('hidden');

      const itemsData = await callListItems();
      renderItems(itemsData.items);
    } catch (err) {
      if (feedbackEl) feedbackEl.textContent = `Personal Vault error: ${err.message}`;
    }
  }

  function destroy() {
    clearRevealedSecret();
    clearTotpPolling();
    if (clipboardClearTimer) {
      clearTimeout(clipboardClearTimer);
      clipboardClearTimer = null;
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
    runPrimary: refresh,
    destroy
  };
}
