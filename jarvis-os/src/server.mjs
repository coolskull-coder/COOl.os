import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { openDatabase } from './core/db.mjs';
import { createPrivacyGuard } from './core/privacy-guard.mjs';
import { createSystemMetrics } from './core/system-metrics.mjs';
import { createAppLauncher } from './core/app-launcher.mjs';
import { createAiRouter } from './core/ai-router.mjs';
import { createLocalModelManager } from './core/local-models.mjs';
import { createTrainingManager } from './core/training-manager.mjs';
import { createAutomationEngine } from './core/automation-engine.mjs';
import { createPhoneCompanion } from './core/phone-companion.mjs';
import { createManagerAgent } from './core/manager-agent.mjs';
import { createPermissionVault } from './core/permission-vault.mjs';
import { createMultiOsDesk } from './core/multios-desk.mjs';
import { createDevModule } from './modules/dev.mjs';
import { createDesignerModule } from './modules/designer.mjs';
import { createOfficeModule } from './modules/office.mjs';
import { createSecurityModule } from './modules/security.mjs';
import { createDailyP0aRouter } from './modules/daily-p0a-router.mjs';
import { createDailyP0bRouter } from './modules/daily-p0b-router.mjs';
import { createDailyP1Router } from './modules/daily-p1-router.mjs';
import { createDailyP2Router } from './modules/daily-p2-router.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MAX_BODY_BYTES = 2 * 1024 * 1024;

const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-src 'self'"
});

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.mjs', 'application/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.ico', 'image/x-icon'],
  ['.txt', 'text/plain; charset=utf-8']
]);

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function applySecurityHeaders(res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(name, value);
  }
}

function sendJson(res, status, payload) {
  applySecurityHeaders(res);
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendRaw(res, status, contentType, body) {
  applySecurityHeaders(res);
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendError(res, err) {
  const status =
    Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599
      ? err.status
      : 500;
  const code =
    typeof err?.code === 'string' && err.code
      ? err.code
      : status === 404
        ? 'NOT_FOUND'
        : status === 400
          ? 'BAD_REQUEST'
          : 'INTERNAL_ERROR';
  const message = err?.message || 'Internal server error';
  const payload = { error: message, code };
  if (Array.isArray(err?.attempts)) {
    payload.attempts = err.attempts;
  }
  sendJson(res, status, payload);
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        settled = true;
        req.destroy();
        reject(makeHttpError(400, 'VALIDATION_ERROR', 'Request body exceeds 2 MB limit'));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(makeHttpError(400, 'VALIDATION_ERROR', 'JSON body must be an object'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(makeHttpError(400, 'BAD_REQUEST', 'Invalid JSON request body'));
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(makeHttpError(400, 'BAD_REQUEST', err?.message || 'Failed to read request body'));
    });
  });
}

function isSameOrInside(targetPath, rootPath) {
  const normTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
  const normRoot = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath;
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  return normTarget.startsWith(prefix);
}

function resolveStaticFile(pathname, publicRealRoot) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw makeHttpError(400, 'BAD_REQUEST', 'Malformed request URI');
  }

  if (decoded.includes('\0') || decoded.includes('\\')) {
    throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Forbidden path characters');
  }

  const normalizedRel =
    decoded === '/'
      ? 'index.html'
      : decoded === '/companion' || decoded === '/companion/'
        ? 'companion.html'
        : decoded.replace(/^\/+/, '');
  const segments = normalizedRel.split('/');
  if (segments.some((seg) => seg === '..')) {
    throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Path traversal is forbidden');
  }

  const candidate = path.resolve(publicRealRoot, normalizedRel);
  if (!isSameOrInside(candidate, publicRealRoot)) {
    throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Resolved static path escapes public root');
  }

  if (!fs.existsSync(candidate)) {
    throw makeHttpError(404, 'NOT_FOUND', 'Static resource not found');
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync(candidate);
  } catch {
    throw makeHttpError(404, 'NOT_FOUND', 'Static resource not found');
  }

  if (!isSameOrInside(realTarget, publicRealRoot)) {
    throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Symlink escapes public root');
  }

  const stat = fs.statSync(realTarget);
  if (!stat.isFile()) {
    throw makeHttpError(404, 'NOT_FOUND', 'Static resource not found');
  }

  const ext = path.extname(realTarget).toLowerCase();
  const contentType = MIME_TYPES.get(ext) || 'application/octet-stream';
  return { filePath: realTarget, contentType };
}

