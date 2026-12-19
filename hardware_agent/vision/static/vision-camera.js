/**
 * Camera ingress adapters.
 *
 * - local: browser getUserMedia (video only; audio is never requested).
 * - display-capture: getDisplayMedia to reuse an already-running vendor camera
 *   page (e.g. the existing PineaCAM iframe).  The current vendor page is a
 *   cross-origin iframe, so its WebRTC track cannot be read directly without
 *   knowing the vendor's signaling protocol; capturing the rendered page keeps
 *   the camera layer decoupled and avoids assuming WHIP/WHEP or a vendor SDK.
 */
export class CameraPipeline {
  constructor({ video, onEnded, sendFps = 5 }) {
    this.video = video;
    this.onEnded = onEnded || (() => {});
    this.sendFps = Math.max(1, Math.min(10, Number(sendFps) || 5));
    this.stream = null;
    this.label = '';
    this._sendTimer = null;
    this.sendCanvas = null;
    this.sendCtx = null;
    this.sendStream = null;
    this.sendTrack = null;
    this.ownsStream = true;
  }

  get active() {
    return Boolean(this.stream) && this.stream.getVideoTracks().some((track) => track.readyState === 'live');
  }

  get sourceTrack() {
    return this.stream?.getVideoTracks()[0] || null;
  }

  /** Downscaled upload stream used by the live-video recorder (MP4 clips). */
  get sendStreamForModel() {
    return this.sendStream;
  }

  /** Legacy accessor for the single upload track. */
  get sendTrackForModel() {
    return this.sendTrack;
  }

  async startLocal() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('浏览器不支持摄像头采集；请使用 localhost/HTTPS 安全上下文与新版浏览器');
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 15, max: 30 },
        },
      });
    } catch (error) {
      // Some devices (and browser fake-device test rigs) reject constraint
      // combinations even though a basic video track is available.
      if (['NotFoundError', 'OverconstrainedError', 'TypeError'].includes(error.name)) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        await this._attach(stream, '本机摄像头（兼容模式）');
        return;
      }
      if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
        throw new Error('摄像头权限被拒绝，或页面不在安全上下文中（请使用 localhost/HTTPS）');
      }
      if (error.name === 'NotReadableError' || error.name === 'AbortError') {
        throw new Error('摄像头被其他程序占用或无法启动');
      }
      throw error;
    }
    await this._attach(stream, '本机摄像头');
  }

  async startDisplayCapture() {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('浏览器不支持屏幕捕获；请使用新版 Chrome/Edge');
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 15, max: 30 } },
      audio: false,
    });
    await this._attach(stream, '屏幕捕获（复用现有视频页）');
  }

  async startExternalStream(stream, label = '松果 CAM（直连）') {
    await this._attach(stream, label, { ownsStream: false });
  }

  async _attach(stream, label, { ownsStream = true } = {}) {
    this.stop();
    this.stream = stream;
    this.ownsStream = ownsStream;
    this.label = label;
    const track = stream.getVideoTracks()[0];
    if (!track) {
      this.stop();
      throw new Error('未获取到视频轨道');
    }
    track.addEventListener('ended', () => {
      if (this.stream !== stream) return;
      const endedLabel = label;
      this.stop();
      this.onEnded(endedLabel);
    });
    this.video.srcObject = stream;
    try {
      await this.video.play();
    } catch {
      // Muted autoplay should always be allowed; the user can still press play.
    }
    await this._waitForDimensions();
    this._startSendPipeline();
  }

  async _waitForDimensions() {
    if (this.video.videoWidth > 0 && this.video.videoHeight > 0) return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('视频轨道在 8 秒内没有产生画面'));
      }, 8000);
      const onReady = () => {
        if (this.video.videoWidth > 0 && this.video.videoHeight > 0) {
          cleanup();
          resolve();
        }
      };
      const cleanup = () => {
        clearTimeout(timer);
        this.video.removeEventListener('loadedmetadata', onReady);
        this.video.removeEventListener('resize', onReady);
      };
      this.video.addEventListener('loadedmetadata', onReady);
      this.video.addEventListener('resize', onReady);
      onReady();
    });
  }

  _startSendPipeline() {
    const sourceW = this.video.videoWidth || 640;
    const sourceH = this.video.videoHeight || 480;
    const outW = Math.max(160, Math.min(640, sourceW));
    const outH = Math.max(2, Math.round((outW * sourceH) / sourceW / 2) * 2);
    this.sendCanvas = document.createElement('canvas');
    this.sendCanvas.width = outW;
    this.sendCanvas.height = outH;
    this.sendCtx = this.sendCanvas.getContext('2d', { alpha: false });
    this.sendStream = this.sendCanvas.captureStream(this.sendFps);
    this.sendTrack = this.sendStream.getVideoTracks()[0];
    const draw = () => {
      if (!this.sendCtx || !this.stream) return;
      try {
        this.sendCtx.drawImage(this.video, 0, 0, outW, outH);
      } catch {
        // The source frame may not be available yet.
      }
    };
    draw();
    this._sendTimer = setInterval(draw, Math.max(100, Math.round(1000 / this.sendFps)));
  }

  async captureSnapshot(maxWidth = 960, quality = 0.8) {
    if (!this.active) throw new Error('摄像头未启动');
    const sourceW = this.video.videoWidth;
    const sourceH = this.video.videoHeight;
    if (!sourceW || !sourceH) throw new Error('摄像头画面尚未就绪');
    const scale = Math.min(1, maxWidth / sourceW);
    const width = Math.max(2, Math.round(sourceW * scale));
    const height = Math.max(2, Math.round(sourceH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d', { alpha: false }).drawImage(this.video, 0, 0, width, height);
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (value) => (value ? resolve(value) : reject(new Error('截图编码失败'))),
        'image/jpeg',
        quality,
      );
    });
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('截图读取失败'));
      reader.readAsDataURL(blob);
    });
    return { dataUrl, width, height, bytes: blob.size, capturedAt: Date.now() };
  }

  stop() {
    if (this._sendTimer) {
      clearInterval(this._sendTimer);
      this._sendTimer = null;
    }
    if (this.sendStream) {
      this.sendStream.getTracks().forEach((track) => track.stop());
    }
    this.sendStream = null;
    this.sendCanvas = null;
    this.sendCtx = null;
    this.sendTrack = null;
    if (this.stream && this.ownsStream) {
      this.stream.getTracks().forEach((track) => track.stop());
    }
    this.stream = null;
    this.ownsStream = true;
    this.label = '';
    this.video.srcObject = null;
  }
}
