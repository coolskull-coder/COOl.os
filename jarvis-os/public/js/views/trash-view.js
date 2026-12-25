import { api as defaultApi, requestJson } from '../api.js';

export const APP_META = {
  id: 'trash',
  label: 'Trash',
  title: 'Trash & Recycle Bin',
  defaultRect: { width: 780, height: 540 },
  keywords: ['trash', 'recycle', 'bin', 'delete', 'restore', 'purge']
};

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function createTrashView({ a11y, api = defaultApi } = {}) {
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-trash') : null;
  let initialized = false;
  let domBuilt = false;

  let countPillEl = null;
  let refreshBtnEl = null;
  let emptyBtnEl = null;
  let moveFormEl = null;
  let movePathEl = null;
  let statusEl = null;
  let listEl = null;

  function fetchTrash() {
    if (typeof api?.listTrash === 'function') return api.listTrash();
    return requestJson('/api/daily/trash');
  }

  function postMoveToTrash(relPath) {
    if (typeof api?.moveToTrash === 'function') return api.moveToTrash(relPath);
    return requestJson('/api/daily/trash/move', { method: 'POST', body: { path: relPath } });
  }

  function postRestore(id, targetPath) {
    if (typeof api?.restoreTrashItem === 'function') return api.restoreTrashItem(id, targetPath);
    return requestJson(`/api/daily/trash/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
      body: targetPath ? { targetPath } : {}
    });
  }

  function deletePurge(id) {
    if (typeof api?.purgeTrashItem === 'function') return api.purgeTrashItem(id);
    return requestJson(`/api/daily/trash/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  function postEmptyTrash() {
    if (typeof api?.emptyTrash === 'function') return api.emptyTrash();
    return requestJson('/api/daily/trash/empty', { method: 'POST', body: {} });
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
      makeEl('h1', 'panel-title', 'Trash / Recycle Bin'),
      makeEl('p', 'panel-subtitle', 'Soft-deleted workspace files and folders with collision-safe restore.')
    );

    const toolbar = makeEl('div', 'panel-toolbar');
    countPillEl = makeEl('span', 'pill mono', '0 items');
    countPillEl.id = 'trash-count-pill';

    refreshBtnEl = makeEl('button', 'btn btn-sm', 'Refresh');
    refreshBtnEl.type = 'button';
    refreshBtnEl.id = 'trash-refresh-btn';

    emptyBtnEl = makeEl('button', 'btn btn-danger btn-sm', 'Empty Trash');
    emptyBtnEl.type = 'button';
    emptyBtnEl.id = 'trash-empty-btn';

    toolbar.append(countPillEl, refreshBtnEl, emptyBtnEl);
    header.append(titleWrap, toolbar);

    statusEl = makeEl('div', 'small-note mono', 'Items moved to Trash can be restored without overwriting existing files.');
    statusEl.id = 'trash-status';

    const grid = makeEl('div', 'grid-sidebar');

    const moveCard = makeEl('div', 'card stack-sm');
    moveCard.appendChild(makeEl('h2', 'card-title', 'Move Workspace Item'));
    moveFormEl = makeEl('form', 'stack-sm');
    moveFormEl.id = 'trash-move-form';

    const pathField = makeEl('label', 'field');
    pathField.appendChild(makeEl('span', 'field-label', 'Relative Workspace Path'));
    movePathEl = document.createElement('input');
    movePathEl.type = 'text';
    movePathEl.id = 'trash-move-input';
    movePathEl.className = 'input input-mono';
    movePathEl.placeholder = 'notes/draft.txt';
    pathField.appendChild(movePathEl);

    const moveBtn = makeEl('button', 'btn btn-primary btn-sm', 'Move to Trash');
    moveBtn.type = 'submit';
    moveBtn.id = 'trash-move-submit';
    moveFormEl.append(pathField, moveBtn);
    moveCard.appendChild(moveFormEl);

    const listCard = makeEl('div', 'card stack-sm');
    listCard.appendChild(makeEl('h2', 'card-title', 'Deleted Items'));
    listEl = makeEl('ul', 'list-stack');
    listEl.id = 'trash-list';
    listEl.setAttribute('aria-label', 'Trashed files and directories');
    listCard.appendChild(listEl);

    grid.append(moveCard, listCard);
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
      listEl.appendChild(makeEl('li', 'timeline-item', 'Trash is empty.'));
      return;
    }

    for (const item of items) {
      const li = makeEl('li', 'timeline-item stack-sm');
      const top = makeEl('div', 'timeline-item-header');
      const meta = makeEl('div', 'row-wrap');
      meta.append(
        makeEl('span', 'timeline-title mono', item.name),
        makeEl('span', 'pill mono', item.itemType),
        makeEl('span', 'pill mono', formatBytes(item.sizeBytes))
      );

      const actions = makeEl('div', 'row-wrap');
      const restoreBtn = makeEl('button', 'btn btn-primary btn-sm', 'Restore');
      restoreBtn.type = 'button';
      restoreBtn.addEventListener('click', async () => {
        try {
          const res = await postRestore(item.id);
          if (statusEl) statusEl.textContent = `Restored to ${res.restoredPath}.`;
          a11y?.announce?.(`Restored ${item.name} to ${res.restoredPath}.`, 'polite');
          await refresh();
        } catch (err) {
          if (statusEl) statusEl.textContent = `Restore failed: ${err.message}`;
        }
      });

      const purgeBtn = makeEl('button', 'btn btn-danger btn-sm', 'Purge');
      purgeBtn.type = 'button';
      purgeBtn.addEventListener('click', async () => {
        try {
          await deletePurge(item.id);
          if (statusEl) statusEl.textContent = `Permanently purged ${item.name}.`;
          a11y?.announce?.(`Purged ${item.name} from trash.`, 'polite');
          await refresh();
        } catch (err) {
          if (statusEl) statusEl.textContent = `Purge failed: ${err.message}`;
        }
      });

      actions.append(restoreBtn, purgeBtn);
      top.append(meta, actions);
      const detail = makeEl('div', 'timeline-detail', `Original: ${item.originalPath} · Deleted: ${item.deletedAt}`);
      li.append(top, detail);
      listEl.appendChild(li);
    }
  }

  function bindEvents() {
    refreshBtnEl?.addEventListener('click', () => void refresh());

    emptyBtnEl?.addEventListener('click', async () => {
      try {
        const res = await postEmptyTrash();
        if (statusEl) statusEl.textContent = `Emptied trash (${res.purgedCount ?? 0} purged).`;
        a11y?.announce?.(`Emptied trash.`, 'polite');
        await refresh();
      } catch (err) {
        if (statusEl) statusEl.textContent = `Empty trash failed: ${err.message}`;
      }
    });

    moveFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const relPath = movePathEl?.value?.trim();
      if (!relPath) return;
      try {
        const res = await postMoveToTrash(relPath);
        movePathEl.value = '';
        if (statusEl) statusEl.textContent = `Moved ${res.item?.originalPath || relPath} to Trash.`;
        a11y?.announce?.(`Moved ${relPath} to Trash.`, 'polite');
        await refresh();
      } catch (err) {
        if (statusEl) statusEl.textContent = `Move failed: ${err.message}`;
        a11y?.announce?.(`Move to trash failed: ${err.message}`, 'assertive');
      }
    });
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;
    try {
      const data = await fetchTrash();
      renderItems(Array.isArray(data?.items) ? data.items : []);
    } catch (err) {
      if (statusEl) statusEl.textContent = `Trash unavailable: ${err.message}`;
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
