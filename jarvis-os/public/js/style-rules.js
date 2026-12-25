// Jarvis OS — CSP-Safe Dynamic CSSStyleSheet Rule Manager (Zero inline style attributes)

export function createDynamicStyleManager(sheetId = 'jarvis-dynamic-shell') {
  const rules = new Map();
  let sheet = null;

  function ensureSheet() {
    if (sheet) return sheet;
    if (typeof document === 'undefined' || typeof CSSStyleSheet === 'undefined') {
      return null;
    }
    sheet = new CSSStyleSheet();
    try {
      const existing = Array.isArray(document.adoptedStyleSheets)
        ? document.adoptedStyleSheets
        : Array.from(document.adoptedStyleSheets || []);
      document.adoptedStyleSheets = [...existing, sheet];
    } catch {
      // Fallback noop if adoptedStyleSheets is unavailable in a non-DOM environment
    }
    return sheet;
  }

  function flush() {
    const targetSheet = ensureSheet();
    if (!targetSheet) return;
    const chunks = [];
    for (const [selector, cssBody] of rules.entries()) {
      const body = String(cssBody || '').trim();
      if (!selector || !body) continue;
      chunks.push(`${selector} { ${body} }`);
    }
    targetSheet.replaceSync(chunks.join('\n'));
  }

  function setRule(selector, cssBody) {
    const key = String(selector || '').trim();
    const body = String(cssBody || '').trim();
    if (!key) return;
    if (!body) {
      rules.delete(key);
    } else {
      rules.set(key, body);
    }
    flush();
  }

  function deleteRule(selector) {
    const key = String(selector || '').trim();
    if (!key || !rules.has(key)) return;
    rules.delete(key);
    flush();
  }

  function setRules(entries) {
    if (!entries) return;
    const list = entries instanceof Map ? entries.entries() : Array.isArray(entries) ? entries : Object.entries(entries);
    for (const [selector, cssBody] of list) {
      const key = String(selector || '').trim();
      const body = String(cssBody || '').trim();
      if (!key) continue;
      if (!body) {
        rules.delete(key);
      } else {
        rules.set(key, body);
      }
    }
    flush();
  }

  function clear() {
    if (rules.size === 0) return;
    rules.clear();
    flush();
  }

  return {
    sheetId,
    setRule,
    deleteRule,
    setRules,
    clear
  };
}

export const sharedStyleManager = createDynamicStyleManager('jarvis-dynamic-shell');
