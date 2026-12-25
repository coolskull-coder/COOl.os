// Jarvis OS — Windows 11-Style Start Menu, Search Filter, Desk Roles & Continuity Actions
import { api, requestJson } from './api.js';

const DEFAULT_APPS = [
  { id: 'dev', label: 'Dev', keywords: ['developer', 'code', 'editor', 'node', 'python', 'files'] },
  { id: 'designer', label: 'Designer', keywords: ['artboard', 'svg', 'css', 'grid', 'layout'] },
  { id: 'office', label: 'Office', keywords: ['document', 'markdown', 'spreadsheet', 'csv', 'brief'] },
  { id: 'security', label: 'Security', keywords: ['audit', 'ports', 'headers', 'csp', 'crypto', 'jwt'] },
  { id: 'ai', label: 'AI & Training', keywords: ['providers', 'sarvam', 'krutrim', 'local', 'lora', 'models'] },
  { id: 'system', label: 'System & Apps', keywords: ['health', 'telemetry', 'external', 'processes'] },
  { id: 'multios', label: '4-Split Multi-OS', keywords: ['windows', 'linux', 'mobile', 'raspberry', 'split'] },
  { id: 'vault', label: 'Privacy Vault', keywords: ['permission', 'payment', 'upi', 'personal', 'lock'] },
  { id: 'companion', label: 'Phone Companion', keywords: ['mobile', 'failover', 'continuity', 'pair'] },
  { id: 'explorer', label: 'File Explorer', keywords: ['files', 'folders', 'explorer', 'vault'] },
  { id: 'terminal', label: 'Terminal', keywords: ['shell', 'cmd', 'powershell', 'bash', 'cli'] },
  { id: 'notepad', label: 'Notepad', keywords: ['notes', 'text', 'editor'] },
  { id: 'calculator', label: 'Calculator', keywords: ['calc', 'math'] },
  { id: 'brave', label: 'Brave Browser', keywords: ['browser', 'web', 'brave', 'privacy'] },
  { id: 'tor', label: 'Tor Browser', keywords: ['browser', 'tor', 'onion', 'anonymous'] },
  { id: 'clock', label: 'Clock', keywords: ['clock', 'world', 'timezone', 'alarm', 'timer', 'stopwatch'] },
  { id: 'calendar', label: 'Calendar', keywords: ['calendar', 'events', 'schedule', 'tasks', 'reminders', 'todo'] },
  { id: 'clipboard', label: 'Clipboard', keywords: ['clipboard', 'copy', 'paste', 'history', 'ring', 'pin'] },
  { id: 'capture', label: 'Capture', keywords: ['screenshot', 'capture', 'annotate', 'png', 'canvas', 'draw'] },
  { id: 'trash', label: 'Trash', keywords: ['trash', 'recycle', 'bin', 'delete', 'restore', 'purge'] },
  { id: 'archive', label: 'Archive', keywords: ['archive', 'zip', 'compress', 'extract', 'unzip'] },
  { id: 'taskmanager', label: 'Task Manager', keywords: ['task', 'manager', 'cpu', 'ram', 'memory', 'processes', 'monitor', 'kill'] },
  { id: 'brief', label: 'Morning Brief', keywords: ['brief', 'morning', 'weather', 'agenda', 'tasks', 'summary'] },
  { id: 'backup', label: 'Backups', keywords: ['backup', 'snapshot', 'restore', 'diff', 'checksum', 'retention'] },
  { id: 'recall', label: 'Semantic Recall', keywords: ['recall', 'semantic', 'search', 'memory', 'bm25', 'trigram', 'context'] },
  { id: 'secrets-vault', label: 'Personal Vault', keywords: ['vault', 'secrets', 'password', 'totp', '2fa', 'passkey', 'credentials'] },
  { id: 'sync', label: 'Local Sync', keywords: ['sync', 'export', 'import', 'offline', 'bundle', 'merge', 'queue'] }
];

const DESK_ROLES = [
  { id: 'dev', label: 'Developer' },
  { id: 'new-dev', label: 'New-Dev Friendly' },
  { id: 'hacker', label: 'Ethical Hacker' },
  { id: 'office', label: 'Office Worker' }
];

