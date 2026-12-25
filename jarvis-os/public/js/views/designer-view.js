// Jarvis OS — Designer Workspace View (Zero inline style / SVG safe DOM)
import { api, unwrapList } from '../api.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function parseJsonMaybe(val, fallback) {
  if (val == null) return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch {
      return fallback;
    }
  }
  return val;
}

export function createDesignerView({ a11y }) {
  const selectEl = document.getElementById('designer-artboard-select');
  const presetSelectEl = document.getElementById('designer-preset-select');
  const nameInput = document.getElementById('designer-name-input');
  const presetTitleInput = document.getElementById('designer-preset-title');
  const widthInput = document.getElementById('designer-width-input');
  const heightInput = document.getElementById('designer-height-input');
  const bgInput = document.getElementById('designer-bg-input');
  const stageEl = document.getElementById('designer-svg-stage');
  const countEl = document.getElementById('designer-elements-count');
  const exportKindEl = document.getElementById('designer-export-kind');
  const exportOutputEl = document.getElementById('designer-export-output');

  const presetBtn = document.getElementById('designer-preset-btn');
  const saveBtn = document.getElementById('designer-save-btn');
  const exportSvgBtn = document.getElementById('designer-export-svg-btn');
  const exportCssBtn = document.getElementById('designer-export-css-btn');

  let artboards = [];
  let activeId = null;

  function currentArtboard() {
    return artboards.find((a) => a.id === activeId) || artboards[0] || null;
  }

  function renderSvgPreview(board) {
    if (!stageEl) return;
    stageEl.textContent = '';
    if (!board) return;

    const width = Number(board.width) || 1200;
    const height = Number(board.height) || 720;
    const background = board.background || '#0D1015';
    const elements = parseJsonMaybe(board.elements ?? board.elements_json, []);

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `${board.name || 'Artboard'} SVG preview`);

    const bgRect = document.createElementNS(SVG_NS, 'rect');
    bgRect.setAttribute('x', '0');
    bgRect.setAttribute('y', '0');
    bgRect.setAttribute('width', String(width));
    bgRect.setAttribute('height', String(height));
    bgRect.setAttribute('fill', background);
    svg.appendChild(bgRect);

    for (const el of elements) {
      if (!el || typeof el !== 'object') continue;
      const type = el.type || 'rect';
      if (type === 'rect') {
        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', String(el.x ?? 0));
        rect.setAttribute('y', String(el.y ?? 0));
        rect.setAttribute('width', String(el.width ?? 120));
        rect.setAttribute('height', String(el.height ?? 80));
        rect.setAttribute('rx', String(el.rx ?? 6));
        rect.setAttribute('fill', el.fill || '#141922');
        rect.setAttribute('stroke', el.stroke || 'rgba(255,255,255,0.14)');
        rect.setAttribute('stroke-width', String(el.strokeWidth ?? 1));
        svg.appendChild(rect);
        const labelText = el.text ?? el.label;
        if (labelText) {
          const text = document.createElementNS(SVG_NS, 'text');
          text.setAttribute('x', String((Number(el.x ?? 0)) + 16));
          text.setAttribute('y', String((Number(el.y ?? 0)) + 28));
          text.setAttribute('fill', el.color ?? el.textColor ?? '#EEF2F6');
          text.setAttribute('font-size', String(el.fontSize ?? 14));
          text.setAttribute('font-family', 'sans-serif');
          text.textContent = String(labelText);
          svg.appendChild(text);
        }
      } else if (type === 'text') {
        const text = document.createElementNS(SVG_NS, 'text');
        text.setAttribute('x', String(el.x ?? 24));
        text.setAttribute('y', String(el.y ?? 36));
        text.setAttribute('fill', el.color ?? el.fill ?? '#EEF2F6');
        text.setAttribute('font-size', String(el.fontSize ?? 18));
        if (el.fontWeight) {
          text.setAttribute('font-weight', String(el.fontWeight));
        }
        text.setAttribute('font-family', 'sans-serif');
        text.textContent = String(el.text || el.label || '');
        svg.appendChild(text);
      } else if (type === 'circle') {
        const circle = document.createElementNS(SVG_NS, 'circle');
        circle.setAttribute('cx', String(el.cx ?? el.x ?? 60));
        circle.setAttribute('cy', String(el.cy ?? el.y ?? 60));
        circle.setAttribute('r', String(el.r ?? 24));
        circle.setAttribute('fill', el.fill || '#3B82F6');
        svg.appendChild(circle);
      } else if (type === 'line') {
        const line = document.createElementNS(SVG_NS, 'line');
        line.setAttribute('x1', String(el.x1 ?? 0));
        line.setAttribute('y1', String(el.y1 ?? 0));
        line.setAttribute('x2', String(el.x2 ?? width));
        line.setAttribute('y2', String(el.y2 ?? 0));
        line.setAttribute('stroke', el.stroke || 'rgba(255,255,255,0.12)');
        line.setAttribute('stroke-width', String(el.strokeWidth ?? 1));
        svg.appendChild(line);
      }
    }

    stageEl.appendChild(svg);
    if (countEl) {
      countEl.textContent = `${elements.length} elements`;
    }
  }

  function populateForm(board) {
    if (!board) return;
    if (nameInput) nameInput.value = board.name || '';
    if (widthInput) widthInput.value = String(board.width || 1200);
    if (heightInput) heightInput.value = String(board.height || 720);
    if (bgInput) bgInput.value = board.background || '#0D1015';
    renderSvgPreview(board);
  }

  async function refresh() {
    try {
      const data = await api.listArtboards();
      artboards = unwrapList(data, 'artboards');
      if (selectEl) {
        selectEl.textContent = '';
        for (const board of artboards) {
          const opt = document.createElement('option');
          opt.value = board.id;
          opt.textContent = `${board.name} (${board.width}x${board.height})`;
          selectEl.appendChild(opt);
        }
      }
      if (!activeId || !artboards.some((b) => b.id === activeId)) {
        activeId = artboards[0]?.id || null;
      }
      if (selectEl && activeId) selectEl.value = activeId;
      populateForm(currentArtboard());
    } catch (err) {
      if (exportOutputEl) exportOutputEl.textContent = `Artboard load error: ${err.message}`;
    }
  }

  async function save() {
    const board = currentArtboard();
    if (!board) return;
    try {
      const updated = await api.updateArtboard(board.id, {
        name: nameInput?.value || board.name,
        width: Number(widthInput?.value) || board.width,
        height: Number(heightInput?.value) || board.height,
        background: bgInput?.value || board.background,
        tokens: parseJsonMaybe(board.tokens ?? board.tokens_json, {}),
        elements: parseJsonMaybe(board.elements ?? board.elements_json, [])
      });
      const idx = artboards.findIndex((a) => a.id === board.id);
      if (idx >= 0) artboards[idx] = updated;
      populateForm(updated);
      a11y.announce(`Saved artboard ${updated.name || board.id}.`, 'polite');
    } catch (err) {
      if (exportOutputEl) exportOutputEl.textContent = `Save error: ${err.message}`;
      a11y.announce(`Failed to save artboard: ${err.message}`, 'assertive');
    }
  }

  async function generatePreset() {
    const board = currentArtboard();
    if (!board) return;
    try {
      const updated = await api.generatePreset(board.id, {
        preset: presetSelectEl?.value || 'dashboard-cards',
        title: presetTitleInput?.value || 'Jarvis Precision Grid'
      });
      const idx = artboards.findIndex((a) => a.id === board.id);
      if (idx >= 0) artboards[idx] = updated;
      populateForm(updated);
      a11y.announce(`Generated layout preset on ${updated.name || board.id}.`, 'polite');
    } catch (err) {
      if (exportOutputEl) exportOutputEl.textContent = `Preset error: ${err.message}`;
    }
  }

  async function doExport(format) {
    const board = currentArtboard();
    if (!board) return;
    try {
      const out = await api.exportArtboard(board.id, format);
      if (exportKindEl) {
        exportKindEl.textContent = format.toUpperCase();
        exportKindEl.className = 'pill pill-ok';
      }
      if (exportOutputEl) exportOutputEl.textContent = out;
      a11y.announce(`Exported ${format.toUpperCase()} for ${board.name || board.id}.`, 'polite');
    } catch (err) {
      if (exportKindEl) {
        exportKindEl.textContent = 'error';
        exportKindEl.className = 'pill pill-danger';
      }
      if (exportOutputEl) exportOutputEl.textContent = `Export error: ${err.message}`;
    }
  }

  function init() {
    selectEl?.addEventListener('change', () => {
      activeId = selectEl.value;
      populateForm(currentArtboard());
    });
    presetBtn?.addEventListener('click', generatePreset);
    saveBtn?.addEventListener('click', save);
    exportSvgBtn?.addEventListener('click', () => doExport('svg'));
    exportCssBtn?.addEventListener('click', () => doExport('css'));
  }

  return {
    init,
    refresh,
    save,
    runPrimary: generatePreset
  };
}
