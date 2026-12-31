export function measureList(keys, heights, estimate) {
  const offsets = [0];
  const positions = new Map();
  keys.forEach((key, index) => {
    positions.set(key, index);
    offsets.push(offsets[index] + (heights.get(key) || estimate));
  });
  return { offsets, positions, totalHeight: offsets[keys.length] };
}

export function visibleWindow({ offsets, totalHeight }, scroll, viewport) {
  const count = offsets.length - 1;
  const rowAt = (position) => {
    let low = 0;
    let high = count;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (offsets[mid + 1] <= position) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  const start = rowAt(Math.max(0, scroll - viewport));
  const end = Math.min(count, rowAt(scroll + 2 * viewport) + 1);
  return { start, end, before: offsets[start], after: totalHeight - offsets[end] };
}
