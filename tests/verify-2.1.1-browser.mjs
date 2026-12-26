/**
 * tests/verify-2.1.1-browser.mjs — 真实浏览器（Edge + Playwright）DOM 级回归：#05 touchcancel 与 #06 歌词按住/松手/跨段跳转
 *
 * 运行：node tests/verify-2.1.1-browser.mjs
 * 依赖：本机 Edge（或 Chrome）+ 任意可用的 playwright-core（找不到时明确跳过并返回 0，避免无依赖环境误报失败）。
 * 完全本地：自带静态服务器与本地静音 WAV 音源，不访问外网；使用真实时钟计时，真实滚动与 DOM 断言。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadPlaywright() {
  const candidates = [
    path.join(ROOT, 'node_modules'),
    'D:/DeepSeek/dsh-bm-trae-connect',
    'D:/DeepSeek/ai-server-video',
  ];
  for (const base of candidates) {
    try {
      const req = createRequire(path.join(base, 'noop.js'));
      return req('playwright-core');
    } catch { /* next */ }
  }
  return null;
}

function findEdge() {
  const p = [
    process.env.BMFM_BROWSER_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  return p.find((x) => fs.existsSync(x)) || null;
}

function makeWav(seconds = 260) {
  const rate = 8000;
  const n = seconds * rate;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  return buf;
}

const pw = loadPlaywright();
const browserBin = findEdge();
if (!pw || !browserBin) {
  console.log(`跳过浏览器 DOM 测试（playwright-core=${!!pw}，浏览器=${browserBin || '未找到'}）`);
  process.exit(0);
}

const wav = makeWav(260);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/fake-audio.wav') {
    const total = wav.length;
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      const start = m ? Number(m[1]) : 0;
      const end = m && m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
      res.writeHead(206, {
        'Content-Type': 'audio/wav',
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': end - start + 1,
      });
      res.end(wav.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': total });
    res.end(wav);
    return;
  }
  if (u.pathname.startsWith('/api/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
    return;
  }
  const safe = path.normalize(path.join(ROOT, decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname)));
  if (!safe.startsWith(ROOT) || !fs.existsSync(safe) || fs.statSync(safe).isDirectory()) {
    res.writeHead(404); res.end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(safe)] || 'application/octet-stream' });
  res.end(fs.readFileSync(safe));
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await pw.chromium.launch({
  executablePath: browserBin,
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
});

