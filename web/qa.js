/* QA & DEBUG: a 3D readiness model of the project. One numbered pillar per discipline (cybersecurity, UI, system
   design, stability, testing, docs, dependencies, performance) filled to its score: green = ready, white = partial,
   red = needs work. The tops are joined into a readiness outline. Click a pillar to see what it needs; each finding
   jumps to its line or goes to the AI to fix. The faint agent terminal behind it shows the scan as it runs. */
(function () {
  'use strict';
  const {ST, esc, toast, cmd, openTab, base, rootOf, stream} = Studio;
  const GR = 0x3dff6a, WH = 0xffffff, RD = 0xff5a67, H = 24, BASEY = -13.5;
  const stateCol = s => s >= 80 ? GR : s >= 50 ? WH : RD, stateCss = s => s >= 80 ? '#3dff6a' : s >= 50 ? '#f2f2f2' : '#ff5a67';

  function sprite(text, color, h) {
    const c = document.createElement('canvas'), x = c.getContext('2d'), fs = 40; x.font = `500 ${fs}px Cascadia Mono, Consolas, monospace`;
    const w = Math.ceil(x.measureText(text).width) + 16; c.width = w; c.height = fs + 14; x.font = `500 ${fs}px Cascadia Mono, Consolas, monospace`;
    x.fillStyle = color || '#fff'; x.textBaseline = 'middle'; x.fillText(text, 8, c.height / 2 + 1);
    const t = new THREE.CanvasTexture(c); t.minFilter = THREE.LinearFilter;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({map: t, transparent: true, depthTest: false})); s.scale.set(w / c.height * (h || 1), h || 1, 1); s.renderOrder = 20; return s;
  }
  const line = (pts, color, op, dashed) => {
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    const m = dashed ? new THREE.LineDashedMaterial({color, dashSize: 0.5, gapSize: 0.45, transparent: true, opacity: op}) : new THREE.LineBasicMaterial({color, transparent: true, opacity: op});
    const l = new THREE.Line(g, m); if (dashed) l.computeLineDistances(); return l;
  };
  const dispose = o => o.traverse(x => { if (x.geometry) x.geometry.dispose(); if (x.material) { if (x.material.map) x.material.map.dispose(); x.material.dispose(); } });

  function openQA(root) {
    const at = Studio.activeTab();
    root = root || (at && at.path && rootOf(at.path)) || (at && at.root) || ST.roots[0];
    if (!root) { toast('Open a folder first: QA scans a workspace', 'err'); return Studio.openFolder(); }
    if (!window.THREE) return toast('3D engine failed to load', 'err');
    const id = 'qa:' + root.toLowerCase();
    if (ST.tabs.find(t => t.id === id)) return Studio.activate(id);
    const T = {id, root, title: 'QA · ' + base(root), icon: '⛨', sel: null, rep: null, scanning: false, filter: 'all',
      crumbs: () => [base(root), 'QA & debug', T.sel ? T.sel.toUpperCase() : 'all'],
      mount(el) {
        el.innerHTML = `<div class="qa"><div class="qa-stage"><div class="agentbg"></div>
            <div class="ai-bar"><span class="qa-top">FORGE STUDIO · QA / DEBUG · ${esc(base(root).toUpperCase())}</span><span class="qa-date"></span></div>
            <div class="ai-hud h-tl qa-tl"></div><div class="ai-hud h-tr qa-tr"></div><div class="ai-hud h-bl qa-bl"></div><div class="ai-mini"><i class="qa-prog"></i></div></div>
          <aside class="qa-side"><div class="qa-head"><div class="qa-big">--</div><div class="qa-sub small"><b>READINESS</b><br><span class="muted">scan to see what this project needs</span></div></div>
            <div class="row qa-acts"><button class="btn pri sm" data-q="scan">Scan</button><button class="btn sm" data-q="tests" data-tipt="Run the project's tests in the terminal">Run tests</button><button class="btn sm" data-q="copy" data-tipt="Copy the report as Markdown">Copy report</button></div>
            <div class="qa-cats"></div><div class="qa-fhead"></div><div class="qa-list"></div><p class="small dim qa-note"></p></aside></div>`;
        T.stage = el.querySelector('.qa-stage'); T.side = el.querySelector('.qa-side'); T.bg = el.querySelector('.agentbg');
        Studio.agent.mount(T.bg);
        T.side.addEventListener('click', onSide);
        init(); scan();
      },
      onShow() { T.vis = true; resize(); loop(); }, onHide() { T.vis = false; },
      onClose() { T.vis = false; T.dead = true; removeEventListener('resize', resize); if (T.r) { T.r.dispose(); T.r.forceContextLoss(); } }};
    T.statusRight = () => T.rep ? `<span class="si">readiness ${T.rep.overall}% · ${T.rep.total} findings</span>` : '';

    // ---------------------------------------------------------------- scene
    function init() {
      const r = T.r = new THREE.WebGLRenderer({antialias: true, alpha: true}); r.setPixelRatio(Math.min(2, devicePixelRatio || 1)); r.setClearColor(0x000000, 0);
      T.stage.insertBefore(r.domElement, T.bg.nextSibling);
      const S = T.scene = new THREE.Scene(); S.fog = new THREE.FogExp2(0x000000, 0.009);
      T.cam = new THREE.PerspectiveCamera(42, 1, 0.1, 1000); T.orbit = {th: 0.5, ph: 1.08, r: 92, auto: true};
      const n = 7000, pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * 150; pos[i * 3] = Math.cos(a) * d; pos[i * 3 + 1] = BASEY - 0.6 + Math.random() * 0.5; pos[i * 3 + 2] = Math.sin(a) * d;
        const v = 0.12 + Math.random() * 0.3 * (1 - d / 160); col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = v; }
      const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); gg.setAttribute('color', new THREE.BufferAttribute(col, 3));
      S.add(new THREE.Points(gg, new THREE.PointsMaterial({size: 0.5, vertexColors: true, transparent: true, opacity: 0.85})));
      // rings on the ground: 25 / 50 / 75 / 100 % radius guides
      for (const rr of [10, 18, 26, 34]) { const pts = []; for (let i = 0; i <= 120; i++) { const a = i / 120 * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a) * rr, BASEY, Math.sin(a) * rr)); } S.add(line(pts, WH, rr === 26 ? 0.35 : 0.12, rr !== 26)); }
      // scan sweep ring
      const sp = []; for (let i = 0; i <= 120; i++) { const a = i / 120 * Math.PI * 2; sp.push(new THREE.Vector3(Math.cos(a) * 36, 0, Math.sin(a) * 36)); }
      T.sweep = line(sp, GR, 0.7); T.sweep.visible = false; S.add(T.sweep);
      T.dyn = new THREE.Group(); S.add(T.dyn);
      T.ray = new THREE.Raycaster(); T.mouse = new THREE.Vector2();
      bind(); addEventListener('resize', resize); T.vis = true; resize(); loop();
    }
    function build(rep) {
      while (T.dyn.children.length) { const o = T.dyn.children.pop(); dispose(o); }
      T.pillars = []; T.marks = [];
      const cats = rep.categories, N = cats.length, R = 26;
      // core: overall readiness cylinder
      const core = new THREE.Group(); T.dyn.add(core); T.core = core;
      core.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.CylinderGeometry(4.2, 4.2, H, 24, 1, true)), new THREE.LineBasicMaterial({color: WH, transparent: true, opacity: 0.45})));
      core.position.y = BASEY + H / 2;
      T.coreFill = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 3.6, 1, 24), new THREE.MeshBasicMaterial({color: stateCol(rep.overall), transparent: true, opacity: 0.35}));
      T.coreFill.userData.target = H * rep.overall / 100; T.coreFill.scale.y = 0.001; T.dyn.add(T.coreFill);
      const cl = sprite(`READINESS ${rep.overall}%`, stateCss(rep.overall), 1.6); cl.position.set(0, BASEY + H + 3.4, 0); T.dyn.add(cl);
      const tops = [];
      cats.forEach((c, i) => {
        const a = i / N * Math.PI * 2 - Math.PI / 2, x = Math.cos(a) * R, z = Math.sin(a) * R, g = new THREE.Group(); g.position.set(x, 0, z); T.dyn.add(g);
        const frame = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(4.4, H, 4.4)), new THREE.LineBasicMaterial({color: 0x8a8a8a, transparent: true, opacity: 0.7}));
        frame.position.y = BASEY + H / 2; g.add(frame);
        for (const q of [0.25, 0.5, 0.75]) { const y = BASEY + H * q; g.add(line([new THREE.Vector3(-2.2, y, 2.2), new THREE.Vector3(-1.2, y, 2.2)], WH, 0.5)); }
        const col = stateCol(c.score);
        const fill = new THREE.Mesh(new THREE.BoxGeometry(3.6, 1, 3.6), new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: c.state === 'low' ? 0.42 : 0.3}));
        const fe = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(3.6, 1, 3.6)), new THREE.LineBasicMaterial({color: col}));
        fill.add(fe); fill.scale.y = 0.001; fill.position.y = BASEY; fill.userData.target = Math.max(0.2, H * c.score / 100); g.add(fill);
        const hit = new THREE.Mesh(new THREE.BoxGeometry(6, H + 6, 6), new THREE.MeshBasicMaterial({visible: false})); hit.position.y = BASEY + H / 2; hit.userData.cat = c.id; g.add(hit);
        const lb = sprite(`${String(i + 1).padStart(2, '0')} ${c.label}`, '#ffffff', 1.15); lb.position.set(0, BASEY + H + 2.6, 0); g.add(lb);
        const lb2 = sprite(`${c.score}%${c.findings ? ' · NEEDS ' + c.findings : ' · CLEAR'}`, stateCss(c.score), 1.0); lb2.position.set(0, BASEY + H + 1.2, 0); g.add(lb2);
        // finding markers orbiting the base: red = high severity
        const k = Math.min(36, c.findings), mp = new Float32Array(k * 3), mc = new Float32Array(k * 3);
        const highs = Math.min(k, c.high);
        for (let j = 0; j < k; j++) { const cc = j < highs ? [1, 0.35, 0.4] : [0.85, 0.85, 0.85]; mc.set(cc, j * 3); }
        const mg = new THREE.BufferGeometry(); mg.setAttribute('position', new THREE.BufferAttribute(mp, 3)); mg.setAttribute('color', new THREE.BufferAttribute(mc, 3));
        const marks = new THREE.Points(mg, new THREE.PointsMaterial({size: 0.7, vertexColors: true, transparent: true, opacity: 0.95})); g.add(marks);
        T.marks.push({pts: marks, k, ph: Math.random() * 6});
        tops.push(new THREE.Vector3(x, BASEY + Math.max(0.2, H * c.score / 100), z));
        T.pillars.push({cat: c, g, frame, fill, hit, lb, x, z});
        g.add(line([new THREE.Vector3(0, BASEY + 0.05, 0), new THREE.Vector3(-x, BASEY + 0.05, -z)], WH, 0.3, true));
      });
      // readiness outline: score tops joined (a 3D radar) + triangulation to the core top
      T.outline = line([...tops, tops[0]], GR, 0.9); T.outline.scale.y = 0.001; T.outline.position.y = BASEY * (1 - 0.001); T.dyn.add(T.outline);
      const coreTop = new THREE.Vector3(0, BASEY + H * rep.overall / 100, 0);
      tops.forEach((p, i) => { if (i % 2 === 0) T.dyn.add(line([p, coreTop], WH, 0.18, true)); });
      T.grow = 0; T.ret = null; if (T.sel) select(T.sel, true);
    }
    function select(cat, quiet) {
      T.sel = cat === T.sel && !quiet ? null : cat;
      if (T.ret) { T.dyn.remove(T.ret); dispose(T.ret); T.ret = null; }
      for (const p of T.pillars || []) p.frame.material.color.setHex(p.cat.id === T.sel ? GR : 0x8a8a8a);
      const p = (T.pillars || []).find(p => p.cat.id === T.sel);
      if (p) { T.ret = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(7.2, H + 2.4, 7.2)), new THREE.LineBasicMaterial({color: GR})); T.ret.position.set(p.x, BASEY + H / 2, p.z); T.ret.userData.t = 0; T.dyn.add(T.ret); }
      T.filter = T.sel || 'all'; side(); Studio.drawCrumbs();
    }
    let last = 0;
    function loop(now) {
      if (!T.vis || T.dead) return; requestAnimationFrame(loop);
      now = now || performance.now(); const dt = Math.min(0.05, (now - (last || now)) / 1000); last = now;
      if (T.scanning) { T.sweep.visible = true; T.sweep.position.y = BASEY + (Math.sin(now / 420) * 0.5 + 0.5) * H; T.sweep.material.opacity = 0.4 + 0.4 * Math.abs(Math.sin(now / 200)); } else T.sweep.visible = false;
      if (T.pillars) {
        T.grow = Math.min(1, (T.grow || 0) + dt * 0.8); const e = 1 - Math.pow(1 - T.grow, 3);
        for (const p of T.pillars) { const h = p.fill.userData.target * e; p.fill.scale.y = Math.max(0.001, h); p.fill.position.y = BASEY + h / 2; }
        const ch = T.coreFill.userData.target * e; T.coreFill.scale.y = Math.max(0.001, ch); T.coreFill.position.y = BASEY + ch / 2;
        T.outline.scale.y = Math.max(0.001, e); T.outline.position.y = BASEY * (1 - e);
        T.marks.forEach((m, i) => { const a = m.pts.geometry.attributes.position.array; m.ph += dt * 0.6;
          for (let j = 0; j < m.k; j++) { const ang = m.ph + j / Math.max(1, m.k) * Math.PI * 2, rr = 3.6 + (j % 3) * 0.6; a[j * 3] = Math.cos(ang) * rr; a[j * 3 + 1] = BASEY + 0.6 + (j % 4) * 0.35; a[j * 3 + 2] = Math.sin(ang) * rr; }
          m.pts.geometry.attributes.position.needsUpdate = true; });
        if (T.ret) { T.ret.rotation.y += dt * 0.8; T.ret.userData.t = Math.min(1, T.ret.userData.t + dt * 2); T.ret.scale.setScalar(1.5 - 0.5 * T.ret.userData.t); }
      }
      if (T.orbit.auto) T.orbit.th += dt * 0.06;
      T.scene.fog.density = 0.009 * Math.min(1, 92 / T.orbit.r);
      const o = T.orbit; T.cam.position.set(o.r * Math.sin(o.ph) * Math.sin(o.th), o.r * Math.cos(o.ph) + 2, o.r * Math.sin(o.ph) * Math.cos(o.th)); T.cam.lookAt(0, BASEY + H * 0.45, 0);
      if (now - (T.hudAt || 0) > 500) { T.hudAt = now; hud(); }
      T.r.render(T.scene, T.cam);
    }
    function resize() { if (T.dead || !T.r) return; const b = T.stage.getBoundingClientRect(); if (!b.width) return; T.r.setSize(b.width, b.height); T.cam.aspect = b.width / b.height; T.cam.updateProjectionMatrix();
      T.stage.classList.toggle('narrow', b.width < 760); if (!T.zoomed) T.orbit.r = 92 * Math.min(1.5, Math.max(1, Math.pow(1.45 / T.cam.aspect, 0.8))); }
    function bind() {
      const el = T.r.domElement; let d = null, moved = false;
      el.addEventListener('mousedown', e => { d = {x: e.clientX, y: e.clientY, th: T.orbit.th, ph: T.orbit.ph}; moved = false; });
      addEventListener('mousemove', e => { if (!d || T.dead) return; if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) { moved = true; T.orbit.auto = false; }
        T.orbit.th = d.th - (e.clientX - d.x) * 0.006; T.orbit.ph = Math.max(0.3, Math.min(1.45, d.ph - (e.clientY - d.y) * 0.006)); });
      addEventListener('mouseup', e => { if (d && !moved && e.target === el) pick(e); d = null; });
      el.addEventListener('dblclick', () => { T.orbit.auto = true; });
      el.addEventListener('wheel', e => { e.preventDefault(); T.zoomed = true; T.orbit.r = Math.max(35, Math.min(220, T.orbit.r * Math.exp(e.deltaY * 0.001))); }, {passive: false});
    }
    function pick(e) {
      if (!T.pillars) return; const b = T.r.domElement.getBoundingClientRect();
      T.mouse.set((e.clientX - b.left) / b.width * 2 - 1, -(e.clientY - b.top) / b.height * 2 + 1); T.ray.setFromCamera(T.mouse, T.cam);
      const hit = T.ray.intersectObjects(T.pillars.map(p => p.hit))[0];
      if (hit) select(hit.object.userData.cat); else if (T.sel) select(T.sel);
    }

    // ---------------------------------------------------------------- HUD + side panel
    function hud() {
      const q = s => T.stage.querySelector(s), d = new Date(); q('.qa-date').textContent = `${d.toLocaleDateString('en-GB')}  ${d.toLocaleTimeString('en-GB')}`;
      const r = T.rep;
      if (!r) { q('.qa-tl').innerHTML = T.scanning ? 'PHASE <b>SCANNING</b>' : 'PHASE <b>STANDBY</b>'; q('.qa-tr').innerHTML = ''; q('.qa-bl').innerHTML = ''; q('.qa-prog').style.width = T.scanning ? '40%' : '0'; return; }
      const high = r.findings.filter(f => f.sev === 'high').length;
      q('.qa-tl').innerHTML = `PHASE <b class="${T.scanning ? '' : 'gr'}">${T.scanning ? 'RESCANNING' : 'SCAN COMPLETE'}</b><br>READINESS <b style="color:${stateCss(r.overall)}">${r.overall}%</b><br>FINDINGS <b>${r.total}</b> · HIGH <b style="color:${high ? '#ff5a67' : '#fff'}">${high}</b>`;
      q('.qa-tr').innerHTML = `FILES <b>${r.stats.files}</b> · LINES <b>${r.stats.loc}</b><br>TEST FILES <b>${r.tests}</b> · CI <b>${r.ci.length ? 'YES' : 'NO'}</b><br>SCANNED <b>${esc(r.at.slice(11))}</b>`;
      q('.qa-bl').innerHTML = `<span style="color:#3dff6a">■</span> 80-100 READY  <span>■</span> 50-79 PARTIAL  <span style="color:#ff5a67">■</span> 0-49 NEEDS WORK<br><span style="color:#6a6a6a">CLICK A PILLAR · DRAG TO ORBIT · STATIC CHECKS POINT AT PLACES TO LOOK, THEY DON'T PROVE THE CODE SAFE</span>`;
      q('.qa-prog').style.width = T.scanning ? '60%' : '100%';
    }
    function side() {
      const r = T.rep, s = T.side; if (!r) return;
      s.querySelector('.qa-big').textContent = r.overall + '%'; s.querySelector('.qa-big').style.color = stateCss(r.overall);
      s.querySelector('.qa-sub').innerHTML = `<b>READINESS</b><br><span class="muted">${r.total} findings · ${esc(r.stats.files)} files · ${r.test_cmd ? 'tests: <code>' + esc(r.test_cmd) + '</code>' : 'no test command found'}</span>`;
      const sorted = [...r.categories];
      s.querySelector('.qa-cats').innerHTML = `<div class="label" style="margin:10px 0 4px">WHAT IT NEEDS · BY DISCIPLINE</div>` + sorted.map((c, i) => `<div class="qc ${T.sel === c.id ? 'on' : ''}" data-c="${c.id}" data-tipt="${esc(c.desc)}">
          <span class="n">${String(r.categories.indexOf(c) + 1).padStart(2, '0')}</span><span class="nm">${esc(c.label)}</span><span class="sc" style="color:${stateCss(c.score)}">${c.score}%</span>
          <div class="bar"><i style="width:${c.score}%;background:${stateCss(c.score)}"></i></div><span class="meta">${c.findings ? `needs ${c.findings}${c.high ? ` · <b style="color:#ff5a67">${c.high} high</b>` : ''}` : 'nothing flagged'}</span></div>`).join('');
      const list = r.findings.filter(f => T.filter === 'all' || f.cat === T.filter);
      const cat = r.categories.find(c => c.id === T.filter);
      s.querySelector('.qa-fhead').innerHTML = `<div class="row" style="margin:12px 0 6px"><span class="label" style="flex:1">${cat ? esc(cat.label) : 'ALL FINDINGS'} (${list.length})</span>${cat ? '<button class="btn link" data-q="all">Show all</button>' : ''}${list.some(f => f.file) ? '<button class="btn link" data-q="askall" data-tipt="Send the top findings of this view to the AI chat">Ask AI about these</button>' : ''}</div>`;
      T.shown = list.slice(0, T.more ? 400 : 120);
      s.querySelector('.qa-list').innerHTML = T.shown.map((f, i) => `<div class="qf ${f.sev}">
          <div class="row"><span class="pill ${f.sev === 'high' ? 'bad' : f.sev === 'med' ? 'warn' : ''}">${f.sev}</span><span class="qm">${esc(f.msg)}</span></div>
          ${f.file ? `<a class="qloc" data-i="${i}" data-a="open">${esc(f.file)}${f.line > 1 || f.snippet ? ':' + f.line : ''}</a>` : '<span class="qloc dim">project-wide</span>'}
          ${f.snippet ? `<code class="qs">${esc(f.snippet)}</code>` : ''}<div class="small muted">${esc(f.fix)}</div>
          <div class="row" style="margin-top:4px"><button class="btn link" data-i="${i}" data-a="ask">Ask AI to fix</button>${f.file ? `<button class="btn link" data-i="${i}" data-a="open">Open</button>` : ''}</div></div>`).join('')
        + (list.length > T.shown.length ? `<button class="btn sm" data-q="more" style="margin:8px 0">Show ${list.length - T.shown.length} more</button>` : '')
        + (!list.length ? '<div class="empty">Nothing flagged here by these checks.</div>' : '');
      s.querySelector('.qa-note').textContent = r.note;
    }
    function fullPath(f) { return root.replace(/[\\/]$/, '') + '\\' + f.file.replace(/\//g, '\\'); }
    function askFix(f) {
      const where = f.file ? `${f.file}${f.line ? ':' + f.line : ''}` : 'the project';
      if (f.file) Studio.chatAttach(fullPath(f));
      Studio.chatAsk(`QA finding (${f.sev}, ${f.cat}) in ${where}: ${f.msg}.${f.snippet ? `\nCode: ${f.snippet}` : ''}\nSuggested direction: ${f.fix}\nExplain the risk in one or two sentences, then fix it with edit blocks. Keep behaviour the same otherwise.`, f.file ? {} : {arch: root});
    }
    function onSide(e) {
      const c = e.target.closest('[data-c]'); if (c) return select(c.dataset.c, T.sel !== c.dataset.c);
      const q = e.target.closest('[data-q]');
      if (q) { const k = q.dataset.q;
        if (k === 'scan') scan(); if (k === 'all') select(null, true); if (k === 'more') { T.more = true; side(); }
        if (k === 'tests') runTests();
        if (k === 'copy') { navigator.clipboard.writeText(report()).then(() => toast('QA report copied')); }
        if (k === 'askall') { const top = (T.shown || []).filter(f => f.file).slice(0, 8); if (!top.length) return; [...new Set(top.map(f => f.file))].slice(0, 4).forEach(p => Studio.chatAttach(fullPath({file: p})));
          Studio.chatAsk('QA findings to fix (most important first):\n' + top.map(f => `- [${f.sev}] ${f.file}:${f.line} ${f.msg}${f.snippet ? ' :: ' + f.snippet : ''}`).join('\n') + '\nTriage them: which are real problems, which are fine as they are and why. Then fix the real ones with edit blocks.'); }
        return; }
      const a = e.target.closest('[data-a]'); if (!a) return; const f = T.shown[+a.dataset.i]; if (!f) return;
      if (a.dataset.a === 'open' && f.file) Studio.openFile(fullPath(f), f.line);
      if (a.dataset.a === 'ask') askFix(f);
    }
    function report() {
      const r = T.rep; if (!r) return '';
      return `# QA report: ${r.name}\n\n${r.at} · readiness **${r.overall}%** · ${r.total} findings\n\n| Discipline | Score | Findings |\n|---|---|---|\n`
        + r.categories.map(c => `| ${c.label} | ${c.score}% | ${c.findings} |`).join('\n')
        + '\n\n## Findings\n\n' + r.findings.slice(0, 200).map(f => `- **${f.sev}** [${f.cat}] ${f.file ? '`' + f.file + ':' + f.line + '`' : '(project)'}: ${f.msg}. ${f.fix}`).join('\n') + `\n\n_${r.note}_\n`;
    }
    function runTests() {
      const c = T.rep && T.rep.test_cmd;
      if (!c) return toast('No test command found (no tests/ folder, pytest config or npm test script)', 'err');
      Studio.agent.log('qa', `run tests: ${c}`); Studio.term.run(c, root);
    }
    T.runTests = runTests;
    async function scan() {
      if (T.scanning) return; T.scanning = true; T.more = false; hud();
      Studio.agent.log('qa', `QA scan · ${root}`);
      try {
        await stream('/api/qa/scan', {root}, ev => {
          if (ev.t === 'log') Studio.agent.log('qa', ev.s);
          else if (ev.t === 'report') { T.rep = ev.report; build(T.rep); side(); Studio.drawStatus(); }
          else if (ev.t === 'error') throw new Error(ev.error);
        });
        Studio.log(`QA ${base(root)}: readiness ${T.rep.overall}% · ${T.rep.total} findings`, T.rep.overall >= 80 ? 'ok' : 'warn');
      } catch (e) { toast('QA scan failed: ' + e.message, 'err'); Studio.agent.log('err', 'QA scan failed: ' + e.message); }
      T.scanning = false; hud();
    }
    openTab(T);
  }

  cmd('qa', 'QA & Debug: 3D Readiness Scan', () => openQA(), 'Ctrl+Shift+Q', 'View');
  cmd('qaTests', 'Run Project Tests', () => { const t = Studio.activeTab(); const q = t && t.runTests ? t : ST.tabs.find(x => x.runTests);
    if (q && q.rep) return q.runTests(); openQA(); toast('Scanning first: then press Run tests'); }, '', 'Terminal');
  Studio.openQA = openQA;
})();
