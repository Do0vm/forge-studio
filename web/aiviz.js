/* AI LIVE: a 3D sensor view of what the AI is doing on each request, drawn from the signals Studio really has:
   the context it sent (numbered file nodes -> core), the wait for the first token, the token stream (particles out of
   the core), and edit proposals (green target locks on the files they change). It shows the request, not model internals. */
(function () {
  'use strict';
  const {ST, esc, cmd, openTab, base} = Studio;
  const GR = 0x3dff6a, WH = 0xffffff;
  let V = null;          // the live tab
  let R = null;          // current request state

  function sprite(text, color, h) {
    const c = document.createElement('canvas'), x = c.getContext('2d'), fs = 40; x.font = `500 ${fs}px Cascadia Mono, Consolas, monospace`;
    const w = Math.ceil(x.measureText(text).width) + 16; c.width = w; c.height = fs + 14; x.font = `500 ${fs}px Cascadia Mono, Consolas, monospace`;
    x.fillStyle = color || '#fff'; x.textBaseline = 'middle'; x.fillText(text, 8, c.height / 2 + 1);
    const t = new THREE.CanvasTexture(c); t.minFilter = THREE.LinearFilter;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({map: t, transparent: true, depthTest: false})); s.scale.set(w / c.height * (h || 1), h || 1, 1); s.renderOrder = 20; return s;
  }
  function crossTex(color) {
    const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d'); x.strokeStyle = color; x.lineWidth = 7;
    x.beginPath(); x.moveTo(64, 14); x.lineTo(64, 50); x.moveTo(64, 78); x.lineTo(64, 114); x.moveTo(14, 64); x.lineTo(50, 64); x.moveTo(78, 64); x.lineTo(114, 64); x.stroke();
    x.lineWidth = 4; x.strokeRect(54, 54, 20, 20); return new THREE.CanvasTexture(c);
  }
  const line = (a, b, color, opts = {}) => {
    const g = new THREE.BufferGeometry().setFromPoints([a, b]);
    const m = opts.dashed ? new THREE.LineDashedMaterial({color, dashSize: opts.dash || 0.6, gapSize: opts.gap || 0.5, transparent: true, opacity: opts.op ?? 0.8})
      : new THREE.LineBasicMaterial({color, transparent: true, opacity: opts.op ?? 0.8});
    const l = new THREE.Line(g, m); if (opts.dashed) l.computeLineDistances(); return l;
  };

  // ------------------------------------------------------------------ tab + scene
  function ensureTab(activate) {
    if (V && ST.tabs.includes(V)) { if (activate) Studio.activate(V.id); return V; }
    V = {id: 'ai:live', title: 'AI · LIVE', icon: '◎', crumbs: () => ['AI', 'Live view'],
      mount(el) {
        el.innerHTML = `<div class="ailive"><div class="agentbg"></div><div class="ai-bar"><span id="av-top">FORGE STUDIO · AI LIVE</span><span id="av-date"></span></div>
          <div class="ai-hud h-tl" id="av-tl"></div><div class="ai-hud h-tr" id="av-tr"></div><div class="ai-hud h-bl" id="av-bl"></div><div class="ai-hud h-br" id="av-br"></div>
          <div class="ai-feed" id="av-feed"></div><div class="ai-mini"><i id="av-prog"></i></div></div>`;
        V.wrap = el.firstChild; Studio.agent.mount(V.wrap.querySelector('.agentbg')); init(); if (R) rebuild(); else idle();
      },
      onShow() { V.vis = true; resize(); loop(); }, onHide() { V.vis = false; },
      onClose() { V.vis = false; V.dead = true; removeEventListener('resize', resize); if (V.r) { V.r.dispose(); V.r.forceContextLoss(); } V = null; }};
    openTab(V); if (!activate && R && R.prevTab) Studio.activate(R.prevTab); return V;
  }
  function init() {
    // transparent canvas: the faint agent terminal shows through behind the 3D scene
    const r = V.r = new THREE.WebGLRenderer({antialias: true, alpha: true}); r.setPixelRatio(Math.min(2, devicePixelRatio || 1)); r.setClearColor(0x000000, 0);
    const bg = V.wrap.querySelector('.agentbg'); V.wrap.insertBefore(r.domElement, bg.nextSibling);
    const S = V.scene = new THREE.Scene(); S.fog = new THREE.FogExp2(0x000000, 0.0105);
    V.cam = new THREE.PerspectiveCamera(42, 1, 0.1, 1000); V.orbit = {th: 0.6, ph: 1.12, r: 74, auto: true};
    // thermal ground: a noisy grey point field
    const n = 9000, pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * 150; pos[i * 3] = Math.cos(a) * d; pos[i * 3 + 1] = -14 + Math.random() * 0.6; pos[i * 3 + 2] = Math.sin(a) * d;
      const v = 0.15 + Math.random() * 0.35 * (1 - d / 160); col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = v; }
    const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); gg.setAttribute('color', new THREE.BufferAttribute(col, 3));
    S.add(new THREE.Points(gg, new THREE.PointsMaterial({size: 0.55, vertexColors: true, transparent: true, opacity: 0.9})));
    // core: two counter-rotating wire icosahedra + rings (the "sensor sphere")
    V.core = new THREE.Group(); S.add(V.core);
    V.ico1 = new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.IcosahedronGeometry(7, 1)), new THREE.LineBasicMaterial({color: WH, transparent: true, opacity: 0.85}));
    V.ico2 = new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.IcosahedronGeometry(4.2, 0)), new THREE.LineBasicMaterial({color: WH, transparent: true, opacity: 0.55}));
    V.core.add(V.ico1, V.ico2);
    const ring = (rad, op) => { const pts = []; for (let i = 0; i <= 96; i++) { const a = i / 96 * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a) * rad, 0, Math.sin(a) * rad)); } return new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({color: WH, transparent: true, opacity: op})); };
    V.ring1 = ring(9.5, 0.5); V.ring2 = ring(11, 0.22); V.ring2.rotation.x = 1.1; V.core.add(V.ring1, V.ring2);
    V.cross = new THREE.Sprite(new THREE.SpriteMaterial({map: crossTex('#3dff6a'), transparent: true, depthTest: false})); V.cross.scale.set(5, 5, 1); V.cross.renderOrder = 30; V.core.add(V.cross);
    V.glow = new THREE.Mesh(new THREE.SphereGeometry(2.4, 24, 16), new THREE.MeshBasicMaterial({color: WH, transparent: true, opacity: 0.25})); V.core.add(V.glow);
    V.coreLabel = sprite('MODEL', '#ffffff', 1.3); V.coreLabel.position.set(0, 10.5, 0); V.core.add(V.coreLabel);
    V.dyn = new THREE.Group(); S.add(V.dyn);
    // token particles (pooled)
    V.pN = 1400; V.pPos = new Float32Array(V.pN * 3); V.pVel = new Float32Array(V.pN * 3); V.pLife = new Float32Array(V.pN); V.pNext = 0;
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(V.pPos, 3));
    V.parts = new THREE.Points(pg, new THREE.PointsMaterial({color: WH, size: 0.55, transparent: true, opacity: 0.95})); S.add(V.parts);
    // thought particles: grey motes spiralling in towards the core while the model thinks
    V.tN = 700; V.tPos = new Float32Array(V.tN * 3); V.tAng = new Float32Array(V.tN); V.tRad = new Float32Array(V.tN); V.tY = new Float32Array(V.tN); V.tLife = new Float32Array(V.tN); V.tNext = 0;
    const tg = new THREE.BufferGeometry(); tg.setAttribute('position', new THREE.BufferAttribute(V.tPos, 3));
    V.thoughts = new THREE.Points(tg, new THREE.PointsMaterial({color: 0xa0a0a0, size: 0.45, transparent: true, opacity: 0.9})); S.add(V.thoughts);
    bind(); addEventListener('resize', resize); V.vis = true; V.t0 = performance.now(); loop();
  }
  function clearDyn() { while (V.dyn.children.length) { const o = V.dyn.children.pop(); o.traverse(x => { if (x.geometry) x.geometry.dispose(); if (x.material) { if (x.material.map) x.material.map.dispose(); x.material.dispose(); } }); } V.nodes = []; V.pulses = []; V.locks = []; }
  function idle() { clearDyn(); hud(); }

  // nodes = context files, placed on a tilted ring with triangulation between neighbours (the reference geometry)
  function addNode(label, path, isNew) {
    const i = V.nodes.length, total = Math.max(6, (R && R.files.length || 0) + 2);
    const a = i / total * Math.PI * 2 + 0.3, rad = 26 + (i % 2) * 7, y = (i % 3 - 1) * 5;
    const p = new THREE.Vector3(Math.cos(a) * rad, y, Math.sin(a) * rad);
    const g = new THREE.Group(); g.position.copy(p);
    const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2.2, 2.2, 2.2)), new THREE.LineBasicMaterial({color: isNew ? GR : WH}));
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 8), new THREE.MeshBasicMaterial({color: isNew ? GR : WH}));
    const lb = sprite(`${String(i).padStart(2, '0')}  ${label}`, isNew ? '#3dff6a' : '#ffffff', 1.25); lb.position.set(0, 2.6, 0);
    g.add(box, dot, lb); V.dyn.add(g);
    const tether = line(p, new THREE.Vector3(0, 0, 0), WH, {dashed: true, op: 0.45}); V.dyn.add(tether);
    const prev = V.nodes[i - 1]; if (prev) V.dyn.add(line(prev.pos, p, WH, {op: 0.35}));
    if (i >= 2) V.dyn.add(line(V.nodes[i - 2].pos, p, WH, {dashed: true, op: 0.25, dash: 0.3, gap: 0.4}));
    const n = {pos: p, g, box, path, label, i}; V.nodes.push(n); return n;
  }
  function rebuild() {
    clearDyn();
    R.files.forEach(f => addNode(base(f), f));
    if (R.sel) addNode(`SELECTION ${R.sel}`, null);
    if (R.arch) addNode('ARCHITECTURE MAP', null);
    if (!V.nodes.length) addNode('QUESTION ONLY', null);
    V.coreLabel.material.map.dispose(); V.core.remove(V.coreLabel);
    V.coreLabel = sprite(R.model.toUpperCase(), '#ffffff', 1.3); V.coreLabel.position.set(0, 10.5, 0); V.core.add(V.coreLabel);
    R.nodesReady = true; R.edits.forEach(e => lock(e, true));
    if (R.phase === 'context' || R.phase === 'wait') V.nodes.forEach((n, k) => V.pulses.push({n, t: -k * 0.12}));
    hud();
  }
  function lock(path, quiet) {
    if (!V) return;
    const want = path.replace(/\\/g, '/').toLowerCase();
    let n = V.nodes.find(x => x.path && (x.path.replace(/\\/g, '/').toLowerCase().endsWith(want) || base(x.path).toLowerCase() === base(want)));
    if (!n) n = addNode('+ ' + base(path), null, true);
    const ret = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(4.6, 4.6, 4.6)), new THREE.LineBasicMaterial({color: GR}));
    ret.position.copy(n.pos); V.dyn.add(ret);
    const beam = line(new THREE.Vector3(0, 0, 0), n.pos, GR, {op: 0.95}); V.dyn.add(beam);
    n.box.material.color.setHex(GR);
    V.locks.push({ret, beam, t: quiet ? 1 : 0});
  }

  // ------------------------------------------------------------------ animation
  function emit(count) {
    for (let k = 0; k < count; k++) {
      const i = V.pNext = (V.pNext + 1) % V.pN, th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1), sp = 9 + Math.random() * 10;
      V.pPos[i * 3] = V.pPos[i * 3 + 1] = V.pPos[i * 3 + 2] = 0;
      V.pVel[i * 3] = Math.sin(ph) * Math.cos(th) * sp; V.pVel[i * 3 + 1] = Math.cos(ph) * sp * 0.6 + 3; V.pVel[i * 3 + 2] = Math.sin(ph) * Math.sin(th) * sp; V.pLife[i] = 1;
    }
  }
  let last = 0;
  function loop(now) {
    if (!V || !V.vis || V.dead) return; requestAnimationFrame(loop);
    now = now || performance.now(); const dt = Math.min(0.05, (now - (last || now)) / 1000); last = now;
    const ph = R ? R.phase : 'idle', fast = ph === 'stream' ? 2.4 : ph === 'think' ? 1.7 : ph === 'wait' || ph === 'load' ? 1.4 : ph === 'context' ? 1 : 0.25;
    V.ico1.rotation.y += dt * 0.5 * fast; V.ico1.rotation.x += dt * 0.15 * fast; V.ico2.rotation.y -= dt * 0.9 * fast; V.ico2.rotation.z += dt * 0.3 * fast;
    V.ring1.rotation.y += dt * 0.6 * fast; V.ring2.rotation.y -= dt * 0.4 * fast;
    const beat = ph === 'wait' || ph === 'load' ? 1 + Math.sin(now / (ph === 'load' ? 420 : 180)) * 0.08 : 1; V.core.scale.setScalar(beat);
    V.glow.material.opacity = ph === 'stream' ? 0.35 + Math.random() * 0.15 : ph === 'error' ? 0.5 : 0.18;
    V.glow.material.color.setHex(ph === 'error' ? 0xff5a67 : WH);
    // context pulses: node -> core
    for (const p of V.pulses || []) {
      p.t += dt * 0.9; if (!p.m) { p.m = new THREE.Mesh(new THREE.SphereGeometry(0.35, 8, 6), new THREE.MeshBasicMaterial({color: WH})); V.dyn.add(p.m); }
      const t = ((p.t % 1) + 1) % 1; p.m.visible = p.t > 0 && (ph === 'context' || ph === 'wait' || ph === 'load'); p.m.position.copy(p.n.pos).multiplyScalar(1 - t);
    }
    // stream particles
    if (R && R.pending > 0) { const k = Math.min(R.pending, Math.ceil(R.pending * dt * 6) + 1); emit(k); R.pending -= k; }
    for (let i = 0; i < V.pN; i++) { if (V.pLife[i] <= 0) { V.pPos[i * 3 + 1] = -999; continue; }
      V.pLife[i] -= dt * 0.55; V.pPos[i * 3] += V.pVel[i * 3] * dt; V.pPos[i * 3 + 1] += V.pVel[i * 3 + 1] * dt; V.pPos[i * 3 + 2] += V.pVel[i * 3 + 2] * dt; V.pVel[i * 3 + 1] -= dt * 2.5; }
    V.parts.geometry.attributes.position.needsUpdate = true;
    if (R && R.tpending > 0) { const k = Math.min(R.tpending, Math.ceil(R.tpending * dt * 5) + 1); R.tpending -= k;
      for (let q = 0; q < k; q++) { const i = V.tNext = (V.tNext + 1) % V.tN; V.tAng[i] = Math.random() * Math.PI * 2; V.tRad[i] = 20 + Math.random() * 14; V.tY[i] = -3 + Math.random() * 12; V.tLife[i] = 1; } }
    for (let i = 0; i < V.tN; i++) { if (V.tLife[i] <= 0) { V.tPos[i * 3 + 1] = -999; continue; }
      V.tAng[i] += dt * (0.8 + 9 / Math.max(2, V.tRad[i])); V.tRad[i] -= dt * 5.5; V.tY[i] *= (1 - dt * 0.7); V.tLife[i] -= dt * 0.3; if (V.tRad[i] < 2.5) V.tLife[i] = 0;
      V.tPos[i * 3] = Math.cos(V.tAng[i]) * V.tRad[i]; V.tPos[i * 3 + 1] = V.tY[i]; V.tPos[i * 3 + 2] = Math.sin(V.tAng[i]) * V.tRad[i]; }
    V.thoughts.geometry.attributes.position.needsUpdate = true;
    for (const l of V.locks || []) { l.t = Math.min(1, l.t + dt * 1.6); const s = 1.8 - 0.8 * l.t; l.ret.scale.setScalar(s); l.ret.rotation.y += dt * 1.2; l.beam.material.opacity = 0.35 + 0.6 * Math.abs(Math.sin(now / 300)); }
    if (V.orbit.auto) V.orbit.th += dt * (ph === 'idle' || ph === 'done' ? 0.05 : 0.12);
    const o = V.orbit; V.cam.position.set(o.r * Math.sin(o.ph) * Math.sin(o.th), o.r * Math.cos(o.ph) + 4, o.r * Math.sin(o.ph) * Math.cos(o.th)); V.cam.lookAt(0, 2, 0);
    if (R && now - (R.hudAt || 0) > 120) { R.hudAt = now; hud(); }
    V.r.render(V.scene, V.cam);
  }
  function resize() { if (!V || V.dead || !V.r) return; const b = V.wrap.getBoundingClientRect(); if (!b.width) return; V.r.setSize(b.width, b.height); V.cam.aspect = b.width / b.height; V.cam.updateProjectionMatrix(); V.wrap.classList.toggle('narrow', b.width < 760); }
  function bind() {
    const el = V.r.domElement; let d = null;
    el.addEventListener('mousedown', e => { d = {x: e.clientX, y: e.clientY, th: V.orbit.th, ph: V.orbit.ph}; V.orbit.auto = false; });
    addEventListener('mousemove', e => { if (!d || !V) return; V.orbit.th = d.th - (e.clientX - d.x) * 0.006; V.orbit.ph = Math.max(0.25, Math.min(1.5, d.ph - (e.clientY - d.y) * 0.006)); });
    addEventListener('mouseup', () => { d = null; });
    el.addEventListener('dblclick', () => { V.orbit.auto = true; });
    el.addEventListener('wheel', e => { e.preventDefault(); V.orbit.r = Math.max(25, Math.min(220, V.orbit.r * Math.exp(e.deltaY * 0.001))); }, {passive: false});
  }

  // ------------------------------------------------------------------ HUD readouts
  const PH = {idle: 'STANDBY', context: 'SENDING CONTEXT', wait: 'WAITING FOR FIRST TOKEN', load: 'LOADING MODEL INTO MEMORY', think: 'THINKING', stream: 'STREAMING', done: 'COMPLETE', stopped: 'STOPPED', error: 'ERROR'};
  function hud() {
    if (!V || !V.wrap) return; const $ = id => V.wrap.querySelector(id);
    const d = new Date(); $('#av-date').textContent = `${d.toLocaleDateString('en-GB')}  ${d.toLocaleTimeString('en-GB')}`;
    if (!R) { $('#av-tl').innerHTML = '<b>STANDBY</b><br>ASK THE AI IN THE CHAT PANEL<br>THIS VIEW TRACKS EACH REQUEST'; ['#av-tr', '#av-bl', '#av-br', '#av-feed'].forEach(x => $(x).innerHTML = ''); return; }
    const el = ((R.end || performance.now()) - R.t0) / 1000, ttft = R.first ? ((R.first - R.t0) / 1000).toFixed(2) + ' S' : '--';
    const toks = Math.round(R.chars / 4), sdur = R.first ? Math.max(0.2, ((R.end || performance.now()) - R.first) / 1000) : 0;
    $('#av-top').textContent = `FORGE STUDIO · AI LIVE   MODEL ${R.model.toUpperCase()}   ${R.cloud ? 'CLOUD · ANTHROPIC' : R.provider === 'mock' ? 'OFFLINE DEMO' : 'LOCAL · THIS PC'}`;
    $('#av-tl').innerHTML = `PHASE <b class="${R.phase === 'stream' || R.phase === 'done' ? 'gr' : ''}">${PH[R.phase]}</b><br>ELAPSED <b>${el.toFixed(1)} S</b><br>FIRST TOKEN <b>${ttft}</b>${R.tchars ? `<br>THOUGHT ≈ <b>${Math.round(R.tchars / 4)} TOK</b>` : ''}`;
    $('#av-tr').innerHTML = `CONTEXT <b>${R.ctx ? (R.ctx / 1000).toFixed(1) + 'K CHARS' : '--'}</b><br>FILES <b>${R.files.length}</b>${R.sel ? ' + SELECTION' : ''}<br>ARCHITECTURE <b>${R.arch ? 'ON' : 'OFF'}</b>${R.skipped && R.skipped.length ? `<br>HELD BACK <b>${R.skipped.length}</b>` : ''}`;
    $('#av-bl').innerHTML = `TOKENS ≈ <b>${toks}</b><br>RATE ≈ <b>${sdur ? (toks / sdur).toFixed(1) : '--'} TOK/S</b><br><span style="color:#6a6a6a">SIGNALS: CONTEXT · STREAM · EDITS (NOT MODEL INTERNALS)</span>`;
    $('#av-br').innerHTML = `EDIT PROPOSALS <b class="${R.edits.length ? 'gr' : ''}">${R.edits.length}</b><br>${R.edits.slice(-3).map(e => '⌖ ' + esc(base(e))).join('<br>')}${R.err ? `<br><b style="color:#ff5a67">${esc(R.err.slice(0, 60))}</b>` : ''}`;
    $('#av-feed').hidden = ST.settings.agent_bg !== false;  // the agent terminal behind the scene already shows the stream
    if (!R.text && R.thinkText) { const tt = R.thinkText.slice(-520); $('#av-feed').innerHTML = `<span class="thk">∴ ${esc(tt)}</span>`; }
    else { const tail = R.text.slice(-520); $('#av-feed').innerHTML = esc(tail.slice(0, -60)) + `<span class="now">${esc(tail.slice(-60))}</span>`; }
    $('#av-prog').style.width = R.phase === 'done' ? '100%' : R.phase === 'stream' ? Math.min(95, 30 + toks / 12) + '%' : R.phase === 'think' ? '26%' : R.phase === 'wait' ? '22%' : R.phase === 'load' ? '14%' : '8%';
  }

  // ------------------------------------------------------------------ API used by chat.js
  const AV = Studio.aiviz = {
    begin(o) {
      if (ST.settings.ai_live === false) return;
      const prev = Studio.activeTab(); R = {model: o.model, provider: o.provider, cloud: o.provider === 'anthropic', files: o.files || [], sel: o.sel, arch: !!o.arch,
        phase: 'context', t0: performance.now(), chars: 0, text: '', pending: 0, edits: [], prevTab: prev && prev.id};
      ensureTab(true); if (V.r) rebuild();
    },
    meta(ev) { if (!R) return; R.ctx = ev.context_chars; R.skipped = ev.skipped; R.phase = ev.loading ? 'load' : 'wait'; },
    think(full) {
      if (!R) return; if (!R.first) R.phase = 'think';
      const add = full.length - (R.tchars || 0); R.tchars = full.length; R.thinkText = full; R.tpending = (R.tpending || 0) + Math.ceil(add / 3);
    },
    chunk(full) {
      if (!R) return; if (!R.first) { R.first = performance.now(); R.phase = 'stream'; }
      const add = full.length - R.chars; R.chars = full.length; R.text = full; R.pending += Math.ceil(add / 4);
      if (Studio.parseEdits) { const ps = [...new Set(Studio.parseEdits(full).map(e => e.path))]; ps.forEach(p => { if (!R.edits.includes(p)) { R.edits.push(p); if (V && V.r && R.nodesReady) lock(p); } }); }
    },
    end(o) { if (!R) return; R.end = performance.now(); R.phase = o.error ? 'error' : o.stopped ? 'stopped' : 'done'; R.err = o.error; hud(); },
  };
  cmd('aiLive', 'Show AI Live View', () => { ensureTab(true); }, '', 'AI');
  cmd('aiLiveToggle', 'Toggle Opening AI Live View on Each Request', async () => {
    const on = ST.settings.ai_live === false; ST.settings.ai_live = on; Studio.api('/api/settings', {ai_live: on}).catch(() => {}); Studio.toast('AI live view on requests: ' + (on ? 'on' : 'off'));
  }, '', 'AI');
})();
