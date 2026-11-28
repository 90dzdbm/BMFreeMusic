// ============================================================================
// BridgeJs.cs — 注入到 index.html 的桌面桥脚本
//
// 前端在原生环境下会检测 window.BMFMAndroid。桌面端没有 Android，
// 但把同样的接口用 fetch 实现出来，前端代码就完全不用改。
// ============================================================================
using System;
using System.IO;
using System.Text;

namespace BMFreeMusic
{
    internal static class BridgeJs
    {
        public const string Script = @"
/* BMFreeMusic 桌面桥（由桌面版注入，勿手改） */
(function () {
  if (window.BMFMAndroid) return;

  function api(path, opts) {
    return fetch('/api/desktop/' + path, opts).then(function (r) {
      return r.text().then(function (t) {
        try { return JSON.parse(t); } catch (e) { return { ok: false, error: t }; }
      });
    });
  }

  function post(path, obj) {
    return api(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(obj || {}),
    });
  }

  var bridge = {
    available: function () { return true; },
    platform: function () { return 'desktop'; },

    loadStore: function () {
      try { return localStorage.getItem('bmfm.store') || ''; } catch (e) { return ''; }
    },
    saveStore: function (json) {
      try { localStorage.setItem('bmfm.store', json || ''); } catch (e) { }
    },
    clearStore: function () {
      try { localStorage.removeItem('bmfm.store'); } catch (e) { }
    },

    configPath: function () {
      return '本机 %APPDATA%\\BMFreeMusic';
    },

    toast: function (msg) {
      try { console.log('[BMFM]', msg); } catch (e) { }
    },
    setCanGoBack: function () { },
    hidePlayback: function () { },
    updatePlayback: function () { },

    saveMedia: function (name, mime, b64) {
      return post('media/save', { name: name, mime: mime, data: b64 })
        .then(function (r) { return r.ok ? r.name : null; })
        .catch(function () { return null; });
    },
    mediaUrl: function (name) {
      if (!name) return null;
      return '/api/media?f=' + encodeURIComponent(name);
    },

    download: function (url, filename) {
      return post('download', { url: url, filename: filename });
    },
    updateApk: function (url, filename) {
      return post('download', { url: url, filename: filename });
    },
    openLogin: function (source) {
      // 桌面端不做内置登录窗口，提示用户用 Cookie 绑定
      try {
        var evt = new CustomEvent('bmfm-desktop-login', { detail: source });
        window.dispatchEvent(evt);
      } catch (e) { }
      return false;
    },

    canDrawOverlay: function () { return false; },
    requestOverlayPermission: function () { return false; },
    enableDeskLyrics: function () { return false; },
    disableDeskLyrics: function () { },
    updateDeskLyrics: function () { },
    deskLyricsReady: function () { return false; },
    setDeskLyricsStyle: function () { },
    setDeskLyricsDraggable: function () { },
  };

  window.BMFMAndroid = bridge;

  // 让「网页登录」按钮在桌面端给出明确提示
  window.addEventListener('bmfm-desktop-login', function () {
    var t = document.querySelector('.toast-host');
    if (t) {
      var d = document.createElement('div');
      d.className = 'toast toast--info';
      d.textContent = '桌面版请使用「绑定」粘贴 Cookie';
      t.appendChild(d);
      setTimeout(function () { d.remove(); }, 2600);
    }
  });
})();
";
    }
}
