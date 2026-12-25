// Jarvis OS — Developer Workspace View
import { api, unwrapList } from '../api.js';

export function createDevView({ a11y, onQuickLook = null } = {}) {
  const fileListEl = document.getElementById('dev-file-list');
  const activeFilenameEl = document.getElementById('dev-active-filename');
  const editorEl = document.getElementById('dev-editor');
  const outputEl = document.getElementById('dev-output');
  const statusEl = document.getElementById('dev-run-status');
  const newFileForm = document.getElementById('dev-new-file-form');
  const newPathInput = document.getElementById('dev-new-path');
  const refreshBtn = document.getElementById('dev-refresh-btn');
  const quickLookBtn = document.getElementById('dev-quick-look-btn');
  const saveBtn = document.getElementById('dev-save-btn');
  const diagBtn = document.getElementById('dev-diag-btn');
  const testBtn = document.getElementById('dev-test-btn');
  const runBtn = document.getElementById('dev-run-btn');
  const trashBtn = document.getElementById('dev-trash-btn');
  const deleteBtn = document.getElementById('dev-delete-btn');

  let activePath = null;
  let files = [];

  function setStatus(label, variant = '') {
    if (!statusEl) return;
    statusEl.textContent = label;
    statusEl.className = 'pill';
    if (variant) statusEl.classList.add(`pill-${variant}`);
  }

  function collectFiles(nodes, out = []) {
    for (const node of nodes || []) {
      if (!node) continue;
      if (node.type === 'dir' && Array.isArray(node.children)) {
        collectFiles(node.children, out);
      } else if (node.type === 'file' || (!node.type && node.path)) {
        out.push(node);
      }
    }
    return out;
  }

  function renderFileList() {
    if (!fileListEl) return;
    fileListEl.textContent = '';

    const flatFiles = collectFiles(files);

    if (flatFiles.length === 0) {
      const li = document.createElement('li');
      li.className = 'small-note';
      li.textContent = 'No files in workspace yet.';
      fileListEl.appendChild(li);
      return;
    }

    for (const file of flatFiles) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'list-item-btn';
      btn.dataset.quickLookPath = file.path;
      if (file.path === activePath) {
        btn.classList.add('is-active');
        btn.setAttribute('aria-current', 'true');
      }
      const nameSpan = document.createElement('span');
      nameSpan.textContent = file.path;
      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'muted';
      sizeSpan.textContent = typeof file.size === 'number' ? `${file.size}B` : '';
      btn.append(nameSpan, sizeSpan);
      btn.addEventListener('click', () => openFile(file.path));
      li.appendChild(btn);
      fileListEl.appendChild(li);
    }
  }

  async function openFile(filePath) {
    try {
      const data = await api.readDevFile(filePath);
      activePath = data.path || filePath;
      if (activeFilenameEl) activeFilenameEl.textContent = activePath;
      if (editorEl) editorEl.value = data.content ?? '';
      renderFileList();
    } catch (err) {
      if (outputEl) outputEl.textContent = `Read error: ${err.message}`;
      a11y.announce(`Failed to open file ${filePath}: ${err.message}`, 'assertive');
    }
  }

  async function refresh() {
    try {
      const data = await api.listDevFiles();
      files = unwrapList(data, 'files');
      renderFileList();
      if (!activePath) {
        const flat = collectFiles(files);
        const first = flat.find((f) => f && f.type === 'file' && f.path);
        if (first) {
          await openFile(first.path);
        }
      }
    } catch (err) {
      if (outputEl) outputEl.textContent = `Workspace load error: ${err.message}`;
    }
  }

  async function save() {
    if (!activePath) {
      a11y.announce('No active file to save.', 'polite');
      return;
    }
    try {
      setStatus('saving', 'warn');
      await api.writeDevFile(activePath, editorEl?.value ?? '');
      setStatus('saved', 'ok');
      a11y.announce(`Saved ${activePath}.`, 'polite');
      await refresh();
    } catch (err) {
      setStatus('error', 'danger');
      if (outputEl) outputEl.textContent = `Save failed: ${err.message}`;
      a11y.announce(`Save failed: ${err.message}`, 'assertive');
    }
  }

  async function runDiagnostics() {
    if (!activePath) return;
    try {
      setStatus('checking', 'warn');
      const res = await api.diagnosticsDevFile(activePath);
      setStatus(res.valid ? 'valid' : 'issues', res.valid ? 'ok' : 'danger');
      if (outputEl) {
        outputEl.textContent = JSON.stringify(res, null, 2);
      }
      a11y.announce(`Diagnostics for ${activePath}: ${res.valid ? 'valid' : 'issues found'}.`, 'polite');
    } catch (err) {
      setStatus('error', 'danger');
      if (outputEl) outputEl.textContent = `Diagnostics failed: ${err.message}`;
    }
  }

  async function execute(mode = 'run') {
    if (!activePath) {
      a11y.announce('Select a workspace file before running.', 'assertive');
      return;
    }
    try {
      await api.writeDevFile(activePath, editorEl?.value ?? '');
      setStatus(mode === 'test' ? 'testing' : 'running', 'warn');
      const res = await api.runDevFile(activePath, mode);
      const ok = res.exitCode === 0 && !res.timedOut;
      setStatus(`exit ${res.exitCode} (${res.durationMs ?? 0}ms)`, ok ? 'ok' : 'danger');
      if (outputEl) {
        const parts = [
          `File: ${activePath} | Mode: ${mode} | Exit: ${res.exitCode} | Duration: ${res.durationMs ?? 0}ms`,
          res.stdout ? `--- STDOUT ---\n${res.stdout}` : '',
          res.stderr ? `--- STDERR ---\n${res.stderr}` : ''
        ].filter(Boolean);
        outputEl.textContent = parts.join('\n\n');
      }
      a11y.announce(`Dev ${mode} finished with exit code ${res.exitCode}.`, 'polite');
    } catch (err) {
      setStatus('error', 'danger');
      if (outputEl) outputEl.textContent = `Execution error: ${err.message}`;
      a11y.announce(`Execution failed: ${err.message}`, 'assertive');
    }
  }

  async function deleteActive() {
    if (!activePath) return;
    const target = activePath;
    try {
      await api.deleteDevFile(target);
      activePath = null;
      if (activeFilenameEl) activeFilenameEl.textContent = 'No file selected';
      if (editorEl) editorEl.value = '';
      setStatus('deleted', 'ok');
      a11y.announce(`Deleted ${target}.`, 'polite');
      await refresh();
    } catch (err) {
      setStatus('error', 'danger');
      if (outputEl) outputEl.textContent = `Delete error: ${err.message}`;
    }
  }

  async function moveActiveToTrash() {
    if (!activePath) return;
    const target = activePath;
    try {
      await api.moveToTrash(target);
      activePath = null;
      if (activeFilenameEl) activeFilenameEl.textContent = 'No file selected';
      if (editorEl) editorEl.value = '';
      setStatus('trashed', 'ok');
      a11y.announce(`Moved ${target} to Trash.`, 'polite');
      await refresh();
    } catch (err) {
      setStatus('error', 'danger');
      if (outputEl) outputEl.textContent = `Trash error: ${err.message}`;
    }
  }

  function init() {
    refreshBtn?.addEventListener('click', refresh);
    quickLookBtn?.addEventListener('click', () => {
      if (activePath) onQuickLook?.(activePath);
      else a11y.announce('Select a workspace file first for Quick Look.', 'polite');
    });
    saveBtn?.addEventListener('click', save);
    diagBtn?.addEventListener('click', runDiagnostics);
    testBtn?.addEventListener('click', () => execute('test'));
    runBtn?.addEventListener('click', () => execute('run'));
    trashBtn?.addEventListener('click', moveActiveToTrash);
    deleteBtn?.addEventListener('click', deleteActive);

    newFileForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const relPath = (newPathInput?.value || '').trim();
      if (!relPath) return;
      try {
        await api.writeDevFile(relPath, `// ${relPath}\nconsole.log('Jarvis Dev Ready');\n`);
        if (newPathInput) newPathInput.value = '';
        await openFile(relPath);
        await refresh();
        a11y.announce(`Created ${relPath}.`, 'polite');
      } catch (err) {
        if (outputEl) outputEl.textContent = `Create failed: ${err.message}`;
        a11y.announce(`Create failed: ${err.message}`, 'assertive');
      }
    });
  }

  return {
    init,
    refresh,
    save,
    runPrimary: () => execute('run')
  };
}
