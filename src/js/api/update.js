/**
 * api/update.js — 启动检查更新
 *
 * 流程：
 *   1. 先从 Gitee 仓库读取 latest.json（走本地 /api/raw 代理绕过 CORS，境内直连快）
 *   2. Gitee 不可用再依次尝试 GitHub 公共加速代理、镜像与直连
 *   3. 比对 versionCode，有新版就弹窗
 *   4. 用户确认后下载 APK 并拉起安装器
 *   5. 下载结束即释放连接，不再占用代理
 */

import { store } from '../core/store.js';
import { toast, toastError } from '../ui/toast.js';
import { openDialog, closeDialog } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { taskbar } from '../ui/taskbar.js';
import { proxyFetch } from './gateway.js';
import { isWindowsDesktop } from '../platform/detect.js';
import { updateProgress } from '../ui/update-progress.js';

const REPO = '90dzdbm/BMFreeMusic';
const BRANCH = 'main';
const RAW_URL = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/latest.json`;
const FALLBACK_URL = `https://github.com/${REPO}/raw/${BRANCH}/latest.json`;
const GITEE_REPO = 'zixiaolu66/BMFreeMusic';
const GITEE_REPO_URL = `https://gitee.com/${GITEE_REPO}`;
const GITEE_RAW_URLS = [
  `https://gitee.com/${GITEE_REPO}/raw/main/latest.json`,
  `https://gitee.com/${GITEE_REPO}/raw/master/latest.json`,
];

/**
 * 公共 GitHub 加速代理（前缀型：代理根地址 + raw 路径）。
 * 2026-12-26 本机实测 latest.json：
 *   ghproxy.net       → 200 JSON（1.1s，原生带 ACAO:*）
 *   githubproxy.cc    → 200 JSON（0.7s，无 ACAO，需走 /api/raw 代理取）
 *   gh-proxy.com      → 根路径 200 但取文件较慢，放最后兜底
 * 已剔除失效域名：ghfast.top / hub.gitmirror.com / gh.akams.cn / ghproxy.cc（DNS 不存在）、
 * gh.llkk.cc（拒绝连接）、ghproxy.cn（返回 HTML 网页而非文件）、
 * 以及 bgithub.xyz / gitclone.com / raw.gitmirror.com 镜像（不可达）。
 */
const PROXIES = [
  'https://ghproxy.net/',
  'https://githubproxy.cc/',
  'https://gh-proxy.com/',
];

const CURRENT_CODE = 231;
const CURRENT_NAME = '2.1.1';
const CURRENT_WINDOWS_NAME = '0.1.0-preview.3';

