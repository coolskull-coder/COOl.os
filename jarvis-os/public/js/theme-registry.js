// Jarvis OS — Switchable Workspace Mode & Theme Foundation Registry

const WIN11_MODE_DEFINITION = {
  id: 'win11',
  label: 'Windows 11',
  shortLabel: 'Win11',
  description: 'Windows 11 Fluent Mica desktop workspace',
  onActivate() {},
  onDeactivate() {}
};

export function createThemeRegistry({
  a11y = null,
  storageKey = 'jarvis.workspaceMode',
  defaultMode = 'win11'
} = {}) {
  const modes = new Map();
  modes.set(WIN11_MODE_DEFINITION.id, WIN11_MODE_DEFINITION);

  let activeModeId = defaultMode;

  function readStoredMode() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem(storageKey);
      }
    } catch {
      return null;
    }
    return null;
  }

  function writeStoredMode(modeId) {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(storageKey, modeId);
      }
    } catch {
      // Ignore storage quota or private browsing errors
    }
  }

  function registerWorkspaceMode(modeDef) {
    if (!modeDef || !modeDef.id) {
      throw new Error('Workspace mode definition requires an id.');
    }
    modes.set(String(modeDef.id), {
      id: String(modeDef.id),
      label: modeDef.label || String(modeDef.id),
      shortLabel: modeDef.shortLabel || modeDef.label || String(modeDef.id),
      description: modeDef.description || '',
      onActivate: typeof modeDef.onActivate === 'function' ? modeDef.onActivate : () => {},
      onDeactivate: typeof modeDef.onDeactivate === 'function' ? modeDef.onDeactivate : () => {}
    });
    return modes.get(String(modeDef.id));
  }

  function getWorkspaceMode() {
    return activeModeId;
  }

  function listWorkspaceModes() {
    return Array.from(modes.values()).map((m) => ({
      id: m.id,
      label: m.label,
      shortLabel: m.shortLabel,
      description: m.description
    }));
  }

  function setWorkspaceMode(modeId, { persist = true, announce = true } = {}) {
    const resolvedId = modes.has(modeId) ? modeId : (modes.has(defaultMode) ? defaultMode : WIN11_MODE_DEFINITION.id);
    const prevDef = modes.get(activeModeId);
    const nextDef = modes.get(resolvedId);

    if (prevDef && prevDef.id !== resolvedId) {
      try {
        prevDef.onDeactivate({ mode: prevDef.id, nextMode: resolvedId, a11y });
      } catch {
        // Keep mode switch resilient
      }
    }

    activeModeId = resolvedId;
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.dataset.workspaceMode = resolvedId;
    }

    if (nextDef) {
      try {
        nextDef.onActivate({ mode: resolvedId, previousMode: prevDef?.id || null, a11y });
      } catch {
        // Keep mode switch resilient
      }
    }

    if (persist) {
      writeStoredMode(resolvedId);
    }

    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('jarvis:workspace-mode-changed', {
          detail: {
            mode: resolvedId,
            definition: nextDef
              ? {
                  id: nextDef.id,
                  label: nextDef.label,
                  shortLabel: nextDef.shortLabel,
                  description: nextDef.description
                }
              : null
          }
        })
      );
    }

    if (announce && a11y?.announce) {
      a11y.announce(`Workspace mode switched to ${nextDef?.label || resolvedId}.`, 'polite');
    }

    return resolvedId;
  }

  function toggleWorkspaceMode() {
    const registeredIds = Array.from(modes.keys());
    if (registeredIds.length <= 1) {
      return setWorkspaceMode(activeModeId, { persist: true, announce: true });
    }
    const currentIdx = registeredIds.indexOf(activeModeId);
    const nextId = registeredIds[(currentIdx + 1) % registeredIds.length];
    return setWorkspaceMode(nextId, { persist: true, announce: true });
  }

  function init() {
    const stored = readStoredMode();
    const initial = stored && modes.has(stored) ? stored : defaultMode;
    return setWorkspaceMode(initial, { persist: false, announce: false });
  }

  return {
    init,
    registerWorkspaceMode,
    getWorkspaceMode,
    setWorkspaceMode,
    toggleWorkspaceMode,
    listWorkspaceModes
  };
}
