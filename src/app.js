import { PdfViewer } from './pdfviewer.js';
import { Game, BoardView } from './board.js';
import { Chess } from '../node_modules/chess.js/dist/esm/chess.js';
import { explainLine } from './explain.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const api = window.api;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const baseName = (p) => p.split(/[\\/]/).pop().replace(/\.pdf$/i, '');

/* ------------------------------------------------------------ store */
let store = {
  prefs: {
    theme: 'dark', boardTheme: 'green', showLegal: true, coords: true,
    pdfMode: 'scroll', defaultFit: 'width', pdfFilter: 'none', restoreLast: true,
    chessW: null, boardSize: null, sidebarW: null,
    sfOn: true, sfArrows: true, sfHash: 1024, sfThreads: 0, sfDepth: 0,
  },
  books: {}, lines: [], games: [], reps: [], lastBook: null,
};
let saveT;
const persist = () => { clearTimeout(saveT); saveT = setTimeout(() => api.storeSet(store), 300); };
window.addEventListener('beforeunload', () => api.storeSetSync(store));
const prefs = () => store.prefs;

/* ------------------------------------------------------------ ui helpers */
let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => (t.hidden = true), 2400);
}

/** Generic modal. fields: {name,label,type:text|textarea|select|checkbox|static|number,value,options,rows} */
function ask({ title, message, fields = [], ok = 'Save', danger = false, onBuilt }) {
  return new Promise((resolve) => {
    const dlg = $('#dlg'), form = $('#dlgForm');
    form.replaceChildren();
    const h = document.createElement('h3'); h.textContent = title; form.append(h);
    if (message) { const p = document.createElement('div'); p.textContent = message; p.style.whiteSpace = 'pre-wrap'; form.append(p); }
    for (const f of fields) {
      const lab = document.createElement('label');
      let el;
      if (f.type === 'textarea') { el = document.createElement('textarea'); el.rows = f.rows || 4; el.value = f.value ?? ''; }
      else if (f.type === 'select') {
        el = document.createElement('select');
        for (const [v, l] of f.options) { const o = document.createElement('option'); o.value = v; o.textContent = l; el.append(o); }
        el.value = f.value;
      } else if (f.type === 'static') { el = document.createElement('div'); el.className = 'muted small'; el.textContent = f.value; }
      else { el = document.createElement('input'); el.type = f.type || 'text'; if (f.type === 'checkbox') el.checked = !!f.value; else el.value = f.value ?? ''; }
      el.name = f.name || '';
      if (f.type === 'checkbox') { lab.className = 'chk'; lab.append(el, document.createTextNode(f.label)); }
      else { lab.append(document.createTextNode(f.label || ''), el); }
      form.append(lab);
    }
    const btns = document.createElement('div'); btns.className = 'btns';
    const c = document.createElement('button'); c.value = 'cancel'; c.textContent = 'Cancel'; c.formNoValidate = true;
    const o = document.createElement('button'); o.value = 'ok'; o.textContent = ok; o.className = danger ? '' : 'accent';
    if (danger) o.style.cssText = 'background:#c0392b;border-color:#c0392b;color:#fff';
    btns.append(c, o); form.append(btns);
    onBuilt?.(form);
    const onClose = () => {
      if (dlg.returnValue !== 'ok') return resolve(null);
      const vals = {};
      for (const f of fields) {
        if (!f.name) continue;
        const el = form.elements[f.name];
        vals[f.name] = f.type === 'checkbox' ? el.checked : el.value;
      }
      resolve(vals);
    };
    dlg.returnValue = '';
    dlg.addEventListener('close', onClose, { once: true });
    dlg.showModal();
    const first = form.querySelector('input:not([type=checkbox]), textarea, select');
    (first || o).focus();
    if (first && first.select) first.select();
  });
}
const confirmBox = (title, message, ok = 'Delete') => ask({ title, message, ok, danger: true }).then((v) => !!v);

function showMenu(items, anchor) {
  const m = $('#menu');
  m.replaceChildren();
  if (!items.length) { const d = document.createElement('div'); d.className = 'empty'; d.textContent = 'Nothing here yet'; m.append(d); }
  for (const it of items) {
    const b = document.createElement('button');
    b.textContent = it.label; b.title = it.title || '';
    b.onclick = () => { closeMenu(); it.run(); };
    m.append(b);
  }
  m.hidden = false;
  const r = anchor.getBoundingClientRect();
  m.style.left = Math.min(r.left, innerWidth - 430) + 'px';
  m.style.top = r.bottom + 4 + 'px';
}
const closeMenu = () => ($('#menu').hidden = true);
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#menu') && !e.target.closest('#btnRecent')) closeMenu(); });

/* ------------------------------------------------------------ PDF */
const scroller = $('#scroller');
const viewer = new PdfViewer(scroller, $('#pages'));
let book = null; // { id, name }
const bstate = () => (book ? (store.books[book.id] ||= { bookmarks: [] }) : null);

function saveBookState() {
  const s = bstate();
  if (!s) return;
  Object.assign(s, { page: viewer.page, scale: viewer.scale, fit: viewer.fit, rotation: viewer.rotation, mode: viewer.mode });
  persist();
}

viewer.onpage = (n) => {
  $('#pageNum').value = n;
  if (!book) return;
  saveBookState();
  const has = bstate().bookmarks.some((b) => b.page === n);
  $('#btnBookmark').style.background = has ? 'var(--accent)' : '';
};
viewer.onzoom = (s, fit) => {
  const sel = $('#zoomSel'), custom = sel.querySelector('[value=custom]');
  const preset = fit ? null : [...sel.options].find((o) => !['custom', 'width', 'page'].includes(o.value) && Math.abs(+o.value - s) < 0.005);
  if (fit) { sel.value = fit; custom.hidden = true; }
  else if (preset) { sel.value = preset.value; custom.hidden = true; }
  else { custom.textContent = Math.round(s * 100) + '%'; custom.hidden = false; sel.value = 'custom'; }
  if (book) saveBookState();
};

async function openBook(id, page, imported) {
  let data;
  try { data = await api.readPdf(id); }
  catch (e) { toast('That book is no longer in the library'); return false; }
  book = null;
  const prev = store.books[id] || {};
  try {
    await viewer.load(data, {
      page: page || prev.page || 1,
      scale: prev.scale,
      fit: prev.fit === undefined ? prefs().defaultFit : prev.fit,
      rotation: prev.rotation || 0,
      mode: prev.mode || prefs().pdfMode,
    });
  } catch (e) {
    toast('Not a readable PDF: ' + (e.message || e));
    return false;
  }
  const info = await viewer.getInfo();
  const s = (store.books[id] ||= { bookmarks: [] });
  if (imported) { s.file = imported.name; s.size = imported.size; }
  book = { id, name: (info.Title && info.Title.trim()) || s.title || baseName(s.file || id) };
  s.lastOpened = Date.now(); s.title = book.name; s.inLibrary = true;
  store.lastBook = id;
  persist();
  $('#empty').hidden = true;
  $('#pageCount').textContent = viewer.numPages;
  $('#pageNum').max = viewer.numPages;
  $('#modeSel').value = viewer.mode;
  document.title = book.name + ' — Chess Reader';
  viewer.onpage(viewer.page);
  viewer.onzoom(viewer.scale, viewer.fit);
  buildToc(); renderBookmarks();
  $('#findList').replaceChildren(); $('#findStatus').textContent = '';
  scroller.focus();
  return true;
}

/** Copy a PDF from disk into the app's library, then open it. */
async function importAndOpen(path) {
  let info;
  try { info = await api.importPdf(path); }
  catch (e) { toast('Could not add that file: ' + (e.message || e)); return false; }
  return openBook(info.id, null, info);
}

async function pickBook() {
  const p = await api.pickPdf();
  if (p) importAndOpen(p);
}

