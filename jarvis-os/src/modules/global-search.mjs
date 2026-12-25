import fs from 'node:fs';
import path from 'node:path';

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

const SENSITIVE_PATH_RE = /(^|[\\/])(personal[-_\s]?vault|private|secrets?|\.env(\.[^\\/]+)?|id_rsa|id_ed25519)([\\/]|$)|\.(pem|key|pfx|p12)$/i;

function isSensitiveEntry(target = '', payload = '', permissionVault = null) {
  if (SENSITIVE_PATH_RE.test(String(target || ''))) {
    return true;
  }
  if (permissionVault && typeof permissionVault.classifySensitivity === 'function') {
    const check = permissionVault.classifySensitivity({ target: String(target || ''), payload: String(payload || '') });
    if (check?.blocked) return true;
  }
  return false;
}

function tableExists(db, tableName) {
  if (!db) return false;
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row);
}

// ---------- Safe Recursive-Descent Math Parser ----------

const CONSTANTS = Object.freeze({
  pi: Math.PI,
  e: Math.E
});

const FUNCTIONS = Object.freeze({
  sqrt: {
    arity: 1,
    fn: (x) => {
      if (x < 0) throw makeHttpError(400, 'VALIDATION_ERROR', 'sqrt domain error: negative input');
      return Math.sqrt(x);
    }
  },
  abs: { arity: 1, fn: (x) => Math.abs(x) },
  round: { arity: 1, fn: (x) => Math.round(x) },
  min: { arity: -1, fn: (...args) => Math.min(...args) },
  max: { arity: -1, fn: (...args) => Math.max(...args) }
});

function tokenizeMath(input) {
  const tokens = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (/[0-9.]/.test(ch)) {
      const start = i;
      let hasDot = false;
      let hasDigit = false;
      while (i < input.length && /[0-9.]/.test(input[i])) {
        if (input[i] === '.') {
          if (hasDot) throw makeHttpError(400, 'VALIDATION_ERROR', 'Malformed number literal');
          hasDot = true;
        } else {
          hasDigit = true;
        }
        i += 1;
      }
      if (!hasDigit) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Malformed number literal');
      }
      // Scientific notation e.g. 1e5, 1.2e-3
      if (i < input.length && (input[i] === 'e' || input[i] === 'E')) {
        const next = input[i + 1];
        const afterNext = input[i + 2];
        if (/[0-9]/.test(next || '') || ((next === '+' || next === '-') && /[0-9]/.test(afterNext || ''))) {
          i += 1;
          if (input[i] === '+' || input[i] === '-') i += 1;
          while (i < input.length && /[0-9]/.test(input[i])) i += 1;
        }
      }
      const num = Number(input.slice(start, i));
      if (!Number.isFinite(num)) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Number literal out of finite range');
      }
      tokens.push({ type: 'num', value: num });
      continue;
    }

    if (/[a-zA-Z_]/.test(ch)) {
      const start = i;
      while (i < input.length && /[a-zA-Z0-9_]/.test(input[i])) i += 1;
      const ident = input.slice(start, i).toLowerCase();
      tokens.push({ type: 'ident', value: ident });
      continue;
    }

    if ('+-*/^%(),'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }

    throw makeHttpError(400, 'VALIDATION_ERROR', `Unsupported character in expression: "${ch}"`);
  }
  return tokens;
}

