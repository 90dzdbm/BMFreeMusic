import { isWindowsDesktop } from '../platform/detect.js';
import { playbackCapabilities } from '../platform/playback-capabilities.js';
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
import { precheckMode } from '../core/precheck-policy.js';
import { compareBackupList, makeBackupDocument, readBackupDocument } from '../core/storage/backup.js';
import { saveEngineHandoff } from '../platform/android-audio.js';
import { PLAYBACK_LAYOUTS, playbackLayout } from '../ui/player-appearance.js';
import { CURRENT_NAME, runUpdateCheck } from '../api/update.js';
import { clearLyricCache, lyricCacheLimit, lyricCacheUsage } from '../core/lyrics/cache.js';
import { LYRIC_CHOICES, LYRIC_VISIBILITY, lyricChoice } from '../core/lyrics/appearance.js';
import { webDavAvailable } from '../platform/webdav.js';
import { renderSyncSettings } from './sync-settings.js';
import { renderRemoteSettings } from './remote-settings.js';
import { renderRemoteControl } from './remote-control.js';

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
  if (page === 'sync') return renderSyncSettings(root);
  if (page === 'remote' && window.bmfmDesktop?.remoteStatus) return renderRemoteSettings(root, window.bmfmDesktop);
  if (page === 'remote' && window.BMFMAndroid?.remoteRequest) return renderRemoteControl(root);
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
        ${[...PAGES, ...(window.bmfmDesktop?.remoteStatus ? [{ key: 'remote', label: '局域网遥控', desc: '配对设备与管理连接', icon: 'sync' }] : window.BMFMAndroid?.remoteRequest ? [{ key: 'remote', label: '控制电脑', desc: '连接已配对的 Windows 播放器', icon: 'sync' }] : []), ...(webDavAvailable() ? [{ key: 'sync', label: 'WebDAV 同步', desc: '连接、预览与同步状态', icon: 'sync' }] : [])].map((p, i) => `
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
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">低内存模式</div>
            <div class="setting-row__desc">使用较小的封面，关闭模糊和动效</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swLowMemory" aria-label="低内存模式" ${s.lowMemoryMode === true ? 'checked' : ''}>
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
            <div class="setting-row__title">播放页布局</div>
          </div>
          <div class="setting-row__control">
            <select class="select" id="npLayout" aria-label="播放页布局">
              ${Object.entries(PLAYBACK_LAYOUTS).map(([value, label]) =>
                `<option value="${value}" ${playbackLayout(s.playerStyle) === value ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">动态播放背景</div>
            <div class="setting-row__desc">关闭流光背景的运动效果，保留静态色板。</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="npDynamicBackground" aria-label="动态播放背景" ${s.npDynamicBackground !== false ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">OLED 纯黑背景</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="npOled" aria-label="OLED 纯黑背景" ${s.npOled ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>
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

        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">歌词排版</div>
          </div>
          <div class="setting-row__control lyric-preferences">
            ${Object.entries(LYRIC_CHOICES).map(([name, [label, options]]) => `
              <label>${label}
                <select class="select" data-lyric-setting="${name}">
                  ${Object.entries(options).map(([value, title]) =>
                    `<option value="${value}" ${lyricChoice(s, name) === value ? 'selected' : ''}>${title}</option>`).join('')}
                </select>
              </label>`).join('')}
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text"><div class="setting-row__title">歌词内容</div></div>
          <div class="setting-row__control lyric-preferences">
            ${Object.entries(LYRIC_VISIBILITY).map(([name, label]) =>
              `<label><input type="checkbox" data-lyric-setting="${name}" ${s[name] !== false ? 'checked' : ''}> ${label}</label>`).join('')}
          </div>
        </div>
        ${isWindowsDesktop() ? '' : `
        <div class="setting-row">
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

        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">歌词颜色</div>
            <div class="setting-row__desc">桌面歌词文字颜色</div>
          </div>
          <div class="setting-row__control">
            <input type="color" id="deskColor" value="${esc(String(s.deskLyricsColor || '#ffffff'))}"
                   style="width:52px;height:34px;border:1px solid var(--outline);border-radius:8px;background:none;padding:2px">
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">歌词透明度</div>
            <div class="setting-row__desc keep-desc" id="deskAlphaDesc">${Math.round((Number(s.deskLyricsAlpha ?? 0.9)) * 100)}%</div>
          </div>
          <div class="setting-row__control" style="min-width:180px">
            <input class="slider" type="range" id="deskAlpha" min="10" max="100" step="5"
                   value="${Math.round((Number(s.deskLyricsAlpha ?? 0.9)) * 100)}">
          </div>
        </div>

        <div class="setting-row">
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
        `}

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
    toastSuccess(e.target.checked ? '已开启动效' : '已关闭动效');
  });

  root.querySelector('#swLowMemory')?.addEventListener('change', (e) =>
    store.setSettings({ lowMemoryMode: e.target.checked }));

  /* ---- 播放器样式 ---- */
  root.querySelector('#npLayout')?.addEventListener('change', (e) =>
    store.setSettings({ playerStyle: playbackLayout(e.target.value) }));
  root.querySelector('#npDynamicBackground')?.addEventListener('change', (e) =>
    store.setSettings({ npDynamicBackground: e.target.checked }));
  root.querySelector('#npOled')?.addEventListener('change', (e) =>
    store.setSettings({ npOled: e.target.checked }));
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

  /* ---- 桌面歌词：颜色 / 透明度 / 可拖动 ---- */
  root.querySelectorAll('[data-lyric-setting]').forEach((input) => {
    input.addEventListener('change', () => {
      const name = input.dataset.lyricSetting;
      store.setSettings({ [name]: input.type === 'checkbox' ? input.checked : input.value });
    });
  });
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
              ${Object.entries(SOURCES).filter(([k]) => k !== 'local').map(([k, v]) => `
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
                const extra = pref.filter((k) => base.indexOf(k) < 0 && SOURCES[k] && k !== 'local');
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
            <div class="setting-row__title">自动预检</div>
            <div class="setting-row__desc">智能模式在搜索时优先检查当前屏和下一屏。仅 Wi-Fi 模式需要系统确认网络类型。</div>
          </div>
          <div class="setting-row__control">
            <select class="select" id="swPrecheck" aria-label="自动预检模式">
              ${Object.entries({ off: '关闭', smart: '智能', wifi: '仅 Wi-Fi', all: '全部' }).map(([mode, label]) =>
                `<option value="${mode}" ${precheckMode(s) === mode ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">预检省流量</div>
            <div class="setting-row__desc">只在手动点击重检时发送探测请求。</div>
          </div>
          <div class="setting-row__control">
            <label class="switch"><input type="checkbox" id="swPrecheckSaveData" aria-label="预检省流量" ${s.precheckSaveData ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span></label>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">长搜索列表连续滚动</div>
            <div class="setting-row__desc">关闭后，长列表每页显示 50 条结果。</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swVirtualSearch" aria-label="长搜索列表连续滚动" ${s.virtualSearchResults !== false ? 'checked' : ''}>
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
    store.setSettings({ precheckMode: e.target.value, precheckEnabled: e.target.value !== 'off' });
  });
  root.querySelector('#swPrecheckSaveData')?.addEventListener('change', (e) =>
    store.setSettings({ precheckSaveData: e.target.checked }));
  root.querySelector('#swVirtualSearch')?.addEventListener('change', (e) =>
    store.setSettings({ virtualSearchResults: e.target.checked }));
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
  const capabilities = playbackCapabilities(s);

  root.innerHTML = `
    <div class="view">
      ${subHead('播放', '播放行为与音量')}
      <div class="settings-group">
        <div class="settings-group__head">播放</div>
        ${capabilities.nativeAudio ? `<div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">播放内核</div>
            <div class="setting-row__desc">保留队列、播放位置和切换前的播放状态。</div>
          </div>
          <div class="setting-row__control">
            <select id="audioEngine" aria-label="播放内核">
              <option value="native" ${s.androidPlaybackEngine !== 'web' ? 'selected' : ''}>Media3</option>
              <option value="web" ${s.androidPlaybackEngine === 'web' ? 'selected' : ''}>兼容内核</option>
            </select>
          </div>
        </div>` : ''}
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">曲间衔接</div>
            <div class="setting-row__desc">${capabilities.nativeQueue
              ? 'Media3 可预装连续的已授权本地曲目。衔接效果取决于音频格式和文件本身。'
              : '当前内核逐首加载。'}${capabilities.crossfade ? '' : ' 当前平台未提供交叉淡化。'}</div>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">播放倍速</div>
          </div>
          <div class="setting-row__control">
            <select id="playbackRate" aria-label="播放倍速">
              ${[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) =>
                `<option value="${rate}" ${Number(s.playbackRate ?? 1) === rate ? 'selected' : ''}>${rate}×</option>`).join('')}
            </select>
          </div>
        </div>
        ${capabilities.crossfade ? `<div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">曲间交叉淡化</div>
            <div class="setting-row__desc">顺序播放时，下一首就绪后与当前曲目交叠淡化。</div>
          </div>
          <div class="setting-row__control">
            <select class="select" id="crossfadeSeconds" aria-label="曲间交叉淡化">
              <option value="0" ${s.crossfadeSeconds !== 3 ? 'selected' : ''}>关闭</option>
              <option value="3" ${s.crossfadeSeconds === 3 ? 'selected' : ''}>3 秒</option>
            </select>
          </div>
        </div>` : ''}
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">音量均衡</div>
            <div class="setting-row__desc">曲目提供 ReplayGain 增益和峰值时调整音量。缺少数据时保持原音量。</div>
          </div>
          <div class="setting-row__control">
            <label class="switch">
              <input type="checkbox" id="swVolumeNormalization" aria-label="音量均衡" ${s.volumeNormalization === true ? 'checked' : ''}>
              <span class="switch__track"><span class="switch__thumb"></span></span>
            </label>
          </div>
        </div>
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

  root.querySelector('#audioEngine')?.addEventListener('change', async (event) => {
    const select = event.target;
    select.disabled = true;
    const handoff = { mode: select.value, entryId: player.activeEntryId,
      positionMs: player.audio.currentTime * 1000, playing: player.playbackIntent === 'play' };
    player.pause();
    const previous = s.androidPlaybackEngine || 'native';
    store.setSettings({ androidPlaybackEngine: select.value });
    if ((await store.flush()).status === 'saved') {
      if (handoff.entryId) saveEngineHandoff(handoff);
      window.BMFMAndroid.cancelNativeAudio();
      location.reload();
    } else {
      store.setSettings({ androidPlaybackEngine: previous });
      select.value = previous;
      select.disabled = false;
      toastError('无法保存播放内核设置');
    }
  });

  root.querySelector('#crossfadeSeconds')?.addEventListener('change', (event) => {
    store.setSettings({ crossfadeSeconds: Number(event.target.value) });
  });
  root.querySelector('#swVolumeNormalization')?.addEventListener('change', (event) => {
    store.setSettings({ volumeNormalization: event.target.checked });
    player.restoreVolume();
  });
  root.querySelector('#swAutoNext')?.addEventListener('change', (e) => {
    store.setSettings({ autoNext: e.target.checked });
  });
  root.querySelector('#playbackRate')?.addEventListener('change', (e) => player.setPlaybackRate(e.target.value));

  root.querySelector('#swShuffle')?.addEventListener('change', (e) => {
    store.setSettings({ shuffle: e.target.checked });
    document.getElementById('btnShuffle')?.classList.toggle('is-on', e.target.checked);
  });

  const vol = root.querySelector('#volSlider');
  vol?.style.setProperty('--val', `${Math.round((s.volume ?? 0.8) * 100)}%`);
  vol?.addEventListener('input', (e) => {
    const v = Number(e.target.value) / 100;
    player.setVolume(v);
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
async function renderData(root) {
  const desktop = window.bmfmDesktop;
  const coverCacheBridge = desktop || window.BMFMAndroid;
  const hasDownloadTemp = typeof coverCacheBridge?.downloadTempUsage === 'function';
  const hasCoverCache = typeof coverCacheBridge?.coverCacheUsage === 'function'
    && typeof coverCacheBridge?.clearCoverCache === 'function';
  root.innerHTML = `
    <div class="view">
      ${subHead('数据', '备份、导入与清理')}
      <div class="settings-group">
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">在线歌词缓存</div>
            <div class="setting-row__desc" id="lyricCacheUsage" role="status">正在统计…</div>
          </div>
          <button class="btn btn--outline btn--sm" id="clearLyricCache">清理</button>
        </div>
        ${hasCoverCache ? `
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">封面缓存</div>
            <div class="setting-row__desc" id="coverCacheUsage" role="status">正在统计…</div>
          </div>
          <button class="btn btn--outline btn--sm" id="clearCoverCache">清理</button>
        </div>` : ''}
        ${hasDownloadTemp ? `
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">下载临时文件</div>
            <div class="setting-row__desc" id="downloadTempUsage" role="status">正在统计…</div>
          </div>
          <button class="btn btn--outline btn--sm" id="clearDownloadTemp">清理</button>
        </div>` : ''}
      </div>
      <div class="settings-group">
        <div class="settings-group__head">备份</div>
        ${store.localBackups ? `
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">本机备份</div>
            <div class="setting-row__desc">查看每日备份和恢复保护快照，或立即创建备份。</div>
          </div>
          <div class="setting-row__control">
            <button class="btn btn--outline btn--sm" id="btnLocalBackups">管理备份</button>
          </div>
        </div>` : ''}
        ${store.libraryReadOnly ? '<div class="setting-row" role="alert">曲库当前为只读。请先导出数据，再检查存储空间或重启应用。</div>' : ''}
        <div class="setting-row" id="migrationCopiesRow" hidden>
          <div class="setting-row__text">
            <div class="setting-row__title">升级前的数据副本</div>
            <div class="setting-row__desc">比较升级前的旧副本与当前曲库，可单独导出。</div>
          </div>
          <div class="setting-row__control">
            <button class="btn btn--outline btn--sm" id="btnRecoveryCopies">查看差异</button>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <div class="setting-row__title">导出全部数据</div>
            <div class="setting-row__desc">导出喜欢、歌单和设置的 JSON 副本，不包含账号凭据。</div>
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

      <div class="settings-group">
        <div class="settings-group__head">配置文件</div>
        <div class="setting-row" id="saveStatusRow" hidden>
          <div class="setting-row__text">
            <div class="setting-row__title">数据保存</div>
            <div class="setting-row__desc" id="saveStatus" role="status"></div>
          </div>
          <div class="setting-row__control">
            <button type="button" class="btn btn--outline btn--sm" id="retrySave">重试保存</button>
          </div>
        </div>
        <div class="setting-row setting-row--stack">
          <div class="setting-row__text">
            <div class="setting-row__title">当前配置文件位置</div>
            <div class="setting-row__desc" id="cfgPath">${esc(window.BMFMAndroid?.configPath?.() || '本机内部存储')}</div>
          </div>
        </div>
      </div>
    </div>`;

  bindBack(root);

  const statusRow = root.querySelector('#saveStatusRow');
  const status = root.querySelector('#saveStatus');
  const retry = root.querySelector('#retrySave');
  const showSaveStatus = (result) => {
    if (!statusRow || !status || !result) return;
    statusRow.hidden = false;
    status.textContent = result.status === 'saved' ? '已保存'
      : result.status === 'degraded' ? '数据暂存在本机备用存储。可以重试或导出备份。'
        : '保存未完成。数据仍在当前会话，可以重试或导出备份。';
    retry.hidden = result.status === 'saved';
  };
  if (store.dirty) showSaveStatus(store.saveStatus);
  const stopSaveStatus = store.on('save-status', showSaveStatus);
  retry?.addEventListener('click', async () => {
    retry.disabled = true;
    await store.retrySave();
    retry.disabled = false;
  });

  const cacheUsage = root.querySelector('#lyricCacheUsage');
  const cacheButton = root.querySelector('#clearLyricCache');
  const refreshCacheUsage = async () => {
    try {
      const bytes = await lyricCacheUsage();
      const mib = (size) => (size / (1024 * 1024)).toFixed(2);
      cacheUsage.textContent = bytes == null ? '当前仅使用内存缓存' : `${mib(bytes)} / ${mib(lyricCacheLimit)} MiB`;
    } catch { cacheUsage.textContent = '无法读取缓存用量'; }
  };
  void refreshCacheUsage();
  cacheButton.addEventListener('click', async () => {
    cacheButton.disabled = true;
    try { await clearLyricCache(); await refreshCacheUsage(); }
    catch { cacheUsage.textContent = '清理失败，请重试'; }
    finally { cacheButton.disabled = false; }
  });
  if (hasCoverCache) {
    const usage = root.querySelector('#coverCacheUsage');
    const clear = root.querySelector('#clearCoverCache');
    const displayUsage = (result) => {
      const mib = 1024 * 1024;
      const { bytes, limit } = typeof result === 'number' ? { bytes: result, limit: 64 * mib } : result;
      if (bytes < 0) throw new Error('Cover cache operation failed');
      usage.textContent = `${(bytes / mib).toFixed(2)} / ${limit / mib} MiB`;
    };
    clear.disabled = true;
    void Promise.resolve().then(() => coverCacheBridge.coverCacheUsage()).then(displayUsage)
      .catch(() => { usage.textContent = '无法读取缓存用量'; })
      .finally(() => { clear.disabled = false; });
    clear.addEventListener('click', async () => {
      clear.disabled = true;
      try { displayUsage(await coverCacheBridge.clearCoverCache()); }
      catch { usage.textContent = '清理失败，请重试'; }
      finally { clear.disabled = false; }
    });
  }
  if (hasDownloadTemp) {
    const usage = root.querySelector('#downloadTempUsage');
    const clear = root.querySelector('#clearDownloadTemp');
    const displayUsage = (result) => {
      const { bytes, limit } = typeof result === 'number'
        ? { bytes: result, limit: coverCacheBridge.downloadTempLimit?.() }
        : result;
      if (bytes < 0) throw new Error('Download temporary file operation failed');
      const mib = 1024 * 1024;
      const available = (bytes / mib).toFixed(2);
      usage.textContent = limit ? `可清理 ${available} MiB，单个文件上限 ${limit / mib} MiB` : `可清理 ${available} MiB`;
    };
    clear.disabled = true;
    void Promise.resolve().then(() => coverCacheBridge.downloadTempUsage()).then(displayUsage)
      .catch(() => { usage.textContent = '无法读取临时文件用量'; })
      .finally(() => { clear.disabled = false; });
    clear.addEventListener('click', async () => {
      clear.disabled = true;
      try { displayUsage(await coverCacheBridge.clearDownloadTemp()); }
      catch { usage.textContent = '清理失败，请重试'; }
      finally { clear.disabled = false; }
    });
  }
  const migrationRow = root.querySelector('#migrationCopiesRow');
  void store.recoveryCopies().then((copies) => {
    if (!copies.length) return;
    migrationRow.hidden = false;
    migrationRow.querySelector('button').addEventListener('click', () => showMigrationCopies(copies));
  }).catch((error) => console.warn('[settings] 无法读取旧曲库副本', error));
  root.querySelector('#btnLocalBackups')?.addEventListener('click', () => showLocalBackups(root));

  root.querySelector('#btnExport')?.addEventListener('click', () => {
    try {
      const res = download(`BMFreeMusic-backup-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(makeBackupDocument(store.exportData()), null, 2));
      toastSuccess(res?.path ? `备份已保存到 ${res.path}` : '备份已下载');
    } catch (e) {
      toastError(`导出失败：${e.message}`, { duration: 4500 });
    }
  });

  const pickBackupFile = (mode) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      let data;
      try {
        const raw = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsText(f);
        });
        data = JSON.parse(raw);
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
    const result = await store.resetAll();
    if (result.status === 'saved') location.reload();
  });
  return stopSaveStatus;
}

