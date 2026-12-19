// Static positional analysis (pawn structure, files, king safety, piece placement, tactics-in-sight).
// Pure chess.js; no engine needed. All text is written for improving players.
import { Chess } from '../node_modules/chess.js/dist/esm/chess.js';

const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const FILES = 'abcdefgh';
const other = (c) => (c === 'w' ? 'b' : 'w');
const SIDE = { w: 'White', b: 'Black' };

function scan(c) {
  const pcs = []; // {sq,type,color,file,rank(1-8 from white)}
  c.board().forEach((row, r) => row.forEach((p, f) => { if (p) pcs.push({ sq: FILES[f] + (8 - r), type: p.type, color: p.color, file: f, rank: 8 - r }); }));
  return pcs;
}

/** Facts about one side. */
function side(c, pcs, col, fenParts) {
  const opp = other(col), mine = pcs.filter((p) => p.color === col), theirs = pcs.filter((p) => p.color === opp);
  const pawns = mine.filter((p) => p.type === 'p'), ePawns = theirs.filter((p) => p.type === 'p');
  const fwd = col === 'w' ? 1 : -1;
  const info = { notes: [], doubled: [], isolated: [], passed: [], hanging: [], threats: [], rookFiles: [], bishopPair: false, shield: 0, castled: false, kingFile: 0, undeveloped: 0, outposts: [], score: 0 };

  // pawn structure
  for (let f = 0; f < 8; f++) {
    const here = pawns.filter((p) => p.file === f);
    if (here.length > 1) info.doubled.push(FILES[f]);
  }
  for (const p of pawns) {
    const adj = pawns.some((q) => Math.abs(q.file - p.file) === 1);
    if (!adj) info.isolated.push(p.sq);
    const blocked = ePawns.some((q) => Math.abs(q.file - p.file) <= 1 && (q.rank - p.rank) * fwd > 0);
    if (!blocked) info.passed.push(p.sq);
  }

  // files for rooks
  for (const r of mine.filter((p) => p.type === 'r')) {
    const own = pawns.some((p) => p.file === r.file), en = ePawns.some((p) => p.file === r.file);
    if (!own && !en) info.rookFiles.push({ sq: r.sq, kind: 'open' });
    else if (!own && en) info.rookFiles.push({ sq: r.sq, kind: 'semi' });
  }

  // bishops / knights
  info.bishopPair = mine.filter((p) => p.type === 'b').length >= 2;
  for (const n of mine.filter((p) => p.type === 'n')) {
    const relRank = col === 'w' ? n.rank : 9 - n.rank;
    if (relRank < 4 || relRank > 6) continue;
    const supported = pawns.some((p) => Math.abs(p.file - n.file) === 1 && p.rank === n.rank - fwd);
    const kickable = ePawns.some((p) => Math.abs(p.file - n.file) === 1 && (p.rank - n.rank) * fwd > 0);
    if (supported && !kickable) info.outposts.push(n.sq);
  }
  const home = col === 'w' ? '1' : '8';
  info.undeveloped = mine.filter((p) => (p.type === 'n' || p.type === 'b') && p.sq[1] === home).length;

  // king
  const k = mine.find((p) => p.type === 'k');
  if (k) {
    info.kingFile = k.file;
    const backRank = col === 'w' ? 1 : 8;
    info.castled = k.rank === backRank && (k.file >= 6 || k.file <= 2);
    let sh = 0;
    for (let df = -1; df <= 1; df++) {
      const f = k.file + df; if (f < 0 || f > 7) continue;
      if (pawns.some((p) => p.file === f && (p.rank - k.rank) * fwd > 0 && (p.rank - k.rank) * fwd <= 2)) sh++;
    }
    info.shield = sh;
    info.kingOpenFile = [-1, 0, 1].some((df) => { const f = k.file + df; return f >= 0 && f <= 7 && !pawns.some((p) => p.file === f) && !ePawns.some((p) => p.file === f); });
    const rights = fenParts[2] || '-';
    info.canCastle = col === 'w' ? /[KQ]/.test(rights) : /[kq]/.test(rights);
    info.kingSq = k.sq;
  }

  // loose pieces (attacked and either undefended or attacked by something cheaper)
  for (const p of mine) {
    if (p.type === 'k' || p.type === 'p') continue;
    const att = c.attackers(p.sq, opp);
    if (!att.length) continue;
    const def = c.attackers(p.sq, col).length;
    const cheapest = Math.min(...att.map((s) => VAL[c.get(s).type]));
    if (!def) info.hanging.push(p.sq); else if (cheapest < VAL[p.type]) info.threats.push(p.sq);
  }
  info.material = mine.reduce((s, p) => s + (p.type === 'k' ? 0 : VAL[p.type]), 0);
  return info;
}