/* toolbar wiring */
$('#btnOpen').onclick = pickBook;
$('#btnRecent').onclick = (e) => {
  const items = Object.entries(store.books)
    .filter(([, b]) => b.inLibrary)
    .sort((a, b) => (b[1].lastOpened || 0) - (a[1].lastOpened || 0))
    .map(([id, b]) => ({ label: `${b.title || baseName(b.file || id)}  ·  p.${b.page || 1}`, title: b.file || id, run: () => openBook(id) }));
  if (items.length) items.push({ label: 'Remove a book from the library…', run: removeBookDialog });
  showMenu(items, e.currentTarget);
};
async function removeBookDialog() {
  const list = Object.entries(store.books).filter(([, b]) => b.inLibrary);
  if (!list.length) return;
  const v = await ask({
    title: 'Remove book from library', ok: 'Remove', danger: true,
    message: 'Deletes the stored copy of the PDF plus its bookmarks and reading position. The original file is not touched. Saved opening lines keep their notes but lose the page link.',
    fields: [{ name: 'id', label: 'Book', type: 'select', value: list[0][0], options: list.map(([id, b]) => [id, b.title || b.file || id]) }],
  });
  if (!v) return;
  await api.removePdf(v.id);
  delete store.books[v.id];
  if (store.lastBook === v.id) store.lastBook = null;
  if (book?.id === v.id) { book = null; location.reload(); }
  persist(); toast('Book removed');
}
$('#prev').onclick = () => viewer.prev();
$('#next').onclick = () => viewer.next();
$('#pageNum').addEventListener('change', (e) => viewer.goTo(+e.target.value));
$('#pageNum').addEventListener('keydown', (e) => { if (e.key === 'Enter') { viewer.goTo(+e.target.value); scroller.focus(); } });
$('#zoomIn').onclick = () => viewer.zoomBy(1.15);
$('#zoomOut').onclick = () => viewer.zoomBy(1 / 1.15);
$('#zoomSel').onchange = (e) => {
  const v = e.target.value;
  if (v === 'width' || v === 'page') viewer.setFit(v); else if (v !== 'custom') viewer.setZoom(+v);
};
$('#rotL').onclick = () => viewer.rotate(-90);
$('#rotR').onclick = () => viewer.rotate(90);
$('#modeSel').onchange = (e) => viewer.setMode(e.target.value);
$('#filterSel').onchange = (e) => { prefs().pdfFilter = e.target.value; applyPrefs(); persist(); };
$('#btnPrefs').onclick = openPrefs;
/* Ctrl+wheel zoom: coalesced per frame, anchored under the cursor */
let zoomAcc = 1, zoomRaf = 0, zoomPt = [0, 0];
function queueZoom(f, x, y) {
  zoomAcc *= f; zoomPt = [x, y];
  if (zoomRaf) return;
  zoomRaf = setTimeout(() => {
    zoomRaf = 0;
    const k = zoomAcc; zoomAcc = 1;
    viewer.zoomAt(k, zoomPt[0], zoomPt[1]);
  }, 16);
}
scroller.addEventListener('wheel', (e) => {
  if (!e.ctrlKey || !viewer.loaded) return;
  e.preventDefault();
  queueZoom(Math.exp(-e.deltaY * 0.0015 * (e.deltaMode === 1 ? 16 : 1)), e.clientX, e.clientY);
}, { passive: false });

/* Middle mouse button: hand tool. Drag = pan, Ctrl+drag = zoom (up = in, down = out). */
(() => {
  let st = null;
  scroller.addEventListener('mousedown', (e) => {
    if (e.button !== 1 || !viewer.loaded) return;
    e.preventDefault(); // no browser autoscroll
    st = { x: e.clientX, y: e.clientY, sl: scroller.scrollLeft, st: scroller.scrollTop, zoom: e.ctrlKey, ly: e.clientY };
    scroller.classList.add('panning');
  });
  window.addEventListener('mousemove', (e) => {
    if (!st) return;
    if (st.zoom) {
      queueZoom(Math.exp((st.ly - e.clientY) * 0.01), st.x, st.y);
      st.ly = e.clientY;
    } else {
      scroller.scrollLeft = st.sl - (e.clientX - st.x);
      scroller.scrollTop = st.st - (e.clientY - st.y);
    }
  });
  const end = () => { if (st) { st = null; scroller.classList.remove('panning'); } };
  window.addEventListener('mouseup', (e) => { if (e.button === 1) end(); });
  window.addEventListener('blur', end);
  scroller.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
})();

/* sidebar */
function showSidebar(tab) {
  const sb = $('#sidebar');
  if (tab) {
    sb.hidden = false;
    $$('#sideTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    ['toc', 'bm', 'find'].forEach((t) => ($('#tab-' + t).hidden = t !== tab));
  } else sb.hidden = !sb.hidden;
  if (tab === 'find') { $('#findInput').focus(); $('#findInput').select(); }
}
$('#btnSidebar').onclick = () => {
  const open = !$('#sidebar').hidden;
  if (open) $('#sidebar').hidden = true; else showSidebar($('#sideTabs .on').dataset.tab);
};
$$('#sideTabs button[data-tab]').forEach((b) => (b.onclick = () => showSidebar(b.dataset.tab)));
$('#sbClose').onclick = () => { $('#sidebar').hidden = true; scroller.focus(); };
$('#btnSearch').onclick = () => {
  if (!$('#sidebar').hidden && !$('#tab-find').hidden) $('#sbClose').click(); else showSidebar('find');
};
$('#sidebar').addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#sbClose').click(); });

async function buildToc() {
  const host = $('#tab-toc');
  host.replaceChildren();
  const outline = await viewer.getOutline().catch(() => []);
  if (!outline.length) { host.innerHTML = '<div class="empty">This book has no table of contents.<br>Use bookmarks instead.</div>'; return; }
  const mk = (items) => {
    const ul = document.createElement('ul');
    for (const it of items) {
      const li = document.createElement('li');
      if (it.items.length) li.classList.add('closed');
      const row = document.createElement('div'); row.className = 'row2';
      const tw = document.createElement('button'); tw.className = 'tw' + (it.items.length ? '' : ' leaf'); tw.textContent = '▸';
      tw.onclick = () => { li.classList.toggle('closed'); tw.textContent = li.classList.contains('closed') ? '▸' : '▾'; };
      const b = document.createElement('button'); b.className = 'tocItem'; b.textContent = it.title;
      b.onclick = () => viewer.goToDest(it.dest);
      row.append(tw, b); li.append(row);
      if (it.items.length) li.append(mk(it.items));
      ul.append(li);
    }
    return ul;
  };
  const wrap = document.createElement('div'); wrap.className = 'toc'; wrap.append(mk(outline));
  host.append(wrap);
}

/* bookmarks */
function renderBookmarks() {
  const host = $('#tab-bm');
  host.replaceChildren();
  const s = bstate();
  if (!s || !s.bookmarks.length) { host.innerHTML = '<div class="empty">No bookmarks.<br>Press <kbd>Ctrl+B</kbd> to bookmark the current page.</div>'; return; }
  [...s.bookmarks].sort((a, b) => a.page - b.page).forEach((b) => {
    const row = document.createElement('div'); row.className = 'bmItem';
    const t = document.createElement('span'); t.className = 't'; t.textContent = `p.${b.page}  ${b.label}`; t.onclick = () => viewer.goTo(b.page);
    const x = document.createElement('button'); x.className = 'xbtn'; x.textContent = '✕'; x.title = 'Remove';
    x.onclick = () => { s.bookmarks = s.bookmarks.filter((q) => q !== b); persist(); renderBookmarks(); viewer.onpage(viewer.page); };
    row.append(t, x); host.append(row);
  });
}
async function toggleBookmark() {
  if (!book) return toast('Open a book first');
  const s = bstate(), n = viewer.page;
  const ex = s.bookmarks.find((b) => b.page === n);
  if (ex) { s.bookmarks = s.bookmarks.filter((b) => b !== ex); toast(`Removed bookmark on p.${n}`); }
  else {
    const v = await ask({ title: `Bookmark page ${n}`, fields: [{ name: 'label', label: 'Label', value: '' }] });
    if (!v) return;
    s.bookmarks.push({ page: n, label: v.label.trim() || 'Bookmark' });
    toast(`Bookmarked p.${n}`);
  }
  persist(); renderBookmarks(); viewer.onpage(n);
}
$('#btnBookmark').onclick = toggleBookmark;

/* search */
$('#findForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!viewer.loaded) return toast('Open a book first');
  const term = $('#findInput').value.trim();
  const list = $('#findList'), status = $('#findStatus');
  list.replaceChildren();
  viewer.setTerm(term);
  if (!term) { status.textContent = ''; return; }
  let count = 0, firstGone = false;
  status.textContent = 'Searching…';
  const res = await viewer.search(term,
    (n, total) => (status.textContent = `Searching… ${n}/${total} pages · ${count} hits`),
    (h) => {
      count++;
      const b = document.createElement('button'); b.className = 'hitItem';
      const pre = h.snippet.slice(0, h.start), mid = h.snippet.slice(h.start, h.start + h.len), post = h.snippet.slice(h.start + h.len);
      b.innerHTML = `<b>p.${h.page}</b> ${esc(pre)}<mark>${esc(mid)}</mark>${esc(post)}`;
      b.onclick = () => { $$('.hitItem.on', list).forEach((x) => x.classList.remove('on')); b.classList.add('on'); viewer.goTo(h.page); };
      list.append(b);
      if (!firstGone) { firstGone = true; viewer.goTo(h.page); b.classList.add('on'); }
    });
  if (res !== null) status.textContent = count ? `${count}${count >= 1000 ? '+' : ''} hits` : 'No results';
});

/* drag & drop */
addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dropping'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
addEventListener('drop', async (e) => {
  e.preventDefault();
  document.body.classList.remove('dropping');
  const f = e.dataTransfer.files[0];
  if (!f) return;
  if (/\.pdf$/i.test(f.name)) importAndOpen(api.pathForFile(f));
  else if (/\.(pgn|txt)$/i.test(f.name)) importText(await f.text());
});

