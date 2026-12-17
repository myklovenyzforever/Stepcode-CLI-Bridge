(() => {
  const panelTitle = 'StepCode · 控制面板';
  document.title = panelTitle;
  const ticket = location.hash.slice(1);
  if (ticket) history.replaceState(null, '', '/');
  let token, notify, previous, key;
  const bar = document.createElement('div');
  bar.className = 'codex-strip';
  bar.innerHTML = `<style>
    .codex-strip {display:flex;gap:8px;padding:5px 10px 7px;align-items:center;border-bottom:1px solid var(--line)}
    .codex-strip select {height:27px;min-height:27px;font-size:12px;padding:2px 6px;flex:1;min-width:0}
    .codex-strip span {font-size:12px;color:var(--muted);white-space:nowrap}
  </style><span>StepCode</span><select aria-label="选择 StepCode 对话"></select>`;
  document.querySelector('.tabs').before(bar);
  const list = bar.querySelector('select');
  const request = (path, opts = {}) => fetch(path, { ...opts, redirect: 'error', credentials: 'omit',
    headers: { ...opts.headers, 'X-Stepcode-Panel': token } });
  function lost() {
    // A different workspace can still have a healthy tab, so the adapter's
    // last-seen time alone cannot identify a disconnected restored tab.
    document.title = 'StepCode · 已断开';
    key = null;
    list.disabled = true;
    list.replaceChildren(new Option('连接已失效，请关闭此标签页并重新点击胶囊', ''));
  }
  async function update() {
    const response = await request('/context');
    if (!response.ok) throw new Error('请从 Codex 右上角的 StepCode 胶囊重新打开面板。');
    const { recent, pinned, current, uiStyle = 'codex' } = await response.json();
    if (window.sidecar.uiStyle !== uiStyle) {
      window.sidecar.uiStyle = uiStyle;
      document.documentElement.dataset.uiStyle = uiStyle;
      window.dispatchEvent(new Event('stepcode-style'));
    }
    const next = JSON.stringify([recent.map(r => [r.conversationId, r.cwd]), pinned]);
    if (next !== key) {
      list.replaceChildren(new Option('自动 · 最近调用 StepCode 的对话', ''));
      for (const item of recent) {
        const text = [item.cwd?.split(/[\\/]/).at(-1), item.conversationId.slice(0, 14)].filter(Boolean).join(' · ');
        list.add(new Option(text, item.conversationId));
      }
      list.value = pinned || '';
      key = next;
    }
    if (document.title !== panelTitle) document.title = panelTitle;
    list.disabled = false;
    list.title = current.conversationId + '\n' + (current.cwd || '');
    window.sidecar.conversationTitle = 'Codex · ' + current.conversationId.slice(0, 12);
    if (previous !== current.conversationId) {
      previous = window.sidecar.conversationId = current.conversationId;
      notify?.(previous);
    }
  }
  list.onchange = async () => {
    const result = await request('/pin', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: list.value }) });
    if (!result.ok) key = null;
    await update();
  };
  window.stepcodeCodex = true;
  window.sidecar = {
    onConversationChange(fn) { notify = fn; },
    async setUiStyle(uiStyle) {
      const result = await request('/style', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uiStyle }) });
      if (!result.ok) throw new Error('界面风格未能保存，请重新打开面板。');
      await update();
    },
    async fetch(...args) {
      await ready;
      return request(...args);
    }
  };
  const ready = (async () => {
    if (ticket) {
      const result = await fetch('/connect', { method: 'POST', redirect: 'error', credentials: 'omit',
        headers: { 'X-Stepcode-Ticket': ticket } });
      if (result.ok) sessionStorage.setItem('stepcode-tab', await result.text());
    }
    token = sessionStorage.getItem('stepcode-tab');
    if (!token) throw new Error('请从 Codex 右上角的 StepCode 胶囊打开面板。');
    await update();
    const app = document.createElement('script');
    app.src = '/app.js';
    document.body.append(app);
    const wake = () => { if (!document.hidden) update().catch(lost); };
    document.addEventListener('visibilitychange', wake);
    setInterval(wake, 1200);
  })();
  ready.catch(lost);
})();
