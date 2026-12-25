import { api as defaultApi, requestJson } from '../api.js';

export const APP_META = {
  id: 'archive',
  label: 'Archive',
  title: 'Archive & Zip Manager',
  defaultRect: { width: 820, height: 580 },
  keywords: ['archive', 'zip', 'compress', 'extract', 'unzip']
};

export function createArchiveView({ a11y, api = defaultApi } = {}) {
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-archive') : null;
  let initialized = false;
  let domBuilt = false;

  let refreshBtnEl = null;
  let statusEl = null;
  let compressFormEl = null;
  let pathsInputEl = null;
  let outputInputEl = null;
  let inspectFormEl = null;
  let archivePathInputEl = null;
  let destDirInputEl = null;
  let extractBtnEl = null;
  let entriesBodyEl = null;
  let workspaceZipSelectEl = null;

  function fetchDevFiles() {
    if (typeof api?.listDevFiles === 'function') return api.listDevFiles();
    return requestJson('/api/dev/files');
  }

  function fetchArchiveList(relPath) {
    if (typeof api?.listArchive === 'function') return api.listArchive(relPath);
    return requestJson(`/api/daily/archive/list?path=${encodeURIComponent(relPath)}`);
  }

  function postCompress(body) {
    if (typeof api?.compressArchive === 'function') return api.compressArchive(body);
    return requestJson('/api/daily/archive/compress', { method: 'POST', body });
  }

  function postExtract(body) {
    if (typeof api?.extractArchive === 'function') return api.extractArchive(body);
    return requestJson('/api/daily/archive/extract', { method: 'POST', body });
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
      makeEl('h1', 'panel-title', 'Archive & Zip Manager'),
      makeEl('p', 'panel-subtitle', 'Pure-Node ZIP compression, inspection, and Zip-Slip/Zip-Bomb-safe extraction inside workspace.')
    );
    const toolbar = makeEl('div', 'panel-toolbar');
    refreshBtnEl = makeEl('button', 'btn btn-sm', 'Refresh Archives');
    refreshBtnEl.type = 'button';
    refreshBtnEl.id = 'archive-refresh-btn';
    toolbar.appendChild(refreshBtnEl);
    header.append(titleWrap, toolbar);

    statusEl = makeEl('div', 'small-note mono', 'Ready. Max 500 entries and 50 MB uncompressed per archive.');
    statusEl.id = 'archive-status';

    const topGrid = makeEl('div', 'grid-2');

    // Card 1: Compress
    const compressCard = makeEl('div', 'card stack-sm');
    compressCard.appendChild(makeEl('h2', 'card-title', 'Create .zip Archive'));
    compressFormEl = makeEl('form', 'stack-sm');
    compressFormEl.id = 'archive-compress-form';

    const pathsField = makeEl('label', 'field');
    pathsField.appendChild(makeEl('span', 'field-label', 'Workspace Paths (comma-separated)'));
    pathsInputEl = document.createElement('input');
    pathsInputEl.type = 'text';
    pathsInputEl.id = 'archive-paths-input';
    pathsInputEl.className = 'input input-mono';
    pathsInputEl.placeholder = 'hello-jarvis.mjs, hello-jarvis.test.mjs';
    pathsField.appendChild(pathsInputEl);

    const outField = makeEl('label', 'field');
    outField.appendChild(makeEl('span', 'field-label', 'Output Archive Path'));
    outputInputEl = document.createElement('input');
    outputInputEl.type = 'text';
    outputInputEl.id = 'archive-output-input';
    outputInputEl.className = 'input input-mono';
    outputInputEl.placeholder = 'archives/bundle.zip';
    outField.appendChild(outputInputEl);

    const compressBtn = makeEl('button', 'btn btn-primary btn-sm', 'Compress to ZIP');
    compressBtn.type = 'submit';
    compressBtn.id = 'archive-compress-btn';

    compressFormEl.append(pathsField, outField, compressBtn);
    compressCard.appendChild(compressFormEl);

    // Card 2: Inspect & Extract
    const extractCard = makeEl('div', 'card stack-sm');
    extractCard.appendChild(makeEl('h2', 'card-title', 'Inspect & Extract .zip'));
    inspectFormEl = makeEl('form', 'stack-sm');
    inspectFormEl.id = 'archive-inspect-form';

    const selectField = makeEl('label', 'field');
    selectField.appendChild(makeEl('span', 'field-label', 'Workspace .zip Files'));
    workspaceZipSelectEl = document.createElement('select');
    workspaceZipSelectEl.id = 'archive-zip-select';
    workspaceZipSelectEl.className = 'select input-mono';
    selectField.appendChild(workspaceZipSelectEl);

    const archField = makeEl('label', 'field');
    archField.appendChild(makeEl('span', 'field-label', 'Archive Path'));
    archivePathInputEl = document.createElement('input');
    archivePathInputEl.type = 'text';
    archivePathInputEl.id = 'archive-path-input';
    archivePathInputEl.className = 'input input-mono';
    archivePathInputEl.placeholder = 'archives/bundle.zip';
    archField.appendChild(archivePathInputEl);

    const destField = makeEl('label', 'field');
    destField.appendChild(makeEl('span', 'field-label', 'Extract Destination Directory'));
    destDirInputEl = document.createElement('input');
    destDirInputEl.type = 'text';
    destDirInputEl.id = 'archive-dest-input';
    destDirInputEl.className = 'input input-mono';
    destDirInputEl.value = 'extracted';
    destField.appendChild(destDirInputEl);

    const btnRow = makeEl('div', 'row-wrap');
    const inspectBtn = makeEl('button', 'btn btn-sm', 'Inspect Entries');
    inspectBtn.type = 'submit';
    inspectBtn.id = 'archive-inspect-btn';

    extractBtnEl = makeEl('button', 'btn btn-primary btn-sm', 'Extract ZIP');
    extractBtnEl.type = 'button';
    extractBtnEl.id = 'archive-extract-btn';

    btnRow.append(inspectBtn, extractBtnEl);
    inspectFormEl.append(selectField, archField, destField, btnRow);
    extractCard.appendChild(inspectFormEl);

    topGrid.append(compressCard, extractCard);

    // Entries Table
    const tableCard = makeEl('div', 'card stack-sm');
    tableCard.appendChild(makeEl('h2', 'card-title', 'Archive Entries'));
    const table = makeEl('table', 'data-table');
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const col of ['Entry', 'Type', 'Method', 'Size', 'Compressed']) {
      headRow.appendChild(makeEl('th', null, col));
    }
    thead.appendChild(headRow);
    entriesBodyEl = document.createElement('tbody');
    entriesBodyEl.id = 'archive-entries-body';
    table.append(thead, entriesBodyEl);
    tableCard.appendChild(table);

    panelEl.append(header, statusEl, topGrid, tableCard);
    renderEntries([]);
    bindEvents();
  }

  function renderEntries(entries = []) {
    if (!entriesBodyEl) return;
    entriesBodyEl.textContent = '';
    if (entries.length === 0) {
      const tr = document.createElement('tr');
      const td = makeEl('td', 'muted', 'Inspect a .zip archive to view entries.');
      td.colSpan = 5;
      tr.appendChild(td);
      entriesBodyEl.appendChild(tr);
      return;
    }

    for (const entry of entries) {
      const tr = document.createElement('tr');
      tr.append(
        makeEl('td', 'mono', entry.name),
        makeEl('td', 'mono', entry.isDirectory ? 'dir' : 'file'),
        makeEl('td', 'mono', entry.method || 'store'),
        makeEl('td', 'mono', `${entry.size} B`),
        makeEl('td', 'mono', `${entry.compressedSize} B`)
      );
      entriesBodyEl.appendChild(tr);
    }
  }

  function bindEvents() {
    refreshBtnEl?.addEventListener('click', () => void refresh());

    workspaceZipSelectEl?.addEventListener('change', () => {
      if (workspaceZipSelectEl.value && archivePathInputEl) {
        archivePathInputEl.value = workspaceZipSelectEl.value;
      }
    });

    compressFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const rawPaths = pathsInputEl?.value || '';
      const paths = rawPaths.split(',').map((s) => s.trim()).filter(Boolean);
      const outputPath = outputInputEl?.value?.trim();
      if (paths.length === 0 || !outputPath) return;
      try {
        const res = await postCompress({ paths, outputPath });
        if (archivePathInputEl) archivePathInputEl.value = res.outputPath;
        if (statusEl) {
          statusEl.textContent = `Compressed ${res.entryCount} entries into ${res.outputPath} (${res.compressedBytes} bytes).`;
        }
        a11y?.announce?.(`Created archive ${res.outputPath}.`, 'polite');
        await refresh();
        const inspected = await fetchArchiveList(res.outputPath);
        renderEntries(inspected.entries || []);
      } catch (err) {
        if (statusEl) statusEl.textContent = `Compress failed: ${err.message}`;
        a11y?.announce?.(`Compress failed: ${err.message}`, 'assertive');
      }
    });

    inspectFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const archivePath = archivePathInputEl?.value?.trim();
      if (!archivePath) return;
      try {
        const res = await fetchArchiveList(archivePath);
        renderEntries(Array.isArray(res.entries) ? res.entries : []);
        if (statusEl) statusEl.textContent = `Inspected ${res.path}: ${(res.entries || []).length} entries.`;
      } catch (err) {
        if (statusEl) statusEl.textContent = `Inspect failed: ${err.message}`;
        a11y?.announce?.(`Archive inspect failed: ${err.message}`, 'assertive');
      }
    });

    extractBtnEl?.addEventListener('click', async () => {
      const archivePath = archivePathInputEl?.value?.trim();
      const destDir = destDirInputEl?.value?.trim() || '.';
      if (!archivePath) return;
      try {
        const res = await postExtract({ archivePath, destDir });
        if (statusEl) {
          statusEl.textContent = `Extracted ${(res.extractedFiles || []).length} files into ${res.destDir}.`;
        }
        a11y?.announce?.(`Extracted archive to ${res.destDir}.`, 'polite');
        await refresh();
      } catch (err) {
        if (statusEl) statusEl.textContent = `Extract failed: ${err.message}`;
        a11y?.announce?.(`Extract failed: ${err.message}`, 'assertive');
      }
    });
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;
    try {
      const data = await fetchDevFiles();
      const files = Array.isArray(data?.files) ? data.files : [];
      const zips = files.filter((f) => f.type === 'file' && String(f.path || '').toLowerCase().endsWith('.zip'));
      if (workspaceZipSelectEl) {
        const prev = workspaceZipSelectEl.value;
        workspaceZipSelectEl.textContent = '';
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = zips.length > 0 ? 'Select a .zip file...' : 'No .zip archives in workspace';
        workspaceZipSelectEl.appendChild(placeholder);
        for (const z of zips) {
          const opt = document.createElement('option');
          opt.value = z.path;
          opt.textContent = z.path;
          workspaceZipSelectEl.appendChild(opt);
        }
        if (prev && zips.some((z) => z.path === prev)) {
          workspaceZipSelectEl.value = prev;
        }
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = `Archive view error: ${err.message}`;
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
