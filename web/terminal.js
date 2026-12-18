/* TERMINAL (bottom panel): run your own commands in PowerShell or cmd, in your project folder. Output streams in.
   You drive it; the AI has no access to it. Ctrl+C stops the running command. Interactive programs can't take
   keyboard input here (no prompts, REPLs or editors): run commands that finish on their own. */
(function () {
  'use strict';
  const {ST, $, esc, api, stream, toast, cmd} = Studio;
  const T = {id: 'main', cwd: '', busy: null, hist: [], hi: -1, shell: 'powershell', el: null, ready: false, lines: 0};

  function build() {
    const el = T.el = document.createElement('div'); el.className = 'term';
    el.innerHTML = `<div class="term-out" tabindex="0"></div>
      <div class="term-in"><span class="term-ps"></span><input spellcheck="false" autocomplete="off" aria-label="Terminal command"></div>`;
    T.out = el.querySelector('.term-out'); T.inp = el.querySelector('input'); T.ps = el.querySelector('.term-ps');
    T.inp.addEventListener('keydown', key);
    el.addEventListener('mouseup', () => { if (!getSelection().toString()) T.inp.focus(); });
    print('sys', 'Forge Studio terminal: your commands run here, in your project folder. The AI can\'t use this terminal.\n'
      + 'Ctrl+C stops a command · ↑/↓ history · cls clears · type cd <folder> to move. Programs that wait for typed input won\'t work here.\n');
  }
  async function ensure(cwd) {
    if (!T.el) build();
    if (T.ready && !cwd) return;
    try {
      const st = await api('/api/term/state?id=' + T.id + (cwd || ST.roots[0] ? '&cwd=' + encodeURIComponent(cwd || ST.roots[0]) : ''));
      T.cwd = st.cwd; T.hist = st.history || []; T.shell = ST.settings.term_shell || st.shell || 'powershell'; T.ready = true; prompt();
    } catch (e) { print('fail', 'terminal unavailable: ' + e.message + '\n'); }
  }
  function prompt() { if (T.ps) T.ps.textContent = (T.shell === 'cmd' ? '' : 'PS ') + T.cwd + '>'; }
  function print(kind, text) {
    if (!T.out) return;
    const atBottom = T.out.scrollHeight - T.out.scrollTop - T.out.clientHeight < 30;
    let last = T.out.lastElementChild;
    const parts = text.split('\n');
    parts.forEach((p, i) => {
      if (i > 0 || !last || last.dataset.k !== kind || last.dataset.done) { last = document.createElement('div'); last.className = 'tl ' + kind; last.dataset.k = kind; T.out.appendChild(last); T.lines++; }
      last.textContent += p;
      if (i < parts.length - 1) last.dataset.done = '1';
    });
    while (T.lines > 4000 && T.out.firstChild) { T.out.firstChild.remove(); T.lines--; }
    if (atBottom) T.out.scrollTop = T.out.scrollHeight;
  }
  function clear() { if (T.out) { T.out.innerHTML = ''; T.lines = 0; } }

  async function run(command, cwd) {
    command = command.trim(); if (!command) return;
    await ensure(cwd);
    if (T.busy) return toast('A command is still running: Ctrl+C to stop it', 'err');
    if (/^(cls|clear)$/i.test(command)) { clear(); return; }
    T.hist = [command, ...T.hist.filter(h => h !== command)].slice(0, 200); T.hi = -1;
    print('cmd', `${T.shell === 'cmd' ? '' : 'PS '}${T.cwd}> ${command}\n`);
    const ctl = new AbortController(); T.busy = ctl; draw(); const t0 = Date.now();
    try {
      await stream('/api/term/run', {id: T.id, cmd: command, shell: T.shell, cwd: T.cwd}, ev => {
        if (ev.t === 'out' || ev.t === 'err') print(ev.t, ev.s);
        else if (ev.t === 'exit') { T.cwd = ev.cwd || T.cwd; if (ev.code) print('fail', `[exit ${ev.code}]\n`); else if (Date.now() - t0 > 3000) print('sys', `[done in ${(ev.ms / 1000).toFixed(1)} s]\n`); }
      }, ctl.signal);
    } catch (e) { if (e.name !== 'AbortError') print('fail', e.message + '\n'); }
    // make sure the last output line is closed before the next prompt
    const l = T.out.lastElementChild; if (l) l.dataset.done = '1';
    T.busy = null; prompt(); draw();
  }
  async function stop() {
    if (!T.busy) return;
    try { await api('/api/term/kill', {id: T.id}); print('sys', '^C stopped\n'); } catch (e) { print('fail', e.message + '\n'); }
  }
  function key(e) {
    const i = T.inp;
    if (e.key === 'Enter') { const v = i.value; i.value = ''; run(v); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { if (T.hist.length) { T.hi = Math.min(T.hist.length - 1, T.hi + 1); i.value = T.hist[T.hi]; setTimeout(() => i.setSelectionRange(i.value.length, i.value.length)); } e.preventDefault(); }
    else if (e.key === 'ArrowDown') { T.hi = Math.max(-1, T.hi - 1); i.value = T.hi < 0 ? '' : T.hist[T.hi]; e.preventDefault(); }
    else if (e.ctrlKey && (e.key === 'c' || e.key === 'C') && i.selectionStart === i.selectionEnd) { if (T.busy) stop(); else { print('cmd', `${T.cwd}> ${i.value}^C\n`); i.value = ''; } e.preventDefault(); }
    else if (e.ctrlKey && (e.key === 'l' || e.key === 'L')) { clear(); e.preventDefault(); e.stopPropagation(); }
    e.stopPropagation();  // keep Studio shortcuts (Ctrl+P, Ctrl+B...) out of the terminal input
  }
  function draw() { if (ST.panel === 'terminal') Studio.renderPanel(); }

  // host in the bottom panel
  function render(host) {
    if (!T.el) build();
    const fresh = T.el.parentNode !== host;
    if (fresh) { host.innerHTML = ''; host.appendChild(T.el); }
    ensure(); prompt();
    T.inp.placeholder = T.busy ? 'running… Ctrl+C to stop' : 'type a command and press Enter';
    if (fresh) setTimeout(() => { if (ST.panel === 'terminal' && !getSelection().toString()) T.inp.focus(); }, 0);  // only when the tab opens: don't steal focus later
  }
  function actions() {
    return `<span class="seg sm" data-tipt="Which shell runs your commands"><button data-tsh="powershell" class="${T.shell !== 'cmd' ? 'on' : ''}">PS</button><button data-tsh="cmd" class="${T.shell === 'cmd' ? 'on' : ''}">CMD</button></span>
      <button class="iconbtn" data-ta="stop" data-tipt="Stop the running command (Ctrl+C)" ${T.busy ? '' : 'disabled'}>■</button>`;
  }
  document.addEventListener('click', e => {
    const s = e.target.closest('[data-tsh]'); if (s) { T.shell = s.dataset.tsh; ST.settings.term_shell = T.shell; api('/api/settings', {term_shell: T.shell}).catch(() => {}); prompt(); Studio.renderPanel(); return; }
    const a = e.target.closest('[data-ta]'); if (a && a.dataset.ta === 'stop') stop();
  });
  function show(cwd) { ST.panel = 'terminal'; Studio.togglePanel(true); Studio.renderPanel(); if (cwd) ensure(cwd); }

  Studio.term = {render, actions, run: async (c, cwd) => { show(); if (cwd && cwd.toLowerCase() !== (T.cwd || '').toLowerCase()) { await ensure(); await run('cd "' + cwd + '"'); } return run(c); }, show, clear, get busy() { return !!T.busy; }};
  cmd('terminal', 'Show Terminal', () => show(), 'Ctrl+`', 'View');
  cmd('termClear', 'Clear Terminal', clear, '', 'Terminal');
  cmd('termStop', 'Stop Running Command', stop, '', 'Terminal');
})();
