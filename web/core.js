/* Forge Studio core: state, API, hover tips, menus, command palette, tabs/views, panels, status bar, shortcuts. */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const ST = {settings: {}, roots: [], models: [], mstatus: {}, model: 'mock', tabs: [], active: null, side: 'explorer', panel: 'output', logs: [], problems: [], graphs: {}, forge: null};

  async function api(path, body) {
    const opt = body === undefined ? {} : {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Studio': '1'}, body: JSON.stringify(body)};
    const r = await fetch(path, opt);
    const j = await r.json().catch(() => ({error: 'HTTP ' + r.status}));
    if (!r.ok || j.error) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  }
  // POST that streams newline-delimited JSON; onEvent gets each object. Returns an abort function via signal.
  async function stream(path, body, onEvent, signal) {
    const r = await fetch(path, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Studio': '1'}, body: JSON.stringify(body), signal});
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'HTTP ' + r.status); }
    const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (;;) {
      const {value, done} = await rd.read(); if (done) break;
      buf += dec.decode(value, {stream: true}); let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) onEvent(JSON.parse(line)); }
    }
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const base = p => String(p).split(/[\\/]/).pop();
  const rel = p => { const r = ST.roots.filter(r => p.toLowerCase().startsWith(r.toLowerCase())).sort((a, b) => b.length - a.length)[0]; return r ? p.slice(r.length).replace(/^[\\/]/, '').replace(/\\/g, '/') : p; };
  const rootOf = p => ST.roots.filter(r => p.toLowerCase().startsWith(r.toLowerCase())).sort((a, b) => b.length - a.length)[0];
  const fmtB = n => n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n > 1e3 ? (n / 1e3).toFixed(0) + ' KB' : n + ' B';

  // ------------------------------------------------------------ toasts, log, dialogs
  function toast(msg, kind, onclick) {
    const d = document.createElement('div'); d.className = 'toast ' + (kind || ''); d.textContent = msg; $('#toasts').appendChild(d);
    if (onclick) { d.classList.add('act'); d.setAttribute('role', 'button'); d.onclick = () => { d.remove(); onclick(); }; }
    setTimeout(() => d.remove(), onclick ? 12000 : kind === 'err' ? 7000 : 3500); return d;
  }
  function log(msg, kind) { ST.logs.push({ts: new Date().toTimeString().slice(0, 8), msg, kind: kind || ''}); if (ST.logs.length > 800) ST.logs.shift(); if (ST.panel === 'output') renderPanel(); }
  function dialog(html, onMount) {
    const d = $('#dialog'); $('.dlg', d).innerHTML = html; d.hidden = false;
    const close = () => { d.hidden = true; $('.dlg', d).innerHTML = ''; };
    d.onclick = e => { if (e.target === d || e.target.closest('[data-close]')) close(); };
    if (onMount) onMount($('.dlg', d), close);
    const f = $('input,textarea,button.pri', d); if (f) f.focus();
    return close;
  }
  function confirmBox(title, text, okLabel, danger) {
    return new Promise(res => dialog(`<h2>${esc(title)}</h2><p class="muted">${esc(text)}</p><div class="acts"><button class="btn" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'pri'}" id="dlgok">${esc(okLabel || 'OK')}</button></div>`,
      (el, close) => { $('#dlgok', el).onclick = () => { close(); res(true); }; $('#dialog').addEventListener('click', e => { if (e.target.closest('[data-close]') || e.target.id === 'dialog') res(false); }, {once: true}); }));
  }
  function prompt(title, label, value, placeholder) {
    return new Promise(res => dialog(`<h2>${esc(title)}</h2><label class="field"><span>${esc(label)}</span><input type="text" id="dlgin" value="${esc(value || '')}" placeholder="${esc(placeholder || '')}"></label>
      <div class="acts"><button class="btn" data-close>Cancel</button><button class="btn pri" id="dlgok">OK</button></div>`, (el, close) => {
      const go = () => { const v = $('#dlgin', el).value.trim(); close(); res(v || null); };
      $('#dlgok', el).onclick = go; $('#dlgin', el).onkeydown = e => { if (e.key === 'Enter') go(); if (e.key === 'Escape') { close(); res(null); } };
      setTimeout(() => $('#dlgin', el).select(), 10);
    }));
  }

  // ------------------------------------------------------------ hover tips
  let tipT = 0;
  document.addEventListener('mouseover', e => {
    const el = e.target.closest('[data-tip],[data-tipt]'); const tip = $('#tip');
    clearTimeout(tipT);
    if (!el) { tip.hidden = true; return; }
    tipT = setTimeout(() => {
      const k = el.dataset.tip, t = k && window.TIPS[k];
      if (t && !document.body.classList.contains('explain')) { tip.innerHTML = `<b>${esc(t.t)}</b>`; }
      else if (t) tip.innerHTML = `<b>${esc(t.t)}</b>${esc(t.p)}${t.w ? `<div class="w">${esc(t.w)}</div>` : ''}`;
      else tip.innerHTML = esc(el.dataset.tipt);
      tip.hidden = false;
      const r = el.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight;
      let x = Math.min(innerWidth - tw - 8, Math.max(8, r.left)), y = r.bottom + 6; if (y + th > innerHeight - 8) y = r.top - th - 6;
      tip.style.left = x + 'px'; tip.style.top = y + 'px';
    }, el.closest('#activity,#statusbar,.tab') ? 450 : 300);
  });
  document.addEventListener('mousedown', () => { clearTimeout(tipT); $('#tip').hidden = true; });
  function setExplain(on) { document.body.classList.toggle('explain', on); $('#explainbtn').classList.toggle('on', on); ST.settings.explain = on; api('/api/settings', {explain: on}).catch(() => {}); }

  // ------------------------------------------------------------ commands + palette
  const CMDS = [];
  function cmd(id, label, run, key, cat) { CMDS.push({id, label, run, key: key || '', cat: cat || ''}); }
  function runCmd(id, ...a) { const c = CMDS.find(c => c.id === id); if (c) return c.run(...a); }
  let palMode = 'cmd', palItems = [], palSel = 0;
  function fuzzy(q, s) { if (!q) return 1; s = s.toLowerCase(); q = q.toLowerCase(); let i = 0, score = 0; for (const ch of s) { if (ch === q[i]) { i++; score += 2; } if (i === q.length) break; } return i === q.length ? score - s.length * 0.01 + (s.includes(q) ? 20 : 0) : 0; }
  function hl(q, s) { if (!q) return esc(s); const i = s.toLowerCase().indexOf(q.toLowerCase()); return i < 0 ? esc(s) : esc(s.slice(0, i)) + '<mark>' + esc(s.slice(i, i + q.length)) + '</mark>' + esc(s.slice(i + q.length)); }
  async function palette(mode) {
    palMode = mode; const p = $('#palette'), inp = $('#palin'); p.hidden = false;
    inp.value = mode === 'cmd' ? '>' : mode === 'line' ? ':' : ''; inp.placeholder = mode === 'cmd' ? 'Type a command' : mode === 'line' ? 'Go to line' : 'Search files by name (type > for commands, : for a line)';
    if (mode === 'file' && !ST.fileIndex) { ST.fileIndex = []; for (const r of ST.roots) { try { const g = await graphFor(r); g.files.forEach(f => ST.fileIndex.push({path: r + '\\' + f.path.replace(/\//g, '\\'), rel: f.path, root: base(r)})); } catch (e) {} } }
    palFilter(); inp.focus();
  }
  function palFilter() {
    const v = $('#palin').value;
    if (v.startsWith('>')) palMode = 'cmd'; else if (v.startsWith(':')) palMode = 'line'; else palMode = 'file';
    const q = v.replace(/^[>:]/, '').trim();
    if (palMode === 'cmd') palItems = CMDS.map(c => ({c, s: fuzzy(q, (c.cat ? c.cat + ': ' : '') + c.label)})).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 60)
      .map(x => ({html: `<span>${x.c.cat ? `<span class="dim">${esc(x.c.cat)}: </span>` : ''}${hl(q, x.c.label)}</span><span class="pk">${x.c.key ? `<kbd>${esc(x.c.key)}</kbd>` : ''}</span>`, run: () => x.c.run()}));
    else if (palMode === 'line') palItems = [{html: `Go to line ${esc(q || '…')}`, run: () => { const t = activeTab(); if (t && t.goto && +q) t.goto(+q); }}];
    else palItems = (ST.fileIndex || []).map(f => ({f, s: fuzzy(q, f.rel)})).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 60)
      .map(x => ({html: `<span class="fi ${x.f.lang || ''}">▪</span><span>${hl(q, base(x.f.rel))}</span><span class="pd">${esc(x.f.root + '/' + x.f.rel)}</span>`, run: () => Studio.openFile(x.f.path)}));
    palSel = 0; drawPal();
  }
  function drawPal() { $('#pallist').innerHTML = palItems.map((x, i) => `<div class="pi ${i === palSel ? 'on' : ''}" data-i="${i}">${x.html}</div>`).join('') || '<div class="empty">No matches</div>'; const on = $('#pallist .on'); if (on) on.scrollIntoView({block: 'nearest'}); }
  function palClose() { $('#palette').hidden = true; }
  $('#palin').addEventListener('input', palFilter);
  $('#palin').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { palSel = Math.min(palItems.length - 1, palSel + 1); drawPal(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { palSel = Math.max(0, palSel - 1); drawPal(); e.preventDefault(); }
    else if (e.key === 'Enter') { const it = palItems[palSel]; palClose(); if (it) it.run(); }
    else if (e.key === 'Escape') palClose();
  });
  $('#pallist').addEventListener('click', e => { const d = e.target.closest('.pi'); if (d) { const it = palItems[+d.dataset.i]; palClose(); it.run(); } });
  $('#palette').addEventListener('mousedown', e => { if (e.target.id === 'palette') palClose(); });
  $('#cmdbox').onclick = () => palette('file');

  // ------------------------------------------------------------ menus (title bar + context)
  function menu(x, y, items) {
    const m = $('#menu'); m.innerHTML = items.map((it, i) => it === '-' ? '<div class="msep"></div>' : `<div class="mi ${it.disabled ? 'dis' : ''}" data-i="${i}">${esc(it.label)}<span class="mk">${esc(it.key || '')}</span></div>`).join('');
    m.hidden = false; const w = m.offsetWidth, h = m.offsetHeight; m.style.left = Math.min(x, innerWidth - w - 6) + 'px'; m.style.top = Math.min(y, innerHeight - h - 6) + 'px';
    m.onclick = e => { const d = e.target.closest('.mi'); if (!d) return; m.hidden = true; $$('#menubar>button').forEach(b => b.classList.remove('on')); items[+d.dataset.i].run(); };
  }
  document.addEventListener('mousedown', e => { if (!e.target.closest('#menu') && !e.target.closest('#menubar')) { $('#menu').hidden = true; $$('#menubar>button').forEach(b => b.classList.remove('on')); } });
  const MENUS = {
    File: () => [{label: 'Open Folder…', key: 'Ctrl+K Ctrl+O', run: () => runCmd('openFolder')}, {label: 'New File…', key: 'Ctrl+N', run: () => runCmd('newFile')}, '-',
      {label: 'Save', key: 'Ctrl+S', run: () => runCmd('save')}, {label: 'Save All', run: () => runCmd('saveAll')}, '-', {label: 'Close Tab', key: 'Ctrl+W', run: () => runCmd('closeTab')},
      {label: 'Close Folder…', run: () => runCmd('closeFolder')}, '-', {label: 'Settings', key: 'Ctrl+,', run: () => runCmd('settings')}],
    Edit: () => [{label: 'Undo', key: 'Ctrl+Z', run: () => document.execCommand('undo')}, {label: 'Redo', key: 'Ctrl+Y', run: () => document.execCommand('redo')}, '-',
      {label: 'Find', key: 'Ctrl+F', run: () => runCmd('find')}, {label: 'Find in Files', key: 'Ctrl+Shift+F', run: () => runCmd('searchView')}, {label: 'Go to Line…', key: 'Ctrl+G', run: () => palette('line')}],
    View: () => [{label: 'Command Palette…', key: 'Ctrl+Shift+P', run: () => palette('cmd')}, {label: 'Quick Open File…', key: 'Ctrl+P', run: () => palette('file')}, '-',
      {label: 'Explorer', key: 'Ctrl+Shift+E', run: () => showSide('explorer')}, {label: 'Source Control', key: 'Ctrl+Shift+H', run: () => showSide('scm')}, {label: 'Node Graph (3D + point cloud)', key: 'Ctrl+Shift+G', run: () => runCmd('graph')}, {label: 'Node Graph (classic 2D)', run: () => runCmd('graph2d')}, {label: '3D Architecture', key: 'Ctrl+Shift+3', run: () => runCmd('city')},
      {label: 'QA & Debug (3D readiness)', key: 'Ctrl+Shift+Q', run: () => runCmd('qa')}, {label: 'AI Live View', run: () => runCmd('aiLive')},
      {label: 'Models', run: () => showSide('models')}, {label: 'Model Lab (bake-off)', key: 'Ctrl+Shift+L', run: () => runCmd('lab')}, {label: 'Model Library (Hugging Face)', run: () => runCmd('library')}, {label: 'Harness Forge', run: () => showSide('harness')}, '-',
      {label: 'Terminal', key: 'Ctrl+`', run: () => runCmd('terminal')},
      {label: 'Toggle Side Bar', key: 'Ctrl+B', run: () => toggleSide()}, {label: 'Toggle Panel', key: 'Ctrl+J', run: () => togglePanel()}, {label: 'Toggle AI Chat', key: 'Ctrl+Alt+I', run: () => toggleChat()},
      {label: 'Explain Mode', key: 'F1', run: () => setExplain(!document.body.classList.contains('explain'))}],
    Go: () => [{label: 'Go to File…', key: 'Ctrl+P', run: () => palette('file')}, {label: 'Go to Line…', key: 'Ctrl+G', run: () => palette('line')}, {label: 'Next Tab', key: 'Ctrl+Tab', run: () => cycleTab(1)}, {label: 'Previous Tab', key: 'Ctrl+Shift+Tab', run: () => cycleTab(-1)}],
    AI: () => [{label: 'Ask About This File', key: 'Ctrl+L', run: () => runCmd('askFile')}, {label: 'Explain Selection', run: () => runCmd('explainSel')}, {label: 'New Chat', run: () => runCmd('newChat')}, {label: 'Review All Unsaved Edits', run: () => runCmd('reviewUnsaved')}, '-',
      {label: 'Choose Model…', key: 'Ctrl+Alt+M', run: () => openModelList()}, {label: 'Manage Models', run: () => showSide('models')}, {label: 'Model Library (Hugging Face)…', run: () => runCmd('library')}, {label: 'Model Lab: Which Model for Which Job', key: 'Ctrl+Shift+L', run: () => runCmd('lab')}, {label: 'Harness Advisor + Fine-tune', run: () => runCmd('labAdvise')}, '-',
      {label: (ST.settings.show_thinking === false ? 'Show' : 'Hide') + ' Model Thinking', run: () => runCmd('thinkToggle')}, {label: 'AI Live View', run: () => runCmd('aiLive')}, {label: 'Agent Terminal Behind 3D Views: ' + (ST.settings.agent_bg === false ? 'off' : 'on'), run: () => runCmd('agentBgToggle')}],
    Terminal: () => [{label: 'Show Terminal', key: 'Ctrl+`', run: () => runCmd('terminal')}, {label: 'New Terminal', key: 'Ctrl+Shift+`', run: () => runCmd('termNew')}, {label: 'Run Project Tests', run: () => runCmd('qaTests')}, '-',
      {label: 'Stop Running Command', key: 'Ctrl+C', run: () => runCmd('termStop')}, {label: 'Clear Terminal', run: () => runCmd('termClear')}],
    Help: () => [{label: 'Welcome', run: () => runCmd('welcome')}, {label: 'Keyboard Shortcuts', run: () => runCmd('shortcuts')}, {label: 'Explain Mode', key: 'F1', run: () => setExplain(!document.body.classList.contains('explain'))}, '-', {label: 'About Forge Studio', run: () => runCmd('about')}],
  };
  $('#menubar').innerHTML = Object.keys(MENUS).map(k => `<button data-m="${k}">${k}</button>`).join('');
  $('#menubar').addEventListener('mousedown', e => { const b = e.target.closest('button'); if (!b) return; e.preventDefault(); const was = b.classList.contains('on'); $$('#menubar>button').forEach(x => x.classList.remove('on')); if (was) { $('#menu').hidden = true; return; } b.classList.add('on'); const r = b.getBoundingClientRect(); menu(r.left, r.bottom + 2, MENUS[b.dataset.m]()); });
  $('#menubar').addEventListener('mouseover', e => { const b = e.target.closest('button'); if (!b || $('#menu').hidden || b.classList.contains('on')) return; $$('#menubar>button').forEach(x => x.classList.remove('on')); b.classList.add('on'); const r = b.getBoundingClientRect(); menu(r.left, r.bottom + 2, MENUS[b.dataset.m]()); });

  // ------------------------------------------------------------ activity bar + side bar
  const SIDES = {}; const ICONS = {
    explorer: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/></svg>',
    graph: '<svg viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="7" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.3 7.2 15.6 7M7.3 8.2l3.6 7.6M17 9.3l-3.8 6.6"/></svg>',
    city: '<svg viewBox="0 0 24 24"><path d="M12 3 21 8v8l-9 5-9-5V8z"/><path d="M12 13v8M3 8l9 5 9-5"/></svg>',
    chat: '<svg viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z"/><path d="M8 9.5h8M8 12.5h5"/></svg>',
    models: '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/></svg>',
    harness: '<svg viewBox="0 0 24 24"><path d="M12 2.5 20.5 7.5v9L12 21.5 3.5 16.5v-9z"/><circle cx="12" cy="12" r="3"/></svg>',
    qa: '<svg viewBox="0 0 24 24"><path d="M12 3 19 6v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/><path d="m9 12 2 2 4-4"/></svg>',
    library: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="6"/><rect x="4" y="14" width="16" height="6"/><path d="M7.5 7h.01M7.5 17h.01M11 7h6M11 17h6"/></svg>',
    terminal: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14"/><path d="m7 10 3 2-3 2M12.5 15h4.5"/></svg>',
    scm: '<svg viewBox="0 0 24 24"><circle cx="6" cy="5.5" r="2.2"/><circle cx="6" cy="18.5" r="2.2"/><circle cx="18" cy="8.5" r="2.2"/><path d="M6 7.7v8.6M18 10.7c0 4-6 3.2-11 6"/></svg>',
    lab: '<svg viewBox="0 0 24 24"><path d="M9.5 3h5M10.5 3v6L5 19.5a1.2 1.2 0 0 0 1 1.5h12a1.2 1.2 0 0 0 1-1.5L13.5 9V3"/><path d="M7.5 15h9"/></svg>',
    settings: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>'};
  function side(id, def) { SIDES[id] = def; }
  function drawActivity() {
    const top = ['explorer', 'search', 'scm', 'graph', 'city', 'qa', 'chat', 'models', 'lab', 'library', 'terminal', 'harness'];
    $('#activity').innerHTML = top.map(k => `<button data-a="${k}" data-tip="${k}" class="${(ST.side === k && !$('#side').classList.contains('hide')) || (k === 'chat' && !$('#chat').classList.contains('hide')) ? 'on' : ''}" aria-label="${k}">${ICONS[k]}${k === 'scm' && ST.gitCount ? '<span class="badge">' + (ST.gitCount > 99 ? '99+' : ST.gitCount) + '</span>' : ''}${k === 'harness' && ST.forge && ST.forge.online ? '<span class="badge">' + (ST.forge.projects || []).length + '</span>' : ''}${k === 'library' && ST.upd ? (ST.upd.updates.length ? '<span class="badge up">' + ST.upd.updates.length + '</span>' : ST.upd.new_models.length ? '<span class="newdot"></span>' : '') : ''}</button>`).join('')
      + `<div class="spacer"></div><button data-a="settings" data-tip="settings" class="${ST.side === 'settings' ? 'on' : ''}">${ICONS.settings}</button>`;
  }
  $('#activity').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return; const a = b.dataset.a;
    if (a === 'graph') return runCmd('graph'); if (a === 'city') return runCmd('city'); if (a === 'chat') return toggleChat();
    if (a === 'qa' || a === 'library' || a === 'lab') return runCmd(a); if (a === 'terminal') return ST.panel === 'terminal' && !$('#panel').classList.contains('hide') ? togglePanel(false) : runCmd('terminal');
    if (ST.side === a && !$('#side').classList.contains('hide')) toggleSide(); else showSide(a);
  });
  function showSide(id) { ST.side = id; $('#side').classList.remove('hide'); $('#sash-side').classList.remove('hide'); const d = SIDES[id]; $('#sidehead').innerHTML = `<span>${esc(d.title)}</span><span class="acts">${d.actions ? d.actions() : ''}</span>`; d.render($('#sidebody')); drawActivity(); }
  function refreshSide() { if (!$('#side').classList.contains('hide') && SIDES[ST.side]) showSide(ST.side); }
  function toggleSide() { $('#side').classList.toggle('hide'); $('#sash-side').classList.toggle('hide', $('#side').classList.contains('hide')); drawActivity(); resized(); }
  function togglePanel(on) { const p = $('#panel'); p.classList.toggle('hide', on === undefined ? !p.classList.contains('hide') : !on); $('#sash-panel').classList.toggle('hide', p.classList.contains('hide')); resized(); }
  function toggleChat(on) { const c = $('#chat'); c.classList.toggle('hide', on === undefined ? !c.classList.contains('hide') : !on); $('#sash-chat').classList.toggle('hide', c.classList.contains('hide')); drawActivity(); resized(); if (!c.classList.contains('hide')) { const t = $('#chat textarea'); if (t) t.focus(); } }
  function resized() { window.dispatchEvent(new Event('resize')); }

  // ------------------------------------------------------------ bottom panel
  function renderPanel() {
    const tabs = [['problems', 'PROBLEMS' + (ST.problems.length ? ` (${ST.problems.length})` : '')], ['output', 'OUTPUT'], ['terminal', 'TERMINAL']];
    const term = ST.panel === 'terminal' && Studio.term;
    $('#panelhead').innerHTML = tabs.map(([k, l]) => `<button class="pt ${ST.panel === k ? 'on' : ''}" data-p="${k}" data-tip="${k}">${l}</button>`).join('') + `<span class="acts">${term ? Studio.term.actions() : ''}<button class="iconbtn" data-pa="clear" data-tipt="Clear">⌫</button><button class="iconbtn" data-pa="close" data-tipt="Hide panel (Ctrl+J)">✕</button></span>`;
    const b = $('#panelbody'); b.classList.toggle('termhost', !!term);
    if (term) return Studio.term.render(b);
    if (ST.panel === 'output') { b.innerHTML = ST.logs.map(l => `<div class="logl ${l.kind}"><span class="ts">${l.ts}</span>  ${esc(l.msg)}</div>`).join('') || '<div class="dim">Nothing yet.</div>'; b.scrollTop = b.scrollHeight; }
    else b.innerHTML = ST.problems.map((p, i) => `<div class="logl err" style="cursor:pointer" data-pr="${i}">✕ ${esc(p.msg)} <span class="dim">${esc(p.rel)}:${p.line}</span></div>`).join('') || '<div class="dim">No problems found in the mapped workspaces.</div>';
  }
  $('#panelhead').addEventListener('click', e => { const t = e.target.closest('[data-p]'); if (t) { ST.panel = t.dataset.p; renderPanel(); } const a = e.target.closest('[data-pa]'); if (a) { if (a.dataset.pa === 'close') togglePanel(false); else { if (ST.panel === 'output') ST.logs = []; if (ST.panel === 'terminal' && Studio.term) Studio.term.clear(); renderPanel(); } } });
  $('#panelbody').addEventListener('click', e => { const p = e.target.closest('[data-pr]'); if (p) { const x = ST.problems[+p.dataset.pr]; Studio.openFile(x.path, x.line); } });

  // ------------------------------------------------------------ tabs + views
  function activeTab() { return ST.tabs.find(t => t.id === ST.active); }
  function openTab(t) {
    let ex = ST.tabs.find(x => x.id === t.id);
    if (!ex) {
      const pv = ST.tabs.find(x => x.preview && !x.dirty); if (t.preview && pv) closeTab(pv.id, true);
      ex = t; t.el = document.createElement('div'); t.el.className = 'view'; $('#views').appendChild(t.el); ST.tabs.push(t); if (t.mount) t.mount(t.el);
    } else if (!t.preview) ex.preview = false;
    activate(ex.id); return ex;
  }
  function activate(id) {
    const prev = activeTab(); if (prev && prev.id !== id && prev.onHide) prev.onHide();
    ST.active = id; ST.tabs.forEach(t => t.el.classList.toggle('on', t.id === id));
    const t = activeTab(); drawTabs(); drawCrumbs(); if (t && t.onShow) t.onShow(); drawStatus();
    $('#cmdlabel').textContent = t ? t.title + ' · Forge Studio' : 'Forge Studio';
  }
  async function closeTab(id, force) {
    const t = ST.tabs.find(x => x.id === id); if (!t) return;
    if (t.dirty && !force && !(await confirmBox('Close without saving?', `${t.title} has changes that are not saved.`, 'Close anyway', true))) return;
    if (t.onClose) t.onClose(); t.el.remove(); const i = ST.tabs.indexOf(t); ST.tabs.splice(i, 1);
    if (ST.active === id) { const n = ST.tabs[Math.min(i, ST.tabs.length - 1)]; if (n) activate(n.id); else { ST.active = null; drawTabs(); drawCrumbs(); drawStatus(); runCmd('welcome'); } } else drawTabs();
  }
  function cycleTab(d) { if (!ST.tabs.length) return; const i = ST.tabs.findIndex(t => t.id === ST.active); activate(ST.tabs[(i + d + ST.tabs.length) % ST.tabs.length].id); }
  function drawTabs() {
    $('#tabs').innerHTML = ST.tabs.map(t => `<div class="tab ${t.id === ST.active ? 'on' : ''} ${t.dirty ? 'dirty' : ''} ${t.preview ? 'preview' : ''}" data-id="${esc(t.id)}" data-tipt="${esc(t.path || t.title)}" draggable="true">
      <span class="ti fi ${t.lang || 'other'}">${t.icon || '▪'}</span><span class="tn">${esc(t.title)}</span><button class="tx" data-x="1" aria-label="Close"><span>✕</span></button></div>`).join('');
  }
  $('#tabs').addEventListener('mousedown', e => { const tb = e.target.closest('.tab'); if (!tb) return; if (e.button === 1) { e.preventDefault(); closeTab(tb.dataset.id); return; } if (e.target.closest('[data-x]')) return; activate(tb.dataset.id); });
  $('#tabs').addEventListener('click', e => { if (e.target.closest('[data-x]')) closeTab(e.target.closest('.tab').dataset.id); });
  $('#tabs').addEventListener('dblclick', e => { const tb = e.target.closest('.tab'); if (tb) { const t = ST.tabs.find(x => x.id === tb.dataset.id); t.preview = false; drawTabs(); } });
  $('#tabs').addEventListener('contextmenu', e => { const tb = e.target.closest('.tab'); if (!tb) return; e.preventDefault(); const id = tb.dataset.id, t = ST.tabs.find(x => x.id === id);
    menu(e.clientX, e.clientY, [{label: 'Close', key: 'Ctrl+W', run: () => closeTab(id)}, {label: 'Close Others', run: () => ST.tabs.filter(x => x.id !== id).forEach(x => closeTab(x.id))}, {label: 'Close All', run: () => [...ST.tabs].forEach(x => closeTab(x.id))}, '-',
      {label: 'Copy Path', disabled: !t.path, run: () => navigator.clipboard.writeText(t.path)}, {label: 'Show in Node Graph', disabled: !t.path, run: () => runCmd('graph', rootOf(t.path), rel(t.path))}, {label: 'Show in 3D', disabled: !t.path, run: () => runCmd('city', rootOf(t.path), rel(t.path))}, {label: 'Add to AI Context', disabled: !t.path, run: () => Studio.chatAttach(t.path)}]); });
  let dragTab = null;
  $('#tabs').addEventListener('dragstart', e => { const tb = e.target.closest('.tab'); dragTab = tb && tb.dataset.id; });
  $('#tabs').addEventListener('dragover', e => e.preventDefault());
  $('#tabs').addEventListener('drop', e => { const tb = e.target.closest('.tab'); if (!tb || !dragTab) return; const a = ST.tabs.findIndex(t => t.id === dragTab), b = ST.tabs.findIndex(t => t.id === tb.dataset.id); const [x] = ST.tabs.splice(a, 1); ST.tabs.splice(b, 0, x); drawTabs(); });
  function drawCrumbs() {
    const t = activeTab(); const c = $('#crumbs');
    if (!t) { c.innerHTML = ''; return; }
    const parts = t.crumbs ? t.crumbs() : (t.path ? [base(rootOf(t.path) || ''), ...rel(t.path).split('/')] : [t.title]);
    c.innerHTML = parts.map((p, i) => `<span class="${i === parts.length - 1 ? 'cur' : ''}">${esc(p)}</span>`).join('<span class="sep">›</span>');
  }

  // ------------------------------------------------------------ status bar
  const STATUS = {};
  function status(k, html) { STATUS[k] = html; drawStatus(); }
  function drawStatus() {
    const m = ST.models.find(x => x.id === ST.model) || {label: ST.model}; const ms = ST.mstatus;
    const t = activeTab();
    $('#statusbar').innerHTML = `<span class="si accent" data-tipt="Forge Studio">◆ STUDIO</span>
      <span class="si btn" data-s="explorer" data-tip="explorer">⌂ ${ST.roots.length} folder${ST.roots.length === 1 ? '' : 's'}</span>
      <span class="si btn" data-s="problems" data-tip="problems">✕ ${ST.problems.length}</span>
      <span class="si btn" data-s="forge" data-tip="forge_link"><span class="led ${ST.forge && ST.forge.online ? 'on' : 'off'}"></span> Harness Forge ${ST.forge && ST.forge.online ? 'online' : 'offline'}</span>
      ${ST.upd && ST.upd.updates.length ? `<span class="si btn upd" data-s="updates" data-tip="updates">⬆ ${ST.upd.updates.length} model update${ST.upd.updates.length > 1 ? 's' : ''}</span>` : ''}
      <span class="sp"></span>${t && t.statusRight ? t.statusRight() : ''}
      <span class="si btn" data-s="ollama" data-tip="ollama_srv"><span class="led ${ms.ollama ? 'on' : 'off'}"></span> Ollama ${ms.ollama ? (ms.running || []).map(r => r.name).join(', ') || 'idle' : 'off'}</span>
      <span class="si btn" data-s="model" data-tip="model"><span class="led ${m.provider === 'anthropic' ? 'cloud' : m.provider === 'ollama' ? 'on' : ''}"></span> ${esc(m.label)}</span>`;
  }
  $('#statusbar').addEventListener('click', e => { const s = e.target.closest('[data-s]'); if (!s) return; const k = s.dataset.s;
    if (k === 'problems') { ST.panel = 'problems'; togglePanel(true); renderPanel(); } else if (k === 'model') openModelList(); else if (k === 'ollama') showSide('models'); else if (k === 'forge') showSide('harness'); else if (k === 'updates') runCmd('library'); else showSide('explorer'); });

  // ------------------------------------------------------------ model picker (title bar dropdown)
  function drawModelPick() {
    const m = ST.models.find(x => x.id === ST.model) || ST.models[0] || {label: 'Offline demo', provider: 'mock'};
    $('#modelpick').innerHTML = `<button id="mpbtn" aria-haspopup="listbox"><span class="dot ${m.provider === 'anthropic' ? 'cloud' : m.provider === 'ollama' ? 'local' : 'mock'}"></span><span class="lbl">${esc(m.label)}</span><span class="car">▾</span></button>`;
    $('#mpbtn').onclick = openModelList;
  }
  function openModelList() {
    const old = $('.ddlist'); if (old) { old.remove(); return; }
    const L = document.createElement('div'); L.className = 'ddlist'; L.setAttribute('role', 'listbox');
    const grp = (name, list) => list.length ? `<div class="ddsec">${name}</div>` + list.map(m => `<div class="dditem ${m.id === ST.model ? 'sel' : ''} ${m.ready ? '' : 'off'}" data-m="${esc(m.id)}"><span class="dot ${m.provider === 'anthropic' ? 'cloud' : m.provider === 'ollama' ? 'local' : 'mock'}" style="width:8px;height:8px;border-radius:50%;display:inline-block"></span>${esc(m.label)}<span class="meta">${esc(m.detail || '')}${m.coder ? ' · code' : ''}</span></div>`).join('') : '';
    const ms = ST.mstatus;
    L.innerHTML = grp('On this PC · Ollama', ST.models.filter(m => m.provider === 'ollama')) + (ms.ollama ? '' : `<div class="ddfoot">Ollama is off. <a class="c" href="#" data-go="models">Start it in Models</a> to list local models.</div>`)
      + grp('Cloud · Claude', ST.models.filter(m => m.provider === 'anthropic')) + grp('Offline', ST.models.filter(m => m.provider === 'mock'))
      + `<div class="ddfoot">Local = free, private. Cloud = sends your question and attached files to Anthropic.${ms.claude_auth ? '' : ' Claude needs sign-in: run <code>ant auth login</code> in a terminal, or put ANTHROPIC_API_KEY in the Harness Forge .env.'}</div>`;
    $('#modelpick').appendChild(L);
    L.onclick = e => { const g = e.target.closest('[data-go]'); if (g) { e.preventDefault(); L.remove(); showSide('models'); return; } const it = e.target.closest('[data-m]'); if (!it) return; setModel(it.dataset.m); L.remove(); };
    setTimeout(() => document.addEventListener('mousedown', function h(e) { if (!e.target.closest('#modelpick')) { L.remove(); document.removeEventListener('mousedown', h); } }), 0);
  }
  function setModel(id) {
    const m = ST.models.find(x => x.id === id); if (m && !m.ready) toast(`${m.label}: ${m.detail || 'not ready'}`, 'err');
    ST.model = id; api('/api/settings', {model: id}).catch(() => {}); drawModelPick(); drawStatus(); if (Studio.chatModelChanged) Studio.chatModelChanged();
  }
  async function refreshModels() {
    try { const j = await api('/api/models'); ST.models = j.models; ST.mstatus = j.status; } catch (e) {}
    if (!ST.models.some(m => m.id === ST.model)) ST.model = 'mock';
    drawModelPick(); drawStatus(); if (Studio.chatModelChanged) Studio.chatModelChanged();
  }

  // ------------------------------------------------------------ sashes (resizable regions)
  function sash(id, target, axis, min, max, invert) {
    const s = $(id); s.addEventListener('mousedown', e => {
      e.preventDefault(); s.classList.add('drag'); const el = $(target), start = axis === 'x' ? e.clientX : e.clientY, size = axis === 'x' ? el.offsetWidth : el.offsetHeight;
      const mv = ev => { const d = (axis === 'x' ? ev.clientX : ev.clientY) - start; const v = Math.max(min, Math.min(max, size + (invert ? -d : d))); el.style[axis === 'x' ? 'width' : 'height'] = v + 'px'; resized(); };
      const up = () => { s.classList.remove('drag'); removeEventListener('mousemove', mv); removeEventListener('mouseup', up); };
      addEventListener('mousemove', mv); addEventListener('mouseup', up);
    });
  }
  sash('#sash-side', '#side', 'x', 180, 640); sash('#sash-chat', '#chat', 'x', 300, 900, true); sash('#sash-panel', '#panel', 'y', 80, 600, true);

  // ------------------------------------------------------------ graphs cache (shared by graph, 3D, palette, chat)
  async function graphFor(root, force) {
    if (!force && ST.graphs[root] && Date.now() - ST.graphs[root].at < 60000) return ST.graphs[root].g;
    const g = await api('/api/graph?root=' + encodeURIComponent(root)); ST.graphs[root] = {g, at: Date.now()};
    ST.problems = ST.problems.filter(p => p.root !== root).concat(g.problems.map(p => ({...p, root, rel: p.file, path: root + '\\' + p.file.replace(/\//g, '\\')})));
    renderPanel(); drawStatus(); return g;
  }

  // ------------------------------------------------------------ keyboard
  document.addEventListener('keydown', e => {
    const k = (e.ctrlKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + (e.key.length === 1 ? e.key.toUpperCase() : e.key);
    const map = {'Ctrl+P': () => palette('file'), 'Ctrl+Shift+P': () => palette('cmd'), 'F1': () => setExplain(!document.body.classList.contains('explain')), 'Ctrl+B': toggleSide, 'Ctrl+J': () => togglePanel(),
      'Ctrl+Alt+I': () => toggleChat(), 'Ctrl+L': () => runCmd('askFile'), 'Ctrl+S': () => runCmd('save'), 'Ctrl+W': () => runCmd('closeTab'), 'Ctrl+G': () => palette('line'), 'Ctrl+Shift+F': () => runCmd('searchView'),
      'Ctrl+Shift+E': () => showSide('explorer'), 'Ctrl+Shift+G': () => runCmd('graph'), 'Ctrl+Shift+#': () => runCmd('city'), 'Ctrl+Shift+3': () => runCmd('city'), 'Ctrl+,': () => runCmd('settings'), 'Ctrl+N': () => runCmd('newFile'),
      'Ctrl+`': () => runCmd('terminal'), 'Ctrl+Shift+~': () => runCmd('termNew'), 'Ctrl+Shift+Q': () => runCmd('qa'), 'Ctrl+Shift+H': () => showSide('scm'), 'Ctrl+Shift+L': () => runCmd('lab'),
      'Ctrl+Tab': () => cycleTab(1), 'Ctrl+Shift+Tab': () => cycleTab(-1), 'Ctrl+Alt+M': openModelList, 'Ctrl+F': () => runCmd('find')};
    if (map[k]) { e.preventDefault(); map[k](); }
    if (e.key === 'Escape') { $('#menu').hidden = true; const dl = $('.ddlist'); if (dl) dl.remove(); }
  });
  window.addEventListener('beforeunload', e => { if (ST.tabs.some(t => t.dirty)) { e.preventDefault(); e.returnValue = ''; } });

  // ------------------------------------------------------------ boot
  window.Studio = {ST, $, $$, esc, api, stream, sleep, base, rel, rootOf, fmtB, toast, log, dialog, confirmBox, prompt, menu, cmd, runCmd, palette, side, showSide, refreshSide,
    openTab, activate, closeTab, activeTab, drawTabs, drawCrumbs, drawStatus, status, togglePanel, toggleChat, renderPanel, graphFor, refreshModels, setModel, openModelList, drawActivity, setExplain};
  cmd('closeTab', 'Close Tab', () => ST.active && closeTab(ST.active), 'Ctrl+W', 'View');
  cmd('palette', 'Show All Commands', () => palette('cmd'), 'Ctrl+Shift+P', 'View');
  cmd('toggleSide', 'Toggle Side Bar', toggleSide, 'Ctrl+B', 'View'); cmd('togglePanel', 'Toggle Panel', () => togglePanel(), 'Ctrl+J', 'View'); cmd('toggleChat', 'Toggle AI Chat', () => toggleChat(), 'Ctrl+Alt+I', 'View');
  cmd('explain', 'Toggle Explain Mode', () => setExplain(!document.body.classList.contains('explain')), 'F1', 'Help');
  cmd('pickModel', 'Choose Model', openModelList, 'Ctrl+Alt+M', 'AI');
  $('#explainbtn').onclick = () => setExplain(!document.body.classList.contains('explain'));
  window.addEventListener('DOMContentLoaded', async () => {
    try { const s = await api('/api/state'); ST.settings = s.settings; ST.roots = s.settings.roots; ST.model = s.settings.model || 'mock'; document.documentElement.style.setProperty('--fs', (s.settings.font_size || 14) + 'px'); setExplain(s.settings.explain !== false); }
    catch (e) { toast('Studio server not reachable: ' + e.message, 'err'); }
    renderPanel(); drawActivity(); drawStatus(); const mr = refreshModels();  // the Ollama check can take ~1.5 s when it is off: don't hold the UI
    if (window.StudioBoot) for (const f of window.StudioBoot) await f();
    await mr;
    setInterval(() => fetch('/api/ping').catch(() => {}), 20000); fetch('/api/ping').catch(() => {});
    setInterval(refreshModels, 30000);
  });
})();