function phaseOf(pcs) {
  const minors = pcs.filter((p) => p.type !== 'k' && p.type !== 'p').length;
  return minors >= 12 ? 'opening' : minors >= 7 ? 'middlegame' : 'endgame';
}

export function analyze(fen) {
  let c; try { c = new Chess(fen); } catch { return null; }
  const pcs = scan(c), parts = fen.split(' ');
  return { fen, c, pcs, phase: phaseOf(pcs), w: side(c, pcs, 'w', parts), b: side(c, pcs, 'b', parts) };
}

const list = (a) => a.length <= 2 ? a.join(' and ') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
const pieceAt = (a, sq) => `${NAME[a.c.get(sq).type]} on ${sq}`;

/** Readable description of the position, grouped by theme. Returns [{theme, items:[string]}]. */
export function describePosition(fen) {
  const a = analyze(fen); if (!a) return [];
  const out = [];
  const add = (theme, items) => { if (items.length) out.push({ theme, items }); };

  const d = a.w.material - a.b.material;
  const mat = [];
  if (d === 0) mat.push('Material is level.');
  else mat.push(`${d > 0 ? 'White' : 'Black'} is up ${Math.abs(d)} point${Math.abs(d) > 1 ? 's' : ''} of material.`);
  for (const s of ['w', 'b']) if (a[s].bishopPair) mat.push(`${SIDE[s]} has the bishop pair — two bishops work well together in open positions.`);
  add('Material', mat);

  const pawns = [];
  for (const s of ['w', 'b']) {
    const x = a[s];
    if (x.doubled.length) pawns.push(`${SIDE[s]} has doubled pawns on the ${list(x.doubled)}-file — harder to defend and less flexible.`);
    if (x.isolated.length) pawns.push(`${SIDE[s]}'s pawn${x.isolated.length > 1 ? 's' : ''} on ${list(x.isolated)} ${x.isolated.length > 1 ? 'are' : 'is'} isolated (no friendly pawns beside ${x.isolated.length > 1 ? 'them' : 'it'}), so ${x.isolated.length > 1 ? 'they need' : 'it needs'} pieces to guard ${x.isolated.length > 1 ? 'them' : 'it'}.`);
    if (x.passed.length) pawns.push(`${SIDE[s]} has a passed pawn on ${list(x.passed)} — nothing can block it with a pawn, so it's a long-term trump${a.phase === 'endgame' ? ', especially in the endgame' : ''}.`);
  }
  add('Pawn structure', pawns);

  const act = [];
  for (const s of ['w', 'b']) {
    const x = a[s];
    for (const r of x.rookFiles) act.push(`${SIDE[s]}'s rook on ${r.sq} sits on ${r.kind === 'open' ? 'an open' : 'a semi-open'} file, giving it room to attack.`);
    for (const sq of x.outposts) act.push(`${SIDE[s]}'s ${pieceAt(a, sq)} is on a strong outpost: supported by a pawn and it can't be chased away by an enemy pawn.`);
    if (a.phase === 'opening' && x.undeveloped >= 2) act.push(`${SIDE[s]} still has ${x.undeveloped} minor pieces on the back rank — development is a priority.`);
  }
  add('Piece activity', act);

  const king = [];
  for (const s of ['w', 'b']) {
    const x = a[s]; if (!x.kingSq) continue;
    if (x.castled) {
      king.push(x.shield >= 3 ? `${SIDE[s]}'s king is castled behind a full pawn shield — safe for now.` : x.shield === 2 ? `${SIDE[s]}'s king is castled with a slightly thinned pawn shield.` : `${SIDE[s]}'s king is castled but has little pawn cover — watch for attacks.`);
      if (x.kingOpenFile) king.push(`There's an open or semi-open file next to ${SIDE[s]}'s king, a target for enemy rooks and the queen.`);
    } else if (a.phase !== 'endgame') {
      king.push(x.canCastle ? `${SIDE[s]}'s king is still in the centre; castling is still available.` : `${SIDE[s]}'s king is stuck in the centre and can no longer castle — a liability.`);
    }
  }
  add('King safety', king);

  const tac = [];
  for (const s of ['w', 'b']) {
    const x = a[s];
    for (const sq of x.hanging) tac.push(`${SIDE[s]}'s ${pieceAt(a, sq)} is attacked and undefended.`);
    for (const sq of x.threats) tac.push(`${SIDE[s]}'s ${pieceAt(a, sq)} is attacked by a less valuable piece.`);
  }
  if (a.c.inCheck()) tac.unshift(`${SIDE[a.c.turn()]} is in check.`);
  add('Tactics', tac);
  return out;
}

