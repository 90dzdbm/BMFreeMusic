/**
 * api/translate.js — Bing 歌词翻译
 *
 * 接口：POST https://edge.microsoft.com/translate/translatetext
 *   ?from=<源语言，留空自动检测>&to=<目标语言>&isEnterpriseClient=false
 *   Content-Type: application/json
 *   body: JSON 字符串数组，如 ["Hello world", "I love you"]
 * 响应：[{ translations: [{ text }] }, ...]，与入参一一对应。
 *
 * 浏览器直连会被 CORS 拦下，统一走本地代理 /api/raw（Android 端是 Java 代理，
 * 已支持透传自定义请求头与 JSON 请求体）。
 */

import { proxyFetch } from './gateway.js';

const ENDPOINT = 'https://edge.microsoft.com/translate/translatetext';
const TARGET = 'zh-Hans';
const BATCH_LINES = 12;   // 每批行数：太多容易超时 / 被限流
const BATCH_CHARS = 900;  // 每批字符上限

function escXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function unescXml(s) {
  return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/**
 * 粗略判断一组歌词是不是外语（需要译成中文）。
 * 假名 / 韩文 / 拉丁 / 西里尔字母占多数，或含假名 → 是；
 * 汉字占绝对多数的中文歌 → 否。
 */
export function lyricNeedsTranslation(lines) {
  const text = (lines || []).map((l) => l.text || '').join(' ');
  if (!text.trim()) return false;
  const han = (text.match(/[\u3400-\u9fff]/g) || []).length;
  const kana = (text.match(/[\u3040-\u30ff]/g) || []).length;
  if (kana >= 3) return true;
  const letters = (text.match(/[A-Za-z\u00c0-\u024f\u0400-\u04ff\uac00-\ud7af]/g) || []).length;
  if (letters < 4) return false;
  return han / (han + letters) < 0.3;
}

async function translateBatch(texts) {
  const url = `${ENDPOINT}?from=&to=${encodeURIComponent(TARGET)}&isEnterpriseClient=false`;
  const res = await proxyFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(texts.map(escXml)),
    timeout: 15000,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Bing 翻译请求失败 (HTTP ${res.status})`);
  }
  let data;
  try {
    data = JSON.parse(res.text);
  } catch {
    throw new Error('Bing 翻译返回了无法解析的内容');
  }
  if (!Array.isArray(data)) throw new Error('Bing 翻译返回格式异常');
  return data.map((item) => {
    const t = item?.translations?.[0]?.text;
    return t ? unescXml(String(t)).trim() : '';
  });
}

/**
 * 把歌词行逐行翻译成中文。返回与 lines 等长的字符串数组（无译文的位置为空串）。
 * 失败抛错，由调用方决定是否静默。
 */
export async function translateLines(lines, { onProgress } = {}) {
  const out = new Array(lines.length).fill('');
  const pending = [];
  lines.forEach((l, i) => {
    const text = String(l.text || '').trim();
    if (text) pending.push({ i, text });
  });
  let done = 0;
  for (let p = 0; p < pending.length;) {
    const batch = [];
    let chars = 0;
    while (p < pending.length && batch.length < BATCH_LINES &&
           (chars === 0 || chars + pending[p].text.length <= BATCH_CHARS)) {
      batch.push(pending[p]);
      chars += pending[p].text.length;
      p++;
    }
    const translated = await translateBatch(batch.map((b) => b.text));
    batch.forEach((b, k) => {
      const t = translated[k] || '';
      // 译文与原文相同（如中文行）就不写入，避免把原文当译文再显示一遍
      if (t && t !== b.text) out[b.i] = t;
    });
    done += batch.length;
    onProgress?.(done, pending.length);
  }
  return out;
}
