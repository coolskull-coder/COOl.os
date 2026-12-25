import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from './helpers/test-env.mjs';
import { findBrowserExecutable, launchHeadlessBrowser } from './helpers/cdp.mjs';

async function assertDailyShellInvariants(browser, label) {
  const inv = await browser.evaluate(`(() => {
    const bodyText = document.body?.innerText || '';
    return {
      inlineStyleCount: document.querySelectorAll('[style]').length,
      styleTagCount: document.querySelectorAll('style').length,
      tabCount: document.querySelectorAll('[role="tab"]').length,
      tabpanelCount: document.querySelectorAll('[role="tabpanel"]').length,
      desktopIconCount: document.querySelectorAll('#desktop-icons-grid .desktop-icon').length,
      hasSparkle: /\\u2728|\\u{1F916}|\\u{1F52E}/u.test(bodyText)
    };
  })()`);

  assert.equal(inv.inlineStyleCount, 0, `[${label}] Expected zero [style] attributes`);
  assert.equal(inv.styleTagCount, 0, `[${label}] Expected zero <style> tags`);
  assert.equal(inv.tabCount, 7, `[${label}] Expected 7 [role="tab"] elements`);
  assert.equal(inv.tabpanelCount, 7, `[${label}] Expected 7 [role="tabpanel"] elements`);
  assert.equal(inv.desktopIconCount, 15, `[${label}] Expected 15 desktop shortcut icons`);
  assert.equal(inv.hasSparkle, false, `[${label}] Expected zero tacky AI emojis`);
}

function assertCleanDiagnostics(browser, appUrl) {
  const diag = browser.getDiagnostics();
  assert.deepEqual(diag.consoleErrors, [], `Console errors: ${diag.consoleErrors.join('; ')}`);
  assert.deepEqual(diag.pageExceptions, [], `Page exceptions: ${diag.pageExceptions.join('; ')}`);
  assert.deepEqual(diag.cspOrLogErrors, [], `CSP/Log errors: ${diag.cspOrLogErrors.join('; ')}`);

  const externalRequests = diag.networkRequests.filter((r) => {
    return (
      !r.url.startsWith(appUrl) &&
      !r.url.startsWith('data:') &&
      !r.url.startsWith('blob:') &&
      r.url !== 'about:blank'
    );
  });
  assert.deepEqual(
    externalRequests,
    [],
    `Expected zero external network requests, got: ${JSON.stringify(externalRequests)}`
  );
}

async function openAppFromStartMenu(browser, appId) {
  await browser.evaluate(`(() => {
    const startMenu = document.getElementById('start-menu');
    if (startMenu.hasAttribute('hidden')) {
      document.getElementById('btn-start-menu').click();
    }
  })()`);
  await browser.waitFor("!document.getElementById('start-menu').hasAttribute('hidden')", {
    label: `start menu open for ${appId}`
  });
  await browser.evaluate(`(() => {
    const btn = document.querySelector('#start-menu-pinned [data-app-id="${appId}"]');
    if (!btn) throw new Error('Missing Start Menu button for ${appId}');
    btn.click();
  })()`);
  await browser.waitFor(
    `(() => {
      const win = document.getElementById('window-${appId}');
      const panel = document.getElementById('panel-${appId}');
      return Boolean(win) && !win.hasAttribute('hidden') && Boolean(panel) && !panel.hasAttribute('hidden') && (panel.textContent || '').trim().length > 10;
    })()`,
    { label: `window-${appId} opened and rendered` }
  );
}

