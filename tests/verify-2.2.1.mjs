/**
 * tests/verify-2.2.1.mjs — v2.2.1 行内音源栏布局回归
 *
 * 运行：node tests/verify-2.2.1.mjs
 * 覆盖：搜索行音源只排一列不换行、洛雪链路折叠成单颗「洛雪音源」按钮、
 *       点开用菜单列出各条洛雪链路、行内音源栏样式契约。纯静态检查，不联网。
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const search = fs.readFileSync(path.join(ROOT, 'src/js/views/search.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'src/css/components.css'), 'utf8');

let passed = 0;
const failures = [];
function test(label, fn) {
  try {
    fn();
    passed++;
    console.log('  PASS  ' + label);
  } catch (e) {
    failures.push({ label, err: e });
    console.error('  FAIL  ' + label + '\n        ' + (e.stack || e.message));
  }
}

test('<track__sources> 单列不换行（nowrap + 横向滚动且隐藏滚动条）', () => {
  const block = css.slice(css.indexOf('.track__sources {'), css.indexOf('.src-chip {'));
  assert.match(block, /flex-wrap:\s*nowrap/);
  assert.match(block, /overflow-x:\s*auto/);
  assert.match(block, /scrollbar-width:\s*none/);
  assert.match(css, /\.track__sources > \* \{\s*flex:\s*0 0 auto/);
});

test('洛雪链路折叠成单颗「洛雪音源」按钮，不再逐条铺开展示', () => {
  assert.match(search, /data-lx-open="1"/);
  assert.match(search, /洛雪音源<span class="src-chip__count">/);
  assert.doesNotMatch(search, /data-lx-pick=/);
  // 只有一处生成洛雪入口，保证一行只有一颗
  assert.equal((search.match(/data-lx-open="1"/g) || []).length, 1);
});

test('点开「洛雪音源」用菜单列出各条洛雪链路（含自动选择）', () => {
  const at = search.indexOf("closest('[data-lx-open]')");
  assert.ok(at > 0, '缺少 data-lx-open 点击处理');
  const handler = search.slice(at, at + 1400);
  assert.match(handler, /openMenu\(/);
  assert.match(handler, /自动选择/);
  assert.match(handler, /playWithLx\(idx, lx\.id, openEl\)/);
});

test('指定洛雪链路播放仍写入 _lxId 并标记当前角标', () => {
  assert.match(search, /function playWithLx\(idx, lxId, chipEl\)/);
  assert.match(search, /_lxId: lxId/);
  assert.match(search, /is-playing-lx/);
});

console.log('');
if (failures.length) {
  console.error('结果：' + passed + ' 通过，' + failures.length + ' 失败');
  process.exit(1);
}
console.log('结果：' + passed + ' 通过，0 失败');
