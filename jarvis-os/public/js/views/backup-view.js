// Jarvis OS — Automated Backup & Checksummed Snapshots View (#panel-backup)
import { requestJson } from '../api.js';

export const APP_META = Object.freeze({
  id: 'backup',
  label: 'Backups',
  title: 'Backup & Snapshots',
  defaultRect: { width: 940, height: 640 },
  keywords: ['backup', 'snapshot', 'restore', 'diff', 'checksum', 'retention']
});

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function createBackupView({ a11y, api: customApi } = {}) {
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-backup') : null;

  let initialized = false;
  let domBuilt = false;

  let feedbackEl = null;
  let refreshBtnEl = null;
  let createFormEl = null;
  let labelInputEl = null;
  let policyFormEl = null;
  let maxSnapInputEl = null;
  let intervalInputEl = null;
  let snapshotsListEl = null;
  let diffOutputEl = null;

  function fetchBackups() {
    if (customApi && typeof customApi.listBackups === 'function') {
      return customApi.listBackups();
    }
    return requestJson('/api/daily/backups');
  }

  function postBackup(body) {
    if (customApi && typeof customApi.createBackup === 'function') {
      return customApi.createBackup(body);
    }
    return requestJson('/api/daily/backups', { method: 'POST', body });
  }

  function patchPolicy(body) {
    if (customApi && typeof customApi.updateBackupPolicy === 'function') {
      return customApi.updateBackupPolicy(body);
    }
    return requestJson('/api/daily/backups/policy', { method: 'PATCH', body });
  }

  function fetchDiff(id) {
    if (customApi && typeof customApi.diffBackup === 'function') {
      return customApi.diffBackup(id);
    }
    return requestJson(`/api/daily/backups/${encodeURIComponent(id)}/diff`);
  }

  function postRestore(id) {
    if (customApi && typeof customApi.restoreBackup === 'function') {
      return customApi.restoreBackup(id);
    }
    return requestJson(`/api/daily/backups/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} });
  }

  function deleteSnapshotReq(id) {
    if (customApi && typeof customApi.deleteBackup === 'function') {
      return customApi.deleteBackup(id);
    }
    return requestJson(`/api/daily/backups/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  function ensureDom() {
    if (!panelEl || domBuilt) return;
    domBuilt = true;
    panelEl.textContent = '';

    const header = makeEl('div', 'panel-header');
    const titleWrap = document.createElement('div');
    titleWrap.append(
      makeEl('h1', 'panel-title', 'Backup & Checksummed Snapshots'),
      makeEl('p', 'panel-subtitle', 'SHA-256 verified workspace & non-secret SQLite snapshots with diff and atomic pre-verified restore.')
    );

    const toolbar = makeEl('div', 'panel-toolbar');
    refreshBtnEl = makeEl('button', 'btn btn-sm', 'Refresh');
    refreshBtnEl.type = 'button';
    refreshBtnEl.id = 'backup-refresh-btn';
    toolbar.appendChild(refreshBtnEl);
    header.append(titleWrap, toolbar);

    feedbackEl = makeEl('div', 'small-note mono');
    feedbackEl.id = 'backup-feedback';

    const topGrid = makeEl('div', 'grid-2');

    // Card 1: Create Snapshot
    const createCard = makeEl('div', 'card stack-sm');
    createCard.appendChild(makeEl('h2', 'card-title', 'Create Snapshot'));
    createFormEl = makeEl('form', 'stack-sm');
    createFormEl.id = 'backup-create-form';
    const labelField = makeEl('label', 'field');
    labelField.appendChild(makeEl('span', 'field-label', 'Snapshot Label'));
    labelInputEl = document.createElement('input');
    labelInputEl.type = 'text';
    labelInputEl.id = 'backup-label-input';
    labelInputEl.className = 'input';
    labelInputEl.placeholder = 'Pre-refactor checkpoint';
    labelField.appendChild(labelInputEl);
    const createBtn = makeEl('button', 'btn btn-primary btn-sm', 'Create Snapshot Now');
    createBtn.type = 'submit';
    createFormEl.append(labelField, createBtn);
    createCard.appendChild(createFormEl);

    // Card 2: Retention Policy
    const policyCard = makeEl('div', 'card stack-sm');
    policyCard.appendChild(makeEl('h2', 'card-title', 'Retention & Auto-Backup Policy'));
    policyFormEl = makeEl('form', 'stack-sm');
    policyFormEl.id = 'backup-policy-form';
    const policyRow = makeEl('div', 'grid-2');

    const maxField = makeEl('label', 'field');
    maxField.appendChild(makeEl('span', 'field-label', 'Max Snapshots (1–100)'));
    maxSnapInputEl = document.createElement('input');
    maxSnapInputEl.type = 'number';
    maxSnapInputEl.min = '1';
    maxSnapInputEl.max = '100';
    maxSnapInputEl.id = 'backup-max-input';
    maxSnapInputEl.className = 'input input-mono';
    maxSnapInputEl.value = '10';
    maxField.appendChild(maxSnapInputEl);

    const intervalField = makeEl('label', 'field');
    intervalField.appendChild(makeEl('span', 'field-label', 'Auto Interval (min, 0 = off)'));
    intervalInputEl = document.createElement('input');
    intervalInputEl.type = 'number';
    intervalInputEl.min = '0';
    intervalInputEl.max = '1440';
    intervalInputEl.id = 'backup-interval-input';
    intervalInputEl.className = 'input input-mono';
    intervalInputEl.value = '0';
    intervalField.appendChild(intervalInputEl);

    policyRow.append(maxField, intervalField);
    const policyBtn = makeEl('button', 'btn btn-sm', 'Save Policy');
    policyBtn.type = 'submit';
    policyFormEl.append(policyRow, policyBtn);
    policyCard.appendChild(policyFormEl);

    topGrid.append(createCard, policyCard);

    const bottomGrid = makeEl('div', 'grid-2');

    // Snapshots List Card
    const listCard = makeEl('div', 'card stack-sm');
    listCard.appendChild(makeEl('h2', 'card-title', 'Saved Snapshots'));
    snapshotsListEl = makeEl('ul', 'list-stack');
    snapshotsListEl.id = 'backup-snapshots-list';
    listCard.appendChild(snapshotsListEl);

    // Diff Viewer Card
    const diffCard = makeEl('div', 'card stack-sm');
    diffCard.appendChild(makeEl('h2', 'card-title', 'Workspace Diff Inspector'));
    diffOutputEl = makeEl('pre', 'terminal-output', 'Select "Diff" on a snapshot to compare against current workspace files.');
    diffOutputEl.id = 'backup-diff-output';
    diffCard.appendChild(diffOutputEl);

    bottomGrid.append(listCard, diffCard);
    panelEl.append(header, feedbackEl, topGrid, bottomGrid);

    bindEvents();
  }

  function renderState(data) {
    if (!data) return;
    const policy = data.policy || {};
    if (maxSnapInputEl && document.activeElement !== maxSnapInputEl) {
      maxSnapInputEl.value = String(policy.maxSnapshots ?? 10);
    }
    if (intervalInputEl && document.activeElement !== intervalInputEl) {
      intervalInputEl.value = String(policy.autoIntervalMinutes ?? 0);
    }

    if (snapshotsListEl) {
      snapshotsListEl.textContent = '';
      const snaps = Array.isArray(data.snapshots) ? data.snapshots : [];
      if (snaps.length === 0) {
        snapshotsListEl.appendChild(makeEl('li', 'timeline-item', 'No snapshots created yet.'));
      } else {
        for (const s of snaps) {
          const li = makeEl('li', 'timeline-item stack-sm');
          const hdr = makeEl('div', 'timeline-item-header');
          hdr.append(
            makeEl('span', 'timeline-title', s.label),
            makeEl('span', 'pill mono', `${s.fileCount} files · ${formatBytes(s.totalBytes)}`)
          );
          const detail = makeEl(
            'div',
            'timeline-detail',
            `${s.id} · SHA256 ${String(s.manifestSha256 || '').slice(0, 12)}... · ${s.createdAt}`
          );
          const actions = makeEl('div', 'row-wrap');

          const diffBtn = makeEl('button', 'btn btn-sm', 'Diff');
          diffBtn.type = 'button';
          diffBtn.addEventListener('click', async () => {
            try {
              const diff = await fetchDiff(s.id);
              if (diffOutputEl) {
                diffOutputEl.textContent = JSON.stringify(diff, null, 2);
              }
              a11y?.announce?.(`Loaded diff for snapshot ${s.label}.`, 'polite');
            } catch (err) {
              if (diffOutputEl) diffOutputEl.textContent = `Diff failed: ${err.message}`;
            }
          });

          const restoreBtn = makeEl('button', 'btn btn-primary btn-sm', 'Restore');
          restoreBtn.type = 'button';
          restoreBtn.addEventListener('click', async () => {
            restoreBtn.disabled = true;
            try {
              const res = await postRestore(s.id);
              if (feedbackEl) {
                feedbackEl.textContent = `Restored ${res.restoredFilesCount} files (${res.verifiedChecksums} checksums verified).`;
              }
              a11y?.announce?.(`Restored snapshot ${s.label}.`, 'polite');
              await refresh();
            } catch (err) {
              if (feedbackEl) feedbackEl.textContent = `Restore blocked: ${err.message}`;
              a11y?.announce?.(`Restore failed: ${err.message}`, 'assertive');
            } finally {
              restoreBtn.disabled = false;
            }
          });

          const delBtn = makeEl('button', 'btn btn-danger btn-sm', 'Delete');
          delBtn.type = 'button';
          delBtn.addEventListener('click', async () => {
            try {
              await deleteSnapshotReq(s.id);
              if (feedbackEl) feedbackEl.textContent = `Deleted snapshot ${s.id}.`;
              await refresh();
            } catch (err) {
              if (feedbackEl) feedbackEl.textContent = `Delete failed: ${err.message}`;
            }
          });

          actions.append(diffBtn, restoreBtn, delBtn);
          li.append(hdr, detail, actions);
          snapshotsListEl.appendChild(li);
        }
      }
    }
  }

  async function handleCreateSnapshot() {
    const label = labelInputEl?.value?.trim() || undefined;
    try {
      const res = await postBackup({ label });
      if (labelInputEl) labelInputEl.value = '';
      if (feedbackEl) feedbackEl.textContent = `Created snapshot ${res.snapshot?.id || ''}.`;
      a11y?.announce?.('Backup snapshot created.', 'polite');
      await refresh();
    } catch (err) {
      if (feedbackEl) feedbackEl.textContent = `Snapshot failed: ${err.message}`;
      a11y?.announce?.(`Snapshot failed: ${err.message}`, 'assertive');
    }
  }

  function bindEvents() {
    refreshBtnEl?.addEventListener('click', () => {
      void refresh();
    });

    createFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      await handleCreateSnapshot();
    });

    policyFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const maxSnapshots = Number(maxSnapInputEl?.value || 10);
      const autoIntervalMinutes = Number(intervalInputEl?.value || 0);
      try {
        await patchPolicy({ maxSnapshots, autoIntervalMinutes });
        if (feedbackEl) {
          feedbackEl.textContent = `Saved backup policy: max ${maxSnapshots} snapshots, auto interval ${autoIntervalMinutes} min.`;
        }
        a11y?.announce?.('Backup policy saved.', 'polite');
        await refresh();
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Policy update failed: ${err.message}`;
        a11y?.announce?.(`Policy update failed: ${err.message}`, 'assertive');
      }
    });
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;
    try {
      const data = await fetchBackups();
      renderState(data);
    } catch (err) {
      if (feedbackEl) feedbackEl.textContent = `Backups unavailable: ${err.message}`;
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
    runPrimary: handleCreateSnapshot
  };
}
