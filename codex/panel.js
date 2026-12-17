(() => {
  const panelTitle = 'StepCode · 控制面板';
  document.title = panelTitle;
  const ticket = location.hash.slice(1);
  if (ticket) history.replaceState(null, '', '/');
  let token, notify, binding, sequence = 0;
  const bar = document.createElement('div');
  bar.className = 'codex-strip';
  bar.setAttribute('role', 'status');
  document.querySelector('.tabs').before(bar);
  const request = (path, opts = {}) => fetch(path, { ...opts, redirect: 'error', credentials: 'omit',
    headers: { ...opts.headers, 'X-Stepcode-Panel': token, 'X-Stepcode-Binding': binding || '' } });
  function lost() {
    document.title = 'StepCode · 已断开';
    document.documentElement.dataset.codexScope = 'waiting';
    bar.textContent = '连接已断开，请关闭此标签页并重新点击胶囊';
  }
  async function update() {
    const version = ++sequence;
    const response = await request('/context');
    if (!response.ok) throw new Error('请从 Codex 右上角的 StepCode 胶囊重新打开面板。');
    const next = await response.json();
    if (version !== sequence) return;
    const { current, reason, uiStyle = 'codex' } = next;
    if (document.title !== panelTitle) document.title = panelTitle;
    if (window.sidecar.uiStyle !== uiStyle) {
      window.sidecar.uiStyle = uiStyle;
      document.documentElement.dataset.uiStyle = uiStyle;
      window.dispatchEvent(new Event('stepcode-style'));
    }
    const status = current ? 'thread' : reason || 'waiting';
    if (binding === next.binding && document.documentElement.dataset.codexScope === status) return;
    binding = next.binding;
    document.documentElement.dataset.codexScope = status;
    const note = { ambiguous: '存在同名对话，请给当前聊天改一个独有的名称。',
      unavailable: '暂时无法读取 Codex 对话索引，正在重试。', waiting: '等待 Codex 识别对话。新聊天发送首条消息后会自动连接。' };
    bar.textContent = current ? ['跟随当前对话', current.workspaceName].filter(Boolean).join('  ·  ') : note[status];
    bar.title = current?.title || '';
    window.sidecar.conversationTitle = current?.title || '等待对话';
    window.sidecar.conversationId = current?.conversationId || null;
    notify?.(window.sidecar.conversationId);
    window.dispatchEvent(new Event('stepcode-title'));
  }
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
      const original = binding;
      await ready;
      if (!window.sidecar.conversationId || binding !== original) throw new Error('等待当前对话。');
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
    setInterval(wake, 450);
  })();
  ready.catch(lost);
})();
