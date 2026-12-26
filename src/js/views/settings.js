/**
 * views/settings.js — 设置（多级菜单）
 *
 * 一级：只列大分类，点进去是二级页面。
 * 二级页面由 #/settings/<page> 打开，顶栏有返回按钮。
 *
 *   #/settings              → 分类列表
 *   #/settings/appearance   → 外观
 *   #/settings/audio        → 音源
 *   #/settings/playback     → 播放
 *   #/settings/data         → 数据
 *   #/settings/about        → 关于
 */

import { store, SOURCES, ALL_SOURCE_KEYS, GENRES } from '../core/store.js';
import { applyTheme, resolvedTheme, ACCENTS, applyAccent } from '../core/theme.js';
import { pingProxy } from '../api/gateway.js';
import { confirmDialog, openDialog } from '../ui/components.js';
import { esc, download } from '../core/util.js';
import { icon } from '../ui/icons.js';
import { toast, toastSuccess, toastError } from '../ui/toast.js';
import { deskLyrics } from '../ui/desklyrics.js';
import { importPlaylistJsonData } from './transfer.js';
import { player } from '../core/player.js';
import { LX_SOURCES, ALL_LX_SOURCE_IDS, DEFAULT_LX_SOURCES, LX_REPO_URL, resolveByLx } from '../api/lx.js';
import { quickAudioCheck, SOURCE_IMPL } from '../api/sources.js';
import { pMap } from '../core/util.js';
import { isWindowsDesktop, WINDOWS_VERSION_LABEL, WIN_UNSUPPORTED_SOURCE_KEYS } from '../platform/detect.js';
import { sanitizeWindowsBackup } from '../platform/windows.js';

const PAGES = [
  { key: 'appearance', label: '外观', desc: '主题、配色、开屏页、播放器样式', icon: 'palette' },
  { key: 'audio', label: '音源', desc: '启用的平台、偏好优先级、洛雪音源与音质', icon: 'equalizer' },
  { key: 'playback', label: '播放', desc: '播放行为与音量', icon: 'headset' },
  { key: 'data', label: '数据', desc: '备份、导入、清理', icon: 'storage' },
  { key: 'about', label: '关于', desc: '版本、仓库与配置文件位置', icon: 'info' },
];

export async function render(root, params = {}) {
  const page = params.page || '';

  if (!page) return renderIndex(root);
  if (page === 'appearance') return renderAppearance(root);
  if (page === 'audio') return renderAudio(root);
  if (page === 'lx') return renderLx(root);
  if (page === 'playback') return renderPlayback(root);
  if (page === 'data') return renderData(root);
  if (page === 'about') return renderAbout(root);
  return renderIndex(root);
}

/* ==========================================================================
   一级：分类列表
   ========================================================================== */
async function renderIndex(root) {
  const s = store.settings;

  root.innerHTML = `
    <div class="view">
      <div class="view-head">
        <div class="view-head__text">
          <h1>设置</h1>
          <p>所有配置都存在本机</p>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group__head">分类</div>
        ${PAGES.map((p, i) => `
          <a class="setting-row setting-row--link" href="#/settings/${p.key}" data-link
             style="text-decoration:none;${i ? 'border-top:1px solid var(--outline-variant);' : ''}">
            <span class="setting-row__icon">${icon(p.icon)}</span>
            <div class="setting-row__text">
              <div class="setting-row__title">${esc(p.label)}</div>
              <div class="setting-row__desc">${esc(p.desc)}</div>
            </div>
            <div class="setting-row__control">
              <span class="icon-btn icon-btn--sm" style="pointer-events:none">${icon('chevron', 'icon-sm')}</span>
            </div>
          </a>`).join('')}
      </div>

      <div class="settings-group">
        <div class="settings-group__head">支持</div>
        <a class="setting-row" href="#/sponsor" data-link style="text-decoration:none">
          <div class="setting-row__text">
            <div class="setting-row__title">赞助支持</div>
            <div class="setting-row__desc">扫码打赏，多少都是心意 · 无论是否赞助都永远免费</div>
          </div>
          <div class="setting-row__control">
            <span class="btn btn--tonal btn--sm">${icon('heart_filled', 'icon-sm')} 去看看</span>
          </div>
        </a>
      </div>
    </div>`;
}

/* ==========================================================================
   通用：二级页头部
   ========================================================================== */
function subHead(title, desc) {
  return `
    <div class="view-head">
      <button class="icon-btn" id="setBack" title="返回">${icon('back')}</button>
      <div class="view-head__text">
        <h1>${esc(title)}</h1>
        <p>${esc(desc || '')}</p>
      </div>
    </div>`;
}

function bindBack(root, target = '#/settings') {
  root.querySelector('#setBack')?.addEventListener('click', () => {
    location.hash = target;
  });
}

/* ==========================================================================
   外观
   ========================================================================== */
