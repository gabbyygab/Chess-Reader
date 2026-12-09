import { Chess } from '../node_modules/chess.js/dist/esm/chess.js';

export const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const FILES = 'abcdefgh';
let NID = 1;

function mkNode(parent, m, fen) {
  return {
    id: NID++, parent, san: m ? m.san : '', from: m?.from, to: m?.to, promotion: m?.promotion,
    fen, children: [], comment: '',
  };
}

/**
 * Game model: a tree of moves. children[0] of every node is the main line,
 * children[1..] are variations. Each node can carry a comment.
 */
export class Game {
  constructor() { this.reset(); }

  reset(fen = START) {
    this.startFen = fen;
    this.root = mkNode(null, null, fen);
    this.cur = this.root;
    this.headers = {};
    this._c = null;
  }

  /** chess.js instance at the current node (history replayed so repetition works). */
  get chess() {
    if (!this._c || this._cNode !== this.cur) {
      const c = new Chess(this.startFen);
      for (const n of this.path().slice(1)) c.move({ from: n.from, to: n.to, promotion: n.promotion });
      this._c = c; this._cNode = this.cur;
    }
    return this._c;
  }
  get lastMove() { return this.cur.from ? this.cur : null; }

  path(node = this.cur) {
    const p = [];
    for (let n = node; n; n = n.parent) p.unshift(n);
    return p;
  }
  depth(node = this.cur) { return this.path(node).length - 1; }
  mainline() {
    const out = [];
    for (let n = this.root.children[0]; n; n = n.children[0]) out.push(n);
    return out;
  }
  find(id) {
    const st = [this.root];
    while (st.length) {
      const n = st.pop();
      if (n.id === id) return n;
      st.push(...n.children);
    }
    return null;
  }
  count(n = this.root) { return 1 + n.children.reduce((s, c) => s + this.count(c), 0); }
  /** Number of variation roots (nodes that are not the first child). */
  variationCount(scope = 'tree') {
    if (scope === 'path') return 0;
    let v = 0;
    const walk = (n) => { v += Math.max(0, n.children.length - 1); n.children.forEach(walk); };
    walk(this.root);
    return v;
  }
  hasMoves() { return this.root.children.length > 0; }
  /** Number of leaf nodes = number of distinct lines in the tree. */
  leafCount() {
    let n = 0;
    const walk = (x) => { if (!x.children.length) { if (x.parent) n++; } else x.children.forEach(walk); };
    walk(this.root);
    return n;
  }
  /** Longest line, in plies. */
  maxDepth() {
    const walk = (x) => 1 + Math.max(0, ...x.children.map(walk));
    return walk(this.root) - 1;
  }
  /** Merge another game's move tree into this one (same start position only). Existing moves are reused. */
  merge(other) {
    if (other.startFen !== this.startFen) return false;
    const keep = this.cur;
    const walk = (src, dst) => {
      if (src.comment && !dst.comment) dst.comment = src.comment;
      for (const c of src.children) {
        this.cur = dst;
        if (!this.play({ from: c.from, to: c.to, promotion: c.promotion })) continue;
        walk(c, this.cur);
      }
    };
    walk(other.root, this.root);
    this.cur = keep;
    return true;
  }

  // navigation
  goto(n) { if (n) this.cur = n; }
  back() { if (this.cur.parent) this.cur = this.cur.parent; }
  forward() { if (this.cur.children[0]) this.cur = this.cur.children[0]; }
  toStart() { this.cur = this.root; }
  toEnd() { while (this.cur.children[0]) this.cur = this.cur.children[0]; }
  pathIdx() {
    const out = [];
    for (let n = this.cur; n.parent; n = n.parent) out.unshift(n.parent.children.indexOf(n));
    return out;
  }
  goPathIdx(idx) {
    let n = this.root;
    for (const i of idx || []) { if (!n.children[i]) break; n = n.children[i]; }
    this.cur = n;
  }

