import { createClipboardModule } from './clipboard.mjs';
import { createCaptureModule } from './capture.mjs';
import { createTrashModule } from './trash.mjs';
import { createArchiveModule } from './archive.mjs';
import { createTaskManagerModule } from './task-manager.mjs';

export function createDailyP0bRouter({
  db,
  dataDir,
  workspaceDir,
  dev,
  systemMetrics,
  appLauncher,
  training,
  managerAgent,
  permissionVault,
  emit
} = {}) {
  const clipboard = createClipboardModule({ db, permissionVault, emit });
  const capture = createCaptureModule({ db, workspaceDir, dev, emit });
  const trash = createTrashModule({ db, dataDir, workspaceDir, dev, emit });
  const archive = createArchiveModule({ workspaceDir, dev, emit });
  const taskManager = createTaskManagerModule({
    db,
    systemMetrics,
    appLauncher,
    training,
    managerAgent,
    emit
  });

  async function handleRoute(req, res, urlObj, helpers) {
    const { readJsonBody, sendJson, sendRaw, matchPath } = helpers;
    const method = (req.method || 'GET').toUpperCase();
    const pathname = urlObj.pathname;

    // 1. Clipboard History
    if (method === 'GET' && pathname === '/api/daily/clipboard') {
      const q = urlObj.searchParams.get('q') || '';
      sendJson(res, 200, { items: clipboard.listItems(q) });
      return true;
    }
    if (method === 'POST' && pathname === '/api/daily/clipboard') {
      const body = await readJsonBody(req);
      sendJson(res, 201, { item: clipboard.addItem(body) });
      return true;
    }
    if (method === 'POST' && pathname === '/api/daily/clipboard/clear') {
      sendJson(res, 200, clipboard.clearUnpinned());
      return true;
    }
    {
      const params = matchPath(pathname, /^\/api\/daily\/clipboard\/([^/]+)$/);
      if (params) {
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          sendJson(res, 200, { item: clipboard.setPinned(params[0], body.pinned) });
          return true;
        }
        if (method === 'DELETE') {
          sendJson(res, 200, clipboard.deleteItem(params[0]));
          return true;
        }
      }
    }

    // 2. Capture & Annotation
    if (method === 'GET' && pathname === '/api/daily/captures') {
      sendJson(res, 200, { captures: capture.listCaptures() });
      return true;
    }
    if (method === 'POST' && pathname === '/api/daily/captures') {
      const body = await readJsonBody(req);
      sendJson(res, 201, { capture: capture.saveCapture(body) });
      return true;
    }
    {
      const params = matchPath(pathname, /^\/api\/daily\/captures\/([^/]+)\/image$/);
      if (params && method === 'GET') {
        const img = capture.getCaptureImage(params[0]);
        sendRaw(res, 200, img.mimeType, img.buffer);
        return true;
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/daily\/captures\/([^/]+)$/);
      if (params && method === 'DELETE') {
        sendJson(res, 200, capture.deleteCapture(params[0]));
        return true;
      }
    }

    // 3. Trash / Recycle Bin
    if (method === 'GET' && pathname === '/api/daily/trash') {
      sendJson(res, 200, { items: trash.listItems() });
      return true;
    }
    if (method === 'POST' && pathname === '/api/daily/trash/move') {
      const body = await readJsonBody(req);
      sendJson(res, 200, trash.moveToTrash(body.path));
      return true;
    }
    if (method === 'POST' && pathname === '/api/daily/trash/empty') {
      sendJson(res, 200, trash.emptyTrash());
      return true;
    }
    {
      const params = matchPath(pathname, /^\/api\/daily\/trash\/([^/]+)\/restore$/);
      if (params && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, trash.restoreItem(params[0], body.targetPath));
        return true;
      }
    }
    {
      const params = matchPath(pathname, /^\/api\/daily\/trash\/([^/]+)$/);
      if (params && method === 'DELETE') {
        sendJson(res, 200, trash.purgeItem(params[0]));
        return true;
      }
    }

    // 4. Pure-Node Archive / Zip
    if (method === 'GET' && pathname === '/api/daily/archive/list') {
      const relPath = urlObj.searchParams.get('path') || '';
      sendJson(res, 200, archive.listArchive(relPath));
      return true;
    }
    if (method === 'POST' && pathname === '/api/daily/archive/compress') {
      const body = await readJsonBody(req);
      sendJson(res, 201, archive.compressPaths(body));
      return true;
    }
    if (method === 'POST' && pathname === '/api/daily/archive/extract') {
      const body = await readJsonBody(req);
      sendJson(res, 200, archive.extractArchive(body));
      return true;
    }

    // 5. Task Manager / Resource Monitor
    if (method === 'GET' && pathname === '/api/daily/task-manager') {
      sendJson(res, 200, taskManager.getSnapshot());
      return true;
    }
    if (method === 'POST' && pathname === '/api/daily/task-manager/end-task') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await taskManager.endTask(body));
      return true;
    }

    return false;
  }

  async function shutdown() {
    // No persistent background intervals in M2 modules
  }

  return {
    handleRoute,
    shutdown,
    clipboard,
    capture,
    trash,
    archive,
    taskManager
  };
}
