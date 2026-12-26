// 启动检查的独立进度窗口，不占用后台下载/迁移任务条。
let owner = null;
let timer = null;

export function updateProgress(title, message = '正在准备检查更新…') {
  if (typeof document === 'undefined' || !document.body) return null;
  clearTimeout(timer);
  timer = null;
  if (!owner || !owner.isConnected) {
    owner = document.createElement('div');
    owner.id = 'startupUpdateProgress';
    owner.className = 'startup-update';
    owner.setAttribute('role', 'status');
    owner.setAttribute('aria-live', 'polite');
    owner.setAttribute('aria-label', '启动时检查更新');
    owner.innerHTML = `
      <span class="startup-update__icon">${title === '检查更新' ? '↻' : '✓'}</span>
      <span class="startup-update__body">
        <strong class="startup-update__title">${title}</strong>
        <span class="startup-update__message">${message}</span>
        <span class="startup-update__track" aria-hidden="true"><i></i></span>
      </span>`;
    document.body.appendChild(owner);
  }
  owner.dataset.state = 'checking';
  owner.querySelector('.startup-update__title').textContent = title;
  owner.querySelector('.startup-update__message').textContent = message;
  return {
    step(text) {
      if (owner) owner.querySelector('.startup-update__message').textContent = text;
    },
    finish(ok, text) {
      if (!owner) return;
      owner.dataset.state = ok ? 'done' : 'error';
      const t = owner.querySelector('.startup-update__title');
      const i = owner.querySelector('.startup-update__icon');
      t.textContent = ok ? '检查更新完成' : '检查更新失败';
      i.textContent = ok ? '✓' : '!';
      owner.querySelector('.startup-update__message').textContent = text;
      owner.querySelector('.startup-update__track').hidden = true;
      clearTimeout(timer);
      timer = setTimeout(() => { owner?.remove(); owner = null; }, ok ? 2400 : 4500);
    },
  };
}
