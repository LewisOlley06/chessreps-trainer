import { Chess } from '/vendor/chess.js';
import { PIECE_SVGS } from './pieces.js';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'];

const BOARD_SIZE_STORAGE_KEY = 'chessrs_board_size';
const LEGACY_BOARD_SIZE_STORAGE_KEY = 'chessreps_board_size';
const MIN_BOARD_SIZE = 280;
const MAX_BOARD_SIZE = 860;

const CONVERGENCE_HIGHLIGHT_COLOR = 'rgba(34, 197, 94, 0.56)';
const CONVERGENCE_ARROW_COLOR = 'rgba(34, 197, 94, 0.86)';
const PUZZLE_UPLOAD_CHUNK_SIZE = 100;
const MAX_PUZZLE_FILE_BYTES = 25 * 1024 * 1024;
const TEXTAREA_PREVIEW_LIMIT = 500000;

/* ============================================================================
   PGN NUMERIC ANNOTATION GLYPHS ($ NOTATIONS)
   ============================================================================ */
const NAG_MAP = {
  1: { symbol: '!', label: 'Good move', category: 'good' },
  2: { symbol: '?', label: 'Mistake', category: 'mistake' },
  3: { symbol: '!!', label: 'Brilliant move', category: 'brilliant' },
  4: { symbol: '??', label: 'Blunder', category: 'blunder' },
  5: { symbol: '!?', label: 'Interesting move', category: 'interesting' },
  6: { symbol: '?!', label: 'Dubious move', category: 'dubious' },
  7: { symbol: '□', label: 'Forced move', category: 'other' },
  10: { symbol: '=', label: 'Equal position', category: 'other' },
  13: { symbol: '∞', label: 'Unclear position', category: 'other' },
  14: { symbol: '+=', label: 'White is slightly better', category: 'other' },
  15: { symbol: '=+', label: 'Black is slightly better', category: 'other' },
  16: { symbol: '±', label: 'White is clearly better', category: 'other' },
  17: { symbol: '∓', label: 'Black is clearly better', category: 'other' },
  18: { symbol: '+-', label: 'White is winning', category: 'other' },
  19: { symbol: '-+', label: 'Black is winning', category: 'other' },
  22: { symbol: '⨀', label: 'Zugzwang', category: 'other' },
  23: { symbol: '⨀', label: 'Zugzwang', category: 'other' },
  32: { symbol: '⟳', label: 'Development advantage', category: 'other' },
  33: { symbol: '⟳', label: 'Development advantage', category: 'other' },
  36: { symbol: '→', label: 'Initiative', category: 'other' },
  37: { symbol: '→', label: 'Initiative', category: 'other' },
  40: { symbol: '↑', label: 'Attack', category: 'other' },
  41: { symbol: '↑', label: 'Attack', category: 'other' },
  132: { symbol: '⇄', label: 'Counterplay', category: 'other' },
  133: { symbol: '⇄', label: 'Counterplay', category: 'other' },
  140: { symbol: '∆', label: 'With the idea', category: 'other' },
  142: { symbol: '⌓', label: 'Better is', category: 'other' },
  146: { symbol: 'N', label: 'Novelty', category: 'other' },
};

const SYMBOL_TO_NAG_NUM = {
  '!': 1,
  '?': 2,
  '!!': 3,
  '??': 4,
  '!?': 5,
  '?!': 6,
};

const MISTAKE_PRIORITY = {
  blunder: 3,
  mistake: 2,
  dubious: 1,
};

const ALL_NAG_PRIORITY = {
  blunder: 6,
  mistake: 5,
  dubious: 4,
  brilliant: 3,
  good: 2,
  interesting: 1,
  other: 0,
};

function parseNagToken(token) {
  if (token === null || token === undefined) return null;
  if (typeof token === 'object' && token.code && token.symbol) return token;

  let num = null;
  if (typeof token === 'number' && Number.isInteger(token) && token > 0) {
    num = token;
  } else {
    const raw = String(token).trim();
    if (!raw) return null;
    const dollarMatch = raw.match(/^\$(\d+)$/);
    if (dollarMatch) {
      num = Number(dollarMatch[1]);
    } else if (SYMBOL_TO_NAG_NUM[raw]) {
      num = SYMBOL_TO_NAG_NUM[raw];
    } else {
      return null;
    }
  }

  const info = NAG_MAP[num];
  if (info) {
    return {
      code: `$${num}`,
      num,
      symbol: info.symbol,
      label: info.label,
      category: info.category,
    };
  }
  return {
    code: `$${num}`,
    num,
    symbol: `$${num}`,
    label: `Annotation $${num}`,
    category: 'other',
  };
}

function addNagToSlot(nagsByPly, plyIdx, token) {
  if (plyIdx < 0) return;
  const parsed = parseNagToken(token);
  if (!parsed) return;
  if (!Array.isArray(nagsByPly[plyIdx])) {
    nagsByPly[plyIdx] = [];
  }
  if (!nagsByPly[plyIdx].some((n) => n.code === parsed.code)) {
    nagsByPly[plyIdx].push(parsed);
  }
}

function extractNagsFromPgnString(pgn, expectedMoveCount) {
  if (!pgn || typeof pgn !== 'string') return null;

  let cleaned = pgn
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/;[^\r\n]*/g, ' ');

  let prev;
  do {
    prev = cleaned;
    cleaned = cleaned.replace(/\([^()]*\)/g, ' ');
  } while (cleaned !== prev);

  const tokens = cleaned.trim().split(/\s+/).filter(Boolean);
  const extracted = [];
  let moveCount = 0;

  for (const tok of tokens) {
    if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(tok)) continue;
    if (/^\d+\.+$/.test(tok) || /^\.{2,}$/.test(tok)) continue;

    if (/^\$\d+$/.test(tok)) {
      addNagToSlot(extracted, moveCount - 1, tok);
      continue;
    }

    const glyphMatch = tok.match(/^(.+?)([!?]{1,2})$/);
    if (glyphMatch) {
      addNagToSlot(extracted, moveCount, glyphMatch[2]);
    }
    moveCount += 1;
  }

  return moveCount === expectedMoveCount ? extracted : null;
}

function normalizeNagMatrix(rawNags, moveCount) {
  const matrix = Array.from({ length: moveCount }, () => []);
  if (Array.isArray(rawNags)) {
    rawNags.forEach((entry, idx) => {
      if (idx >= moveCount || !entry) return;
      if (Array.isArray(entry)) {
        entry.forEach((tok) => addNagToSlot(matrix, idx, tok));
      } else {
        addNagToSlot(matrix, idx, entry);
      }
    });
  } else if (rawNags && typeof rawNags === 'object') {
    for (const [key, entry] of Object.entries(rawNags)) {
      const idx = Number(key);
      if (!Number.isInteger(idx) || idx < 0 || idx >= moveCount) continue;
      if (Array.isArray(entry)) {
        entry.forEach((tok) => addNagToSlot(matrix, idx, tok));
      } else {
        addNagToSlot(matrix, idx, entry);
      }
    }
  }
  return matrix;
}

function normalizeLine(rawLine) {
  const line = { ...rawLine };
  const rawMoves = Array.isArray(rawLine.moves) ? rawLine.moves : [];
  const rawFens = Array.isArray(rawLine.fens) ? rawLine.fens : [];

  const cleanMoves = [];
  const keptIndices = [];
  const nagsByPly = [];

  for (let i = 0; i < rawMoves.length; i++) {
    const rawMove = String(rawMoves[i] ?? '').trim();
    if (!rawMove) continue;

    if (/^\$\d+$/.test(rawMove) || SYMBOL_TO_NAG_NUM[rawMove]) {
      addNagToSlot(nagsByPly, cleanMoves.length - 1, rawMove);
      continue;
    }

    const parts = rawMove.split(/\s+/);
    let sanToken = parts[0];
    const inlineTokens = parts.slice(1);

    const glyphMatch = sanToken.match(/^(.+?)([!?]{1,2})$/);
    if (glyphMatch) {
      sanToken = glyphMatch[1];
      inlineTokens.unshift(glyphMatch[2]);
    }

    const newIdx = cleanMoves.length;
    cleanMoves.push(sanToken);
    keptIndices.push(i);

    for (const tok of inlineTokens) {
      addNagToSlot(nagsByPly, newIdx, tok);
    }
  }

  let cleanFens = rawFens;
  if (rawMoves.length !== cleanMoves.length && rawFens.length === rawMoves.length) {
    cleanFens = keptIndices.map((idx) => rawFens[idx]);
  }

  const externalNags = rawLine.nags ?? rawLine.moveNags ?? rawLine.annotations;
  const externalMatrix = normalizeNagMatrix(externalNags, cleanMoves.length);
  externalMatrix.forEach((arr, idx) => {
    arr.forEach((nag) => addNagToSlot(nagsByPly, idx, nag));
  });

  const hasAnyNag = nagsByPly.some((arr) => Array.isArray(arr) && arr.length > 0);
  if (!hasAnyNag && typeof rawLine.pgn === 'string') {
    const fromPgn = extractNagsFromPgnString(rawLine.pgn, cleanMoves.length);
    if (fromPgn) {
      fromPgn.forEach((arr, idx) => {
        if (Array.isArray(arr)) {
          arr.forEach((nag) => addNagToSlot(nagsByPly, idx, nag));
        }
      });
    }
  }

  line.moves = cleanMoves;
  line.fens = cleanFens;
  line.nags = Array.from({ length: cleanMoves.length }, (_, idx) => nagsByPly[idx] || []);
  return line;
}

function normalizePuzzle(rawPuzzle) {
  const moves = Array.isArray(rawPuzzle.moves) ? rawPuzzle.moves.map((m) => String(m).trim()) : [];
  const startFen = rawPuzzle.startFen || new Chess().fen();
  const setupFirstMove = Boolean(rawPuzzle.setupFirstMove);
  const playerColor = rawPuzzle.playerColor === 'black' ? 'black' : 'white';

  return {
    id: rawPuzzle.id,
    packId: rawPuzzle.packId,
    packName: rawPuzzle.packName || 'Uploaded Puzzles',
    externalId: rawPuzzle.externalId || null,
    name: rawPuzzle.name || `Puzzle #${rawPuzzle.id}`,
    startFen,
    moves,
    nags: normalizeNagMatrix(rawPuzzle.nags, moves.length),
    playerColor,
    setupFirstMove,
    rating: Number.isFinite(Number(rawPuzzle.rating)) && Number(rawPuzzle.rating) > 0
      ? Number(rawPuzzle.rating)
      : null,
    themes: rawPuzzle.themes || '',
    seen: Boolean(rawPuzzle.seen),
    shownAt: rawPuzzle.shownAt || null,
    completedAt: rawPuzzle.completedAt || null,
    status: rawPuzzle.status || 'unseen', // 'unseen' | 'solved' | 'skipped'
    passed: Boolean(rawPuzzle.passed),
    timeMs:
      rawPuzzle.timeMs !== null && rawPuzzle.timeMs !== undefined && Number.isFinite(Number(rawPuzzle.timeMs))
        ? Number(rawPuzzle.timeMs)
        : null,
  };
}

function getMoveNags(item, plyIndex) {
  if (!item || !Array.isArray(item.nags) || plyIndex < 0) return [];
  return item.nags[plyIndex] || [];
}

function getPrimaryMistakeNag(nags) {
  if (!Array.isArray(nags) || nags.length === 0) return null;
  let best = null;
  for (const nag of nags) {
    const p = MISTAKE_PRIORITY[nag.category] || 0;
    if (p > 0 && (!best || p > (MISTAKE_PRIORITY[best.category] || 0))) {
      best = nag;
    }
  }
  return best;
}

function getPrimaryNag(nags) {
  if (!Array.isArray(nags) || nags.length === 0) return null;
  let best = nags[0];
  for (let i = 1; i < nags.length; i++) {
    const curP = ALL_NAG_PRIORITY[nags[i].category] ?? 0;
    const bestP = ALL_NAG_PRIORITY[best.category] ?? 0;
    if (curP > bestP) best = nags[i];
  }
  return best;
}

function renderTextWithNagHtml(str) {
  const text = String(str ?? '');
  return text
    .split(/(\$\d{1,3})/g)
    .map((part) => {
      if (/^\$\d{1,3}$/.test(part)) {
        const nag = parseNagToken(part);
        if (nag) {
          const title = escapeHtml(`${nag.label} (${nag.code})`);
          return `<span class="move-nag nag-${nag.category}" title="${title}">${escapeHtml(nag.symbol)}</span>`;
        }
      }
      return escapeHtml(part);
    })
    .join('');
}

function getLineNagSearchText(line) {
  const parts = [];
  if (Array.isArray(line.nags)) {
    for (const arr of line.nags) {
      for (const nag of arr) {
        parts.push(nag.code, nag.symbol, nag.label, nag.category);
      }
    }
  }
  return parts.join(' ').toLowerCase();
}

function renderLineMistakeSummaryHtml(line) {
  if (!Array.isArray(line.nags)) return '';
  const counts = new Map();
  for (const arr of line.nags) {
    for (const nag of arr) {
      if (!MISTAKE_PRIORITY[nag.category]) continue;
      const existing = counts.get(nag.code) || { nag, count: 0 };
      existing.count += 1;
      counts.set(nag.code, existing);
    }
  }
  if (counts.size === 0) return '';

  const ordered = Array.from(counts.values()).sort(
    (a, b) => (MISTAKE_PRIORITY[b.nag.category] || 0) - (MISTAKE_PRIORITY[a.nag.category] || 0)
  );

  return ` <span class="line-nag-summary">${ordered
    .map(({ nag, count }) => {
      const label =
        count > 1 ? `${count} ${nag.label.toLowerCase()}s (${nag.code})` : `${nag.label} (${nag.code})`;
      const text = count > 1 ? `${nag.symbol}×${count}` : nag.symbol;
      return `<span class="move-nag nag-${nag.category}" title="${escapeHtml(label)}">${escapeHtml(text)}</span>`;
    })
    .join(' ')}</span>`;
}

/* ============================================================================
   PUZZLE PARSING (PGN WITH [FEN] & LICHESS / GENERIC CSV)
   ============================================================================ */
function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function getStartMoveMeta(fen) {
  const parts = String(fen || '').trim().split(/\s+/);
  const isBlack = parts[1] === 'b';
  const moveNum = Math.max(1, parseInt(parts[5], 10) || 1);
  return { isBlack, moveNum };
}

function normalizeFenFieldCount(fen) {
  const clean = String(fen || '').replace(/^\uFEFF/, '').trim();
  const parts = clean.split(/\s+/);
  if (parts.length === 4) return `${clean} 0 1`;
  if (parts.length === 5) return `${clean} 1`;
  return clean;
}