/* ------------------------------------------------------------ Chess */
const game = new Game();
const board = new BoardView($('#board'), game, { onchange: () => updateChess() });
let trainer = null; // active repertoire training session (see trainer section)

function adopt(t) {
  game.startFen = t.startFen; game.root = t.root; game.cur = t.root; game.headers = t.headers; game._c = null;
}
function saveWork() {
  store.work = { pgn: game.pgn({}, 'tree'), at: game.pathIdx(), flipped: board.flipped };
  persist();
}
const moveLabel = (n) => {
  const f = n.parent.fen.split(' ');
  return `${f[5]}${f[1] === 'w' ? '.' : '…'} ${n.san}`;
};

function renderMoves() {
  const cur = game.cur;
  const cls = (n) => 'mv' + (n === cur ? ' cur' : '') + (n.comment ? ' has' : '');
  const num = (n, force) => {
    const f = n.parent.fen.split(' ');
    if (f[1] === 'w') return `<span class="mn">${f[5]}.</span>`;
    return force ? `<span class="mn">${f[5]}…</span>` : '';
  };
  const seq = (par, idx) => {
    let html = '', force = true, p = par, i = idx;
    for (;;) {
      const n = p.children[i];
      if (!n) break;
      html += num(n, force) + `<span class="${cls(n)}" data-id="${n.id}">${esc(n.san)}</span>`;
      force = false;
      if (n.comment) { html += `<span class="cmt" data-id="${n.id}">${esc(n.comment)}</span>`; force = true; }
      if (i === 0) {
        for (let j = 1; j < p.children.length; j++) { html += `<div class="var">${seq(p, j)}</div>`; force = true; }
      }
      p = n; i = 0;
    }
    return html;
  };
  const rc = game.root.comment ? `<span class="cmt" data-id="${game.root.id}">${esc(game.root.comment)}</span>` : '';
  const ml = $('#moveList');
  ml.innerHTML = rc + seq(game.root, 0) || '<span class="muted">Make a move on the board, or import a PGN. Playing a different move from an earlier position creates a branch.</span>';
  const curEl = ml.querySelector('.mv.cur'); // scroll only the move list, never the page/pane
  if (curEl) {
    const r = curEl.getBoundingClientRect(), mr = ml.getBoundingClientRect();
    if (r.top < mr.top) ml.scrollTop -= mr.top - r.top + 4;
    else if (r.bottom > mr.bottom) ml.scrollTop += r.bottom - mr.bottom + 4;
  }
}

function updateChess({ keepComment = false } = {}) {
  if (trainer) return;
  const c = game.chess, cur = game.cur;
  renderMoves();
  $('#turnInfo').textContent = (c.turn() === 'w' ? 'White' : 'Black') + ' to move';
  let st = '';
  if (c.isCheckmate()) st = `Checkmate — ${c.turn() === 'w' ? 'Black' : 'White'} wins`;
  else if (c.isStalemate()) st = 'Stalemate';
  else if (c.isThreefoldRepetition()) st = 'Draw by repetition';
  else if (c.isInsufficientMaterial()) st = 'Draw — insufficient material';
  else if (c.isDraw()) st = 'Draw';
  else if (c.inCheck()) st = 'Check';
  const hd = game.headers;
  const title = hd.White && hd.Black && hd.White !== '?' ? `${hd.White} – ${hd.Black}${hd.Event && hd.Event !== '?' ? ' · ' + hd.Event : ''}` : '';
  $('#gameStatus').textContent = [title, st].filter(Boolean).join('   ') || ' ';
  $('#cStart').disabled = $('#cBack').disabled = !cur.parent;
  $('#cFwd').disabled = $('#cEnd').disabled = !cur.children.length;
  $('#cDel').disabled = !cur.parent;
  $('#cPromote').disabled = !game.canPromote();
  $('#cmtLabel').textContent = cur.parent ? `Comment on ${moveLabel(cur)}` : 'Comment on the starting position';
  if (!keepComment) $('#cmt').value = cur.comment;
  board.refresh();
  saveWork();
}

let cmtT;
$('#cmt').addEventListener('input', (e) => {
  game.cur.comment = e.target.value;
  clearTimeout(cmtT);
  cmtT = setTimeout(() => { renderMoves(); saveWork(); }, 350);
});
$('#moveList').addEventListener('click', (e) => {
  const m = e.target.closest('.mv, .cmt');
  if (m && !lockMsg()) { game.goto(game.find(+m.dataset.id)); updateChess(); }
});
const nav = (f) => { if (lockMsg()) return; f(); updateChess(); };
$('#cStart').onclick = () => nav(() => game.toStart());
$('#cBack').onclick = () => nav(() => game.back());
$('#cFwd').onclick = () => nav(() => game.forward());
$('#cEnd').onclick = () => nav(() => game.toEnd());
$('#cFlip').onclick = () => { board.flip(); saveWork(); };
$('#cPromote').onclick = () => nav(() => game.promote());
async function deleteHere() {
  if (lockMsg()) return;
  const n = game.cur;
  if (!n.parent) return;
  const cnt = game.count(n);
  if (cnt > 1 && !(await confirmBox('Delete this move?', `Deletes ${moveLabel(n)} and the ${cnt - 1} move(s) after it, including any branches.`, 'Delete'))) return;
  game.deleteNode(n); updateChess();
}
$('#cDel').onclick = deleteHere;
$('#cNew').onclick = () => {
  if (trainer) stopTraining(true);
  const kept = archiveBoard();
  game.reset(); updateChess();
  if (kept) toast('Board cleared — the previous one is in History');
};
$$('#chessTabs button').forEach((b) => (b.onclick = () => {
  $$('#chessTabs button').forEach((x) => x.classList.toggle('on', x === b));
  ['moves', 'lines', 'reps', 'games', 'hist'].forEach((t) => ($('#c-' + t).hidden = t !== b.dataset.tab));
}));
const showChessTab = (t) => $(`#chessTabs [data-tab=${t}]`).click();

/* automatic archive of boards that get cleared / replaced */
async function copyText(text, msg = 'PGN copied') {
  try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast('Clipboard unavailable'); }
}
function archiveBoard() {
  if (!game.hasMoves()) return false;
  const pgn = game.pgn({}, 'tree');
  const hd = game.headers;
  const title = hd.White && hd.Black && hd.White !== '?' ? `${hd.White} – ${hd.Black}` : (hd.Event && hd.Event !== '?' ? hd.Event : '');
  store.history = (store.history || []).filter((x) => x.pgn !== pgn);
  store.history.unshift({
    id: uid(), pgn, title, at: Date.now(), plies: game.mainline().length,
    branches: game.variationCount(), moves: game.moveText('tree'),
  });
  if (store.history.length > 200) store.history.length = 200;
  persist(); renderHistory();
  return true;
}
function renderHistory() {
  const list = store.history || [];
  $('#histCount').textContent = list.length;
  const host = $('#histList');
  if (!list.length) { host.innerHTML = '<div class="empty">Nothing archived yet.<br>Press “New” or load something else and the current board is kept here.</div>'; return; }
  host.innerHTML = list.map((x) => `
    <div class="card" data-id="${x.id}">
      <h4>${esc(x.title || 'Untitled board')} <span class="tag">${new Date(x.at).toLocaleString()}</span>${x.branches ? `<span class="tag">+${x.branches} branch${x.branches > 1 ? 'es' : ''}</span>` : ''}</h4>
      <div class="pg">${esc(x.moves)}</div>
      <div class="acts">
        <button data-act="restore" class="accent">Restore</button>
        <button data-act="copy">Copy PGN</button>
        <button data-act="asline">Save as line</button>
        <button data-act="asgame">Save as game</button>
        <button data-act="del">Delete</button>
      </div>
    </div>`).join('');
}
$('#histList').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const x = (store.history || []).find((q) => q.id === b.closest('.card').dataset.id);
  if (!x) return;
  const act = b.dataset.act;
  if (act === 'copy') return copyText(x.pgn);
  if (act === 'del') { store.history = store.history.filter((q) => q !== x); persist(); return renderHistory(); }
  if (!importText(x.pgn)) return;
  if (act === 'asline') saveLine(); else if (act === 'asgame') saveGame();
});
$('#clearHist').onclick = async () => {
  if (!(store.history || []).length) return;
  if (await confirmBox('Clear history?', 'Removes all automatically archived boards. Saved lines and games are not affected.', 'Clear')) { store.history = []; persist(); renderHistory(); }
};

