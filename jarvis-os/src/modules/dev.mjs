import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ALLOWED_RUN_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.py']);
const MAX_OUTPUT_BYTES = 256 * 1024; // 256 KB per stream

function httpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function isSameOrInside(targetPath, rootPath) {
  const normTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
  const normRoot = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath;
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  return normTarget.startsWith(prefix);
}

function lstatExists(targetPath) {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

function findDeepestExistingAncestor(targetPath, rootPath) {
  let cursor = targetPath;
  while (true) {
    if (lstatExists(cursor)) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return rootPath;
    }
    if (!isSameOrInside(parent, rootPath)) {
      return rootPath;
    }
    cursor = parent;
  }
}

function spawnCaptured(command, args, { cwd, timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    const start = Date.now();
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let settled = false;
    let killTimer = null;

    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    delete childEnv.NODE_TEST_WORKER_ID;

    let child;
    try {
      child = spawn(command, args, {
        shell: false,
        cwd,
        env: childEnv,
        windowsHide: true
      });
    } catch (err) {
      resolve({
        exitCode: -1,
        stdout: '',
        stderr: err?.message || 'Failed to spawn process',
        durationMs: Date.now() - start,
        timedOut: false,
        spawnErrorCode: err?.code || 'SPAWN_ERROR'
      });
      return;
    }

    const effectiveTimeout = Math.max(100, Math.min(Number(timeoutMs) || 5000, 60000));
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 500);
      killTimer.unref();
    }, effectiveTimeout);
    timer.unref();

    const appendChunk = (chunk, isStdout) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      if (isStdout) {
        if (stdoutBytes >= MAX_OUTPUT_BYTES) {
          stdoutTruncated = true;
          return;
        }
        const remaining = MAX_OUTPUT_BYTES - stdoutBytes;
        const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
        if (buf.length > remaining) stdoutTruncated = true;
        stdoutBytes += slice.length;
        stdout += slice.toString('utf8');
      } else {
        if (stderrBytes >= MAX_OUTPUT_BYTES) {
          stderrTruncated = true;
          return;
        }
        const remaining = MAX_OUTPUT_BYTES - stderrBytes;
        const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
        if (buf.length > remaining) stderrTruncated = true;
        stderrBytes += slice.length;
        stderr += slice.toString('utf8');
      }
    };

    child.stdout?.on('data', (chunk) => appendChunk(chunk, true));
    child.stderr?.on('data', (chunk) => appendChunk(chunk, false));

    const finish = (exitCode, spawnErrorCode = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (stdoutTruncated) stdout += '\n[output truncated at 256 KB]';
      if (stderrTruncated) stderr += '\n[stderr truncated at 256 KB]';
      resolve({
        exitCode: typeof exitCode === 'number' ? exitCode : (timedOut ? 124 : 1),
        stdout,
        stderr,
        durationMs: Date.now() - start,
        timedOut,
        ...(spawnErrorCode ? { spawnErrorCode } : {})
      });
    };

    child.on('error', (err) => {
      if (!stderr) stderr = err?.message || 'Process spawn error';
      finish(-1, err?.code || 'SPAWN_ERROR');
    });

    child.on('close', (code) => {
      finish(code);
    });
  });
}

function parseIssueLine(stderrText) {
  const match = String(stderrText || '').match(/:(\d+)(?::\d+)?\b|line\s+(\d+)/i);
  if (!match) return null;
  const num = Number(match[1] || match[2]);
  return Number.isFinite(num) ? num : null;
}

