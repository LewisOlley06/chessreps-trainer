const path = require('path');
const express = require('express');
const db = require('./src/db');
const { parsePgnToLines } = require('./src/pgnParser');
const { evaluateFen } = require('./src/stockfishEval');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Serve chess.js ESM bundle directly from node_modules
app.get('/vendor/chess.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'node_modules', 'chess.js', 'dist', 'esm', 'chess.js'));
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true });
});

// Global dashboard stats
app.get('/api/stats', (req, res) => {
  const courseCount = db.prepare('SELECT COUNT(*) AS count FROM courses').get().count;
  const agg = db
    .prepare(`
      SELECT
        COUNT(*) AS totalLines,
        SUM(CASE WHEN datetime(next_review_at) <= datetime('now') THEN 1 ELSE 0 END) AS dueLines,
        COALESCE(SUM(attempts), 0) AS totalAttempts,
        COALESCE(SUM(passes), 0) AS totalPasses,
        COALESCE(SUM(total_moves_remembered), 0) AS totalMovesRemembered
      FROM lines
    `)
    .get();

  const passRate = agg.totalAttempts > 0 ? Math.round((agg.totalPasses / agg.totalAttempts) * 100) : 0;
  const avgMovesRemembered =
    agg.totalAttempts > 0 ? Number((agg.totalMovesRemembered / agg.totalAttempts).toFixed(1)) : 0;

  res.json({
    totalCourses: courseCount,
    totalLines: agg.totalLines || 0,
    dueLines: agg.dueLines || 0,
    totalAttempts: agg.totalAttempts,
    passRate,
    avgMovesRemembered,
  });
});

// List all uploaded PGN courses with aggregated stats
app.get('/api/courses', (req, res) => {
  const rows = db
    .prepare(`
      SELECT
        c.id,
        c.name,
        c.color,
        c.created_at,
        COUNT(l.id) AS lineCount,
        SUM(CASE WHEN datetime(l.next_review_at) <= datetime('now') THEN 1 ELSE 0 END) AS dueCount,
        COALESCE(SUM(l.attempts), 0) AS attempts,
        COALESCE(SUM(l.passes), 0) AS passes,
        COALESCE(SUM(l.total_moves_remembered), 0) AS totalMovesRemembered
      FROM courses c
      LEFT JOIN lines l ON l.course_id = c.id
      GROUP BY c.id
      ORDER BY c.created_at DESC, c.id DESC
    `)
    .all();

  const courses = rows.map((r) => ({
    ...r,
    lineCount: r.lineCount || 0,
    dueCount: r.dueCount || 0,
    passRate: r.attempts > 0 ? Math.round((r.passes / r.attempts) * 100) : 0,
    avgMovesRemembered: r.attempts > 0 ? Number((r.totalMovesRemembered / r.attempts).toFixed(1)) : 0,
  }));

  res.json(courses);
});

// Upload a PGN set as a new course
app.post('/api/courses', (req, res) => {
  try {
    const { name, color, pgnText } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Course name is required.' });
    }
    if (color !== 'white' && color !== 'black') {
      return res.status(400).json({ error: 'Color must be white or black.' });
    }

    const parsedLines = parsePgnToLines(pgnText, color);

    const insertCourse = db.prepare('INSERT INTO courses (name, color) VALUES (?, ?)');
    const insertLine = db.prepare(`
      INSERT INTO lines (course_id, name, moves_json, fens_json, player_move_count)
      VALUES (?, ?, ?, ?, ?)
    `);

    const tx = db.transaction(() => {
      const info = insertCourse.run(name.trim(), color);
      const courseId = info.lastInsertRowid;
      for (const line of parsedLines) {
        insertLine.run(
          courseId,
          line.name,
          JSON.stringify(line.moves),
          JSON.stringify(line.fens),
          line.playerMoveCount
        );
      }
      return courseId;
    });

    const courseId = tx();
    res.status(201).json({
      id: courseId,
      name: name.trim(),
      color,
      linesImported: parsedLines.length,
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to parse PGN.' });
  }
});

// Rename a course / opening set
app.patch('/api/courses/:id', (req, res) => {
  const id = Number(req.params.id);
  const { name } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Opening name is required.' });
  }
  const info = db.prepare('UPDATE courses SET name = ? WHERE id = ?').run(name.trim(), id);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'Course not found.' });
  }
  res.json({ id, name: name.trim() });
});

