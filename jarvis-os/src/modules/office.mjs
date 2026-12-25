import crypto from 'node:crypto';

const CELL_REF_RE = /^([A-Za-z])([1-9][0-9]?)$/;
const NUMERIC_LITERAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function httpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

class FormulaError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function isFormulaErrorCode(val) {
  return val === '#CYCLE!' || val === '#DIV/0!' || val === '#ERR!';
}

function parseCoord(ref) {
  const match = CELL_REF_RE.exec(String(ref || '').trim());
  if (!match) return null;
  const col = match[1].toUpperCase().charCodeAt(0) - 65; // 0..25
  const row = Number(match[2]); // 1..99
  return { col, row, coord: `${match[1].toUpperCase()}${row}` };
}

function expandRange(startRef, endRef) {
  const a = parseCoord(startRef);
  const b = parseCoord(endRef);
  if (!a || !b) {
    throw new FormulaError('#ERR!');
  }
  const minCol = Math.min(a.col, b.col);
  const maxCol = Math.max(a.col, b.col);
  const minRow = Math.min(a.row, b.row);
  const maxRow = Math.max(a.row, b.row);
  const coords = [];
  for (let c = minCol; c <= maxCol; c += 1) {
    const colLetter = String.fromCharCode(65 + c);
    for (let r = minRow; r <= maxRow; r += 1) {
      coords.push(`${colLetter}${r}`);
    }
  }
  return coords;
}

function tokenizeFormula(input) {
  const tokens = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < len && input[i + 1] >= '0' && input[i + 1] <= '9')) {
      let end = i;
      while (end < len && ((input[end] >= '0' && input[end] <= '9') || input[end] === '.')) {
        end += 1;
      }
      if (end < len && (input[end] === 'e' || input[end] === 'E')) {
        let expEnd = end + 1;
        if (expEnd < len && (input[expEnd] === '+' || input[expEnd] === '-')) expEnd += 1;
        const digitStart = expEnd;
        while (expEnd < len && input[expEnd] >= '0' && input[expEnd] <= '9') expEnd += 1;
        if (expEnd === digitStart) throw new FormulaError('#ERR!');
        end = expEnd;
      }
      const rawNum = input.slice(i, end);
      const num = Number(rawNum);
      if (!Number.isFinite(num)) throw new FormulaError('#ERR!');
      tokens.push({ type: 'NUMBER', value: num });
      i = end;
      continue;
    }

    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      let end = i + 1;
      while (
        end < len &&
        ((input[end] >= 'a' && input[end] <= 'z') ||
          (input[end] >= 'A' && input[end] <= 'Z') ||
          (input[end] >= '0' && input[end] <= '9') ||
          input[end] === '_')
      ) {
        end += 1;
      }
      tokens.push({ type: 'IDENT', value: input.slice(i, end) });
      i = end;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ type: 'OP', value: ch });
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: '(' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ')' });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA', value: ',' });
      i += 1;
      continue;
    }
    if (ch === ':') {
      tokens.push({ type: 'COLON', value: ':' });
      i += 1;
      continue;
    }

    throw new FormulaError('#ERR!');
  }

  return tokens;
}

