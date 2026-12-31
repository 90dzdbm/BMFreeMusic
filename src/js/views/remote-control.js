import { player, playbackSession } from '../core/player.js';
import { store } from '../core/store.js';
import { identifyHandoffQueue } from '../core/sync/local-identity.js';
import { createHandoffReceiver, createHandoffSource } from '../core/sync/handoff.js';
import { remoteClient } from '../platform/remote-client.js';
import { esc } from '../core/util.js';
import { readRemoteQr, scanRemoteQr } from '../platform/remote-qr.js';

export function renderRemoteControl(root) {
  root.innerHTML = `
    <div class="view">
      <div class="view-head"><div class="view-head__text"><h1>控制电脑</h1></div></div>
      <a class="btn btn--text" href="#/settings" data-link>返回设置</a>
      <div class="settings-group">
        <div class="setting-row" id="rc-status" role="status"></div>
        <div class="setting-row" id="rc-pair">
          <label>电脑配对邀请 <textarea id="rc-invite" rows="3"></textarea></label>
          <button class="btn btn--outline" id="rc-scan" hidden>打开相机扫码</button>
          <video id="rc-video" playsinline muted hidden aria-label="二维码扫描预览" style="width:100%;max-width:320px"></video>
          <label>读取二维码图片 <input type="file" id="rc-qr-file" accept="image/*"></label>
          <label>本机名称 <input id="rc-name" maxlength="80" value="Android 手机"></label>
          <button class="btn btn--filled" id="rc-claim">发送配对请求</button>
        </div>
        <div class="setting-row">
          <button class="btn btn--filled" id="rc-confirm" hidden>电脑已确认，连接</button>
          <button class="btn btn--outline" id="rc-disconnect" hidden>断开</button>
        </div>
      </div>
      <div class="settings-group" id="rc-controls" hidden>
        <div class="settings-group__head" id="rc-current"></div>
        <div class="setting-row">
          <button class="btn btn--outline" data-command="previous">上一首</button>
          <button class="btn btn--filled" id="rc-play" data-command="play">播放</button>
          <button class="btn btn--outline" data-command="next">下一首</button>
        </div>
        <div class="setting-row">
          <label>进度 <input type="range" id="rc-seek" min="0" step="1000"></label>
          <label>音量 <input type="range" id="rc-volume" min="0" max="1" step="0.05"></label>
        </div>
        <div class="setting-row">
          <button class="btn btn--outline" id="rc-handoff">接力到本机</button>
          <button class="btn btn--outline" id="rc-send-handoff">将本机播放接力到电脑</button>
          <button class="btn btn--outline" id="rc-handoff-cancel" hidden>取消准备</button>
          <button class="btn btn--outline" id="rc-handoff-retry" hidden>重试接力确认</button>
        </div>
        <div class="setting-row" id="rc-file" hidden>
          <span id="rc-file-status" role="status"></span>
          <button class="btn btn--outline" id="rc-file-pick">选择要发送的文件</button>
          <button class="btn btn--filled" id="rc-file-send" hidden>发送</button>
          <button class="btn btn--outline" id="rc-file-cancel" hidden>取消</button>
        </div>
        <div class="settings-group__head">电脑队列</div>
        <div id="rc-queue"></div>
        <div class="setting-row">
          <button class="btn btn--outline" id="rc-prev-page">上一页</button>
          <span id="rc-page" role="status"></span>
          <button class="btn btn--outline" id="rc-next-page">下一页</button>
        </div>
      </div>
    </div>`;
  const q = (selector) => root.querySelector(selector);
  const status = q('#rc-status');
  const controls = q('#rc-controls');
  const source = createHandoffSource({ snapshot: playbackSession.getSnapshot, pause: () => playbackSession.pause() });
  let outbound = null;
  const bridge = window.BMFMAndroid;
  let file = null;
  let sendingFile = null;
  let fileTimer;
  let picking = false;
  const setFileStatus = (text) => { q('#rc-file-status').textContent = text; };
  const finishFile = () => {
    sendingFile = null;
    clearTimeout(fileTimer);
    q('#rc-file-pick').disabled = false;
    q('#rc-file-cancel').hidden = true;
    q('#rc-file-send').hidden = true;
  };
  const cancelFile = () => {
    const id = sendingFile?.id;
    bridge.cancelRemoteFile?.();
    if (id) void remoteClient.file('cancel', { id });
    finishFile();
    file = null;
  };
  window.__bmfmRemoteFileSelected = (selected) => {
    picking = false;
    if (stopped) return;
    file = selected?.bytes > 0 ? selected : null;
    q('#rc-file-pick').disabled = false;
    q('#rc-file-send').hidden = !file;
    setFileStatus(file ? `${file.name} · ${file.bytes} 字节` : '未选择可发送文件');
  };
  window.__bmfmRemoteFileProgress = (bytes) => {
    if (sendingFile && !stopped) setFileStatus(`${sendingFile.name} · 已发送 ${bytes}/${sendingFile.bytes} 字节`);
  };
  window.__bmfmRemoteFileResponse = (response) => {
    if (!sendingFile || stopped) return;
    setFileStatus(response.data?.phase === 'saved' ? '电脑已校验并保存文件' : '传输未完成');
    finishFile();
  };
  q('#rc-file-pick').addEventListener('click', () => {
    if (picking || sendingFile) return;
    picking = true;
    q('#rc-file-pick').disabled = true;
    q('#rc-file-send').hidden = true;
    bridge.pickRemoteFile();
  });
  q('#rc-file-cancel').addEventListener('click', () => {
    cancelFile();
    setFileStatus('文件传输已取消');
  });
  q('#rc-file-send').addEventListener('click', async () => {
    if (!file || sendingFile) return;
    const id = 'file-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    const offered = { ...file, id };
    sendingFile = offered;
    q('#rc-file-send').hidden = true;
    q('#rc-file-pick').disabled = true;
    const result = await remoteClient.file('offer', offered);
    if (sendingFile !== offered || stopped) {
      if (result.data?.phase === 'pending') void remoteClient.file('cancel', { id });
      return;
    }
    if (result.data?.phase !== 'pending') {
      setFileStatus('电脑暂时无法接收该文件');
      finishFile();
      return;
    }
    q('#rc-file-cancel').hidden = false;
    setFileStatus('等待电脑选择保存位置');
    const deadline = Date.now() + 120000;
    const poll = async () => {
      if (sendingFile !== offered || stopped) return;
      const state = await remoteClient.file('status', { id });
      if (sendingFile !== offered || stopped) return;
      if (state.data?.phase === 'ready' && remoteClient.uploadFile({ id, bytes: offered.bytes })) {
        setFileStatus('正在发送文件');
      } else if (state.data?.phase === 'pending' && Date.now() < deadline) {
        fileTimer = setTimeout(poll, 1000);
      } else {
        cancelFile();
        setFileStatus('电脑未接受或连接已断开');
      }
    };
    fileTimer = setTimeout(poll, 1000);
  });

  const receiver = createHandoffReceiver({
    prepare: (offer, signal) => player.prepareHandoff(offer, signal),
    start: (staged, final) => player.startHandoff(staged, final),
    ready: async (transferId) => {
      q('#rc-handoff-cancel').hidden = true;
      const result = await remoteClient.handoff('ready', { transferId });
      if (result.status !== 200 || !result.data) throw new Error('无法确认电脑暂停，请检查原设备播放状态');
      return result.data;
    },
    finish: async (transferId) => {
      const result = await remoteClient.handoff('finish', { transferId });
      return result.status === 200 && result.data?.accepted === true;
    },
  });
  const seek = q('#rc-seek');
  const volume = q('#rc-volume');
  const rows = q('#rc-queue');
  let snapshot = null;
  let offset = 0;
  let stopped = false;
  let busy = false;
  let closeScanner = null;
  const scanner = q('#rc-scan');
  const stopScanner = () => {
    closeScanner?.();
    closeScanner = null;
    scanner.textContent = '打开相机扫码';
  };
  const visibility = () => { if (document.hidden) stopScanner(); };
  scanner.hidden = !navigator.mediaDevices?.getUserMedia || !window.BMFMAndroid.armRemoteCamera;
  scanner.addEventListener('click', () => {
    if (closeScanner) { stopScanner(); return; }
    scanner.textContent = '停止扫码';
    closeScanner = scanRemoteQr(q('#rc-video'), (value) => {
      stopScanner();
      q('#rc-invite').value = value;
      render('已读取邀请，请核对后发送配对请求');
    }, (error) => {
      stopScanner();
      render(error);
    });
  });
  document.addEventListener('visibilitychange', visibility);

  function render(message = '') {
    if (stopped) return;
    const { device, pairing } = remoteClient;
    status.textContent = message || (device ? `控制 ${device.name} · ${snapshot ? '已连接' : '离线'}`
      : pairing ? `请在 ${pairing.name} 确认配对` : '粘贴电脑生成的邀请后发起配对');
    q('#rc-pair').hidden = !!device || !!pairing;
    q('#rc-confirm').hidden = !pairing;
    q('#rc-disconnect').hidden = !device && !pairing;
    controls.hidden = !device || !snapshot;
    q('#rc-file').hidden = !bridge.pickRemoteFile;
    if (!snapshot) return;
    q('#rc-current').textContent = snapshot.current?.name || '电脑未在播放';
    q('#rc-handoff').disabled = !snapshot.current || !q('#rc-handoff-retry').hidden;
    q('#rc-send-handoff').disabled = !player.current;
    const play = q('#rc-play');
    play.dataset.command = snapshot.intent === 'play' ? 'pause' : 'play';
    play.textContent = play.dataset.command === 'pause' ? '暂停' : '播放';
    if (document.activeElement !== seek) {
      seek.max = snapshot.durationMs || 0;
      seek.value = snapshot.positionMs;
    }
    seek.disabled = !snapshot.durationMs;
    if (document.activeElement !== volume) volume.value = snapshot.volume;
    q('#rc-prev-page').disabled = offset === 0;
    q('#rc-next-page').disabled = snapshot.nextOffset == null;
    q('#rc-page').textContent = snapshot.queue.length
      ? `第 ${offset + 1}–${offset + snapshot.queue.length} 首` : '队列为空';
    const html = snapshot.queue.map(({ name, artist, entryId }) => `
      <div class="setting-row">
        <button class="btn btn--text" data-entry="${esc(entryId)}"
          ${entryId === snapshot.entryId ? 'aria-current="true"' : ''}>${esc(name)} ${esc(artist)}</button>
      </div>`).join('');
    if (rows.dataset.rendered !== html) {
      rows.innerHTML = html;
      rows.dataset.rendered = html;
    }
  }

  async function run(work) {
    if (busy || stopped) return;
    busy = true;
    try { await work(); }
    catch { render('遥控操作失败'); }
    finally { busy = false; }
  }

  async function refresh(targetOffset = offset) {
    if (!remoteClient.device) return;
    let result = await remoteClient.snapshot(targetOffset);
    if (result.status === 200 && targetOffset > 0 && (
      !result.data.queue.length || (snapshot && (
        result.data.sessionId !== snapshot.sessionId || result.data.queueRevision !== snapshot.queueRevision
      ))
    )) {
      targetOffset = 0;
      result = await remoteClient.snapshot();
    }
    offset = targetOffset;
    snapshot = result.status === 200 ? result.data : null;
    render(result.status === 401 ? '配对已失效，请断开后重新配对' : '');
  }

  const command = (type, options = {}) => run(async () => {
    if (!snapshot) return;
    const result = await remoteClient.command(snapshot, type, options);
    if (result.status === 200 && offset > 0) {
      await refresh();
      if (!result.data.accepted) render('电脑状态已变化，请重新操作');
    } else {
      snapshot = result.status === 200 ? result.data.snapshot : null;
      render(result.status === 200 && !result.data.accepted ? '电脑状态已变化，请重新操作' : '');
    }
  });

  q('#rc-qr-file').addEventListener('change', (event) => run(async () => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const invitation = await readRemoteQr(file);
      if (!stopped) q('#rc-invite').value = invitation;
      render('已读取邀请，请核对后发送配对请求');
    } catch (error) { render(error.message); }
  }));
  q('#rc-claim').addEventListener('click', () => run(async () => {
    stopScanner();
    const result = await remoteClient.claim(q('#rc-invite').value, q('#rc-name').value.trim());
    if (result.status === 200) q('#rc-invite').value = '';
    render(result.status === 200 ? '' : '邀请无法连接或已失效');
  }));
  q('#rc-confirm').addEventListener('click', () => run(async () => {
    const result = await remoteClient.finish();
    if (result.status === 200) await refresh();
    else render('等待电脑确认，或断开后重新获取邀请');
  }));
  q('#rc-disconnect').addEventListener('click', () => run(async () => {
    cancelFile();
    remoteClient.disconnect();
    snapshot = null;
    offset = 0;
    render();
  }));
  controls.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (button?.dataset.command) void command(button.dataset.command);
    if (button?.dataset.entry && snapshot) void command('select', {
      targetEntryId: button.dataset.entry, targetQueueRevision: snapshot.queueRevision,
    });
  });
  q('#rc-handoff').addEventListener('click', () => run(async () => {
    if (!snapshot?.current) return;
    render('正在准备接力…');
    const offer = await remoteClient.handoff('offer', {
      sessionId: snapshot.sessionId, entryId: snapshot.entryId, expectedRevision: snapshot.revision,
    });
    if (offer.status !== 200 || !offer.data) {
      render('电脑无法提供接力，请刷新播放状态后重试');
      return;
    }
    if (stopped) {
      void remoteClient.handoff('cancel', { transferId: offer.data.transferId });
      return;
    }
    q('#rc-handoff-cancel').hidden = false;
    try {
      await receiver.accept(offer.data);
      await refresh();
      render('已接力到本机');
    } catch (error) {
      if (error.message === 'HANDOFF_CONFIRMATION_PENDING') {
        q('#rc-handoff-retry').hidden = false;
        render('本机已接力，等待电脑确认');
      } else {
        void remoteClient.handoff('cancel', { transferId: offer.data.transferId });
        render('接力未完成，请在电脑确认播放状态');
      }
    } finally { q('#rc-handoff-cancel').hidden = true; }
  }));
  q('#rc-send-handoff').addEventListener('click', () => run(async () => {
    if (!player.current) return;
    const { queue, queueEntryIds, settings } = store.state;
    const before = playbackSession.getSnapshot();
    render('正在核对本机曲目…');
    const identifiedQueue = await identifyHandoffQueue(queue, queueEntryIds.indexOf(before.entryId));
    if (stopped) return;
    const session = playbackSession.getSnapshot();
    if (session.entryId !== before.entryId || session.queueRevision !== before.queueRevision) {
      render('本机播放队列已变化，请重新发起接力');
      return;
    }
    const offer = source.offer({ session, queue: identifiedQueue, queueEntryIds, settings });
    if (new Blob([JSON.stringify(offer)]).size > 8192) {
      source.cancel(offer.transferId);
      render('本机队列太长，请缩短队列后接力');
      return;
    }
    const transfer = { offer, cancelled: false, paused: false };
    outbound = transfer;
    q('#rc-handoff-cancel').hidden = false;
    render('等待电脑确认接力…');
    const id = offer.transferId;
    const payload = { transferId: id };
    const withdraw = () => remoteClient.handoff('withdraw', payload);
    try {
      const pushed = await remoteClient.handoff('push', offer);
      if (pushed.status !== 200 || !pushed.data?.accepted) {
        render('电脑暂时无法接收接力');
        return;
      }
      while (!transfer.cancelled && !stopped && Date.now() < offer.expiresAt) {
        const status = await remoteClient.handoff('status', payload);
        if (transfer.cancelled || stopped) break;
        if (status.status !== 200) {
          render('电脑已断开，本机保持原播放状态');
          return;
        }
        const phase = status.data?.phase;
        if (phase === 'ready') {
          q('#rc-handoff-cancel').hidden = true;
          const final = await source.ready(id);
          transfer.paused = true;
          const commit = await remoteClient.handoff('commit', final);
          let outcome = commit.data?.phase;
          if (outcome !== 'completed' && outcome !== 'unavailable') {
            for (let attempt = 0; attempt < 5; attempt++) {
              await new Promise((resolve) => setTimeout(resolve, 500));
              const check = await remoteClient.handoff('status', payload);
              outcome = check.data?.phase;
              if (outcome === 'completed' || outcome === 'unavailable') break;
            }
          }
          if (outcome === 'completed') {
            source.finish(id);
            await refresh();
            render('已接力到电脑');
          } else {
            render('电脑未确认起播。本机已暂停，请先确认电脑状态再继续播放。');
          }
          return;
        }
        if (!['approval', 'preparing'].includes(phase)) {
          render('电脑未能接收，本机保持原播放状态');
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      render('接力已取消或过期，本机保持原播放状态');
    } finally {
      if (!transfer.paused) {
        source.cancel(id);
        void withdraw();
      }
      outbound = null;
      q('#rc-handoff-cancel').hidden = true;
    }
  }));
  q('#rc-handoff-cancel').addEventListener('click', () => {
    if (outbound && !outbound.paused) outbound.cancelled = true;
    else if (receiver.cancel()) q('#rc-handoff-cancel').hidden = true;
  });
  q('#rc-handoff-retry').addEventListener('click', () => run(async () => {
    try {
      await receiver.retryConfirmation();
      q('#rc-handoff-retry').hidden = true;
      render('接力已确认');
    } catch { render('电脑暂未确认，请保持本机播放后重试'); }
  }));
  q('#rc-prev-page').addEventListener('click', () => run(() => refresh(Math.max(0, offset - 50))));
  q('#rc-next-page').addEventListener('click', () => run(() => {
    if (snapshot?.nextOffset != null) return refresh(snapshot.nextOffset);
  }));
  seek.addEventListener('change', () => command('seek', { positionMs: Number(seek.value) }));
  volume.addEventListener('change', () => command('volume', { volume: Number(volume.value) }));
  render();
  void run(refresh);
  const timer = setInterval(() => run(refresh), 1500);
  return () => {
    stopped = true;
    cancelFile();
    if (outbound && !outbound.paused) outbound.cancelled = true;
    receiver.cancel();
    clearInterval(timer);
    stopScanner();
    document.removeEventListener('visibilitychange', visibility);
  };
}