let passed = 0;
let failed = 0;
const report = (name, err) => {
  if (err) { failed++; console.error(`  ✘ ${name}\n    ${err.message}`); }
  else { passed++; console.log(`  ✔ ${name}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const context = await browser.newContext({ viewport: { width: 1180, height: 900 }, hasTouch: true });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(origin + '/#/discover', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.bmfm?.player, { timeout: 10000 });

  // 准备本地可控曲目与 80 行歌词（每秒一行，禁用外部歌词与自动翻译请求）
  await page.evaluate(async (origin) => {
    const { store, player } = window.bmfm;
    store.settings.animations = false; // 先关动效做精确滚动断言，跨段测试时再开
    document.documentElement.classList.add('no-anim');
    store.settings.translateLyrics = false;
    const lrc = Array.from({ length: 80 }, (_, i) => `[00:${String(i % 60).padStart(2, '0')}.${i < 60 ? '00' : '00'}]`).map((tag, i) => {
      const sec = i; const mm = String(Math.floor(sec / 60)).padStart(2, '0'); const ss = String(sec % 60).padStart(2, '0');
      return `[${mm}:${ss}.00] 第 ${i + 1} 句歌词`;
    }).join('\n');
    player._loadLyric = async (track) => {
      const lines = Array.from({ length: 200 }, (_, i) => ({ t: i * 1000, text: `第 ${i + 1} 句歌词`, trans: `line ${i + 1}` }));
      player.lyric = { lines, raw: lrc, tlyric: '' };
      player.emit('lyric', player.lyric);
    };
    const track = {
      key: 'local:dom1', id: 'dom1', source: 'local', name: 'DOM测试曲', artist: '测试', duration: 260000,
      extra: { preResolved: { url: origin + '/fake-audio.wav', at: Date.now() } },
    };
    window.__domTrack = track;
    await player.playList([track], 0);
  }, origin);

  // ── #05 playbar 进度条 touchstart → touchcancel 清理 ─────────────────────
  try {
    const r = await page.evaluate(async () => {
      const slider = document.getElementById('seek');
      const plMod = await import('/src/js/core/progressloop.js');
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      // 先让音频真正播放 500ms
      await sleep(500);
      slider.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true }));
      slider.value = '820';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      const duringPreview = slider.value;
      await sleep(300);
      const stillFrozen = slider.value; // 拖动中播放循环不应改写 value
      const wasDragging = plMod.isSeekDragging();
      slider.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true, cancelable: true }));
      const immediatelyFree = !plMod.isSeekDragging();
      await sleep(400);
      const realRatio = (window.bmfm.player.audio.currentTime * 1000) / (window.bmfm.player.audio.duration * 1000 || 40000);
      const afterRatio = Number(slider.value) / 1000;
      // 再拖一次正常松手提交，确认之后仍工作
      slider.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true }));
      slider.value = '500';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      const beforeCommitAudio = window.bmfm.player.audio.currentTime;
      const curVal = slider.value;
      slider.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(200);
      const finalAudioSec = window.bmfm.player.audio.currentTime;
      return { duringPreview, stillFrozen, wasDragging, immediatelyFree, afterRatio, realRatio, beforeCommitAudio, finalAudioSec };
    });
    assert.equal(r.duringPreview, '820');
    assert.equal(r.stillFrozen, '820', '拖动期间冻结不被播放事件覆盖');
    assert.equal(r.wasDragging, true);
    assert.equal(r.immediatelyFree, true, 'touchcancel 立即清除 isSeekDragging');
    assert.ok(Math.abs(r.afterRatio - r.realRatio) < 0.06, `取消后恢复真实进度（ratio=${r.afterRatio.toFixed(3)} vs ${r.realRatio.toFixed(3)}）`);
    assert.ok(Math.abs(r.finalAudioSec - 130) < 2.5 && Math.abs(r.beforeCommitAudio - 130) > 10, `touchcancel 后的第二次拖动可正常 seek 提交（before=${r.beforeCommitAudio} after=${r.finalAudioSec}）`);
    report('#05 播放条 touchcancel 立即解冻并恢复真实进度，后续拖动仍可提交', null);
  } catch (e) { report('#05 播放条 touchcancel', e); }

  // ── #06 打开全屏播放器、展开全文歌词：按住 >4s 不回当前句，松手后 2.5s 才恢复 ──
  try {
    const r = await page.evaluate(async () => {
      const { player, store } = window.bmfm;
      const npMod = await import('/src/js/views/nowplaying.js');
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      npMod.openNowPlaying();
      await sleep(450);
      const box = document.getElementById('npLyrics');
      // 展开全文（如果尚未展开）
      if (!box.classList.contains('is-window') === false) {
        box.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      } else {
        // 当前处于三行窗口模式：点击非跳转区文本展开全文
        const lineEl = box.querySelector('.np-lyric-line, .np-lyric-text') || box;
        lineEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      }
      await sleep(200);

      // 推进音频到第 20 秒，让用户手动滚到顶部附近读第 2 句
      player.audio.currentTime = 20;
      player.seek(20000);
      await sleep(150);

      // 手指按下并触摸，开始按住
      box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 200, clientY: 300 }));
      box.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true }));
      box.scrollTop = 80;
      box.dispatchEvent(new Event('scroll'));

      const samples = [];
      for (let i = 0; i < 8; i++) {
        await sleep(500); // 总计按住 4000ms
        // 模拟按住期间手指微调惯性触发 scroll
        box.dispatchEvent(new Event('scroll'));
        samples.push({ top: box.scrollTop, backVisible: !document.getElementById('npBackToLine').hidden });
      }

      // 松手后 600ms 内：仍在阅读宽限期内，绝不能立刻跳回当前句
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
      await sleep(600);
      const duringGraceTop = box.scrollTop;
      const backVisibleInGrace = !document.getElementById('npBackToLine').hidden;

      // 再过 2600ms（共 3.2s > 2.5s 宽限期）：恢复跟随到当前句
      await sleep(2600);
      const afterGraceTop = box.scrollTop;
      const backHiddenAfter = document.getElementById('npBackToLine').hidden;
      return { samples, duringGraceTop, backVisibleInGrace, afterGraceTop, backHiddenAfter, clientH: box.clientHeight };
    });

    assert.ok(r.samples.every((s) => Math.abs(s.top - 80) <= 2), `按住 4 秒期间 scrollTop 保持手动位置（实测 ${r.samples.map((s) => s.top.toFixed(0)).join(',')}）`);
    assert.ok(r.samples.every((s) => s.backVisible), '按住期间「回到当前句」保持可用');
    assert.ok(Math.abs(r.duringGraceTop - 80) <= 5, `松手后宽限期内（0.6s）仍未抢滚（实测 ${r.duringGraceTop.toFixed(1)}）`);
    assert.equal(r.backVisibleInGrace, true);
    assert.ok(r.backHiddenAfter && Math.abs(r.afterGraceTop - 80) > 80, `松手满 2.5s 宽限期后恢复跟随当前句（实测 ${r.afterGraceTop.toFixed(1)}）`);
    report('#06 歌词按住 4 秒绝不抢滚，松手后安静度过 2.5s 宽限期再恢复跟随', null);
  } catch (e) { report('#06 歌词按住/松手宽限期', e); }

  // ── 跨段跳转直接定位 + 跳转按钮手势清理 + 关闭清理 ───────────────────────
  try {
    const r = await page.evaluate(async () => {
      const { store, player } = window.bmfm;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      store.settings.animations = true; // 开启平滑动效验证「跨段直定位」保护确实生效
      document.documentElement.classList.remove('no-anim');
      const box = document.getElementById('npLyrics');
      // 进入 manual 并滚到最顶端（第 1 句），当前播放句设到第 65 句（相隔 > 4 屏）
      box.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
      player.seek(170000);
      box.scrollTop = 0;
      await sleep(80);
      const startTop = box.scrollTop;
      const btn = document.getElementById('npBackToLine');
      btn.hidden = false;
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const immediateTop = box.scrollTop; // 同一帧内就必须到位（若走平滑 rAF 此时仍在起点附近）
      await sleep(80);
      const laterTop = box.scrollTop;
      return { startTop, immediateTop, laterTop, clientH: box.clientHeight, backHidden: btn.hidden, idx: player.currentLyricIndex(), st: player.audio.currentTime };
    });
    assert.ok(r.startTop < 20);
    assert.ok(r.immediateTop > r.clientH * 4, `距离超过 4 屏时直接落位（立即位置 ${r.immediateTop}，clientH ${r.clientH}，idx=${r.idx} t=${r.st}）`);
    assert.ok(Math.abs(r.laterTop - r.immediateTop) < 2, '落位后不再二次跳动');
    assert.equal(r.backHidden, true);
    report('歌词跨段跳转（>4 屏）直接定位，无长距离高速扫屏', null);
  } catch (e) { report('歌词跨段跳转', e); }

  assert.deepEqual(pageErrors, [], '页面运行期间不应有未捕获异常');
} finally {
  await browser.close();
  server.close();
}

console.log(`\n浏览器 DOM 结果：${passed} 通过，${failed} 失败`);
if (failed) process.exit(1);
