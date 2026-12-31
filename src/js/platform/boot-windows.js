/**
 * boot-windows.js — Windows 桌面唯一入口（由 scripts/stage.mjs 替换 index.html 的 app.js 标签注入）
 * 顺序硬性约束：
 *   1. 先从主进程读取状态快照到内存，并剔除未接入的聚合站；
 *   2. 安装同步 store 桥（Store 构造函数同步 load 无需改成 Promise）；
 *   3. 动态 import 一次 app.js（保证整页只执行一次 app.js）；
 *   4. 启动桌面集成（托盘指令、窗口恢复定位当前句、拖放、右键、双击、侧键、下载与文件核对）。
 *
 * 失败即白屏是不允许的：任何一步抛错都渲染成可读的错误页，并回报主进程弹原生提示框。
 */
import { buildInitialDesktopState, createDesktopStoreBridge } from './windows.js';
import { readLocalState } from '../core/storage/legacy.js';
import { useCheckpointRepository } from '../core/storage/checkpoint.js';

function describeError(err) {
  if (!err) return '未知错误';
  if (typeof err === 'string') return err;
  const name = err.name || 'Error';
  const msg = err.message || String(err);
  const where = err.stack ? String(err.stack).split('\n').slice(0, 4).join('\n') : '';
  return `${name}: ${msg}${where ? '\n' + where : ''}`;
}

/** 把启动失败画在页面上（对话框弹出前用户先看到发生了什么） */
function renderBootFailure(text) {
  try {
    const box = document.createElement('div');
    box.setAttribute('role', 'alert');
    box.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:2147483647', 'display:flex',
      'align-items:center', 'justify-content:center', 'padding:32px',
      'background:#f8fafd', 'color:#1f1f1f',
      'font:14px/1.6 "Google Sans","Roboto","Microsoft YaHei",system-ui,sans-serif',
    ].join(';');
    const card = document.createElement('div');
    card.style.cssText = 'max-width:640px;width:100%;background:#fff;border-radius:16px;padding:28px 32px;box-shadow:0 1px 2px rgba(0,0,0,.08),0 8px 24px rgba(0,0,0,.12)';
    const title = document.createElement('div');
    title.textContent = 'BM Free Music 没能启动界面';
    title.style.cssText = 'font-size:20px;font-weight:600;margin-bottom:10px';
    const desc = document.createElement('div');
    desc.textContent = '可以关掉这个窗口重新打开；如果反复出现，请把下面这段信息反馈给开发者。';
    desc.style.cssText = 'color:#444746;margin-bottom:16px';
    const pre = document.createElement('pre');
    pre.textContent = text;
    pre.style.cssText = 'white-space:pre-wrap;word-break:break-word;max-height:320px;overflow:auto;background:#f1f4f9;border-radius:12px;padding:14px 16px;font:12.5px/1.55 "Cascadia Mono",Consolas,monospace;margin:0';
    card.append(title, desc, pre);
    box.append(card);
    document.body.appendChild(box);
  } catch { /* 连错误页都画不出来时，只靠原生提示框 */ }
}

async function reportBootFailure(err) {
  const text = describeError(err);
  console.error('[boot-windows] 启动失败', err);
  window.bmfmStartup?.fail('DESKTOP_BOOT_FAILURE', false);
  renderBootFailure(text);
  try {
    await window.bmfmDesktop?.reportBootFailure?.(text);
  } catch { /* 主进程已退出时忽略 */ }
}

async function bootDesktop() {
  // 先标平台，让平台判定在后续任何同步代码里都已生效
  document.documentElement.dataset.platform = 'windows';
  const desk = window.bmfmDesktop;
  if (!desk || typeof desk.loadState !== 'function') {
    throw new Error('桌面桥未就绪（window.bmfmDesktop 缺失），请通过 BM Free Music 桌面应用启动。');
  }

  window.bmfmStartup?.mark('bridge', 'Windows 桥接已连接');
  window.bmfmStartup?.mark('storage', '读取本地数据');
  const snap = await desk.loadState();
  if (snap && snap.recoveredFrom) {
    try { sessionStorage.setItem('bmfm:recovered', String(snap.recoveredFrom)); } catch { /* noop */ }
  }

  const legacy = !snap?.state && !snap?.revision ? readLocalState() : null;
  const initialState = buildInitialDesktopState(legacy ? { ...snap, state: legacy } : snap);

  const bridge = createDesktopStoreBridge(desk, snap, initialState);
  window.__BMFM_WINDOWS_STORE__ = bridge;
  if (legacy && !bridge.readOnly) {
    bridge.save(initialState);
    if (!(await bridge.flush()).ok) throw new Error('旧数据尚未成功写入桌面存储');
  }
  if (!bridge.readOnly && typeof desk.readCheckpoint === 'function') {
    try { await useCheckpointRepository(desk); }
    catch { console.warn('[boot-windows] 无法打开播放进度存储'); }
  }

  // 只动态导入一次 app.js（模块缓存亦保证只执行一次）
  await import('../app.js');
  if (!window.__bmfmWindowsUiStarted) {
    window.__bmfmWindowsUiStarted = true;
    const { initWindowsUi } = await import('./windows-ui.js');
    await initWindowsUi();
  }
}

// 顶层必须兜住：随机错误绝不能变成一片空白
bootDesktop().catch((err) => { void reportBootFailure(err); });
