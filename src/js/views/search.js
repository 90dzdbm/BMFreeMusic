/**
 * views/search.js — 搜索页
 * 特点：一行一首歌（合并同名同歌手跨平台版本）；行内直接显示并可点击各平台来源 + 洛雪音源角标；
 *       可播放性默认全自动预检（无需手动点按钮），失败曲目自动在组内换源并复用预检地址实现即点即播。
 */

import { store, SOURCES } from '../core/store.js';
import { searchAll } from '../api/sources.js';
import { trackRowHTML, registerList, coverOf, skeletonTracks, emptyState, openMenu } from '../ui/components.js';
import { esc, pMap, fmtDuration } from '../core/util.js';
import { isReducedMotion } from '../core/progressloop.js';
import { groupResults } from '../core/ranking.js';
import { player } from '../core/player.js';
import { icon } from '../ui/icons.js';
import { toast } from '../ui/toast.js';
import { precheckTrack, autoSwapFailedTrack } from '../core/precheck.js';
import { currentPrecheckPolicy } from '../core/precheck-policy.js';
import { backfillCovers } from '../core/coverfill.js';
import { failInfo, isHideable } from '../core/playfail.js';
import { LX_SOURCES, getEnabledLxIds } from '../api/lx.js';
import { measureList, visibleWindow } from '../ui/list-window.js';

const savedAnchors = new Map();
const WINDOW_THRESHOLD = 100;
const PAGE_SIZE = 50;

/** 18 个洛雪源在行内角标里的短名 */
const LX_SHORT = {
  xinghai: '星海', jiexiang: '杰翔', xinglan: '星澜', yuningxi: '玉宁熙', huibq: 'Huibq',
  doubao: '豆包', qdy: '全豆要', qingliang: '轻量', suyin: '溯音', huanyin: '幻音', flower: '野花',
  grass: '野草', fish: 'fish', hyw: 'HYW', changqing: '长青', helloworld: 'HW', feichangdao: '非常刀', juhe: '聚合API',
};

function lxShort(lx) {
  return LX_SHORT[lx.id] || String(lx.name || lx.id).replace(/音乐源|聚合音源|音源/g, '').slice(0, 4);
}

