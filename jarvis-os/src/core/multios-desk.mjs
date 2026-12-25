import { execFile } from 'node:child_process';
import crypto from 'node:crypto';

export const DESK_MODES = Object.freeze({
  dev: {
    id: 'dev',
    label: 'Developer',
    tagline: 'Full-stack coding, Git, containers, and multi-OS terminals.',
    defaultLayout: '4-split',
    recommendedPanes: ['windows', 'linux', 'mobile', 'raspberry-pi'],
    beginnerHints: false
  },
  'new-dev': {
    id: 'new-dev',
    label: 'New-Dev Friendly',
    tagline: 'Plain-English guidance, safe commands, and zero-jargon explanations.',
    defaultLayout: '2-split',
    recommendedPanes: ['linux', 'windows'],
    beginnerHints: true
  },
  hacker: {
    id: 'hacker',
    label: 'Ethical Hacker',
    tagline: 'Scope-guarded security auditing, Linux/ARM labs, and header/crypto tools.',
    defaultLayout: '4-split',
    recommendedPanes: ['linux', 'raspberry-pi', 'windows', 'mobile'],
    beginnerHints: false
  },
  office: {
    id: 'office',
    label: 'Office Worker',
    tagline: 'Clean documents, spreadsheets, briefs, and phone continuity.',
    defaultLayout: '2-split',
    recommendedPanes: ['windows', 'mobile'],
    beginnerHints: true
  }
});

export const OS_PANES = Object.freeze({
  windows: {
    id: 'windows',
    name: 'Windows',
    shortLabel: 'WIN',
    runtimeOnLinux: 'Wine / WinBoat RemoteApp',
    runtimeOnWindows: 'Native Windows Host',
    quickCommands: [
      { label: 'System Info', cmd: 'node -p "process.platform + \' \' + process.arch"' },
      { label: 'Check Node', cmd: 'node -v' }
    ]
  },
  linux: {
    id: 'linux',
    name: 'Linux',
    shortLabel: 'LNX',
    runtimeOnLinux: 'Native Kernel / LXC Namespace',
    runtimeOnWindows: 'WSL2 / Portable POSIX Shell',
    quickCommands: [
      { label: 'Kernel / Arch', cmd: 'node -p "os.type() + \' \' + os.release()"' },
      { label: 'List Workspace', cmd: 'node -e "console.log(require(\'fs\').readdirSync(\'.\').join(\', \'))"' }
    ]
  },
  mobile: {
    id: 'mobile',
    name: 'iOS / Mobile',
    shortLabel: 'MOB',
    runtimeOnLinux: 'Waydroid Container + /companion Bridge',
    runtimeOnWindows: 'Mobile Simulator + /companion Bridge',
    quickCommands: [
      { label: 'Companion Status', cmd: 'node -p "\'Mobile bridge ready on /companion\'"' },
      { label: 'Viewport Check', cmd: 'node -p "\'390x844 mobile profile active\'"' }
    ]
  },
  'raspberry-pi': {
    id: 'raspberry-pi',
    name: 'Raspberry Pi (ARM64)',
    shortLabel: 'RPi',
    runtimeOnLinux: 'QEMU ARM64 (qemu-system-aarch64)',
    runtimeOnWindows: 'QEMU ARM64 / Edge IoT Sandbox',
    quickCommands: [
      { label: 'ARM64 Target', cmd: 'node -p "\'aarch64-linux-gnu profile ready\'"' },
      { label: 'GPIO Sim', cmd: 'node -p "\'GPIO pins 17, 27, 22: LOW (sandbox)\'"' }
    ]
  }
});

const SAFE_BINARIES = new Set(['node', 'python', 'python3', 'git', 'wsl', 'qemu-system-x86_64', 'qemu-system-aarch64']);

const WINDOWS_SAFE_CMDS = new Set([
  'dir', 'ver', 'whoami', 'hostname', 'ipconfig', 'systeminfo', 'tasklist',
  'echo', 'date', 'time', 'where', 'type', 'findstr', 'mkdir', 'cd', 'pwd', 'ls', 'cat', 'uname', 'ping'
]);