function applyFlexibleMove(chess, token) {
  const clean = String(token || '').trim();
  if (!clean) return null;
  if (/^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(clean)) {
    const moveObj = {
      from: clean.slice(0, 2).toLowerCase(),
      to: clean.slice(2, 4).toLowerCase(),
    };
    if (clean.length === 5) moveObj.promotion = clean[4].toLowerCase();
    try {
      return chess.move(moveObj);
    } catch {
      return null;
    }
  }
  try {
    return chess.move(clean);
  } catch {
    return null;
  }
}

function detectCsvDelimiter(line) {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch in counts) {
      counts[ch] += 1;
    }
  }
  if (counts['\t'] > counts[','] && counts['\t'] >= counts[';']) return '\t';
  if (counts[';'] > counts[','] && counts[';'] > counts['\t']) return ';';
  return ',';
}

function splitCsvRow(line, delimiter = ',') {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

function looksLikeCsvPuzzles(rawText, fileName = '') {
  const clean = String(rawText || '').replace(/^\uFEFF/, '');
  const firstLine = clean
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (!firstLine) return false;
  if (firstLine.startsWith('[')) return false;
  if (/\.csv$/i.test(fileName)) return true;

  const delim = detectCsvDelimiter(firstLine);
  const cols = splitCsvRow(firstLine, delim);
  if (/fen/i.test(firstLine) && /moves/i.test(firstLine)) return true;
  if (cols.length >= 2 && cols[0].split('/').length === 8) return true;
  if (cols.length >= 3 && cols[1].split('/').length === 8) return true;
  return false;
}

function parseCsvPuzzles(rawText, setupFirstMove) {
  const lines = String(rawText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return { puzzles: [], invalid: 0 };

  const delimiter = detectCsvDelimiter(lines[0]);
  const puzzles = [];
  let invalid = 0;
  let startRow = 0;

  let colMap = { id: 0, fen: 1, moves: 2, rating: 3, themes: 7 };
  if (/fen/i.test(lines[0]) && /moves/i.test(lines[0])) {
    const headers = splitCsvRow(lines[0], delimiter).map((h) => h.toLowerCase());
    const idx = (name, fallback) => {
      const found = headers.findIndex((h) => h === name);
      return found !== -1 ? found : fallback;
    };
    colMap = {
      id: idx('puzzleid', idx('id', -1)),
      fen: idx('fen', 1),
      moves: idx('moves', 2),
      rating: idx('rating', -1),
      themes: idx('themes', -1),
    };
    startRow = 1;
  } else {
    const sample = splitCsvRow(lines[0], delimiter);
    if (sample.length >= 2 && sample[0].split('/').length === 8) {
      colMap = { id: -1, fen: 0, moves: 1, rating: -1, themes: -1 };
    }
  }

  for (let i = startRow; i < lines.length; i++) {
    const cols = splitCsvRow(lines[i], delimiter);
    const fenRaw = cols[colMap.fen];
    const movesStr = cols[colMap.moves];
    if (!fenRaw || !movesStr) {
      invalid += 1;
      continue;
    }

    const fen = normalizeFenFieldCount(fenRaw);
    let chess;
    try {
      chess = new Chess(fen);
    } catch {
      invalid += 1;
      continue;
    }
    const startFen = chess.fen();

    const tokens = movesStr.split(/\s+/).filter(Boolean);
    const sanMoves = [];
    let valid = true;
    let playerColor = null;

    for (let mIdx = 0; mIdx < tokens.length; mIdx++) {
      let tok = tokens[mIdx]
        .replace(/[–−]/g, '-')
        .replace(/[!?]{1,2}$/, '');
      if (/^0-0-0([+#]?)$/.test(tok)) tok = `O-O-O${tok.slice(5)}`;
      else if (/^0-0([+#]?)$/.test(tok)) tok = `O-O${tok.slice(3)}`;

      if (setupFirstMove && mIdx === 1) {
        playerColor = chess.turn() === 'w' ? 'white' : 'black';
      } else if (!setupFirstMove && mIdx === 0) {
        playerColor = chess.turn() === 'w' ? 'white' : 'black';
      }

      const moved = applyFlexibleMove(chess, tok);
      if (!moved) {
        valid = false;
        break;
      }
      sanMoves.push(moved.san);
    }

    const minMoves = setupFirstMove ? 2 : 1;
    if (!valid || sanMoves.length < minMoves || !playerColor) {
      invalid += 1;
      continue;
    }

    const externalId = colMap.id >= 0 && cols[colMap.id] ? cols[colMap.id] : null;
    const ratingRaw = colMap.rating >= 0 ? Number(cols[colMap.rating]) : NaN;
    const themes = colMap.themes >= 0 ? cols[colMap.themes] || '' : '';

    puzzles.push({
      externalId,
      name: externalId ? `Puzzle ${externalId}` : `Puzzle #${puzzles.length + 1}`,
      startFen,
      moves: sanMoves,
      nags: sanMoves.map(() => []),
      playerColor,
      setupFirstMove: Boolean(setupFirstMove),
      rating: Number.isFinite(ratingRaw) && ratingRaw > 0 ? Math.round(ratingRaw) : null,
      themes,
    });
  }

  return { puzzles, invalid };
}

function splitPgnEntries(rawText) {
  const normalized = String(rawText || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const entries = [];
  let current = [];
  let hasMovetext = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const isHeader = /^\[[A-Za-z0-9_]+\s+".*"\]$/.test(trimmed);
    if (isHeader && hasMovetext) {
      entries.push(current.join('\n').trim());
      current = [line];
      hasMovetext = false;
      continue;
    }
    if (trimmed && !isHeader) {
      hasMovetext = true;
    }
    if (trimmed || current.length > 0) {
      current.push(line);
    }
  }
  if (current.join('\n').trim()) {
    entries.push(current.join('\n').trim());
  }
  return entries;
}

function parsePgnPuzzles(rawText, setupFirstMove) {
  const entries = splitPgnEntries(rawText);
  const puzzles = [];
  let invalid = 0;

  for (const entry of entries) {
    const headers = {};
    const headerRegex = /^\[([A-Za-z0-9_]+)\s+"((?:\\.|[^"\\])*)"\]\s*$/gm;
    let match;
    while ((match = headerRegex.exec(entry)) !== null) {
      headers[match[1].toLowerCase()] = match[2].replace(/\\"/g, '"');
    }

    let startFen;
    try {
      startFen = headers.fen
        ? new Chess(normalizeFenFieldCount(headers.fen)).fen()
        : new Chess().fen();
    } catch {
      invalid += 1;
      continue;
    }

    let movetext = entry
      .replace(/^\[[A-Za-z0-9_]+\s+"(?:\\.|[^"\\])*"\]\s*$/gm, ' ')
      .replace(/\{[^}]*\}/g, ' ')
      .replace(/;[^\r\n]*/g, ' ');

    let prev;
    do {
      prev = movetext;
      movetext = movetext.replace(/\([^()]*\)/g, ' ');
    } while (movetext !== prev);

    // Separate glued move numbers (e.g. "17...Kd7" or "1.e4"), NAGs, and trailing results
    movetext = movetext
      .replace(/(\d+\.+)(?=[^\s.\d])/g, '$1 ')
      .replace(/([^\s])(\$\d+)/g, '$1 $2')
      .replace(/([a-h1-8KQRNBO+#!?])(1-0|0-1|1\/2-1\/2|\*)(?=\s|$)/g, '$1 $2');

    const tokens = movetext.trim().split(/\s+/).filter(Boolean);
    const chess = new Chess(startFen);
    const sanMoves = [];
    const nagsByPly = [];
    let valid = true;
    let playerColor = null;

    for (const tok of tokens) {
      if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(tok)) continue;
      if (/^\d+\.+$/.test(tok) || /^\.{2,}$/.test(tok)) continue;

      if (/^\$\d+$/.test(tok)) {
        addNagToSlot(nagsByPly, sanMoves.length - 1, tok);
        continue;
      }

      let sanTok = tok.replace(/[–−]/g, '-');
      let trailingGlyph = null;
      const glyphMatch = sanTok.match(/^(.+?)([!?]{1,2})$/);
      if (glyphMatch) {
        sanTok = glyphMatch[1];
        trailingGlyph = glyphMatch[2];
      }

      if (/^0-0-0([+#]?)$/.test(sanTok)) sanTok = `O-O-O${sanTok.slice(5)}`;
      else if (/^0-0([+#]?)$/.test(sanTok)) sanTok = `O-O${sanTok.slice(3)}`;

      if (setupFirstMove && sanMoves.length === 1) {
        playerColor = chess.turn() === 'w' ? 'white' : 'black';
      } else if (!setupFirstMove && sanMoves.length === 0) {
        playerColor = chess.turn() === 'w' ? 'white' : 'black';
      }

      const moved = applyFlexibleMove(chess, sanTok);
      if (!moved) {
        valid = false;
        break;
      }
      const newIdx = sanMoves.length;
      sanMoves.push(moved.san);
      if (trailingGlyph) {
        addNagToSlot(nagsByPly, newIdx, trailingGlyph);
      }
    }

    const minMoves = setupFirstMove ? 2 : 1;
    if (!valid || sanMoves.length < minMoves || !playerColor) {
      invalid += 1;
      continue;
    }

    let externalId = headers.puzzleid || headers.lichessid || null;
    if (!externalId && headers.site) {
      const siteMatch = headers.site.match(/lichess\.org\/training\/([A-Za-z0-9]+)/i);
      if (siteMatch) externalId = siteMatch[1];
    }

    const eventName = headers.event && headers.event !== '?' ? headers.event : null;
    const vsName =
      headers.white && headers.black && headers.white !== '?' && headers.black !== '?'
        ? `${headers.white} vs ${headers.black}`
        : null;
    const name =
      eventName || vsName || (externalId ? `Puzzle ${externalId}` : `Puzzle #${puzzles.length + 1}`);

    const ratingRaw = Number(headers.rating || headers.puzzlerating);
    const nags = Array.from({ length: sanMoves.length }, (_, idx) =>
      (nagsByPly[idx] || []).map((n) => n.code)
    );

    puzzles.push({
      externalId,
      name,
      startFen,
      moves: sanMoves,
      nags,
      playerColor,
      setupFirstMove: Boolean(setupFirstMove),
      rating: Number.isFinite(ratingRaw) && ratingRaw > 0 ? Math.round(ratingRaw) : null,
      themes: headers.themes || '',
    });
  }

  return { puzzles, invalid };
}

function parseUploadedPuzzles(rawText, fileName, setupFirstMove) {
  const isCsv = looksLikeCsvPuzzles(rawText, fileName);
  const result = isCsv
    ? parseCsvPuzzles(rawText, setupFirstMove)
    : parsePgnPuzzles(rawText, setupFirstMove);
  return { ...result, format: isCsv ? 'CSV' : 'PGN' };
}

/* ============================================================================
   APP STATE & SESSION SNAPSHOTS (SHARED BOARD FOR OPENINGS & PUZZLES)
   ============================================================================ */
function createEmptySnapshot() {
  return {
    chess: new Chess(),
    moveIndex: 0,
    selectedSquare: null,
    legalTargets: [],
    lastMove: null,
    errorSquare: null,
    hintSquare: null,
    madeMistake: false,
    lineCompleted: false,
    arrows: [],
    highlights: new Map(),
  };
}

const state = {
  activeView: 'all',
  trainerMode: 'opening', // 'opening' | 'puzzle'
  cramMode: false,
  scopedCourseId: null,
  scopedCourseName: null,
  scopedLineId: null,
  queue: [],
  queueIndex: 0,
  courses: [],
  allLines: [],
  soundEnabled: true,

  // Puzzles data & session state
  puzzlePacks: [],
  allPuzzles: [],
  scopedPuzzlePackId: null,
  currentPuzzle: null,
  puzzleBackendAvailable: true,
  puzzleTimerAccumMs: 0,
  puzzleTimerStartedAt: null,
  puzzleTimerRunning: false,
  puzzleTimerInterval: null,

  // Saved inactive snapshot for switching between Openings & Puzzles
  openingSnapshot: createEmptySnapshot(),
  puzzleSnapshot: createEmptySnapshot(),

  // Active board session state (mirrored to whichever mode is currently active)
  chess: new Chess(),
  currentLine: null,
  moveIndex: 0,
  selectedSquare: null,
  legalTargets: [],
  lastMove: null,
  errorSquare: null,
  hintSquare: null,
  madeMistake: false,
  movesRememberedBeforeMistake: 0,
  lineCompleted: false,

  // Converging branches & visual board choices (opening mode only)
  convergingBranches: [],
  convergenceMoves: [],
  opponentTimer: null,

  // Piece drag-and-drop state
  drag: null,

  // User right-click annotations (arrows & highlighted squares)
  arrows: [],
  highlights: new Map(),
  arrowDrag: null,

  // Board resize drag state
  resizeDrag: null,
};

function getActiveItem() {
  return state.trainerMode === 'puzzle' ? state.currentPuzzle : state.currentLine;
}

function getActivePlayerColor() {
  if (state.trainerMode === 'puzzle') {
    return state.currentPuzzle ? state.currentPuzzle.playerColor : null;
  }
  return state.currentLine ? state.currentLine.courseColor : null;
}

function captureSnapshot() {
  return {
    chess: state.chess,
    moveIndex: state.moveIndex,
    selectedSquare: state.selectedSquare,
    legalTargets: [...state.legalTargets],
    lastMove: state.lastMove ? { ...state.lastMove } : null,
    errorSquare: state.errorSquare,
    hintSquare: state.hintSquare,
    madeMistake: state.madeMistake,
    lineCompleted: state.lineCompleted,
    arrows: [...state.arrows],
    highlights: new Map(state.highlights),
  };
}

function restoreSnapshot(snap) {
  state.chess = snap.chess;
  state.moveIndex = snap.moveIndex;
  state.selectedSquare = snap.selectedSquare;
  state.legalTargets = [...snap.legalTargets];
  state.lastMove = snap.lastMove ? { ...snap.lastMove } : null;
  state.errorSquare = snap.errorSquare;
  state.hintSquare = snap.hintSquare;
  state.madeMistake = snap.madeMistake;
  state.lineCompleted = snap.lineCompleted;
  state.arrows = [...snap.arrows];
  state.highlights = new Map(snap.highlights);
  state.drag = null;
  state.arrowDrag = null;
  hideDragGhost();
}

function ensureTrainerMode(targetMode) {
  if (state.trainerMode === targetMode) return;

  if (state.opponentTimer) {
    clearTimeout(state.opponentTimer);
    state.opponentTimer = null;
  }

  // Save outgoing session
  if (state.trainerMode === 'opening') {
    state.openingSnapshot = captureSnapshot();
  } else {
    pausePuzzleTimer();
    state.puzzleSnapshot = captureSnapshot();
  }

  // Swap mode & restore incoming session
  state.trainerMode = targetMode;
  if (targetMode === 'opening') {
    restoreSnapshot(state.openingSnapshot);
  } else {
    restoreSnapshot(state.puzzleSnapshot);
  }

  // Move shared #trainerWorkspace DOM node to the active view's mount host
  const workspace = document.getElementById('trainerWorkspace');
  const mount = document.getElementById(
    targetMode === 'puzzle' ? 'puzzleWorkspaceMount' : 'openingWorkspaceMount'
  );
  if (workspace && mount && workspace.parentElement !== mount) {
    mount.appendChild(workspace);
  }

  syncPanelChromeForMode();
}

function syncPanelChromeForMode() {
  const isPuzzle = state.trainerMode === 'puzzle';
  document.getElementById('renameCurrentLineBtn').classList.toggle('hidden', isPuzzle);
  document.getElementById('retryLineBtn').classList.toggle('hidden', isPuzzle);
  document.getElementById('skipPuzzleBtn').classList.toggle('hidden', !isPuzzle || state.lineCompleted);
  document.getElementById('movesBoxHeader').textContent = isPuzzle ? 'Puzzle Solution' : 'Line Progression';
  document.getElementById('nextLineBtn').textContent = isPuzzle ? 'Next Puzzle →' : 'Next Line →';

  document.getElementById('miniStat1Label').textContent = isPuzzle ? 'Completion %' : 'Line Pass Rate';
  document.getElementById('miniStat2Label').textContent = isPuzzle ? 'Avg Time' : 'Avg Remembered';
  document.getElementById('miniStat3Label').textContent = isPuzzle ? 'Timer' : 'SRS Interval';

  document.getElementById('boardTips').textContent = isPuzzle
    ? 'One-shot puzzle (shown once) • Drag or click pieces to solve • Timer pauses when you switch tabs'
    : 'Drag or click pieces to move • Right-click square to highlight • Right-drag to draw arrows (Shift/Ctrl/Alt for colors) • Drag bottom-right corner to resize';

  const evalBar = document.getElementById('evalBar');
  evalBar.classList.toggle('spoiler-hidden', isPuzzle && !state.lineCompleted);
  const activeColor = getActivePlayerColor();
  evalBar.classList.toggle('flipped', activeColor === 'black');
}

/* ============================================================================
   PUZZLE TIMER CONTROLS
   ============================================================================ */
function getPuzzleElapsedMs() {
  if (state.puzzleTimerRunning && state.puzzleTimerStartedAt !== null) {
    return state.puzzleTimerAccumMs + (Date.now() - state.puzzleTimerStartedAt);
  }
  return state.puzzleTimerAccumMs;
}

function updatePuzzleTimerDisplay() {
  if (state.trainerMode !== 'puzzle') return;
  document.getElementById('lineInterval').textContent = formatDuration(getPuzzleElapsedMs());
}

function startPuzzleTimer() {
  if (!state.currentPuzzle || state.lineCompleted || state.puzzleTimerRunning) return;
  state.puzzleTimerStartedAt = Date.now();
  state.puzzleTimerRunning = true;
  updatePuzzleTimerDisplay();
  if (!state.puzzleTimerInterval) {
    state.puzzleTimerInterval = setInterval(updatePuzzleTimerDisplay, 100);
  }
}

function pausePuzzleTimer() {
  if (state.puzzleTimerRunning && state.puzzleTimerStartedAt !== null) {
    state.puzzleTimerAccumMs += Date.now() - state.puzzleTimerStartedAt;
    state.puzzleTimerStartedAt = null;
    state.puzzleTimerRunning = false;
  }
  if (state.puzzleTimerInterval) {
    clearInterval(state.puzzleTimerInterval);
    state.puzzleTimerInterval = null;
  }
  updatePuzzleTimerDisplay();
}

function resetPuzzleTimer() {
  pausePuzzleTimer();
  state.puzzleTimerAccumMs = 0;
  state.puzzleTimerStartedAt = null;
  updatePuzzleTimerDisplay();
}

document.addEventListener('visibilitychange', () => {
  if (state.trainerMode !== 'puzzle' || !state.currentPuzzle || state.lineCompleted) return;
  if (document.hidden) {
    pausePuzzleTimer();
  } else if (state.activeView === 'puzzles' && isPlayerTurn()) {
    startPuzzleTimer();
  }
});

/* ============================================================================
1. REALISTIC WOODEN CHESS SOUND SYNTHESIZER (WEB AUDIO API)
   ============================================================================ */
const AudioContextClass = window.AudioContext || window.webkitAudioContext;
const audioCtx = new AudioContextClass();

const noiseBuffer = (() => {
  const length = Math.floor(audioCtx.sampleRate * 0.15);
  const buffer = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  return buffer;
})();

function triggerWoodImpact(startTime, { freqStart = 175, freqEnd = 68, clickFreq = 1050, gain = 0.42 } = {}) {
  const bodyOsc = audioCtx.createOscillator();
  const bodyFilter = audioCtx.createBiquadFilter();
  const bodyGain = audioCtx.createGain();

  bodyOsc.type = 'triangle';
  bodyOsc.frequency.setValueAtTime(freqStart, startTime);
  bodyOsc.frequency.exponentialRampToValueAtTime(freqEnd, startTime + 0.068);

  bodyFilter.type = 'lowpass';
  bodyFilter.frequency.setValueAtTime(520, startTime);

  bodyGain.gain.setValueAtTime(0.001, startTime);
  bodyGain.gain.linearRampToValueAtTime(gain, startTime + 0.004);
  bodyGain.gain.exponentialRampToValueAtTime(0.0008, startTime + 0.085);

  bodyOsc.connect(bodyFilter);
  bodyFilter.connect(bodyGain);
  bodyGain.connect(audioCtx.destination);

  bodyOsc.start(startTime);
  bodyOsc.stop(startTime + 0.09);

  const noise = audioCtx.createBufferSource();
  noise.buffer = noiseBuffer;

  const clickFilter = audioCtx.createBiquadFilter();
  clickFilter.type = 'bandpass';
  clickFilter.frequency.setValueAtTime(clickFreq, startTime);
  clickFilter.Q.setValueAtTime(2.6, startTime);

  const clickGain = audioCtx.createGain();
  clickGain.gain.setValueAtTime(gain * 0.85, startTime);
  clickGain.gain.exponentialRampToValueAtTime(0.0008, startTime + 0.024);

  noise.connect(clickFilter);
  clickFilter.connect(clickGain);
  clickGain.connect(audioCtx.destination);

  noise.start(startTime);
  noise.stop(startTime + 0.028);
}

function playChessSound(type) {
  if (!state.soundEnabled) return;
  if (audioCtx.state === 'suspended') audioCtx.resume();

  const now = audioCtx.currentTime;

  if (type === 'move') {
    triggerWoodImpact(now, { freqStart: 185, freqEnd: 72, clickFreq: 1020, gain: 0.42 });
  } else if (type === 'capture') {
    triggerWoodImpact(now, { freqStart: 240, freqEnd: 110, clickFreq: 1550, gain: 0.36 });
    triggerWoodImpact(now + 0.024, { freqStart: 155, freqEnd: 56, clickFreq: 880, gain: 0.52 });
  } else if (type === 'castle') {
    triggerWoodImpact(now, { freqStart: 185, freqEnd: 72, clickFreq: 1020, gain: 0.42 });
    triggerWoodImpact(now + 0.095, { freqStart: 170, freqEnd: 66, clickFreq: 960, gain: 0.38 });
  } else if (type === 'check') {
    triggerWoodImpact(now, { freqStart: 195, freqEnd: 74, clickFreq: 1150, gain: 0.44 });
    const ping = audioCtx.createOscillator();
    const pingGain = audioCtx.createGain();
    ping.type = 'sine';
    ping.frequency.setValueAtTime(987.77, now + 0.015);
    ping.frequency.setValueAtTime(1318.51, now + 0.075);
    pingGain.gain.setValueAtTime(0.14, now + 0.015);
    pingGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.24);
    ping.connect(pingGain);
    pingGain.connect(audioCtx.destination);
    ping.start(now + 0.015);
    ping.stop(now + 0.25);
  } else if (type === 'promote') {
    triggerWoodImpact(now, { freqStart: 190, freqEnd: 75, clickFreq: 1100, gain: 0.4 });
    const chime = audioCtx.createOscillator();
    const chimeGain = audioCtx.createGain();
    chime.type = 'triangle';
    chime.frequency.setValueAtTime(587.33, now + 0.03);
    chime.frequency.setValueAtTime(880, now + 0.11);
    chimeGain.gain.setValueAtTime(0.18, now + 0.03);
    chimeGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.32);
    chime.connect(chimeGain);
    chimeGain.connect(audioCtx.destination);
    chime.start(now + 0.03);
    chime.stop(now + 0.33);
  } else if (type === 'error') {
    triggerWoodImpact(now, { freqStart: 130, freqEnd: 58, clickFreq: 480, gain: 0.38 });
    triggerWoodImpact(now + 0.09, { freqStart: 112, freqEnd: 48, clickFreq: 410, gain: 0.35 });
  } else if (type === 'success') {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const t = now + idx * 0.075;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.14, t);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.36);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(t);
      osc.stop(t + 0.37);
    });
  }
}

function determineMoveSound(moveObj) {
  if (state.chess.inCheck()) return 'check';
  if (moveObj.promotion) return 'promote';
  if (moveObj.flags && (moveObj.flags.includes('k') || moveObj.flags.includes('q'))) return 'castle';
  if (moveObj.captured) return 'capture';
  return 'move';
}

/* ============================================================================
2. BOARD RESIZING (CHESS.COM STYLE CORNER DRAG)
   ============================================================================ */
function clampBoardSize(sizePx) {
  const viewportMax = Math.max(MIN_BOARD_SIZE, window.innerWidth - 84);
  return Math.round(Math.max(MIN_BOARD_SIZE, Math.min(MAX_BOARD_SIZE, viewportMax, sizePx)));
}

function applyBoardSize(sizePx, persist = false) {
  const clamped = clampBoardSize(sizePx);
  document.documentElement.style.setProperty('--board-size', `${clamped}px`);
  if (persist) {
    try {
      localStorage.setItem(BOARD_SIZE_STORAGE_KEY, String(clamped));
    } catch {
      // Ignore storage errors
    }
  }
}

function initBoardSize() {
  try {
    let saved = Number(localStorage.getItem(BOARD_SIZE_STORAGE_KEY));
    if (!saved || Number.isNaN(saved)) {
      const legacy = Number(localStorage.getItem(LEGACY_BOARD_SIZE_STORAGE_KEY));
      if (legacy && !Number.isNaN(legacy)) {
        saved = legacy;
        localStorage.setItem(BOARD_SIZE_STORAGE_KEY, String(legacy));
        localStorage.removeItem(LEGACY_BOARD_SIZE_STORAGE_KEY);
      }
    }
    if (saved && !Number.isNaN(saved)) {
      applyBoardSize(saved, false);
      return;
    }
  } catch {
    // Ignore storage errors
  }
  applyBoardSize(Math.min(520, window.innerWidth * 0.76), false);
}

window.addEventListener('resize', () => {
  const current = document.getElementById('boardContainer')?.getBoundingClientRect().width;
  if (current && current > 0) {
    applyBoardSize(current, false);
  }
});

/* ============================================================================
3. API & DATA SYNC
   ============================================================================ */
async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function refreshData(reloadQueue = false) {
  try {
    const [stats, courses, lines] = await Promise.all([
      api('/api/stats'),
      api('/api/courses'),
      api('/api/lines'),
    ]);

    state.courses = courses;
    state.allLines = lines.map(normalizeLine);

    document.getElementById('statDueLines').textContent = stats.dueLines;
    document.getElementById('statPassRate').textContent = `${stats.passRate}%`;
    document.getElementById('statAvgMoves').textContent = stats.avgMovesRemembered.toFixed(1);
    document.getElementById('statTotals').textContent = `${stats.totalLines} / ${stats.totalCourses}`;

    document.getElementById('navDueBadge').textContent = stats.dueLines;
    document.getElementById('navCoursesBadge').textContent = stats.totalCourses;
    document.getElementById('navLinesBadge').textContent = stats.totalLines;

    renderCourses();
    renderLinesTable();
    populateCourseFilter();

    if (reloadQueue && state.trainerMode === 'opening') {
      buildQueueAndStart();
    }
  } catch (err) {
    console.error('Failed to refresh opening data:', err);
  }

  await refreshPuzzles();
}

async function refreshPuzzles() {
  const noticeEl = document.getElementById('puzzleBackendNotice');
  try {
    const data = await api('/api/puzzles');
    state.puzzleBackendAvailable = true;
    state.puzzlePacks = Array.isArray(data.packs) ? data.packs : [];
    state.allPuzzles = Array.isArray(data.puzzles) ? data.puzzles.map(normalizePuzzle) : [];
    noticeEl.classList.add('hidden');
  } catch (err) {
    state.puzzleBackendAvailable = false;
    state.puzzlePacks = [];
    state.allPuzzles = [];
    noticeEl.textContent = `Puzzle endpoints not reachable (${err.message}). Add the /api/puzzles routes to server.js to enable uploads.`;
    noticeEl.classList.remove('hidden');
  }

  populatePuzzlePackFilter();
  updatePuzzleStatsUI();
  renderPuzzlePacks();
  syncPuzzleReadyCard();
}

/* ============================================================================
4. PUZZLE STATS, QUEUE & FLOW (STRICTLY ONE-SHOT)
   ============================================================================ */
function computePuzzleStats(puzzles) {
  const total = puzzles.length;
  let unseen = 0;
  let seen = 0;
  let solved = 0;
  let skipped = 0;
  let passed = 0;
  let timeSum = 0;
  let timeCount = 0;

  for (const p of puzzles) {
    if (p.seen) seen += 1;
    else unseen += 1;

    if (p.status === 'solved') {
      solved += 1;
      if (p.passed) passed += 1;
      if (typeof p.timeMs === 'number' && Number.isFinite(p.timeMs) && p.timeMs >= 0) {
        timeSum += p.timeMs;
        timeCount += 1;
      }
    } else if (p.status === 'skipped') {
      skipped += 1;
    }
  }

  const abandoned = Math.max(0, seen - solved - skipped);
  const completionRate = total > 0 ? Math.round((solved / total) * 100) : 0;
  const accuracyRate = solved > 0 ? Math.round((passed / solved) * 100) : 0;
  const avgTimeMs = timeCount > 0 ? timeSum / timeCount : null;

  return {
    total,
    unseen,
    seen,
    solved,
    skipped,
    abandoned,
    passed,
    completionRate,
    accuracyRate,
    avgTimeMs,
  };
}

function getScopedPuzzles() {
  if (state.scopedPuzzlePackId) {
    return state.allPuzzles.filter((p) => String(p.packId) === String(state.scopedPuzzlePackId));
  }
  return state.allPuzzles;
}

function getUnseenScopedPuzzles() {
  return getScopedPuzzles().filter((p) => !p.seen);
}

function updatePuzzleStatsUI() {
  const globalStats = computePuzzleStats(state.allPuzzles);
  const scopedStats = computePuzzleStats(getScopedPuzzles());

  document.getElementById('navPuzzlesBadge').textContent = globalStats.unseen;
  document.getElementById('statPuzzleCompletion').textContent = `${globalStats.completionRate}%`;
  document.getElementById('statPuzzleCompletionSub').textContent = `${globalStats.solved} / ${globalStats.total} solved`;
  document.getElementById('statPuzzleAvgTime').textContent = formatDuration(globalStats.avgTimeMs);

  document.getElementById('puzzleCompletionValue').textContent = `${scopedStats.completionRate}%`;
  document.getElementById('puzzleCompletionSub').textContent = `${scopedStats.solved} / ${scopedStats.total} solved`;
  document.getElementById('puzzleAvgTimeValue').textContent = formatDuration(scopedStats.avgTimeMs);
  document.getElementById('puzzleAvgTimeSub').textContent =
    scopedStats.solved > 0 ? `Across ${scopedStats.solved} completed` : 'No solved puzzles yet';
  document.getElementById('puzzleRemainingValue').textContent = String(scopedStats.unseen);
  document.getElementById('puzzleRemainingSub').textContent =
    `${scopedStats.skipped} skipped • ${scopedStats.abandoned} shown & unfinished`;
  document.getElementById('puzzleAccuracyValue').textContent = `${scopedStats.accuracyRate}%`;
  document.getElementById('puzzleAccuracySub').textContent = `${scopedStats.passed} solved without mistakes`;

  if (state.trainerMode === 'puzzle' && state.currentPuzzle) {
    document.getElementById('linePassRate').textContent = `${globalStats.completionRate}%`;
    document.getElementById('lineAvgMoves').textContent = formatDuration(globalStats.avgTimeMs);
    document.getElementById('queueCounter').textContent = `${scopedStats.unseen} unseen left`;
  }
}

function populatePuzzlePackFilter() {
  const select = document.getElementById('puzzlePackFilterSelect');
  const currentVal = state.scopedPuzzlePackId ? String(state.scopedPuzzlePackId) : '';
  select.innerHTML = '<option value="">All Puzzle Packs</option>';
  for (const pack of state.puzzlePacks) {
    const opt = document.createElement('option');
    opt.value = String(pack.id);
    opt.textContent = pack.name;
    select.appendChild(opt);
  }
  const stillExists = currentVal && state.puzzlePacks.some((p) => String(p.id) === currentVal);
  if (stillExists) {
    select.value = currentVal;
  } else {
    state.scopedPuzzlePackId = null;
    select.value = '';
  }
}

function renderPuzzlePacks() {
  const grid = document.getElementById('puzzlePacksGrid');
  grid.innerHTML = '';

  if (state.puzzlePacks.length === 0) {
    grid.innerHTML = `<div class="empty-card"><p>No puzzle packs uploaded yet. Click <strong>+ Upload Puzzles</strong> to import a PGN or CSV pack.</p></div>`;
    return;
  }

  for (const pack of state.puzzlePacks) {
    const packPuzzles = state.allPuzzles.filter((p) => String(p.packId) === String(pack.id));
    const stats = computePuzzleStats(packPuzzles);

    const card = document.createElement('div');
    card.className = 'course-card';
    card.innerHTML = `
      <div class="course-card-top">
        <div>
          <h3>${escapeHtml(pack.name)}</h3>
          <span class="muted">${stats.total} puzzles • ${stats.unseen} unseen</span>
        </div>
        <span class="due-pill ${stats.unseen > 0 ? 'due' : 'scheduled'}">
          ${stats.unseen > 0 ? `${stats.unseen} left` : 'Complete'}
        </span>
      </div>
      <div class="course-metrics">
        <div>
          <span class="mini-label">Completion %</span>
          <strong>${stats.completionRate}%</strong>
          <span class="muted">(${stats.solved}/${stats.total})</span>
        </div>
        <div>
          <span class="mini-label">Avg Time</span>
          <strong>${formatDuration(stats.avgTimeMs)}</strong>
        </div>
      </div>
      <div class="course-card-actions">
        <button class="btn btn-primary btn-sm start-pack-btn" ${stats.unseen === 0 ? 'disabled' : ''}>
          ${stats.unseen > 0 ? 'Solve Next' : 'All Shown'}
        </button>
        <button class="btn btn-danger btn-sm delete-pack-btn">Delete</button>
      </div>
    `;

    card.querySelector('.start-pack-btn').onclick = () => {
      state.scopedPuzzlePackId = pack.id;
      document.getElementById('puzzlePackFilterSelect').value = String(pack.id);
      updatePuzzleStatsUI();
      startNextUnseenPuzzle();
    };

    card.querySelector('.delete-pack-btn').onclick = async () => {
      if (!confirm(`Delete puzzle pack "${pack.name}" and all ${stats.total} puzzles?`)) return;
      try {
        await api(`/api/puzzle-packs/${pack.id}`, { method: 'DELETE' });
        if (String(state.scopedPuzzlePackId) === String(pack.id)) {
          state.scopedPuzzlePackId = null;
        }
        if (state.currentPuzzle && String(state.currentPuzzle.packId) === String(pack.id)) {
          resetPuzzleTimer();
          state.currentPuzzle = null;
        }
        await refreshPuzzles();
      } catch (err) {
        alert(err.message);
      }
    };

    grid.appendChild(card);
  }
}

function syncPuzzleReadyCard() {
  const readyCard = document.getElementById('puzzleReadyCard');
  const workspace = document.getElementById('trainerWorkspace');
  const startBtn = document.getElementById('startNextPuzzleBtn');
  const iconEl = document.getElementById('puzzleReadyIcon');
  const titleEl = document.getElementById('puzzleReadyTitle');
  const subEl = document.getElementById('puzzleReadySubtitle');

  if (state.activeView !== 'puzzles') return;

  if (state.currentPuzzle) {
    readyCard.classList.add('hidden');
    workspace.classList.remove('hidden');
    return;
  }

  workspace.classList.add('hidden');
  readyCard.classList.remove('hidden');

  const scopedStats = computePuzzleStats(getScopedPuzzles());
  if (scopedStats.total === 0) {
    iconEl.textContent = '🧩';
    titleEl.textContent = 'No puzzles uploaded yet';
    subEl.textContent = 'Upload a PGN or Lichess CSV file to start solving one-shot tactical puzzles.';
    startBtn.classList.add('hidden');
  } else if (scopedStats.unseen === 0) {
    iconEl.textContent = '✅';
    titleEl.textContent = 'Every puzzle has been shown';
    subEl.textContent = `Completion: ${scopedStats.completionRate}% (${scopedStats.solved}/${scopedStats.total} solved) • Avg time: ${formatDuration(scopedStats.avgTimeMs)}. Upload more puzzles to continue.`;
    startBtn.classList.add('hidden');
  } else {
    iconEl.textContent = '🧩';
    titleEl.textContent = `${scopedStats.unseen} unseen puzzle${scopedStats.unseen === 1 ? '' : 's'} ready`;
    subEl.textContent = 'Each puzzle is shown strictly once. Click below when you are ready — the timer starts on your turn.';
    startBtn.classList.remove('hidden');
  }
}

async function startNextUnseenPuzzle() {
  const unseen = getUnseenScopedPuzzles();
  if (unseen.length === 0) {
    resetPuzzleTimer();
    state.currentPuzzle = null;
    syncPuzzleReadyCard();
    return;
  }

  const nextPuzzle = unseen[0];
  ensureTrainerMode('puzzle');
  await loadPuzzleIntoBoard(nextPuzzle);
}

async function loadPuzzleIntoBoard(puzzle) {
  if (state.opponentTimer) {
    clearTimeout(state.opponentTimer);
    state.opponentTimer = null;
  }

  resetPuzzleTimer();
  state.currentPuzzle = puzzle;
  state.chess = new Chess(puzzle.startFen);
  state.moveIndex = 0;
  state.selectedSquare = null;
  state.legalTargets = [];
  state.lastMove = null;
  state.errorSquare = null;
  state.hintSquare = null;
  state.madeMistake = false;
  state.lineCompleted = false;
  state.drag = null;
  state.convergingBranches = [];
  state.convergenceMoves = [];
  clearAnnotations();
  hideDragGhost();

  // Immediately mark as seen locally and on backend so it can never be shown again
  puzzle.seen = true;
  if (!puzzle.shownAt) puzzle.shownAt = new Date().toISOString();
  api(`/api/puzzles/${puzzle.id}/shown`, { method: 'POST' }).catch((err) => {
    console.error('Failed to mark puzzle as shown:', err);
  });

  document.getElementById('puzzleReadyCard').classList.add('hidden');
  document.getElementById('trainerWorkspace').classList.remove('hidden');
  document.getElementById('nextLineBtn').classList.add('hidden');

  updatePanelLineHeader();
  updatePuzzleStatsUI();
  renderPuzzlePacks();
  syncPanelChromeForMode();
  renderBoard();
  renderMovePills();

  if (isPlayerTurn()) {
    setStatus(
      `Find the best move for ${puzzle.playerColor === 'white' ? 'White' : 'Black'}!`,
      'neutral'
    );
    startPuzzleTimer();
  } else {
    maybeAutoPlayOpponent();
  }
}

async function completeCurrentPuzzle(status) {
  if (!state.currentPuzzle || state.lineCompleted) return;
  if (state.opponentTimer) {
    clearTimeout(state.opponentTimer);
    state.opponentTimer = null;
  }

  pausePuzzleTimer();
  const elapsedMs = getPuzzleElapsedMs();
  const timeToSave = status === 'solved' ? Math.round(elapsedMs) : null;
  const passed = status === 'solved' && !state.madeMistake;

  state.lineCompleted = true;
  const puzzle = state.currentPuzzle;
  puzzle.seen = true;
  puzzle.status = status;
  puzzle.passed = passed;
  puzzle.timeMs = timeToSave;
  puzzle.completedAt = new Date().toISOString();

  document.getElementById('skipPuzzleBtn').classList.add('hidden');
  document.getElementById('evalBar').classList.remove('spoiler-hidden');

  if (status === 'solved') {
    playChessSound('success');
    const note = passed ? 'Clean solve!' : 'Solved (with mistakes/hint).';
    setStatus(`${note} Completed in ${formatDuration(timeToSave)}.`, passed ? 'success' : 'warning');
  } else {
    setStatus('Puzzle skipped — full solution revealed below. It will not show again.', 'error');
  }

  renderMovePills();
  updateEvalBar(state.chess.fen());
  updatePuzzleStatsUI();
  renderPuzzlePacks();

  const unseenAfter = getUnseenScopedPuzzles().length;
  const nextBtn = document.getElementById('nextLineBtn');
  if (unseenAfter > 0) {
    nextBtn.textContent = `Next Puzzle (${unseenAfter} left) →`;
    nextBtn.classList.remove('hidden');
  } else {
    nextBtn.textContent = 'Finish Set';
    nextBtn.classList.remove('hidden');
  }

  try {
    await api(`/api/puzzles/${puzzle.id}/complete`, {
      method: 'POST',
      body: JSON.stringify({
        status,
        passed,
        timeMs: timeToSave,
      }),
    });
  } catch (err) {
    console.error('Failed to save puzzle completion:', err);
  }
}

async function deletePuzzleById(puzzle, fromTrainer = false) {
  if (!confirm(`Delete puzzle "${puzzle.name}"?`)) return;
  try {
    await api(`/api/puzzles/${puzzle.id}`, { method: 'DELETE' });
    if (fromTrainer && state.currentPuzzle && state.currentPuzzle.id === puzzle.id) {
      resetPuzzleTimer();
      state.currentPuzzle = null;
    }
    await refreshPuzzles();
  } catch (err) {
    alert(err.message);
  }
}

/* ============================================================================
5. CONVERGING LINES, TRANSPOSITIONS & VISUAL CHOICE ARROWS (OPENINGS ONLY)
   ============================================================================ */
function normalizeFen(fen) {
  return String(fen).split(' ').slice(0, 4).join(' ');
}

function getScopedLinePool() {
  if (!state.currentLine) return [];
  if (state.scopedLineId) {
    return state.allLines.filter((l) => l.id === state.scopedLineId);
  }
  if (state.scopedCourseId) {
    return state.allLines.filter((l) => l.courseId === state.scopedCourseId);
  }
  return state.allLines.filter((l) => l.courseColor === state.currentLine.courseColor);
}

function getLineRecallRatio(line) {
  if (!line || !line.playerMoveCount || line.playerMoveCount <= 0) return 0;
  return Math.min(1, (line.avgMovesRemembered || 0) / line.playerMoveCount);
}

function compareLinesByNeedsWork(a, b) {
  if (a.isDue !== b.isDue) {
    return a.isDue ? -1 : 1;
  }
  if (a.passRate !== b.passRate) {
    return a.passRate - b.passRate;
  }
  const aEase = typeof a.easeFactor === 'number' ? a.easeFactor : 2.5;
  const bEase = typeof b.easeFactor === 'number' ? b.easeFactor : 2.5;
  if (Math.abs(aEase - bEase) > 0.001) {
    return aEase - bEase;
  }
  const aRecall = getLineRecallRatio(a);
  const bRecall = getLineRecallRatio(b);
  if (Math.abs(aRecall - bRecall) > 0.001) {
    return aRecall - bRecall;
  }
  if (a.repetitions !== b.repetitions) {
    return a.repetitions - b.repetitions;
  }
  if (a.intervalDays !== b.intervalDays) {
    return a.intervalDays - b.intervalDays;
  }
  return String(a.nextReviewAt || '').localeCompare(String(b.nextReviewAt || ''));
}

function pickBranchNeedingMostWork(branches) {
  if (!branches || branches.length === 0) return null;
  if (branches.length === 1) return branches[0];

  let candidates = branches;
  if (!state.cramMode) {
    const dueCandidates = branches.filter((b) => b.line.isDue);
    if (dueCandidates.length > 0) {
      candidates = dueCandidates;
    }
  }

  const sorted = [...candidates].sort((a, b) => compareLinesByNeedsWork(a.line, b.line));
  return sorted[0];
}

function findConvergingBranches() {
  if (state.trainerMode !== 'opening' || !state.currentLine || state.lineCompleted) return [];
  const currentNorm = normalizeFen(state.chess.fen());
  const pool = getScopedLinePool();
  const branches = [];

  for (const line of pool) {
    if (!Array.isArray(line.fens) || !Array.isArray(line.moves)) continue;

    let matchedIdx = -1;
    if (
      line.id === state.currentLine.id &&
      state.moveIndex < line.moves.length &&
      normalizeFen(line.fens[state.moveIndex]) === currentNorm
    ) {
      matchedIdx = state.moveIndex;
    } else {
      for (let i = 0; i < line.moves.length; i++) {
        if (normalizeFen(line.fens[i]) === currentNorm) {
          matchedIdx = i;
          break;
        }
      }
    }

    if (matchedIdx !== -1) {
      branches.push({
        line,
        moveIndex: matchedIdx,
        nextSan: line.moves[matchedIdx],
        isCurrent: line.id === state.currentLine.id,
      });
    }
  }

  return branches.sort((a, b) => compareLinesByNeedsWork(a.line, b.line));
}

function computeConvergenceMoves() {
  if (state.trainerMode !== 'opening') {
    state.convergenceMoves = [];
    return [];
  }

  const branches = findConvergingBranches();
  state.convergingBranches = branches;

  if (!isPlayerTurn() || state.lineCompleted || branches.length < 2) {
    state.convergenceMoves = [];
    return [];
  }

  const legalMoves = state.chess.moves({ verbose: true });
  const moveMap = new Map();

  for (const branch of branches) {
    const verboseMove = legalMoves.find((m) => m.san === branch.nextSan);
    if (!verboseMove) continue;
    const key = `${verboseMove.from}-${verboseMove.to}`;
    if (!moveMap.has(key)) {
      moveMap.set(key, {
        from: verboseMove.from,
        to: verboseMove.to,
        san: verboseMove.san,
        branch,
      });
    }
  }

  const distinctMoves = Array.from(moveMap.values());
  state.convergenceMoves = distinctMoves.length > 1 ? distinctMoves : [];
  return state.convergenceMoves;
}

function formatMoveLabelAtPly(san, plyIndex, startFen = null) {
  if (startFen) {
    const { isBlack, moveNum } = getStartMoveMeta(startFen);
    const totalHalfMoves = (isBlack ? 1 : 0) + plyIndex;
    const actualMoveNum = moveNum + Math.floor(totalHalfMoves / 2);
    return totalHalfMoves % 2 === 0 ? `${actualMoveNum}. ${san}` : `${actualMoveNum}... ${san}`;
  }
  const moveNum = Math.floor(plyIndex / 2) + 1;
  return plyIndex % 2 === 0 ? `${moveNum}. ${san}` : `${moveNum}... ${san}`;
}

function switchActiveLineToBranch(branch) {
  if (!branch || !branch.line) return;

  const targetLine = branch.line;
  if (targetLine.id !== state.currentLine.id) {
    const existingIdx = state.queue.findIndex((l) => l.id === targetLine.id);
    if (existingIdx !== -1 && existingIdx !== state.queueIndex) {
      state.queue.splice(existingIdx, 1);
      if (existingIdx < state.queueIndex) {
        state.queueIndex -= 1;
      }
      state.queue.splice(state.queueIndex, 0, targetLine);
    } else if (existingIdx === -1) {
      state.queue.splice(state.queueIndex, 0, targetLine);
    }
    state.currentLine = targetLine;
  }

  state.moveIndex = branch.moveIndex;
  updatePanelLineHeader();
  renderMovePills();
}

function updatePanelLineHeader() {
  if (state.trainerMode === 'puzzle') {
    const puzzle = state.currentPuzzle;
    if (!puzzle) return;

    const colorTag = document.getElementById('lineColorTag');
    colorTag.textContent = puzzle.playerColor;
    colorTag.className = `color-tag ${puzzle.playerColor}`;

    const ratingSuffix = puzzle.rating ? ` • ${puzzle.rating}` : '';
    document.getElementById('lineCourseTag').textContent = `${puzzle.packName}${ratingSuffix}`;
    document.getElementById('lineTitle').innerHTML = renderTextWithNagHtml(puzzle.name);
    updatePuzzleStatsUI();
    updatePuzzleTimerDisplay();
    return;
  }

  const line = state.currentLine;
  if (!line) return;

  const colorTag = document.getElementById('lineColorTag');
  colorTag.textContent = line.courseColor;
  colorTag.className = `color-tag ${line.courseColor}`;

  document.getElementById('lineCourseTag').textContent = line.courseName;
  document.getElementById('queueCounter').textContent = `${state.queueIndex + 1} / ${state.queue.length}`;
  document.getElementById('lineTitle').innerHTML = renderTextWithNagHtml(line.name);
  document.getElementById('linePassRate').textContent = `${line.passRate}%`;
  document.getElementById('lineAvgMoves').textContent = `${line.avgMovesRemembered.toFixed(1)} / ${line.playerMoveCount}`;
  document.getElementById('lineInterval').textContent =
    line.intervalDays > 0 ? `${line.intervalDays}d` : 'New';
}

/* ============================================================================
6. OPENING TRAINER QUEUE & TURN PROGRESSION
   ============================================================================ */
function buildQueueAndStart() {
  if (state.opponentTimer) {
    clearTimeout(state.opponentTimer);
    state.opponentTimer = null;
  }

  let pool = [...state.allLines];

  if (state.scopedLineId) {
    pool = pool.filter((l) => l.id === state.scopedLineId);
  } else if (state.scopedCourseId) {
    pool = pool.filter((l) => l.courseId === state.scopedCourseId);
    if (!state.cramMode) {
      pool = pool.filter((l) => l.isDue);
    }
  } else if (!state.cramMode) {
    pool = pool.filter((l) => l.isDue);
  }

  const contextLabel = document.getElementById('trainerContextLabel');
  const resetScopeBtn = document.getElementById('resetScopeBtn');
  if (state.scopedLineId && pool[0]) {
    contextLabel.textContent = `Practicing Single Line: ${pool[0].name}`;
    resetScopeBtn.classList.remove('hidden');
  } else if (state.scopedCourseId) {
    contextLabel.textContent = `Practicing Course: ${state.scopedCourseName}`;
    resetScopeBtn.classList.remove('hidden');
  } else {
    contextLabel.textContent = 'Practicing: ALL Courses';
    resetScopeBtn.classList.add('hidden');
  }

  document.getElementById('modeDueBtn').classList.toggle('active', !state.cramMode);
  document.getElementById('modeCramBtn').classList.toggle('active', state.cramMode);

  state.queue = pool;
  state.queueIndex = 0;

  if (state.queue.length === 0) {
    document.getElementById('trainerWorkspace').classList.add('hidden');
    document.getElementById('trainerEmptyState').classList.remove('hidden');
    state.currentLine = null;
    if (state.allLines.length === 0) {
      document.getElementById('emptyTitle').textContent = 'No opening lines uploaded yet';
      document.getElementById('emptySubtitle').textContent =
        'Upload your first PGN file to start drilling your opening repertoire.';
      document.getElementById('emptyCramBtn').classList.add('hidden');
    } else {
      document.getElementById('emptyTitle').textContent = 'All caught up!';
      document.getElementById('emptySubtitle').textContent =
        'Every due line has been reviewed. Switch to Practice All Lines to keep drilling.';
      document.getElementById('emptyCramBtn').classList.remove('hidden');
    }
    return;
  }

  document.getElementById('trainerEmptyState').classList.add('hidden');
  document.getElementById('trainerWorkspace').classList.remove('hidden');
  loadLineIntoBoard(state.queue[0]);
}

function loadLineIntoBoard(line) {
  if (state.opponentTimer) {
    clearTimeout(state.opponentTimer);
    state.opponentTimer = null;
  }

  state.currentLine = line;
  state.chess = new Chess();
  state.moveIndex = 0;
  state.selectedSquare = null;
  state.legalTargets = [];
  state.lastMove = null;
  state.errorSquare = null;
  state.hintSquare = null;
  state.madeMistake = false;
  state.movesRememberedBeforeMistake = 0;
  state.lineCompleted = false;
  state.drag = null;
  clearAnnotations();
  hideDragGhost();

  syncPanelChromeForMode();
  updatePanelLineHeader();

  document.getElementById('nextLineBtn').classList.add('hidden');

  const choices = computeConvergenceMoves();
  renderBoard();
  renderMovePills();
  updateEvalBar(state.chess.fen());

  if (isPlayerTurn()) {
    if (choices.length > 1) {
      setStatus(`Your turn — ${choices.length} choices available (highlighted in green)`, 'neutral');
    } else {
      setStatus('Your turn — play the repertoire move', 'neutral');
    }
  } else {
    maybeAutoPlayOpponent();
  }
}

function isPlayerTurn() {
  const color = getActivePlayerColor();
  if (!color) return false;
  const turn = state.chess.turn();
  return (color === 'white' && turn === 'w') || (color === 'black' && turn === 'b');
}

function executeOpponentMoveForCurrentItem(switchedLine = false) {
  const item = getActiveItem();
  if (!item || state.lineCompleted) return;

  const expectedSan = item.moves[state.moveIndex];
  const playedPly = state.moveIndex;
  let move = null;
  try {
    move = state.chess.move(expectedSan);
  } catch {
    move = null;
  }
  if (!move) return;

  state.lastMove = { from: move.from, to: move.to };
  state.moveIndex += 1;
  playChessSound(determineMoveSound(move));

  if (state.trainerMode === 'puzzle') {
    renderBoard();
    renderMovePills();

    if (state.moveIndex >= item.moves.length) {
      completeCurrentPuzzle('solved');
      return;
    }

    const playedNags = getMoveNags(item, playedPly);
    const mistakeNag = getPrimaryMistakeNag(playedNags);
    const moveLabel = formatMoveLabelAtPly(move.san, playedPly, item.startFen);

    if (mistakeNag) {
      setStatus(
        `Opponent played ${moveLabel}${mistakeNag.symbol} (${mistakeNag.label} ${mistakeNag.code}) — find the refutation!`,
        'warning'
      );
    } else {
      setStatus(`Opponent played ${moveLabel} — find the best move!`, 'neutral');
    }

    if (state.activeView === 'puzzles' && !document.hidden) {
      startPuzzleTimer();
    }
    return;
  }

  const choices = computeConvergenceMoves();
  renderBoard();
  renderMovePills();
  updateEvalBar(state.chess.fen());

  if (state.moveIndex >= item.moves.length) {
    completeCurrentLine();
    return;
  }

  const playedNags = getMoveNags(item, playedPly);
  const mistakeNag = getPrimaryMistakeNag(playedNags);
  const moveLabel = formatMoveLabelAtPly(move.san, playedPly);

  if (mistakeNag) {
    const choiceSuffix = choices.length > 1 ? ` • ${choices.length} choices in green` : '';
    setStatus(
      `Your turn — opponent played ${moveLabel}${mistakeNag.symbol} (${mistakeNag.label} ${mistakeNag.code})${choiceSuffix}`,
      'warning'
    );
  } else if (choices.length > 1) {
    setStatus(`Your turn — ${choices.length} choices available (highlighted in green)`, 'neutral');
  } else if (switchedLine) {
    const statNote = item.attempts > 0 ? `${item.passRate}% pass rate` : 'unpracticed';
    setStatus(`Your turn — opponent played ${moveLabel} (needs work: ${statNote})`, 'neutral');
  } else {
    setStatus('Your turn — play the repertoire move', 'neutral');
  }
}

function maybeAutoPlayOpponent() {
  const item = getActiveItem();
  if (!item || state.lineCompleted) return;

  if (state.moveIndex >= item.moves.length) {
    state.convergenceMoves = [];
    renderAnnotations();
    if (state.trainerMode === 'puzzle') {
      completeCurrentPuzzle('solved');
    } else {
      completeCurrentLine();
    }
    return;
  }

  if (!isPlayerTurn()) {
    let switchedLine = false;
    if (state.trainerMode === 'opening') {
      const branches = findConvergingBranches();
      const bestBranch = pickBranchNeedingMostWork(branches);
      switchedLine = Boolean(bestBranch && bestBranch.line.id !== state.currentLine.id);
      if (bestBranch) {
        switchActiveLineToBranch(bestBranch);
      }
      state.convergenceMoves = [];
      renderAnnotations();
    }

    setStatus('Opponent playing...', 'neutral');
    const delay = state.trainerMode === 'puzzle' ? 350 : 280;
    state.opponentTimer = setTimeout(() => {
      state.opponentTimer = null;
      executeOpponentMoveForCurrentItem(switchedLine);
    }, delay);
  }
}

/* ============================================================================
7. MOVE VALIDATION & EXECUTION
   ============================================================================ */
function attemptPlayerMove(from, to) {
  const movingPiece = state.chess.get(from);
  const isPromotion =
    movingPiece &&
    movingPiece.type === 'p' &&
    ((movingPiece.color === 'w' && to[1] === '8') || (movingPiece.color === 'b' && to[1] === '1'));

  if (isPromotion) {
    showPromotionPicker(from, to, movingPiece.color);
    return;
  }

  executePlayerMove(from, to, undefined);
}

function executePlayerMove(from, to, promotion) {
  const item = getActiveItem();
  if (!item) return;

  const expectedSan = item.moves[state.moveIndex];
  const branchesAtCurrentPos = state.trainerMode === 'opening' ? findConvergingBranches() : [];

  let attempt;
  try {
    attempt = state.chess.move({ from, to, promotion });
  } catch {
    return;
  }
  if (!attempt) return;

  if (state.trainerMode === 'puzzle') {
    if (attempt.san === expectedSan) {
      state.selectedSquare = null;
      state.legalTargets = [];
      state.errorSquare = null;
      state.hintSquare = null;
      state.lastMove = { from: attempt.from, to: attempt.to };
      state.moveIndex += 1;

      playChessSound(determineMoveSound(attempt));
      renderBoard();
      renderMovePills();

      if (state.moveIndex >= item.moves.length) {
        completeCurrentPuzzle('solved');
      } else {
        setStatus('Correct! Opponent responding...', 'success');
        maybeAutoPlayOpponent();
      }
    } else {
      state.chess.undo();
      state.madeMistake = true;
      state.selectedSquare = null;
      state.legalTargets = [];
      state.errorSquare = to;

      playChessSound('error');
      setStatus(`Not the best move (${attempt.san}) — keep looking or use Hint`, 'error');
      renderBoard();

      const boardEl = document.getElementById('chessboard');
      boardEl.classList.remove('shake');
      void boardEl.offsetWidth;
      boardEl.classList.add('shake');

      setTimeout(() => {
        state.errorSquare = null;
        renderBoard();
      }, 650);
    }
    return;
  }

  // Opening Trainer move validation
  const matchingBranches = branchesAtCurrentPos.filter((b) => b.nextSan === attempt.san);
  let matchedBranch = null;

  if (matchingBranches.length > 0) {
    matchedBranch = pickBranchNeedingMostWork(matchingBranches);
  } else if (attempt.san === expectedSan) {
    matchedBranch = {
      line: state.currentLine,
      moveIndex: state.moveIndex,
    };
  }

  if (matchedBranch) {
    if (matchedBranch.line.id !== state.currentLine.id) {
      switchActiveLineToBranch(matchedBranch);
    }

    if (!state.madeMistake) {
      state.movesRememberedBeforeMistake += 1;
    }
    state.selectedSquare = null;
    state.legalTargets = [];
    state.errorSquare = null;
    state.hintSquare = null;
    state.lastMove = { from: attempt.from, to: attempt.to };
    state.moveIndex += 1;
    state.convergenceMoves = [];

    playChessSound(determineMoveSound(attempt));
    renderBoard();
    renderMovePills();
    updateEvalBar(state.chess.fen());

    if (state.moveIndex >= state.currentLine.moves.length) {
      completeCurrentLine();
    } else {
      maybeAutoPlayOpponent();
    }
  } else {
    state.chess.undo();
    state.madeMistake = true;
    state.selectedSquare = null;
    state.legalTargets = [];
    state.errorSquare = to;

    playChessSound('error');
    setStatus(`Incorrect move (${attempt.san}) — try again or use Hint`, 'error');
    renderBoard();

    const boardEl = document.getElementById('chessboard');
    boardEl.classList.remove('shake');
    void boardEl.offsetWidth;
    boardEl.classList.add('shake');

    setTimeout(() => {
      state.errorSquare = null;
      renderBoard();
    }, 650);
  }
}

function showPromotionPicker(from, to, color) {
  const overlay = document.getElementById('promotionOverlay');
  overlay.innerHTML = '';
  overlay.classList.remove('hidden');

  for (const promo of ['q', 'r', 'b', 'n']) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'promo-choice';
    btn.innerHTML = PIECE_SVGS[`${color}${promo.toUpperCase()}`];
    btn.onclick = () => {
      overlay.classList.add('hidden');
      executePlayerMove(from, to, promo);
    };
    overlay.appendChild(btn);
  }
}

async function completeCurrentLine() {
  state.lineCompleted = true;
  state.convergenceMoves = [];
  renderAnnotations();

  const passed = !state.madeMistake;
  playChessSound('success');

  const remembered = Math.min(state.currentLine.playerMoveCount, state.movesRememberedBeforeMistake);

  if (passed) {
    setStatus('Line mastered! Perfect recall.', 'success');
  } else {
    setStatus(
      `Line finished (${remembered}/${state.currentLine.playerMoveCount} moves before mistake). Scheduled for quick re-review.`,
      'error'
    );
  }

  document.getElementById('nextLineBtn').classList.remove('hidden');

  try {
    const updated = await api(`/api/lines/${state.currentLine.id}/review`, {
      method: 'POST',
      body: JSON.stringify({
        passed,
        movesRemembered: remembered,
      }),
    });

    document.getElementById('linePassRate').textContent = `${updated.passRate}%`;
    document.getElementById('lineAvgMoves').textContent = `${updated.avgMovesRemembered.toFixed(1)} / ${state.currentLine.playerMoveCount}`;
    document.getElementById('lineInterval').textContent =
      updated.intervalDays > 0 ? `${updated.intervalDays}d` : '10m';

    await refreshData(false);
  } catch (err) {
    console.error(err);
  }
}

/* ============================================================================
8. COORDINATE HELPERS, DRAG-AND-DROP, AND CHESS.COM ARROWS / HIGHLIGHTS
   ============================================================================ */
function getSquareFromPoint(clientX, clientY) {
  const boardEl = document.getElementById('chessboard');
  if (!boardEl) return null;
  const rect = boardEl.getBoundingClientRect();
  if (
    clientX < rect.left ||
    clientX > rect.right ||
    clientY < rect.top ||
    clientY > rect.bottom
  ) {
    return null;
  }
  const col = Math.min(7, Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * 8)));
  const row = Math.min(7, Math.max(0, Math.floor(((clientY - rect.top) / rect.height) * 8)));

  const flipped = getActivePlayerColor() === 'black';
  const fileIdx = flipped ? 7 - col : col;
  const rankIdx = flipped ? 7 - row : row;
  return `${FILES[fileIdx]}${RANKS[rankIdx]}`;
}

function getAnnotationColor(e, isArrow) {
  if (e.shiftKey) return isArrow ? 'rgba(34, 197, 94, 0.85)' : 'rgba(34, 197, 94, 0.65)';
  if (e.ctrlKey || e.metaKey) return isArrow ? 'rgba(59, 130, 246, 0.85)' : 'rgba(59, 130, 246, 0.65)';
  if (e.altKey) return isArrow ? 'rgba(234, 179, 8, 0.85)' : 'rgba(234, 179, 8, 0.65)';
  return isArrow ? 'rgba(255, 170, 0, 0.86)' : 'rgba(235, 97, 80, 0.72)';
}

function clearAnnotations() {
  if (state.arrows.length === 0 && state.highlights.size === 0 && !state.arrowDrag) return;
  state.arrows = [];
  state.highlights.clear();
  state.arrowDrag = null;
  renderAnnotations();
}

function squareToViewBoxCoords(sq) {
  const flipped = getActivePlayerColor() === 'black';
  const fileIdx = FILES.indexOf(sq[0]);
  const rankIdx = RANKS.indexOf(sq[1]);
  const col = flipped ? 7 - fileIdx : fileIdx;
  const row = flipped ? 7 - rankIdx : rankIdx;
  return {
    col,
    row,
    cx: col * 100 + 50,
    cy: row * 100 + 50,
  };
}

function buildStraightArrowPolygon(x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 10) return '';

  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;

  const startOffset = 28;
  const headLen = 40;
  const headHalfW = 27;
  const shaftHalfW = 10.5;

  const sx = x1 + ux * startOffset;
  const sy = y1 + uy * startOffset;
  const nx = x2 - ux * headLen;
  const ny = y2 - uy * headLen;

  const pts = [
    [sx + px * shaftHalfW, sy + py * shaftHalfW],
    [nx + px * shaftHalfW, ny + py * shaftHalfW],
    [nx + px * headHalfW, ny + py * headHalfW],
    [x2, y2],
    [nx - px * headHalfW, ny - py * headHalfW],
    [nx - px * shaftHalfW, ny - py * shaftHalfW],
    [sx - px * shaftHalfW, sy - py * shaftHalfW],
  ];

  return pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
}

function renderArrowSvgElement(fromSq, toSq, color, isPreview = false) {
  const from = squareToViewBoxCoords(fromSq);
  const to = squareToViewBoxCoords(toSq);
  const dCol = to.col - from.col;
  const dRow = to.row - from.row;
  const opacityAttr = isPreview ? '0.58' : '0.88';

  const isKnightMove =
    (Math.abs(dCol) === 2 && Math.abs(dRow) === 1) ||
    (Math.abs(dCol) === 1 && Math.abs(dRow) === 2);

  if (isKnightMove) {
    const elbowX = Math.abs(dCol) === 2 ? to.cx : from.cx;
    const elbowY = Math.abs(dCol) === 2 ? from.cy : to.cy;

    const dx1 = elbowX - from.cx;
    const dy1 = elbowY - from.cy;
    const len1 = Math.hypot(dx1, dy1);
    const sx = from.cx + (dx1 / len1) * 26;
    const sy = from.cy + (dy1 / len1) * 26;

    const dx2 = to.cx - elbowX;
    const dy2 = to.cy - elbowY;
    const len2 = Math.hypot(dx2, dy2);
    const ux2 = dx2 / len2;
    const uy2 = dy2 / len2;
    const px2 = -uy2;
    const py2 = ux2;

    const headLen = 38;
    const headHalfW = 26;
    const nx = to.cx - ux2 * headLen;
    const ny = to.cy - uy2 * headLen;

    const headPts = [
      `${to.cx.toFixed(1)},${to.cy.toFixed(1)}`,
      `${(nx + px2 * headHalfW).toFixed(1)},${(ny + py2 * headHalfW).toFixed(1)}`,
      `${(nx - px2 * headHalfW).toFixed(1)},${(ny - py2 * headHalfW).toFixed(1)}`,
    ].join(' ');

    return `
      <g opacity="${opacityAttr}">
        <polyline
          points="${sx.toFixed(1)},${sy.toFixed(1)} ${elbowX.toFixed(1)},${elbowY.toFixed(1)} ${nx.toFixed(1)},${ny.toFixed(1)}"
          fill="none"
          stroke="${color.replace(/[\d.]+\)$/, '1)')}"
          stroke-width="21"
          stroke-linejoin="round"
          stroke-linecap="butt"
        />
        <polygon points="${headPts}" fill="${color.replace(/[\d.]+\)$/, '1)')}" />
      </g>
    `;
  }

  const polyPoints = buildStraightArrowPolygon(from.cx, from.cy, to.cx, to.cy);
  if (!polyPoints) return '';
  return `<polygon points="${polyPoints}" fill="${color}" opacity="${opacityAttr}" />`;
}

function renderAnnotations() {
  const svg = document.getElementById('boardAnnotations');
  if (!svg) return;

  let markup = '';

  const showConvergence =
    state.trainerMode === 'opening' &&
    isPlayerTurn() &&
    !state.lineCompleted &&
    state.convergenceMoves.length > 1;

  if (showConvergence) {
    const highlightedTargets = new Set();
    for (const choice of state.convergenceMoves) {
      if (!highlightedTargets.has(choice.to)) {
        highlightedTargets.add(choice.to);
        const { col, row } = squareToViewBoxCoords(choice.to);
        markup += `<rect x="${col * 100}" y="${row * 100}" width="100" height="100" fill="${CONVERGENCE_HIGHLIGHT_COLOR}" />`;
      }
    }
  }

  for (const [sq, color] of state.highlights.entries()) {
    const { col, row } = squareToViewBoxCoords(sq);
    markup += `<rect x="${col * 100}" y="${row * 100}" width="100" height="100" fill="${color}" />`;
  }

  if (state.arrowDrag && state.arrowDrag.currentSq === state.arrowDrag.startSq) {
    const { col, row } = squareToViewBoxCoords(state.arrowDrag.startSq);
    const previewColor = getAnnotationColor(state.arrowDrag.modifiers, false);
    markup += `<rect x="${col * 100}" y="${row * 100}" width="100" height="100" fill="${previewColor}" opacity="0.75" />`;
  }

  if (showConvergence) {
    for (const choice of state.convergenceMoves) {
      markup += renderArrowSvgElement(choice.from, choice.to, CONVERGENCE_ARROW_COLOR, false);
    }
  }

  for (const arrow of state.arrows) {
    markup += renderArrowSvgElement(arrow.from, arrow.to, arrow.color, false);
  }

  if (
    state.arrowDrag &&
    state.arrowDrag.currentSq &&
    state.arrowDrag.currentSq !== state.arrowDrag.startSq
  ) {
    const arrowColor = getAnnotationColor(state.arrowDrag.modifiers, true);
    markup += renderArrowSvgElement(
      state.arrowDrag.startSq,
      state.arrowDrag.currentSq,
      arrowColor,
      true
    );
  }

  svg.innerHTML = markup;
}

function showDragGhost(pieceKey, clientX, clientY) {
  const ghost = document.getElementById('dragGhost');
  const boardRect = document.getElementById('chessboard').getBoundingClientRect();
  const sqSize = boardRect.width / 8;

  ghost.style.width = `${sqSize}px`;
  ghost.style.height = `${sqSize}px`;
  ghost.style.left = `${clientX}px`;
  ghost.style.top = `${clientY}px`;
  ghost.innerHTML = PIECE_SVGS[pieceKey] || '';
  ghost.classList.remove('hidden');
}

function updateDragGhostPosition(clientX, clientY) {
  const ghost = document.getElementById('dragGhost');
  ghost.style.left = `${clientX}px`;
  ghost.style.top = `${clientY}px`;
}

function hideDragGhost() {
  const ghost = document.getElementById('dragGhost');
  if (ghost) {
    ghost.classList.add('hidden');
    ghost.innerHTML = '';
  }
}

/* ============================================================================
9. BOARD & UI RENDERING
   ============================================================================ */
function renderBoard() {
  const boardEl = document.getElementById('chessboard');
  boardEl.innerHTML = '';

  const flipped = getActivePlayerColor() === 'black';
  const ranks = flipped ? [...RANKS].reverse() : RANKS;
  const files = flipped ? [...FILES].reverse() : FILES;

  const activeItem = getActiveItem();
  const lastMoveNags =
    state.lastMove && state.moveIndex > 0 ? getMoveNags(activeItem, state.moveIndex - 1) : [];
  const lastMoveBadge = getPrimaryNag(lastMoveNags);

  ranks.forEach((rank, rIdx) => {
    files.forEach((file, fIdx) => {
      const sq = `${file}${rank}`;
      const isLight = (FILES.indexOf(file) + RANKS.indexOf(rank)) % 2 === 0;

      const sqDiv = document.createElement('div');
      sqDiv.className = `square ${isLight ? 'light' : 'dark'}`;
      sqDiv.dataset.square = sq;

      if (state.selectedSquare === sq) sqDiv.classList.add('selected');
      if (state.lastMove && (state.lastMove.from === sq || state.lastMove.to === sq)) {
        sqDiv.classList.add('last-move');
      }
      if (state.errorSquare === sq) sqDiv.classList.add('error-flash');
      if (state.hintSquare === sq) sqDiv.classList.add('hint-flash');
      if (state.drag && state.drag.isDragging && state.drag.fromSq === sq) {
        sqDiv.classList.add('dragging-origin');
      }
      if (state.drag && state.drag.isDragging && state.drag.hoverSq === sq) {
        sqDiv.classList.add('drag-over');
      }

      if (fIdx === 0) {
        const rankLabel = document.createElement('span');
        rankLabel.className = 'coord-rank';
        rankLabel.textContent = rank;
        sqDiv.appendChild(rankLabel);
      }
      if (rIdx === 7) {
        const fileLabel = document.createElement('span');
        fileLabel.className = 'coord-file';
        fileLabel.textContent = file;
        sqDiv.appendChild(fileLabel);
      }

      const piece = state.chess.get(sq);
      if (piece) {
        const key = `${piece.color}${piece.type.toUpperCase()}`;
        sqDiv.insertAdjacentHTML('beforeend', PIECE_SVGS[key]);
      }

      if (lastMoveBadge && state.lastMove && state.lastMove.to === sq) {
        const badge = document.createElement('span');
        badge.className = `square-nag nag-${lastMoveBadge.category}`;
        badge.textContent = lastMoveBadge.symbol;
        badge.title = `${lastMoveBadge.label} (${lastMoveBadge.code})`;
        sqDiv.appendChild(badge);
      }

      if (state.legalTargets.includes(sq)) {
        const marker = document.createElement('div');
        marker.className = piece ? 'legal-ring' : 'legal-dot';
        sqDiv.appendChild(marker);
      }

      boardEl.appendChild(sqDiv);
    });
  });

  renderAnnotations();
}

function renderMovePills() {
  const container = document.getElementById('movePills');
  container.innerHTML = '';
  const item = getActiveItem();
  if (!item) return;

  const isPuzzleSkipped =
    state.trainerMode === 'puzzle' && item.status === 'skipped' && state.lineCompleted;
  const startFen = state.trainerMode === 'puzzle' ? item.startFen : null;
  const meta = startFen ? getStartMoveMeta(startFen) : { isBlack: false, moveNum: 1 };

  item.moves.forEach((san, idx) => {
    const pill = document.createElement('span');
    const totalHalfMoves = (meta.isBlack ? 1 : 0) + idx;
    const actualMoveNum = meta.moveNum + Math.floor(totalHalfMoves / 2);
    let prefix = '';
    if (totalHalfMoves % 2 === 0) {
      prefix = `${actualMoveNum}. `;
    } else if (idx === 0) {
      prefix = `${actualMoveNum}... `;
    }

    if (idx < state.moveIndex || isPuzzleSkipped) {
      const nags = getMoveNags(item, idx);
      const primary = getPrimaryNag(nags);
      pill.className = primary ? `move-pill nag-pill-${primary.category}` : 'move-pill';
      if (isPuzzleSkipped && idx >= state.moveIndex) {
        pill.classList.add('revealed-move');
      }
      pill.appendChild(document.createTextNode(`${prefix}${san}`));

      for (const nag of nags) {
        const nagSpan = document.createElement('span');
        nagSpan.className = `move-nag nag-${nag.category}`;
        nagSpan.textContent = nag.symbol;
        nagSpan.title = `${nag.label} (${nag.code})`;
        pill.appendChild(nagSpan);
      }
    } else {
      pill.className = 'move-pill hidden-move';
      pill.textContent = `${prefix}?`;
    }
    container.appendChild(pill);
  });
}

async function updateEvalBar(fen) {
  if (state.trainerMode === 'puzzle' && !state.lineCompleted) return;
  try {
    const { evalCp, mateIn } = await api(`/api/eval?fen=${encodeURIComponent(fen)}`);
    let whitePercent = 50;
    let label = '0.0';

    if (mateIn !== null && mateIn !== undefined) {
      whitePercent = mateIn > 0 ? 100 : 0;
      label = `M${Math.abs(mateIn)}`;
    } else {
      const pawns = evalCp / 100;
      whitePercent = Math.max(4, Math.min(96, 50 + 50 * (2 / (1 + Math.exp(-0.38 * pawns)) - 1)));
      label = `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
    }

    document.getElementById('evalFillWhite').style.height = `${whitePercent}%`;
    document.getElementById('evalScoreTop').textContent = label;
    document.getElementById('evalScoreBottom').textContent = label;
  } catch {
    // Keep last bar position if eval request is interrupted
  }
}

function setStatus(text, tone) {
  const banner = document.getElementById('statusBanner');
  banner.textContent = text;
  banner.className = 'status-banner';
  if (tone === 'success') banner.classList.add('success');
  if (tone === 'error') banner.classList.add('error');
  if (tone === 'warning') banner.classList.add('warning');
}

/* ============================================================================
10. COURSES & ALL LINES VIEWS (WITH RENAME & DELETE)
   ============================================================================ */
async function renameCourse(course) {
  const nextName = prompt('Rename opening / course:', course.name);
  if (!nextName || !nextName.trim() || nextName.trim() === course.name) return;

  await api(`/api/courses/${course.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ name: nextName.trim() }),
  });

  if (state.scopedCourseId === course.id) {
    state.scopedCourseName = nextName.trim();
  }
  await refreshData(false);
  if (state.currentLine && state.currentLine.courseId === course.id) {
    state.currentLine.courseName = nextName.trim();
    if (state.trainerMode === 'opening') updatePanelLineHeader();
  }
}

async function renameLine(line) {
  const nextName = prompt('Rename opening line:', line.name);
  if (!nextName || !nextName.trim() || nextName.trim() === line.name) return;

  await api(`/api/lines/${line.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ name: nextName.trim() }),
  });

  await refreshData(false);
  if (state.currentLine && state.currentLine.id === line.id) {
    state.currentLine.name = nextName.trim();
    if (state.trainerMode === 'opening') updatePanelLineHeader();
  }
}

async function deleteLineById(line, fromTrainer = false) {
  if (!confirm(`Delete line "${line.name}"?`)) return;

  await api(`/api/lines/${line.id}`, { method: 'DELETE' });

  if (state.scopedLineId === line.id) {
    state.scopedLineId = null;
  }

  await refreshData(false);

  if (fromTrainer && state.trainerMode === 'opening') {
    state.queue = state.queue.filter((l) => l.id !== line.id);
    if (state.queueIndex >= state.queue.length) {
      state.queueIndex = 0;
    }
    if (state.queue.length > 0) {
      loadLineIntoBoard(state.queue[state.queueIndex]);
    } else {
      buildQueueAndStart();
    }
  }
}

function renderCourses() {
  const grid = document.getElementById('coursesGrid');
  grid.innerHTML = '';

  if (state.courses.length === 0) {
    grid.innerHTML = `<div class="empty-card"><p>No PGN courses uploaded yet. Click <strong>+ Upload PGN Course</strong> to add one.</p></div>`;
    return;
  }

  for (const c of state.courses) {
    const card = document.createElement('div');
    card.className = 'course-card';
    card.innerHTML = `
      <div class="course-card-top">
        <div>
          <h3>${escapeHtml(c.name)}</h3>
          <span class="muted">${c.lineCount} lines • ${c.dueCount} due</span>
        </div>
        <span class="color-tag ${c.color}">${c.color}</span>
      </div>
      <div class="course-metrics">
        <div>
          <span class="mini-label">Pass Rate</span>
          <strong>${c.passRate}%</strong>
        </div>
        <div>
          <span class="mini-label">Avg Moves Remembered</span>
          <strong>${c.avgMovesRemembered.toFixed(1)}</strong>
        </div>
      </div>
      <div class="course-card-actions">
        <button class="btn btn-primary btn-sm practice-course-btn">Practice</button>
        <button class="btn btn-secondary btn-sm rename-course-btn">Rename</button>
        <button class="btn btn-danger btn-sm delete-course-btn">Delete</button>
      </div>
    `;

    card.querySelector('.practice-course-btn').onclick = () => {
      state.scopedCourseId = c.id;
      state.scopedCourseName = c.name;
      state.scopedLineId = null;
      state.cramMode = c.dueCount === 0;
      switchView('all');
      buildQueueAndStart();
    };

    card.querySelector('.rename-course-btn').onclick = () => renameCourse(c);

    card.querySelector('.delete-course-btn').onclick = async () => {
      if (!confirm(`Delete course "${c.name}" and all ${c.lineCount} lines?`)) return;
      await api(`/api/courses/${c.id}`, { method: 'DELETE' });
      if (state.scopedCourseId === c.id) {
        state.scopedCourseId = null;
        state.scopedCourseName = null;
      }
      await refreshData(true);
    };

    grid.appendChild(card);
  }
}

function populateCourseFilter() {
  const select = document.getElementById('courseFilterSelect');
  const currentVal = select.value;
  select.innerHTML = '<option value="">All Courses</option>';
  for (const c of state.courses) {
    const opt = document.createElement('option');
    opt.value = String(c.id);
    opt.textContent = `${c.name} (${c.color})`;
    select.appendChild(opt);
  }
  select.value = currentVal;
}

function renderLinesTable() {
  const tbody = document.getElementById('linesTableBody');
  const courseFilter = document.getElementById('courseFilterSelect').value;
  const query = document.getElementById('lineSearchInput').value.trim().toLowerCase();

  let filtered = state.allLines;
  if (courseFilter) {
    filtered = filtered.filter((l) => String(l.courseId) === courseFilter);
  }
  if (query) {
    filtered = filtered.filter(
      (l) =>
        l.name.toLowerCase().includes(query) ||
        l.moves.join(' ').toLowerCase().includes(query) ||
        l.courseName.toLowerCase().includes(query) ||
        getLineNagSearchText(l).includes(query)
    );
  }

  tbody.innerHTML = '';
  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="muted">No matching opening lines found.</td></tr>`;
    return;
  }

  for (const line of filtered) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><span class="color-tag ${line.courseColor}">${line.courseColor}</span></td>
      <td><strong>${renderTextWithNagHtml(line.name)}</strong>${renderLineMistakeSummaryHtml(line)}</td>
      <td>${escapeHtml(line.courseName)}</td>
      <td><strong>${line.passRate}%</strong> <span class="muted">(${line.passes}/${line.attempts})</span></td>
      <td><strong>${line.avgMovesRemembered.toFixed(1)}</strong> / ${line.playerMoveCount}</td>
      <td><span class="due-pill ${line.isDue ? 'due' : 'scheduled'}">${line.isDue ? 'Due Now' : `${line.intervalDays}d`}</span></td>
      <td>
        <div class="table-actions">
          <button class="btn btn-secondary btn-sm practice-line-btn">Practice</button>
          <button class="btn btn-secondary btn-sm rename-line-btn">Rename</button>
          <button class="btn btn-danger btn-sm delete-line-btn">Delete</button>
        </div>
      </td>
    `;

    tr.querySelector('.practice-line-btn').onclick = () => {
      state.scopedLineId = line.id;
      state.scopedCourseId = null;
      switchView('all');
      buildQueueAndStart();
    };

    tr.querySelector('.rename-line-btn').onclick = () => renameLine(line);
    tr.querySelector('.delete-line-btn').onclick = () => deleteLineById(line, false);

    tbody.appendChild(tr);
  }
}

function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${viewName}`);
  });

  if (viewName === 'puzzles') {
    ensureTrainerMode('puzzle');
    syncPuzzleReadyCard();
    if (state.currentPuzzle) {
      updatePanelLineHeader();
      renderBoard();
      renderMovePills();
      if (!state.lineCompleted && isPlayerTurn() && !document.hidden) {
        startPuzzleTimer();
      } else if (!state.lineCompleted && !isPlayerTurn()) {
        maybeAutoPlayOpponent();
      }
    }
  } else if (viewName === 'all') {
    ensureTrainerMode('opening');
    const workspace = document.getElementById('trainerWorkspace');
    if (state.currentLine) {
      document.getElementById('trainerEmptyState').classList.add('hidden');
      workspace.classList.remove('hidden');
      updatePanelLineHeader();
      computeConvergenceMoves();
      renderBoard();
      renderMovePills();
      updateEvalBar(state.chess.fen());
      if (!state.lineCompleted && !isPlayerTurn()) {
        maybeAutoPlayOpponent();
      }
    } else {
      buildQueueAndStart();
    }
  } else {
    pausePuzzleTimer();
    if (state.opponentTimer) {
      clearTimeout(state.opponentTimer);
      state.opponentTimer = null;
    }
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ============================================================================
11. POINTER INTERACTIONS (DRAG PIECES, CLICK MOVE, RIGHT-CLICK ARROWS, RESIZE)
   ============================================================================ */
const boardContainer = document.getElementById('boardContainer');
const resizeHandle = document.getElementById('boardResizeHandle');

boardContainer.addEventListener('contextmenu', (e) => {
  e.preventDefault();
});

boardContainer.addEventListener('dragstart', (e) => {
  e.preventDefault();
});

resizeHandle.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const rect = boardContainer.getBoundingClientRect();
  state.resizeDrag = {
    startX: e.clientX,
    startY: e.clientY,
    startSize: rect.width,
  };
  resizeHandle.classList.add('active');
});

