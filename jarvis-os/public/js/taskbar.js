// Jarvis OS — Windows 11-Style Bottom Taskbar, System Tray & Quick Settings Flyout
import { api } from './api.js';

function applyA11yDomFallback(settings) {
  if (!settings || typeof document === 'undefined') return;
  const root = document.documentElement;
  if (settings.theme) root.dataset.theme = settings.theme;
  if (settings.fontScale !== undefined) root.dataset.fontScale = String(settings.fontScale);
  if (settings.reducedMotion !== undefined) {
    root.dataset.reducedMotion = settings.reducedMotion ? 'true' : 'false';
  }
}

export function createTaskbar({
  windowManager,
  themeRegistry,
  a11y,
  onToggleStartMenu,
  onToggleTimeline,
  onOpenView,
  onOpenShortcuts
} = {}) {
  const taskbarWindowsEl = document.getElementById('taskbar-windows');
  const startBtn = document.getElementById('btn-start-menu');
  const modeSwitcherBtn = document.getElementById('btn-mode-switcher');
  const privacyBadgeEl = document.getElementById('privacy-status-badge');
  const providerBadgeEl = document.getElementById('active-provider-badge');
  const timelineToggleBtn = document.getElementById('btn-timeline-toggle');
  const quickSettingsBtn = document.getElementById('btn-quick-settings');
  const quickSettingsFlyoutEl = document.getElementById('quick-settings-flyout');
  const clockEl = document.getElementById('taskbar-clock');
  const workspaceSwitcherEl = document.getElementById('taskbar-workspace-switcher');

  // Quick Settings controls
  const qsModeToggleBtn = document.getElementById('qs-mode-toggle');
  const qsSnap4SplitBtn = document.getElementById('qs-snap-4split-btn');
  const qsOpenShortcutsBtn = document.getElementById('qs-open-shortcuts-btn');
  const qsAirgapToggle = document.getElementById('qs-airgap-toggle');
  const qsThemeSelect = document.getElementById('qs-theme-select');
  const qsFontScaleSelect = document.getElementById('qs-font-scale-select');
  const qsReducedMotionToggle = document.getElementById('qs-reduced-motion-toggle');

  let clockTimerId = null;
  let initialized = false;
  let latestTelemetryCount = 0;
  let latestAirGapMode = false;

  function openApp(appId) {
    if (!appId) return;
    if (typeof onOpenView === 'function') {
      onOpenView(appId);
    } else {
      windowManager?.openWindow?.(appId);
    }
  }

  function renderWindows() {
    if (!taskbarWindowsEl) return;
    const openWindows = typeof windowManager?.getOpenWindows === 'function'
      ? windowManager.getOpenWindows({ activeWorkspaceOnly: true })
      : [];

    const focusedId = windowManager?.getFocusedWindowId?.();
    taskbarWindowsEl.textContent = '';

    for (const win of openWindows) {
      const id = win?.id ?? win?.windowId;
      if (!id) continue;
      const title = win?.title ?? win?.label ?? id;
      const isMinimized = Boolean(win?.minimized ?? win?.isMinimized);
      const isFocused = Boolean((win?.focused ?? win?.isFocused ?? (focusedId === id)) && !isMinimized);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'taskbar-window-btn';
      btn.dataset.windowId = id;
      btn.dataset.minimized = isMinimized ? 'true' : 'false';
      btn.setAttribute('aria-pressed', isFocused ? 'true' : 'false');
      btn.title = title;
      btn.textContent = title;

      btn.addEventListener('click', () => {
        if (isFocused && !isMinimized) {
          windowManager?.minimizeWindow?.(id);
        } else {
          windowManager?.openWindow?.(id);
        }
      });

      taskbarWindowsEl.appendChild(btn);
    }
  }

  function syncWorkspaceUi(wsIndex) {
    if (!workspaceSwitcherEl) return;
    const current = Number(wsIndex || windowManager?.getActiveWorkspace?.() || 1);
    const btns = workspaceSwitcherEl.querySelectorAll('button[data-workspace]');
    for (const btn of btns) {
      const idx = Number(btn.dataset.workspace);
      btn.setAttribute('aria-pressed', idx === current ? 'true' : 'false');
    }
  }

  function syncModeUi(mode) {
    const resolved = mode ||
      themeRegistry?.getWorkspaceMode?.() ||
      document.documentElement?.dataset?.workspaceMode ||
      'win11';
    const isHacker = resolved === 'hacker';

    if (modeSwitcherBtn) {
      modeSwitcherBtn.textContent = isHacker ? 'Hacker Mode' : 'Win11';
      modeSwitcherBtn.setAttribute('aria-pressed', isHacker ? 'true' : 'false');
    }

    if (qsModeToggleBtn) {
      qsModeToggleBtn.setAttribute('aria-checked', isHacker ? 'true' : 'false');
      const pill = qsModeToggleBtn.querySelector('.pill');
      if (pill) {
        pill.textContent = isHacker ? 'On' : 'Off';
      }
    }
  }

  function syncA11yUi(settings) {
    const current = settings ||
      a11y?.getSettings?.() || {
        theme: document.documentElement?.dataset?.theme || 'slate',
        fontScale: Number(document.documentElement?.dataset?.fontScale || 1),
        reducedMotion: document.documentElement?.dataset?.reducedMotion === 'true'
      };

    if (qsThemeSelect && current.theme) {
      qsThemeSelect.value = current.theme;
    }
    if (qsFontScaleSelect && current.fontScale !== undefined) {
      qsFontScaleSelect.value = String(current.fontScale);
    }
    if (qsReducedMotionToggle && current.reducedMotion !== undefined) {
      qsReducedMotionToggle.checked = Boolean(current.reducedMotion);
    }
  }

  function syncPrivacyUi({ telemetryEventsCount, airGapMode } = {}) {
    if (telemetryEventsCount !== undefined) {
      latestTelemetryCount = Number(telemetryEventsCount) || 0;
    }
    if (airGapMode !== undefined) {
      latestAirGapMode = Boolean(airGapMode);
    }

    if (privacyBadgeEl) {
      const dot = document.createElement('span');
      dot.className = 'status-dot status-dot-ok';
      dot.setAttribute('aria-hidden', 'true');

      const label = document.createElement('span');
      if (latestAirGapMode) {
        label.textContent = `Zero Telemetry (${latestTelemetryCount}) · Air-Gap · Vault Lock`;
      } else if (latestTelemetryCount > 0) {
        label.textContent = `Zero Telemetry (${latestTelemetryCount}) · Vault Lock`;
      } else {
        label.textContent = 'Zero Telemetry · Vault Lock';
      }

      privacyBadgeEl.textContent = '';
      privacyBadgeEl.append(dot, label);
    }

    if (qsAirgapToggle) {
      qsAirgapToggle.checked = latestAirGapMode;
    }
  }

  function isQuickSettingsOpen() {
    return Boolean(quickSettingsFlyoutEl && !quickSettingsFlyoutEl.hasAttribute('hidden'));
  }

  function openQuickSettings() {
    if (!quickSettingsFlyoutEl || isQuickSettingsOpen()) return;
    quickSettingsFlyoutEl.removeAttribute('hidden');
    quickSettingsBtn?.setAttribute('aria-expanded', 'true');
    syncModeUi();
    syncA11yUi();
  }

  function closeQuickSettings({ restoreFocus = false } = {}) {
    if (!quickSettingsFlyoutEl || !isQuickSettingsOpen()) return;
    quickSettingsFlyoutEl.setAttribute('hidden', '');
    quickSettingsBtn?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      quickSettingsBtn?.focus();
    }
  }

  function toggleQuickSettings() {
    if (isQuickSettingsOpen()) {
      closeQuickSettings({ restoreFocus: true });
    } else {
      openQuickSettings();
    }
  }

  function updateClock() {
    if (!clockEl) return;
    const now = new Date();
    const timeText = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const dateText = now.toLocaleDateString([], { month: 'short', day: 'numeric' });

    const timeEl = document.createElement('span');
    timeEl.textContent = timeText;
    const dateEl = document.createElement('span');
    dateEl.textContent = dateText;

    clockEl.textContent = '';
    clockEl.append(timeEl, dateEl);
  }

  async function applyA11yPatch(patch, announceText) {
    if (typeof a11y?.updateSettings === 'function') {
      await a11y.updateSettings(patch, announceText);
      syncA11yUi(a11y.getSettings?.());
      return;
    }

    try {
      const saved = await api.updateAccessibility(patch);
      applyA11yDomFallback(saved);
      syncA11yUi(saved);
      window.dispatchEvent(new CustomEvent('jarvis:a11y-changed', { detail: saved }));
      if (announceText) {
        a11y?.announce?.(announceText, 'polite', true);
      }
    } catch (err) {
      a11y?.announce?.(`Failed to update setting: ${err.message}`, 'assertive', true);
    }
  }

  function init() {
    if (!initialized) {
      initialized = true;

      if (typeof onToggleStartMenu === 'function' && startBtn) {
        startBtn.addEventListener('click', () => onToggleStartMenu());
      }

      modeSwitcherBtn?.addEventListener('click', () => {
        themeRegistry?.toggleWorkspaceMode?.();
      });

      privacyBadgeEl?.addEventListener('click', () => {
        openApp('vault');
      });

      providerBadgeEl?.addEventListener('click', () => {
        openApp('ai');
      });

      timelineToggleBtn?.addEventListener('click', () => {
        onToggleTimeline?.();
      });

      quickSettingsBtn?.addEventListener('click', () => {
        toggleQuickSettings();
      });

      qsModeToggleBtn?.addEventListener('click', () => {
        themeRegistry?.toggleWorkspaceMode?.();
      });

      qsSnap4SplitBtn?.addEventListener('click', () => {
        windowManager?.tileFourSplit?.();
        closeQuickSettings();
      });

      qsOpenShortcutsBtn?.addEventListener('click', () => {
        closeQuickSettings();
        onOpenShortcuts?.();
      });

      workspaceSwitcherEl?.addEventListener('click', (event) => {
        const btn = event.target instanceof Element ? event.target.closest('button[data-workspace]') : null;
        if (!btn) return;
        const ws = Number(btn.dataset.workspace);
        if (ws >= 1 && ws <= 4) {
          windowManager?.switchWorkspace?.(ws);
          syncWorkspaceUi(ws);
        }
      });

      qsAirgapToggle?.addEventListener('change', async () => {
        const checked = Boolean(qsAirgapToggle.checked);
        try {
          const updated = await api.updatePrivacy({ airGapMode: checked });
          const detail = {
            airGapMode: Boolean(updated?.airGapMode ?? checked),
            telemetryEventsCount: updated?.telemetryEventsCount ?? latestTelemetryCount
          };
          syncPrivacyUi(detail);
          window.dispatchEvent(new CustomEvent('jarvis:privacy-changed', { detail }));
          a11y?.announce?.(`Air-Gap mode ${detail.airGapMode ? 'enabled' : 'disabled'}.`, 'polite');
        } catch (err) {
          qsAirgapToggle.checked = latestAirGapMode;
          a11y?.announce?.(`Failed to update Air-Gap mode: ${err.message}`, 'assertive');
        }
      });

      qsThemeSelect?.addEventListener('change', () => {
        const theme = qsThemeSelect.value;
        applyA11yPatch({ theme }, `Theme changed to ${theme}.`);
      });

      qsFontScaleSelect?.addEventListener('change', () => {
        const fontScale = Number(qsFontScaleSelect.value) || 1;
        applyA11yPatch({ fontScale }, `Text scale set to ${Math.round(fontScale * 100)}%.`);
      });

      qsReducedMotionToggle?.addEventListener('change', () => {
        const reducedMotion = Boolean(qsReducedMotionToggle.checked);
        applyA11yPatch(
          { reducedMotion },
          `Reduced motion ${reducedMotion ? 'enabled' : 'disabled'}.`
        );
      });

      document.addEventListener('pointerdown', (event) => {
        if (!isQuickSettingsOpen()) return;
        const target = event.target;
        if (
          target instanceof Node &&
          (quickSettingsFlyoutEl?.contains(target) || quickSettingsBtn?.contains(target))
        ) {
          return;
        }
        closeQuickSettings();
      });

      window.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && isQuickSettingsOpen()) {
          const higher = document.querySelector(
            '#command-palette-modal:not([hidden]), #a11y-modal:not([hidden]), #shortcuts-modal:not([hidden]), #quick-look-modal:not([hidden]), #desktop-context-menu:not([hidden]), #snap-layout-flyout:not([hidden]), #notification-center-flyout:not([hidden])'
          );
          if (higher) return;
          event.preventDefault();
          closeQuickSettings({ restoreFocus: true });
        }
      });

      window.addEventListener('jarvis:workspace-changed', (event) => {
        syncWorkspaceUi(event?.detail?.workspaceIndex);
        renderWindows();
      });

      window.addEventListener('jarvis:workspace-mode-changed', (event) => {
        syncModeUi(event?.detail?.mode);
      });

      window.addEventListener('jarvis:a11y-changed', (event) => {
        syncA11yUi(event?.detail);
      });

      window.addEventListener('jarvis:privacy-changed', (event) => {
        syncPrivacyUi(event?.detail || {});
      });

      window.addEventListener('jarvis:windows-changed', () => {
        renderWindows();
      });
    }

    renderWindows();
    syncWorkspaceUi();
    syncModeUi();
    syncA11yUi();
    syncPrivacyUi();
    updateClock();

    if (clockTimerId !== null) {
      window.clearInterval(clockTimerId);
    }
    clockTimerId = window.setInterval(updateClock, 15000);
  }

  return {
    init,
    renderWindows,
    syncWorkspaceUi,
    syncModeUi,
    syncA11yUi,
    syncPrivacyUi,
    isQuickSettingsOpen,
    closeQuickSettings,
    updateClock
  };
}