export function createStartMenu({
  apps,
  windowManager,
  themeRegistry,
  commandPalette,
  a11y,
  onOpenView
} = {}) {
  const menuEl = document.getElementById('start-menu');
  const startBtn = document.getElementById('btn-start-menu');
  const searchInput = document.getElementById('start-menu-search');
  const pinnedEl = document.getElementById('start-menu-pinned');
  const deskRolesEl = document.getElementById('start-menu-desk-roles');
  const failoverBtn = document.getElementById('start-failover-btn');
  const showDesktopBtn = document.getElementById('start-show-desktop-btn');
  const modeToggleBtn = document.getElementById('start-mode-toggle-btn');
  const powerStatusEl = document.getElementById('start-power-status');

  const appCatalog = Array.isArray(apps) && apps.length > 0 ? apps : DEFAULT_APPS;
  let activeDeskMode = 'dev';
  let initialized = false;

  async function fetchMultiosState() {
    if (typeof api.getMultiosState === 'function') {
      return api.getMultiosState();
    }
    return requestJson('/api/multios/state');
  }

  async function patchMultiosState(patch) {
    if (typeof api.updateMultiosState === 'function') {
      return api.updateMultiosState(patch);
    }
    return requestJson('/api/multios/state', { method: 'PATCH', body: patch });
  }

  function isOpen() {
    return Boolean(menuEl && !menuEl.hasAttribute('hidden'));
  }

  function launchApp(appId) {
    close();
    if (typeof onOpenView === 'function') {
      onOpenView(appId);
    } else {
      windowManager?.openWindow?.(appId);
    }
  }

  function launchCommandPalette() {
    close();
    commandPalette?.openModal?.();
  }

  function renderPinnedItems() {
    if (!pinnedEl) return;
    pinnedEl.textContent = '';

    const items = [
      ...appCatalog.map((app) => ({
        id: app.id,
        label: app.label || app.id,
        keywords: Array.isArray(app.keywords) ? app.keywords : [],
        isCommandPalette: false
      })),
      {
        id: 'command-palette',
        label: 'Command Palette',
        keywords: ['command', 'palette', 'automate', 'ctrl+k', 'shortcut'],
        isCommandPalette: true
      }
    ];

    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'start-pinned-btn';
      btn.dataset.searchText = [item.label, item.id, ...item.keywords].join(' ').toLowerCase();

      if (item.isCommandPalette) {
        btn.dataset.startAction = 'command-palette';
      } else {
        btn.dataset.appId = item.id;
      }

      const labelSpan = document.createElement('span');
      labelSpan.textContent = item.label;
      btn.appendChild(labelSpan);

      if (item.isCommandPalette) {
        const kbd = document.createElement('kbd');
        kbd.className = 'kbd-chip';
        kbd.textContent = 'Ctrl+K';
        btn.appendChild(kbd);
      }

      btn.addEventListener('click', () => {
        if (item.isCommandPalette) {
          launchCommandPalette();
        } else {
          launchApp(item.id);
        }
      });

      pinnedEl.appendChild(btn);
    }
  }

  function filterPinned(query) {
    if (!pinnedEl) return;
    const term = String(query || '').trim().toLowerCase();
    const buttons = pinnedEl.querySelectorAll('button');

    for (const btn of buttons) {
      if (!term) {
        btn.hidden = false;
        continue;
      }
      const haystack = btn.dataset.searchText || (btn.textContent || '').toLowerCase();
      btn.hidden = !haystack.includes(term);
    }
  }

  function renderDeskRoles() {
    if (!deskRolesEl) return;
    deskRolesEl.textContent = '';

    for (const role of DESK_ROLES) {
      const isActive = role.id === activeDeskMode;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = isActive ? 'btn btn-primary btn-sm is-active' : 'btn btn-sm';
      btn.dataset.deskMode = role.id;
      btn.dataset.role = role.id;
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      btn.textContent = role.label;

      btn.addEventListener('click', async () => {
        try {
          const nextState = await patchMultiosState({ deskMode: role.id });
          activeDeskMode = nextState?.deskMode || role.id;
          renderDeskRoles();
          window.dispatchEvent(new CustomEvent('jarvis:desk-state-changed', { detail: nextState }));
          a11y?.announce?.(`Switched desk role to ${role.label}.`, 'polite');
        } catch (err) {
          a11y?.announce?.(`Failed to switch desk role: ${err.message}`, 'assertive');
        }
      });

      deskRolesEl.appendChild(btn);
    }
  }

  async function refreshDeskRoles() {
    try {
      const state = await fetchMultiosState();
      if (state?.deskMode) {
        activeDeskMode = state.deskMode;
      }
    } catch {
      // Keep last known activeDeskMode if offline or unready
    }
    renderDeskRoles();
  }

  function syncModeButtonLabel(mode) {
    if (!modeToggleBtn) return;
    const resolved = mode ||
      themeRegistry?.getWorkspaceMode?.() ||
      document.documentElement?.dataset?.workspaceMode ||
      'win11';
    modeToggleBtn.textContent = resolved === 'hacker' ? 'Switch to Win11' : 'Switch to Hacker Mode';
  }

  function open() {
    if (!menuEl) return;
    menuEl.removeAttribute('hidden');
    startBtn?.setAttribute('aria-expanded', 'true');
    if (searchInput) {
      searchInput.value = '';
      filterPinned('');
      searchInput.focus();
    }
    refreshDeskRoles();
    syncModeButtonLabel();
  }

  function close({ restoreFocus = false } = {}) {
    if (!menuEl || !isOpen()) return;
    menuEl.setAttribute('hidden', '');
    startBtn?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      startBtn?.focus();
    }
  }

  function toggle() {
    if (isOpen()) {
      close({ restoreFocus: true });
    } else {
      open();
    }
  }

  function init() {
    if (!initialized) {
      initialized = true;

      renderPinnedItems();
      renderDeskRoles();
      syncModeButtonLabel();

      searchInput?.addEventListener('input', () => {
        filterPinned(searchInput.value);
      });

      searchInput?.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        if (!pinnedEl) return;
        const firstVisible = Array.from(pinnedEl.querySelectorAll('button')).find(
          (btn) => !btn.hidden && !btn.hasAttribute('hidden')
        );
        if (firstVisible) {
          firstVisible.click();
        }
      });

      failoverBtn?.addEventListener('click', async () => {
        if (powerStatusEl) {
          powerStatusEl.textContent = 'Preparing continuity snapshot...';
        }
        try {
          const result = await api.prepareFailover({ reason: 'start-menu-failover' });
          if (powerStatusEl) {
            const label = result?.snapshotId || result?.id || 'synced';
            powerStatusEl.textContent = `Continuity Ready (${label})`;
          }
          a11y?.announce?.('Phone failover continuity snapshot ready.', 'polite');
        } catch (err) {
          if (powerStatusEl) {
            powerStatusEl.textContent = `Failover error: ${err.message}`;
          }
          a11y?.announce?.(`Failover preparation failed: ${err.message}`, 'assertive');
        }
      });

      showDesktopBtn?.addEventListener('click', () => {
        windowManager?.minimizeAll?.();
        close();
      });

      modeToggleBtn?.addEventListener('click', () => {
        themeRegistry?.toggleWorkspaceMode?.();
      });

      document.addEventListener('pointerdown', (event) => {
        if (!isOpen()) return;
        const target = event.target;
        if (
          target instanceof Node &&
          (menuEl?.contains(target) || startBtn?.contains(target))
        ) {
          return;
        }
        close();
      });

      window.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && isOpen()) {
          const higher = document.querySelector(
            '#command-palette-modal:not([hidden]), #a11y-modal:not([hidden]), #shortcuts-modal:not([hidden]), #quick-look-modal:not([hidden]), #desktop-context-menu:not([hidden]), #snap-layout-flyout:not([hidden]), #notification-center-flyout:not([hidden]), #quick-settings-flyout:not([hidden])'
          );
          if (higher) return;
          event.preventDefault();
          close({ restoreFocus: true });
        }
      });

      window.addEventListener('jarvis:desk-state-changed', (event) => {
        const nextMode = event?.detail?.deskMode;
        if (nextMode && nextMode !== activeDeskMode) {
          activeDeskMode = nextMode;
          renderDeskRoles();
        }
      });

      window.addEventListener('jarvis:workspace-mode-changed', (event) => {
        syncModeButtonLabel(event?.detail?.mode);
      });
    }

    refreshDeskRoles();
  }

  return {
    init,
    open,
    close,
    toggle,
    isOpen,
    refreshDeskRoles
  };
}
