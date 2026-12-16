/* Forge Studio editor: a light code editor (textarea + highlighted layer), file tabs, save, find, diff, and applying AI edits. */
(function () {
  'use strict';
  const {ST, $, esc, api, toast, log, openTab, activeTab, drawTabs, drawStatus, cmd, base, rel, rootOf, prompt, confirmBox, dialog} = Studio;

  // ------------------------------------------------------------ highlighting
  const KW = {
    python: 'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self cls',
    javascript: 'await break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new null of return static super switch this throw true false try typeof undefined var void while with yield async',
    lua: 'and break do else elseif end false for function goto if in local nil not or repeat return then true until while',
    csharp: 'abstract as base bool break byte case catch char class const continue decimal default delegate do double else enum event false finally float for foreach if in int interface internal is long namespace new null object out override private protected public readonly ref return sealed short static string struct switch this throw true try typeof uint using var virtual void while async await',
    cpp: 'auto bool break case catch char class const constexpr continue default delete do double else enum explicit extern false float for friend if inline int long namespace new nullptr operator private protected public return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while include define',
    rust: 'as async await break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while',
    go: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil',
    java: 'abstract boolean break byte case catch char class const continue default do double else enum extends final finally float for if implements import instanceof int interface long new null package private protected public return short static super switch this throw throws true false try void volatile while',
    shell: 'if then else elif fi for while do done case esac function in return export local echo exit',
    powershell: 'begin break catch continue data do dynamicparam else elseif end exit filter finally for foreach from function if in param process return switch throw trap try until using var while',
  };
  KW.typescript = KW.javascript + ' interface type enum implements private public protected readonly declare namespace abstract as keyof';
  KW.c = KW.cpp;
  const BUILTIN = {python: 'print len range dict list set tuple str int float bool open isinstance super enumerate zip map filter sorted min max sum any all getattr setattr hasattr type object Exception ValueError KeyError OSError',
    javascript: 'console document window Math JSON Object Array String Number Promise Map Set Date Error fetch setTimeout clearTimeout require module exports'};
  BUILTIN.typescript = BUILTIN.javascript;
  const cache = {};
  function rxFor(lang) {
    if (cache[lang]) return cache[lang];
    const kw = KW[lang] ? new Set(KW[lang].split(' ')) : new Set(), bi = BUILTIN[lang] ? new Set(BUILTIN[lang].split(' ')) : new Set();
    let parts;
    if (lang === 'python') parts = [['c', /#[^\n]*/], ['s', /[rbfuRBFU]{0,2}("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')/], ['a', /@[\w.]+/], ['n', /\b(?:0[xob][\da-fA-F_]+|\d[\d_]*\.?\d*(?:e[+-]?\d+)?j?)\b/], ['w', /[A-Za-z_]\w*/]];
    else if (lang === 'html' || lang === 'xml' || lang === 'svg') parts = [['c', /<!--[\s\S]*?-->/], ['t', /<\/?[\w:-]+/], ['p', /\/?>/], ['a', /\s[\w:-]+(?==)/], ['s', /"[^"]*"|'[^']*'/]];
    else if (lang === 'css') parts = [['c', /\/\*[\s\S]*?\*\//], ['s', /"[^"]*"|'[^']*'/], ['a', /[\w-]+(?=\s*:[^;{]*[;}])/], ['n', /#[\da-fA-F]{3,8}\b|-?\d*\.?\d+(?:px|em|rem|%|s|ms|vh|vw|deg|fr)?\b/], ['t', /[.#]?[\w-]+(?=[^{}]*\{)/], ['k', /@[\w-]+|!important/]];
    else if (lang === 'json') parts = [['a', /"(?:\\.|[^"\\])*"(?=\s*:)/], ['s', /"(?:\\.|[^"\\])*"/], ['n', /-?\d+\.?\d*(?:e[+-]?\d+)?/], ['k', /\b(?:true|false|null)\b/]];
    else if (lang === 'markdown') parts = [['h', /^#{1,6} [^\n]*/m], ['s', /```[\s\S]*?```|`[^`\n]+`/], ['k', /\*\*[^*\n]+\*\*/], ['p', /\[[^\]\n]+\]\([^)\n]+\)/], ['c', /^>[^\n]*/m], ['b', /^\s*[-*+] |^\s*\d+\. /m]];
    else if (lang === 'shell' || lang === 'powershell' || lang === 'yaml' || lang === 'toml') parts = [['c', /#[^\n]*/], ['s', /"(?:\\.|[^"\\])*"|'[^']*'/], ['a', /\$[\w:{}]+|^[\w.-]+(?=\s*[:=])/m], ['n', /\b\d+\.?\d*\b/], ['w', /[A-Za-z_][\w-]*/]];
    else if (lang === 'batch') parts = [['c', /^\s*(?:rem|::)[^\n]*/im], ['s', /"[^"\n]*"/], ['a', /%[\w~]+%?/], ['w', /[A-Za-z_]\w*/]];
    else if (lang === 'sql') parts = [['c', /--[^\n]*/], ['s', /'(?:''|[^'])*'/], ['n', /\b\d+\.?\d*\b/], ['w', /[A-Za-z_]\w*/]];
    else if (KW[lang]) parts = [['c', lang === 'lua' ? /--\[\[[\s\S]*?\]\]|--[^\n]*/ : /\/\*[\s\S]*?\*\/|\/\/[^\n]*/], ['s', /`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/], ['a', lang === 'cpp' || lang === 'c' ? /#\s*\w+/ : /@\w+/], ['n', /\b(?:0[xob][\da-fA-F_]+|\d[\d_]*\.?\d*(?:e[+-]?\d+)?[fFuUlLn]*)\b/], ['w', /[A-Za-z_$][\w$]*/]];
    else parts = [];
    const rx = parts.length ? new RegExp(parts.map(p => '(' + p[1].source + ')').join('|'), 'g' + (parts.some(p => p[1].flags.includes('m')) ? 'm' : '') + (parts.some(p => p[1].flags.includes('i')) ? 'i' : '')) : null;
    if (lang === 'sql') { 'select from where insert into values update set delete create table alter drop join left right inner outer on group by order having limit as and or not null is in like distinct union primary key foreign references index'.split(' ').forEach(w => kw.add(w)); }
    return cache[lang] = {rx, kinds: parts.map(p => p[0]), kw, bi, ci: lang === 'sql' || lang === 'batch'};
  }
  function highlight(text, lang) {
    const L = rxFor(lang); if (!L.rx || text.length > 400000) return esc(text) + '\n';
    let out = '', last = 0; L.rx.lastIndex = 0; let m;
    while ((m = L.rx.exec(text))) {
      if (m[0] === '') { L.rx.lastIndex++; continue; }
      const gi = m.slice(1).findIndex(x => x !== undefined); let kind = L.kinds[gi]; const tok = m[0];
      out += esc(text.slice(last, m.index));
      if (kind === 'w') { const w = L.ci ? tok.toLowerCase() : tok; kind = L.kw.has(w) ? 'k' : L.bi.has(tok) ? 'b' : (text[L.rx.lastIndex] === '(' || /\s*\(/.test(text.slice(L.rx.lastIndex, L.rx.lastIndex + 3)) && text[L.rx.lastIndex] !== ' ') ? 'f' : /^[A-Z][a-z]/.test(tok) ? 't' : ''; }
      out += kind ? `<span class="tk-${kind}">${esc(tok)}</span>` : esc(tok); last = L.rx.lastIndex;
    }
    return out + esc(text.slice(last)) + '\n';
  }
  const COMMENT = {python: '#', shell: '#', powershell: '#', yaml: '#', toml: '#', lua: '--', sql: '--', batch: 'REM ', javascript: '//', typescript: '//', csharp: '//', cpp: '//', c: '//', rust: '//', go: '//', java: '//', css: null, html: null};

  // ------------------------------------------------------------ editor component
  function Editor(host, text, lang, onChange) {
    host.innerHTML = `<div class="ed"><div class="gut"></div><div class="area"><div class="curline"></div><pre aria-hidden="true"></pre><textarea spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off"></textarea></div></div>`;
    const ta = host.querySelector('textarea'), pre = host.querySelector('pre'), gut = host.querySelector('.gut'), cur = host.querySelector('.curline'), area = host.querySelector('.area');
    ta.value = text; let lines = -1, hT = 0, marks = new Set();
    const lh = () => parseFloat(getComputedStyle(ta).lineHeight) || 21;
    function paint() { pre.innerHTML = highlight(ta.value, lang); const n = ta.value.split('\n').length; if (n !== lines) { lines = n; drawGut(); } sync(); }
    function drawGut() { let h = ''; const c = lineOf(ta.selectionStart); for (let i = 1; i <= lines; i++) h += `<div class="${i === c ? 'cur' : ''}${marks.has(i) ? ' mark' : ''}">${i}</div>`; gut.innerHTML = h; }
    function sync() { pre.scrollTop = ta.scrollTop; pre.scrollLeft = ta.scrollLeft; gut.scrollTop = ta.scrollTop; cur.style.top = (8 + (lineOf(ta.selectionStart) - 1) * lh() - ta.scrollTop) + 'px'; }
    function lineOf(pos) { let n = 1; const v = ta.value; for (let i = 0; i < pos && i < v.length; i++) if (v.charCodeAt(i) === 10) n++; return n; }
    function caret() { const v = ta.value, p = ta.selectionStart; const ln = lineOf(p); const col = p - v.lastIndexOf('\n', p - 1); return {ln, col, sel: ta.selectionEnd - ta.selectionStart}; }
    function lineStart(n) { const v = ta.value; let p = 0; for (let i = 1; i < n; i++) { p = v.indexOf('\n', p) + 1; if (p === 0) return v.length; } return p; }
    function goto(n, flash) {
      n = Math.max(1, Math.min(n, ta.value.split('\n').length)); const p = lineStart(n); ta.focus(); ta.setSelectionRange(p, p);
      ta.scrollTop = Math.max(0, (n - 1) * lh() - area.clientHeight / 3); sync(); drawGut();
      if (flash) { const f = document.createElement('div'); f.className = 'flash'; f.style.top = (8 + (n - 1) * lh() - ta.scrollTop) + 'px'; area.appendChild(f); setTimeout(() => f.remove(), 1700); }
    }
    function insert(t) { document.execCommand('insertText', false, t); }
    ta.addEventListener('input', () => { clearTimeout(hT); hT = setTimeout(paint, ta.value.length > 150000 ? 120 : 0); onChange(); });
    ta.addEventListener('scroll', sync);
    ['keyup', 'click', 'select'].forEach(ev => ta.addEventListener(ev, () => { sync(); drawGut(); drawStatus(); }));
    ta.addEventListener('keydown', e => {
      const v = ta.value, s = ta.selectionStart, en = ta.selectionEnd;
      if (e.key === 'Tab') {
        e.preventDefault();
        if (s === en && !e.shiftKey) return insert('    ');
        const a = v.lastIndexOf('\n', s - 1) + 1, b = en; const blk = v.slice(a, b);
        const out = e.shiftKey ? blk.replace(/^( {1,4}|\t)/gm, '') : blk.replace(/^/gm, '    ');
        ta.setSelectionRange(a, b); insert(out); ta.setSelectionRange(a, a + out.length);
      } else if (e.key === 'Enter' && !e.ctrlKey) {
        e.preventDefault(); const ls = v.lastIndexOf('\n', s - 1) + 1; const ind = (v.slice(ls, s).match(/^[ \t]*/) || [''])[0];
        const prevCh = v.slice(ls, s).trimEnd().slice(-1); const extra = /[:{[(]/.test(prevCh) ? '    ' : '';
        if (extra && /[}\])]/.test(v[s] || '')) { insert('\n' + ind + extra + '\n' + ind); ta.setSelectionRange(s + 1 + ind.length + extra.length, s + 1 + ind.length + extra.length); }
        else insert('\n' + ind + extra);
      } else if (e.key === '/' && e.ctrlKey) {
        e.preventDefault(); const c = COMMENT[lang]; if (!c) return;
        const a = v.lastIndexOf('\n', s - 1) + 1; let b = v.indexOf('\n', en); if (b < 0) b = v.length; const blk = v.slice(a, b);
        const all = blk.split('\n').filter(l => l.trim()).every(l => l.trimStart().startsWith(c.trim()));
        const out = blk.split('\n').map(l => !l.trim() ? l : all ? l.replace(new RegExp('^(\\s*)' + c.trim().replace(/[/\-]/g, '\\$&') + ' ?'), '$1') : l.replace(/^(\s*)/, '$1' + c + (c.endsWith(' ') ? '' : ' '))).join('\n');
        ta.setSelectionRange(a, b); insert(out); ta.setSelectionRange(a, a + out.length);
      } else if (e.key === 'Home' && !e.shiftKey && !e.ctrlKey) {
        const ls = v.lastIndexOf('\n', s - 1) + 1; const fi = ls + (v.slice(ls).match(/^[ \t]*/) || [''])[0].length; e.preventDefault(); const p = s === fi ? ls : fi; ta.setSelectionRange(p, p);
      }
    });
    paint();
    return {ta, get value() { return ta.value; }, set value(t) { ta.value = t; paint(); }, goto, caret, focus: () => ta.focus(), paint, insert, lineStart, lineOf,
      mark(ls) { marks = new Set(ls); drawGut(); }, setLang(l) { lang = l; paint(); },
      replaceRange(a, b, t) { ta.focus(); ta.setSelectionRange(a, b); insert(t); paint(); }};
  }

  // ------------------------------------------------------------ file tabs
  const ICON = {python: 'py', javascript: 'JS', typescript: 'TS', html: '<>', css: '#', json: '{}', markdown: 'M', lua: 'lu', csharp: 'C#', cpp: 'C+', c: 'C', rust: 'rs', go: 'go', java: 'J', shell: '$', powershell: 'PS', batch: '>', yaml: 'y', toml: 't', sql: 'db', text: 'tx', xml: '<>', svg: '◇'};
  async function openFile(path, line, opts = {}) {
    const id = 'file:' + path.toLowerCase();
    const ex = ST.tabs.find(t => t.id === id);
    if (ex) { if (!opts.preview) ex.preview = false; Studio.activate(id); if (line && ex.ed) ex.ed.goto(line, true); return ex; }
    let j;
    if (opts.create && !(await exists(path))) j = {path, text: opts.text || '', mtime: null, lang: langOf(path), isNew: true};
    else try { j = await api('/api/file?path=' + encodeURIComponent(path)); }
    catch (e) { if (opts.create) j = {path, text: opts.text || '', mtime: null, lang: langOf(path), isNew: true}; else { toast(base(path) + ': ' + e.message, 'err'); return; } }
    const t = {id, path: j.path || path, title: base(path), lang: j.lang || langOf(path), icon: ICON[j.lang || langOf(path)] || '▪', preview: !!opts.preview, mtime: j.mtime, crlf: j.crlf, isNew: j.isNew, saved: j.text,
      mount(el) {
        if (j.binary) { el.innerHTML = `<div class="binary">Binary file (${Studio.fmtB(j.size)}): not shown.</div>`; return; }
        if (j.secret) toast(`${t.title} looks like a secrets file. It is never sent to the AI.`, 'info');
        t.ed = Editor(el, j.text, t.lang, () => { const d = t.ed.value !== t.saved; if (d !== t.dirty) { t.dirty = d; if (d) t.preview = false; drawTabs(); } });
      },
      onShow() { if (t.ed) setTimeout(() => { t.ed.paint(); if (t.pendingLine) { t.ed.goto(t.pendingLine, true); t.pendingLine = 0; } else t.ed.focus(); }, 0); },
      goto(n) { if (t.ed) t.ed.goto(n, true); },
      statusRight() { if (!t.ed) return ''; const c = t.ed.caret(); return `<span class="si">Ln ${c.ln}, Col ${c.col}${c.sel ? ` (${c.sel} selected)` : ''}</span><span class="si">Spaces: 4</span><span class="si">UTF-8</span><span class="si">${t.crlf ? 'CRLF' : 'LF'}</span><span class="si">${esc(t.lang || 'text')}</span>`; }};
    if (line) t.pendingLine = line;
    if (opts.create && j.isNew) { t.saved = ''; t.dirty = !!opts.text; }
    return openTab(t);
  }
  function langOf(p) { const e = (p.match(/\.[^.\\/]+$/) || [''])[0].toLowerCase(); return {'.py': 'python', '.js': 'javascript', '.mjs': 'javascript', '.ts': 'typescript', '.tsx': 'typescript', '.jsx': 'javascript', '.html': 'html', '.css': 'css', '.json': 'json', '.md': 'markdown', '.lua': 'lua', '.cs': 'csharp', '.cpp': 'cpp', '.h': 'c', '.c': 'c', '.rs': 'rust', '.go': 'go', '.java': 'java', '.sh': 'shell', '.ps1': 'powershell', '.bat': 'batch', '.cmd': 'batch', '.yml': 'yaml', '.yaml': 'yaml', '.toml': 'toml', '.sql': 'sql', '.xml': 'xml', '.svg': 'svg'}[e] || 'text'; }
  async function save(t, force) {
    t = t || activeTab(); if (!t || !t.ed) return;
    try {
      if (t.isNew) await api('/api/mkdir', {path: t.path.replace(/[\\/][^\\/]+$/, '')}).catch(() => {});
      const r = await api('/api/save', {path: t.path, text: t.ed.value, mtime: t.isNew ? null : t.mtime, crlf: t.crlf, force: !!force});
      if (r.conflict) {
        if (await confirmBox('File changed on disk', `${t.title} was changed by another program since you opened it. Overwrite it with your version? (The disk version is kept in Studio's history folder.)`, 'Overwrite', true)) return save(t, true);
        return;
      }
      t.mtime = r.mtime; t.saved = t.ed.value; t.dirty = false; t.isNew = false; drawTabs(); log('saved ' + t.path, 'ok'); delete ST.graphs[rootOf(t.path)]; ST.fileIndex = null;
    } catch (e) { toast('Save failed: ' + e.message, 'err'); log('save failed ' + t.path + ': ' + e.message, 'err'); }
  }
  function buffer(path) { const t = ST.tabs.find(x => x.id === 'file:' + path.toLowerCase()); return t && t.ed ? t.ed.value : null; }

  // ------------------------------------------------------------ find bar
  function find() {
    const t = activeTab(); if (!t || !t.ed) return;
    let fb = t.el.querySelector('.findbar');
    if (!fb) {
      fb = document.createElement('div'); fb.className = 'findbar'; fb.innerHTML = `<input type="text" placeholder="Find (Enter = next, Shift+Enter = previous)"><span class="small muted fc"></span><button class="iconbtn" data-c>✕</button>`; t.el.appendChild(fb);
      const inp = fb.querySelector('input'), fc = fb.querySelector('.fc');
      const go = back => { const q = inp.value; if (!q) return; const v = t.ed.value.toLowerCase(), ql = q.toLowerCase(); const ta = t.ed.ta; let i = back ? v.lastIndexOf(ql, ta.selectionStart - 1) : v.indexOf(ql, ta.selectionEnd); if (i < 0) i = back ? v.lastIndexOf(ql) : v.indexOf(ql);
        const n = v.split(ql).length - 1; fc.textContent = n ? n + ' found' : 'none'; if (i < 0) return; ta.focus(); ta.setSelectionRange(i, i + q.length); const ln = t.ed.lineOf(i); ta.scrollTop = Math.max(0, (ln - 1) * 21 - ta.clientHeight / 3); inp.focus(); drawStatus(); };
      inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey); } if (e.key === 'Escape') { fb.remove(); t.ed.focus(); } };
      fb.querySelector('[data-c]').onclick = () => { fb.remove(); t.ed.focus(); };
    }
    const sel = t.ed.ta.value.slice(t.ed.ta.selectionStart, t.ed.ta.selectionEnd); const inp = fb.querySelector('input'); if (sel && !sel.includes('\n')) inp.value = sel; inp.focus(); inp.select();
  }

  // ------------------------------------------------------------ diff (line LCS, fine for edit-sized text)
  function diffLines(a, b) {
    const A = a.split('\n'), B = b.split('\n');
    if (A.length * B.length > 4e6) return [...A.map(l => ['-', l]), ...B.map(l => ['+', l])];
    const n = A.length, m = B.length, dp = Array.from({length: n + 1}, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const out = []; let i = 0, j = 0;
    while (i < n && j < m) { if (A[i] === B[j]) { out.push([' ', A[i]]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(['-', A[i++]]); else out.push(['+', B[j++]]); }
    while (i < n) out.push(['-', A[i++]]); while (j < m) out.push(['+', B[j++]]);
    return out;
  }
  function diffHtml(d, startLine) { let la = startLine || 1; return d.map(([k, l]) => `<div class="${k === '+' ? 'add' : k === '-' ? 'del' : 'ctx'}">${k} ${esc(l)}</div>`).join(''); }

  // ------------------------------------------------------------ AI edits: locate SEARCH in the file, preview, apply into the editor
  function locate(text, search) {
    if (!search.trim()) return {a: text.length, b: text.length, empty: true};
    let i = text.indexOf(search); if (i >= 0) return {a: i, b: i + search.length, exact: text.indexOf(search, i + 1) < 0};
    const norm = s => s.replace(/\r\n/g, '\n').split('\n').map(l => l.trimEnd()).join('\n');
    const T = norm(text), Sx = norm(search); i = T.indexOf(Sx);
    if (i >= 0) { const lines = T.slice(0, i).split('\n').length; const t = text.replace(/\r\n/g, '\n'); const start = t.split('\n').slice(0, lines - 1).join('\n').length + (lines > 1 ? 1 : 0); const cnt = Sx.split('\n').length; const end = t.split('\n').slice(0, lines - 1 + cnt).join('\n').length; return {a: start, b: end, loose: true}; }
    // whitespace-insensitive line match (models often re-indent)
    const tl = text.split('\n'), sl = search.split('\n').map(l => l.trim()).filter(Boolean);
    for (let k = 0; k < tl.length; k++) { let ok = true, q = k, c = 0; while (c < sl.length && q < tl.length) { if (!tl[q].trim()) { q++; continue; } if (tl[q].trim() !== sl[c]) { ok = false; break; } q++; c++; }
      if (ok && c === sl.length) { const a = tl.slice(0, k).join('\n').length + (k ? 1 : 0); const b = tl.slice(0, q).join('\n').length; return {a, b, loose: true}; } }
    return null;
  }
  async function resolvePath(p) {
    if (/^[a-zA-Z]:[\\/]/.test(p)) return p.replace(/\//g, '\\');
    const t = activeTab(); const roots = [t && t.path && rootOf(t.path), ...ST.roots].filter(Boolean);
    const relp = p.replace(/^\.?[\\/]/, '').replace(/\//g, '\\');
    for (const r of roots) { const full = r.replace(/[\\/]$/, '') + '\\' + relp; if (ST.tabs.some(x => x.id === 'file:' + full.toLowerCase())) return full; if (await exists(full)) return full; }
    return roots[0] ? roots[0].replace(/[\\/]$/, '') + '\\' + relp : null;
  }
  const exists = async p => { try { return (await api('/api/exists?path=' + encodeURIComponent(p))).exists; } catch (e) { return false; } };
  async function previewEdit(edit) {
    const path = await resolvePath(edit.path); if (!path) throw new Error('Open a workspace folder first');
    let cur = buffer(path); let ex = cur !== null;
    if (cur === null) { if (await exists(path)) { cur = (await api('/api/file?path=' + encodeURIComponent(path))).text; ex = true; } else { cur = ''; ex = false; } }
    const loc = locate(cur, edit.search);
    if (!loc) return {path, ok: false, reason: 'The text the AI wants to replace is not in the file (it may have changed, or the AI misquoted it).'};
    const before = cur.slice(loc.a, loc.b), after = edit.replace; const startLine = cur.slice(0, loc.a).split('\n').length;
    return {path, ok: true, loc, before, after, startLine, exists: ex, create: !ex, diff: diffLines(before, after)};
  }
  async function applyEdit(edit) {
    const p = await previewEdit(edit); if (!p.ok) return p;
    const t = await openFile(p.path, null, {create: p.create, text: p.create ? p.after : undefined}); if (!t || !t.ed) return {ok: false, reason: 'could not open the file'};
    if (!p.create) { const cur = t.ed.value; const loc = locate(cur, edit.search) || p.loc; t.ed.replaceRange(loc.a, loc.b, edit.replace); t.ed.goto(p.startLine, true); }
    t.dirty = true; t.preview = false; drawTabs();
    const n = edit.replace.split('\n').length; t.ed.mark(Array.from({length: n}, (_, i) => p.startLine + i));
    log(`applied AI edit to ${p.path} (not saved yet)`, 'warn');
    return {ok: true, path: p.path, line: p.startLine};
  }

  cmd('save', 'Save', () => save(), 'Ctrl+S', 'File');
  cmd('saveAll', 'Save All', () => ST.tabs.filter(t => t.dirty).forEach(t => save(t)), '', 'File');
  cmd('find', 'Find in File', find, 'Ctrl+F', 'Edit');
  cmd('newFile', 'New File…', async () => {
    if (!ST.roots.length) return toast('Open a folder first', 'err');
    const t = activeTab(); const r = (t && t.path && rootOf(t.path)) || ST.roots[0];
    const name = await prompt('New file', `Path inside ${base(r)} (folders are created as needed)`, '', 'src/new_module.py'); if (!name) return;
    if (/(^|[\\/])\.\.([\\/]|$)/.test(name)) return toast('Use a path inside the folder', 'err');
    openFile(r.replace(/[\\/]$/, '') + '\\' + name.replace(/\//g, '\\'), null, {create: true});
  }, 'Ctrl+N', 'File');
  Object.assign(Studio, {openFile, save, buffer, Editor, highlight, diffLines, diffHtml, previewEdit, applyEdit, langOf, ICON});
})();