/* import / export */
function importText(text, { toEnd = true } = {}) {
  if (trainer) stopTraining(true);
  const t = new Game();
  let info;
  try { info = t.load(text); }
  catch (e) { toast('Could not read that PGN/FEN: ' + String(e.message || e).split('\n')[0]); return false; }
  archiveBoard();
  adopt(t);
  if (toEnd) game.toEnd();
  updateChess(); showChessTab('moves');
  const v = game.variationCount();
  toast((game.hasMoves() ? `Loaded ${game.mainline().length} plies${v ? ` + ${v} branch${v > 1 ? 'es' : ''}` : ''}` : 'Position loaded')
    + (info.extra ? ` (file has ${info.extra + 1} games — only the first was loaded)` : ''));
  return true;
}
$('#importPgn').onclick = async () => {
  const v = await ask({
    title: 'Import PGN or FEN', ok: 'Import',
    fields: [{ name: 'text', label: 'Paste a PGN (variations and comments are kept) or a FEN position', type: 'textarea', rows: 8, value: '' }],
    onBuilt: (form) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Choose file…';
      b.onclick = async () => { const f = await api.openText(); if (f) form.elements.text.value = f.text; };
      form.insertBefore(b, form.querySelector('.btns'));
    },
  });
  if (v) importText(v.text);
};
$('#copyPgn').onclick = () => copyText(game.pgn({}, 'tree'), 'PGN copied (with branches and comments)');

/* saved opening lines */
const today = () => new Date().toISOString().slice(0, 10).replace(/-/g, '.');
const SIDES = [['white', 'White'], ['black', 'Black'], ['both', 'Either / study']];
function snapshot(scope, name) {
  return {
    plies: scope === 'path' ? game.depth() : game.mainline().length,
    moves: game.moveText(scope),
    branches: game.variationCount(scope),
    pgn: game.pgn({ Event: name, Result: '*' }, scope),
  };
}
async function saveLine() {
  if (!game.hasMoves()) return toast('Play some moves first');
  const vc = game.variationCount();
  const v = await ask({
    title: 'Save opening line', ok: 'Save line',
    fields: [
      { name: 'name', label: 'Name', value: '' },
      { name: 'side', label: 'Repertoire for', type: 'select', value: 'white', options: SIDES },
      { name: 'scope', label: 'What to save', type: 'select', value: vc ? 'tree' : 'path',
        options: [['path', `Current line (${game.depth()} plies, up to the selected move)`], ['tree', `Whole move tree (${vc} branch${vc === 1 ? '' : 'es'}, all comments)`]] },
      { name: 'notes', label: 'Notes', type: 'textarea', rows: 3, value: '' },
      ...(book ? [{ name: 'link', type: 'checkbox', label: `Link to “${book.name}”, page ${viewer.page}`, value: true }] : []),
    ],
  });
  if (!v) return;
  if (v.scope === 'path' && !game.depth()) return toast('Select a move first, or save the whole tree');
  const name = v.name.trim() || game.moveText(v.scope).slice(0, 40);
  const line = { id: uid(), name, side: v.side, notes: v.notes.trim(), scope: v.scope, created: Date.now(), ...snapshot(v.scope, name) };
  if (book && v.link) Object.assign(line, { book: book.id, bookName: book.name, page: viewer.page });
  store.lines.push(line);
  persist(); renderLines(); toast('Opening line saved');
}
$('#saveLine').onclick = saveLine;

function renderLines() {
  const q = $('#lineFilter').value.trim().toLowerCase();
  const items = store.lines
    .filter((l) => !q || (l.name + ' ' + l.moves + ' ' + l.notes).toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
  $('#lineCount').textContent = store.lines.length;
  const host = $('#lineList');
  if (!items.length) { host.innerHTML = `<div class="empty">${store.lines.length ? 'No matches.' : 'No saved lines yet.<br>Play a line on the board and press “Save opening line”.'}</div>`; return; }
  host.innerHTML = items.map((l) => `
    <div class="card" data-id="${l.id}">
      <h4>${esc(l.name)} <span class="tag ${l.side === 'white' ? 'w' : l.side === 'black' ? 'b' : ''}">${l.side === 'both' ? 'study' : esc(l.side)}</span>${l.branches ? `<span class="tag">+${l.branches} branch${l.branches > 1 ? 'es' : ''}</span>` : ''}</h4>
      <div class="pg">${esc(l.moves)}</div>
      ${l.notes ? `<div class="notes">${esc(l.notes)}</div>` : ''}
      <div class="acts">
        <button data-act="load" class="accent">Load</button>
        <button data-act="copy">Copy PGN</button>
        ${l.book ? `<button data-act="page" title="${esc(l.bookName || '')}">📖 ${esc(l.bookName || 'book')} p.${l.page}</button>` : ''}
        <button data-act="edit">Edit</button>
        <button data-act="del">Delete</button>
      </div>
    </div>`).join('');
}
$('#lineFilter').addEventListener('input', renderLines);
$('#lineList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const l = store.lines.find((x) => x.id === b.closest('.card').dataset.id);
  if (!l) return;
  if (b.dataset.act === 'copy') return copyText(l.pgn);
  if (b.dataset.act === 'load') { if (importText(l.pgn)) { board.setFlipped(l.side === 'black'); saveWork(); } }
  else if (b.dataset.act === 'page') {
    if (book?.id !== l.book) { if (!(await openBook(l.book, l.page))) return; }
    viewer.goTo(l.page);
  } else if (b.dataset.act === 'del') {
    if (await confirmBox('Delete opening line?', l.name)) { store.lines = store.lines.filter((x) => x !== l); persist(); renderLines(); }
  } else if (b.dataset.act === 'edit') {
    const can = game.hasMoves();
    const v = await ask({
      title: 'Edit opening line', ok: 'Update',
      fields: [
        { name: 'name', label: 'Name', value: l.name },
        { name: 'side', label: 'Repertoire for', type: 'select', value: l.side, options: SIDES },
        { name: 'notes', label: 'Notes', type: 'textarea', rows: 3, value: l.notes },
        ...(book ? [{ name: 'relink', type: 'checkbox', label: `Link to “${book.name}”, page ${viewer.page}`, value: false }] : []),
        ...(can ? [{ name: 'replace', label: 'Moves', type: 'select', value: 'keep', options: [['keep', 'Keep the saved moves'], ['path', 'Replace with the current line on the board'], ['tree', 'Replace with the whole tree on the board']] }] : []),
      ],
    });
    if (!v) return;
    l.name = v.name.trim() || l.name; l.side = v.side; l.notes = v.notes.trim();
    if (v.relink) Object.assign(l, { book: book.id, bookName: book.name, page: viewer.page });
    if (v.replace && v.replace !== 'keep') {
      if (v.replace === 'path' && !game.depth()) return toast('Select a move first');
      Object.assign(l, { scope: v.replace }, snapshot(v.replace, l.name));
    } else {
      const t = new Game();
      try { t.load(l.pgn); t.headers.Event = l.name; l.pgn = t.pgn({}, 'tree'); } catch {}
    }
    persist(); renderLines();
  }
});
$('#exportLines').onclick = async () => {
  if (!store.lines.length) return toast('No lines to export');
  const p = await api.saveText('opening-lines.pgn', store.lines.map((l) => l.pgn).join('\n\n') + '\n');
  if (p) toast('Exported');
};

/* ------------------------------------------------------------ repertoires + trainer */
const REP_SIDES = [['white', 'White'], ['black', 'Black'], ['both', 'Both (choose when training)']];
const posKey = (fen) => fen.split(' ').slice(0, 4).join(' ');
const repInfo = (g) => ({ plies: g.maxDepth(), lines: g.leafCount(), branches: g.variationCount(), moves: g.moveText('tree') });
const lockMsg = () => { if (trainer) { toast('Stop training first'); return true; } return false; };

async function saveRepertoire(into) {
  if (lockMsg()) return;
  if (!game.hasMoves()) return toast('Play some moves first');
  const vc = game.variationCount();
  const v = await ask({
    title: 'Save as repertoire', ok: 'Save',
    message: `Saves the whole move tree on the board: ${game.leafCount()} line${game.leafCount() === 1 ? '' : 's'}, ${vc} branch${vc === 1 ? '' : 'es'}, with comments. Training accepts every branch as correct.`,
    fields: [
      { name: 'into', label: 'Save to', type: 'select', value: into || 'new', options: [['new', 'A new repertoire'], ...store.reps.map((r) => [r.id, 'Add to: ' + r.name])] },
      { name: 'name', label: 'Name (for a new repertoire)', value: '' },
      { name: 'side', label: 'You play (for a new repertoire)', type: 'select', value: board.flipped ? 'black' : 'white', options: REP_SIDES },
      { name: 'notes', label: 'Notes (for a new repertoire)', type: 'textarea', rows: 2, value: '' },
    ],
  });
  if (!v) return;
  if (v.into !== 'new') {
    const r = store.reps.find((x) => x.id === v.into);
    if (!r) return;
    const t = new Game();
    try { t.load(r.pgn); } catch { return toast('Could not read that repertoire'); }
    if (!t.merge(game)) return toast('Different starting position — cannot merge');
    Object.assign(r, { pgn: t.pgn({ Event: r.name, Result: '*' }, 'tree'), updated: Date.now() }, repInfo(t));
    persist(); renderReps(); toast(`Added to “${r.name}” — ${r.lines} lines now`); return;
  }
  const name = v.name.trim() || game.moveText('tree').slice(0, 40);
  const rep = { id: uid(), name, side: v.side, notes: v.notes.trim(), created: Date.now(), updated: Date.now(), stats: { lines: 0, perfect: 0, mistakes: 0 }, ...repInfo(game), pgn: game.pgn({ Event: name, Result: '*' }, 'tree') };
  store.reps.push(rep);
  persist(); renderReps(); toast('Repertoire saved — find it in the Repertoire tab');
}
$('#saveRep').onclick = () => saveRepertoire();

