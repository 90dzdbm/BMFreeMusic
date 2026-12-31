import { store } from '../core/store.js';
import { SYNC_CATEGORIES } from '../core/sync/catalog.js';
import { syncService } from '../platform/sync-service.js';
import { esc } from '../core/util.js';

const labels = { liked: '收藏', playlists: '歌单与顺序', recent: '播放历史', preferences: '外观偏好' };
const errors = {
  BAD_ENDPOINT: '请输入完整的 HTTPS WebDAV 地址。',
  BAD_CREDENTIALS: '请检查账户和应用专用密码。',
  AUTH: '服务器拒绝访问，请检查账户、应用专用密码和目录权限。',
  NOT_CONFIGURED: '请先保存连接信息。',
  SECURE_STORAGE: '无法使用系统安全存储。',
  NETWORK: '无法连接 WebDAV，请检查网络和服务器证书。',
  WIFI_REQUIRED: '仅 Wi-Fi 已开启，当前无法确认 Wi-Fi 连接。',
  CHOOSE_CATEGORIES: '请至少选择一项同步内容。',
  CANCELLED: '已取消。',
  PREVIEW_REQUIRED: '请先预览本机与远端曲库的差异。',
  PREVIEW_CHANGED: '本机或远端数据已变化，请重新预览。',
  REMOTE_MISSING: '远端同步清单已消失，请检查服务器目录。',
  REMOTE_CHANGED: '远端曲库标识或清单历史已变化，请检查服务器目录。',
  UNKNOWN_SCHEMA: '远端曲库使用了当前版本无法读取的格式。',
  INVALID_MANIFEST: '远端清单损坏。',
  INVALID_BLOCK: '远端同步数据块损坏。',
  LOCAL_WRITE: '本机曲库写入失败，请检查存储空间后重试。',
  REMOTE_FULL: 'WebDAV 服务端空间不足。',
  RETRY_CONFLICT: '远端同时有其他设备在写入，请稍后重试。',
  BUSY: '已有同步操作正在执行。',
};

function versionLabel(option) {
  if (option.deleted) return '删除';
  if (Array.isArray(option.value)) return `顺序 · ${option.value.length} 首`;
  if (typeof option.value === 'object') return option.value.name || option.value.id || '保留';
  return String(option.value);
}

