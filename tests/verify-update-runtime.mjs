// Android update runtime checks with an in-memory DOM and native bridge.
import assert from 'node:assert/strict';

/* ---------- 最小 DOM 垫片 ---------- */
const registry = new Map();

class El {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this._text = '';
    this._classes = new Set();
    this.dataset = {};
    this.attributes = {};
    this.listeners = {};
    this.hidden = false;
    this.parentNode = null;
    this._removed = false;
    this._id = '';
    const props = {};
    this.style = {
      setProperty(k, v) { props[k] = String(v); },
      getPropertyValue(k) { return props[k] || ''; },
    };
  }
  get id() { return this._id; }
  set id(v) { this._id = String(v); if (v) registry.set(String(v), this); }
  get className() { return [...this._classes].join(' '); }
  set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get classList() {
    const set = this._classes;
    return {
      add: (...c) => c.forEach((x) => set.add(x)),
      remove: (...c) => c.forEach((x) => set.delete(x)),
      contains: (c) => set.has(c),
      toggle: (c, force) => {
        if (force === undefined) { set.has(c) ? set.delete(c) : set.add(c); } else if (force) set.add(c); else set.delete(c);
      },
    };
  }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get innerHTML() { return this._html || ''; }
  set innerHTML(v) {
    this._html = String(v);
    this.children = [];
    for (const [, tag, className] of this._html.matchAll(/<(\w+) class="(taskbar__\w+|dialog__actions)"/g)) {
      const child = new El(tag);
      child.className = className;
      this.appendChild(child);
    }
    if (/^\s*<svg[\s>]/i.test(this._html)) this.appendChild(new El('svg'));
  }
  get firstElementChild() { return this.children[0] || null; }
  get isConnected() { return !this._removed; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  append(...cs) { cs.forEach((c) => c.appendChild ? this.appendChild(c) : null); }
  insertBefore(child) { this.prepend(child); return child; }
  prepend(...cs) { cs.reverse().forEach((c) => { c.parentNode = this; this.children.unshift(c); }); }
  replaceChildren(...cs) { this.children = []; this._text = ''; cs.forEach((c) => this.appendChild(c)); }
  remove() {
    if (this.parentNode) {
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
    }
    this._removed = true;
    if (this._id) registry.delete(this._id);
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) {
    const arr = this.listeners[type] || [];
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  }
  click() { (this.listeners.click || []).forEach((fn) => fn({})); }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  querySelector(sel) { for (const el of this.walk()) if (matches(el, sel)) return el; return null; }
  querySelectorAll(sel) { const out = []; for (const el of this.walk()) if (matches(el, sel)) out.push(el); return out; }
}

function matches(el, sel) {
  return String(sel).split(',').map((s) => s.trim()).some((one) => {
    if (one.startsWith('.')) return el._classes.has(one.slice(1));
    if (one.startsWith('#')) return el.id === one.slice(1);
    return el.tagName === one.toUpperCase();
  });
}

const documentElement = new El('html');
globalThis.document = {
  readyState: 'complete',
  documentElement,
  body: new El('body'),
  createElement: (t) => new El(t),
  createElementNS: (_ns, t) => new El(t),
  getElementById: (id) => registry.get(id) || null,
  addEventListener() {},
  removeEventListener() {},
  querySelector: () => null,
};
globalThis.window = globalThis;
globalThis.localStorage = {
  _m: new Map(),
  getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
  setItem(k, v) { this._m.set(k, String(v)); },
  removeItem(k) { this._m.delete(k); },
};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });


for (const id of ['modalHost', 'toastHost']) {
  const host = document.createElement('div');
  host.id = id;
  document.body.appendChild(host);
}

const apkUrl = 'https://github.com/90dzdbm/BMFreeMusic/releases/download/v3.0.1/BMFreeMusic-3.0.1.apk';
let manifest = { version: '3.0.0', versionCode: 300, apk: apkUrl };
let requests = 0;
globalThis.fetch = async () => {
  requests++;
  return { status: 200, ok: true, headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(manifest) };
};
const downloads = [];
globalThis.BMFMAndroid = { updateApk: (url, filename) => downloads.push({ url, filename }) };

const { initUpdateCheck, runUpdateCheck } = await import('../src/js/api/update.js');
const first = runUpdateCheck({ silent: true });
assert.equal(runUpdateCheck({ silent: true }), first, '同时检查应共享同一次任务');
assert.equal((await first).status, 'current');
assert.equal(document.getElementById('modalHost').children.length, 0);
const checked = requests;

const originalTimeout = globalThis.setTimeout;
let scheduled = 0;
globalThis.setTimeout = () => { scheduled++; };
try { initUpdateCheck(); } finally { globalThis.setTimeout = originalTimeout; }
assert.equal(scheduled, 0, '近期成功检查后跳过启动检查');
assert.equal(requests, checked);

manifest = { version: '3.0.1', versionCode: 301, apk: apkUrl };
assert.equal((await runUpdateCheck({ silent: true })).status, 'available');
assert.ok(requests > checked, '手动检查可跳过启动间隔');
const update = document.getElementById('modalHost').querySelectorAll('button')
  .find((button) => button.textContent === '立即更新');
assert.ok(update);
update.click();
assert.deepEqual(downloads, [{ url: apkUrl, filename: 'BMFreeMusic-3.0.1.apk' }]);
assert.equal(globalThis.__bmfmUpdateTask.title, '正在下载更新');
console.log('Android 更新运行期验证通过');
