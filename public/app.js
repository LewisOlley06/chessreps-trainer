import { Chess } from '/vendor/chess.js';
import { PIECE_SVGS } from './pieces.js';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'];

const BOARD_SIZE_STORAGE_KEY = 'chessreps_board_size';
const MIN_BOARD_SIZE = 280;
const MAX_BOARD_SIZE = 860;

const CONVERGENCE_HIGHLIGHT_COLOR = 'rgba(34, 197, 94, 0.56)';
const CONVERGENCE_ARROW_COLOR = 'rgba(34, 197, 94, 0.86)';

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

  // Converging branches & visual board choices
  convergingBranches: [],
  convergenceMoves: [], // [{ from, to, san, branch }]
  opponentTimer: null,

  // Piece drag-and-drop state
  drag: null,

  // User right-click annotations (arrows & highlighted squares)
  arrows: [], // [{ from, to, color }]
  highlights: new Map(), // sq -> color
  arrowDrag: null, // { startSq, currentSq, modifiers }

  // Board resize drag state
  resizeDrag: null,
};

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
    const saved = Number(localStorage.getItem(BOARD_SIZE_STORAGE_KEY));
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
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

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

/* ============================================================================
   4. CONVERGING LINES, TRANSPOSITIONS & VISUAL CHOICE ARROWS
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
  if (!state.currentLine || state.lineCompleted) return [];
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
  // Only show multi-choice arrows/highlights when there are 2+ different moves to choose from
  state.convergenceMoves = distinctMoves.length > 1 ? distinctMoves : [];
  return state.convergenceMoves;
}

function formatMoveLabelAtPly(san, plyIndex) {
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
  const line = state.currentLine;
  if (!line) return;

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
}

/* ============================================================================
   5. TRAINER QUEUE & TURN PROGRESSION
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

  updatePanelLineHeader();

  document.getElementById('nextLineBtn').classList.add('hidden');
  document.getElementById('evalBar').classList.toggle('flipped', line.courseColor === 'black');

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
  if (!state.currentLine) return false;
  const turn = state.chess.turn();
  return (
    (state.currentLine.courseColor === 'white' && turn === 'w') ||
    (state.currentLine.courseColor === 'black' && turn === 'b')
  );
}

function executeOpponentMoveForCurrentLine(switchedLine = false) {
  if (!state.currentLine || state.lineCompleted) return;
  const expectedSan = state.currentLine.moves[state.moveIndex];
  const playedPly = state.moveIndex;
  const move = state.chess.move(expectedSan);
  if (move) {
    state.lastMove = { from: move.from, to: move.to };
    state.moveIndex += 1;
    playChessSound(determineMoveSound(move));

    const choices = computeConvergenceMoves();
    renderBoard();
    renderMovePills();
    updateEvalBar(state.chess.fen());

    if (state.moveIndex >= state.currentLine.moves.length) {
      completeCurrentLine();
    } else if (choices.length > 1) {
      setStatus(`Your turn — ${choices.length} choices available (highlighted in green)`, 'neutral');
    } else if (switchedLine) {
      const moveLabel = formatMoveLabelAtPly(move.san, playedPly);
      const statNote =
        state.currentLine.attempts > 0
          ? `${state.currentLine.passRate}% pass rate`
          : 'unpracticed';
      setStatus(`Your turn — opponent played ${moveLabel} (needs work: ${statNote})`, 'neutral');
    } else {
      setStatus('Your turn — play the repertoire move', 'neutral');
    }
  }
}

function maybeAutoPlayOpponent() {
  if (!state.currentLine || state.lineCompleted) return;
  if (state.moveIndex >= state.currentLine.moves.length) {
    state.convergenceMoves = [];
    renderAnnotations();
    completeCurrentLine();
    return;
  }

  if (!isPlayerTurn()) {
    const branches = findConvergingBranches();
    const bestBranch = pickBranchNeedingMostWork(branches);
    const switchedLine = Boolean(bestBranch && bestBranch.line.id !== state.currentLine.id);

    if (bestBranch) {
      switchActiveLineToBranch(bestBranch);
    }

    state.convergenceMoves = [];
    renderAnnotations();
    setStatus('Opponent playing...', 'neutral');

    state.opponentTimer = setTimeout(() => {
      state.opponentTimer = null;
      executeOpponentMoveForCurrentLine(switchedLine);
    }, 280);
  }
}

/* ============================================================================
   6. MOVE VALIDATION & EXECUTION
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
  const branchesAtCurrentPos = findConvergingBranches();
  const expectedSan = state.currentLine.moves[state.moveIndex];

  const attempt = state.chess.move({ from, to, promotion });
  if (!attempt) return;

  // Find all converging lines that play this move, and pick the one needing most work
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
   7. COORDINATE HELPERS, DRAG-AND-DROP, AND CHESS.COM ARROWS / HIGHLIGHTS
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

  const flipped = state.currentLine && state.currentLine.courseColor === 'black';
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
  const flipped = state.currentLine && state.currentLine.courseColor === 'black';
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

  // 1. Automatic green destination highlights for converging choices on player's turn
  if (isPlayerTurn() && !state.lineCompleted && state.convergenceMoves.length > 1) {
    const highlightedTargets = new Set();
    for (const choice of state.convergenceMoves) {
      if (!highlightedTargets.has(choice.to)) {
        highlightedTargets.add(choice.to);
        const { col, row } = squareToViewBoxCoords(choice.to);
        markup += `<rect x="${col * 100}" y="${row * 100}" width="100" height="100" fill="${CONVERGENCE_HIGHLIGHT_COLOR}" />`;
      }
    }
  }

  // 2. User right-click square highlights
  for (const [sq, color] of state.highlights.entries()) {
    const { col, row } = squareToViewBoxCoords(sq);
    markup += `<rect x="${col * 100}" y="${row * 100}" width="100" height="100" fill="${color}" />`;
  }

  if (state.arrowDrag && state.arrowDrag.currentSq === state.arrowDrag.startSq) {
    const { col, row } = squareToViewBoxCoords(state.arrowDrag.startSq);
    const previewColor = getAnnotationColor(state.arrowDrag.modifiers, false);
    markup += `<rect x="${col * 100}" y="${row * 100}" width="100" height="100" fill="${previewColor}" opacity="0.75" />`;
  }

  // 3. Automatic green arrows for converging choices on player's turn
  if (isPlayerTurn() && !state.lineCompleted && state.convergenceMoves.length > 1) {
    for (const choice of state.convergenceMoves) {
      markup += renderArrowSvgElement(choice.from, choice.to, CONVERGENCE_ARROW_COLOR, false);
    }
  }

  // 4. User right-drag arrows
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
   8. BOARD & UI RENDERING
   ============================================================================ */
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

