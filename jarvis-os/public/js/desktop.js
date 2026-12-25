// Jarvis OS — Desktop Canvas, 9 Shortcut Icons, Wallpaper & Right-Click Context Menu
import { sharedStyleManager } from './style-rules.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const WALLPAPERS = ['bloom', 'aurora', 'grid'];

const DEFAULT_APPS = [
  { id: 'dev', label: 'Dev' },
  { id: 'designer', label: 'Designer' },
  { id: 'office', label: 'Office' },
  { id: 'security', label: 'Security' },
  { id: 'ai', label: 'AI & Training' },
  { id: 'system', label: 'System & Apps' },
  { id: 'multios', label: '4-Split Multi-OS' },
  { id: 'vault', label: 'Privacy Vault' },
  { id: 'companion', label: 'Phone Companion' },
  { id: 'explorer', label: 'File Explorer' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'notepad', label: 'Notepad' },
  { id: 'calculator', label: 'Calculator' },
  { id: 'brave', label: 'Brave Browser' },
  { id: 'tor', label: 'Tor Browser' }
];

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    node.setAttribute(key, String(value));
  }
  return node;
}

function createAppIconSvg(appId) {
  const svg = svgEl('svg', {
    viewBox: '0 0 24 24',
    width: '28',
    height: '28',
    'aria-hidden': 'true'
  });

  switch (appId) {
    case 'dev': {
      svg.append(
        svgEl('polyline', { points: '8 7 3 12 8 17' }),
        svgEl('polyline', { points: '16 7 21 12 16 17' }),
        svgEl('line', { x1: '14', y1: '5', x2: '10', y2: '19' })
      );
      break;
    }
    case 'designer': {
      svg.append(
        svgEl('rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }),
        svgEl('line', { x1: '3', y1: '9', x2: '21', y2: '9' }),
        svgEl('line', { x1: '9', y1: '9', x2: '9', y2: '21' }),
        svgEl('circle', { cx: '15.5', cy: '15.5', r: '2.5' })
      );
      break;
    }
    case 'office': {
      svg.append(
        svgEl('path', { d: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z' }),
        svgEl('polyline', { points: '14 3 14 9 20 9' }),
        svgEl('line', { x1: '8', y1: '13', x2: '16', y2: '13' }),
        svgEl('line', { x1: '8', y1: '17', x2: '14', y2: '17' })
      );
      break;
    }
    case 'security': {
      svg.append(
        svgEl('path', { d: 'M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z' }),
        svgEl('polyline', { points: '9.5 12 11.5 14 15 10' })
      );
      break;
    }
    case 'ai': {
      svg.append(
        svgEl('circle', { cx: '12', cy: '12', r: '3' }),
        svgEl('circle', { cx: '5', cy: '6', r: '1.5' }),
        svgEl('circle', { cx: '19', cy: '6', r: '1.5' }),
        svgEl('circle', { cx: '5', cy: '18', r: '1.5' }),
        svgEl('circle', { cx: '19', cy: '18', r: '1.5' }),
        svgEl('line', { x1: '6.3', y1: '7.1', x2: '9.7', y2: '10' }),
        svgEl('line', { x1: '17.7', y1: '7.1', x2: '14.3', y2: '10' }),
        svgEl('line', { x1: '6.3', y1: '16.9', x2: '9.7', y2: '14' }),
        svgEl('line', { x1: '17.7', y1: '16.9', x2: '14.3', y2: '14' })
      );
      break;
    }
    case 'system': {
      svg.append(
        svgEl('rect', { x: '6', y: '6', width: '12', height: '12', rx: '2' }),
        svgEl('rect', { x: '9.5', y: '9.5', width: '5', height: '5', rx: '0.5' }),
        svgEl('line', { x1: '9', y1: '3', x2: '9', y2: '6' }),
        svgEl('line', { x1: '15', y1: '3', x2: '15', y2: '6' }),
        svgEl('line', { x1: '9', y1: '18', x2: '9', y2: '21' }),
        svgEl('line', { x1: '15', y1: '18', x2: '15', y2: '21' }),
        svgEl('line', { x1: '3', y1: '9', x2: '6', y2: '9' }),
        svgEl('line', { x1: '3', y1: '15', x2: '6', y2: '15' }),
        svgEl('line', { x1: '18', y1: '9', x2: '21', y2: '9' }),
        svgEl('line', { x1: '18', y1: '15', x2: '21', y2: '15' })
      );
      break;
    }
    case 'multios': {
      svg.append(
        svgEl('rect', { x: '3', y: '3', width: '8', height: '8', rx: '1.5' }),
        svgEl('rect', { x: '13', y: '3', width: '8', height: '8', rx: '1.5' }),
        svgEl('rect', { x: '3', y: '13', width: '8', height: '8', rx: '1.5' }),
        svgEl('rect', { x: '13', y: '13', width: '8', height: '8', rx: '1.5' })
      );
      break;
    }
    case 'vault': {
      svg.append(
        svgEl('rect', { x: '5', y: '11', width: '14', height: '10', rx: '2' }),
        svgEl('path', { d: 'M8 11V7a4 4 0 0 1 8 0v4' }),
        svgEl('circle', { cx: '12', cy: '16', r: '1.2' })
      );
      break;
    }
    case 'companion': {
      svg.append(
        svgEl('rect', { x: '7', y: '2.5', width: '10', height: '19', rx: '2' }),
        svgEl('line', { x1: '10.5', y1: '5.5', x2: '13.5', y2: '5.5' }),
        svgEl('circle', { cx: '12', cy: '18', r: '0.9' })
      );
      break;
    }
    case 'explorer': {
      svg.append(
        svgEl('path', { d: 'M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' })
      );
      break;
    }
    case 'terminal': {
      svg.append(
        svgEl('rect', { x: '3', y: '4', width: '18', height: '16', rx: '2' }),
        svgEl('polyline', { points: '7 9 10 12 7 15' }),
        svgEl('line', { x1: '12', y1: '15', x2: '16', y2: '15' })
      );
      break;
    }
    case 'notepad': {
      svg.append(
        svgEl('rect', { x: '5', y: '3', width: '14', height: '18', rx: '2' }),
        svgEl('line', { x1: '8', y1: '8', x2: '16', y2: '8' }),
        svgEl('line', { x1: '8', y1: '12', x2: '16', y2: '12' }),
        svgEl('line', { x1: '8', y1: '16', x2: '13', y2: '16' })
      );
      break;
    }
    case 'calculator': {
      svg.append(
        svgEl('rect', { x: '5', y: '3', width: '14', height: '18', rx: '2' }),
        svgEl('rect', { x: '8', y: '6', width: '8', height: '3' }),
        svgEl('circle', { cx: '9', cy: '13', r: '0.8' }),
        svgEl('circle', { cx: '12', cy: '13', r: '0.8' }),
        svgEl('circle', { cx: '15', cy: '13', r: '0.8' }),
        svgEl('circle', { cx: '9', cy: '17', r: '0.8' }),
        svgEl('circle', { cx: '12', cy: '17', r: '0.8' }),
        svgEl('circle', { cx: '15', cy: '17', r: '0.8' })
      );
      break;
    }
    case 'brave': {
      svg.append(
        svgEl('path', { d: 'M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z' }),
        svgEl('circle', { cx: '12', cy: '11', r: '2.5' })
      );
      break;
    }
    case 'tor': {
      svg.append(
        svgEl('circle', { cx: '12', cy: '12', r: '9' }),
        svgEl('circle', { cx: '12', cy: '12', r: '5.5' }),
        svgEl('circle', { cx: '12', cy: '12', r: '2' })
      );
      break;
    }
    default: {
      svg.append(svgEl('rect', { x: '4', y: '4', width: '16', height: '16', rx: '3' }));
      break;
    }
  }

  return svg;
}

export function createDesktop({
  apps = DEFAULT_APPS,
  iconsGridEl = typeof document !== 'undefined' ? document.getElementById('desktop-icons-grid') : null,
  contextMenuEl = typeof document !== 'undefined' ? document.getElementById('desktop-context-menu') : null,
  canvasEl = typeof document !== 'undefined' ? document.getElementById('main-content') : null,
  styleManager = sharedStyleManager,
  windowManager = null,
  themeRegistry = null,
  commandPalette = null,
  a11y = null,
  onRefreshDesktop = null,
  onNewDevFile = null
} = {}) {
  const appList = Array.isArray(apps) && apps.length > 0 ? apps : DEFAULT_APPS;
  let selectedAppId = null;
  let initialized = false;
  let iconButtons = [];

  function getWorkArea() {
    const W = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
    const taskbar = typeof document !== 'undefined' ? document.getElementById('os-topbar') : null;
    const T = taskbar ? taskbar.getBoundingClientRect().height || 48 : 48;
    const H = Math.max(240, vh - T);
    return { W, H };
  }

  function getCurrentMode() {
    if (themeRegistry && typeof themeRegistry.getWorkspaceMode === 'function') {
      return themeRegistry.getWorkspaceMode();
    }
    if (typeof document !== 'undefined' && document.documentElement?.dataset?.workspaceMode) {
      return document.documentElement.dataset.workspaceMode;
    }
    return 'win11';
  }

  function getModeToggleLabel() {
    return getCurrentMode() === 'hacker' ? 'Switch to Windows 11 Mode' : 'Switch to Hacker Mode';
  }

  function updateContextMenuModeLabel() {
    if (!contextMenuEl) return;
    const btn = contextMenuEl.querySelector('[data-context-action="toggle-mode"]');
    if (!btn) return;
    const labelSpan = btn.querySelector('.context-menu-label');
    if (labelSpan) {
      labelSpan.textContent = getModeToggleLabel();
    } else {
      btn.textContent = getModeToggleLabel();
    }
  }

  function selectIcon(appId, { focus = false } = {}) {
    selectedAppId = appId || null;
    for (const btn of iconButtons) {
      const isSelected = btn.dataset.appId === selectedAppId;
      btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      btn.classList.toggle('is-selected', isSelected);
      if (isSelected && focus) {
        btn.focus();
      }
    }
  }

  function clearSelection() {
    selectIcon(null);
  }

  function launchApp(appId) {
    if (!appId) return;
    selectIcon(appId);
    closeContextMenu();
    if (windowManager && typeof windowManager.openWindow === 'function') {
      windowManager.openWindow(appId);
    }
  }

  function renderIcons() {
    if (!iconsGridEl) return;
    iconsGridEl.textContent = '';
    iconButtons = [];

    for (const app of appList) {
      const appId = String(app.id);
      const label = String(app.label || app.title || app.name || appId);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'desktop-icon';
      btn.setAttribute('role', 'listitem');
      btn.setAttribute('data-app-id', appId);
      btn.setAttribute('data-testid', `desktop-icon-${appId}`);
      btn.setAttribute('aria-selected', 'false');
      btn.setAttribute('aria-label', label);

      const glyph = document.createElement('span');
      glyph.className = 'desktop-icon-glyph';
      glyph.setAttribute('aria-hidden', 'true');
      glyph.appendChild(createAppIconSvg(appId));

      const labelEl = document.createElement('span');
      labelEl.className = 'desktop-icon-label';
      labelEl.textContent = label;

      btn.append(glyph, labelEl);

      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        selectIcon(appId);
      });

      btn.addEventListener('dblclick', (event) => {
        event.stopPropagation();
        launchApp(appId);
      });

      btn.addEventListener('keydown', (event) => {
        const idx = iconButtons.indexOf(btn);
        if (idx === -1) return;

        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          launchApp(appId);
          return;
        }

        let nextIdx = -1;
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
          nextIdx = (idx + 1) % iconButtons.length;
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
          nextIdx = (idx - 1 + iconButtons.length) % iconButtons.length;
        } else if (event.key === 'Home') {
          nextIdx = 0;
        } else if (event.key === 'End') {
          nextIdx = iconButtons.length - 1;
        }

        if (nextIdx >= 0) {
          event.preventDefault();
          const nextBtn = iconButtons[nextIdx];
          if (nextBtn) {
            selectIcon(nextBtn.dataset.appId, { focus: true });
          }
        }
      });

      iconsGridEl.appendChild(btn);
      iconButtons.push(btn);
    }
  }

  async function executeContextAction(action) {
    closeContextMenu();

    switch (action) {
      case 'open-palette': {
        if (commandPalette) {
          if (typeof commandPalette.openModal === 'function') commandPalette.openModal();
          else if (typeof commandPalette.open === 'function') commandPalette.open();
        }
        break;
      }
      case 'refresh': {
        if (typeof onRefreshDesktop === 'function') {
          await onRefreshDesktop();
        }
        a11y?.announce?.('Desktop workspace and status refreshed.', 'polite');
        break;
      }
      case 'new-dev-file': {
        if (typeof onNewDevFile === 'function') {
          await onNewDevFile();
        } else {
          windowManager?.openWindow?.('dev');
          if (typeof document !== 'undefined') {
            window.requestAnimationFrame(() => {
              const input = document.getElementById('dev-new-path');
              if (input) {
                input.focus();
                input.select();
              }
            });
          }
        }
        break;
      }
      case 'snap-4-split': {
        windowManager?.tileFourSplit?.();
        break;
      }
      case 'minimize-all': {
        windowManager?.minimizeAll?.();
        break;
      }
      case 'toggle-mode': {
        if (themeRegistry && typeof themeRegistry.toggleWorkspaceMode === 'function') {
          themeRegistry.toggleWorkspaceMode();
        } else if (typeof document !== 'undefined' && document.documentElement) {
          const next = getCurrentMode() === 'hacker' ? 'win11' : 'hacker';
          document.documentElement.dataset.workspaceMode = next;
        }
        updateContextMenuModeLabel();
        break;
      }
      case 'cycle-wallpaper': {
        cycleWallpaper();
        break;
      }
      case 'open-a11y': {
        if (a11y) {
          if (typeof a11y.openModal === 'function') a11y.openModal();
          else if (typeof a11y.open === 'function') a11y.open();
        }
        break;
      }
      default:
        break;
    }
  }

  function renderContextMenu() {
    if (!contextMenuEl) return;
    contextMenuEl.textContent = '';

    const items = [
      { action: 'open-palette', label: 'Open Command Palette', shortcut: 'Ctrl+K' },
      { action: 'refresh', label: 'Refresh Desktop & Status', shortcut: '' },
      { action: 'new-dev-file', label: 'New File in Dev Workspace', shortcut: '' },
      { divider: true },
      { action: 'snap-4-split', label: 'Tile / 4-Split Windows (2×2)', shortcut: '' },
      { action: 'minimize-all', label: 'Show Desktop (Minimize All)', shortcut: '' },
      { divider: true },
      { action: 'toggle-mode', label: getModeToggleLabel(), shortcut: 'Alt+M' },
      { action: 'cycle-wallpaper', label: 'Next Wallpaper Preset', shortcut: '' },
      { action: 'open-a11y', label: 'Personalize & Accessibility', shortcut: 'F1' }
    ];

    for (const item of items) {
      if (item.divider) {
        const div = document.createElement('div');
        div.className = 'context-menu-divider';
        div.setAttribute('role', 'separator');
        contextMenuEl.appendChild(div);
        continue;
      }

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'context-menu-item';
      btn.setAttribute('role', 'menuitem');
      btn.setAttribute('data-context-action', item.action);

      const labelSpan = document.createElement('span');
      labelSpan.className = 'context-menu-label';
      labelSpan.textContent = item.label;
      btn.appendChild(labelSpan);

      if (item.shortcut) {
        const kbd = document.createElement('kbd');
        kbd.className = 'kbd-chip';
        kbd.textContent = item.shortcut;
        btn.appendChild(kbd);
      }

      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        void executeContextAction(item.action);
      });

      contextMenuEl.appendChild(btn);
    }
  }

  function isContextMenuOpen() {
    return Boolean(contextMenuEl && !contextMenuEl.hasAttribute('hidden'));
  }

  function openContextMenu(x = 16, y = 16) {
    if (!contextMenuEl) return;
    updateContextMenuModeLabel();
    contextMenuEl.removeAttribute('hidden');

    const { W, H } = getWorkArea();
    const rect = contextMenuEl.getBoundingClientRect();
    const menuW = rect.width || 256;
    const menuH = rect.height || 260;

    const maxLeft = Math.max(8, W - menuW - 8);
    const maxTop = Math.max(8, H - menuH - 8);
    const left = Math.max(8, Math.min(maxLeft, Math.round(Number(x) || 8)));
    const top = Math.max(8, Math.min(maxTop, Math.round(Number(y) || 8)));

    styleManager?.setRule('#desktop-context-menu', `left: ${left}px; top: ${top}px;`);

    const firstItem = contextMenuEl.querySelector('.context-menu-item');
    if (firstItem && typeof firstItem.focus === 'function') {
      firstItem.focus();
    }
  }

  function closeContextMenu() {
    if (!contextMenuEl || !isContextMenuOpen()) return;
    contextMenuEl.setAttribute('hidden', '');
    styleManager?.deleteRule('#desktop-context-menu');
  }

  function cycleWallpaper() {
    if (typeof document === 'undefined' || !document.documentElement) return 'bloom';
    const current = document.documentElement.dataset.wallpaper || 'bloom';
    const idx = WALLPAPERS.indexOf(current);
    const next = WALLPAPERS[(idx + 1) % WALLPAPERS.length];
    document.documentElement.dataset.wallpaper = next;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem('jarvis.wallpaper', next);
      }
    } catch {
      // Ignore storage errors
    }
    a11y?.announce?.(`Wallpaper preset changed to ${next}.`, 'polite');
    return next;
  }

  function handleCanvasContextMenu(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (
      target.closest(
        '.os-window, #os-topbar, #start-menu, #quick-settings-flyout, #snap-layout-flyout, #execution-drawer'
      )
    ) {
      return;
    }
    event.preventDefault();
    openContextMenu(event.clientX, event.clientY);
  }

  function handleDocumentPointerDown(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (isContextMenuOpen() && !target.closest('#desktop-context-menu')) {
      closeContextMenu();
    }

    if (
      canvasEl &&
      (target === canvasEl || target === iconsGridEl) &&
      !target.closest('.desktop-icon')
    ) {
      clearSelection();
    }
  }

  function handleDocumentKeyDown(event) {
    if (!isContextMenuOpen()) return;

    if (event.key === 'Escape') {
      if (typeof document !== 'undefined') {
        const paletteOpen = Boolean(document.querySelector('#command-palette-modal:not([hidden])'));
        const a11yOpen = Boolean(document.querySelector('#a11y-modal:not([hidden])'));
        if (paletteOpen || a11yOpen) {
          return;
        }
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      closeContextMenu();
      return;
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = Array.from(contextMenuEl.querySelectorAll('.context-menu-item'));
      if (items.length === 0) return;
      event.preventDefault();
      const idx = items.indexOf(document.activeElement);
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const nextIdx = idx < 0 ? 0 : (idx + delta + items.length) % items.length;
      items[nextIdx]?.focus();
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    try {
      if (typeof window !== 'undefined' && window.localStorage && document.documentElement) {
        const storedWp = window.localStorage.getItem('jarvis.wallpaper');
        if (storedWp && WALLPAPERS.includes(storedWp)) {
          document.documentElement.dataset.wallpaper = storedWp;
        }
      }
    } catch {
      // Ignore storage errors
    }

    renderIcons();
    renderContextMenu();

    canvasEl?.addEventListener('contextmenu', handleCanvasContextMenu);
    if (typeof document !== 'undefined') {
      document.addEventListener('pointerdown', handleDocumentPointerDown);
      document.addEventListener('keydown', handleDocumentKeyDown);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('jarvis:workspace-mode-changed', updateContextMenuModeLabel);
    }
  }

  return {
    init,
    openContextMenu,
    closeContextMenu,
    isContextMenuOpen,
    cycleWallpaper
  };
}
