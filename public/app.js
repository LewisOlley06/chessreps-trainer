import { Chess } from '/vendor/chess.js';
import { PIECE_SVGS } from './pieces.js';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'];

const state = {
  activeView: 'all',
  cramMode: false,
  scopedCourseId: null,
  scopedCourseName: null,
  scopedLineId: null,
  queue: [],
  queueIndex: 0,
  courses: [],
  allLines: [],
  soundEnabled: true,

  // Active line session state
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
};

// Synthesized Web Audio cues (no external audio files required)
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
function playTone(type) {
  if (!state.soundEnabled) return;
  if (audioCtx.state === 'suspended') audioCtx.resume();

  const now = audioCtx.currentTime;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.connect(gain);
  gain.connect(audioCtx.destination);

  if (type === 'move') {
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.08);
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.start(now);
    osc.stop(now + 0.09);
  } else if (type === 'error') {
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.linearRampToValueAtTime(95, now + 0.22);
    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.start(now);
    osc.stop(now + 0.24);
  } else if (type === 'success') {
    osc.type = 'sine';
    osc.frequency.setValueAtTime(523.25, now);
    osc.frequency.setValueAtTime(659.25, now + 0.09);
    osc.frequency.setValueAtTime(783.99, now + 0.18);
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    osc.start(now);
    osc.stop(now + 0.42);
  }
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

// Refresh global stats, courses, and lines
async function refreshData(reloadQueue = false) {
  const [stats, courses, lines] = await Promise.all([
    api('/api/stats'),
    api('/api/courses'),
    api('/api/lines'),
  ]);

  state.courses = courses;
  state.allLines = lines;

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

  if (reloadQueue) {
    buildQueueAndStart();
  }
}

function buildQueueAndStart() {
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

  // Update context toolbar labels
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

  // Update side panel metadata
  const colorTag = document.getElementById('lineColorTag');
  colorTag.textContent = line.courseColor;
  colorTag.className = `color-tag ${line.courseColor}`;

  document.getElementById('lineCourseTag').textContent = line.courseName;
  document.getElementById('queueCounter').textContent = `${state.queueIndex + 1} / ${state.queue.length}`;
  document.getElementById('lineTitle').textContent = line.name;
  document.getElementById('linePassRate').textContent = `${line.passRate}%`;
  document.getElementById('lineAvgMoves').textContent = `${line.avgMovesRemembered.toFixed(1)} / ${line.playerMoveCount}`;
  document.getElementById('lineInterval').textContent =
    line.intervalDays > 0 ? `${line.intervalDays}d` : 'New';

  document.getElementById('nextLineBtn').classList.add('hidden');
  setStatus('Your turn — play the repertoire move', 'neutral');

  // Flip eval bar if playing Black
  document.getElementById('evalBar').classList.toggle('flipped', line.courseColor === 'black');

  renderBoard();
  renderMovePills();
  updateEvalBar(state.chess.fen());

  // If playing Black, auto-play White's opening move
  maybeAutoPlayOpponent();
}

function isPlayerTurn() {
  if (!state.currentLine) return false;
  const turn = state.chess.turn(); // 'w' or 'b'
  return (
    (state.currentLine.courseColor === 'white' && turn === 'w') ||
    (state.currentLine.courseColor === 'black' && turn === 'b')
  );
}

function maybeAutoPlayOpponent() {
  if (!state.currentLine || state.lineCompleted) return;
  if (state.moveIndex >= state.currentLine.moves.length) {
    completeCurrentLine();
    return;
  }

  if (!isPlayerTurn()) {
    setStatus('Opponent playing...', 'neutral');
    setTimeout(() => {
      if (!state.currentLine || state.lineCompleted) return;
      const expectedSan = state.currentLine.moves[state.moveIndex];
      const move = state.chess.move(expectedSan);
      if (move) {
        state.lastMove = { from: move.from, to: move.to };
        state.moveIndex += 1;
        playTone('move');
        renderBoard();
        renderMovePills();
        updateEvalBar(state.chess.fen());

        if (state.moveIndex >= state.currentLine.moves.length) {
          completeCurrentLine();
        } else {
          setStatus('Your turn — play the repertoire move', 'neutral');
        }
      }
    }, 280);
  }
}

function handleSquareClick(sq) {
  if (!state.currentLine || state.lineCompleted || !isPlayerTurn()) return;

  // If clicking a legal target for the currently selected piece
  if (state.selectedSquare && state.legalTargets.includes(sq)) {
    attemptPlayerMove(state.selectedSquare, sq);
    return;
  }

  const piece = state.chess.get(sq);
  const myTurnColor = state.currentLine.courseColor === 'white' ? 'w' : 'b';

  if (piece && piece.color === myTurnColor) {
    state.selectedSquare = sq;
    const moves = state.chess.moves({ square: sq, verbose: true });
    state.legalTargets = moves.map((m) => m.to);
    renderBoard();
  } else {
    state.selectedSquare = null;
    state.legalTargets = [];
    renderBoard();
  }
}