function roundClean(num) {
  if (!Number.isFinite(num)) {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Expression result is not finite');
  }
  if (Object.is(num, -0)) return 0;
  const rounded = Number(num.toPrecision(12));
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function evaluateMathExpression(rawExpression) {
  if (typeof rawExpression !== 'string') {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Expression must be a string');
  }
  const trimmed = rawExpression.trim();
  if (!trimmed || trimmed.length > 500) {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Expression must be between 1 and 500 characters');
  }

  const tokens = tokenizeMath(trimmed);
  if (tokens.length === 0) {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Expression is empty');
  }

  let pos = 0;
  let depth = 0;
  const MAX_DEPTH = 64;

  function peek() {
    return tokens[pos] || null;
  }

  function consume() {
    return tokens[pos++] || null;
  }

  function enterDepth() {
    depth += 1;
    if (depth > MAX_DEPTH) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Expression nesting exceeds safe depth');
    }
  }

  function exitDepth() {
    depth -= 1;
  }

  function parseExpr() {
    enterDepth();
    try {
      let left = parseTerm();
      while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
        const op = consume().value;
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    } finally {
      exitDepth();
    }
  }

  function parseTerm() {
    let left = parseUnary();
    while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
      const op = consume().value;
      const right = parseUnary();
      if (op === '*') {
        left *= right;
      } else if (op === '/') {
        if (right === 0) throw makeHttpError(400, 'VALIDATION_ERROR', 'Division by zero');
        left /= right;
      } else {
        if (right === 0) throw makeHttpError(400, 'VALIDATION_ERROR', 'Modulo by zero');
        left %= right;
      }
    }
    return left;
  }

  function parseUnary() {
    if (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const val = parseUnary();
      return op === '-' ? -val : val;
    }
    return parsePower();
  }

  function parsePower() {
    const base = parsePrimary();
    if (peek()?.type === 'op' && peek().value === '^') {
      consume();
      const exp = parseUnary();
      const res = Math.pow(base, exp);
      if (!Number.isFinite(res)) {
        throw makeHttpError(400, 'VALIDATION_ERROR', 'Exponentiation resulted in non-finite value');
      }
      return res;
    }
    return base;
  }

  function parsePrimary() {
    const tok = peek();
    if (!tok) {
      throw makeHttpError(400, 'VALIDATION_ERROR', 'Unexpected end of expression');
    }

    if (tok.type === 'num') {
      consume();
      return tok.value;
    }

    if (tok.type === 'ident') {
      consume();
      const name = tok.value;
      if (peek()?.type === 'op' && peek().value === '(') {
        const fnSpec = FUNCTIONS[name];
        if (!fnSpec) {
          throw makeHttpError(400, 'VALIDATION_ERROR', `Unknown function: ${name}`);
        }
        consume(); // '('
        const args = [];
        if (!(peek()?.type === 'op' && peek().value === ')')) {
          args.push(parseExpr());
          while (peek()?.type === 'op' && peek().value === ',') {
            consume();
            args.push(parseExpr());
          }
        }
        if (!(peek()?.type === 'op' && peek().value === ')')) {
          throw makeHttpError(400, 'VALIDATION_ERROR', `Expected ')' after arguments to ${name}`);
        }
        consume(); // ')'
        if (fnSpec.arity === -1) {
          if (args.length === 0) {
            throw makeHttpError(400, 'VALIDATION_ERROR', `${name} requires at least 1 argument`);
          }
        } else if (args.length !== fnSpec.arity) {
          throw makeHttpError(400, 'VALIDATION_ERROR', `${name} expects ${fnSpec.arity} argument(s)`);
        }
        return fnSpec.fn(...args);
      }

      if (Object.prototype.hasOwnProperty.call(CONSTANTS, name)) {
        return CONSTANTS[name];
      }
      throw makeHttpError(400, 'VALIDATION_ERROR', `Unknown identifier: ${name}`);
    }

    if (tok.type === 'op' && tok.value === '(') {
      consume();
      const val = parseExpr();
      if (!(peek()?.type === 'op' && peek().value === ')')) {
        throw makeHttpError(400, 'VALIDATION_ERROR', "Expected closing ')'");
      }
      consume();
      return val;
    }

    throw makeHttpError(400, 'VALIDATION_ERROR', `Unexpected token: ${tok.value}`);
  }

  const value = parseExpr();
  if (pos < tokens.length) {
    throw makeHttpError(400, 'VALIDATION_ERROR', `Unexpected trailing token: ${tokens[pos].value}`);
  }

  return roundClean(value);
}