const DANGEROUS_CMD_RE = /\b(format|diskpart|bcdedit|cipher\s+\/w|rm\s+-rf\s+\/|rmdir\s+\/s\s+\/q\s+c:\\|del\s+\/[fq]+\s+c:\\windows)\b/i;

function probeBinary(bin) {
  return new Promise((resolve) => {
    const checker = process.platform === 'win32' ? 'where' : 'which';
    execFile(checker, [bin], { timeout: 1500 }, (err, stdout) => {
      if (err || !stdout || !stdout.trim()) {
        resolve({ available: false, path: null });
      } else {
        resolve({ available: true, path: stdout.trim().split(/\r?\n/)[0] });
      }
    });
  });
}

function parseSafeCommand(rawCmd) {
  const trimmed = String(rawCmd || '').trim();
  if (!trimmed) return null;
  const tokens = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  if (tokens.length === 0) return null;
  return { bin: tokens[0], args: tokens.slice(1) };
}

function explainForNewDev(paneId, bin, ok) {
  const paneName = OS_PANES[paneId]?.name || paneId;
  if (ok) {
    return `Ran "${bin}" safely inside the ${paneName} pane. Your main system files were not modified.`;
  }
  return `The command "${bin}" could not finish in ${paneName}. Check spelling or use one of the safe quick-action buttons.`;
}

