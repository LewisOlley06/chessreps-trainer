const { spawn } = require('child_process');
const db = require('./db');

const getCachedEval = db.prepare('SELECT eval_cp, mate_in FROM eval_cache WHERE fen = ?');
const insertCachedEval = db.prepare(
  'INSERT OR REPLACE INTO eval_cache (fen, eval_cp, mate_in) VALUES (?, ?, ?)'
);

let engine = null;
let engineReady = false;
const queue = [];
let activeJob = null;

function ensureEngine() {
  if (engine && !engine.killed) return;

  try {
    engine = spawn('stockfish');
    engineReady = false;

    let buffer = '';
    engine.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const raw of lines) {
        const line = raw.trim();
        if (line === 'uciok') {
          engine.stdin.write('setoption name Threads value 1\n');
          engine.stdin.write('setoption name Hash value 32\n');
          engine.stdin.write('isready\n');
        } else if (line === 'readyok') {
          engineReady = true;
          processNextJob();
        } else if (activeJob) {
          handleEngineLine(line);
        }
      }
    });

    engine.on('error', (err) => {
      console.error('Stockfish process error:', err.message);
      failActiveJob();
    });

    engine.on('exit', () => {
      engine = null;
      engineReady = false;
      failActiveJob();
    });

    engine.stdin.write('uci\n');
  } catch (err) {
    console.error('Failed to spawn Stockfish:', err.message);
  }
}

function handleEngineLine(line) {
  if (!activeJob) return;

  if (line.startsWith('info ') && line.includes(' score ')) {
    const cpMatch = line.match(/\bscore cp (-?\d+)/);
    const mateMatch = line.match(/\bscore mate (-?\d+)/);

    if (mateMatch) {
      const rawMate = parseInt(mateMatch[1], 10);
      const mateFromWhite = activeJob.isBlackTurn ? -rawMate : rawMate;
      activeJob.mateIn = mateFromWhite;
      activeJob.evalCp = mateFromWhite > 0 ? 10000 : -10000;
    } else if (cpMatch) {
      const rawCp = parseInt(cpMatch[1], 10);
      activeJob.mateIn = null;
      activeJob.evalCp = activeJob.isBlackTurn ? -rawCp : rawCp;
    }
  } else if (line.startsWith('bestmove')) {
    clearTimeout(activeJob.timer);
    const finished = activeJob;
    activeJob = null;

    insertCachedEval.run(finished.fen, finished.evalCp, finished.mateIn);
    finished.resolve({ evalCp: finished.evalCp, mateIn: finished.mateIn });
    processNextJob();
  }
}

function failActiveJob() {
  if (!activeJob) return;
  clearTimeout(activeJob.timer);
  const failed = activeJob;
  activeJob = null;
  failed.resolve({ evalCp: 0, mateIn: null });
  processNextJob();
}

function processNextJob() {
  if (!engineReady || activeJob || queue.length === 0) return;

  const job = queue.shift();
  const cached = getCachedEval.get(job.fen);
  if (cached) {
    job.resolve({ evalCp: cached.eval_cp, mateIn: cached.mate_in });
    processNextJob();
    return;
  }

  activeJob = job;
  activeJob.timer = setTimeout(() => {
    if (activeJob === job && engine) {
      engine.stdin.write('stop\n');
    }
  }, 2000);

  engine.stdin.write(`position fen ${job.fen}\n`);
  engine.stdin.write('go depth 14\n');
}

function evaluateFen(fen) {
  const cached = getCachedEval.get(fen);
  if (cached) {
    return Promise.resolve({ evalCp: cached.eval_cp, mateIn: cached.mate_in });
  }

  ensureEngine();

  return new Promise((resolve) => {
    const parts = fen.split(' ');
    // Handle immediate checkmate/stalemate edge case if depth search returns mate 0
    const isBlackTurn = parts[1] === 'b';
    queue.push({
      fen,
      isBlackTurn,
      evalCp: 0,
      mateIn: null,
      resolve,
      timer: null,
    });
    processNextJob();
  });
}

module.exports = { evaluateFen };
