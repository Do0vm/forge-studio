/* SOURCE CONTROL (side bar): everything that changed, in one place.
   1. Unsaved edits: AI edits you applied and your own typing, across all open files. Review them as one diff, save
      them all (each save keeps a backup), or throw a file's edits away.
   2. Git: branch, staged/unstaged files with diffs, stage, unstage, discard (backed up first), commit, pull, push.
      Changed files light up green in the 3D graph (Colour → Git changes).
   3. Commits: recent history; click one to see its diff.
   4. Backups: every version Studio saved over for the current file; compare with now, or restore (the current version
      is backed up first, so a restore can be undone too). */
(function () {
  'use strict';
  const {ST, $, esc, api, toast, log, side, showSide, refreshSide, cmd, confirmBox, openTab, base, rel, rootOf, activeTab} = Studio;
  const G = {st: {}, log: {}, open: {unsaved: true, git: true, commits: false, backups: true}, msg: {}, busy: false};
  const ago = t => { const s = Date.now() / 1000 - t; return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago'; };
  const LET = {modified: 'M', added: 'A', deleted: 'D', renamed: 'R', untracked: 'U', conflict: '!', copied: 'C', 'type changed': 'T', changed: 'M'};

  // ------------------------------------------------------------ diff rendering
  function fileDiff(a, b) {
    // trim the identical head and tail first so big files diff fast; keep 3 lines of context either side
    const A = a.split('\n'), B = b.split('\n'); let h = 0; while (h < A.length && h < B.length && A[h] === B[h]) h++;
    let t = 0; while (t < A.length - h && t < B.length - h && A[A.length - 1 - t] === B[B.length - 1 - t]) t++;
    if (h === A.length && h === B.length) return {start: 1, rows: []};
    const mid = Studio.diffLines(A.slice(h, A.length - t).join('\n'), B.slice(h, B.length - t).join('\n'));
    const rows = [...A.slice(Math.max(0, h - 3), h).map(l => [' ', l]), ...mid, ...A.slice(A.length - t, A.length - t + 3).map(l => [' ', l])];
    return {start: Math.max(1, h - 2), rows: rows.slice(0, 6000)};
  }
  function rowsHtml(rows) {
    const out = []; let ctx = 0;
    rows.forEach(([k, l], i) => { if (k === ' ') { const near = rows.slice(Math.max(0, i - 3), i + 4).some(r => r[0] !== ' '); if (!near) { if (!ctx++) out.push('<div class="hunk">⋯</div>'); return; } } ctx = 0;
      out.push(`<div class="${k === '+' ? 'add' : k === '-' ? 'del' : 'ctx'}">${k} ${esc(l)}</div>`); });
    return out.join('');
  }
  function unifiedHtml(text) {
    return (text || '').split('\n').map(l => { const c = l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') || l.startsWith('index ') ? 'meta' : l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx';
      return `<div class="${c}">${esc(l)}</div>`; }).join('') || '<div class="dim">No differences.</div>';
  }
  function diffTab(id, title, crumbs, html, extra) {
    const ex = ST.tabs.find(t => t.id === id); if (ex) { ex.set(html, extra); Studio.activate(id); return ex; }
    const T = {id, title, icon: '±', lang: 'markdown', crumbs: () => crumbs,
      mount(el) { el.innerHTML = `<div class="vhead"><span class="barline">DIFF</span><span class="ttl">${esc(title)}</span><span class="sp"></span><span class="dacts"></span></div><div class="diff difftab"></div>`; T.set(html, extra); },
      set(h, x) { T.el.querySelector('.difftab').innerHTML = h; T.el.querySelector('.dacts').innerHTML = x ? x.html : ''; T.el.querySelector('.dacts').onclick = x ? x.onclick : null; }};
    return openTab(T);
  }

  // ------------------------------------------------------------ data
  async function refresh() {
    await Promise.all(ST.roots.map(async r => { try { G.st[r] = await api('/api/git/status?root=' + encodeURIComponent(r)); } catch (e) { G.st[r] = {error: e.message}; }
      if (G.open.commits) try { G.log[r] = (await api('/api/git/log?n=30&root=' + encodeURIComponent(r))).commits; } catch (e) { G.log[r] = []; } }));
    const t = curFile(); if (t && G.open.backups) try { G.backups = {path: t.path, items: (await api('/api/history?path=' + encodeURIComponent(t.path))).items}; } catch (e) { G.backups = null; } else G.backups = null;
    const n = Object.values(G.st).reduce((s, x) => s + ((x && x.files) || []).length, 0); ST.gitCount = n; Studio.drawActivity();
  }
  function curFile() { const t = activeTab(); if (t && t.ed && t.path) { G.lastFile = t; return t; } return G.lastFile && ST.tabs.includes(G.lastFile) ? G.lastFile : ST.tabs.filter(x => x.ed && x.path).pop() || null; }
  const dirty = () => ST.tabs.filter(t => t.ed && t.dirty);

  // ------------------------------------------------------------ side panel
  side('scm', {title: 'Source control', actions: () => `<button class="iconbtn" data-g="refresh" data-tipt="Refresh">⟳</button>`, async render(el) {
    el.innerHTML = '<div class="pad dim">Reading git…</div>'; await refresh(); draw(el);
  }});
  function sect(k, title, body, tip) { return `<div class="sect ${G.open[k] ? '' : 'closed'}"><h4 data-sec="${k}" ${tip ? `data-tip="${tip}"` : ''}><span class="car">▾</span>${title}</h4><div class="sb">${body}</div></div>`; }
  function draw(el) {
    el = el || $('#sidebody'); if (ST.side !== 'scm') return;
    const d = dirty();
    let html = sect('unsaved', `UNSAVED EDITS (${d.length})`, d.length ? `<div class="pad" style="padding-bottom:4px"><div class="row"><button class="btn pri sm" data-g="review">Review all</button><button class="btn sm" data-g="saveall">Save all</button></div>
        <div class="small dim" style="margin-top:4px">AI edits you applied and your own typing. Each save keeps a backup.</div></div>`
      + d.map(t => { const r = fileDiff(t.saved || '', t.ed.value).rows; const a = r.filter(x => x[0] === '+').length, m = r.filter(x => x[0] === '-').length;
        return `<div class="tr scmf" data-tab="${esc(t.id)}"><span class="fi y">●</span><span class="nm">${esc(base(t.path))}<span class="dim small"> ${esc(rel(t.path).split('/').slice(0, -1).join('/'))}</span></span><span class="ex"><span class="g">+${a}</span> <span class="r">−${m}</span>
          <button class="iconbtn" data-u="diff" data-tipt="Show the changes">±</button><button class="iconbtn" data-u="save" data-tipt="Save (keeps a backup)">✓</button><button class="iconbtn" data-u="drop" data-tipt="Throw these edits away">↺</button></span></div>`; }).join('')
      : '<div class="pad small dim">Nothing unsaved. AI edits you apply show up here until you save them.</div>', 'scm_unsaved');
    for (const r of ST.roots) {
      const s = G.st[r] || {}; const name = base(r);
      if (s.error) { html += sect('git', `GIT · ${esc(name)}`, `<div class="pad note bad">${esc(s.error)}</div>`, 'scm_git'); continue; }
      if (!s.repo) { html += sect('git', `GIT · ${esc(name)}`, `<div class="pad small dim">Not a git repository. Run <code>git init</code> in the terminal to start tracking changes.</div>`, 'scm_git'); continue; }
      const staged = s.files.filter(f => f.staged), un = s.files.filter(f => f.unstaged || f.status === 'untracked');
      const row = (f, kind) => `<div class="tr scmf" data-root="${esc(r)}" data-p="${esc(f.path)}" data-k="${kind}" data-st="${esc(f.status)}"><span class="fi ${f.status === 'deleted' ? 'r' : f.status === 'untracked' ? 'c' : 'g'}">${LET[f.status] || 'M'}</span>
        <span class="nm">${esc(base(f.path))}<span class="dim small"> ${esc(f.path.split('/').slice(0, -1).join('/'))}</span></span><span class="ex">
        <button class="iconbtn" data-a="diff" data-tipt="Diff">±</button>${kind === 'staged' ? '<button class="iconbtn" data-a="unstage" data-tipt="Unstage">−</button>' : `<button class="iconbtn" data-a="discard" data-tipt="Discard changes (backed up first)">↺</button><button class="iconbtn" data-a="stage" data-tipt="Stage">+</button>`}</span></div>`;
      html += sect('git', `GIT · ${esc(name)} <span class="dim">⎇ ${esc(s.branch)}${s.ahead ? ' ↑' + s.ahead : ''}${s.behind ? ' ↓' + s.behind : ''}</span>`,
        `<div class="pad" style="padding-bottom:4px"><textarea class="scmmsg" data-root="${esc(r)}" rows="2" placeholder="Commit message (Ctrl+Enter commits)">${esc(G.msg[r] || '')}</textarea>
          <div class="row" style="margin-top:4px"><button class="btn pri sm" data-r="${esc(r)}" data-c="commit">${staged.length ? `Commit ${staged.length}` : 'Stage all + commit'}</button>
          <button class="btn sm" data-r="${esc(r)}" data-c="pull" data-tipt="git pull --ff-only">Pull</button><button class="btn sm" data-r="${esc(r)}" data-c="push" data-tipt="git push to ${esc(s.upstream || 'the remote')}">Push${s.ahead ? ' ' + s.ahead : ''}</button>
          <button class="btn sm" data-r="${esc(r)}" data-c="3d" data-tipt="Open the 3D graph coloured by git changes">3D</button></div></div>
          ${staged.length ? `<div class="pad label" style="padding-bottom:2px">STAGED (${staged.length}) <button class="btn link" data-r="${esc(r)}" data-c="unstageall">unstage all</button></div>${staged.map(f => row(f, 'staged')).join('')}` : ''}
          <div class="pad label" style="padding-bottom:2px">CHANGES (${un.length})${un.length ? ` <button class="btn link" data-r="${esc(r)}" data-c="stageall">stage all</button>` : ''}</div>${un.slice(0, 400).map(f => row(f, 'unstaged')).join('') || '<div class="pad small dim">Working tree clean.</div>'}`, 'scm_git');
    }
    html += sect('commits', 'COMMITS', G.open.commits ? ST.roots.map(r => (G.log[r] || []).map(c => `<div class="tr scmc" data-root="${esc(r)}" data-h="${esc(c.hash)}" style="height:auto;padding:4px 10px">
        <span class="fi c">◆</span><span class="nm">${esc(c.subject)}<div class="small dim">${esc(c.short)} · ${esc(c.author)} · ${esc((c.date || '').slice(0, 16).replace('T', ' '))} · <span class="g">+${c.add}</span> <span class="r">−${c.rm}</span></div></span></div>`).join('')).join('') || '<div class="pad small dim">No commits.</div>' : '', 'scm_commits');
    const b = G.backups;
    html += sect('backups', `BACKUPS${b ? ' · ' + esc(base(b.path)) : ''}`, !b ? '<div class="pad small dim">Open a file to see the versions Studio kept for it.</div>' : b.items.length ? b.items.slice(0, 60).map(x => `<div class="tr scmb" data-b="${esc(x.b)}" style="height:auto;padding:4px 10px">
        <span class="fi dim">⟲</span><span class="nm">${new Date(x.at * 1000).toLocaleString()}<div class="small dim">${ago(x.at)} · ${Studio.fmtB(x.size || 0)}${x.exact ? '' : ' · matched by name'}</div></span><span class="ex"><button class="iconbtn" data-bk="cmp" data-tipt="Compare with now">±</button><button class="iconbtn" data-bk="restore" data-tipt="Restore this version (the current one is backed up first)">↶</button></span></div>`).join('')
      : '<div class="pad small dim">No backups yet: Studio keeps one every time you save over this file.</div>', 'scm_backups');
    el.innerHTML = html;
    el.querySelectorAll('.scmmsg').forEach(ta => { ta.oninput = () => { G.msg[ta.dataset.root] = ta.value; }; ta.onkeydown = e => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); commit(ta.dataset.root); } }; });
  }
  async function onClick(e) {
    if (ST.side !== 'scm') return;
    const sec = e.target.closest('[data-sec]'); if (sec) { const k = sec.dataset.sec; G.open[k] = !G.open[k]; if (G.open[k] && (k === 'commits' || k === 'backups')) await refresh(); draw(); return; }
    if (e.target.closest('[data-g="refresh"]')) return refreshSide();
    const g = e.target.closest('[data-g]'); if (g) { if (g.dataset.g === 'review') return reviewAll(); if (g.dataset.g === 'saveall') { for (const t of dirty()) await Studio.save(t); return refreshSide(); } }
    const u = e.target.closest('[data-u]'); if (u) { const t = ST.tabs.find(x => x.id === u.closest('[data-tab]').dataset.tab); if (!t) return;
      if (u.dataset.u === 'diff') return reviewOne(t); if (u.dataset.u === 'save') { await Studio.save(t); return refreshSide(); }
      if (u.dataset.u === 'drop' && await confirmBox('Throw these edits away?', `${base(t.path)} goes back to the saved version. Unsaved edits can't be recovered.`, 'Throw away', true)) { t.ed.replaceRange(0, t.ed.value.length, t.saved || ''); t.dirty = false; Studio.drawTabs(); return draw(); } return; }
    const fu = e.target.closest('[data-tab]'); if (fu && !e.target.closest('button')) { Studio.activate(fu.dataset.tab); return; }
    const a = e.target.closest('[data-a]'); if (a) { const r = a.closest('[data-root]'); return fileAct(a.dataset.a, r.dataset.root, r.dataset.p, r.dataset.k, r.dataset.st); }
    const f = e.target.closest('.scmf[data-p]'); if (f) return fileAct('diff', f.dataset.root, f.dataset.p, f.dataset.k, f.dataset.st);
    const c = e.target.closest('[data-c]'); if (c) return rootAct(c.dataset.c, c.dataset.r);
    const cm = e.target.closest('.scmc'); if (cm) return showCommit(cm.dataset.root, cm.dataset.h);
    const bk = e.target.closest('[data-bk]'); if (bk) return backupAct(bk.dataset.bk, bk.closest('[data-b]').dataset.b);
  }
  $('#sidebody').addEventListener('click', onClick);
  $('#sidehead').addEventListener('click', e => { if (ST.side === 'scm' && e.target.closest('[data-g="refresh"]')) refreshSide(); });

  function reviewOne(t) { const d = fileDiff(t.saved || '', t.ed.value); diffTab('udiff:' + t.path.toLowerCase(), 'Unsaved · ' + base(t.path), [base(rootOf(t.path) || ''), 'Unsaved edits', base(t.path)], `<div class="fhead">${esc(rel(t.path))}</div>` + rowsHtml(d.rows),
    {html: '<button class="btn pri sm" data-x="save">Save</button>', onclick: async e => { if (e.target.closest('[data-x="save"]')) { await Studio.save(t); refreshSide(); toast('Saved ' + base(t.path)); } }}); }
  function reviewAll() {
    const d = dirty(); if (!d.length) return toast('Nothing unsaved');
    diffTab('udiff:all', 'Unsaved edits (' + d.length + ')', ['Source control', 'Unsaved edits'], d.map(t => `<div class="fhead">${esc(rel(t.path))}</div>` + rowsHtml(fileDiff(t.saved || '', t.ed.value).rows)).join(''),
      {html: '<button class="btn pri sm" data-x="saveall">Save all</button>', onclick: async e => { if (e.target.closest('[data-x="saveall"]')) { for (const t of dirty()) await Studio.save(t); refreshSide(); toast('All saved (backups kept)'); } }});
  }
  async function fileAct(a, root, p, kind, st) {
    try {
      if (a === 'diff') { const j = await api(`/api/git/diff?root=${encodeURIComponent(root)}&path=${encodeURIComponent(p)}${kind === 'staged' ? '&staged=1' : ''}${st === 'untracked' ? '&untracked=1' : ''}`);
        return diffTab('gdiff:' + root.toLowerCase() + ':' + p, base(p) + (kind === 'staged' ? ' (staged)' : ' (git)'), [base(root), 'git diff', p], unifiedHtml(j.diff),
          {html: `<button class="btn sm" data-x="open">Open file</button>`, onclick: e => { if (e.target.closest('[data-x="open"]')) Studio.openFile(gitPath(root, p)); }}); }
      if (a === 'stage') await api('/api/git/stage', {root, paths: [p]});
      if (a === 'unstage') await api('/api/git/unstage', {root, paths: [p]});
      if (a === 'discard') { if (!await confirmBox('Discard changes?', `${p} goes back to the last commit${st === 'untracked' ? ' (it is a new file, so it is deleted)' : ''}. Studio keeps a backup of your version first.`, 'Discard', true)) return;
        await api('/api/git/discard', {root, paths: [p]}); log('discarded changes in ' + p + ' (backup kept)', 'warn'); }
      refreshSide();
    } catch (e) { toast(e.message, 'err'); }
  }
  function gitPath(root, p) { const s = G.st[root] || {}; return (s.root || root).replace(/[\\/]$/, '') + '\\' + p.replace(/\//g, '\\'); }
  async function commit(root) {
    const msg = (G.msg[root] || '').trim(); if (!msg) return toast('Write a commit message first', 'err');
    try { const s = G.st[root] || {}; if (!(s.files || []).some(f => f.staged)) await api('/api/git/stage', {root, paths: []});
      const r = await api('/api/git/commit', {root, message: msg}); G.msg[root] = ''; toast('Committed ' + r.head); log('git commit ' + r.head + ': ' + msg.split('\n')[0], 'ok'); refreshSide(); }
    catch (e) { toast(e.message, 'err'); }
  }
  async function rootAct(c, root) {
    try {
      if (c === 'commit') return commit(root);
      if (c === 'stageall') await api('/api/git/stage', {root, paths: []});
      if (c === 'unstageall') await api('/api/git/unstage', {root, paths: []});
      if (c === '3d') { Studio.open3d(root); setTimeout(() => { const t = ST.tabs.find(x => x.id === 'graph3d:' + root.toLowerCase()); if (t) { const s = t.el.querySelector('.g3color'); s.value = 'changes'; s.dispatchEvent(new Event('change')); } }, 600); return; }
      if (c === 'pull' || c === 'push') { const s = G.st[root] || {};
        if (c === 'push' && !await confirmBox('Push to the remote?', `Send ${s.ahead || 'your'} commit${s.ahead === 1 ? '' : 's'} on ${s.branch} to ${s.upstream || 'its remote'}. Anyone with access to that repository will see them.`, 'Push')) return;
        toast((c === 'push' ? 'Pushing' : 'Pulling') + '…'); const r = await api('/api/git/' + c, {root}); log(`git ${c}: ${(r.out || 'done').trim().split('\n').pop()}`, 'ok'); toast(c === 'push' ? 'Pushed' : 'Up to date'); }
      refreshSide();
    } catch (e) { toast(e.message, 'err'); log('git: ' + e.message, 'err'); }
  }
  async function showCommit(root, h) {
    try { const j = await api(`/api/git/show?root=${encodeURIComponent(root)}&hash=${encodeURIComponent(h)}`);
      diffTab('gshow:' + h, 'Commit ' + h.slice(0, 7), [base(root), 'Commits', h.slice(0, 7)], `<div class="fhead">${j.files.length} files: ${j.files.slice(0, 30).map(f => esc(f.path)).join(', ')}</div>` + unifiedHtml(j.diff)); }
    catch (e) { toast(e.message, 'err'); }
  }
  async function backupAct(k, b) {
    const t = curFile(); if (!t) return;
    try {
      const j = await api('/api/history/file?b=' + encodeURIComponent(b));
      if (k === 'cmp') return diffTab('bdiff:' + b, 'Backup vs now · ' + base(t.path), [base(t.path), 'Backups', b.split('/')[0]], `<div class="fhead">− backup ${esc(b)}   + now (editor)</div>` + rowsHtml(fileDiff(j.text, t.ed.value).rows),
        {html: '<button class="btn sm" data-x="restore">Restore this version</button>', onclick: e => { if (e.target.closest('[data-x="restore"]')) backupAct('restore', b); }});
      if (k === 'restore') { if (!await confirmBox('Restore this version?', `${base(t.path)} on disk becomes the backup from ${b.split('/')[0]}. The current file is backed up first, so you can undo this too.`, 'Restore')) return;
        if (t.dirty && !await confirmBox('Unsaved edits', 'The open file has unsaved edits; restoring replaces them in the editor.', 'Replace them', true)) return;
        const r = await api('/api/history/restore', {b, path: t.path}); t.ed.replaceRange(0, t.ed.value.length, j.text); t.saved = j.text; t.mtime = r.mtime; t.dirty = false; Studio.drawTabs(); log('restored ' + t.path + ' from ' + b, 'ok'); toast('Restored'); refreshSide(); }
    } catch (e) { toast(e.message, 'err'); }
  }
  setInterval(async () => {
    if (ST.side !== 'scm' || $('#side').classList.contains('hide') || document.activeElement.closest('.scmmsg')) return;
    const n = dirty().length, f = curFile(), fp = f ? f.path : '';
    if (fp !== G.lastPath && G.open.backups) { G.lastPath = fp; try { G.backups = f ? {path: fp, items: (await api('/api/history?path=' + encodeURIComponent(fp))).items} : null; } catch (e) { G.backups = null; } G.lastDirty = n; return draw(); }
    if (n !== G.lastDirty) { G.lastDirty = n; draw(); }
  }, 1500);
  cmd('scm', 'Source Control', () => showSide('scm'), 'Ctrl+Shift+H', 'View');
  cmd('reviewUnsaved', 'Review All Unsaved Edits', reviewAll, '', 'AI');
  Studio.gitDiff = (root, p) => fileAct('diff', root, p, 'unstaged', '');
  (window.StudioBoot = window.StudioBoot || []).push(async () => { for (const r of ST.roots) { try { G.st[r] = await api('/api/git/status?root=' + encodeURIComponent(r)); } catch (e) {} } ST.gitCount = Object.values(G.st).reduce((s, x) => s + ((x && x.files) || []).length, 0); Studio.drawActivity(); });
})();
