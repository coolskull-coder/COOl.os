import { api as defaultApi, requestJson } from '../api.js';

export const APP_META = {
  id: 'clipboard',
  label: 'Clipboard',
  title: 'Clipboard History',
  defaultRect: { width: 760, height: 560 },
  keywords: ['clipboard', 'copy', 'paste', 'history', 'ring', 'pin']
};

let globalCopyListenerInstalled = false;

function isSensitiveCopyTarget(target) {
  const el = target && typeof target.closest === 'function'
    ? target
    : (typeof document !== 'undefined' ? document.activeElement : null);
  if (!el || typeof el.closest !== 'function') return false;
  if (el.closest('#window-secrets-vault') || el.closest('#window-vault')) {
    return true;
  }
  if (el.matches?.('input[type="password"]') || el.closest('[data-sensitive="true"]')) {
    return true;
  }
  return false;
}

function extractSelectedCopyText(target) {
  const active = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
    ? target
    : (typeof document !== 'undefined' ? document.activeElement : null);
  if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
    if (String(active.type || '').toLowerCase() === 'password') return '';
    const start = Number(active.selectionStart ?? 0);
    const end = Number(active.selectionEnd ?? 0);
    if (end > start && typeof active.value === 'string') {
      return active.value.slice(start, end);
    }
  }
  if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
    return String(window.getSelection()?.toString() || '');
  }
  return '';
}

function detectSourceApp(target) {
  const el = target && typeof target.closest === 'function'
    ? target
    : (typeof document !== 'undefined' ? document.activeElement : null);
  const win = el?.closest?.('[data-window-id]');
  return win?.getAttribute?.('data-window-id') || 'desktop';
}

export function installGlobalClipboardCapture({ api = defaultApi, onCaptured } = {}) {
  if (typeof document === 'undefined' || globalCopyListenerInstalled) return () => {};
  globalCopyListenerInstalled = true;

  const handler = async (event) => {
    try {
      if (isSensitiveCopyTarget(event.target)) return;
      const sourceApp = detectSourceApp(event.target);
      if (sourceApp === 'secrets-vault' || sourceApp === 'vault') return;

      const text = extractSelectedCopyText(event.target);
      if (!text || !text.trim()) return;

      const res = typeof api?.addClipboardItem === 'function'
        ? await api.addClipboardItem({ content: text, kind: 'text', sourceApp })
        : await requestJson('/api/daily/clipboard', {
            method: 'POST',
            body: { content: text, kind: 'text', sourceApp }
          });
      onCaptured?.(res?.item || res);
    } catch {
      // Silently ignore policy rejections (403) or transient failures on passive copy
    }
  };

  document.addEventListener('copy', handler);
  return () => {
    document.removeEventListener('copy', handler);
    globalCopyListenerInstalled = false;
  };
}

