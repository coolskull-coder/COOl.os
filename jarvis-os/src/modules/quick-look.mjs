import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

const IMAGE_MIMES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon'],
  ['.bmp', 'image/bmp']
]);

const AUDIO_MIMES = new Map([
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.ogg', 'audio/ogg'],
  ['.flac', 'audio/flac'],
  ['.m4a', 'audio/mp4'],
  ['.aac', 'audio/aac']
]);

const TEXT_EXTS = new Set([
  '.txt', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py',
  '.html', '.htm', '.css', '.xml', '.yaml', '.yml', '.toml', '.ini',
  '.sh', '.ps1', '.sql', '.log', '.env', '.gitignore', '.gitattributes'
]);

const MAX_IMAGE_BYTES = Math.floor(1.5 * 1024 * 1024); // 1.5 MB
const MAX_TEXT_PREVIEW_BYTES = 256 * 1024;
const MAX_ARCHIVE_ENTRIES = 500;

function parseCsvRows(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
    if (rows.length >= 201) break;
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function listZipEntriesSafe(buf) {
  // Locate End of Central Directory (0x06054b50) from tail
  const minEocd = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw makeHttpError(400, 'BAD_REQUEST', 'Invalid ZIP archive: EOCD signature not found');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (cdOffset + cdSize > eocdOffset) {
    throw makeHttpError(400, 'BAD_REQUEST', 'Invalid ZIP archive: central directory bounds exceeded');
  }

  const cappedEntries = Math.min(totalEntries, MAX_ARCHIVE_ENTRIES);
  const entries = [];
  let cursor = cdOffset;

  for (let idx = 0; idx < cappedEntries && cursor + 46 <= cdOffset + cdSize; idx++) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) {
      break;
    }
    const methodNum = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const size = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd > buf.length) break;
    const name = buf.subarray(cursor + 46, nameEnd).toString('utf8');
    entries.push({
      name,
      size,
      compressedSize,
      isDirectory: name.endsWith('/'),
      method: methodNum === 0 ? 'store' : methodNum === 8 ? 'deflate' : `method-${methodNum}`
    });
    cursor = nameEnd + extraLen + commentLen;
  }

  return entries;
}