function renderReps() {
  const q = $('#repFilter').value.trim().toLowerCase();
  const items = store.reps.filter((r) => !q || (r.name + ' ' + r.moves + ' ' + r.notes).toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name));
  $('#repCount').textContent = store.reps.length;
  const host = $('#repList');
  if (!items.length) { host.innerHTML = `<div class="empty">${store.reps.length ? 'No matches.' : 'No repertoires yet.<br>Build your lines and branches on the board, then press “Save as repertoire”.'}</div>`; return; }
  host.innerHTML = items.map((r) => {
    const s = r.stats || {};
    const trained = s.lines ? ` · trained ${s.lines} line${s.lines > 1 ? 's' : ''}, ${Math.round((100 * s.perfect) / s.lines)}% perfect` : '';
    return `
    <div class="card" data-id="${r.id}">
      <h4>${esc(r.name)} <span class="tag ${r.side === 'white' ? 'w' : r.side === 'black' ? 'b' : ''}">${r.side === 'both' ? 'both' : esc(r.side)}</span><span class="tag">${r.lines} line${r.lines === 1 ? '' : 's'}</span></h4>
      <div class="muted small">${Math.ceil(r.plies / 2)} moves deep · ${r.branches} branch${r.branches === 1 ? '' : 'es'}${trained}</div>
      <div class="pg">${esc(r.moves)}</div>
      ${r.notes ? `<div class="notes">${esc(r.notes)}</div>` : ''}
      <div class="acts">
        <button data-act="train" class="accent">Train</button>
        <button data-act="load">Load</button>
        <button data-act="merge" title="Add the moves currently on the board to this repertoire">+ Board</button>
        <button data-act="edit">Edit</button>
        <button data-act="copy">Copy PGN</button>
        <button data-act="del">Delete</button>
      </div>
    </div>`;
  }).join('');
}
$('#repFilter').addEventListener('input', renderReps);
$('#repList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const r = store.reps.find((x) => x.id === b.closest('.card').dataset.id);
  if (!r) return;
  const act = b.dataset.act;
  if (act === 'train') return startTraining(r);
  if (act === 'copy') return copyText(r.pgn);
  if (act === 'merge') return saveRepertoire(r.id);
  if (act === 'load') { if (importText(r.pgn, { toEnd: false })) { board.setFlipped(r.side === 'black'); saveWork(); } return; }
  if (act === 'del') {
    if (await confirmBox('Delete repertoire?', r.name)) { store.reps = store.reps.filter((x) => x !== r); persist(); renderReps(); }
    return;
  }
  if (act === 'edit') {
    const v = await ask({
      title: 'Edit repertoire', ok: 'Update',
      fields: [
        { name: 'name', label: 'Name', value: r.name },
        { name: 'side', label: 'You play', type: 'select', value: r.side, options: REP_SIDES },
        { name: 'notes', label: 'Notes', type: 'textarea', rows: 3, value: r.notes },
        ...(game.hasMoves() && !trainer ? [{ name: 'replace', type: 'checkbox', label: 'Replace the saved moves with the tree on the board', value: false }] : []),
        { name: 'resetStats', type: 'checkbox', label: 'Reset training statistics', value: false },
      ],
    });
    if (!v) return;
    r.name = v.name.trim() || r.name; r.side = v.side; r.notes = v.notes.trim();
    if (v.resetStats) r.stats = { lines: 0, perfect: 0, mistakes: 0 };
    const src = v.replace ? game : (() => { const t = new Game(); try { t.load(r.pgn); } catch { return null; } return t; })();
    if (src) Object.assign(r, { pgn: src.pgn({ Event: r.name, Result: '*' }, 'tree'), updated: Date.now() }, repInfo(src));
    persist(); renderReps();
  }
});
$('#exportReps').onclick = async () => {
  if (!store.reps.length) return toast('No repertoires to export');
  const p = await api.saveText('repertoires.pgn', store.reps.map((r) => r.pgn).join('\n\n') + '\n');
  if (p) toast('Exported');
};

/* ---- trainer ----
 * The program plays the opponent's side by picking a random move that exists in the repertoire at that
 * position. When it is your turn, any move that exists in the repertoire there (main line or any branch)
 * is correct; anything else is rejected and you try again. Positions are matched by position, not by
 * move order, so transpositions are recognised. */
const trCands = () => trainer.idx.get(posKey(trainer.tg.cur.fen)) || [];
const sameMove = (x, m) => x.from === m.from && x.to === m.to && (x.promotion || '') === (m.promotion || '');
function trMsg(text, cls = '', note) {
  const m = $('#trMsg'); m.textContent = text; m.className = 'trainMsg ' + cls;
  if (note !== undefined) $('#trNote').textContent = note;
}
function trStats() {
  const t = trainer;
  $('#trLines').textContent = t.lines; $('#trPerfect').textContent = t.perfect; $('#trMist').textContent = t.mist;
  $('#trAcc').textContent = t.answered ? Math.round((100 * t.first) / t.answered) + '%' : '–';
  $('#trPath').textContent = t.tg.moveText('tree');
}
function startTraining(rep) {
  if (trainer) stopTraining(true);
  const tree = new Game();
  try { tree.load(rep.pgn); } catch { return toast('Could not read that repertoire'); }
  if (!tree.hasMoves()) return toast('That repertoire has no moves');
  const go = (color) => {
    const idx = new Map();
    const walk = (n) => {
      const k = posKey(n.fen);
      let a = idx.get(k); if (!a) idx.set(k, (a = []));
      for (const c of n.children) if (!a.some((x) => x.san === c.san)) a.push(c);
      n.children.forEach(walk);
    };
    walk(tree.root);
    trainer = {
      rep, color, idx, startFen: tree.startFen, tg: new Game(), timer: 0, locked: false,
      saved: { game: board.game, onchange: board.onchange, flipped: board.flipped },
      lines: 0, perfect: 0, mist: 0, answered: 0, first: 0, lineMiss: 0, missedHere: false,
    };
    board.game = trainer.tg; board.guard = trGuard; board.onchange = trOnMove;
    board.flipped = color === 'b'; board.hint = null;
    $('#cmt').disabled = true;
    $('#repHome').hidden = true; $('#trainPane').hidden = false;
    $('#sfLines').innerHTML = ''; $('#sfArrows').innerHTML = '';
    $('#trTitle').textContent = rep.name;
    const sd = $('#trSide'); sd.textContent = color === 'w' ? 'White' : 'Black'; sd.className = 'tag ' + color;
    showChessTab('reps');
    trNewLine();
  };
  if (rep.side === 'both') {
    ask({ title: 'Train as', ok: 'Start', fields: [{ name: 'c', label: 'Which side do you want to play?', type: 'select', value: board.flipped ? 'b' : 'w', options: [['w', 'White'], ['b', 'Black']] }] })
      .then((v) => v && go(v.c));
  } else go(rep.side === 'black' ? 'b' : 'w');
}
function trNewLine() {
  const t = trainer;
  clearTimeout(t.timer);
  t.tg.reset(t.startFen);
  t.lineMiss = 0; t.missedHere = false; t.locked = false; t.done = false;
  $('#trNext').hidden = true;
  $('#trHint').disabled = $('#trShow').disabled = false;
  board.hint = null; board.sel = null; board.render();
  trStats(); trNote('');
  trStep();
}
const trNote = (s) => ($('#trNote').textContent = s || '');
function trStep() {
  const t = trainer;
  board.hint = null; board.sel = null; board.render(); trStats();
  const c = trCands();
  if (!c.length) return trFinish();
  if (t.tg.chess.turn() === t.color) {
    t.missedHere = false; t.locked = false;
    trMsg('Your move — play the repertoire move', '');
  } else {
    t.locked = true;
    if (!$('#trMsg').textContent.startsWith('✓')) trMsg('Opponent is choosing…', '');
    t.timer = setTimeout(() => {
      if (trainer !== t) return;
      const k = trCands();
      const pick = k[Math.floor(Math.random() * k.length)];
      t.tg.play({ from: pick.from, to: pick.to, promotion: pick.promotion });
      trNote(pick.comment ? `Opponent: ${pick.san} — ${pick.comment}` : `Opponent played ${pick.san}`);
      trStep();
    }, 500);
  }
}
function trMiss(t) {
  if (t.missedHere) return;
  t.missedHere = true; t.mist++; t.lineMiss++;
  (t.rep.stats ||= { lines: 0, perfect: 0, mistakes: 0 }).mistakes++;
  persist();
}
function trGuard(m) {
  const t = trainer;
  if (!t || t.locked || t.tg.chess.turn() !== t.color) return false;
  const hit = trCands().find((x) => sameMove(x, m));
  if (hit) { t.hit = hit; return true; }
  const san = t.tg.chess.moves({ verbose: true }).find((x) => sameMove(x, m))?.san || 'That move';
  trMiss(t);
  trMsg(`✗ ${san} is not in your repertoire — try again`, 'bad');
  trStats(); board.refresh();
  return false;
}
function trOnMove() {
  const t = trainer;
  if (!t) return;
  t.answered++; if (!t.missedHere) t.first++;
  trMsg('✓ Correct', 'ok');
  trNote(t.hit?.comment || '');
  trStep();
}
$('#trHint').onclick = () => {
  const t = trainer;
  if (!t || t.locked) return;
  const c = trCands(); if (!c.length) return;
  trMiss(t);
  board.hint = c[0].from; board.render(); trStats();
  trMsg(`Hint: move the highlighted piece${c.length > 1 ? ` (${c.length} moves are in your repertoire here)` : ''}`, '');
};
$('#trShow').onclick = () => {
  const t = trainer;
  if (!t || t.locked) return;
  const c = trCands(); if (!c.length) return;
  trMiss(t);
  const alt = c.map((x) => x.san).join(', ');
  const pick = c[0];
  t.tg.play({ from: pick.from, to: pick.to, promotion: pick.promotion });
  t.answered++;
  trStep();
  if (!t.done) { trMsg(`Repertoire move: ${alt}`, 'bad'); trNote(pick.comment || ''); }
};
function trFinish() {
  const t = trainer;
  t.locked = true; t.done = true; t.lines++;
  const s = (t.rep.stats ||= { lines: 0, perfect: 0, mistakes: 0 });
  s.lines++; s.last = Date.now();
  if (!t.lineMiss) { t.perfect++; s.perfect++; }
  persist(); renderReps(); trStats();
  trMsg(t.lineMiss ? `Line complete — ${t.lineMiss} mistake${t.lineMiss > 1 ? 's' : ''}` : 'Line complete — perfect!', 'done');
  $('#trNext').hidden = false; $('#trHint').disabled = $('#trShow').disabled = true;
  $('#trNext').focus();
}
$('#trNext').onclick = () => trainer && trNewLine();
$('#trRestart').onclick = () => trainer && trNewLine();
$('#trStop').onclick = () => stopTraining();
function stopTraining(quiet) {
  const t = trainer;
  if (!t) return;
  clearTimeout(t.timer);
  trainer = null;
  board.game = t.saved.game; board.onchange = t.saved.onchange; board.flipped = t.saved.flipped;
  board.guard = null; board.hint = null;
  $('#cmt').disabled = false;
  $('#trainPane').hidden = true; $('#repHome').hidden = false;
  renderReps();
  if (!quiet) { updateChess(); if (t.lines) toast(`Session: ${t.lines} line${t.lines > 1 ? 's' : ''}, ${t.perfect} perfect`); }
}