// Delete a course and its lines
app.delete('/api/courses/:id', (req, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM courses WHERE id = ?').run(id);
  res.json({ deleted: true });
});

// List all lines (optionally filtered by courseId or dueOnly)
app.get('/api/lines', (req, res) => {
  const { courseId, dueOnly } = req.query;
  const conditions = [];
  const params = [];

  if (courseId) {
    conditions.push('l.course_id = ?');
    params.push(Number(courseId));
  }
  if (dueOnly === 'true') {
    conditions.push("datetime(l.next_review_at) <= datetime('now')");
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(`
      SELECT
        l.*,
        c.name AS course_name,
        c.color AS course_color,
        CASE WHEN datetime(l.next_review_at) <= datetime('now') THEN 1 ELSE 0 END AS is_due
      FROM lines l
      JOIN courses c ON c.id = l.course_id
      ${whereClause}
      ORDER BY is_due DESC, datetime(l.next_review_at) ASC, l.id ASC
    `)
    .all(...params);

  const lines = rows.map((row) => ({
    id: row.id,
    courseId: row.course_id,
    courseName: row.course_name,
    courseColor: row.course_color,
    name: row.name,
    moves: JSON.parse(row.moves_json),
    fens: JSON.parse(row.fens_json),
    playerMoveCount: row.player_move_count,
    repetitions: row.repetitions,
    intervalDays: row.interval_days,
    easeFactor: row.ease_factor,
    nextReviewAt: row.next_review_at,
    isDue: Boolean(row.is_due),
    attempts: row.attempts,
    passes: row.passes,
    passRate: row.attempts > 0 ? Math.round((row.passes / row.attempts) * 100) : 0,
    avgMovesRemembered:
      row.attempts > 0 ? Number((row.total_moves_remembered / row.attempts).toFixed(1)) : 0,
  }));

  res.json(lines);
});

// Rename an individual opening line
app.patch('/api/lines/:id', (req, res) => {
  const id = Number(req.params.id);
  const { name } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Line name is required.' });
  }
  const info = db.prepare('UPDATE lines SET name = ? WHERE id = ?').run(name.trim(), id);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'Line not found.' });
  }
  res.json({ id, name: name.trim() });
});

// Delete an individual opening line
app.delete('/api/lines/:id', (req, res) => {
  const id = Number(req.params.id);
  const info = db.prepare('DELETE FROM lines WHERE id = ?').run(id);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'Line not found.' });
  }
  res.json({ deleted: true });
});

// Record review outcome and compute SM-2 next review schedule
app.post('/api/lines/:id/review', (req, res) => {
  const id = Number(req.params.id);
  const { passed, movesRemembered } = req.body;

  const line = db.prepare('SELECT * FROM lines WHERE id = ?').get(id);
  if (!line) {
    return res.status(404).json({ error: 'Line not found.' });
  }

  let { repetitions, interval_days, ease_factor, attempts, passes, total_moves_remembered } = line;
  attempts += 1;
  total_moves_remembered += Math.max(0, Math.min(line.player_move_count, Number(movesRemembered) || 0));

  let nextModifier = '+10 minutes';

  if (passed) {
    passes += 1;
    if (repetitions === 0) {
      interval_days = 1;
    } else if (repetitions === 1) {
      interval_days = 3;
    } else {
      interval_days = Math.round(interval_days * ease_factor);
    }
    repetitions += 1;
    ease_factor = Math.min(3.0, Number((ease_factor + 0.1).toFixed(2)));
    nextModifier = `+${interval_days} days`;
  } else {
    repetitions = 0;
    interval_days = 0;
    ease_factor = Math.max(1.3, Number((ease_factor - 0.2).toFixed(2)));
    nextModifier = '+10 minutes';
  }

  db.prepare(`
    UPDATE lines
    SET
      repetitions = ?,
      interval_days = ?,
      ease_factor = ?,
      next_review_at = datetime('now', ?),
      attempts = ?,
      passes = ?,
      total_moves_remembered = ?
    WHERE id = ?
  `).run(repetitions, interval_days, ease_factor, nextModifier, attempts, passes, total_moves_remembered, id);

  res.json({
    id,
    repetitions,
    intervalDays: interval_days,
    passRate: Math.round((passes / attempts) * 100),
    avgMovesRemembered: Number((total_moves_remembered / attempts).toFixed(1)),
  });
});

