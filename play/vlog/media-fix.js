// 완성된 브이로그를 '표준 MP4'로 다듬는다 (카카오톡 잘림·갤러리 미인식 방지)
// 폰 녹화기(MediaRecorder)가 만든 파일은 영상 길이 정보가 비어 있거나(조각난 MP4/WebM)
// 카카오톡이 길이를 잘못 읽어 영상을 잘라 보낸다. 길이 정보를 앞에 넣은 일반 MP4로 다시 포장한다.
(function () {
  let libPromise = null;

  function loadLib() {
    if (window.Mediabunny) return Promise.resolve(window.Mediabunny);
    if (libPromise) return libPromise;
    libPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = './lib/mediabunny.min.js';
      s.onload = () => (window.Mediabunny ? resolve(window.Mediabunny) : reject(new Error('no lib')));
      s.onerror = () => {
        libPromise = null;
        reject(new Error('lib load failed'));
      };
      document.head.appendChild(s);
    });
    return libPromise;
  }

  function withTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
    ]);
  }

  // 실패하면 null을 돌려준다 (부르는 쪽은 원래 영상을 그대로 쓴다)
  async function toStandardMp4(blob, onProgress) {
    if (!blob || blob.size === 0) return null;
    try {
      const MB = await loadLib();
      const input = new MB.Input({ source: new MB.BlobSource(blob), formats: MB.ALL_FORMATS });
      const output = new MB.Output({
        format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }),
        target: new MB.BufferTarget()
      });
      const audioCodec = (await MB.getFirstEncodableAudioCodec(['aac', 'opus'])) || undefined;
      const conversion = await MB.Conversion.init({
        input,
        output,
        video: { codec: 'avc' },
        audio: audioCodec ? { codec: audioCodec } : { discard: true }
      });
      if (!conversion.isValid) return null;
      if (onProgress) conversion.onProgress = (p) => onProgress(Math.round(p * 100));
      await withTimeout(conversion.execute(), 120000);
      const buf = output.target.buffer;
      if (!buf || buf.byteLength < 1000) return null;
      return new Blob([buf], { type: 'video/mp4' });
    } catch (_) {
      return null;
    }
  }

  window.HaruMediaFix = { toStandardMp4, loadLib };
})();
