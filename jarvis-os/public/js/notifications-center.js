// Jarvis OS — Notification Center, Toast Banners & Quick Settings Controller
import { api as defaultApi, requestJson } from './api.js';
import { sharedStyleManager as defaultStyleManager } from './style-rules.js';

const LOCAL_SYNTH_TRACKS = [
  { title: 'Jarvis Ambient — Calm Focus', baseHz: 220, harmonicHz: 330 },
  { title: 'Sovereign Lo-Fi Sine', baseHz: 196, harmonicHz: 293.66 },
  { title: 'Precision Pulse 96Hz', baseHz: 174.61, harmonicHz: 261.63 }
];

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

export function createNotificationCenter({
  a11y,
  api: injectedApi,
  sharedStyleManager: injectedStyleManager,
  onOpenView,
  onQuickSettingsChanged
} = {}) {
  const apiClient = injectedApi || defaultApi;
  const styleManager = injectedStyleManager || defaultStyleManager;

  let initialized = false;
  let currentSettings = {
    volume: 75,
    muted: false,
    brightness: 100,
    wifiEnabled: true,
    wifiNetwork: 'Jarvis-Local-WLAN',
    focusMode: false,
    mediaPlaying: false,
    mediaTrack: LOCAL_SYNTH_TRACKS[0].title,
    mediaPositionSec: 0,
    interfaces: []
  };
  let notificationsState = {
    notifications: [],
    unreadCount: 0,
    dndEnabled: false
  };

  // DOM references
  let notifyBtnEl = null;
  let notifyBadgeEl = null;
  let flyoutEl = null;
  let flyoutListEl = null;
  let flyoutUnreadPillEl = null;
  let flyoutDndPillEl = null;
  let flyoutMarkAllBtnEl = null;
  let flyoutClearBtnEl = null;
  let toastContainerEl = null;

  let qsFlyoutEl = null;
  let qsVolumeRangeEl = null;
  let qsMuteBtnEl = null;
  let qsBrightnessRangeEl = null;
  let qsWifiToggleEl = null;
  let qsDndToggleEl = null;
  let qsMediaPlayBtnEl = null;
  let qsMediaPrevBtnEl = null;
  let qsMediaNextBtnEl = null;
  let qsMediaTrackEl = null;
  let qsOpenClipboardBtnEl = null;
  let qsOpenSyncBtnEl = null;

  // Web Audio local generator state (zero network)
  let audioCtx = null;
  let synthGainNode = null;
  let synthOsc1 = null;
  let synthOsc2 = null;
  let trackIndex = 0;

  function fetchQuickSettings() {
    if (typeof apiClient.getQuickSettings === 'function') {
      return apiClient.getQuickSettings();
    }
    return requestJson('/api/daily/quick-settings');
  }

  function patchQuickSettings(patch) {
    if (typeof apiClient.updateQuickSettings === 'function') {
      return apiClient.updateQuickSettings(patch);
    }
    return requestJson('/api/daily/quick-settings', { method: 'PATCH', body: patch });
  }

  function fetchNotifications() {
    if (typeof apiClient.listNotifications === 'function') {
      return apiClient.listNotifications();
    }
    return requestJson('/api/daily/notifications');
  }

  function postMarkRead(id) {
    if (typeof apiClient.markNotificationRead === 'function') {
      return apiClient.markNotificationRead(id);
    }
    return requestJson(`/api/daily/notifications/${encodeURIComponent(id)}/read`, { method: 'POST', body: {} });
  }

  function postMarkAllRead() {
    if (typeof apiClient.markAllNotificationsRead === 'function') {
      return apiClient.markAllNotificationsRead();
    }
    return requestJson('/api/daily/notifications/read-all', { method: 'POST', body: {} });
  }

  function deleteNotification(id) {
    if (typeof apiClient.dismissNotification === 'function') {
      return apiClient.dismissNotification(id);
    }
    return requestJson(`/api/daily/notifications/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  function deleteAllNotifications() {
    if (typeof apiClient.clearNotifications === 'function') {
      return apiClient.clearNotifications();
    }
    return requestJson('/api/daily/notifications', { method: 'DELETE' });
  }

  function ensureAudioContext() {
    if (audioCtx) return audioCtx;
    if (typeof window === 'undefined') return null;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    try {
      audioCtx = new Ctor();
      return audioCtx;
    } catch {
      return null;
    }
  }

  function effectiveGain() {
    if (currentSettings.muted) return 0;
    const vol = Math.min(100, Math.max(0, Number(currentSettings.volume ?? 75)));
    return (vol / 100) * 0.08;
  }

  function stopAmbientSynth() {
    try {
      if (synthOsc1) {
        synthOsc1.stop();
        synthOsc1.disconnect();
      }
      if (synthOsc2) {
        synthOsc2.stop();
        synthOsc2.disconnect();
      }
      if (synthGainNode) {
        synthGainNode.disconnect();
      }
    } catch {
      // Ignore cleanup errors if context is suspended/closed
    } finally {
      synthOsc1 = null;
      synthOsc2 = null;
      synthGainNode = null;
    }
  }

  function syncAmbientSynth() {
    if (!currentSettings.mediaPlaying) {
      stopAmbientSynth();
      return;
    }
    const ctx = ensureAudioContext();
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      const track = LOCAL_SYNTH_TRACKS[trackIndex] || LOCAL_SYNTH_TRACKS[0];
      if (!synthGainNode) {
        synthGainNode = ctx.createGain();
        synthGainNode.gain.value = effectiveGain();
        synthGainNode.connect(ctx.destination);

        synthOsc1 = ctx.createOscillator();
        synthOsc1.type = 'sine';
        synthOsc1.frequency.value = track.baseHz;
        synthOsc1.connect(synthGainNode);
        synthOsc1.start();

        synthOsc2 = ctx.createOscillator();
        synthOsc2.type = 'triangle';
        synthOsc2.frequency.value = track.harmonicHz;
        synthOsc2.connect(synthGainNode);
        synthOsc2.start();
      } else {
        synthGainNode.gain.value = effectiveGain();
        if (synthOsc1) synthOsc1.frequency.value = track.baseHz;
        if (synthOsc2) synthOsc2.frequency.value = track.harmonicHz;
      }
    } catch {
      stopAmbientSynth();
    }
  }

  function playChime() {
    if (currentSettings.muted || currentSettings.focusMode) return;
    const ctx = ensureAudioContext();
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      const now = ctx.currentTime;
      const gain = ctx.createGain();
      const level = Math.max(0.01, effectiveGain() * 1.4);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(level, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
      gain.connect(ctx.destination);

      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(659.25, now + 0.12);
      osc.connect(gain);
      osc.start(now);
      osc.stop(now + 0.36);
    } catch {
      // Graceful fallback when AudioContext is blocked
    }
  }

  function applyBrightnessRule(brightness) {
    const pct = Math.min(100, Math.max(20, Number(brightness ?? 100)));
    if (!styleManager || typeof styleManager.setRule !== 'function') return;
    if (pct >= 100) {
      styleManager.deleteRule?.('.desktop-shell');
    } else {
      styleManager.setRule('.desktop-shell', `filter: brightness(${pct}%);`);
    }
  }

  function syncQuickSettings(settings) {
    if (!settings || typeof settings !== 'object') return;
    currentSettings = {
      ...currentSettings,
      ...settings
    };

    const idx = LOCAL_SYNTH_TRACKS.findIndex((t) => t.title === currentSettings.mediaTrack);
    if (idx >= 0) trackIndex = idx;

    applyBrightnessRule(currentSettings.brightness);
    syncAmbientSynth();

    if (qsVolumeRangeEl) {
      qsVolumeRangeEl.value = String(currentSettings.volume ?? 75);
    }
    if (qsMuteBtnEl) {
      qsMuteBtnEl.setAttribute('aria-pressed', currentSettings.muted ? 'true' : 'false');
      qsMuteBtnEl.textContent = currentSettings.muted ? 'Unmute' : 'Mute';
    }
    if (qsBrightnessRangeEl) {
      qsBrightnessRangeEl.value = String(currentSettings.brightness ?? 100);
    }
    if (qsWifiToggleEl) {
      const isWifi = Boolean(currentSettings.wifiEnabled);
      if (qsWifiToggleEl.tagName === 'INPUT') {
        qsWifiToggleEl.checked = isWifi;
      } else {
        qsWifiToggleEl.setAttribute('aria-checked', isWifi ? 'true' : 'false');
        const pill = qsWifiToggleEl.querySelector('.pill');
        if (pill) pill.textContent = isWifi ? 'On' : 'Off';
      }
    }
    if (qsDndToggleEl) {
      const isDnd = Boolean(currentSettings.focusMode);
      if (qsDndToggleEl.tagName === 'INPUT') {
        qsDndToggleEl.checked = isDnd;
      } else {
        qsDndToggleEl.setAttribute('aria-checked', isDnd ? 'true' : 'false');
        const pill = qsDndToggleEl.querySelector('.pill');
        if (pill) pill.textContent = isDnd ? 'On' : 'Off';
      }
    }
    if (qsMediaPlayBtnEl) {
      qsMediaPlayBtnEl.setAttribute('aria-pressed', currentSettings.mediaPlaying ? 'true' : 'false');
      qsMediaPlayBtnEl.textContent = currentSettings.mediaPlaying ? 'Pause' : 'Play';
    }
    if (qsMediaTrackEl) {
      qsMediaTrackEl.textContent = currentSettings.mediaTrack || LOCAL_SYNTH_TRACKS[0].title;
    }

    notificationsState.dndEnabled = Boolean(currentSettings.focusMode);
    renderBadgeAndHeader();
    onQuickSettingsChanged?.(currentSettings);
  }

  async function updateQuickSetting(patch, announceText) {
    try {
      const updated = await patchQuickSettings(patch);
      syncQuickSettings(updated);
      if (announceText) {
        a11y?.announce?.(announceText, 'polite');
      }
    } catch (err) {
      a11y?.announce?.(`Quick settings update failed: ${err.message}`, 'assertive');
    }
  }

  function ensureFlyoutDom() {
    if (!flyoutEl) return;
    if (flyoutListEl) return;

    flyoutEl.textContent = '';

    const header = makeEl('div', 'row-between');
    const titleWrap = makeEl('div', 'row-wrap');
    titleWrap.append(makeEl('strong', 'card-title', 'Notification Center'));
    flyoutUnreadPillEl = makeEl('span', 'pill mono', '0 unread');
    flyoutDndPillEl = makeEl('span', 'pill mono', 'DND Off');
    titleWrap.append(flyoutUnreadPillEl, flyoutDndPillEl);

    const actions = makeEl('div', 'row-wrap');
    flyoutMarkAllBtnEl = makeEl('button', 'btn btn-sm', 'Mark all read');
    flyoutMarkAllBtnEl.type = 'button';
    flyoutMarkAllBtnEl.id = 'notify-mark-all-btn';

    flyoutClearBtnEl = makeEl('button', 'btn btn-sm btn-danger', 'Clear all');
    flyoutClearBtnEl.type = 'button';
    flyoutClearBtnEl.id = 'notify-clear-all-btn';

    actions.append(flyoutMarkAllBtnEl, flyoutClearBtnEl);
    header.append(titleWrap, actions);

    flyoutListEl = makeEl('ul', 'list-stack');
    flyoutListEl.id = 'notification-center-list';
    flyoutListEl.setAttribute('aria-label', 'Notifications');

    flyoutEl.append(header, flyoutListEl);

    flyoutMarkAllBtnEl.addEventListener('click', async () => {
      try {
        await postMarkAllRead();
        await refresh();
        a11y?.announce?.('All notifications marked as read.', 'polite');
      } catch (err) {
        a11y?.announce?.(`Failed to mark all read: ${err.message}`, 'assertive');
      }
    });

    flyoutClearBtnEl.addEventListener('click', async () => {
      try {
        await deleteAllNotifications();
        await refresh();
        a11y?.announce?.('Notification center cleared.', 'polite');
      } catch (err) {
        a11y?.announce?.(`Failed to clear notifications: ${err.message}`, 'assertive');
      }
    });
  }

  function renderBadgeAndHeader() {
    const unread = Number(notificationsState.unreadCount ?? 0);
    const dnd = Boolean(notificationsState.dndEnabled ?? currentSettings.focusMode);

    if (notifyBadgeEl) {
      notifyBadgeEl.textContent = unread > 99 ? '99+' : String(unread);
      notifyBadgeEl.dataset.unread = String(unread);
      if (unread > 0) {
        notifyBadgeEl.removeAttribute('hidden');
      } else {
        notifyBadgeEl.setAttribute('hidden', '');
      }
    }

    if (notifyBtnEl) {
      notifyBtnEl.dataset.dnd = dnd ? 'true' : 'false';
      notifyBtnEl.setAttribute('aria-label', `Notifications (${unread} unread${dnd ? ', Do Not Disturb on' : ''})`);
    }

    if (flyoutUnreadPillEl) {
      flyoutUnreadPillEl.textContent = `${unread} unread`;
      flyoutUnreadPillEl.className = unread > 0 ? 'pill pill-warn mono' : 'pill mono';
    }

    if (flyoutDndPillEl) {
      flyoutDndPillEl.textContent = dnd ? 'DND On' : 'DND Off';
      flyoutDndPillEl.className = dnd ? 'pill pill-warn mono' : 'pill mono';
    }
  }

  function renderNotificationsList() {
    ensureFlyoutDom();
    renderBadgeAndHeader();
    if (!flyoutListEl) return;

    flyoutListEl.textContent = '';
    const items = Array.isArray(notificationsState.notifications) ? notificationsState.notifications : [];
    if (items.length === 0) {
      flyoutListEl.appendChild(makeEl('li', 'timeline-item', 'No notifications.'));
      return;
    }

    for (const item of items) {
      const li = makeEl('li', 'timeline-item stack-sm');
      li.dataset.notificationId = item.id;
      li.dataset.read = item.read ? 'true' : 'false';

      const top = makeEl('div', 'timeline-item-header');
      const title = makeEl('span', 'timeline-title', item.title);
      const meta = makeEl('div', 'row-wrap');
      meta.append(makeEl('span', 'pill mono', item.source));
      if (!item.read) {
        meta.append(makeEl('span', 'pill pill-warn mono', 'unread'));
      }
      if (item.suppressedByDnd) {
        meta.append(makeEl('span', 'pill mono', 'DND'));
      }
      top.append(title, meta);

      const body = makeEl('div', 'timeline-detail', item.body || '');
      const actions = makeEl('div', 'row-wrap');

      if (!item.read) {
        const readBtn = makeEl('button', 'btn btn-sm', 'Mark read');
        readBtn.type = 'button';
        readBtn.addEventListener('click', async () => {
          try {
            await postMarkRead(item.id);
            await refresh();
          } catch (err) {
            a11y?.announce?.(`Failed to mark read: ${err.message}`, 'assertive');
          }
        });
        actions.appendChild(readBtn);
      }

      if (item.actionView && typeof onOpenView === 'function') {
        const openBtn = makeEl('button', 'btn btn-primary btn-sm', `Open ${item.actionView}`);
        openBtn.type = 'button';
        openBtn.addEventListener('click', () => {
          close();
          onOpenView(item.actionView);
        });
        actions.appendChild(openBtn);
      }

      const dismissBtn = makeEl('button', 'btn btn-sm btn-danger', 'Dismiss');
      dismissBtn.type = 'button';
      dismissBtn.addEventListener('click', async () => {
        try {
          await deleteNotification(item.id);
          await refresh();
        } catch (err) {
          a11y?.announce?.(`Failed to dismiss notification: ${err.message}`, 'assertive');
        }
      });
      actions.appendChild(dismissBtn);

      li.append(top, body, actions);
      flyoutListEl.appendChild(li);
    }
  }

  function showToastBanner(notification) {
    if (!toastContainerEl || !notification) return;
    if (currentSettings.focusMode || notificationsState.dndEnabled) return;

    const toast = makeEl('div', 'toast-banner card stack-sm');
    toast.setAttribute('role', 'status');
    toast.dataset.notificationId = notification.id;

    const top = makeEl('div', 'row-between');
    top.append(
      makeEl('strong', 'card-title', notification.title),
      makeEl('span', 'pill mono', notification.source || 'system')
    );

    const body = makeEl('div', 'small-note', notification.body || '');
    const actions = makeEl('div', 'row-wrap');

    if (notification.actionView && typeof onOpenView === 'function') {
      const openBtn = makeEl('button', 'btn btn-primary btn-sm', `Open ${notification.actionView}`);
      openBtn.type = 'button';
      openBtn.addEventListener('click', () => {
        toast.remove();
        onOpenView(notification.actionView);
      });
      actions.appendChild(openBtn);
    }

    const closeBtn = makeEl('button', 'btn btn-sm', 'Dismiss');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => toast.remove());
    actions.appendChild(closeBtn);

    toast.append(top, body, actions);
    toastContainerEl.appendChild(toast);

    while (toastContainerEl.children.length > 4) {
      toastContainerEl.firstElementChild?.remove();
    }

    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        toast.remove();
      }, 4500);
    }
  }

  function handleSseNotification(payload) {
    if (!payload || typeof payload !== 'object') return;
    const ntf = payload.notification || payload;
    if (!ntf || !ntf.id) {
      void refresh();
      return;
    }

    const existingIdx = notificationsState.notifications.findIndex((n) => n.id === ntf.id);
    if (existingIdx >= 0) {
      notificationsState.notifications[existingIdx] = ntf;
    } else {
      notificationsState.notifications.unshift(ntf);
    }
    if (payload.unreadCount !== undefined) {
      notificationsState.unreadCount = Number(payload.unreadCount) || 0;
    } else {
      notificationsState.unreadCount = notificationsState.notifications.filter((n) => !n.read).length;
    }
    if (payload.dndEnabled !== undefined) {
      notificationsState.dndEnabled = Boolean(payload.dndEnabled);
    }

    renderNotificationsList();

    const shouldShowBanner = payload.showBanner !== undefined
      ? Boolean(payload.showBanner)
      : (!ntf.suppressedByDnd && !currentSettings.focusMode);

    if (shouldShowBanner) {
      showToastBanner(ntf);
      playChime();
    }
  }

  function isOpen() {
    return Boolean(flyoutEl && !flyoutEl.hasAttribute('hidden'));
  }

  function open() {
    if (!flyoutEl || isOpen()) return;
    ensureFlyoutDom();
    flyoutEl.removeAttribute('hidden');
    notifyBtnEl?.setAttribute('aria-expanded', 'true');
    void refresh();
  }

  function close({ restoreFocus = false } = {}) {
    if (!flyoutEl || !isOpen()) return;
    flyoutEl.setAttribute('hidden', '');
    notifyBtnEl?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      notifyBtnEl?.focus();
    }
  }

  function toggle() {
    if (isOpen()) {
      close({ restoreFocus: true });
    } else {
      open();
    }
  }

  async function refresh() {
    const [qsRes, ntfRes] = await Promise.allSettled([
      fetchQuickSettings(),
      fetchNotifications()
    ]);

    if (qsRes.status === 'fulfilled' && qsRes.value) {
      syncQuickSettings(qsRes.value);
    }
    if (ntfRes.status === 'fulfilled' && ntfRes.value) {
      notificationsState = {
        notifications: Array.isArray(ntfRes.value.notifications) ? ntfRes.value.notifications : [],
        unreadCount: Number(ntfRes.value.unreadCount ?? 0),
        dndEnabled: Boolean(ntfRes.value.dndEnabled ?? currentSettings.focusMode)
      };
      renderNotificationsList();
    }
  }

  function bindQuickSettingsControls() {
    qsVolumeRangeEl?.addEventListener('change', () => {
      const volume = Math.min(100, Math.max(0, Number(qsVolumeRangeEl.value)));
      void updateQuickSetting({ volume }, `Volume set to ${volume} percent.`);
    });

    qsMuteBtnEl?.addEventListener('click', () => {
      const muted = !currentSettings.muted;
      void updateQuickSetting({ muted }, muted ? 'Audio muted.' : 'Audio unmuted.');
    });

    qsBrightnessRangeEl?.addEventListener('input', () => {
      const brightness = Math.min(100, Math.max(20, Number(qsBrightnessRangeEl.value)));
      applyBrightnessRule(brightness);
    });

    qsBrightnessRangeEl?.addEventListener('change', () => {
      const brightness = Math.min(100, Math.max(20, Number(qsBrightnessRangeEl.value)));
      void updateQuickSetting({ brightness }, `Brightness set to ${brightness} percent.`);
    });

    qsWifiToggleEl?.addEventListener(qsWifiToggleEl?.tagName === 'INPUT' ? 'change' : 'click', () => {
      const wifiEnabled = qsWifiToggleEl.tagName === 'INPUT'
        ? Boolean(qsWifiToggleEl.checked)
        : !currentSettings.wifiEnabled;
      void updateQuickSetting({ wifiEnabled }, `Wi-Fi ${wifiEnabled ? 'enabled' : 'disabled'}.`);
    });

    qsDndToggleEl?.addEventListener(qsDndToggleEl?.tagName === 'INPUT' ? 'change' : 'click', () => {
      const focusMode = qsDndToggleEl.tagName === 'INPUT'
        ? Boolean(qsDndToggleEl.checked)
        : !currentSettings.focusMode;
      void updateQuickSetting({ focusMode }, `Do Not Disturb ${focusMode ? 'enabled' : 'disabled'}.`);
    });

    qsMediaPlayBtnEl?.addEventListener('click', () => {
      const mediaPlaying = !currentSettings.mediaPlaying;
      void updateQuickSetting(
        { mediaPlaying, mediaTrack: LOCAL_SYNTH_TRACKS[trackIndex].title },
        mediaPlaying ? 'Local ambient synth playing.' : 'Local ambient synth paused.'
      );
    });

    qsMediaPrevBtnEl?.addEventListener('click', () => {
      trackIndex = (trackIndex - 1 + LOCAL_SYNTH_TRACKS.length) % LOCAL_SYNTH_TRACKS.length;
      const mediaTrack = LOCAL_SYNTH_TRACKS[trackIndex].title;
      void updateQuickSetting({ mediaTrack }, `Track: ${mediaTrack}.`);
    });

    qsMediaNextBtnEl?.addEventListener('click', () => {
      trackIndex = (trackIndex + 1) % LOCAL_SYNTH_TRACKS.length;
      const mediaTrack = LOCAL_SYNTH_TRACKS[trackIndex].title;
      void updateQuickSetting({ mediaTrack }, `Track: ${mediaTrack}.`);
    });

    qsOpenClipboardBtnEl?.addEventListener('click', () => {
      onOpenView?.('clipboard');
    });

    qsOpenSyncBtnEl?.addEventListener('click', () => {
      onOpenView?.('sync');
    });
  }

  function init() {
    if (initialized || typeof document === 'undefined') return;
    initialized = true;

    notifyBtnEl = document.getElementById('tray-notify-btn');
    notifyBadgeEl = document.getElementById('tray-notify-badge');
    flyoutEl = document.getElementById('notification-center-flyout');
    toastContainerEl = document.getElementById('toast-banner-container');

    qsFlyoutEl = document.getElementById('quick-settings-flyout');
    qsVolumeRangeEl = document.getElementById('qs-volume-range');
    qsMuteBtnEl = document.getElementById('qs-mute-btn');
    qsBrightnessRangeEl = document.getElementById('qs-brightness-range');
    qsWifiToggleEl = document.getElementById('qs-wifi-toggle');
    qsDndToggleEl = document.getElementById('qs-dnd-toggle');
    qsMediaPlayBtnEl = document.getElementById('qs-media-play-btn');
    qsMediaPrevBtnEl = document.getElementById('qs-media-prev-btn');
    qsMediaNextBtnEl = document.getElementById('qs-media-next-btn');
    qsMediaTrackEl = document.getElementById('qs-media-track');
    qsOpenClipboardBtnEl = document.getElementById('qs-open-clipboard-btn');
    qsOpenSyncBtnEl = document.getElementById('qs-open-sync-btn');

    ensureFlyoutDom();
    bindQuickSettingsControls();

    notifyBtnEl?.addEventListener('click', () => {
      toggle();
    });

    document.addEventListener('pointerdown', (event) => {
      if (!isOpen()) return;
      const target = event.target;
      if (
        target instanceof Node &&
        (flyoutEl?.contains(target) || notifyBtnEl?.contains(target))
      ) {
        return;
      }
      close();
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('jarvis:quick-settings-sse', (event) => {
        if (event?.detail) syncQuickSettings(event.detail);
      });
    }

    void refresh();
  }

  return {
    init,
    isOpen,
    close,
    toggle,
    refresh,
    handleSseNotification,
    syncQuickSettings,
    playChime
  };
}
