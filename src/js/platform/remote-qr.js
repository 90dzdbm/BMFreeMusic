let loading;

export function loadRemoteQr() {
  if (window.bmfmRemoteQr) return Promise.resolve(window.bmfmRemoteQr);
  if (!loading) loading = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/remote-qr.js';
    script.onload = () => {
      script.remove();
      if (window.bmfmRemoteQr) resolve(window.bmfmRemoteQr);
      else reject(new Error('二维码组件不可用'));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('无法加载二维码组件'));
    };
    document.head.append(script);
  }).catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

export async function readRemoteQr(file) {
  if (!file || file.size > 12 * 1024 * 1024) throw new Error('请选择 12 MiB 以内的二维码图片');
  const qr = await loadRemoteQr();
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('无法读取二维码图片'));
      element.src = url;
    });
    const scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const result = qr.decode(pixels.data, pixels.width, pixels.height);
    if (!result?.data) throw new Error('图片中未识别到二维码');
    return result.data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function scanRemoteQr(video, onResult, onError) {
  let stream;
  let timer;
  let cancelled = false;
  const stop = () => {
    if (cancelled) return;
    cancelled = true;
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
    video.hidden = true;
    window.BMFMAndroid?.cancelRemoteCamera?.();
  };

  void (async () => {
    try {
      const qr = await loadRemoteQr();
      if (cancelled) return;
      window.BMFMAndroid?.armRemoteCamera?.();
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 } },
      });
      if (cancelled) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      video.hidden = false;
      video.srcObject = stream;
      await video.play();
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      const scan = () => {
        if (cancelled) return;
        try {
          if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
            const scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
            canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
            canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
            context.drawImage(video, 0, 0, canvas.width, canvas.height);
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
            const decoded = qr.decode(pixels.data, pixels.width, pixels.height);
            if (decoded?.data) {
              stop();
              onResult(decoded.data);
              return;
            }
          }
          timer = setTimeout(scan, 200);
        } catch {
          stop();
          onError('无法读取相机画面');
        }
      };
      scan();
    } catch {
      if (cancelled) return;
      stop();
      onError('无法开启相机，可以改用二维码图片');
    }
  })();
  return stop;
}