function parseFormulaAst(formulaStr) {
  const exprStr = formulaStr.slice(1).trim();
  if (!exprStr) throw new FormulaError('#ERR!');
  const tokens = tokenizeFormula(exprStr);
  let pos = 0;

  const peek = (offset = 0) => tokens[pos + offset] || null;
  const consume = () => {
    const tok = tokens[pos];
    pos += 1;
    return tok;
  };

  function parseExpression() {
    let node = parseTerm();
    while (peek()?.type === 'OP' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseTerm();
      node = { kind: 'binary', op, left: node, right };
    }
    return node;
  }

  function parseTerm() {
    let node = parseUnary();
    while (peek()?.type === 'OP' && (peek().value === '*' || peek().value === '/')) {
      const op = consume().value;
      const right = parseUnary();
      node = { kind: 'binary', op, left: node, right };
    }
    return node;
  }

  function parseUnary() {
    if (peek()?.type === 'OP' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const operand = parseUnary();
      return { kind: 'unary', op, operand };
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const tok = peek();
    if (!tok) throw new FormulaError('#ERR!');

    if (tok.type === 'NUMBER') {
      consume();
      return { kind: 'number', value: tok.value };
    }

    if (tok.type === 'LPAREN') {
      consume();
      const inner = parseExpression();
      const close = consume();
      if (!close || close.type !== 'RPAREN') {
        throw new FormulaError('#ERR!');
      }
      return inner;
    }

    if (tok.type === 'IDENT') {
      consume();
      if (peek()?.type === 'LPAREN') {
        const fnName = tok.value.toUpperCase();
        consume(); // '('
        const args = [];
        if (peek()?.type !== 'RPAREN') {
          args.push(parseArg());
          while (peek()?.type === 'COMMA') {
            consume();
            args.push(parseArg());
          }
        }
        const close = consume();
        if (!close || close.type !== 'RPAREN') {
          throw new FormulaError('#ERR!');
        }
        return { kind: 'call', name: fnName, args };
      }

      const coord = parseCoord(tok.value);
      if (!coord) {
        throw new FormulaError('#ERR!');
      }
      if (peek()?.type === 'COLON') {
        consume(); // ':'
        const endTok = consume();
        if (!endTok || endTok.type !== 'IDENT' || !parseCoord(endTok.value)) {
          throw new FormulaError('#ERR!');
        }
        return { kind: 'range', start: coord.coord, end: parseCoord(endTok.value).coord };
      }
      return { kind: 'cell', coord: coord.coord };
    }

    throw new FormulaError('#ERR!');
  }

  function parseArg() {
    return parseExpression();
  }

  const ast = parseExpression();
  if (pos !== tokens.length) {
    throw new FormulaError('#ERR!');
  }
  return ast;
}

function normalizeRawCells(cells) {
  const rawCells = {};
  for (const [key, val] of Object.entries(cells || {})) {
    const parsed = parseCoord(key);
    const normKey = parsed ? parsed.coord : String(key).trim().toUpperCase();
    rawCells[normKey] = val;
  }
  return rawCells;
}

function evaluateSpreadsheetCells(inputCells = {}) {
  if (!inputCells || typeof inputCells !== 'object' || Array.isArray(inputCells)) {
    throw httpError(400, 'VALIDATION_ERROR', 'cells must be a key-value object');
  }

  const rawCells = normalizeRawCells(inputCells);
  const computedCells = {};
  const internalCache = new Map();
  const visiting = new Set();

  function setResult(coord, entry) {
    internalCache.set(coord, entry);
    computedCells[coord] = entry.error
      ? { value: entry.value, error: entry.error }
      : { value: entry.value };
    return entry;
  }

  function evaluateCell(coord) {
    if (internalCache.has(coord)) {
      const cached = internalCache.get(coord);
      if (cached.error) throw new FormulaError(cached.error);
      return cached;
    }

    if (visiting.has(coord)) {
      throw new FormulaError('#CYCLE!');
    }

    if (!Object.prototype.hasOwnProperty.call(rawCells, coord)) {
      return { kind: 'empty', value: '' };
    }

    const raw = rawCells[coord];
    if (raw === null || raw === undefined || raw === '') {
      return setResult(coord, { kind: 'empty', value: '' });
    }

    if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) {
        setResult(coord, { kind: 'error', value: '#ERR!', error: '#ERR!' });
        throw new FormulaError('#ERR!');
      }
      return setResult(coord, { kind: 'number', value: raw });
    }

    if (typeof raw === 'string') {
      if (raw.startsWith('=')) {
        visiting.add(coord);
        try {
          const ast = parseFormulaAst(raw);
          const result = evaluateAstRoot(ast);
          return setResult(coord, result);
        } catch (err) {
          const code = err instanceof FormulaError ? err.code : '#ERR!';
          setResult(coord, { kind: 'error', value: code, error: code });
          throw new FormulaError(code);
        } finally {
          visiting.delete(coord);
        }
      }

      const trimmed = raw.trim();
      if (trimmed !== '' && NUMERIC_LITERAL_RE.test(trimmed)) {
        const num = Number(trimmed);
        if (Number.isFinite(num)) {
          return setResult(coord, { kind: 'number', value: num });
        }
      }

      return setResult(coord, { kind: 'text', value: raw });
    }

    setResult(coord, { kind: 'error', value: '#ERR!', error: '#ERR!' });
    throw new FormulaError('#ERR!');
  }

  function toNumberForArithmetic(evaluated) {
    if (evaluated.kind === 'number') return evaluated.value;
    if (evaluated.kind === 'empty') return 0;
    throw new FormulaError('#ERR!');
  }

  function evaluateScalarNode(node) {
    if (node.kind === 'number') {
      return { kind: 'number', value: node.value };
    }
    if (node.kind === 'range') {
      throw new FormulaError('#ERR!');
    }
    if (node.kind === 'cell') {
      return evaluateCell(node.coord);
    }
    if (node.kind === 'unary') {
      const val = toNumberForArithmetic(evaluateScalarNode(node.operand));
      return { kind: 'number', value: node.op === '-' ? -val : val };
    }
    if (node.kind === 'binary') {
      const left = toNumberForArithmetic(evaluateScalarNode(node.left));
      const right = toNumberForArithmetic(evaluateScalarNode(node.right));
      let result;
      if (node.op === '+') result = left + right;
      else if (node.op === '-') result = left - right;
      else if (node.op === '*') result = left * right;
      else if (node.op === '/') {
        if (right === 0) throw new FormulaError('#DIV/0!');
        result = left / right;
      }
      if (!Number.isFinite(result)) throw new FormulaError('#ERR!');
      return { kind: 'number', value: result };
    }
    if (node.kind === 'call') {
      return evaluateFunction(node.name, node.args);
    }
    throw new FormulaError('#ERR!');
  }

  function evaluateAstRoot(ast) {
    if (ast.kind === 'range') {
      throw new FormulaError('#ERR!');
    }
    const evaluated = evaluateScalarNode(ast);
    if (evaluated.kind === 'empty') {
      return { kind: 'number', value: 0 };
    }
    return evaluated;
  }

  function collectNumericArgs(args) {
    const nums = [];
    for (const arg of args) {
      if (arg.kind === 'range') {
        const coords = expandRange(arg.start, arg.end);
        for (const c of coords) {
          const cellVal = evaluateCell(c);
          if (cellVal.kind === 'number') {
            nums.push(cellVal.value);
          }
          // Empty and non-numeric text cells are ignored in range aggregations.
        }
      } else if (arg.kind === 'cell') {
        const cellVal = evaluateCell(arg.coord);
        if (cellVal.kind === 'number') {
          nums.push(cellVal.value);
        }
        // Empty and non-numeric text cells in aggregate args are ignored.
      } else {
        const val = evaluateScalarNode(arg);
        if (val.kind === 'number') {
          nums.push(val.value);
        } else if (val.kind === 'text') {
          throw new FormulaError('#ERR!');
        }
      }
    }
    return nums;
  }

  function evaluateFunction(name, args) {
    if (name === 'SUM') {
      const nums = collectNumericArgs(args);
      const total = nums.reduce((acc, n) => acc + n, 0);
      return { kind: 'number', value: total };
    }
    if (name === 'COUNT') {
      const nums = collectNumericArgs(args);
      return { kind: 'number', value: nums.length };
    }
    if (name === 'AVG') {
      const nums = collectNumericArgs(args);
      if (nums.length === 0) throw new FormulaError('#DIV/0!');
      const total = nums.reduce((acc, n) => acc + n, 0);
      return { kind: 'number', value: total / nums.length };
    }
    if (name === 'MIN') {
      const nums = collectNumericArgs(args);
      if (nums.length === 0) return { kind: 'number', value: 0 };
      return { kind: 'number', value: Math.min(...nums) };
    }
    if (name === 'MAX') {
      const nums = collectNumericArgs(args);
      if (nums.length === 0) return { kind: 'number', value: 0 };
      return { kind: 'number', value: Math.max(...nums) };
    }
    if (name === 'ROUND') {
      if (args.length < 1 || args.length > 2) throw new FormulaError('#ERR!');
      const x = toNumberForArithmetic(evaluateScalarNode(args[0]));
      const digits = args.length === 2
        ? Math.trunc(toNumberForArithmetic(evaluateScalarNode(args[1])))
        : 0;
      if (digits < -12 || digits > 12) throw new FormulaError('#ERR!');
      const factor = 10 ** digits;
      return { kind: 'number', value: Math.round((x + Number.EPSILON) * factor) / factor };
    }
    throw new FormulaError('#ERR!');
  }

  for (const coord of Object.keys(rawCells)) {
    try {
      evaluateCell(coord);
    } catch (err) {
      const code = err instanceof FormulaError ? err.code : '#ERR!';
      if (!Object.prototype.hasOwnProperty.call(computedCells, coord)) {
        computedCells[coord] = { value: code, error: code };
      }
    }
  }

  // Ensure error field is normalized on all computed entries.
  for (const [coord, cell] of Object.entries(computedCells)) {
    if (isFormulaErrorCode(cell.value) && !cell.error) {
      computedCells[coord] = { value: cell.value, error: cell.value };
    }
  }

  return { rawCells, computedCells };
}