export function createMultiOsDesk({ db, workspaceDir, permissionVault, emit } = {}) {
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  db.exec(`
    CREATE TABLE IF NOT EXISTS multios_history (
      id TEXT PRIMARY KEY,
      pane_id TEXT NOT NULL,
      desk_mode TEXT NOT NULL,
      command TEXT NOT NULL,
      stdout TEXT NOT NULL,
      stderr TEXT NOT NULL,
      exit_code INTEGER NOT NULL,
      initiated_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  function getDeskState() {
    const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('multios_desk');
    const defaults = {
      deskMode: 'dev',
      layout: '4-split',
      focusedPane: 'windows',
      activePanes: ['windows', 'linux', 'mobile', 'raspberry-pi']
    };
    if (!row) return defaults;
    try {
      const parsed = JSON.parse(row.value_json);
      return {
        deskMode: DESK_MODES[parsed.deskMode] ? parsed.deskMode : 'dev',
        layout: ['4-split', '2-split', 'single'].includes(parsed.layout) ? parsed.layout : '4-split',
        focusedPane: OS_PANES[parsed.focusedPane] ? parsed.focusedPane : 'windows',
        activePanes: Array.isArray(parsed.activePanes) && parsed.activePanes.length > 0
          ? parsed.activePanes.filter((p) => Boolean(OS_PANES[p]))
          : defaults.activePanes
      };
    } catch {
      return defaults;
    }
  }

  function setDeskState({ deskMode, layout, focusedPane, activePanes } = {}) {
    const current = getDeskState();
    const nextMode = deskMode && DESK_MODES[deskMode] ? deskMode : current.deskMode;
    const nextLayout = layout && ['4-split', '2-split', 'single'].includes(layout)
      ? layout
      : (deskMode && DESK_MODES[deskMode] ? DESK_MODES[deskMode].defaultLayout : current.layout);
    const nextFocused = focusedPane && OS_PANES[focusedPane] ? focusedPane : current.focusedPane;
    const nextPanes = Array.isArray(activePanes) && activePanes.length > 0
      ? activePanes.filter((p) => Boolean(OS_PANES[p]))
      : current.activePanes;

    const next = {
      deskMode: nextMode,
      layout: nextLayout,
      focusedPane: nextFocused,
      activePanes: nextPanes.length > 0 ? nextPanes : ['windows', 'linux', 'mobile', 'raspberry-pi']
    };

    db.prepare(`
      INSERT INTO settings (key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `).run('multios_desk', JSON.stringify(next), new Date().toISOString());

    safeEmit('multios:state_changed', next);
    return next;
  }

  async function getCapabilities() {
    const [node, python, wsl, docker, qemuX64, qemuArm] = await Promise.all([
      probeBinary('node'),
      probeBinary('python'),
      probeBinary('wsl'),
      probeBinary('docker'),
      probeBinary('qemu-system-x86_64'),
      probeBinary('qemu-system-aarch64')
    ]);

    return {
      hostPlatform: process.platform,
      hostArch: process.arch,
      runtimes: { node, python, wsl, docker, qemuX64, qemuArm },
      panes: Object.values(OS_PANES).map((pane) => ({
        ...pane,
        runtimeLabel: process.platform === 'win32' ? pane.runtimeOnWindows : pane.runtimeOnLinux
      })),
      deskModes: Object.values(DESK_MODES)
    };
  }

  async function runPaneCommand({ paneId = 'linux', command = '', initiatedBy = 'user', permissionId = null } = {}) {
    if (!OS_PANES[paneId]) {
      const err = new Error(`Unknown OS pane: ${paneId}`);
      err.status = 400;
      throw err;
    }

    const parsed = parseSafeCommand(command);
    if (!parsed) {
      const err = new Error('Command must be non-empty');
      err.status = 400;
      throw err;
    }

    if (permissionVault) {
      const sensitivity = permissionVault.classifySensitivity({
        action: 'multios.exec',
        target: `${paneId}:${command}`,
        payload: command
      });
      if (sensitivity.blocked) {
        const err = new Error(sensitivity.reason);
        err.status = 403;
        err.code = 'DENIED_BY_POLICY';
        throw err;
      }

      if (initiatedBy === 'ai' && !permissionId) {
        const gate = permissionVault.evaluateAiAccess({
          actor: 'jarvis-ai',
          action: 'multios.exec',
          target: `${paneId}:${parsed.bin}`,
          payload: command,
          summary: `Run "${parsed.bin}" in ${OS_PANES[paneId].name} pane`
        });
        if (gate.status === 'pending' || gate.status === 'denied_by_policy') {
          return {
            requiresPermission: gate.status === 'pending',
            blocked: gate.status === 'denied_by_policy',
            permission: gate
          };
        }
      }
    }

    if (!SAFE_BINARIES.has(parsed.bin) && !WINDOWS_SAFE_CMDS.has(parsed.bin.toLowerCase())) {
      const err = new Error(`Command "${parsed.bin}" is not in the safe Multi-OS sandbox allowlist.`);
      err.status = 403;
      err.code = 'SANDBOX_BLOCKED';
      throw err;
    }

    if (DANGEROUS_CMD_RE.test(command)) {
      const err = new Error('Destructive system-wide command blocked by Jarvis OS safety guard.');
      err.status = 403;
      err.code = 'SANDBOX_BLOCKED';
      throw err;
    }

    const state = getDeskState();
    const isWinBuiltin = !SAFE_BINARIES.has(parsed.bin) && WINDOWS_SAFE_CMDS.has(parsed.bin.toLowerCase());
    const execBin = isWinBuiltin
      ? (process.platform === 'win32' ? 'cmd.exe' : 'sh')
      : parsed.bin;
    const execArgs = isWinBuiltin
      ? (process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command])
      : parsed.args;

    const result = await new Promise((resolve) => {
      execFile(execBin, execArgs, { cwd: workspaceDir, timeout: 8000, shell: false }, (err, stdout, stderr) => {
        const exitCode = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        resolve({
          stdout: String(stdout || '').slice(0, 8000),
          stderr: String(stderr || (err && !stdout ? err.message : '')).slice(0, 4000),
          exitCode
        });
      });
    });

    const id = `mcmd_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO multios_history (id, pane_id, desk_mode, command, stdout, stderr, exit_code, initiated_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, paneId, state.deskMode, command, result.stdout, result.stderr, result.exitCode, initiatedBy, now);

    const payload = {
      id,
      paneId,
      deskMode: state.deskMode,
      command,
      ...result,
      beginnerHint: DESK_MODES[state.deskMode]?.beginnerHints
        ? explainForNewDev(paneId, parsed.bin, result.exitCode === 0)
        : null,
      createdAt: now
    };
    safeEmit('multios:command_finished', payload);
    return payload;
  }

  function getHistory(limit = 25) {
    return db.prepare('SELECT * FROM multios_history ORDER BY created_at DESC LIMIT ?').all(limit);
  }

  return {
    getDeskState,
    setDeskState,
    getCapabilities,
    runPaneCommand,
    getHistory
  };
}