boardContainer.addEventListener('pointerdown', (e) => {
  if (e.target === resizeHandle) return;
  if (!document.getElementById('promotionOverlay').classList.contains('hidden')) return;

  if (e.button === 2) {
    e.preventDefault();
    const startSq = getSquareFromPoint(e.clientX, e.clientY);
    if (!startSq) return;
    state.arrowDrag = {
      startSq,
      currentSq: startSq,
      modifiers: { shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey },
    };
    renderAnnotations();
    return;
  }

  if (e.button !== 0) return;
  clearAnnotations();

  if (!getActiveItem() || state.lineCompleted || !isPlayerTurn()) return;

  const sq = getSquareFromPoint(e.clientX, e.clientY);
  if (!sq) return;

  if (state.selectedSquare && state.legalTargets.includes(sq)) {
    attemptPlayerMove(state.selectedSquare, sq);
    return;
  }

  if (
    state.trainerMode === 'opening' &&
    !state.selectedSquare &&
    state.convergenceMoves.length > 1
  ) {
    const matchingChoices = state.convergenceMoves.filter((c) => c.to === sq);
    if (matchingChoices.length === 1) {
      attemptPlayerMove(matchingChoices[0].from, matchingChoices[0].to);
      return;
    }
  }

  const piece = state.chess.get(sq);
  const myTurnColor = getActivePlayerColor() === 'white' ? 'w' : 'b';

  if (piece && piece.color === myTurnColor) {
    const wasAlreadySelected = state.selectedSquare === sq;
    state.selectedSquare = sq;
    const moves = state.chess.moves({ square: sq, verbose: true });
    state.legalTargets = moves.map((m) => m.to);

    state.drag = {
      fromSq: sq,
      pieceKey: `${piece.color}${piece.type.toUpperCase()}`,
      startX: e.clientX,
      startY: e.clientY,
      isDragging: false,
      hoverSq: sq,
      wasAlreadySelected,
    };

    renderBoard();
  } else {
    state.selectedSquare = null;
    state.legalTargets = [];
    renderBoard();
  }
});

