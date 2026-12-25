// Jarvis OS — Calendar, Reminders & Daily Tasks View (#panel-calendar)
import { api as defaultApi, requestJson } from '../api.js';

export const APP_META = {
  id: 'calendar',
  label: 'Calendar',
  title: 'Calendar & Tasks',
  defaultRect: { width: 920, height: 620 },
  keywords: ['calendar', 'events', 'schedule', 'tasks', 'reminders', 'todo']
};

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toYmd(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function toMonthStr(year, monthIdx) {
  return `${year}-${pad2(monthIdx + 1)}`;
}

export function createCalendarView({ a11y, api: injectedApi } = {}) {
  const apiClient = injectedApi || defaultApi;
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-calendar') : null;

  let initialized = false;
  let domBuilt = false;

  const now = new Date();
  let viewYear = now.getFullYear();
  let viewMonthIdx = now.getMonth();
  let selectedDateYmd = toYmd(now);
  let events = [];
  let tasks = [];

  // DOM refs
  let feedbackEl = null;
  let monthLabelEl = null;
  let prevMonthBtnEl = null;
  let nextMonthBtnEl = null;
  let todayBtnEl = null;
  let checkRemindersBtnEl = null;
  let gridEl = null;
  let agendaTitleEl = null;
  let agendaListEl = null;

  let eventFormEl = null;
  let eventTitleInputEl = null;
  let eventDateInputEl = null;
  let eventStartInputEl = null;
  let eventEndInputEl = null;
  let eventReminderInputEl = null;
  let eventNotesInputEl = null;

  let taskFormEl = null;
  let taskTitleInputEl = null;
  let taskDueDateInputEl = null;
  let taskDueTimeInputEl = null;
  let taskPrioritySelectEl = null;
  let tasksListEl = null;

  function fetchEvents(month) {
    if (typeof apiClient.listCalendarEvents === 'function') {
      return apiClient.listCalendarEvents(month);
    }
    return requestJson(`/api/daily/calendar/events?month=${encodeURIComponent(month)}`);
  }

  function postEvent(body) {
    if (typeof apiClient.createCalendarEvent === 'function') return apiClient.createCalendarEvent(body);
    return requestJson('/api/daily/calendar/events', { method: 'POST', body });
  }

  function removeEvent(id) {
    if (typeof apiClient.deleteCalendarEvent === 'function') return apiClient.deleteCalendarEvent(id);
    return requestJson(`/api/daily/calendar/events/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  function postCheckReminders() {
    if (typeof apiClient.checkCalendarReminders === 'function') return apiClient.checkCalendarReminders();
    return requestJson('/api/daily/calendar/check-reminders', { method: 'POST', body: {} });
  }

  function fetchTasks() {
    if (typeof apiClient.listDailyTasks === 'function') return apiClient.listDailyTasks();
    return requestJson('/api/daily/tasks');
  }

  function postTask(body) {
    if (typeof apiClient.createDailyTask === 'function') return apiClient.createDailyTask(body);
    return requestJson('/api/daily/tasks', { method: 'POST', body });
  }

  function patchTask(id, patch) {
    if (typeof apiClient.updateDailyTask === 'function') return apiClient.updateDailyTask(id, patch);
    return requestJson(`/api/daily/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch });
  }

  function removeTask(id) {
    if (typeof apiClient.deleteDailyTask === 'function') return apiClient.deleteDailyTask(id);
    return requestJson(`/api/daily/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  function renderGrid() {
    if (!gridEl || !monthLabelEl) return;

    const firstDay = new Date(viewYear, viewMonthIdx, 1);
    const daysInMonth = new Date(viewYear, viewMonthIdx + 1, 0).getDate();
    const startWeekday = firstDay.getDay();
    const todayYmd = toYmd(new Date());

    monthLabelEl.textContent = firstDay.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    gridEl.textContent = '';

    for (const wd of WEEKDAYS) {
      gridEl.appendChild(makeEl('div', 'calendar-weekday small-note mono', wd));
    }

    for (let i = 0; i < startWeekday; i++) {
      gridEl.appendChild(makeEl('div', 'calendar-day calendar-day-empty', ''));
    }

    const countsByDate = new Map();
    for (const evt of events) {
      countsByDate.set(evt.dateYmd, (countsByDate.get(evt.dateYmd) || 0) + 1);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const ymd = `${viewYear}-${pad2(viewMonthIdx + 1)}-${pad2(day)}`;
      const btn = makeEl('button', 'calendar-day btn btn-sm');
      btn.type = 'button';
      btn.dataset.date = ymd;
      btn.dataset.selected = ymd === selectedDateYmd ? 'true' : 'false';
      btn.dataset.today = ymd === todayYmd ? 'true' : 'false';

      const count = countsByDate.get(ymd) || 0;
      btn.dataset.hasEvents = count > 0 ? 'true' : 'false';
      btn.append(makeEl('span', 'mono', String(day)));
      if (count > 0) {
        btn.append(makeEl('span', 'pill pill-ok mono', String(count)));
      }

      btn.addEventListener('click', () => {
        selectedDateYmd = ymd;
        if (eventDateInputEl) eventDateInputEl.value = ymd;
        renderGrid();
        renderAgenda();
      });

      gridEl.appendChild(btn);
    }
  }

  function renderAgenda() {
    if (!agendaListEl || !agendaTitleEl) return;
    agendaTitleEl.textContent = `Agenda for ${selectedDateYmd}`;
    agendaListEl.textContent = '';

    const dayEvents = events.filter((e) => e.dateYmd === selectedDateYmd);
    if (dayEvents.length === 0) {
      agendaListEl.appendChild(makeEl('li', 'timeline-item', 'No events scheduled for this date.'));
      return;
    }

    for (const evt of dayEvents) {
      const li = makeEl('li', 'timeline-item stack-sm');
      const top = makeEl('div', 'row-between');
      const timeLabel = evt.startTime ? `${evt.startTime}${evt.endTime ? `–${evt.endTime}` : ''}` : 'All day';
      top.append(
        makeEl('span', 'timeline-title', evt.title),
        makeEl('span', 'pill mono', timeLabel)
      );

      if (evt.notes) {
        li.append(top, makeEl('div', 'timeline-detail', evt.notes));
      } else {
        li.append(top);
      }

      const actions = makeEl('div', 'row-wrap');
      const delBtn = makeEl('button', 'btn btn-sm btn-danger', 'Delete Event');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        try {
          await removeEvent(evt.id);
          await refresh();
        } catch (err) {
          if (feedbackEl) feedbackEl.textContent = `Delete event failed: ${err.message}`;
        }
      });
      actions.appendChild(delBtn);
      li.appendChild(actions);
      agendaListEl.appendChild(li);
    }
  }

  function renderTasks() {
    if (!tasksListEl) return;
    tasksListEl.textContent = '';

    if (tasks.length === 0) {
      tasksListEl.appendChild(makeEl('li', 'timeline-item', 'No daily tasks added yet.'));
      return;
    }

    for (const task of tasks) {
      const li = makeEl('li', 'timeline-item row-between');
      li.dataset.completed = task.completed ? 'true' : 'false';

      const left = makeEl('label', 'checkbox-row');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(task.completed);
      cb.addEventListener('change', async () => {
        try {
          await patchTask(task.id, { completed: Boolean(cb.checked) });
          await refresh();
        } catch (err) {
          if (feedbackEl) feedbackEl.textContent = `Task update failed: ${err.message}`;
        }
      });

      const labelText = task.dueDate
        ? `${task.title} (${task.dueDate}${task.dueTime ? ` ${task.dueTime}` : ''})`
        : task.title;
      left.append(cb, makeEl('span', task.completed ? 'muted' : '', labelText));

      const right = makeEl('div', 'row-wrap');
      const prioClass = task.priority === 'high' ? 'pill pill-danger mono' : task.priority === 'low' ? 'pill mono' : 'pill pill-warn mono';
      right.appendChild(makeEl('span', prioClass, task.priority));

      const delBtn = makeEl('button', 'btn btn-sm btn-danger', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        try {
          await removeTask(task.id);
          await refresh();
        } catch (err) {
          if (feedbackEl) feedbackEl.textContent = `Delete task failed: ${err.message}`;
        }
      });

      right.appendChild(delBtn);
      li.append(left, right);
      tasksListEl.appendChild(li);
    }
  }

  function ensureDom() {
    if (!panelEl || domBuilt) return;
    domBuilt = true;
    panelEl.textContent = '';

    const header = makeEl('div', 'panel-header');
    const titleWrap = document.createElement('div');
    titleWrap.append(
      makeEl('h1', 'panel-title', 'Calendar & Tasks'),
      makeEl('p', 'panel-subtitle', 'Monthly schedule, day agenda, daily tasks, and due reminder scanner.')
    );

    const toolbar = makeEl('div', 'panel-toolbar');
    prevMonthBtnEl = makeEl('button', 'btn btn-sm', 'Prev');
    prevMonthBtnEl.type = 'button';
    prevMonthBtnEl.id = 'cal-prev-month-btn';
    monthLabelEl = makeEl('span', 'pill mono', '');
    monthLabelEl.id = 'cal-month-label';
    nextMonthBtnEl = makeEl('button', 'btn btn-sm', 'Next');
    nextMonthBtnEl.type = 'button';
    nextMonthBtnEl.id = 'cal-next-month-btn';
    todayBtnEl = makeEl('button', 'btn btn-sm', 'Today');
    todayBtnEl.type = 'button';
    todayBtnEl.id = 'cal-today-btn';
    checkRemindersBtnEl = makeEl('button', 'btn btn-primary btn-sm', 'Check Reminders');
    checkRemindersBtnEl.type = 'button';
    checkRemindersBtnEl.id = 'cal-check-reminders-btn';
    toolbar.append(prevMonthBtnEl, monthLabelEl, nextMonthBtnEl, todayBtnEl, checkRemindersBtnEl);
    header.append(titleWrap, toolbar);

    feedbackEl = makeEl('div', 'small-note mono');
    feedbackEl.id = 'cal-feedback';

    const mainGrid = makeEl('div', 'grid-2');
    const leftCol = makeEl('div', 'stack');
    const rightCol = makeEl('div', 'stack');

    // Card 1: Monthly Grid
    const calCard = makeEl('div', 'card stack-sm');
    calCard.appendChild(makeEl('div', 'card-header')).appendChild(makeEl('h2', 'card-title', 'Month View'));
    gridEl = makeEl('div', 'calendar-grid');
    gridEl.id = 'cal-month-grid';
    calCard.appendChild(gridEl);

    // Card 2: Day Agenda & Add Event
    const agendaCard = makeEl('div', 'card stack-sm');
    const agendaHeader = makeEl('div', 'card-header');
    agendaTitleEl = makeEl('h2', 'card-title', `Agenda for ${selectedDateYmd}`);
    agendaHeader.appendChild(agendaTitleEl);
    agendaListEl = makeEl('ul', 'list-stack');
    agendaListEl.id = 'cal-agenda-list';

    eventFormEl = makeEl('form', 'stack-sm');
    eventFormEl.id = 'cal-event-form';
    eventTitleInputEl = makeEl('input', 'input');
    eventTitleInputEl.type = 'text';
    eventTitleInputEl.id = 'cal-event-title';
    eventTitleInputEl.placeholder = 'Event title';
    eventTitleInputEl.required = true;

    const eventRow1 = makeEl('div', 'grid-3');
    eventDateInputEl = makeEl('input', 'input input-mono');
    eventDateInputEl.type = 'date';
    eventDateInputEl.id = 'cal-event-date';
    eventDateInputEl.value = selectedDateYmd;
    eventDateInputEl.required = true;

    eventStartInputEl = makeEl('input', 'input input-mono');
    eventStartInputEl.type = 'time';
    eventStartInputEl.id = 'cal-event-start';

    eventEndInputEl = makeEl('input', 'input input-mono');
    eventEndInputEl.type = 'time';
    eventEndInputEl.id = 'cal-event-end';
    eventRow1.append(eventDateInputEl, eventStartInputEl, eventEndInputEl);

    const eventRow2 = makeEl('div', 'grid-2');
    eventReminderInputEl = makeEl('input', 'input input-mono');
    eventReminderInputEl.type = 'number';
    eventReminderInputEl.id = 'cal-event-reminder';
    eventReminderInputEl.min = '0';
    eventReminderInputEl.max = '10080';
    eventReminderInputEl.value = '15';
    eventReminderInputEl.placeholder = 'Reminder (min)';

    eventNotesInputEl = makeEl('input', 'input');
    eventNotesInputEl.type = 'text';
    eventNotesInputEl.id = 'cal-event-notes';
    eventNotesInputEl.placeholder = 'Optional notes';
    eventRow2.append(eventReminderInputEl, eventNotesInputEl);

    const addEventBtn = makeEl('button', 'btn btn-primary btn-sm', 'Add Event');
    addEventBtn.type = 'submit';
    eventFormEl.append(eventTitleInputEl, eventRow1, eventRow2, addEventBtn);
    agendaCard.append(agendaHeader, agendaListEl, eventFormEl);

    // Card 3: Daily Tasks
    const tasksCard = makeEl('div', 'card stack-sm');
    tasksCard.appendChild(makeEl('div', 'card-header')).appendChild(makeEl('h2', 'card-title', 'Daily Tasks'));
    taskFormEl = makeEl('form', 'stack-sm');
    taskFormEl.id = 'cal-task-form';
    taskTitleInputEl = makeEl('input', 'input');
    taskTitleInputEl.type = 'text';
    taskTitleInputEl.id = 'cal-task-title';
    taskTitleInputEl.placeholder = 'New task title';
    taskTitleInputEl.required = true;

    const taskRow = makeEl('div', 'grid-3');
    taskDueDateInputEl = makeEl('input', 'input input-mono');
    taskDueDateInputEl.type = 'date';
    taskDueDateInputEl.id = 'cal-task-due-date';
    taskDueDateInputEl.value = selectedDateYmd;

    taskDueTimeInputEl = makeEl('input', 'input input-mono');
    taskDueTimeInputEl.type = 'time';
    taskDueTimeInputEl.id = 'cal-task-due-time';

    taskPrioritySelectEl = makeEl('select', 'select');
    taskPrioritySelectEl.id = 'cal-task-priority';
    for (const p of ['low', 'medium', 'high']) {
      const opt = document.createElement('option');
      opt.value = p;
      opt.textContent = p;
      if (p === 'medium') opt.selected = true;
      taskPrioritySelectEl.appendChild(opt);
    }
    taskRow.append(taskDueDateInputEl, taskDueTimeInputEl, taskPrioritySelectEl);

    const addTaskBtn = makeEl('button', 'btn btn-primary btn-sm', 'Add Task');
    addTaskBtn.type = 'submit';
    taskFormEl.append(taskTitleInputEl, taskRow, addTaskBtn);

    tasksListEl = makeEl('ul', 'list-stack');
    tasksListEl.id = 'cal-tasks-list';
    tasksCard.append(taskFormEl, tasksListEl);

    leftCol.append(calCard, agendaCard);
    rightCol.append(tasksCard);
    mainGrid.append(leftCol, rightCol);
    panelEl.append(header, feedbackEl, mainGrid);

    bindEvents();
  }

  function bindEvents() {
    prevMonthBtnEl?.addEventListener('click', () => {
      viewMonthIdx -= 1;
      if (viewMonthIdx < 0) {
        viewMonthIdx = 11;
        viewYear -= 1;
      }
      void refresh();
    });

    nextMonthBtnEl?.addEventListener('click', () => {
      viewMonthIdx += 1;
      if (viewMonthIdx > 11) {
        viewMonthIdx = 0;
        viewYear += 1;
      }
      void refresh();
    });

    todayBtnEl?.addEventListener('click', () => {
      const today = new Date();
      viewYear = today.getFullYear();
      viewMonthIdx = today.getMonth();
      selectedDateYmd = toYmd(today);
      if (eventDateInputEl) eventDateInputEl.value = selectedDateYmd;
      void refresh();
    });

    checkRemindersBtnEl?.addEventListener('click', async () => {
      try {
        const res = await postCheckReminders();
        const count = Array.isArray(res?.triggered) ? res.triggered.length : 0;
        if (feedbackEl) feedbackEl.textContent = `Checked reminders: ${count} notification(s) dispatched.`;
        a11y?.announce?.(`Checked reminders: ${count} dispatched.`, 'polite');
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Reminder check failed: ${err.message}`;
      }
    });

    eventFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await postEvent({
          title: eventTitleInputEl?.value?.trim() || '',
          dateYmd: eventDateInputEl?.value || selectedDateYmd,
          startTime: eventStartInputEl?.value || null,
          endTime: eventEndInputEl?.value || null,
          reminderMinutes: Number(eventReminderInputEl?.value ?? 15),
          notes: eventNotesInputEl?.value || ''
        });
        if (eventTitleInputEl) eventTitleInputEl.value = '';
        if (eventNotesInputEl) eventNotesInputEl.value = '';
        selectedDateYmd = eventDateInputEl?.value || selectedDateYmd;
        await refresh();
        a11y?.announce?.('Calendar event added.', 'polite');
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Add event failed: ${err.message}`;
      }
    });

    taskFormEl?.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await postTask({
          title: taskTitleInputEl?.value?.trim() || '',
          dueDate: taskDueDateInputEl?.value || null,
          dueTime: taskDueTimeInputEl?.value || null,
          priority: taskPrioritySelectEl?.value || 'medium'
        });
        if (taskTitleInputEl) taskTitleInputEl.value = '';
        await refresh();
        a11y?.announce?.('Task added.', 'polite');
      } catch (err) {
        if (feedbackEl) feedbackEl.textContent = `Add task failed: ${err.message}`;
      }
    });
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;
    try {
      const month = toMonthStr(viewYear, viewMonthIdx);
      const [evtRes, taskRes] = await Promise.all([fetchEvents(month), fetchTasks()]);
      events = Array.isArray(evtRes?.events) ? evtRes.events : [];
      tasks = Array.isArray(taskRes?.tasks) ? taskRes.tasks : [];
      renderGrid();
      renderAgenda();
      renderTasks();
    } catch (err) {
      if (feedbackEl) feedbackEl.textContent = `Calendar unavailable: ${err.message}`;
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