// ---------- Unit Converter ----------

const UNIT_ALIASES = Object.freeze({
  // Length
  mm: 'mm', millimeter: 'mm', millimeters: 'mm',
  cm: 'cm', centimeter: 'cm', centimeters: 'cm',
  m: 'm', meter: 'm', meters: 'm',
  km: 'km', kilometer: 'km', kilometers: 'km',
  in: 'in', inch: 'in', inches: 'in',
  ft: 'ft', foot: 'ft', feet: 'ft',
  yd: 'yd', yard: 'yd', yards: 'yd',
  mi: 'mi', mile: 'mi', miles: 'mi',
  // Weight
  mg: 'mg', milligram: 'mg', milligrams: 'mg',
  g: 'g', gram: 'g', grams: 'g',
  kg: 'kg', kilogram: 'kg', kilograms: 'kg',
  lb: 'lb', lbs: 'lb', pound: 'lb', pounds: 'lb',
  oz: 'oz', ounce: 'oz', ounces: 'oz',
  // Temperature
  c: 'c', celsius: 'c', '°c': 'c',
  f: 'f', fahrenheit: 'f', '°f': 'f',
  k: 'k', kelvin: 'k',
  // Data
  b: 'b', byte: 'b', bytes: 'b',
  kb: 'kb', kilobyte: 'kb', kilobytes: 'kb',
  mb: 'mb', megabyte: 'mb', megabytes: 'mb',
  gb: 'gb', gigabyte: 'gb', gigabytes: 'gb',
  tb: 'tb', terabyte: 'tb', terabytes: 'tb',
  // Time
  ms: 'ms', millisecond: 'ms', milliseconds: 'ms',
  s: 's', sec: 's', secs: 's', second: 's', seconds: 's',
  min: 'min', mins: 'min', minute: 'min', minutes: 'min',
  h: 'h', hr: 'h', hrs: 'h', hour: 'h', hours: 'h',
  d: 'd', day: 'd', days: 'd',
  // Offline Reference Currency
  usd: 'usd', eur: 'eur', inr: 'inr', gbp: 'gbp', jpy: 'jpy'
});

const LINEAR_CATEGORIES = Object.freeze({
  length: {
    units: {
      mm: 0.001,
      cm: 0.01,
      m: 1,
      km: 1000,
      in: 0.0254,
      ft: 0.3048,
      yd: 0.9144,
      mi: 1609.344
    },
    note: null
  },
  weight: {
    units: {
      mg: 0.001,
      g: 1,
      kg: 1000,
      lb: 453.59237,
      oz: 28.349523125
    },
    note: null
  },
  data: {
    units: {
      b: 1,
      kb: 1024,
      mb: 1024 ** 2,
      gb: 1024 ** 3,
      tb: 1024 ** 4
    },
    note: 'Binary 1024-based data units'
  },
  time: {
    units: {
      ms: 0.001,
      s: 1,
      min: 60,
      h: 3600,
      d: 86400
    },
    note: null
  },
  currency: {
    // Offline reference rates relative to 1 USD (static, never live-fetched)
    units: {
      usd: 1,
      eur: 1 / 0.92,
      inr: 1 / 84.5,
      gbp: 1 / 0.79,
      jpy: 1 / 153.0
    },
    note: 'Offline reference currency rates (static, not live FX)'
  }
});

function convertTemperature(value, from, to) {
  let celsius;
  if (from === 'c') celsius = value;
  else if (from === 'f') celsius = (value - 32) * (5 / 9);
  else if (from === 'k') celsius = value - 273.15;
  else return null;

  if (to === 'c') return celsius;
  if (to === 'f') return celsius * (9 / 5) + 32;
  if (to === 'k') return celsius + 273.15;
  return null;
}