function matchPath(pathname, regex) {
  const m = regex.exec(pathname);
  if (!m) return null;
  return m.slice(1).map((v) => {
    try {
      return decodeURIComponent(v);
    } catch {
      throw makeHttpError(400, 'BAD_REQUEST', 'Malformed path parameter');
    }
  });
}

export async function createApp({
  dataDir = path.resolve('.jarvis-data'),
  host = '127.0.0.1',
  port = 4170
} = {}) {
  const dbHandle = openDatabase(dataDir);
  const sseClients = new Set();

  function emit(event, payload) {
    if (sseClients.size === 0) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload ?? {})}\n\n`;
    for (const res of sseClients) {
      try {
        if (!res.destroyed && !res.writableEnded) {
          res.write(frame);
        } else {
          sseClients.delete(res);
        }
      } catch {
        sseClients.delete(res);
      }
    }
  }

  const privacyGuard = createPrivacyGuard({ db: dbHandle.db, emit });
  const permissionVault = createPermissionVault({ db: dbHandle.db, emit });
  const multiosDesk = createMultiOsDesk({
    db: dbHandle.db,
    workspaceDir: dbHandle.workspaceDir,
    permissionVault,
    emit
  });
  const appLauncher = createAppLauncher({
    db: dbHandle.db,
    workspaceDir: dbHandle.workspaceDir,
    emit
  });
  const systemMetrics = createSystemMetrics({
    db: dbHandle.db,
    dataDir: dbHandle.dataDir,
    appLauncher,
    privacyGuard
  });
  const aiRouter = createAiRouter({
    db: dbHandle.db,
    secretKey: dbHandle.secretKey,
    privacyGuard,
    emit
  });
  const localModels = createLocalModelManager({
    db: dbHandle.db,
    modelsDir: dbHandle.modelsDir,
    privacyGuard,
    emit
  });
  const training = createTrainingManager({
    db: dbHandle.db,
    checkpointsDir: dbHandle.checkpointsDir,
    emit
  });
  const dev = createDevModule({ workspaceDir: dbHandle.workspaceDir });
  const designer = createDesignerModule({ db: dbHandle.db });
  const office = createOfficeModule({ db: dbHandle.db });
  const security = createSecurityModule({ db: dbHandle.db, privacyGuard });
  const phoneCompanion = createPhoneCompanion({
    db: dbHandle.db,
    dataDir: dbHandle.dataDir,
    systemMetrics,
    privacyGuard,
    emit
  });
  const managerAgent = createManagerAgent({
    db: dbHandle.db,
    dev,
    designer,
    office,
    security,
    aiRouter,
    appLauncher,
    phoneCompanion,
    emit
  });
  const automation = createAutomationEngine({
    db: dbHandle.db,
    dev,
    designer,
    office,
    security,
    aiRouter,
    localModels,
    training,
    appLauncher,
    privacyGuard,
    managerAgent,
    phoneCompanion,
    emit
  });

  const p0aRouter = createDailyP0aRouter({
    db: dbHandle.db,
    emit
  });
  const p0bRouter = createDailyP0bRouter({
    db: dbHandle.db,
    dataDir: dbHandle.dataDir,
    workspaceDir: dbHandle.workspaceDir,
    dev,
    systemMetrics,
    appLauncher,
    training,
    managerAgent,
    permissionVault,
    emit
  });
  const p1Router = createDailyP1Router({
    db: dbHandle.db,
    dataDir: dbHandle.dataDir,
    workspaceDir: dbHandle.workspaceDir,
    dev,
    archive: p0bRouter.archive,
    systemMetrics,
    privacyGuard,
    permissionVault,
    emit
  });
  const quickSettingsAdapter = {
    ...p0aRouter.quickSettings,
    update: (patch) => p0aRouter.quickSettings.updateSettings(patch)
  };
  const p2Router = createDailyP2Router({
    db: dbHandle.db,
    dataDir: dbHandle.dataDir,
    workspaceDir: dbHandle.workspaceDir,
    secretKey: dbHandle.secretKey,
    permissionVault,
    quickSettings: quickSettingsAdapter,
    clock: p0aRouter.clock,
    calendar: p0aRouter.calendar,
    backup: p1Router.backup,
    emit
  });
  const dailyRouters = [p0aRouter, p0bRouter, p1Router, p2Router];
  const routeHelpers = { readJsonBody, sendJson, sendRaw, makeHttpError, matchPath };

  const publicRealRoot = fs.existsSync(PUBLIC_DIR) ? fs.realpathSync(PUBLIC_DIR) : PUBLIC_DIR;
  let boundPort = port;
  let boundUrl = `http://${host}:${port}`;

  const keepAliveTimer = setInterval(() => {
    for (const res of sseClients) {
      try {
        if (!res.destroyed && !res.writableEnded) {
          res.write(': keepalive\n\n');
        } else {
          sseClients.delete(res);
        }
      } catch {
        sseClients.delete(res);
      }
    }
  }, 25000);
  keepAliveTimer.unref();

  async function handleApiRequest(req, res, urlObj) {
    const method = (req.method || 'GET').toUpperCase();
    const pathname = urlObj.pathname;

    // 1. Health & SSE
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, name: 'Jarvis OS', version: '1.0.0' });
    }

    if (method === 'GET' && pathname === '/api/events') {
      applySecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive'
      });
      sseClients.add(res);
      res.write(`event: connected\ndata: ${JSON.stringify({ ts: new Date().toISOString() })}\n\n`);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    // 2. System, Privacy & Accessibility (R4)
    if (method === 'GET' && pathname === '/api/system/health') {
      return sendJson(res, 200, systemMetrics.getHealthSnapshot());
    }
    if (method === 'GET' && pathname === '/api/system/os-solutions') {
      return sendJson(res, 200, systemMetrics.getOsPainPointsMatrix());
    }
    if (method === 'GET' && pathname === '/api/system/privacy-audit') {
      return sendJson(res, 200, privacyGuard.getAuditReport());
    }
    if (method === 'PATCH' && pathname === '/api/system/privacy') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, privacyGuard.updateSettings(body));
    }
    if (method === 'GET' && pathname === '/api/system/accessibility') {
      return sendJson(res, 200, systemMetrics.getAccessibilitySettings());
    }
    if (method === 'PATCH' && pathname === '/api/system/accessibility') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, systemMetrics.updateAccessibilitySettings(body));
    }
    if (method === 'GET' && pathname === '/api/system/host-browsers') {
      const home = process.env.USERPROFILE || process.env.HOME || '';
      const localApp = process.env.LOCALAPPDATA || '';
      const candidates = {
        brave: [
          'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
          path.join(localApp, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
          '/usr/bin/brave-browser',
          '/usr/bin/brave'
        ],
        tor: [
          path.join(home, 'Desktop', 'Tor Browser', 'Browser', 'firefox.exe'),
          path.join(localApp, 'Tor Browser', 'Browser', 'firefox.exe'),
          'C:\\Program Files\\Tor Browser\\Browser\\firefox.exe',
          '/usr/bin/torbrowser-launcher',
          '/usr/bin/tor-browser'
        ]
      };
      const findFirst = (list) => list.find((p) => p && fs.existsSync(p)) || null;
      return sendJson(res, 200, {
        brave: { installed: Boolean(findFirst(candidates.brave)), path: findFirst(candidates.brave) },
        tor: { installed: Boolean(findFirst(candidates.tor)), path: findFirst(candidates.tor) }
      });
    }
    if (method === 'GET' && pathname === '/api/browser/view') {
      let rawUrl = urlObj.searchParams.get('url') || '';
      const mode = urlObj.searchParams.get('mode') === 'tor' ? 'tor' : 'brave';
      if (!/^https?:\/\//i.test(rawUrl)) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'SAMEORIGIN' });
        res.end('<html><body><p>Enter a valid http:// or https:// URL.</p></body></html>');
        return;
      }
      // Forward extra search query params (e.g. ?q=... from DuckDuckGo form submissions)
      const targetObj = new URL(rawUrl);
      for (const [k, v] of urlObj.searchParams.entries()) {
        if (k !== 'url' && k !== 'mode') {
          targetObj.searchParams.set(k, v);
        }
      }
      rawUrl = targetObj.toString();

      try {
        privacyGuard.checkOutbound(rawUrl, { category: 'browser', method: 'GET' });
      } catch (err) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'SAMEORIGIN' });
        res.end(`<html><body><h3>Blocked by Privacy Guard</h3><p>${err.message}</p></body></html>`);
        return;
      }
      try {
        const upstream = await fetch(rawUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 JarvisPrivacyBrowser/1.0',
            'Accept': 'text/html,application/xhtml+xml,text/plain,*/*'
          },
          redirect: 'follow',
          signal: AbortSignal.timeout(10000)
        });
        const ct = upstream.headers.get('content-type') || 'text/html; charset=utf-8';
        let body = await upstream.text();
        if (ct.includes('html')) {
          const safeBase = rawUrl.replace(/"/g, '&quot;');
          const proxyUrl = (href) => {
            try {
              const abs = new URL(href, rawUrl).toString();
              if (!/^https?:\/\//i.test(abs)) return href;
              return `/api/browser/view?mode=${mode}&url=${encodeURIComponent(abs)}`;
            } catch {
              return href;
            }
          };
          const banner = `<div style="font-family:sans-serif;font-size:12px;padding:6px 10px;background:#111827;color:#e5e7eb;border-bottom:1px solid #374151;">${mode === 'tor' ? 'Tor Privacy Proxy' : 'Brave Shields Proxy'} · ${safeBase}</div>`;
          body = body
            .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
            .replace(/\bhref=(["'])([^"']+)\1/gi, (_, q, href) => `href=${q}${proxyUrl(href)}${q}`)
            .replace(/<form\b([^>]*)>/gi, (tag, attrs) => {
              const actMatch = attrs.match(/\baction=(["'])([^"']*)\1/i);
              const absAction = actMatch ? (() => { try { return new URL(actMatch[2], rawUrl).toString(); } catch { return rawUrl; } })() : rawUrl;
              const cleaned = attrs
                .replace(/\baction=(["'])[^"']*\1/gi, '')
                .replace(/\bmethod=(["'])[^"']*\1/gi, '');
              return `<form action="/api/browser/view" method="get"${cleaned}><input type="hidden" name="mode" value="${mode}"><input type="hidden" name="url" value="${absAction.replace(/"/g, '&quot;')}">`;
            })
            .replace(/<head([^>]*)>/i, `<head$1><base href="${safeBase}">`)
            .replace(/<body([^>]*)>/i, `<body$1>${banner}`);
        }
        res.writeHead(200, {
          'Content-Type': ct.includes('html') ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'SAMEORIGIN',
          'Referrer-Policy': 'no-referrer'
        });
        res.end(body);
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'SAMEORIGIN' });
        res.end(`<html><body><h3>Could not load page</h3><p>${String(err.message).replace(/</g, '&lt;')}</p></body></html>`);
      }
      return;
    }

    if (method === 'POST' && pathname === '/api/system/launch-browser') {
      const body = await readJsonBody(req);
      const kind = body.browser === 'tor' ? 'tor' : 'brave';
      const targetUrl = String(body.url || 'https://duckduckgo.com').trim();
      if (!/^https?:\/\//i.test(targetUrl)) {
        throw makeHttpError(400, 'BAD_REQUEST', 'Browser URL must start with http:// or https://');
      }
      const home = process.env.USERPROFILE || process.env.HOME || '';
      const localApp = process.env.LOCALAPPDATA || '';
      const list = kind === 'brave'
        ? [
            'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
            path.join(localApp, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
            '/usr/bin/brave-browser',
            '/usr/bin/brave'
          ]
        : [
            path.join(home, 'Desktop', 'Tor Browser', 'Browser', 'firefox.exe'),
            path.join(localApp, 'Tor Browser', 'Browser', 'firefox.exe'),
            'C:\\Program Files\\Tor Browser\\Browser\\firefox.exe',
            '/usr/bin/torbrowser-launcher',
            '/usr/bin/tor-browser'
          ];
      const exe = list.find((p) => p && fs.existsSync(p));
      if (!exe) {
        return sendJson(res, 200, {
          launched: false,
          browser: kind,
          reason: `${kind === 'brave' ? 'Brave' : 'Tor Browser'} binary not found on host; using built-in Jarvis browser window.`
        });
      }
      const child = spawn(exe, [targetUrl], { shell: false, detached: true, stdio: 'ignore' });
      child.unref();
      return sendJson(res, 200, { launched: true, browser: kind, path: exe, url: targetUrl });
    }

    // 3. External Apps (R4) — match /api/apps/runs/:runId before /api/apps/:id
    if (method === 'GET' && pathname === '/api/apps') {
      return sendJson(res, 200, appLauncher.listApps());
    }
    if (method === 'POST' && pathname === '/api/apps') {
      const body = await readJsonBody(req);
      return sendJson(res, 201, appLauncher.registerApp(body));
    }
    {
      const params = matchPath(pathname, /^\/api\/apps\/runs\/([^/]+)$/);
      if (params && method === 'GET') {
        return sendJson(res, 200, appLauncher.getRun(params[0]));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/apps\/runs\/([^/]+)\/stop$/);
      if (params && method === 'POST') {
        return sendJson(res, 200, await appLauncher.stopRun(params[0]));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/apps\/([^/]+)$/);
      if (params && method === 'DELETE') {
        return sendJson(res, 200, await appLauncher.deleteApp(params[0]));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/apps\/([^/]+)\/launch$/);
      if (params && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, appLauncher.launchApp(params[0], body));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/apps\/([^/]+)\/runs$/);
      if (params && method === 'GET') {
        return sendJson(res, 200, appLauncher.listRuns(params[0]));
      }
    }

    // 4. Jarvis Automation (R1)
    if (method === 'POST' && pathname === '/api/automation/execute') {
      const body = await readJsonBody(req);
      const context =
        body.context && typeof body.context === 'object' && !Array.isArray(body.context)
          ? { ...body.context, defaultServerUrl: boundUrl }
          : { defaultServerUrl: boundUrl };
      const result = await automation.executeCommand({
        prompt: body.prompt,
        context
      });
      return sendJson(res, 200, result);
    }
    if (method === 'GET' && pathname === '/api/automation/runs') {
      return sendJson(res, 200, automation.listRuns());
    }

    // 5. AI Providers, Local Models & Training (R2)
    if (method === 'GET' && pathname === '/api/ai/providers') {
      return sendJson(res, 200, aiRouter.listProviders());
    }
    if (method === 'POST' && pathname === '/api/ai/providers') {
      const body = await readJsonBody(req);
      return sendJson(res, 201, aiRouter.addProvider(body));
    }
    {
      const params = matchPath(pathname, /^\/api\/ai\/providers\/([^/]+)$/);
      if (params) {
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, aiRouter.updateProvider(params[0], body));
        }
        if (method === 'DELETE') {
          return sendJson(res, 200, aiRouter.deleteProvider(params[0]));
        }
      }
    }
    if (method === 'POST' && pathname === '/api/ai/route') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await aiRouter.routeAndComplete(body));
    }

    if (method === 'GET' && pathname === '/api/ai/local-models') {
      return sendJson(res, 200, localModels.listModels());
    }
    if (method === 'POST' && pathname === '/api/ai/local-models/install') {
      const body = await readJsonBody(req);
      return sendJson(res, 201, localModels.installModel(body));
    }
    {
      const params = matchPath(pathname, /^\/api\/ai\/local-models\/([^/]+)\/load$/);
      if (params && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, localModels.loadModel(params[0], body));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/ai\/local-models\/([^/]+)\/unload$/);
      if (params && method === 'POST') {
        return sendJson(res, 200, localModels.unloadModel(params[0]));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/ai\/local-models\/([^/]+)\/infer$/);
      if (params && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await localModels.inferLocal(params[0], body));
      }
    }

    if (method === 'GET' && pathname === '/api/ai/datasets') {
      return sendJson(res, 200, training.listDatasets());
    }
    if (method === 'POST' && pathname === '/api/ai/datasets') {
      const body = await readJsonBody(req);
      return sendJson(res, 201, training.createDataset(body));
    }
    if (method === 'GET' && pathname === '/api/ai/training/jobs') {
      return sendJson(res, 200, training.listJobs());
    }
    if (method === 'POST' && pathname === '/api/ai/training/jobs') {
      const body = await readJsonBody(req);
      return sendJson(res, 201, training.createJob(body));
    }
    {
      const params = matchPath(pathname, /^\/api\/ai\/training\/jobs\/([^/]+)$/);
      if (params && method === 'GET') {
        return sendJson(res, 200, training.getJob(params[0]));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/ai\/training\/jobs\/([^/]+)\/pause$/);
      if (params && method === 'POST') {
        return sendJson(res, 200, await training.pauseJob(params[0]));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/ai\/training\/jobs\/([^/]+)\/resume$/);
      if (params && method === 'POST') {
        return sendJson(res, 200, training.resumeJob(params[0]));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/ai\/training\/jobs\/([^/]+)\/cancel$/);
      if (params && method === 'POST') {
        return sendJson(res, 200, await training.cancelJob(params[0]));
      }
    }

    // 6. Dev Domain (R3)
    if (method === 'GET' && pathname === '/api/dev/files') {
      return sendJson(res, 200, { files: dev.listFiles() });
    }
    if (method === 'GET' && pathname === '/api/dev/file') {
      const filePath = urlObj.searchParams.get('path') ?? '';
      return sendJson(res, 200, dev.readFile(filePath));
    }
    if (method === 'PUT' && pathname === '/api/dev/file') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, dev.writeFile(body.path, body.content));
    }
    if (method === 'DELETE' && pathname === '/api/dev/file') {
      const filePath = urlObj.searchParams.get('path') ?? '';
      return sendJson(res, 200, dev.deleteFile(filePath));
    }
    if (method === 'POST' && pathname === '/api/dev/run') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await dev.runFile(body));
    }
    if (method === 'POST' && pathname === '/api/dev/diagnostics') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await dev.diagnostics(body.path));
    }

    // 7. Designer Domain (R3)
    if (method === 'GET' && pathname === '/api/designer/artboards') {
      return sendJson(res, 200, designer.listArtboards());
    }
    if (method === 'POST' && pathname === '/api/designer/artboards') {
      const body = await readJsonBody(req);
      return sendJson(res, 201, designer.createArtboard(body));
    }
    {
      const params = matchPath(pathname, /^\/api\/designer\/artboards\/([^/]+)$/);
      if (params && method === 'PUT') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, designer.updateArtboard(params[0], body));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/designer\/artboards\/([^/]+)\/preset$/);
      if (params && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, designer.generateLayoutPreset(params[0], body));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/designer\/artboards\/([^/]+)\/export$/);
      if (params && method === 'GET') {
        const format = (urlObj.searchParams.get('format') || 'svg').toLowerCase();
        const exported = designer.exportArtboard(params[0], format);
        if (format === 'css') {
          return sendRaw(res, 200, 'text/css; charset=utf-8', exported);
        }
        return sendRaw(res, 200, 'image/svg+xml; charset=utf-8', exported);
      }
    }

    // 8. Office Domain (R3)
    if (method === 'GET' && pathname === '/api/office/docs') {
      return sendJson(res, 200, office.listDocs());
    }
    if (method === 'POST' && pathname === '/api/office/docs') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, office.saveDoc(body));
    }
    {
      const params = matchPath(pathname, /^\/api\/office\/docs\/([^/]+)\/export$/);
      if (params && method === 'GET') {
        const format = (urlObj.searchParams.get('format') || 'md').toLowerCase();
        const md = office.exportDoc(params[0], format);
        return sendRaw(res, 200, 'text/markdown; charset=utf-8', md);
      }
    }
    if (method === 'GET' && pathname === '/api/office/sheets') {
      return sendJson(res, 200, office.listSheets());
    }
    if (method === 'POST' && pathname === '/api/office/sheets') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, office.saveSheet(body));
    }
    if (method === 'POST' && pathname === '/api/office/sheets/evaluate') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, office.evaluateSheet(body.cells));
    }
    {
      const params = matchPath(pathname, /^\/api\/office\/sheets\/([^/]+)\/export$/);
      if (params && method === 'GET') {
        const format = (urlObj.searchParams.get('format') || 'csv').toLowerCase();
        const exported = office.exportSheet(params[0], format);
        if (format === 'json') {
          return sendJson(res, 200, exported);
        }
        return sendRaw(res, 200, 'text/csv; charset=utf-8', exported);
      }
    }

    // 9. Security Domain (R3)
    if (method === 'GET' && pathname === '/api/security/targets') {
      return sendJson(res, 200, security.listTargets());
    }
    if (method === 'POST' && pathname === '/api/security/targets') {
      const body = await readJsonBody(req);
      return sendJson(res, 201, security.registerTarget(body));
    }
    if (method === 'POST' && pathname === '/api/security/scan-ports') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await security.scanPorts(body));
    }
    if (method === 'POST' && pathname === '/api/security/audit-headers') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await security.auditHeaders(body));
    }
    if (method === 'POST' && pathname === '/api/security/inspect-crypto') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, security.inspectCrypto(body));
    }
    if (method === 'GET' && pathname === '/api/security/reports') {
      return sendJson(res, 200, security.listReports());
    }
    if (method === 'POST' && pathname === '/api/security/report') {
      const body = await readJsonBody(req);
      return sendJson(res, 201, security.generateReport(body));
    }

    // 10. Pre-installed Coding Agents, Autonomous Manager & Phone Companion (Section 8.4)
    if (method === 'GET' && pathname === '/api/agents') {
      return sendJson(res, 200, { agents: managerAgent.listAgents() });
    }
    if (method === 'GET' && pathname === '/api/manager/missions') {
      return sendJson(res, 200, { missions: managerAgent.listMissions() });
    }
    if (method === 'POST' && pathname === '/api/manager/missions') {
      const body = await readJsonBody(req);
      return sendJson(res, 201, managerAgent.submitMission(body));
    }
    {
      const params = matchPath(pathname, /^\/api\/manager\/missions\/([^/]+)$/);
      if (params && method === 'GET') {
        return sendJson(res, 200, managerAgent.getMission(params[0]));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/manager\/missions\/([^/]+)\/pause$/);
      if (params && method === 'POST') {
        return sendJson(res, 200, await managerAgent.pauseMission(params[0]));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/manager\/missions\/([^/]+)\/resume$/);
      if (params && method === 'POST') {
        return sendJson(res, 200, managerAgent.resumeMission(params[0]));
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/manager\/missions\/([^/]+)\/cancel$/);
      if (params && method === 'POST') {
        return sendJson(res, 200, await managerAgent.cancelMission(params[0]));
      }
    }

    if (method === 'GET' && pathname === '/api/companion/status') {
      return sendJson(res, 200, phoneCompanion.getStatus());
    }
    if (method === 'POST' && pathname === '/api/companion/pair') {
      const body = await readJsonBody(req);
      return sendJson(res, 201, phoneCompanion.pairDevice(body));
    }
    if (method === 'POST' && pathname === '/api/companion/notify') {
      const body = await readJsonBody(req);
      return sendJson(res, 201, await phoneCompanion.sendNotification(body));
    }
    if (method === 'POST' && pathname === '/api/companion/failover') {
      const body = await readJsonBody(req);
      const activeMissions = Array.isArray(body.activeMissions)
        ? body.activeMissions
        : managerAgent.getActiveMissionsSnapshot();
      return sendJson(
        res,
        201,
        await phoneCompanion.prepareFailoverSnapshot({
          reason: body.reason,
          activeMissions
        })
      );
    }
    if (method === 'GET' && pathname === '/api/companion/failover/latest') {
      const latest = phoneCompanion.getLatestFailover();
      if (!latest) {
        throw makeHttpError(404, 'NOT_FOUND', 'No failover snapshot found');
      }
      return sendJson(res, 200, latest);
    }

    // AI Permission & Payment/Personal Data Vault
    if (method === 'GET' && pathname === '/api/vault/state') {
      return sendJson(res, 200, permissionVault.getVaultState());
    }
    if (method === 'PATCH' && pathname === '/api/vault/config') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, permissionVault.updateVaultConfig(body));
    }
    if (method === 'POST' && pathname === '/api/vault/evaluate') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, permissionVault.evaluateAiAccess(body));
    }
    if (method === 'POST' && pathname === '/api/vault/resolve') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, permissionVault.resolvePermission(body.id, body.decision));
    }
    if (method === 'POST' && pathname === '/api/vault/redact') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, permissionVault.redactSensitiveText(body.text || ''));
    }

    // 4-Split Multi-OS Desk & Persona Modes
    if (method === 'GET' && pathname === '/api/multios/state') {
      return sendJson(res, 200, multiosDesk.getDeskState());
    }
    if (method === 'PATCH' && pathname === '/api/multios/state') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, multiosDesk.setDeskState(body));
    }
    if (method === 'GET' && pathname === '/api/multios/capabilities') {
      return sendJson(res, 200, await multiosDesk.getCapabilities());
    }
    if (method === 'POST' && pathname === '/api/multios/exec') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await multiosDesk.runPaneCommand(body));
    }
    if (method === 'GET' && pathname === '/api/multios/history') {
      return sendJson(res, 200, { history: multiosDesk.getHistory() });
    }

    // 11. Daily-Driver OS Subsystems (P0/P1/P2)
    if (pathname.startsWith('/api/daily/')) {
      for (const router of dailyRouters) {
        if (await router.handleRoute(req, res, urlObj, routeHelpers)) {
          return;
        }
      }
    }

    throw makeHttpError(404, 'NOT_FOUND', `API endpoint not found: ${method} ${pathname}`);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || `${host}:${boundPort}`}`);
      if (reqUrl.pathname === '/api' || reqUrl.pathname.startsWith('/api/')) {
        await handleApiRequest(req, res, reqUrl);
        return;
      }

      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        throw makeHttpError(400, 'BAD_REQUEST', `Method ${method} not allowed for static resources`);
      }

      const { filePath, contentType } = resolveStaticFile(reqUrl.pathname, publicRealRoot);
      const content = fs.readFileSync(filePath);
      applySecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': content.length,
        'Cache-Control': 'no-cache'
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(content);
      }
    } catch (err) {
      if (!res.headersSent) {
        sendError(res, err);
      } else {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      boundPort = typeof addr === 'object' && addr ? addr.port : port;
      boundUrl = `http://${host}:${boundPort}`;
      resolve();
    });
  });

  let closePromise = null;
  async function close() {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      clearInterval(keepAliveTimer);

      const serverClosePromise = new Promise((resolve) => {
        server.close(() => resolve());
      });

      const activeMissions = managerAgent.getActiveMissionsSnapshot();
      await Promise.allSettled([
        training.shutdown(),
        appLauncher.shutdown(),
        managerAgent.shutdown(),
        p0aRouter.shutdown(),
        p0bRouter.shutdown(),
        p1Router.shutdown(),
        p2Router.shutdown()
      ]);

      try {
        if (phoneCompanion.getStatus().autoFailoverOnShutdown) {
          await phoneCompanion.prepareFailoverSnapshot({
            reason: 'pc-shutdown',
            activeMissions
          });
        }
      } catch {
        // Best-effort failover persistence during shutdown
      }

      for (const clientRes of sseClients) {
        try {
          if (!clientRes.destroyed && !clientRes.writableEnded) {
            clientRes.end();
          }
        } catch {
          // ignore
        }
      }
      sseClients.clear();

      if (typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }

      await serverClosePromise;
      dbHandle.close();
    })();
    return closePromise;
  }

  return {
    server,
    port: boundPort,
    host,
    url: boundUrl,
    close
  };
}

export async function startServer(options = {}) {
  const app = await createApp(options);
  let shuttingDown = false;

  const onSignal = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await app.close();
    process.exit(0);
  };

  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  return app;
}

const isMainModule =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  const port = Number(process.env.PORT || 4170);
  const host = process.env.HOST || '127.0.0.1';
  const dataDir = process.env.JARVIS_DATA_DIR || path.resolve('.jarvis-data');
  startServer({ dataDir, host, port })
    .then((app) => {
      console.log(`Jarvis OS listening at ${app.url}`);
    })
    .catch((err) => {
      console.error('Failed to start Jarvis OS:', err);
      process.exit(1);
    });
}
