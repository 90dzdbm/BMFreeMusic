export const PLAYBACK_LAYOUTS = {
  classic: '经典',
  flow: '流光',
  vinyl: '黑胶',
  minimal: '极简',
  lyrics: '全屏歌词',
  cassette: '复古磁带',
  landscape: '横屏',
  car: '车载大按钮',
};

export function playbackLayout(value) {
  return Object.prototype.hasOwnProperty.call(PLAYBACK_LAYOUTS, value) ? value : 'classic';
}

const palettes = new Map();
const cacheLimit = 96;

function distance(a, b) {
  return a.reduce((total, component, index) => total + (component - b[index]) ** 2, 0);
}

export function paletteFromPixels(pixels) {
  const buckets = new Map();
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const color = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const chroma = Math.max(...color) - Math.min(...color);
    const key = color.map((component) => component >> 5).join(',');
    const bucket = buckets.get(key) || { score: 0, count: 0, total: [0, 0, 0] };
    bucket.score += 1 + chroma / 255;
    bucket.count++;
    color.forEach((component, index) => { bucket.total[index] += component; });
    buckets.set(key, bucket);
  }
  const ranked = [...buckets.values()].sort((a, b) => b.score - a.score)
    .map(({ total, count }) => total.map((component) => Math.round(component / count)));
  if (!ranked.length) return null;
  const primary = ranked[0];
  const secondary = ranked.find((color) => distance(primary, color) > 7200) || primary;
  return { primary, secondary };
}

function cachedPalette(image) {
  const key = image.currentSrc || image.src;
  if (palettes.has(key)) {
    const palette = palettes.get(key);
    palettes.delete(key);
    palettes.set(key, palette);
    return palette;
  }
  let palette = null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 24;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, 24, 24);
    palette = paletteFromPixels(context.getImageData(0, 0, 24, 24).data);
  } catch { /* An unavailable cover falls back to the current theme. */ }
  palettes.set(key, palette);
  if (palettes.size > cacheLimit) palettes.delete(palettes.keys().next().value);
  return palette;
}

export function applyCoverPalette(layer, palette) {
  for (const name of ['primary', 'secondary']) {
    const value = palette?.[name];
    const property = `--np-${name}-rgb`;
    if (value) layer.style.setProperty(property, value.join(', '));
    else layer.style.removeProperty(property);
  }
}

export function coverPalette(image) {
  return image.naturalWidth > 0 ? cachedPalette(image) : null;
}