export function compareWindowsVersion(a, b) {
  const split = (v) => { const [core, pre = ''] = String(v || '').replace(/^v/i, '').split('-'); return { core: core.split('.').map(Number), pre }; };
  const x = split(a), y = split(b);
  for (let i = 0; i < Math.max(x.core.length, y.core.length); i++) {
    if ((x.core[i] || 0) !== (y.core[i] || 0)) return (x.core[i] || 0) > (y.core[i] || 0) ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre > y.pre ? 1 : -1;
}

async function fetchGiteeWindowsLatest(manifest) {
  const info = manifest.windows || manifest.desktop;
  const version = String(info?.version || '').replace(/^v/i, '');
  if (!info || !/^\d+\.\d+\.\d+(?:-preview\.\d+)?$/.test(version)) throw new Error('更新清单缺少 Windows 版本信息');
  return { info, version };
}

/* ------------------------------------------------------------------ */

async function fetchJSON(url, timeout = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 取远程 JSON：优先走同源 /api/raw 服务端转发（绕过浏览器 CORS 限制，
 * 很多加速代理只在根路径有 CORS、对文件响应不带 Access-Control-Allow-Origin）；
 * 若应用部署在没有 /api/raw 的纯静态服务器上，再退回浏览器直连 fetch。
 */
async function fetchJsonAny(url, timeout = 6000) {
  try {
    const r = await proxyFetch(url, { timeout });
    if (r && r.status >= 200 && r.status < 300) {
      try {
        const data = JSON.parse(r.text);
        if (data && data.version) return data;
      } catch { /* 上游可能返回 HTML 广告页，继续尝试 */ }
    }
  } catch { /* /api/raw 不可用时走直连 */ }
  return fetchJSON(url, timeout);
}

/**
 * 从 Gitee 取 latest.json。
 * Gitee raw 响应没有 Access-Control-Allow-Origin，浏览器直接 fetch 会被 CORS 拦掉，
 * 因此优先走同源 /api/raw 代理（桌面 server/index.js 与安卓 LocalServer 都支持）。
 */
async function fetchGiteeLatest(onStep) {
  if (onStep) onStep('正在从 Gitee 检查更新…');
  for (const url of GITEE_RAW_URLS) {
    try {
      const r = await proxyFetch(url, { timeout: 8000 });
      if (r && r.status >= 200 && r.status < 300) {
        try {
          const data = JSON.parse(r.text);
          if (data && data.version) return { data, base: '', via: 'gitee' };
        } catch { /* 非 JSON 时继续尝试直连 */ }
      }
    } catch { /* 继续尝试直连 */ }
    try {
      const data = await fetchJSON(url, 5000);
      if (data && data.version) return { data, base: '', via: 'gitee' };
    } catch { /* 换下一个分支 */ }
  }
  return null;
}

/** 先 Gitee，再逐个尝试 GitHub 代理/镜像，返回 { data, base, via } */
async function fetchLatest(onStep) {
  const g = await fetchGiteeLatest(onStep);
  if (g) return g;

  for (const p of PROXIES) {
    try {
      if (onStep) onStep(`正在连接加速代理 ${p.replace('https://', '').replace(/\/$/, '')}`);
      const data = await fetchJsonAny(p + RAW_URL, 6500);
      if (data && data.version) { await fetchGiteeWindowsLatest(data); return { data, base: p, via: 'proxy' }; }
    } catch { /* 换下一个代理 */ }
  }
  try {
    if (onStep) onStep('尝试直连 GitHub raw');
    const data = await fetchJsonAny(RAW_URL, 7000);
    if (data && data.version) { await fetchGiteeWindowsLatest(data); return { data, base: '', via: 'direct' }; }
  } catch { /* 继续 */ }
  try {
    if (onStep) onStep('尝试备用地址');
    const data = await fetchJsonAny(FALLBACK_URL, 7000);
    if (data && data.version) { await fetchGiteeWindowsLatest(data); return { data, base: '', via: 'gh' }; }
  } catch { /* 全挂 */ }
  return null;
}

function cmpVersion(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

/**
 * GitHub 连不上：告诉用户开加速器，并给出手动下载入口。
 * 境内直连 GitHub 经常失败，这是最常见的情况，要说清楚。
 */
function showGithubUnreachable() {
  const repoUrl = `https://github.com/${REPO}/releases`;
  openDialog({
    title: '暂时无法检查更新',
    width: 460,
    bodyHTML: `
      <div class="update-dialog">
        <div class="update-dialog__notes">
          <p>Gitee 与 GitHub 更新源当前都没能连通，请稍后重试或手动下载安装：</p>
        </div>
        <div class="update-dialog__row">
          <a class="btn btn--outline btn--sm" href="${GITEE_REPO_URL}" target="_blank" rel="noreferrer">打开 Gitee 仓库</a>
          <a class="btn btn--outline btn--sm" href="${repoUrl}" target="_blank" rel="noreferrer">打开 Releases 页面</a>
        </div>
      </div>`,
    actions: [{ label: '知道了' }],
  });
}

/* ------------------------------------------------------------------ */

export async function checkUpdate({ silent = true, onStep, windows = false } = {}) {
  let hit;
  try {
    hit = await fetchLatest(onStep);
  } catch {
    hit = null;
  }

  if (!hit) {
    if (!silent) toast('检查更新失败，请稍后再试');
    else showGithubUnreachable();
    return null;
  }

  const { data, base } = hit;
  if (windows) {
    const manifest = data.windows || data.desktop;
    const latest = String(manifest?.version || manifest?.versionName || '').replace(/^v/i, '');
    if (!manifest || !/^\d+\.\d+\.\d+(?:-preview\.\d+)?$/.test(latest)) {
      if (!silent) toastError('更新清单中没有 Windows 版本信息，请稍后重试');
      return { ok: false, error: '更新清单缺少 Windows 版本信息' };
    }
    const newer = compareWindowsVersion(latest, manifest.current || CURRENT_WINDOWS_NAME) > 0;
    if (!newer) {
      if (!silent) toast(`当前已是最新 Windows 版本 ${manifest.current || CURRENT_WINDOWS_NAME}`);
      return { ok: true, hasUpdate: false, latest, current: manifest.current || CURRENT_WINDOWS_NAME };
    }
    const downloadUrl = String(manifest.downloadUrl || `https://github.com/${REPO}/releases/download/${manifest.tag || 'v' + CURRENT_NAME}` + `/BMFreeMusic-${latest}-win-x64-setup.exe`);
    if (!/^https:\/\/github\.com\/90dzdbm\/BMFreeMusic\/releases\/download\//.test(downloadUrl)) {
      if (!silent) toastError('Windows 更新下载地址无效');
      return { ok: false, error: 'Windows 更新下载地址无效' };
    }
    openDialog({
      title: '发现 Windows 新版本 ' + latest,
      width: 520,
      bodyHTML: `<div class="update-dialog"><div class="update-dialog__row"><span class="update-dialog__badge">v${escapeHtml(latest)}</span><span class="update-dialog__meta">当前 ${escapeHtml(manifest.current || CURRENT_WINDOWS_NAME)}</span></div><div class="update-dialog__notes">${manifest.notes ? `<p>${escapeHtml(manifest.notes)}</p>` : ''}</div><p>下载后运行安装程序即可覆盖升级，歌单和账号数据保留。</p></div>`,
      actions: [
        { label: '以后再说', variant: 'text', onClick: () => closeDialog() },
        { label: '下载 Windows 安装包', variant: 'filled', onClick: () => { closeDialog(); window.open(downloadUrl, '_blank', 'noopener'); } },
      ],
    });
    return { ok: true, hasUpdate: true, latest, current: manifest.current || CURRENT_WINDOWS_NAME, downloadUrl, releaseUrl: manifest.releaseUrl || '' };
  }
  const remoteCode = Number(data.versionCode || 0);
  const remoteName = String(data.version || '0');

  const newer = remoteCode
    ? remoteCode > CURRENT_CODE
    : cmpVersion(remoteName, CURRENT_NAME) > 0;

  if (!newer) {
    if (!silent) toast(`已是最新版本 v${CURRENT_NAME}`);
    return null;
  }

  showUpdateDialog(data, base, hit.via);
  return data;
}

function showUpdateDialog(data, base, via) {
  const notes = String(data.notes || '').trim();
  const sizeMB = data.size ? (data.size / 1048576).toFixed(1) + ' MB' : '';

  const body = `
    <div class="update-dialog">
      <div class="update-dialog__row">
        <span class="update-dialog__badge">v${escapeHtml(data.version)}</span>
        <span class="update-dialog__meta">当前 v${CURRENT_NAME}${sizeMB ? ' · ' + sizeMB : ''}</span>
      </div>
      ${notes ? `<div class="update-dialog__notes">${notes.split('\n').map(l => `<p>${escapeHtml(l)}</p>`).join('')}</div>` : ''}
    </div>`;

  openDialog({
    title: '发现新版本',
    bodyHTML: body,
    width: 480,
    actions: [
      { label: '以后再说', variant: 'text', onClick: () => closeDialog() },
      {
        label: '立即更新',
        variant: 'filled',
        onClick: () => {
          closeDialog();
          startDownload(data, base, via);
        },
      },
    ],
  });
}

/* ------------------------------------------------------------------ */

function startDownload(data, base, via) {
  let url = String((via === 'gitee' && data.giteeApk ? data.giteeApk : data.apk) || '').trim();
  if (!url) {
    toastError('更新地址缺失');
    return;
  }
  // 走同一个代理，避免直连 GitHub Releases 超时
  if (base && via !== 'gitee' && !/^https?:\/\/gh/.test(url)) url = base + url;

  const filename = `BMFreeMusic-${data.version}.apk`;

  if (window.BMFMAndroid?.updateApk) {
    toast('开始下载更新…');
    window.__bmfmUpdateTask = taskbar.push('正在下载更新', { percent: 0, message: filename });
    window.BMFMAndroid.updateApk(url, filename);
    return;
  }

  // 网页环境：交给浏览器
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.target = '_blank';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

/* ------------------------------------------------------------------ */

/** 启动时调用：有缓存就不重复请求（12 小时内一次） */
export function initUpdateCheck() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const desktop = isWindowsDesktop();
  const last = store.settings.lastUpdateCheck || 0;
  if (Date.now() - last < 12 * 3600 * 1000) return;
  setTimeout(async () => {
    const t = desktop ? updateProgress('检查 Windows 更新', `正在检查 Windows 版本 ${CURRENT_WINDOWS_NAME}…`) : taskbar.push('正在检查更新', { indeterminate: true });
    try {
      if (desktop) {
        const r = await window.bmfmDesktop?.checkUpdate();
        if (!r?.ok) {
          const message = r?.error || '请检查网络连接后重试';
          t?.step(message);
          t?.finish(false, message);
          return;
        }
        store.setSettings({ lastUpdateCheck: Date.now() });
        t?.finish(true, r.hasUpdate ? `发现新版本 ${r.latest}（当前 ${r.current}）` : `当前已是最新版本 ${r.current}`);
        if (r.hasUpdate) {
          openDialog({ title: '发现 Windows 新版本 ' + r.latest, width: 520, bodyHTML: `<div class="update-dialog"><div class="update-dialog__row"><span class="update-dialog__badge">v${escapeHtml(r.latest)}</span><span class="update-dialog__meta">当前 ${escapeHtml(r.current)}</span></div><p style="margin-top:12px">${escapeHtml(r.notes || 'Windows 桌面版更新')}</p></div>`, actions: [{ label: '以后再说', variant: 'text', onClick: () => closeDialog() }, { label: '打开下载页', variant: 'filled', onClick: () => { closeDialog(); void window.bmfmDesktop?.openExternalUrl?.(r.releaseUrl); } }] });
        }
        return;
      }
      const r = await checkUpdate({ silent: true, onStep: (message) => t.setMessage(message) });
      if (r && r.ok === false) {
        t.fail(r.error || '检查更新失败');
        return;
      }
      if (r) {
        store.setSettings({ lastUpdateCheck: Date.now() });
        t.done('检查到新版本');
      } else {
        t.done('已是最新版本');
      }
    } catch {
      if (desktop) t?.finish(false, '检查更新失败，请检查网络连接后重试');
      else t?.fail('检查更新失败');
    }
  }, 2600);
}