window.addEventListener('pointermove', (e) => {
  if (state.resizeDrag) {
    const delta = Math.max(
      e.clientX - state.resizeDrag.startX,
      e.clientY - state.resizeDrag.startY
    );
    applyBoardSize(state.resizeDrag.startSize + delta, false);
    return;
  }

  if (state.drag) {
    const dist = Math.hypot(e.clientX - state.drag.startX, e.clientY - state.drag.startY);
    if (!state.drag.isDragging && dist > 5) {
      state.drag.isDragging = true;
      showDragGhost(state.drag.pieceKey, e.clientX, e.clientY);
      renderBoard();
    }
    if (state.drag.isDragging) {
      updateDragGhostPosition(e.clientX, e.clientY);
      const hoverSq = getSquareFromPoint(e.clientX, e.clientY);
      if (hoverSq !== state.drag.hoverSq) {
        state.drag.hoverSq = hoverSq;
        renderBoard();
      }
    }
  }

  if (state.arrowDrag) {
    const sq = getSquareFromPoint(e.clientX, e.clientY);
    if (sq && sq !== state.arrowDrag.currentSq) {
      state.arrowDrag.currentSq = sq;
      renderAnnotations();
    }
  }
});

window.addEventListener('pointerup', (e) => {
  if (state.resizeDrag) {
    const rect = boardContainer.getBoundingClientRect();
    applyBoardSize(rect.width, true);
    resizeHandle.classList.remove('active');
    state.resizeDrag = null;
    return;
  }

  if (state.drag && e.button === 0) {
    const dragInfo = state.drag;
    state.drag = null;
    hideDragGhost();

    if (dragInfo.isDragging) {
      const dropSq = getSquareFromPoint(e.clientX, e.clientY);
      if (dropSq && state.legalTargets.includes(dropSq)) {
        attemptPlayerMove(dragInfo.fromSq, dropSq);
      } else if (dropSq === dragInfo.fromSq) {
        renderBoard();
      } else {
        state.selectedSquare = null;
        state.legalTargets = [];
        renderBoard();
      }
    } else if (dragInfo.wasAlreadySelected) {
      state.selectedSquare = null;
      state.legalTargets = [];
      renderBoard();
    }
  }

  if (state.arrowDrag && e.button === 2) {
    const { startSq, currentSq, modifiers } = state.arrowDrag;
    const endSq = getSquareFromPoint(e.clientX, e.clientY) || currentSq || startSq;
    state.arrowDrag = null;

    if (endSq === startSq) {
      const color = getAnnotationColor(modifiers, false);
      if (state.highlights.get(startSq) === color) {
        state.highlights.delete(startSq);
      } else {
        state.highlights.set(startSq, color);
      }
    } else {
      const color = getAnnotationColor(modifiers, true);
      const existingIdx = state.arrows.findIndex(
        (a) => a.from === startSq && a.to === endSq && a.color === color
      );
      if (existingIdx !== -1) {
        state.arrows.splice(existingIdx, 1);
      } else {
        state.arrows = state.arrows.filter((a) => !(a.from === startSq && a.to === endSq));
        state.arrows.push({ from: startSq, to: endSq, color });
      }
    }

    renderAnnotations();
  }
});

