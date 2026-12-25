// Jarvis OS — Morning Brief & Offline-First Weather View (#panel-brief)
import { requestJson } from '../api.js';

export const APP_META = Object.freeze({
  id: 'brief',
  label: 'Morning Brief',
  title: 'Morning Brief & Weather',
  defaultRect: { width: 920, height: 640 },
  keywords: ['brief', 'morning', 'weather', 'agenda', 'tasks', 'summary']
});

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

export function createBriefView({ a11y, api: customApi, onOpenView } = {}) {
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-brief') : null;

  let initialized = false;
  let domBuilt = false;

  let greetingEl = null;
  let datePillEl = null;
  let refreshBtnEl = null;
  let feedbackEl = null;

  // Weather controls
  let weatherTempEl = null;
  let weatherMetaEl = null;
  let weatherSourceEl = null;
  let weatherForecastEl = null;
  let cityFormEl = null;
  let cityInputEl = null;
  let unitSelectEl = null;
  let syncLiveBtnEl = null;

  // Summary cards
  let eventsListEl = null;
  let tasksListEl = null;
  let healthGridEl = null;
  let backupSummaryEl = null;

  function fetchBrief() {
    if (customApi && typeof customApi.getBrief === 'function') {
      return customApi.getBrief();
    }
    return requestJson('/api/daily/brief');
  }

  function patchWeather(patch) {
    if (customApi && typeof customApi.updateWeather === 'function') {
      return customApi.updateWeather(patch);
    }
    return requestJson('/api/daily/weather', { method: 'PATCH', body: patch });
  }

  function ensureDom() {
    if (!panelEl || domBuilt) return;
    domBuilt = true;
    panelEl.textContent = '';

    const header = makeEl('div', 'panel-header');
    const titleWrap = document.createElement('div');
    greetingEl = makeEl('h1', 'panel-title', 'Morning Brief');
    greetingEl.id = 'brief-greeting';
    titleWrap.append(
      greetingEl,
      makeEl('p', 'panel-subtitle', 'Daily agenda, pending tasks, privacy/system posture, backup status, and offline-first weather.')
    );

    const toolbar = makeEl('div', 'panel-toolbar');
    datePillEl = makeEl('span', 'pill mono', '--');
    datePillEl.id = 'brief-date-pill';
    refreshBtnEl = makeEl('button', 'btn btn-sm', 'Refresh Brief');
    refreshBtnEl.type = 'button';
    refreshBtnEl.id = 'brief-refresh-btn';
    toolbar.append(datePillEl, refreshBtnEl);
    header.append(titleWrap, toolbar);

    feedbackEl = makeEl('div', 'small-note mono');
    feedbackEl.id = 'brief-feedback';

    const mainGrid = makeEl('div', 'grid-2');
    const leftCol = makeEl('div', 'stack');
    const rightCol = makeEl('div', 'stack');

    // Weather Card
    const weatherCard = makeEl('div', 'card stack-sm');
    const wHeader = makeEl('div', 'card-header');
    weatherSourceEl = makeEl('span', 'pill pill-ok mono', 'offline-profile');
    weatherSourceEl.id = 'brief-weather-source';
    wHeader.append(makeEl('h2', 'card-title', 'Weather Profile'), weatherSourceEl);

    const wSummary = makeEl('div', 'row-between');
    weatherTempEl = makeEl('div', 'metric-value mono', '--');
    weatherTempEl.id = 'brief-weather-temp';
    weatherMetaEl = makeEl('div', 'small-note mono', '--');
    weatherMetaEl.id = 'brief-weather-meta';
    wSummary.append(weatherTempEl, weatherMetaEl);

    weatherForecastEl = makeEl('div', 'grid-3');
    weatherForecastEl.id = 'brief-weather-forecast';

    cityFormEl = makeEl('form', 'row-wrap');
    cityFormEl.id = 'brief-weather-form';
    cityInputEl = document.createElement('input');
    cityInputEl.type = 'text';
    cityInputEl.id = 'brief-weather-city';
    cityInputEl.className = 'input input-sm';
    cityInputEl.placeholder = 'City name';
    cityInputEl.setAttribute('aria-label', 'Weather city');

    unitSelectEl = document.createElement('select');
    unitSelectEl.id = 'brief-weather-unit';
    unitSelectEl.className = 'select input-sm';
    unitSelectEl.setAttribute('aria-label', 'Temperature unit');
    const optC = document.createElement('option');
    optC.value = 'C';
    optC.textContent = 'Celsius (°C)';
    const optF = document.createElement('option');
    optF.value = 'F';
    optF.textContent = 'Fahrenheit (°F)';
    unitSelectEl.append(optC, optF);

    const saveWeatherBtn = makeEl('button', 'btn btn-primary btn-sm', 'Save Profile');
    saveWeatherBtn.type = 'submit';
    syncLiveBtnEl = makeEl('button', 'btn btn-sm', 'Sync Live');
    syncLiveBtnEl.type = 'button';
    syncLiveBtnEl.id = 'brief-weather-sync-btn';

    cityFormEl.append(cityInputEl, unitSelectEl, saveWeatherBtn, syncLiveBtnEl);
    weatherCard.append(wHeader, wSummary, weatherForecastEl, cityFormEl);

    // Events Card
    const eventsCard = makeEl('div', 'card stack-sm');
    const eHeader = makeEl('div', 'card-header');
    eHeader.append(makeEl('h2', 'card-title', "Today's Events"));
    if (typeof onOpenView === 'function') {
      const openCalBtn = makeEl('button', 'btn btn-sm', 'Open Calendar');
      openCalBtn.type = 'button';
      openCalBtn.addEventListener('click', () => onOpenView('calendar'));
      eHeader.appendChild(openCalBtn);
    }
    eventsListEl = makeEl('ul', 'list-stack');
    eventsListEl.id = 'brief-events-list';
    eventsCard.append(eHeader, eventsListEl);

    // Tasks Card
    const tasksCard = makeEl('div', 'card stack-sm');
    const tHeader = makeEl('div', 'card-header');
    tHeader.append(makeEl('h2', 'card-title', 'Pending & Due Tasks'));
    tasksListEl = makeEl('ul', 'list-stack');
    tasksListEl.id = 'brief-tasks-list';
    tasksCard.append(tHeader, tasksListEl);

    // System & Privacy & Backup Card
    const postureCard = makeEl('div', 'card stack-sm');
    const pHeader = makeEl('div', 'card-header');
    pHeader.append(makeEl('h2', 'card-title', 'System, Privacy & Backup Posture'));
    healthGridEl = makeEl('div', 'grid-2');
    healthGridEl.id = 'brief-health-grid';
    backupSummaryEl = makeEl('div', 'timeline-item');
    backupSummaryEl.id = 'brief-backup-summary';
    postureCard.append(pHeader, healthGridEl, backupSummaryEl);

    leftCol.append(weatherCard, postureCard);
    rightCol.append(eventsCard, tasksCard);
    mainGrid.append(leftCol, rightCol);
    panelEl.append(header, feedbackEl, mainGrid);

    bindEvents();
  }

  function renderBrief(data) {
    if (!data) return;
    if (greetingEl) greetingEl.textContent = `${data.greeting || 'Good morning'} — Daily Brief`;
    if (datePillEl) datePillEl.textContent = data.dateIso || '--';

    const w = data.weather;
    if (w) {
      if (weatherTempEl) weatherTempEl.textContent = `${w.city}: ${w.tempDisplay}`;
      if (weatherMetaEl) weatherMetaEl.textContent = `${w.condition} · Humidity ${w.humidity}% · Wind ${w.windKph} km/h`;
      if (weatherSourceEl) {
        weatherSourceEl.textContent = w.source || 'offline-profile';
        weatherSourceEl.className = w.source === 'live-sync' ? 'pill pill-ok mono' : 'pill mono';
      }
      if (cityInputEl && document.activeElement !== cityInputEl) cityInputEl.value = w.city || '';
      if (unitSelectEl && document.activeElement !== unitSelectEl) unitSelectEl.value = w.unit || 'C';

      if (weatherForecastEl) {
        weatherForecastEl.textContent = '';
        for (const day of w.forecast || []) {
          const tile = makeEl('div', 'metric-tile');
          tile.append(
            makeEl('div', 'metric-label mono', day.dateIso),
            makeEl('div', 'small-note', day.condition),
            makeEl('div', 'mono', `${day.lowDisplay} / ${day.highDisplay}`)
          );
          weatherForecastEl.appendChild(tile);
        }
      }
    }

    if (eventsListEl) {
      eventsListEl.textContent = '';
      const events = Array.isArray(data.todayEvents) ? data.todayEvents : [];
      if (events.length === 0) {
        eventsListEl.appendChild(makeEl('li', 'timeline-item', 'No calendar events scheduled for today.'));
      } else {
        for (const ev of events) {
          const li = makeEl('li', 'timeline-item');
          li.append(
            makeEl('div', 'timeline-title', ev.title || 'Event'),
            makeEl('div', 'timeline-detail', ev.start_time || ev.date_ymd || ev.event_date || ev.start_at || '')
          );
          eventsListEl.appendChild(li);
        }
      }
    }

    if (tasksListEl) {
      tasksListEl.textContent = '';
      const dueIds = new Set((data.dueTasks || []).map((t) => t.id));
      const tasks = Array.isArray(data.pendingTasks) ? data.pendingTasks : [];
      if (tasks.length === 0) {
        tasksListEl.appendChild(makeEl('li', 'timeline-item', 'All tasks completed or no tasks created yet.'));
      } else {
        for (const t of tasks.slice(0, 12)) {
          const li = makeEl('li', 'timeline-item');
          const hdr = makeEl('div', 'timeline-item-header');
          hdr.append(
            makeEl('span', 'timeline-title', t.title || 'Task'),
            makeEl('span', dueIds.has(t.id) ? 'pill pill-warn' : 'pill', dueIds.has(t.id) ? 'due' : (t.priority || 'normal'))
          );
          li.appendChild(hdr);
          tasksListEl.appendChild(li);
        }
      }
    }

    if (healthGridEl) {
      healthGridEl.textContent = '';
      const h = data.systemHealth || {};
      const p = data.privacySummary || {};
      const unread = data.unreadNotifications?.count ?? 0;
      const tiles = [
        ['Process RSS', h.rssMb ? `${h.rssMb} MB` : '--'],
        ['Free Host RAM', h.freeMemMb ? `${h.freeMemMb} MB` : '--'],
        ['Privacy Mode', p.airGapMode ? 'Air-Gap ON' : 'Zero Telemetry'],
        ['Unread Alerts', String(unread)]
      ];
      for (const [label, val] of tiles) {
        const tile = makeEl('div', 'metric-tile');
        tile.append(makeEl('div', 'metric-label', label), makeEl('div', 'metric-value mono', val));
        healthGridEl.appendChild(tile);
      }
    }

    if (backupSummaryEl) {
      backupSummaryEl.textContent = '';
      const b = data.latestBackup;
      if (!b) {
        backupSummaryEl.appendChild(makeEl('div', 'timeline-detail', 'No backup snapshots created yet.'));
      } else {
        const hdr = makeEl('div', 'timeline-item-header');
        hdr.append(
          makeEl('span', 'timeline-title', `Latest Backup: ${b.label}`),
          makeEl('span', 'pill pill-ok mono', `${b.fileCount} files`)
        );
        backupSummaryEl.append(hdr, makeEl('div', 'timeline-detail', `${b.id} · ${b.createdAt}`));
      }
    }
  }

  function bindEvents() {
    refreshBtnEl?.addEventListener('click', () => {
      void refresh();
    });

    cityFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const city = cityInputEl?.value?.trim() || 'Bengaluru';
      const unit = unitSelectEl?.value || 'C';
      try {
        await patchWeather({ city, unit, syncLive: false });
        if (feedbackEl) feedbackEl.textContent = `Updated offline weather profile for ${city} (${unit}).`;
        a11y?.announce?.(`Weather profile updated for ${city}.`, 'polite');
        await refresh();
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Weather update failed: ${err.message}`;
        a11y?.announce?.(`Weather update failed: ${err.message}`, 'assertive');
      }
    });

    syncLiveBtnEl?.addEventListener('click', async () => {
      const city = cityInputEl?.value?.trim() || 'Bengaluru';
      const unit = unitSelectEl?.value || 'C';
      syncLiveBtnEl.disabled = true;
      try {
        const res = await patchWeather({ city, unit, syncLive: true });
        if (feedbackEl) {
          feedbackEl.textContent = res.syncFallback
            ? 'Live weather unavailable offline; using deterministic offline profile.'
            : `Live weather synced for ${city}.`;
        }
        await refresh();
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Sync blocked: ${err.message}`;
        a11y?.announce?.(`Weather sync blocked: ${err.message}`, 'assertive');
      } finally {
        syncLiveBtnEl.disabled = false;
      }
    });
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;
    try {
      const data = await fetchBrief();
      renderBrief(data);
    } catch (err) {
      if (feedbackEl) feedbackEl.textContent = `Brief unavailable: ${err.message}`;
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;
    ensureDom();
  }

  return {
    init,
    refresh,
    save: refresh,
    runPrimary: refresh
  };
}
