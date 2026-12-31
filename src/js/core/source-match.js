import { toSimplified } from './ranking.js';

function matchText(value) {
  return toSimplified(String(value || '').normalize('NFKC')).toLowerCase()
    .replace(/[\s\-_·・,，.。、/\\|:：!！?？'‘’"“”]+/g, '');
}

function artistNames(track) {
  if (track.extra?.artistUnknown) return [];
  return String(track.artist || '').split(/[\/、,，;；&]+/)
    .map(matchText).filter((name) => name && !/^(未知歌手|未知艺人|unknown|(?:b站)?up主)$/.test(name))
    .sort();
}

export function matchingDuration(actual, expected) {
  return Number.isFinite(actual) && Number.isFinite(expected) && actual > 0 && expected > 0 &&
    Math.abs(actual - expected) <= Math.min(12000, Math.max(2000, expected * 0.04));
}

export function matchesSourceTrack(candidate, original, actualDuration) {
  const name = matchText(original.name);
  if (!name || matchText(candidate.name) !== name || candidate.extra?.biliBad || original.extra?.biliBad) return false;
  const artists = artistNames(original);
  if (!artists.length || artists.join('/') !== artistNames(candidate).join('/')) return false;
  if (candidate.duration > 0 && original.duration > 0 &&
      !matchingDuration(Number(candidate.duration), Number(original.duration))) return false;
  if (actualDuration === undefined) return true;
  return matchingDuration(Number(actualDuration || candidate.duration), Number(original.duration));
}
