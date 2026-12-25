// Jarvis OS — Accessibility Manager, Screen Reader Announcer & Focus Trap
import { api } from './api.js';

const DEFAULT_SETTINGS = {
  theme: 'slate',
  fontScale: 1,
  reducedMotion: false,
  screenReaderHints: true,
  keyboardMap: 'windows'
};

export function getFocusableElements(container) {
  if (!container) return [];
  const selectors = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])'
  ].join(',');
  return Array.from(container.querySelectorAll(selectors)).filter((el) => {
    return !el.hasAttribute('hidden') && el.offsetParent !== null;
  });
}

export function trapFocusKeydown(event, modalEl) {
  if (event.key !== 'Tab' || !modalEl || modalEl.hasAttribute('hidden')) return;
  const focusables = getFocusableElements(modalEl);
  if (focusables.length === 0) {
    event.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function createA11yManager() {
  let settings = { ...DEFAULT_SETTINGS };
  let lastFocusedBeforeModal = null;
  let saveSeq = 0;
  let saveChain = Promise.resolve();

  const politeEl = document.getElementById('sr-announcer-polite');
  const assertiveEl = document.getElementById('sr-announcer-assertive');
  const logEl = document.getElementById('a11y-announcement-log');
  const modalEl = document.getElementById('a11y-modal');
  const openBtn = document.getElementById('btn-a11y-panel');
  const closeBtn = document.getElementById('a11y-close-btn');
  const themeSelect = document.getElementById('a11y-theme-select');
  const fontScaleSelect = document.getElementById('a11y-font-scale-select');
  const reducedMotionToggle = document.getElementById('a11y-reduced-motion-toggle');
  const srHintsToggle = document.getElementById('a11y-sr-hints-toggle');

  function emitA11yChanged() {
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('jarvis:a11y-changed', { detail: { ...settings } }));
    }
  }

  function applySettingsToDom(next) {
    settings = { ...DEFAULT_SETTINGS, ...next };
    const root = document.documentElement;
    root.dataset.theme = settings.theme || 'slate';
    root.dataset.fontScale = String(settings.fontScale || 1);
    root.dataset.reducedMotion = settings.reducedMotion ? 'true' : 'false';

    if (themeSelect) themeSelect.value = settings.theme;
    if (fontScaleSelect) fontScaleSelect.value = String(settings.fontScale);
    if (reducedMotionToggle) reducedMotionToggle.checked = Boolean(settings.reducedMotion);
    if (srHintsToggle) srHintsToggle.checked = settings.screenReaderHints !== false;

    emitA11yChanged();
  }

  function announce(message, priority = 'polite', force = false) {
    const text = String(message || '').trim();
    if (!text) return;
    if (!force && settings.screenReaderHints === false) return;

    const target = priority === 'assertive' ? assertiveEl : politeEl;
    if (target) {
      target.textContent = '';
      window.setTimeout(() => {
        target.textContent = text;
      }, 10);
    }

    if (logEl) {
      const li = document.createElement('li');
      li.className = 'a11y-log-item';
      const ts = new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
      li.textContent = `[${ts}] ${text}`;
      logEl.prepend(li);
      while (logEl.children.length > 25) {
        logEl.removeChild(logEl.lastElementChild);
      }
    }
  }

  async function savePatch(patch, announceText) {
    const seq = ++saveSeq;
    applySettingsToDom({ ...settings, ...patch });
    saveChain = saveChain.then(async () => {
      try {
        const saved = await api.updateAccessibility(patch);
        if (seq === saveSeq && saved && typeof saved === 'object') {
          applySettingsToDom(saved);
        }
      } catch (err) {
        announce(`Failed to persist accessibility setting: ${err.message}`, 'assertive', true);
      }
    });
    await saveChain;
    if (announceText) {
      announce(announceText, 'polite', true);
    }
  }

  function isOpen() {
    return Boolean(modalEl && !modalEl.hasAttribute('hidden'));
  }

  function openModal() {
    if (!modalEl || isOpen()) return;
    lastFocusedBeforeModal = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modalEl.removeAttribute('hidden');
    if (themeSelect) {
      themeSelect.focus();
    } else if (closeBtn) {
      closeBtn.focus();
    }
    announce('Accessibility and keyboard shortcuts dialog opened.', 'polite');
  }

  function closeModal() {
    if (!modalEl || !isOpen()) return;
    modalEl.setAttribute('hidden', '');
    if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
      lastFocusedBeforeModal.focus();
    } else if (openBtn) {
      openBtn.focus();
    }
    lastFocusedBeforeModal = null;
    announce('Accessibility dialog closed.', 'polite');
  }

  function toggleModal() {
    if (isOpen()) {
      closeModal();
    } else {
      openModal();
    }
  }

  async function toggleHighContrast() {
    const nextTheme = settings.theme === 'high-contrast' ? 'slate' : 'high-contrast';
    await savePatch({ theme: nextTheme }, `Theme switched to ${nextTheme}.`);
  }

  async function init() {
    try {
      const initial = await api.getAccessibility();
      applySettingsToDom(initial);
    } catch {
      applySettingsToDom(DEFAULT_SETTINGS);
    }

    openBtn?.addEventListener('click', toggleModal);
    closeBtn?.addEventListener('click', closeModal);

    modalEl?.addEventListener('click', (event) => {
      if (event.target === modalEl) {
        closeModal();
      }
    });

    modalEl?.addEventListener('keydown', (event) => {
      trapFocusKeydown(event, modalEl);
    });

    themeSelect?.addEventListener('change', () => {
      savePatch({ theme: themeSelect.value }, `Theme changed to ${themeSelect.value}.`);
    });

    fontScaleSelect?.addEventListener('change', () => {
      const scale = Number(fontScaleSelect.value) || 1;
      savePatch({ fontScale: scale }, `Text scale set to ${Math.round(scale * 100)}%.`);
    });

    reducedMotionToggle?.addEventListener('change', () => {
      const reduced = Boolean(reducedMotionToggle.checked);
      savePatch({ reducedMotion: reduced }, `Reduced motion ${reduced ? 'enabled' : 'disabled'}.`);
    });

    srHintsToggle?.addEventListener('change', () => {
      const enabled = Boolean(srHintsToggle.checked);
      savePatch({ screenReaderHints: enabled }, `Screen reader hints ${enabled ? 'enabled' : 'disabled'}.`);
    });
  }

  async function updateSettings(patch = {}, announceText) {
    await savePatch(patch, announceText);
    return { ...settings };
  }

  return {
    init,
    announce,
    isOpen,
    openModal,
    closeModal,
    toggleModal,
    toggleHighContrast,
    updateSettings,
    getSettings: () => ({ ...settings })
  };
}
