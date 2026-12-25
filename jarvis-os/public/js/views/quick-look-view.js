// Jarvis OS — Quick Look Instant File Preview Modal (#quick-look-modal)
import { requestJson } from '../api.js';
import { trapFocusKeydown } from '../a11y.js';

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

export function createQuickLookModal({ a11y, api: customApi } = {}) {
  const modalEl = typeof document !== 'undefined' ? document.getElementById('quick-look-modal') : null;

  let initialized = false;
  let domBuilt = false;
  let titleEl = null;
  let metaEl = null;
  let closeBtnEl = null;
  let bodyEl = null;
  let lastFocused = null;
  let currentPath = null;

  function fetchQuickLook(relPath) {
    if (customApi && typeof customApi.quickLook === 'function') {
      return customApi.quickLook(relPath);
    }
    return requestJson(`/api/daily/quick-look?path=${encodeURIComponent(relPath)}`);
  }

  function ensureDom() {
    if (!modalEl || domBuilt) return;
    domBuilt = true;

    titleEl = document.getElementById('quick-look-title');
    metaEl = document.getElementById('quick-look-meta');
    closeBtnEl = document.getElementById('quick-look-close-btn');
    bodyEl = document.getElementById('quick-look-body');

    if (!titleEl || !closeBtnEl || !bodyEl) {
      modalEl.textContent = '';
      const dialog = makeEl('div', 'modal-dialog quick-look-dialog');
      const header = makeEl('div', 'modal-header');
      const titleWrap = makeEl('div', 'stack-sm');
      titleEl = makeEl('h2', 'modal-title', 'Quick Look Preview');
      titleEl.id = 'quick-look-title';
      metaEl = makeEl('div', 'small-note mono');
      metaEl.id = 'quick-look-meta';
      titleWrap.append(titleEl, metaEl);

      closeBtnEl = makeEl('button', 'btn btn-sm', 'Esc');
      closeBtnEl.type = 'button';
      closeBtnEl.id = 'quick-look-close-btn';
      closeBtnEl.setAttribute('aria-label', 'Close Quick Look preview');
      header.append(titleWrap, closeBtnEl);

      bodyEl = makeEl('div', 'quick-look-body stack-sm');
      bodyEl.id = 'quick-look-body';

      dialog.append(header, bodyEl);
      modalEl.appendChild(dialog);
    }

    closeBtnEl.addEventListener('click', close);
    modalEl.addEventListener('click', (event) => {
      if (event.target === modalEl) close();
    });
    modalEl.addEventListener('keydown', (event) => {
      trapFocusKeydown(event, modalEl);
    });
  }

  function renderNumberedLines(text) {
    const lines = String(text || '').split(/\r?\n/);
    const container = makeEl('div', 'quick-look-code-wrap');
    const table = makeEl('table', 'data-table quick-look-lines-table');
    const tbody = document.createElement('tbody');
    const maxRender = Math.min(lines.length, 600);
    for (let i = 0; i < maxRender; i++) {
      const tr = document.createElement('tr');
      const ln = makeEl('td', 'mono muted quick-look-line-num', String(i + 1));
      const code = makeEl('td', 'mono quick-look-line-text', lines[i]);
      tr.append(ln, code);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    container.appendChild(table);
    if (lines.length > maxRender) {
      container.appendChild(
        makeEl('p', 'small-note mono', `Showing first ${maxRender} of ${lines.length} lines.`)
      );
    }
    return container;
  }

  function renderMarkdownPreview(content) {
    const wrap = makeEl('div', 'quick-look-markdown stack-sm');
    const lines = String(content || '').split(/\r?\n/);
    let listEl = null;

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      if (!line.trim()) {
        listEl = null;
        continue;
      }
      if (/^#{1,3}\s+/.test(line)) {
        listEl = null;
        const level = line.match(/^(#{1,3})/)[1].length;
        const tag = level === 1 ? 'h3' : level === 2 ? 'h4' : 'h5';
        wrap.appendChild(makeEl(tag, 'quick-look-md-heading', line.replace(/^#{1,3}\s+/, '')));
      } else if (/^[-*]\s+/.test(line)) {
        if (!listEl) {
          listEl = makeEl('ul', 'quick-look-md-list');
          wrap.appendChild(listEl);
        }
        listEl.appendChild(makeEl('li', null, line.replace(/^[-*]\s+/, '')));
      } else {
        listEl = null;
        wrap.appendChild(makeEl('p', 'quick-look-md-para', line));
      }
    }
    return wrap;
  }

  function renderPreview(data) {
    if (!bodyEl) return;
    bodyEl.textContent = '';

    if (titleEl) titleEl.textContent = data.name || data.path || 'Quick Look';
    if (metaEl) {
      metaEl.textContent = `${data.path} · ${data.kind} · ${formatBytes(data.size)}`;
    }

    if (data.kind === 'image') {
      if (data.tooLarge || !data.dataUrl) {
        bodyEl.appendChild(
          makeEl('p', 'pill pill-warn', `Image exceeds inline preview limit (${formatBytes(data.size)}).`)
        );
        return;
      }
      const figure = makeEl('div', 'quick-look-image-stage');
      const img = document.createElement('img');
      img.className = 'quick-look-image';
      img.src = data.dataUrl;
      img.alt = data.name || 'Image preview';
      figure.appendChild(img);
      bodyEl.appendChild(figure);
      return;
    }

    if (data.kind === 'csv') {
      const table = makeEl('table', 'data-table');
      const thead = document.createElement('thead');
      const headRow = document.createElement('tr');
      for (const h of data.headers || []) {
        const th = makeEl('th', null, h);
        th.scope = 'col';
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      for (const row of data.rows || []) {
        const tr = document.createElement('tr');
        for (const cell of row) {
          tr.appendChild(makeEl('td', 'mono', cell));
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      bodyEl.appendChild(table);
      return;
    }

    if (data.kind === 'archive') {
      const summary = makeEl('div', 'row-wrap');
      summary.appendChild(makeEl('span', 'pill pill-ok mono', `${data.entryCount || 0} entries`));
      bodyEl.appendChild(summary);

      const table = makeEl('table', 'data-table');
      const thead = document.createElement('thead');
      const htr = document.createElement('tr');
      for (const col of ['Entry', 'Type', 'Size', 'Compressed', 'Method']) {
        const th = makeEl('th', null, col);
        th.scope = 'col';
        htr.appendChild(th);
      }
      thead.appendChild(htr);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      for (const entry of data.entries || []) {
        const tr = document.createElement('tr');
        tr.append(
          makeEl('td', 'mono', entry.name),
          makeEl('td', 'mono', entry.isDirectory ? 'dir' : 'file'),
          makeEl('td', 'mono', formatBytes(entry.size)),
          makeEl('td', 'mono', formatBytes(entry.compressedSize)),
          makeEl('td', 'mono', entry.method || 'store')
        );
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      bodyEl.appendChild(table);
      return;
    }

    if (data.kind === 'markdown') {
      const toggleRow = makeEl('div', 'row-wrap');
      const formattedBtn = makeEl('button', 'btn btn-sm btn-primary', 'Formatted');
      formattedBtn.type = 'button';
      const rawBtn = makeEl('button', 'btn btn-sm', 'Source');
      rawBtn.type = 'button';
      const stage = makeEl('div', 'stack-sm');
      stage.appendChild(renderMarkdownPreview(data.content));

      formattedBtn.addEventListener('click', () => {
        formattedBtn.className = 'btn btn-sm btn-primary';
        rawBtn.className = 'btn btn-sm';
        stage.textContent = '';
        stage.appendChild(renderMarkdownPreview(data.content));
      });
      rawBtn.addEventListener('click', () => {
        rawBtn.className = 'btn btn-sm btn-primary';
        formattedBtn.className = 'btn btn-sm';
        stage.textContent = '';
        stage.appendChild(renderNumberedLines(data.content));
      });
      toggleRow.append(formattedBtn, rawBtn);
      bodyEl.append(toggleRow, stage);
      return;
    }

    if (data.kind === 'json') {
      const badge = makeEl(
        'span',
        data.parsedValid ? 'pill pill-ok mono' : 'pill pill-warn mono',
        data.parsedValid ? 'Valid JSON' : 'Raw JSON'
      );
      bodyEl.append(badge, renderNumberedLines(data.pretty ?? data.content));
      return;
    }

    if (data.kind === 'text') {
      bodyEl.appendChild(renderNumberedLines(data.content));
      return;
    }

    // Audio, PDF, Binary metadata
    const grid = makeEl('div', 'grid-3');
    const tiles = [
      ['Kind', data.kind],
      ['MIME Type', data.mimeType || 'application/octet-stream'],
      ['Size', formatBytes(data.size)]
    ];
    if (data.pageEstimate !== undefined) {
      tiles.push(['Pages (Est.)', String(data.pageEstimate)]);
    }
    if (data.sha256) {
      tiles.push(['SHA-256', data.sha256.slice(0, 16) + '...']);
    }
    for (const [label, val] of tiles) {
      const tile = makeEl('div', 'metric-tile');
      tile.append(makeEl('div', 'metric-label', label), makeEl('div', 'metric-value mono', val));
      grid.appendChild(tile);
    }
    bodyEl.appendChild(grid);

    if (data.hexPreview) {
      bodyEl.appendChild(makeEl('pre', 'terminal-output', `HEX HEAD:\n${data.hexPreview}`));
    }
  }

  function isOpen() {
    return Boolean(modalEl && !modalEl.hasAttribute('hidden'));
  }

  function open() {
    ensureDom();
    if (!modalEl || isOpen()) return;
    lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modalEl.removeAttribute('hidden');
    closeBtnEl?.focus();
    a11y?.announce?.('Quick Look preview opened.', 'polite');
  }

  function close() {
    if (!modalEl || !isOpen()) return;
    modalEl.setAttribute('hidden', '');
    if (lastFocused && typeof lastFocused.focus === 'function') {
      lastFocused.focus();
    }
    lastFocused = null;
    a11y?.announce?.('Quick Look preview closed.', 'polite');
  }

  async function previewPath(relPath) {
    ensureDom();
    currentPath = relPath;
    if (titleEl) titleEl.textContent = `Quick Look: ${relPath}`;
    if (metaEl) metaEl.textContent = 'Loading preview...';
    if (bodyEl) bodyEl.textContent = '';
    open();
    try {
      const data = await fetchQuickLook(relPath);
      if (currentPath !== relPath) return data;
      renderPreview(data);
      return data;
    } catch (err) {
      if (bodyEl) {
        bodyEl.textContent = '';
        bodyEl.appendChild(makeEl('div', 'pill pill-danger', `Preview error: ${err.message}`));
      }
      a11y?.announce?.(`Quick Look failed: ${err.message}`, 'assertive');
      return null;
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;
    ensureDom();
  }

  return {
    init,
    open,
    close,
    isOpen,
    previewPath
  };
}