test('13-daily-driver-shell-e2e: all 12 daily-driver apps, Quick Settings, Notifications & DND, Virtual Desktops, Snapping & Shortcuts', async () => {
  const browserExe = findBrowserExecutable();
  assert.ok(browserExe, 'Chrome or Edge must be installed for mandatory headless CDP E2E test');

  const app = await createTestApp();
  const browser = await launchHeadlessBrowser();

  try {
    await browser.navigate(app.url);
    await browser.waitFor(
      "document.readyState === 'complete' && document.querySelectorAll('#desktop-icons-grid .desktop-icon').length === 15 && document.getElementById('privacy-status-badge')?.textContent?.includes('Zero Telemetry')",
      { label: 'Jarvis OS shell booted' }
    );

    // Boot state invariants
    const boot = await browser.evaluate(`(() => ({
      openWindowsCount: document.querySelectorAll('.os-window:not([hidden])').length,
      visibleTabpanelsCount: document.querySelectorAll('[role="tabpanel"]:not([hidden])').length,
      taskbarWindowBtnCount: document.querySelectorAll('#taskbar-windows .taskbar-window-btn').length
    }))()`);
    assert.deepEqual(boot, {
      openWindowsCount: 0,
      visibleTabpanelsCount: 0,
      taskbarWindowBtnCount: 0
    });
    await assertDailyShellInvariants(browser, 'boot');

    // 1. Quick Settings (Brightness via sharedStyleManager, Volume, DND) & Notification Center
    await browser.evaluate("document.getElementById('btn-quick-settings').click()");
    await browser.waitFor("!document.getElementById('quick-settings-flyout').hasAttribute('hidden')", {
      label: 'Quick Settings opened'
    });
    await browser.evaluate(`(() => {
      const bright = document.getElementById('qs-brightness-range');
      bright.value = '80';
      bright.dispatchEvent(new Event('change', { bubbles: true }));
      const vol = document.getElementById('qs-volume-range');
      vol.value = '60';
      vol.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await browser.waitFor(
      "getComputedStyle(document.querySelector('.desktop-shell')).filter.includes('brightness(0.8)') || getComputedStyle(document.querySelector('.desktop-shell')).filter.includes('brightness(80%)')",
      { label: 'CSP-safe brightness applied via sharedStyleManager' }
    );
    await assertDailyShellInvariants(browser, 'after-brightness');

    // Push a notification with DND off -> toast banner appears & unread badge updates
    const n1 = await app.request('/api/daily/notifications', {
      method: 'POST',
      body: { source: 'system', title: 'Shell Ready', body: 'Daily subsystems online.' }
    });
    assert.equal(n1.status, 201);
    await browser.waitFor(
      "document.querySelectorAll('#toast-banner-container .toast-banner').length >= 1 && document.getElementById('tray-notify-badge')?.textContent === '1'",
      { label: 'SSE toast banner and unread badge displayed' }
    );

    // Enable DND in Quick Settings -> new notification suppresses toast banner
    await browser.evaluate("document.getElementById('qs-dnd-toggle').click()");
    await browser.waitFor(
      "document.getElementById('qs-dnd-toggle').getAttribute('aria-checked') === 'true'",
      { label: 'DND enabled via Quick Settings' }
    );
    await browser.evaluate("document.querySelectorAll('#toast-banner-container .toast-banner').forEach(el => el.remove())");
    const n2 = await app.request('/api/daily/notifications', {
      method: 'POST',
      body: { source: 'calendar', title: 'Quiet Event', body: 'Suppressed during focus.' }
    });
    assert.equal(n2.status, 201);
    assert.equal(n2.json.showBanner, false);
    await browser.waitFor("document.getElementById('tray-notify-badge')?.textContent === '2'", {
      label: 'Unread badge incremented to 2 while DND suppressed toast'
    });
    const toastCountDuringDnd = await browser.evaluate("document.querySelectorAll('#toast-banner-container .toast-banner').length");
    assert.equal(toastCountDuringDnd, 0, 'Toast banner must be suppressed when DND is active');

    // Open Notification Center & mark all read
    await browser.evaluate("document.getElementById('tray-notify-btn').click()");
    await browser.waitFor("!document.getElementById('notification-center-flyout').hasAttribute('hidden')", {
      label: 'Notification Center opened'
    });
    await browser.evaluate("document.getElementById('notify-mark-all-btn').click()");
    await browser.waitFor("document.getElementById('tray-notify-badge')?.hasAttribute('hidden')", {
      label: 'Notification badge hidden after mark all read'
    });
    await browser.dispatchKey('Escape');
    await browser.waitFor("document.getElementById('notification-center-flyout').hasAttribute('hidden')", {
      label: 'Escape closed Notification Center'
    });
    // Turn DND back off & restore 100% brightness
    await browser.evaluate(`(() => {
      document.getElementById('qs-dnd-toggle').click();
      const bright = document.getElementById('qs-brightness-range');
      bright.value = '100';
      bright.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await browser.dispatchKey('Escape');

    // 2. Clock & Calendar
    await openAppFromStartMenu(browser, 'clock');
    await browser.evaluate(`(() => {
      document.getElementById('clock-timer-label').value = 'E2E Focus';
      document.getElementById('clock-timer-duration').value = '120';
      document.getElementById('clock-timer-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await browser.waitFor("document.getElementById('clock-timers-list')?.textContent?.includes('E2E Focus')", {
      label: 'Clock timer created and rendered'
    });

    await openAppFromStartMenu(browser, 'calendar');
    await browser.evaluate(`(() => {
      document.getElementById('cal-task-title').value = 'Verify M5 Shell';
      document.getElementById('cal-task-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await browser.waitFor("document.getElementById('cal-tasks-list')?.textContent?.includes('Verify M5 Shell')", {
      label: 'Calendar task created and rendered'
    });

    // 3. Clipboard History (Alt+V)
    await browser.dispatchKey('v', { alt: true });
    await browser.waitFor("!document.getElementById('window-clipboard').hasAttribute('hidden')", {
      label: 'Alt+V opened Clipboard History'
    });
    await browser.evaluate(`(() => {
      document.getElementById('clipboard-add-content').value = 'const jarvisReady = true;';
      document.getElementById('clipboard-add-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await browser.waitFor("document.getElementById('clipboard-list')?.textContent?.includes('jarvisReady')", {
      label: 'Clipboard snippet added'
    });

    // 4. Screen Capture & Annotate
    await openAppFromStartMenu(browser, 'capture');
    await browser.evaluate(`(() => {
      document.getElementById('capture-title-input').value = 'E2E Shell Snapshot';
      document.getElementById('capture-snap-btn').click();
      document.getElementById('capture-save-btn').click();
    })()`);
    await browser.waitFor(
      "document.getElementById('capture-list')?.textContent?.includes('E2E Shell Snapshot') && document.querySelectorAll('#capture-list img.capture-thumb').length >= 1",
      { label: 'Capture saved and thumbnail rendered' }
    );

    // 5. Virtual Desktops (Ctrl+Alt+1..4, Ctrl+Alt+Shift+1..4) & Keyboard Snapping (Ctrl+Alt+Arrow*)
    await browser.dispatchKey('ArrowLeft', { ctrl: true, alt: true });
    await browser.waitFor("document.getElementById('window-capture').dataset.snap === 'left'", {
      label: 'Ctrl+Alt+ArrowLeft snapped capture left'
    });
    await browser.dispatchKey('ArrowRight', { ctrl: true, alt: true });
    await browser.waitFor("document.getElementById('window-capture').dataset.snap === 'right'", {
      label: 'Ctrl+Alt+ArrowRight snapped capture right'
    });

    // Move capture window to Workspace 2 via Ctrl+Alt+Shift+2
    await browser.dispatchKey('@', { ctrl: true, alt: true, shift: true, code: 'Digit2' });
    await browser.waitFor(
      "document.getElementById('window-capture').dataset.workspace === '2' && document.getElementById('window-capture').dataset.workspaceHidden === 'true' && document.getElementById('window-capture').dataset.minimized === 'false'",
      { label: 'Ctrl+Alt+Shift+2 moved capture to workspace 2 without mutating minimized' }
    );
    await browser.dispatchKey('2', { ctrl: true, alt: true, code: 'Digit2' });
    await browser.waitFor(
      "document.getElementById('window-capture').dataset.workspaceHidden === 'false' && document.querySelector('#taskbar-workspace-switcher [data-workspace=\"2\"]')?.getAttribute('aria-pressed') === 'true'",
      { label: 'Ctrl+Alt+2 switched to workspace 2 showing capture window' }
    );
    await browser.dispatchKey('1', { ctrl: true, alt: true, code: 'Digit1' });
    await browser.waitFor(
      "document.querySelector('#taskbar-workspace-switcher [data-workspace=\"1\"]')?.getAttribute('aria-pressed') === 'true'",
      { label: 'Ctrl+Alt+1 switched back to workspace 1' }
    );

    // 6. Shortcuts Cheat Sheet (Ctrl+/)
    await browser.dispatchKey('/', { ctrl: true, code: 'Slash' });
    await browser.waitFor("!document.getElementById('shortcuts-modal').hasAttribute('hidden')", {
      label: 'Ctrl+/ opened Shortcuts Cheat Sheet'
    });
    await browser.evaluate(`(() => {
      const inp = document.getElementById('shortcuts-search-input');
      inp.value = 'Clipboard';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await browser.waitFor(
      "document.querySelectorAll('#shortcuts-table-body tr').length === 1 && document.getElementById('shortcuts-table-body').textContent.includes('Alt+V')",
      { label: 'Shortcuts modal filtered to Clipboard shortcut' }
    );
    await browser.dispatchKey('Escape');
    await browser.waitFor("document.getElementById('shortcuts-modal').hasAttribute('hidden')", {
      label: 'Escape closed Shortcuts modal'
    });

    // 7. Command Palette: Math/Unit Eval + Global Search + Quick Actions Bar
    await browser.dispatchKey('k', { ctrl: true });
    await browser.waitFor("!document.getElementById('command-palette-modal').hasAttribute('hidden')", {
      label: 'Command Palette opened'
    });
    await browser.insertText('10 km to mi');
    await browser.waitFor(
      "!document.getElementById('palette-eval-banner').hasAttribute('hidden') && document.getElementById('palette-eval-banner').textContent.includes('6.2137')",
      { label: 'Command Palette evaluated 10 km to mi' }
    );
    await browser.evaluate(`(() => {
      const qa = document.getElementById('quick-actions-input');
      qa.value = 'volume 55';
      document.getElementById('quick-actions-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await browser.waitFor(
      "document.getElementById('quick-actions-status')?.textContent?.includes('55%')",
      { label: 'Quick Actions bar executed volume 55 offline' }
    );
    await browser.dispatchKey('Escape');
    await browser.waitFor("document.getElementById('command-palette-modal').hasAttribute('hidden')", {
      label: 'Escape closed Command Palette'
    });

    // 8. Explorer Quick Look (Space & button), Archive compress/extract, Trash move/restore
    await openAppFromStartMenu(browser, 'explorer');
    await browser.waitFor(
      "document.querySelectorAll('#explorer-file-list button[data-quick-look-path]').length >= 1",
      { label: 'Explorer listed starter workspace files' }
    );
    await browser.evaluate(`(() => {
      const btn = document.querySelector('#explorer-file-list button[data-quick-look-path="hello-jarvis.mjs"]');
      if (!btn) throw new Error('Missing hello-jarvis.mjs in Explorer');
      btn.click();
      btn.focus();
    })()`);
    await browser.dispatchKey(' ');
    await browser.waitFor(
      "!document.getElementById('quick-look-modal').hasAttribute('hidden') && document.getElementById('quick-look-body')?.textContent?.includes('greetOperator')",
      { label: 'Space opened Quick Look modal on focused Explorer file' }
    );
    await browser.dispatchKey('Escape');
    await browser.waitFor("document.getElementById('quick-look-modal').hasAttribute('hidden')", {
      label: 'Escape closed Quick Look modal'
    });

    // Compress hello-jarvis.mjs via Explorer and verify in Archive window
    await browser.evaluate("document.getElementById('explorer-zip-btn').click()");
    await browser.waitFor(
      "document.querySelector('#explorer-file-list button[data-quick-look-path=\"hello-jarvis.zip\"]') !== null",
      { label: 'Explorer compressed hello-jarvis.mjs into hello-jarvis.zip' }
    );
    await openAppFromStartMenu(browser, 'archive');
    await browser.waitFor(
      "Array.from(document.querySelectorAll('#archive-zip-select option')).some(o => o.value === 'hello-jarvis.zip')",
      { label: 'Archive window detected hello-jarvis.zip' }
    );
    await browser.evaluate(`(() => {
      document.getElementById('archive-path-input').value = 'hello-jarvis.zip';
      document.getElementById('archive-inspect-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await browser.waitFor(
      "document.getElementById('archive-entries-body')?.textContent?.includes('hello-jarvis.mjs')",
      { label: 'Archive window inspected hello-jarvis.zip entries' }
    );

    // Move a file to Trash from Dev and restore it in Trash window
    await openAppFromStartMenu(browser, 'dev');
    await browser.evaluate(`(() => {
      document.getElementById('dev-new-path').value = 'temp-trash-check.txt';
      document.getElementById('dev-new-file-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await browser.waitFor(
      "document.getElementById('dev-active-filename')?.textContent?.includes('temp-trash-check.txt')",
      { label: 'Dev created temp-trash-check.txt' }
    );
    await browser.evaluate("document.getElementById('dev-trash-btn').click()");
    await browser.waitFor(
      "document.getElementById('dev-run-status')?.textContent === 'trashed'",
      { label: 'Dev moved temp-trash-check.txt to Trash' }
    );
    // Restore temp-trash-check.txt in Trash window
    await openAppFromStartMenu(browser, 'trash');
    await browser.waitFor(
      "document.getElementById('trash-list')?.textContent?.includes('temp-trash-check.txt')",
      { label: 'Trash window shows temp-trash-check.txt' }
    );
    await browser.evaluate(`(() => {
      const items = Array.from(document.querySelectorAll('#trash-list li'));
      const target = items.find((li) => (li.textContent || '').includes('temp-trash-check.txt'));
      const restoreBtn = target ? Array.from(target.querySelectorAll('button')).find((b) => /restore/i.test(b.textContent || '')) : null;
      if (!restoreBtn) throw new Error('Missing Restore button for temp-trash-check.txt');
      restoreBtn.click();
    })()`);
    await browser.waitFor(
      "document.getElementById('trash-status')?.textContent?.includes('Restored')",
      { label: 'Trash restored temp-trash-check.txt' }
    );

    // 9. Task Manager, Morning Brief, Backup, Semantic Recall, Encrypted Personal Vault, Local Sync
    await openAppFromStartMenu(browser, 'taskmanager');
    await browser.waitFor(
      "document.getElementById('taskmgr-cpu-val')?.textContent?.includes('%') && document.getElementById('taskmgr-windows-body')?.textContent?.includes('Task Manager')",
      { label: 'Task Manager rendered live CPU and virtual windows' }
    );

    await openAppFromStartMenu(browser, 'brief');
    await browser.waitFor(
      "document.getElementById('brief-weather-temp')?.textContent?.includes('Bengaluru') && document.getElementById('brief-tasks-list')?.textContent?.includes('Verify M5 Shell')",
      { label: 'Morning Brief aggregated weather and tasks' }
    );

    await openAppFromStartMenu(browser, 'backup');
    await browser.evaluate(`(() => {
      document.getElementById('backup-label-input').value = 'E2E Checkpoint';
      document.getElementById('backup-create-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await browser.waitFor(
      "document.getElementById('backup-snapshots-list')?.textContent?.includes('E2E Checkpoint')",
      { label: 'Backup snapshot created and rendered' }
    );

    await openAppFromStartMenu(browser, 'recall');
    await browser.evaluate("document.getElementById('recall-reindex-btn').click()");
    await browser.waitFor(
      "document.getElementById('recall-feedback')?.textContent?.includes('Indexed')",
      { label: 'Semantic Recall reindexed workspace' }
    );
    await browser.evaluate(`(() => {
      document.getElementById('recall-query-input').value = 'greetOperator';
      document.getElementById('recall-search-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await browser.waitFor(
      "document.getElementById('recall-results-list')?.textContent?.includes('hello-jarvis.mjs')",
      { label: 'Semantic Recall found hello-jarvis.mjs' }
    );

    await openAppFromStartMenu(browser, 'secrets-vault');
    await browser.evaluate(`(() => {
      document.getElementById('secrets-vault-setup-pass').value = 'E2E-Vault-Pass!99';
      document.getElementById('secrets-vault-setup-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await browser.waitFor(
      "!document.getElementById('secrets-vault-unlocked').hasAttribute('hidden')",
      { label: 'Personal Vault initialized and unlocked' }
    );
    await browser.evaluate(`(() => {
      document.getElementById('secrets-vault-kind').value = 'totp';
      document.getElementById('secrets-vault-title').value = 'GitHub 2FA';
      document.getElementById('secrets-vault-totp-secret').value = 'JBSWY3DPEHPK3PXP';
      document.getElementById('secrets-vault-add-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await browser.waitFor(
      "document.getElementById('secrets-vault-items-list')?.textContent?.includes('GitHub 2FA')",
      { label: 'Encrypted TOTP item stored in Personal Vault' }
    );
    await browser.evaluate("document.getElementById('secrets-vault-lock-btn').click()");
    await browser.waitFor(
      "document.getElementById('secrets-vault-status-pill')?.textContent === 'Locked'",
      { label: 'Personal Vault locked and key zeroed' }
    );

    await openAppFromStartMenu(browser, 'sync');
    await browser.evaluate("document.getElementById('sync-export-btn').click()");
    await browser.waitFor(
      "document.getElementById('sync-bundle-textarea')?.value?.includes('checksum')",
      { label: 'Local Sync exported signed bundle' }
    );
    await browser.evaluate("document.getElementById('sync-import-btn').click()");
    await browser.waitFor(
      "document.getElementById('sync-feedback')?.textContent?.includes('Merged bundle')",
      { label: 'Local Sync verified and merged bundle' }
    );

    // 10. 1024x768 narrow taskbar non-overflow with 4+ windows open on workspace 1
    await browser.setViewport(1024, 768);
    await browser.waitFor("window.innerWidth === 1024 && window.innerHeight === 768", {
      label: 'viewport resized to 1024x768'
    });
    const narrow = await browser.evaluate(`(() => {
      const topbar = document.getElementById('os-topbar');
      const winList = document.getElementById('taskbar-windows');
      const clock = document.getElementById('taskbar-clock');
      const ws = document.getElementById('taskbar-workspace-switcher');
      const bell = document.getElementById('tray-notify-btn');
      return {
        scrollWidth: topbar.scrollWidth,
        windowsWidth: winList.getBoundingClientRect().width,
        clockRight: clock.getBoundingClientRect().right,
        wsWidth: ws.getBoundingClientRect().width,
        bellWidth: bell.getBoundingClientRect().width,
        btnCount: winList.querySelectorAll('.taskbar-window-btn').length
      };
    })()`);

    assert.ok(narrow.btnCount >= 4, `Expected >= 4 open window buttons, got ${narrow.btnCount}`);
    assert.ok(narrow.scrollWidth <= 1024, `Expected #os-topbar.scrollWidth <= 1024, got ${narrow.scrollWidth}`);
    assert.ok(narrow.windowsWidth >= 180, `Expected #taskbar-windows width >= 180, got ${narrow.windowsWidth}`);
    assert.ok(narrow.clockRight <= 1024, `Expected #taskbar-clock right <= 1024, got ${narrow.clockRight}`);
    assert.ok(narrow.wsWidth <= 76, `Expected #taskbar-workspace-switcher <= 76px, got ${narrow.wsWidth}`);
    assert.ok(narrow.bellWidth <= 34, `Expected #tray-notify-btn <= 34px, got ${narrow.bellWidth}`);

    await browser.clearViewport();
    await assertDailyShellInvariants(browser, 'end-of-e2e');
    assertCleanDiagnostics(browser, app.url);
  } finally {
    await browser.close();
    await app.cleanup();
  }
});

test('13-daily-driver-shell-e2e: 10-step Escape priority, Explorer zip extract & Command Palette search/automation compat', async () => {
  const browserExe = findBrowserExecutable();
  assert.ok(browserExe, 'Chrome or Edge must be installed for mandatory headless CDP E2E test');

  const app = await createTestApp();
  const browser = await launchHeadlessBrowser();

  try {
    await browser.navigate(app.url);
    await browser.waitFor(
      "document.readyState === 'complete' && document.querySelectorAll('#desktop-icons-grid .desktop-icon').length === 15",
      { label: 'Shell ready for Escape priority test' }
    );

    // 1. Open Start Menu, Quick Settings, Notification Center, Dev window + Snap Flyout, Context Menu, Quick Look, Shortcuts Modal
    await openAppFromStartMenu(browser, 'dev');
    await browser.waitFor(
      "document.querySelectorAll('#dev-file-list button[data-quick-look-path]').length >= 1 && document.getElementById('dev-active-filename')?.textContent !== 'No file selected'",
      { label: 'Dev files loaded and active file selected' }
    );

    // Open Start Menu -> Quick Settings -> Notification Center -> Snap Flyout -> Context Menu -> Quick Look -> Shortcuts
    await browser.evaluate(`(() => {
      document.getElementById('btn-start-menu').click();
      document.getElementById('btn-quick-settings').click();
      document.getElementById('tray-notify-btn').click();
      document.querySelector('#window-dev [data-win-action="snap"]').click();
      const main = document.getElementById('main-content');
      const r = main.getBoundingClientRect();
      main.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        view: window,
        button: 2,
        clientX: Math.round(r.right - 120),
        clientY: Math.round(r.top + 90)
      }));
    })()`);
    await browser.evaluate("document.getElementById('dev-quick-look-btn').click()");
    await browser.waitFor("!document.getElementById('quick-look-modal').hasAttribute('hidden')", {
      label: 'Quick Look modal open'
    });
    await browser.dispatchKey('/', { ctrl: true, code: 'Slash' });
    await browser.waitFor("!document.getElementById('shortcuts-modal').hasAttribute('hidden')", {
      label: 'Shortcuts modal open'
    });

    // Re-open flyouts that Ctrl+/ transient cleanup closed, keeping Shortcuts + Quick Look + Context + Snap + Notify + QS + Start open
    await browser.evaluate(`(() => {
      document.getElementById('start-menu').removeAttribute('hidden');
      document.getElementById('quick-settings-flyout').removeAttribute('hidden');
      document.getElementById('notification-center-flyout').removeAttribute('hidden');
      document.getElementById('snap-layout-flyout').removeAttribute('hidden');
      document.getElementById('desktop-context-menu').removeAttribute('hidden');
      document.getElementById('quick-look-modal').removeAttribute('hidden');
      document.getElementById('shortcuts-modal').removeAttribute('hidden');
    })()`);

    const expectedCloseOrder = [
      'shortcuts-modal',
      'quick-look-modal',
      'desktop-context-menu',
      'snap-layout-flyout',
      'notification-center-flyout',
      'quick-settings-flyout',
      'start-menu'
    ];
    for (const id of expectedCloseOrder) {
      await browser.dispatchKey('Escape');
      await browser.waitFor(`document.getElementById('${id}').hasAttribute('hidden')`, {
        label: `Escape closed ${id} in priority order`
      });
    }

    // 2. Command Palette live search does NOT hijack Enter on raw automation prompt
    await browser.dispatchKey('k', { ctrl: true });
    await browser.waitFor("!document.getElementById('command-palette-modal').hasAttribute('hidden')", {
      label: 'Command Palette opened for automation compat check'
    });
    await browser.insertText('create executive brief and budget sheet');
    await browser.dispatchKey('Enter');
    await browser.waitFor(
      "document.getElementById('automation-run-status')?.textContent === 'completed' && document.getElementById('tab-office')?.getAttribute('aria-selected') === 'true'",
      { timeoutMs: 10000, label: 'Raw Enter in Command Palette executed automation and navigated to Office' }
    );

    await assertDailyShellInvariants(browser, 'end-of-priority-and-compat');
    assertCleanDiagnostics(browser, app.url);
  } finally {
    await browser.close();
    await app.cleanup();
  }
});