/* saved games */
const RESULTS = [['*', 'Unfinished / unknown'], ['1-0', '1-0 White won'], ['0-1', '0-1 Black won'], ['1/2-1/2', '½-½ Draw']];
async function saveGame() {
  if (!game.hasMoves()) return toast('Play or import a game first');
  const h = game.headers;
  const auto = game.result() || h.Result || '*';
  const v = await ask({
    title: 'Save game', ok: 'Save game',
    fields: [
      { name: 'white', label: 'White', value: h.White && h.White !== '?' ? h.White : '' },
      { name: 'black', label: 'Black', value: h.Black && h.Black !== '?' ? h.Black : '' },
      { name: 'event', label: 'Event / title', value: h.Event && h.Event !== '?' ? h.Event : '' },
      { name: 'date', label: 'Date', value: h.Date && !h.Date.includes('?') ? h.Date : today() },
      { name: 'result', label: 'Result', type: 'select', value: auto, options: RESULTS },
      { name: 'notes', label: 'Notes', type: 'textarea', rows: 3, value: '' },
    ],
  });
  if (!v) return;
  const hdr = { Event: v.event || '?', Site: 'Chess Reader', Date: v.date || '????.??.??', White: v.white || '?', Black: v.black || '?', Result: v.result };
  store.games.push({
    id: uid(), white: hdr.White, black: hdr.Black, event: hdr.Event, date: hdr.Date, result: v.result,
    notes: v.notes.trim(), plies: game.mainline().length, branches: game.variationCount(),
    moves: game.moveText('tree'), pgn: game.pgn(hdr, 'tree'), created: Date.now(),
  });
  Object.assign(game.headers, hdr);
  persist(); renderGames(); updateChess({ keepComment: true }); toast('Game saved');
}
$('#saveGame').onclick = saveGame;

function renderGames() {
  const q = $('#gameFilter').value.trim().toLowerCase();
  const items = store.games
    .filter((g) => !q || [g.white, g.black, g.event, g.date, g.notes, g.moves].join(' ').toLowerCase().includes(q))
    .sort((a, b) => b.created - a.created);
  $('#gameCount').textContent = store.games.length;
  const host = $('#gameList');
  if (!items.length) { host.innerHTML = `<div class="empty">${store.games.length ? 'No matches.' : 'No saved games yet.<br>Play or import a game and press “Save game”.'}</div>`; return; }
  host.innerHTML = items.map((g) => `
    <div class="card" data-id="${g.id}">
      <h4>${esc(g.white)} – ${esc(g.black)} <span class="tag">${esc(g.result === '1/2-1/2' ? '½-½' : g.result)}</span>${g.branches ? `<span class="tag">+${g.branches} branch${g.branches > 1 ? 'es' : ''}</span>` : ''}</h4>
      <div class="muted small">${esc(g.event === '?' ? '' : g.event)} ${esc(g.date.includes('?') ? '' : g.date)} · ${Math.ceil(g.plies / 2)} moves</div>
      <div class="pg">${esc(g.moves)}</div>
      ${g.notes ? `<div class="notes">${esc(g.notes)}</div>` : ''}
      <div class="acts">
        <button data-act="load" class="accent">Load</button>
        <button data-act="copy">Copy PGN</button>
        <button data-act="edit">Edit</button>
        <button data-act="del">Delete</button>
      </div>
    </div>`).join('');
}
$('#gameFilter').addEventListener('input', renderGames);
$('#gameList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const g = store.games.find((x) => x.id === b.closest('.card').dataset.id);
  if (!g) return;
  if (b.dataset.act === 'copy') return copyText(g.pgn);
  if (b.dataset.act === 'load') importText(g.pgn, { toEnd: false });
  else if (b.dataset.act === 'del') {
    if (await confirmBox('Delete saved game?', `${g.white} – ${g.black}`)) { store.games = store.games.filter((x) => x !== g); persist(); renderGames(); }
  } else if (b.dataset.act === 'edit') {
    const v = await ask({
      title: 'Edit game', ok: 'Update',
      fields: [
        { name: 'white', label: 'White', value: g.white }, { name: 'black', label: 'Black', value: g.black },
        { name: 'event', label: 'Event / title', value: g.event }, { name: 'date', label: 'Date', value: g.date },
        { name: 'result', label: 'Result', type: 'select', value: g.result, options: RESULTS },
        { name: 'notes', label: 'Notes', type: 'textarea', rows: 3, value: g.notes },
        ...(game.hasMoves() ? [{ name: 'replace', type: 'checkbox', label: 'Replace the saved moves with the tree on the board', value: false }] : []),
      ],
    });
    if (!v) return;
    Object.assign(g, { white: v.white || '?', black: v.black || '?', event: v.event || '?', date: v.date || '????.??.??', result: v.result, notes: v.notes.trim() });
    const hdr = { White: g.white, Black: g.black, Event: g.event, Date: g.date, Result: g.result };
    const src = v.replace ? game : (() => { const t = new Game(); try { t.load(g.pgn); } catch { return null; } return t; })();
    if (src) {
      g.pgn = src.pgn(hdr, 'tree');
      Object.assign(g, { plies: src.mainline().length, branches: src.variationCount(), moves: src.moveText('tree') });
    }
    persist(); renderGames();
  }
});
$('#exportGames').onclick = async () => {
  if (!store.games.length) return toast('No games to export');
  const p = await api.saveText('games.pgn', store.games.map((g) => g.pgn).join('\n\n') + '\n');
  if (p) toast('Exported');
};

