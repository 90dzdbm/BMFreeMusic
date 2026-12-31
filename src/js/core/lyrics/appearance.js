export const LYRIC_CHOICES = {
  npLyricFont: ['字体', { system: '系统默认', serif: '衬线', mono: '等宽' }],
  npLyricWeight: ['粗细', { normal: '常规', bold: '加粗' }],
  npLyricSpacing: ['行距', { normal: '常规', wide: '宽松' }],
  npLyricAlign: ['对齐', { auto: '随布局', start: '左对齐', center: '居中' }],
  npLyricBackground: ['背景透明度', { clear: '透明', subtle: '半透明', solid: '不透明' }],
};

export const LYRIC_VISIBILITY = {
  npLyricOriginal: '原文',
  npLyricTranslation: '译文',
  npLyricRomanization: '罗马音',
};

export function lyricChoice(settings, name) {
  const options = LYRIC_CHOICES[name][1];
  const value = settings[name];
  return Object.prototype.hasOwnProperty.call(options, value) ? value : Object.keys(options)[0];
}
