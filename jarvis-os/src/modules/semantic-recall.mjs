import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { classifySensitivity } from '../core/permission-vault.mjs';

const ALLOWED_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.json',
  '.csv',
  '.py',
  '.html',
  '.css',
  '.svg'
]);

const MAX_FILE_BYTES = 256 * 1024;
const CHUNK_SIZE = 800;
const CHUNK_OVERLAP = 120;
const MAX_CHUNKS_PER_DOC = 64;
const MAX_TRIGRAMS_PER_CHUNK = 500;

const SENSITIVE_PATH_RE = /(^|[\\/])(personal[-_\s]?vault|personal|private|secrets?|\.env(\.[^\\/]+)?|id_rsa|id_ed25519)([\\/]|$)|\.(pem|key|pfx|p12)$/i;
const SKIP_DIR_RE = /(^|[\\/])(\.git|node_modules|captures)([\\/]|$)/i;

function isSameOrInside(targetPath, rootPath) {
  const normTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
  const normRoot = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath;
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  return normTarget.startsWith(prefix);
}

function tableExists(db, tableName) {
  const row = db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row);
}

function tokenize(text) {
  const counts = {};
  const matches = String(text || '').toLowerCase().match(/[a-z0-9_]{2,}/g);
  if (!matches) return { counts, total: 0 };
  for (const tok of matches) {
    counts[tok] = (counts[tok] || 0) + 1;
  }
  return { counts, total: matches.length };
}

function extractTrigrams(text) {
  const clean = String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const set = new Set();
  if (clean.length < 3) {
    if (clean.length > 0) set.add(clean);
    return Array.from(set);
  }
  for (let i = 0; i <= clean.length - 3; i += 1) {
    set.add(clean.slice(i, i + 3));
    if (set.size >= MAX_TRIGRAMS_PER_CHUNK) break;
  }
  return Array.from(set);
}

function splitChunks(text) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  if (clean.length <= CHUNK_SIZE) return [clean];
  const chunks = [];
  let start = 0;
  while (start < clean.length && chunks.length < MAX_CHUNKS_PER_DOC) {
    const end = Math.min(clean.length, start + CHUNK_SIZE);
    chunks.push(clean.slice(start, end));
    if (end >= clean.length) break;
    start = Math.max(start + 1, end - CHUNK_OVERLAP);
  }
  return chunks;
}