async function renderAppearance(root) {
  const s = store.settings;
  const theme = s.theme || 'system';
  const accent = s.accent || 'blue';

  root.innerHTML = `
    <div class="view">
      ${subHead('外观', '主题、配色、开屏页与播放器样式')}

      <!-- 主题 -->
      <div class="settings-group">
        <div class="settings-group__head">主题</div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">明暗模式</div>
            <div class="setting-row__desc">跟随系统时，会随操作系统的深浅色自动切换</div>
          </div>
          <div class="setting-row__control">
            <div class="segmented" id="themeSeg">
              <button data-theme-opt="light" class="${theme === 'light' ? 'is-active' : ''}">
                ${icon('light', 'icon-xs')} 亮色
              </button>
              <button data-theme-opt="dark" class="${theme === 'dark' ? 'is-active' : ''}">
                ${icon('dark', 'icon-xs')} 暗色
              </button>
              <button data-theme-opt="system" class="${theme === 'system' ? 'is-active' : ''}">
                ${icon('settings', 'icon-xs')} 跟随系统
              </button>
            </div>
          </div>
        </div>

        <div class="setting-row setting-row--stack">
          <div class="setting-row__text">
            <div class="setting-row__title">主题配色</div>
            <div class="setting-row__desc">换一组主色，界面里的强调色会一起变</div>
          </div>
          <div class="setting-row__control">
            <div class="chip-row chip-row--scroll" id="accentChips">
              ${ACCENTS.map((a) => `
                <button class="chip accent-chip ${accent === a.key ? 'is-active' : ''}"
                        data-accent-opt="${a.key}" title="${esc(a.name)}">
                  <i style="background:${a.color}"></i>${esc(a.name)}
                </button>`).join('')}
            </div>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">界面动效</div>
            <div class="setting-row__desc">关闭后会减少过渡与动画，低端机上更流畅</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swAnim" ${s.animations !== false ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>
      </div>

      <!-- 播放器 -->
      <div class="settings-group">
        <div class="settings-group__head">播放器</div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">播放器样式</div>
            <div class="setting-row__desc">控制全屏播放页的视觉风格</div>
          </div>
          <div class="setting-row__control">
            <div class="segmented" id="npStyleSeg">
              <button data-np-style="blur" class="${(s.npStyle || 'blur') === 'blur' ? 'is-active' : ''}">模糊</button>
              <button data-np-style="gradient" class="${s.npStyle === 'gradient' ? 'is-active' : ''}">渐变</button>
              <button data-np-style="plain" class="${s.npStyle === 'plain' ? 'is-active' : ''}">纯色</button>
            </div>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">歌词字号</div>
            <div class="setting-row__desc keep-desc">${Number(s.npFontSize) || 16} px</div>
          </div>
          <div class="setting-row__control" style="min-width:180px">
            <input class="slider" type="range" id="npFontSize" min="12" max="28" step="1"
                   value="${Number(s.npFontSize) || 16}">
          </div>
        </div>

        <div class="setting-row desk-lyric-row">
          <div class="setting-row__text">
            <div class="setting-row__title">桌面歌词</div>
            <div class="setting-row__desc" id="deskDesc">在应用上层显示当前歌词</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swDeskLyrics" ${s.deskLyrics ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>

        <div class="setting-row desk-lyric-row">
          <div class="setting-row__text">
            <div class="setting-row__title">歌词颜色</div>
            <div class="setting-row__desc">桌面歌词文字颜色</div>
          </div>
          <div class="setting-row__control">
            <input type="color" id="deskColor" value="${esc(String(s.deskLyricsColor || '#ffffff'))}"
                   style="width:52px;height:34px;border:1px solid var(--outline);border-radius:8px;background:none;padding:2px">
          </div>
        </div>

        <div class="setting-row desk-lyric-row">
          <div class="setting-row__text">
            <div class="setting-row__title">歌词透明度</div>
            <div class="setting-row__desc keep-desc" id="deskAlphaDesc">${Math.round((Number(s.deskLyricsAlpha ?? 0.9)) * 100)}%</div>
          </div>
          <div class="setting-row__control" style="min-width:180px">
            <input class="slider" type="range" id="deskAlpha" min="10" max="100" step="5"
                   value="${Math.round((Number(s.deskLyricsAlpha ?? 0.9)) * 100)}">
          </div>
        </div>

        <div class="setting-row desk-lyric-row">
          <div class="setting-row__text">
            <div class="setting-row__title">歌词可拖动</div>
            <div class="setting-row__desc keep-desc" id="deskDragDesc">${s.deskLyricsDraggable ? '可拖动' : '已锁定'}</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swDeskDraggable" ${s.deskLyricsDraggable ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">自动翻译外语歌词</div>
            <div class="setting-row__desc">外语歌词自动显示 Bing 中文翻译；平台自带译文优先</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swTransLyric" ${s.translateLyrics !== false ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>
      </div>
    </div>`;

  bindBack(root);

  /* ---- 主题 ---- */
  root.querySelector('#themeSeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-theme-opt]');
    if (!btn) return;
    applyTheme(btn.dataset.themeOpt);
    root.querySelectorAll('[data-theme-opt]').forEach((b) => b.classList.toggle('is-active', b === btn));
  });

  /* ---- 配色 ---- */
  root.querySelector('#accentChips')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-accent-opt]');
    if (!chip) return;
    const key = chip.dataset.accentOpt;
    applyAccent(key);
    root.querySelectorAll('[data-accent-opt]').forEach((b) => b.classList.toggle('is-active', b === chip));
    toastSuccess(`配色已切换为${ACCENTS.find((a) => a.key === key)?.name || key}`);
  });

  /* ---- 动效 ---- */
  root.querySelector('#swAnim')?.addEventListener('change', (e) => {
    store.setSettings({ animations: e.target.checked });
    document.documentElement.classList.toggle('no-anim', !e.target.checked);
    toastSuccess(e.target.checked ? '已开启动效' : '已关闭动效');
  });

  /* ---- 播放器样式 ---- */
  root.querySelector('#npStyleSeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-np-style]');
    if (!btn) return;
    store.setSettings({ npStyle: btn.dataset.npStyle });
    root.querySelectorAll('[data-np-style]').forEach((b) => b.classList.toggle('is-active', b === btn));
    // 立刻作用到已经打开的播放页
    document.querySelector('#nowplaying')?.setAttribute('data-np-style', btn.dataset.npStyle);
  });

  const fs = root.querySelector('#npFontSize');
  fs?.style.setProperty('--val', `${((Number(s.npFontSize) || 16) - 12) / 16 * 100}%`);
  fs?.addEventListener('input', (e) => {
    const v = Number(e.target.value);
    e.target.style.setProperty('--val', `${(v - 12) / 16 * 100}%`);
    store.setSettings({ npFontSize: v });
    e.target.closest('.setting-row')?.querySelector('.setting-row__desc')
      ?.replaceChildren(`${v} px`);
  });

  if (isWindowsDesktop()) root.querySelectorAll('.desk-lyric-row').forEach((el) => el.remove());

  /* ---- 桌面歌词：颜色 / 透明度 / 可拖动 ---- */
  const dc = root.querySelector('#deskColor');
  dc?.addEventListener('input', (e) => {
    store.setSettings({ deskLyricsColor: e.target.value });
    deskLyrics.applyStyle?.();
  });

  const da = root.querySelector('#deskAlpha');
  if (da) {
    const v0 = Math.round((Number(s.deskLyricsAlpha ?? 0.9)) * 100);
    da.style.setProperty('--val', `${(v0 - 10) / 90 * 100}%`);
    da.addEventListener('input', (e) => {
      const v = Number(e.target.value);
      e.target.style.setProperty('--val', `${(v - 10) / 90 * 100}%`);
      store.setSettings({ deskLyricsAlpha: v / 100 });
    root.querySelector('#deskAlphaDesc')?.replaceChildren(`${v}%`);
      deskLyrics.applyStyle?.();
    });
  }

  root.querySelector('#swDeskDraggable')?.addEventListener('change', (e) => {
    const on = e.target.checked;
    store.setSettings({ deskLyricsDraggable: on });
    root.querySelector('#deskDragDesc')?.replaceChildren(
      on ? '可拖动（此时会挡住下层应用的点击）' : '关闭（不接收触摸，绝不挡点击）');
    deskLyrics.applyStyle?.();
  });

  /* ---- 外语歌词自动翻译（即时对当前曲目生效） ---- */
  root.querySelector('#swTransLyric')?.addEventListener('change', async (e) => {
    const on = e.target.checked;
    store.setSettings({ translateLyrics: on });
    await player.retranslateLyric?.();
    toastSuccess(on ? '已开启歌词翻译' : '已关闭歌词翻译');
  });

  root.querySelector('#swDeskLyrics')?.addEventListener('change', (e) => {
    const on = e.target.checked;
    if (on) {
      const ok = deskLyrics.enable();
      if (!ok) {
        e.target.checked = false;
        const desc = root.querySelector('#deskDesc');
        if (desc) desc.textContent = '需要悬浮窗权限，已跳转到系统设置';
        toast('请允许「显示在其他应用上层」');
        return;
      }
      store.setSettings({ deskLyrics: true });
      toastSuccess('桌面歌词已开启');
    } else {
      deskLyrics.disable();
      store.setSettings({ deskLyrics: false });
      toastSuccess('桌面歌词已关闭');
    }
  });
}

/* ==========================================================================
   音源
   ========================================================================== */