export function render(root, params, { back = false } = {}) {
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
              ${Object.entries(SOURCES).filter(([k]) => k !== 'local').map(([k, v]) => `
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
      <div id="resultBody" class="tracklist" role="list" aria-label="搜索结果">${skeletonTracks(10)}</div>
      <nav id="resultsPager" class="search-toolbar" aria-label="搜索结果分页" hidden>
        <button type="button" class="btn btn--outline btn--sm" data-results-page="-1">上一页</button>
        <span id="resultsPage" aria-live="polite"></span>
        <button type="button" class="btn btn--outline btn--sm" data-results-page="1">下一页</button>
      </nav>
    </div>`;

  const body = root.querySelector('#resultBody');
  const pager = root.querySelector('#resultsPager');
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
  let routeAnchor = back ? savedAnchors.get(q) : null;
  const restoresScroll = !!routeAnchor;
  const rowHeights = new Map();
  let windowFrame = 0;
  let resizeObserver = null;
  let listWidth = 0;
  let virtual = false;
  let page = 0;
  let paginated = false;
  let visibleRows = [];
  let offsets;
  let topSpacer;
  let bottomSpacer;

  const isScrolling = () => Date.now() - lastScrollAt < 180;

  function captureAnchor() {
    if (!mainScroller?.scrollTop || typeof body?.querySelectorAll !== 'function') return null;
    const mainRect = mainScroller.getBoundingClientRect?.();
    if (!mainRect) return null;
    const rows = body.querySelectorAll('.track');
    for (const row of rows) {
      if (!row?.dataset?.gkey || row.classList?.contains('is-filtered-out')) continue;
      const r = row.getBoundingClientRect?.();
      if (!r) continue;
      if (r.bottom > mainRect.top && r.top < mainRect.bottom) {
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
    if (virtual) scheduleWindow();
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
  let searchController;
  let searchPending = false;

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
      active: player.current?.key === g.primary.key,
      liked: store.isLiked(g.primary),
      showAlbum: false,
      showSource: false,
    });
    return rowHtml
      .replace('role="row"', 'role="listitem"')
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
    el.classList.toggle('is-selected', body.dataset.selectedGroup === g.key);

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

    if (!canDomReuse) {
      body.innerHTML = head + groups.map((g, i) => buildRowHTML(g, i)).join('');
      if (body.dataset) body.dataset.skeleton = '0';
      return;
    }

    const anchor = routeAnchor || ((isScrolling() && lastAnchor) ? lastAnchor : captureAnchor());
    if (!body.querySelector('.tracklist__head')) {
      clearMountedRows();
      body.innerHTML = head;
      body.dataset.skeleton = '0';
      topSpacer = document.createElement('div');
      bottomSpacer = document.createElement('div');
      for (const spacer of [topSpacer, bottomSpacer]) {
        spacer.setAttribute('aria-hidden', 'true');
        body.appendChild(spacer);
      }
    }
    const useWindows = store.settings.virtualSearchResults !== false;
    virtual = !!mainScroller && useWindows && groups.length >= WINDOW_THRESHOLD;
    paginated = !useWindows && groups.length >= WINDOW_THRESHOLD;
    const hide = store.settings.hideUnplayable;
    visibleRows = groups.flatMap((group, index) =>
      hide && isHideable(group.primary) ? [] : [{ group, index }]);
    updateOffsets();

    const anchorIndex = anchor && offsets.positions.get(anchor.key);
    const pages = Math.max(1, Math.ceil(visibleRows.length / PAGE_SIZE));
    if (paginated && Number.isInteger(anchorIndex)) page = Math.floor(anchorIndex / PAGE_SIZE);
    page = Math.min(page, pages - 1);
    if (pager) {
      pager.hidden = !paginated;
      pager.querySelector('[data-results-page="-1"]').disabled = page === 0;
      pager.querySelector('[data-results-page="1"]').disabled = page >= pages - 1;
      pager.querySelector('#resultsPage').textContent = `第 ${page + 1} / ${pages} 页`;
    }
    if (virtual && Number.isInteger(anchorIndex)) {
      mountWindow(offsets.offsets[anchorIndex] - anchor.offset);
    } else {
      mountWindow();
    }
    restoreAnchor(anchor);
    if (anchor === routeAnchor && Number.isInteger(anchorIndex)) routeAnchor = null;
  }

  function updateOffsets() {
    const width = body.clientWidth;
    if (width !== listWidth) {
      listWidth = width;
      rowHeights.clear();
    }
    offsets = measureList(visibleRows.map(({ group }) => group.key), rowHeights, 60);
  }

  function clearMountedRows() {
    for (const el of rowsByGroup.values()) {
      io?.unobserve(el);
      resizeObserver?.unobserve(el);
      el.remove();
    }
    rowsByGroup.clear();
  }

  function viewportOffset() {
    return mainScroller.getBoundingClientRect().top - topSpacer.getBoundingClientRect().top;
  }

  function mountWindow(scroll = virtual ? viewportOffset() : 0) {
    if (!offsets || !topSpacer?.isConnected) return;
    const pageStart = paginated ? page * PAGE_SIZE : 0;
    const pageEnd = paginated ? Math.min(visibleRows.length, pageStart + PAGE_SIZE) : visibleRows.length;
    const { start, end, before, after } = virtual
      ? visibleWindow(offsets, scroll, mainScroller.clientHeight)
      : { start: pageStart, end: pageEnd, before: 0, after: 0 };
    const slice = visibleRows.slice(start, end);
    const wanted = new Set(slice.map(({ group }) => group.key));
    topSpacer.style.height = `${before}px`;
    bottomSpacer.style.height = `${after}px`;

    for (const [key, el] of rowsByGroup) {
      if (!wanted.has(key)) {
        resizeObserver?.unobserve(el);
        io?.unobserve(el);
        el.remove();
        rowsByGroup.delete(key);
      }
    }

    let cursor = topSpacer.nextElementSibling;
    slice.forEach(({ group: g, index }, position) => {
      let el = rowsByGroup.get(g.key);
      const isNew = !el;
      if (isNew) {
        const tmp = document.createElement('div');
        tmp.innerHTML = buildRowHTML(g, index);
        el = tmp.firstElementChild;
        rowsByGroup.set(g.key, el);
      }
      const animate = isNew && !staggeredDone && index < 8 && !isReducedMotion();
      syncRowElement(el, g, index, animate);
      el.setAttribute('aria-posinset', String(start + position + 1));
      el.setAttribute('aria-setsize', String(visibleRows.length));
      if (el === cursor) cursor = cursor.nextElementSibling;
      else body.insertBefore(el, cursor);
      if (isNew) io?.observe(el);
      if (virtual) resizeObserver?.observe(el);
      for (const t of g.tracks) {
        if (backfilledCovers.get(t.key)) applyCoverToGroup(g, backfilledCovers.get(t.key));
      }
    });
    if (slice.length) staggeredDone = true;
  }

  pager?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-results-page]');
    if (!button || button.disabled) return;
    page += Number(button.dataset.resultsPage);
    if (mainScroller) mainScroller.scrollTop = 0;
    lastAnchor = null;
    renderRows();
    const first = visibleRows[page * PAGE_SIZE];
    if (first) rowsByGroup.get(first.group.key)?.focus({ preventScroll: true });
  });

  function scheduleWindow() {
    if (windowFrame || canceled) return;
    windowFrame = requestAnimationFrame(() => {
      windowFrame = 0;
      if (virtual && !canceled) mountWindow();
    });
  }

  function navigateWindow(event) {
    if (!virtual || !offsets) return;
    const row = event.target.closest?.('.track[data-gkey]');
    const position = offsets.positions.get(row?.dataset.gkey);
    if (position === undefined) return;
    const focusableButtons = (element) =>
      [...element.querySelectorAll('button:not([disabled])')].filter((button) => button.offsetWidth > 0);
    let step;
    if (event.key === 'Tab') {
      const buttons = focusableButtons(row);
      if (event.shiftKey ? event.target !== row : event.target !== (buttons[buttons.length - 1] || row)) return;
      step = event.shiftKey ? -1 : 1;
      const adjacent = visibleRows[position + step];
      if (!adjacent || rowsByGroup.has(adjacent.group.key)) return;
    } else if (event.target === row && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      step = event.key === 'ArrowDown' ? 1 : -1;
    } else return;

    const next = visibleRows[position + step];
    if (!next) return;
    event.preventDefault();
    if (!rowsByGroup.has(next.group.key)) mountWindow(offsets.offsets[position + step]);
    const target = rowsByGroup.get(next.group.key);
    if (!target) return;
    const buttons = event.key === 'Tab' && event.shiftKey ? focusableButtons(target) : [];
    (buttons[buttons.length - 1] || target).focus();
  }

  function measureMountedRows(entries) {
    if (!virtual || !topSpacer?.isConnected) return;
    const anchor = captureAnchor();
    let dirty = listWidth !== body.clientWidth;
    if (dirty) {
      listWidth = body.clientWidth;
      rowHeights.clear();
    }
    for (const { target } of entries) {
      const key = target.dataset.gkey;
      if (!key || target !== rowsByGroup.get(key)) continue;
      const height = target.getBoundingClientRect().height;
      if (height && Math.abs((rowHeights.get(key) || 0) - height) > 0.5) {
        rowHeights.set(key, height);
        dirty = true;
      }
    }
    if (dirty) {
      updateOffsets();
      const i = anchor && offsets.positions.get(anchor.key);
      mountWindow(Number.isInteger(i) ? offsets.offsets[i] - anchor.offset : undefined);
      restoreAnchor(anchor);
    }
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
      clearMountedRows();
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
    searchController?.abort();
    searchController = new AbortController();
    const { signal } = searchController;
    const token = ++loadToken;
    searchPending = true;
    if (document.hidden) {
      searchController.abort();
      return;
    }
    const sources = Array.from(activeSources).filter((s) => s !== 'lx');
    const limit = store.settings.searchLimit || settings.searchLimit || 30;

    allResults = [];
    groups = [];
    clearMountedRows();
    virtual = false;
    rowHeights.clear();
    page = 0;
    if (pager) pager.hidden = true;
    backfilledCovers.clear();
    precheckInfo = '';
    checkedGroups.clear();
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
      if (signal.aborted) return;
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
        searchAll(q, { sources: fastList, limit, signal })
          .then((list) => apply(list))
          .catch(() => {}),
      );
    }
    if (slowList.length) {
      jobs.push(
        searchAll(q, { sources: slowList, limit, signal })
          .then((list) => apply(list))
          .catch(() => {}),
      );
    }

    await Promise.all(jobs);

    if (token === loadToken && !canceled && !signal.aborted) {
      searchPending = false;
      if (!allResults.length) {
        clearMountedRows();
        body.innerHTML = emptyState({ iconName: 'search', title: '没有找到相关歌曲', desc: '换个关键词试试' });
        if (body.dataset) body.dataset.skeleton = '0';
        baseMeta = '0 条结果';
        precheckInfo = '';
        refreshMeta();
        updateChips({});
        updatePrecheckStatus('自动预检：无结果可检测', false);
      } else {
        paint();
        runBackfill(signal).catch(() => {});
        schedulePrecheck(300);
      }
    }
  }

  /** 缺封面的曲目（常见为酷我）用网易云 / QQ 的同首歌封面补齐（按分组键定位行） */
  async function runBackfill(signal) {
    if (canceled || !allResults.length) return;
    await backfillCovers(allResults, (t) => {
      if (canceled || signal.aborted) return;
      const gi = groups.findIndex((group) => group.tracks.some((track) => track.key === t.key));
      if (gi < 0) return;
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
    }, { signal });
  }

  /* ------------------------------------------------------------------
     全自动预检：搜索出来自动跑、覆盖全部组、失败自动换同组其它平台版本
     ------------------------------------------------------------------ */
  function schedulePrecheck(delay = 350) {
    if (canceled || !currentPrecheckPolicy(store.settings).enabled) return;
    if (precheckTimer) clearTimeout(precheckTimer);
    precheckTimer = setTimeout(() => {
      precheckTimer = null;
      runPrecheck({ force: false }).catch(() => {});
    }, delay);
    if (typeof precheckTimer.unref === 'function') precheckTimer.unref();
  }

  async function runPrecheck({ force = false } = {}) {
    if (canceled || !groups.length) return;
    const policy = currentPrecheckPolicy(store.settings, force);
    if (!policy.enabled) return;

    if (prechecking) {
      if (!force) return; // 正在跑的循环会继续捡未检查的组
      precheckRunId++;
      prechecking = false;
    }
    const runId = ++precheckRunId;
    const active = () => !canceled && runId === precheckRunId && currentPrecheckPolicy(store.settings, force).enabled;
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

    while (active()) {
      const viewport = mainScroller?.getBoundingClientRect?.();
      const pending = groups.filter((g) => {
        if (checkedGroups.has(g.key)) return false;
        if (policy.all || !viewport) return true;
        const rect = rowsByGroup.get(g.key)?.getBoundingClientRect?.();
        return !!rect && rect.bottom > viewport.top && rect.top < viewport.bottom + viewport.height;
      });
      if (!pending.length) break;
      const batch = pending.slice(0, 10);
      let batchSwapped = false;
      await pMap(batch, async (g) => {
        if (!active()) return;
        try {
          const r = await precheckTrack(g.primary, { force, active, signal: searchController?.signal });
          if (!active()) return;
          if (!r.ok && active()) {
            // 预检未通过 → 直接自动换源：优先验证 B 站和洛雪，再验证其它匹配版本。
            const s = await autoSwapFailedTrack(g.primary, {
              siblings: orderVariants(g.tracks.filter((t) => t.key !== g.primary.key)),
              signalCheck: active,
              signal: searchController?.signal,
            });
            if (s.ok && !canceled && runId === precheckRunId) {
              swappedCount++;
              batchSwapped = true;
            }
          }
          if (!active()) return;
          checkedGroups.add(g.key);
          reportProgress();
          // 单组预检完只更新对应行，不整页刷新
          if (rowsByGroup.size) {
            const idx = groups.indexOf(g);
            const el = rowsByGroup.get(g.key);
            if (el && idx >= 0) syncRowElement(el, g, idx, false);
          }
        } catch {
          if (active()) checkedGroups.add(g.key);
        }
      }, policy.concurrency);
      // 换源可能使 primary 变化，批量结束后复用原行同步一次顺序（带锚点保护）
      if (batchSwapped && !canceled && runId === precheckRunId) renderRows();
    }

    if (canceled || runId !== precheckRunId) return;
    prechecking = false;
    const bad = currentFailedCount();
    const total = checkedGroups.size;
    precheckInfo = `预检 ${total}/${groups.length}`;
    updatePrecheckStatus(
      `已预检 ${total} 首${swappedCount ? ` · 自动换源 ${swappedCount} 首` : ''}${bad ? ` · ${bad} 首暂无可用源` : ''}`,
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
  function playWithLx(groupKey, lxId, chipEl) {
    const idx = groups.findIndex((group) => group.key === groupKey);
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
      const groupKey = openEl.closest('.track')?.dataset.gkey;
      if (!groupKey) return;
      const lxList = getEnabledLxIds(store.settings)
        .map((id) => LX_SOURCES.find((s) => s.id === id))
        .filter(Boolean);
      if (!lxList.length) {
        toast('还没有启用的洛雪音源，去「设置 → 洛雪音源」开启');
        return;
      }
      openMenu(openEl, [
        { label: '自动选择（按你的排序）', icon: 'sync', onClick: () => playWithLx(groupKey, 'auto', openEl) },
        { separator: true },
        ...lxList.map((lx) => ({
          label: `${lxShort(lx)} · ${lx.name}`,
          icon: 'link',
          onClick: () => playWithLx(groupKey, lx.id, openEl),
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
    const qList = groups.map((x, i) => (i === idx ? { ...chosenTrack, _manualSource: true } : x.primary));
    player.playList(qList, idx);
  });

  chipHideFail?.addEventListener('click', () => {
    const next = !store.settings.hideUnplayable;
    store.setSettings({ hideUnplayable: next });
    body.querySelectorAll('.track[data-key]').forEach((row) => {
      row.classList.toggle('is-filtered-out', next && isHideable({ key: row.dataset.key }));
    });
    toast(next ? '已开启：隐藏无法播放的歌曲' : '已关闭：显示全部歌曲（失败的会带标记）');
    schedulePaint();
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
    if (touched) {
      refreshMeta();
      if (store.settings.hideUnplayable) schedulePaint();
    }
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
  if (typeof ResizeObserver === 'function' && mainScroller) {
    resizeObserver = new ResizeObserver(measureMountedRows);
    resizeObserver.observe(body);
  }
  const onFontLoad = () => {
    rowHeights.clear();
    if (virtual) renderRows();
  };
  document.fonts?.addEventListener?.('loadingdone', onFontLoad);
  body.addEventListener('keydown', navigateWindow);

  // 同步先注册好清理函数并启动加载，绝不把清理函数的注册推迟到搜索完成之后（问题 08）
  const loadPromise = load().catch(() => {});
  const resumeChecks = () => {
    if (document.hidden) {
      searchController?.abort();
      precheckRunId++;
      prechecking = false;
    } else if (searchPending && searchController?.signal.aborted) {
      void load().catch(() => {});
    } else schedulePrecheck();
  };
  document.addEventListener('visibilitychange', resumeChecks);
  mainScroller?.addEventListener?.('scroll', resumeChecks, { passive: true });

  const cleanup = () => {
    if (canceled) return;
    const firstPageRow = paginated && page > 0 ? visibleRows[page * PAGE_SIZE]?.group : null;
    const anchor = routeAnchor || captureAnchor() || (firstPageRow && { key: firstPageRow.key, offset: 0 });
    savedAnchors.delete(q);
    if (anchor) savedAnchors.set(q, anchor);
    if (savedAnchors.size > 60) savedAnchors.delete(savedAnchors.keys().next().value);
    canceled = true;
    searchController?.abort();
    loadToken++;
    precheckRunId++;
    prechecking = false;
    if (precheckTimer) { clearTimeout(precheckTimer); precheckTimer = null; }
    if (paintTimer) { clearTimeout(paintTimer); paintTimer = null; }
    if (paintRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(paintRaf);
    if (windowFrame) cancelAnimationFrame(windowFrame);
    paintRaf = 0;
    if (scrollTimer) { clearTimeout(scrollTimer); scrollTimer = null; }
    for (const tm of enterTimers) clearTimeout(tm);
    enterTimers.clear();
    io?.disconnect?.();
    resizeObserver?.disconnect();
    document.fonts?.removeEventListener?.('loadingdone', onFontLoad);
    mainScroller?.removeEventListener?.('scroll', onMainScroll);
    document.removeEventListener('bmfm-playfail', onFailEvt);
    document.removeEventListener('bmfm-settings', onSetEvt);
    document.removeEventListener('visibilitychange', resumeChecks);
    mainScroller?.removeEventListener?.('scroll', resumeChecks);
    document.removeEventListener('click', onDocFoldClick);
    document.removeEventListener('keydown', onFoldKeydown);
  };
  cleanup.done = loadPromise;
  cleanup.restoresScroll = restoresScroll;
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
