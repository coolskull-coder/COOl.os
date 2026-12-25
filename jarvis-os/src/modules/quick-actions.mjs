function makeError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

const WINDOW_ALIASES = new Map([
  ['dev', 'dev'],
  ['developer', 'dev'],
  ['code', 'dev'],
  ['designer', 'designer'],
  ['artboard', 'designer'],
  ['office', 'office'],
  ['docs', 'office'],
  ['security', 'security'],
  ['ai', 'ai'],
  ['training', 'ai'],
  ['system', 'system'],
  ['apps', 'system'],
  ['multios', 'multios'],
  ['multi-os', 'multios'],
  ['vault', 'vault'],
  ['privacy vault', 'vault'],
  ['companion', 'companion'],
  ['phone', 'companion'],
  ['explorer', 'explorer'],
  ['files', 'explorer'],
  ['terminal', 'terminal'],
  ['notepad', 'notepad'],
  ['calculator', 'calculator'],
  ['calc', 'calculator'],
  ['brave', 'brave'],
  ['tor', 'tor'],
  ['clock', 'clock'],
  ['timer', 'clock'],
  ['alarm', 'clock'],
  ['calendar', 'calendar'],
  ['tasks', 'calendar'],
  ['clipboard', 'clipboard'],
  ['capture', 'capture'],
  ['screenshot', 'capture'],
  ['trash', 'trash'],
  ['recycle bin', 'trash'],
  ['archive', 'archive'],
  ['zip', 'archive'],
  ['taskmanager', 'taskmanager'],
  ['task manager', 'taskmanager'],
  ['brief', 'brief'],
  ['morning brief', 'brief'],
  ['weather', 'brief'],
  ['backup', 'backup'],
  ['backups', 'backup'],
  ['recall', 'recall'],
  ['semantic recall', 'recall'],
  ['secrets-vault', 'secrets-vault'],
  ['personal vault', 'secrets-vault'],
  ['secrets', 'secrets-vault'],
  ['totp', 'secrets-vault'],
  ['passkeys', 'secrets-vault'],
  ['sync', 'sync'],
  ['local sync', 'sync']
]);

function parseDurationSeconds(expr) {
  const clean = String(expr || '').trim().toLowerCase();
  if (!clean) return null;
  let total = 0;
  let matched = false;
  const re = /(\d+)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds)\b/gi;
  let m;
  let consumed = '';
  while ((m = re.exec(clean)) !== null) {
    matched = true;
    consumed += m[0];
    const num = Number(m[1]);
    const unit = m[2][0];
    if (unit === 'h') total += num * 3600;
    else if (unit === 'm') total += num * 60;
    else total += num;
  }
  if (!matched) return null;
  const remainder = clean.replace(re, '').trim();
  return { durationSec: Math.max(1, total), label: remainder || `Timer ${consumed.trim()}` };
}