async function renderAudio(root) {
  const s = store.settings;
  const pref = s.prefSources || [];
  const genres = s.prefGenres || [];

  root.innerHTML = `
    <div class="view">
      ${subHead('音源', '启用的平台、偏好平台与曲风')}

      <div class="settings-group">
        <div class="settings-group__head">启用的音源</div>
        <div class="setting-row setting-row--stack">
          <div class="setting-row__text">
            <div class="setting-row__title">参与搜索与换源的平台</div>
            <div class="setting-row__desc">至少保留一个</div>
          </div>
          <div class="setting-row__control">
            <div class="chip-row chip-row--scroll" id="sourceChips">
              ${Object.entries(SOURCES).filter(([k]) => k !== 'local' && !(isWindowsDesktop() && WIN_UNSUPPORTED_SOURCE_KEYS.includes(k))).map(([k, v]) => `
                <button class="chip ${(s.enabledSources || []).includes(k) ? 'is-active' : ''}" data-src-chip="${k}">
                  ${esc(v.name)}
                </button>`).join('')}
            </div>
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group__head">音源优先级</div>
        <div class="setting-row setting-row--stack">
          <div class="setting-row__text">
            <div class="setting-row__title">播放换源顺序与来源排序（用 ↑ ↓ 调整，越靠上越优先）</div>
            <div class="setting-row__desc">默认顺序：网易云 → QQ音乐 → 酷我 → 酷狗 → 咪咕。当前平台播放失败时按此顺序换源，搜索结果行内的来源角标与排序也按此顺序排列。</div>
          </div>
          <div class="setting-row__control" style="display:flex;flex-direction:column;align-items:stretch;gap:8px;width:100%;max-width:560px">
            <div id="prefOrderList">
              ${(() => {
                const base = ['netease', 'qq', 'kuwo', 'kugou', 'migu'];
                const win = isWindowsDesktop();
                const extra = pref.filter((k) => base.indexOf(k) < 0 && SOURCES[k] && k !== 'local' && !(win && WIN_UNSUPPORTED_SOURCE_KEYS.includes(k)));
                const ordered = [...pref.filter((k) => base.indexOf(k) >= 0), ...base.filter((k) => pref.indexOf(k) < 0), ...extra];
                return ordered.map((k, i) => `
                  <div class="setting-row" style="padding:8px 12px;border:1px solid var(--outline-variant);border-radius:12px;margin-bottom:6px">
                    <div class="setting-row__text" style="flex-direction:row;display:flex;align-items:center;gap:10px">
                      <span class="lx-src-rank">${i + 1}</span>
                      <span class="setting-row__title">${esc(SOURCES[k]?.name || k)}</span>
                    </div>
                    <div class="setting-row__control" style="display:flex;gap:4px">
                      <button class="icon-btn icon-btn--sm" data-pref-move="${k}" data-dir="-1" title="上移" ${i === 0 ? 'disabled' : ''}>${icon('up', 'icon-sm')}</button>
                      <button class="icon-btn icon-btn--sm" data-pref-move="${k}" data-dir="1" title="下移" ${i === ordered.length - 1 ? 'disabled' : ''}>${icon('down', 'icon-sm')}</button>
                    </div>
                  </div>`).join('');
              })()}
            </div>
            <button class="btn btn--outline btn--sm" id="prefOrderReset" style="align-self:flex-start">恢复默认顺序（网易 → QQ → 酷我 → 酷狗 → 咪咕）</button>
          </div>
        </div>
        <div class="setting-row setting-row--stack">
          <div class="setting-row__text">
            <div class="setting-row__title">偏好曲风</div>
            <div class="setting-row__desc">「随便听听」会从这些曲风里挑歌</div>
          </div>
          <div class="setting-row__control">
            <div class="chip-row chip-row--scroll" id="prefGenreChips">
              ${GENRES.map((g) => `
                <button class="chip ${genres.includes(g.key) ? 'is-active' : ''}" data-pref-genre="${g.key}">
                  ${esc(g.name)}
                </button>`).join('')}
            </div>
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group__head">洛雪音源</div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">启用洛雪音源链路</div>
            <div class="setting-row__desc">原生平台解析失败时，先走洛雪 18 源链路（酷我车机/曲库匹配/星海/遇风等）再兜底聚合站</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swLxEnabled" ${s.lxEnabled !== false ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>
        <a class="setting-row setting-row--link" href="#/settings/lx" data-link style="text-decoration:none;border-top:1px solid var(--outline-variant)">
          <span class="setting-row__icon">${icon('music')}</span>
          <div class="setting-row__text">
            <div class="setting-row__title">洛雪音源管理</div>
            <div class="setting-row__desc">已开启 ${(s.enabledLxSources || DEFAULT_LX_SOURCES).length} / 18 个 · 自定义顺序、单独开关与在线实测</div>
          </div>
          <div class="setting-row__control">
            <span class="icon-btn icon-btn--sm" style="pointer-events:none">${icon('chevron', 'icon-sm')}</span>
          </div>
        </a>
      </div>

      <div class="settings-group">
        <div class="settings-group__head">可播放性预检与显示</div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">自动预检可播放性（搜索与歌单）</div>
            <div class="setting-row__desc">搜索结果与打开歌单时自动在后台检测有效音频、剔除 30 秒试听片段；搜索页失败的歌曲会自动在同名其它平台版本与洛雪链路间换源，无需手动点击</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swPrecheck" ${s.precheckEnabled !== false ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>
        <div class="setting-row" style="border-top:1px solid var(--outline-variant)">
          <div class="setting-row__text">
            <div class="setting-row__title">搜索结果显示洛雪音源角标</div>
            <div class="setting-row__desc">在每首歌的来源栏显示「洛雪」总入口和具体洛雪源角标（如星海、Huibq 等），点一下即可用对应洛雪链路直接播放</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swSearchLx" ${s.searchShowLx !== false ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>
        <div class="setting-row" style="border-top:1px solid var(--outline-variant)">
          <div class="setting-row__text">
            <div class="setting-row__title">隐藏无法播放的歌曲</div>
            <div class="setting-row__desc">默认标记「无法播放」但保留展示；开启后在搜索页和歌单里直接隐藏它们（搜索页工具栏也可一键开关）</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swHideFail" ${s.hideUnplayable ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group__head">音质与数量</div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">首选音质</div>
            <div class="setting-row__desc">平台不支持时会自动降级</div>
          </div>
          <div class="setting-row__control">
            <select class="input" id="quality" style="width:180px;height:40px">
              <option value="standard" ${s.quality === 'standard' ? 'selected' : ''}>标准 (128k)</option>
              <option value="higher" ${s.quality === 'higher' ? 'selected' : ''}>较高 (192k)</option>
              <option value="exhigh" ${s.quality === 'exhigh' ? 'selected' : ''}>极高 (320k)</option>
              <option value="lossless" ${s.quality === 'lossless' ? 'selected' : ''}>无损</option>
            </select>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">每个音源返回条数</div>
            <div class="setting-row__desc">默认 30</div>
          </div>
          <div class="setting-row__control">
            <select class="input" id="searchLimit" style="width:120px;height:40px">
              ${[10, 20, 30, 50, 100].map((n) => `
                <option value="${n}" ${s.searchLimit === n ? 'selected' : ''}>${n}</option>`).join('')}
            </select>
          </div>
        </div>
      </div>
    </div>`;

  bindBack(root);

  root.querySelector('#sourceChips')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-src-chip]');
    if (!chip) return;
    const key = chip.dataset.srcChip;
    const list = new Set(store.settings.enabledSources || []);
    if (list.has(key)) {
      if (list.size === 1) return toast('至少保留一个音源');
      list.delete(key);
      chip.classList.remove('is-active');
    } else {
      list.add(key);
      chip.classList.add('is-active');
    }
    store.setSettings({ enabledSources: Array.from(list) });
  });

  root.querySelector('#prefOrderList')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pref-move]');
    if (!btn || btn.disabled) return;
    const base = ['netease', 'qq', 'kuwo', 'kugou', 'migu'];
    const cur = Array.isArray(store.settings.prefSources) && store.settings.prefSources.length
      ? store.settings.prefSources.filter((k) => SOURCES[k] && k !== 'local')
      : base.slice();
    const full = [...cur, ...base.filter((k) => cur.indexOf(k) < 0)];
    const key = btn.dataset.prefMove;
    const i = full.indexOf(key);
    const j = i + Number(btn.dataset.dir || 0);
    if (i < 0 || j < 0 || j >= full.length) return;
    [full[i], full[j]] = [full[j], full[i]];
    store.setSettings({ prefSources: full });
    renderAudio(root);
  });
  root.querySelector('#prefOrderReset')?.addEventListener('click', () => {
    store.setSettings({ prefSources: ['netease', 'qq', 'kuwo', 'kugou', 'migu'] });
    renderAudio(root);
    toastSuccess('已恢复默认音源顺序');
  });

  root.querySelector('#swLxEnabled')?.addEventListener('change', (e) => {
    store.setSettings({ lxEnabled: e.target.checked });
    toastSuccess(e.target.checked ? '洛雪音源链路已启用' : '洛雪音源链路已停用');
  });
  root.querySelector('#swPrecheck')?.addEventListener('change', (e) => {
    store.setSettings({ precheckEnabled: e.target.checked });
    toastSuccess(e.target.checked ? '自动预检已开启（搜索和歌单会自动检测）' : '自动预检已关闭');
  });
  root.querySelector('#swSearchLx')?.addEventListener('change', (e) => {
    store.setSettings({ searchShowLx: e.target.checked });
    toastSuccess(e.target.checked ? '搜索结果将显示洛雪音源角标' : '已隐藏搜索结果的洛雪音源角标');
  });
  root.querySelector('#swHideFail')?.addEventListener('change', (e) => {
    store.setSettings({ hideUnplayable: e.target.checked });
    toastSuccess(e.target.checked ? '将隐藏标记为无法播放的歌曲' : '将显示所有歌曲并标注无法播放项');
  });

  root.querySelector('#prefGenreChips')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-pref-genre]');
    if (!chip) return;
    const key = chip.dataset.prefGenre;
    const list = new Set(store.settings.prefGenres || []);
    if (list.has(key)) list.delete(key); else list.add(key);
    chip.classList.toggle('is-active', list.has(key));
    store.setSettings({ prefGenres: Array.from(list) });
  });

  root.querySelector('#quality')?.addEventListener('change', (e) => {
    store.setSettings({ quality: e.target.value });
    toastSuccess('音质偏好已更新');
  });

  root.querySelector('#searchLimit')?.addEventListener('change', (e) => {
    store.setSettings({ searchLimit: Number(e.target.value) });
  });
}