export function renderSyncSettings(root) {
  const service = syncService();
  const saved = store.state._sync;
  const selected = new Set(saved?.categories || ['liked', 'playlists', 'recent']);
  root.innerHTML = `
    <div class="view">
      <div class="view-head">
        <div class="view-head__text"><h1>WebDAV 同步</h1></div>
        <a class="btn btn--outline btn--sm" href="#/settings">返回设置</a>
      </div>
      ${service ? `
      <div class="settings-group">
        <div class="setting-row setting-row--stack">
          <label>HTTPS WebDAV 地址 <input type="url" class="input" data-dav="endpoint" autocomplete="off"></label>
          <label>账户 <input class="input" data-dav="account" autocomplete="off"></label>
          <label>应用专用密码 <input type="password" class="input" data-dav="password" autocomplete="new-password"></label>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">同步内容</div>
            <div class="setting-row__desc">首次启用前预览双方差异，确认后合并。</div>
          </div>
          <div class="setting-row__control">
            ${SYNC_CATEGORIES.map((name) => `<label><input type="checkbox" data-dav-category="${name}" ${selected.has(name) ? 'checked' : ''}> ${labels[name]}</label>`).join(' ')}
            <label><input type="checkbox" data-dav="wifi" ${saved?.wifiOnly ? 'checked' : ''}> 仅 Wi-Fi</label>
          </div>
        </div>
        <div class="setting-row">
          <p data-dav="status" role="status"></p>
          <div class="setting-row__control">
            <button class="btn btn--outline btn--sm" data-dav="preview">测试连接并预览</button>
            <button class="btn btn--filled btn--sm" data-dav="apply" hidden>合并并启用</button>
            <button class="btn btn--outline btn--sm" data-dav="now" hidden>立即同步</button>
            <button class="btn btn--text btn--sm" data-dav="pause" hidden>暂停同步</button>
            <button class="btn btn--text btn--sm" data-dav="cancel" hidden>取消</button>
            <button class="btn btn--text btn--sm" data-dav="disconnect" hidden>断开连接</button>
          </div>
        </div>
        <div class="setting-row setting-row--stack" data-dav="details" hidden></div>
        <div class="setting-row setting-row--stack" data-dav="conflicts" hidden></div>
      </div>` : '<p>当前平台无法使用 WebDAV 同步。</p>'}
    </div>`;
  if (!service) return null;
  const page = root.querySelector('[data-dav="status"]').closest('.view');
  const el = (name) => page.querySelector(`[data-dav="${name}"]`);
  let connection;
  let pending = false;
  let preview;
  let pausing = false;
  const status = (message) => { el('status').textContent = message; };
  const failure = (error) => status(errors[error.code] || '同步失败，请检查服务器或重新预览。');
  const date = (stamp) => new Date(stamp).toLocaleString();
  const summary = (entry) => `新增 ${entry.added}，修改 ${entry.modified}，移除 ${entry.removed}，冲突 ${entry.conflicts}`;
  const buttons = () => {
    const journal = store.state._sync;
    el('now').hidden = !journal?.enabled || !!journal.needsPreview;
    el('pause').hidden = !journal?.enabled;
    el('disconnect').hidden = !connection?.configured;
    el('apply').hidden = !preview;
    el('cancel').hidden = !pending || pausing;
    el('pause').disabled = pausing;
    for (const name of ['preview', 'now', 'disconnect', 'apply']) el(name).disabled = pending || pausing;
  };
  const showConflicts = () => {
    const box = el('conflicts');
    const list = service.conflicts();
    box.hidden = !list.length;
    box.innerHTML = list.map(({ entityId, options }, i) => {
      const [category, id, field] = JSON.parse(entityId);
      const kind = field === 'order' ? ' · 顺序' : '';
      return `<div class="setting-row">
        <div class="setting-row__text"><div class="setting-row__title">${esc(labels[category] + kind)}</div>
        <div class="setting-row__desc">${esc(options.find((item) => item.value?.name)?.value.name || id)}</div></div>
        <div class="setting-row__control">${options.map((option, index) =>
          `<button class="btn btn--outline btn--sm" data-dav-conflict="${i}" data-dav-choice="${index}">${esc(versionLabel(option))}</button>`).join('')}</div>
      </div>`;
    }).join('');
    box.onclick = (event) => {
      const button = event.target.closest('[data-dav-conflict]');
      if (!button) return;
      const entry = list[Number(button.dataset.davConflict)];
      const option = entry?.options[Number(button.dataset.davChoice)];
      if (option) void act(async () => {
        await service.applyConflict(entry.entityId, option.opId);
        showConflicts();
      });
    };
  };
  const act = async (handler) => {
    if (pending || pausing) return;
    pending = true;
    buttons();
    try { await handler(); }
    catch (error) { if (!pausing) failure(error); }
    finally { pending = false; buttons(); }
  };
  const reflect = () => {
    const journal = store.state._sync;
    if (pausing) return;
    if (journal?.enabled && journal.lastError) {
      failure(journal.lastError);
    } else if (journal?.last && journal.enabled) {
      status(`${journal.readOnly ? '只读同步' : '同步已启用'} · ${date(journal.last.at)} · ${summary(journal.last)}`);
    } else {
      status(connection?.configured ? '已保存连接，等待差异预览。' : '同步已关闭。');
    }
    buttons();
    showConflicts();
  };
  const clearPreview = () => { preview = null; el('details').hidden = true; buttons(); };
  const unsubscribe = store.on('sync', () => { if (page.isConnected && !pending) reflect(); });
  void service.status().then((value) => {
    connection = value;
    el('endpoint').value = value.endpoint;
    reflect();
  }).catch(failure);

  page.addEventListener('input', clearPreview);
  el('preview').onclick = () => act(async () => {
    clearPreview();
    status('正在测试连接并读取数据…');
    const endpoint = el('endpoint').value.trim();
    const account = el('account').value.trim();
    const password = el('password').value;
    if (password || account || endpoint !== connection?.endpoint) {
      try { connection = await service.configure({ endpoint, account, password }); }
      finally { el('password').value = ''; }
      el('endpoint').value = connection.endpoint;
    }
    const categories = [...page.querySelectorAll('[data-dav-category]:checked')].map((input) => input.dataset.davCategory);
    preview = await service.preview(categories, el('wifi').checked);
    const details = el('details');
    details.hidden = false;
    details.innerHTML = `<p>${preview.writable ? '服务器通过条件写入验证。' : '服务器可读取，当前连接采用只读同步。'}</p>
      <ul>${categories.map((category) => `<li>${labels[category]} · 本机 ${preview.localCounts[category]}，远端 ${preview.remoteCounts[category]}</li>`).join('')}</ul>
      <p>${summary(preview.counts)}</p>`;
    status('请核对同步预览。');
  });
  const sync = (prepared) => act(async () => {
    status('正在同步…');
    try {
      await service.synchronize(prepared);
      clearPreview();
      reflect();
      service.schedule();
    } catch (error) {
      if (error.code === 'PREVIEW_CHANGED') clearPreview();
      throw error;
    }
  });
  el('apply').onclick = () => { if (preview) void sync(preview); };
  el('now').onclick = () => void sync();
  el('pause').onclick = async () => {
    if (pausing) return;
    pausing = true;
    buttons();
    status('正在暂停同步…');
    try {
      await service.pause();
      clearPreview();
      pausing = false;
      reflect();
    } catch (error) {
      failure(error);
    } finally {
      pausing = false;
      buttons();
    }
  };
  el('cancel').onclick = () => service.cancel();
  el('disconnect').onclick = () => act(async () => {
    connection = await service.disconnect();
    for (const name of ['endpoint', 'account', 'password']) el(name).value = '';
    clearPreview();
    reflect();
  });
  return unsubscribe;
}
