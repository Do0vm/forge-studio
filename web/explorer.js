/* Explorer (workspace tree), Search, Welcome page, Open/Close folder. */
(function () {
  'use strict';
  const {ST, $, esc, api, toast, log, cmd, runCmd, side, showSide, refreshSide, openTab, menu, base, rel, rootOf, dialog, drawStatus, drawActivity} = Studio;
  const open = new Set(), kids = {}; let selPath = null;

  async function openFolder(path) {
    if (!path) {
      const pick = await new Promise(res => dialog(`<h2>Open folder</h2><p class="muted">Studio can read and save files only inside folders you open here.</p>
        <div class="label">BROWSE</div><div class="fbrowse"><div class="fbpath" id="fbpath"></div><div class="fblist" id="fblist"></div></div>
        <label class="field"><span>Or type a path</span><input type="text" id="pathin" placeholder="E:\\my-project"></label>
        ${ST.settings.recent && ST.settings.recent.length ? `<div class="label" style="margin-top:10px">Recent</div><div class="recent">${ST.settings.recent.map(r => `<div class="tr" data-r="${esc(r)}"><span class="fi dir">▣</span><span class="nm">${esc(r)}</span></div>`).join('')}</div>` : ''}
        <div class="acts"><button class="btn" data-close>Cancel</button><button class="btn pri" id="okbtn">Open</button></div>`, (el, close) => {
        const pin = el.querySelector('#pathin');
        const nav = async path => {
          let r; try { r = await api('/api/dirs?path=' + encodeURIComponent(path || '')); } catch (e) { return toast(e.message, 'err'); }
          if (r.path) pin.value = r.path;
          el.querySelector('#fbpath').innerHTML = (r.path ? `<button class="btn sm" data-fb="${esc(r.parent || '')}">↑ UP</button><span class="fbcur">${esc(r.path)}</span>${r.project ? '<span class="pill ok">PROJECT</span>' : ''}${r.openable ? '<button class="btn pri sm" id="fbopen">OPEN THIS FOLDER</button>' : '<span class="small dim">can\'t open a drive or system folder: go deeper</span>'}` : '<span class="fbcur">THIS PC</span>');
          el.querySelector('#fblist').innerHTML = r.dirs.map(d => `<div class="tr" data-fb="${esc(d.path)}"><span class="fi dir">▣</span><span class="nm">${esc(d.name)}</span></div>`).join('') || '<div class="empty">no sub-folders</div>';
          el.querySelectorAll('[data-fb]').forEach(x => x.onclick = () => nav(x.dataset.fb));
          const o = el.querySelector('#fbopen'); if (o) o.onclick = () => { close(); res(r.path); };
        };
        let start = (ST.settings.recent && ST.settings.recent[0] && ST.settings.recent[0].replace(/[\\/][^\\/]+[\\/]?$/, '')) || '';
        if (/^[A-Za-z]:$/.test(start)) start += '\\';
        nav(start);
        el.querySelector('#okbtn').onclick = () => { const v = el.querySelector('#pathin').value.trim(); close(); res(v || null); };
        el.querySelector('#pathin').onkeydown = e => { if (e.key === 'Enter') el.querySelector('#okbtn').click(); };
        el.querySelectorAll('[data-r]').forEach(d => d.onclick = () => { close(); res(d.dataset.r); });
      }));
      path = pick; if (!path) return;
    }
    try {
      const r = await api('/api/ws/open', {path}); ST.roots = r.roots; ST.settings.recent = [r.root, ...(ST.settings.recent || []).filter(x => x.toLowerCase() !== r.root.toLowerCase())].slice(0, 12);
      open.add(r.root.toLowerCase()); ST.fileIndex = null; log('opened folder ' + r.root, 'ok'); showSide('explorer'); drawStatus();
      Studio.graphFor(r.root).catch(() => {});
      return r.root;
    } catch (e) { toast(e.message, 'err'); }
  }
  async function closeFolder(path) {
    if (!path) { if (!ST.roots.length) return; path = ST.roots.length === 1 ? ST.roots[0] : await new Promise(res => Studio.menu(innerWidth / 2 - 120, 120, ST.roots.map(r => ({label: r, run: () => res(r)})))); }
    const r = await api('/api/ws/close', {path}); ST.roots = r.roots; ST.fileIndex = null; delete ST.graphs[path]; ST.problems = ST.problems.filter(p => p.root !== path); refreshSide(); drawStatus(); Studio.renderPanel();
  }

  async function children(p) { if (!kids[p]) { const j = await api('/api/tree?path=' + encodeURIComponent(p)); kids[p] = j.items; } return kids[p]; }
  async function renderTree(el) {
    if (!ST.roots.length) {
      el.innerHTML = `<div class="pad"><p class="muted">No folder open yet. Studio only reads and saves inside folders you open.</p><button class="btn pri full" id="ofbtn">Open Folder</button>
        ${ST.forge && ST.forge.online ? '<p class="muted small" style="margin-top:12px">Or open a Harness Forge agent project from the HARNESS view.</p>' : ''}</div>`;
      $('#ofbtn', el).onclick = () => openFolder(); return;
    }
    let html = '';
    async function walk(p, depth) {
      for (const it of await children(p)) {
        const k = it.path.toLowerCase(), isOpen = open.has(k);
        html += `<div class="tr ${selPath === k ? 'sel' : ''} ${it.secret ? 'secret' : ''}" style="padding-left:${8 + depth * 14}px" data-p="${esc(it.path)}" data-d="${it.dir ? 1 : ''}" ${it.secret ? 'data-tipt="Looks like a secrets file: never sent to the AI"' : ''}>
          <span class="tw">${it.dir ? (isOpen ? '▾' : '▸') : ''}</span><span class="fi ${it.dir ? 'dir' : (it.lang || 'other')}">${it.dir ? '▣' : (Studio.ICON[it.lang] || '·')}</span><span class="nm">${esc(it.name)}</span>${it.secret ? '<span class="ex">secret</span>' : ''}</div>`;
        if (it.dir && isOpen) await walk(it.path, depth + 1);
      }
    }
    for (const r of ST.roots) {
      const k = r.toLowerCase(); if (!open.size && ST.roots.length === 1) open.add(k);
      html += `<div class="tr root" data-p="${esc(r)}" data-d="1" data-root="1" data-tipt="${esc(r)}"><span class="tw">${open.has(k) ? '▾' : '▸'}</span><span class="nm">${esc(base(r))}</span>
        <span class="ex"><button class="iconbtn" data-ra="graph" data-tip="graph">⬡</button><button class="iconbtn" data-ra="city" data-tip="city">◈</button></span></div>`;
      if (open.has(k)) { try { await walk(r, 1); } catch (e) { html += `<div class="empty r">${esc(e.message)}</div>`; } }
    }
    el.innerHTML = `<div class="tree">${html}</div>`;
  }
  side('explorer', {title: 'Explorer', actions: () => `<button class="iconbtn" data-x="newfile" data-tipt="New file (Ctrl+N)">＋</button><button class="iconbtn" data-x="open" data-tipt="Open folder">▣</button><button class="iconbtn" data-x="refresh" data-tipt="Refresh">⟳</button><button class="iconbtn" data-x="collapse" data-tipt="Collapse all">⊟</button>`,
    render: renderTree});
  $('#sidehead').addEventListener('click', e => { const b = e.target.closest('[data-x]'); if (!b) return; const x = b.dataset.x;
    if (x === 'open') openFolder(); else if (x === 'newfile') runCmd('newFile'); else if (x === 'refresh') { Object.keys(kids).forEach(k => delete kids[k]); refreshSide(); } else if (x === 'collapse') { open.clear(); refreshSide(); }
    else if (x === 'clearsearch') { $('#sq').value = ''; doSearch(); } });
  $('#sidebody').addEventListener('click', async e => {
    if (ST.side !== 'explorer') return;
    const ra = e.target.closest('[data-ra]'); if (ra) { const p = ra.closest('[data-p]').dataset.p; runCmd(ra.dataset.ra, p); return; }
    const row = e.target.closest('.tr[data-p]'); if (!row) return; const p = row.dataset.p, k = p.toLowerCase(); selPath = k;
    if (row.dataset.d) { open.has(k) ? open.delete(k) : open.add(k); renderTree($('#sidebody')); }
    else { Studio.openFile(p, null, {preview: true}); renderTree($('#sidebody')); }
  });
  $('#sidebody').addEventListener('dblclick', e => { if (ST.side !== 'explorer') return; const row = e.target.closest('.tr[data-p]'); if (row && !row.dataset.d) Studio.openFile(row.dataset.p); });
  $('#sidebody').addEventListener('contextmenu', e => {
    if (ST.side !== 'explorer') return; const row = e.target.closest('.tr[data-p]'); if (!row) return; e.preventDefault(); const p = row.dataset.p, isDir = !!row.dataset.d;
    const items = isDir ? [{label: 'New File Here…', run: async () => { const n = await Studio.prompt('New file', 'Name', '', 'module.py'); if (n && !/[\\/]\.\./.test(n)) Studio.openFile(p + '\\' + n.replace(/\//g, '\\'), null, {create: true}); }},
      {label: 'Node Graph of This Folder', run: () => runCmd('graph', rootOf(p) || p, rel(p) + '/')}, {label: '3D View', run: () => runCmd('city', rootOf(p) || p)}, '-',
      {label: 'Copy Path', run: () => navigator.clipboard.writeText(p)}, ...(row.dataset.root ? ['-', {label: 'Close Folder', run: () => closeFolder(p)}] : [])]
      : [{label: 'Open', run: () => Studio.openFile(p)}, {label: 'Add to AI Context', run: () => Studio.chatAttach(p)}, {label: 'Ask AI About This File', run: () => { Studio.chatAttach(p); Studio.toggleChat(true); }}, '-',
        {label: 'Show in Node Graph', run: () => runCmd('graph', rootOf(p), rel(p))}, {label: 'Show in 3D', run: () => runCmd('city', rootOf(p), rel(p))}, '-', {label: 'Copy Path', run: () => navigator.clipboard.writeText(p)}, {label: 'Copy Relative Path', run: () => navigator.clipboard.writeText(rel(p))}];
    menu(e.clientX, e.clientY, items);
  });

  // ------------------------------------------------------------ search
  let sT = 0, lastQ = '';
  function doSearch() {
    const q = $('#sq') ? $('#sq').value : ''; lastQ = q; const out = $('#sres'); if (!out) return;
    clearTimeout(sT); if (q.length < 2) { out.innerHTML = '<div class="empty">Type at least 2 characters.</div>'; return; }
    sT = setTimeout(async () => {
      out.innerHTML = '<div class="empty">Searching…</div>'; let html = '', total = 0;
      for (const r of ST.roots) {
        try { const j = await api(`/api/search?root=${encodeURIComponent(r)}&q=${encodeURIComponent(q)}&case=${$('#scase').checked ? 1 : ''}`); total += j.results.length;
          const by = {}; j.results.forEach(x => (by[x.rel] = by[x.rel] || []).push(x));
          html += Object.entries(by).map(([f, xs]) => `<div class="tr" style="padding-left:10px"><span class="fi ${Studio.langOf(f)}">${Studio.ICON[Studio.langOf(f)] || '·'}</span><span class="nm">${esc(base(f))}</span><span class="ex">${esc(f.split('/').slice(0, -1).join('/'))} · ${xs.length}</span></div>`
            + xs.map(x => `<div class="tr" style="padding-left:34px" data-sp="${esc(x.path)}" data-sl="${x.line}"><span class="nm small" style="font-family:var(--mono)">${hlq(x.text.trim(), q)}</span><span class="ex">${x.line}</span></div>`).join('')).join('');
          if (j.truncated) html += '<div class="empty">More results not shown: narrow the search.</div>';
        } catch (e) { html += `<div class="empty r">${esc(e.message)}</div>`; }
      }
      out.innerHTML = `<div class="pad small muted">${total} result${total === 1 ? '' : 's'}</div>` + (html || '<div class="empty">Nothing found.</div>');
    }, 250);
  }
  const hlq = (t, q) => { const i = t.toLowerCase().indexOf(q.toLowerCase()); return i < 0 ? esc(t) : esc(t.slice(0, i)) + `<mark style="background:var(--yd);color:var(--y)">${esc(t.slice(i, i + q.length))}</mark>` + esc(t.slice(i + q.length)); };
  side('search', {title: 'Search', actions: () => `<button class="iconbtn" data-x="clearsearch" data-tipt="Clear">⌫</button>`, render(el) {
    el.innerHTML = `<div class="pad"><input type="search" id="sq" placeholder="Search in open folders" style="width:100%" value="${esc(lastQ)}"><label class="small muted" style="display:flex;gap:6px;margin-top:6px"><input type="checkbox" id="scase"> Match case</label></div><div id="sres"></div>`;
    $('#sq').oninput = doSearch; $('#scase').onchange = doSearch; $('#sq').focus(); if (lastQ) doSearch();
    $('#sres').onclick = e => { const r = e.target.closest('[data-sp]'); if (r) Studio.openFile(r.dataset.sp, +r.dataset.sl, {preview: true}); };
  }});

  // ------------------------------------------------------------ welcome
  function welcome() {
    openTab({id: 'welcome', title: 'Welcome', icon: '◆', crumbs: () => ['Forge Studio', 'Welcome'], mount(el) { el.innerHTML = '<div class="welcome"></div>'; }, onShow() { drawWelcome(this.el.firstChild); }});
  }
  function drawWelcome(el) {
    const f = ST.forge || {}; const m = ST.models.find(x => x.id === ST.model) || {};
    el.innerHTML = `<div class="label">FORGE STUDIO · LOCAL AI CODE WORKSPACE</div><h1>See your code. <b>Ask about it.</b> Change it safely.</h1>
      <div class="sub">Node graphs and a 3D map of any project, an AI chat that can switch between local Ollama models and Claude, and a direct line to Harness Forge OS.</div>
      <div class="wgrid">
        <div class="wcard" data-w="open"><div class="wi">▣</div><h3>Open a folder</h3><p>Studio reads and saves only inside folders you open.</p></div>
        <div class="wcard" data-w="graph"><div class="wi">⬡</div><h3>Node graph</h3><p>Files and imports, or functions and calls. Click a node to jump to the code.</p></div>
        <div class="wcard" data-w="city"><div class="wi">◈</div><h3>3D architecture</h3><p>A city of your code: towers by size, districts by folder, arcs by imports.</p></div>
        <div class="wcard" data-w="chat"><div class="wi">✦</div><h3>Ask the AI</h3><p>Now using <b>${esc(m.label || 'offline demo')}</b>. Edits come back as diffs you approve.</p></div>
        <div class="wcard" data-w="models"><div class="wi">▤</div><h3>Models</h3><p>${ST.mstatus.ollama ? `${(ST.mstatus.local || []).length} local models ready.` : 'Ollama is off: start it when you need it.'}</p></div>
        <div class="wcard" data-w="harness"><div class="wi">⬢</div><h3>Harness Forge</h3><p class="wforge">${!ST.forge ? 'Checking…' : f.online ? `${(f.projects || []).length} agent projects. Open one, run its tests.` : 'Offline. Launch it from the HARNESS view.'}</p></div>
      </div>
      ${ST.settings.recent && ST.settings.recent.length ? `<div class="label" style="margin:26px 0 6px">RECENT</div><div class="recent">${ST.settings.recent.slice(0, 8).map(r => `<div class="tr" data-r="${esc(r)}"><span class="fi dir">▣</span><span class="nm">${esc(base(r))}</span><span class="ex">${esc(r)}</span></div>`).join('')}</div>` : ''}
      <div class="label" style="margin:26px 0 6px">KEYS</div><div class="kv" style="max-width:520px">${[['Ctrl+P', 'Go to file'], ['Ctrl+Shift+P', 'All commands'], ['Ctrl+L', 'Ask AI about this file'], ['Ctrl+Shift+G', 'Node graph'], ['Ctrl+Shift+3', '3D architecture'], ['Ctrl+Alt+M', 'Switch model'], ['F1', 'Explain mode (hover help)']].map(([k, d]) => `<span><kbd>${k}</kbd></span><span>${d}</span>`).join('')}</div>`;
    el.onclick = e => { const w = e.target.closest('[data-w]'); if (w) { const a = w.dataset.w; if (a === 'open') openFolder(); else if (a === 'chat') Studio.toggleChat(true); else if (a === 'models' || a === 'harness') showSide(a); else runCmd(a); }
      const r = e.target.closest('[data-r]'); if (r) openFolder(r.dataset.r); };
  }
  cmd('openFolder', 'Open Folder…', () => openFolder(), 'Ctrl+K Ctrl+O', 'File');
  cmd('closeFolder', 'Close Folder…', () => closeFolder(), '', 'File');
  cmd('searchView', 'Find in Files', () => showSide('search'), 'Ctrl+Shift+F', 'Edit');
  cmd('welcome', 'Welcome', welcome, '', 'Help');
  cmd('shortcuts', 'Keyboard Shortcuts', () => dialog(`<h2>Keyboard shortcuts</h2><div class="kv">${[['Ctrl+P', 'Go to file'], ['Ctrl+Shift+P', 'Command palette'], ['Ctrl+G', 'Go to line'], ['Ctrl+S', 'Save'], ['Ctrl+W', 'Close tab'], ['Ctrl+Tab', 'Next tab'], ['Ctrl+F', 'Find'], ['Ctrl+Shift+F', 'Find in files'], ['Ctrl+/', 'Toggle comment'], ['Tab / Shift+Tab', 'Indent / outdent'], ['Ctrl+B', 'Side bar'], ['Ctrl+J', 'Panel'], ['Ctrl+Alt+I', 'AI chat'], ['Ctrl+L', 'Ask AI about this file'], ['Ctrl+Alt+M', 'Switch model'], ['Ctrl+Shift+G', 'Node graph'], ['Ctrl+Shift+3', '3D architecture'], ['F1', 'Explain mode']].map(([k, d]) => `<span><kbd>${k}</kbd></span><span>${d}</span>`).join('')}</div><div class="acts"><button class="btn pri" data-close>Close</button></div>`), '', 'Help');
  cmd('about', 'About Forge Studio', () => dialog(`<h2>Forge Studio</h2><p class="muted">Local AI code workspace with node graphs, 3D architecture views and a model switcher. Python standard library server on 127.0.0.1; no telemetry. Companion to Harness Forge OS.</p><div class="acts"><button class="btn pri" data-close>OK</button></div>`), '', 'Help');
  (window.StudioBoot = window.StudioBoot || []).push(async () => {
    showSide('explorer'); welcome();
    const u = new URL(location.href); const want = u.searchParams.get('open');
    if (want) { history.replaceState(null, '', '/'); if (await Studio.confirmBox('Open this folder?', `A link asked Forge Studio to open:\n${want}`, 'Open folder')) openFolder(want); }
  });
  Object.assign(Studio, {openFolder, closeFolder});
})();