  /** Play a move from the current node. Existing continuation is reused, otherwise a new branch is added. */
  play({ from, to, promotion }) {
    const c = new Chess(this.cur.fen);
    let m;
    try { m = c.move({ from, to, promotion }); } catch { return null; }
    if (!m) return null;
    let n = this.cur.children.find((x) => x.san === m.san);
    if (!n) { n = mkNode(this.cur, m, c.fen()); this.cur.children.push(n); }
    this.cur = n;
    return m;
  }

  /** Delete a node and everything after it. */
  deleteNode(n) {
    if (!n.parent) { this.root.children = []; this.cur = this.root; return; }
    const onPath = this.path().includes(n);
    n.parent.children = n.parent.children.filter((x) => x !== n);
    if (onPath) this.cur = n.parent;
  }
  canPromote(n = this.cur) { return !!n.parent && n.parent.children[0] !== n; }
  promote(n = this.cur) {
    if (!this.canPromote(n)) return;
    n.parent.children = [n, ...n.parent.children.filter((x) => x !== n)];
  }

  // ---------- PGN ----------
  _movetext({ scope = 'tree', comments = true, variations = true } = {}) {
    const on = scope === 'path' ? new Set(this.path()) : null;
    const kids = (n) => (on ? n.children.filter((c) => on.has(c)) : n.children);
    const cm = (t) => '{' + t.replace(/[{}]/g, (m) => (m === '{' ? '(' : ')')).replace(/\s+/g, ' ').trim() + '}';
    const tok = (n, force) => {
      const f = n.parent.fen.split(' ');
      if (f[1] === 'w') return `${f[5]}. ${n.san}`;
      return force ? `${f[5]}... ${n.san}` : n.san;
    };
    const seq = (par, idx) => {
      const out = [];
      let force = true, p = par, i = idx;
      for (;;) {
        const k = kids(p), n = k[i];
        if (!n) break;
        out.push(tok(n, force)); force = false;
        if (comments && n.comment) { out.push(cm(n.comment)); force = true; }
        if (variations && i === 0) {
          for (let j = 1; j < k.length; j++) { out.push('(' + seq(p, j) + ')'); force = true; }
        }
        p = n; i = 0;
      }
      return out.join(' ');
    };
    const head = comments && this.root.comment ? cm(this.root.comment) + ' ' : '';
    return head + seq(this.root, 0);
  }

  /** Numbered move text, no variations/comments (for previews). */
  moveText(scope = 'tree') { return this._movetext({ scope, comments: false, variations: false }); }

  pgn(headers = {}, scope = 'tree') {
    const all = { ...this.headers, ...headers };
    const order = ['Event', 'Site', 'Date', 'Round', 'White', 'Black', 'Result'];
    const q = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const lines = [];
    for (const k of order) lines.push(`[${k} "${q(all[k] ?? (k === 'Date' ? '????.??.??' : k === 'Result' ? '*' : '?'))}"]`);
    for (const [k, v] of Object.entries(all)) {
      if (order.includes(k) || k === 'SetUp' || k === 'FEN' || v === undefined || v === '') continue;
      lines.push(`[${k} "${q(v)}"]`);
    }
    if (this.startFen !== START) { lines.push('[SetUp "1"]'); lines.push(`[FEN "${this.startFen}"]`); }
    const result = all.Result || '*';
    const text = (this._movetext({ scope }) + ' ' + result).trim();
    const words = text.split(' ');
    const wrapped = [];
    let line = '';
    for (const w of words) {
      if (line && (line + ' ' + w).length > 80) { wrapped.push(line); line = w; } else line = line ? line + ' ' + w : w;
    }
    if (line) wrapped.push(line);
    return lines.join('\n') + '\n\n' + wrapped.join('\n');
  }

  /** Result of the game based on the end of the main line. */
  result() {
    let n = this.root;
    while (n.children[0]) n = n.children[0];
    const c = new Chess(n.fen);
    if (c.isCheckmate()) return c.turn() === 'w' ? '0-1' : '1-0';
    if (c.isDraw() || c.isStalemate()) return '1/2-1/2';
    return null;
  }

