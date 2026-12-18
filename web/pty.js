/* TERMINAL (bottom panel): a real shell (PowerShell, pwsh or cmd) in your project folder, drawn by xterm.js on top of a
   Windows pseudo-console (pywinpty). Typing goes straight to the shell, so prompts, REPLs (python, node), editors,
   colours, Ctrl+C and Tab completion all work. Up to 6 terminals; each keeps running while the panel is hidden and
   re-attaches when you come back. You drive it: the AI has no access to these terminals.
   If the pseudo-console isn't available, the SIMPLE terminal (terminal.js) is used instead. */
(function () {
  'use strict';
  const {ST, esc, api, stream, toast, cmd, log} = Studio;
  const P = {avail: null, why: '', list: [], cur: 0, mode: null, host: null};
  const THEME = {background: '#000000', foreground: '#d9dee5', cursor: '#3dff6a', cursorAccent: '#000000', selectionBackground: 'rgba(61,255,106,0.28)',
    black: '#0b0b0b', red: '#ff5a67', green: '#3dff6a', yellow: '#e9cf9c', blue: '#8fb4ff', magenta: '#d7a8ff', cyan: '#7fe8ff', white: '#d9dee5',
    brightBlack: '#5e6b78', brightRed: '#ff8a94', brightGreen: '#8affaa', brightYellow: '#fff0b8', brightBlue: '#b8d0ff', brightMagenta: '#e9cdff', brightCyan: '#b8f4ff', brightWhite: '#ffffff'};
  const SHELLS = {powershell: 'PS', pwsh: 'PS7', cmd: 'CMD'};

  const usePty = () => P.avail && (ST.settings.term_mode || 'pty') !== 'line' && window.Terminal;

  async function info() { if (P.avail !== null) return; try { const j = await api('/api/pty/info'); P.avail = !!j.available; P.why = j.why || ''; P.known = j.sessions || []; } catch (e) { P.avail = false; P.why = e.message; } }

  function make(id, shell) {
    const s = {id, shell: shell || ST.settings.term_shell || 'powershell', off: 0, alive: false, el: document.createElement('div'), q: '', sending: Promise.resolve(), title: ''};
    s.el.className = 'xterm-host';
    s.x = new window.Terminal({theme: THEME, fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, "Courier New", monospace', fontSize: 13, lineHeight: 1.15, cursorBlink: true,
      scrollback: 8000, allowProposedApi: false, convertEol: false, macOptionIsMeta: false, rightClickSelectsWord: true, windowsMode: true});
    s.fit = new window.FitAddon.FitAddon(); s.x.loadAddon(s.fit);
    s.x.onData(d => send(s, d));
    s.x.onResize(({cols, rows}) => { if (s.alive) api('/api/pty/resize', {id: s.id, cols, rows}).catch(() => {}); });
    s.x.onTitleChange(t => { s.title = String(t || '').split(/[\\/]/).pop().slice(0, 30); if (ST.panel === 'terminal') drawHead(); });
    s.x.attachCustomKeyEventHandler(e => {
      if (e.type !== 'keydown') return true;
      if (e.ctrlKey && !e.shiftKey && (e.key === 'c' || e.key === 'C') && s.x.hasSelection()) { navigator.clipboard.writeText(s.x.getSelection()).catch(() => {}); s.x.clearSelection(); return false; }
      if (e.ctrlKey && e.shiftKey && (e.key === 'C' || e.key === 'c')) { if (s.x.hasSelection()) navigator.clipboard.writeText(s.x.getSelection()).catch(() => {}); return false; }
      if (e.ctrlKey && (e.key === 'v' || e.key === 'V')) return false;  // the browser's paste event delivers the text to xterm
      if (e.ctrlKey && e.key === '`') return false;  // let Studio toggle the panel
      if (e.ctrlKey && e.key === 'j' || e.ctrlKey && e.shiftKey && e.key === 'P') return false;
      return true;
    });
    // Studio's own shortcuts (Ctrl+P, Ctrl+B, Ctrl+S...) must not fire while typing in the shell, except the few above
    s.el.addEventListener('keydown', e => { if (!(e.ctrlKey && (e.key === '`' || e.key === 'j' || (e.shiftKey && e.key === 'P')))) e.stopPropagation(); });
    return s;
  }
  function send(s, d) {
    if (!s.alive) { if (d === '\r' && !s.starting) restart(s); return; }
    s.q += d; if (s.qt) return;
    s.qt = setTimeout(() => { const data = s.q; s.q = ''; s.qt = null;
      s.sending = s.sending.then(() => api('/api/pty/input', {id: s.id, data})).catch(e => { s.x.write('\r\n\x1b[31m' + e.message + '\x1b[0m\r\n'); }); }, 6);
  }
  async function start(s, fresh) {
    s.starting = true;
    const dims = s.x.cols && s.x.rows ? {cols: s.x.cols, rows: s.x.rows} : {cols: 120, rows: 30};
    try {
      const r = await api('/api/pty/start', {id: s.id, cwd: s.cwd || ST.roots[0] || '', shell: s.shell, fresh: !!fresh, ...dims});
      s.alive = r.alive; s.shell = r.shell || s.shell; s.cwd = r.cwd;
      if (fresh || s.off < r.off || s.off > r.end) { if (s.off) s.x.reset(); s.off = r.off; }
      attach(s);
    } catch (e) { s.x.write('\x1b[31mCould not start the terminal: ' + e.message + '\x1b[0m\r\n'); }
    s.starting = false; drawHead();
  }
  function attach(s) {
    if (s.ctl) s.ctl.abort(); const ctl = s.ctl = new AbortController();
    stream('/api/pty/stream', {id: s.id, since: s.off}, ev => {
      if (s.ctl !== ctl) return;  // a restarted shell: ignore the old stream's last events
      if (ev.t === 'o') { s.x.write(ev.s); s.off = ev.off; }
      else if (ev.t === 'exit') { s.alive = false; s.x.write(`\r\n\x1b[90m[the shell ended${ev.code != null ? ' with code ' + ev.code : ''} · press Enter to start a new one]\x1b[0m\r\n`); drawHead(); }
    }, ctl.signal).then(() => { if (s.ctl === ctl && s.alive && !s.closed) setTimeout(() => attach(s), 800); })
      .catch(e => { if (e.name === 'AbortError' || s.closed) return; if (s.ctl === ctl) setTimeout(() => attach(s), 1500); });
  }
  function restart(s) { if (s.ctl) { s.ctl.abort(); s.ctl = null; } s.alive = false; s.x.reset(); s.off = 0; start(s, true); }
  async function add(shell) {
    if (P.list.length >= 6) return toast('Up to 6 terminals: close one first', 'err');
    const used = new Set(P.list.map(s => s.id)); let n = 1; while (used.has(n === 1 ? 'main' : 't' + n)) n++;
    const s = make(n === 1 ? 'main' : 't' + n, shell); P.list.push(s); P.cur = P.list.length - 1; mount(); await start(s, false); return s;
  }
  async function close(i) {
    const s = P.list[i]; if (!s) return; s.closed = true; if (s.ctl) s.ctl.abort();
    try { await api('/api/pty/kill', {id: s.id}); } catch (e) {}
    s.x.dispose(); s.el.remove(); P.list.splice(i, 1); P.cur = Math.max(0, Math.min(P.cur, P.list.length - 1));
    if (!P.list.length) await add(); else mount(); drawHead();
  }
  const cur = () => P.list[P.cur];
  function mount() {
    const h = P.host; if (!h) return; const s = cur(); if (!s) return;
    if (!h.querySelector('.xterm-wrap')) { h.innerHTML = '<div class="xterm-wrap"></div>'; }
    const w = h.querySelector('.xterm-wrap'); P.list.forEach(x => { x.el.style.display = x === s ? '' : 'none'; if (x.el.parentNode !== w) w.appendChild(x.el); });
    if (!s.opened) { s.x.open(s.el); s.opened = true; }
    requestAnimationFrame(() => { fit(); if (ST.panel === 'terminal' && !getSelection().toString()) s.x.focus(); });
  }
  function fit() { const s = cur(); if (!s || !s.opened || !s.el.offsetParent) return; try { s.fit.fit(); } catch (e) {} }

  // ------------------------------------------------------------ panel host
  function drawHead() { if (ST.panel !== 'terminal' || P.mode !== 'pty') return; const a = document.querySelector('#panelhead .acts'); if (!a) return; const x = a.querySelector('.ptyacts'); if (x) x.outerHTML = actsHtml(); else a.insertAdjacentHTML('afterbegin', actsHtml()); }
  function actsHtml() {
    return `<span class="ptyacts">${P.list.map((s, i) => `<span class="ptab ${i === P.cur ? 'on' : ''} ${s.alive ? '' : 'dead'}" data-pt="${i}" data-tipt="${esc(s.cwd || '')}">${SHELLS[s.shell] || s.shell}${P.list.length > 1 || i ? ' ' + (i + 1) : ''}${s.title ? ' · ' + esc(s.title) : ''}<b data-ptx="${i}" title="Close this terminal">×</b></span>`).join('')}
      <span class="ddwrap"><button class="iconbtn" data-pn="1" data-tipt="New terminal (pick the shell)">＋</button></span>
      <button class="iconbtn" data-pk="1" data-tipt="Restart this shell">↻</button>
      <span class="seg sm" data-tipt="REAL: a full interactive shell. SIMPLE: one command at a time (the old terminal)."><button data-tm="pty" class="on">REAL</button><button data-tm="line">SIMPLE</button></span></span>`;
  }
  function render(host) {
    info().then(() => {
      if (!usePty()) { if (P.mode !== 'line') { P.mode = 'line'; host.innerHTML = ''; } const a = document.querySelector('#panelhead .acts .ptyacts'); if (a) a.remove(); return Studio.lineTerm.render(host); }
      if (P.mode !== 'pty' || P.host !== host || !host.querySelector('.xterm-wrap')) { P.mode = 'pty'; P.host = host; host.innerHTML = ''; }
      host.classList.add('ptyhost');
      if (!P.list.length) add(); else mount();
      drawHead();
    });
  }
  function actions() {
    if (P.avail === null) return '';
    if (!usePty()) return Studio.lineTerm.actions() + (P.avail && window.Terminal ? `<span class="seg sm" data-tipt="REAL: a full interactive shell. SIMPLE: one command at a time."><button data-tm="pty">REAL</button><button data-tm="line" class="on">SIMPLE</button></span>` : `<span class="small dim" data-tipt="${esc(P.why || 'pywinpty is not installed')}">simple mode</span>`);
    return actsHtml();
  }
  document.addEventListener('click', async e => {
    if (!e.target.closest('#panelhead')) return;
    const x = e.target.closest('[data-ptx]'); if (x) { e.stopPropagation(); return close(+x.dataset.ptx); }
    const t = e.target.closest('[data-pt]'); if (t) { P.cur = +t.dataset.pt; mount(); drawHead(); return; }
    if (e.target.closest('[data-pk]')) { const s = cur(); if (s) restart(s); return; }
    const m = e.target.closest('[data-tm]'); if (m) { ST.settings.term_mode = m.dataset.tm; api('/api/settings', {term_mode: m.dataset.tm}).catch(() => {}); P.mode = null; Studio.renderPanel(); return; }
    if (e.target.closest('[data-pn]')) { const r = e.target.closest('[data-pn]').getBoundingClientRect(); Studio.menu(r.left, r.bottom + 2, [{label: 'PowerShell', run: () => add('powershell')}, {label: 'PowerShell 7 (pwsh)', run: () => add('pwsh')}, {label: 'Command Prompt (cmd)', run: () => add('cmd')}]); }
  });
  new ResizeObserver(() => { if (P.mode === 'pty' && ST.panel === 'terminal') fit(); }).observe(document.querySelector('#panelbody'));

  function show() { ST.panel = 'terminal'; Studio.togglePanel(true); Studio.renderPanel(); }
  async function run(c, cwd) {
    show(); await info();
    if (!usePty()) return Studio.lineTerm.run(c, cwd);
    for (let i = 0; i < 40 && !(cur() && cur().alive); i++) await new Promise(r => setTimeout(r, 100));
    const s = cur(); if (!s || !s.alive) return toast('The terminal is not ready', 'err');
    const q = s.shell === 'cmd' ? `cd /d "${cwd}"` : `Set-Location -LiteralPath '${String(cwd || '').replace(/'/g, "''")}'`;
    send(s, (cwd ? q + '\r' : '') + c + '\r'); log('terminal: ' + c);
  }
  function clear() { if (usePty()) { const s = cur(); if (s) s.x.clear(); } else Studio.lineTerm.clear(); }
  Studio.term = {render, actions, run, show, clear, get busy() { return usePty() ? false : Studio.lineTerm.busy; }, get pty() { return !!usePty(); }};
  cmd('terminal', 'Show Terminal', () => show(), 'Ctrl+`', 'View');
  cmd('termNew', 'New Terminal', async () => { show(); await info(); if (usePty()) add(); }, 'Ctrl+Shift+`', 'Terminal');
  cmd('termClear', 'Clear Terminal', clear, '', 'Terminal');
  cmd('termStop', 'Stop Running Command (Ctrl+C)', () => { if (usePty()) { const s = cur(); if (s) send(s, '\x03'); } else Studio.lineTerm.stop(); }, '', 'Terminal');
})();