/* ============================================================================
12. NAVIGATION, PUZZLE CONTROLS & UPLOAD MODALS
   ============================================================================ */
document.querySelectorAll('.nav-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    switchView(btn.dataset.view);
  });
});

document.getElementById('brandHome').addEventListener('click', () => {
  state.scopedCourseId = null;
  state.scopedLineId = null;
  switchView('all');
  buildQueueAndStart();
});

document.getElementById('modeDueBtn').addEventListener('click', () => {
  state.cramMode = false;
  buildQueueAndStart();
});

document.getElementById('modeCramBtn').addEventListener('click', () => {
  state.cramMode = true;
  buildQueueAndStart();
});

document.getElementById('resetScopeBtn').addEventListener('click', () => {
  state.scopedCourseId = null;
  state.scopedCourseName = null;
  state.scopedLineId = null;
  buildQueueAndStart();
});

document.getElementById('emptyCramBtn').addEventListener('click', () => {
  state.cramMode = true;
  buildQueueAndStart();
});

document.getElementById('hintBtn').addEventListener('click', () => {
  const item = getActiveItem();
  if (!item || state.lineCompleted || !isPlayerTurn()) return;
  const expectedSan = item.moves[state.moveIndex];
  const legal = state.chess.moves({ verbose: true });
  const match = legal.find((m) => m.san === expectedSan);
  if (match) {
    state.madeMistake = true;
    state.hintSquare = match.from;
    setStatus(`Hint: Move the highlighted piece on ${match.from}`, 'neutral');
    renderBoard();
  }
});

