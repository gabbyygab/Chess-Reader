// Beginner-friendly, rule-based explanation of a Stockfish line.
// Inspired by coderpotter/chess-move-explainer (rewritten for chess.js; scores are White-relative).
import { Chess } from '../node_modules/chess.js/dist/esm/chess.js';
import { describePosition, moveImpact } from './position.js';

const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function evalText(m, white) { // m: {cp, mate} White-relative
  if (m.mate != null) {
    const w = m.mate > 0;
    return `${w ? 'White' : 'Black'} has a forced checkmate in ${Math.abs(m.mate)}.`;
  }
  const cp = m.cp || 0, a = Math.abs(cp) / 100;
  if (a < 0.5) return 'The position is roughly equal.';
  const who = cp > 0 ? 'White' : 'Black';
  const how = a >= 10 ? 'completely winning' : a >= 5 ? 'clearly winning' : a >= 3 ? 'significantly better' : a >= 1.5 ? 'better' : 'slightly better';
  return `${who} is ${how} (${(cp > 0 ? '+' : '−') + a.toFixed(1)}).`;
}

function phase(c) {
  let n = 0;
  for (const row of c.board()) for (const s of row) if (s && s.type !== 'k' && s.type !== 'p') n++;
  const full = Number(c.fen().split(' ')[5]) || 1;
  if (full <= 10 && n >= 12) return 'opening';
  return n >= 7 ? 'middlegame' : 'endgame';
}

/** @param {string} fen position before the move  @param {{pv:string[],cp:number|null,mate:number|null}} line  */
export function explainLine(fen, line) {
  let c; try { c = new Chess(fen); } catch { return null; }
  const uci = line.pv || [];
  if (!uci.length) return null;
  const us = c.turn() === 'w' ? 'White' : 'Black';
  const first = uci[0];
  const piece = c.get(first.slice(0, 2));
  let mv; try { mv = c.move({ from: first.slice(0, 2), to: first.slice(2, 4), promotion: first[4] }); } catch { mv = null; }
  if (!mv || !piece) return null;
  const ph = phase(new Chess(fen));
  const why = [];
  const desc = `${NAME[mv.piece][0].toUpperCase() + NAME[mv.piece].slice(1)} ${mv.from} → ${mv.to}`;

  if (mv.flags.includes('k') || mv.flags.includes('q')) why.push('Castling tucks the king away safely and brings a rook into play.');
  if (mv.captured) {
    const gain = VAL[mv.captured] - VAL[mv.piece];
    const recapture = c.attackers(mv.to, c.turn()).length > 0; // c.turn() is now the opponent
    why.push(`Captures a ${NAME[mv.captured]}` + (!recapture ? ' — and it cannot be recaptured, so it wins material.' : gain > 0 ? ' — a favourable trade, winning material.' : gain === 0 ? ' — an even exchange.' : ', trading a more valuable piece for it (the engine sees a payoff further on).'));
  }
  if (mv.promotion) why.push(`The pawn promotes to a ${NAME[mv.promotion]}.`);
  if (c.isCheckmate()) why.push('This is checkmate.');
  else if (c.inCheck()) why.push('Gives check, forcing a reply.');

  const toFile = mv.to[0], toRank = Number(mv.to[1]);
  const center = ['d', 'e'].includes(toFile) && [4, 5].includes(toRank);
  if (!mv.captured && center && (mv.piece === 'p' || mv.piece === 'n')) why.push('Takes or contests the centre, which gives your pieces more room.');
  if (ph === 'opening') {
    if ((mv.piece === 'n' || mv.piece === 'b') && /[1-8]/.test(mv.from[1]) && (mv.from[1] === '1' || mv.from[1] === '8')) why.push('Develops a minor piece toward the action.');
    if (mv.piece === 'q' && !mv.captured) why.push('An early queen move can be exposed to attack — the engine sees a concrete reason here.');
  }
  if (ph === 'endgame' && mv.piece === 'k') why.push('In the endgame the king is a strong, active piece.');
  if (ph === 'endgame' && mv.piece === 'p' && !mv.promotion) why.push('Pushes a pawn closer to promotion.');
  if (mv.piece === 'r' && !mv.captured && (mv.to[0] === 'd' || mv.to[0] === 'e' || mv.to[0] === 'c')) why.push('Places the rook on a central file.');
  if (!why.length) why.push('Improves the position of the piece without any immediate tactic.');

  const impact = moveImpact(fen, c.fen());
  // follow-up: what happens next in the engine's line
  const seq = [mv.san];
  const names = [`${us}`];
  for (let i = 1; i < Math.min(uci.length, 4); i++) {
    let m; try { m = c.move({ from: uci[i].slice(0, 2), to: uci[i].slice(2, 4), promotion: uci[i][4] }); } catch { m = null; }
    if (!m) break;
    seq.push(m.san); names.push(m.color === 'w' ? 'White' : 'Black');
  }
  let next = '';
  if (seq.length > 1) next = 'Likely continuation: ' + seq.map((s, i) => `${names[i]} ${s}`).join(', then ') + '.';

  const advice = { opening: 'Opening: develop pieces, control the centre, castle early.', middlegame: 'Middlegame: look for tactics and improve your worst-placed piece.', endgame: 'Endgame: activate the king and push passed pawns.' }[ph];
  return { san: mv.san, desc, why, impact, themes: describePosition(fen), next, eval: evalText(line), advice, us };
}
