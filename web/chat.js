/* AI chat panel: model switcher, context chips, streaming replies, and edit proposals you review (diff) and apply. */
(function () {
  'use strict';
  const {ST, $, esc, toast, log, cmd, stream, base, rel, rootOf, activeTab, dialog} = Studio;
  const C = {msgs: [], attached: [], useFile: true, arch: false, busy: null};

  function ui() {
    $('#chat').innerHTML = `<div class="chead"><span class="ttl" data-tip="chat">AI CHAT</span><span class="chip c" id="cmodel" style="cursor:pointer" data-tip="model"></span><span class="chip" id="cthink" style="cursor:pointer" data-tip="think"></span>
      <span class="acts"><button class="iconbtn" id="clive" data-tipt="AI live view: a 3D view of each request (context sent, token stream, edit targets)">◎</button><button class="iconbtn" id="cnew" data-tipt="New chat">＋</button><button class="iconbtn" id="cclose" data-tipt="Hide (Ctrl+Alt+I)">✕</button></span></div>
      <div id="msgs"></div><div class="cloudwarn" id="cwarn" hidden data-tip="cloud">☁ Cloud model: your question and the attached context go to Anthropic.</div>
      <div class="ctxbar" id="ctx" data-tip="ctx_files"></div>
      <div class="composer"><div class="box"><textarea id="cin" placeholder="Ask about your code… (Enter to send, Shift+Enter for a new line)"></textarea>
        <div class="bar"><button class="btn sm" id="cattach" data-tipt="Attach a file as context">＋ File</button><span class="small dim" id="ccount"></span><span class="sp"></span>
        <button class="btn sm danger" id="cstop" hidden>■ Stop</button><button class="btn pri sm" id="csend">Send ↵</button></div></div></div>`;
    $('#cthink').onclick = () => Studio.runCmd('thinkToggle');
    $('#cnew').onclick = newChat; $('#clive').onclick = () => Studio.runCmd('aiLive'); $('#cclose').onclick = () => Studio.toggleChat(false); $('#cmodel').onclick = () => Studio.openModelList();
    $('#csend').onclick = () => send(); $('#cstop').onclick = () => C.busy && C.busy.abort();
    $('#cattach').onclick = attachPicker;
    const inp = $('#cin'); inp.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
    inp.oninput = () => { inp.style.height = 'auto'; inp.style.height = Math.min(220, inp.scrollHeight) + 'px'; };
    $('#ctx').onclick = e => { const x = e.target.closest('[data-cx]'); if (!x) return; const k = x.dataset.cx;
      if (k === 'file') C.useFile = !C.useFile; else if (k === 'arch') C.arch = !C.arch; else if (k === 'search') C.search = !searchOn(); else if (k === 'index') return indexNow(); else C.attached = C.attached.filter(p => p !== k); drawCtx(); };
    $('#msgs').onclick = onMsgClick;
    modelChanged(); drawCtx(); drawMsgs(); thinkChip();
  }
  function thinkChip() { const c = $('#cthink'); if (!c) return; const on = ST.settings.show_thinking !== false; c.textContent = on ? '∴ THINK ON' : '∴ THINK OFF'; c.className = 'chip ' + (on ? 'c' : 'm'); }
  function modelChanged() { const m = ST.models.find(x => x.id === ST.model) || {label: 'Offline demo', provider: 'mock'}; const c = $('#cmodel'); if (c) c.textContent = m.label; const w = $('#cwarn'); if (w) w.hidden = m.provider !== 'anthropic'; }
  function curFileTab() { const t = activeTab(); return t && t.ed && t.path ? t : (ST.lastFileTab && ST.tabs.includes(ST.lastFileTab) ? ST.lastFileTab : null); }
  function selection() { const t = curFileTab(); if (!t) return null; const ta = t.ed.ta; if (ta.selectionEnd - ta.selectionStart < 2) return null; return {path: t.path, rel: rel(t.path), text: ta.value.slice(ta.selectionStart, ta.selectionEnd), start: t.ed.lineOf(ta.selectionStart), end: t.ed.lineOf(ta.selectionEnd)}; }
  function drawCtx() {
    const el = $('#ctx'); if (!el) return; const t = curFileTab(), s = selection();
    el.innerHTML = `<span class="small dim">Context:</span>` + (t ? `<span class="chip ${C.useFile ? '' : 'm'}" data-cx="file" style="cursor:pointer" data-tipt="Current file: click to include or leave out">${C.useFile ? '✓' : '○'} ${esc(t.title)}</span>` : '')
      + (s ? `<span class="chip">✂ selection ${s.start}-${s.end}</span>` : '')
      + C.attached.map(p => `<span class="chip c">${esc(base(p))} <span class="x" data-cx="${esc(p)}">✕</span></span>`).join('')
      + (ST.roots.length ? `<span class="chip ${C.arch ? 'c' : 'm'}" data-cx="arch" style="cursor:pointer" data-tip="arch_ctx">${C.arch ? '✓' : '○'} architecture</span>` : '')
      + (ST.roots.length ? `<span class="chip ${searchOn() ? 'c' : 'm'}" data-cx="search" style="cursor:pointer" data-tip="rag_chip">${searchOn() ? '✓' : '○'} search codebase</span>` + ragChip() : '');
  }
  // ------------------------------------------------------------ codebase search (RAG)
  const searchOn = () => C.search === undefined ? ST.settings.rag_auto !== false : C.search;
  function searchRoot() { const t = curFileTab(); return (t && rootOf(t.path)) || ST.roots[0]; }
  function ragChip() {
    const r = searchRoot(); if (!r) return ''; C.rag = C.rag || {}; const i = C.rag[r];
    if (i === undefined) { C.rag[r] = null; Studio.api('/api/rag/status?root=' + encodeURIComponent(r)).then(j => { C.rag[r] = j; drawCtx(); }).catch(() => { C.rag[r] = {indexed: false}; }); return ''; }
    if (C.indexing) return `<span class="chip m">indexing… ${esc(C.indexing)}</span>`;
    if (!i) return '';
    return `<span class="chip m" data-cx="index" style="cursor:pointer" data-tip="rag_index">${!i.indexed ? '⟳ build index' : i.vectors ? `⟳ ${i.chunks} parts · keyword + meaning` : `⟳ ${i.chunks} parts · keyword only`}</span>`;
  }
  async function indexNow() {
    const r = searchRoot(); if (!r || C.indexing) return; C.indexing = 'starting'; drawCtx(); let info = null, err = null;
    try { await stream('/api/rag/index', {root: r, embed: true}, ev => { if (ev.t === 'log') { C.indexing = ev.s.slice(0, 60); log('index: ' + ev.s); drawCtx(); } else if (ev.t === 'done') info = ev.info; else if (ev.t === 'error') err = ev.error; }); }
    catch (e) { err = e.message; }
    C.indexing = null; C.rag[r] = undefined; drawCtx();
    if (err) toast('Index failed: ' + err, 'err'); else toast(info && info.vectors ? 'Codebase indexed: keyword + meaning search' : 'Codebase indexed (keyword search; start Ollama with an embedding model for meaning search)');
  }
  setInterval(() => { const t = activeTab(); if (t && t.ed) ST.lastFileTab = t; if (!$('#chat').classList.contains('hide')) drawCtx(); }, 1200);
  function attachPicker() {
    const open = ST.tabs.filter(t => t.path && t.ed).map(t => ({label: rel(t.path), run: () => attach(t.path)}));
    Studio.menu(innerWidth - 440, innerHeight - 260, [...open.slice(0, 12), ...(open.length ? ['-'] : []), {label: 'Pick from files… (Ctrl+P, then right-click a tab or file)', run: () => Studio.palette('file')}]);
  }
  function attach(p) { if (!C.attached.includes(p)) C.attached.push(p); drawCtx(); }
  function newChat() { if (C.busy) C.busy.abort(); C.msgs = []; drawMsgs(); $('#cin').focus(); }

  // ------------------------------------------------------------ markdown-lite + edit blocks
  const EDIT_RX = /```edit[ \t]+path=([^\n`]+)\n([\s\S]*?)```/g, PAIR_RX = /<<<<<<< ?SEARCH\n([\s\S]*?)\n?=======\n([\s\S]*?)\n?>>>>>>> ?REPLACE/g;
  function parseEdits(text) { const out = []; let m; EDIT_RX.lastIndex = 0; while ((m = EDIT_RX.exec(text))) { const path = m[1].trim().replace(/^["']|["']$/g, ''); let p; PAIR_RX.lastIndex = 0; while ((p = PAIR_RX.exec(m[2]))) out.push({path, search: p[1], replace: p[2], at: m.index}); } return out; }
  function inline(s) { return esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|\W)\*([^*\n]+)\*(?=\W|$)/g, '$1<i>$2</i>'); }
  function md(text, mi) {
    let html = '', ei = 0; const parts = text.split(/(```[\s\S]*?(?:```|$))/g);
    for (const part of parts) {
      if (part.startsWith('```')) {
        const closed = /```\s*$/.test(part) && part.length > 3 && part.trimEnd().length > part.indexOf('\n');
        const head = part.slice(3, part.indexOf('\n') < 0 ? part.length : part.indexOf('\n')).trim(); const body = part.slice(part.indexOf('\n') + 1).replace(/```\s*$/, '');
        if (head.startsWith('edit') && closed) {
          const path = (head.match(/path=(\S+)/) || [, '?'])[1]; const pairs = [...body.matchAll(/<<<<<<< ?SEARCH\n([\s\S]*?)\n?=======\n([\s\S]*?)\n?>>>>>>> ?REPLACE/g)];
          pairs.forEach(p => { const id = mi + ':' + (ei++); const st = (C.msgs[mi].edits || {})[id] || {}; const add = p[2] ? p[2].split('\n').length : 0, del = p[1].trim() ? p[1].split('\n').length : 0;
            html += `<div class="cb editcard ${st.state || ''}" data-edit="${id}"><div class="cbh" data-tip="edit_block">✎ ${esc(path)} <span class="g">+${add}</span> <span class="r">−${del}</span>${!p[1].trim() ? ' · new text' : ''}
              <span class="acts">${st.state === 'applied' ? '<span>applied · not saved</span><button class="btn link" data-e="goto">Go to</button>' : st.state === 'failed' ? `<span title="${esc(st.reason)}">couldn't apply</span><button class="btn link" data-e="review">Review</button>` : '<button class="btn link" data-e="review">Review</button><button class="btn link" data-e="apply">Apply</button>'}</span></div>
              <pre>${esc(p[2]).slice(0, 4000)}</pre></div>`; });
          if (!pairs.length) html += `<div class="cb"><div class="cbh">edit block (no SEARCH/REPLACE found)</div><pre>${esc(body)}</pre></div>`;
        } else html += `<div class="cb"><div class="cbh">${esc(head || 'code')}<span class="acts"><button class="btn link" data-copy>Copy</button></span></div><pre>${Studio.highlight(body, langFor(head))}</pre></div>`;
      } else {
        const lines = part.split('\n'); let inList = false;
        for (const l of lines) {
          if (/^\s*[-*] /.test(l)) { if (!inList) { html += '<ul>'; inList = true; } html += `<li>${inline(l.replace(/^\s*[-*] /, ''))}</li>`; continue; }
          if (inList) { html += '</ul>'; inList = false; }
          if (/^#{1,4} /.test(l)) html += `<h4>${inline(l.replace(/^#+ /, ''))}</h4>`; else if (l.trim()) html += `<p>${inline(l)}</p>`;
        }
        if (inList) html += '</ul>';
      }
    }
    return html;
  }
  const langFor = h => ({py: 'python', python: 'python', js: 'javascript', javascript: 'javascript', ts: 'typescript', typescript: 'typescript', html: 'html', css: 'css', json: 'json', bash: 'shell', sh: 'shell', powershell: 'powershell', ps1: 'powershell', lua: 'lua', sql: 'sql', md: 'markdown'}[h.toLowerCase()] || 'text');
  function drawMsgs() {
    const el = $('#msgs'); if (!el) return;
    if (!C.msgs.length) { el.innerHTML = `<div class="pad"><div class="label">ASK ABOUT YOUR CODE</div><p class="muted small">The current file is attached automatically. Select code to ask about just that part. The AI suggests edits as diffs; nothing changes until you apply, and nothing is saved until you press Ctrl+S (or Save all in Source Control). With <b>search codebase</b> on, the best-matching parts of the whole project are sent too.</p>
      ${['Explain this file', 'Find bugs in this file', 'Add docstrings / comments', 'Where should a new feature go? (uses architecture)'].map(q => `<div class="tr" data-q="${esc(q)}"><span class="fi c">›</span><span class="nm">${esc(q)}</span></div>`).join('')}</div>`; return; }
    el.innerHTML = C.msgs.map((m, i) => `<div class="msg ${m.role}"><div class="who">${m.role === 'user' ? 'You' : esc(m.model || 'AI')}${m.meta ? ` <span class="dim">· ${m.meta}</span>` : ''}</div>
      ${m.found ? `<div class="found"><span class="small dim" data-tip="rag_found">Found in codebase:</span>${m.found.map((f, k) => `<span class="chip" data-found="${i}:${k}" style="cursor:pointer" title="matched by ${esc(f.why)}">${esc(base(f.file))}:${f.start}${f.name ? ' · ' + esc(f.name) : ''}</span>`).join('')}</div>` : ''}
      ${m.think ? thinkHtml(m, i) : ''}<div class="bd ${m.streaming ? 'typing' : ''}">${m.role === 'user' ? esc(m.content) : md(m.content, i) || (m.streaming ? '' : '<span class="dim">(empty reply)</span>')}${m.error ? `<div class="note bad">${esc(m.error)}</div>` : ''}</div>
      ${m.role === 'assistant' && !m.streaming && parseEdits(m.content).length > 1 ? '<div class="row" style="margin-top:6px"><button class="btn sm" data-all="' + i + '">Apply all edits</button></div>' : ''}</div>`).join('');
    el.scrollTop = el.scrollHeight;
  }
  function thinkHtml(m, i) {
    const open = m.thinkOpen ?? (m.streaming && !m.content);
    return `<div class="think ${open ? 'open' : ''}"><div class="thh" data-think="${i}">${open ? '▾' : '▸'} ∴ THINKING${m.streaming && !m.content ? '…' : ''} <span class="dim">≈${Math.round(m.think.length / 4)} tokens${m.thinkNote ? ' · ' + esc(m.thinkNote) : ''}</span></div>${open ? `<pre>${esc(m.think.length > 8000 ? '…' + m.think.slice(-8000) : m.think)}</pre>` : ''}</div>`;
  }
  async function onMsgClick(e) {
    const th = e.target.closest('[data-think]'); if (th) { const m = C.msgs[+th.dataset.think]; m.thinkOpen = !(m.thinkOpen ?? (m.streaming && !m.content)); drawMsgs(); return; }
    const q = e.target.closest('[data-q]'); if (q) { const t = q.dataset.q; if (t.includes('architecture')) C.arch = true; $('#cin').value = t; send(); return; }
    const fd = e.target.closest('[data-found]'); if (fd) { const [mi, k] = fd.dataset.found.split(':').map(Number); const m = C.msgs[mi], f = m.found[k]; Studio.openFile(m.foundRoot.replace(/[\\/]$/, '') + '\\' + f.file.replace(/\//g, '\\'), f.start); return; }
    const cp = e.target.closest('[data-copy]'); if (cp) { navigator.clipboard.writeText(cp.closest('.cb').querySelector('pre').innerText); toast('Copied'); return; }
    const all = e.target.closest('[data-all]'); if (all) { const mi = +all.dataset.all; const eds = parseEdits(C.msgs[mi].content); for (let k = 0; k < eds.length; k++) await doApply(mi, mi + ':' + k, eds[k]); return; }
    const b = e.target.closest('[data-e]'); if (!b) return; const card = b.closest('[data-edit]'); const [mi, k] = card.dataset.edit.split(':').map(Number); const ed = parseEdits(C.msgs[mi].content)[k]; if (!ed) return;
    if (b.dataset.e === 'apply') doApply(mi, card.dataset.edit, ed);
    if (b.dataset.e === 'goto') { const st = C.msgs[mi].edits[card.dataset.edit]; Studio.openFile(st.path, st.line); }
    if (b.dataset.e === 'review') {
      let p; try { p = await Studio.previewEdit(ed); } catch (er) { return toast(er.message, 'err'); }
      dialog(`<h2>Review edit</h2><div class="row" style="margin-bottom:8px"><span class="chip">${esc(p.path)}</span>${p.create ? '<span class="pill c">new file</span>' : ''}${p.ok && p.loc.loose ? '<span class="pill warn" data-tipt="The AI quoted the code with different spacing; Studio matched it line by line.">loose match</span>' : ''}</div>
        ${p.ok ? `<div class="diff">${Studio.diffHtml(p.diff)}</div><p class="small muted">Applying changes the editor only. Save with Ctrl+S when you're happy; every save keeps a backup.</p>` : `<div class="note bad">${esc(p.reason)}</div><div class="label">The AI wanted to find</div><div class="diff">${esc(ed.search)}</div>`}
        <div class="acts"><button class="btn" data-close>Close</button>${p.ok ? '<button class="btn" id="dapply">Apply to editor</button><button class="btn pri" id="dsave" data-tipt="Apply and save the file now (a backup of the old version is kept)">Apply &amp; save</button>' : ''}</div>`, (el, close) => { const a = el.querySelector('#dapply'); if (a) a.onclick = () => { close(); doApply(mi, card.dataset.edit, ed); };
          const sv = el.querySelector('#dsave'); if (sv) sv.onclick = async () => { close(); const r = await doApply(mi, card.dataset.edit, ed); if (r && r.ok) { const t = ST.tabs.find(x => x.id === 'file:' + r.path.toLowerCase()); if (t) { await Studio.save(t); toast('Applied and saved (backup kept)'); } } }; });
    }
  }
  async function doApply(mi, id, ed) {
    const m = C.msgs[mi]; m.edits = m.edits || {};
    try { const r = await Studio.applyEdit(ed); m.edits[id] = r.ok ? {state: 'applied', path: r.path, line: r.line} : {state: 'failed', reason: r.reason}; if (!r.ok) toast(r.reason, 'err'); }
    catch (e) { m.edits[id] = {state: 'failed', reason: e.message}; toast(e.message, 'err'); }
    drawMsgs(); return m.edits[id] && m.edits[id].state === 'applied' ? {ok: true, path: m.edits[id].path} : {ok: false};
  }

  // ------------------------------------------------------------ send
  async function send(text, opts = {}) {
    const inp = $('#cin'); text = (text || inp.value).trim(); if (!text || C.busy) return; inp.value = ''; inp.style.height = 'auto';
    if (opts.arch) C.arch = true;
    const t = curFileTab(), sel = selection(); const m = ST.models.find(x => x.id === ST.model) || {label: 'Offline demo', provider: 'mock'};
    const files = []; const add = p => { if (!files.some(f => f.path.toLowerCase() === p.toLowerCase())) { const b = Studio.buffer(p); files.push({path: p, rel: rel(p), ...(b !== null ? {text: b} : {})}); } };
    if (t && C.useFile) add(t.path); C.attached.forEach(add);
    const archRoot = C.arch ? (opts.arch || (t && rootOf(t.path)) || ST.roots[0]) : null; const sRoot = searchOn() && ST.roots.length ? searchRoot() : null;
    C.msgs.push({role: 'user', content: text});
    const a = {role: 'assistant', content: '', streaming: true, model: m.label}; C.msgs.push(a); drawMsgs();
    const hist = C.msgs.filter(x => !x.streaming && !x.error).map(x => ({role: x.role, content: x.content}));
    const ctl = new AbortController(); C.busy = ctl; $('#cstop').hidden = false; $('#csend').disabled = true; let last = 0;
    if (Studio.aiviz) Studio.aiviz.begin({model: m.label, provider: m.provider, files: files.map(f => f.rel || f.path), sel: sel ? `${sel.start}-${sel.end}` : null, arch: archRoot});
    log(`ask ${m.label}: ${text.slice(0, 80)}${files.length ? ' [+' + files.length + ' file' + (files.length > 1 ? 's' : '') + ']' : ''}`);
    const AG = Studio.agent, seen = new Set(), t0 = Date.now();
    AG.log('sys', `REQUEST → ${m.label} [${m.provider === 'anthropic' ? 'cloud · Anthropic' : m.provider === 'ollama' ? 'local · this PC' : 'offline demo'}]${files.length ? ' · files: ' + files.map(f => f.rel || base(f.path)).join(', ') : ''}${sel ? ` · selection ${sel.start}-${sel.end}` : ''}${archRoot ? ' · architecture map' : ''}`);
    AG.log('sys', 'question: ' + text.replace(/\s+/g, ' ').slice(0, 220));
    try {
      await stream('/api/chat', {model: ST.model, messages: hist, context: {files, selection: sel, arch: archRoot, ...(sRoot ? {search: {root: sRoot}} : {})}}, ev => {
        if (Studio.aiviz) { if (ev.t === 'meta') Studio.aiviz.meta(ev); }
        if (ev.t === 'meta') { a.meta = `${(ev.context_chars / 1000).toFixed(1)}k chars context${ev.skipped.length ? ' · skipped: ' + ev.skipped.join(', ') : ''}`; if (ev.found && ev.found.length) { a.found = ev.found; a.foundRoot = sRoot; AG.log('sys', `codebase search found ${ev.found.length} parts: ` + ev.found.map(f => f.file + ':' + f.start).join(', ')); }
          AG.log('sys', `context sent: ${(ev.context_chars / 1000).toFixed(1)}k chars${ev.skipped.length ? ' · held back: ' + ev.skipped.join(', ') : ''} · waiting for the model`);
          if (ev.loading) { AG.log('sys', `loading ${m.label} from disk into memory first (it was unloaded): this can take a minute on a hard drive`); a.meta += ' · loading model'; } }
        else if (ev.t === 'think') { a.think = (a.think || '') + ev.text; AG.stream('think', ev.text); if (Studio.aiviz) Studio.aiviz.think(a.think); if (Date.now() - last > 120) { last = Date.now(); drawMsgs(); } }
        else if (ev.t === 'chunk') { a.content += ev.text; AG.stream('tok', ev.text); if (Studio.aiviz) Studio.aiviz.chunk(a.content);
          if (ev.text.includes('```') || ev.text.includes('REPLACE')) parseEdits(a.content).forEach(x => { if (!seen.has(x.path)) { seen.add(x.path); AG.log('edit', 'edit proposal → ' + x.path + ' (waits for your review)'); } });
          if (Date.now() - last > 60) { last = Date.now(); drawMsgs(); } }
        else if (ev.t === 'error') { a.error = ev.error; AG.log('err', ev.error); }
        else if (ev.t === 'done') a.meta = (a.meta ? a.meta + ' · ' : '') + (ev.ms / 1000).toFixed(1) + ' s';
      }, ctl.signal);
    } catch (e) { if (e.name !== 'AbortError') a.error = e.message; else a.meta = (a.meta || '') + ' · stopped'; }
    if (Studio.aiviz) Studio.aiviz.end({error: a.error, stopped: /stopped/.test(a.meta || '')});
    AG.end(); AG.log(a.error ? 'err' : 'sys', `${a.error ? 'failed' : /stopped/.test(a.meta || '') ? 'stopped' : 'done'} · ${((Date.now() - t0) / 1000).toFixed(1)} s · answer ≈${Math.round(a.content.length / 4)} tokens${a.think ? ' · thinking ≈' + Math.round(a.think.length / 4) + ' tokens' : ''}`);
    if (a.think) a.thinkOpen = false;
    a.streaming = false; C.busy = null; $('#cstop').hidden = true; $('#csend').disabled = false; drawMsgs();
    if (a.error) log('AI error: ' + a.error, 'err');
  }

  cmd('askFile', 'Ask AI About This File', () => { Studio.toggleChat(true); C.useFile = true; drawCtx(); $('#cin').focus(); }, 'Ctrl+L', 'AI');
  cmd('explainSel', 'Explain Selection', () => { Studio.toggleChat(true); if (!selection()) return toast('Select some code first', 'err'); send('Explain the selected code: what it does, edge cases, and anything risky.'); }, '', 'AI');
  cmd('newChat', 'New Chat', newChat, '', 'AI');
  cmd('thinkToggle', 'Toggle Model Thinking (show the reasoning)', async () => {
    const on = ST.settings.show_thinking === false; ST.settings.show_thinking = on; await Studio.api('/api/settings', {show_thinking: on}).catch(() => {}); thinkChip();
    toast(on ? 'Thinking on: models that can reason think first, and you see it (slower, often better)' : 'Thinking off: faster answers, no reasoning shown');
  }, '', 'AI');
  Object.assign(Studio, {chatAttach: p => { attach(p); Studio.toggleChat(true); }, chatAsk: (q, o) => { Studio.toggleChat(true); send(q, o); }, chatModelChanged: modelChanged, parseEdits});
  (window.StudioBoot = window.StudioBoot || []).push(() => ui());
})();
