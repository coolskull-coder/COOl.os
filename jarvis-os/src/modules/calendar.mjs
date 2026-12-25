import crypto from 'node:crypto';

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const VALID_PRIORITIES = new Set(['low', 'medium', 'high']);

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toLocalYmd(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseLocalDateTime(ymd, hhmm) {
  const [y, m, d] = ymd.split('-').map(Number);
  const [hh, mm] = (hhmm || '09:00').split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0);
}

function mapEventRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    dateYmd: row.date_ymd,
    startTime: row.start_time ?? null,
    endTime: row.end_time ?? null,
    notes: row.notes || '',
    reminderMinutes: Number(row.reminder_minutes ?? 15),
    reminderSent: Boolean(row.reminder_sent),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapTaskRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    dueDate: row.due_date ?? null,
    dueTime: row.due_time ?? null,
    priority: row.priority,
    completed: Boolean(row.completed),
    reminderSent: Boolean(row.reminder_sent),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function createCalendar({ db, emit, notifications } = {}) {
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  db.exec(`
    CREATE TABLE IF NOT EXISTS calendar_events (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      date_ymd TEXT NOT NULL,
      start_time TEXT,
      end_time TEXT,
      notes TEXT NOT NULL DEFAULT '',
      reminder_minutes INTEGER NOT NULL DEFAULT 15,
      reminder_sent INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      due_date TEXT,
      due_time TEXT,
      priority TEXT NOT NULL DEFAULT 'medium',
      completed INTEGER NOT NULL DEFAULT 0,
      reminder_sent INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  function listEvents({ month } = {}) {
    if (month !== undefined && month !== null && month !== '') {
      const cleanMonth = String(month).trim();
      if (!MONTH_RE.test(cleanMonth)) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Query "month" must match YYYY-MM');
      }
      const rows = db
        .prepare('SELECT * FROM calendar_events WHERE date_ymd LIKE ? ORDER BY date_ymd ASC, start_time ASC, created_at ASC')
        .all(`${cleanMonth}-%`);
      return {
        events: rows.map(mapEventRow)
      };
    }
    const rows = db
      .prepare('SELECT * FROM calendar_events ORDER BY date_ymd ASC, start_time ASC, created_at ASC')
      .all();
    return {
      events: rows.map(mapEventRow)
    };
  }

  function createEvent({
    title,
    dateYmd,
    startTime = null,
    endTime = null,
    notes = '',
    reminderMinutes = 15
  } = {}) {
    if (typeof title !== 'string' || !title.trim()) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Event "title" must be a non-empty string');
    }
    if (typeof dateYmd !== 'string' || !YMD_RE.test(dateYmd.trim())) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Event "dateYmd" must match YYYY-MM-DD');
    }
    let cleanStart = null;
    if (startTime !== null && startTime !== undefined && startTime !== '') {
      if (typeof startTime !== 'string' || !HHMM_RE.test(startTime.trim())) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Event "startTime" must match HH:MM');
      }
      cleanStart = startTime.trim();
    }
    let cleanEnd = null;
    if (endTime !== null && endTime !== undefined && endTime !== '') {
      if (typeof endTime !== 'string' || !HHMM_RE.test(endTime.trim())) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Event "endTime" must match HH:MM');
      }
      cleanEnd = endTime.trim();
    }
    if (notes !== undefined && notes !== null && typeof notes !== 'string') {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Event "notes" must be a string');
    }
    const remMin = Number(reminderMinutes);
    if (!Number.isInteger(remMin) || remMin < 0 || remMin > 10080) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Event "reminderMinutes" must be an integer between 0 and 10080');
    }

    const id = `evt_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO calendar_events (
        id, title, date_ymd, start_time, end_time, notes, reminder_minutes, reminder_sent, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(
      id,
      title.trim().slice(0, 200),
      dateYmd.trim(),
      cleanStart,
      cleanEnd,
      String(notes || '').slice(0, 2000),
      remMin,
      now,
      now
    );

    const event = mapEventRow(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id));
    safeEmit('daily:calendar_changed', { type: 'event_created', event });
    return { event };
  }

  function updateEvent(id, patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Event update patch must be an object');
    }
    const existing = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id);
    if (!existing) {
      throw makeHttpError(404, 'NOT_FOUND', `Calendar event "${id}" not found`);
    }

    let nextTitle = existing.title;
    let nextDate = existing.date_ymd;
    let nextStart = existing.start_time;
    let nextEnd = existing.end_time;
    let nextNotes = existing.notes;
    let nextRemMin = Number(existing.reminder_minutes ?? 15);
    let nextRemSent = Number(existing.reminder_sent ?? 0);

    if (Object.prototype.hasOwnProperty.call(patch, 'title')) {
      if (typeof patch.title !== 'string' || !patch.title.trim()) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Event "title" must be a non-empty string');
      }
      nextTitle = patch.title.trim().slice(0, 200);
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'dateYmd')) {
      if (typeof patch.dateYmd !== 'string' || !YMD_RE.test(patch.dateYmd.trim())) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Event "dateYmd" must match YYYY-MM-DD');
      }
      nextDate = patch.dateYmd.trim();
      nextRemSent = 0;
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'startTime')) {
      if (patch.startTime === null || patch.startTime === '') {
        nextStart = null;
      } else if (typeof patch.startTime !== 'string' || !HHMM_RE.test(patch.startTime.trim())) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Event "startTime" must match HH:MM');
      } else {
        nextStart = patch.startTime.trim();
      }
      nextRemSent = 0;
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'endTime')) {
      if (patch.endTime === null || patch.endTime === '') {
        nextEnd = null;
      } else if (typeof patch.endTime !== 'string' || !HHMM_RE.test(patch.endTime.trim())) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Event "endTime" must match HH:MM');
      } else {
        nextEnd = patch.endTime.trim();
      }
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'notes')) {
      if (patch.notes !== null && typeof patch.notes !== 'string') {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Event "notes" must be a string');
      }
      nextNotes = String(patch.notes || '').slice(0, 2000);
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'reminderMinutes')) {
      const remMin = Number(patch.reminderMinutes);
      if (!Number.isInteger(remMin) || remMin < 0 || remMin > 10080) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Event "reminderMinutes" must be an integer between 0 and 10080');
      }
      nextRemMin = remMin;
      nextRemSent = 0;
    }

    const now = new Date().toISOString();
    db.prepare(`
      UPDATE calendar_events
      SET title = ?, date_ymd = ?, start_time = ?, end_time = ?, notes = ?,
          reminder_minutes = ?, reminder_sent = ?, updated_at = ?
      WHERE id = ?
    `).run(nextTitle, nextDate, nextStart, nextEnd, nextNotes, nextRemMin, nextRemSent, now, id);

    const event = mapEventRow(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id));
    safeEmit('daily:calendar_changed', { type: 'event_updated', event });
    return { event };
  }

  function deleteEvent(id) {
    const res = db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
    if (!res || Number(res.changes) === 0) {
      throw makeHttpError(404, 'NOT_FOUND', `Calendar event "${id}" not found`);
    }
    safeEmit('daily:calendar_changed', { type: 'event_deleted', id });
    return { deleted: true, id };
  }

  function listTasks() {
    const rows = db
      .prepare('SELECT * FROM daily_tasks ORDER BY completed ASC, due_date ASC, created_at DESC')
      .all();
    return {
      tasks: rows.map(mapTaskRow)
    };
  }

  function createTask({
    title,
    dueDate = null,
    dueTime = null,
    priority = 'medium',
    completed = false
  } = {}) {
    if (typeof title !== 'string' || !title.trim()) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Task "title" must be a non-empty string');
    }
    let cleanDate = null;
    if (dueDate !== null && dueDate !== undefined && dueDate !== '') {
      if (typeof dueDate !== 'string' || !YMD_RE.test(dueDate.trim())) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Task "dueDate" must match YYYY-MM-DD');
      }
      cleanDate = dueDate.trim();
    }
    let cleanTime = null;
    if (dueTime !== null && dueTime !== undefined && dueTime !== '') {
      if (typeof dueTime !== 'string' || !HHMM_RE.test(dueTime.trim())) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Task "dueTime" must match HH:MM');
      }
      cleanTime = dueTime.trim();
    }
    const cleanPriority = String(priority || 'medium').toLowerCase();
    if (!VALID_PRIORITIES.has(cleanPriority)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Task "priority" must be low, medium, or high');
    }
    if (typeof completed !== 'boolean') {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Task "completed" must be a boolean');
    }

    const id = `tsk_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO daily_tasks (id, title, due_date, due_time, priority, completed, reminder_sent, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(id, title.trim().slice(0, 200), cleanDate, cleanTime, cleanPriority, completed ? 1 : 0, now, now);

    const task = mapTaskRow(db.prepare('SELECT * FROM daily_tasks WHERE id = ?').get(id));
    safeEmit('daily:calendar_changed', { type: 'task_created', task });
    return { task };
  }

  function updateTask(id, patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Task update patch must be an object');
    }
    const existing = db.prepare('SELECT * FROM daily_tasks WHERE id = ?').get(id);
    if (!existing) {
      throw makeHttpError(404, 'NOT_FOUND', `Task "${id}" not found`);
    }

    let nextTitle = existing.title;
    let nextDate = existing.due_date;
    let nextTime = existing.due_time;
    let nextPriority = existing.priority;
    let nextCompleted = Boolean(existing.completed);
    let nextRemSent = Number(existing.reminder_sent ?? 0);

    if (Object.prototype.hasOwnProperty.call(patch, 'title')) {
      if (typeof patch.title !== 'string' || !patch.title.trim()) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Task "title" must be a non-empty string');
      }
      nextTitle = patch.title.trim().slice(0, 200);
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'dueDate')) {
      if (patch.dueDate === null || patch.dueDate === '') {
        nextDate = null;
      } else if (typeof patch.dueDate !== 'string' || !YMD_RE.test(patch.dueDate.trim())) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Task "dueDate" must match YYYY-MM-DD');
      } else {
        nextDate = patch.dueDate.trim();
      }
      nextRemSent = 0;
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'dueTime')) {
      if (patch.dueTime === null || patch.dueTime === '') {
        nextTime = null;
      } else if (typeof patch.dueTime !== 'string' || !HHMM_RE.test(patch.dueTime.trim())) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Task "dueTime" must match HH:MM');
      } else {
        nextTime = patch.dueTime.trim();
      }
      nextRemSent = 0;
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'priority')) {
      const cleanPriority = String(patch.priority || '').toLowerCase();
      if (!VALID_PRIORITIES.has(cleanPriority)) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Task "priority" must be low, medium, or high');
      }
      nextPriority = cleanPriority;
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'completed')) {
      if (typeof patch.completed !== 'boolean') {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Task "completed" must be a boolean');
      }
      nextCompleted = patch.completed;
    }

    const now = new Date().toISOString();
    db.prepare(`
      UPDATE daily_tasks
      SET title = ?, due_date = ?, due_time = ?, priority = ?, completed = ?, reminder_sent = ?, updated_at = ?
      WHERE id = ?
    `).run(nextTitle, nextDate, nextTime, nextPriority, nextCompleted ? 1 : 0, nextRemSent, now, id);

    const task = mapTaskRow(db.prepare('SELECT * FROM daily_tasks WHERE id = ?').get(id));
    safeEmit('daily:calendar_changed', { type: 'task_updated', task });
    return { task };
  }

  function deleteTask(id) {
    const res = db.prepare('DELETE FROM daily_tasks WHERE id = ?').run(id);
    if (!res || Number(res.changes) === 0) {
      throw makeHttpError(404, 'NOT_FOUND', `Task "${id}" not found`);
    }
    safeEmit('daily:calendar_changed', { type: 'task_deleted', id });
    return { deleted: true, id };
  }

  function checkReminders({ now } = {}) {
    let nowDate;
    if (now !== undefined && now !== null) {
      nowDate = now instanceof Date ? now : new Date(now);
      if (Number.isNaN(nowDate.getTime())) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "now" must be a valid date string');
      }
    } else {
      nowDate = new Date();
    }

    const nowMs = nowDate.getTime();
    const todayYmd = toLocalYmd(nowDate);
    const triggered = [];

    // 1. Scan due calendar events
    const pendingEvents = db
      .prepare('SELECT * FROM calendar_events WHERE reminder_sent = 0 ORDER BY date_ymd ASC, start_time ASC')
      .all();

    for (const row of pendingEvents) {
      const eventDate = parseLocalDateTime(row.date_ymd, row.start_time || '09:00');
      const remMin = Number(row.reminder_minutes ?? 15);
      const triggerAtMs = eventDate.getTime() - remMin * 60_000;
      if (triggerAtMs <= nowMs) {
        db.prepare('UPDATE calendar_events SET reminder_sent = 1 WHERE id = ?').run(row.id);
        const event = mapEventRow(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(row.id));
        const body = `${event.title} on ${event.dateYmd}${event.startTime ? ` at ${event.startTime}` : ''}`;
        let notification = null;
        if (notifications && typeof notifications.push === 'function') {
          const pushed = notifications.push({
            source: 'calendar',
            title: `Upcoming Event: ${event.title}`,
            body,
            priority: 'normal',
            actionView: 'calendar'
          });
          notification = pushed.notification;
        }
        triggered.push({ kind: 'event', id: event.id, title: event.title, notification });
      }
    }

    // 2. Scan due uncompleted tasks
    const pendingTasks = db
      .prepare('SELECT * FROM daily_tasks WHERE completed = 0 AND reminder_sent = 0 AND due_date IS NOT NULL ORDER BY due_date ASC')
      .all();

    for (const row of pendingTasks) {
      let isDue = false;
      if (row.due_time) {
        const dueDate = parseLocalDateTime(row.due_date, row.due_time);
        isDue = dueDate.getTime() <= nowMs;
      } else {
        isDue = row.due_date <= todayYmd;
      }
      if (isDue) {
        db.prepare('UPDATE daily_tasks SET reminder_sent = 1 WHERE id = ?').run(row.id);
        const task = mapTaskRow(db.prepare('SELECT * FROM daily_tasks WHERE id = ?').get(row.id));
        const body = `Task due ${task.dueDate}${task.dueTime ? ` ${task.dueTime}` : ''} (${task.priority} priority)`;
        let notification = null;
        if (notifications && typeof notifications.push === 'function') {
          const pushed = notifications.push({
            source: 'calendar',
            title: `Task Due: ${task.title}`,
            body,
            priority: task.priority === 'high' ? 'high' : 'normal',
            actionView: 'calendar'
          });
          notification = pushed.notification;
        }
        triggered.push({ kind: 'task', id: task.id, title: task.title, notification });
      }
    }

    return {
      triggered
    };
  }

  return {
    listEvents,
    createEvent,
    updateEvent,
    deleteEvent,
    listTasks,
    createTask,
    updateTask,
    deleteTask,
    checkReminders
  };
}