function makeSnippet(content, terms, rawQuery) {
  const text = String(content || '');
  const lower = text.toLowerCase();
  let pos = -1;
  const qLower = String(rawQuery || '').trim().toLowerCase();
  if (qLower && lower.includes(qLower)) {
    pos = lower.indexOf(qLower);
  } else {
    for (const term of terms) {
      const idx = lower.indexOf(term);
      if (idx >= 0 && (pos === -1 || idx < pos)) {
        pos = idx;
      }
    }
  }
  if (pos < 0) {
    return text.length > 180 ? `${text.slice(0, 177)}...` : text;
  }
  const start = Math.max(0, pos - 50);
  const end = Math.min(text.length, pos + 130);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < text.length ? '...' : '';
  return `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
}

export function createSemanticRecall({ db, workspaceDir, permissionVault, emit } = {}) {
  if (!db) throw new Error('createSemanticRecall requires db');
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  db.exec(`
    CREATE TABLE IF NOT EXISTS semantic_chunks (
      id TEXT PRIMARY KEY,
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tokens_json TEXT NOT NULL,
      trigrams_json TEXT NOT NULL,
      jump_target TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_semantic_chunks_source ON semantic_chunks(source_type, source_id);
  `);

  function getConfiguredPersonalPaths() {
    try {
      const state = permissionVault?.getVaultState?.();
      const paths = state?.config?.personalVaultPaths;
      return Array.isArray(paths) ? paths : [];
    } catch {
      return [];
    }
  }

  function isSensitive(target, payload = '') {
    const targetStr = String(target || '');
    const normalized = targetStr.replace(/\\/g, '/').toLowerCase();

    if (normalized.includes('personal_vault_') || normalized.includes('secrets-vault')) {
      return true;
    }
    if (SENSITIVE_PATH_RE.test(targetStr)) {
      return true;
    }
    const customPaths = getConfiguredPersonalPaths();
    for (const p of customPaths) {
      const clean = String(p).replace(/^~\//, '').replace(/\\/g, '/').toLowerCase();
      if (clean && normalized.includes(clean)) {
        return true;
      }
    }
    const vaultCheck =
      permissionVault?.classifySensitivity?.({ action: 'recall.index', target: targetStr, payload }) ||
      classifySensitivity({ action: 'recall.index', target: targetStr, payload });
    return Boolean(vaultCheck?.blocked);
  }

  function walkWorkspace(records, counters) {
    if (!workspaceDir || !fs.existsSync(workspaceDir)) return;
    let workspaceRealRoot;
    try {
      workspaceRealRoot = fs.realpathSync(workspaceDir);
    } catch {
      return;
    }

    const stack = [workspaceRealRoot];
    while (stack.length > 0) {
      const currentDir = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(currentDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);
        let lstat;
        try {
          lstat = fs.lstatSync(fullPath);
        } catch {
          continue;
        }
        let realPath;
        try {
          realPath = fs.realpathSync(fullPath);
        } catch {
          continue;
        }
        if (!isSameOrInside(realPath, workspaceRealRoot)) {
          continue;
        }

        const relPath = path.relative(workspaceRealRoot, realPath).replace(/\\/g, '/');
        if (isSensitive(relPath)) {
          counters.excludedSensitiveCount += 1;
          continue;
        }

        if (lstat.isDirectory() || fs.statSync(realPath).isDirectory()) {
          if (SKIP_DIR_RE.test(relPath) || entry.name.toLowerCase() === 'captures') {
            continue;
          }
          stack.push(realPath);
          continue;
        }

        let stat;
        try {
          stat = fs.statSync(realPath);
        } catch {
          continue;
        }
        if (!stat.isFile()) continue;

        const ext = path.extname(entry.name).toLowerCase();
        if (ext === '.zip' || !ALLOWED_EXTENSIONS.has(ext)) {
          continue;
        }
        if (stat.size > MAX_FILE_BYTES) {
          continue;
        }

        let buf;
        try {
          buf = fs.readFileSync(realPath);
        } catch {
          continue;
        }
        if (buf.includes(0)) {
          continue;
        }
        const text = buf.toString('utf8');
        if (isSensitive(relPath, text)) {
          counters.excludedSensitiveCount += 1;
          continue;
        }

        records.push({
          sourceType: 'file',
          sourceId: relPath,
          title: relPath,
          text,
          jumpTarget: `dev:${relPath}`,
          updatedAt: stat.mtime.toISOString()
        });
      }
    }
  }

  function collectDatabaseRecords(records, counters) {
    if (tableExists(db, 'office_docs')) {
      const docs = db.prepare('SELECT * FROM office_docs').all();
      for (const doc of docs) {
        const combined = `${doc.title || ''}\n${doc.category || ''}\n${doc.markdown || ''}`;
        if (isSensitive(`office_docs/${doc.title}`, combined)) {
          counters.excludedSensitiveCount += 1;
          continue;
        }
        records.push({
          sourceType: 'office_doc',
          sourceId: doc.id,
          title: doc.title || doc.id,
          text: combined,
          jumpTarget: `office:${doc.id}`,
          updatedAt: doc.updated_at || new Date().toISOString()
        });
      }
    }

    if (tableExists(db, 'calendar_events')) {
      const events = db.prepare('SELECT * FROM calendar_events').all();
      for (const ev of events) {
        const notes = ev.notes ?? ev.description ?? '';
        const datePart = ev.date_ymd ?? ev.start_at ?? '';
        const timePart = ev.start_time ?? '';
        const endPart = ev.end_time ?? '';
        const locPart = ev.location ?? '';
        const combined = `${ev.title || ''} ${notes} ${locPart} ${datePart} ${timePart} ${endPart}`.trim();
        if (isSensitive(`calendar_events/${ev.title}`, combined)) {
          counters.excludedSensitiveCount += 1;
          continue;
        }
        records.push({
          sourceType: 'calendar_event',
          sourceId: ev.id,
          title: ev.title || 'Calendar Event',
          text: combined,
          jumpTarget: `calendar:${ev.id}`,
          updatedAt: ev.updated_at || ev.created_at || new Date().toISOString()
        });
      }
    }

    if (tableExists(db, 'daily_tasks')) {
      const tasks = db.prepare('SELECT * FROM daily_tasks').all();
      for (const task of tasks) {
        const notes = task.notes ?? '';
        const dueDate = task.due_date ?? task.due_at ?? '';
        const dueTime = task.due_time ?? '';
        const status = task.status ?? (task.completed ? 'completed' : 'pending');
        const priority = task.priority ?? '';
        const combined = `${task.title || ''} ${notes} ${priority} ${status} ${dueDate} ${dueTime}`.trim();
        if (isSensitive(`daily_tasks/${task.title}`, combined)) {
          counters.excludedSensitiveCount += 1;
          continue;
        }
        records.push({
          sourceType: 'daily_task',
          sourceId: task.id,
          title: task.title || 'Task',
          text: combined,
          jumpTarget: `calendar:task:${task.id}`,
          updatedAt: task.updated_at || task.created_at || new Date().toISOString()
        });
      }
    }

    if (tableExists(db, 'clipboard_items')) {
      const clips = db.prepare('SELECT * FROM clipboard_items').all();
      for (const clip of clips) {
        if (clip.source_app === 'secrets-vault' || isSensitive(`clipboard/${clip.source_app || ''}`, clip.content || '')) {
          counters.excludedSensitiveCount += 1;
          continue;
        }
        records.push({
          sourceType: 'clipboard',
          sourceId: clip.id,
          title: `Clipboard (${clip.kind || 'text'})`,
          text: clip.content || '',
          jumpTarget: `clipboard:${clip.id}`,
          updatedAt: clip.updated_at || clip.created_at || new Date().toISOString()
        });
      }
    }

    if (tableExists(db, 'automation_runs')) {
      const runs = db.prepare('SELECT * FROM automation_runs').all();
      for (const run of runs) {
        const combined = `${run.prompt || ''}\n${run.intent || ''}\n${run.summary || ''}`.trim();
        if (isSensitive(`automation/${run.id}`, combined)) {
          counters.excludedSensitiveCount += 1;
          continue;
        }
        records.push({
          sourceType: 'automation',
          sourceId: run.id,
          title: run.prompt || run.intent || run.id,
          text: combined,
          jumpTarget: `automation:${run.id}`,
          updatedAt: run.completed_at || run.created_at || new Date().toISOString()
        });
      }
    }
  }

  function reindex() {
    const start = Date.now();
    const records = [];
    const counters = { excludedSensitiveCount: 0 };

    walkWorkspace(records, counters);
    collectDatabaseRecords(records, counters);

    const insertStmt = db.prepare(`
      INSERT INTO semantic_chunks (
        id, source_type, source_id, title, content, tokens_json, trigrams_json, jump_target, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let indexedCount = 0;
    db.exec('BEGIN');
    try {
      db.exec('DELETE FROM semantic_chunks');
      for (const rec of records) {
        const parts = splitChunks(rec.text);
        for (let i = 0; i < parts.length; i += 1) {
          const chunkText = parts[i];
          const combinedForIndex = `${rec.title}\n${chunkText}`;
          const { counts, total } = tokenize(combinedForIndex);
          const trigrams = extractTrigrams(combinedForIndex);
          const id = `chk_${crypto
            .createHash('sha1')
            .update(`${rec.sourceType}:${rec.sourceId}:${i}`)
            .digest('hex')
            .slice(0, 16)}`;
          insertStmt.run(
            id,
            rec.sourceType,
            rec.sourceId,
            rec.title,
            chunkText,
            JSON.stringify({ counts, total }),
            JSON.stringify(trigrams),
            rec.jumpTarget,
            rec.updatedAt
          );
          indexedCount += 1;
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const durationMs = Math.max(0, Date.now() - start);
    const result = {
      indexedCount,
      excludedSensitiveCount: counters.excludedSensitiveCount,
      durationMs
    };
    safeEmit('daily:recall_reindexed', result);
    return result;
  }

  function search(rawQuery, { limit = 20 } = {}) {
    const query = String(rawQuery || '').trim();
    const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
    if (!query) {
      return { query: '', hits: [] };
    }

    let rows = db.prepare('SELECT * FROM semantic_chunks').all();
    if (rows.length === 0) {
      reindex();
      rows = db.prepare('SELECT * FROM semantic_chunks').all();
    }
    if (rows.length === 0) {
      return { query, hits: [] };
    }

    const queryLower = query.toLowerCase();
    const { counts: qCounts } = tokenize(queryLower);
    const qTerms = Object.keys(qCounts);
    const qTrigrams = extractTrigrams(queryLower);
    const qTrigramSet = new Set(qTrigrams);

    const parsedDocs = [];
    const df = new Map();
    let totalDocLen = 0;

    for (const row of rows) {
      if (isSensitive(row.source_id, row.content)) continue;
      let tokObj;
      let trigrams;
      try {
        tokObj = JSON.parse(row.tokens_json);
      } catch {
        tokObj = { counts: {}, total: 0 };
      }
      try {
        trigrams = JSON.parse(row.trigrams_json);
      } catch {
        trigrams = [];
      }
      const counts = tokObj.counts || {};
      const docLen = Math.max(1, Number(tokObj.total) || 1);
      totalDocLen += docLen;
      for (const term of qTerms) {
        if ((counts[term] || 0) > 0) {
          df.set(term, (df.get(term) || 0) + 1);
        }
      }
      parsedDocs.push({
        row,
        counts,
        docLen,
        trigramSet: new Set(Array.isArray(trigrams) ? trigrams : [])
      });
    }

    const N = parsedDocs.length;
    if (N === 0) {
      return { query, hits: [] };
    }
    const avgdl = totalDocLen / N;
    const k1 = 1.5;
    const b = 0.75;

    const scored = [];
    for (const doc of parsedDocs) {
      let bm25 = 0;
      const matchedTerms = [];
      for (const term of qTerms) {
        const tf = doc.counts[term] || 0;
        if (tf <= 0) continue;
        matchedTerms.push(term);
        const termDf = df.get(term) || 0;
        const idf = Math.log(1 + (N - termDf + 0.5) / (termDf + 0.5));
        const denom = tf + k1 * (1 - b + b * (doc.docLen / avgdl));
        bm25 += idf * ((tf * (k1 + 1)) / denom);
      }

      let triMatches = 0;
      for (const tri of qTrigramSet) {
        if (doc.trigramSet.has(tri)) triMatches += 1;
      }
      const trigramSim = qTrigramSet.size > 0 ? triMatches / qTrigramSet.size : 0;

      const titleLower = String(doc.row.title || '').toLowerCase();
      const contentLower = String(doc.row.content || '').toLowerCase();
      const exactTitleBoost = titleLower.includes(queryLower) ? 0.5 : 0;
      const exactBodyBoost = contentLower.includes(queryLower) ? 0.35 : 0;

      const bm25Component = bm25 / (bm25 + 2.0);
      const score = Number((0.65 * bm25Component + 0.35 * trigramSim + exactTitleBoost + exactBodyBoost).toFixed(4));

      const hasValidMatch =
        matchedTerms.length > 0 ||
        exactTitleBoost > 0 ||
        exactBodyBoost > 0 ||
        trigramSim >= 0.55;

      if (!hasValidMatch || score <= 0) continue;

      scored.push({
        id: doc.row.id,
        sourceType: doc.row.source_type,
        sourceId: doc.row.source_id,
        title: doc.row.title,
        snippet: makeSnippet(doc.row.content, matchedTerms, query),
        score,
        matchedTerms,
        jumpTarget: doc.row.jump_target
      });
    }

    scored.sort((a, bHit) => bHit.score - a.score || a.title.localeCompare(bHit.title));
    return {
      query,
      hits: scored.slice(0, safeLimit)
    };
  }

  return {
    reindex,
    search
  };
}