  /** Load PGN (with variations + comments) or FEN. Throws on invalid input. */
  load(text) {
    text = (text || '').trim();
    if (!text) throw new Error('Nothing to import');
    if (/^[prnbqkPRNBQK1-8]+(\/[prnbqkPRNBQK1-8]+){7}\s+[wb]\s/.test(text) && !text.includes('[')) {
      const c = new Chess(text);
      this.reset(c.fen());
      return { extra: 0 };
    }
    const games = text.split(/\r?\n\s*(?=\[Event\s)/);
    const g = games[0];
    const hdr = {};
    for (const m of g.matchAll(/\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]/g)) hdr[m[1]] = m[2].replace(/\\(.)/g, '$1');
    const body = g.replace(/\[(\w+)\s+"(?:[^"\\]|\\.)*"\]/g, '');
    const start = hdr.SetUp === '1' && hdr.FEN ? hdr.FEN : START;
    this.reset(new Chess(start).fen());
    this.headers = { ...hdr };
    delete this.headers.SetUp; delete this.headers.FEN;

    const re = /\{[^}]*\}|;[^\n]*|\(|\)|\$\d+|\d+\.+|1-0|0-1|1\/2-1\/2|\*|[^\s(){}$;]+/g;
    let cur = this.root;
    const stack = [];
    for (const m of body.matchAll(re)) {
      const t = m[0];
      if (t === '(') {
        if (!cur.parent) throw new Error('Variation before the first move');
        stack.push(cur); cur = cur.parent;
      } else if (t === ')') {
        if (!stack.length) throw new Error('Unbalanced parenthesis');
        cur = stack.pop();
      } else if (t[0] === '{' || t[0] === ';') {
        const txt = (t[0] === '{' ? t.slice(1, -1) : t.slice(1)).replace(/\[%[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
        if (txt) cur.comment = cur.comment ? cur.comment + ' ' + txt : txt;
      } else if (t[0] === '$' || /^\d+\.+$/.test(t) || /^\.+$/.test(t)) {
        continue;
      } else if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t)) {
        if (!stack.length) { if (!this.headers.Result) this.headers.Result = t; break; }
      } else {
        const san = t.replace(/[!?]+$/, '');
        const c = new Chess(cur.fen);
        let mv;
        try { mv = c.move(san); } catch { throw new Error(`Illegal move "${t}"`); }
        let n = cur.children.find((x) => x.san === mv.san);
        if (!n) { n = mkNode(cur, mv, c.fen()); cur.children.push(n); }
        cur = n;
      }
    }
    if (stack.length) throw new Error('Unbalanced parenthesis');
    this.cur = this.root;
    return { extra: games.length - 1 };
  }
}

/** Board UI bound to a Game. */
export class BoardView {
  constructor(el, game, opts = {}) {
    this.el = el;
    this.game = game;
    this.flipped = false;
    this.showLegal = opts.showLegal !== false;
    this.coords = opts.coords !== false;
    this.sel = null;
    this.drag = null;
    this.onchange = opts.onchange || (() => {});
    this.guard = null; // optional (move) => boolean; return false to refuse a move (used by the trainer)
    this.hint = null;  // square to highlight
    el.classList.add('board');
    el.addEventListener('pointerdown', (e) => this._down(e));
    window.addEventListener('pointermove', (e) => this._move(e));
    window.addEventListener('pointerup', (e) => this._up(e));
    this.render();
  }

  setFlipped(f) { this.flipped = f; this.render(); }
  flip() { this.setFlipped(!this.flipped); }

  _sqAt(x, y) {
    const r = this.el.getBoundingClientRect();
    let f = Math.floor(((x - r.left) / r.width) * 8);
    let rk = Math.floor(((y - r.top) / r.height) * 8);
    if (f < 0 || f > 7 || rk < 0 || rk > 7) return null;
    if (this.flipped) { f = 7 - f; rk = 7 - rk; }
    return FILES[f] + (8 - rk);
  }

