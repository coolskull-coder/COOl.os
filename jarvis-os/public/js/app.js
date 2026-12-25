// Jarvis OS — Desktop Shell, Floating Window Manager & Accessible Workstation Bootstrapping
import { api, subscribeEvents } from './api.js';
import { createA11yManager, trapFocusKeydown } from './a11y.js';
import { createCommandPalette, renderAutomationSteps } from './command-palette.js';
import { initShortcuts, WORKSPACE_ORDER } from './shortcuts.js';
import { sharedStyleManager } from './style-rules.js';
import { createThemeRegistry } from './theme-registry.js';
import { HACKER_MODE_DEFINITION } from './modes/hacker-mode.js';
import { createWindowManager } from './window-manager.js';
import { createDesktop } from './desktop.js';
import { createTaskbar } from './taskbar.js';
import { createStartMenu } from './start-menu.js';
import { createNotificationCenter } from './notifications-center.js';
import { createQuickLookModal } from './views/quick-look-view.js';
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
import { createClockView, APP_META as CLOCK_META } from './views/clock-view.js';
import { createCalendarView, APP_META as CALENDAR_META } from './views/calendar-view.js';
import { createClipboardView, APP_META as CLIPBOARD_META } from './views/clipboard-view.js';
import { createCaptureView, APP_META as CAPTURE_META } from './views/capture-view.js';
import { createTrashView, APP_META as TRASH_META } from './views/trash-view.js';
import { createArchiveView, APP_META as ARCHIVE_META } from './views/archive-view.js';
import { createTaskManagerView, APP_META as TASKMGR_META } from './views/task-manager-view.js';
import { createBriefView, APP_META as BRIEF_META } from './views/brief-view.js';
import { createBackupView, APP_META as BACKUP_META } from './views/backup-view.js';
import { createRecallView, APP_META as RECALL_META } from './views/recall-view.js';
import { createSecretsVaultView, APP_META as SECRETS_VAULT_META } from './views/secrets-vault-view.js';
import { createSyncView, APP_META as SYNC_META } from './views/sync-view.js';

