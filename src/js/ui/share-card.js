import { openDialog } from './components.js';
import { download } from '../core/util.js';
import { toast } from './toast.js';

function drawCard(canvas, text) {
  const ctx = canvas.getContext('2d');
  ctx.font = '42px Georgia, "Microsoft YaHei", serif';
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const char of paragraph) {
      if (line && ctx.measureText(line + char).width > 790) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
    lines.push(line);
  }
  canvas.width = 960;
  canvas.height = Math.max(540, 240 + lines.length * 62);
  const background = ctx.createLinearGradient(0, 0, 960, canvas.height);
  background.addColorStop(0, '#292443');
  background.addColorStop(1, '#131e2b');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ffca9a';
  ctx.fillRect(84, 78, 50, 4);
  ctx.font = '42px Georgia, "Microsoft YaHei", serif';
  ctx.fillStyle = '#fff7eb';
  lines.forEach((line, index) => ctx.fillText(line, 84, 164 + index * 62, 790));
  ctx.font = '22px sans-serif';
  ctx.fillStyle = '#ded8ea';
  ctx.fillText('BM Free Music', 84, canvas.height - 62);
}

async function saveCard(canvas) {
  const android = window.BMFMAndroid;
  const desktop = window.bmfmDesktop;
  if (desktop) {
    const result = await desktop.saveShareCard(canvas.toDataURL('image/png').split(',')[1]);
    if (result === 'cancelled') return null;
    if (result !== 'saved') throw new Error('无法保存图片');
    return { message: '已保存图片' };
  }
  if (android) {
    if (typeof android.saveShareCard !== 'function') throw new Error('当前版本无法保存图片');
    const payload = canvas.toDataURL('image/png').split(',')[1];
    const result = JSON.parse(android.saveShareCard(payload));
    if (!result.ok) throw new Error('无法保存图片');
    return { message: '已保存至 ' + result.path };
  }
  const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!png) throw new Error('无法生成 PNG');
  download(`BMFreeMusic-card-${Date.now()}.png`, png, 'image/png');
  return { message: '已开始下载图片' };
}

export function openShareCard() {
  return openDialog({
    title: '制作文字分享卡片',
    desc: '输入你自己的文字，预览后保存为 PNG。',
    bodyHTML: `<label>卡片文字
      <textarea class="input" rows="4" maxlength="280" data-card-text></textarea>
    </label>
    <canvas data-card-preview width="960" height="540" aria-label="卡片预览" style="display:block;width:100%;border-radius:12px;margin-top:12px"></canvas>`,
    onMount(el) {
      el.classList.add('np-calibration-scrim');
      const input = el.querySelector('[data-card-text]');
      const canvas = el.querySelector('[data-card-preview]');
      const update = () => {
        const text = input.value.trim();
        canvas.hidden = !text || text.split('\n').length > 12;
        if (!canvas.hidden) drawCard(canvas, text);
      };
      input.addEventListener('input', update);
      update();
    },
    actions: [
      { label: '取消' },
      { label: '保存 PNG', primary: true, onClick: async ({ dialog, button }) => {
        const canvas = dialog.querySelector('[data-card-preview]');
        if (canvas.hidden) { toast('请输入卡片文字，最多 12 行。'); return false; }
        button.disabled = true;
        try {
          const result = await saveCard(canvas);
          if (!result) return false;
          toast(result.message);
        } catch { toast('无法保存图片，请重试。'); return false; }
        finally { button.disabled = false; }
      } },
    ],
  });
}