async function showLocalBackups(root) {
  const repository = store.localBackups;
  if (!repository) return;
  try {
    const backups = await repository.listBackups();
    const labels = { daily: '每日', restore: '恢复前', manual: '手动' };
    const dialog = openDialog({
      title: '本机备份',
      bodyHTML: backups.length ? backups.map((backup, i) => `<div class="setting-row">
        <div class="setting-row__text">
          <div class="setting-row__title">${esc(labels[backup.kind] || '备份')} · ${esc(new Date(backup.createdAt).toLocaleString())}</div>
          <div class="setting-row__desc">${esc(backup.version || '格式 1')} · ${Math.ceil(backup.size / 1024)} KB</div>
        </div>
        <button class="btn btn--text btn--sm" data-export-backup="${i}">导出</button>
        <button class="btn btn--outline btn--sm" data-use-backup="${i}">恢复</button>
      </div>`).join('') : '<p>还没有本机备份。</p>',
      actions: [
        { label: '关闭' },
        { label: '立即备份', primary: true, onClick: async () => {
          try {
            if ((await store.flush()).status !== 'saved') throw new Error('当前数据尚未成功保存。');
            await repository.createBackup('manual');
            toastSuccess('备份已保存');
            void showLocalBackups(root);
          } catch (error) { toastError(error.message); return false; }
        } },
      ],
    });
    for (const [selector, action] of [
      ['data-export-backup', (document, backup) => download(`BMFreeMusic-${backup.createdAt}.json`, JSON.stringify(document))],
      ['data-use-backup', (document) => { dialog.close(); handleBackupData(document, '本机备份', 'full', root); }],
    ]) {
      dialog.el.querySelectorAll(`[${selector}]`).forEach((button) => {
        button.addEventListener('click', async () => {
          const backup = backups[Number(button.getAttribute(selector))];
          try { action(await repository.readBackup(backup.id), backup); }
          catch (error) { toastError(error.message); }
        });
      });
    }
  } catch (error) { toastError(error.message); }
}

