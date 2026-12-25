// Jarvis OS — Desktop Shell, Floating Window Manager & Accessible Workstation Bootstrapping
import { api, subscribeEvents } from './api.js';
import { createA11yManager } from './a11y.js';
import { createCommandPalette, renderAutomationSteps } from './command-palette.js';
import { initShortcuts, WORKSPACE_ORDER } from './shortcuts.js';
import { sharedStyleManager } from './style-rules.js';
import { createThemeRegistry } from './theme-registry.js';
import { HACKER_MODE_DEFINITION } from './modes/hacker-mode.js';
import { createWindowManager } from './window-manager.js';
import { createDesktop } from './desktop.js';
import { createTaskbar } from './taskbar.js';
import { createStartMenu } from './start-menu.js';
import { createDevView } from './views/dev-view.js';
import { createDesignerView } from './views/designer-view.js';
import { createOfficeView } from './views/office-view.js';
import { createSecurityView } from './views/security-view.js';
import { createAiView } from './views/ai-view.js';
import { createSystemView } from './views/system-view.js';
import { createMultiOsView } from './views/multios-view.js';
import { createVaultView } from './views/vault-view.js';
import { createCompanionView } from './views/companion-view.js';
import { createBasicAppsViews } from './views/basic-apps-view.js';

const APP_REGISTRY = [
  {
    id: 'dev',
    label: 'Dev',
    title: 'Developer Workspace',
    defaultRect: { width: 920, height: 620 },
    keywords: ['developer', 'code', 'editor', 'node', 'python', 'files']
  },
  {
    id: 'designer',
    label: 'Designer',
    title: 'Designer Workspace',
    defaultRect: { width: 960, height: 640 },
    keywords: ['artboard', 'svg', 'css', 'grid', 'layout']
  },
  {
    id: 'office',
    label: 'Office',
    title: 'Corporate & Office Workspace',
    defaultRect: { width: 960, height: 640 },
    keywords: ['document', 'markdown', 'spreadsheet', 'csv', 'brief']
  },
  {
    id: 'security',
    label: 'Security',
    title: 'Ethical Security Workspace',
    defaultRect: { width: 940, height: 620 },
    keywords: ['audit', 'ports', 'headers', 'csp', 'crypto', 'jwt']
  },
  {
    id: 'ai',
    label: 'AI & Training',
    title: 'AI Providers, Local Models & Training',
    defaultRect: { width: 980, height: 660 },
    keywords: ['providers', 'sarvam', 'krutrim', 'local', 'lora', 'models']
  },
  {
    id: 'system',
    label: 'System & Apps',
    title: 'System Health & External Apps',
    defaultRect: { width: 960, height: 640 },
    keywords: ['health', 'telemetry', 'external', 'processes']
  },
  {
    id: 'multios',
    label: '4-Split Multi-OS',
    title: '4-Split Multi-OS Desk & AI Vault',
    defaultRect: { width: 980, height: 680 },
    keywords: ['windows', 'linux', 'mobile', 'raspberry', 'split']
  },
  {
    id: 'vault',
    label: 'Privacy Vault',
    title: 'Privacy Vault',
    defaultRect: { width: 780, height: 560 },
    keywords: ['permission', 'payment', 'upi', 'personal', 'lock']
  },
  {
    id: 'companion',
    label: 'Phone Companion',
    title: 'Phone Companion',
    defaultRect: { width: 840, height: 600 },
    keywords: ['mobile', 'failover', 'continuity', 'pair']
  },
  {
    id: 'explorer',
    label: 'File Explorer',
    title: 'File Explorer',
    defaultRect: { width: 820, height: 560 },
    keywords: ['files', 'folders', 'explorer', 'vault']
  },
  {
    id: 'terminal',
    label: 'Terminal',
    title: 'Jarvis Terminal',
    defaultRect: { width: 780, height: 520 },
    keywords: ['shell', 'cmd', 'powershell', 'bash', 'cli']
  },
  {
    id: 'notepad',
    label: 'Notepad',
    title: 'Notepad',
    defaultRect: { width: 720, height: 520 },
    keywords: ['notes', 'text', 'editor']
  },
  {
    id: 'calculator',
    label: 'Calculator',
    title: 'Calculator',
    defaultRect: { width: 420, height: 520 },
    keywords: ['calc', 'math']
  },
  {
    id: 'brave',
    label: 'Brave Browser',
    title: 'Brave Browser',
    defaultRect: { width: 960, height: 640 },
    keywords: ['browser', 'web', 'brave', 'privacy']
  },
  {
    id: 'tor',
    label: 'Tor Browser',
    title: 'Tor Browser',
    defaultRect: { width: 960, height: 640 },
    keywords: ['browser', 'tor', 'onion', 'anonymous']
  }
];