/* ==========================================================================
   洛雪音源管理（18 源开关、优先级、在线实测）
   ========================================================================== */
function lxOrderedAll() {
  const order = Array.isArray(store.settings.lxSourceOrder) ? store.settings.lxSourceOrder : [];
  const rank = (id) => {
    const i = order.indexOf(id);
    return i >= 0 ? i : order.length + ALL_LX_SOURCE_IDS.indexOf(id);
  };
  return ALL_LX_SOURCE_IDS.slice().sort((a, b) => rank(a) - rank(b));
}

const LX_VIA_LABEL = {
  'kw-car': '酷我车机', 'kw-car-hq': '酷我高品', 'kw-match': '曲库匹配',
  'kg-xh': '星海酷狗', 'mg-xh': '星海咪咕', 'tx-yf': '遇风QQ', 'tx-yf-hq': '遇风高品',
};

let lxProbeTracksCache = null;
async function getLxProbeTracks() {
  if (lxProbeTracksCache) return lxProbeTracksCache;
  const out = {};
  const targets = [
    ['kugou', 'kugou'], ['qq', 'qq'], ['migu', 'migu'], ['kuwo', 'kuwo'],
  ];
  await Promise.all(targets.map(async ([key, src]) => {
    try {
      const list = await SOURCE_IMPL[src].search('晴天 周杰伦', { limit: 3 });
      const best = (list || []).find((t) => /晴天/.test(t.name)) || list?.[0];
      if (best) out[key] = best;
    } catch { /* 忽略，下面用兜底 */ }
  }));
  // 兜底样本（只用搜索全都失败时）
  out.kuwo = out.kuwo || { id: '228908', source: 'kuwo', name: '晴天', artist: '周杰伦', duration: 269000, extra: { rid: '228908' } };
  out.qq = out.qq || { id: '0039MnYb0qxYhV', source: 'qq', name: '晴天', artist: '周杰伦', duration: 269000, extra: { songmid: '0039MnYb0qxYhV' } };
  out.kugou = out.kugou || out.kuwo;
  out.migu = out.migu || out.kuwo;
  out.netease = out.netease || { id: '186016', source: 'netease', name: '晴天', artist: '周杰伦', duration: 269000 };
  lxProbeTracksCache = out;
  return out;
}

function lxPickProbeSource(meta) {
  // 优先挑该源的特色链路对应的平台，避免 18 个源全测同一条酷我链路看不出差别
  for (const src of ['kugou', 'qq', 'migu', 'kuwo', 'netease']) {
    const ch = meta.chains?.[src];
    if (ch && ch.length && ch[0] !== 'kw-match') return src;
  }
  return 'netease';
}