export function tryEvaluateUnitConversion(rawExpression) {
  if (typeof rawExpression !== 'string') return null;
  const trimmed = rawExpression.trim();
  const match = trimmed.match(
    /^([+-]?(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-zA-Z°]+)\s+(?:to|in|as|->)\s+([a-zA-Z°]+)$/i
  );
  if (!match) return null;

  const numValue = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(numValue)) return null;

  const fromUnit = UNIT_ALIASES[match[2].toLowerCase()];
  const toUnit = UNIT_ALIASES[match[3].toLowerCase()];
  if (!fromUnit || !toUnit) {
    throw makeHttpError(400, 'VALIDATION_ERROR', `Unsupported unit conversion: "${match[2]}" to "${match[3]}"`);
  }

  // Temperature
  if (['c', 'f', 'k'].includes(fromUnit) || ['c', 'f', 'k'].includes(toUnit)) {
    if (!['c', 'f', 'k'].includes(fromUnit) || !['c', 'f', 'k'].includes(toUnit)) {
      throw makeHttpError(400, 'VALIDATION_ERROR', `Incompatible units: ${fromUnit} and ${toUnit}`);
    }
    const output = roundClean(convertTemperature(numValue, fromUnit, toUnit));
    return {
      ok: true,
      kind: 'unit',
      input: trimmed,
      output,
      unit: toUnit.toUpperCase(),
      note: 'Temperature conversion'
    };
  }

  for (const [category, spec] of Object.entries(LINEAR_CATEGORIES)) {
    if (Object.prototype.hasOwnProperty.call(spec.units, fromUnit)) {
      if (!Object.prototype.hasOwnProperty.call(spec.units, toUnit)) {
        throw makeHttpError(400, 'VALIDATION_ERROR', `Incompatible units: ${fromUnit} (${category}) and ${toUnit}`);
      }
      const baseValue = numValue * spec.units[fromUnit];
      const converted = baseValue / spec.units[toUnit];
      const output = roundClean(converted);
      return {
        ok: true,
        kind: 'unit',
        input: trimmed,
        output,
        unit: category === 'currency' ? toUnit.toUpperCase() : toUnit,
        ...(spec.note ? { note: spec.note } : {})
      };
    }
  }

  throw makeHttpError(400, 'VALIDATION_ERROR', `Unsupported unit conversion: ${fromUnit} to ${toUnit}`);
}

export function evaluateExpression(rawExpression) {
  if (typeof rawExpression !== 'string' || !rawExpression.trim()) {
    throw makeHttpError(400, 'VALIDATION_ERROR', 'Expression must be a non-empty string');
  }
  const trimmed = rawExpression.trim();
  const unitRes = tryEvaluateUnitConversion(trimmed);
  if (unitRes) return unitRes;

  const output = evaluateMathExpression(trimmed);
  return {
    ok: true,
    kind: 'math',
    input: trimmed,
    output
  };
}

function tryEvaluate(rawQuery) {
  if (typeof rawQuery !== 'string' || !rawQuery.trim()) return null;
  try {
    return evaluateExpression(rawQuery);
  } catch {
    return null;
  }
}