// Stockfish evaluation endpoint
app.get('/api/eval', async (req, res) => {
  const { fen } = req.query;
  if (!fen) {
    return res.status(400).json({ error: 'Missing fen parameter.' });
  }
  const result = await evaluateFen(fen);
  res.json(result);
});

app.listen(PORT, () => {
  console.log(`ChessReps Trainer listening on port ${PORT}`);
});

// 1. Ensure Express accepts larger puzzle CSV/PGN batch uploads
app.use(express.json({ limit: '25mb' }));

// 2. Database schema for one-shot puzzles
db.exec(`
  CREATE TABLE IF NOT EXISTS puzzle_packs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS puzzles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pack_id INTEGER NOT NULL,
    external_id TEXT,
    signature TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    start_fen TEXT NOT NULL,
    moves_json TEXT NOT NULL,
    nags_json TEXT NOT NULL DEFAULT '[]',
    player_color TEXT NOT NULL CHECK (player_color IN ('white', 'black')),
    setup_first_move INTEGER NOT NULL DEFAULT 0,
    rating INTEGER,
    themes TEXT DEFAULT '',
    seen INTEGER NOT NULL DEFAULT 0,
    shown_at TEXT,
    completed_at TEXT,
    status TEXT NOT NULL DEFAULT 'unseen' CHECK (status IN ('unseen', 'solved', 'skipped')),
    passed INTEGER NOT NULL DEFAULT 0,
    time_ms INTEGER,
    FOREIGN KEY (pack_id) REFERENCES puzzle_packs(id) ON DELETE CASCADE
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_puzzles_external_id
    ON puzzles(external_id)
    WHERE external_id IS NOT NULL AND external_id != '';
`);

function formatPuzzleRow(row) {
  return {
    id: row.id,
    packId: row.pack_id,
    packName: row.pack_name,
    externalId: row.external_id,
    name: row.name,
    startFen: row.start_fen,
    moves: JSON.parse(row.moves_json || '[]'),
    nags: JSON.parse(row.nags_json || '[]'),
    playerColor: row.player_color,
    setupFirstMove: Boolean(row.setup_first_move),
    rating: row.rating,
    themes: row.themes || '',
    seen: Boolean(row.seen),
    shownAt: row.shown_at,
    completedAt: row.completed_at,
    status: row.status,
    passed: Boolean(row.passed),
    timeMs: row.time_ms,
  };
}

// 3. List packs + all puzzles (client computes live global/pack Completion % & Avg Time)
app.get('/api/puzzles', (req, res) => {
  const packs = db
    .prepare('SELECT id, name, created_at AS createdAt FROM puzzle_packs ORDER BY id DESC')
    .all();

  const rows = db
    .prepare(`
      SELECT p.*, pk.name AS pack_name
      FROM puzzles p
      JOIN puzzle_packs pk ON pk.id = p.pack_id
      ORDER BY p.id ASC
    `)
    .all();

  res.json({ packs, puzzles: rows.map(formatPuzzleRow) });
});