export function createClipboardView({ a11y, api = defaultApi } = {}) {
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-clipboard') : null;
  let initialized = false;
  let domBuilt = false;

  let searchInputEl = null;
  let refreshBtnEl = null;
  let clearBtnEl = null;
  let addFormEl = null;
  let addContentEl = null;
  let addKindEl = null;
  let listEl = null;
  let statusEl = null;
  let countPillEl = null;

  function fetchItems(q = '') {
    if (typeof api?.listClipboard === 'function') {
      return api.listClipboard(q);
    }
    const qs = q ? `?q=${encodeURIComponent(q)}` : '';
    return requestJson(`/api/daily/clipboard${qs}`);
  }

  function postItem(body) {
    if (typeof api?.addClipboardItem === 'function') {
      return api.addClipboardItem(body);
    }
    return requestJson('/api/daily/clipboard', { method: 'POST', body });
  }

  function patchPin(id, pinned) {
    if (typeof api?.pinClipboardItem === 'function') {
      return api.pinClipboardItem(id, pinned);
    }
    return requestJson(`/api/daily/clipboard/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { pinned }
    });
  }

  function removeItem(id) {
    if (typeof api?.deleteClipboardItem === 'function') {
      return api.deleteClipboardItem(id);
    }
    return requestJson(`/api/daily/clipboard/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  function clearUnpinnedItems() {
    if (typeof api?.clearClipboard === 'function') {
      return api.clearClipboard();
    }
    return requestJson('/api/daily/clipboard/clear', { method: 'POST', body: {} });
  }

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function ensureDom() {
    if (!panelEl || domBuilt) return;
    domBuilt = true;
    panelEl.textContent = '';

    const header = makeEl('div', 'panel-header');
    const titleWrap = document.createElement('div');
    titleWrap.append(
      makeEl('h1', 'panel-title', 'Clipboard History'),
      makeEl('p', 'panel-subtitle', 'Searchable 100-item ring with pinning and automatic Vault/payment exclusion.')
    );

    const toolbar = makeEl('div', 'panel-toolbar');
    countPillEl = makeEl('span', 'pill mono', '0 items');
    countPillEl.id = 'clipboard-count-pill';

    refreshBtnEl = makeEl('button', 'btn btn-sm', 'Refresh');
    refreshBtnEl.type = 'button';
    refreshBtnEl.id = 'clipboard-refresh-btn';

    clearBtnEl = makeEl('button', 'btn btn-danger btn-sm', 'Clear Unpinned');
    clearBtnEl.type = 'button';
    clearBtnEl.id = 'clipboard-clear-btn';

    toolbar.append(countPillEl, refreshBtnEl, clearBtnEl);
    header.append(titleWrap, toolbar);

    statusEl = makeEl('div', 'small-note mono', 'Ready. Sensitive payment/personal items and Vault copies are blocked.');
    statusEl.id = 'clipboard-status';

    const grid = makeEl('div', 'grid-sidebar');

    const addCard = makeEl('div', 'card stack-sm');
    addCard.appendChild(makeEl('h2', 'card-title', 'Save Snippet'));

    addFormEl = makeEl('form', 'stack-sm');
    addFormEl.id = 'clipboard-add-form';

    const contentField = makeEl('label', 'field');
    contentField.appendChild(makeEl('span', 'field-label', 'Text / Code Content'));
    addContentEl = document.createElement('textarea');
    addContentEl.id = 'clipboard-add-content';
    addContentEl.className = 'textarea textarea-mono';
    addContentEl.placeholder = 'Paste or type snippet to store in clipboard ring...';
    contentField.appendChild(addContentEl);

    const kindField = makeEl('label', 'field');
    kindField.appendChild(makeEl('span', 'field-label', 'Kind'));
    addKindEl = document.createElement('select');
    addKindEl.id = 'clipboard-add-kind';
    addKindEl.className = 'select';
    for (const k of ['text', 'code', 'url', 'snippet', 'json']) {
      const opt = document.createElement('option');
      opt.value = k;
      opt.textContent = k;
      addKindEl.appendChild(opt);
    }
    kindField.appendChild(addKindEl);

    const saveBtn = makeEl('button', 'btn btn-primary btn-sm', 'Add to Clipboard');
    saveBtn.type = 'submit';
    saveBtn.id = 'clipboard-add-submit';
    addFormEl.append(contentField, kindField, saveBtn);
    addCard.appendChild(addFormEl);

    const listCard = makeEl('div', 'card stack-sm');
    const listHeader = makeEl('div', 'card-header');
    listHeader.appendChild(makeEl('h2', 'card-title', 'Clipboard Ring'));
    searchInputEl = document.createElement('input');
    searchInputEl.type = 'search';
    searchInputEl.id = 'clipboard-search-input';
    searchInputEl.className = 'input input-sm';
    searchInputEl.placeholder = 'Search clipboard...';
    searchInputEl.setAttribute('aria-label', 'Search clipboard history');
    listHeader.appendChild(searchInputEl);

    listEl = makeEl('ul', 'list-stack');
    listEl.id = 'clipboard-list';
    listEl.setAttribute('aria-label', 'Clipboard history items');
    listCard.append(listHeader, listEl);

    grid.append(addCard, listCard);
    panelEl.append(header, statusEl, grid);
    bindEvents();
  }

  function renderItems(items = []) {
    if (countPillEl) {
      countPillEl.textContent = `${items.length} item${items.length === 1 ? '' : 's'}`;
    }
    if (!listEl) return;
    listEl.textContent = '';

    if (items.length === 0) {
      listEl.appendChild(makeEl('li', 'timeline-item', 'Clipboard history is empty.'));
      return;
    }

    for (const item of items) {
      const li = makeEl('li', 'timeline-item stack-sm');
      const top = makeEl('div', 'timeline-item-header');
      const badges = makeEl('div', 'row-wrap');
      badges.append(
        makeEl('span', 'pill mono', item.kind || 'text'),
        makeEl('span', 'pill mono', item.sourceApp || 'desktop')
      );
      if (item.pinned) {
        badges.appendChild(makeEl('span', 'pill pill-ok', 'Pinned'));
      }
      const actions = makeEl('div', 'row-wrap');

      const copyBtn = makeEl('button', 'btn btn-sm', 'Copy');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', async () => {
        try {
          if (navigator?.clipboard?.writeText) {
            await navigator.clipboard.writeText(item.content);
          }
          if (statusEl) statusEl.textContent = `Copied item ${item.id} to clipboard.`;
          a11y?.announce?.('Copied clipboard item.', 'polite');
        } catch {
          if (statusEl) statusEl.textContent = `Selected item ${item.id}.`;
        }
      });

      const pinBtn = makeEl('button', 'btn btn-sm', item.pinned ? 'Unpin' : 'Pin');
      pinBtn.type = 'button';
      pinBtn.addEventListener('click', async () => {
        try {
          await patchPin(item.id, !item.pinned);
          await refresh();
        } catch (err) {
          if (statusEl) statusEl.textContent = `Pin update failed: ${err.message}`;
        }
      });

      const delBtn = makeEl('button', 'btn btn-danger btn-sm', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        try {
          await removeItem(item.id);
          await refresh();
        } catch (err) {
          if (statusEl) statusEl.textContent = `Delete failed: ${err.message}`;
        }
      });

      actions.append(copyBtn, pinBtn, delBtn);
      top.append(badges, actions);

      const body = makeEl('div', 'timeline-detail', item.content);
      li.append(top, body);
      listEl.appendChild(li);
    }
  }

  function bindEvents() {
    refreshBtnEl?.addEventListener('click', () => void refresh());
    searchInputEl?.addEventListener('input', () => void refresh());

    clearBtnEl?.addEventListener('click', async () => {
      try {
        const res = await clearUnpinnedItems();
        if (statusEl) statusEl.textContent = `Cleared ${res.clearedCount ?? 0} unpinned items.`;
        a11y?.announce?.(`Cleared ${res.clearedCount ?? 0} unpinned clipboard items.`, 'polite');
        await refresh();
      } catch (err) {
        if (statusEl) statusEl.textContent = `Clear failed: ${err.message}`;
      }
    });

    addFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const content = addContentEl?.value || '';
      if (!content.trim()) return;
      try {
        await postItem({
          content,
          kind: addKindEl?.value || 'text',
          sourceApp: 'clipboard'
        });
        addContentEl.value = '';
        if (statusEl) statusEl.textContent = 'Added snippet to clipboard ring.';
        a11y?.announce?.('Snippet added to clipboard history.', 'polite');
        await refresh();
      } catch (err) {
        if (statusEl) statusEl.textContent = `Blocked or invalid: ${err.message}`;
        a11y?.announce?.(`Clipboard add blocked: ${err.message}`, 'assertive');
      }
    });
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;
    try {
      const q = searchInputEl?.value?.trim() || '';
      const data = await fetchItems(q);
      renderItems(Array.isArray(data?.items) ? data.items : []);
    } catch (err) {
      if (statusEl) statusEl.textContent = `Clipboard unavailable: ${err.message}`;
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;
    ensureDom();
    installGlobalClipboardCapture({
      api,
      onCaptured: () => {
        if (panelEl && !panelEl.hasAttribute('hidden')) {
          void refresh();
        }
      }
    });
  }

  return {
    init,
    refresh,
    save: refresh,
    runPrimary: refresh
  };
}
