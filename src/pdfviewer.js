import * as pdfjsLib from '../node_modules/pdfjs-dist/build/pdf.mjs';

const base = (p) => new URL(p, import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = base('../node_modules/pdfjs-dist/build/pdf.worker.mjs');

const MIN_SCALE = 0.25, MAX_SCALE = 5;

export class PdfViewer {
  constructor(scroller, holder) {
    this.scroller = scroller;
    this.holder = holder;
    this.doc = null;
    this.numPages = 0;
    this.scale = 1;
    this.fit = 'width'; // 'width' | 'page' | null
    this.rotation = 0;
    this.mode = 'scroll'; // 'scroll' | 'single'
    this.page = 1;
    this.pages = [];
    this.sizes = [];
    this.gen = 0;
    this.term = '';
    this.textCache = new Map();
    this.searchToken = 0;
    // callbacks
    this.onpage = () => {};
    this.onzoom = () => {};

    scroller.addEventListener('scroll', () => this._onScroll(), { passive: true });
    let t;
    new ResizeObserver(() => {
      if (!this.doc || !this.fit) return;
      clearTimeout(t);
      t = setTimeout(() => this._relayout(), 120);
    }).observe(scroller);
  }

  async load(data, state = {}) {
    this.searchToken++;
    if (this.doc) { try { this.doc.destroy(); } catch {} }
    this.textCache.clear();
    this.term = '';
    this.doc = await pdfjsLib.getDocument({
      data,
      cMapUrl: base('../node_modules/pdfjs-dist/cmaps/'),
      cMapPacked: true,
      standardFontDataUrl: base('../node_modules/pdfjs-dist/standard_fonts/'),
      wasmUrl: base('../node_modules/pdfjs-dist/wasm/'),
      iccUrl: base('../node_modules/pdfjs-dist/iccs/'),
    }).promise;
    this.numPages = this.doc.numPages;
    const p1 = await this.doc.getPage(1);
    const vp = p1.getViewport({ scale: 1 });
    this.baseW = vp.width; this.baseH = vp.height;
    this.sizes = new Array(this.numPages).fill(null);
    this.rotation = state.rotation || 0;
    this.mode = state.mode || this.mode;
    this.fit = state.fit === undefined ? 'width' : state.fit;
    if (!this.fit) this.scale = state.scale || 1;
    this.page = Math.min(Math.max(1, state.page || 1), this.numPages);
    this._build();
    this._relayout(false);
    this.goTo(this.page);
    return this.doc;
  }

  get loaded() { return !!this.doc; }

  _build() {
    this.holder.replaceChildren();
    this.pages = [];
    for (let i = 1; i <= this.numPages; i++) {
      const el = document.createElement('div');
      el.className = 'page';
      el.dataset.n = i;
      this.holder.appendChild(el);
      this.pages.push({ el, done: 0, rendering: 0, task: null });
    }
  }

  _dims(i) {
    const s = this.sizes[i] || { w: this.baseW, h: this.baseH };
    const sw = this.rotation % 180 ? s.h : s.w;
    const sh = this.rotation % 180 ? s.w : s.h;
    return { w: sw, h: sh };
  }

  _computeFit() {
    if (!this.fit) return;
    const d = this._dims(this.page - 1);
    const aw = Math.max(100, this.scroller.clientWidth - 40);
    const ah = Math.max(100, this.scroller.clientHeight - 24);
    let s = aw / d.w;
    if (this.fit === 'page') s = Math.min(s, ah / d.h);
    this.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
  }

  _applySize(i) {
    const d = this._dims(i);
    const el = this.pages[i].el;
    el.style.width = d.w * this.scale + 'px';
    el.style.height = d.h * this.scale + 'px';
  }

  _relayout(keepPos = true) {
    if (!this.doc) return;
    let frac = 0;
    const cur = this.pages[this.page - 1];
    if (keepPos && this.mode === 'scroll' && cur && cur.el.offsetHeight) {
      frac = (this.scroller.scrollTop - cur.el.offsetTop) / cur.el.offsetHeight;
    }
    this._computeFit();
    this.gen++;
    this.pages.forEach((p, i) => {
      p.task?.cancel?.();
      p.done = 0; p.rendering = 0;
      this._applySize(i);
      p.el.style.display = this.mode === 'single' && i + 1 !== this.page ? 'none' : '';
      p.el.style.setProperty('--scale-factor', this.scale);
      p.el.style.setProperty('--total-scale-factor', this.scale);
    });
    if (keepPos && this.mode === 'scroll' && cur) {
      this.scroller.scrollTop = cur.el.offsetTop + frac * cur.el.offsetHeight;
    }
    this._observe();
    this.onzoom(this.scale, this.fit);
  }

  _observe() {
    this.observer?.disconnect();
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const n = +e.target.dataset.n;
        if (e.isIntersecting) this._render(n);
        else this._release(n);
      }
    }, { root: this.scroller, rootMargin: '1200px 0px' });
    this.pages.forEach((p) => this.observer.observe(p.el));
  }

  _release(n) {
    const rec = this.pages[n - 1];
    if (!rec) return;
    rec.task?.cancel?.();
    rec.el.replaceChildren();
    rec.done = 0; rec.rendering = 0;
  }

  async _render(n) {
    const rec = this.pages[n - 1];
    const gen = this.gen;
    if (!rec || rec.done === gen || rec.rendering === gen) return;
    rec.rendering = gen;
    try {
      const page = await this.doc.getPage(n);
      if (gen !== this.gen) return;
      const iv = page.getViewport({ scale: 1 });
      const old = this.sizes[n - 1];
      this.sizes[n - 1] = { w: iv.width, h: iv.height };
      if (!old || old.w !== iv.width || old.h !== iv.height) this._applySize(n - 1);
      const vp = page.getViewport({ scale: this.scale, rotation: (page.rotate + this.rotation) % 360 });

      let dpr = Math.min(window.devicePixelRatio || 1, 2);
      while (vp.width * vp.height * dpr * dpr > 20e6 && dpr > 0.5) dpr *= 0.85;
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width * dpr);
      canvas.height = Math.floor(vp.height * dpr);
      canvas.style.width = Math.floor(vp.width) + 'px';
      canvas.style.height = Math.floor(vp.height) + 'px';
      const ctx = canvas.getContext('2d', { alpha: false });
      const task = page.render({
        canvas, canvasContext: ctx, viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
      });
      rec.task = task;
      await task.promise;
      if (gen !== this.gen) return;

      const tdiv = document.createElement('div');
      tdiv.className = 'textLayer';
      rec.el.replaceChildren(canvas, tdiv);
      rec.done = gen;
      const tl = new pdfjsLib.TextLayer({
        textContentSource: page.streamTextContent(),
        container: tdiv,
        viewport: vp,
      });
      await tl.render();
      this._highlight(rec);
    } catch (err) {
      if (err?.name !== 'RenderingCancelledException') console.error('render', n, err);
      if (rec.rendering === gen) rec.rendering = 0;
    }
  }

  _highlight(rec) {
    const spans = rec.el.querySelectorAll('.textLayer span');
    const t = this.term.toLowerCase();
    spans.forEach((s) => {
      s.classList.toggle('hit', !!t && s.textContent.toLowerCase().includes(t));
    });
  }

  setTerm(term) {
    this.term = term || '';
    this.pages.forEach((p) => { if (p.done) this._highlight(p); });
  }

  _onScroll() {
    if (this.mode !== 'scroll' || !this.doc) return;
    const y = this.scroller.scrollTop + this.scroller.clientHeight * 0.3;
    let lo = 0, hi = this.pages.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.pages[mid].el.offsetTop <= y) lo = mid; else hi = mid - 1;
    }
    if (lo + 1 !== this.page) {
      this.page = lo + 1;
      this.onpage(this.page);
    }
  }

  goTo(n) {
    if (!this.doc) return;
    n = Math.min(Math.max(1, Math.round(n) || 1), this.numPages);
    const changed = n !== this.page;
    this.page = n;
    if (this.mode === 'single') {
      this.pages.forEach((p, i) => { p.el.style.display = i + 1 !== n ? 'none' : ''; });
      if (this.fit) { this._relayout(false); } else { this._observe(); }
      this.scroller.scrollTop = 0;
    } else {
      this.scroller.scrollTop = this.pages[n - 1].el.offsetTop - 8;
    }
    if (changed || true) this.onpage(n);
  }

  next() { this.goTo(this.page + 1); }
  prev() { this.goTo(this.page - 1); }

  setZoom(s) {
    this.fit = null;
    this.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
    this._relayout();
  }
  zoomBy(f) { this.setZoom(this.scale * f); }
  /** Zoom by a factor keeping the point under (clientX, clientY) fixed. */
  zoomAt(f, clientX, clientY) {
    if (!this.doc) return;
    const ns = Math.min(MAX_SCALE, Math.max(MIN_SCALE, this.scale * f));
    if (ns === this.scale) return;
    const r = this.scroller.getBoundingClientRect();
    const px = clientX - r.left, py = clientY - r.top;
    const cx = this.scroller.scrollLeft + px, cy = this.scroller.scrollTop + py;
    const k = ns / this.scale;
    this.fit = null;
    this.scale = ns;
    this._relayout(false);
    this.scroller.scrollLeft = cx * k - px;
    if (this.mode === 'scroll') this.scroller.scrollTop = cy * k - py;
    else this.scroller.scrollTop = cy * k - py;
    this._onScroll();
  }
  setFit(kind) { this.fit = kind; this._relayout(); }
  rotate(d) { this.rotation = (this.rotation + d + 360) % 360; this._relayout(); }
  setMode(m) {
    this.mode = m;
    this._relayout(false);
    this.goTo(this.page);
  }

  // ---- outline ----
  async getOutline() {
    if (!this.doc) return [];
    const o = await this.doc.getOutline();
    const walk = (items) => (items || []).map((it) => ({ title: it.title, dest: it.dest, items: walk(it.items) }));
    return walk(o);
  }
  async goToDest(dest) {
    if (!dest) return;
    let d = dest;
    if (typeof d === 'string') d = await this.doc.getDestination(d);
    if (!Array.isArray(d)) return;
    const ref = d[0];
    const idx = typeof ref === 'object' ? await this.doc.getPageIndex(ref) : ref;
    this.goTo(idx + 1);
  }
  async getInfo() {
    try { const m = await this.doc.getMetadata(); return m.info || {}; } catch { return {}; }
  }

  // ---- search ----
  async _pageText(n) {
    if (this.textCache.has(n)) return this.textCache.get(n);
    const page = await this.doc.getPage(n);
    const c = await page.getTextContent();
    const txt = c.items.map((i) => i.str + (i.hasEOL ? ' ' : '')).join('').replace(/\s+/g, ' ');
    this.textCache.set(n, txt);
    return txt;
  }

  async search(term, onProgress, onHit) {
    const token = ++this.searchToken;
    const t = term.toLowerCase();
    const hits = [];
    if (!t || !this.doc) return hits;
    for (let n = 1; n <= this.numPages; n++) {
      if (token !== this.searchToken) return null;
      const txt = await this._pageText(n);
      const low = txt.toLowerCase();
      let idx = low.indexOf(t), c = 0;
      while (idx !== -1 && c < 5 && hits.length < 1000) {
        const s = Math.max(0, idx - 30);
        const hit = { page: n, snippet: txt.slice(s, idx + t.length + 50), start: idx - s, len: t.length };
        hits.push(hit);
        onHit?.(hit);
        c++;
        idx = low.indexOf(t, idx + t.length);
      }
      if (n % 10 === 0 || n === this.numPages) onProgress?.(n, this.numPages);
      if (hits.length >= 1000) break;
    }
    return hits;
  }
  cancelSearch() { this.searchToken++; }
}
