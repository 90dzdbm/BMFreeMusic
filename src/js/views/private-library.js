import { privateLibrary } from '../platform/private-library.js';
import { tracklistHTML, confirmDialog } from '../ui/components.js';
import { esc } from '../core/util.js';

const errors = {
  AUTH: '授权失败，请核对访问令牌或账号密码。',
  FORBIDDEN: '当前账户没有访问权限。',
  BAD_ENDPOINT: '请输入 HTTPS 服务器地址。',
  MISSING: '服务器或条目已移除。',
  SECURE_STORAGE: '无法读取系统加密配置。',
  NETWORK: '无法连接服务器，请检查网络和证书。',
};

export function render(root) {
  const service = privateLibrary();
  root.innerHTML = `
    <div class="view">
      <div class="view-head">
        <h1>私人音乐库</h1>
        <a class="btn btn--outline" href="#/library">返回音乐库</a>
      </div>
      ${service ? `
        <form id="privateServerForm" class="settings-group">
          <div class="setting-row setting-row--stack">
            <label>服务器类型 <select class="select" name="type">
              <option value="subsonic">Navidrome / Subsonic</option><option value="jellyfin">Jellyfin</option>
            </select></label>
            <label>名称 <input class="input" name="name" maxlength="100"></label>
            <label>HTTPS 地址 <input class="input" name="endpoint" type="url" required></label>
            <label id="privateAccount">Subsonic 账户（API Key 留空） <input class="input" name="account" autocomplete="off"></label>
            <label>密码、API Key 或访问令牌 <input class="input" name="secret" type="password" autocomplete="new-password" required></label>
            <button class="btn btn--filled btn--sm" type="submit">测试连接并保存</button>
          </div>
        </form>
        <div id="privateServers" class="settings-group"></div>
        <div id="privateBrowser" hidden>
          <div class="search-toolbar">
            <label>媒体库 <select class="select" id="privateFolder"></select></label>
            <button class="btn btn--outline btn--sm" id="privateAlbums">专辑</button>
            <button class="btn btn--outline btn--sm" id="privatePlaylists">歌单</button>
            <form id="privateSearch">
              <input class="input" name="query" type="search" required aria-label="搜索私人音乐库">
              <button class="btn btn--outline btn--sm" type="submit">搜索</button>
            </form>
          </div>
          <div id="privateResults"></div>
          <button class="btn btn--outline btn--sm" id="privateMore" hidden>下一页</button>
        </div>
        <p id="privateStatus" role="status"></p>` : '<p>当前平台无法连接私人音乐库。</p>'}
    </div>`;
  if (!service) return null;

  const page = root.querySelector('.view');
  const get = (id) => page.querySelector('#' + id);
  const configForm = get('privateServerForm');
  const folder = get('privateFolder');
  const more = get('privateMore');
  const list = get('privateResults');
  let editingId;
  let servers = [];
  let server;
  let adapter;
  let browse;
  let offset = 0;
  let request;
  let connecting = false;
  let canceled = false;
  let rows = [];
  const status = (message) => { get('privateStatus').textContent = message; };
  const report = (error) => {
    if (error.code !== 'CANCELLED' && !canceled) status(errors[error.code] || '服务器返回的数据无法读取。');
  };
  configForm.elements.type.onchange = () => { get('privateAccount').hidden = configForm.elements.type.value === 'jellyfin'; };

  function renderServers() {
    get('privateServers').innerHTML = servers.map((entry) => `
      <div class="setting-row">
        <div class="setting-row__text"><strong>${esc(entry.name)}</strong> <small>${esc(entry.endpoint)}</small></div>
        <div class="setting-row__control">
          <button class="btn btn--outline btn--sm" data-library-open="${esc(entry.id)}">浏览</button>
          <button class="btn btn--text btn--sm" data-library-edit="${esc(entry.id)}">重新授权</button>
          <button class="btn btn--text btn--sm" data-library-remove="${esc(entry.id)}">移除</button>
        </div>
      </div>`).join('');
  }

  async function refreshServers() {
    servers = await service.list();
    if (!canceled) renderServers();
  }

  async function open(entry) {
    request?.abort();
    const pending = new AbortController();
    request = pending;
    server = entry;
    adapter = service.adapter(entry);
    get('privateBrowser').hidden = true;
    status('正在读取媒体库…');
    try {
      const folders = await adapter.listLibraries({ signal: pending.signal });
      if (pending.signal.aborted || canceled) return;
      folder.innerHTML = '<option value="">全部</option>' + folders.map((item) =>
        `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');
      get('privateBrowser').hidden = false;
      await start({ kind: 'albums' });
    } catch (error) {
      if (!pending.signal.aborted) report(error);
    }
  }

  async function start(spec) {
    browse = spec;
    offset = 0;
    rows = [];
    list.innerHTML = '';
    await load();
  }

  async function load() {
    if (!browse || !adapter) return;
    request?.abort();
    const pending = new AbortController();
    request = pending;
    const options = { offset, libraryId: folder.value, signal: pending.signal };
    const spec = browse;
    const tracks = spec.kind === 'search' || spec.kind === 'tracks';
    more.hidden = true;
    status('正在读取…');
    try {
      const result = spec.kind === 'albums' ? await adapter.listAlbums(options)
        : spec.kind === 'playlists' ? await adapter.listPlaylists(options)
        : spec.kind === 'search' ? await adapter.search(spec.query, options)
        : await adapter.listTracks({ ...options, id: spec.id, kind: spec.itemKind });
      if (pending.signal.aborted || canceled) return;
      rows.push(...result.items);
      list.innerHTML = !rows.length ? '<p>没有找到条目。</p>' : tracks
        ? `<div class="tracklist">${tracklistHTML(rows, { showAlbum: true })}</div>`
        : rows.map(({ id, name, artist }) => `<button class="setting-row" data-library-item="${esc(id)}">${esc(name)}${artist ? ' · ' + esc(artist) : ''}</button>`).join('');
      status(spec.name || '');
      more.hidden = result.nextOffset === null;
      offset = result.nextOffset;
      if (tracks) {
        const media = list.querySelectorAll('.track__cover');
        const currentAdapter = adapter;
        const shown = new Set();
        for (const [index, image] of Array.from(media).entries()) {
          const item = rows[index];
          if (!item || !item.extra?.artworkId) continue;
          const picture = item.extra.artworkId;
          if (shown.has(picture)) continue;
          shown.add(picture);
          void currentAdapter.artwork(item, { signal: pending.signal }).then((result) => {
            if (result && !pending.signal.aborted && image.isConnected) {
              media.forEach((node, at) => {
                if (rows[at]?.extra?.artworkId === picture) node.src = result.url;
              });
            }
          }).catch(() => {});
        }
      }
    } catch (error) {
      if (!pending.signal.aborted && !canceled) {
        report(error);
        more.hidden = offset === 0;
      }
    }
  }

  configForm.onsubmit = async (event) => {
    event.preventDefault();
    if (connecting) return;
    const values = Object.fromEntries(new FormData(configForm));
    configForm.elements.secret.value = '';
    const button = configForm.querySelector('button[type="submit"]');
    connecting = button.disabled = true;
    try {
      status('正在验证授权…');
      const entry = await service.connect({ ...values, id: editingId });
      if (canceled) return;
      editingId = undefined;
      configForm.reset();
      configForm.elements.type.onchange();
      await refreshServers();
      await open(entry);
    } catch (error) { report(error); }
    finally { connecting = button.disabled = false; }
  };
  get('privateServers').onclick = async (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const { libraryOpen, libraryEdit, libraryRemove } = button.dataset;
    const entry = servers.find(({ id }) => id === (libraryOpen || libraryEdit || libraryRemove));
    if (!entry) return;
    if (libraryOpen) await open(entry);
    if (libraryEdit) {
      editingId = entry.id;
      for (const key of ['type', 'endpoint', 'name']) configForm.elements[key].value = entry[key];
      configForm.elements.account.value = entry.account || '';
      configForm.elements.type.onchange();
      configForm.elements.secret.focus();
    }
    if (libraryRemove && await confirmDialog({
      title: '移除私人服务器？', desc: '本机歌单将保留。所属服务器的曲目在移除后无法继续在线播放。',
    })) {
      try {
        await service.remove(entry.id);
        if (server?.id === entry.id) {
          request?.abort();
          get('privateBrowser').hidden = true;
        }
        if (editingId === entry.id) {
          editingId = undefined;
          configForm.reset();
          configForm.elements.type.onchange();
        }
        await refreshServers();
        status('已移除服务器。');
      } catch (error) { report(error); }
    }
  };
  folder.onchange = () => { void start({ kind: 'albums' }); };
  get('privateAlbums').onclick = () => { void start({ kind: 'albums' }); };
  get('privatePlaylists').onclick = () => { void start({ kind: 'playlists' }); };
  get('privateSearch').onsubmit = (event) => {
    event.preventDefault();
    void start({ kind: 'search', query: event.currentTarget.elements.query.value });
  };
  list.onclick = (event) => {
    const id = event.target.closest('[data-library-item]')?.dataset.libraryItem;
    if (!id) return;
    const item = rows.find((entry) => entry.id === id);
    if (item) void start({ kind: 'tracks', itemKind: browse.kind === 'albums' ? 'album' : 'playlist', ...item });
  };
  more.onclick = () => { void load(); };
  void refreshServers().catch(report);
  return () => { canceled = true; request?.abort(); };
}
