// Jarvis OS — Corporate & Office Workspace View
import { api, unwrapList } from '../api.js';

function parseJsonMaybe(val, fallback) {
  if (val == null) return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch {
      return fallback;
    }
  }
  return val;
}

export function createOfficeView({ a11y }) {
  const docSelect = document.getElementById('office-doc-select');
  const docTitleInput = document.getElementById('office-doc-title');
  const docCategoryInput = document.getElementById('office-doc-category');
  const docMarkdownInput = document.getElementById('office-doc-markdown');

  const sheetSelect = document.getElementById('office-sheet-select');
  const sheetTitleInput = document.getElementById('office-sheet-title');
  const sheetGridWrap = document.getElementById('office-sheet-grid-wrap');

  const exportKindEl = document.getElementById('office-export-kind');
  const exportOutputEl = document.getElementById('office-export-output');

  const saveBtn = document.getElementById('office-save-btn');
  const evalBtn = document.getElementById('office-eval-btn');
  const exportMdBtn = document.getElementById('office-export-md-btn');
  const exportCsvBtn = document.getElementById('office-export-csv-btn');

  let docs = [];
  let sheets = [];
  let activeDocId = null;
  let activeSheetId = null;
  let rawCells = {};
  let computedCells = {};

  function currentDoc() {
    return docs.find((d) => d.id === activeDocId) || docs[0] || null;
  }

  function currentSheet() {
    return sheets.find((s) => s.id === activeSheetId) || sheets[0] || null;
  }

  function populateDoc(doc) {
    if (!doc) return;
    if (docTitleInput) docTitleInput.value = doc.title || '';
    if (docCategoryInput) docCategoryInput.value = doc.category || 'executive';
    if (docMarkdownInput) docMarkdownInput.value = doc.markdown || '';
  }

  function renderSheetGrid(sheet) {
    if (!sheetGridWrap) return;
    sheetGridWrap.textContent = '';
    if (!sheet) return;

    const cols = Math.max(2, Math.min(10, Number(sheet.cols) || 4));
    const rows = Math.max(2, Math.min(16, Number(sheet.rows) || 6));

    const table = document.createElement('table');
    table.className = 'sheet-table';

    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    const corner = document.createElement('th');
    corner.textContent = '#';
    headRow.appendChild(corner);

    for (let c = 0; c < cols; c++) {
      const th = document.createElement('th');
      th.textContent = String.fromCharCode(65 + c);
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (let r = 1; r <= rows; r++) {
      const tr = document.createElement('tr');
      const rowHead = document.createElement('th');
      rowHead.textContent = String(r);
      tr.appendChild(rowHead);

      for (let c = 0; c < cols; c++) {
        const coord = `${String.fromCharCode(65 + c)}${r}`;
        const td = document.createElement('td');

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'sheet-cell-input';
        input.setAttribute('aria-label', `Cell ${coord}`);
        input.dataset.coord = coord;
        input.value = rawCells[coord] ?? '';
        input.addEventListener('input', () => {
          rawCells[coord] = input.value;
        });
        input.addEventListener('change', () => {
          evaluateFormulas();
        });

        const comp = computedCells[coord];
        const compDiv = document.createElement('div');
        compDiv.className = 'sheet-cell-computed';
        if (comp && comp.error) {
          compDiv.classList.add('sheet-cell-error');
          compDiv.textContent = comp.error;
        } else if (comp && comp.value !== undefined && comp.value !== null && String(rawCells[coord] || '').startsWith('=')) {
          compDiv.textContent = `= ${comp.value}`;
        }

        td.append(input, compDiv);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    sheetGridWrap.appendChild(table);
  }

  async function evaluateFormulas() {
    const sheet = currentSheet();
    if (!sheet) return;
    try {
      const res = await api.evaluateSheet(rawCells);
      computedCells = res.computedCells || {};
      renderSheetGrid(sheet);
    } catch (err) {
      if (exportOutputEl) exportOutputEl.textContent = `Formula evaluation error: ${err.message}`;
    }
  }

  async function populateSheet(sheet) {
    if (!sheet) return;
    if (sheetTitleInput) sheetTitleInput.value = sheet.title || '';
    rawCells = { ...parseJsonMaybe(sheet.cells ?? sheet.cells_json, {}) };
    computedCells = sheet.computedCells || {};
    await evaluateFormulas();
  }

  async function refresh() {
    try {
      const [docsData, sheetsData] = await Promise.all([api.listDocs(), api.listSheets()]);
      docs = unwrapList(docsData, 'docs');
      sheets = unwrapList(sheetsData, 'sheets');

      if (docSelect) {
        docSelect.textContent = '';
        for (const d of docs) {
          const opt = document.createElement('option');
          opt.value = d.id;
          opt.textContent = d.title || d.id;
          docSelect.appendChild(opt);
        }
      }
      if (!activeDocId || !docs.some((d) => d.id === activeDocId)) {
        activeDocId = docs[0]?.id || null;
      }
      if (docSelect && activeDocId) docSelect.value = activeDocId;
      populateDoc(currentDoc());

      if (sheetSelect) {
        sheetSelect.textContent = '';
        for (const s of sheets) {
          const opt = document.createElement('option');
          opt.value = s.id;
          opt.textContent = s.title || s.id;
          sheetSelect.appendChild(opt);
        }
      }
      if (!activeSheetId || !sheets.some((s) => s.id === activeSheetId)) {
        activeSheetId = sheets[0]?.id || null;
      }
      if (sheetSelect && activeSheetId) sheetSelect.value = activeSheetId;
      await populateSheet(currentSheet());
    } catch (err) {
      if (exportOutputEl) exportOutputEl.textContent = `Office load error: ${err.message}`;
    }
  }

  async function save() {
    const doc = currentDoc();
    const sheet = currentSheet();
    try {
      const ops = [];
      if (doc) {
        ops.push(
          api.saveDoc({
            id: doc.id,
            title: docTitleInput?.value || doc.title,
            category: docCategoryInput?.value || doc.category || 'executive',
            markdown: docMarkdownInput?.value ?? ''
          })
        );
      }
      if (sheet) {
        ops.push(
          api.saveSheet({
            id: sheet.id,
            title: sheetTitleInput?.value || sheet.title,
            cols: Number(sheet.cols) || 4,
            rows: Number(sheet.rows) || 6,
            cells: rawCells
          })
        );
      }
      await Promise.all(ops);
      await evaluateFormulas();
      a11y.announce('Saved Office document and spreadsheet.', 'polite');
    } catch (err) {
      if (exportOutputEl) exportOutputEl.textContent = `Save error: ${err.message}`;
      a11y.announce(`Office save error: ${err.message}`, 'assertive');
    }
  }

  async function exportDocMd() {
    const doc = currentDoc();
    if (!doc) return;
    try {
      const md = await api.exportDoc(doc.id, 'md');
      if (exportKindEl) {
        exportKindEl.textContent = 'MD';
        exportKindEl.className = 'pill pill-ok';
      }
      if (exportOutputEl) exportOutputEl.textContent = md;
      a11y.announce('Exported executive Markdown document.', 'polite');
    } catch (err) {
      if (exportOutputEl) exportOutputEl.textContent = `Export error: ${err.message}`;
    }
  }

  async function exportSheetCsv() {
    const sheet = currentSheet();
    if (!sheet) return;
    try {
      const csv = await api.exportSheet(sheet.id, 'csv');
      if (exportKindEl) {
        exportKindEl.textContent = 'CSV';
        exportKindEl.className = 'pill pill-ok';
      }
      if (exportOutputEl) exportOutputEl.textContent = csv;
      a11y.announce('Exported evaluated spreadsheet CSV.', 'polite');
    } catch (err) {
      if (exportOutputEl) exportOutputEl.textContent = `Export error: ${err.message}`;
    }
  }

  function init() {
    docSelect?.addEventListener('change', () => {
      activeDocId = docSelect.value;
      populateDoc(currentDoc());
    });
    sheetSelect?.addEventListener('change', () => {
      activeSheetId = sheetSelect.value;
      populateSheet(currentSheet());
    });
    saveBtn?.addEventListener('click', save);
    evalBtn?.addEventListener('click', evaluateFormulas);
    exportMdBtn?.addEventListener('click', exportDocMd);
    exportCsvBtn?.addEventListener('click', exportSheetCsv);
  }

  return {
    init,
    refresh,
    save,
    runPrimary: evaluateFormulas
  };
}
