/**
 * views/search.js — 搜索页
 * 特点：一行一首歌（合并同名同歌手跨平台版本）；行内直接显示并可点击各平台来源 + 洛雪音源角标；
 *       可播放性默认全自动预检（无需手动点按钮），失败曲目自动在组内换源并复用预检地址实现即点即播。
 */

import { store, SOURCES } from '../core/store.js';
import { searchAll, findBilibiliAlternative } from '../api/sources.js';
import { trackRowHTML, registerList, coverOf, skeletonTracks, emptyState, openMenu } from '../ui/components.js';
import { esc, pMap } from '../core/util.js';
import { groupResults, queryMatchScore } from '../core/ranking.js';
import { player } from '../core/player.js';
import { icon } from '../ui/icons.js';
import { toast } from '../ui/toast.js';
import { precheckTrack } from '../core/precheck.js';
import { backfillCovers } from '../core/coverfill.js';
import { failInfo } from '../core/playfail.js';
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

export async function render(root, params) {
  const q = (params.q || '').trim();
  const settings = store.settings;

  if (!q) {
    renderEmpty(root);
    return;
  }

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
  let lastGoodCount = 0;
  const checkedGroups = new Set(); // 存 group.key，慢速结果合并后 group 对象重建也不丢失已检状态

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
  let loading = false;

  function currentFailedCount() {
    let n = 0;
    for (const g of groups) if (failInfo(g.primary)) n++;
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
    const failedN = currentFailedCount();
    const hide = !!store.settings.hideUnplayable;
    if (hideFailCount) hideFailCount.textContent = failedN ? String(failedN) : '';
    chipHideFail?.classList.toggle('is-active', hide);
    if (meta) meta.textContent = (baseMeta || meta.textContent)
      + (precheckInfo ? ` · ${precheckInfo}` : '')
      + (hide && failedN ? ` · 已隐藏 ${failedN} 首` : '');
  }

  function updatePrecheckStatus(text, running = prechecking) {
    precheckAuto?.classList.toggle('is-running', !!running);
    if (precheckText && text !== undefined) precheckText.textContent = text;
  }

  /** 渐进式搜索：网易云 + QQ 先出结果，其余音源后补 */
  async function load() {
    const token = ++loadToken;
    const sources = Array.from(activeSources).filter((s) => s !== 'lx');
    const limit = settings.searchLimit || 30;

    loading = true;
    allResults = [];
    precheckInfo = '';
    checkedGroups.clear();
    swappedPrimary.clear();
    swappedCount = 0;
    lastGoodCount = 0;
    precheckRunId++;
    if (precheckTimer) { clearTimeout(precheckTimer); precheckTimer = null; }
    prechecking = false;
    updatePrecheckStatus(store.settings.precheckEnabled === false ? '自动预检已关闭（可在设置开启）' : '自动预检：等待首批结果…', false);
    body.innerHTML = `<div class="tracklist">${skeletonTracks(6)}</div>`;
    if (meta) meta.textContent = '搜索中…';

    const FAST = ['netease', 'qq'];
    const fastList = sources.filter((x) => FAST.includes(x));
    const slowList = sources.filter((x) => !FAST.includes(x));

    // 快/慢两组并发渐进返回，必须始终合并进 allResults（只在 load 开头清空），
    // 否则慢组（或后返回的一组）会把另一组结果整个覆盖掉。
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
      loading = false;
      if (!allResults.length) {
        body.innerHTML = emptyState({ iconName: 'search', title: '没有找到相关歌曲', desc: '换个关键词试试' });
        baseMeta = '0 条结果';
        precheckInfo = '';
        refreshMeta();
        updateChips({});
        updatePrecheckStatus('自动预检：无结果可检测', false);
      } else {
        paint();
        runBackfill();
        schedulePrecheck(300);
      }
    }
  }

  /** 行内第三栏来源角标：平台角标排成一列不换行，洛雪链路折叠成一颗「洛雪音源」按钮 */
  function sourceCellsHTML() {
    const enabledLxList = (showLx ? getEnabledLxIds(store.settings) : [])
      .map((id) => LX_SOURCES.find((s) => s.id === id))
      .filter(Boolean);

    return groups.map((g) => {
      const platChips = orderVariants(g.tracks).map((t) => `
        <button type="button" class="src-chip ${g.primary.key === t.key ? 'is-primary-src' : ''}" data-pick-src="${esc(t.key)}" data-src="${esc(t.source)}"
                title="${esc(SOURCES[t.source]?.name || t.source)}${g.primary.key === t.key ? '（当前默认）' : ''}">${esc(SOURCES[t.source]?.short || t.source)}</button>`).join('');
      if (!enabledLxList.length) return platChips;
      return `${platChips}<span class="src-sep"></span><button type="button" class="src-chip src-chip--lx" data-src="lx" data-lx-open="1"
                title="洛雪音源（${enabledLxList.length} 条链路）：点开选一条洛雪源解析播放">洛雪音源<span class="src-chip__count">${enabledLxList.length}</span></button>`;
    });
  }

  function renderSourceCells() {
    const cells = body.querySelectorAll('.track .track__sources');
    const htmls = sourceCellsHTML();
    cells.forEach((cell, i) => { if (htmls[i] !== undefined) cell.innerHTML = htmls[i]; });
  }

  function paint() {
    if (!allResults.length) {
      if (loading) return;
      body.innerHTML = emptyState({
        iconName: 'search',
        title: '没有找到相关歌曲',
        desc: '换个关键词试试',
      });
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

  function renderRows() {
    const primaries = groups.map((g) => g.primary);
    const listId = registerList(primaries);
    const head = `
      <div class="tracklist__head">
        <span style="text-align:center">#</span>
        <span>标题</span>
        <span>音源 / 洛雪源（点击即播）</span>
        <span style="text-align:right">时长</span>
        <span></span>
      </div>`;
    const cellsHtml = sourceCellsHTML();
    body.innerHTML = head + groups.map((g, i) => {
      const rowHtml = trackRowHTML(g.primary, {
        index: i,
        listId,
        liked: store.isLiked(g.primary),
        showAlbum: false,
        showSource: false,
      });
      // 把第三栏替换为平台 + 洛雪来源按钮组
      return rowHtml.replace(
        '<div class="track__album">—</div>',
        `<div class="track__album track__sources">${cellsHtml[i] || ''}</div>`,
      );
    }).join('');

    // 兜底：若模板第三栏内容不是 '—'，也确保每个 .track__album 被替换为来源格
    body.querySelectorAll('.track').forEach((rowEl, i) => {
      const cell = rowEl.querySelector('.track__album');
      if (!cell || cell.classList.contains('track__sources')) return;
      cell.classList.add('track__sources');
      cell.innerHTML = cellsHtml[i] || '';
    });
  }

  /** 缺封面的曲目（常见为酷我）用网易云 / QQ 的同首歌封面补齐 */
  async function runBackfill() {
    if (canceled || !allResults.length) return;
    const trackGroupIdx = new Map();
    groups.forEach((g, i) => { for (const t of g.tracks) trackGroupIdx.set(t.key, i); });
    await backfillCovers(allResults, (t) => {
      if (canceled) return;
      const gi = trackGroupIdx.get(t.key);
      if (gi === undefined) return;
      const img = body.querySelector(`.track[data-index="${gi}"] img.track__cover`);
      if (img) {
        img.classList.remove('is-broken');
        delete img.dataset.phDone;
        img.src = coverOf(t);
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
      lastGoodCount = good;
      updatePrecheckStatus(
        `自动预检中 ${done}/${groups.length}${swappedCount ? ` · 已换源 ${swappedCount}` : ''}`,
        true,
      );
      precheckInfo = `自动预检 ${done}/${groups.length}`;
      refreshMeta();
    };

    let anySwapped = false;
    while (!canceled && runId === precheckRunId) {
      const pending = groups.filter((g) => !checkedGroups.has(g.key));
      if (!pending.length) break;
      const batch = pending.slice(0, 10);
      await pMap(batch, async (g) => {
        if (canceled || runId !== precheckRunId) return;
        try {
          const r = await precheckTrack(g.primary, { force });
          checkedGroups.add(g.key);
          if (!r.ok && !canceled && runId === precheckRunId) {
            // 组内其它平台版本按偏好顺序补查，找到可播的自动设为该组默认版本
            const variants = orderVariants(g.tracks.filter((t) => t.key !== g.primary.key));
            for (const v of variants.slice(0, 3)) {
              const rv = await precheckTrack(v, { force });
              if (rv.ok) {
                g.primary = { ...v, cover: v.cover || g.primary.cover };
                swappedPrimary.set(g.key, v);
                checkedGroups.add(g.key);
                swappedCount++;
                anySwapped = true;
                break;
              }
            }
          }
          if (failInfo(g.primary) && !canceled && runId === precheckRunId
              && g.primary.source !== 'bilibili'
              && enabled.includes('bilibili')
              && queryMatchScore(g.primary, q) >= 800) {
            // 组内与洛雪都失败：跨源去 B 站找「同歌名、时长吻合」的原版完整音频自动兜底换源
            // （如《采石 - 万能青年旅店》这类网易数字专辑付费独占曲）
            try {
              const biliCands = await findBilibiliAlternative(g.primary, { limit: 2 });
              for (const cand of biliCands) {
                if (canceled || runId !== precheckRunId) break;
                const rb = await precheckTrack(cand, { force });
                if (rb.ok) {
                  const merged = { ...cand, cover: g.cover || cand.cover };
                  g.tracks = [merged, ...g.tracks.filter((t) => t.source !== 'bilibili')];
                  if (!allResults.some((t) => t.key === merged.key)) allResults.push(merged);
                  g.primary = merged;
                  swappedPrimary.set(g.key, merged);
                  checkedGroups.add(g.key);
                  swappedCount++;
                  anySwapped = true;
                  break;
                }
              }
            } catch { /* 跨源兜底失败保持原结果 */ }
          }
          reportProgress();
        } catch {
          checkedGroups.add(g.key);
        }
      }, 5);
      if (anySwapped && !canceled && runId === precheckRunId) {
        const main = document.getElementById('main');
        const top = main ? main.scrollTop : null;
        renderRows();
        if (main && top !== null) main.scrollTop = top;
        anySwapped = false;
      }
    }

    if (canceled || runId !== precheckRunId) return;
    prechecking = false;
    const bad = currentFailedCount();
    const okN = Math.max(0, groups.length - bad);
    lastGoodCount = okN;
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
    body.querySelectorAll('.src-chip.is-playing-lx').forEach((el) => el.classList.remove('is-playing-lx'));
    chipEl?.classList.add('is-playing-lx');
    const q = groups.map((x, i) => (i === idx ? chosen : x.primary));
    player.playList(q, idx);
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
    const q = groups.map((x, i) => (i === idx ? track : x.primary));
    player.playList(q, idx);
  });

  chipHideFail?.addEventListener('click', () => {
    const next = !store.settings.hideUnplayable;
    store.setSettings({ hideUnplayable: next });
    body.querySelectorAll('.track[data-key]').forEach((row) => {
      const f = failInfo({ key: row.dataset.key });
      row.classList.toggle('is-filtered-out', next && !!f);
    });
    toast(next ? '已开启：隐藏无法播放的歌曲' : '已关闭：显示全部歌曲（失败的会带标记）');
    refreshMeta();
  });

  btnReprecheck?.addEventListener('click', () => runPrecheck({ force: true }).catch(() => {}));

  const onFailEvt = (e) => {
    const t = e.detail?.track;
    if (!t) return;
    if (!groups.some((g) => g.tracks.some((x) => x.key === t.key))) return;
    refreshMeta();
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
    load();
  });

  await load();

  return () => {
    canceled = true;
    loadToken++;
    precheckRunId++;
    if (precheckTimer) { clearTimeout(precheckTimer); precheckTimer = null; }
    document.removeEventListener('bmfm-playfail', onFailEvt);
    document.removeEventListener('bmfm-settings', onSetEvt);
    document.removeEventListener('click', onDocFoldClick);
    document.removeEventListener('keydown', onFoldKeydown);
  };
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
