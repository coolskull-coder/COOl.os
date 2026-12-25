import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../src/server.mjs';

export function removeDirWithRetry(dirPath) {
  if (!dirPath) return;
  try {
    fs.rmSync(dirPath, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100
    });
  } catch {
    // Best-effort cleanup on Windows
  }
}

export async function createTestApp(options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));
  const app = await createApp({
    dataDir,
    host: '127.0.0.1',
    port: 0,
    ...options
  });

  let closed = false;
  async function cleanup() {
    if (closed) return;
    closed = true;
    try {
      await app.close();
    } finally {
      removeDirWithRetry(dataDir);
    }
  }

  return {
    ...app,
    dataDir,
    cleanup,
    async request(urlPath, { method = 'GET', body, headers = {} } = {}) {
      const reqHeaders = { ...headers };
      let reqBody;
      if (body !== undefined) {
        reqBody = typeof body === 'string' ? body : JSON.stringify(body);
        if (!reqHeaders['Content-Type']) {
          reqHeaders['Content-Type'] = 'application/json';
        }
      }
      const res = await fetch(`${app.url}${urlPath}`, {
        method,
        headers: reqHeaders,
        body: reqBody
      });
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      return {
        status: res.status,
        headers: res.headers,
        text,
        json
      };
    }
  };
}

export async function startEphemeralHttpServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}`;
  return {
    server,
    port,
    url,
    async close() {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

export async function waitUntil(fn, { timeoutMs = 8000, intervalMs = 40, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`
  );
}
