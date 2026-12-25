// Jarvis OS — Floating Window Manager & Snap Layouts (CSP-Safe CSSStyleSheet Positioning)
import { sharedStyleManager } from './style-rules.js';

const SNAP_ZONES = new Set([
  'none',
  'left',
  'right',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
  'maximized'
]);

const FOUR_SPLIT_ZONES = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const DEFAULT_FOUR_SPLIT_IDS = ['dev', 'designer', 'office', 'security'];

export function createWindowManager({
  styleManager = sharedStyleManager,
  taskbarEl = null,
  windowLayerEl = null,
  snapPreviewEl = null,
  snapFlyoutEl = null,
  a11y = null,
  onChange = null,
  onFocusChange = null
} = {}) {
  const windows = new Map();
  let zCounter = 100;
  let focusedWindowId = null;
  let activeFlyoutWinId = null;
  let activeWorkspace = 1;
  let initialized = false;

  function resolveTaskbarEl() {
    return taskbarEl || (typeof document !== 'undefined' ? document.getElementById('os-topbar') : null);
  }

  function resolveWindowLayerEl() {
    return windowLayerEl || (typeof document !== 'undefined' ? document.getElementById('window-layer') : null);
  }

  function resolveSnapPreviewEl() {
    return snapPreviewEl || (typeof document !== 'undefined' ? document.getElementById('snap-preview-overlay') : null);
  }

  function resolveSnapFlyoutEl() {
    return snapFlyoutEl || (typeof document !== 'undefined' ? document.getElementById('snap-layout-flyout') : null);
  }

  function getWorkArea() {
    const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 720;
    const tb = resolveTaskbarEl();
    const rawTbH = tb ? tb.getBoundingClientRect().height : 0;
    const T = rawTbH > 0 ? Math.round(rawTbH) : 48;
    const W = Math.max(240, Math.round(winW || 1280));
    const H = Math.max(240, Math.round((winH || 720) - T));
    const MIN_W = Math.min(360, W);
    const MIN_H = Math.min(260, H);
    return { W, T, H, MIN_W, MIN_H };
  }

  function computeSnapRect(zone, workArea = getWorkArea()) {
    const { W, H } = workArea;
    const halfW = Math.floor(W / 2);
    const halfH = Math.floor(H / 2);

    switch (zone) {
      case 'maximized':
        return { x: 0, y: 0, width: W, height: H };
      case 'left':
        return { x: 0, y: 0, width: halfW, height: H };
      case 'right':
        return { x: halfW, y: 0, width: W - halfW, height: H };
      case 'top-left':
        return { x: 0, y: 0, width: halfW, height: halfH };
      case 'top-right':
        return { x: halfW, y: 0, width: W - halfW, height: halfH };
      case 'bottom-left':
        return { x: 0, y: halfH, width: halfW, height: H - halfH };
      case 'bottom-right':
        return { x: halfW, y: halfH, width: W - halfW, height: H - halfH };
      default:
        return null;
    }
  }

  function clampNormalRect(rect, workArea = getWorkArea()) {
    const { W, H, MIN_W, MIN_H } = workArea;
    const width = Math.max(MIN_W, Math.min(W, Math.round(rect.width)));
    const height = Math.max(MIN_H, Math.min(H, Math.round(rect.height)));
    const x = Math.max(0, Math.min(W - width, Math.round(rect.x)));
    const y = Math.max(0, Math.min(H - height, Math.round(rect.y)));
    return { x, y, width, height };
  }

  function computeInitialRect(win, workArea = getWorkArea()) {
    const { W, H, MIN_W, MIN_H } = workArea;
    const def = win.defaultRect || { width: 920, height: 620 };
    const width = Math.min(def.width, Math.max(MIN_W, W - 24));
    const height = Math.min(def.height, Math.max(MIN_H, H - 24));

    let openCount = 0;
    for (const candidate of windows.values()) {
      if (candidate.isOpen && candidate.workspaceIndex === activeWorkspace && candidate.id !== win.id) openCount += 1;
    }
    const step = (openCount % 6) * 28;

    const maxX = Math.max(0, W - width);
    const maxY = Math.max(0, H - height);
    const x = maxX >= 16
      ? Math.max(8, Math.min(maxX - 8, 96 + step))
      : Math.max(0, Math.min(maxX, 96 + step));
    const y = maxY >= 16
      ? Math.max(8, Math.min(maxY - 8, 24 + step))
      : Math.max(0, Math.min(maxY, 24 + step));

    return {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height)
    };
  }

  function buildWindowCss(win) {
    if (!win.rect) return '';
    return `left: ${win.rect.x}px; top: ${win.rect.y}px; width: ${win.rect.width}px; height: ${win.rect.height}px; z-index: ${win.zIndex};`;
  }

  function applyWindowRule(win) {
    if (!win.rect || !styleManager) return;
    const css = buildWindowCss(win);
    if (win._lastCss === css) return;
    win._lastCss = css;
    styleManager.setRule(`#window-${win.id}`, css);
  }

  function syncWindowAttributes(win) {
    if (!win.el) return;
    if (win.isOpen) {
      win.el.removeAttribute('hidden');
      if (win.panelEl) {
        win.panelEl.removeAttribute('hidden');
        win.panelEl.removeAttribute('aria-hidden');
      }
    } else {
      win.el.setAttribute('hidden', '');
      if (win.panelEl) {
        win.panelEl.setAttribute('hidden', '');
        win.panelEl.setAttribute('aria-hidden', 'true');
      }
    }
    const hiddenByWs = Boolean(win.isOpen && (win.workspaceIndex || 1) !== activeWorkspace);
    win.el.dataset.focused = win.isOpen && !win.isMinimized && !hiddenByWs && focusedWindowId === win.id ? 'true' : 'false';
    win.el.dataset.minimized = win.isMinimized ? 'true' : 'false';
    win.el.dataset.maximized = win.isMaximized ? 'true' : 'false';
    win.el.dataset.snap = win.snapZone || 'none';
    win.el.dataset.workspace = String(win.workspaceIndex || 1);
    win.el.dataset.workspaceHidden = hiddenByWs ? 'true' : 'false';
  }

  function getPublicState(win) {
    if (!win) return null;
    const hiddenByWs = Boolean(win.isOpen && (win.workspaceIndex || 1) !== activeWorkspace);
    return {
      id: win.id,
      title: win.title,
      isOpen: win.isOpen,
      isMinimized: win.isMinimized,
      isMaximized: win.isMaximized,
      isFocused: Boolean(win.isOpen && !win.isMinimized && !hiddenByWs && focusedWindowId === win.id),
      snapZone: win.snapZone,
      workspaceIndex: win.workspaceIndex || 1,
      rect: win.rect ? { ...win.rect } : null,
      restoreRect: win.restoreRect ? { ...win.restoreRect } : null,
      zIndex: win.zIndex
    };
  }

  function normalizeZIndices() {
    const ordered = Array.from(windows.values()).sort((a, b) => a.zIndex - b.zIndex);
    let nextZ = 100;
    const batch = [];
    for (const item of ordered) {
      item.zIndex = nextZ++;
      if (item.isOpen && item.rect) {
        const css = buildWindowCss(item);
        item._lastCss = css;
        batch.push([`#window-${item.id}`, css]);
      }
    }
    zCounter = nextZ;
    if (batch.length > 0 && styleManager) {
      styleManager.setRules(batch);
    }
  }

  function allocateZIndex() {
    zCounter += 1;
    if (zCounter > 400) {
      normalizeZIndices();
      zCounter += 1;
    }
    return zCounter;
  }

  function showSnapPreview(zone) {
    const previewEl = resolveSnapPreviewEl();
    if (!previewEl || !zone) return;
    const rect = computeSnapRect(zone);
    if (!rect) return;
    previewEl.removeAttribute('hidden');
    styleManager?.setRule(
      '#snap-preview-overlay',
      `left: ${rect.x}px; top: ${rect.y}px; width: ${rect.width}px; height: ${rect.height}px;`
    );
  }

  function hideSnapPreview() {
    const previewEl = resolveSnapPreviewEl();
    if (!previewEl) return;
    if (!previewEl.hasAttribute('hidden')) {
      previewEl.setAttribute('hidden', '');
    }
    styleManager?.deleteRule('#snap-preview-overlay');
  }

  function isSnapFlyoutOpen() {
    const flyout = resolveSnapFlyoutEl();
    return Boolean(flyout && !flyout.hasAttribute('hidden'));
  }

  function closeSnapFlyout() {
    const flyout = resolveSnapFlyoutEl();
    if (flyout && !flyout.hasAttribute('hidden')) {
      flyout.setAttribute('hidden', '');
      delete flyout.dataset.targetWindow;
    }
    activeFlyoutWinId = null;
    styleManager?.deleteRule('#snap-layout-flyout');
  }

  function openSnapFlyout(winId, anchorBtn) {
    const flyout = resolveSnapFlyoutEl();
    if (!flyout) return;
    if (isSnapFlyoutOpen() && activeFlyoutWinId === winId) {
      closeSnapFlyout();
      return;
    }

    activeFlyoutWinId = winId;
    flyout.dataset.targetWindow = winId;
    flyout.removeAttribute('hidden');

    const { W, H } = getWorkArea();
    const anchorRect = anchorBtn?.getBoundingClientRect?.() || { left: 120, right: 150, bottom: 56 };
    const flyoutRect = flyout.getBoundingClientRect();
    const flyoutW = flyoutRect.width > 0 ? Math.round(flyoutRect.width) : 280;
    const flyoutH = flyoutRect.height > 0 ? Math.round(flyoutRect.height) : 220;

    const left = Math.max(8, Math.min(W - flyoutW - 8, Math.round(anchorRect.right - flyoutW)));
    let top = Math.round(anchorRect.bottom + 6);
    if (top + flyoutH > H - 8) {
      top = Math.max(8, H - flyoutH - 8);
    }

    styleManager?.setRule('#snap-layout-flyout', `left: ${left}px; top: ${top}px;`);
  }

  function detectEdgeSnapZone(clientX, clientY, workArea = getWorkArea()) {
    const { W, H } = workArea;
    if (clientX <= 12) {
      if (clientY <= 20) return 'top-left';
      if (clientY >= H - 20) return 'bottom-left';
      return 'left';
    }
    if (clientX >= W - 12) {
      if (clientY <= 20) return 'top-right';
      if (clientY >= H - 20) return 'bottom-right';
      return 'right';
    }
    if (clientY <= 8) {
      return 'maximized';
    }
    return null;
  }

  function emitChange() {
    onChange?.();
  }

  function focusFallback(excludeId) {
    let topWin = null;
    for (const candidate of windows.values()) {
      if (candidate.id === excludeId) continue;
      if (!candidate.isOpen || candidate.isMinimized) continue;
      if ((candidate.workspaceIndex || 1) !== activeWorkspace) continue;
      if (!topWin || candidate.zIndex > topWin.zIndex) {
        topWin = candidate;
      }
    }
    if (topWin) {
      focusWindow(topWin.id);
    } else {
      focusedWindowId = null;
      onFocusChange?.(null);
      emitChange();
    }
  }

  function focusWindow(id) {
    const win = windows.get(id);
    if (!win || !win.isOpen || win.isMinimized) return false;

    if ((win.workspaceIndex || 1) !== activeWorkspace) {
      switchWorkspace(win.workspaceIndex || 1);
    }

    if (focusedWindowId === id && win.el?.dataset.focused === 'true') {
      return true;
    }

    const prevId = focusedWindowId;
    if (prevId && prevId !== id) {
      const prevWin = windows.get(prevId);
      if (prevWin?.el) {
        prevWin.el.dataset.focused = 'false';
      }
    }

    focusedWindowId = id;
    win.zIndex = allocateZIndex();
    syncWindowAttributes(win);
    applyWindowRule(win);

    onFocusChange?.(id);
    win.onFocus?.(getPublicState(win));
    emitChange();
    return true;
  }

  function openWindow(id, { focus = true, snapZone } = {}) {
    const win = windows.get(id);
    if (!win) return null;

    const wasClosed = !win.isOpen;
    const wasMinimized = win.isMinimized;

    if (wasClosed) {
      win.workspaceIndex = activeWorkspace;
    } else if ((win.workspaceIndex || 1) !== activeWorkspace) {
      switchWorkspace(win.workspaceIndex || 1);
    }

    win.isOpen = true;
    win.isMinimized = false;

    if (!win.rect) {
      win.rect = computeInitialRect(win);
    } else if (win.snapZone === 'none' && !win.isMaximized) {
      win.rect = clampNormalRect(win.rect);
    } else {
      const zone = win.isMaximized ? 'maximized' : win.snapZone;
      win.rect = computeSnapRect(zone) || clampNormalRect(win.rect);
    }

    if (snapZone && SNAP_ZONES.has(snapZone) && snapZone !== 'none') {
      if (win.snapZone === 'none' && !win.isMaximized && win.rect) {
        win.restoreRect = { ...win.rect };
      }
      win.snapZone = snapZone;
      win.isMaximized = snapZone === 'maximized';
      win.rect = computeSnapRect(snapZone);
    }

    syncWindowAttributes(win);
    applyWindowRule(win);

    if (focus) {
      focusWindow(id);
    } else {
      emitChange();
    }

    if (wasClosed || wasMinimized) {
      win.onOpen?.(getPublicState(win));
      if (wasClosed) {
        a11y?.announce?.(`${win.title} window opened.`, 'polite');
      } else if (wasMinimized) {
        a11y?.announce?.(`${win.title} window restored.`, 'polite');
      }
    }

    return getPublicState(win);
  }

  function closeWindow(id) {
    const win = windows.get(id);
    if (!win || !win.isOpen) return false;

    if (activeFlyoutWinId === id) {
      closeSnapFlyout();
    }

    const wasFocused = focusedWindowId === id;
    win.isOpen = false;
    win.isMinimized = false;
    win._lastCss = '';
    syncWindowAttributes(win);
    styleManager?.deleteRule(`#window-${id}`);

    win.onClose?.(getPublicState(win));
    a11y?.announce?.(`${win.title} window closed.`, 'polite');

    if (wasFocused) {
      focusFallback(id);
    } else {
      emitChange();
    }
    return true;
  }

  function minimizeWindow(id) {
    const win = windows.get(id);
    if (!win || !win.isOpen || win.isMinimized) return false;

    if (activeFlyoutWinId === id) {
      closeSnapFlyout();
    }

    const wasFocused = focusedWindowId === id;
    win.isMinimized = true;
    syncWindowAttributes(win);
    a11y?.announce?.(`${win.title} window minimized.`, 'polite');

    if (wasFocused) {
      focusFallback(id);
    } else {
      emitChange();
    }
    return true;
  }

  function restoreWindow(id) {
    const win = windows.get(id);
    if (!win) return null;
    if (!win.isOpen || win.isMinimized) {
      return openWindow(id, { focus: true });
    }
    if (win.isMaximized || win.snapZone !== 'none') {
      const workArea = getWorkArea();
      const restored = win.restoreRect ? clampNormalRect(win.restoreRect, workArea) : computeInitialRect(win, workArea);
      win.isMaximized = false;
      win.snapZone = 'none';
      win.rect = restored;
      syncWindowAttributes(win);
      applyWindowRule(win);
      focusWindow(id);
      emitChange();
      return getPublicState(win);
    }
    focusWindow(id);
    return getPublicState(win);
  }

  function snapWindow(id, snapZone) {
    const win = windows.get(id);
    if (!win || !SNAP_ZONES.has(snapZone)) return null;

    if (!win.isOpen || win.isMinimized) {
      return openWindow(id, { focus: true, snapZone });
    }

    const workArea = getWorkArea();
    if (snapZone === 'none') {
      const restored = win.restoreRect ? clampNormalRect(win.restoreRect, workArea) : computeInitialRect(win, workArea);
      win.snapZone = 'none';
      win.isMaximized = false;
      win.rect = restored;
    } else {
      if (win.snapZone === 'none' && !win.isMaximized && win.rect) {
        win.restoreRect = { ...win.rect };
      }
      win.snapZone = snapZone;
      win.isMaximized = snapZone === 'maximized';
      win.rect = computeSnapRect(snapZone, workArea);
    }

    syncWindowAttributes(win);
    applyWindowRule(win);
    focusWindow(id);
    a11y?.announce?.(`${win.title} snapped to ${snapZone}.`, 'polite');
    emitChange();
    return getPublicState(win);
  }

  function toggleMaximize(id) {
    const win = windows.get(id);
    if (!win) return null;
    if (win.isMaximized) {
      return snapWindow(id, 'none');
    }
    return snapWindow(id, 'maximized');
  }

  function tileFourSplit(ids) {
    const explicitIds = Array.isArray(ids) && ids.length > 0 ? ids : null;
    const picked = [];
    const seen = new Set();

    function addCandidate(candidateId) {
      if (picked.length >= 4) return;
      if (!candidateId || seen.has(candidateId) || !windows.has(candidateId)) return;
      seen.add(candidateId);
      picked.push(candidateId);
    }

    if (explicitIds) {
      for (const id of explicitIds) addCandidate(id);
    } else {
      const openVisible = Array.from(windows.values())
        .filter((w) => w.isOpen && !w.isMinimized && (w.workspaceIndex || 1) === activeWorkspace)
        .sort((a, b) => b.zIndex - a.zIndex);
      for (const w of openVisible) addCandidate(w.id);

      const openMinimized = Array.from(windows.values())
        .filter((w) => w.isOpen && w.isMinimized && (w.workspaceIndex || 1) === activeWorkspace)
        .sort((a, b) => b.zIndex - a.zIndex);
      for (const w of openMinimized) addCandidate(w.id);
    }

    for (const defId of DEFAULT_FOUR_SPLIT_IDS) {
      addCandidate(defId);
    }
    for (const regId of windows.keys()) {
      addCandidate(regId);
    }

    const workArea = getWorkArea();
    const cssBatch = [];
    const newlyOpened = [];

    picked.forEach((id, index) => {
      const win = windows.get(id);
      const zone = FOUR_SPLIT_ZONES[index];
      const wasClosedOrMin = !win.isOpen || win.isMinimized;
      if (win.snapZone === 'none' && !win.isMaximized && win.rect) {
        win.restoreRect = { ...win.rect };
      } else if (!win.restoreRect) {
        win.restoreRect = computeInitialRect(win, workArea);
      }
      win.workspaceIndex = activeWorkspace;
      win.isOpen = true;
      win.isMinimized = false;
      win.isMaximized = false;
      win.snapZone = zone;
      win.rect = computeSnapRect(zone, workArea);
      if (wasClosedOrMin) newlyOpened.push(win);
    });

    const primaryId = picked[0] || null;
    for (let i = picked.length - 1; i >= 0; i -= 1) {
      windows.get(picked[i]).zIndex = allocateZIndex();
    }
    if (primaryId) {
      if (focusedWindowId && focusedWindowId !== primaryId) {
        const prev = windows.get(focusedWindowId);
        if (prev?.el) prev.el.dataset.focused = 'false';
      }
      focusedWindowId = primaryId;
    }

    for (const id of picked) {
      const win = windows.get(id);
      syncWindowAttributes(win);
      const css = buildWindowCss(win);
      win._lastCss = css;
      cssBatch.push([`#window-${id}`, css]);
    }

    if (cssBatch.length > 0) {
      styleManager?.setRules(cssBatch);
    }

    for (const win of newlyOpened) {
      win.onOpen?.(getPublicState(win));
    }

    if (primaryId) {
      onFocusChange?.(primaryId);
      windows.get(primaryId)?.onFocus?.(getPublicState(windows.get(primaryId)));
    }

    closeSnapFlyout();
    a11y?.announce?.(`Tiled ${picked.length} windows in 2 by 2 split layout.`, 'polite');
    emitChange();
    return picked.map((id) => getWindowState(id));
  }

  function minimizeAll() {
    closeSnapFlyout();
    let changed = false;
    for (const win of windows.values()) {
      if (win.isOpen && !win.isMinimized) {
        win.isMinimized = true;
        changed = true;
      }
      if (win.el) {
        win.el.dataset.focused = 'false';
        win.el.dataset.minimized = win.isMinimized ? 'true' : 'false';
      }
    }
    const hadFocus = focusedWindowId !== null;
    focusedWindowId = null;
    if (hadFocus) {
      onFocusChange?.(null);
    }
    if (changed || hadFocus) {
      a11y?.announce?.('All windows minimized.', 'polite');
      emitChange();
    }
    return changed;
  }

  function attachTitlebarDrag(win, titlebarEl) {
    titlebarEl.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      if (event.target instanceof Element && event.target.closest('.os-window-controls, button')) {
        return;
      }

      closeSnapFlyout();
      focusWindow(win.id);

      const startX = event.clientX;
      const startY = event.clientY;
      let hasMoved = false;
      let origX = win.rect ? win.rect.x : 0;
      let origY = win.rect ? win.rect.y : 0;
      let pendingZone = null;

      try {
        titlebarEl.setPointerCapture?.(event.pointerId);
      } catch {
        // Synthetic CDP mouse events may not support pointer capture
      }

      const onPointerMove = (moveEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;

        if (!hasMoved) {
          if (Math.hypot(dx, dy) < 4) return;
          hasMoved = true;

          if (win.isMaximized || win.snapZone !== 'none') {
            const workArea = getWorkArea();
            const restored = win.restoreRect
              ? clampNormalRect(win.restoreRect, workArea)
              : computeInitialRect(win, workArea);
            const centeredX = Math.max(
              0,
              Math.min(workArea.W - restored.width, Math.round(moveEvent.clientX - restored.width / 2))
            );
            const alignedY = Math.max(0, Math.min(workArea.H - 40, Math.round(moveEvent.clientY - 18)));
            win.isMaximized = false;
            win.snapZone = 'none';
            win.rect = {
              x: centeredX,
              y: alignedY,
              width: restored.width,
              height: restored.height
            };
            origX = win.rect.x - dx;
            origY = win.rect.y - dy;
            syncWindowAttributes(win);
          } else {
            origX = win.rect.x;
            origY = win.rect.y;
          }
        }

        const workArea = getWorkArea();
        const { W, H } = workArea;
        const nextX = Math.max(-(win.rect.width - 120), Math.min(W - 120, Math.round(origX + dx)));
        const nextY = Math.max(0, Math.min(H - 40, Math.round(origY + dy)));

        win.rect = {
          ...win.rect,
          x: nextX,
          y: nextY
        };
        applyWindowRule(win);

        pendingZone = detectEdgeSnapZone(moveEvent.clientX, moveEvent.clientY, workArea);
        if (pendingZone) {
          showSnapPreview(pendingZone);
        } else {
          hideSnapPreview();
        }
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        try {
          titlebarEl.releasePointerCapture?.(event.pointerId);
        } catch {
          // Ignore if not captured
        }
      };

      const onPointerUp = () => {
        cleanup();
        hideSnapPreview();
        if (!hasMoved) return;
        if (pendingZone) {
          snapWindow(win.id, pendingZone);
        } else {
          win.restoreRect = { ...win.rect };
          emitChange();
        }
      };

      const onPointerCancel = () => {
        cleanup();
        hideSnapPreview();
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
    });

    titlebarEl.addEventListener('dblclick', (event) => {
      if (event.target instanceof Element && event.target.closest('.os-window-controls, button')) {
        return;
      }
      toggleMaximize(win.id);
    });
  }

  function attachResizeHandles(win) {
    const handles = win.el.querySelectorAll('.os-resize-handle[data-resize-dir]');
    for (const handle of handles) {
      handle.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || win.isMaximized || !win.rect) return;
        event.stopPropagation();
        closeSnapFlyout();
        focusWindow(win.id);

        const dir = handle.dataset.resizeDir || '';
        const startX = event.clientX;
        const startY = event.clientY;
        const startRect = { ...win.rect };

        if (win.snapZone !== 'none') {
          win.snapZone = 'none';
          syncWindowAttributes(win);
        }

        try {
          handle.setPointerCapture?.(event.pointerId);
        } catch {
          // Synthetic CDP mouse events may not support pointer capture
        }

        const onPointerMove = (moveEvent) => {
          const { W, H, MIN_W, MIN_H } = getWorkArea();
          const dx = moveEvent.clientX - startX;
          const dy = moveEvent.clientY - startY;

          let left = startRect.x;
          let top = startRect.y;
          let right = startRect.x + startRect.width;
          let bottom = startRect.y + startRect.height;

          if (dir.includes('e')) {
            right = Math.max(left + MIN_W, Math.min(W, right + dx));
          }
          if (dir.includes('s')) {
            bottom = Math.max(top + MIN_H, Math.min(H, bottom + dy));
          }
          if (dir.includes('w')) {
            left = Math.min(right - MIN_W, Math.max(0, left + dx));
          }
          if (dir.includes('n')) {
            top = Math.min(bottom - MIN_H, Math.max(0, top + dy));
          }

          win.rect = {
            x: Math.round(left),
            y: Math.round(top),
            width: Math.round(right - left),
            height: Math.round(bottom - top)
          };
          win.restoreRect = { ...win.rect };
          applyWindowRule(win);
        };

        const cleanup = () => {
          window.removeEventListener('pointermove', onPointerMove);
          window.removeEventListener('pointerup', onPointerEnd);
          window.removeEventListener('pointercancel', onPointerEnd);
          try {
            handle.releasePointerCapture?.(event.pointerId);
          } catch {
            // Ignore
          }
        };

        const onPointerEnd = () => {
          cleanup();
          emitChange();
        };

        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerEnd);
        window.addEventListener('pointercancel', onPointerEnd);
      });
    }
  }

  function bindWindowElement(win) {
    if (!win.el || win.bound) return;
    win.bound = true;

    win.el.addEventListener('pointerdown', (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest('button[data-win-action="minimize"], button[data-win-action="close"]')
      ) {
        return;
      }
      focusWindow(win.id);
    });

    const controlsEl = win.el.querySelector('.os-window-controls');
    controlsEl?.addEventListener('click', (event) => {
      const btn = event.target instanceof Element ? event.target.closest('button[data-win-action]') : null;
      if (!btn) return;
      event.stopPropagation();
      const action = btn.dataset.winAction;
      if (action === 'snap') {
        openSnapFlyout(win.id, btn);
      } else if (action === 'minimize') {
        minimizeWindow(win.id);
      } else if (action === 'maximize') {
        toggleMaximize(win.id);
      } else if (action === 'close') {
        closeWindow(win.id);
      }
    });

    const titlebarEl = win.el.querySelector('.os-window-titlebar');
    if (titlebarEl) {
      attachTitlebarDrag(win, titlebarEl);
    }

    attachResizeHandles(win);
  }

  function registerWindow(id, { title, defaultRect, onOpen, onFocus, onClose } = {}) {
    const layer = resolveWindowLayerEl();
    const el = layer?.querySelector(`#window-${id}`) || (typeof document !== 'undefined' ? document.getElementById(`window-${id}`) : null);
    const panelEl = el?.querySelector(`#panel-${id}`) || (typeof document !== 'undefined' ? document.getElementById(`panel-${id}`) : null);

    const existing = windows.get(id);
    if (existing) {
      existing.title = title || existing.title;
      existing.defaultRect = defaultRect || existing.defaultRect;
      existing.onOpen = onOpen || existing.onOpen;
      existing.onFocus = onFocus || existing.onFocus;
      existing.onClose = onClose || existing.onClose;
      if (el && !existing.el) existing.el = el;
      if (panelEl && !existing.panelEl) existing.panelEl = panelEl;
      bindWindowElement(existing);
      return getPublicState(existing);
    }

    const win = {
      id,
      title: title || el?.getAttribute('aria-label') || id,
      el,
      panelEl,
      defaultRect: defaultRect ? { ...defaultRect } : { width: 920, height: 620 },
      isOpen: false,
      isMinimized: false,
      isMaximized: false,
      snapZone: 'none',
      workspaceIndex: 1,
      rect: null,
      restoreRect: null,
      zIndex: allocateZIndex(),
      onOpen: onOpen || null,
      onFocus: onFocus || null,
      onClose: onClose || null,
      bound: false,
      _lastCss: ''
    };

    windows.set(id, win);
    bindWindowElement(win);
    return getPublicState(win);
  }

  function handleViewportResize() {
    if (isSnapFlyoutOpen()) {
      closeSnapFlyout();
    }
    const workArea = getWorkArea();
    const cssBatch = [];

    for (const win of windows.values()) {
      if (!win.isOpen) continue;
      if (win.isMaximized || (win.snapZone && win.snapZone !== 'none')) {
        const zone = win.isMaximized ? 'maximized' : win.snapZone;
        win.rect = computeSnapRect(zone, workArea);
      } else if (win.rect) {
        win.rect = clampNormalRect(win.rect, workArea);
      }
      if (win.rect) {
        const css = buildWindowCss(win);
        win._lastCss = css;
        cssBatch.push([`#window-${win.id}`, css]);
      }
    }

    if (cssBatch.length > 0) {
      styleManager?.setRules(cssBatch);
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    const flyout = resolveSnapFlyoutEl();
    flyout?.addEventListener('click', (event) => {
      const zoneBtn = event.target instanceof Element ? event.target.closest('button[data-snap-zone]') : null;
      if (zoneBtn) {
        const zone = zoneBtn.dataset.snapZone;
        const targetId = activeFlyoutWinId || focusedWindowId;
        closeSnapFlyout();
        if (targetId && zone) {
          snapWindow(targetId, zone);
        }
        return;
      }

      const splitBtn = event.target instanceof Element ? event.target.closest('button[data-snap-action="4-split-all"]') : null;
      if (splitBtn) {
        closeSnapFlyout();
        tileFourSplit();
        return;
      }

      const moveWsBtn = event.target instanceof Element ? event.target.closest('button[data-move-workspace]') : null;
      if (moveWsBtn) {
        const ws = Number(moveWsBtn.dataset.moveWorkspace);
        const targetId = activeFlyoutWinId || focusedWindowId;
        closeSnapFlyout();
        if (targetId && ws >= 1 && ws <= 4) {
          moveWindowToWorkspace(targetId, ws);
        }
      }
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('pointerdown', (event) => {
        if (!isSnapFlyoutOpen()) return;
        const target = event.target;
        if (target instanceof Element) {
          if (flyout?.contains(target)) return;
          if (target.closest('button[data-win-action="snap"]')) return;
        }
        closeSnapFlyout();
      });

      document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !isSnapFlyoutOpen()) return;
        const higherOverlay = document.querySelector(
          '#command-palette-modal:not([hidden]), #a11y-modal:not([hidden]), #shortcuts-modal:not([hidden]), #quick-look-modal:not([hidden]), #desktop-context-menu:not([hidden])'
        );
        if (higherOverlay) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        closeSnapFlyout();
      });
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', handleViewportResize);
    }
  }

  function getWindowState(id) {
    return getPublicState(windows.get(id));
  }

  function getOpenWindows({ activeWorkspaceOnly = false } = {}) {
    const result = [];
    for (const win of windows.values()) {
      if (win.isOpen && (!activeWorkspaceOnly || (win.workspaceIndex || 1) === activeWorkspace)) {
        result.push(getPublicState(win));
      }
    }
    return result;
  }

  function getFocusedWindowId() {
    return focusedWindowId;
  }

  function getActiveWorkspace() {
    return activeWorkspace;
  }

  function switchWorkspace(index) {
    const nextWs = Math.max(1, Math.min(4, Math.round(Number(index) || 1)));
    if (nextWs === activeWorkspace) return activeWorkspace;

    closeSnapFlyout();
    activeWorkspace = nextWs;

    for (const win of windows.values()) {
      syncWindowAttributes(win);
    }

    const curFocused = focusedWindowId ? windows.get(focusedWindowId) : null;
    if (!curFocused || !curFocused.isOpen || curFocused.isMinimized || (curFocused.workspaceIndex || 1) !== activeWorkspace) {
      focusFallback(null);
    } else {
      emitChange();
    }

    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('jarvis:workspace-changed', { detail: { workspaceIndex: activeWorkspace } }));
    }
    a11y?.announce?.(`Switched to Workspace ${activeWorkspace}.`, 'polite');
    return activeWorkspace;
  }

  function moveWindowToWorkspace(id, index) {
    const win = windows.get(id);
    if (!win) return null;
    const nextWs = Math.max(1, Math.min(4, Math.round(Number(index) || 1)));
    win.workspaceIndex = nextWs;
    syncWindowAttributes(win);

    if (focusedWindowId === id && nextWs !== activeWorkspace) {
      focusFallback(id);
    } else {
      emitChange();
    }
    a11y?.announce?.(`Moved ${win.title} to Workspace ${nextWs}.`, 'polite');
    return getPublicState(win);
  }

  return {
    init,
    registerWindow,
    openWindow,
    closeWindow,
    minimizeWindow,
    restoreWindow,
    toggleMaximize,
    focusWindow,
    snapWindow,
    tileFourSplit,
    minimizeAll,
    getWindowState,
    getOpenWindows,
    getFocusedWindowId,
    getActiveWorkspace,
    switchWorkspace,
    moveWindowToWorkspace,
    isSnapFlyoutOpen,
    closeSnapFlyout
  };
}