async function renderLx(root) {
  const metaMap = Object.fromEntries(LX_SOURCES.map((s) => [s.id, s]));
  const enabledSet = () => new Set(store.settings.enabledLxSources || DEFAULT_LX_SOURCES);
  const results = new Map(); // id -> { ok, text, ms }
  let testingAll = false;

  root.innerHTML = `
    <div class="view">
      ${subHead('洛雪音源', '来自 lx-music-source 社区的 18 个解析源，原生解析失败时按下面顺序依次尝试')}

      <div class="settings-group">
        <div class="settings-group__head">总开关与批量测试</div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">启用洛雪音源</div>
            <div class="setting-row__desc">顺序越靠上的源越先被调用；排在后面的源通常只在前面全部失败时兜底</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swLxAll" ${store.settings.lxEnabled !== false ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>
        <div class="setting-row" style="border-top:1px solid var(--outline-variant)">
          <div class="setting-row__text">
            <div class="setting-row__title" id="lxSummaryTitle">共 18 个源，已启用 ${enabledSet().size} 个</div>
            <div class="setting-row__desc" id="lxSummaryDesc">实测会针对每个源的特色链路请求真实接口并校验返回音频；同链路结果有缓存</div>
          </div>
          <div class="setting-row__control" style="display:flex;gap:8px;align-items:center">
            <button class="btn btn--tonal btn--sm" id="btnLxResetOrder">恢复默认顺序</button>
            <button class="btn btn--filled btn--sm" id="btnLxTestAll">一键实测</button>
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group__head">源列表（↑ 提高优先级，↓ 降低优先级）</div>
        <div class="lx-src-list" id="lxList"></div>
      </div>

      <div class="settings-group">
        <a class="setting-row setting-row--link" href="${LX_REPO_URL}" target="_blank" rel="noopener" style="text-decoration:none">
          <span class="setting-row__icon">${icon('link')}</span>
          <div class="setting-row__text">
            <div class="setting-row__title">源项目：pdone / lx-music-source</div>
            <div class="setting-row__desc">查看上游原始脚本与版本说明（打开 GitHub 仓库）</div>
          </div>
          <div class="setting-row__control">${icon('chevron', 'icon-sm')}</div>
        </a>
      </div>
    </div>`;

  bindBack(root, '#/settings/audio');

  function drawList() {
    const ids = lxOrderedAll();
    const enabled = enabledSet();
    const listEl = root.querySelector('#lxList');
    if (!listEl) return;
    listEl.innerHTML = ids.map((id, i) => {
      const m = metaMap[id];
      const on = enabled.has(id);
      const r = results.get(id);
      const probeSrc = lxPickProbeSource(m);
      return `
        <div class="lx-src-item ${on ? '' : 'is-off'}" data-lx-row="${id}">
          <div class="lx-src-rank" title="当前第 ${i + 1} 优先级">${i + 1}</div>
          <div class="lx-src-main">
            <div class="lx-src-title">
              <span>${esc(m.name)}</span>
              <span class="source-tag">v${esc(m.version)}</span>
            </div>
            <div class="lx-src-sub" title="${esc(m.summary)}">${esc(m.summary)}</div>
            <div class="lx-src-sub">特色链路：${esc(SOURCES[probeSrc]?.short || probeSrc)} · 作者：${esc(m.author)}</div>
            <div class="lx-test-out ${r ? (r.ok ? 'is-ok' : 'is-fail') : ''}" data-out="${id}" ${r ? '' : 'style="display:none"'}>${r ? esc(r.text) : ''}</div>
          </div>
          <div class="lx-src-ops">
            <button class="icon-btn icon-btn--sm" data-lx-up="${id}" title="提高优先级" ${i === 0 ? 'disabled' : ''}>${icon('up', 'icon-sm')}</button>
            <button class="icon-btn icon-btn--sm" data-lx-down="${id}" title="降低优先级" ${i === ids.length - 1 ? 'disabled' : ''}>${icon('down', 'icon-sm')}</button>
            <button class="btn btn--outline btn--sm" data-lx-test="${id}" title="单独实测该源">实测</button>
            <label class="switch" style="margin-left:4px">
              <input type="checkbox" data-lx-sw="${id}" ${on ? 'checked' : ''} aria-label="启用${esc(m.name)}">
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>`;
    }).join('');

    const tEl = root.querySelector('#lxSummaryTitle');
    if (tEl) tEl.textContent = `共 18 个源，已启用 ${enabled.size} 个`;
  }

  async function testOne(id) {
    const m = metaMap[id];
    if (!m) return;
    const setOut = (cls, text) => {
      results.set(id, { ok: cls === 'is-ok', text });
      const el = root.querySelector(`[data-out="${id}"]`);
      if (el && el.isConnected) {
        el.style.display = '';
        el.className = `lx-test-out ${cls}`;
        el.textContent = text;
      }
    };
    setOut('is-running', '正在实测…');
    const t0 = performance.now();
    try {
      const probes = await getLxProbeTracks();
      const src = lxPickProbeSource(m);
      const res = await resolveByLx(id, probes[src], { quality: store.settings.quality });
      const okAudio = await quickAudioCheck(res.url, 7000);
      const ms = Math.round(performance.now() - t0);
      if (!okAudio) {
        setOut('is-fail', `✘ 返回的地址无法播放（${LX_VIA_LABEL[res.via] || res.via}，${ms} ms）`);
        return false;
      }
      setOut('is-ok', `✔ 可正常取链 · ${LX_VIA_LABEL[res.via] || res.via} · ${ms} ms`);
      return true;
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      setOut('is-fail', `✘ ${e?.message || '解析失败'}（${ms} ms）`);
      return false;
    }
  }

  root.querySelector('#swLxAll')?.addEventListener('change', (e) => {
    store.setSettings({ lxEnabled: e.target.checked });
  });

  root.querySelector('#btnLxResetOrder')?.addEventListener('click', () => {
    store.setSettings({ lxSourceOrder: DEFAULT_LX_SOURCES.slice() });
    drawList();
    toastSuccess('已恢复默认源优先级');
  });

  root.querySelector('#btnLxTestAll')?.addEventListener('click', async () => {
    if (testingAll) return;
    testingAll = true;
    const btn = root.querySelector('#btnLxTestAll');
    if (btn) { btn.disabled = true; btn.textContent = '实测中…'; }
    const ids = lxOrderedAll().filter((id) => enabledSet().has(id));
    const ordered = ids.length ? ids : lxOrderedAll();
    let okCount = 0;
    let done = 0;
    const desc = root.querySelector('#lxSummaryDesc');
    await pMap(ordered, async (id) => {
      const ok = await testOne(id);
      if (ok) okCount++;
      done++;
      if (desc) desc.textContent = `实测进度 ${done}/${ordered.length}，当前通过 ${okCount} 个…`;
    }, 2);
    if (desc) desc.textContent = `实测完成：${okCount} / ${ordered.length} 个源当前可用。个别未通过的源不影响整体使用，会自动跳过。`;
    if (btn) { btn.disabled = false; btn.textContent = '一键实测'; }
    testingAll = false;
  });

  root.querySelector('#lxList')?.addEventListener('click', async (e) => {
    const up = e.target.closest('[data-lx-up]');
    const down = e.target.closest('[data-lx-down]');
    if (up || down) {
      const id = (up || down).dataset.lxUp || (up || down).dataset.lxDown;
      const ids = lxOrderedAll();
      const i = ids.indexOf(id);
      const j = up ? i - 1 : i + 1;
      if (i < 0 || j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      store.setSettings({ lxSourceOrder: ids });
      drawList();
      return;
    }
    const btn = e.target.closest('[data-lx-test]');
    if (btn) {
      btn.disabled = true;
      await testOne(btn.dataset.lxTest);
      btn.disabled = false;
    }
  });

  root.querySelector('#lxList')?.addEventListener('change', (e) => {
    const sw = e.target.closest('[data-lx-sw]');
    if (!sw) return;
    const id = sw.dataset.lxSw;
    const s = new Set(store.settings.enabledLxSources || DEFAULT_LX_SOURCES);
    if (sw.checked) s.add(id); else s.delete(id);
    store.setSettings({ enabledLxSources: Array.from(s) });
    const row = root.querySelector(`[data-lx-row="${id}"]`);
    if (row) row.classList.toggle('is-off', !sw.checked);
    const tEl = root.querySelector('#lxSummaryTitle');
    if (tEl) tEl.textContent = `共 18 个源，已启用 ${s.size} 个`;
  });

  drawList();
}

/* ==========================================================================
   播放
   ========================================================================== */
async function renderPlayback(root) {
  const s = store.settings;

  root.innerHTML = `
    <div class="view">
      ${subHead('播放', '播放行为与音量')}
      <div class="settings-group">
        <div class="settings-group__head">播放</div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">自动播放下一首</div>
            <div class="setting-row__desc">当前曲目结束后继续播放队列</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swAutoNext" ${s.autoNext !== false ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">随机播放</div>
            <div class="setting-row__desc">打乱当前队列的播放顺序</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swShuffle" ${s.shuffle ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">音量</div>
            <div class="setting-row__desc keep-desc">${Math.round((s.volume ?? 0.8) * 100)}%</div>
          </div>
          <div class="setting-row__control" style="min-width:180px">
            <input class="slider" type="range" id="volSlider" min="0" max="100"
                   value="${Math.round((s.volume ?? 0.8) * 100)}">
          </div>
        </div>
      </div>
    </div>`;

  bindBack(root);

  root.querySelector('#swAutoNext')?.addEventListener('change', (e) => {
    store.setSettings({ autoNext: e.target.checked });
  });

  root.querySelector('#swShuffle')?.addEventListener('change', (e) => {
    store.setSettings({ shuffle: e.target.checked });
    document.getElementById('btnShuffle')?.classList.toggle('is-on', e.target.checked);
  });

  const vol = root.querySelector('#volSlider');
  vol?.style.setProperty('--val', `${Math.round((s.volume ?? 0.8) * 100)}%`);
  vol?.addEventListener('input', (e) => {
    const v = Number(e.target.value) / 100;
    store.setSettings({ volume: v, muted: v === 0 });
    const audio = document.getElementById('audio');
    if (audio) { audio.volume = v; audio.muted = v === 0; }
    const slider = document.getElementById('volume');
    if (slider) { slider.value = e.target.value; slider.style.setProperty('--val', `${e.target.value}%`); }
    e.target.style.setProperty('--val', `${e.target.value}%`);
    e.target.closest('.setting-row')?.querySelector('.setting-row__desc')
      ?.replaceChildren(`${e.target.value}%`);
  });
}

/* ==========================================================================
   数据
   ========================================================================== */

function aboutVersionLabel() {
  return isWindowsDesktop() ? 'v' + WINDOWS_VERSION_LABEL + ' 桌面预览版' : 'v2.1.1';
}

function winDesktopSettingsHTML() {
  return `
      <div class="settings-group">
        <div class="settings-group__head">桌面行为与目录</div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">关闭主窗口时</div>
            <div class="setting-row__desc">选择「最小化到托盘」后音乐会继续播放，点击托盘图标恢复窗口</div>
          </div>
          <div class="setting-row__control">
            <select class="input" id="winCloseBehavior" style="width:220px;height:40px">
              <option value="ask">每次询问</option>
              <option value="tray">最小化到托盘（继续播放）</option>
              <option value="exit">退出播放器（停止播放）</option>
            </select>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">音乐与下载目录</div>
            <div class="setting-row__desc keep-desc" id="winMusicDirText">加载中…</div>
          </div>
          <div class="setting-row__control" style="display:flex;gap:8px">
            <button class="btn btn--outline btn--sm" id="btnOpenMusicDir">打开</button>
            <button class="btn btn--outline btn--sm" id="btnPickMusicDir">更改…</button>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">配置与数据目录</div>
            <div class="setting-row__desc">状态保存在 state.json，账号凭证单独保存在 accounts.json；卸载不会删除你的音乐目录</div>
          </div>
          <div class="setting-row__control" style="display:flex;gap:8px">
            <button class="btn btn--outline btn--sm" id="btnOpenCfgDir">定位配置文件</button>
            <button class="btn btn--outline btn--sm" id="btnOpenDataDir">打开数据目录</button>
          </div>
        </div>
      </div>`;
}

async function initWindowsDataSettings(root) {
  const desk = window.bmfmDesktop;
  if (!desk) return;
  try {
    const prefs = await desk.getPreferences();
    const sel = root.querySelector('#winCloseBehavior');
    if (sel && prefs?.closeBehavior) sel.value = prefs.closeBehavior;
    sel?.addEventListener('change', async () => {
      await desk.setPreferences({ closeBehavior: sel.value });
      toastSuccess('关闭行为已保存');
    });
    const dirEl = root.querySelector('#winMusicDirText');
    if (dirEl && prefs?.musicDir) dirEl.textContent = prefs.musicDir;
    const caps = await desk.getCapabilities();
    const cfgEl = root.querySelector('#cfgPath');
    if (cfgEl && caps?.paths?.state) cfgEl.textContent = caps.paths.state;
  } catch (e) { console.warn(e); }

  root.querySelector('#btnPickMusicDir')?.addEventListener('click', async () => {
    const r = await desk.pickMusicDir();
    if (r?.ok && r.dir) {
      root.querySelector('#winMusicDirText')?.replaceChildren(r.dir);
      toastSuccess('音乐目录已更新（不会移动已有文件，卸载不会删除）');
    }
  });
  root.querySelector('#btnOpenMusicDir')?.addEventListener('click', () => desk.openFolder('music'));
  root.querySelector('#btnOpenCfgDir')?.addEventListener('click', () => desk.openFolder('config'));
  root.querySelector('#btnOpenDataDir')?.addEventListener('click', () => desk.openFolder('data'));
}

function winAboutUpdateHTML() {
  return `
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">Windows 更新检查</div>
            <div class="setting-row__desc" id="winUpdateHint">桌面预览版独立检查更新；下载与安装由你在浏览器中手动完成</div>
          </div>
          <div class="setting-row__control" style="display:flex;gap:8px">
            <button class="btn btn--outline btn--sm" id="btnWinCheckUpdate">检查更新</button>
            <button class="btn btn--text btn--sm" id="btnOpenWinReleases">Releases 页面</button>
          </div>
        </div>`;
}

async function initWindowsAbout(root) {
  const desk = window.bmfmDesktop;
  if (!desk) return;
  root.querySelector('#btnGitHub')?.addEventListener('click', (e) => {
    e.preventDefault();
    void desk.openExternalUrl('https://github.com/90dzdbm/BMFreeMusic');
  });
  try {
    const caps = await desk.getCapabilities();
    const el = root.querySelector('#cfgPath2');
    if (el && caps?.paths?.state) el.textContent = caps.paths.state;
  } catch { /* noop */ }
  root.querySelector('#btnOpenWinReleases')?.addEventListener('click', () => {
    void desk.openExternalUrl('https://github.com/90dzdbm/BMFreeMusic/releases');
  });
  root.querySelector('#btnWinCheckUpdate')?.addEventListener('click', async () => {
    const hint = root.querySelector('#winUpdateHint');
    if (hint) hint.textContent = '正在检查更新…';
    try {
      const r = await desk.checkUpdate();
      if (hint) hint.textContent = r?.ok
        ? (r.hasUpdate ? '发现新版本 ' + r.latest + '（当前 ' + r.current + '）' : '当前已是最新桌面版（' + r.current + '）')
        : ('检查失败：' + (r?.error || '网络异常'));
      openDialog({
        title: r?.hasUpdate ? '发现新版本 ' + r.latest : 'Windows 更新检查',
        bodyHTML: '<div style="font-size:13.5px;line-height:1.7"><p>当前版本：' + esc(r?.current || '') + '</p><p>最新版本：' + esc(r?.latest || '') + '</p><p style="margin-top:8px">' + esc(r?.notes || r?.error || '暂无更新说明') + '</p><p style="margin-top:8px;color:var(--on-surface-muted);font-size:12px">安装新版将直接覆盖旧版，你的歌单、喜欢与账号凭证均保留。</p></div>',
        actions: [
          { label: '关闭' },
          {
            label: '在浏览器打开下载页', primary: true,
            onClick: () => { void desk.openExternalUrl(r?.releaseUrl || 'https://github.com/90dzdbm/BMFreeMusic/releases'); },
          },
        ],
      });
    } catch (e) {
      if (hint) hint.textContent = '检查失败：' + e.message;
      toastError('检查更新失败：' + e.message);
    }
  });
}

async function renderData(root) {
  const s = store.settings;

  root.innerHTML = `
    <div class="view">
      ${subHead('数据', '备份、导入与清理')}
      <div class="settings-group">
        <div class="settings-group__head">备份</div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">导出全部数据</div>
            <div class="setting-row__desc">包含喜欢、歌单、设置与账号凭证（JSON）</div>
          </div>
          <div class="setting-row__control">
            <button class="btn btn--outline btn--sm" id="btnExport">${icon('download')} 导出</button>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">合并导入（推荐）</div>
            <div class="setting-row__desc">保留当前数据，合并备份里的歌单/喜欢/最近播放/设置，自动去重</div>
          </div>
          <div class="setting-row__control">
            <button class="btn btn--outline btn--sm" id="btnImport">${icon('upload')} 合并导入</button>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">完整恢复备份</div>
            <div class="setting-row__desc">用备份文件整体覆盖当前数据（执行前会列出具体变化）</div>
          </div>
          <div class="setting-row__control">
            <button class="btn btn--outline btn--sm" id="btnImportFull">${icon('upload')} 完整恢复</button>
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group__head">清理</div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">清空最近播放</div>
            <div class="setting-row__desc">只清记录，不影响喜欢与歌单</div>
          </div>
          <div class="setting-row__control">
            <button class="btn btn--text btn--sm" id="btnClearRecent">清空</button>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title" style="color:var(--error)">重置所有数据</div>
            <div class="setting-row__desc">恢复到首次打开的状态，操作不可撤销</div>
          </div>
          <div class="setting-row__control">
            <button class="btn btn--text btn--sm" id="btnReset" style="color:var(--error)">重置</button>
          </div>
        </div>
      </div>

      ${isWindowsDesktop() ? winDesktopSettingsHTML() : ''}

      <div class="settings-group">
        <div class="settings-group__head">配置文件</div>
        <div class="setting-row setting-row--stack">
          <div class="setting-row__text">
            <div class="setting-row__title">当前配置文件位置</div>
            <div class="setting-row__desc" id="cfgPath">${esc(window.BMFMAndroid?.configPath?.() || '本机内部存储')}</div>
          </div>
        </div>
      </div>
    </div>`;

  bindBack(root);

  root.querySelector('#btnExport')?.addEventListener('click', async () => {
    try {
      const name = `BMFreeMusic-backup-${new Date().toISOString().slice(0, 10)}.json`;
      if (isWindowsDesktop() && window.bmfmDesktop?.exportBackup) {
        const raw = sanitizeWindowsBackup(store.exportData()).data;
        const r = await window.bmfmDesktop.exportBackup(JSON.stringify(raw, null, 2), name);
        if (r === 'saved') toastSuccess('备份已保存到指定位置');
        return;
      }
      const res = download(name, JSON.stringify(store.exportData(), null, 2));
      toastSuccess(res?.path ? `备份已保存到 ${res.path}` : '备份已下载');
    } catch (e) {
      toastError(`导出失败：${e.message}`, { duration: 4500 });
    }
  });

  const pickBackupFile = (mode) => {
    if (isWindowsDesktop() && window.bmfmDesktop?.importBackup) {
      void (async () => {
        try {
          const r = await window.bmfmDesktop.importBackup();
          if (!r?.ok || !r.text) { if (r && !r.cancelled) toastError(r.error || '读取备份失败'); return; }
          handleBackupData(JSON.parse(r.text), (r.name || '').replace(/\.json$/i, ''), mode, root);
        } catch (e) { toastError('导入失败：' + e.message); }
      })();
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      let data;
      try {
        data = JSON.parse(await f.text());
      } catch {
        toastError('导入失败：这不是有效的 JSON 文件');
        return;
      }
      handleBackupData(data, f.name.replace(/\.json$/i, ''), mode, root);
    };
    input.click();
  };

  root.querySelector('#btnImport')?.addEventListener('click', () => pickBackupFile('merge'));
  root.querySelector('#btnImportFull')?.addEventListener('click', () => pickBackupFile('full'));
  if (isWindowsDesktop()) void initWindowsDataSettings(root);

  root.querySelector('#btnClearRecent')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: '清空最近播放？', desc: '只清除播放记录', okLabel: '清空', danger: true });
    if (ok) { store.clearRecent(); toastSuccess('已清空'); }
  });

  root.querySelector('#btnReset')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '重置所有数据？',
      desc: '喜欢、歌单、账号凭证、设置都会被清空，且不可恢复。建议先导出备份。',
      okLabel: '我确定，重置',
      danger: true,
    });
    if (!ok) return;
    store.resetAll();
    location.reload();
  });
}

