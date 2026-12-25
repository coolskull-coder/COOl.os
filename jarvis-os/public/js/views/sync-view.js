// Jarvis OS — Offline-First Local State Sync View (#panel-sync)
import { requestJson } from '../api.js';

export const APP_META = Object.freeze({
  id: 'sync',
  label: 'Local Sync',
  title: 'Offline-First State Sync',
  defaultRect: { width: 820, height: 580 },
  keywords: ['sync', 'export', 'import', 'offline', 'bundle', 'merge', 'queue']
});

const SYNC_QUEUE_KEY = 'jarvis.sync.queue';

export function createSyncView({ a11y, api: customApi } = {}) {
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-sync') : null;

  let initialized = false;
  let domBuilt = false;
  let revisionsValueEl = null;
  let lastSyncValueEl = null;
  let queueCountValueEl = null;
  let checksumValueEl = null;
  let passphraseInputEl = null;
  let exportBtnEl = null;
  let downloadLinkEl = null;
  let bundleTextareaEl = null;
  let importFileInputEl = null;
  let importBtnEl = null;
  let flushQueueBtnEl = null;
  let queueListEl = null;
  let feedbackEl = null;

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function callStatus() {
    return typeof customApi?.getSyncStatus === 'function'
      ? customApi.getSyncStatus()
      : requestJson('/api/daily/sync/status');
  }

  function callExport(passphrase) {
    if (typeof customApi?.exportSyncBundle === 'function') {
      return customApi.exportSyncBundle(passphrase);
    }
    const qs = passphrase ? `?passphrase=${encodeURIComponent(passphrase)}` : '';
    return requestJson(`/api/daily/sync/export${qs}`);
  }

  function callImport(bundle, passphrase) {
    if (typeof customApi?.importSyncBundle === 'function') {
      return customApi.importSyncBundle({ bundle, passphrase });
    }
    return requestJson('/api/daily/sync/import', {
      method: 'POST',
      body: { bundle, passphrase }
    });
  }

  function readOfflineQueue() {
    if (typeof localStorage === 'undefined') return [];
    try {
      const raw = localStorage.getItem(SYNC_QUEUE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeOfflineQueue(items) {
    if (typeof localStorage === 'undefined') return;
    try {
      if (!items || items.length === 0) {
        localStorage.removeItem(SYNC_QUEUE_KEY);
      } else {
        localStorage.setItem(SYNC_QUEUE_KEY, JSON.stringify(items));
      }
    } catch {
      // ignore quota errors
    }
  }

  function renderQueue() {
    const queue = readOfflineQueue();
    if (queueCountValueEl) {
      queueCountValueEl.textContent = String(queue.length);
    }
    if (!queueListEl) return;
    queueListEl.textContent = '';
    if (queue.length === 0) {
      queueListEl.appendChild(makeEl('li', 'timeline-item', 'Offline mutation queue is empty.'));
      return;
    }
    for (const entry of queue) {
      const li = makeEl('li', 'timeline-item');
      li.append(
        makeEl('div', 'timeline-title', `${entry.method || 'POST'} ${entry.url || '(unknown)'}`),
        makeEl('div', 'timeline-detail', `Queued at: ${entry.queuedAt || 'pending'}`)
      );
      queueListEl.appendChild(li);
    }
  }

  async function flushOfflineQueue() {
    const queue = readOfflineQueue();
    if (queue.length === 0) {
      if (feedbackEl) feedbackEl.textContent = 'Offline sync queue is already empty.';
      return { flushed: 0, remaining: 0 };
    }

    const remaining = [];
    let flushed = 0;
    for (const item of queue) {
      try {
        await requestJson(item.url, {
          method: item.method || 'POST',
          body: item.body
        });
        flushed += 1;
      } catch {
        remaining.push(item);
      }
    }
    writeOfflineQueue(remaining);
    renderQueue();
    if (feedbackEl) {
      feedbackEl.textContent = `Flushed ${flushed} queued mutations; ${remaining.length} remaining.`;
    }
    a11y?.announce?.(`Flushed ${flushed} offline mutations.`, 'polite');
    return { flushed, remaining: remaining.length };
  }

  function ensureDom() {
    if (!panelEl || domBuilt) return;
    domBuilt = true;
    panelEl.textContent = '';

    const header = makeEl('div', 'panel-header');
    const titleWrap = document.createElement('div');
    titleWrap.append(
      makeEl('h1', 'panel-title', 'Offline-First Local State Sync'),
      makeEl(
        'p',
        'panel-subtitle',
        'Export/import SHA-256 + HMAC verified .jarvis-sync.json bundles with timestamp merge. Personal Vault & API keys are strictly excluded.'
      )
    );

    const toolbar = makeEl('div', 'panel-toolbar');
    exportBtnEl = makeEl('button', 'btn btn-primary btn-sm', 'Export .jarvis-sync.json');
    exportBtnEl.type = 'button';
    exportBtnEl.id = 'sync-export-btn';
    flushQueueBtnEl = makeEl('button', 'btn btn-sm', 'Flush Offline Queue');
    flushQueueBtnEl.type = 'button';
    flushQueueBtnEl.id = 'sync-flush-queue-btn';
    toolbar.append(exportBtnEl, flushQueueBtnEl);
    header.append(titleWrap, toolbar);

    feedbackEl = makeEl('div', 'small-note mono');
    feedbackEl.id = 'sync-feedback';

    const statsGrid = makeEl('div', 'grid-3');
    const t1 = makeEl('div', 'metric-tile');
    t1.appendChild(makeEl('div', 'metric-label', 'Sync Revisions'));
    revisionsValueEl = makeEl('div', 'metric-value', '0');
    revisionsValueEl.id = 'sync-revisions-value';
    t1.appendChild(revisionsValueEl);

    const t2 = makeEl('div', 'metric-tile');
    t2.appendChild(makeEl('div', 'metric-label', 'Last Sync'));
    lastSyncValueEl = makeEl('div', 'metric-value', 'Never');
    lastSyncValueEl.id = 'sync-last-sync-value';
    t2.appendChild(lastSyncValueEl);

    const t3 = makeEl('div', 'metric-tile');
    t3.appendChild(makeEl('div', 'metric-label', 'Offline Queue'));
    queueCountValueEl = makeEl('div', 'metric-value', '0');
    queueCountValueEl.id = 'sync-queue-count-value';
    t3.appendChild(queueCountValueEl);
    statsGrid.append(t1, t2, t3);

    const mainGrid = makeEl('div', 'grid-2');

    // Bundle card
    const bundleCard = makeEl('div', 'card stack-sm');
    bundleCard.appendChild(makeEl('h2', 'card-title', 'Sync Bundle (.jarvis-sync.json)'));
    checksumValueEl = makeEl('div', 'small-note mono', 'Latest checksum: none');
    checksumValueEl.id = 'sync-checksum-value';

    const passField = makeEl('label', 'field');
    passField.appendChild(makeEl('span', 'field-label', 'Optional Shared Sync Passphrase (for cross-device HMAC)'));
    passphraseInputEl = document.createElement('input');
    passphraseInputEl.type = 'password';
    passphraseInputEl.id = 'sync-passphrase-input';
    passphraseInputEl.className = 'input input-mono';
    passField.appendChild(passphraseInputEl);

    const fileField = makeEl('label', 'field');
    fileField.appendChild(makeEl('span', 'field-label', 'Load Bundle File'));
    importFileInputEl = document.createElement('input');
    importFileInputEl.type = 'file';
    importFileInputEl.accept = '.json,.jarvis-sync.json';
    importFileInputEl.id = 'sync-file-input';
    importFileInputEl.className = 'input';
    fileField.appendChild(importFileInputEl);

    const bundleField = makeEl('label', 'field');
    bundleField.appendChild(makeEl('span', 'field-label', 'Bundle JSON Payload'));
    bundleTextareaEl = document.createElement('textarea');
    bundleTextareaEl.id = 'sync-bundle-textarea';
    bundleTextareaEl.className = 'textarea textarea-mono';
    bundleTextareaEl.placeholder = 'Export or paste a .jarvis-sync.json bundle here...';
    bundleField.appendChild(bundleTextareaEl);

    const actionRow = makeEl('div', 'row-wrap');
    importBtnEl = makeEl('button', 'btn btn-primary btn-sm', 'Verify & Merge Bundle');
    importBtnEl.type = 'button';
    importBtnEl.id = 'sync-import-btn';
    downloadLinkEl = makeEl('a', 'btn btn-sm', 'Download JSON');
    downloadLinkEl.id = 'sync-download-link';
    downloadLinkEl.setAttribute('download', 'state.jarvis-sync.json');
    downloadLinkEl.setAttribute('hidden', '');
    actionRow.append(importBtnEl, downloadLinkEl);

    bundleCard.append(checksumValueEl, passField, fileField, bundleField, actionRow);

    // Offline queue card
    const queueCard = makeEl('div', 'card stack-sm');
    queueCard.appendChild(makeEl('h2', 'card-title', 'Offline Mutation Queue (jarvis.sync.queue)'));
    queueListEl = makeEl('ul', 'list-stack');
    queueListEl.id = 'sync-queue-list';
    queueCard.appendChild(queueListEl);

    mainGrid.append(bundleCard, queueCard);

    const stack = makeEl('div', 'stack');
    stack.append(statsGrid, mainGrid);
    panelEl.append(header, feedbackEl, stack);

    bindEvents();
  }

  function bindEvents() {
    exportBtnEl?.addEventListener('click', async () => {
      try {
        const passphrase = passphraseInputEl?.value || '';
        const bundle = await callExport(passphrase);
        const text = JSON.stringify(bundle, null, 2);
        if (bundleTextareaEl) bundleTextareaEl.value = text;
        if (downloadLinkEl) {
          downloadLinkEl.href = `data:application/json;charset=utf-8,${encodeURIComponent(text)}`;
          downloadLinkEl.removeAttribute('hidden');
        }
        if (feedbackEl) feedbackEl.textContent = `Exported signed bundle (${bundle.checksum.slice(0, 12)}...).`;
        a11y?.announce?.('Exported verified sync bundle.', 'polite');
        await refresh();
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Export failed: ${err.message}`;
      }
    });

    importFileInputEl?.addEventListener('change', () => {
      const file = importFileInputEl?.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (bundleTextareaEl) bundleTextareaEl.value = String(reader.result || '');
      };
      reader.readAsText(file);
    });

    importBtnEl?.addEventListener('click', async () => {
      try {
        const raw = bundleTextareaEl?.value?.trim() || '';
        if (!raw) throw new Error('Paste or load a sync bundle JSON first');
        const bundle = JSON.parse(raw);
        const passphrase = passphraseInputEl?.value || '';
        const res = await callImport(bundle, passphrase);
        if (feedbackEl) {
          feedbackEl.textContent = `Merged bundle: ${res.imported} imported, ${res.updated} updated, ${res.skipped} skipped.`;
        }
        a11y?.announce?.(`Merged sync bundle: ${res.imported} imported, ${res.updated} updated.`, 'polite');
        await refresh();
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Import failed: ${err.message}`;
        a11y?.announce?.(`Sync import failed: ${err.message}`, 'assertive');
      }
    });

    flushQueueBtnEl?.addEventListener('click', () => {
      void flushOfflineQueue();
    });
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;
    renderQueue();
    try {
      const status = await callStatus();
      if (revisionsValueEl) revisionsValueEl.textContent = String(status.revisionCount || 0);
      if (lastSyncValueEl) lastSyncValueEl.textContent = status.lastSyncAt ? status.lastSyncAt.slice(0, 19).replace('T', ' ') : 'Never';
      if (checksumValueEl) {
        checksumValueEl.textContent = `Latest checksum: ${status.lastBundleChecksum || 'none'}`;
      }
    } catch (err) {
      if (feedbackEl) feedbackEl.textContent = `Sync status unavailable: ${err.message}`;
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
    flushOfflineQueue
  };
}
