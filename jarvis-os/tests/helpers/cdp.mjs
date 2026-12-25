import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeDirWithRetry } from './test-env.mjs';

export function findBrowserExecutable() {
  if (process.env.JARVIS_TEST_BROWSER && fs.existsSync(process.env.JARVIS_TEST_BROWSER)) {
    return process.env.JARVIS_TEST_BROWSER;
  }
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env.LocalAppData || path.join(os.homedir(), 'AppData', 'Local');

  const candidates = [
    path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

const KEY_DEFS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  F1: { key: 'F1', code: 'F1', windowsVirtualKeyCode: 112 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 }
};

function resolveKeyDescriptor(key) {
  if (KEY_DEFS[key]) return KEY_DEFS[key];
  if (/^[a-zA-Z]$/.test(key)) {
    const upper = key.toUpperCase();
    return {
      key,
      code: `Key${upper}`,
      windowsVirtualKeyCode: upper.charCodeAt(0)
    };
  }
  if (/^[0-9]$/.test(key)) {
    return {
      key,
      code: `Digit${key}`,
      windowsVirtualKeyCode: key.charCodeAt(0)
    };
  }
  return {
    key,
    code: key,
    windowsVirtualKeyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0
  };
}

export async function launchHeadlessBrowser() {
  const executablePath = findBrowserExecutable();
  if (!executablePath) {
    throw new Error('No Chrome or Edge executable found for headless CDP E2E tests');
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cdp-'));
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-extensions',
    '--disable-background-networking',
    '--window-size=1440,900',
    'about:blank'
  ];

  const proc = spawn(executablePath, args, {
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const wsBrowserUrl = await new Promise((resolve, reject) => {
    let stderrBuf = '';
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for DevTools WebSocket URL. stderr:\n${stderrBuf}`));
    }, 15000);
    timer.unref();

    function onData(chunk) {
      stderrBuf += chunk.toString('utf8');
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/i);
      if (match) {
        clearTimeout(timer);
        proc.stderr.off('data', onData);
        resolve(match[1]);
      }
    }

    proc.stderr.on('data', onData);
    proc.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited prematurely (${code}). stderr:\n${stderrBuf}`));
    });
  });

  const browserWs = new WebSocket(wsBrowserUrl);
  await new Promise((resolve, reject) => {
    browserWs.addEventListener('open', resolve, { once: true });
    browserWs.addEventListener('error', (e) => reject(new Error(`Browser WS error: ${e.message || 'failed'}`)), {
      once: true
    });
  });

  let nextId = 1;
  const pending = new Map();
  const eventListeners = new Map();

  browserWs.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id) {
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(`CDP ${entry.method} error: ${msg.error.message}`));
        } else {
          entry.resolve(msg.result || {});
        }
      }
      return;
    }
    if (msg.method) {
      const listeners = eventListeners.get(msg.method);
      if (listeners) {
        for (const fn of listeners) {
          fn(msg.params || {}, msg.sessionId || null);
        }
      }
    }
  });

  function send(method, params = {}, sessionId = undefined) {
    const id = nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, method });
      browserWs.send(JSON.stringify(payload));
    });
  }

  function on(method, fn) {
    let set = eventListeners.get(method);
    if (!set) {
      set = new Set();
      eventListeners.set(method, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  }

  // Find or create a page target and attach flattened session
  const targetsRes = await send('Target.getTargets');
  let pageTarget = (targetsRes.targetInfos || []).find((t) => t.type === 'page');
  if (!pageTarget) {
    const created = await send('Target.createTarget', { url: 'about:blank' });
    pageTarget = { targetId: created.targetId };
  }
  const { sessionId } = await send('Target.attachToTarget', {
    targetId: pageTarget.targetId,
    flatten: true
  });

  const consoleErrors = [];
  const pageExceptions = [];
  const cspOrLogErrors = [];
  const networkRequests = [];

  on('Runtime.consoleAPICalled', (params, sid) => {
    if (sid !== sessionId) return;
    if (params.type === 'error') {
      const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      consoleErrors.push(text);
      if (/content security policy|csp|refused to/i.test(text)) {
        cspOrLogErrors.push(text);
      }
    }
  });

  on('Runtime.exceptionThrown', (params, sid) => {
    if (sid !== sessionId) return;
    const desc =
      params.exceptionDetails?.exception?.description ||
      params.exceptionDetails?.text ||
      'Uncaught exception';
    pageExceptions.push(desc);
  });

  on('Log.entryAdded', (params, sid) => {
    if (sid !== sessionId) return;
    const entry = params.entry || {};
    const url = entry.url || '';
    if (entry.source === 'network' && url.endsWith('/favicon.ico')) {
      return;
    }
    if (entry.level === 'error' || entry.source === 'security') {
      cspOrLogErrors.push(`${entry.source || 'log'}:${entry.text || ''}${url ? ` (${url})` : ''}`);
    }
  });

  on('Network.requestWillBeSent', (params, sid) => {
    if (sid !== sessionId) return;
    if (params.request?.url) {
      networkRequests.push({
        url: params.request.url,
        method: params.request.method,
        type: params.type || 'Other'
      });
    }
  });

  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('DOM.enable', {}, sessionId);
  await send('Log.enable', {}, sessionId);
  await send('Network.enable', {}, sessionId);

  async function navigate(url) {
    const loadPromise = new Promise((resolve) => {
      const off = on('Page.loadEventFired', (_params, sid) => {
        if (sid === sessionId) {
          off();
          resolve();
        }
      });
    });
    await send('Page.navigate', { url }, sessionId);
    await Promise.race([
      loadPromise,
      new Promise((resolve) => setTimeout(resolve, 10000))
    ]);
  }

  async function reload() {
    const loadPromise = new Promise((resolve) => {
      const off = on('Page.loadEventFired', (_params, sid) => {
        if (sid === sessionId) {
          off();
          resolve();
        }
      });
    });
    await send('Page.reload', { ignoreCache: true }, sessionId);
    await Promise.race([
      loadPromise,
      new Promise((resolve) => setTimeout(resolve, 10000))
    ]);
  }

  async function evaluate(expression) {
    const res = await send(
      'Runtime.evaluate',
      {
        expression: `(async () => { return (${expression}); })()`,
        returnByValue: true,
        awaitPromise: true
      },
      sessionId
    );
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'Runtime.evaluate exception'
      );
    }
    return res.result?.value;
  }

  async function waitFor(predicateExpr, { timeoutMs = 8000, intervalMs = 50, label = 'predicate' } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const val = await evaluate(predicateExpr);
      if (val) return val;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
  }

  async function dispatchKey(key, { alt = false, ctrl = false, shift = false, meta = false } = {}) {
    const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (shift ? 8 : 0);
    const desc = resolveKeyDescriptor(key);
    const base = {
      modifiers,
      key: desc.key,
      code: desc.code,
      windowsVirtualKeyCode: desc.windowsVirtualKeyCode,
      nativeVirtualKeyCode: desc.windowsVirtualKeyCode
    };
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base }, sessionId);
    if (desc.key === 'Enter' && !ctrl && !alt && !meta) {
      await send(
        'Input.dispatchKeyEvent',
        { type: 'char', text: '\r', unmodifiedText: '\r', ...base },
        sessionId
      );
    } else if (desc.key.length === 1 && !ctrl && !alt && !meta) {
      await send('Input.dispatchKeyEvent', { type: 'char', text: desc.key, ...base }, sessionId);
    }
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, sessionId);
  }

  async function insertText(text) {
    await send('Input.insertText', { text: String(text) }, sessionId);
  }

  async function setViewport(width, height, { deviceScaleFactor = 1, mobile = false } = {}) {
    await send(
      'Emulation.setDeviceMetricsOverride',
      {
        width,
        height,
        deviceScaleFactor,
        mobile
      },
      sessionId
    );
  }

  async function clearViewport() {
    await send('Emulation.clearDeviceMetricsOverride', {}, sessionId);
  }

  async function close() {
    try {
      await Promise.race([
        send('Browser.close'),
        new Promise((r) => setTimeout(r, 2000))
      ]);
    } catch {
      // Ignore if already closing
    }

    try {
      browserWs.close();
    } catch {
      // Ignore
    }

    if (proc.exitCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // Ignore
          }
          resolve();
        }, 2000);
        timer.unref();
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    removeDirWithRetry(userDataDir);
  }

  return {
    executablePath,
    navigate,
    reload,
    evaluate,
    waitFor,
    dispatchKey,
    insertText,
    setViewport,
    clearViewport,
    close,
    getDiagnostics() {
      return {
        consoleErrors: [...consoleErrors],
        pageExceptions: [...pageExceptions],
        cspOrLogErrors: [...cspOrLogErrors],
        networkRequests: [...networkRequests]
      };
    },
    clearNetworkRequests() {
      networkRequests.length = 0;
    }
  };
}