export function createGlobalSearch({ db, workspaceDir, dev = null, permissionVault = null } = {}) {
  function listSafeWorkspaceFiles() {
    if (dev && typeof dev.listFiles === 'function') {
      return dev.listFiles().filter((entry) => entry.type === 'file');
    }
    if (!workspaceDir || !fs.existsSync(workspaceDir)) return [];
    const root = fs.realpathSync(workspaceDir);
    const out = [];
    function walk(dir) {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, item.name);
        if (item.isDirectory()) {
          walk(full);
        } else if (item.isFile()) {
          const rel = path.relative(root, full).split(path.sep).join('/');
          out.push({ name: item.name, path: rel, type: 'file', size: fs.statSync(full).size });
        }
      }
    }
    walk(root);
    return out;
  }

  function search(rawQuery = '') {
    const query = String(rawQuery || '').trim();
    const evalResult = tryEvaluate(query);
    const qLower = query.toLowerCase();

    const results = {
      files: [],
      docs: [],
      artboards: [],
      calendar: [],
      tasks: [],
      clipboard: []
    };

    if (!qLower) {
      return { query, evalResult, results };
    }

    // 1. Workspace files (excluding PersonalVault, Private/, .env, .pem, .key)
    for (const file of listSafeWorkspaceFiles()) {
      if (isSensitiveEntry(file.path, '', permissionVault)) continue;
      if (file.path.toLowerCase().includes(qLower) || file.name.toLowerCase().includes(qLower)) {
        results.files.push({
          name: file.name,
          path: file.path,
          size: file.size
        });
      }
      if (results.files.length >= 25) break;
    }

    // 2. Office docs
    if (tableExists(db, 'office_docs')) {
      const docs = db.prepare('SELECT id, title, category, markdown, updated_at FROM office_docs ORDER BY updated_at DESC').all();
      for (const doc of docs) {
        const hay = `${doc.title || ''} ${doc.category || ''} ${doc.markdown || ''}`;
        if (isSensitiveEntry(doc.title, doc.markdown, permissionVault)) continue;
        if (hay.toLowerCase().includes(qLower)) {
          results.docs.push({
            id: doc.id,
            title: doc.title,
            category: doc.category,
            updatedAt: doc.updated_at
          });
        }
        if (results.docs.length >= 20) break;
      }
    }

    // 3. Designer artboards
    if (tableExists(db, 'artboards')) {
      const boards = db.prepare('SELECT id, name, width, height, updated_at FROM artboards ORDER BY updated_at DESC').all();
      for (const b of boards) {
        if (`${b.id} ${b.name}`.toLowerCase().includes(qLower)) {
          results.artboards.push({
            id: b.id,
            name: b.name,
            width: b.width,
            height: b.height,
            updatedAt: b.updated_at
          });
        }
        if (results.artboards.length >= 20) break;
      }
    }

    // 4. Calendar events (guarded via sqlite_master)
    if (tableExists(db, 'calendar_events')) {
      const rows = db.prepare('SELECT * FROM calendar_events LIMIT 200').all();
      for (const row of rows) {
        const text = Object.values(row)
          .filter((v) => typeof v === 'string')
          .join(' ');
        if (isSensitiveEntry(row.title || '', text, permissionVault)) continue;
        if (text.toLowerCase().includes(qLower)) {
          results.calendar.push(row);
        }
        if (results.calendar.length >= 20) break;
      }
    }

    // 5. Daily tasks (guarded via sqlite_master)
    if (tableExists(db, 'daily_tasks')) {
      const rows = db.prepare('SELECT * FROM daily_tasks LIMIT 200').all();
      for (const row of rows) {
        const text = Object.values(row)
          .filter((v) => typeof v === 'string')
          .join(' ');
        if (isSensitiveEntry(row.title || '', text, permissionVault)) continue;
        if (text.toLowerCase().includes(qLower)) {
          results.tasks.push(row);
        }
        if (results.tasks.length >= 20) break;
      }
    }

    // 6. Clipboard items (guarded via sqlite_master & vault-excluded)
    if (tableExists(db, 'clipboard_items')) {
      const rows = db.prepare('SELECT * FROM clipboard_items LIMIT 200').all();
      for (const row of rows) {
        const sourceApp = String(row.source_app || row.sourceApp || '').toLowerCase();
        if (sourceApp === 'secrets-vault' || sourceApp === 'personal-vault') continue;
        const content = String(row.content || '');
        const preview = String(row.preview || '');
        if (isSensitiveEntry('', `${content} ${preview}`, permissionVault)) continue;
        if (content.toLowerCase().includes(qLower) || preview.toLowerCase().includes(qLower)) {
          results.clipboard.push(row);
        }
        if (results.clipboard.length >= 20) break;
      }
    }

    return { query, evalResult, results };
  }

  return {
    evaluateExpression,
    search
  };
}