function attemptPlayerMove(from, to) {
  // Check pawn promotion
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
  const expectedSan = state.currentLine.moves[state.moveIndex];
  const attempt = state.chess.move({ from, to, promotion });
  if (!attempt) return;

  if (attempt.san === expectedSan) {
    // Correct move!
    if (!state.madeMistake) {
      state.movesRememberedBeforeMistake += 1;
    }
    state.selectedSquare = null;
    state.legalTargets = [];
    state.errorSquare = null;
    state.hintSquare = null;
    state.lastMove = { from: attempt.from, to: attempt.to };
    state.moveIndex += 1;

    playTone('move');
    renderBoard();
    renderMovePills();
    updateEvalBar(state.chess.fen());

    if (state.moveIndex >= state.currentLine.moves.length) {
      completeCurrentLine();
    } else {
      maybeAutoPlayOpponent();
    }
  } else {
    // Incorrect move — revert and record mistake
    state.chess.undo();
    state.madeMistake = true;
    state.selectedSquare = null;
    state.legalTargets = [];
    state.errorSquare = to;

    playTone('error');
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
  const passed = !state.madeMistake;
  playTone('success');

  if (passed) {
    setStatus('Line mastered! Perfect recall.', 'success');
  } else {
    setStatus(
      `Line finished (${state.movesRememberedBeforeMistake}/${state.currentLine.playerMoveCount} moves before mistake). Scheduled for quick re-review.`,
      'error'
    );
  }

  document.getElementById('nextLineBtn').classList.remove('hidden');

  try {
    const updated = await api(`/api/lines/${state.currentLine.id}/review`, {
      method: 'POST',
      body: JSON.stringify({
        passed,
        movesRemembered: state.movesRememberedBeforeMistake,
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

function renderBoard() {
  const boardEl = document.getElementById('chessboard');
  boardEl.innerHTML = '';

  const flipped = state.currentLine && state.currentLine.courseColor === 'black';
  const ranks = flipped ? [...RANKS].reverse() : RANKS;
  const files = flipped ? [...FILES].reverse() : FILES;

  ranks.forEach((rank, rIdx) => {
    files.forEach((file, fIdx) => {
      const sq = `${file}${rank}`;
      const isLight = (FILES.indexOf(file) + RANKS.indexOf(rank)) % 2 === 0;

      const sqDiv = document.createElement('div');
      sqDiv.className = `square ${isLight ? 'light' : 'dark'}`;

      if (state.selectedSquare === sq) sqDiv.classList.add('selected');
      if (state.lastMove && (state.lastMove.from === sq || state.lastMove.to === sq)) {
        sqDiv.classList.add('last-move');
      }
      if (state.errorSquare === sq) sqDiv.classList.add('error-flash');
      if (state.hintSquare === sq) sqDiv.classList.add('hint-flash');

      // Rank & file coordinates on edge squares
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

      if (state.legalTargets.includes(sq)) {
        const marker = document.createElement('div');
        marker.className = piece ? 'legal-ring' : 'legal-dot';
        sqDiv.appendChild(marker);
      }

      sqDiv.addEventListener('click', () => handleSquareClick(sq));
      boardEl.appendChild(sqDiv);
    });
  });
}

function renderMovePills() {
  const container = document.getElementById('movePills');
  container.innerHTML = '';
  if (!state.currentLine) return;

  state.currentLine.moves.forEach((san, idx) => {
    const pill = document.createElement('span');
    const prefix = idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}. ` : '';
    if (idx < state.moveIndex) {
      pill.className = 'move-pill';
      pill.textContent = `${prefix}${san}`;
    } else {
      pill.className = 'move-pill hidden-move';
      pill.textContent = `${prefix}?`;
    }
    container.appendChild(pill);
  });
}

async function updateEvalBar(fen) {
  try {
    const { evalCp, mateIn } = await api(`/api/eval?fen=${encodeURIComponent(fen)}`);
    let whitePercent = 50;
    let label = '0.0';

    if (mateIn !== null && mateIn !== undefined) {
      whitePercent = mateIn > 0 ? 100 : 0;
      label = `M${Math.abs(mateIn)}`;
    } else {
      const pawns = evalCp / 100;
      // Smooth sigmoid mapping from centipawns to bar fill percentage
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
}

// Render Courses section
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
        <button class="btn btn-primary btn-sm practice-course-btn">Practice Course</button>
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

// Render All Lines table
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
        l.courseName.toLowerCase().includes(query)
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
      <td><strong>${escapeHtml(line.name)}</strong></td>
      <td>${escapeHtml(line.courseName)}</td>
      <td><strong>${line.passRate}%</strong> <span class="muted">(${line.passes}/${line.attempts})</span></td>
      <td><strong>${line.avgMovesRemembered.toFixed(1)}</strong> / ${line.playerMoveCount}</td>
      <td><span class="due-pill ${line.isDue ? 'due' : 'scheduled'}">${line.isDue ? 'Due Now' : `${line.intervalDays}d`}</span></td>
      <td><button class="btn btn-secondary btn-sm">Practice</button></td>
    `;

    tr.querySelector('button').onclick = () => {
      state.scopedLineId = line.id;
      state.scopedCourseId = null;
      switchView('all');
      buildQueueAndStart();
    };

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
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Event Listeners
document.querySelectorAll('.nav-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    const view = btn.dataset.view;
    switchView(view);
    if (view === 'all' && state.queue.length === 0) {
      buildQueueAndStart();
    }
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
  if (!state.currentLine || state.lineCompleted || !isPlayerTurn()) return;
  const expectedSan = state.currentLine.moves[state.moveIndex];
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
  if (state.currentLine) loadLineIntoBoard(state.currentLine);
});

document.getElementById('nextLineBtn').addEventListener('click', () => {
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

// Upload Modal Controls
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
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  document.getElementById('pgnTextarea').value = text;
  const nameInput = document.getElementById('courseNameInput');
  if (!nameInput.value.trim()) {
    nameInput.value = file.name.replace(/\.pgn$/i, '');
  }
});

document.getElementById('uploadForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorEl = document.getElementById('uploadError');
  const submitBtn = document.getElementById('submitUploadBtn');
  errorEl.classList.add('hidden');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Importing...';

  try {
    const name = document.getElementById('courseNameInput').value;
    const color = document.querySelector('input[name="playerColor"]:checked').value;
    const pgnText = document.getElementById('pgnTextarea').value;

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

// Initial load
refreshData(true);