function escapeCsvCell(val) {
  const str = String(val ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function safeJsonParse(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function createOfficeModule({ db }) {
  if (!db) {
    throw new Error('db is required');
  }

  function docToDto(row) {
    return {
      id: row.id,
      title: row.title,
      category: row.category,
      markdown: row.markdown,
      updatedAt: row.updated_at
    };
  }

  function sheetToDto(row) {
    const cells = safeJsonParse(row.cells_json, {});
    const { rawCells, computedCells } = evaluateSpreadsheetCells(cells);
    return {
      id: row.id,
      title: row.title,
      cols: row.cols,
      rows: row.rows,
      cells: rawCells,
      rawCells,
      computedCells,
      updatedAt: row.updated_at
    };
  }

  function listDocs() {
    const rows = db.prepare('SELECT * FROM office_docs ORDER BY updated_at DESC').all();
    return rows.map(docToDto);
  }

  function getDoc(id) {
    const row = db.prepare('SELECT * FROM office_docs WHERE id = ?').get(String(id || ''));
    if (!row) {
      throw httpError(404, 'NOT_FOUND', `Document not found: ${id}`);
    }
    return docToDto(row);
  }

  function saveDoc({ id, title, category = 'executive', markdown = '' } = {}) {
    if (typeof title !== 'string' || !title.trim()) {
      throw httpError(400, 'VALIDATION_ERROR', 'Document title is required');
    }
    if (typeof markdown !== 'string') {
      throw httpError(400, 'VALIDATION_ERROR', 'Document markdown must be a string');
    }
    const cleanId = typeof id === 'string' && id.trim()
      ? id.trim()
      : `doc-${crypto.randomUUID().slice(0, 8)}`;
    const cleanTitle = title.trim();
    const cleanCategory = typeof category === 'string' && category.trim() ? category.trim() : 'executive';
    const now = new Date().toISOString();

    const existing = db.prepare('SELECT id FROM office_docs WHERE id = ?').get(cleanId);
    if (existing) {
      db.prepare(`
        UPDATE office_docs
        SET title = ?, category = ?, markdown = ?, updated_at = ?
        WHERE id = ?
      `).run(cleanTitle, cleanCategory, markdown, now, cleanId);
    } else {
      db.prepare(`
        INSERT INTO office_docs (id, title, category, markdown, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(cleanId, cleanTitle, cleanCategory, markdown, now);
    }
    return getDoc(cleanId);
  }

  function exportDoc(id, format = 'md') {
    if (format !== 'md') {
      throw httpError(400, 'VALIDATION_ERROR', `Unsupported document export format: ${format}`);
    }
    const doc = getDoc(id);
    if (doc.markdown.trimStart().startsWith('#')) {
      return doc.markdown;
    }
    return `# ${doc.title}\n\n${doc.markdown}`;
  }

  function listSheets() {
    const rows = db.prepare('SELECT * FROM office_sheets ORDER BY updated_at DESC').all();
    return rows.map(sheetToDto);
  }

  function getSheet(id) {
    const row = db.prepare('SELECT * FROM office_sheets WHERE id = ?').get(String(id || ''));
    if (!row) {
      throw httpError(404, 'NOT_FOUND', `Spreadsheet not found: ${id}`);
    }
    return sheetToDto(row);
  }

  function saveSheet({ id, title, cols = 6, rows = 12, cells = {} } = {}) {
    if (typeof title !== 'string' || !title.trim()) {
      throw httpError(400, 'VALIDATION_ERROR', 'Spreadsheet title is required');
    }
    const colCount = Number(cols);
    const rowCount = Number(rows);
    if (!Number.isInteger(colCount) || colCount < 1 || colCount > 26) {
      throw httpError(400, 'VALIDATION_ERROR', 'cols must be an integer between 1 and 26');
    }
    if (!Number.isInteger(rowCount) || rowCount < 1 || rowCount > 99) {
      throw httpError(400, 'VALIDATION_ERROR', 'rows must be an integer between 1 and 99');
    }
    const { rawCells } = evaluateSpreadsheetCells(cells);
    const cleanId = typeof id === 'string' && id.trim()
      ? id.trim()
      : `sheet-${crypto.randomUUID().slice(0, 8)}`;
    const cleanTitle = title.trim();
    const now = new Date().toISOString();

    const existing = db.prepare('SELECT id FROM office_sheets WHERE id = ?').get(cleanId);
    if (existing) {
      db.prepare(`
        UPDATE office_sheets
        SET title = ?, cols = ?, rows = ?, cells_json = ?, updated_at = ?
        WHERE id = ?
      `).run(cleanTitle, colCount, rowCount, JSON.stringify(rawCells), now, cleanId);
    } else {
      db.prepare(`
        INSERT INTO office_sheets (id, title, cols, rows, cells_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(cleanId, cleanTitle, colCount, rowCount, JSON.stringify(rawCells), now);
    }
    return getSheet(cleanId);
  }

  function evaluateSheet(cells = {}) {
    return evaluateSpreadsheetCells(cells);
  }

  function exportSheet(id, format = 'csv') {
    const sheet = getSheet(id);
    if (format === 'json') {
      return {
        id: sheet.id,
        title: sheet.title,
        cols: sheet.cols,
        rows: sheet.rows,
        rawCells: sheet.rawCells,
        computedCells: sheet.computedCells
      };
    }

    if (format === 'csv') {
      let maxRow = 0;
      let maxCol = 0;
      for (const coord of Object.keys(sheet.rawCells)) {
        const parsed = parseCoord(coord);
        if (parsed) {
          if (parsed.row > maxRow) maxRow = parsed.row;
          if (parsed.col + 1 > maxCol) maxCol = parsed.col + 1;
        }
      }
      const totalRows = Math.max(1, Math.min(sheet.rows, Math.max(maxRow, 1)));
      const totalCols = Math.max(1, Math.min(sheet.cols, Math.max(maxCol, 1)));

      const lines = [];
      for (let r = 1; r <= totalRows; r += 1) {
        const rowCells = [];
        for (let c = 0; c < totalCols; c += 1) {
          const coord = `${String.fromCharCode(65 + c)}${r}`;
          const computed = sheet.computedCells[coord];
          const val = computed ? computed.value : '';
          rowCells.push(escapeCsvCell(val));
        }
        lines.push(rowCells.join(','));
      }
      return lines.join('\n') + '\n';
    }

    throw httpError(400, 'VALIDATION_ERROR', `Unsupported spreadsheet export format: ${format}`);
  }

  return {
    listDocs,
    getDoc,
    saveDoc,
    exportDoc,
    listSheets,
    getSheet,
    saveSheet,
    evaluateSheet,
    exportSheet
  };
}
