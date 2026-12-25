import { api as defaultApi, requestJson } from '../api.js';

export const APP_META = {
  id: 'capture',
  label: 'Capture',
  title: 'Screen Capture & Annotate',
  defaultRect: { width: 900, height: 640 },
  keywords: ['screenshot', 'capture', 'annotate', 'png', 'canvas', 'draw']
};

const TOOLS = [
  { id: 'pen', label: 'Pen' },
  { id: 'highlighter', label: 'Highlighter' },
  { id: 'rect', label: 'Rectangle' },
  { id: 'arrow', label: 'Arrow' },
  { id: 'text', label: 'Text' }
];

const SWATCHES = [
  { name: 'red', hex: '#ef4444', cls: 'capture-swatch capture-swatch-red' },
  { name: 'amber', hex: '#f59e0b', cls: 'capture-swatch capture-swatch-amber' },
  { name: 'blue', hex: '#3b82f6', cls: 'capture-swatch capture-swatch-blue' },
  { name: 'green', hex: '#10b981', cls: 'capture-swatch capture-swatch-green' },
  { name: 'white', hex: '#f8fafc', cls: 'capture-swatch capture-swatch-white' }
];

export function createCaptureView({ a11y, api = defaultApi } = {}) {
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-capture') : null;
  let initialized = false;
  let domBuilt = false;

  let canvasEl = null;
  let ctx = null;
  let titleInputEl = null;
  let textInputEl = null;
  let snapBtnEl = null;
  let undoBtnEl = null;
  let clearBtnEl = null;
  let saveBtnEl = null;
  let refreshBtnEl = null;
  let statusEl = null;
  let listEl = null;
  let toolBtns = [];
  let swatchBtns = [];

  let activeTool = 'pen';
  let activeColor = SWATCHES[0].hex;
  let drawing = false;
  let startX = 0;
  let startY = 0;
  let previewBaseImage = null;
  const undoStack = [];

  function fetchCaptures() {
    if (typeof api?.listCaptures === 'function') return api.listCaptures();
    return requestJson('/api/daily/captures');
  }

  function postCapture(body) {
    if (typeof api?.saveCapture === 'function') return api.saveCapture(body);
    return requestJson('/api/daily/captures', { method: 'POST', body });
  }

  function removeCapture(id) {
    if (typeof api?.deleteCapture === 'function') return api.deleteCapture(id);
    return requestJson(`/api/daily/captures/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function pushUndoSnapshot() {
    if (!ctx || !canvasEl) return;
    try {
      const snap = ctx.getImageData(0, 0, canvasEl.width, canvasEl.height);
      undoStack.push(snap);
      if (undoStack.length > 20) undoStack.shift();
    } catch {
      // ignore if canvas context unavailable
    }
  }

  function renderDesktopSnapshot() {
    if (!ctx || !canvasEl) return;
    pushUndoSnapshot();
    const w = canvasEl.width;
    const h = canvasEl.height;

    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#0b1020');
    grad.addColorStop(1, '#14213d');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle grid
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 0; y < h; y += 32) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Header badge
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(20, 18, w - 40, 40);
    ctx.strokeStyle = 'rgba(59, 130, 246, 0.5)';
    ctx.strokeRect(20, 18, w - 40, 40);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '600 14px monospace';
    ctx.fillText(`JARVIS OS SNAPSHOT  //  ${new Date().toISOString()}`, 34, 43);

    // Render currently visible OS windows (excluding capture itself if empty)
    const winEls = typeof document !== 'undefined'
      ? Array.from(document.querySelectorAll('.os-window:not([hidden])'))
      : [];
    const viewW = (typeof window !== 'undefined' && window.innerWidth) ? window.innerWidth : 1280;
    const viewH = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 720;

    let renderedCount = 0;
    for (const winEl of winEls) {
      const rect = winEl.getBoundingClientRect?.();
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;
      const sx = Math.max(20, Math.round((rect.left / viewW) * (w - 40) + 20));
      const sy = Math.max(70, Math.round((rect.top / viewH) * (h - 110) + 70));
      const sw = Math.max(120, Math.min(w - sx - 20, Math.round((rect.width / viewW) * (w - 40))));
      const sh = Math.max(70, Math.min(h - sy - 44, Math.round((rect.height / viewH) * (h - 110))));

      ctx.fillStyle = 'rgba(17, 24, 39, 0.92)';
      ctx.fillRect(sx, sy, sw, sh);
      ctx.strokeStyle = winEl.getAttribute('data-focused') === 'true' ? '#3b82f6' : '#475569';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(sx, sy, sw, sh);

      ctx.fillStyle = '#1e293b';
      ctx.fillRect(sx, sy, sw, 24);
      const title = winEl.querySelector('.os-window-title')?.textContent || winEl.getAttribute('data-window-id') || 'Window';
      ctx.fillStyle = '#f8fafc';
      ctx.font = '600 12px sans-serif';
      ctx.fillText(title.slice(0, 32), sx + 10, sy + 16);
      renderedCount += 1;
    }

    if (renderedCount === 0) {
      ctx.fillStyle = 'rgba(30, 41, 59, 0.85)';
      ctx.fillRect(48, 86, w - 96, h - 150);
      ctx.strokeStyle = '#334155';
      ctx.strokeRect(48, 86, w - 96, h - 150);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '14px monospace';
      ctx.fillText('Desktop Canvas Ready — Draw annotations or click Save to Workspace.', 74, 130);
    }

    // Bottom taskbar strip
    ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
    ctx.fillRect(0, h - 32, w, 32);
    ctx.fillStyle = '#3b82f6';
    ctx.fillRect(14, h - 24, 54, 16);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '11px monospace';
    ctx.fillText('JARVIS OS  ·  ZERO TELEMETRY', 82, h - 12);
  }

  function clearCanvas() {
    if (!ctx || !canvasEl) return;
    pushUndoSnapshot();
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);
    if (statusEl) statusEl.textContent = 'Canvas cleared.';
  }

  function undoCanvas() {
    if (!ctx || undoStack.length === 0) return;
    const prev = undoStack.pop();
    ctx.putImageData(prev, 0, 0);
    if (statusEl) statusEl.textContent = 'Undid last annotation.';
  }

  function canvasCoords(event) {
    const rect = canvasEl.getBoundingClientRect();
    const scaleX = rect.width > 0 ? canvasEl.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvasEl.height / rect.height : 1;
    return {
      x: (event.clientX - rect.left) * scaleX,
      y: (event.clientY - rect.top) * scaleY
    };
  }

  function drawArrow(x1, y1, x2, y2) {
    const headLen = 12;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.stroke();
  }

  function setTool(toolId) {
    activeTool = toolId;
    for (const btn of toolBtns) {
      const selected = btn.getAttribute('data-tool') === toolId;
      btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
      btn.classList.toggle('is-active', selected);
    }
  }

  function setColor(hex) {
    activeColor = hex;
    for (const btn of swatchBtns) {
      const selected = btn.getAttribute('data-color') === hex;
      btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
      btn.classList.toggle('is-active', selected);
    }
  }

  function ensureDom() {
    if (!panelEl || domBuilt) return;
    domBuilt = true;
    panelEl.textContent = '';

    const header = makeEl('div', 'panel-header');
    const titleWrap = document.createElement('div');
    titleWrap.append(
      makeEl('h1', 'panel-title', 'Screen Capture & Annotation Studio'),
      makeEl('p', 'panel-subtitle', 'Compose desktop snapshots, annotate on canvas, and save PNGs to workspace/captures/.')
    );

    const toolbar = makeEl('div', 'panel-toolbar');
    snapBtnEl = makeEl('button', 'btn btn-sm', 'Capture Desktop');
    snapBtnEl.type = 'button';
    snapBtnEl.id = 'capture-snap-btn';

    undoBtnEl = makeEl('button', 'btn btn-sm', 'Undo');
    undoBtnEl.type = 'button';
    undoBtnEl.id = 'capture-undo-btn';

    clearBtnEl = makeEl('button', 'btn btn-sm', 'Clear');
    clearBtnEl.type = 'button';
    clearBtnEl.id = 'capture-clear-btn';

    saveBtnEl = makeEl('button', 'btn btn-primary btn-sm', 'Save to Workspace');
    saveBtnEl.type = 'button';
    saveBtnEl.id = 'capture-save-btn';

    refreshBtnEl = makeEl('button', 'btn btn-sm', 'Refresh');
    refreshBtnEl.type = 'button';
    refreshBtnEl.id = 'capture-refresh-btn';

    toolbar.append(snapBtnEl, undoBtnEl, clearBtnEl, saveBtnEl, refreshBtnEl);
    header.append(titleWrap, toolbar);

    statusEl = makeEl('div', 'small-note mono', 'Select a tool and annotate on the canvas.');
    statusEl.id = 'capture-status';

    const mainGrid = makeEl('div', 'grid-sidebar');

    const controlsCard = makeEl('div', 'card stack-sm');
    controlsCard.appendChild(makeEl('h2', 'card-title', 'Annotation Tools'));

    const toolsRow = makeEl('div', 'row-wrap');
    toolsRow.id = 'capture-tools';
    toolBtns = TOOLS.map((t) => {
      const btn = makeEl('button', 'btn btn-sm', t.label);
      btn.type = 'button';
      btn.setAttribute('data-tool', t.id);
      btn.setAttribute('aria-pressed', t.id === activeTool ? 'true' : 'false');
      if (t.id === activeTool) btn.classList.add('is-active');
      toolsRow.appendChild(btn);
      return btn;
    });

    const swatchLabel = makeEl('span', 'field-label', 'Color Swatches');
    const swatchRow = makeEl('div', 'row-wrap');
    swatchRow.id = 'capture-swatches';
    swatchBtns = SWATCHES.map((s) => {
      const btn = makeEl('button', s.cls, '');
      btn.type = 'button';
      btn.setAttribute('data-color', s.hex);
      btn.setAttribute('aria-label', `Color ${s.name}`);
      btn.setAttribute('aria-pressed', s.hex === activeColor ? 'true' : 'false');
      if (s.hex === activeColor) btn.classList.add('is-active');
      swatchRow.appendChild(btn);
      return btn;
    });

    const titleField = makeEl('label', 'field');
    titleField.appendChild(makeEl('span', 'field-label', 'Capture Title'));
    titleInputEl = document.createElement('input');
    titleInputEl.type = 'text';
    titleInputEl.id = 'capture-title-input';
    titleInputEl.className = 'input';
    titleInputEl.placeholder = 'Desktop Annotation';
    titleField.appendChild(titleInputEl);

    const textField = makeEl('label', 'field');
    textField.appendChild(makeEl('span', 'field-label', 'Text Stamp (for Text tool)'));
    textInputEl = document.createElement('input');
    textInputEl.type = 'text';
    textInputEl.id = 'capture-text-input';
    textInputEl.className = 'input';
    textInputEl.value = 'Note';
    textField.appendChild(textInputEl);

    const galleryCard = makeEl('div', 'card stack-sm');
    galleryCard.appendChild(makeEl('h2', 'card-title', 'Saved Captures'));
    listEl = makeEl('ul', 'list-stack');
    listEl.id = 'capture-list';
    listEl.setAttribute('aria-label', 'Saved PNG captures');
    galleryCard.appendChild(listEl);

    controlsCard.append(toolsRow, swatchLabel, swatchRow, titleField, textField);
    const leftCol = makeEl('div', 'stack');
    leftCol.append(controlsCard, galleryCard);

    const canvasCard = makeEl('div', 'card stack-sm');
    canvasCard.appendChild(makeEl('h2', 'card-title', 'Annotation Canvas (800x450 PNG)'));
    canvasEl = document.createElement('canvas');
    canvasEl.id = 'capture-canvas';
    canvasEl.className = 'capture-canvas';
    canvasEl.width = 800;
    canvasEl.height = 450;
    ctx = canvasEl.getContext?.('2d') || null;
    canvasCard.appendChild(canvasEl);

    mainGrid.append(leftCol, canvasCard);
    panelEl.append(header, statusEl, mainGrid);

    bindEvents();
    renderDesktopSnapshot();
  }

  function renderCapturesList(captures = []) {
    if (!listEl) return;
    listEl.textContent = '';
    if (captures.length === 0) {
      listEl.appendChild(makeEl('li', 'timeline-item', 'No saved captures yet.'));
      return;
    }

    for (const cap of captures) {
      const li = makeEl('li', 'timeline-item stack-sm');
      const top = makeEl('div', 'timeline-item-header');
      top.append(
        makeEl('span', 'timeline-title', cap.title || cap.filePath),
        makeEl('span', 'pill mono', `${Math.round((cap.sizeBytes || 0) / 1024)} KB`)
      );
      const pathNote = makeEl('div', 'timeline-detail', cap.filePath);

      const thumb = document.createElement('img');
      thumb.src = cap.imageUrl || `/api/daily/captures/${encodeURIComponent(cap.id)}/image`;
      thumb.alt = cap.title || 'Saved capture';
      thumb.className = 'capture-thumb';

      const actions = makeEl('div', 'row-wrap');
      const delBtn = makeEl('button', 'btn btn-danger btn-sm', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        try {
          await removeCapture(cap.id);
          if (statusEl) statusEl.textContent = `Deleted capture ${cap.id}.`;
          await refresh();
        } catch (err) {
          if (statusEl) statusEl.textContent = `Delete failed: ${err.message}`;
        }
      });
      actions.appendChild(delBtn);

      li.append(top, pathNote, thumb, actions);
      listEl.appendChild(li);
    }
  }

  function bindEvents() {
    for (const btn of toolBtns) {
      btn.addEventListener('click', () => setTool(btn.getAttribute('data-tool') || 'pen'));
    }
    for (const btn of swatchBtns) {
      btn.addEventListener('click', () => setColor(btn.getAttribute('data-color') || SWATCHES[0].hex));
    }

    snapBtnEl?.addEventListener('click', () => {
      renderDesktopSnapshot();
      if (statusEl) statusEl.textContent = 'Desktop snapshot captured onto canvas.';
      a11y?.announce?.('Desktop snapshot captured onto canvas.', 'polite');
    });

    undoBtnEl?.addEventListener('click', undoCanvas);
    clearBtnEl?.addEventListener('click', clearCanvas);
    refreshBtnEl?.addEventListener('click', () => void refresh());

    saveBtnEl?.addEventListener('click', async () => {
      if (!canvasEl) return;
      try {
        const dataUrl = canvasEl.toDataURL('image/png');
        const title = titleInputEl?.value?.trim() || `Capture ${new Date().toLocaleTimeString()}`;
        const res = await postCapture({
          title,
          dataUrl,
          width: canvasEl.width,
          height: canvasEl.height
        });
        const saved = res?.capture || res;
        if (statusEl) statusEl.textContent = `Saved ${saved.filePath || 'capture'} to workspace.`;
        a11y?.announce?.(`Saved capture ${saved.filePath || ''}.`, 'polite');
        await refresh();
      } catch (err) {
        if (statusEl) statusEl.textContent = `Save failed: ${err.message}`;
        a11y?.announce?.(`Capture save failed: ${err.message}`, 'assertive');
      }
    });

    if (canvasEl && ctx) {
      canvasEl.addEventListener('pointerdown', (event) => {
        const pos = canvasCoords(event);
        if (activeTool === 'text') {
          pushUndoSnapshot();
          const label = textInputEl?.value?.trim() || 'Note';
          ctx.fillStyle = activeColor;
          ctx.font = '600 18px sans-serif';
          ctx.fillText(label, pos.x, pos.y);
          return;
        }

        pushUndoSnapshot();
        drawing = true;
        startX = pos.x;
        startY = pos.y;
        previewBaseImage = ctx.getImageData(0, 0, canvasEl.width, canvasEl.height);

        if (activeTool === 'pen' || activeTool === 'highlighter') {
          ctx.beginPath();
          ctx.moveTo(pos.x, pos.y);
        }
      });

      canvasEl.addEventListener('pointermove', (event) => {
        if (!drawing) return;
        const pos = canvasCoords(event);
        ctx.save();
        ctx.strokeStyle = activeColor;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (activeTool === 'pen') {
          ctx.lineWidth = 3;
          ctx.globalAlpha = 1;
          ctx.lineTo(pos.x, pos.y);
          ctx.stroke();
        } else if (activeTool === 'highlighter') {
          ctx.lineWidth = 14;
          ctx.globalAlpha = 0.28;
          ctx.lineTo(pos.x, pos.y);
          ctx.stroke();
        } else if (activeTool === 'rect' && previewBaseImage) {
          ctx.putImageData(previewBaseImage, 0, 0);
          ctx.lineWidth = 3;
          ctx.strokeRect(startX, startY, pos.x - startX, pos.y - startY);
        } else if (activeTool === 'arrow' && previewBaseImage) {
          ctx.putImageData(previewBaseImage, 0, 0);
          ctx.lineWidth = 3;
          drawArrow(startX, startY, pos.x, pos.y);
        }
        ctx.restore();
      });

      const stopDrawing = () => {
        if (!drawing) return;
        drawing = false;
        previewBaseImage = null;
      };
      canvasEl.addEventListener('pointerup', stopDrawing);
      canvasEl.addEventListener('pointerleave', stopDrawing);
    }
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;
    try {
      const data = await fetchCaptures();
      renderCapturesList(Array.isArray(data?.captures) ? data.captures : []);
    } catch (err) {
      if (statusEl) statusEl.textContent = `Captures unavailable: ${err.message}`;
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
    save: () => saveBtnEl?.click(),
    runPrimary: () => snapBtnEl?.click()
  };
}
