/* Side panels: Models (Ollama manager + Claude status), Harness Forge link, Settings. */
(function () {
  'use strict';
  const {ST, $, esc, api, stream, toast, log, side, showSide, refreshSide, cmd, confirmBox, fmtB, setModel, refreshModels, drawStatus, drawActivity} = Studio;
  const SUGGEST = [['qwen2.5-coder:7b', 'code, 4.7 GB'], ['qwen3:8b', 'general + code, 5.2 GB'], ['llama3.1:8b', 'general, 4.9 GB'], ['qwen2.5-coder:1.5b', 'tiny, fast, 1 GB']];
  let pulling = null;

  // ------------------------------------------------------------ MODELS
  side('models', {title: 'Models', actions: () => `<button class="iconbtn" data-mx="refresh" data-tipt="Refresh">⟳</button>`, async render(el) {
    await refreshModels(); const s = ST.mstatus;
    el.innerHTML = `
      <div class="pad" style="padding-bottom:0"><button class="btn pri" style="width:100%" data-lib="1" data-tip="library">▤ Open model library (Hugging Face)</button>
        <div class="small dim" style="margin-top:4px">Search, install, update and replace local models; see sizes, disk and what fits this PC.</div></div>
      <div class="sect"><h4 data-tip="ollama_srv"><span class="car">▾</span>OLLAMA · ON THIS PC</h4><div class="sb">
        <div class="card ${s.ollama ? 'hl' : ''}"><div class="row"><span class="pill ${s.ollama ? 'ok' : 'bad'}">${s.ollama ? 'running' : 'off'}</span>${s.ollama_version ? `<span class="small muted">v${esc(s.ollama_version)}</span>` : ''}
          ${s.started_by_studio ? '<span class="pill c">started by Studio</span>' : ''}<span style="flex:1"></span>
          ${s.ollama ? (s.started_by_studio ? '<button class="btn sm danger" data-mx="stop">Stop</button>' : '') : `<button class="btn pri sm" data-mx="start" ${s.ollama_exe ? '' : 'disabled'}>Start</button>`}</div>
          <div class="small muted" style="margin-top:6px">${s.ollama ? (s.started_by_studio ? 'Studio stops it when you press Stop or close Studio.' : 'Started outside Studio, so Studio leaves it running.') : s.ollama_exe ? 'Not running. Nothing starts on its own: press Start when you need a local model.' : 'ollama.exe not found: install Ollama or set its path in Settings.'}</div></div>
        ${s.ollama && (s.running || []).length ? `<div class="pad label">IN MEMORY NOW</div>${s.running.map(r => `<div class="tr" style="padding-left:14px"><span class="fi g">●</span><span class="nm">${esc(r.name)}</span><span class="ex">${fmtB(r.vram)} GPU</span><button class="btn link" data-unload="${esc(r.name)}" data-tip="unload">Unload</button></div>`).join('')}` : ''}
        ${s.ollama ? `<div class="pad label">DOWNLOADED (${(s.local || []).length})</div>${(s.local || []).map(m => `<div class="tr ${ST.model === 'ollama/' + m.name ? 'sel' : ''}" style="padding-left:14px;height:auto;padding-top:4px;padding-bottom:4px">
            <span class="fi ${m.embed ? 'dim' : 'g'}">${m.embed ? '≡' : '◆'}</span><span class="nm">${esc(m.name)}<div class="small dim">${esc([m.params, m.quant, fmtB(m.size)].filter(Boolean).join(' · '))}${m.embed ? ' · embeddings (search), not chat' : ''}</div></span>
            <span class="ex">${m.embed ? '' : `<button class="btn link" data-use="ollama/${esc(m.name)}">Use</button>`} <button class="btn link" data-del="${esc(m.name)}" style="border-color:rgba(255,90,103,.5);color:var(--r)">Delete</button></span></div>`).join('') || '<div class="empty">No models yet. Download one below.</div>'}
          <div class="pad"><div class="label" data-tip="pull">DOWNLOAD A MODEL</div><div class="row" style="margin-top:6px"><input type="text" id="pullname" placeholder="e.g. qwen2.5-coder:7b" style="flex:1"><button class="btn pri sm" id="pullbtn" ${pulling ? 'disabled' : ''}>Download</button></div>
            <div style="margin-top:6px">${SUGGEST.map(([n, d]) => `<div class="tr" data-sug="${n}" style="padding-left:4px"><span class="fi c">+</span><span class="nm">${n}</span><span class="ex">${d}</span></div>`).join('')}</div>
            <div id="pullprog" ${pulling ? '' : 'hidden'}><div class="small muted" id="pullst">${pulling ? esc(pulling.status) : ''}</div><div class="progress"><i id="pullbar" style="width:${pulling ? pulling.pct : 0}%"></i></div><button class="btn sm" id="pullstop" style="margin-top:6px">Cancel</button></div>
            <p class="small dim">Downloads from the Ollama library (several GB). 7-8B models suit an 8 GB GPU.</p></div>` : ''}
      </div></div>
      <div class="sect"><h4 data-tip="cloud"><span class="car">▾</span>CLAUDE · CLOUD</h4><div class="sb"><div class="card">
        <div class="row"><span class="pill ${s.claude_sdk ? 'ok' : 'bad'}">SDK ${s.claude_sdk ? 'found' : 'missing'}</span><span class="pill ${s.claude_auth ? 'ok' : 'warn'}">${s.claude_auth ? 'signed in' : 'not signed in'}</span></div>
        <div class="small muted" style="margin-top:6px">${!s.claude_sdk ? 'Studio uses the anthropic package from the Harness Forge pylib folder (Settings).' : s.claude_auth ? 'Ready. Claude models are in the model dropdown.' : 'Sign in from a terminal: <code>ant auth login</code>, or put ANTHROPIC_API_KEY in the Harness Forge .env file. Never paste a key into a chat.'}</div>
        <div class="small muted" style="margin-top:6px">Cloud models send your question and the attached code to Anthropic. Use a local model for code you can't share.</div></div></div></div>`;
    el.onclick = async e => {
      const h = e.target.closest('.sect>h4'); if (h) { h.parentElement.classList.toggle('closed'); return; }
      if (e.target.closest('[data-lib]')) return Studio.runCmd('library');
      const u = e.target.closest('[data-use]'); if (u) { setModel(u.dataset.use); toast('Chat now uses ' + u.dataset.use.split('/')[1]); refreshSide(); return; }
      const ul = e.target.closest('[data-unload]'); if (ul) { await api('/api/ollama/unload', {name: ul.dataset.unload}).catch(er => toast(er.message, 'err')); log('unloaded ' + ul.dataset.unload); refreshSide(); return; }
      const d = e.target.closest('[data-del]'); if (d) { if (await confirmBox('Delete model?', `Remove ${d.dataset.del} from this PC? You can download it again later.`, 'Delete', true)) { await api('/api/ollama/delete', {name: d.dataset.del}).catch(er => toast(er.message, 'err')); log('deleted model ' + d.dataset.del, 'warn'); refreshSide(); } return; }
      const sg = e.target.closest('[data-sug]'); if (sg) { $('#pullname').value = sg.dataset.sug; return; }
      if (e.target.id === 'pullbtn') pull($('#pullname').value.trim());
      if (e.target.id === 'pullstop' && pulling) pulling.ctl.abort();
    };
  }});
  $('#sidehead').addEventListener('click', async e => { const b = e.target.closest('[data-mx]'); if (!b) return; const x = b.dataset.mx; if (x === 'refresh') refreshSide(); });
  $('#sidebody').addEventListener('click', async e => {
    const b = e.target.closest('[data-mx]'); if (!b || ST.side !== 'models') return;
    b.disabled = true;
    try { const r = await api('/api/ollama/' + b.dataset.mx, {}); toast(r.note || (b.dataset.mx === 'start' ? 'Ollama started' : 'Ollama stopped'), r.ok === false ? 'err' : ''); log('ollama ' + b.dataset.mx + ': ' + (r.note || 'ok')); }
    catch (er) { toast(er.message, 'err'); }
    await refreshModels(); refreshSide();
  });
  async function pull(name) {
    if (!name) return toast('Type a model name', 'err');
    const ctl = new AbortController(); pulling = {name, status: 'starting…', pct: 0, ctl}; refreshSide(); log('downloading ' + name);
    try {
      await stream('/api/ollama/pull', {name}, ev => {
        if (ev.error) throw new Error(ev.error);
        pulling.status = ev.status + (ev.total ? ` · ${fmtB(ev.completed || 0)} / ${fmtB(ev.total)}` : ''); pulling.pct = ev.total ? Math.round((ev.completed || 0) / ev.total * 100) : pulling.pct;
        const st = $('#pullst'), bar = $('#pullbar'); if (st) st.textContent = pulling.status; if (bar) bar.style.width = pulling.pct + '%';
      }, ctl.signal);
      toast(name + ' downloaded'); log('downloaded ' + name, 'ok');
    } catch (e) { if (e.name !== 'AbortError') { toast('Download failed: ' + e.message, 'err'); log('download failed: ' + e.message, 'err'); } else log('download cancelled'); }
    pulling = null; await refreshModels(); if (ST.side === 'models') refreshSide();
  }

  // ------------------------------------------------------------ HARNESS FORGE
  async function forgeRefresh() {
    try { ST.forge = await api('/api/forge/status'); } catch (e) { ST.forge = {online: false}; }
    drawStatus(); drawActivity(); const f = ST.forge;
    document.querySelectorAll('.wforge').forEach(p => p.textContent = f.online ? `${(f.projects || []).length} agent projects. Open one, run its tests.` : 'Offline. Launch it from the HARNESS view.');
    return f;
  }
  side('harness', {title: 'Harness Forge', actions: () => `<button class="iconbtn" data-hx="refresh" data-tipt="Refresh">⟳</button>`, async render(el) {
    el.innerHTML = '<div class="empty">Checking Harness Forge…</div>'; const f = await forgeRefresh();
    el.innerHTML = `<div class="sect"><h4 data-tip="forge_link"><span class="car">▾</span>CONNECTION</h4><div class="sb"><div class="card ${f.online ? 'hl' : ''}">
        <div class="row"><span class="pill ${f.online ? 'ok' : 'bad'}">${f.online ? 'online' : 'offline'}</span><span class="small muted">${esc(f.url || '')}</span></div>
        <div class="small muted" style="margin-top:6px">${f.dir_ok ? 'Folder: ' + esc(f.dir) : 'Harness Forge folder not found: set it in Settings.'}</div>
        <div class="row" style="margin-top:8px">${f.online ? '<button class="btn pri sm" data-hx="openforge">Open Harness Forge</button>' : `<button class="btn pri sm" data-hx="launch" ${f.dir_ok ? '' : 'disabled'}>Launch Harness Forge</button>`}</div></div></div></div>
      <div class="sect"><h4><span class="car">▾</span>AGENT PROJECTS (${(f.projects || []).length})</h4><div class="sb">
        ${f.online ? (f.projects || []).map(p => `<div class="card" style="padding:8px 10px"><div class="row"><b style="flex:1">${esc(p.name)}</b><span class="pill">${esc(p.provider || '')}</span></div>
          <div class="small muted">${esc(p.template || 'custom')} · ${p.traces || 0} traces</div>
          <div class="row" style="margin-top:6px"><button class="btn link" data-hp="${esc(p.slug)}" data-a="open">Open code</button><button class="btn link" data-hp="${esc(p.slug)}" data-a="graph">Graph</button><button class="btn link" data-hp="${esc(p.slug)}" data-a="city">3D</button><button class="btn link" data-hp="${esc(p.slug)}" data-a="evals" data-tip="evals">Run tests</button></div>
          <div class="evres small" id="ev-${esc(p.slug)}"></div></div>`).join('') || '<div class="empty">No projects yet. Forge one from a template in Harness Forge.</div>' : '<div class="empty">Launch Harness Forge to see its agent projects.</div>'}
      </div></div>
      <div class="sect"><h4><span class="car">▾</span>STUDIO'S OWN GUARDRAILS</h4><div class="sb"><div class="card"><div class="kv">
        <span>Read files</span><span class="g">only folders you open</span><span>AI context</span><span class="g">files you attach · secrets masked</span><span>Secret files</span><span class="r">never sent (.env, keys)</span>
        <span>AI edits</span><span class="y">proposals: you review a diff</span><span>Write to disk</span><span class="y">only when you save</span><span>Run commands</span><span class="r">AI can't: no tools</span>
        <span>Network</span><span>model provider · Hugging Face when you search or install</span><span>Ollama</span><span>starts only on request</span>
        <span>Terminal</span><span class="y">yours only: the AI can't use it</span><span>Thinking</span><span>shown as the model streams it</span></div>
        <p class="small muted" style="margin-bottom:0">The same allow / ask / deny idea as a Harness Forge agent, applied to the Studio assistant.</p></div></div></div>`;
    el.onclick = async e => {
      const h = e.target.closest('.sect>h4'); if (h) { h.parentElement.classList.toggle('closed'); return; }
      const b = e.target.closest('[data-hx]'); if (b) { if (b.dataset.hx === 'openforge') window.open(f.url + '/', '_blank'); if (b.dataset.hx === 'launch') { b.disabled = true; b.textContent = 'Starting…'; try { const r = await api('/api/forge/launch', {}); toast(r.ok ? 'Harness Forge started' : r.note); log('launched Harness Forge'); } catch (er) { toast(er.message, 'err'); } refreshSide(); } return; }
      const p = e.target.closest('[data-hp]'); if (!p) return; const slug = p.dataset.hp, a = p.dataset.a;
      if (a === 'evals') return runEvals(slug);
      try { const r = await api('/api/forge/open-project', {name: slug}); ST.roots = ST.roots.some(x => x.toLowerCase() === r.root.toLowerCase()) ? ST.roots : [...ST.roots, r.root]; ST.fileIndex = null; drawStatus();
        if (a === 'open') { showSide('explorer'); Studio.openFolder(r.root); } else Studio.runCmd(a, r.root); } catch (er) { toast(er.message, 'err'); }
    };
  }});
  $('#sidehead').addEventListener('click', e => { const b = e.target.closest('[data-hx]'); if (b && b.dataset.hx === 'refresh') refreshSide(); });
  async function runEvals(slug) {
    const box = $('#ev-' + CSS.escape(slug)); if (box) box.innerHTML = '<div class="progress" style="margin-top:6px"><i style="width:30%"></i></div><span class="muted">running behaviour tests with the free mock model…</span>';
    log(`Harness Forge: running tests for ${slug}`); Studio.togglePanel(true); ST.panel = 'output'; Studio.renderPanel();
    try {
      const {sid} = await api('/api/forge/evals', {name: slug}); let since = 0, res = null;
      for (let i = 0; i < 400; i++) {
        await Studio.sleep(700); const r = await api(`/api/forge/events?sid=${encodeURIComponent(sid)}&since=${since}`); since += r.events.length;
        if (r.done) { res = r.evals; break; }
      }
      const list = Array.isArray(res) ? res : (res && (res.results || [])) || []; const pass = list.filter(x => x.pass).length;
      list.forEach(x => log(`  ${x.pass ? '✓' : '✕'} ${x.name}${x.pass ? '' : ' · ' + JSON.stringify(x.fails || '')}`, x.pass ? 'ok' : 'err'));
      const ok = list.length && pass === list.length; log(`Harness Forge: ${slug} tests ${pass}/${list.length} passed`, ok ? 'ok' : 'err');
      if (box) box.innerHTML = `<div class="note ${ok ? '' : 'bad'}" style="margin-top:6px">${pass}/${list.length} tests passed${ok ? '' : ': see OUTPUT'}</div>`;
    } catch (e) { if (box) box.innerHTML = `<div class="note bad">${esc(e.message)}</div>`; log('tests failed to run: ' + e.message, 'err'); }
  }

  // ------------------------------------------------------------ SETTINGS
  side('settings', {title: 'Settings', render(el) {
    const s = ST.settings; const f = (k, label, hint, type) => `<label class="field"><span>${label}</span><input type="${type || 'text'}" data-k="${k}" value="${esc(s[k] ?? '')}">${hint ? `<span class="small dim">${hint}</span>` : ''}</label>`;
    el.innerHTML = `<div class="pad"><div class="label">HARNESS FORGE</div>${f('forge_dir', 'Harness Forge folder', 'Where START.bat lives (for Launch and agent projects).')}${f('forge_url', 'Harness Forge address', 'Always on this PC (127.0.0.1).')}
      <div class="label" style="margin-top:14px">MODELS</div>${f('ollama_exe', 'ollama.exe path', 'Leave empty to find it automatically.')}
      ${f('models_dir', 'Models folder (when Studio starts Ollama)', 'Empty = your OLLAMA_MODELS setting. Use a drive with room: models are 3-20 GB each.')}${f('pylib', 'Python packages folder', 'For the anthropic package; empty = the Harness Forge pylib.')}
      <label class="field row" style="gap:8px"><input type="checkbox" data-k="show_thinking" ${s.show_thinking !== false ? 'checked' : ''}><span>Show model thinking (models that can reason think first; slower, often better)</span></label>
      <label class="field row" style="gap:8px"><input type="checkbox" data-k="agent_bg" ${s.agent_bg !== false ? 'checked' : ''}><span>Faint agent terminal behind the 3D views</span></label>
      ${f('ctx_local', 'Context limit, local models (characters)', 'Small models get lost in long context.', 'number')}${f('ctx_cloud', 'Context limit, Claude (characters)', '', 'number')}
      <div class="label" style="margin-top:14px">EDITOR</div>${f('font_size', 'Font size', '', 'number')}
      <label class="field"><span>Terminal shell</span><select data-k="term_shell"><option value="powershell" ${s.term_shell !== 'cmd' && s.term_shell !== 'pwsh' ? 'selected' : ''}>PowerShell</option><option value="pwsh" ${s.term_shell === 'pwsh' ? 'selected' : ''}>PowerShell 7 (pwsh)</option><option value="cmd" ${s.term_shell === 'cmd' ? 'selected' : ''}>Command Prompt (cmd)</option></select></label>
      <label class="field"><span>Terminal mode</span><select data-k="term_mode"><option value="pty" ${s.term_mode !== 'line' ? 'selected' : ''}>Real shell (interactive: prompts, REPLs, editors)</option><option value="line" ${s.term_mode === 'line' ? 'selected' : ''}>Simple (one command at a time)</option></select></label>
      <div class="label" style="margin-top:14px">CODEBASE SEARCH</div>
      <label class="field row" style="gap:8px"><input type="checkbox" data-k="rag_auto" ${s.rag_auto !== false ? 'checked' : ''}><span>Search the codebase with every chat question (you can switch it per chat)</span></label>
      ${f('embed_model', 'Embedding model', 'Empty = the first one installed (nomic-embed-text, Qwen3-Embedding, bge...). Used for meaning-based search.')}
      <div class="label" style="margin-top:14px">FINE-TUNING (MODEL LAB)</div>${f('train_python', 'Training Python', 'python.exe of a venv with PyTorch (CUDA), transformers, peft and bitsandbytes.')}
      ${f('hf_home', 'Base model cache', 'Where base models download from Hugging Face (several GB each).')}
      ${f('llama_cpp', 'llama.cpp folder', 'Optional. A llama.cpp checkout (convert_hf_to_gguf.py + gguf-py). Needed to import a fine-tune into Ollama on Windows: Studio converts it to GGUF first.')}
      <button class="btn pri" id="ssave" style="margin-top:8px">Save settings</button>
      <p class="small dim" style="margin-top:14px">Settings, recent folders and save backups live in the Studio data folder on this PC.</p></div>`;
    $('#ssave').onclick = async () => { const b = {}; el.querySelectorAll('[data-k]').forEach(i => b[i.dataset.k] = i.type === 'checkbox' ? i.checked : i.type === 'number' ? +i.value : i.value.trim());
      try { const r = await api('/api/settings', b); ST.settings = r.settings; document.documentElement.style.setProperty('--fs', (b.font_size || 14) + 'px'); toast('Settings saved'); forgeRefresh(); refreshModels(); } catch (e) { toast(e.message, 'err'); } };
  }});
  cmd('settings', 'Open Settings', () => showSide('settings'), 'Ctrl+,', 'File');
  cmd('models', 'Manage Models', () => showSide('models'), '', 'AI');
  cmd('harness', 'Harness Forge', () => showSide('harness'), '', 'View');
  cmd('ollamaStart', 'Start Ollama', async () => { try { const r = await api('/api/ollama/start', {}); toast(r.note || 'started'); } catch (e) { toast(e.message, 'err'); } refreshModels(); }, '', 'AI');
  cmd('ollamaStop', 'Stop Ollama (if Studio started it)', async () => { const r = await api('/api/ollama/stop', {}); toast(r.note || 'stopped'); refreshModels(); }, '', 'AI');
  (window.StudioBoot = window.StudioBoot || []).push(() => { forgeRefresh(); setInterval(forgeRefresh, 20000); });
})();
