/* AGENT TERMINAL (background layer): a faint scrolling terminal behind the 3D views (AI LIVE, QA). It prints what the
   agent is really doing: each request and the context sent, the model's thinking as it streams (when the model shares
   it), the answer tokens, edit proposals and QA scan steps. Only real events: nothing is made up to look busy. */
(function () {
  'use strict';
  const {ST, esc} = Studio;
  const A = {lines: [], cur: null, hosts: new Set(), raf: 0, max: 600, wrap: 160};
  const P = {sys: '» ', think: '∴ ', tok: '› ', qa: '⛨ ', err: '✕ ', edit: '⌖ '};
  const ts = () => new Date().toTimeString().slice(0, 8);

  function add(kind, text) { A.lines.push({kind, text}); if (A.lines.length > A.max) A.lines.splice(0, A.lines.length - A.max); }
  function log(kind, text) {
    A.cur = null;
    String(text).split('\n').forEach((l, i) => add(kind, (i ? '         ' : ts() + ' ') + (i ? '' : P[kind] || '') + l));
    draw();
  }
  // streaming text (thinking, answer): append to the open line of the same kind, wrap long lines
  function streamText(kind, delta) {
    if (!delta) return;
    if (!A.cur || A.cur.kind !== kind) { add(kind, ts() + ' ' + (P[kind] || '')); A.cur = A.lines[A.lines.length - 1]; }
    for (const ch of delta) {
      if (ch === '\n') { add(kind, '         '); A.cur = A.lines[A.lines.length - 1]; continue; }
      if (A.cur.text.length >= A.wrap) { add(kind, '         '); A.cur = A.lines[A.lines.length - 1]; }
      A.cur.text += ch;
    }
    draw();
  }
  function end() { A.cur = null; }
  function draw() { if (!A.raf) A.raf = requestAnimationFrame(render); }
  function render() {
    A.raf = 0;
    const off = ST.settings.agent_bg === false;
    for (const h of A.hosts) {
      if (!h.isConnected) { A.hosts.delete(h); continue; }
      h.hidden = off; if (off || !h.offsetHeight) continue;
      const n = Math.max(4, Math.floor(h.offsetHeight / 14));
      const rows = A.lines.slice(-n);
      h.innerHTML = rows.map((l, i) => `<div class="al k-${l.kind}${i === rows.length - 1 ? ' last' : ''}">${esc(l.text) || '&nbsp;'}</div>`).join('');
    }
  }
  Studio.agent = {
    log, stream: streamText, end,
    mount(el) { A.hosts.add(el); draw(); },
    clear() { A.lines = []; A.cur = null; draw(); },
    get lines() { return A.lines; },
  };
  addEventListener('resize', draw);
  Studio.cmd('agentBgToggle', 'Toggle Agent Terminal Behind 3D Views', () => {
    const on = ST.settings.agent_bg === false; ST.settings.agent_bg = on; Studio.api('/api/settings', {agent_bg: on}).catch(() => {}); draw();
    Studio.toast('Agent terminal behind 3D views: ' + (on ? 'on' : 'off'));
  }, '', 'AI');
  log('sys', 'agent terminal ready · shows requests, context, thinking, tokens, edits and QA scans as they happen');
})();
