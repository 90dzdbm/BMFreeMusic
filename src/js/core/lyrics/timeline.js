const lrcTag = '\\d{1,3}:\\d{1,2}(?:[.:]\\d{1,3})?';

function lrcMs(tag) {
  const parts = tag.split(/[.:]/);
  const seconds = Number(parts[1]);
  return seconds < 60 ? Number(parts[0]) * 60000 + seconds * 1000 +
    Number((parts[2] || '').padEnd(3, '0')) : NaN;
}

function parseEnhanced(text, startMs) {
  const pattern = new RegExp('<(' + lrcTag + ')>', 'g');
  const words = [];
  let index = 0;
  let start = startMs;
  let hit;
  while ((hit = pattern.exec(text))) {
    const part = text.slice(index, hit.index);
    if (part && Number.isFinite(start)) words.push({ startMs: start, text: part });
    index = pattern.lastIndex;
    start = lrcMs(hit[1]);
  }
  if (!index) return { text: text.trim(), words };
  const tail = text.slice(index);
  if (tail && Number.isFinite(start)) words.push({ startMs: start, text: tail });
  return { text: text.replace(pattern, '').trim(), words };
}

function yrcRow(line) {
  const header = /^\[(\d+),(\d+)\]/.exec(line);
  if (!header) return null;
  const startMs = Number(header[1]);
  const endMs = startMs + Number(header[2]);
  const body = line.slice(header[0].length);
  const tag = /\((\d+),(\d+),\d+\)([^]*?)(?=\(\d+,\d+,\d+\)|$)/g;
  const words = [];
  let hit;
  while ((hit = tag.exec(body))) {
    if (hit[3]) words.push({ startMs: Number(hit[1]), endMs: Number(hit[1]) + Number(hit[2]), text: hit[3] });
  }
  return { startMs, endMs, words, text: (words.length ? words.map((word) => word.text).join('') : body).trim() };
}

export function parseLyricTimeline(input) {
  const text = String(input || '');
  const embeddedOffset = Number(/^\[offset:([+-]?\d+)\]/im.exec(text)?.[1]) || 0;
  const lrc = new RegExp('^\\[(' + lrcTag + ')\\]');
  const rows = [];
  for (const raw of text.split(/\r?\n/)) {
    let remaining = raw.trim();
    const yrc = yrcRow(remaining);
    if (yrc) {
      rows.push(yrc);
      continue;
    }
    const times = [];
    let hit;
    while ((hit = lrc.exec(remaining))) {
      const time = lrcMs(hit[1]);
      if (Number.isFinite(time)) times.push(time);
      remaining = remaining.slice(hit[0].length);
    }
    if (!times.length) continue;
    const parsed = parseEnhanced(remaining, times[0]);
    for (const startMs of times) {
      const shift = startMs - times[0];
      rows.push({ startMs, text: parsed.text, words: parsed.words.map((word) => ({ ...word, startMs: word.startMs + shift })) });
    }
  }

  const sorted = rows.filter((row) => Number.isSafeInteger(row.startMs) && row.text)
    .sort((a, b) => a.startMs - b.startMs);
  const unique = [];
  for (const row of sorted) {
    const before = unique[unique.length - 1];
    if (before?.startMs === row.startMs) {
      if (!before.words.length && row.words.length) unique[unique.length - 1] = row;
    } else unique.push(row);
  }
  return unique.map((row, index) => {
    const startMs = Math.max(0, row.startMs - embeddedOffset);
    const endMs = row.endMs > row.startMs ? Math.max(startMs, row.endMs - embeddedOffset)
      : unique[index + 1] ? Math.max(startMs, unique[index + 1].startMs - embeddedOffset) : null;
    const words = row.words.filter((word) => Number.isSafeInteger(word.startMs) &&
      word.startMs >= row.startMs && (endMs === null || word.startMs - embeddedOffset < endMs));
    // Keep the source text order. Invalid word timing falls back to line-level display.
    const ordered = words.length === row.words.length &&
      words.every((word, i) => !i || word.startMs >= words[i - 1].startMs);
    return {
      startMs, endMs, t: startMs, text: row.text, translation: '', romanization: '',
      words: ordered ? words.map((word, i) => {
        const start = Math.max(startMs, word.startMs - embeddedOffset);
        const next = words[i + 1] ? Math.max(start, words[i + 1].startMs - embeddedOffset) : endMs;
        const explicitEnd = word.endMs > word.startMs ? word.endMs - embeddedOffset : null;
        const end = explicitEnd === null ? next : Math.min(explicitEnd, next ?? explicitEnd);
        return { startMs: start, endMs: end === null ? null : Math.max(start, end), text: word.text };
      }) : [],
    };
  });
}

export function lyricClock(positionMs, offsetMs) {
  return positionMs - offsetMs;
}

export function currentLyricLine(lines, timestampMs) {
  let left = 0;
  let right = lines.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if ((lines[middle].startMs ?? lines[middle].t) <= timestampMs) left = middle + 1;
    else right = middle;
  }
  return left - 1;
}
