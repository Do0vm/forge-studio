/* 3D architecture view (three.js r128). City: folders are districts, files are towers (height = lines, colour = language).
   Layers: files stacked by dependency depth (entry points on top). Import arcs, orbit controls, hover, select, jump-to-code. */
(function () {
  'use strict';
  const {ST, esc, toast, cmd, openTab, base, rootOf, graphFor} = Studio;
  const LANGC = {python: 0xffffff, javascript: 0xc4c4c4, typescript: 0x8c8c8c, html: 0xe4e4e4, css: 0x6a6a6a, json: 0xa8a8a8, markdown: 0xd2d2d2, lua: 0x7a7a7a, csharp: 0xffffff, cpp: 0xc4c4c4, c: 0x8c8c8c, rust: 0xe4e4e4, go: 0x6a6a6a, java: 0xa8a8a8, shell: 0xd2d2d2, powershell: 0x7a7a7a, batch: 0xffffff, yaml: 0xc4c4c4, toml: 0x8c8c8c, sql: 0xe4e4e4, text: 0x6a6a6a};
  const hex = n => '#' + n.toString(16).padStart(6, '0');

  function label(text, color, size) {
    const c = document.createElement('canvas'), x = c.getContext('2d'), fs = 44; x.font = `600 ${fs}px Segoe UI`; const w = Math.ceil(x.measureText(text).width) + 24;
    c.width = w; c.height = fs + 20; x.font = `600 ${fs}px Segoe UI`; x.fillStyle = 'rgba(18,18,21,.75)'; x.fillRect(0, 0, w, c.height); x.fillStyle = color || '#ffffff'; x.textBaseline = 'middle'; x.fillText(text, 12, c.height / 2 + 2);
    const t = new THREE.CanvasTexture(c); t.minFilter = THREE.LinearFilter; const s = new THREE.Sprite(new THREE.SpriteMaterial({map: t, depthTest: false, transparent: true}));
    s.scale.set(w / c.height * (size || 1), size || 1, 1); s.renderOrder = 10; return s;
  }

  function openCity(root, focusPath) {
    root = root || (Studio.activeTab() && Studio.activeTab().path && rootOf(Studio.activeTab().path)) || ST.roots[0];
    if (!root) { toast('Open a folder first', 'err'); return Studio.openFolder(); }
    if (!window.THREE) return toast('3D engine failed to load', 'err');
    const id = 'city:' + root.toLowerCase();
    const ex = ST.tabs.find(t => t.id === id); if (ex) { Studio.activate(id); if (focusPath) ex.select(focusPath); return; }
    const T = {id, title: '3D · ' + base(root), icon: '◈', lang: 'css', mode: 'city', arcs: true, crumbs: () => [base(root), '3D architecture', T.mode === 'city' ? 'City' : 'Layers'],
      mount(el) {
        el.innerHTML = `<div class="vhead"><span class="barline">3D ARCHITECTURE</span><span class="ttl">${esc(base(root))}</span>
          <span class="seg" data-tip="city"><button data-m="city">City</button><button data-m="layers">Layers</button></span>
          <label class="small muted" style="display:flex;gap:5px;align-items:center" data-tipt="Curves from a file to the files it imports"><input type="checkbox" class="carcs" checked> Import arcs</label>
          <span class="sp"></span><span class="stats small muted"></span><button class="btn sm" data-c="reset">Reset view</button><button class="btn sm" data-c="refresh" data-tipt="Re-read the code">⟳</button></div>
          <div class="canvaswrap"><div class="legend"></div><div class="inspector" hidden></div><div class="hud">Drag to orbit · right-drag to pan · wheel to zoom · click a tower · double-click opens the file</div></div>`;
        T.wrap = el.querySelector('.canvaswrap');
        el.querySelector('.seg').onclick = e => { const b = e.target.closest('[data-m]'); if (b) { T.mode = b.dataset.m; build(); } };
        el.querySelector('.carcs').onchange = e => { T.arcs = e.target.checked; if (T.arcLines) T.arcLines.visible = T.arcs; };
        el.querySelector('.vhead').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (!b) return; if (b.dataset.c === 'reset') resetCam(); if (b.dataset.c === 'refresh') load(true); });
        init(); load();
      },
      onShow() { T.vis = true; resize(); animate(); }, onHide() { T.vis = false; },
      onClose() { T.vis = false; T.dead = true; removeEventListener('resize', resize); if (T.renderer) { T.renderer.dispose(); T.renderer.forceContextLoss(); } },
      select(path) { const i = T.files ? T.files.findIndex(f => f.path === path) : -1; if (i >= 0) { selectIdx(i); flyTo(i); } else T.pendingSel = path; }};
    T.statusRight = () => T.files ? `<span class="si">${T.files.length} towers · ${T.edgeCount || 0} arcs</span>` : '';

    function init() {
      const R = T.renderer = new THREE.WebGLRenderer({antialias: true, alpha: false}); R.setPixelRatio(Math.min(2, devicePixelRatio || 1)); R.setClearColor(0x000000);
      T.wrap.prepend(R.domElement);
      const S = T.scene = new THREE.Scene(); S.fog = new THREE.Fog(0x000000, 120, 420);
      T.cam = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
      S.add(new THREE.HemisphereLight(0xcfe8ff, 0x202028, 0.75)); const d = new THREE.DirectionalLight(0xffffff, 0.85); d.position.set(60, 120, 40); S.add(d); const d2 = new THREE.DirectionalLight(0xffffff, 0.25); d2.position.set(-80, 40, -60); S.add(d2);
      T.orbit = {theta: 0.8, phi: 0.95, r: 90, target: new THREE.Vector3()};
      T.ray = new THREE.Raycaster(); T.mouse = new THREE.Vector2();
      bind(); addEventListener('resize', resize);
    }
    async function load(force) { try { T.g = await graphFor(root, force); } catch (e) { T.wrap.querySelector('.hud').textContent = e.message; return; } build(); }
    function clearScene() { if (T.group) { T.scene.remove(T.group); T.group.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) { (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { if (m.map) m.map.dispose(); m.dispose(); }); } }); } T.group = new THREE.Group(); T.scene.add(T.group); }
    function build() {
      T.wrap.parentElement.querySelectorAll('.seg button').forEach(b => b.classList.toggle('on', b.dataset.m === T.mode));
      clearScene(); const g = T.g; const files = T.files = g.files.filter(f => f.loc > 0).sort((a, b) => a.path.localeCompare(b.path));
      const idx = {}; files.forEach((f, i) => idx[f.path] = i); T.idx = idx;
      const pos = new Array(files.length), H = f => 0.4 + Math.min(30, Math.sqrt(f.loc) * 0.42);
      const SZ = 1.6, GAP = 0.7;
      if (T.mode === 'city') {
        const by = {}; files.forEach((f, i) => { const k = f.path.includes('/') ? f.path.split('/')[0] : '(root)'; (by[k] = by[k] || []).push(i); });
        // pack districts (largest first) into rows
        const ds = Object.entries(by).map(([k, ids]) => { const cols = Math.ceil(Math.sqrt(ids.length)); const rows = Math.ceil(ids.length / cols); return {k, ids, cols, rows, w: cols * (SZ + GAP) + GAP * 2, d: rows * (SZ + GAP) + GAP * 2}; }).sort((a, b) => b.ids.length - a.ids.length);
        const total = ds.reduce((s, d) => s + d.w * d.d, 0), rowW = Math.max(30, Math.sqrt(total) * 1.35); let x = 0, z = 0, rowH = 0;
        ds.forEach(d => { if (x + d.w > rowW && x > 0) { x = 0; z += rowH + 4; rowH = 0; } d.x = x; d.z = z; x += d.w + 4; rowH = Math.max(rowH, d.d); });
        const W = Math.max(...ds.map(d => d.x + d.w)), D = z + rowH; const ox = -W / 2, oz = -D / 2;
        ds.forEach((d, di) => {
          const plat = new THREE.Mesh(new THREE.BoxGeometry(d.w, 0.4, d.d), new THREE.MeshStandardMaterial({color: 0x0c0c0c, roughness: 0.9})); plat.position.set(ox + d.x + d.w / 2, -0.2, oz + d.z + d.d / 2); T.group.add(plat);
          const edge = new THREE.LineSegments(new THREE.EdgesGeometry(plat.geometry), new THREE.LineBasicMaterial({color: di % 2 ? 0xffffff : 0x3dff6a, transparent: true, opacity: 0.55})); edge.position.copy(plat.position); T.group.add(edge);
          const lb = label(d.k + '  ' + d.ids.length, di % 2 ? '#ffffff' : '#3dff6a', 1.6); lb.position.set(ox + d.x + 0.3 + lb.scale.x / 2, 1.2, oz + d.z - 0.6); T.group.add(lb);
          d.ids.sort((a, b) => files[b].loc - files[a].loc).forEach((fi, j) => { const c = j % d.cols, r = Math.floor(j / d.cols); pos[fi] = new THREE.Vector3(ox + d.x + GAP * 1.5 + c * (SZ + GAP) + SZ / 2, 0, oz + d.z + GAP * 1.5 + r * (SZ + GAP) + SZ / 2); });
        });
        T.span = Math.max(W, D);
      } else {
        const by = {}; files.forEach((f, i) => (by[f.layer] = by[f.layer] || []).push(i)); const layers = Object.keys(by).map(Number).sort((a, b) => a - b); const maxL = Math.max(...layers);
        let span = 0;
        layers.forEach(L => { const ids = by[L].sort((a, b) => files[a].path.localeCompare(files[b].path)); const cols = Math.ceil(Math.sqrt(ids.length * 2)); const rows = Math.ceil(ids.length / cols);
          const w = cols * (SZ + GAP), d = rows * (SZ + GAP), y = (maxL - L) * 9; span = Math.max(span, w, d);
          const plane = new THREE.Mesh(new THREE.BoxGeometry(w + 4, 0.25, d + 4), new THREE.MeshStandardMaterial({color: 0x0a0a0a, roughness: 0.9, transparent: true, opacity: 0.85})); plane.position.set(0, y - 0.15, 0); T.group.add(plane);
          const edge = new THREE.LineSegments(new THREE.EdgesGeometry(plane.geometry), new THREE.LineBasicMaterial({color: L === 0 ? 0x3dff6a : 0xffffff, transparent: true, opacity: 0.5})); edge.position.copy(plane.position); T.group.add(edge);
          const lb = label(L === 0 ? 'LAYER 0 · entry points' : 'LAYER ' + L, L === 0 ? '#3dff6a' : '#ffffff', 1.5); lb.position.set(-w / 2 - 2 + lb.scale.x / 2, y + 1.4, -d / 2 - 2.6); T.group.add(lb);
          ids.forEach((fi, j) => { const c = j % cols, r = Math.floor(j / cols); pos[fi] = new THREE.Vector3(-w / 2 + c * (SZ + GAP) + SZ / 2, y, -d / 2 + r * (SZ + GAP) + SZ / 2); });
        });
        T.span = Math.max(span, (maxL + 1) * 9);
      }
      T.pos = pos;
      // towers: one instanced mesh
      const geo = new THREE.BoxGeometry(SZ, 1, SZ); geo.translate(0, 0.5, 0);
      const mat = new THREE.MeshStandardMaterial({roughness: 0.45, metalness: 0.15, emissive: 0x000000});
      const M = T.towers = new THREE.InstancedMesh(geo, mat, files.length); const m4 = new THREE.Matrix4(), col = new THREE.Color();
      T.baseColor = files.map(f => f.error ? 0xff5a67 : (LANGC[f.lang] || 0x8a8a96));
      files.forEach((f, i) => { const h = T.mode === 'layers' ? Math.min(6, H(f) * 0.45) : H(f); m4.makeScale(1, h, 1); m4.setPosition(pos[i]); M.setMatrixAt(i, m4); M.setColorAt(i, col.setHex(T.baseColor[i]).multiplyScalar(0.85)); f._h = h; });
      M.instanceMatrix.needsUpdate = true; if (M.instanceColor) M.instanceColor.needsUpdate = true; T.group.add(M);
      // git changes: a green beacon above every changed file (same data as Source Control)
      const grp = T.group; Studio.api('/api/git/changed?root=' + encodeURIComponent(root)).then(r => { const ch = new Map((r.files || []).map(x => [x.path, x.status])); if (!ch.size || T.group !== grp) return;
        const v = []; files.forEach((f, i) => { if (!ch.has(f.path)) return; const p = pos[i], h = f._h; v.push(p.x, p.y + h + 0.3, p.z, p.x, p.y + h + 4.5, p.z); });
        if (!v.length) return; const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
        grp.add(new THREE.LineSegments(bg, new THREE.LineBasicMaterial({color: 0x3dff6a, transparent: true, opacity: 0.95})));
        const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(v.filter((_, k) => k % 6 >= 3), 3));
        grp.add(new THREE.Points(pg, new THREE.PointsMaterial({color: 0x3dff6a, size: 1.1, sizeAttenuation: true})));
        const hud = T.wrap && T.wrap.querySelector('.hud'); if (hud && !hud.querySelector('.gch')) hud.insertAdjacentHTML('beforeend', `<div class="gch" style="color:#3dff6a">▲ ${v.length / 6} changed since last commit (git)</div>`);
      }).catch(() => {});
      if (!files.length) T.wrap.querySelector('.hud').textContent = 'NO CODE FILES FOUND IN THIS FOLDER';
      // import arcs
      const verts = [], cols = []; let n = 0; const ca = new THREE.Color(0xffffff), cb = new THREE.Color(0x3dff6a);
      for (const [a, b] of g.imports) { const i = idx[a], j = idx[b]; if (i === undefined || j === undefined) continue; n++;
        const p = pos[i].clone().setY(pos[i].y + files[i]._h), q = pos[j].clone().setY(pos[j].y + files[j]._h); const mid = p.clone().add(q).multiplyScalar(0.5); mid.y += 3 + p.distanceTo(q) * 0.35;
        const curve = new THREE.QuadraticBezierCurve3(p, mid, q); const pts = curve.getPoints(14);
        for (let k = 0; k < pts.length - 1; k++) { verts.push(pts[k].x, pts[k].y, pts[k].z, pts[k + 1].x, pts[k + 1].y, pts[k + 1].z); const t0 = k / 14, t1 = (k + 1) / 14; const c0 = ca.clone().lerp(cb, t0), c1 = ca.clone().lerp(cb, t1); cols.push(c0.r, c0.g, c0.b, c1.r, c1.g, c1.b); } }
      T.edgeCount = n;
      const ag = new THREE.BufferGeometry(); ag.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3)); ag.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
      T.arcLines = new THREE.LineSegments(ag, new THREE.LineBasicMaterial({vertexColors: true, transparent: true, opacity: n > 1500 ? 0.12 : 0.32, depthWrite: false})); T.arcLines.visible = T.arcs; T.group.add(T.arcLines);
      T.hiLines = null;
      const grid = new THREE.GridHelper(Math.ceil(T.span * 2.2 / 10) * 10, Math.ceil(T.span * 2.2 / 10), 0x1e1e1e, 0x101010); grid.position.y = T.mode === 'city' ? -0.45 : -2; T.group.add(grid);
      const s = g.stats; T.wrap.parentElement.querySelector('.stats').innerHTML = `<b>${files.length}</b> files · <b>${s.loc.toLocaleString()}</b> lines · <b>${n}</b> import arcs`;
      const langs = Object.entries(s.langs).sort((a, b) => b[1] - a[1]).slice(0, 9);
      T.wrap.querySelector('.legend').innerHTML = `<div class="label" style="margin-bottom:4px">Language (lines)</div>` + langs.map(([l, c]) => `<div><i style="background:${hex(LANGC[l] || 0x8a8a96)}"></i>${esc(l)} <span class="dim">${c.toLocaleString()}</span></div>`).join('')
        + `<div class="dim" style="margin-top:4px">${T.mode === 'city' ? 'Tower height = lines of code · districts = top folders' : 'Planes = layers (0 = entry points); arcs point to imported files'}</div><div><i style="background:#ff5a67"></i>syntax error</div>`;
      T.sel = -1; resetCam(); Studio.drawStatus(); inspect();
      if (T.pendingSel || focusPath) { T.select(T.pendingSel || focusPath); T.pendingSel = null; focusPath = null; }
      if (!T.vis) { T.vis = true; animate(); }
    }
    function resetCam() { T.orbit.r = Math.max(40, T.span * 1.25); T.orbit.theta = 0.75; T.orbit.phi = T.mode === 'city' ? 0.95 : 1.15; T.orbit.target.set(0, T.mode === 'city' ? 0 : T.span * 0.3, 0); }
    function camUpdate() { const o = T.orbit; T.cam.position.set(o.target.x + o.r * Math.sin(o.phi) * Math.sin(o.theta), o.target.y + o.r * Math.cos(o.phi), o.target.z + o.r * Math.sin(o.phi) * Math.cos(o.theta)); T.cam.lookAt(o.target); }
    function resize() { if (!T.renderer || T.dead) return; const r = T.wrap.getBoundingClientRect(); if (!r.width) return; T.renderer.setSize(r.width, r.height); T.cam.aspect = r.width / r.height; T.cam.updateProjectionMatrix(); }
    function animate() { if (!T.vis || T.dead) return; camUpdate(); T.renderer.render(T.scene, T.cam); requestAnimationFrame(animate); }
    function pick(e) { const r = T.renderer.domElement.getBoundingClientRect(); T.mouse.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1); T.ray.setFromCamera(T.mouse, T.cam); const h = T.ray.intersectObject(T.towers); return h.length ? h[0].instanceId : -1; }
    function paintSel() {
      const col = new THREE.Color(), M = T.towers, sel = T.sel, nb = new Set(), ins = new Set();
      if (sel >= 0) T.g.imports.forEach(([a, b]) => { if (T.idx[a] === sel && T.idx[b] !== undefined) nb.add(T.idx[b]); if (T.idx[b] === sel && T.idx[a] !== undefined) ins.add(T.idx[a]); });
      T.files.forEach((f, i) => { let c = col.setHex(T.baseColor[i]).multiplyScalar(0.85); if (sel >= 0) { if (i === sel) c = col.setHex(0xffffff); else if (nb.has(i)) c = col.setHex(0x3dff6a); else if (ins.has(i)) c = col.setHex(0xffffff); else c = col.setHex(T.baseColor[i]).multiplyScalar(0.22); } if (i === T.hov && i !== sel) c = col.setHex(T.baseColor[i]).multiplyScalar(1.25); M.setColorAt(i, c); });
      if (M.instanceColor) M.instanceColor.needsUpdate = true;
      if (T.hiLines) { T.group.remove(T.hiLines); T.hiLines.geometry.dispose(); T.hiLines = null; }
      T.arcLines.material.opacity = sel >= 0 ? 0.05 : (T.edgeCount > 1500 ? 0.12 : 0.32);
      if (sel >= 0) { const v = []; [...nb].map(j => [sel, j]).concat([...ins].map(j => [j, sel])).forEach(([i, j]) => { const p = T.pos[i].clone().setY(T.pos[i].y + T.files[i]._h), q = T.pos[j].clone().setY(T.pos[j].y + T.files[j]._h); const mid = p.clone().add(q).multiplyScalar(0.5); mid.y += 3 + p.distanceTo(q) * 0.35;
          const pts = new THREE.QuadraticBezierCurve3(p, mid, q).getPoints(20); for (let k = 0; k < pts.length - 1; k++) v.push(pts[k].x, pts[k].y, pts[k].z, pts[k + 1].x, pts[k + 1].y, pts[k + 1].z); });
        const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); T.hiLines = new THREE.LineSegments(gg, new THREE.LineBasicMaterial({color: 0x3dff6a, transparent: true, opacity: 0.95})); T.group.add(T.hiLines); }
    }
    function selectIdx(i) { T.sel = i; paintSel(); inspect(); }
    function flyTo(i) { const p = T.pos[i]; const from = T.orbit.target.clone(), to = new THREE.Vector3(p.x, p.y + T.files[i]._h / 2, p.z), r0 = T.orbit.r, r1 = Math.min(r0, 40); let t = 0;
      const step = () => { t += 0.06; const e = 1 - Math.pow(1 - Math.min(1, t), 3); T.orbit.target.lerpVectors(from, to, e); T.orbit.r = r0 + (r1 - r0) * e; if (t < 1) requestAnimationFrame(step); }; step(); }
    function inspect() {
      const box = T.wrap.querySelector('.inspector'); if (T.sel < 0) { box.hidden = true; return; } box.hidden = false; const f = T.files[T.sel];
      const outs = T.g.imports.filter(e => e[0] === f.path).map(e => e[1]), ins = T.g.imports.filter(e => e[1] === f.path).map(e => e[0]);
      const lst = (a, l, cls) => `<div class="label">${l} (${a.length})</div><div class="lst">${a.map(p => `<div data-p="${esc(p)}" class="${cls}">${esc(p)}</div>`).join('') || '<span class="dim">none</span>'}</div>`;
      box.innerHTML = `<h3>${esc(base(f.path))}</h3><div class="muted small" style="margin-bottom:6px">${esc(f.path)}</div>
        <div class="kv" style="margin-bottom:8px"><span>Lines</span><span>${f.loc}</span><span>Language</span><span style="color:${hex(LANGC[f.lang] || 0x8a8a96)}">${esc(f.lang)}</span><span data-tip="layer">Layer</span><span>${f.layer}</span><span>Functions/classes</span><span>${f.symbols}</span>${f.cx ? `<span data-tip="cx">Complexity</span><span>${f.cx}</span>` : ''}${f.error ? `<span>Problem</span><span class="r">${esc(f.error)}</span>` : ''}</div>
        <div class="row" style="margin-bottom:8px"><button class="btn pri sm" data-a="open">Open</button><button class="btn sm" data-a="graph">Graph</button><button class="btn sm" data-a="ai">Ask AI</button></div>
        ${lst(outs, 'Imports <span class="y">(yellow)</span>', 'y')}${lst(ins, 'Imported by <span class="c">(cyan)</span>', 'c')}`;
      box.onclick = e => { const b = e.target.closest('[data-a]'); const full = root.replace(/[\\/]$/, '') + '\\' + f.path.replace(/\//g, '\\');
        if (b) { if (b.dataset.a === 'open') Studio.openFile(full); if (b.dataset.a === 'graph') Studio.runCmd('graph', root, f.path); if (b.dataset.a === 'ai') { Studio.chatAttach(full); Studio.chatAsk(`Explain the role of ${f.path} in this project: what it does, what depends on it, and the risks of changing it.`, {arch: root}); } }
        const x = e.target.closest('[data-p]'); if (x) T.select(x.dataset.p); };
    }
    function bind() {
      const el = T.renderer.domElement; let drag = null, moved = false;
      el.addEventListener('contextmenu', e => e.preventDefault());
      el.addEventListener('mousedown', e => { drag = {x: e.clientX, y: e.clientY, b: e.button, shift: e.shiftKey, o: {...T.orbit, target: T.orbit.target.clone()}}; moved = false; });
      addEventListener('mousemove', e => {
        if (T.dead || !el.isConnected) return;
        if (drag) { const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
          if (drag.b === 2 || drag.shift) { const s = T.orbit.r * 0.0016; const right = new THREE.Vector3().subVectors(T.cam.position, T.orbit.target).cross(T.cam.up).normalize(); const fwd = new THREE.Vector3(Math.sin(T.orbit.theta), 0, Math.cos(T.orbit.theta));
            T.orbit.target.copy(drag.o.target).add(right.multiplyScalar(dx * s)).add(fwd.multiplyScalar(-dy * s)); }
          else { T.orbit.theta = drag.o.theta - dx * 0.006; T.orbit.phi = Math.max(0.12, Math.min(1.52, drag.o.phi - dy * 0.006)); }
          return; }
        if (e.target !== el) return; const i = pick(e); if (i !== T.hov) { T.hov = i; el.style.cursor = i >= 0 ? 'pointer' : 'grab'; paintSel(); const h = T.wrap.querySelector('.hud');
          h.innerHTML = i >= 0 ? `<span class="c">${esc(T.files[i].path)}</span> · ${T.files[i].loc} lines · layer ${T.files[i].layer}` : 'Drag to orbit · right-drag to pan · wheel to zoom · click a tower · double-click opens the file'; }
      });
      addEventListener('mouseup', e => { if (drag && !moved && e.target === el) { const i = pick(e); selectIdx(i); } drag = null; });
      el.addEventListener('dblclick', e => { const i = pick(e); if (i >= 0) Studio.openFile(root.replace(/[\\/]$/, '') + '\\' + T.files[i].path.replace(/\//g, '\\')); });
      el.addEventListener('wheel', e => { e.preventDefault(); T.orbit.r = Math.max(6, Math.min(800, T.orbit.r * Math.exp(e.deltaY * 0.001))); }, {passive: false});
    }
    openTab(T);
  }
  cmd('city', 'Open 3D Architecture', (root, focus) => openCity(typeof root === 'string' ? root : null, focus), 'Ctrl+Shift+3', 'View');
  Studio.openCity = openCity;
})();
