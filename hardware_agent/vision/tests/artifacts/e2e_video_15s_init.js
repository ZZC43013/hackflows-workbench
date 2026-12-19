
(() => {
  window.__testCamera = { calls: [], source: null, stream: null, startedAt: null };
  let video = null;
  let sourceStream = null;
  let sourcePromise = null;
  const ensureSource = () => {
    if (sourcePromise) return sourcePromise;
    sourcePromise = (async () => {
      video = document.createElement('video');
      video.id = '__testSourceVideo';
      video.src = '/test-video.mp4';
      video.playsInline = true;
      video.preload = 'auto';
      video.muted = false;
      video.style.cssText = 'position:fixed;left:-10000px;top:0;width:320px;height:240px;opacity:0.01;pointer-events:none;';
      document.body.appendChild(video);
      await new Promise((resolve, reject) => {
        if (video.readyState >= 1) { resolve(); return; }
        video.addEventListener('loadedmetadata', resolve, { once: true });
        video.addEventListener('error', () => reject(new Error('test video error ' + (video.error && video.error.code))), { once: true });
      });
      await video.play();
      window.__testCamera.startedAt = performance.now();
      sourceStream = video.captureStream();
      window.__testCamera.source = video;
      window.__testCamera.stream = sourceStream;
      window.__testVideo = video;
      window.__testSourceStream = sourceStream;
      return sourceStream;
    })();
    return sourcePromise;
  };
  const makeStream = async (constraints) => {
    window.__testCamera.calls.push(constraints);
    const source = await ensureSource();
    const tracks = source.getTracks().filter((track) => {
      if (track.kind === 'video') return Boolean(constraints && constraints.video);
      if (track.kind === 'audio') return Boolean(constraints && constraints.audio);
      return false;
    });
    if (!tracks.length) throw new DOMException('no requested tracks', 'NotFoundError');
    return new MediaStream(tracks);
  };
  const install = () => {
    if (!navigator.mediaDevices) { setTimeout(install, 50); return; }
    navigator.mediaDevices.getUserMedia = async (constraints) => makeStream(constraints);
    navigator.mediaDevices.getDisplayMedia = async () => makeStream({ video: true, audio: false });
  };
  install();
})();
