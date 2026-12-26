// Jarvis OS — Basic Windows Apps (Explorer, Terminal, Notepad, Calculator) & Privacy Browsers (Brave, Tor)
import { api, requestJson } from '../api.js';

export function createBasicAppsViews({ a11y, onOpenApp, onQuickLook } = {}) {
  // 1. File Explorer
  const explorerRefreshBtn = document.getElementById('explorer-refresh-btn');
  const explorerQuickLookBtn = document.getElementById('explorer-quick-look-btn');
  const explorerZipBtn = document.getElementById('explorer-zip-btn');
  const explorerUnzipBtn = document.getElementById('explorer-unzip-btn');
  const explorerTrashBtn = document.getElementById('explorer-trash-btn');
  const explorerNewForm = document.getElementById('explorer-new-form');
  const explorerNewName = document.getElementById('explorer-new-name');
  const explorerListEl = document.getElementById('explorer-file-list');
  const explorerPreviewEl = document.getElementById('explorer-preview');

  let selectedExplorerPath = null;

  function collectExplorerFiles(nodes, out = []) {
    for (const node of nodes || []) {
      if (!node) continue;
      if (node.type === 'dir' && Array.isArray(node.children)) {
        collectExplorerFiles(node.children, out);
      } else if (node.type === 'file' || (!node.type && node.path)) {
        out.push(node);
      }
    }
    return out;
  }

  function updateExplorerToolbarState() {
    const isZip = Boolean(selectedExplorerPath && selectedExplorerPath.toLowerCase().endsWith('.zip'));
    if (explorerUnzipBtn) {
      if (isZip) explorerUnzipBtn.removeAttribute('hidden');
      else explorerUnzipBtn.setAttribute('hidden', '');
    }
  }

  async function selectExplorerFile(filePath) {
    selectedExplorerPath = filePath;
    updateExplorerToolbarState();
    if (explorerListEl) {
      const btns = explorerListEl.querySelectorAll('button[data-quick-look-path]');
      for (const b of btns) {
        const active = b.dataset.quickLookPath === filePath;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-current', active ? 'true' : 'false');
      }
    }
    try {
      const contentRes = await requestJson(`/api/dev/file?path=${encodeURIComponent(filePath)}`);
      if (explorerPreviewEl) {
        explorerPreviewEl.textContent = contentRes.content || '(empty file)';
      }
    } catch (err) {
      if (explorerPreviewEl) {
        explorerPreviewEl.textContent = `Preview note: ${err.message}`;
      }
    }
  }

  async function movePathToTrash(filePath) {
    if (!filePath) return;
    try {
      await api.moveToTrash(filePath);
      if (selectedExplorerPath === filePath) {
        selectedExplorerPath = null;
        updateExplorerToolbarState();
        if (explorerPreviewEl) explorerPreviewEl.textContent = `Moved ${filePath} to Trash.`;
      }
      a11y?.announce?.(`Moved ${filePath} to Trash.`, 'polite');
      await refreshExplorer();
    } catch (err) {
      if (explorerPreviewEl) explorerPreviewEl.textContent = `Trash error: ${err.message}`;
      a11y?.announce?.(`Move to Trash failed: ${err.message}`, 'assertive');
    }
  }

  async function compressPathToZip(filePath) {
    if (!filePath) return;
    const base = filePath.replace(/\.[^/.]+$/, '');
    const outputPath = `${base}.zip`;
    try {
      const res = await api.compressArchive({ paths: [filePath], outputPath });
      if (explorerPreviewEl) {
        explorerPreviewEl.textContent = `Compressed ${filePath} -> ${res.outputPath} (${res.compressedBytes} bytes).`;
      }
      a11y?.announce?.(`Compressed ${filePath} to ${res.outputPath}.`, 'polite');
      await refreshExplorer();
    } catch (err) {
      if (explorerPreviewEl) explorerPreviewEl.textContent = `Compress error: ${err.message}`;
      a11y?.announce?.(`Compress failed: ${err.message}`, 'assertive');
    }
  }

  async function extractZipFile(archivePath) {
    if (!archivePath) return;
    try {
      const res = await api.extractArchive({ archivePath, destDir: 'extracted' });
      if (explorerPreviewEl) {
        explorerPreviewEl.textContent = `Extracted ${(res.extractedFiles || []).length} file(s) from ${archivePath} into ${res.destDir}.`;
      }
      a11y?.announce?.(`Extracted ${archivePath} into ${res.destDir}.`, 'polite');
      await refreshExplorer();
    } catch (err) {
      if (explorerPreviewEl) explorerPreviewEl.textContent = `Extract error: ${err.message}`;
      a11y?.announce?.(`Extract failed: ${err.message}`, 'assertive');
    }
  }

  async function refreshExplorer() {
    if (!explorerListEl) return;
    try {
      const data = await requestJson('/api/dev/files');
      const files = collectExplorerFiles(Array.isArray(data.files) ? data.files : []);
      explorerListEl.textContent = '';

      // Always show locked PersonalVault virtual folder
      const vaultLi = document.createElement('li');
      vaultLi.className = 'list-item row-between';
      const vaultName = document.createElement('span');
      vaultName.className = 'mono';
      vaultName.textContent = 'PersonalVault/ (AI Isolated · Locked)';
      const vaultTag = document.createElement('span');
      vaultTag.className = 'pill';
      vaultTag.textContent = 'Private';
      vaultLi.append(vaultName, vaultTag);
      explorerListEl.appendChild(vaultLi);

      for (const file of files) {
        const p = file.path || file.name || String(file);
        const li = document.createElement('li');
        li.className = 'list-item row-between';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-sm';
        btn.dataset.quickLookPath = p;
        if (p === selectedExplorerPath) {
          btn.classList.add('is-active');
          btn.setAttribute('aria-current', 'true');
        }
        btn.textContent = p;
        btn.addEventListener('click', () => {
          void selectExplorerFile(p);
        });

        const actions = document.createElement('div');
        actions.className = 'explorer-file-actions';

        const qlBtn = document.createElement('button');
        qlBtn.type = 'button';
        qlBtn.className = 'btn btn-sm';
        qlBtn.textContent = 'Quick Look';
        qlBtn.addEventListener('click', () => {
          selectedExplorerPath = p;
          updateExplorerToolbarState();
          onQuickLook?.(p);
        });

        const openNoteBtn = document.createElement('button');
        openNoteBtn.type = 'button';
        openNoteBtn.className = 'btn btn-sm';
        openNoteBtn.textContent = 'Edit in Notepad';
        openNoteBtn.addEventListener('click', async () => {
          await loadIntoNotepad(p);
          onOpenApp?.('notepad');
        });

        actions.append(qlBtn, openNoteBtn);

        if (p.toLowerCase().endsWith('.zip')) {
          const unzipBtn = document.createElement('button');
          unzipBtn.type = 'button';
          unzipBtn.className = 'btn btn-sm';
          unzipBtn.textContent = 'Extract .zip';
          unzipBtn.addEventListener('click', () => {
            void extractZipFile(p);
          });
          actions.appendChild(unzipBtn);
        } else {
          const zipBtn = document.createElement('button');
          zipBtn.type = 'button';
          zipBtn.className = 'btn btn-sm';
          zipBtn.textContent = 'Compress .zip';
          zipBtn.addEventListener('click', () => {
            void compressPathToZip(p);
          });
          actions.appendChild(zipBtn);
        }

        const trashBtn = document.createElement('button');
        trashBtn.type = 'button';
        trashBtn.className = 'btn btn-danger btn-sm';
        trashBtn.textContent = 'Move to Trash';
        trashBtn.addEventListener('click', () => {
          void movePathToTrash(p);
        });
        actions.appendChild(trashBtn);

        li.append(btn, actions);
        explorerListEl.appendChild(li);
      }
      updateExplorerToolbarState();
    } catch (err) {
      if (explorerPreviewEl) explorerPreviewEl.textContent = `Explorer error: ${err.message}`;
    }
  }

  // 2. Terminal
  const terminalForm = document.getElementById('terminal-form');
  const terminalInput = document.getElementById('terminal-input');
  const terminalOutputEl = document.getElementById('terminal-output');
  const terminalQuickBtns = document.querySelectorAll('[data-terminal-cmd]');

  async function runTerminalCmd(cmd) {
    if (!cmd || !terminalOutputEl) return;
    try {
      const res = await requestJson('/api/multios/exec', {
        method: 'POST',
        body: { paneId: 'windows', command: cmd, initiatedBy: 'user' }
      });
      const text = [
        `$ ${cmd}`,
        res.stdout ? res.stdout.trim() : '',
        res.stderr ? `[stderr] ${res.stderr.trim()}` : '',
        `[exit ${res.exitCode}]`
      ].filter(Boolean).join('\n');
      terminalOutputEl.textContent = `${text}\n\n${terminalOutputEl.textContent}`.slice(0, 6000);
    } catch (err) {
      terminalOutputEl.textContent = `$ ${cmd}\n[Blocked/Error] ${err.message}\n\n${terminalOutputEl.textContent}`.slice(0, 6000);
    }
  }

  // 3. Notepad
  const notepadPathInput = document.getElementById('notepad-path');
  const notepadContentInput = document.getElementById('notepad-content');
  const notepadSaveBtn = document.getElementById('notepad-save-btn');
  const notepadStatusEl = document.getElementById('notepad-status');

  async function loadIntoNotepad(filePath) {
    if (!notepadPathInput || !notepadContentInput) return;
    const res = await requestJson(`/api/dev/file?path=${encodeURIComponent(filePath)}`);
    notepadPathInput.value = filePath;
    notepadContentInput.value = res.content || '';
    if (notepadStatusEl) notepadStatusEl.textContent = `Loaded ${filePath}`;
  }

  // 4. Calculator
  const calcDisplayEl = document.getElementById('calc-display');
  const calcButtonsEl = document.getElementById('calc-buttons');
  let calcExpr = '0';

  function evaluateSafeCalc(expr) {
    if (!/^[0-9+\-*/().\s]+$/.test(expr)) return 'Error';
    const tokens = expr.match(/\d+(?:\.\d+)?|[+\-*/()]/g);
    if (!tokens || tokens.length === 0) return 'Error';
    let pos = 0;

    function parseExpr() {
      let left = parseTerm();
      while (pos < tokens.length && (tokens[pos] === '+' || tokens[pos] === '-')) {
        const op = tokens[pos++];
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    }

    function parseTerm() {
      let left = parseFactor();
      while (pos < tokens.length && (tokens[pos] === '*' || tokens[pos] === '/')) {
        const op = tokens[pos++];
        const right = parseFactor();
        if (op === '/' && right === 0) throw new Error('DIV_ZERO');
        left = op === '*' ? left * right : left / right;
      }
      return left;
    }

    function parseFactor() {
      if (tokens[pos] === '+') { pos++; return parseFactor(); }
      if (tokens[pos] === '-') { pos++; return -parseFactor(); }
      if (tokens[pos] === '(') {
        pos++;
        const val = parseExpr();
        if (tokens[pos] !== ')') throw new Error('PAREN');
        pos++;
        return val;
      }
      const num = Number(tokens[pos++]);
      if (!Number.isFinite(num)) throw new Error('NAN');
      return num;
    }

    try {
      const val = parseExpr();
      if (pos !== tokens.length || !Number.isFinite(val)) return 'Error';
      return String(Number(val.toFixed(10)));
    } catch {
      return 'Error';
    }
  }

  function renderCalcDisplay() {
    if (calcDisplayEl) calcDisplayEl.textContent = calcExpr;
  }

  // 5. Brave & Tor Browsers
  function wireBrowserApp(kind) {
    const form = document.getElementById(`${kind}-nav-form`);
    const urlInput = document.getElementById(`${kind}-url-input`);
    const frame = document.getElementById(`${kind}-frame`);
    const statusEl = document.getElementById(`${kind}-status`);
    const launchHostBtn = document.getElementById(`${kind}-launch-host-btn`);
    const bookmarkBtns = document.querySelectorAll(`[data-browser-bookmark="${kind}"]`);

    function navigateInFrame(rawUrl) {
      let url = String(rawUrl || '').trim();
      if (!url) return;
      if (!url.startsWith('/') && !/^https?:\/\//i.test(url) && url !== 'about:blank') {
        url = `https://${url}`;
      }
      if (urlInput) urlInput.value = url;
      if (frame) {
        if (url === 'about:blank' || url.startsWith('/') || url.startsWith(window.location.origin)) {
          frame.src = url;
          if (statusEl) statusEl.textContent = `Loaded ${url} inside ${kind === 'brave' ? 'Brave' : 'Tor'} window.`;
        } else {
          frame.src = `/api/browser/view?mode=${encodeURIComponent(kind)}&url=${encodeURIComponent(url)}`;
          if (statusEl) {
            statusEl.textContent = `${kind === 'brave' ? 'Brave Shields' : 'Tor Privacy Proxy'} loading ${url}...`;
          }
        }
      }
    }

    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      navigateInFrame(urlInput?.value);
    });

    for (const b of bookmarkBtns) {
      b.addEventListener('click', () => {
        navigateInFrame(b.getAttribute('data-url'));
      });
    }

    launchHostBtn?.addEventListener('click', async () => {
      const targetUrl = urlInput?.value?.trim() || 'https://duckduckgo.com';
      try {
        const res = await requestJson('/api/system/launch-browser', {
          method: 'POST',
          body: { browser: kind, url: targetUrl }
        });
        if (statusEl) {
          statusEl.textContent = res.launched
            ? `Launched real ${kind === 'brave' ? 'Brave' : 'Tor Browser'} (${res.path}) → ${res.url}`
            : res.reason;
        }
        a11y?.announce?.(statusEl?.textContent || '', 'polite');
      } catch (err) {
        if (statusEl) statusEl.textContent = `Launch error: ${err.message}`;
      }
    });

    let autoLoaded = false;
    return {
      refresh: async () => {
        if (!autoLoaded && urlInput?.value) {
          autoLoaded = true;
          navigateInFrame(urlInput.value);
        }
        try {
          const info = await requestJson('/api/system/host-browsers');
          const entry = info[kind];
          if (statusEl && entry) {
            statusEl.textContent = entry.installed
              ? `Host binary detected: ${entry.path} (Click "Launch Real Brave on PC" for full JS sites)`
              : `Built-in ${kind === 'brave' ? 'Brave Shield' : 'Tor Circuit'} privacy proxy active.`;
          }
        } catch {
          // ignore
        }
      }
    };
  }

  const braveCtrl = wireBrowserApp('brave');
  const torCtrl = wireBrowserApp('tor');

  function init() {
    explorerRefreshBtn?.addEventListener('click', refreshExplorer);
    explorerQuickLookBtn?.addEventListener('click', () => {
      if (selectedExplorerPath) {
        onQuickLook?.(selectedExplorerPath);
      } else {
        a11y?.announce?.('Select a file first for Quick Look.', 'polite');
      }
    });
    explorerTrashBtn?.addEventListener('click', () => {
      if (selectedExplorerPath) void movePathToTrash(selectedExplorerPath);
    });
    explorerZipBtn?.addEventListener('click', () => {
      if (selectedExplorerPath) void compressPathToZip(selectedExplorerPath);
    });
    explorerUnzipBtn?.addEventListener('click', () => {
      if (selectedExplorerPath && selectedExplorerPath.toLowerCase().endsWith('.zip')) {
        void extractZipFile(selectedExplorerPath);
      }
    });
    explorerNewForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = explorerNewName?.value?.trim();
      if (!name) return;
      await requestJson('/api/dev/file', {
        method: 'PUT',
        body: { path: name, content: `// Created in Jarvis File Explorer\n` }
      });
      explorerNewName.value = '';
      await refreshExplorer();
    });

    terminalForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const cmd = terminalInput?.value?.trim();
      if (!cmd) return;
      terminalInput.value = '';
      await runTerminalCmd(cmd);
    });
    for (const btn of terminalQuickBtns) {
      btn.addEventListener('click', () => runTerminalCmd(btn.getAttribute('data-terminal-cmd')));
    }

    notepadSaveBtn?.addEventListener('click', async () => {
      const p = notepadPathInput?.value?.trim() || 'notes.txt';
      const c = notepadContentInput?.value || '';
      await requestJson('/api/dev/file', {
        method: 'PUT',
        body: { path: p, content: c }
      });
      if (notepadStatusEl) notepadStatusEl.textContent = `Saved ${p}`;
      a11y?.announce?.(`Saved ${p} in Notepad.`, 'polite');
    });

    calcButtonsEl?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-calc]');
      if (!btn) return;
      const val = btn.getAttribute('data-calc');
      if (val === 'C') {
        calcExpr = '0';
      } else if (val === 'BACK') {
        calcExpr = calcExpr.length > 1 ? calcExpr.slice(0, -1) : '0';
      } else if (val === '=') {
        calcExpr = evaluateSafeCalc(calcExpr);
      } else {
        calcExpr = calcExpr === '0' && /[0-9.]/.test(val) ? val : `${calcExpr}${val}`;
      }
      renderCalcDisplay();
    });
    renderCalcDisplay();
  }

  return {
    explorer: { init, refresh: refreshExplorer, save: refreshExplorer, runPrimary: refreshExplorer },
    terminal: { init: () => {}, refresh: () => {}, save: () => {}, runPrimary: () => {} },
    notepad: { init: () => {}, refresh: () => {}, save: () => notepadSaveBtn?.click(), runPrimary: () => notepadSaveBtn?.click() },
    calculator: { init: () => {}, refresh: renderCalcDisplay, save: () => {}, runPrimary: () => {} },
    brave: { init: () => {}, refresh: braveCtrl.refresh, save: () => {}, runPrimary: () => {} },
    tor: { init: () => {}, refresh: torCtrl.refresh, save: () => {}, runPrimary: () => {} }
  };
}