/* ------------------------------------------------------------ Stockfish evaluation bar */
const sfUI = { fen: null, on: false };
function sfRender(m) {
  const bar = $('#evalBar'), num = $('#evalNum'), txt = $('#evalTxt');
  if (!m) { bar.classList.add('off'); num.textContent = ''; txt.textContent = ''; $('#evalWhite').style.height = '50%'; return; }
  bar.classList.remove('off');
  let pct, label;
  if (m.mate != null) { pct = m.mate > 0 ? 100 : 0; label = '#' + Math.abs(m.mate); }
  else if (m.cp != null) { pct = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * m.cp)) - 1); label = (Math.abs(m.cp) / 100).toFixed(1); }
  else return;
  const whiteAhead = m.mate != null ? m.mate > 0 : m.cp >= 0;
  $('#evalWhite').style.height = Math.max(2, Math.min(98, pct)) + '%';
  num.textContent = label; num.className = whiteAhead ? 'w' : 'b';
  const sign = m.mate != null ? (m.mate > 0 ? '+' : '-') + label : (m.cp > 0 ? '+' : m.cp < 0 ? '−' : '') + label;
  txt.textContent = `${sign} · d${m.depth}${m.max ? '/' + m.max : ''}${m.done ? '' : '…'}`;
}
function sfSetUI() {
  const on = prefs().sfOn;
  $('#sfToggle').textContent = 'Engine: ' + (on ? 'on' : 'off');
  $('#sfToggle').classList.toggle('accent', on);
  $('#evalBar').hidden = !on;
  if (!on) { api.sfStop(); sfUI.fen = null; sfRender(null); sfShowLines(null); $('#evalBar').hidden = true; }
}
$('#sfToggle').onclick = () => { const p = prefs(); p.sfOn = !p.sfOn; persist(); sfSetUI(); if (p.sfOn) sfSync(); };
function sfSync() {
  const p = prefs();
  $('#evalBar').classList.toggle('flip', !!board.flipped);
  if (!p.sfOn || !sfUI.avail) return;
  const fen = board.game.cur.fen;
  if (fen === sfUI.fen) return;
  sfUI.fen = fen;
  const c = board.game.chess;
  if (c.isGameOver()) { // finished game: nothing to search
    api.sfStop();
    const mated = c.isCheckmate(), whiteWon = mated && c.turn() === 'b';
    sfRender({ fen, depth: 0, max: 0, done: true, cp: mated ? null : 0, mate: mated ? (whiteWon ? 1 : -1) : null });
    $('#evalNum').textContent = mated ? '#' : '½'; $('#evalTxt').textContent = mated ? 'Checkmate' : 'Draw';
    return;
  }
  api.sfAnalyze({ fen, hash: p.sfHash, threads: p.sfThreads, depth: p.sfDepth });
}
api.onSf((m) => {
  if (m.error) return toast(m.error);
  if (m.fen === sfUI.fen) { sfRender(m); sfShowLines(m); }
});

/* top engine lines + board arrows */
const ARROW_COLORS = ['#3aa655', '#3b8fd9', '#e0902b'];
function sfLineSan(fen, uci) { // [{san, from, to}] for a principal variation
  const out = [];
  let c; try { c = new Chess(fen); } catch { return out; }
  for (const u of uci) {
    let m; try { m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { m = null; }
    if (!m) break;
    out.push({ san: m.san, from: m.from, to: m.to, white: m.color === 'w' });
  }
  return out;
}
function sfScoreText(l) {
  if (l.mate != null) return (l.mate > 0 ? '+' : '-') + '#' + Math.abs(l.mate);
  const v = (l.cp || 0) / 100; return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1);
}
function sfDrawArrows(parsed) {
  const svg = $('#sfArrows');
  if (!parsed || !prefs().sfArrows || trainer) { svg.innerHTML = ''; return; }
  const pt = (sq) => {
    let f = sq.charCodeAt(0) - 97, r = 8 - Number(sq[1]);
    if (board.flipped) { f = 7 - f; r = 7 - r; }
    return [f * 10 + 5, r * 10 + 5];
  };
  let h = '';
  for (let i = parsed.length - 1; i >= 0; i--) { // draw best last so it sits on top
    const mv = parsed[i][0]; if (!mv) continue;
    const [x1, y1] = pt(mv.from), [x2, y2] = pt(mv.to);
    const w = [2.2, 1.6, 1.2][i], col = ARROW_COLORS[i];
    const len = Math.hypot(x2 - x1, y2 - y1) || 1, ux = (x2 - x1) / len, uy = (y2 - y1) / len;
    const head = w * 2.4, ex = x2 - ux * head * 0.8, ey = y2 - uy * head * 0.8;
    const px = -uy, py = ux;
    h += `<g opacity="${i === 0 ? 0.85 : 0.6}" fill="${col}" stroke="${col}"><line x1="${x1}" y1="${y1}" x2="${ex}" y2="${ey}" stroke-width="${w}" stroke-linecap="round"/>` +
      `<polygon stroke="none" points="${x2},${y2} ${ex + px * head * 0.8},${ey + py * head * 0.8} ${ex - px * head * 0.8},${ey - py * head * 0.8}"/></g>`;
  }
  svg.innerHTML = h;
}
function sfExplain(m) {
  const host = $('#sfExplain');
  const ex = m && m.lines && m.lines[0] && prefs().sfOn && !trainer ? explainLine(m.fen, m.lines[0]) : null;
  if (!ex) { host.innerHTML = ''; host.dataset.h = ''; return; }
  const html = `<b>${esc(ex.us)} should play ${esc(ex.san)}</b> <span class="muted">(${esc(ex.desc)})</span>` +
    `<ul>${[...ex.why, ...ex.impact].map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` +
    (ex.next ? `<div>${esc(ex.next)}</div>` : '') + `<div>${esc(ex.eval)}</div><div class="muted">${esc(ex.advice)}</div>` +
    (ex.themes.length ? `<details class="posDeep"${sfUI.deepOpen ? ' open' : ''}><summary>Position breakdown</summary>${ex.themes.map((t) => `<h5>${esc(t.theme)}</h5><ul>${t.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`).join('')}</details>` : '');
  if (host.dataset.h !== html) { host.dataset.h = html; host.innerHTML = html; } // skip identical re-renders (keeps scroll/open state)
  const dt = host.querySelector('.posDeep'); if (dt) dt.ontoggle = () => { sfUI.deepOpen = dt.open; };
}
function sfShowLines(m) {
  const host = $('#sfLines');
  sfExplain(m);
  if (!m || !m.lines || !m.lines.length || !prefs().sfOn || trainer) { host.innerHTML = ''; sfDrawArrows(null); return; }
  const parsed = m.lines.map((l) => sfLineSan(m.fen, l.pv));
  const num = Number(m.fen.split(' ')[5]) || 1;
  host.innerHTML = m.lines.map((l, i) => {
    const mv = parsed[i];
    let t = '', n = num, white = m.fen.split(' ')[1] === 'w';
    mv.forEach((x, k) => {
      if (white) t += n + '. '; else if (k === 0) t += n + '… ';
      t += x.san + ' ';
      if (!white) n++;
      white = !white;
    });
    const neg = l.mate != null ? l.mate < 0 : (l.cp || 0) < 0;
    return `<div class="sfl" data-i="${i}"><i style="background:${ARROW_COLORS[i]}"></i><b class="${neg ? 'neg' : ''}">${sfScoreText(l)}</b><span>${t}</span></div>`;
  }).join('');
  host.querySelectorAll('.sfl').forEach((el) => {
    el.onclick = () => {
      if (trainer) return;
      const mv = parsed[Number(el.dataset.i)][0]; if (!mv) return;
      const p = board.game.play({ from: mv.from, to: mv.to, promotion: undefined }) ;
      if (p) { board.sel = null; board.render(); board.onchange('move', p); }
    };
  });
  sfDrawArrows(parsed);
}
function sfArrowBtn() { $('#sfArrowsBtn').textContent = 'Arrows: ' + (prefs().sfArrows ? 'on' : 'off'); $('#sfArrowsBtn').classList.toggle('accent', !!prefs().sfArrows); }
$('#sfArrowsBtn').onclick = () => { const p = prefs(); p.sfArrows = !p.sfArrows; persist(); sfArrowBtn(); if (!p.sfArrows) sfDrawArrows(null); else { sfUI.fen = null; sfSync(); } };
sfArrowBtn();
api.sfInfo().then((i) => { sfUI.avail = i.ok; sfUI.info = i; if (!i.ok) { sfRender(null); $('#evalTxt').textContent = 'Stockfish not found'; } else sfSync(); });
sfSetUI();
const _render = board.render.bind(board);
board.render = () => { _render(); sfSync(); };

/* resizable board (corner grip, Ctrl+wheel) */
(() => {
  const box = $('.boardBox'), pane = $('#chessPane'), grip = $('#bgrip');
  const setSize = (w) => {
    if (w == null) { pane.style.removeProperty('--bs'); prefs().boardSize = null; return; }
    w = Math.round(Math.min(1400, Math.max(200, w)));
    pane.style.setProperty('--bs', w + 'px'); prefs().boardSize = w;
  };
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation();
    grip.setPointerCapture(e.pointerId);
    const x0 = e.clientX, y0 = e.clientY, w0 = box.getBoundingClientRect().width;
    const move = (ev) => { const dx = 2 * (ev.clientX - x0), dy = ev.clientY - y0; setSize(w0 + (Math.abs(dx) >= Math.abs(dy) ? dx : dy)); };
    const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); persist(); };
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up);
  });
  grip.addEventListener('dblclick', () => { setSize(null); persist(); });
  box.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setSize(box.getBoundingClientRect().width * (e.deltaY < 0 ? 1.06 : 1 / 1.06)); persist();
  }, { passive: false });
})();