function normalizeHhmm(raw) {
  const m = /^(\d{1,2}):(\d{2})(?:\s*(am|pm))?$/i.exec(String(raw || '').trim());
  if (!m) return null;
  let hh = Number(m[1]);
  const mm = Number(m[2]);
  const mer = m[3]?.toLowerCase();
  if (mm < 0 || mm > 59) return null;
  if (mer) {
    if (hh < 1 || hh > 12) return null;
    if (mer === 'pm' && hh !== 12) hh += 12;
    if (mer === 'am' && hh === 12) hh = 0;
  } else if (hh < 0 || hh > 23) {
    return null;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function toTodayYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseTaskOrReminderInput(rawTitle, defaultPriority) {
  let title = String(rawTitle || '').trim();
  let dueTime = null;
  let dueDate = null;

  const atMatch = /\s+at\s+(\d{1,2}:\d{2}(?:\s*(?:am|pm))?)$/i.exec(title);
  if (atMatch) {
    const normalized = normalizeHhmm(atMatch[1]);
    if (normalized) {
      dueTime = normalized;
      dueDate = toTodayYmd();
      title = title.slice(0, atMatch.index).trim();
    }
  }

  return {
    title: title || 'Reminder',
    priority: defaultPriority,
    ...(dueDate ? { dueDate } : {}),
    ...(dueTime ? { dueTime } : {})
  };
}

export function createQuickActions({
  quickSettings,
  clock,
  calendar,
  backup,
  personalVault,
  emit
} = {}) {
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  function applyQuickSettings(patch) {
    if (typeof quickSettings?.updateSettings === 'function') {
      return quickSettings.updateSettings(patch);
    }
    if (typeof quickSettings?.update === 'function') {
      return quickSettings.update(patch);
    }
    return patch;
  }

  async function parseAndExecute({ text } = {}) {
    if (typeof text !== 'string' || !text.trim()) {
      throw makeError(400, 'VALIDATION_ERROR', 'text must be a non-empty string');
    }
    const raw = text.trim();
    const lower = raw.toLowerCase();

    // 1. Lock Personal Vault
    if (/^(?:lock\s+(?:personal\s+)?vault|vault\s+lock)$/i.test(lower)) {
      let locked = true;
      if (typeof personalVault?.lock === 'function') {
        const res = personalVault.lock();
        locked = res?.unlocked === false;
      }
      const out = {
        handled: true,
        intent: 'vault.lock',
        message: 'Personal Vault locked and in-memory key zeroed.',
        clientDirective: { type: 'lock-vault' },
        data: { unlocked: !locked }
      };
      safeEmit('daily:quick_action', out);
      return out;
    }

    // 2. Backup now
    if (/^(?:backup\s+now|run\s+backup|create\s+(?:backup|snapshot)|take\s+snapshot)$/i.test(lower)) {
      let snapshot = null;
      if (typeof backup?.createSnapshot === 'function') {
        snapshot = await backup.createSnapshot({ label: 'Quick Action Backup' });
      }
      const out = {
        handled: true,
        intent: 'backup.create',
        message: snapshot ? `Snapshot ${snapshot.id || 'created'} saved.` : 'Backup trigger dispatched.',
        clientDirective: { type: 'none' },
        data: snapshot || { queued: true }
      };
      safeEmit('daily:quick_action', out);
      return out;
    }

    // 3. Set timer
    const timerMatch = /^(?:set\s+(?:a\s+)?)?timer(?:\s+for)?\s+(.+)$/i.exec(raw);
    if (timerMatch) {
      const parsed = parseDurationSeconds(timerMatch[1]);
      if (!parsed) {
        throw makeError(400, 'VALIDATION_ERROR', 'Specify timer duration like "5m" or "30s"');
      }
      let timerData = { label: parsed.label, durationSec: parsed.durationSec, autoStart: true };
      if (typeof clock?.createTimer === 'function') {
        timerData = clock.createTimer(timerData);
      }
      const out = {
        handled: true,
        intent: 'clock.timer',
        message: `Timer "${parsed.label}" started for ${parsed.durationSec}s.`,
        clientDirective: { type: 'none' },
        data: timerData
      };
      safeEmit('daily:quick_action', out);
      return out;
    }

    // 4. Set alarm
    const alarmMatch = /^(?:set\s+(?:an\s+)?)?alarm(?:\s+(?:for|at))?\s+(\d{1,2}:\d{2}(?:\s*(?:am|pm))?)(?:\s+(.+))?$/i.exec(raw);
    if (alarmMatch) {
      const timeHhmm = normalizeHhmm(alarmMatch[1]);
      if (!timeHhmm) {
        throw makeError(400, 'VALIDATION_ERROR', 'Invalid alarm time; use HH:MM');
      }
      const label = (alarmMatch[2] || '').trim() || `Alarm ${timeHhmm}`;
      let alarmData = { label, timeHhmm, enabled: true };
      if (typeof clock?.createAlarm === 'function') {
        alarmData = clock.createAlarm(alarmData);
      }
      const out = {
        handled: true,
        intent: 'clock.alarm',
        message: `Alarm "${label}" set for ${timeHhmm}.`,
        clientDirective: { type: 'none' },
        data: alarmData
      };
      safeEmit('daily:quick_action', out);
      return out;
    }

    // 5. Remind me ...
    const remindMatch = /^remind\s+me(?:\s+to)?\s+(.+)$/i.exec(raw);
    if (remindMatch) {
      const taskInput = parseTaskOrReminderInput(remindMatch[1], 'high');
      let taskData = taskInput;
      if (typeof calendar?.createTask === 'function') {
        taskData = calendar.createTask(taskInput);
      }
      const out = {
        handled: true,
        intent: 'calendar.reminder',
        message: `Reminder added: "${taskInput.title}".`,
        clientDirective: { type: 'none' },
        data: taskData
      };
      safeEmit('daily:quick_action', out);
      return out;
    }

    // 6. Add task ...
    const taskMatch = /^(?:add|create|new)\s+task\s+(.+)$/i.exec(raw);
    if (taskMatch) {
      const taskInput = parseTaskOrReminderInput(taskMatch[1], 'medium');
      let taskData = taskInput;
      if (typeof calendar?.createTask === 'function') {
        taskData = calendar.createTask(taskInput);
      }
      const out = {
        handled: true,
        intent: 'calendar.task',
        message: `Task added: "${taskInput.title}".`,
        clientDirective: { type: 'none' },
        data: taskData
      };
      safeEmit('daily:quick_action', out);
      return out;
    }

    // 7. Mute / Unmute
    if (/^(?:mute(?:\s+audio|\s+sound|\s+volume)?)$/i.test(lower)) {
      const data = applyQuickSettings({ muted: true });
      const out = {
        handled: true,
        intent: 'settings.mute',
        message: 'Audio muted.',
        clientDirective: { type: 'none' },
        data
      };
      safeEmit('daily:quick_action', out);
      return out;
    }
    if (/^(?:unmute(?:\s+audio|\s+sound|\s+volume)?)$/i.test(lower)) {
      const data = applyQuickSettings({ muted: false });
      const out = {
        handled: true,
        intent: 'settings.unmute',
        message: 'Audio unmuted.',
        clientDirective: { type: 'none' },
        data
      };
      safeEmit('daily:quick_action', out);
      return out;
    }

    // 8. Volume
    const volMatch = /^(?:set\s+)?volume(?:\s+to)?\s+(\d{1,3})%?$/i.exec(lower);
    if (volMatch) {
      const volume = Math.max(0, Math.min(100, Number(volMatch[1])));
      const data = applyQuickSettings({ volume, muted: volume === 0 });
      const out = {
        handled: true,
        intent: 'settings.volume',
        message: `Volume set to ${volume}%.`,
        clientDirective: { type: 'none' },
        data
      };
      safeEmit('daily:quick_action', out);
      return out;
    }

    // 9. Brightness
    const brightMatch = /^(?:set\s+)?brightness(?:\s+to)?\s+(\d{1,3})%?$/i.exec(lower);
    if (brightMatch) {
      const brightness = Math.max(20, Math.min(100, Number(brightMatch[1])));
      const data = applyQuickSettings({ brightness });
      const out = {
        handled: true,
        intent: 'settings.brightness',
        message: `Brightness set to ${brightness}%.`,
        clientDirective: { type: 'none' },
        data
      };
      safeEmit('daily:quick_action', out);
      return out;
    }

    // 10. DND / Focus Mode
    const dndMatch = /^(?:(?:set|turn)\s+)?(?:dnd|do\s+not\s+disturb|focus(?:\s+mode)?)\s+(on|off|enable|disable)$/i.exec(lower);
    if (dndMatch) {
      const focusMode = dndMatch[1] === 'on' || dndMatch[1] === 'enable';
      const data = applyQuickSettings({ focusMode });
      const out = {
        handled: true,
        intent: 'settings.dnd',
        message: `Do Not Disturb ${focusMode ? 'enabled' : 'disabled'}.`,
        clientDirective: { type: 'none' },
        data
      };
      safeEmit('daily:quick_action', out);
      return out;
    }

    // 11. Window Snap
    const snapMatch = /^snap(?:\s+window)?\s+(left|right|max|maximize|maximized|top-left|top-right|bottom-left|bottom-right|restore|none)$/i.exec(lower);
    if (snapMatch) {
      let zone = snapMatch[1];
      if (zone === 'max' || zone === 'maximize') zone = 'maximized';
      if (zone === 'restore') zone = 'none';
      const out = {
        handled: true,
        intent: 'window.snap',
        message: `Snap active window: ${zone}.`,
        clientDirective: { type: 'snap', zone },
        data: { zone }
      };
      safeEmit('daily:quick_action', out);
      return out;
    }

    // 12. Virtual Workspace switch
    const wsMatch = /^(?:switch\s+(?:to\s+)?)?(?:workspace|desktop)\s+([1-4])$/i.exec(lower);
    if (wsMatch) {
      const workspace = Number(wsMatch[1]);
      const out = {
        handled: true,
        intent: 'window.workspace',
        message: `Switched to workspace ${workspace}.`,
        clientDirective: { type: 'workspace', workspace },
        data: { workspace }
      };
      safeEmit('daily:quick_action', out);
      return out;
    }

    // 13. Open Window
    const openMatch = /^(?:open|launch|show)\s+(.+)$/i.exec(lower);
    if (openMatch) {
      const key = openMatch[1].trim().replace(/\s+window$/, '');
      const windowId = WINDOW_ALIASES.get(key) || null;
      if (windowId) {
        const out = {
          handled: true,
          intent: 'window.open',
          message: `Opening ${windowId}.`,
          clientDirective: { type: 'open-window', windowId },
          data: { windowId }
        };
        safeEmit('daily:quick_action', out);
        return out;
      }
    }

    return {
      handled: false,
      intent: 'unknown',
      message: 'Unrecognized quick action. Try "set timer 5m", "set alarm 07:30", "volume 50", "snap left", or "open clock".',
      clientDirective: { type: 'none' }
    };
  }

  return {
    parseAndExecute
  };
}
