/**
 * views/search.js — 搜索页
 * 特点：一行一首歌（合并同名同歌手跨平台版本）；行内直接显示并可点击各平台来源 + 洛雪音源角标；
 *       可播放性默认全自动预检（无需手动点按钮），失败曲目自动在组内换源并复用预检地址实现即点即播。
 */

import { store, SOURCES } from '../core/store.js';
import { isWindowsDesktop, WIN_UNSUPPORTED_SOURCE_KEYS } from '../platform/detect.js';
import { searchAll } from '../api/sources.js';
import { trackRowHTML, registerList, coverOf, skeletonTracks, emptyState, openMenu } from '../ui/components.js';
import { esc, pMap, fmtDuration } from '../core/util.js';
import { isReducedMotion } from '../core/progressloop.js';
import { groupResults } from '../core/ranking.js';
import { player } from '../core/player.js';
import { icon } from '../ui/icons.js';
import { toast } from '../ui/toast.js';
import { precheckTrack, autoSwapFailedTrack } from '../core/precheck.js';
import { backfillCovers } from '../core/coverfill.js';
import { failInfo, isHideable } from '../core/playfail.js';
import { LX_SOURCES, getEnabledLxIds } from '../api/lx.js';

/** 18 个洛雪源在行内角标里的短名 */
const LX_SHORT = {
  xinghai: '星海', jiexiang: '杰翔', xinglan: '星澜', yuningxi: '玉宁熙', huibq: 'Huibq',
  doubao: '豆包', qdy: '全豆要', qingliang: '轻量', suyin: '溯音', huanyin: '幻音', flower: '野花',
  grass: '野草', fish: 'fish', hyw: 'HYW', changqing: '长青', helloworld: 'HW', feichangdao: '非常刀', juhe: '聚合API',
};

function lxShort(lx) {
  return LX_SHORT[lx.id] || String(lx.name || lx.id).replace(/音乐源|聚合音源|音源/g, '').slice(0, 4);
}

