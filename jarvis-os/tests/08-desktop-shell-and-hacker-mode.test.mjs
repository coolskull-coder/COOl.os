import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from './helpers/test-env.mjs';
import { findBrowserExecutable, launchHeadlessBrowser } from './helpers/cdp.mjs';

const EXPECTED_APPS = [
  { id: 'dev', label: 'Dev' },
  { id: 'designer', label: 'Designer' },
  { id: 'office', label: 'Office' },
  { id: 'security', label: 'Security' },
  { id: 'ai', label: 'AI & Training' },
  { id: 'system', label: 'System & Apps' },
  { id: 'multios', label: '4-Split Multi-OS' },
  { id: 'vault', label: 'Privacy Vault' },
  { id: 'companion', label: 'Phone Companion' }
];

async function assertShellInvariants(browser, stepLabel) {
  const inv = await browser.evaluate(`(() => {
    const bodyText = document.body?.innerText || '';
    return {
      inlineStyledCount: document.querySelectorAll('[style]').length,
      tabpanelCount: document.querySelectorAll('[role="tabpanel"]').length,
      vaultHasTabpanel: document.getElementById('panel-vault')?.getAttribute('role') === 'tabpanel',
      companionHasTabpanel: document.getElementById('panel-companion')?.getAttribute('role') === 'tabpanel',
      hasSparkle: /\\u2728|\\u{1F916}|\\u{1F52E}/u.test(bodyText)
    };
  })()`);

  assert.equal(inv.inlineStyledCount, 0, `[${stepLabel}] Expected zero inline [style] attributes`);
  assert.equal(inv.tabpanelCount, 7, `[${stepLabel}] Expected role="tabpanel" count === 7`);
  assert.equal(inv.vaultHasTabpanel, false, `[${stepLabel}] #panel-vault must not have role="tabpanel"`);
  assert.equal(inv.companionHasTabpanel, false, `[${stepLabel}] #panel-companion must not have role="tabpanel"`);
  assert.equal(inv.hasSparkle, false, `[${stepLabel}] Expected zero tacky AI markers`);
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
    `Expected zero external requests, got: ${JSON.stringify(externalRequests)}`
  );
}