/** 处理选中的备份文件：区分单歌单 / 无效格式 / 真备份，并在写入前列出变化 */
function handleBackupData(data, baseName, mode, root) {
  let cleanSkippedNote = '';
  if (isWindowsDesktop()) {
    const s = sanitizeWindowsBackup(data);
    data = s.data;
    const skippedSrc = (s.report?.skippedSources || []).length;
    if (skippedSrc) cleanSkippedNote = '（已按桌面能力剔除 ' + skippedSrc + ' 个未接入聚合音源设置）';
  }
  let info;
  try {
    info = store.inspectImport(data);
  } catch (e) {
    if (e.code === 'SINGLE_PLAYLIST') {
      openDialog({
        title: '这是一个单歌单文件',
        desc: '这份 JSON 是导出的单个歌单（name + tracks），不是全量备份，不能用备份恢复的方式导入。',
        bodyHTML: `<p style="font-size:14px;line-height:1.7">歌单「${esc(data.name)}」共 ${Array.isArray(data.tracks) ? data.tracks.length : 0} 首。你可以直接把它作为本地歌单导入（会自动去重），或前往歌单迁移页导入。</p>`,
        actions: [
          { label: '取消' },
          { label: '去歌单迁移页', onClick: () => { location.hash = '#/transfer'; } },
          {
            label: '直接导入为歌单',
            primary: true,
            onClick: () => {
              try {
                const pl = importPlaylistJsonData(data, baseName || '导入的歌单');
                toastSuccess(`已导入：新增 ${pl.__added} 首${pl.__skipped ? `、跳过重复 ${pl.__skipped} 首` : ''}到「${pl.name}」`);
              } catch (err) {
                toastError(`导入失败：${err.message}`);
              }
            },
          },
        ],
      });
      return;
    }
    toastError(`导入失败：${e.message}`, { duration: 4500 });
    openDialog({
      title: '无法识别的备份文件',
      desc: e.message || '文件内容不是 BM Free Music 的备份格式。',
      bodyHTML: '<p style="font-size:13px;color:var(--on-surface-muted)">请使用「导出全部数据」生成的 JSON 文件；如果是歌单链接或单曲列表，请使用歌单迁移功能。</p>',
      actions: [{ label: '知道了', primary: true }],
    });
    return;
  }

  const cur = store.state;
  const full = info.fullState;
  const fr = info.fieldReport || { valid: [], invalid: [], missing: [] };
  // 部分有效文件：明确列出格式损坏与未包含的字段，并优先推荐合并（合并按钮作为主按钮，完整恢复加醒目警告）
  const fieldWarn = (fr.invalid.length || fr.missing.length) ? `
    <div style="margin-bottom:10px;padding:10px 12px;border-radius:12px;background:var(--surface-2);font-size:12.5px;line-height:1.6;border:1px solid var(--outline-variant)">
      <strong>文件只有部分字段有效，建议优先使用「合并导入」保护现有数据。</strong>
      ${fr.invalid.length ? `<div style="color:var(--error);margin-top:4px">格式不正确（已忽略）：${fr.invalid.join('、')}</div>` : ''}
      ${fr.missing.length ? `<div style="color:var(--on-surface-muted);margin-top:2px">未包含（完整恢复会重置为默认值）：${fr.missing.join('、')}</div>` : ''}
    </div>` : '';
  const row = (label, a, b) => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--outline-variant)"><span>${label}</span><span>${a} → <strong>${b}</strong></span></div>`;
  const mergeBody = `
    <p style="margin-bottom:8px;font-size:14px">合并模式会保留现有数据，把备份里的新内容加进来（自动去重）：</p>
    ${row('歌单数量', cur.playlists.length, cur.playlists.length + info.counts.playlistsAdded)}
    ${row('喜欢曲目', cur.liked.length, cur.liked.length + info.counts.likedAdded)}
    ${row('最近播放', cur.recent.length, Math.min(100, cur.recent.length + info.counts.recentAdded))}
    <p style="margin-top:8px;font-size:12px;color:var(--on-surface-muted)">按歌单 ID 去重（同名不同 ID 的歌单都会保留）：跳过同 ID 歌单 ${info.counts.playlistsSkipped} 个、重复喜欢 ${info.counts.likedSkipped} 首；设置与账号会与备份合并。</p>`;

  const fs = info.fullSkipped || {};
  const skipNotes = [];
  if (fs.playlists) skipNotes.push(`重复或无效歌单 ${fs.playlists} 个`);
  if (fs.liked) skipNotes.push(`重复喜欢 ${fs.liked} 首`);
  if (fs.queueIndexAdjusted) skipNotes.push('队列播放索引已修正到有效范围');

  const fullBody = `
    <p style="margin-bottom:8px;font-size:14px;color:var(--error)"><strong>完整恢复会覆盖当前全部数据</strong>，当前多余的歌单/喜欢/记录将被删除：</p>
    ${row('歌单数量', cur.playlists.length, (full.playlists || []).length)}
    ${row('喜欢曲目', cur.liked.length, (full.liked || []).length)}
    ${row('最近播放', cur.recent.length, (full.recent || []).length)}
    ${row('队列曲目', cur.queue.length, (full.queue || []).length)}
    <p style="margin-top:8px;font-size:12px;color:var(--on-surface-muted)">以上数字已与实际恢复结果一致（按歌单 ID 去重、喜欢按曲目去重，队列索引已校验）${skipNotes.length ? `：${skipNotes.join('、')}` : ''}。设置、外观、账号凭证也会整体替换为备份文件中的值。恢复完成后播放器会暂停到恢复位置的曲目，按播放键再继续，不会自动出声。${cleanSkippedNote}</p>`;

  openDialog({
    title: mode === 'full' && !fr.invalid.length ? '确认完整恢复？' : '确认导入方式',
    desc: `文件歌单 ${Array.isArray(data.playlists) ? data.playlists.length : 0} 个、喜欢 ${Array.isArray(data.liked) ? data.liked.length : 0} 首`,
    bodyHTML: `<div style="max-width:460px">${fieldWarn}${mergeBody}<hr style="margin:12px 0;border:none;border-top:1px solid var(--outline-variant)">${fullBody}</div>`,
    actions: [
      { label: '取消' },
      {
        label: '完整恢复（覆盖）',
        onClick: async () => {
          let snapTaken = false;
          try {
            if (isWindowsDesktop() && window.bmfmDesktop?.createRollbackSnapshot) {
              await window.bmfmDesktop.createRollbackSnapshot('pre-full-restore');
              snapTaken = true;
            }
            store.importData(data, { merge: false });
            if (window.__BMFM_WINDOWS_STORE__?.flush) await window.__BMFM_WINDOWS_STORE__.flush();
            else if (window.bmfmDesktop?.flushState) await window.bmfmDesktop.flushState();
            toastSuccess('已按备份完整恢复数据');
            renderData(root);
          } catch (err) {
            if (snapTaken && window.bmfmDesktop?.rollbackImport) {
              try {
                const rb = await window.bmfmDesktop.rollbackImport();
                if (rb?.ok) { toast('已自动回滚到导入前状态'); setTimeout(() => location.reload(), 600); return; }
              } catch { /* noop */ }
            }
            toastError(`恢复失败：${err.message}`);
          }
        },
      },
      {
        label: '合并导入',
        primary: true,
        onClick: async () => {
          let snapTaken = false;
          try {
            if (isWindowsDesktop() && window.bmfmDesktop?.createRollbackSnapshot) {
              await window.bmfmDesktop.createRollbackSnapshot('pre-merge-import');
              snapTaken = true;
            }
            store.importData(data, { merge: true });
            if (window.__BMFM_WINDOWS_STORE__?.flush) await window.__BMFM_WINDOWS_STORE__.flush();
            else if (window.bmfmDesktop?.flushState) await window.bmfmDesktop.flushState();
            toastSuccess(`合并完成：新增歌单 ${info.counts.playlistsAdded} 个、喜欢 ${info.counts.likedAdded} 首`);
            renderData(root);
          } catch (err) {
            if (snapTaken && window.bmfmDesktop?.rollbackImport) {
              try {
                const rb = await window.bmfmDesktop.rollbackImport();
                if (rb?.ok) { toast('已自动回滚到导入前状态'); setTimeout(() => location.reload(), 600); return; }
              } catch { /* noop */ }
            }
            toastError(`导入失败：${err.message}`);
          }
        },
      },
    ],
  });
}

