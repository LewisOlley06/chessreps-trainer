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