document.getElementById('retryLineBtn').addEventListener('click', () => {
  if (state.trainerMode === 'opening' && state.currentLine) {
    loadLineIntoBoard(state.currentLine);
  }
});

document.getElementById('skipPuzzleBtn').addEventListener('click', () => {
  if (state.trainerMode === 'puzzle' && state.currentPuzzle && !state.lineCompleted) {
    completeCurrentPuzzle('skipped');
  }
});

document.getElementById('renameCurrentLineBtn').addEventListener('click', () => {
  if (state.trainerMode === 'opening' && state.currentLine) renameLine(state.currentLine);
});

document.getElementById('deleteCurrentLineBtn').addEventListener('click', () => {
  if (state.trainerMode === 'puzzle' && state.currentPuzzle) {
    deletePuzzleById(state.currentPuzzle, true);
  } else if (state.currentLine) {
    deleteLineById(state.currentLine, true);
  }
});

document.getElementById('nextLineBtn').addEventListener('click', () => {
  if (state.trainerMode === 'puzzle') {
    const unseen = getUnseenScopedPuzzles();
    if (unseen.length > 0) {
      startNextUnseenPuzzle();
    } else {
      resetPuzzleTimer();
      state.currentPuzzle = null;
      syncPuzzleReadyCard();
    }
    return;
  }

  state.queueIndex += 1;
  if (state.queueIndex < state.queue.length) {
    loadLineIntoBoard(state.queue[state.queueIndex]);
  } else {
    state.scopedLineId = null;
    refreshData(true);
  }
});

