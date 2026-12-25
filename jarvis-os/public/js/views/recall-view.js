// Jarvis OS — Local-First Semantic Recall View (#panel-recall)
import { requestJson } from '../api.js';

export const APP_META = Object.freeze({
  id: 'recall',
  label: 'Semantic Recall',
  title: 'Local Semantic Context Recall',
  defaultRect: { width: 880, height: 600 },
  keywords: ['recall', 'semantic', 'search', 'memory', 'bm25', 'trigram', 'context']
});

export function createRecallView({ a11y, api: customApi, onJump } = {}) {
  const panelEl = typeof document !== 'undefined' ? document.getElementById('panel-recall') : null;

  let initialized = false;
  let domBuilt = false;
  let searchFormEl = null;
  let queryInputEl = null;
  let limitSelectEl = null;
  let reindexBtnEl = null;
  let statsPillEl = null;
  let excludedPillEl = null;
  let feedbackEl = null;
  let resultsListEl = null;
  let debounceTimer = null;

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function callReindex() {
    if (typeof customApi?.reindexRecall === 'function') {
      return customApi.reindexRecall();
    }
    return requestJson('/api/daily/recall/reindex', { method: 'POST', body: {} });
  }

  function callSearch(q, limit) {
    if (typeof customApi?.searchRecall === 'function') {
      return customApi.searchRecall(q, limit);
    }
    return requestJson(`/api/daily/recall/search?q=${encodeURIComponent(q)}&limit=${encodeURIComponent(limit)}`);
  }

  function ensureDom() {
    if (!panelEl || domBuilt) return;
    domBuilt = true;
    panelEl.textContent = '';

    const header = makeEl('div', 'panel-header');
    const titleWrap = document.createElement('div');
    titleWrap.append(
      makeEl('h1', 'panel-title', 'Local-First Semantic Context Recall'),
      makeEl(
        'p',
        'panel-subtitle',
        'Hybrid BM25 + character-trigram local search across workspace files, docs, calendar, tasks, clipboard, and automations. Personal Vault & .env are strictly excluded.'
      )
    );

    const toolbar = makeEl('div', 'panel-toolbar');
    statsPillEl = makeEl('span', 'pill pill-ok mono', 'Index: ready');
    statsPillEl.id = 'recall-stats-pill';
    excludedPillEl = makeEl('span', 'pill mono', '0 sensitive excluded');
    excludedPillEl.id = 'recall-excluded-pill';
    reindexBtnEl = makeEl('button', 'btn btn-sm', 'Reindex Workspace');
    reindexBtnEl.type = 'button';
    reindexBtnEl.id = 'recall-reindex-btn';
    toolbar.append(statsPillEl, excludedPillEl, reindexBtnEl);
    header.append(titleWrap, toolbar);

    feedbackEl = makeEl('div', 'small-note mono');
    feedbackEl.id = 'recall-feedback';

    const searchCard = makeEl('div', 'card stack-sm');
    searchFormEl = makeEl('form', 'row-wrap');
    searchFormEl.id = 'recall-search-form';

    queryInputEl = document.createElement('input');
    queryInputEl.type = 'search';
    queryInputEl.id = 'recall-query-input';
    queryInputEl.className = 'input';
    queryInputEl.placeholder = 'Search code, docs, calendar reminders, tasks, or notes...';
    queryInputEl.setAttribute('aria-label', 'Semantic recall query');

    limitSelectEl = document.createElement('select');
    limitSelectEl.id = 'recall-limit-select';
    limitSelectEl.className = 'select input-sm';
    limitSelectEl.setAttribute('aria-label', 'Result limit');
    for (const val of ['10', '20', '35', '50']) {
      const opt = makeEl('option', null, `${val} hits`);
      opt.value = val;
      if (val === '20') opt.selected = true;
      limitSelectEl.appendChild(opt);
    }

    const searchBtn = makeEl('button', 'btn btn-primary btn-sm', 'Recall');
    searchBtn.type = 'submit';
    searchBtn.id = 'recall-search-btn';
    searchFormEl.append(queryInputEl, limitSelectEl, searchBtn);
    searchCard.appendChild(searchFormEl);

    const resultsCard = makeEl('div', 'card stack-sm');
    const resultsHeader = makeEl('div', 'card-header');
    resultsHeader.append(
      makeEl('h2', 'card-title', 'Ranked Context Hits'),
      makeEl('span', 'pill mono', 'Zero External Calls')
    );
    resultsListEl = makeEl('ul', 'list-stack');
    resultsListEl.id = 'recall-results-list';
    resultsListEl.setAttribute('aria-label', 'Semantic recall results');
    resultsListEl.appendChild(
      makeEl('li', 'timeline-item', 'Enter a query or click Reindex Workspace to search local context.')
    );
    resultsCard.append(resultsHeader, resultsListEl);

    const stack = makeEl('div', 'stack');
    stack.append(searchCard, resultsCard);
    panelEl.append(header, feedbackEl, stack);

    bindEvents();
  }

  function renderHits(data) {
    if (!resultsListEl) return;
    resultsListEl.textContent = '';
    const hits = Array.isArray(data?.hits) ? data.hits : [];
    if (hits.length === 0) {
      resultsListEl.appendChild(
        makeEl('li', 'timeline-item', data?.query ? `No local matches found for "${data.query}".` : 'Enter a query above.')
      );
      return;
    }

    for (const hit of hits) {
      const li = makeEl('li', 'timeline-item stack-sm');
      const top = makeEl('div', 'timeline-item-header');
      top.append(
        makeEl('span', 'timeline-title', `${hit.title} (${hit.sourceType})`),
        makeEl('span', 'pill pill-ok mono', `score ${Number(hit.score || 0).toFixed(3)}`)
      );
      const detail = makeEl('div', 'timeline-detail', hit.snippet || '');
      const footer = makeEl('div', 'row-between');
      const termsText = Array.isArray(hit.matchedTerms) && hit.matchedTerms.length > 0
        ? `Terms: ${hit.matchedTerms.join(', ')}`
        : 'Fuzzy trigram match';
      footer.appendChild(makeEl('span', 'small-note mono', termsText));

      if (hit.jumpTarget) {
        const jumpBtn = makeEl('button', 'btn btn-sm', 'Inspect Target');
        jumpBtn.type = 'button';
        jumpBtn.addEventListener('click', () => {
          if (typeof onJump === 'function') {
            onJump(hit.jumpTarget, hit);
          } else if (feedbackEl) {
            feedbackEl.textContent = `Jump target: ${hit.jumpTarget}`;
          }
          a11y?.announce?.(`Selected recall target ${hit.title}`, 'polite');
        });
        footer.appendChild(jumpBtn);
      }

      li.append(top, detail, footer);
      resultsListEl.appendChild(li);
    }
  }

  async function runReindex() {
    if (reindexBtnEl) reindexBtnEl.disabled = true;
    try {
      const res = await callReindex();
      if (statsPillEl) statsPillEl.textContent = `${res.indexedCount} chunks (${res.durationMs}ms)`;
      if (excludedPillEl) excludedPillEl.textContent = `${res.excludedSensitiveCount} sensitive excluded`;
      if (feedbackEl) {
        feedbackEl.textContent = `Indexed ${res.indexedCount} chunks in ${res.durationMs}ms; excluded ${res.excludedSensitiveCount} sensitive items.`;
      }
      a11y?.announce?.(`Semantic recall reindexed ${res.indexedCount} chunks.`, 'polite');
      if (queryInputEl?.value?.trim()) {
        await runSearch();
      }
    } catch (err) {
      if (feedbackEl) feedbackEl.textContent = `Reindex failed: ${err.message}`;
      a11y?.announce?.(`Reindex failed: ${err.message}`, 'assertive');
    } finally {
      if (reindexBtnEl) reindexBtnEl.disabled = false;
    }
  }

  async function runSearch() {
    const q = queryInputEl?.value?.trim() || '';
    const limit = Number(limitSelectEl?.value || 20);
    if (!q) {
      renderHits({ query: '', hits: [] });
      return;
    }
    try {
      const res = await callSearch(q, limit);
      renderHits(res);
      if (feedbackEl) feedbackEl.textContent = `Found ${res.hits.length} local matches for "${res.query}".`;
    } catch (err) {
      if (feedbackEl) feedbackEl.textContent = `Search failed: ${err.message}`;
      a11y?.announce?.(`Semantic search failed: ${err.message}`, 'assertive');
    }
  }

  function bindEvents() {
    reindexBtnEl?.addEventListener('click', () => {
      void runReindex();
    });

    searchFormEl?.addEventListener('submit', (event) => {
      event.preventDefault();
      void runSearch();
    });

    queryInputEl?.addEventListener('input', () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void runSearch();
      }, 220);
    });
  }

  async function refresh() {
    ensureDom();
    if (!panelEl) return;
    if (queryInputEl?.value?.trim()) {
      await runSearch();
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;
    ensureDom();
  }

  return {
    init,
    refresh,
    save: refresh,
    runPrimary: runReindex
  };
}
