import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from './helpers/test-env.mjs';
import { findBrowserExecutable, launchHeadlessBrowser } from './helpers/cdp.mjs';

test('05-ui-a11y-shortcuts-e2e: headless Chrome/Edge CDP end-to-end verification', async (t) => {
  const browserExe = findBrowserExecutable();
  assert.ok(browserExe, 'Chrome or Edge must be installed for mandatory headless CDP E2E test');

  const app = await createTestApp();
  const browser = await launchHeadlessBrowser();

  try {
    await browser.navigate(app.url);
    await browser.waitFor("document.readyState === 'complete' && Boolean(document.getElementById('tab-dev'))", {
      label: 'Jarvis OS shell ready'
    });

    // Give initial async bootstrap fetches a moment to settle
    await browser.waitFor(
      "document.getElementById('privacy-status-badge')?.textContent?.includes('Zero Telemetry')",
      { label: 'initial status badges' }
    );

    // 1. Semantic landmarks, ARIA roles, zero tacky AI markers, zero console/CSP errors, zero external CDNs
    const structure = await browser.evaluate(`(() => {
      const banner = document.querySelector('header[role="banner"]#os-topbar');
      const nav = document.querySelector('nav[role="navigation"]');
      const tablist = document.querySelector('[role="tablist"]');
      const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
      const main = document.querySelector('main[role="main"]#main-content');
      const panels = Array.from(document.querySelectorAll('[role="tabpanel"]'));
      const aside = document.querySelector('aside[role="complementary"]#execution-drawer');
      const polite = document.getElementById('sr-announcer-polite')?.getAttribute('aria-live');
      const assertive = document.getElementById('sr-announcer-assertive')?.getAttribute('aria-live');
      const bodyText = document.body.innerText;
      const hasSparkle = /\\u2728|\\u{1F916}|\\u{1F52E}/u.test(bodyText);
      const inlineStyled = document.querySelectorAll('[style]').length;
      return {
        hasBanner: Boolean(banner),
        hasNav: Boolean(nav),
        hasTablist: Boolean(tablist),
        tabCount: tabs.length,
        hasMain: Boolean(main),
        panelCount: panels.length,
        hasAside: Boolean(aside),
        polite,
        assertive,
        hasSparkle,
        inlineStyled
      };
    })()`);

    assert.equal(structure.hasBanner, true);
    assert.equal(structure.hasNav, true);
    assert.equal(structure.hasTablist, true);
    assert.equal(structure.tabCount, 7);
    assert.equal(structure.hasMain, true);
    assert.equal(structure.panelCount, 7);
    assert.equal(structure.hasAside, true);
    assert.equal(structure.polite, 'polite');
    assert.equal(structure.assertive, 'assertive');
    assert.equal(structure.hasSparkle, false);
    assert.equal(structure.inlineStyled, 0, 'Strict CSP: zero inline style attributes');

    // 2. Ctrl+K opens Command Palette, typing & pressing Enter runs backend automation and updates #automation-steps-list
    await browser.dispatchKey('k', { ctrl: true });
    await browser.waitFor(
      "!document.getElementById('command-palette-modal').hasAttribute('hidden') && document.activeElement?.id === 'command-input'",
      { label: 'command palette open and focused' }
    );

    await browser.insertText('create executive brief and budget sheet');
    await browser.dispatchKey('Enter');

    await browser.waitFor(
      "document.getElementById('automation-run-status')?.textContent === 'completed' && document.getElementById('tab-office')?.getAttribute('aria-selected') === 'true'",
      { timeoutMs: 10000, label: 'command palette automation completion & Office navigation' }
    );

    const stepItemsCount = await browser.evaluate(
      "document.querySelectorAll('#automation-steps-list .timeline-item').length"
    );
    assert.ok(stepItemsCount >= 4, `Expected >= 4 timeline items, got ${stepItemsCount}`);

    // 3. Windows shortcuts: Alt+1..6 & Alt+ArrowRight
    await browser.dispatchKey('1', { alt: true });
    await browser.waitFor("document.getElementById('tab-dev')?.getAttribute('aria-selected') === 'true'", {
      label: 'Alt+1 switches to Dev'
    });

    await browser.dispatchKey('ArrowRight', { alt: true });
    await browser.waitFor(
      "document.getElementById('tab-designer')?.getAttribute('aria-selected') === 'true' && document.querySelectorAll('#designer-artboard-select option').length >= 1",
      { label: 'Alt+ArrowRight cycles to Designer and loads artboard' }
    );

    // 4. Ctrl+S saves active workspace (Designer) cleanly and records a11y announcement
    await browser.dispatchKey('s', { ctrl: true });
    await browser.waitFor(
      "Array.from(document.querySelectorAll('#a11y-announcement-log li')).some(li => /saved|artboard/i.test(li.textContent || ''))",
      { label: 'Ctrl+S save announcement' }
    );

    // 5. F1 opens Accessibility modal, Escape closes and restores focus
    await browser.evaluate("document.getElementById('btn-a11y-panel').focus()");
    await browser.dispatchKey('F1');
    await browser.waitFor("!document.getElementById('a11y-modal').hasAttribute('hidden')", {
      label: 'F1 opens accessibility modal'
    });

    await browser.dispatchKey('Escape');
    await browser.waitFor(
      "document.getElementById('a11y-modal').hasAttribute('hidden') && document.activeElement?.id === 'btn-a11y-panel'",
      { label: 'Escape closes accessibility modal and restores focus' }
    );

    // 6. Alt+H toggles high-contrast theme immediately
    await browser.dispatchKey('h', { alt: true });
    await browser.waitFor("document.documentElement.dataset.theme === 'high-contrast'", {
      label: 'Alt+H high-contrast toggle'
    });

    // 7. Accessibility settings (high-contrast, fontScale 1.25, reducedMotion true) update DOM & persist across reload
    await browser.dispatchKey('F1');
    await browser.waitFor("!document.getElementById('a11y-modal').hasAttribute('hidden')", {
      label: 'F1 re-opens accessibility modal'
    });
    await browser.evaluate(`(() => {
      const scale = document.getElementById('a11y-font-scale-select');
      scale.value = '1.25';
      scale.dispatchEvent(new Event('change', { bubbles: true }));
      const rm = document.getElementById('a11y-reduced-motion-toggle');
      rm.checked = true;
      rm.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);

    await browser.waitFor(
      "document.documentElement.dataset.fontScale === '1.25' && document.documentElement.dataset.reducedMotion === 'true'",
      { label: 'a11y DOM attributes updated' }
    );

    const computedFontPx = await browser.evaluate(
      "parseFloat(getComputedStyle(document.documentElement).fontSize)"
    );
    assert.ok(computedFontPx >= 19.5, `Expected scaled root font-size (~20px), got ${computedFontPx}`);

    // Wait briefly for PATCH /api/system/accessibility to finish before reload
    await new Promise((r) => setTimeout(r, 150));
    await browser.reload();
    await browser.waitFor(
      "document.documentElement.dataset.theme === 'high-contrast' && document.documentElement.dataset.fontScale === '1.25' && document.documentElement.dataset.reducedMotion === 'true'",
      { label: 'a11y persistence after reload' }
    );

    // 8. Verify #panel-ai UI flow (Alt+5 -> provider cards -> Route Prompt)
    await browser.dispatchKey('5', { alt: true });
    await browser.waitFor(
      "!document.getElementById('panel-ai').hasAttribute('hidden') && document.querySelectorAll('#ai-provider-list [data-provider-id]').length >= 5",
      { label: 'AI panel providers rendered' }
    );
    await browser.evaluate("document.getElementById('ai-route-run-btn').click()");
    await browser.waitFor(
      "document.getElementById('ai-route-result')?.textContent?.includes('local-jarvis-core')",
      { label: 'AI router UI result' }
    );

    // 9. Verify #panel-system UI flow (Alt+6 -> OS solutions text -> launch app-echo-diag -> verify #ext-app-run-output)
    await browser.dispatchKey('6', { alt: true });
    await browser.waitFor(
      "!document.getElementById('panel-system').hasAttribute('hidden') && Boolean(document.querySelector('[data-testid=\"launch-app-app-echo-diag\"]')) && (document.getElementById('sys-os-solutions')?.textContent?.length || 0) > 40",
      { label: 'System panel, OS solutions & launch-app-app-echo-diag button' }
    );
    const osSolutionsText = await browser.evaluate("document.getElementById('sys-os-solutions')?.textContent || ''");
    assert.ok(!osSolutionsText.includes('[object Object]'), `Unexpected [object Object] in #sys-os-solutions: ${osSolutionsText}`);
    assert.match(osSolutionsText, /Zero-bloat runtime|Direct-process sandbox/i);

    await browser.evaluate("document.querySelector('[data-testid=\"launch-app-app-echo-diag\"]').click()");
    await browser.waitFor(
      "document.getElementById('ext-app-run-output')?.textContent?.includes('JARVIS_EXT_OK') && document.getElementById('ext-app-run-output')?.textContent?.includes('exited')",
      { timeoutMs: 10000, label: 'external app echo diag output' }
    );

    // 10. Regression: Ctrl+Shift+P, Alt+A, Alt+ArrowLeft, and Designer hero-split Ctrl+Enter SVG text labels
    await browser.dispatchKey('p', { ctrl: true, shift: true });
    await browser.waitFor("!document.getElementById('command-palette-modal').hasAttribute('hidden')", {
      label: 'Ctrl+Shift+P opens command palette'
    });
    await browser.dispatchKey('Escape');
    await browser.waitFor("document.getElementById('command-palette-modal').hasAttribute('hidden')", {
      label: 'Escape closes command palette'
    });

    await browser.dispatchKey('a', { alt: true });
    await browser.waitFor("!document.getElementById('a11y-modal').hasAttribute('hidden')", {
      label: 'Alt+A opens accessibility modal'
    });
    await browser.dispatchKey('Escape');
    await browser.waitFor("document.getElementById('a11y-modal').hasAttribute('hidden')", {
      label: 'Escape closes accessibility modal'
    });

    await browser.dispatchKey('2', { alt: true });
    await browser.waitFor("document.getElementById('tab-designer')?.getAttribute('aria-selected') === 'true'", {
      label: 'Alt+2 switches to Designer'
    });
    await browser.dispatchKey('ArrowLeft', { alt: true });
    await browser.waitFor("document.getElementById('tab-dev')?.getAttribute('aria-selected') === 'true'", {
      label: 'Alt+ArrowLeft switches back to Dev'
    });
    await browser.dispatchKey('ArrowRight', { alt: true });
    await browser.waitFor(
      "document.getElementById('tab-designer')?.getAttribute('aria-selected') === 'true' && document.querySelectorAll('#designer-artboard-select option').length >= 1",
      { label: 'Alt+ArrowRight returns to Designer' }
    );

    await browser.evaluate(`(() => {
      const sel = document.getElementById('designer-preset-select');
      sel.value = 'hero-split';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await browser.dispatchKey('Enter', { ctrl: true });
    await browser.waitFor(
      "Array.from(document.querySelectorAll('#designer-svg-stage svg text')).filter(t => (t.textContent || '').trim().length > 0).length >= 2",
      { label: 'Designer hero-split Ctrl+Enter renders non-empty SVG text labels' }
    );

    // 11. Verify zero console errors, zero page exceptions, zero CSP errors, zero external CDN requests
    const diag = browser.getDiagnostics();
    assert.deepEqual(diag.consoleErrors, [], `Console errors: ${diag.consoleErrors.join('; ')}`);
    assert.deepEqual(diag.pageExceptions, [], `Page exceptions: ${diag.pageExceptions.join('; ')}`);
    assert.deepEqual(diag.cspOrLogErrors, [], `CSP/Log errors: ${diag.cspOrLogErrors.join('; ')}`);

    const externalRequests = diag.networkRequests.filter((r) => {
      return !r.url.startsWith(app.url) && !r.url.startsWith('data:') && !r.url.startsWith('blob:') && r.url !== 'about:blank';
    });
    assert.deepEqual(
      externalRequests,
      [],
      `Expected zero external CDN/network requests, got: ${JSON.stringify(externalRequests)}`
    );
  } finally {
    await browser.close();
    await app.cleanup();
  }
});
