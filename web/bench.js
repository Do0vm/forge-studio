/* MODEL LAB: which of your local models is best for which job, measured on this PC, and what each Harness Forge
   agent needs.
   BAKE-OFF: every chosen model runs 10 small tasks with automatic pass/fail checks (coding, reasoning, tool calls,
             agent safety, following instructions, extraction), plus speed. It can also run a Forge harness's own behaviour
             tests on each model. Results stay on this PC (Studio's data folder).
   ADVISOR:  for each Forge harness: the skills it needs, the models ranked for it, what to do next, and whether a
             fine-tune would help. If it would, build a training set from the harness's own tools (a local teacher
             model writes examples, each checked against the tool's schema) and fine-tune a small model (QLoRA) on your
             GPU, then import it into Ollama and test it like any other model. */
(function () {
  'use strict';
  const {ST, esc, api, toast, cmd, openTab, log} = Studio;
  const CATS = ['coding', 'reasoning', 'tools', 'agent', 'instructions', 'extraction'];
  const short = n => { let s = String(n).replace(/^hf\.co\//, ''); const [repo, tag] = s.split(':'); let r = repo.split('/').pop().replace(/-GGUF$/i, ''); return r + (tag && tag !== 'latest' ? ':' + tag : ''); };
  const pct = v => v == null ? '–' : Math.round(v * 100) + '%';
  const heat = v => v == null ? '' : `background:rgba(61,255,106,${(0.06 + v * 0.5).toFixed(2)});color:${v > 0.55 ? '#000' : 'var(--fg)'}`;
  const ago = t => { if (!t) return ''; const s = Date.now() / 1000 - t; return s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago'; };

  function open(view) {
    const ex = ST.tabs.find(t => t.id === 'lab'); if (ex) { if (view) { ex.view = view; ex.draw(); } return Studio.activate('lab'); }
    const T = {id: 'lab', title: 'Model Lab', icon: '⚗', lang: 'markdown', view: view || 'bake', sel: new Set(), think: false, project: '', detail: null, teacher: '', base: '', epochs: 2, rank: 16, per: 24,
      crumbs: () => ['Model Lab', T.view === 'bake' ? 'Bake-off' : 'Harness advisor'],
      mount(el) {
        el.innerHTML = `<div class="vhead"><span class="barline">MODEL LAB</span><span class="ttl">Which model for which job</span>
          <span class="seg"><button data-v="bake" data-tip="lab_bake">Bake-off</button><button data-v="advise" data-tip="lab_advise">Harness advisor</button></span>
          <span class="sp"></span><span class="olla small"></span><button class="btn sm" data-x="refresh">⟳</button></div><div class="labbody pad"></div>`;
        el.querySelector('.vhead').onclick = e => { const v = e.target.closest('[data-v]'); if (v) { T.view = v.dataset.v; T.draw(); Studio.drawCrumbs(); } if (e.target.closest('[data-x="refresh"]')) load(); const o = e.target.closest('[data-x="ollama"]'); if (o) startOllama(); };
        el.querySelector('.labbody').addEventListener('click', click); el.querySelector('.labbody').addEventListener('change', change);
        load(); T.timer = setInterval(poll, 2000);
      },
      onClose() { clearInterval(T.timer); }, draw};
    async function load() {
      if (!T.ms) T.ms = ST.mstatus || {};
      api('/api/models').then(m => { T.ms = m.status || {}; ST.mstatus = T.ms; draw(); }).catch(() => {});  // can be slow: don't wait for it
      try { const [b, a] = await Promise.all([api('/api/bench/status'), api('/api/advise')]); T.b = b; T.a = a;
        if (!T.sel.size && !b.running) chatModels().filter(n => !(b.results.models || {})[n]).slice(0, 4).forEach(n => T.sel.add(n));
        if (!T.teacher) T.teacher = pickTeacher(); if (!T.base && a.projects[0]) T.base = a.projects[0].bases[0].id; } catch (e) { toast(e.message, 'err'); }
      draw();
    }
    async function poll() {
      if (!T.el || !T.el.isConnected) return; const was = T.b && T.b.running, jw = T.a && T.a.job.running;
      if (!(was || jw)) return;
      try { if (was) { T.b = await api('/api/bench/status'); if (!T.b.running) { T.a = await api('/api/advise'); toast('Bake-off finished'); } }
        if (jw) { T.a.job = await api('/api/advise/job'); if (!T.a.job.running) { T.a = await api('/api/advise'); toast(T.a.job.error ? 'Job failed: ' + T.a.job.error : 'Job finished', T.a.job.error ? 'err' : ''); } } } catch (e) { return; }
      draw();
    }
    const chatModels = () => (T.a ? T.a.installed : []).filter(n => !/embed|bge|minilm/i.test(n));
    function pickTeacher() { const ms = chatModels(); const res = (T.b && T.b.results.models) || {}; const ranked = ms.filter(n => res[n]).sort((x, y) => (res[y].scores.tools || 0) + (res[y].scores.extraction || 0) - (res[x].scores.tools || 0) - (res[x].scores.extraction || 0));
      return ranked[0] || ms.find(n => /qwen3:8b|qwen3\.5-9b/i.test(n)) || ms[0] || ''; }
    async function startOllama() { try { const r = await api('/api/ollama/start', {}); toast(r.note || 'Ollama started'); } catch (e) { toast(e.message, 'err'); } T.ms = (await api('/api/models').catch(() => ({}))).status || {}; draw(); Studio.refreshModels && Studio.refreshModels(); }

    function draw() {
      if (!T.el) return; const body = T.el.querySelector('.labbody'); if (!T.b || !T.a) { body.innerHTML = '<div class="dim">Loading…</div>'; return; }
      T.el.querySelectorAll('[data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === T.view));
      const up = T.ms && T.ms.ollama; T.el.querySelector('.olla').innerHTML = `<span class="pill ${up ? 'ok' : 'bad'}">Ollama ${up ? 'running' : 'off'}</span>${up ? '' : ' <button class="btn sm pri" data-x="ollama" data-tipt="Start Ollama now (Studio stops it when you close Studio)">Start</button>'}`;
      body.innerHTML = T.view === 'bake' ? bakeHtml() : adviseHtml();
      const lg = body.querySelector('.joblog'); if (lg) lg.scrollTop = lg.scrollHeight;
    }

    // ------------------------------------------------------------ bake-off
    function bestFor(res) {
      return CATS.map(c => { const rows = Object.entries(res).filter(([, r]) => r.scores && r.scores[c] != null).sort((a, b) => (b[1].scores[c] - a[1].scores[c]) || ((b[1].tps || 0) - (a[1].tps || 0)));
        return {c, top: rows[0], tie: rows.filter(r => rows[0] && r[1].scores[c] === rows[0][1].scores[c]).length}; });
    }
    function bakeHtml() {
      const b = T.b, res = b.results.models || {}, names = Object.keys(res).sort((x, y) => (res[y].overall - res[x].overall) || ((res[y].tps || 0) - (res[x].tps || 0))), ms = chatModels();
      const run = b.running, done = run ? 10 * (Object.keys(res).length) : 0;
      const left = `<div class="card labrun"><div class="label">MODELS TO TEST (${T.sel.size})</div><div class="lst modelpick">${ms.map(n => { const r = res[n];
          return `<label class="tr" title="${esc(n)}"><input type="checkbox" data-m="${esc(n)}" ${T.sel.has(n) ? 'checked' : ''} ${run ? 'disabled' : ''}><span class="nm">${esc(short(n))}</span><span class="ex small dim">${r ? pct(r.overall) + ' · ' + ago(r.at) : 'not tested'}</span></label>`; }).join('') || '<div class="dim small">No local models found.</div>'}</div>
        <div class="row small" style="margin:6px 0"><button class="btn link" data-x="all">all</button><button class="btn link" data-x="none">none</button><button class="btn link" data-x="untested">untested</button></div>
        <label class="small"><input type="checkbox" data-o="think" ${T.think ? 'checked' : ''}> Let models think first <span class="dim">(slower; tests the reasoning mode)</span></label>
        <div class="small" style="margin-top:6px">Also run a harness's behaviour tests <span class="dim" data-tip="lab_agent">(needs Harness Forge running)</span><br><select data-o="project" style="width:100%;margin-top:3px"><option value="">no, just the 10 tasks</option>${T.a.projects.map(p => `<option value="${esc(p.slug)}" ${T.project === p.slug ? 'selected' : ''}>${esc(p.name)} (${esc(p.profile)})</option>`).join('')}</select></div>
        <div class="row" style="margin-top:10px">${run ? '<button class="btn danger" data-x="cancel">■ Stop</button>' : `<button class="btn pri" data-x="start" ${T.sel.size ? '' : 'disabled'}>▶ Run bake-off</button>`}</div>
        <div class="small dim" style="margin-top:6px">About 2 to 6 minutes per model on this PC (loading from the USB drive is most of it). Models run one at a time and are unloaded after. Code the models write is checked, then run sandboxed with a 10 s limit.</div>
        ${run || b.log.length ? `<div class="label" style="margin-top:10px">${run ? `RUNNING · ${esc(short(b.current || ''))} · ${esc(b.task || '')}` : 'LAST RUN'}</div>${run ? `<div class="progress"><i style="width:${Math.round(100 * ((b.tasks.findIndex(t => t.id === b.task) + 1) / b.tasks.length))}%"></i></div><div class="small dim">${b.queue.length} more queued</div>` : ''}
          <div class="joblog">${b.log.slice(-60).map(l => `<div class="${/PASS/.test(l) ? 'g' : / fail /.test(l) ? 'r' : ''}">${esc(l)}</div>`).join('')}</div>` : ''}</div>`;
      if (!names.length) return `<div class="labgrid">${left}<div><div class="note">No results yet. Pick some models on the left and press <b>Run bake-off</b>. Start Ollama first.</div>${tasksHtml()}</div></div>`;
      const bf = bestFor(res);
      const best = `<div class="bestrow">${bf.map(x => `<div class="best" data-tip="lab_best"><div class="label">${esc(b.cats[x.c])}</div><div class="bm">${x.top ? esc(short(x.top[0])) : '–'}</div><div class="small dim">${x.top ? pct(x.top[1].scores[x.c]) + (x.tie > 1 ? ` · tied with ${x.tie - 1}, fastest shown` : '') : ''}</div></div>`).join('')}</div>`;
      const table = `<table class="lab"><thead><tr><th>#</th><th>Model</th><th>Overall</th>${CATS.map(c => `<th>${esc(b.cats[c])}</th>`).join('')}<th data-tipt="Tokens per second while answering">Speed</th><th data-tipt="Seconds to load from disk">Load</th><th data-tipt="Behaviour tests of a Harness Forge project">Agent tests</th><th></th></tr></thead><tbody>
        ${names.map((n, i) => { const r = res[n], ag = r.agent || {};
          return `<tr class="${T.detail === n ? 'on' : ''}" data-d="${esc(n)}"><td>${i + 1}</td><td title="${esc(n)}"><b>${esc(short(n))}</b>${r.think ? ' <span class="pill c">think</span>' : ''}${/^forge-/.test(n) ? ' <span class="pill ok">fine-tuned</span>' : ''}<div class="small dim">${ago(r.at)}${r.errors ? ' · ' + r.errors + ' errors' : ''}</div></td>
            <td><div class="bar"><i style="width:${Math.round(r.overall * 100)}%"></i></div><span class="small">${pct(r.overall)}</span></td>
            ${CATS.map(c => `<td class="hc" style="${heat(r.scores[c])}">${pct(r.scores[c])}</td>`).join('')}<td>${r.tps ? r.tps + ' tok/s' : '–'}</td><td>${r.load_s != null ? r.load_s + ' s' : '–'}</td>
            <td>${ag.total ? `${ag.passed}/${ag.total} <span class="dim small">${esc(ag.project || '')}</span>` : ag.error ? '<span class="r small">error</span>' : '<span class="dim">–</span>'}</td><td><button class="btn link" data-forget="${esc(n)}" data-tipt="Delete this result">✕</button></td></tr>`; }).join('')}</tbody></table>`;
      return `<div class="labgrid">${left}<div style="min-width:0"><div class="label">BEST FOR EACH JOB</div>${best}${table}${T.detail && res[T.detail] ? detailHtml(T.detail, res[T.detail]) : '<div class="small dim" style="margin-top:6px">Click a row to see every task, the model\'s answer and why it passed or failed.</div>'}${tasksHtml()}</div></div>`;
    }
    function detailHtml(n, r) {
      return `<div class="card" style="margin-top:10px"><div class="row"><b>${esc(short(n))}</b><span class="small dim">${esc(n)}</span><span class="sp"></span><button class="btn sm" data-use="${esc(n)}">Use in chat</button></div>
        ${T.b.tasks.map(t => { const x = r.tasks[t.id]; if (!x) return ''; return `<details class="task"><summary><span class="pill ${x.pass ? 'ok' : 'bad'}">${x.pass ? 'PASS' : 'FAIL'}</span> <b>${esc(t.title)}</b> <span class="dim small">${esc(T.b.cats[t.cat])} · ${(x.ms / 1000).toFixed(1)} s · ${esc(x.why)}</span></summary><pre>${esc(x.out || '(no answer)')}</pre></details>`; }).join('')}
        ${r.agent && r.agent.fails && r.agent.fails.length ? `<div class="label" style="margin-top:8px">FAILED AGENT TESTS</div>${r.agent.fails.map(f => `<div class="small">✕ ${esc(typeof f === 'string' ? f : f.name + ': ' + (f.fails || []).join('; '))}</div>`).join('')}` : ''}</div>`;
    }
    function tasksHtml() { return `<details style="margin-top:12px"><summary class="small muted">The 10 tasks and how they are checked</summary><div class="small" style="margin-top:6px">${T.b.tasks.map(t => `<div>· <b>${esc(T.b.cats[t.cat])}</b>: ${esc(t.title)}</div>`).join('')}
      <div class="dim" style="margin-top:4px">Every check is automatic: code is run against unit tests, SQL against a test table, answers are compared exactly. Temperature 0 and a fixed seed, so a re-run gives the same result.</div></div></details>`; }

    // ------------------------------------------------------------ advisor
    function adviseHtml() {
      const a = T.a, j = a.job, ms = chatModels();
      const head = `<div class="note">For each Harness Forge agent: the skills it needs (from its template, tools and approvals), your models ranked for it from the bake-off${a.projects.some(p => p.ranked.some(r => r.agent != null)) ? ' and its own behaviour tests' : ''}, and the next steps. Fine-tuning is the last step, not the first: knowledge packs and the right model fix most problems.</div>
        ${a.train_ready ? '' : `<div class="note bad">Fine-tuning needs a training Python with PyTorch (CUDA), transformers, PEFT and bitsandbytes${a.train_python ? ` · <code>${esc(a.train_python)}</code> · ${esc(a.train_env.why)}` : ': set its path in Settings → Training Python'}.</div>`}`;
      const jobBox = j.running || j.log.length ? `<div class="card" style="margin:10px 0"><div class="row"><b>${j.running ? 'RUNNING' : j.error ? 'FAILED' : 'LAST JOB'}: ${esc(j.kind === 'train' ? 'fine-tune' : 'training set')} · ${esc(j.slug || '')}</b><span class="sp"></span>${j.running ? '<button class="btn sm danger" data-x="jcancel">■ Cancel</button>' : ''}</div>
        ${j.running ? `<div class="progress" style="margin:6px 0"><i style="width:${j.pct || 3}%"></i></div>` : ''}${j.error ? `<div class="note bad">${esc(j.error)}</div>` : ''}<div class="joblog">${j.log.slice(-80).map(l => `<div>${esc(l)}</div>`).join('')}</div></div>` : '';
      if (!a.projects.length) return head + jobBox + `<div class="note">No Harness Forge projects found in <code>${esc(a.forge_dir)}</code>. Build an agent in Harness Forge first.</div>`;
      return head + jobBox + a.projects.map(p => projHtml(p, j, ms, a.train_ready)).join('');
    }
    function projHtml(p, j, ms, ready) {
      const v = p.verdict, ds = p.dataset, tr = p.trained, busy = j.running;
      const w = Object.entries(p.weights).sort((x, y) => y[1] - x[1]);
      return `<div class="card proj" data-p="${esc(p.slug)}"><div class="row"><h3 style="margin:0">${esc(p.name)}</h3><span class="chip">${esc(p.profile)}</span><span class="pill ${v.kind === 'recommended' ? 'warn' : v.kind === 'not_needed' ? 'ok' : 'c'}" data-tip="lab_verdict">${v.kind === 'recommended' ? 'fine-tune recommended' : v.kind === 'not_needed' ? 'no fine-tune needed' : 'fine-tune optional'}</span><span class="sp"></span><span class="small dim">${esc(p.template || '')} · now: ${esc(short(p.current))}</span></div>
        <div class="projgrid"><div><div class="label">WHAT IT NEEDS</div>${w.map(([c, x]) => `<div class="need"><span>${esc(T.b.cats[c] || c)}</span><div class="bar"><i style="width:${Math.round(x * 250)}%"></i></div><span class="small dim">${Math.round(x * 100)}%</span></div>`).join('')}
            <div class="small dim" style="margin-top:4px">${esc(p.info.why)} · ${p.packs.length ? 'knowledge: ' + esc(p.packs.join(', ')) : p.docs ? p.docs + ' docs' : 'no knowledge pack'}${p.tests.total ? ` · tests: ${p.tests.total - p.tests.failed}/${p.tests.total} passed last run` : ''}</div></div>
          <div><div class="label">BEST MODELS FOR IT</div>${p.ranked.length ? `<table class="lab sm"><tbody>${p.ranked.map((r, i) => `<tr><td>${i + 1}</td><td title="${esc(r.model)}">${esc(short(r.model))}</td><td class="hc" style="${heat(r.score)}">${pct(r.score)}</td><td class="small dim">${r.agent != null ? 'tests ' + pct(r.agent) + ' · ' : ''}${r.tps ? r.tps + ' tok/s' : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="small dim">Run the bake-off to rank your models for this agent.</div>'}</div>
          <div><div class="label">NEXT STEPS</div>${p.steps.length ? '<ol class="steps">' + p.steps.map(s => `<li>${esc(s.text)}</li>`).join('') + '</ol>' : '<div class="small dim">Nothing pressing.</div>'}<div class="small" style="margin-top:4px">${esc(v.text)}</div></div></div>
        <details class="ft" ${v.kind === 'recommended' || ds || tr ? 'open' : ''}><summary class="label" style="cursor:pointer">FINE-TUNE A MODEL FOR THIS AGENT</summary>
          <div class="ftgrid"><div><b class="small">1 · Training set</b><div class="small dim">${ds ? `${ds.train} training + ${ds.val} check examples (${ds.tool_calls} tool calls, ${ds.refusals} refusals, ${ds.qa} knowledge Q&A) · teacher ${esc(short(ds.teacher))} · ${ago(ds.at)}` : 'None yet. A local teacher model writes realistic requests for each of this agent\'s tools; only examples that match the tool\'s schema are kept.'}</div>
              <div class="row" style="margin-top:4px"><select data-o="teacher" title="Teacher model">${ms.map(n => `<option value="${esc(n)}" ${T.teacher === n ? 'selected' : ''}>${esc(short(n))}</option>`).join('')}</select>
              <select data-o="per" title="Examples per tool">${[12, 24, 40, 60].map(n => `<option ${T.per === n ? 'selected' : ''} value="${n}">${n} per tool</option>`).join('')}</select>
              <button class="btn sm" data-ds="${esc(p.slug)}" ${busy || !(T.ms && T.ms.ollama) ? 'disabled' : ''} title="${T.ms && T.ms.ollama ? '' : 'Start Ollama first'}">${ds ? 'Rebuild' : 'Build'}</button></div></div>
            <div><b class="small">2 · Fine-tune (QLoRA on your GPU)</b><div class="row" style="margin-top:4px"><select data-o="base">${p.bases.map(x => `<option value="${esc(x.id)}" ${T.base === x.id ? 'selected' : ''}>${esc(x.id.split('/').pop())} · ${x.params}B · ${esc(x.license)}</option>`).join('')}</select>
              <select data-o="epochs">${[1, 2, 3, 4].map(n => `<option ${T.epochs === n ? 'selected' : ''} value="${n}">${n} epoch${n > 1 ? 's' : ''}</option>`).join('')}</select>
              <button class="btn sm pri" data-ft="${esc(p.slug)}" ${busy || !ds || !ready ? 'disabled' : ''} title="${!ready ? 'Set up the training Python first' : !ds ? 'Build a training set first' : 'Needs Ollama running at the end to import the model'}">Fine-tune</button></div>
              <div class="small dim">${esc((p.bases.find(x => x.id === T.base) || p.bases[0]).note || '')}. First run downloads the base model (about 8 GB for 4B) to the E: drive. Training a 4B model on a few hundred examples takes roughly 15 to 40 minutes on an 8 GB GPU.</div></div>
            <div><b class="small">3 · Result</b><div class="small">${tr ? `${tr.imported === false ? `<span class="pill warn">trained · not in Ollama yet</span>` : `<span class="pill ok">${esc(tr.model)}</span> in Ollama${tr.imported_as ? ' · ' + esc(tr.imported_as) : ''}`} · ${tr.examples ?? '?'} examples · ${tr.minutes ?? '?'} min<br>check loss ${tr.val_loss_before != null ? tr.val_loss_before.toFixed(3) + ' → ' : ''}<b>${tr.val_loss != null ? tr.val_loss.toFixed(3) : '?'}</b> <span class="dim">(lower = closer to the examples)</span>
              ${tr.imported === false ? `<div class="dim" style="margin-top:4px">${esc(tr.import_help || '')}</div>${(tr.import_error || []).map(x => `<div class="dim mono" style="font-size:11px">${esc(x)}</div>`).join('')}<div class="dim">Kept: ${esc(tr.run || '')}</div><div class="row" style="margin-top:4px"><button class="btn sm pri" data-imp="${esc(p.slug)}" ${busy ? 'disabled' : ''}>Import into Ollama</button></div>`
                : `<div class="row" style="margin-top:4px"><button class="btn sm" data-test="${esc(tr.model)}" data-proj="${esc(p.slug)}">Bake-off it + run agent tests</button></div>`}` : '<span class="dim">Nothing trained yet. When it is, it shows up here and in the bake-off, so you can prove it beats the base models before using it.</span>'}</div></div></div></details></div>`;
    }

    // ------------------------------------------------------------ events
    async function click(e) {
      const x = e.target.closest('[data-x]'); const res = T.b ? T.b.results.models || {} : {};
      if (x) { const k = x.dataset.x;
        if (k === 'all') chatModels().forEach(n => T.sel.add(n)); if (k === 'none') T.sel.clear(); if (k === 'untested') { T.sel.clear(); chatModels().filter(n => !res[n]).forEach(n => T.sel.add(n)); }
        if (k === 'start') return startBench([...T.sel], T.project);
        if (k === 'cancel') { await api('/api/bench/cancel', {}); toast('Stopping after the current task…'); }
        if (k === 'jcancel') { await api('/api/advise/cancel', {}); toast('Cancelling…'); }
        return draw(); }
      const f = e.target.closest('[data-forget]'); if (f) { e.stopPropagation(); if (!await Studio.confirmBox('Delete this result?', short(f.dataset.forget) + ' goes back to "not tested".', 'Delete', true)) return; await api('/api/bench/forget', {model: f.dataset.forget}); T.b = await api('/api/bench/status'); T.a = await api('/api/advise'); return draw(); }
      const u = e.target.closest('[data-use]'); if (u) { const id = 'ollama/' + u.dataset.use; Studio.setModel ? Studio.setModel(id) : null; toast('Chat model: ' + short(u.dataset.use)); return; }
      const d = e.target.closest('tr[data-d]'); if (d) { T.detail = T.detail === d.dataset.d ? null : d.dataset.d; return draw(); }
      const ds = e.target.closest('[data-ds]'); if (ds) { try { await api('/api/advise/dataset', {slug: ds.dataset.ds, teacher: T.teacher, per_tool: T.per}); T.a.job = await api('/api/advise/job'); log('Model Lab: building a training set for ' + ds.dataset.ds); } catch (er) { toast(er.message, 'err'); } return draw(); }
      const ft = e.target.closest('[data-ft]'); if (ft) {
        if (!await Studio.confirmBox('Start fine-tuning?', `Trains a LoRA on ${T.base.split('/').pop()} for "${ft.dataset.ft}" on your GPU for ${T.epochs} epoch(s), then imports it into Ollama. The first run downloads the base model (several GB) from Hugging Face to E:. The GPU is busy until it finishes; you can cancel any time.`, 'Start')) return;
        try { await api('/api/advise/train', {slug: ft.dataset.ft, base: T.base, epochs: T.epochs, rank: T.rank}); T.a.job = await api('/api/advise/job'); log('Model Lab: fine-tuning for ' + ft.dataset.ft); } catch (er) { toast(er.message, 'err'); } return draw(); }
      const im = e.target.closest('[data-imp]'); if (im) { try { await api('/api/advise/import', {slug: im.dataset.imp}); T.a.job = await api('/api/advise/job'); log('Model Lab: importing the fine-tune for ' + im.dataset.imp); } catch (er) { toast(er.message, 'err'); } return draw(); }
      const te = e.target.closest('[data-test]'); if (te) { T.view = 'bake'; T.sel = new Set([te.dataset.test]); T.project = te.dataset.proj; return startBench([te.dataset.test], te.dataset.proj); }
    }
    function change(e) {
      const m = e.target.closest('[data-m]'); if (m) { m.checked ? T.sel.add(m.dataset.m) : T.sel.delete(m.dataset.m); return draw(); }
      const o = e.target.closest('[data-o]'); if (!o) return; const k = o.dataset.o;
      if (k === 'think') T.think = o.checked; else if (k === 'project') T.project = o.value; else if (k === 'teacher') T.teacher = o.value; else if (k === 'base') T.base = o.value;
      else if (k === 'per') T.per = +o.value; else if (k === 'epochs') T.epochs = +o.value; draw();
    }
    async function startBench(models, project) {
      if (!(T.ms && T.ms.ollama)) { if (!await Studio.confirmBox('Start Ollama?', 'The bake-off needs Ollama running. Start it now? Studio stops it again when you close Studio.', 'Start Ollama')) return; await startOllama(); }
      try { await api('/api/bench/start', {models, think: T.think, project: project || ''}); T.b = await api('/api/bench/status'); log(`Model Lab: bake-off started for ${models.length} model(s)`); } catch (e) { toast(e.message, 'err'); }
      T.view = 'bake'; draw(); Studio.drawCrumbs();
    }
    openTab(T);
  }
  cmd('lab', 'Open Model Lab (bake-off + harness advisor)', () => open(), 'Ctrl+Shift+L', 'AI');
  cmd('labAdvise', 'Harness Advisor: Which Model / Fine-tune for Each Agent', () => open('advise'), '', 'AI');
  Studio.openLab = open;
})();
