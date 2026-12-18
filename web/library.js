/* MODEL LIBRARY: manage local LLMs from Hugging Face. See what's installed (size, source repo, uncensored tag),
   check for updates by file hash, update, replace one model with another, delete; search Hugging Face for GGUF
   models with sizes and a "fits this PC" check, and queue downloads (they continue while you work; network drops
   retry and resume). Everything installs through Ollama into its models folder.
   Updates: while Studio is open it asks the server every 15 minutes; the server re-checks Hugging Face and the Ollama
   library at most every 6 hours (by file hash) and remembers the answer. Waiting updates show as a number on the
   Library icon, a status-bar item and a toast. Discover: trending / new / fits-your-GPU shelves with one-click
   "best fit" installs. */
(function () {
  'use strict';
  const {ST, esc, api, toast, cmd, openTab, fmtB, confirmBox, refreshModels, setModel} = Studio;
  const L = {sys: null, inst: [], jobs: [], checks: {}, results: [], q: '', author: '', unc: false, repo: null, replacing: null, picks: [], busy: false,
    upd: null, loaded: false, disc: {kind: 'trending', items: [], busy: false, err: '', fresh: new Set(), fitOnly: true}};
  const SHELVES = [['trending', 'Trending'], ['new', 'New · 3 weeks'], ['gpu', 'Fits your GPU'], ['coding', 'Coding'], ['deepseek', 'DeepSeek'], ['uncensored', 'Uncensored'], ['vision', 'Vision'], ['embedding', 'Embeddings · RAG']];
  const AUTHORS = ['', 'unsloth', 'bartowski', 'mradermacher', 'huihui-ai', 'Qwen', 'deepseek-ai', 'lmstudio-community', 'ggml-org', 'google'];
  const FIT = {gpu: ['GPU', 'ok', 'Fits in the graphics card: fast'], split: ['GPU+RAM', 'warn', 'Part runs in system RAM: works, slower'], too_big: ['TOO BIG', 'bad', 'Bigger than GPU + RAM on this PC'],
    unknown: ['SIZE ?', '', 'The name does not say how big it is: press Sizes to see the real files']};
  let V = null, poll = 0;

  function open() {
    if (V && ST.tabs.includes(V)) return Studio.activate(V.id);
    V = {id: 'lib:models', title: 'MODEL LIBRARY', icon: '▤', crumbs: () => ['AI', 'Model library'],
      mount(el) {
        el.innerHTML = `<div class="vhead"><span class="barline">MODEL LIBRARY</span><span class="ttl">Hugging Face → Ollama · on this PC</span><span class="sp"></span>
          <button class="btn sm" data-l="refresh" data-tipt="Re-read installed models and disk">⟳ Refresh</button></div><div class="lib"></div>`;
        V.body = el.querySelector('.lib'); el.addEventListener('click', onClick); el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'lq') search(); });
        el.addEventListener('change', e => { if (e.target.id === 'lauth') { L.author = e.target.value; search(); } if (e.target.id === 'lunc') { L.unc = e.target.checked; search(); } if (e.target.id === 'lfit') { L.disc.fitOnly = e.target.checked; draw(); } });
        load(); if (!L.results.length) search(); loadShelf(L.disc.kind);
      },
      onShow() { load(); }, onClose() { V = null; }, statusRight: () => ''};
    openTab(V);
  }
  async function load() {
    const [sys, inst, jobs, picks] = await Promise.all([api('/api/hub/system').catch(e => ({error: e.message})), api('/api/hub/installed').catch(() => ({models: [], ollama: false})),
      api('/api/hub/jobs').catch(() => ({jobs: []})), L.picks.length ? {picks: L.picks} : api('/api/hub/picks').catch(() => ({picks: []}))]);
    L.sys = sys; L.loaded = true; L.inst = inst.models || []; L.ollama = inst.ollama; L.running = inst.running || []; L.jobs = jobs.jobs || []; L.picks = picks.picks || [];
    draw(); watch();
  }
  // poll the queue while something is downloading (even with the tab closed, so you get a toast when it lands)
  function watch() {
    const active = L.jobs.some(j => j.state === 'queued' || j.state === 'running');
    if (active && !poll) poll = setInterval(async () => {
      const before = L.jobs; try { L.jobs = (await api('/api/hub/jobs')).jobs; } catch (e) { return; }
      for (const j of L.jobs) { const b = before.find(x => x.id === j.id); if (b && b.state !== j.state && ['done', 'failed'].includes(j.state)) {
        toast(j.state === 'done' ? `${short(j.name)} ${j.kind === 'replace' ? 'replaced ' + short(j.old) : 'installed'}` : `${short(j.name)} failed: ${j.error}`, j.state === 'done' ? '' : 'err');
        Studio.log(`model ${j.kind} ${j.name}: ${j.state}${j.error ? ' · ' + j.error : ''}`, j.state === 'done' ? 'ok' : 'err');
        if (j.state === 'done') { await refreshModels(); if (j.kind === 'replace' && ST.model === 'ollama/' + j.old) setModel('ollama/' + j.name); delete L.checks[j.name]; pollUpdates(); if (V) load(); } } }
      if (V && V.el && V.el.classList.contains('on')) drawJobs();
      if (!L.jobs.some(j => j.state === 'queued' || j.state === 'running')) { clearInterval(poll); poll = 0; if (V) load(); }
    }, 1500);
  }
  const short = n => { const m = /^hf\.co\/[^/]+\/([^:]+)(?::(.+))?$/i.exec(n || ''); return m ? m[1].replace(/-GGUF$/i, '') + (m[2] ? ':' + m[2] : '') : n; };

  // ------------------------------------------------------------------ drawing
  function draw() {
    if (!V || !V.body) return; const s = L.sys || {}, wait = L.loaded ? '?' : '…';
    const usedPct = s.disk_total ? Math.round((1 - s.disk_free / s.disk_total) * 100) : 0;
    V.body.innerHTML = `
      <section class="lsec"><div class="lgrid">
        <div class="lcell"><div class="label">MODELS FOLDER</div><div class="lval" data-tipt="${esc(s.models_dir || '')}">${esc(s.models_dir || wait)}</div><div class="small dim">${fmtB(s.models_bytes || 0)} of models</div></div>
        <div class="lcell"><div class="label">DISK FREE</div><div class="lval">${s.disk_free ? fmtB(s.disk_free) : wait}</div><div class="progress"><i style="width:${usedPct}%"></i></div></div>
        <div class="lcell"><div class="label">GRAPHICS CARD</div><div class="lval">${s.vram ? s.vram + ' GB VRAM' : L.loaded ? 'not detected' : wait}</div><div class="small dim">${esc(s.gpu || '')}</div></div>
        <div class="lcell"><div class="label">SYSTEM RAM</div><div class="lval">${s.ram ? s.ram + ' GB' : wait}</div><div class="small dim">models that don't fit the GPU spill here</div></div>
        <div class="lcell"><div class="label">OLLAMA</div><div class="lval">${L.loaded ? `<span class="pill ${L.ollama ? 'ok' : 'bad'}">${L.ollama ? 'running' : 'off'}</span>` : wait}</div>${!L.loaded ? '' : L.ollama ? `<div class="small dim">${(L.running || []).map(r => esc(r.name)).join(', ') || 'no model in memory'}</div>` : '<button class="btn pri sm" data-l="start">Start Ollama</button>'}</div>
      </div></section>
      ${updSec()}
      <section class="lsec" id="ljobs"></section>
      <section class="lsec"><div class="row"><span class="label" style="flex:1">INSTALLED ${L.loaded ? '(' + L.inst.length + ')' : ''}</span>
          <button class="btn sm" data-l="checkall" ${L.inst.length ? '' : 'disabled'} data-tipt="Compare each model's file hash with Hugging Face or the Ollama library">Check all for updates</button></div>
        ${L.ollama || !L.loaded ? '' : '<div class="note warn">Ollama is off. The list below is read from the models folder; start Ollama to install, update or chat.</div>'}
        <div class="ltable">${L.inst.map(m => row(m)).join('') || `<div class="empty">${L.loaded ? 'No models yet. Pick one below.' : 'Reading the models folder…'}</div>`}</div></section>
      ${discSec()}
      <section class="lsec"><div class="label">${L.replacing ? `REPLACE <span class="c">${esc(short(L.replacing))}</span> WITH…` : 'GET MODELS FROM HUGGING FACE'}</div>
        ${L.replacing ? `<div class="note y">Pick a model and a size below, then press <b>Replace</b>. Studio downloads the new one first and removes ${esc(short(L.replacing))} only when that worked. <a href="#" data-l="cancelrep">Cancel</a></div>` : ''}
        <div class="row lsearch"><input type="text" id="lq" placeholder="Search GGUF models: qwen3.5, deepseek r1, coder, gemma…" value="${esc(L.q)}">
          <select id="lauth" data-tipt="Only models from this uploader">${AUTHORS.map(a => `<option value="${a}" ${a === L.author ? 'selected' : ''}>${a || 'any uploader'}</option>`).join('')}</select>
          <label class="small" data-tipt="Abliterated / uncensored variants: safety refusals removed. You are responsible for how you use them."><input type="checkbox" id="lunc" ${L.unc ? 'checked' : ''}> uncensored only</label>
          <button class="btn pri sm" data-l="search">Search</button></div>
        <div class="lsplit"><div class="lres">${L.busy ? '<div class="empty">Searching Hugging Face…</div>' : L.results.map(r => `<div class="tr lr ${L.repo && L.repo.id === r.id ? 'sel' : ''}" data-r="${esc(r.id)}">
            <span class="nm">${esc(r.id)}</span><span class="ex">${r.uncensored ? '<span class="pill warn">uncensored</span>' : ''}${fmtN(r.downloads)} ↓</span></div>`).join('') || '<div class="empty">No GGUF models found.</div>'}</div>
          <div class="lrepo">${repoPane()}</div></div></section>
      <section class="lsec"><div class="label">PICKS FOR THIS PC</div><div class="small dim" style="margin-bottom:6px">${L.picks === null ? '' : 'Your list in data/picks.json (or the default set). Sizes fit an 8 GB GPU + 16 GB RAM.'}</div>
        ${L.picks.map(p => { const name = p.ollama || `hf.co/${p.repo}:${p.quant}`, as = (p.installed_as || name).toLowerCase(), have = L.inst.some(m => m.name.toLowerCase() === as);
          return `<div class="tr lpick"><span class="fi ${have ? 'g' : 'c'}">${have ? '✓' : '+'}</span><span class="nm">${esc(p.repo)} <span class="dim">${esc(p.quant)}</span><div class="small dim">${esc(p.why || '')}</div></span>
            <span class="ex">${have ? '<span class="pill ok">installed</span>' : `<button class="btn link" data-pick="${esc(name)}">Install</button>`}<button class="btn link" data-r="${esc(p.repo)}">Details</button></span></div>`; }).join('')}</section>`;
    drawJobs();
  }
  const fmtN = n => n > 1e6 ? (n / 1e6).toFixed(1) + 'M' : n > 1e3 ? (n / 1e3).toFixed(0) + 'K' : String(n);
  function row(m) {
    const c = L.checks[m.name] || (L.upd && L.upd.results[m.name]), use = ST.model === 'ollama/' + m.name;
    const st = !c ? '' : c.state === 'checking' ? '<span class="pill">checking…</span>' : c.state === 'update' ? '<span class="pill lupd" data-tipt="' + esc('Newer file on Hugging Face (' + (c.how || '') + ')') + '">update available</span>'
      : c.state === 'current' ? `<span class="pill ok" data-tipt="${esc('Matches Hugging Face (' + (c.how || '') + ')')}">up to date</span>` : c.state === 'n/a' ? '' : `<span class="pill bad" data-tipt="${esc(c.note || '')}">check failed</span>`;
    return `<div class="lrow ${use ? 'sel' : ''}"><div class="lname"><b>${esc(m.short)}</b>${m.uncensored ? ' <span class="pill warn">uncensored</span>' : ''}${m.embed ? ' <span class="pill">embeddings</span>' : ''}${use ? ' <span class="pill ok">in chat</span>' : ''}
        <div class="small dim">${m.repo ? `<a href="https://huggingface.co/${esc(m.repo)}" target="_blank" rel="noopener">hf.co/${esc(m.repo)}</a>` : 'Ollama library'} · ${esc([m.params, m.quant, m.family].filter(Boolean).join(' · '))}</div></div>
      <div class="lsize">${fmtB(m.size)}</div><div class="lstate">${st}</div>
      <div class="lacts">${m.embed ? '' : `<button class="btn link" data-use="${esc(m.name)}">Use</button>`}<button class="btn link" data-chk="${esc(m.name)}">Check</button>
        <button class="btn link" data-upd="${esc(m.name)}" data-tipt="Download the newest version of this exact model again (only changed files)">Update</button>
        <button class="btn link" data-rep="${esc(m.name)}" data-tipt="Swap this model for another one (or another size of it)">Replace…</button>
        <button class="btn link" data-del="${esc(m.name)}" style="border-color:rgba(255,90,103,.5);color:var(--r)">Delete</button></div></div>`;
  }
  function repoPane() {
    const r = L.repo; if (!r) return '<div class="empty">Pick a model on the left to see its sizes and what fits this PC.</div>';
    if (r.loading) return '<div class="empty">Reading file list…</div>'; if (r.error) return `<div class="note bad">${esc(r.error)}</div>`;
    const inst = new Set(L.inst.map(m => m.name.toLowerCase()));
    return `<div class="row"><b style="flex:1;word-break:break-all">${esc(r.id)}</b><a class="btn link" href="https://huggingface.co/${esc(r.id)}" target="_blank" rel="noopener">Model card ↗</a></div>
      <div class="small muted" style="margin:4px 0 8px">${[r.license && 'licence ' + r.license, r.pipeline, r.vision && 'vision (image input)', r.updated && 'updated ' + r.updated.slice(0, 10), fmtN(r.downloads) + ' downloads'].filter(Boolean).map(esc).join(' · ')}</div>
      ${r.uncensored ? '<div class="note warn">Abliterated / uncensored: refusals were removed from this model. It will answer things the original refuses, so check its output and use it responsibly.</div>' : ''}
      ${r.gated ? '<div class="note bad">Gated repo: it needs a Hugging Face login that Ollama doesn\'t have, so it can\'t be installed from here.</div>' : r.best ? `<div class="note y">Best fit for this PC: <b>${esc(r.best)}</b> (marked below).</div>` : r.quants.length ? '<div class="note warn">No file of this model fits this PC.</div>' : ''}
      <div class="lquants">${r.quants.map(q => { const f = FIT[q.fit], name = q.ollama, have = !!name && inst.has((name.includes(':') ? name : name + ':latest').toLowerCase());
        return `<div class="lq ${q.quant === r.best ? 'best' : ''}"><span class="qn">${esc(q.quant)}</span><span class="qs">${fmtB(q.size)}</span><span class="pill ${f[1]}" data-tipt="${esc(f[2])}">${f[0]}</span>${q.split ? '<span class="pill" data-tipt="Stored as several files on Hugging Face: Ollama may not load split GGUFs">split</span>' : ''}
          <span class="sp"></span>${have ? '<span class="pill ok">installed</span>' : !name ? '<span class="pill" data-tipt="Hugging Face only lets Ollama ask for this file by a standard quant name, and this one has none. It can be installed only when it is the repo\'s default file.">not installable</span>' : `<button class="btn ${L.replacing ? 'pri' : 'link'} sm" data-inst="${esc(name)}" ${r.gated || q.fit === 'too_big' ? 'disabled' : ''}>${L.replacing ? 'Replace' : 'Install'}</button>`}</div>`; }).join('') || '<div class="empty">No GGUF files in this repo.</div>'}</div>
      <p class="small dim">Smaller quant = smaller and faster, a little less accurate. Q4_K_M is the usual sweet spot. Sizes are the weights only: long chats need about 1 GB more.</p>`;
  }
  function drawJobs() {
    const el = V && V.body && V.body.querySelector('#ljobs'); if (!el) return;
    const js = L.jobs.filter(j => j.state !== 'cancelled' || Date.now() / 1000 - (j.ended || 0) < 30);
    el.hidden = !js.length;
    el.innerHTML = `<div class="row"><span class="label" style="flex:1">DOWNLOAD QUEUE</span><button class="btn link" data-l="clearjobs">Clear finished</button></div>` + js.map(j => `<div class="ljob ${j.state}">
        <div class="row"><b style="flex:1">${esc(j.kind === 'replace' ? `${short(j.old)} → ${short(j.name)}` : short(j.name))}</b><span class="pill ${j.state === 'done' ? 'ok' : j.state === 'failed' ? 'bad' : ''}">${esc(j.kind)} · ${esc(j.state)}</span>
          ${j.state === 'queued' || j.state === 'running' ? `<button class="btn link" data-cancel="${esc(j.id)}">Cancel</button>` : ''}</div>
        <div class="progress"><i style="width:${j.pct || 0}%"></i></div>
        <div class="small muted">${esc(j.status || '')}${j.total ? ` · ${fmtB(j.done)} / ${fmtB(j.total)} · ${j.pct}%` : ''}${j.attempts > 1 ? ` · try ${j.attempts}` : ''}${j.error ? ` · <span class="r">${esc(j.error)}</span>` : ''}</div></div>`).join('');
  }

  // ------------------------------------------------------------------ actions
  async function search() {
    const q = V && V.body.querySelector('#lq'); if (q) L.q = q.value.trim();
    L.busy = true; draw();
    try {
      let term = L.q; if (L.unc && !/abliterat|uncensor/i.test(term)) term = term ? term : 'abliterated';
      const r = await api(`/api/hub/search?q=${encodeURIComponent(term)}&author=${encodeURIComponent(L.author)}&limit=${L.unc ? 100 : 40}`);
      L.results = r.results.filter(x => !L.unc || x.uncensored).slice(0, 40);
    } catch (e) { toast('Hugging Face search failed: ' + e.message, 'err'); L.results = []; }
    L.busy = false; draw();
  }
  async function showRepo(id) {
    L.repo = {id, loading: true}; draw();
    try { L.repo = await api('/api/hub/repo?id=' + encodeURIComponent(id)); } catch (e) { L.repo = {id, error: e.message}; }
    draw();
  }
  async function job(kind, name, old) {
    try { await api('/api/hub/job', {kind, name, old}); toast(`${kind === 'replace' ? 'Replacing ' + short(old) + ' with' : kind === 'update' ? 'Updating' : 'Downloading'} ${short(name)}`); Studio.log(`model ${kind} queued: ${name}`); }
    catch (e) { return toast(e.message, 'err'); }
    L.jobs = (await api('/api/hub/jobs')).jobs; drawJobs(); watch();
  }
  async function check(names) {
    names.forEach(n => L.checks[n] = {state: 'checking'}); draw();
    try { const r = await api('/api/hub/check', {names}); Object.assign(L.checks, r.results); } catch (e) { names.forEach(n => L.checks[n] = {state: 'error', note: e.message}); }
    draw(); const n = names.filter(x => (L.checks[x] || {}).state === 'update').length; if (names.length > 1) toast(n ? `${n} update${n > 1 ? 's' : ''} available` : 'All checked models are up to date');
  }
  async function onClick(e) {
    const g = (k) => e.target.closest('[' + k + ']'), at = (k) => g(k) && g(k).getAttribute(k);
    if (at('data-l')) { const k = at('data-l'); e.preventDefault();
      if (k === 'refresh') load(); if (k === 'search') search(); if (k === 'cancelrep') { L.replacing = null; draw(); }
      if (k === 'checkall') check(L.inst.map(m => m.name));
      if (k === 'checknow') pollUpdates(true);
      if (k === 'updall') { const ns = (L.upd && L.upd.updates) || []; if (ns.length && await confirmBox('Update all?', `Download the newest files for ${ns.map(short).join(', ')}. Unchanged files are skipped.`, 'Update all')) for (const n of ns) await job('update', n); }
      if (k === 'clearjobs') { await api('/api/hub/clear', {}); load(); }
      if (k === 'start') { try { const r = await api('/api/ollama/start', {}); toast(r.note || 'Ollama started'); } catch (er) { toast(er.message, 'err'); } await refreshModels(); load(); }
      return; }
    if (at('data-shelf')) return loadShelf(at('data-shelf'));
    if (at('data-best')) return getBest(at('data-best'));
    if (at('data-r')) { await showRepo(at('data-r')); const p = V && V.body.querySelector('.lrepo'); if (p) p.scrollIntoView({behavior: 'smooth', block: 'center'}); return; }
    if (at('data-use')) { setModel('ollama/' + at('data-use')); toast('Chat now uses ' + short(at('data-use'))); return draw(); }
    if (at('data-chk')) return check([at('data-chk')]);
    if (at('data-upd')) { const n = at('data-upd'); if (await confirmBox('Update model?', `Download the newest ${short(n)} from ${/^hf\.co\//i.test(n) ? 'Hugging Face' : 'the Ollama library'}. Unchanged files are skipped.`, 'Update')) job('update', n); return; }
    if (at('data-rep')) { const n = at('data-rep'), m = L.inst.find(x => x.name === n); L.replacing = n;
      L.q = m && m.repo ? m.repo.split('/')[1].replace(/-GGUF$/i, '').replace(/-i1$/i, '') : n.split(':')[0]; draw(); await search(); if (m && m.repo) showRepo(m.repo);
      const s = V.body.querySelector('.lsearch'); if (s) s.scrollIntoView({behavior: 'smooth', block: 'start'}); return; }
    if (at('data-del')) { const n = at('data-del'); if (await confirmBox('Delete model?', `Remove ${short(n)} (${fmtB((L.inst.find(m => m.name === n) || {}).size || 0)}) from this PC? You can download it again later.`, 'Delete', true)) {
        try { await api('/api/ollama/delete', {name: n}); toast('Deleted ' + short(n)); Studio.log('deleted model ' + n, 'warn'); } catch (er) { toast(er.message, 'err'); } await refreshModels(); load(); } return; }
    if (at('data-pick')) return job('install', at('data-pick'));
    if (at('data-cancel')) { await api('/api/hub/cancel', {id: at('data-cancel')}); L.jobs = (await api('/api/hub/jobs')).jobs; return drawJobs(); }
    if (at('data-inst')) { const n = at('data-inst');
      if (L.replacing) { if (await confirmBox('Replace model?', `Download ${short(n)}, then delete ${short(L.replacing)}. If the chat uses ${short(L.replacing)}, it switches to the new model.`, 'Replace')) { const old = L.replacing; L.replacing = null; draw(); job('replace', n, old); } }
      else job('install', n); }
  }

  // ------------------------------------------------------------------ updates (while Studio is open)
  const ago = t => { const s = Date.now() / 1000 - t; return s < 90 ? 'just now' : s < 5400 ? Math.round(s / 60) + ' min ago' : s < 129600 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' days ago'; };
  const until = t => { const s = t - Date.now() / 1000; return s <= 60 ? 'soon' : s < 5400 ? 'in ' + Math.round(s / 60) + ' min' : 'in ' + Math.round(s / 3600) + ' h'; };
  function updSec() {
    const u = L.upd; if (!u) return '';
    const n = u.updates.length;
    return `<section class="lsec lupdsec ${n ? 'has' : ''}"><div class="row"><span class="label" style="flex:1">${n ? `UPDATES AVAILABLE (${n})` : 'UPDATES'}</span>
        <span class="small dim">${u.checking ? 'checking Hugging Face and the Ollama library…' : u.checked_at ? `checked ${ago(u.checked_at)} · ${u.models} models · next check ${until(u.next_at || u.checked_at + u.every)}` : 'not checked yet'}</span>
        <button class="btn sm" data-l="checknow" ${u.checking ? 'disabled' : ''}>Check now</button>${n ? '<button class="btn pri sm" data-l="updall">Update all</button>' : ''}</div>
      ${u.error ? `<div class="note warn">${esc(u.error)}</div>` : ''}
      ${n ? u.updates.map(name => { const r = u.results[name] || {}; return `<div class="tr lpick"><span class="fi g">⬆</span><span class="nm"><b>${esc(short(name))}</b><div class="small dim">newer file${r.remote_updated ? ' published ' + esc(r.remote_updated.slice(0, 10)) : ''} · found by ${esc(r.how || 'check')}</div></span>
          <span class="ex"><button class="btn link" data-upd="${esc(name)}">Update</button></span></div>`; }).join('')
        : `<div class="small dim" style="margin-top:4px">${u.checked_at ? 'All your models match the newest files online.' : ''} Studio checks again by itself every 6 hours while it is open; you get a number on the Library icon and a message when something is newer.</div>`}</section>`;
  }
  let updTimer = 0, told = -1;
  async function pollUpdates(force) {
    clearTimeout(updTimer);
    try { L.upd = force ? await api('/api/hub/updates', {}) : await api('/api/hub/updates'); }
    catch (e) { updTimer = setTimeout(pollUpdates, 120000); return; }
    ST.upd = L.upd; Studio.drawActivity(); Studio.drawStatus();
    const n = L.upd.updates.length;
    if (!L.upd.checking && n !== told) {
      if (n) { toast(`${n} model update${n > 1 ? 's' : ''} available: ${L.upd.updates.map(short).join(', ')}`, 'info', open); Studio.log(`model updates available: ${L.upd.updates.join(', ')}`, 'warn'); }
      else if (force) toast('All models are up to date');
      told = n;
    }
    if (V && V.body) draw();
    updTimer = setTimeout(pollUpdates, L.upd.checking ? 4000 : 15 * 60000);
  }

  // ------------------------------------------------------------------ discover
  function discSec() {
    const d = L.disc, fresh = new Set([...d.fresh, ...((L.upd && L.upd.new_models) || [])]);
    const rank = {gpu: 0, split: 0, unknown: 1, too_big: 2}, items = d.fitOnly ? d.items.filter(it => it.fit !== 'too_big').sort((a, b) => rank[a.fit] - rank[b.fit]) : d.items;
    return `<section class="lsec" id="ldisc"><div class="row"><span class="label" style="flex:1">DISCOVER · TRENDING ON HUGGING FACE</span><span class="small dim">sizes are estimates from the name until you press Sizes</span>
        <label class="small" data-tipt="Hide models bigger than this graphics card + RAM. Models whose size the name doesn't give stay, after the ones that fit."><input type="checkbox" id="lfit" ${d.fitOnly ? 'checked' : ''}> only what fits this PC</label></div>
      <div class="seg ldseg">${SHELVES.map(([k, l]) => `<button data-shelf="${k}" class="${d.kind === k ? 'on' : ''}">${l}${k === 'trending' && L.upd && L.upd.new_models.length ? '<i class="newdot in"></i>' : ''}</button>`).join('')}</div>
      <div class="dgrid">${d.busy ? '<div class="empty">Reading Hugging Face…</div>' : d.err ? `<div class="note bad">${esc(d.err)}</div>` : items.map(it => card(it, fresh)).join('') || `<div class="empty">${d.items.length ? 'Nothing on this shelf fits this PC. Untick the box to see everything.' : 'Nothing on this shelf right now.'}</div>`}</div></section>`;
  }
  function card(it, fresh) {
    const f = FIT[it.fit] || FIT.unknown, isNew = it.new || fresh.has(it.id);
    return `<div class="dcard ${it.installed ? 'have' : ''}"><div class="dtop"><b class="dname" data-r="${esc(it.id)}" data-tipt="${esc(it.id)}">${esc(it.name.replace(/-GGUF$/i, ''))}</b>${isNew ? '<span class="pill new">new</span>' : ''}</div>
      <div class="small dim">${esc(it.author)} · ${esc(it.created)} · ${fmtN(it.downloads)} ↓ · ${fmtN(it.likes)} ♥</div>
      <div class="dtags">${it.params ? `<span class="pill">${it.params}B${it.active ? ' · MoE ' + it.active + 'B active' : ''}</span>` : ''}<span class="pill ${f[1]}" data-tipt="${esc(f[2])}">${it.est ? '≈' + fmtB(it.est) + ' · ' : ''}${f[0]}</span>${it.vision ? '<span class="pill">vision</span>' : ''}${it.coder ? '<span class="pill">code</span>' : ''}${it.embed ? '<span class="pill">embeddings</span>' : ''}${it.uncensored ? '<span class="pill warn">uncensored</span>' : ''}</div>
      <div class="dacts">${it.installed ? '<span class="pill ok">installed</span>' : `<button class="btn pri sm" data-best="${esc(it.id)}" ${it.fit === 'too_big' ? 'disabled' : ''} data-tipt="Download the best size of this model for this PC">Get best fit</button>`}<button class="btn link" data-r="${esc(it.id)}">Sizes…</button></div></div>`;
  }
  async function loadShelf(kind) {
    const d = L.disc; d.kind = kind; d.busy = true; d.err = ''; draw();
    try { d.items = (await api('/api/hub/discover?kind=' + encodeURIComponent(kind))).items; } catch (e) { d.items = []; d.err = 'Hugging Face: ' + e.message; }
    d.busy = false;
    if (kind === 'trending' && L.upd && L.upd.new_models.length) {  // you've seen them now: keep the NEW tags here, clear the dot
      L.upd.new_models.forEach(i => d.fresh.add(i)); api('/api/hub/seen', {ids: L.upd.new_models}).catch(() => {});
      L.upd.new_models = []; Studio.drawActivity();
    }
    draw();
  }
  async function getBest(id) {
    toast('Reading the file list of ' + id + '…', 'info');
    let r; try { r = await api('/api/hub/repo?id=' + encodeURIComponent(id)); } catch (e) { return toast(e.message, 'err'); }
    L.repo = r; draw();
    if (r.gated) return toast(id + ' is gated: it needs a Hugging Face login that Ollama does not have', 'err');
    const q = r.quants.find(x => x.quant === r.best);
    if (!q) { const p = V && V.body.querySelector('.lrepo'); if (p) p.scrollIntoView({behavior: 'smooth', block: 'center'}); return toast('No file of ' + id + ' fits this PC', 'err'); }
    if (await confirmBox('Download model?', `${id} · ${q.quant} · ${fmtB(q.size)}. ${FIT[q.fit][2]}.${r.uncensored ? ' Uncensored: refusals were removed, so check what it writes and use it responsibly.' : ''}`, 'Download')) job('install', q.ollama);
  }

  cmd('library', 'Model Library (Hugging Face)', open, '', 'AI');
  cmd('checkModelUpdates', 'Check Models for Updates', () => pollUpdates(true), '', 'AI');
  Studio.openLibrary = open;
  (window.StudioBoot = window.StudioBoot || []).push(async () => { try { L.jobs = (await api('/api/hub/jobs')).jobs; watch(); } catch (e) {} setTimeout(pollUpdates, 1500); });
})();