/** What a move changes: compare the position before and after, from the mover's point of view. */
export function moveImpact(fenBefore, fenAfter) {
  const A = analyze(fenBefore), B = analyze(fenAfter); if (!A || !B) return [];
  const me = A.c.turn(), op = other(me), M = SIDE[me], O = SIDE[op];
  const a = A[me], b = B[me], ao = A[op], bo = B[op];
  const r = [];
  // material
  if (bo.material < ao.material) r.push(`Wins ${ao.material - bo.material} point(s) of material.`);
  if (b.material < a.material) r.push(`Gives up ${a.material - b.material} point(s) of material for something else.`);
  // pawns
  if (b.doubled.length < a.doubled.length) r.push('Repairs a doubled-pawn weakness.');
  if (b.doubled.length > a.doubled.length) r.push('Accepts doubled pawns — a structural concession.');
  if (bo.doubled.length > ao.doubled.length) r.push(`Saddles ${O} with doubled pawns.`);
  if (bo.isolated.length > ao.isolated.length) r.push(`Leaves ${O} with an isolated pawn to defend.`);
  if (b.passed.length > a.passed.length) r.push(`Creates a passed pawn on ${list(b.passed.filter((s) => !a.passed.includes(s)))}.`);
  if (bo.passed.length < ao.passed.length) r.push(`Stops one of ${O}'s passed pawns.`);
  // files / outposts
  if (b.rookFiles.length > a.rookFiles.length) r.push('Puts a rook on an open or semi-open file.');
  if (b.outposts.length > a.outposts.length) r.push('Plants a piece on a strong outpost.');
  if (b.bishopPair && !a.bishopPair) r.push('Keeps the bishop pair.');
  if (bo.bishopPair === false && ao.bishopPair) r.push(`Takes away ${O}'s bishop pair.`);
  // king
  if (b.castled && !a.castled) r.push('Gets the king to safety.');
  if (b.shield < a.shield && b.castled) r.push('Weakens the pawn cover in front of its own king.');
  if (bo.shield < ao.shield && bo.castled) r.push(`Damages the pawn cover around ${O}'s king.`);
  if (bo.kingOpenFile && !ao.kingOpenFile) r.push(`Opens a file near ${O}'s king.`);
  // tactics
  const newThreats = bo.hanging.filter((s) => !ao.hanging.includes(s)), newThreats2 = bo.threats.filter((s) => !ao.threats.includes(s));
  for (const sq of newThreats) r.push(`Attacks ${O}'s undefended ${NAME[B.c.get(sq).type]} on ${sq}.`);
  for (const sq of newThreats2) r.push(`Attacks ${O}'s ${NAME[B.c.get(sq).type]} on ${sq} with a cheaper piece.`);
  const fixed = a.hanging.filter((s) => !b.hanging.includes(s));
  if (fixed.length && !B.c.isCheckmate()) r.push('Rescues or defends a piece that was loose.');
  if (b.hanging.length > a.hanging.length) r.push('Leaves a piece undefended — the engine presumably has a concrete follow-up.');
  if (a.undeveloped > b.undeveloped) r.push('Develops a minor piece.');
  return r.slice(0, 6);
}
