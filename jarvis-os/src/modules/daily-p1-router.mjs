import { createGlobalSearch } from './global-search.mjs';
import { createQuickLook } from './quick-look.mjs';
import { createBriefWeather } from './brief-weather.mjs';
import { createBackupManager } from './backup.mjs';

export function createDailyP1Router(deps = {}) {
  const {
    db,
    dataDir,
    workspaceDir,
    dev = null,
    archive = null,
    systemMetrics = null,
    privacyGuard = null,
    permissionVault = null,
    emit = () => {}
  } = deps;

  const globalSearch = createGlobalSearch({
    db,
    workspaceDir,
    dev,
    permissionVault
  });

  const quickLook = createQuickLook({
    workspaceDir,
    dev,
    archive
  });

  const backup = createBackupManager({
    db,
    dataDir,
    workspaceDir,
    dev,
    emit
  });

  const briefWeather = createBriefWeather({
    db,
    systemMetrics,
    privacyGuard,
    backup,
    emit
  });

  async function handleRoute(req, res, urlObj, helpers) {
    const { readJsonBody, sendJson, makeHttpError, matchPath } = helpers;
    const method = (req.method || 'GET').toUpperCase();
    const pathname = urlObj.pathname;

    // 1. Global Search & Eval
    if (method === 'GET' && pathname === '/api/daily/search') {
      const q = urlObj.searchParams.get('q') || '';
      sendJson(res, 200, globalSearch.search(q));
      return true;
    }

    if (method === 'POST' && pathname === '/api/daily/eval') {
      const body = await readJsonBody(req);
      sendJson(res, 200, globalSearch.evaluateExpression(body.expression));
      return true;
    }

    // 2. Quick Look
    if (method === 'GET' && pathname === '/api/daily/quick-look') {
      const relPath = urlObj.searchParams.get('path');
      if (!relPath) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Query parameter "path" is required');
      }
      sendJson(res, 200, quickLook.preview(relPath));
      return true;
    }

    // 3. Morning Brief & Weather
    if (method === 'GET' && pathname === '/api/daily/brief') {
      sendJson(res, 200, briefWeather.getMorningBrief());
      return true;
    }

    if (method === 'GET' && pathname === '/api/daily/weather') {
      sendJson(res, 200, briefWeather.getWeather());
      return true;
    }

    if (method === 'PATCH' && pathname === '/api/daily/weather') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await briefWeather.updateWeather(body));
      return true;
    }

    // 4. Automated Backup & Snapshots
    if (method === 'GET' && pathname === '/api/daily/backups') {
      sendJson(res, 200, backup.listSnapshots());
      return true;
    }

    if (method === 'POST' && pathname === '/api/daily/backups') {
      const body = await readJsonBody(req);
      sendJson(res, 201, { snapshot: backup.createSnapshot(body) });
      return true;
    }

    if (method === 'PATCH' && pathname === '/api/daily/backups/policy') {
      const body = await readJsonBody(req);
      sendJson(res, 200, { policy: backup.updatePolicy(body) });
      return true;
    }

    const diffMatch = matchPath(pathname, /^\/api\/daily\/backups\/([^/]+)\/diff$/);
    if (method === 'GET' && diffMatch) {
      sendJson(res, 200, backup.diffSnapshot(diffMatch[0]));
      return true;
    }

    const restoreMatch = matchPath(pathname, /^\/api\/daily\/backups\/([^/]+)\/restore$/);
    if (method === 'POST' && restoreMatch) {
      sendJson(res, 200, backup.restoreSnapshot(restoreMatch[0]));
      return true;
    }

    const deleteMatch = matchPath(pathname, /^\/api\/daily\/backups\/([^/]+)$/);
    if (method === 'DELETE' && deleteMatch) {
      sendJson(res, 200, backup.deleteSnapshot(deleteMatch[0]));
      return true;
    }

    return false;
  }

  function shutdown() {
    backup.shutdown();
  }

  return {
    handleRoute,
    shutdown,
    globalSearch,
    quickLook,
    briefWeather,
    backup
  };
}