  render() {
    const g = this.game;
    const c = g.chess;
    const last = g.lastMove;
    const inCheck = c.inCheck();
    const turn = c.turn();
    const legal = this.sel && this.showLegal ? c.moves({ square: this.sel, verbose: true }) : [];
    const targets = new Map(legal.map((m) => [m.to, m]));
    let html = '';
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const file = this.flipped ? 7 - f : f;
        const rank = this.flipped ? r : 7 - r;
        const sq = FILES[file] + (rank + 1);
        const dark = (file + rank) % 2 === 0;
        const p = c.get(sq);
        const cls = ['sq', dark ? 'dk' : 'lt'];
        if (last && (last.from === sq || last.to === sq)) cls.push('last');
        if (this.sel === sq) cls.push('sel');
        if (this.hint === sq) cls.push('hint');
        if (inCheck && p && p.type === 'k' && p.color === turn) cls.push('check');
        if (targets.has(sq)) cls.push(p ? 'cap' : 'dot');
        let inner = '';
        if (p) {
          const hide = this.drag && this.drag.from === sq && this.drag.moved ? ' ghosted' : '';
          inner += `<span class="pc c${p.color} ${p.type}${hide}"></span>`;
        }
        if (this.coords) {
          if (f === 0) inner += `<i class="rk">${rank + 1}</i>`;
          if (r === 7) inner += `<i class="fl">${FILES[file]}</i>`;
        }
        html += `<div class="${cls.join(' ')}" data-sq="${sq}">${inner}</div>`;
      }
    }
    this.el.innerHTML = html;
  }

  _down(e) {
    if (e.button !== 0 || this.promoting) return;
    const sq = this._sqAt(e.clientX, e.clientY);
    if (!sq) return;
    const c = this.game.chess;
    const p = c.get(sq);
    if (this.sel && this.sel !== sq && this._legalTo(this.sel, sq)) {
      this._attempt(this.sel, sq);
      return;
    }
    if (p && p.color === c.turn()) {
      this.sel = sq;
      this.drag = { from: sq, moved: false, x: e.clientX, y: e.clientY, p };
      this.render();
    } else {
      this.sel = null;
      this.render();
    }
  }

  _legalTo(from, to) {
    return this.game.chess.moves({ square: from, verbose: true }).some((m) => m.to === to);
  }

  _move(e) {
    const d = this.drag;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
    const size = this.el.getBoundingClientRect().width / 8;
    if (!d.moved) {
      d.moved = true;
      const g = document.createElement('div');
      g.className = 'dragghost pc c' + d.p.color + ' ' + d.p.type;
      g.style.width = g.style.height = size + 'px';
      document.body.appendChild(g);
      d.ghost = g;
      this.render();
    }
    d.ghost.style.left = e.clientX - size / 2 + 'px';
    d.ghost.style.top = e.clientY - size / 2 + 'px';
  }

  _up(e) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    d.ghost?.remove();
    if (d.moved) {
      const to = this._sqAt(e.clientX, e.clientY);
      if (to && to !== d.from && this._legalTo(d.from, to)) { this._attempt(d.from, to); return; }
      this.sel = null;
    }
    this.render();
  }

  async _attempt(from, to) {
    const p = this.game.chess.get(from);
    let promotion;
    if (p && p.type === 'p' && (to[1] === '8' || to[1] === '1')) {
      promotion = await this._askPromotion(p.color);
      if (!promotion) { this.sel = null; this.render(); return; }
    }
    if (this.guard && !this.guard({ from, to, promotion })) { this.sel = null; this.render(); return; }
    const m = this.game.play({ from, to, promotion });
    this.sel = null;
    this.render();
    if (m) this.onchange('move', m);
  }

  _askPromotion(color) {
    return new Promise((resolve) => {
      this.promoting = true;
      const ov = document.createElement('div');
      ov.className = 'promo';
      ov.innerHTML = ['q', 'r', 'b', 'n'].map((t) => `<button data-t="${t}" class="pc c${color} ${t}"></button>`).join('');
      const done = (v) => { this.promoting = false; ov.remove(); resolve(v); };
      ov.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        done(b ? b.dataset.t : null);
      });
      this.el.parentElement.appendChild(ov);
    });
  }

  refresh() { this.sel = null; this.render(); }
}