document.getElementById('soundToggleBtn').addEventListener('click', (e) => {
  state.soundEnabled = !state.soundEnabled;
  e.currentTarget.textContent = state.soundEnabled ? '🔊' : '🔇';
});

document.getElementById('courseFilterSelect').addEventListener('change', renderLinesTable);
document.getElementById('lineSearchInput').addEventListener('input', renderLinesTable);

document.getElementById('puzzlePackFilterSelect').addEventListener('change', (e) => {
  state.scopedPuzzlePackId = e.target.value ? Number(e.target.value) : null;
  updatePuzzleStatsUI();
  syncPuzzleReadyCard();
});

document.getElementById('startNextPuzzleBtn').addEventListener('click', () => {
  startNextUnseenPuzzle();
});

// Opening PGN Upload Modal
const uploadModal = document.getElementById('uploadModal');
const openModal = () => {
  document.getElementById('uploadError').classList.add('hidden');
  uploadModal.classList.remove('hidden');
};
const closeModal = () => uploadModal.classList.add('hidden');

document.getElementById('openUploadModalBtn').addEventListener('click', openModal);
document.getElementById('emptyUploadBtn').addEventListener('click', openModal);
document.getElementById('coursesUploadBtn').addEventListener('click', openModal);
document.getElementById('closeUploadModalBtn').addEventListener('click', closeModal);
document.getElementById('cancelUploadBtn').addEventListener('click', closeModal);

