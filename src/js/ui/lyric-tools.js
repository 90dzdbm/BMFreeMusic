import { player } from '../core/player.js';
import { openDialog } from './components.js';
import { toast } from './toast.js';

export function openLyricCalibration() {
  const track = player.current;
  const source = player.lyric.from;
  if (!track || !source || !player.lyric.lines.length) return;
  let offset = player.lyricOffsetMs;
  openDialog({
    title: '校准本曲歌词',
    desc: '正值让歌词延后，负值让歌词提前。',
    bodyHTML: `<div class="np-calibration">
      <output class="np-calibration__value" aria-live="polite"></output>
      <div class="np-calibration__controls">
        <button class="btn btn--outline" data-step="-500">−500 ms</button>
        <button class="btn btn--outline" data-step="-100">−100 ms</button>
        <button class="btn btn--outline" data-step="100">+100 ms</button>
        <button class="btn btn--outline" data-step="500">+500 ms</button>
        <button class="btn btn--text" data-reset>恢复默认</button>
      </div>
    </div>`,
    onMount(dialog) {
      dialog.classList.add('np-calibration-scrim');
      const value = dialog.querySelector('output');
      const paint = () => { value.textContent = `${offset > 0 ? '+' : ''}${offset} ms`; };
      dialog.querySelectorAll('[data-step]').forEach((button) => {
        button.addEventListener('click', () => {
          offset = Math.max(-30000, Math.min(30000, offset + Number(button.dataset.step)));
          paint();
        });
      });
      dialog.querySelector('[data-reset]').addEventListener('click', () => { offset = 0; paint(); });
      paint();
    },
    actions: [
      { label: '取消' },
      { label: '保存本曲', primary: true, onClick: () => {
        if (player.current !== track || player.lyric.from !== source) {
          toast('曲目或歌词已更换，请重新打开校准');
          return;
        }
        player.setLyricOffset(offset);
      } },
    ],
  });
}

export function importLocalLyric(kind = 'original') {
  const track = player.current;
  if (!track) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.lrc,.yrc,.txt,text/plain';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > 512000) { toast('歌词文件须小于 500 KB'); return; }
    const reader = new FileReader();
    reader.addEventListener('error', () => toast('无法读取歌词文件'));
    reader.addEventListener('load', () => {
      if (player.current !== track) { toast('曲目已更换，请重新选择歌词文件'); return; }
      const imported = kind === 'original' ? player.importLyrics(reader.result)
        : player.importLyricCompanion(kind, reader.result);
      toast(imported ? '已导入本曲歌词' : '没有找到可匹配的 LRC 或 YRC 时间戳');
    });
    reader.readAsText(file);
  });
  input.click();
}
