import { createQuickSettings } from '../core/quick-settings.mjs';
import { createNotifications } from '../core/notifications.mjs';
import { createClock } from './clock.mjs';
import { createCalendar } from './calendar.mjs';

export function createDailyP0aRouter(deps = {}) {
  const { db, emit } = deps;
  const quickSettings = deps.quickSettings || createQuickSettings({ db, emit });
  const notifications = deps.notifications || createNotifications({ db, emit, quickSettings });
  const clock = deps.clock || createClock({ db, emit, notifications });
  const calendar = deps.calendar || createCalendar({ db, emit, notifications });

  async function handleRoute(req, res, urlObj, helpers) {
    const { readJsonBody, sendJson, makeHttpError, matchPath } = helpers;
    const method = req.method || 'GET';
    const pathname = urlObj.pathname;

    if (!pathname.startsWith('/api/daily/')) {
      return false;
    }

    // 1. Quick Settings
    if (pathname === '/api/daily/quick-settings' && method === 'GET') {
      sendJson(res, 200, quickSettings.getSettings());
      return true;
    }

    if (pathname === '/api/daily/quick-settings' && method === 'PATCH') {
      const body = await readJsonBody(req);
      sendJson(res, 200, quickSettings.updateSettings(body));
      return true;
    }

    // 2. Notifications & DND
    if (pathname === '/api/daily/notifications' && method === 'GET') {
      const limit = urlObj.searchParams.get('limit');
      sendJson(res, 200, notifications.listNotifications({ limit }));
      return true;
    }

    if (pathname === '/api/daily/notifications' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = notifications.push(body);
      sendJson(res, 201, result);
      return true;
    }

    if (pathname === '/api/daily/notifications/read-all' && method === 'POST') {
      sendJson(res, 200, notifications.markAllRead());
      return true;
    }

    let params = matchPath(pathname, /^\/api\/daily\/notifications\/([^/]+)\/read$/);
    if (params && method === 'POST') {
      sendJson(res, 200, notifications.markRead(params[0]));
      return true;
    }

    if (pathname === '/api/daily/notifications' && method === 'DELETE') {
      sendJson(res, 200, notifications.clearAll());
      return true;
    }

    params = matchPath(pathname, /^\/api\/daily\/notifications\/([^/]+)$/);
    if (params && method === 'DELETE') {
      sendJson(res, 200, notifications.dismiss(params[0]));
      return true;
    }

    // 3. Clock / World Time / Alarms / Timers
    if (pathname === '/api/daily/clock/state' && method === 'GET') {
      sendJson(res, 200, clock.getState());
      return true;
    }

    if (pathname === '/api/daily/clock/cities' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 201, clock.addCity(body));
      return true;
    }

    params = matchPath(pathname, /^\/api\/daily\/clock\/cities\/([^/]+)$/);
    if (params && method === 'DELETE') {
      sendJson(res, 200, clock.deleteCity(params[0]));
      return true;
    }

    if (pathname === '/api/daily/clock/alarms' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 201, clock.createAlarm(body));
      return true;
    }

    params = matchPath(pathname, /^\/api\/daily\/clock\/alarms\/([^/]+)$/);
    if (params && method === 'PATCH') {
      const body = await readJsonBody(req);
      sendJson(res, 200, clock.updateAlarm(params[0], body));
      return true;
    }
    if (params && method === 'DELETE') {
      sendJson(res, 200, clock.deleteAlarm(params[0]));
      return true;
    }

    if (pathname === '/api/daily/clock/timers' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 201, clock.createTimer(body));
      return true;
    }

    params = matchPath(pathname, /^\/api\/daily\/clock\/timers\/([^/]+)\/action$/);
    if (params && method === 'POST') {
      const body = await readJsonBody(req);
      if (!body || typeof body.action !== 'string') {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Field "action" is required');
      }
      sendJson(res, 200, clock.timerAction(params[0], body.action));
      return true;
    }

    params = matchPath(pathname, /^\/api\/daily\/clock\/timers\/([^/]+)$/);
    if (params && method === 'DELETE') {
      sendJson(res, 200, clock.deleteTimer(params[0]));
      return true;
    }

    if (pathname === '/api/daily/clock/tick' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 200, clock.tick(body));
      return true;
    }

    // 4. Calendar & Tasks
    if (pathname === '/api/daily/calendar/events' && method === 'GET') {
      const month = urlObj.searchParams.get('month') || undefined;
      sendJson(res, 200, calendar.listEvents({ month }));
      return true;
    }

    if (pathname === '/api/daily/calendar/events' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 201, calendar.createEvent(body));
      return true;
    }

    params = matchPath(pathname, /^\/api\/daily\/calendar\/events\/([^/]+)$/);
    if (params && method === 'PATCH') {
      const body = await readJsonBody(req);
      sendJson(res, 200, calendar.updateEvent(params[0], body));
      return true;
    }
    if (params && method === 'DELETE') {
      sendJson(res, 200, calendar.deleteEvent(params[0]));
      return true;
    }

    if (pathname === '/api/daily/calendar/check-reminders' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 200, calendar.checkReminders(body));
      return true;
    }

    if (pathname === '/api/daily/tasks' && method === 'GET') {
      sendJson(res, 200, calendar.listTasks());
      return true;
    }

    if (pathname === '/api/daily/tasks' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 201, calendar.createTask(body));
      return true;
    }

    params = matchPath(pathname, /^\/api\/daily\/tasks\/([^/]+)$/);
    if (params && method === 'PATCH') {
      const body = await readJsonBody(req);
      sendJson(res, 200, calendar.updateTask(params[0], body));
      return true;
    }
    if (params && method === 'DELETE') {
      sendJson(res, 200, calendar.deleteTask(params[0]));
      return true;
    }

    return false;
  }

  async function shutdown() {
    if (typeof clock.shutdown === 'function') {
      clock.shutdown();
    }
  }

  return {
    handleRoute,
    shutdown,
    quickSettings,
    notifications,
    clock,
    calendar
  };
}