export function render(root, params) {
  const q = (params.q || '').trim();

  if (!q) {
    renderEmpty(root);
    return null;
  }

  const settings = store.settings;
  const enabled = settings.enabledSources || [];

  root.innerHTML = `
    <div class="view">
      <div class="view-head">
        <div class="view-head__text">
          <h1>搜索「${esc(q)}」</h1>
          <p id="searchMeta">搜索中…</p>
        </div>
        <div class="view-head__actions">
          <div class="src-fold" id="sourceFilterFold">
            <button type="button" class="chip src-fold__toggle" id="sourceFilterToggle" aria-expanded="false" aria-controls="sourceFilter">
              ${icon('filter', 'icon-sm')}
              <span id="sourceFilterSummary">已选 ${enabled.length} 个音源</span>
              <span class="src-fold__caret" aria-hidden="true">▾</span>
            </button>
            <div class="chip-row src-fold__panel" id="sourceFilter" hidden>
              ${Object.entries(SOURCES).filter(([k]) => k !== 'local' && !(isWindowsDesktop() && WIN_UNSUPPORTED_SOURCE_KEYS.includes(k))).map(([k, v]) => `
                <button class="chip ${enabled.includes(k) ? 'is-active' : ''}" data-filter="${k}">
                  ${esc(v.short)}
                </button>`).join('')}
              <button class="chip chip--lx ${settings.searchShowLx !== false ? 'is-active' : ''}" data-lx-toggle="1"
                      title="显示/隐藏每首歌的洛雪音源角标（点击洛雪角标可直接用洛雪源解析播放）">
                洛雪
              </button>
            </div>
          </div>
        </div>
      </div>
      <div class="search-toolbar">
        <button class="chip ${store.settings.hideUnplayable ? 'is-active' : ''}" id="chipHideFail"
                title="把预检或实际播放失败、标记为无法播放的歌曲隐藏起来（原数据仍保留）">
          ${icon('filter', 'icon-sm')}隐藏无法播放<span class="chip__count" id="hideFailCount"></span>
        </button>
        <span class="precheck-auto" id="precheckAuto">
          <span class="precheck-auto__dot"></span>
          <span id="precheckText">自动预检待开始</span>
        </span>
        <button class="btn btn--text btn--sm" id="btnReprecheck" title="立即重新自动检测当前全部搜索结果">重检</button>
        <span class="search-toolbar__hint" id="precheckHint">自动预检结果与歌单：无需手动点击，失败的会自动换源或标记</span>
      </div>
      <div id="resultBody" class="tracklist">${skeletonTracks(10)}</div>
    </div>`;

  const body = root.querySelector('#resultBody');
  const meta = root.querySelector('#searchMeta');
  const precheckAuto = root.querySelector('#precheckAuto');
  const precheckText = root.querySelector('#precheckText');
  const btnReprecheck = root.querySelector('#btnReprecheck');
  const precheckHint = root.querySelector('#precheckHint');
  const chipHideFail = root.querySelector('#chipHideFail');
  const hideFailCount = root.querySelector('#hideFailCount');
  const lxToggleBtn = root.querySelector('[data-lx-toggle]');
  const foldBox = root.querySelector('#sourceFilterFold');
  const foldToggle = root.querySelector('#sourceFilterToggle');
  const foldPanel = root.querySelector('#sourceFilter');
  const foldSummary = root.querySelector('#sourceFilterSummary');

  let activeSources = new Set(enabled.filter((k) => k !== 'lx'));
  let showLx = settings.searchShowLx !== false;
  let allResults = [];
  let groups = [];
  let baseMeta = '';
  let precheckInfo = '';
  let prechecking = false;
  let canceled = false;
  let precheckRunId = 0;
  let precheckTimer = null;
  let swappedCount = 0;
  const swappedPrimary = new Map(); // group.key -> 换源后选中的 track，避免慢速源合并重算 groups 时被重置
  const checkedGroups = new Set(); // 存 group.key，慢速结果合并后 group 对象重建也不丢失已检状态

  // 按 group.key 复用行 DOM：结果合并、预检刷新、换源只局部更新变化的行
  const rowsByGroup = new Map();
  const sharedList = []; // 复用同一个 listId，数组内容原地更新，避免旧行 data-list 失效
  const listId = registerList(sharedList);
  let paintRaf = 0;
  let paintTimer = null;
  let staggeredDone = false;
  const enterTimers = new Set();
  let io = null;
  let lastScrollAt = 0;
  let scrollTimer = null;
  let mainScroller = null;
  let lastAnchor = null; // 用户主动滚动时记住的「首个可见行」锚点，滚停后据此对齐而不乱跳

  const isScrolling = () => Date.now() - lastScrollAt < 180;

  function captureAnchor() {
    if (!mainScroller || typeof body?.querySelectorAll !== 'function' || !body.querySelectorAll('.track')) return null;
    const mainRect = mainScroller.getBoundingClientRect?.();
    if (!mainRect) return null;
    const rows = body.querySelectorAll('.track');
    for (const row of rows) {
      if (!row?.dataset?.gkey || row.classList?.contains('is-filtered-out')) continue;
      const r = row.getBoundingClientRect?.();
      if (!r) continue;
      if (r.bottom > mainRect.top + 70) {
        return { key: row.dataset.gkey, offset: r.top - mainRect.top };
      }
    }
    return null;
  }

  function restoreAnchor(anchor) {
    if (!anchor || !mainScroller || !body?.querySelectorAll) return;
    const el = rowsByGroup.get(anchor.key);
    if (!el || el.classList?.contains('is-filtered-out')) return;
    const mainRect = mainScroller.getBoundingClientRect?.();
    const r = el.getBoundingClientRect?.();
    if (!mainRect || !r) return;
    const delta = (r.top - mainRect.top) - anchor.offset;
    if (Math.abs(delta) > 1) {
      mainScroller.scrollTop = Math.max(0, mainScroller.scrollTop + delta);
    }
  }

  const onMainScroll = () => {
    lastScrollAt = Date.now();
    // 用户正在滚动时记住首个可见行；滚动开始后第一次变化前优先记录当前锚点
    if (!lastAnchor) lastAnchor = captureAnchor();
    body?.classList?.add('is-scrolling');
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      lastScrollAt = 0;
      body?.classList?.remove('is-scrolling');
      lastAnchor = null;
    }, 200);
  };

  mainScroller = typeof document !== 'undefined' ? document.getElementById?.('main') : null;
  if (mainScroller?.addEventListener) mainScroller.addEventListener('scroll', onMainScroll, { passive: true });

  function syncFilterSummary() {
    if (!foldSummary) return;
    const n = activeSources.size;
    foldSummary.textContent = `已选 ${n} 个音源`;
    const names = Array.from(activeSources).map((k) => SOURCES[k]?.name || k).join('、');
    foldToggle?.setAttribute?.('title', `当前搜索音源：${names}（点击展开/收起挑选）`);
  }

  function setFoldOpen(open) {
    if (!foldPanel || !foldToggle) return;
    foldPanel.hidden = !open;
    foldToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    foldToggle.classList.toggle('is-active', open);
    foldBox?.classList.toggle('is-open', open);
  }

  const onDocFoldClick = (e) => {
    if (!foldBox || !foldPanel || foldPanel.hidden) return;
    if (e.target && typeof foldBox.contains === 'function' && !foldBox.contains(e.target)) setFoldOpen(false);
  };
  const onFoldKeydown = (e) => { if (e.key === 'Escape') setFoldOpen(false); };

  foldToggle?.addEventListener('click', (e) => {
    e.stopPropagation?.();
    setFoldOpen(!!foldPanel?.hidden);
  });
  document.addEventListener('click', onDocFoldClick);
  document.addEventListener('keydown', onFoldKeydown);
  syncFilterSummary();

  store.addSearchHistory(q);

  let loadToken = 0;

  function currentFailedCount() {
    let n = 0;
    for (const g of groups) if (isHideable(g.primary)) n++;
    return n;
  }

  function prefRank(source) {
    const pref = store.settings.prefSources || [];
    const i = pref.indexOf(source);
    return i >= 0 ? i : pref.length + 5;
  }

  function orderVariants(list) {
    return [...list].sort((a, b) => prefRank(a.source) - prefRank(b.source));
  }

  function refreshMeta() {
    if (canceled) return;
    const failedN = currentFailedCount();
    const hide = !!store.settings.hideUnplayable;
    if (hideFailCount) hideFailCount.textContent = failedN ? String(failedN) : '';
    chipHideFail?.classList.toggle('is-active', hide);
    if (meta) meta.textContent = (baseMeta || meta.textContent)
      + (precheckInfo ? ` · ${precheckInfo}` : '')
      + (hide && failedN ? ` · 已隐藏 ${failedN} 首` : '');
  }

  function updatePrecheckStatus(text, running = prechecking) {
    if (canceled) return;
    precheckAuto?.classList.toggle('is-running', !!running);
    if (precheckText && text !== undefined) precheckText.textContent = text;
  }

  /** 行内来源格 HTML（洛雪折叠成一颗「洛雪音源」按钮） */
  function cellsForGroup(g, enabledLxList) {
    const platChips = orderVariants(g.tracks).map((t) => `
        <button type="button" class="src-chip ${g.primary.key === t.key ? 'is-primary-src' : ''}" data-pick-src="${esc(t.key)}" data-src="${esc(t.source)}"
                title="${esc(SOURCES[t.source]?.name || t.source)}${g.primary.key === t.key ? '（当前默认）' : ''}">${esc(SOURCES[t.source]?.short || t.source)}</button>`).join('');
    if (!enabledLxList.length) return platChips;
    return `${platChips}<span class="src-sep"></span><button type="button" class="src-chip src-chip--lx" data-src="lx" data-lx-open="1"
                title="洛雪音源（${enabledLxList.length} 条链路）：点开选一条洛雪源解析播放">洛雪音源<span class="src-chip__count">${enabledLxList.length}</span></button>`;
  }

  function enabledLxListNow() {
    return (showLx ? getEnabledLxIds(store.settings) : [])
      .map((id) => LX_SOURCES.find((s) => s.id === id))
      .filter(Boolean);
  }

  function sourceCellsHTML() {
    const enabledLxList = enabledLxListNow();
    return groups.map((g) => cellsForGroup(g, enabledLxList));
  }

  function cellsSig(g) {
    return `${g.tracks.map((t) => t.key).join(',')}|${g.primary.key}|${showLx ? '1' : '0'}|${getEnabledLxIds(store.settings).length}`;
  }

  function buildRowHTML(g, i) {
    const rowHtml = trackRowHTML(g.primary, {
      index: i,
      listId,
      liked: store.isLiked(g.primary),
      showAlbum: false,
      showSource: false,
    });
    return rowHtml
      .replace(`data-index="${i}"`, `data-index="${i}" data-gkey="${esc(g.key)}"`)
      .replace('<div class="track__album">—</div>', `<div class="track__album track__sources">${cellsForGroup(g, enabledLxListNow())}</div>`);
  }

  function failBadgeHTML(t) {
    const fail = failInfo(t);
    if (!fail) return '';
    return `<span class="track__warn" title="${esc(fail.reason)}">${icon('error', 'icon-xs')}${String(fail.reason || '').startsWith('预检') ? '预检未通过' : '无法播放'}</span>`;
  }

  function syncRowElement(el, g, i, animateRow = false) {
    if (!el || !el.querySelector) return;
    const p = g.primary;
    const fail = failInfo(p);
    el.dataset.index = String(i);
    el.dataset.key = p.key;
    el.dataset.gkey = g.key;
    el.dataset.list = listId;
    el.style?.setProperty?.('--i', String(Math.min(i, 12)));
    el.classList.toggle('is-unplayable', !!fail);
    el.classList.toggle('is-filtered-out', !!store.settings.hideUnplayable && isHideable(p));

    const idxEl = el.querySelector('.track__index');
    if (idxEl && !el.classList.contains('is-current') && !el.querySelector('.eq')) {
      const num = String(i + 1).padStart(2, '0');
      if (idxEl.textContent !== num) idxEl.textContent = num;
    }
    const nameEl = el.querySelector('.track__name');
    if (nameEl && nameEl.textContent !== p.name) nameEl.textContent = p.name || '';
    const artistEl = el.querySelector('.track__artist');
    if (artistEl && artistEl.textContent !== (p.artist || '')) artistEl.textContent = p.artist || '';
    const durEl = el.querySelector('.track__dur');
    const durTxt = p.duration ? fmtDuration(p.duration) : '--:--';
    if (durEl && durEl.textContent !== durTxt) durEl.textContent = durTxt;

    // 封面：地址没变绝不重设 src，缓存图片不重新淡入
    const img = el.querySelector('.track__cover');
    if (img) {
      const targetSrc = coverOf(p);
      if (img.getAttribute('src') !== targetSrc) {
        img.classList.remove('is-broken');
        delete img.dataset.phDone;
        img.src = targetSrc;
      }
    }

    // 失败标记只局部增删
    const warnEl = el.querySelector('.track__warn');
    if (fail && !warnEl) {
      const titleEl = el.querySelector('.track__title');
      if (titleEl) titleEl.insertAdjacentHTML('beforeend', failBadgeHTML(p));
    } else if (!fail && warnEl) {
      warnEl.remove();
    } else if (fail && warnEl) {
      const txt = String(fail.reason || '').startsWith('预检') ? '预检未通过' : '无法播放';
      warnEl.title = fail.reason || '';
      if (!warnEl.textContent.includes(txt)) warnEl.innerHTML = icon('error', 'icon-xs') + txt;
    }

    // 喜欢按钮只在状态变化时更新
    const liked = store.isLiked(p);
    if (el.dataset.liked !== String(liked)) {
      const likeBtn = el.querySelector('[data-act="like"]');
      if (likeBtn) {
        likeBtn.innerHTML = icon(liked ? 'heart_filled' : 'heart', 'icon-sm');
        likeBtn.style.color = liked ? 'var(--google-red-500)' : '';
        likeBtn.title = liked ? '取消喜欢' : '喜欢';
      }
      el.dataset.liked = String(liked);
    }

    const cell = el.querySelector('.track__sources');
    if (cell) {
      const sig = cellsSig(g);
      if (cell.dataset.sig !== sig) {
        cell.innerHTML = cellsForGroup(g, enabledLxListNow());
        cell.dataset.sig = sig;
      }
    }

    if (animateRow) {
      el.classList.add('row-enter');
      el.style.animationDelay = `${Math.min(i * 14, 98)}ms`;
      const tm = setTimeout(() => {
        enterTimers.delete(tm);
        el.classList?.remove('row-enter');
        if (el.style) el.style.animationDelay = '';
      }, 600);
      enterTimers.add(tm);
    }
  }

  function schedulePaint() {
    if (canceled || paintRaf || paintTimer) return;
    const flush = () => {
      paintRaf = 0;
      if (paintTimer) { clearTimeout(paintTimer); paintTimer = null; }
      paintNow();
    };
    if (typeof requestAnimationFrame === 'function') paintRaf = requestAnimationFrame(flush);
    else paintTimer = setTimeout(flush, 16);
  }

  function renderRows() {
    const primaries = groups.map((g) => g.primary);
    sharedList.splice(0, sharedList.length, ...primaries);

    const head = `
      <div class="tracklist__head">
        <span style="text-align:center">#</span>
        <span>标题</span>
        <span>音源 / 洛雪源（点击即播）</span>
        <span style="text-align:right">时长</span>
        <span></span>
      </div>`;

    const canDomReuse = typeof document !== 'undefined'
      && typeof document.createElement === 'function'
      && typeof body?.insertBefore === 'function'
      && typeof body?.querySelector === 'function';

    // 极简测试桩或首帧 skeleton：走一次整段 HTML；此后同一分组键的行 DOM 全部复用
    if (!canDomReuse || (!rowsByGroup.size && (body.dataset?.skeleton !== '0'))) {
      body.innerHTML = head + groups.map((g, i) => buildRowHTML(g, i)).join('');
      if (body.dataset) body.dataset.skeleton = '0';
      if (!canDomReuse) return;
      rowsByGroup.clear();
      body.querySelectorAll('.track[data-gkey]').forEach((el) => {
        rowsByGroup.set(el.dataset.gkey, el);
      });
      staggerNewRows();
      return;
    }

    const anchor = (isScrolling() && lastAnchor) ? lastAnchor : captureAnchor();
    const wanted = new Set(groups.map((g) => g.key));
    const keepAnims = !staggeredDone;

    // 清除 skeleton / empty 等非数据行元素
    for (const node of Array.from(body.children || [])) {
      if (node.classList?.contains('track') && node.dataset?.gkey) continue;
      if (node.classList?.contains('tracklist__head')) continue;
      node.remove?.();
    }
    if (!body.querySelector('.tracklist__head')) body.insertAdjacentHTML('afterbegin', head);

    let staggerIdx = 0;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      let el = rowsByGroup.get(g.key);
      const isNew = !el;
      if (isNew) {
        const tmp = document.createElement('div');
        tmp.innerHTML = buildRowHTML(g, i);
        el = tmp.firstElementChild;
        rowsByGroup.set(g.key, el);
      }
      // 只在「初次进入页面、该行第一次出现时」给前 8 行加错峰，后续补货/预检刷新绝不重播
      const doStagger = keepAnims && i < 8 && (isNew || !el.dataset.entered) && !isReducedMotion();
      el.dataset.entered = '1';
      syncRowElement(el, g, i, doStagger);
      if (isNew || doStagger) staggerIdx++;
    }
    if (staggerIdx) staggeredDone = true;

    // 按目标顺序做最少的 insertBefore 移动
    let cursor = body.querySelector('.tracklist__head')?.nextElementSibling || body.firstChild;
    for (let i = 0; i < groups.length; i++) {
      const el = rowsByGroup.get(groups[i].key);
      if (!el) continue;
      if (el === cursor) {
        cursor = cursor.nextElementSibling;
      } else {
        body.insertBefore(el, cursor);
      }
    }

    for (const [key, el] of rowsByGroup) {
      if (!wanted.has(key)) {
        el.remove?.();
        rowsByGroup.delete(key);
      }
    }

    // 封面补齐回调绑定到新行
    for (const g of groups) {
      for (const t of g.tracks) {
        if (backfilledCovers.get(t.key)) applyCoverToGroup(g, backfilledCovers.get(t.key));
      }
    }

    if (io) for (const el of rowsByGroup.values()) io.observe(el);
    restoreAnchor(anchor);
  }

  function staggerNewRows() {
    if (staggeredDone) return;
    const list = groups.slice(0, 8);
    list.forEach((g, i) => {
      if (isReducedMotion()) return;
      const el = rowsByGroup.get(g.key);
      if (el) {
        el.classList.add('row-enter');
        el.style.animationDelay = `${Math.min(i * 14, 98)}ms`;
        const tm = setTimeout(() => {
          enterTimers.delete(tm);
          el.classList?.remove('row-enter');
          if (el.style) el.style.animationDelay = '';
        }, 600);
        enterTimers.add(tm);
      }
      el && (el.dataset.entered = '1');
    });
    staggeredDone = true;
  }

  const backfilledCovers = new Map();

  function applyCoverToGroup(g, cover) {
    const el = rowsByGroup.get(g.key);
    if (!el) return;
    const img = el.querySelector?.('.track__cover');
    if (img && cover && !img.src?.includes(cover)) {
      img.classList.remove('is-broken');
      delete img.dataset.phDone;
      // 仅在当前还是占位图或原封面缺失时写入，避免覆盖真实封面
      if (!pHasRealCover(g.primary)) img.src = coverOf({ ...g.primary, cover });
    }
  }

  function pHasRealCover(t) {
    return !!(t?.cover && /^https?:/i.test(t.cover));
  }

  function paintNow() {
    if (canceled) return;
    if (!allResults.length) {
      for (const [, el] of rowsByGroup) el.remove?.();
      rowsByGroup.clear();
      body.innerHTML = `<div class="tracklist">${emptyState({ iconName: 'search', title: '没有找到相关歌曲', desc: '换个关键词试试' })}</div>`;
      if (body.dataset) body.dataset.skeleton = '0';
      baseMeta = '0 条结果';
      precheckInfo = '';
      refreshMeta();
      updateChips({});
      return;
    }
    const grouped = {};
    allResults.forEach((t) => { (grouped[t.source] ||= []).push(t); });
    groups = groupResults(allResults, store.settings.prefSources || [], q);
    for (const g of groups) {
      const prev = swappedPrimary.get(g.key);
      if (prev) g.primary = g.tracks.find((t) => t.key === prev.key) || { ...prev, cover: g.cover || prev.cover };
    }
    const variants = groups.filter((g) => g.variant).length;
    const summary = Object.entries(grouped)
      .map(([s, arr]) => `${SOURCES[s]?.short || s} ${arr.length}`)
      .join(' · ');
    baseMeta = variants
      ? `${groups.length} 首歌（${variants} 个其他版本）— ${summary}`
      : `${groups.length} 首歌 — ${summary}`;
    refreshMeta();

    renderRows();
    updateChips(grouped);
  }

  function paint() {
    if (paintRaf || paintTimer) return; // 同帧合并多次 paint
    if (typeof requestAnimationFrame === 'function') {
      schedulePaint();
    } else {
      // 非浏览器环境（测试桩）同步刷新，行为确定性最好
      paintNow();
    }
  }

  function renderSourceCells() {
    if (rowsByGroup.size) {
      const htmls = sourceCellsHTML();
      groups.forEach((g, i) => {
        const el = rowsByGroup.get(g.key);
        const cell = el?.querySelector?.('.track__sources');
        if (cell) { cell.innerHTML = htmls[i] || ''; cell.dataset.sig = cellsSig(g); }
      });
      return;
    }
    if (typeof body.querySelectorAll !== 'function') return;
    const cells = body.querySelectorAll('.track .track__sources');
    const htmls = sourceCellsHTML();
    cells.forEach((cell, i) => { if (htmls[i] !== undefined) cell.innerHTML = htmls[i]; });
  }

  /** 渐进式搜索：网易云 + QQ 先出结果，其余音源后补 */
  async function load() {
    const token = ++loadToken;
    const sources = Array.from(activeSources).filter((s) => s !== 'lx');
    const limit = store.settings.searchLimit || settings.searchLimit || 30;

    allResults = [];
    groups = [];
    backfilledCovers.clear();
    precheckInfo = '';
    checkedGroups.clear();
    swappedPrimary.clear();
    swappedCount = 0;
    precheckRunId++;
    if (precheckTimer) { clearTimeout(precheckTimer); precheckTimer = null; }
    prechecking = false;
    updatePrecheckStatus(store.settings.precheckEnabled === false ? '自动预检已关闭（可在设置开启）' : '自动预检：等待首批结果…', false);
    if (body) {
      body.innerHTML = skeletonTracks(6);
      if (body.dataset) body.dataset.skeleton = '1';
    }
    if (meta) meta.textContent = '搜索中…';

    const FAST = ['netease', 'qq'];
    const fastList = sources.filter((x) => FAST.includes(x));
    const slowList = sources.filter((x) => !FAST.includes(x));

    const apply = (partial) => {
      if (token !== loadToken || canceled) return;
      const seen = new Set(allResults.map((t) => t.key));
      const extra = (partial || []).filter((t) => t && t.key && !seen.has(t.key));
      allResults = allResults.concat(extra);
      paint();
      // 首批结果一出来就立刻开始自动预检，不等慢速平台
      schedulePrecheck(300);
    };

    const jobs = [];
    if (fastList.length) {
      jobs.push(
        searchAll(q, { sources: fastList, limit })
          .then((list) => apply(list))
          .catch(() => {}),
      );
    }
    if (slowList.length) {
      jobs.push(
        searchAll(q, { sources: slowList, limit })
          .then((list) => apply(list))
          .catch(() => {}),
      );
    }

    await Promise.all(jobs);

    if (token === loadToken && !canceled) {
      if (!allResults.length) {
        for (const [, el] of rowsByGroup) el.remove?.();
        rowsByGroup.clear();
        body.innerHTML = emptyState({ iconName: 'search', title: '没有找到相关歌曲', desc: '换个关键词试试' });
        if (body.dataset) body.dataset.skeleton = '0';
        baseMeta = '0 条结果';
        precheckInfo = '';
        refreshMeta();
        updateChips({});
        updatePrecheckStatus('自动预检：无结果可检测', false);
      } else {
        paint();
        runBackfill().catch(() => {});
        schedulePrecheck(300);
      }
    }
  }

  /** 缺封面的曲目（常见为酷我）用网易云 / QQ 的同首歌封面补齐（按分组键定位行） */
  async function runBackfill() {
    if (canceled || !allResults.length) return;
    const trackGroupIdx = new Map();
    groups.forEach((g, i) => { for (const t of g.tracks) trackGroupIdx.set(t.key, i); });
    await backfillCovers(allResults, (t) => {
      if (canceled) return;
      const gi = trackGroupIdx.get(t.key);
      if (gi === undefined || !groups[gi]) return;
      const g = groups[gi];
      backfilledCovers.set(t.key, t.cover);
      if (rowsByGroup.size) {
        applyCoverToGroup(g, t.cover);
      } else if (typeof body?.querySelector === 'function') {
        const img = body.querySelector(`.track[data-index="${gi}"] img.track__cover`);
        if (img) {
          img.classList.remove('is-broken');
          delete img.dataset.phDone;
          img.src = coverOf(t);
        }
      }
    });
  }

  /* ------------------------------------------------------------------
     全自动预检：搜索出来自动跑、覆盖全部组、失败自动换同组其它平台版本
     ------------------------------------------------------------------ */
  function schedulePrecheck(delay = 350) {
    if (canceled || store.settings.precheckEnabled === false) return;
    if (precheckTimer) clearTimeout(precheckTimer);
    precheckTimer = setTimeout(() => {
      precheckTimer = null;
      runPrecheck({ force: false }).catch(() => {});
    }, delay);
    if (typeof precheckTimer.unref === 'function') precheckTimer.unref();
  }

  async function runPrecheck({ force = false } = {}) {
    if (canceled || !groups.length) return;
    if (store.settings.precheckEnabled === false && !force) return;

    if (prechecking) {
      if (!force) return; // 正在跑的循环会继续捡未检查的组
      precheckRunId++;
      prechecking = false;
    }
    const runId = ++precheckRunId;
    if (force) checkedGroups.clear();

    prechecking = true;
    updatePrecheckStatus('自动预检中…', true);

    const reportProgress = () => {
      if (canceled || runId !== precheckRunId) return;
      let done = 0;
      let good = 0;
      let bad = 0;
      for (const g of groups) {
        if (checkedGroups.has(g.key)) {
          done++;
          if (failInfo(g.primary)) bad++;
          else good++;
        }
      }
      updatePrecheckStatus(
        `自动预检中 ${done}/${groups.length}${swappedCount ? ` · 已换源 ${swappedCount}` : ''}`,
        true,
      );
      precheckInfo = `自动预检 ${done}/${groups.length}`;
      refreshMeta();
    };

    while (!canceled && runId === precheckRunId) {
      const pending = groups.filter((g) => !checkedGroups.has(g.key));
      if (!pending.length) break;
      const batch = pending.slice(0, 10);
      let batchSwapped = false;
      await pMap(batch, async (g) => {
        if (canceled || runId !== precheckRunId) return;
        try {
          const r = await precheckTrack(g.primary, { force });
          checkedGroups.add(g.key);
          if (!r.ok && !canceled && runId === precheckRunId) {
            // 预检未通过 → 直接自动换源：同组全部其它平台版本（不只前 3 个）→ 跨平台同名匹配 → B 站兜底。
            const s = await autoSwapFailedTrack(g.primary, {
              siblings: orderVariants(g.tracks.filter((t) => t.key !== g.primary.key)),
              signalCheck: () => !canceled && runId === precheckRunId,
            });
            if (s.ok && s.swappedTo && !canceled && runId === precheckRunId) {
              const merged = { ...s.swappedTo, cover: g.primary.cover || g.cover || s.swappedTo.cover };
              if (!g.tracks.some((t) => t.key === merged.key)) g.tracks = [merged, ...g.tracks];
              if (!allResults.some((t) => t.key === merged.key)) allResults.push(merged);
              g.primary = merged;
              swappedPrimary.set(g.key, merged);
              checkedGroups.add(g.key);
              swappedCount++;
              batchSwapped = true;
            }
          }
          reportProgress();
          // 单组预检完只更新对应行，不整页刷新
          if (rowsByGroup.size) {
            const idx = groups.indexOf(g);
            const el = rowsByGroup.get(g.key);
            if (el && idx >= 0) syncRowElement(el, g, idx, false);
          }
        } catch {
          checkedGroups.add(g.key);
        }
      }, 5);
      // 换源可能使 primary 变化，批量结束后复用原行同步一次顺序（带锚点保护）
      if (batchSwapped && !canceled && runId === precheckRunId) renderRows();
    }

    if (canceled || runId !== precheckRunId) return;
    prechecking = false;
    const bad = currentFailedCount();
    const okN = Math.max(0, groups.length - bad);
    precheckInfo = `自动预检 ✔ ${okN} / ✘ ${bad}`;
    updatePrecheckStatus(
      `自动预检完成：${okN} 首可播${swappedCount ? ` · 自动换源 ${swappedCount} 首` : ''}${bad ? ` · ${bad} 首暂无可用源` : ''}`,
      false,
    );
    if (precheckHint) {
      precheckHint.textContent = bad
        ? '未通过的歌已自动尝试换源；点「隐藏无法播放」可把仍不可播的隐藏'
        : '点行内平台角标或洛雪角标，可用指定音源/洛雪链路直接播放';
    }
    refreshMeta();
  }

  /** 用指定洛雪链路播这一组（lxId 为 'auto' 时按用户排序自动挑） */
  function playWithLx(idx, lxId, chipEl) {
    const g = groups[idx];
    if (!g?.primary) return;
    const chosen = { ...g.primary, _lxId: lxId };
    body.querySelectorAll?.('.src-chip.is-playing-lx').forEach((el) => el.classList.remove('is-playing-lx'));
    chipEl?.classList.add('is-playing-lx');
    const qList = groups.map((x, i) => (i === idx ? chosen : x.primary));
    player.playList(qList, idx);
  }

  // 点来源角标：平台角标用该平台版本播；「洛雪音源」展开一列洛雪链路，选一条即用它播
  body.addEventListener('click', (e) => {
    const openEl = e.target.closest('[data-lx-open]');
    if (openEl) {
      e.preventDefault();
      e.stopPropagation();
      const idx = Number(openEl.closest('.track')?.dataset.index);
      if (!groups[idx]?.primary) return;
      const lxList = getEnabledLxIds(store.settings)
        .map((id) => LX_SOURCES.find((s) => s.id === id))
        .filter(Boolean);
      if (!lxList.length) {
        toast('还没有启用的洛雪音源，去「设置 → 洛雪音源」开启');
        return;
      }
      openMenu(openEl, [
        { label: '自动选择（按你的排序）', icon: 'sync', onClick: () => playWithLx(idx, 'auto', openEl) },
        { separator: true },
        ...lxList.map((lx) => ({
          label: `${lxShort(lx)} · ${lx.name}`,
          icon: 'link',
          onClick: () => playWithLx(idx, lx.id, openEl),
        })),
      ], { align: 'end' });
      return;
    }

    const chip = e.target.closest('[data-pick-src]');
    if (!chip) return;
    e.preventDefault();
    e.stopPropagation();
    const rowEl = chip.closest('.track');
    const idx = Number(rowEl?.dataset.index);
    const g = groups[idx];
    const track = g?.tracks.find((t) => t.key === chip.dataset.pickSrc);
    if (!track) return;
    let chosenTrack = track;
    if (failInfo(track)) {
      // 点的平台角标预检未通过：直接自动换到该行其它可播平台版本，不死磕失败源
      const fallback = orderVariants(g.tracks.filter((t) => t.key !== track.key && !failInfo(t)))[0];
      if (fallback) {
        chosenTrack = fallback;
        toast(`已自动换源：${SOURCES[track.source]?.name || track.source} → ${SOURCES[fallback.source]?.name || fallback.source}`);
      } else {
        toast('该音源预检未通过，尝试直接播放并在播放中自动换源');
      }
    }
    const qList = groups.map((x, i) => (i === idx ? chosenTrack : x.primary));
    player.playList(qList, idx);
  });

  chipHideFail?.addEventListener('click', () => {
    const next = !store.settings.hideUnplayable;
    store.setSettings({ hideUnplayable: next });
    body.querySelectorAll('.track[data-key]').forEach((row) => {
      row.classList.toggle('is-filtered-out', next && isHideable({ key: row.dataset.key }));
    });
    toast(next ? '已开启：隐藏无法播放的歌曲' : '已关闭：显示全部歌曲（失败的会带标记）');
    refreshMeta();
  });

  btnReprecheck?.addEventListener('click', () => runPrecheck({ force: true }).catch(() => {}));

  const onFailEvt = (e) => {
    const t = e.detail?.track;
    if (!t || canceled) return;
    let touched = false;
    groups.forEach((g, i) => {
      if (!g.tracks.some((x) => x.key === t.key)) return;
      touched = true;
      // 只更新受影响行的标记与隐藏态，绝不重建整张列表
      if (rowsByGroup.size) {
        const el = rowsByGroup.get(g.key);
        if (el) syncRowElement(el, g, i, false);
      }
    });
    if (touched) refreshMeta();
  };
  const onSetEvt = () => refreshMeta();
  document.addEventListener('bmfm-playfail', onFailEvt);
  document.addEventListener('bmfm-settings', onSetEvt);

  lxToggleBtn?.addEventListener('click', () => {
    showLx = !showLx;
    lxToggleBtn.classList.toggle('is-active', showLx);
    store.setSettings({ searchShowLx: showLx });
    renderSourceCells();
    toast(showLx ? '每首歌已显示「洛雪音源」入口（点开选一条链路播）' : '已隐藏行内「洛雪音源」入口');
  });

  /** 在音源筛选按钮上显示各自命中数量，没命中的置灰 */
  function updateChips(grouped) {
    const wrap = root.querySelector('#sourceFilter');
    if (!wrap) return;
    wrap.querySelectorAll('[data-filter]').forEach((btn) => {
      const key = btn.dataset.filter;
      const n = grouped[key]?.length || 0;
      let badge = btn.querySelector('.chip__count');
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'chip__count';
        btn.appendChild(badge);
      }
      badge.textContent = String(n);
      btn.classList.toggle('is-empty', n === 0);
      btn.title = n === 0 ? '本次搜索该音源没有结果' : `${SOURCES[key]?.name || key}：${n} 条`;
    });
    const lxBtn = wrap.querySelector('[data-lx-toggle]');
    if (lxBtn) {
      const n = getEnabledLxIds(store.settings).length;
      lxBtn.title = `洛雪音源：当前已启用 ${n} 个洛雪源；${showLx ? '点击隐藏' : '点击显示'}每行的洛雪角标`;
    }
  }

  root.querySelector('#sourceFilter')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    const src = btn.dataset.filter;
    if (activeSources.has(src)) {
      if (activeSources.size === 1) return;
      activeSources.delete(src);
      btn.classList.remove('is-active');
    } else {
      activeSources.add(src);
      btn.classList.add('is-active');
    }
    syncFilterSummary();
    load().catch(() => {});
  });

  // 离屏行暂停均衡器等循环动画，降低长列表开销
  if (typeof IntersectionObserver === 'function' && typeof body.querySelectorAll === 'function') {
    try {
      io = new IntersectionObserver((entries) => {
        for (const en of entries) en.target?.classList?.toggle('is-offscreen', !en.isIntersecting);
      }, { root: mainScroller || null, rootMargin: '120px' });
    } catch { io = null; }
  }

  // 同步先注册好清理函数并启动加载，绝不把清理函数的注册推迟到搜索完成之后（问题 08）
  const loadPromise = load().catch(() => {});

  const cleanup = () => {
    if (canceled) return;
    canceled = true;
    loadToken++;
    precheckRunId++;
    prechecking = false;
    if (precheckTimer) { clearTimeout(precheckTimer); precheckTimer = null; }
    if (paintTimer) { clearTimeout(paintTimer); paintTimer = null; }
    if (paintRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(paintRaf);
    paintRaf = 0;
    if (scrollTimer) { clearTimeout(scrollTimer); scrollTimer = null; }
    for (const tm of enterTimers) clearTimeout(tm);
    enterTimers.clear();
    io?.disconnect?.();
    mainScroller?.removeEventListener?.('scroll', onMainScroll);
    document.removeEventListener('bmfm-playfail', onFailEvt);
    document.removeEventListener('bmfm-settings', onSetEvt);
    document.removeEventListener('click', onDocFoldClick);
    document.removeEventListener('keydown', onFoldKeydown);
  };
  cleanup.done = loadPromise;
  return cleanup;
}