function looksBinary(buf) {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function createQuickLook({ workspaceDir, dev = null, archive = null } = {}) {
  function resolveSafePath(relPath) {
    if (dev && typeof dev.resolveSafe === 'function') {
      return dev.resolveSafe(relPath, { allowRoot: false });
    }
    if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0')) {
      throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Invalid workspace path');
    }
    const trimmed = relPath.trim();
    if (/^[a-zA-Z]:/.test(trimmed) || path.isAbsolute(trimmed) || trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
      throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Absolute or UNC paths are forbidden');
    }
    const root = fs.realpathSync(workspaceDir);
    const resolved = path.resolve(root, trimmed);
    const normResolved = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    const normRoot = process.platform === 'win32' ? root.toLowerCase() : root;
    if (normResolved === normRoot || !normResolved.startsWith(normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep)) {
      throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Path escapes workspace');
    }
    if (fs.existsSync(resolved)) {
      const real = fs.realpathSync(resolved);
      const normReal = process.platform === 'win32' ? real.toLowerCase() : real;
      if (!normReal.startsWith(normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep)) {
        throw makeHttpError(403, 'PATH_OUTSIDE_WORKSPACE', 'Symlink escapes workspace');
      }
    }
    return {
      absPath: resolved,
      realRoot: root,
      relPath: path.relative(root, resolved).split(path.sep).join('/')
    };
  }

  function preview(relPath) {
    const { absPath, relPath: normPath } = resolveSafePath(relPath);
    if (!fs.existsSync(absPath)) {
      throw makeHttpError(404, 'NOT_FOUND', `File not found: ${normPath}`);
    }
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      throw makeHttpError(400, 'BAD_REQUEST', `Path is not a file: ${normPath}`);
    }

    const name = path.basename(absPath);
    const ext = path.extname(name).toLowerCase();
    const size = stat.size;

    // 1. Image
    if (IMAGE_MIMES.has(ext)) {
      const mimeType = IMAGE_MIMES.get(ext);
      if (size > MAX_IMAGE_BYTES) {
        return {
          path: normPath,
          name,
          size,
          kind: 'image',
          mimeType,
          dataUrl: null,
          tooLarge: true,
          maxBytes: MAX_IMAGE_BYTES
        };
      }
      const buf = fs.readFileSync(absPath);
      return {
        path: normPath,
        name,
        size,
        kind: 'image',
        mimeType,
        dataUrl: `data:${mimeType};base64,${buf.toString('base64')}`,
        tooLarge: false
      };
    }

    // 2. Archive (.zip)
    if (ext === '.zip') {
      let entries;
      if (archive && typeof archive.listArchive === 'function') {
        const listed = archive.listArchive(normPath);
        entries = Array.isArray(listed?.entries) ? listed.entries : [];
      } else {
        const buf = fs.readFileSync(absPath);
        entries = listZipEntriesSafe(buf);
      }
      return {
        path: normPath,
        name,
        size,
        kind: 'archive',
        entryCount: entries.length,
        entries
      };
    }

    // 3. Audio
    if (AUDIO_MIMES.has(ext)) {
      return {
        path: normPath,
        name,
        size,
        kind: 'audio',
        mimeType: AUDIO_MIMES.get(ext),
        extension: ext.slice(1)
      };
    }

    // 4. PDF
    if (ext === '.pdf') {
      const buf = fs.readFileSync(absPath);
      const rawAscii = buf.toString('latin1');
      const matches = rawAscii.match(/\/Type\s*\/Page\b/g);
      return {
        path: normPath,
        name,
        size,
        kind: 'pdf',
        mimeType: 'application/pdf',
        pageEstimate: matches ? matches.length : 1,
        sha256: crypto.createHash('sha256').update(buf).digest('hex')
      };
    }

    const rawBuf = fs.readFileSync(absPath);
    const truncated = rawBuf.length > MAX_TEXT_PREVIEW_BYTES;
    const textSlice = truncated ? rawBuf.subarray(0, MAX_TEXT_PREVIEW_BYTES) : rawBuf;

    // 5. Markdown
    if (ext === '.md' || ext === '.markdown') {
      const content = textSlice.toString('utf8');
      return {
        path: normPath,
        name,
        size,
        kind: 'markdown',
        content,
        lineCount: content.split(/\r?\n/).length,
        truncated
      };
    }

    // 6. JSON
    if (ext === '.json') {
      const content = textSlice.toString('utf8');
      let pretty = content;
      let parsedValid = false;
      if (!truncated) {
        try {
          pretty = JSON.stringify(JSON.parse(content), null, 2);
          parsedValid = true;
        } catch {
          parsedValid = false;
        }
      }
      return {
        path: normPath,
        name,
        size,
        kind: 'json',
        content,
        pretty,
        parsedValid,
        lineCount: pretty.split(/\r?\n/).length,
        truncated
      };
    }

    // 7. CSV / TSV
    if (ext === '.csv' || ext === '.tsv') {
      const content = textSlice.toString('utf8');
      const delimiter = ext === '.tsv' ? '\t' : ',';
      const parsed = parseCsvRows(content, delimiter);
      const headers = parsed[0] || [];
      const rows = parsed.slice(1, 101);
      return {
        path: normPath,
        name,
        size,
        kind: 'csv',
        delimiter,
        headers,
        rows,
        rowCount: Math.max(0, parsed.length - 1),
        lineCount: content.split(/\r?\n/).length,
        truncated
      };
    }

    // 8. Text / Code vs Binary
    if (TEXT_EXTS.has(ext) || !looksBinary(rawBuf)) {
      const content = textSlice.toString('utf8');
      return {
        path: normPath,
        name,
        size,
        kind: 'text',
        language: ext ? ext.slice(1) : 'plain',
        content,
        lineCount: content.split(/\r?\n/).length,
        truncated
      };
    }

    return {
      path: normPath,
      name,
      size,
      kind: 'binary',
      mimeType: 'application/octet-stream',
      sha256: crypto.createHash('sha256').update(rawBuf).digest('hex'),
      hexPreview: rawBuf.subarray(0, 64).toString('hex')
    };
  }

  return {
    preview
  };
}