/* ============================================================================
   9. COURSES & ALL LINES VIEWS (WITH RENAME & DELETE)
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
    updatePanelLineHeader();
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
    updatePanelLineHeader();
  }
}

async function deleteLineById(line, fromTrainer = false) {
  if (!confirm(`Delete line "${line.name}"?`)) return;

  await api(`/api/lines/${line.id}`, { method: 'DELETE' });

  if (state.scopedLineId === line.id) {
    state.scopedLineId = null;
  }

  await refreshData(false);

  if (fromTrainer) {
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
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ============================================================================
   10. POINTER INTERACTIONS (DRAG PIECES, CLICK MOVE, RIGHT-CLICK ARROWS, RESIZE)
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

  if (!state.currentLine || state.lineCompleted || !isPlayerTurn()) return;

  const sq = getSquareFromPoint(e.clientX, e.clientY);
  if (!sq) return;

  // 1. If a piece is already selected and user clicked a valid target square -> move
  if (state.selectedSquare && state.legalTargets.includes(sq)) {
    attemptPlayerMove(state.selectedSquare, sq);
    return;
  }

  // 2. If user clicks directly on a green convergence destination square
  if (!state.selectedSquare && state.convergenceMoves.length > 1) {
    const matchingChoices = state.convergenceMoves.filter((c) => c.to === sq);
    if (matchingChoices.length === 1) {
      attemptPlayerMove(matchingChoices[0].from, matchingChoices[0].to);
      return;
    }
  }

  const piece = state.chess.get(sq);
  const myTurnColor = state.currentLine.courseColor === 'white' ? 'w' : 'b';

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
   11. NAVIGATION & MODAL CONTROLS
   ============================================================================ */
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

document.getElementById('renameCurrentLineBtn').addEventListener('click', () => {
  if (state.currentLine) renameLine(state.currentLine);
});

document.getElementById('deleteCurrentLineBtn').addEventListener('click', () => {
  if (state.currentLine) deleteLineById(state.currentLine, true);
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

// Initialize saved board dimensions & load lines
initBoardSize();
refreshData(true);