/* ==========================================================================
   关于
   ========================================================================== */
async function renderAbout(root) {
  root.innerHTML = `
    <div class="view">
      ${subHead('关于', '版本与项目信息')}
      <div class="settings-group">
        <div class="settings-group__head">应用</div>
        <div class="setting-row">
          <div class="about-card" style="border:none;padding:0;width:100%">
            <img src="./assets/icon-192.png" alt="" style="border-radius:14px;box-shadow:var(--shadow-1)">
            <div style="flex:1;min-width:0">
              <div style="font:var(--text-h3);margin-bottom:4px">BM Free Music <span style="color:var(--on-surface-muted);font-weight:400;font-size:13px">${aboutVersionLabel()}</span></div>
              <p style="color:var(--on-surface-muted);font-size:13px;line-height:1.7">
                多平台聚合音乐播放器 · Apple HIG 设计语言
              </p>
              <div style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                <span class="source-tag" id="proxyStatus">正在检测本地代理…</span>
                <button class="btn btn--text btn--sm" id="btnRecheckProxy">重新检测</button>
              </div>
            </div>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">开发者仓库</div>
            <div class="setting-row__desc">github.com/90dzdbm/BMFreeMusic</div>
          </div>
          <div class="setting-row__control">
            <a class="btn btn--outline btn--sm" id="btnGitHub"
               href="https://github.com/90dzdbm/BMFreeMusic" target="_blank" rel="noopener noreferrer">
              ${icon('github', 'icon-sm')} 在 GitHub 打开
            </a>
          </div>
        </div>

        <div class="setting-row setting-row--stack">
          <div class="setting-row__text">
            <div class="setting-row__title">配置文件位置</div>
            <div class="setting-row__desc">${isWindowsDesktop() ? '保存在系统用户数据目录：state.json 与 accounts.json 分开原子写入，并保留上一份良好备份 state.last-good.json' : '优先保存在「手机存储 / BMFreeMusic /」，放不下会自动换到其它统一路径'}</div>
          </div>
          <div class="setting-row__control">
            <span class="setting-row__desc" id="cfgPath2">${esc(window.BMFMAndroid?.configPath?.() || '本机内部存储')}</span>
          </div>
        </div>
        ${isWindowsDesktop() ? winAboutUpdateHTML() : ''}
      </div>
    </div>`;

  bindBack(root);
  if (isWindowsDesktop()) void initWindowsAbout(root);

  const statusEl = root.querySelector('#proxyStatus');
  const check = async () => {
    statusEl.textContent = '检测中…';
    statusEl.style.color = '';
    const ok = await pingProxy();
    statusEl.textContent = ok ? '本地代理运行正常' : '本地代理未连接';
    statusEl.style.color = ok ? 'var(--success)' : 'var(--error)';
  };
  check();
  root.querySelector('#btnRecheckProxy')?.addEventListener('click', check);
}
