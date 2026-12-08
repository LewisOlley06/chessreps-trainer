const { Chess } = require('chess.js');

/**
 * Parses a PGN string (supporting multiple games and nested variations)
 * and expands every root-to-leaf branch into its own opening line.
 */
function parsePgnToLines(pgnText, playerColor) {
  if (!pgnText || typeof pgnText !== 'string') {
    throw new Error('PGN text is empty.');
  }

  const normalized = pgnText.replace(/\r\n/g, '\n').trim();
  const games = splitIntoGames(normalized);

  const root = { san: null, parent: null, children: new Map(), labels: new Set() };

  for (const game of games) {
    const title = extractGameTitle(game.headers);
    const tokens = tokenizeMoveText(game.moveText);
    insertTokensIntoTree(root, tokens, title);
  }

  const rawBranches = [];
  function dfs(node, pathMoves, activeLabel) {
    const label = node.labels.size > 0 ? Array.from(node.labels)[0] : activeLabel;
    if (node.children.size === 0) {
      if (pathMoves.length > 0) {
        rawBranches.push({ moves: [...pathMoves], label });
      }
      return;
    }
    for (const child of node.children.values()) {
      pathMoves.push(child.san);
      dfs(child, pathMoves, label);
      pathMoves.pop();
    }
  }
  dfs(root, [], '');

  const validatedLines = [];
  const seenSignatures = new Set();

  rawBranches.forEach((branch) => {
    const chess = new Chess();
    const fens = [chess.fen()];
    const cleanMoves = [];
    let playerMoves = 0;

    for (let i = 0; i < branch.moves.length; i++) {
      const sanCandidate = branch.moves[i];
      let moveResult = null;
      try {
        moveResult = chess.move(sanCandidate, { strict: false });
      } catch {
        moveResult = null;
      }
      if (!moveResult) break;

      cleanMoves.push(moveResult.san);
      fens.push(chess.fen());

      const isWhiteMove = i % 2 === 0;
      if ((playerColor === 'white' && isWhiteMove) || (playerColor === 'black' && !isWhiteMove)) {
        playerMoves++;
      }
    }

    if (cleanMoves.length === 0 || playerMoves === 0) return;

    const signature = cleanMoves.join(' ');
    if (seenSignatures.has(signature)) return;
    seenSignatures.add(signature);

    const preview = formatMovePreview(cleanMoves.slice(0, 6));
    const baseLabel = branch.label && branch.label !== '?' ? `${branch.label} — ` : '';
    const lineName = `${baseLabel}${preview}${cleanMoves.length > 6 ? ' ...' : ''}`;

    validatedLines.push({
      name: lineName,
      moves: cleanMoves,
      fens,
      playerMoveCount: playerMoves,
    });
  });

  if (validatedLines.length === 0) {
    throw new Error('No valid playable opening lines were found in the PGN for this color.');
  }

  return validatedLines;
}

function splitIntoGames(text) {
  const lines = text.split('\n');
  const games = [];
  let headers = {};
  let moveLines = [];
  let inMoves = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const headerMatch = line.match(/^\[([A-Za-z0-9_]+)\s+"(.*)"\]$/);
    if (headerMatch) {
      if (inMoves && moveLines.length > 0) {
        games.push({ headers, moveText: moveLines.join(' ') });
        headers = {};
        moveLines = [];
        inMoves = false;
      }
      headers[headerMatch[1]] = headerMatch[2];
    } else {
      inMoves = true;
      moveLines.push(line);
    }
  }

  if (moveLines.length > 0) {
    games.push({ headers, moveText: moveLines.join(' ') });
  }

  return games;
}

function extractGameTitle(headers) {
  const parts = [];
  if (headers.Opening && headers.Opening !== '?') parts.push(headers.Opening);
  if (headers.Variation && headers.Variation !== '?') parts.push(headers.Variation);
  if (parts.length === 0 && headers.Event && headers.Event !== '?' && headers.Event !== 'Import') {
    parts.push(headers.Event);
  }
  return parts.join(': ');
}

function tokenizeMoveText(rawMoveText) {
  // Remove semicolon comments to end of line
  let cleaned = rawMoveText.replace(/;[^\n]*/g, ' ');
  // Remove brace comments { ... }
  cleaned = cleaned.replace(/\{[^}]*\}/g, ' ');
  // Pad parentheses so they become standalone tokens
  cleaned = cleaned.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ');

  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  const tokens = [];

  for (let tok of rawTokens) {
    if (tok === '(' || tok === ')') {
      tokens.push(tok);
      continue;
    }
    // Skip results and NAGs
    if (/^(1-0|0-1|1\/2-1\/2|\*|\$\d+)$/.test(tok)) continue;

    // Strip leading move numbers such as "1." or "12..."
    tok = tok.replace(/^\d+\.(?:\.\.)?/, '');
    if (!tok || /^\.+$/.test(tok)) continue;

    // Strip annotation glyphs like !, ?, !?, ?!
    tok = tok.replace(/[!?]+$/g, '');
    if (!tok) continue;

    tokens.push(tok);
  }

  return tokens;
}

function insertTokensIntoTree(root, tokens, label) {
  let currentParent = root;
  let lastNode = null;
  const stack = [];

  for (const token of tokens) {
    if (token === '(') {
      stack.push({ savedParent: currentParent, savedLast: lastNode });
      if (lastNode && lastNode.parent) {
        currentParent = lastNode.parent;
      }
      lastNode = null;
    } else if (token === ')') {
      const frame = stack.pop();
      if (frame) {
        currentParent = frame.savedParent;
        lastNode = frame.savedLast;
      }
    } else {
      let child = currentParent.children.get(token);
      if (!child) {
        child = {
          san: token,
          parent: currentParent,
          children: new Map(),
          labels: new Set(),
        };
        currentParent.children.set(token, child);
      }
      if (label) child.labels.add(label);
      lastNode = child;
      currentParent = child;
    }
  }
}

function formatMovePreview(moves) {
  const out = [];
  for (let i = 0; i < moves.length; i += 2) {
    const moveNum = Math.floor(i / 2) + 1;
    if (moves[i + 1]) {
      out.push(`${moveNum}. ${moves[i]} ${moves[i + 1]}`);
    } else {
      out.push(`${moveNum}. ${moves[i]}`);
    }
  }
  return out.join(' ');
}

module.exports = { parsePgnToLines };