document.getElementById('pgnFileInput').addEventListener('change', async (e) => {
  const errorEl = document.getElementById('uploadError');
  errorEl.classList.add('hidden');
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    document.getElementById('pgnTextarea').value = text;
    const nameInput = document.getElementById('courseNameInput');
    if (!nameInput.value.trim()) {
      nameInput.value = file.name.replace(/\.(pgn|txt)$/i, '');
    }
  } catch (err) {
    errorEl.textContent = `Could not read file (${err.message}).`;
    errorEl.classList.remove('hidden');
  }
});

document.getElementById('uploadForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorEl = document.getElementById('uploadError');
  const submitBtn = document.getElementById('submitUploadBtn');
  errorEl.classList.add('hidden');

  const name = document.getElementById('courseNameInput').value.trim();
  const color = document.querySelector('input[name="playerColor"]:checked')?.value || 'white';
  const pgnText = document.getElementById('pgnTextarea').value.trim();

  if (!name) {
    errorEl.textContent = 'Please enter a course / opening name.';
    errorEl.classList.remove('hidden');
    return;
  }
  if (!pgnText) {
    errorEl.textContent = 'Please choose a PGN file or paste PGN text.';
    errorEl.classList.remove('hidden');
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Importing...';

  try {
    await api('/api/courses', {
      method: 'POST',
      body: JSON.stringify({ name, color, pgnText }),
    });

    document.getElementById('uploadForm').reset();
    closeModal();
    state.scopedCourseId = null;
    state.scopedLineId = null;
    state.cramMode = false;
    switchView('all');
    await refreshData(true);
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hidden');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Import Lines';
  }
});

// Puzzle Upload Modal
const puzzleUploadModal = document.getElementById('puzzleUploadModal');
let selectedPuzzleFileName = '';
let loadedPuzzleFileText = null;

const setPuzzleFileInfo = (text = '') => {
  const infoEl = document.getElementById('puzzleFileInfo');
  if (!text) {
    infoEl.textContent = '';
    infoEl.classList.add('hidden');
  } else {
    infoEl.textContent = text;
    infoEl.classList.remove('hidden');
  }
};

const openPuzzleModal = () => {
  document.getElementById('puzzleUploadError').classList.add('hidden');
  document.getElementById('puzzleUploadSummary').classList.add('hidden');
  puzzleUploadModal.classList.remove('hidden');
};
const closePuzzleModal = () => puzzleUploadModal.classList.add('hidden');

document.getElementById('openPuzzleUploadModalBtn').addEventListener('click', openPuzzleModal);
document.getElementById('puzzleEmptyUploadBtn').addEventListener('click', openPuzzleModal);
document.getElementById('closePuzzleUploadModalBtn').addEventListener('click', closePuzzleModal);
document.getElementById('cancelPuzzleUploadBtn').addEventListener('click', closePuzzleModal);

document.getElementById('puzzleFileInput').addEventListener('change', async (e) => {
  const errorEl = document.getElementById('puzzleUploadError');
  const summaryEl = document.getElementById('puzzleUploadSummary');
  errorEl.classList.add('hidden');
  summaryEl.classList.add('hidden');
  setPuzzleFileInfo('');
  loadedPuzzleFileText = null;

  const file = e.target.files?.[0];
  if (!file) {
    selectedPuzzleFileName = '';
    return;
  }

  if (file.size > MAX_PUZZLE_FILE_BYTES) {
    selectedPuzzleFileName = '';
    e.target.value = '';
    errorEl.textContent = `File is ${(file.size / 1024 / 1024).toFixed(1)} MB (limit is 25 MB). Split out a smaller slice (e.g., 1,000–5,000 puzzles) before uploading.`;
    errorEl.classList.remove('hidden');
    return;
  }

  try {
    selectedPuzzleFileName = file.name;
    const text = await file.text();
    const textarea = document.getElementById('puzzleTextarea');
    const sizeLabel =
      file.size >= 1024 * 1024
        ? `${(file.size / 1024 / 1024).toFixed(2)} MB`
        : `${Math.max(1, Math.round(file.size / 1024))} KB`;

    if (text.length > TEXTAREA_PREVIEW_LIMIT) {
      loadedPuzzleFileText = text;
      const previewLines = text.replace(/\r\n?/g, '\n').split('\n').slice(0, 60).join('\n');
      textarea.value = previewLines;
      setPuzzleFileInfo(`Loaded ${file.name} (${sizeLabel}) — full file held in memory for import (textarea shows preview only).`);
    } else {
      textarea.value = text;
      setPuzzleFileInfo(`Loaded ${file.name} (${sizeLabel}).`);
    }

    const nameInput = document.getElementById('puzzlePackNameInput');
    if (!nameInput.value.trim()) {
      nameInput.value = file.name.replace(/\.(pgn|csv|txt)$/i, '');
    }

    if (looksLikeCsvPuzzles(text, file.name)) {
      document.getElementById('puzzleSetupFirstMoveCheckbox').checked = true;
    }
  } catch (err) {
    selectedPuzzleFileName = '';
    loadedPuzzleFileText = null;
    errorEl.textContent = `Could not read file (${err.message}).`;
    errorEl.classList.remove('hidden');
  }
});

document.getElementById('puzzleTextarea').addEventListener('input', (e) => {
  if (loadedPuzzleFileText !== null) {
    loadedPuzzleFileText = null;
    setPuzzleFileInfo('');
  }
  const val = e.target.value.trimStart();
  if (!val || val.startsWith('[')) {
    selectedPuzzleFileName = '';
  } else if (looksLikeCsvPuzzles(val, selectedPuzzleFileName)) {
    document.getElementById('puzzleSetupFirstMoveCheckbox').checked = true;
  }
});

document.getElementById('puzzleUploadForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorEl = document.getElementById('puzzleUploadError');
  const summaryEl = document.getElementById('puzzleUploadSummary');
  const submitBtn = document.getElementById('submitPuzzleUploadBtn');

  errorEl.classList.add('hidden');
  summaryEl.classList.add('hidden');

  const packName = document.getElementById('puzzlePackNameInput').value.trim();
  const rawText =
    loadedPuzzleFileText !== null
      ? loadedPuzzleFileText
      : document.getElementById('puzzleTextarea').value;
  const setupFirstMove = document.getElementById('puzzleSetupFirstMoveCheckbox').checked;

  if (!packName) {
    errorEl.textContent = 'Please enter a Puzzle Pack Name.';
    errorEl.classList.remove('hidden');
    return;
  }
  if (!rawText.trim()) {
    errorEl.textContent = 'Please choose a .pgn / .csv file or paste puzzle text.';
    errorEl.classList.remove('hidden');
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Parsing...';

  try {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const { puzzles, invalid, format } = parseUploadedPuzzles(
      rawText,
      selectedPuzzleFileName,
      setupFirstMove
    );
    if (puzzles.length === 0) {
      throw new Error(
        `No valid ${format} puzzles found (${invalid} invalid). Verify your format and the opponent setup move checkbox.`
      );
    }

    let insertedTotal = 0;
    let duplicatesTotal = 0;

    for (let i = 0; i < puzzles.length; i += PUZZLE_UPLOAD_CHUNK_SIZE) {
      const chunk = puzzles.slice(i, i + PUZZLE_UPLOAD_CHUNK_SIZE);
      submitBtn.textContent = `Uploading ${Math.min(i + chunk.length, puzzles.length)} / ${puzzles.length}...`;

      const res = await api('/api/puzzles/upload', {
        method: 'POST',
        body: JSON.stringify({ packName, puzzles: chunk }),
      });

      insertedTotal += Number(res.inserted || 0);
      duplicatesTotal += Number(res.duplicates || 0);
    }

    document.getElementById('puzzleUploadForm').reset();
    selectedPuzzleFileName = '';
    loadedPuzzleFileText = null;
    setPuzzleFileInfo('');
    await refreshPuzzles();

    summaryEl.textContent = `Imported ${insertedTotal} new puzzle${insertedTotal === 1 ? '' : 's'} (${duplicatesTotal} duplicate${duplicatesTotal === 1 ? '' : 's'} skipped, ${invalid} invalid).`;
    summaryEl.classList.remove('hidden');

    if (insertedTotal > 0) {
      setTimeout(closePuzzleModal, 900);
    }
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hidden');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Import Puzzles';
  }
});

// Initialize saved board dimensions & load lines + puzzles
initBoardSize();
refreshData(true);