const APP_MAP = new Map(APP_REGISTRY.map((app) => [app.id, app]));

async function bootstrap() {
  const a11y = createA11yManager();
  await a11y.init();

  const themeRegistry = createThemeRegistry({ a11y });
  themeRegistry.registerWorkspaceMode(HACKER_MODE_DEFINITION);
  themeRegistry.init();

  const privacyBadgeEl = document.getElementById('privacy-status-badge');
  const providerBadgeEl = document.getElementById('active-provider-badge');
  const stepsListEl = document.getElementById('automation-steps-list');
  const runStatusEl = document.getElementById('automation-run-status');
  const executionDrawerEl = document.getElementById('execution-drawer');
  const timelineToggleBtn = document.getElementById('btn-timeline-toggle');

  let taskbar = null;
  let startMenu = null;
  let windowManager = null;
  let activeView = 'dev';

  function updatePrivacyBadge({ telemetryEventsCount = 0, airGapMode = false } = {}) {
    const count = Number(telemetryEventsCount) || 0;
    const airGap = Boolean(airGapMode);

    if (privacyBadgeEl) {
      privacyBadgeEl.textContent = '';
      const dot = document.createElement('span');
      dot.className = 'status-dot status-dot-ok';
      dot.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span');
      if (airGap) {
        text.textContent = `Zero Telemetry (${count}) · Air-Gap · Vault Lock`;
      } else if (count > 0) {
        text.textContent = `Zero Telemetry (${count}) · Vault Lock`;
      } else {
        text.textContent = 'Zero Telemetry · Vault Lock';
      }
      privacyBadgeEl.append(dot, text);
    }

    taskbar?.syncPrivacyUi?.({ telemetryEventsCount: count, airGapMode: airGap });
  }

  function updateProviderBadge(label) {
    if (!providerBadgeEl) return;
    providerBadgeEl.textContent = '';
    const dot = document.createElement('span');
    dot.className = 'status-dot status-dot-accent';
    dot.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.textContent = `AI: ${label || 'local-jarvis-core'}`;
    providerBadgeEl.append(dot, text);
  }

  function isExecutionDrawerOpen() {
    return Boolean(executionDrawerEl && !executionDrawerEl.hasAttribute('hidden'));
  }

  function openExecutionDrawer() {
    if (!executionDrawerEl) return;
    executionDrawerEl.removeAttribute('hidden');
    timelineToggleBtn?.setAttribute('aria-expanded', 'true');
  }

  function closeExecutionDrawer({ restoreFocus = false } = {}) {
    if (!executionDrawerEl) return;
    executionDrawerEl.setAttribute('hidden', '');
    timelineToggleBtn?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      timelineToggleBtn?.focus();
    }
  }

  function toggleExecutionDrawer() {
    if (isExecutionDrawerOpen()) {
      closeExecutionDrawer();
    } else {
      openExecutionDrawer();
    }
  }

  const basicApps = createBasicAppsViews({
    a11y,
    onOpenApp: (id) => openAppWindow(id)
  });

  const views = {
    dev: createDevView({ a11y }),
    designer: createDesignerView({ a11y }),
    office: createOfficeView({ a11y }),
    security: createSecurityView({ a11y }),
    ai: createAiView({ a11y, onProviderStatus: updateProviderBadge }),
    system: createSystemView({ a11y, onPrivacyStatus: updatePrivacyBadge }),
    multios: createMultiOsView({ a11y }),
    vault: createVaultView({ a11y }),
    companion: createCompanionView({ a11y }),
    ...basicApps
  };

  for (const view of Object.values(views)) {
    view.init();
  }

  function syncTabAttributes(viewName, { focusTab = false } = {}) {
    if (!WORKSPACE_ORDER.includes(viewName)) return;
    const tabs = document.querySelectorAll('[role="tab"][data-view]');
    for (const tab of tabs) {
      const isSelected = tab.getAttribute('data-view') === viewName;
      tab.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      tab.setAttribute('tabindex', isSelected ? '0' : '-1');
      if (isSelected && focusTab) {
        tab.focus();
      }
    }
  }

  function isWindowOpen(id) {
    return Boolean(windowManager?.getWindowState?.(id)?.isOpen);
  }

  windowManager = createWindowManager({
    styleManager: sharedStyleManager,
    taskbarEl: document.getElementById('os-topbar'),
    windowLayerEl: document.getElementById('window-layer'),
    snapPreviewEl: document.getElementById('snap-preview-overlay'),
    snapFlyoutEl: document.getElementById('snap-layout-flyout'),
    a11y,
    onChange: () => {
      taskbar?.renderWindows?.();
    },
    onFocusChange: (winId) => {
      if (winId && views[winId]) {
        activeView = winId;
        syncTabAttributes(winId);
      }
      taskbar?.renderWindows?.();
    }
  });

  for (const appDef of APP_REGISTRY) {
    windowManager.registerWindow(appDef.id, {
      title: appDef.label,
      defaultRect: appDef.defaultRect,
      onOpen: () => {
        void views[appDef.id]?.refresh?.();
      },
      onFocus: () => {
        activeView = appDef.id;
        syncTabAttributes(appDef.id);
      }
    });
    const st = windowManager.getWindowState(appDef.id);
    if (!st?.isOpen) {
      const panel = document.getElementById(`panel-${appDef.id}`);
      if (panel) {
        panel.setAttribute('hidden', '');
        panel.setAttribute('aria-hidden', 'true');
      }
    }
  }
  windowManager.init();

  function openView(viewName, { focusTab = false, silent = false, snapZone } = {}) {
    if (!views[viewName]) return;
    const existing = windowManager.getWindowState(viewName);
    const alreadyVisible = Boolean(existing?.isOpen && !existing?.isMinimized);

    activeView = viewName;
    syncTabAttributes(viewName, { focusTab });

    windowManager.openWindow(viewName, { focus: true, snapZone });
    if (alreadyVisible) {
      void views[viewName].refresh?.();
    }

    if (!silent) {
      const meta = APP_MAP.get(viewName);
      a11y.announce(`Switched to ${meta?.title || meta?.label || viewName}.`, 'polite');
    }
  }

  function cycleTab(delta) {
    const idx = WORKSPACE_ORDER.indexOf(activeView);
    const nextIdx = idx >= 0
      ? (idx + delta + WORKSPACE_ORDER.length) % WORKSPACE_ORDER.length
      : (delta >= 0 ? 0 : WORKSPACE_ORDER.length - 1);
    openView(WORKSPACE_ORDER[nextIdx]);
  }

  const tabButtons = document.querySelectorAll('[role="tab"][data-view]');
  for (const btn of tabButtons) {
    btn.addEventListener('click', () => {
      const view = btn.getAttribute('data-view');
      if (view) openView(view);
    });
  }

  const commandPalette = createCommandPalette({
    a11y,
    onExecuted: async (result) => {
      const targetView = result?.navigateToView;
      if (targetView && views[targetView]) {
        openView(targetView, { silent: true });
      } else if (isWindowOpen(activeView)) {
        await views[activeView]?.refresh?.();
      }
    }
  });
  commandPalette.init();

  async function refreshDesktopAndOpenWindows() {
    const tasks = [
      api.getPrivacyAudit().then((audit) => {
        updatePrivacyBadge({
          telemetryEventsCount: audit?.telemetryEventsCount ?? 0,
          airGapMode: Boolean(audit?.settings?.airGapMode)
        });
      }),
      api.listProviders().then((data) => {
        const list = Array.isArray(data) ? data : (data?.providers || []);
        const enabled = list.find((p) => p.enabled && p.healthStatus !== 'open') || list[0];
        if (enabled) updateProviderBadge(enabled.name || enabled.id);
      })
    ];
    if (startMenu?.refreshDeskRoles) {
      tasks.push(startMenu.refreshDeskRoles());
    }
    for (const win of windowManager.getOpenWindows()) {
      const refreshFn = views[win.id]?.refresh;
      if (typeof refreshFn === 'function') {
        tasks.push(Promise.resolve(refreshFn()));
      }
    }
    await Promise.allSettled(tasks);
  }

  const desktop = createDesktop({
    apps: APP_REGISTRY,
    styleManager: sharedStyleManager,
    windowManager,
    themeRegistry,
    commandPalette,
    a11y,
    onRefreshDesktop: refreshDesktopAndOpenWindows,
    onNewDevFile: () => {
      openView('dev');
      window.requestAnimationFrame(() => {
        const input = document.getElementById('dev-new-path');
        if (input) {
          input.focus();
          input.select();
        }
      });
    }
  });

  taskbar = createTaskbar({
    windowManager,
    themeRegistry,
    a11y,
    onToggleStartMenu: () => startMenu?.toggle(),
    onToggleTimeline: toggleExecutionDrawer,
    onOpenView: (appId) => openView(appId)
  });

  startMenu = createStartMenu({
    apps: APP_REGISTRY,
    windowManager,
    themeRegistry,
    commandPalette,
    a11y,
    onOpenView: (appId) => openView(appId)
  });

  initShortcuts({
    switchTab: openView,
    cycleTab,
    saveActiveWorkspace: () => views[activeView]?.save?.(),
    runPrimaryAction: () => views[activeView]?.runPrimary?.(),
    commandPalette,
    a11y,
    themeRegistry,
    windowManager,
    desktop,
    taskbar,
    startMenu,
    isExecutionDrawerOpen,
    closeExecutionDrawer
  });

  desktop.init();
  taskbar.init();
  startMenu.init();

  window.addEventListener('jarvis:privacy-changed', (event) => {
    const detail = event?.detail || {};
    updatePrivacyBadge({
      telemetryEventsCount: detail.telemetryEventsCount ?? 0,
      airGapMode: Boolean(detail.airGapMode)
    });
  });

  window.addEventListener('jarvis:tile-four-split', (event) => {
    const ids = event?.detail?.ids;
    if (Array.isArray(ids) && ids.length > 0) {
      for (const id of ids) openAppWindow(id);
      windowManager.tileFourSplit(ids);
    }
  });

  subscribeEvents({
    'automation:step': (payload) => {
      commandPalette.handleSseStep(payload);
      openExecutionDrawer();
    },
    'training:progress': (payload) => views.ai.handleTrainingProgress(payload),
    'app:output': (payload) => views.system.handleAppOutput(payload),
    'app:exit': (payload) => views.system.handleAppExit(payload),
    'privacy:event': () => {
      api.getPrivacyAudit()
        .then((audit) => {
          updatePrivacyBadge({
            telemetryEventsCount: audit?.telemetryEventsCount ?? 0,
            airGapMode: Boolean(audit?.settings?.airGapMode)
          });
        })
        .catch(() => {});
      if (isWindowOpen('system')) {
        void views.system.refresh();
      }
    },
    'manager:mission': () => {
      if (isWindowOpen('system')) {
        void views.system.refreshManagerAndCompanion();
      }
      if (isWindowOpen('companion')) {
        void views.companion.refresh();
      }
    },
    'companion:event': () => {
      if (isWindowOpen('system')) {
        void views.system.refreshManagerAndCompanion();
      }
      if (isWindowOpen('companion')) {
        void views.companion.refresh();
      }
    },
    'vault:config_updated': () => {
      if (isWindowOpen('vault')) void views.vault.refresh();
      if (isWindowOpen('multios')) void views.multios.refresh();
    },
    'vault:blocked': () => {
      if (isWindowOpen('vault')) void views.vault.refresh();
      if (isWindowOpen('multios')) void views.multios.refresh();
    },
    'vault:permission_requested': () => {
      if (isWindowOpen('vault')) void views.vault.refresh();
      if (isWindowOpen('multios')) void views.multios.refresh();
    },
    'vault:permission_resolved': () => {
      if (isWindowOpen('vault')) void views.vault.refresh();
      if (isWindowOpen('multios')) void views.multios.refresh();
    },
    'multios:state_changed': (payload) => {
      if (payload && typeof payload === 'object' && payload.deskMode) {
        window.dispatchEvent(new CustomEvent('jarvis:desk-state-changed', { detail: payload }));
      } else {
        void startMenu.refreshDeskRoles();
        if (isWindowOpen('multios')) void views.multios.refresh();
      }
    }
  });

  // Initial boot state: desktop wallpaper, 9 shortcut icons, bottom taskbar (no pre-opened windows).
  syncTabAttributes('dev');
  taskbar.renderWindows();

  Promise.allSettled([
    api.getPrivacyAudit().then((audit) => {
      updatePrivacyBadge({
        telemetryEventsCount: audit?.telemetryEventsCount ?? 0,
        airGapMode: Boolean(audit?.settings?.airGapMode)
      });
    }),
    api.listProviders().then((data) => {
      const list = Array.isArray(data) ? data : (data?.providers || []);
      const enabled = list.find((p) => p.enabled && p.healthStatus !== 'open') || list[0];
      if (enabled) updateProviderBadge(enabled.name || enabled.id);
    }),
    api.listAutomationRuns().then((data) => {
      const runs = Array.isArray(data) ? data : (data?.runs || []);
      if (runs.length > 0) {
        const latest = runs[0];
        let steps = latest.steps;
        if (!Array.isArray(steps) && typeof latest.steps_json === 'string') {
          try {
            steps = JSON.parse(latest.steps_json);
          } catch {
            steps = [];
          }
        }
        renderAutomationSteps(stepsListEl, runStatusEl, {
          steps: Array.isArray(steps) ? steps : [],
          runStatus: latest.status || 'completed',
          summary: latest.summary || ''
        });
      }
    })
  ]);
}

bootstrap();
