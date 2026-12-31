// ReplayGain peak is a linear full-scale ratio. Missing or invalid tags leave volume unchanged.
export function effectiveVolume(base, replayGain) {
  const volume = Math.min(1, Math.max(0, Number.isFinite(base) ? base : 0.8));
  const gainDb = replayGain?.trackGainDb;
  const peak = replayGain?.trackPeak;
  if (!Number.isFinite(gainDb) || Math.abs(gainDb) > 30
      || !Number.isFinite(peak) || peak <= 0 || peak > 8) return volume;
  const gain = Math.min(10 ** (gainDb / 20), 1 / peak);
  return Math.min(1, volume * gain);
}
