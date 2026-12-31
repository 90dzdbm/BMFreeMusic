import { getPlatform } from './detect.js';

export function playbackCapabilities(settings) {
  const platform = getPlatform();
  const bridge = globalThis.window?.BMFMAndroid;
  const nativeAudio = platform === 'android' && bridge?.nativeAudioAvailable?.() === true &&
    typeof bridge.nativeAudioCommand === 'function';
  const engine = nativeAudio && settings.androidPlaybackEngine !== 'web' ? 'media3' : 'html-audio';
  return {
    nativeAudio,
    engine,
    crossfade: platform === 'windows',
    nativeQueue: engine === 'media3',
  };
}
