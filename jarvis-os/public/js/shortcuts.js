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
    taskbar?.closeQuickSettings?.();
    startMenu?.close?.();
  }

  window.addEventListener('keydown', (event) => {
    const key = event.key;
    const lower = typeof key === 'string' ? key.toLowerCase() : '';

    // Escape closes active desktop overlay in deterministic priority order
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
  });
}
