// Jarvis OS — Clock, World Time, Alarms, Timers & Stopwatch View (#panel-clock)
import { api as defaultApi, requestJson } from '../api.js';

export const APP_META = {
  id: 'clock',
  label: 'Clock',
  title: 'Clock, Alarms & Timers',
  defaultRect: { width: 860, height: 600 },
  keywords: ['clock', 'world', 'timezone', 'alarm', 'timer', 'stopwatch']
};

const PRESET_TIMEZONES = [
  'UTC',
  'Asia/Kolkata',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Tokyo',
  'Australia/Sydney'
];

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function formatDurationSec(totalSec) {
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

function formatStopwatchMs(ms) {
  const total = Math.max(0, Math.floor(ms));
  const mins = Math.floor(total / 60000);
  const secs = Math.floor((total % 60000) / 1000);
  const centis = Math.floor((total % 1000) / 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

export function createClockView({ a11y, api: injectedApi } = {}) {
  const apiClient = injectedApi || defaultApi;
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-clock') : null;

  let initialized = false;
  let domBuilt = false;
  let tickIntervalId = null;
  let stopwatchIntervalId = null;
  let state = { cities: [], alarms: [], timers: [] };

  // Client-side stopwatch state
  let swRunning = false;
  let swAccumulatedMs = 0;
  let swStartAtMs = 0;
  let swLaps = [];

  // DOM refs
  let feedbackEl = null;
  let refreshBtnEl = null;
  let cityFormEl = null;
  let cityNameInputEl = null;
  let cityTzInputEl = null;
  let citiesListEl = null;

  let alarmFormEl = null;
  let alarmLabelInputEl = null;
  let alarmTimeInputEl = null;
  let alarmsListEl = null;

  let timerFormEl = null;
  let timerLabelInputEl = null;
  let timerDurationInputEl = null;
  let timersListEl = null;

  let swReadoutEl = null;
  let swStartStopBtnEl = null;
  let swLapBtnEl = null;
  let swResetBtnEl = null;
  let swLapsListEl = null;

  function fetchClockState() {
    if (typeof apiClient.getClockState === 'function') return apiClient.getClockState();
    return requestJson('/api/daily/clock/state');
  }

  function postCity(body) {
    if (typeof apiClient.addClockCity === 'function') return apiClient.addClockCity(body);
    return requestJson('/api/daily/clock/cities', { method: 'POST', body });
  }

  function removeCity(id) {
    if (typeof apiClient.deleteClockCity === 'function') return apiClient.deleteClockCity(id);
    return requestJson(`/api/daily/clock/cities/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  function postAlarm(body) {
    if (typeof apiClient.createClockAlarm === 'function') return apiClient.createClockAlarm(body);
    return requestJson('/api/daily/clock/alarms', { method: 'POST', body });
  }

  function patchAlarm(id, patch) {
    if (typeof apiClient.updateClockAlarm === 'function') return apiClient.updateClockAlarm(id, patch);
    return requestJson(`/api/daily/clock/alarms/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch });
  }

  function removeAlarm(id) {
    if (typeof apiClient.deleteClockAlarm === 'function') return apiClient.deleteClockAlarm(id);
    return requestJson(`/api/daily/clock/alarms/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  function postTimer(body) {
    if (typeof apiClient.createClockTimer === 'function') return apiClient.createClockTimer(body);
    return requestJson('/api/daily/clock/timers', { method: 'POST', body });
  }

  function postTimerAction(id, action) {
    if (typeof apiClient.clockTimerAction === 'function') return apiClient.clockTimerAction(id, action);
    return requestJson(`/api/daily/clock/timers/${encodeURIComponent(id)}/action`, {
      method: 'POST',
      body: { action }
    });
  }

  function removeTimer(id) {
    if (typeof apiClient.deleteClockTimer === 'function') return apiClient.deleteClockTimer(id);
    return requestJson(`/api/daily/clock/timers/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  function renderWorldCities() {
    if (!citiesListEl) return;
    citiesListEl.textContent = '';
    const now = new Date();
    const cities = Array.isArray(state.cities) ? state.cities : [];
    if (cities.length === 0) {
      citiesListEl.appendChild(makeEl('li', 'timeline-item', 'No world cities configured.'));
      return;
    }

    for (const city of cities) {
      const li = makeEl('li', 'timeline-item row-between');
      const left = makeEl('div', 'stack-sm');
      left.append(
        makeEl('span', 'timeline-title', city.city),
        makeEl('span', 'small-note mono', city.timeZone)
      );

      let timeStr = city.formattedTime || '';
      let dateStr = city.formattedDate || '';
      try {
        timeStr = new Intl.DateTimeFormat('en-US', {
          timeZone: city.timeZone,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false
        }).format(now);
        dateStr = new Intl.DateTimeFormat('en-US', {
          timeZone: city.timeZone,
          weekday: 'short',
          month: 'short',
          day: 'numeric'
        }).format(now);
      } catch {
        // Fallback to server formatted strings
      }

      const right = makeEl('div', 'row-wrap');
      const clockReadout = makeEl('div', 'stack-sm');
      clockReadout.append(
        makeEl('span', 'metric-value mono', timeStr),
        makeEl('span', 'small-note mono', dateStr)
      );
      const delBtn = makeEl('button', 'btn btn-sm btn-danger', 'Remove');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        try {
          await removeCity(city.id);
          await refresh();
        } catch (err) {
          if (feedbackEl) feedbackEl.textContent = `Remove city failed: ${err.message}`;
        }
      });

      right.append(clockReadout, delBtn);
      li.append(left, right);
      citiesListEl.appendChild(li);
    }
  }

  function renderAlarms() {
    if (!alarmsListEl) return;
    alarmsListEl.textContent = '';
    const alarms = Array.isArray(state.alarms) ? state.alarms : [];
    if (alarms.length === 0) {
      alarmsListEl.appendChild(makeEl('li', 'timeline-item', 'No alarms scheduled.'));
      return;
    }

    for (const alarm of alarms) {
      const li = makeEl('li', 'timeline-item row-between');
      const left = makeEl('div', 'stack-sm');
      left.append(
        makeEl('span', 'timeline-title mono', `${alarm.timeHhmm} — ${alarm.label}`),
        makeEl('span', 'small-note', alarm.enabled ? 'Enabled' : 'Disabled')
      );

      const actions = makeEl('div', 'row-wrap');
      const toggleBtn = makeEl('button', alarm.enabled ? 'btn btn-sm' : 'btn btn-primary btn-sm', alarm.enabled ? 'Disable' : 'Enable');
      toggleBtn.type = 'button';
      toggleBtn.addEventListener('click', async () => {
        try {
          await patchAlarm(alarm.id, { enabled: !alarm.enabled });
          await refresh();
        } catch (err) {
          if (feedbackEl) feedbackEl.textContent = `Alarm toggle failed: ${err.message}`;
        }
      });

      const delBtn = makeEl('button', 'btn btn-sm btn-danger', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        try {
          await removeAlarm(alarm.id);
          await refresh();
        } catch (err) {
          if (feedbackEl) feedbackEl.textContent = `Delete alarm failed: ${err.message}`;
        }
      });

      actions.append(toggleBtn, delBtn);
      li.append(left, actions);
      alarmsListEl.appendChild(li);
    }
  }

  function renderTimers() {
    if (!timersListEl) return;
    timersListEl.textContent = '';
    const timers = Array.isArray(state.timers) ? state.timers : [];
    if (timers.length === 0) {
      timersListEl.appendChild(makeEl('li', 'timeline-item', 'No countdown timers created.'));
      return;
    }

    for (const timer of timers) {
      const li = makeEl('li', 'timeline-item stack-sm');
      const top = makeEl('div', 'row-between');
      top.append(
        makeEl('span', 'timeline-title', timer.label),
        makeEl('span', timer.status === 'running' ? 'pill pill-ok mono' : timer.status === 'completed' ? 'pill pill-warn mono' : 'pill mono', timer.status)
      );

      const readout = makeEl('div', 'metric-value mono', formatDurationSec(timer.remainingSec));
      const actions = makeEl('div', 'row-wrap');

      if (timer.status !== 'running') {
        const startBtn = makeEl('button', 'btn btn-primary btn-sm', 'Start');
        startBtn.type = 'button';
        startBtn.addEventListener('click', async () => {
          await postTimerAction(timer.id, 'start');
          await refresh();
        });
        actions.appendChild(startBtn);
      } else {
        const pauseBtn = makeEl('button', 'btn btn-sm', 'Pause');
        pauseBtn.type = 'button';
        pauseBtn.addEventListener('click', async () => {
          await postTimerAction(timer.id, 'pause');
          await refresh();
        });
        actions.appendChild(pauseBtn);
      }

      const resetBtn = makeEl('button', 'btn btn-sm', 'Reset');
      resetBtn.type = 'button';
      resetBtn.addEventListener('click', async () => {
        await postTimerAction(timer.id, 'reset');
        await refresh();
      });

      const delBtn = makeEl('button', 'btn btn-sm btn-danger', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        await removeTimer(timer.id);
        await refresh();
      });

      actions.append(resetBtn, delBtn);
      li.append(top, readout, actions);
      timersListEl.appendChild(li);
    }
  }

  function currentStopwatchMs() {
    return swRunning ? swAccumulatedMs + (Date.now() - swStartAtMs) : swAccumulatedMs;
  }

  function renderStopwatch() {
    if (swReadoutEl) {
      swReadoutEl.textContent = formatStopwatchMs(currentStopwatchMs());
    }
    if (swStartStopBtnEl) {
      swStartStopBtnEl.textContent = swRunning ? 'Stop' : 'Start';
    }
    if (swLapBtnEl) {
      swLapBtnEl.disabled = !swRunning && swAccumulatedMs === 0;
    }
    if (swLapsListEl) {
      swLapsListEl.textContent = '';
      if (swLaps.length === 0) {
        swLapsListEl.appendChild(makeEl('li', 'timeline-item', 'No laps recorded.'));
      } else {
        swLaps.forEach((lapMs, i) => {
          const li = makeEl('li', 'timeline-item row-between');
          li.append(
            makeEl('span', 'mono', `Lap ${swLaps.length - i}`),
            makeEl('span', 'mono', formatStopwatchMs(lapMs))
          );
          swLapsListEl.appendChild(li);
        });
      }
    }
  }

  function ensureDom() {
    if (!panelEl || domBuilt) return;
    domBuilt = true;
    panelEl.textContent = '';

    const header = makeEl('div', 'panel-header');
    const titleWrap = document.createElement('div');
    titleWrap.append(
      makeEl('h1', 'panel-title', 'Clock, Alarms & Timers'),
      makeEl('p', 'panel-subtitle', 'Multi-timezone world clock, scheduled alarms, countdown timers, and precision stopwatch.')
    );
    const toolbar = makeEl('div', 'panel-toolbar');
    refreshBtnEl = makeEl('button', 'btn btn-sm', 'Refresh');
    refreshBtnEl.type = 'button';
    refreshBtnEl.id = 'clock-refresh-btn';
    toolbar.appendChild(refreshBtnEl);
    header.append(titleWrap, toolbar);

    feedbackEl = makeEl('div', 'small-note mono');
    feedbackEl.id = 'clock-feedback';

    const grid = makeEl('div', 'grid-2');
    const leftCol = makeEl('div', 'stack');
    const rightCol = makeEl('div', 'stack');

    // Card 1: World Clock
    const worldCard = makeEl('div', 'card stack-sm');
    worldCard.appendChild(makeEl('div', 'card-header')).appendChild(makeEl('h2', 'card-title', 'World Clock'));
    cityFormEl = makeEl('form', 'grid-3');
    cityFormEl.id = 'clock-city-form';
    cityNameInputEl = makeEl('input', 'input');
    cityNameInputEl.type = 'text';
    cityNameInputEl.id = 'clock-city-name';
    cityNameInputEl.placeholder = 'City (e.g. Tokyo)';
    cityNameInputEl.required = true;

    cityTzInputEl = makeEl('input', 'input input-mono');
    cityTzInputEl.type = 'text';
    cityTzInputEl.id = 'clock-city-tz';
    cityTzInputEl.placeholder = 'Asia/Tokyo';
    cityTzInputEl.setAttribute('list', 'clock-tz-datalist');
    cityTzInputEl.required = true;

    const tzList = document.createElement('datalist');
    tzList.id = 'clock-tz-datalist';
    for (const tz of PRESET_TIMEZONES) {
      const opt = document.createElement('option');
      opt.value = tz;
      tzList.appendChild(opt);
    }

    const addCityBtn = makeEl('button', 'btn btn-primary btn-sm', 'Add City');
    addCityBtn.type = 'submit';
    cityFormEl.append(cityNameInputEl, cityTzInputEl, addCityBtn);

    citiesListEl = makeEl('ul', 'list-stack');
    citiesListEl.id = 'clock-cities-list';
    worldCard.append(tzList, cityFormEl, citiesListEl);

    // Card 2: Alarms
    const alarmCard = makeEl('div', 'card stack-sm');
    alarmCard.appendChild(makeEl('div', 'card-header')).appendChild(makeEl('h2', 'card-title', 'Alarms'));
    alarmFormEl = makeEl('form', 'grid-3');
    alarmFormEl.id = 'clock-alarm-form';
    alarmLabelInputEl = makeEl('input', 'input');
    alarmLabelInputEl.type = 'text';
    alarmLabelInputEl.id = 'clock-alarm-label';
    alarmLabelInputEl.placeholder = 'Label (e.g. Morning Standup)';
    alarmLabelInputEl.required = true;

    alarmTimeInputEl = makeEl('input', 'input input-mono');
    alarmTimeInputEl.type = 'time';
    alarmTimeInputEl.id = 'clock-alarm-time';
    alarmTimeInputEl.value = '07:30';
    alarmTimeInputEl.required = true;

    const addAlarmBtn = makeEl('button', 'btn btn-primary btn-sm', 'Add Alarm');
    addAlarmBtn.type = 'submit';
    alarmFormEl.append(alarmLabelInputEl, alarmTimeInputEl, addAlarmBtn);

    alarmsListEl = makeEl('ul', 'list-stack');
    alarmsListEl.id = 'clock-alarms-list';
    alarmCard.append(alarmFormEl, alarmsListEl);

    // Card 3: Timers
    const timerCard = makeEl('div', 'card stack-sm');
    timerCard.appendChild(makeEl('div', 'card-header')).appendChild(makeEl('h2', 'card-title', 'Countdown Timers'));
    timerFormEl = makeEl('form', 'grid-3');
    timerFormEl.id = 'clock-timer-form';
    timerLabelInputEl = makeEl('input', 'input');
    timerLabelInputEl.type = 'text';
    timerLabelInputEl.id = 'clock-timer-label';
    timerLabelInputEl.placeholder = 'Focus Sprint';
    timerLabelInputEl.required = true;

    timerDurationInputEl = makeEl('input', 'input input-mono');
    timerDurationInputEl.type = 'number';
    timerDurationInputEl.id = 'clock-timer-duration';
    timerDurationInputEl.min = '1';
    timerDurationInputEl.max = '86400';
    timerDurationInputEl.value = '300';
    timerDurationInputEl.placeholder = 'Seconds';
    timerDurationInputEl.required = true;

    const addTimerBtn = makeEl('button', 'btn btn-primary btn-sm', 'Create Timer');
    addTimerBtn.type = 'submit';
    timerFormEl.append(timerLabelInputEl, timerDurationInputEl, addTimerBtn);

    timersListEl = makeEl('ul', 'list-stack');
    timersListEl.id = 'clock-timers-list';
    timerCard.append(timerFormEl, timersListEl);

    // Card 4: Stopwatch
    const swCard = makeEl('div', 'card stack-sm');
    swCard.appendChild(makeEl('div', 'card-header')).appendChild(makeEl('h2', 'card-title', 'Stopwatch'));
    swReadoutEl = makeEl('div', 'calc-display mono stopwatch-readout', '00:00.00');
    swReadoutEl.id = 'clock-stopwatch-readout';

    const swActions = makeEl('div', 'row-wrap');
    swStartStopBtnEl = makeEl('button', 'btn btn-primary btn-sm', 'Start');
    swStartStopBtnEl.type = 'button';
    swStartStopBtnEl.id = 'clock-sw-start-btn';
    swLapBtnEl = makeEl('button', 'btn btn-sm', 'Lap');
    swLapBtnEl.type = 'button';
    swLapBtnEl.id = 'clock-sw-lap-btn';
    swResetBtnEl = makeEl('button', 'btn btn-sm', 'Reset');
    swResetBtnEl.type = 'button';
    swResetBtnEl.id = 'clock-sw-reset-btn';
    swActions.append(swStartStopBtnEl, swLapBtnEl, swResetBtnEl);

    swLapsListEl = makeEl('ul', 'list-stack');
    swLapsListEl.id = 'clock-sw-laps-list';
    swCard.append(swReadoutEl, swActions, swLapsListEl);

    leftCol.append(worldCard, alarmCard);
    rightCol.append(timerCard, swCard);
    grid.append(leftCol, rightCol);
    panelEl.append(header, feedbackEl, grid);

    bindEvents();
  }

  function bindEvents() {
    refreshBtnEl?.addEventListener('click', () => {
      void refresh();
    });

    cityFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await postCity({
          city: cityNameInputEl?.value?.trim() || '',
          timeZone: cityTzInputEl?.value?.trim() || ''
        });
        if (cityNameInputEl) cityNameInputEl.value = '';
        if (cityTzInputEl) cityTzInputEl.value = '';
        await refresh();
        a11y?.announce?.('World clock city added.', 'polite');
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Add city failed: ${err.message}`;
      }
    });

    alarmFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await postAlarm({
          label: alarmLabelInputEl?.value?.trim() || 'Alarm',
          timeHhmm: alarmTimeInputEl?.value?.trim() || '07:30',
          enabled: true
        });
        if (alarmLabelInputEl) alarmLabelInputEl.value = '';
        await refresh();
        a11y?.announce?.('Alarm created.', 'polite');
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Add alarm failed: ${err.message}`;
      }
    });

    timerFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await postTimer({
          label: timerLabelInputEl?.value?.trim() || 'Timer',
          durationSec: Number(timerDurationInputEl?.value || 60),
          autoStart: true
        });
        if (timerLabelInputEl) timerLabelInputEl.value = '';
        await refresh();
        a11y?.announce?.('Countdown timer started.', 'polite');
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Create timer failed: ${err.message}`;
      }
    });

    swStartStopBtnEl?.addEventListener('click', () => {
      if (swRunning) {
        swAccumulatedMs += Date.now() - swStartAtMs;
        swRunning = false;
        if (stopwatchIntervalId !== null && typeof window !== 'undefined') {
          window.clearInterval(stopwatchIntervalId);
          stopwatchIntervalId = null;
        }
      } else {
        swStartAtMs = Date.now();
        swRunning = true;
        if (typeof window !== 'undefined' && stopwatchIntervalId === null) {
          stopwatchIntervalId = window.setInterval(renderStopwatch, 50);
        }
      }
      renderStopwatch();
    });

    swLapBtnEl?.addEventListener('click', () => {
      const val = currentStopwatchMs();
      if (val <= 0) return;
      swLaps.unshift(val);
      renderStopwatch();
    });

    swResetBtnEl?.addEventListener('click', () => {
      swRunning = false;
      swAccumulatedMs = 0;
      swLaps = [];
      if (stopwatchIntervalId !== null && typeof window !== 'undefined') {
        window.clearInterval(stopwatchIntervalId);
        stopwatchIntervalId = null;
      }
      renderStopwatch();
    });
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;
    try {
      const data = await fetchClockState();
      state = {
        cities: Array.isArray(data?.cities) ? data.cities : [],
        alarms: Array.isArray(data?.alarms) ? data.alarms : [],
        timers: Array.isArray(data?.timers) ? data.timers : []
      };
      renderWorldCities();
      renderAlarms();
      renderTimers();
      renderStopwatch();
    } catch (err) {
      if (feedbackEl) feedbackEl.textContent = `Clock state unavailable: ${err.message}`;
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;
    ensureDom();
    renderStopwatch();
    if (typeof window !== 'undefined' && tickIntervalId === null) {
      tickIntervalId = window.setInterval(() => {
        if (!panelEl || panelEl.hasAttribute('hidden')) return;
        renderWorldCities();
        const hasRunning = Array.isArray(state.timers) && state.timers.some((t) => t.status === 'running');
        if (hasRunning) {
          for (const t of state.timers) {
            if (t.status === 'running' && t.remainingSec > 0) {
              t.remainingSec -= 1;
            }
          }
          renderTimers();
        }
      }, 1000);
    }
  }

  return {
    init,
    refresh,
    save: refresh,
    runPrimary: refresh
  };
}