async function pointerDrag(browser, selector, deltaX, deltaY, steps = 4) {
  return browser.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('Missing drag target: ' + ${JSON.stringify(selector)});
    const r = el.getBoundingClientRect();
    const startX = Math.round(r.left + Math.min(80, Math.max(8, r.width / 2)));
    const startY = Math.round(r.top + r.height / 2);
    const makeOpts = (x, y, button, buttons) => ({
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      button,
      buttons,
      clientX: x,
      clientY: y
    });

    el.dispatchEvent(new PointerEvent('pointerdown', makeOpts(startX, startY, 0, 1)));
    for (let i = 1; i <= ${steps}; i++) {
      const x = Math.round(startX + (${deltaX} * i) / ${steps});
      const y = Math.round(startY + (${deltaY} * i) / ${steps});
      el.dispatchEvent(new PointerEvent('pointermove', makeOpts(x, y, 0, 1)));
    }
    const endX = Math.round(startX + ${deltaX});
    const endY = Math.round(startY + ${deltaY});
    el.dispatchEvent(new PointerEvent('pointerup', makeOpts(endX, endY, 0, 0)));
    return { startX, startY, endX, endY };
  })()`);
}

async function launchIconByDblClick(browser, appId) {
  await browser.evaluate(`(() => {
    const icon = document.querySelector('[data-testid="desktop-icon-${appId}"]');
    if (!icon) throw new Error('Missing desktop icon for ${appId}');
    const r = icon.getBoundingClientRect();
    icon.click();
    icon.dispatchEvent(new MouseEvent('dblclick', {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 0,
      clientX: Math.round(r.left + r.width / 2),
      clientY: Math.round(r.top + r.height / 2)
    }));
    return true;
  })()`);

  await browser.waitFor(
    `(() => {
      const win = document.getElementById('window-${appId}');
      return Boolean(win) && !win.hasAttribute('hidden') && win.dataset.minimized !== 'true';
    })()`,
    { label: `window-${appId} opened via desktop icon` }
  );
}

test('08-desktop-shell-and-hacker-mode: desktop canvas, 9 icons, context menu & floating window manager', async () => {
  const browserExe = findBrowserExecutable();
  assert.ok(browserExe, 'Chrome or Edge must be installed for mandatory headless CDP E2E test');

  const app = await createTestApp();
  const browser = await launchHeadlessBrowser();

  try {
    await browser.navigate(app.url);
    await browser.waitFor(
      "document.readyState === 'complete' && document.querySelectorAll('#desktop-icons-grid .desktop-icon').length >= 9 && document.getElementById('privacy-status-badge')?.textContent?.includes('Zero Telemetry')",
      { label: 'Windows 11 desktop shell initialized' }
    );

    await assertShellInvariants(browser, 'initial-desktop-load');

    // 1. Verify full-screen desktop canvas, wallpaper, 9 shortcut icons, bottom taskbar, zero pre-opened tabbed dashboard
    const initial = await browser.evaluate(`(() => {
      const main = document.querySelector('main[role="main"]#main-content');
      const taskbar = document.querySelector('header[role="banner"]#os-topbar');
      const mainRect = main.getBoundingClientRect();
      const taskbarRect = taskbar.getBoundingClientRect();
      const mainStyle = getComputedStyle(main);
      const icons = Array.from(document.querySelectorAll('#desktop-icons-grid .desktop-icon')).map((el) => ({
        appId: el.dataset.appId,
        testId: el.dataset.testid,
        text: (el.textContent || '').trim()
      }));
      return {
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
        workspaceMode: document.documentElement.dataset.workspaceMode,
        mainRect: {
          top: mainRect.top,
          left: mainRect.left,
          width: mainRect.width,
          bottom: mainRect.bottom
        },
        taskbarRect: {
          top: taskbarRect.top,
          bottom: taskbarRect.bottom,
          height: taskbarRect.height
        },
        hasWallpaperStyle: mainStyle.backgroundImage !== 'none' || mainStyle.backgroundColor !== 'rgba(0, 0, 0, 0)',
        icons,
        openWindowsCount: document.querySelectorAll('.os-window:not([hidden])').length,
        visibleTabpanelsCount: document.querySelectorAll('[role="tabpanel"]:not([hidden])').length,
        taskbarWindowBtnCount: document.querySelectorAll('#taskbar-windows .taskbar-window-btn').length,
        startMenuHidden: document.getElementById('start-menu')?.hasAttribute('hidden'),
        contextMenuHidden: document.getElementById('desktop-context-menu')?.hasAttribute('hidden'),
        quickSettingsHidden: document.getElementById('quick-settings-flyout')?.hasAttribute('hidden')
      };
    })()`);

    assert.equal(initial.workspaceMode, 'win11');
    assert.equal(initial.hasWallpaperStyle, true, 'Desktop canvas must render wallpaper styling');
    assert.ok(initial.mainRect.top <= 1 && initial.mainRect.left <= 1);
    assert.ok(initial.mainRect.width >= initial.viewportW - 1);
    assert.ok(initial.mainRect.bottom <= initial.taskbarRect.top + 1);
    assert.ok(initial.taskbarRect.height >= 36, 'Bottom taskbar must have non-trivial height');
    assert.ok(initial.taskbarRect.bottom >= initial.viewportH - 2, 'Taskbar must sit at bottom of viewport');
    assert.equal(initial.openWindowsCount, 0, 'Boot state must have zero pre-opened windows');
    assert.equal(initial.visibleTabpanelsCount, 0, 'Boot state must not show a pre-opened tabbed dashboard');
    assert.equal(initial.taskbarWindowBtnCount, 0);
    assert.equal(initial.startMenuHidden, true);
    assert.equal(initial.contextMenuHidden, true);
    assert.equal(initial.quickSettingsHidden, true);

    assert.equal(initial.icons.length, 15);
    for (const extraId of ['explorer', 'terminal', 'notepad', 'calculator', 'brave', 'tor']) {
      assert.ok(initial.icons.some((i) => i.appId === extraId), `Missing basic/browser desktop icon ${extraId}`);
    }
    for (const expected of EXPECTED_APPS) {
      const match = initial.icons.find((i) => i.appId === expected.id);
      assert.ok(match, `Missing desktop shortcut icon for ${expected.id}`);
      assert.equal(match.testId, `desktop-icon-${expected.id}`);
      assert.ok(match.text.includes(expected.label), `Expected icon text "${match.text}" to include "${expected.label}"`);
    }

    // 2. Right-click desktop context menu opens and executes actions cleanly
    const openContextMenu = async () => {
      await browser.evaluate(`(() => {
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
        return true;
      })()`);
      await browser.waitFor("!document.getElementById('desktop-context-menu').hasAttribute('hidden')", {
        label: 'desktop context menu opened'
      });
    };

    await openContextMenu();
    const ctxState = await browser.evaluate(`(() => {
      const menu = document.getElementById('desktop-context-menu');
      const r = menu.getBoundingClientRect();
      const tb = document.getElementById('os-topbar').getBoundingClientRect();
      const actions = Array.from(menu.querySelectorAll('[role="menuitem"][data-context-action]')).map(
        (b) => b.dataset.contextAction
      );
      return {
        role: menu.getAttribute('role'),
        actions,
        inWorkArea: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= tb.top
      };
    })()`);
    assert.equal(ctxState.role, 'menu');
    assert.equal(ctxState.inWorkArea, true, 'Context menu must be clamped inside work area');
    for (const reqAction of ['open-palette', 'refresh', 'toggle-mode', 'cycle-wallpaper', 'minimize-all']) {
      assert.ok(ctxState.actions.includes(reqAction), `Expected context action ${reqAction}`);
    }

    // Cycle wallpaper via context menu
    const wpBefore = await browser.evaluate(
      "document.documentElement.dataset.wallpaper || document.getElementById('main-content')?.dataset.wallpaper || ''"
    );
    await browser.evaluate(
      "document.querySelector('#desktop-context-menu [data-context-action=\"cycle-wallpaper\"]').click()"
    );
    await browser.waitFor("document.getElementById('desktop-context-menu').hasAttribute('hidden')", {
      label: 'context menu closed after cycle-wallpaper'
    });
    const wpAfter = await browser.evaluate(
      "document.documentElement.dataset.wallpaper || document.getElementById('main-content')?.dataset.wallpaper || ''"
    );
    assert.notEqual(wpAfter, wpBefore, 'cycle-wallpaper must switch wallpaper preset');

    // Toggle mode via context menu -> hacker -> back to win11
    await openContextMenu();
    await browser.evaluate(
      "document.querySelector('#desktop-context-menu [data-context-action=\"toggle-mode\"]').click()"
    );
    await browser.waitFor("document.documentElement.dataset.workspaceMode === 'hacker'", {
      label: 'context menu switched to hacker mode'
    });
    await openContextMenu();
    await browser.evaluate(
      "document.querySelector('#desktop-context-menu [data-context-action=\"toggle-mode\"]').click()"
    );
    await browser.waitFor("document.documentElement.dataset.workspaceMode === 'win11'", {
      label: 'context menu switched back to win11 mode'
    });

    // Open command palette via context menu and close with Escape
    await openContextMenu();
    await browser.evaluate(
      "document.querySelector('#desktop-context-menu [data-context-action=\"open-palette\"]').click()"
    );
    await browser.waitFor("!document.getElementById('command-palette-modal').hasAttribute('hidden')", {
      label: 'context menu opened command palette'
    });
    await browser.dispatchKey('Escape');
    await browser.waitFor("document.getElementById('command-palette-modal').hasAttribute('hidden')", {
      label: 'Escape closed command palette'
    });

    // Refresh via context menu
    await openContextMenu();
    await browser.evaluate(
      "document.querySelector('#desktop-context-menu [data-context-action=\"refresh\"]').click()"
    );
    await browser.waitFor("document.getElementById('desktop-context-menu').hasAttribute('hidden')", {
      label: 'context menu refresh action closed cleanly'
    });
    await assertShellInvariants(browser, 'after-context-menu');

    // 3. Floating Window Manager: launch, drag, resize, minimize/restore, maximize/restore, close & focus fallback
    await launchIconByDblClick(browser, 'dev');
    await browser.waitFor("!document.getElementById('panel-dev').hasAttribute('hidden')", {
      label: 'Dev panel visible inside floating window'
    });

    const devInitial = await browser.evaluate(`(() => {
      const r = document.getElementById('window-dev').getBoundingClientRect();
      const tb = document.getElementById('os-topbar').getBoundingClientRect();
      return {
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
        right: r.right,
        bottom: r.bottom,
        taskbarTop: tb.top,
        viewportW: window.innerWidth,
        focused: document.getElementById('window-dev').dataset.focused
      };
    })()`);
    assert.equal(devInitial.focused, 'true');
    assert.ok(devInitial.top >= 0 && devInitial.left >= 0);
    assert.ok(devInitial.right <= devInitial.viewportW && devInitial.bottom <= devInitial.taskbarTop);

    // Drag titlebar
    await pointerDrag(browser, '#window-dev .os-window-titlebar .os-window-title-group', 72, 48, 4);
    const devDragged = await browser.evaluate(`(() => {
      const r = document.getElementById('window-dev').getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);
    assert.ok(
      Math.abs(devDragged.left - devInitial.left) >= 40 && Math.abs(devDragged.top - devInitial.top) >= 25,
      `Expected titlebar drag to move window: before=${JSON.stringify(devInitial)}, after=${JSON.stringify(devDragged)}`
    );
    await assertShellInvariants(browser, 'after-window-drag');

    // Resize handle (shrink from SE corner so it never hits viewport clamping)
    await pointerDrag(browser, '#window-dev .os-resize-handle[data-resize-dir="se"]', -90, -70, 4);
    const devResized = await browser.evaluate(`(() => {
      const r = document.getElementById('window-dev').getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);
    assert.ok(
      devResized.width <= devDragged.width - 40 && devResized.height <= devDragged.height - 30,
      `Expected SE resize to shrink dimensions: before=${JSON.stringify(devDragged)}, after=${JSON.stringify(devResized)}`
    );
    await assertShellInvariants(browser, 'after-window-resize');

    // Minimize hides window while taskbar button shows data-minimized="true"; taskbar click restores
    await browser.evaluate("document.querySelector('#window-dev [data-win-action=\"minimize\"]').click()");
    await browser.waitFor(
      "document.getElementById('window-dev').dataset.minimized === 'true' && getComputedStyle(document.getElementById('window-dev')).display === 'none'",
      { label: 'window-dev minimized' }
    );
    const tbBtnMin = await browser.evaluate(`(() => {
      const btn = document.querySelector('#taskbar-windows .taskbar-window-btn[data-window-id="dev"]');
      return btn ? { minimized: btn.dataset.minimized, pressed: btn.getAttribute('aria-pressed') } : null;
    })()`);
    assert.deepEqual(tbBtnMin, { minimized: 'true', pressed: 'false' });

    await browser.evaluate("document.querySelector('#taskbar-windows .taskbar-window-btn[data-window-id=\"dev\"]').click()");
    await browser.waitFor(
      "document.getElementById('window-dev').dataset.minimized === 'false' && getComputedStyle(document.getElementById('window-dev')).display !== 'none' && document.getElementById('window-dev').dataset.focused === 'true'",
      { label: 'window-dev restored from taskbar' }
    );

    // Maximize / Restore toggles full work-area bounds without overlapping taskbar
    await browser.evaluate("document.querySelector('#window-dev [data-win-action=\"maximize\"]').click()");
    await browser.waitFor("document.getElementById('window-dev').dataset.maximized === 'true'", {
      label: 'window-dev maximized'
    });
    const devMax = await browser.evaluate(`(() => {
      const r = document.getElementById('window-dev').getBoundingClientRect();
      const tb = document.getElementById('os-topbar').getBoundingClientRect();
      return {
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        viewportW: window.innerWidth,
        taskbarTop: tb.top
      };
    })()`);
    assert.ok(devMax.left <= 1 && devMax.top <= 1);
    assert.ok(Math.abs(devMax.right - devMax.viewportW) <= 1);
    assert.ok(devMax.bottom <= devMax.taskbarTop && Math.abs(devMax.bottom - devMax.taskbarTop) <= 1);

    await browser.evaluate("document.querySelector('#window-dev [data-win-action=\"maximize\"]').click()");
    await browser.waitFor("document.getElementById('window-dev').dataset.maximized === 'false'", {
      label: 'window-dev unmaximized'
    });
    const devRestored = await browser.evaluate(`(() => {
      const r = document.getElementById('window-dev').getBoundingClientRect();
      return { width: r.width, height: r.height };
    })()`);
    assert.ok(Math.abs(devRestored.width - devResized.width) <= 2);
    assert.ok(Math.abs(devRestored.height - devResized.height) <= 2);

    // 4. Multi-window z-index stacking + close focus fallback
    await launchIconByDblClick(browser, 'designer');
    await launchIconByDblClick(browser, 'office');

    const stackBefore = await browser.evaluate(`(() => {
      const z = (id) => parseInt(getComputedStyle(document.getElementById('window-' + id)).zIndex, 10);
      return {
        dev: z('dev'),
        designer: z('designer'),
        office: z('office'),
        focusedOffice: document.getElementById('window-office').dataset.focused
      };
    })()`);
    assert.equal(stackBefore.focusedOffice, 'true');
    assert.ok(stackBefore.office > stackBefore.designer && stackBefore.designer > stackBefore.dev);

    // Pointerdown on back window (dev) brings its zIndex strictly higher than others
    await browser.evaluate(`(() => {
      const win = document.getElementById('window-dev');
      const r = win.getBoundingClientRect();
      win.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        view: window,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        button: 0,
        buttons: 1,
        clientX: Math.round(r.left + 20),
        clientY: Math.round(r.top + 20)
      }));
      return true;
    })()`);

    await browser.waitFor("document.getElementById('window-dev').dataset.focused === 'true'", {
      label: 'back window dev focused on pointerdown'
    });

    const stackAfter = await browser.evaluate(`(() => {
      const z = (id) => parseInt(getComputedStyle(document.getElementById('window-' + id)).zIndex, 10);
      const tbZ = parseInt(getComputedStyle(document.getElementById('os-topbar')).zIndex, 10);
      return {
        dev: z('dev'),
        designer: z('designer'),
        office: z('office'),
        taskbarZ: tbZ,
        focusedDev: document.getElementById('window-dev').dataset.focused,
        focusedOffice: document.getElementById('window-office').dataset.focused
      };
    })()`);
    assert.equal(stackAfter.focusedDev, 'true');
    assert.equal(stackAfter.focusedOffice, 'false');
    assert.ok(stackAfter.dev > stackAfter.office && stackAfter.dev > stackAfter.designer);
    assert.ok(stackAfter.dev < stackAfter.taskbarZ, 'Window z-index must remain below taskbar z-index');

    // Close focused window (dev) -> hides window, removes taskbar button, focuses next highest (office)
    await browser.evaluate("document.querySelector('#window-dev [data-win-action=\"close\"]').click()");
    await browser.waitFor(
      "document.getElementById('window-dev').hasAttribute('hidden') && !document.querySelector('#taskbar-windows .taskbar-window-btn[data-window-id=\"dev\"]') && document.getElementById('window-office').dataset.focused === 'true'",
      { label: 'closing dev focuses fallback window office' }
    );

    // Context menu minimize-all hides remaining open windows
    await openContextMenu();
    await browser.evaluate(
      "document.querySelector('#desktop-context-menu [data-context-action=\"minimize-all\"]').click()"
    );
    await browser.waitFor(
      "document.querySelectorAll('.os-window:not([hidden]):not([data-minimized=\"true\"])').length === 0",
      { label: 'minimize-all hid all open windows' }
    );

    await assertShellInvariants(browser, 'end-of-test-1');
    assertCleanDiagnostics(browser, app.url);
  } finally {
    await browser.close();
    await app.cleanup();
  }
});

test('08-desktop-shell-and-hacker-mode: snap layouts, 4-split bounds, taskbar, Start Menu, Quick Settings & Hacker Mode', async () => {
  const browserExe = findBrowserExecutable();
  assert.ok(browserExe, 'Chrome or Edge must be installed for mandatory headless CDP E2E test');

  const app = await createTestApp();
  const browser = await launchHeadlessBrowser();

  try {
    await browser.navigate(app.url);
    await browser.waitFor(
      "document.readyState === 'complete' && document.querySelectorAll('#desktop-icons-grid .desktop-icon').length >= 9 && document.getElementById('privacy-status-badge')?.textContent?.includes('Zero Telemetry')",
      { label: 'Windows 11 desktop shell initialized for test 2' }
    );

    // 5. Snap Layouts & 2x2 4-split
    await launchIconByDblClick(browser, 'dev');
    await launchIconByDblClick(browser, 'designer');

    // Snap dev to left via Snap Layout flyout
    await browser.evaluate("document.querySelector('#window-dev [data-win-action=\"snap\"]').click()");
    await browser.waitFor("!document.getElementById('snap-layout-flyout').hasAttribute('hidden')", {
      label: 'snap layout flyout opened'
    });
    await browser.evaluate("document.querySelector('#snap-layout-flyout [data-snap-zone=\"left\"]').click()");
    await browser.waitFor(
      "document.getElementById('window-dev').dataset.snap === 'left' && document.getElementById('snap-layout-flyout').hasAttribute('hidden')",
      { label: 'dev snapped left' }
    );

    // Snap designer to right via Snap Layout flyout
    await browser.evaluate("document.querySelector('#window-designer [data-win-action=\"snap\"]').click()");
    await browser.waitFor("!document.getElementById('snap-layout-flyout').hasAttribute('hidden')", {
      label: 'snap layout flyout opened for designer'
    });
    await browser.evaluate("document.querySelector('#snap-layout-flyout [data-snap-zone=\"right\"]').click()");
    await browser.waitFor("document.getElementById('window-designer').dataset.snap === 'right'", {
      label: 'designer snapped right'
    });

    const split2 = await browser.evaluate(`(() => {
      const tb = document.getElementById('os-topbar').getBoundingClientRect();
      const d = document.getElementById('window-dev').getBoundingClientRect();
      const g = document.getElementById('window-designer').getBoundingClientRect();
      return {
        viewportW: window.innerWidth,
        taskbarTop: tb.top,
        dev: { left: d.left, top: d.top, right: d.right, bottom: d.bottom },
        designer: { left: g.left, top: g.top, right: g.right, bottom: g.bottom }
      };
    })()`);
    assert.ok(split2.dev.top >= 0 && split2.dev.left >= 0 && split2.dev.bottom <= split2.taskbarTop);
    assert.ok(split2.designer.top >= 0 && split2.designer.right <= split2.viewportW && split2.designer.bottom <= split2.taskbarTop);
    assert.ok(split2.dev.right <= split2.designer.left + 1, 'Left and right snapped windows must not overlap');

    // Trigger 2x2 4-split tile action via Snap Layout flyout
    await browser.evaluate("document.querySelector('#window-dev [data-win-action=\"snap\"]').click()");
    await browser.waitFor("!document.getElementById('snap-layout-flyout').hasAttribute('hidden')", {
      label: 'snap layout flyout opened for 4-split'
    });
    await browser.evaluate("document.querySelector('#snap-layout-flyout [data-snap-action=\"4-split-all\"]').click()");
    await browser.waitFor(
      "['dev', 'designer', 'office', 'security'].every(id => { const w = document.getElementById('window-' + id); return w && !w.hasAttribute('hidden') && w.dataset.minimized !== 'true'; })",
      { label: '2x2 4-split tiled 4 windows' }
    );

    const tile4 = await browser.evaluate(`(() => {
      const tb = document.getElementById('os-topbar').getBoundingClientRect();
      const rects = ['dev', 'designer', 'office', 'security'].map((id) => {
        const el = document.getElementById('window-' + id);
        const r = el.getBoundingClientRect();
        return {
          id,
          snap: el.dataset.snap,
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          width: r.width,
          height: r.height
        };
      });
      return { viewportW: window.innerWidth, taskbarTop: tb.top, rects };
    })()`);

    for (const r of tile4.rects) {
      assert.ok(r.top >= 0, `${r.id} top >= 0 (${r.top})`);
      assert.ok(r.left >= 0, `${r.id} left >= 0 (${r.left})`);
      assert.ok(r.right <= tile4.viewportW, `${r.id} right <= viewportW (${r.right} <= ${tile4.viewportW})`);
      assert.ok(r.bottom <= tile4.taskbarTop, `${r.id} bottom <= taskbarTop (${r.bottom} <= ${tile4.taskbarTop})`);
      assert.ok(r.width > 200 && r.height > 150, `${r.id} must have reasonable dimensions`);
    }
    for (let i = 0; i < tile4.rects.length; i++) {
      for (let j = i + 1; j < tile4.rects.length; j++) {
        const a = tile4.rects[i];
        const b = tile4.rects[j];
        const disjoint =
          a.right <= b.left + 1 ||
          b.right <= a.left + 1 ||
          a.bottom <= b.top + 1 ||
          b.bottom <= a.top + 1;
        assert.equal(disjoint, true, `4-split windows ${a.id} and ${b.id} must not overlap`);
      }
    }
    await assertShellInvariants(browser, 'after-4-split-snap');

    // 6. Taskbar, Start Menu & System Tray
    const tray = await browser.evaluate(`(() => ({
      privacyText: (document.getElementById('privacy-status-badge')?.textContent || '').trim(),
      aiText: (document.getElementById('active-provider-badge')?.textContent || '').trim(),
      clockText: (document.getElementById('taskbar-clock')?.textContent || '').trim()
    }))()`);
    assert.ok(tray.privacyText.includes('Zero Telemetry'), `Unexpected privacy badge: ${tray.privacyText}`);
    assert.ok(/vault lock/i.test(tray.privacyText), `Expected Vault Lock in tray badge: ${tray.privacyText}`);
    assert.ok(tray.aiText.startsWith('AI:'), `Unexpected AI tray badge: ${tray.aiText}`);
    assert.match(tray.clockText, /\d{1,2}:\d{2}/, `Expected live clock digits in #taskbar-clock, got: ${tray.clockText}`);

    // Open Start Menu, verify search focus + live filtering + Enter launch (Privacy Vault)
    await browser.evaluate("document.getElementById('btn-start-menu').click()");
    await browser.waitFor(
      "!document.getElementById('start-menu').hasAttribute('hidden') && document.getElementById('btn-start-menu').getAttribute('aria-expanded') === 'true' && document.activeElement?.id === 'start-menu-search'",
      { label: 'Start Menu opened and search focused' }
    );

    const pinnedCount = await browser.evaluate("document.querySelectorAll('#start-menu-pinned button').length");
    assert.ok(pinnedCount >= 9, `Expected >= 9 pinned items in Start Menu, got ${pinnedCount}`);

    await browser.insertText('vault');
    await browser.waitFor(
      `(() => {
        const visible = Array.from(document.querySelectorAll('#start-menu-pinned button')).filter(
          (b) => !b.hasAttribute('hidden') && getComputedStyle(b).display !== 'none'
        );
        return visible.length >= 1 && visible.some((b) => /vault/i.test(b.textContent || '')) && !visible.some((b) => /designer/i.test(b.textContent || ''));
      })()`,
      { label: 'Start Menu search filtered to Privacy Vault' }
    );

    await browser.dispatchKey('Enter');
    await browser.waitFor(
      "!document.getElementById('window-vault').hasAttribute('hidden') && document.getElementById('start-menu').hasAttribute('hidden')",
      { label: 'Enter in Start Menu search launched Privacy Vault and closed Start Menu' }
    );
    await browser.waitFor(
      "(document.getElementById('panel-vault')?.textContent || '').trim().length > 20",
      { label: 'Privacy Vault window content rendered' }
    );

    // Re-open Start Menu, test Desk Role switcher -> /api/multios/state & Power/Failover button
    await browser.evaluate("document.getElementById('btn-start-menu').click()");
    await browser.waitFor("!document.getElementById('start-menu').hasAttribute('hidden')", {
      label: 'Start Menu re-opened'
    });

    const roleCount = await browser.evaluate("document.querySelectorAll('#start-menu-desk-roles button').length");
    assert.equal(roleCount, 4, 'Start Menu must render 4 Desk Role buttons');

    await browser.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('#start-menu-desk-roles button'));
      const newDevBtn = btns.find(
        (b) => b.dataset.deskMode === 'new-dev' || b.dataset.role === 'new-dev' || /new[- ]?dev/i.test(b.textContent || '')
      );
      if (!newDevBtn) throw new Error('Missing new-dev desk role button');
      newDevBtn.click();
      return true;
    })()`);

    // Wait for PATCH /api/multios/state to complete
    await new Promise((r) => setTimeout(r, 150));
    const multiosState = await app.request('/api/multios/state');
    assert.equal(multiosState.status, 200);
    assert.equal(multiosState.json.deskMode, 'new-dev');

    // Power / Failover button triggers failover status
    await browser.evaluate("document.getElementById('start-failover-btn').click()");
    await browser.waitFor(
      "/continuity|ready|failover|snapshot/i.test(document.getElementById('start-power-status')?.textContent || '')",
      { label: 'Start Menu failover status updated' }
    );
    const failoverLatest = await app.request('/api/companion/failover/latest');
    assert.equal(failoverLatest.status, 200);
    assert.equal(failoverLatest.json.continuityReady, true);

    // Close Start Menu via Show Desktop button
    await browser.evaluate("document.getElementById('start-show-desktop-btn').click()");
    await browser.waitFor(
      "document.getElementById('start-menu').hasAttribute('hidden') && document.querySelectorAll('.os-window:not([hidden]):not([data-minimized=\"true\"])').length === 0",
      { label: 'Show Desktop minimized all windows and closed Start Menu' }
    );

    // Quick Settings flyout <-> #a11y-modal & Alt+H sync
    await browser.evaluate("document.getElementById('btn-quick-settings').click()");
    await browser.waitFor(
      "!document.getElementById('quick-settings-flyout').hasAttribute('hidden') && document.getElementById('btn-quick-settings').getAttribute('aria-expanded') === 'true'",
      { label: 'Quick Settings flyout opened' }
    );

    await browser.evaluate(`(() => {
      const sel = document.getElementById('qs-theme-select');
      sel.value = 'paper';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await browser.waitFor("document.documentElement.dataset.theme === 'paper'", {
      label: 'Quick Settings changed theme to paper'
    });

    await browser.dispatchKey('F1');
    await browser.waitFor("!document.getElementById('a11y-modal').hasAttribute('hidden')", {
      label: 'F1 opened #a11y-modal'
    });
    const a11yTheme = await browser.evaluate("document.getElementById('a11y-theme-select').value");
    assert.equal(a11yTheme, 'paper', 'Quick Settings theme change must sync to #a11y-modal');
    await browser.dispatchKey('Escape');
    await browser.waitFor("document.getElementById('a11y-modal').hasAttribute('hidden')", {
      label: 'Escape closed #a11y-modal'
    });

    // Alt+H updates Quick Settings select cleanly
    await browser.dispatchKey('h', { alt: true });
    await browser.waitFor("document.documentElement.dataset.theme === 'high-contrast'", {
      label: 'Alt+H enabled high-contrast'
    });
    await browser.evaluate("document.getElementById('btn-quick-settings').click()");
    await browser.waitFor("!document.getElementById('quick-settings-flyout').hasAttribute('hidden')", {
      label: 'Quick Settings re-opened'
    });
    const qsSyncedTheme = await browser.evaluate("document.getElementById('qs-theme-select').value");
    assert.equal(qsSyncedTheme, 'high-contrast', 'Alt+H must sync back to #qs-theme-select');

    // Restore slate theme and close Quick Settings
    await browser.evaluate(`(() => {
      const sel = document.getElementById('qs-theme-select');
      sel.value = 'slate';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('btn-quick-settings').click();
    })()`);
    await browser.waitFor(
      "document.documentElement.dataset.theme === 'slate' && document.getElementById('quick-settings-flyout').hasAttribute('hidden')",
      { label: 'restored slate theme and closed Quick Settings' }
    );
    await assertShellInvariants(browser, 'after-start-menu-and-quick-settings');

    // 7. Switchable Hacker Mode + Alt+H high-contrast precedence
    const win11Presentation = await browser.evaluate(`(() => {
      const main = document.getElementById('main-content');
      return {
        mode: document.documentElement.dataset.workspaceMode,
        bg: getComputedStyle(main).backgroundImage
      };
    })()`);
    assert.equal(win11Presentation.mode, 'win11');

    await browser.evaluate("document.querySelector('[data-testid=\"mode-switcher\"]').click()");
    await browser.waitFor("document.documentElement.dataset.workspaceMode === 'hacker'", {
      label: 'mode switcher toggled to hacker mode'
    });

    const hackerPresentation = await browser.evaluate(`(() => {
      const main = document.getElementById('main-content');
      return {
        mode: document.documentElement.dataset.workspaceMode,
        bg: getComputedStyle(main).backgroundImage,
        btnText: (document.querySelector('[data-testid="mode-switcher"]')?.textContent || '').trim()
      };
    })()`);
    assert.equal(hackerPresentation.mode, 'hacker');
    assert.notEqual(
      hackerPresentation.bg,
      win11Presentation.bg,
      'Hacker Mode must apply distinct presentation on desktop canvas'
    );

    // Windows, taskbar, Start Menu, and apps remain functional in Hacker Mode
    await launchIconByDblClick(browser, 'multios');
    await browser.waitFor("document.querySelectorAll('#multios-split-grid .multios-pane').length === 2", {
      label: 'Start Menu new-dev role synced 2-split layout into Multi-OS inside Hacker Mode'
    });
    await browser.evaluate(`(() => {
      const sel = document.getElementById('multios-layout-select');
      sel.value = '4-split';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await browser.waitFor("document.querySelectorAll('#multios-split-grid .multios-pane').length === 4", {
      label: '4-Split Multi-OS panes functional inside Hacker Mode'
    });

    await browser.evaluate("document.getElementById('btn-start-menu').click()");
    await browser.waitFor("!document.getElementById('start-menu').hasAttribute('hidden')", {
      label: 'Start Menu opens cleanly in Hacker Mode'
    });
    await browser.dispatchKey('Escape');
    await browser.waitFor("document.getElementById('start-menu').hasAttribute('hidden')", {
      label: 'Escape closes Start Menu in Hacker Mode'
    });

    // Alt+H high-contrast overrides Hacker Mode tokens while preserving data-workspace-mode="hacker"
    await browser.dispatchKey('h', { alt: true });
    await browser.waitFor(
      "document.documentElement.dataset.theme === 'high-contrast' && document.documentElement.dataset.workspaceMode === 'hacker'",
      { label: 'Alt+H high-contrast active alongside hacker mode' }
    );
    const hcSurface = await browser.evaluate(`(() => {
      const tb = document.getElementById('os-topbar');
      const cs = getComputedStyle(tb);
      const rootCs = getComputedStyle(document.documentElement);
      return JSON.stringify({
        bg: cs.backgroundColor,
        borderTop: cs.borderTopColor,
        color: cs.color,
        varSurface: rootCs.getPropertyValue('--bg-surface').trim(),
        varBorder: rootCs.getPropertyValue('--border-hairline').trim()
      });
    })()`);
    await browser.dispatchKey('h', { alt: true });
    await browser.waitFor(
      "document.documentElement.dataset.theme !== 'high-contrast' && document.documentElement.dataset.workspaceMode === 'hacker'",
      { label: 'Alt+H toggled off returning to hacker mode styling' }
    );
    const hackerSurface = await browser.evaluate(`(() => {
      const tb = document.getElementById('os-topbar');
      const cs = getComputedStyle(tb);
      const rootCs = getComputedStyle(document.documentElement);
      return JSON.stringify({
        bg: cs.backgroundColor,
        borderTop: cs.borderTopColor,
        color: cs.color,
        varSurface: rootCs.getPropertyValue('--bg-surface').trim(),
        varBorder: rootCs.getPropertyValue('--border-hairline').trim()
      });
    })()`);
    assert.notEqual(hcSurface, hackerSurface, 'Alt+H high-contrast must override Hacker Mode surface tokens');

    // Switch back from Hacker Mode to Win11 Mode
    await browser.evaluate("document.querySelector('[data-testid=\"mode-switcher\"]').click()");
    await browser.waitFor("document.documentElement.dataset.workspaceMode === 'win11'", {
      label: 'mode switcher toggled back to win11'
    });

    await assertShellInvariants(browser, 'end-of-test-2');
    assertCleanDiagnostics(browser, app.url);
  } finally {
    await browser.close();
    await app.cleanup();
  }
});

test('08-desktop-shell-and-hacker-mode: regression — taskbar focus/minimize toggle, 1024x768 non-overflow & priority Escape', async () => {
  const browserExe = findBrowserExecutable();
  assert.ok(browserExe, 'Chrome or Edge must be installed for mandatory headless CDP E2E test');

  const app = await createTestApp();
  const browser = await launchHeadlessBrowser();

  try {
    await browser.navigate(app.url);
    await browser.waitFor(
      "document.readyState === 'complete' && document.querySelectorAll('#desktop-icons-grid .desktop-icon').length >= 9 && document.getElementById('privacy-status-badge')?.textContent?.includes('Zero Telemetry')",
      { label: 'desktop shell ready for regression checks' }
    );

    // 1. Taskbar focus indicator & click-to-minimize toggle
    await launchIconByDblClick(browser, 'dev');
    await browser.waitFor(
      "document.getElementById('window-dev').dataset.focused === 'true' && document.querySelector('#taskbar-windows .taskbar-window-btn[data-window-id=\"dev\"]')?.getAttribute('aria-pressed') === 'true'",
      { label: 'taskbar button shows aria-pressed=true for focused dev window' }
    );

    // Click focused taskbar button -> minimizes window and updates aria-pressed="false"
    await browser.evaluate("document.querySelector('#taskbar-windows .taskbar-window-btn[data-window-id=\"dev\"]').click()");
    await browser.waitFor(
      "document.getElementById('window-dev').dataset.minimized === 'true' && document.querySelector('#taskbar-windows .taskbar-window-btn[data-window-id=\"dev\"]')?.getAttribute('aria-pressed') === 'false'",
      { label: 'clicking focused taskbar button minimizes dev window' }
    );

    // Click minimized taskbar button -> restores & re-focuses dev window (aria-pressed="true")
    await browser.evaluate("document.querySelector('#taskbar-windows .taskbar-window-btn[data-window-id=\"dev\"]').click()");
    await browser.waitFor(
      "document.getElementById('window-dev').dataset.minimized === 'false' && document.getElementById('window-dev').dataset.focused === 'true' && document.querySelector('#taskbar-windows .taskbar-window-btn[data-window-id=\"dev\"]')?.getAttribute('aria-pressed') === 'true'",
      { label: 'clicking minimized taskbar button restores and re-focuses dev window' }
    );

    // 2. Priority Escape dismissal: #desktop-context-menu closes first, then #snap-layout-flyout
    await browser.evaluate("document.querySelector('#window-dev [data-win-action=\"snap\"]').click()");
    await browser.waitFor("!document.getElementById('snap-layout-flyout').hasAttribute('hidden')", {
      label: 'snap-layout-flyout opened'
    });

    await browser.evaluate(`(() => {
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
      return true;
    })()`);
    await browser.waitFor(
      "!document.getElementById('desktop-context-menu').hasAttribute('hidden') && !document.getElementById('snap-layout-flyout').hasAttribute('hidden')",
      { label: 'both desktop-context-menu and snap-layout-flyout open simultaneously' }
    );

    await browser.dispatchKey('Escape');
    await browser.waitFor(
      "document.getElementById('desktop-context-menu').hasAttribute('hidden') && !document.getElementById('snap-layout-flyout').hasAttribute('hidden')",
      { label: 'first Escape closes desktop-context-menu while snap-layout-flyout stays open' }
    );

    await browser.dispatchKey('Escape');
    await browser.waitFor("document.getElementById('snap-layout-flyout').hasAttribute('hidden')", {
      label: 'second Escape closes snap-layout-flyout'
    });

    // 3. Narrow 1024x768 taskbar non-overflow with multiple windows open
    await launchIconByDblClick(browser, 'designer');
    await launchIconByDblClick(browser, 'office');
    await launchIconByDblClick(browser, 'security');

    await browser.setViewport(1024, 768);
    await browser.waitFor("window.innerWidth === 1024 && window.innerHeight === 768", {
      label: 'viewport resized to 1024x768'
    });

    const narrowMetrics = await browser.evaluate(`(() => {
      const topbar = document.getElementById('os-topbar');
      const winList = document.getElementById('taskbar-windows');
      const clock = document.getElementById('taskbar-clock');
      return {
        topbarScrollWidth: topbar.scrollWidth,
        windowsWidth: winList.getBoundingClientRect().width,
        clockRight: clock.getBoundingClientRect().right,
        openBtnCount: winList.querySelectorAll('.taskbar-window-btn').length
      };
    })()`);

    assert.equal(narrowMetrics.openBtnCount, 4);
    assert.ok(
      narrowMetrics.topbarScrollWidth <= 1024,
      `Expected #os-topbar.scrollWidth <= 1024, got ${narrowMetrics.topbarScrollWidth}`
    );
    assert.ok(
      narrowMetrics.windowsWidth >= 180,
      `Expected #taskbar-windows width >= 180, got ${narrowMetrics.windowsWidth}`
    );
    assert.ok(
      narrowMetrics.clockRight <= 1024,
      `Expected #taskbar-clock right <= 1024, got ${narrowMetrics.clockRight}`
    );

    await browser.clearViewport();
    await assertShellInvariants(browser, 'end-of-test-3');
    assertCleanDiagnostics(browser, app.url);
  } finally {
    await browser.close();
    await app.cleanup();
  }
});