function renderEmpty(root) {
  const history = store.state.recentSearches || [];
  const hot = ['周杰伦', '陈奕迅', '林俊杰', '五月天', '告五人', 'Taylor Swift', '久石让', '华语流行'];
  root.innerHTML = `
    <div class="view">
      <div class="view-head">
        <div class="view-head__text">
          <h1>搜索音乐</h1>
          <p>歌名、歌手、专辑都可以</p>
        </div>
      </div>

      <section class="section">
        <div class="section__head"><h2 class="section__title">热门搜索</h2></div>
        <div class="chip-row">
          ${hot.map((h) => `<button class="chip" data-hot="${esc(h)}">${esc(h)}</button>`).join('')}
        </div>
      </section>

      ${history.length ? `
      <section class="section">
        <div class="section__head">
          <h2 class="section__title">搜索历史</h2>
          <button class="btn btn--text btn--sm" id="clearHistory">清空</button>
        </div>
        <div class="chip-row">
          ${history.map((h) => `<button class="chip" data-hot="${esc(h)}">${esc(h)}</button>`).join('')}
        </div>
      </section>` : ''}
    </div>`;

  root.querySelectorAll('[data-hot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      location.hash = `#/search?q=${encodeURIComponent(btn.dataset.hot)}`;
    });
  });

  root.querySelector('#clearHistory')?.addEventListener('click', () => {
    store.clearSearchHistory();
    renderEmpty(root);
  });
}