function showMigrationCopies(copies) {
  const labels = {
    'shared-root': '共享存储', documents: '文档目录', 'app-external': '应用外部目录',
    'app-private': '应用私有目录', preferences: '旧配置', webview: 'WebView 缓存',
    'state.json': 'Windows 旧主库', 'state.last-good.json': 'Windows 旧恢复副本',
  };
  const current = store.state;
  const lists = { playlists: '歌单', liked: '收藏', queue: '队列', recent: '历史' };
  const bodyHTML = copies.map((copy, i) => {
    const at = Number(copy.savedAt);
    const state = copy.state;
    const totals = Object.entries(lists).map(([key, label]) => {
      const old = Array.isArray(state[key]) ? state[key].length : 0;
      const difference = compareBackupList(state[key], current[key]);
      const details = difference.reordered ? '，顺序不同'
        : difference.added || difference.missing ? `，新增 ${difference.added}，缺少 ${difference.missing}` : '';
      return `${label} ${old} → ${current[key]?.length || 0}${details}`;
    }).join(' · ');
    const selected = state.queueIndex >= 0 ? state.queueIndex + 1 : '无';
    return `<div class="setting-row">
      <div class="setting-row__text">
        <div class="setting-row__title">${esc(labels[copy.id] || '旧副本')} · ${esc(at ? new Date(at).toLocaleString() : '时间未知')}</div>
        <div class="setting-row__desc">${esc(totals)} · 原队列位置 ${esc(selected)}</div>
      </div>
      <button class="btn btn--outline btn--sm" data-copy-index="${i}">导出</button>
    </div>`;
  }).join('');
  openDialog({
    title: '升级前旧副本与当前曲库',
    desc: '每项左侧是副本数量，右侧是当前数量。导出的保护副本已移除凭据。',
    bodyHTML,
    actions: [{ label: '关闭', primary: true }],
    onMount(dialog) {
      dialog.querySelectorAll('[data-copy-index]').forEach((button) => {
        button.addEventListener('click', () => {
          const copy = copies[Number(button.dataset.copyIndex)];
          if (!copy) return;
          try {
            download(`BMFreeMusic-before-migration-${Number(button.dataset.copyIndex) + 1}.json`, JSON.stringify(copy.state));
            toastSuccess('已导出保护副本');
          } catch (error) { toastError(error.message); }
        });
      });
    },
  });
}