/* ------------------------------------------------------------ prefs */
function applyPrefs() {
  const p = prefs();
  document.body.dataset.theme = p.theme;
  document.body.dataset.board = p.boardTheme;
  scroller.classList.remove('filter-night', 'filter-sepia');
  if (p.pdfFilter !== 'none') scroller.classList.add('filter-' + p.pdfFilter);
  $('#filterSel').value = p.pdfFilter;
  board.showLegal = p.showLegal; board.coords = p.coords; board.render();
  if (p.chessW) $('#chessPane').style.setProperty('--chessW', p.chessW + 'px');
  if (p.boardSize) $('#chessPane').style.setProperty('--bs', p.boardSize + 'px');
  else $('#chessPane').style.removeProperty('--bs');
  if (p.sidebarW) $('#pdfPane').style.setProperty('--sbW', p.sidebarW + 'px');
}
function sfHashOptions() {
  const cap = Math.floor((sfUI.info?.totalMB || 8192) / 2);
  const o = [128, 256, 512, 1024, 2048, 4096, 8192, 16384].filter((x) => x <= cap);
  return o.map((x) => [String(x), x >= 1024 ? x / 1024 + ' GB' : x + ' MB']);
}
function sfThreadOptions() {
  const n = sfUI.info?.cores || 4;
  return [['0', 'Auto (half of cores)'], ...[1, 2, 4, 6, 8, 12, 16].filter((x) => x <= n).map((x) => [String(x), String(x)])];
}
async function openPrefs() {
  const p = prefs();
  const dir = await api.dataDir();
  const v = await ask({
    title: 'Preferences', ok: 'Apply',
    fields: [
      { name: 'theme', label: 'App theme', type: 'select', value: p.theme, options: [['dark', 'Dark'], ['light', 'Light']] },
      { name: 'boardTheme', label: 'Board colors', type: 'select', value: p.boardTheme, options: [['green', 'Green'], ['brown', 'Brown'], ['blue', 'Blue'], ['gray', 'Gray'], ['purple', 'Purple']] },
      { name: 'showLegal', type: 'checkbox', label: 'Show legal-move hints', value: p.showLegal },
      { name: 'coords', type: 'checkbox', label: 'Show board coordinates', value: p.coords },
      { name: 'sfOn', type: 'checkbox', label: 'Stockfish evaluation bar', value: p.sfOn },
      { name: 'sfDepth', label: 'Stockfish search depth', type: 'select', value: String(p.sfDepth || 0), options: [['0', 'Unlimited (runs until the position changes)'], ...[20, 25, 30, 40, 50, 60].map((x) => [String(x), 'Depth ' + x])] },
      { name: 'sfHash', label: 'Stockfish RAM (hash table)', type: 'select', value: String(p.sfHash), options: sfHashOptions() },
      { name: 'sfThreads', label: 'Stockfish threads', type: 'select', value: String(p.sfThreads || 0), options: sfThreadOptions() },
      { name: 'pdfMode', label: 'Default page layout for new books', type: 'select', value: p.pdfMode, options: [['scroll', 'Continuous scroll'], ['single', 'Single page']] },
      { name: 'defaultFit', label: 'Default zoom for new books', type: 'select', value: p.defaultFit, options: [['width', 'Fit width'], ['page', 'Fit page']] },
      { name: 'restoreLast', type: 'checkbox', label: 'Reopen the last book (at the last page) on startup', value: p.restoreLast },
      { type: 'static', value: 'Everything (books, bookmarks, lines, games, preferences) is stored in: ' + dir },
    ],
    onBuilt: (form) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Open data folder';
      b.onclick = () => api.openDataDir();
      form.insertBefore(b, form.querySelector('.btns'));
    },
  });
  if (!v) return;
  Object.assign(p, v);
  p.sfHash = Number(p.sfHash) || 1024; p.sfThreads = Number(p.sfThreads) || 0; p.sfDepth = Number(p.sfDepth) || 0;
  applyPrefs(); persist();
  sfUI.fen = null; sfSetUI(); if (p.sfOn) sfSync();
}

/* splitter */
(() => {
  const sp = $('#splitter'), pane = $('#chessPane');
  sp.addEventListener('pointerdown', (e) => {
    sp.setPointerCapture(e.pointerId); sp.classList.add('drag');
    const move = (ev) => {
      const w = Math.min(innerWidth - 400, Math.max(340, innerWidth - ev.clientX));
      pane.style.setProperty('--chessW', w + 'px');
      prefs().chessW = Math.round(w);
    };
    const up = () => { sp.classList.remove('drag'); sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up); persist(); };
    sp.addEventListener('pointermove', move); sp.addEventListener('pointerup', up);
  });
})();

/* sidebar splitter */
(() => {
  const sp = $('#sbSplit'), sb = $('#sidebar'), pane = $('#pdfPane');
  sp.addEventListener('pointerdown', (e) => {
    sp.setPointerCapture(e.pointerId); sp.classList.add('drag');
    const move = (ev) => {
      const w = Math.round(Math.min(640, Math.max(180, ev.clientX - sb.getBoundingClientRect().left)));
      pane.style.setProperty('--sbW', w + 'px'); prefs().sidebarW = w;
    };
    const up = () => { sp.classList.remove('drag'); sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up); persist(); };
    sp.addEventListener('pointermove', move); sp.addEventListener('pointerup', up);
  });
})();

/* ------------------------------------------------------------ keyboard */
document.addEventListener('keydown', (e) => {
  const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || $('#dlg').open;
  const k = e.key, ctrl = e.ctrlKey || e.metaKey;
  if (k === 'Escape') closeMenu();
  if (ctrl && !e.shiftKey && !e.altKey) {
    if (k === 'o') { e.preventDefault(); return pickBook(); }
    if (k === 'f') { e.preventDefault(); return showSidebar('find'); }
    if (k === 'g') { e.preventDefault(); $('#pageNum').focus(); return $('#pageNum').select(); }
    if (k === 'b') { e.preventDefault(); return toggleBookmark(); }
    if (k === '\\') { e.preventDefault(); return $('#btnSidebar').click(); }
    if (k === '=' || k === '+') { e.preventDefault(); return viewer.zoomBy(1.15); }
    if (k === '-') { e.preventDefault(); return viewer.zoomBy(1 / 1.15); }
    if (k === '0') { e.preventDefault(); return viewer.setFit('width'); }
    if (k === 'Home') { e.preventDefault(); return viewer.goTo(1); }
    if (k === 'End') { e.preventDefault(); return viewer.goTo(viewer.numPages); }
  }
  if (ctrl && e.shiftKey && k.toLowerCase() === 'f') { e.preventDefault(); return board.flip(); }
  if (e.altKey && !ctrl) {
    const m = { ArrowLeft: () => game.back(), ArrowRight: () => game.forward(), ArrowUp: () => game.toStart(), ArrowDown: () => game.toEnd() }[k];
    if (m) { e.preventDefault(); return nav(m); }
    if (k === 'Delete') { e.preventDefault(); return deleteHere(); }
  }
  if (inField || ctrl || e.altKey) return;
  if ((k === 'ArrowRight' || k === 'ArrowLeft') && !e.target.closest('#sidebar')) { e.preventDefault(); return nav(k === 'ArrowRight' ? () => game.forward() : () => game.back()); }
  if (!viewer.loaded) return;
  if (e.target.closest('#sidebar')) return;
  const sc = scroller;
  if (k === 'Home') { e.preventDefault(); viewer.goTo(1); }
  else if (k === 'End') { e.preventDefault(); viewer.goTo(viewer.numPages); }
  else if (viewer.mode === 'single' && (k === 'PageDown' || k === ' ') && sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4) { e.preventDefault(); viewer.next(); }
  else if (viewer.mode === 'single' && k === 'PageUp' && sc.scrollTop <= 0) { e.preventDefault(); viewer.prev(); }
});

/* ------------------------------------------------------------ boot */
(async function init() {
  const s = await api.storeGet();
  if (s) store = { ...store, ...s, prefs: { ...store.prefs, ...s.prefs } };
  applyPrefs(); sfSetUI(); sfUI.fen = null; sfSync();
  if (store.work?.pgn) {
    try {
      const t = new Game(); t.load(store.work.pgn); adopt(t);
      game.goPathIdx(store.work.at); board.flipped = !!store.work.flipped;
    } catch {}
  }
  renderLines(); renderReps(); renderGames(); renderHistory(); updateChess();
  if (prefs().restoreLast && store.lastBook) {
    const ok = await openBook(store.lastBook);
    if (!ok) { store.lastBook = null; persist(); }
  }
})();
