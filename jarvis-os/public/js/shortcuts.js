// Jarvis OS — Browser-Safe Windows Keyboard Shortcut Manager

export const WORKSPACE_ORDER = ['dev', 'designer', 'office', 'security', 'ai', 'system', 'multios'];

export function initShortcuts({
  switchTab,
  cycleTab,
  saveActiveWorkspace,
  runPrimaryAction,
  commandPalette,
  a11y,
  themeRegistry = null,
  windowManager = null,
  desktop = null,
  taskbar = null,
  startMenu = null,
  notificationCenter = null,
  shortcutsModal = null,
  quickLookModal = null,
  isExecutionDrawerOpen = null,
  closeExecutionDrawer = null
}) {
  const tablistEl = document.querySelector('[role="tablist"]');

  tablistEl?.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const tabs = Array.from(tablistEl.querySelectorAll('[role="tab"]'));
    if (tabs.length === 0) return;

    const currentIdx = tabs.findIndex((t) => t === document.activeElement || t.getAttribute('aria-selected') === 'true');
    let nextIdx = -1;

    if (event.key === 'ArrowRight') {
      nextIdx = (currentIdx + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = (currentIdx - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = tabs.length - 1;
    }

    if (nextIdx >= 0) {
      event.preventDefault();
      const targetTab = tabs[nextIdx];
      const view = targetTab.getAttribute('data-view');
      if (view) {
        switchTab(view, { focusTab: true });
      }
    }
  });

  function closeTransientFlyouts() {
    desktop?.closeContextMenu?.();
    windowManager?.closeSnapFlyout?.();
    notificationCenter?.close?.();
    taskbar?.closeQuickSettings?.();
    startMenu?.close?.();
  }

  function resolveDigit1to4(event) {
    if (/^[1-4]$/.test(event.key)) return Number(event.key);
    const shiftDigits = { '!': 1, '@': 2, '#': 3, '$': 4 };
    if (shiftDigits[event.key]) return shiftDigits[event.key];
    const m = /^Digit([1-4])$/.exec(event.code || '');
    return m ? Number(m[1]) : 0;
  }

  window.addEventListener('keydown', (event) => {
    const key = event.key;
    const lower = typeof key === 'string' ? key.toLowerCase() : '';

    // Escape closes active desktop overlay in deterministic 10-step priority order
    if (key === 'Escape') {
      if (commandPalette?.isOpen?.()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        commandPalette.closeModal();
        return;
      }
      if (a11y?.isOpen?.()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        a11y.closeModal();
        return;
      }
      if (shortcutsModal?.isOpen?.()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        shortcutsModal.closeModal();
        return;
      }
      if (quickLookModal?.isOpen?.()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        quickLookModal.close();
        return;
      }
      if (desktop?.isContextMenuOpen?.()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        desktop.closeContextMenu();
        return;
      }
      if (windowManager?.isSnapFlyoutOpen?.()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        windowManager.closeSnapFlyout();
        return;
      }
      if (notificationCenter?.isOpen?.()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        notificationCenter.close({ restoreFocus: true });
        return;
      }
      if (taskbar?.isQuickSettingsOpen?.()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        taskbar.closeQuickSettings({ restoreFocus: true });
        return;
      }
      if (startMenu?.isOpen?.()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        startMenu.close({ restoreFocus: true });
        return;
      }
      if (typeof isExecutionDrawerOpen === 'function' && isExecutionDrawerOpen()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeExecutionDrawer?.({ restoreFocus: true });
        return;
      }
    }

    // Ctrl+/ -> Toggle Keyboard Shortcut Cheat Sheet Modal
    if (event.ctrlKey && !event.altKey && !event.shiftKey && (key === '/' || event.code === 'Slash')) {
      event.preventDefault();
      closeTransientFlyouts();
      if (commandPalette?.isOpen?.()) commandPalette.closeModal();
      if (a11y?.isOpen?.()) a11y.closeModal();
      shortcutsModal?.toggleModal?.();
      return;
    }

    // Alt+V -> Open Clipboard History
    if (event.altKey && !event.ctrlKey && !event.shiftKey && lower === 'v') {
      event.preventDefault();
      closeTransientFlyouts();
      switchTab('clipboard');
      return;
    }

    // Ctrl+Alt+Shift+1..4 -> Move focused window to Virtual Desktop 1..4
    if (event.ctrlKey && event.altKey && event.shiftKey) {
      const ws = resolveDigit1to4(event);
      if (ws >= 1 && ws <= 4) {
        event.preventDefault();
        const focusedId = windowManager?.getFocusedWindowId?.();
        if (focusedId) {
          windowManager?.moveWindowToWorkspace?.(focusedId, ws);
        }
        return;
      }
    }

    // Ctrl+Alt+1..4 -> Switch Virtual Desktop 1..4
    if (event.ctrlKey && event.altKey && !event.shiftKey) {
      const ws = resolveDigit1to4(event);
      if (ws >= 1 && ws <= 4) {
        event.preventDefault();
        windowManager?.switchWorkspace?.(ws);
        return;
      }
    }

    // Ctrl+Alt+ArrowLeft/Right/Up/Down -> Snap focused window
    if (event.ctrlKey && event.altKey && !event.shiftKey) {
      const zoneMap = {
        ArrowLeft: 'left',
        ArrowRight: 'right',
        ArrowUp: 'maximized',
        ArrowDown: 'none'
      };
      const zone = zoneMap[key];
      if (zone) {
        event.preventDefault();
        const focusedId = windowManager?.getFocusedWindowId?.();
        if (focusedId) {
          windowManager?.snapWindow?.(focusedId, zone);
        }
        return;
      }
    }

    // Space on focused Explorer/Dev file item -> Quick Look modal
    if (key === ' ' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      const active = document.activeElement;
      const qlPath = active instanceof HTMLElement ? active.dataset.quickLookPath : '';
      if (qlPath && !['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) {
        event.preventDefault();
        quickLookModal?.previewPath?.(qlPath);
        return;
      }
    }

    // Alt+M -> Toggle Windows 11 / Hacker workspace mode
    if (event.altKey && !event.ctrlKey && !event.shiftKey && lower === 'm') {
      event.preventDefault();
      themeRegistry?.toggleWorkspaceMode?.();
      return;
    }

    // F1 or Alt+A -> Toggle Accessibility & Shortcuts Modal
    if (key === 'F1' || (event.altKey && !event.ctrlKey && !event.shiftKey && lower === 'a')) {
      event.preventDefault();
      closeTransientFlyouts();
      if (commandPalette.isOpen()) commandPalette.closeModal();
      a11y.toggleModal();
      return;
    }

    // Alt+H -> Immediate High-Contrast theme toggle
    if (event.altKey && !event.ctrlKey && !event.shiftKey && lower === 'h') {
      event.preventDefault();
      a11y.toggleHighContrast();
      return;
    }

    // Ctrl+K or Ctrl+Shift+P -> Command Palette
    if (
      (event.ctrlKey && !event.altKey && !event.shiftKey && lower === 'k') ||
      (event.ctrlKey && event.shiftKey && !event.altKey && lower === 'p')
    ) {
      event.preventDefault();
      closeTransientFlyouts();
      if (a11y.isOpen()) a11y.closeModal();
      commandPalette.openModal();
      return;
    }

    // Ctrl+S -> Trigger active workspace save (never trigger browser Save As dialog)
    if (event.ctrlKey && !event.altKey && !event.shiftKey && lower === 's') {
      event.preventDefault();
      saveActiveWorkspace();
      return;
    }

    // Ctrl+Enter -> Execute Command Palette (if open) or primary action in active workspace
    if (event.ctrlKey && !event.altKey && key === 'Enter') {
      event.preventDefault();
      if (commandPalette.isOpen()) {
        commandPalette.executeCurrent();
      } else {
        runPrimaryAction();
      }
      return;
    }

    // Alt+1..7 (primary) or Ctrl+1..7 (secondary best-effort) -> Switch tab
    if (/^[1-7]$/.test(key) && ((event.altKey && !event.ctrlKey) || (event.ctrlKey && !event.altKey && !event.shiftKey))) {
      event.preventDefault();
      const idx = Number(key) - 1;
      const view = WORKSPACE_ORDER[idx];
      if (view) {
        switchTab(view);
      }
      return;
    }

    // Alt+ArrowRight / Alt+PageDown -> Cycle to next tab
    if (event.altKey && !event.ctrlKey && (key === 'ArrowRight' || key === 'PageDown')) {
      event.preventDefault();
      cycleTab(1);
      return;
    }

    // Alt+ArrowLeft / Alt+PageUp -> Cycle to previous tab
    if (event.altKey && !event.ctrlKey && (key === 'ArrowLeft' || key === 'PageUp')) {
      event.preventDefault();
      cycleTab(-1);
    }
  }, true);
}
