/* 3D NODE GRAPH + POINT CLOUD (three.js r128): the default code graph.
   NETWORK: files, functions or folders as glowing nodes in a 3D force layout; links are imports or calls. Clusters form
            by folder; hover lights a node and its neighbours; click to inspect; double-click opens the code.
   CLOUD:   the whole project as a point cloud. Every function/class is a bright point, every ~6 lines of code a speck of
            dust around its file, files gather into folder galaxies. Big, complex or changed code is visible at a glance,
            even in projects with thousands of files.
   Colour by folder, complexity, dependency layer, language or git changes (changed files glow green). */
(function () {
  'use strict';
  const {ST, $, esc, api, toast, cmd, openTab, base, rootOf, graphFor} = Studio;
  const PAL = ['#f2f7ff', '#3dff6a', '#9fb3c8', '#cfd8e3', '#1fae4a', '#7d8a99', '#b8ffcb', '#5e6b78', '#e6e6e6', '#8affaa', '#46525e', '#d7ffe2'];
  const LANGC = {python: '#3dff6a', javascript: '#f2f7ff', typescript: '#9fb3c8', html: '#cfd8e3', css: '#7d8a99', json: '#5e6b78', markdown: '#46525e', lua: '#b8ffcb',
    csharp: '#1fae4a', cpp: '#d7ffe2', c: '#d7ffe2', rust: '#8affaa', go: '#e6e6e6', java: '#9fb3c8', shell: '#7d8a99', powershell: '#7d8a99'};
  const C3 = h => new THREE.Color(h);
  const MAX_DUST = 140000;

  const VS = `attribute float size; attribute vec3 color; attribute float alpha; varying vec3 vC; varying float vA; uniform float uScale;
    void main(){ vC = color; vA = alpha; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = max(1.5, size * uScale / -mv.z); gl_Position = projectionMatrix * mv; }`;
  const FS = `varying vec3 vC; varying float vA; uniform float uRim;
    void main(){ vec2 c = gl_PointCoord - 0.5; float d = length(c); if (d > 0.5) discard;
      float core = smoothstep(0.5, 0.0, d); float rim = (smoothstep(0.5, 0.44, d) - smoothstep(0.40, 0.33, d)) * uRim;
      gl_FragColor = vec4(vC * (0.35 + 0.85 * core) + vec3(rim * 0.5), (0.25 + 0.75 * core) * vA); }`;

  function pointsMat(additive, rim) {
    return new THREE.ShaderMaterial({uniforms: {uScale: {value: 400}, uRim: {value: rim ? 1 : 0}}, vertexShader: VS, fragmentShader: FS, transparent: true,
      depthWrite: !additive, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending});
  }
  function fib(i, n) { const y = 1 - (i + 0.5) / n * 2, r = Math.sqrt(1 - y * y), t = i * 2.399963; return [Math.cos(t) * r, y, Math.sin(t) * r]; }
  function gauss(rng) { let u = 0, v = 0; while (!u) u = rng(); while (!v) v = rng(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  function rngOf(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
  function hash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

  function open3d(root, focus) {
    root = root || (Studio.activeTab() && Studio.activeTab().path && rootOf(Studio.activeTab().path)) || ST.roots[0];
    if (!root) { toast('Open a folder first', 'err'); return Studio.openFolder && Studio.openFolder(); }
    if (!window.THREE) return toast('3D engine failed to load', 'err');
    const id = 'graph3d:' + root.toLowerCase();
    const ex = ST.tabs.find(t => t.id === id); if (ex) { Studio.activate(id); if (focus) ex.focusPath(focus); return; }
    const T = {id, title: 'Graph · ' + base(root), icon: '⬡', lang: 'markdown', mode: 'network', level: 'files', color: 'folder', calls: false, rotate: false, filter: '',
      crumbs: () => [base(root), '3D node graph', T.mode === 'cloud' ? 'Point cloud' : T.level === 'files' ? 'Files & imports' : T.level === 'functions' ? 'Functions & calls' : 'Folders'],
      mount(el) {
        el.innerHTML = `<div class="vhead"><span class="barline">NODE GRAPH 3D</span><span class="ttl">${esc(base(root))}</span>
          <span class="seg" data-tip="graph3d"><button data-m="network">Network</button><button data-m="cloud">Point cloud</button></span>
          <span class="seg g3lvl"><button data-l="files">Files</button><button data-l="functions">Functions</button><button data-l="folders">Folders</button></span>
          <select class="g3color" data-tipt="Colour the nodes by…"><option value="folder">Folder</option><option value="complexity">Complexity</option><option value="layer">Layer</option><option value="lang">Language</option><option value="changes">Git changes</option></select>
          <input type="search" class="gfilter" placeholder="Find… ↵ flies there" style="width:150px">
          <span class="sp"></span>
          <label class="small muted g3chk" data-tipt="Show call links between functions in the point cloud"><input type="checkbox" class="g3calls"> Calls</label>
          <label class="small muted g3chk"><input type="checkbox" class="g3rot"> Spin</label>
          <button class="btn sm" data-g="2d" data-tipt="The classic flat graph">2D</button><button class="btn sm" data-g="fit">Fit</button><button class="btn sm" data-g="relayout" data-tipt="Re-run the layout">Re-layout</button><button class="btn sm" data-g="refresh" data-tipt="Re-read the code and git changes">⟳</button></div>
          <div class="canvaswrap g3"><div class="g3labels"></div><div class="legend"></div><div class="inspector" hidden></div><div class="hud"></div><div class="g3tip" hidden></div></div>`;
        T.wrap = el.querySelector('.canvaswrap');
        el.querySelector('.vhead').addEventListener('click', e => {
          const m = e.target.closest('[data-m]'); if (m) { T.mode = m.dataset.m; T.sel = null; build(); return; }
          const l = e.target.closest('[data-l]'); if (l) { T.level = l.dataset.l; T.sel = null; if (T.mode !== 'network') T.mode = 'network'; build(); return; }
          const g = e.target.closest('[data-g]'); if (!g) return;
          if (g.dataset.g === '2d') return Studio.runCmd('graph2d', root); if (g.dataset.g === 'fit') fit(); if (g.dataset.g === 'relayout') build(true); if (g.dataset.g === 'refresh') load(true);
        });
        el.querySelector('.g3color').onchange = e => { T.color = e.target.value; recolor(); legend(); };
        el.querySelector('.g3calls').onchange = e => { T.calls = e.target.checked; if (T.callLines) T.callLines.visible = T.calls; };
        el.querySelector('.g3rot').onchange = e => { T.rotate = e.target.checked; };
        const fi = el.querySelector('.gfilter');
        fi.oninput = () => { clearTimeout(T.ft); T.ft = setTimeout(() => { T.filter = fi.value.trim().toLowerCase(); recolor(); }, 180); };
        fi.onkeydown = e => { if (e.key === 'Enter' && T.filter) { const i = T.nodes.findIndex(n => n.key.toLowerCase().includes(T.filter)); if (i >= 0) { select(i); fly(i); } } };
        init(); load();
      },
      onShow() { T.vis = true; resize(); animate(); }, onHide() { T.vis = false; },
      onClose() { T.vis = false; T.dead = true; removeEventListener('resize', resize); if (T.R) { T.R.dispose(); T.R.forceContextLoss(); } },
      focusPath(p) { if (p && p.endsWith('/')) { T.filter = p.toLowerCase(); const fi = T.el && T.el.querySelector('.gfilter'); if (fi) fi.value = p; if (T.nodes) recolor(); else T.pending = null; return; } const i = T.nodes ? T.nodes.findIndex(n => n.file === p || n.key === p) : -1; if (i >= 0) { select(i); fly(i); } else T.pending = p; }};
    T.statusRight = () => T.nodes ? `<span class="si">${T.g ? T.g.stats.files + ' files · ' + T.g.stats.loc.toLocaleString() + ' lines · ' : ''}${T.nodes.length.toLocaleString()} nodes${T.dust ? ' · ' + T.dust.toLocaleString() + ' points' : ''} · ${(T.links || []).length.toLocaleString()} links${T.changed && T.changed.size ? ' · <span class="g">' + T.changed.size + ' changed</span>' : ''}</span>` : '';

    // ------------------------------------------------------------ scene
    function init() {
      const R = T.R = new THREE.WebGLRenderer({antialias: true}); R.setPixelRatio(Math.min(2, devicePixelRatio || 1)); R.setClearColor(0x000000); T.wrap.prepend(R.domElement);
      T.scene = new THREE.Scene(); T.scene.fog = new THREE.FogExp2(0x000000, 0.0022);
      T.cam = new THREE.PerspectiveCamera(50, 1, 0.5, 6000);
      T.orbit = {theta: 0.6, phi: 1.1, r: 300, target: new THREE.Vector3(), vt: 0, vp: 0};
      bind(); addEventListener('resize', resize);
    }
    async function load(force) {
      T.wrap.querySelector('.hud').textContent = 'Reading the code…';
      try { T.g = await graphFor(root, force); } catch (e) { T.wrap.querySelector('.hud').textContent = e.message; return; }
      try { const r = await api('/api/git/changed?root=' + encodeURIComponent(root)); T.changed = new Map((r.files || []).map(f => [f.path, f.status])); } catch (e) { T.changed = new Map(); }
      Studio.gitChanged = Studio.gitChanged || {}; Studio.gitChanged[root.toLowerCase()] = T.changed;
      build();
    }
    function clear() {
      if (T.group) { T.scene.remove(T.group); T.group.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); }
      T.group = new THREE.Group(); T.scene.add(T.group); T.wrap.querySelector('.g3labels').innerHTML = ''; T.hl = null;
    }

    // ------------------------------------------------------------ data → nodes
    function topOf(p) { return p && p.includes('/') ? p.split('/')[0] : '(root)'; }
    function nodesFor() {
      const g = T.g, out = [], links = [];
      if (T.mode === 'cloud' || T.level === 'functions') {
        const deg = {}; g.calls.forEach(([a, b, c]) => { deg[a] = (deg[a] || 0) + c; deg[b] = (deg[b] || 0) + c; });
        let syms = T.mode === 'cloud' ? g.symbols.slice() : g.symbols.filter(s => deg[s.id] || s.kind === 'class');
        if (T.mode !== 'cloud' && syms.length > 2500) syms = syms.sort((a, b) => (deg[b.id] || 0) - (deg[a.id] || 0)).slice(0, 2500);
        const fl = {}; g.files.forEach(f => fl[f.path] = f);
        syms.forEach(s => out.push({key: s.id, label: s.qual + (s.kind === 'class' ? '' : '()'), file: s.file, group: topOf(s.file), loc: s.loc, cx: s.cx || 0, kind: s.kind,
          line: s.line, layer: (fl[s.file] || {}).layer || 0, lang: (fl[s.file] || {}).lang, data: s, type: 'symbol', deg: deg[s.id] || 0}));
        const ix = {}; out.forEach((n, i) => ix[n.key] = i);
        g.calls.forEach(([a, b, c]) => { if (a in ix && b in ix) links.push([ix[a], ix[b], c]); });
      } else if (T.level === 'files') {
        g.files.filter(f => f.code || f.loc > 0).forEach(f => out.push({key: f.path, label: base(f.path), file: f.path, group: topOf(f.path), loc: f.loc, cx: f.cx || 0, kind: 'file',
          layer: f.layer || 0, lang: f.lang, data: f, type: 'file', err: f.error}));
        const ix = {}; out.forEach((n, i) => ix[n.key] = i);
        g.imports.forEach(([a, b]) => { if (a in ix && b in ix) links.push([ix[a], ix[b], 1]); });
      } else {
        const fdir = {}; g.files.forEach(f => fdir[f.path] = f.dir || '.');
        g.dirs.forEach(d => out.push({key: d.id, label: d.id === '.' ? '(root)' : d.id, file: null, group: d.id === '.' ? '(root)' : d.id.split('/')[0], loc: d.loc, cx: 0, kind: 'folder',
          layer: 0, lang: null, data: d, type: 'dir'}));
        const ix = {}; out.forEach((n, i) => ix[n.key] = i); const w = {};
        g.imports.forEach(([a, b]) => { const x = fdir[a], y = fdir[b]; if (x && y && x !== y && x in ix && y in ix) { const k = ix[x] + ',' + ix[y]; w[k] = (w[k] || 0) + 1; } });
        Object.entries(w).forEach(([k, c]) => { const [a, b] = k.split(',').map(Number); links.push([a, b, c]); });
      }
      const groups = [...new Set(out.map(n => n.group))].sort((a, b) => out.filter(n => n.group === b).length - out.filter(n => n.group === a).length);
      const gi = {}; groups.forEach((k, i) => gi[k] = i); out.forEach(n => { n.gi = gi[n.group]; n.ins = 0; n.outs = 0; });
      links.forEach(([a, b]) => { out[a].outs++; out[b].ins++; });
      return {nodes: out, links, groups};
    }

    // ------------------------------------------------------------ layouts
    function layoutNetwork(nodes, links, groups) {
      const n = nodes.length, G = groups.length, R0 = 40 + Math.cbrt(n) * 22;
      const ctr = groups.map((_, i) => fib(i, Math.max(1, G)).map(v => v * R0 * (G > 1 ? 1 : 0)));
      const rng = rngOf(hash(root + T.level));
      nodes.forEach(p => { const c = ctr[p.gi]; p.x = c[0] + gauss(rng) * 18; p.y = c[1] + gauss(rng) * 18; p.z = c[2] + gauss(rng) * 18; p.vx = p.vy = p.vz = 0; p.r = 1.2 + Math.min(7, Math.sqrt(p.loc) * 0.32); });
      T.alpha = 1; T.layoutLinks = links;
    }
    function tick() {
      const nodes = T.nodes, links = T.layoutLinks, n = nodes.length, a = T.alpha; if (!n) return;
      const CELL = 26, grid = new Map(), key = (x, y, z) => x + ',' + y + ',' + z;
      for (let i = 0; i < n; i++) { const p = nodes[i], k = key(Math.floor(p.x / CELL), Math.floor(p.y / CELL), Math.floor(p.z / CELL)); let c = grid.get(k); if (!c) grid.set(k, c = []); c.push(i); }
      for (let i = 0; i < n; i++) {
        const p = nodes[i], cx = Math.floor(p.x / CELL), cy = Math.floor(p.y / CELL), cz = Math.floor(p.z / CELL);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
          const cell = grid.get(key(cx + dx, cy + dy, cz + dz)); if (!cell) continue;
          for (const j of cell) { if (j <= i) continue; const q = nodes[j]; let x = p.x - q.x, y = p.y - q.y, z = p.z - q.z; const d2 = x * x + y * y + z * z + 0.01;
            if (d2 > CELL * CELL * 4) continue; const d = Math.sqrt(d2), min = p.r + q.r + 4, f = (260 / d2 + (d < min ? (min - d) * 0.4 : 0)) * a;
            x /= d; y /= d; z /= d; p.vx += x * f; p.vy += y * f; p.vz += z * f; q.vx -= x * f; q.vy -= y * f; q.vz -= z * f; }
        }
      }
      for (const [ia, ib, w] of links) { const p = nodes[ia], q = nodes[ib]; let x = q.x - p.x, y = q.y - p.y, z = q.z - p.z; const d = Math.sqrt(x * x + y * y + z * z) || 1, L = 22 + p.r + q.r;
        const f = (d - L) * 0.03 * a * Math.min(2, 0.6 + Math.log2(1 + w) * 0.4); x /= d; y /= d; z /= d; p.vx += x * f; p.vy += y * f; p.vz += z * f; q.vx -= x * f; q.vy -= y * f; q.vz -= z * f; }
      const cen = {}; for (const p of nodes) { const c = cen[p.gi] || (cen[p.gi] = [0, 0, 0, 0]); c[0] += p.x; c[1] += p.y; c[2] += p.z; c[3]++; }
      for (const p of nodes) { const c = cen[p.gi]; p.vx += (c[0] / c[3] - p.x) * 0.006 * a - p.x * 0.0012 * a; p.vy += (c[1] / c[3] - p.y) * 0.006 * a - p.y * 0.0012 * a; p.vz += (c[2] / c[3] - p.z) * 0.006 * a - p.z * 0.0012 * a;
        p.vx *= 0.8; p.vy *= 0.8; p.vz *= 0.8; p.x += Math.max(-12, Math.min(12, p.vx)); p.y += Math.max(-12, Math.min(12, p.vy)); p.z += Math.max(-12, Math.min(12, p.vz)); }
      T.alpha *= 0.982;
    }
    function layoutCloud(nodes, groups) {
      const g = T.g, rng = rngOf(hash(root)), files = g.files.filter(f => f.loc > 0);
      const byG = {}; files.forEach(f => (byG[topOf(f.path)] = byG[topOf(f.path)] || []).push(f));
      const gl = groups.map(k => ({k, files: (byG[k] || []).sort((a, b) => b.loc - a.loc), loc: (byG[k] || []).reduce((s, f) => s + f.loc, 0)}));
      Object.keys(byG).forEach(k => { if (!groups.includes(k)) gl.push({k, files: byG[k], loc: byG[k].reduce((s, f) => s + f.loc, 0)}); });
      gl.sort((a, b) => b.loc - a.loc);
      const total = gl.reduce((s, x) => s + x.loc, 0) || 1, R = 60 + Math.sqrt(total) * 0.9;
      const fpos = {}; T.gcenters = [];
      gl.forEach((G, i) => {
        const [ux, uy, uz] = gl.length > 1 ? fib(i, gl.length) : [0, 0, 0]; const gr = 12 + Math.sqrt(G.loc) * 0.55, dist = gl.length > 1 ? R * (0.55 + 0.45 * (i / gl.length)) : 0;
        const cx = ux * dist, cy = uy * dist * 0.7, cz = uz * dist; T.gcenters.push({k: G.k, x: cx, y: cy, z: cz, r: gr, files: G.files.length, loc: G.loc});
        G.files.forEach((f, j) => { const [a, b, c] = fib(j, Math.max(1, G.files.length)); const fr = G.files.length > 1 ? gr * (0.35 + 0.65 * Math.sqrt((j + 1) / G.files.length)) : 0;
          fpos[f.path] = {x: cx + a * fr, y: cy + b * fr * 0.8, z: cz + c * fr, r: 1.5 + Math.sqrt(f.loc) * 0.3, f}; });
      });
      nodes.forEach(n => { const fp = fpos[n.file] || {x: 0, y: 0, z: 0, r: 4}; const rr = fp.r * (0.4 + 0.6 * rng()); const [a, b, c] = [gauss(rng), gauss(rng), gauss(rng)]; const m = Math.sqrt(a * a + b * b + c * c) || 1;
        n.x = fp.x + a / m * rr; n.y = fp.y + b / m * rr; n.z = fp.z + c / m * rr; n.r = 0.8 + Math.min(4, Math.sqrt(n.loc) * 0.28); });
      // dust: one speck per ~6 lines around each file, so the cloud shows where the code mass is
      const want = files.reduce((s, f) => s + Math.ceil(f.loc / 6), 0), k = Math.min(1, MAX_DUST / Math.max(1, want));
      const pos = [], col = [], siz = [], alp = [], owner = []; const ccache = {};
      files.forEach(f => { const fp = fpos[f.path]; if (!fp) return; const cnt = Math.max(2, Math.round(Math.ceil(f.loc / 6) * k));
        for (let i = 0; i < cnt; i++) { const s = fp.r * 1.15; pos.push(fp.x + gauss(rng) * s, fp.y + gauss(rng) * s, fp.z + gauss(rng) * s); siz.push(0.35 + rng() * 0.5); alp.push(0.35 + rng() * 0.35); owner.push(f.path); } });
      T.fpos = fpos; T.dustOwner = owner; T.dust = siz.length;
      return {pos, siz, alp};
    }

    // ------------------------------------------------------------ build + colour
    function build(relayout) {
      if (!T.g) return; clear();
      T.wrap.parentElement.querySelectorAll('[data-m]').forEach(b => b.classList.toggle('on', b.dataset.m === T.mode));
      T.wrap.parentElement.querySelectorAll('[data-l]').forEach(b => b.classList.toggle('on', b.dataset.l === T.level && T.mode === 'network'));
      T.wrap.parentElement.querySelector('.g3lvl').style.opacity = T.mode === 'network' ? 1 : 0.4;
      T.wrap.parentElement.querySelector('.g3calls').parentElement.style.display = T.mode === 'cloud' ? '' : 'none';
      const D = nodesFor(); T.nodes = D.nodes; T.links = D.links; T.groups = D.groups; T.dust = 0; T.sel = null; T.hov = -1; T.fitted = T.mode === 'cloud'; T.dustKey = null;
      const n = T.nodes.length; if (!n) { T.wrap.querySelector('.hud').textContent = T.mode === 'cloud' ? 'No functions or classes found to plot.' : 'Nothing to show for this level.'; Studio.drawStatus(); return; }
      let dust = null;
      if (T.mode === 'cloud') dust = layoutCloud(T.nodes, T.groups); else { layoutNetwork(T.nodes, T.links, T.groups); if (n > 1800) for (let i = 0; i < 60; i++) tick(); }
      // nodes
      const geo = new THREE.BufferGeometry(); T.pos = new Float32Array(n * 3); T.col = new Float32Array(n * 3); T.siz = new Float32Array(n); T.alp = new Float32Array(n);
      geo.setAttribute('position', new THREE.BufferAttribute(T.pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(T.col, 3)); geo.setAttribute('size', new THREE.BufferAttribute(T.siz, 1)); geo.setAttribute('alpha', new THREE.BufferAttribute(T.alp, 1));
      T.pts = new THREE.Points(geo, pointsMat(T.mode === 'cloud', T.mode !== 'cloud')); T.pts.frustumCulled = false; T.pts.renderOrder = 2; T.group.add(T.pts);
      // links
      const L = T.links.length, lg = new THREE.BufferGeometry(); T.lpos = new Float32Array(L * 6); const lcol = new Float32Array(L * 6);
      for (let i = 0; i < L; i++) { const w = T.mode === 'cloud' ? 0.25 : 0.32; lcol.set([w, w * 1.04, w * 1.1, w * 0.55, w * 1.6, w * 0.75], i * 6); }
      lg.setAttribute('position', new THREE.BufferAttribute(T.lpos, 3)); lg.setAttribute('color', new THREE.BufferAttribute(lcol, 3));
      const lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({vertexColors: true, transparent: true, opacity: L > 4000 ? 0.35 : 0.6, blending: THREE.AdditiveBlending, depthWrite: false}));
      lines.frustumCulled = false; T.group.add(lines); T.linkObj = lines;
      if (T.mode === 'cloud') { lines.visible = T.calls; T.callLines = lines; } else T.callLines = null;
      // dust + galaxy rings
      if (dust) {
        const dg = new THREE.BufferGeometry(), m = dust.siz.length; T.dpos = new Float32Array(dust.pos); T.dcol = new Float32Array(m * 3);
        dg.setAttribute('position', new THREE.BufferAttribute(T.dpos, 3)); dg.setAttribute('color', new THREE.BufferAttribute(T.dcol, 3)); dg.setAttribute('size', new THREE.BufferAttribute(new Float32Array(dust.siz), 1)); dg.setAttribute('alpha', new THREE.BufferAttribute(new Float32Array(dust.alp), 1));
        T.dustPts = new THREE.Points(dg, pointsMat(true, false)); T.dustPts.frustumCulled = false; T.group.add(T.dustPts);
        T.gcenters.slice(0, 24).forEach((c, i) => { const ring = new THREE.Mesh(new THREE.RingGeometry(c.r * 1.25, c.r * 1.25 + 0.35, 96), new THREE.MeshBasicMaterial({color: i % 2 ? 0x9fb3c8 : 0x3dff6a, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false}));
          ring.position.set(c.x, c.y, c.z); ring.rotation.x = Math.PI / 2; T.group.add(ring); });
      }
      const grid = new THREE.GridHelper(1200, 60, 0x10301a, 0x0b0b0b); grid.position.y = -220; grid.material.transparent = true; grid.material.opacity = 0.5; T.group.add(grid);
      recolor(); syncGeom(); legend(); fit(true);
      T.wrap.querySelector('.hud').innerHTML = T.mode === 'cloud' ? 'Bright points = functions/classes · dust = lines of code · rings = top folders · drag to orbit · right-drag to pan · wheel to zoom'
        : 'Drag to orbit · right-drag to pan · wheel to zoom · hover to light up links · click to inspect · double-click opens the code';
      labels(); Studio.drawStatus(); inspect();
      if (T.pending || focus) { T.focusPath(T.pending || focus); T.pending = null; focus = null; }
      if (!T.vis) { T.vis = true; animate(); }
    }
    function colorOf(nd) {
      const ch = T.changed && nd.file && T.changed.get(nd.file);
      switch (T.color) {
        case 'complexity': { const t = Math.min(1, (nd.cx || 0) / (nd.type === 'file' ? 60 : 14)); return t < 0.5 ? C3('#46525e').lerp(C3('#f2f7ff'), t * 2) : C3('#f2f7ff').lerp(C3('#3dff6a'), (t - 0.5) * 2); }
        case 'layer': { const t = Math.min(1, (nd.layer || 0) / 6); return C3('#3dff6a').lerp(C3('#46525e'), t); }
        case 'lang': return C3(LANGC[nd.lang] || '#7d8a99');
        case 'changes': return ch ? C3(ch === 'deleted' ? '#ff5a67' : '#3dff6a') : C3('#2c333b');
        default: return C3(PAL[nd.gi % PAL.length]);
      }
    }
    function recolor() {
      if (!T.nodes) return; const f = T.filter, sel = T.sel, nb = new Set();
      if (sel !== null) { nb.add(sel); T.links.forEach(([a, b]) => { if (a === sel) nb.add(b); if (b === sel) nb.add(a); }); }
      T.nodes.forEach((nd, i) => { let c = colorOf(nd), al = 1, sz = nd.r * (T.mode === 'cloud' ? 2.2 : 2.5);
        if (nd.err) c = C3('#ff5a67');
        const hit = !f || nd.key.toLowerCase().includes(f);
        if (sel !== null && !nb.has(i)) { c.multiplyScalar(0.18); al = 0.35; }
        if (!hit) { c.multiplyScalar(0.12); al = 0.25; } else if (f) sz *= 1.6;
        if (i === sel) { c = C3('#ffffff'); sz *= 1.5; } else if (sel !== null && nb.has(i)) { c = C3('#3dff6a'); }
        if (i === T.hov) sz *= 1.35;
        if (T.changed && nd.file && T.changed.get(nd.file) && T.color !== 'changes' && sel === null && !f) sz *= 1.15;
        T.col.set([c.r, c.g, c.b], i * 3); T.siz[i] = sz; T.alp[i] = al; });
      const geo = T.pts.geometry; geo.attributes.color.needsUpdate = true; geo.attributes.size.needsUpdate = true; geo.attributes.alpha.needsUpdate = true;
      const dk = `${T.color}|${f}|${sel}`;
      if (T.dustPts && T.dustKey !== dk) { T.dustKey = dk; const fi = {}; T.nodes.forEach(nd => { if (!(nd.file in fi)) fi[nd.file] = nd; });
        const tmp = {}; const selFile = sel !== null ? T.nodes[sel].file : null;
        T.dustOwner.forEach((p, i) => { let c = tmp[p]; if (!c) { const nd = fi[p] || {gi: T.groups.indexOf(topOf(p)), file: p, cx: 0, layer: (T.fpos[p] || {}).f?.layer, lang: (T.fpos[p] || {}).f?.lang, type: 'file'};
            c = tmp[p] = colorOf(nd).multiplyScalar(0.55); if (f && !p.toLowerCase().includes(f)) c.multiplyScalar(0.15); if (selFile && p !== selFile) c.multiplyScalar(0.25); }
          T.dcol[i * 3] = c.r; T.dcol[i * 3 + 1] = c.g; T.dcol[i * 3 + 2] = c.b; });
        T.dustPts.geometry.attributes.color.needsUpdate = true; }
      highlightLinks();
    }
    function highlightLinks() {
      if (T.hl) { T.group.remove(T.hl); T.hl.geometry.dispose(); T.hl = null; }
      const s = T.sel !== null ? T.sel : T.hov >= 0 ? T.hov : null; if (s === null) { if (T.linkObj) T.linkObj.material.opacity = T.links.length > 4000 ? 0.35 : 0.6; return; }
      const v = [], c = []; T.links.forEach(([a, b]) => { if (a !== s && b !== s) return; const p = T.nodes[a], q = T.nodes[b]; v.push(p.x, p.y, p.z, q.x, q.y, q.z);
        const out = a === s; c.push(...(out ? [1, 1, 1, 0.24, 1, 0.42] : [0.24, 1, 0.42, 1, 1, 1])); });
      if (T.linkObj) T.linkObj.material.opacity = 0.12;
      if (!v.length) return; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
      T.hl = new THREE.LineSegments(g, new THREE.LineBasicMaterial({vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false})); T.hl.frustumCulled = false; T.group.add(T.hl);
    }
    function syncGeom() {
      const n = T.nodes.length; for (let i = 0; i < n; i++) { const p = T.nodes[i]; T.pos[i * 3] = p.x; T.pos[i * 3 + 1] = p.y; T.pos[i * 3 + 2] = p.z; }
      T.pts.geometry.attributes.position.needsUpdate = true;
      T.links.forEach(([a, b], i) => { const p = T.nodes[a], q = T.nodes[b]; T.lpos.set([p.x, p.y, p.z, q.x, q.y, q.z], i * 6); });
      T.linkObj.geometry.attributes.position.needsUpdate = true;
    }
    function legend() {
      const lg = T.wrap.querySelector('.legend'); let html = '';
      if (T.color === 'folder') html = `<div class="label">Top folder</div>` + T.groups.slice(0, 10).map((g, i) => `<div><i style="background:${PAL[i % PAL.length]}"></i>${esc(g)}</div>`).join('') + (T.groups.length > 10 ? `<div class="dim">+${T.groups.length - 10} more</div>` : '');
      else if (T.color === 'complexity') html = `<div class="label">Complexity</div><div><i style="background:#46525e"></i>simple</div><div><i style="background:#f2f7ff"></i>medium</div><div><i style="background:#3dff6a"></i>complex: test and split first</div>`;
      else if (T.color === 'layer') html = `<div class="label">Dependency layer</div><div><i style="background:#3dff6a"></i>entry points</div><div><i style="background:#46525e"></i>deep (imported by many)</div>`;
      else if (T.color === 'lang') { const ls = Object.entries(T.g.stats.langs).sort((a, b) => b[1] - a[1]).slice(0, 8); html = `<div class="label">Language</div>` + ls.map(([l]) => `<div><i style="background:${LANGC[l] || '#7d8a99'}"></i>${esc(l)}</div>`).join(''); }
      else html = `<div class="label">Git changes</div><div><i style="background:#3dff6a"></i>changed since last commit (${T.changed ? T.changed.size : 0})</div><div><i style="background:#ff5a67"></i>deleted</div><div><i style="background:#2c333b"></i>unchanged</div>`;
      html += `<div class="dim" style="margin-top:5px">${T.mode === 'cloud' ? 'point size = function length' : `size = lines · ${T.level === 'functions' ? 'links = calls' : 'links = imports'}`}<br>white→green link = direction</div>`;
      lg.innerHTML = html;
    }
    function labels() {
      const box = T.wrap.querySelector('.g3labels'); let items;
      if (T.mode === 'cloud') items = (T.gcenters || []).slice(0, 16).map(c => ({x: c.x, y: c.y + c.r * 1.35, z: c.z, t: `${c.k} · ${c.files} files`, cls: 'grp'}));
      else items = T.nodes.map((n, i) => ({n, i})).sort((a, b) => (b.n.ins + b.n.outs + b.n.loc / 80) - (a.n.ins + a.n.outs + a.n.loc / 80)).slice(0, 22).map(({n, i}) => ({i, t: n.label, cls: ''}));
      T.lab = items; box.innerHTML = items.map((x, k) => `<div class="g3l ${x.cls}" data-k="${k}">${esc(x.t)}</div>`).join('');
    }
    function placeLabels() {
      if (!T.lab) return; const box = T.wrap.querySelector('.g3labels'), w = T.W, h = T.H, v = new THREE.Vector3(), els = box.children;
      const placed = [];  // greedy: most important labels first, skip any that would overlap one already placed
      T.lab.forEach((x, k) => { const el = els[k]; if (!el) return; const p = x.i !== undefined ? T.nodes[x.i] : x; v.set(p.x, p.y, p.z).applyMatrix4(T.group.matrixWorld).project(T.cam);
        let vis = v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05 && (T.sel === null || x.i === T.sel || x.i === undefined);
        const lx = (v.x + 1) / 2 * w + 8, ly = (1 - v.y) / 2 * h - 8, lw = Math.min(220, x.t.length * 6.6 + 4), lh = 13;
        if (vis && x.i !== T.sel && x.i !== T.hov && placed.some(b => lx < b[0] + b[2] && lx + lw > b[0] && ly < b[1] + b[3] && ly + lh > b[1])) vis = false;
        if (vis) placed.push([lx, ly, lw, lh]);
        el.style.display = vis ? '' : 'none'; if (vis) el.style.transform = `translate(${lx}px, ${ly}px)`; });
    }

    // ------------------------------------------------------------ camera + loop
    function fit(instant) {
      if (!T.nodes || !T.nodes.length) return; let mx = 0, c = [0, 0, 0]; T.nodes.forEach(n => { c[0] += n.x; c[1] += n.y; c[2] += n.z; }); c = c.map(v => v / T.nodes.length);
      const ds = T.nodes.map(n => Math.hypot(n.x - c[0], n.y - c[1], n.z - c[2])).sort((a, b) => a - b); mx = ds[Math.floor(ds.length * 0.9)] || ds[ds.length - 1] || 30;
      const r = Math.max(40, mx * (T.mode === 'cloud' ? 1.9 : 1.75) / Math.min(1, T.cam.aspect || 1)); if (instant) { T.orbit.target.set(...c); T.orbit.r = r; } else tween(new THREE.Vector3(...c), r);
    }
    function tween(to, r1) { const from = T.orbit.target.clone(), r0 = T.orbit.r; let t = 0; const step = () => { t += 0.05; const e = 1 - Math.pow(1 - Math.min(1, t), 3); T.orbit.target.lerpVectors(from, to, e); T.orbit.r = r0 + (r1 - r0) * e; if (t < 1) requestAnimationFrame(step); }; step(); }
    function fly(i) { const p = T.nodes[i]; tween(new THREE.Vector3(p.x, p.y, p.z), Math.min(T.orbit.r, T.mode === 'cloud' ? 70 : 110)); }
    function camUpdate() { const o = T.orbit; if (T.rotate && !T.drag) o.theta += 0.0016; o.theta += o.vt; o.phi = Math.max(0.08, Math.min(3.06, o.phi + o.vp)); o.vt *= 0.9; o.vp *= 0.9;
      T.cam.position.set(o.target.x + o.r * Math.sin(o.phi) * Math.sin(o.theta), o.target.y + o.r * Math.cos(o.phi), o.target.z + o.r * Math.sin(o.phi) * Math.cos(o.theta)); T.cam.lookAt(o.target); }
    function resize() { if (!T.R || T.dead) return; const hd = T.wrap.parentElement.querySelector('.vhead'); if (hd && hd.offsetHeight) T.wrap.style.top = hd.offsetHeight + 'px'; const r = T.wrap.getBoundingClientRect(); if (!r.width) return; T.W = r.width; T.H = r.height; T.R.setSize(r.width, r.height); T.cam.aspect = r.width / r.height; T.cam.updateProjectionMatrix();
      const sc = r.height * Math.min(2, devicePixelRatio || 1) * 0.5; [T.pts, T.dustPts].forEach(p => { if (p) p.material.uniforms.uScale.value = sc; }); }
    function animate() {
      if (!T.vis || T.dead) return;
      if (T.mode === 'network' && T.nodes && T.alpha > 0.015) { const it = T.nodes.length > 1500 ? 1 : T.nodes.length > 500 ? 2 : 3; for (let i = 0; i < it; i++) tick(); syncGeom(); if (T.sel !== null || T.hov >= 0) highlightLinks(); if (!T.fitted && T.alpha < 0.25) { T.fitted = true; fit(); } }
      camUpdate(); if (!T.sc || T.sc !== T.H) { T.sc = T.H; resize(); }
      T.R.render(T.scene, T.cam); placeLabels(); requestAnimationFrame(animate);
    }
    function pick(e) {
      if (!T.nodes) return -1; const r = T.R.domElement.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top, v = new THREE.Vector3(); let best = -1, bd = 1e9;
      for (let i = 0; i < T.nodes.length; i++) { const p = T.nodes[i]; v.set(p.x, p.y, p.z).project(T.cam); if (v.z > 1) continue; const sx = (v.x + 1) / 2 * r.width, sy = (1 - v.y) / 2 * r.height;
        const d = Math.hypot(sx - mx, sy - my), rad = Math.max(6, T.siz[i] * 400 / Math.max(1, T.cam.position.distanceTo(new THREE.Vector3(p.x, p.y, p.z))) * 0.5); if (d < rad && d < bd) { bd = d; best = i; } }
      return best;
    }
    function tip(i, e) { const el = T.wrap.querySelector('.g3tip'); if (i < 0) { el.hidden = true; return; } const n = T.nodes[i], ch = T.changed && n.file && T.changed.get(n.file);
      el.innerHTML = `<b>${esc(n.label)}</b><div class="dim">${esc(n.file || n.key)}${n.line ? ':' + n.line : ''}</div><div>${n.loc} lines${n.cx ? ' · complexity ' + n.cx : ''} · ${n.outs} out, ${n.ins} in${ch ? ` · <span class="g">${esc(ch)}</span>` : ''}</div>`;
      const r = T.wrap.getBoundingClientRect(); el.hidden = false; el.style.left = Math.min(r.width - 260, e.clientX - r.left + 14) + 'px'; el.style.top = (e.clientY - r.top + 14) + 'px'; }
    function select(i) { T.sel = i >= 0 ? i : null; recolor(); inspect(); }
    function bind() {
      const el = T.R.domElement; let drag = null, moved = false, lastMove = 0;
      el.addEventListener('contextmenu', e => e.preventDefault());
      el.addEventListener('mousedown', e => { drag = T.drag = {x: e.clientX, y: e.clientY, b: e.button, shift: e.shiftKey, o: {theta: T.orbit.theta, phi: T.orbit.phi, target: T.orbit.target.clone()}}; moved = false; });
      addEventListener('mousemove', e => {
        if (T.dead || !el.isConnected) return;
        if (drag) { const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
          if (drag.b === 2 || drag.shift) { const s = T.orbit.r * 0.0016, right = new THREE.Vector3().subVectors(T.cam.position, T.orbit.target).cross(T.cam.up).normalize(), up = T.cam.up.clone();
            T.orbit.target.copy(drag.o.target).add(right.multiplyScalar(dx * s)).add(up.multiplyScalar(dy * s)); }
          else { T.orbit.theta = drag.o.theta - dx * 0.006; T.orbit.phi = Math.max(0.08, Math.min(3.06, drag.o.phi - dy * 0.006)); }
          return; }
        if (e.target !== el || Date.now() - lastMove < 40) return; lastMove = Date.now();
        const i = pick(e); if (i !== T.hov) { T.hov = i; el.style.cursor = i >= 0 ? 'pointer' : 'grab'; recolor(); } tip(i, e);
      });
      addEventListener('mouseup', e => { if (drag && !moved && e.target === el) select(pick(e)); drag = T.drag = null; });
      el.addEventListener('mouseleave', () => { T.wrap.querySelector('.g3tip').hidden = true; });
      el.addEventListener('dblclick', e => { const i = pick(e); if (i >= 0) openNode(T.nodes[i]); });
      el.addEventListener('wheel', e => { e.preventDefault(); T.orbit.r = Math.max(8, Math.min(4000, T.orbit.r * Math.exp(e.deltaY * 0.0011))); }, {passive: false});
    }
    function full(p) { return root.replace(/[\\/]$/, '') + '\\' + String(p).replace(/\//g, '\\'); }
    function openNode(n) { if (n.type === 'dir') { T.filter = n.key.toLowerCase(); T.wrap.parentElement.querySelector('.gfilter').value = n.key; recolor(); return; } Studio.openFile(full(n.file), n.line || null); }
    function inspect() {
      const box = T.wrap.querySelector('.inspector'); if (T.sel === null) { box.hidden = true; return; } box.hidden = false; const n = T.nodes[T.sel], d = n.data;
      const outs = T.links.filter(l => l[0] === T.sel).map(l => l[1]), ins = T.links.filter(l => l[1] === T.sel).map(l => l[0]);
      const lst = (arr, label) => `<div class="label">${label} (${arr.length})</div><div class="lst">${arr.slice(0, 60).map(i => `<div data-n="${i}">${esc(T.nodes[i].label)}</div>`).join('') || '<span class="dim">none</span>'}</div>`;
      const ch = T.changed && n.file && T.changed.get(n.file);
      box.innerHTML = `<h3>${esc(n.label)}</h3><div class="muted small" style="margin-bottom:6px">${esc(n.file || n.key)}${n.line ? ' : ' + n.line : ''}</div>
        <div class="kv" style="margin-bottom:8px"><span>Lines</span><span>${n.loc}</span>${n.cx ? `<span data-tip="cx">Complexity</span><span>${n.cx}</span>` : ''}${n.type !== 'dir' ? `<span data-tip="layer">Layer</span><span>${n.layer}</span>` : ''}${n.lang ? `<span>Language</span><span>${esc(n.lang)}</span>` : ''}
          ${ch ? `<span>Git</span><span class="g">${esc(ch)}</span>` : ''}${n.err ? `<span>Problem</span><span class="r">${esc(n.err)}</span>` : ''}</div>
        <div class="row" style="margin-bottom:8px">${n.type !== 'dir' ? '<button class="btn pri sm" data-i="open">Open</button>' : ''}<button class="btn sm" data-i="ai">Ask AI</button>${n.file ? '<button class="btn sm" data-i="city">City</button>' : ''}${ch ? '<button class="btn sm" data-i="diff">Diff</button>' : ''}</div>
        ${lst(outs, T.mode === 'cloud' || T.level === 'functions' ? 'Calls' : 'Imports')}${lst(ins, T.mode === 'cloud' || T.level === 'functions' ? 'Called by' : 'Imported by')}`;
      box.onclick = e => { const b = e.target.closest('[data-i]'); if (b) { const a = b.dataset.i;
          if (a === 'open') openNode(n); if (a === 'city') Studio.runCmd('city', root, n.file); if (a === 'diff' && Studio.gitDiff) Studio.gitDiff(root, n.file);
          if (a === 'ai') { if (n.file) Studio.chatAttach(full(n.file)); Studio.chatAsk(n.type === 'symbol' ? `Explain what ${d.qual} in ${n.file} does, who calls it and what could break if I change it.` : n.type === 'dir' ? `Explain the role of the folder ${n.key} in this project.` : `Explain the role of ${n.file} in this project: what it does, what depends on it, and the risks of changing it.`, {arch: root}); } }
        const x = e.target.closest('[data-n]'); if (x) { const i = +x.dataset.n; select(i); fly(i); } };
    }
    openTab(T);
  }
  cmd('graph', 'Open Node Graph (3D + point cloud)', (root, focus) => open3d(typeof root === 'string' ? root : null, focus), 'Ctrl+Shift+G', 'View');
  Studio.open3d = open3d;
})();
