const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// All app data lives in a local "data" folder next to the app:
//   data/store.json  – preferences, bookmarks, saved lines, saved games, working board
//   data/books/      – copies of every PDF you open (the library)
//   data/window.json – window size/position
const dataDir = app.isPackaged ? path.join(path.dirname(process.execPath), 'data') : path.join(__dirname, 'data');
const booksDir = path.join(dataDir, 'books');
const storePath = path.join(dataDir, 'store.json');
const winPath = path.join(dataDir, 'window.json');
fs.mkdirSync(booksDir, { recursive: true });

let win;

/* ---------------------------------------------------------------- Stockfish (UCI)
 * One long-lived engine process. Every search is capped at MAX_DEPTH (25). RAM is assigned through the
 * UCI "Hash" option (MB), clamped to half of the machine's physical memory. */
const os = require('os');
const { spawn } = require('child_process');
const MAX_DEPTH = 0; // default: 0 = unlimited (overridden per search by the depth preference)
const SF_REL = path.join('stockfish-windows-x86-64-universal', 'stockfish', 'stockfish-windows-x86-64-universal.exe');
const sfPath = [
  path.join(__dirname, SF_REL),
  path.join(path.dirname(process.execPath), SF_REL),
  path.join(path.dirname(process.execPath), 'resources', SF_REL),
].find((p) => fs.existsSync(p));
const sf = { proc: null, buf: '', ready: false, searching: false, pending: null, cur: null, opts: { hash: 0, threads: 0 }, depth: 0, dead: false };

function sfSend(line) { if (sf.proc && sf.proc.stdin.writable) sf.proc.stdin.write(line + '\n'); }
function sfEmit(msg) { if (win && !win.isDestroyed()) win.webContents.send('sf:info', msg); }
function clampOpts(o) {
  const maxHash = Math.max(16, Math.floor(os.totalmem() / 1048576 / 2));
  const hash = Math.min(maxHash, Math.max(16, Math.round(Number(o && o.hash) || 1024)));
  const threads = Math.min(os.cpus().length, Math.max(1, Math.round(Number(o && o.threads) || Math.max(1, os.cpus().length >> 1))));
  return { hash, threads };
}
function sfStart() {
  if (sf.proc || sf.dead) return !sf.dead;
  if (!sfPath) { sf.dead = true; return false; }
  try { sf.proc = spawn(sfPath, [], { windowsHide: true, cwd: path.dirname(sfPath) }); } catch { sf.dead = true; return false; }
  sf.proc.on('error', () => { sf.dead = true; sf.proc = null; sfEmit({ error: 'Stockfish failed to start' }); });
  sf.proc.on('exit', () => { sf.proc = null; sf.ready = false; sf.searching = false; });
  sf.proc.stdout.on('data', (d) => {
    sf.buf += d;
    let i;
    while ((i = sf.buf.indexOf('\n')) >= 0) { const l = sf.buf.slice(0, i).trim(); sf.buf = sf.buf.slice(i + 1); sfLine(l); }
  });
  sfSend('uci');
  return true;
}
function sfLine(l) {
  if (l === 'uciok') { sf.ready = true; sfApplyOpts(sf.pending ? sf.pending.opts : clampOpts()); sfSend('isready'); return; }
  if (l === 'readyok') { sfKick(); return; }
  if (l.startsWith('bestmove')) { sf.searching = false; if (sf.cur) sfEmit({ ...sf.cur.last, fen: sf.cur.fen, done: true }); sf.cur = null; sfKick(); return; }
  if (l.startsWith('info') && sf.cur && / score /.test(l) && !/ (lowerbound|upperbound) /.test(l)) {
    const d = /\bdepth (\d+)/.exec(l), s = /\bscore (cp|mate) (-?\d+)/.exec(l), pv = / pv (\S+)/.exec(l);
    const mp = /\bmultipv (\d+)/.exec(l);
    if (!d || !s) return;
    const idx = mp ? Number(mp[1]) : 1;
    const white = sf.cur.fen.split(' ')[1] === 'w' ? 1 : -1; // UCI scores are from the side to move
    const v = Number(s[2]) * white;
    const pvAll = / pv (.+)$/.exec(l);
    const one = { n: idx, cp: s[1] === 'cp' ? v : null, mate: s[1] === 'mate' ? v : null, pv: pvAll ? pvAll[1].trim().split(/\s+/).slice(0, 12) : [] };
    sf.cur.lines[idx] = one;
    if (idx !== 1) { sf.cur.last = { ...sf.cur.last, lines: Object.values(sf.cur.lines).sort((a, b) => a.n - b.n) }; sfEmit({ ...sf.cur.last, fen: sf.cur.fen }); return; }
    const info = { depth: Number(d[1]), max: sf.depth, cp: one.cp, mate: one.mate, best: pv ? pv[1] : null, lines: Object.values(sf.cur.lines).sort((a, b) => a.n - b.n) };
    sf.cur.last = info;
    sfEmit({ ...info, fen: sf.cur.fen });
  }
}
function sfApplyOpts(o) {
  const c = clampOpts(o);
  if (c.hash !== sf.opts.hash) sfSend(`setoption name Hash value ${c.hash}`);
  if (c.threads !== sf.opts.threads) sfSend(`setoption name Threads value ${c.threads}`);
  if (!sf.mpvSet) { sfSend('setoption name MultiPV value 3'); sf.mpvSet = true; }
  sf.opts = c;
}
function sfKick() {
  if (!sf.ready || sf.searching || !sf.pending) return;
  const { fen, opts, depth } = sf.pending; sf.pending = null;
  sf.depth = Math.max(0, Math.min(100, Math.round(Number(depth) || 0)));
  sfApplyOpts(opts);
  sf.cur = { fen, lines: {}, last: { depth: 0, max: sf.depth, cp: null, mate: null, best: null } };
  sf.searching = true;
  sfSend('position fen ' + fen);
  sfSend(sf.depth ? 'go depth ' + sf.depth : 'go infinite');
}

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}
function writeJson(p, obj) {
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, p);
}
const ID_RE = /^[a-f0-9]{16}\.pdf$/;
const bookPath = (id) => {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('Bad book id');
  return path.join(booksDir, id);
};

