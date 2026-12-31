import { esc } from '../core/util.js';
import { loadRemoteQr } from '../platform/remote-qr.js';

export function renderRemoteSettings(root, desktop) {
  root.innerHTML = `
    <div class="view">
      <div class="view-head"><div class="view-head__text"><h1>局域网遥控</h1></div></div>
      <a class="btn btn--text" data-link href="#/settings">返回设置</a>
      <div class="settings-group">
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">Windows 设备</div>
            <div class="setting-row__desc" id="remote-status" role="status">正在读取…</div>
          </div>
          <button class="btn btn--outline" id="remote-cert">导入 PEM</button>
        </div>
        <div class="setting-row">
          <label for="remote-host">局域网地址</label>
          <select class="select" id="remote-host"></select>
          <button class="btn btn--filled" id="remote-toggle" disabled>开启</button>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">配对邀请</div>
            <div class="setting-row__desc">邀请有效期为两分钟，可使用一次。</div>
          </div>
          <button class="btn btn--outline" id="remote-invite" disabled>生成邀请</button>
        </div>
        <div class="setting-row" id="remote-copy" hidden>
          <img id="remote-qr-image" alt="配对二维码" width="240" height="240" hidden>
          <textarea readonly aria-label="配对邀请" rows="3"></textarea>
          <button class="btn btn--outline">复制</button>
        </div>
        <div class="setting-row" id="remote-approval" hidden>
          <span></span>
          <button class="btn btn--outline" data-decision="reject">拒绝</button>
          <button class="btn btn--filled" data-decision="approve">确认</button>
        </div>
      </div>
      <div class="settings-group">
        <div class="settings-group__head">已配对设备</div>
        <div id="remote-devices"></div>
        <div class="setting-row" id="remote-file" hidden>
          <span role="status"></span>
          <button class="btn btn--filled" data-file="accept">选择保存位置</button>
          <button class="btn btn--outline" data-file="cancel">取消</button>
        </div>
      </div>
    </div>`;

  const find = (selector) => root.querySelector(selector);
  const status = find('#remote-status');
  const host = find('#remote-host');
  const toggle = find('#remote-toggle');
  const certificate = find('#remote-cert');
  const invite = find('#remote-invite');
  const copy = find('#remote-copy');
  const approval = find('#remote-approval');
  const devices = find('#remote-devices');
  const fileRow = find('#remote-file');
  let snapshot;
  let disposed = false;
  let pending = false;
  let refreshing = false;
  let expiresAt = 0;
  let error = '';

  const refresh = async () => {
    if (disposed || pending || refreshing) return;
    refreshing = true;
    try {
      snapshot = await desktop.remoteStatus();
      if (disposed || pending) return;
      const { address, configured, interfaces, name } = snapshot;
      const selected = address?.host || host.value;
      const options = interfaces.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`).join('');
      if (host.dataset.options !== options) {
        host.innerHTML = options;
        host.dataset.options = options;
      }
      if (interfaces.includes(selected)) host.value = selected;
      host.disabled = !!address || !interfaces.length;
      toggle.textContent = address ? '关闭' : '开启';
      toggle.disabled = !address && !host.value;
      certificate.disabled = !!address;
      invite.disabled = !address;
      status.textContent = error || (address ? `${name} · ${address.host}:${address.port}`
        : configured ? `${name} · 遥控已关闭` : `${name} · 开启时自动生成证书`);
      if (!address || Date.now() >= expiresAt || snapshot.pending) {
        copy.hidden = true;
        copy.querySelector('textarea').value = '';
        const image = find('#remote-qr-image');
        image.hidden = true;
        image.removeAttribute('src');
      }
      const file = snapshot.file;
      fileRow.hidden = !address || !file;
      if (file) {
        const labels = { pending: '等待确认', ready: '等待发送', receiving: '正在接收',
          saved: '已保存', cancelled: '已取消', failed: '接收失败' };
        fileRow.querySelector('span').textContent =
          `${file.deviceName} · ${file.name} · ${file.received}/${file.bytes} 字节 · ${labels[file.phase]}`;
        fileRow.querySelector('[data-file="accept"]').hidden = file.phase !== 'pending';
        fileRow.querySelector('[data-file="cancel"]').hidden = !['pending', 'ready', 'receiving'].includes(file.phase);
      }
      approval.hidden = !snapshot.pending;
      approval.querySelector('span').textContent = snapshot.pending ? `${snapshot.pending.name} 请求配对` : '';
      const list = snapshot.devices.map(({ id, name: device }) => `
        <div class="setting-row"><span>${esc(device)}</span>
          <button class="btn btn--outline" data-revoke="${esc(id)}">撤销</button></div>`).join('');
      if (devices.dataset.list !== list) {
        devices.innerHTML = list || '<div class="setting-row">暂无已配对设备</div>';
        devices.dataset.list = list;
      }
    } catch {
      if (!disposed) status.textContent = '无法读取遥控状态';
    } finally {
      refreshing = false;
    }
  };

  const run = async (operation) => {
    if (pending || disposed) return;
    pending = true;
    error = '';
    try { await operation(); }
    catch (failure) { error = failure?.message || '操作失败'; }
    finally { pending = false; void refresh(); }
  };

  certificate.addEventListener('click', () => run(() => desktop.importRemoteIdentity()));
  toggle.addEventListener('click', () => run(() => snapshot?.address
    ? desktop.stopRemote() : desktop.startRemote(host.value)));
  invite.addEventListener('click', () => run(async () => {
    const token = await desktop.remoteInvite();
    if (disposed) return;
    expiresAt = token.expiresAt;
    copy.querySelector('textarea').value = JSON.stringify(token);
    copy.hidden = false;
    const image = find('#remote-qr-image');
    image.hidden = true;
    image.removeAttribute('src');
    try {
      const qr = await loadRemoteQr();
      const data = await qr.toDataURL(JSON.stringify(token), { width: 360, margin: 4 });
      if (disposed || Date.now() >= token.expiresAt) return;
      image.src = data;
      image.hidden = false;
    } catch { /* The same invitation remains available as text. */ }
  }));
  copy.querySelector('button').addEventListener('click', async () => {
    const input = copy.querySelector('textarea');
    try { await navigator.clipboard.writeText(input.value); }
    catch { input.focus(); input.select(); }
  });
  approval.addEventListener('click', (event) => {
    const decision = event.target.closest('button')?.dataset.decision;
    if (snapshot?.pending && decision) void run(() =>
      desktop.confirmRemote(snapshot.pending.id, decision === 'approve'));
  });
  fileRow.addEventListener('click', (event) => {
    const action = event.target.closest('button')?.dataset.file;
    const id = snapshot?.file?.id;
    if (action === 'accept' && id) void run(() => desktop.acceptRemoteFile(id));
    if (action === 'cancel' && id) void run(() => desktop.cancelRemoteFile(id));
  });
  devices.addEventListener('click', (event) => {
    const id = event.target.closest('button')?.dataset.revoke;
    if (id) void run(() => desktop.revokeRemote(id));
  });
  void refresh();
  const timer = setInterval(refresh, 1200);
  return () => {
    disposed = true;
    clearInterval(timer);
    copy.querySelector('textarea').value = '';
  };
}