/** 处理选中的备份文件：区分单歌单 / 无效格式 / 真备份，并在写入前列出变化 */
function handleBackupData(data, baseName, mode, root) {
  let info;
  const document = data;
  try {
    data = readBackupDocument(data);
    info = store.inspectImport(data);
    if (document !== data && !Object.prototype.hasOwnProperty.call(data, 'accounts')) {
      info.fullState.accounts = structuredClone(store.state.accounts);
    }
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
    <p style="margin-top:8px;font-size:12px;color:var(--on-surface-muted)">恢复后的数量已计入重复项与队列索引修正${skipNotes.length ? `：${skipNotes.join('、')}` : ''}。${document !== data ? '保留本机登录状态。' : '设置、外观和账号会按旧备份恢复。'}</p>`;

  let committing = false;
  const apply = async (merge) => {
    if (committing) return false;
    committing = true;
    try {
      const result = await store.commitImportPreview(info, { merge });
      if (result.status === 'changed') {
        toast('曲库刚有变化，请核对更新后的预览。');
        setTimeout(() => handleBackupData(document, baseName, mode, root), 0);
        return;
      }
      if (result.status !== 'saved') throw new Error('写入未完成，当前曲库仍保留。');
      if (!merge) {
        player.reset();
        void player.restorePausedLocalQueue();
      }
      toastSuccess(merge ? `已合并 ${info.counts.playlistsAdded} 个歌单、${info.counts.likedAdded} 首收藏` : '已完整恢复备份');
    } catch (error) {
      toastError(error.message);
      return false;
    } finally {
      committing = false;
    }
  };

  openDialog({
    title: mode === 'full' ? '确认完整恢复？' : '确认导入方式',
    desc: `文件歌单 ${Array.isArray(data.playlists) ? data.playlists.length : 0} 个、喜欢 ${Array.isArray(data.liked) ? data.liked.length : 0} 首`,
    bodyHTML: `<div style="max-width:460px">${mergeBody}<hr style="margin:12px 0;border:none;border-top:1px solid var(--outline-variant)">${fullBody}</div>`,
    actions: [
      { label: '取消' },
      {
        label: '完整恢复（覆盖）',
        onClick: () => apply(false),
      },
      {
        label: '合并导入',
        primary: true,
        onClick: () => apply(true),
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
              <div style="font:var(--text-h3);margin-bottom:4px">BM Free Music <span style="color:var(--on-surface-muted);font-weight:400;font-size:13px">v${CURRENT_NAME}</span></div>
              <p style="color:var(--on-surface-muted);font-size:13px;line-height:1.7">
                多平台聚合音乐播放器 · Apple HIG 设计语言
              </p>
              <div style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                <span class="source-tag" id="proxyStatus">正在检测本地代理…</span>
                <button class="btn btn--text btn--sm" id="btnRecheckProxy">重新检测</button>
                <button class="btn btn--outline btn--sm" id="btnCheckUpdate">检查更新</button>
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
            <div class="setting-row__desc">优先保存在「手机存储 / BMFreeMusic /」，放不下会自动换到其它统一路径</div>
          </div>
          <div class="setting-row__control">
            <span class="setting-row__desc" id="cfgPath2">${esc(window.BMFMAndroid?.configPath?.() || '本机内部存储')}</span>
          </div>
        </div>
      </div>
    </div>`;

  bindBack(root);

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
  root.querySelector('#btnCheckUpdate')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await runUpdateCheck(); }
    finally { button.disabled = false; }
  });
}
