import { createSemanticRecall } from './semantic-recall.mjs';
import { createQuickActions } from './quick-actions.mjs';
import { createPersonalVault } from '../core/personal-vault.mjs';
import { createLocalSync } from './local-sync.mjs';

export function createDailyP2Router({
  db,
  workspaceDir,
  secretKey,
  permissionVault,
  quickSettings,
  clock,
  calendar,
  backup,
  emit
} = {}) {
  const semanticRecall = createSemanticRecall({
    db,
    workspaceDir,
    permissionVault,
    emit
  });
  const personalVault = createPersonalVault({ db, emit });
  const quickActions = createQuickActions({
    db,
    quickSettings,
    clock,
    calendar,
    backup,
    personalVault,
    emit
  });
  const localSync = createLocalSync({ db, secretKey, emit });

  async function handleRoute(req, res, urlObj, helpers) {
    const { readJsonBody, sendJson, matchPath } = helpers;
    const method = (req.method || 'GET').toUpperCase();
    const pathname = urlObj.pathname;

    // 1. Semantic Recall
    if (method === 'POST' && pathname === '/api/daily/recall/reindex') {
      sendJson(res, 200, semanticRecall.reindex());
      return true;
    }
    if (method === 'GET' && pathname === '/api/daily/recall/search') {
      const q = urlObj.searchParams.get('q') || '';
      const limit = urlObj.searchParams.get('limit') || '20';
      sendJson(res, 200, semanticRecall.search(q, { limit: Number(limit) }));
      return true;
    }

    // 2. Quick Actions
    if (method === 'POST' && pathname === '/api/daily/quick-actions/parse') {
      const body = await readJsonBody(req);
      const result = await quickActions.parseAndExecute(body);
      sendJson(res, 200, result);
      return true;
    }

    // 3. Encrypted Personal Vault
    if (method === 'GET' && pathname === '/api/daily/personal-vault/status') {
      sendJson(res, 200, personalVault.getStatus());
      return true;
    }
    if (method === 'POST' && pathname === '/api/daily/personal-vault/setup') {
      const body = await readJsonBody(req);
      sendJson(res, 201, personalVault.setup(body));
      return true;
    }
    if (method === 'POST' && pathname === '/api/daily/personal-vault/unlock') {
      const body = await readJsonBody(req);
      sendJson(res, 200, personalVault.unlock(body));
      return true;
    }
    if (method === 'POST' && pathname === '/api/daily/personal-vault/lock') {
      sendJson(res, 200, personalVault.lock());
      return true;
    }
    if (method === 'GET' && pathname === '/api/daily/personal-vault/items') {
      sendJson(res, 200, personalVault.listItems());
      return true;
    }
    if (method === 'POST' && pathname === '/api/daily/personal-vault/items') {
      const body = await readJsonBody(req);
      sendJson(res, 201, personalVault.createItem(body));
      return true;
    }

    let params = matchPath(pathname, /^\/api\/daily\/personal-vault\/items\/([^/]+)\/totp$/);
    if (method === 'POST' && params) {
      const body = await readJsonBody(req);
      sendJson(res, 200, personalVault.getTotp(params[0], body));
      return true;
    }

    params = matchPath(pathname, /^\/api\/daily\/personal-vault\/items\/([^/]+)\/sign$/);
    if (method === 'POST' && params) {
      const body = await readJsonBody(req);
      sendJson(res, 200, personalVault.signChallenge(params[0], body));
      return true;
    }

    params = matchPath(pathname, /^\/api\/daily\/personal-vault\/items\/([^/]+)\/reveal$/);
    if (method === 'POST' && params) {
      sendJson(res, 200, personalVault.revealItem(params[0]));
      return true;
    }

    params = matchPath(pathname, /^\/api\/daily\/personal-vault\/items\/([^/]+)$/);
    if (params) {
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        sendJson(res, 200, personalVault.updateItem(params[0], body));
        return true;
      }
      if (method === 'DELETE') {
        sendJson(res, 200, personalVault.deleteItem(params[0]));
        return true;
      }
    }

    // 4. Local State Sync
    if (method === 'GET' && pathname === '/api/daily/sync/status') {
      sendJson(res, 200, localSync.getStatus());
      return true;
    }
    if (method === 'GET' && pathname === '/api/daily/sync/export') {
      const passphrase = urlObj.searchParams.get('passphrase') || '';
      sendJson(res, 200, localSync.exportBundle({ passphrase }));
      return true;
    }
    if (method === 'POST' && pathname === '/api/daily/sync/import') {
      const body = await readJsonBody(req);
      sendJson(res, 200, localSync.importBundle(body));
      return true;
    }

    return false;
  }

  function shutdown() {
    personalVault.shutdown();
  }

  return {
    handleRoute,
    shutdown,
    semanticRecall,
    quickActions,
    personalVault,
    localSync
  };
}