function createWindow() {
  const b = readJson(winPath) || {};
  win = new BrowserWindow({
    width: b.width || 1400,
    height: b.height || 880,
    x: b.x, y: b.y,
    minWidth: 900, minHeight: 600,
    backgroundColor: '#1b1d21',
    title: 'Chess Reader',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (b.max) win.maximize();
  win.setMenu(null);
  win.loadFile(path.join(__dirname, 'index.html'));

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12') win.webContents.toggleDevTools();
    if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) win.webContents.reload();
  });
  win.on('close', () => {
    const max = win.isMaximized();
    const r = win.getNormalBounds();
    try { writeJson(winPath, { ...r, max }); } catch {}
  });
}

app.whenReady().then(() => {
  try { if (fs.existsSync(storePath)) fs.copyFileSync(storePath, storePath + '.bak'); } catch {}
  Menu.setApplicationMenu(null);

  ipcMain.handle('store:get', () => readJson(storePath));
  ipcMain.handle('store:set', (_e, s) => { writeJson(storePath, s); return true; });
  ipcMain.on('store:setSync', (e, s) => { try { writeJson(storePath, s); } catch {} e.returnValue = true; });
  ipcMain.handle('sf:info', () => ({ ok: !!sfPath, totalMB: Math.floor(os.totalmem() / 1048576), cores: os.cpus().length, maxDepth: MAX_DEPTH }));
  ipcMain.handle('sf:analyze', (_e, { fen, hash, threads, depth }) => {
    if (typeof fen !== 'string' || fen.length > 120 || !/^[prnbqkPRNBQK1-8/]+ [wb] \S+ \S+ \d+ \d+$/.test(fen)) return false;
    if (!sfStart()) return false;
    sf.pending = { fen, opts: { hash, threads }, depth };
    if (sf.searching) sfSend('stop'); else sfKick();
    return true;
  });
  ipcMain.handle('sf:stop', () => { sf.pending = null; if (sf.searching) sfSend('stop'); return true; });
  ipcMain.handle('data:dir', () => dataDir);
  ipcMain.handle('data:open', () => shell.openPath(dataDir));

  ipcMain.handle('pdf:pick', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Open PDF book',
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
      properties: ['openFile'],
    });
    return r.canceled ? null : r.filePaths[0];
  });

  // Copy a PDF into the library (de-duplicated by content hash). Returns { id, name, size }.
  ipcMain.handle('pdf:import', async (_e, p) => {
    if (typeof p !== 'string' || path.extname(p).toLowerCase() !== '.pdf') throw new Error('Not a PDF file');
    const st = await fs.promises.stat(p);
    const hash = await new Promise((res, rej) => {
      const h = crypto.createHash('sha1');
      fs.createReadStream(p).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
    });
    const id = hash.slice(0, 16) + '.pdf';
    const dest = bookPath(id);
    if (!fs.existsSync(dest)) await fs.promises.copyFile(p, dest);
    return { id, name: path.basename(p), size: st.size };
  });
  ipcMain.handle('pdf:read', async (_e, id) => await fs.promises.readFile(bookPath(id)));
  ipcMain.handle('pdf:remove', async (_e, id) => { try { await fs.promises.unlink(bookPath(id)); } catch {} return true; });

  ipcMain.handle('text:open', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Import PGN',
      filters: [{ name: 'PGN / text', extensions: ['pgn', 'txt'] }],
      properties: ['openFile'],
    });
    if (r.canceled) return null;
    return { name: path.basename(r.filePaths[0]), text: await fs.promises.readFile(r.filePaths[0], 'utf8') };
  });
  ipcMain.handle('text:save', async (_e, { defaultName, text }) => {
    const r = await dialog.showSaveDialog(win, {
      title: 'Export PGN',
      defaultPath: defaultName || 'games.pgn',
      filters: [{ name: 'PGN', extensions: ['pgn'] }],
    });
    if (r.canceled || !r.filePath) return null;
    await fs.promises.writeFile(r.filePath, text, 'utf8');
    return r.filePath;
  });

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => { try { sfSend('quit'); sf.proc && sf.proc.kill(); } catch {} });
app.on('window-all-closed', () => app.quit());
