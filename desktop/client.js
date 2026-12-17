(() => {
  const { command, listen } = window.stepcodeDesktop;
  const initial = new URLSearchParams(location.search).get('conversationId');
  if (location.pathname === '/capsule') {
    const desktop = {
      conversationId: initial,
      openPanel: () => command('panel'),
      notice: message => command('notice', message),
      async post(path, body) {
        const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || '操作失败');
        command('refresh');
        return data;
      },
      decorate(shadow, wrap) {
        const css = document.createElement('style');
        css.textContent = `
          #root.theme-dark { --pill:#23242c; --line:#565966; }
          #root.theme-light { --pill:#fafafd; --line:#bbbfce; }
          .pill-wrap { box-shadow:0 1px 3px #0002; }
          #cap-model { max-width:260px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
          #grip { height:100%; width:16px; display:grid; place-items:center; -webkit-app-region:drag; cursor:move; }
          #grip::before { content:''; width:8px; height:12px; background:radial-gradient(circle,currentColor 1px,transparent 1.2px) 0 0/4px 4px; opacity:.5; }
          .pill-switch { padding-left:5px; }
        `;
        shadow.append(css);
        const handle = document.createElement('span');
        handle.id = 'grip';
        handle.title = '按住拖动 · 右键打开菜单';
        wrap.prepend(handle);
        shadow.getElementById('cap-btn').setAttribute('aria-label', '打开独立控制面板');
        new ResizeObserver(() => command('width', Math.ceil(wrap.getBoundingClientRect().width) + 8)).observe(wrap);
      },
    };
    window.__AGYStepCodeBridgeConfig = { desktop };
    listen(({ state }) => {
      if (!state) return;
      desktop.conversationId = state.conversationId;
      const overlay = window.__AGYStepCodeBridgeOverlay;
      if (!overlay) return;
      overlay.updateState(state);
      const applied = overlay.getState();
      command('drawn', { conversationId: applied.conversationId, enabled: Boolean(applied.stepcodeAccess?.enabled) });
    });
    window.addEventListener('contextmenu', event => { event.preventDefault(); command('menu'); });
    return;
  }

  let notify, previous = initial;
  window.sidecar = { conversationId: initial, onConversationChange(fn) { notify = fn; } };
  const bar = document.createElement('div');
  bar.className = 'desktop-strip';
  bar.innerHTML = `<style>
    .desktop-strip { display:flex; gap:6px; padding:5px 9px 7px; background:var(--surface); align-items:center; border-bottom:1px solid var(--line); }
    .desktop-strip select,.desktop-strip button { min-height:27px; height:27px; padding:1px 6px; font-size:12px; }
    .desktop-strip select { flex:1; min-width:0; width:0; text-overflow:ellipsis; }
    .desktop-strip button { flex:none; }
    .desktop-strip [aria-pressed=true] { color:var(--on-ink); background-color:var(--on-fill); }
  </style><select aria-label="选择 StepCode 对话"></select>
  <button id="follow-host" title="随前台 Agent 窗口移动，切换至其他应用时隐藏">跟随窗口</button>
  <button id="recenter" title="恢复胶囊默认位置">复位</button>`;
  document.querySelector('.tabs').before(bar);
  const list = bar.querySelector('select');
  const follow = bar.querySelector('#follow-host');
  list.onchange = () => command('scope', list.value);
  follow.onclick = () => command('follow');
  bar.querySelector('#recenter').onclick = () => command('reset');
  let key;
  listen(({ current, recent, pinned, following, tracking }) => {
    const signature = JSON.stringify([recent.map(r => [r.conversationId, r.client, r.cwd]), pinned]);
    if (key !== signature) {
      list.replaceChildren(new Option('自动 · 最近调用 StepCode 的对话', ''));
      for (const item of recent) {
        const label = [item.client, item.cwd?.split(/[\\/]/).at(-1), item.conversationId.slice(0, 12)].filter(Boolean).join(' · ');
        list.add(new Option(label, item.conversationId));
      }
      list.value = pinned || '';
      key = signature;
    }
    list.title = current.conversationId + '\n' + (current.cwd || '') + '\n选择一条对话可锁定，选择自动可恢复跟随。';
    follow.hidden = !tracking;
    follow.setAttribute('aria-pressed', String(following));
    follow.textContent = following ? '跟随窗口' : '始终置顶';
    window.sidecar.conversationTitle = current.client + ' · ' + current.conversationId.slice(0, 10);
    if (previous !== current.conversationId) {
      previous = window.sidecar.conversationId = current.conversationId;
      notify?.(previous);
    }
  });
})();