export function createDevModule({ workspaceDir }) {
  if (!workspaceDir || typeof workspaceDir !== 'string') {
    throw new Error('workspaceDir is required');
  }
  fs.mkdirSync(workspaceDir, { recursive: true });

  function getRealRoot() {
    fs.mkdirSync(workspaceDir, { recursive: true });
    return fs.realpathSync(workspaceDir);
  }

  function resolveSafe(relPath, { allowRoot = false } = {}) {
    if (typeof relPath !== 'string') {
      throw httpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Path must be a string inside workspace');
    }
    if (relPath.includes('\0')) {
      throw httpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Null bytes are not permitted in path');
    }
    const trimmed = relPath.trim();
    if (!allowRoot && trimmed === '') {
      throw httpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Empty path is not permitted');
    }
    if (
      /^[a-zA-Z]:/.test(trimmed) ||
      path.isAbsolute(trimmed) ||
      trimmed.startsWith('\\\\') ||
      trimmed.startsWith('//')
    ) {
      throw httpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Absolute, drive-relative, or UNC paths are not permitted');
    }

    const root = getRealRoot();
    const candidate = trimmed === '' ? '.' : trimmed;
    const resolved = path.resolve(root, candidate);

    const normResolved = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    const normRoot = process.platform === 'win32' ? root.toLowerCase() : root;

    if (!allowRoot && normResolved === normRoot) {
      throw httpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Workspace root cannot be targeted directly');
    }
    if (!isSameOrInside(resolved, root)) {
      throw httpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Resolved path escapes workspace');
    }

    // Verify existing target or deepest existing ancestor does not escape via symlink.
    const ancestor = findDeepestExistingAncestor(resolved, root);
    let realAncestor;
    try {
      realAncestor = fs.realpathSync(ancestor);
    } catch {
      throw httpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Unresolvable symlink inside workspace path');
    }
    if (!isSameOrInside(realAncestor, root)) {
      throw httpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Symlink target escapes workspace');
    }

    const normalizedRel = path.relative(root, resolved).split(path.sep).join('/');
    return {
      absPath: resolved,
      realRoot: root,
      relPath: normalizedRel
    };
  }

  function listFiles() {
    const root = getRealRoot();
    const entries = [];
    const normKey = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
    const visitedRealDirs = new Set([normKey(root)]);

    function walk(dirPath) {
      const items = fs.readdirSync(dirPath, { withFileTypes: true });
      items.sort((a, b) => a.name.localeCompare(b.name));

      for (const item of items) {
        const fullPath = path.join(dirPath, item.name);
        let realItem;
        try {
          realItem = fs.realpathSync(fullPath);
        } catch {
          continue;
        }
        if (!isSameOrInside(realItem, root)) {
          continue;
        }

        const stat = fs.statSync(realItem);
        const rel = path.relative(root, fullPath).split(path.sep).join('/');
        if (stat.isDirectory()) {
          const visitKey = normKey(realItem);
          if (visitedRealDirs.has(visitKey)) {
            continue;
          }
          visitedRealDirs.add(visitKey);
          entries.push({
            name: item.name,
            path: rel,
            type: 'dir',
            size: 0
          });
          walk(fullPath);
        } else if (stat.isFile()) {
          entries.push({
            name: item.name,
            path: rel,
            type: 'file',
            size: stat.size
          });
        }
      }
    }

    walk(root);
    return entries;
  }

  function readFile(relPath) {
    const { absPath, relPath: normPath } = resolveSafe(relPath);
    if (!fs.existsSync(absPath)) {
      throw httpError(404, 'NOT_FOUND', `File not found: ${normPath}`);
    }
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      throw httpError(400, 'BAD_REQUEST', `Path is not a file: ${normPath}`);
    }
    const content = fs.readFileSync(absPath, 'utf8');
    return {
      path: normPath,
      content,
      size: stat.size
    };
  }

  function writeFile(relPath, content) {
    if (typeof content !== 'string') {
      throw httpError(400, 'VALIDATION_ERROR', 'File content must be a string');
    }
    const { absPath, relPath: normPath } = resolveSafe(relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, 'utf8');
    return {
      path: normPath,
      size: Buffer.byteLength(content, 'utf8')
    };
  }

  function deleteFile(relPath) {
    const { absPath, relPath: normPath } = resolveSafe(relPath, { allowRoot: false });
    if (!fs.existsSync(absPath)) {
      throw httpError(404, 'NOT_FOUND', `Path not found: ${normPath}`);
    }
    const stat = fs.lstatSync(absPath);
    if (stat.isDirectory()) {
      fs.rmSync(absPath, { recursive: true, force: true });
    } else {
      fs.unlinkSync(absPath);
    }
    return {
      deleted: true,
      path: normPath
    };
  }

  async function runFile({ path: relPath, mode = 'run', timeoutMs = 5000 } = {}) {
    const { absPath, realRoot, relPath: normPath } = resolveSafe(relPath);
    if (!fs.existsSync(absPath)) {
      throw httpError(404, 'NOT_FOUND', `File not found: ${normPath}`);
    }
    const ext = path.extname(absPath).toLowerCase();
    if (!ALLOWED_RUN_EXTENSIONS.has(ext)) {
      throw httpError(400, 'UNSUPPORTED_FILE_TYPE', `Unsupported file type: ${ext || '(none)'}`);
    }
    if (mode !== 'run' && mode !== 'test') {
      throw httpError(400, 'VALIDATION_ERROR', `Invalid execution mode: ${mode}`);
    }

    let command;
    let args;
    if (ext === '.py') {
      command = 'python';
      args = mode === 'test' ? ['-m', 'unittest', absPath] : [absPath];
    } else {
      command = process.execPath;
      args = mode === 'test' ? ['--test', absPath] : [absPath];
    }

    const result = await spawnCaptured(command, args, { cwd: realRoot, timeoutMs });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
      durationMs: result.durationMs,
      timedOut: result.timedOut
    };
  }

  async function diagnostics(relPath) {
    const { absPath, realRoot, relPath: normPath } = resolveSafe(relPath);
    if (!fs.existsSync(absPath)) {
      throw httpError(404, 'NOT_FOUND', `File not found: ${normPath}`);
    }
    const ext = path.extname(absPath).toLowerCase();

    if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
      const res = await spawnCaptured(process.execPath, ['--check', absPath], {
        cwd: realRoot,
        timeoutMs: 3000
      });
      if (res.exitCode === 0) {
        return { valid: true, supported: true, issues: [] };
      }
      const msg = (res.stderr || res.stdout || 'Syntax check failed').trim();
      return {
        valid: false,
        supported: true,
        issues: [{ line: parseIssueLine(msg), message: msg, severity: 'error' }]
      };
    }

    if (ext === '.py') {
      const res = await spawnCaptured('python', ['-m', 'py_compile', absPath], {
        cwd: realRoot,
        timeoutMs: 3000
      });
      if (res.spawnErrorCode === 'ENOENT') {
        return { valid: true, supported: false, issues: [] };
      }
      if (res.exitCode === 0) {
        return { valid: true, supported: true, issues: [] };
      }
      const msg = (res.stderr || res.stdout || 'Python syntax check failed').trim();
      return {
        valid: false,
        supported: true,
        issues: [{ line: parseIssueLine(msg), message: msg, severity: 'error' }]
      };
    }

    return { valid: true, supported: false, issues: [] };
  }

  return {
    resolveSafe,
    listFiles,
    readFile,
    writeFile,
    deleteFile,
    runFile,
    diagnostics
  };
}
