import crypto from 'node:crypto';

function httpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function snap8(value) {
  return Math.round(Number(value || 0) / 8) * 8;
}

function safeJsonParse(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function sanitizeCssValue(value) {
  return String(value ?? '').replace(/[;{}\r\n]/g, '').trim();
}

function sanitizeTokenName(key) {
  const cleaned = String(key ?? '')
    .trim()
    .replace(/^--+/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return cleaned ? `--${cleaned}` : '--token';
}

function toDto(row) {
  return {
    id: row.id,
    name: row.name,
    width: row.width,
    height: row.height,
    background: row.background,
    tokens: safeJsonParse(row.tokens_json, {}),
    elements: safeJsonParse(row.elements_json, []),
    updatedAt: row.updated_at
  };
}

export function createDesignerModule({ db }) {
  if (!db) {
    throw new Error('db is required');
  }

  function listArtboards() {
    const rows = db.prepare('SELECT * FROM artboards ORDER BY updated_at DESC').all();
    return rows.map(toDto);
  }

  function getArtboard(id) {
    const row = db.prepare('SELECT * FROM artboards WHERE id = ?').get(String(id || ''));
    if (!row) {
      throw httpError(404, 'NOT_FOUND', `Artboard not found: ${id}`);
    }
    return toDto(row);
  }

  function createArtboard(input = {}) {
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : 'Untitled Artboard';
    const width = Number(input.width ?? 1200);
    const height = Number(input.height ?? 720);
    if (!Number.isFinite(width) || width < 64 || width > 8192 || !Number.isFinite(height) || height < 64 || height > 8192) {
      throw httpError(400, 'VALIDATION_ERROR', 'Artboard width and height must be between 64 and 8192');
    }
    const background = typeof input.background === 'string' && input.background.trim() ? input.background.trim() : '#0D1015';
    const defaultTokens = {
      'bg-canvas': background,
      'bg-surface': '#141922',
      'bg-elevated': '#1B222E',
      'border-hairline': '#2A3342',
      'text-primary': '#EEF2F6',
      'text-secondary': '#9AA5B4',
      'accent-primary': '#3B82F6',
      'grid-unit': '8px'
    };
    const tokens = input.tokens && typeof input.tokens === 'object' && !Array.isArray(input.tokens)
      ? { ...defaultTokens, ...input.tokens }
      : defaultTokens;
    const elements = Array.isArray(input.elements) ? input.elements : [];
    const id = typeof input.id === 'string' && input.id.trim()
      ? input.id.trim()
      : `artboard-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO artboards (id, name, width, height, background, tokens_json, elements_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, name, Math.round(width), Math.round(height), background, JSON.stringify(tokens), JSON.stringify(elements), now);

    return getArtboard(id);
  }

  function updateArtboard(id, patch = {}) {
    const existing = getArtboard(id);
    const name = typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : existing.name;
    const width = patch.width !== undefined ? Number(patch.width) : existing.width;
    const height = patch.height !== undefined ? Number(patch.height) : existing.height;
    if (!Number.isFinite(width) || width < 64 || width > 8192 || !Number.isFinite(height) || height < 64 || height > 8192) {
      throw httpError(400, 'VALIDATION_ERROR', 'Artboard width and height must be between 64 and 8192');
    }
    const background = typeof patch.background === 'string' && patch.background.trim() ? patch.background.trim() : existing.background;
    const tokens = patch.tokens && typeof patch.tokens === 'object' && !Array.isArray(patch.tokens)
      ? patch.tokens
      : existing.tokens;
    const elements = Array.isArray(patch.elements) ? patch.elements : existing.elements;
    const now = new Date().toISOString();

    db.prepare(`
      UPDATE artboards
      SET name = ?, width = ?, height = ?, background = ?, tokens_json = ?, elements_json = ?, updated_at = ?
      WHERE id = ?
    `).run(name, Math.round(width), Math.round(height), background, JSON.stringify(tokens), JSON.stringify(elements), now, id);

    return getArtboard(id);
  }

  function generateLayoutPreset(id, { preset = 'dashboard-cards', title = 'Jarvis Component' } = {}) {
    const artboard = getArtboard(id);
    const W = artboard.width;
    const H = artboard.height;
    const tokens = artboard.tokens || {};
    const surface = tokens['bg-surface'] || '#141922';
    const elevated = tokens['bg-elevated'] || '#1B222E';
    const border = tokens['border-hairline'] || '#2A3342';
    const textPrimary = tokens['text-primary'] || '#EEF2F6';
    const textSecondary = tokens['text-secondary'] || '#9AA5B4';
    const accent = tokens['accent-primary'] || '#3B82F6';

    const margin = 24;
    const gutter = 16;
    const usableW = Math.max(240, W - margin * 2);
    const colW = (usableW - gutter * 11) / 12;

    const colX = (colIndex) => snap8(margin + colIndex * (colW + gutter));
    const colSpan = (cols) => snap8(cols * colW + (cols - 1) * gutter);

    const elements = [];

    if (preset === 'hero-split') {
      elements.push(
        { id: 'topbar', type: 'rect', x: colX(0), y: snap8(24), width: colSpan(12), height: snap8(56), rx: 8, fill: surface, stroke: border, strokeWidth: 1 },
        { id: 'brand-title', type: 'text', x: colX(0) + 24, y: snap8(56), text: title, fontSize: 18, fontWeight: 600, color: textPrimary },
        { id: 'hero-copy', type: 'rect', x: colX(0), y: snap8(96), width: colSpan(6), height: snap8(Math.max(240, H - 240)), rx: 8, fill: surface, stroke: border, strokeWidth: 1 },
        { id: 'hero-heading', type: 'text', x: colX(0) + 24, y: snap8(152), text: title, fontSize: 28, fontWeight: 700, color: textPrimary },
        { id: 'hero-cta', type: 'rect', x: colX(0) + 24, y: snap8(200), width: snap8(160), height: snap8(40), rx: 8, fill: accent, stroke: 'none', text: 'Launch Workspace', color: '#FFFFFF', fontSize: 14 },
        { id: 'hero-preview', type: 'rect', x: colX(6), y: snap8(96), width: colSpan(6), height: snap8(Math.max(240, H - 240)), rx: 8, fill: elevated, stroke: border, strokeWidth: 1 },
        { id: 'feat-1', type: 'rect', x: colX(0), y: snap8(H - 120), width: colSpan(4), height: snap8(96), rx: 8, fill: surface, stroke: border, strokeWidth: 1, text: 'Zero Telemetry', color: textSecondary, fontSize: 13 },
        { id: 'feat-2', type: 'rect', x: colX(4), y: snap8(H - 120), width: colSpan(4), height: snap8(96), rx: 8, fill: surface, stroke: border, strokeWidth: 1, text: 'Multi-API Router', color: textSecondary, fontSize: 13 },
        { id: 'feat-3', type: 'rect', x: colX(8), y: snap8(H - 120), width: colSpan(4), height: snap8(96), rx: 8, fill: surface, stroke: border, strokeWidth: 1, text: 'Direct Sandbox', color: textSecondary, fontSize: 13 }
      );
    } else if (preset === 'sidebar-workspace') {
      const contentH = snap8(Math.max(240, H - 120));
      elements.push(
        { id: 'sidebar', type: 'rect', x: colX(0), y: snap8(24), width: colSpan(3), height: snap8(H - 48), rx: 8, fill: surface, stroke: border, strokeWidth: 1 },
        { id: 'sidebar-label', type: 'text', x: colX(0) + 16, y: snap8(56), text: title, fontSize: 16, fontWeight: 600, color: textPrimary },
        { id: 'header', type: 'rect', x: colX(3), y: snap8(24), width: colSpan(9), height: snap8(56), rx: 8, fill: surface, stroke: border, strokeWidth: 1 },
        { id: 'main-canvas', type: 'rect', x: colX(3), y: snap8(96), width: colSpan(9), height: contentH, rx: 8, fill: elevated, stroke: border, strokeWidth: 1 },
        { id: 'accent-dot', type: 'circle', cx: colX(3) + 24, cy: snap8(52), r: 6, fill: accent }
      );
    } else {
      // Default: 'dashboard-cards' on 12-col / 8px precision grid
      const headerY = snap8(24);
      const headerH = snap8(56);
      const kpiY = snap8(96);
      const kpiH = snap8(120);
      const bodyY = snap8(232);
      const bodyH = snap8(Math.max(160, H - bodyY - 24));

      elements.push(
        { id: 'header-bar', type: 'rect', x: colX(0), y: headerY, width: colSpan(12), height: headerH, rx: 8, fill: surface, stroke: border, strokeWidth: 1 },
        { id: 'header-accent', type: 'rect', x: colX(0) + 16, y: headerY + 16, width: snap8(24), height: snap8(24), rx: 4, fill: accent },
        { id: 'header-title', type: 'text', x: colX(0) + 56, y: headerY + 34, text: title, fontSize: 18, fontWeight: 600, color: textPrimary },
        { id: 'kpi-1', type: 'rect', x: colX(0), y: kpiY, width: colSpan(4), height: kpiH, rx: 8, fill: surface, stroke: border, strokeWidth: 1, text: 'Throughput', color: textSecondary, fontSize: 13 },
        { id: 'kpi-2', type: 'rect', x: colX(4), y: kpiY, width: colSpan(4), height: kpiH, rx: 8, fill: surface, stroke: border, strokeWidth: 1, text: 'Latency Budget', color: textSecondary, fontSize: 13 },
        { id: 'kpi-3', type: 'rect', x: colX(8), y: kpiY, width: colSpan(4), height: kpiH, rx: 8, fill: surface, stroke: border, strokeWidth: 1, text: 'System Health', color: textSecondary, fontSize: 13 },
        { id: 'main-panel', type: 'rect', x: colX(0), y: bodyY, width: colSpan(8), height: bodyH, rx: 8, fill: elevated, stroke: border, strokeWidth: 1, text: 'Primary Canvas', color: textPrimary, fontSize: 14 },
        { id: 'inspector-panel', type: 'rect', x: colX(8), y: bodyY, width: colSpan(4), height: bodyH, rx: 8, fill: surface, stroke: border, strokeWidth: 1, text: 'Inspector', color: textSecondary, fontSize: 14 }
      );
    }

    return updateArtboard(id, { elements });
  }

  function exportArtboard(id, format = 'svg') {
    const artboard = getArtboard(id);

    if (format === 'css') {
      const lines = [
        ':root {',
        `  --artboard-width: ${Math.round(artboard.width)}px;`,
        `  --artboard-height: ${Math.round(artboard.height)}px;`,
        `  --artboard-background: ${sanitizeCssValue(artboard.background)};`
      ];
      for (const [k, v] of Object.entries(artboard.tokens || {})) {
        const varName = sanitizeTokenName(k);
        const varVal = sanitizeCssValue(v);
        if (varVal !== '') {
          lines.push(`  ${varName}: ${varVal};`);
        }
      }
      lines.push('}');
      return lines.join('\n') + '\n';
    }

    if (format === 'svg') {
      const W = Math.round(artboard.width);
      const H = Math.round(artboard.height);
      const parts = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeXml(artboard.name)}">`,
        `  <rect x="0" y="0" width="${W}" height="${H}" fill="${escapeXml(artboard.background)}" />`
      ];

      for (const el of artboard.elements || []) {
        if (!el || typeof el !== 'object') continue;
        const type = String(el.type || 'rect').toLowerCase();
        const opacityAttr = el.opacity !== undefined ? ` opacity="${escapeXml(el.opacity)}"` : '';

        if (type === 'text') {
          const x = Number(el.x ?? 0);
          const y = Number(el.y ?? 24);
          const fontSize = Number(el.fontSize ?? 14);
          const fontWeight = escapeXml(el.fontWeight ?? 500);
          const fill = escapeXml(el.color || el.fill || '#EEF2F6');
          const content = escapeXml(el.text ?? el.label ?? '');
          parts.push(
            `  <text x="${x}" y="${y}" fill="${fill}" font-family="system-ui, -apple-system, sans-serif" font-size="${fontSize}" font-weight="${fontWeight}"${opacityAttr}>${content}</text>`
          );
        } else if (type === 'circle') {
          const cx = Number(el.cx ?? (Number(el.x ?? 0) + Number(el.width ?? 24) / 2));
          const cy = Number(el.cy ?? (Number(el.y ?? 0) + Number(el.height ?? 24) / 2));
          const r = Number(el.r ?? Math.min(Number(el.width ?? 24), Number(el.height ?? 24)) / 2);
          const fill = escapeXml(el.fill || '#3B82F6');
          const stroke = el.stroke ? ` stroke="${escapeXml(el.stroke)}" stroke-width="${Number(el.strokeWidth ?? 1)}"` : '';
          parts.push(`  <circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"${stroke}${opacityAttr} />`);
        } else if (type === 'line') {
          const x1 = Number(el.x1 ?? el.x ?? 0);
          const y1 = Number(el.y1 ?? el.y ?? 0);
          const x2 = Number(el.x2 ?? (x1 + Number(el.width ?? 100)));
          const y2 = Number(el.y2 ?? y1);
          const stroke = escapeXml(el.stroke || el.fill || '#2A3342');
          const sw = Number(el.strokeWidth ?? 1);
          parts.push(`  <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${sw}"${opacityAttr} />`);
        } else {
          const x = Number(el.x ?? 0);
          const y = Number(el.y ?? 0);
          const w = Math.max(0, Number(el.width ?? 120));
          const h = Math.max(0, Number(el.height ?? 64));
          const rx = Number(el.rx ?? 0);
          const fill = escapeXml(el.fill || '#141922');
          const stroke = el.stroke && el.stroke !== 'none'
            ? ` stroke="${escapeXml(el.stroke)}" stroke-width="${Number(el.strokeWidth ?? 1)}"`
            : '';
          parts.push(`  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}"${stroke}${opacityAttr} />`);
          const label = el.text ?? el.label;
          if (label !== undefined && label !== null && String(label) !== '') {
            const tx = x + 16;
            const ty = y + 28;
            const tFill = escapeXml(el.color || '#EEF2F6');
            const fontSize = Number(el.fontSize ?? 13);
            parts.push(
              `  <text x="${tx}" y="${ty}" fill="${tFill}" font-family="system-ui, -apple-system, sans-serif" font-size="${fontSize}">${escapeXml(label)}</text>`
            );
          }
        }
      }

      parts.push('</svg>');
      return parts.join('\n');
    }

    throw httpError(400, 'VALIDATION_ERROR', `Unsupported export format: ${format}`);
  }

  return {
    listArtboards,
    getArtboard,
    createArtboard,
    updateArtboard,
    generateLayoutPreset,
    exportArtboard
  };
}