// 4. Batch upload puzzles with deduplication
app.post('/api/puzzles/upload', (req, res) => {
  const packName = String(req.body?.packName || '').trim();
  const incoming = Array.isArray(req.body?.puzzles) ? req.body.puzzles : [];
  if (!packName) return res.status(400).json({ error: 'Puzzle pack name is required.' });
  if (incoming.length === 0) return res.status(400).json({ error: 'No puzzles provided.' });

  let pack = db.prepare('SELECT id FROM puzzle_packs WHERE LOWER(name) = LOWER(?)').get(packName);
  if (!pack) {
    const info = db.prepare('INSERT INTO puzzle_packs (name) VALUES (?)').run(packName);
    pack = { id: info.lastInsertRowid };
  }

  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO puzzles (
      pack_id, external_id, signature, name, start_fen, moves_json, nags_json,
      player_color, setup_first_move, rating, themes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let inserted = 0;
  let duplicates = 0;

  const insertTx = db.transaction((items) => {
    for (const p of items) {
      const startFen = String(p.startFen || '').trim();
      const moves = Array.isArray(p.moves) ? p.moves.map(String) : [];
      if (!startFen || moves.length === 0) continue;

      const normFen = startFen.split(' ').slice(0, 4).join(' ');
      const signature = `${normFen}|${moves.join(' ')}`;
      const externalId = p.externalId ? String(p.externalId).trim() : null;
      const color = p.playerColor === 'black' ? 'black' : 'white';

      const result = insertStmt.run(
        pack.id,
        externalId,
        signature,
        String(p.name || 'Puzzle').trim(),
        startFen,
        JSON.stringify(moves),
        JSON.stringify(Array.isArray(p.nags) ? p.nags : []),
        color,
        p.setupFirstMove ? 1 : 0,
        Number.isFinite(Number(p.rating)) && Number(p.rating) > 0 ? Math.round(Number(p.rating)) : null,
        String(p.themes || '')
      );

      if (result.changes > 0) inserted += 1;
      else duplicates += 1;
    }
  });

  insertTx(incoming);
  res.json({ packId: pack.id, inserted, duplicates });
});

// 5. Mark puzzle as shown (prevents ever showing more than once, even if closed mid-solve)
app.post('/api/puzzles/:id/shown', (req, res) => {
  const id = Number(req.params.id);
  db.prepare(`
    UPDATE puzzles
    SET seen = 1, shown_at = COALESCE(shown_at, CURRENT_TIMESTAMP)
    WHERE id = ?
  `).run(id);
  res.json({ ok: true });
});

// 6. Save completion status & solve time (first completion wins)
app.post('/api/puzzles/:id/complete', (req, res) => {
  const id = Number(req.params.id);
  const status = req.body?.status === 'skipped' ? 'skipped' : 'solved';
  const passed = status === 'solved' && Boolean(req.body?.passed) ? 1 : 0;
  const rawTime = req.body?.timeMs;
  const timeMs =
    status === 'solved' && Number.isFinite(Number(rawTime)) && Number(rawTime) >= 0
      ? Math.round(Number(rawTime))
      : null;

  db.prepare(`
    UPDATE puzzles
    SET seen = 1,
        shown_at = COALESCE(shown_at, CURRENT_TIMESTAMP),
        completed_at = COALESCE(completed_at, CURRENT_TIMESTAMP),
        status = ?,
        passed = ?,
        time_ms = ?
    WHERE id = ? AND status = 'unseen'
  `).run(status, passed, timeMs, id);

  const row = db
    .prepare(`
      SELECT p.*, pk.name AS pack_name
      FROM puzzles p
      JOIN puzzle_packs pk ON pk.id = p.pack_id
      WHERE p.id = ?
    `)
    .get(id);

  if (!row) return res.status(404).json({ error: 'Puzzle not found.' });
  res.json(formatPuzzleRow(row));
});

// 7. Delete single puzzle or whole pack
app.delete('/api/puzzles/:id', (req, res) => {
  db.prepare('DELETE FROM puzzles WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

app.delete('/api/puzzle-packs/:id', (req, res) => {
  db.prepare('DELETE FROM puzzle_packs WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});