const DESKTOP_APP_REGISTRY = [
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

const APP_REGISTRY = [
  ...DESKTOP_APP_REGISTRY,
  CLOCK_META,
  CALENDAR_META,
  CLIPBOARD_META,
  CAPTURE_META,
  TRASH_META,
  ARCHIVE_META,
  TASKMGR_META,
  BRIEF_META,
  BACKUP_META,
  RECALL_META,
  SECRETS_VAULT_META,
  SYNC_META
];

const APP_MAP = new Map(APP_REGISTRY.map((app) => [app.id, app]));

const SHORTCUTS_LIST = [
  { keys: 'Ctrl+K / Ctrl+Shift+P', category: 'Shell', action: 'Open Command Palette, Search, Math & Quick Actions' },
  { keys: 'Ctrl+/', category: 'Shell', action: 'Toggle Keyboard Shortcut Cheat Sheet' },
  { keys: 'F1 / Alt+A', category: 'Accessibility', action: 'Toggle Accessibility & Theme Modal' },
  { keys: 'Alt+H', category: 'Accessibility', action: 'Toggle High-Contrast Theme' },
  { keys: 'Alt+M', category: 'Desktop', action: 'Toggle Windows 11 / Hacker Mode' },
  { keys: 'Alt+V', category: 'Daily Apps', action: 'Open Clipboard History' },
  { keys: 'Alt+1 .. Alt+7', category: 'Workspaces', action: 'Open / Focus Core Workspace Window (1-7)' },
  { keys: 'Alt+ArrowRight / Alt+PageDown', category: 'Workspaces', action: 'Cycle to Next Workspace Window' },
  { keys: 'Alt+ArrowLeft / Alt+PageUp', category: 'Workspaces', action: 'Cycle to Previous Workspace Window' },
  { keys: 'Ctrl+Alt+ArrowLeft / Right', category: 'Window Snap', action: 'Snap Focused Window Left / Right Half' },
  { keys: 'Ctrl+Alt+ArrowUp / Down', category: 'Window Snap', action: 'Maximize / Restore Focused Window' },
  { keys: 'Ctrl+Alt+1 .. 4', category: 'Virtual Desktops', action: 'Switch to Virtual Desktop 1-4' },
  { keys: 'Ctrl+Alt+Shift+1 .. 4', category: 'Virtual Desktops', action: 'Move Focused Window to Virtual Desktop 1-4' },
  { keys: 'Space (Explorer / Dev file)', category: 'Files', action: 'Open Quick Look File Preview Modal' },
  { keys: 'Ctrl+S', category: 'Workspaces', action: 'Save Active Workspace' },
  { keys: 'Ctrl+Enter', category: 'Workspaces', action: 'Execute Primary Action / Command' },
  { keys: 'Escape', category: 'Overlay', action: 'Close Active Modal / Flyout in Priority Order' }
];

function createShortcutsModal({ a11y }) {
  const modalEl = document.getElementById('shortcuts-modal');
  const closeBtn = document.getElementById('shortcuts-close-btn');
  const searchInput = document.getElementById('shortcuts-search-input');
  const tbodyEl = document.getElementById('shortcuts-table-body');
  let lastFocused = null;

  function renderRows(filter = '') {
    if (!tbodyEl) return;
    const term = String(filter || '').trim().toLowerCase();
    tbodyEl.textContent = '';
    const rows = SHORTCUTS_LIST.filter((item) => {
      if (!term) return true;
      return `${item.keys} ${item.category} ${item.action}`.toLowerCase().includes(term);
    });
    if (rows.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 3;
      td.className = 'muted';
      td.textContent = 'No matching shortcuts.';
      tr.appendChild(td);
      tbodyEl.appendChild(tr);
      return;
    }
    for (const row of rows) {
      const tr = document.createElement('tr');
      const kTd = document.createElement('td');
      kTd.className = 'mono';
      kTd.textContent = row.keys;
      const cTd = document.createElement('td');
      const pill = document.createElement('span');
      pill.className = 'pill';
      pill.textContent = row.category;
      cTd.appendChild(pill);
      const aTd = document.createElement('td');
      aTd.textContent = row.action;
      tr.append(kTd, cTd, aTd);
      tbodyEl.appendChild(tr);
    }
  }

  function isOpen() {
    return Boolean(modalEl && !modalEl.hasAttribute('hidden'));
  }

  function openModal() {
    if (!modalEl || isOpen()) return;
    lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (searchInput) searchInput.value = '';
    renderRows('');
    modalEl.removeAttribute('hidden');
    searchInput?.focus();
    a11y?.announce?.('Keyboard shortcut cheat sheet opened.', 'polite');
  }

  function closeModal() {
    if (!modalEl || !isOpen()) return;
    modalEl.setAttribute('hidden', '');
    if (lastFocused && typeof lastFocused.focus === 'function') {
      lastFocused.focus();
    }
    lastFocused = null;
    a11y?.announce?.('Keyboard shortcut cheat sheet closed.', 'polite');
  }

  function toggleModal() {
    if (isOpen()) closeModal();
    else openModal();
  }

  function init() {
    renderRows('');
    closeBtn?.addEventListener('click', closeModal);
    modalEl?.addEventListener('click', (event) => {
      if (event.target === modalEl) closeModal();
    });
    modalEl?.addEventListener('keydown', (event) => {
      trapFocusKeydown(event, modalEl);
    });
    searchInput?.addEventListener('input', () => {
      renderRows(searchInput.value);
    });
  }

  return { init, isOpen, openModal, closeModal, toggleModal };
}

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

  const quickLookModal = createQuickLookModal({ a11y });
  quickLookModal.init();

  const shortcutsModal = createShortcutsModal({ a11y });
  shortcutsModal.init();

  const basicApps = createBasicAppsViews({
    a11y,
    onOpenApp: (id) => openView(id),
    onQuickLook: (relPath) => quickLookModal.previewPath(relPath)
  });

  const views = {
    dev: createDevView({
      a11y,
      onQuickLook: (relPath) => quickLookModal.previewPath(relPath)
    }),
    designer: createDesignerView({ a11y }),
    office: createOfficeView({ a11y }),
    security: createSecurityView({ a11y }),
    ai: createAiView({ a11y, onProviderStatus: updateProviderBadge }),
    system: createSystemView({ a11y, onPrivacyStatus: updatePrivacyBadge }),
    multios: createMultiOsView({ a11y }),
    vault: createVaultView({ a11y }),
    companion: createCompanionView({ a11y }),
    ...basicApps,
    clock: createClockView({ a11y }),
    calendar: createCalendarView({ a11y }),
    clipboard: createClipboardView({ a11y }),
    capture: createCaptureView({ a11y }),
    trash: createTrashView({ a11y }),
    archive: createArchiveView({ a11y }),
    brief: createBriefView({ a11y, onOpenView: (id) => openView(id) }),
    backup: createBackupView({ a11y }),
    recall: createRecallView({
      a11y,
      onJump: (jumpTarget) => {
        const str = String(jumpTarget || '');
        if (str.startsWith('dev:')) {
          const relPath = str.slice(4);
          if (relPath) quickLookModal.previewPath(relPath);
          else openView('dev');
        } else {
          const viewId = str.split(':')[0];
          if (views[viewId]) openView(viewId);
        }
      }
    }),
    'secrets-vault': createSecretsVaultView({ a11y }),
    sync: createSyncView({ a11y })
  };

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

  views.taskmanager = createTaskManagerView({ a11y, windowManager });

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
    apps: APP_REGISTRY,
    onOpenApp: (appId) => openView(appId),
    onQuickLook: (relPath) => quickLookModal.previewPath(relPath),
    onQuickActionExecuted: (res) => {
      if (res?.intent?.startsWith('settings.')) {
        void notificationCenter.refresh();
      } else if (res?.intent?.startsWith('clock.') && isWindowOpen('clock')) {
        void views.clock.refresh();
      } else if (res?.intent?.startsWith('calendar.') && isWindowOpen('calendar')) {
        void views.calendar.refresh();
      } else if (res?.intent === 'backup.create' && isWindowOpen('backup')) {
        void views.backup.refresh();
      }
    },
    onClientDirective: (directive) => {
      if (!directive) return;
      if (directive.type === 'snap' && directive.zone) {
        const fid = windowManager.getFocusedWindowId();
        if (fid) windowManager.snapWindow(fid, directive.zone);
      } else if (directive.type === 'workspace' && directive.workspace) {
        windowManager.switchWorkspace(directive.workspace);
      } else if (directive.type === 'open-window' && directive.windowId && views[directive.windowId]) {
        openView(directive.windowId);
      } else if (directive.type === 'lock-vault' && isWindowOpen('secrets-vault')) {
        void views['secrets-vault'].refresh();
      }
    },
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
    apps: DESKTOP_APP_REGISTRY,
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

  const notificationCenter = createNotificationCenter({
    a11y,
    onOpenView: (appId) => {
      if (appId && views[appId]) openView(appId);
    }
  });

  taskbar = createTaskbar({
    windowManager,
    themeRegistry,
    a11y,
    onToggleStartMenu: () => startMenu?.toggle(),
    onToggleTimeline: toggleExecutionDrawer,
    onOpenView: (appId) => openView(appId),
    onOpenShortcuts: () => shortcutsModal.openModal()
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
    notificationCenter,
    shortcutsModal,
    quickLookModal,
    isExecutionDrawerOpen,
    closeExecutionDrawer
  });

  desktop.init();
  taskbar.init();
  startMenu.init();
  notificationCenter.init();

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
      for (const id of ids) openView(id);
      windowManager.tileFourSplit(ids);
    }
  });

  window.addEventListener('online', () => {
    void views.sync?.flushOfflineQueue?.();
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
    },
    'daily:quick_settings': (payload) => {
      notificationCenter.syncQuickSettings(payload);
    },
    'daily:notification': (payload) => {
      notificationCenter.handleSseNotification(payload);
      if (isWindowOpen('brief')) void views.brief.refresh();
    },
    'daily:clock_tick': () => {
      if (isWindowOpen('clock')) void views.clock.refresh();
    },
    'daily:calendar_changed': () => {
      if (isWindowOpen('calendar')) void views.calendar.refresh();
      if (isWindowOpen('brief')) void views.brief.refresh();
    },
    'daily:clipboard': () => {
      if (isWindowOpen('clipboard')) void views.clipboard.refresh();
    },
    'daily:capture': () => {
      if (isWindowOpen('capture')) void views.capture.refresh();
    },
    'daily:trash': () => {
      if (isWindowOpen('trash')) void views.trash.refresh();
      if (isWindowOpen('explorer')) void views.explorer.refresh();
      if (isWindowOpen('dev')) void views.dev.refresh();
    },
    'daily:archive': () => {
      if (isWindowOpen('archive')) void views.archive.refresh();
      if (isWindowOpen('explorer')) void views.explorer.refresh();
    },
    'daily:backup_created': () => {
      if (isWindowOpen('backup')) void views.backup.refresh();
      if (isWindowOpen('brief')) void views.brief.refresh();
    },
    'daily:backup_restored': () => {
      if (isWindowOpen('backup')) void views.backup.refresh();
      if (isWindowOpen('explorer')) void views.explorer.refresh();
      if (isWindowOpen('dev')) void views.dev.refresh();
    },
    'daily:recall_indexed': () => {
      if (isWindowOpen('recall')) void views.recall.refresh();
    },
    'daily:personal_vault': () => {
      if (isWindowOpen('secrets-vault')) void views['secrets-vault'].refresh();
    },
    'daily:sync': () => {
      if (isWindowOpen('sync')) void views.sync.refresh();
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
