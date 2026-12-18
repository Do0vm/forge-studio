/* Node graph of the code: Files (imports), Functions (calls) or Folders. Force layout on a canvas with a spatial grid
   (so a few thousand nodes stay smooth), pan/zoom, drag, hover-to-highlight, inspector and jump-to-code. */
(function () {
  'use strict';
  const {ST, $, esc, api, toast, cmd, openTab, base, rootOf, graphFor} = Studio;
  const PAL = ['#ffffff', '#bdbdbd', '#8f8f8f', '#e2e2e2', '#6e6e6e', '#a6a6a6', '#d0d0d0', '#7f7f7f', '#f0f0f0', '#5e5e5e'];  // thermal: grey levels per group
  const LANGC = {python: '#8f8f8f', javascript: '#e2e2e2', typescript: '#e2e2e2', html: '#bdbdbd', css: '#f0f0f0', json: '#d0d0d0', markdown: '#7f7f7f', lua: '#e2e2e2', csharp: '#bdbdbd', cpp: '#bdbdbd', c: '#bdbdbd', rust: '#f0f0f0', go: '#e2e2e2'};

  function build(g, mode, focus, filter) {
    const top = p => (p.includes('/') ? p.split('/')[0] : '(root)');
    const groups = {}; const gi = k => (k in groups ? groups[k] : (groups[k] = Object.keys(groups).length));
    let nodes = [], edges = [];
    if (mode === 'files') {
      const keep = g.files.filter(f => f.code || g.imports.some(e => e[0] === f.path || e[1] === f.path));
      nodes = keep.map(f => ({id: f.path, label: base(f.path), group: top(f.path), r: 4 + Math.min(18, Math.sqrt(f.loc) * 0.55), data: f, kind: 'file'}));
      const ids = new Set(nodes.map(n => n.id)); edges = g.imports.filter(e => ids.has(e[0]) && ids.has(e[1])).map(e => ({s: e[0], t: e[1], w: 1}));
    } else if (mode === 'functions') {
      const deg = {}; g.calls.forEach(([a, b, c]) => { deg[a] = (deg[a] || 0) + c; deg[b] = (deg[b] || 0) + c; });
      let syms = g.symbols.filter(s => deg[s.id] || s.kind === 'class');
      if (syms.length > 1200) syms = syms.sort((a, b) => (deg[b.id] || 0) - (deg[a.id] || 0)).slice(0, 1200);
      nodes = syms.map(s => ({id: s.id, label: s.qual + (s.kind === 'class' ? '' : '()'), group: top(s.file), r: 3 + Math.min(14, Math.sqrt(s.loc) * 0.7), data: s, kind: 'symbol'}));
      const ids = new Set(nodes.map(n => n.id)); edges = g.calls.filter(([a, b]) => ids.has(a) && ids.has(b)).map(([a, b, c]) => ({s: a, t: b, w: c}));
    } else {
      const fdir = {}; g.files.forEach(f => fdir[f.path] = f.dir || '.');
      nodes = g.dirs.map(d => ({id: d.id, label: d.id === '.' ? '(root)' : d.id, group: d.id === '.' ? '(root)' : d.id.split('/')[0], r: 6 + Math.min(26, Math.sqrt(d.loc) * 0.35), data: d, kind: 'dir'}));
      const w = {}; g.imports.forEach(([a, b]) => { const x = fdir[a], y = fdir[b]; if (x && y && x !== y) w[x + '\u0000' + y] = (w[x + '\u0000' + y] || 0) + 1; });
      edges = Object.entries(w).map(([k, c]) => { const [s, t] = k.split('\u0000'); return {s, t, w: c}; });
    }
    if (filter) { const f = filter.toLowerCase(); const hit = new Set(nodes.filter(n => n.id.toLowerCase().includes(f)).map(n => n.id)); edges.forEach(e => { if (hit.has(e.s) || hit.has(e.t)) { hit.add(e.s); hit.add(e.t); } }); nodes = nodes.filter(n => hit.has(n.id)); }
    if (focus) {
      const isDir = focus.endsWith('/'); const seed = new Set(nodes.filter(n => isDir ? (n.data.path || n.data.file || n.id).startsWith(focus) : (n.id === focus || n.data.file === focus)).map(n => n.id));
      const keep = new Set(seed); edges.forEach(e => { if (seed.has(e.s)) keep.add(e.t); if (seed.has(e.t)) keep.add(e.s); });
      nodes = nodes.filter(n => keep.has(n.id)); nodes.forEach(n => n.seed = seed.has(n.id));
    }
    const idx = {}; nodes.forEach((n, i) => { idx[n.id] = i; n.gi = gi(n.group); n.color = n.gi < PAL.length ? PAL[n.gi] : '#8a8a96'; n.in = 0; n.out = 0; });
    edges = edges.filter(e => e.s in idx && e.t in idx).map(e => ({...e, a: idx[e.s], b: idx[e.t]}));
    edges.forEach(e => { nodes[e.a].out++; nodes[e.b].in++; });
    const G = Object.keys(groups).length; nodes.forEach((n, i) => { const ang = n.gi / Math.max(1, G) * Math.PI * 2, rad = 120 + Math.sqrt(nodes.length) * 12; n.x = Math.cos(ang) * rad + (Math.random() - .5) * 80; n.y = Math.sin(ang) * rad + (Math.random() - .5) * 80; n.vx = n.vy = 0; });
    return {nodes, edges, groups: Object.keys(groups), idx};
  }

  function openGraph(root, focus) {
    root = root || (Studio.activeTab() && Studio.activeTab().path && rootOf(Studio.activeTab().path)) || ST.roots[0];
    if (!root) { toast('Open a folder first', 'err'); return Studio.openFolder(); }
    const id = 'graph:' + root.toLowerCase();
    const ex = ST.tabs.find(t => t.id === id); if (ex) { Studio.activate(id); if (focus !== undefined) ex.setFocus(focus); return; }
    const T = {id, title: 'Graph · ' + base(root), icon: '⬡', lang: 'markdown', crumbs: () => [base(root), 'Node graph', T.mode === 'files' ? 'Files & imports' : T.mode === 'functions' ? 'Functions & calls' : 'Folders'],
      mode: 'files', focus: focus || '', filter: '', labels: true, sel: null, hover: null, cam: {x: 0, y: 0, k: 1}, run: false,
      mount(el) {
        el.innerHTML = `<div class="vhead"><span class="barline">NODE GRAPH</span><span class="ttl">${esc(base(root))}</span>
          <span class="seg" data-tip="graph"><button data-m="files">Files</button><button data-m="functions">Functions</button><button data-m="folders">Folders</button></span>
          <input type="search" class="gfilter" placeholder="Filter (name contains…)" style="width:200px"><span class="gfocus"></span>
          <span class="sp"></span><span class="stats small muted"></span>
          <label class="small muted" style="display:flex;gap:5px;align-items:center"><input type="checkbox" class="glabels" checked> Labels</label>
          <button class="btn sm" data-g="fit" data-tipt="Fit everything in view">Fit</button><button class="btn sm" data-g="shake" data-tipt="Re-run the layout">Re-layout</button><button class="btn sm" data-g="refresh" data-tipt="Re-read the code">⟳</button></div>
          <div class="canvaswrap"><canvas></canvas><div class="legend"></div><div class="inspector" hidden></div><div class="hud"></div></div>`;
        T.cv = el.querySelector('canvas'); T.ctx = T.cv.getContext('2d'); T.wrap = el.querySelector('.canvaswrap');
        el.querySelector('.seg').onclick = e => { const b = e.target.closest('[data-m]'); if (b) { T.mode = b.dataset.m; T.sel = null; load(); } };
        el.querySelector('.gfilter').oninput = e => { clearTimeout(T.ft); T.ft = setTimeout(() => { T.filter = e.target.value.trim(); load(); }, 250); };
        el.querySelector('.glabels').onchange = e => { T.labels = e.target.checked; draw(); };
        el.querySelector('.vhead').addEventListener('click', e => { const b = e.target.closest('[data-g]'); if (!b) return; if (b.dataset.g === 'fit') fit(); if (b.dataset.g === 'shake') { T.alpha = 1; T.D.nodes.forEach(n => { n.fx = n.fy = undefined; }); tick(); } if (b.dataset.g === 'refresh') load(true); if (b.dataset.g === 'unfocus') T.setFocus(''); });
        bind(); load();
      },
      onShow() { resize(); }, onHide() { T.run = false; }, onClose() { T.run = false; T.dead = true; removeEventListener('resize', resize); },
      setFocus(f) { T.focus = f || ''; T.sel = null; load(); }};
    T.statusRight = () => T.D ? `<span class="si">${T.D.nodes.length} nodes · ${T.D.edges.length} links</span>` : '';
    async function load(force) {
      T.el.querySelectorAll('.seg button').forEach(b => b.classList.toggle('on', b.dataset.m === T.mode));
      T.el.querySelector('.gfocus').innerHTML = T.focus ? `<span class="chip">focus: ${esc(T.focus)} <span class="x" data-g="unfocus">✕</span></span>` : '';
      try { T.g = await graphFor(root, force); } catch (e) { T.el.querySelector('.hud').textContent = e.message; return; }
      T.D = build(T.g, T.mode, T.focus, T.filter); T.alpha = 1; T.fitted = false;
      const s = T.g.stats; T.el.querySelector('.stats').innerHTML = `<b>${s.files}</b> files · <b>${s.loc.toLocaleString()}</b> lines · <b>${s.symbols}</b> functions/classes · <b>${s.imports}</b> imports · <b>${s.calls}</b> calls`;
      T.el.querySelector('.legend').innerHTML = `<div class="label" style="margin-bottom:4px">${T.mode === 'folders' ? 'Top folder' : 'Folder'}</div>` + T.D.groups.slice(0, 10).map((g, i) => `<div><i style="background:${PAL[i]}"></i>${esc(g)}</div>`).join('') + (T.D.groups.length > 10 ? `<div><i style="background:#8a8a96"></i>${T.D.groups.length - 10} more</div>` : '')
        + `<div class="dim" style="margin-top:4px">${T.mode === 'functions' ? 'Arrow = calls' : 'Arrow = imports'} · size = lines of code</div>`;
      if (!T.D.nodes.length) T.el.querySelector('.hud').textContent = T.mode === 'functions' ? 'No calls found between functions here.' : 'Nothing to show (try another mode or clear the filter).'; else T.el.querySelector('.hud').textContent = '';
      Studio.drawStatus(); resize(); if (!T.run) { T.run = true; loop(); } inspect();
    }
    function resize() { if (!T.cv || T.dead) return; const r = T.wrap.getBoundingClientRect(), d = devicePixelRatio || 1; T.W = r.width; T.H = r.height; T.cv.width = r.width * d; T.cv.height = r.height * d; T.cv.style.width = r.width + 'px'; T.cv.style.height = r.height + 'px'; T.ctx.setTransform(d, 0, 0, d, 0, 0); draw(); }
    addEventListener('resize', resize);
    function tick() {
      const {nodes, edges} = T.D, n = nodes.length; if (!n) return; const a = T.alpha;
      const CELL = 70, grid = new Map(); nodes.forEach((p, i) => { const k = Math.floor(p.x / CELL) + ',' + Math.floor(p.y / CELL); (grid.get(k) || grid.set(k, []).get(k)).push(i); });
      for (let i = 0; i < n; i++) { const p = nodes[i], cx = Math.floor(p.x / CELL), cy = Math.floor(p.y / CELL);
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) { const cell = grid.get((cx + dx) + ',' + (cy + dy)); if (!cell) continue;
          for (const j of cell) { if (j <= i) continue; const q = nodes[j]; let x = p.x - q.x, y = p.y - q.y, d2 = x * x + y * y || 0.01; const min = p.r + q.r + 14; if (d2 > CELL * CELL * 4) continue;
            const f = (900 / d2 + (d2 < min * min ? 2 : 0)) * a; const d = Math.sqrt(d2); x /= d; y /= d; p.vx += x * f; p.vy += y * f; q.vx -= x * f; q.vy -= y * f; } } }
      for (const e of edges) { const p = nodes[e.a], q = nodes[e.b]; let x = q.x - p.x, y = q.y - p.y; const d = Math.sqrt(x * x + y * y) || 1, L = 50 + p.r + q.r; const f = (d - L) * 0.035 * a; x /= d; y /= d; p.vx += x * f; p.vy += y * f; q.vx -= x * f; q.vy -= y * f; }
      const cent = {}; nodes.forEach(p => { const c = cent[p.gi] || (cent[p.gi] = {x: 0, y: 0, n: 0}); c.x += p.x; c.y += p.y; c.n++; });
      for (const p of nodes) { const c = cent[p.gi]; p.vx += (c.x / c.n - p.x) * 0.004 * a - p.x * 0.0025 * a; p.vy += (c.y / c.n - p.y) * 0.004 * a - p.y * 0.0025 * a;
        if (p.fx !== undefined) { p.x = p.fx; p.y = p.fy; p.vx = p.vy = 0; continue; } p.vx *= 0.82; p.vy *= 0.82; p.x += Math.max(-30, Math.min(30, p.vx)); p.y += Math.max(-30, Math.min(30, p.vy)); }
      T.alpha *= 0.985;
    }
    function loop() { if (!T.run || T.dead) return; if (T.D && T.alpha > 0.02) { for (let i = 0; i < (T.D.nodes.length > 800 ? 1 : 2); i++) tick(); if (!T.fitted && T.alpha < 0.35) { fit(); T.fitted = true; } draw(); } requestAnimationFrame(loop); }
    function fit() { const ns = T.D.nodes; if (!ns.length) return; let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; ns.forEach(n => { x0 = Math.min(x0, n.x - n.r); y0 = Math.min(y0, n.y - n.r); x1 = Math.max(x1, n.x + n.r); y1 = Math.max(y1, n.y + n.r); });
      const k = Math.min(2.2, 0.9 * Math.min(T.W / (x1 - x0 + 40), T.H / (y1 - y0 + 40))); T.cam = {k, x: T.W / 2 - (x0 + x1) / 2 * k, y: T.H / 2 - (y0 + y1) / 2 * k}; draw(); }
    const toW = (sx, sy) => ({x: (sx - T.cam.x) / T.cam.k, y: (sy - T.cam.y) / T.cam.k});
    function hit(sx, sy) { const p = toW(sx, sy); let best = null, bd = 1e9; for (const n of T.D.nodes) { const d = Math.hypot(n.x - p.x, n.y - p.y); if (d < n.r + 4 / T.cam.k && d < bd) { bd = d; best = n; } } return best; }
    function draw() {
      if (!T.ctx || !T.D) return; const c = T.ctx, {nodes, edges} = T.D, k = T.cam.k;
      c.clearRect(0, 0, T.W, T.H);
      c.save(); c.globalAlpha = 0.5; c.strokeStyle = '#26262c'; c.lineWidth = 1; const gs = 40 * k, ox = T.cam.x % gs, oy = T.cam.y % gs;
      if (gs > 10) { c.beginPath(); for (let x = ox; x < T.W; x += gs) { c.moveTo(x, 0); c.lineTo(x, T.H); } for (let y = oy; y < T.H; y += gs) { c.moveTo(0, y); c.lineTo(T.W, y); } c.stroke(); } c.restore();
      c.save(); c.translate(T.cam.x, T.cam.y); c.scale(k, k);
      const foc = T.hover || T.sel; const nb = new Set(); if (foc) { nb.add(foc.id); edges.forEach(e => { if (nodes[e.a] === foc) nb.add(nodes[e.b].id); if (nodes[e.b] === foc) nb.add(nodes[e.a].id); }); }
      for (const e of edges) { const p = nodes[e.a], q = nodes[e.b]; const on = foc && (p === foc || q === foc);
        c.strokeStyle = on ? (p === foc ? '#3dff6a' : '#ffffff') : foc ? 'rgba(120,120,135,.08)' : 'rgba(150,150,170,.22)'; c.lineWidth = (on ? 1.8 : 1) * Math.min(3, 0.7 + Math.log2(1 + e.w) * 0.5) / Math.max(0.6, k * 0.8);
        c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(q.x, q.y); c.stroke();
        if ((on || k > 1.1) && !(foc && !on)) { const ang = Math.atan2(q.y - p.y, q.x - p.x), tx = q.x - Math.cos(ang) * (q.r + 2), ty = q.y - Math.sin(ang) * (q.r + 2), s = 5 / Math.max(.7, k * .8); c.fillStyle = c.strokeStyle; c.beginPath(); c.moveTo(tx, ty); c.lineTo(tx - Math.cos(ang - .45) * s, ty - Math.sin(ang - .45) * s); c.lineTo(tx - Math.cos(ang + .45) * s, ty - Math.sin(ang + .45) * s); c.fill(); } }
      for (const n of nodes) { const dim = foc && !nb.has(n.id);
        c.globalAlpha = dim ? 0.18 : 1; c.beginPath(); c.arc(n.x, n.y, n.r, 0, Math.PI * 2);
        c.fillStyle = n.data.error ? '#ff5a67' : n.color; c.fill(); c.lineWidth = 2 / k; c.strokeStyle = '#1e1e23'; c.stroke();
        if (n.kind === 'symbol' && n.data.kind === 'class') { c.lineWidth = 1.5 / k; c.strokeStyle = '#fff'; c.stroke(); }
        if (n === T.sel || n.seed) { c.beginPath(); c.arc(n.x, n.y, n.r + 4 / k, 0, Math.PI * 2); c.strokeStyle = '#3dff6a'; c.lineWidth = 2 / k; c.stroke(); }
        c.globalAlpha = 1; }
      if (T.labels) { c.textBaseline = 'middle'; for (const n of nodes) { const big = n.r * k > 9 || k > 1.3 || (foc && nb.has(n.id)); if (!big || (foc && !nb.has(n.id))) continue;
        c.font = `${(n === foc ? 600 : 400)} ${12 / k}px Segoe UI`; c.fillStyle = n === foc ? '#3dff6a' : '#dfdfe4'; c.strokeStyle = 'rgba(30,30,35,.9)'; c.lineWidth = 3 / k; c.strokeText(n.label, n.x + n.r + 4 / k, n.y); c.fillText(n.label, n.x + n.r + 4 / k, n.y); } }
      c.restore();
    }
    function bind() {
      let drag = null, pan = null, moved = false;
      T.cv.addEventListener('wheel', e => { e.preventDefault(); const r = T.cv.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top; const f = Math.exp(-e.deltaY * 0.0015); const k = Math.max(0.05, Math.min(6, T.cam.k * f)); T.cam.x = sx - (sx - T.cam.x) * k / T.cam.k; T.cam.y = sy - (sy - T.cam.y) * k / T.cam.k; T.cam.k = k; draw(); }, {passive: false});
      T.cv.addEventListener('mousedown', e => { const r = T.cv.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top; const n = hit(sx, sy); moved = false;
        if (n) { drag = n; n.fx = n.x; n.fy = n.y; } else pan = {sx, sy, x: T.cam.x, y: T.cam.y}; });
      addEventListener('mousemove', e => { if (T.dead || !T.cv.isConnected) return; const r = T.cv.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
        if (drag) { const p = toW(sx, sy); drag.fx = p.x; drag.fy = p.y; drag.x = p.x; drag.y = p.y; moved = true; T.alpha = Math.max(T.alpha, 0.25); draw(); return; }
        if (pan) { T.cam.x = pan.x + sx - pan.sx; T.cam.y = pan.y + sy - pan.sy; moved = true; draw(); return; }
        if (e.target !== T.cv) return; const n = hit(sx, sy); if (n !== T.hover) { T.hover = n; T.cv.style.cursor = n ? 'pointer' : 'grab'; draw(); hud(n); } });
      addEventListener('mouseup', () => { if (drag && !moved) { T.sel = drag; inspect(); draw(); } if (drag && !moved) { drag.fx = drag.fy = undefined; } drag = null; if (pan && !moved) { T.sel = null; inspect(); draw(); } pan = null; });
      T.cv.addEventListener('dblclick', e => { const r = T.cv.getBoundingClientRect(); const n = hit(e.clientX - r.left, e.clientY - r.top); if (n) openNode(n); });
      T.cv.addEventListener('contextmenu', e => { const r = T.cv.getBoundingClientRect(); const n = hit(e.clientX - r.left, e.clientY - r.top); if (!n) return; e.preventDefault(); T.sel = n; inspect(); draw();
        Studio.menu(e.clientX, e.clientY, [{label: 'Open in Editor', run: () => openNode(n)}, {label: 'Focus on This', run: () => T.setFocus(n.kind === 'dir' ? n.id + '/' : (n.data.file || n.id))}, {label: 'Show in 3D', run: () => Studio.runCmd('city', root, n.data.file || n.data.path)},
          {label: 'Ask AI About This', run: () => askAI(n)}, {label: 'Unpin', disabled: n.fx === undefined, run: () => { n.fx = n.fy = undefined; T.alpha = .3; }}]); });
    }
    function hud(n) { const h = T.el.querySelector('.hud'); if (!n) { h.textContent = ''; return; } const d = n.data;
      h.innerHTML = `<span class="c">${esc(n.kind === 'symbol' ? d.file + ' · ' + d.qual : n.id)}</span> · ${n.kind === 'dir' ? `${d.files} files, ${d.loc} lines` : `${d.loc} lines`}${d.cx ? ` · complexity ${d.cx}` : ''} · ${n.out} out, ${n.in} in · double-click to open`; }
    function openNode(n) { const d = n.data; if (n.kind === 'dir') return T.setFocus(n.id + '/'); Studio.openFile(root.replace(/[\\/]$/, '') + '\\' + (d.file || d.path).replace(/\//g, '\\'), d.line || null); }
    function askAI(n) { const d = n.data; const p = root.replace(/[\\/]$/, '') + '\\' + (d.file || d.path || '').replace(/\//g, '\\'); if (n.kind !== 'dir') Studio.chatAttach(p); Studio.chatAsk(n.kind === 'symbol' ? `Explain what ${d.qual} in ${d.file} does, who calls it and what could break if I change it.` : n.kind === 'dir' ? `Explain the role of the folder ${n.id} in this project.` : `Explain the role of ${d.path} in this project: what it does, what depends on it, and any risks.`, {arch: root}); }
    function inspect() {
      const box = T.el.querySelector('.inspector'); const n = T.sel; if (!n) { box.hidden = true; return; } box.hidden = false; const d = n.data, {nodes, edges} = T.D;
      const outs = edges.filter(e => nodes[e.a] === n).map(e => nodes[e.b]), ins = edges.filter(e => nodes[e.b] === n).map(e => nodes[e.a]);
      const lst = (arr, label) => `<div class="label">${label} (${arr.length})</div><div class="lst">${arr.map(x => `<div data-n="${esc(x.id)}">${esc(x.kind === 'symbol' ? x.data.qual : x.id)}</div>`).join('') || '<span class="dim">none</span>'}</div>`;
      const syms = n.kind === 'file' ? T.g.symbols.filter(s => s.file === d.path).slice(0, 80) : [];
      box.innerHTML = `<h3>${esc(n.kind === 'symbol' ? d.qual : n.label)}</h3><div class="muted small" style="margin-bottom:6px">${esc(n.kind === 'symbol' ? d.file + ' : ' + d.line : n.id)}</div>
        <div class="kv" style="margin-bottom:8px">${n.kind === 'dir' ? `<span>Files</span><span>${d.files}</span><span>Lines</span><span>${d.loc}</span>` : `<span>Lines</span><span>${d.loc}</span>${d.lang ? `<span>Language</span><span>${esc(d.lang)}</span>` : ''}${d.layer !== undefined ? `<span data-tip="layer">Layer</span><span>${d.layer}</span>` : ''}${d.cx ? `<span data-tip="cx">Complexity</span><span>${d.cx}</span>` : ''}${d.kind ? `<span>Kind</span><span>${d.kind}</span>` : ''}${d.error ? `<span>Problem</span><span class="r">${esc(d.error)}</span>` : ''}`}</div>
        <div class="row" style="margin-bottom:8px">${n.kind !== 'dir' ? '<button class="btn pri sm" data-i="open">Open</button>' : ''}<button class="btn sm" data-i="focus">Focus</button><button class="btn sm" data-i="ai">Ask AI</button>${n.kind !== 'symbol' ? '<button class="btn sm" data-i="city">3D</button>' : ''}</div>
        ${lst(outs, T.mode === 'functions' ? 'Calls' : 'Imports')}${lst(ins, T.mode === 'functions' ? 'Called by' : 'Imported by')}
        ${syms.length ? `<div class="label">Functions & classes</div><div class="lst">${syms.map(s => `<div data-l="${s.line}">${s.kind === 'class' ? '◆' : 'ƒ'} ${esc(s.qual)} <span class="dim">:${s.line}</span></div>`).join('')}</div>` : ''}`;
      box.onclick = e => { const b = e.target.closest('[data-i]'); if (b) { const a = b.dataset.i; if (a === 'open') openNode(n); if (a === 'focus') T.setFocus(n.kind === 'dir' ? n.id + '/' : (d.file || d.path)); if (a === 'ai') askAI(n); if (a === 'city') Studio.runCmd('city', root, d.path); }
        const x = e.target.closest('[data-n]'); if (x) { T.sel = T.D.nodes[T.D.idx[x.dataset.n]]; inspect(); draw(); }
        const l = e.target.closest('[data-l]'); if (l) Studio.openFile(root.replace(/[\\/]$/, '') + '\\' + d.path.replace(/\//g, '\\'), +l.dataset.l); };
    }
    openTab(T);
  }
  cmd('graph2d', 'Open Node Graph (classic 2D)', (root, focus) => openGraph(typeof root === 'string' ? root : null, focus), '', 'View');
  Studio.openGraph = openGraph;
})();
